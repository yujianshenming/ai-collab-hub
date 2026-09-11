(function exposeTrainingPromptExportHelpers(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.trainingPromptExportHelpers = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  const MAX_EXPORT_CARDS = 50;
  const MAX_PROMPT_BYTES = 128 * 1024;
  const MAX_SUBDIRECTORY_SEGMENTS = 6;

  function byteLength(value) {
    const text = String(value ?? "");
    try {
      if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
      if (typeof Buffer !== "undefined") return Buffer.byteLength(text, "utf8");
      return unescape(encodeURIComponent(text)).length;
    } catch {
      return text.length;
    }
  }

  function clip(value, maxBytes = MAX_PROMPT_BYTES) {
    const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
    if (byteLength(text) <= maxBytes) return text;
    let result = "";
    for (const character of text) {
      if (byteLength(result + character) > maxBytes) break;
      result += character;
    }
    return result;
  }

  function sanitizeFileName(value, fallback = "prompt") {
    const clean = String(value ?? "")
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/g, "")
      .slice(0, 100);
    return clean || fallback;
  }

  function normalizeSubdirectory(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return { ok: true, value: "" };
    if (raw.length > 240 || /^[A-Za-z]:/.test(raw) || raw.includes("\u0000")) {
      return { ok: false, error: "导出子目录格式不合法" };
    }
    const segments = raw.split(/[\\/]+/).filter(Boolean);
    if (!segments.length || segments.length > MAX_SUBDIRECTORY_SEGMENTS) {
      return { ok: false, error: `导出子目录最多 ${MAX_SUBDIRECTORY_SEGMENTS} 层` };
    }
    const normalized = [];
    for (const segment of segments) {
      if (segment === "." || segment === "..") return { ok: false, error: "导出子目录不能包含 . 或 .." };
      const clean = sanitizeFileName(segment, "");
      if (!clean || clean === "." || clean === "..") return { ok: false, error: "导出子目录包含非法名称" };
      normalized.push(clean);
    }
    return { ok: true, value: normalized.join("\\") };
  }

  function normalizePromptExportCards(cards) {
    return (Array.isArray(cards) ? cards : []).slice(0, MAX_EXPORT_CARDS).map((card, index) => ({
      stepId: clip(card?.stepId, 256),
      stepName: clip(card?.stepName, 256) || `卡片 ${index + 1}`,
      prompt: clip(card?.prompt)
    })).filter((card) => card.stepId && card.prompt);
  }

  function buildPromptExportFiles(cards) {
    const seen = new Map();
    return normalizePromptExportCards(cards).map((card) => {
      const base = sanitizeFileName(card.stepName, `card_${card.stepId}`);
      const count = (seen.get(base) || 0) + 1;
      seen.set(base, count);
      const fileName = `${base}${count > 1 ? `_${count}` : ""}.txt`;
      return { ...card, fileName };
    });
  }

  return {
    MAX_EXPORT_CARDS,
    MAX_PROMPT_BYTES,
    MAX_SUBDIRECTORY_SEGMENTS,
    byteLength,
    clip,
    sanitizeFileName,
    normalizeSubdirectory,
    normalizePromptExportCards,
    buildPromptExportFiles
  };
});
