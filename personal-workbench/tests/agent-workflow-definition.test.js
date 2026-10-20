// P4-W1：工作流定义纯逻辑契约测试（YAML 解析 / Schema 校验 / 拓扑排序 / 模板渲染）
// 全部使用内联 YAML 字符串经 js-yaml 走真实解析路径；无网络/无 DOM/无 Electron。
const assert = require("node:assert/strict");
const test = require("node:test");

const {
  TOOL_STEP_WHITELIST,
  parseWorkflowYaml,
  validateDefinition,
  getStepDependencies,
  topoSortSteps,
  renderTemplate,
  buildTemplateContext,
  WORKFLOW_LIMITS
} = require("../agent-workflow-definition.js");
const { ALL_TOOLS } = require("../agent-tools.js");

 test("cron 字段越界与不可达日期在保存/生成前拒绝", () => {
  for (const schedule of ["60 * * * *", "*/0 * * * *", "0 0 30 2 *"]) {
    const result = parseWorkflowYaml(`name: invalid-cron\ntrigger: cron\nschedule: "${schedule}"\nsteps:\n  - id: read\n    tool: read_file\n    args: {path: test.txt}`);
    assert.equal(result.ok, false, schedule);
  }
});

test("常量：TOOL_STEP_WHITELIST 由 P2 工具名 ∪ workflow_ai_prompt 派生；上限常量锁定", () => {
  assert.equal(TOOL_STEP_WHITELIST.length, ALL_TOOLS.length + 1);
  assert.deepEqual([...TOOL_STEP_WHITELIST], [...ALL_TOOLS.map((tool) => tool.name), "workflow_ai_prompt"]);
  assert.ok(TOOL_STEP_WHITELIST.includes("execute_command"));
  assert.ok(TOOL_STEP_WHITELIST.includes("workflow_ai_prompt"));
  assert.ok(!TOOL_STEP_WHITELIST.includes("github"));
  assert.ok(!TOOL_STEP_WHITELIST.includes("slack"));
  assert.equal(WORKFLOW_LIMITS.STEPS_MAX, 100);
  assert.equal(WORKFLOW_LIMITS.RETRY_MAX, 3);
  assert.equal(WORKFLOW_LIMITS.TIMEOUT_MAX, 600000);
  assert.equal(WORKFLOW_LIMITS.SCHEDULE_SEGMENTS, 5);
  assert.equal(WORKFLOW_LIMITS.MAX_VALUE_DEPTH, 12);
  assert.equal(WORKFLOW_LIMITS.MAX_VALUE_NODES, 20000);
  assert.equal(WORKFLOW_LIMITS.MAX_WARNINGS, 200);
});

test("parseWorkflowYaml：合法最小 YAML，默认值填充 + 净化白名单键", () => {
  const res = parseWorkflowYaml(`name: minimal
steps:
  - id: only
    tool: git_status`);
  assert.equal(res.ok, true, res.error);
  const def = res.definition;
  assert.equal(def.name, "minimal");
  assert.equal(def.trigger, "manual");
  assert.deepEqual(def.warnings, []);
  assert.deepEqual(Object.keys(def).sort(), ["name", "steps", "trigger", "warnings"]);
  assert.equal(def.steps.length, 1);
  assert.equal(def.steps[0].id, "only");
  assert.equal(def.steps[0].name, "only"); // 缺省 name = id
  assert.equal(def.steps[0].on_failure, "stop");
  assert.deepEqual(Object.keys(def.steps[0]).sort(), ["id", "name", "on_failure", "tool"]);
});

