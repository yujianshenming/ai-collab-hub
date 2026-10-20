const test = require("node:test");
const assert = require("node:assert/strict");

const Clipboard = require("../extension/src/core/role-clipboard.js");
const State = require("../extension/src/core/replace-state-machine.js");
const Verification = require("../extension/src/core/verification.js");
const Diagnostics = require("../extension/src/diagnostics/diagnostic-log.js");

const VALID_HTML = "<div><span><blue data-type=\"role\" data-id=\"oqYdJAIzu7\" data-label=\"陈教授\">陈教授</blue></span></div>";

test("role clipboard accepts one complete rich role and canonicalizes it", () => {
  const parsed = Clipboard.parseRoleClipboard({
    html: VALID_HTML,
    text: "陈教授",
    rtf: "{\\rtf1 陈教授}"
  });
  assert.ok(parsed);
  assert.equal(parsed.role.id, "oqYdJAIzu7");
  assert.equal(parsed.role.label, "陈教授");
  assert.equal(parsed.role.text, "陈教授");
  assert.equal(
    parsed.html,
    "<blue data-type=\"role\" data-id=\"oqYdJAIzu7\" data-label=\"陈教授\">陈教授</blue>"
  );
  assert.match(parsed.fingerprint, /^[0-9a-f]{8}$/);
});

test("role clipboard rejects plain text tags and incomplete identity", () => {
  assert.equal(Clipboard.parseRoleClipboard({
    html: "",
    text: "<blue data-type=\"role\" data-id=\"r1\" data-label=\"陈教授\">陈教授</blue>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<blue data-type=\"role\" data-label=\"陈教授\">陈教授</blue>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<blue data-type=\"role\" data-id=\"r1\">陈教授</blue>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<blue data-type=\"person\" data-id=\"r1\" data-label=\"陈教授\">陈教授</blue>"
  }), null);
});

test("role clipboard rejects multiple nodes, visible extra text and dangerous markup", () => {
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<blue data-type=\"role\" data-id=\"r1\" data-label=\"甲\">甲</blue><blue data-type=\"role\" data-id=\"r2\" data-label=\"乙\">乙</blue>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<p>前文</p><blue data-type=\"role\" data-id=\"r1\" data-label=\"甲\">甲</blue>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<span onclick=\"alert(1)\"><blue data-type=\"role\" data-id=\"r1\" data-label=\"甲\">甲</blue></span>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<script>alert(1)</script><blue data-type=\"role\" data-id=\"r1\" data-label=\"甲\">甲</blue>"
  }), null);
  assert.equal(Clipboard.parseRoleClipboard({
    html: "<blue data-type=\"role\" data-id=\"r1\" data-label=\"甲\"><em>甲</em></blue>"
  }), null);
});

test("snapshot validation does not trust changed role identity", () => {
  const parsed = Clipboard.parseRoleClipboard({
    html: "<blue data-type=\"role\" data-id=\"r1\" data-label=\"甲\">甲</blue>",
    text: "甲"
  });
  assert.ok(parsed);
  assert.ok(Clipboard.normalizeSnapshot(parsed));
  assert.equal(Clipboard.normalizeSnapshot({
    ...parsed,
    role: { ...parsed.role, id: "other" }
  }), null);
});

test("replace state machine allows one trusted paste and blocks a second", () => {
  const machine = State.createReplaceStateMachine({
    operationId: "op-1",
    mode: "batch",
    queryHash: "q",
    roleFingerprint: "r"
  });
  assert.equal(machine.start().ok, true);
  assert.equal(machine.prepare({
    editorKey: "editor:1",
    query: "@陈教授",
    matchFingerprint: "match-1",
    locationFingerprint: "loc-1"
  }).ok, true);
  assert.equal(machine.recheck(true).ok, true);
  assert.equal(machine.waitForPaste().ok, true);
  assert.equal(machine.observePaste(false).code, "untrusted-paste");
  assert.equal(machine.snapshot().phase, State.PHASES.WAITING);
  assert.equal(machine.observePaste(true).ok, true);
  assert.equal(machine.snapshot().phase, State.PHASES.PENDING);
  assert.equal(machine.observePaste(true).code, "duplicate-paste-attempt");
  assert.equal(machine.fail("duplicate-role").ok, true);
  assert.equal(machine.snapshot().phase, State.PHASES.FAILED);
  assert.equal(machine.canPrepareNext(), false);
});

test("replace state machine verifies then permits a fresh batch attempt", () => {
  const machine = State.createReplaceStateMachine({ operationId: "op-2", mode: "batch" });
  machine.start();
  machine.prepare({ editorKey: "editor:1", query: "甲", matchFingerprint: "m1" });
  machine.recheck(true);
  machine.waitForPaste();
  machine.observePaste(true);
  assert.equal(machine.verify({ ok: true }).ok, true);
  assert.equal(machine.snapshot().verifiedCount, 1);
  assert.equal(machine.canPrepareNext(), true);
  assert.equal(machine.prepare({
    editorKey: "editor:1",
    query: "甲",
    matchFingerprint: "m2"
  }).ok, true);
  assert.equal(machine.snapshot().attemptNumber, 2);
});

test("verification requires one original reduction, one exact identity and no literal", () => {
  const before = {
    queryCount: 2,
    roles: [{ id: "other", label: "乙" }],
    text: "甲甲乙"
  };
  const after = {
    queryCount: 1,
    roles: [{ id: "other", label: "乙" }, { id: "r1", label: "陈教授" }],
    text: "甲乙"
  };
  const result = Verification.verifyReplacement(before, after, {
    query: "甲",
    role: { id: "r1", label: "陈教授" }
  });
  assert.equal(result.ok, true);
  assert.equal(Verification.verifyReplacement(
    before,
    { ...after, literalTagVisible: true },
    { query: "甲", role: { id: "r1", label: "陈教授" } }
  ).code, "literal-tag");
  assert.equal(Verification.verifyReplacement(
    before,
    { ...after, queryCount: 0 },
    { query: "甲", role: { id: "r1", label: "陈教授" } }
  ).code, "original-count-mismatch");
});

test("diagnostics redact raw page and clipboard fields", () => {
  const log = Diagnostics.createDiagnosticLog({ enabled: true, operationId: "op-d" });
  log.add("verification", {
    query: "私人查找词",
    text: "整篇正文",
    html: "<blue>私密</blue>",
    token: "secret",
    roleDelta: 1
  });
  const event = log.exportEvents()[0];
  assert.equal(event.detail.query, undefined);
  assert.equal(event.detail.text, undefined);
  assert.equal(event.detail.html, undefined);
  assert.equal(event.detail.token, undefined);
  assert.equal(event.detail.roleDelta, 1);
});
