// tests/agent-context-manager.test.js
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ContextManager, CONTEXT_PRESETS, FIXED_COST } = require("../agent-context-manager.js");

test("ContextManager - 构造与预设", async (t) => {
  await t.test("应支持所有 4 个窗口预设", () => {
    const presets = ContextManager.getPresets();
    assert.equal(presets.length, 4);
    assert.deepEqual(
      presets.map((p) => p.totalTokens),
      [128000, 256000, 512000, 1000000]
    );
  });

  await t.test("应拒绝无效的窗口大小", () => {
    assert.throws(() => new ContextManager(100000), /无效的窗口大小/);
  });

  await t.test("128k 预设应返回正确的元数据", () => {
    const preset = ContextManager.getPresetBySize(128000);
    assert.equal(preset.key, "small");
    assert(preset.name.includes("128k"));
  });
});

test("ContextManager - 预算计算", async (t) => {
  await t.test("256k 窗口应计算正确的预算", () => {
    const mgr = new ContextManager(256000);
    const strategy = mgr.getCompressionStrategy();

    assert.equal(strategy.totalBudget, 256000);
    assert.equal(strategy.fixedTotal, FIXED_COST.systemPrompt + FIXED_COST.skills + FIXED_COST.memories);
    assert.equal(strategy.availableForChat, Math.floor((256000 - 18000) * 0.8));
    assert.equal(strategy.bufferBudget, Math.floor((256000 - 18000) * 0.2));
  });

  await t.test("压缩阈值应为总预算的 70%", () => {
    const mgr = new ContextManager(256000);
    assert.equal(mgr.compressionThreshold, Math.floor(256000 * 0.7));
  });

  await t.test("警告阈值应为总预算的 60%", () => {
    const mgr = new ContextManager(256000);
    assert.equal(mgr.warningThreshold, Math.floor(256000 * 0.6));
  });

  await t.test("各窗口大小应有不同的保留轮数", () => {
    const small = new ContextManager(128000);
    const large = new ContextManager(512000);
    assert(large.preserveRounds > small.preserveRounds);
  });
});

test("ContextManager - 状态检查", async (t) => {
  await t.test("低占用时不应警告", () => {
    const mgr = new ContextManager(256000);
    assert.equal(mgr.shouldWarn(100000), false);
  });

  await t.test("占用达到 60% 时应警告", () => {
    const mgr = new ContextManager(256000);
    const threshold = Math.floor(256000 * 0.6);
    assert.equal(mgr.shouldWarn(threshold), true);
  });

  await t.test("占用达到 70% 时应压缩", () => {
    const mgr = new ContextManager(256000);
    const threshold = Math.floor(256000 * 0.7);
    assert.equal(mgr.shouldCompress(threshold), true);
  });

  await t.test("应正确计算剩余预算", () => {
    const mgr = new ContextManager(256000);
    const used = 100000;
    const remaining = mgr.getRemainingBudget(used);
    assert.equal(remaining, 256000 - used);
  });

  await t.test("应正确计算利用率百分比", () => {
    const mgr = new ContextManager(256000);
    const used = 128000;
    const util = mgr.getUtilization(used);
    assert(Math.abs(util - 50) < 1);
  });
});

test("ContextManager - 各窗口大小对比", async (t) => {
  await t.test("1M 窗口应有 8 倍的 128k 对话预算", () => {
    const small = new ContextManager(128000);
    const xlarge = new ContextManager(1000000);
    const ratio = xlarge.messagesBudget / small.messagesBudget;
    assert(Math.abs(ratio - 8) < 1);
  });

  await t.test("保留轮数应随窗口大小线性增长", () => {
    const budgets = [128000, 256000, 512000, 1000000];
    const rounds = budgets.map((size) => new ContextManager(size).preserveRounds);

    for (let i = 1; i < rounds.length; i++) {
      assert(rounds[i] > rounds[i - 1], `rounds[${i}](${rounds[i]}) should > rounds[${i - 1}](${rounds[i - 1]})`);
    }
  });
});

test("ContextManager - 静态方法", async (t) => {
  await t.test("getPresetByKey 应返回正确的预设", () => {
    const preset = ContextManager.getPresetByKey("medium");
    assert.equal(preset.totalTokens, 256000);
  });

  await t.test("getPresetBySize 应返回正确的预设", () => {
    const preset = ContextManager.getPresetBySize(512000);
    assert.equal(preset.key, "large");
  });

  await t.test("无效的 key 应返回 null", () => {
    const result = ContextManager.getPresetByKey("invalid");
    assert.equal(result, null);
  });
});

