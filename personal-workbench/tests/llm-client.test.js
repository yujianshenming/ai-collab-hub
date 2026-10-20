// M2：llm-client 契约测试 —— 本地假 HTTP 服务（node:http 随机端口），
// 绝不访问真实网关；假 key 为合成数据（计划书 §7 测试纪律）
const assert = require("node:assert");
const test = require("node:test");
const http = require("node:http");

const {
  createLlmClient,
  sanitizeErrorText,
  safeErrorForStatus,
  extractMessageContent,
  normalizeMessageContent,
  normalizeMessages
} = require("../llm-client.js");

const FAKE_KEY = "sk-fake-test-key-000000";

// 启动一次性假网关：handler(req, res, bodyText) 决定响应
function startFakeGateway(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => handler(req, res, raw));
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function makeClient(baseUrl, apiKey = FAKE_KEY) {
  return createLlmClient({ baseUrl, getApiKey: () => apiKey });
}

function chatPayload(content) {
  return JSON.stringify({ choices: [{ message: { content } }] });
}

test("无 key 时直接失败，不发起任何请求", async () => {
  let hit = 0;
  const gateway = await startFakeGateway((req, res) => { hit += 1; res.end("{}"); });
  try {
    const client = makeClient(gateway.baseUrl, "");
    const result = await client.chatCompletion({ model: "claude-sonnet-4-6", messages: [] });
    assert.equal(result.ok, false);
    assert.match(result.error, /尚未配置 API key/);
    assert.equal(hit, 0);
  } finally {
    await gateway.close();
  }
});

test("chatCompletion：携带 Bearer 头，解析纯字符串内容", async () => {
  let seenAuth = "";
  let seenBody = null;
  const gateway = await startFakeGateway((req, res, raw) => {
    seenAuth = req.headers.authorization;
    seenBody = JSON.parse(raw);
    res.setHeader("content-type", "application/json");
    res.end(chatPayload("OK"));
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.chatCompletion({
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 16
    });
    assert.deepEqual(result, { ok: true, content: "OK" });
    assert.equal(seenAuth, `Bearer ${FAKE_KEY}`);
    assert.equal(seenBody.model, "claude-sonnet-4-6");
    assert.equal(seenBody.max_tokens, 16);
    assert.equal(seenBody.temperature, 0);
  } finally {
    await gateway.close();
  }
});

test("chatCompletion：内容数组形状拼接，空内容视为失败", async () => {
  const bodies = [
    JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "第一" }, "第二"] } }] }),
    chatPayload("   ")
  ];
  const gateway = await startFakeGateway((req, res) => {
    res.end(bodies.shift());
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const first = await client.chatCompletion({ model: "m", messages: [] });
    assert.deepEqual(first, { ok: true, content: "第一第二" });
    const second = await client.chatCompletion({ model: "m", messages: [] });
    assert.equal(second.ok, false);
    assert.match(second.error, /空内容/);
  } finally {
    await gateway.close();
  }
});

