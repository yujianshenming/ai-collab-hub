// P1：模型选择器视图纯逻辑（spec §4.1/§4.4：每族最新 10、显示全部、搜索、非对话开关）
const assert = require("node:assert/strict");
const test = require("node:test");

const picker = require("../model-picker-helpers.js");
const { buildPickerView, findModelLabel } = picker;

const CATALOG = {
  fetchedAt: "2026-10-10T00:00:00.000Z",
  total: 8,
  families: [
    { key: "claude", label: "Claude", kind: "chat", models: [
      { id: "claude-opus-5" }, { id: "claude-opus-4-8" }, { id: "claude-sonnet-4-6" },
      { id: "claude-sonnet-4-20250514" }, { id: "claude-3.7-sonnet" }, { id: "claude-3.5-HaiKu" }
    ] },
    { key: "image", label: "图像生成 / 编辑", kind: "non-chat", models: [{ id: "gpt-image-2" }, { id: "dall-e-3" }] }
  ]
};

test("默认视图：每族最新 10 + 隐藏计数 + 非对话族默认隐藏", () => {
  const view = buildPickerView(CATALOG, { perFamily: 3 });
  const keys = view.families.map((f) => f.key);
  assert.deepEqual(keys, ["claude"]);
  assert.deepEqual(view.families[0].visible.map((m) => m.id), ["claude-opus-5", "claude-opus-4-8", "claude-sonnet-4-6"]);
  assert.equal(view.families[0].hiddenCount, 3);
  assert.equal(view.families[0].expanded, false);
});

test("展开与非对话开关：expanded 后显示全部；showNonChat 显示非对话族", () => {
  const expanded = buildPickerView(CATALOG, { perFamily: 3, expanded: { claude: true } });
  assert.equal(expanded.families[0].visible.length, 6);
  assert.equal(expanded.families[0].hiddenCount, 0);
  const withNonChat = buildPickerView(CATALOG, { showNonChat: true });
  assert.deepEqual(withNonChat.families.map((f) => f.key), ["claude", "image"]);
});

test("搜索：跨全量（含未展开与非对话）", () => {
  const hit = buildPickerView(CATALOG, { query: "hai" });
  assert.equal(hit.searching, true);
  assert.deepEqual(hit.families[0].visible.map((m) => m.id), ["claude-3.5-HaiKu"]);
  const nonChatHit = buildPickerView(CATALOG, { query: "dall" });
  assert.deepEqual(nonChatHit.families[0].visible.map((m) => m.id), ["dall-e-3"]);
  const empty = buildPickerView(CATALOG, { query: "zzz" });
  assert.deepEqual(empty.families, []);
});

test("findModelLabel：优先 displayName，其次 id", () => {
  assert.equal(findModelLabel(CATALOG, "claude-opus-5"), "claude-opus-5");
  const withAlias = { families: [{ key: "claude", label: "Claude", kind: "chat", models: [{ id: "claude-opus-4-6", displayName: "Claude Opus 4.6" }] }] };
  assert.equal(findModelLabel(withAlias, "claude-opus-4-6"), "Claude Opus 4.6");
  assert.equal(findModelLabel(CATALOG, "missing"), "missing");
});

test("搜索截断：跨族命中超过 50 条时截断为 50，顺序保持", () => {
  const mk = (prefix) => Array.from({ length: 30 }, (_, i) => ({ id: `${prefix}-alpha-${String(i).padStart(2, "0")}` }));
  const bigCatalog = {
    fetchedAt: null,
    total: 60,
    families: [
      { key: "claude", label: "Claude", kind: "chat", models: mk("claude") },
      { key: "gpt", label: "GPT", kind: "chat", models: mk("gpt") }
    ]
  };
  const view = buildPickerView(bigCatalog, { query: "alpha" });
  assert.equal(view.searching, true);
  assert.equal(view.matchCount, 50);
  assert.equal(view.families[0].visible.length, 50);
  // 前 30 条来自 claude 族，第 31~50 条来自 gpt 族前 20 条（外层/内层 break 都必须在 50 停）
  assert.equal(view.families[0].visible[29].id, "claude-alpha-29");
  assert.equal(view.families[0].visible[49].id, "gpt-alpha-19");
});

test("默认视图：不传 perFamily 时每族显示最新 10 个", () => {
  const models = Array.from({ length: 15 }, (_, i) => ({ id: `glm-${String(15 - i)}` }));
  const catalog15 = { fetchedAt: null, total: 15, families: [{ key: "glm", label: "GLM", kind: "chat", models }] };
  const view = buildPickerView(catalog15);
  assert.equal(view.families[0].visible.length, 10);
  assert.equal(view.families[0].hiddenCount, 5);
  assert.equal(view.families[0].total, 15);
});
