const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const corePath = path.resolve(__dirname, '../tokenbox-core.js');
const methods = ['refresh_dashboard', 'get_dashboard', 'get_evidence', 'export_dashboard',
  'get_audit_summary', 'export_audit_report', 'import_relay', 'get_reconciliation',
  'export_reconciliation', 'backup_database', 'rebuild_usage_ledger'];
const jsonl = (...rows) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const timestamp = '2026-07-19T12:00:00Z';
// Daily buckets follow the local calendar, exactly like the dashboard.
const localDate = (ms) => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
function codex({ input = 100, output = 20, cached = 20, time = timestamp, model = 'gpt-5.6-luna' } = {}) {
  return jsonl(
    { type: 'session_meta', payload: { id: 'codex-session' } },
    { type: 'turn_context', payload: { model, turn_id: 'turn-1' } },
    codexUsage(input, output, cached, time));
}
function codexUsage(input, output, cached, time = timestamp) {
  return { type: 'event_msg', timestamp: time, payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: input, output_tokens: output, cached_input_tokens: cached }
  } } };
}
function claude({ output = 10, time = timestamp, id = 'message-1', model = 'claude-opus-4-8' } = {}) {
  return { type: 'assistant', sessionId: 'claude-session', uuid: `uuid-${output}`, timestamp: time,
    message: { id, model, content: [{ type: 'text', text: 'SYNTHETIC_PRIVATE_BODY' }],
      usage: { input_tokens: 100, output_tokens: output, cache_creation_input_tokens: 20,
        cache_read_input_tokens: 30 } }, credential: 'SYNTHETIC_PRIVATE_CREDENTIAL' };
}
async function fixture(t, populate = true, options = {}) {
  let exported;
  try { exported = require(corePath); } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  assert.equal(typeof exported?.createTokenboxCore, 'function', 'native TokenBox core must exist');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenbox-core-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const homeDir = path.join(root, 'home');
  const dataDir = path.join(root, 'data');
  await fs.mkdir(homeDir);
  const codexFile = path.join(homeDir, '.codex', 'sessions', '2026', 'usage.jsonl');
  const claudeFile = path.join(homeDir, '.claude', 'projects', 'synthetic', 'usage.jsonl');
  const grokFile = path.join(homeDir, '.grok', 'sessions', 'escaped', 'grok-session', 'updates.jsonl');
  if (populate) {
    await fs.mkdir(path.dirname(codexFile), { recursive: true });
    await fs.mkdir(path.dirname(claudeFile), { recursive: true });
    await fs.writeFile(codexFile, codex());
    await fs.writeFile(claudeFile, jsonl(claude()));
  }
  if (options.grok) {
    await fs.mkdir(path.dirname(grokFile), { recursive: true });
    await fs.writeFile(grokFile, jsonl(...options.grok));
  }
  const create = () => exported.createTokenboxCore({ dataDir, homeDir, hermesDbPath: options.hermesDbPath ?? null });
  const store = require('../tokenbox-store.js').createTokenboxStore(dataDir);
  return { root, homeDir, dataDir, codexFile, claudeFile, grokFile, core: create(), create, store };
}
const grokTurn = (input, { read = 0, calls = 1, model = 'grok-4.5', time = 1758000000 } = {}) => ({
  method: '_x.ai/session/update', timestamp: time,
  params: { update: { sessionUpdate: 'turn_completed', usage: {
    inputTokens: input, outputTokens: 0, cachedReadTokens: read, cacheCreationTokens: 0,
    modelUsage: { [model]: { inputTokens: input, cachedReadTokens: read, cacheCreationTokens: 0, modelCalls: calls } } } } }
});
const HERMES_SCHEMA = `CREATE TABLE session_model_usage (
  session_id TEXT NOT NULL, model TEXT NOT NULL,
  billing_provider TEXT, billing_base_url TEXT, billing_mode TEXT, task TEXT,
  api_call_count INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0, actual_cost_usd REAL NOT NULL DEFAULT 0,
  cost_status TEXT, cost_source TEXT, first_seen REAL NOT NULL, last_seen REAL NOT NULL,
  PRIMARY KEY (session_id, model, billing_provider, billing_base_url, billing_mode, task))`;