test("HTTP 错误映射为安全文案，响应体不透传，key 不出现在返回值", async () => {
  const statuses = [401, 403, 404, 429, 503];
  let index = 0;
  const gateway = await startFakeGateway((req, res) => {
    res.statusCode = statuses[index];
    index += 1;
    // 恶意响应体：回显 Authorization 头，客户端必须不透传
    res.end(JSON.stringify({ error: `boom ${req.headers.authorization}` }));
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const expected = [/认证失败/, /没有权限/, /不存在/, /过于频繁/, /网关服务异常（503）/];
    for (let i = 0; i < statuses.length; i += 1) {
      const result = await client.chatCompletion({ model: "m", messages: [] });
      assert.equal(result.ok, false);
      assert.equal(result.status, statuses[i]);
      assert.match(result.error, expected[i]);
      assert.ok(!JSON.stringify(result).includes(FAKE_KEY), "key 绝不出现在返回值");
    }
  } finally {
    await gateway.close();
  }
});

test("非法 JSON 与空响应都按失败处理", async () => {
  const bodies = ["not-json{{{", ""];
  const gateway = await startFakeGateway((req, res) => { res.end(bodies.shift()); });
  try {
    const client = makeClient(gateway.baseUrl);
    const bad = await client.listModels();
    assert.equal(bad.ok, false);
    assert.match(bad.error, /不是合法 JSON/);
    const empty = await client.listModels();
    assert.equal(empty.ok, false);
    assert.match(empty.error, /空响应/);
  } finally {
    await gateway.close();
  }
});

test("listModels：两种形状都归一为 ids，不识别形状按失败", async () => {
  const bodies = [
    JSON.stringify({ object: "list", data: [{ id: "claude-sonnet-4-6" }, { id: "gpt-5.4" }] }),
    JSON.stringify(["glm-5", "kimi-k2.6"]),
    JSON.stringify({ unexpected: true })
  ];
  const gateway = await startFakeGateway((req, res) => {
    assert.equal(req.url, "/models");
    res.end(bodies.shift());
  });
  try {
    const client = makeClient(gateway.baseUrl);
    assert.deepEqual(await client.listModels(), { ok: true, ids: ["claude-sonnet-4-6", "gpt-5.4"] });
    assert.deepEqual(await client.listModels(), { ok: true, ids: ["glm-5", "kimi-k2.6"] });
    const bad = await client.listModels();
    assert.equal(bad.ok, false);
    assert.match(bad.error, /无法识别/);
  } finally {
    await gateway.close();
  }
});

test("超时：慢响应返回 timedOut，不抛异常", async () => {
  const gateway = await startFakeGateway((req, res) => {
    setTimeout(() => res.end(chatPayload("late")), 2000);
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.chatCompletion({ model: "m", messages: [], timeoutMs: 150 });
    assert.equal(result.ok, false);
    assert.equal(result.timedOut, true);
    assert.match(result.error, /超时/);
  } finally {
    await gateway.close();
  }
});

test("外部取消：AbortController 返回 cancelled", async () => {
  const gateway = await startFakeGateway((req, res) => {
    setTimeout(() => res.end(chatPayload("late")), 2000);
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const result = await client.chatCompletion({ model: "m", messages: [], signal: controller.signal });
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
  } finally {
    await gateway.close();
  }
});

test("testModel：成功带 latencyMs，失败带安全错误", async () => {
  const bodies = [chatPayload("OK"), null];
  const gateway = await startFakeGateway((req, res, raw) => {
    const body = bodies.shift();
    if (body) {
      const parsed = JSON.parse(raw);
      assert.equal(parsed.max_tokens, 16);
      res.end(body);
    } else {
      res.statusCode = 401;
      res.end("{}");
    }
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const good = await client.testModel("claude-sonnet-4-6");
    assert.equal(good.ok, true);
    assert.equal(typeof good.latencyMs, "number");
    const bad = await client.testModel("claude-sonnet-4-6");
    assert.equal(bad.ok, false);
    assert.match(bad.error, /认证失败/);
    assert.ok(!JSON.stringify(bad).includes(FAKE_KEY));
  } finally {
    await gateway.close();
  }
});

test("连接失败：错误文本经脱敏且不含 key", async () => {
  // 指向已关闭端口
  const gateway = await startFakeGateway((req, res) => res.end("{}"));
  const deadUrl = gateway.baseUrl;
  await gateway.close();
  const client = makeClient(deadUrl);
  const result = await client.chatCompletion({ model: "m", messages: [] });
  assert.equal(result.ok, false);
  assert.match(result.error, /无法连接模型网关/);
  assert.ok(!result.error.includes(FAKE_KEY));
});

test("chatCompletion 注入 retry policy 后只对 503 重试并返回成功", async () => {
  let attempts = 0;
  const gateway = await startFakeGateway((req, res) => {
    attempts += 1;
    if (attempts === 1) {
      res.statusCode = 503;
      res.end(JSON.stringify({ error: "temporary" }));
      return;
    }
    res.end(chatPayload("retried"));
  });
  try {
    const { createRetryPolicy } = require("../agent-retry-policy.js");
    const client = createLlmClient({
      baseUrl: gateway.baseUrl,
      getApiKey: () => FAKE_KEY,
      retryPolicy: createRetryPolicy({ maxAttempts: 2, baseDelayMs: 0 })
    });
    const result = await client.chatCompletion({ model: "m", messages: [] });
    assert.deepEqual(result, { ok: true, content: "retried" });
    assert.equal(attempts, 2);
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion 注入 retry policy 后只对 429 重试并保持流式结果", async () => {
  let attempts = 0;
  const gateway = await startFakeGateway((req, res) => {
    attempts += 1;
    if (attempts === 1) {
      res.statusCode = 429;
      res.end(JSON.stringify({ error: "temporary" }));
      return;
    }
    const send = sseSender(res);
    send({ choices: [{ delta: { content: "stream-retried" }, finish_reason: "stop" }] });
    send({ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, choices: [] });
    res.end();
  });
  try {
    const { createRetryPolicy } = require("../agent-retry-policy.js");
    const client = createLlmClient({
      baseUrl: gateway.baseUrl,
      getApiKey: () => FAKE_KEY,
      retryPolicy: createRetryPolicy({ maxAttempts: 2, baseDelayMs: 0 })
    });
    const result = await client.streamChatCompletion({ model: "m", messages: [] });
    assert.equal(result.ok, true);
    assert.equal(result.content, "stream-retried");
    assert.equal(attempts, 2);
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion 重试次数耗尽后不会递归重试", async () => {
  let attempts = 0;
  const gateway = await startFakeGateway((req, res) => {
    attempts += 1;
    res.statusCode = 503;
    res.end(JSON.stringify({ error: "still temporary" }));
  });
  try {
    const { createRetryPolicy } = require("../agent-retry-policy.js");
    const client = createLlmClient({
      baseUrl: gateway.baseUrl,
      getApiKey: () => FAKE_KEY,
      retryPolicy: createRetryPolicy({ maxAttempts: 2, baseDelayMs: 0 })
    });
    const result = await client.streamChatCompletion({ model: "m", messages: [] });
    assert.equal(result.ok, false);
    assert.match(result.error, /网关服务异常（503）/);
    assert.equal(attempts, 2);
  } finally {
    await gateway.close();
  }
});

test("sanitizeErrorText / safeErrorForStatus / extractMessageContent 纯函数行为", () => {
  assert.equal(sanitizeErrorText(`oops ${FAKE_KEY} leaked`, FAKE_KEY), "oops [REDACTED] leaked");
  assert.equal(sanitizeErrorText("header Bearer abc.def-123 tail", ""), "header Bearer [REDACTED] tail");
  assert.equal(sanitizeErrorText("x".repeat(600), "").length, 500);
  assert.equal(safeErrorForStatus(418), "请求失败（418）");
  assert.equal(extractMessageContent({ choices: [{ message: { content: "hi" } }] }), "hi");
  assert.equal(extractMessageContent({}), "");
  assert.equal(extractMessageContent({ choices: [{ message: { content: [{ text: "a" }, null, "b"] } }] }), "ab");
});

test("多模态消息只允许受控的内联图片，不接受外部 URL", () => {
  const pixel = Buffer.from("png-test").toString("base64");
  const normalized = normalizeMessages([{
    role: "user",
    content: [
      { type: "text", text: "检查当前界面" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${pixel}` } }
    ]
  }]);
  assert.equal(normalized.ok, true);
  assert.equal(normalized.messages[0].content[1].type, "image_url");
  assert.match(normalized.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(normalizeMessageContent([{ type: "image_url", image_url: { url: "https://example.com/a.png" } }]).ok, false);
  assert.equal(normalizeMessageContent([{ type: "image_url", image_url: { url: "file:///secret.png" } }]).ok, false);
});

test("多模态消息限制一张图片和 4 MiB，普通空消息保持兼容", () => {
  const pixel = Buffer.from("png-test").toString("base64");
  const twoImages = normalizeMessageContent([
    { type: "image_url", image_url: { url: `data:image/png;base64,${pixel}` } },
    { type: "image_url", image_url: { url: `data:image/png;base64,${pixel}` } }
  ]);
  assert.equal(twoImages.ok, false);
  assert.equal(normalizeMessages([]).ok, true);
  assert.equal(normalizeMessages([{ role: "system", content: "安全分析" }]).ok, true);
});

// ============ 流式扩展（P1）：SSE 解析（非标准形状容错） ============

function sseSender(res) {
  res.writeHead(200, { "content-type": "text/event-stream;charset=UTF-8" });
  return (payload) => res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

test("streamChatCompletion：标准 SSE 的 delta 增量在工具轮后仍能正常收尾", async () => {
  const gateway = await startFakeGateway((req, res, raw) => {
    const body = JSON.parse(raw);
    assert.equal(body.stream, true);
    const send = sseSender(res);
    send({ choices: [{ index: 0, delta: { role: "assistant", content: "" } }] });
    send({ choices: [{ index: 0, delta: { content: "继续" } }] });
    send({ choices: [{ index: 0, delta: { content: "完成" }, finish_reason: "stop" }] });
    send({ usage: { prompt_tokens: "11", completion_tokens: "2", total_tokens: "13" }, choices: [] });
    res.end();
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const deltas = [];
    const result = await client.streamChatCompletion({
      model: "gpt-5.4",
      messages: [
        { role: "user", content: "先读文件" },
        { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call_1", content: '{"ok":true}' }
      ],
      onEvent: (event) => { if (event.type === "content-delta") deltas.push(event.text); }
    });
    assert.equal(result.ok, true);
    assert.equal(result.content, "继续完成");
    assert.equal(result.finishReason, "stop");
    assert.deepEqual(deltas, ["继续", "完成"]);
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：非标准 SSE（无空格 data:、message 增量、无 [DONE]）", async () => {
  const gateway = await startFakeGateway((req, res, raw) => {
    const body = JSON.parse(raw);
    assert.equal(body.stream, true);
    const send = sseSender(res);
    send({ choices: [{ index: 0, message: { role: "assistant", content: "" } }] });
    send({ choices: [{ index: 0, message: { content: "你" } }] });
    send({ choices: [{ index: 0, message: { content: "好" } }] });
    send({ choices: [{ index: 0, message: { content: null }, finish_reason: "stop" }] });
    send({ usage: { prompt_tokens: "11", completion_tokens: "2", total_tokens: "13" }, choices: [] });
    res.end();
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const deltas = [];
    const result = await client.streamChatCompletion({
      model: "gpt-5.4",
      messages: [{ role: "user", content: "hi" }],
      onEvent: (event) => { if (event.type === "content-delta") deltas.push(event.text); }
    });
    assert.equal(result.ok, true);
    assert.equal(result.content, "你好");
    assert.equal(result.finishReason, "stop");
    assert.deepEqual(result.usage, { promptTokens: 11, completionTokens: 2, totalTokens: 13 });
    assert.deepEqual(deltas, ["你", "好"]);
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：tool_calls 参数分片按 index 累积，[DONE] 兼容结束", async () => {
  const gateway = await startFakeGateway((req, res) => {
    const send = sseSender(res);
    send({ choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read_file", arguments: "" } }] } }] });
    send({ choices: [{ index: 0, message: { tool_calls: [{ index: 0, function: { arguments: "{\"pa" } }] } }] });
    send({ choices: [{ index: 0, message: { tool_calls: [{ index: 0, function: { arguments: "th\":\"a.txt\"}" } }] } }] });
    send({ choices: [{ index: 0, message: { content: null }, finish_reason: "tool_calls" }] });
    send("[DONE]");
    res.end();
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    assert.equal(result.ok, true);
    assert.equal(result.finishReason, "tool_calls");
    assert.deepEqual(result.toolCalls, [{
      id: "call_1", type: "function",
      function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" }
    }]);
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：delta 工具参数交错分片按 index 配对，兼容同流 message 增量", async () => {
  const gateway = await startFakeGateway((req, res) => {
    const send = sseSender(res);
    send({ choices: [{ index: 0, delta: { content: "先读文件", tool_calls: [
      { index: 0, id: "call_read", type: "function", function: { name: "read_file", arguments: '{"pa' } },
      { index: 1, id: "call_list", type: "function", function: { name: "list_directory", arguments: '{"path":' } }
    ] } }] });
    send({ choices: [{ index: 0, message: { content: "再看目录" } }] });
    send({ choices: [{ index: 0, delta: { tool_calls: [
      { index: 1, function: { arguments: '"."}' } },
      { index: 0, function: { arguments: 'th":"README.md"}' } }
    ] } }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    send("[DONE]");
    res.end();
  });
  try {
    const result = await makeClient(gateway.baseUrl).streamChatCompletion({
      model: "m", messages: [{ role: "user", content: "了解项目" }]
    });
    assert.equal(result.ok, true);
    assert.equal(result.content, "先读文件再看目录");
    assert.equal(result.finishReason, "tool_calls");
    assert.deepEqual(result.toolCalls, [
      { id: "call_read", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } },
      { id: "call_list", type: "function", function: { name: "list_directory", arguments: '{"path":"."}' } }
    ]);
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：流内 4xx 映射安全文案；key 不出现", async () => {
  const gateway = await startFakeGateway((req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "boom " + req.headers.authorization }));
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.streamChatCompletion({ model: "m", messages: [] });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.match(result.error, /认证失败/);
    assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：外部取消返回 cancelled，已收增量保留在 content", async () => {
  const gateway = await startFakeGateway((req, res) => {
    const send = sseSender(res);
    send({ choices: [{ index: 0, message: { content: "部分" } }] });
    // 保持连接不结束
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 120);
    const result = await client.streamChatCompletion({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      signal: controller.signal
    });
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.content, "部分");
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：CRLF 事件分隔符（\\r\\n\\r\\n）与跨块半截 \\r 兼容", async () => {
  const gateway = await startFakeGateway((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    // 第一个事件以 "\r\n\r" 结束（半截 \r 跨到下一块），再补 "\n" 完成分隔符
    res.write(`data:${JSON.stringify({ choices: [{ index: 0, message: { content: "甲" } }] })}\r\n\r`);
    setTimeout(() => {
      res.write(`\ndata:${JSON.stringify({ choices: [{ index: 0, message: { content: "乙" } }] })}\r\n\r\n`);
      res.end();
    }, 30);
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    assert.equal(result.ok, true);
    assert.equal(result.content, "甲乙");
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：流以裸 \\r 结尾时最后一个事件仍被冲刷（\\r\\r + EOF）", async () => {
  const gateway = await startFakeGateway((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data:${JSON.stringify({ choices: [{ index: 0, message: { content: "终" } }] })}\r\r`);
    res.end();
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    assert.equal(result.ok, true);
    assert.equal(result.content, "终");
  } finally {
    await gateway.close();
  }
});

// ============ F1：tools / role tool 支持 ============

test("streamChatCompletion 仅在显式传 tools 时发送 tools 字段", async () => {
  const seen = [];
  const gateway = await startFakeGateway((req, res, raw) => {
    seen.push(JSON.parse(raw));
    res.writeHead(200, { "content-type": "text/event-stream;charset=UTF-8" });
    res.write(`data:${JSON.stringify({ choices: [{ index: 0, message: { content: "ok" } }] })}\n\n`);
    res.end();
  });
  try {
    const client = makeClient(gateway.baseUrl);
    await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    const tools = [{ type: "function", function: { name: "read_file", description: "d", parameters: { type: "object", properties: {} } } }];
    await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "x" }], tools });
    assert.equal(seen[0].tools, undefined);
    assert.deepEqual(seen[1].tools, tools);
  } finally {
    await gateway.close();
  }
});

test("normalizeMessages：tool 消息需合法 tool_call_id；assistant 的 tool_calls 被净化保留", () => {
  const ok = normalizeMessages([
    { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_1", content: "{\"ok\":true}" }
  ]);
  assert.equal(ok.ok, true);
  assert.equal(ok.messages[0].tool_calls.length, 1);
  assert.equal(ok.messages[1].role, "tool");
  assert.equal(ok.messages[1].tool_call_id, "call_1");
  // 非法 tool_call_id 拒绝
  assert.equal(normalizeMessages([{ role: "tool", content: "x" }]).ok, false);
  assert.equal(normalizeMessages([{ role: "tool", tool_call_id: 42, content: "x" }]).ok, false);
  assert.equal(normalizeMessages([{ role: "tool", tool_call_id: "bad id\u0000", content: "x" }]).ok, false);
  // assistant 的非法 tool_calls 条目被丢弃而非整体拒绝；超 32 截断
  const many = Array.from({ length: 40 }, (_, i) => ({ id: `call_${i}`, type: "function", function: { name: "read_file", arguments: "{}" } }));
  const mixed = normalizeMessages([{ role: "assistant", content: "x", tool_calls: [null, { id: "..bad", function: {} }, ...many] }]);
  assert.equal(mixed.ok, true);
  assert.equal(mixed.messages[0].tool_calls.length, 32);
});

test("chatCompletion：带 tools 时 tool_calls 返回 {ok, content, toolCalls}，无 tools 时形状不变", async () => {
  const bodies = [
    JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }),
    chatPayload("plain")
  ];
  const gateway = await startFakeGateway((req, res) => { res.end(bodies.shift()); });
  try {
    const client = makeClient(gateway.baseUrl);
    const tools = [{ type: "function", function: { name: "read_file", description: "d", parameters: { type: "object", properties: {} } } }];
    const withTools = await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }], tools });
    assert.equal(withTools.ok, true);
    assert.equal(withTools.toolCalls.length, 1);
    assert.equal(Array.isArray(withTools.usage) === false, true);
    const plain = await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    assert.deepEqual(plain, { ok: true, content: "plain" });
  } finally {
    await gateway.close();
  }
});

