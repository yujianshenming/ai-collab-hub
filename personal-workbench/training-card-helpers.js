// 能力训练卡片/Prompt 编辑纯逻辑。
// 平台原始卡片只在 main 内部用于合并写回；renderer 使用 normalizeTrainingCardList 的脱敏可编辑形状。
"use strict";

(function exposeTrainingCardHelpers(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.trainingCardHelpers = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  const MAX_PROMPT_BYTES = 128 * 1024;
  const MAX_HISTORY_ENTRIES = 50;
  const MAX_HISTORY_BYTES = 512 * 1024;
  const MAX_FEEDBACK_BYTES = 16000;
  const MAX_REFERENCE_BYTES = 64000;

  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }

  function byteLength(value) {
    const text = String(value || "");
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
    return unescape(encodeURIComponent(text)).length;
  }

  function clip(value, maxBytes) {
    const raw = String(value ?? "").replace(/\r\n?/g, "\n").trim();
    if (byteLength(raw) <= maxBytes) return raw;
    let result = "";
    for (const char of raw) {
      if (byteLength(result + char) > maxBytes) break;
      result += char;
    }
    return result;
  }

  function findArray(value) {
    if (Array.isArray(value)) return value;
    const object = asObject(value);
    if (!object) return [];
    for (const key of ["data", "list", "scriptStepList", "steps", "result"]) {
      const nested = findArray(object[key]);
      if (nested.length) return nested;
    }
    return [];
  }

  function detailOf(raw) {
    return asObject(raw?.stepDetailDTO) || asObject(raw?.detail) || raw || {};
  }

  function normalizeCard(raw, index = 0) {
    const object = asObject(raw) || {};
    const detail = detailOf(object);
    const id = clip(object.stepId || object.id || detail.stepId, 256);
    const nodeType = clip(detail.nodeType || object.nodeType, 64);
    const prompt = clip(detail.llmPrompt || object.llmPrompt || "", MAX_PROMPT_BYTES);
    if (!id || nodeType === "SCRIPT_START" || nodeType === "SCRIPT_END") return null;
    return {
      id,
      name: clip(detail.stepName || object.stepName || object.name || `卡片 ${index + 1}`, 256),
      order: Number.isFinite(Number(detail.stepOrder)) ? Number(detail.stepOrder) : index + 1,
      type: nodeType || "SCRIPT_NODE",
      prompt,
      hasPrompt: Boolean(prompt)
    };
  }

  function normalizeTrainingCardList(data) {
    return findArray(data).map(normalizeCard).filter(Boolean)
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  }

  function normalizeRawCardList(data) {
    return findArray(data).map((raw, index) => ({ raw, normalized: normalizeCard(raw, index) }))
      .filter((entry) => entry.normalized);
  }

  function buildCardEditBody(context, rawCard, prompt) {
    const object = asObject(rawCard) || {};
    const detail = detailOf(object);
    const nextPrompt = clip(prompt, MAX_PROMPT_BYTES);
    if (!nextPrompt) return { ok: false, error: "提示词不能为空" };
    return {
      ok: true,
      body: {
        trainTaskId: clip(context?.trainTaskId, 256),
        stepId: clip(object.stepId || object.id || detail.stepId, 256),
        courseId: clip(object.courseId || detail.courseId || context?.courseId, 256),
        libraryFolderId: clip(object.libraryFolderId || detail.libraryFolderId, 256),
        positionDTO: asObject(object.positionDTO) || { x: 0, y: 0 },
        stepDetailDTO: { ...detail, llmPrompt: nextPrompt }
      }
    };
  }

  function normalizeModificationInput(payload = {}) {
    const source = asObject(payload) || {};
    const selectedCards = Array.isArray(source.selectedCards) ? source.selectedCards.slice(0, 12) : [];
    const cards = selectedCards.map((card) => ({
      stepId: clip(card?.stepId || card?.id, 256),
      stepName: clip(card?.stepName || card?.name, 256),
      currentPrompt: clip(card?.currentPrompt || card?.prompt, MAX_PROMPT_BYTES)
    })).filter((card) => card.stepId && card.currentPrompt);
    if (!cards.length) return { ok: false, error: "请至少选择一张有提示词的卡片" };
    return {
      ok: true,
      userInput: clip(source.userInput, MAX_FEEDBACK_BYTES),
      reportContent: clip(source.reportContent, MAX_REFERENCE_BYTES),
      taskDocContent: clip(source.taskDocContent, MAX_REFERENCE_BYTES),
      selectedCards: cards
    };
  }

  function buildModificationMessages(input) {
    const normalized = normalizeModificationInput(input);
    if (!normalized.ok) return normalized;
    const system = [
      "你是能力训练 Prompt 优化专家。",
      "只根据用户反馈、评估报告和任务文档修改选中的完整提示词。",
      "保持原有角色和流程，不编造平台字段；每张卡只返回一个完整 modifiedPrompt。",
      "必须返回 JSON：{\"modifications\":[{\"stepId\":\"...\",\"stepName\":\"...\",\"modifiedPrompt\":\"...\",\"modificationSummary\":\"...\"}]}",
      "不要返回 Markdown 围栏、解释或额外字段。"
    ].join("\n");
    const parts = [];
    if (normalized.userInput) parts.push("## 用户反馈\n", normalized.userInput);
    if (normalized.reportContent) parts.push("\n## 评估报告\n", normalized.reportContent);
    if (normalized.taskDocContent) parts.push("\n## 任务文档（仅供参考）\n", normalized.taskDocContent);
    parts.push("\n## 待修改卡片\n");
    for (const card of normalized.selectedCards) {
      parts.push(`### ${card.stepName}（ID: ${card.stepId}）\n当前提示词：\n---\n${card.currentPrompt}\n---\n`);
    }
    return { ok: true, messages: [{ role: "system", content: system }, { role: "user", content: parts.join("") }], input: normalized };
  }

  function stripJsonFence(content) {
    const text = clip(content, 2 * 1024 * 1024);
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    return (fenced ? fenced[1] : text).trim();
  }

  function parseModificationResponse(content, selectedCards = []) {
    const allowed = new Map(selectedCards.map((card) => [String(card.stepId), card]));
    let parsed;
    try {
      parsed = JSON.parse(stripJsonFence(content));
    } catch {
      return { ok: false, error: "无法解析模型返回的 Prompt 修改 JSON" };
    }
    const raw = Array.isArray(parsed) ? parsed : parsed?.modifications;
    if (!Array.isArray(raw)) return { ok: false, error: "模型返回缺少 modifications 数组" };
    const modifications = raw.map((item) => {
      const stepId = clip(item?.stepId, 256);
      const selected = allowed.get(stepId);
      const modifiedPrompt = clip(item?.modifiedPrompt, MAX_PROMPT_BYTES);
      if (!selected || !modifiedPrompt) return null;
      return {
        stepId,
        stepName: clip(item?.stepName || selected.stepName, 256),
        originalPrompt: selected.currentPrompt,
        modifiedPrompt,
        modificationSummary: clip(item?.modificationSummary, 2000)
      };
    }).filter(Boolean);
    if (!modifications.length) return { ok: false, error: "模型没有返回可应用的卡片修改" };
    return { ok: true, modifications };
  }

  function normalizeHistoryEntry(entry = {}) {
    const source = asObject(entry) || {};
    return {
      id: clip(source.id, 96) || `prompt-history-${Date.now()}`,
      taskId: clip(source.taskId, 256),
      createdAt: Number.isFinite(Number(source.createdAt)) ? Number(source.createdAt) : Date.now(),
      feedback: clip(source.feedback, MAX_FEEDBACK_BYTES),
      modifications: Array.isArray(source.modifications) ? source.modifications.slice(0, 12).map((item) => ({
        stepId: clip(item?.stepId, 256),
        stepName: clip(item?.stepName, 256),
        originalPrompt: clip(item?.originalPrompt, MAX_PROMPT_BYTES),
        modifiedPrompt: clip(item?.modifiedPrompt, MAX_PROMPT_BYTES),
        modificationSummary: clip(item?.modificationSummary, 2000)
      })).filter((item) => item.stepId && item.modifiedPrompt) : []
    };
  }

  function buildPromptRollbackList(entry = {}) {
    const source = asObject(entry) || {};
    return (Array.isArray(source.modifications) ? source.modifications : [])
      .map((item) => ({
        stepId: clip(item?.stepId, 256),
        stepName: clip(item?.stepName, 256),
        originalPrompt: clip(item?.originalPrompt, MAX_PROMPT_BYTES)
      }))
      .filter((item) => item.stepId && item.originalPrompt);
  }

  function normalizeHistory(entries) {
    const list = Array.isArray(entries) ? entries.slice(-MAX_HISTORY_ENTRIES).map(normalizeHistoryEntry) : [];
    let total = 0;
    const kept = [];
    for (const entry of list.reverse()) {
      const bytes = byteLength(JSON.stringify(entry));
      if (total + bytes > MAX_HISTORY_BYTES) break;
      kept.unshift(entry);
      total += bytes;
    }
    return kept;
  }

  return {
    MAX_PROMPT_BYTES,
    MAX_HISTORY_ENTRIES,
    MAX_HISTORY_BYTES,
    normalizeTrainingCardList,
    normalizeRawCardList,
    buildCardEditBody,
    normalizeModificationInput,
    buildModificationMessages,
    parseModificationResponse,
    normalizeHistoryEntry,
    buildPromptRollbackList,
    normalizeHistory
  };
});
