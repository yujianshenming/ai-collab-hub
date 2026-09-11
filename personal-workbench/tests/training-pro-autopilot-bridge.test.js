const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const bridge = require("../training-pro-autopilot-bridge.js");

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = String(url);
    this.readyState = FakeWebSocket.CONNECTING;
    this.listeners = new Map();
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  emit(type, payload = {}) {
    for (const listener of this.listeners.get(type) || []) listener(payload);
  }
  open() { this.readyState = FakeWebSocket.OPEN; this.emit("open"); }
  send(raw) { this.sent.push(JSON.parse(String(raw))); }
  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code, reason, wasClean: true });
  }
}

function createTarget() {
  FakeWebSocket.instances = [];
  return {
    location: {
      href: "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/course/ability-training-pro/create?trainTaskId=bzpYOLNNSt"
    },
    WebSocket: FakeWebSocket,
    performance: { getEntriesByType() { return []; } },
    addEventListener() {},
    setInterval() { return 0; },
    clearInterval() {}
  };
}

function envelope(type, connectionId = "c1", payload) {
  const value = {
    protocol: "polymas-pro-train-v2",
    version: 1,
    direction: "extension-to-page",
    connectionId,
    type
  };
  if (payload !== undefined) value.payload = payload;
  return value;
}

test("Pro 命令按页面路径识别，允许真实的非 PRO 前缀任务 ID", () => {
  const page = { trainTaskId: "bzpYOLNNSt" };
  assert.equal(bridge.parseProPageUrl("https://hike-teaching-center.polymas.com/tch-hike/ability-training-pro/create?trainTaskId=bzpYOLNNSt").ok, true);
  assert.deepEqual(bridge.normalizeProAutopilotCommand({
    command: "connect",
    connectionId: "c1",
    params: { taskId: "bzpYOLNNSt", userId: "u1", sessionId: "s1" }
  }, page), {
    ok: true,
    command: "connect",
    connectionId: "c1",
    params: { taskId: "bzpYOLNNSt", userId: "u1", sessionId: "s1" }
  });
  assert.equal(bridge.normalizeProAutopilotCommand({ command: "send", connectionId: "c1", data: JSON.stringify({ event: "runJavaScript" }) }, page).ok, false);
});

test("Pro 页面主动连接 cloudapi trainV2 并转发严格白名单消息", () => {
  const target = createTarget();
  assert.deepEqual(bridge.installProAutopilotBridge(target), { ok: true, installed: true });
  const api = target[bridge.PRO_BRIDGE_GLOBAL];
  const connected = api.command({
    command: "connect",
    connectionId: "c1",
    params: { taskId: "bzpYOLNNSt", userId: "u1", sessionId: "s1" }
  });
  const socket = FakeWebSocket.instances[0];
  assert.equal(connected.ok, true);
  assert.match(socket.url, /^wss:\/\/cloudapi\.polymas\.com\/ai-platform\/ws\/trainV2\?/);
  assert.match(socket.url, /taskId=bzpYOLNNSt/);
  socket.open();
  assert.equal(api.poll("c1").events[0].type, "OPEN");

  assert.equal(api.command({ command: "send", connectionId: "c1", data: JSON.stringify({ event: "scriptStart", payload: { connectType: "agentscope" } }) }).ok, true);
  assert.equal(api.command({ command: "send", connectionId: "c1", data: JSON.stringify({ event: "stepStart", payload: { stepId: "step-1" } }) }).ok, true);
  assert.equal(api.command({ command: "send", connectionId: "c1", data: JSON.stringify({ event: "userTextInput", payload: { text: "回答" } }) }).ok, true);
  assert.deepEqual(socket.sent, [
    { event: "scriptStart", payload: { connectType: "agentscope" } },
    { event: "stepStart", payload: { stepId: "step-1" } },
    { event: "userTextInput", payload: { text: "回答" } }
  ]);
});

