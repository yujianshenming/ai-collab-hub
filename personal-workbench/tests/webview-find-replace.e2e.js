// E2E: the workbench can find visible page text and replace editable matches
// without changing read-only page content or creating another web tab.
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("webview-find-replace-e2e");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitForPageCondition(page, predicate, argument, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(predicate, argument)) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw lastError || new Error(`page condition timed out after ${timeout}ms`);
}

async function readEditorState(page, tabId) {
  return page.evaluate(async (id) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    return webview?.executeJavaScript?.(`({
      textarea: document.querySelector("#prompt")?.value || "",
      rich: document.querySelector("#rich-editor")?.innerText || "",
      readonly: document.querySelector("#readonly")?.innerText || ""
    })`);
  }, tabId);
}

async function waitForEditorState(page, tabId, predicate, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const state = await readEditorState(page, tabId);
      if (predicate(state)) return state;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw lastError || new Error(`editor state timed out after ${timeout}ms`);
}

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      if (req.url !== "/editor") {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>查找替换测试页</title></head><body>
        <label>提示词<textarea id="prompt">旧词，旧词</textarea></label>
        <div id="rich-editor" contenteditable="true">旧词，旧词</div>
        <div id="readonly">只读旧词</div>
      </body></html>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const editorUrl = `http://127.0.0.1:${port}/editor`;

    console.log("  [STEP] launch isolated workbench");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    page.on("dialog", (dialog) => dialog.accept());
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.locator("#add-tab-button").waitFor({ state: "visible", timeout: 30000 });

    console.log("  [STEP] create editable web tab");
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("查找替换测试");
    await page.locator("#tab-url").fill(editorUrl);
    await page.locator('#tab-form button[type="submit"]').click();

    const tabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "查找替换测试")?.id || "";
    });
    record("editable web tab created", Boolean(tabId));

    await waitForPageCondition(page, (id) => Boolean(document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)), tabId, 5000);
    await waitForEditorState(page, tabId, (state) => state?.textarea === "旧词，旧词" && state?.rich === "旧词，旧词");
    record("editor page is loaded", true);

    await page.locator(".tab-webview").focus();
    await page.keyboard.press("Control+H");
    await waitForPageCondition(page, () => document.querySelector("#page-find-replace-panel")?.hidden === false, null, 3000);
    record("Ctrl+H opens find and replace", true);
    await page.locator("#page-find-query").fill("旧词");
    await page.locator("#page-find-replace-status").waitFor({ state: "visible" });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const findStatus = await page.locator("#page-find-replace-status").textContent();
    record("find reports all visible matches and editable count", findStatus.includes("找到 5 处") && findStatus.includes("可替换 4 处"), findStatus);
    record("find status stays in plain-text mode without a role target",
      !findStatus.includes("替换为角色"), findStatus);
    if (!findStatus.includes("找到 5 处")) throw new Error(`find status did not settle: ${findStatus}`);

    await page.locator("#page-find-next").click();
    await page.locator("#page-replace-value").fill("新词");
    await page.locator("#page-replace-one").click();
    await waitForEditorState(page, tabId, (state) => state?.textarea === "旧词，新词", 5000);
    record("replace current changes the selected editable match", (await readEditorState(page, tabId)).textarea === "旧词，新词");

    await page.locator("#page-replace-all").click();
    await page.locator("#page-find-replace-confirm-ok").click();
    await waitForEditorState(page, tabId, (state) => state?.textarea === "新词，新词" && state?.rich === "新词，新词" && state?.readonly === "只读旧词", 5000);
    const finalState = await readEditorState(page, tabId);
    record("replace all changes editable matches only", finalState?.textarea === "新词，新词" && finalState?.rich === "新词，新词" && finalState?.readonly === "只读旧词", JSON.stringify(finalState));
    record("plain replace all returns focus to the find box", await page.evaluate(() => document.activeElement?.id) === "page-find-query", await page.evaluate(() => document.activeElement?.id || ""));
  } catch (error) {
    record("find and replace E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Webview find/replace E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  if (failed.length) process.exitCode = 1;
})();
