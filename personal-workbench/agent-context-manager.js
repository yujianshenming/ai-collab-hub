// ============ 上下文预算管理器（P3）：动态窗口 + 压缩策略计算 ============
// 支持 128k/256k/512k/1M 预设，计算固定成本 + 可用预算 + 压缩阈值。
"use strict";

const CONTEXT_PRESETS = {
  small: {
    key: "small",
    name: "小 (128k)",
    totalTokens: 128000,
    description: "轻量级对话，足以处理一般问题"
  },
  medium: {
    key: "medium",
    name: "中 (256k)",
    totalTokens: 256000,
    description: "默认配置，支持工具调用和 Skill"
  },
  large: {
    key: "large",
    name: "大 (512k)",
    totalTokens: 512000,
    description: "适合复杂项目和长对话"
  },
  xlarge: {
    key: "xlarge",
    name: "超大 (1M)",
    totalTokens: 1000000,
    description: "企业级配置，完整上下文保留"
  }
};

const FIXED_COST = {
  systemPrompt: 5000,
  skills: 10000,
  memories: 3000
};

const FIXED_TOTAL = Object.values(FIXED_COST).reduce((a, b) => a + b, 0);

class ContextManager {
  constructor(windowSize = 256000) {
    // 验证窗口大小
    const found = Object.values(CONTEXT_PRESETS).find((p) => p.totalTokens === windowSize);
    if (!found) {
      throw new Error(`无效的窗口大小: ${windowSize}，必须是 128000/256000/512000/1000000 之一`);
    }

    this.totalTokens = windowSize;
    this.fixedCost = { ...FIXED_COST };
    this.calculateBudgets();
  }

  calculateBudgets() {
    // 可用于对话的 token 预算
    this.availableTokens = this.totalTokens - FIXED_TOTAL;

    // 压缩阈值：70% 触发压缩，60% 发出警告
    this.compressionThreshold = Math.floor(this.totalTokens * 0.7);
    this.warningThreshold = Math.floor(this.totalTokens * 0.6);

    // 对话分配：80% 用于消息，20% 留作工具结果缓冲
    this.messagesBudget = Math.floor(this.availableTokens * 0.8);
    this.bufferBudget = Math.floor(this.availableTokens * 0.2);

    // 保留轮数估计（每轮约 1500 token）
    this.preserveRounds = Math.max(10, Math.floor(this.messagesBudget / 1500));
  }

  getCompressionStrategy() {
    return {
      totalBudget: this.totalTokens,
      fixedCost: this.fixedCost,
      fixedTotal: FIXED_TOTAL,
      availableForChat: this.messagesBudget,
      bufferBudget: this.bufferBudget,
      compressionTriggeredAt: this.compressionThreshold,
      warningTriggeredAt: this.warningThreshold,
      preserveRounds: this.preserveRounds
    };
  }

  shouldWarn(currentTokens) {
    return currentTokens >= this.warningThreshold;
  }

  shouldCompress(currentTokens) {
    return currentTokens >= this.compressionThreshold;
  }

  getRemainingBudget(currentTokens) {
    return Math.max(0, this.totalTokens - currentTokens);
  }

  getUtilization(currentTokens) {
    return (currentTokens / this.totalTokens) * 100;
  }

  static getPresets() {
    return Object.values(CONTEXT_PRESETS);
  }

  static getPresetByKey(key) {
    return CONTEXT_PRESETS[key] || null;
  }

  static getPresetBySize(totalTokens) {
    return Object.values(CONTEXT_PRESETS).find((p) => p.totalTokens === totalTokens) || null;
  }
}

module.exports = { ContextManager, CONTEXT_PRESETS, FIXED_COST };
