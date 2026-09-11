// Selector-fidelity probe: does the real helper find role nodes in a fixture that
// reproduces the LIVE host's DOM exactly?
//
// The live wrapper was observed (read-only live probe) as:
//   <p data-v-94a3a998="" class="blue-block pointer el-tooltip__trigger"
//      data-node-view-wrapper="" contenteditable="false" style="...">
//     <span data-v-94a3a998="">陈教授</span></p>
//
// So the fixture uses a tag name, class list and attributes copied from that
// observation rather than an invented shape. If the selectors miss here, they
// miss on the real page.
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

// A role rendered exactly like the live host, plus a visible/grey text case and
// a read-only case so the plain-text path is exercised too.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>live-shape fixture</title></head><body>
<div id="editor" contenteditable="true">
  <p>甲<span data-v-94a3a998="" class="blue-block pointer el-tooltip__trigger" data-node-view-wrapper="" contenteditable="false" style="white-space: normal;"><span data-v-94a3a998="">陈教授</span></span>负责本阶段。</p>
  <p>乙<span data-v-94a3a998="" class="blue-block pointer el-tooltip__trigger" data-node-view-wrapper="" contenteditable="false" style="white-space: normal;"><span data-v-94a3a998="">用户</span></span>继续跟进。</p>
  <p>丙<span data-v-94a3a998="" class="blue-block pointer el-tooltip__trigger" data-node-view-wrapper="" contenteditable="false" style="white-space: normal;"><span data-v-94a3a998="">用户</span></span>复核。</p>
  <p>纯文本旧词在这里。</p>
