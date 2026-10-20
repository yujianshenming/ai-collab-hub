const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createBudgetManager } = require("../agent-budget-manager.js");
const { createRetryPolicy } = require("../agent-retry-policy.js");

function makeBudget(overrides = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-budget-test-"));
  return {
    baseDir,
    manager: createBudgetManager({
      baseDir,
      limits: {
        promptTokens: 100,
        completionTokens: 80,
        totalTokens: 160,
        toolSteps: 5,
        outputBytes: 1000,
        costMicros: 1000
      },
      priceTable: { promptMicrosPerToken: 2, completionMicrosPerToken: 3 },
      now: (() => {
        let value = 1700000000000;
        return () => value++;
      })(),
      ...overrides
    })
  };
}

test("Budget manager 累计 token、工具轮次、结果字节和整数微单位成本", () => {
  const { manager } = makeBudget();
  const first = manager.recordUsage({
    rootRunId: "root-1",
    runId: "run-1",
    usage: { promptTokens: 10, completionTokens: 5 },
    toolSteps: 2,
    outputBytes: 12
  });
  assert.equal(first.ok, true);
  const second = manager.recordUsage({
    rootRunId: "root-1",
    runId: "run-2",
    usage: { prompt_tokens: 4, completion_tokens: 6 },
    toolSteps: 1,
    outputBytes: 8
  });
  assert.equal(second.ok, true);
  assert.deepEqual(manager.get("root-1"), {
    rootRunId: "root-1",
    promptTokens: 14,
    completionTokens: 11,
    totalTokens: 25,
    toolSteps: 3,
    outputBytes: 20,
    costMicros: 61,
    runs: ["run-1", "run-2"],
    // 首次记账的时刻：按天归集的依据，不随后续写入推移（见 listDaily）。
    startedAt: 1700000000000,
    updatedAt: 1700000000001,
    // 价格是否已配置 —— 区分"成本为 0"与"成本未知"，只在输出时附加，不落盘。
    costKnown: true
  });
});

test("Budget manager 在超预算前拒绝估算，并能从磁盘恢复", () => {
  const { baseDir, manager } = makeBudget();
  assert.deepEqual(manager.canSpend("root-1", { promptTokens: 90, completionTokens: 10, toolSteps: 1, outputBytes: 20 }), { ok: true, remaining: { promptTokens: 10, completionTokens: 70, totalTokens: 60, toolSteps: 4, outputBytes: 980, costMicros: 790 } });
  manager.recordUsage({ rootRunId: "root-1", runId: "run-1", usage: { promptTokens: 90, completionTokens: 10 }, toolSteps: 1, outputBytes: 20 });
  const blocked = manager.canSpend("root-1", { promptTokens: 20, completionTokens: 1, toolSteps: 1, outputBytes: 1 });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /预算/);
  const restored = createBudgetManager({ baseDir, limits: { promptTokens: 100, completionTokens: 80, totalTokens: 160, toolSteps: 5, outputBytes: 1000, costMicros: 1000 }, priceTable: { promptMicrosPerToken: 2, completionMicrosPerToken: 3 } });
  assert.equal(restored.get("root-1").totalTokens, 100);
});

test("Budget manager 对缺失 usage 使用受限估算而不是无限放行", () => {
  const { manager } = makeBudget({ limits: { promptTokens: 10, completionTokens: 10, totalTokens: 15, toolSteps: 2, outputBytes: 100, costMicros: 100 } });
  const estimate = manager.estimateUsage({ promptTokens: 4, completionTokens: 3, toolSteps: 1, outputBytes: 10 });
  assert.deepEqual(estimate, { promptTokens: 4, completionTokens: 3, totalTokens: 7, toolSteps: 1, outputBytes: 10, costMicros: 17 });
  manager.recordUsage({ rootRunId: "root-1", runId: "run-1", usage: {}, toolSteps: 1, outputBytes: 10, estimate: { promptTokens: 4, completionTokens: 3 } });
  assert.equal(manager.get("root-1").totalTokens, 7);
});

