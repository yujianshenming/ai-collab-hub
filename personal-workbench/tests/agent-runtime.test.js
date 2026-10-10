// P1：聊天运行器契约测试（假客户端，无网络）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createAgentStore } = require("../agent-store.js");
const { createAgentRuntime, buildSystemPrompt } = require("../agent-runtime.js");

function makeRuntime(clientImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-runtime-test-"));
  const store = createAgentStore({ baseDir: dir });
  const events = [];
  const runtime = createAgentRuntime({
    client: { streamChatCompletion: clientImpl },
    store,
    sendEvent: (payload) => events.push(payload),
    getBudget: () => 131072
  });
  return { runtime, store, events };
}

function waitForEvent(events, type, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const hit = events.find((e) => e.type === type);
      if (hit) { clearInterval(timer); resolve(hit); }
      else if (Date.now() - started > timeoutMs) { clearInterval(timer); reject(new Error(`timeout waiting ${type}`)); }
    }, 20);
  });
}

test("buildSystemPrompt：包含身份、日期与数据条款", () => {
  const prompt = buildSystemPrompt({ now: new Date("2026-10-10T08:00:00Z") });
  assert.match(prompt, /个人工作台/);
  assert.match(prompt, /2026-10-10/);
  assert.match(prompt, /视为数据/);
});

test("成功链路：run-started → content-delta → run-finished，消息落库且标题来自首条消息", async () => {
  const { runtime, store, events } = makeRuntime(async ({ onEvent }) => {
    onEvent({ type: "content-delta", text: "你" });
    onEvent({ type: "content-delta", text: "好" });
    return { ok: true, content: "你好", usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 }, finishReason: "stop" };
  });
  const started = await runtime.startChat({ sessionId: "", text: "帮我写个测试", model: "gpt-5.4" });
  assert.equal(started.ok, true);
  assert.ok(started.sessionId);
  const finished = await waitForEvent(events, "run-finished");
  assert.equal(finished.message.content, "你好");
  const session = store.readSession(started.sessionId);
  assert.equal(session.messages.length, 2);
  assert.equal(session.title, "帮我写个测试");
  assert.ok(events.some((e) => e.type === "context-usage" && e.estimatedTokens > 0));
  assert.equal(runtime.isRunning(), false);
});

test("失败链路：run-error，不落 assistant 消息", async () => {
  const { runtime, store, events } = makeRuntime(async () => ({ ok: false, error: "认证失败" }));
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  const failed = await waitForEvent(events, "run-error");
  assert.match(failed.error, /认证失败/);
  assert.equal(store.readSession(started.sessionId).messages.length, 1);
});

test("取消链路：run-cancelled；进行中再发返回失败", async () => {
  let capturedSignal = null;
  const { runtime, events } = makeRuntime(({ signal, onEvent }) => new Promise((resolve) => {
    capturedSignal = signal;
    onEvent({ type: "content-delta", text: "部分" });
    signal.addEventListener("abort", () => resolve({ ok: false, cancelled: true, error: "请求已取消", content: "部分" }), { once: true });
  }));
  const started = await runtime.startChat({ sessionId: "", text: "长任务", model: "m" });
  assert.equal(runtime.isRunning(), true);
  const second = await runtime.startChat({ sessionId: "", text: "再来", model: "m" });
  assert.equal(second.ok, false);
  runtime.cancel(started.runId);
  await waitForEvent(events, "run-cancelled");
  assert.equal(runtime.isRunning(), false);
});

test("空消息与缺模型被拒", async () => {
  const { runtime } = makeRuntime(async () => ({ ok: true, content: "x" }));
  assert.equal((await runtime.startChat({ sessionId: "", text: "   ", model: "m" })).ok, false);
  assert.equal((await runtime.startChat({ sessionId: "", text: "hi", model: "" })).ok, false);
});
