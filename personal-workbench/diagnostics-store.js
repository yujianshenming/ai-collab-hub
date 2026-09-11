"use strict";

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const crypto = require("node:crypto");

const core = require("./diagnostics-core.js");

const SCHEMA_VERSION = 1;
const MAX_MEMORY_EVENTS = 5000;
const MAX_QUERY_EVENTS = 1000;
const MAX_INCIDENT_EVENTS = 1000;
const MAX_INCIDENT_BYTES = 512 * 1024;
const MAX_DESCRIPTION_BYTES = 16 * 1024;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const MAX_INCIDENTS = 100;
const SHARE_SCHEMA_VERSION = 1;
const SHARE_DURATION_MS = 10 * 60 * 1000;
const LOOKBACK_MINUTES = new Set([5, 15, 30]);

function safeString(value, maxBytes = 4096) {
  const raw = typeof value === "string" ? value : String(value ?? "");
  return raw.slice(0, Math.max(1, maxBytes));
}

function redactText(value, maxBytes = 4096) {
  const fn = core.sanitizeDiagnosticText || core.sanitizeText || core.redactText;
  return typeof fn === "function" ? fn(value, { maxLength: maxBytes }) : safeString(value, maxBytes);
}

function normalizeEvent(input, sequence) {
  const fn = core.normalizeDiagnosticEvent || core.normalizeEvent || core.createDiagnosticEvent;
  if (typeof fn !== "function") throw new Error("diagnostics-core 缺少事件规范化函数");
  return fn({ ...(input && typeof input === "object" ? input : {}), sequence }, { schemaVersion: SCHEMA_VERSION, sequence });
}

function matchesFilters(event, filters) {
  const fn = core.matchesDiagnosticFilters || core.matchesFilters || core.eventMatchesFilters;
  const normalizedFilters = {
    ...(filters && typeof filters === "object" ? filters : {}),
    query: filters?.query || filters?.search || ""
  };
  if (typeof fn === "function") return fn(event, normalizedFilters);
  const from = filters?.from ? Date.parse(filters.from) : 0;
  const to = filters?.to ? Date.parse(filters.to) : Infinity;
  const timestamp = Date.parse(event?.timestamp || event?.time || "") || 0;
  if (from && timestamp < from) return false;
  if (to !== Infinity && timestamp > to) return false;
  for (const key of ["level", "source", "category"]) {
    if (filters?.[key] && event?.[key] !== filters[key]) return false;
  }
  const search = String(filters?.search || "").trim().toLowerCase();
  if (search && !JSON.stringify(event).toLowerCase().includes(search)) return false;
  return true;
}

function eventBytes(event) {
  return Buffer.byteLength(JSON.stringify(event), "utf8");
}

function dateFileName(timestamp = Date.now()) {
  return `events-${new Date(timestamp).toISOString().slice(0, 10)}.jsonl`;
}

function isSafeIncidentId(value) {
  return /^[a-z0-9-]{8,80}$/i.test(String(value || ""));
}

function isInside(root, candidate) {
  const rootPath = path.resolve(root);
  const target = path.resolve(candidate);
  return target === rootPath || target.startsWith(`${rootPath}${path.sep}`);
}

function safeLookback(value) {
  const number = Number(value);
  return LOOKBACK_MINUTES.has(number) ? number : 15;
}

function boundedJson(value, maxBytes = 128 * 1024) {
  let parsed = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { parsed = {}; }
  }
  const fn = core.sanitizeDiagnosticDetails || core.sanitizeDetails || core.redactValue;
  const safe = typeof fn === "function" ? fn(parsed, { maxKeys: 48, maxDepth: 5 }) : parsed;
  try {
    const text = JSON.stringify(safe);
    if (Buffer.byteLength(text, "utf8") <= maxBytes) return safe;
    return { truncated: true };
  } catch {
    return {};
  }
}

function boundedNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : fallback;
}

function layoutString(value, maxLength = 128) {
  return redactText(typeof value === "string" ? value : "", maxLength).replace(/[\r\n]/g, "").slice(0, maxLength);
}

