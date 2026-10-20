# 作业批阅内置化 Step 4（批阅台界面原生 + 主进程代理 + 独立页面退役）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 批阅台从「iframe 内嵌 web/static/index.html（renderer 持 token 直连回环服务）」改为「工作台原生视图 + 主进程全量代理引擎调用」；退役独立网页与 web_server 的静态挂载/根路由；token 只存在于主进程。

**Architecture:** `web_server.py` 保持 API-only（删 StaticFiles 挂载与 GET /）；main.js 新增 `homework-variance-client.js`（fetch 到回环服务、x-workbench-token 仅主进程持有）与一组 `homework-variance:*` IPC（含原生选文件、保存对话框下载）；renderer 移植 1369 行网页的全部交互为原生 DOM（保留 #scoreTable/#historyCount/#rubricSection[hidden]/data-score-detail 等定式与 2.5s 轮询语义）；e2e 用「环境变量覆写代理目标 → Node mock HTTP 服务」替代原 iframe fixture；附 Step 3 终审遗留的小清理批次。

**Tech Stack:** Electron 36 主进程 fetch/FormData/Blob、node:test、playwright-core `_electron`、既有 tokenbox/注入器原生视图范式、Python 侧 pytest（不改动语义）。

**设计依据:** `docs/superpowers/specs/2026-10-10-homework-injection-grading-migration-design.md` §5 Step 4、§7 阶段二验收。前置：Step 1-3 完成（注入器已原生；批阅已内置 Python 运行时）。**产品定式（不得回退）**：第 1 部分顺序 URL → Cookie → JWT；第 4 部分「评分标准分析」`#rubricSection` 默认 hidden、`use_rubric` 默认不勾选（后端 /api/analyses* 保持可用）；导航名「作业批阅」。

**关键实测事实（2026-10-12 侦察）:**
- 网页 1369 行：控件/端点/轮询（2500ms）/状态机/转义/数字格式/下载（报告 POST blob 解析 content-disposition `filename*=UTF-8''`；Excel 用 `a.href=/api/jobs/{id}/excel?token=`）/历史 50 条（`.hist` `max-height:min(45vh,520px)`）/sticky 列评分表/warn 徽章阈值（1/5 三色）全量盘点（详见执行期读源文件）。
- web_server.py：middleware 134-141 只护 `/api/*`（`/`、`/health`、`/static` 豁免）；静态挂载 122-125；根路由 696-701；其余 API 全保留（含 grading-reports POST 幂等 PDF、excel/summary、analyses 全链、JOB_ID_RE/MAX_UPLOAD_BYTES/resolve_job_file）。worker_loop 状态在内存 RUNTIME + state.json 现算；取消=协作标志（最坏等一次 next ≤90s）。
- main.js：批阅服务段 1186-1497（root/候选/端口/health/日志/start/stop/token）；IPC 5219-5224；preload 245-247；renderer iframe 逻辑 2857-2888 + 事件 7470-7476；index.html 607-629（iframe 626 含 allow-downloads）。
- e2e 现状：score-breakdown e2e（168 行）用 `page.goto(127.0.0.1 fixture)` + fs 提供静态页 + mock API；断言（历史 50/计数文案/双栏响应式/表头运行列/报告按钮唯一+禁用/blob 文件名/分档明细/零 pageerror）需在新形态保留语义。
- 契约测试 3 test 中 test1 直读 `web/static/index.html`（L17/40-44）——页面退役后必须改指工作台文件。
- Step 3 终审遗留（本步一并清）：inject:start 无 filePaths 白名单（旧 isInsideDir 已退役）；死代码 `homework-injector:stop` 空通道 / renderer error 分支 / llm-settings 未用导入；陈旧注释（renderer.js:2891、core.js:77、ocrDocx.py:19-22 "sidecar/boundary" 旧名）。

