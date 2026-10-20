// E2E: replace ordinary rich-text matches with a real role node by using the
// workbench's clipboard snapshot and Electron's native webContents.paste().
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("role-normal-text-paste-e2e");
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
      html: document.querySelector("#editor")?.innerHTML || "",
      text: document.querySelector("#editor")?.innerText || "",
      prompt: document.querySelector("#prompt")?.value || "",
      readonly: document.querySelector("#readonly")?.innerText || "",
      roles: [...document.querySelectorAll("#editor .blue-block")].map((node) => ({
        id: node.getAttribute("data-id") || "",
        label: node.getAttribute("data-label") || "",
        text: node.textContent || ""
      })),
      literals: (document.body?.innerText || "").includes("<blue"),
      pasteLog: window.__pasteLog || []
    })`);
  }, tabId);
}

async function waitForEditorState(page, tabId, predicate, timeout = 10000) {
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

const ROLE_TEXT = '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>';
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>role paste fixture</title></head><body>
<textarea id="prompt">@输入角色</textarea>
<div id="editor" contenteditable="true"><p>甲 @陈教授 负责本阶段。</p><p>乙 @陈教授 继续跟进。</p></div>
<div id="readonly">只读 @陈教授</div>
<script>
window.__pasteLog = [];
window.__pasteDelay = 0;
window.__duplicatePaste = false;
window.__ignorePaste = false;
window.__collapseSelectionOnChange = false;
var editor = document.getElementById("editor");
document.addEventListener("selectionchange", function () {
  if (!window.__collapseSelectionOnChange || window.__collapseScheduled) return;
  window.__collapseScheduled = true;
  setTimeout(function () {
    window.__collapseScheduled = false;
    var selection = window.getSelection();
    if (selection && selection.rangeCount) selection.collapseToEnd();
  }, 0);
});
editor.addEventListener("paste", function (event) {
  var html = event.clipboardData ? (event.clipboardData.getData("text/html") || "") : "";
  var text = event.clipboardData ? (event.clipboardData.getData("text/plain") || "") : "";
  window.__pasteLog.push({ html: html, text: text, trusted: event.isTrusted, at: Date.now() });
  var match = /<blue\\s+[^>]*data-type="role"[^>]*data-id="([^"]+)"[^>]*data-label="([^"]*)"[^>]*>([\\s\\S]*?)<\\/blue>/i.exec(html);
  if (!match) return;
  if (window.__ignorePaste) { event.preventDefault(); return; }
  event.preventDefault();
  var applyPaste = function () {
    var selection = window.getSelection();
    if (!selection || !selection.rangeCount) return;
    var range = selection.getRangeAt(0);
    range.deleteContents();
    var count = window.__duplicatePaste ? 2 : 1;
    var lastRole = null;
    for (var index = 0; index < count; index += 1) {
      var role = document.createElement("span");
      role.className = "blue-block pointer";
      role.setAttribute("data-type", "role");
      role.setAttribute("data-id", match[1]);
      role.setAttribute("data-label", match[2]);
      role.setAttribute("data-node-view-wrapper", "");
      role.setAttribute("contenteditable", "false");
      role.textContent = match[3];
      range.insertNode(role);
      lastRole = role;
      range.setStartAfter(role);
      range.collapse(true);
    }
    selection.removeAllRanges();
    selection.addRange(range);
  };
  if (window.__pasteDelay > 0) setTimeout(applyPaste, window.__pasteDelay);
  else applyPaste();
});
</script></body></html>`;

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIXTURE);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const editorUrl = `http://127.0.0.1:${server.address().port}/editor`;

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    page.on("dialog", (dialog) => dialog.accept());
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.locator("#add-tab-button").waitFor({ state: "visible", timeout: 30000 });

    await app.evaluate(({ clipboard }, roleText) => {
      clipboard.write({ text: roleText, html: roleText });
    }, ROLE_TEXT);
    record("fixture role is placed in the system clipboard", true);

    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("普通文字转角色测试");
    await page.locator("#tab-url").fill(editorUrl);
    await page.locator('#tab-form button[type="submit"]').click();
    const tabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "普通文字转角色测试")?.id || "";
    });
    await waitForPageCondition(page, (id) => Boolean(document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)), tabId);
    await waitForEditorState(page, tabId, (state) => state?.roles?.length === 0 && state?.text.includes("@陈教授"));
    record("fixture starts with ordinary text and no role nodes", true);

    await page.locator(".tab-webview").focus();
    await page.keyboard.press("Control+H");
    await page.locator("#page-find-role-read").click();
    await page.locator("#page-find-role-status").waitFor({ state: "visible" });
    const roleStatus = await page.locator("#page-find-role-status").textContent();
    record("workbench reads the copied role", roleStatus.includes("陈教授"), roleStatus);

    await page.locator("#page-find-query").fill("@陈教授");
    await page.waitForTimeout(500);
    record("role replacement button becomes enabled", await page.locator("#page-replace-one").isEnabled(), await page.locator("#page-find-replace-status").textContent());

    await app.evaluate(({ clipboard }) => {
      clipboard.write({ text: "用户新剪贴板", html: "<p>用户新剪贴板</p>" });
    });
    await page.locator("#page-replace-one").click();
    await page.waitForTimeout(300);
    const changedClipboard = await app.evaluate(({ clipboard }) => ({
      text: clipboard.readText(),
      html: clipboard.readHTML()
    }));
    const unchangedEditor = await readEditorState(page, tabId);
    record("a newer user clipboard stops the write before native paste",
      (await page.locator("#page-find-replace-status").textContent()).includes("剪贴板已被用户更新")
      && unchangedEditor.roles.length === 0
      && changedClipboard.text === "用户新剪贴板",
      JSON.stringify({ status: await page.locator("#page-find-replace-status").textContent(), changedClipboard, unchangedEditor }));

    await app.evaluate(({ clipboard }, roleText) => {
      clipboard.write({ text: roleText, html: roleText });
    }, ROLE_TEXT);
    await page.locator("#page-find-role-read").click();
    await waitForPageCondition(page, () => document.querySelector("#page-find-role-status")?.textContent.includes("陈教授"), null, 3000);
    await page.locator("#page-find-query").fill("@输入角色");
    await page.waitForTimeout(350);
    await page.locator("#page-replace-one").click();
    await page.waitForTimeout(250);
    const controlState = await readEditorState(page, tabId);
    const controlStatus = await page.locator("#page-find-replace-status").textContent();
    record("role mode refuses textarea matches without writing a tag",
      controlStatus.includes("只支持可编辑的富文本正文")
      && controlState.prompt === "@输入角色"
      && controlState.roles.length === 0
      && controlState.pasteLog.length === 0,
      JSON.stringify({ status: controlStatus, controlState }));

    await page.locator("#page-find-query").fill("@陈教授");
    await page.waitForTimeout(500);
    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.("window.__pasteDelay = 450");
    }, tabId);
    await page.locator("#page-replace-one").click();
    await page.waitForTimeout(800);
    const singleStatus = await page.locator("#page-find-replace-status").textContent();
    record("single role replacement reports a result", singleStatus.includes("已替换") && !singleStatus.includes("超时"), singleStatus);
    const failedState = await readEditorState(page, tabId);
    record("single replacement fixture state is observable", failedState.pasteLog.length >= 1, JSON.stringify(failedState));
    const one = await waitForEditorState(page, tabId, (state) => state?.roles?.length === 1
      && (state.text.match(/@陈教授/g) || []).length === 1, 10000);
    record("replace current creates one real role node", one.roles.length === 1 && one.roles[0].id === "oqYdJAIzu7", JSON.stringify(one.roles));
    record("native paste was trusted and left no tag literal", one.pasteLog[0]?.trusted === true && !one.literals, JSON.stringify(one.pasteLog[0]));
    record("read-only text remains untouched", one.readonly.includes("@陈教授"), one.readonly);
    record("role operation restores the workbench input focus", await page.evaluate(() => document.activeElement?.id) === "page-find-query", await page.evaluate(() => document.activeElement?.id || ""));

    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.("window.__pasteDelay = 0");
    }, tabId);
    await page.locator("#page-replace-all").click();
    await page.locator("#page-find-replace-confirm-ok").click();
    await waitForPageCondition(page, () => document.querySelector("#page-find-replace-status")?.textContent.includes("已全部替换"), null, 10000);
    const batchFocus = await page.evaluate(() => ({ id: document.activeElement?.id || "", tag: document.activeElement?.tagName || "", className: document.activeElement?.className || "" }));
    record("batch completion leaves the workbench find box writable", batchFocus.id === "page-find-query", JSON.stringify(batchFocus));
    const all = await waitForEditorState(page, tabId, (state) => state?.roles?.length === 2
      && !(state.text.match(/@陈教授/g) || []).length, 10000);
    record("replace all creates the remaining real role node", all.roles.length === 2 && all.roles.every((role) => role.id === "oqYdJAIzu7"), JSON.stringify(all.roles));
    record("batch paste never writes a visible serialized tag", !all.literals && all.pasteLog.length === 2, JSON.stringify(all.pasteLog));
    await page.locator("#page-find-query").fill("可继续输入");
    record("find box accepts input immediately after batch", await page.locator("#page-find-query").inputValue() === "可继续输入");

    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.(`
        document.querySelector("#editor")?.insertAdjacentHTML("beforeend", "<p>丙 @重复测试</p>");
        window.__duplicatePaste = true;
      `);
    }, tabId);
    await page.locator("#page-find-query").fill("@重复测试");
    await page.waitForTimeout(400);
    const duplicateBefore = await readEditorState(page, tabId);
    await page.locator("#page-replace-one").click();
    await page.waitForTimeout(700);
    const duplicateAfter = await readEditorState(page, tabId);
    const duplicateStatus = await page.locator("#page-find-replace-status").textContent();
    record("duplicate native insertion is reported as a failure", duplicateStatus.includes("多个") && duplicateStatus.includes("停止"), duplicateStatus);
    record("duplicate failure does not issue a second paste", duplicateAfter.pasteLog.length === duplicateBefore.pasteLog.length + 1, JSON.stringify({ before: duplicateBefore.pasteLog.length, after: duplicateAfter.pasteLog.length }));
    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.("window.__duplicatePaste = false; document.querySelector('#editor p:last-child')?.remove();");
    }, tabId);

    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.(`
        document.querySelector("#editor")?.insertAdjacentHTML("beforeend", "<p>丁 @选区漂移</p>");
        window.__collapseSelectionOnChange = true;
      `);
    }, tabId);
    await page.locator("#page-find-query").fill("@选区漂移");
    await page.waitForTimeout(400);
    const selectionBefore = await readEditorState(page, tabId);
    await page.locator("#page-replace-one").click();
    await page.waitForTimeout(700);
    const selectionAfter = await readEditorState(page, tabId);
    const selectionStatus = await page.locator("#page-find-replace-status").textContent();
    record("selection drift is rejected before native paste", selectionStatus.includes("选区") && selectionAfter.pasteLog.length === selectionBefore.pasteLog.length, JSON.stringify({ status: selectionStatus, before: selectionBefore.pasteLog.length, after: selectionAfter.pasteLog.length }));
    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.("window.__collapseSelectionOnChange = false; document.querySelector('#editor p:last-child')?.remove();");
    }, tabId);

    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.(`
        document.querySelector("#editor")?.insertAdjacentHTML("beforeend", "<p>戊 @忽略粘贴</p>");
        window.__ignorePaste = true;
      `);
    }, tabId);
    await page.locator("#page-find-query").fill("@忽略粘贴");
    await page.waitForTimeout(400);
    const ignoredBefore = await readEditorState(page, tabId);
    await page.locator("#page-replace-one").click();
    await page.waitForTimeout(3400);
    const ignoredAfter = await readEditorState(page, tabId);
    const ignoredStatus = await page.locator("#page-find-replace-status").textContent();
    record("ignored paste times out without a retry", ignoredStatus.includes("超时") && ignoredAfter.pasteLog.length === ignoredBefore.pasteLog.length + 1 && ignoredAfter.text.includes("@忽略粘贴"), JSON.stringify({ status: ignoredStatus, before: ignoredBefore.pasteLog.length, after: ignoredAfter.pasteLog.length }));
    await page.evaluate(async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      await webview?.executeJavaScript?.("window.__ignorePaste = false; document.querySelector('#editor p:last-child')?.remove();");
    }, tabId);

    await app.evaluate(({ clipboard }) => {
      clipboard.write({ text: "用户最后复制的内容", html: "<p>用户最后复制的内容</p>" });
    });
    await page.locator("#page-find-role-clear").click();
    await page.waitForTimeout(200);
    const releasedClipboard = await app.evaluate(({ clipboard }) => clipboard.readText());
    record("clearing the role snapshot keeps a newer user clipboard", releasedClipboard === "用户最后复制的内容"
      && (await page.locator("#page-find-role-status").textContent()) === "未读取角色", releasedClipboard);
  } catch (error) {
    record("ordinary text to role paste E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Ordinary text to role paste E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  if (failed.length) process.exitCode = 1;
})();
