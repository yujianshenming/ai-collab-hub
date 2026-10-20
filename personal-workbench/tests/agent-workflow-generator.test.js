// P4-W5：工作流 AI 生成器契约测试（Prompt 构建 / JSON 容错提取 / 校验闭环）
// 全部使用 fake client（无网络/无 DOM/无 Electron）；上限值硬编码对照规格。
const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createWorkflowGenerator,
  buildGenerateMessages,
  extractWorkflowJson
} = require("../agent-workflow-generator.js");
const { TOOL_STEP_WHITELIST, parseWorkflowYaml } = require("../agent-workflow-definition.js");

// 规格锁定值（agent-workflow-generator.js 内部常量）
const MAX_TOKENS = 4096;
const TIMEOUT_MS = 90000;
const REQUIREMENT_MAX = 8000;
const RECENT_MAX = 30;
const CONTENT_MAX = 2000;

const SIMPLE_YAML = ["name: 简单流程", "steps:", "  - id: only", "    tool: git_status"].join("\n");

// 含 inputs / depends_on / 模板引用 / 未知字段（触发 warning）的合法 YAML
const RICH_YAML = [
  "name: 分支审查",
  "description: 对指定分支做一轮基础检查",
  "owner: bot",
  "inputs:",
  "  - name: branch",
  "    type: string",
  "    default: main",
  "steps:",
  "  - id: status",
  "    tool: git_status",
  "  - id: diff",
  "    tool: git_diff",
  "    depends_on: [status]",
  "    on_failure: skip",
  "  - id: summary",
  "    tool: workflow_ai_prompt",
  "    depends_on: [diff]",
  "    args:",
  "      prompt: \"分支 {{inputs.branch}} 的差异：{{steps.diff.output}}\""
].join("\n");

function jsonContent(overrides = {}) {
  return JSON.stringify({
    name: "生成的流程",
    description: "描述",
    yaml: SIMPLE_YAML,
    explanation: "说明",
    ...overrides
  });
}

// 桩客户端：记录最后一个请求 payload 与调用次数
function fakeClient(response, record = {}) {
  return {
    chatCompletion: async (payload) => {
      record.payload = payload;
      record.calls = (record.calls || 0) + 1;
      return typeof response === "function" ? response(payload) : response;
    }
  };
}

function makeGenerator(response, { record = {}, model = "fake-model" } = {}) {
  const client = fakeClient(response, record);
  return { generator: createWorkflowGenerator({ client, getModel: () => model }), record };
}

// ===== 工厂 =====

test("createWorkflowGenerator：缺少 client.chatCompletion / getModel 抛错", () => {
  assert.throws(() => createWorkflowGenerator(), /client\.chatCompletion/);
  assert.throws(() => createWorkflowGenerator({}), /client\.chatCompletion/);
  assert.throws(() => createWorkflowGenerator({ client: { chatCompletion: async () => ({ ok: true }) } }), /getModel/);
  const { generator } = makeGenerator({ ok: true, content: jsonContent() });
  assert.equal(typeof generator.generateFromRequirement, "function");
  assert.equal(typeof generator.generateFromConversation, "function");
  assert.equal(typeof generator.validateGenerated, "function");
});

// ===== generateFromRequirement =====

test("干净 JSON 输出 → ok + valid + confidence high，yaml 与 explanation 透传", async () => {
  const { generator } = makeGenerator({ ok: true, content: jsonContent() });
  const res = await generator.generateFromRequirement("生成一个简单流程");
  assert.equal(res.ok, true, res.error);
  assert.equal(res.valid, true);
  assert.equal(res.confidence, "high");
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.yaml, SIMPLE_YAML, "yaml 应原样返回（不回写序列化）");
  assert.equal(res.explanation, "说明");
});