**相对设计的执行口径（执行期记录，T7 落档）:**
1. **代理测试缝**：`startHomeworkVariance()` 支持环境变量覆写 `PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL`（+可选 `..._TOKEN`）——设置时不 spawn 引擎、直接以该 URL 为代理目标（零安装 e2e 与 score-breakdown e2e 借此指向 mock/真实服务；status.running 计入 externalBaseUrl）。
2. **下载走原生保存对话框**：主进程取字节→`dialog.showSaveDialog`（缺省文件名复刻 content-disposition 解析）→写盘→返回 `{success, path|canceled}`；renderer 不再有 blob/a[download]（e2e 用 app.evaluate 覆写 showSaveDialog 断言落盘字节）。
3. **第 4 部分死 UI 平价移植**：`#rubricSection hidden` + 禁用按钮 + `analysis_id` 隐藏字段原样保留（后端接口可用；视觉与其「默认隐藏」定式一致）。
4. **Python 侧最小适配**：仅删静态挂载（122-125 含 `STATIC.mkdir`）与根路由（696-701）；pytest 全绿为准。

**交付纪律:** 不 git add/commit；记录与日志放 `temp/`；Electron E2E 串行；并行 agent 工作流文件不触碰（agent-*、approval-*、model-* 等）；`#rubricSection`/字段顺序等定式不改。

---

### Task 1: 基线 + 契约测试改造 + zero-install 漂移修复（红）

**Files:**
- Create: `temp/step4-status-before.txt`
- Modify: `tests/homework-variance-integration-contract.test.js`
- Modify: `tests/homework-variance-zero-install.e2e.js`（waitFor 漂移修复：`page.waitForFunction` → 与注入器零安装 e2e 相同的 Node 侧 `waitFor` 轮询）

- [ ] **Step 1: 基线快照**（`git status --short` + `git rev-parse HEAD` + 注释 `# baseline 2026-10-12 (Step 4 start): test:all EXIT=0（Step3 完成态）；Step1-3 完成`）
- [ ] **Step 2: 契约测试改造（红）**：test1 中 web/static 相关断言替换为——
```js
  const index = read("index.html");
  const renderer = read("renderer.js");
  const style = read("style.css");
  assert.match(renderer, /renderHomeworkVarianceCenter/);
  assert.match(renderer, /renderHomeworkVarianceResult|renderVarianceScoreTable/); // 以 T3 实现的函数名为准，落地后回填
  assert.doesNotMatch(renderer, /homework-variance-frame/);
  assert.match(index, /id="scoreTable"/);
  assert.match(index, /id="historyCount"/);
  assert.match(index, /id="rubricSection"[^>]*hidden/);
  assert.doesNotMatch(index, /homework-variance-frame/);
  const varianceSection = index.slice(index.indexOf('id="homework-variance-view"'), index.indexOf('id="homework-injector-view"'));
  assert.doesNotMatch(varianceSection, /iframe|allow-downloads|sandbox=/);
  assert.match(style, /max-height:\s*min\(45vh,\s*520px\)/);
  const server = fs.readFileSync(path.join(integration, "web_server.py"), "utf8");
  assert.doesNotMatch(server, /StaticFiles/);
  assert.doesNotMatch(server, /web\/static/);
  assert.match(main, /homework-variance:parse-url|homework-variance:jobs:create/);
  assert.match(main, /homework-variance-client\.js|createHomeworkVarianceClient/);
  assert.doesNotMatch(renderer, /X-Workbench-Token/);
```
（原 `web/static/index.html` 读取与 L40-44 断言整段删除；保留其余：local_access_guard/hmac/health/MAX_UPLOAD_BYTES/JOB_ID_RE/resolve_job_file/score-breakdown/aggregate/engine 引导/候选顺序/extraResources/secrets/output。）
- [ ] **Step 3: zero-install 漂移修复**：把 `await page.waitForFunction(...)` 改为 Node 侧 `waitFor` 轮询（复制注入器零安装 e2e 的 helper；预加载 API 改为等 `getHomeworkInjectorStatus` 同款模式 → 此处等 `startHomeworkVariance`）。跑通保持绿。
- [ ] **Step 4: 红验证**：`node --test tests/homework-variance-integration-contract.test.js`（新断言红：renderer 仍含 homework-variance-frame、index 无 scoreTable 等；web_server 仍 StaticFiles）；zero-install e2e 绿。
- [ ] **Step 5: 记录** `changed: contract(rewrite-red), zero-install(waitFor fix)`

---

### Task 2: 主进程代理模块 + main.js 接线 + preload

