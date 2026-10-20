const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createToolRegistry } = require("../agent-tool-registry.js");

function makeRegistry(overrides = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-registry-test-"));
  const audit = [];
  const registry = createToolRegistry({
    baseDir,
    builtins: [{
      name: "builtin_read",
      description: "read",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      source: "builtin",
      requiresApproval: false,
      approvalScope: null,
      timeoutMs: 1000,
      outputLimit: 1024,
      supportsCancel: true,
      capabilities: ["read"]
    }],
    audit: { append: (entry) => audit.push(entry) },
    ...overrides
  });
  return { registry, audit, baseDir };
}

test("Registry 注册内置和 provider 工具，并过滤 profile 不允许的工具", () => {
  const { registry } = makeRegistry();
  const result = registry.registerProvider({
    id: "fake-provider",
    kind: "plugin",
    descriptor: {
      name: "provider_echo",
      description: "echo",
      parameters: { type: "object", properties: { text: { type: "string" } } },
      source: "plugin",
      requiresApproval: false,
      approvalScope: null,
      timeoutMs: 1000,
      outputLimit: 128,
      supportsCancel: true,
      capabilities: ["read"]
    },
    transport: { call: async (_name, args) => ({ ok: true, output: args.text }) }
  });
  assert.equal(result.ok, true);
  const all = registry.getDefinitions();
  assert.deepEqual(all.map((item) => item.function.name).sort(), ["builtin_read", "provider_echo"]);
  const filtered = registry.getDefinitions({ profile: { allowedTools: ["builtin_read"] } });
  assert.deepEqual(filtered.map((item) => item.function.name), ["builtin_read"]);
});

test("Registry 拒绝重复名称、observer MCP 和非法 Schema", () => {
  const { registry } = makeRegistry();
  const duplicate = registry.registerProvider({
    id: "dup", kind: "plugin",
    descriptor: { name: "builtin_read", description: "x", parameters: { type: "object", properties: {} }, source: "plugin", timeoutMs: 1000, outputLimit: 100, supportsCancel: true, capabilities: ["read"] },
    transport: { call: async () => ({ ok: true }) }
  });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /重复/);
  const observer = registry.registerProvider({
    id: "observer", kind: "mcp",
    descriptor: { name: "observer_tool", description: "x", parameters: { type: "object", properties: {} }, source: "observer-mcp", timeoutMs: 1000, outputLimit: 100, supportsCancel: true, capabilities: ["read"] },
    transport: { call: async () => ({ ok: true }) }
  });
  assert.equal(observer.ok, false);
  assert.match(observer.error, /observer/);
  const invalid = registry.registerProvider({
    id: "bad", kind: "plugin",
    descriptor: { name: "bad_schema", description: "x", parameters: { type: "array" }, source: "plugin", timeoutMs: 1000, outputLimit: 100, supportsCancel: true, capabilities: ["read"] },
    transport: { call: async () => ({ ok: true }) }
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /Schema/);
});

test("Registry 对调用做输出截断、超时、取消和审计", async () => {
  const { registry, audit } = makeRegistry();
  const registered = registry.registerProvider({
    id: "provider", kind: "plugin",
    descriptor: {
      name: "slow_echo", description: "slow", parameters: { type: "object", properties: {} }, source: "plugin",
      requiresApproval: false, timeoutMs: 20, outputLimit: 8, supportsCancel: true, capabilities: ["read"]
    },
    transport: { call: async (_name, _args, { signal }) => new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: true, output: "123456789" }), 100);
      signal?.addEventListener("abort", () => { clearTimeout(timer); resolve({ ok: false, error: "cancelled" }); }, { once: true });
    }) }
  });
  assert.equal(registered.ok, true);
  const timed = await registry.execute("slow_echo", {}, { runId: "run123456", sessionId: "sess123456" });
  assert.equal(timed.ok, false);
  assert.match(timed.error, /超时/);
  assert.ok(audit.length >= 1);

  const cancelled = new AbortController();
  const pending = registry.execute("slow_echo", {}, { signal: cancelled.signal, runId: "run123457", sessionId: "sess123457" });
  cancelled.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error, /取消/);

  const short = makeRegistry();
  short.registry.registerProvider({
    id: "short", kind: "plugin",
    descriptor: { name: "short_output", description: "short", parameters: { type: "object", properties: {} }, source: "plugin", timeoutMs: 1000, outputLimit: 4, supportsCancel: true, capabilities: ["read"] },
    transport: { call: async () => ({ ok: true, output: "abcdef" }) }
  });
  const output = await short.registry.execute("short_output", {});
  assert.equal(output.ok, true);
  assert.equal(output.output, "abcd");
  assert.equal(output.truncated, true);
});

