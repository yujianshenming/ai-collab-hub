// tab-hibernation.js — 零负载多页面休眠决策引擎（纯函数，浏览器与 Node CommonJS 双端复用）
// 核心目标：无论工作台打开 10 个还是 100 个网页标签，后台活跃 Chromium 渲染进程始终受限于常数上限 O(1)，
// 空闲或超额的后台标签自动销毁 webview 释放 100% 内存与 CPU，仅保留精确 URL、标题与持久化登录会话分区。
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TabHibernation = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SLEEP_POLICIES = Object.freeze({
    eco: Object.freeze({ key: "eco", label: "省电 (≤4页/10分)", maxLiveTabs: 4, idleMs: 10 * 60 * 1000 }),
    balanced: Object.freeze({ key: "balanced", label: "均衡多开 (≤12页/30分)", maxLiveTabs: 12, idleMs: 30 * 60 * 1000 }),
    multi: Object.freeze({ key: "multi", label: "超多开 (≤20页/60分)", maxLiveTabs: 20, idleMs: 60 * 60 * 1000 }),
    off: Object.freeze({ key: "off", label: "永不自动休眠", maxLiveTabs: Infinity, idleMs: Infinity })
  });

  const POLICY_ORDER = ["eco", "balanced", "multi", "off"];

  function normalizePolicyKey(key) {
    return Object.prototype.hasOwnProperty.call(SLEEP_POLICIES, key) ? key : "balanced";
  }

  function getSleepPolicy(key) {
    return SLEEP_POLICIES[normalizePolicyKey(key)];
  }

  function nextSleepPolicyKey(currentKey) {
    const normalized = normalizePolicyKey(currentKey);
    const idx = POLICY_ORDER.indexOf(normalized);
    return POLICY_ORDER[(idx + 1) % POLICY_ORDER.length];
  }

  /**
   * 决定当前应休眠哪些后台网页标签。
   * 绝不休眠：当前可见标签（主视图/左右分屏/底部分屏）、正在播放音频的标签、正在加载中的标签。
   * 自动休眠（非手动一键休眠）时同样尊重 keepAwake 标记。
   */
  function selectTabsToHibernate({
    loadedTabs = [],
    visibleIds = [],
    now = Date.now(),
    policyKey = "balanced",
    forceAllHidden = false
  } = {}) {
    const visible = visibleIds instanceof Set ? visibleIds : new Set(visibleIds);
    const policy = getSleepPolicy(policyKey);
    const eligible = [];
    let protectedLiveCount = 0;

    for (const tab of loadedTabs) {
      if (!tab || !tab.id) continue;
      const isVisible = visible.has(tab.id);
      const isAudible = Boolean(tab.audible);
      const isLoading = Boolean(tab.loading);
      const isKeepAwake = Boolean(tab.keepAwake);
      if (isVisible || isAudible || isLoading || (!forceAllHidden && isKeepAwake)) {
        protectedLiveCount += 1;
        continue;
      }
      eligible.push({
        id: tab.id,
        lastActiveAt: Number.isFinite(Number(tab.lastActiveAt)) ? Number(tab.lastActiveAt) : 0
      });
    }

    // 最久未访问优先休眠（LRU）
    eligible.sort((a, b) => a.lastActiveAt - b.lastActiveAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    if (forceAllHidden) {
      return eligible.map((t) => t.id);
    }

    const toHibernate = [];
    const remaining = [];
    for (const item of eligible) {
      if (Number.isFinite(policy.idleMs) && now - item.lastActiveAt >= policy.idleMs) {
        toHibernate.push(item.id);
      } else {
        remaining.push(item);
      }
    }

    if (Number.isFinite(policy.maxLiveTabs)) {
      const allowedRemaining = Math.max(0, policy.maxLiveTabs - protectedLiveCount);
      const overflow = remaining.length - allowedRemaining;
      if (overflow > 0) {
        for (let i = 0; i < overflow; i++) {
          toHibernate.push(remaining[i].id);
        }
      }
    }

    return toHibernate;
  }

  return {
    SLEEP_POLICIES,
    POLICY_ORDER,
    normalizePolicyKey,
    getSleepPolicy,
    nextSleepPolicyKey,
    selectTabsToHibernate
  };
});
