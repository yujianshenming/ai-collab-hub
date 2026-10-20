// ============ P4 工作流定义（W1 纯逻辑）：YAML 解析 / Schema 校验 / 拓扑排序 / 模板渲染 ============
// 双端加载：主进程 require；本模块无网络/无 DOM/无 Electron 依赖，可被 node:test 独立测试。
// W2（管理）/W3（执行）/W5（生成）/W6（UI）复用本模块的校验与渲染，不重复实现。
"use strict";

const yaml = require("js-yaml");
const { ALL_TOOLS } = require("./agent-tools.js");

// 步骤 tool 白名单：P2 工具系统工具名 ∪ workflow_ai_prompt（AI 提示词步骤）
const TOOL_STEP_WHITELIST = Object.freeze([...ALL_TOOLS.map((tool) => tool.name), "workflow_ai_prompt"]);
const TOOL_STEP_SET = new Set(TOOL_STEP_WHITELIST);

// 各上限常量（W3 执行器 / W6 UI 复用同一口径）
const WORKFLOW_LIMITS = Object.freeze({
  NAME_MAX: 120,
  DESCRIPTION_MAX: 2000,
  VERSION_MAX: 20,
  INPUTS_MAX: 50,
  INPUT_NAME_MAX: 41,
  INPUT_TYPES: Object.freeze(["string", "number", "boolean", "array", "object"]),
  DEFAULT_INPUT_TYPE: "string",
  STEPS_MIN: 1,
  STEPS_MAX: 100,
  STEP_ID_MAX: 41,
  STEP_NAME_MAX: 120,
  ON_FAILURE: Object.freeze(["stop", "retry", "skip"]),
  DEFAULT_ON_FAILURE: "stop",
  RETRY_MAX: 3,
  TIMEOUT_MAX: 600000,
  TRIGGERS: Object.freeze(["manual", "cron"]),
  DEFAULT_TRIGGER: "manual",
  SCHEDULE_SEGMENTS: 5,
  MAX_VALUE_DEPTH: 12,
  // 净化时单次 definition 的 args/default 值树总节点预算：
  // 深度护栏单独存在时，YAML 锚点自引用环 / 共享锚点深 DAG 仍会沿每条分支指数展开（约 k^depth 级工作量 → OOM），
  // 预算护栏在有限节点数内硬性截断，两条护栏并存（深度保结构形状，预算保工作量）。
  MAX_VALUE_NODES: 20000,
  // warnings 数组总上限：超限停止追加，保证任何输入下 warnings 有界（warnings 会被回显/落盘）。
  MAX_WARNINGS: 200
});

// 节点预算耗尽时的单条 sentinel warning（只记一次，不按节点重复）
const BUDGET_EXCEEDED_WARNING = "参数结构过大或存在循环引用，已截断";

const INPUT_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/;
const STEP_ID_RE = /^[a-z][a-z0-9_-]{0,40}$/;
const TEMPLATE_PATH_RE = /^[a-zA-Z_][\w.-]*$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