test("parseWorkflowYaml：完整 YAML（inputs/args/condition/iterate/depends_on/retry/timeout）往返", () => {
  const res = parseWorkflowYaml(`name: code-review
description: 对 PR 进行完整代码审查
version: 1
trigger: cron
schedule: "0 9 * * *"
inputs:
  - name: feature_name
    type: string
    required: true
    default: main
  - name: max_files
    type: number
    default: 10
steps:
  - id: checkout
    name: 检出代码
    tool: execute_command
    args:
      command: "git checkout {{inputs.feature_name}}"
      retries: 2
      verbose: false
  - id: diff
    tool: git_diff
    depends_on: [checkout]
    on_failure: retry
    retry: 2
    timeout: 60000
  - id: analyze
    tool: workflow_ai_prompt
    args:
      prompt: "分析 {{steps.diff.output}} 共 {{steps.diff.output.files}} 个文件"
    condition: "{{inputs.feature_name}}"
    iterate: "{{steps.diff.output.files}}"
    on_failure: skip`);
  assert.equal(res.ok, true, res.error);
  const def = res.definition;
  assert.equal(def.version, "1"); // number → string
  assert.equal(def.trigger, "cron");
  assert.equal(def.schedule, "0 9 * * *");
  assert.equal(def.inputs[0].name, "feature_name");
  assert.equal(def.inputs[0].type, "string");
  assert.equal(def.inputs[0].required, true);
  assert.equal(def.inputs[0].default, "main");
  assert.equal(def.inputs[1].type, "number");
  assert.equal(def.steps[0].args.command, "git checkout {{inputs.feature_name}}");
  assert.equal(def.steps[0].args.retries, 2);
  assert.equal(def.steps[0].args.verbose, false);
  assert.deepEqual(def.steps[1].depends_on, ["checkout"]);
  assert.equal(def.steps[1].on_failure, "retry");
  assert.equal(def.steps[1].retry, 2);
  assert.equal(def.steps[1].timeout, 60000);
  assert.equal(def.steps[2].tool, "workflow_ai_prompt");
  assert.equal(def.steps[2].condition, "{{inputs.feature_name}}");
  assert.equal(def.steps[2].iterate, "{{steps.diff.output.files}}");
  assert.equal(def.steps[2].on_failure, "skip");
});

test("parseWorkflowYaml：缺 name / 缺 steps 报具体错误", () => {
  const noName = parseWorkflowYaml(`steps:
  - id: a
    tool: git_status`);
  assert.equal(noName.ok, false);
  assert.match(noName.error, /name/);

  const noSteps = parseWorkflowYaml("name: x");
  assert.equal(noSteps.ok, false);
  assert.match(noSteps.error, /steps/);
});

test("steps 数量边界：空数组与超过 100 个", () => {
  const empty = parseWorkflowYaml(`name: x
steps: []`);
  assert.equal(empty.ok, false);
  assert.match(empty.error, /至少/);

  const lines = Array.from({ length: 101 }, (_, i) => `  - id: s${i}\n    tool: git_status`).join("\n");
  const tooMany = parseWorkflowYaml(`name: x\nsteps:\n${lines}`);
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /最多 100/);
});

test("tool 白名单：github/slack 明确不支持；P2 工具与 workflow_ai_prompt 可用", () => {
  for (const bad of ["github", "slack"]) {
    const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: ${bad}`);
    assert.equal(res.ok, false, `${bad} 应被拒绝`);
    assert.match(res.error, new RegExp(bad));
  }
  const ok = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: workflow_ai_prompt
  - id: b
    tool: read_file
    depends_on: [a]`);
  assert.equal(ok.ok, true, ok.error);
});

test("步骤 id：重复与非法（大写开头、缺 id）报错", () => {
  const dup = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
  - id: a
    tool: git_diff`);
  assert.equal(dup.ok, false);
  assert.match(dup.error, /重复/);

  const bad = parseWorkflowYaml(`name: x
steps:
  - id: Bad
    tool: git_status`);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /id 非法/);

  const missing = parseWorkflowYaml(`name: x
steps:
  - tool: git_status`);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /id/);
});

test("depends_on：引用不存在的步骤 / 非数组报错", () => {
  const ghost = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    depends_on: [ghost]`);
  assert.equal(ghost.ok, false);
  assert.match(ghost.error, /不存在/);

  const badType = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    depends_on: checkout`);
  assert.equal(badType.ok, false);
  assert.match(badType.error, /depends_on 必须是字符串数组/);
});

test("循环依赖：自环（校验 + topoSortSteps 直调）", () => {
  const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    depends_on: [a]`);
  assert.equal(res.ok, false);
  assert.match(res.error, /存在循环依赖：a → a/);

  const topo = topoSortSteps({ steps: [{ id: "a", tool: "git_status", depends_on: ["a"] }] });
  assert.deepEqual(topo, { ok: false, error: "存在循环依赖：a → a" });
});

