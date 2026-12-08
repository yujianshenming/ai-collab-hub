"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { createTokenboxCore } = require("../tokenbox-core.js");
const { startServer, normalizeCustomRates } = require("../scripts/standalone-tokenbox.js");

const jsonl = (...rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

async function setupFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tokenbox-opt-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const dataDir = path.join(root, "data");
  await fs.mkdir(path.join(homeDir, ".codex", "sessions", "2026"), { recursive: true });
  await fs.mkdir(path.join(homeDir, ".claude", "projects", "p1"), { recursive: true });
  const codexFile = path.join(homeDir, ".codex", "sessions", "2026", "s1.jsonl");
  const claudeFile = path.join(homeDir, ".claude", "projects", "p1", "c1.jsonl");
  await fs.writeFile(codexFile, jsonl(
    { type: "session_meta", payload: { id: "codex-s1" } },
    { type: "turn_context", payload: { model: "gpt-5.6-luna", turn_id: "t1" } },
    {
      type: "event_msg",
      timestamp: "2026-07-19T10:00:00Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 1000000, output_tokens: 100000, cached_input_tokens: 800000 }
        }
      }
    }
  ));
  await fs.writeFile(claudeFile, jsonl(
    {
      type: "assistant",
      sessionId: "claude-s1",
      uuid: "u1",
      timestamp: "2026-07-20T12:00:00Z",
      message: {
        id: "m1",
        model: "claude-opus-4-8",
        usage: { input_tokens: 100000, output_tokens: 20000, cache_creation_input_tokens: 10000, cache_read_input_tokens: 50000 }
      }
    }
  ));
  const core = createTokenboxCore({ dataDir, homeDir, hermesDbPath: null });
  return { root, homeDir, dataDir, codexFile, claudeFile, core };
}

test("snapshot cache skips disk reads on repeated get_dashboard and invalidates on external writes", async (t) => {
  const f = await setupFixture(t);
  await f.core.refresh_dashboard({});

  const ledgerFile = path.join(f.dataDir, "ledger.ndjson");
  const origReadFile = fs.readFile;
  let ledgerReads = 0;
  t.mock.method(fs, "readFile", async function (file, ...args) {
    if (path.resolve(String(file)) === path.resolve(ledgerFile)) ledgerReads++;
    return origReadFile.call(this, file, ...args);
  });

  const first = await f.core.get_dashboard({});
  const second = await f.core.get_dashboard({ filter: { provider: "codex" } });
  const recon = await f.core.get_reconciliation({});
  assert.equal(ledgerReads, 0, "cached snapshot should serve queries without re-reading ledger.ndjson");
  assert.equal(first.dashboard.totals.total_tokens, 1280000);
  assert.equal(second.dashboard.totals.total_tokens, 1100000);
  assert.equal(recon.reconciliation.status, "EMPTY");

  // External file mutation must invalidate cache on next load.
  const raw = await origReadFile.call(fs, ledgerFile, "utf8");
  await fs.writeFile(ledgerFile, raw + "   \n");
  await f.core.get_dashboard({});
  assert.equal(ledgerReads, 1, "external write must invalidate disk-signature cache");
});

test("no-op refresh_dashboard avoids rewriting ledger.ndjson to disk", async (t) => {
  const f = await setupFixture(t);
  await f.core.refresh_dashboard({});
  const ledgerFile = path.join(f.dataDir, "ledger.ndjson");
  const before = await fs.stat(ledgerFile, { bigint: true });

  const res = await f.core.refresh_dashboard({});
  const after = await fs.stat(ledgerFile, { bigint: true });
  assert.equal(res.scan.files_scanned, 0);
  assert.equal(res.scan.files_reused, 2);
  assert.equal(after.mtimeNs, before.mtimeNs, "no-op scan should not rewrite ledger.ndjson");
  assert.equal(after.ino, before.ino);
});

test("dashboardView returns provider breakdown, exact cache savings and enriched KPIs", async (t) => {
  const f = await setupFixture(t);
  const { dashboard } = await f.core.refresh_dashboard({});

  assert.equal(dashboard.totals.active_days, 2);
  assert.equal(dashboard.totals.sessions, 2);
  assert.equal(dashboard.totals.avg_daily_tokens, 640000);
  assert.equal(dashboard.totals.avg_tokens_per_request, 640000);
  assert.ok(Number(dashboard.totals.cache_saved_estimate) > 0, "priced cache reads should produce positive USD savings");

  assert.equal(dashboard.providers.length, 2);
  assert.equal(dashboard.providers[0].provider_key, "codex");
  assert.equal(dashboard.providers[1].provider_key, "claude_code");
  assert.equal(dashboard.providers[0].sessions, 1);
  assert.ok(dashboard.providers[0].token_share > 80);

  assert.ok(dashboard.models.every((row) => typeof row.token_share === "number" && typeof row.cache_hit_rate === "string"));
  assert.ok(dashboard.daily.every((row) => typeof row.sessions === "number" && typeof row.cache_hit_rate === "string"));
});

