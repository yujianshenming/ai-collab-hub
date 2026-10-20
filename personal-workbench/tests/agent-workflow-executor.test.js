// P4-W3：工作流执行器契约测试（假工具/审批/AI，无网络；复用真实 W1 定义模块）
// 覆盖：校验速返/顺序与上下文/condition/iterate/审批/重试/跳过/超时/取消/暂停/事件序列/并发/进度。
const assert = require("node:assert/strict");
const test = require("node:test");

const { createWorkflowExecutor } = require("../agent-workflow-executor.js");

test("AI 步骤必须将 timeout/cancel 的 AbortSignal 传给模型", async () => {
  let signal;
  const executor = createWorkflowExecutor({ aiPrompt: async (payload) => { signal = payload.signal; return { ok: true, output: "结果" }; } });
  await executor.run({ name: "ai", steps: [{ id: "analyse", tool: "workflow_ai_prompt", args: { prompt: "分析" } }] }, {}, { runId: "signal-test" });
  assert.ok(signal instanceof AbortSignal);
});

function deferred() {
  let resolve = null;
  let reject = null;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function waitEvent(events, type, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const hit = events.find((event) => event.type === type);
      if (hit) {
        clearInterval(timer);
        resolve(hit);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`timeout waiting ${type}`));
      }
    }, 10);
  });
}

function eventTypes(events) {
  return events.map((event) => event.type);
}

// 假依赖组合：tooling/approval/aiPrompt 全部可注入；记录全部调用与事件
function makeHarness({ execute, needsApproval, getScope, approval, aiPrompt } = {}) {
  const events = [];
  const toolCalls = [];
  const approvals = [];
  const aiCalls = [];
  const tooling = {
    getDefinitions: () => [],
    needsApproval: needsApproval || (() => false),
    getScope: getScope || (() => null),
    execute: async ({ name, args, signal }) => {
      toolCalls.push({ name, args, signal });
      if (execute) return execute({ name, args, signal, call: toolCalls.length });
      return { ok: true, output: `${name} 输出` };
    }
  };
  const approvalImpl = {
    requestApproval: async (payload) => {
      approvals.push(payload);
      if (typeof approval === "function") return approval(payload, approvals.length);
      return approval ?? { allow: true };
    }
  };
  const aiPromptImpl = async (payload) => {
    aiCalls.push(payload);
    if (typeof aiPrompt === "function") return aiPrompt(payload, aiCalls.length);
    return { ok: true, output: "AI 输出" };
  };
  const executor = createWorkflowExecutor({
    tooling,
    approval: approvalImpl,
    aiPrompt: aiPromptImpl,
    emit: (event) => events.push(event)
  });
  return { executor, events, toolCalls, approvals, aiCalls };
}

function def(steps, extra = {}) {
  return { name: "测试工作流", steps, ...extra };
}

function step(partial) {
  return { id: "s", tool: "git_status", ...partial };
}

test("validate 失败速返：不合法定义 → failed + 空 steps + 零事件", async () => {
  const { executor, events } = makeHarness();
  const result = await executor.run({ name: "", steps: [] }, {}, { workflowId: "wf-1", runId: "run-1" });
  assert.deepEqual(result, { status: "failed", error: "工作流定义不合法", steps: [] });
  assert.equal(events.length, 0);
  assert.equal(executor.isRunning(), false);
  assert.equal(executor.getProgress(), null);

  // 模板引用了未声明的输入 → 同样定性为定义不合法
  const badRef = await executor.run(
    { name: "x", steps: [{ id: "a", tool: "git_status", args: { v: "{{inputs.nope}}" } }] },
    {},
    {}
  );
  assert.deepEqual(badRef, { status: "failed", error: "工作流定义不合法", steps: [] });
  assert.equal(events.length, 0);
});

