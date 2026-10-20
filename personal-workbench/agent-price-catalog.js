"use strict";

// Agent 成本计价的内置价目表。
//
// 单位是"每 token 微美元"。按各厂商官方定价页的"每百万 token 若干美元"填写时
// 数值相同（$3/1M → 3、$0.15/1M → 0.15），不需要换算。
//
// 来源（2026-10-19 查自官方定价页）：
// - Anthropic https://platform.claude.com/docs/en/about-claude/pricing
// - OpenAI    https://developers.openai.com/api/docs/pricing
//
// 只收录能在官方页面上查到价格、且在 llm-model-registry.js 里注册的模型。
// 查不到的（国产模型等）一律留空——宁可让界面显示"成本未配置"，
// 也不能填一个"差不多"的数，那会让用户以为账是准的。
//
// 注意：公司网关可能按转售价、折扣价或内部结算价计费，与官方价未必一致。
// 用户可在 prefs 的 agentPriceTable.models 下逐模型覆盖（见 mergePriceTable）。
const DEFAULT_MODEL_PRICES = {
  // Anthropic：Sonnet 4.6 $3 / $15，缓存命中 $0.30；Opus 4.8 $5 / $25，缓存命中 $0.50。
  "claude-sonnet-4-6": { promptMicrosPerToken: 3, completionMicrosPerToken: 15, cachedPromptMicrosPerToken: 0.3 },
  "claude-opus-4-8": { promptMicrosPerToken: 5, completionMicrosPerToken: 25, cachedPromptMicrosPerToken: 0.5 },
  // OpenAI：gpt-5.4 $2.50 / $15，cached input $0.25；gpt-5.5 $5 / $30，cached input $0.50。
  "gpt-5.4": { promptMicrosPerToken: 2.5, completionMicrosPerToken: 15, cachedPromptMicrosPerToken: 0.25 },
  "gpt-5.5": { promptMicrosPerToken: 5, completionMicrosPerToken: 30, cachedPromptMicrosPerToken: 0.5 },
  // Moonshot https://platform.kimi.ai/docs/pricing ：K2 系列只分 cache hit / miss 两档。
  "kimi-k2.6": { promptMicrosPerToken: 0.95, completionMicrosPerToken: 4, cachedPromptMicrosPerToken: 0.16 },
  // Z.ai https://docs.z.ai/guides/overview/pricing ：GLM-5 $1 / $3.2，缓存 $0.2。
  "glm-5": { promptMicrosPerToken: 1, completionMicrosPerToken: 3.2, cachedPromptMicrosPerToken: 0.2 },
  // DeepSeek https://api-docs.deepseek.com/quick_start/pricing ：分峰谷两档，谷时为峰时一半
  // （峰时 UTC 周一至周五 01:00-04:00 与 06:00-10:00）。当前价目结构只有单一档位，
  // 取峰时价：少报会让用户以为花得比实际少，比高估更危险。
  "deepseek-v4-pro": { promptMicrosPerToken: 1.32, completionMicrosPerToken: 3.96, cachedPromptMicrosPerToken: 0.044 },
  // Google https://ai.google.dev/gemini-api/docs/pricing ：按上下文长度分档，>200k token 翻倍。
  // 同样取较高档（>200k）：Agent 工具循环很容易把上下文推过 200k。
  "gemini-3.1-pro-preview": { promptMicrosPerToken: 4, completionMicrosPerToken: 18, cachedPromptMicrosPerToken: 0.4 }
  // qwen3.7-max：阿里云文档站只有模型目录，官方价格在控制台内，未取到 → 留空，
  // 界面如实显示"成本未配置"。
};

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// 单价必须是有限非负数。负价会算出负成本，把预算上限彻底架空。
function validPrice(value) {
  if (value === null || value === undefined || value === "") return false;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0;
}

// 用户配置来自磁盘上的 prefs，属于外部输入：形状不合法的条目整条丢弃，
// 回落到内置默认价，而不是逐字段混合——半条用户价加半条官方价算出来的
// 数字没有任何来源可言。
function sanitizeEntry(entry) {
  if (!isRecord(entry)) return null;
  if (!validPrice(entry.promptMicrosPerToken) || !validPrice(entry.completionMicrosPerToken)) return null;
  const result = {
    promptMicrosPerToken: Number(entry.promptMicrosPerToken),
    completionMicrosPerToken: Number(entry.completionMicrosPerToken)
  };
  if (validPrice(entry.cachedPromptMicrosPerToken)) {
    result.cachedPromptMicrosPerToken = Number(entry.cachedPromptMicrosPerToken);
  }
  return result;
}

// 内置默认价目 + 用户逐模型覆盖。用户没提到的模型保留默认价；
// 用户给出的合法条目整条替换该模型的价格。
function mergePriceTable(userTable) {
  const models = { ...DEFAULT_MODEL_PRICES };
  const overrides = isRecord(userTable) && isRecord(userTable.models) ? userTable.models : {};
  for (const [id, entry] of Object.entries(overrides)) {
    const clean = sanitizeEntry(entry);
    if (clean) models[String(id)] = clean;
  }
  return { ...(isRecord(userTable) ? userTable : {}), models };
}

module.exports = { DEFAULT_MODEL_PRICES, mergePriceTable };