test("tokenbox:refresh IPC routes cachedOnly=true to get_dashboard without changing handler count", async () => {
  const main = await fs.readFile(path.resolve(__dirname, "../main.js"), "utf8");
  const handlers = new Map();
  const calls = [];
  const core = new Proxy({}, {
    get: (_target, method) => async (params) => {
      calls.push({ method, params });
      return { marker: method };
    }
  });
  const ctx = vm.createContext({
    Buffer,
    Date,
    getTokenboxCore: () => core,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }
  });
  vm.runInContext(main.slice(main.indexOf("function normalizeTokenboxFilter("), main.indexOf("function setAppMenu(")), ctx);
  vm.runInContext(main.slice(main.indexOf('  ipcMain.handle("tokenbox:status"'), main.indexOf('  ipcMain.handle("homework-variance:status"')), ctx);

  assert.equal(handlers.size, 11);
  const refresh = handlers.get("tokenbox:refresh");
  const cachedRes = await refresh({}, { filter: { provider: "codex" }, cachedOnly: true });
  assert.equal(cachedRes.success, true);
  assert.equal(calls[0].method, "get_dashboard");

  const fullRes = await refresh({}, { filter: { provider: "codex" } });
  assert.equal(fullRes.success, true);
  assert.equal(calls[1].method, "refresh_dashboard");
});

test("standalone TokenBox server serves health, dashboard API and persists custom rates", async (t) => {
  const f = await setupFixture(t);
  const userDataRoot = path.join(f.root, "userdata");
  await fs.mkdir(path.join(userDataRoot, "tokenbox"), { recursive: true });

  const { server, url } = await startServer({
    port: 0,
    open: false,
    userDataRoot,
    homeDir: f.homeDir,
    hermesDbPath: null
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const health = await fetch(`${url}health`).then((r) => r.json());
  assert.equal(health.ok, true);

  const html = await fetch(url).then((r) => r.text());
  assert.match(html, /TokenBox 独立统计看板/);

  const refreshed = await fetch(`${url}api/refresh`).then((r) => r.json());
  assert.equal(refreshed.success, true);
  assert.equal(refreshed.dashboard.totals.total_tokens, 1280000);

  const postRes = await fetch(`${url}api/custom-rates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rates: {
        "claude-opus-5": { input: "15", output: "75", cache_read: "1.5", cache_write: "18.75" },
        "bad-model": { input: "-5", output: "abc" }
      }
    })
  }).then((r) => r.json());
  assert.equal(postRes.success, true);
  assert.deepEqual(postRes.rates, {
    "claude-opus-5": { input: "15", output: "75", cache_read: "1.5", cache_write: "18.75" }
  });
  assert.deepEqual(normalizeCustomRates({ ok: { input: "1", output: "2" } }), {
    ok: { input: "1", output: "2", cache_read: "0", cache_write: "0" }
  });
});

test("OLAP cube computes exact period comparison, top sessions, forecast, and diagnostics", async (t) => {
  const f = await setupFixture(t);
  await f.core.refresh_dashboard({});

  const singleDay = await f.core.get_dashboard({ filter: { from: "2026-07-20", to: "2026-07-20" } });
  const cmp = singleDay.dashboard.comparison;
  assert.ok(cmp, "finite date range must return previous-window comparison");
  assert.equal(cmp.previous_from, "2026-07-19");
  assert.equal(cmp.previous_to, "2026-07-19");
  assert.equal(cmp.previous_total_tokens, 1100000);
  assert.equal(cmp.total_tokens_delta, 180000 - 1100000);

  const all = await f.core.get_dashboard({});
  assert.equal(all.dashboard.comparison, null);
  assert.equal(all.dashboard.top_sessions.length, 2);
  assert.equal(all.dashboard.top_sessions[0].session_id, "codex-s1");
  assert.equal(all.dashboard.top_sessions[0].total_tokens, 1100000);
  assert.ok(all.dashboard.forecast.daily_burn_tokens > 0);
  assert.ok(Array.isArray(all.dashboard.insights) && all.dashboard.insights.length > 0);
  assert.ok(all.dashboard.insights.some((i) => i.kind === "positive"));

  // Inverted-index evidence lookup must match exact event count and order.
  const ev = await f.core.get_evidence({ model: "gpt-5.6-luna" });
  assert.equal(ev.evidence.length, 1);
  assert.equal(ev.evidence[0].session_id, "codex-s1");
});
