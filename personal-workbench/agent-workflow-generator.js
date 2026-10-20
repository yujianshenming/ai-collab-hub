// ============ P4 工作流 AI 生成器（W5）：需求/对话 → LLM 非流式生成 → JSON 容错提取 → YAML 校验闭环 ============
// 主进程 require 使用（llm 客户端注入）；无网络/无 DOM/无 Electron 依赖，node:test 可用 fake client 独立测试。
// 依赖 agent-workflow-definition.js：TOOL_STEP_WHITELIST 注入提示词文本；parseWorkflowYaml 校验 AI 产物
// （唯一校验口径，本模块不重复实现 schema 校验）。
// 纪律：生成物只校验、不自动修复——不合法时如实返回 { ok:false, error, errors }，
// 由 W6 展示错误让用户/模型重试（修复路径留给后续迭代）。
// 未实现：optimizeWorkflow（P4 计划书中的「优化建议」能力）本期不做；需要优化时复用
// 「重新生成 + 回灌校验错误」路径，而不是本地自动改写模型产物。
"use strict";

const { TOOL_STEP_WHITELIST, parseWorkflowYaml } = require("./agent-workflow-definition.js");

// ===== 上限常量（任务规格锁定值；测试硬编码对照） =====
const REQUIREMENT_MAX = 8000; // requirement 文本截断（字符）
const CONVERSATION_RECENT_MAX = 30; // 对话摘要取最近 N 条消息
const MESSAGE_CONTENT_MAX = 2000; // 对话摘要每条 content 截断（字符）
const SUMMARY_OPTION_MAX = 8000; // 调用方传入的 summary 选项截断（输入净化，与 requirement 同口径）
const MAX_TOKENS = 4096; // 生成输出上限（完整 YAML + JSON 包装需要余量）
const TIMEOUT_MS = 90000; // 非流式生成超时（比客户端默认 60s 宽裕）
const JSON_FIELDS = ["name", "description", "yaml", "explanation"];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ===== 围栏剥离（```json / ```yaml / ```） =====

// 无围栏时原样返回（保证 yaml「原样」语义：不 trim、不改动）；
// 有围栏时剥首尾围栏行并 trim（模型把 YAML 包进围栏的容错路径）。
function stripMarkdownFences(text) {
  if (typeof text !== "string") return "";
  if (!text.includes("```")) return text;
  return text
    .trim()
    .replace(/^```[A-Za-z0-9_-]*[ \t]*\r?\n?/, "")
    .replace(/\r?\n?[ \t]*```[ \t]*$/, "")
    .trim();
}

// ===== JSON 对象截取（括号配对扫描） =====

// 从第一个 `{` 起做深度扫描，字符串内的括号不计（含转义处理）；
// 返回首个配对平衡的 JSON 对象子串（即深度回到 0 处），找不到返回 null。
function findFirstJsonObject(text) {
  if (typeof text !== "string") return null;
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") {
      inString = true;
      continue;
    }
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * 纯函数：从模型原始输出中容错提取工作流 JSON。
 * 流程：剥围栏 → 首个 `{` 到配对 `}` 截取 → JSON.parse → 四字段类型校验 → yaml 字段残留围栏再剥一次。
 * @param {string} content 模型返回的原始文本
 * @returns {{ ok: true, payload: { name: string, description: string, yaml: string, explanation: string } } | { ok: false, error: string }}
 */
function extractWorkflowJson(content) {
  if (typeof content !== "string" || !content.trim()) {
    return { ok: false, error: "模型返回了空内容" };
  }
  const jsonText = findFirstJsonObject(stripMarkdownFences(content));
  if (!jsonText) return { ok: false, error: "无法从模型返回中提取 JSON 对象" };
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "无法解析模型返回的 JSON" };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: "模型返回的 JSON 必须是对象" };
  // 四个字段均须为字符串（类型校验；缺哪个报哪个）
  const missing = JSON_FIELDS.filter((field) => typeof parsed[field] !== "string");
  if (missing.length) {
    return { ok: false, error: `模型返回的 JSON 缺少字符串字段：${missing.join("、")}` };
  }
  return {
    ok: true,
    payload: {
      name: parsed.name,
      description: parsed.description,
      yaml: stripMarkdownFences(parsed.yaml), // yaml 字段内允许围栏残留：再剥一次
      explanation: parsed.explanation
    }
  };
}

// ===== 提示词构建（纯函数） =====

