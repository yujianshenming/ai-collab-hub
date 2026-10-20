# 作业注入内置化 Step 3（界面原生：服务进主进程、IPC 直连、退役 HTTP/iframe/分享包）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把作业注入从「本机 Node 侧车（HTTP+token）+ iframe 网页」彻底改为工作台原生：引擎编排进主进程（`homework-injector-service.js`）、渲染层经 IPC 直连、界面改写为工作台原生 DOM；删除 webui.js/webui.html/独立启动器/分享打包脚本/分享说明。

**Architecture:** 新增主进程模块 `homework-injector-service.js`（require 集成目录 `core.js`，承载原 webui.js 的全部编排职责：数据目录、临时凭证文件、LLM 设置、模型列表、runInject 事件流、错误脱敏；工厂模式、依赖可注入以便单测）。main.js 只做「解析集成目录 → 建服务实例 → IPC 注册 → 事件转发」，删除全部端口/token/健康轮询/子进程机制。renderer.js 原生视图移植 webui.html 的全部交互（保留关键 id 与 XSS 单点转义），样式以 `#homework-injector-view` 作用域化。注入引擎在主进程内运行（设计已批准）；测试用「require 缓存注入假 core」驱动 UI e2e，不引入生产测试缝。

**Tech Stack:** Electron 36 主进程（require 集成目录 CommonJS）、node:test、playwright-core `_electron`（`app.evaluate` 注入 require 缓存）、现有 tokenbox 原生视图范式（innerHTML+escapeHtml+一次性事件绑定）。

**设计依据:** `docs/superpowers/specs/2026-10-10-homework-injection-grading-migration-design.md` §5 Step 3、§6 边界、§7 阶段二验收。前置：Step 1/2 已完成（侧车已零安装运行）。

**相对已批准设计的执行偏差（须在 T7 文档与变更记录中如实体现）:**
1. **不实现 `homework-injector:inject:cancel`**：`core.runInject` 无任何取消机制（无 AbortSignal/全局 flag，侦察核实），现行网页也无停止按钮——取消属新增能力而非迁移，按 YAGNI 撤销该设计项，保持行为等价（运行中按钮禁用）。
2. **零安装 e2e 语义调整**：引擎转入进程后不再有「子进程启动」可测；平台 API 基址 `https://cloudapi.polymas.com` 在 `polymasClient.js:8` 硬编码，无法用本地 mock 走真实注入。零安装 e2e 改为：剥离 PATH 下走原生视图 + 真实 `models`/`llm-settings` IPC + `status.available=true`（真实数据路径 + 真实 DPAPI），真实平台注入仍按既有规则「人工验收」。
3. **UI e2e 的引擎替身方式**：旧布局 e2e 用浏览器层 `page.route` mock；原生下改为 `app.evaluate` 向主进程 `require.cache` 预注入假 `core.js`/`lib/llm.js`（无生产代码改动）。

**交付纪律（覆盖通用模板的 Commit 步骤）:** 不 `git add`/不 commit/不 push；「Commit」替换为「记录改动清单」；记录与长日志放 `temp/`；Electron E2E 串行单独跑；工作树同时有并行 agent 工作流，不触碰其文件（`agent-*`、`llm-model-registry*`、`model-catalog*`、`model-picker*` 等）。

**实测事实（2026-10-12 侦察）:**
- webui.js 路由/编排逐字段已盘点；`explainLlmError` 出自 `lib/llm.js:183/:219`；`getLlmSettingsStatus/saveLlmSettings/loadLlmSettings/validateEndpoint` 出自 `lib/llmSettings.js`；`testConnection` 出自 `lib/llm.js`；`/api/models` 读集成目录 `config.json`（默认模型 `gpt-5.6-luna` 在 config.json:5）。
- `core.runInject`：库内 `__dirname` 用法依赖集成目录，主进程 require 无碍；内部 `console.log` 会进主进程 stdout（噪音，可接受）。
- 关键 id 契约（e2e 与旧 UI 共用，原生版保留）：`#runStatus/#resultBox/#resultHeader/#resultEmpty/#resultScroll/#result/#downloadRubricBtn/#log/#platformSettings/#url/#cookie/#modelSettings/#model/#llmEndpoint/#llmApiKey/#llmKeyStatus/#testLlmBtn/#clearLlmBtn/#file/#fileList/#name/#type/#scoreModeField/#scoreMode/#mode/#genModeField/#genMode/#contentMode/#namePolicy/#advancedOptions/#scorePolicy(#sourceDefaultScore/#totalScore/#score/#scores)/#aiGenerate/#aiDesc/#runBtn/#previewList`；布局约束：≥1200px 双栏、799px 单栏、390px 无横向溢出、`#resultScroll`/`#log` 区域内部滚动、`#resultHeader` 不随滚动。
- 旧布局 e2e 662 行、29 个 scenario + bootstrap（断言清单见该文件；重写时逐条对照）。
- 主进程先例：`dialog:pick-files`(main.js:4161)、`sendToRenderer`(1071)、IPC 注册区(5223-5234)、退出钩子(5654/5661)；preload 事件先例 `onAgentEvent`(90)；renderer helper `escapeHtml`(4468)。

---

### Task 1: 基线 + 契约测试改写 + 服务模块单测（红）

**Files:**
- Create: `temp/step3-status-before.txt`
- Modify: `tests/homework-injector-integration-contract.test.js`（整文件重写）
- Modify: `tests/homework-injector-llm-settings.test.js`（删除 spawn webui.js 的 HTTP 段）
- Create: `tests/homework-injector-service.test.js`

- [ ] **Step 1: 基线快照**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
git status --short > temp/step3-status-before.txt
git rev-parse HEAD >> temp/step3-status-before.txt
```

追加已知基线注释：`# baseline 2026-10-12 (Step 3 start): npm run check PASS; npm test 533 (532 pass/1 skip/0 fail, 含并行 agent 工作流新增); Step1/2 完成`。

- [ ] **Step 2: 整体重写 `tests/homework-injector-integration-contract.test.js`**

新文件完整内容如下（替换原 8 个 test；保留原 T5/T6/T8 的既有断言语义并归并为两个 test；其余为新架构断言）：

