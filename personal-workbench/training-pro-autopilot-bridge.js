"use strict";

const PRO_PAGE_HOST = "hike-teaching-center.polymas.com";
const PRO_SOCKET_HOST = "cloudapi.polymas.com";
const PRO_SOCKET_PATH = "/ai-platform/ws/trainV2";
const PRO_SOCKET_BASE = `wss://${PRO_SOCKET_HOST}${PRO_SOCKET_PATH}`;
const PRO_BRIDGE_GLOBAL = "__workbenchProAutopilotBridgeV2";
const PRO_BRIDGE_VERSION = "2026-09-24-pro-autopilot-v3";
const PROTOCOL = "polymas-pro-train-v2";
const PROTOCOL_VERSION = 1;
const MAX_ID_LENGTH = 256;
const MAX_TEXT_LENGTH = 16000;
const MAX_MESSAGE_BYTES = 512 * 1024;
const MAX_EVENTS = 250;
const MAX_CLOSE_REASON_LENGTH = 123;
const TRAIN_V2_EVENTS = new Set([
  "scriptStart",
  "stepStart",
  "userTextInput",
  "continueCurrentStep",
  "skillAnswerStart",
  "skillAnswerEnd",
  "business_skill_close",
  "heartBeat"
]);

function cleanText(value, maxLength) {
  const text = String(value ?? "").trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function isSafeId(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= MAX_ID_LENGTH
    && /^[A-Za-z0-9._~-]+$/.test(value);
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSkillPayload(value, optional = false, depth = 0) {
  if (value === undefined) return optional;
  if (depth > 4) return false;
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return typeof value !== "string" || value.length <= MAX_TEXT_LENGTH;
  }
  if (Array.isArray(value)) return value.length <= 30 && value.every(item => isSkillPayload(item, false, depth + 1));
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length > 40 || keys.some(key => /token|cookie|authorization|password|secret|api.?key|jwt|credential/i.test(key))) return false;
  return keys.every(key => /^[A-Za-z0-9_.-]{1,100}$/.test(key) && isSkillPayload(value[key], false, depth + 1));
}

function parseProPageUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ""));
    const trainTaskId = cleanText(url.searchParams.get("trainTaskId") || url.searchParams.get("taskId"), MAX_ID_LENGTH);
    const isProPath = /\/ability-training-pro(?:\/|$)/i.test(url.pathname);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== PRO_PAGE_HOST || !isProPath || !isSafeId(trainTaskId)) {
      return { ok: false, error: "当前活动网页不是能力训练 Pro 页面" };
    }
    return { ok: true, url: url.toString(), trainTaskId };
  } catch {
    return { ok: false, error: "能力训练 Pro 页面 URL 无效" };
  }
}

function isAllowedTrainV2Payload(data) {
  if (typeof data !== "string" || new TextEncoder().encode(data).byteLength > MAX_MESSAGE_BYTES) return false;
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return false;
  }
  if (!isRecord(message)
    || Object.keys(message).some(key => !["event", "payload"].includes(key))
    || typeof message.event !== "string"
    || !TRAIN_V2_EVENTS.has(message.event)) return false;
  if (message.event === "scriptStart") {
    return message.payload === undefined
      || (isRecord(message.payload)
        && Object.keys(message.payload).every(key => key === "connectType")
        && message.payload.connectType === "agentscope");
  }
  if (message.event === "continueCurrentStep") return message.payload === undefined;
  if (message.event === "stepStart") {
    return isRecord(message.payload)
      && Object.keys(message.payload).every(key => key === "stepId")
      && isSafeId(message.payload.stepId);
  }
  if (message.event === "userTextInput") {
    return isRecord(message.payload)
      && Object.keys(message.payload).every(key => key === "text")
      && typeof message.payload.text === "string"
      && message.payload.text.trim().length > 0
      && message.payload.text.length <= MAX_TEXT_LENGTH;
  }
  if (message.event === "skillAnswerStart") return isSkillPayload(message.payload);
  if (message.event === "skillAnswerEnd") return isSkillPayload(message.payload, true);
  if (message.event === "business_skill_close") return isSkillPayload(message.payload, true);
  return message.payload === undefined
    || (isRecord(message.payload) && Object.keys(message.payload).length === 0);
}