test("顺序成功：模板上下文传递（{{steps.a.output}}）+ 输入默认值合并 + runResult 形状", async () => {
  const { executor, events, toolCalls } = makeHarness({
    execute: async ({ args }) => ({ ok: true, output: args.echo || "hello" })
  });
  const definition = def(
    [
      step({ id: "a", name: "第一步", args: { echo: "hello" } }),
      step({ id: "b", args: { echo: "{{steps.a.output}}-b", via: "{{inputs.env}}" } }),
      step({ id: "c", tool: "workflow_ai_prompt", args: { prompt: "总结 {{steps.b.output}}" } })
    ],
    { inputs: [{ name: "env", type: "string", default: "prod" }] }
  );
  const result = await executor.run(definition, {}, { workflowId: "wf-1", runId: "run-1" });

  assert.equal(result.status, "success");
  assert.equal(result.error, undefined);
  // step2 用 {{steps.a.output}} 拿到 step1 的输出；输入默认值生效
  assert.deepEqual(toolCalls.map((call) => call.args), [
    { echo: "hello" },
    { echo: "hello-b", via: "prod" }
  ]);
  assert.deepEqual(result.context, {
    inputs: { env: "prod" },
    stepOutputs: { a: "hello", b: "hello-b", c: "AI 输出" }
  });
  assert.deepEqual(result.steps.map((entry) => [entry.id, entry.name, entry.status]), [
    ["a", "第一步", "success"],
    ["b", "b", "success"],
    ["c", "c", "success"]
  ]);
  for (const entry of result.steps) {
    assert.deepEqual(Object.keys(entry).sort(), ["duration", "error", "id", "name", "output", "status"]);
    assert.ok(Number.isFinite(entry.duration) && entry.duration >= 0);
  }
  assert.ok(Number.isFinite(result.duration) && result.duration >= 0);
  const finished = events[events.length - 1];
  assert.equal(finished.type, "run-finished");
  assert.equal(finished.status, "success");
  assert.equal(finished.runId, "run-1");
  assert.equal(finished.workflowId, "wf-1");
});

test("condition：单表达式真值执行；false/0/空 跳过且不参与输出（后半步渲染为空串）", async () => {
  const cases = [
    { flag: "yes", status: "success", echo: "ran" },
    { flag: "false", status: "skipped", echo: "" },
    { flag: "0", status: "skipped", echo: "" },
    { flag: "", status: "skipped", echo: "" }
  ];
  for (const item of cases) {
    const { executor, events, toolCalls } = makeHarness({
      execute: async () => ({ ok: true, output: "ran" })
    });
    const definition = def(
      [
        step({ id: "t", args: {}, condition: "{{inputs.flag}}" }),
        step({ id: "d", args: { echo: "{{steps.t.output}}" } })
      ],
      { inputs: [{ name: "flag", type: "string", default: "yes" }] }
    );
    const result = await executor.run(definition, { flag: item.flag }, {});
    assert.equal(result.status, "success", JSON.stringify(item));
    assert.equal(result.steps[0].status, item.status, JSON.stringify(item));
    assert.equal(result.context.stepOutputs.t, item.status === "success" ? "ran" : "");
    assert.equal(result.steps[1].status, "success");
    // 后继步骤拿到的渲染值：跳过步骤的空串被原样代入
    assert.equal(toolCalls[toolCalls.length - 1].args.echo, item.echo);
    assert.equal(toolCalls.length, item.status === "success" ? 2 : 1);
    // 跳过步骤也过边界事件（UI 可渲染为灰色）
    const skippedFinish = events.find((event) => event.type === "step-finished" && event.stepId === "t");
    assert.equal(skippedFinish.status, item.status);
  }
});