**Files:**
- Create: `homework-variance-client.js`
- Modify: `main.js`（URL 覆写缝 + 代理 IPC 组 + 选文件/保存对话框）
- Modify: `preload.js`

- [ ] **Step 1: 新建 `homework-variance-client.js`（完整代码）**

```js
// homework-variance-client.js — 批阅引擎 HTTP 客户端（主进程专用，token 不出主进程）。
// 由 main.js 创建；renderer 只能经 IPC 间接调用。baseUrl 为回环服务或测试覆写目标。
function parseContentDispositionFilename(header, fallback) {
  const raw = String(header || "");
  const star = raw.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch { /* 落回普通 filename */ }
  }
  const plain = raw.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plain ? plain[1].trim() : fallback;
}

function createHomeworkVarianceClient({ baseUrl, token, fetchImpl = fetch }) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  if (!root) throw new Error("批阅服务地址未就绪");
  function headers(extra = {}) {
    const result = { ...extra };
    if (token) result["X-Workbench-Token"] = token;
    return result;
  }
  async function jsonRequest(pathname, options = {}) {
    const response = await fetchImpl(`${root}${pathname}`, {
      method: options.method || "GET",
      headers: headers(options.json ? { "Content-Type": "application/json" } : {}),
      body: options.json ? JSON.stringify(options.json) : options.body
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (!response.ok) {
      const message = payload?.detail || payload?.error || `HTTP ${response.status}`;
      throw new Error(typeof message === "string" ? message : JSON.stringify(message));
    }
    return payload;
  }
  return {
    baseUrl: root,
    parseUrl: (payload) => jsonRequest("/api/parse-url", { method: "POST", json: payload }),
    listJobs: () => jsonRequest("/api/jobs"),
    getJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}`),
    startJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/start`, { method: "POST" }),
    cancelJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),
    deleteJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
    scoreBreakdown: (jobId, fileIndex) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/score-breakdown?file_index=${encodeURIComponent(fileIndex)}`),
    summary: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/summary`),
    getAnalysis: (analysisId) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}`),
    updateAnalysis: (analysisId, rubric) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}`, { method: "PATCH", json: { rubric } }),
    approveAnalysis: (analysisId) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}/approve`, { method: "POST" }),
    syncPreview: (analysisId) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}/sync-preview`, { method: "POST" }),
    createJob: (fields, filePaths) => {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields || {})) {
        if (value !== undefined && value !== null && value !== "") form.append(key, String(value));
      }
      const fs = require("node:fs");
      const path = require("node:path");
      for (const filePath of filePaths || []) {
        const buffer = fs.readFileSync(filePath);
        form.append("files", new Blob([buffer]), path.basename(filePath));
      }
      return jsonRequest("/api/jobs", { method: "POST", body: form });
    },
    createAnalysis: (filePath, url) => {
      const form = new FormData();
      form.append("source_file", new Blob([require("node:fs").readFileSync(filePath)]), require("node:path").basename(filePath));
      form.append("url", String(url || ""));
      return jsonRequest("/api/analyses", { method: "POST", body: form });
    },
    async fetchBytes(pathname, options = {}) {
      const response = await fetchImpl(`${root}${pathname}`, { method: options.method || "GET", headers: headers() });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(text ? `HTTP ${response.status}：${text.slice(0, 300)}` : `HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      return { bytes, filename: parseContentDispositionFilename(response.headers.get("content-disposition"), options.fallbackName || "download.bin") };
    },
    downloadReport(jobId, index) {
      return this.fetchBytes(`/api/jobs/${encodeURIComponent(jobId)}/grading-reports/${encodeURIComponent(index)}/download`, { method: "POST", fallbackName: `批阅报告_${index + 1}.pdf` });
    },
    exportExcel(jobId) {
      return this.fetchBytes(`/api/jobs/${encodeURIComponent(jobId)}/excel`, { fallbackName: "批阅结果.xlsx" });
    }
  };
}

