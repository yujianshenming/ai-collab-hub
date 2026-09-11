'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_MAX_EVENT_BYTES,
  normalizeEvent,
  redactSecrets,
  sanitizeDetails,
  sanitizeDiagnosticDetails,
  sanitizeDiagnosticText,
  sanitizeUrl,
  serializeEvent,
  filterEvents,
  matchesDiagnosticFilters,
  createSevereEventSignature,
  dedupeSevereEvents,
  decideLogRetention,
  normalizeDiagnosticEvent,
  shouldAlertForEvent
} = require('../diagnostics-core');

const NOW = '2026-07-31T12:00:00.000Z';

test('normalizes event schema, enums, identifiers, and bounded fields', () => {
  const event = normalizeEvent({
    level: 'LOUD',
    source: 'bad-source',
    category: 'bad-category',
    name: ' ui click\nwith spaces ',
    message: 'hello',
    timestamp: NOW,
    details: { status: 'ok' }
  }, { now: NOW });

  assert.equal(event.schemaVersion, 1);
  assert.equal(event.level, 'info');
  assert.equal(event.source, 'unknown');
  assert.equal(event.category, 'unknown');
  assert.equal(event.name, 'ui_clickwith_spaces');
  assert.equal(event.timestamp, NOW);
  assert.equal(event.details.status, 'ok');
  assert.match(event.eventId, /^evt-/);
});

test('exports the stable integration aliases', () => {
  assert.equal(normalizeDiagnosticEvent, normalizeEvent);
  assert.equal(sanitizeDiagnosticDetails, sanitizeDetails);
  assert.equal(typeof sanitizeDiagnosticText, 'function');
  assert.equal(typeof matchesDiagnosticFilters, 'function');
  assert.equal(typeof shouldAlertForEvent, 'function');
  assert.equal(sanitizeDiagnosticText('https://example.test/a?token=private'), 'https://example.test/a');
  assert.equal(sanitizeDiagnosticText('private input', { kind: 'input' }), '[OMITTED]');
  assert.equal(sanitizeDiagnosticText('terminal transcript', { kind: 'terminal' }), '[OMITTED]');
  assert.equal(sanitizeDiagnosticText('request body', { kind: 'request' }), '[OMITTED]');
});

test('redacts bearer, API keys, JWTs, cookies, URL query/hash, and Windows user folders', () => {
  const input = 'Bearer secret-token api_key=abc123 Cookie: sid=private https://user:password@example.test/a?secret=1#frag C:\\Users\\Alice\\Documents\\a.txt';
  const redacted = redactSecrets(input);
  assert.doesNotMatch(redacted, /secret-token|abc123|sid=private|secret=1|#frag|user:password|\\Alice\\/);
  assert.match(redacted, /Bearer \[REDACTED\]/);
  assert.match(redacted, /C:\\Users\\\[USER\]\\Documents/);

  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature';
  assert.equal(redactSecrets(jwt), '[REDACTED]');
  assert.equal(sanitizeUrl('https://example.test/path?a=1#section'), 'https://example.test/path');
  assert.equal(sanitizeUrl('https://user:password@example.test/path?a=1#section'), 'https://example.test/path');
});

test('details retain safe scalar metadata but never raw input, terminal, or request bodies', () => {
  const result = sanitizeDetails({
    status: 'failed',
    durationMs: 12,
    inputValue: 'private user input',
    terminalOutput: 'secret terminal transcript',
    requestBody: { email: 'person@example.test', password: 'private' },
    responsePayload: 'private response',
    randomText: 'this arbitrary text is not safe metadata',
    viewId: '__taskcenter__',
    tabType: 'builtin',
    capturedAt: '2026-08-10T10:00:00.000Z',
    rightSplitTabId: 'tab-right',
    nested: { view: 'task-center', stdout: 'private stdout' },
    values: ['private', 'array', 'contents']
  });

  const serialized = JSON.stringify(result);
  assert.equal(result.status, 'failed');
  assert.equal(result.durationMs, 12);
  assert.equal(result.inputValue, '[REDACTED]');
  assert.equal(result.terminalOutput, '[REDACTED]');
  assert.equal(result.requestBody, '[REDACTED]');
  assert.equal(result.responsePayload, '[REDACTED]');
  assert.equal(result.randomText, '[OMITTED]');
  assert.equal(result.viewId, '__taskcenter__');
  assert.equal(result.tabType, 'builtin');
  assert.equal(result.capturedAt, '2026-08-10T10:00:00.000Z');
  assert.equal(result.rightSplitTabId, 'tab-right');
  assert.doesNotMatch(serialized, /private user input|secret terminal transcript|person@example.test|private response|private stdout|array/);
});

test('normalization omits multiline terminal-like and request-body messages', () => {
  const terminal = normalizeEvent({ message: 'line one\nsecret terminal line' }, { now: NOW });
  const request = normalizeEvent({ message: '{"email":"person@example.test","password":"private"}' }, { now: NOW });
  assert.equal(terminal.message, '[OMITTED]');
  assert.equal(request.message, '[OMITTED]');
  assert.doesNotMatch(JSON.stringify({ terminal, request }), /secret terminal line|person@example.test|private/);
});

test('serialized JSONL event stays within the configured byte limit', () => {
  const line = serializeEvent({
    timestamp: NOW,
    message: 'safe',
    details: Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`key${index}`, { status: 'ok', path: `C:\\Users\\Alice\\file-${index}` }]))
  }, 256);
  assert.equal(line.endsWith('\n'), true);
  assert.ok(Buffer.byteLength(line, 'utf8') <= 256);
  const parsed = JSON.parse(line);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.details._truncated, true);
});

