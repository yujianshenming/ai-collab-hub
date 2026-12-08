"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { TextDecoder } = require("node:util");

const LABELS = { codex: "Codex", claude_code: "Claude Code", grok: "Grok", hermes: "Hermes" };
const COUNTERS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"];
const LOG_LAYOUT = {
  codex: { parent: ".codex", folder: "sessions" },
  claude_code: { parent: ".claude", folder: "projects" },
  grok: { parent: ".grok", folder: "sessions", only: "updates.jsonl" }
};
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class JsonNumber {
  constructor(value, source) {
    if (!Number.isFinite(value)) throw new Error("Invalid JSON number");
    this.value = value;
    this.integer = false;
    if (!/[.eE]/.test(source) && source !== "-0") {
      const exact = BigInt(source);
      this.integer = exact >= -9223372036854775808n && exact <= 18446744073709551615n;
      if (this.integer) { this.canonical = exact.toString(); return; }
    }
    if (value === 0) {
      this.canonical = Object.is(value, -0) ? "-0.0" : "0.0";
    } else {
      const exponent = Number(value.toExponential().split("e")[1]);
      this.canonical = exponent >= -5 && exponent <= 15
        ? value.toString() + (Number.isInteger(value) ? ".0" : "") : value.toExponential();
    }
  }
}

const DISCOVER_CONCURRENCY = 32;
function parseJsonText(text) {
  return JSON.parse(text, (key, value, context) => {
    if (!key.isWellFormed() || (typeof value === "string" && !value.isWellFormed())) {
      throw new Error("Invalid JSON Unicode");
    }
    // Preserve serde's integer/float distinction and exact u64 digits for hashing.
    return typeof value === "number" ? new JsonNumber(value, context.source) : value;
  });
}

function isBlankLine(line) {
  for (let i = 0; i < line.length; i++) {
    const b = line[i];
    if (b !== 32 && b !== 9 && b !== 10 && b !== 12 && b !== 13) return false;
  }
  return true;
}

function isRelevantLine(provider, text) {
  if (provider === "codex") {
    return text.includes("token_count") || text.includes("session_meta") || text.includes("turn_context");
  }
  if (provider === "claude_code") return text.includes("usage");
  return text.includes("turn_completed");
}

