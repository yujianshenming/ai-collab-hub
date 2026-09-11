const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("training-platform-workflow-e2e");

const checks = [];
const calls = [];
const createdSteps = [];
const editedSteps = [];
const scoreItems = [];
let flowSequence = 0;
let holdConfigurationResponse = false;
let releaseConfigurationResponse = null;
let holdStepListResponse = false;
let releaseStepListResponse = null;

const cardsMarkdown = [
  "# 卡片1A",
  '<!-- STAGE_META: {"stage_name":"第一阶段","description":"识别目标","interaction_rounds":3} -->',
  "# Prologue",
  "请先说明目标。",
  "# Prompt",
  "请引导学员澄清目标。",
  "",
  "---",
  "# 卡片2A",
  '<!-- STAGE_META: {"stage_name":"第二阶段","description":"继续追问","interaction_rounds":2} -->',
  "# Prompt",
  "请根据上一轮回答继续追问。",
  "",
  "---",
  "# 卡片1B",
  "过渡条件提示词",
  "",
  "---",
  "## 评价标准",
  "### 评价项1：目标明确",
  "- 满分值：10",
  "- 评价描述：目标表达清楚",
  "- 详细要求：包含对象和结果"
].join("\n");

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); }
    });
  });
}

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitFor(predicate, timeoutMs = 10000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for ${label}`);
}

const server = http.createServer(async (req, res) => {
  const payload = await readBody(req);
  calls.push({ endpoint: req.url, method: req.method, payload, headers: req.headers });

  if (req.method === "GET" && req.url.startsWith("/training-page")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>Training mock</title><main>Training mock</main>");
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "POST only" });
    return;
  }

  if (req.url === "/chat/completions") {
    const stepId = String(createdSteps[0]?.stepId || "");
    sendJson(res, 200, {
      choices: [{ message: { content: JSON.stringify({ modifications: [{
        stepId,
        stepName: "runtime-step",
        modifiedPrompt: "runtime-ai-modified-prompt",
        modificationSummary: "runtime-ai-test"
      }] }) } }]
    });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/queryConfiguration") {
    if (holdConfigurationResponse) {
      await new Promise((resolve) => { releaseConfigurationResponse = resolve; });
    }
    sendJson(res, 200, { data: { taskName: "运行时迁移测试任务", description: "验证主进程平台编排" } });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/queryScriptStepList") {
    if (holdStepListResponse) {
      await new Promise((resolve) => { releaseStepListResponse = resolve; });
    }
    sendJson(res, 200, {
      data: [
        { stepId: "start-1", stepDetailDTO: { nodeType: "SCRIPT_START", stepName: "开始" } },
        ...createdSteps,
        { stepId: "end-1", stepDetailDTO: { nodeType: "SCRIPT_END", stepName: "结束" } }
      ]
    });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/editConfiguration") {
    sendJson(res, 200, { data: { ok: true } });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/createScriptStep") {
    createdSteps.push(payload);
    sendJson(res, 200, { data: { id: payload.stepId } });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/createScriptStepFlow") {
    flowSequence += 1;
    sendJson(res, 200, { data: { flowId: payload.flowId || `flow-${flowSequence}` } });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/editScriptStepFlow") {
    sendJson(res, 200, { data: { ok: true } });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/createScoreItem") {
    scoreItems.push(payload);
    sendJson(res, 200, { data: { ok: true } });
    return;
  }
  if (req.url === "/teacher-course/abilityTrain/editScriptStep") {
    editedSteps.push(payload);
    sendJson(res, 200, { data: { ok: true } });
    return;
  }
  if (req.url === "/ai-tools/image/generate") {
    const name = String(payload.stageName || "step").replace(/[^\w-]+/g, "-");
    sendJson(res, 200, { data: { fileId: `file-${name}`, ossUrl: `https://cdn.example.test/${name}.png` } });
    return;
  }
  sendJson(res, 404, { error: `unhandled ${req.url}` });
});