module.exports = { createHomeworkVarianceClient, parseContentDispositionFilename };
```

- [ ] **Step 2: main.js —— URL 覆写缝 + 客户端实例 + IPC 代理组 + 对话框**

1. require：`const { createHomeworkVarianceClient } = require("./homework-variance-client.js");`
2. `homeworkVarianceService` 对象新增字段 `externalBaseUrl: ""`（默认）。
3. `startHomeworkVariance()` 顶部（`if (homeworkVarianceService.child ... return` 之前）插入覆写分支：
```js
  const externalBase = String(process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL || "").trim();
  if (externalBase) {
    homeworkVarianceService.externalBaseUrl = externalBase.replace(/\/+$/, "");
    homeworkVarianceService.token = String(process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN || "").trim();
    homeworkVarianceService.lastError = "";
    return { success: true, url: homeworkVarianceService.externalBaseUrl };
  }
```
并在 spawn 成功分支里 `homeworkVarianceService.externalBaseUrl = "";`（清残留）；`homeworkVarianceStatus()` 的 `running` 改为 `Boolean((child && !child.killed) || homeworkVarianceService.externalBaseUrl)`；`stopHomeworkVariance()` 清 `externalBaseUrl`。
4. 客户端获取器与通用代理包装（放在批阅服务函数附近）：
```js
let homeworkVarianceClientInstance = null;
let homeworkVarianceClientKey = "";
function getHomeworkVarianceClient() {
  const baseUrl = homeworkVarianceService.externalBaseUrl || (homeworkVarianceService.port ? `http://127.0.0.1:${homeworkVarianceService.port}` : "");
  if (!baseUrl) throw new Error("批阅服务尚未启动");
  const token = homeworkVarianceService.token || "";
  const key = `${baseUrl}|${token}`;
  if (!homeworkVarianceClientInstance || homeworkVarianceClientKey !== key) {
    homeworkVarianceClientInstance = createHomeworkVarianceClient({ baseUrl, token });
    homeworkVarianceClientKey = key;
  }
  return homeworkVarianceClientInstance;
}
async function runHomeworkVarianceProxy(action) {
  try {
    return { success: true, data: await action(getHomeworkVarianceClient()) };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}
```
5. IPC 组（替换/追加在 `homework-variance:status/start/stop` 之后）：
```js
  ipcMain.handle("homework-variance:parse-url", (_e, payload) => runHomeworkVarianceProxy((c) => c.parseUrl(payload || {})));
  ipcMain.handle("homework-variance:jobs:list", () => runHomeworkVarianceProxy((c) => c.listJobs()));
  ipcMain.handle("homework-variance:jobs:get", (_e, jobId) => runHomeworkVarianceProxy((c) => c.getJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:jobs:start", (_e, jobId) => runHomeworkVarianceProxy((c) => c.startJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:jobs:cancel", (_e, jobId) => runHomeworkVarianceProxy((c) => c.cancelJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:jobs:delete", (_e, jobId) => runHomeworkVarianceProxy((c) => c.deleteJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:score-breakdown", (_e, payload) => runHomeworkVarianceProxy((c) => c.scoreBreakdown(String(payload?.jobId || ""), Number(payload?.fileIndex || 0))));
  ipcMain.handle("homework-variance:summary", (_e, jobId) => runHomeworkVarianceProxy((c) => c.summary(String(jobId || ""))));
  ipcMain.handle("homework-variance:pick-files", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true, paths: [] };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择作业文件",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "作业文件", extensions: ["doc", "docx", "pdf", "ppt", "pptx", "txt", "png", "jpg", "jpeg"] }]
    });
    return { canceled: picked.canceled, paths: picked.filePaths || [] };
  });
  ipcMain.handle("homework-variance:jobs:create", (_e, payload) => runHomeworkVarianceProxy((c) => {
    const { files = [], ...fields } = payload || {};
    return c.createJob(fields, files);
  }));
  ipcMain.handle("homework-variance:report:download", (_e, payload) => runHomeworkVarianceProxy(async (c) => {
    const { bytes, filename } = await c.downloadReport(String(payload?.jobId || ""), Number(payload?.fileIndex || 0));
    return saveHomeWorkVarianceDownload(bytes, filename);
  }));
  ipcMain.handle("homework-variance:excel:download", (_e, jobId) => runHomeworkVarianceProxy(async (c) => {
    const { bytes, filename } = await c.exportExcel(String(jobId || ""));
    return saveHomeWorkVarianceDownload(bytes, filename);
  }));
  ipcMain.handle("homework-variance:analyses:create", (_e, payload) => runHomeworkVarianceProxy((c) => c.createAnalysis(String(payload?.filePath || ""), payload?.url)));
  ipcMain.handle("homework-variance:analyses:get", (_e, analysisId) => runHomeworkVarianceProxy((c) => c.getAnalysis(String(analysisId || ""))));
  ipcMain.handle("homework-variance:analyses:update", (_e, payload) => runHomeworkVarianceProxy((c) => c.updateAnalysis(String(payload?.analysisId || ""), payload?.rubric)));
  ipcMain.handle("homework-variance:analyses:approve", (_e, analysisId) => runHomeworkVarianceProxy((c) => c.approveAnalysis(String(analysisId || ""))));
  ipcMain.handle("homework-variance:analyses:sync-preview", (_e, analysisId) => runHomeworkVarianceProxy((c) => c.syncPreview(String(analysisId || ""))));