```js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const integration = path.join(ROOT, "integrations", "homework-injector");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

test("homework injector runs in-process through the workbench service layer", () => {
  const main = read("main.js");
  const preload = read("preload.js");
  const renderer = read("renderer.js");
  const index = read("index.html");
  const service = read("homework-injector-service.js");

  assert.match(service, /createHomeworkInjectorService/);
  assert.match(service, /require\(path\.join\(integrationRoot, "core\.js"\)\)/);
  assert.doesNotMatch(service, /require\("node:http"\)|auth-token|timingSafeEqual|x-workbench-token/i);

  assert.match(main, /require\("\.\/homework-injector-service\.js"\)/);
  assert.match(main, /homework-injector:pick-files/);
  assert.match(main, /homework-injector:models/);
  assert.match(main, /homework-injector:llm-settings:get/);
  assert.match(main, /homework-injector:llm-settings:save/);
  assert.match(main, /homework-injector:llm:test/);
  assert.match(main, /homework-injector:inject:start/);
  assert.match(main, /homework-injector:event/);
  assert.doesNotMatch(main, /webui\.js/);
  assert.doesNotMatch(main, /homeworkInjectorNodeCandidates/);
  assert.doesNotMatch(main, /killHomeworkInjectorProcessTree/);
  assert.doesNotMatch(main, /spawnHomeworkInjectorNode/);

  assert.match(preload, /pickHomeworkInjectorFiles/);
  assert.match(preload, /getHomeworkInjectorModels/);
  assert.match(preload, /saveHomeworkInjectorLlmSettings/);
  assert.match(preload, /testHomeworkInjectorLlm/);
  assert.match(preload, /startHomeworkInjector/);
  assert.match(preload, /onHomeworkInjectorEvent/);
  assert.doesNotMatch(preload, /stopHomeworkInjector/);

  assert.match(renderer, /HOMEWORK_INJECTOR_ID/);
  assert.match(renderer, /renderHomeworkInjectorCenter/);
  assert.match(renderer, /renderHomeworkInjectorResult/);
  assert.doesNotMatch(renderer, /homework-injector-frame/);
  assert.match(index, /id="homework-injector-view"/);
  assert.match(index, /id="runStatus"/);
  assert.match(index, /id="resultScroll"/);
  assert.match(index, /id="platformSettings"/);
  assert.match(index, /id="modelSettings"/);
  assert.match(index, /id="contentMode"/);
  assert.match(index, /id="downloadRubricBtn"/);
  const injectorSection = index.slice(index.indexOf('id="homework-injector-view"'), index.indexOf('id="diagnostics-view"'));
  assert.ok(injectorSection.length > 0 && index.indexOf('id="diagnostics-view"') > index.indexOf('id="homework-injector-view"'), "必须能定位注入器 section");
  assert.doesNotMatch(injectorSection, /homework-injector-frame|allow-downloads|sandbox=/, "注入器 section 不得再有 iframe 相关痕迹（批阅 iframe 的退役属 Step 4）");

  for (const retired of ["webui.js", "webui.html", "start-homework-injector.cmd", "package-share.ps1", "README-SHARE.md"]) {
    assert.equal(fs.existsSync(path.join(integration, retired)), false, `${retired} 必须退役`);
  }
  assert.equal(fs.existsSync(path.join(integration, "core.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "inject.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "lib", "fileParser.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "tmp")), false);

  const injectorPackageJson = JSON.parse(fs.readFileSync(path.join(integration, "package.json"), "utf8"));
  assert.equal("main" in injectorPackageJson, false);
  assert.equal("scripts" in injectorPackageJson, false);
  const packageJson = JSON.parse(read("package.json"));
  const extraResources = packageJson.build?.extraResources || [];
  assert.ok(extraResources.some((entry) => entry.to === "integrations/homework-injector"));
});

test("homework injector keeps engine and credential boundaries intact", () => {
  const core = read("integrations/homework-injector/core.js");
  const polymas = read("integrations/homework-injector/lib/polymasClient.js");
  const llmSettings = read("integrations/homework-injector/lib/llmSettings.js");
  const fileParser = read("integrations/homework-injector/lib/fileParser.js");
  assert.match(core, /renderRichBlocks/);
  assert.match(core, /normalizeInjectionContentMode/);
  assert.match(core, /questions-only/);
  assert.match(core, /document-rubric/);
  assert.match(core, /parseRubricDocument/);
  assert.match(core, /namePolicy/);
  assert.match(core, /platformScoreItems/);
  assert.match(polymas, /IMAGE_UPLOAD_PATH\s*=\s*['"]\/basic-resource\/file\/easy\/upload['"]/);
  assert.match(polymas, /new FormData\(\)/);
  assert.match(polymas, /identifyCode/);
  assert.match(polymas, /ossUrl/);
  assert.doesNotMatch(polymas, /opts\.uploadUrl/);
  assert.match(llmSettings, /ProtectedData/);
  assert.match(llmSettings, /apiKeyProtected/);
  assert.match(fileParser, /PERSONAL_WORKBENCH_INJECTOR_PYTHON/);
  assert.match(fileParser, /delete pyEnv\.PYTHONHOME/);
});

test("image upload client uses the fixed resource endpoint and HTTPS OSS URL", async () => {
  const client = require(path.join(integration, "lib", "polymasClient.js"));
  const originalFetch = global.fetch;
  let request = null;
  global.fetch = async (url, options) => {
    request = { url, options };
    assert.equal(options.method, "POST");
    assert.match(String(options.headers.Cookie), /a=b/);
    assert.equal(options.body.get("showName"), "test.png");
    return {
      status: 200,
      text: async () => JSON.stringify({
        code: 200,
        success: true,
        data: { fileId: "file-1", ossUrl: "https://cdn.example/test.png", fileName: "test.png" }
      })
    };
  };
  try {
    const out = await client.uploadImageAsset({
      cookieStr: "a=b",
      folderId: "library-1",
      prepared: { bytes: Buffer.from("abc"), mime: "image/png", fileName: "test.png" }
    });
    assert.equal(out.fileId, "file-1");
    assert.equal(out.ossUrl, "https://cdn.example/test.png");
  } finally {
    global.fetch = originalFetch;
  }
});

test("API 描述生成返回空/过短内容时保留本地默认说明", async () => {
  const client = require(path.join(integration, "lib", "polymasClient.js"));
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "homework-desc-fallback-"));
  const cookieFile = path.join(root, "cookie.txt");
  const payload = Buffer.from(JSON.stringify({ userNid: "user-1" })).toString("base64url");
  fs.writeFileSync(cookieFile, `ai-poly=a.${payload}.c; AI-POLY-UINFO=${encodeURIComponent(JSON.stringify({ schoolId: "school-1" }))}`, "utf8");
  const originalFetch = global.fetch;
  const requests = [];
  const localDescription = "本批阅用于《第十章课后习题》，共31题，总分310分。请依据各题评分细则逐题评分。";
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    requests.push({ pathname, body: JSON.parse(options.body) });
    const data = pathname.endsWith("/create/agent")
      ? { code: 200, data: "instance-1" }
      : pathname.endsWith("/call/tool")
        ? { code: 200, data: { text: "短" } }
        : { code: 200, data: {} };
    return { status: 200, text: async () => JSON.stringify(data) };
  };
  try {
    const result = await client.createAgent({
      url: "https://hike-teaching-center.polymas.com/agent-course-full/course/resource/paper/create?agentId=agent-1&libraryId=library-1&businessId=course-1&agentCode=exam_paper",
      cookieFile,
      instanceName: "第十章课后习题",
      desc: localDescription,
      aiDesc: true,
      businessConfig: {}
    });
    assert.equal(result.desc, localDescription);
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 3: 改写 `tests/homework-injector-llm-settings.test.js`**

把其中 spawn `webui.js` 的 HTTP 段落（约 L156-195：启动侧车、请求 `/api/llm-settings`、`/api/llm/test` 的断言）整体删除；保留并确认其余针对 `lib/llmSettings.js` 与 `lib/llm.js` 的直接单测不动（HTTP 层行为由 `homework-injector-service.test.js` 接管）。文件尾部补一行注释：`// 侧车 HTTP 层已退役；设置接口的行为由 tests/homework-injector-service.test.js 覆盖。`

- [ ] **Step 4: 新建服务模块单测（红）`tests/homework-injector-service.test.js`**

