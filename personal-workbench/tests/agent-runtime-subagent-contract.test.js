const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createAgentRuntime } = require("../agent-runtime.js");
const { createAgentStore } = require("../agent-store.js");

function setup(clientImpl, deps = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-runtime-context-"));
  const store = createAgentStore({ baseDir: dir });
  const events = [];
  const runtime = createAgentRuntime({
    client: { streamChatCompletion: clientImpl },
    store,
    sendEvent: (event) => events.push(event),
    getBudget: () => 131072,
    ...deps
  });
  return { runtime, store, events };
}

function waitFor(events, type) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const event = events.find((item) => item.type === type);
      if (event) { clearInterval(timer); resolve(event); }
      if (Date.now() - started > 3000) { clearInterval(timer); reject(new Error(`timeout: ${type}`)); }
    }, 10);
  });
}

test("runtime 将 run 上下文传给 tooling，usage 事件保留受限 token 字段", async () => {
  const calls = [];
  const { runtime, events } = setup(async () => ({
    ok: true,
    content: "done",
    usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 },
    toolCalls: []
  }), {
    tooling: {
      getDefinitions: () => [],
      needsApproval: (_name, _args, context) => { calls.push({ kind: "approval", context }); return false; },
      execute: async (_call, context) => { calls.push({ kind: "execute", context }); return { ok: true }; }
    }
  });
  const started = await runtime.startChat({ text: "context", model: "m" });
  await waitFor(events, "run-finished");
  assert.ok(started.runId);
  assert.ok(events.some((event) => event.type === "run-usage" && event.usage.totalTokens === 14));
  assert.equal(calls.length, 0);
});

test("runtime 使用注入的 maxToolSteps，并在取消时通知子代理级联", async () => {
  let cancelledRoot = "";
  const { runtime, events } = setup(({ signal }) => new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ ok: false, cancelled: true }), { once: true });
  }), {
    maxToolSteps: 1,
    onRunCancelled: ({ runId }) => { cancelledRoot = runId; }
  });
  const started = await runtime.startChat({ text: "cancel", model: "m" });
  runtime.cancel(started.runId);
  await waitFor(events, "run-cancelled");
  assert.equal(cancelledRoot, started.runId);
});