```
  其中：
```js
async function saveHomeWorkVarianceDownload(bytes, filename) {
  if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
  const safeName = String(filename || "download.bin").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 180);
  const picked = await dialog.showSaveDialog(mainWindow, { title: "保存文件", defaultPath: path.join(app.getPath("downloads"), safeName) });
  if (picked.canceled || !picked.filePath) return { canceled: true };
  fs.writeFileSync(picked.filePath, bytes);
  return { canceled: false, path: picked.filePath, filename: safeName };
}
```
- [ ] **Step 3: preload.js** 在既有三方法后追加（照上同名映射）：`parseHomeworkVarianceUrl/listHomeworkVarianceJobs/getHomeworkVarianceJob/startHomeworkVarianceJob/cancelHomeworkVarianceJob/deleteHomeworkVarianceJob/getHomeworkVarianceBreakdown/getHomeworkVarianceSummary/pickHomeworkVarianceFiles/createHomeworkVarianceJob/downloadHomeworkVarianceReport/downloadHomeworkVarianceExcel/... analyses:create/get/update/approve/syncPreview`（全部 `ipcRenderer.invoke`）。
- [ ] **Step 4: 验证**：`node --check main.js preload.js homework-variance-client.js`；契约测试中 main/preload 新断言子集转绿（UI 断言仍红）。

---

### Task 3: 界面原生移植（index.html + renderer.js + style.css）

**Files:** Modify: `index.html`（批阅 section 607-629 → 原生布局）、`renderer.js`（新函数族替换 iframe 逻辑）、`style.css`（550-593 段重写，`#homework-variance-view` 作用域）

**移植源**：`integrations/homework-variance/web/static/index.html`（1369 行，T5 才删）。要求：
- 保留全部 id/文案/定式：`#url/#cookie/#jwt`（顺序 URL→Cookie→JWT）、`#title/#times/#fix_empty/#bust_cache`、`#drop/#files/#fileList`、`#rubricSection[hidden]` 与 `#use_rubric`（默认不勾）、`#analysisState/#analysisBadges/#analysisSummary/#analysisWarning/#rubricItems/#btnAnalyze/#btnApprove/#btnSyncPreview/#analysisNote/#analysis_id`、`#btnCreate/#btnCreateOnly/#btnRefresh`、`#statusPill/#stJob/#stProgress/#stMsg/#stInst/#barLabel/#barDetail/#bar`、`#scoreTable/#scoreHead/#scoreBody`、`#btnStart/#btnExcel/#btnCancel`、`#log/#historyCount/#historyList/#toast`、`.hist`、`.score-table-scroll`、`[data-score-detail]`、`[data-grading-report]`。
- 渲染函数族（供契约断言）：`renderHomeworkVarianceCenter`（原调用点激活时初始化：绑定事件、加载历史；不再启动服务/设 frame.src）、`renderHomeworkVarianceResult*`（状态/进度/评分表/历史渲染）、`renderVarianceScoreTable`、（命名以承载契约断言 `renderHomeworkVarianceResult|renderVarianceScoreTable` 为准——**两个断言名 T1 已锁定，落地时二者至少其一实现**）。
- 全部网络访问替换为 `window.workbench.*` 新 API；轮询 2500ms 语义保留（终态停）；转义用 `escapeHtml`；数字格式（formatScore mean pvariance varBadge 三色）照移植。
- 下载：报告按钮与 Excel 调 `downloadHomeworkVarianceReport/Excel`（主进程保存对话框）；按钮禁用/恢复语义照旧。
- 文件选择走 `pickHomeworkVarianceFiles()`（chips 增删同网页语义）。
- CSS：`#homework-variance-view` 作用域；`.layout` 双栏（≥1120px）/单栏；`.hist{max-height:min(45vh,520px);overflow-y:auto}`；`.score-table-scroll{overflow-x:auto}`+sticky 列；评分表 min-width:800px。
- 验证：`node --check renderer.js`；契约测试「UI 断言」子集转绿（web_server StaticFiles/web/static 删除断言仍红 → T5）。

