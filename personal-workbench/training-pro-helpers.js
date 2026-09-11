// 能力训练 Pro WebSocket 的受控页面桥接契约。
// 页面侧只执行本文件生成的固定脚本；renderer 只能提交 allowlist command，不能注入任意 JavaScript。
"use strict";

const PRO_WS_URL = "wss://hike-teaching-center.polymas.com/ai-platform/ws/trainV2";
const PRO_BRIDGE_VERSION = "2026-07-31-workbench-pro-ws-v1";
const PRO_HEARTBEAT_INTERVAL_MS = 30000;
const MAX_PRO_SESSION_ID_LENGTH = 128;
const MAX_PRO_TEXT_LENGTH = 16000;
const MAX_PRO_EVENTS = 100;

function cleanText(value, maxLength) {
  const text = String(value ?? "").trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function normalizeProCommand(payload = {}, page = {}) {
  const source = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const command = cleanText(source.command, 32);
  if (!["install", "connect", "sendUserInput", "close", "poll"].includes(command)) {
    return { ok: false, error: "不支持的 Pro 页面命令" };
  }
  if (command === "install" || command === "poll") return { ok: true, command };
  const pageTaskId = cleanText(page.trainTaskId, 256);
  const sessionId = cleanText(source.sessionId, MAX_PRO_SESSION_ID_LENGTH);
  if (!sessionId || !pageTaskId) return { ok: false, error: "缺少 Pro 训练任务或会话 ID" };
  if (command === "connect") {
    const taskId = cleanText(source.taskId, 256);
    if (!taskId || taskId !== pageTaskId) return { ok: false, error: "Pro 任务 ID 与当前页面不一致" };
    return { ok: true, command, taskId, sessionId };
  }
  if (command === "sendUserInput") {
    const text = cleanText(source.text, MAX_PRO_TEXT_LENGTH);
    if (!text) return { ok: false, error: "Pro 训练回答不能为空" };
    return { ok: true, command, sessionId, text };
  }
  return { ok: true, command, sessionId };
}

function buildProInstallScript() {
  return `(() => {
    const VERSION = ${JSON.stringify(PRO_BRIDGE_VERSION)};
    const WS_URL = ${JSON.stringify(PRO_WS_URL)};
    const HEARTBEAT_MS = ${PRO_HEARTBEAT_INTERVAL_MS};
    const MAX_EVENTS = ${MAX_PRO_EVENTS};
    const MAX_TEXT = ${MAX_PRO_TEXT_LENGTH};
    const existing = window.__workbenchNativeProBridge;
    if (existing && existing.version === VERSION) return { ok: true, reused: true };

    const sockets = new Map();
    const events = [];
    const clip = (value, max = MAX_TEXT) => {
      const text = String(value ?? '');
      return text.length > max ? text.slice(0, max) : text;
    };
    const emit = (event) => {
      if (!event || !event.kind) return;
      events.push({
        kind: clip(event.kind, 32),
        sessionId: clip(event.sessionId, 128),
        stepId: clip(event.stepId, 256),
        content: clip(event.content),
        message: clip(event.message, 1000)
      });
      while (events.length > MAX_EVENTS) events.shift();
    };
    const sendJson = (socket, message) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const findExistingWsParams = (taskId) => {
      for (const entry of performance.getEntriesByType('resource').slice().reverse()) {
        const name = entry?.name;
        if (!name || !name.includes('/ai-platform/ws/trainV2')) continue;
        try {
          const url = new URL(name);
          if (url.searchParams.get('taskId') !== taskId) continue;
          const userId = url.searchParams.get('userId') || '';
          const sessionId = url.searchParams.get('sessionId') || '';
          if (userId || sessionId) return { userId, sessionId };
        } catch {}
      }
      return null;
    };
    const findStorageUserId = () => {
      const hints = ['userId', 'userNid', 'loginId', 'studentId', 'nid'];
      const stores = [window.localStorage, window.sessionStorage];
      const seen = new Set();
      const findInValue = (value, depth = 0) => {
        if (depth > 5 || value == null) return '';
        if (typeof value === 'string') {
          if (/^[A-Za-z0-9_-]{8,64}$/.test(value)) return value;
          try { return findInValue(JSON.parse(value), depth + 1); } catch { return ''; }
        }
        if (typeof value === 'number') return String(value);
        if (typeof value !== 'object' || seen.has(value)) return '';
        seen.add(value);
        for (const hint of hints) {
          const direct = value[hint];
          if (typeof direct === 'string' && direct.trim()) return direct.trim();
          if (typeof direct === 'number') return String(direct);
        }
        for (const child of Object.values(value)) {
          const found = findInValue(child, depth + 1);
          if (found) return found;
        }
        return '';
      };
      for (const store of stores) {
        for (let index = 0; index < store.length; index += 1) {
          const key = store.key(index) || '';
          const value = store.getItem(key) || '';
          if (hints.some((hint) => key.toLowerCase().includes(hint.toLowerCase()))
            && /^[A-Za-z0-9_-]{8,64}$/.test(value)) return value;
          const found = findInValue(value);
          if (found) return found;
        }
      }
      return '';
    };
    const closeSession = (sessionId) => {
      const record = sockets.get(sessionId);
      if (!record) return;
      if (record.heartbeat) window.clearInterval(record.heartbeat);
      if (record.socket.readyState <= WebSocket.OPEN) record.socket.close();
      sockets.delete(sessionId);
    };
    const handleRaw = (sessionId, raw) => {
      if (typeof raw !== 'string' || raw.length > 512 * 1024) return;
      let message;
      try { message = JSON.parse(raw); } catch { return; }
      const payload = message?.payload || {};
      if (message?.event === 'nextStep') {
        const stepId = String(payload.nextStepId || payload.stepId || '').trim();
        if (stepId) {
          emit({ kind: 'step', sessionId, stepId });
          const record = sockets.get(sessionId);
          if (record) sendJson(record.socket, { event: 'stepStart', payload: { stepId } });
        }
        return;
      }
      if (message?.event === 'botAnswer') {
        const content = payload.content || payload.text || payload.answer || '';
        const record = sockets.get(sessionId);
        if (record) record.assistantBuffer += clip(content);
        return;
      }
      if (message?.event === 'botAnswerEnd') {
        const record = sockets.get(sessionId);
        const content = clip(record?.assistantBuffer || payload.content || payload.text || payload.answer || '');
        if (record) record.assistantBuffer = '';
        if (content.trim()) emit({ kind: 'assistant', sessionId, content });
        return;
      }
      if (message?.event === 'stepEnd') {
        const record = sockets.get(sessionId);
        if (record) record.assistantBuffer = '';
        emit({ kind: 'stepEnd', sessionId });
        return;
      }
      if (message?.event === 'scriptEnd') emit({ kind: 'end', sessionId });
    };
    const command = (payload = {}) => {
      const type = String(payload.command || '');
      const sessionId = String(payload.sessionId || '');
      if (type === 'install') return { ok: true, installed: true };
      if (type === 'poll') return { ok: true, events: events.splice(0, events.length) };
      if (!sessionId) return { ok: false, error: '缺少 Pro 会话 ID' };
      if (type === 'connect') {
        closeSession(sessionId);
        const taskId = String(payload.taskId || '');
        const existingParams = findExistingWsParams(taskId);
        const userId = existingParams?.userId || findStorageUserId();
        const actualSessionId = existingParams?.sessionId || sessionId;
        const url = new URL(WS_URL);
        url.searchParams.set('taskId', taskId);
        url.searchParams.set('userId', userId);
        url.searchParams.set('sessionId', actualSessionId);
        emit({ kind: 'params', sessionId });
        const socket = new WebSocket(url.toString());
        const record = { socket, heartbeat: null, assistantBuffer: '' };
        sockets.set(sessionId, record);
        socket.addEventListener('open', () => {
          emit({ kind: 'open', sessionId });
          sendJson(socket, { event: 'scriptStart' });
          record.heartbeat = window.setInterval(() => sendJson(socket, { event: 'heartBeat', payload: {} }), HEARTBEAT_MS);
        });
        socket.addEventListener('message', (event) => handleRaw(sessionId, event.data));
        socket.addEventListener('error', () => emit({ kind: 'error', sessionId, message: '能力训练 Pro WebSocket 连接失败' }));
        socket.addEventListener('close', (event) => {
          if (record.heartbeat) window.clearInterval(record.heartbeat);
          sockets.delete(sessionId);
          emit({ kind: 'close', sessionId, message: '能力训练 Pro WebSocket 已断开' });
        });
        return { ok: true, connected: true };
      }
      const record = sockets.get(sessionId);
      if (!record) return { ok: false, error: '能力训练 Pro 页面通道未连接' };
      if (type === 'sendUserInput') {
        const text = clip(payload.text);
        sendJson(record.socket, { event: 'userTextInput', payload: { text } });
        sendJson(record.socket, { event: 'continueCurrentStep' });
        return { ok: true, sent: true };
      }
      if (type === 'close') {
        closeSession(sessionId);
        return { ok: true, closed: true };
      }
      return { ok: false, error: '不支持的 Pro 页面命令' };
    };
    window.__workbenchNativeProBridge = { version: VERSION, command };
    return { ok: true, installed: true };
  })()`;
}

function buildProCommandScript(command) {
  return `(() => window.__workbenchNativeProBridge?.command(${JSON.stringify(command)}) || { ok: false, error: "Pro 页面桥接尚未安装" })()`;
}

function buildProPollScript() {
  return "(() => window.__workbenchNativeProBridge?.command({ command: 'poll' }) || { ok: false, error: 'Pro 页面桥接尚未安装', events: [] })()";
}

module.exports = {
  PRO_WS_URL,
  PRO_BRIDGE_VERSION,
  PRO_HEARTBEAT_INTERVAL_MS,
  MAX_PRO_SESSION_ID_LENGTH,
  MAX_PRO_TEXT_LENGTH,
  normalizeProCommand,
  buildProInstallScript,
  buildProCommandScript,
  buildProPollScript
};
