// Agent root run 预算：主进程统一累计 token、工具轮次、结果字节和成本。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;
const DEFAULT_LIMITS = {
  promptTokens: 200_000,
  completionTokens: 100_000,
  totalTokens: 300_000,
  toolSteps: 200,
  outputBytes: 8 * 1024 * 1024,
  costMicros: Number.MAX_SAFE_INTEGER
};
// null 表示"未配置价格"。用 0 当默认值会让未配置的成本显示成「0 μ」，
// 与"真的免费"无法区分；costKnown 字段把这两种情况分开。
// 价格按模型分档：同一张全局表套所有模型，换模型就会整倍算错，
// 那比"成本未配置"更糟——它看起来是准的。models 以模型 id 为键，
// 未登记的模型如实返回未知，绝不回退到别的模型的价格。
const DEFAULT_PRICE_TABLE = { promptMicrosPerToken: null, completionMicrosPerToken: null, models: {} };

function isRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeUsage(usage = {}, estimate = {}) {
  const source = isRecord(usage) ? usage : {};
  const fallback = isRecord(estimate) ? estimate : {};
  const promptTokens = integer(source.promptTokens ?? source.prompt_tokens, integer(fallback.promptTokens ?? fallback.prompt_tokens));
  const completionTokens = integer(source.completionTokens ?? source.completion_tokens, integer(fallback.completionTokens ?? fallback.completion_tokens));
  const totalTokens = integer(source.totalTokens ?? source.total_tokens, promptTokens + completionTokens);
  // 缓存命中的 token 是 promptTokens 的子集，不另计入总量，只用于按低价拆分计费。
  const cachedRaw = source.cachedPromptTokens ?? source.cached_tokens ?? source.cache_read_input_tokens
    ?? fallback.cachedPromptTokens;
  const cachedPromptTokens = Math.min(promptTokens, integer(cachedRaw));
  return { promptTokens, completionTokens, totalTokens, cachedPromptTokens };
}

