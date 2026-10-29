// 作业注入原生视图 E2E（Step 3 重写）：真实启动工作台（隔离 userData/下载目录），
// 把「夹具集成目录」经 PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT 指给主进程服务，
// 由假 core.js / lib/llm.js / lib/llmSettings.js 充当注入引擎替身，经真实 IPC 驱动原生视图，
// 断言布局/交互/渲染/下载/转义与旧网页版（webui.html + 侧车）行为等价。
//
// 与旧版（tests/homework-injector-layout.e2e.js@Step 2）的对应：旧 29 个 scenario + 1 bootstrap
// 逐一移植为下方 29 个 scenario + bootstrap，顺序与断言口径保持一致；差异仅在断言对象
// （iframe 网页 → 原生 DOM）与数据通道（page.route mock/侧车 → 夹具引擎 + 真实 IPC）。
// 删除项：旧版「所有写请求经 page.route mock 的 API 隔离」场景不再迁移——HTTP 侧车与浏览器层
// mock 已随 Step 3 退役，其隔离语义改由「夹具引擎替身 + 出网哨兵（e2e.invalid 零请求）+
// 零 pageerror + 零弹窗 + 零凭证残留」等价覆盖（见最后一个 scenario）。
//
// 关键机制（均经探针验证）：
// - 渲染层 window.alert 经 playwright page.on("dialog") 捕获/接受；
// - 文件选择走 #filePicker → IPC → 主进程 dialog.showOpenDialog（app.evaluate 覆写），
//   测试侧经 globalThis.__hiE2ePickPaths 注入真实存在的临时 .txt/.md 合成路径；
// - 下载经 app.evaluate 在 session.defaultSession 注册 will-download 捕获（含 blob URL、
//   UTF-8 文件名与落盘路径），测试侧轮询 globalThis.__hiE2eDownloads 后自行读文件核对；
// - 失败路径 = 夹具目录写入 fail.flag；在途状态 = pause.flag（假 core 轮询等待释放）。
//
// 守卫：批阅原生视图与注入器视图共用 `url` / `cookie` / `fileList` / `log` 等 id（批阅段 #jwt 为定式）。
// 凡与批阅段重名或需断言「注入器视图内」的选择器，必须加 `#homework-injector-view` 视图作用域
// （统一用 injScope() 或等价前缀），禁止全局选择器断言注入器 DOM。
//
// 跑法：node tests/homework-injector-layout.e2e.js（必须串行，勿与 npm test 并发）；
// 稳定性基准：连续两轮全绿。场景间状态沿用旧文件顺序各自显式设置/清理（单页不刷新）。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.resolve(__dirname, "..");
const WEEKLY_TASKS_PATH = isolateWeeklyTasks("homework-injector-layout-e2e");
const ISOLATED_ROOT = path.dirname(WEEKLY_TASKS_PATH);
const USER_DATA_DIR = path.join(ISOLATED_ROOT, "user-data");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

const DEFAULT_MODEL = "gpt-5.6-luna";
const DEFAULT_ENDPOINT = "https://llm-service.polymas.com/api/openai/v1/chat/completions";
const TEST_CREDENTIAL = "test-cookie"; // Cookie 和 API Key 都是合成值。
const ENDPOINT = "https://llm.e2e.invalid/v1/chat/completions";
// 沿用仓库教师平台 paper/create 协议；绝不导航到此 URL（夹具引擎也不会访问它）。
const TARGET_URL = "https://hike-teaching-center.polymas.com/agent-course-full/fake-course/resource/paper/create?agentId=fake-agent&libraryId=fake-library&businessId=fake-business&agentCode=exam_paper";
const ATTACK = '<img src="https://e2e.invalid/xss" onerror="window.__injectorXss++"><svg onload="window.__injectorXss++"></svg><script>window.__injectorXss++</script>&"\'';
const SOURCE_FILES = [
  { name: "合成题目.txt", content: "第1题（10分）\n仅用于离线界面测试。\n" },
  { name: "合成答案.md", content: "# 合成答案\n参考答案：测试。\n" }
];
const longDescription = (name) => `${name}\n${"参考答案、得分点、扣分点与批阅说明必须完整显示。\n".repeat(65)}${ATTACK}\n全文末尾标记-${name}`;
const paperItems = Array.from({ length: 31 }, (_, index) => ({
  scoreItemName: `第${index + 1}题${index === 0 ? ` ${ATTACK}` : ""}`,
  scoreItemFullMark: 10,
  questionStem: `合成题干-${index + 1} ${ATTACK}`,
  evaluationDescription: longDescription(`题目-${index + 1}`)
}));
const MARKDOWN = `# 合成31题评分细则\n\n${paperItems.map((item) => `## ${item.scoreItemName}（10分）\n\n${item.evaluationDescription}`).join("\n\n")}\n`;
const FILE_NAME = "合成31题评分细则.md";
const paperResult = {
  name: `合成31题批阅 ${ATTACK}`,
  type: "paper",
  contentMode: "full",
  totalScore: 310,
  instanceNid: "fake-instance",
  description: `仅为界面测试，不写入平台。${ATTACK}`,
  scoreItems: paperItems,
  rubricMarkdown: MARKDOWN,
  rubricMarkdownFileName: FILE_NAME,
  parseSummary: {
    questionNumbers: Array.from({ length: 31 }, (_, i) => String(i + 1)),
    sourceMarks: Array.from({ length: 31 }, (_, i) => ({ no: String(i + 1), mark: 10 })),
    unmarkedQuestions: [],
    contentMode: "full",
    scoreItemNamePolicy: "ordinal"
  }
};
const LOG_LINES = Array.from({ length: 120 }, (_, i) => `合成日志-${String(i + 1).padStart(3, "0")} ${"L".repeat(180)}`);
LOG_LINES[45] += ATTACK;
const thesisDimensionItems = [
  { evaluationDimension: "结构", dimensionFullMark: 40, evaluationDescription: longDescription("结构") },
  { evaluationDimension: "论证", dimensionFullMark: 60, evaluationDescription: longDescription("论证") }
];
const thesisGradientItems = [
  { gradedName: "优秀", gradedRangeMin: 90, gradedRangeMax: 100, gradedDescription: longDescription("优秀") },
  { gradedName: "合格", gradedRangeMin: 60, gradedRangeMax: 89, gradedDescription: longDescription("合格") }
];
const thesisDimensionResult = { name: "合成论文", type: "thesis", totalScore: 100, dimensions: thesisDimensionItems };
const thesisGradientResult = { name: "合成论文", type: "thesis", totalScore: 100, gradedScores: thesisGradientItems };

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function writeFixtureResult(integration, { logLines, result }) {
  fs.writeFileSync(path.join(integration, "fixture-result.json"), JSON.stringify({ logLines, paperResult: result }), "utf8");
}

