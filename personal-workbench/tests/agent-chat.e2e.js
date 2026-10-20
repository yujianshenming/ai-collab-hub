// P1 e2e：模型接入 + 基础对话（隔离 userData + 回环假网关）。
// 跑法：node tests/agent-chat.e2e.js（必须串行，不要与 npm test 并发）
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("agent-chat-e2e");
delete process.env.PERSONAL_WORKBENCH_LLM_BASE_URL;
process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "e2e-fake-key-not-real";

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// Node 侧单发轮询：CDP 求值不受页面 CSP（script-src 'self'）限制，
// 规避 Playwright 内置页面等待重轮询时主世界 eval 被 CSP 拒绝的问题。
async function waitFor(fn, timeoutMs, label) {
  const started = Date.now();
  for (;;) {
    let ok = false;
    try { ok = Boolean(await fn()); } catch {}
    if (ok) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// 假网关模型表：含垃圾项、显示名归并对、非对话模型（模拟公司 /models 字符串数组）
const MODEL_LIST = [
  "completions", "jmJkd995Dc",
  "Claude Opus 4.6", "claude-opus-4-6", "claude-sonnet-4-6",
  "gpt-5.4", "gpt-5.5", "gemini-3.1-pro-preview",
  "text-embedding-v4", "dall-e-3"
];

function sse(res, payload) {
  res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

(async () => {
  // F8：捕获网关收到的 /chat/completions 请求体，用于断言系统提示注入（项目摘要【项目信息】段）
  const gatewayBodies = [];

  const gateway = http.createServer((req, res) => {
    if (req.method === "GET" && req.url.startsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(MODEL_LIST));
      return;
    }
    if (req.method === "POST" && req.url.startsWith("/chat/completions")) {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let body = null;
        try { body = JSON.parse(raw); } catch {}
        gatewayBodies.push(body);
        res.writeHead(200, { "Content-Type": "text/event-stream;charset=UTF-8" });
        sse(res, { choices: [{ index: 0, delta: { role: "assistant", content: "你好，" } }] });
        sse(res, { choices: [{ index: 0, delta: { content: "我是假网关模型。" }, finish_reason: "stop" }] });
        sse(res, { usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] });
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

  let app;
  try {
    await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.address().port}`;
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    let page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);

    // 1) 设置保存回环 URL（走 prefs 生效路径；回环地址不弹风险确认）
    await page.locator("#menu-more-button").click();
    await page.locator("#menu-prefs-button").click();
    await page.locator('[data-settings-category="ai"]').click();
    await page.locator("#pref-ai-url").fill(baseUrl);
    await page.locator("#pref-ai-url-save").click();
    await page.waitForTimeout(400);
    const savedBase = await page.evaluate(() => window.workbench.aiGetConfig().then((c) => c.baseUrl));
    record("settings base url saved", savedBase === baseUrl, savedBase);

    // 2) 获取模型 → 分族 + 归并 + 过滤 + 非对话默认隐藏
    await page.locator("#pref-ai-refresh-models").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#pref-ai-test-result")?.textContent.includes("共")), 15000, "catalog summary");
    await page.locator("#pref-ai-model-button").click();
    await page.waitForSelector("#pref-ai-model-panel .agent-picker-item", { timeout: 5000 });
    const pickerState = await page.evaluate(() => ({
      merged: Boolean(document.querySelector('#pref-ai-model-panel [data-model-id="claude-opus-4-6"]')),
      junkGone: !document.querySelector('#pref-ai-model-panel [data-model-id="jmJkd995Dc"]'),
      nonChatHidden: !document.querySelector('#pref-ai-model-panel [data-model-id="dall-e-3"]')
    }));
    record("catalog merge/alias", pickerState.merged, JSON.stringify(pickerState));
    record("catalog junk filtered", pickerState.junkGone, "");
    record("non-chat hidden by default", pickerState.nonChatHidden, "");
    await page.locator('#pref-ai-model-panel [data-model-id="claude-sonnet-4-6"]').click();
    await page.waitForTimeout(300);

    // 3) 关闭设置 → 对话视图 → 发消息 → 流式渲染完成
    await page.locator("#prefs-dialog").evaluate((node) => node.close());
    await page.locator("#nav-agent-chat").click();
    await page.locator("#agent-chat-view").waitFor({ state: "visible" });
    await page.locator("#agent-input").fill("你好");
    await page.locator("#agent-send").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-messages")?.textContent.includes("我是假网关模型")), 20000, "first streamed reply");
    record("streamed reply rendered", true);
    // 项目摘要注入系统提示（默认根目录 = <home>/Documents/ai-collab-hub 仓库，含 README）：
    // 主进程启动时预热摘要文本，run 开始时 runtime 同步取用并拼【项目信息】段（agent-runtime.js buildSystemPrompt）。
    const projectSummaryInjected = gatewayBodies.some((body) => {
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const system = messages.find((message) => message && message.role === "system");
      const content = typeof system?.content === "string" ? system.content : "";
      return content.includes("【项目信息】") && content.includes("# 项目摘要");
    });
    record("project summary injected into system prompt", projectSummaryInjected, `captured=${gatewayBodies.length} requests`);
    const meter = await page.locator("#agent-context-meter").textContent();
    record("context meter updated", /≈/.test(meter || ""), meter);

    // 4) 重启应用：会话持久化
    await page.waitForTimeout(600);
    await app.close();
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    await page.locator("#nav-agent-chat").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-session-list")?.textContent.includes("你好")), 10000, "session persisted");
    record("session persisted across restart", true);

    // 5) 会话重命名（行内编辑，不依赖 window.prompt）
    // .agent-session-actions 由 CSS :hover 显示（display:none → inline-flex），
    // 故先 hover 会话项再点击；force:true 对 display:none 元素无效（Playwright 抛 Element is not visible）。
    await page.locator(".agent-session-item").first().hover();
    await page.locator(".agent-session-rename").first().click();
    await page.waitForSelector(".agent-session-rename-input", { timeout: 5000 });
    record("inline rename input appears", true);
    await page.locator(".agent-session-rename-input").fill("改过的名字");
    await page.locator(".agent-session-rename-input").press("Enter");
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-session-list")?.textContent.includes("改过的名字")), 5000, "session renamed");
    record("session renamed", true);

    // 6) Enter 发送 / Ctrl+Enter 换行
    await page.locator("#agent-input").fill("换行测试");
    await page.locator("#agent-input").press("Control+Enter");
    await page.waitForTimeout(150);
    const ctrlEnterValue = await page.locator("#agent-input").inputValue();
    record("ctrl+enter inserts newline (keeps draft)", ctrlEnterValue.includes("换行测试") && ctrlEnterValue.includes("\n"), JSON.stringify(ctrlEnterValue));
    await page.locator("#agent-input").fill("第二条");
    await page.locator("#agent-input").press("Enter");
    await waitFor(() => page.evaluate(() => (document.querySelector("#agent-messages")?.textContent.match(/我是假网关模型/g) || []).length >= 2), 20000, "second reply");
    record("enter sends message", true);
  } catch (error) {
    record("e2e run", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    gateway.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