test("condition：== / != / contains（两侧先渲染再按字符串比较）", async () => {
  const cases = [
    { condition: "{{inputs.a}} == {{inputs.b}}", a: "x", b: "x", exec: true },
    { condition: "{{inputs.a}} == {{inputs.b}}", a: "x", b: "y", exec: false },
    { condition: "{{inputs.a}} != {{inputs.b}}", a: "x", b: "y", exec: true },
    { condition: "{{inputs.a}} != {{inputs.b}}", a: "x", b: "x", exec: false },
    { condition: "{{inputs.a}} contains {{inputs.b}}", a: "hello world", b: "world", exec: true },
    { condition: "{{inputs.a}} contains {{inputs.b}}", a: "hello", b: "xyz", exec: false }
  ];
  for (const item of cases) {
    const { executor, toolCalls } = makeHarness({ execute: async () => ({ ok: true, output: "ran" }) });
    const definition = def([step({ id: "t", condition: item.condition })], {
      inputs: [{ name: "a", type: "string" }, { name: "b", type: "string" }]
    });
    const result = await executor.run(definition, { a: item.a, b: item.b }, {});
    assert.equal(result.steps[0].status, item.exec ? "success" : "skipped", JSON.stringify(item));
    assert.equal(toolCalls.length, item.exec ? 1 : 0);
  }
});

test("condition：运算符一侧渲染为空 → 表达式不合法 → 步骤失败", async () => {
  const { executor, toolCalls } = makeHarness();
  const definition = def(
    [step({ id: "t", condition: "{{inputs.a}} == ", args: { echo: "x" } })],
    { inputs: [{ name: "a", type: "string" }] }
  );
  const result = await executor.run(definition, { a: "x" }, {});
  assert.equal(result.status, "failed");
  assert.equal(result.steps[0].status, "failed");
  assert.match(result.steps[0].error, /condition 表达式不合法/);
  assert.equal(toolCalls.length, 0);
});

test("iterate：逐项执行 + item/item.index 上下文 + 聚合数组", async () => {
  const { executor, events, toolCalls } = makeHarness({
    execute: async ({ args }) => {
      if (args.list) return { ok: true, output: { items: ["x", "y", "z"] } };
      return { ok: true, output: `echo-${args.value}-${args.index}` };
    }
  });
  const definition = def([
    step({ id: "a", args: { list: true } }),
    step({ id: "b", iterate: "{{steps.a.output.items}}", args: { value: "{{item}}", index: "{{item.index}}" } })
  ]);
  const result = await executor.run(definition, {}, { workflowId: "wf", runId: "r" });

  assert.equal(result.status, "success");
  assert.deepEqual(result.steps[1].output, [
    { index: 0, ok: true, output: "echo-x-0" },
    { index: 1, ok: true, output: "echo-y-1" },
    { index: 2, ok: true, output: "echo-z-2" }
  ]);
  assert.deepEqual(result.context.stepOutputs.b, result.steps[1].output);
  const itemRequests = events.filter((event) => event.type === "tool-call-requested" && event.stepId === "b");
  assert.deepEqual(itemRequests.map((event) => event.itemIndex), [0, 1, 2]);
  assert.equal(toolCalls.length, 4); // a 1 次 + b 3 项
});

test("iterate：渲染结果非数组 → 步骤失败，不执行工具", async () => {
  const { executor, toolCalls } = makeHarness();
  const definition = def([step({ id: "t", iterate: "{{inputs.some}}", args: { v: "{{item}}" } })], {
    inputs: [{ name: "some", type: "string" }]
  });
  const result = await executor.run(definition, { some: "5" }, {});
  assert.equal(result.status, "failed");
  assert.match(result.steps[0].error, /iterate 必须是 JSON 数组/);
  assert.equal(toolCalls.length, 0);
});

test("iterate：任一项失败按 stop 终止，聚合数组保留失败项", async () => {
  const { executor, toolCalls } = makeHarness({
    execute: async ({ args }) => {
      if (args.list) return { ok: true, output: { items: ["a", "b", "c"] } };
      if (args.value === "b") return { ok: false, error: "boom" };
      return { ok: true, output: args.value };
    }
  });
  const definition = def([
    step({ id: "a", args: { list: true } }),
    step({ id: "b", iterate: "{{steps.a.output.items}}", args: { value: "{{item}}" } })
  ]);
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "failed");
  assert.equal(result.steps[1].status, "failed");
  assert.equal(result.steps[1].error, "boom");
  assert.deepEqual(result.steps[1].output, [
    { index: 0, ok: true, output: "a" },
    { index: 1, ok: false, error: "boom" }
  ]);
  assert.deepEqual(result.context.stepOutputs.b, result.steps[1].output);
  assert.equal(toolCalls.length, 3); // a 1 次 + 迭代到失败项为止 2 次
});

