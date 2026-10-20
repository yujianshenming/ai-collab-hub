// P1/F2：聊天运行器契约测试（假客户端，无网络）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const http = require("node:http");

const { createAgentStore } = require("../agent-store.js");
const { createLlmClient } = require("../llm-client.js");
const { createAgentRuntime, buildSystemPrompt, toRequestMessages, MAX_TOOL_STEPS } = require("../agent-runtime.js");

function makeRuntime(clientImpl, deps = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-runtime-test-"));
  const store = createAgentStore({ baseDir: dir });
  const events = [];
  const runtime = createAgentRuntime({
    client: { streamChatCompletion: clientImpl },
    store,
    sendEvent: (payload) => events.push(payload),
    getBudget: () => 131072,
    ...deps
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

// ===================== F2：工具循环用例 =====================

function toolCall(id, name, args) {
  return {
    id,
    type: "function",
    function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) }
  };
}

test("工具循环：单轮工具调用后继续到最终回答（事件序列与落库）", async () => {
  const requests = [];
  const executed = [];
  let round = 0;
  const { runtime, store, events } = makeRuntime(async (params) => {
    requests.push({ messages: params.messages, tools: params.tools });
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "read_file", { path: "a.txt" })], finishReason: "tool_calls" };
    }
    return { ok: true, content: "done", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
      needsApproval: () => false,
      execute: async ({ name, args }) => {
        executed.push({ name, args });
        return { ok: true, output: "hello" };
      }
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "帮我读文件", model: "m" });
  await waitForEvent(events, "run-finished");

  const types = events.map((e) => e.type);
  const order = (type) => types.indexOf(type);
  assert.ok(order("run-started") >= 0);
  assert.ok(order("tool-call-requested") > order("run-started"));
  assert.ok(order("tool-result") > order("tool-call-requested"));
  assert.ok(order("run-finished") > order("tool-result"));

  const requested = events.find((e) => e.type === "tool-call-requested");
  assert.equal(requested.toolName, "read_file");
  assert.ok(requested.argsPreview.includes("a.txt"));
  assert.deepEqual(requested.args, { path: "a.txt" });
  const toolResult = events.find((e) => e.type === "tool-result");
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.output, "hello");
  assert.equal(toolResult.error, "");
  assert.equal(toolResult.truncated, false);
  // context-usage：工具轮后一次 + 最终回答后一次
  assert.equal(events.filter((e) => e.type === "context-usage").length, 2);

  assert.equal(requests.length, 2);
  assert.ok(Array.isArray(requests[0].tools) && requests[0].tools.length === 1);
  const secondRequest = requests[1].messages;
  assert.ok(secondRequest.some((m) => m.role === "tool" && m.tool_call_id === "call_1" && m.content.includes("hello")));
  const assistantWithCalls = secondRequest.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
  assert.ok(assistantWithCalls);
  assert.equal(assistantWithCalls.tool_calls[0].function.name, "read_file");

  assert.equal(executed.length, 1);
  assert.equal(executed[0].name, "read_file");
  assert.deepEqual(executed[0].args, { path: "a.txt" });

  const messages = store.readSession(started.sessionId).messages;
  assert.equal(messages.length, 4);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[1].role, "assistant");
  assert.equal(messages[1].toolCalls.length, 1);
  assert.equal(messages[1].toolCalls[0].id, "call_1");
  assert.equal(messages[1].toolCalls[0].function.name, "read_file");
  assert.equal(messages[2].role, "tool");
  assert.equal(messages[2].toolCallId, "call_1");
  assert.equal(messages[2].name, "read_file");
  assert.ok(String(messages[2].content).includes("hello"));
  assert.equal(messages[3].role, "assistant");
  assert.equal(messages[3].content, "done");
});

test("工具循环：审批拒绝 → tool 结果含拒绝文案，循环继续到最终回答", async () => {
  const executed = [];
  let approvalPayload = null;
  let round = 0;
  const { runtime, store, events } = makeRuntime(async () => {
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "write_file", { path: "x.txt", content: "hi" })] };
    }
    return { ok: true, content: "continued", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => true,
      getScope: () => "always",
      execute: async () => { executed.push(1); return { ok: true, output: "should-not-run" }; }
    },
    approval: {
      requestApproval: async (payload) => {
        approvalPayload = payload;
        return { allow: false };
      }
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "写文件", model: "m" });
  await waitForEvent(events, "run-finished");

  assert.equal(executed.length, 0);
  assert.equal(approvalPayload.toolName, "write_file");
  assert.equal(approvalPayload.scope, "always");
  assert.equal(approvalPayload.sessionId, started.sessionId);

  const messages = store.readSession(started.sessionId).messages;
  const toolMessage = messages.find((m) => m.role === "tool");
  assert.ok(toolMessage);
  assert.ok(String(toolMessage.content).includes("用户拒绝了该操作"));
  assert.equal(messages[messages.length - 1].role, "assistant");
  assert.equal(messages[messages.length - 1].content, "continued");

  const toolResult = events.find((e) => e.type === "tool-result");
  assert.equal(toolResult.ok, false);
  assert.ok(toolResult.error.includes("用户拒绝了该操作"));
});

