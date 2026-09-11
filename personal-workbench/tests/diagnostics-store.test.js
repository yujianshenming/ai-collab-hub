const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createDiagnosticsStore, dateFileName } = require("../diagnostics-store.js");

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("diagnostics-export-test")]);

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "personal-workbench-diagnostics-"));
}

test("diagnostics store persists normalized events and supports safe filters", async () => {
  const root = temporaryRoot();
  const sent = [];
  try {
    const store = createDiagnosticsStore({
      userDataPath: root,
      send: (channel, payload) => sent.push({ channel, payload })
    });
    await store.loadEvents();
    const event = store.record({
      source: "renderer",
      category: "ui",
      level: "error",
      name: "layout-regression",
      message: "Bearer super-secret-token",
      details: { apiKey: "secret", elementId: "diagnostics-report", objectKeys: ["visible", "rect"] }
    });
    assert.equal(event.schemaVersion, 1);
    assert.equal(event.sequence, 1);
    assert.equal(event.source, "renderer");
    assert.equal(event.category, "ui");
    assert.ok(!JSON.stringify(event).includes("super-secret-token"));
    assert.ok(!JSON.stringify(event).includes("secret"));
    assert.equal(store.query({ search: "layout-regression" }).length, 1);
    assert.ok(sent.some((item) => item.channel === "diagnostics:event"));

    await store.flush();
    const eventPath = path.join(root, "diagnostics", "events", dateFileName());
    assert.equal(fs.existsSync(eventPath), true);
    assert.match(fs.readFileSync(eventPath, "utf8"), /layout-regression/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("incident creation bounds evidence, honors source and screenshot choices, and exports", async () => {
  const root = temporaryRoot();
  const exportRoot = path.join(root, "export");
  let sourceCalls = 0;
  try {
    const store = createDiagnosticsStore({
      userDataPath: root,
      sourceResolver: () => {
        sourceCalls += 1;
        return [{ fileName: "renderer.js", snippet: "const safe = true;" }];
      }
    });
    await store.loadEvents();
    store.record({ source: "main", category: "lifecycle", level: "info", name: "diagnostics-ready", message: "ready" });
    const noSource = await store.createIncident({
      description: "layout bug",
      includeScreenshot: false,
      includeSource: false,
      stateSnapshot: { activeTabId: "tab-1" },
      domSnapshot: { viewport: { width: 1200, height: 800 } }
    });
    assert.equal(noSource.sourceIncluded, false);
    assert.deepEqual(noSource.sourceEvidence, []);
    assert.equal(sourceCalls, 0);

    const incident = await store.createIncident({
      description: "layout bug with evidence",
      includeScreenshot: true,
      screenshotBuffer: PNG,
      includeSource: true,
      sourceHints: { category: "layout", domIds: ["diagnostics-report"] }
    });
    assert.equal(incident.schemaVersion, 1);
    assert.equal(incident.sourceIncluded, true);
    assert.equal(sourceCalls, 1);
    assert.equal(incident.events.length, 1);
    assert.equal(incident.screenshotIncluded, true);

    const updated = await store.updateIncidentReport(incident.id, "# report\n\nread-only recommendation");
    assert.equal(updated.ok, true);
    await store.flush();
    const incidentDir = path.join(root, "diagnostics", "incidents", incident.id);
    assert.equal(fs.existsSync(path.join(incidentDir, "incident.json")), true);
    assert.equal(fs.existsSync(path.join(incidentDir, "incident.md")), true);

    const exported = await store.exportIncident(incident.id, exportRoot);
    assert.equal(exported.ok, true);
    assert.equal(fs.existsSync(path.join(exported.path, "evidence.json")), true);
    assert.equal(fs.existsSync(path.join(exported.path, "incident.md")), true);
    assert.equal(fs.existsSync(path.join(exported.path, "screenshot.png")), true);

    const redactedExport = await store.exportIncident(incident.id, exportRoot, {
      includeScreenshot: false,
      includeSource: false
    });
    const redactedEvidence = JSON.parse(fs.readFileSync(path.join(redactedExport.path, "evidence.json"), "utf8"));
    assert.equal(redactedEvidence.screenshotIncluded, false);
    assert.equal(redactedEvidence.sourceIncluded, false);
    assert.deepEqual(redactedEvidence.sourceEvidence, []);
    assert.equal(fs.existsSync(path.join(redactedExport.path, "screenshot.png")), false);

    assert.equal((await store.deleteIncident(incident.id)).ok, true);
    assert.equal(await store.getIncident(incident.id), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("clearEvents removes ordinary event files but does not touch saved incidents", async () => {
  const root = temporaryRoot();
  try {
    const store = createDiagnosticsStore({ userDataPath: root });
    await store.loadEvents();
    store.record({ source: "main", category: "system", level: "info", name: "ordinary", message: "event" });
    const incident = await store.createIncident({ description: "saved", includeScreenshot: false, includeSource: false });
    await store.flush();
    assert.equal((await store.clearEvents()).ok, true);
    assert.equal(store.query({}).length, 0);
    assert.notEqual(await store.getIncident(incident.id), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("incident sharing is explicit, bounded, revocable, and keeps evidence out of the pointer", async () => {
  const root = temporaryRoot();
  try {
    const store = createDiagnosticsStore({ userDataPath: root });
    await store.loadEvents();
    const incident = await store.createIncident({
      description: "",
      includeScreenshot: false,
      includeSource: false,
      stateSnapshot: { active: { viewId: "tab-original" } }
    });

    assert.deepEqual(await store.getShareStatus(), { active: false });
    const shared = await store.shareIncident(incident.id, {
      description: "页面显示错位但没有错误日志",
      includeScreenshot: false,
      includeSource: false
    });
    assert.equal(shared.ok, true);
    assert.equal(shared.share.active, true);
    assert.equal(shared.share.incidentId, incident.id);
    assert.equal(shared.share.includeScreenshot, false);
    assert.equal(shared.share.includeSource, false);
    assert.ok(Date.parse(shared.share.expiresAt) > Date.now());

    const sharePath = path.join(root, "diagnostics", "share", "active-share.json");
    const manifest = JSON.parse(fs.readFileSync(sharePath, "utf8"));
    assert.equal(manifest.incidentId, incident.id);
    assert.equal(typeof manifest.ownerPid, "number");
    assert.ok(!JSON.stringify(manifest).includes("页面显示错位"));
    assert.ok(!Object.hasOwn(manifest, "stateSnapshot"));
    assert.ok(!Object.hasOwn(manifest, "events"));

    const saved = await store.getIncident(incident.id);
    assert.equal(saved.description, "页面显示错位但没有错误日志");
    assert.deepEqual((await store.getShareStatus()).incidentId, incident.id);

    fs.writeFileSync(sharePath, JSON.stringify({ ...manifest, expiresAt: new Date(Date.now() - 1000).toISOString() }), "utf8");
    assert.deepEqual(await store.getShareStatus(), { active: false });
    assert.equal(fs.existsSync(sharePath), false);

    await store.shareIncident(incident.id, { includeScreenshot: false, includeSource: false });
    assert.equal((await store.revokeShare()).ok, true);
    assert.deepEqual(await store.getShareStatus(), { active: false });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
