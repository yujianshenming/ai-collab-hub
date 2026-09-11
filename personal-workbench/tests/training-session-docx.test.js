const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeTrainingSession,
  normalizeTrainingSessionHistory,
  removeTrainingSessionHistoryEntry,
  trainingSessionDisplayName,
  trainingLogText,
  updateTrainingSessionHistoryEntry,
  upsertTrainingSessionHistory
} = require("../training-agent-helpers.js");
const { buildTrainingSessionChildren, buildTrainingSessionDocx } = require("../training-session-docx.js");

function session(id, taskId, updatedAt = Date.now()) {
  return normalizeTrainingSession({
    taskId,
    taskName: `任务 ${taskId}`,
    sessionId: id,
    currentStepId: "step-1",
    workflowState: "CHATTING",
    messages: [
      { role: "assistant", content: "请说明目标", stepId: "step-1", stepName: "澄清目标" },
      { role: "user", content: "我的回答", stepId: "step-1", stepName: "澄清目标" }
    ],
    updatedAt
  }, taskId);
}

test("training session history preserves bounded multi-session operations", () => {
  let entries = normalizeTrainingSessionHistory([session("s-1", "task-1", 1), session("s-2", "task-2", 2)]);
  entries = upsertTrainingSessionHistory(entries, { ...session("s-1", "task-1", 3), taskName: "重命名任务" });
  assert.equal(entries.length, 2);
  assert.equal(entries.find((entry) => entry.sessionId === "s-1").taskName, "重命名任务");
  const renamed = updateTrainingSessionHistoryEntry(entries, "s-2", { taskName: "第二个任务" });
  assert.equal(trainingSessionDisplayName(renamed.find((entry) => entry.sessionId === "s-2")), "第二个任务");
  assert.equal(removeTrainingSessionHistoryEntry(renamed, "s-1").length, 1);
});

test("training session text and DOCX export contain session metadata and dialogue", async () => {
  const value = session("s-docx", "task-docx", 4);
  assert.match(trainingLogText(value), /任务名称: 任务 task-docx/);
  assert.match(trainingLogText(value), /我的回答/);
  const children = buildTrainingSessionChildren(value);
  assert.ok(children.length >= 7);
  const buffer = await buildTrainingSessionDocx(value);
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.subarray(0, 2).toString("binary"), "PK");
  assert.ok(buffer.length > 1000);
});