// 白名单已知键：净化时未识别键记 warning（防拼写事故，如 depend_on → depends_on 被静默丢弃改变执行语义）
const DEFINITION_KNOWN_KEYS = new Set(["name", "description", "version", "trigger", "schedule", "inputs", "steps"]);
const STEP_KNOWN_KEYS = new Set([
  "id", "name", "tool", "args", "depends_on", "condition", "iterate", "on_failure", "retry", "timeout"
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ===== 错误消息中的值安全描述（对抗 YAML 锚点环 / 指数展开） =====
// 背景：YAML 锚点/别名可让 trigger/inputs.name/tool/retry 等标量字段持有自引用环
//（JSON.stringify 抛 TypeError: Converting circular structure to JSON）
// 或共享锚点指数展开 DAG（JSON.stringify 物化巨型字符串 → 秒级阻塞或 RangeError: Invalid string length）。
// 策略：先用深度 + 节点双预算做有界探测（超预算立即返回固定标记，不做任何序列化），
// 预算内的对象才在 try/catch 内 JSON.stringify（环等意外抛错降级为固定标记），最后硬长度截断。
const DESCRIBE_MAX_DEPTH = 6; // 结构探测最大深度
const DESCRIBE_MAX_NODES = 50; // 结构探测最大节点数（含数组元素与对象键值）
const DESCRIBE_MAX_LENGTH = 160; // 返回字符串硬上限（含省略号）
const DESCRIBE_OVERSIZED = "[结构过大，已省略]";
const DESCRIBE_UNSERIALIZABLE = "[不可序列化]";

// 有界探测：值树在预算内返回 true；超预算（含自引用环 / 指数共享 DAG）短路返回 false，不再深入。
function withinDescribeBudget(value) {
  let nodes = 0;
  let exceeded = false;
  const walk = (node, depth) => {
    if (exceeded) return;
    nodes += 1;
    if (nodes > DESCRIBE_MAX_NODES || depth > DESCRIBE_MAX_DEPTH) {
      exceeded = true;
      return;
    }
    if (node === null || typeof node !== "object") return;
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) {
      if (exceeded) break;
      walk(child, depth + 1);
    }
  };
  walk(value, 0);
  return !exceeded;
}

// 硬长度截断：超长时保留前缀 + 省略号，结果总长 ≤ DESCRIBE_MAX_LENGTH
function truncateDescribe(text) {
  return text.length > DESCRIBE_MAX_LENGTH ? `${text.slice(0, DESCRIBE_MAX_LENGTH - 1)}…` : text;
}

// describeValue(value)：把任意值转为有界的错误消息描述，绝不抛错、绝不做无界序列化。
// undefined/null/标量直接 String()；对象先过预算探测，超预算给固定截断标记。
function describeValue(value) {
  if (value !== null && typeof value === "object") {
    if (!withinDescribeBudget(value)) return DESCRIBE_OVERSIZED;
    try {
      const json = JSON.stringify(value);
      return truncateDescribe(typeof json === "string" ? json : String(json));
    } catch {
      return DESCRIBE_UNSERIALIZABLE;
    }
  }
  return truncateDescribe(String(value));
}

// warnings 有界写入：达到 MAX_WARNINGS 后停止追加；force 用于关键 sentinel（替换末条，保证不被洪水淹没且总数仍有界）
function pushWarning(warnings, message, { force = false } = {}) {
  if (warnings.length < WORKFLOW_LIMITS.MAX_WARNINGS) {
    warnings.push(message);
  } else if (force) {
    warnings[warnings.length - 1] = message;
  }
}

// ===== 净化（YAML 原始对象 → 白名单 definition） =====

// 自由文本字段：非字符串原样保留（交由校验报错）；超长截断并记 warning
function takeText(raw, max, path, warnings, { trim = false } = {}) {
  if (typeof raw !== "string") return raw;
  const text = trim ? raw.trim() : raw;
  if (text.length <= max) return text;
  pushWarning(warnings, `${path}: 长度超过 ${max}，已截断`);
  return text.slice(0, max);
}

// 递归净化 args/default 值：丢弃危险键、深度 + 总节点数双护栏（防 YAML 锚点自引用环/共享锚点指数放大），标量原样保留。
// state 为单次 definition 净化全程共享的访问状态：
//   - nodes：每进入一个节点 +1；超过 MAX_VALUE_NODES 后立即返回 undefined（剩余结构置空，后续调用直接短路）；
//   - budgetExceeded：置位时只记一次 sentinel warning，不按节点重复记。
function sanitizeValue(value, depth, state, path) {
  if (state.budgetExceeded) return undefined;
  state.nodes += 1;
  if (state.nodes > WORKFLOW_LIMITS.MAX_VALUE_NODES) {
    state.budgetExceeded = true;
    pushWarning(state.warnings, BUDGET_EXCEEDED_WARNING, { force: true });
    return undefined;
  }
  if (depth > WORKFLOW_LIMITS.MAX_VALUE_DEPTH) {
    pushWarning(state.warnings, `${path}: 嵌套超过 ${WORKFLOW_LIMITS.MAX_VALUE_DEPTH} 层，已置空`);
    return null;
  }
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    const items = [];
    for (let index = 0; index < value.length; index += 1) {
      const item = sanitizeValue(value[index], depth + 1, state, `${path}[${index}]`);
      items.push(item === undefined ? null : item); // 数组保持位序，被预算截断的位以 null 置空
    }
    return items;
  }
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      const child = sanitizeValue(value[key], depth + 1, state, `${path}.${key}`);
      if (child !== undefined) out[key] = child; // 预算截断的键直接丢弃（不写入 undefined 值）
    }
    return out;
  }
  return null; // 不可序列化类型（函数/symbol 等，YAML 理论上不产生）置空
}