function isInternalCommand(payload, page) {
  const source = isRecord(payload) ? payload : {};
  const command = cleanText(source.command, 32);
  const pageTaskId = cleanText(page?.trainTaskId, MAX_ID_LENGTH);
  if (!pageTaskId || !["status", "poll", "connect", "send", "close"].includes(command)) {
    return { ok: false, error: "不支持的 Pro 自动对话命令" };
  }
  if (command === "status") {
    const connectionId = source.connectionId === undefined ? "" : cleanText(source.connectionId, MAX_ID_LENGTH);
    if (connectionId && !isSafeId(connectionId)) return { ok: false, error: "连接 ID 无效" };
    return { ok: true, command, ...(connectionId ? { connectionId } : {}) };
  }
  const connectionId = cleanText(source.connectionId, MAX_ID_LENGTH);
  if (!isSafeId(connectionId)) return { ok: false, error: "命令缺少有效连接 ID" };
  if (command === "poll") return { ok: true, command, connectionId };
  if (command === "connect") {
    const params = isRecord(source.params) ? source.params : {};
    if (!isSafeId(params.taskId) || params.taskId !== pageTaskId) return { ok: false, error: "连接任务与当前页面不一致" };
    if (!isSafeId(params.userId) || !isSafeId(params.sessionId)) return { ok: false, error: "连接用户或会话参数无效" };
    return { ok: true, command, connectionId, params: { taskId: params.taskId, userId: params.userId, sessionId: params.sessionId } };
  }
  if (command === "send") {
    const data = source.data;
    if (!isAllowedTrainV2Payload(data)) return { ok: false, error: "不允许发送该 trainV2 消息" };
    return { ok: true, command, connectionId, data };
  }
  const code = source.code === undefined ? 1000 : source.code;
  const reason = source.reason === undefined ? "client close" : source.reason;
  if (!Number.isInteger(code) || (code !== 1000 && (code < 3000 || code > 4999))) return { ok: false, error: "关闭码无效" };
  if (typeof reason !== "string" || reason.length > MAX_CLOSE_REASON_LENGTH || /[\u0000-\u001f\u007f]/.test(reason)) return { ok: false, error: "关闭原因无效" };
  return { ok: true, command, connectionId, code, reason };
}

function normalizeProAutopilotCommand(payload = {}, page = {}) {
  return isInternalCommand(payload, page);
}

function buildProAutopilotCommandScript(command) {
  const serialized = JSON.stringify(command);
  return `(() => { const bridge = window.${PRO_BRIDGE_GLOBAL}; if (!bridge) return { ok: false, error: "Pro 页面桥未加载" }; return ${command.command === "poll" ? `bridge.poll(${JSON.stringify(command.connectionId)})` : command.command === "status" ? `bridge.status(${JSON.stringify(command.connectionId || "")})` : `bridge.command(${serialized})`}; })()`;
}

