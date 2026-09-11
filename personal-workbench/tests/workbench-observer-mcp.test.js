"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  CURRENT_PROTOCOL_VERSION,
  TOOL_NAME,
  createStdioHandler,
  handleMcpMessage,
  parseServerOptions
} = require("../workbench-observer-mcp.js");

function request(id, method, params = {}) {
  return { jsonrpc: "2.0", id, method, params };
}

test("initialize advertises only the tools capability and negotiates known versions", async () => {
  const response = await handleMcpMessage(request(1, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1" }
  }));
  assert.equal(response.id, 1);
  assert.equal(response.result.protocolVersion, "2024-11-05");
  assert.deepEqual(Object.keys(response.result.capabilities), ["tools"]);
  assert.deepEqual(response.result.capabilities.tools, { listChanged: false });

  const fallback = await handleMcpMessage(request(2, "initialize", { protocolVersion: "unknown" }));
  assert.equal(fallback.result.protocolVersion, CURRENT_PROTOCOL_VERSION);
});

test("tools/list exposes exactly one argument-free read-only inspection tool", async () => {
  const response = await handleMcpMessage(request(1, "tools/list"));
  assert.equal(response.result.tools.length, 1);
  assert.equal(response.result.tools[0].name, TOOL_NAME);
  assert.deepEqual(response.result.tools[0].inputSchema, {
    type: "object",
    properties: {},
    additionalProperties: false
  });
  assert.match(response.result.tools[0].description, /read-only/i);
  assert.deepEqual(response.result.tools[0].annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  });
});

test("tools/call returns evidence text and screenshot.png as an MCP image block", async () => {
  let calls = 0;
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("mcp-test")]);
  const response = await handleMcpMessage(request(7, "tools/call", {
    name: TOOL_NAME,
    arguments: {}
  }), {
    inspect: async () => {
      calls += 1;
      return {
        ok: true,
        shared: true,
        incidentId: "incident-mek4abc-1234abcd",
        expiresAt: "2026-08-10T08:05:00.000Z",
        evidence: { schemaVersion: 1, description: "redacted evidence" },
        sourceIncluded: false,
        screenshotIncluded: true,
        screenshot: png
      };
    }
  });

  assert.equal(calls, 1);
  assert.equal(response.result.isError, false);
  assert.equal(response.result.content.length, 2);
  const evidence = JSON.parse(response.result.content[0].text);
  assert.equal(evidence.shared, true);
  assert.equal(evidence.screenshotIncluded, true);
  assert.equal(evidence.sourceIncluded, false);
  assert.deepEqual(evidence.evidence, { schemaVersion: 1, description: "redacted evidence" });
  assert.deepEqual(response.result.content[1], {
    type: "image",
    data: png.toString("base64"),
    mimeType: "image/png"
  });
});

test("tools/call fails closed when no active case is shared", async () => {
  const response = await handleMcpMessage(request(8, "tools/call", {
    name: TOOL_NAME,
    arguments: {}
  }), {
    inspect: async () => ({
      ok: false,
      shared: false,
      code: "not_shared",
      reason: "active_share_missing"
    })
  });
  assert.equal(response.result.isError, false);
  assert.deepEqual(JSON.parse(response.result.content[0].text), {
    shared: false,
    code: "not_shared",
    reason: "active_share_missing"
  });
});

test("tool selection and caller-controlled arguments are rejected before inspection", async () => {
  let calls = 0;
  const inspect = async () => {
    calls += 1;
    return { shared: false };
  };
  const unknown = await handleMcpMessage(request(1, "tools/call", {
    name: "control_workbench",
    arguments: {}
  }), { inspect });
  const injected = await handleMcpMessage(request(2, "tools/call", {
    name: TOOL_NAME,
    arguments: { incidentId: "incident-other-1234abcd", path: "C:\\outside" }
  }), { inspect });
  assert.equal(unknown.error.code, -32602);
  assert.equal(injected.error.code, -32602);
  assert.equal(calls, 0);
});

test("newline-delimited stdio handler supports split input, notifications, and parse errors", async () => {
  const output = [];
  const handler = createStdioHandler({
    write: (line) => output.push(line),
    inspect: async () => ({ shared: false, reason: "active_share_missing" })
  });
  const initialize = JSON.stringify(request(1, "initialize", { protocolVersion: "2025-11-25" }));
  const list = JSON.stringify(request(2, "tools/list"));
  const initialized = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });

  handler.push(Buffer.from(initialize.slice(0, 20), "utf8"));
  handler.push(Buffer.from(`${initialize.slice(20)}\r\n${initialized}\n${list}\n{bad json}\n`, "utf8"));
  await handler.end();

  const messages = output.map((line) => JSON.parse(line));
  assert.equal(messages.length, 3);
  assert.equal(messages[0].id, 1);
  assert.equal(messages[1].id, 2);
  assert.equal(messages[2].error.code, -32700);
  assert.ok(output.every((line) => line.endsWith("\n") && line.slice(0, -1).includes("\n") === false));
});

test("executable stdio server emits only JSON-RPC lines and defaults to not shared", () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), "workbench-observer-mcp-"));
  try {
    const messages = [
      request(1, "initialize", { protocolVersion: "2025-11-25" }),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      request(2, "tools/list"),
      request(3, "tools/call", { name: TOOL_NAME, arguments: {} })
    ];
    const spawned = childProcess.spawnSync(process.execPath, [
      path.resolve(__dirname, "..", "workbench-observer-mcp.js"),
      "--user-data",
      userDataPath
    ], {
      input: `${messages.map((message) => JSON.stringify(message)).join("\n")}\n`,
      encoding: "utf8",
      timeout: 10_000
    });
    assert.equal(spawned.status, 0, spawned.stderr);
    assert.equal(spawned.stderr, "");
    const responses = spawned.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.deepEqual(responses.map((response) => response.id), [1, 2, 3]);
    assert.equal(JSON.parse(responses[2].result.content[0].text).shared, false);
  } finally {
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
});

test("stdio implementation has no network listener or process-control dependency", () => {
  const root = path.resolve(__dirname, "..");
  const source = [
    fs.readFileSync(path.join(root, "workbench-observer-core.js"), "utf8"),
    fs.readFileSync(path.join(root, "workbench-observer-mcp.js"), "utf8")
  ].join("\n");
  assert.doesNotMatch(source, /require\(["']node:(?:http|https|net|tls|dgram|child_process)["']\)/);
  assert.doesNotMatch(source, /\.listen\s*\(/);
  assert.doesNotMatch(source, /\b(?:writeFile|appendFile|unlink|rm|rename|copyFile|mkdir)\s*\(/);
});

test("server options keep userData configuration outside tool arguments", () => {
  assert.deepEqual(parseServerOptions(["--user-data", "C:\\WorkbenchData"], {}), {
    userDataPath: path.resolve("C:\\WorkbenchData")
  });
  assert.deepEqual(parseServerOptions([], { WORKBENCH_USER_DATA_PATH: "C:\\EnvData" }), {
    userDataPath: path.resolve("C:\\EnvData")
  });
  assert.throws(() => parseServerOptions([], {}), /WORKBENCH_USER_DATA_PATH/);
  assert.throws(() => parseServerOptions(["--port", "1234"], {}), /Unsupported argument/);
});
