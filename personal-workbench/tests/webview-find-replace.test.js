const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  buildFindReplaceScript,
  normalizeFindReplaceRequest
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
    replacement: ""
  });
  assert.deepEqual(normalizeFindReplaceRequest({ action: "unknown", query: 42 }), {
    action: "inspect",
    query: "42",
    replacement: ""
  });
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
