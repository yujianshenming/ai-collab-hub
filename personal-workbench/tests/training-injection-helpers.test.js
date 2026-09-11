const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = require("../training-injection-helpers.js");

const cardsMarkdown = [
  "> 任务名称：客户沟通训练",
  "> 任务描述：练习倾听和澄清",
  "",
  "## 卡片1：开场",
  "",
  "建议轮次：3",
  "",
  "阶段描述：先确认客户目标",
  "",
  "开场白：你好，今天想解决什么问题？",
  "",
  "提示词：",
  "```markdown",
  "你是训练官，请引导学员澄清目标。",
  "```",
  "",
  "## 卡片2：澄清",
  "",
  "建议轮次：2",
  "",
  "阶段描述：继续追问关键信息",
  "",
  "提示词：",
  "```markdown",
  "请根据上一轮回答提出一个澄清问题。",
  "```",
  "",
  "## 评价标准",
  "### 评价项1：目标明确",
  "- 满分值：10",
  "- 评价描述：目标表达清楚",
  "- 详细要求：至少包含对象和结果",
  ""
].join("\n");

test("cards.md parser accepts the workbench format and extracts evaluation items", () => {
  const result = helpers.parseCardsMarkdown(cardsMarkdown);
  assert.equal(result.ok, true);
  assert.equal(result.cardsA.length, 2);
  assert.equal(result.cardsA[0].name, "开场");
  assert.match(result.cardsA[1].prompt, /澄清问题/);
  assert.equal(result.taskName, "客户沟通训练");
  assert.equal(result.evaluationItems[0].itemName, "目标明确");
  assert.equal(result.evaluationItems[0].score, 10);
});

test("injection plan uses fixed endpoints' request shapes and preserves card limits", () => {
  const input = helpers.normalizeInjectionInput({ cardsMarkdown });
  assert.equal(input.ok, true);
  const plan = helpers.buildInjectionPlan(input, { trainTaskId: "task-1", courseId: "course-1" }, {
    startNodeId: "start-1",
    endNodeId: "end-1"
  }, (() => {
    let i = 0;
    return () => `id-${++i}`;
  })());
  assert.equal(plan.ok, true);
  assert.equal(plan.nodes.length, 2);
  assert.equal(plan.flows.length, 3);
  assert.equal(plan.nodes[0].body.trainTaskId, "task-1");
  assert.equal(plan.nodes[0].body.stepDetailDTO.llmPrompt, "你是训练官，请引导学员澄清目标。");
  assert.equal(plan.configBody.taskName, "客户沟通训练");
  assert.equal(plan.flows[1].editBody, null);
  assert.equal(plan.evaluationItems.length, 1);
});

test("plugin A/B format keeps transition prompt separate from node prompt", () => {
  const source = [
    "# 卡片1A",
    "<!-- STAGE_META: {\"stage_name\":\"第一阶段\",\"description\":\"说明\",\"interaction_rounds\":4} -->",
    "# Prologue",
    "开始",
    "# Prompt",
    "节点提示词",
    "",
    "---",
    "# 卡片2A",
    "<!-- STAGE_META: {\"stage_name\":\"第二阶段\",\"description\":\"继续\",\"interaction_rounds\":3} -->",
    "# Prompt",
    "第二阶段节点提示词",
    "",
    "---",
    "# 卡片1B",
    "过渡条件提示词"
  ].join("\n");
  const parsed = helpers.parseCardsMarkdown(source);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.cardsA.length, 2);
  assert.equal(parsed.cardsA[0].prompt, "节点提示词");
  assert.equal(parsed.cardsB[0].transitionPrompt, "过渡条件提示词");
  const input = helpers.normalizeInjectionInput({ cardsMarkdown: source });
  const plan = helpers.buildInjectionPlan(input, { trainTaskId: "task-1", courseId: "course-1" }, {
    startNodeId: "start-1",
    endNodeId: "end-1"
  }, (() => {
    let i = 0;
    return () => `id-${++i}`;
  })());
  assert.equal(plan.flows[1].editBody.transitionPrompt, "过渡条件提示词");
  assert.equal(plan.flows[1].editBody.flowCondition, "卡片1B");
  assert.equal(plan.flows[1].editBody.flowConfiguration.conditions[0].conditions[0].text, "卡片1B");
});

test("background references are normalized and raw card fields are preserved", () => {
  const raw = {
    stepId: "step-1",
    positionDTO: { x: 10, y: 20 },
    stepDetailDTO: { stepName: "第一阶段", llmPrompt: "keep", scriptStepCover: { old: true } }
  };
  const image = helpers.extractImageReference({ data: { fileId: "file-1", ossUrl: "https://cdn.example/image.png" } });
  const edit = helpers.buildBackgroundEditBody(raw, image);
  assert.equal(edit.ok, true);
  assert.deepEqual(edit.body.positionDTO, raw.positionDTO);
  assert.equal(edit.body.stepDetailDTO.llmPrompt, "keep");
  assert.equal(edit.body.stepDetailDTO.scriptStepCover.fileId, "file-1");
});
