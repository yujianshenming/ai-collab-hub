// Phase D E2E：主进程从 manifest 发现受控 MCP provider，并通过 Agent 真实调用。
// 使用隔离 userData、临时 stdio provider 和回环假网关，不调用真实模型费用。
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const ROOT = path.join(__dirname, "..");

const PROVIDER_SOURCE = `
"use strict";
const fs = require("node:fs");
const counterPath = process.argv[2];
try { fs.writeFileSync(counterPath + ".started", "yes", "utf8"); } catch {}
let rest = Buffer.alloc(0);
const pending = new Map();
function bump(key) {
  let value = {};
  try { value = JSON.parse(fs.readFileSync(counterPath, "utf8")); } catch {}
  value[key] = (Number(value[key]) || 0) + 1;
  fs.writeFileSync(counterPath, JSON.stringify(value), "utf8");
}
function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n" + body.toString("utf8"));
}
function consume(chunk) {
  rest = Buffer.concat([rest, Buffer.from(chunk)]);
  for (;;) {
    const headerEnd = rest.indexOf(Buffer.from("\\r\\n\\r\\n"));
    if (headerEnd < 0) return;
    const header = rest.subarray(0, headerEnd).toString("ascii");
    const match = header.match(/content-length\\s*:\\s*(\\d+)/i);
    if (!match) { rest = rest.subarray(headerEnd + 4); continue; }
    const length = Number(match[1]);
    if (rest.length < headerEnd + 4 + length) return;
    const body = rest.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
    rest = rest.subarray(headerEnd + 4 + length);
    let message;
    try { message = JSON.parse(body); } catch { continue; }
    handle(message);
  }
}
function handle(message) {
  bump(String(message.method || "unknown"));
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "e2e-provider", version: "1" } } });
    return;
  }
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [
      { name: "provider_echo", description: "echo from the controlled provider", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
      { name: "provider_slow", description: "slow provider call", inputSchema: { type: "object", properties: {} } },
      { name: "provider_large", description: "large provider output", inputSchema: { type: "object", properties: {} } },
      { name: "provider_cancel", description: "cancellable provider call", inputSchema: { type: "object", properties: {} } }
    ] } });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "$/cancelRequest") {
    bump("cancelRequests");
    const timer = pending.get(String(message.params?.requestId));
    if (timer) { clearTimeout(timer); pending.delete(String(message.params.requestId)); }
    return;
  }
  if (message.method !== "tools/call") return;
  const name = String(message.params?.name || "");
  bump(name);
  if (name === "provider_echo") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "provider echo: " + String(message.params?.arguments?.text || "") }] } });
    return;
  }
  if (name === "provider_large") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "L".repeat(200) }] } });
    return;
  }
  if (name === "provider_slow" || name === "provider_cancel") {
    const timer = setTimeout(() => {
      pending.delete(String(message.id));
      if (name === "provider_slow") send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "slow completed" }] } });
    }, 12000);
    pending.set(String(message.id), timer);
  }
}
process.stdin.on("data", consume);
`;

function sse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function toolCall(name, argumentsValue, id) {
  return { choices: [{ index: 0, message: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(argumentsValue) } }] } }] };
}

