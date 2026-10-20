// Browser fixture for the extension MVP. It uses Electron's real system
// clipboard and keyboard paste, while the page fixture acts as a small
// schema-owning editor. Synthetic ClipboardEvent is deliberately tested as
// rejected; it is never a success path.
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const { _electron: electron } = require("playwright-core");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
const ROLE_HTML = "<blue data-type=\"role\" data-id=\"oqYdJAIzu7\" data-label=\"陈教授\">陈教授</blue>";
const checks = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail: detail || "" });
  console.log("  [" + (ok ? "PASS" : "FAIL") + "] " + name + (detail ? " - " + detail : ""));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(page, predicate, timeout) {
  const deadline = Date.now() + (timeout || 8000);
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(predicate)) return;
    } catch (error) {
      lastError = error;
    }
    await wait(80);
  }
  throw lastError || new Error("condition timed out");
}

const FIXTURE = [
  "<!doctype html><html data-blue-role-fixture><head><meta charset=\"utf-8\"><title>extension fixture</title></head><body>",
  "<div id=\"editor\" data-editor-key=\"fixture-editor\" contenteditable=\"true\"><p>甲 @陈教授 负责本阶段。</p><p>乙 @陈教授 继续跟进。</p></div>",
  "<div id=\"readonly\">只读 @陈教授</div>",
  "<script>",
  "window.__pasteLog = []; window.__duplicatePaste = false;",
  "var editor = document.getElementById('editor');",
  "editor.addEventListener('paste', function (event) {",
  "  var html = event.clipboardData ? (event.clipboardData.getData('text/html') || '') : '';",
  "  window.__pasteLog.push({ trusted: event.isTrusted, html: html });",
  "  if (!event.isTrusted) { event.preventDefault(); return; }",
  "  var match = /<blue\\\\s+[^>]*data-id=\"([^\"]+)\"[^>]*data-label=\"([^\"]*)\"[^>]*>([\\\\s\\\\S]*?)<\\\\/blue>/i.exec(html);",
  "  if (!match) return;",
  "  event.preventDefault();",
  "  var selection = window.getSelection();",
  "  if (!selection || !selection.rangeCount) return;",
  "  var range = selection.getRangeAt(0);",
  "  range.deleteContents();",
  "  var count = window.__duplicatePaste ? 2 : 1;",
  "  for (var index = 0; index < count; index += 1) {",
  "    var role = document.createElement('span');",
  "    role.className = 'blue-block'; role.setAttribute('data-type', 'role');",
  "    role.setAttribute('data-id', match[1]); role.setAttribute('data-label', match[2]);",
  "    role.setAttribute('data-node-view-wrapper', ''); role.setAttribute('contenteditable', 'false');",
  "    role.textContent = match[3]; range.insertNode(role); range.setStartAfter(role); range.collapse(true);",
  "  }",
  "  selection.removeAllRanges(); selection.addRange(range);",
  "});",
  "</script></body></html>"
].join("\n");

const HOST_MAIN = [
  "const { app, BrowserWindow, clipboard } = require('electron');",
  "app.disableHardwareAcceleration();",
  "app.whenReady().then(async () => {",
  "  clipboard.write({ text: process.env.ROLE_TEXT, html: process.env.ROLE_HTML });",
  "  const win = new BrowserWindow({ show: false, width: 900, height: 600,",
  "    webPreferences: { contextIsolation: false, sandbox: false } });",
  "  await win.loadURL(process.env.FIXTURE_URL);",
  "});",
  "app.on('window-all-closed', () => app.quit());"
].join("\n");