test("```json 围栏包裹 / 前后解释性文字 / 单行围栏：均可容错提取", async () => {
  const clean = jsonContent();
  const variants = [
    "```json\n" + clean + "\n```",
    "好的，这是生成结果：\n" + clean + "\n希望对你有帮助！",
    "```json" + clean + "```",
    "前言 ```json\n" + clean + "\n``` 后记"
  ];
  for (const content of variants) {
    const { generator } = makeGenerator({ ok: true, content });
    const res = await generator.generateFromRequirement("生成一个简单流程");
    assert.equal(res.ok, true, `${content.slice(0, 30)}… → ${res.error}`);
    assert.equal(res.yaml, SIMPLE_YAML);
  }
});

test("JSON 内含转义引号与换行（多行 YAML 原文）→ 正常生成且 yaml 原样保留", async () => {
  const yaml = [
    "name: 引号与换行",
    "steps:",
    "  - id: say",
    "    tool: workflow_ai_prompt",
    "    args:",
    "      prompt: \"输出 \\\"你好\\\" 并换行\"",
    "      multiline: |",
    "        第一行",
    "        第二行"
  ].join("\n");
  const { generator } = makeGenerator({ ok: true, content: jsonContent({ yaml }) });
  const res = await generator.generateFromRequirement("测试转义");
  assert.equal(res.ok, true, res.error);
  assert.equal(res.yaml, yaml);
});

test("JSON 合法但 yaml 校验失败（未知工具 github）→ ok:false，errors 含工具名与白名单提示", async () => {
  const badYaml = ["name: x", "steps:", "  - id: a", "    tool: github"].join("\n");
  const { generator } = makeGenerator({ ok: true, content: jsonContent({ yaml: badYaml }) });
  const res = await generator.generateFromRequirement("随便");
  assert.equal(res.ok, false);
  assert.equal(res.error, "生成的 YAML 未通过校验");
  assert.ok(Array.isArray(res.errors) && res.errors.length > 0);
  assert.ok(res.errors.some((e) => e.includes("github") && e.includes("白名单")), res.errors.join("；"));
  assert.ok(!("yaml" in res) && !("confidence" in res));
});

test("yaml 合法（含 inputs/steps 引用）→ confidence high + warnings 透传", async () => {
  const { generator } = makeGenerator({ ok: true, content: jsonContent({ yaml: RICH_YAML }) });
  const res = await generator.generateFromRequirement("按分支做检查");
  assert.equal(res.ok, true, res.error);
  assert.equal(res.confidence, "high");
  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, ['含未知字段 "owner"（已忽略）'], "warnings 应透传 definition.warnings");
  assert.equal(res.yaml, RICH_YAML);
});

test("client 返回失败：error 透传（含 cancelled 状态）；空内容单独报错", async () => {
  const failed = makeGenerator({ ok: false, error: "网关服务异常（500）" });
  const res1 = await failed.generator.generateFromRequirement("x");
  assert.equal(res1.ok, false);
  assert.equal(res1.error, "网关服务异常（500）");
  assert.equal(res1.cancelled, undefined);

  const cancelled = makeGenerator({ ok: false, error: "请求已取消", cancelled: true });
  const res2 = await cancelled.generator.generateFromRequirement("x");
  assert.equal(res2.ok, false);
  assert.equal(res2.error, "请求已取消");
  assert.equal(res2.cancelled, true);

  for (const content of ["", "   ", "\n\t"]) {
    const { generator, record } = makeGenerator({ ok: true, content });
    const res3 = await generator.generateFromRequirement("x");
    assert.equal(res3.ok, false);
    assert.equal(res3.error, "模型返回了空内容");
    assert.equal(record.calls, 1);
  }
});

test("非 JSON 内容 → ok:false（无法提取/无法解析），不进入 YAML 校验", async () => {
  for (const [content, pattern] of [
    ["今天天气不错，我不会生成。", /无法从模型返回中提取 JSON 对象/],
    ["{这不是合法的 JSON}", /无法解析模型返回的 JSON/],
    ['{"name":"n", "description":"d"', /无法从模型返回中提取 JSON 对象/]
  ]) {
    const { generator } = makeGenerator({ ok: true, content });
    const res = await generator.generateFromRequirement("x");
    assert.equal(res.ok, false);
    assert.match(res.error, pattern);
    assert.equal(res.errors, undefined, "提取失败不带 errors（只有校验失败才带）");
  }
});