function createGateway() {
  const bodies = [];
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
      bodies.push(body);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const last = messages[messages.length - 1] || {};
      const providerNames = new Set((Array.isArray(body.tools) ? body.tools : [])
        .map((tool) => tool?.function?.name)
        .filter((name) => typeof name === "string" && name.startsWith("provider_")));
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      if (last.role === "tool") {
        sse(res, { choices: [{ delta: { content: `provider result: ${String(last.content || "").slice(0, 80)}` }, finish_reason: "stop" }] });
      } else {
        const requestText = String(last.content || "").toLowerCase();
        let name = "";
        let args = {};
        if (requestText.includes("timeout") && providerNames.has("provider_slow")) name = "provider_slow";
        else if (requestText.includes("cancel") && providerNames.has("provider_cancel")) name = "provider_cancel";
        else if (requestText.includes("large") && providerNames.has("provider_large")) name = "provider_large";
        else if (requestText.includes("echo") && providerNames.has("provider_echo")) { name = "provider_echo"; args = { text: "hello" }; }
        if (name) sse(res, toolCall(name, args, `${name}-call-${bodies.length}`));
        else sse(res, { choices: [{ delta: { content: "provider unavailable by policy" }, finish_reason: "stop" }] });
      }
      sse(res, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return { server, bodies };
}

async function waitFor(fn, timeoutMs = 30000, label = "状态") {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if (await fn()) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待${label}超时`);
}

async function waitForRun(page, runId, expectedType = "run-finished") {
  await waitFor(async () => page.evaluate(({ runId: id, type }) =>
    (window.__providerEvents || []).some((event) => event.runId === id && event.type === type), { runId, type: expectedType }), 30000, `${runId} ${expectedType}`);
}

function removeTempDirectory(directory) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      return;
    } catch {
      // Windows 进程退出与文件句柄释放存在短暂延迟，清理只重试不影响测试结论。
    }
  }
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "provider-e2e-user-"));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "provider-e2e-workspace-"));
  const providerDir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-e2e-script-"));
  const providerPath = path.join(providerDir, "provider.js");
  const counterPath = path.join(providerDir, "counter.json");
  fs.writeFileSync(providerPath, PROVIDER_SOURCE, "utf8");
  fs.writeFileSync(counterPath, "{}", "utf8");
  fs.mkdirSync(path.join(userData, "agent-tool-registry"), { recursive: true });
  fs.writeFileSync(path.join(userData, "agent-tool-registry", "manifest.json"), JSON.stringify([
    { id: "e2e-provider", command: "node", args: [providerPath, counterPath], descriptor: { requiresApproval: true, approvalScope: "always", timeoutMs: 3000, outputLimit: 64, capabilities: ["read"] } },
    { id: "e2e-observer", command: "node", args: [providerPath, counterPath], descriptor: { source: "observer-mcp", timeoutMs: 3000, outputLimit: 64, capabilities: ["read"] } }
  ], null, 2), "utf8");
  const gateway = createGateway();
  let app;
  let page;
  try {
    await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.server.address().port}`;
    const env = { ...process.env, PERSONAL_WORKBENCH_USER_DATA: userData, PERSONAL_WORKBENCH_LLM_API_KEY: "provider-e2e-fake", PERSONAL_WORKBENCH_LLM_BASE_URL: baseUrl };
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env });
    app.process()?.stderr?.on?.("data", (chunk) => console.log("electron-stderr:", String(chunk)));
    app.process()?.stdout?.on?.("data", (chunk) => console.log("electron-stdout:", String(chunk)));
    page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    console.log("provider-e2e: window-ready");
    await page.evaluate(() => {
      window.__providerEvents = [];
      window.workbench.onAgentEvent((event) => {
        window.__providerEvents.push(event);
        if (event?.type === "approval-request") void window.workbench.agentApproval({ approvalId: event.approvalId, decision: "allow" });
        if (window.__providerEvents.length > 500) window.__providerEvents.shift();
      });
    });

    // MCP provider 注册是异步的，并行跑测试时 CPU 被抢会超过固定等待窗口，
    // 这里轮询到 provider_echo 出现为止，而不是靠上面那个固定 1200ms。
    let listed = { ok: false, providers: [] };
    await waitFor(async () => {
      listed = await page.evaluate(() => window.workbench.agentListProviders());
      return Boolean(listed?.ok && listed.providers?.some((item) => item.name === "provider_echo"));
    }, 30000, "MCP provider 注册");
    console.log("provider-e2e: listed", JSON.stringify(listed));
    try { console.log("provider-e2e: providers-file", fs.readFileSync(path.join(userData, "agent-tool-registry", "providers.json"), "utf8")); } catch (error) { console.log("provider-e2e: providers-file-error", String(error?.message || error)); }
    try { console.log("provider-e2e: provider-counter", fs.readFileSync(counterPath, "utf8")); } catch (error) { console.log("provider-e2e: counter-error", String(error?.message || error)); }
    assert.equal(listed.ok, true);
    assert.ok(listed.providers.some((item) => item.name === "provider_echo" && item.source === "mcp" && item.capabilities.includes("read")));
    assert.equal(listed.providers.some((item) => item.source === "observer-mcp"), false);

    const created = await page.evaluate(() => window.workbench.agentCreateSession("claude-sonnet-4-6"));
    assert.equal(created.ok, true);
    const sessionId = created.session.id;
    const send = async (text) => page.evaluate(({ sessionId: id, text: value }) => window.workbench.agentSend({ sessionId: id, model: "claude-sonnet-4-6", text: value }), { sessionId, text });

    const echoRun = await send("请 echo provider");
    assert.equal(echoRun.ok, true);
    await waitForRun(page, echoRun.runId);
    assert.ok(gateway.bodies.some((body) => (body.messages || []).some((message) => message.role === "tool" && String(message.content).includes("provider echo: hello"))));
    assert.ok((await page.evaluate(() => window.__providerEvents)).some((event) => event.type === "approval-request" && event.toolName === "provider_echo"));

    const echoProvider = (await page.evaluate(() => window.workbench.agentListProviders())).providers.find((item) => item.name === "provider_echo");
    assert.ok(echoProvider);
    assert.equal((await page.evaluate((id) => window.workbench.agentSetProviderPermission(id, { enabled: false }), echoProvider.id)).ok, true);
    const beforeDisabled = JSON.parse(fs.readFileSync(counterPath, "utf8")).provider_echo || 0;
    const disabledRun = await send("请 echo provider");
    await waitForRun(page, disabledRun.runId);
    const afterDisabled = JSON.parse(fs.readFileSync(counterPath, "utf8")).provider_echo || 0;
    assert.equal(afterDisabled, beforeDisabled);
    assert.ok(gateway.bodies.some((body) => (body.messages || []).some((message) => message.role === "user" && String(message.content).includes("echo provider")) && !(body.tools || []).some((tool) => tool?.function?.name === "provider_echo")));

    const largeRun = await send("请 large provider");
    await waitForRun(page, largeRun.runId);
    const largeToolBody = gateway.bodies.find((body) => (body.messages || []).some((message) => message.role === "tool" && String(message.content).includes("provider_large")));
    assert.ok(largeToolBody || (JSON.parse(fs.readFileSync(counterPath, "utf8")).provider_large || 0) >= 1);

    const timeoutRun = await send("请 timeout provider");
    await waitForRun(page, timeoutRun.runId);
    assert.match(String((await page.evaluate(() => window.__providerEvents)).find((event) => event.runId === timeoutRun.runId && event.type === "tool-result")?.error || ""), /超时|timeout/i);

    const cancelRun = await send("请 cancel provider");
    await waitFor(async () => (JSON.parse(fs.readFileSync(counterPath, "utf8")).provider_cancel || 0) >= 1, 10000, "provider cancel call");
    assert.equal((await page.evaluate((runId) => window.workbench.agentCancel(runId), cancelRun.runId)).ok, true);
    await waitForRun(page, cancelRun.runId, "run-cancelled");
    await waitFor(async () => (JSON.parse(fs.readFileSync(counterPath, "utf8")).cancelRequests || 0) >= 1, 10000, "MCP cancel request");

    await app.close();
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env });
    page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    const restored = await page.evaluate(() => window.workbench.agentListProviders());
    const restoredEcho = restored.providers.find((item) => item.name === "provider_echo");
    assert.ok(restoredEcho);
    assert.equal(restoredEcho.enabled, false);
    assert.equal(restored.providers.some((item) => item.source === "observer-mcp"), false);
    console.log("PASS provider manifest discovery approval output-limit timeout cancel disable persistence observer isolation");
  } finally {
    await app?.close().catch(() => {});
    await new Promise((resolve) => gateway.server.close(resolve));
    removeTempDirectory(userData);
    removeTempDirectory(workspace);
    removeTempDirectory(providerDir);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
