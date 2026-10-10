// ============ 模型选择器视图纯逻辑（P1）：搜索/分族/top10/展开/非对话开关 ============
// 双端加载；目录数据全量来自主进程，本模块只做视图裁剪。
"use strict";

(() => {
  const SEARCH_LIMIT = 50;

  function modelText(model) {
    return `${model?.id || ""} ${model?.displayName || ""}`.toLowerCase();
  }

  function findModelLabel(catalog, id) {
    for (const family of catalog?.families || []) {
      for (const model of family.models || []) {
        if (model.id === id) return model.displayName || model.id;
      }
    }
    return String(id || "");
  }

  function buildPickerView(catalog, { query = "", expanded = {}, showNonChat = false, perFamily = 10 } = {}) {
    const normalizedQuery = String(query || "").trim().toLowerCase();
    const families = Array.isArray(catalog?.families) ? catalog.families : [];
    if (normalizedQuery) {
      const matches = [];
      for (const family of families) {
        for (const model of family.models || []) {
          if (modelText(model).includes(normalizedQuery)) matches.push({ ...model, familyKey: family.key, familyLabel: family.label });
          if (matches.length >= SEARCH_LIMIT) break;
        }
        if (matches.length >= SEARCH_LIMIT) break;
      }
      return {
        searching: true,
        matchCount: matches.length,
        families: matches.length
          ? [{ key: "search", label: "搜索结果", kind: "chat", visible: matches, hiddenCount: 0, expanded: true, total: matches.length }]
          : []
      };
    }
    const view = [];
    for (const family of families) {
      if (!showNonChat && family.kind !== "chat") continue;
      const models = family.models || [];
      const isExpanded = Boolean(expanded[family.key]);
      const visible = isExpanded ? models : models.slice(0, perFamily);
      view.push({
        key: family.key,
        label: family.label,
        kind: family.kind,
        visible,
        hiddenCount: Math.max(0, models.length - visible.length),
        expanded: isExpanded,
        total: models.length
      });
    }
    return { searching: false, matchCount: view.reduce((sum, f) => sum + f.visible.length, 0), families: view };
  }

  const ModelPickerHelpers = { buildPickerView, findModelLabel, SEARCH_LIMIT };
  if (typeof module !== "undefined" && module.exports) module.exports = ModelPickerHelpers;
  if (typeof window !== "undefined") window.ModelPickerHelpers = ModelPickerHelpers;
})();