test("工具循环：参数不是合法 JSON → tool 结果报错且不执行工具", async () => {
  const executed = [];
  const requests = [];
  let round = 0;
  const { runtime, store, events } = makeRuntime(async (params) => {
    requests.push(params.messages);
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "read_file", "{bad")] };
    }
    return { ok: true, content: "recovered", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => false,
      execute: async () => { executed.push(1); return { ok: true, output: "nope" }; }
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "坏参数", model: "m" });
  await waitForEvent(events, "run-finished");

  assert.equal(executed.length, 0);
  const messages = store.readSession(started.sessionId).messages;
  const toolMessage = messages.find((m) => m.role === "tool");
  assert.ok(toolMessage);
  assert.ok(String(toolMessage.content).includes("不是合法 JSON"));
  assert.equal(messages[messages.length - 1].content, "recovered");

  // 不把截断的 arguments 和对应 tool 错误再次发给网关，避免网关因非法
  // tool_calls 拒绝下一轮请求；同时发送明确恢复反馈，模型不会停在工具错误处。
  const secondRequest = requests[1];
  assert.ok(secondRequest);
  assert.ok(!secondRequest.some((message) => Array.isArray(message.tool_calls)));
  assert.ok(!secondRequest.some((message) => message.role === "tool"));
  assert.ok(secondRequest.some((message) => String(message.content).includes("参数不是合法 JSON")));
});

test("工具循环：截断 write_file 参数不会静默停止，下一轮带恢复通知并完成", async () => {
  const requests = [];
  let round = 0;
  const { runtime, store, events } = makeRuntime(async (params) => {
    requests.push(params.messages);
    round += 1;
    if (round === 1) {
      return {
        ok: true,
        content: "我先创建入门页。",
        toolCalls: [toolCall("call_bad", "write_file", '{"path": "start-here.html"')]
      };
    }
    return { ok: true, content: "参数无效，未写入文件；我会继续协助你。", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => false,
      execute: async () => ({ ok: true, output: "不应执行" })
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "生成入门页", model: "m" });
  const finished = await waitForEvent(events, "run-finished");

  assert.equal(finished.message.content, "参数无效，未写入文件；我会继续协助你。");
  assert.equal(round, 2);
  assert.equal(runtime.isRunning(), false);
  assert.equal(store.readSession(started.sessionId).messages.at(-1).role, "assistant");

  const secondRequest = requests[1];
  assert.ok(secondRequest);
  assert.ok(!secondRequest.some((message) => Array.isArray(message.tool_calls)));
  assert.ok(!secondRequest.some((message) => message.role === "tool"));
  assert.ok(secondRequest.some((message) => String(message.content).includes("参数不是合法 JSON")));
});

test("工具循环：截断 write_file 参数可恢复为合法参数并完成审批执行", async () => {
  const requests = [];
  const executed = [];
  let round = 0;
  const { runtime, store, events } = makeRuntime(async (params) => {
    requests.push(params.messages);
    round += 1;
    if (round === 1) {
      return { ok: true, content: "我先创建入门页。", toolCalls: [toolCall("call_bad", "write_file", '{"path": "start-here.html"')] };
    }
    if (round === 2) {
      return { ok: true, content: "我重新生成了完整参数。", toolCalls: [toolCall("call_good", "write_file", { path: "start-here.html", content: "hello" })] };
    }
    return { ok: true, content: "页面已创建。", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => true,
      getScope: () => "always",
      execute: async ({ name, args }) => {
        executed.push({ name, args });
        return { ok: true, output: "created" };
      }
    },
    approval: { requestApproval: async () => ({ allow: true }) }
  });

  const started = await runtime.startChat({ sessionId: "", text: "生成入门页", model: "m" });
  const finished = await waitForEvent(events, "run-finished");

  assert.equal(finished.message.content, "页面已创建。");
  assert.equal(round, 3);
  assert.deepEqual(executed, [{ name: "write_file", args: { path: "start-here.html", content: "hello" } }]);
  assert.ok(requests[1].some((message) => String(message.content).includes("参数不是合法 JSON")));
  assert.ok(!requests[1].some((message) => Array.isArray(message.tool_calls)));
  assert.ok(requests[2].some((message) => Array.isArray(message.tool_calls)));
  assert.equal(store.readSession(started.sessionId).messages.at(-1).content, "页面已创建。");
  assert.equal(runtime.isRunning(), false);
});

test("真实 SSE 链路：截断 write_file 参数后仍继续请求并完成", async () => {
  const requestBodies = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      requestBodies.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "text/event-stream;charset=UTF-8" });
      const send = (payload) => res.write(`data:${JSON.stringify(payload)}\n\n`);
      if (requestBodies.length === 1) {
        send({ choices: [{ index: 0, delta: {
          tool_calls: [{ index: 0, id: "call_bad", type: "function", function: {
            name: "write_file", arguments: '{"path": "start-here.html"'
          } }]
        } }] });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        send({ choices: [{ index: 0, delta: { content: "错误已处理，继续完成。" }, finish_reason: "stop" }] });
      }
      send({ usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] });
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-runtime-sse-test-"));
    const store = createAgentStore({ baseDir: dir });
    const events = [];
    const runtime = createAgentRuntime({
      client: createLlmClient({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        getApiKey: () => "synthetic-test-key"
      }),
      store,
      sendEvent: (payload) => events.push(payload),
      tooling: {
        getDefinitions: () => [],
        needsApproval: () => false,
        execute: async () => ({ ok: true, output: "不应执行" })
      }
    });

    const started = await runtime.startChat({ sessionId: "", text: "生成入门页", model: "m" });
    const finished = await waitForEvent(events, "run-finished");

    assert.equal(finished.message.content, "错误已处理，继续完成。");
    assert.equal(requestBodies.length, 2);
    assert.ok(requestBodies[1].messages.some((message) => String(message.content).includes("参数不是合法 JSON")));
    assert.ok(!requestBodies[1].messages.some((message) => Array.isArray(message.tool_calls)));
    assert.ok(!requestBodies[1].messages.some((message) => message.role === "tool"));
    assert.equal(store.readSession(started.sessionId).messages.at(-1).content, "错误已处理，继续完成。");
    assert.equal(runtime.isRunning(), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("工具循环：恒返回 toolCalls → 25 步后 run-error（落库不追加）", async () => {
  let round = 0;
  const { runtime, store, events } = makeRuntime(async () => {
    round += 1;
    return { ok: true, content: "", toolCalls: [toolCall(`call_${round}`, "read_file", { path: `f${round}.txt` })] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => false,
      execute: async () => ({ ok: true, output: "ok" })
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "无限循环", model: "m" });
  const failed = await waitForEvent(events, "run-error");
  assert.ok(failed.error.includes("达到步数上限"));
  assert.equal(round, MAX_TOOL_STEPS);
  assert.ok(!events.some((e) => e.type === "run-finished"));

  const messages = store.readSession(started.sessionId).messages;
  assert.equal(messages.length, 1 + MAX_TOOL_STEPS * 2);
  assert.equal(messages.filter((m) => m.role === "assistant").length, MAX_TOOL_STEPS);
  assert.equal(messages.filter((m) => m.role === "tool").length, MAX_TOOL_STEPS);
});

test("工具循环：审批等待中取消 → run-cancelled 且不落库 tool 消息", async () => {
  let resolveApproval = null;
  let round = 0;
  const { runtime, store, events } = makeRuntime(async () => {
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "execute_command", { command: "npm test" })] };
    }
    return { ok: true, content: "never", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => true,
      getScope: () => "always",
      execute: async () => ({ ok: true, output: "should-not-run" })
    },
    approval: {
      requestApproval: () => new Promise((resolve) => { resolveApproval = resolve; })
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "取消测试", model: "m" });
  await waitForEvent(events, "tool-call-requested");
  for (let i = 0; i < 100 && typeof resolveApproval !== "function"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(typeof resolveApproval, "function");

  runtime.cancel(started.runId);
  resolveApproval({ allow: false, cancelled: true });
  await waitForEvent(events, "run-cancelled");

  const messages = store.readSession(started.sessionId).messages;
  assert.equal(messages.length, 2);
  assert.equal(messages.filter((m) => m.role === "tool").length, 0);
  assert.ok(!events.some((e) => e.type === "run-error"));
  assert.equal(runtime.isRunning(), false);
});