// 夹具集成目录（T4 执行期修订）：playwright 的 app.evaluate 上下文没有 require，无法注入 require.cache；
// main.js 的 resolveHomeworkInjectorRoot 支持 PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT，
// 启动时指向本夹具（假 core.js/lib/llm.js/lib/llmSettings.js），真实主进程服务经 IPC 加载假模块。
function makeFixtureIntegration(root) {
  const integration = path.join(root, "fixture-integration");
  fs.mkdirSync(path.join(integration, "lib"), { recursive: true });
  fs.writeFileSync(path.join(integration, "config.json"), JSON.stringify({
    llm: { model: DEFAULT_MODEL, models: [DEFAULT_MODEL, "gpt-5.4", "claude-sonnet-4-6"] }
  }), "utf8");
  fs.writeFileSync(path.join(integration, "core.js"), [
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "module.exports = {",
    "  runInject: async (params) => {",
    "    const record = { ...params };",
    "    delete record.onLog;",
    "    if (typeof params.cookieFile === \"string\" && fs.existsSync(params.cookieFile)) record.cookieContent = fs.readFileSync(params.cookieFile, \"utf8\");",
    "    if (typeof params.jwtFile === \"string\" && fs.existsSync(params.jwtFile)) record.jwtContent = fs.readFileSync(params.jwtFile, \"utf8\");",
    "    (globalThis.__hiE2eRuns || (globalThis.__hiE2eRuns = [])).push(record);",
    "    const pauseFile = path.join(__dirname, \"pause.flag\");",
    "    const pauseDeadline = Date.now() + 20000;",
    "    while (fs.existsSync(pauseFile) && Date.now() < pauseDeadline) {",
    "      await new Promise((resolve) => setTimeout(resolve, 50));",
    "    }",
    "    const payload = JSON.parse(fs.readFileSync(path.join(__dirname, \"fixture-result.json\"), \"utf8\"));",
    "    for (const line of payload.logLines || []) { params.onLog && params.onLog(line); }",
    "    if (fs.existsSync(path.join(__dirname, \"fail.flag\"))) throw new Error(\"合成失败：网关超时\");",
    "    return payload.paperResult;",
    "  }",
    "};",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(integration, "inject.js"), "// fixture stub（仅供 resolveHomeworkInjectorRoot 校验存在性）\n", "utf8");
  fs.writeFileSync(path.join(integration, "lib", "fileParser.js"), "// fixture stub（仅供 resolveHomeworkInjectorRoot 校验存在性）\n", "utf8");
  fs.writeFileSync(path.join(integration, "lib", "llm.js"), [
    "module.exports = {",
    '  explainLlmError: (error) => "合成错误：" + (error && error.message || error),',
    "  testConnection: async (payload) => {",
    "    (globalThis.__hiE2eLlmTests || (globalThis.__hiE2eLlmTests = [])).push({ endpoint: payload.endpoint, apiKey: payload.apiKey, model: payload.model });",
    "    return { latencyMs: 7 };",
    "  }",
    "};",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(integration, "lib", "llmSettings.js"), [
    'const state = { endpoint: "https://llm-service.polymas.com/api/openai/v1/chat/completions", configured: false };',
    "module.exports = {",
    "  DEFAULT_ENDPOINT: state.endpoint,",
    '  loadLlmSettings: () => ({ endpoint: state.endpoint, apiKey: "" }),',
    "  saveLlmSettings: (_root, payload) => {",
    '    (globalThis.__hiE2eSavedSettings || (globalThis.__hiE2eSavedSettings = [])).push({ endpoint: payload.endpoint || "", apiKey: payload.apiKey || "", clearApiKey: payload.clearApiKey === true });',
    "    if (payload.endpoint) state.endpoint = payload.endpoint;",
    "    if (payload.clearApiKey) state.configured = false;",
    "    else if (payload.apiKey) state.configured = true;",
    "    return { endpoint: state.endpoint, configured: state.configured };",
    "  },",
    "  getLlmSettingsStatus: () => ({ endpoint: state.endpoint, configured: state.configured }),",
    "  validateEndpoint: (value) => String(value || \"\").trim()",
    "};",
    ""
  ].join("\n"), "utf8");
  writeFixtureResult(integration, { logLines: LOG_LINES, result: paperResult });
  return integration;
}

function listTreeNames(dir) {
  const names = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      names.push(entry.name);
      if (entry.isDirectory()) walk(path.join(current, entry.name));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return names;
}

async function required(page, selector) {
  const locator = page.locator(selector);
  assert.equal(await locator.count(), 1, `DOM 契约缺失或不唯一: ${selector}`);
  return locator;
}

// 批阅原生视图与注入器视图共用部分 id；注入器断言一律经此限定作用域。
const injScope = (selector) => `#homework-injector-view ${selector}`;

async function statusMatches(page, pattern) {
  const status = await required(page, "#runStatus");
  assert.equal(await status.isVisible(), true, "运行状态必须可见");
  assert.match(await status.innerText(), pattern);
}

// 注意：不能用 page.waitForFunction——工作台 index.html 的 CSP 为 script-src 'self'（无 unsafe-eval），
// waitForFunction 首判为假后的轮询会走页面内 window.eval 而抛 EvalError；page.evaluate 走 CDP 编译路径不受影响。
async function waitForUi(page, predicate, { timeout = 7000, message = "", arg } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, arg)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message || `等待页面条件超时（${timeout}ms）：${String(predicate).slice(0, 140)}`);
}

