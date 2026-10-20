// M1-F6 e2e：跨会话记忆注入系统提示 + 「记忆」面板 CRUD + 重启持久化 + agentAutoMemory 开关
// + F8 追加：write_memory 工具端到端（tool_call → 执行 → 下一请求携带 tool 结果 → 落盘 → 面板可见）
//（隔离 userData + 回环假网关 + 假 key；等待一律 Node 侧 page.evaluate 轮询）。
// 跑法：node tests/agent-memory-integration.e2e.js（必须串行独占，不要与其他 Electron e2e 并发）
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("agent-memory-e2e");
delete process.env.PERSONAL_WORKBENCH_LLM_BASE_URL;
process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "e2e-fake-key-not-real";

const FAKE_KEY = "e2e-fake-key-not-real";
const USER_DATA = path.resolve(process.env.PERSONAL_WORKBENCH_USER_DATA);
const PRE_SEED_MARKER = "MEMO-MARKER-4455";
const PANEL_NOTE_MARKER = "PANEL-NOTE-MARKER-6612";
const MODEL = "claude-sonnet-4-6";
// F8 追加场景常量：触发词 / 落盘标记 / 工具调用 id（id 须匹配 llm-client 的白名单模式）
const TOOL_MEMO_TRIGGER = "写入一条工具记忆";
const TOOL_MEMO_MARKER = "TOOL-MEMO-6622";
const TOOL_MEMO_CALL_ID = "call_e2e_tool_memo_1";

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// Node 侧单发轮询：CDP 求值不受页面 CSP（script-src 'self'）限制（禁用 waitForFunction）。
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

const MODEL_LIST = ["claude-sonnet-4-6", "gpt-5.4"];

