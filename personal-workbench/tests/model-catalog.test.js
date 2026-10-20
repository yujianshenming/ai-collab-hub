// P1：模型目录纯逻辑契约测试（全合成夹具，不访问网络）
const assert = require("node:assert/strict");
const test = require("node:test");

const catalog = require("../model-catalog.js");
const {
  JUNK_BLOCKLIST,
  TOOL_SUPPORT_VERIFIED,
  TOOL_SUPPORT_SUPPORTED,
  TOOL_SUPPORT_UNSUPPORTED,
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

// ============ W0：工具调用实测标注（toolSupport） ============

function toolSupportById(catalogObj) {
  return Object.fromEntries(
    catalogObj.families.flatMap((f) => f.models).map((m) => [m.id, m.toolSupport])
  );
}

test("toolSupport：常量导出内容与规格一致", () => {
  assert.deepEqual(TOOL_SUPPORT_VERIFIED, ["claude-sonnet-4-6", "claude-opus-4-8", "gpt-5.4", "gpt-4o"]);
  assert.deepEqual(TOOL_SUPPORT_SUPPORTED, ["gemini-2.5-pro", "deepseek-v4-pro", "qwen3.7-max", "qwen3.5-plus", "Doubao-pro-128k", "kimi-k2.6", "glm-5"]);
  assert.deepEqual(TOOL_SUPPORT_UNSUPPORTED, ["gpt-6-sol", "gpt-6.1-sol", "gemini-2.0-flash"]);
});

test("toolSupport：目录按实测结论标注 verified/supported/unsupported，未知为空串", () => {
  const built = buildCatalog(["claude-sonnet-4-6", "gpt-5.4", "kimi-k2.6", "gpt-6.1-sol", "m3"]);
  const byId = toolSupportById(built);
  assert.equal(byId["claude-sonnet-4-6"], "verified");
  assert.equal(byId["gpt-5.4"], "verified");
  assert.equal(byId["kimi-k2.6"], "supported");
  assert.equal(byId["gpt-6.1-sol"], "unsupported");
  assert.equal(byId["m3"], "", "未知模型不给标注");
});

test("toolSupport：大小写不敏感；显示名归并为 kebab id 后命中，空格 id 不命中", () => {
  const built = buildCatalog(["GPT-5.4", "Claude Opus 4.8", "claude-opus-4-8", "DOUBAO-PRO-128K", "Claude Sonnet 4.6"]);
  const models = built.families.flatMap((f) => f.models);
  const byId = toolSupportById(built);
  assert.equal(byId["GPT-5.4"], "verified", "大写输入仍命中");
  assert.equal(byId["DOUBAO-PRO-128K"], "supported", "常量含混合大小写仍命中");
  const opus = models.find((m) => m.id === "claude-opus-4-8");
  assert.ok(opus, "显示名与 kebab id 归并为 kebab 条目");
  assert.equal(opus.displayName, "Claude Opus 4.8");
  assert.equal(opus.toolSupport, "verified", "归并后 kebab id 命中表内条目");
  const spaced = models.find((m) => m.displayName === undefined && m.id === "Claude Sonnet 4.6");
  assert.ok(spaced, "仅显示名条目 id 保持含空格原样");
  assert.equal(spaced.toolSupport, "", "空格显示名不参与匹配（只有 kebab id 命中）");
});

test("toolSupport：回退目录（buildFallbackCatalog）同样带标注", () => {
  const fallback = buildFallbackCatalog();
  const byId = toolSupportById(fallback);
  assert.equal(byId["claude-opus-4-8"], "verified");
  assert.equal(byId["claude-sonnet-4-6"], "verified");
  assert.equal(byId["gpt-5.4"], "verified");
  assert.equal(byId["deepseek-v4-pro"], "supported");
  assert.equal(byId["qwen3.7-max"], "supported");
  assert.equal(byId["kimi-k2.6"], "supported");
  assert.equal(byId["glm-5"], "supported");
  assert.equal(byId["gpt-5.5"], "");
  assert.equal(byId["gemini-3.1-pro-preview"], "");
  assert.ok(fallback.families.flatMap((f) => f.models).every((m) => typeof m.toolSupport === "string"));
});
