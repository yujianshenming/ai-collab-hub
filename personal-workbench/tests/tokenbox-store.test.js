'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createTokenboxStore } = require('../tokenbox-store.js');

const FILES = ['ledger.ndjson', 'cursors.json', 'relay.ndjson', 'state.json'];
const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);

function event(overrides = {}) {
  return {
    event_id: 'event-1', provider: 'codex', timestamp: '2026-09-17T12:00:00Z',
    session_id: 'session-1', request_id: 'request-1', model_raw: 'gpt-5',
    input_tokens: 100, output_tokens: 20, cache_write_tokens: 0,
    cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, cache_read_tokens: 10,
    raw_input_tokens: 110, context_tokens: 110, source_file_hash: HASH, source_offset: 0,
    requests: null,
    ...overrides
  };
}

function relay(overrides = {}) {
  return {
    record_id: 'record-1', source_hash: HASH, source_name: 'synthetic-billing',
    provider: 'codex', date: '2026-09-17', model_raw: 'gpt-5', requests: 1,
    input_tokens: 100, output_tokens: 20, cache_write_tokens: 0, cache_read_tokens: 10,
    actual_cost: '0.0123456789', currency: 'USD', ...overrides
  };
}

function cursor(overrides = {}) {
  return {
    provider: 'codex', fingerprint: { size: 200, mtime_ns: '1789646400000000000' },
    cursor: {
      offset: 190,
      last_cumulative: { input_tokens: 110, output_tokens: 20, cache_read_tokens: 10, cache_write_tokens: 0 },
      session_id: 'session-1', model: 'gpt-5', request_id: 'request-1'
    },
    pending_bytes: 10, ignored_lines: 0, ...overrides
  };
}

function snapshot() {
  return {
    events: [event()], cursors: { files: { [HASH]: cursor() } }, relay: [relay()],
    state: {
      version: 1, last_refresh: '2026-09-17T12:00:00Z',
      last_scan: { files_scanned: 1, files_reused: 0, events_added: 1, pending_bytes: 10 }
    },
    warnings: []
  };
}

const emptySnapshot = () => ({
  events: [], cursors: { files: {} }, relay: [],
  state: { version: 1, last_refresh: '', last_scan: null }, warnings: []
});

async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenbox-store-test-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  return path.join(parent, 'tokenbox');
}

async function contents(root) {
  return Object.fromEntries(await Promise.all(FILES.map(async (name) => [name, await fs.readFile(path.join(root, name), 'utf8')])));
}

function failRename(t, name) {
  const original = fs.rename;
  return t.mock.method(fs, 'rename', async (from, to) => {
    if (path.basename(to) === name) throw Object.assign(new Error('injected write failure'), { code: 'EIO' });
    return original(from, to);
  });
}

test('exports only the factory and three async store operations', async (t) => {
  const root = await fixture(t);
  assert.deepEqual(Object.keys(require('../tokenbox-store.js')), ['createTokenboxStore']);
  const store = createTokenboxStore(root);
  assert.deepEqual(Object.keys(store).sort(), ['backup', 'load', 'save']);
  const result = store.load();
  assert.ok(result instanceof Promise);
  assert.deepEqual(await result, emptySnapshot());
});

test('roundtrips snapshots, upserts latest IDs and allows provider-scoped rebuild copies', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  const data = snapshot();
  const other = event({ event_id: 'event-2', provider: 'claude_code', source_file_hash: OTHER_HASH });
  data.events.push(other, event({ output_tokens: 40 }));
  data.relay.push(relay({ actual_cost: '0.03' }));
  data.cursors.files[OTHER_HASH] = cursor({ provider: 'claude_code' });
  const original = structuredClone(data);
  await store.save(data);
  assert.deepEqual(data, original, 'normalization must not mutate callers');
  const loaded = await createTokenboxStore(root).load();
  assert.deepEqual(loaded, { ...data, events: [event({ output_tokens: 40 }), other], relay: [relay({ actual_cost: '0.03' })] });
  assert.deepEqual((await fs.readdir(root)).sort(), FILES.slice().sort());
  loaded.events = loaded.events.filter((item) => item.provider !== 'codex');
  delete loaded.cursors.files[HASH];
  await store.save(loaded);
  assert.deepEqual(await store.load(), loaded);
});