```js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createHomeworkInjectorService } = require("../homework-injector-service.js");

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "homework-injector-service-"));
  const integrationRoot = path.join(root, "integration");
  const dataRoot = path.join(root, "data");
  fs.mkdirSync(path.join(integrationRoot, "lib"), { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  globalThis.__coreCalls = [];
  globalThis.__savedKeys = [];
  globalThis.__llmTested = [];
  fs.writeFileSync(path.join(integrationRoot, "config.json"), JSON.stringify({ llm: { model: "gpt-test-model", models: ["gpt-test-model", "gpt-other"] } }), "utf8");
  const calls = { runInject: [], savedKeys: [], tested: [] };
  fs.writeFileSync(path.join(integrationRoot, "core.js"), `
    module.exports = {
      runInject: async (p) => {
        globalThis.__coreCalls.push({ filePaths: p.filePaths, cookie: p.cookieFile ? require("fs").readFileSync(p.cookieFile, "utf8") : null, jwt: p.jwtFile ? require("fs").readFileSync(p.jwtFile, "utf8") : null, contentMode: p.contentMode, model: p.model, llmApiKey: p.llmApiKey, totalScore: p.totalScore });
        p.onLog && p.onLog("fake-log-line");
        return { name: p.name || "fake", type: "paper", totalScore: 31 };
      }
    };
  `, "utf8");
  fs.writeFileSync(path.join(integrationRoot, "lib", "llm.js"), `
    module.exports = {
      explainLlmError: (e) => "MAPPED:" + (e && e.message || e),
      testConnection: async ({ endpoint, apiKey, model }) => { globalThis.__llmTested.push({ endpoint, apiKey, model }); return { latencyMs: 12 }; }
    };
  `, "utf8");
  fs.writeFileSync(path.join(integrationRoot, "lib", "llmSettings.js"), `
    const state = { endpoint: "", apiKeyProtected: "", configured: false };
    module.exports = {
      DEFAULT_ENDPOINT: "https://llm-service.polymas.com/api/openai/v1/chat/completions",
      loadLlmSettings: () => ({ endpoint: state.endpoint, apiKey: state.apiKeyProtected ? "decrypted" : "" }),
      saveLlmSettings: (root, { endpoint, apiKey, clearApiKey }) => { globalThis.__savedKeys.push({ endpoint, apiKey, clearApiKey: !!clearApiKey }); state.endpoint = endpoint || state.endpoint; state.apiKeyProtected = apiKey ? "protected" : ""; state.configured = !!state.apiKeyProtected; return { endpoint: state.endpoint, configured: state.configured }; },
      getLlmSettingsStatus: () => ({ endpoint: state.endpoint, configured: state.configured }),
      validateEndpoint: (value) => String(value || "").trim()
    };
  `, "utf8");
  return { root, integrationRoot, dataRoot, calls };
}

test("service maps run parameters, streams logs and cleans temp credential files", async () => {
  const fx = makeFixture();
  const service = createHomeworkInjectorService({ integrationRoot: fx.integrationRoot, dataRoot: fx.dataRoot });
  const sourceFile = path.join(fx.root, "题目.txt");
  fs.writeFileSync(sourceFile, "第1题（10分）", "utf8");
  const events = [];
  const result = await service.runInject({
    filePaths: [sourceFile],
    sourceNames: ["题目.txt"],
    url: "https://example.invalid/paper",
    cookie: "a=b",
    jwt: "j.w.t",
    contentMode: "questions-only",
    model: "gpt-test-model",
    totalScore: "31",
    llmApiKey: "sk-test"
  }, { onEvent: (event) => events.push(event) });
  assert.equal(result.totalScore, 31);
  assert.equal(events.some((event) => event.type === "log" && event.line === "fake-log-line"), true);
  assert.equal(globalThis.__coreCalls.length, 1);
  assert.equal(globalThis.__coreCalls[0].cookie, "a=b");
  assert.equal(globalThis.__coreCalls[0].jwt, "j.w.t");
  assert.equal(globalThis.__coreCalls[0].contentMode, "questions-only");
  assert.equal(globalThis.__coreCalls[0].totalScore, 31);
  const tmpDir = path.join(fx.dataRoot, "tmp");
  assert.equal(fs.existsSync(tmpDir), true);
  assert.equal(fs.readdirSync(tmpDir).filter((name) => /cookie|jwt/.test(name)).length, 0);
  assert.equal(globalThis.__savedKeys.length, 1);
  assert.equal(globalThis.__savedKeys[0].apiKey, "sk-test");
  fs.rmSync(fx.root, { recursive: true, force: true });
});

test("service reads models, wraps llm settings and maps errors", async () => {
  const fx = makeFixture();
  const service = createHomeworkInjectorService({ integrationRoot: fx.integrationRoot, dataRoot: fx.dataRoot });
  const models = service.getModels();
  assert.equal(models.defaultModel, "gpt-test-model");
  assert.deepEqual(models.models, ["gpt-test-model", "gpt-other"]);
  const statusBefore = service.getLlmSettingsStatus();
  assert.equal(statusBefore.configured, false);
  const saved = service.saveLlmSettings({ endpoint: "https://x.invalid/v1/chat/completions", apiKey: "k1" });
  assert.equal(saved.configured, true);
  const tested = await service.testLlm({ apiKey: "k1", model: "gpt-test-model" });
  assert.equal(tested.latencyMs, 12);
  assert.throws(() => createHomeworkInjectorService({ integrationRoot: path.join(fx.root, "no-such-integration"), dataRoot: fx.dataRoot }));
  assert.match(service.mapError(new Error("boom")), /MAPPED:/);
  fs.rmSync(fx.root, { recursive: true, force: true });
});

test("service rejects concurrent runs", async () => {
  const fx = makeFixture();
  const service = createHomeworkInjectorService({ integrationRoot: fx.integrationRoot, dataRoot: fx.dataRoot });
  const sourceFile = path.join(fx.root, "题目.txt");
  fs.writeFileSync(sourceFile, "第1题（10分）", "utf8");
  const first = service.runInject({ filePaths: [sourceFile], cookie: "a=b" }, { onEvent: () => {} });
  await assert.rejects(() => service.runInject({ filePaths: [sourceFile], cookie: "a=b" }, { onEvent: () => {} }), /已在执行/);
  await first;
  fs.rmSync(fx.root, { recursive: true, force: true });
});
```

- [ ] **Step 5: 运行确认红**

```bash
node --test tests/homework-injector-integration-contract.test.js
node --test tests/homework-injector-service.test.js
node --test tests/homework-injector-llm-settings.test.js
```

Expected: 契约测试全红（`homework-injector-service.js` 不存在导致 read 抛错、main.js 无新 IPC 等）；服务单测全红（模块不存在）；llm-settings 测试转绿（仅删除了 HTTP 段）。

- [ ] **Step 6: 记录（不提交）**

追加：`changed: tests/homework-injector-integration-contract.test.js(rewrite), tests/homework-injector-llm-settings.test.js(HTTP段删除), tests/homework-injector-service.test.js(new)`

---

### Task 2: 服务模块实现 + main.js 接线 + preload（服务单测转绿）

**Files:**
- Create: `homework-injector-service.js`
- Modify: `main.js`（接线 + 删除全部注入器侧车机制）
- Modify: `preload.js`

- [ ] **Step 1: 新建 `homework-injector-service.js`（完整实现）**

```js
// homework-injector-service.js — 作业注入引擎的服务层（主进程内运行）。
// 承载原 webui.js HTTP 侧的全部编排职责：数据目录与临时凭证文件、LLM 设置、
// 模型列表、runInject 编排与日志事件、错误脱敏。界面经 IPC 调用；
// 不再有 HTTP 服务、端口、令牌或子进程。依赖以 integrationRoot 为根注入，便于单测。
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function createHomeworkInjectorService({ integrationRoot, dataRoot }) {
  if (!integrationRoot) throw new Error("作业注入集成目录未解析");
  if (!dataRoot) throw new Error("作业注入数据目录未提供");
  const integration = path.resolve(integrationRoot);
  const data = path.resolve(dataRoot);
  const tmpDir = path.join(data, "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });

  const core = require(path.join(integrationRoot, "core.js"));
  const llm = require(path.join(integration, "lib", "llm.js"));
  const llmSettings = require(path.join(integration, "lib", "llmSettings.js"));

  let running = false;

  function readConfig() {
    return JSON.parse(fs.readFileSync(path.join(integration, "config.json"), "utf8"));
  }

  function getModels() {
    const config = readConfig();
    return {
      models: Array.isArray(config?.llm?.models) ? config.llm.models : [],
      defaultModel: config?.llm?.model || ""
    };
  }

  function getLlmSettingsStatus() {
    return llmSettings.getLlmSettingsStatus(data);
  }

  function saveLlmSettings(payload = {}) {
    const stored = llmSettings.loadLlmSettings(data);
    const endpoint = String(payload.endpoint || stored.endpoint || llmSettings.DEFAULT_ENDPOINT).trim();
    return llmSettings.saveLlmSettings(data, {
      endpoint,
      apiKey: String(payload.apiKey || "").trim(),
      clearApiKey: payload.clearApiKey === true
    });
  }

  async function testLlm(payload = {}) {
    const stored = llmSettings.loadLlmSettings(data);
    const endpoint = llmSettings.validateEndpoint(String(payload.endpoint || stored.endpoint || llmSettings.DEFAULT_ENDPOINT).trim());
    const apiKey = String(payload.apiKey || "").trim() || stored.apiKey;
    const model = String(payload.model || "").trim() || readConfig()?.llm?.model || "";
    const result = await llm.testConnection({ endpoint, apiKey, model });
    if (String(payload.apiKey || "").trim()) {
      llmSettings.saveLlmSettings(data, { endpoint, apiKey: String(payload.apiKey).trim() });
    }
    return { ok: true, endpoint, configured: Boolean(apiKey), model, latencyMs: result?.latencyMs ?? null };
  }

  function writeTempCredential(kind, content) {
    const file = path.join(tmpDir, `${Date.now()}_${crypto.randomBytes(6).toString("hex")}_${kind}.txt`);
    fs.writeFileSync(file, String(content).trim(), "utf8");
    return file;
  }

  async function runInject(params = {}, { onEvent = () => {} } = {}) {
    if (running) throw new Error("注入任务已在执行");
    const filePaths = Array.isArray(params.filePaths) ? params.filePaths.map((item) => path.resolve(String(item))) : [];
    if (!filePaths.length) throw new Error("缺少文件");
    for (const filePath of filePaths) {
      if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) throw new Error(`文件不存在：${path.basename(filePath)}`);
    }
    const cookie = String(params.cookie || "").trim();
    if (!cookie) throw new Error("Cookie 不能为空（每次使用需粘贴最新 Cookie）");
    const sourceNames = Array.isArray(params.sourceNames) && params.sourceNames.length === filePaths.length
      ? params.sourceNames.map((name) => String(name))
      : filePaths.map((filePath) => path.basename(filePath));
    const stored = llmSettings.loadLlmSettings(data);
    const requestEndpoint = String(params.llmEndpoint || stored.endpoint || llmSettings.DEFAULT_ENDPOINT).trim();
    const requestApiKey = String(params.llmApiKey || "").trim() || stored.apiKey;
    running = true;
    const tempFiles = [];
    try {
      const cookieFile = writeTempCredential("cookie", cookie);
      tempFiles.push(cookieFile);
      let jwtFile;
      if (String(params.jwt || "").trim()) {
        jwtFile = writeTempCredential("jwt", String(params.jwt));
        tempFiles.push(jwtFile);
      }
      const number = (value, fallback) => (value !== undefined && value !== null && value !== "" ? Number(value) : fallback);
      const result = await core.runInject({
        filePath: filePaths[0],
        filePaths,
        sourceNames,
        url: params.url,
        cookieFile,
        jwtFile,
        type: params.type || "auto",
        mode: params.mode || "api",
        contentMode: params.contentMode,
        model: params.model,
        llmEndpoint: llmSettings.validateEndpoint(requestEndpoint),
        llmApiKey: requestApiKey || undefined,
        direct: params.direct === true,
        scoreMode: params.scoreMode,
        scorePolicy: params.scorePolicy,
        namePolicy: params.namePolicy,
        totalScore: number(params.totalScore, undefined),
        score: number(params.score, undefined),
        scores: params.scores,
        batch: number(params.batch, undefined),
        name: params.name,
        aiGenerate: params.aiGenerate !== false,
        aiDesc: params.aiDesc !== false,
        term: number(params.term, undefined),
        onLog: (line) => onEvent({ type: "log", line: String(line) })
      });
      if (String(params.llmApiKey || "").trim()) {
        try {
          llmSettings.saveLlmSettings(data, { endpoint: requestEndpoint, apiKey: String(params.llmApiKey).trim() });
        } catch { /* 密钥保存失败不影响已完成的注入结果 */ }
      }
      return result;
    } finally {
      running = false;
      for (const file of tempFiles) {
        try { fs.rmSync(file, { force: true }); } catch { /* 清理失败不影响结果 */ }
      }
    }
  }

  function mapError(error) {
    let message = "";
    try {
      message = llm.explainLlmError(error) || "";
    } catch {
      message = "";
    }
    message = String(message || error?.message || error || "作业注入失败").replace(/Bearer\s+\S+/giu, "Bearer [已隐藏]");
    return message;
  }

  return { getModels, getLlmSettingsStatus, saveLlmSettings, testLlm, runInject, mapError, paths: { data, tmp: tmpDir } };
}

module.exports = { createHomeworkInjectorService };
```

