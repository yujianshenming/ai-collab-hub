const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createAgentStore } = require("../agent-store.js");
const { getSubagentProfile } = require("../agent-subagent-profile.js");
const { createSubagentManager } = require("../agent-subagent-manager.js");

function makeHarness(overrides = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-subagent-test-"));
  const store = createAgentStore({ baseDir: path.join(baseDir, "sessions") });
  const parent = store.createSession({ model: "test-model" });
  const events = [];
  const runtimes = [];
  const getProfile = (name) => {
    const profile = getSubagentProfile(name);
    return profile ? { ...profile, ...(overrides.profile || {}) } : null;
  };
  const manager = createSubagentManager({
    baseDir,
    store,
    getProfile,
    getModel: () => "test-model",
    maxRootConcurrent: overrides.maxRootConcurrent || 4,
    maxRootTokens: overrides.maxRootTokens || 256000,
    emit: (event) => events.push(event),
    createRuntime: (options) => {
      const runtime = {
        cancelled: false,
        startChat: async ({ text }) => {
          runtimes.push(runtime);
          options.sendEvent({ type: "run-started", runId: options.runId, sessionId: options.sessionId });
          if (text.includes("long")) return { ok: true, runId: options.runId };
          if (text.includes("fail")) {
            options.sendEvent({ type: "run-error", runId: options.runId, sessionId: options.sessionId, error: "child failed" });
            return { ok: true, runId: options.runId };
          }
          if (text.includes("large")) options.sendEvent({ type: "content-delta", runId: options.runId, text: "x".repeat(100) });
          else options.sendEvent({ type: "content-delta", runId: options.runId, text: `summary:${text}` });
          options.sendEvent({
            type: "run-finished",
            runId: options.runId,
            sessionId: options.sessionId,
            message: { content: text.includes("large") ? "x".repeat(100) : `summary:${text}` }
          });
          return { ok: true, runId: options.runId };
        },
        cancel: () => {
          runtime.cancelled = true;
          options.sendEvent({ type: "run-cancelled", runId: options.runId, sessionId: options.sessionId });
          return { ok: true };
        },
        shutdown: () => {}
      };
      return runtime;
    },
    ...overrides
  });
  return { baseDir, store, parent, manager, events, runtimes };
}

test("spawn 创建独立 child session，并转发带父子身份的完成事件", async () => {
  const { manager, parent, events } = makeHarness();
  const created = manager.spawn({
    parentRunId: "parentrun123456",
    parentSessionId: parent.id,
    rootRunId: "rootrun123456",
    depth: 1,
    profile: "researcher",
    task: "inspect files"
  });
  assert.equal(created.ok, true);
  assert.notEqual(created.childRunId, "parentrun123456");
  const finished = await manager.wait(created.childRunId);
  assert.equal(finished.status, "completed");
  assert.equal(finished.parentRunId, "parentrun123456");
  assert.equal(finished.rootRunId, "rootrun123456");
  assert.equal(finished.depth, 1);
  assert.ok(events.some((event) => event.childRunId === created.childRunId && event.parentRunId === "parentrun123456"));
});

test("并发上限和 profile 深度上限拒绝新的 child", async () => {
  const harness = makeHarness({ maxRootConcurrent: 1 });
  const first = harness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: harness.parent.id, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "long one" });
  assert.equal(first.ok, true);
  const busy = harness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: harness.parent.id, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "long two" });
  assert.equal(busy.ok, false);
  assert.match(busy.error, /并发/);
  const tooDeep = harness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: harness.parent.id, rootRunId: "rootrun123456", depth: 2, profile: "researcher", task: "inspect" });
  assert.equal(tooDeep.ok, false);
  assert.match(tooDeep.error, /深度/);
  harness.manager.cancel(first.childRunId);
  await harness.manager.wait(first.childRunId);
});

test("超时主动取消 child，长结果按 UTF-8 字节上限截断", async () => {
  const timeoutHarness = makeHarness({ profile: { timeoutMs: 20 } });
  const timed = timeoutHarness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: timeoutHarness.parent.id, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "long task" });
  const timedResult = await timeoutHarness.manager.wait(timed.childRunId);
  assert.equal(timedResult.status, "timed_out");
  assert.equal(timeoutHarness.runtimes[0].cancelled, true);

  const resultHarness = makeHarness({ profile: { maxResultBytes: 16 } });
  const large = resultHarness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: resultHarness.parent.id, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "large result" });
  const largeResult = await resultHarness.manager.wait(large.childRunId);
  assert.equal(largeResult.status, "completed");
  assert.equal(largeResult.resultTruncated, true);
  assert.ok(Buffer.byteLength(largeResult.summary, "utf8") <= 16);
});

