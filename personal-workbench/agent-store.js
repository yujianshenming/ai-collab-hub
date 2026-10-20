// ============ 对话会话存储（P1）：userData/agent-sessions/<id>.json ============
// 每会话一个 JSON；id 白名单防路径穿越；损坏文件不抛出（列表跳过）。
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const MAX_TITLE_LENGTH = 60;
const MAX_MESSAGES = 2000;
const VALID_ROLES = new Set(["system", "user", "assistant", "tool"]);
// F1：工具调用与技能字段的安全上限（与 llm-client 同一净化口径）
const TOOL_CALL_ID_PATTERN = /^[A-Za-z0-9_\-.:]{1,120}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_\-.]{1,64}$/;
const MAX_TOOL_CALLS = 32;
const MAX_SKILLS = 16;
const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9\-]{0,63}$/;
const SUBAGENT_RUN_ID_PATTERN = /^[A-Za-z0-9_-]{6,120}$/;
const SUBAGENT_PROFILE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

function newSessionId() {
  return crypto.randomBytes(8).toString("hex");
}

function cleanTitle(value) {
  return String(value || "").trim().slice(0, MAX_TITLE_LENGTH) || "新对话";
}

// F1：工具调用数组净化——非法条目丢弃（不整体拒绝），最多保留 32 条有效项
function normalizeToolCalls(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_TOOL_CALLS) break;
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const fn = item.function;
    const name = fn && typeof fn.name === "string" ? fn.name.trim() : "";
    const args = fn ? fn.arguments : undefined;
    if (!TOOL_CALL_ID_PATTERN.test(id) || !TOOL_NAME_PATTERN.test(name) || typeof args !== "string") continue;
    if (Buffer.byteLength(args, "utf8") > 64 * 1024) continue;
    out.push({ id, type: "function", function: { name, arguments: args } });
  }
  return out;
}

function normalizeMessage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const role = String(raw.role || "");
  if (!VALID_ROLES.has(role)) return null;
  const toolCallId = typeof raw.toolCallId === "string" ? raw.toolCallId.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const toolCalls = role === "assistant" ? normalizeToolCalls(raw.toolCalls) : [];
  return {
    id: String(raw.id || "").slice(0, 64) || newSessionId(),
    role,
    content: String(raw.content || "").slice(0, 512 * 1024),
    ...(raw.model ? { model: String(raw.model).slice(0, 120) } : {}),
    ...(raw.usage && typeof raw.usage === "object" ? { usage: raw.usage } : {}),
    ...(TOOL_CALL_ID_PATTERN.test(toolCallId) ? { toolCallId } : {}),
    ...(TOOL_NAME_PATTERN.test(name) ? { name } : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    createdAt: String(raw.createdAt || new Date().toISOString())
  };
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || "");
  if (!SESSION_ID_PATTERN.test(id)) return null;
  const messages = Array.isArray(raw.messages)
    ? raw.messages.map(normalizeMessage).filter(Boolean).slice(-MAX_MESSAGES)
    : [];

  // P3：上下文配置（默认 256k）
  let contextConfig = null;
  if (raw.contextConfig && typeof raw.contextConfig === "object") {
    const windowSize = Number(raw.contextConfig.windowSize);
    if ([128000, 256000, 512000, 1000000].includes(windowSize)) {
      contextConfig = { windowSize };
    }
  }

  // F1：会话挂载技能（kebab 名净化、去重、≤16）
  const skills = [];
  if (Array.isArray(raw.skills)) {
    for (const item of raw.skills) {
      if (skills.length >= MAX_SKILLS) break;
      const name = typeof item === "string" ? item.trim() : "";
      if (!SKILL_NAME_PATTERN.test(name) || skills.includes(name)) continue;
      skills.push(name);
    }
  }

  const kind = raw.kind === "subagent" ? "subagent" : "chat";
  let subagent = null;
  if (kind === "subagent") {
    const parentSessionId = String(raw.parentSessionId || "");
    const parentRunId = String(raw.parentRunId || "");
    const rootRunId = String(raw.rootRunId || "");
    const profile = String(raw.profile || "");
    const depth = Number(raw.depth);
    if (!SESSION_ID_PATTERN.test(parentSessionId)
      || !SUBAGENT_RUN_ID_PATTERN.test(parentRunId)
      || !SUBAGENT_RUN_ID_PATTERN.test(rootRunId)
      || !SUBAGENT_PROFILE_PATTERN.test(profile)
      || !Number.isSafeInteger(depth) || depth < 1 || depth > 8) return null;
    subagent = { kind, parentSessionId, parentRunId, rootRunId, profile, depth };
  }

  return {
    id,
    title: cleanTitle(raw.title),
    model: String(raw.model || "").slice(0, 120),
    messages,
    skills,
    ...(contextConfig ? { contextConfig } : {}),
    ...(subagent || { kind: "chat" }),
    createdAt: String(raw.createdAt || new Date().toISOString()),
    updatedAt: String(raw.updatedAt || new Date().toISOString())
  };
}