test("工具循环：审批 editedArgs 覆盖原参数后再执行", async () => {
  const executed = [];
  let round = 0;
  const { runtime, events } = makeRuntime(async () => {
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "write_file", { path: "x.txt", content: "original" })] };
    }
    return { ok: true, content: "done", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => true,
      getScope: () => "same_dir_this_session",
      execute: async ({ name, args }) => {
        executed.push({ name, args });
        return { ok: true, output: "written" };
      }
    },
    approval: { requestApproval: async () => ({ allow: true, editedArgs: { content: "edited" } }) }
  });

  await runtime.startChat({ sessionId: "", text: "写", model: "m" });
  await waitForEvent(events, "run-finished");

  assert.equal(executed.length, 1);
  assert.equal(executed[0].name, "write_file");
  assert.equal(executed[0].args.content, "edited");
  assert.equal(executed[0].args.path, "x.txt");
});

test("系统提示组装：skills/memories/projectSummary 合并进首轮请求", async () => {
  const requests = [];
  let skillsSessionArg = null;
  const { runtime, events } = makeRuntime(async ({ messages }) => {
    requests.push(messages);
    return { ok: true, content: "ok", toolCalls: [] };
  }, {
    skills: {
      loadForSession: async (session) => {
        skillsSessionArg = session;
        return [{ name: "s1", description: "d", content: "SKILL-BODY" }];
      }
    },
    memories: { loadForSession: async () => [{ name: "m1", content: "MEMO-BODY" }] },
    getProjectSummary: () => "PROJ-SUM"
  });

  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");

  assert.equal(requests.length, 1);
  const system = requests[0][0];
  assert.equal(system.role, "system");
  assert.ok(system.content.includes("SKILL-BODY"));
  assert.ok(system.content.includes("MEMO-BODY"));
  assert.ok(system.content.includes("PROJ-SUM"));
  assert.ok(system.content.includes("【已启用的 Skills】"));
  assert.ok(system.content.includes("【跨会话记忆】"));
  assert.ok(system.content.includes("## s1 - d"));
  assert.equal(skillsSessionArg?.id, started.sessionId);
});