test('loads duplicate NDJSON lines with the latest valid event and relay snapshots winning', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  await fs.appendFile(path.join(root, 'ledger.ndjson'), `${JSON.stringify(event({ output_tokens: 50 }))}\n`);
  await fs.appendFile(path.join(root, 'relay.ndjson'), `${JSON.stringify(relay({ actual_cost: '0.05' }))}\n`);
  const loaded = await store.load();
  assert.deepEqual(loaded.events, [event({ output_tokens: 50 })]);
  assert.deepEqual(loaded.relay, [relay({ actual_cost: '0.05' })]);
  assert.deepEqual(loaded.warnings, []);
});

test('skips JSON and schema-damaged ledger lines, warns without raw text, and resets cursors', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  const bad = [
    '{private-message', 'null', '[]', JSON.stringify(event({ event_id: 7 })),
    JSON.stringify(event({ event_id: '' })), JSON.stringify(event({ provider: {} })),
    JSON.stringify(event({ provider: 'unsupported' })), JSON.stringify(event({ input_tokens: '100' })),
    JSON.stringify(event({ output_tokens: -1 })), JSON.stringify(event({ cache_read_tokens: 1.5 })),
    JSON.stringify(event({ input_tokens: Number.MAX_SAFE_INTEGER + 1 })),
    JSON.stringify(event({ context_tokens: {} }))
  ];
  await fs.appendFile(path.join(root, 'ledger.ndjson'), `${bad.join('\n')}\n`);
  const before = await contents(root);
  const loaded = await store.load();
  assert.deepEqual(loaded.events, [event()]);
  assert.deepEqual(loaded.cursors, { files: {} }, 'damaged events must be recoverable by rescanning');
  assert.match(loaded.warnings.join(' '), /ledger\.ndjson/);
  assert.match(loaded.warnings.join(' '), /cursor|rescan/i);
  assert.doesNotMatch(loaded.warnings.join(' '), /private-message/);
  assert.deepEqual(await contents(root), before, 'ordinary load never rewrites damaged data');
});

test('reports relay JSON/schema corruption and retains other records', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  await fs.appendFile(path.join(root, 'relay.ndjson'), [
    '{secret-relay', JSON.stringify(relay({ record_id: null })), JSON.stringify(relay({ provider: [] })),
    JSON.stringify(relay({ requests: -1 })), JSON.stringify(relay({ actual_cost: {} }))
  ].join('\n'));
  const loaded = await store.load();
  assert.deepEqual(loaded.relay, [relay()]);
  assert.deepEqual(loaded.cursors, snapshot().cursors);
  assert.match(loaded.warnings.join(' '), /relay\.ndjson/);
  assert.doesNotMatch(loaded.warnings.join(' '), /secret-relay/);
});

test('drops invalid cursor entries including paths but preserves valid hash-keyed entries', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  const files = { [HASH]: cursor() };
  const bad = [
    cursor({ provider: null }), cursor({ fingerprint: { size: -1, mtime_ns: '0' } }),
    cursor({ cursor: { ...cursor().cursor, offset: 201 } }),
    cursor({ cursor: { ...cursor().cursor, last_cumulative: { input_tokens: 'secret' } } }),
    cursor({ pending_bytes: 'private-partial-message' }), cursor({ ignored_lines: -1 })
  ];
  bad.forEach((item, index) => { files[String(index).repeat(64)] = item; });
  files['/private/log.jsonl'] = cursor();
  await fs.writeFile(path.join(root, 'cursors.json'), JSON.stringify({ files }));
  const loaded = await store.load();
  assert.deepEqual(loaded.cursors, snapshot().cursors);
  assert.match(loaded.warnings.join(' '), /cursors\.json/);
  assert.doesNotMatch(loaded.warnings.join(' '), /private|secret/);
});

for (const damage of ['{broken', 'null', '[]', '{"files":[]}']) {
  test(`resets malformed cursor document: ${damage}`, async (t) => {
    const root = await fixture(t);
    const store = createTokenboxStore(root);
    await store.save(snapshot());
    await fs.writeFile(path.join(root, 'cursors.json'), damage);
    const loaded = await store.load();
    assert.deepEqual(loaded.cursors, { files: {} });
    assert.deepEqual(loaded.events, [event()]);
    assert.match(loaded.warnings.join(' '), /cursors\.json/);
  });
}

test('missing cursor context resets the entry rather than trusting its fingerprint', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  for (const field of ['last_cumulative', 'session_id', 'model', 'request_id']) {
    const damaged = cursor();
    delete damaged.cursor[field];
    await fs.writeFile(path.join(root, 'cursors.json'), JSON.stringify({ files: { [HASH]: damaged } }));
    const loaded = await store.load();
    assert.deepEqual(loaded.cursors, { files: {} }, `missing ${field} must trigger rescanning`);
    assert.match(loaded.warnings.join(' '), /cursors\.json/);
  }
});