// 未识别键警示例：「步骤 "checkout" 含未知字段 "depend_on"（已忽略）」；顶层 label 为空串
function warnUnknownKeys(raw, knownKeys, label, warnings) {
  for (const key of Object.keys(raw)) {
    if (knownKeys.has(key)) continue;
    pushWarning(warnings, `${label}含未知字段 "${key}"（已忽略）`);
  }
}

function sanitizeInput(raw, index, state) {
  if (!isPlainObject(raw)) return raw;
  const input = {};
  const base = `inputs[${index}]`;
  if (raw.name !== undefined) input.name = typeof raw.name === "string" ? raw.name.trim() : raw.name;
  input.type = raw.type === undefined
    ? WORKFLOW_LIMITS.DEFAULT_INPUT_TYPE
    : (typeof raw.type === "string" ? raw.type.trim() : raw.type);
  input.required = raw.required === undefined ? false : raw.required;
  if (raw.default !== undefined) input.default = sanitizeValue(raw.default, 0, state, `${base}.default`);
  return input;
}

function sanitizeStep(raw, index, state) {
  if (!isPlainObject(raw)) return raw;
  const warnings = state.warnings;
  const step = {};
  const base = `steps[${index}]`;
  const label = typeof raw.id === "string" && raw.id ? `步骤 "${raw.id}"` : `steps[${index}]`;
  warnUnknownKeys(raw, STEP_KNOWN_KEYS, `${label} `, warnings);
  if (raw.id !== undefined) step.id = typeof raw.id === "string" ? raw.id.trim() : raw.id;
  if (raw.name !== undefined) step.name = takeText(raw.name, WORKFLOW_LIMITS.STEP_NAME_MAX, `${base}.name`, warnings, { trim: true });
  if (raw.tool !== undefined) step.tool = typeof raw.tool === "string" ? raw.tool.trim() : raw.tool;
  if (raw.args !== undefined) {
    if (isPlainObject(raw.args)) {
      const args = sanitizeValue(raw.args, 0, state, `${base}.args`);
      if (args !== undefined) step.args = args; // 预算耗尽时整个 args 置空（丢弃该键）
    } else {
      step.args = raw.args;
    }
  }
  if (raw.depends_on !== undefined) {
    step.depends_on = Array.isArray(raw.depends_on)
      ? raw.depends_on.map((dep) => (typeof dep === "string" ? dep.trim() : dep))
      : raw.depends_on;
  }
  if (raw.condition !== undefined) step.condition = raw.condition;
  if (raw.iterate !== undefined) step.iterate = raw.iterate;
  step.on_failure = raw.on_failure === undefined
    ? WORKFLOW_LIMITS.DEFAULT_ON_FAILURE
    : (typeof raw.on_failure === "string" ? raw.on_failure.trim() : raw.on_failure);
  if (raw.retry !== undefined) step.retry = raw.retry;
  if (raw.timeout !== undefined) step.timeout = raw.timeout;
  // name 缺省 = id
  if (step.name === undefined && typeof step.id === "string" && step.id) step.name = step.id;
  return step;
}

