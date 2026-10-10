// P1：模型目录纯逻辑契约测试（全合成夹具，不访问网络）
const assert = require("node:assert/strict");
const test = require("node:test");

const catalog = require("../model-catalog.js");
const {
  JUNK_BLOCKLIST,
  normalizeCatalogIds,
  mergeDisplayAliases,
  classifyFamily,
  compareModels,
  buildCatalog,
  buildFallbackCatalog
} = catalog;

test("normalizeCatalogIds：清洗非法项、去重、黑名单过滤", () => {
  const ids = normalizeCatalogIds([
    "gpt-5.4", " gpt-5.4 ", "GPT-5.4", 42, "", null, "x".repeat(121),
    "completions", "jmJkd995Dc", "bAaKoaWcvE3", "bad\r\nheader", "Claude Opus 4.6"
  ]);
  assert.deepEqual(ids, ["gpt-5.4", "Claude Opus 4.6"]);
  assert.deepEqual(JUNK_BLOCKLIST, ["completions", "jmJkd995Dc", "bAaKoaWcvE3"]);
});

test("mergeDisplayAliases：显示名与 ID 归并，顺序颠倒的别名保留两条", () => {
  const merged = mergeDisplayAliases([
    "claude-opus-4-6", "Claude Opus 4.6",
    "claude-3.5-HaiKu", "Claude 3.5 HaiKu",
    "Claude Sonnet 4.5", "claude-4.5-sonnet",
    "deepseek-r1"
  ]);
  const byId = Object.fromEntries(merged.map((m) => [m.id, m.displayName || ""]));
  assert.equal(Object.keys(byId).length, 5);
  assert.ok("claude-opus-4-6" in byId && byId["claude-opus-4-6"] === "Claude Opus 4.6");
  assert.ok("claude-3.5-HaiKu" in byId && byId["claude-3.5-HaiKu"] === "Claude 3.5 HaiKu");
  assert.ok("Claude Sonnet 4.5" in byId && "claude-4.5-sonnet" in byId, "顺序颠倒的别名不归并");
  assert.ok("deepseek-r1" in byId);
});

test("classifyFamily：非对话类优先，家族规则边界", () => {
  assert.equal(classifyFamily("gpt-image-2").key, "image");
  assert.equal(classifyFamily("qwen3-vl-embedding").key, "embedding");
  assert.equal(classifyFamily("qwen3-vl-plus").key, "qwen");
  assert.equal(classifyFamily("doubao-seedream-5-0-260128").key, "image");
  assert.equal(classifyFamily("polymas-doubao-tts").key, "audio");
  assert.equal(classifyFamily("qwq-32b-preview").key, "qwen");
  assert.equal(classifyFamily("Claude Opus 4.6").key, "claude");
  assert.equal(classifyFamily("MaaS 4.1").key, "openai");
  assert.equal(classifyFamily("Spark Lite").key, "doubao");
  assert.equal(classifyFamily("gemini-3-pro-image-preview").key, "image");
  assert.equal(classifyFamily("m1").key, "other");
  assert.equal(classifyFamily("claude-sonnet-4-6").kind, "chat");
  assert.equal(classifyFamily("dall-e-3").kind, "non-chat");
});

test("compareModels：版本降序、日期打破平局、名称稳定", () => {
  const list = ["claude-sonnet-4-6", "claude-opus-4-8", "claude-opus-5", "claude-sonnet-4-20250514"];
  const sorted = [...list].sort(compareModels);
  assert.deepEqual(sorted.slice(0, 2), ["claude-opus-5", "claude-opus-4-8"]);
  const gpt = ["gpt-5.5", "gpt-6.1-sol", "gpt-6-sol", "gpt-5.6-luna"].sort(compareModels);
  assert.deepEqual(gpt, ["gpt-6.1-sol", "gpt-6-sol", "gpt-5.6-luna", "gpt-5.5"]);
  const deep = ["deepseek-v4-flash-0731", "deepseek-v4-flash-260425", "deepseek-v4-flash"].sort(compareModels);
  assert.equal(deep[0], "deepseek-v4-flash-260425", "日期新者在前");
});

test("buildCatalog：分族、每族排序、总数统计；buildFallbackCatalog 有 fetchedAt=null", () => {
  const built = buildCatalog(["gemini-2.5-pro", "claude-opus-5", "claude-sonnet-4-6", "completions", "m3"], { fetchedAt: "2026-10-10T00:00:00.000Z" });
  assert.equal(built.fetchedAt, "2026-10-10T00:00:00.000Z");
  assert.equal(built.total, 4);
  const claude = built.families.find((f) => f.key === "claude");
  assert.deepEqual(claude.models.map((m) => m.id), ["claude-opus-5", "claude-sonnet-4-6"]);
  const fallback = buildFallbackCatalog();
  assert.equal(fallback.fetchedAt, null);
  assert.ok(fallback.total >= 9, "回退目录至少含内置 9 模型");
  assert.ok(fallback.families.every((f) => f.models.length > 0));
});
