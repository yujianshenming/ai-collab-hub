"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { scanJsonl, auditJsonl, sourceFileHash, discoverLogFiles } = require("../tokenbox-scanner.js");

// Mirrors the scanner's keyed event identity so tests can pin exact ids.
const keyedId = (provider, scope, messageId) => createHash("sha256")
  .update({ codex: "Codex", claude_code: "Claude Code", grok: "Grok", hermes: "Hermes" }[provider])
  .update("\0").update(scope).update("\0").update(messageId).digest("hex");

const SOURCE = "fixture-source";
const jsonl = (...rows) => Buffer.from(rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
const codex = (usage, extra = {}, bucket = "total_token_usage") => ({
  type: "event_msg",
  payload: { type: "token_count", info: { [bucket]: usage }, ...extra }
});
const claude = (usage, extra = {}) => ({
  type: "assistant",
  message: { model: "claude-sonnet-4-6", usage },
  ...extra
});
const usage = (input, output = 0, read = 0, write = 0) => ({
  input_tokens: input, output_tokens: output, cached_input_tokens: read, cache_creation_input_tokens: write
});
const codexVector = {
  type: "event_msg",
  timestamp: "2026-09-17T10:00:00Z",
  payload: {
    type: "token_count", model: "gpt-5", turn_id: "turn-a",
    info: { total_token_usage: usage(100, 10, 40, 5) }
  }
};
const claudeVector = claude({
  input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 3,
  cache_creation_input_tokens: 1000,
  cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 100 }
}, { timestamp: "2026-09-17T10:00:00Z", uuid: "row-a" });
const eventKeys = [
  "event_id", "provider", "timestamp", "session_id", "request_id", "model_raw",
  "input_tokens", "output_tokens", "cache_write_tokens", "cache_write_5m_tokens",
  "cache_write_1h_tokens", "cache_read_tokens", "raw_input_tokens", "context_tokens",
  "source_file_hash", "source_offset"
].sort();

function snapshot(id, input, extra = {}) {
  return claude({ input_tokens: input }, {
    sessionId: "session-a", ...extra,
    message: { id, model: "claude-sonnet-4-6", usage: { input_tokens: input } }
  });
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tokenbox-scanner-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function put(root, relative, content = "PRIVATE_LOG_CONTENT") {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return target;
}

test("exports the four native scanner entry points", () => {
  for (const exported of [scanJsonl, auditJsonl, sourceFileHash, discoverLogFiles]) {
    assert.equal(typeof exported, "function");
  }
});

test("source hashes normalize only slash direction and match the fixed digest", () => {
  const expected = "d0efdddb71dc7633f3631be6dc99f9e86754de357b545f741f791d9a7dd6be9d";
  assert.equal(sourceFileHash("C:/Users/fixture/.codex/sessions/usage.jsonl"), expected);
  assert.equal(sourceFileHash("C:\\Users\\fixture\\.codex\\sessions\\usage.jsonl"), expected);
  assert.notEqual(sourceFileHash("c:/Users/fixture/.codex/sessions/usage.jsonl"), expected);
});

test("Codex fields and canonical event hash match the Rust byte layout", () => {
  const bytes = jsonl(codexVector);
  const report = scanJsonl("codex", bytes, SOURCE);
  assert.deepEqual(report, {
    events: [{
      event_id: "35b91b56168d4efba72429b549d0891290405d10ce7888e73038b1a864c97945",
      provider: "codex", timestamp: "2026-09-17T10:00:00Z",
      session_id: SOURCE, request_id: "turn-a", model_raw: "gpt-5",
      input_tokens: 60, output_tokens: 10, cache_write_tokens: 5,
      cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, cache_read_tokens: 40,
      raw_input_tokens: 100, context_tokens: 105, source_file_hash: SOURCE, source_offset: 0
    }],
    cursor: {
      offset: bytes.length,
      last_cumulative: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 40, cache_write_tokens: 5 },
      session_id: null, model: null, request_id: null
    },
    ignored_lines: 0, pending_bytes: 0
  });
  const reordered = '{ "timestamp":"2026-09-17T10:00:00Z", "payload": { "turn_id":"turn-a", "model":"gpt-5", "info":{"total_token_usage":{"output_tokens":10,"input_tokens":100,"cached_input_tokens":40,"cache_creation_input_tokens":5}}, "type":"token_count" }, "type":"event_msg" }\r\n';
  assert.deepEqual(scanJsonl("codex", Buffer.from(reordered), SOURCE).events, report.events);
  const shifted = Buffer.concat([Buffer.from(" ".repeat(512) + "\n"), bytes]);
  const event = scanJsonl("codex", shifted, SOURCE).events[0];
  assert.equal(event.source_offset, 513);
  assert.equal(event.event_id, "9361d95f2c57dfcf79dbca723261451437e01244f45c54a31bf28dcd6d5f2190");
});