- [ ] **Step 2: main.js 接线并删除侧车机制**

1. 在顶部 require 区（现有 `require("./…")` 相邻处）加：`const { createHomeworkInjectorService } = require("./homework-injector-service.js");`
2. 删除注入器侧车全部函数（以函数名定位，连续区间从 `function homeworkInjectorRootCandidates()` 到 `async function startHomeworkInjector()` 结束）：`homeworkInjectorRootCandidates`、`resolveHomeworkInjectorRoot`、`homeworkInjectorStatus`、`probeHomeworkInjectorHealth`、`waitForHomeworkInjectorHealth`、`homeworkInjectorNodeCandidates`、`spawnHomeworkInjectorNode`、`killHomeworkInjectorProcessTree`、`appendHomeworkInjectorOutput`、`homeworkInjectorLogDir`、`writeHomeworkInjectorLogLine`、`reportHomeworkInjectorError`、`stopHomeworkInjector`、`startHomeworkInjector`。注意：其余函数体内不要误删（批阅的同名函数族保留：`reserveLoopbackPort` 等）。
3. 原 `homeworkInjectorService` 状态对象（main.js:118-131 内）删除；替换为新的一段（放在批阅 service 对象附近或原位置）：

```js
let homeworkInjectorServiceInstance = null;

function resolveHomeworkInjectorRoot() {
  for (const candidate of homeworkInjectorRootCandidates()) {
    try {
      if (fs.statSync(path.join(candidate, "core.js")).isFile()
        && fs.statSync(path.join(candidate, "lib", "fileParser.js")).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return "";
}

function homeworkInjectorRootCandidates() {
  return [...new Set([
    process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT,
    app.isPackaged ? path.join(process.resourcesPath, "integrations", "homework-injector") : "",
    path.join(__dirname, "integrations", "homework-injector")
  ].filter(Boolean).map((candidate) => path.resolve(candidate)))];
}

function getHomeworkInjectorService() {
  if (homeworkInjectorServiceInstance) return homeworkInjectorServiceInstance;
  const root = resolveHomeworkInjectorRoot();
  if (!root) throw new Error("找不到作业注入集成文件，请确认 integrations/homework-injector 已随应用安装");
  const dataRoot = path.join(app.getPath("userData"), "homework-injector");
  fs.mkdirSync(dataRoot, { recursive: true });
  homeworkInjectorServiceInstance = createHomeworkInjectorService({
    integrationRoot: root,
    dataRoot
  });
  return homeworkInjectorServiceInstance;
}

function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}
```

（若 main.js 已有等价 `sendToRenderer`，删掉这里的重复定义并复用；以文件实际为准，先 Grep `sendToRenderer`。）

4. IPC 注册区：把原 `homework-injector:status/start/stop` 三个 handler 替换为：

```js
  ipcMain.handle("homework-injector:status", () => ({ available: Boolean(resolveHomeworkInjectorRoot()) }));
  ipcMain.handle("homework-injector:pick-files", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true, paths: [] };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择作业文档",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "作业文档", extensions: ["docx", "pdf", "doc", "txt", "md"] },
        { name: "全部文件", extensions: ["*"] }
      ]
    });
    return { canceled: picked.canceled, paths: picked.filePaths || [] };
  });
  ipcMain.handle("homework-injector:models", () => {
    try { return { success: true, ...getHomeworkInjectorService().getModels() }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:llm-settings:get", () => {
    try { return { success: true, ...getHomeworkInjectorService().getLlmSettingsStatus() }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:llm-settings:save", (_event, payload) => {
    try { return { success: true, ...getHomeworkInjectorService().saveLlmSettings(payload || {}) }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:llm:test", async (_event, payload) => {
    try { return { success: true, ...(await getHomeworkInjectorService().testLlm(payload || {})) }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:inject:start", async (_event, payload) => {
    try {
      const service = getHomeworkInjectorService();
      const result = await service.runInject(payload || {}, {
        onEvent: (event) => sendToRenderer("homework-injector:event", event)
      });
      return { success: true, result };
    } catch (error) {
      return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) };
    }
  });
  ipcMain.handle("homework-injector:stop", () => ({ success: true }));
```

并新增一个小 helper（放在 getHomeworkInjectorService 附近）：

```js
function getHomeworkInjectorServiceSafeMessage(error) {
  try {
    return getHomeworkInjectorService().mapError(error);
  } catch {
    return String(error?.message || error || "作业注入失败");
  }
}
```

注意：`getHomeworkInjectorServiceSafeMessage` 里对「服务未初始化且集成目录缺失」也会再触发 getHomeworkInjectorService → 抛错→ catch 返回原始消息，逻辑成立。
5. 退出钩子（约 5654/5661 处的 `stopHomeworkInjector()` 调用）删除；`homework-variance:*` 不动。

- [ ] **Step 3: preload.js 更新**

把 `getHomeworkInjectorStatus/startHomeworkInjector/stopHomeworkInjector` 三行替换为（放在原位置）：

```js
  getHomeworkInjectorStatus: () => ipcRenderer.invoke("homework-injector:status"),
  pickHomeworkInjectorFiles: () => ipcRenderer.invoke("homework-injector:pick-files"),
  getHomeworkInjectorModels: () => ipcRenderer.invoke("homework-injector:models"),
  getHomeworkInjectorLlmSettings: () => ipcRenderer.invoke("homework-injector:llm-settings:get"),
  saveHomeworkInjectorLlmSettings: (payload) => ipcRenderer.invoke("homework-injector:llm-settings:save", payload),
  testHomeworkInjectorLlm: (payload) => ipcRenderer.invoke("homework-injector:llm:test", payload),
  startHomeworkInjector: (payload) => ipcRenderer.invoke("homework-injector:inject:start", payload),
  onHomeworkInjectorEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("homework-injector:event", listener);
    return () => ipcRenderer.removeListener("homework-injector:event", listener);
  },
```

- [ ] **Step 4: 验证**

```bash
node --check main.js && node --check preload.js && node --check homework-injector-service.js
node --test tests/homework-injector-service.test.js        # 3/3 绿
node --test tests/homework-injector-llm-settings.test.js   # 绿
node tests/homework-injector-zero-install.e2e.js           # 预期红：e2e 仍调旧 API（下次任务重写）
```

Expected: check 通过；服务单测 3/3；llm-settings 绿；零安装 e2e 因 `startHomeworkInjector()` 语义变化而失败（属预期——该 e2e 在 Task 5 重写）。

- [ ] **Step 5: 记录（不提交）**

追加：`Task 2: service module + main wiring + preload done; service tests 3/3; sidecar machinery removed`

---

### Task 3: 界面原生（index.html + renderer.js + style.css）

**Files:**
- Modify: `index.html`（注入器 section 整体替换）
- Modify: `renderer.js`（注入器视图函数群体替换）
- Modify: `style.css`（注入器样式段重写）

