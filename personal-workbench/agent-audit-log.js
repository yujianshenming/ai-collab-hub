// Agent 工具与运行事件的脱敏 JSONL 审计记录。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MAX_STRING_BYTES = 4096;
const SENSITIVE_KEY = /(token|api[-_]?key|secret|password|authorization|credential|bearer|cookie)/i;

function truncate(value, maxBytes = MAX_STRING_BYTES) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8").replace(/�+$/, "");
}

function sanitize(value, depth = 0) {
  if (depth > 6) return "[TRUNCATED]";
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return truncate(value);
  if (Array.isArray(value)) return value.slice(0, 64).map((item) => sanitize(item, depth + 1));
  if (typeof value === "object") {
    const result = {};
    for (const [key, item] of Object.entries(value).slice(0, 128)) {
      result[String(key).slice(0, 120)] = SENSITIVE_KEY.test(key) ? "[REDACTED]" : sanitize(item, depth + 1);
    }
    return result;
  }
  return String(value).slice(0, 256);
}

function createAgentAuditLog({ baseDir, maxBytes = 8 * 1024 * 1024, now = Date.now } = {}) {
  const rootDir = path.join(String(baseDir || "."), "agent-audit");
  const filePath = path.join(rootDir, "events.jsonl");
  const maxFileBytes = Math.max(4096, Number(maxBytes) || 8 * 1024 * 1024);

  function append(event = {}) {
    const payload = {
      at: new Date(typeof now === "function" ? now() : Date.now()).toISOString(),
      ...sanitize(event)
    };
    const line = `${JSON.stringify(payload)}\n`;
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      const currentSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
      if (currentSize + Buffer.byteLength(line, "utf8") > maxFileBytes) return { ok: false, error: "审计日志超过大小上限" };
      fs.appendFileSync(filePath, line, "utf8");
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `审计日志写入失败：${String(error?.message || error)}` };
    }
  }

  function readRows() {
    let text;
    try { text = fs.readFileSync(filePath, "utf8"); } catch { return []; }
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === "object") rows.push(parsed);
      } catch {
        // 单行损坏不影响其余审计记录。
      }
    }
    return rows;
  }

  function query({ rootRunId = "", sessionId = "", toolName = "", limit = 100 } = {}) {
    const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));
    return readRows()
      .filter((row) => !rootRunId || row.rootRunId === String(rootRunId))
      .filter((row) => !sessionId || row.sessionId === String(sessionId))
      .filter((row) => !toolName || row.toolName === String(toolName))
      .slice(-maxItems)
      // 必须显式只传 value：`.map(sanitize)` 会把数组下标当成 depth 传入，
      // 使第 7 条起命中 depth>6 的递归保护，整行退化成 "[TRUNCATED]" 字符串。
      .map((row) => sanitize(row));
  }

  function exportTimeline({ rootRunId = "", targetDir } = {}) {
    const destination = typeof targetDir === "string" && targetDir.trim() ? path.resolve(targetDir) : "";
    if (!destination) return { ok: false, error: "导出目录不合法" };
    const rows = query({ rootRunId, limit: 500 });
    try {
      fs.mkdirSync(destination, { recursive: true });
      const safeId = String(rootRunId || "all").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "all";
      const target = path.join(destination, `agent-timeline-${safeId}.json`);
      fs.writeFileSync(target, JSON.stringify({ rootRunId: String(rootRunId || ""), events: rows }, null, 2), "utf8");
      return { ok: true, path: target, count: rows.length };
    } catch (error) {
      return { ok: false, error: `审计时间线导出失败：${String(error?.message || error)}` };
    }
  }

  return { append, query, exportTimeline, filePath };
}

module.exports = { createAgentAuditLog, sanitize, truncate };