function normalizeProvider(provider) {
  if (provider === "claude") return "claude_code";
  if (provider === "codex" || provider === "claude_code" || provider === "grok" || provider === "hermes") {
    return provider;
  }
  throw new TypeError("Unsupported TokenBox provider");
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function at(value, ...parts) {
  for (const part of parts) {
    if (!isObject(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function string(value) {
  return typeof value === "string" ? value : null;
}

function isCounter(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function counter(value, optional = false) {
  if (value === undefined && optional) return 0;
  if (value instanceof JsonNumber) return value.integer && isCounter(value.value) ? value.value : null;
  return isCounter(value) ? value : null;
}

function safeSum(...values) {
  let total = 0;
  for (const value of values) {
    if (value > Number.MAX_SAFE_INTEGER - total) return null;
    total += value;
  }
  return total;
}

function defaultCursor() {
  return { offset: 0, last_cumulative: null, session_id: null, model: null, request_id: null };
}

function copyCursor(previous, length) {
  if (!isObject(previous)) return defaultCursor();
  const offset = previous.offset ?? 0;
  if (!isCounter(offset) || offset > length) return defaultCursor();
  const cumulative = at(previous, "last_cumulative");
  const validCumulative = isObject(cumulative) && COUNTERS.every((key) => isCounter(at(cumulative, key)));
  return {
    offset,
    last_cumulative: validCumulative ? Object.fromEntries(COUNTERS.map((key) => [key, cumulative[key]])) : null,
    session_id: string(at(previous, "session_id")),
    model: string(at(previous, "model")),
    request_id: string(at(previous, "request_id"))
  };
}

function canonicalJson(value, depth = 0) {
  if (depth > 128) throw new Error("JSON nesting limit exceeded");
  if (value instanceof JsonNumber) return value.canonical;
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item, depth + 1)).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], depth + 1)}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid JSON number");
  return JSON.stringify(value);
}

function eventId(provider, sourceHash, offset, canonical) {
  const position = Buffer.alloc(8);
  position.writeBigUInt64LE(BigInt(offset));
  return createHash("sha256").update(LABELS[provider]).update("\0")
    .update(sourceHash).update("\0").update(position).update(canonical).digest("hex");
}

function keyedId(provider, scope, messageId) {
  return createHash("sha256").update(LABELS[provider]).update("\0")
    .update(scope).update("\0").update(messageId).digest("hex");
}

function codexUsage(bucket) {
  const fields = {
    input_tokens: counter(at(bucket, "input_tokens")),
    output_tokens: counter(at(bucket, "output_tokens"), true),
    cache_read_tokens: counter(at(bucket, "cached_input_tokens") !== undefined
      ? at(bucket, "cached_input_tokens") : at(bucket, "cache_read_input_tokens"), true),
    cache_write_tokens: counter(at(bucket, "cache_creation_input_tokens") !== undefined
      ? at(bucket, "cache_creation_input_tokens") : at(bucket, "cache_write_input_tokens"), true)
  };
  return Object.values(fields).includes(null) ? null : fields;
}

function parseCodex(value, sourceHash, offset, cursor) {
  const type = string(at(value, "type"));
  if (type === null) return null;
  const payload = at(value, "payload") === undefined ? value : at(value, "payload");
  if (type === "session_meta") {
    cursor.session_id = string(at(payload, "id")) ?? string(at(payload, "session_id"));
    cursor.last_cumulative = null;
    cursor.model = null;
    cursor.request_id = null;
    return null;
  }
  if (type === "turn_context") {
    cursor.model = string(at(payload, "model")) ?? string(at(payload, "model_name"));
    cursor.request_id = string(at(payload, "turn_id")) ?? string(at(payload, "id"));
    return null;
  }
  if (type !== "event_msg" || at(payload, "type") !== "token_count") return null;
  const info = at(payload, "info") === undefined ? payload : at(payload, "info");
  const total = codexUsage(at(info, "total_token_usage"));
  const current = total ?? codexUsage(at(info, "last_token_usage"));
  if (!current) return null;
  const context = safeSum(current.input_tokens, current.cache_write_tokens);
  if (context === null) return null;
  const delta = { ...current };
  if (total && cursor.last_cumulative) {
    for (const key of COUNTERS) {
      const previous = cursor.last_cumulative[key];
      delta[key] = current[key] >= previous ? current[key] - previous : current[key];
    }
  }
  cursor.last_cumulative = current;
  if (COUNTERS.every((key) => delta[key] === 0)) return null;
  const canonical = canonicalJson(value);
  return {
    event_id: eventId("codex", sourceHash, offset, canonical),
    provider: "codex",
    timestamp: string(at(value, "timestamp")) ?? "",
    session_id: cursor.session_id ?? sourceHash,
    request_id: string(at(payload, "turn_id")) ?? cursor.request_id ?? `${sourceHash}:${offset}`,
    model_raw: string(at(payload, "model")) ?? string(at(info, "model")) ?? cursor.model ?? "unknown",
    input_tokens: Math.max(0, delta.input_tokens - delta.cache_read_tokens),
    output_tokens: delta.output_tokens,
    cache_write_tokens: delta.cache_write_tokens,
    cache_write_5m_tokens: 0,
    cache_write_1h_tokens: 0,
    cache_read_tokens: delta.cache_read_tokens,
    raw_input_tokens: delta.input_tokens,
    context_tokens: context,
    source_file_hash: sourceHash,
    source_offset: offset
  };
}

function claudeUsage(value) {
  const bucket = at(value, "message", "usage");
  if (!isObject(bucket) || string(at(value, "message", "model")) === null) return null;
  const input = counter(at(bucket, "input_tokens"));
  const output = counter(at(bucket, "output_tokens"), true);
  const read = counter(at(bucket, "cache_read_input_tokens"), true);
  const five = counter(at(bucket, "cache_creation", "ephemeral_5m_input_tokens"), true);
  const hour = counter(at(bucket, "cache_creation", "ephemeral_1h_input_tokens"), true);
  const explicit = counter(at(bucket, "cache_creation_input_tokens"), true);
  if ([input, output, read, five, hour, explicit].includes(null)) return null;
  const split = safeSum(five, hour);
  if (split === null) return null;
  const write = Math.max(explicit, split);
  const context = safeSum(input, write, read);
  if (context === null) return null;
  return { input, output, read, write, five: five + (write - split), hour, context };
}

function parseClaude(value, sourceHash, offset, cursor, usage) {
  if (!usage || (usage.input === 0 && usage.output === 0 && usage.read === 0 && usage.write === 0)) return null;
  const model = at(value, "message", "model");
  const session = string(at(value, "sessionId")) ?? string(at(value, "session_id"))
    ?? string(at(value, "message", "sessionId"));
  const messageId = string(at(value, "message", "id"));
  const requestId = messageId ?? string(at(value, "uuid"));
  if (session !== null) cursor.session_id = session;
  cursor.model = model;
  if (requestId !== null) cursor.request_id = requestId;
  return {
    event_id: messageId !== null ? keyedId("claude_code", session ?? sourceHash, messageId)
      : eventId("claude_code", sourceHash, offset, canonicalJson(value)),
    provider: "claude_code",
    timestamp: string(at(value, "timestamp")) ?? "",
    session_id: session ?? `${sourceHash}:session:${offset}`,
    request_id: requestId ?? `${sourceHash}:${offset}`,
    model_raw: model,
    input_tokens: usage.input,
    output_tokens: usage.output,
    cache_write_tokens: usage.write,
    cache_write_5m_tokens: usage.five,
    cache_write_1h_tokens: usage.hour,
    cache_read_tokens: usage.read,
    raw_input_tokens: usage.input,
    context_tokens: usage.context,
    source_file_hash: sourceHash,
    source_offset: offset
  };
}

function unixSeconds(value) {
  const seconds = value instanceof JsonNumber ? value.value : value;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 1e11) return "";
  return new Date(seconds * 1000).toISOString();
}