test("streamChatCompletion：组装后的 toolCalls 过净化器（非法 name 丢弃、type 归一）", async () => {
  const gateway = await startFakeGateway((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream;charset=UTF-8" });
    const send = (p) => res.write(`data:${JSON.stringify(p)}\n\n`);
    // 合法调用与非法调用（name 含空格）各一，分片形式流入
    send({ choices: [{ index: 0, message: { content: null, tool_calls: [
      { index: 0, id: "call_1", type: "function", function: { name: "read_file", arguments: "" } },
      { index: 1, id: "call_bad", type: "function", function: { name: "bad name", arguments: "" } }
    ] } }] });
    send({ choices: [{ index: 0, message: { tool_calls: [{ index: 0, function: { arguments: "{}" } }, { index: 1, function: { arguments: "{}" } }] } }] });
    send({ choices: [{ index: 0, message: { content: null }, finish_reason: "tool_calls" }] });
    res.end();
  });
  try {
    const client = makeClient(gateway.baseUrl);
    const result = await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    assert.equal(result.ok, true);
    assert.equal(result.toolCalls.length, 1);
    assert.deepEqual(result.toolCalls[0], { id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } });
  } finally {
    await gateway.close();
  }
});

// D5 实测缺陷：工具密集的长上下文轮次里，网关首字节迟于 60s 的空闲上限，
// 流式请求被客户端 abort 成 { timedOut: true }（无 HTTP status），
// 而 isRetryable 只认 DEFAULT_RETRYABLE_CODES 和 408/429/5xx，于是整个 run 直接 run-error。
// 超时是典型的瞬时故障，必须和 429/503 一样进入有限重试。
test("streamChatCompletion 超时（timedOut）必须进入重试而不是直接失败", async () => {
  let attempts = 0;
  const gateway = await startFakeGateway((req, res) => {
    attempts += 1;
    if (attempts === 1) {
      // 首次：建立连接但一个字节都不发，制造「首字节超时」
      res.writeHead(200, { "content-type": "text/event-stream;charset=UTF-8" });
      return;
    }
    const send = sseSender(res);
    send({ choices: [{ delta: { content: "after-timeout" }, finish_reason: "stop" }] });
    res.end();
  });
  try {
    const { createRetryPolicy } = require("../agent-retry-policy.js");
    const client = createLlmClient({
      baseUrl: gateway.baseUrl,
      getApiKey: () => FAKE_KEY,
      retryPolicy: createRetryPolicy({ maxAttempts: 3, baseDelayMs: 0 })
    });
    const result = await client.streamChatCompletion({ model: "m", messages: [], timeoutMs: 1500 });
    assert.equal(result.ok, true, `超时应重试后成功，实际 ${result.error || ""}`);
    assert.equal(result.content, "after-timeout");
    assert.equal(attempts, 2);
  } finally {
    await gateway.close();
  }
});

