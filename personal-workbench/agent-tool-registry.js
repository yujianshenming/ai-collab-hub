// Agent 工具 registry：主进程统一管理内置、插件和受控 MCP 工具。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SOURCE_VALUES = new Set(["builtin", "plugin", "mcp"]);
const KIND_VALUES = new Set(["plugin", "mcp"]);
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_DESCRIPTION_BYTES = 8 * 1024;

function clone(value) {
  return value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : value;
}

function isObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function validSchema(schema) {
  if (!isObject(schema) || schema.type !== "object" || !isObject(schema.properties)) return false;
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((name) => typeof name !== "string"))) return false;
  return true;
}

function truncateUtf8(value, maxBytes) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  const limit = Math.max(0, Number(maxBytes) || 0);
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  return Buffer.from(text, "utf8").subarray(0, limit).toString("utf8").replace(/�+$/, "");
}

function normalizeDescriptor(raw, kind = "plugin") {
  if (!isObject(raw)) return { ok: false, error: "工具 descriptor 必须是对象" };
  const name = String(raw.name || "");
  const source = String(raw.source || kind || "");
  if (!NAME_PATTERN.test(name)) return { ok: false, error: "工具名称不合法" };
  if (!SOURCE_VALUES.has(source)) return { ok: false, error: "工具来源不合法" };
  if (!validSchema(raw.parameters)) return { ok: false, error: "工具参数 Schema 不合法" };
  const description = String(raw.description || "");
  if (!description || Buffer.byteLength(description, "utf8") > MAX_DESCRIPTION_BYTES) return { ok: false, error: "工具描述不合法" };
  const timeoutMs = Number(raw.timeoutMs);
  const outputLimit = Number(raw.outputLimit);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) return { ok: false, error: "工具超时配置不合法" };
  if (!Number.isSafeInteger(outputLimit) || outputLimit < 1 || outputLimit > MAX_OUTPUT_BYTES) return { ok: false, error: "工具输出上限不合法" };
  if (raw.requiresApproval !== undefined && typeof raw.requiresApproval !== "boolean") return { ok: false, error: "工具审批配置不合法" };
  if (raw.supportsCancel !== undefined && typeof raw.supportsCancel !== "boolean") return { ok: false, error: "工具取消配置不合法" };
  if (raw.capabilities !== undefined && (!Array.isArray(raw.capabilities) || raw.capabilities.some((item) => typeof item !== "string"))) return { ok: false, error: "工具能力声明不合法" };
  return {
    ok: true,
    descriptor: {
      name,
      description,
      parameters: clone(raw.parameters),
      source,
      requiresApproval: Boolean(raw.requiresApproval),
      approvalScope: raw.approvalScope ? String(raw.approvalScope) : null,
      timeoutMs,
      outputLimit,
      supportsCancel: raw.supportsCancel !== false,
      capabilities: [...new Set(Array.isArray(raw.capabilities) ? raw.capabilities.map(String) : [])]
    }
  };
}

