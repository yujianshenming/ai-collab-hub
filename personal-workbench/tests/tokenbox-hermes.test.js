'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { readUsage, defaultHermesDbPath } = require('../tokenbox-hermes.js');

const HASH = 'c'.repeat(64);

const USAGE_SCHEMA = `CREATE TABLE session_model_usage (
  session_id TEXT NOT NULL, model TEXT NOT NULL,
  billing_provider TEXT, billing_base_url TEXT, billing_mode TEXT, task TEXT,
  api_call_count INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0, actual_cost_usd REAL NOT NULL DEFAULT 0,
  cost_status TEXT, cost_source TEXT, first_seen REAL NOT NULL, last_seen REAL NOT NULL,
  PRIMARY KEY (session_id, model, billing_provider, billing_base_url, billing_mode, task))`;

const SESSIONS_SCHEMA = 'CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL NOT NULL, ended_at REAL)';

function row(overrides = {}) {
  return {
    session_id: 'session-1', model: 'gpt-5.6-sol',
    billing_provider: 'openai', billing_base_url: 'https://api.openai.com', billing_mode: 'api', task: 'main',
    api_call_count: 3, input_tokens: 120, output_tokens: 45, cache_read_tokens: 10, cache_write_tokens: 2,
    reasoning_tokens: 5, estimated_cost_usd: 0, actual_cost_usd: 0, cost_status: 'estimated', cost_source: 'litellm',
    first_seen: 1756500000.5, last_seen: 1756500300.5, ...overrides
  };
}

function name(identity) {
  return createHash('sha256').update('Hermes').update('\0').update('session-1').update('\0')
    .update('gpt-5.6-sol').update('\0').update(identity).digest('hex');
}