// 把 timedOut 纳入可重试后新引入的风险：如果流已经吐出过增量再超时，
// 重试会用同一个 onEvent 从头再发一遍，用户界面上就会看到重复/交错的正文。
// 约束：只有「尚未产出任何内容」的超时才允许重试；已产出内容的超时必须原样返回部分结果。
test("streamChatCompletion 已输出增量后超时不得重试重发（防正文重复）", async () => {
  let attempts = 0;
  const gateway = await startFakeGateway((req, res) => {
    attempts += 1;
    const send = sseSender(res);
    send({ choices: [{ delta: { content: `片段${attempts}` } }] });
    // 发完一段就静默，制造「已出内容后空闲超时」
  });
  try {
    const { createRetryPolicy } = require("../agent-retry-policy.js");
    const deltas = [];
    const client = createLlmClient({
      baseUrl: gateway.baseUrl,
      getApiKey: () => FAKE_KEY,
      retryPolicy: createRetryPolicy({ maxAttempts: 3, baseDelayMs: 0 })
    });
    const result = await client.streamChatCompletion({
      model: "m",
      messages: [],
      timeoutMs: 1500,
      onEvent: (event) => { if (event.type === "content-delta") deltas.push(event.text); }
    });
    assert.equal(result.ok, false);
    assert.equal(result.timedOut, true);
    assert.equal(attempts, 1, `已产出内容的超时不应重试，实际请求了 ${attempts} 次`);
    assert.deepEqual(deltas, ["片段1"], `onEvent 不得重复发送正文，实际 ${JSON.stringify(deltas)}`);
  } finally {
    await gateway.close();
  }
});

