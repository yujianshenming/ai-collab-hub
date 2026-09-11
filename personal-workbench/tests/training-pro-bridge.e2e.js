const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");
const {
  PRO_WS_URL,
  buildProInstallScript,
  buildProCommandScript,
  buildProPollScript
} = require("../training-pro-helpers.js");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("training-pro-bridge-e2e");

const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

(async () => {
  let app;
  let pageErrors = [];
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (error) => pageErrors.push(String(error?.message || error)));
    await page.waitForTimeout(500);

    const installScript = buildProInstallScript();
    const install = await page.evaluate((source) => {
      const previousWebSocket = window.WebSocket;
      const previousSetInterval = window.setInterval;
      const previousClearInterval = window.clearInterval;
      const sent = [];
      const sockets = [];
      class FakeWebSocket {
        static OPEN = 1;
        static CLOSED = 3;

        constructor(url) {
          this.url = String(url);
          this.readyState = 0;
          this.listeners = new Map();
          sockets.push(this);
        }

        addEventListener(type, listener) {
          const list = this.listeners.get(type) || [];
          list.push(listener);
          this.listeners.set(type, list);
        }

        emit(type, payload = {}) {
          for (const listener of this.listeners.get(type) || []) listener(payload);
        }

        open() {
          this.readyState = FakeWebSocket.OPEN;
          this.emit("open");
        }

        send(raw) {
          const message = JSON.parse(String(raw));
          sent.push(message);
          if (message.event !== "scriptStart") return;
          this.emit("message", {
            data: JSON.stringify({ event: "nextStep", payload: { nextStepId: "step-2" } })
          });
          this.emit("message", {
            data: JSON.stringify({ event: "botAnswer", payload: { content: "fake " } })
          });
          this.emit("message", {
            data: JSON.stringify({ event: "botAnswer", payload: { content: "assistant" } })
          });
          this.emit("message", { data: JSON.stringify({ event: "botAnswerEnd", payload: {} }) });
          this.emit("message", { data: JSON.stringify({ event: "stepEnd", payload: {} }) });
          this.emit("message", { data: JSON.stringify({ event: "scriptEnd", payload: {} }) });
        }

        close() {
          if (this.readyState === FakeWebSocket.CLOSED) return;
          this.readyState = FakeWebSocket.CLOSED;
          this.emit("close", { code: 1000 });
        }
      }

      for (const store of [window.localStorage, window.sessionStorage]) store.clear();
      window.localStorage.setItem("userId", "user-12345678");
      window.WebSocket = FakeWebSocket;
      window.setInterval = (callback) => {
        callback();
        return 1;
      };
      window.clearInterval = () => {};
      window.__personalWorkbenchProBridgeTest = {
        previousWebSocket,
        previousSetInterval,
        previousClearInterval,
        sent,
        sockets
      };
      return (0, eval)(source);
    }, installScript);
    record("Pro bridge installs in an Electron renderer", install?.ok === true && install?.installed === true, JSON.stringify(install));

    const reused = await page.evaluate((source) => (0, eval)(source), installScript);
    record("Pro bridge install is idempotent", reused?.ok === true && reused?.reused === true, JSON.stringify(reused));

    const connectScript = buildProCommandScript({
      command: "connect",
      taskId: "task-pro",
      sessionId: "session-pro"
    });
    const connected = await page.evaluate((source) => (0, eval)(source), connectScript);
    const socketState = await page.evaluate(() => {
      const state = window.__personalWorkbenchProBridgeTest;
      state.sockets[0]?.open();
      return {
        url: state.sockets[0]?.url || "",
        sent: state.sent
      };
    });
    record("Pro bridge connects with the fixed WSS and task/session parameters", connected?.ok === true
      && socketState.url.startsWith(`${PRO_WS_URL}?`)
      && socketState.url.includes("taskId=task-pro")
      && socketState.url.includes("userId=user-12345678")
      && socketState.url.includes("sessionId=session-pro"), JSON.stringify({ connected, url: socketState.url }));

    const pollScript = buildProPollScript();
    const events = await page.evaluate((source) => (0, eval)(source), pollScript);
    const kinds = (events?.events || []).map((event) => event.kind);
    record("Pro bridge polls open/step/assistant/end events", events?.ok === true
      && kinds.includes("params")
      && kinds.includes("open")
      && kinds.includes("step")
      && kinds.includes("assistant")
      && kinds.includes("stepEnd")
      && kinds.includes("end"), JSON.stringify(events));
    record("Pro bridge sends scriptStart and heartbeat", socketState.sent.some((message) => message.event === "scriptStart")
      && socketState.sent.some((message) => message.event === "heartBeat"), JSON.stringify(socketState.sent));

    const sendScript = buildProCommandScript({
      command: "sendUserInput",
      sessionId: "session-pro",
      text: "user answer"
    });
    const sent = await page.evaluate((source) => (0, eval)(source), sendScript);
    const sentMessages = await page.evaluate(() => window.__personalWorkbenchProBridgeTest.sent);
    record("Pro bridge forwards user input and continue command", sent?.ok === true
      && sentMessages.some((message) => message.event === "userTextInput" && message.payload?.text === "user answer")
      && sentMessages.some((message) => message.event === "continueCurrentStep"), JSON.stringify(sentMessages));

    const closeScript = buildProCommandScript({ command: "close", sessionId: "session-pro" });
    const closed = await page.evaluate((source) => (0, eval)(source), closeScript);
    const afterClose = await page.evaluate((source) => (0, eval)(source), pollScript);
    record("Pro bridge closes the session and reports close", closed?.ok === true && closed?.closed === true
      && afterClose?.events?.some((event) => event.kind === "close"), JSON.stringify({ closed, afterClose }));

    await page.evaluate(() => {
      const state = window.__personalWorkbenchProBridgeTest;
      if (!state) return;
      window.WebSocket = state.previousWebSocket;
      window.setInterval = state.previousSetInterval;
      window.clearInterval = state.previousClearInterval;
      delete window.__personalWorkbenchProBridgeTest;
    });
    record("Pro bridge runtime test has no renderer pageerror", pageErrors.length === 0, pageErrors.join(" | "));
  } catch (error) {
    record("training Pro bridge E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Training Pro bridge E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