// 净化后的白名单对象：未识别字段丢弃并记 warning；超长自由文本截断并记入 definition.warnings[]。
// 注意：标识类字段（name/id/tool/枚举）不做截断，交由 validateDefinition 明确报错。
function sanitizeDefinition(raw) {
  const state = { nodes: 0, budgetExceeded: false, warnings: [] };
  const warnings = state.warnings;
  const def = {};
  warnUnknownKeys(raw, DEFINITION_KNOWN_KEYS, "", warnings);
  if (raw.name !== undefined) def.name = takeText(raw.name, WORKFLOW_LIMITS.NAME_MAX, "name", warnings, { trim: true });
  if (raw.description !== undefined) {
    def.description = takeText(raw.description, WORKFLOW_LIMITS.DESCRIPTION_MAX, "description", warnings, { trim: true });
  }
  if (raw.version !== undefined) {
    const v = typeof raw.version === "number" ? String(raw.version) : raw.version;
    def.version = takeText(v, WORKFLOW_LIMITS.VERSION_MAX, "version", warnings, { trim: true });
  }
  def.trigger = raw.trigger === undefined
    ? WORKFLOW_LIMITS.DEFAULT_TRIGGER
    : (typeof raw.trigger === "string" ? raw.trigger.trim() : raw.trigger);
  if (raw.schedule !== undefined) {
    def.schedule = typeof raw.schedule === "string" ? raw.schedule.trim() : raw.schedule;
    if (def.trigger !== "cron") pushWarning(warnings, "trigger 非 cron 时 schedule 将被忽略");
  }
  if (raw.inputs !== undefined) {
    def.inputs = Array.isArray(raw.inputs) ? raw.inputs.map((item, i) => sanitizeInput(item, i, state)) : raw.inputs;
  }
  if (raw.steps !== undefined) {
    def.steps = Array.isArray(raw.steps) ? raw.steps.map((item, i) => sanitizeStep(item, i, state)) : raw.steps;
  }
  def.warnings = warnings;
  return def;
}

// ===== 模板语法（校验用）：提取 {{path}} 表达式 =====

function extractTemplateExpressions(text) {
  const expressions = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{{", i);
    if (open === -1) break;
    const close = text.indexOf("}}", open + 2);
    if (close === -1) return { expressions, error: "「{{」缺少配对的「}}」" };
    const inner = text.slice(open + 2, close).trim();
    if (!TEMPLATE_PATH_RE.test(inner)) {
      return { expressions, error: `占位符「${text.slice(open, close + 2)}」路径非法（需形如 {{inputs.name}}）` };
    }
    expressions.push(inner);
    i = close + 2;
  }
  return { expressions, error: null };
}

// 递归收集值树中的字符串（depth + 节点预算双护栏：越深越不可能被模板引用；预算防自引用环/共享锚点指数放大）。
// counter 在单次收集内共享；validateDefinition 直调（未经 sanitizeDefinition）时同样有界。
function collectStrings(value, out, depth = 0, counter) {
  const state = counter || { nodes: 0 };
  state.nodes += 1;
  if (state.nodes > WORKFLOW_LIMITS.MAX_VALUE_NODES) return;
  if (depth > WORKFLOW_LIMITS.MAX_VALUE_DEPTH) return;
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1, state);
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) collectStrings(value[key], out, depth + 1, state);
  }
}

// ===== Schema 校验 =====