**设计口径：** 保留 webui.html 的**全部交互与关键 id**（契约与既有行为等价性依赖它们），DOM 树整体搬进现有 `#homework-injector-view` section；CSS 端口后每条规则以 `#homework-injector-view` 作用域化（避免与工作台既有类名冲突）；JS 逻辑搬进 renderer.js 的 `renderHomeworkInjectorCenter` 同名函数族，使用既有 `escapeHtml` 做 XSS 单点转义。

- [ ] **Step 1: 替换 `index.html` 注入器 section（631-653 行）**

结构（保留外层 `section#homework-injector-view` 与 eyebrow/h1 头部；移除 status/empty/retry/iframe 三个元素，替换为原生工作区）：

```html
        <section id="homework-injector-view" class="homework-injector-view" aria-label="作业注入">
          <div class="homework-injector-head">
            <div>
              <span class="eyebrow">HOMEWORK INJECTOR</span>
              <h1>作业注入</h1>
              <p>上传题干和答案文档，按目标网页格式生成评分项并写入平台草稿。</p>
            </div>
          </div>
          <div class="hi-workspace" id="hiWorkspace">
            <div class="hi-setup-pane">
              <section class="hi-card">
                <h2>作业文档</h2>
                <div class="hi-file-actions">
                  <button id="filePicker" class="btn btn-sm" type="button">选择文件…</button>
                  <span id="fileCount" class="hi-helper">未选择文件</span>
                  <button id="clearFiles" class="btn btn-ghost btn-sm" type="button" hidden>清空已选文件</button>
                </div>
                <ul id="fileList" class="hi-file-list"></ul>
                <label class="hi-field">批阅名称
                  <input id="name" type="text" placeholder="默认使用原文件名" />
                </label>
              </section>
              <section id="platformSettings" class="hi-card">
                <h2>平台配置</h2>
                <label class="hi-field">作业页 URL
                  <input id="url" type="url" placeholder="粘贴 paper/create 页面地址" />
                  <span id="urlHint" class="hi-helper"></span>
                </label>
                <label class="hi-field">Cookie
                  <textarea id="cookie" rows="4" placeholder="每次使用需粘贴最新 Cookie"></textarea>
                </label>
              </section>
              <section id="modelSettings" class="hi-card">
                <h2>模型配置</h2>
                <label class="hi-field">模型
                  <span class="hi-inline">
                    <select id="model"></select>
                    <button id="refreshModelsBtn" class="btn btn-ghost btn-sm" type="button">刷新模型列表</button>
                  </span>
                </label>
                <label class="hi-field">API URL
                  <input id="llmEndpoint" type="url" />
                </label>
                <label class="hi-field">API Key
                  <input id="llmApiKey" type="password" placeholder="留空使用已保存密钥" />
                  <span id="llmKeyStatus" class="hi-helper"></span>
                </label>
                <div class="hi-inline">
                  <button id="testLlmBtn" class="btn btn-sm" type="button">测试连通性并保存</button>
                  <button id="clearLlmBtn" class="btn btn-ghost btn-sm" type="button">清除已保存密钥</button>
                </div>
              </section>
              <section class="hi-card">
                <h2>生成与注入</h2>
                <label class="hi-field">类型
                  <select id="type">
                    <option value="auto">自动识别</option>
                    <option value="paper">题卷</option>
                    <option value="thesis">论文/报告</option>
                  </select>
                </label>
                <label class="hi-field" id="scoreModeField" hidden>评分方式
                  <select id="scoreMode">
                    <option value="none">无</option>
                    <option value="dimension">维度</option>
                    <option value="gradient">梯度</option>
                  </select>
                </label>
                <label class="hi-field">注入方式
                  <select id="mode">
                    <option value="api">接口写入</option>
                    <option value="browser">浏览器填充</option>
                    <option value="llm-only">只生成不提交（llm-only）</option>
                  </select>
                </label>
                <label class="hi-field" id="genModeField" hidden>生成模式
                  <select id="genMode">
                    <option value="generate">模型生成评分标准</option>
                    <option value="direct">按文档直接注入</option>
                  </select>
                </label>
                <label class="hi-field">内容模式
                  <select id="contentMode">
                    <option value="full">完整模式（题目 + 评分标准）</option>
                    <option value="questions-only">仅注入题目</option>
                    <option value="document-rubric">按文档直接注入</option>
                  </select>
                </label>
                <label class="hi-field">评分项名称
                  <select id="namePolicy">
                    <option value="ordinal">第 N 题</option>
                    <option value="type">按题型</option>
                  </select>
                </label>
                <details id="advancedOptions">
                  <summary>高级选项</summary>
                  <div class="hi-field">分值策略
                    <label><input type="radio" name="scorePolicy" value="source" checked /> 源文档优先</label>
                    <label><input type="radio" name="scorePolicy" value="total" /> 总分重分配</label>
                    <label><input type="radio" name="scorePolicy" value="manual" /> 手动分值</label>
                  </div>
                  <label class="hi-field">源文档优先时未标分题默认分
                    <input id="sourceDefaultScore" type="number" min="0" step="0.5" value="10" />
                  </label>
                  <label class="hi-field">总分（总分重分配）
                    <input id="totalScore" type="number" min="1" value="100" />
                  </label>
                  <label class="hi-field">单题分值（源文档手动）
                    <input id="score" type="number" min="0" step="0.5" value="10" />
                  </label>
                  <label class="hi-field">逐题分值（手动分值，如 1:5,2:10）
                    <input id="scores" type="text" />
                  </label>
                  <label class="hi-check"><input id="aiGenerate" type="checkbox" checked /> 使用平台 AI 生成评分标准</label>
                  <label class="hi-check"><input id="aiDesc" type="checkbox" checked /> 使用平台 AI 生成批阅描述</label>
                </details>
                <div class="hi-actionbar">
                  <button id="runBtn" class="btn" type="button">开始注入</button>
                  <span id="runStatus" class="hi-run-status" role="status">等待开始</span>
                </div>
              </section>
            </div>
            <div class="hi-output-pane">
              <section class="hi-card hi-output-card" id="resultBox">
                <div id="resultHeader" class="hi-result-header">
                  <h2>结果</h2>
                  <button id="downloadRubricBtn" class="btn btn-ghost btn-sm" type="button" hidden>下载评分细则 Markdown</button>
                </div>
                <div id="resultScroll" class="hi-result-scroll">
                  <div id="resultEmpty" class="hi-empty">
                    <strong>等待注入</strong>
                    <p>选择文档并点击「开始注入」后，这里显示题目与评分标准预览。</p>
                  </div>
                  <div id="result"></div>
                </div>
              </section>
              <section class="hi-card">
                <h2>日志</h2>
                <div id="logEmpty" class="hi-helper">运行日志将显示在这里。</div>
                <div id="log" class="hi-log"></div>
              </section>
            </div>
          </div>
        </section>
```

（说明：这是 webui.html 的等价结构，语义/控件/关键 id 齐全；执行者可对照 webui.html 补足细节类名差异，但**不得增删控件或改 id**。）

- [ ] **Step 2: renderer.js 重写注入器视图函数族**

替换区域：
1. `setHomeworkInjectorStatus` + `renderHomeworkInjectorCenter`（现 2842-2879）→ 新函数族（完整逻辑移植自 webui.html 内联 script；与 IPC 对接；`elements` 缓存处新增对应节点，旧 frame/empty/retry 元素引用删除）。
2. `setupHomeworkInjectorEvents`（约 6942-6951）→ 新事件绑定（选择文件、清空、刷新模型、测试/清除密钥、运行、下载、type/mode/contentMode 联动显隐、高级选项 radio 联动）。
3. 相关 state 变量（`homeworkInjectorLoaded`/`homeworkInjectorStartPromise` 等）替换为：`let homeworkInjectorInitialized = false; let homeworkInjectorRunning = false; let homeworkInjectorSelectedFiles = []; let homeworkInjectorLastResult = null; let homeworkInjectorUnsubscribe = null;`
4. 必须实现的函数（签名固定，供契约断言 `renderHomeworkInjectorResult` 等存在）：
   - `renderHomeworkInjectorCenter()`：首次进入时初始化（模型下拉、密钥状态、文件列表渲染、订阅 `onHomeworkInjectorEvent` 追加日志）；不再启动任何服务。
   - `renderHomeworkInjectorResult(result)`：移植 webui `renderResult`，`esc()` 用工作台既有 `escapeHtml`；生成 `#previewList` 折叠结构（题卷 scoreItems / 论文 gradedScores 两分支）。
   - `setHomeworkInjectorRunStatus(message, state)`：写入 `#runStatus`（dataset.state）。
   - `appendHomeworkInjectorLog(line)`：追加到 `#log`（保留全部行、区域滚动、二次运行清空）。
   - `downloadHomeworkInjectorRubric()`：用结果里的 `rubricMarkdown`/`rubricMarkdownFileName` 走 Blob 下载。
   - 行为等价清单（逐条对照 webui.html 移植）：URL 识别提示（paper/create → 题卷）、文件列表「已选 N 个文件」+逐个移除+清空、运行中禁用 `#runBtn`/文件操作、`#genMode`/`#scoreMode` 随 `#type` 显隐、`#scorePolicy` radio 影响高级项显隐、测试连通性成功后清空 key 输入并刷新状态文案、失败不清空、二次运行先清 `#result`/`#log`/隐藏下载按钮、错误路径恢复按钮。
   - `#type` 联动：`scoreModeField`/`genModeField` 仅 thesis 显示；`direct`= thesis && genMode==='direct'；`contentMode` 三值照旧。
   - 运行参数构造：与 webui 提交体一致（`files` 改为 `filePaths`（原生路径）+ `sourceNames`；不再有 `fileName/fileData/base64`）。