test("向后兼容：未注入 tooling 时请求不带 tools，事件不含 tool-*", async () => {
  const requests = [];
  const { runtime, events } = makeRuntime(async (params) => {
    requests.push(params);
    return { ok: true, content: "plain", toolCalls: [] };
  });
  await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools, undefined);
  assert.ok(!events.some((e) => e.type.startsWith("tool-")));
});

test("context-usage：getWindowSize 提供时预算优先于 getBudget", async () => {
  let windowSessionArg = null;
  const { runtime, events } = makeRuntime(async () => ({ ok: true, content: "ok", toolCalls: [] }), {
    getWindowSize: (session) => {
      windowSessionArg = session;
      return 256000;
    }
  });
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");
  const usage = events.find((e) => e.type === "context-usage");
  assert.equal(usage.budget, 256000);
  assert.equal(windowSessionArg?.id, started.sessionId);
});

test("context-usage：无 contextConfig 的会话预算=256000 单源默认（主进程注入口径，不回落 getBudget=131072）", async () => {
  const { runtime, store, events } = makeRuntime(async () => ({ ok: true, content: "ok", toolCalls: [] }), {
    // 与 main.js agentRuntime() 的实际注入一致：contextConfig 缺失时单源默认 256000，
    // 而不是返回 0 使 runtime 回落 getBudget（makeRuntime 默认 131072），造成同一 run 内三源口径分裂。
    getWindowSize: (session) => Number(session?.contextConfig?.windowSize) || 256000
  });
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");
  const usage = events.find((e) => e.type === "context-usage");
  assert.equal(usage.budget, 256000); // 而非 getBudget 的 131072
  // 前提复核：新会话确实无 contextConfig（127k/128k 口径只会来自 getWindowSize 默认）
  assert.equal(store.readSession(started.sessionId).contextConfig, undefined);
});

test("toRequestMessages：映射 tool/assistant(toolCalls) 并剔除无 toolCallId 的 tool 消息", () => {
  const mapped = toRequestMessages([
    { role: "user", content: "hi" },
    { role: "assistant", content: "", toolCalls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", toolCallId: "call_1", name: "read_file", content: "{}" },
    { role: "tool", name: "x", content: "{}" },
    { role: "assistant", content: "done" }
  ]);
  assert.equal(mapped.length, 4);
  assert.deepEqual(mapped[0], { role: "user", content: "hi" });
  assert.deepEqual(mapped[1], {
    role: "assistant",
    content: "",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }]
  });
  assert.deepEqual(mapped[2], { role: "tool", tool_call_id: "call_1", content: "{}" });
  assert.deepEqual(mapped[3], { role: "assistant", content: "done" });
});

// ===================== F2 评审修复：发送层配对净化 / 取消信号透传 / 上下文估算 =====================

test("toRequestMessages 净化：悬空 assistant（空 content + 无 tool 回复）整条丢弃", () => {
  const mapped = toRequestMessages([
    { role: "user", content: "hi" },
    { role: "assistant", content: "", toolCalls: [toolCall("call_1", "read_file", { path: "a.txt" })] }
  ]);
  assert.equal(mapped.length, 1);
  assert.deepEqual(mapped[0], { role: "user", content: "hi" });
});

test("toRequestMessages 净化：悬空 assistant 有正文 → 保留文本、去掉 tool_calls", () => {
  const mapped = toRequestMessages([
    { role: "assistant", content: "先说一半", toolCalls: [toolCall("call_1", "read_file", { path: "a.txt" })] }
  ]);
  assert.equal(mapped.length, 1);
  assert.deepEqual(mapped[0], { role: "assistant", content: "先说一半" });
  assert.equal(mapped[0].tool_calls, undefined);
});

test("toRequestMessages 净化：孤儿 tool 丢弃、部分配对仅保留已配对调用、成对消息原样保留", () => {
  const mapped = toRequestMessages([
    { role: "user", content: "hi" },
    { role: "tool", toolCallId: "call_orphan", name: "x", content: "{}" },
    {
      role: "assistant",
      content: "",
      toolCalls: [toolCall("call_a", "read_file", {}), toolCall("call_b", "read_file", {})]
    },
    { role: "tool", toolCallId: "call_b", name: "read_file", content: "B" },
    { role: "assistant", content: "", toolCalls: [toolCall("call_c", "read_file", {})] },
    { role: "tool", toolCallId: "call_c", name: "read_file", content: "C" }
  ]);
  assert.equal(mapped.length, 5);
  assert.deepEqual(mapped[0], { role: "user", content: "hi" });
  // 第二个 assistant：call_a 无 tool 回复被剔除，call_b 保留
  assert.equal(mapped[1].role, "assistant");
  assert.deepEqual(mapped[1].tool_calls.map((c) => c.id), ["call_b"]);
  assert.deepEqual(mapped[2], { role: "tool", tool_call_id: "call_b", content: "B" });
  // 成对消息原样保留
  assert.deepEqual(mapped[3].tool_calls.map((c) => c.id), ["call_c"]);
  assert.deepEqual(mapped[4], { role: "tool", tool_call_id: "call_c", content: "C" });
  // 孤儿 tool（call_orphan，无对应 assistant）被丢弃
  assert.ok(!mapped.some((m) => m.role === "tool" && m.tool_call_id === "call_orphan"));
});