test('filters events by time, level, source, category, name, correlation, and query', () => {
  const events = [
    { timestamp: '2026-07-31T11:00:00.000Z', level: 'error', source: 'renderer', category: 'ui', name: 'paint', message: 'layout', correlationId: 'a' },
    { timestamp: '2026-07-31T11:01:00.000Z', level: 'info', source: 'main', category: 'lifecycle', name: 'ready', message: 'ready', correlationId: 'b' },
    { timestamp: '2026-07-31T11:02:00.000Z', level: 'warn', source: 'webview', category: 'navigation', name: 'load', message: 'failed', correlationId: 'a' }
  ];
  assert.deepEqual(filterEvents(events, { from: '2026-07-31T11:00:30Z', levels: ['warn'], sources: ['webview'], query: 'FAILED' }), [events[2]]);
  assert.deepEqual(filterEvents(events, { name: 'paint', correlationId: 'a' }), [events[0]]);
  assert.equal(matchesDiagnosticFilters(events[0], { source: 'renderer' }), true);
  assert.equal(matchesDiagnosticFilters(events[0], { source: 'main' }), false);
});

test('creates severe signatures and deduplicates identical severe events within 60 seconds', () => {
  const first = { timestamp: '2026-07-31T12:00:00.000Z', level: 'error', source: 'renderer', category: 'ui', name: 'paint', message: 'failed' };
  const duplicate = { ...first, timestamp: '2026-07-31T12:00:30.000Z' };
  const later = { ...first, timestamp: '2026-07-31T12:01:01.000Z' };
  const info = { ...first, level: 'info', timestamp: '2026-07-31T12:00:10.000Z' };
  assert.equal(typeof createSevereEventSignature(first), 'string');
  assert.equal(createSevereEventSignature(info), null);
  assert.equal(shouldAlertForEvent(first, []), true);
  assert.equal(shouldAlertForEvent(duplicate, [first]), false);
  assert.equal(shouldAlertForEvent(later, [first]), true);
  assert.deepEqual(dedupeSevereEvents([first, duplicate, info, later]).map((event) => event.timestamp), [first.timestamp, info.timestamp, later.timestamp]);
});

test('retention decision removes old daily files and oldest files over 200 MB without deleting anything', () => {
  const decision = decideLogRetention([
    { path: 'events-2026-07-31.jsonl', day: '2026-07-31', bytes: 120 },
    { path: 'events-2026-07-30.jsonl', day: '2026-07-30', bytes: 120 },
    { path: 'events-2026-07-20.jsonl', day: '2026-07-20', bytes: 120 },
    { path: 'events-2026-07-01.jsonl', day: '2026-07-01', bytes: 10 }
  ], { now: NOW, retentionDays: 14, maxBytes: 200 });

  assert.deepEqual(decision.keep.map((file) => file.path), ['events-2026-07-31.jsonl']);
  assert.deepEqual(decision.remove.map((file) => file.path), ['events-2026-07-01.jsonl', 'events-2026-07-20.jsonl', 'events-2026-07-30.jsonl']);
  assert.equal(decision.totalBytes, 120);
  assert.equal(decision.remove.some((file) => file.reason === 'older-than-retention-window'), true);
  assert.equal(decision.remove.some((file) => file.reason === 'over-size-limit'), true);
});
