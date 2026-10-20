// 主进程托管的最小 MCP stdio JSON-RPC 客户端。
"use strict";

const { spawn } = require("node:child_process");

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const SAFE_ENV_NAMES = new Set([
  "PATH",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "LANG",
  "LC_ALL"
]);

function encodeMessage(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return `Content-Length: ${body.length}\r\n\r\n${body.toString("utf8")}`;
}

function findHeaderEnd(buffer) {
  const crlf = buffer.indexOf(Buffer.from("\r\n\r\n"));
  const lf = buffer.indexOf(Buffer.from("\n\n"));
  if (crlf === -1) return lf === -1 ? null : { index: lf, length: 2 };
  if (lf === -1 || crlf <= lf) return { index: crlf, length: 4 };
  return { index: lf, length: 2 };
}

function decodeMessages(input, previousRest = "") {
  const previous = Buffer.isBuffer(previousRest) ? previousRest : Buffer.from(String(previousRest || ""), "utf8");
  const chunk = Buffer.isBuffer(input) ? input : Buffer.from(String(input || ""), "utf8");
  let buffer = Buffer.concat([previous, chunk]);
  const messages = [];
  const errors = [];

  while (buffer.length > 0) {
    const headerEnd = findHeaderEnd(buffer);
    if (!headerEnd) break;
    const headerText = buffer.subarray(0, headerEnd.index).toString("ascii");
    const match = headerText.match(/(?:^|\r?\n)content-length\s*:\s*(\d+)\s*(?:\r?\n|$)/i);
    if (!match) {
      errors.push("MCP 消息缺少合法 Content-Length");
      buffer = buffer.subarray(headerEnd.index + headerEnd.length);
      continue;
    }
    const bodyLength = Number(match[1]);
    if (!Number.isSafeInteger(bodyLength) || bodyLength < 0) {
      errors.push("MCP 消息 Content-Length 不合法");
      buffer = buffer.subarray(headerEnd.index + headerEnd.length);
      continue;
    }
    const bodyStart = headerEnd.index + headerEnd.length;
    if (buffer.length - bodyStart < bodyLength) break;
    const body = buffer.subarray(bodyStart, bodyStart + bodyLength).toString("utf8");
    buffer = buffer.subarray(bodyStart + bodyLength);
    try {
      messages.push(JSON.parse(body));
    } catch (error) {
      errors.push(`MCP JSON 无法解析：${String(error?.message || error)}`);
    }
  }

  return { messages, rest: buffer.toString("utf8"), errors };
}

function sanitizeEnvironment(source = process.env) {
  const safe = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (SAFE_ENV_NAMES.has(key.toUpperCase()) && typeof value === "string") safe[key] = value;
  }
  return safe;
}