function createToolRegistry({ baseDir, builtins = [], guard, audit, now = Date.now, mcpClientFactory } = {}) {
  const rootDir = path.join(String(baseDir || "."), "agent-tool-registry");
  const providers = new Map();
  const tools = new Map();
  const persistedProviders = new Map();

  function loadPersistedProviders() {
    try {
      const file = path.join(rootDir, "providers.json");
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (!isObject(item) || !item.id) continue;
        persistedProviders.set(String(item.id), {
          enabled: item.enabled !== false,
          descriptor: isObject(item.descriptor) ? clone(item.descriptor) : null
        });
      }
    } catch {
      // 首次运行或损坏的 provider 状态不阻止主进程启动。
    }
  }

  function saveProviders() {
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      const data = [...providers.values()].map((provider) => ({
        id: provider.id,
        kind: provider.kind,
        descriptor: provider.descriptor,
        enabled: provider.enabled
      }));
      const file = path.join(rootDir, "providers.json");
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(data, null, 2), "utf8");
      fs.renameSync(temporary, file);
      return true;
    } catch { return false; }
  }

  function registerBuiltin(raw) {
    const normalized = normalizeDescriptor(raw, "builtin");
    if (!normalized.ok) return normalized;
    const descriptor = normalized.descriptor;
    descriptor.source = "builtin";
    if (tools.has(descriptor.name)) return { ok: false, error: "工具名称重复" };
    tools.set(descriptor.name, { descriptor, providerId: "builtin", transport: null, enabled: true });
    return { ok: true };
  }

  loadPersistedProviders();
  for (const builtin of Array.isArray(builtins) ? builtins : []) registerBuiltin(builtin);

  function registerProvider({ id, kind, descriptor, transport } = {}) {
    const providerId = String(id || "");
    if (!providerId || !KIND_VALUES.has(String(kind || ""))) return { ok: false, error: "provider 类型不合法" };
    if (!transport || typeof transport.call !== "function") return { ok: false, error: "provider transport 不可用" };
    if (kind === "mcp" && descriptor?.source === "observer-mcp") return { ok: false, error: "observer MCP 仅用于诊断，不能注册为 Agent provider" };
    const normalized = normalizeDescriptor({ ...descriptor, source: descriptor?.source || kind }, kind);
    if (!normalized.ok) return normalized;
    if (tools.has(normalized.descriptor.name)) return { ok: false, error: "工具名称重复" };
    const persisted = persistedProviders.get(providerId);
    const provider = { id: providerId, kind: String(kind), descriptor: normalized.descriptor, transport, client: transport.client || null, enabled: persisted ? persisted.enabled : true, permission: {} };
    providers.set(providerId, provider);
    tools.set(provider.descriptor.name, provider);
    if (!saveProviders()) { providers.delete(providerId); tools.delete(provider.descriptor.name); return { ok: false, error: "provider 持久化失败" }; }
    return { ok: true, provider: publicProvider(provider) };
  }

  function registerMcpProvider({ id, client, descriptor } = {}) {
    if (!client || typeof client.callTool !== "function") return { ok: false, error: "MCP client 不可用" };
    let createMcpTransport;
    try {
      ({ createMcpTransport } = require("./agent-mcp-client.js"));
    } catch {
      return { ok: false, error: "MCP client 模块不可用" };
    }
    return registerProvider({ id, kind: "mcp", descriptor: { ...descriptor, source: descriptor?.source || "mcp" }, transport: createMcpTransport(client) });
  }

  async function registerMcpManifest({ id, command, args = [], env, descriptor = {}, client } = {}) {
    if (descriptor?.source === "observer-mcp") return { ok: false, error: "observer MCP 仅用于诊断，不能注册为 Agent provider" };
    let activeClient = client;
    if (!activeClient) {
      let createMcpClient;
      try {
        ({ createMcpClient } = require("./agent-mcp-client.js"));
      } catch {
        return { ok: false, error: "MCP client 模块不可用" };
      }
      const factory = typeof mcpClientFactory === "function" ? mcpClientFactory : createMcpClient;
      activeClient = factory({ command, args, env, timeoutMs: descriptor.timeoutMs });
    }
    if (!activeClient || typeof activeClient.start !== "function" || typeof activeClient.listTools !== "function") {
      return { ok: false, error: "MCP manifest client 不可用" };
    }
    const started = activeClient.start();
    if (!started?.ok) return { ok: false, error: started?.error || "MCP provider 启动失败" };
    const ready = await Promise.resolve(started.ready);
    if (!ready?.ok) return { ok: false, error: ready?.error || "MCP provider 初始化失败" };
    const listed = await activeClient.listTools();
    if (!listed?.ok) return { ok: false, error: listed?.error || "MCP tools/list 失败" };
    const discovered = Array.isArray(listed.tools) ? listed.tools : [];
    const registered = [];
    for (const tool of discovered) {
      const toolName = String(tool?.name || "");
      if (!toolName) continue;
      const result = registerMcpProvider({
        id: `${String(id || "mcp")}:${toolName}`,
        client: activeClient,
        descriptor: {
          name: toolName,
          description: String(tool.description || `${toolName}（MCP）`),
          parameters: tool.inputSchema && typeof tool.inputSchema === "object"
            ? tool.inputSchema
            : { type: "object", properties: {} },
          source: "mcp",
          requiresApproval: Boolean(descriptor.requiresApproval),
          approvalScope: descriptor.approvalScope || null,
          timeoutMs: descriptor.timeoutMs || 30_000,
          outputLimit: descriptor.outputLimit || 64 * 1024,
          supportsCancel: descriptor.supportsCancel !== false,
          capabilities: Array.isArray(descriptor.capabilities) ? descriptor.capabilities : ["read"]
        }
      });
      if (!result.ok) {
        try { activeClient.close?.(); } catch {}
        return { ok: false, error: result.error || `MCP 工具 ${toolName} 注册失败` };
      }
      registered.push(toolName);
    }
    return { ok: true, providerId: String(id || "mcp"), tools: registered };
  }

  function unregisterProvider(id) {
    const provider = providers.get(String(id || ""));
    if (!provider) return { ok: false, error: "provider 不存在" };
    providers.delete(provider.id);
    tools.delete(provider.descriptor.name);
    try { provider.client?.close?.(); } catch {}
    try { provider.transport?.close?.(); } catch {}
    const saved = saveProviders();
    return { ok: saved, error: saved ? undefined : "provider 持久化失败" };
  }

  function publicProvider(provider) {
    return {
      id: provider.id,
      kind: provider.kind,
      name: provider.descriptor.name,
      description: provider.descriptor.description,
      source: provider.descriptor.source,
      requiresApproval: provider.descriptor.requiresApproval,
      approvalScope: provider.descriptor.approvalScope,
      timeoutMs: provider.descriptor.timeoutMs,
      outputLimit: provider.descriptor.outputLimit,
      supportsCancel: provider.descriptor.supportsCancel,
      capabilities: [...provider.descriptor.capabilities],
      enabled: provider.enabled
    };
  }

  function list({ includeDisabled = false } = {}) {
    return [...tools.values()]
      .filter((tool) => includeDisabled || tool.enabled)
      .map((tool) => tool.providerId === "builtin" ? { ...publicProvider({ id: "builtin", kind: "builtin", descriptor: tool.descriptor, enabled: true }) } : publicProvider(tool));
  }

  function getDefinitions({ profile } = {}) {
    const allowed = profile && Array.isArray(profile.allowedTools) ? new Set(profile.allowedTools) : null;
    return [...tools.values()]
      .filter((tool) => tool.enabled && (!allowed || allowed.has(tool.descriptor.name)))
      .map((tool) => ({ type: "function", function: { name: tool.descriptor.name, description: tool.descriptor.description, parameters: clone(tool.descriptor.parameters) } }));
  }

  async function execute(name, args, { signal, runId = "", sessionId = "", profile = "" } = {}) {
    const tool = tools.get(String(name || ""));
    if (!tool || !tool.enabled) return { ok: false, error: "工具不存在或已禁用" };
    if (guard && typeof guard === "function" && !guard(tool.descriptor, args)) return { ok: false, error: "工具未通过权限守卫" };
    const startedAt = typeof now === "function" ? now() : Date.now();
    const controller = new AbortController();
    let timedOut = false;
    let aborted = false;
    const relayAbort = () => { aborted = true; controller.abort(); };
    if (signal) {
      if (signal.aborted) relayAbort();
      else signal.addEventListener("abort", relayAbort, { once: true });
    }
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, tool.descriptor.timeoutMs);
    let result;
    try {
      if (tool.providerId === "builtin") result = { ok: false, error: "内置工具应由 AgentToolExecutor 执行" };
      else result = await tool.transport.call(tool.descriptor.name, args && typeof args === "object" ? args : {}, { signal: controller.signal, descriptor: tool.descriptor, runId, sessionId, profile });
    } catch (error) {
      result = { ok: false, error: String(error?.message || error || "provider 调用失败") };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", relayAbort);
    }
    if (timedOut) result = { ok: false, error: `工具执行超时（${tool.descriptor.timeoutMs}ms）` };
    else if (aborted) result = { ok: false, error: "工具执行已取消" };
    const outputText = result?.output === undefined ? undefined : truncateUtf8(result.output, tool.descriptor.outputLimit);
    const normalized = { ok: Boolean(result?.ok), ...(outputText !== undefined ? { output: outputText, truncated: Buffer.byteLength(String(result.output), "utf8") > tool.descriptor.outputLimit } : {}), ...(result?.error ? { error: String(result.error) } : {}) };
    try { audit?.append?.({ at: new Date(startedAt).toISOString(), runId, sessionId, profile, toolName: tool.descriptor.name, provider: tool.providerId, outcome: { ok: normalized.ok, error: normalized.error || "", output: outputText || "" }, durationMs: (typeof now === "function" ? now() : Date.now()) - startedAt }); } catch { /* 审计失败不改变工具结果。 */ }
    return normalized;
  }

  function setPermission(id, patch = {}) {
    const provider = providers.get(String(id || ""));
    if (!provider || !isObject(patch)) return { ok: false, error: "provider 不存在或权限配置不合法" };
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") return { ok: false, error: "enabled 必须是 boolean" };
    if (patch.enabled !== undefined) provider.enabled = patch.enabled;
    provider.permission = { ...provider.permission, ...patch };
    return saveProviders() ? { ok: true, provider: publicProvider(provider) } : { ok: false, error: "权限配置持久化失败" };
  }

  function close() {
    for (const provider of providers.values()) {
      try { provider.client?.close?.(); } catch {}
      try { provider.transport?.close?.(); } catch {}
    }
  }

  return { registerProvider, registerMcpProvider, registerMcpManifest, unregisterProvider, list, getDefinitions, execute, setPermission, close };
}

module.exports = { createToolRegistry, normalizeDescriptor, validSchema, truncateUtf8 };