function installProAutopilotBridge(targetWindow) {
  const target = targetWindow;
  const page = parseProPageUrl(target?.location?.href);
  if (!page.ok) return { ok: false, inactive: true, error: page.error };
  if (target[PRO_BRIDGE_GLOBAL]?.version === PRO_BRIDGE_VERSION) return { ok: true, reused: true };
  if (target[PRO_BRIDGE_GLOBAL] && typeof target[PRO_BRIDGE_GLOBAL].dispose === "function") {
    try { target[PRO_BRIDGE_GLOBAL].dispose(); } catch {}
  }

  const NativeWebSocket = target.WebSocket;
  if (typeof NativeWebSocket !== "function") return { ok: false, error: "页面不支持 WebSocket" };

  const sockets = new Map();
  const eventQueues = new Map();
  let disposed = false;
  let currentPageTaskId = page.trainTaskId;
  let routeCheckTimer = null;

  const queueEvent = (connectionId, type, payload) => {
    const queue = eventQueues.get(connectionId) || [];
    const event = {
      protocol: PROTOCOL,
      version: PROTOCOL_VERSION,
      direction: "page-to-extension",
      connectionId,
      type
    };
    if (payload !== undefined) event.payload = payload;
    queue.push(event);
    while (queue.length > MAX_EVENTS) queue.shift();
    eventQueues.set(connectionId, queue);
  };

  const closeQuietly = (socket, code, reason) => {
    try { socket.close(code, reason); } catch {}
  };

  const closeAllConnections = reason => {
    for (const [connectionId, socket] of sockets) {
      sockets.delete(connectionId);
      closeQuietly(socket, 4000, reason);
      queueEvent(connectionId, "ERROR");
      queueEvent(connectionId, "CLOSE", { code: 4000, reason, wasClean: false });
    }
  };

  const syncPageTask = () => {
    const currentPage = parseProPageUrl(target.location?.href);
    const pageTaskId = currentPage.ok ? currentPage.trainTaskId : "";
    if (pageTaskId === currentPageTaskId) return;
    closeAllConnections(pageTaskId ? "当前页面训练任务已发生变化" : "当前页面不是能力训练 Pro 页面");
    currentPageTaskId = pageTaskId;
  };

  const startRouteWatcher = () => {
    if (routeCheckTimer !== null || typeof target.setInterval !== "function") return;
    routeCheckTimer = target.setInterval(syncPageTask, 500);
  };

  const stopRouteWatcher = () => {
    if (routeCheckTimer === null) return;
    if (typeof target.clearInterval === "function") target.clearInterval(routeCheckTimer);
    routeCheckTimer = null;
  };

  const attachSocket = (socket, connectionId) => {
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      if (sockets.get(connectionId) === socket) queueEvent(connectionId, "OPEN");
    });
    socket.addEventListener("message", event => {
      if (sockets.get(connectionId) !== socket) return;
      if (typeof event.data === "string") {
        if (new TextEncoder().encode(event.data).byteLength <= MAX_MESSAGE_BYTES) queueEvent(connectionId, "TEXT", { data: event.data });
        return;
      }
      const byteLength = Number(event.data?.byteLength);
      if (Number.isInteger(byteLength) && byteLength >= 0) queueEvent(connectionId, "BINARY", { byteLength });
    });
    socket.addEventListener("error", () => {
      if (sockets.get(connectionId) === socket) queueEvent(connectionId, "ERROR");
    });
    socket.addEventListener("close", event => {
      if (sockets.get(connectionId) !== socket) return;
      sockets.delete(connectionId);
      queueEvent(connectionId, "CLOSE", {
        code: Number.isInteger(event.code) ? event.code : 1006,
        reason: typeof event.reason === "string" ? event.reason.slice(0, MAX_CLOSE_REASON_LENGTH) : "",
        wasClean: event.wasClean === true
      });
    });
  };

  const resolveSocketParams = params => {
    let entries = [];
    try {
      entries = typeof target.performance?.getEntriesByType === "function"
        ? target.performance.getEntriesByType("resource")
        : [];
    } catch {
      entries = [];
    }

    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const name = entries[index]?.name;
      if (typeof name !== "string" || !name.includes(PRO_SOCKET_PATH)) continue;
      try {
        const url = new URL(name);
        if (url.protocol !== "wss:"
          || url.hostname.toLowerCase() !== PRO_SOCKET_HOST
          || url.pathname !== PRO_SOCKET_PATH
          || url.searchParams.get("taskId") !== params.taskId) continue;
        const resolved = { ...params };
        const userId = url.searchParams.get("userId") || "";
        const sessionId = url.searchParams.get("sessionId") || "";
        if (isSafeId(userId)) resolved.userId = userId;
        if (isSafeId(sessionId)) resolved.sessionId = sessionId;
        return resolved;
      } catch {
        // Keep scanning older resource entries.
      }
    }
    return params;
  };

  const command = (rawCommand = {}) => {
    if (disposed) return { ok: false, error: "Pro 页面桥已销毁" };
    const currentPage = parseProPageUrl(target.location?.href);
    if (!currentPage.ok) {
      closeAllConnections("当前页面不是能力训练 Pro 页面");
      currentPageTaskId = "";
      return currentPage;
    }
    if (currentPageTaskId !== currentPage.trainTaskId) {
      const hadConnection = sockets.has(rawCommand?.connectionId);
      closeAllConnections("当前页面训练任务已发生变化");
      currentPageTaskId = currentPage.trainTaskId;
      if (hadConnection) return { ok: false, error: "当前页面训练任务已发生变化" };
    }
    const normalized = normalizeProAutopilotCommand(rawCommand, currentPage);
    if (!normalized.ok) return normalized;
    if (normalized.command === "connect") {
      const old = sockets.get(normalized.connectionId);
      if (old) {
        sockets.delete(normalized.connectionId);
        closeQuietly(old, 1000, "replaced");
      }
      eventQueues.set(normalized.connectionId, []);
      try {
        const socketParams = resolveSocketParams(normalized.params);
        const query = new URLSearchParams(socketParams);
        const socket = new NativeWebSocket(`${PRO_SOCKET_BASE}?${query.toString()}`);
        sockets.set(normalized.connectionId, socket);
        startRouteWatcher();
        attachSocket(socket, normalized.connectionId);
        return { ok: true, state: socket.readyState, connectionId: normalized.connectionId };
      } catch {
        queueEvent(normalized.connectionId, "ERROR");
        queueEvent(normalized.connectionId, "CLOSE", { code: 4000, reason: "创建能力训练 Pro 实时通道失败", wasClean: false });
        return { ok: false, error: "创建能力训练 Pro 实时通道失败" };
      }
    }
    if (normalized.command === "send") {
      const socket = sockets.get(normalized.connectionId);
      if (!socket) return { ok: false, error: "能力训练 Pro 实时通道尚未连接" };
      if (socket.readyState !== NativeWebSocket.OPEN) return { ok: false, error: "能力训练 Pro 实时通道尚未打开" };
      try {
        socket.send(normalized.data);
        return { ok: true };
      } catch {
        queueEvent(normalized.connectionId, "ERROR");
        return { ok: false, error: "发送 trainV2 消息失败" };
      }
    }
    if (normalized.command === "close") {
      const socket = sockets.get(normalized.connectionId);
      sockets.delete(normalized.connectionId);
      if (socket) closeQuietly(socket, normalized.code, normalized.reason);
      queueEvent(normalized.connectionId, "CLOSE", { code: normalized.code, reason: normalized.reason, wasClean: true });
      return { ok: true, closed: true };
    }
    return { ok: false, error: "未知 Pro 页面命令" };
  };

  const poll = connectionId => {
    if (!isSafeId(connectionId)) return { ok: false, error: "连接 ID 无效" };
    syncPageTask();
    const events = eventQueues.get(connectionId) || [];
    eventQueues.set(connectionId, []);
    return { ok: true, events };
  };

  const status = connectionId => {
    const connection = connectionId ? sockets.get(connectionId) : null;
    return {
      ok: true,
      connected: Boolean(connection && connection.readyState === NativeWebSocket.OPEN),
      socketCount: sockets.size,
      trainTaskId: parseProPageUrl(target.location?.href).trainTaskId,
      ...(connectionId ? { connectionId } : {})
    };
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopRouteWatcher();
    currentPageTaskId = "";
    for (const socket of sockets.values()) closeQuietly(socket, 1000, "page bridge disposed");
    sockets.clear();
    eventQueues.clear();
  };

  target[PRO_BRIDGE_GLOBAL] = { version: PRO_BRIDGE_VERSION, command, poll, status, dispose };
  target.addEventListener?.("pagehide", dispose, { once: true });
  return { ok: true, installed: true };
}

