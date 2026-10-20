// M1-F7 e2e：上下文口径统一（meter = session.contextConfig.windowSize）+ 预设切换落盘 +
// 手动立即压缩（真调 LLM 总结 → 写回会话 → 摘要块渲染）+ 重启持久化 + 假 key。
//（隔离 userData + 回环假网关 + 预置会话文件；等待一律 Node 侧 page.evaluate 轮询，禁用 waitForFunction）
// 跑法：node tests/agent-context.e2e.js（必须串行独占，不要与其他 Electron e2e 并发）
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("agent-context-e2e");
delete process.env.PERSONAL_WORKBENCH_LLM_BASE_URL;
process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "e2e-fake-key-not-real";

const FAKE_KEY = "e2e-fake-key-not-real";
const USER_DATA = path.resolve(process.env.PERSONAL_WORKBENCH_USER_DATA);
const SESSION_ID = "ctxe2eseed01";
const SESSION_TITLE = "预置上下文会话";
const MODEL = "claude-sonnet-4-6";
const SUMMARY_MARKER = "E2E-SUMMARY-MARKER";
const SESSION_DIR = path.join(USER_DATA, "agent-sessions");
const SESSION_FILE = path.join(SESSION_DIR, `${SESSION_ID}.json`);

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

function readSessionFile() {
  try { return JSON.parse(fs.readFileSync(SESSION_FILE, "utf8")); } catch { return null; }
}

const MODEL_LIST = ["claude-sonnet-4-6", "gpt-5.4"];