test("Retry policy 对 503/网络错误按指数退避，成功后停止", async () => {
  let attempts = 0;
  const delays = [];
  const retries = [];
  const policy = createRetryPolicy({ maxAttempts: 3, baseDelayMs: 10, sleep: async (delay) => delays.push(delay) });
  const result = await policy.run(async () => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error("gateway down"), { status: 503 });
    return "ok";
  }, { onRetry: (event) => retries.push(event) });
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [10, 20]);
  assert.equal(retries.length, 2);
});

test("Retry policy 不重试副作用、审批拒绝或取消", async () => {
  let attempts = 0;
  const policy = createRetryPolicy({ maxAttempts: 4, baseDelayMs: 1, sleep: async () => { throw new Error("不应等待"); } });
  await assert.rejects(() => policy.run(async () => { attempts += 1; throw Object.assign(new Error("write failed"), { status: 503 }); }, { sideEffect: true }), /write failed/);
  assert.equal(attempts, 1);
  attempts = 0;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => policy.run(async () => { attempts += 1; throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }); }, { signal: controller.signal }), /取消/);
  assert.equal(attempts, 0);
});

// 现状：预算只按 rootRunId 累计，没有任何跨 run 的时间维度视图。
// 实测后果（D5 第七跑）：一个中等任务 180056 token，默认总上限 300000，
// 一次就吃掉 60%，第二个同类任务直接撞上限；而人真正想知道的是「今天/本周花了多少」，
// 这个问题当前答不出来——list() 只能拿到一堆 rootRunId 快照，没有日期归集。
test("Budget manager 必须能按天归集用量，供「今天花了多少」这类提问", () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-budget-daily-"));
  // 固定时钟：第一天两个 run，第二天一个 run。
  const day1 = Date.parse("2026-10-18T10:00:00Z");
  const day2 = Date.parse("2026-10-19T10:00:00Z");
  let clock = day1;
  const manager = createBudgetManager({
    baseDir,
    limits: { promptTokens: 1e9, completionTokens: 1e9, totalTokens: 1e9, toolSteps: 1e6, outputBytes: 1e9, costMicros: 1e12 },
    priceTable: { promptMicrosPerToken: 2, completionMicrosPerToken: 3 },
    now: () => clock
  });
  assert.equal(typeof manager.listDaily, "function", "必须提供按天归集的查询");

  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa1", usage: { promptTokens: 100, completionTokens: 10 }, toolSteps: 2 });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa2", usage: { promptTokens: 200, completionTokens: 20 }, toolSteps: 3 });
  clock = day2;
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa3", usage: { promptTokens: 50, completionTokens: 5 }, toolSteps: 1 });

  const daily = manager.listDaily();
  assert.ok(Array.isArray(daily), "listDaily 必须返回数组");
  assert.equal(daily.length, 2, `应归集成 2 天，实际 ${daily.length}`);
  // 倒序：最近一天在前，便于 UI 直接展示。
  assert.equal(daily[0].date, "2026-10-19");
  assert.equal(daily[0].totalTokens, 55);
  assert.equal(daily[0].runs, 1);
  assert.equal(daily[1].date, "2026-10-18");
  assert.equal(daily[1].totalTokens, 330, "同一天的多个 run 必须合并");
  assert.equal(daily[1].runs, 2);
  assert.equal(daily[1].costMicros, 100 * 2 + 10 * 3 + 200 * 2 + 20 * 3, "成本必须按价格表累计");

  // 跨进程可恢复：按天归集依赖持久化的日期字段，不能只活在内存里。
  const restored = createBudgetManager({
    baseDir,
    limits: { totalTokens: 1e9 },
    priceTable: { promptMicrosPerToken: 2, completionMicrosPerToken: 3 },
    now: () => clock
  });
  const restoredDaily = restored.listDaily();
  assert.equal(restoredDaily.length, 2, "重启后仍须能按天归集");
  assert.equal(restoredDaily[1].totalTokens, 330);
});

// 价格表从未接线：main.js 构造 budget manager 时不传 priceTable，
// DEFAULT_PRICE_TABLE 又是全 0，于是 costMicros 恒为 0 并在界面上显示成「0 μ」——
// 与「真的免费」无法区分。未配置价格时必须明确标记为未知，而不是谎报为 0。
test("Budget manager 未配置价格时必须标记成本未知，不得谎报为 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-unknown-"));
  const manager = createBudgetManager({ baseDir: dir });
  const result = manager.recordUsage({ rootRunId: "root1", usage: { promptTokens: 1000, completionTokens: 100 } });
  assert.equal(result.ok, true);
  assert.equal(result.budget.costKnown, false, "未配置价格时必须标记 costKnown=false");
  assert.equal(result.budget.costMicros, 0);
});