test("循环依赖：两节点环，错误包含全部环成员 a → b → a", () => {
  const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    depends_on: [b]
  - id: b
    tool: git_diff
    depends_on: [a]`);
  assert.equal(res.ok, false);
  assert.equal(res.error, "存在循环依赖：a → b → a");
  const topo = topoSortSteps({
    steps: [
      { id: "a", tool: "git_status", depends_on: ["b"] },
      { id: "b", tool: "git_diff", depends_on: ["a"] }
    ]
  });
  assert.deepEqual(topo, { ok: false, error: "存在循环依赖：a → b → a" });
});

test("trigger=cron：缺 schedule / 段数不符 / 合法 5 段", () => {
  const missing = parseWorkflowYaml(`name: x
trigger: cron
steps:
  - id: a
    tool: git_status`);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /schedule/);

  const wrongSegments = parseWorkflowYaml(`name: x
trigger: cron
schedule: "0 9 * *"
steps:
  - id: a
    tool: git_status`);
  assert.equal(wrongSegments.ok, false);
  assert.match(wrongSegments.error, /5 段/);

  const ok = parseWorkflowYaml(`name: x
trigger: cron
schedule: "*/5 * * * *"
steps:
  - id: a
    tool: git_status`);
  assert.equal(ok.ok, true, ok.error);
});

test("trigger 非法枚举值报错", () => {
  const res = parseWorkflowYaml(`name: x
trigger: hourly
steps:
  - id: a
    tool: git_status`);
  assert.equal(res.ok, false);
  assert.match(res.error, /trigger/);
});

test("on_failure 非法值报错", () => {
  const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    on_failure: continue`);
  assert.equal(res.ok, false);
  assert.match(res.error, /on_failure/);
});

test("retry 边界：-1 / 1.5 / 5 报错，0 与 3 合法", () => {
  for (const bad of ["-1", "1.5", "5"]) {
    const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    on_failure: retry
    retry: ${bad}`);
    assert.equal(res.ok, false, `retry=${bad} 应被拒绝`);
    assert.match(res.error, /retry/);
  }
  for (const good of ["0", "3"]) {
    const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    on_failure: retry
    retry: ${good}`);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.definition.steps[0].retry, Number(good));
  }
});

test("timeout 边界：0 / 1.5 / 600001 / 非数字报错，1 与 600000 合法", () => {
  for (const bad of ["0", "1.5", "600001", '"soon"']) {
    const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    timeout: ${bad}`);
    assert.equal(res.ok, false, `timeout=${bad} 应被拒绝`);
    assert.match(res.error, /timeout/);
  }
  for (const good of ["1", "600000"]) {
    const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    timeout: ${good}`);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.definition.steps[0].timeout, Number(good));
  }
});

test("inputs：name 非法（2bad / bad-name）与重复报错", () => {
  for (const bad of ["2bad", "bad-name"]) {
    const res = parseWorkflowYaml(`name: x
inputs:
  - name: ${bad}
steps:
  - id: a
    tool: git_status`);
    assert.equal(res.ok, false, `inputs.name=${bad} 应被拒绝`);
    assert.match(res.error, /name 非法/);
  }
  const dup = parseWorkflowYaml(`name: x
inputs:
  - name: dup
  - name: dup
steps:
  - id: a
    tool: git_status`);
  assert.equal(dup.ok, false);
  assert.match(dup.error, /名称重复/);
});

test("inputs：支持 array 与 object 类型及默认值", () => {
  const result = parseWorkflowYaml(`name: typed-inputs
inputs:
  - name: paths
    type: array
    default: [example.txt]
  - name: options
    type: object
    default: {mode: fast}
steps:
  - id: read
    tool: read_file
    args: {path: example.txt}`);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.definition.inputs[0].type, "array");
  assert.deepEqual(result.definition.inputs[0].default, ["example.txt"]);
  assert.equal(result.definition.inputs[1].type, "object");
  assert.deepEqual(result.definition.inputs[1].default, { mode: "fast" });
});


test("inputs：type 非法 / required 非布尔报错", () => {
  const badType = parseWorkflowYaml(`name: x
inputs:
  - name: a
    type: integer
steps:
  - id: s
    tool: git_status`);
  assert.equal(badType.ok, false);
  assert.match(badType.error, /type/);

  const badRequired = parseWorkflowYaml(`name: x
inputs:
  - name: a
    required: "yes"
steps:
  - id: s
    tool: git_status`);
  assert.equal(badRequired.ok, false);
  assert.match(badRequired.error, /required/);
});

