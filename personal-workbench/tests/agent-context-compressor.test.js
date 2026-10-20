// tests/agent-context-compressor.test.js
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ContextCompressor, MAX_RETAIN_MESSAGES } = require("../agent-context-compressor.js");
const { toRequestMessages, SESSION_HISTORY_LIMIT } = require("../agent-runtime.js");

test("ContextCompressor - compress 方法", async (t) => {
  await t.test("应处理空消息列表", async () => {
    const compressor = new ContextCompressor();
    const result = await compressor.compress([]);
    assert.deepEqual(result.messages, []);
    assert.equal(result.compressed, false);
    assert.equal(result.stats, null);
  });

  await t.test("低占用时不应压缩", async () => {
    const compressor = new ContextCompressor();
    const messages = [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" }
    ];

    const result = await compressor.compress(messages, 256000);
    assert.equal(result.compressed, false);
    assert.equal(result.stats, null);
  });

  await t.test("应复制消息而不修改原数组", async () => {
    const compressor = new ContextCompressor();
    const messages = [
      { role: "user", content: "Hello" }
    ];
    const originalLength = messages.length;

    await compressor.compress(messages, 256000);
    assert.equal(messages.length, originalLength);
  });
});

test("ContextCompressor - summarize 方法", async (t) => {
  await t.test("无客户端时应使用降级总结", async () => {
    const compressor = new ContextCompressor({ client: null });
    const messages = [
      { role: "user", content: "Tell me about React" },
      { role: "assistant", content: "React is a library..." }
    ];

    const summary = await compressor.summarize(messages);
    assert.equal(typeof summary, "string");
    assert(summary.length > 0);
  });

  await t.test("降级总结应包含消息计数", async () => {
    const compressor = new ContextCompressor();
    const messages = [
      { role: "user", content: "Q1" },
      { role: "assistant", content: "A1" },
      { role: "user", content: "Q2" },
      { role: "assistant", content: "A2" }
    ];

    const summary = await compressor.summarize(messages);
    assert(summary.includes("4"));
  });
});

test("ContextCompressor - _fallbackSummary 方法", async (t) => {
  await t.test("应总结用户和助手消息比例", () => {
    const compressor = new ContextCompressor();
    const messages = [
      { role: "user", content: "User message 1" },
      { role: "assistant", content: "Assistant response 1" },
      { role: "user", content: "User message 2" },
      { role: "assistant", content: "Assistant response 2" }
    ];

    const summary = compressor._fallbackSummary(messages);
    assert(summary.includes("2"));
    assert(summary.includes("用户"));
  });

  await t.test("应提取最后 5 条用户消息的话题", () => {
    const compressor = new ContextCompressor();
    const messages = [];
    for (let i = 0; i < 10; i++) {
      messages.push({ role: "user", content: `Topic ${i}` });
      messages.push({ role: "assistant", content: "Response" });
    }

    const summary = compressor._fallbackSummary(messages);
    assert(summary.includes("Topic"));
  });

  await t.test("空消息列表应返回有效总结", () => {
    const compressor = new ContextCompressor();
    const summary = compressor._fallbackSummary([]);

    assert(summary !== undefined);
    assert(summary.length > 0);
  });
});

// ===================== F7：对象参数 / force / 模型与 signal 透传 / 配对边界 / 失败降级 =====================
// windowSize=10000 时保留窗口固定为 min(max(10, floor(10000*0.8/1500))=10 轮 → 20 条, MAX_RETAIN_MESSAGES=90)→20 条；
// 阈值 7000 很小，因此无需构造超阈值的大消息，force 用例与配对边界用例都可用小数组精确摆布边界。

function toolCall(id, name, args) {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args || {}) } };
}

function plainMessages(count, prefix = "m") {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ role: i % 2 === 0 ? "user" : "assistant", content: `${prefix}-${i}` });
  }
  return out;
}

function retainingSummaryCaptured(calls) {
  return calls[0]?.messages?.[0]?.content || "";
}

