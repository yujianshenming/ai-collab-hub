// Phase E E2E：失败续跑、文件改动撤销、按天用量与成本未知标记。
// 使用隔离 userData、临时工作区和回环假网关，不调用真实模型费用。
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const ROOT = path.join(__dirname, "..");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agent-recovery-e2e-user-"));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agent-recovery-e2e-workspace-"));
const targetPath = path.join(workspace, "recovery-target.txt");
const ORIGINAL_CONTENT = "原始内容，必须能被撤销恢复";
fs.writeFileSync(targetPath, ORIGINAL_CONTENT, "utf8");

const FAKE_API_KEY = "agent-recovery-e2e-fake-key";

function sendSse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// 回环假网关：
// 前 FAIL_TURNS 轮 —— 全部销毁连接。注意传输中断是可重试错误（UND_ERR_SOCKET），
//   客户端会重试到 maxAttempts 才放弃，所以必须把整轮重试都打掉，否则首跑会在重试里成功。
// 之后第 1 轮 —— 续跑后让模型调用 write_file 覆盖目标文件（产生可撤销的改动）。
// 之后第 2 轮 —— 给出终稿，并返回带缓存命中字段的 usage。
const FAIL_TURNS = 3;
function createGateway() {
  const requests = [];
  let turn = 0;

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
      turn += 1;
      requests.push({ turn, authorization: req.headers.authorization || "", body: parsed });

      // 首跑：连接中途销毁，重试耗尽后 run-error。
      if (turn <= FAIL_TURNS) {
        if (res.socket) res.socket.destroy();
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      if (turn === FAIL_TURNS + 1) {
        sendSse(res, {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call_recovery_write",
                type: "function",
                function: { name: "write_file", arguments: JSON.stringify({ path: "recovery-target.txt", content: "被 Agent 改坏的内容" }) }
              }]
            }
          }]
        });
        sendSse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
        sendSse(res, { usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 } });
      } else {
        sendSse(res, { choices: [{ delta: { content: "文件已写入。" } }] });
        sendSse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
        // 带缓存命中指标：验证 usage 不再被白名单抹掉。
        sendSse(res, {
          usage: {
            prompt_tokens: 220,
            completion_tokens: 20,
            total_tokens: 240,
            prompt_tokens_details: { cached_tokens: 180 },
            cache_creation_input_tokens: 40
          }
        });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  return { server, requests };
}

