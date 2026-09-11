'use strict';

const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;
const DEFAULT_MAX_EVENT_BYTES = 16 * 1024;
const DEFAULT_RETENTION_DAYS = 14;
const DEFAULT_MAX_LOG_BYTES = 200 * 1024 * 1024;
const DEFAULT_DEDUPE_WINDOW_MS = 60 * 1000;

const LEVELS = new Set(['debug', 'info', 'warn', 'error', 'fatal']);
const SOURCES = new Set(['main', 'renderer', 'webview', 'terminal', 'sidecar', 'network', 'system', 'unknown']);
const CATEGORIES = new Set([
  'lifecycle',
  'navigation',
  'ui',
  'task',
  'ai',
  'filesystem',
  'terminal',
  'webview',
  'network',
  'security',
  'system',
  'unknown'
]);

const FIELD_LIMITS = Object.freeze({
  name: 96,
  message: 512,
  identifier: 96,
  detailKey: 64,
  detailString: 160
});

const SAFE_STRING_KEYS = new Set([
  'action',
  'activeview',
  'activetabid',
  'bottomsplittabid',
  'capturedat',
  'category',
  'code',
  'correlationid',
  'durationms',
  'elementid',
  'errorcode',
  'eventname',
  'exitcode',
  'id',
  'kind',
  'level',
  'method',
  'mode',
  'name',
  'operation',
  'path',
  'panel',
  'reason',
  'rightsplittabid',
  'route',
  'source',
  'splitmode',
  'state',
  'status',
  'tabid',
  'tabtype',
  'taskid',
  'type',
  'url',
  'version',
  'view',
  'viewid'
]);

const UNSAFE_DETAIL_KEYS = new Set([
  'apiKey',
  'apikey',
  'authorization',
  'auth',
  'body',
  'clipboard',
  'command',
  'commandline',
  'content',
  'cookie',
  'dom',
  'html',
  'input',
  'inputvalue',
  'jwt',
  'output',
  'password',
  'payload',
  'request',
  'requestbody',
  'requestdata',
  'requestpayload',
  'response',
  'responsebody',
  'responsedata',
  'responsepayload',
  'secret',
  'stderr',
  'stdin',
  'stdout',
  'terminal',
  'terminaloutput',
  'token',
  'value'
]);

const REDACTED = '[REDACTED]';
const OMITTED = '[OMITTED]';

function boundedString(value, maxLength, fallback = '') {
  if (typeof value !== 'string') {
    return fallback;
  }
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, maxLength);
}

function normalizeEnum(value, allowed, fallback) {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return allowed.has(candidate) ? candidate : fallback;
}

function redactWindowsUserDirectory(value) {
  return value
    .replace(/([A-Za-z]:[\\/]+Users[\\/])[^\\/\s]+/gi, '$1[USER]')
    .replace(/(%USERPROFILE%[\\/])[^\\/\s]+/gi, '$1[USER]');
}