function assertRetainedPairs(messages) {
  const retained = messages.slice(1); // 跳过摘要
  const callIds = new Set();
  for (const m of retained) {
    if (m.role === "assistant" && Array.isArray(m.toolCalls)) {
      for (const call of m.toolCalls) callIds.add(call.id);
    }
  }
  for (const m of retained) {
    if (m.role === "tool") assert.ok(callIds.has(m.toolCallId), `保留区 tool ${m.toolCallId} 无配对 assistant`);
  }
}

test("F7：force 旁路 70% 阈值检查（手动压缩语义）", async () => {
  const compressor = new ContextCompressor();
  const messages = plainMessages(24);

  const relaxed = await compressor.compress(messages, { windowSize: 10000 });
  assert.equal(relaxed.compressed, false); // 低于阈值不压（对象形态 windowSize）

  const legacy = await compressor.compress(messages, 10000);
  assert.equal(legacy.compressed, false); // number 形态向后兼容

  const forced = await compressor.compress(messages, { windowSize: 10000, force: true });
  assert.equal(forced.compressed, true);
  assert.equal(forced.messages.length, 21); // 保留 20 条 + 摘要
  assert.equal(forced.messages[0].role, "system");
  assert.ok(forced.messages[0].content.startsWith("【历史对话总结】"));
  assert.equal(forced.stats.preservedRounds, 10);
  assert.equal(forced.stats.compressedRounds, 2);
  assert.ok(forced.stats.beforeTokens > 0);
  assert.ok(forced.stats.afterTokens > 0);
});

test("F7：force 时历史整体落在保留窗口内 → 压前半部分（≥10 条保留）；极小历史不压", async () => {
  const compressor = new ContextCompressor();

  // 16 条 ≤ 保留窗口 20 条：半量回退保留最近 max(10, 8)=10 条（F7 修复后 force 与自动路径统一规则）
  const forced = await compressor.compress(plainMessages(16), { windowSize: 10000, force: true });
  assert.equal(forced.compressed, true);
  assert.equal(forced.messages.length, 11);
  assert.equal(forced.stats.preservedRounds, 5);
  assert.equal(forced.stats.compressedRounds, 3);

  // 10 条＝最低保留量：无足够历史可压（≤10 条半量回退不适用，force 亦维持不压缩）
  const skipped = await compressor.compress(plainMessages(10), { windowSize: 10000, force: true });
  assert.equal(skipped.compressed, false);
  assert.equal(skipped.stats, null);
});

test("F7：summarize/compress 透传 model 与 signal（缺省模型回落 claude-sonnet-4-6）", async () => {
  const calls = [];
  const controller = new AbortController();
  const compressor = new ContextCompressor({
    client: { streamChatCompletion: async (params) => { calls.push(params); return { ok: true, content: "模型摘要" }; } }
  });
  const conversation = [{ role: "user", content: "hi" }];

  await compressor.summarize(conversation, { model: "my-model", signal: controller.signal });
  assert.equal(calls[0].model, "my-model");
  assert.equal(calls[0].signal, controller.signal);

  await compressor.summarize(conversation);
  assert.equal(calls[1].model, "claude-sonnet-4-6"); // 缺省回落（不再是 gpt-4o-mini）

  const result = await compressor.compress(plainMessages(24), {
    windowSize: 10000,
    model: "session-model",
    signal: controller.signal,
    force: true
  });
  assert.equal(result.compressed, true);
  assert.equal(calls[2].model, "session-model");
  assert.equal(calls[2].signal, controller.signal);
  assert.ok(result.messages[0].content.includes("模型摘要"));
});

