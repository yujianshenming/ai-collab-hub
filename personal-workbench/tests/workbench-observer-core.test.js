"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createDiagnosticsStore } = require("../diagnostics-store.js");

const {
  MAX_INCIDENT_BYTES,
  MAX_SCREENSHOT_BYTES,
  MAX_SHARE_TTL_MS,
  inspectSharedWorkbenchCase,
  isValidIncidentId,
  sanitizeEvidence,
  validateActiveShare
} = require("../workbench-observer-core.js");

const NOW = Date.parse("2026-08-10T08:00:00.000Z");
const INCIDENT_ID = "incident-mek4abc-1234abcd";
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("observer-test")]);

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "workbench-observer-"));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value), "utf8");
}

function createSharedCase(root, options = {}) {
  const incidentId = options.incidentId || INCIDENT_ID;
  const diagnostics = path.join(root, "diagnostics");
  const incidentPath = path.join(diagnostics, "incidents", incidentId);
  writeJson(path.join(diagnostics, "share", "active-share.json"), options.share || {
    schemaVersion: 1,
    incidentId,
    createdAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + 10 * 60 * 1000).toISOString(),
    ownerPid: 4242,
    includeScreenshot: true,
    includeSource: true
  });
  writeJson(path.join(incidentPath, "incident.json"), options.incident || {
    schemaVersion: 1,
    id: incidentId,
    description: "Authorization: Bearer private-token api_key=private-key",
    details: {
      status: "failed",
      apiKey: "sk-private",
      terminalOutput: "private terminal text",
      url: "https://example.test/problem?token=private#section",
      localPath: "C:\\Users\\Alice\\Documents\\case.txt"
    }
  });
  if (options.screenshot !== false) {
    fs.writeFileSync(path.join(incidentPath, "screenshot.png"), options.screenshot || PNG);
  }
  return { incidentPath };
}

function inspectionOptions(root, overrides = {}) {
  return {
    userDataPath: root,
    now: NOW,
    isProcessAlive: () => true,
    ...overrides
  };
}

