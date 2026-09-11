#!/usr/bin/env node
"use strict";

const { StringDecoder } = require("node:string_decoder");
const path = require("node:path");

const { inspectSharedWorkbenchCase } = require("./workbench-observer-core.js");

const SERVER_NAME = "personal-workbench-observer";
const SERVER_VERSION = "1.0.0";
const CURRENT_PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  CURRENT_PROTOCOL_VERSION,
  "2025-06-18",
  "2025-03-26",
  "2024-11-05"
]);
const TOOL_NAME = "inspect_shared_workbench_case";
const MAX_INPUT_LINE_BYTES = 1024 * 1024;

const EMPTY_PROPERTIES = Object.freeze({});
const TOOL_INPUT_SCHEMA = Object.freeze({
  type: "object",
  properties: EMPTY_PROPERTIES,
  additionalProperties: false
});
const TOOL_DEFINITION = Object.freeze({
  name: TOOL_NAME,
  title: "Inspect shared workbench case",
  description: "Read the single, explicitly shared Personal Workbench diagnostic case. This tool is read-only and cannot control the workbench.",
  inputSchema: TOOL_INPUT_SCHEMA,
  annotations: Object.freeze({
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  })
});

function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function negotiateProtocolVersion(requestedVersion) {
  return SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
    ? requestedVersion
    : CURRENT_PROTOCOL_VERSION;
}

function createInitializeResult(params = {}) {
  return {
    protocolVersion: negotiateProtocolVersion(params.protocolVersion),
    capabilities: { tools: { listChanged: false } },
    serverInfo: {
      name: SERVER_NAME,
      title: "Personal Workbench Observer",
      version: SERVER_VERSION,
      description: "Read-only observer for an explicitly shared Personal Workbench diagnostic case."
    },
    instructions: `Only ${TOOL_NAME} is available. It reads the current short-lived share and never writes to or controls the workbench.`
  };
}

function createToolListResult() {
  return {
    tools: [{
      ...TOOL_DEFINITION,
      inputSchema: { ...TOOL_INPUT_SCHEMA, properties: {} }
    }]
  };
}

function notSharedToolResult(result = {}) {
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        shared: false,
        code: "not_shared",
        reason: typeof result.reason === "string" ? result.reason : "active_share_unavailable"
      })
    }],
    isError: false
  };
}

function sharedCaseToolResult(result) {
  const payload = {
    shared: true,
    incidentId: result.incidentId,
    expiresAt: result.expiresAt,
    evidence: result.evidence,
    screenshotIncluded: result.screenshotIncluded === true && Buffer.isBuffer(result.screenshot),
    sourceIncluded: result.sourceIncluded === true
  };
  const content = [{ type: "text", text: JSON.stringify(payload, null, 2) }];
  if (Buffer.isBuffer(result.screenshot)) {
    content.push({
      type: "image",
      data: result.screenshot.toString("base64"),
      mimeType: "image/png"
    });
  }
  return { content, isError: false };
}