// Grok CLI writes one per-turn record per model into session/update, so a single
// line can carry several models' usage; each becomes its own event. Only
// turn_completed is billed, so partial streaming usage must never be counted.
function parseGrok(value, sourceHash, offset, meta) {
  if (string(at(value, "params", "update", "sessionUpdate")) !== "turn_completed") return null;
  const usage = at(value, "params", "update", "usage");
  if (!isObject(usage)) return null;
  const models = at(usage, "modelUsage");
  const buckets = isObject(models) && Object.keys(models).length ? Object.entries(models) : [[null, usage]];
  const session = string(at(meta, "session_id")) ?? sourceHash;
  const timestamp = unixSeconds(at(value, "timestamp"));
  const events = [];
  buckets.forEach(([model, bucket], index) => {
    const input = counter(at(bucket, "inputTokens"));
    const output = counter(at(bucket, "outputTokens"), true);
    const read = counter(at(bucket, "cachedReadTokens"), true);
    const write = counter(at(bucket, "cacheCreationTokens"), true);
    if ([input, output, read, write].includes(null)) return;
    if (input === 0 && output === 0 && read === 0 && write === 0) return;
    const context = safeSum(input, write);
    if (context === null) return;
    events.push({
      event_id: keyedId("grok", sourceHash, `${offset}:${model ?? index}`),
      provider: "grok",
      timestamp,
      session_id: session,
      request_id: `${sourceHash}:${offset}:${index}`,
      model_raw: model ?? "unknown",
      input_tokens: Math.max(0, input - read),
      output_tokens: output,
      cache_write_tokens: write,
      cache_write_5m_tokens: 0,
      cache_write_1h_tokens: 0,
      cache_read_tokens: read,
      raw_input_tokens: input,
      context_tokens: context,
      requests: counter(at(bucket, "modelCalls"), true) || 1,
      source_file_hash: sourceHash,
      source_offset: offset
    });
  });
  return events;
}