test("取消后继续同会话：下一轮请求不含悬空 tool_calls（端到端净化）", async () => {
  const requests = [];
  let resolveApproval = null;
  let round = 0;
  const { runtime, store, events } = makeRuntime(async (params) => {
    requests.push(params.messages);
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "execute_command", { command: "npm test" })] };
    }
    return { ok: true, content: "继续后的回答", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => true,
      getScope: () => "always",
      execute: async () => ({ ok: true, output: "should-not-run" })
    },
    approval: {
      requestApproval: () => new Promise((resolve) => { resolveApproval = resolve; })
    }
  });

  // run 1：审批挂起时取消 → 历史留下无 tool 回复的 assistant(toolCalls)
  const started = await runtime.startChat({ sessionId: "", text: "第一轮", model: "m" });
  await waitForEvent(events, "tool-call-requested");
  for (let i = 0; i < 100 && typeof resolveApproval !== "function"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(typeof resolveApproval, "function");
  runtime.cancel(started.runId);
  resolveApproval({ allow: false, cancelled: true });
  await waitForEvent(events, "run-cancelled");
  assert.equal(runtime.isRunning(), false);

  const historyAfterCancel = store.readSession(started.sessionId).messages;
  assert.equal(historyAfterCancel.filter((m) => m.role === "assistant" && Array.isArray(m.toolCalls)).length, 1);
  assert.equal(historyAfterCancel.filter((m) => m.role === "tool").length, 0);

  // run 2：同会话继续，捕获 fake client 实际收到的请求消息
  const resumed = await runtime.startChat({ sessionId: started.sessionId, text: "第二轮", model: "m" });
  assert.equal(resumed.ok, true);
  await waitForEvent(events, "run-finished");
  assert.equal(round, 2);
  assert.equal(requests.length, 2);

  const secondRequest = requests[1];
  // 悬空 tool_calls 已在发送层净化：无 tool_calls、无孤儿 tool、空 assistant 整条不发送
  assert.ok(!secondRequest.some((m) => Array.isArray(m.tool_calls) && m.tool_calls.length > 0));
  assert.ok(!secondRequest.some((m) => m.role === "tool"));
  assert.deepEqual(secondRequest.map((m) => m.role), ["system", "user", "user"]);
  assert.equal(secondRequest[1].content, "第一轮");
  assert.equal(secondRequest[2].content, "第二轮");

  // 落库历史不被发送层净化改动（悬空 assistant 仍在，供 UI 显示）
  const finalHistory = store.readSession(started.sessionId).messages;
  assert.equal(finalHistory.filter((m) => m.role === "assistant" && Array.isArray(m.toolCalls)).length, 1);
});

test("工具执行透传取消信号：execute 收到同一 AbortSignal，cancel 后 aborted", async () => {
  let clientSignal = null;
  let toolSignal = null;
  let releaseTool = null;
  let round = 0;
  const { runtime, events } = makeRuntime(async ({ signal }) => {
    clientSignal = signal;
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "slow_tool", {})] };
    }
    return { ok: true, content: "done", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => false,
      execute: async ({ signal }) => {
        toolSignal = signal;
        await new Promise((resolve) => {
          releaseTool = resolve;
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", resolve, { once: true });
        });
        return { ok: true, output: "released" };
      }
    }
  });

  const started = await runtime.startChat({ sessionId: "", text: "慢工具", model: "m" });
  await waitForEvent(events, "tool-call-requested");
  for (let i = 0; i < 100 && typeof releaseTool !== "function"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(typeof releaseTool, "function");
  assert.ok(toolSignal instanceof AbortSignal);
  assert.equal(toolSignal, clientSignal); // 与 llm 请求用的是同一 controller 的 signal
  assert.equal(toolSignal.aborted, false);

  runtime.cancel(started.runId);
  assert.equal(toolSignal.aborted, true);
  await waitForEvent(events, "run-cancelled");
  assert.equal(runtime.isRunning(), false);
});