test("child 失败不阻塞其他 child，父取消会级联所有后代", async () => {
  const harness = makeHarness();
  const failed = harness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: harness.parent.id, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "fail task" });
  const failedResult = await harness.manager.wait(failed.childRunId);
  assert.equal(failedResult.status, "failed");
  const next = harness.manager.spawn({ parentRunId: "parentrun123456", parentSessionId: harness.parent.id, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "long task" });
  assert.equal(next.ok, true);
  const grandchild = harness.manager.spawn({ parentRunId: next.childRunId, parentSessionId: next.childSessionId, rootRunId: "rootrun123456", depth: 1, profile: "researcher", task: "long grandchild" });
  assert.equal(grandchild.ok, true);
  harness.manager.cancelChildren("parentrun123456");
  assert.equal(harness.manager.get(next.childRunId).status, "cancelled");
  assert.equal(harness.manager.get(grandchild.childRunId).status, "cancelled");
});

test("恢复会把遗留运行标为 cancelled，重复恢复不会重复修改", () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-subagent-recover-"));
  const runDir = path.join(baseDir, "agent-subagents");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "deadbeefdeadbeef.json"), JSON.stringify({
    childRunId: "deadbeefdeadbeef",
    childSessionId: "deadbeefdeadbeee",
    parentRunId: "parentrun123456",
    rootRunId: "rootrun123456",
    status: "running",
    profile: "researcher",
    depth: 1,
    task: "interrupted",
    startedAt: "2026-10-15T00:00:00.000Z"
  }), "utf8");
  fs.writeFileSync(path.join(runDir, "broken.json"), "{bad", "utf8");
  const harness = makeHarness();
  const manager = createSubagentManager({
    baseDir,
    store: harness.store,
    getProfile: (name) => getSubagentProfile(name),
    createRuntime: () => ({ startChat: async () => ({ ok: true }), cancel: () => ({ ok: true }) }),
    emit: () => {}
  });
  assert.equal(manager.get("deadbeefdeadbeef").status, "cancelled");
  assert.equal(manager.recoverInterrupted(), 0);
  assert.match(manager.get("deadbeefdeadbeef").error, /重启/);
});

// 独立评审发现：main.js 的子代理 tooling.execute 读 `context.childRunId` 写审计/预算，
// 但 manager 传给 createRuntime 的上下文只有 `runId`，没有 `childRunId` 键。
// 实测后果（temp/d5-timeline.json）：子代理的工具留痕全部 runId=""、childRunId=""，
// 运维侧能看到"有子代理动过手"却无法定位是哪个子 run；预算的 recordUsage 也因
// runId 不匹配 ID_PATTERN 而丢弃该 run 标识。manager 必须把子 run 标识暴露成
// execute 侧实际读取的字段名，否则两端字段名长期对不上。
test("createRuntime 上下文必须带 childRunId，供工具审计与预算定位子 run", async () => {
  let seenContext = null;
  const { manager, parent } = makeHarness({
    createRuntime: (context = {}) => {
      seenContext = context;
      return {
        startChat: async () => {
          context.sendEvent({ type: "run-finished", runId: context.runId, sessionId: context.sessionId, message: { content: "done" } });
          return { ok: true, runId: context.runId };
        },
        cancel: () => ({ ok: true }),
        shutdown: () => {}
      };
    }
  });
  const created = manager.spawn({
    parentRunId: "parentrun123456",
    parentSessionId: parent.id,
    rootRunId: "rootrun123456",
    depth: 1,
    profile: "researcher",
    task: "inspect files"
  });
  assert.equal(created.ok, true);
  await manager.wait(created.childRunId);
  assert.ok(seenContext, "createRuntime 必须被调用");
  assert.equal(seenContext.childRunId, created.childRunId, "上下文必须带 childRunId，否则审计行的子 run 标识为空");
  assert.equal(seenContext.sessionId, created.childSessionId, "上下文必须带 child sessionId，否则审计行的会话标识为空");
});
