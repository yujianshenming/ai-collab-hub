// F3 e2e：审批管道 + 对话视图工具/审批卡（隔离 userData + 回环假网关，脚本化 SSE）。
// 跑法：node tests/agent-approval.e2e.js（必须串行单独跑，不要与 npm test 或其他 Electron e2e 并发）
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("agent-approval-e2e");
delete process.env.PERSONAL_WORKBENCH_LLM_BASE_URL;
process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "e2e-fake-key-not-real";

const FAKE_KEY = "e2e-fake-key-not-real";

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// Node 侧单发轮询：CDP 求值不受页面 CSP（script-src 'self'）限制，
// 规避 Playwright 内置页面等待重轮询时主世界 eval 被 CSP 拒绝的问题（禁用 waitForFunction）。
async function waitFor(fn, timeoutMs, label, intervalMs = 100) {
  const started = Date.now();
  for (;;) {
    let ok = false;
    try { ok = Boolean(await fn()); } catch {}
    if (ok) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// 假网关模型表（字符串数组形状，同公司 /models）
const MODEL_LIST = ["claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.4", "gemini-3.1-pro-preview"];

// 网关观测：每个请求的 Authorization 头 + 已发出的工具调用轮数（脚本路由依据）
const gatewayState = { authHeaders: [], toolTurns: 0 };

function sse(res, payload) {
  res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

// 有节奏地推进 SSE：给出侧留出可观测窗口（工具卡 done 态），末尾附假 usage 与 finish_reason
function streamScripted(res, events, delayMs = 90) {
  const list = events.concat([
    { usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] }
  ]);
  let index = 0;
  const writeNext = () => {
    if (index >= list.length) { res.end(); return; }
    sse(res, list[index]);
    index += 1;
    setTimeout(writeNext, delayMs);
  };
  writeNext();
}

function contentEvents(text, shape = "message") {
  return [{ choices: [{ index: 0, [shape === "delta" ? "delta" : "message"]: { content: text } }] }];
}

function deltaContentEvents(text) {
  return contentEvents(text, "delta");
}

(async () => {
  const gateway = http.createServer((req, res) => {
    gatewayState.authHeaders.push(String(req.headers.authorization || ""));
    if (req.method === "GET" && req.url.startsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(MODEL_LIST));
      return;
    }
    if (req.method === "POST" && req.url.startsWith("/chat/completions")) {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw); } catch {}
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const last = messages[messages.length - 1] || {};
        res.writeHead(200, { "Content-Type": "text/event-stream;charset=UTF-8" });

        if (last.role === "tool") {
          // 工具结果轮：拒绝/取消 → 正常收尾；允许 → 确认结果后收尾
          const denied = /用户拒绝|运行已取消/.test(String(last.content || ""));
          const text = denied
            ? ["好的，", "已取消。"]
            : ["工具执行成功，", "当前 node 版本以 v 开头。"];
          streamScripted(res, deltaContentEvents(text[0]).concat(deltaContentEvents(text[1])).concat([
            { choices: [{ delta: { content: null }, finish_reason: "stop" }] }
          ]));
          return;
        }

        // 新的用户轮：脚本化一次 execute_command 工具调用（第一轮 node --version，第二轮 node --help）
        gatewayState.toolTurns += 1;
        const first = gatewayState.toolTurns === 1;
        const command = first ? "node --version" : "node --help";
        const callId = first ? "call_1" : "call_2";
        streamScripted(res, [
          { choices: [{ index: 0, message: { content: "我先执行一条命令。" } }] },
          { choices: [{ index: 0, message: { tool_calls: [{ index: 0, id: callId, type: "function", function: { name: "execute_command", arguments: JSON.stringify({ command }) } }] } }] },
          { choices: [{ index: 0, message: { content: null }, finish_reason: "tool_calls" }] }
        ]);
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

    // 1) 设置保存回环 URL（走 prefs 生效路径）→ 获取模型 → 选择 claude-sonnet-4-6
    await page.locator("#menu-more-button").click();
    await page.locator("#menu-prefs-button").click();
    await page.locator('[data-settings-category="ai"]').click();
    await page.locator("#pref-ai-url").fill(baseUrl);
    await page.locator("#pref-ai-url-save").click();
    await page.waitForTimeout(400);
    await page.locator("#pref-ai-refresh-models").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#pref-ai-test-result")?.textContent.includes("共")), 15000, "catalog summary");
    await page.locator("#pref-ai-model-button").click();
    await page.waitForSelector('#pref-ai-model-panel [data-model-id="claude-sonnet-4-6"]', { timeout: 5000 });
    await page.locator('#pref-ai-model-panel [data-model-id="claude-sonnet-4-6"]').click();
    await page.waitForTimeout(300);
    await page.locator("#prefs-dialog").evaluate((node) => node.close());
    await page.locator("#nav-agent-chat").click();
    await page.locator("#agent-chat-view").waitFor({ state: "visible" });

    // 2) 第一条消息 → 审批卡（summary 含 node --version）
    await page.locator("#agent-input").fill("帮我看看 node 版本");
    await page.locator("#agent-send").click();
    await waitFor(() => page.evaluate(() => {
      const card = document.querySelector(".agent-tool-card-awaiting");
      return Boolean(card && (card.querySelector(".agent-tool-summary")?.textContent || "").includes("node --version"));
    }), 20000, "approval card with node --version summary");
    record("approval card appears with summary", true);
    const alwaysScopeUi = await page.evaluate(() => ({
      allow: Boolean(document.querySelector('.agent-approval-actions [data-approval-action="allow"]')),
      deny: Boolean(document.querySelector('.agent-approval-actions [data-approval-action="deny"]')),
      rememberHidden: document.querySelector(".agent-tool-card-awaiting .agent-approval-remember")?.hidden === true
    }));
    record("allow/deny buttons rendered", alwaysScopeUi.allow && alwaysScopeUi.deny, JSON.stringify(alwaysScopeUi));
    record("always scope hides remember checkbox", alwaysScopeUi.rememberHidden, "");

    // 3) 点「允许」→ 工具结果卡（done）→ 最终助手消息
    await page.locator('[data-approval-action="allow"]').click();
    await waitFor(() => page.evaluate(() => {
      const card = document.querySelector(".agent-tool-card-done");
      return Boolean(card && /v\d/.test(card.textContent || ""));
    }), 20000, "done tool card with node version", 50);
    record("done tool card after allow", true);
    await waitFor(() => page.evaluate(() => (document.querySelector("#agent-messages")?.textContent || "").includes("当前 node 版本以 v 开头")), 20000, "first final reply");
    record("final assistant reply after allow", true);
    // run-finished 后 openAgentSession 用持久化消息重建历史：等待「已调用」卡 + 工具结果折叠块就位
    await waitFor(() => page.evaluate(() => {
      const called = document.querySelector(".agent-tool-card-called");
      const result = document.querySelector(".agent-message-tool .agent-tool-result");
      return Boolean(
        called && result &&
        (called.textContent || "").includes("node --version") &&
        /v\d/.test(result.textContent || "")
      );
    }), 15000, "history rebuild with called card + tool result");
    record("history rebuild shows called card + tool result", true);

    // 4) 第二条消息 → 审批卡（node --help）→ 点「拒绝」→ 最终助手消息 + 拒绝态
    await waitFor(() => page.evaluate(() => !document.querySelector(".agent-tool-card-awaiting")), 10000, "first approval resolved");
    await page.locator("#agent-input").fill("再来一条，但这次先别执行");
    await page.locator("#agent-send").click();
    await waitFor(() => page.evaluate(() => {
      const card = document.querySelector(".agent-tool-card-awaiting");
      return Boolean(card && (card.querySelector(".agent-tool-summary")?.textContent || "").includes("node --help"));
    }), 20000, "second approval card");
    record("second approval card appears", true);
    await page.locator('[data-approval-action="deny"]').click();
    await waitFor(() => page.evaluate(() => (document.querySelector("#agent-messages")?.textContent || "").includes("已取消")), 20000, "deny final reply");
    record("final assistant reply after deny", true);
    // run-finished 后重建历史：等待拒绝结果折叠块（内容为持久化的 ok:false + 拒绝文案）就位
    await waitFor(() => page.evaluate(() => Array.from(document.querySelectorAll(".agent-message-tool .agent-tool-result"))
      .some((block) => block.textContent.includes("用户拒绝了该操作"))), 15000, "denied tool state in history");
    const denialState = await page.evaluate(() => {
      const text = document.querySelector("#agent-messages")?.textContent || "";
      const blocks = Array.from(document.querySelectorAll(".agent-message-tool .agent-tool-result"));
      return {
        hasCancelReply: text.includes("好的，已取消"),
        deniedBlock: blocks.some((block) => block.textContent.includes("用户拒绝了该操作"))
      };
    });
    record("denied tool state persisted in history", denialState.deniedBlock, JSON.stringify(denialState));
    record("deny reply mentions cancellation", denialState.hasCancelReply, "");

    // 5) 全程假网关只收到假 key（每个请求的 Authorization 都必须是假 key）
    const badAuth = gatewayState.authHeaders.filter((value) => value !== `Bearer ${FAKE_KEY}`);
    record(
      "gateway only received fake key",
      gatewayState.authHeaders.length > 0 && badAuth.length === 0,
      `${gatewayState.authHeaders.length} requests, bad=${badAuth.length}`
    );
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
