const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("training-assistant-e2e");

const checks = [];
const gateway = {
  requests: 0,
  auths: new Set(),
  llmAuths: new Set(),
  trainingAuths: new Set(),
  requestBodies: [],
  trainingCalls: []
};
let ordinaryRunCardCalls = 0;
let ordinaryChatCalls = 0;

const gatewayServer = http.createServer((req, res) => {
  if (req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>Training mock</title><main>Training mock</main>");
    return;
  }
  if (req.headers.authorization) {
    gateway.auths.add(req.headers.authorization);
    if (req.url === "/chat/completions") gateway.llmAuths.add(req.headers.authorization);
    else gateway.trainingAuths.add(req.headers.authorization);
  }
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    if (req.method === "POST" && req.url === "/chat/completions") {
      gateway.requests += 1;
      try { gateway.requestBodies.push(JSON.parse(body)); } catch {}
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "我会先梳理目标，再给出具体、可执行的回答。" } }] }));
      return;
    }
    let payload = {};
    try { payload = body ? JSON.parse(body) : {}; } catch {}
    if (req.method === "POST" && req.url.startsWith("/teacher-course/abilityTrain/")) {
      gateway.trainingCalls.push({ endpoint: req.url, payload });
      if (req.url === "/teacher-course/abilityTrain/queryScriptStepList") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [
          { stepId: "ordinary-start", stepDetailDTO: { nodeType: "SCRIPT_START", stepName: "开始" } },
          { stepId: "ordinary-step-1", stepDetailDTO: { nodeType: "SCRIPT_NODE", stepName: "第一阶段", stepOrder: 1 } },
          { stepId: "ordinary-step-2", stepDetailDTO: { nodeType: "SCRIPT_NODE", stepName: "第二阶段", stepOrder: 2 } },
          { stepId: "ordinary-end", stepDetailDTO: { nodeType: "SCRIPT_END", stepName: "结束", stepOrder: 3 } }
        ] }));
        return;
      }
      if (req.url === "/teacher-course/abilityTrain/queryScriptStepFlowList") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{
          scriptStepStartId: "ordinary-start",
          scriptStepEndId: "ordinary-step-1",
          isDefault: 1
        }] }));
        return;
      }
    }
    if (req.method === "POST" && req.url === "/ai-tools/trainRun/runCard") {
      gateway.trainingCalls.push({ endpoint: req.url, payload });
      ordinaryRunCardCalls += 1;
      const stepId = String(payload.stepId || "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: {
        sessionId: "ordinary-session",
        text: stepId === "ordinary-step-2" ? "第二阶段问题" : "第一阶段问题",
        needSkipStep: false
      } }));
      return;
    }
    if (req.method === "POST" && req.url === "/ai-tools/trainRun/chat") {
      gateway.trainingCalls.push({ endpoint: req.url, payload });
      ordinaryChatCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: ordinaryChatCalls === 1
        ? { text: "第一轮已收到", nextStepId: "ordinary-step-2" }
        : { text: "第二轮已收到", nextStepId: "defaultStepName" } }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end("{}");
  });
});

async function waitFor(predicate, timeoutMs = 10000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function createTab(page, name, url) {
  await page.locator("#add-tab-button").click();
  await page.locator("#tab-name").fill(name);
  await page.locator("#tab-url").fill(url);
  await page.locator('#tab-form button[type="submit"]').click();
  const id = await page.evaluate((tabName) => {
    const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
    return saved.find((tab) => tab.name === tabName)?.id || "";
  }, name);
  if (!id) throw new Error(`tab ${name} was not persisted`);
  await waitFor(async () => page.evaluate((tabId) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${tabId}"] .tab-webview`);
    try { return webview?.getURL?.() === webview?.src; } catch { return false; }
  }, id), 15000, `${name} webview`);
  return id;
}

async function webviewUrl(page, tabId) {
  return page.evaluate((id) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    try { return webview?.getURL?.() || ""; } catch { return ""; }
  }, tabId);
}

async function waitForWebviewUrl(page, tabId, expected) {
  await waitFor(async () => (await webviewUrl(page, tabId)) === expected, 15000, `${tabId} URL`);
}

async function navigateWebview(page, tabId, url) {
  await page.evaluate(({ id, targetUrl }) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    if (!webview?.loadURL) throw new Error(`webview ${id} is not ready`);
    void webview.loadURL(targetUrl).catch(() => {});
  }, { id: tabId, targetUrl: url });
  await waitForWebviewUrl(page, tabId, url);
}

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

function containsTrainingTaskId(value, taskId) {
  const raw = String(value || "");
  if (raw.includes(`trainTaskId=${taskId}`)) return true;
  try {
    return decodeURIComponent(raw).includes(`trainTaskId=${taskId}`);
  } catch {
    return false;
  }
}

