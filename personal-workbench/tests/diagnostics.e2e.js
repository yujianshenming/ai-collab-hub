const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { REPORT_HEADINGS } = require("../diagnostics-ai.js");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
const weeklyTasksPath = isolateWeeklyTasks("diagnostics-e2e");
const userDataRoot = process.env.PERSONAL_WORKBENCH_USER_DATA;
const exportRoot = path.join(userDataRoot, "diagnostics-export");
const calls = [];
const checks = [];
let gatewayFailureMode = "";

function exportedFileExists(name) {
  if (!fs.existsSync(exportRoot)) return false;
  return fs.readdirSync(exportRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .some((entry) => fs.existsSync(path.join(exportRoot, entry.name, name)));
}

function exportedIncidentPath() {
  if (!fs.existsSync(exportRoot)) return "";
  const entry = fs.readdirSync(exportRoot, { withFileTypes: true }).find((candidate) => candidate.isDirectory());
  return entry ? path.join(exportRoot, entry.name) : "";
}

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let text = "";
    req.on("data", (chunk) => { text += chunk; });
    req.on("end", () => {
      try { resolve(text ? JSON.parse(text) : {}); } catch { resolve({}); }
    });
  });
}

function reportMarkdown() {
  return REPORT_HEADINGS.map((heading, index) => `## ${heading}\n证据段落 ${index + 1}：仅作只读诊断建议，需由开发者验证。`).join("\n\n");
}