// D5 第五跑实测缺陷：传输层中断（socket 被对端重置）走的是 catch 末尾的
// 「无法连接模型网关」分支，该分支只回 error 文本，丢掉了 error.code，
// 于是 isRetryable 的 DEFAULT_RETRYABLE_CODES（ECONNRESET/ETIMEDOUT/...）永远匹配不上，
// 长上下文轮次一次瞬时断流就直接打死整个 run。网络错误码必须透出以便重试。
test("streamChatCompletion 传输中断必须透出错误码并进入重试", async () => {
  let attempts = 0;
  const gateway = await startFakeGateway((req, res) => {
    attempts += 1;
    if (attempts === 1) {
      // 不发任何字节直接摧毁 socket，制造 ECONNRESET 类传输错误
      res.socket?.destroy();
      return;
    }
    const send = sseSender(res);
    send({ choices: [{ delta: { content: "after-reset" }, finish_reason: "stop" }] });
    res.end();
  });
  try {
    const { createRetryPolicy } = require("../agent-retry-policy.js");
    const client = createLlmClient({
      baseUrl: gateway.baseUrl,
      getApiKey: () => FAKE_KEY,
      retryPolicy: createRetryPolicy({ maxAttempts: 3, baseDelayMs: 0 })
    });
    const result = await client.streamChatCompletion({ model: "m", messages: [], timeoutMs: 2000 });
    assert.equal(result.ok, true, `传输中断应重试后成功，实际 ${result.error || ""}`);
    assert.equal(result.content, "after-reset");
    assert.equal(attempts, 2);
  } finally {
    await gateway.close();
  }
});