function validateDefinition(definition) {
  const errors = [];
  if (!isPlainObject(definition)) return { ok: false, errors: ["definition 必须是对象"] };

  // name
  if (definition.name === undefined || definition.name === null) errors.push("缺少必填字段 name");
  else if (typeof definition.name !== "string") errors.push("name 必须是字符串");
  else if (!definition.name.trim()) errors.push("name 不能为空");
  else if (definition.name.length > WORKFLOW_LIMITS.NAME_MAX) {
    errors.push(`name 长度不能超过 ${WORKFLOW_LIMITS.NAME_MAX}（当前 ${definition.name.length}）`);
  }

  // description / version
  if (definition.description !== undefined) {
    if (typeof definition.description !== "string") errors.push("description 必须是字符串");
    else if (definition.description.length > WORKFLOW_LIMITS.DESCRIPTION_MAX) {
      errors.push(`description 长度不能超过 ${WORKFLOW_LIMITS.DESCRIPTION_MAX}`);
    }
  }
  if (definition.version !== undefined) {
    if (typeof definition.version !== "number" && typeof definition.version !== "string") {
      errors.push("version 必须是数字或字符串");
    } else if (String(definition.version).length > WORKFLOW_LIMITS.VERSION_MAX) {
      errors.push(`version 长度不能超过 ${WORKFLOW_LIMITS.VERSION_MAX} 个字符`);
    }
  }

  // trigger / schedule
  const trigger = definition.trigger === undefined ? WORKFLOW_LIMITS.DEFAULT_TRIGGER : definition.trigger;
  if (typeof trigger !== "string" || !WORKFLOW_LIMITS.TRIGGERS.includes(trigger)) {
    errors.push(`trigger 必须是 ${WORKFLOW_LIMITS.TRIGGERS.join(" 或 ")}（当前 ${describeValue(definition.trigger)}）`);
  }
  if (definition.schedule !== undefined && typeof definition.schedule !== "string") {
    errors.push("schedule 必须是字符串");
  } else if (trigger === "cron") {
    if (definition.schedule === undefined || !String(definition.schedule).trim()) {
      errors.push("trigger 为 cron 时必须提供非空的 schedule");
    } else {
      const segments = String(definition.schedule).trim().split(/\s+/);
      if (segments.length !== WORKFLOW_LIMITS.SCHEDULE_SEGMENTS) {
        errors.push(`schedule 必须是 ${WORKFLOW_LIMITS.SCHEDULE_SEGMENTS} 段 cron 表达式（当前 ${segments.length} 段）`);
      } else {
        const { parseCron, nextRunTime } = require("./agent-workflow-scheduler.js");
        const parsed = parseCron(definition.schedule);
        if (!parsed.ok) errors.push(`schedule: ${parsed.error}`);
        else if (!nextRunTime(definition.schedule, new Date(2024, 0, 1))) errors.push("schedule 没有可达的执行日期");
      }
    }
  }

  // inputs + 已声明输入名集合
  const inputNames = new Set();
  if (definition.inputs !== undefined) {
    if (!Array.isArray(definition.inputs)) errors.push("inputs 必须是数组");
    else if (definition.inputs.length > WORKFLOW_LIMITS.INPUTS_MAX) {
      errors.push(`inputs 最多 ${WORKFLOW_LIMITS.INPUTS_MAX} 个（当前 ${definition.inputs.length}）`);
    } else {
      definition.inputs.forEach((input, i) => {
        if (!isPlainObject(input)) {
          errors.push(`inputs[${i}] 必须是对象`);
          return;
        }
        if (typeof input.name !== "string" || !INPUT_NAME_RE.test(input.name)) {
          errors.push(`inputs[${i}].name 非法（需匹配 ${INPUT_NAME_RE.source}，当前 ${describeValue(input.name)}）`);
        } else if (inputNames.has(input.name)) {
          errors.push(`inputs 名称重复：“${input.name}”`);
        } else {
          inputNames.add(input.name);
        }
        if (input.type !== undefined && !WORKFLOW_LIMITS.INPUT_TYPES.includes(input.type)) {
          errors.push(`inputs[${i}].type 必须是 ${WORKFLOW_LIMITS.INPUT_TYPES.join("、")}（当前 ${describeValue(input.type)}）`);
        }
        if (input.required !== undefined && typeof input.required !== "boolean") {
          errors.push(`inputs[${i}].required 必须是布尔值`);
        }
      });
    }
  }

  // steps（含 id 结构、逐字段边界、依赖引用、模板语法/显式引用、环检测）
  const stepIds = new Set();
  let stepsUsable = false;
  if (definition.steps === undefined) {
    errors.push("缺少必填字段 steps");
  } else if (!Array.isArray(definition.steps)) {
    errors.push("steps 必须是数组");
  } else if (definition.steps.length < WORKFLOW_LIMITS.STEPS_MIN) {
    errors.push(`steps 至少需要 ${WORKFLOW_LIMITS.STEPS_MIN} 个步骤`);
  } else if (definition.steps.length > WORKFLOW_LIMITS.STEPS_MAX) {
    errors.push(`steps 最多 ${WORKFLOW_LIMITS.STEPS_MAX} 个（当前 ${definition.steps.length}）`);
  } else {
    stepsUsable = true;
    definition.steps.forEach((step, j) => {
      if (!isPlainObject(step)) {
        errors.push(`steps[${j}] 必须是对象`);
        stepsUsable = false;
        return;
      }
      const label = typeof step.id === "string" && step.id ? `步骤 “${step.id}”` : `steps[${j}]`;
      if (typeof step.id !== "string" || !STEP_ID_RE.test(step.id)) {
        errors.push(`steps[${j}].id 非法（需匹配 ${STEP_ID_RE.source}，当前 ${describeValue(step.id)}）`);
        stepsUsable = false;
      } else if (stepIds.has(step.id)) {
        errors.push(`步骤 id 重复：“${step.id}”`);
        stepsUsable = false;
      } else {
        stepIds.add(step.id);
      }
      if (step.name !== undefined) {
        if (typeof step.name !== "string") errors.push(`${label} 的 name 必须是字符串`);
        else if (step.name.length > WORKFLOW_LIMITS.STEP_NAME_MAX) {
          errors.push(`${label} 的 name 长度不能超过 ${WORKFLOW_LIMITS.STEP_NAME_MAX}`);
        }
      }
      if (step.tool === undefined) {
        // 缺失单独报「缺少 tool」，不再输出 JSON.stringify(undefined) 的 "tool undefined"
        const toolLabel = typeof step.id === "string" && step.id ? `步骤 "${step.id}"` : `steps[${j}]`;
        errors.push(`${toolLabel} 缺少 tool`);
      } else if (typeof step.tool !== "string" || !TOOL_STEP_SET.has(step.tool)) {
        errors.push(`${label} 的 tool ${describeValue(step.tool)} 不在白名单内（可用：${TOOL_STEP_WHITELIST.join("、")}）`);
      }
      if (step.args !== undefined && !isPlainObject(step.args)) errors.push(`${label} 的 args 必须是对象`);
      if (step.depends_on !== undefined) {
        if (!Array.isArray(step.depends_on)) {
          errors.push(`${label} 的 depends_on 必须是字符串数组`);
        } else {
          step.depends_on.forEach((dep, k) => {
            if (typeof dep !== "string") errors.push(`${label} 的 depends_on[${k}] 必须是字符串`);
          });
        }
      }
      if (step.condition !== undefined && typeof step.condition !== "string") errors.push(`${label} 的 condition 必须是字符串`);
      if (step.iterate !== undefined && typeof step.iterate !== "string") errors.push(`${label} 的 iterate 必须是字符串`);
      if (step.on_failure !== undefined && !WORKFLOW_LIMITS.ON_FAILURE.includes(step.on_failure)) {
        errors.push(`${label} 的 on_failure 必须是 stop、retry 或 skip（当前 ${describeValue(step.on_failure)}）`);
      }
      if (step.retry !== undefined && !(Number.isInteger(step.retry) && step.retry >= 0 && step.retry <= WORKFLOW_LIMITS.RETRY_MAX)) {
        errors.push(`${label} 的 retry 必须是 0..${WORKFLOW_LIMITS.RETRY_MAX} 的整数（当前 ${describeValue(step.retry)}）`);
      }
      if (step.timeout !== undefined && !(Number.isInteger(step.timeout) && step.timeout >= 1 && step.timeout <= WORKFLOW_LIMITS.TIMEOUT_MAX)) {
        errors.push(`${label} 的 timeout 必须是 1..${WORKFLOW_LIMITS.TIMEOUT_MAX} 之间的整数毫秒（当前 ${describeValue(step.timeout)}）`);
      }
    });
  }

  if (stepsUsable) {
    // 依赖引用存在性（自引用由环检测报“存在循环依赖”）
    for (const step of definition.steps) {
      for (const dep of getStepDependencies(definition, step.id)) {
        if (!stepIds.has(dep)) errors.push(`步骤 “${step.id}” 依赖的步骤 “${dep}” 不存在`);
      }
    }
    // 模板语法 + {{inputs.<name>}} / {{steps.<id>.output...}} 显式引用存在性
    for (const step of definition.steps) {
      const label = `步骤 “${step.id}”`;
      const sources = [];
      if (typeof step.condition === "string") sources.push({ text: step.condition, field: "condition" });
      if (typeof step.iterate === "string") sources.push({ text: step.iterate, field: "iterate" });
      if (isPlainObject(step.args)) {
        const argStrings = [];
        collectStrings(step.args, argStrings);
        for (const text of argStrings) sources.push({ text, field: "args" });
      }
      for (const source of sources) {
        const { expressions, error } = extractTemplateExpressions(source.text);
        if (error) {
          errors.push(`${label} 的 ${source.field} 模板语法错误：${error}`);
          continue;
        }
        for (const expr of expressions) {
          const segments = expr.split(".");
          if (segments[0] === "inputs" && segments.length > 1 && !inputNames.has(segments[1])) {
            errors.push(`${label} 引用了未定义的输入 “${segments[1]}”（{{${expr}}}）`);
          }
          if (segments[0] === "steps" && segments.length > 1 && !stepIds.has(segments[1])) {
            errors.push(`${label} 引用了不存在的步骤 “${segments[1]}”（{{${expr}}}）`);
          }
        }
      }
    }
    // 环检测（含 depends_on 自引用）
    const topo = topoSortSteps(definition);
    if (!topo.ok) errors.push(topo.error);
  }

  return { ok: errors.length === 0, errors };
}