test("iterate：on_failure=skip 保留已得数组并继续后续步骤", async () => {
  const { executor, toolCalls } = makeHarness({
    execute: async ({ args }) => {
      if (args.list) return { ok: true, output: { items: ["x", "y", "z"] } };
      if (args.value === "y") return { ok: false, error: "项失败" };
      return { ok: true, output: args.value };
    }
  });
  const definition = def([
    step({ id: "a", args: { list: true } }),
    step({ id: "b", iterate: "{{steps.a.output.items}}", args: { value: "{{item}}" }, on_failure: "skip" }),
    step({ id: "c", args: { note: "继续" } })
  ]);
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "success");
  assert.equal(result.steps[1].status, "skipped");
  assert.equal(result.steps[1].error, "项失败");
  assert.deepEqual(result.steps[1].output, [
    { index: 0, ok: true, output: "x" },
    { index: 1, ok: false, error: "项失败" }
  ]);
  assert.deepEqual(result.context.stepOutputs.b, result.steps[1].output); // 保留已得数组
  assert.equal(result.steps[2].status, "success");
  assert.equal(toolCalls.length, 4); // a + 2 项（失败项后不再执行 "z"）+ c
});

test("iterate：on_failure=retry 重跑整个迭代直至成功", async () => {
  let failFirstPass = true;
  const { executor, toolCalls } = makeHarness({
    execute: async ({ args }) => {
      if (args.list) return { ok: true, output: { items: [1, 2] } };
      if (args.value === "2" && failFirstPass) {
        failFirstPass = false;
        return { ok: false, error: "首次失败" };
      }
      return { ok: true, output: args.value };
    }
  });
  const definition = def([
    step({ id: "a", args: { list: true } }),
    step({ id: "b", iterate: "{{steps.a.output.items}}", args: { value: "{{item}}" }, on_failure: "retry", retry: 1 })
  ]);
  const started = Date.now();
  const result = await executor.run(definition, {}, {});
  const elapsed = Date.now() - started;
  assert.equal(result.status, "success");
  assert.equal(result.steps[1].status, "success");
  assert.deepEqual(result.steps[1].output, [
    { index: 0, ok: true, output: "1" },
    { index: 1, ok: true, output: "2" }
  ]);
  // a 1 次 + 第一轮 2 项（第 2 项失败）+ 重试轮 2 项 = 5
  assert.equal(toolCalls.length, 5);
  assert.ok(elapsed >= 450, `期望退避等待，实际 ${elapsed}ms`);
});

test("审批：allow → 按审批管道执行（payload 形状 + summary ≤1KB 截断）", async () => {
  const bigContent = "x".repeat(2000);
  const { executor, events, toolCalls, approvals } = makeHarness({
    needsApproval: (name) => name === "write_file",
    getScope: () => "always",
    approval: () => ({ allow: true })
  });
  const definition = def([step({ id: "a", tool: "write_file", args: { path: "a.txt", content: bigContent } })]);
  const result = await executor.run(definition, {}, { workflowId: "wf-2", runId: "run-2" });

  assert.equal(result.status, "success");
  assert.equal(approvals.length, 1);
  const payload = approvals[0];
  assert.equal(payload.runId, "run-2");
  assert.equal(payload.sessionId, "");
  assert.equal(payload.toolName, "write_file");
  assert.equal(payload.scope, "always");
  assert.equal(payload.args.content.length, 2000); // 审批收到完整 args
  assert.ok(Buffer.byteLength(payload.summary, "utf8") <= 1024); // summary 截断 1KB
  assert.ok(payload.summary.includes("a.txt"));
  assert.equal(toolCalls[0].args.content.length, 2000); // 放行后按原 args 执行
  assert.ok(events.some((event) => event.type === "tool-result" && event.ok === true));
});