async function revealControl(page, selector) {
  const control = await required(page, selector);
  // 设置允许收纳在高级选项中；通过真实 summary 点击展开，而非 force 点击隐藏控件。
  const ancestors = control.locator("xpath=ancestor::details");
  for (let i = 0; i < await ancestors.count(); i++) {
    const details = ancestors.nth(i);
    if (!await details.evaluate((el) => el.open)) await details.locator(":scope > summary").click();
  }
  return control;
}

async function boundedScroll(page, selector, mustOverflow = true) {
  const element = await required(page, selector);
  assert.equal(await element.isVisible(), true, `${selector} 应可见`);
  const metrics = await element.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    client: el.clientHeight,
    scroll: el.scrollHeight,
    overflow: getComputedStyle(el).overflowY
  }));
  assert.match(metrics.overflow, /^(auto|scroll)$/, `${selector} 应在内部滚动`);
  assert.ok(metrics.height > 0 && metrics.height <= page.viewportSize().height + 2,
    `${selector} 高度必须有界: ${JSON.stringify(metrics)}`);
  if (mustOverflow) assert.ok(metrics.scroll > metrics.client + 5, `${selector} 长内容应产生内部滚动`);
}

async function assertLayout(page, width, columns) {
  await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
  const workspace = await required(page, "#hiWorkspace");
  const layout = await workspace.evaluate((el) => ({
    display: getComputedStyle(el).display,
    columns: getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length,
    width: el.getBoundingClientRect().width
  }));
  assert.equal(layout.display, "grid", "#hiWorkspace 必须是网格");
  assert.equal(layout.columns, columns, `${width}px 应为 ${columns} 栏`);
  const setup = await (await required(page, ".hi-setup-pane")).boundingBox();
  const output = await (await required(page, ".hi-output-pane")).boundingBox();
  assert.ok(setup && output, "设置栏与结果栏必须可见");
  if (columns === 2) {
    assert.ok(layout.width > 1200, "1600px 视口不能仍限制为 860px 居中单栏");
    assert.ok(output.x >= setup.x + setup.width - 2, "设置在左、结果在右且不重叠");
    assert.ok(Math.abs(setup.y - output.y) <= 8, "双栏顶部应对齐");
  } else {
    assert.ok(output.y >= setup.y + setup.height - 2, "窄屏结果栏应位于设置栏之后");
    assert.ok(Math.abs(setup.x - output.x) <= 8, "单栏左右边界应对齐");
  }
}

async function noHorizontalOverflow(page) {
  const sizes = await page.evaluate(() => ({
    viewport: window.innerWidth,
    root: document.documentElement.scrollWidth,
    body: document.body.scrollWidth
  }));
  assert.ok(Math.max(sizes.root, sizes.body) <= sizes.viewport + 1,
    `页面不应水平溢出: ${JSON.stringify(sizes)}`);
  // 不接受仅在 body 上隐藏横向溢出来掩盖越界控件；扫描范围限定注入器原生视图内。
  const offenders = await page.locator([
    "#homework-injector-view .hi-workspace",
    "#homework-injector-view .hi-setup-pane",
    "#homework-injector-view .hi-output-pane",
    "#homework-injector-view .hi-card",
    "#homework-injector-view input",
    "#homework-injector-view select",
    "#homework-injector-view textarea",
    "#homework-injector-view #resultBox",
    "#homework-injector-view #resultHeader",
    "#homework-injector-view #resultScroll",
    "#homework-injector-view #log",
    "#homework-injector-view summary"
  ].join(", ")).evaluateAll((nodes) =>
    nodes.filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left < -1 || rect.right > innerWidth + 1;
      }).map((el) => el.id || el.className || el.tagName));
  assert.deepEqual(offenders, [], "可见控件不能超出移动视口");
}

function setPickPaths(app, paths) {
  return app.evaluate(({}, value) => { globalThis.__hiE2ePickPaths = value; }, paths);
}

function currentRunCount(app) {
  return app.evaluate(() => (globalThis.__hiE2eRuns || []).length);
}

async function waitForDownloadRecord(app, baselineIndex, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await app.evaluate(() => (globalThis.__hiE2eDownloads || []).length);
    if (count > baselineIndex) return app.evaluate(({}, index) => globalThis.__hiE2eDownloads[index], baselineIndex);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`下载未在 ${timeoutMs}ms 内被 will-download 捕获`);
}

async function waitForDownloadFile(filePath, expected, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (Buffer.compare(fs.readFileSync(filePath), Buffer.from(expected, "utf8")) === 0) return;
    } catch { /* 文件尚未落盘 */ }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`下载文件未在 ${timeoutMs}ms 内按预期内容落盘: ${filePath}`);
}