test('missing files default safely, and missing ledger invalidates surviving cursors', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  assert.deepEqual(await store.load(), emptySnapshot());
  await store.save(snapshot());
  await fs.unlink(path.join(root, 'ledger.ndjson'));
  await fs.unlink(path.join(root, 'relay.ndjson'));
  await fs.unlink(path.join(root, 'state.json'));
  const loaded = await store.load();
  assert.deepEqual({ ...loaded, warnings: [] }, emptySnapshot());
  assert.match(loaded.warnings.join(' '), /ledger\.ndjson/);
});

test('invalid state resets with warning instead of leaking unknown fields', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  for (const value of ['{broken', '{"version":2}', JSON.stringify({ ...snapshot().state, last_scan: { files_scanned: -1 } })]) {
    await fs.writeFile(path.join(root, 'state.json'), value);
    const loaded = await store.load();
    assert.deepEqual(loaded.state, emptySnapshot().state);
    assert.match(loaded.warnings.join(' '), /state\.json/);
  }
});

test('only allowlisted metadata reaches data files, journal and backup, never raw fields or cursor paths', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  const data = snapshot();
  const secrets = { messages: ['PRIVATE_BODY'], api_key: 'PRIVATE_KEY', authorization: 'PRIVATE_AUTH', arbitrary: { raw: 'PRIVATE_RAW' } };
  Object.assign(data, secrets, { warnings: ['PRIVATE_WARNING'] });
  Object.assign(data.events[0], secrets);
  Object.assign(data.relay[0], secrets);
  Object.assign(data.cursors, secrets);
  Object.assign(data.cursors.files[HASH], secrets, { path: '/PRIVATE_PATH/log.jsonl' });
  Object.assign(data.cursors.files[HASH].fingerprint, secrets);
  Object.assign(data.cursors.files[HASH].cursor, secrets);
  Object.assign(data.cursors.files[HASH].cursor.last_cumulative, secrets);
  Object.assign(data.state, secrets);
  Object.assign(data.state.last_scan, secrets);
  const failure = failRename(t, 'cursors.json');
  await assert.rejects(store.save(data), /injected/);
  failure.mock.restore();
  assert.doesNotMatch(await fs.readFile(path.join(root, '.transaction.json'), 'utf8'), /PRIVATE_|api_key|authorization|messages/);
  const backup = await store.backup();
  assert.doesNotMatch(JSON.stringify(await contents(root)), /PRIVATE_|api_key|authorization|messages/);
  assert.deepEqual(await contents(backup), await contents(root));
  assert.deepEqual(await store.load(), snapshot());
});

test('invalid saves reject before changing previously committed files', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  const before = await contents(root);
  const badSnapshots = [null, {}, { ...snapshot(), events: [event({ input_tokens: '100' })] },
    { ...snapshot(), cursors: { files: { [HASH]: cursor({ pending_bytes: 'raw' }) } } },
    { ...snapshot(), relay: [relay({ record_id: 1 })] }];
  for (const bad of badSnapshots) {
    await assert.rejects(store.save(bad));
    assert.deepEqual(await contents(root), before);
    await assert.rejects(fs.access(path.join(root, '.transaction.json')), { code: 'ENOENT' });
  }
});

for (const file of ['.transaction.json', ...FILES]) {
  test(`atomic replacement failure at ${file} rejects and recovers without skipping events`, async (t) => {
    const root = await fixture(t);
    const store = createTokenboxStore(root);
    await store.save(snapshot());
    const before = await contents(root);
    const next = snapshot();
    next.events.push(event({ event_id: 'event-2', source_offset: 190, output_tokens: 60 }));
    next.cursors.files[HASH] = cursor({ fingerprint: { size: 400, mtime_ns: '1789646400000000001' }, cursor: { ...cursor().cursor, offset: 390 } });
    next.relay = [relay({ actual_cost: '0.06' })];
    const failure = failRename(t, file);
    await assert.rejects(store.save(next), /injected/);
    const onDisk = await contents(root);
    for (const name of FILES) {
      if (name.endsWith('.json')) JSON.parse(onDisk[name]);
      else onDisk[name].trim().split('\n').filter(Boolean).forEach((line) => JSON.parse(line));
    }
    if (file === '.transaction.json') assert.deepEqual(onDisk, before);
    if (file === 'cursors.json') {
      assert.equal(JSON.parse(onDisk['cursors.json']).files[HASH].cursor.offset, 190);
      assert.equal(onDisk['ledger.ndjson'].trim().split('\n').length, 2);
      await assert.rejects(createTokenboxStore(root).load(), /injected/, 'recovery failure must not return mixed data');
    }
    failure.mock.restore();
    const expected = file === '.transaction.json' ? snapshot() : next;
    assert.deepEqual(await createTokenboxStore(root).load(), expected);
    await assert.rejects(fs.access(path.join(root, '.transaction.json')), { code: 'ENOENT' });
  });
}