// ===== 依赖与拓扑排序（Kahn；同层按原数组序，顺序稳定） =====

function getStepDependencies(definition, stepId) {
  const steps = definition && Array.isArray(definition.steps) ? definition.steps : [];
  const step = steps.find((item) => isPlainObject(item) && item.id === stepId);
  if (!step || !Array.isArray(step.depends_on)) return [];
  const out = [];
  for (const dep of step.depends_on) {
    if (typeof dep === "string" && !out.includes(dep)) out.push(dep);
  }
  return out;
}

// 在未完成节点中沿依赖反向找到一个环，返回环成员（首尾同节点，如 ["a","b","a"]）
function findDependencyCycle(depMap, remainingIds) {
  const remaining = new Set(remainingIds);
  const start = remainingIds[0];
  const path = [start];
  const inPath = new Set([start]);
  let current = start;
  for (;;) {
    // 无环时 Kahn 必已推进：remaining 中每个节点必有至少一个仍留在 remaining 的依赖
    const deps = (depMap.get(current) || []).filter((dep) => remaining.has(dep));
    const next = deps[0];
    if (inPath.has(next)) {
      return [...path.slice(path.indexOf(next)), next];
    }
    path.push(next);
    inPath.add(next);
    current = next;
  }
}

// 未知依赖（引用不存在的步骤）在排序时忽略——引用存在性由 validateDefinition 负责报错
function topoSortSteps(definition) {
  const steps = definition && Array.isArray(definition.steps) ? definition.steps : [];
  const seen = new Set();
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const id = isPlainObject(step) && typeof step.id === "string" ? step.id : "";
    if (!id) return { ok: false, error: `步骤 ${i} 缺少有效 id` };
    if (seen.has(id)) return { ok: false, error: `步骤 id 重复：“${id}”` };
    seen.add(id);
  }
  const idSet = new Set(seen);
  const depMap = new Map();
  for (const step of steps) {
    const deps = [];
    const raw = Array.isArray(step.depends_on) ? step.depends_on : [];
    for (const dep of raw) {
      if (typeof dep === "string" && idSet.has(dep) && !deps.includes(dep)) deps.push(dep);
    }
    depMap.set(step.id, deps);
  }
  const done = new Set();
  const order = [];
  while (order.length < steps.length) {
    let picked = null;
    for (const step of steps) {
      if (done.has(step.id)) continue;
      if (depMap.get(step.id).every((dep) => done.has(dep))) {
        picked = step;
        break;
      }
    }
    if (!picked) {
      const remaining = steps.filter((step) => !done.has(step.id)).map((step) => step.id);
      const cycle = findDependencyCycle(depMap, remaining);
      return { ok: false, error: `存在循环依赖：${cycle.join(" → ")}` };
    }
    done.add(picked.id);
    order.push(picked);
  }
  return { ok: true, order };
}