// 真实价格多为「每百万 token 若干美元」，换算成每 token 微美元就等于那个美元数；
// 但便宜模型（如 $0.15/1M → 每 token 0.15 微美元）是小数，
// 旧的 integer() 会把它静默归零，于是便宜模型永远显示免费。
test("Budget manager 必须支持小数单价，便宜模型不得被静默归零", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-fraction-"));
  const manager = createBudgetManager({
    baseDir: dir,
    priceTable: { promptMicrosPerToken: 0.15, completionMicrosPerToken: 0.6 }
  });
  const result = manager.recordUsage({ rootRunId: "root1", usage: { promptTokens: 10000, completionTokens: 1000 } });
  assert.equal(result.ok, true);
  assert.equal(result.budget.costKnown, true, "配置了价格就必须标记 costKnown=true");
  // 10000 × 0.15 + 1000 × 0.6 = 1500 + 600 = 2100 微美元
  assert.equal(result.budget.costMicros, 2100, "小数单价必须参与计算，不得被 integer() 归零");
});

// 整数单价（$3/1M input、$15/1M output）必须保持原有算法不变。
test("Budget manager 整数单价计算保持不变", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-integer-"));
  const manager = createBudgetManager({
    baseDir: dir,
    priceTable: { promptMicrosPerToken: 3, completionMicrosPerToken: 15 }
  });
  const result = manager.recordUsage({ rootRunId: "root1", usage: { promptTokens: 1000, completionTokens: 200 } });
  assert.equal(result.ok, true);
  assert.equal(result.budget.costMicros, 1000 * 3 + 200 * 15);
});

// 价格按模型分档：gpt-5.4 是 $2.50/$15，claude-opus-4-8 是 $5/$25，gpt-4o 是 $2.50/$10。
// 一张全局表填任何一个，换模型就错一倍——比"成本未配置"更糟，因为它看起来是准的。
test("Budget manager 必须按模型查价，不得用一张全局表套所有模型", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-per-model-"));
  const manager = createBudgetManager({
    baseDir: dir,
    priceTable: {
      models: {
        "gpt-5.4": { promptMicrosPerToken: 2.5, completionMicrosPerToken: 15 },
        "claude-opus-4-8": { promptMicrosPerToken: 5, completionMicrosPerToken: 25 }
      }
    }
  });
  const cheap = manager.recordUsage({ rootRunId: "root1", model: "gpt-5.4", usage: { promptTokens: 1000, completionTokens: 100 } });
  assert.equal(cheap.ok, true);
  assert.equal(cheap.budget.costKnown, true);
  assert.equal(cheap.budget.costMicros, 1000 * 2.5 + 100 * 15);

  const pricey = manager.recordUsage({ rootRunId: "root2", model: "claude-opus-4-8", usage: { promptTokens: 1000, completionTokens: 100 } });
  assert.equal(pricey.budget.costMicros, 1000 * 5 + 100 * 25, "不同模型必须用各自的价格");
});

// 未在价目表里的模型：必须如实说未知，不能顺手套用默认档或上一个模型的价。
test("Budget manager 对未登记价格的模型必须标记成本未知", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-unlisted-"));
  const manager = createBudgetManager({
    baseDir: dir,
    priceTable: { models: { "gpt-5.4": { promptMicrosPerToken: 2.5, completionMicrosPerToken: 15 } } }
  });
  const result = manager.recordUsage({ rootRunId: "root1", model: "some-unlisted-model", usage: { promptTokens: 1000, completionTokens: 100 } });
  assert.equal(result.ok, true);
  assert.equal(result.budget.costKnown, false, "未登记的模型必须如实标记未知");
  assert.equal(result.budget.costMicros, 0, "未知不得被折算成任何金额");
});

