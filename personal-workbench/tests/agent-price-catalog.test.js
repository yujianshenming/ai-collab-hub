// 价目表来自各厂商官方定价页（2026-10-19 查得），单位为每 token 微美元：
// 按"每百万 token 若干美元"填写时数值相同（$3/1M → 3、$0.15/1M → 0.15）。
const assert = require("node:assert/strict");
const test = require("node:test");

const { DEFAULT_MODEL_PRICES, mergePriceTable } = require("../agent-price-catalog.js");
const { LLM_MODEL_REGISTRY } = require("../llm-model-registry.js");

test("默认价目覆盖已查到官方价格的注册模型，数值与官方定价页一致", () => {
  // Anthropic 官方定价页：Sonnet 4.6 $3 / $15，cache hit $0.30；Opus 4.8 $5 / $25，cache hit $0.50。
  assert.deepEqual(DEFAULT_MODEL_PRICES["claude-sonnet-4-6"], {
    promptMicrosPerToken: 3, completionMicrosPerToken: 15, cachedPromptMicrosPerToken: 0.3
  });
  assert.deepEqual(DEFAULT_MODEL_PRICES["claude-opus-4-8"], {
    promptMicrosPerToken: 5, completionMicrosPerToken: 25, cachedPromptMicrosPerToken: 0.5
  });
  // OpenAI 官方定价页：gpt-5.4 $2.50 / $15，cached input $0.25；gpt-5.5 $5 / $30，cached $0.50。
  assert.deepEqual(DEFAULT_MODEL_PRICES["gpt-5.4"], {
    promptMicrosPerToken: 2.5, completionMicrosPerToken: 15, cachedPromptMicrosPerToken: 0.25
  });
  assert.deepEqual(DEFAULT_MODEL_PRICES["gpt-5.5"], {
    promptMicrosPerToken: 5, completionMicrosPerToken: 30, cachedPromptMicrosPerToken: 0.5
  });
});

// 没查到官方价的模型绝不能随便填一个"差不多"的数：宁可显示未配置。
// 2026-10-19 补查后，kimi / glm / deepseek / gemini 均已取到官方价，
// 只剩 qwen（阿里云文档站只有模型目录，价格在控制台内，未取到）。
test("未查到官方价格的注册模型必须留空，不得臆造", () => {
  for (const id of ["qwen3.7-max"]) {
    assert.equal(DEFAULT_MODEL_PRICES[id], undefined, `${id} 未查到官方价，不得预置价格`);
  }
});

test("注册表里的模型 id 与价目键一一对应，不得出现价目表里有而注册表没有的拼写", () => {
  const registered = new Set(LLM_MODEL_REGISTRY.map((item) => item.id));
  for (const id of Object.keys(DEFAULT_MODEL_PRICES)) {
    assert.ok(registered.has(id), `价目键 ${id} 不在注册表里，可能是拼写漂移`);
  }
});

// 公司网关的实际费率可能与官方价不同（转售、折扣、内部结算），
// 用户配置必须能逐模型覆盖内置默认值，而不是只能整表替换。
test("用户配置逐模型覆盖内置默认价目", () => {
  const merged = mergePriceTable({ models: { "gpt-5.4": { promptMicrosPerToken: 1, completionMicrosPerToken: 2 } } });
  assert.deepEqual(merged.models["gpt-5.4"], { promptMicrosPerToken: 1, completionMicrosPerToken: 2 },
    "用户给出的该模型价格必须整条生效，不与默认值逐字段混合");
  assert.deepEqual(merged.models["claude-sonnet-4-6"], DEFAULT_MODEL_PRICES["claude-sonnet-4-6"],
    "未被覆盖的模型保留内置默认价");
});

test("无用户配置时直接返回内置默认价目", () => {
  const merged = mergePriceTable(undefined);
  assert.deepEqual(merged.models["gpt-5.4"], DEFAULT_MODEL_PRICES["gpt-5.4"]);
  assert.equal(merged.models["qwen3.7-max"], undefined);
});

// 用户配置是外部输入：非法形状不得污染内置价目，否则会算出离谱的成本。
test("用户配置的非法形状被忽略，不污染内置价目", () => {
  const merged = mergePriceTable({ models: { "gpt-5.4": "免费", "claude-opus-4-8": null, "x-evil": { promptMicrosPerToken: -5 } } });
  assert.deepEqual(merged.models["gpt-5.4"], DEFAULT_MODEL_PRICES["gpt-5.4"], "非法条目必须回落到默认价");
  assert.deepEqual(merged.models["claude-opus-4-8"], DEFAULT_MODEL_PRICES["claude-opus-4-8"]);
  assert.equal(merged.models["x-evil"], undefined, "负价必须被拒绝");
});

// 国产模型价目（2026-10-19 查自各厂商官方定价页）。
test("国产模型按官方价填入，数值与定价页一致", () => {
  // Moonshot 官方定价页：kimi-k2.6 cache miss $0.95 / output $4.00 / cache hit $0.16。
  assert.deepEqual(DEFAULT_MODEL_PRICES["kimi-k2.6"], {
    promptMicrosPerToken: 0.95, completionMicrosPerToken: 4, cachedPromptMicrosPerToken: 0.16
  });
  // Z.ai 官方定价页：GLM-5 input $1 / output $3.2 / cached $0.2。
  assert.deepEqual(DEFAULT_MODEL_PRICES["glm-5"], {
    promptMicrosPerToken: 1, completionMicrosPerToken: 3.2, cachedPromptMicrosPerToken: 0.2
  });
});

// DeepSeek 分峰谷两档（谷时为峰时一半），Gemini 3.1 Pro 按上下文长度分档（>200k 翻倍）。
// 当前价目结构只有单一档位，取较高档（峰时价 / 长上下文价）以避免少报——
// 少报会让用户以为花得比实际少，比多报更危险。
test("分档计费的模型取较高档，宁可高估不可少报", () => {
  // DeepSeek V4 Pro 峰时：cache miss $1.32 / output $3.96 / cache hit $0.044。
  assert.deepEqual(DEFAULT_MODEL_PRICES["deepseek-v4-pro"], {
    promptMicrosPerToken: 1.32, completionMicrosPerToken: 3.96, cachedPromptMicrosPerToken: 0.044
  });
  // Gemini 3.1 Pro Preview >200k 档：input $4 / output $18 / cache $0.40。
  assert.deepEqual(DEFAULT_MODEL_PRICES["gemini-3.1-pro-preview"], {
    promptMicrosPerToken: 4, completionMicrosPerToken: 18, cachedPromptMicrosPerToken: 0.4
  });
});

// qwen 的官方价目页未取到（阿里云文档站只有模型目录，价格在控制台内），
// 没查到就必须留空——这是"不臆造"规则的最后一个活例子。
test("未取到官方价目的 qwen 仍须留空", () => {
  assert.equal(DEFAULT_MODEL_PRICES["qwen3.7-max"], undefined, "未查到官方价，不得臆造");
});
