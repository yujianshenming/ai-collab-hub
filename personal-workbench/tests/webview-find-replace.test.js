const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  buildFindReplaceScript,
  normalizeFindReplaceRequest,
  serializeRoleMention,
  parseRoleMention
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
    roleTarget: null
  });
  assert.deepEqual(normalizeFindReplaceRequest({ action: "unknown", query: 42 }), {
    action: "inspect",
    query: "42",
    replacement: "",
    roleTarget: null
  });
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

test("renderer UI is wired to the bounded webview operation and shortcut bridge", () => {
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const renderer = fs.readFileSync(path.join(root, "renderer.js"), "utf8");
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
  const preload = fs.readFileSync(path.join(root, "preload.js"), "utf8");
  assert.match(index, /id="page-find-replace-panel"/);
  assert.match(index, /id="page-replace-all"/);
  assert.match(renderer, /executePageFindReplace\("replaceAll"\)/);
  assert.match(renderer, /buildFindReplaceScript/);
  assert.match(main, /workbench:open-find-replace/);
  assert.match(preload, /onOpenFindReplace/);
});