function createBudgetManager({ baseDir, limits = {}, priceTable = {}, now = Date.now } = {}) {
  const rootDir = path.join(String(baseDir || "."), "agent-budgets");
  const filePath = path.join(rootDir, "budgets.json");
  const configuredLimits = { ...DEFAULT_LIMITS, ...limits };
  const configuredPrices = { ...DEFAULT_PRICE_TABLE, ...priceTable };
  const records = new Map();

  function budgetError(message) {
    return { ok: false, error: message };
  }

  function normalizeSnapshot(raw) {
    if (!isRecord(raw) || !ID_PATTERN.test(String(raw.rootRunId || ""))) return null;
    const promptTokens = integer(raw.promptTokens);
    const completionTokens = integer(raw.completionTokens);
    const totalTokens = integer(raw.totalTokens, promptTokens + completionTokens);
    return {
      rootRunId: String(raw.rootRunId),
      promptTokens,
      completionTokens,
      totalTokens,
      toolSteps: integer(raw.toolSteps),
      outputBytes: integer(raw.outputBytes),
      costMicros: integer(raw.costMicros),
      runs: Array.isArray(raw.runs) ? [...new Set(raw.runs.filter((item) => typeof item === "string" && ID_PATTERN.test(item)))] : [],
      // startedAt 是按天归集的依据，必须随快照持久化：只靠内存会在重启后丢失日期维度。
      // 旧文件没有该字段时回落到 updatedAt，至少把历史用量归到最后一次写入那天。
      startedAt: Number.isFinite(Number(raw.startedAt)) && Number(raw.startedAt) > 0
        ? Number(raw.startedAt)
        : (Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0),
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
      // 模型随快照持久化：成本是否已知按模型判定，丢了它重启后就会把
      // 未登记价格的模型谎称为成本已知。
      model: typeof raw.model === "string" ? raw.model.slice(0, 128) : ""
    };
  }

  // 本地日历日（YYYY-MM-DD）：用户问"今天花了多少"问的是本地时间，不是 UTC。
  function dayKey(timestamp) {
    const date = new Date(Number(timestamp) || 0);
    if (!Number.isFinite(date.getTime())) return "";
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
  }

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const entries = Array.isArray(parsed) ? parsed : Object.values(parsed || {});
      for (const item of entries) {
        const snapshot = normalizeSnapshot(item);
        if (snapshot) records.set(snapshot.rootRunId, snapshot);
      }
    } catch {
      // 首次运行或损坏的预算文件不阻止应用启动，下一次写入会重建文件。
    }
  }

  function save() {
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      const temporaryPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(temporaryPath, JSON.stringify([...records.values()], null, 2), "utf8");
      fs.renameSync(temporaryPath, filePath);
      return true;
    } catch {
      return false;
    }
  }

  function empty(rootRunId) {
    return {
      rootRunId,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      toolSteps: 0,
      outputBytes: 0,
      costMicros: 0,
      runs: [],
      startedAt: 0,
      updatedAt: 0
    };
  }

  function getOrCreate(rootRunId) {
    const id = String(rootRunId || "");
    if (!ID_PATTERN.test(id)) return null;
    if (!records.has(id)) records.set(id, empty(id));
    return records.get(id);
  }

  // 单价必须允许小数：真实价格多为"每百万 token 若干美元"，换算成每 token 微美元
  // 正好等于那个美元数，而便宜模型（$0.15/1M）就是 0.15。用 integer() 会把它静默归零。
  // token 数本身仍是整数，最终成本四舍五入到整微单位。
  function unitPrice(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : 0;
  }
  // 注意 Number(null) === 0 且是有限非负数，所以必须先把 null / undefined / 空串排除，
  // 否则默认的"未配置"价格表会被误判成已配置。
  function hasPrice(entry) {
    if (!isRecord(entry)) return false;
    return [entry.promptMicrosPerToken, entry.completionMicrosPerToken]
      .some((value) => value !== null && value !== undefined && value !== ""
        && Number.isFinite(Number(value)) && Number(value) >= 0);
  }

  const modelPrices = isRecord(configuredPrices.models) ? configuredPrices.models : {};
  // 模型 id 大小写不敏感匹配：网关返回的 id 与配置里的写法未必一致。
  const modelPriceIndex = new Map(Object.entries(modelPrices)
    .filter(([, entry]) => hasPrice(entry))
    .map(([id, entry]) => [String(id).toLowerCase(), entry]));
  // 全局档仅作为未分模型时的兜底，保留是为了不破坏既有调用方。
  const globalPriced = hasPrice(configuredPrices);

  function priceFor(model) {
    const key = String(model || "").trim().toLowerCase();
    if (key && modelPriceIndex.has(key)) return modelPriceIndex.get(key);
    // 配置了分模型价目却没有这一项时，必须如实返回未知，
    // 不能回退到全局档——那等于拿别的模型的价格冒充本模型的。
    if (modelPriceIndex.size > 0) return null;
    return globalPriced ? configuredPrices : null;
  }

  function calculateCost(promptTokens, completionTokens, cachedPromptTokens = 0, model = "") {
    const price = priceFor(model);
    if (!price) return 0;
    // 缓存命中部分按 cache_read 低价计（差价常达十倍），未配置该项时退回普通 input 价。
    const cachedPrice = price.cachedPromptMicrosPerToken === null || price.cachedPromptMicrosPerToken === undefined
      || price.cachedPromptMicrosPerToken === ""
      ? unitPrice(price.promptMicrosPerToken)
      : unitPrice(price.cachedPromptMicrosPerToken);
    const cachedTokens = Math.min(integer(cachedPromptTokens), promptTokens);
    const freshTokens = promptTokens - cachedTokens;
    const cost = Math.round(cachedTokens * cachedPrice
      + freshTokens * unitPrice(price.promptMicrosPerToken)
      + completionTokens * unitPrice(price.completionMicrosPerToken));
    return Number.isSafeInteger(cost) ? cost : Number.MAX_SAFE_INTEGER;
  }

  function costKnownFor(model) {
    return Boolean(priceFor(model));
  }

  // 没有模型上下文时（如列表视图）只能回答"是否配了任何价格"。
  const priceConfigured = modelPriceIndex.size > 0 || globalPriced;

  function estimateUsage({ promptTokens = 0, completionTokens = 0, totalTokens, toolSteps = 0, outputBytes = 0, cachedPromptTokens = 0, model = "" } = {}) {
    const normalizedPrompt = integer(promptTokens);
    const normalizedCompletion = integer(completionTokens);
    return {
      promptTokens: normalizedPrompt,
      completionTokens: normalizedCompletion,
      totalTokens: integer(totalTokens, normalizedPrompt + normalizedCompletion),
      toolSteps: integer(toolSteps),
      outputBytes: integer(outputBytes),
      costMicros: calculateCost(normalizedPrompt, normalizedCompletion, cachedPromptTokens, model)
    };
  }

  function remaining(snapshot, estimate) {
    return {
      promptTokens: Math.max(0, integer(configuredLimits.promptTokens, Number.MAX_SAFE_INTEGER) - snapshot.promptTokens - estimate.promptTokens),
      completionTokens: Math.max(0, integer(configuredLimits.completionTokens, Number.MAX_SAFE_INTEGER) - snapshot.completionTokens - estimate.completionTokens),
      totalTokens: Math.max(0, integer(configuredLimits.totalTokens, Number.MAX_SAFE_INTEGER) - snapshot.totalTokens - estimate.totalTokens),
      toolSteps: Math.max(0, integer(configuredLimits.toolSteps, Number.MAX_SAFE_INTEGER) - snapshot.toolSteps - estimate.toolSteps),
      outputBytes: Math.max(0, integer(configuredLimits.outputBytes, Number.MAX_SAFE_INTEGER) - snapshot.outputBytes - estimate.outputBytes),
      costMicros: Math.max(0, integer(configuredLimits.costMicros, Number.MAX_SAFE_INTEGER) - snapshot.costMicros - estimate.costMicros)
    };
  }

  function exceeded(snapshot, estimate) {
    const checks = [
      ["promptTokens", snapshot.promptTokens + estimate.promptTokens],
      ["completionTokens", snapshot.completionTokens + estimate.completionTokens],
      ["totalTokens", snapshot.totalTokens + estimate.totalTokens],
      ["toolSteps", snapshot.toolSteps + estimate.toolSteps],
      ["outputBytes", snapshot.outputBytes + estimate.outputBytes],
      ["costMicros", snapshot.costMicros + estimate.costMicros]
    ];
    return checks.find(([key, value]) => value > Number(configuredLimits[key] ?? Number.MAX_SAFE_INTEGER)) || null;
  }

  function canSpend(rootRunId, estimate = {}) {
    const snapshot = getOrCreate(rootRunId);
    if (!snapshot) return budgetError("rootRunId 不合法");
    const normalized = estimateUsage(estimate);
    const violation = exceeded(snapshot, normalized);
    return violation
      ? { ok: false, error: `预算超限：${violation[0]}`, remaining: remaining(snapshot, normalized) }
      : { ok: true, remaining: remaining(snapshot, normalized) };
  }

  function withCostKnown(snapshot) {
    // 有模型就按模型判定（未登记价格的模型如实为未知）；没有模型上下文时
    // 只能回答"是否配了任何价格"。
    const known = snapshot && snapshot.model ? costKnownFor(snapshot.model) : priceConfigured;
    return { ...clone(snapshot), costKnown: known };
  }

  function recordUsage({ rootRunId, runId = "", usage = {}, estimate = {}, toolSteps = 0, outputBytes = 0, model = "" } = {}) {
    const snapshot = getOrCreate(rootRunId);
    if (!snapshot) return budgetError("rootRunId 不合法");
    const tokens = normalizeUsage(usage, estimate);
    const increment = estimateUsage({ ...tokens, toolSteps, outputBytes, model });
    const violation = exceeded(snapshot, increment);
    if (violation) return { ok: false, error: `预算超限：${violation[0]}`, remaining: remaining(snapshot, increment) };
    snapshot.promptTokens += increment.promptTokens;
    snapshot.completionTokens += increment.completionTokens;
    snapshot.totalTokens += increment.totalTokens;
    snapshot.toolSteps += increment.toolSteps;
    snapshot.outputBytes += increment.outputBytes;
    snapshot.costMicros += increment.costMicros;
    if (runId && typeof runId === "string" && ID_PATTERN.test(runId) && !snapshot.runs.includes(runId)) snapshot.runs.push(runId);
    const stamp = typeof now === "function" ? now() : Date.now();
    // 首次记账的时刻决定这个 root run 归到哪一天：用 updatedAt 会让长任务
    // 在跨午夜时整体跳到第二天，用量归集就对不上了。
    if (!snapshot.startedAt) snapshot.startedAt = stamp;
    // 记住本 run 的模型：成本是否已知按模型判定，列表/按天视图也要能回答。
    if (model && !snapshot.model) snapshot.model = String(model);
    snapshot.updatedAt = stamp;
    if (!save()) return budgetError("预算持久化失败");
    return { ok: true, budget: withCostKnown(snapshot), remaining: remaining(snapshot, {}) };
  }

  function get(rootRunId) {
    const snapshot = records.get(String(rootRunId || ""));
    return snapshot ? withCostKnown(snapshot) : null;
  }

  load();
  // 按本地日历日归集所有 root run 的用量：回答"今天/这周花了多少"。
  // 倒序（最近一天在前）便于 UI 直接展示。
  function listDaily() {
    const buckets = new Map();
    for (const snapshot of records.values()) {
      const date = dayKey(snapshot.startedAt || snapshot.updatedAt);
      if (!date) continue;
      if (!buckets.has(date)) {
        buckets.set(date, { date, promptTokens: 0, completionTokens: 0, totalTokens: 0, toolSteps: 0, outputBytes: 0, costMicros: 0, runs: 0, costKnown: true });
      }
      const bucket = buckets.get(date);
      // 当天只要有一个 run 的成本未知，合计就必然少报（那部分按 0 计入），
      // 不能标成已知——那等于把少报的数字说成准数。
      if (!(snapshot.model ? costKnownFor(snapshot.model) : priceConfigured)) bucket.costKnown = false;
      bucket.promptTokens += snapshot.promptTokens;
      bucket.completionTokens += snapshot.completionTokens;
      bucket.totalTokens += snapshot.totalTokens;
      bucket.toolSteps += snapshot.toolSteps;
      bucket.outputBytes += snapshot.outputBytes;
      bucket.costMicros += snapshot.costMicros;
      bucket.runs += 1;
    }
    return [...buckets.values()].sort((left, right) => right.date.localeCompare(left.date));
  }

  return {
    recordUsage,
    canSpend,
    estimateUsage,
    get,
    list: () => [...records.values()].map((snapshot) => withCostKnown(snapshot)),
    listDaily,
    limits: () => clone(configuredLimits)
  };
}

module.exports = { createBudgetManager, normalizeUsage };