async function waitFor(predicate, timeoutMs = 10000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for ${label}`);
}

const server = http.createServer(async (req, res) => {
  const payload = await readBody(req);
  calls.push({ endpoint: req.url, payload });
  if (req.url === "/chat/completions" && req.method === "POST") {
    if (gatewayFailureMode === "auth") {
      sendJson(res, 401, { error: { code: "invalid_api_key", message: "API key rejected by test gateway" } });
      return;
    }
    const user = Array.isArray(payload.messages) ? payload.messages.find((message) => message.role === "user") : null;
    const hasImage = Array.isArray(user?.content) && user.content.some((part) => part?.type === "image_url");
    if (payload.model === "gpt-5.4" && hasImage) {
      sendJson(res, 400, { error: { code: "multimodal_not_supported", message: "vision input is not supported" } });
      return;
    }
    sendJson(res, 200, { choices: [{ message: { content: reportMarkdown() } }] });
    return;
  }
  sendJson(res, 404, { error: { code: "not_found" } });
});

(async () => {
  let app;
  let page;
  let gatewayPort = 0;
  const pageErrors = [];
  try {
    fs.writeFileSync(weeklyTasksPath, "[]", "utf8");
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    gatewayPort = server.address().port;
    process.env.PERSONAL_WORKBENCH_E2E = "1";
    process.env.PERSONAL_WORKBENCH_LLM_BASE_URL = `http://127.0.0.1:${gatewayPort}`;
    process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "diagnostics-e2e-key";

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
    page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (error) => pageErrors.push(String(error?.stack || error)));
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(1200);

    record("日志大厅入口和只读 preload API 可用", await page.locator("#nav-diagnostics").isVisible() && await page.evaluate(() => (
      typeof window.workbench?.diagnosticsQuery === "function"
      && typeof window.workbench?.diagnosticsCreateIncident === "function"
      && typeof window.workbench?.diagnosticsShareIncident === "function"
      && typeof window.workbench?.diagnosticsGetShareStatus === "function"
      && typeof window.workbench?.diagnosticsRevokeShare === "function"
      && typeof window.workbench?.diagnosticsAnalyze === "function"
      && typeof window.workbench?.diagnosticsFinalizeReport === "function"
    )));
    record("未点击分析前没有模型请求", calls.length === 0, `calls=${calls.length}`);

    await page.locator("#report-problem-button").click();
    await page.locator("#diagnostics-view").waitFor({ state: "visible" });
    await page.locator("#diagnostics-screenshot-preview img").waitFor({ state: "visible", timeout: 15000 });
    const originalIncident = fs.readdirSync(path.join(userDataRoot, "diagnostics", "incidents"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        try { return JSON.parse(fs.readFileSync(path.join(userDataRoot, "diagnostics", "incidents", entry.name, "incident.json"), "utf8")); } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.createdAt || "") - Date.parse(a.createdAt || ""))[0];
    const originalTaskCenterElement = originalIncident?.domSnapshot?.elements?.find((item) => item.id === "task-center-view");
    record("顶栏会诊先捕获原页面再切换日志大厅", originalIncident?.stateSnapshot?.active?.viewId === "__taskcenter__"
      && originalIncident?.domSnapshot?.elements?.some((item) => item.id === "task-center-view" && item.visible === true)
      && originalIncident?.screenshotIncluded === true, JSON.stringify({
        viewId: originalIncident?.stateSnapshot?.active?.viewId,
        taskCenter: originalTaskCenterElement,
        screenshotIncluded: originalIncident?.screenshotIncluded
      }));

    await page.locator("#nav-diagnostics").click();
    await page.locator("#diagnostics-view").waitFor({ state: "visible" });
    record("日志大厅可切换且恢复为内置视图", await page.locator("#diagnostics-view").isVisible() && await page.locator("#address-bar").evaluate((node) => getComputedStyle(node).display === "none"));
    await waitFor(async () => (await page.locator("#diagnostics-ai-status").textContent()).includes("AI 已配置"), 5000, "diagnostics AI configuration status");
    record("诊断页显示 AI 配置和默认模型状态", await page.locator("#diagnostics-ai-status").textContent().then((text) => text.includes("AI 已配置") && text.includes("claude-sonnet-4-6")));

    await page.evaluate(() => window.workbench.diagnosticsRecord({
      level: "info",
      category: "ui",
      name: "e2e-layout-observation",
      message: "layout observation",
      details: { elementId: "diagnostics-view", action: "observe" }
    }));
    await waitFor(async () => (await page.locator('[data-diagnostics-event-id]').count()) > 0, 5000, "realtime diagnostics event");
    record("实时事件进入时间线", await page.locator("#diagnostics-event-list").textContent().then((text) => text.includes("e2e-layout-observation")));

    await page.evaluate(() => {
      for (let index = 0; index < 90; index += 1) {
        window.workbench.diagnosticsRecord({
          level: "info",
          category: "ui",
          name: `e2e-long-timeline-${index}`,
          message: "bounded timeline regression",
          details: { elementId: "diagnostics-event-list", action: "observe" }
        });
      }
    });
    await waitFor(async () => (await page.locator('[data-diagnostics-event-id]').count()) >= 60, 10000, "bounded diagnostics timeline");
    const timelineMetrics = await page.locator("#diagnostics-event-list").evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
        overflowY: style.overflowY,
        maxHeight: style.maxHeight,
        viewportHeight: window.innerHeight
      };
    });
    record("日志时间线在有边界的内部容器滚动", timelineMetrics.scrollHeight > timelineMetrics.clientHeight
      && timelineMetrics.clientHeight <= Math.min(560, timelineMetrics.viewportHeight * 0.8)
      && ["auto", "scroll"].includes(timelineMetrics.overflowY), JSON.stringify(timelineMetrics));

    await page.locator("#diagnostics-filter-category").selectOption("interaction");
    await page.waitForTimeout(250);
    record("分类筛选映射到 UI 事件", await page.locator("#diagnostics-event-list").textContent().then((text) => text.includes("e2e-layout-observation")));

    await page.locator("#diagnostics-incident-description").fill("布局出现错位，但目前没有错误日志");
    record("问题描述未被写入操作轨迹", !(await page.evaluate(async () => JSON.stringify((await window.workbench.diagnosticsQuery({ limit: 1000 }))?.events || [])).then((text) => text.includes("布局出现错位"))));

    await page.locator("#diagnostics-share-button").click();
    await waitFor(async () => (await page.locator("#diagnostics-share-status").textContent()).includes("当前现场已共享"), 5000, "Codex share active");
    const sharePath = path.join(userDataRoot, "diagnostics", "share", "active-share.json");
    const shareManifest = JSON.parse(fs.readFileSync(sharePath, "utf8"));
    record("共享指针只授权原页面现场且固定十分钟内失效", shareManifest.incidentId === originalIncident.id
      && shareManifest.includeScreenshot === true
      && shareManifest.includeSource === true
      && Date.parse(shareManifest.expiresAt) > Date.now()
      && Date.parse(shareManifest.expiresAt) - Date.parse(shareManifest.createdAt) === 10 * 60 * 1000
      && !JSON.stringify(shareManifest).includes("布局出现错位"));
    await page.locator("#diagnostics-revoke-share-button").click();
    await waitFor(() => !fs.existsSync(sharePath), 5000, "Codex share revoked");
    record("用户可立即停止共享且诊断包仍保留", (await page.locator("#diagnostics-share-status").textContent()).includes("未共享") && fs.existsSync(path.join(userDataRoot, "diagnostics", "incidents", originalIncident.id, "incident.json")));

    await page.locator("#diagnostics-share-button").click();
    await waitFor(() => fs.existsSync(sharePath), 5000, "Codex share before permission shrink");
    await page.locator("#diagnostics-source-toggle").uncheck();
    await waitFor(() => !fs.existsSync(sharePath), 5000, "Codex share revoked after permission shrink");
    record("缩小截图或源码范围会立即停止旧共享", (await page.locator("#diagnostics-share-status").textContent()).includes("未共享"));
    await page.locator("#diagnostics-source-toggle").check();

    await page.locator("#diagnostics-capture-button").click();
    await page.locator("#diagnostics-screenshot-preview img").waitFor({ state: "visible", timeout: 15000 });
    const screenshotDataUrl = await page.locator("#diagnostics-screenshot-preview img").getAttribute("src");
    record("无错误布局问题也能采集当前截图证据", /^data:image\/png;base64,/.test(screenshotDataUrl || "") && calls.length === 0, `calls=${calls.length}`);

    await page.locator("#diagnostics-screenshot-toggle").uncheck();
    await page.locator("#diagnostics-source-toggle").uncheck();
    await page.locator("#diagnostics-screenshot-preview img").waitFor({ state: "detached" });
    record("截图预览后可取消发送截图", await page.locator("#diagnostics-screenshot-preview").textContent().then((text) => text.includes("采集问题后显示")));

    await page.locator("#diagnostics-analyze-button").click();
    await waitFor(() => calls.length >= 1, 10000, "text diagnostic request");
    await waitFor(async () => (await page.locator("#diagnostics-chat").textContent()).includes("未查看截图"), 10000, "text-only diagnostic response");
    const textCall = calls[0];
    const textUser = textCall.payload.messages.find((message) => message.role === "user");
    record("用户主动点击后才发送文本诊断且明确未查看截图", typeof textUser?.content === "string" && !Object.prototype.hasOwnProperty.call(textCall.payload, "tools") && !JSON.stringify(textCall.payload).includes("diagnostics-e2e-key"));

    await page.locator("#diagnostics-finalize-button").click();
    await page.locator("#diagnostics-report pre").waitFor({ state: "visible", timeout: 15000 });
    record("最终修复建议生成固定十段结构", await page.locator("#diagnostics-report pre").textContent().then((text) => REPORT_HEADINGS.every((heading) => text.includes(heading))));

    gatewayFailureMode = "auth";
    await page.locator("#diagnostics-chat-input").fill("e2e gateway failure");
    await page.locator("#diagnostics-chat-send").click();
    await waitFor(async () => (await page.locator("#diagnostics-chat").textContent()).includes("认证失败"), 10000, "diagnostics gateway failure message");
    record("AI 网关失败原因留在诊断对话中", await page.locator("#diagnostics-chat").textContent().then((text) => text.includes("认证失败")));
    gatewayFailureMode = "";

    await page.locator("#diagnostics-copy-json").click();
    await page.waitForTimeout(200);
    const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText());
    const clipboardEvidence = JSON.parse(clipboardText);
    record("复制证据遵循当前截图和源码选择", clipboardEvidence.schemaVersion === 1
      && clipboardEvidence.domSnapshot
      && clipboardEvidence.screenshotIncluded === false
      && clipboardEvidence.sourceIncluded === false
      && clipboardEvidence.screenshotDataUrl === ""
      && Array.isArray(clipboardEvidence.sourceEvidence)
      && clipboardEvidence.sourceEvidence.length === 0
      && !clipboardText.includes("data:image"));

    await page.evaluate(() => window.dispatchEvent(new ErrorEvent("error", { message: "e2e renderer display bug" })));
    await waitFor(async () => !(await page.locator("#diagnostics-badge").getAttribute("hidden")), 5000, "diagnostics severe badge");
    record("renderer 异常产生严重事件徽标", await page.locator("#diagnostics-badge").textContent().then((text) => Number(text) >= 1));

    const fallbackIncident = await page.evaluate(async () => window.workbench.diagnosticsCreateIncident({
      description: "vision fallback test",
      includeScreenshot: true,
      includeSource: false,
      stateSnapshot: { active: { viewId: "__diagnostics__" } },
      domSnapshot: { schemaVersion: 1 },
      webviewMeta: { active: false }
    }));
    const beforeFallback = calls.length;
    const fallback = await page.evaluate(async (incidentId) => window.workbench.diagnosticsAnalyze({
      incidentId,
      requestId: "e2e-vision-fallback",
      model: "gpt-5.4",
      includeScreenshot: true,
      includeSource: false,
      history: []
    }), fallbackIncident.incident.id);
    const fallbackCalls = calls.slice(beforeFallback);
    record("明确视觉协议拒绝时仅降级为文本证据", fallback.ok && fallback.visionFallback === true && fallback.visionViewed === false
      && fallbackCalls.length === 2
      && Array.isArray(fallbackCalls[0].payload.messages.find((message) => message.role === "user")?.content)
      && typeof fallbackCalls[1].payload.messages.find((message) => message.role === "user")?.content === "string");

    const incidentDirs = fs.readdirSync(path.join(userDataRoot, "diagnostics", "incidents"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
    const savedIncident = incidentDirs.map((entry) => {
      const file = path.join(userDataRoot, "diagnostics", "incidents", entry.name, "incident.json");
      try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
    }).find((incident) => incident?.description === "布局出现错位，但目前没有错误日志");
    record("保存事件包包含 DOM 布局快照且不包含输入值", Boolean(savedIncident?.domSnapshot?.elements?.length) && !JSON.stringify(savedIncident.domSnapshot).includes("布局出现错位"));

    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, exportRoot);
    await page.locator("#diagnostics-export-button").click();
    await waitFor(() => exportedFileExists("incident.md") || exportedFileExists("evidence.json"), 10000, "diagnostic export");
    const exportedPath = exportedIncidentPath();
    const exportedEvidence = JSON.parse(fs.readFileSync(path.join(exportedPath, "evidence.json"), "utf8"));
    record("导出证据遵循当前截图和源码选择", exportedFileExists("incident.md")
      && exportedFileExists("evidence.json")
      && !exportedFileExists("screenshot.png")
      && exportedEvidence.screenshotIncluded === false
      && exportedEvidence.sourceIncluded === false
      && Array.isArray(exportedEvidence.sourceEvidence)
      && exportedEvidence.sourceEvidence.length === 0);

    await page.locator("#diagnostics-share-button").click();
    await waitFor(() => fs.existsSync(sharePath), 5000, "Codex share before restart");
    const staleShareManifest = fs.readFileSync(sharePath, "utf8");

    await app.close();
    fs.mkdirSync(path.dirname(sharePath), { recursive: true });
    fs.writeFileSync(sharePath, staleShareManifest, "utf8");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
    page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    await page.locator("#nav-diagnostics").click();
    await page.locator("#diagnostics-view").waitFor({ state: "visible" });
    await waitFor(async () => (await page.locator("#diagnostics-event-list").textContent()).includes("e2e-layout-observation"), 10000, "persisted diagnostics event");
    record("重启后日志大厅活动状态与日志恢复", await page.locator("#diagnostics-view").isVisible() && await page.locator("#diagnostics-event-list").textContent().then((text) => text.includes("e2e-layout-observation")));
    record("重启后现场共享默认关闭", !fs.existsSync(sharePath) && await page.locator("#diagnostics-share-status").textContent().then((text) => text.includes("未共享")));
    record("诊断 E2E 无新增 pageerror", pageErrors.length === 0, pageErrors.join(" | "));
  } catch (error) {
    record("诊断 E2E 主流程", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }

  const failed = checks.filter((check) => !check.ok);
  console.log(`\n===== diagnostics E2E: ${checks.length - failed.length}/${checks.length} passed =====`);
  if (failed.length) {
    for (const check of failed) console.log(`  [FAIL] ${check.name}: ${check.detail}`);
    process.exit(1);
  }
  process.exit(0);
})();
