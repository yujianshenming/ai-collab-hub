const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = require("../training-card-helpers.js");

const response = {
  data: [
    { stepId: "start", stepDetailDTO: { nodeType: "SCRIPT_START", stepName: "开始" } },
    {
      stepId: "card-2",
      courseId: "course-1",
      libraryFolderId: "folder-1",
      positionDTO: { x: 2, y: 3 },
      stepDetailDTO: { nodeType: "SCRIPT_NODE", stepName: "第二问", stepOrder: 2, llmPrompt: "原提示词" }
    },
    { stepId: "end", stepDetailDTO: { nodeType: "SCRIPT_END", stepName: "结束" } }
  ]
};

test("卡片列表过滤开始/结束节点并归一可编辑提示词", () => {
  const cards = helpers.normalizeTrainingCardList(response);
  assert.deepEqual(cards.map((card) => ({ id: card.id, name: card.name, prompt: card.prompt })), [
    { id: "card-2", name: "第二问", prompt: "原提示词" }
  ]);
});

test("写回 body 由原卡片字段合并新提示词", () => {
  const raw = response.data[1];
  const result = helpers.buildCardEditBody({ trainTaskId: "task-1", courseId: "course-1" }, raw, "新提示词");
  assert.equal(result.ok, true);
  assert.equal(result.body.trainTaskId, "task-1");
  assert.equal(result.body.stepId, "card-2");
  assert.deepEqual(result.body.positionDTO, { x: 2, y: 3 });
  assert.equal(result.body.stepDetailDTO.llmPrompt, "新提示词");
  assert.equal(helpers.buildCardEditBody({}, raw, " ").ok, false);
});

test("Prompt 修改消息和 JSON 解析只接受选中的卡片", () => {
  const input = {
    userInput: "请减少一次回答中的多重提问",
    selectedCards: [{ stepId: "card-2", stepName: "第二问", currentPrompt: "原提示词" }]
  };
  const prompt = helpers.buildModificationMessages(input);
  assert.equal(prompt.ok, true);
  assert.match(prompt.messages[0].content, /JSON/);
  assert.match(prompt.messages[1].content, /第二问/);
  const parsed = helpers.parseModificationResponse(JSON.stringify({ modifications: [
    { stepId: "card-2", modifiedPrompt: "新提示词", modificationSummary: "减少复合问题" },
    { stepId: "other", modifiedPrompt: "不应接受" }
  ] }), input.selectedCards);
  assert.deepEqual(parsed.modifications.map((item) => item.stepId), ["card-2"]);
  assert.equal(helpers.parseModificationResponse("不是 JSON", input.selectedCards).ok, false);
});

test("Prompt 修改消息包含评估报告和任务文档参考内容", () => {
  const result = helpers.buildModificationMessages({
    userInput: "请让追问更深入",
    reportContent: "evaluation report reference",
    taskDocContent: "task document reference",
    selectedCards: [{ stepId: "card-2", stepName: "卡片二", currentPrompt: "原提示词" }]
  });
  assert.equal(result.ok, true);
  assert.match(result.messages[1].content, /evaluation report reference/);
  assert.match(result.messages[1].content, /task document reference/);
  assert.equal(result.input.reportContent, "evaluation report reference");
  assert.equal(result.input.taskDocContent, "task document reference");
});

test("Prompt 历史有数量和总大小上限", () => {
  const entries = Array.from({ length: 80 }, (_, index) => ({
    id: `h-${index}`,
    taskId: "task-1",
    feedback: "x".repeat(1000),
    modifications: [{ stepId: `card-${index}`, modifiedPrompt: "y".repeat(1000) }]
  }));
  const normalized = helpers.normalizeHistory(entries);
  assert.ok(normalized.length <= helpers.MAX_HISTORY_ENTRIES);
  assert.ok(Buffer.byteLength(JSON.stringify(normalized), "utf8") <= helpers.MAX_HISTORY_BYTES);
});

test("Prompt 历史回滚只返回带原始提示词的卡片", () => {
  const rollback = helpers.buildPromptRollbackList({
    modifications: [
      { stepId: "card-1", stepName: "第一张", originalPrompt: "原始提示词" },
      { stepId: "card-2", originalPrompt: "" },
      { stepId: "card-3", modifiedPrompt: "只有新提示词" }
    ]
  });
  assert.deepEqual(rollback, [{ stepId: "card-1", stepName: "第一张", originalPrompt: "原始提示词" }]);
});