// 独立评审指出：`armIdleTimer` 的 `startedAt` 在不重试的函数体内初始化，
// 每次重试尝试都会重新计时，于是 STREAM_TOTAL_TIMEOUT_MS 只约束"单次尝试"，
// 逻辑上的一次请求最坏是 maxAttempts × 15min。总上限必须跨重试共享同一个截止时间：
// 这里用「已过截止时间」的 deadlineAt 来观察 —— 共享生效时第二次尝试的剩余总预算为负，
// 空闲定时器立刻触发，整个调用会很快收口而不是每次尝试都重新等满 timeoutMs。
test("streamChatCompletion 的总时长上限必须跨重试共享，而不是每次尝试重新计时", async () => {
  const { createRetryPolicy } = require("../agent-retry-policy.js");
  let requests = 0;
  const gateway = await startFakeGateway((req, res) => {
    requests += 1;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // 永不发送任何字节：只能靠空闲/总上限收口。
  });
  const client = createLlmClient({
    baseUrl: gateway.baseUrl,
    getApiKey: () => FAKE_KEY,
    retryPolicy: createRetryPolicy({ maxAttempts: 3, baseDelayMs: 0 })
  });
  const startedAt = Date.now();
  const result = await client.streamChatCompletion({
    model: "m",
    messages: [{ role: "user", content: "hi" }],
    timeoutMs: 60000,
    // 截止时间已过：共享生效时每次尝试的剩余总预算都 <= 0，立即超时收口。
    deadlineAt: Date.now() - 1
  });
  const elapsed = Date.now() - startedAt;
  gateway.close();
  assert.strictEqual(result.ok, false);
  assert.ok(elapsed < 5000, `总上限跨重试共享时应立即收口，实际耗时 ${elapsed}ms（说明每次尝试各自重新计时）`);
  assert.ok(requests >= 1, "至少应发出一次请求");
});

