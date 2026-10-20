'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setImmediate: yieldToLoop } = require('node:timers/promises');
const scanner = require('./tokenbox-scanner');
const hermes = require('./tokenbox-hermes');
const { createPricingEngine, parseAmount, formatAmount } = require('./tokenbox-pricing');
const { createTokenboxStore } = require('./tokenbox-store');

const TOKEN_FIELDS = ['input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens'];
const TOTAL_FIELDS = [...TOKEN_FIELDS, 'total_tokens'];
const EVENT_FIELDS = ['event_id', 'provider', 'timestamp', 'session_id', 'request_id', 'model_raw',
  ...TOKEN_FIELDS, 'cache_write_5m_tokens', 'cache_write_1h_tokens', 'raw_input_tokens',
  'context_tokens', 'source_file_hash', 'source_offset', 'requests'];
const SEMANTIC_FIELDS = EVENT_FIELDS.filter(key => !['source_file_hash', 'source_offset'].includes(key));
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
const now = () => new Date().toISOString();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const unique = values => [...new Set(values)].sort(compare);
const keyOf = (...values) => JSON.stringify(values);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const pick = (value, fields) => Object.fromEntries(fields.map(key => [key, value[key]]));
// Aggregated sources (Hermes) carry an explicit request count; everything else
// counts unique session/request pairs so snapshot duplicates cannot inflate it.
const requestCount = events => {
  let explicit = 0;
  const pairs = new Set();
  for (const event of events) {
    if (Number.isSafeInteger(event.requests)) explicit += event.requests;
    else pairs.add(keyOf(event.session_id, event.request_id));
  }
  return explicit + pairs.size;
};
const sumMoney = values => formatAmount(values.reduce((total, value) => total + (value == null ? 0n : parseAmount(value)), 0n));

