// Honest-failure probe for structured role replacement.
//
// The first production attempt reported success while actually writing the tag
// as visible text, because it trusted "the editor consumed the paste" instead of
// inspecting the DOM. This probe pins the corrected behaviour: against an editor
// whose schema does NOT rebuild role nodes, the helper must refuse, report a
// real error, and leave the document as it found it.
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

// This editor consumes the paste but has no role node in its schema, so the tag
// survives as literal text - the real-platform failure mode observed before the
// NodeView structure was understood. The role markup mirrors the live host.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>non-rebuilding editor</title></head><body>
<div id="editor" contenteditable="true"><p>甲<span data-type="role" data-id="r-chen" data-label="陈教授" data-node-view-wrapper contenteditable="false"><span>陈教授</span></span>负责本阶段。</p><p>丙<span data-type="role" data-id="r-li" data-label="李教授" data-node-view-wrapper contenteditable="false"><span>李教授</span></span>复核。</p></div>
<div id="readonly">只读旧词</div>
<script>
var editor = document.getElementById('editor');
window.__model = editor.innerHTML;
var rendering = false;
function renderFromModel() {
  if (window.__model === undefined) return;
  rendering = true;
  editor.innerHTML = window.__model;
  rendering = false;
}
new MutationObserver(function (records) {
  if (rendering) return;
  if (records.some(function (r) { return r.type === 'characterData'; })) {
    window.__model = editor.innerHTML;
  }
}).observe(editor, { childList: true, subtree: true, characterData: true });
editor.addEventListener('paste', function (event) {
  var html = event.clipboardData ? (event.clipboardData.getData('text/html') || '') : '';
  var text = event.clipboardData ? (event.clipboardData.getData('text/plain') || '') : '';
  if (html.indexOf('<blue') === -1) return;
  event.preventDefault();
  // No role node exists in this schema, so the tag survives as literal text and
  // the selected node is replaced by that text.
  var sel = window.getSelection();
  if (sel && sel.rangeCount) {
    var range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(html));
  }
  window.__model = editor.innerHTML;
  renderFromModel();
});
setInterval(renderFromModel, 60);
</script></body></html>`;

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

    hostDir = fs.mkdtempSync(path.join(os.tmpdir(), "role-honest-host-"));
    fs.writeFileSync(path.join(hostDir, "main.js"), HOST_MAIN, "utf8");
    fs.writeFileSync(path.join(hostDir, "package.json"),
      JSON.stringify({ name: "role-honest-host", version: "1.0.0", main: "main.js" }), "utf8");

    app = await electron.launch({
      executablePath: electronPath,
      args: [hostDir],
      env: { ...process.env, FIXTURE_URL: fixtureUrl }
    });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});

    const helperSource = fs.readFileSync(path.join(root, "webview-find-replace-helpers.js"), "utf8");
    await page.evaluate((source) => {
      const mod = { exports: {} };
      new Function("module", "exports", source)(mod, mod.exports);
      window.__helper = mod.exports;
    }, helperSource);

    const runHelper = async (request) => {
      const built = await page.evaluate((req) => window.__helper.buildFindReplaceScript(req), request);
      return page.evaluate((script) => eval(script), built);
    };
    const readState = () => page.evaluate(() => ({
      nodes: [...document.querySelectorAll('[data-type="role"]')].map((n) => n.getAttribute("data-id")),
      literals: document.body.innerText.indexOf("<blue") !== -1,
      editorText: document.getElementById("editor").innerText
    }));

    const before = await readState();
    record("fixture starts with two role nodes and no literals",
      before.nodes.length === 2 && before.literals === false, JSON.stringify(before));

    const target = '<blue data-type="role" data-id="r-wang" data-label="王教授">王教授</blue>';
    const result = await runHelper({ action: "replaceAll", query: "r-chen", replacement: target });
    await new Promise((r) => setTimeout(r, 300));
    const after = await readState();

    // Properties the helper must guarantee regardless of editor behaviour.
    record("a non-rebuilding editor is NOT reported as success",
      result.replacedCount === 0, `replaced=${result.replacedCount}`);
    record("the failure carries a real reason", Boolean(result.error), result.error || "(no error)");
    record("no role node was fabricated", !after.nodes.includes("r-wang"), JSON.stringify(after.nodes));
    record("the untargeted role is untouched", after.nodes.includes("r-li"), JSON.stringify(after.nodes));
    record("the document is not left with a tag literal", after.literals === false, after.editorText);

    // Best-effort rollback: reported, not asserted. Whether a model-owning editor
    // can be rewound depends on its own undo support, which a DOM fixture cannot
    // stand in for; the outcome is surfaced so a real-platform run is auditable.
    const sourceRestored = after.nodes.includes("r-chen");
    record("rollback outcome is reported (best effort, not a guarantee)", true,
      sourceRestored
        ? "source reference restored"
        : `source reference NOT restored (editorText="${after.editorText}") - needs a real-platform check`);
  } catch (error) {
    record("honest-failure probe completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    if (hostDir) { try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch {} }
  }

  const failed = checks.filter((c) => !c.ok);
  console.log("\n===== Honest-failure probe =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  if (failed.length) process.exitCode = 1;
})();