test("client 抛异常 / getModel 抛异常 → 转为 ok:false，不向外抛", async () => {
  const throwingClient = {
    chatCompletion: async () => {
      throw new Error("socket hang up");
    }
  };
  const g1 = createWorkflowGenerator({ client: throwingClient, getModel: () => "m" });
  const res1 = await g1.generateFromRequirement("x");
  assert.equal(res1.ok, false);
  assert.match(res1.error, /socket hang up/);

  const { record } = makeGenerator({ ok: true, content: jsonContent() });
  const g2 = createWorkflowGenerator({
    client: fakeClient({ ok: true, content: jsonContent() }, record),
    getModel: () => {
      throw new Error("no model");
    }
  });
  const res2 = await g2.generateFromRequirement("x");
  assert.equal(res2.ok, false);
  assert.match(res2.error, /no model/);
  assert.equal(record.calls, undefined, "getModel 失败不应发起请求");
});

test("model / maxTokens / timeoutMs / signal / messages 形状透传，单次调用", async () => {
  const record = {};
  const controller = new AbortController();
  const client = fakeClient({ ok: true, content: jsonContent() }, record);
  const generator = createWorkflowGenerator({ client, getModel: () => "session-model-7" });
  const res = await generator.generateFromRequirement("生成一个工作流", { signal: controller.signal });
  assert.equal(res.ok, true, res.error);
  assert.equal(record.calls, 1);
  assert.equal(record.payload.model, "session-model-7", "model 应为 getModel() 的返回值");
  assert.equal(record.payload.maxTokens, MAX_TOKENS);
  assert.equal(record.payload.timeoutMs, TIMEOUT_MS);
  assert.equal(record.payload.signal, controller.signal);
  assert.equal(record.payload.messages.length, 2);
  assert.equal(record.payload.messages[0].role, "system");
  assert.equal(record.payload.messages[1].role, "user");
  assert.ok(record.payload.messages[1].content.includes("生成一个工作流"));
});

test("requirement：null/空白报错；超长截断 8000 字符", async () => {
  const { generator, record } = makeGenerator({ ok: true, content: jsonContent() });
  for (const bad of [null, undefined, 42, "", "   "]) {
    const res = await generator.generateFromRequirement(bad);
    assert.equal(res.ok, false, String(bad));
    assert.match(res.error, /需求/);
  }
  assert.equal(record.calls, undefined, "非法输入不应发起请求");

  const long = "长".repeat(REQUIREMENT_MAX + 1000);
  const res2 = await generator.generateFromRequirement(long);
  assert.equal(res2.ok, true, res2.error);
  const user = record.payload.messages[1].content;
  assert.ok(user.includes("长".repeat(REQUIREMENT_MAX)));
  assert.ok(!user.includes("长".repeat(REQUIREMENT_MAX + 1)), "超过 8000 的部分应被截断");
});

// ===== generateFromConversation =====

test("messages 非数组 / 无可用内容 → 报错，不发请求", async () => {
  const { generator, record } = makeGenerator({ ok: true, content: jsonContent() });
  const res1 = await generator.generateFromConversation("not-an-array");
  assert.equal(res1.ok, false);
  assert.match(res1.error, /messages/);
  const res2 = await generator.generateFromConversation([]);
  assert.equal(res2.ok, false);
  assert.match(res2.error, /对话/);
  const res3 = await generator.generateFromConversation([{ role: "user", content: "   " }]);
  assert.equal(res3.ok, false);
  assert.match(res3.error, /对话/);
  assert.equal(record.calls, undefined);
});

