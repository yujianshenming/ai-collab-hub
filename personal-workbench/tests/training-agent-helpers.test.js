const test = require("node:test");
const assert = require("node:assert/strict");
const {
  appendTrainingMessage,
  buildChatBody,
  buildRunCardBody,
  classifyChatResponse,
  isTerminalTrainingStep,
  normalizeTrainingSessionHistory,
  normalizeTrainingSession,
  selectFirstTrainingStep,
  trainingLogText,
  unwrapTrainingData
} = require("../training-agent-helpers.js");

const context = { trainTaskId: "task-42" };
const steps = [
  { id: "start", name: "开始", type: "SCRIPT_START", order: 1 },
  { id: "step-2", name: "第一问", type: "SCRIPT_NODE", order: 2 },
  { id: "end", name: "结束", type: "SCRIPT_END", order: 3 }
];

test("training agent unwraps API envelopes and chooses the default first flow", () => {
  assert.deepEqual(unwrapTrainingData({ ok: true, data: { code: 0, data: [{ id: "step-2" }] } }), [{ id: "step-2" }]);
  const first = selectFirstTrainingStep(steps, {
    data: [{ scriptStepStartId: "start", scriptStepEndId: "step-2", isDefault: 1 }]
  });
  assert.equal(first.id, "step-2");
});

test("training agent falls back to the first real step and detects terminal steps", () => {
  assert.equal(selectFirstTrainingStep([{ id: "start", type: "SCRIPT_START" }, { id: "real", type: "CARD" }], []).id, "real");
  assert.equal(isTerminalTrainingStep({ id: "end", type: "SCRIPT_END" }), true);
  assert.equal(isTerminalTrainingStep({ id: "default", name: "defaultStepName" }), true);
});

test("training agent builds task-bound runCard and chat requests", () => {
  assert.deepEqual(buildRunCardBody(context, { currentStepId: "step-2", sessionId: "session-1" }), {
    taskId: "task-42",
    stepId: "step-2",
    sessionId: "session-1"
  });
  assert.deepEqual(buildChatBody(context, { currentStepId: "step-2", sessionId: "session-1" }, "回答"), {
    taskId: "task-42",
    stepId: "step-2",
    text: "回答",
    sessionId: "session-1"
  });
});

test("training agent persists bounded messages and classifies chat transitions", () => {
  let state = normalizeTrainingSession({ taskId: "task-42", workflowState: "CHATTING", sessionId: "session-1" }, "task-42");
  state = appendTrainingMessage(state, "assistant", "请回答", { stepId: "step-2" });
  state = appendTrainingMessage(state, "user", "我的回答", { stepId: "step-2" });
  assert.equal(state.messages.length, 2);
  assert.equal(classifyChatResponse({ text: "继续" }), "CONTINUE");
  assert.equal(classifyChatResponse({ text: "下一步", nextStepId: "step-3" }), "NEXT_STEP");
  assert.equal(classifyChatResponse({ text: null, nextStepId: null }), "COMPLETED");
});

test("training agent keeps bounded session history and exports a readable log", () => {
  const entries = normalizeTrainingSessionHistory(Array.from({ length: 24 }, (_, index) => ({
    taskId: `task-${index}`,
    sessionId: `session-${index}`,
    messages: [{ role: "assistant", content: `问题 ${index}`, stepId: "step-1" }]
  })));
  assert.equal(entries.length, 20);
  assert.equal(entries[0].taskId, "task-4");
  assert.match(trainingLogText(entries.at(-1)), /能力训练对话记录/);
  assert.match(trainingLogText(entries.at(-1)), /训练助手/);
});
