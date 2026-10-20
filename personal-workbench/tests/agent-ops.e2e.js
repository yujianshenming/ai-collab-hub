// Phase D E2E：真实 UI 运维能力 —— 搜索会话/Skill/子代理、查看预算与诊断、
// 导出审计时间线并确认导出内容不含凭据。
// 使用隔离 userData、临时工作区和回环假网关，不调用真实模型费用。
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const ROOT = path.join(__dirname, "..");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ops-e2e-user-"));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ops-e2e-workspace-"));
const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ops-e2e-export-"));
const fixturePath = path.join(workspace, "ops-fixture.txt");
fs.writeFileSync(fixturePath, "ops fixture content", "utf8");

const FAKE_API_KEY = "agent-ops-e2e-fake-key";

function sendSse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// 回环假网关：第一轮让模型调用 read_file（产生工具审计与 usage），第二轮给出终稿。
function createGateway() {
  const requests = [];
  let toolRequestSent = false;

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url.startsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "claude-sonnet-4-6" }] }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch {}
      requests.push({ authorization: req.headers.authorization || "", body: parsed });
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      if (!toolRequestSent) {
        toolRequestSent = true;
        sendSse(res, {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call_ops_read",
                type: "function",
                function: { name: "read_file", arguments: JSON.stringify({ path: "ops-fixture.txt" }) }
              }]
            }
          }]
        });
        sendSse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
        sendSse(res, { usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } });
      } else {
        sendSse(res, { choices: [{ delta: { content: "ops fixture 已读取完毕。" } }] });
        sendSse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
        sendSse(res, { usage: { prompt_tokens: 150, completion_tokens: 25, total_tokens: 175 } });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  return { server, requests };
}