function hasNoArguments(value) {
  return value === undefined
    || (value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
}

async function handleMcpMessage(message, options = {}) {
  const hasId = message !== null
    && typeof message === "object"
    && !Array.isArray(message)
    && Object.prototype.hasOwnProperty.call(message, "id");
  const id = hasId ? message.id : null;
  if (message === null
    || typeof message !== "object"
    || Array.isArray(message)
    || message.jsonrpc !== "2.0"
    || typeof message.method !== "string") {
    return jsonRpcError(id, -32600, "Invalid Request");
  }

  if (!hasId) return null;

  if (message.method === "initialize") {
    const params = message.params && typeof message.params === "object" && !Array.isArray(message.params)
      ? message.params
      : {};
    return jsonRpcResult(id, createInitializeResult(params));
  }
  if (message.method === "tools/list") {
    return jsonRpcResult(id, createToolListResult());
  }
  if (message.method !== "tools/call") {
    return jsonRpcError(id, -32601, "Method not found");
  }

  const params = message.params;
  if (!params || typeof params !== "object" || Array.isArray(params) || params.name !== TOOL_NAME) {
    return jsonRpcError(id, -32602, "Invalid tool name");
  }
  if (!hasNoArguments(params.arguments)) {
    return jsonRpcError(id, -32602, "This read-only tool accepts no arguments");
  }

  const inspect = typeof options.inspect === "function"
    ? options.inspect
    : () => inspectSharedWorkbenchCase({ userDataPath: options.userDataPath, now: options.now });
  try {
    const result = await inspect();
    return jsonRpcResult(id, result?.shared === true ? sharedCaseToolResult(result) : notSharedToolResult(result));
  } catch {
    return jsonRpcResult(id, notSharedToolResult({ reason: "observer_unavailable" }));
  }
}

function createStdioHandler(options = {}) {
  const decoder = new StringDecoder("utf8");
  const write = typeof options.write === "function" ? options.write : () => {};
  const dispatch = typeof options.dispatch === "function"
    ? options.dispatch
    : (message) => handleMcpMessage(message, options);
  let buffered = "";
  let pending = Promise.resolve();

  function emit(response) {
    if (response !== null && response !== undefined) write(`${JSON.stringify(response)}\n`);
  }

  function queueLine(line) {
    if (!line.trim()) return;
    pending = pending.then(async () => {
      if (Buffer.byteLength(line, "utf8") > MAX_INPUT_LINE_BYTES) {
        emit(jsonRpcError(null, -32600, "Invalid Request"));
        return;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        emit(jsonRpcError(null, -32700, "Parse error"));
        return;
      }
      emit(await dispatch(message));
    }).catch(() => {
      emit(jsonRpcError(null, -32603, "Internal error"));
    });
  }

  function push(chunk) {
    const input = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    buffered += decoder.write(input);
    let newlineIndex = buffered.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffered.slice(0, newlineIndex).replace(/\r$/, "");
      buffered = buffered.slice(newlineIndex + 1);
      queueLine(line);
      newlineIndex = buffered.indexOf("\n");
    }
    return pending;
  }

  async function end() {
    buffered += decoder.end();
    if (buffered.trim()) queueLine(buffered.replace(/\r$/, ""));
    buffered = "";
    await pending;
  }

  return {
    push,
    end,
    flush: () => pending
  };
}

function startStdioServer(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const handler = createStdioHandler({
    ...options,
    write: (line) => output.write(line)
  });
  input.on("data", (chunk) => handler.push(chunk));
  input.on("end", () => handler.end());
  input.resume();
  return handler;
}

function parseServerOptions(argv = process.argv.slice(2), env = process.env) {
  let configuredPath = env.WORKBENCH_USER_DATA_PATH || env.WORKBENCH_USER_DATA || "";
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--user-data") {
      configuredPath = argv[index + 1] || "";
      index += 1;
    } else if (argument.startsWith("--user-data=")) {
      configuredPath = argument.slice("--user-data=".length);
    } else {
      throw new Error(`Unsupported argument: ${argument}`);
    }
  }
  if (typeof configuredPath !== "string" || !configuredPath.trim()) {
    throw new Error("WORKBENCH_USER_DATA_PATH or --user-data is required");
  }
  return {
    userDataPath: path.resolve(configuredPath.trim())
  };
}

if (require.main === module) {
  try {
    startStdioServer(parseServerOptions());
  } catch (error) {
    process.stderr.write(`${error?.message || "Unable to start workbench observer"}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  CURRENT_PROTOCOL_VERSION,
  SERVER_NAME,
  SERVER_VERSION,
  TOOL_DEFINITION,
  TOOL_NAME,
  createInitializeResult,
  createStdioHandler,
  createToolListResult,
  handleMcpMessage,
  negotiateProtocolVersion,
  parseServerOptions,
  sharedCaseToolResult,
  startStdioServer
};