function providerKey(value) {
  if (value == null || value === '' || value === 'all') return undefined;
  if (value === 'claude') return 'claude_code';
  if (['codex', 'claude_code', 'grok', 'hermes'].includes(value)) return value;
  throw new TypeError('Invalid TokenBox provider');
}
const PROVIDER_LABELS = { codex: 'Codex', claude_code: 'Claude Code', grok: 'Grok', hermes: 'Hermes' };
const providerLabel = key => PROVIDER_LABELS[key] ?? key;
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function timestampMs(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value)
    || !validDate(value.slice(0, 10))) return NaN;
  return Date.parse(value);
}
function dateKey(value) {
  const ms = timestampMs(value);
  if (!Number.isFinite(ms)) return typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : 'unknown-date';
  const date = new Date(ms);
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function latestTimestamp(events) {
  let latest = null;
  let ms = -Infinity;
  for (const event of events) {
    const next = timestampMs(event.timestamp);
    if (next > ms) { ms = next; latest = event.timestamp; }
  }
  return latest;
}
function normalizeFilter(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid TokenBox filter');
  const filter = {};
  const provider = providerKey(value.provider);
  if (provider) filter.provider = provider;
  for (const field of ['from', 'to']) {
    if (value[field] == null || value[field] === '') continue;
    if (!validDate(value[field])) throw new TypeError(`${field} must use YYYY-MM-DD`);
    filter[field] = value[field];
  }
  if (filter.from && filter.to && filter.from > filter.to) throw new TypeError('Invalid date range');
  if (value.model != null && value.model !== '') {
    if (typeof value.model !== 'string') throw new TypeError('Invalid model filter');
    filter.model = value.model;
  }
  return filter;
}
function matches(value, filter, engine, relay = false) {
  const date = relay ? value.date : dateKey(value.timestamp);
  return (!filter.provider || value.provider === filter.provider || (relay && !value.provider))
    && (!filter.from || date >= filter.from) && (!filter.to || date <= filter.to)
    && (!filter.model || engine.resolve(value.model_raw).normalized === engine.resolve(filter.model).normalized);
}
function tokenTotals(events) {
  const result = Object.fromEntries(TOTAL_FIELDS.map(key => [key, 0]));
  for (const event of events) {
    for (const key of TOKEN_FIELDS) result[key] += event[key];
  }
  result.total_tokens = TOKEN_FIELDS.reduce((sum, key) => sum + result[key], 0);
  return result;
}
function subtractTokens(relay, local) {
  return Object.fromEntries(TOTAL_FIELDS.map(key => [key, relay[key] - local[key]]));
}
function deduplicate(events) {
  const result = new Map();
  // Semantic identity is supplied by the scanner; timestamps select the latest
  // Claude snapshot, with deterministic physical ordering only as a tie-breaker.
  for (const event of events) {
    const old = result.get(event.event_id);
    const rank = candidate => {
      const ms = timestampMs(candidate.timestamp);
      return Number.isFinite(ms) ? ms : -Infinity;
    };
    if (!old || rank(event) > rank(old) || (rank(event) === rank(old)
      && (compare(event.source_file_hash, old.source_file_hash) > 0
        || (event.source_file_hash === old.source_file_hash && event.source_offset >= old.source_offset)))) {
      // Absent request counts normalize to null so source and ledger events compare equal.
      const record = pick(event, EVENT_FIELDS);
      if (!Number.isSafeInteger(record.requests)) record.requests = null;
      result.set(event.event_id, record);
    }
  }
  return [...result.values()].sort((a, b) => compare(a.event_id, b.event_id));
}
function groupBy(values, key) {
  const groups = new Map();
  for (const value of values) {
    const id = key(value);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(value);
  }
  return groups;
}
function costStatus(priced, total = false) {
  if (priced.some(row => row.official_cost == null)) return total ? '部分模型未定价' : '未定价模型';
  if (priced.some(row => row.cost_status === '长上下文价格待确认')) return '长上下文价格待确认';
  return '官方估算';
}
function currencyTotals(records) {
  const groups = groupBy(records, row => row.currency);
  const currencies = [...groups.keys()].sort(compare);
  const byCurrency = Object.fromEntries(currencies.map(currency => [currency, sumMoney(groups.get(currency).map(r => r.actual_cost))]));
  return { currencies, byCurrency, currency: currencies.length === 1 ? currencies[0] : currencies.length ? 'MIXED' : 'UNKNOWN',
    amount: currencies.length === 1 ? byCurrency[currencies[0]] : null };
}
function effectiveRelay(records, engine) {
  const unscoped = new Set(records.filter(r => !r.provider).map(r => keyOf(r.date, engine.resolve(r.model_raw).normalized)));
  return records.filter(r => !r.provider || !unscoped.has(keyOf(r.date, engine.resolve(r.model_raw).normalized)));
}
function dashboardView(snapshot, filter, engine, warnings = []) {
  const events = snapshot.events.filter(event => matches(event, filter, engine));
  const records = effectiveRelay(snapshot.relay.filter(record => matches(record, filter, engine, true)), engine);
  const priced = events.map(event => engine.priceEvent(event));
  const aggregate = rows => {
    const prices = rows.map(event => engine.priceEvent(event));
    return { ...tokenTotals(rows), requests: requestCount(rows), official_cost: sumMoney(prices.map(p => p.official_cost)),
      actual_cost: null, cost_status: costStatus(prices) };
  };
  const models = [...groupBy(events, e => keyOf(engine.resolve(e.model_raw).normalized, e.provider))]
    .map(([key, rows]) => {
      const [model, provider] = JSON.parse(key);
      // An unscoped aggregate cannot be allocated to individual providers.
      const money = currencyTotals(records.filter(r => r.provider === provider && engine.resolve(r.model_raw).normalized === model));
      return { model, provider: providerLabel(provider), raw_aliases: unique(rows.map(e => e.model_raw)),
        ...aggregate(rows), actual_cost: money.currency === 'USD' ? money.amount : null,
        actual_cost_by_currency: money.byCurrency, actual_currency: money.currency,
        price_source: engine.priceEvent(rows[0]).price_source };
    }).sort((a, b) => compare(parseAmount(b.official_cost), parseAmount(a.official_cost))
      || compare(a.model, b.model) || compare(a.provider, b.provider));
  const daily = [...groupBy(events, e => dateKey(e.timestamp))].map(([date, rows]) => {
    const money = currencyTotals(records.filter(r => r.date === date));
    return { date, ...aggregate(rows), actual_cost: money.currency === 'USD' ? money.amount : null,
      actual_cost_by_currency: money.byCurrency, actual_currency: money.currency };
  }).sort((a, b) => compare(a.date, b.date));
  const money = currencyTotals(records);
  const totals = { ...aggregate(events), sessions: new Set(events.map(e => e.session_id)).size,
    cost_status: costStatus(priced, true), model_count: models.length,
    unknown_model_count: models.filter(row => row.cost_status === '未定价模型').length,
    actual_cost: money.currency === 'USD' ? money.amount : null,
    actual_cost_by_currency: money.byCurrency, actual_currency: money.currency };
  totals.billable_input_tokens = totals.input_tokens + totals.cache_write_tokens + totals.cache_read_tokens;
  totals.cache_hit_rate = `${totals.total_tokens ? (100 * totals.cache_read_tokens / totals.total_tokens).toFixed(2) : '0.00'}%`;
  const messages = [...warnings];
  if (totals.unknown_model_count) messages.push('存在未定价模型：Token 已统计，但未计入官方金额。');
  if (totals.cost_status === '长上下文价格待确认') messages.push('存在超长上下文请求，价格待确认。');
  if (money.currencies.some(c => c !== 'USD')) messages.push('Billing currency differs from official USD; actual amounts are listed per currency.');
  return { refreshed_at: snapshot.state.last_refresh || now(), data_as_of: latestTimestamp(events), totals, models, daily,
    warnings: unique(messages) };
}
function evidenceView(snapshot, filter, engine, model, provider) {
  const selected = {};
  if (provider != null) selected.provider = providerKey(provider);
  if (model != null) {
    if (typeof model !== 'string') throw new TypeError('Invalid evidence model');
    selected.model = model;
  }
  return snapshot.events.filter(event => matches(event, filter, engine) && matches(event, selected, engine)).sort((a, b) => {
    const left = timestampMs(a.timestamp);
    const right = timestampMs(b.timestamp);
    return compare(Number.isFinite(right) ? right : -Infinity, Number.isFinite(left) ? left : -Infinity)
      || compare(a.event_id, b.event_id);
  }).map(event => {
    const price = engine.priceEvent(event);
    const identity = engine.resolve(event.model_raw);
    return { ...pick(event, EVENT_FIELDS), provider: providerLabel(event.provider), ...tokenTotals([event]),
      ...pick(price, ['model_raw', 'model_normalized', 'official_cost', 'cost_status', 'price_source']),
      actual_cost: null, pricing_lines: price.lines,
      pricing_basis: { kind: identity.price ? 'official' : 'unpriced', model: identity.normalized,
        provider_family: identity.price?.provider_family ?? null, currency: identity.price?.currency ?? null,
        catalog_version: engine.catalog_version, catalog_captured_at: engine.captured_at,
        profile_id: null, profile: null, effective_from: null, effective_to: null,
        source_url: identity.price?.source_url ?? null, source_note: identity.price?.source_note ?? null } };
  });
}

function reconciliationView(snapshot, filter, engine, ledgerWarnings = []) {
  const events = snapshot.events.filter(e => matches(e, filter, engine));
  const imported = snapshot.relay.filter(r => matches(r, filter, engine, true));
  const records = effectiveRelay(imported, engine);
  const unscoped = new Set(records.filter(r => !r.provider).map(r => keyOf(r.date, engine.resolve(r.model_raw).normalized)));
  const localGroups = groupBy(events, e => {
    const date = dateKey(e.timestamp);
    const model = engine.resolve(e.model_raw).normalized;
    return keyOf(date, model, unscoped.has(keyOf(date, model)) ? '' : e.provider);
  });
  const relayGroups = groupBy(records, r => keyOf(r.date, engine.resolve(r.model_raw).normalized, r.provider));
  const rows = unique([...localGroups.keys(), ...relayGroups.keys()]).map(key => {
    const [date, model, provider] = JSON.parse(key);
    const localEvents = localGroups.get(key) || [];
    const relayRecords = relayGroups.get(key) || [];
    const local = tokenTotals(localEvents);
    const relay = tokenTotals(relayRecords);
    const token_delta = subtractTokens(relay, local);
    const local_requests = requestCount(localEvents);
    const relay_requests = relayRecords.reduce((sum, r) => sum + r.requests, 0);
    const local_official_cost = sumMoney(localEvents.map(e => engine.priceEvent(e).official_cost));
    const money = currencyTotals(relayRecords);
    return { date, model, provider: provider || 'all', currency: money.currency,
      local_events: localEvents.length, relay_records: relayRecords.length,
      local_requests, relay_requests, request_delta: relay_requests - local_requests,
      local, relay, token_delta, local_official_cost, relay_actual_cost: money.amount,
      actual_cost_by_currency: money.byCurrency,
      cost_delta: money.currency === 'USD' ? formatAmount(parseAmount(money.amount) - parseAmount(local_official_cost)) : null,
      status: TOTAL_FIELDS.every(field => token_delta[field] === 0) && local_requests === relay_requests
        && money.currency === 'USD' ? 'PASS' : 'ATTENTION' };
  }).sort((a, b) => compare(a.date, b.date) || compare(a.model, b.model) || compare(a.provider, b.provider));
  const warnings = [...ledgerWarnings];
  if (records.length < imported.length) warnings.push(`${imported.length - records.length} scoped rows superseded by unscoped date/model aggregates; excluded from comparison.`);
  const money = currencyTotals(records);
  const allCurrencies = unique(imported.map(r => r.currency));
  if (allCurrencies.length > 1) warnings.push('Multiple billing currencies; amounts are not exchange-rate converted.');
  if (allCurrencies.some(c => c !== 'USD')) warnings.push('Billing currency mismatch with official USD prices; cost delta unavailable.');
  const local_totals = tokenTotals(events);
  const relay_totals = tokenTotals(records);
  const local_official_cost = sumMoney(events.map(e => engine.priceEvent(e).official_cost));
  // Even excluded scoped rows must not cause a mixed report to claim one currency.
  const costCurrency = allCurrencies.length > 1 ? 'MIXED' : money.currency;
  return { generated_at: now(), filter, official_catalog_version: engine.catalog_version,
    official_catalog_captured_at: engine.captured_at, price_profiles: [],
    status: !imported.length ? 'EMPTY' : warnings.length || rows.some(row => row.status !== 'PASS') ? 'ATTENTION' : 'PASS',
    imported_records: imported.length, compared_records: records.length,
    source_batches: new Set(imported.map(r => r.source_hash)).size,
    source_names: unique(imported.map(r => r.source_name)), source_hashes: unique(imported.map(r => r.source_hash)),
    local_event_count: events.length, local_request_count: requestCount(events),
    relay_request_count: records.reduce((sum, r) => sum + r.requests, 0),
    local_source_file_hashes: unique(events.map(e => e.source_file_hash)), relay_currencies: allCurrencies,
    cost_currency: costCurrency, warnings: unique(warnings), local_totals, relay_totals,
    token_delta: subtractTokens(relay_totals, local_totals), local_official_cost,
    relay_actual_cost: costCurrency === 'MIXED' ? null : money.amount,
    actual_cost_by_currency: money.byCurrency,
    cost_delta: costCurrency === 'USD' ? formatAmount(parseAmount(money.amount) - parseAmount(local_official_cost)) : null, rows };
}

// Relay parsing stays in the core: only normalized billing fields reach the store.
function csvMatrix(content) {
  const matrix = [];
  let row = [], field = '', quoted = false, closed = false;
  for (let index = 0; index < content.length; index++) {
    const char = content[index];
    if (quoted) {
      if (char === '"') {
        if (content[index + 1] === '"') { field += '"'; index++; }
        else { quoted = false; closed = true; }
      } else field += char;
    } else if (char === '"') {
      if (field || closed) throw new Error('Invalid relay CSV quoting');
      quoted = true;
    } else if (char === ',') {
      row.push(field); field = ''; closed = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && content[index + 1] === '\n') index++;
      row.push(field); matrix.push(row); row = []; field = ''; closed = false;
    } else {
      if (closed && !/\s/.test(char)) throw new Error('Invalid relay CSV quoted field');
      if (!closed) field += char;
    }
  }
  if (quoted) throw new Error('Relay CSV contains unfinished quoted field');
  if (row.length || field || closed) { row.push(field); matrix.push(row); }
  return matrix;
}
const normalizeRelayKey = key => key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const RELAY_ALIASES = {
  model: ['model', 'model_name', 'modelname', 'model_id', 'modelid', 'model_raw', 'modelraw'],
  date: ['date', 'day', 'usage_date', 'usagedate', 'timestamp', 'time', 'created_at', 'createdat'],
  input_tokens: ['input_tokens', 'inputtokens', 'input', 'prompt_tokens', 'prompttokens', 'prompt'],
  output_tokens: ['output_tokens', 'outputtokens', 'output', 'completion_tokens', 'completiontokens', 'completion'],
  cache_write_tokens: ['cache_write_tokens', 'cachewritetokens', 'cache_write', 'cachewrite', 'cache_creation_input_tokens', 'cachecreation_input_tokens', 'cachecreationinputtokens', 'cache_creation', 'cachecreation'],
  cache_read_tokens: ['cache_read_tokens', 'cachereadtokens', 'cache_read', 'cacheread', 'cached_input_tokens', 'cachedinputtokens', 'cache_hit_tokens', 'cachehittokens'],
  actual_cost: ['actual_cost', 'actualcost', 'cost', 'amount', 'total_cost', 'totalcost', 'charged', 'price'],
  requests: ['requests', 'request_count', 'requestcount', 'calls', 'count'],
  provider: ['provider', 'source', 'provider_name', 'providername'],
  currency: ['currency', 'currency_code', 'currencycode']
};
function relayRows(content, format) {
  if (format === 'auto') format = /^[\s\uFEFF]*[\[{]/.test(content) ? 'json' : 'csv';
  content = content.replace(/^\uFEFF/, '');
  if (format === 'csv') {
    const [headers, ...rows] = csvMatrix(content);
    if (!headers) return [];
    if (headers.every(h => !normalizeRelayKey(h))) throw new Error('Relay CSV has no header row');
    return rows.filter(row => row.some(cell => cell.trim())).map(row => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])));
  }
  if (format !== 'json') throw new TypeError('Relay format must be auto, json, or csv');
  let value;
  try {
    // Validate original syntax first (including object keys), then preserve numeric
    // lexemes for fixed-point parsing. JSON.parse alone rounds unsafe/fractional
    // numbers before validation and can corrupt even otherwise valid money values.
    JSON.parse(content);
    const exact = content.replace(/"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
      token => token.startsWith('"') ? token : JSON.stringify(token));
    value = JSON.parse(exact);
  } catch { throw new Error('Invalid relay JSON'); }
  for (let depth = 0; depth < 100; depth++) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object') throw new Error('Relay JSON must contain an object or array');
    const nested = ['data', 'records', 'items', 'rows', 'usage'].find(key => value[key] && typeof value[key] === 'object');
    if (!nested) return [value];
    value = value[nested];
  }
  throw new Error('Relay JSON nesting limit exceeded');
}
function relayInteger(value = '0') {
  const compact = value.trim().replace(/[,，_ ]/g, '');
  const match = /^(\d+)(?:\.(\d+))?([kmb])?$/i.exec(compact);
  if (!match || compact.length > 128) throw new Error('token/request count must be a non-negative whole number');
  const places = (match[2] || '').length;
  const denominator = 10n ** BigInt(places);
  const suffix = { k: 1000n, m: 1000000n, b: 1000000000n }[match[3]?.toLowerCase()] || 1n;
  const numerator = BigInt(match[1] + (match[2] || '')) * suffix;
  if (numerator % denominator) throw new Error('token/request count must be a non-negative whole number');
  const count = numerator / denominator;
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('token/request count outside supported range');
  return Number(count);
}
function parseRelay(content, format, sourceName) {
  const sourceHash = sha256(content);
  const records = [], warnings = [];
  const rows = relayRows(content, format);
  // A file with no billing rows is the wrong file, not a successful empty import.
  if (!rows.length) throw new Error('No relay billing rows found in the imported file');
  rows.forEach((raw, index) => {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected a billing row object');
      const row = Object.fromEntries(Object.entries(raw).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
        .map(([key, value]) => [normalizeRelayKey(key), String(value)]));
      const value = key => RELAY_ALIASES[key].map(alias => row[alias]).find(v => v?.trim());
      const model_raw = value('model')?.trim();
      if (!model_raw) throw new Error('model is missing');
      const dateValue = value('date')?.trim() || '';
      let date;
      if (validDate(dateValue)) date = dateValue;
      else if (Number.isFinite(timestampMs(dateValue))) date = dateKey(dateValue);
      else if (validDate(dateValue.slice(0, 10))) date = dateValue.slice(0, 10);
      else throw new Error('date must use YYYY-MM-DD or RFC3339');
      const counts = Object.fromEntries(TOKEN_FIELDS.map(field => [field, relayInteger(value(field))]));
      if (!Number.isSafeInteger(tokenTotals([counts]).total_tokens)) throw new Error('total tokens outside supported range');
      let amount;
      try { amount = parseAmount((value('actual_cost') || '0').trim().replace(/[$, ]/g, '')); }
      catch { throw new Error('invalid non-negative actual cost'); }
      if (amount < 0n) throw new Error('actual cost must be non-negative');
      const actual_cost = formatAmount(amount);
      let requests = relayInteger(value('requests'));
      if (!requests && (tokenTotals([counts]).total_tokens > 0 || amount > 0n)) requests = 1;
      const rawProvider = (value('provider') || '').toLowerCase();
      const provider = rawProvider.includes('codex') ? 'codex' : rawProvider.includes('claude') ? 'claude_code'
        : rawProvider.includes('grok') || rawProvider.includes('xai') ? 'grok'
          : rawProvider.includes('hermes') ? 'hermes' : '';
      const currency = (value('currency') || 'USD').trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new Error('currency must be a three-letter code');
      const canonical = [sourceHash, index, date, model_raw, provider, requests,
        ...TOKEN_FIELDS.map(field => counts[field]), actual_cost, currency].join('|');
      records.push({ record_id: sha256(canonical), source_hash: sourceHash, source_name: sourceName,
        provider, date, model_raw, requests, ...counts, actual_cost, currency });
    } catch (error) {
      // Errors here are fixed field descriptions, never raw JSON/CSV or credentials.
      warnings.push(`row ${index + 1} skipped: ${error.message}`);
    }
  });
  return { records, source_hash: sourceHash, source_name: sourceName, warnings };
}