// 缓存命中的计价远低于普通 input（claude-sonnet-4-6：$3 vs $0.30，十倍差），
// 不拆分就是按原价多收钱。缓存指标现在已经贯通到 usage，计价必须用上。
test("Budget manager 必须按 cache_read 低价计缓存命中部分", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-cache-"));
  const manager = createBudgetManager({
    baseDir: dir,
    priceTable: {
      models: {
        "claude-sonnet-4-6": { promptMicrosPerToken: 3, completionMicrosPerToken: 15, cachedPromptMicrosPerToken: 0.3 }
      }
    }
  });
  const result = manager.recordUsage({
    rootRunId: "root1",
    model: "claude-sonnet-4-6",
    usage: { promptTokens: 1000, completionTokens: 100, cachedPromptTokens: 800 }
  });
  assert.equal(result.ok, true);
  // 800 token 命中缓存按 0.3 计，剩下 200 按 3 计，输出 100 按 15 计。
  assert.equal(result.budget.costMicros, 800 * 0.3 + 200 * 3 + 100 * 15, "命中缓存部分不得按原价计费");
});

// 模型必须随快照持久化：normalizeSnapshot 丢掉它，重启后 costKnown 就会从
// 按模型判定退化成"是否配了任何价格"，于是未登记价格的模型重启后谎称成本已知。
test("Budget manager 重启后仍按模型判定成本是否已知", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-price-restart-"));
  const priceTable = { models: { "gpt-5.4": { promptMicrosPerToken: 2.5, completionMicrosPerToken: 15 } } };
  const manager = createBudgetManager({ baseDir: dir, priceTable });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa1", model: "some-unlisted-model", usage: { promptTokens: 100, completionTokens: 10 } });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa2", model: "gpt-5.4", usage: { promptTokens: 100, completionTokens: 10 } });

  const restored = createBudgetManager({ baseDir: dir, priceTable });
  assert.equal(restored.get("aaaaaaaaaaaaaaa1").costKnown, false, "重启后未登记模型仍须如实为未知");
  assert.equal(restored.get("aaaaaaaaaaaaaaa2").costKnown, true, "重启后已登记模型仍须为已知");
  assert.equal(restored.get("aaaaaaaaaaaaaaa2").costMicros, 100 * 2.5 + 10 * 15);
});

// 一天里同时用了有价和无价的模型时，当天合计必然少报（无价那部分按 0 计入）。
// 这种"部分已知"不能标成 costKnown=true——那等于把少报的数字说成准数。
test("Budget manager 按天合计混用有价与无价模型时不得谎称成本已知", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-daily-partial-"));
  const clock = Date.parse("2026-10-19T10:00:00Z");
  const manager = createBudgetManager({
    baseDir: dir,
    limits: { totalTokens: 1e9, costMicros: 1e12 },
    priceTable: { models: { "gpt-5.4": { promptMicrosPerToken: 2.5, completionMicrosPerToken: 15 } } },
    now: () => clock
  });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa1", model: "gpt-5.4", usage: { promptTokens: 100, completionTokens: 10 } });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa2", model: "kimi-k2.6", usage: { promptTokens: 100, completionTokens: 10 } });

  const daily = manager.listDaily();
  assert.equal(daily.length, 1);
  assert.equal(daily[0].runs, 2);
  assert.equal(daily[0].costKnown, false, "当天只要有一个 run 成本未知，合计就不能标为已知");
});

// 全天都是有价模型时，合计是完整的，必须如实标为已知。
test("Budget manager 按天合计全部为有价模型时标记成本已知", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-daily-known-"));
  const clock = Date.parse("2026-10-19T10:00:00Z");
  const manager = createBudgetManager({
    baseDir: dir,
    limits: { totalTokens: 1e9, costMicros: 1e12 },
    priceTable: { models: { "gpt-5.4": { promptMicrosPerToken: 2.5, completionMicrosPerToken: 15 } } },
    now: () => clock
  });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa1", model: "gpt-5.4", usage: { promptTokens: 100, completionTokens: 10 } });
  manager.recordUsage({ rootRunId: "aaaaaaaaaaaaaaa2", model: "gpt-5.4", usage: { promptTokens: 200, completionTokens: 20 } });
  const daily = manager.listDaily();
  assert.equal(daily[0].costKnown, true);
  assert.equal(daily[0].costMicros, (100 + 200) * 2.5 + (10 + 20) * 15);
});