test("canonical hashing recursively sorts integer-like keys and preserves array order", () => {
  const prefix = '"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1}}},';
  const first = Buffer.from(`{${prefix}"metadata":{"2":"b","10":"a","nested":[{"z":null,"a":true},3]}}\n`);
  const second = Buffer.from(`{${prefix}"metadata":{"nested":[{"a":true,"z":null},3],"10":"a","2":"b"}}\n`);
  assert.equal(scanJsonl("codex", first, SOURCE).events[0].event_id,
    scanJsonl("codex", second, SOURCE).events[0].event_id);
  assert.notEqual(scanJsonl("codex", first, SOURCE).events[0].event_id,
    scanJsonl("codex", Buffer.from(second.toString().replace('},3]', '},4]')), SOURCE).events[0].event_id);
});

test("canonical hashes preserve serde integer and floating-point representations", () => {
  const bytes = Buffer.from('{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1}}},"metadata":{"float":1.00,"large":9007199254740993,"small":0.000001,"wide":1E16,"zero":-0}}\n');
  assert.equal(scanJsonl("codex", bytes, SOURCE).events[0].event_id,
    "6780965a7eab6f727b5096b4f7c37236ef58dc854a96be9f4d6fedea0fb333c8");
});

test("floating-point counter spellings are rejected even when numerically integral", () => {
  for (const provider of ["codex", "claude"]) {
    const make = provider === "codex" ? codex : claude;
    for (const number of ["1.0", "1e0", "0.0", "-0", "9007199254740991.1"]) {
      const bytes = Buffer.from(JSON.stringify(make({ input_tokens: 1 })).replace('"input_tokens":1', `"input_tokens":${number}`) + "\n");
      assert.deepEqual(scanJsonl(provider, bytes, SOURCE).events, [], `${provider}: ${number}`);
    }
  }
});

test("unpaired surrogate escapes are malformed JSON rather than returned metadata", () => {
  const bytes = Buffer.from('{"message":{"model":"\\ud800","usage":{"input_tokens":1}}}\n{"\\udc00":1}\n');
  for (const provider of ["codex", "claude"]) {
    const result = auditJsonl(provider, bytes, SOURCE);
    assert.equal(result.ignored_lines, 2);
    assert.deepEqual(result.events, []);
  }
});

test("Codex cumulative usage resets only each counter that moves backward", () => {
  const rows = [
    codex(usage(100, 50, 20, 10)), codex(usage(12, 70, 30, 15)),
    codex(usage(20, 3, 2, 1)), codex(usage(20, 3, 2, 1))
  ];
  const report = scanJsonl("codex", jsonl(...rows), SOURCE);
  assert.deepEqual(report.events.map((event) => [event.raw_input_tokens, event.input_tokens,
    event.output_tokens, event.cache_read_tokens, event.cache_write_tokens, event.context_tokens]), [
    [100, 80, 50, 20, 10, 110], [12, 2, 20, 10, 5, 27], [8, 6, 3, 2, 1, 21]
  ]);
});

test("Codex last usage establishes a baseline and session metadata clears context", () => {
  const rows = [
    { type: "session_meta", payload: { session_id: "session-old" } },
    { type: "turn_context", payload: { model_name: "context-model", id: "turn-old" } },
    codex(usage(100, 1, 20), {}, "last_token_usage"),
    codex(usage(150, 3, 30)),
    { type: "session_meta", payload: { id: "session-new" } },
    codex(usage(10, 1))
  ];
  const report = scanJsonl("codex", jsonl(...rows), SOURCE);
  assert.deepEqual(report.events.map((e) => [e.input_tokens, e.model_raw, e.session_id]), [
    [80, "context-model", "session-old"], [40, "context-model", "session-old"], [10, "unknown", "session-new"]
  ]);
  assert.equal(report.events[1].request_id, "turn-old");
  assert.equal(report.events[2].request_id, `${SOURCE}:${report.events[2].source_offset}`);
  assert.equal(report.cursor.model, null);
  assert.equal(report.cursor.request_id, null);
});