test("审批：拒绝 → 「用户拒绝了该操作」且不执行；decision.cancelled → 「运行已取消」", async () => {
  const definition = def([step({ id: "a", tool: "write_file", args: { path: "a.txt", content: "x" } })]);

  const denied = makeHarness({ needsApproval: () => true, approval: { allow: false } });
  const deniedResult = await denied.executor.run(definition, {}, {});
  assert.equal(deniedResult.status, "failed");
  assert.equal(deniedResult.steps[0].status, "failed");
  assert.equal(deniedResult.steps[0].error, "用户拒绝了该操作");
  assert.equal(deniedResult.error, "用户拒绝了该操作");
  assert.equal(denied.toolCalls.length, 0);
  assert.equal(denied.approvals.length, 1);

  const cancelled = makeHarness({ needsApproval: () => true, approval: { allow: false, cancelled: true } });
  const cancelledResult = await cancelled.executor.run(definition, {}, {});
  assert.equal(cancelledResult.steps[0].status, "failed");
  assert.equal(cancelledResult.steps[0].error, "运行已取消");
  assert.equal(cancelled.toolCalls.length, 0);
});

test("审批：editedArgs 合并后再执行", async () => {
  const { executor, toolCalls } = makeHarness({
    needsApproval: () => true,
    approval: () => ({ allow: true, editedArgs: { content: "编辑后" } })
  });
  const definition = def([step({ id: "a", tool: "write_file", args: { path: "a.txt", content: "原始" } })]);
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "success");
  assert.deepEqual(toolCalls[0].args, { path: "a.txt", content: "编辑后" });
});

test("on_failure=retry：第 2 次尝试成功（指数退避 ≥500ms）", async () => {
  let calls = 0;
  const { executor, toolCalls } = makeHarness({
    execute: async () => {
      calls += 1;
      return calls === 1 ? { ok: false, error: "首次失败" } : { ok: true, output: "ok" };
    }
  });
  const definition = def([step({ id: "a", on_failure: "retry", retry: 1 })]);
  const started = Date.now();
  const result = await executor.run(definition, {}, {});
  const elapsed = Date.now() - started;
  assert.equal(result.status, "success");
  assert.equal(result.steps[0].status, "success");
  assert.equal(result.steps[0].error, "");
  assert.equal(result.context.stepOutputs.a, "ok");
  assert.equal(toolCalls.length, 2);
  assert.ok(elapsed >= 450, `期望退避等待，实际 ${elapsed}ms`);
});

test("on_failure=retry：耗尽仍失败 → 按 stop 语义终止（error 保留）", async () => {
  const { executor, toolCalls } = makeHarness({ execute: async () => ({ ok: false, error: "始终失败" }) });
  const definition = def([step({ id: "a", on_failure: "retry", retry: 1 }), step({ id: "b" })]);
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "failed");
  assert.equal(result.steps[0].status, "failed");
  assert.equal(result.steps[0].error, "始终失败");
  assert.equal(result.error, "始终失败");
  assert.equal(result.steps[1].status, "skipped"); // 未执行
  assert.equal(toolCalls.length, 2); // 1 次 + 1 次重试
});

test("on_failure=skip：单步失败记 skipped 并继续，输出置空供后继引用", async () => {
  const { executor, toolCalls } = makeHarness({
    execute: async ({ args }) => (args.fail ? { ok: false, error: "失败" } : { ok: true, output: "next" })
  });
  const definition = def([
    step({ id: "a", on_failure: "skip", args: { fail: true } }),
    step({ id: "b", args: { echo: "{{steps.a.output}}" } })
  ]);
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "success");
  assert.equal(result.steps[0].status, "skipped");
  assert.equal(result.steps[0].error, "失败");
  assert.equal(result.context.stepOutputs.a, "");
  assert.equal(result.steps[1].status, "success");
  assert.deepEqual(toolCalls[1].args, { echo: "" });
});