(async () => {
  let app;
  try {
    await new Promise((resolve) => gatewayServer.listen(0, "127.0.0.1", resolve));
    process.env.PERSONAL_WORKBENCH_LLM_BASE_URL = `http://127.0.0.1:${gatewayServer.address().port}`;
    process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "training-e2e-key-not-real";
    process.env.PERSONAL_WORKBENCH_E2E = "1";
    process.env.PERSONAL_WORKBENCH_TRAINING_API_MOCK_URL = `http://127.0.0.1:${gatewayServer.address().port}`;
    process.env.PERSONAL_WORKBENCH_TRAINING_API_MOCK_AUTH = "training-e2e-cookie-not-real";
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);

    const mockOrigin = `http://127.0.0.1:${gatewayServer.address().port}`;
    const proUrl = `${mockOrigin}/ability-training-pro/course/course-7?trainTaskId=task-42&courseId=course-7`;
    const ordinaryUrl = `${mockOrigin}/ability-training/course/ordinary-course?trainTaskId=ordinary-task&courseId=ordinary-course`;
    const aiUrl = `${mockOrigin}/ability-training/course/course-8?trainTaskId=task-ai&courseId=course-8`;
    const proTabId = await createTab(page, "Training Pro mock", proUrl);
    await page.evaluate((tabId) => activateTab(tabId), proTabId);
    await page.locator("#nav-training-assistant").click();
    await page.locator("#training-context-refresh").click();
    await page.waitForTimeout(500);

    const state = await page.evaluate(() => ({
      viewVisible: !document.querySelector("#training-assistant-view")?.hidden
        && getComputedStyle(document.querySelector("#training-assistant-view")).display !== "none",
      taskId: document.querySelector("#training-task-id")?.textContent?.trim() || "",
      courseId: document.querySelector("#training-course-id")?.textContent?.trim() || "",
      kind: document.querySelector("#training-task-kind")?.textContent?.trim() || "",
      auth: document.querySelector("#training-auth-state")?.textContent?.trim() || "",
      stepButtonDisabled: Boolean(document.querySelector("#training-step-refresh")?.disabled),
      injectionDisabled: Boolean(document.querySelector("#training-injection-preview-run")?.disabled),
      status: document.querySelector("#training-context-status")?.textContent?.trim() || ""
    }));
    record("训练助手能从活动页面识别 task/course/Pro", state.viewVisible && state.taskId === "task-42" && state.courseId === "course-7" && state.kind.includes("Pro"), JSON.stringify(state));
    record("训练上下文不会把认证材料暴露给 renderer", !JSON.stringify(state).includes("training-e2e") && !JSON.stringify(state).includes("Bearer"), JSON.stringify(state));
    record("Pro 上下文不会误启用普通步骤接口", state.stepButtonDisabled === true && state.status.includes("Pro") && !state.status.includes("尚未接入"), JSON.stringify(state));
    record("Pro 上下文不会误启用普通平台写入入口", state.injectionDisabled === true, JSON.stringify(state));
    const proLifecycle = await page.evaluate(async () => {
      trainingSession = {
        ...defaultTrainingSession("task-42"),
        sessionId: "pro-session",
        currentStepId: "pro-step",
        workflowState: "CHATTING"
      };
      trainingProWebContentsId = 123;
      handleTrainingProEvents([{ kind: "stepEnd", sessionId: "pro-session" }]);
      const afterStepEnd = {
        currentStepId: trainingSession.currentStepId,
        state: trainingSession.workflowState
      };
      handleTrainingProEvents([{ kind: "end", sessionId: "pro-session" }]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return {
        afterStepEnd,
        finalStepId: trainingSession.currentStepId,
        finalState: trainingSession.workflowState,
        webContentsId: trainingProWebContentsId
      };
    });
    record("Pro renderer 生命周期会结束当前步骤并关闭完成后的 bridge", proLifecycle.afterStepEnd.currentStepId === ""
      && proLifecycle.finalState === "COMPLETED"
      && proLifecycle.webContentsId === 0, JSON.stringify(proLifecycle));

    const ordinaryTabId = await createTab(page, "Training ordinary mock", ordinaryUrl);
    await page.evaluate((tabId) => activateTab(tabId), ordinaryTabId);
    await page.locator("#nav-training-assistant").click();
    await page.locator("#training-context-refresh").click();
    await waitFor(async () => (await page.locator("#training-context-status").textContent()).includes("已读取 4 个脚本步骤"), 10000, "ordinary training steps");
    record("普通训练运行时读取脚本步骤并启用开始按钮", await page.locator("#training-chat-start").isEnabled()
      && (await page.locator("#training-step-count").textContent()).includes("4"));

    await page.locator("#training-chat-start").click();
    await waitFor(async () => (await page.locator("#training-chat-state").textContent()) === "对话进行中"
      && (await page.locator('.training-chat-message[data-role="assistant"]').count()) >= 1, 10000, "ordinary training first card");
    record("普通训练运行时可以启动首张卡片并进入对话", await page.locator("#training-chat-input").isEnabled()
      && (await page.locator('.training-chat-message[data-role="assistant"]').first().textContent()).includes("第一阶段问题"));

    await page.locator("#training-chat-input").fill("第一轮回答");
    await page.locator("#training-chat-send").click();
    await waitFor(async () => ordinaryChatCalls >= 1
      && (await page.locator('.training-chat-message[data-role="assistant"]').count()) >= 2
      && (await page.locator("#training-chat-state").textContent()) === "对话进行中", 10000, "ordinary training next step");
    record("普通训练运行时发送回答后进入下一步骤", ordinaryRunCardCalls === 2
      && (await page.locator("#training-chat-messages").textContent()).includes("第二阶段问题"), JSON.stringify({ ordinaryRunCardCalls, ordinaryChatCalls }));

    await page.locator("#training-chat-input").fill("第二轮回答");
    await page.locator("#training-chat-send").click();
    await waitFor(async () => ordinaryChatCalls >= 2
      && (await page.locator("#training-chat-state").textContent()) === "训练已完成", 10000, "ordinary training completion");
    const ordinarySession = await page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_training_session") || "null"));
    record("普通训练运行时可以完成并持久化会话", ordinarySession?.taskId === "ordinary-task"
      && ordinarySession?.workflowState === "COMPLETED"
      && ordinarySession.messages?.some((message) => message.role === "user" && message.content === "第二轮回答"), JSON.stringify(ordinarySession));

    await navigateWebview(page, ordinaryTabId, aiUrl);
    await page.evaluate((tabId) => activateTab(tabId), ordinaryTabId);
    await page.evaluate(() => activateTab("__training_assistant__"));
    await page.evaluate(() => localStorage.setItem("personal_workbench_training_session", JSON.stringify({
      taskId: "task-ai",
      sessionId: "session-ai",
      currentStepId: "step-ai",
      workflowState: "CHATTING",
      dialogueRound: 1,
      messages: [{ role: "assistant", content: "请说明你会如何处理这个案例。", stepId: "step-ai" }]
    })));
    await page.waitForTimeout(200);
    await page.evaluate(() => window.refreshTrainingContext({ loadSteps: false }));
    const aiState = await page.evaluate(() => ({
      buttonDisabled: Boolean(document.querySelector("#training-chat-auto-answer")?.disabled),
      task: document.querySelector("#training-task-id")?.textContent?.trim() || "",
      kind: document.querySelector("#training-task-kind")?.textContent?.trim() || "",
      chatState: document.querySelector("#training-chat-state")?.textContent?.trim() || "",
      autoRunEnabled: !document.querySelector("#training-chat-auto-run")?.disabled,
      injectionEnabled: !document.querySelector("#training-injection-preview-run")?.disabled,
      stored: localStorage.getItem("personal_workbench_training_session"),
      normalized: window.trainingAgentHelpers?.normalizeTrainingSession?.(JSON.parse(localStorage.getItem("personal_workbench_training_session")), "task-ai"),
      messages: [...document.querySelectorAll('.training-chat-message[data-role="assistant"]')].map((item) => item.textContent)
    }));
    record("普通训练上下文恢复了待回答问题", !aiState.buttonDisabled && aiState.task === "task-ai", JSON.stringify(aiState));
    record("普通训练启用自动运行和 dry-run 入口", aiState.autoRunEnabled && aiState.injectionEnabled, JSON.stringify(aiState));
    await page.evaluate(() => window.workbench.setWorkbenchPrefs({
      trainingAssistant: {
        userRoleName: "\u5ba2\u6237",
        counterpartRoleName: "\u8bad\u7ec3\u5b98",
        systemPromptMode: "default",
        systemPrompt: "",
        globalConstraints: "",
        studentProfileId: "skeptic",
        studentProfiles: [{
          id: "skeptic",
          label: "\u6000\u7591\u578b\u5b66\u5458",
          description: "\u5148\u8d28\u7591\u518d\u786e\u8ba4",
          style: "\u514b\u5236",
          fallbackHint: ""
        }]
      }
    }));
    await waitFor(async () => (await page.locator("#training-chat-auto-answer").isEnabled().catch(() => false)), 5000, "AI answer button");
    await page.locator("#training-chat-auto-answer").click();
    await waitFor(async () => gateway.requests >= 1, 10000, "fake LLM request");
    await waitFor(async () => (await page.locator('.training-chat-message[data-role="user"]').count()) >= 1, 10000, "generated user message");
    const generated = await page.locator('.training-chat-message[data-role="user"]').last().textContent();
    const requestText = JSON.stringify(gateway.requestBodies[0] || {});
    record("runtime AI request includes custom test persona and user role", requestText.includes("\u6000\u7591\u578b\u5b66\u5458") && requestText.includes("\u5ba2\u6237"), requestText.slice(0, 500));
    record("普通训练可调用固定模型生成并提交 AI 回答", generated.includes("我会先梳理目标") && gateway.requests === 1, generated.trim());
    record("训练自动回答只向测试网关发送脱敏 Bearer key", gateway.llmAuths.size === 1 && gateway.llmAuths.has("Bearer training-e2e-key-not-real"), [...gateway.llmAuths].join("|"));

    const nonTrainingTabId = await createTab(page, "Non-training mock", `${mockOrigin}/not-training`);
    await page.evaluate((tabId) => activateTab(tabId), nonTrainingTabId);
    await page.locator("#nav-training-assistant").click();
    await page.locator("#training-context-refresh").click();
    await waitFor(async () => (await page.locator("#training-context-status").textContent()).includes("trainTaskId"), 5000, "non-training guidance");
    const nonTrainingState = await page.evaluate(() => ({
      taskId: document.querySelector("#training-task-id")?.textContent?.trim() || "",
      status: document.querySelector("#training-context-status")?.textContent?.trim() || "",
      openPlatformEnabled: !document.querySelector("#training-open-platform")?.disabled
    }));
    record("非训练网页不会被误判为训练任务，并给出下一步入口", nonTrainingState.taskId === "—" && nonTrainingState.status.includes("trainTaskId") && nonTrainingState.openPlatformEnabled, JSON.stringify(nonTrainingState));
    await page.locator("#training-open-platform").click();
    await waitFor(async () => {
      const value = await page.locator("#address-input").inputValue();
      return value.startsWith("https://hike-teaching-center.polymas.com/")
        || (value.startsWith("https://login.zhihuishu.com/") && value.includes("hike-teaching-center.polymas.com"));
    }, 10000, "training platform tab");
    const platformTabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "教师平台")?.id || "";
    });
    await waitFor(async () => {
      const url = await webviewUrl(page, platformTabId);
      const webContentsId = await page.evaluate((id) => {
        const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
        try { return Number(webview?.getWebContentsId?.()) || 0; } catch { return 0; }
      }, platformTabId);
      return webContentsId > 0 && (url.startsWith("https://hike-teaching-center.polymas.com/")
        || url.startsWith("https://login.zhihuishu.com/"));
    }, 15000, "training platform webview");
    const openedTrainingEntry = await page.locator("#address-input").inputValue();
    record("无训练上下文时可以打开精确教师平台入口", openedTrainingEntry.includes("hike-teaching-center.polymas.com"), openedTrainingEntry);
    await page.locator("#nav-training-assistant").click();
    await page.locator("#training-context-refresh").click();
    await waitFor(async () => (await page.locator("#training-context-status").textContent()).includes("教师平台主页"), 5000, "platform home guidance");
    const platformHomeState = await page.evaluate(() => ({
      status: document.querySelector("#training-context-status")?.textContent?.trim() || "",
      taskId: document.querySelector("#training-task-id")?.textContent?.trim() || ""
    }));
    record("教师平台主页明确提示工作台网页标签边界", platformHomeState.taskId === "—" && platformHomeState.status.includes("工作台网页标签") && platformHomeState.status.includes("外部 Edge 标签不会自动同步"), JSON.stringify(platformHomeState));
    const directTrainingUrl = "https://hike-teaching-center.polymas.com/ability-training/course/course-e2e?trainTaskId=task-42&courseId=course-7";
    await page.locator("#training-task-url").fill(directTrainingUrl);
    await page.locator("#training-open-task-url").click();
    await waitFor(async () => containsTrainingTaskId(await page.locator("#address-input").inputValue(), "task-42"), 15000, "direct training task url");
    const openedDirectTrainingUrl = await page.locator("#address-input").inputValue();
    record("助手可以从合法 URL 直接打开工作台训练任务页", openedDirectTrainingUrl.includes("hike-teaching-center.polymas.com") && containsTrainingTaskId(openedDirectTrainingUrl, "task-42"), openedDirectTrainingUrl);
    await page.locator("#nav-training-assistant").click();
    await page.locator("#training-task-url").fill("https://example.com/?trainTaskId=task-42");
    await page.locator("#training-open-task-url").click();
    const rejectedTrainingUrl = await page.locator("#training-context-status").textContent();
    record("任务 URL 入口拒绝 lookalike 域名", String(rejectedTrainingUrl || "").includes("hike-teaching-center.polymas.com"), String(rejectedTrainingUrl || "").trim());
    await page.evaluate(() => {
      document.querySelectorAll(".tab-webview").forEach((webview) => {
        try { webview.stop?.(); } catch {}
      });
    });
  } catch (error) {
    record("training assistant E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    gatewayServer.close();
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Training assistant E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