test("context-usage：估算计入真实系统提示（60KB skill 注入后明显变大）", async () => {
  const baseline = makeRuntime(async () => ({ ok: true, content: "ok", toolCalls: [] }));
  await baseline.runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(baseline.events, "run-finished");
  const baseTokens = baseline.events.find((e) => e.type === "context-usage").estimatedTokens;

  const bigSkill = "S".repeat(60000); // 约 60KB ASCII → 按 1/3.5 估算 > 17000 tokens
  const heavy = makeRuntime(async () => ({ ok: true, content: "ok", toolCalls: [] }), {
    skills: { loadForSession: async () => [{ name: "big", description: "d", content: bigSkill }] }
  });
  await heavy.runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(heavy.events, "run-finished");
  const heavyTokens = heavy.events.find((e) => e.type === "context-usage").estimatedTokens;

  assert.ok(heavyTokens > 10000, `注入 60KB skill 后估算 ${heavyTokens}，应大于 10000`);
  assert.ok(heavyTokens > baseTokens + 10000, `注入后 ${heavyTokens} 应明显大于基线 ${baseTokens}`);
});

test("context-usage：估算计入 assistant toolCalls 的 arguments 文本量", async () => {
  let round = 0;
  const bigArgs = { blob: "T".repeat(30000) }; // 约 3 万字符 ≈ 8572 tokens
  const { runtime, events } = makeRuntime(async () => {
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "read_file", bigArgs)] };
    }
    return { ok: true, content: "ok", toolCalls: [] };
  }, {
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => false,
      execute: async () => ({ ok: true, output: "tiny" })
    }
  });

  await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");

  const usages = events.filter((e) => e.type === "context-usage");
  assert.equal(usages.length, 2);
  // assistant.content 为空时若不计 toolCalls.arguments，估算只有几十 tokens
  assert.ok(usages[0].estimatedTokens > 8000, `工具轮估算 ${usages[0].estimatedTokens} 应大于 8000`);
  assert.ok(usages[1].estimatedTokens > 8000, `最终估算 ${usages[1].estimatedTokens} 应大于 8000`);
});

// ===================== F7：上下文/压缩接线（真压缩 + autoCompact 开关 + 失败降级） =====================

