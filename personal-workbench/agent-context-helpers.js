// ============ 对话上下文估算（P1，spec §4.8）：双端可加载的纯逻辑 ============
"use strict";

(() => {
  // CJK 基本区/扩展 A/兼容区/全角标点按 1 token 计；其余字符按 1/3.5 计
  const CJK_PATTERN = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g;

  function estimateTextTokens(text) {
    const value = String(text || "");
    if (!value) return 0;
    const cjkCount = (value.match(CJK_PATTERN) || []).length;
    const otherCount = value.length - cjkCount;
    return cjkCount + Math.ceil(otherCount / 3.5);
  }

  function estimateMessagesTokens(messages) {
    if (!Array.isArray(messages)) return 0;
    let total = 0;
    for (const message of messages) {
      total += 4; // 每条消息结构开销
      total += estimateTextTokens(message?.content);
    }
    return total;
  }

  const AgentContextHelpers = { estimateTextTokens, estimateMessagesTokens };
  if (typeof module !== "undefined" && module.exports) module.exports = AgentContextHelpers;
  if (typeof window !== "undefined") window.AgentContextHelpers = AgentContextHelpers;
})();
