"use strict";

const fs = require("node:fs");
const path = require("node:path");

const fsp = fs.promises;

const ACTIVE_SHARE_SCHEMA_VERSION = 1;
const MAX_ACTIVE_SHARE_BYTES = 16 * 1024;
const MAX_INCIDENT_BYTES = 512 * 1024;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const MAX_SHARE_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 30 * 1000;
const REDACTED = "[REDACTED]";
const OMITTED = "[OMITTED]";
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const ACTIVE_SHARE_FIELDS = new Set([
  "schemaVersion",
  "incidentId",
  "createdAt",
  "expiresAt",
  "ownerPid",
  "includeScreenshot",
  "includeSource"
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidIncidentId(value) {
  const id = typeof value === "string" ? value : "";
  return id.length >= 10
    && id.length <= 80
    && /^incident-[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(id);
}

function isPathInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function parseTimestamp(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  }
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function currentTime(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : Date.now();
  return Number.isFinite(value) ? Number(value) : Date.now();
}

function hasForbiddenPathField(value) {
  return Object.keys(value).some((key) => {
    const segmented = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    const parts = segmented.split(/[^a-z0-9]+/).filter(Boolean);
    return parts.some((part) => ["path", "file", "directory", "root"].includes(part))
      || ["filepath", "directorypath", "rootpath"].includes(segmented);
  });
}

function validateActiveShare(value, options = {}) {
  if (!isPlainObject(value)) return { ok: false, reason: "invalid_shape" };
  if (value.schemaVersion !== ACTIVE_SHARE_SCHEMA_VERSION) {
    return { ok: false, reason: "unsupported_schema" };
  }
  if (hasForbiddenPathField(value)) {
    return { ok: false, reason: "path_field_forbidden" };
  }
  if (Object.keys(value).some((key) => !ACTIVE_SHARE_FIELDS.has(key))) {
    return { ok: false, reason: "unexpected_field" };
  }
  if (!isValidIncidentId(value.incidentId)) return { ok: false, reason: "invalid_incident_id" };
  if (!Number.isInteger(value.ownerPid) || value.ownerPid <= 0) {
    return { ok: false, reason: "invalid_owner_pid" };
  }
  if (typeof value.includeScreenshot !== "boolean" || typeof value.includeSource !== "boolean") {
    return { ok: false, reason: "invalid_scope" };
  }

  const now = currentTime(options.now);
  const maxTtlMs = Number.isFinite(options.maxTtlMs)
    ? Math.max(1, Math.min(Number(options.maxTtlMs), MAX_SHARE_TTL_MS))
    : MAX_SHARE_TTL_MS;
  const expiresAtMs = parseTimestamp(value.expiresAt);
  if (expiresAtMs === null) return { ok: false, reason: "invalid_expiry" };
  if (expiresAtMs <= now) return { ok: false, reason: "expired" };
  if (expiresAtMs - now > maxTtlMs + CLOCK_SKEW_MS) return { ok: false, reason: "ttl_too_long" };

  const issuedAtMs = parseTimestamp(value.createdAt);
  if (issuedAtMs === null) return { ok: false, reason: "invalid_issued_at" };
  if (issuedAtMs > now + CLOCK_SKEW_MS) return { ok: false, reason: "issued_in_future" };
  if (expiresAtMs <= issuedAtMs || expiresAtMs - issuedAtMs > maxTtlMs + CLOCK_SKEW_MS) {
    return { ok: false, reason: "invalid_ttl_window" };
  }

  return {
    ok: true,
    incidentId: value.incidentId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    ownerPid: value.ownerPid,
    includeScreenshot: value.includeScreenshot === true,
    includeSource: value.includeSource === true
  };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function ownerProcessIsAlive(check, pid) {
  try {
    return check(pid) === true;
  } catch {
    return false;
  }
}

function redactUrl(value) {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return value.replace(/[?#][^\s]*/, "");
  }
}

function redactString(value, maxLength = 64 * 1024) {
  let text = String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .slice(0, maxLength);
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`);
  text = text.replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, `Basic ${REDACTED}`);
  text = text.replace(/\b(?:eyJ[A-Za-z0-9_-]+\.){2}[A-Za-z0-9._-]+\b/g, REDACTED);
  text = text.replace(/\b(?:api[_-]?key|token|access[_-]?token|refresh[_-]?token|secret|password)\s*[:=]\s*[^\s,;]+/gi, (match) => {
    const separator = match.match(/[:=]/)?.[0] || ":";
    return `${match.split(separator)[0]}${separator}${REDACTED}`;
  });
  text = text.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, REDACTED);
  text = text.replace(/\b(?:Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi, (match) => `${match.split(":")[0]}: ${REDACTED}`);
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, redactUrl);
  text = text.replace(/([A-Za-z]:[\\/]+Users[\\/])[^\\/\s]+/gi, "$1[USER]");
  text = text.replace(/(\/home\/)[^/\s]+/g, "$1[USER]");
  return text;
}

function keyDisposition(key) {
  const compact = String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (/^(?:authorization|proxyauthorization|cookie|setcookie|session|sessionid)$/.test(compact)
    || /(?:password|passwd|secret|token|apikey|credential|credentials|privatekey)$/.test(compact)) {
    return "redact";
  }
  if (/^(?:body|content|pagecontent|webpagecontent|requestbody|responsebody|requestpayload|responsepayload|clipboard|command|commandline|formdata|formvalue|formvalues|html|innerhtml|outerhtml|input|inputvalue|stdin|stdout|stderr|terminal|terminaloutput|textcontent|value|values|screenshotdataurl)$/.test(compact)) {
    return "omit";
  }
  return "keep";
}

function sanitizeEvidence(value, options = {}) {
  const maxDepth = Number.isInteger(options.maxDepth) ? Math.max(1, options.maxDepth) : 12;
  const maxArrayLength = Number.isInteger(options.maxArrayLength) ? Math.max(1, options.maxArrayLength) : 1000;
  const maxObjectKeys = Number.isInteger(options.maxObjectKeys) ? Math.max(1, options.maxObjectKeys) : 512;

  function visit(current, depth) {
    if (depth > maxDepth) return OMITTED;
    if (current === null || typeof current === "boolean") return current;
    if (typeof current === "number") return Number.isFinite(current) ? current : null;
    if (typeof current === "string") return redactString(current);
    if (Array.isArray(current)) {
      const items = current.slice(0, maxArrayLength).map((item) => visit(item, depth + 1));
      if (current.length > maxArrayLength) items.push({ _omittedItems: current.length - maxArrayLength });
      return items;
    }
    if (!isPlainObject(current)) return OMITTED;

    const result = {};
    const keys = Object.keys(current).slice(0, maxObjectKeys);
    for (const key of keys) {
      if (["__proto__", "prototype", "constructor"].includes(key)) continue;
      const safeKey = redactString(key, 128);
      const disposition = keyDisposition(safeKey);
      if (disposition === "redact") result[safeKey] = REDACTED;
      else if (disposition === "omit") result[safeKey] = OMITTED;
      else result[safeKey] = visit(current[key], depth + 1);
    }
    if (Object.keys(current).length > maxObjectKeys) {
      result._omittedKeys = Object.keys(current).length - maxObjectKeys;
    }
    return result;
  }

  return visit(value, 0);
}

async function readBoundedRegularFile(filePath, rootPath, maxBytes) {
  const entry = await fsp.lstat(filePath);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink > 1) throw new Error("not_regular_file");
  const realFilePath = await fsp.realpath(filePath);
  if (!isPathInside(rootPath, realFilePath)) throw new Error("path_outside_boundary");

  const handle = await fsp.open(realFilePath, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink > 1 || stat.size > maxBytes) throw new Error("file_too_large");
    if (entry.dev !== stat.dev || entry.ino !== stat.ino) throw new Error("file_changed_during_open");
    const output = Buffer.allocUnsafe(maxBytes + 1);
    let offset = 0;
    while (offset < output.length) {
      const { bytesRead } = await handle.read(output, offset, output.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw new Error("file_too_large");
    return output.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function resolveContainedDirectory(parentPath, childName) {
  const candidate = path.join(parentPath, childName);
  const entry = await fsp.lstat(candidate);
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("invalid_directory");
  const realPath = await fsp.realpath(candidate);
  if (!isPathInside(parentPath, realPath)) throw new Error("path_outside_boundary");
  return realPath;
}

function notShared(reason) {
  return { ok: false, shared: false, code: "not_shared", reason };
}

async function inspectSharedWorkbenchCase(options = {}) {
  const configuredUserDataPath = typeof options.userDataPath === "string" && options.userDataPath.trim()
    ? path.resolve(options.userDataPath)
    : null;
  if (!configuredUserDataPath) return notShared("user_data_unavailable");

  let userDataPath;
  let diagnosticsPath;
  let sharePath;
  let activeShareBuffer;
  try {
    userDataPath = await fsp.realpath(configuredUserDataPath);
    diagnosticsPath = await resolveContainedDirectory(userDataPath, "diagnostics");
    sharePath = await resolveContainedDirectory(diagnosticsPath, "share");
    activeShareBuffer = await readBoundedRegularFile(
      path.join(sharePath, "active-share.json"),
      sharePath,
      MAX_ACTIVE_SHARE_BYTES
    );
  } catch (error) {
    return notShared(error?.code === "ENOENT" ? "active_share_missing" : "active_share_unavailable");
  }

  let activeShare;
  try {
    activeShare = JSON.parse(activeShareBuffer.toString("utf8"));
  } catch {
    return notShared("active_share_invalid");
  }
  const validatedShare = validateActiveShare(activeShare, {
    now: options.now,
    maxTtlMs: options.maxTtlMs
  });
  if (!validatedShare.ok) {
    return notShared(validatedShare.reason === "expired" ? "active_share_expired" : "active_share_invalid");
  }
  const checkOwnerProcess = typeof options.isProcessAlive === "function"
    ? options.isProcessAlive
    : isProcessAlive;
  if (!ownerProcessIsAlive(checkOwnerProcess, validatedShare.ownerPid)) {
    return notShared("owner_process_unavailable");
  }

  let incidentPath;
  let incidentBuffer;
  try {
    const incidentsPath = await resolveContainedDirectory(diagnosticsPath, "incidents");
    incidentPath = await resolveContainedDirectory(incidentsPath, validatedShare.incidentId);
    incidentBuffer = await readBoundedRegularFile(
      path.join(incidentPath, "incident.json"),
      incidentPath,
      MAX_INCIDENT_BYTES
    );
  } catch {
    return notShared("incident_unavailable");
  }

  let incident;
  try {
    incident = JSON.parse(incidentBuffer.toString("utf8"));
  } catch {
    return notShared("incident_invalid");
  }
  if (!isPlainObject(incident)
    || incident.schemaVersion !== 1
    || incident.id !== validatedShare.incidentId
    || !isValidIncidentId(incident.id)) {
    return notShared("incident_invalid");
  }

  let screenshot = null;
  if (validatedShare.includeScreenshot) {
    try {
      screenshot = await readBoundedRegularFile(
        path.join(incidentPath, "screenshot.png"),
        incidentPath,
        MAX_SCREENSHOT_BYTES
      );
      if (screenshot.length < PNG_SIGNATURE.length || !screenshot.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        return notShared("screenshot_invalid");
      }
    } catch {
      return notShared("screenshot_unavailable");
    }
  }

  try {
    const currentActiveShare = await readBoundedRegularFile(
      path.join(sharePath, "active-share.json"),
      sharePath,
      MAX_ACTIVE_SHARE_BYTES
    );
    if (!currentActiveShare.equals(activeShareBuffer)) return notShared("active_share_changed");
  } catch {
    return notShared("active_share_changed");
  }
  if (validatedShare.expiresAtMs <= currentTime(options.now)) {
    return notShared("active_share_expired");
  }
  if (!ownerProcessIsAlive(checkOwnerProcess, validatedShare.ownerPid)) {
    return notShared("owner_process_unavailable");
  }

  const evidence = sanitizeEvidence(incident);
  evidence.screenshotIncluded = validatedShare.includeScreenshot;
  evidence.sourceIncluded = validatedShare.includeSource;
  if (!validatedShare.includeSource) evidence.sourceEvidence = [];

  return {
    ok: true,
    shared: true,
    incidentId: validatedShare.incidentId,
    expiresAt: validatedShare.expiresAt,
    screenshotIncluded: validatedShare.includeScreenshot,
    sourceIncluded: validatedShare.includeSource,
    evidence,
    screenshot
  };
}

module.exports = {
  ACTIVE_SHARE_SCHEMA_VERSION,
  MAX_ACTIVE_SHARE_BYTES,
  MAX_INCIDENT_BYTES,
  MAX_SCREENSHOT_BYTES,
  MAX_SHARE_TTL_MS,
  inspectSharedWorkbenchCase,
  isProcessAlive,
  isPathInside,
  isValidIncidentId,
  redactString,
  sanitizeEvidence,
  validateActiveShare
};