function exposePreloadBridge(targetWindow) {
  if (typeof require !== "function" || typeof targetWindow === "undefined") return false;
  const bridge = targetWindow[PRO_BRIDGE_GLOBAL];
  if (!bridge) return false;
  try {
    const { contextBridge } = require("electron");
    if (typeof contextBridge?.exposeInMainWorld !== "function") return false;
    contextBridge.exposeInMainWorld(PRO_BRIDGE_GLOBAL, {
      version: bridge.version,
      command: payload => bridge.command(payload),
      poll: connectionId => bridge.poll(connectionId),
      status: connectionId => bridge.status(connectionId),
      dispose: () => bridge.dispose()
    });
    return true;
  } catch {
    return false;
  }
}

// Electron webview preloads are sandboxed and cannot require a sibling file.
// When this module is loaded directly as the preload, install the bridge in
// the isolated world and expose only its fixed API to the page world.
if (typeof window !== "undefined" && typeof require === "function") {
  installProAutopilotBridge(window);
  exposePreloadBridge(window);
}

const exported = {
  MAX_MESSAGE_BYTES,
  PRO_BRIDGE_GLOBAL,
  PRO_BRIDGE_VERSION,
  PRO_PAGE_HOST,
  PRO_SOCKET_BASE,
  PRO_SOCKET_HOST,
  PRO_SOCKET_PATH,
  buildProAutopilotCommandScript,
  installProAutopilotBridge,
  exposePreloadBridge,
  normalizeProAutopilotCommand,
  parseProPageUrl
};

if (typeof module !== "undefined" && module.exports) module.exports = exported;