test("F7：配对边界修复——边界切在 assistant 与 tool 回复之间，assistant 一并纳入保留", async () => {
  const calls = [];
  const compressor = new ContextCompressor({
    client: { streamChatCompletion: async (params) => { calls.push(params); return { ok: true, content: "S" }; } }
  });
  // 22 条 → 保留 20 条 → 初始边界 index 2（恰好落在 assistant(call_a) 与其 tool 回复之间）
  const messages = [
    { role: "user", content: "OLD-USER-MARKER" },
    { role: "assistant", content: "", toolCalls: [toolCall("call_a", "read_file", { path: "a.txt" })] },
    { role: "tool", toolCallId: "call_a", name: "read_file", content: "TOOL-PAYLOAD-A" },
    ...plainMessages(19, "tail")
  ];
  const result = await compressor.compress(messages, { windowSize: 10000, force: true });

  assert.equal(result.compressed, true);
  assert.equal(result.messages[1].role, "assistant");
  assert.equal(result.messages[1].toolCalls[0].id, "call_a");
  assert.equal(result.messages[2].role, "tool");
  assert.equal(result.messages[2].toolCallId, "call_a");
  assertRetainedPairs(result.messages);
  // 总结侧只含 header 之前的旧消息；tool 载荷随 assistant 一起留在保留区
  const summaryPrompt = retainingSummaryCaptured(calls);
  assert.ok(summaryPrompt.includes("OLD-USER-MARKER"));
  assert.ok(!summaryPrompt.includes("TOOL-PAYLOAD-A"));
});

test("F7：配对边界修复——边界切在同一 assistant 的两个 tool 回复中间，整对一并保留", async () => {
  const calls = [];
  const compressor = new ContextCompressor({
    client: { streamChatCompletion: async (params) => { calls.push(params); return { ok: true, content: "S" }; } }
  });
  // 23 条 → 保留 20 条 → 初始边界 index 3（落在 tool(call_b1) 与 tool(call_b2) 之间）
  const messages = [
    { role: "user", content: "OLD-USER-MARKER-2" },
    { role: "assistant", content: "", toolCalls: [toolCall("call_b1", "read_file", {}), toolCall("call_b2", "read_file", {})] },
    { role: "tool", toolCallId: "call_b1", name: "read_file", content: "TOOL-PAYLOAD-B1" },
    { role: "tool", toolCallId: "call_b2", name: "read_file", content: "TOOL-PAYLOAD-B2" },
    ...plainMessages(19, "tail")
  ];
  const result = await compressor.compress(messages, { windowSize: 10000, force: true });

  assert.equal(result.compressed, true);
  assert.equal(result.messages[1].role, "assistant");
  assert.deepEqual(result.messages[1].toolCalls.map((c) => c.id), ["call_b1", "call_b2"]);
  assert.equal(result.messages[2].toolCallId, "call_b1");
  assert.equal(result.messages[3].toolCallId, "call_b2");
  assertRetainedPairs(result.messages);
  const summaryPrompt = retainingSummaryCaptured(calls);
  assert.ok(summaryPrompt.includes("OLD-USER-MARKER-2"));
  assert.ok(!summaryPrompt.includes("TOOL-PAYLOAD-B1"));
  assert.ok(!summaryPrompt.includes("TOOL-PAYLOAD-B2"));
});

test("F7：总结 LLM 抛错 → _fallbackSummary 降级，压缩产物仍可用、尾部历史保留", async () => {
  const compressor = new ContextCompressor({
    client: { streamChatCompletion: async () => { throw new Error("gateway down"); } }
  });
  const messages = plainMessages(24);
  const result = await compressor.compress(messages, { windowSize: 10000, force: true });

  assert.equal(result.compressed, true);
  assert.equal(result.messages.length, 21);
  assert.ok(result.messages[0].content.startsWith("【历史对话总结】"));
  assert.ok(result.messages[0].content.includes("对话包含")); // _fallbackSummary 特征文案
  // 历史可继续：尾部最近消息原样保留
  assert.deepEqual(result.messages[20], messages[23]);

  // ok:false（网关拒绝）同样回落降级总结
  const failing = new ContextCompressor({
    client: { streamChatCompletion: async () => ({ ok: false, error: "认证失败" }) }
  });
  const rejected = await failing.compress(plainMessages(24), { windowSize: 10000, force: true });
  assert.equal(rejected.compressed, true);
  assert.ok(rejected.messages[0].content.includes("对话包含"));
});