test("Pro 页面桥优先采用当前任务已有 trainV2 的用户和会话参数", () => {
  const target = createTarget();
  target.performance.getEntriesByType = () => [{
    name: "wss://cloudapi.polymas.com/ai-platform/ws/trainV2?taskId=bzpYOLNNSt&userId=page-user&sessionId=page-session"
  }];
  bridge.installProAutopilotBridge(target);
  const api = target[bridge.PRO_BRIDGE_GLOBAL];
  api.command({
    command: "connect",
    connectionId: "c1",
    params: { taskId: "bzpYOLNNSt", userId: "fallback-user", sessionId: "fallback-session" }
  });
  assert.match(FakeWebSocket.instances[0].url, /userId=page-user/);
  assert.match(FakeWebSocket.instances[0].url, /sessionId=page-session/);
});

test("Pro 页面桥隔离连接 ID，拒绝任务错配并能关闭连接", () => {
  const target = createTarget();
  bridge.installProAutopilotBridge(target);
  const api = target[bridge.PRO_BRIDGE_GLOBAL];
  assert.equal(api.command({ command: "connect", connectionId: "bad", params: { taskId: "other", userId: "u1", sessionId: "s1" } }).ok, false);
  assert.equal(FakeWebSocket.instances.length, 0);
  api.command({ command: "connect", connectionId: "c1", params: { taskId: "bzpYOLNNSt", userId: "u1", sessionId: "s1" } });
  const socket = FakeWebSocket.instances[0];
  socket.open();
  const closed = api.command({ command: "close", connectionId: "c1", code: 1000, reason: "test" });
  assert.deepEqual(closed, { ok: true, closed: true });
  assert.equal(socket.readyState, FakeWebSocket.CLOSED);
  assert.equal(api.poll("c1").events.at(-1).type, "CLOSE");
});

test("单页路由切换时工作台桥立即结束旧任务连接", () => {
  const target = createTarget();
  bridge.installProAutopilotBridge(target);
  const api = target[bridge.PRO_BRIDGE_GLOBAL];
  api.command({
    command: "connect",
    connectionId: "c1",
    params: { taskId: "bzpYOLNNSt", userId: "u1", sessionId: "s1" }
  });
  const socket = FakeWebSocket.instances[0];
  socket.open();

  target.location.href = "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/course/ability-training-pro/create?trainTaskId=next-task";
  const result = api.command({
    command: "send",
    connectionId: "c1",
    data: JSON.stringify({ event: "heartBeat", payload: {} })
  });

  assert.deepEqual(result, { ok: false, error: "当前页面训练任务已发生变化" });
  assert.equal(socket.readyState, FakeWebSocket.CLOSED);
  assert.deepEqual(api.poll("c1").events.slice(-2).map(event => event.type), ["ERROR", "CLOSE"]);
});

test("工作台只给 Pro webview 安装固定 preload，并通过 V2 IPC 暴露受限命令", () => {
  const root = path.join(__dirname, "..");
  const renderer = fs.readFileSync(path.join(root, "renderer.js"), "utf8");
  const bridgeSource = fs.readFileSync(path.join(root, "training-pro-autopilot-bridge.js"), "utf8");
  const popup = fs.readFileSync(path.join(root, "preload-popup.js"), "utf8");
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
  assert.match(renderer, /webview\.preload\s*=\s*new URL\("\.\/training-pro-autopilot-bridge\.js", window\.location\.href\)\.href/);
  assert.match(bridgeSource, /contextBridge\.exposeInMainWorld/);
  assert.match(popup, /PRO_WORKBENCH_V2_COMMAND/);
  assert.match(main, /workbench:extension-pro-v2-command/);
  assert.match(main, /requireExtensionCapability\(event, "tabs"\)/);
  assert.match(main, /extensionCanAccessUrl/);
  assert.match(bridge.buildProAutopilotCommandScript({ command: "poll", connectionId: "c1" }), /bridge\.poll/);
  assert.doesNotMatch(bridge.buildProAutopilotCommandScript({ command: "send", connectionId: "c1", data: "x" }), /payload\.script|eval\(/);
});