5. 运行按钮 handler：调 `window.workbench.startHomeworkInjector(payload)`；其间日志经事件到达；结束时 `{success:true,result}` → `renderHomeworkInjectorResult` + 状态「已完成」；`{success:false,error}` → 状态「执行失败」+ 错误行入日志；`finally` 恢复。

- [ ] **Step 3: style.css 重写注入器段（现 617-682）**

删除 `homework-injector` frame/status/empty/retry 相关规则；新增端口样式，全部以 `#homework-injector-view` 前缀作用域化：`.hi-workspace`（grid：`grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr)`，`gap`，容器高 `calc(100dvh - 176px)` 上限且 `min-height:0`）、≥1200px 双栏、≤1079px 单栏（output 高度 760px 上限）、≤599px 单列；`.hi-result-scroll{flex:1 1 auto;min-height:0;overflow:auto}`、`#resultHeader` 不随滚动、`#log{max-height:min(20dvh,180px);overflow:auto}`、`.hi-file-list{max-height:160px;overflow:auto}`；`details.item-preview` 摘要样式。颜色/字体全部用工作台既有 CSS 变量。

- [ ] **Step 4: 验证**

```bash
node --check renderer.js
node --test tests/homework-injector-integration-contract.test.js   # 预期转绿
npm run check
```

Expected: 契约测试全绿（此时退役文件仍存在 → 「退役文件必须不存在」断言仍红！执行者按以下处理：Task 3 的验收标准为「除 retired-files 断言外的所有断言绿」，并把该断言失败记录为已知；退役删除在 Task 5 完成后全线绿。若更顺手，也可把 Task 5 的删除提前到本任务后立即执行——以 Task 5 定义为准，顺序为 3→4→5。）

- [ ] **Step 5: 记录（不提交）**

追加：`Task 3: native injector view ported (index.html/renderer.js/style.css); contract green except retired-files assertions`

---

### Task 4: 布局 e2e 重写（原生 DOM + require 缓存假引擎）

**Files:**
- Modify: `tests/homework-injector-layout.e2e.js`（整体重写）

- [ ] **Step 1: 重写测试骨架**

新的骨架（完整）：

```js
// 作业注入原生视图回归：真实启动工作台（隔离 userData），向主进程 require 缓存注入假 core.js/lib.llm.js，
// 经真实 IPC 驱动原生视图，断言布局/交互/渲染/下载/转义与旧网页版行为等价。
// 跑法：node tests/homework-injector-layout.e2e.js（串行，勿与 npm test 并发）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("homework-injector-layout-e2e");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

const ATTACK = '<img src="https://e2e.invalid/xss" onerror="window.__injectorXss++"><svg onload="window.__injectorXss++"></svg><script>window.__injectorXss++</script>&"\'';
const longDescription = (name) => `${name}\n${"参考答案、得分点、扣分点与批阅说明必须完整显示。\n".repeat(65)}${ATTACK}\n全文末尾标记-${name}`;
const paperItems = Array.from({ length: 31 }, (_, index) => ({
  scoreItemName: `第${index + 1}题${index === 0 ? ` ${ATTACK}` : ""}`,
  scoreItemFullMark: 10,
  questionStem: `合成题干-${index + 1} ${ATTACK}`,
  evaluationDescription: longDescription(`题目-${index + 1}`)
}));
const paperResult = {
  name: `合成31题批阅 ${ATTACK}`,
  type: "paper",
  contentMode: "full",
  totalScore: 310,
  instanceNid: "fake-instance",
  description: `仅为界面测试，不写入平台。${ATTACK}`,
  scoreItems: paperItems,
  rubricMarkdown: `# 合成31题评分细则\n\n${paperItems.map((item) => `## ${item.scoreItemName}（10分）\n\n${item.evaluationDescription}`).join("\n\n")}\n`,
  rubricMarkdownFileName: "合成31题评分细则.md",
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