---

### Task 4: score-breakdown e2e 重写（原生 + mock HTTP 引擎）

**Files:** Modify: `tests/homework-variance-score-breakdown.e2e.js`（整体重写）

- 关键变化：不再 `page.goto(iframe fixture)`；改为 `electron.launch` 时 env 注入 `PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL=http://127.0.0.1:<mockPort>`、`PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN=test-token`；测试进程内起 Node HTTP mock（复用旧 fixture 的数据结构：/health、/api/jobs、/api/jobs/job-ui、score-breakdown、grading-reports POST、excel GET；响应头带 `Content-Disposition: attachment; filename*=UTF-8''…`；断言收到 `x-workbench-token: test-token`）。
- 驱动：点导航 `#nav-homework-variance` → 原生视图；`waitFor`（Node 侧轮询）。
- 保存对话框覆写：`app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, savePath)`；下载场景断言保存文件字节（PDF magic `%PDF`、非空）与文件名。
- 断言语义清单（逐条保留）：历史 50 条可滚 + `#historyCount` 文案；`.layout` 宽屏多列/1024px 单列；`[data-score-detail]` 展开含分项名；`#scoreHead` 含运行列；`#scoreBody` 行数；每答卷恰 1 `[data-grading-report]` 且禁用语义；下载仅 1 次请求 + 字节落盘；零 pageerror/console.error；kill mock server + app.close 于 finally。
- 两轮连绿（串行）。
- 注意 CSP：一律 `page.evaluate` 轮询（禁 waitForFunction/waitForSelector）。

---

### Task 5: 独立页面退役 + Step 3 清理批次

