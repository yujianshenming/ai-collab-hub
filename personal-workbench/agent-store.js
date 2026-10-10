// ============ 对话会话存储（P1）：userData/agent-sessions/<id>.json ============
// 每会话一个 JSON；id 白名单防路径穿越；损坏文件不抛出（列表跳过）。
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const MAX_TITLE_LENGTH = 60;
const MAX_MESSAGES = 2000;
const VALID_ROLES = new Set(["system", "user", "assistant"]);

function newSessionId() {
  return crypto.randomBytes(8).toString("hex");
}

function cleanTitle(value) {
  return String(value || "").trim().slice(0, MAX_TITLE_LENGTH) || "新对话";
}

function normalizeMessage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const role = String(raw.role || "");
  if (!VALID_ROLES.has(role)) return null;
  return {
    id: String(raw.id || "").slice(0, 64) || newSessionId(),
    role,
    content: String(raw.content || "").slice(0, 512 * 1024),
    ...(raw.model ? { model: String(raw.model).slice(0, 120) } : {}),
    ...(raw.usage && typeof raw.usage === "object" ? { usage: raw.usage } : {}),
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
  return {
    id,
    title: cleanTitle(raw.title),
    model: String(raw.model || "").slice(0, 120),
    messages,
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
    const session = { id: newSessionId(), title: "新对话", model: String(model || "").slice(0, 120), messages: [], createdAt: now, updatedAt: now };
    saveSession(session);
    return session;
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
      if (!session) continue;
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

  return { createSession, saveSession, readSession, listSessions, deleteSession, renameSession };
}

module.exports = { createAgentStore, SESSION_ID_PATTERN, newSessionId };
