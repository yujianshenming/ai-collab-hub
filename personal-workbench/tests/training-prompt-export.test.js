const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildPromptExportFiles,
  normalizePromptExportCards,
  normalizeSubdirectory,
  sanitizeFileName
} = require("../training-prompt-export-helpers.js");

test("Prompt export normalizes cards, deduplicates filenames, and bounds content", () => {
  const cards = normalizePromptExportCards([
    { stepId: "a", stepName: "同名/卡片", prompt: "第一张" },
    { stepId: "b", stepName: "同名/卡片", prompt: "第二张" },
    { stepId: "empty", stepName: "空卡片", prompt: "" }
  ]);
  assert.equal(cards.length, 2);
  const files = buildPromptExportFiles(cards);
  assert.deepEqual(files.map((file) => file.fileName), ["同名_卡片.txt", "同名_卡片_2.txt"]);
  assert.equal(sanitizeFileName("  a:b  "), "a_b");
});

test("Prompt export accepts bounded relative subdirectories and rejects traversal", () => {
  assert.deepEqual(normalizeSubdirectory("prompts/2026-07"), { ok: true, value: "prompts\\2026-07" });
  assert.equal(normalizeSubdirectory("../outside").ok, false);
  assert.equal(normalizeSubdirectory("C:\\outside").ok, false);
  assert.equal(normalizeSubdirectory("a/b/c/d/e/f/g").ok, false);
});
