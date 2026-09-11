const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = require("../training-pro-helpers.js");

const page = { trainTaskId: "task-pro" };

test("Pro 页面命令只接受固定 allowlist 并绑定当前 taskId", () => {
  assert.deepEqual(helpers.normalizeProCommand({ command: "install" }, page), { ok: true, command: "install" });
  assert.deepEqual(helpers.normalizeProCommand({ command: "poll" }, page), { ok: true, command: "poll" });
  assert.equal(helpers.normalizeProCommand({ command: "connect", taskId: "other", sessionId: "s" }, page).ok, false);
  assert.equal(helpers.normalizeProCommand({ command: "runJavaScript", script: "alert(1)" }, page).ok, false);
  assert.equal(helpers.normalizeProCommand({ command: "sendUserInput", sessionId: "s", text: " " }, page).ok, false);
  const connect = helpers.normalizeProCommand({ command: "connect", taskId: "task-pro", sessionId: "s" }, page);
  assert.deepEqual(connect, { ok: true, command: "connect", taskId: "task-pro", sessionId: "s" });
});

test("Pro 页面脚本固定 WebSocket origin，不接受 renderer 提供的脚本", () => {
  const install = helpers.buildProInstallScript();
  const command = helpers.buildProCommandScript({ command: "sendUserInput", sessionId: "s", text: "回答" });
  const poll = helpers.buildProPollScript();
  assert.match(install, new RegExp(helpers.PRO_WS_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(install, /__workbenchNativeProBridge/);
  assert.match(install, /scriptStart/);
  assert.doesNotMatch(install, /payload\.script|executeJavaScript/);
  assert.match(command, /sendUserInput/);
  assert.match(command, /回答/);
  assert.match(poll, /command\(\{ command: 'poll' \}\)/);
});
