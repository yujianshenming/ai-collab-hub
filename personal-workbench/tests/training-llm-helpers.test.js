const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = require("../training-llm-helpers.js");

test("训练助手配置使用默认人格，并限制人格数量/字段长度", () => {
  const config = helpers.normalizeTrainingAssistantConfig({
    userRoleName: " 学员 ",
    counterpartRoleName: " 教练 ",
    studentProfiles: Array.from({ length: 20 }, (_, index) => ({
      id: `p-${index}`,
      label: "x".repeat(3000),
      description: "描述"
    }))
  });
  assert.equal(config.userRoleName, "学员");
  assert.equal(config.counterpartRoleName, "教练");
  assert.equal(config.studentProfiles.length, 12);
  assert.ok(helpers.byteLength(config.studentProfiles[0].label) <= 2000);
  assert.equal(config.studentProfileId, "p-0");
});

test("自定义系统提示、全局限制、测试人格和历史会进入有界消息", () => {
  const result = helpers.buildTrainingAnswerMessages({
    question: "请说明你会如何处理这个案例。",
    history: [
      { ai: "第一问", student: "第一答" },
      { ai: "第二问", student: "第二答" }
    ],
    config: {
      userRoleName: "教师",
      counterpartRoleName: "评审官",
      systemPromptMode: "custom",
      systemPrompt: "你是严格但友善的评审官。",
      globalConstraints: "回答不超过三段。",
      studentProfileId: "calm",
      studentProfiles: [{ id: "calm", label: "冷静型", description: "先分析再回答", style: "具体" }]
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.profileId, "calm");
  assert.equal(result.messages[0].content, "你是严格但友善的评审官。");
  assert.match(result.messages[1].content, /全局限制/);
  assert.match(result.messages[1].content, /第一问/);
  assert.match(result.messages[1].content, /当前「评审官」/);
  assert.match(result.messages[1].content, /只作为「教师」/);
});

test("从原生训练消息提取最新平台问题与前五轮对话", () => {
  const messages = [
    { role: "system", content: "忽略" },
    { role: "assistant", content: "问题1" },
    { role: "user", content: "回答1" },
    { role: "assistant", content: "问题2" },
    { role: "user", content: "回答2" },
    { role: "assistant", content: "当前问题" }
  ];
  const result = helpers.trainingConversationFromMessages(messages);
  assert.equal(result.question, "当前问题");
  assert.deepEqual(result.history, [
    { ai: "问题1", student: "回答1" },
    { ai: "问题2", student: "回答2" }
  ]);
});

test("自动回答 payload 拒绝空问题并截断 requestId", () => {
  assert.equal(helpers.normalizeTrainingAnswerInput({ question: " " }).ok, false);
  const result = helpers.normalizeTrainingAnswerInput({
    requestId: "x".repeat(100),
    question: "当前问题",
    history: [{ ai: "问题", student: "回答" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.requestId.length, 64);
  assert.deepEqual(result.history, [{ ai: "问题", student: "回答" }]);
});
