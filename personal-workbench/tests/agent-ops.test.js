const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createAgentAuditLog } = require("../agent-audit-log.js");
const { createAgentSearch } = require("../agent-search.js");

function makeAudit() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-audit-test-"));
  let time = 1700000000000;
  return {
    baseDir,
    audit: createAgentAuditLog({ baseDir, maxBytes: 64 * 1024, now: () => time++ })
  };
}

test("Audit log 对 args/output 脱敏、截断并记录工具调用", () => {
  const { audit } = makeAudit();
  const result = audit.append({
    rootRunId: "root-1",
    runId: "run-1",
    source: "chat",
    toolName: "execute_command",
    args: { token: "Bearer secret-value", password: "pw", command: "node --version" },
    outcome: { ok: true, output: "visible" },
    provider: "builtin"
  });
  assert.equal(result.ok, true);
  const rows = audit.query({ rootRunId: "root-1" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].args.token, "[REDACTED]");
  assert.equal(rows[0].args.password, "[REDACTED]");
  assert.equal(rows[0].outcome.output, "visible");
  assert.equal(JSON.stringify(rows).includes("secret-value"), false);
});

test("Audit log 跳过坏 JSONL，并按 root/session/tool 限制查询和导出", () => {
  const { baseDir, audit } = makeAudit();
  audit.append({ rootRunId: "root-1", runId: "run-1", sessionId: "session-1", toolName: "read_file", args: { path: "a.txt" } });
  audit.append({ rootRunId: "root-2", runId: "run-2", sessionId: "session-2", toolName: "write_file", args: { path: "b.txt" } });
  const file = path.join(baseDir, "agent-audit", "events.jsonl");
  fs.appendFileSync(file, "{坏 JSON}\n", "utf8");
  assert.equal(audit.query({ rootRunId: "root-1", sessionId: "session-1", toolName: "read_file", limit: 1 }).length, 1);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agent-audit-export-"));
  const exported = audit.exportTimeline({ rootRunId: "root-1", targetDir: target });
  assert.equal(exported.ok, true);
  assert.equal(fs.readFileSync(exported.path, "utf8").includes("b.txt"), false);
});

test("Search 聚合会话、Skill 和子代理，返回 kind/id/title 且有上限", async () => {
  const store = {
    listSessions: () => [{ id: "session-1", title: "Architecture chat", model: "model", messageCount: 1, updatedAt: "2026-01-01" }],
    readSession: (id) => id === "session-1" ? { id, title: "Architecture chat", messages: [{ role: "user", content: "analyze renderer boundary" }] } : null,
    listSubagentSessions: () => [{ id: "child-1", title: "Research renderer", profile: "researcher", status: "completed", updatedAt: "2026-01-01" }]
  };
  const search = createAgentSearch({
    store,
    skillLoader: { listAvailableSkills: async () => [{ name: "architecture", description: "renderer architecture", version: "1" }] },
    subagentManager: { list: () => [{ childRunId: "child-1", childSessionId: "child-session", task: "analyze renderer", summary: "renderer boundary", status: "completed" }] }
  });
  const result = await search.query({ query: "renderer", kinds: ["session", "skill", "subagent"], limit: 10 });
  assert.deepEqual(result.map((item) => item.kind).sort(), ["session", "skill", "subagent"]);
  assert.ok(result.every((item) => item.id && item.title));
  assert.equal((await search.query({ query: "renderer", limit: 1 })).length, 1);
});

test("Search diagnostics 返回脱敏运行、provider、审批和预算计数", () => {
  const search = createAgentSearch({
    store: { listSessions: () => [{ id: "s1" }, { id: "s2" }], listSubagentSessions: () => [{ id: "c1" }] },
    providers: () => [{ id: "p1" }, { id: "p2" }],
    pendingApprovals: () => [{ id: "approval-1" }],
    budgets: () => [{ rootRunId: "root-1", totalTokens: 5 }],
    activeRuns: () => [{ runId: "run-1" }]
  });
  assert.deepEqual(search.diagnostics(), { sessions: 2, subagents: 1, providers: 2, pendingApprovals: 1, activeRuns: 1, budgets: 1 });
});

// D5 实测缺陷：query 用 `.map(sanitize)` 把数组下标当成 sanitize 的 depth 参数传了进去，
// 于是第 7 条（下标 6）起 depth>6 命中递归保护，整行被替换成字符串 "[TRUNCATED]"。
// 实测 37 行审计里有 30 行退化成字符串，delegate_task 等关键留痕在导出时间线中彻底不可见。
test("query/exportTimeline 必须保留第 7 条之后的完整行，不受数组下标影响", () => {
  const { audit, baseDir } = makeAudit();
  for (let index = 0; index < 12; index += 1) {
    audit.append({
      rootRunId: "root-depth",
      runId: "run-depth",
      source: "chat",
      toolName: index === 10 ? "delegate_task" : "read_file",
      args: { path: `file-${index}.js` },
      outcome: { ok: true, output: "ok" },
      provider: "builtin"
    });
  }
  const rows = audit.query({ rootRunId: "root-depth", limit: 500 });
  assert.equal(rows.length, 12);
  rows.forEach((row, index) => {
    assert.equal(typeof row, "object", `第 ${index} 行退化成了 ${JSON.stringify(row)}`);
    assert.equal(typeof row.toolName, "string", `第 ${index} 行丢失 toolName`);
  });
  assert.ok(rows.some((row) => row.toolName === "delegate_task"), "下标靠后的 delegate_task 必须仍可追溯");

  const exportDir = path.join(baseDir, "export");
  const exported = audit.exportTimeline({ rootRunId: "root-depth", targetDir: exportDir });
  assert.equal(exported.ok, true);
  const timeline = JSON.parse(fs.readFileSync(exported.path, "utf8"));
  const toolNames = new Set(timeline.events.map((item) => item.toolName));
  assert.ok(toolNames.has("delegate_task"), "导出时间线必须含靠后的 delegate_task");
  assert.ok(!timeline.events.includes("[TRUNCATED]"), "导出时间线不得出现整行被截断成字符串的行");
});