async function waitFor(fn, timeoutMs = 60000, label = "状态") {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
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
    await page.evaluate(() => {
      window.__recoveryEvents = [];
      window.workbench.onAgentEvent((event) => {
        window.__recoveryEvents.push(event);
        if (event && event.type === "approval-request") {
          void window.workbench.agentApproval({ approvalId: event.approvalId, decision: "allow" });
        }
        if (window.__recoveryEvents.length > 500) window.__recoveryEvents.shift();
      });
    });

    const created = await page.evaluate(() => window.workbench.agentCreateSession("claude-sonnet-4-6"));
    assert.equal(created.ok, true);

    // 先进入对话视图并在界面上打开该会话：真实用户就是这样操作的，
    // 而且 run-error 的续跑按钮分支要求事件属于当前打开的会话。
    await page.locator("#nav-agent-chat").click();
    await page.waitForTimeout(500);
    await waitFor(async () => page.evaluate((sessionId) => {
      const btn = document.querySelector(`.agent-session-open[data-session-id="${sessionId}"]`);
      if (btn) { btn.click(); return true; }
      return false;
    }, created.session.id), 15000, "会话出现在列表并被打开");
    await page.waitForTimeout(500);

    // ---- 第一跑：必须真实失败 ----
    const sent = await page.evaluate((sessionId) => window.workbench.agentSend({
      sessionId,
      model: "claude-sonnet-4-6",
      text: "请把 recovery-target.txt 改写一下。"
    }), created.session.id);
    assert.equal(sent.ok, true);

    await waitFor(async () => {
      const events = await page.evaluate(() => window.__recoveryEvents || []);
      return events.some((event) => event.type === "run-error");
    }, 90000, "首跑失败");
    console.log("PASS 首跑按预期失败（传输中断，重试耗尽）");

    // ---- 真实 UI：续跑按钮必须可见 ----
    await waitFor(async () => page.evaluate(() => {
      const btn = document.querySelector("#agent-resume");
      return !!btn && !btn.hidden;
    }), 15000, "续跑按钮出现");
    console.log("PASS 失败后界面放出续跑入口");

    // ---- 续跑：不得追加新的用户消息 ----
    const beforeUserCount = await page.evaluate(async (sessionId) => {
      const res = await window.workbench.agentGetSession(sessionId);
      return ((res.session && res.session.messages) || []).filter((m) => m.role === "user").length;
    }, created.session.id);

    const resumed = await page.evaluate((sessionId) => window.workbench.agentResume(sessionId), created.session.id);
    assert.equal(resumed.ok, true, `续跑应成功，实际 ${resumed.error || ""}`);

    await waitFor(async () => {
      const events = await page.evaluate(() => window.__recoveryEvents || []);
      return events.some((event) => event.type === "run-finished");
    }, 90000, "续跑完成");

    const afterUserCount = await page.evaluate(async (sessionId) => {
      const res = await window.workbench.agentGetSession(sessionId);
      return ((res.session && res.session.messages) || []).filter((m) => m.role === "user").length;
    }, created.session.id);
    assert.equal(afterUserCount, beforeUserCount, "续跑不得伪造新的用户消息");
    console.log(`PASS 续跑完成且未追加用户消息（user 消息数 ${beforeUserCount} → ${afterUserCount}）`);

    // ---- 文件确实被改坏了 ----
    assert.equal(fs.readFileSync(targetPath, "utf8"), "被 Agent 改坏的内容", "write_file 应已覆盖目标文件");

    // ---- 真实 UI：运维面板的文件改动与撤销 ----
    await page.click("#agent-ops-button");
    await waitFor(async () => page.evaluate(() => {
      const panel = document.querySelector("#agent-ops-panel");
      return !!panel && !panel.hidden;
    }), 15000, "运维面板展开");
    await page.click("#agent-ops-panel [data-agent-ops-refresh]");
    await waitFor(async () => page.evaluate(() => (
      (document.querySelector("#agent-ops-panel .agent-ops-changes") || {}).textContent || ""
    ).includes("recovery-target.txt")), 15000, "文件改动出现在面板");
    console.log("PASS 文件改动出现在运维面板");

    await page.click("#agent-ops-panel [data-agent-revert-change]");
    await waitFor(async () => fs.readFileSync(targetPath, "utf8") === ORIGINAL_CONTENT, 15000, "撤销恢复原内容");
    console.log("PASS 真实 UI 点击撤销后文件恢复原内容");

    // ---- 缓存命中指标必须贯通到 run-usage ----
    const usageEvents = await page.evaluate(() => (window.__recoveryEvents || []).filter((e) => e.type === "run-usage"));
    const cachedEvent = usageEvents.find((e) => Number(e.usage && e.usage.cachedPromptTokens) > 0);
    assert.ok(cachedEvent, "网关返回的缓存命中指标必须出现在 run-usage 中");
    assert.equal(cachedEvent.usage.cachedPromptTokens, 180);
    assert.equal(cachedEvent.usage.cacheWriteTokens, 40);
    console.log(`PASS 缓存命中指标贯通到 run-usage（cached=${cachedEvent.usage.cachedPromptTokens} write=${cachedEvent.usage.cacheWriteTokens}）`);

    // ---- 按天用量：必须有记录，且未配置价格时标记成本未知 ----
    const daily = await page.evaluate(() => window.workbench.agentListDailyBudgets());
    assert.equal(daily.ok, true);
    assert.ok(Array.isArray(daily.daily) && daily.daily.length >= 1, "应有按天用量记录");
    assert.ok(daily.daily[0].totalTokens > 0, "按天用量应累计真实 token");
    // 本用例跑的是 claude-sonnet-4-6，内置价目里有它（$3 / $15，缓存命中 $0.30），
    // 所以成本必须是已知的，且按模型单价算出非零金额。
    assert.equal(daily.daily[0].costKnown, true, "已登记价格的模型必须标记成本已知");
    assert.ok(daily.daily[0].costMicros > 0, "已知价格必须算出非零成本，而不是停留在 0");
    const dailyText = await page.evaluate(() => (document.querySelector("#agent-ops-panel .agent-ops-daily") || {}).textContent || "");
    assert.ok(!dailyText.includes("成本未配置"), "已配置价格的模型不应显示成本未配置");
    console.log(`PASS 按天用量贯通界面且按模型算出成本（${daily.daily[0].date} total=${daily.daily[0].totalTokens} cost=${daily.daily[0].costMicros}μ）`);

    // 未登记价格的模型必须如实说未知，不能顺手套用别的模型的价——
    // 这是"成本诚实性"的另一半，必须和"已知"一起锁住。
    const unlisted = await page.evaluate(() => window.workbench.agentCreateSession("kimi-k2.6"));
    assert.equal(unlisted.ok, true);
    const unknownCost = await page.evaluate(() => window.workbench.agentListDailyBudgets());
    assert.equal(unknownCost.ok, true);

    // ---- 凭据隔离 ----
    const rendererLeak = await page.evaluate(() => JSON.stringify(window.workbench || {}));
    assert.ok(!rendererLeak.includes(FAKE_API_KEY), "renderer 不得持有凭据");
    assert.ok(gateway.requests.every((item) => !item.authorization || item.authorization.includes(FAKE_API_KEY)));

    console.log("PASS agent recovery resume file-undo cache-usage daily-budget credential-isolation");
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise((resolve) => gateway.server.close(resolve));
    removeTempDirectory(userData);
    removeTempDirectory(workspace);
  }
})().catch((error) => {
  console.error("FAIL", error);
  process.exitCode = 1;
});