test("inputs 数量超过 50 报错", () => {
  const items = Array.from({ length: 51 }, (_, i) => `  - name: in_${i}`).join("\n");
  const res = parseWorkflowYaml(`name: x
inputs:
${items}
steps:
  - id: a
    tool: git_status`);
  assert.equal(res.ok, false);
  assert.match(res.error, /最多 50/);
});

test("模板校验：未定义输入 / 不存在的步骤 / 语法错误 / 自由命名空间放行", () => {
  const badInput = parseWorkflowYaml(`name: x
inputs:
  - name: x
steps:
  - id: a
    tool: git_status
    condition: "{{inputs.nope}}"`);
  assert.equal(badInput.ok, false);
  assert.match(badInput.error, /未定义的输入/);

  const badStep = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    condition: "{{steps.ghost.output}}"`);
  assert.equal(badStep.ok, false);
  assert.match(badStep.error, /不存在的步骤/);

  const unclosed = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    condition: "{{inputs.x"`);
  assert.equal(unclosed.ok, false);
  assert.match(unclosed.error, /模板语法/);

  const malformed = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    condition: "{{foo bar}}"`);
  assert.equal(malformed.ok, false);
  assert.match(malformed.error, /模板语法/);

  const freeform = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    args:
      command: "echo {{custom.path}} {{env.HOME}}"
    condition: "{{custom.flag}}"`);
  assert.equal(freeform.ok, true, freeform.error);

  const badArgTemplate = parseWorkflowYaml(`name: x
inputs:
  - name: ok
steps:
  - id: a
    tool: git_status
    args:
      nested:
        command: "echo {{inputs.ghost}}"`);
  assert.equal(badArgTemplate.ok, false);
  assert.match(badArgTemplate.error, /未定义的输入/);
});

test("YAML 解析安全返回：语法错误 / 空内容 / 非字符串 / 顶层非对象映射", () => {
  const syntax = parseWorkflowYaml("name: x\nsteps: [unclosed");
  assert.equal(syntax.ok, false);
  assert.match(syntax.error, /^YAML 解析失败：/);

  const empty = parseWorkflowYaml("   \n");
  assert.equal(empty.ok, false);
  assert.match(empty.error, /空/);

  const notString = parseWorkflowYaml(null);
  assert.equal(notString.ok, false);
  assert.match(notString.error, /必须是字符串/);

  const topArray = parseWorkflowYaml("- 1\n- 2");
  assert.equal(topArray.ok, false);
  assert.match(topArray.error, /顶层/);

  const topScalar = parseWorkflowYaml("42");
  assert.equal(topScalar.ok, false);
  assert.match(topScalar.error, /顶层/);
});

test("未识别字段丢弃 + 未知字段 warning + 超长字符串截断并记录 warnings", () => {
  const longName = "a".repeat(130);
  const longStepName = "n".repeat(135);
  const res = parseWorkflowYaml(`name: ${longName}
owner: someone
steps:
  - id: a
    name: ${longStepName}
    tool: git_status
    color: red`);
  assert.equal(res.ok, true, res.error);
  const def = res.definition;
  assert.equal(def.name.length, 120);
  assert.ok(!("owner" in def), "未识别顶层字段应被丢弃");
  assert.ok(!("color" in def.steps[0]), "未识别步骤字段应被丢弃");
  assert.equal(def.steps[0].name.length, 120);
  assert.deepEqual(def.warnings, [
    `含未知字段 "owner"（已忽略）`,
    "name: 长度超过 120，已截断",
    `步骤 "a" 含未知字段 "color"（已忽略）`,
    "steps[0].name: 长度超过 120，已截断"
  ]);
});

test("version：数字转字符串；超 20 截断（parse）与直接校验报错", () => {
  const num = parseWorkflowYaml(`name: x
version: 1
steps:
  - id: a
    tool: git_status`);
  assert.equal(num.ok, true, num.error);
  assert.equal(num.definition.version, "1");

  const long = parseWorkflowYaml(`name: x
version: ${"v".repeat(25)}
steps:
  - id: a
    tool: git_status`);
  assert.equal(long.ok, true, long.error);
  assert.equal(long.definition.version.length, 20);
  assert.equal(long.definition.warnings.length, 1);

  const direct = validateDefinition({ name: "x", version: "v".repeat(25), steps: [{ id: "a", tool: "git_status" }] });
  assert.equal(direct.ok, false);
  assert.ok(direct.errors.some((e) => e.includes("version")));
});