**Files:**
- Modify: `integrations/homework-variance/web_server.py`（删 StaticFiles 挂载 122-125 含 `STATIC.mkdir`、根路由 696-701；保留 `/health` 与全部 /api/*）
- Delete: `integrations/homework-variance/web/static/index.html`（目录可留空壳？→ **连 `web/` 一并删**，若 `web/uploads` 被引用则保留空目录说明——以 grep `web/` 引用为准，最小删除）
- Modify: `main.js`（清理批次）、`renderer.js`（清理批次）、`tests/homework-injector-llm-settings.test.js`、`tests/homework-injector-layout.e2e.js`（若注释旧名）、`integrations/homework-injector/core.js`/`ocrDocx.py`（陈旧注释）
- Modify: `package.json`（variance extraResources filter 去 `!web/uploads/**`（若目录已删）；test:e2e 条目不变）

**清理批次（Step 3 终审遗留）:**
1. `main.js`：`homework-injector:pick-files` handler 记录 `homeworkInjectorLastPickedPaths = new Set(paths.map(p => path.resolve(p)))`；`inject:start` handler 校验 `payload.filePaths` 全部 ∈ 该集合（否则返回 `{success:false,error:"文件未经过本次选择"}`）；删除恒真的 `homework-injector:stop` handler。
2. `renderer.js`：删除注入器 `event.type==='error'` 不可达分支；修 `renderer.js:2891` 陈旧注释（sidecar 措辞 → 原生视图）。
3. `tests/homework-injector-llm-settings.test.js`：删未用 `http/spawn` 导入与 `requestJson`。
4. `integrations/homework-injector/core.js:77` 与 `lib/ocrDocx.py:19-22` 注释旧名（"sidecar-boundary"类）→ 中性措辞（"契约测试的集成目录卫生检查"）。
- 验证：`npm run check`；`python -m pytest integrations/homework-variance/tests -q`（web_server 改动后必须全绿）；契约测试全绿（含 StaticFiles 不存在断言）；layout e2e 30/30（清理批次后复跑）；zero-install 双 e2e 绿。

---

### Task 6: 定向回归 + 打包抽查

- `npm run check`；`node --test`（variance contract + injector 5 文件 + service）；pytest；`node tests/homework-variance-zero-install.e2e.js` 与 `tests/homework-injector-zero-install.e2e.js`；`node tests/homework-variance-score-breakdown.e2e.js`；`node tests/homework-injector-layout.e2e.js`。
- `npm run pack` 抽查：`resources/integrations/homework-variance` 不含 `web/`（或至少无 index.html）；web_server.py 在包；runtime 仍在包。
- 记录。

---

### Task 7: 文档同步 + 最终全量验证

- 根 README「作业批阅」节：iframe→原生视图、token 不再进 renderer、下载走保存对话框。
- `integrations/homework-variance/README.md`：定位句（iframe→原生）、第 4 部分说明（`#rubricSection` 隐藏保留，后端接口可用）、入口/数据目录。
- `docs/PROJECT_HANDBOOK.md`：§3 行、架构图 iframe 节点、§5.6（含 rubricSection 行与 iframe 承载句）、§6（数据流「iframe 载入 web/static」句）、§7（variance 安全边界：token 仅主进程）、§11 变更记录 Step 4 行。
- `regression-checklist.md`：4/16/19 批阅条目、180、184-190（e2e 指向新语义）。
- 计划文件追加「执行偏差记录」（URL 覆写缝、保存对话框下载、rubricSection 平价、web_server API-only、清理批次）。
- 最终：`npm run test:all`（后台+通知；预期 npm test 计数再增少量【契约与 e2e 同文件重写不增数】）→ EXIT=0；`git diff --check`；`git status` 与基线分类核对；收尾记录。

---

## 自查记录

- **设计覆盖**：§5 Step 4 四子项（原生视图移植 / renderer 不直连 / 主进程代理 / 静态页与挂载退役）+ 验收（无 iframe/allow-downloads；端到端）→ T3/T2/T5 落点；定式（字段顺序、rubricSection 默认隐藏、导航名）在 T1/T3 断言与移植要求中锁定。
- **占位符扫描**：代理模块给全量代码；UI 移植以「源文件+全 id/函数/样式清单」给定（源文件 T5 才删）；无 TBD。
- **命名一致性**：IPC/客户端方法/preload 名称贯穿 T1/T2/T3/T4；`PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL` 缝在 T2/T4 与 T7 偏差记录中一致。
- **已知风险**：web/ 目录删除范围以 grep 引用为准（最小删除，防误删仍被引用的 uploads 路径）；`renderHomeworkVarianceResult|renderVarianceScoreTable` 二选一断言在 T3 落地时回填最终函数名；e2e mock 的 content-disposition 头需与 client 解析正则对齐（`filename*=UTF-8''`）。

---

## 执行偏差记录（已批准/执行期发现）

1. 代理测试缝：`PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL/_TOKEN` 覆写（不 spawn、直连目标）；
2. 下载走主进程保存对话框（含 content-disposition `filename*` 解析与文件名清洗），renderer 无 blob 下载；
3. 第 4 部分死 UI 平价移植（`hidden` + 禁用 + `analysis_id` 透传；`/api/analyses*` 保持可用）；
4. `web_server.py` 仅删静态挂载/根路由（+无用 `HTMLResponse`），全部 `/api/*` 与 `/health` 不变；
5. 执行期发现并修复：计划原文 `client.downloadReport/exportExcel` 箭头函数 this 绑定缺陷；variance client 缓存键补 token；`refreshHomeworkVarianceJob` 迟到响应守卫；`escapeHtml` falsy 收拢致 `data-*="0"` 压空（两处裸插值修复）；注入器选文件白名单「并集」语义（多次 pick 后可运行）；外部并行会话丢失 `let isActivatingTab` 声明被协调者恢复（阻断类故障，已复验）；
6. 接受的 minor：e2e 共享 harness 未抽取、waitFor 异常面泛化、双 GET `/api/jobs`（无副作用）等。