function sanitizeDomSnapshot(value) {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const viewport = input.viewport && typeof input.viewport === "object" ? input.viewport : {};
  const scroll = input.scroll && typeof input.scroll === "object" ? input.scroll : {};
  const focused = input.focused && typeof input.focused === "object" ? input.focused : {};
  const elements = Array.isArray(input.elements) ? input.elements : [];
  return {
    schemaVersion: 1,
    viewport: {
      width: boundedNumber(viewport.width),
      height: boundedNumber(viewport.height),
      devicePixelRatio: Math.max(0.1, Math.min(8, boundedNumber(viewport.devicePixelRatio, 1)))
    },
    scroll: { x: boundedNumber(scroll.x), y: boundedNumber(scroll.y) },
    focused: {
      id: layoutString(focused.id),
      tag: layoutString(focused.tag, 32),
      role: layoutString(focused.role, 64)
    },
    elements: elements.slice(0, 200).map((item) => {
      const element = item && typeof item === "object" ? item : {};
      const rect = element.rect && typeof element.rect === "object" ? element.rect : {};
      return {
        id: layoutString(element.id),
        tag: layoutString(element.tag, 32),
        role: layoutString(element.role, 64),
        rect: {
          x: boundedNumber(rect.x),
          y: boundedNumber(rect.y),
          width: Math.max(0, boundedNumber(rect.width)),
          height: Math.max(0, boundedNumber(rect.height))
        },
        visible: element.visible === true,
        position: layoutString(element.position, 32),
        zIndex: layoutString(element.zIndex, 32),
        overflow: layoutString(element.overflow, 32)
      };
    })
  };
}