function readJsonl(provider, bytes, sourceHash, previous, audit, meta) {
  provider = normalizeProvider(provider);
  if (!Buffer.isBuffer(bytes)) throw new TypeError("JSONL input must be a Buffer");
  if (typeof sourceHash !== "string") throw new TypeError("Source hash must be a string");
  const cursor = copyCursor(previous, bytes.length);
  const eventsById = new Map();
  const rawEvents = [];
  let ignored = 0;
  let duplicates = 0;
  let zeros = 0;
  let offset = cursor.offset;
  while (offset < bytes.length) {
    const end = bytes.indexOf(10, offset);
    if (end === -1) break;
    const lineOffset = offset;
    const line = bytes.subarray(offset, end > offset && bytes[end - 1] === 13 ? end - 1 : end);
    offset = end + 1;
    if (isBlankLine(line)) continue;
    let text;
    try {
      text = utf8.decode(line);
    } catch {
      ignored += 1;
      continue;
    }
    const relevant = isRelevantLine(provider, text);
    let value;
    try {
      if (!relevant) {
        // Non-usage lines (~95% of log volume) only need JSON syntax + surrogate validation;
        // skip JsonNumber wrapping and expensive canonicalJson key sorting.
        if (text.includes("\\u") || text.includes("\\U")) parseJsonText(text);
        else JSON.parse(text);
        continue;
      }
      value = parseJsonText(text);
    } catch {
      ignored += 1;
      continue;
    }
    const usage = provider === "claude_code" ? claudeUsage(value) : null;
    let parsed;
    try {
      parsed = provider === "codex" ? parseCodex(value, sourceHash, lineOffset, cursor)
        : provider === "claude_code" ? parseClaude(value, sourceHash, lineOffset, cursor, usage)
          : parseGrok(value, sourceHash, lineOffset, meta);
    } catch {
      ignored += 1;
      continue;
    }
    const found = parsed == null ? [] : Array.isArray(parsed) ? parsed : [parsed];
    for (const event of found) {
      if (audit) {
        rawEvents.push({ ...event });
        if (eventsById.has(event.event_id)) duplicates += 1;
      }
      eventsById.set(event.event_id, event);
    }
    if (!found.length && audit && usage && usage.input === 0 && usage.output === 0 && usage.read === 0 && usage.write === 0) {
      zeros += 1;
    }
  }
  cursor.offset = offset;
  const events = [...eventsById.values()].sort((a, b) => a.source_offset - b.source_offset);
  if (audit) return { events, raw_events: rawEvents, duplicate_rows: duplicates,
    zero_usage_rows: zeros, ignored_lines: ignored, pending_bytes: bytes.length - offset };
  return { events, cursor, ignored_lines: ignored, pending_bytes: bytes.length - offset };
}

function scanJsonl(provider, bytesBuffer, sourceHash, previousCursor = {}, meta) {
  return readJsonl(provider, bytesBuffer, sourceHash, previousCursor, false, meta);
}

function auditJsonl(provider, bytesBuffer, sourceHash, meta) {
  return readJsonl(provider, bytesBuffer, sourceHash, {}, true, meta);
}

function sourceFileHash(filePath) {
  if (typeof filePath !== "string") throw new TypeError("Source path must be a string");
  return createHash("sha256").update(filePath.replaceAll("/", "\\")).digest("hex");
}