test("name 非字符串（数字）直接报错", () => {
  const res = parseWorkflowYaml(`name: 123
steps:
  - id: a
    tool: git_status`);
  assert.equal(res.ok, false);
  assert.match(res.error, /name 必须是字符串/);
});

test("renderTemplate：正常替换、多占位与类型格式化", () => {
  assert.deepEqual(renderTemplate("Hello {{inputs.name}}!", { "inputs.name": "小明" }), { text: "Hello 小明!", missing: [] });
  assert.deepEqual(
    renderTemplate("{{inputs.a}}-{{inputs.b}}-{{inputs.c}}", { "inputs.a": "x", "inputs.b": 0, "inputs.c": false }),
    { text: "x-0-false", missing: [] }
  );
  assert.deepEqual(renderTemplate("v={{inputs.n}}", { "inputs.n": null }), { text: "v=null", missing: [] });
});

test("renderTemplate：缺失保留原样并记入 missing；{{ 未闭合不抛错；非字符串原样", () => {
  assert.deepEqual(renderTemplate("A={{inputs.missing}} B={{inputs.ok}}", { "inputs.ok": 1 }), {
    text: "A={{inputs.missing}} B=1",
    missing: ["inputs.missing"]
  });
  assert.deepEqual(renderTemplate("x {{inputs.m}} y {{inputs.m}}", {}), {
    text: "x {{inputs.m}} y {{inputs.m}}",
    missing: ["inputs.m", "inputs.m"]
  });
  assert.deepEqual(renderTemplate("tail {{inputs.x", {}), { text: "tail {{inputs.x", missing: ["{{inputs.x"] });
  assert.deepEqual(renderTemplate("{{bad path}}", {}), { text: "{{bad path}}", missing: ["bad path"] });
  assert.deepEqual(renderTemplate("{{inputs.x}}", null), { text: "{{inputs.x}}", missing: ["inputs.x"] });
  assert.deepEqual(renderTemplate(42, {}), { text: 42, missing: [] });
});

test("renderTemplate：嵌套点路径取值；数组整体 JSON 序列化（不做索引展开）", () => {
  const ctx = {
    "steps.checkout.output": { stdout: "ok", lines: ["a", "b"] },
    "inputs.meta": { deep: { value: 7 } }
  };
  assert.equal(renderTemplate("{{steps.checkout.output.stdout}}", ctx).text, "ok");
  assert.equal(
    renderTemplate("{{steps.checkout.output}}", ctx).text,
    JSON.stringify({ stdout: "ok", lines: ["a", "b"] }) // 对象值 JSON.stringify 后插入
  );
  assert.equal(renderTemplate("{{steps.checkout.output.lines}}", ctx).text, JSON.stringify(["a", "b"]));
  assert.equal(renderTemplate("{{inputs.meta.deep.value}}", ctx).text, "7");
  assert.deepEqual(renderTemplate("{{steps.checkout.output.missing}}", ctx), {
    text: "{{steps.checkout.output.missing}}",
    missing: ["steps.checkout.output.missing"]
  });
});

test("buildTemplateContext：扁平点路径形状（测试锁定）+ 端到端渲染", () => {
  const ctx = buildTemplateContext({
    inputs: { x: 1, name: "n" },
    stepOutputs: { a: { lines: ["l1", "l2"] } }
  });
  assert.deepEqual(ctx, {
    "inputs.x": 1,
    "inputs.name": "n",
    "steps.a.output": { lines: ["l1", "l2"] }
  });
  assert.deepEqual(buildTemplateContext(), {});
  assert.deepEqual(buildTemplateContext({ inputs: null, stepOutputs: "x" }), {});
  const rendered = renderTemplate("go {{inputs.x}} {{steps.a.output.lines}}", ctx);
  assert.deepEqual(rendered, { text: 'go 1 ["l1","l2"]', missing: [] });
});