test("Codex supports aliases, payload fallbacks, and total-over-last precedence", () => {
  const rows = [
    { type: "session_meta", id: "root-session" },
    { type: "turn_context", model: "root-model", turn_id: "root-turn" },
    { type: "event_msg", payload: { type: "token_count", total_token_usage: {
      input_tokens: 10, cache_read_input_tokens: 4, cache_write_input_tokens: 3
    } } },
    codex({ input_tokens: 15 }, { info: {
      model: "info-model", total_token_usage: { input_tokens: 15 }, last_token_usage: { input_tokens: 999 }
    } }),
    codex({ input_tokens: -1 }, { info: {
      total_token_usage: { input_tokens: -1 }, last_token_usage: { input_tokens: 6 }
    }, model: "payload-model", turn_id: "payload-turn" })
  ];
  const events = scanJsonl("codex", jsonl(...rows), SOURCE).events;
  assert.deepEqual(events.map((e) => [e.input_tokens, e.cache_read_tokens, e.cache_write_tokens, e.model_raw]),
    [[6, 4, 3, "root-model"], [5, 0, 0, "info-model"], [6, 0, 0, "payload-model"]]);
  assert.equal(events[0].request_id, "root-turn");
  assert.equal(events[2].request_id, "payload-turn");
});

test("incremental scan consumes complete UTF-8 byte lines including CRLF only", () => {
  const first = Buffer.from(JSON.stringify({ type: "session_meta", payload: { id: "会话" } }) + "\r\n" +
    JSON.stringify(codex(usage(10, 1))) + "\r\n");
  const next = Buffer.from(JSON.stringify(codex(usage(16, 3), { model: "模型" })) + "\r\n");
  const cut = next.indexOf(Buffer.from("模型")) + 1;
  const initial = scanJsonl("codex", Buffer.concat([first, next.subarray(0, cut)]), SOURCE);
  const saved = JSON.parse(JSON.stringify(initial.cursor));
  assert.equal(initial.cursor.offset, first.length);
  assert.equal(initial.pending_bytes, cut);
  assert.equal(initial.events[0].session_id, "会话");
  const finished = scanJsonl("codex", Buffer.concat([first, next]), SOURCE, initial.cursor);
  assert.deepEqual(initial.cursor, saved);
  assert.equal(finished.events.length, 1);
  assert.equal(finished.events[0].source_offset, first.length);
  assert.equal(finished.events[0].input_tokens, 6);
  assert.equal(finished.events[0].output_tokens, 2);
  assert.equal(finished.events[0].model_raw, "模型");
  assert.equal(finished.cursor.offset, first.length + next.length);
  assert.equal(finished.pending_bytes, 0);
  const reused = scanJsonl("codex", Buffer.concat([first, next]), SOURCE, finished.cursor);
  assert.deepEqual(reused, { events: [], cursor: finished.cursor, ignored_lines: 0, pending_bytes: 0 });
});

test("truncation resets the entire cursor while an unfinished line remains pending", () => {
  const previous = scanJsonl("codex", jsonl(
    { type: "session_meta", payload: { id: "old-session" } },
    { type: "turn_context", payload: { model: "old-model", turn_id: "old-turn" } }, codex(usage(100))
  ), SOURCE).cursor;
  const bytes = jsonl(codex({ input_tokens: 4 }));
  const report = scanJsonl("codex", bytes, SOURCE, previous);
  assert.equal(report.events[0].input_tokens, 4);
  assert.equal(report.events[0].session_id, SOURCE);
  assert.equal(report.events[0].model_raw, "unknown");
  assert.equal(report.events[0].source_offset, 0);
  assert.deepEqual(scanJsonl("codex", Buffer.alloc(0), SOURCE, previous).cursor,
    { offset: 0, last_cumulative: null, session_id: null, model: null, request_id: null });
  const pending = scanJsonl("codex", bytes.subarray(0, bytes.length - 1), SOURCE);
  assert.equal(pending.cursor.offset, 0);
  assert.equal(pending.pending_bytes, bytes.length - 1);
  assert.deepEqual(pending.events, []);
});

test("Claude fallback event fields and hash preserve split-cache residuals", () => {
  const bytes = jsonl(claudeVector);
  const report = scanJsonl("claude_code", bytes, SOURCE);
  assert.deepEqual(report.events, [{
    event_id: "4f62ff58c2c59320a6294a1771beff8e617eac1e23b1b180f901f78173879d51",
    provider: "claude_code", timestamp: "2026-09-17T10:00:00Z",
    session_id: `${SOURCE}:session:0`, request_id: "row-a", model_raw: "claude-sonnet-4-6",
    input_tokens: 10, output_tokens: 2, cache_write_tokens: 1000,
    cache_write_5m_tokens: 900, cache_write_1h_tokens: 100, cache_read_tokens: 3,
    raw_input_tokens: 10, context_tokens: 1013, source_file_hash: SOURCE, source_offset: 0
  }]);
  assert.deepEqual(scanJsonl("claude", bytes, SOURCE), report);
  assert.deepEqual(report.cursor, { offset: bytes.length, last_cumulative: null,
    session_id: null, model: "claude-sonnet-4-6", request_id: "row-a" });
});