async function discoverLogFiles(homeDir, provider, options = {}) {
  const families = provider === undefined || provider === null
    ? [...Object.keys(LOG_LAYOUT), "hermes"] : [normalizeProvider(provider)];
  if (typeof homeDir !== "string" || !homeDir || !path.isAbsolute(homeDir)) {
    throw new TypeError("Log home must be an absolute directory path");
  }
  const files = [];
  const warnings = [];
  async function runPool(tasks, worker) {
    let index = 0;
    const count = Math.min(DISCOVER_CONCURRENCY, tasks.length);
    await Promise.all(Array.from({ length: count }, async () => {
      while (index < tasks.length) {
        const item = tasks[index++];
        await worker(item);
      }
    }));
  }
  async function discoverFamily(family) {
    const familyFiles = [];
    const familyWarnings = [];
    const warn = (reason) => familyWarnings.push(`${LABELS[family]} log discovery: ${reason}`);
    async function directory(target) {
      try {
        const stat = await fs.lstat(target);
        if (stat.isSymbolicLink()) { warn("symbolic link skipped"); return false; }
        if (!stat.isDirectory()) { warn("not a directory"); return false; }
        return true;
      } catch (error) {
        warn(error.code === "ENOENT" ? "log directory not found" : "directory unavailable");
        return false;
      }
    }
    if (family === "hermes") {
      const dbPath = options.hermesDbPath;
      if (typeof dbPath !== "string" || !dbPath || !path.isAbsolute(dbPath)) {
        return { files: familyFiles, warnings: familyWarnings };
      }
      try {
        const stat = await fs.lstat(dbPath);
        if (stat.isFile() && !stat.isSymbolicLink()) familyFiles.push({ path: dbPath, provider: "hermes", kind: "hermes" });
        else warn("state database is not a regular file");
      } catch (error) {
        if (error.code !== "ENOENT") warn("state database unavailable");
      }
      return { files: familyFiles, warnings: familyWarnings };
    }
    const layout = LOG_LAYOUT[family];
    if (!await directory(homeDir)) return { files: familyFiles, warnings: familyWarnings };
    const parent = path.join(homeDir, layout.parent);
    if (!await directory(parent)) return { files: familyFiles, warnings: familyWarnings };
    const rootDir = path.join(parent, layout.folder);
    if (!await directory(rootDir)) return { files: familyFiles, warnings: familyWarnings };

    // Bounded concurrent BFS walk over subdirectories + file lstats for 10x+ faster discovery.
    const pendingDirs = [rootDir];
    const candidateFiles = [];
    while (pendingDirs.length) {
      const batch = pendingDirs.splice(0, DISCOVER_CONCURRENCY);
      await Promise.all(batch.map(async (dir) => {
        let entries;
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          warn("directory unavailable");
          return;
        }
        const subdirs = [];
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const child = path.join(dir, entry.name);
          if (entry.isDirectory()) subdirs.push(child);
          else if (entry.isFile() && path.extname(entry.name) === ".jsonl" && (!layout.only || entry.name === layout.only)) {
            candidateFiles.push({ child, parentName: path.basename(dir) });
          }
        }
        if (subdirs.length) {
          await runPool(subdirs, async (sub) => {
            if (await directory(sub)) pendingDirs.push(sub);
          });
        }
      }));
    }
    if (candidateFiles.length) {
      await runPool(candidateFiles, async ({ child, parentName }) => {
        try {
          const stat = await fs.lstat(child);
          if (stat.isFile() && !stat.isSymbolicLink()) {
            if (family === "grok") familyFiles.push({ path: child, provider: family, meta: { session_id: parentName } });
            else familyFiles.push({ path: child, provider: family });
          }
        } catch {
          warn("log file unavailable");
        }
      });
    }
    return { files: familyFiles, warnings: familyWarnings };
  }
  const perFamily = await Promise.all(families.map((family) => discoverFamily(family)));
  for (const part of perFamily) {
    files.push(...part.files);
    warnings.push(...part.warnings);
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files, warnings };
}

module.exports = { scanJsonl, auditJsonl, sourceFileHash, discoverLogFiles };