async function waitFor(fn, timeoutMs = 30000, label = "状态") {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待${label}超时`);
}

function removeTempDirectory(target) {
  try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
}

(async () => {
  const gateway = createGateway();
  let app;
  try {
    await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.server.address().port}`;
    const env = {
      ...process.env,
      PERSONAL_WORKBENCH_USER_DATA: userData,
      PERSONAL_WORKBENCH_LLM_API_KEY: FAKE_API_KEY,
      PERSONAL_WORKBENCH_LLM_BASE_URL: baseUrl
    };
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1000);

    await page.evaluate((root) => window.workbench.setWorkbenchPrefs({ agentWorkspaceRoots: [root] }), workspace);
    // 自动批准工具审批，让运行产生真实的工具审计与预算记录。
    await page.evaluate(() => {
      window.__opsEvents = [];
      window.workbench.onAgentEvent((event) => {
        window.__opsEvents.push(event);
        if (event?.type === "approval-request") {
          void window.workbench.agentApproval({ approvalId: event.approvalId, decision: "allow" });
        }
        if (window.__opsEvents.length > 500) window.__opsEvents.shift();
      });
    });

    const created = await page.evaluate(() => window.workbench.agentCreateSession("claude-sonnet-4-6"));
    assert.equal(created.ok, true);
    await page.evaluate((sessionId) => window.workbench.agentRenameSession(sessionId, "运维检索会话"), created.session.id);

    const sent = await page.evaluate((sessionId) => window.workbench.agentSend({
      sessionId,
      model: "claude-sonnet-4-6",
      text: "请读取 ops-fixture.txt 并总结。"
    }), created.session.id);
    assert.equal(sent.ok, true);

    await waitFor(async () => {
      const events = await page.evaluate(() => window.__opsEvents || []);
      return events.some((event) => event.type === "run-finished" && event.status !== "failed");
    }, 30000, "Agent 运行完成");

    // ---- 真实 UI：进入对话视图后打开运维面板 ----
    await page.locator("#nav-agent-chat").click();
    await page.click("#agent-ops-button");
    await waitFor(async () => page.evaluate(() => {
      const panel = document.querySelector("#agent-ops-panel");
      return !!panel && !panel.hidden && panel.querySelector("[data-agent-search-input]") !== null;
    }), 15000, "运维面板展开");

    // 诊断摘要必须出现在面板上，而不是只能从 IPC 拿到。
    const summaryText = await page.evaluate(() => document.querySelector("#agent-ops-panel .agent-ops-summary")?.textContent || "");
    assert.match(summaryText, /会话\s*\d+/);
    assert.match(summaryText, /子代理\s*\d+/);

    // ---- 真实 UI：搜索会话 ----
    await page.fill("#agent-ops-panel [data-agent-search-input]", "运维检索");
    await page.click("#agent-ops-panel [data-agent-search-submit]");
    await waitFor(async () => page.evaluate(() => {
      const results = document.querySelector("#agent-ops-panel [data-agent-search-results]");
      return !!results && results.textContent.includes("运维检索会话");
    }), 15000, "搜索结果出现");
    const resultsHtml = await page.evaluate(() => document.querySelector("#agent-ops-panel [data-agent-search-results]")?.innerHTML || "");
    assert.ok(resultsHtml.includes("会话"), "结果应标注 kind");
    assert.ok(!resultsHtml.includes(FAKE_API_KEY), "搜索结果不得泄露凭据");

    // 无匹配时给出明确文案，而不是静默空白。
    await page.fill("#agent-ops-panel [data-agent-search-input]", "zzz-不存在的关键词-zzz");
    await page.click("#agent-ops-panel [data-agent-search-submit]");
    await waitFor(async () => page.evaluate(() => (
      document.querySelector("#agent-ops-panel [data-agent-search-results]")?.textContent || ""
    ).includes("没有匹配结果")), 15000, "空结果提示");

    // 搜索结果必须经过转义：注入脚本标记不得成为真实元素。
    await page.fill("#agent-ops-panel [data-agent-search-input]", "<img src=x onerror=window.__opsXss=1>");
    await page.click("#agent-ops-panel [data-agent-search-submit]");
    await page.waitForTimeout(400);
    const xssFired = await page.evaluate(() => window.__opsXss === 1);
    assert.equal(xssFired, false, "搜索输入回显必须转义");

    // ---- 预算：UI 与 IPC 都应看到本次 run 的真实用量 ----
    const budgets = await page.evaluate(() => window.workbench.agentListBudgets());
    assert.equal(budgets.ok, true);
    assert.ok(Array.isArray(budgets.budgets) && budgets.budgets.length >= 1, "应有预算记录");
    const totalTokens = budgets.budgets.reduce((sum, item) => sum + (Number(item.totalTokens) || 0), 0);
    assert.ok(totalTokens > 0, `预算应累计真实 token，实际 ${totalTokens}`);
    const budgetText = await page.evaluate(() => document.querySelector("#agent-ops-panel .agent-ops-budget")?.textContent || "");
    assert.match(budgetText, /tokens/);

    // ---- 审计：工具调用必须留痕 ----
    const auditPath = path.join(userData, "agent-audit", "events.jsonl");
    assert.equal(fs.existsSync(auditPath), true, "审计日志文件应存在");
    const auditRows = fs.readFileSync(auditPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.ok(auditRows.some((row) => row.toolName === "read_file"), "read_file 必须进入审计");

    // ---- 真实 UI：导出时间线（目录对话框由主进程打桩）----
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, exportDir);
    await page.click("#agent-ops-panel [data-agent-export-timeline]");
    await waitFor(async () => fs.readdirSync(exportDir).some((name) => name.startsWith("agent-timeline-")), 15000, "时间线导出落盘");

    const exported = fs.readdirSync(exportDir).filter((name) => name.startsWith("agent-timeline-"));
    assert.equal(exported.length, 1);
    const exportedRaw = fs.readFileSync(path.join(exportDir, exported[0]), "utf8");
    // 导出内容不得含凭据。
    assert.ok(!exportedRaw.includes(FAKE_API_KEY), "导出文件不得包含 API key");
    assert.ok(!/Bearer\s+\S/i.test(exportedRaw), "导出文件不得包含 Bearer 凭据");
    const exportedJson = JSON.parse(exportedRaw);
    assert.ok(Array.isArray(exportedJson.events), "导出应包含 events 数组");
    assert.ok(exportedJson.events.some((item) => item.toolName === "read_file"), "导出时间线应含 read_file 事件");

    // 网关确实收到带认证的请求，但凭据只存在于主进程侧。
    assert.ok(gateway.requests.length >= 2);
    assert.ok(gateway.requests.every((item) => item.authorization.includes(FAKE_API_KEY)));
    const rendererLeak = await page.evaluate(() => JSON.stringify(window.workbench || {}));
    assert.ok(!rendererLeak.includes(FAKE_API_KEY), "renderer 不得持有凭据");

    console.log("PASS agent ops search diagnostics budget audit timeline-export credential-isolation");
  } finally {
    await app?.close().catch(() => {});
    await new Promise((resolve) => gateway.server.close(resolve));
    removeTempDirectory(userData);
    removeTempDirectory(workspace);
    removeTempDirectory(exportDir);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