async function makeDb(t, { schema = USAGE_SCHEMA, rows = [], sessions = null } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenbox-hermes-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state.db');
  const db = new DatabaseSync(file);
  db.exec(schema);
  if (sessions) {
    db.exec(SESSIONS_SCHEMA);
    const insert = db.prepare('INSERT INTO sessions (id, started_at, ended_at) VALUES (?, ?, ?)');
    for (const [id, started] of sessions) insert.run(id, started, null);
  }
  if (rows.length) {
    const columns = Object.keys(rows[0]);
    const insert = db.prepare(`INSERT INTO session_model_usage (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
    for (const value of rows) insert.run(...columns.map((column) => value[column]));
  }
  db.close();
  return file;
}

test('usage rows map onto canonical Hermes events', async (t) => {
  const file = await makeDb(t, { rows: [row()] });
  const report = readUsage(file, HASH);
  assert.equal(report.rows, 1);
  assert.equal(report.skipped, 0);
  assert.deepEqual(report.events, [{
    event_id: name(['openai', 'https://api.openai.com', 'api', 'main'].join('\u0000')),
    provider: 'hermes', timestamp: new Date(1756500300.5 * 1000).toISOString(),
    session_id: 'session-1', request_id: 'gpt-5.6-sol:openai:https://api.openai.com:api:main',
    model_raw: 'gpt-5.6-sol', input_tokens: 120, output_tokens: 45, cache_write_tokens: 2,
    cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, cache_read_tokens: 10,
    raw_input_tokens: 120, context_tokens: 132, requests: 3, source_file_hash: HASH, source_offset: 0
  }]);
});

test('row identity survives counter growth so refreshes replace instead of duplicate', async (t) => {
  const before = readUsage(await makeDb(t, { rows: [row({ input_tokens: 120 })] }), HASH).events[0];
  const after = readUsage(await makeDb(t, { rows: [row({ input_tokens: 900, api_call_count: 7 })] }), HASH).events[0];
  assert.equal(after.event_id, before.event_id);
  assert.equal(after.input_tokens, 900);
  assert.equal(after.requests, 7);
});

test('billing identity distinguishes otherwise identical rows and unusable rows are skipped', async (t) => {
  const file = await makeDb(t, {
    rows: [
      row({ task: 'main' }),
      row({ task: 'subagent' }),
      row({ task: 'no-session', session_id: ' ' }),
      row({ task: 'no-model', model: '' }),
      row({ task: 'bad-counter', input_tokens: 'abc' }),
      row({ task: 'float-counter', output_tokens: 1.5 }),
      row({ task: 'zero', input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }),
      row({ task: 'overflow', input_tokens: Number.MAX_SAFE_INTEGER, cache_read_tokens: 1 }),
      row({ task: 'null-identity', task: null })
    ]
  });
  const report = readUsage(file, HASH);
  assert.equal(report.rows, 9);
  assert.equal(report.skipped, 6);
  assert.equal(report.events.length, 3);
  assert.notEqual(report.events[0].event_id, report.events[1].event_id);
  assert.equal(report.events[2].request_id, 'gpt-5.6-sol:openai:https://api.openai.com:api:');
  assert.deepEqual(report.events.map((event) => event.model_raw), ['gpt-5.6-sol', 'gpt-5.6-sol', 'gpt-5.6-sol']);
});

test('optional columns default honestly: unknown call counts stay unknown', async (t) => {
  const file = await makeDb(t, {
    schema: 'CREATE TABLE session_model_usage (session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER)',
    rows: [{ session_id: 'legacy', model: 'claude-sonnet-4-6', input_tokens: 12, output_tokens: 3 }]
  });
  const [event] = readUsage(file, HASH).events;
  assert.equal(event.timestamp, '');
  assert.equal(event.requests, null);
  assert.equal(event.cache_read_tokens, 0);
  assert.equal(event.context_tokens, 12);
  assert.equal(event.request_id, 'claude-sonnet-4-6::::');
});

test('session start only contributes when the sessions table carries id and started_at', async (t) => {
  const nullable = `CREATE TABLE session_model_usage (
    session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
    first_seen REAL, last_seen REAL)`;
  const joined = await makeDb(t, {
    schema: nullable, sessions: [['session-1', 1756500000], ['session-2', 1756500600]],
    rows: [
      { session_id: 'session-1', model: 'gpt-5.6-sol', input_tokens: 5, output_tokens: 1, first_seen: null, last_seen: null },
      { session_id: 'session-2', model: 'gpt-5.6-sol', input_tokens: 6, output_tokens: 1, first_seen: null, last_seen: 1756500700 },
      { session_id: 'missing', model: 'gpt-5.6-sol', input_tokens: 7, output_tokens: 1, first_seen: null, last_seen: null }
    ]
  });
  assert.deepEqual(readUsage(joined, HASH).events.map((event) => event.timestamp),
    [new Date(1756500000 * 1000).toISOString(), new Date(1756500700 * 1000).toISOString(), '']);
  const legacy = await makeDb(t, {
    schema: nullable, sessions: [['session-1', 1756500000]],
    rows: [{ session_id: 'session-1', model: 'gpt-5.6-sol', input_tokens: 5, output_tokens: 1, first_seen: null, last_seen: null }]
  });
  const db = new DatabaseSync(legacy);
  db.exec('DROP TABLE sessions');
  db.exec('CREATE TABLE sessions (session_id TEXT PRIMARY KEY, started TEXT)');
  db.close();
  assert.equal(readUsage(legacy, HASH).events[0].timestamp, '');
});

test('unusable databases fail with generic errors instead of leaking paths or rows', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenbox-hermes-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const empty = path.join(root, 'empty.db');
  new DatabaseSync(empty).close();
  assert.throws(() => readUsage(empty, HASH), /session_model_usage/);
  assert.throws(() => readUsage('relative.db', HASH), /absolute/);
  assert.throws(() => readUsage(empty, ''), /source hash/);
  const partial = path.join(root, 'partial.db');
  const db = new DatabaseSync(partial);
  db.exec('CREATE TABLE session_model_usage (session_id TEXT, model TEXT, input_tokens INTEGER)');
  db.close();
  assert.throws(() => readUsage(partial, HASH), /missing output_tokens/);
  assert.throws(() => readUsage(path.join(root, 'missing.db'), HASH));
});

test('the Hermes database location respects HERMES_HOME, then LOCALAPPDATA, then the profile', () => {
  const env = {
    HERMES_HOME: path.join('C:', 'hermes-home'),
    LOCALAPPDATA: path.join('C:', 'Local'),
    USERPROFILE: path.join('C:', 'Users', 'fixture')
  };
  const home = path.join(env.HERMES_HOME, 'state.db');
  const local = path.join(env.LOCALAPPDATA, 'hermes', 'state.db');
  const profile = path.join(env.USERPROFILE, '.hermes', 'state.db');
  assert.equal(defaultHermesDbPath(env, (candidate) => [home, local, profile].includes(candidate)), home);
  assert.equal(defaultHermesDbPath(env, (candidate) => [local, profile].includes(candidate)), local);
  assert.equal(defaultHermesDbPath(env, (candidate) => candidate === profile), profile);
  assert.equal(defaultHermesDbPath(env, () => false), null);
  assert.equal(defaultHermesDbPath({ HOME: env.USERPROFILE }, (candidate) => candidate === profile), profile);
  assert.equal(defaultHermesDbPath({}, () => true), null);
  assert.equal(defaultHermesDbPath({ HERMES_HOME: '', LOCALAPPDATA: '' }, () => true), null);
});