(async () => {
  let app;
  let server;
  let hostDir = "";
  try {
    server = http.createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(FIXTURE);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const fixtureUrl = "http://127.0.0.1:" + server.address().port + "/";

    hostDir = require("node:fs").mkdtempSync(path.join(require("node:os").tmpdir(), "blue-role-extension-"));
    fs.writeFileSync(path.join(hostDir, "main.js"), HOST_MAIN, "utf8");
    fs.writeFileSync(path.join(hostDir, "package.json"), JSON.stringify({
      name: "blue-role-extension-fixture",
      version: "1.0.0",
      main: "main.js"
    }), "utf8");

    app = await electron.launch({
      executablePath: electronPath,
      args: [hostDir],
      env: {
        ...process.env,
        FIXTURE_URL: fixtureUrl,
        ROLE_HTML,
        ROLE_TEXT: "陈教授"
      }
    });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForLoadState("domcontentloaded");

    const sources = [
      "extension/src/core/role-clipboard.js",
      "extension/src/core/replace-state-machine.js",
      "extension/src/core/verification.js",
      "extension/src/diagnostics/diagnostic-log.js",
      "extension/src/platform/polymas-adapter.js",
      "extension/src/content/overlay.js"
    ].map((relative) => fs.readFileSync(path.join(root, relative), "utf8"));
    const bridgeSource = fs.readFileSync(path.join(root, "extension/src/content/page-bridge.js"), "utf8");
    const contentSource = fs.readFileSync(path.join(root, "extension/src/content/content-script.js"), "utf8");

    await page.evaluate(({ sources: moduleSources, bridge, content }) => {
      window.__extensionMessages = [];
      window.__extensionListeners = [];
      const runtime = {
        onMessage: {
          addListener(listener) {
            window.__extensionListeners.push(listener);
          }
        },
        sendMessage(message, callback) {
          window.__extensionMessages.push(message);
          if (callback) callback({ ok: true });
        },
        lastError: null
      };
      try {
        Object.defineProperty(window, "chrome", {
          configurable: true,
          value: { runtime }
        });
      } catch {
        window.chrome = { runtime };
      }
      new Function(bridge)();
      for (const source of moduleSources) {
        const module = { exports: {} };
        new Function("module", "exports", source)(module, module.exports);
      }
      new Function(content)();
    }, { sources, bridge: bridgeSource, content: contentSource });

    const snapshot = {
      role: { id: "oqYdJAIzu7", label: "陈教授", text: "陈教授" },
      html: ROLE_HTML,
      text: "陈教授",
      fingerprint: "fixture-role",
      createdAt: Date.now()
    };

    async function start(operationId) {
      return page.evaluate(async (payload) => {
        const listener = window.__extensionListeners[window.__extensionListeners.length - 1];
        return new Promise((resolve) => listener(payload, { id: "fixture" }, resolve));
      }, {
        type: "operation:start",
        operationId,
        mode: "single",
        query: "@陈教授",
        snapshot
      });
    }

    const started = await start("fixture-op-1");
    record("content script starts a supported single operation", started.ok, JSON.stringify(started));
    await page.locator("#editor").focus();
    const syntheticTrusted = await page.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.setData("text/html", "<blue data-type=\"role\" data-id=\"fake\" data-label=\"假\">假</blue>");
      const event = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer
      });
      document.getElementById("editor").dispatchEvent(event);
      return event.isTrusted;
    });
    record("synthetic paste is not trusted", syntheticTrusted === false);
    await page.waitForTimeout(100);
    const beforeNative = await page.evaluate(() => ({
      roles: document.querySelectorAll("#editor [data-type=\"role\"]").length,
      messages: window.__extensionMessages.filter((item) => item.type === "operation:complete").length
    }));
    record("synthetic paste does not complete the operation", beforeNative.roles === 0 && beforeNative.messages === 0,
      JSON.stringify(beforeNative));

    await page.keyboard.press("Control+V");
    await waitFor(page, () => window.__extensionMessages.some((item) => item.type === "operation:complete"), 8000);
    const afterNative = await page.evaluate(() => ({
      roles: [...document.querySelectorAll("#editor [data-type=\"role\"]")].map((node) => ({
        id: node.getAttribute("data-id"),
        label: node.getAttribute("data-label")
      })),
      text: document.getElementById("editor").innerText,
      literals: document.body.innerText.includes("<blue"),
      remaining: (document.getElementById("editor").innerText.match(/@陈教授/g) || []).length,
      pasteLog: Array.isArray(window.__pasteLog) ? window.__pasteLog : [],
      focused: document.activeElement && document.activeElement.id,
      complete: window.__extensionMessages.filter((item) => item.type === "operation:complete")
    }));
    record("native paste creates exactly one real role", afterNative.roles.length === 1
      && afterNative.roles[0].id === "oqYdJAIzu7"
      && afterNative.roles[0].label === "陈教授", JSON.stringify(afterNative.roles));
    record("native paste reduces one ordinary match and leaves no literal", afterNative.remaining === 1
      && afterNative.literals === false);
    record("platform received a trusted paste", afterNative.pasteLog.some((item) => item.trusted === true));
    record("operation reports one verified completion", afterNative.complete.length === 1
      && afterNative.complete[0].verifiedCount === 1, JSON.stringify(afterNative.complete));
    record("focus returns to the page editor", afterNative.focused === "editor", afterNative.focused);
  } catch (error) {
    record("guided paste extension E2E completed", false, String(error && error.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    if (hostDir) {
      try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch {}
    }
  }
  const failed = checks.filter((item) => !item.ok);
  console.log("\n===== Browser extension guided paste E2E =====");
  console.log("Total " + checks.length + ", passed " + (checks.length - failed.length) + ", failed " + failed.length);
  if (failed.length) process.exitCode = 1;
})();
