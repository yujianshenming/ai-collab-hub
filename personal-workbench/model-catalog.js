// ============ 模型目录纯逻辑（P1）：清洗/去重/归并/分类/排序/构建 ============
// 双端加载：主进程 require；本模块无网络/无 DOM 依赖，可被 node:test 独立测试。
"use strict";

const { sanitizeModelId, LLM_MODEL_REGISTRY } = require("./llm-model-registry.js");

const JUNK_BLOCKLIST = ["completions", "jmJkd995Dc", "bAaKoaWcvE3"];

// ============ 工具调用实测标注（W0，规格 C.1）============
// 公司网关实测结论：verified ⭐（完美支持且一级推荐）/ supported ✓ / unsupported ⚠（不支持/不稳定，不建议工具调用）。
// 匹配规则：与归并后的模型 id（kebab 形式）做大小写不敏感精确比较；空格显示名不参与匹配。
const TOOL_SUPPORT_VERIFIED = ["claude-sonnet-4-6", "claude-opus-4-8", "gpt-5.4", "gpt-4o"];
const TOOL_SUPPORT_SUPPORTED = ["gemini-2.5-pro", "deepseek-v4-pro", "qwen3.7-max", "qwen3.5-plus", "Doubao-pro-128k", "kimi-k2.6", "glm-5"];
const TOOL_SUPPORT_UNSUPPORTED = ["gpt-6-sol", "gpt-6.1-sol", "gemini-2.0-flash"];

const TOOL_SUPPORT_BY_ID = new Map([
  ...TOOL_SUPPORT_VERIFIED.map((id) => [id.toLowerCase(), "verified"]),
  ...TOOL_SUPPORT_SUPPORTED.map((id) => [id.toLowerCase(), "supported"]),
  ...TOOL_SUPPORT_UNSUPPORTED.map((id) => [id.toLowerCase(), "unsupported"])
]);

// 未在表内（含 undefined/空串）返回 ""，renderer 据此不渲染标记
function resolveToolSupport(id) {
  return TOOL_SUPPORT_BY_ID.get(String(id || "").toLowerCase()) || "";
}

// 有序规则表：先判非对话类，再判对话家族；test 用名称小写匹配
const FAMILY_RULES = [
  { key: "embedding", label: "向量检索 / 重排", kind: "non-chat", test: (s) => /embedding|rerank|^baichuan-text/.test(s) },
  { key: "image", label: "图像生成 / 编辑", kind: "non-chat", test: (s) => /gpt-image|image-preview|image-edit|seedream|dall-e|stable-diffusion|cogview|jimeng|(^|[^a-z])wan[0-9x.]*|wanx|high_aes|i2i|qwen-image/.test(s) },
  { key: "audio", label: "语音识别 / 合成", kind: "non-chat", test: (s) => /voice|tts|paraformer|speech|cosyvoice|qwen-audio|asr/.test(s) },
  { key: "tool", label: "翻译 / OCR / 工具", kind: "non-chat", test: (s) => /translate|ocr|pdf-to-markdown/.test(s) },
  { key: "claude", label: "Claude", kind: "chat", test: (s) => /^claude(?:[\s-]|$)/.test(s) },
  { key: "openai", label: "GPT / OpenAI / MaaS", kind: "chat", test: (s) => /^gpt|(^|[\s-])o[1-4](?:[\s-]|$)|^maas|chatgpt|\bmaas\b/.test(s) },
  { key: "gemini", label: "Gemini", kind: "chat", test: (s) => /gemini/.test(s) },
  { key: "deepseek", label: "DeepSeek", kind: "chat", test: (s) => /deepseek/.test(s) },
  { key: "qwen", label: "通义千问", kind: "chat", test: (s) => /qwen|qwq|qvq/.test(s) },
  { key: "doubao", label: "豆包 / 火山", kind: "chat", test: (s) => /doubao|spark/.test(s) },
  { key: "kimi", label: "Kimi / Moonshot", kind: "chat", test: (s) => /kimi|moonshot/.test(s) },
  { key: "glm", label: "GLM / 智谱", kind: "chat", test: (s) => /glm|chatglm/.test(s) },
  { key: "other", label: "其他 / 历史", kind: "chat", test: () => true }
];

// 显示名兼容：sanitizeModelId 仅放行无空格 ID；/models 实测含 "Claude Opus 4.6" 等显示名条目，
// 目录需保留其参与归并，故在其拒绝后按「同字符集 + 空格」兜底放行（仍拒绝控制字符等注入杂质）。
function sanitizeDisplayName(value) {
  if (typeof value !== "string") return "";
  const name = value.trim();
  if (!name || name.length > 120) return "";
  return /^[A-Za-z0-9][\w.\-:/ ]*$/.test(name) ? name : "";
}