(async () => {
  let app;
  let fixtureRoot = "";
  let fixtureIntegration = "";
  const failures = [];
  let passed = 0;
  const scenario = async (name, run) => {
    try {
      await run();
      passed += 1;
      console.log(`PASS ${name}`);
      return true;
    } catch (error) {
      failures.push(name);
      console.error(`FAIL ${name}\n${error.stack || error}`);
      return false;
    }
  };
  try {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hi-layout-e2e-"));
    fixtureIntegration = makeFixtureIntegration(fixtureRoot);
    const downloadCapture = path.join(fixtureRoot, "captured-downloads");
    fs.mkdirSync(downloadCapture, { recursive: true });
    const sourcePaths = SOURCE_FILES.map((file) => {
      const filePath = path.join(fixtureRoot, file.name);
      fs.writeFileSync(filePath, file.content, "utf8");
      return filePath;
    });

    app = await electron.launch({
      executablePath: electronPath,
      args: ["."],
      cwd: ROOT,
      env: {
        ...process.env,
        PERSONAL_WORKBENCH_LOCAL_SERVER_PORT: String(await freePort()),
        PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT: fixtureIntegration
      }
    });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(7000);
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await waitForUi(page, () => typeof window.workbench?.getHomeworkInjectorModels === "function" && !!document.querySelector("#nav-homework-injector"), { timeout: 15000 });
    const pageErrors = [];
    const dialogs = [];
    const hostileRequests = [];
    page.on("pageerror", (error) => pageErrors.push(String(error.stack || error)));
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      dialog.accept().catch((error) => pageErrors.push(String(error)));
    });
    page.on("request", (request) => {
      if (/e2e\.invalid/i.test(request.url())) hostileRequests.push(request.url());
    });
    await page.addInitScript(() => { window.__injectorXss = 0; });
    await page.evaluate(() => { window.__injectorXss = 0; });
    // 主进程覆写（启动后执行，main.js 的 dialog 引用同一模块对象）：
    // 1) 文件选择返回测试注入的合成路径；2) will-download 捕获下载（注意 evaluate 内没有全局 require，路径用字符串拼接）。
    await app.evaluate(({ dialog, session }) => {
      globalThis.__hiE2ePickPaths = [];
      dialog.showOpenDialog = async () => ({ canceled: !(globalThis.__hiE2ePickPaths || []).length, filePaths: (globalThis.__hiE2ePickPaths || []).slice() });
      globalThis.__hiE2eDownloadDir = "";
      globalThis.__hiE2eDownloads = [];
      session.defaultSession.on("will-download", (_event, item) => {
        const target = globalThis.__hiE2eDownloadDir + "/" + Date.now() + "-" + globalThis.__hiE2eDownloads.length + "-" + item.getFilename();
        item.setSavePath(target);
        globalThis.__hiE2eDownloads.push({ filename: item.getFilename(), path: target, url: item.getURL() });
      });
    });
    await app.evaluate(({}, dir) => { globalThis.__hiE2eDownloadDir = dir; }, downloadCapture);

    // bootstrap（旧版为「真实侧车首页 + GET /api/models 拦截」；原生版改为：原生视图就绪 +
    // 真实 IPC 的模型/密钥状态 + 夹具引擎 + 无 iframe 残留）。
    await page.evaluate(() => document.querySelector("#nav-homework-injector")?.click());
    await page.waitForSelector("#homework-injector-view .hi-workspace", { timeout: 15000 });
    await waitForUi(page, () => document.querySelectorAll("#model option").length > 1, { timeout: 15000 });
    await waitForUi(page, (endpoint) => document.querySelector("#llmEndpoint").value === endpoint, { timeout: 15000, arg: DEFAULT_ENDPOINT });
    const models = await page.evaluate(() => window.workbench.getHomeworkInjectorModels());
    assert.equal(await page.locator("#homework-injector-view").isVisible(), true, "原生注入视图必须可见");
    assert.equal(models?.success, true, `模型列表 IPC 必须成功: ${JSON.stringify(models)}`);
    assert.equal(models.defaultModel, DEFAULT_MODEL);
    assert.deepEqual(models.models, [DEFAULT_MODEL, "gpt-5.4", "claude-sonnet-4-6"]);
    assert.equal(await page.locator("#homework-injector-view iframe, #homework-injector-frame").count(), 0, "注入器视图不得再有 iframe");
    console.log("PASS 原生视图就绪（真实 IPC 模型/密钥状态 + 夹具引擎，无 iframe）");
    passed += 1;

    await scenario("内容模式默认按文档直接注入", async () => {
      assert.equal(await page.locator("#contentMode").inputValue(), "document-rubric", "首次进入视图时内容模式应默认按文档直接注入");
      assert.equal(await page.locator("#namePolicy").inputValue(), "heading", "文档直注模式下命名策略应默认标题原文");
    });
    await scenario("默认模型为 gpt-5.6-luna（夹具 config/IPC/UI）", async () => {
      assert.equal(models.defaultModel, DEFAULT_MODEL, "getHomeworkInjectorModels.defaultModel 应为 gpt-5.6-luna");
      assert.ok(models.models.includes(DEFAULT_MODEL));
      assert.equal(await page.locator("#model").inputValue(), DEFAULT_MODEL);
    });
    await scenario("手选模型后刷新模型列表保留选择", async () => {
      // 内容模式默认是「按文档直接注入」，该模式不调用大模型、#model 被禁用；
      // 本场景要操作 #model，先切回完整模式。
      await page.locator("#contentMode").selectOption("full");
      const alternative = models.models.find((model) => model !== models.defaultModel && model !== DEFAULT_MODEL);
      assert.ok(alternative, "夹具模型列表应有备选模型");
      await page.locator("#model").selectOption(alternative);
      await page.getByRole("button", { name: "刷新模型列表", exact: true }).click();
      // 等待刷新 continuation 更新 DOM（按钮先禁用后恢复），避免读到刷新前的旧选择。
      await waitForUi(page, () => document.querySelectorAll("#model option").length > 1 && !document.querySelector("#refreshModelsBtn")?.disabled);
      assert.equal(await page.locator("#model").inputValue(), alternative);
    });
    await scenario("命名策略随内容模式联动标题原文", async () => {
      await page.locator("#type").selectOption("paper");
      await page.locator("#contentMode").selectOption("document-rubric");
      assert.equal(await page.locator("#namePolicy").inputValue(), "heading");
      await page.locator("#contentMode").selectOption("full");
      assert.equal(await page.locator("#namePolicy").inputValue(), "ordinal");
      assert.equal(await page.locator('#namePolicy option[value="heading"]').evaluate((el) => el.disabled), true, "非文档直注模式下标题原文不可选");
    });
    await scenario("1600px 宽屏左设置右结果", () => assertLayout(page, 1600, 2));
    await scenario("平台/模型设置独立分组", async () => {
      for (const id of ["url", "cookie"]) await required(page, `.hi-setup-pane #platformSettings #${id}`);
      for (const id of ["model", "llmEndpoint", "llmApiKey", "testLlmBtn"]) await required(page, `.hi-setup-pane #modelSettings #${id}`);
      assert.equal(await page.locator("#platformSettings #model, #platformSettings #llmEndpoint, #platformSettings #llmApiKey, #modelSettings #url, #modelSettings #cookie").count(), 0);
      await required(page, ".hi-output-pane #resultBox");
      await required(page, ".hi-output-pane #log");
    });
    await scenario("JWT 输入已移除且无可见 JWT 表单", async () => {
      assert.equal(await page.locator(injScope("#jwt")).count(), 0, "应删除 JWT 输入，而非仅隐藏它");
      assert.equal(await page.locator('input[name*="jwt" i]:visible, textarea[name*="jwt" i]:visible').count(), 0);
      assert.doesNotMatch(await page.locator("#homework-injector-view").innerText(), /\bJWT\b/i);
      assert.doesNotMatch(await page.locator("#homework-injector-view").innerHTML(), /\bJWT\b/i, "注入器视图内不得出现 JWT 字样（批阅段 #jwt 为定式）");
    });
    await scenario("结果盒常驻、空状态与等待状态、标题栏下载隐藏", async () => {
      assert.equal(await page.locator("#resultBox").isVisible(), true, "未运行时结果盒也应常驻");
      assert.equal(await (await required(page, "#resultBox #resultEmpty")).isVisible(), true);
      assert.equal((await page.locator("#result").textContent()).trim(), "");
      await required(page, "#resultBox #resultScroll #result");
      const header = await required(page, "#resultBox #resultHeader");
      assert.match(await header.innerText(), /结果/);
      assert.equal(await header.locator("h1, h2, h3, [role=heading]").count(), 1);
      const download = await required(page, "#resultHeader #downloadRubricBtn");
      assert.equal(await download.evaluate((el) => el.hidden), true);
      assert.equal(await download.isVisible(), false);
      assert.equal(await page.locator("#resultScroll #resultHeader").count(), 0, "标题不应随结果内容滚走");
      await statusMatches(page, /等待|待执行|未开始/);
    });

    await scenario("选择/移除/清空源文件", async () => {
      // 原生版没有 <input type=file>：经 #filePicker → 真实 IPC → 主进程 dialog 覆写注入合成路径。
      await setPickPaths(app, sourcePaths);
      await page.locator("#filePicker").click();
      await waitForUi(page, () => document.querySelectorAll("#homework-injector-view #fileList .hi-file-row").length === 2);
      assert.match(await page.locator("#fileCount").innerText(), /已选 2 个文件/);
      const listText = await page.locator(injScope("#fileList")).innerText();
      for (const file of SOURCE_FILES) assert.ok(listText.includes(file.name), `文件列表应显示 ${file.name}`);
      await page.getByRole("button", { name: `移除 ${SOURCE_FILES[0].name}`, exact: true }).click();
      await waitForUi(page, () => document.querySelectorAll("#homework-injector-view #fileList .hi-file-row").length === 1);
      assert.ok(!(await page.locator(injScope("#fileList")).innerText()).includes(SOURCE_FILES[0].name));
      assert.match(await page.locator("#fileCount").innerText(), /已选 1 个文件/);
      await setPickPaths(app, sourcePaths);
      await page.locator("#filePicker").click();
      await waitForUi(page, () => document.querySelectorAll("#homework-injector-view #fileList .hi-file-row").length === 2);
      assert.equal(await page.locator("#clearFiles").isVisible(), true);
      await page.getByRole("button", { name: "清空已选文件", exact: true }).click();
      await waitForUi(page, () => document.querySelectorAll("#homework-injector-view #fileList .hi-file-row").length === 0);
      assert.match(await page.locator("#fileCount").innerText(), /未选择文件/);
      assert.equal(await page.locator("#clearFiles").isVisible(), false);
    });
    await scenario("空文件提示且不发起运行（window.alert 捕获）", async () => {
      assert.equal(await page.locator(`${injScope("#fileList")} .hi-file-row`).count(), 0);
      const before = await currentRunCount(app);
      const dialogPromise = page.waitForEvent("dialog");
      await page.locator("#runBtn").click();
      assert.match((await dialogPromise).message(), /请选择源文件/);
      assert.equal(await currentRunCount(app), before);
      assert.equal(await page.locator("#runBtn").isEnabled(), true);
    });
    for (const mode of ["questions-only", "document-rubric"]) {
      await scenario(`${mode} 禁用模型/AI，full 恢复${mode === "document-rubric" ? "，文档锁 source" : ""}`, async () => {
        await page.locator("#type").selectOption("paper");
        await page.locator("#contentMode").selectOption("full");
        await (await revealControl(page, 'input[name="scorePolicy"][value="total"]')).check();
        await page.locator("#contentMode").selectOption(mode);
        for (const id of ["model", "aiGenerate", "aiDesc"]) assert.equal(await page.locator(`#${id}`).isDisabled(), true, `${mode}: ${id}`);
        // 模式差异必须对用户可见（前科：这四个提示元素在 index.html 里根本不存在，
        // renderer 写好的文案被 if (hint) 静默吞掉，用户看不出模式之间有什么不同）
        for (const id of ["contentModeHint", "nameHint", "aiGenerateLabel", "aiDescLabel"]) {
          const text = (await page.locator(`#${id}`).textContent()) || "";
          assert.ok(text.trim().length > 0, `${mode}: #${id} 必须显示提示文案`);
        }
        assert.equal(await page.locator("#genMode").isDisabled(), true);
        if (mode === "document-rubric") {
          assert.equal(await page.locator('input[name="scorePolicy"]:checked').inputValue(), "source");
          assert.equal(await page.locator('input[name="scorePolicy"]:enabled').count(), 0);
        }
        await page.locator("#contentMode").selectOption("full");
        for (const id of ["model", "aiGenerate", "aiDesc"]) assert.equal(await page.locator(`#${id}`).isEnabled(), true, `full 恢复: ${id}`);
        const fullHint = (await page.locator("#contentModeHint").textContent()) || "";
        assert.ok(fullHint.includes("完整模式"), `full 恢复后提示应回到完整模式说明：${fullHint}`);
        assert.equal(await page.locator('input[name="scorePolicy"]:disabled').count(), 0);
      });
    }
    await scenario("thesis 固定 full，维度/梯度可选", async () => {
      await page.locator("#type").selectOption("thesis");
      assert.equal(await page.locator("#contentMode").inputValue(), "full");
      assert.equal(await page.locator("#contentMode").isDisabled(), true);
      assert.equal(await page.locator("#scoreModeField").isVisible(), true);
      for (const mode of ["dimension", "gradient"]) {
        await page.locator("#scoreMode").selectOption(mode);
        assert.equal(await page.locator("#scoreMode").inputValue(), mode);
      }
      assert.equal(await page.locator("#genMode").isEnabled(), true);
      await page.locator("#type").selectOption("paper");
      assert.equal(await page.locator("#scoreModeField").isVisible(), false);
      assert.equal(await page.locator("#contentMode").isEnabled(), true);
    });
    await scenario("合成 LLM 连通性/清除设置，不保存真实密钥", async () => {
      assert.equal(await page.locator("#llmEndpoint").inputValue(), DEFAULT_ENDPOINT, "初始端点应来自夹具 llmSettings 状态（真实 IPC）");
      assert.match(await page.locator("#llmKeyStatus").innerText(), /尚未保存/);
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.locator("#llmEndpoint").fill(ENDPOINT);
        await page.locator("#llmApiKey").fill(TEST_CREDENTIAL);
        await page.locator("#testLlmBtn").click();
        await waitForUi(page, () => /连通成功/.test(document.querySelector("#llmKeyStatus")?.textContent || ""));
        await waitForUi(page, () => !document.querySelector("#testLlmBtn")?.disabled);
        assert.equal(await page.locator("#llmApiKey").inputValue(), "");
        const tested = await app.evaluate(() => globalThis.__hiE2eLlmTests && globalThis.__hiE2eLlmTests.at(-1));
        assert.equal(tested.apiKey, TEST_CREDENTIAL);
        assert.equal(tested.endpoint, ENDPOINT);
        assert.equal(tested.model, await page.locator("#model").inputValue());
        if (attempt === 0) {
          await page.locator("#clearLlmBtn").click();
          await waitForUi(page, () => /已清除/.test(document.querySelector("#llmKeyStatus")?.textContent || ""));
          await waitForUi(page, () => !document.querySelector("#clearLlmBtn")?.disabled);
          const saved = await app.evaluate(() => globalThis.__hiE2eSavedSettings && globalThis.__hiE2eSavedSettings.at(-1));
          assert.equal(saved.clearApiKey, true);
        }
      }
    });

    // 后续所有结果都经真实「开始注入」按钮与 IPC 事件流，不直接调用 renderHomeworkInjectorResult。
    await page.locator("#type").selectOption("paper");
    await page.locator("#contentMode").selectOption("full");
    await page.locator("#model").selectOption(DEFAULT_MODEL);
    await (await revealControl(page, 'input[name="scorePolicy"][value="source"]')).check();
    await setPickPaths(app, sourcePaths);
    await page.locator("#filePicker").click();
    await waitForUi(page, () => document.querySelectorAll("#homework-injector-view #fileList .hi-file-row").length === 2);
    await page.locator(injScope("#url")).fill(TARGET_URL);
    await page.locator(injScope("#cookie")).fill(TEST_CREDENTIAL);
    await page.locator("#llmApiKey").fill(TEST_CREDENTIAL);
    await scenario("教师 paper/create 假 ID URL 可识别", async () => {
      assert.match(await page.locator("#urlHint").innerText(), /题卷/);
      assert.doesNotMatch(await page.locator("#urlHint").innerText(), /缺少|暂不支持|不正确/);
    });

    // 第一次运行：pause.flag 让夹具引擎停在「在途」状态，测试主动释放，不依赖任意 sleep。
    writeFixtureResult(fixtureIntegration, { logLines: LOG_LINES, result: paperResult });
    fs.writeFileSync(path.join(fixtureIntegration, "pause.flag"), "", "utf8");
    await page.locator("#runBtn").click();
    await waitForUi(page, () => document.querySelector("#runBtn")?.disabled === true);
    await statusMatches(page, /正在处理|处理中|正在执行|正在注入|运行中/);
    await scenario("运行参数保留源文件路径/源名与凭证内容且完全不带 jwt", async () => {
      const runs = await app.evaluate(() => (globalThis.__hiE2eRuns || []).slice());
      assert.equal(runs.length, 1, "在途时引擎应恰好收到一次调用");
      const body = runs[0];
      assert.equal(body.jwt, undefined, "即使 jwt 为空也不应发送这个字段");
      assert.equal(body.jwtFile, undefined);
      assert.equal(body.jwtContent, undefined);
      assert.equal(body.cookieContent, TEST_CREDENTIAL, "引擎应收到真实 Cookie 内容（经临时凭证文件，用后即删）");
      assert.equal(body.url, TARGET_URL);
      assert.equal(body.model, DEFAULT_MODEL);
      assert.equal(body.contentMode, "full");
      assert.deepEqual(body.filePaths, sourcePaths);
      assert.deepEqual(body.sourceNames, SOURCE_FILES.map((file) => file.name));
      for (let i = 0; i < sourcePaths.length; i++) {
        assert.equal(fs.readFileSync(sourcePaths[i], "utf8"), SOURCE_FILES[i].content, "引擎收到的路径应指向合成源文件");
      }
    });
    await scenario("在途状态和文件操作禁用", async () => {
      assert.equal(await page.locator("#runBtn").isDisabled(), true);
      assert.equal(await page.locator("#filePicker").isDisabled(), true);
      assert.equal(await page.locator("#clearFiles").isDisabled(), true);
      assert.ok(await page.locator(`${injScope("#fileList")} button`).count() > 0);
      assert.equal(await page.locator(`${injScope("#fileList")} button:enabled`).count(), 0);
      await statusMatches(page, /正在处理|处理中|正在执行|正在注入|运行中/);
    });
    fs.rmSync(path.join(fixtureIntegration, "pause.flag"), { force: true });
    await waitForUi(page, () => !document.querySelector("#runBtn")?.disabled, { timeout: 15000 });

    await scenario("成功日志完整且完成后按钮恢复", async () => {
      const log = await page.locator(injScope("#log")).textContent();
      for (const line of LOG_LINES) assert.ok(log.includes(line), `日志遗漏: ${line.slice(0, 12)}`);
      assert.equal(await page.locator("#runBtn").isEnabled(), true);
      assert.equal(await page.locator("#filePicker").isEnabled(), true);
      assert.equal(await page.locator(`${injScope("#fileList")} button:disabled`).count(), 0);
      await statusMatches(page, /已完成|执行完成/);
    });
    await scenario("31 题全部可折叠，summary 含名称分值，全文不截断", async () => {
      await required(page, "#previewList");
      const previews = page.locator("#previewList > details.item-preview");
      assert.equal(await previews.count(), 31, "不能只显示前 20 项");
      assert.equal(await previews.evaluateAll((nodes) => nodes.filter((el) => el.open).length), 0, "题目默认折叠");
      assert.equal(await page.locator("#resultEmpty").isVisible(), false);
      const summaries = await previews.locator(":scope > summary").allTextContents();
      assert.equal(summaries.length, 31);
      for (let i = 0; i < 31; i++) {
        assert.ok(summaries[i].includes(paperItems[i].scoreItemName), `第${i + 1}题标题丢失`);
        assert.match(summaries[i], /10\s*分/);
        assert.ok((await previews.nth(i).textContent()).includes(paperItems[i].evaluationDescription), `第${i + 1}题全文丢失`);
      }
      await previews.first().locator("summary").click();
      assert.equal(await previews.first().evaluate((el) => el.open), true);
      assert.ok((await previews.first().innerText()).includes(paperItems[0].evaluationDescription));
      await previews.first().locator("summary").click();
      assert.equal(await previews.first().evaluate((el) => el.open), false);
      await previews.last().locator("summary").click();
      assert.ok((await previews.last().innerText()).includes("全文末尾标记-题目-31"));
      await previews.last().locator("summary").click();
    });
    await scenario("Blob 下载文件名与 UTF-8 全文一致（will-download 捕获）", async () => {
      const button = await required(page, "#resultHeader #downloadRubricBtn");
      assert.equal(await button.evaluate((el) => el.hidden), false);
      const baseline = await app.evaluate(() => (globalThis.__hiE2eDownloads || []).length);
      await button.click();
      const record = await waitForDownloadRecord(app, baseline);
      assert.ok(String(record.url).startsWith("blob:"), `必须使用本地 Blob 下载，不出网: ${record.url}`);
      assert.equal(record.filename, FILE_NAME);
      await waitForDownloadFile(record.path, MARKDOWN);
      assert.equal(Buffer.compare(fs.readFileSync(record.path), Buffer.from(MARKDOWN, "utf8")), 0, "下载内容必须逐字节等于 rubricMarkdown");
    });
    await scenario("桌面详情全展开后结果盒/日志/页面高度仍有界", async () => {
      await required(page, "#previewList");
      const before = await page.evaluate(() => document.documentElement.scrollHeight);
      // 首尾的真实点击已验证交互；这里打开全部项进行最坏高度压力测试。
      await page.locator("#previewList > details").evaluateAll((nodes) => nodes.forEach((el) => { el.open = true; }));
      await boundedScroll(page, "#resultScroll");
      await boundedScroll(page, injScope("#log"));
      const box = await page.locator("#resultBox").boundingBox();
      assert.ok(box.height <= page.viewportSize().height + 200, `结果盒不能无限伸长: ${box.height}`);
      const after = await page.evaluate(() => document.documentElement.scrollHeight);
      assert.ok(after <= before + 160, `展开只应增加内部滚动，页面从 ${before} 增至 ${after}`);
      const headerBefore = await page.locator("#resultHeader").boundingBox();
      await page.locator("#resultScroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
      assert.ok(await page.locator("#resultScroll").evaluate((el) => el.scrollTop > 0));
      const headerAfter = await page.locator("#resultHeader").boundingBox();
      assert.ok(Math.abs(headerBefore.y - headerAfter.y) <= 2, "内部滚动不应带走标题与下载按钮");
    });
    await scenario("799px 单栏", () => assertLayout(page, 799, 1));
    await scenario("390px 长内容无水平溢出，展开不撑长页面", async () => {
      await assertLayout(page, 390, 1);
      await noHorizontalOverflow(page);
      await required(page, "#previewList");
      assert.equal(await page.locator("#previewList > details.item-preview").count(), 31);
      await page.locator("#previewList > details").evaluateAll((nodes) => nodes.forEach((el) => { el.open = false; }));
      const before = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.locator("#previewList > details").evaluateAll((nodes) => nodes.forEach((el) => { el.open = true; }));
      await boundedScroll(page, "#resultScroll");
      await boundedScroll(page, injScope("#log"));
      await noHorizontalOverflow(page);
      const box = await page.locator("#resultBox").boundingBox();
      assert.ok(box.height <= 1044, `移动端结果盒必须有界: ${box.height}`);
      const after = await page.evaluate(() => document.documentElement.scrollHeight);
      assert.ok(after <= before + 160, `移动端全展开令页面从 ${before} 增至 ${after}`);
    });
    await scenario("结果/日志安全转义，不执行 HTML 注入", async () => {
      assert.equal(await page.evaluate(() => window.__injectorXss), 0);
      assert.equal(await page.locator('#result script, #result img, #result svg, #homework-injector-view #log script, #homework-injector-view #log img, #homework-injector-view #log svg').count(), 0);
      assert.ok((await page.locator("#result").textContent()).includes(ATTACK), "恶意文本应按字面保留");
      assert.ok((await page.locator(injScope("#log")).textContent()).includes(ATTACK));
      assert.deepEqual(hostileRequests, [], "转义失败不应尝试加载恶意外部资源");
    });

    // 第二次运行（失败路径）：fail.flag 让夹具引擎抛「合成失败：网关超时」；pause.flag 先停在途态验证清空。
    await page.setViewportSize({ width: 1600, height: 900 });
    writeFixtureResult(fixtureIntegration, { logLines: ["第二次合成运行开始"], result: paperResult });
    fs.writeFileSync(path.join(fixtureIntegration, "fail.flag"), "", "utf8");
    fs.writeFileSync(path.join(fixtureIntegration, "pause.flag"), "", "utf8");
    await page.locator("#runBtn").click();
    await waitForUi(page, () => document.querySelector("#runBtn")?.disabled === true);
    await scenario("第二次运行开始即清除旧成功结果与下载入口", async () => {
      assert.equal((await page.locator("#result").textContent()).trim(), "", "旧成功结果必须清除，不能仅遮住");
      assert.equal(await page.locator("#previewList > details").count(), 0);
      assert.equal(await (await required(page, "#downloadRubricBtn")).evaluate((el) => el.hidden), true);
      await statusMatches(page, /正在处理|处理中|正在执行|正在注入|运行中/);
    });
    fs.rmSync(path.join(fixtureIntegration, "pause.flag"), { force: true });
    await waitForUi(page, () => !document.querySelector("#runBtn")?.disabled, { timeout: 15000 });
    fs.rmSync(path.join(fixtureIntegration, "fail.flag"), { force: true });
    await scenario("第二次运行失败：空结果、失败状态、日志与按钮恢复", async () => {
      assert.equal(await currentRunCount(app), 2);
      assert.equal(await page.locator("#runBtn").isEnabled(), true);
      assert.equal(await page.locator("#filePicker").isEnabled(), true);
      assert.equal(await page.locator(`${injScope("#fileList")} button:disabled`).count(), 0);
      assert.equal(await page.locator("#runBtn .hi-spinner").count(), 0);
      const log = await page.locator(injScope("#log")).innerText();
      assert.match(log, /第二次合成运行开始/);
      assert.match(log, /合成错误：合成失败：网关超时/);
      assert.ok(!log.includes("合成日志-001"), "第二次日志不能混入上次成功日志");
      assert.equal(await page.locator("#resultBox").isVisible(), true);
      assert.equal((await page.locator("#result").textContent()).trim(), "");
      assert.equal(await (await required(page, "#resultEmpty")).isVisible(), true);
      assert.equal(await (await required(page, "#downloadRubricBtn")).evaluate((el) => el.hidden), true);
      await statusMatches(page, /执行失败|运行失败|失败/);
    });

    let thesisRunIndex = 2; // runs[2] = dimension，runs[3] = gradient
    for (const scoreMode of ["dimension", "gradient"]) {
      const dimension = scoreMode === "dimension";
      const items = dimension ? thesisDimensionItems : thesisGradientItems;
      const result = dimension ? thesisDimensionResult : thesisGradientResult;
      await page.locator("#type").selectOption("thesis");
      await page.locator("#scoreMode").selectOption(scoreMode);
      writeFixtureResult(fixtureIntegration, { logLines: [`第${thesisRunIndex + 1}次合成运行开始`], result });
      await page.locator("#runBtn").click();
      await waitForUi(page, () => !document.querySelector("#runBtn")?.disabled, { timeout: 15000 });
      await scenario(`thesis ${scoreMode} 请求`, async () => {
        const body = await app.evaluate(({}, index) => (globalThis.__hiE2eRuns || [])[index], thesisRunIndex);
        assert.equal(body.type, "thesis");
        assert.equal(body.scoreMode, scoreMode);
        assert.equal(body.contentMode, "full");
        assert.equal(body.jwt, undefined);
      });
      await scenario(`thesis ${scoreMode} 完整可折叠预览，无文档时下载隐藏`, async () => {
        assert.match(await page.locator("#result").innerText(), dimension ? /维度评分/ : /梯度评分/);
        const previews = page.locator("#previewList > details.item-preview");
        assert.equal(await previews.count(), items.length);
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const preview = previews.nth(i);
          const summary = await preview.locator("summary").innerText();
          assert.ok(summary.includes(dimension ? item.evaluationDimension : item.gradedName));
          if (dimension) assert.ok(summary.includes(String(item.dimensionFullMark)));
          else {
            assert.ok(summary.includes(String(item.gradedRangeMin)));
            assert.ok(summary.includes(String(item.gradedRangeMax)));
          }
          await preview.locator("summary").click();
          assert.ok((await preview.innerText()).includes(dimension ? item.evaluationDescription : item.gradedDescription));
        }
        assert.equal(await (await required(page, "#downloadRubricBtn")).evaluate((el) => el.hidden), true);
        assert.equal(await page.locator("#downloadRubricBtn").isVisible(), false);
        await statusMatches(page, /已完成|执行完成/);
      });
      thesisRunIndex += 1;
    }

    // 旧版「所有 API 隔离且无脚本异常/密钥缓存/意外弹窗」的等价替代：HTTP mock 场景删除后，
    // 由夹具引擎替身 + 出网哨兵 + 零 pageerror/弹窗/凭证残留证明原生链路隔离。
    await scenario("原生链路隔离：无脚本异常/密钥缓存/意外弹窗（替代旧 mock 隔离场景）", async () => {
      assert.equal(await currentRunCount(app), 4);
      assert.equal(await app.evaluate(() => (globalThis.__hiE2eDownloads || []).length), 1, "全程仅应发生一次下载");
      assert.deepEqual(dialogs, ["请选择源文件"]);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(hostileRequests, []);
      assert.equal(await page.evaluate(() => window.__injectorXss), 0);
      const storage = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
      assert.ok(!storage.includes(TEST_CREDENTIAL), "密钥/Cookie 不应进入浏览器缓存");
      assert.ok(!(await page.locator(injScope("#log")).innerText()).includes(TEST_CREDENTIAL), "密钥/Cookie 不应进入日志");
      const dataDir = path.join(USER_DATA_DIR, "homework-injector");
      assert.equal(fs.existsSync(dataDir), true, "主进程服务数据目录应已创建");
      const names = listTreeNames(dataDir);
      assert.equal(names.some((name) => /settings|secret|cookie|jwt/i.test(name)), false, `凭证/设置文件不应残留: ${names.join(", ")}`);
      assert.equal(fs.readdirSync(path.join(dataDir, "tmp")).filter((name) => /cookie|jwt/i.test(name)).length, 0, "临时凭证文件必须用后即删");
    });
  } finally {
    for (const flag of ["pause.flag", "fail.flag"]) {
      try { fs.rmSync(path.join(fixtureIntegration, flag), { force: true }); } catch { /* 清理失败不影响汇总 */ }
    }
    const cleanupErrors = [];
    if (app) await app.close().catch((error) => cleanupErrors.push(error));
    if (fixtureRoot) {
      await fs.promises.rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((error) => cleanupErrors.push(error));
    }
    for (const error of cleanupErrors) console.error(`清理失败: ${error.stack || error}`);
    if (cleanupErrors.length) process.exitCode = 1;
  }
  console.log(`\n作业注入原生视图 E2E：${passed} 通过，${failures.length} 失败`);
  if (failures.length) process.exitCode = 1;
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