function createAgentStore({ baseDir }) {
  const dir = String(baseDir || "");
  if (!dir) throw new Error("agent-store: baseDir required");

  // 单调时间戳：同毫秒内连续创建/保存也能得到严格递增的 ISO 时间（列表排序稳定）
  let lastStamp = 0;
  function nextStamp() {
    const now = Date.now();
    lastStamp = now > lastStamp ? now : lastStamp + 1;
    return new Date(lastStamp).toISOString();
  }

  function sessionPath(id) {
    const clean = String(id || "");
    if (!SESSION_ID_PATTERN.test(clean)) return "";
    return path.join(dir, `${clean}.json`);
  }

  function createSession({ model = "" } = {}) {
    const now = nextStamp();
    const session = { id: newSessionId(), title: "新对话", model: String(model || "").slice(0, 120), messages: [], skills: [], kind: "chat", createdAt: now, updatedAt: now };
    saveSession(session);
    return session;
  }

  function createSubagentSession({ model = "", parentSessionId = "", parentRunId = "", rootRunId = "", profile = "", depth = 1 } = {}) {
    const candidate = {
      id: newSessionId(),
      title: `子代理：${String(profile || "任务").slice(0, 40)}`,
      model: String(model || "").slice(0, 120),
      messages: [],
      skills: [],
      kind: "subagent",
      parentSessionId: String(parentSessionId || ""),
      parentRunId: String(parentRunId || ""),
      rootRunId: String(rootRunId || ""),
      profile: String(profile || ""),
      depth,
      createdAt: nextStamp(),
      updatedAt: nextStamp()
    };
    return saveSession(candidate);
  }

  function saveSession(session) {
    const normalized = normalizeSession(session);
    if (!normalized) return null;
    normalized.updatedAt = nextStamp();
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(sessionPath(normalized.id), JSON.stringify(normalized, null, 2), "utf8");
      return normalized;
    } catch (error) {
      console.warn("保存会话失败:", error?.message || String(error));
      return null;
    }
  }

  function readSession(id) {
    const file = sessionPath(id);
    if (!file) return null;
    try {
      return normalizeSession(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      return null;
    }
  }

  function listSessions() {
    let entries = [];
    try {
      entries = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    const sessions = [];
    for (const name of entries) {
      const id = name.slice(0, -5);
      if (!SESSION_ID_PATTERN.test(id)) continue;
      const session = readSession(id);
      if (!session || session.kind === "subagent") continue;
      sessions.push({
        id: session.id,
        title: session.title,
        model: session.model,
        messageCount: session.messages.length,
        updatedAt: session.updatedAt
      });
    }
    sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return sessions;
  }

  function listSubagentSessions({ parentRunId = "", rootRunId = "", includeFinished = true } = {}) {
    let entries = [];
    try { entries = fs.readdirSync(dir).filter((name) => name.endsWith(".json")); } catch { return []; }
    const sessions = [];
    for (const name of entries) {
      const id = name.slice(0, -5);
      if (!SESSION_ID_PATTERN.test(id)) continue;
      const session = readSession(id);
      if (!session || session.kind !== "subagent") continue;
      if (parentRunId && session.parentRunId !== String(parentRunId)) continue;
      if (rootRunId && session.rootRunId !== String(rootRunId)) continue;
      if (!includeFinished && session.status && ["completed", "failed", "cancelled", "timed_out"].includes(session.status)) continue;
      sessions.push({
        id: session.id,
        title: session.title,
        model: session.model,
        messageCount: session.messages.length,
        parentSessionId: session.parentSessionId,
        parentRunId: session.parentRunId,
        rootRunId: session.rootRunId,
        profile: session.profile,
        depth: session.depth,
        status: session.status || "created",
        updatedAt: session.updatedAt
      });
    }
    sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return sessions;
  }

  function deleteSession(id) {
    const file = sessionPath(id);
    if (!file) return false;
    try {
      fs.rmSync(file, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  function renameSession(id, title) {
    const session = readSession(id);
    if (!session) return null;
    session.title = cleanTitle(title);
    return saveSession(session);
  }

  return { createSession, createSubagentSession, saveSession, readSession, listSessions, listSubagentSessions, deleteSession, renameSession };
}

module.exports = { createAgentStore, SESSION_ID_PATTERN, newSessionId };