// 迷你示例：仅示范输出形状。测试会解析这两行示例并跑 parseWorkflowYaml 自检，防止示例本身教坏模型。
const PROMPT_EXAMPLES = [
  {
    name: "检查仓库状态",
    description: "查看当前分支状态与未提交的改动",
    yaml: "name: 检查仓库状态\nsteps:\n  - id: status\n    tool: git_status\n  - id: diff\n    tool: git_diff\n    depends_on: [status]\n    on_failure: skip",
    explanation: "两步：先查看仓库状态，再查看差异；diff 失败时跳过。"
  },
  {
    name: "按文件生成报告",
    description: "读取输入指定的文件并由 AI 汇总要点",
    yaml: "name: 按文件生成报告\ninputs:\n  - name: file_path\n    type: string\n    required: true\nsteps:\n  - id: read\n    tool: read_file\n    args:\n      path: \"{{inputs.file_path}}\"\n  - id: report\n    tool: workflow_ai_prompt\n    depends_on: [read]\n    args:\n      prompt: \"请汇总以下内容：{{steps.read.output}}\"",
    explanation: "先读取输入指定的文件，再让 AI 汇总要点。"
  }
];

function buildSystemPrompt() {
  return [
    "你是工作流 YAML 生成器。根据用户给出的需求或对话摘要，生成一个可执行的工作流定义。",
    "",
    "输出要求（必须严格遵守）：",
    "1. 只输出单个 JSON 对象，不得包含任何解释性文字、前后缀或 markdown 代码围栏。",
    "2. JSON 对象必须包含四个字符串字段：name（工作流名称）、description（一句话描述）、yaml（完整工作流 YAML 文本）、explanation（生成结果说明）。",
    "3. yaml 字段内是完整的工作流 YAML：顶层必须包含 name 与 steps；inputs 可选。",
    "4. steps 数组中每一项必须包含 id（小写字母开头，可含数字、下划线、连字符）与 tool；步骤可选字段：name、args、depends_on、condition、iterate、on_failure、retry、timeout。",
    `5. steps[].tool 只能取以下白名单中的一个，不得使用白名单之外的工具：${TOOL_STEP_WHITELIST.join("、")}。`,
    "6. 变量模板只允许 {{inputs.输入名}} 与 {{steps.步骤id.output}} 两种形式；引用必须真实存在（inputs 必须先声明，steps 引用必须指向已定义的步骤 id）。",
    "7. on_failure 取值 stop/retry/skip；retry 为 0..3 的整数（与 on_failure: retry 搭配）；timeout 为 1..600000 的整数毫秒。",
    "8. depends_on 依赖必须无环；name 与 description 使用简洁的中文。",
    "",
    "示例一（仅示范输出形状，实际按用户需求生成）：",
    JSON.stringify(PROMPT_EXAMPLES[0]),
    "",
    "示例二（含 inputs 与 AI 步骤）：",
    JSON.stringify(PROMPT_EXAMPLES[1])
  ].join("\n");
}

/**
 * 纯函数：构建生成请求的 messages（OpenAI 形状，非流式）。
 * requirement 优先（需求路径，user 含「任务需求」小节）；否则用 summary（对话摘要路径，user 含「对话摘要」小节）。
 * @param {{ requirement?: string, summary?: string }} [input]
 * @returns {Array<{ role: string, content: string }>} [system, user]
 */
function buildGenerateMessages(input) {
  const source = input && typeof input === "object" ? input : {};
  const requirementText = typeof source.requirement === "string" ? source.requirement.trim() : "";
  const summaryText = typeof source.summary === "string" ? source.summary.trim() : "";
  const userContent = requirementText
    ? `请根据以下需求生成工作流 YAML。\n\n【任务需求】\n${requirementText}`
    : `请根据以下对话摘要生成工作流 YAML。\n\n【对话摘要】\n${summaryText}`;
  return [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: userContent }
  ];
}

// ===== 输入净化 =====

// 对话 → 摘要文本：取最近 ≤30 条，每条 content ≤2000 字符，组装为「role: text」行。
// 无字符串 content（空/非字符串）的消息跳过（拿不到可用文本）。
function buildConversationText(messages) {
  const recent = messages.slice(-CONVERSATION_RECENT_MAX);
  const lines = [];
  for (const message of recent) {
    const role = message && typeof message.role === "string" && message.role.trim() ? message.role.trim() : "unknown";
    const raw = message && typeof message.content === "string" ? message.content : "";
    const content = raw.length > MESSAGE_CONTENT_MAX ? raw.slice(0, MESSAGE_CONTENT_MAX) : raw;
    if (!content.trim()) continue;
    lines.push(`${role}: ${content}`);
  }
  return lines.join("\n");
}

// ===== 校验（防御性兜底） =====

// 防御性兜底：parseWorkflowYaml 理论上有界安全（锚点环/指数展开已在 W1 层加固），
// 若未来任何解析/验证路径意外抛出，这里转为 { ok:false, errors } 结构，绝不向生成主流程/UI 原样上抛。
function safeParseWorkflowYaml(yamlContent) {
  try {
    return parseWorkflowYaml(yamlContent);
  } catch (error) {
    const message = `工作流 YAML 处理失败：${String((error && error.message) || error).slice(0, 160)}`;
    return { ok: false, error: message, errors: [message] };
  }
}

// ===== 生成器工厂 =====

