const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  buildFindReplaceScript,
  normalizeFindReplaceRequest,
  serializeRoleMention,
  parseRoleMention,
  parseRoleClipboard
} = require("../webview-find-replace-helpers");

const root = path.join(__dirname, "..");

test("find/replace requests use a bounded action and preserve empty replacement", () => {
  assert.deepEqual(normalizeFindReplaceRequest({
    action: "replaceAll",
    query: "旧词",
    replacement: ""
  }), {
    action: "replaceAll",
    query: "旧词",
    replacement: "",
    roleTarget: null,
    roleMode: false
  });
  assert.deepEqual(normalizeFindReplaceRequest({ action: "unknown", query: 42 }), {
    action: "inspect",
    query: "42",
    replacement: "",
    roleTarget: null,
    roleMode: false
  });
});

test("role clipboard parsing keeps one real role node as the paste payload", () => {
  const html = '<p><blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue></p>';
  const parsed = parseRoleClipboard({ html, text: '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>' });
  assert.deepEqual(parsed.role, { id: "oqYdJAIzu7", label: "陈教授", text: "陈教授" });
  assert.equal(parsed.source, "html");
  assert.equal(parsed.html, '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>');
});

test("role clipboard parsing rejects multiple nodes and arbitrary html", () => {
  assert.equal(parseRoleClipboard({
    html: '<blue data-type="role" data-id="a" data-label="甲">甲</blue><blue data-type="role" data-id="b" data-label="乙">乙</blue>',
    text: ""
  }), null);
  assert.equal(parseRoleClipboard({ html: '<span style="color:blue">陈教授</span>', text: "陈教授" }), null);
  const textOnly = parseRoleClipboard({
    html: "",
    text: '<blue data-type="role" data-id="r1" data-label="陈教授">陈教授</blue>'
  });
  assert.equal(textOnly, null);
});

test("role clipboard parsing rejects unsafe, duplicate, or incomplete attributes", () => {
  const invalid = [
    '<blue data-type="role" data-label="陈教授">陈教授</blue>',
    '<blue data-type="role" data-id="r1">陈教授</blue>',
    '<blue data-type="role" data-id="r1" data-label="陈教授" onclick="alert(1)">陈教授</blue>',
    '<blue data-type="role" data-id="r1" data-id="r2" data-label="陈教授">陈教授</blue>',
    '<blue data-type="role" data-id="r1" data-label="陈教授" data-extra="x">陈教授</blue>',
    '<blue data-type="role" data-id="r1" data-label="陈教授">陈<b>教授</b></blue>',
    '<blue data-type="role" data-id="r1" data-label="陈教授">陈教授',
    '<blue data-type="role" data-id="r1" data-label="陈教授">陈教授</blue><span>尾巴</span>'
  ];
  for (const html of invalid) assert.equal(parseRoleClipboard({ html, text: "" }), null, html);
});

test("a serialised role tag in the replacement field selects structured replacement", () => {
  const tag = '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>';
  const request = normalizeFindReplaceRequest({ action: "replaceAll", query: "旧词", replacement: tag });
  assert.deepEqual(request.roleTarget, { id: "oqYdJAIzu7", label: "陈教授" });
  // The raw replacement is preserved so the plain-text path is unchanged.
  assert.equal(request.replacement, tag);
});

test("plain text and malformed role tags never become a role target", () => {
  const cases = [
    "普通文字",
    "<blue>缺少属性</blue>",
    '<blue data-type="role" data-id="" data-label="陈教授">陈教授</blue>',
    '<blue data-type="role" data-id="oqYdJAIzu7">没有 label</blue>',
    '<blue data-type="role" data-id="bad id!" data-label="陈教授">陈教授</blue>',
    '<span data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</span>',
    '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">嵌套<b>标签</b></blue>',
    '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>多余尾巴'
  ];
  for (const value of cases) {
    assert.equal(normalizeFindReplaceRequest({ query: "x", replacement: value }).roleTarget, null, value);
  }
});

test("role serialisation round-trips through the parser", () => {
  const role = { id: "oqYdJAIzu7", label: "陈教授", text: "他" };
  const serialised = serializeRoleMention(role);
  assert.equal(serialised, '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">他</blue>');
  assert.deepEqual(parseRoleMention(serialised), { id: "oqYdJAIzu7", label: "陈教授", text: "他" });
  // The display text is independent of data-label; identity stays in data-id.
  const defaulted = serializeRoleMention({ id: "abc-1", label: "李教授" });
  assert.deepEqual(parseRoleMention(defaulted), { id: "abc-1", label: "李教授", text: "李教授" });
});