function sse(res, payload) {
  res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

// 隔离 userData 下 prefs：回环假网关 + 默认模型 + agentAutoMemory（默认 true，可被覆盖）
function writePrefs(overrides = {}) {
  fs.writeFileSync(
    path.join(USER_DATA, "workbench-prefs.json"),
    JSON.stringify({ llmBaseUrl: "", llmDefaultModel: MODEL, agentAutoMemory: true, ...overrides }, null, 2),
    "utf8"
  );
}

(async () => {
  // 假网关观测：每次请求体（取 system 段）与 Authorization 头
  const gatewayState = { bodies: [], authHeaders: [] };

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
        gatewayState.bodies.push(body);
        res.writeHead(200, { "Content-Type": "text/event-stream;charset=UTF-8" });

        // F8 追加场景路由：最新用户轮携带触发词且当前轮尚无工具结果时，脚本化返回 write_memory tool_call；
        // tool 结果跟进轮（last.role === "tool"）与其余既有场景一律走默认文本流，既有 9 条断言语义不变。
        const gatewayMessages = Array.isArray(body?.messages) ? body.messages : [];
        const gatewayLast = gatewayMessages[gatewayMessages.length - 1] || {};
        const gatewayLastUser = [...gatewayMessages].reverse().find((message) => message && message.role === "user");
        const gatewayLastUserText = typeof gatewayLastUser?.content === "string" ? gatewayLastUser.content : "";
        if (gatewayLast.role !== "tool" && gatewayLastUserText.includes(TOOL_MEMO_TRIGGER)) {
          sse(res, { choices: [{ index: 0, message: { content: "我先写入一条记忆。" } }] });
          sse(res, { choices: [{ index: 0, message: { tool_calls: [{ index: 0, id: TOOL_MEMO_CALL_ID, type: "function", function: { name: "write_memory", arguments: JSON.stringify({ type: "user", name: "e2e-tool-memo", content: `# 工具记忆\n${TOOL_MEMO_MARKER} 由 write_memory 工具端到端写入。` }) } }] } }] });
          sse(res, { choices: [{ index: 0, message: { content: null }, finish_reason: "tool_calls" }] });
          sse(res, { usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] });
          res.end();
          return;
        }

        sse(res, { choices: [{ index: 0, message: { role: "assistant", content: "" } }] });
        sse(res, { choices: [{ index: 0, message: { content: "已收到。" } }] });
        sse(res, { choices: [{ index: 0, message: { content: null }, finish_reason: "stop" }] });
        sse(res, { usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] });
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

  const systemOf = (body) => {
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const system = messages.find((message) => message && message.role === "system");
    return typeof system?.content === "string" ? system.content : "";
  };

  // 发送一条消息并等待假网关收到对应请求，返回该请求的 system 文本
  async function sendAndCaptureSystem(targetPage, text) {
    const before = gatewayState.bodies.length;
    await targetPage.locator("#agent-input").fill(text);
    await targetPage.locator("#agent-send").click();
    await waitFor(() => gatewayState.bodies.length > before, 20000, `gateway request for: ${text}`);
    return systemOf(gatewayState.bodies[gatewayState.bodies.length - 1]);
  }

  // 预置记忆：agent-memory/user/pre-seeded.md（frontmatter 按 manager.parseMemoryFile 的期望格式）
  const memoryDir = path.join(USER_DATA, "agent-memory", "user");
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.writeFileSync(
    path.join(memoryDir, "pre-seeded.md"),
    [
      "---",
      "id: user-pre-seeded",
      "type: user",
      "created: 2026-01-01T00:00:00.000Z",
      "updated: 2026-01-01T00:00:00.000Z",
      'tags: ["e2e", "seeded"]',
      "---",
      "",
      "# 预置记忆",
      "",
      `${PRE_SEED_MARKER}：这条记忆由 e2e 预置，用于验证跨会话系统提示注入。`,
      ""
    ].join("\n"),
    "utf8"
  );

  let app = null;
  let page = null;
  const launch = async () => {
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (error) => console.log(`PAGE-ERROR: ${String(error).slice(0, 400)}`));
    page.on("console", (message) => { if (message.type() === "error") console.log(`PAGE-CONSOLE-ERROR: ${message.text().slice(0, 400)}`); });
    await page.waitForTimeout(1200);
    await page.locator("#nav-agent-chat").click();
    await page.locator("#agent-chat-view").waitFor({ state: "visible" });
  };
  const closeApp = async () => {
    if (!app) return;
    await page.waitForTimeout(400);
    await app.close().catch(() => {});
    app = null;
    page = null;
  };

  try {
    await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.address().port}`;
    writePrefs({ llmBaseUrl: baseUrl });

    await launch();

    // ① 首条消息：system 含预置记忆标记（注入生效）
    const firstSystem = await sendAndCaptureSystem(page, "第一条消息");
    record(
      "pre-seeded memory injected into system prompt",
      firstSystem.includes("【跨会话记忆】") && firstSystem.includes(PRE_SEED_MARKER),
      `system bytes=${firstSystem.length}`
    );
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-messages")?.textContent.includes("已收到")), 20000, "first reply");

    // ② 打开「记忆」面板：列表含预置条目 + 统计（marker 经 evaluate 参数传入，页面闭包拿不到 Node 常量）
    await page.locator("#agent-memory-button").click();
    await waitFor(() => page.evaluate((marker) => {
      const panel = document.querySelector("#agent-memory-panel");
      return Boolean(
        panel && !panel.hidden &&
        panel.textContent.includes("pre-seeded") &&
        panel.textContent.includes(marker) &&
        panel.querySelector("#agent-memory-stats")?.textContent.includes("1 条")
      );
    }, PRE_SEED_MARKER), 10000, "memory panel lists pre-seeded entry with stats");
    record("memory panel lists pre-seeded entry with stats", true);

    // ③ 面板手动新增 demo-note → 列表出现 → 下一条消息 system 含其内容
    await page.locator("#agent-memory-type").selectOption("user");
    await page.locator("#agent-memory-name").fill("demo-note");
    await page.locator("#agent-memory-content").fill(`# 面板新增\n${PANEL_NOTE_MARKER} 手动保存的记忆。`);
    await page.locator("#agent-memory-save").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-memory-panel")?.textContent.includes("demo-note")), 10000, "panel lists demo-note after save");
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-memory-stats")?.textContent.includes("2 条")), 10000, "stats shows 2 entries");
    record("panel manual save adds demo-note", true);

    const secondSystem = await sendAndCaptureSystem(page, "第二条消息");
    record("demo-note content injected into next request", secondSystem.includes(PANEL_NOTE_MARKER), `system bytes=${secondSystem.length}`);
    await waitFor(() => page.evaluate(() => (document.querySelector("#agent-messages")?.textContent.match(/已收到/g) || []).length >= 2), 20000, "second reply");

    // ④ 面板删除 demo-note（window.confirm 二次确认）→ 列表消失 + 文件删除证据
    // 上一步点击「发送」属于点击面板外，面板已按 popover 惯例关闭——重新打开后再删除
    await page.locator("#agent-memory-button").click();
    await waitFor(() => page.evaluate(() => {
      const panel = document.querySelector("#agent-memory-panel");
      return Boolean(panel && !panel.hidden && panel.textContent.includes("demo-note"));
    }), 10000, "panel reopened with demo-note listed");
    page.once("dialog", (dialog) => { void dialog.accept(); });
    await page.locator('.agent-memory-item[data-memory-key="user/demo-note"] .agent-memory-delete').click();
    await waitFor(() => page.evaluate(() => {
      const panel = document.querySelector("#agent-memory-panel");
      return Boolean(panel && !panel.textContent.includes("demo-note"));
    }), 10000, "panel removes demo-note after delete");
    const noteFileGone = !fs.existsSync(path.join(memoryDir, "demo-note.md"));
    record("panel delete removes demo-note (file gone)", noteFileGone, noteFileGone ? "" : "demo-note.md still exists");

    // ⑤ 重启 → 预置记忆仍注入；已删除的 demo-note 不再注入
    await closeApp();
    await launch();
    const restartSystem = await sendAndCaptureSystem(page, "重启后的消息");
    record("pre-seeded memory persists across restart", restartSystem.includes(PRE_SEED_MARKER), `system bytes=${restartSystem.length}`);
    record("deleted demo-note no longer injected", !restartSystem.includes(PANEL_NOTE_MARKER), "");

    // ⑤.5（F8 追加）write_memory 工具端到端：模型返回 write_memory tool_call（requires_approval=false，无审批直执行）
    // → 下一请求携带 tool 结果 → 记忆以同源 userData 落盘 user/e2e-tool-memo.md → 记忆面板可见。
    await waitFor(() => page.evaluate(() => !document.querySelector("#agent-send")?.disabled), 20000, "previous run settled before write_memory turn");
    const toolMemoBefore = gatewayState.bodies.length;
    await page.locator("#agent-input").fill(TOOL_MEMO_TRIGGER);
    await page.locator("#agent-send").click();
    await waitFor(() => gatewayState.bodies.length > toolMemoBefore + 1, 20000, "write_memory follow-up request");
    const followUpBody = gatewayState.bodies[gatewayState.bodies.length - 1];
    const followUpMessages = Array.isArray(followUpBody?.messages) ? followUpBody.messages : [];
    const toolResultMessage = followUpMessages.find((message) => message && message.role === "tool" && message.tool_call_id === TOOL_MEMO_CALL_ID);
    const toolResultContent = typeof toolResultMessage?.content === "string" ? toolResultMessage.content : "";
    record(
      "write_memory tool result carried into follow-up request",
      Boolean(toolResultMessage) && toolResultContent.includes('"ok":true') && toolResultContent.includes("user-e2e-tool-memo"),
      `tool message=${toolResultContent.slice(0, 120)}`
    );
    const toolMemoPath = path.join(memoryDir, "e2e-tool-memo.md");
    await waitFor(() => fs.existsSync(toolMemoPath), 10000, "tool-written memory file on disk");
    const toolMemoFile = fs.readFileSync(toolMemoPath, "utf8");
    record(
      "write_memory tool writes agent-memory/user/e2e-tool-memo.md",
      toolMemoFile.includes(TOOL_MEMO_MARKER) && toolMemoFile.includes("id: user-e2e-tool-memo"),
      `bytes=${toolMemoFile.length}`
    );
    await waitFor(() => page.evaluate(() => !document.querySelector("#agent-send")?.disabled), 20000, "write_memory run settled");
    await page.locator("#agent-memory-button").click();
    await waitFor(() => page.evaluate((marker) => {
      const panel = document.querySelector("#agent-memory-panel");
      return Boolean(panel && !panel.hidden && panel.textContent.includes("e2e-tool-memo") && panel.textContent.includes(marker));
    }, TOOL_MEMO_MARKER), 10000, "memory panel shows tool-written e2e-tool-memo");
    record("memory panel shows e2e-tool-memo written by tool", true);

    // ⑥ agentAutoMemory 开关消费：false 时重启后不再注入
    await closeApp();
    writePrefs({ llmBaseUrl: baseUrl, agentAutoMemory: false });
    await launch();
    const switchedOffSystem = await sendAndCaptureSystem(page, "开关关闭后的消息");
    record(
      "agentAutoMemory=false disables memory injection",
      !switchedOffSystem.includes(PRE_SEED_MARKER) && !switchedOffSystem.includes("【跨会话记忆】"),
      `system bytes=${switchedOffSystem.length}`
    );

    // ⑦ 全程假网关只收到假 key
    const badAuth = gatewayState.authHeaders.filter((value) => value !== `Bearer ${FAKE_KEY}`);
    record("gateway only received fake key", gatewayState.authHeaders.length > 0 && badAuth.length === 0, `${gatewayState.authHeaders.length} requests, bad=${badAuth.length}`);
  } catch (error) {
    // 失败时抓取面板与 UI 诊断，帮助定位（不掩盖原始错误）
    try {
      if (page) {
        const dump = await page.evaluate(() => {
          const panel = document.querySelector("#agent-memory-panel");
          return {
            panelExists: Boolean(panel),
            panelHidden: panel ? panel.hidden : null,
            skeleton: panel ? String(panel.dataset.skeleton || "") : "",
            text: (panel?.textContent || "").slice(0, 400)
          };
        });
        console.log(`PANEL-DUMP: ${JSON.stringify(dump)}`);
      }
    } catch {}
    record("e2e run", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    gateway.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