test("timeout：步骤超时（归并为 failed）；on_failure=skip 时继续", async () => {
  const never = () => new Promise(() => {});

  const stopping = makeHarness({ execute: never });
  const stopResult = await stopping.executor.run(def([step({ id: "a", timeout: 30 }), step({ id: "b" })]), {}, {});
  assert.equal(stopResult.status, "failed");
  assert.equal(stopResult.steps[0].status, "failed");
  assert.equal(stopResult.steps[0].error, "步骤超时");
  assert.equal(stopResult.steps[1].status, "skipped"); // stop 语义
  const timeoutResult = stopping.events.find((event) => event.type === "tool-result");
  assert.equal(timeoutResult.ok, false);
  assert.equal(timeoutResult.error, "步骤超时");

  const skipping = makeHarness({ execute: never });
  const skipResult = await skipping.executor.run(def([step({ id: "a", timeout: 30, on_failure: "skip" })]), {}, {});
  assert.equal(skipResult.status, "success");
  assert.equal(skipResult.steps[0].status, "skipped");
  assert.match(skipResult.steps[0].error, /步骤超时/);
});

test("cancel：执行中取消 → 当前步骤与剩余步骤 cancelled，run cancelled", async () => {
  const { executor, events, toolCalls } = makeHarness({
    execute: async ({ signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ ok: false, error: "被中断" }), { once: true });
    })
  });
  const definition = def([step({ id: "a" }), step({ id: "b" })]);
  const runPromise = executor.run(definition, {}, { workflowId: "wf", runId: "run" });
  await waitEvent(events, "tool-call-requested");
  assert.equal(executor.isRunning(), true);
  assert.equal(executor.cancel().ok, true);

  const result = await runPromise;
  assert.equal(result.status, "cancelled");
  assert.equal(result.error, "运行已取消");
  assert.equal(result.steps[0].status, "cancelled");
  assert.equal(result.steps[1].status, "cancelled");
  assert.equal(toolCalls.length, 1); // b 从未执行
  const finished = events.find((event) => event.type === "run-finished");
  assert.equal(finished.status, "cancelled");
  assert.equal(executor.isRunning(), false);
  assert.equal(executor.getProgress(), null);
});

test("cancel：暂停等待中取消 → run-paused 后以 cancelled 收尾，不发 run-resumed", async () => {
  const { executor, events, toolCalls } = makeHarness();
  const definition = def([step({ id: "a" }), step({ id: "b" })]);
  const runPromise = executor.run(definition, {}, {});
  executor.pause();
  await waitEvent(events, "run-paused");
  assert.equal(executor.getProgress().paused, true);
  assert.equal(executor.getProgress().currentStepIndex, 1);
  assert.equal(executor.cancel().ok, true);

  const result = await runPromise;
  assert.equal(result.status, "cancelled");
  assert.equal(result.steps[0].status, "success");
  assert.equal(result.steps[1].status, "cancelled");
  assert.equal(toolCalls.length, 1);
  assert.ok(!eventTypes(events).includes("run-resumed"));
});

test("pause/resume：执行中 pause 不中断当前步骤，resume 后从边界继续", async () => {
  const gate = deferred();
  const { executor, events, toolCalls } = makeHarness({
    execute: async ({ args }) => {
      if (args.gate) await gate.promise;
      return { ok: true, output: "a" };
    }
  });
  const definition = def([step({ id: "a", args: { gate: true } }), step({ id: "b" })]);
  const runPromise = executor.run(definition, {}, {});
  executor.pause();
  await new Promise((resolve) => setTimeout(resolve, 30)); // 让 step a 卡在工具里

  assert.ok(!eventTypes(events).includes("run-paused")); // 当前步骤未完成，暂停未生效
  assert.ok(!eventTypes(events).includes("step-finished"));
  assert.equal(executor.getProgress().paused, true);
  assert.equal(executor.getProgress().currentStepIndex, 0);

  gate.resolve();
  await waitEvent(events, "run-paused");
  const typesBeforeResume = eventTypes(events);
  assert.ok(typesBeforeResume.indexOf("step-finished") < typesBeforeResume.indexOf("run-paused"));
  assert.equal(events.filter((event) => event.type === "step-started").length, 1); // b 尚未开始
  assert.equal(executor.getProgress().currentStepIndex, 1);
  assert.equal(executor.resume().ok, true);

  const result = await runPromise;
  assert.equal(result.status, "success");
  assert.deepEqual(toolCalls.map((call) => call.args), [{ gate: true }, {}]);
  const allTypes = eventTypes(events);
  assert.ok(allTypes.indexOf("run-resumed") > allTypes.indexOf("run-paused"));
  assert.ok(allTypes.indexOf("run-resumed") < allTypes.lastIndexOf("step-started")); // b 在 resume 后才开始
});