/**
 * @param {{ client: { chatCompletion: Function }, getModel: () => string }} deps
 *   client：llm 客户端（非流式 chatCompletion）；
 *   getModel：返回会话/默认模型名（非空由调用方保证，生成器不做兜底模型）。
 */
function createWorkflowGenerator({ client, getModel } = {}) {
  if (!client || typeof client.chatCompletion !== "function") {
    throw new Error("agent-workflow-generator: 需要提供 client.chatCompletion");
  }
  if (typeof getModel !== "function") {
    throw new Error("agent-workflow-generator: 需要提供 getModel 函数");
  }

  // 单次生成：调用 client → 空内容判定 → JSON 容错提取 → parseWorkflowYaml 校验闭环。
  // 失败一律如实返回（网络错误透传，校验失败带 errors），不自动修复。
  async function requestGeneration(messages, options = {}) {
    const signal = options && typeof options === "object" ? options.signal : undefined;
    let model = "";
    try {
      model = getModel();
    } catch (error) {
      return { ok: false, error: `获取模型失败：${error?.message || String(error)}` };
    }
    let result;
    try {
      result = await client.chatCompletion({ model, messages, maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS, signal });
    } catch (error) {
      return { ok: false, error: `模型请求失败：${error?.message || String(error)}` };
    }
    if (!result || result.ok !== true) {
      const failure = {
        ok: false,
        error: result && typeof result.error === "string" && result.error ? result.error : "模型请求失败"
      };
      if (result && result.cancelled === true) failure.cancelled = true; // 如实透传取消状态（与 agent-runtime 口径一致）
      return failure;
    }
    const content = typeof result.content === "string" ? result.content : "";
    if (!content.trim()) return { ok: false, error: "模型返回了空内容" };
    const extracted = extractWorkflowJson(content);
    if (!extracted.ok) return { ok: false, error: extracted.error };
    const check = parseWorkflowYaml(extracted.payload.yaml);
    if (!check.ok) {
      // 不合法不自动修复：原样带出校验错误，由 W6 展示后重试
      return { ok: false, error: "生成的 YAML 未通过校验", errors: check.errors };
    }
    return {
      ok: true,
      yaml: extracted.payload.yaml, // 原样返回提取到的 YAML 文本（不回写为序列化结果）
      explanation: extracted.payload.explanation,
      confidence: "high", // 通过本地校验即 high；low 预留给后续「带修复/重试的降级路径」
      valid: true,
      errors: [],
      warnings: check.definition.warnings
    };
  }

  /**
   * 从一段需求文本生成工作流。requirement 超长截断 8000 字符。
   * @returns {Promise<{ ok: true, yaml, explanation, confidence, valid, errors, warnings } | { ok: false, error, errors?, cancelled? }>}
   */
  async function generateFromRequirement(requirement, options = {}) {
    if (typeof requirement !== "string" || !requirement.trim()) {
      return { ok: false, error: "需求不能为空" };
    }
    const text = requirement.length > REQUIREMENT_MAX ? requirement.slice(0, REQUIREMENT_MAX) : requirement;
    return requestGeneration(buildGenerateMessages({ requirement: text }), options);
  }

  /**
   * 从对话历史生成工作流：取最近 ≤30 条、每条 content ≤2000 字符做摘要；
   * options.summary（可选，≤8000 字符）为调用方提供的补充摘要，与最近对话合并进「对话摘要」小节。
   * @returns {Promise<{ ok: true, yaml, explanation, confidence, valid, errors, warnings } | { ok: false, error, errors?, cancelled? }>}
   */
  async function generateFromConversation(messages, options = {}) {
    if (!Array.isArray(messages)) {
      return { ok: false, error: "messages 必须是数组" };
    }
    const opts = options && typeof options === "object" ? options : {};
    const providedSummary = typeof opts.summary === "string"
      ? opts.summary.trim().slice(0, SUMMARY_OPTION_MAX)
      : "";
    const conversationText = buildConversationText(messages);
    const parts = [];
    if (providedSummary) parts.push(providedSummary);
    if (conversationText) parts.push(conversationText);
    const summary = parts.join("\n\n");
    if (!summary.trim()) return { ok: false, error: "没有可用于生成工作流的对话内容" };
    return requestGeneration(buildGenerateMessages({ summary }), opts);
  }

  // parse + validate 包装：任何输入（含非字符串）都返回 { valid, errors, warnings }，不抛错。
  function validateGenerated(yamlContent) {
    const result = parseWorkflowYaml(yamlContent);
    if (result.ok) {
      return { valid: true, errors: [], warnings: result.definition.warnings };
    }
    return {
      valid: false,
      errors: Array.isArray(result.errors) && result.errors.length
        ? result.errors
        : [String(result.error || "生成的 YAML 未通过校验")],
      warnings: []
    };
  }

  return { generateFromRequirement, generateFromConversation, validateGenerated };
}

module.exports = {
  createWorkflowGenerator,
  buildGenerateMessages,
  extractWorkflowJson
};