test("对话摘要化：取最近 30 条、每条截 2000 字符、组装 role: text 行", async () => {
  const convo = [];
  for (let i = 1; i <= 35; i += 1) {
    convo.push({ role: i % 2 ? "user" : "assistant", content: `第${i}条消息` });
  }
  convo[10] = { role: "assistant", content: "T".repeat(2500) }; // 第 11 条：触发单条截断
  const { generator, record } = makeGenerator({ ok: true, content: jsonContent() });
  const res = await generator.generateFromConversation(convo);
  assert.equal(res.ok, true, res.error);
  const user = record.payload.messages[1].content;
  assert.ok(user.includes("【对话摘要】"));
  assert.ok(!user.includes("第5条"), "第 1..5 条应被丢弃（只取最近 30 条）");
  assert.ok(user.includes("第6条"));
  assert.ok(user.includes("第35条"));
  assert.ok(user.includes("T".repeat(CONTENT_MAX)), "2000 字符应保留");
  assert.ok(!user.includes("T".repeat(CONTENT_MAX + 1)), "超过 2000 的部分应被截断");
  assert.equal((user.match(/^(?:user|assistant): /gm) || []).length, RECENT_MAX, "摘要行数应为 30");
});

test("summary 选项：与最近对话合并进「对话摘要」；仅 summary 也可生成", async () => {
  const { generator, record } = makeGenerator({ ok: true, content: jsonContent() });
  const res = await generator.generateFromConversation([{ role: "user", content: "最近说了A" }], {
    summary: "历史要点：用户在做工作流"
  });
  assert.equal(res.ok, true, res.error);
  const user = record.payload.messages[1].content;
  assert.ok(user.includes("历史要点：用户在做工作流"));
  assert.ok(user.includes("最近说了A"));

  const res2 = await generator.generateFromConversation([], { summary: "只有摘要" });
  assert.equal(res2.ok, true, res2.error);
  assert.ok(record.payload.messages[1].content.includes("只有摘要"));
});

// ===== buildGenerateMessages（纯函数） =====

test("buildGenerateMessages：system 含单 JSON 对象要求、白名单全量工具、变量模板与字段清单；user 含需求文本", () => {
  const promptMessages = buildGenerateMessages({ requirement: "每天早上检查仓库状态并生成日报" });
  assert.equal(promptMessages.length, 2);
  const [system, user] = promptMessages;
  assert.equal(system.role, "system");
  assert.equal(user.role, "user");
  assert.match(system.content, /工作流 YAML 生成器/);
  assert.ok(system.content.includes("单个 JSON 对象"));
  assert.ok(system.content.includes("markdown"), "应禁止 markdown 围栏");
  for (const tool of TOOL_STEP_WHITELIST) {
    assert.ok(system.content.includes(tool), `提示词应注入白名单工具 ${tool}`);
  }
  assert.ok(system.content.includes("{{inputs."));
  assert.ok(system.content.includes("{{steps."));
  for (const field of ["inputs", "condition", "iterate", "depends_on", "on_failure", "retry", "timeout"]) {
    assert.ok(system.content.includes(field), `提示词应说明字段 ${field}`);
  }
  assert.ok(user.content.includes("每天早上检查仓库状态并生成日报"));
  assert.ok(user.content.includes("需求"));
});

test("buildGenerateMessages：对话摘要小节；提示词内示例 JSON 行本身是合法工作流", () => {
  const conv = buildGenerateMessages({ summary: "用户想做每日巡检" });
  assert.ok(conv[1].content.includes("对话摘要"));
  assert.ok(conv[1].content.includes("用户想做每日巡检"));

  const exampleLines = conv[0].content.split("\n").filter((line) => line.startsWith('{"name":'));
  assert.equal(exampleLines.length, 2, "应包含两个示例 JSON 行");
  for (const line of exampleLines) {
    const parsed = JSON.parse(line);
    assert.equal(typeof parsed.yaml, "string");
    const check = parseWorkflowYaml(parsed.yaml);
    assert.equal(check.ok, true, `示例「${parsed.name}」应通过校验：${check.error}`);
    assert.deepEqual(check.definition.warnings, []);
  }
});