test("Claude defaults combined cache writes to 5m and never undercounts split buckets", () => {
  const rows = [
    claude({ input_tokens: 0, cache_creation_input_tokens: 10 }),
    claude({ input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 } }),
    claude({ input_tokens: 0, cache_creation_input_tokens: 2,
      cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 } })
  ];
  assert.deepEqual(scanJsonl("claude", jsonl(...rows), SOURCE).events.map((e) =>
    [e.cache_write_tokens, e.cache_write_5m_tokens, e.cache_write_1h_tokens, e.context_tokens]),
  [[10, 10, 0, 10], [10, 4, 6, 10], [10, 4, 6, 10]]);
});

test("Claude keeps the latest snapshot, not the largest, and audit retains normalized raw rows", () => {
  const first = snapshot("message-a", 100, { uuid: "row-one" });
  const other = snapshot("message-b", 7);
  const latest = snapshot("message-a", 20, { uuid: "row-two" });
  const zero = snapshot("message-a", 0);
  const bytes = Buffer.concat([jsonl(first, other, latest, zero), Buffer.from("bad\npartial")]);
  const report = scanJsonl("claude_code", bytes, SOURCE);
  const audit = auditJsonl("claude", bytes, SOURCE);
  assert.deepEqual(audit.events, report.events);
  assert.deepEqual(audit.events.map((e) => e.input_tokens), [7, 20]);
  assert.deepEqual(audit.raw_events.map((e) => e.input_tokens), [100, 7, 20]);
  assert.equal(audit.events[1].event_id, "1c7856ef5063351a50243cd83ebde67880bef2d41bdc94f04e452f7fa4de11f9");
  assert.equal(audit.duplicate_rows, 1);
  assert.equal(audit.zero_usage_rows, 1);
  assert.equal(audit.ignored_lines, 1);
  assert.equal(audit.pending_bytes, 7);
  assert.deepEqual(Object.keys(audit).sort(), ["events", "raw_events", "duplicate_rows", "zero_usage_rows", "ignored_lines", "pending_bytes"].sort());
});

test("Claude message keys are stable across increments and explicitly session scoped", () => {
  const first = jsonl(snapshot("message-a", 100));
  const initial = scanJsonl("claude", first, SOURCE);
  const latest = scanJsonl("claude", Buffer.concat([first, jsonl(snapshot("message-a", 20))]), SOURCE, initial.cursor);
  assert.equal(latest.events[0].event_id, initial.events[0].event_id);
  assert.equal(latest.events[0].source_offset, first.length);
  assert.equal(latest.events[0].input_tokens, 20);
  assert.equal(scanJsonl("claude", first, "other-source").events[0].event_id, initial.events[0].event_id);
  const alternative = snapshot("message-a", 20, { sessionId: "session-b" });
  assert.notEqual(scanJsonl("claude", jsonl(alternative), SOURCE).events[0].event_id, initial.events[0].event_id);
});

test("Claude sessionless message keys use file hash and never inherit previous sessions", () => {
  const row = snapshot("message-a", 10);
  delete row.sessionId;
  const first = scanJsonl("claude", jsonl(row, row), SOURCE);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].event_id, "1afa4b55367c606441ce7414aa4f5c18f14df91e1a8479e2d6803a51bcee8f02");
  assert.notEqual(scanJsonl("claude", jsonl(row), "other-source").events[0].event_id, first.events[0].event_id);
  const report = scanJsonl("claude", jsonl(snapshot("message-b", 1), row), SOURCE);
  assert.equal(report.events[1].event_id, first.events[0].event_id);
  assert.equal(report.events[1].session_id, `${SOURCE}:session:${report.events[1].source_offset}`);
  assert.equal(report.cursor.session_id, "session-a");
});

test("Claude session aliases work while uuid alone does not collapse rows", () => {
  const rows = [claude({ input_tokens: 1 }, { session_id: "snake", uuid: "same" }),
    claude({ input_tokens: 2 }, { uuid: "same" }), claude({ input_tokens: 3 })];
  rows[1].message.sessionId = "nested";
  const events = scanJsonl("claude", jsonl(...rows), SOURCE).events;
  assert.equal(events.length, 3);
  assert.deepEqual(events.slice(0, 2).map((e) => e.session_id), ["snake", "nested"]);
  assert.equal(events[2].request_id, `${SOURCE}:${events[2].source_offset}`);
  assert.notEqual(events[0].event_id, events[1].event_id);
});

