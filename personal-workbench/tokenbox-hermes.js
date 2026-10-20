'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const REQUIRED_COLUMNS = ['session_id', 'model', 'input_tokens', 'output_tokens'];
const COUNTER_COLUMNS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'];
const IDENTITY_COLUMNS = ['billing_provider', 'billing_base_url', 'billing_mode', 'task'];

/** Hermes itself resolves its home from HERMES_HOME; Windows installs live under LOCALAPPDATA. */
function defaultHermesDbPath(env = process.env, exists = (candidate) => {
  try { return fs.statSync(candidate).isFile(); } catch { return false; }
}) {
  const candidates = [];
  if (env.HERMES_HOME) candidates.push(path.join(env.HERMES_HOME, 'state.db'));
  if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'hermes', 'state.db'));
  const home = env.USERPROFILE || env.HOME;
  if (home) candidates.push(path.join(home, '.hermes', 'state.db'));
  return candidates.find(exists) ?? null;
}

function usageEventId(sessionId, model, identity) {
  return createHash('sha256').update('Hermes').update('\0').update(sessionId).update('\0')
    .update(model).update('\0').update(identity).digest('hex');
}

function unixSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 1e11) return '';
  return new Date(seconds * 1000).toISOString();
}

function count(value) {
  if (value == null) return 0;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

const text = (value) => (value == null ? '' : String(value));

/**
 * Read-only view over Hermes' session_model_usage table. Rows are aggregates that
 * grow over time, so the event id stays keyed to the row identity while the token
 * counters are refreshed on every read.
 */
function readUsage(dbPath, sourceHash) {
  if (typeof dbPath !== 'string' || !path.isAbsolute(dbPath)) throw new TypeError('Hermes database path must be absolute');
  if (typeof sourceHash !== 'string' || !sourceHash) throw new TypeError('Hermes source hash must be a string');
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    throw new Error('node:sqlite is unavailable in this runtime');
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 2000');
    const columns = new Set(db.prepare('PRAGMA table_info(session_model_usage)').all().map((row) => String(row.name)));
    if (!columns.size) throw new Error('session_model_usage table not found');
    const missing = REQUIRED_COLUMNS.filter((name) => !columns.has(name));
    if (missing.length) throw new Error(`unexpected Hermes usage schema; missing ${missing.join(', ')}`);
    const optional = (name) => columns.has(name);
    const sessionColumns = db.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get().total > 0
      ? new Set(db.prepare('PRAGMA table_info(sessions)').all().map((row) => String(row.name))) : new Set();
    const hasSessionStart = sessionColumns.has('id') && sessionColumns.has('started_at');
    const select = [
      'u.session_id', 'u.model',
      ...IDENTITY_COLUMNS.map((name) => optional(name) ? `u.${name}` : `'' AS ${name}`),
      ...COUNTER_COLUMNS.map((name) => optional(name) ? `u.${name}` : `0 AS ${name}`),
      optional('api_call_count') ? 'u.api_call_count' : '0 AS api_call_count',
      optional('reasoning_tokens') ? 'u.reasoning_tokens' : '0 AS reasoning_tokens',
      optional('first_seen') ? 'u.first_seen' : 'NULL AS first_seen',
      optional('last_seen') ? 'u.last_seen' : 'NULL AS last_seen',
      hasSessionStart ? 's.started_at AS session_started_at' : 'NULL AS session_started_at'
    ].join(', ');
    const from = hasSessionStart ? 'FROM session_model_usage u LEFT JOIN sessions s ON s.id = u.session_id' : 'FROM session_model_usage u';
    const rows = db.prepare(`SELECT ${select} ${from}`).all();
    const events = [];
    let skipped = 0;
    for (const row of rows) {
      const model = text(row.model).trim();
      const session = text(row.session_id).trim();
      const input = count(row.input_tokens);
      const output = count(row.output_tokens);
      const read = count(row.cache_read_tokens);
      const write = count(row.cache_write_tokens);
      const calls = columns.has('api_call_count') ? count(row.api_call_count) : null;
      if (!model || !session || [input, output, read, write].includes(null)) { skipped += 1; continue; }
      if (input === 0 && output === 0 && read === 0 && write === 0) { skipped += 1; continue; }
      const context = input + read + write;
      if (!Number.isSafeInteger(context)) { skipped += 1; continue; }
      const identity = IDENTITY_COLUMNS.map((name) => text(row[name]).trim());
      events.push({
        event_id: usageEventId(session, model, identity.join('\u0000')),
        provider: 'hermes',
        timestamp: unixSeconds(row.last_seen) || unixSeconds(row.first_seen) || unixSeconds(row.session_started_at),
        session_id: session,
        request_id: `${model}:${identity.join(':')}`,
        model_raw: model,
        input_tokens: input,
        output_tokens: output,
        cache_write_tokens: write,
        cache_write_5m_tokens: 0,
        cache_write_1h_tokens: 0,
        cache_read_tokens: read,
        raw_input_tokens: input,
        context_tokens: context,
        // A missing or malformed call counter means unknown, never zero.
        requests: Number.isSafeInteger(calls) ? calls : null,
        source_file_hash: sourceHash,
        source_offset: 0
      });
    }
    return { events, rows: rows.length, skipped };
  } finally {
    db.close();
  }
}

module.exports = { readUsage, defaultHermesDbPath };