// ===== extractWorkflowJson（纯函数） =====

test("extractWorkflowJson：干净 / 围栏 / 前后文字 / yaml 字段围栏残留再剥", () => {
  const payload = { name: "n", description: "d", yaml: SIMPLE_YAML, explanation: "e" };
  const clean = JSON.stringify(payload);
  assert.deepEqual(extractWorkflowJson(clean), { ok: true, payload });
  assert.equal(extractWorkflowJson("```json\n" + clean + "\n```").ok, true);
  assert.equal(extractWorkflowJson("好的：\n" + clean + "\n完毕！").ok, true);
  assert.equal(extractWorkflowJson("```" + clean + "```").ok, true);

  const residue = extractWorkflowJson(JSON.stringify({ ...payload, yaml: "```yaml\n" + SIMPLE_YAML + "\n```" }));
  assert.equal(residue.ok, true);
  assert.equal(residue.payload.yaml, SIMPLE_YAML, "yaml 字段的围栏残留应被再剥一次");
});

test("extractWorkflowJson：配对扫描边界——字符串内含 } 与嵌套对象不计入配对", () => {
  const payload = {
    name: "a",
    description: "d",
    yaml: SIMPLE_YAML,
    explanation: "含 } 与嵌套 {\"deep\":{\"k\":\"}\"}} 的说明",
    meta: { units: { count: "}" } }
  };
  const json = JSON.stringify(payload);
  const extracted = extractWorkflowJson(`模型说：${json} 以上是结果。`);
  assert.equal(extracted.ok, true, extracted.error);
  assert.equal(extracted.payload.explanation, payload.explanation);
  assert.equal(extracted.payload.yaml, SIMPLE_YAML);

  // 首个 { 到配对 } 精确截取：尾随文字中的 { 不影响
  const withTail = extractWorkflowJson(`${json} 补充 {随手写的对象}`);
  assert.equal(withTail.ok, true, withTail.error);
  assert.equal(withTail.payload.name, "a");
});

test("extractWorkflowJson：失败分支（空/非字符串/无对象/未闭合/非 JSON/字段类型错）", () => {
  for (const bad of ["", "   ", null, undefined, 42]) {
    const res = extractWorkflowJson(bad);
    assert.equal(res.ok, false, String(bad));
    assert.match(res.error, /空内容/);
  }
  assert.match(extractWorkflowJson("没有 JSON 对象").error, /无法从模型返回中提取 JSON 对象/);
  assert.match(extractWorkflowJson('{"name":"n"').error, /无法从模型返回中提取 JSON 对象/);
  assert.match(extractWorkflowJson("{不是 JSON}").error, /无法解析模型返回的 JSON/);

  const missingYaml = extractWorkflowJson(JSON.stringify({ name: "n", description: "d", explanation: "e" }));
  assert.equal(missingYaml.ok, false);
  assert.match(missingYaml.error, /yaml/);
  const wrongType = extractWorkflowJson(JSON.stringify({ name: "n", description: "d", yaml: 42, explanation: "e" }));
  assert.equal(wrongType.ok, false);
  assert.match(wrongType.error, /yaml/);
});

// ===== validateGenerated =====

test("validateGenerated：parse+validate 包装（合法含 warnings；非法含 errors；非字符串不抛）", () => {
  const { generator } = makeGenerator({ ok: true, content: "" });

  const valid = generator.validateGenerated(RICH_YAML);
  assert.deepEqual(valid, {
    valid: true,
    errors: [],
    warnings: ['含未知字段 "owner"（已忽略）']
  });

  const invalid = generator.validateGenerated(["name: x", "steps:", "  - id: a", "    tool: github"].join("\n"));
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some((e) => e.includes("github")));
  assert.deepEqual(invalid.warnings, []);

  const nonString = generator.validateGenerated(null);
  assert.equal(nonString.valid, false);
  assert.ok(nonString.errors.length > 0);
});