// ===== 模板渲染（{{path.to.key}} 白名单替换；不执行表达式） =====

// 扁平点路径查找：先精确命中 ctx 键（如 "steps.a.output"），再按最长前缀向值内部逐段遍历
function lookupPath(ctx, path) {
  if (!ctx || typeof ctx !== "object") return { found: false };
  const segments = path.split(".");
  for (let take = segments.length; take >= 1; take -= 1) {
    const prefix = segments.slice(0, take).join(".");
    if (!Object.prototype.hasOwnProperty.call(ctx, prefix)) continue;
    let value = ctx[prefix];
    let ok = true;
    for (let i = take; i < segments.length; i += 1) {
      const seg = segments[i];
      if (value !== null && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, seg)) {
        value = value[seg];
      } else {
        ok = false;
        break;
      }
    }
    if (!ok || value === undefined) return { found: false };
    return { found: true, value };
  }
  return { found: false };
}

// 字符串原样；数字/布尔 String；对象/数组 JSON.stringify（数组整体序列化，不做索引展开）
function formatTemplateValue(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const json = JSON.stringify(value);
    return json === undefined ? "" : json;
  } catch {
    return "";
  }
}

// 未命中/非法占位符：保留原文并记入 missing；「{{」未闭合不抛错（保留剩余原文 + 记入 missing）
function renderTemplate(text, ctx) {
  if (typeof text !== "string") return { text, missing: [] };
  const missing = [];
  let out = "";
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{{", i);
    if (open === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, open);
    const close = text.indexOf("}}", open + 2);
    if (close === -1) {
      const tail = text.slice(open);
      out += tail;
      missing.push(tail);
      break;
    }
    const rawPlaceholder = text.slice(open, close + 2);
    const inner = text.slice(open + 2, close).trim();
    if (TEMPLATE_PATH_RE.test(inner)) {
      const hit = lookupPath(ctx, inner);
      if (hit.found) {
        out += formatTemplateValue(hit.value);
      } else {
        out += rawPlaceholder;
        missing.push(inner);
      }
    } else {
      out += rawPlaceholder;
      missing.push(inner || rawPlaceholder);
    }
    i = close + 2;
  }
  return { text: out, missing };
}

// ({inputs, stepOutputs}) → 扁平点路径上下文：{"inputs.x": v, "steps.<id>.output": out}
// 数组仅整体 JSON.stringify（renderTemplate 处理），不做索引展开
function buildTemplateContext({ inputs, stepOutputs } = {}) {
  const ctx = {};
  if (isPlainObject(inputs)) {
    for (const key of Object.keys(inputs)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      ctx[`inputs.${key}`] = inputs[key];
    }
  }
  if (isPlainObject(stepOutputs)) {
    for (const key of Object.keys(stepOutputs)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      ctx[`steps.${key}.output`] = stepOutputs[key];
    }
  }
  return ctx;
}

// ===== YAML 解析入口 =====

function fail(error, errors) {
  return { ok: false, error, errors: errors || [error] };
}

function parseWorkflowYaml(content) {
  if (typeof content !== "string") return fail("工作流 YAML 内容必须是字符串");
  if (!content.trim()) return fail("YAML 解析失败：内容为空");
  try {
    let raw;
    try {
      raw = yaml.load(content);
    } catch (err) {
      const message = err && err.message ? String(err.message).split("\n")[0] : String(err);
      return fail(`YAML 解析失败：${message}`);
    }
    if (!isPlainObject(raw)) return fail("YAML 顶层必须是对象映射（含 name/steps）");
    const definition = sanitizeDefinition(raw);
    const check = validateDefinition(definition);
    if (!check.ok) return fail(check.errors.join("；"), check.errors);
    return { ok: true, definition };
  } catch (err) {
    // 外层兜底：净化/校验环节任何意外抛出（如锚点构造触发的 TypeError/RangeError）一律安全失败，
    // 返回结构与既有失败形态一致（fail()），绝不向调用方原样上抛；错误消息经 describeValue 有界化。
    const detail = err && err.message ? err.message : err;
    return fail(`工作流定义处理失败：${describeValue(detail)}`);
  }
}

module.exports = {
  TOOL_STEP_WHITELIST,
  parseWorkflowYaml,
  validateDefinition,
  getStepDependencies,
  topoSortSteps,
  renderTemplate,
  buildTemplateContext,
  WORKFLOW_LIMITS
};