test("topoSortSteps：菱形依赖顺序稳定（同层按原数组序）", () => {
  const shuffled = topoSortSteps({
    steps: [
      { id: "d", tool: "git_status", depends_on: ["b", "c"] },
      { id: "c", tool: "git_status", depends_on: ["a"] },
      { id: "b", tool: "git_status", depends_on: ["a"] },
      { id: "a", tool: "git_status" }
    ]
  });
  assert.equal(shuffled.ok, true);
  assert.deepEqual(shuffled.order.map((s) => s.id), ["a", "c", "b", "d"]);

  const natural = topoSortSteps({
    steps: [
      { id: "a", tool: "git_status" },
      { id: "b", tool: "git_status", depends_on: ["a"] },
      { id: "c", tool: "git_status", depends_on: ["a"] },
      { id: "d", tool: "git_status", depends_on: ["b", "c"] }
    ]
  });
  assert.deepEqual(natural.order.map((s) => s.id), ["a", "b", "c", "d"]);

  assert.deepEqual(topoSortSteps({ steps: [] }), { ok: true, order: [] });
});

test("getStepDependencies：无依赖 []、去重拷贝、未知步骤 []", () => {
  const definition = { steps: [{ id: "a", depends_on: ["x", "x", "y", 42] }, { id: "b" }] };
  assert.deepEqual(getStepDependencies(definition, "a"), ["x", "y"]);
  assert.deepEqual(getStepDependencies(definition, "b"), []);
  assert.deepEqual(getStepDependencies(definition, "ghost"), []);
  assert.deepEqual(getStepDependencies(null, "a"), []);
  const copy = getStepDependencies(definition, "a");
  copy.push("zzz");
  assert.equal(definition.steps[0].depends_on.length, 4, "返回值应为拷贝");
});

test("validateDefinition：可直接用于对象；多错误一次聚合", () => {
  assert.deepEqual(validateDefinition({ name: "x", steps: [{ id: "s1", tool: "read_file" }] }), { ok: true, errors: [] });
  assert.deepEqual(validateDefinition("nope"), { ok: false, errors: ["definition 必须是对象"] });

  const bad = validateDefinition({
    name: 123,
    steps: [
      { id: "Bad", tool: "github", retry: 5 },
      { id: "s2", tool: "git_status", timeout: -3 }
    ]
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("name 必须是字符串")));
  assert.ok(bad.errors.some((e) => e.includes("id 非法")));
  assert.ok(bad.errors.some((e) => e.includes("github")));
  assert.ok(bad.errors.some((e) => e.includes("retry")));
  assert.ok(bad.errors.some((e) => e.includes("timeout")));
  assert.equal(new Set(bad.errors).size, bad.errors.length, "错误不重复");
});

// ===== 对抗加固（P4-W1 Critical：锚点环 OOM / 未知字段拼写事故） =====

test("安全：YAML 锚点自引用环 k=3/k=4 → 节点预算截断、快速返回、warnings 有界", () => {
  // 评审实证：args: &a {k0: *a, ...} 沿每条分支指数下降，k=3 时 3^13≈159 万 warnings/404MB，k=4 时 OOM
  const buildHeavyAnchorYaml = (k) => {
    const body = Array.from({ length: k }, (_, i) => `k${i}: *a`).join(", ");
    return `name: heavy
steps:
  - id: a
    tool: git_status
    args: &a {${body}}
`;
  };
  for (const k of [3, 4]) {
    const started = Date.now();
    const res = parseWorkflowYaml(buildHeavyAnchorYaml(k));
    const elapsed = Date.now() - started;
    assert.equal(res.ok, true, `k=${k}: ${res.error}`);
    const warnings = res.definition.warnings;
    assert.ok(warnings.length <= WORKFLOW_LIMITS.MAX_WARNINGS, `k=${k} warnings=${warnings.length}`);
    assert.ok(warnings.includes("参数结构过大或存在循环引用，已截断"), `k=${k} 缺少预算 sentinel`);
    assert.ok(elapsed < 5000, `k=${k} elapsed=${elapsed}ms`);
    // 剩余结构已截断：args 子树节点数被预算封顶（深层键为 null 置空，而非继续展开）
    assert.equal(typeof res.definition.steps[0].args, "object");
  }
});