function createMcpClient({
  command,
  args = [],
  env,
  spawnProcess = spawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  protocolVersion = DEFAULT_PROTOCOL_VERSION,
  clientName = "personal-workbench",
  clientVersion = "1.0.0"
} = {}) {
  let child = null;
  let started = false;
  let closed = false;
  let nextRequestId = 1;
  let rest = "";
  let startResult = null;
  const pending = new Map();

  function errorText(error, fallback = "MCP 调用失败") {
    if (typeof error === "string" && error) return error;
    if (error && typeof error.message === "string" && error.message) return error.message;
    if (error && typeof error === "object") {
      try { return JSON.stringify(error); } catch { /* 使用默认错误。 */ }
    }
    return fallback;
  }

  function settle(id, result) {
    const entry = pending.get(id);
    if (!entry) return false;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener?.("abort", entry.onAbort);
    entry.resolve(result);
    return true;
  }

  function write(message) {
    if (!child?.stdin || closed) return false;
    try {
      child.stdin.write(encodeMessage(message));
      return true;
    } catch (error) {
      return false;
    }
  }

  function sendCancel(id) {
    write({ jsonrpc: "2.0", method: "$/cancelRequest", params: { requestId: id } });
  }

  function failAll(message) {
    for (const id of [...pending.keys()]) settle(id, { ok: false, error: message });
  }

  function handleMessage(message) {
    if (!message || message.id === undefined || message.id === null) return;
    const id = message.id;
    if (message.error) {
      settle(id, { ok: false, error: errorText(message.error) });
      return;
    }
    settle(id, { ok: true, result: message.result });
  }

  function handleData(chunk) {
    const parsed = decodeMessages(chunk, rest);
    rest = parsed.rest;
    for (const message of parsed.messages) handleMessage(message);
    if (parsed.errors.length > 0 && pending.size > 0) {
      for (const id of [...pending.keys()]) settle(id, { ok: false, error: parsed.errors[0] });
    }
  }

  function request(method, params = {}, options = {}) {
    if (!started || !child || closed) return Promise.resolve({ ok: false, error: "MCP client 未启动或已关闭" });
    const id = nextRequestId++;
    const requestedTimeout = Number(options.timeoutMs ?? timeoutMs);
    const requestTimeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
      let timer;
      const signal = options.signal;
      const onAbort = () => {
        if (!pending.has(id)) return;
        sendCancel(id);
        settle(id, { ok: false, error: "MCP 工具执行已取消" });
      };
      timer = setTimeout(() => {
        if (!pending.has(id)) return;
        sendCancel(id);
        settle(id, { ok: false, error: `MCP 请求超时（${requestTimeout}ms）` });
      }, requestTimeout);
      pending.set(id, { resolve, timer, signal, onAbort });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      if (!write({ jsonrpc: "2.0", id, method, params })) {
        settle(id, { ok: false, error: "MCP 请求无法写入进程" });
      }
    });
  }

  function attachChild(process) {
    child = process;
    child.stdout?.on?.("data", handleData);
    child.on?.("error", (error) => {
      const message = `MCP 进程错误：${errorText(error)}`;
      failAll(message);
      if (!startResult) startResult = { ok: false, error: message };
    });
    child.on?.("close", () => {
      closed = true;
      failAll("MCP 进程已关闭");
    });
  }

  function start() {
    if (startResult) return startResult;
    if (typeof command !== "string" || !command.trim() || !Array.isArray(args)) {
      startResult = { ok: false, error: "MCP command/args 配置不合法" };
      return startResult;
    }
    const spawnOptions = {
      shell: false,
      env: sanitizeEnvironment(env || process.env),
      stdio: ["pipe", "pipe", "pipe"]
    };
    try {
      attachChild(spawnProcess(command, [...args], spawnOptions));
      started = true;
    } catch (error) {
      startResult = { ok: false, spawnOptions, error: `MCP 进程启动失败：${errorText(error)}` };
      return startResult;
    }
    const ready = request("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: clientName, version: clientVersion }
    }).then((result) => {
      if (result.ok) write({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
      return result;
    });
    startResult = { ok: true, spawnOptions, ready };
    return startResult;
  }

  function listTools(options = {}) {
    return request("tools/list", options.params || {}, options).then((result) => {
      if (!result.ok) return result;
      return {
        ok: true,
        tools: Array.isArray(result.result?.tools) ? result.result.tools : [],
        ...(result.result?.nextCursor ? { nextCursor: String(result.result.nextCursor) } : {})
      };
    });
  }

  function callTool(name, argumentsValue = {}, options = {}) {
    if (typeof name !== "string" || !name.trim()) return Promise.resolve({ ok: false, error: "MCP 工具名称不合法" });
    return request("tools/call", { name, arguments: argumentsValue && typeof argumentsValue === "object" ? argumentsValue : {} }, options);
  }

  function close() {
    if (closed) return;
    closed = true;
    failAll("MCP client 已关闭");
    try { child?.stdin?.end?.(); } catch { /* 关闭阶段忽略 stdin 错误。 */ }
    try { child?.kill?.(); } catch { /* 关闭阶段忽略进程错误。 */ }
  }

  return { start, listTools, callTool, close };
}

function createMcpTransport(client) {
  if (!client || typeof client.callTool !== "function") throw new TypeError("MCP client 不可用");
  return {
    client,
    async call(name, args, options = {}) {
      const result = await client.callTool(name, args, options);
      if (!result.ok) return result;
      const payload = result.result || {};
      if (payload.isError) {
        return { ok: false, error: extractContentText(payload.content) || "MCP 工具返回错误" };
      }
      return { ok: true, output: extractContentText(payload.content, payload) };
    }
  };
}

function extractContentText(content, fallback = "") {
  if (Array.isArray(content)) {
    const parts = content.map((item) => {
      if (item && typeof item.text === "string") return item.text;
      if (item && item.data !== undefined) return String(item.data);
      return item === undefined ? "" : JSON.stringify(item);
    }).filter(Boolean);
    return parts.join("\n");
  }
  if (content !== undefined) return typeof content === "string" ? content : JSON.stringify(content);
  return typeof fallback === "string" ? fallback : JSON.stringify(fallback);
}

module.exports = { createMcpClient, createMcpTransport, encodeMessage, decodeMessages, sanitizeEnvironment };