// ===================== F7 评审修复：保留上限 90（发送窗口 100） + 自动路径半量回退 =====================
// 规则（与 agent-runtime.js SESSION_HISTORY_LIMIT=100 的发送窗口对齐）：
// - 保留条数 = min(启发式 max(10, floor(windowSize*0.8/1500))*2, MAX_RETAIN_MESSAGES=90)；
//   压缩产物 [摘要] + 保留 ≤ 100 条，摘要必落在 toRequestMessages 的 slice(-100) 窗口内（解除 shadowing）。
// - 保留启发式覆盖全体（keepCount ≥ 条数）且 messages.length > 10 时半量回退保留 max(10, floor(len/2))，
//   force 与自动路径统一；messages.length ≤ 10 无足够历史，维持 compressed:false。
// - 配对边界回拉优先保证 assistant(toolCalls)/tool 成对，允许保留条数小幅超出 90（勿拆对）。

function cjkMessages(count, chars) {
  const filler = "字".repeat(chars);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ role: i % 2 === 0 ? "user" : "assistant", content: `${filler}${i}` });
  }
  return out;
}

test("F7 修复：自动路径超阈值但保留启发式覆盖全体（33×3000 CJK @128k）→ 真压缩（旧行为静默 no-op）", async () => {
  const compressor = new ContextCompressor();
  const messages = cjkMessages(33, 3000); // ≈ 99165 tokens ≥ 128000*0.7=89600 阈值

  // 旧行为：保留启发式 136 条 ≥ 33 条 → 直接 compressed:false（自动压缩形同虚设）
  const result = await compressor.compress(messages, { windowSize: 128000 });
  assert.equal(result.compressed, true);
  assert.ok(result.stats.beforeTokens >= Math.floor(128000 * 0.7), `beforeTokens ${result.stats.beforeTokens} 应超阈值`);
  // 半量回退：max(10, floor(33/2))=16 条保留 + 摘要 1 条，且 ≤ MAX_RETAIN_MESSAGES
  assert.equal(result.messages.length, 17);
  assert.ok(result.messages.length - 1 <= MAX_RETAIN_MESSAGES);
  assert.equal(result.stats.preservedRounds, 8);
  assert.equal(result.stats.compressedRounds, 9);
  assert.equal(result.messages[0].role, "system");
  assert.ok(result.messages[0].content.startsWith("【历史对话总结】"));
  // 压缩后明显下降，且落在 windowSize 数量级内
  assert.ok(result.stats.afterTokens < result.stats.beforeTokens * 0.6, `after ${result.stats.afterTokens} 应明显低于 before ${result.stats.beforeTokens}`);
  assert.ok(result.stats.afterTokens <= 128000);
});

test("F7 修复：300 条大历史 → 保留封顶 90（不再 136），摘要落在 SESSION_HISTORY_LIMIT=100 发送窗口内", async () => {
  const compressor = new ContextCompressor();
  const messages = cjkMessages(300, 3000);

  const result = await compressor.compress(messages, { windowSize: 128000 });
  assert.equal(result.compressed, true);
  // 启发式 136 条 → 封顶 90 条（90 < 300 不触发半量回退），保留数 = 结果长度 − 摘要
  assert.equal(result.messages.length - 1, MAX_RETAIN_MESSAGES);
  assert.equal(result.messages.length, MAX_RETAIN_MESSAGES + 1);
  assert.equal(result.stats.preservedRounds, 45);
  assert.equal(result.stats.compressedRounds, 105);
  // 模拟 runtime 发送窗口：toRequestMessages 内部 slice(-100) 后摘要不被截掉（旧 137 条时摘要会被截走）
  assert.equal(SESSION_HISTORY_LIMIT, 100);
  const wire = toRequestMessages(result.messages);
  assert.equal(wire.length, result.messages.length); // 1+90=91 ≤ 100，全量进窗口
  assert.ok(wire.length <= SESSION_HISTORY_LIMIT);
  assert.equal(wire[0].role, "system");
  assert.ok(wire[0].content.startsWith("【历史对话总结】"));
});

test("F7 修复：≤10 条即使超阈值也维持 compressed:false（无足够历史可压）", async () => {
  const compressor = new ContextCompressor();
  const messages = cjkMessages(10, 3000); // 10×3005≈30050 tokens ≥ 10000*0.7 阈值

  const result = await compressor.compress(messages, { windowSize: 10000 });
  assert.equal(result.compressed, false);
  assert.equal(result.stats, null);
  assert.deepEqual(result.messages, messages); // 原样返回副本
});