test("cancel：重试退避期间取消 → 步骤 cancelled，不再重试", async () => {
  const { executor, events, toolCalls } = makeHarness({ execute: async () => ({ ok: false, error: "失败" }) });
  const definition = def([step({ id: "a", on_failure: "retry", retry: 3 })]);
  const runPromise = executor.run(definition, {}, {});
  await waitEvent(events, "tool-result"); // 第一次失败已发生，进入退避
  executor.cancel();
  const result = await runPromise;
  assert.equal(result.status, "cancelled");
  assert.equal(result.steps[0].status, "cancelled");
  assert.equal(toolCalls.length, 1); // 未发生第二次尝试
});

test("事件序列：run-started → step-started → tool-call-requested → tool-result → step-finished → run-finished", async () => {
  const { executor, events } = makeHarness();
  const result = await executor.run(
    def([step({ id: "only", name: "唯一", tool: "read_file" })]),
    {},
    { workflowId: "wf-1", runId: "run-1" }
  );
  assert.equal(result.status, "success");
  assert.deepEqual(eventTypes(events), [
    "run-started",
    "step-started",
    "tool-call-requested",
    "tool-result",
    "step-finished",
    "run-finished"
  ]);
  assert.deepEqual(
    { runId: events[0].runId, workflowId: events[0].workflowId, totalSteps: events[0].totalSteps },
    { runId: "run-1", workflowId: "wf-1", totalSteps: 1 }
  );
  assert.deepEqual(events[1].step, { id: "only", name: "唯一", tool: "read_file" });
  assert.equal(events[2].stepId, "only");
  assert.equal(events[2].toolName, "read_file");
  assert.equal(typeof events[2].argsPreview, "string");
  assert.equal(events[3].ok, true);
  assert.ok(events[3].outputPreview.includes("read_file 输出"));
  assert.ok(events[3].outputPreview.length <= 8 * 1024);
  assert.equal(events[4].stepId, "only");
  assert.equal(events[4].status, "success");
  assert.equal(events[5].status, "success");
});

test("workflow_ai_prompt：渲染 prompt 后经 aiPrompt 执行，不走审批", async () => {
  const { executor, events, approvals, aiCalls } = makeHarness({
    needsApproval: (name) => name === "workflow_ai_prompt", // 即使工具系统声称要审批，AI 步骤也不进审批
    execute: async () => ({ ok: true, output: "数据" }),
    aiPrompt: async (payload) => ({ ok: true, output: `AI(${payload.prompt})` })
  });
  const definition = def([
    step({ id: "a" }),
    step({ id: "b", tool: "workflow_ai_prompt", args: { prompt: "分析 {{steps.a.output}}" } })
  ]);
  const result = await executor.run(definition, {}, { workflowId: "wf-7", runId: "run-7" });

  assert.equal(result.status, "success");
  assert.equal(aiCalls.length, 1);
  assert.deepEqual(
    {
      prompt: aiCalls[0].prompt,
      workflowId: aiCalls[0].workflowId,
      stepId: aiCalls[0].stepId
    },
    { prompt: "分析 数据", workflowId: "wf-7", stepId: "b" }
  );
  assert.ok(aiCalls[0].signal instanceof AbortSignal);
  assert.equal(approvals.length, 0);
  assert.equal(result.context.stepOutputs.b, "AI(分析 数据)");
  const aiResult = events.find((event) => event.type === "tool-result" && event.stepId === "b");
  assert.equal(aiResult.ok, true);
  assert.equal(aiResult.toolName, "workflow_ai_prompt");
});

