// Phase C E2E：父 Agent 委派 researcher 子代理并完成父子闭环。
// 使用隔离 userData、临时工作区和回环网关，不调用真实模型费用。
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const ROOT = path.join(__dirname, "..");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-e2e-user-"));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-e2e-workspace-"));
const fixturePath = path.join(workspace, "fixture.txt");
fs.writeFileSync(fixturePath, "subagent fixture content", "utf8");

function sendSse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function createGateway() {
  const requests = [];
  let parentToolRequestSent = false;
  let childToolRequestSent = false;

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url.startsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(["claude-sonnet-4-6"]));
      return;
    }
    if (req.method !== "POST" || !req.url.startsWith("/chat/completions")) {
      res.writeHead(404);
      res.end("{}");
      return;
    }

    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      requests.push(body);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const hasDelegate = Array.isArray(body.tools)
        && body.tools.some((tool) => tool?.function?.name === "delegate_task");
      const hasToolResult = messages.some((message) => message?.role === "tool");
      const hasReadResult = messages.some((message) => message?.role === "tool"
        && String(message?.content || "").includes("subagent fixture content"));

      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      if (hasDelegate && !hasToolResult && !parentToolRequestSent) {
        parentToolRequestSent = true;
        sendSse(res, {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "delegate-1",
                type: "function",
                function: {
                  name: "delegate_task",
                  arguments: JSON.stringify({
                    profile: "researcher",
                    task: `读取 ${fixturePath} 并返回内容`,
                    wait: true
                  })
                }
              }]
            }
          }]
        });
        sendSse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else if (!hasDelegate && !hasToolResult && !childToolRequestSent) {
        childToolRequestSent = true;
        sendSse(res, {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "read-1",
                type: "function",
                function: {
                  name: "read_file",
                  arguments: JSON.stringify({ path: fixturePath })
                }
              }]
            }
          }]
        });
        sendSse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else if (hasReadResult) {
        sendSse(res, { choices: [{ delta: { content: "child read completed" }, finish_reason: "stop" }] });
      } else {
        sendSse(res, { choices: [{ delta: { content: "parent received child summary" }, finish_reason: "stop" }] });
      }
      sendSse(res, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } });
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

(async () => {
  const gateway = createGateway();
  let app;
  try {
    await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.server.address().port}`;
    const env = {
      ...process.env,
      PERSONAL_WORKBENCH_USER_DATA: userData,
      PERSONAL_WORKBENCH_LLM_API_KEY: "subagent-e2e-fake",
      PERSONAL_WORKBENCH_LLM_BASE_URL: baseUrl
    };
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1000);

    await page.evaluate((root) => window.workbench.setWorkbenchPrefs({ agentWorkspaceRoots: [root] }), workspace);
    await page.evaluate(() => {
      window.__subagentEvents = [];
      window.workbench.onAgentEvent((event) => {
        window.__subagentEvents.push(event);
        if (event?.type === "approval-request" && event.source !== "subagent") {
          void window.workbench.agentApproval({ approvalId: event.approvalId, decision: "allow" });
        }
        if (window.__subagentEvents.length > 500) window.__subagentEvents.shift();
      });
    });

    const created = await page.evaluate(() => window.workbench.agentCreateSession("claude-sonnet-4-6"));
    assert.equal(created.ok, true);
    const sent = await page.evaluate((sessionId) => window.workbench.agentSend({
      sessionId,
      model: "claude-sonnet-4-6",
      text: "请委派 researcher 子代理读取 fixture 文件并返回摘要。"
    }), created.session.id);
    assert.equal(sent.ok, true);

    await waitFor(async () => {
      const events = await page.evaluate(() => window.__subagentEvents || []);
      return events.some((event) => event.type === "run-finished"
        && !event.childRunId
        && event.status !== "failed");
    }, 30000, "父 Agent 完成");

    const eventSnapshot = await page.evaluate(() => window.__subagentEvents || []);
    const childEvents = eventSnapshot.filter((event) => event.childRunId);
    assert.ok(childEvents.some((event) => event.type === "subagent-created"));
    assert.ok(childEvents.some((event) => event.type === "run-started"));
    assert.ok(childEvents.some((event) => event.type === "run-finished"));
    assert.ok(eventSnapshot.some((event) => event.type === "approval-request"
      && event.toolName === "delegate_task" && event.source !== "subagent"));

    const subagents = await page.evaluate(() => window.workbench.agentListSubagents({}));
    assert.equal(subagents.ok, true);
    assert.equal(subagents.subagents.length, 1);
    assert.equal(subagents.subagents[0].status, "completed");
    assert.equal(subagents.subagents[0].profile, "researcher");
    assert.equal(subagents.subagents[0].resultTruncated, false);
    assert.ok(String(subagents.subagents[0].summary).includes("child read completed"));
    assert.notEqual(subagents.subagents[0].childRunId, sent.runId);
    assert.equal(subagents.subagents[0].parentRunId, sent.runId);

    const childSession = await page.evaluate((childRunId) => window.workbench.agentGetSubagent(childRunId), subagents.subagents[0].childRunId);
    assert.equal(childSession.ok, true);
    assert.equal(childSession.subagent.childSessionId, subagents.subagents[0].childSessionId);

    const recordPath = path.join(userData, "agent-subagents", `${subagents.subagents[0].childRunId}.json`);
    assert.equal(fs.existsSync(recordPath), true);
    const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(record.status, "completed");
    assert.equal(record.parentRunId, sent.runId);
    assert.ok(gateway.requests.length >= 3);
    console.log("PASS subagent parent delegation approval child read summary persistence");
  } finally {
    await app?.close().catch(() => {});
    await new Promise((resolve) => gateway.server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