(async () => {
  let app;
  const pageErrors = [];
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const trainingUrlA = `http://127.0.0.1:${port}/training-page?trainTaskId=task-workflow&courseId=course-1&tab=A`;
    const trainingUrlB = `http://127.0.0.1:${port}/training-page?trainTaskId=task-workflow&courseId=course-1&tab=B`;
    const taskFolder = path.join(process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT, "tasks", "training-platform-workflow");
    fs.mkdirSync(taskFolder, { recursive: true });
    fs.writeFileSync(path.join(taskFolder, "cards.md"), cardsMarkdown, "utf8");
    const promptReportPath = path.join(taskFolder, "prompt-evaluation-report.md");
    const promptTaskDocPath = path.join(taskFolder, "prompt-task-document.txt");
    fs.writeFileSync(promptReportPath, "runtime evaluation report: focus on deeper follow-up questions", "utf8");
    fs.writeFileSync(promptTaskDocPath, "runtime task document: keep the learner role and progression", "utf8");
    const env = {
      ...process.env,
      PERSONAL_WORKBENCH_E2E: "1",
      PERSONAL_WORKBENCH_TRAINING_API_MOCK_URL: `http://127.0.0.1:${port}`,
      PERSONAL_WORKBENCH_LLM_BASE_URL: `http://127.0.0.1:${port}`,
      PERSONAL_WORKBENCH_LLM_API_KEY: "training-workflow-llm-key-not-real"
    };
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root, env });
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (error) => pageErrors.push(String(error?.message || error)));
    await page.waitForTimeout(900);
    const createTab = async (name, url) => {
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
    };
    const webviewEvaluate = (tabId, script) => page.evaluate(async ({ id, source }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      if (!webview?.executeJavaScript) throw new Error(`webview ${id} is not ready`);
      return webview.executeJavaScript(source, true);
    }, { id: tabId, source: script });
    const trainingTabA = await createTab("Training source A", trainingUrlA);
    await webviewEvaluate(trainingTabA, "document.cookie = 'ai-poly=training-A; Path=/'; true");
    const trainingTabB = await createTab("Training source B", trainingUrlB);
    await webviewEvaluate(trainingTabB, "document.cookie = 'ai-poly=training-B; Path=/'; true");
    await page.evaluate((tabId) => activateTab(tabId), trainingTabA);
    await page.waitForTimeout(250);
    await page.evaluate((folder) => {
      return window.workbench.updateActiveTaskInfo({
        folderPath: folder,
        taskId: "task-workflow",
        step: "testing",
        school: "测试学校",
        course: "测试课程"
      });
    }, taskFolder);
    await page.waitForTimeout(250);

    const context = await page.evaluate(() => window.workbench.getTrainingContext());
    record("主进程读取训练上下文并识别测试登录态", context.ok && context.isTraining && context.authenticated && context.trainTaskId === "task-workflow", JSON.stringify(context));
    const documentResult = await page.evaluate(() => window.workbench.readTrainingCardsDocument());
    record("主进程只从活动任务目录读取 cards.md", documentResult.ok && documentResult.text.includes("卡片1A") && !documentResult.text.includes("personal-workbench-download-e2e"), JSON.stringify({ ok: documentResult.ok, bytes: documentResult.text?.length || 0 }));

    const denied = await page.evaluate(() => window.workbench.applyTrainingInjection({ cardsMarkdown: "## 卡片1：拒绝", confirmed: false }));
    record("未确认的原生平台写入 IPC 被主进程拒绝", denied.ok === false && /确认/.test(denied.error || ""), JSON.stringify(denied));

    holdConfigurationResponse = true;
    const inFlightConfig = page.evaluate(() => window.workbench.getTrainingPlatformConfig());
    await waitFor(() => calls.some((call) => call.endpoint === "/teacher-course/abilityTrain/queryConfiguration"), 5000, "in-flight training config request");
    await page.evaluate((tabId) => activateTab(tabId), trainingTabB);
    holdConfigurationResponse = false;
    releaseConfigurationResponse?.();
    releaseConfigurationResponse = null;
    const config = await inFlightConfig;
    const configCalls = calls.filter((call) => call.endpoint === "/teacher-course/abilityTrain/queryConfiguration"
      || call.endpoint === "/teacher-course/abilityTrain/queryScriptStepList");
    record("训练多步请求在切换标签后仍固定来源会话", config.ok
      && configCalls.length >= 2
      && configCalls.slice(-2).every((call) => call.headers.cookie?.includes("ai-poly=training-A")
        && !call.headers.cookie?.includes("ai-poly=training-B")
        && call.headers.authorization === "training-A"), configCalls.slice(-2).map((call) => call.headers.cookie || "").join(" | "));
    await page.evaluate((tabId) => activateTab(tabId), trainingTabA);
    await page.waitForTimeout(200);
    record("运行时读取平台配置和开始/结束节点", config.ok && config.taskName === "运行时迁移测试任务" && config.startNodeId === "start-1" && config.endNodeId === "end-1", JSON.stringify(config));

    const preview = await page.evaluate((markdown) => window.workbench.previewTrainingInjection({ cardsMarkdown: markdown }), cardsMarkdown);
    record("运行时 dry-run 返回节点、流程和评价项摘要", preview.ok && preview.summary.nodeCount === 2 && preview.summary.flowCount === 3 && preview.summary.evaluationCount === 1, JSON.stringify(preview.summary || preview));

    // Capture the source context before the first apply query completes.  The
    // renderer switches to B while the request is held, then the main process
    // must keep all subsequent writes on A's session.
    const callsBeforeApply = calls.length;
    holdStepListResponse = true;
    const inFlightApply = page.evaluate((markdown) => window.workbench.applyTrainingInjection({ cardsMarkdown: markdown, confirmed: true }), cardsMarkdown);
    await waitFor(() => calls.slice(callsBeforeApply).some((call) => call.endpoint === "/teacher-course/abilityTrain/queryScriptStepList"), 5000, "in-flight apply step-list request");
    await page.evaluate((tabId) => activateTab(tabId), trainingTabB);
    await page.waitForTimeout(100);
    holdStepListResponse = false;
    releaseStepListResponse?.();
    releaseStepListResponse = null;
    const applied = await inFlightApply;
    const applyCalls = calls.slice(callsBeforeApply).filter((call) => call.endpoint !== "/training-page");
    const applyWriteCalls = applyCalls.filter((call) => call.endpoint !== "/teacher-course/abilityTrain/queryScriptStepList");
    record("训练注入在首个查询挂起后切换标签仍固定来源会话", applied.ok
      && applyWriteCalls.length > 0
      && applyWriteCalls.every((call) => call.headers.cookie?.includes("ai-poly=training-A")
        && !call.headers.cookie?.includes("ai-poly=training-B")
        && call.headers.authorization === "training-A"), applyWriteCalls.map((call) => `${call.endpoint}:${call.headers.cookie || ""}`).join(" | "));
    await page.evaluate((tabId) => activateTab(tabId), trainingTabA);
    record("运行时确认写入配置、节点、流程和评价项", applied.ok && applied.createdStepIds.length === 2 && applied.summary.evaluationCount === 1, JSON.stringify(applied));

    const saved = await page.evaluate((stepId) => window.workbench.saveTrainingCardPrompt({
      stepId,
      prompt: "已由运行时测试写回的新提示词",
      confirmed: true
    }), applied.createdStepIds[0]);
    record("运行时重新读取原卡片后写回 Prompt", saved.ok && editedSteps.some((body) => body.stepId === applied.createdStepIds[0] && body.stepDetailDTO?.llmPrompt === "已由运行时测试写回的新提示词"), JSON.stringify(saved));

    const modified = await page.evaluate((stepId) => window.workbench.modifyTrainingPrompts({
      requestId: "runtime-prompt-modification",
      userInput: "runtime prompt feedback",
      selectedCards: [{ stepId, stepName: "runtime-step", currentPrompt: "current-runtime-prompt" }]
    }), applied.createdStepIds[0]);
    record("runtime AI Prompt modification returns a selected-card preview", modified.ok
      && modified.modifications?.[0]?.stepId === applied.createdStepIds[0]
      && modified.modifications?.[0]?.modifiedPrompt === "runtime-ai-modified-prompt", JSON.stringify(modified));
    const historySaved = await page.evaluate((modifications) => window.workbench.saveTrainingPromptHistory({
      id: "runtime-prompt-history",
      taskId: "task-workflow",
      feedback: "runtime prompt feedback",
      modifications
    }), modified.modifications || []);
    const history = await page.evaluate(() => window.workbench.getTrainingPromptHistory());
    record("runtime Prompt modification history persists through main IPC", historySaved.ok
      && history.ok
      && history.entries.some((entry) => entry.id === "runtime-prompt-history"), JSON.stringify(history));
    await page.locator("#nav-training-assistant").click();
    const uiContext = await page.evaluate(() => window.refreshTrainingContext({ loadSteps: false }));
    record("Prompt history UI receives the current ordinary training context", uiContext?.ok && !uiContext?.isPro, JSON.stringify(uiContext));
    await waitFor(async () => await page.locator("#training-card-refresh").isEnabled().catch(() => false), 5000, "training card refresh button");
    await page.locator("#training-card-refresh").click();
    await waitFor(async () => (await page.locator("#training-card-count").textContent().catch(() => "")).includes("2"), 5000, "training cards loaded");
    await waitFor(async () => await page.locator("#training-prompt-model option").count().catch(() => 0) > 0, 5000, "Prompt model options");
    await page.locator("#training-prompt-model").selectOption("gpt-5.4");
    await page.locator("#training-prompt-model-test").click();
    await waitFor(async () => (await page.locator("#training-prompt-model-status").textContent().catch(() => "")).includes("连接正常"), 5000, "Prompt model connection test");
    record("Prompt 编辑器可以选择并测试独立模型", (await page.locator("#training-prompt-model").inputValue()) === "gpt-5.4"
      && (await page.locator("#training-prompt-model-status").textContent()).includes("连接正常"));
    await page.locator("#training-prompt-history").click();
    await waitFor(async () => await page.locator("#training-prompt-history-select").isVisible().catch(() => false), 5000, "prompt history selector");
    const rollbackReady = await page.locator("#training-prompt-history-rollback").isEnabled();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#training-prompt-history-rollback").click();
    await waitFor(() => editedSteps.some((body) => body.stepId === applied.createdStepIds[0]
      && body.stepDetailDTO?.llmPrompt === "current-runtime-prompt"), 5000, "prompt rollback writeback");
    record("Prompt history UI can restore the selected task's original prompt", rollbackReady
      && editedSteps.some((body) => body.stepId === applied.createdStepIds[0]
        && body.stepDetailDTO?.llmPrompt === "current-runtime-prompt"), String(editedSteps.length));
    await page.evaluate((stepId) => window.workbench.saveTrainingPromptHistory({
      id: "runtime-prompt-history-delete",
      taskId: "task-workflow",
      modifications: [{ stepId, stepName: "runtime-step", originalPrompt: "current-runtime-prompt", modifiedPrompt: "delete-me" }]
    }), applied.createdStepIds[0]);
    await page.locator("#training-prompt-history").click();
    await waitFor(async () => await page.locator("#training-prompt-history-select").isVisible().catch(() => false), 5000, "prompt history selector after save");
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#training-prompt-history-delete").click();
    await waitFor(async () => await page.locator("#training-prompt-history-select option").count() === 1, 5000, "prompt history entry removed");
    const remainingHistoryOption = await page.locator("#training-prompt-history-select option").first().getAttribute("value");
    record("Prompt history UI can delete the selected history entry", remainingHistoryOption === "runtime-prompt-history", remainingHistoryOption || "none");
    await page.evaluate((stepId) => window.workbench.saveTrainingPromptHistory({
      id: "runtime-prompt-history-clear",
      taskId: "task-workflow",
      modifications: [{ stepId, stepName: "runtime-step", originalPrompt: "current-runtime-prompt", modifiedPrompt: "clear-me" }]
    }), applied.createdStepIds[0]);
    const historyCleared = await page.evaluate(async () => {
      const cleared = await window.workbench.clearTrainingPromptHistory();
      const current = await window.workbench.getTrainingPromptHistory();
      return { cleared, current };
    });
    record("runtime Prompt modification history can be cleared", historyCleared.cleared?.ok
      && historyCleared.current?.ok
      && historyCleared.current.entries.length === 0, JSON.stringify(historyCleared));

    await page.locator("#training-prompt-report-file").setInputFiles(promptReportPath);
    await page.locator("#training-prompt-task-doc-file").setInputFiles(promptTaskDocPath);
    await waitFor(async () => (await page.locator("#training-prompt-report-name").textContent().catch(() => "")).includes("prompt-evaluation-report.md"), 5000, "Prompt report file loaded");
    await waitFor(async () => (await page.locator("#training-prompt-task-doc-name").textContent().catch(() => "")).includes("prompt-task-document.txt"), 5000, "Prompt task document loaded");
    await page.locator(".training-card-select").first().check();
    await page.locator("#training-prompt-ai-modify").click();
    await waitFor(async () => await page.locator("#training-prompt-preview").isVisible().catch(() => false), 5000, "Prompt reference preview");
    const latestPromptCall = [...calls].reverse().find((call) => call.endpoint === "/chat/completions");
    const promptUserMessage = latestPromptCall?.payload?.messages?.find((message) => message.role === "user")?.content || "";
    record("Prompt 编辑器上传的评估报告和任务文档进入原生 LLM 请求", promptUserMessage.includes("runtime evaluation report")
      && promptUserMessage.includes("runtime task document") && latestPromptCall?.payload?.model === "gpt-5.4", promptUserMessage.slice(0, 500));
    await page.locator("#training-prompt-report-clear").click();
    await page.locator("#training-prompt-task-doc-clear").click();
    record("Prompt 编辑器可以清除已选择的参考文件", (await page.locator("#training-prompt-report-name").textContent()) === "未选择文件"
      && (await page.locator("#training-prompt-task-doc-name").textContent()) === "未选择文件", "reference inputs cleared");

    await page.locator("#training-prompt-download-path").fill("prompt-batch");
    await page.locator("#training-prompt-download-all").click();
    await waitFor(async () => (await page.locator("#training-prompt-download-status").textContent().catch(() => "")).includes("已导出 2"), 5000, "Prompt all TXT export");
    const exportRoot = path.join(process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT, "training-prompt-exports", "prompt-batch");
    const exportedNames = fs.existsSync(exportRoot) ? fs.readdirSync(exportRoot) : [];
    record("Prompt 编辑器可以把全部卡片导出为独立 TXT", exportedNames.length === 2 && exportedNames.every((name) => name.endsWith(".txt")), exportedNames.join(","));
    await page.locator(".training-card-select").first().check();
    await page.locator("#training-prompt-download-selected").click();
    await waitFor(async () => (await page.locator("#training-prompt-download-status").textContent().catch(() => "")).includes("已导出 1"), 5000, "Prompt selected TXT export");
    record("Prompt 编辑器可以只导出选中的卡片", fs.existsSync(exportRoot) && fs.readdirSync(exportRoot).length >= 2, fs.readdirSync(exportRoot).join(","));

    const backgrounds = await page.evaluate((steps) => window.workbench.generateTrainingBackgrounds({
      steps,
      trainName: "运行时迁移测试任务",
      trainDescription: "验证背景图写回",
      confirmed: true
    }), applied.steps);
    record("运行时生成并写回节点背景图", backgrounds.ok && backgrounds.okCount === 2 && backgrounds.total === 2, JSON.stringify(backgrounds));
    const hasAuth = calls.some((call) => call.headers.cookie?.includes("ai-poly=training-A")
      && call.headers.authorization === "training-A");
    record("平台 mock 只收到主进程代理的认证材料", hasAuth, calls.filter((call) => call.endpoint !== "/chat/completions").map((call) => call.headers.authorization || "").join("|"));
    record("运行时平台写入未绕过固定 endpoint allowlist", calls.some((call) => call.endpoint === "/teacher-course/abilityTrain/createScriptStep")
      && calls.some((call) => call.endpoint === "/ai-tools/image/generate")
      && !calls.some((call) => String(call.endpoint).includes("http%3A")), calls.map((call) => call.endpoint).join(","));
    record("训练平台运行时 E2E 无 renderer pageerror", pageErrors.length === 0, pageErrors.join(" | "));
  } catch (error) {
    record("training platform workflow E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    server.close();
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Training platform workflow E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
