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
const STORE_FILES = ['ledger.ndjson', 'cursors.json', 'relay.ndjson', 'state.json'];
const STAT_CONCURRENCY = 32;
const TOKENS_PER_MILLION = 1000000n;
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
const now = () => new Date().toISOString();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const unique = values => [...new Set(values)].sort(compare);
const keyOf = (...values) => JSON.stringify(values);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const pick = (value, fields) => Object.fromEntries(fields.map(key => [key, value[key]]));
const eventTimeCache = new WeakMap();
function eventTiming(event) {
  let cached = eventTimeCache.get(event);
  if (!cached) {
    const ms = timestampMs(event.timestamp);
    let date;
    if (!Number.isFinite(ms)) {
      date = typeof event.timestamp === 'string' && event.timestamp.length >= 10 ? event.timestamp.slice(0, 10) : 'unknown-date';
    } else {
      const d = new Date(ms);
      date = `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    cached = { ms, date };
    eventTimeCache.set(event, cached);
  }
  return cached;
}
async function mapConcurrent(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let cursor = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}
function sameEventList(left, right) {
  if (left.length !== right.length) return false;
  const byId = new Map(left.map(event => [event.event_id, event]));
  for (const event of right) {
    const other = byId.get(event.event_id);
    if (!other) return false;
    for (const field of EVENT_FIELDS) {
      const a = field === 'requests' && !Number.isSafeInteger(other[field]) ? null : other[field];
      const b = field === 'requests' && !Number.isSafeInteger(event[field]) ? null : event[field];
      if (a !== b) return false;
    }
  }
  return true;
}
function formatHitRate(cacheRead, totalTokens) {
  return `${totalTokens ? (100 * cacheRead / totalTokens).toFixed(2) : '0.00'}%`;
}
function roundedQuotient(numerator, denominator) {
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  let quotient = magnitude / denominator;
  const twiceRemainder = (magnitude % denominator) * 2n;
  if (twiceRemainder > denominator || (twiceRemainder === denominator && quotient % 2n !== 0n)) quotient += 1n;
  return negative ? -quotient : quotient;
}
function cacheSavingsScaled(event, identity) {
  const cacheRead = event.cache_read_tokens || 0;
  if (cacheRead <= 0 || !identity?.price || identity.price.currency !== 'USD') return 0n;
  const inputRate = parseAmount(identity.price.input);
  const cacheReadRate = parseAmount(identity.price.cache_read);
  if (inputRate <= cacheReadRate) return 0n;
  return roundedQuotient(BigInt(cacheRead) * (inputRate - cacheReadRate), TOKENS_PER_MILLION);
}
// Aggregated sources (Hermes) carry an explicit request count; everything else
// counts unique session/request pairs so snapshot duplicates cannot inflate it.
const requestCount = events => {
  let explicit = 0;
  const pairs = new Set();
  for (const event of events) {
    if (Number.isSafeInteger(event.requests)) explicit += event.requests;
    else pairs.add(`${event.session_id.length}:${event.session_id}|${event.request_id}`);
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
    const next = eventTiming(event).ms;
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
function matches(value, filter, engine, relay = false, resolvedModelFilter = null) {
  if (filter.provider && value.provider !== filter.provider && !(relay && !value.provider)) return false;
  const date = relay ? value.date : eventTiming(value).date;
  if (filter.from && date < filter.from) return false;
  if (filter.to && date > filter.to) return false;
  if (filter.model) {
    const target = resolvedModelFilter ?? engine.resolve(filter.model).normalized;
    if (engine.resolve(value.model_raw).normalized !== target) return false;
  }
  return true;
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
function addCalendarDays(ymd, deltaDays) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}
function diffCalendarDays(fromYmd, toYmd) {
  const [y1, m1, d1] = fromYmd.split('-').map(Number);
  const [y2, m2, d2] = toYmd.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
function lowerBoundDate(items, target) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].date < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function upperBoundDate(items, target) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].date <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function compactTokensLabel(value) {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(value);
}
function formatUsdShort(amountStr) {
  const num = Number(amountStr);
  if (!Number.isFinite(num)) return `$${amountStr}`;
  if (num >= 1000) return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${num.toFixed(num >= 1 ? 2 : 4)}`;
}

// Build an immutable in-memory OLAP rollup cube (date x provider x model) +
// session cube + per-model inverted index ONCE per snapshot. Subsequent
// dashboard / reconciliation / evidence queries run in sub-millisecond time
// instead of linearly scanning 30k+ raw events.
function buildLedgerIndex(snapshot, engine, priceCache) {
  const identityCache = new Map();
  const resolveCached = raw => {
    let hit = identityCache.get(raw);
    if (!hit) { hit = engine.resolve(raw); identityCache.set(raw, hit); }
    return hit;
  };
  const sessionIntern = new Map();
  const reqPairIntern = new Map();
  const cellMap = new Map();
  const sessionCellMap = new Map();
  const eventsByModel = new Map();
  const internSession = id => {
    let idx = sessionIntern.get(id);
    if (idx === undefined) { idx = sessionIntern.size; sessionIntern.set(id, idx); }
    return idx;
  };
  const internReqPair = (sidInt, requestId) => {
    const key = `${sidInt}|${requestId}`;
    let idx = reqPairIntern.get(key);
    if (idx === undefined) { idx = reqPairIntern.size; reqPairIntern.set(key, idx); }
    return idx;
  };

  const events = snapshot.events;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const timing = eventTiming(event);
    const date = timing.date;
    const ms = timing.ms;
    const identity = resolveCached(event.model_raw);
    const model = identity.normalized;
    let entry = priceCache?.get(event);
    if (!entry) {
      const price = engine.priceEvent(event);
      entry = {
        official_cost: price.official_cost,
        cost_status: price.cost_status,
        price_source: price.price_source,
        costScaled: price.official_cost != null ? parseAmount(price.official_cost) : 0n,
        savedScaled: cacheSavingsScaled(event, identity)
      };
      if (priceCache) priceCache.set(event, entry);
    }

    const sidInt = internSession(event.session_id);
    const explicitReq = Number.isSafeInteger(event.requests) ? event.requests : null;
    const reqPairInt = explicitReq === null ? internReqPair(sidInt, event.request_id) : -1;
    const total = event.input_tokens + event.output_tokens + event.cache_write_tokens + event.cache_read_tokens;

    // 1. OLAP cell: (date, provider, model_normalized)
    const cKey = `${date}\0${event.provider}\0${model}`;
    let cell = cellMap.get(cKey);
    if (!cell) {
      cell = {
        date,
        provider: event.provider,
        model,
        priceSource: entry.price_source,
        rawAliasSet: new Set(),
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        total: 0,
        eventCount: 0,
        explicitRequests: 0,
        officialCostScaled: 0n,
        cacheSavedScaled: 0n,
        hasUnpriced: false,
        hasLongContextPending: false,
        latestMs: -Infinity,
        latestTs: null,
        sessionSet: new Set(),
        reqPairSet: new Set(),
        sourceHashSet: new Set()
      };
      cellMap.set(cKey, cell);
    }
    cell.rawAliasSet.add(event.model_raw);
    cell.input += event.input_tokens;
    cell.output += event.output_tokens;
    cell.cacheWrite += event.cache_write_tokens;
    cell.cacheRead += event.cache_read_tokens;
    cell.total += total;
    cell.eventCount++;
    if (explicitReq !== null) cell.explicitRequests += explicitReq;
    else cell.reqPairSet.add(reqPairInt);
    cell.officialCostScaled += entry.costScaled;
    cell.cacheSavedScaled += entry.savedScaled;
    if (entry.official_cost == null) cell.hasUnpriced = true;
    else if (entry.cost_status === '长上下文价格待确认') cell.hasLongContextPending = true;
    if (ms > cell.latestMs) { cell.latestMs = ms; cell.latestTs = event.timestamp; }
    cell.sessionSet.add(sidInt);
    cell.sourceHashSet.add(event.source_file_hash);

    // 2. Session cell: (date, provider, session_id)
    const sKey = `${date}\0${event.provider}\0${sidInt}`;
    let sCell = sessionCellMap.get(sKey);
    if (!sCell) {
      sCell = {
        date,
        provider: event.provider,
        sessionId: event.session_id,
        sidInt,
        modelSet: new Set(),
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        total: 0,
        explicitRequests: 0,
        reqPairSet: new Set(),
        officialCostScaled: 0n,
        hasUnpriced: false
      };
      sessionCellMap.set(sKey, sCell);
    }
    sCell.modelSet.add(model);
    sCell.input += event.input_tokens;
    sCell.output += event.output_tokens;
    sCell.cacheWrite += event.cache_write_tokens;
    sCell.cacheRead += event.cache_read_tokens;
    sCell.total += total;
    if (explicitReq !== null) sCell.explicitRequests += explicitReq;
    else sCell.reqPairSet.add(reqPairInt);
    sCell.officialCostScaled += entry.costScaled;
    if (entry.official_cost == null) sCell.hasUnpriced = true;

    // 3. Inverted index for O(1) model evidence lookup
    let mList = eventsByModel.get(model);
    if (!mList) { mList = []; eventsByModel.set(model, mList); }
    mList.push(event);
  }

  const cells = [];
  for (const cell of cellMap.values()) {
    cells.push({
      date: cell.date,
      provider: cell.provider,
      model: cell.model,
      priceSource: cell.priceSource,
      rawAliases: [...cell.rawAliasSet].sort(compare),
      input: cell.input,
      output: cell.output,
      cacheWrite: cell.cacheWrite,
      cacheRead: cell.cacheRead,
      total: cell.total,
      eventCount: cell.eventCount,
      explicitRequests: cell.explicitRequests,
      officialCostScaled: cell.officialCostScaled,
      cacheSavedScaled: cell.cacheSavedScaled,
      hasUnpriced: cell.hasUnpriced,
      hasLongContextPending: cell.hasLongContextPending,
      latestMs: cell.latestMs,
      latestTs: cell.latestTs,
      sessionIds: Int32Array.from(cell.sessionSet),
      reqPairIds: Int32Array.from(cell.reqPairSet),
      sourceFileHashes: [...cell.sourceHashSet].sort(compare)
    });
  }
  cells.sort((a, b) => compare(a.date, b.date) || compare(a.provider, b.provider) || compare(a.model, b.model));

  const sessionCells = [];
  for (const sc of sessionCellMap.values()) {
    sessionCells.push({
      date: sc.date,
      provider: sc.provider,
      sessionId: sc.sessionId,
      sidInt: sc.sidInt,
      models: [...sc.modelSet].sort(compare),
      input: sc.input,
      output: sc.output,
      cacheWrite: sc.cacheWrite,
      cacheRead: sc.cacheRead,
      total: sc.total,
      explicitRequests: sc.explicitRequests,
      reqPairIds: Int32Array.from(sc.reqPairSet),
      officialCostScaled: sc.officialCostScaled,
      hasUnpriced: sc.hasUnpriced
    });
  }
  sessionCells.sort((a, b) => compare(a.date, b.date) || compare(a.provider, b.provider) || (a.sidInt - b.sidInt));

  const sortEvidenceEvents = list => list.sort((a, b) => {
    const left = eventTiming(a).ms;
    const right = eventTiming(b).ms;
    return compare(Number.isFinite(right) ? right : -Infinity, Number.isFinite(left) ? left : -Infinity)
      || compare(a.event_id, b.event_id);
  });
  for (const list of eventsByModel.values()) sortEvidenceEvents(list);

  // Reusable O(1)-reset stamp arrays for zero-allocation exact cardinality counting.
  const sessionStamp = new Int32Array(Math.max(1, sessionIntern.size));
  const reqStamp = new Int32Array(Math.max(1, reqPairIntern.size));
  let stampGen = 0;
  function nextGen() {
    stampGen += 1;
    if (stampGen >= 2147483640) {
      sessionStamp.fill(0);
      reqStamp.fill(0);
      stampGen = 1;
    }
    return stampGen;
  }
  function countDistinctSessions(cellList) {
    const g = nextGen();
    let count = 0;
    for (let i = 0; i < cellList.length; i++) {
      const arr = cellList[i].sessionIds;
      for (let j = 0; j < arr.length; j++) {
        const id = arr[j];
        if (sessionStamp[id] !== g) { sessionStamp[id] = g; count++; }
      }
    }
    return count;
  }
  function countDistinctRequests(cellList) {
    const g = nextGen();
    let total = 0;
    for (let i = 0; i < cellList.length; i++) {
      total += cellList[i].explicitRequests;
      const arr = cellList[i].reqPairIds;
      for (let j = 0; j < arr.length; j++) {
        const id = arr[j];
        if (reqStamp[id] !== g) { reqStamp[id] = g; total++; }
      }
    }
    return total;
  }

  return {
    cells,
    sessionCells,
    eventsByModel,
    countDistinctSessions,
    countDistinctRequests,
    sliceCells(filter, modelNormalized) {
      const lo = filter.from ? lowerBoundDate(cells, filter.from) : 0;
      const hi = filter.to ? upperBoundDate(cells, filter.to) : cells.length;
      const out = [];
      for (let i = lo; i < hi; i++) {
        const c = cells[i];
        if (filter.provider && c.provider !== filter.provider) continue;
        if (modelNormalized && c.model !== modelNormalized) continue;
        out.push(c);
      }
      return out;
    },
    sliceSessionCells(filter, modelNormalized) {
      const lo = filter.from ? lowerBoundDate(sessionCells, filter.from) : 0;
      const hi = filter.to ? upperBoundDate(sessionCells, filter.to) : sessionCells.length;
      const out = [];
      for (let i = lo; i < hi; i++) {
        const sc = sessionCells[i];
        if (filter.provider && sc.provider !== filter.provider) continue;
        if (modelNormalized && !sc.models.includes(modelNormalized)) continue;
        out.push(sc);
      }
      return out;
    }
  };
}

function cellCostStatus(hasUnpriced, hasLongContextPending, total = false) {
  if (hasUnpriced) return total ? '部分模型未定价' : '未定价模型';
  if (hasLongContextPending) return '长上下文价格待确认';
  return '官方估算';
}

function pctDelta(current, previous) {
  if (!previous) return null;
  return Number(((100 * (current - previous)) / previous).toFixed(1));
}

function buildDiagnostics({ totals, providers, models, daily, topSessions, anomalies }) {
  const insights = [];
  if (!totals.total_tokens) return insights;

  // 1. Prompt cache savings highlight
  const savedNum = Number(totals.cache_saved_estimate) || 0;
  if (savedNum >= 0.01) {
    const topSaver = [...providers].sort((a, b) => (Number(b.cache_saved_estimate) || 0) - (Number(a.cache_saved_estimate) || 0))[0];
    const extra = topSaver && Number(topSaver.cache_saved_estimate) > 0
      ? `，其中 ${topSaver.provider}（命中率 ${topSaver.cache_hit_rate}）贡献 ${formatUsdShort(topSaver.cache_saved_estimate)}`
      : '';
    insights.push({
      kind: 'positive',
      title: '缓存命中显著降本',
      metric: `省 ${formatUsdShort(totals.cache_saved_estimate)}`,
      detail: `当前总缓存命中率 ${totals.cache_hit_rate}，按官方单价估算已节省 ${formatUsdShort(totals.cache_saved_estimate)}${extra}。`
    });
  }

  // 2. Low-cache-hit high-spend optimization opportunity
  const lowCacheTarget = providers.find(p => p.token_share >= 12 && Number(p.official_cost) >= 10
    && (p.total_tokens ? (100 * p.cache_read_tokens / p.total_tokens) : 0) < 25);
  if (lowCacheTarget) {
    insights.push({
      kind: 'opportunity',
      title: `${lowCacheTarget.provider} 缓存优化空间大`,
      metric: `命中 ${lowCacheTarget.cache_hit_rate}`,
      detail: `${lowCacheTarget.provider} 占总用量 ${lowCacheTarget.token_share.toFixed(1)}%（官方估算 ${formatUsdShort(lowCacheTarget.official_cost)}），但缓存命中率仅 ${lowCacheTarget.cache_hit_rate}；保持系统提示词与上下文前缀稳定可大幅降低输入费用。`
    });
  }

  // 3. Peak spike anomaly
  if (anomalies.length) {
    const peak = anomalies[0];
    insights.push({
      kind: 'warning',
      title: '检测到用量峰值日',
      metric: `${peak.spike_ratio}× 日中位数`,
      detail: `${peak.date} 单日消耗 ${compactTokensLabel(peak.total_tokens)} Token（官方估算 ${formatUsdShort(peak.official_cost)}），为活跃日中位数的 ${peak.spike_ratio} 倍；点击趋势图对应柱子可直接下钻当日明细。`
    });
  }

  // 4. Pareto concentration + top heavy session
  if (models.length >= 3) {
    const byTokens = [...models].sort((a, b) => b.total_tokens - a.total_tokens);
    const top3 = byTokens.slice(0, 3);
    const top3Share = top3.reduce((sum, m) => sum + (Number(m.token_share) || 0), 0);
    const seenNames = new Map();
    for (const m of top3) seenNames.set(m.model, (seenNames.get(m.model) || 0) + 1);
    const labels = top3.map(m => (seenNames.get(m.model) > 1 ? `${m.model}(${m.provider})` : m.model));
    const heavySession = topSessions[0];
    const sessionHint = heavySession && heavySession.token_share >= 5
      ? `；单会话最高为 ${heavySession.provider}（${compactTokensLabel(heavySession.total_tokens)} Token，占 ${heavySession.token_share.toFixed(1)}%）`
      : '';
    insights.push({
      kind: 'info',
      title: '头部模型集中度',
      metric: `Top3 占 ${top3Share.toFixed(1)}%`,
      detail: `${labels.join(' / ')} 合计贡献 ${top3Share.toFixed(1)}% 总 Token${sessionHint}。`
    });
  }

  // 5. Unpriced coverage blind spot
  if (totals.unknown_model_count > 0) {
    const unpricedTokens = models.filter(m => m.cost_status === '未定价模型').reduce((s, m) => s + m.total_tokens, 0);
    const unpricedShare = totals.total_tokens ? (100 * unpricedTokens / totals.total_tokens) : 0;
    insights.push({
      kind: 'warning',
      title: '未定价模型覆盖提示',
      metric: `占 ${unpricedShare.toFixed(1)}% Token`,
      detail: `${totals.unknown_model_count} 个未定价模型合计 ${compactTokensLabel(unpricedTokens)} Token（${unpricedShare.toFixed(1)}%）未计入官方金额；可在右上角「自定义单价」补齐估算。`
    });
  }

  return insights.slice(0, 5);
}

function dashboardView(snapshot, filter, engine, warnings = [], priceCache = null, index = null) {
  const idx = index || buildLedgerIndex(snapshot, engine, priceCache);
  const filterModelNormalized = filter.model ? engine.resolve(filter.model).normalized : null;
  const matchedCells = idx.sliceCells(filter, filterModelNormalized);
  const records = effectiveRelay(snapshot.relay.filter(record => matches(record, filter, engine, true, filterModelNormalized)), engine);

  const summarizeCells = cellList => {
    let input = 0, output = 0, cacheWrite = 0, cacheRead = 0, total = 0;
    let costScaled = 0n, savedScaled = 0n;
    let hasUnpriced = false, hasLongContextPending = false;
    let latestMs = -Infinity, latestTs = null;
    for (let i = 0; i < cellList.length; i++) {
      const c = cellList[i];
      input += c.input;
      output += c.output;
      cacheWrite += c.cacheWrite;
      cacheRead += c.cacheRead;
      total += c.total;
      costScaled += c.officialCostScaled;
      savedScaled += c.cacheSavedScaled;
      if (c.hasUnpriced) hasUnpriced = true;
      if (c.hasLongContextPending) hasLongContextPending = true;
      if (c.latestMs > latestMs) { latestMs = c.latestMs; latestTs = c.latestTs; }
    }
    return {
      input_tokens: input,
      output_tokens: output,
      cache_write_tokens: cacheWrite,
      cache_read_tokens: cacheRead,
      total_tokens: total,
      requests: idx.countDistinctRequests(cellList),
      sessions: idx.countDistinctSessions(cellList),
      cache_hit_rate: formatHitRate(cacheRead, total),
      official_cost: formatAmount(costScaled),
      cache_saved_estimate: formatAmount(savedScaled),
      actual_cost: null,
      cost_status: cellCostStatus(hasUnpriced, hasLongContextPending, false),
      _hasUnpriced: hasUnpriced,
      _hasLongContextPending: hasLongContextPending,
      _costScaled: costScaled,
      _latestTs: latestTs
    };
  };

  const totalSummary = summarizeCells(matchedCells);
  const totalFilteredTokens = totalSummary.total_tokens;

  const relayByProviderModel = new Map();
  const relayByDate = new Map();
  const relayByProvider = new Map();
  for (const record of records) {
    if (record.provider) {
      const normModel = engine.resolve(record.model_raw).normalized;
      const pmKey = `${normModel}\0${record.provider}`;
      if (!relayByProviderModel.has(pmKey)) relayByProviderModel.set(pmKey, []);
      relayByProviderModel.get(pmKey).push(record);
      if (!relayByProvider.has(record.provider)) relayByProvider.set(record.provider, []);
      relayByProvider.get(record.provider).push(record);
    }
    if (!relayByDate.has(record.date)) relayByDate.set(record.date, []);
    relayByDate.get(record.date).push(record);
  }

  // Group cells in a single pass across models, daily, and providers.
  const modelGroups = new Map();
  const dailyGroups = new Map();
  const providerGroups = new Map();
  for (let i = 0; i < matchedCells.length; i++) {
    const c = matchedCells[i];
    const mKey = `${c.model}\0${c.provider}`;
    let mg = modelGroups.get(mKey);
    if (!mg) { mg = []; modelGroups.set(mKey, mg); }
    mg.push(c);

    let dg = dailyGroups.get(c.date);
    if (!dg) { dg = []; dailyGroups.set(c.date, dg); }
    dg.push(c);

    let pg = providerGroups.get(c.provider);
    if (!pg) { pg = []; providerGroups.set(c.provider, pg); }
    pg.push(c);
  }

  const models = [];
  for (const [mKey, groupCells] of modelGroups.entries()) {
    const first = groupCells[0];
    const agg = summarizeCells(groupCells);
    const aliasSet = new Set();
    for (let i = 0; i < groupCells.length; i++) {
      for (const alias of groupCells[i].rawAliases) aliasSet.add(alias);
    }
    const money = currencyTotals(relayByProviderModel.get(mKey) || []);
    models.push({
      model: first.model,
      provider_key: first.provider,
      provider: providerLabel(first.provider),
      raw_aliases: [...aliasSet].sort(compare),
      input_tokens: agg.input_tokens,
      output_tokens: agg.output_tokens,
      cache_write_tokens: agg.cache_write_tokens,
      cache_read_tokens: agg.cache_read_tokens,
      total_tokens: agg.total_tokens,
      requests: agg.requests,
      sessions: agg.sessions,
      cache_hit_rate: agg.cache_hit_rate,
      official_cost: agg.official_cost,
      cache_saved_estimate: agg.cache_saved_estimate,
      cost_status: agg.cost_status,
      token_share: totalFilteredTokens ? Number((100 * agg.total_tokens / totalFilteredTokens).toFixed(2)) : 0,
      actual_cost: money.currency === 'USD' ? money.amount : null,
      actual_cost_by_currency: money.byCurrency,
      actual_currency: money.currency,
      price_source: first.priceSource
    });
  }
  models.sort((a, b) => compare(parseAmount(b.official_cost), parseAmount(a.official_cost))
    || compare(a.model, b.model) || compare(a.provider, b.provider));

  const daily = [];
  for (const [date, groupCells] of dailyGroups.entries()) {
    const agg = summarizeCells(groupCells);
    const money = currencyTotals(relayByDate.get(date) || []);
    daily.push({
      date,
      input_tokens: agg.input_tokens,
      output_tokens: agg.output_tokens,
      cache_write_tokens: agg.cache_write_tokens,
      cache_read_tokens: agg.cache_read_tokens,
      total_tokens: agg.total_tokens,
      requests: agg.requests,
      sessions: agg.sessions,
      cache_hit_rate: agg.cache_hit_rate,
      official_cost: agg.official_cost,
      cache_saved_estimate: agg.cache_saved_estimate,
      cost_status: agg.cost_status,
      actual_cost: money.currency === 'USD' ? money.amount : null,
      actual_cost_by_currency: money.byCurrency,
      actual_currency: money.currency
    });
  }
  daily.sort((a, b) => compare(a.date, b.date));

  const providers = [];
  for (const [provider, groupCells] of providerGroups.entries()) {
    const agg = summarizeCells(groupCells);
    const money = currencyTotals(relayByProvider.get(provider) || []);
    let modelCount = 0, unknownModelCount = 0;
    for (const row of models) {
      if (row.provider_key !== provider) continue;
      modelCount++;
      if (row.cost_status === '未定价模型') unknownModelCount++;
    }
    providers.push({
      provider_key: provider,
      provider: providerLabel(provider),
      input_tokens: agg.input_tokens,
      output_tokens: agg.output_tokens,
      cache_write_tokens: agg.cache_write_tokens,
      cache_read_tokens: agg.cache_read_tokens,
      total_tokens: agg.total_tokens,
      requests: agg.requests,
      sessions: agg.sessions,
      cache_hit_rate: agg.cache_hit_rate,
      official_cost: agg.official_cost,
      cache_saved_estimate: agg.cache_saved_estimate,
      cost_status: agg.cost_status,
      model_count: modelCount,
      unknown_model_count: unknownModelCount,
      token_share: totalFilteredTokens ? Number((100 * agg.total_tokens / totalFilteredTokens).toFixed(2)) : 0,
      actual_cost: money.currency === 'USD' ? money.amount : null,
      actual_cost_by_currency: money.byCurrency,
      actual_currency: money.currency
    });
  }
  providers.sort((a, b) => compare(b.total_tokens, a.total_tokens) || compare(a.provider, b.provider));

  const money = currencyTotals(records);
  const activeDays = daily.length;
  const totals = {
    input_tokens: totalSummary.input_tokens,
    output_tokens: totalSummary.output_tokens,
    cache_write_tokens: totalSummary.cache_write_tokens,
    cache_read_tokens: totalSummary.cache_read_tokens,
    total_tokens: totalSummary.total_tokens,
    requests: totalSummary.requests,
    sessions: totalSummary.sessions,
    cache_hit_rate: totalSummary.cache_hit_rate,
    official_cost: totalSummary.official_cost,
    cache_saved_estimate: totalSummary.cache_saved_estimate,
    cost_status: cellCostStatus(totalSummary._hasUnpriced, totalSummary._hasLongContextPending, true),
    model_count: models.length,
    unknown_model_count: models.filter(row => row.cost_status === '未定价模型').length,
    active_days: activeDays,
    avg_daily_tokens: activeDays ? Math.round(totalSummary.total_tokens / activeDays) : 0,
    avg_tokens_per_request: totalSummary.requests ? Math.round(totalSummary.total_tokens / totalSummary.requests) : 0,
    actual_cost: money.currency === 'USD' ? money.amount : null,
    actual_cost_by_currency: money.byCurrency,
    actual_currency: money.currency,
    billable_input_tokens: totalSummary.input_tokens + totalSummary.cache_write_tokens + totalSummary.cache_read_tokens
  };

  // Period-over-period comparison (exact previous equal-length window via OLAP binary search)
  let comparison = null;
  if (filter.from && filter.to) {
    const windowDays = diffCalendarDays(filter.from, filter.to) + 1;
    if (windowDays >= 1 && windowDays <= 366) {
      const prevTo = addCalendarDays(filter.from, -1);
      const prevFrom = addCalendarDays(filter.from, -windowDays);
      const prevCells = idx.sliceCells({ ...filter, from: prevFrom, to: prevTo }, filterModelNormalized);
      const prev = summarizeCells(prevCells);
      const curCostNum = Number(totals.official_cost) || 0;
      const prevCostNum = Number(prev.official_cost) || 0;
      const curHitNum = totals.total_tokens ? (100 * totals.cache_read_tokens / totals.total_tokens) : 0;
      const prevHitNum = prev.total_tokens ? (100 * prev.cache_read_tokens / prev.total_tokens) : 0;
      comparison = {
        previous_from: prevFrom,
        previous_to: prevTo,
        window_days: windowDays,
        previous_total_tokens: prev.total_tokens,
        previous_official_cost: prev.official_cost,
        previous_requests: prev.requests,
        total_tokens_delta: totals.total_tokens - prev.total_tokens,
        total_tokens_pct: pctDelta(totals.total_tokens, prev.total_tokens),
        official_cost_delta: formatAmount(totalSummary._costScaled - prev._costScaled),
        official_cost_pct: pctDelta(curCostNum, prevCostNum),
        requests_delta: totals.requests - prev.requests,
        requests_pct: pctDelta(totals.requests, prev.requests),
        cache_hit_rate_delta_pp: prev.total_tokens ? Number((curHitNum - prevHitNum).toFixed(2)) : null
      };
    }
  }

  // Burn-rate & 30-day run-rate projection
  const spanDays = filter.from && filter.to
    ? Math.max(1, diffCalendarDays(filter.from, filter.to) + 1)
    : Math.max(1, activeDays);
  const burnDenominator = activeDays ? Math.min(spanDays, Math.max(activeDays, spanDays)) : 1;
  const dailyBurnTokens = activeDays ? Math.round(totals.total_tokens / burnDenominator) : 0;
  const dailyBurnCostScaled = activeDays ? roundedQuotient(totalSummary._costScaled, BigInt(burnDenominator)) : 0n;
  const forecast = {
    basis_days: activeDays ? burnDenominator : 0,
    daily_burn_tokens: dailyBurnTokens,
    daily_burn_cost: formatAmount(dailyBurnCostScaled),
    projected_30d_tokens: dailyBurnTokens * 30,
    projected_30d_cost: formatAmount(dailyBurnCostScaled * 30n)
  };

  // Peak anomaly detection across active days (median-based robust spike detector)
  const anomalies = [];
  if (daily.length >= 4) {
    const sortedVals = daily.map(d => d.total_tokens).sort((a, b) => a - b);
    const mid = sortedVals.length >>> 1;
    const median = sortedVals.length % 2 ? sortedVals[mid] : (sortedVals[mid - 1] + sortedVals[mid]) / 2;
    const avg = totals.total_tokens / daily.length;
    const threshold = Math.max(median * 2.5, avg * 1.8);
    if (threshold > 0) {
      for (const row of daily) {
        if (row.total_tokens >= threshold && row.total_tokens > totals.total_tokens * 0.04) {
          anomalies.push({
            date: row.date,
            total_tokens: row.total_tokens,
            official_cost: row.official_cost,
            requests: row.requests,
            spike_ratio: Number((row.total_tokens / Math.max(1, median)).toFixed(1))
          });
        }
      }
      anomalies.sort((a, b) => b.total_tokens - a.total_tokens);
    }
  }

  // Top 15 heaviest sessions from sessionCells (sub-millisecond)
  const matchedSessionCells = idx.sliceSessionCells(filter, filterModelNormalized);
  const sessionAggMap = new Map();
  for (let i = 0; i < matchedSessionCells.length; i++) {
    const sc = matchedSessionCells[i];
    const key = `${sc.provider}\0${sc.sidInt}`;
    let acc = sessionAggMap.get(key);
    if (!acc) {
      acc = {
        session_id: sc.sessionId,
        provider_key: sc.provider,
        provider: providerLabel(sc.provider),
        first_date: sc.date,
        last_date: sc.date,
        modelSet: new Set(),
        input_tokens: 0,
        output_tokens: 0,
        cache_write_tokens: 0,
        cache_read_tokens: 0,
        total_tokens: 0,
        officialCostScaled: 0n,
        hasUnpriced: false,
        cells: []
      };
      sessionAggMap.set(key, acc);
    }
    if (sc.date < acc.first_date) acc.first_date = sc.date;
    if (sc.date > acc.last_date) acc.last_date = sc.date;
    for (const m of sc.models) acc.modelSet.add(m);
    acc.input_tokens += sc.input;
    acc.output_tokens += sc.output;
    acc.cache_write_tokens += sc.cacheWrite;
    acc.cache_read_tokens += sc.cacheRead;
    acc.total_tokens += sc.total;
    acc.officialCostScaled += sc.officialCostScaled;
    if (sc.hasUnpriced) acc.hasUnpriced = true;
    acc.cells.push(sc);
  }
  const topSessions = [...sessionAggMap.values()]
    .sort((a, b) => b.total_tokens - a.total_tokens || compare(a.session_id, b.session_id))
    .slice(0, 15)
    .map(acc => ({
      session_id: acc.session_id,
      provider_key: acc.provider_key,
      provider: acc.provider,
      models: [...acc.modelSet].sort(compare),
      first_date: acc.first_date,
      last_date: acc.last_date,
      requests: idx.countDistinctRequests(acc.cells),
      input_tokens: acc.input_tokens,
      output_tokens: acc.output_tokens,
      cache_write_tokens: acc.cache_write_tokens,
      cache_read_tokens: acc.cache_read_tokens,
      total_tokens: acc.total_tokens,
      cache_hit_rate: formatHitRate(acc.cache_read_tokens, acc.total_tokens),
      official_cost: formatAmount(acc.officialCostScaled),
      cost_status: acc.hasUnpriced ? '部分未定价' : '官方估算',
      token_share: totalFilteredTokens ? Number((100 * acc.total_tokens / totalFilteredTokens).toFixed(2)) : 0
    }));

  const insights = buildDiagnostics({ totals, providers, models, daily, topSessions, anomalies });

  const messages = [...warnings];
  if (totals.unknown_model_count) messages.push('存在未定价模型：Token 已统计，但未计入官方金额。');
  if (totals.cost_status === '长上下文价格待确认') messages.push('存在超长上下文请求，价格待确认。');
  if (money.currencies.some(c => c !== 'USD')) messages.push('Billing currency differs from official USD; actual amounts are listed per currency.');
  return {
    refreshed_at: snapshot.state.last_refresh || now(),
    data_as_of: totalSummary._latestTs,
    totals,
    comparison,
    forecast,
    anomalies,
    insights,
    providers,
    models,
    daily,
    top_sessions: topSessions,
    warnings: unique(messages)
  };
}

function evidenceView(snapshot, filter, engine, model, provider, index = null) {
  const selected = {};
  if (provider != null) selected.provider = providerKey(provider);
  if (model != null) {
    if (typeof model !== 'string') throw new TypeError('Invalid evidence model');
    selected.model = model;
  }
  const effectiveModel = selected.model ?? filter.model ?? null;
  const effectiveModelNorm = effectiveModel ? engine.resolve(effectiveModel).normalized : null;
  const filterModelNorm = filter.model ? engine.resolve(filter.model).normalized : null;
  const selectedModelNorm = selected.model ? engine.resolve(selected.model).normalized : null;
  if (filterModelNorm && selectedModelNorm && filterModelNorm !== selectedModelNorm) return [];

  // O(1) jump into pre-sorted per-model bucket when a model is specified.
  let candidates;
  let alreadySorted = false;
  if (index && effectiveModelNorm) {
    candidates = index.eventsByModel.get(effectiveModelNorm) || [];
    alreadySorted = true;
  } else {
    candidates = snapshot.events;
  }
  const filtered = [];
  for (let i = 0; i < candidates.length; i++) {
    const event = candidates[i];
    if (filter.provider && event.provider !== filter.provider) continue;
    if (selected.provider && event.provider !== selected.provider) continue;
    const date = eventTiming(event).date;
    if (filter.from && date < filter.from) continue;
    if (filter.to && date > filter.to) continue;
    if (!alreadySorted && effectiveModelNorm && engine.resolve(event.model_raw).normalized !== effectiveModelNorm) continue;
    filtered.push(event);
  }
  if (!alreadySorted) {
    filtered.sort((a, b) => {
      const left = eventTiming(a).ms;
      const right = eventTiming(b).ms;
      return compare(Number.isFinite(right) ? right : -Infinity, Number.isFinite(left) ? left : -Infinity)
        || compare(a.event_id, b.event_id);
    });
  }
  return filtered.map(event => {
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

function reconciliationView(snapshot, filter, engine, ledgerWarnings = [], priceCache = null, index = null) {
  const idx = index || buildLedgerIndex(snapshot, engine, priceCache);
  const filterModelNormalized = filter.model ? engine.resolve(filter.model).normalized : null;
  const matchedCells = idx.sliceCells(filter, filterModelNormalized);
  const imported = snapshot.relay.filter(r => matches(r, filter, engine, true, filterModelNormalized));
  const records = effectiveRelay(imported, engine);
  const unscoped = new Set(records.filter(r => !r.provider).map(r => keyOf(r.date, engine.resolve(r.model_raw).normalized)));

  const localGroups = new Map();
  let totalLocalCostScaled = 0n;
  let localEventCount = 0;
  const localTotals = { input_tokens: 0, output_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
  const localHashSet = new Set();
  for (let i = 0; i < matchedCells.length; i++) {
    const c = matchedCells[i];
    totalLocalCostScaled += c.officialCostScaled;
    localEventCount += c.eventCount;
    localTotals.input_tokens += c.input;
    localTotals.output_tokens += c.output;
    localTotals.cache_write_tokens += c.cacheWrite;
    localTotals.cache_read_tokens += c.cacheRead;
    localTotals.total_tokens += c.total;
    for (const h of c.sourceFileHashes) localHashSet.add(h);
    const gKey = keyOf(c.date, c.model, unscoped.has(keyOf(c.date, c.model)) ? '' : c.provider);
    let list = localGroups.get(gKey);
    if (!list) { list = []; localGroups.set(gKey, list); }
    list.push(c);
  }
  const relayGroups = groupBy(records, r => keyOf(r.date, engine.resolve(r.model_raw).normalized, r.provider));
  const rows = unique([...localGroups.keys(), ...relayGroups.keys()]).map(key => {
    const [date, model, provider] = JSON.parse(key);
    const localCells = localGroups.get(key) || [];
    const relayRecords = relayGroups.get(key) || [];
    const local = { input_tokens: 0, output_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
    let localEvents = 0;
    let localCostScaled = 0n;
    for (let i = 0; i < localCells.length; i++) {
      const c = localCells[i];
      local.input_tokens += c.input;
      local.output_tokens += c.output;
      local.cache_write_tokens += c.cacheWrite;
      local.cache_read_tokens += c.cacheRead;
      local.total_tokens += c.total;
      localEvents += c.eventCount;
      localCostScaled += c.officialCostScaled;
    }
    const relay = tokenTotals(relayRecords);
    const token_delta = subtractTokens(relay, local);
    const local_requests = idx.countDistinctRequests(localCells);
    const relay_requests = relayRecords.reduce((sum, r) => sum + r.requests, 0);
    const local_official_cost = formatAmount(localCostScaled);
    const money = currencyTotals(relayRecords);
    return { date, model, provider: provider || 'all', currency: money.currency,
      local_events: localEvents, relay_records: relayRecords.length,
      local_requests, relay_requests, request_delta: relay_requests - local_requests,
      local, relay, token_delta, local_official_cost, relay_actual_cost: money.amount,
      actual_cost_by_currency: money.byCurrency,
      cost_delta: money.currency === 'USD' ? formatAmount(parseAmount(money.amount) - localCostScaled) : null,
      status: TOTAL_FIELDS.every(field => token_delta[field] === 0) && local_requests === relay_requests
        && money.currency === 'USD' ? 'PASS' : 'ATTENTION' };
  }).sort((a, b) => compare(a.date, b.date) || compare(a.model, b.model) || compare(a.provider, b.provider));
  const warnings = [...ledgerWarnings];
  if (records.length < imported.length) warnings.push(`${imported.length - records.length} scoped rows superseded by unscoped date/model aggregates; excluded from comparison.`);
  const money = currencyTotals(records);
  const allCurrencies = unique(imported.map(r => r.currency));
  if (allCurrencies.length > 1) warnings.push('Multiple billing currencies; amounts are not exchange-rate converted.');
  if (allCurrencies.some(c => c !== 'USD')) warnings.push('Billing currency mismatch with official USD prices; cost delta unavailable.');
  const relay_totals = tokenTotals(records);
  const local_official_cost = formatAmount(totalLocalCostScaled);
  // Even excluded scoped rows must not cause a mixed report to claim one currency.
  const costCurrency = allCurrencies.length > 1 ? 'MIXED' : money.currency;
  return { generated_at: now(), filter, official_catalog_version: engine.catalog_version,
    official_catalog_captured_at: engine.captured_at, price_profiles: [],
    status: !imported.length ? 'EMPTY' : warnings.length || rows.some(row => row.status !== 'PASS') ? 'ATTENTION' : 'PASS',
    imported_records: imported.length, compared_records: records.length,
    source_batches: new Set(imported.map(r => r.source_hash)).size,
    source_names: unique(imported.map(r => r.source_name)), source_hashes: unique(imported.map(r => r.source_hash)),
    local_event_count: localEventCount, local_request_count: idx.countDistinctRequests(matchedCells),
    relay_request_count: records.reduce((sum, r) => sum + r.requests, 0),
    local_source_file_hashes: [...localHashSet].sort(compare), relay_currencies: allCurrencies,
    cost_currency: costCurrency, warnings: unique(warnings), local_totals: localTotals, relay_totals,
    token_delta: subtractTokens(relay_totals, localTotals), local_official_cost,
    relay_actual_cost: costCurrency === 'MIXED' ? null : money.amount,
    actual_cost_by_currency: money.byCurrency,
    cost_delta: costCurrency === 'USD' ? formatAmount(parseAmount(money.amount) - totalLocalCostScaled) : null, rows };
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
  const resolvedDataDir = path.resolve(dataDir);
  const engine = createPricingEngine();
  const auditCache = new Map();
  const priceCache = new WeakMap();
  let queue = Promise.resolve();
  let lastWarnings = [];
  let ledgerWarnings = [];
  let cachedSnapshot = null;
  let cachedIndex = null;
  let cachedDiskSig = null;

  async function diskSignature() {
    try {
      await fs.stat(path.join(resolvedDataDir, '.transaction.json'));
      return null;
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
    }
    const parts = await Promise.all(STORE_FILES.map(async name => {
      try {
        const stat = await fs.stat(path.join(resolvedDataDir, name), { bigint: true });
        return `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
      } catch (error) {
        if (error.code === 'ENOENT') return 'ENOENT';
        return null;
      }
    }));
    if (parts.some(part => part === null)) return null;
    return parts.join('|');
  }
  function indexFor(snapshot) {
    if (snapshot === cachedSnapshot && cachedIndex) return cachedIndex;
    const built = buildLedgerIndex(snapshot, engine, priceCache);
    if (snapshot === cachedSnapshot) cachedIndex = built;
    return built;
  }
  async function load() {
    const sig = await diskSignature();
    if (cachedSnapshot && sig !== null && sig === cachedDiskSig) {
      return cachedSnapshot;
    }
    const snapshot = await store.load();
    ledgerWarnings = unique([...ledgerWarnings, ...(snapshot.warnings || [])]);
    // store.load() already deduplicates by event_id; only ensure canonical order.
    snapshot.events.sort((a, b) => compare(a.event_id, b.event_id));
    cachedSnapshot = snapshot;
    cachedIndex = buildLedgerIndex(snapshot, engine, priceCache);
    cachedDiskSig = await diskSignature();
    return snapshot;
  }
  async function commitSnapshot(snapshot, rebuildIndex = true) {
    await store.save(snapshot);
    cachedSnapshot = snapshot;
    if (rebuildIndex) cachedIndex = buildLedgerIndex(snapshot, engine, priceCache);
    cachedDiskSig = await diskSignature();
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
    const report = { files_scanned: 0, files_reused: 0, events_added: 0, ignored_lines: 0, pending_bytes: 0,
      unstable_files: 0, warnings: [...discovered.warnings] };
    const selected = event => !provider || event.provider === provider;
    const plans = await mapConcurrent(discovered.files, STAT_CONCURRENCY, async file => {
      const hash = scanner.sourceFileHash(file.path);
      // The Hermes database is always re-read; its size/mtime cannot prove the
      // usage table is unchanged under WAL.
      if (file.kind === 'hermes') return { ...file, hash };
      try { return { ...file, hash, fingerprint: await fingerprint(file.path) }; }
      catch { throw sourceError(file.provider, hash); }
    });
    const baseCursors = rebuilding
      ? Object.fromEntries(Object.entries(snapshot.cursors.files).filter(([, entry]) => !selected(entry)))
      : { ...snapshot.cursors.files };
    const baseEvents = rebuilding
      ? snapshot.events.filter(e => !selected(e))
      : snapshot.events;
    // A rewritten Claude winner may hide a snapshot in another unchanged file.
    // Rebuild that provider's source set so removing a winner cannot lose evidence.
    const existingClaudeHashes = new Set();
    for (const event of baseEvents) {
      if (event.provider === 'claude_code') existingClaudeHashes.add(event.source_file_hash);
    }
    const resetClaude = plans.some(plan => plan.provider === 'claude_code' && (() => {
      const old = baseCursors[plan.hash];
      return (!old && existingClaudeHashes.has(plan.hash))
        || (old && !sameFingerprint(old.fingerprint, plan.fingerprint) && plan.fingerprint.size <= old.fingerprint.size);
    })());
    const stagedCursors = { ...baseCursors };
    let stagedEvents = baseEvents;
    let dirty = rebuilding || resetClaude;
    if (resetClaude) {
      stagedEvents = stagedEvents.filter(e => e.provider !== 'claude_code');
      for (const [hash, entry] of Object.entries(stagedCursors)) {
        if (entry.provider === 'claude_code') delete stagedCursors[hash];
      }
    }
    // Verify stable unchanged files concurrently (2nd stat confirms stability) so
    // thousands of untouched session logs do not stall the scan loop sequentially.
    const unchangedPlans = [];
    const activePlans = [];
    for (const plan of plans) {
      if (plan.kind === 'hermes') { activePlans.push(plan); continue; }
      const old = stagedCursors[plan.hash];
      if (old && sameFingerprint(old.fingerprint, plan.fingerprint)) unchangedPlans.push(plan);
      else activePlans.push(plan);
    }
    if (unchangedPlans.length) {
      const rechecked = await mapConcurrent(unchangedPlans, STAT_CONCURRENCY, async plan => {
        try {
          const after = await fingerprint(plan.path);
          return { plan, stable: sameFingerprint(plan.fingerprint, after) };
        } catch {
          throw sourceError(plan.provider, plan.hash);
        }
      });
      for (const { plan, stable } of rechecked) {
        if (stable) {
          const old = stagedCursors[plan.hash];
          report.files_reused++;
          report.pending_bytes += old.pending_bytes;
          report.ignored_lines += old.ignored_lines;
        } else {
          activePlans.push(plan);
        }
      }
    }
    const eventsToDropHashes = new Set();
    const appendedEvents = [];
    for (const plan of activePlans) {
      if (plan.kind === 'hermes') {
        // Aggregated usage rows are re-read in full every scan; a locked or busy
        // database degrades to a warning instead of blocking the ledger.
        try {
          const parsed = hermes.readUsage(plan.path, plan.hash);
          const previousHermes = stagedEvents.filter(e => e.source_file_hash === plan.hash);
          report.files_scanned++;
          if (parsed.skipped) report.warnings.push(`Hermes usage rows skipped: ${parsed.skipped}`);
          if (!sameEventList(previousHermes, parsed.events)) {
            eventsToDropHashes.add(plan.hash);
            appendedEvents.push(...parsed.events);
            dirty = true;
          }
        } catch (error) {
          report.warnings.push(`Hermes usage database unavailable: ${error?.message || String(error)}`);
        }
        continue;
      }
      try {
        const before = await fingerprint(plan.path);
        const old = stagedCursors[plan.hash];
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
          if (stagedCursors[plan.hash]) {
            delete stagedCursors[plan.hash];
            dirty = true;
          }
          auditCache.delete(plan.hash);
          continue;
        }
        const parsed = scanner.scanJsonl(plan.provider, bytes, plan.hash, incremental ? old.cursor : {}, plan.meta);
        if (!incremental) eventsToDropHashes.add(plan.hash);
        appendedEvents.push(...parsed.events);
        stagedCursors[plan.hash] = { provider: plan.provider, fingerprint: after, cursor: parsed.cursor,
          pending_bytes: parsed.pending_bytes, ignored_lines: parsed.ignored_lines + (incremental ? old.ignored_lines : 0) };
        report.pending_bytes += parsed.pending_bytes;
        report.ignored_lines += stagedCursors[plan.hash].ignored_lines;
        dirty = true;
      } catch { throw sourceError(plan.provider, plan.hash); }
      finally { await yieldToLoop(); }
    }
    if (report.ignored_lines) report.warnings.push(`Ignored source lines: ${report.ignored_lines}`);
    if (report.pending_bytes) report.warnings.push(`Pending source bytes: ${report.pending_bytes}`);
    const stateInitNeeded = !snapshot.state?.last_refresh;
    if (!dirty && !stateInitNeeded) {
      const nextState = { version: 1, last_refresh: now(), last_scan: report };
      const unchangedSnapshot = { ...snapshot, state: nextState };
      cachedSnapshot = unchangedSnapshot;
      lastWarnings = report.warnings;
      return { snapshot: unchangedSnapshot, report };
    }
    const previousIds = new Set(snapshot.events.map(e => e.event_id));
    if (eventsToDropHashes.size) {
      stagedEvents = stagedEvents.filter(e => !eventsToDropHashes.has(e.source_file_hash));
    }
    if (appendedEvents.length) {
      stagedEvents = stagedEvents === snapshot.events
        ? [...stagedEvents, ...appendedEvents]
        : stagedEvents.concat(appendedEvents);
    }
    const nextSnapshot = {
      events: deduplicate(stagedEvents),
      cursors: { files: stagedCursors },
      relay: snapshot.relay,
      state: { version: 1, last_refresh: now(), last_scan: report },
      warnings: snapshot.warnings
    };
    report.events_added = nextSnapshot.events.filter(e => !previousIds.has(e.event_id)).length;
    await commitSnapshot(nextSnapshot);
    lastWarnings = report.warnings;
    return { snapshot: nextSnapshot, report };
  }

  async function audit(snapshot, filter, full) {
    const discovered = await discover(filter.provider);
    const reports = [];
    let files_reused = 0, files_rebuilt = 0, unstable_files = 0;
    const warnings = [...ledgerWarnings, ...discovered.warnings];
    const stats = await mapConcurrent(discovered.files, STAT_CONCURRENCY, async file => {
      const hash = scanner.sourceFileHash(file.path);
      if (file.kind === 'hermes') return { file, hash };
      try { return { file, hash, before: await fingerprint(file.path) }; }
      catch { throw sourceError(file.provider, hash); }
    });
    const reusable = [];
    const toRebuild = [];
    for (const item of stats) {
      if (item.file.kind === 'hermes') { toRebuild.push(item); continue; }
      const cached = auditCache.get(item.hash);
      if (!full && cached && sameFingerprint(cached.fingerprint, item.before)) reusable.push({ ...item, cached });
      else toRebuild.push(item);
    }
    if (reusable.length) {
      const checked = await mapConcurrent(reusable, STAT_CONCURRENCY, async item => {
        try {
          const after = await fingerprint(item.file.path);
          return { ...item, stable: sameFingerprint(item.before, after), after };
        } catch { throw sourceError(item.file.provider, item.hash); }
      });
      for (const item of checked) {
        if (item.stable) {
          files_reused++;
          auditCache.set(item.hash, { fingerprint: item.after, report: item.cached.report });
          reports.push(item.cached.report);
        } else {
          unstable_files++;
          warnings.push(`${item.file.provider} source ${item.hash}: unstable audit source`);
          auditCache.delete(item.hash);
          reports.push(item.cached.report);
        }
      }
    }
    for (const { file, hash } of toRebuild) {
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
        const bytes = await fs.readFile(file.path);
        let report = scanner.auditJsonl(file.provider, bytes, hash, file.meta);
        files_rebuilt++;
        if (bytes.length !== before.size) report = { ...report, unstable: true };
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
      return { scan: result.report, dashboard: dashboardView(result.snapshot, filter, engine, warningsFor(result.snapshot), priceCache, indexFor(result.snapshot)) };
    },
    async get_dashboard({ filter = {} } = {}) {
      const snapshot = await load();
      return { dashboard: dashboardView(snapshot, normalizeFilter(filter), engine, warningsFor(snapshot), priceCache, indexFor(snapshot)) };
    },
    async get_evidence({ filter = {}, model, provider } = {}) {
      const snapshot = await load();
      return { evidence: evidenceView(snapshot, normalizeFilter(filter), engine, model, provider, indexFor(snapshot)) };
    },
    async export_dashboard({ filter = {}, format = 'json' } = {}) {
      const snapshot = await load();
      return exportView(dashboardView(snapshot, normalizeFilter(filter), engine, warningsFor(snapshot), priceCache, indexFor(snapshot)), format, 'dashboard');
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
      const nextSnapshot = {
        ...snapshot,
        relay: snapshot.relay.filter(record => record.source_hash !== parsed.source_hash).concat(parsed.records)
      };
      // Relay import does not change local events; keep the OLAP event index warm!
      await commitSnapshot(nextSnapshot, false);
      return { import: { source_hash: parsed.source_hash, source_name, records_imported: parsed.records.length, warnings: parsed.warnings } };
    },
    async get_reconciliation({ filter = {} } = {}) {
      const snapshot = await load();
      return { reconciliation: reconciliationView(snapshot, normalizeFilter(filter), engine, ledgerWarnings, priceCache, indexFor(snapshot)) };
    },
    async export_reconciliation({ filter = {}, format = 'json' } = {}) {
      const snapshot = await load();
      return exportView(reconciliationView(snapshot, normalizeFilter(filter), engine, ledgerWarnings, priceCache, indexFor(snapshot)), format, 'reconciliation');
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