test("all-zero rows are suppressed and only valid Claude zero usage is audited", () => {
  const rows = [claude({ input_tokens: 0 }), claude({ input_tokens: 0, output_tokens: null }),
    claude({ output_tokens: 0 }), { message: { usage: { input_tokens: 0 } } }];
  const audit = auditJsonl("claude", jsonl(...rows), SOURCE);
  assert.equal(audit.zero_usage_rows, 1);
  assert.equal(audit.ignored_lines, 0);
  assert.deepEqual(audit.events, []);
  const codexAudit = auditJsonl("codex", jsonl(codex(usage(0)), codex(usage(10)), codex(usage(10))), SOURCE);
  assert.equal(codexAudit.events.length, 1);
  assert.equal(codexAudit.raw_events.length, 1);
  assert.equal(codexAudit.zero_usage_rows, 0);
  assert.equal(codexAudit.duplicate_rows, 0);
});

test("Grok splits a multi-model turn into one event per entry and keeps billing fields", () => {
  const turn = (usage, extra = {}) => ({
    method: "_x.ai/session/update", timestamp: 1758000000,
    params: { update: { sessionUpdate: "turn_completed", usage, ...extra } }
  });
  const single = turn({
    inputTokens: 1000, outputTokens: 50, cachedReadTokens: 400, cacheCreationTokens: 30,
    modelUsage: { "grok-4.6-build": { inputTokens: 1000, outputTokens: 50, cachedReadTokens: 400, cacheCreationTokens: 30, modelCalls: 3 } }
  });
  const report = scanJsonl("grok", jsonl(single), SOURCE, {}, { session_id: "session-a" });
  assert.deepEqual(report.events, [{
    event_id: keyedId("grok", SOURCE, "0:grok-4.6-build"),
    provider: "grok", timestamp: "2025-09-16T05:20:00.000Z",
    session_id: "session-a", request_id: `${SOURCE}:0:0`, model_raw: "grok-4.6-build",
    input_tokens: 600, output_tokens: 50, cache_write_tokens: 30,
    cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, cache_read_tokens: 400,
    raw_input_tokens: 1000, context_tokens: 1030, requests: 3, source_file_hash: SOURCE, source_offset: 0
  }]);
  const multi = turn({
    inputTokens: 700, outputTokens: 60, cachedReadTokens: 100, cacheCreationTokens: 0,
    modelUsage: {
      "grok-4.6-build": { inputTokens: 500, outputTokens: 40, cachedReadTokens: 100, modelCalls: 2 },
      "grok-4.5-build": { inputTokens: 200, outputTokens: 20, cachedReadTokens: 0, modelCalls: 1 }
    }
  });
  const split = scanJsonl("grok", jsonl(multi), SOURCE, {}, { session_id: "session-a" }).events;
  assert.deepEqual(split.map((e) => [e.model_raw, e.input_tokens, e.requests, e.request_id]),
    [["grok-4.6-build", 400, 2, `${SOURCE}:0:0`], ["grok-4.5-build", 200, 1, `${SOURCE}:0:1`]]);
  assert.equal(split[0].raw_input_tokens + split[1].raw_input_tokens, 700);
  assert.notEqual(split[0].event_id, split[1].event_id);
});

test("Grok falls back to the flat usage bucket and hides absent sessions behind the file hash", () => {
  const row = (usage, extra = {}) => ({
    method: "_x.ai/session/update", timestamp: 1758000000,
    params: { update: { sessionUpdate: "turn_completed", usage, ...extra } }
  });
  const flat = scanJsonl("grok", jsonl(row({ inputTokens: 9, outputTokens: 1, cachedReadTokens: 0, cacheCreationTokens: 0 })), SOURCE).events;
  assert.equal(flat.length, 1);
  assert.equal(flat[0].model_raw, "unknown");
  assert.equal(flat[0].session_id, SOURCE);
  assert.equal(flat[0].requests, 1);
  const zero = scanJsonl("grok", jsonl(row({ inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cacheCreationTokens: 0 })), SOURCE);
  assert.deepEqual(zero.events, []);
  const badTime = scanJsonl("grok", jsonl({ ...row({ inputTokens: 5, cachedReadTokens: 0 }), timestamp: "later" }), SOURCE).events;
  assert.equal(badTime[0].timestamp, "");
  const negative = scanJsonl("grok", jsonl(row({
    inputTokens: 10, cachedReadTokens: 25, cacheCreationTokens: 0,
    modelUsage: { "grok-4.6-build": { inputTokens: 10, cachedReadTokens: 25, cacheCreationTokens: 0 } }
  })), SOURCE).events;
  assert.equal(negative[0].input_tokens, 0);
  assert.equal(negative[0].raw_input_tokens, 10);
});