function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (typeof value === 'string' && /^(?:[\s\u0000-\u001f]*[=+@-]|[\t\r\n])/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
function flatten(value, prefix = '', result = {}) {
  for (const [key, item] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (item && typeof item === 'object' && !Array.isArray(item)) flatten(item, name, result);
    else result[name] = Array.isArray(item) ? item.join(' | ') : item;
  }
  return result;
}
function csvSection(name, rows) {
  const values = rows.map(row => flatten(row));
  const headers = unique(values.flatMap(row => Object.keys(row)));
  return `${name}\n${headers.map(csvCell).join(',')}\n${values.map(row => headers.map(key => csvCell(row[key])).join(',')).join('\n')}\n`;
}
function exportView(view, format, kind) {
  if (format === 'json') return { content: JSON.stringify(view, null, 2), filename: `tokenbox-${kind}.json` };
  if (format === 'csv' && kind === 'dashboard') return {
    content: csvSection('summary', [view.totals]) + '\n' + csvSection('models', view.models) + '\n' + csvSection('daily', view.daily),
    filename: 'tokenbox-dashboard.csv' };
  if (format === 'csv' && kind === 'reconciliation') {
    const { rows, ...summary } = view;
    return { content: csvSection('summary', [summary]) + '\n' + csvSection('reconciliation', rows), filename: 'tokenbox-reconciliation.csv' };
  }
  if (['md', 'markdown'].includes(format) && kind === 'audit') {
    const { models, checks, ...metrics } = view;
    const escape = value => String(value ?? '').replace(/[\r\n]/g, ' ').replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const table = rows => {
      if (!rows.length) return '(none)';
      const columns = Object.keys(rows[0]);
      return `| ${columns.join(' | ')} |\n| ${columns.map(() => '---').join(' | ')} |\n`
        + rows.map(row => `| ${columns.map(key => escape(row[key])).join(' | ')} |`).join('\n');
    };
    return { content: '# TokenBox audit\n\n## Metrics\n\n'
      + table(Object.entries(flatten(metrics)).map(([metric, value]) => ({ metric, value })))
      + '\n\n## Checks\n\n' + table(checks) + '\n\n## Model totals\n\n' + table(models) + '\n', filename: 'tokenbox-audit.md' };
  }
  throw new TypeError(`Unsupported ${kind} export format`);
}

async function fingerprint(file) {
  const stat = await fs.stat(file, { bigint: true });
  if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Source is not a supported regular file');
  return { size: Number(stat.size), mtime_ns: stat.mtimeNs.toString() };
}
const sameFingerprint = (a, b) => a && b && a.size === b.size && String(a.mtime_ns) === String(b.mtime_ns);
const sourceError = (provider, hash) => new Error(`Unable to read ${provider} source ${hash}; ledger not committed`);

function createTokenboxCore({ dataDir, homeDir = os.homedir(), hermesDbPath = null } = {}) {
  if (typeof homeDir !== 'string' || !path.isAbsolute(homeDir)) throw new TypeError('TokenBox home must be absolute');
  if (hermesDbPath !== null && (typeof hermesDbPath !== 'string' || !path.isAbsolute(hermesDbPath))) {
    throw new TypeError('Hermes database path must be absolute');
  }
  const store = createTokenboxStore(dataDir);
  const engine = createPricingEngine();
  const auditCache = new Map();
  let queue = Promise.resolve();
  let lastWarnings = [];
  let ledgerWarnings = [];

  async function load() {
    const snapshot = await store.load();
    ledgerWarnings = unique([...ledgerWarnings, ...(snapshot.warnings || [])]);
    snapshot.events = deduplicate(snapshot.events);
    return snapshot;
  }
  function warningsFor(snapshot) {
    const warnings = [...ledgerWarnings, ...lastWarnings];
    for (const [hash, entry] of Object.entries(snapshot.cursors.files)) {
      if (entry.ignored_lines) warnings.push(`${entry.provider} source ${hash}: ignored_lines=${entry.ignored_lines}`);
      if (entry.pending_bytes) warnings.push(`${entry.provider} source ${hash}: pending_bytes=${entry.pending_bytes}`);
    }
    return unique(warnings);
  }
  async function discover(provider) {
    const discovery = await scanner.discoverLogFiles(homeDir, provider, { hermesDbPath });
    if (discovery.warnings.some(w => /unavailable/i.test(w))) throw new Error('Log source discovery unavailable; ledger not committed');
    return { files: [...discovery.files].sort((a, b) => compare(a.path, b.path)), warnings: discovery.warnings };
  }
  async function scan(snapshot, provider, rebuilding = false) {
    const discovered = await discover(provider);
    const staged = structuredClone(snapshot);
    const report = { files_scanned: 0, files_reused: 0, events_added: 0, ignored_lines: 0, pending_bytes: 0,
      unstable_files: 0, warnings: [...discovered.warnings] };
    const selected = event => !provider || event.provider === provider;
    const previousIds = new Set(snapshot.events.map(e => e.event_id));
    if (rebuilding) {
      staged.events = staged.events.filter(e => !selected(e));
      staged.cursors.files = Object.fromEntries(Object.entries(staged.cursors.files).filter(([, entry]) => !selected(entry)));
    }
    const plans = [];
    for (const file of discovered.files) {
      const hash = scanner.sourceFileHash(file.path);
      // The Hermes database is always re-read; its size/mtime cannot prove the
      // usage table is unchanged under WAL.
      if (file.kind === 'hermes') { plans.push({ ...file, hash }); continue; }
      try { plans.push({ ...file, hash, fingerprint: await fingerprint(file.path) }); }
      catch { throw sourceError(file.provider, hash); }
    }
    // A rewritten Claude winner may hide a snapshot in another unchanged file.
    // Rebuild that provider's source set so removing a winner cannot lose evidence.
    const resetClaude = plans.some(plan => plan.provider === 'claude_code' && (() => {
      const old = staged.cursors.files[plan.hash];
      return (!old && staged.events.some(e => e.source_file_hash === plan.hash))
        || (old && !sameFingerprint(old.fingerprint, plan.fingerprint) && plan.fingerprint.size <= old.fingerprint.size);
    })());
    if (resetClaude) {
      staged.events = staged.events.filter(e => e.provider !== 'claude_code');
      for (const [hash, entry] of Object.entries(staged.cursors.files)) if (entry.provider === 'claude_code') delete staged.cursors.files[hash];
    }
    for (const plan of plans) {
      if (plan.kind === 'hermes') {
        // Aggregated usage rows are re-read in full every scan; a locked or busy
        // database degrades to a warning instead of blocking the ledger.
        try {
          const parsed = hermes.readUsage(plan.path, plan.hash);
          staged.events = staged.events.filter(e => e.source_file_hash !== plan.hash);
          staged.events.push(...parsed.events);
          report.files_scanned++;
          if (parsed.skipped) report.warnings.push(`Hermes usage rows skipped: ${parsed.skipped}`);
        } catch (error) {
          report.warnings.push(`Hermes usage database unavailable: ${error?.message || String(error)}`);
        }
        continue;
      }
      try {
        const before = await fingerprint(plan.path);
        const old = staged.cursors.files[plan.hash];
        if (old && sameFingerprint(old.fingerprint, before)) {
          const after = await fingerprint(plan.path);
          if (sameFingerprint(before, after)) {
            report.files_reused++;
            report.pending_bytes += old.pending_bytes;
            report.ignored_lines += old.ignored_lines;
            continue;
          }
        }
        const incremental = old && before.size > old.fingerprint.size;
        const bytes = await fs.readFile(plan.path);
        const after = await fingerprint(plan.path);
        report.files_scanned++;
        if (!sameFingerprint(before, after) || bytes.length !== before.size) {
          report.unstable_files++;
          report.warnings.push(`${plan.provider} source ${plan.hash}: unstable file; cursor not advanced`);
          if (rebuilding || resetClaude) throw new Error('Unstable source during rebuild');
          delete staged.cursors.files[plan.hash];
          auditCache.delete(plan.hash);
          continue;
        }
        const parsed = scanner.scanJsonl(plan.provider, bytes, plan.hash, incremental ? old.cursor : {}, plan.meta);
        if (!incremental) staged.events = staged.events.filter(e => e.source_file_hash !== plan.hash);
        staged.events.push(...parsed.events);
        staged.cursors.files[plan.hash] = { provider: plan.provider, fingerprint: after, cursor: parsed.cursor,
          pending_bytes: parsed.pending_bytes, ignored_lines: parsed.ignored_lines + (incremental ? old.ignored_lines : 0) };
        report.pending_bytes += parsed.pending_bytes;
        report.ignored_lines += staged.cursors.files[plan.hash].ignored_lines;
      } catch { throw sourceError(plan.provider, plan.hash); }
      finally { await yieldToLoop(); }
    }
    staged.events = deduplicate(staged.events);
    report.events_added = staged.events.filter(e => !previousIds.has(e.event_id)).length;
    if (report.ignored_lines) report.warnings.push(`Ignored source lines: ${report.ignored_lines}`);
    if (report.pending_bytes) report.warnings.push(`Pending source bytes: ${report.pending_bytes}`);
    staged.state = { version: 1, last_refresh: now(), last_scan: report };
    await store.save(staged);
    lastWarnings = report.warnings;
    return { snapshot: staged, report };
  }

  async function audit(snapshot, filter, full) {
    const discovered = await discover(filter.provider);
    const reports = [];
    let files_reused = 0, files_rebuilt = 0, unstable_files = 0;
    const warnings = [...ledgerWarnings, ...discovered.warnings];
    for (const file of discovered.files) {
      const hash = scanner.sourceFileHash(file.path);
      if (file.kind === 'hermes') {
        try {
          const parsed = hermes.readUsage(file.path, hash);
          reports.push({ events: parsed.events, raw_events: parsed.events, duplicate_rows: 0,
            zero_usage_rows: 0, ignored_lines: 0, pending_bytes: 0 });
        } catch (error) {
          warnings.push(`Hermes usage database unavailable: ${error?.message || String(error)}`);
        }
        continue;
      }
      try {
        const before = await fingerprint(file.path);
        const cached = auditCache.get(hash);
        let report;
        if (!full && cached && sameFingerprint(cached.fingerprint, before)) {
          report = cached.report;
          files_reused++;
        } else {
          const bytes = await fs.readFile(file.path);
          report = scanner.auditJsonl(file.provider, bytes, hash, file.meta);
          files_rebuilt++;
          if (bytes.length !== before.size) report = { ...report, unstable: true };
        }
        const after = await fingerprint(file.path);
        if (report.unstable || !sameFingerprint(before, after)) {
          unstable_files++;
          warnings.push(`${file.provider} source ${hash}: unstable audit source`);
          auditCache.delete(hash);
        } else auditCache.set(hash, { fingerprint: after, report });
        reports.push(report);
      } catch { throw sourceError(file.provider, hash); }
      finally { await yieldToLoop(); }
    }
    const source = deduplicate(reports.flatMap(report => report.events)).filter(e => matches(e, filter, engine));
    const raw = reports.flatMap(report => report.raw_events).filter(e => matches(e, filter, engine));
    const database = snapshot.events.filter(e => matches(e, filter, engine));
    const byId = new Map(database.map(e => [e.event_id, e]));
    const sourceIds = new Set(source.map(e => e.event_id));
    let missing_event_ids = 0, field_mismatches = 0;
    for (const event of source) {
      const other = byId.get(event.event_id);
      if (!other) missing_event_ids++;
      else if (SEMANTIC_FIELDS.some(field => event[field] !== other[field])) field_mismatches++;
    }
    const extra_event_ids = database.filter(e => !sourceIds.has(e.event_id)).length;
    const source_totals = tokenTotals(source), database_totals = tokenTotals(database);
    const modelGroups = groupBy(raw, e => engine.resolve(e.model_raw).normalized);
    const finalGroups = groupBy(source, e => engine.resolve(e.model_raw).normalized);
    const models = unique([...modelGroups.keys(), ...finalGroups.keys()]).map(model => ({ model,
      raw_rows: modelGroups.get(model)?.length || 0, final_events: finalGroups.get(model)?.length || 0,
      ...tokenTotals(finalGroups.get(model) || []) })).sort((a, b) => compare(b.total_tokens, a.total_tokens) || compare(a.model, b.model));
    const unknown_model_count = new Set(source.filter(e => engine.priceEvent(e).official_cost == null)
      .map(e => keyOf(engine.resolve(e.model_raw).normalized, e.provider))).size;
    const ignored_lines = reports.reduce((sum, r) => sum + r.ignored_lines, 0);
    const pending_bytes = reports.reduce((sum, r) => sum + r.pending_bytes, 0);
    const duplicate_rows_collapsed = Math.max(0, raw.length - source.length);
    const check = (name, passed, detail) => ({ name, status: passed ? 'PASS' : 'ATTENTION', detail });
    const checks = [
      check('事件 ID 对账', !missing_event_ids && !extra_event_ids, `source=${source.length} database=${database.length} missing=${missing_event_ids} extra=${extra_event_ids}`),
      check('Token 字段对账', !field_mismatches && TOTAL_FIELDS.every(field => source_totals[field] === database_totals[field]), `field_mismatches=${field_mismatches}`),
      check('重复快照归并', true, `raw_rows=${raw.length} final_events=${source.length} collapsed=${duplicate_rows_collapsed}`),
      check('未完成日志行', !pending_bytes, `pending_bytes=${pending_bytes}`),
      check('Ignored source lines', !ignored_lines, `ignored_lines=${ignored_lines}`),
      check('价格覆盖', !unknown_model_count, `unknown_models=${unknown_model_count}`),
      check('Source file stability', !unstable_files, `reused=${files_reused} rebuilt=${files_rebuilt} unstable=${unstable_files}`),
      check('Ledger integrity', !ledgerWarnings.length, ledgerWarnings.join('; ') || 'Validated ledger fields')
    ];
    return { generated_at: now(), audit_mode: full ? 'full' : 'cached', source_files: discovered.files.length,
      source_files_with_usage: reports.filter(r => r.raw_events.some(e => matches(e, filter, engine))).length,
      files_reused, files_rebuilt, unstable_files, source_raw_usage_rows: raw.length,
      source_unique_events: source.length, database_events: database.length, duplicate_rows_collapsed,
      zero_usage_placeholders: reports.reduce((sum, r) => sum + r.zero_usage_rows, 0), ignored_lines, pending_bytes,
      missing_event_ids, extra_event_ids, field_mismatches, source_latest_timestamp: latestTimestamp(source),
      database_latest_timestamp: latestTimestamp(database), source_totals, database_totals, models, unknown_model_count,
      status: checks.every(c => c.status === 'PASS') ? 'PASS' : 'ATTENTION', checks, warnings: unique(warnings) };
  }

  const operations = {
    async refresh_dashboard({ filter = {} } = {}) {
      filter = normalizeFilter(filter);
      const result = await scan(await load(), filter.provider);
      return { scan: result.report, dashboard: dashboardView(result.snapshot, filter, engine, warningsFor(result.snapshot)) };
    },
    async get_dashboard({ filter = {} } = {}) {
      const snapshot = await load();
      return { dashboard: dashboardView(snapshot, normalizeFilter(filter), engine, warningsFor(snapshot)) };
    },
    async get_evidence({ filter = {}, model, provider } = {}) {
      return { evidence: evidenceView(await load(), normalizeFilter(filter), engine, model, provider) };
    },
    async export_dashboard({ filter = {}, format = 'json' } = {}) {
      const snapshot = await load();
      return exportView(dashboardView(snapshot, normalizeFilter(filter), engine, warningsFor(snapshot)), format, 'dashboard');
    },
    async get_audit_summary({ filter = {} } = {}) {
      return { audit: await audit(await load(), normalizeFilter(filter), false) };
    },
    async export_audit_report({ filter = {}, format = 'json' } = {}) {
      return exportView(await audit(await load(), normalizeFilter(filter), true), format, 'audit');
    },
    async import_relay({ content, format = 'auto', source_name = '' } = {}) {
      if (typeof content !== 'string') throw new TypeError('Relay content must be text');
      if (Buffer.byteLength(content, 'utf8') > MAX_IMPORT_BYTES) throw new Error('Relay content exceeds 50 MiB limit');
      if (typeof source_name !== 'string') throw new TypeError('Relay source name must be text');
      // Renderer supplies a display name, not a path. Keep no directory components.
      source_name = path.win32.basename(path.posix.basename(source_name)).slice(0, 255);
      if (typeof format !== 'string') throw new TypeError('Invalid relay format');
      const parsed = parseRelay(content, format.trim().toLowerCase() || 'auto', source_name);
      const snapshot = await load();
      snapshot.relay = snapshot.relay.filter(record => record.source_hash !== parsed.source_hash).concat(parsed.records);
      await store.save(snapshot);
      return { import: { source_hash: parsed.source_hash, source_name, records_imported: parsed.records.length, warnings: parsed.warnings } };
    },
    async get_reconciliation({ filter = {} } = {}) {
      return { reconciliation: reconciliationView(await load(), normalizeFilter(filter), engine, ledgerWarnings) };
    },
    async export_reconciliation({ filter = {}, format = 'json' } = {}) {
      return exportView(reconciliationView(await load(), normalizeFilter(filter), engine, ledgerWarnings), format, 'reconciliation');
    },
    async backup_database() {
      return { backup_path: await store.backup() };
    },
    async rebuild_usage_ledger({ provider } = {}) {
      provider = providerKey(provider);
      const backup_path = await store.backup();
      const result = await scan(await load(), provider, true);
      auditCache.clear();
      if (!provider) ledgerWarnings = [];
      return { rebuild: { backup_path, scan: result.report } };
    }
  };
  // Every public operation, including reads and exports, shares this queue.
  // Recovery uses a separate swallowed tail; the caller still receives rejection.
  return Object.fromEntries(Object.entries(operations).map(([name, operation]) => [name, (...args) => {
    const result = queue.then(() => operation(...args));
    queue = result.catch(() => {});
    return result;
  }]));
}

module.exports = { createTokenboxCore };