// 适配说明（T4 执行期修订）：playwright 的 app.evaluate 上下文无 require，无法注入 require.cache；
// 改为「夹具集成目录」方案：main.js 的 resolveHomeworkInjectorRoot 支持 PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT，
// 启动时指向临时夹具（假 core.js/lib/llm.js/lib/llmSettings.js），真实服务经 IPC 加载假模块。
function makeFixtureIntegration(root) {
  const integration = path.join(root, "fixture-integration");
  fs.mkdirSync(path.join(integration, "lib"), { recursive: true });
  fs.writeFileSync(path.join(integration, "config.json"), JSON.stringify({
    llm: { model: "gpt-5.6-luna", models: ["gpt-5.6-luna", "gpt-5.4", "claude-sonnet-4-6"] }
  }), "utf8");
  fs.writeFileSync(path.join(integration, "core.js"), [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "module.exports = {",
    "  runInject: async (params) => {",
    "    const payload = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture-result.json'), 'utf8'));",
    "    for (const line of payload.logLines) { params.onLog && params.onLog(line); }",
    "    if (fs.existsSync(path.join(__dirname, 'fail.flag'))) throw new Error('合成失败：网关超时');",
    "    return payload.paperResult;",
    "  }",
    "};",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(integration, "inject.js"), "// fixture stub\n", "utf8");
  fs.writeFileSync(path.join(integration, "lib", "fileParser.js"), "// fixture stub\n", "utf8");
  fs.writeFileSync(path.join(integration, "lib", "llm.js"), [
    "module.exports = {",
    "  explainLlmError: (error) => '合成错误：' + (error && error.message || error),",
    "  testConnection: async () => ({ latencyMs: 7 })",
    "};",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(integration, "lib", "llmSettings.js"), [
    "const state = { endpoint: 'https://llm-service.polymas.com/api/openai/v1/chat/completions', configured: false };",
    "module.exports = {",
    "  DEFAULT_ENDPOINT: state.endpoint,",
    "  loadLlmSettings: () => ({ endpoint: state.endpoint, apiKey: '' }),",
    "  saveLlmSettings: (_root, payload) => { if (payload.endpoint) state.endpoint = payload.endpoint; if (payload.clearApiKey) state.configured = false; else if (payload.apiKey) state.configured = true; return { endpoint: state.endpoint, configured: state.configured }; },",
    "  getLlmSettingsStatus: () => ({ endpoint: state.endpoint, configured: state.configured }),",
    "  validateEndpoint: (value) => String(value || '').trim()",
    "};",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(integration, "fixture-result.json"), JSON.stringify({ logLines: LOG_LINES, paperResult }), "utf8");
  return integration;
}

(async () => {
  let app;
  const failures = [];
  let passed = 0;
  const scenario = async (name, run) => {
    try {
      await run();
      passed += 1;
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push(name);
      console.error(`FAIL ${name}\n${error.stack || error}`);
    }
  };
  try {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hi-layout-e2e-"));
    const fixtureIntegration = makeFixtureIntegration(fixtureRoot);
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env, PERSONAL_WORKBENCH_LOCAL_SERVER_PORT: String(await freePort()), PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT: fixtureIntegration } });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(7000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error.stack || error)));
    await page.addInitScript(() => { window.__injectorXss = 0; });
    await app.evaluate(({ dialog, session }) => {
      globalThis.__hiE2ePickPaths = [];
      dialog.showOpenDialog = async () => ({ canceled: globalThis.__hiE2ePickPaths.length === 0, filePaths: globalThis.__hiE2ePickPaths.slice() });
      globalThis.__hiE2eDownloads = [];
      session.defaultSession.on("will-download", (_event, item) => {
        const target = process.env.TEMP + "/hi-e2e-" + Date.now() + "-" + item.getFilename();
        item.setSavePath(target);
        globalThis.__hiE2eDownloads.push({ filename: item.getFilename(), path: target });
      });
    });

    // ……以下逐条移植旧文件的 29 个 scenario（选择器改为原生 DOM；断言口径不变）……
  } finally {
    if (app) await app.close().catch(() => {});
  }
  console.log(`\n作业注入原生视图 E2E：${passed} 通过，${failures.length} 失败`);
  if (failures.length) process.exitCode = 1;
})();
```

- [ ] **Step 2: 逐条移植旧文件的 29 个 scenario + bootstrap**

对照旧文件（仍在仓库中）的 scenario 列表与断言口径逐条改写，必保清单（每条 = 一个 scenario，断言对象从 iframe 网页改为 `page` 原生 DOM）：
1. 默认模型为 `gpt-5.6-luna`（打开视图后 `#model` 选中值）；
2. 刷新模型列表保留手选值（需再 stub `homework-injector:models` 不变，或直接点刷新断言选中不变——models 来自真实 config.json）；
3. 1600×900 双栏（`.hi-workspace` 两列、无横向溢出）；
4. `#platformSettings` 与 `#modelSettings` 分组互不串（各自含归属控件）；
5. 无 `#jwt`/「JWT」字样（`page.content()` 不含）；
6. `#resultBox/#resultEmpty/#resultScroll/#result` 常态可见且 `#result` 空文本；
7. 文件选择与移除——`#filePicker` 走真实 IPC dialog 不可驱动，改用 `app.evaluate` 直接调主进程 handler 注入选择结果？**不可**——改为：在测试中通过 `page.evaluate` 调 `window.workbench`？dialog 阻塞。**方案**：e2e 通过 `app.evaluate` 覆写 `dialog.showOpenDialog`（主进程 require("electron").dialog 是同一对象，直接替换其方法为返回合成路径），再点 `#filePicker`。合成路径用测试临时目录里的 .txt 文件（真实存在，供列表/移除逻辑）。断言：`已选 N 个文件`、逐个「移除」、清空按钮、运行中禁用；
8. 无文件点击运行 → 原生实现弹 `dialog.showMessageBox`？旧版是 alert（「请选择源文件」）。执行者按实现对照：若用 `showMessageBox`，e2e 需 stub `dialog.showMessageBox` 捕获消息（同 7 的覆写手法），断言文案；
9. `#type/#contentMode/#scoreMode/#genMode/#scoreModeField` 联动（thesis 显隐、direct 选择）；
10. `#scorePolicy` radio 三态与高级项（可收在 details，用真实展开）；
11. 模型下拉 >1 选项、刷新按钮文案；
12. `#llmKeyStatus` 文案与「测试连通性并保存」→ 点按后（fake llm.testConnection 返回）状态更新、输入清空；清除密钥后状态更新；
13. `#urlHint` 对 paper/create URL 的识别提示；
14. 运行：`#runStatus` 进入「正在处理」→ 完成「已完成」；`#log` 收到 120 行（含 ATTACK 行按字面显示）；区域滚动（scrollHeight>clientHeight）；
15. 31 题折叠：`#previewList details.item-preview` 数量 31、默认折叠、summary 含名称与分值、全文不截断（打开后含「全文末尾标记-」）；
16. 下载：`#downloadRubricBtn` 可见且点按后经主进程 `will-download` 捕获（轮询 `app.evaluate(({}) => globalThis.__hiE2eDownloads.length)`；断言文件名 UTF-8、内容逐字节等于 rubricMarkdown）；
17. 高度有界：全展开后页面总高仅小幅增加；`#resultScroll`/`#log` 不把整页撑破；
18. XSS：`page.evaluate(() => window.__injectorXss)` 为 0；`#result/#log` 内无 `script/img/svg` 元素；攻击串字面可见；
19. 二次运行清空 `#result/#log`、隐藏下载按钮；
20. 失败路径：在夹具目录创建 `fail.flag` 文件后再次运行（fake core 读到即抛「合成失败：网关超时」），断言「执行失败」、按钮恢复、日志含错误行；
21. 页面 `pageerror` 为 0。
（旧文件中的浏览器 mock 相关 scenario——「API 隔离/所有写请求 mock」——随 HTTP 层退役删除，不再适用；在文件头注释说明。）

- [ ] **Step 3: 运行转绿**

```bash
node tests/homework-injector-layout.e2e.js
```

Expected: 全部 scenario 通过，退出码 0。失败时逐条修复（此 e2e 的稳定性标准：连续两轮通过）。

- [ ] **Step 4: 记录（不提交）**

追加：`Task 4: layout e2e rewritten for native view (fake engine via require.cache), N scenarios green ×2`

---

### Task 5: 退役删除 + package.json 清理 + 零安装 e2e 重写

**Files:**
- Delete: `integrations/homework-injector/webui.js`、`webui.html`、`start-homework-injector.cmd`、`package-share.ps1`、`README-SHARE.md`
- Modify: `integrations/homework-injector/package.json`、`integrations/homework-injector/README.md`（分享包段落移除——完整文档同步在 Task 7，这里仅删失效指引）、`integrations/homework-injector/lib/fileParser.js`（错误文案中的 start cmd 引用）
- Modify: `package.json`（check/test 清理）
- Modify: `tests/homework-injector-zero-install.e2e.js`（重写）

- [ ] **Step 1: 删除退役文件（用 rm，不用 git rm）**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
rm integrations/homework-injector/webui.js integrations/homework-injector/webui.html integrations/homework-injector/start-homework-injector.cmd integrations/homework-injector/package-share.ps1 integrations/homework-injector/README-SHARE.md
```

- [ ] **Step 2: `integrations/homework-injector/package.json` 清理**

删除 `"main": "webui.js"` 与 `"scripts"` 段（先 Read 全文核对；dependencies/optionalDependencies/engines 等保留）。

- [ ] **Step 3: `package.json`（根）清理**

1. `check`：删除 `node --check integrations/homework-injector/webui.js && ` 片段（保留其余文件检查）。
2. `test`：保留 `tests/homework-injector-integration-contract.test.js`（已重写）与 `tests/homework-injector-llm-settings.test.js`；**新增** `tests/homework-injector-service.test.js`（插在 contract 之后）。
3. `test:e2e`：两个注入器 e2e 文件名不变（内容已重写）。

- [ ] **Step 4: `lib/fileParser.js` 文案**

Grep `start-homework-injector`（约 L518）→ 把提示文案改为不含退役文件的名字（如「请先补齐作业注入器依赖：npm install --prefix integrations/homework-injector」；执行者按上下文最小改写）。

- [ ] **Step 5: 重写 `tests/homework-injector-zero-install.e2e.js`**

```js
// 零安装链路回归（Step 3 版）：剥离 PATH 中 Node/Python 后，原生注入视图仍可初始化并完成
// 不含平台的真实操作（状态、模型列表、密钥设置状态），证明引擎已完全进程内运行、无系统依赖。
// 跑法：node tests/homework-injector-zero-install.e2e.js（串行）
const assert = require("node:assert/strict");
const net = require("node:net");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
const llmSettings = require(path.join(ROOT, "integrations", "homework-injector", "lib", "llmSettings.js"));
isolateWeeklyTasks("homework-injector-zero-install");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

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

function strippedEnv(port) {
  const env = { ...process.env };
  const systemRoot = String(env.SystemRoot || "C:\\Windows").replace(/[\\/]+$/, "").toLowerCase();
  env.PATH = String(env.PATH || "")
    .split(path.delimiter)
    .filter((entry) => entry && entry.toLowerCase().startsWith(systemRoot))
    .join(path.delimiter);
  env.PERSONAL_WORKBENCH_LOCAL_SERVER_PORT = String(port);
  delete env.PERSONAL_WORKBENCH_NODE;
  delete env.PERSONAL_WORKBENCH_PYTHON;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return env;
}