test("Grok ignores other session updates and appends incrementally by byte offset", () => {
  const line = (offsetFix) => ({
    method: "_x.ai/session/update", timestamp: 1758000000,
    params: { update: { sessionUpdate: "turn_completed", usage: { inputTokens: offsetFix, cachedReadTokens: 0, modelUsage: { "grok-4.6-build": { inputTokens: offsetFix, cachedReadTokens: 0, modelCalls: 1 } } } } }
  });
  const noise = [
    { method: "_x.ai/session/update", params: { update: { sessionUpdate: "agent_message_chunk" } } },
    { method: "_x.ai/session/update", timestamp: 1758000001, params: { update: { sessionUpdate: "agent_message_chunk", usage: { inputTokens: 999 } } } },
    { method: "_x.ai/session/update", timestamp: 1758000000, params: { update: { sessionUpdate: "turn_completed" } } },
    { method: "_x.ai/session/update", timestamp: 1758000000, params: {} }
  ];
  const first = Buffer.from([noise[0], line(10)].map((row) => JSON.stringify(row)).join("\n") + "\n");
  const firstReport = scanJsonl("grok", first, SOURCE, {}, { session_id: "s" });
  assert.equal(firstReport.events.length, 1);
  const second = Buffer.concat([first, Buffer.from([...noise.slice(1), line(20)].map((row) => JSON.stringify(row)).join("\n") + "\n")]);
  const secondReport = scanJsonl("grok", second, SOURCE, firstReport.cursor, { session_id: "s" });
  assert.equal(secondReport.events.length, 1);
  assert.equal(secondReport.events[0].input_tokens, 20);
  assert.notEqual(secondReport.events[0].event_id, firstReport.events[0].event_id);
  const audit = auditJsonl("grok", Buffer.concat([first, Buffer.from(JSON.stringify(line(10)) + "\n")]), SOURCE, { session_id: "s" });
  assert.equal(audit.events.length, 2);
  assert.equal(audit.ignored_lines, 0);
});

test("Grok rejects malformed counters lazily and never echoes prompts or tool arguments", () => {
  const row = (bucket) => ({
    method: "_x.ai/session/update", timestamp: 1758000000, prompt: "PRIVATE_PROMPT",
    params: { update: { sessionUpdate: "turn_completed", content: "PRIVATE_RESPONSE", tool_args: { token: "PRIVATE_CREDENTIAL" }, usage: { inputTokens: 1, cachedReadTokens: 0, modelUsage: { "grok-4.6-build": bucket } } } }
  });
  for (const bucket of [{ inputTokens: "5", cachedReadTokens: 0 }, { inputTokens: 1.5, cachedReadTokens: 0 },
    { inputTokens: 5, cachedReadTokens: null }, { inputTokens: Number.MAX_SAFE_INTEGER + 1, cachedReadTokens: 0 }]) {
    assert.deepEqual(scanJsonl("grok", jsonl(row(bucket)), SOURCE).events, []);
  }
  const audit = auditJsonl("grok", jsonl(row({ inputTokens: 5, cachedReadTokens: 0, modelCalls: 2 })), SOURCE);
  assert.equal(audit.events.length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /PRIVATE_PROMPT|PRIVATE_RESPONSE|PRIVATE_CREDENTIAL/);
  assert.deepEqual(Object.keys(audit.events[0]).sort(), [...eventKeys, "requests"].sort());
});