async function hermesDb(root, rows) {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(root, 'hermes', 'state.db');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(HERMES_SCHEMA);
  const columns = Object.keys(rows[0]);
  const insert = db.prepare(`INSERT INTO session_model_usage (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
  for (const row of rows) insert.run(...columns.map((column) => row[column]));
  db.close();
  return file;
}
function relay(overrides = {}) {
  return { date: '2026-07-19', model: 'gpt-5.6-luna', provider: 'codex', requests: 1,
    input_tokens: 80, output_tokens: 20, cache_read_tokens: 20, actual_cost: '0.000202', ...overrides };
}
async function imported(core, rows, source_name = 'synthetic.csv') {
  return core.import_relay({ content: JSON.stringify(rows), source_name });
}

// Tests use real scanner/pricing/store modules; fs mocks only inject IO races/failures.
test('exports exactly the asynchronous wrapped public interface', async t => {
  const { core } = await fixture(t, false);
  assert.deepEqual(Object.keys(core).sort(), [...methods].sort());
  const pending = core.get_dashboard({});
  assert.ok(pending instanceof Promise);
  assert.deepEqual(Object.keys(await pending), ['dashboard']);
  assert.equal((await core.get_dashboard({})).dashboard.totals.actual_cost, null);
  assert.equal((await core.get_reconciliation({})).reconciliation.status, 'EMPTY');
});

test('fixed hand-calculated usage and decimal costs survive two refreshes and restart', async t => {
  const f = await fixture(t);
  const first = await f.core.refresh_dashboard({});
  assert.equal(first.scan.files_scanned, 2);
  assert.equal(first.dashboard.totals.total_tokens, 280);
  assert.equal(first.dashboard.totals.official_cost, '0.001092');
  assert.equal(first.dashboard.totals.input_tokens, 180);
  assert.equal(first.dashboard.totals.requests, 2);
  assert.equal(first.dashboard.totals.actual_cost, null);
  assert.deepEqual(first.dashboard.models.map(row => row.provider), ['Claude Code', 'Codex']);
  assert.equal(first.dashboard.data_as_of, timestamp);
  const second = await f.core.refresh_dashboard({});
  assert.equal(second.scan.files_reused, 2);
  assert.equal(second.scan.events_added, 0);
  assert.deepEqual(second.dashboard.totals, first.dashboard.totals);
  assert.deepEqual((await f.create().get_dashboard({})).dashboard.totals, first.dashboard.totals);
});

test('incremental Codex deltas deduplicate request counts, including model and daily rows', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await fs.appendFile(f.codexFile, jsonl(codexUsage(150, 30, 30)));
  const { dashboard, scan } = await f.core.refresh_dashboard({});
  assert.equal(scan.files_reused, 1);
  assert.equal(dashboard.totals.total_tokens, 340);
  assert.equal(dashboard.totals.official_cost, '0.001193');
  assert.equal(dashboard.totals.requests, 2);
  assert.equal(dashboard.models.find(row => row.provider === 'Codex').requests, 1);
  assert.equal(dashboard.daily[0].requests, 2);
});

test('latest Claude snapshot replaces previous snapshot across files deterministically', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await fs.appendFile(f.claudeFile, jsonl(claude({ output: 30, time: '2026-07-19T13:00:00Z' })));
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 300);
  await fs.writeFile(path.join(path.dirname(f.claudeFile), 'a-copy.jsonl'), jsonl(claude()));
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 300);
  assert.equal((await f.core.get_audit_summary({})).audit.status, 'PASS');
  const evidence = (await f.core.get_evidence({ model: 'claude-opus-4-8' })).evidence;
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].output_tokens, 30);
});

test('Grok logs and the Hermes database join the same dashboard, evidence and audit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenbox-core-extra-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const hermesDbPath = await hermesDb(root, [{
    session_id: 'hermes-session', model: 'gpt-5.6-sol',
    billing_provider: 'openai', billing_base_url: 'https://api.openai.com', billing_mode: 'api', task: 'main',
    api_call_count: 3, input_tokens: 120, output_tokens: 45, cache_read_tokens: 10, cache_write_tokens: 2,
    reasoning_tokens: 0, estimated_cost_usd: 0, actual_cost_usd: 0, cost_status: 'estimated', cost_source: 'litellm',
    first_seen: 1756500000.5, last_seen: 1756500300.5
  }]);
  const f = await fixture(t, false, { grok: [grokTurn(1000, { read: 400, calls: 3 })], hermesDbPath });
  const first = await f.core.refresh_dashboard({});
  assert.equal(first.scan.files_scanned, 2);
  assert.equal(first.dashboard.totals.total_tokens, 1177);
  assert.equal(first.dashboard.totals.requests, 6);
  assert.equal(first.dashboard.totals.official_cost, '0.0033675');
  assert.equal(first.dashboard.totals.cost_status, '官方估算');
  assert.equal(first.dashboard.totals.unknown_model_count, 0);
  assert.equal(first.dashboard.data_as_of, '2025-09-16T05:20:00.000Z');
  assert.deepEqual(first.dashboard.models.map(row => [row.provider, row.model, row.cost_status]),
    [['Hermes', 'gpt-5.6-sol', '官方估算'], ['Grok', 'grok-4.5', '官方估算']]);
  assert.deepEqual(first.dashboard.daily.map(row => [row.date, row.requests]),
    [[localDate(1756500300500), 3], [localDate(1758000000000), 3]]);
  const evidence = (await f.core.get_evidence({ model: 'grok-4.5' })).evidence;
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].requests, 3);
  assert.equal(evidence[0].session_id, 'grok-session');
  const audit = (await f.core.get_audit_summary({})).audit;
  assert.equal(audit.database_totals.total_tokens, 1177);
  assert.equal(audit.database_events, 2);
  assert.equal(audit.status, 'PASS');
  const second = await f.core.refresh_dashboard({});
  assert.equal(second.scan.files_reused, 1);
  assert.equal(second.scan.files_scanned, 1);
  assert.equal(second.scan.events_added, 0);
  assert.deepEqual(second.dashboard.totals, first.dashboard.totals);
  await fs.rm(hermesDbPath);
  await hermesDb(root, [{
    session_id: 'hermes-session', model: 'gpt-5.6-sol',
    billing_provider: 'openai', billing_base_url: 'https://api.openai.com', billing_mode: 'api', task: 'main',
    api_call_count: 9, input_tokens: 720, output_tokens: 45, cache_read_tokens: 10, cache_write_tokens: 2,
    reasoning_tokens: 0, estimated_cost_usd: 0, actual_cost_usd: 0, cost_status: 'estimated', cost_source: 'litellm',
    first_seen: 1756500000.5, last_seen: 1756500300.5
  }]);
  const third = await f.core.refresh_dashboard({});
  assert.equal(third.dashboard.totals.total_tokens, 1777);
  assert.equal(third.dashboard.totals.requests, 12);
  assert.equal(third.dashboard.models.length, 2);
  assert.equal((await f.core.get_audit_summary({})).audit.status, 'PASS');
});

test('an unusable Hermes database degrades to a warning instead of blocking the ledger', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenbox-core-extra-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const hermesDbPath = path.join(root, 'hermes', 'state.db');
  const f = await fixture(t, true, { hermesDbPath });
  const first = await f.core.refresh_dashboard({});
  assert.equal(first.scan.files_scanned, 2);
  assert.equal(first.dashboard.totals.total_tokens, 280);
  assert.deepEqual(first.scan.warnings, ['Grok log discovery: log directory not found']);
  await fs.mkdir(path.dirname(hermesDbPath), { recursive: true });
  await fs.writeFile(hermesDbPath, 'SYNTHETIC_NOT_A_DATABASE');
  const second = await f.core.refresh_dashboard({});
  assert.ok(second.scan.warnings.some(warning => warning.startsWith('Hermes usage database unavailable')));
  assert.ok(!second.scan.warnings.some(warning => warning.includes('SYNTHETIC_NOT_A_DATABASE')));
  assert.equal(second.dashboard.totals.total_tokens, 280);
});

test('truncate and same-size rewrite replace source events rather than orphan stale rows', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await fs.writeFile(f.codexFile, codex({ input: 200 }));
  await fs.utimes(f.codexFile, new Date('2026-08-01'), new Date('2026-08-01'));
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 380);
  await fs.writeFile(f.codexFile, codex({ input: 50 }));
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 230);
  assert.equal((await f.core.get_audit_summary({})).audit.status, 'PASS');
});

test('provider refresh and inclusive local-calendar filters preserve other providers', async t => {
  const f = await fixture(t);
  const localMidnight = new Date(2026, 6, 19, 0, 0, 0);
  const previous = new Date(localMidnight.getTime() - 1).toISOString();
  await fs.writeFile(f.codexFile, codex({ time: previous }));
  await fs.writeFile(f.claudeFile, jsonl(claude({ time: localMidnight.toISOString() })));
  await f.core.refresh_dashboard({});
  const filtered = await f.core.refresh_dashboard({ filter: { provider: 'claude', from: '2026-07-19', to: '2026-07-19' } });
  assert.equal(filtered.scan.files_scanned + filtered.scan.files_reused, 1);
  assert.equal(filtered.dashboard.totals.total_tokens, 160);
  assert.equal((await f.core.get_dashboard({})).dashboard.totals.total_tokens, 280);
  assert.equal((await f.core.get_dashboard({ filter: { to: '2026-07-18' } })).dashboard.totals.total_tokens, 120);
});

test('unknown models keep tokens, evidence price provenance and invalid timestamp fallback', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.codexFile, codex({ model: '=SYNTHETIC_MODEL()', time: '2026-07-19-invalid' }));
  const { dashboard } = await f.core.refresh_dashboard({});
  assert.equal(dashboard.totals.unknown_model_count, 1);
  assert.equal(dashboard.totals.total_tokens, 280);
  assert.equal(dashboard.totals.official_cost, '0.00089');
  assert.ok(dashboard.warnings.length);
  assert.equal(dashboard.data_as_of, timestamp);
  const known = (await f.core.get_evidence({ model: 'claude-opus-4-8', provider: 'claude' })).evidence[0];
  assert.ok(known.pricing_lines.length);
  assert.ok(known.pricing_basis.catalog_version);
  assert.ok(known.pricing_basis.catalog_captured_at);
  assert.ok(known.pricing_basis.source_url);
  assert.equal(known.pricing_basis.kind, 'official');
  assert.equal(known.provider, 'Claude Code');
  assert.equal(known.actual_cost, null);
  assert.equal((await f.core.get_dashboard({ filter: { from: '2026-07-19', to: '2026-07-19' } })).dashboard.totals.total_tokens, 280);
  assert.equal((await f.core.get_evidence({ filter: { provider: 'codex' }, model: 'claude-opus-4-8', provider: 'claude' })).evidence.length, 0);
});

test('missing roots are empty, bad prefixed lines and pending bytes remain visible', async t => {
  const empty = await fixture(t, false);
  const result = await empty.core.refresh_dashboard({});
  assert.equal(result.dashboard.totals.total_tokens, 0);
  assert.ok(Array.isArray(result.scan.warnings));
  const f = await fixture(t);
  await fs.appendFile(f.codexFile, 'prefix {bad json}\n{"unfinished":');
  await f.core.refresh_dashboard({});
  const { audit } = await f.core.get_audit_summary({});
  assert.ok(audit.ignored_lines >= 1);
  assert.ok(audit.pending_bytes > 0);
  assert.equal(audit.status, 'ATTENTION');
  assert.ok((await f.core.get_dashboard({})).dashboard.warnings.length);
});

test('all concurrent operations serialize and queue recovers from rejection', async t => {
  const f = await fixture(t);
  const results = await Promise.all([
    f.core.refresh_dashboard({}), imported(f.core, [relay()]),
    f.core.rebuild_usage_ledger({ provider: 'codex' }), f.core.get_dashboard({}),
    f.core.refresh_dashboard({})
  ]);
  assert.equal(results[3].dashboard.totals.total_tokens, 280);
  assert.equal((await f.store.load()).relay.length, 1);
  await assert.rejects(f.core.import_relay({ content: '{bad JSON' }));
  assert.equal((await f.core.get_dashboard({})).dashboard.totals.total_tokens, 280);
});

test('failed source read commits neither partial refresh nor partial rebuild', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  const before = await f.store.load();
  await fs.appendFile(f.codexFile, jsonl(codexUsage(150, 30, 30)));
  await fs.appendFile(f.claudeFile, jsonl(claude({ output: 50 })));
  const readFile = fs.readFile;
  t.mock.method(fs, 'readFile', async function (file, ...args) {
    if (String(file) === f.codexFile) throw Object.assign(new Error('synthetic IO failure'), { code: 'EIO' });
    return readFile.call(this, file, ...args);
  });
  await assert.rejects(f.core.refresh_dashboard({}), /read|scan|source|EIO/i);
  await assert.rejects(f.core.rebuild_usage_ledger({}), /read|scan|source|EIO/i);
  assert.deepEqual((await f.store.load()).events, before.events);
  assert.deepEqual((await f.store.load()).cursors, before.cursors);
  t.mock.restoreAll();
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 380);
});

test('unstable file never commits an ahead cursor or reusable fingerprint', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await fs.appendFile(f.codexFile, jsonl(codexUsage(150, 30, 30)));
  const before = await f.store.load();
  const readFile = fs.readFile;
  let changed = false;
  t.mock.method(fs, 'readFile', async function (file, ...args) {
    const result = await readFile.call(this, file, ...args);
    if (String(file) === f.codexFile && !changed) {
      changed = true;
      await fs.appendFile(file, jsonl(codexUsage(200, 40, 40)));
    }
    return result;
  });
  const first = await f.core.refresh_dashboard({});
  assert.equal(first.scan.unstable_files, 1);
  assert.ok(first.scan.warnings.length);
  const sourceHash = require('../tokenbox-scanner.js').sourceFileHash(f.codexFile);
  const after = await f.store.load();
  assert.ok(!after.cursors.files[sourceHash] || after.cursors.files[sourceHash].cursor.offset <= before.cursors.files[sourceHash].cursor.offset);
  t.mock.restoreAll();
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 400);
});

test('JSON relay aliases, exact scaled integers and idempotent source batch replacement', async t => {
  const f = await fixture(t);
  const content = JSON.stringify({ data: { records: [
    { 'Model Name': 'gpt-5.6-luna', day: '2026-07-19', source: 'my Codex relay',
      prompt: '1.2k', completion: '0.000001m', cached_input_tokens: '1_000', amount: '$1.2500' },
    relay({ input_tokens: '1.1', model: 'INVALID_FRACTION' }),
    relay({ input_tokens: '9007199254740992', model: 'INVALID_UNSAFE' }),
    relay({ date: '2026-02-30', model: 'INVALID_DATE' }),
    relay({ input_tokens: -1, model: 'INVALID_NEGATIVE' }), null
  ] } });
  const result = await f.core.import_relay({ content, source_name: 'bill.json' });
  assert.equal(result.import.records_imported, 1);
  assert.equal(result.import.source_hash, crypto.createHash('sha256').update(content).digest('hex'));
  assert.equal(result.import.warnings.length, 5);
  assert.match(result.import.warnings[0], /row 2/i);
  assert.doesNotMatch(JSON.stringify(result.import.warnings), /INVALID_/);
  await f.core.import_relay({ content, source_name: 'renamed.json' });
  const rows = (await f.store.load()).relay;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].input_tokens, 1200);
  assert.equal(rows[0].output_tokens, 1);
  assert.equal(rows[0].actual_cost, '1.25');
  assert.equal(rows[0].source_name, 'renamed.json');
});

test('CSV relay respects quoted commas, escaped quotes and multiline fields', async t => {
  const f = await fixture(t, false);
  const content = 'Date,Model Name,Input Tokens,Output Tokens,Amount,Provider\r\n' +
    '2026-07-19,"=odd,""model""\nname","1,200",3,0.01,claude station\r\n';
  const result = await f.core.import_relay({ content, format: 'csv', source_name: '=bill.csv' });
  assert.equal(result.import.records_imported, 1);
  const record = (await f.store.load()).relay[0];
  assert.equal(record.model_raw, '=odd,"model"\nname');
  assert.equal(record.provider, 'claude_code');
  assert.equal(record.input_tokens, 1200);
  await assert.rejects(f.core.import_relay({ content: 'model,date\n"unfinished', format: 'csv' }));
  await assert.rejects(f.core.import_relay({ content: 'x'.repeat(50 * 1024 * 1024 + 1) }), /50|large|limit/i);
});

test('reconciliation detects per-bucket mismatches even when total tokens agree', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await imported(f.core, [relay({ input_tokens: 90, output_tokens: 10 })]);
  const { reconciliation: report } = await f.core.get_reconciliation({ filter: { provider: 'codex' } });
  assert.equal(report.token_delta.total_tokens, 0);
  assert.equal(report.token_delta.input_tokens, 10);
  assert.equal(report.token_delta.output_tokens, -10);
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.rows[0].status, 'ATTENTION');
});

test('unscoped relay supersedes scoped rows without double-counting local or actual totals', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await imported(f.core, [relay(), relay({ provider: '', actual_cost: '0.5' })]);
  const report = (await f.core.get_reconciliation({ filter: { provider: 'codex' } })).reconciliation;
  assert.equal(report.local_totals.total_tokens, 120);
  assert.equal(report.relay_totals.total_tokens, 120);
  assert.equal(report.relay_actual_cost, '0.5');
  assert.equal(report.compared_records, 1);
  assert.equal(report.rows.length, 1);
  assert.ok(report.warnings.length);
  assert.equal(report.status, 'ATTENTION');
  const dashboard = (await f.core.get_dashboard({ filter: { provider: 'codex' } })).dashboard;
  assert.equal(dashboard.totals.actual_cost, '0.5');
  assert.equal((await f.core.get_evidence({ model: 'gpt-5.6-luna' })).evidence[0].actual_cost, null);
});

test('currency mismatch is visible and mixed money is never silently summed as USD', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await imported(f.core, [relay({ currency: 'EUR', actual_cost: '1' })]);
  let report = (await f.core.get_reconciliation({ filter: { provider: 'codex' } })).reconciliation;
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.cost_currency, 'EUR');
  assert.equal(report.cost_delta, null);
  assert.ok(report.warnings.some(w => /currenc/i.test(w)));
  await imported(f.core, [relay({ currency: 'USD', actual_cost: '2' })]);
  report = (await f.core.get_reconciliation({})).reconciliation;
  assert.equal(report.cost_currency, 'MIXED');
  assert.equal(report.relay_actual_cost, null);
  assert.deepEqual(report.actual_cost_by_currency, { EUR: '1', USD: '2' });
  assert.equal((await f.core.get_dashboard({})).dashboard.totals.actual_cost, null);
});

test('independent audit passes and caches stable source reports but export bypasses cache', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  const first = (await f.core.get_audit_summary({})).audit;
  assert.equal(first.status, 'PASS');
  assert.equal(first.source_raw_usage_rows, 2);
  assert.equal(first.source_unique_events, 2);
  assert.equal(first.source_totals.total_tokens, 280);
  assert.equal(first.files_rebuilt, 2);
  assert.equal(first.models.length, 2);
  const second = (await f.core.get_audit_summary({})).audit;
  assert.equal(second.files_reused, 2);
  const readFile = fs.readFile;
  let reads = 0;
  t.mock.method(fs, 'readFile', async function (file, ...args) {
    if (String(file).endsWith('.jsonl') && String(file).includes(`${path.sep}home${path.sep}`)) reads++;
    return readFile.call(this, file, ...args);
  });
  const exported = JSON.parse((await f.core.export_audit_report({ format: 'json' })).content);
  assert.equal(reads, 2);
  assert.equal(exported.audit_mode, 'full');
  assert.equal(exported.files_rebuilt, 2);
  const markdown = (await f.core.export_audit_report({ format: 'markdown' })).content;
  for (const metric of ['source_raw_usage_rows', 'missing_event_ids', 'field_mismatches', 'pending_bytes']) assert.ok(markdown.includes(metric));
  assert.ok(markdown.includes('gpt-5.6-luna'));
});

test('audit compares all semantic pricing fields and reports tampered, missing and extra events', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  const snapshot = await f.store.load();
  const original = structuredClone(snapshot.events);
  snapshot.events[0].context_tokens += 1;
  await f.store.save(snapshot);
  assert.equal((await f.core.get_audit_summary({})).audit.field_mismatches, 1);
  snapshot.events = [original[0], { ...original[1], event_id: 'f'.repeat(64) }];
  await f.store.save(snapshot);
  const { audit } = await f.core.get_audit_summary({});
  assert.equal(audit.missing_event_ids, 1);
  assert.equal(audit.extra_event_ids, 1);
  assert.equal(audit.status, 'ATTENTION');
});

test('backup and provider-scoped rebuild preserve relay and other provider events', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  await imported(f.core, [relay()]);
  const before = await f.store.load();
  const { backup_path } = await f.core.backup_database();
  assert.ok(path.isAbsolute(backup_path));
  assert.ok(await fs.stat(backup_path));
  await fs.writeFile(f.codexFile, codex({ input: 50 }));
  const result = await f.core.rebuild_usage_ledger({ provider: 'codex' });
  assert.ok(path.isAbsolute(result.rebuild.backup_path));
  const after = await f.store.load();
  assert.deepEqual(after.relay, before.relay);
  assert.deepEqual(after.events.filter(e => e.provider === 'claude_code'), before.events.filter(e => e.provider === 'claude_code'));
  assert.equal((await f.core.get_dashboard({})).dashboard.totals.total_tokens, 230);
});

test('exports whole views, safe CSV formula text, and never persist raw source content', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.codexFile, codex({ model: '=SUM(1,2)' }));
  await f.core.refresh_dashboard({});
  await imported(f.core, [relay({ model: '=SUM(1,2)', prompt_body: 'SYNTHETIC_PRIVATE_BODY', api_key: 'SYNTHETIC_PRIVATE_CREDENTIAL' })], '=bill.csv');
  const dashboard = JSON.parse((await f.core.export_dashboard({ format: 'json' })).content);
  assert.ok(dashboard.models && dashboard.daily && dashboard.totals);
  const csv = (await f.core.export_dashboard({ format: 'csv' })).content;
  assert.match(csv, /summary/);
  assert.match(csv, /daily/);
  assert.match(csv, /'=SUM/);
  const reconciliation = (await f.core.export_reconciliation({ format: 'csv' })).content;
  assert.match(reconciliation, /token_delta.input_tokens|input_delta/);
  assert.match(reconciliation, /'=SUM/);
  assert.match(reconciliation, /'=bill/);
  const evidence = (await f.core.get_evidence({ model: 'claude-opus-4-8' })).evidence;
  const persisted = JSON.stringify(await f.store.load());
  for (const value of [persisted, JSON.stringify(evidence), csv, reconciliation]) {
    assert.doesNotMatch(value, /SYNTHETIC_PRIVATE_|prompt_body|api_key/);
    assert.ok(!value.includes(f.homeDir));
  }
  await assert.rejects(f.core.export_dashboard({ format: 'html' }), /format/i);
});

test('JSON number lexemes are validated without floating-point rounding into valid integers', async t => {
  const f = await fixture(t, false);
  const content = '[{"date":"2026-07-19","model":"gpt-5.6-luna","input_tokens":9007199254740990.5},'
    + '{"date":"2026-07-19","model":"gpt-5.6-luna","input_tokens":1.00000000000000001},'
    + '{"date":"2026-07-19","model":"gpt-5.6-luna","input_tokens":1,"actual_cost":123456789.1234567891}]';
  const result = await f.core.import_relay({ content });
  assert.equal(result.import.records_imported, 1);
  assert.equal(result.import.warnings.length, 2);
  assert.equal((await f.store.load()).relay[0].actual_cost, '123456789.1234567891');
  await assert.rejects(f.core.import_relay({ content: '{1:2}' }), /JSON/i);
});

test('data_as_of rejects non-RFC3339 24-hour timestamps and evidence sorts valid times first', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.claudeFile, jsonl(
    claude({ id: 'valid', time: '2026-07-19T10:00:00Z' }),
    claude({ id: 'bad-hour', time: '2026-07-20T24:00:00Z' }),
    claude({ id: 'no-time', time: '' }),
    claude({ id: 'newest', time: '2026-07-19T13:00:00Z' })));
  const { dashboard } = await f.core.refresh_dashboard({});
  assert.equal(dashboard.data_as_of, '2026-07-19T13:00:00Z');
  const { evidence } = await f.core.get_evidence({ model: 'claude-opus-4-8' });
  assert.deepEqual(evidence.slice(0, 2).map(e => e.request_id), ['newest', 'valid']);
});

test('corrupt ledger stays visible as ATTENTION even when all source roots are absent', async t => {
  const f = await fixture(t, false);
  await f.core.refresh_dashboard({});
  await fs.writeFile(path.join(f.dataDir, 'ledger.ndjson'), 'SYNTHETIC_PRIVATE_CREDENTIAL bad ledger\n');
  const core = f.create();
  const { audit } = await core.get_audit_summary({});
  assert.equal(audit.status, 'ATTENTION');
  assert.equal(audit.database_events, 0);
  assert.ok(audit.warnings.some(w => /corrupt/i.test(w)));
  assert.doesNotMatch(JSON.stringify(audit), /SYNTHETIC_PRIVATE_CREDENTIAL/);
  assert.ok((await core.get_dashboard({})).dashboard.warnings.some(w => /corrupt/i.test(w)));
});

test('audit ignores duplicate physical offsets but compares raw input and duration pricing buckets', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  const snapshot = await f.store.load();
  const target = snapshot.events.find(e => e.provider === 'claude_code');
  target.source_offset += 5;
  target.source_file_hash = 'e'.repeat(64);
  await f.store.save(snapshot);
  assert.equal((await f.core.get_audit_summary({})).audit.status, 'PASS');
  target.raw_input_tokens += 1;
  target.cache_write_1h_tokens += 1;
  target.cache_write_5m_tokens -= 1;
  await f.store.save(snapshot);
  const { audit } = await f.core.get_audit_summary({});
  assert.equal(audit.field_mismatches, 1);
  assert.equal(audit.token_delta, undefined);
  assert.equal(audit.status, 'ATTENTION');
});

test('fingerprint reuse avoids source reads; scans yield and parse only the grown cursor', async t => {
  const f = await fixture(t);
  await f.core.refresh_dashboard({});
  const originalRead = fs.readFile;
  let reads = 0;
  t.mock.method(fs, 'readFile', async function (file, ...args) {
    if ([f.codexFile, f.claudeFile].includes(String(file))) reads++;
    return originalRead.call(this, file, ...args);
  });
  await f.core.refresh_dashboard({});
  assert.equal(reads, 0);
  const scanner = require('../tokenbox-scanner.js');
  const originalScan = scanner.scanJsonl;
  const offsets = [];
  let yielded = false;
  t.mock.method(scanner, 'scanJsonl', function (provider, bytes, hash, cursor) {
    offsets.push(cursor.offset || 0);
    setImmediate(() => { yielded = true; });
    return originalScan(provider, bytes, hash, cursor);
  });
  await fs.appendFile(f.codexFile, jsonl(codexUsage(150, 30, 30)));
  await f.core.refresh_dashboard({});
  assert.equal(reads, 1);
  assert.ok(offsets[0] > 0);
  assert.equal(yielded, true);
});

test('removing the newest Claude snapshot restores the older cross-file snapshot on reset', async t => {
  const f = await fixture(t);
  const newer = path.join(path.dirname(f.claudeFile), 'newer.jsonl');
  await fs.writeFile(newer, jsonl(claude({ output: 50, time: '2026-07-19T15:00:00Z' })));
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 320);
  await fs.writeFile(newer, '');
  assert.equal((await f.core.refresh_dashboard({})).dashboard.totals.total_tokens, 280);
  assert.equal((await f.core.get_audit_summary({})).audit.status, 'PASS');
});

test('full audit reports zero placeholders and unstable reads without caching them', async t => {
  const f = await fixture(t);
  const zero = claude({ id: 'placeholder' });
  zero.message.usage = { input_tokens: 0, output_tokens: 0 };
  await fs.appendFile(f.claudeFile, jsonl(zero));
  await f.core.refresh_dashboard({});
  assert.equal((await f.core.get_audit_summary({})).audit.zero_usage_placeholders, 1);
  const originalRead = fs.readFile;
  let changed = false;
  t.mock.method(fs, 'readFile', async function (file, ...args) {
    const bytes = await originalRead.call(this, file, ...args);
    if (String(file) === f.codexFile && !changed) {
      changed = true;
      await fs.appendFile(file, jsonl(codexUsage(150, 30, 30)));
    }
    return bytes;
  });
  const audit = JSON.parse((await f.core.export_audit_report({ format: 'json' })).content);
  assert.equal(audit.unstable_files, 1);
  assert.equal(audit.status, 'ATTENTION');
  t.mock.restoreAll();
  const next = (await f.core.get_audit_summary({})).audit;
  assert.equal(next.files_rebuilt, 1);
  assert.equal(next.missing_event_ids, 1);
});