// 预置重历史会话：30 条 3000 CJK 字符消息 ≈ 90120 tokens ≥ 128000*0.7=89600 压缩阈值
function seedHeavySession(store) {
  const session = store.createSession({ model: "m" });
  const filler = "字".repeat(3000);
  for (let i = 0; i < 30; i++) {
    session.messages.push({
      id: `seed-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `${filler}${i}`,
      createdAt: new Date().toISOString()
    });
  }
  session.contextConfig = { windowSize: 128000 };
  return store.saveSession(session);
}

test("F7 压缩接线：超阈值 → 真压缩写回 + context-compressed 补 runId + 后续轮次用压缩后历史", async () => {
  const requests = [];
  const compressCalls = [];
  let round = 0;
  const { runtime, store, events } = makeRuntime(async (params) => {
    requests.push(params.messages);
    round += 1;
    if (round === 1) {
      return { ok: true, content: "", toolCalls: [toolCall("call_1", "read_file", { path: "a.txt" })] };
    }
    return { ok: true, content: "done", toolCalls: [] };
  }, {
    getWindowSize: (session) => Number(session?.contextConfig?.windowSize) || 0,
    tooling: {
      getDefinitions: () => [],
      needsApproval: () => false,
      execute: async () => ({ ok: true, output: "tiny" })
    },
    compressor: {
      compress: async (messages, options) => {
        compressCalls.push({ messages, options });
        return {
          messages: [
            { role: "system", content: "【历史对话总结】\nFAKE-SUMMARY-MARKER" },
            { role: "user", content: "hi" }
          ],
          compressed: true,
          stats: { beforeTokens: 90000, afterTokens: 120, preservedRounds: 1, compressedRounds: 15 }
        };
      }
    }
  });

  const seeded = seedHeavySession(store);
  const started = await runtime.startChat({ sessionId: seeded.id, text: "hi", model: "m" });
  assert.equal(started.ok, true);
  await waitForEvent(events, "run-finished");

  // 压缩在工具轮之后、第二轮请求之前发生一次；窗口/模型/信号按契约传入
  assert.equal(compressCalls.length, 1);
  assert.equal(compressCalls[0].options.windowSize, 128000);
  assert.equal(compressCalls[0].options.model, "m");
  assert.equal(compressCalls[0].options.force, false);
  assert.ok(compressCalls[0].options.signal instanceof AbortSignal);
  assert.ok(compressCalls[0].messages.length > 30);

  // 后续（第二轮）请求基于压缩后历史重建：system 摘要消息被 toRequestMessages 原样透传
  assert.equal(requests.length, 2);
  const secondRequest = requests[1];
  assert.equal(secondRequest.length, 3);
  assert.equal(secondRequest[0].role, "system");
  assert.equal(secondRequest[1].role, "system");
  assert.ok(secondRequest[1].content.includes("FAKE-SUMMARY-MARKER"));
  assert.equal(secondRequest[2].role, "user");
  assert.ok(!secondRequest.some((m) => typeof m.content === "string" && m.content.includes("字字字")));

  // context-compressed：补 runId，stats 字段透出
  const compressedEvent = events.find((e) => e.type === "context-compressed");
  assert.ok(compressedEvent);
  assert.equal(compressedEvent.runId, started.runId);
  assert.equal(compressedEvent.sessionId, seeded.id);
  assert.equal(compressedEvent.beforeTokens, 90000);
  assert.equal(compressedEvent.afterTokens, 120);
  assert.equal(compressedEvent.compressedRounds, 15);
  // 压缩后重新估算：最后一次 context-usage 明显变小
  const usages = events.filter((e) => e.type === "context-usage");
  assert.ok(usages[usages.length - 1].estimatedTokens < 1000, `压缩后估算 ${usages[usages.length - 1].estimatedTokens} 应小于 1000`);
  assert.ok(!events.some((e) => e.type === "context-warning"));

  // 落库：首条为摘要 system 消息，run 收尾不再重复压缩
  const messages = store.readSession(seeded.id).messages;
  assert.equal(messages[0].role, "system");
  assert.ok(messages[0].content.includes("FAKE-SUMMARY-MARKER"));
  assert.equal(messages[messages.length - 1].content, "done");
  assert.equal(compressCalls.length, 1);
});

test("F7 压缩开关：getAutoCompact()=false → 不调 compressor，仅补 runId 的 context-warning，历史不变", async () => {
  let compressCalls = 0;
  const { runtime, store, events } = makeRuntime(async () => ({ ok: true, content: "ok", toolCalls: [] }), {
    getWindowSize: (session) => Number(session?.contextConfig?.windowSize) || 0,
    getAutoCompact: () => false,
    compressor: { compress: async () => { compressCalls += 1; return { messages: [], compressed: true, stats: {} }; } }
  });

  const seeded = seedHeavySession(store);
  const started = await runtime.startChat({ sessionId: seeded.id, text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");

  assert.equal(compressCalls, 0);
  assert.ok(!events.some((e) => e.type === "context-compressed"));
  const warning = events.find((e) => e.type === "context-warning");
  assert.ok(warning);
  assert.equal(warning.runId, started.runId);
  assert.equal(warning.sessionId, seeded.id);
  assert.ok(warning.current >= warning.threshold);
  assert.ok(warning.threshold > 0);
  assert.ok(warning.compressionAt > warning.threshold);
  // 历史保持原样（30 条种子 + 用户 + 助手回复）
  assert.equal(store.readSession(seeded.id).messages.length, 32);
});

test("F7 压缩失败降级：compressor 抛错 → context-compress-failed（含 runId/error），历史保留，运行正常收尾", async () => {
  const { runtime, store, events } = makeRuntime(async () => ({ ok: true, content: "ok", toolCalls: [] }), {
    getWindowSize: (session) => Number(session?.contextConfig?.windowSize) || 0,
    compressor: { compress: async () => { throw new Error("summarize boom"); } }
  });

  const seeded = seedHeavySession(store);
  const started = await runtime.startChat({ sessionId: seeded.id, text: "hi", model: "m" });
  await waitForEvent(events, "run-finished");

  const failed = events.find((e) => e.type === "context-compress-failed");
  assert.ok(failed);
  assert.equal(failed.runId, started.runId);
  assert.equal(failed.sessionId, seeded.id);
  assert.ok(failed.error.includes("summarize boom"));
  assert.ok(!events.some((e) => e.type === "run-error"));
  // 原历史保留（30 条种子 + 用户 + 助手回复），未被替换
  const messages = store.readSession(seeded.id).messages;
  assert.equal(messages.length, 32);
  assert.ok(String(messages[0].content).startsWith("字"));
  assert.equal(messages[messages.length - 1].content, "ok");
});

// D5 实测缺陷：runtime 调用 streamChatCompletion 时不传 timeoutMs，
// 于是沿用 60s 的 STREAM_IDLE_TIMEOUT_MS 默认值。工具密集的长上下文轮次里
// （实测 33649 tokens、6 次 read_file 之后），网关首字节经常慢于 60s，
// 整个 run 直接 run-error「请求超时」。runtime 必须显式给出更宽的首字节预算。
test("runtime 发起流式请求时必须显式传入更宽的超时预算", async () => {
  let seenTimeoutMs;
  const { runtime, events } = makeRuntime(async ({ timeoutMs }) => {
    seenTimeoutMs = timeoutMs;
    return { ok: true, content: "ok", toolCalls: [] };
  });
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  assert.equal(started.ok, true);
  await waitForEvent(events, "run-finished");
  assert.equal(typeof seenTimeoutMs, "number", "runtime 必须显式传入 timeoutMs，不能依赖 60s 默认空闲上限");
  assert.ok(seenTimeoutMs >= 120000, `首字节预算应不少于 120s，实际 ${seenTimeoutMs}`);
});

// 缓存可观测性：llm-client 已能透出网关返回的缓存命中指标，但 runtime 这里
// 又按三字段白名单重建了一次 usage，缓存字段在到 run-usage / recordUsage 之前被抹掉。
// 后果是"网关到底支不支持 prompt caching"在产品侧永远观测不到，
// 从而无法判断该不该接缓存、接了有没有生效。
test("runtime 必须把客户端透出的缓存命中指标带进 run-usage 与记账", async () => {
  const recorded = [];
  const { runtime, events } = makeRuntime(async ({ onEvent }) => {
    onEvent({ type: "usage", usage: { promptTokens: 100, completionTokens: 5, totalTokens: 105, cachedPromptTokens: 80, cacheWriteTokens: 20 } });
    return { ok: true, content: "ok", usage: { promptTokens: 100, completionTokens: 5, totalTokens: 105, cachedPromptTokens: 80, cacheWriteTokens: 20 } };
  }, { recordUsage: (payload) => recorded.push(payload) });
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  assert.equal(started.ok, true);
  await waitForEvent(events, "run-finished");
  const usageEvents = events.filter((e) => e.type === "run-usage");
  assert.ok(usageEvents.length >= 1, "必须发出 run-usage");
  for (const item of usageEvents) {
    assert.equal(item.usage.cachedPromptTokens, 80, "run-usage 必须保留缓存命中 token");
    assert.equal(item.usage.cacheWriteTokens, 20, "run-usage 必须保留缓存写入 token");
  }
  assert.ok(recorded.length >= 1, "必须调用 recordUsage");
  assert.equal(recorded[0].usage.cachedPromptTokens, 80, "记账侧也必须拿到缓存命中 token");
});

// 不得凭空补零：无缓存指标与"本轮未命中"必须可区分。
test("runtime 在客户端未给出缓存指标时不得编造缓存字段", async () => {
  const { runtime, events } = makeRuntime(async () => ({ ok: true, content: "ok", usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } }));
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "m" });
  assert.equal(started.ok, true);
  await waitForEvent(events, "run-finished");
  const usageEvent = events.find((e) => e.type === "run-usage");
  assert.ok(usageEvent, "必须发出 run-usage");
  assert.equal("cachedPromptTokens" in usageEvent.usage, false, "无缓存指标时不得补零字段");
  assert.equal("cacheWriteTokens" in usageEvent.usage, false, "无缓存指标时不得补零字段");
});

// 失败后无法续跑：D5 三次实测分别死在 33649 / 37 行 / 43255 token 的轮次上，
// 每次都已完成 30+ 次工具调用，但唯一的入口 startChat 必须带一条新的 user 文本，
// 于是只能从零重开，已完成的工作全部作废。run-error 之后必须能从落库历史续跑。
test("resumeChat 必须能在 run-error 之后从落库历史续跑，不要求新的用户输入", async () => {
  let calls = 0;
  const { runtime, store, events } = makeRuntime(async () => {
    calls += 1;
    if (calls === 1) return { ok: false, error: "请求超时", timedOut: true };
    return { ok: true, content: "续跑完成", usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 } };
  });
  const started = await runtime.startChat({ sessionId: "", text: "帮我做长任务", model: "m" });
  assert.equal(started.ok, true);
  await waitForEvent(events, "run-error");
  assert.equal(runtime.isRunning(), false, "失败后必须释放 activeRun，否则无法续跑");

  assert.equal(typeof runtime.resumeChat, "function", "runtime 必须暴露 resumeChat");
  const resumed = await runtime.resumeChat({ sessionId: started.sessionId });
  assert.equal(resumed.ok, true, `续跑应成功，实际 ${resumed.error || ""}`);
  const finished = await waitForEvent(events, "run-finished");
  assert.equal(finished.message.content, "续跑完成");

  // 续跑不得重复追加用户消息：历史应为 user + assistant，而非两条 user。
  const messages = store.readSession(started.sessionId).messages;
  assert.equal(messages.filter((m) => m.role === "user").length, 1, "续跑不得伪造新的用户消息");
  assert.equal(messages[messages.length - 1].content, "续跑完成");
});

// 续跑必须沿用会话既有模型：调用方没有新输入，也就没有模型参数可传。
test("resumeChat 必须沿用会话既有模型并拒绝空会话", async () => {
  const { runtime, store, events } = makeRuntime(async () => ({ ok: true, content: "ok" }));
  const started = await runtime.startChat({ sessionId: "", text: "hi", model: "claude-sonnet-4-6" });
  await waitForEvent(events, "run-finished");

  let seenModel = "";
  const resumeRuntime = createAgentRuntime({
    client: { streamChatCompletion: async ({ model }) => { seenModel = model; return { ok: true, content: "ok2" }; } },
    store,
    sendEvent: () => {},
    getBudget: () => 131072
  });
  const resumed = await resumeRuntime.resumeChat({ sessionId: started.sessionId });
  assert.equal(resumed.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(seenModel, "claude-sonnet-4-6", "续跑必须沿用会话落库的模型");

  const missing = await resumeRuntime.resumeChat({ sessionId: "not-a-real-session" });
  assert.equal(missing.ok, false, "会话不存在时必须明确失败");

  const empty = store.createSession({ model: "m" });
  const emptyResume = await resumeRuntime.resumeChat({ sessionId: empty.id });
  assert.equal(emptyResume.ok, false, "无历史可续跑时必须明确失败，不能发空请求");
});