for (const provider of ["codex", "claude_code"]) {
  test(`${provider} rejects malformed counters without coercion or counting them as bad JSON`, () => {
    const fields = provider === "codex"
      ? ["input_tokens", "output_tokens", "cached_input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "cache_write_input_tokens"]
      : ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"];
    const invalid = [-1, 1.25, "3", null, true, [], {}, Number.MAX_SAFE_INTEGER + 1];
    for (const field of fields) {
      for (const value of invalid) {
        const counters = { input_tokens: 1 };
        if (field.startsWith("ephemeral_")) counters.cache_creation = { [field]: value };
        else counters[field] = value;
        const bytes = jsonl(provider === "codex" ? codex(counters) : claude(counters));
        const audit = auditJsonl(provider, bytes, SOURCE);
        assert.deepEqual(audit.events, [], `${field}: ${JSON.stringify(value)}`);
        assert.equal(audit.ignored_lines, 0);
        assert.equal(audit.zero_usage_rows, 0);
      }
    }
  });

  test(`${provider} tolerates unsupported JSON values and rejects malformed UTF-8`, () => {
    const unrelated = jsonl(null, true, false, 1, "text", [], {}, { payload: null },
      { type: "event_msg", payload: [] }, { type: "event_msg", payload: { type: "token_count", info: null } },
      { message: null }, { message: { model: "x", usage: [] } }, { "__proto__": null });
    const good = jsonl(provider === "codex" ? codex({ input_tokens: 1 }) : claude({ input_tokens: 1 }));
    const invalidUtf8 = Buffer.concat([Buffer.from('{"bad":"'), Buffer.from([0xff]), Buffer.from('"}\n')]);
    const bytes = Buffer.concat([Buffer.from(" \t\r\n\n{bad}\n"), unrelated, invalidUtf8, good, Buffer.from("未完成")]);
    const result = scanJsonl(provider, bytes, SOURCE);
    assert.equal(result.ignored_lines, 2);
    assert.equal(result.events.length, 1);
    assert.equal(result.pending_bytes, Buffer.byteLength("未完成"));
    assert.equal(result.cursor.offset, bytes.length - result.pending_bytes);
    assert.equal(auditJsonl(provider, bytes, SOURCE).ignored_lines, 2);
  });

  test(`${provider} never returns prompts, response content, tool arguments, or arbitrary cursor fields`, () => {
    const row = provider === "codex" ? codex({ input_tokens: 1 }) : claude({ input_tokens: 1 });
    row.prompt = "PRIVATE_PROMPT";
    row.content = "PRIVATE_RESPONSE";
    row.tool_args = { token: "PRIVATE_CREDENTIAL" };
    if (row.message) row.message.content = [{ type: "tool_use", input: { text: "PRIVATE_TOOL" } }];
    const bytes = jsonl(row);
    const scan = scanJsonl(provider, bytes, SOURCE, { prompt: "PRIVATE_CURSOR", offset: 0 });
    const audit = auditJsonl(provider, bytes, SOURCE);
    assert.doesNotMatch(JSON.stringify({ scan, audit }), /PRIVATE_/);
    for (const event of [...scan.events, ...audit.events, ...audit.raw_events]) {
      assert.deepEqual(Object.keys(event).sort(), eventKeys);
    }
    assert.deepEqual(Object.keys(scan.cursor).sort(), ["offset", "last_cumulative", "session_id", "model", "request_id"].sort());
  });
}

test("Codex rejects invalid primary aliases and keeps the previous valid baseline", () => {
  const bytes = jsonl(codex(usage(10)), codex({ input_tokens: 50, cached_input_tokens: null, cache_read_input_tokens: 3 }),
    codex({ input_tokens: 60, cache_creation_input_tokens: -1, cache_write_input_tokens: 2 }), codex(usage(15)));
  assert.deepEqual(scanJsonl("codex", bytes, SOURCE).events.map((e) => e.raw_input_tokens), [10, 5]);
});

test("safe integer limits remain exact and unsafe derived totals are not emitted", () => {
  for (const provider of ["codex", "claude"]) {
    const make = provider === "codex" ? codex : claude;
    const good = scanJsonl(provider, jsonl(make({ input_tokens: Number.MAX_SAFE_INTEGER })), SOURCE);
    assert.equal(good.events[0].input_tokens, Number.MAX_SAFE_INTEGER);
    const overflow = scanJsonl(provider, jsonl(make({ input_tokens: Number.MAX_SAFE_INTEGER, cache_creation_input_tokens: 1 })), SOURCE);
    assert.deepEqual(overflow.events, []);
  }
});

test("invalid persisted cursor offsets restart safely and caller state remains untouched", () => {
  for (const offset of [-1, 1.5, "4", Number.MAX_SAFE_INTEGER + 1]) {
    const previous = { offset, session_id: "stale", last_cumulative: { input_tokens: -10 }, prompt: "PRIVATE" };
    const saved = JSON.stringify(previous);
    const result = scanJsonl("codex", jsonl(codex({ input_tokens: 2 })), SOURCE, previous);
    assert.equal(result.events[0].input_tokens, 2);
    assert.equal(result.events[0].session_id, SOURCE);
    assert.equal(JSON.stringify(previous), saved);
  }
});

test("invalid API inputs fail with generic errors instead of echoing private input", async () => {
  assert.throws(() => scanJsonl("PRIVATE_PROVIDER", Buffer.alloc(0), SOURCE), /provider/i);
  assert.throws(() => auditJsonl("codex", "PRIVATE_CONTENT", SOURCE), /buffer/i);
  assert.throws(() => sourceFileHash(null), /path/i);
  await assert.rejects(discoverLogFiles("PRIVATE_HOME", "PRIVATE_PROVIDER"), /provider/i);
});

test("discovery recursively returns only sorted JSONL paths from the fixed roots", async (t) => {
  const root = await fixture(t);
  const grokLog = await put(root, ".grok/sessions/escaped-cwd/session-1/updates.jsonl");
  const expected = [
    { path: await put(root, ".codex/sessions/z.jsonl"), provider: "codex" },
    { path: await put(root, ".codex/sessions/2026/a.jsonl"), provider: "codex" },
    { path: await put(root, ".claude/projects/project/subagents/b.jsonl"), provider: "claude_code" },
    { path: grokLog, provider: "grok", meta: { session_id: "session-1" } }
  ].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  await put(root, ".codex/archived_sessions/private.jsonl");
  await put(root, ".claude/history.jsonl");
  await put(root, ".codex/sessions/ignore.JSONL");
  await put(root, ".codex/sessions/ignore.jsonl.tmp");
  await put(root, ".grok/sessions/escaped-cwd/session-1/chat_history.jsonl");
  await put(root, "unrelated/private.jsonl");
  const result = await discoverLogFiles(root);
  assert.deepEqual(result, { files: expected, warnings: [] });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_LOG_CONTENT/);
  assert.deepEqual((await discoverLogFiles(root, "codex")).files, expected.filter((f) => f.provider === "codex"));
  assert.deepEqual((await discoverLogFiles(root, "grok")).files, expected.filter((f) => f.provider === "grok"));
  assert.deepEqual(await discoverLogFiles(root, "claude"), await discoverLogFiles(root, "claude_code"));
});