// 调查发现：usage 解析是硬编码三字段白名单，网关若返回缓存命中指标
// （OpenAI 兼容层惯例 prompt_tokens_details.cached_tokens，或 Anthropic 直通的
// cache_read_input_tokens / cache_creation_input_tokens）会被无声丢弃。
// 后果是"网关是否支持 prompt caching"这个问题在本地永远观测不到——
// 不是网关没返回，而是解析层遮蔽了。必须透出，否则无法判断该不该接缓存。
test("streamChatCompletion 必须透出网关返回的缓存命中指标，不能静默丢弃", async () => {
  const gateway = await startFakeGateway((req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
    send({ choices: [{ message: { content: "ok" } }] });
    // 同时给出两种形态：兼容层惯例与 Anthropic 直通字段。
    send({
      usage: {
        prompt_tokens: "100",
        completion_tokens: "10",
        total_tokens: "110",
        prompt_tokens_details: { cached_tokens: "80" },
        cache_read_input_tokens: "80",
        cache_creation_input_tokens: "20"
      },
      choices: []
    });
    res.end();
  });
  const client = createLlmClient({ baseUrl: gateway.baseUrl, getApiKey: () => FAKE_KEY });
  const result = await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "hi" }] });
  gateway.close();
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.usage.promptTokens, 100);
  assert.strictEqual(result.usage.cachedPromptTokens, 80, "必须透出缓存命中 token 数");
  assert.strictEqual(result.usage.cacheWriteTokens, 20, "必须透出缓存写入 token 数");
});

// 网关不返回缓存字段时不得凭空造字段：否则无法区分"网关不支持"和"支持但本轮未命中"。
test("streamChatCompletion 在网关未返回缓存指标时不得编造缓存字段", async () => {
  const gateway = await startFakeGateway((req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ message: { content: "ok" } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ usage: { prompt_tokens: "5", completion_tokens: "1", total_tokens: "6" }, choices: [] })}\n\n`);
    res.end();
  });
  const client = createLlmClient({ baseUrl: gateway.baseUrl, getApiKey: () => FAKE_KEY });
  const result = await client.streamChatCompletion({ model: "m", messages: [{ role: "user", content: "hi" }] });
  gateway.close();
  assert.strictEqual(result.ok, true);
  assert.strictEqual("cachedPromptTokens" in result.usage, false, "无缓存指标时不得补零字段，否则与「未命中」混淆");
});