(async () => {
  let app;
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: strippedEnv(await freePort()) });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    // 工作台 CSP script-src 'self' 无 unsafe-eval：禁用 page.waitForFunction/waitForSelector（注入式轮询会 EvalError），
    // 统一用 Node 侧 page.evaluate 轮询（CDP 编译路径不受 CSP 影响）。
    const waitFor = async (predicate, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(predicate).catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待超时：${label}`);
    };
    await waitFor(() => typeof window.workbench?.getHomeworkInjectorStatus === "function", 15000, "preload API 就绪");
    const status = await page.evaluate(() => window.workbench.getHomeworkInjectorStatus());
    assert.equal(status?.available, true, `集成目录不可用：${JSON.stringify(status)}`);
    const models = await page.evaluate(() => window.workbench.getHomeworkInjectorModels());
    assert.equal(models?.success, true, `模型列表加载失败：${JSON.stringify(models)}`);
    assert.equal(models.defaultModel, "gpt-5.6-luna");
    assert.ok(Array.isArray(models.models) && models.models.length > 0);
    const settings = await page.evaluate(() => window.workbench.getHomeworkInjectorLlmSettings());
    assert.equal(settings?.success, true);
    assert.equal(settings.endpoint, llmSettings.DEFAULT_ENDPOINT);
    // 原生视图真实渲染
    await page.evaluate(() => document.querySelector("#nav-homework-injector")?.click());
    await waitFor(() => !!document.querySelector("#homework-injector-view .hi-workspace"), 15000, "原生工作区渲染");
    const workspaceVisible = await page.evaluate(() => {
      const node = document.querySelector("#homework-injector-view .hi-workspace");
      return Boolean(node && node.offsetParent !== null);
    });
    assert.equal(workspaceVisible, true, "原生工作区应可见");
    const runStatus = await page.locator("#runStatus").innerText();
    assert.match(runStatus, /等待开始/);
    console.log("零安装回归通过：PATH 无 Node/Python 时，原生注入视图与服务层（模型/密钥状态）均正常。");
  } catch (error) {
    console.error("零安装回归失败：", error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})();
```

注意：`#nav-homework-injector` 为导航按钮 id 的推测名——执行者以 index.html 实际导航 id 为准（原 `HOMEWORK_INJECTOR_ID` 对应按钮，Grep 后替换）。

- [ ] **Step 6: 验证**

```bash
npm run check
node --test tests/homework-injector-integration-contract.test.js     # 全绿（含 retired-files 断言）
node tests/homework-injector-zero-install.e2e.js                      # 绿
node tests/homework-injector-layout.e2e.js                            # 绿（复跑确认未受删除影响）
```

- [ ] **Step 7: 记录（不提交）**

追加：`Task 5: retired files deleted; package.json/check/test cleaned; zero-install e2e rewritten (native semantics); contract fully green`

---

### Task 6: 定向回归 + 打包抽查

- [ ] **Step 1: 定向回归（串行）**

```bash
npm run check
node --test tests/homework-injector-integration-contract.test.js tests/homework-injector-service.test.js tests/homework-injector-llm-settings.test.js tests/homework-injector-parser.test.js tests/homework-injector-rubric.test.js tests/homework-injector-document-rubric.test.js
node tests/homework-injector-zero-install.e2e.js
node tests/homework-injector-layout.e2e.js
```

- [ ] **Step 2: 打包抽查**

```bash
npm run pack
node -e "const fs=require('fs');const r='build-output/win-unpacked/resources/integrations/homework-injector';const gone=['webui.js','webui.html','start-homework-injector.cmd','package-share.ps1','README-SHARE.md'].map(f=>[f,fs.existsSync(r+'/'+f)]);console.log(gone);console.log('core:',fs.existsSync(r+'/core.js'),'node_modules:',fs.existsSync(r+'/node_modules/mammoth'))"
```

Expected: 五个退役文件均 `false`；core.js/node_modules 仍在包内（引擎本地依赖必须随包）。

- [ ] **Step 3: 记录（不提交）**

追加：`Task 6: targeted regression green; pack excludes retired files, keeps core.js/node_modules`

---

### Task 7: 文档同步 + 最终全量验证

**Files:** `README.md`、`integrations/homework-injector/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md`、本计划（偏差记录）。

- [ ] **Step 1: 文档同步**（逐处 old→new 由文档同步子代理按「现状描述」执行；必须覆盖）：
1. 根 README 作业注入节：「左侧『作业注入』按需启动 Node 注入器侧车…」整段 → 原生描述（打开即用、进程内引擎、上传→选文件路径、无独立服务/分享包）；删除分享包与启动器指引；`需要 Windows x64、本机 x64 版 Node.js…` 行（Step1 已改为内置运行时）再补「界面为工作台原生视图」；删除 `package-share.ps1`/`start-homework-injector.cmd` 引用。
2. `integrations/homework-injector/README.md`：「在工作台中使用」重写（原生视图步骤）、删除「独立调试」的 `node webui.js` 指引与「打包说明」分享包段；保留数据与凭证边界节（改为「凭证临时文件仍在 userData 数据目录，用后即删」）。
3. `docs/PROJECT_HANDBOOK.md`：§3 表行、§5.7 两处（webui.js/webui.html 两条 bullet 合并为原生服务+视图描述；集成入口行）、§6 数据流 8a（改为 IPC 直连、无回环服务）、§7 安全边界（删除「作业注入侧车只由主进程启动…令牌」句，改为「注入引擎在主进程内经 IPC 独占调用；renderer 只能提交白名单参数与真实存在的本地文件路径（原生对话框产生）；凭证临时文件用后即删」）、§11 变更记录行（Step 3）。
4. `regression-checklist.md`：第 17/18/19/26 等注入器条目重写（check/test 内容、布局 e2e 跑法与断言要点、零安装条目语义、分享包条目删除）。
5. 本计划文件末尾补「执行偏差记录」（cancel 撤销、零安装语义、e2e 替身方式）。
- [ ] **Step 2: 最终全量验证**

```bash
npm run test:all > temp/step3-testall.log 2>&1; echo "EXIT=$?" >> temp/step3-testall.log
```

（后台+通知模式；不与任何命令并发。）随后 `git diff --check`、`git status` 与 `temp/step3-status-before.txt` 基线逐行分类核对（本迁移增量 vs 并行 agent 工作流；`runtime/`、`temp/`、`build-output/` 不得出现）。
- [ ] **Step 3: 记录（不提交）**

追加：`Task 7: docs synced; test:all EXIT=0; delivery checks clean; Step 3 complete`

---

## 自查记录（写计划时已执行）

- **设计覆盖**：§5 Step 3 五个子项——服务进主进程（T2）、IPC 直连（T2/T3）、界面原生（T3）、退役 HTTP+token+iframe+分享产物（T5）、测试同步（T1/T4/T5）——全部有任务落点；§7 阶段二验收的「无 iframe/allow-downloads」「原生视图端到端」落在 T3/T4/T5。
- **偏差透明**：cancel 撤销、零安装语义调整、e2e 替身方式三条在开头显著声明并将在 T7 落入文档与变更记录。
- **占位符扫描**：新文件均给全量代码；UI 端口与 e2e 重写以「在库源文件 + 逐条清单」方式给定（源文件 T5 才退役，执行期可读），未留 TBD。
- **类型/命名一致性**：IPC 通道名、preload 方法名、服务方法名（getModels/getLlmSettingsStatus/saveLlmSettings/testLlm/runInject/mapError）在 T1/T2/T3/T5 各断言与实现中一致；`#runStatus` 等 DOM id 在 index.html/T3/T4 一致。
- **已知风险**：主进程内引擎的 CPU 轻量同步段可能造成瞬时卡顿（可接受，记录在案）；`console.log` 噪音进主进程日志（可接受）；browserFill 截图写集成目录（现状行为，不改）。

## 执行偏差记录（已批准/执行期发现）

1. **撤销 `inject:cancel`**：`core` 无取消机制、现状无停止 UI，保持行为等价（运行中按钮禁用）。
2. **零安装 e2e 语义改原生**：引擎转入进程后不再有「子进程启动」可测；无平台凭证不跑真实注入，改为剥离 PATH 下原生视图/模型/密钥状态可用（`status.available=true`）。
3. **UI e2e 引擎替身从 require.cache 改为夹具集成目录**：env `PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT` 指向临时夹具集成目录（`app.evaluate` 上下文无 `require`，无法注入 require 缓存）。
4. **CSP 约束（重要，后续 e2e 沿用）**：工作台 CSP `script-src 'self'`（无 unsafe-eval）会拦截 `page.waitForFunction`/`page.waitForSelector` 的注入式轮询（EvalError/静默超时）——e2e 一律改用 Node 侧 `page.evaluate` 轮询。
5. **llm-only 注入方式补回**：原界面为 api/browser/llm-only 三档，计划块遗漏，实现按原三档补回。
6. **Minors（记录在案）**：原生视图未移植原界面的若干内联提示元素（guard 跳过）；helper（freePort/strippedEnv）在 e2e 间重复；variance 零安装 e2e 的 `waitForFunction` 属同类 CSP 漂移（Step 4 一并处理）。
7. **T7 修复**：T2 删除侧车时连带丢掉了 Step 2 的 OCR 环境注入；已在 `getHomeworkInjectorService()` 恢复设置 `process.env.PERSONAL_WORKBENCH_INJECTOR_PYTHON`（内置运行时，存在时）与 `PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA`（数据目录），OCR 恢复指向内置 Python、缓存回 `userData/homework-injector/tmp/ocr_cache`；`npm run check` 链补 `node --check homework-injector-service.js`。