test("安全：共享锚点深 DAG（无环但指数共享）→ 同样被预算截断且有界", () => {
  // x1: &a1 [*a0 ×4] … x12 层：物化结果 4^12 级节点，旧实现会整体展开撑爆内存
  const lines = ["name: shared", "steps:", "  - id: a", "    tool: git_status", "    args:", "      x0: &a0 {v: 1}"];
  for (let i = 1; i <= 12; i += 1) {
    const refs = Array.from({ length: 4 }, () => `*a${i - 1}`).join(", ");
    lines.push(`      x${i}: &a${i} [${refs}]`);
  }
  const started = Date.now();
  const res = parseWorkflowYaml(`${lines.join("\n")}\n`);
  const elapsed = Date.now() - started;
  assert.equal(res.ok, true, res.error);
  assert.ok(res.definition.warnings.length <= WORKFLOW_LIMITS.MAX_WARNINGS);
  assert.ok(res.definition.warnings.includes("参数结构过大或存在循环引用，已截断"));
  assert.ok(elapsed < 5000, `elapsed=${elapsed}ms`);
});

test("validateDefinition 直调：自引用对象 args 经 collectStrings 预算，快速返回", () => {
  // 不经 sanitizeDefinition 的入口同样有界（collectStrings 内置同一节点预算）
  const cyclic = {};
  for (let i = 0; i < 4; i += 1) cyclic[`k${i}`] = cyclic;
  const started = Date.now();
  const res = validateDefinition({ name: "x", steps: [{ id: "a", tool: "git_status", args: cyclic }] });
  const elapsed = Date.now() - started;
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.ok(elapsed < 5000, `elapsed=${elapsed}ms`);
});

test("拼写事故：depend_on 少写 s → 未知字段 warning，依赖语义为空（不再静默）", () => {
  const res = parseWorkflowYaml(`name: x
steps:
  - id: checkout
    tool: git_status
  - id: deploy
    tool: git_status
    depend_on: [checkout]`);
  assert.equal(res.ok, true, res.error);
  assert.ok(res.definition.warnings.includes(`步骤 "deploy" 含未知字段 "depend_on"（已忽略）`));
  assert.equal(res.definition.steps[1].depends_on, undefined);
  assert.deepEqual(getStepDependencies(res.definition, "deploy"), []);
});

test("顶层拼写事故：triger → 未知字段 warning，trigger 保持默认 manual", () => {
  const res = parseWorkflowYaml(`name: x
triger: cron
steps:
  - id: a
    tool: git_status`);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.definition.trigger, "manual");
  assert.deepEqual(res.definition.warnings, [`含未知字段 "triger"（已忽略）`]);
});

test("tool 缺失：报错「缺少 tool」，不再出现 tool undefined", () => {
  const res = parseWorkflowYaml(`name: x
steps:
  - id: x
    name: 无工具步骤`);
  assert.equal(res.ok, false);
  assert.ok(res.errors.includes(`步骤 "x" 缺少 tool`), res.error);
  assert.ok(!/tool undefined/.test(res.error));
});

test("trigger 非 cron + schedule 同时存在：warning 提示忽略；cron 组合不打扰", () => {
  const manual = parseWorkflowYaml(`name: x
trigger: manual
schedule: "0 9 * * *"
steps:
  - id: a
    tool: git_status`);
  assert.equal(manual.ok, true, manual.error);
  assert.deepEqual(manual.definition.warnings, ["trigger 非 cron 时 schedule 将被忽略"]);

  const cron = parseWorkflowYaml(`name: x
trigger: cron
schedule: "0 9 * * *"
steps:
  - id: a
    tool: git_status`);
  assert.equal(cron.ok, true, cron.error);
  assert.deepEqual(cron.definition.warnings, []);
});

test("warnings 总上限：未知字段洪水（90 步 × 3 项 = 270 条尝试）收敛到 MAX_WARNINGS", () => {
  const stepLines = Array.from({ length: 90 }, (_, i) => `  - id: s${i}
    tool: git_status
    bogus_a: 1
    bogus_b: 2
    bogus_c: 3`).join("\n");
  const res = parseWorkflowYaml(`name: flood
steps:
${stepLines}`);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.definition.warnings.length, WORKFLOW_LIMITS.MAX_WARNINGS);
  assert.equal(res.definition.warnings[0], `步骤 "s0" 含未知字段 "bogus_a"（已忽略）`);
});