test("乱序 depends_on：按拓扑序执行（同层按原数组序）", async () => {
  const { executor, toolCalls } = makeHarness();
  const definition = def([
    step({ id: "c", tool: "list_directory", depends_on: ["b"] }),
    step({ id: "b", tool: "git_status", depends_on: ["a"] }),
    step({ id: "a", tool: "read_file" })
  ]);
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "success");
  assert.deepEqual(result.steps.map((entry) => entry.id), ["a", "b", "c"]);
  assert.deepEqual(toolCalls.map((call) => call.name), ["read_file", "git_status", "list_directory"]);
});

test("并发：单 run —— 进行中再调 → 「已有工作流在运行中」", async () => {
  const gate = deferred();
  const { executor, events } = makeHarness({
    execute: async () => {
      await gate.promise;
      return { ok: true, output: "x" };
    }
  });
  const definition = def([step({ id: "a" })]);
  const runPromise = executor.run(definition, {}, {});
  await waitEvent(events, "tool-call-requested");

  const second = await executor.run(def([step({ id: "z" })]), {}, {});
  assert.deepEqual(second, { status: "failed", error: "已有工作流在运行中", steps: [] });
  assert.equal(events.filter((event) => event.type === "run-started").length, 1);

  gate.resolve();
  const first = await runPromise;
  assert.equal(first.status, "success");
});

test("getProgress/isRunning：空闲 null/false；运行中形状锁定；结束后复位", async () => {
  const gate = deferred();
  const { executor, events } = makeHarness({
    execute: async () => {
      await gate.promise;
      return { ok: true, output: "x" };
    }
  });
  assert.equal(executor.getProgress(), null);
  assert.equal(executor.isRunning(), false);

  const runPromise = executor.run(def([step({ id: "a" }), step({ id: "b" })]), {}, {
    workflowId: "wf-shape",
    runId: "run-shape"
  });
  await waitEvent(events, "tool-call-requested");
  assert.deepEqual(executor.getProgress(), {
    runId: "run-shape",
    workflowId: "wf-shape",
    currentStepIndex: 0,
    totalSteps: 2,
    paused: false
  });
  assert.equal(executor.isRunning(), true);

  gate.resolve();
  await runPromise;
  assert.equal(executor.getProgress(), null);
  assert.equal(executor.isRunning(), false);
});

test("渲染缺变量：已声明但未提供且无默认值的输入 → 步骤失败（运行期 missing）", async () => {
  const { executor, toolCalls } = makeHarness();
  const definition = def([step({ id: "t", args: { echo: "{{inputs.missing_env}}" } })], {
    inputs: [{ name: "missing_env", type: "string" }]
  });
  const result = await executor.run(definition, {}, {});
  assert.equal(result.status, "failed");
  assert.equal(result.steps[0].status, "failed");
  assert.equal(result.steps[0].error, '步骤 "t" 引用了未定义的变量：inputs.missing_env');
  assert.equal(toolCalls.length, 0);
});

test("外部 signal：父 AbortSignal abort → 子控制器同步 abort，run 取消", async () => {
  const { executor, events } = makeHarness({
    execute: async ({ signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ ok: false, error: "被中断" }), { once: true });
    })
  });
  const parentController = new AbortController();
  const runPromise = executor.run(def([step({ id: "a" })]), {}, { signal: parentController.signal });
  await waitEvent(events, "tool-call-requested");
  parentController.abort();

  const result = await runPromise;
  assert.equal(result.status, "cancelled");
  assert.equal(result.steps[0].status, "cancelled");
  assert.equal(executor.isRunning(), false);
});