function sanitizeUrl(value) {
  const candidate = boundedString(value, FIELD_LIMITS.detailString);
  try {
    const parsed = new URL(candidate);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return redactWindowsUserDirectory(parsed.toString().replace(/\/$/, ''));
  } catch {
    return redactWindowsUserDirectory(candidate.replace(/[?#][^\s]*/, ''));
  }
}

function redactSecrets(value) {
  let text = boundedString(value, FIELD_LIMITS.detailString);
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`);
  text = text.replace(/\b(?:eyJ[A-Za-z0-9_-]+\.){2}[A-Za-z0-9._-]+\b/g, REDACTED);
  text = text.replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password)\s*[:=]\s*[^\s,;]+/gi, (match) => {
    const separator = match.match(/[:=]/)?.[0] || ':';
    return `${match.split(separator)[0]}${separator}${REDACTED}`;
  });
  text = text.replace(/\b(?:Cookie|Set-Cookie)\s*:\s*[^\s;]+/gi, (match) => `${match.split(':')[0]}: ${REDACTED}`);
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => sanitizeUrl(match));
  return redactWindowsUserDirectory(text);
}

function sanitizeMessage(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (/\r|\n/.test(trimmed) || /^\s*[\[{]/.test(trimmed) || /^(?:body|payload|input|stdout|stderr|terminal)\s*[:=]/i.test(trimmed)) {
    return OMITTED;
  }
  if (/(?:^|[?&\s])(?:password|token|secret|api[_-]?key|authorization)\s*[:=]/i.test(trimmed)) {
    return OMITTED;
  }
  return redactSecrets(trimmed).slice(0, FIELD_LIMITS.message);
}

function normalizeDetailKey(key) {
  return boundedString(String(key), FIELD_LIMITS.detailKey).replace(/[^A-Za-z0-9_.:-]/g, '_');
}

function isUnsafeDetailKey(key) {
  const compact = key.toLowerCase().replace(/[_\-.]/g, '');
  return UNSAFE_DETAIL_KEYS.has(key.toLowerCase()) || UNSAFE_DETAIL_KEYS.has(compact);
}

function safeScalar(value, key) {
  if (value === null || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const compactKey = key.toLowerCase().replace(/[_\-.]/g, '');
  if (!SAFE_STRING_KEYS.has(compactKey)) {
    return OMITTED;
  }
  if (compactKey === 'url' || compactKey === 'path' || compactKey === 'route') {
    return sanitizeUrl(value);
  }
  return redactSecrets(value).slice(0, FIELD_LIMITS.detailString);
}

function sanitizeDetails(value, options = {}, depth = 0) {
  const maxDepth = Number.isInteger(options.maxDepth) ? Math.max(0, options.maxDepth) : 4;
  const maxKeys = Number.isInteger(options.maxKeys) ? Math.max(1, options.maxKeys) : 24;
  if (depth > maxDepth) {
    return OMITTED;
  }
  if (value === null || typeof value !== 'object') {
    return safeScalar(value, options.key || '');
  }
  if (Array.isArray(value)) {
    const compactKey = String(options.key || '').toLowerCase().replace(/[_\-.]/g, '');
    if (['keys', 'objectkeys', 'fieldnames'].includes(compactKey)) {
      return {
        count: value.length,
        names: value.slice(0, 24)
          .filter((item) => typeof item === 'string')
          .map((item) => normalizeDetailKey(item))
          .filter(Boolean)
      };
    }
    return { count: value.length, itemTypes: [...new Set(value.slice(0, 16).map((item) => item === null ? 'null' : typeof item))].sort() };
  }
  const result = {};
  const keys = Object.keys(value).slice(0, maxKeys);
  for (const originalKey of keys) {
    const key = normalizeDetailKey(originalKey);
    if (!key) {
      continue;
    }
    if (isUnsafeDetailKey(key)) {
      result[key] = REDACTED;
      continue;
    }
    const child = value[originalKey];
    if (child && typeof child === 'object') {
      result[key] = sanitizeDetails(child, { ...options, key }, depth + 1);
      continue;
    }
    const scalar = safeScalar(child, key);
    if (scalar !== undefined) {
      result[key] = scalar;
    }
  }
  if (Object.keys(value).length > maxKeys) {
    result._omittedKeys = Object.keys(value).length - maxKeys;
  }
  return result;
}

function normalizeTimestamp(value, fallbackNow) {
  const candidate = value instanceof Date ? value : new Date(value);
  if (!Number.isNaN(candidate.getTime())) {
    return candidate.toISOString();
  }
  const fallback = fallbackNow === undefined ? new Date() : (fallbackNow instanceof Date ? fallbackNow : new Date(fallbackNow));
  return Number.isNaN(fallback.getTime()) ? new Date(0).toISOString() : fallback.toISOString();
}

function stableInputHash(input) {
  let serialized;
  try {
    serialized = JSON.stringify(input, Object.keys(input || {}).sort());
  } catch {
    serialized = String(input);
  }
  return crypto.createHash('sha256').update(serialized).digest('hex').slice(0, 12);
}

function normalizeIdentifier(value, fallback = '') {
  return boundedString(value, FIELD_LIMITS.identifier).replace(/[\r\n]/g, '').trim() || fallback;
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8');
}

function compactEventForSize(event, maxBytes) {
  let candidate = { ...event };
  if (byteLength(JSON.stringify(candidate)) <= maxBytes) {
    return candidate;
  }
  candidate.details = { _truncated: true, _omittedKeys: Object.keys(event.details || {}).slice(0, 24) };
  if (byteLength(JSON.stringify(candidate)) <= maxBytes) {
    return candidate;
  }
  candidate.message = boundedString(candidate.message, 96);
  candidate.details = { _truncated: true };
  if (byteLength(JSON.stringify(candidate)) <= maxBytes) {
    return candidate;
  }
  const essential = {
    schemaVersion: SCHEMA_VERSION,
    eventId: candidate.eventId,
    timestamp: candidate.timestamp,
    sequence: candidate.sequence,
    level: candidate.level,
    source: candidate.source,
    category: candidate.category,
    name: candidate.name,
    message: boundedString(candidate.message, 32),
    details: { _truncated: true }
  };
  return essential;
}

function normalizeEvent(input = {}, options = {}) {
  const source = normalizeEnum(input.source, SOURCES, 'unknown');
  const category = normalizeEnum(input.category, CATEGORIES, 'unknown');
  const timestamp = normalizeTimestamp(input.timestamp, options.now);
  const sequence = Number.isInteger(input.sequence) && input.sequence >= 0 ? input.sequence : undefined;
  const eventId = normalizeIdentifier(input.eventId, `evt-${timestamp.replace(/[^0-9]/g, '').slice(0, 17)}-${stableInputHash({ ...input, timestamp })}`);
  const context = input.context || input.runtime || {};
  const event = {
    schemaVersion: SCHEMA_VERSION,
    eventId,
    timestamp,
    ...(sequence === undefined ? {} : { sequence }),
    level: normalizeEnum(input.level, LEVELS, 'info'),
    source,
    category,
    name: normalizeIdentifier(input.name, 'event').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, FIELD_LIMITS.name),
    message: sanitizeMessage(input.message),
    ...(input.correlationId ? { correlationId: normalizeIdentifier(input.correlationId) } : {}),
    ...(Object.keys(context).length ? { context: sanitizeDetails(context) } : {}),
    details: sanitizeDetails(input.details || {})
  };
  return compactEventForSize(event, Number.isInteger(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_EVENT_BYTES);
}

function serializeEvent(event, maxBytes = DEFAULT_MAX_EVENT_BYTES) {
  const contentLimit = Math.max(1, maxBytes - 1);
  const normalized = compactEventForSize(normalizeEvent(event, { maxBytes: contentLimit }), contentLimit);
  return `${JSON.stringify(normalized)}\n`;
}

function parseTime(value) {
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? undefined : time;
}

function eventMatchesQuery(event, query) {
  if (!query) {
    return true;
  }
  const haystack = [event.name, event.message, event.source, event.category, event.correlationId]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(String(query).toLowerCase());
}

function filterEvents(events, filters = {}) {
  const from = parseTime(filters.from);
  const to = parseTime(filters.to);
  const levels = filters.levels ? new Set(filters.levels) : filters.level ? new Set([filters.level]) : null;
  const sources = filters.sources ? new Set(filters.sources) : filters.source ? new Set([filters.source]) : null;
  const categories = filters.categories ? new Set(filters.categories) : filters.category ? new Set([filters.category]) : null;
  return (Array.isArray(events) ? events : []).filter((event) => {
    const timestamp = parseTime(event.timestamp);
    return (!from || (timestamp !== undefined && timestamp >= from)) &&
      (!to || (timestamp !== undefined && timestamp <= to)) &&
      (!levels || levels.has(event.level)) &&
      (!sources || sources.has(event.source)) &&
      (!categories || categories.has(event.category)) &&
      (!filters.name || event.name === filters.name) &&
      (!filters.correlationId || event.correlationId === filters.correlationId) &&
      eventMatchesQuery(event, filters.query);
  });
}

function matchesDiagnosticFilters(event, filters = {}) {
  return filterEvents([event], filters).length === 1;
}

function createSevereEventSignature(event) {
  if (!event || !['error', 'fatal'].includes(event.level)) {
    return null;
  }
  const normalized = [event.level, event.source, event.category, event.name, sanitizeMessage(event.message).toLowerCase()]
    .map((part) => boundedString(String(part || ''), 180))
    .join('|');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function dedupeSevereEvents(events, windowMs = DEFAULT_DEDUPE_WINDOW_MS) {
  const lastSeen = new Map();
  const result = [];
  for (const event of Array.isArray(events) ? events : []) {
    const signature = createSevereEventSignature(event);
    if (!signature) {
      result.push(event);
      continue;
    }
    const timestamp = parseTime(event.timestamp);
    const previous = lastSeen.get(signature);
    if (timestamp !== undefined && previous !== undefined && timestamp - previous < windowMs && timestamp >= previous) {
      continue;
    }
    lastSeen.set(signature, timestamp === undefined ? (previous || 0) : timestamp);
    result.push(event);
  }
  return result;
}

function shouldAlertForEvent(event, history = [], windowMs = DEFAULT_DEDUPE_WINDOW_MS) {
  const signature = createSevereEventSignature(event);
  if (!signature) {
    return false;
  }
  const eventTime = parseTime(event.timestamp);
  return !(Array.isArray(history) ? history : []).some((previous) => {
    if (createSevereEventSignature(previous) !== signature) {
      return false;
    }
    const previousTime = parseTime(previous.timestamp);
    return eventTime !== undefined && previousTime !== undefined &&
      eventTime >= previousTime && eventTime - previousTime < windowMs;
  });
}

function sanitizeDiagnosticText(value, options = {}) {
  const kind = typeof options.kind === 'string' ? options.kind.toLowerCase() : '';
  if (['input', 'terminal', 'request', 'response'].includes(kind)) {
    return OMITTED;
  }
  if (options && options.summary === true) {
    return sanitizeMessage(value);
  }
  const maxLength = Number.isInteger(options.maxLength) ? Math.max(0, options.maxLength) : FIELD_LIMITS.message;
  return redactSecrets(boundedString(value, maxLength));
}

function toDay(value) {
  const timestamp = parseTime(value);
  return timestamp === undefined ? null : new Date(timestamp).toISOString().slice(0, 10);
}

function decideLogRetention(files, options = {}) {
  const now = parseTime(options.now) ?? Date.now();
  const retentionDays = Number.isInteger(options.retentionDays) ? Math.max(0, options.retentionDays) : DEFAULT_RETENTION_DAYS;
  const maxBytes = Number.isFinite(options.maxBytes) ? Math.max(0, options.maxBytes) : DEFAULT_MAX_LOG_BYTES;
  const cutoff = toDay(now - retentionDays * 24 * 60 * 60 * 1000);
  const candidates = (Array.isArray(files) ? files : [])
    .filter((file) => file && typeof file === 'object')
    .map((file) => ({
      path: boundedString(file.path, 512),
      day: toDay(file.day || file.date || file.path),
      bytes: Number.isFinite(file.bytes) ? Math.max(0, file.bytes) : 0
    }))
    .filter((file) => file.path && file.day)
    .sort((a, b) => b.day.localeCompare(a.day) || a.path.localeCompare(b.path));

  const remove = [];
  const keep = [];
  for (const file of candidates) {
    if (file.day < cutoff) {
      remove.push({ ...file, reason: 'older-than-retention-window' });
    } else {
      keep.push(file);
    }
  }
  let totalBytes = keep.reduce((sum, file) => sum + file.bytes, 0);
  for (let index = keep.length - 1; totalBytes > maxBytes && index >= 0; index -= 1) {
    const [file] = keep.splice(index, 1);
    totalBytes -= file.bytes;
    remove.push({ ...file, reason: 'over-size-limit' });
  }
  return {
    retentionDays,
    maxBytes,
    cutoffDay: cutoff,
    keep,
    remove,
    totalBytes,
    removedBytes: remove.reduce((sum, file) => sum + file.bytes, 0)
  };
}

module.exports = {
  CATEGORIES,
  DEFAULT_DEDUPE_WINDOW_MS,
  DEFAULT_MAX_EVENT_BYTES,
  DEFAULT_MAX_LOG_BYTES,
  DEFAULT_RETENTION_DAYS,
  FIELD_LIMITS,
  LEVELS,
  SCHEMA_VERSION,
  SOURCES,
  compactEventForSize,
  createSevereEventSignature,
  decideLogRetention,
  dedupeSevereEvents,
  filterEvents,
  matchesDiagnosticFilters,
  redactSecrets,
  redactWindowsUserDirectory,
  sanitizeDetails,
  sanitizeDiagnosticDetails: sanitizeDetails,
  sanitizeDiagnosticText,
  sanitizeMessage,
  sanitizeUrl,
  serializeEvent,
  normalizeEvent,
  normalizeDiagnosticEvent: normalizeEvent,
  shouldAlertForEvent
};