// ===== 对抗加固第二轮（P4-W1 残余：标量字段错误消息 describeValue 有界化） =====
// 背景：8 处错误消息曾直接 JSON.stringify 用户可控值：锚点自引用环 → 裸 TypeError 从入口抛出；
// 共享锚点指数展开 → JSON.stringify 物化巨型字符串，秒级同步阻塞或 RangeError。

test("安全：8 个标量字段锚点自引用环 → describeValue 有界截断、毫秒级返回、绝无原始抛出", () => {
  const seeds = {
    trigger: `name: x\ntrigger: &t [*t]\nsteps:\n  - id: s1\n    tool: git_status\n`,
    "inputs.name": `name: x\ninputs:\n  - name: &n {x: *n}\nsteps:\n  - id: s1\n    tool: git_status\n`,
    "inputs.type": `name: x\ninputs:\n  - name: a\n    type: &ty {x: *ty}\nsteps:\n  - id: s1\n    tool: git_status\n`,
    "step.id": `name: x\nsteps:\n  - id: &i {x: *i}\n    tool: git_status\n`,
    tool: `name: x\nsteps:\n  - id: s1\n    tool: &t {x: *t}\n`,
    on_failure: `name: x\nsteps:\n  - id: s1\n    tool: git_status\n    on_failure: &f {x: *f}\n`,
    retry: `name: x\nsteps:\n  - id: s1\n    tool: git_status\n    retry: &r {x: *r}\n`,
    timeout: `name: x\nsteps:\n  - id: s1\n    tool: git_status\n    timeout: &tm {x: *tm}\n`
  };
  for (const [field, src] of Object.entries(seeds)) {
    const started = Date.now();
    let res;
    try {
      res = parseWorkflowYaml(src);
    } catch (err) {
      assert.fail(`${field}: 原始抛出 ${err.constructor.name}: ${err.message}`);
    }
    const elapsed = Date.now() - started;
    assert.equal(res.ok, false, `${field}: 应校验失败，实际 ok=true`);
    assert.ok(Array.isArray(res.errors) && res.errors.length >= 1, `${field}: 缺少 errors`);
    assert.ok(
      res.errors.some((m) => typeof m === "string" && m.includes("结构过大")),
      `${field}: 错误应包含有界截断标记，实际：${JSON.stringify(res.errors).slice(0, 160)}`
    );
    for (const msg of res.errors) {
      assert.equal(typeof msg, "string", `${field}: 错误消息必须是字符串`);
      // describeValue 硬上限 160 字符，加固定前缀（含工具白名单列表）实测 ≤270，400 为宽松有效上界
      assert.ok(msg.length <= 400, `${field}: 错误消息过长 ${msg.length}`);
    }
    assert.ok(elapsed < 2000, `${field}: elapsed=${elapsed}ms`);
  }
});

test("安全：标量字段持有共享锚点指数 DAG → 预算截断、无秒级阻塞", () => {
  const res = parseWorkflowYaml(`name: x
steps:
  - id: a
    tool: git_status
    args:
      x0: &a0 {v: 1}
      x1: &a1 [*a0, *a0, *a0, *a0]
      x2: &a2 [*a1, *a1, *a1, *a1]
      x3: &a3 [*a2, *a2, *a2, *a2]
  - id: b
    tool: &b [*a3, *a3, *a3, *a3]`);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((m) => m.includes("结构过大")), JSON.stringify(res.errors).slice(0, 160));
});

test("validateDefinition 直调：8 类标量字段自引用对象 → describeValue 有界、快速返回", () => {
  const cycle = () => {
    const c = {};
    c.self = c;
    return c;
  };
  const started = Date.now();
  const res = validateDefinition({
    name: "x",
    trigger: cycle(),
    inputs: [{ name: cycle(), type: cycle() }],
    steps: [{ id: cycle(), tool: cycle(), on_failure: cycle(), retry: cycle(), timeout: cycle() }]
  });
  const elapsed = Date.now() - started;
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.length >= 8,
    `至少覆盖 8 个字段，实际 ${res.errors.length}：${JSON.stringify(res.errors).slice(0, 200)}`
  );
  for (const msg of res.errors) {
    assert.equal(typeof msg, "string");
    assert.ok(msg.length <= 400, `错误消息过长 ${msg.length}`);
    assert.ok(!/circular structure/i.test(msg), "不应泄漏原始 TypeError 文本");
  }
  assert.ok(elapsed < 2000, `elapsed=${elapsed}ms`);
});