function createDiagnosticsStore(options = {}) {
  const userDataPath = path.resolve(String(options.userDataPath || process.cwd()));
  const diagnosticsPath = path.join(userDataPath, "diagnostics");
  const eventsPath = path.join(diagnosticsPath, "events");
  const incidentsPath = path.join(diagnosticsPath, "incidents");
  const sharePath = path.join(diagnosticsPath, "share");
  const activeSharePath = path.join(sharePath, "active-share.json");
  const send = typeof options.send === "function" ? options.send : () => {};
  const sourceResolver = typeof options.sourceResolver === "function" ? options.sourceResolver : null;
  const events = [];
  const incidents = new Map();
  const alertSignatures = new Map();
  const loadFailureTimes = new Map();
  let sequence = 0;
  let loaded = false;
  let writeChain = Promise.resolve();
  let lastPruneAt = 0;

  function queueWrite(task) {
    writeChain = writeChain.then(task).catch(() => {});
    return writeChain;
  }

  function flush() {
    return writeChain;
  }

  async function ensureDirectories() {
    await fsp.mkdir(eventsPath, { recursive: true });
    await fsp.mkdir(incidentsPath, { recursive: true });
    await fsp.mkdir(sharePath, { recursive: true });
  }

  async function pruneLogs() {
    await ensureDirectories();
    const entries = await fsp.readdir(eventsPath, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^events-\d{4}-\d{2}-\d{2}\.jsonl$/i.test(entry.name)) continue;
      const filePath = path.join(eventsPath, entry.name);
      let bytes = 0;
      try { bytes = (await fsp.stat(filePath)).size; } catch { continue; }
      files.push({ path: filePath, day: entry.name.slice(7, 17), bytes });
    }
    const decision = core.decideLogRetention
      ? core.decideLogRetention(files, { retentionDays: 14, maxBytes: 200 * 1024 * 1024 })
      : { remove: [] };
    for (const file of decision.remove || []) {
      if (!isInside(eventsPath, file.path)) continue;
      try { await fsp.rm(file.path, { force: true }); } catch {}
    }
    lastPruneAt = Date.now();
    return decision;
  }

  async function loadEvents() {
    if (loaded) return;
    loaded = true;
    try {
      await ensureDirectories();
      const entries = await fsp.readdir(eventsPath, { withFileTypes: true });
      const files = entries
        .filter((entry) => entry.isFile() && /^events-\d{4}-\d{2}-\d{2}\.jsonl$/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(-14);
      for (const file of files) {
        let text = "";
        try { text = await fsp.readFile(path.join(eventsPath, file.name), "utf8"); } catch { continue; }
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (!event || event.schemaVersion !== SCHEMA_VERSION) continue;
            events.push(event);
            sequence = Math.max(sequence, Number(event.sequence) || 0);
          } catch {}
        }
      }
      events.splice(0, Math.max(0, events.length - MAX_MEMORY_EVENTS));
      await pruneLogs();
    } catch {}
  }

  function record(input = {}) {
    const event = normalizeEvent(input, ++sequence);
    events.push(event);
    if (events.length > MAX_MEMORY_EVENTS) events.splice(0, events.length - MAX_MEMORY_EVENTS);
    const line = `${JSON.stringify(event)}\n`;
    if (Buffer.byteLength(line, "utf8") <= 64 * 1024) {
      queueWrite(async () => {
        await ensureDirectories();
        await fsp.appendFile(path.join(eventsPath, dateFileName(event.timestamp || Date.now())), line, "utf8");
        if (Date.now() - lastPruneAt >= 60 * 1000) await pruneLogs();
      });
    }
    send("diagnostics:event", event);
    const signature = `${event.source || ""}:${event.category || ""}:${event.name || ""}:${event.message || ""}`;
    const now = Date.now();
    const previous = alertSignatures.get(signature) || [];
    const recent = previous.filter((value) => now - value < 60 * 1000);
    recent.push(now);
    alertSignatures.set(signature, recent.slice(-5));
    const immediateAlert = event.level === "fatal" || /crash|uncaught|unhandled|window-error|render-process-gone|child-process-gone|window-unresponsive/i.test(event.name || "");
    const loadFailure = event.category === "webview" && /fail|load/i.test(event.name || "");
    const loadKey = `${event.source || ""}:${event.category || ""}:${event.name || "load-failure"}`;
    const loadRecent = loadFailure
      ? (loadFailureTimes.get(loadKey) || []).filter((value) => now - value < 60 * 1000)
      : [];
    if (loadFailure) {
      loadRecent.push(now);
      loadFailureTimes.set(loadKey, loadRecent.slice(-5));
    }
    const repeatedLoadFailure = loadFailure && loadRecent.length >= 3;
    if (immediateAlert || repeatedLoadFailure) {
      const alertKey = `${signature}:alert`;
      const lastAlert = alertSignatures.get(alertKey) || 0;
      if (now - lastAlert >= 60 * 1000) {
        alertSignatures.set(alertKey, now);
        send("diagnostics:alert", { schemaVersion: SCHEMA_VERSION, event, reason: repeatedLoadFailure ? "repeated-load-failure" : "severe" });
      }
    }
    return event;
  }

  function query(filters = {}) {
    const limit = Math.max(1, Math.min(MAX_QUERY_EVENTS, Number(filters.limit) || 300));
    return events.filter((event) => matchesFilters(event, filters)).slice(-limit).reverse();
  }

  function currentEvents(lookbackMinutes = 15) {
    const cutoff = Date.now() - safeLookback(lookbackMinutes) * 60 * 1000;
    return query({ from: new Date(cutoff).toISOString(), limit: MAX_INCIDENT_EVENTS });
  }

  function normalizeIncidentInput(input = {}) {
    const description = redactText(input.description || "", MAX_DESCRIPTION_BYTES);
    const screenshotDataUrl = input.screenshotDataUrl && /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/i.test(String(input.screenshotDataUrl))
      ? String(input.screenshotDataUrl)
      : "";
    const screenshotBuffer = input.screenshotBuffer && Buffer.isBuffer(input.screenshotBuffer) && input.screenshotBuffer.length <= MAX_SCREENSHOT_BYTES
      ? input.screenshotBuffer
      : null;
    return {
      description,
      lookbackMinutes: safeLookback(input.lookbackMinutes),
      includeScreenshot: input.includeScreenshot !== false && Boolean(screenshotDataUrl || screenshotBuffer),
      screenshotDataUrl,
      screenshotBuffer,
      stateSnapshot: boundedJson(input.stateSnapshot, 128 * 1024),
      domSnapshot: sanitizeDomSnapshot(input.domSnapshot),
      webviewMeta: boundedJson(input.webviewMeta, 64 * 1024),
      sourceHints: boundedJson(input.sourceHints, 16 * 1024),
      includeSource: input.includeSource !== false
    };
  }

  async function createIncident(input = {}) {
    await loadEvents();
    const normalized = normalizeIncidentInput(input);
    const id = `incident-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    let sourceEvidence = [];
    if (normalized.includeSource && sourceResolver) {
      try {
        sourceEvidence = await Promise.resolve(sourceResolver({ hints: normalized.sourceHints, stateSnapshot: normalized.stateSnapshot, domSnapshot: normalized.domSnapshot }));
      } catch {
        sourceEvidence = [];
      }
    }
    const incident = {
      schemaVersion: SCHEMA_VERSION,
      id,
      createdAt: new Date().toISOString(),
      description: normalized.description,
      lookbackMinutes: normalized.lookbackMinutes,
      events: currentEvents(normalized.lookbackMinutes).slice(0, MAX_INCIDENT_EVENTS),
      stateSnapshot: normalized.stateSnapshot,
      domSnapshot: normalized.domSnapshot,
      webviewMeta: normalized.webviewMeta,
      sourceIncluded: normalized.includeSource,
      sourceEvidence: Array.isArray(sourceEvidence) ? sourceEvidence.slice(0, 6) : [],
      screenshotIncluded: normalized.includeScreenshot,
      screenshotDataUrl: normalized.includeScreenshot ? normalized.screenshotDataUrl : "",
      report: "",
      saved: false
    };
    if (normalized.screenshotBuffer) incident.screenshotBuffer = normalized.screenshotBuffer;
    while (incidents.size >= MAX_INCIDENTS) incidents.delete(incidents.keys().next().value);
    incidents.set(id, incident);
    await saveIncident(incident);
    return publicIncident(incident);
  }

  function publicIncident(incident) {
    if (!incident) return null;
    const copy = { ...incident };
    delete copy.screenshotBuffer;
    return copy;
  }

  async function saveIncident(incident) {
    if (!incident || !isSafeIncidentId(incident.id)) return { ok: false, error: "事件包 ID 不合法" };
    const dir = path.join(incidentsPath, incident.id);
    if (!isInside(incidentsPath, dir)) return { ok: false, error: "事件包路径不合法" };
    const snapshot = { ...publicIncident(incident), screenshotDataUrl: "" };
    const json = JSON.stringify(snapshot, null, 2);
    if (Buffer.byteLength(json, "utf8") > MAX_INCIDENT_BYTES) return { ok: false, error: "事件包超过大小上限" };
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(path.join(dir, "incident.json"), json, "utf8");
      if (incident.report) await fsp.writeFile(path.join(dir, "incident.md"), safeString(incident.report, 256 * 1024), "utf8");
      if (Buffer.isBuffer(incident.screenshotBuffer) && incident.screenshotBuffer.length <= MAX_SCREENSHOT_BYTES) {
        await fsp.writeFile(path.join(dir, "screenshot.png"), incident.screenshotBuffer);
      }
      incident.saved = true;
      return { ok: true, incident: publicIncident(incident) };
    } catch (error) {
      return { ok: false, error: `事件包保存失败：${error?.message || String(error)}` };
    }
  }

  async function getIncident(id) {
    if (!isSafeIncidentId(id)) return null;
    if (incidents.has(id)) return publicIncident(incidents.get(id));
    const filePath = path.join(incidentsPath, id, "incident.json");
    if (!isInside(incidentsPath, filePath)) return null;
    try {
      const incident = JSON.parse(await fsp.readFile(filePath, "utf8"));
      if (incident?.schemaVersion !== SCHEMA_VERSION) return null;
      incidents.set(id, incident);
      return publicIncident(incident);
    } catch {
      return null;
    }
  }

  async function updateIncidentReport(id, report) {
    const incident = incidents.get(id);
    if (!incident) return { ok: false, error: "事件包不存在" };
    incident.report = redactText(report || "", 256 * 1024);
    return saveIncident(incident);
  }

  async function updateIncidentDescription(id, description) {
    const incident = incidents.get(id) || await getIncident(id);
    if (!incident) return { ok: false, error: "事件包不存在" };
    incident.description = redactText(description || "", MAX_DESCRIPTION_BYTES);
    incidents.set(id, incident);
    return saveIncident(incident);
  }

  function publicShare(manifest) {
    if (!manifest) return { active: false };
    return {
      active: true,
      incidentId: manifest.incidentId,
      createdAt: manifest.createdAt,
      expiresAt: manifest.expiresAt,
      includeScreenshot: manifest.includeScreenshot === true,
      includeSource: manifest.includeSource === true
    };
  }

  function validShareManifest(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    if (value.schemaVersion !== SHARE_SCHEMA_VERSION || !isSafeIncidentId(value.incidentId)) return false;
    const createdAt = Date.parse(value.createdAt || "");
    const expiresAt = Date.parse(value.expiresAt || "");
    return Number.isFinite(createdAt)
      && Number.isFinite(expiresAt)
      && expiresAt > createdAt
      && expiresAt > Date.now()
      && Number.isInteger(value.ownerPid)
      && value.ownerPid > 0;
  }

  async function revokeShare() {
    try {
      await fsp.rm(activeSharePath, { force: true });
      await fsp.rm(`${activeSharePath}.tmp`, { force: true });
      return { ok: true, share: { active: false } };
    } catch (error) {
      return { ok: false, error: `停止共享失败：${error?.message || String(error)}` };
    }
  }

  function revokeShareSync() {
    try {
      fs.rmSync(activeSharePath, { force: true });
      fs.rmSync(`${activeSharePath}.tmp`, { force: true });
      return { ok: true, share: { active: false } };
    } catch (error) {
      return { ok: false, error: `停止共享失败：${error?.message || String(error)}` };
    }
  }

  async function getShareStatus() {
    try {
      const manifest = JSON.parse(await fsp.readFile(activeSharePath, "utf8"));
      if (!validShareManifest(manifest)) {
        await revokeShare();
        return { active: false };
      }
      const incidentFile = path.join(incidentsPath, manifest.incidentId, "incident.json");
      if (!isInside(incidentsPath, incidentFile) || !fs.existsSync(incidentFile)) {
        await revokeShare();
        return { active: false };
      }
      return publicShare(manifest);
    } catch {
      return { active: false };
    }
  }

  async function shareIncident(id, input = {}) {
    if (!isSafeIncidentId(id)) return { ok: false, error: "事件包 ID 不合法" };
    let incident = incidents.get(id) || await getIncident(id);
    if (!incident) return { ok: false, error: "事件包不存在" };
    if (Object.hasOwn(input, "description")) {
      const updated = await updateIncidentDescription(id, input.description);
      if (!updated.ok) return updated;
      incident = incidents.get(id) || incident;
    }
    const createdAtMs = Date.now();
    const manifest = {
      schemaVersion: SHARE_SCHEMA_VERSION,
      incidentId: id,
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + SHARE_DURATION_MS).toISOString(),
      ownerPid: process.pid,
      includeScreenshot: input.includeScreenshot !== false && incident.screenshotIncluded === true,
      includeSource: input.includeSource !== false && incident.sourceIncluded === true
    };
    try {
      await ensureDirectories();
      await fsp.writeFile(`${activeSharePath}.tmp`, JSON.stringify(manifest, null, 2), "utf8");
      await fsp.rm(activeSharePath, { force: true });
      await fsp.rename(`${activeSharePath}.tmp`, activeSharePath);
      return { ok: true, share: publicShare(manifest) };
    } catch (error) {
      await fsp.rm(`${activeSharePath}.tmp`, { force: true }).catch(() => {});
      return { ok: false, error: `共享现场失败：${error?.message || String(error)}` };
    }
  }

  async function readScreenshotDataUrl(id) {
    if (!isSafeIncidentId(id)) return "";
    const filePath = path.join(incidentsPath, id, "screenshot.png");
    if (!isInside(incidentsPath, filePath)) return "";
    try {
      const buffer = await fsp.readFile(filePath);
      if (buffer.length > MAX_SCREENSHOT_BYTES) return "";
      return `data:image/png;base64,${buffer.toString("base64")}`;
    } catch {
      return "";
    }
  }

  async function exportIncident(id, destination, options = {}) {
    const incident = incidents.get(id) || await getIncident(id);
    if (!incident) return { ok: false, error: "事件包不存在" };
    const targetRoot = path.resolve(String(destination || ""));
    if (!targetRoot || targetRoot === path.parse(targetRoot).root) return { ok: false, error: "导出目录不合法" };
    const target = path.join(targetRoot, incident.id);
    const includeScreenshot = options.includeScreenshot !== false && incident.screenshotIncluded === true;
    const includeSource = options.includeSource !== false && incident.sourceIncluded === true;
    const evidence = {
      ...publicIncident(incident),
      screenshotIncluded: includeScreenshot,
      screenshotDataUrl: "",
      sourceIncluded: includeSource,
      sourceEvidence: includeSource && Array.isArray(incident.sourceEvidence) ? incident.sourceEvidence : []
    };
    try {
      await fsp.mkdir(target, { recursive: true });
      await fsp.writeFile(path.join(target, "evidence.json"), JSON.stringify(evidence, null, 2), "utf8");
      if (incident.report) await fsp.writeFile(path.join(target, "incident.md"), incident.report, "utf8");
      const screenshotPath = path.join(incidentsPath, incident.id, "screenshot.png");
      const exportedScreenshotPath = path.join(target, "screenshot.png");
      if (includeScreenshot && fs.existsSync(screenshotPath)) await fsp.copyFile(screenshotPath, exportedScreenshotPath);
      else await fsp.rm(exportedScreenshotPath, { force: true });
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: `导出失败：${error?.message || String(error)}` };
    }
  }

  async function deleteIncident(id) {
    if (!isSafeIncidentId(id)) return { ok: false, error: "事件包 ID 不合法" };
    const target = path.join(incidentsPath, id);
    if (!isInside(incidentsPath, target)) return { ok: false, error: "事件包路径不合法" };
    const shared = await getShareStatus();
    if (shared.active && shared.incidentId === id) await revokeShare();
    incidents.delete(id);
    try { await fsp.rm(target, { recursive: true, force: true }); } catch (error) {
      return { ok: false, error: `删除失败：${error?.message || String(error)}` };
    }
    return { ok: true };
  }

  async function clearEvents() {
    try {
      await writeChain;
      await ensureDirectories();
      const entries = await fsp.readdir(eventsPath, { withFileTypes: true });
      await Promise.all(entries
        .filter((entry) => entry.isFile() && /^events-\d{4}-\d{2}-\d{2}\.jsonl$/i.test(entry.name))
        .map((entry) => fsp.rm(path.join(eventsPath, entry.name), { force: true })));
      events.length = 0;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `清理日志失败：${error?.message || String(error)}` };
    }
  }

  return {
    loadEvents,
    flush,
    record,
    query,
    currentEvents,
    createIncident,
    saveIncident,
    getIncident,
    updateIncidentDescription,
    updateIncidentReport,
    shareIncident,
    getShareStatus,
    revokeShare,
    revokeShareSync,
    readScreenshotDataUrl,
    exportIncident,
    deleteIncident,
    clearEvents,
    publicIncident,
    paths: { diagnosticsPath, eventsPath, incidentsPath, sharePath, activeSharePath }
  };
}

module.exports = {
  SCHEMA_VERSION,
  MAX_MEMORY_EVENTS,
  MAX_QUERY_EVENTS,
  MAX_INCIDENT_EVENTS,
  MAX_INCIDENT_BYTES,
  MAX_SCREENSHOT_BYTES,
  SHARE_SCHEMA_VERSION,
  SHARE_DURATION_MS,
  createDiagnosticsStore,
  dateFileName,
  isInside,
  isSafeIncidentId,
  safeLookback
};
