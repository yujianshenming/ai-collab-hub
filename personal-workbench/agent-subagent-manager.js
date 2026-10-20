// 受控子代理生命周期管理：独立 session/run、资源边界、持久化与取消级联。
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{6,120}$/;
const ACTIVE_STATUSES = new Set(["queued", "running", "awaiting_approval", "paused"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "timed_out"]);
const MAX_TASK_BYTES = 32 * 1024;
const MAX_RECORD_BYTES = 512 * 1024;

function newRunId() {
  return crypto.randomBytes(8).toString("hex");
}

function truncateUtf8(value, maxBytes) {
  const text = String(value ?? "");
  const limit = Number(maxBytes);
  if (!text || !Number.isSafeInteger(limit) || limit <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  return Buffer.from(text, "utf8").subarray(0, limit).toString("utf8").replace(/�+$/, "");
}

function clone(value) {
  return value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : value;
}

function createSubagentManager({
  baseDir,
  store,
  createRuntime,
  getProfile,
  getModel,
  emit = () => {},
  now = Date.now,
  maxRootConcurrent = 4,
  maxRootTokens = 256000
} = {}) {
  if (!baseDir || !store || typeof createRuntime !== "function") throw new Error("subagent manager dependencies required");
  const recordDir = path.join(String(baseDir), "agent-subagents");
  const records = new Map();
  const runtimes = new Map();
  const waiters = new Map();
  const timers = new Map();
  let stopping = false;

  function stamp() {
    return new Date(typeof now === "function" ? now() : Date.now()).toISOString();
  }

  function recordPath(childRunId) {
    if (!RUN_ID_PATTERN.test(String(childRunId || ""))) return "";
    return path.join(recordDir, `${childRunId}.json`);
  }

  function persist(record) {
    const file = recordPath(record.childRunId);
    if (!file) return false;
    try {
      fs.mkdirSync(recordDir, { recursive: true });
      const content = JSON.stringify(record);
      if (Buffer.byteLength(content, "utf8") > MAX_RECORD_BYTES) return false;
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(temporary, content, "utf8");
      fs.renameSync(temporary, file);
      return true;
    } catch {
      return false;
    }
  }

  function publicRecord(record) {
    return clone(record);
  }

  function notify(event, record) {
    const payload = {
      ...event,
      rootRunId: record.rootRunId,
      parentRunId: record.parentRunId,
      childRunId: record.childRunId,
      childSessionId: record.childSessionId,
      depth: record.depth,
      profile: record.profile
    };
    try { emit(payload); } catch { /* 渲染窗口关闭不改变 child 状态。 */ }
  }

  function settle(record) {
    const entries = waiters.get(record.childRunId) || [];
    waiters.delete(record.childRunId);
    for (const resolve of entries) {
      try { resolve(publicRecord(record)); } catch { /* 单个等待者不应影响其他等待者。 */ }
    }
  }

  function clearTimer(childRunId) {
    const timer = timers.get(childRunId);
    if (timer) clearTimeout(timer);
    timers.delete(childRunId);
  }

  function update(record, patch, event = null) {
    Object.assign(record, patch);
    if (TERMINAL_STATUSES.has(record.status)) {
      record.finishedAt = record.finishedAt || stamp();
      clearTimer(record.childRunId);
      settle(record);
    }
    persist(record);
    if (event) notify(event, record);
  }

  function finishFromEvent(record, event) {
    if (TERMINAL_STATUSES.has(record.status)) return;
    const type = String(event?.type || "");
    if (type === "run-started") {
      update(record, { status: "running", startedAt: record.startedAt || stamp() }, event);
      return;
    }
    if (type === "approval-request" || type === "tool-call-awaiting-approval") {
      update(record, { status: "awaiting_approval" }, event);
      return;
    }
    if (type === "run-paused") {
      update(record, { status: "paused" }, event);
      return;
    }
    if (type === "content-delta") {
      record.summary = `${record.summary || ""}${String(event.text || "")}`;
      record.summary = truncateUtf8(record.summary, record.maxResultBytes);
      persist(record);
      notify(event, record);
      return;
    }
    if (type === "run-usage") {
      const usage = event.usage && typeof event.usage === "object" ? event.usage : {};
      record.usage = {
        promptTokens: Number(usage.promptTokens) || 0,
        completionTokens: Number(usage.completionTokens) || 0,
        totalTokens: Number(usage.totalTokens) || 0
      };
      record.totalTokens = (record.totalTokens || 0) + record.usage.totalTokens;
      persist(record);
      notify(event, record);
      return;
    }
    if (type === "run-finished") {
      const message = event.message && typeof event.message === "object" ? event.message : {};
      const summary = message.content !== undefined ? message.content : record.summary;
      update(record, {
        status: "completed",
        summary: truncateUtf8(summary, record.maxResultBytes),
        resultTruncated: Buffer.byteLength(String(summary || ""), "utf8") > record.maxResultBytes,
        error: ""
      }, event);
      return;
    }
    if (type === "run-error") {
      update(record, { status: "failed", error: String(event.error || "子代理运行失败") }, event);
      return;
    }
    if (type === "run-cancelled") {
      const timedOut = Boolean(record.timedOut);
      update(record, {
        status: timedOut ? "timed_out" : "cancelled",
        error: timedOut ? `子代理超时（${record.timeoutMs}ms）` : "子代理已取消"
      }, event);
      return;
    }
    notify(event, record);
  }

  function createChildRuntime(record) {
    const runtime = createRuntime({
      runId: record.childRunId,
      // 子 run 标识同时以 childRunId 暴露：工具执行侧（main.js 的子代理 tooling.execute）
      // 按 childRunId 写审计与预算，只给 runId 会让每条子代理留痕的 run 标识为空。
      childRunId: record.childRunId,
      sessionId: record.childSessionId,
      parentRunId: record.parentRunId,
      rootRunId: record.rootRunId,
      depth: record.depth,
      profile: record.profile,
      maxToolSteps: record.maxToolSteps,
      sendEvent: (event) => finishFromEvent(record, event)
    });
    if (!runtime || typeof runtime.startChat !== "function") throw new Error("子代理 runtime 不可用");
    return runtime;
  }

  function activeForRoot(rootRunId) {
    return [...records.values()].filter((record) => record.rootRunId === rootRunId && ACTIVE_STATUSES.has(record.status));
  }

  function spawn({ parentRunId = "", parentSessionId = "", rootRunId = "", depth = 1, profile = "", task = "", model = "" } = {}) {
    if (stopping) return { ok: false, error: "子代理管理器正在关闭" };
    const parent = String(parentRunId || "");
    const parentSession = String(parentSessionId || "");
    const root = String(rootRunId || parent || "");
    const cleanTask = String(task || "").trim();
    if (!RUN_ID_PATTERN.test(parent) || !RUN_ID_PATTERN.test(root)) return { ok: false, error: "父运行 ID 不合法" };
    if (!parentSession || !cleanTask) return { ok: false, error: "子代理任务不能为空" };
    if (Buffer.byteLength(cleanTask, "utf8") > MAX_TASK_BYTES) return { ok: false, error: "子代理任务超过大小上限" };
    const selected = typeof getProfile === "function" ? getProfile(profile) : null;
    if (!selected) return { ok: false, error: "未知的子代理 profile" };
    const cleanDepth = Number(depth);
    if (!Number.isSafeInteger(cleanDepth) || cleanDepth < 1 || cleanDepth > Number(selected.maxDepth || 1)) {
      return { ok: false, error: "超过子代理递归深度上限" };
    }
    const active = activeForRoot(root);
    if (active.length >= Math.min(Number(maxRootConcurrent) || 1, Number(selected.maxConcurrent) || 1)) {
      return { ok: false, error: "超过子代理并发上限" };
    }
    if (active.filter((item) => item.profile === String(profile)).length >= Number(selected.maxConcurrent || 1)) {
      return { ok: false, error: "超过该 profile 的并发上限" };
    }
    const childRunId = newRunId();
    const childSession = store.createSubagentSession({
      model: String(model || (typeof getModel === "function" ? getModel() : "") || "").slice(0, 120),
      parentSessionId: parentSession,
      parentRunId: parent,
      rootRunId: root,
      profile: String(profile),
      depth: cleanDepth
    });
    if (!childSession) return { ok: false, error: "无法创建子代理会话" };
    const record = {
      childRunId,
      childSessionId: childSession.id,
      parentRunId: parent,
      parentSessionId: parentSession,
      rootRunId: root,
      depth: cleanDepth,
      profile: String(profile),
      task: cleanTask,
      model: childSession.model,
      status: "queued",
      summary: "",
      error: "",
      resultTruncated: false,
      maxResultBytes: Number(selected.maxResultBytes) || 16 * 1024,
      maxToolSteps: Number(selected.maxToolSteps) || 8,
      timeoutMs: Number(selected.timeoutMs) || 120000,
      totalTokens: 0,
      startedAt: "",
      createdAt: stamp(),
      updatedAt: stamp()
    };
    records.set(childRunId, record);
    persist(record);
    notify({ type: "subagent-created", status: record.status, task: cleanTask.slice(0, 500) }, record);
    let runtime;
    try {
      runtime = createChildRuntime(record);
      runtimes.set(childRunId, runtime);
      update(record, { status: "running", startedAt: stamp() }, { type: "subagent-started" });
      timers.set(childRunId, setTimeout(() => {
        if (TERMINAL_STATUSES.has(record.status)) return;
        record.timedOut = true;
        record.error = `子代理超时（${record.timeoutMs}ms）`;
        persist(record);
        try { runtime.cancel(childRunId); } catch { /* runtime 自身可能已收口。 */ }
        if (!TERMINAL_STATUSES.has(record.status)) finishFromEvent(record, { type: "run-cancelled" });
      }, record.timeoutMs));
      Promise.resolve(runtime.startChat({
        sessionId: record.childSessionId,
        text: cleanTask,
        model: record.model,
        runId: record.childRunId,
        runContext: {
          source: "subagent",
          parentRunId: record.parentRunId,
          childRunId: record.childRunId,
          rootRunId: record.rootRunId,
          depth: record.depth,
          profile: record.profile
        }
      }))
        .catch((error) => finishFromEvent(record, { type: "run-error", error: String(error?.message || error) }));
    } catch (error) {
      update(record, { status: "failed", error: String(error?.message || error) }, { type: "run-error", error: String(error?.message || error) });
    }
    return { ok: true, childRunId, childSessionId: childSession.id };
  }

  function get(childRunId) {
    const record = records.get(String(childRunId || ""));
    return record ? publicRecord(record) : null;
  }

  function list({ parentRunId = "", rootRunId = "", status = "" } = {}) {
    return [...records.values()]
      .filter((record) => !parentRunId || record.parentRunId === String(parentRunId))
      .filter((record) => !rootRunId || record.rootRunId === String(rootRunId))
      .filter((record) => !status || record.status === String(status))
      .map(publicRecord);
  }

  function wait(childRunId, { signal } = {}) {
    const record = records.get(String(childRunId || ""));
    if (!record) return Promise.resolve({ ok: false, error: "子代理不存在" });
    if (TERMINAL_STATUSES.has(record.status)) return Promise.resolve(publicRecord(record));
    return new Promise((resolve) => {
      const key = record.childRunId;
      const entries = waiters.get(key) || [];
      entries.push(resolve);
      waiters.set(key, entries);
      if (signal) {
        const onAbort = () => {
          signal.removeEventListener("abort", onAbort);
          cancel(key);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  function cancel(childRunId) {
    const record = records.get(String(childRunId || ""));
    if (!record || TERMINAL_STATUSES.has(record.status)) return { ok: false, error: "子代理不存在或已结束" };
    record.status = "cancelled";
    record.error = "子代理已取消";
    record.cancelledAt = stamp();
    persist(record);
    clearTimer(record.childRunId);
    try { runtimes.get(record.childRunId)?.cancel(record.childRunId); } catch { /* 终止请求失败仍保留取消终态。 */ }
    notify({ type: "run-cancelled", error: record.error }, record);
    settle(record);
    return { ok: true };
  }

  function cancelChildren(parentRunId) {
    const parent = String(parentRunId || "");
    let count = 0;
    for (const record of [...records.values()]) {
      if (record.parentRunId === parent && ACTIVE_STATUSES.has(record.status)) {
        cancel(record.childRunId);
        count += 1;
        count += cancelChildren(record.childRunId).count;
      }
    }
    return { ok: true, count };
  }

  function loadRecords() {
    try {
      for (const name of fs.readdirSync(recordDir)) {
        if (!name.endsWith(".json")) continue;
        try {
          const record = JSON.parse(fs.readFileSync(path.join(recordDir, name), "utf8"));
          if (!record || !RUN_ID_PATTERN.test(String(record.childRunId || ""))) continue;
          records.set(record.childRunId, record);
        } catch { /* 坏记录留在目录中，不能阻止其他 child 恢复。 */ }
      }
    } catch { /* 首次运行还没有 child 目录。 */ }
  }

  function recoverInterrupted() {
    let recovered = 0;
    for (const record of records.values()) {
      if (!ACTIVE_STATUSES.has(record.status)) continue;
      record.status = "cancelled";
      record.error = "应用重启，子代理运行已中断";
      record.cancelledAt = record.cancelledAt || stamp();
      persist(record);
      recovered += 1;
    }
    return recovered;
  }

  async function shutdown() {
    stopping = true;
    for (const record of [...records.values()]) if (ACTIVE_STATUSES.has(record.status)) cancel(record.childRunId);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const runtime of runtimes.values()) {
      try { await runtime.shutdown?.(); } catch { /* 退出时尽力收口。 */ }
    }
  }

  loadRecords();
  recoverInterrupted();

  return { spawn, wait, get, list, cancel, cancelChildren, recoverInterrupted, shutdown };
}

module.exports = { createSubagentManager, truncateUtf8, ACTIVE_STATUSES, TERMINAL_STATUSES };
