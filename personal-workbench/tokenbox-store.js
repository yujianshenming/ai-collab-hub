'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const FILES = ['ledger.ndjson', 'cursors.json', 'relay.ndjson', 'state.json'];
const JOURNAL = '.transaction.json';
const TOKEN_FIELDS = ['input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens'];
const EVENT_COUNTERS = [...TOKEN_FIELDS, 'cache_write_5m_tokens', 'cache_write_1h_tokens', 'source_offset'];
const EVENT_STRINGS = ['event_id', 'provider', 'timestamp', 'session_id', 'request_id', 'model_raw', 'source_file_hash'];
const RELAY_STRINGS = ['record_id', 'source_hash', 'source_name', 'provider', 'date', 'model_raw', 'actual_cost', 'currency'];
const SCAN_COUNTERS = ['files_scanned', 'files_reused', 'events_added', 'pending_bytes'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCounter = (value) => Number.isSafeInteger(value) && value >= 0;
const isString = (value) => typeof value === 'string';
const isNullableString = (value) => value == null || isString(value);
const isProvider = (value) => ['codex', 'claude_code', 'grok', 'hermes'].includes(value);
const isHash = (value) => isString(value) && /^[a-f\d]{64}$/i.test(value);
const pick = (value, fields) => Object.fromEntries(fields.map((field) => [field, value[field]]));

function requireValid(condition, dataset) {
  if (!condition) throw new Error(`Invalid TokenBox ${dataset} schema`);
}

function normalizeEvent(value) {
  requireValid(isObject(value)
    && isString(value.event_id) && value.event_id.trim().length > 0
    && isProvider(value.provider)
    && isString(value.timestamp) && isString(value.session_id)
    && isString(value.request_id) && isString(value.model_raw)
    && isHash(value.source_file_hash)
    && isCounter(value.input_tokens) && isCounter(value.output_tokens)
    && isCounter(value.cache_write_tokens) && isCounter(value.cache_read_tokens)
    && isCounter(value.cache_write_5m_tokens) && isCounter(value.cache_write_1h_tokens)
    && isCounter(value.source_offset)
    && (value.requests == null || isCounter(value.requests))
    && (value.raw_input_tokens == null || isCounter(value.raw_input_tokens))
    && (value.context_tokens == null || isCounter(value.context_tokens)), 'event');
  return {
    event_id: value.event_id,
    provider: value.provider,
    timestamp: value.timestamp,
    session_id: value.session_id,
    request_id: value.request_id,
    model_raw: value.model_raw,
    source_file_hash: value.source_file_hash,
    input_tokens: value.input_tokens,
    output_tokens: value.output_tokens,
    cache_write_tokens: value.cache_write_tokens,
    cache_read_tokens: value.cache_read_tokens,
    cache_write_5m_tokens: value.cache_write_5m_tokens,
    cache_write_1h_tokens: value.cache_write_1h_tokens,
    source_offset: value.source_offset,
    raw_input_tokens: value.raw_input_tokens ?? null,
    context_tokens: value.context_tokens ?? null,
    requests: isCounter(value.requests) ? value.requests : null
  };
}

function normalizeRelay(value) {
  requireValid(isObject(value)
    && isString(value.record_id) && value.record_id.trim().length > 0
    && isHash(value.source_hash) && isString(value.source_name)
    && isString(value.provider) && isString(value.date)
    && isString(value.model_raw) && isString(value.actual_cost)
    && isString(value.currency)
    && isCounter(value.input_tokens) && isCounter(value.output_tokens)
    && isCounter(value.cache_write_tokens) && isCounter(value.cache_read_tokens)
    && isCounter(value.requests)
    && /^-?\d+(?:\.\d+)?$/.test(value.actual_cost), 'relay');
  return {
    record_id: value.record_id,
    source_hash: value.source_hash,
    source_name: value.source_name,
    provider: value.provider,
    date: value.date,
    model_raw: value.model_raw,
    actual_cost: value.actual_cost,
    currency: value.currency,
    input_tokens: value.input_tokens,
    output_tokens: value.output_tokens,
    cache_write_tokens: value.cache_write_tokens,
    cache_read_tokens: value.cache_read_tokens,
    requests: value.requests
  };
}

function normalizeCursorEntry(value) {
  requireValid(isObject(value) && isProvider(value.provider)
    && isObject(value.fingerprint) && isObject(value.cursor), 'cursor');
  const { fingerprint, cursor } = value;
  const validMtime = (isString(fingerprint.mtime_ns) && /^\d+$/.test(fingerprint.mtime_ns))
    || (Number.isInteger(fingerprint.mtime_ns) && fingerprint.mtime_ns >= 0);
  requireValid(isCounter(fingerprint.size) && validMtime
    && isCounter(cursor.offset) && cursor.offset <= fingerprint.size
    && ['last_cumulative', 'session_id', 'model', 'request_id'].every((field) => Object.hasOwn(cursor, field))
    && ['session_id', 'model', 'request_id'].every((field) => cursor[field] === null || isString(cursor[field]))
    && isCounter(value.pending_bytes) && isCounter(value.ignored_lines), 'cursor');
  let cumulative = null;
  if (cursor.last_cumulative !== null) {
    requireValid(isObject(cursor.last_cumulative)
      && TOKEN_FIELDS.every((field) => isCounter(cursor.last_cumulative[field])), 'cursor cumulative usage');
    cumulative = pick(cursor.last_cumulative, TOKEN_FIELDS);
  }
  return {
    provider: value.provider,
    fingerprint: pick(fingerprint, ['size', 'mtime_ns']),
    cursor: {
      offset: cursor.offset, last_cumulative: cumulative,
      session_id: cursor.session_id ?? null, model: cursor.model ?? null, request_id: cursor.request_id ?? null
    },
    pending_bytes: value.pending_bytes, ignored_lines: value.ignored_lines
  };
}

function normalizeCursors(value, warnings) {
  requireValid(isObject(value) && isObject(value.files), 'cursors');
  const files = {};
  let ignored = 0;
  for (const [hash, entry] of Object.entries(value.files)) {
    try {
      requireValid(isHash(hash), 'cursor source hash');
      files[hash] = normalizeCursorEntry(entry);
    } catch (error) {
      if (!warnings) throw error;
      ignored += 1;
    }
  }
  if (ignored) warnings.push(`cursors.json: reset ${ignored} invalid cursor(s); sources will be rescanned.`);
  return { files };
}

function defaultState() {
  return { version: 1, last_refresh: '', last_scan: null };
}

function normalizeState(value) {
  requireValid(isObject(value) && value.version === 1 && isNullableString(value.last_refresh)
    && (value.last_scan == null || (isObject(value.last_scan)
      && SCAN_COUNTERS.every((field) => isCounter(value.last_scan[field])))), 'state');
  return {
    version: 1, last_refresh: value.last_refresh ?? '',
    last_scan: value.last_scan == null ? null : pick(value.last_scan, SCAN_COUNTERS)
  };
}

function normalizeRecords(values, normalize, id) {
  requireValid(Array.isArray(values), id);
  const records = new Map();
  for (const value of values) {
    const record = normalize(value);
    records.set(record[id], record);
  }
  return [...records.values()];
}

// Only these four allowlisted datasets are ever serialized, including in the journal.
// Warnings and source paths deliberately remain outside the persistence contract.
function normalizeSnapshot(value) {
  requireValid(isObject(value), 'snapshot');
  return {
    events: normalizeRecords(value.events, normalizeEvent, 'event_id'),
    cursors: normalizeCursors(value.cursors),
    relay: normalizeRecords(value.relay, normalizeRelay, 'record_id'),
    state: normalizeState(value.state)
  };
}

function encode(snapshot) {
  const ndjson = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('');
  return {
    'ledger.ndjson': ndjson(snapshot.events),
    'cursors.json': `${JSON.stringify(snapshot.cursors)}\n`,
    'relay.ndjson': ndjson(snapshot.relay),
    'state.json': `${JSON.stringify(snapshot.state)}\n`
  };
}

async function readOptional(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function readRecords(text, name, normalize, id, warnings) {
  const records = new Map();
  let ignored = 0;
  if (text) {
    let start = 0;
    const len = text.length;
    while (start < len) {
      let end = text.indexOf('\n', start);
      if (end === -1) end = len;
      const line = text.slice(start, end);
      start = end + 1;
      if (!line || !line.trim()) continue;
      try {
        const record = normalize(JSON.parse(line));
        records.set(record[id], record);
      } catch {
        ignored += 1;
      }
    }
  }
  if (ignored) warnings.push(`${name}: skipped ${ignored} corrupt JSON/schema line(s).`);
  return { records: [...records.values()], ignored };
}

function readDocument(text, name, normalize, fallback, warnings) {
  if (text === null) return fallback();
  try {
    return normalize(JSON.parse(text));
  } catch {
    warnings.push(`${name}: invalid JSON/schema; reset to defaults.`);
    return fallback();
  }
}

async function atomicWrite(file, content) {
  // Exclusive, same-directory temporaries avoid clobbering someone else's file.
  // Never unlink the destination to make rename succeed: the old copy must survive failure.
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, file);
  } catch (error) {
    // Only our own temporary is expendable; preserve the journal and all data files.
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

/** Main supplies app.userData/tokenbox. The core serializes operations; no renderer paths. */
function createTokenboxStore(root) {
  if (!isString(root) || !path.isAbsolute(root)) throw new TypeError('TokenBox root must be an absolute path');
  root = path.resolve(root);
  const journalPath = path.join(root, JOURNAL);

  async function materialize(snapshot) {
    const datasets = encode(snapshot);
    // Ledger first is conservative even before recovery: cursors never advance ahead of events.
    for (const name of FILES) await atomicWrite(path.join(root, name), datasets[name]);
    await fs.unlink(journalPath);
  }

  async function recover() {
    const text = await readOptional(journalPath);
    if (text === null) return;
    let snapshot;
    try {
      // Validate the entire journal before touching any committed dataset.
      snapshot = normalizeSnapshot(JSON.parse(text));
    } catch {
      throw new Error('Invalid TokenBox transaction journal; recovery required');
    }
    await materialize(snapshot);
  }

  async function load() {
    await recover();
    const warnings = [];
    const [ledgerText, cursorText, relayText, stateText] = await Promise.all(
      FILES.map((name) => readOptional(path.join(root, name)))
    );
    const ledger = readRecords(ledgerText, 'ledger.ndjson', normalizeEvent, 'event_id', warnings);
    let cursors = readDocument(cursorText, 'cursors.json', (value) => normalizeCursors(value, warnings), () => ({ files: {} }), warnings);
    // Corrupt/missing ledger evidence must be rebuilt, not skipped by surviving fingerprints.
    if ((ledger.ignored || ledgerText === null) && Object.keys(cursors.files).length) {
      cursors = { files: {} };
      warnings.push('ledger.ndjson: missing/corrupt evidence; reset cursors to rescan and deduplicate sources.');
    }
    const relay = readRecords(relayText, 'relay.ndjson', normalizeRelay, 'record_id', warnings).records;
    const state = readDocument(stateText, 'state.json', normalizeState, defaultState, warnings);
    return { events: ledger.records, cursors, relay, state, warnings };
  }

  async function save(value) {
    const snapshot = normalizeSnapshot(value);
    await fs.mkdir(root, { recursive: true });
    await recover();
    // Once renamed into place, the complete snapshot is the recovery authority until
    // every data replacement succeeds. Any failure rejects and leaves it for replay.
    await atomicWrite(journalPath, `${JSON.stringify(snapshot)}\n`);
    await materialize(snapshot);
  }

  async function backup() {
    await recover();
    const defaults = encode({ events: [], cursors: { files: {} }, relay: [], state: defaultState() });
    // Copy bytes verbatim, including damaged records, so a backup preserves evidence.
    const data = await Promise.all(FILES.map(async (name) => {
      try {
        return await fs.readFile(path.join(root, name));
      } catch (error) {
        if (error.code === 'ENOENT') return Buffer.from(defaults[name]);
        throw error;
      }
    }));
    const backups = path.join(root, 'backups');
    await fs.mkdir(backups, { recursive: true });
    const stamp = new Date(Date.now()).toISOString().replace(/[:.]/g, '-');
    const destination = await fs.mkdtemp(path.join(backups, `${stamp}-`));
    for (let i = 0; i < FILES.length; i += 1) {
      await fs.writeFile(path.join(destination, FILES[i]), data[i], { flag: 'wx', mode: 0o600 });
    }
    return destination;
  }

  return { load, save, backup };
}

module.exports = { createTokenboxStore };