test('journal removal failure rejects and a new store safely replays the completed snapshot', async (t) => {
  const root = await fixture(t);
  const original = fs.unlink;
  const failure = t.mock.method(fs, 'unlink', async (file) => {
    if (path.basename(file) === '.transaction.json') throw new Error('injected unlink failure');
    return original(file);
  });
  await assert.rejects(createTokenboxStore(root).save(snapshot()), /injected/);
  failure.mock.restore();
  assert.deepEqual(await createTokenboxStore(root).load(), snapshot());
});

test('malformed journals block load/save/backup without discarding journal or committed data', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  const before = await contents(root);
  for (const damage of ['{unfinished', '{}', JSON.stringify({ ...snapshot(), events: [event({ input_tokens: -1 })] })]) {
    await fs.writeFile(path.join(root, '.transaction.json'), damage);
    await assert.rejects(store.load(), /transaction/i);
    await assert.rejects(store.save(snapshot()), /transaction/i);
    await assert.rejects(store.backup(), /transaction/i);
    assert.deepEqual(await contents(root), before);
    assert.equal(await fs.readFile(path.join(root, '.transaction.json'), 'utf8'), damage);
  }
});

test('save recovers an earlier pending transaction before attempting the next journal', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  const failure = failRename(t, 'cursors.json');
  await assert.rejects(store.save(snapshot()), /injected/);
  failure.mock.restore();
  const failure2 = failRename(t, '.transaction.json');
  await assert.rejects(store.save(emptySnapshot()), /injected/);
  failure2.mock.restore();
  assert.deepEqual(await store.load(), snapshot());
});

test('backup recovers a partially materialized transaction before copying all four files', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(emptySnapshot());
  const failure = failRename(t, 'cursors.json');
  await assert.rejects(store.save(snapshot()), /injected/);
  failure.mock.restore();
  const backup = await createTokenboxStore(root).backup();
  assert.ok(path.isAbsolute(backup));
  assert.equal(path.dirname(backup), path.join(root, 'backups'));
  assert.deepEqual((await fs.readdir(backup)).sort(), FILES.slice().sort());
  assert.deepEqual(await createTokenboxStore(backup).load(), snapshot());
});

test('concurrent same-millisecond backups use unique directories and old backups remain immutable', async (t) => {
  const root = await fixture(t);
  const store = createTokenboxStore(root);
  await store.save(snapshot());
  t.mock.method(Date, 'now', () => 1789646400000);
  const backups = await Promise.all(Array.from({ length: 12 }, () => store.backup()));
  assert.equal(new Set(backups).size, backups.length);
  const before = await contents(root);
  for (const backup of backups) assert.deepEqual(await contents(backup), before);
  await store.save(emptySnapshot());
  const newest = await store.backup();
  assert.ok(!backups.includes(newest));
  assert.deepEqual(await createTokenboxStore(newest).load(), emptySnapshot());
  for (const backup of backups) assert.deepEqual(await contents(backup), before);
});

test('backup supplies empty missing datasets without modifying surviving source files', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(root);
  const rawRelay = `${JSON.stringify(relay())}\n{damaged-original`;
  await fs.writeFile(path.join(root, 'relay.ndjson'), rawRelay);
  const backup = await createTokenboxStore(root).backup();
  assert.deepEqual((await fs.readdir(backup)).sort(), FILES.slice().sort());
  assert.equal(await fs.readFile(path.join(backup, 'relay.ndjson'), 'utf8'), rawRelay);
  assert.equal(await fs.readFile(path.join(root, 'relay.ndjson'), 'utf8'), rawRelay);
  await assert.rejects(fs.access(path.join(root, 'ledger.ndjson')), { code: 'ENOENT' });
});

test('I/O failures are not treated as missing or corrupt data', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(root);
  await fs.mkdir(path.join(root, 'ledger.ndjson'));
  const store = createTokenboxStore(root);
  await assert.rejects(store.load());
  await fs.writeFile(path.join(root, 'backups'), 'not-a-directory');
  await assert.rejects(store.backup());
});
