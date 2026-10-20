const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const root = path.join(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

function tokenboxHandlers() {
  const main = read("main.js");
  const handlers = new Map();
  const calls = [];
  const core = new Proxy({}, {
    get: (_target, method) => async (params) => {
      calls.push({ method, params });
      return { marker: "native" };
    }
  });
  const context = vm.createContext({
    Buffer, Date, getTokenboxCore: () => core,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }
  });
  vm.runInContext(main.slice(main.indexOf("function normalizeTokenboxFilter("), main.indexOf("function setAppMenu(")), context);
  vm.runInContext(main.slice(main.indexOf('  ipcMain.handle("tokenbox:status"'), main.indexOf('  ipcMain.handle("homework-variance:status"')), context);
  return { handlers, calls };
}

test("Token statistics uses a native core without a binary lifecycle", () => {
  const main = read("main.js");
  assert.match(main, /require\("\.\/tokenbox-core\.js"\)/);
  assert.match(main, /dataDir: path\.join\(app\.getPath\("userData"\), "tokenbox"\)/);
  assert.doesNotMatch(main, /tokenboxBridge|TokenboxBridge|TOKENBOX_BRIDGE|tokenbox-bridge/);
  assert.match(main, /function normalizeTokenboxFilter\(value\)/);
  assert.match(main, /\["all", "codex", "claude", "claude_code", "grok", "hermes"\]\.includes\(provider\)/);
  assert.match(main, /defaultHermesDbPath/);
  assert.doesNotMatch(main, /ipcMain\.handle\("tokenbox:[^"]+",[^\n]*method/);
  const { handlers } = tokenboxHandlers();
  assert.deepEqual(JSON.parse(JSON.stringify(handlers.get("tokenbox:status")())), { available: true, mode: "native" });
  assert.equal(handlers.size, 11);
});

test("Token IPC strips unknown fields and rejects invalid boundary inputs", async () => {
  const { handlers, calls } = tokenboxHandlers();
  const refresh = handlers.get("tokenbox:refresh");
  const result = await refresh({}, { filter: { provider: "codex", from: "2026-09-01", to: "2026-09-17", path: "outside", method: "exec" }, path: "outside" });
  assert.equal(result.success, true);
  assert.equal(calls[0].method, "refresh_dashboard");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].params)), { filter: { provider: "codex", from: "2026-09-01", to: "2026-09-17" } });
  for (const filter of [{ provider: "../other" }, { from: "2026-02-30" }, { from: "bad" }, []]) {
    assert.equal((await refresh({}, { filter })).success, false);
  }
  assert.equal((await handlers.get("tokenbox:evidence")({}, { model: "" })).success, false);
  assert.equal((await handlers.get("tokenbox:export-dashboard")({}, { format: "exe" })).success, false);
  assert.equal((await handlers.get("tokenbox:rebuild")({}, { provider: "../" })).success, false);
  assert.equal((await handlers.get("tokenbox:relay-import")({}, { content: " " })).success, false);
  assert.equal((await handlers.get("tokenbox:relay-import")({}, { content: "x".repeat(50 * 1024 * 1024 + 1) })).success, false);
  assert.equal(calls.length, 1);
});

