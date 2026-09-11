// Structural role replacement probe.
//
// Drives the REAL webview-find-replace helper against a fixture that behaves
// like a schema-owning rich-text editor, answering the question the existing
// find/replace E2E cannot: does routing the write through the editor's paste
// path rebuild a real role node, where a raw DOM text splice is rejected or
// leaves a visible tag literal?
//
// It hosts the fixture in its own throwaway Electron main process rather than
// launching the workbench, so it never fights the single-instance lock and can
// run while a workbench window is open.
const fs = require("node:fs");
const os = require("node:os");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

// The fixture mirrors the live host's structure, verified against the Polymas
// teacher platform: a role is a ProseMirror NodeView atom, so the DOM is a
// wrapper element (data-type="role", data-id/data-label, data-node-view-wrapper,
// contenteditable="false") whose rendered text sits in an inner span. The
// document node holds no text of its own.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>role fixture</title></head><body>
<div id="editor" contenteditable="true"><p>甲<span data-type="role" data-id="r-chen" data-label="陈教授" data-node-view-wrapper contenteditable="false"><span>陈教授</span></span>负责本阶段。</p><p>乙<span data-type="role" data-id="r-chen" data-label="教授" data-node-view-wrapper contenteditable="false"><span>教授</span></span>继续跟进。</p><p>丙<span data-type="role" data-id="r-li" data-label="李教授" data-node-view-wrapper contenteditable="false"><span>李教授</span></span>复核。</p><p>纯文本旧词。</p></div>
<div id="readonly">只读旧词</div>
<script>
window.__pasteLog = [];
window.__rawWrites = 0;
window.__inPaste = false;
var editor = document.getElementById('editor');
window.__model = editor.innerHTML;
var rendering = false;
new MutationObserver(function (records) {
  if (rendering || window.__inPaste) return;
  // A real schema-driven editor commits characterData edits into its document,
  // so plain-text writes are durable while raw structural splices are not.
  if (records.some(function (r) { return r.type === 'characterData'; })) {
    window.__model = editor.innerHTML;
    return;
  }
  window.__rawWrites++;
}).observe(editor, { childList: true, subtree: true, characterData: true });
function renderFromModel() {
  if (window.__model === undefined) return;
  rendering = true;
  editor.innerHTML = window.__model;
  rendering = false;
}
editor.addEventListener('paste', function (event) {
  var html = event.clipboardData ? (event.clipboardData.getData('text/html') || '') : '';
  var text = event.clipboardData ? (event.clipboardData.getData('text/plain') || '') : '';
  window.__pasteLog.push({ html: html, text: text });
  var m = /<blue\\s+[^>]*data-id="([^"]+)"[^>]*data-label="([^"]*)"[^>]*>([\\s\\S]*?)<\\/blue>/i.exec(html);
  if (!m) return;                       // not a role paste: leave it to the default
  event.preventDefault();
  var roleHtml = '<span data-type="role" data-id="' + m[1] + '" data-label="' + m[2] +
    '" data-node-view-wrapper contenteditable="false"><span>' + m[3] + '</span></span>';
  // The editor rebuilds its own node in place of the selected one.
  window.__inPaste = true;
  var sel = window.getSelection();
  var anchor = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
  var el = anchor && anchor.nodeType === 1 ? anchor : (anchor ? anchor.parentElement : null);
  var existing = el && el.closest ? el.closest('[data-type="role"]') : null;
  var holder = document.createElement('div');
  holder.innerHTML = roleHtml;
  var node = holder.firstElementChild;
  if (existing && existing.parentNode) existing.parentNode.replaceChild(node, existing);
  else if (sel && sel.rangeCount) { var r = sel.getRangeAt(0); r.deleteContents(); r.insertNode(node); }
  window.__inPaste = false;
  window.__model = editor.innerHTML;
  renderFromModel();
});
setInterval(renderFromModel, 60);
</script></body></html>`;

// A throwaway Electron main that only hosts the fixture window.
const HOST_MAIN = `const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 900, height: 600 });
  await win.loadURL(process.env.FIXTURE_URL);
});
app.on('window-all-closed', () => app.quit());
`;

(async () => {
  let app;
  let server;
  let hostDir = "";
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIXTURE);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;

    hostDir = fs.mkdtempSync(path.join(os.tmpdir(), "role-probe-host-"));
    fs.writeFileSync(path.join(hostDir, "main.js"), HOST_MAIN, "utf8");
    fs.writeFileSync(path.join(hostDir, "package.json"),
      JSON.stringify({ name: "role-probe-host", version: "1.0.0", main: "main.js" }), "utf8");

    app = await electron.launch({
      executablePath: electronPath,
      args: [hostDir],
      env: { ...process.env, FIXTURE_URL: fixtureUrl }
    });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});

    // Install the real helper source into the fixture page.
    const helperSource = fs.readFileSync(path.join(root, "webview-find-replace-helpers.js"), "utf8");
    await page.evaluate((source) => {
      const mod = { exports: {} };
      new Function("module", "exports", source)(mod, mod.exports);
      window.__helper = mod.exports;
    }, helperSource);

    const runHelper = async (request) => {
      const built = await page.evaluate(
        (req) => window.__helper.buildFindReplaceScript(req), request);
      return page.evaluate((script) => eval(script), built);
    };

    const readState = () => page.evaluate(() => ({
      nodes: [...document.querySelectorAll('[data-type="role"]')].map((n) => ({
        id: n.getAttribute("data-id"),
        label: n.getAttribute("data-label"),
        text: (n.textContent || "").trim()
      })),
      literals: document.body.innerText.indexOf("<blue") !== -1,
      rawWrites: window.__rawWrites,
      pastes: window.__pasteLog.length,
      editorText: document.getElementById("editor").innerText,
      readonlyText: document.getElementById("readonly").innerText
    }));

    const before = await readState();
    record("fixture starts with three role nodes", before.nodes.length === 3,
      `ids=${before.nodes.map((n) => n.id).join(",")}`);
    record("fixture starts with no tag literals", before.literals === false);

    // --- 1. role query matches by identity, not display text --------------
    const inspect = await runHelper({ action: "inspect", query: "r-chen", replacement: "" });
    record("role query matches by data-id across differing display text",
      inspect.totalMatches === 2 && inspect.roleMatches === 2,
      `total=${inspect.totalMatches} role=${inspect.roleMatches}`);

    // A node whose rendered text differs from its data-label is still found by
    // its on-screen label, which is what the user actually types.
    const inspectByLabel = await runHelper({ action: "inspect", query: "教授", replacement: "" });
    record("role query also matches by the rendered label",
      inspectByLabel.roleMatches === 1, `role=${inspectByLabel.roleMatches}`);

    // --- 2. replace-all re-points every reference -------------------------
    const target = '<blue data-type="role" data-id="r-wang" data-label="王教授">王教授</blue>';
    const replaced = await runHelper({ action: "replaceAll", query: "r-chen", replacement: target });
    record("replace-all reports both references re-pointed", replaced.replacedCount === 2,
      `replaced=${replaced.replacedCount}`);

    await new Promise((r) => setTimeout(r, 500));
    const after = await readState();
    const chenLeft = after.nodes.filter((n) => n.id === "r-chen").length;
    const wangCount = after.nodes.filter((n) => n.id === "r-wang").length;
    record("every r-chen reference became r-wang", chenLeft === 0 && wangCount === 2,
      `chen=${chenLeft} wang=${wangCount} nodes=${JSON.stringify(after.nodes)}`);
    record("the untouched r-li reference survived", after.nodes.some((n) => n.id === "r-li"));
    record("no tag literal was left behind in the page text", after.literals === false);
    record("writes travelled the paste path", after.pastes >= 2, `pastes=${after.pastes}`);

    // --- 3. plain-text replacement is unchanged ---------------------------
    const plainInspect = await runHelper({ action: "inspect", query: "旧词", replacement: "" });
    const plain = await runHelper({ action: "replaceAll", query: "旧词", replacement: "新词" });
    record("plain-text replace-all reports the write", plain.replacedCount >= 1,
      `replaced=${plain.replacedCount} err=${plain.error}`);
    await new Promise((r) => setTimeout(r, 300));
    const plainState = await readState();
    record("plain-text query is still found in the text layer",
      plainInspect.totalMatches >= 1, `total=${plainInspect.totalMatches} editable=${plainInspect.editableMatches}`);
    record("plain-text replacement reached the editor", plainState.editorText.includes("新词"),
      `editor="${plainState.editorText}"`);
    record("read-only text is never touched", plainState.readonlyText.includes("旧词"), plainState.readonlyText);
    record("role nodes survive the plain-text pass", plainState.nodes.length === 3,
      `nodes=${plainState.nodes.length}`);
  } catch (error) {
    record("structural role replacement probe completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    if (hostDir) { try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch {} }
  }

  const failed = checks.filter((c) => !c.ok);
  console.log("\n===== Structural role replacement probe =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  if (failed.length) process.exitCode = 1;
})();