function sse(res, payload) {
  res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

// 隔离 userData 下 prefs：回环假网关 + 默认模型 + 自动压缩开启
function writePrefs(overrides = {}) {
  fs.writeFileSync(
    path.join(USER_DATA, "workbench-prefs.json"),
    JSON.stringify({ llmBaseUrl: "", llmDefaultModel: MODEL, agentAutoCompact: true, ...overrides }, null, 2),
    "utf8"
  );
}

// 预置会话：30 条 user/assistant 消息、contextConfig {windowSize:128000}、skills:[]（与 agent-store 净化口径一致）
function seedSession() {
  fs.mkdirSync(SESSION_DIR, { recursive: true });
  const now = new Date().toISOString();
  const messages = [];
  for (let i = 0; i < 15; i++) {
    messages.push({ id: `seed-u${i}`, role: "user", content: `第 ${i} 轮用户消息：请分析第 ${i} 个问题。`, createdAt: now });
    messages.push({ id: `seed-a${i}`, role: "assistant", content: `第 ${i} 轮助手回复：这是第 ${i} 个问题的结论。`, createdAt: now });
  }
  fs.writeFileSync(
    SESSION_FILE,
    JSON.stringify({
      id: SESSION_ID,
      title: SESSION_TITLE,
      model: MODEL,
      messages,
      skills: [],
      contextConfig: { windowSize: 128000 },
      createdAt: now,
      updatedAt: now
    }, null, 2),
    "utf8"
  );
  return messages.length;
}

// 总结类请求判定：压缩器 summarize 提示词特征（单条 user 消息、含“请用简洁的语言总结”）
const isSummaryRequest = (body) => Array.isArray(body?.messages)
  && body.messages.some((m) => m && typeof m.content === "string" && m.content.includes("请用简洁的语言总结"));

(async () => {
  const gatewayState = { bodies: [], authHeaders: [], summaryRequests: 0 };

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
        const summary = isSummaryRequest(body);
        if (summary) gatewayState.summaryRequests += 1;
        res.writeHead(200, { "Content-Type": "text/event-stream;charset=UTF-8" });
        sse(res, { choices: [{ index: 0, message: { role: "assistant", content: "" } }] });
        sse(res, { choices: [{ index: 0, message: { content: summary ? `${SUMMARY_MARKER}：前 15 轮对话的要点已汇总。` : "已收到。" } }] });
        sse(res, { choices: [{ index: 0, message: { content: null }, finish_reason: "stop" }] });
        sse(res, { usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] });
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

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
  const openSeededSession = async () => {
    await waitFor(
      () => page.evaluate((id) => Boolean(document.querySelector(`#agent-session-list [data-session-id="${id}"]`)), SESSION_ID),
      10000,
      "seeded session listed"
    );
    await page.locator(`.agent-session-open[data-session-id="${SESSION_ID}"]`).click();
  };

  try {
    await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.address().port}`;
    writePrefs({ llmBaseUrl: baseUrl });
    const seededCount = seedSession();

    await launch();

    // ① 打开预置会话（128k 窗口）→ meter 显示 128k 口径（与 session.contextConfig.windowSize 同源，不再读 prefs.agentContextBudget）
    await openSeededSession();
    await waitFor(
      () => page.evaluate(() => /128k/.test(document.querySelector("#agent-context-meter")?.textContent || "")),
      10000,
      "meter shows 128k window"
    );
    record("meter shows session window (128k)", true);

    // ② 打开上下文面板：预设（经 IPC 读取）当前为 128k → 切到 256k → 会话文件落盘 + meter 同步
    await page.locator("#agent-context-button").click();
    await waitFor(() => page.evaluate(() => {
      const panel = document.querySelector("#agent-context-panel");
      return Boolean(panel && !panel.hidden && (panel.querySelector("#agent-context-preset")?.options.length || 0) >= 4);
    }), 10000, "context panel opened with presets");
    const presetBefore = await page.evaluate(() => document.querySelector("#agent-context-preset")?.value || "");
    record("context panel preset reflects session window", presetBefore === "128000", `value=${presetBefore}`);
    await page.locator("#agent-context-preset").selectOption("256000");
    await waitFor(() => readSessionFile()?.contextConfig?.windowSize === 256000, 10000, "windowSize persisted 256000");
    record("window preset switch persisted to session file", true);
    await waitFor(
      () => page.evaluate(() => /256k/.test(document.querySelector("#agent-context-meter")?.textContent || "")),
      10000,
      "meter switched to 256k"
    );
    record("meter switched to 256k", true);

    // ③ 普通对话往返：context-usage 事件的 budget 与会话窗口同源（若 runtime 仍用 getBudget=131072，meter 会被改成 131k）
    await page.locator("#agent-input").fill("口径检查");
    await page.locator("#agent-send").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-messages")?.textContent.includes("已收到")), 20000, "chat reply");
    const meterAfterRun = await page.locator("#agent-context-meter").textContent();
    record("context-usage keeps session window口径 after run", /256k/.test(meterAfterRun || ""), meterAfterRun);

    // ④ 立即压缩（force）：重开面板 → 点击 → 假网关收到总结类请求 → 会话被摘要替换 → 摘要块渲染
    await page.locator("#agent-context-button").click();
    await waitFor(() => page.evaluate(() => {
      const panel = document.querySelector("#agent-context-panel");
      return Boolean(panel && !panel.hidden && panel.querySelector("#agent-context-compact"));
    }), 10000, "context panel reopened");
    const summaryBefore = gatewayState.summaryRequests;
    await page.locator("#agent-context-compact").click();
    await waitFor(() => gatewayState.summaryRequests > summaryBefore, 20000, "summarize request to gateway");
    record("manual compact triggers summarize request", true);
    await waitFor(() => {
      const session = readSessionFile();
      return Boolean(session
        && session.messages[0]?.role === "system"
        && String(session.messages[0].content).includes("历史对话总结")
        && session.messages.length < seededCount + 2);
    }, 20000, "session file replaced by summary");
    record("session file replaced (head is summary system message)", true);
    const summaryInFile = String(readSessionFile()?.messages?.[0]?.content || "");
    record("summary content comes from fake gateway", summaryInFile.includes(SUMMARY_MARKER), `head=${summaryInFile.slice(0, 60)}`);
    await waitFor(() => page.evaluate((marker) => Boolean(
      document.querySelector("#agent-messages .agent-summary-block")
      && document.querySelector("#agent-messages")?.textContent.includes(marker)
    ), SUMMARY_MARKER), 15000, "summary block rendered");
    record("summary block rendered in chat view", true);
    const statusText = await page.evaluate(() => document.querySelector("#agent-chat-status")?.textContent || "");
    record("compact status reported", statusText.includes("已压缩"), statusText);

    // ⑤ 重启 → 摘要仍在（持久化）
    await closeApp();
    await launch();
    await openSeededSession();
    await waitFor(() => page.evaluate(() => Boolean(document.querySelector("#agent-messages .agent-summary-block"))), 15000, "summary block after restart");
    const fileAfterRestart = readSessionFile();
    record(
      "summary block persists across restart",
      Boolean(fileAfterRestart?.messages?.[0]?.role === "system" && String(fileAfterRestart.messages[0].content).includes("历史对话总结")),
      `len=${fileAfterRestart?.messages?.length}`
    );

    // ⑥ 全程假 key
    const badAuth = gatewayState.authHeaders.filter((value) => value !== `Bearer ${FAKE_KEY}`);
    record("gateway only received fake key", gatewayState.authHeaders.length > 0 && badAuth.length === 0, `${gatewayState.authHeaders.length} requests, bad=${badAuth.length}`);
  } catch (error) {
    // 失败时抓取关键 UI 状态，帮助定位（不掩盖原始错误）
    try {
      if (page) {
        const dump = await page.evaluate(() => {
          const panel = document.querySelector("#agent-context-panel");
          return {
            meter: document.querySelector("#agent-context-meter")?.textContent || "",
            panelExists: Boolean(panel),
            panelHidden: panel ? panel.hidden : null,
            panelText: (panel?.textContent || "").slice(0, 300),
            summaryBlocks: document.querySelectorAll("#agent-messages .agent-summary-block").length,
            status: document.querySelector("#agent-chat-status")?.textContent || ""
          };
        });
        console.log(`UI-DUMP: ${JSON.stringify(dump)}`);
      }
      console.log(`SESSION-FILE: ${JSON.stringify(readSessionFile() || null, null, 2)?.slice(0, 600)}`);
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