function normalizeCatalogIds(rawIds) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawIds) ? rawIds : []) {
    const id = sanitizeModelId(raw) || sanitizeDisplayName(raw);
    if (!id) continue;
    if (JUNK_BLOCKLIST.includes(id)) continue;
    const lower = id.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(id);
  }
  return out;
}

// 归一键：小写 + 空格/点号/下划线归一为连字符（如 "Claude Opus 4.6" → "claude-opus-4-6"）
function aliasKey(id) {
  return String(id).toLowerCase().replace(/[\s._]+/g, "-").replace(/-+/g, "-");
}

// 显示名与 ID 归并：键相同合并；优先无空格形式作 id，含空格原名作 displayName
function mergeDisplayAliases(ids) {
  const groups = new Map();
  for (const id of ids) {
    const key = aliasKey(id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }
  const out = [];
  for (const members of groups.values()) {
    if (members.length === 1) {
      out.push({ id: members[0] });
      continue;
    }
    const kebab = members.find((m) => !/\s/.test(m)) || members[0];
    const spaced = members.find((m) => /\s/.test(m) && m !== kebab) || "";
    out.push(spaced ? { id: kebab, displayName: spaced } : { id: kebab });
  }
  return out;
}

function classifyFamily(id) {
  const s = String(id).toLowerCase();
  for (const rule of FAMILY_RULES) {
    if (rule.test(s)) return { key: rule.key, label: rule.label, kind: rule.kind };
  }
  return { key: "other", label: "其他 / 历史", kind: "chat" };
}

// 版本键：数字段（非日期）降序 + 日期段降序 + 名称升序。
// 日期段判定：≥6 位数字（yymmdd 等）直接取数值；4 位且前两位在 01-12（mmdd 风格快照）也按日期。
function parseVersionKey(id) {
  const groups = String(id).match(/\d+/g) || [];
  const version = [];
  let dateToken = 0;
  for (const g of groups) {
    const monthish = g.length === 4 && Number(g.slice(0, 2)) >= 1 && Number(g.slice(0, 2)) <= 12;
    if (g.length >= 6) {
      dateToken = Math.max(dateToken, Number(g.slice(0, 8)) || 0);
    } else if (monthish) {
      dateToken = Math.max(dateToken, Number(g) || 0);
    } else {
      version.push(Number(g));
    }
  }
  return { version: version.slice(0, 4), dateToken };
}

function compareModels(a, b) {
  const ka = parseVersionKey(a.id || a);
  const kb = parseVersionKey(b.id || b);
  const len = Math.max(ka.version.length, kb.version.length);
  for (let i = 0; i < len; i += 1) {
    const va = ka.version[i] || 0;
    const vb = kb.version[i] || 0;
    if (va !== vb) return vb - va;
  }
  if (ka.dateToken !== kb.dateToken) return kb.dateToken - ka.dateToken;
  return String(a.id || a).localeCompare(String(b.id || b));
}

// 目录对象：{ fetchedAt, total, families:[{key,label,kind,models:[{id,displayName?,toolSupport}]}] }
// toolSupport："verified" | "supported" | "unsupported" | ""（未知，不渲染标记）
function buildCatalog(rawIds, { fetchedAt = null } = {}) {
  const merged = mergeDisplayAliases(normalizeCatalogIds(rawIds));
  const byFamily = new Map();
  for (const model of merged) {
    const entry = { ...model, toolSupport: resolveToolSupport(model.id) };
    const family = classifyFamily(entry.id);
    if (!byFamily.has(family.key)) byFamily.set(family.key, { ...family, models: [] });
    byFamily.get(family.key).models.push(entry);
  }
  const families = [...byFamily.values()];
  for (const family of families) family.models.sort(compareModels);
  families.sort((a, b) => (a.kind === b.kind ? b.models.length - a.models.length : a.kind === "chat" ? -1 : 1));
  const total = families.reduce((sum, f) => sum + f.models.length, 0);
  return { fetchedAt, total, families };
}

function buildFallbackCatalog() {
  return buildCatalog(LLM_MODEL_REGISTRY.map((m) => m.id), { fetchedAt: null });
}

module.exports = {
  JUNK_BLOCKLIST,
  TOOL_SUPPORT_VERIFIED,
  TOOL_SUPPORT_SUPPORTED,
  TOOL_SUPPORT_UNSUPPORTED,
  FAMILY_RULES,
  aliasKey,
  normalizeCatalogIds,
  mergeDisplayAliases,
  classifyFamily,
  parseVersionKey,
  compareModels,
  buildCatalog,
  buildFallbackCatalog
};