test("defaults to not shared when active-share.json is absent", async () => {
  const root = temporaryRoot();
  try {
    const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
    assert.deepEqual(result, {
      ok: false,
      shared: false,
      code: "not_shared",
      reason: "active_share_missing"
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validates incident IDs and short-lived active-share TTLs", () => {
  assert.equal(isValidIncidentId(INCIDENT_ID), true);
  assert.equal(isValidIncidentId("../incident-escape"), false);
  assert.equal(isValidIncidentId("incident-good/child"), false);
  assert.equal(isValidIncidentId("incident-"), false);

  const validShare = {
    schemaVersion: 1,
    incidentId: INCIDENT_ID,
    createdAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + 60_000).toISOString(),
    ownerPid: 4242,
    includeScreenshot: true,
    includeSource: false
  };
  const valid = validateActiveShare(validShare, { now: NOW });
  assert.equal(valid.ok, true);
  assert.equal(valid.ownerPid, 4242);
  assert.equal(valid.includeScreenshot, true);
  assert.equal(valid.includeSource, false);

  assert.equal(validateActiveShare({
    ...validShare,
    createdAt: new Date(NOW - 60_000).toISOString(),
    expiresAt: new Date(NOW).toISOString()
  }, { now: NOW }).reason, "expired");
  assert.equal(validateActiveShare({
    ...validShare,
    expiresAt: new Date(NOW + MAX_SHARE_TTL_MS + 60_000).toISOString()
  }, { now: NOW }).reason, "ttl_too_long");
  assert.equal(validateActiveShare({
    ...validShare,
    incidentId: "../outside",
  }, { now: NOW }).reason, "invalid_incident_id");
  assert.equal(validateActiveShare({
    ...validShare,
    incidentPath: "C:\\outside\\incident.json",
  }, { now: NOW }).reason, "path_field_forbidden");
  const { ownerPid: _ownerPid, ...missingOwner } = validShare;
  assert.equal(validateActiveShare(missingOwner, { now: NOW }).reason, "invalid_owner_pid");
  assert.equal(validateActiveShare({
    schemaVersion: 1,
    incidentId: INCIDENT_ID,
    createdAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + 60_000).toISOString(),
    ownerPid: 4242,
    includeScreenshot: true,
    includeSource: true,
    description: "must never be in the pointer"
  }, { now: NOW }).reason, "unexpected_field");
});

test("reads only the active incident and returns redacted evidence plus a bounded PNG", async () => {
  const root = temporaryRoot();
  try {
    createSharedCase(root);
    const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
    assert.equal(result.ok, true);
    assert.equal(result.shared, true);
    assert.equal(result.incidentId, INCIDENT_ID);
    assert.deepEqual(result.screenshot, PNG);
    assert.equal(result.screenshotIncluded, true);
    assert.equal(result.sourceIncluded, true);

    const serialized = JSON.stringify(result.evidence);
    assert.doesNotMatch(serialized, /private-token|private-key|sk-private|private terminal text|token=private|#section|\\Alice\\/);
    assert.match(serialized, /\[REDACTED\]/);
    assert.match(serialized, /\[OMITTED\]/);
    assert.match(serialized, /https:\/\/example\.test\/problem/);
    assert.equal(result.evidence.details.status, "failed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fails closed for expired shares, incident mismatches, and invalid screenshots", async (t) => {
  await t.test("expired share", async () => {
    const root = temporaryRoot();
    try {
      createSharedCase(root, {
        share: {
          schemaVersion: 1,
          incidentId: INCIDENT_ID,
          createdAt: new Date(NOW - 60_001).toISOString(),
          expiresAt: new Date(NOW - 1).toISOString(),
          ownerPid: 4242,
          includeScreenshot: true,
          includeSource: true
        }
      });
      const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
      assert.equal(result.shared, false);
      assert.equal(result.reason, "active_share_expired");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("mismatched incident", async () => {
    const root = temporaryRoot();
    try {
      createSharedCase(root, { incident: { schemaVersion: 1, id: "incident-other-1234abcd" } });
      const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
      assert.equal(result.shared, false);
      assert.equal(result.reason, "incident_invalid");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("invalid screenshot", async () => {
    const root = temporaryRoot();
    try {
      createSharedCase(root, { screenshot: Buffer.from("not-a-png") });
      const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
      assert.equal(result.shared, false);
      assert.equal(result.reason, "screenshot_invalid");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

test("honors screenshot and source opt-outs from the active share", async () => {
  const root = temporaryRoot();
  try {
    createSharedCase(root, {
      share: {
        schemaVersion: 1,
        incidentId: INCIDENT_ID,
        createdAt: new Date(NOW).toISOString(),
        expiresAt: new Date(NOW + 10 * 60 * 1000).toISOString(),
        ownerPid: 4242,
        includeScreenshot: false,
        includeSource: false
      },
      screenshot: Buffer.from("invalid-but-not-shared"),
      incident: {
        schemaVersion: 1,
        id: INCIDENT_ID,
        sourceIncluded: true,
        screenshotIncluded: true,
        sourceEvidence: [{ file: "renderer.js", line: 1 }],
        stateSnapshot: { viewId: "company-home" }
      }
    });

    const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
    assert.equal(result.ok, true);
    assert.equal(result.screenshot, null);
    assert.equal(result.screenshotIncluded, false);
    assert.equal(result.sourceIncluded, false);
    assert.equal(result.evidence.screenshotIncluded, false);
    assert.equal(result.evidence.sourceIncluded, false);
    assert.deepEqual(result.evidence.sourceEvidence, []);
    assert.equal(result.evidence.stateSnapshot.viewId, "company-home");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fails closed when the workbench process that issued the share has exited", async () => {
  const root = temporaryRoot();
  try {
    createSharedCase(root);
    const result = await inspectSharedWorkbenchCase(inspectionOptions(root, {
      isProcessAlive: () => false
    }));
    assert.equal(result.shared, false);
    assert.equal(result.reason, "owner_process_unavailable");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fails closed when the active-share pointer changes during inspection", async () => {
  const root = temporaryRoot();
  try {
    createSharedCase(root);
    let checks = 0;
    const result = await inspectSharedWorkbenchCase(inspectionOptions(root, {
      isProcessAlive: () => {
        checks += 1;
        if (checks === 1) {
          const pointer = path.join(root, "diagnostics", "share", "active-share.json");
          const manifest = JSON.parse(fs.readFileSync(pointer, "utf8"));
          writeJson(pointer, { ...manifest, includeScreenshot: false });
        }
        return true;
      }
    }));
    assert.equal(result.shared, false);
    assert.equal(result.reason, "active_share_changed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reads the exact manifest and incident format produced by diagnostics-store", async () => {
  const root = temporaryRoot();
  try {
    const store = createDiagnosticsStore({
      userDataPath: root,
      sourceResolver: () => [{ file: "renderer.js", line: 42, reason: "active view" }]
    });
    const incident = await store.createIncident({
      description: "layout shifted",
      screenshotBuffer: PNG,
      includeScreenshot: true,
      includeSource: true,
      stateSnapshot: { viewId: "company-home" }
    });
    const shared = await store.shareIncident(incident.id, {
      includeScreenshot: true,
      includeSource: true
    });
    assert.equal(shared.ok, true);

    const result = await inspectSharedWorkbenchCase({
      userDataPath: root,
      isProcessAlive: (pid) => pid === process.pid
    });
    assert.equal(result.ok, true);
    assert.equal(result.incidentId, incident.id);
    assert.equal(result.evidence.stateSnapshot.viewId, "company-home");
    assert.deepEqual(result.screenshot, PNG);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects hard-linked and oversized incident evidence", async (t) => {
  await t.test("hard-linked incident.json", async (subtest) => {
    const root = temporaryRoot();
    try {
      const { incidentPath } = createSharedCase(root);
      try {
        fs.linkSync(
          path.join(incidentPath, "incident.json"),
          path.join(root, "hard-linked-incident.json")
        );
      } catch (error) {
        subtest.skip(`hard links unavailable: ${error.code || error.message}`);
        return;
      }

      const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
      assert.equal(result.shared, false);
      assert.equal(result.reason, "incident_unavailable");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("oversized incident.json", async () => {
    const root = temporaryRoot();
    try {
      const { incidentPath } = createSharedCase(root);
      fs.writeFileSync(path.join(incidentPath, "incident.json"), Buffer.alloc(MAX_INCIDENT_BYTES + 1, 0x20));

      const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
      assert.equal(result.shared, false);
      assert.equal(result.reason, "incident_unavailable");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("oversized screenshot.png", async () => {
    const root = temporaryRoot();
    try {
      const { incidentPath } = createSharedCase(root);
      fs.writeFileSync(
        path.join(incidentPath, "screenshot.png"),
        Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(MAX_SCREENSHOT_BYTES + 1)])
      );

      const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
      assert.equal(result.shared, false);
      assert.equal(result.reason, "screenshot_unavailable");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

test("rejects an incident directory junction that escapes the incidents boundary", async (t) => {
  const root = temporaryRoot();
  const outside = temporaryRoot();
  try {
    const diagnostics = path.join(root, "diagnostics");
    writeJson(path.join(diagnostics, "share", "active-share.json"), {
      schemaVersion: 1,
      incidentId: INCIDENT_ID,
      createdAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + 60_000).toISOString(),
      ownerPid: 4242,
      includeScreenshot: true,
      includeSource: true
    });
    fs.mkdirSync(path.join(diagnostics, "incidents"), { recursive: true });
    writeJson(path.join(outside, "incident.json"), { schemaVersion: 1, id: INCIDENT_ID });
    fs.writeFileSync(path.join(outside, "screenshot.png"), PNG);
    try {
      fs.symlinkSync(outside, path.join(diagnostics, "incidents", INCIDENT_ID), process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      t.skip(`directory symlinks unavailable: ${error.code || error.message}`);
      return;
    }

    const result = await inspectSharedWorkbenchCase(inspectionOptions(root));
    assert.equal(result.shared, false);
    assert.equal(result.reason, "incident_unavailable");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("sanitizeEvidence is a pure bounded redaction pass", () => {
  const input = {
    safe: "kept",
    password: "private",
    nested: [{ cookie: "sid=private", status: "ok" }]
  };
  const output = sanitizeEvidence(input);
  assert.deepEqual(output, {
    safe: "kept",
    password: "[REDACTED]",
    nested: [{ cookie: "[REDACTED]", status: "ok" }]
  });
  assert.equal(input.password, "private");
});