test("role serialisation escapes markup instead of emitting live tags", () => {
  const serialised = serializeRoleMention({ id: "r1", label: '"><img src=x onerror=alert(1)>' });
  assert.ok(serialised.length > 0);
  assert.doesNotMatch(serialised, /<img/);
  assert.ok(serialised.includes("&quot;"));
  assert.ok(serialised.includes("&lt;img"));
  // A malformed id refuses to serialise at all rather than emitting a bad node.
  assert.equal(serializeRoleMention({ id: "bad id", label: "陈教授" }), "");
  assert.equal(serializeRoleMention({ id: "", label: "陈教授" }), "");
});

test("a hostile quote inside a role attribute is rejected, not executed", () => {
  const hostile = '<blue data-type="role" data-id="r1" data-label="\";window.hacked=true;//">x</blue>';
  // The raw quote closes the attribute early, leaving data-label empty, so the
  // whole value is refused instead of being coerced into a role reference.
  assert.equal(normalizeFindReplaceRequest({ action: "replaceAll", query: "a", replacement: hostile }).roleTarget, null);
  const script = buildFindReplaceScript({ action: "replaceAll", query: "a", replacement: hostile });
  // The script must stay syntactically valid and the target must stay null; the
  // hostile text only survives inside the JSON-serialised request literal.
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('"roleTarget":null'));
});

test("find/replace script serializes user text as data, not executable code", () => {
  const query = "</script>\\n\";window.hacked=true;//";
  const script = buildFindReplaceScript({ action: "next", query, replacement: "安全" });
  assert.match(script, /guestFindReplace/);
  assert.ok(script.includes(JSON.stringify(query)));
  assert.doesNotThrow(() => new Function(script));
});

test("role paste script exposes a guarded prepare/recheck/pending/abort state machine", () => {
  const script = buildFindReplaceScript({
    action: "prepareRolePaste",
    query: "@陈教授",
    roleTarget: { id: "oqYdJAIzu7", label: "陈教授" },
    roleMode: true
  });
  assert.match(script, /recheckRolePaste/);
  assert.match(script, /rolePasteStatus: "pending"/);
  assert.match(script, /abortRolePaste/);
  assert.match(script, /selectionMatchesPlan/);
  assert.match(script, /matchFingerprint/);
  assert.match(script, /target-editor-disconnected/);
  assert.match(script, /pasteObserved/);
  // The old first-contenteditable fallback would allow a paste into the wrong
  // editor after a re-render; the verified path must keep the prepared editor.
  assert.doesNotMatch(script, /document\.querySelector\('\[contenteditable="true"\]'\)/);
});

test("role paste renderer contract records one native dispatch and restores focus", () => {
  const renderer = fs.readFileSync(path.join(root, "renderer.js"), "utf8");
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
  const preload = fs.readFileSync(path.join(root, "preload.js"), "utf8");
  assert.match(renderer, /nativePasteIssued = true/);
  assert.match(renderer, /paste-verification/);
  assert.match(renderer, /rolePasteStatus === "failed"/);
  assert.match(renderer, /focus-restored/);
  assert.match(renderer, /requestPageFindReplaceConfirmation/);
  assert.match(renderer, /pageFindReplaceConfirmDialog/);
  assert.match(main, /duplicate-paste-attempt/);
  assert.match(preload, /attemptId/);
});

test("renderer UI is wired to the bounded webview operation and shortcut bridge", () => {
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const renderer = fs.readFileSync(path.join(root, "renderer.js"), "utf8");
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
  const preload = fs.readFileSync(path.join(root, "preload.js"), "utf8");
  assert.match(index, /id="page-find-replace-panel"/);
  assert.match(index, /id="page-replace-all"/);
  assert.match(index, /id="page-find-role-read"/);
  assert.match(index, /id="page-find-role-clear"/);
  assert.match(renderer, /executePageFindReplace\("replaceAll"\)/);
  assert.match(renderer, /buildFindReplaceScript/);
  assert.match(renderer, /pasteFindReplaceRole/);
  assert.match(main, /workbench:open-find-replace/);
  assert.match(main, /find-replace:read-role-clipboard/);
  assert.match(main, /find-replace:paste-role/);
  assert.match(main, /find-replace:release-role-clipboard/);
  assert.match(main, /FIND_REPLACE_CLIPBOARD_TTL_MS/);
  assert.match(main, /findReplaceClipboardSnapshots\.delete/);
  assert.match(preload, /onOpenFindReplace/);
  assert.match(preload, /readFindReplaceRoleClipboard/);
  assert.match(preload, /releaseFindReplaceRoleClipboard/);
});