test("Hermes discovery only accepts an absolute, existing database override", async (t) => {
  const root = await fixture(t);
  const db = await put(root, "hermes/state.db");
  const found = await discoverLogFiles(root, "hermes", { hermesDbPath: db });
  assert.deepEqual(found.files, [{ path: db, provider: "hermes", kind: "hermes" }]);
  assert.deepEqual(found.warnings, []);
  for (const hermesDbPath of [undefined, "", "relative/state.db", path.join(root, "hermes", "absent.db")]) {
    const report = await discoverLogFiles(root, "hermes", { hermesDbPath });
    assert.deepEqual(report.files, []);
    assert.doesNotMatch(JSON.stringify(report), new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("discovery reports missing or invalid roots without exposing raw filesystem errors", async (t) => {
  const root = await fixture(t);
  const empty = await discoverLogFiles(root);
  assert.deepEqual(empty.files, []);
  assert.deepEqual(empty.warnings, [
    "Codex log discovery: log directory not found",
    "Claude Code log discovery: log directory not found",
    "Grok log discovery: log directory not found"
  ]);
  assert.doesNotMatch(JSON.stringify(empty.warnings), new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await put(root, ".codex/sessions");
  const invalid = await discoverLogFiles(root, "codex");
  assert.deepEqual(invalid.files, []);
  assert.ok(invalid.warnings.length > 0);
});

test("discovery never follows directory junctions, including fixed root ancestors", async (t) => {
  const root = await fixture(t);
  const outside = await fixture(t);
  await put(outside, "sessions/private.jsonl");
  await put(root, ".codex/sessions/valid.jsonl");
  await fs.mkdir(path.join(root, ".claude"), { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await fs.symlink(outside, path.join(root, ".codex/sessions/linked"), linkType);
  await fs.symlink(outside, path.join(root, ".claude/projects"), linkType);
  const report = await discoverLogFiles(root);
  assert.deepEqual(report.files.map((f) => f.path), [path.join(root, ".codex/sessions/valid.jsonl")]);
  const otherHome = await fixture(t);
  await fs.symlink(outside, path.join(otherHome, ".codex"), linkType);
  assert.deepEqual((await discoverLogFiles(otherHome, "codex")).files, []);
});

test("discovery skips file symlinks when the platform permits creating them", async (t) => {
  const root = await fixture(t);
  const target = await put(root, "outside.jsonl");
  await fs.mkdir(path.join(root, ".codex/sessions"), { recursive: true });
  try {
    await fs.symlink(target, path.join(root, ".codex/sessions/linked.jsonl"), "file");
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return t.skip("File symlink creation requires OS permission");
    throw error;
  }
  assert.deepEqual((await discoverLogFiles(root, "codex")).files, []);
});