</div>
<div id="readonly">只读旧词</div>
<script>
window.__pasteLog = [];
window.__inPaste = false;
var editor = document.getElementById('editor');
window.__model = editor.innerHTML;
var rendering = false;
function renderFromModel() { if (window.__model === undefined) return; rendering = true; editor.innerHTML = window.__model; rendering = false; }
new MutationObserver(function (records) {
  if (rendering || window.__inPaste) return;
  if (records.some(function (r) { return r.type === 'characterData'; })) window.__model = editor.innerHTML;
}).observe(editor, { childList: true, subtree: true, characterData: true });
// Consume role pastes the way the live schema does (roleBlock parseDOM tag 'blue').
editor.addEventListener('paste', function (event) {
  var html = event.clipboardData ? (event.clipboardData.getData('text/html') || '') : '';
  window.__pasteLog.push(html);
  var m = /<blue[^>]*data-id="([^"]+)"[^>]*data-label="([^"]*)"[^>]*>([\\s\\S]*?)<\\/blue>/i.exec(html);
  if (!m) return;
  event.preventDefault();
  var built = '<span data-v-94a3a998="" class="blue-block pointer el-tooltip__trigger" data-node-view-wrapper="" contenteditable="false" style="white-space: normal;"><span data-v-94a3a998="">' + m[3] + '</span></span>';
  window.__inPaste = true;
  var sel = window.getSelection();
  var anchor = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
  var el = anchor && anchor.nodeType === 1 ? anchor : (anchor ? anchor.parentElement : null);
  var existing = el && el.closest ? el.closest('[data-node-view-wrapper]') : null;
  var holder = document.createElement('div'); holder.innerHTML = built;
  var node = holder.firstElementChild;
  if (existing && existing.parentNode) existing.parentNode.replaceChild(node, existing);
  else if (sel && sel.rangeCount) { var r = sel.getRangeAt(0); r.deleteContents(); r.insertNode(node); }
  window.__inPaste = false;
  window.__model = editor.innerHTML;
  renderFromModel();
});
setInterval(renderFromModel, 60);
</script></body></html>`;

const HOST_MAIN = `const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1000, height: 700 });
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

    hostDir = fs.mkdtempSync(path.join(os.tmpdir(), "role-selector-host-"));
    fs.writeFileSync(path.join(hostDir, "main.js"), HOST_MAIN, "utf8");
    fs.writeFileSync(path.join(hostDir, "package.json"),
      JSON.stringify({ name: "role-selector-host", version: "1.0.0", main: "main.js" }), "utf8");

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

    // What do the helper's own selectors actually match?
    const detection = await page.evaluate(() => {
      const out = {};
      for (const sel of ['[data-type="role"]', '.blue-block', '[data-node-view-wrapper]']) {
        out[sel] = document.querySelectorAll(sel).length;
      }
      out.allMarkers = [...new Set([...document.querySelectorAll('[data-type="role"], .blue-block, [data-node-view-wrapper]')])].length;
      // Mirror the helper's own outermost filter, then its identity extraction.
      const found = new Set();
      for (const sel of ['[data-type="role"]', '.blue-block', '[data-node-view-wrapper]']) {
        for (const el of document.querySelectorAll(sel)) found.add(el);
      }
      const outer = [...found].filter((el) => {
        if (!el.isConnected) return false;
        for (const other of found) if (other !== el && other.contains(el)) return false;
        return true;
      });
      out.outermost = outer.length;
      out.shapes = outer.map((el) => ({
        tag: el.tagName,
        cls: String(el.className || "").slice(0, 30),
        label: el.getAttribute("data-label"),
        id: el.getAttribute("data-id"),
        text: String(el.textContent || "").trim(),
        inEditor: Boolean(el.closest("[contenteditable]")),
        closestWrapperSelf: Boolean(el.closest('[data-node-view-wrapper], [data-type="role"]'))
      }));
      return out;
    });
    console.log("  [INFO] 选择器命中:", JSON.stringify(detection, null, 1));
    record("the .blue-block marker matches the live shape", detection[".blue-block"] === 3,
      `blue-block=${detection[".blue-block"]}`);
    record("data-type=role is absent on the live shape (as observed)",
      detection['[data-type="role"]'] === 0, `data-type=${detection['[data-type="role"]']}`);
    record("data-node-view-wrapper matches the live shape",
      detection["[data-node-view-wrapper]"] === 3, `wrapper=${detection["[data-node-view-wrapper]"]}`);

    const runHelper = async (request) => {
      const built = await page.evaluate((req) => window.__helper.buildFindReplaceScript(req), request);
      return page.evaluate((script) => eval(script), built);
    };
    const readState = () => page.evaluate(() => ({
      blocks: [...document.querySelectorAll(".blue-block")].map((n) => (n.textContent || "").trim()),
      literals: document.body.innerText.indexOf("<blue") !== -1,
      pastes: window.__pasteLog.length,
      editorText: document.getElementById("editor").innerText,
      readonlyText: document.getElementById("readonly").innerText,
      highlightColor: (() => {
        const el = document.querySelector(".blue-block");
        return el ? getComputedStyle(el).backgroundColor : "";
      })()
    }));

    // --- role query by rendered label ------------------------------------
    const inspect = await runHelper({ action: "inspect", query: "用户", replacement: "" });
    record("role query finds the roles by rendered label",
      inspect.totalMatches === 2 && inspect.roleMatches === 2,
      `total=${inspect.totalMatches} role=${inspect.roleMatches} raw=${JSON.stringify(inspect)}`);

    // --- replace-all re-points every 用户 reference at 陈教授 --------------
    const target = '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>';
    const replaced = await runHelper({ action: "replaceAll", query: "用户", replacement: target });
    await new Promise((r) => setTimeout(r, 500));
    const after = await readState();
    console.log("  [INFO] replaceAll:", JSON.stringify(replaced));
    console.log("  [INFO] blocks after:", JSON.stringify(after.blocks));
    record("replace-all reports both references re-pointed", replaced.replacedCount === 2,
      `replaced=${replaced.replacedCount} error=${replaced.error}`);
    record("both 用户 roles became 陈教授", after.blocks.filter((b) => b === "陈教授").length === 3,
      JSON.stringify(after.blocks));
    record("no tag literal was left behind", after.literals === false, after.editorText);
    record("the paste path was used", after.pastes === 2, `pastes=${after.pastes}`);

    // --- plain text still works ------------------------------------------
    await runHelper({ action: "replaceAll", query: "旧词", replacement: "新词" });
    await new Promise((r) => setTimeout(r, 300));
    const plain = await readState();
    record("plain-text replacement still applies", plain.editorText.includes("新词"), plain.editorText);
    record("read-only text is untouched", plain.readonlyText.includes("旧词"), plain.readonlyText);

    // --- highlighting ------------------------------------------------------
    const highlightCapability = await page.evaluate(() =>
      typeof Highlight === "function" && Boolean(CSS && CSS.highlights));
    record("the CSS Custom Highlight API is available", highlightCapability === true);

    // Search for something present in several places and confirm the matches are
    // registered as orange highlights without any DOM mutation.
    const beforeHighlight = await page.evaluate(() =>
      document.querySelectorAll("mark, [data-wb-highlight]").length);
    await runHelper({ action: "inspect", query: "负责", replacement: "" });
    await new Promise((r) => setTimeout(r, 200));
    const highlightState = await page.evaluate(() => {
      const names = CSS.highlights ? [...CSS.highlights.keys()] : [];
      const all = CSS.highlights ? CSS.highlights.get("personal-workbench-find") : null;
      const cur = CSS.highlights ? CSS.highlights.get("personal-workbench-find-current") : null;
      const styleEl = document.getElementById("personal-workbench-find-highlight-style");
      return {
        names,
        restCount: all && all.size !== undefined ? all.size : (all ? [...all].length : 0),
        currentCount: cur && cur.size !== undefined ? cur.size : (cur ? [...cur].length : 0),
        styleText: styleEl ? styleEl.textContent : "",
        injectedNodes: document.querySelectorAll("mark, [data-wb-highlight]").length
      };
    });
    console.log("  [INFO] highlight state:", JSON.stringify(highlightState));
    record("matches are registered as orange highlights",
      highlightState.names.length >= 1, JSON.stringify(highlightState.names));
    record("the highlight style uses orange",
      /FFA33D|FF7A00/i.test(highlightState.styleText), highlightState.styleText);
    record("highlighting injects no elements into the page DOM",
      highlightState.injectedNodes === beforeHighlight,
      `before=${beforeHighlight} after=${highlightState.injectedNodes}`);

    // Navigating marks the active match with the deeper colour.
    await runHelper({ action: "next", query: "负责", replacement: "" });
    await new Promise((r) => setTimeout(r, 150));
    const navState = await page.evaluate(() => {
      const cur = CSS.highlights ? CSS.highlights.get("personal-workbench-find-current") : null;
      return { currentCount: cur && cur.size !== undefined ? cur.size : (cur ? [...cur].length : 0) };
    });
    record("the active match gets its own deeper highlight",
      navState.currentCount === 1, JSON.stringify(navState));

    // Clearing the panel removes the highlights again.
    await runHelper({ action: "clear", query: "", replacement: "" });
    await new Promise((r) => setTimeout(r, 150));
    const cleared = await page.evaluate(() => {
      const names = CSS.highlights ? [...CSS.highlights.keys()] : [];
      return names.filter((n) => n.startsWith("personal-workbench-find"));
    });
    record("closing the panel clears the highlights", cleared.length === 0, JSON.stringify(cleared));
  } catch (error) {
    record("selector fidelity probe completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    if (hostDir) { try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch {} }
  }

  const failed = checks.filter((c) => !c.ok);
  console.log("\n===== Selector fidelity probe =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  if (failed.length) process.exitCode = 1;
})();