test("Token native methods keep the preload and view contracts", async () => {
  const preload = read("preload.js");
  const renderer = read("renderer.js");
  const html = read("index.html");
  for (const name of ["getTokenboxStatus", "refreshTokenbox", "getTokenboxEvidence", "exportTokenboxDashboard", "getTokenboxAudit", "exportTokenboxAudit", "backupTokenboxDatabase", "rebuildTokenboxLedger", "importTokenboxRelay", "getTokenboxReconciliation", "exportTokenboxReconciliation"]) {
    assert.match(preload, new RegExp(`${name}:`));
  }
  assert.match(renderer, /const TOKENBOX_ID = "__tokenbox__"/);
  assert.doesNotMatch(renderer, /tokenbox-bridge|SQLite/);
  for (const id of ["tokenbox-view", "tokenbox-models-body", "tokenbox-daily-body", "tokenbox-evidence-body", "tokenbox-reconciliation-body", "tokenbox-rebuild"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(html, /备份账本/);
  // 维护操作收进下拉菜单，源日志审计面板与事件级证据改为按需展开。
  assert.doesNotMatch(html, /tokenbox-audit-summary|tokenbox-operations-grid/);
  for (const id of ["tokenbox-maintenance", "tokenbox-maintenance-menu", "tokenbox-audit-status", "tokenbox-audit", "tokenbox-backup", "tokenbox-evidence-dialog", "tokenbox-evidence-close"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  const evidenceStart = html.indexOf('<dialog id="tokenbox-evidence-dialog"');
  const evidenceDialog = html.slice(evidenceStart, html.indexOf("</dialog>", evidenceStart));
  assert.match(evidenceDialog, /id="tokenbox-evidence-body"/);
  assert.ok(evidenceDialog.length > 0);
  // 饼图（环形图）与其图例、提示气泡
  for (const id of ["tokenbox-donut", "tokenbox-donut-total", "tokenbox-donut-legend", "tokenbox-donut-tip"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(html, /<svg id="tokenbox-donut"/);
  // 来源筛选覆盖四类本机用量来源
  for (const provider of ["codex", "claude", "grok", "hermes"]) {
    assert.ok(html.includes(`<option value="${provider}">`), provider);
  }
  for (const helper of ["tokenboxProviderKey", "tokenboxProviderBadge", "renderTokenboxDonut", "showTokenboxDonutTip", "setTokenboxMenuOpen", "closeTokenboxOverlays"]) {
    assert.match(renderer, new RegExp(`function ${helper}\\(`), helper);
  }
  assert.match(renderer, /grok: "Grok", hermes: "Hermes"/);
  assert.doesNotMatch(renderer, /tokenbox-audit-summary/);
  const { handlers, calls } = tokenboxHandlers();
  for (const [channel, method, payload] of [
    ["backup", "backup_database", {}], ["rebuild", "rebuild_usage_ledger", { provider: "claude" }],
    ["evidence", "get_evidence", { model: "test" }], ["audit", "get_audit_summary", {}],
    ["export-audit", "export_audit_report", { format: "md" }], ["export-dashboard", "export_dashboard", { format: "json" }],
    ["relay-import", "import_relay", { content: "[]", sourceName: "sample.json" }],
    ["reconciliation", "get_reconciliation", {}], ["export-reconciliation", "export_reconciliation", { format: "csv" }]
  ]) {
    assert.equal((await handlers.get(`tokenbox:${channel}`)({}, payload)).success, true, channel);
    assert.equal(calls.at(-1).method, method);
  }
});

test("relay amounts retain their billing currency instead of being labelled USD", () => {
  const renderer = read("renderer.js");
  const context = vm.createContext({});
  vm.runInContext(renderer.slice(renderer.indexOf("function formatTokenboxCost("), renderer.indexOf("function tokenboxTotalTokens(")), context);
  assert.equal(context.formatTokenboxCost("1", "CNY"), "CNY 1.0000");
  assert.equal(context.formatTokenboxCost("1", "USD"), "$1.0000");
  assert.equal(context.formatTokenboxCost(null, "MIXED"), "—");
  assert.match(renderer, /formatTokenboxCost\(summary\.relay_actual_cost, summary\.cost_currency\)/);
});

test("Packaging has no Rust build or executable staging dependency", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts.dist, "electron-builder --win portable");
  assert.doesNotMatch(JSON.stringify(pkg), /build:bridge|stage:bridge|tokenbox-bridge|sidecars/);
  for (const obsolete of ["scripts/build-tokenbox-bridge.js", "scripts/stage-tokenbox-bridge.js", "sidecars"]) {
    assert.equal(fs.existsSync(path.join(root, obsolete)), false, obsolete);
  }
  for (const module of ["scanner", "pricing", "store", "core"]) {
    assert.ok(pkg.scripts.test.includes(`tests/tokenbox-${module}.test.js`));
    assert.ok(pkg.scripts.check.includes(`tokenbox-${module}.js`));
  }
  assert.ok(pkg.scripts["test:e2e"].includes("tests/tokenbox-native.e2e.js"));
});