test("Registry 权限设置只能影响已注册 provider 且返回脱敏元数据", () => {
  const { registry } = makeRegistry();
  registry.registerProvider({
    id: "provider", kind: "plugin",
    descriptor: { name: "provider_tool", description: "provider", parameters: { type: "object", properties: {} }, source: "plugin", timeoutMs: 1000, outputLimit: 100, supportsCancel: false, capabilities: ["read"] },
    transport: { call: async () => ({ ok: true }) }
  });
  const disabled = registry.setPermission("provider", { enabled: false });
  assert.equal(disabled.ok, true);
  assert.equal(registry.getDefinitions().some((item) => item.function.name === "provider_tool"), false);
  assert.equal(registry.list().some((item) => Object.hasOwn(item, "transport")), false);
});

test("Registry 通过 MCP client transport 注册并执行 provider", async () => {
  const { registry } = makeRegistry();
  const client = {
    callTool: async (name, args) => ({
      ok: true,
      result: { content: [{ type: "text", text: `${name}:${args.text}` }] }
    })
  };
  const registered = registry.registerMcpProvider({
    id: "mcp-provider",
    client,
    descriptor: {
      name: "remote_echo",
      description: "remote echo",
      parameters: { type: "object", properties: { text: { type: "string" } } },
      source: "mcp",
      timeoutMs: 1000,
      outputLimit: 100,
      capabilities: ["read"]
    }
  });
  assert.equal(registered.ok, true);
  assert.equal(registered.provider.kind, "mcp");
  const output = await registry.execute("remote_echo", { text: "hello" });
  assert.deepEqual(output, { ok: true, output: "remote_echo:hello", truncated: false });
});

test("Registry 从 MCP manifest 自动发现 tools/list 工具并注册 transport", async () => {
  const { registry } = makeRegistry({
    mcpClientFactory: () => ({
      start: () => ({ ok: true, ready: Promise.resolve({ ok: true }) }),
      listTools: async () => ({ ok: true, tools: [{
        name: "discovered_echo",
        description: "discovered echo",
        inputSchema: { type: "object", properties: { text: { type: "string" } } }
      }] }),
      callTool: async (_name, args) => ({ ok: true, result: { content: [{ type: "text", text: args.text }] } }),
      close: () => {}
    })
  });
  const result = await registry.registerMcpManifest({
    id: "manifest-provider",
    command: "fake-mcp",
    args: ["--safe"],
    descriptor: { timeoutMs: 1000, outputLimit: 100, capabilities: ["read"] }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.tools, ["discovered_echo"]);
  assert.equal(registry.list().some((item) => item.name === "discovered_echo" && item.source === "mcp"), true);
  assert.deepEqual(await registry.execute("discovered_echo", { text: "hello" }), { ok: true, output: "hello", truncated: false });
});

test("Registry manifest 拒绝 observer MCP，不启动其 client", async () => {
  let started = false;
  const { registry } = makeRegistry({
    mcpClientFactory: () => ({
      start: () => { started = true; return { ok: true, ready: Promise.resolve({ ok: true }) }; },
      listTools: async () => ({ ok: true, tools: [] }),
      callTool: async () => ({ ok: true }),
      close: () => {}
    })
  });
  const result = await registry.registerMcpManifest({
    id: "observer-manifest",
    command: "observer",
    descriptor: { source: "observer-mcp", timeoutMs: 1000, outputLimit: 100, capabilities: ["read"] }
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /observer/);
  assert.equal(started, false);
});

test("Registry 注销 provider 时关闭 MCP client", () => {
  let closed = false;
  const { registry } = makeRegistry();
  const result = registry.registerMcpProvider({
    id: "close-provider",
    client: { callTool: async () => ({ ok: true }), close: () => { closed = true; } },
    descriptor: {
      name: "close_tool",
      description: "close",
      parameters: { type: "object", properties: {} },
      source: "mcp",
      timeoutMs: 1000,
      outputLimit: 100,
      capabilities: ["read"]
    }
  });
  assert.equal(result.ok, true);
  assert.equal(registry.unregisterProvider("close-provider").ok, true);
  assert.equal(closed, true);
});

test("Registry 恢复已持久化的 provider 禁用状态", () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-registry-restart-"));
  const descriptor = {
    name: "persistent_tool",
    description: "persistent",
    parameters: { type: "object", properties: {} },
    source: "plugin",
    timeoutMs: 1000,
    outputLimit: 100,
    capabilities: ["read"]
  };
  const first = createToolRegistry({ baseDir });
  assert.equal(first.registerProvider({ id: "persistent-provider", kind: "plugin", descriptor, transport: { call: async () => ({ ok: true }) } }).ok, true);
  assert.equal(first.setPermission("persistent-provider", { enabled: false }).ok, true);
  const second = createToolRegistry({ baseDir });
  const restored = second.registerProvider({ id: "persistent-provider", kind: "plugin", descriptor, transport: { call: async () => ({ ok: true }) } });
  assert.equal(restored.ok, true);
  assert.equal(restored.provider.enabled, false);
  assert.equal(second.getDefinitions().some((item) => item.function.name === "persistent_tool"), false);
});
