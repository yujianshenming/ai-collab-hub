const assert = require("node:assert/strict");
const test = require("node:test");
const { EventEmitter } = require("node:events");

const { createMcpClient, encodeMessage, decodeMessages } = require("../agent-mcp-client.js");

function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = { writes: [], write(value) { this.writes.push(String(value)); } };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killCalled = false;
  child.kill = () => { child.killCalled = true; };
  return child;
}

test("MCP framing 编码和分段 JSON 解码保持独立消息", () => {
  const encoded = encodeMessage({ jsonrpc: "2.0", id: 1, method: "ping" });
  assert.match(encoded, /Content-Length:/);
  const first = decodeMessages(encoded.slice(0, 10));
  assert.equal(first.messages.length, 0);
  const second = decodeMessages(encoded.slice(10), first.rest);
  assert.deepEqual(second.messages[0], { jsonrpc: "2.0", id: 1, method: "ping" });
});

test("MCP client 完成 initialize、tools/list、tools/call，并限制环境和 shell", async () => {
  const child = fakeProcess();
  const client = createMcpClient({ spawnProcess: () => child, command: "fake", args: ["--safe"] });
  const initialized = client.start();
  assert.equal(initialized.ok, true);
  assert.deepEqual(initialized.spawnOptions.shell, false);
  assert.equal(initialized.spawnOptions.env.SECRET, undefined);
  const initRequest = JSON.parse(child.stdin.writes[0].split("\r\n\r\n")[1]);
  child.stdout.emit("data", Buffer.from(encodeMessage({ jsonrpc: "2.0", id: initRequest.id, result: { protocolVersion: "1" } })));
  assert.deepEqual(await initialized.ready, { ok: true, result: { protocolVersion: "1" } });

  const listed = client.listTools();
  const listRequest = JSON.parse(child.stdin.writes.at(-1).split("\r\n\r\n")[1]);
  child.stdout.emit("data", Buffer.from(encodeMessage({ jsonrpc: "2.0", id: listRequest.id, result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] } })));
  assert.deepEqual(await listed, { ok: true, tools: [{ name: "echo", inputSchema: { type: "object" } }] });

  const called = client.callTool("echo", { text: "hi" });
  const callRequest = JSON.parse(child.stdin.writes.at(-1).split("\r\n\r\n")[1]);
  assert.equal(callRequest.method, "tools/call");
  child.stdout.emit("data", Buffer.from(encodeMessage({ jsonrpc: "2.0", id: callRequest.id, result: { content: [{ type: "text", text: "hi" }] } })));
  assert.deepEqual(await called, { ok: true, result: { content: [{ type: "text", text: "hi" }] } });
  client.close();
  assert.equal(child.killCalled, true);
});

test("MCP client 的取消信号返回取消错误并发送 cancel 请求", async () => {
  const child = fakeProcess();
  const client = createMcpClient({ spawnProcess: () => child, command: "fake", args: [] });
  client.start();
  const controller = new AbortController();
  const pending = client.callTool("slow", {}, { signal: controller.signal, timeoutMs: 5000 });
  controller.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error, /取消/);
  assert.ok(child.stdin.writes.some((value) => value.includes('"method":"$/cancelRequest"')));
  client.close();
});

test("MCP transport 将 tools/call 结果适配为 registry provider 输出", async () => {
  const child = fakeProcess();
  const client = createMcpClient({ spawnProcess: () => child, command: "fake", args: [] });
  const transport = require("../agent-mcp-client.js").createMcpTransport(client);
  client.start();
  const initRequest = JSON.parse(child.stdin.writes[0].split("\r\n\r\n")[1]);
  child.stdout.emit("data", Buffer.from(encodeMessage({ jsonrpc: "2.0", id: initRequest.id, result: { protocolVersion: "1" } })));
  await client.start().ready;
  const pending = transport.call("echo", { text: "hi" });
  const callRequest = JSON.parse(child.stdin.writes.at(-1).split("\r\n\r\n")[1]);
  child.stdout.emit("data", Buffer.from(encodeMessage({
    jsonrpc: "2.0",
    id: callRequest.id,
    result: { content: [{ type: "text", text: "hi" }] }
  })));
  assert.deepEqual(await pending, { ok: true, output: "hi" });
  client.close();
});
