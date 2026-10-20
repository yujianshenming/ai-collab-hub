# 作业注入内置化 Step 1（Electron 自带 Node）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让工作台的「作业注入」侧车改用工作台内置的 Electron Node 运行时启动（`ELECTRON_RUN_AS_NODE=1` + `process.execPath`），目标机器无需安装 Node.js；保留 `PERSONAL_WORKBENCH_NODE` 覆写与系统 Node 兜底，并用契约测试 + 零安装 e2e 锁定行为。

**Architecture:** 只动 `main.js` 的「候选 → spawn」两处与错误文案：候选从「字符串命令」升级为 `{ command, env }` 对象（内置 Electron 排第一），spawn 时合并候选自带 env。界面、HTTP 协议、token/iframe 全部不动（属后续 Step 3）。测试用仓库既有范式：node:test 静态契约 + playwright-core `_electron` 真启动 e2e。

**Tech Stack:** Electron 36（内置 Node 22）、`node:test`、playwright-core `_electron.launch`、electron-builder（`npm run pack` 抽查）。

**设计依据:** `docs/superpowers/specs/2026-10-10-homework-injection-grading-migration-design.md` §4 Step 1、§7 阶段一验收、§8 风险 1/5。

**交付纪律（覆盖通用模板的 Commit 步骤）:**
- 本仓库要求改动默认**不 `git add`、不 commit、不 push**；本计划所有任务的「Commit」一律替换为「更新改动清单记录，不提交」。
- 一次性产物（含基线记录）放 `temp/`（已 gitignore）。
- Electron E2E 必须**串行单独执行**，不得与 `npm test` 并发（并发会假失败）。
- 工作树开工时是脏的（有既有未提交改动），Task 1 先记录基线，收尾只比对增量。

---

### Task 1: 记录基线 + 契约测试新断言（红）

**Files:**
- Create: `temp/step1-status-before.txt`（基线快照，gitignored）
- Modify: `tests/homework-injector-integration-contract.test.js`（文件末尾追加一个新 test 块）

- [ ] **Step 1: 记录开工基线**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
git status --short > temp/step1-status-before.txt
git rev-parse HEAD >> temp/step1-status-before.txt
```

Expected: `temp/step1-status-before.txt` 生成，包含当前脏工作树的全部条目与 HEAD。

- [ ] **Step 2: 在契约测试末尾追加新断言（当前应为红）**

把以下 test 块追加到 `tests/homework-injector-integration-contract.test.js` 文件末尾（最后一个 test 之后）：

```js
test("homework injector prefers the bundled Electron runtime with explicit fallbacks", () => {
  const main = read("main.js");
  const candidatesStart = main.indexOf("function homeworkInjectorNodeCandidates()");
  const spawnStart = main.indexOf("function spawnHomeworkInjectorNode");
  const spawnEnd = main.indexOf("function killHomeworkInjectorProcessTree");
  assert.ok(candidatesStart > -1 && spawnStart > candidatesStart && spawnEnd > spawnStart,
    "必须能找到注入器 Node 候选与 spawn 函数");
  const candidates = main.slice(candidatesStart, spawnStart);
  const builtin = candidates.indexOf("process.execPath");
  const override = candidates.indexOf("PERSONAL_WORKBENCH_NODE");
  const system = candidates.indexOf("node.exe");
  assert.ok(builtin > -1, "内置运行时（process.execPath）必须是候选");
  assert.ok(candidates.includes("ELECTRON_RUN_AS_NODE"), "内置候选必须设置 ELECTRON_RUN_AS_NODE=1");
  assert.ok(override > -1 && system > -1, "PERSONAL_WORKBENCH_NODE 覆写与系统 Node 兜底必须保留");
  assert.ok(builtin < override && override < system, "候选顺序必须是 内置 → PERSONAL_WORKBENCH_NODE → 系统");
  const spawnBlock = main.slice(spawnStart, spawnEnd);
  assert.ok(spawnBlock.includes("candidate.env"), "spawn 必须合并候选自带的 spawn 环境变量");
  assert.doesNotMatch(main, /找不到 Node\.js，请安装 Node\.js 或设置 PERSONAL_WORKBENCH_NODE/,
    "旧的“请安装 Node.js”报错文案必须退役");
});
```

- [ ] **Step 3: 运行契约测试确认失败（红）**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
node --test tests/homework-injector-integration-contract.test.js
```

Expected: 新 test FAIL，失败点为首个断言 `内置运行时（process.execPath）必须是候选`（当前 main.js 无 `process.execPath`/`ELECTRON_RUN_AS_NODE`）；其余既有 test 全部 PASS。若新 test 因语法/路径错误而 error（而非断言失败），修正后再继续。

- [ ] **Step 4: 记录改动文件（不提交）**

改动清单记入 `temp/step1-status-before.txt` 旁边（追加一行注释即可）：`tests/homework-injector-integration-contract.test.js`。

---

### Task 2: 零安装 e2e 先行（红）

**Files:**
- Create: `tests/homework-injector-zero-install.e2e.js`
- Modify: `package.json`（`scripts.test:e2e` 串入新文件）

- [ ] **Step 1: 新建零安装 e2e**

创建 `tests/homework-injector-zero-install.e2e.js`，完整内容如下：

```js
// 零安装链路回归（迁移 Step 1）：从 PATH 中剔除 Node/Python 目录并清空运行时覆写后，
// 注入器仍必须由工作台内置的 Electron Node 运行时启动。真实启动工作台，userData 隔离。
// 跑法：node tests/homework-injector-zero-install.e2e.js（必须串行，勿与 npm test 并发）
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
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
  env.PATH = String(env.PATH || "")
    .split(path.delimiter)
    .filter((entry) => entry && !/node|python|nvm/i.test(entry))
    .join(path.delimiter);
  env.PERSONAL_WORKBENCH_LOCAL_SERVER_PORT = String(port);
  delete env.PERSONAL_WORKBENCH_NODE;
  delete env.PERSONAL_WORKBENCH_PYTHON;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return env;
}

function probeHealth(port) {
  return new Promise((resolve) => {
    const request = http.get({ hostname: "127.0.0.1", port, path: "/health", timeout: 2000 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on("error", () => resolve(false));
    request.on("timeout", () => { request.destroy(); resolve(false); });
  });
}

(async () => {
  let app;
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: strippedEnv(await freePort()) });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForFunction(() => typeof window.workbench?.startHomeworkInjector === "function", null, { timeout: 15000 });
    const result = await page.evaluate(() => window.workbench.startHomeworkInjector());
    assert.equal(result?.success, true, `剥离 PATH 后注入器未能启动：${JSON.stringify(result).slice(0, 600)}`);
    const port = Number(new URL(result.url).port);
    assert.ok(Number.isInteger(port) && port > 0, `服务 URL 必须带有效端口：${result.url}`);
    assert.equal(await probeHealth(port), true, "注入器 /health 未返回 200");
    await page.evaluate(() => window.workbench.stopHomeworkInjector());
    console.log("零安装回归通过：PATH 无 Node/Python 时注入器由内置运行时启动，/health 200。");
  } catch (error) {
    console.error("零安装回归失败：", error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})();
```

- [ ] **Step 2: 把新 e2e 串入 `test:e2e` 脚本**

修改 `package.json`：把 `scripts.test:e2e` 中 `node tests/homework-injector-layout.e2e.js && node tests/tokenbox-native.e2e.js` 一段改为：

```json
node tests/homework-injector-layout.e2e.js && node tests/homework-injector-zero-install.e2e.js && node tests/tokenbox-native.e2e.js
```

- [ ] **Step 3: 运行新 e2e 确认失败（红）**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
node tests/homework-injector-zero-install.e2e.js
```

Expected: 输出 `零安装回归失败：` 且退出码非 0；失败信息里 `result.error` 为旧文案 `找不到 Node.js，请安装 Node.js 或设置 PERSONAL_WORKBENCH_NODE`（证明剥离 PATH 后系统 Node 不可达、内置运行时尚未实现）。若应用本身启动失败（strippedEnv 导致 boot 异常），先排查测试脚本问题再继续。

- [ ] **Step 4: 记录改动文件（不提交）**

改动清单追加：`tests/homework-injector-zero-install.e2e.js`、`package.json`。

---

### Task 3: main.js 实现内置运行时优先（绿）

**Files:**
- Modify: `main.js`（三处：候选函数、spawn 合并、依赖报错文案）

- [ ] **Step 1: 重写 `homeworkInjectorNodeCandidates()`**

把 main.js 中（约 1545-1552 行）：

```js
function homeworkInjectorNodeCandidates() {
  const configured = String(process.env.PERSONAL_WORKBENCH_NODE || "").trim();
  const candidates = [];
  if (configured) candidates.push(configured);
  candidates.push(process.platform === "win32" ? "node.exe" : "node");
  if (process.platform === "win32") candidates.push("node");
  return candidates;
}
```

替换为：

```js
function homeworkInjectorNodeCandidates() {
  const candidates = [{ command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } }];
  const configured = String(process.env.PERSONAL_WORKBENCH_NODE || "").trim();
  if (configured) candidates.push({ command: configured, env: {} });
  candidates.push({ command: process.platform === "win32" ? "node.exe" : "node", env: {} });
  if (process.platform === "win32") candidates.push({ command: "node", env: {} });
  return candidates;
}
```

- [ ] **Step 2: `spawnHomeworkInjectorNode()` 合并候选 env 并更新报错文案**

把（约 1557-1569 行）：

```js
    if (index >= candidates.length) {
      throw new Error("找不到 Node.js，请安装 Node.js 或设置 PERSONAL_WORKBENCH_NODE");
    }
    const command = candidates[index++];
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
```

替换为：

```js
    if (index >= candidates.length) {
      throw new Error("找不到可用的 Node 运行时：内置运行时启动失败且系统未安装 Node.js，可用 PERSONAL_WORKBENCH_NODE 指定外部解释器");
    }
    const candidate = candidates[index++];
    return new Promise((resolve, reject) => {
      const child = spawn(candidate.command, args, {
        cwd: root,
        env: { ...env, ...candidate.env },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
```

- [ ] **Step 3: 更新依赖缺失文案（`startHomeworkInjector` 内）**

把（约 1658-1661 行）：

```js
    const mammothPath = path.join(root, "node_modules", "mammoth");
    if (!fs.existsSync(mammothPath)) {
      throw new Error("作业注入器依赖未安装，请在 integrations/homework-injector 执行 npm install");
    }
```

替换为：

```js
    const mammothPath = path.join(root, "node_modules", "mammoth");
    if (!fs.existsSync(mammothPath)) {
      throw new Error("作业注入器依赖缺失（node_modules 不完整）：开发态请在 integrations/homework-injector 执行 npm install，正式版请重新安装工作台");
    }
```

- [ ] **Step 4: 语法检查 + 契约测试转绿**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
node --check main.js
node --test tests/homework-injector-integration-contract.test.js
```

Expected: `node --check` 无输出（退出码 0）；契约测试 6 个 test 全部 PASS（含 Task 1 新增的）。

- [ ] **Step 5: 零安装 e2e 转绿**

```bash
node tests/homework-injector-zero-install.e2e.js
```

Expected: 输出 `零安装回归通过：PATH 无 Node/Python 时注入器由内置运行时启动，/health 200。`，退出码 0。

- [ ] **Step 6: 记录改动文件（不提交）**

改动清单追加：`main.js`。

---

### Task 4: 定向回归

**Files:**
- 无代码改动（只运行）

- [ ] **Step 1: 语法检查全链**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
npm run check
```

Expected: 退出码 0（`node --check` 全链 + `scripts/validate-extension.js` 通过）。

- [ ] **Step 2: 注入器相关单测（排除 e2e）**

```bash
node --test tests/homework-injector-integration-contract.test.js tests/homework-injector-parser.test.js tests/homework-injector-rubric.test.js tests/homework-injector-document-rubric.test.js tests/homework-injector-llm-settings.test.js
```

Expected: 全部 PASS 0 失败（契约测试含真实侧车 HTTP 用例，需要本机回环可用）。

- [ ] **Step 3: 零安装 e2e 复跑一次**

```bash
node tests/homework-injector-zero-install.e2e.js
```

Expected: 再次通过（连续两轮通过才算稳定，参考仓库 e2e 惯例）。

- [ ] **Step 4: 记录结果（不提交）**

在 `temp/step1-status-before.txt` 追加：`Task 4: check OK / injector tests N pass / zero-install e2e 2/2`。

---

### Task 5: 打包抽查——node_modules 随包

**Files:**
- 可能修改：`package.json`（仅当抽查失败，见 Step 3 处置）

- [ ] **Step 1: 打包（目录形态，快于便携 exe）**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
npm run pack
```

Expected: `build-output/win-unpacked/` 生成，命令退出码 0。若因网络（electron 二进制下载）失败，解决环境问题后重跑，不得跳过。

- [ ] **Step 2: 抽查产物内容**

```bash
node -e "const fs=require('fs');const p='build-output/win-unpacked/resources/integrations/homework-injector';console.log('webui.js:',fs.existsSync(p+'/webui.js'));console.log('mammoth:',fs.existsSync(p+'/node_modules/mammoth/package.json'));console.log('canvas:',fs.existsSync(p+'/node_modules/@napi-rs/canvas'));console.log('tmp-leak:',fs.existsSync(p+'/tmp'));"
```

Expected: `webui.js: true`、`mammoth: true`、`canvas: true`、`tmp-leak: false`。

- [ ] **Step 3: 若 node_modules 缺失的处置**

若 `mammoth`/`canvas` 为 false：把 `package.json` 中 homework-injector 的 extraResources 条目 filter 改为显式放行依赖再重跑 `npm run pack` 复查：

```json
"filter": ["**/*", "!tmp/**", "!tmp_ocr/**", "!node_modules/.cache/**"]
```

仍缺失时，逐层排查 electron-builder 默认忽略列表，把发现记入 `docs/PROJECT_HANDBOOK.md` §5.7 后再继续。

- [ ] **Step 4: 记录结果（不提交）**

追加记录：`Task 5: pack OK, node_modules 随包（true/true/false）`。`build-output/` 已 gitignore，无需清理。

---

### Task 6: 文档同步

**Files:**
- Modify: `integrations/homework-injector/README.md`
- Modify: `README.md`（根）
- Modify: `docs/PROJECT_HANDBOOK.md`
- Modify: `regression-checklist.md`

- [ ] **Step 1: 更新 `integrations/homework-injector/README.md`（三处）**

① 「在工作台中使用」第 2 条，把：

```
2. 首次进入时，工作台懒启动本地 Node 服务；它只监听 `127.0.0.1` 的动态端口。
```

改为：

```
2. 首次进入时，工作台懒启动本地 Node 服务（由工作台内置的 Electron Node 运行时执行，无需系统安装 Node.js）；它只监听 `127.0.0.1` 的动态端口。
```

② 把第 31 行：

```
Node 解释器默认按 `node.exe`、`node` 顺序查找。PDF 解析依赖要求 Windows x64，以及 Node.js 20.16+ 或 22.3+；推荐使用 x64 版 Node.js 22/24 LTS。依赖安装时必须保留平台可选组件：
```

改为：

```
Node 解释器默认使用工作台内置的 Electron Node 运行时（`ELECTRON_RUN_AS_NODE`，Electron 36 内置 Node 22）；内置运行时不可用时依次回退 `PERSONAL_WORKBENCH_NODE` 指定的外部 Node 与系统 `node.exe`/`node`。PDF 解析依赖要求 Windows x64 与 Node.js 20.16+ 或 22.3+。依赖安装时必须保留平台可选组件：
```

③ 把第 37 行开头 `也可以设置 \`PERSONAL_WORKBENCH_NODE\` 指向明确的 Node 可执行文件。` 改为 `开发/排查时仍可用 \`PERSONAL_WORKBENCH_NODE\` 指向明确的 Node 可执行文件。`（该行其余 OCR/PowerShell 说明保持不变）。

- [ ] **Step 2: 更新根 `README.md`（作业注入节最后一条）**

把：

```
- 需要 Windows x64、本机 x64 版 Node.js 22/24 LTS 和完整依赖：`npm install --include=optional --prefix integrations/homework-injector`。PDF 解析会在加载前校验 Canvas 运行时，独立启动脚本也会检测并自动修复残缺依赖。需要单独分享时运行 `integrations/homework-injector/package-share.ps1`，生成不含凭证、临时文件和 `node_modules` 的 ZIP；接收者解压后双击 `start-homework-injector.cmd`，首次启动自动安装锁定依赖。
```

改为：

```
- 运行注入器不再需要系统 Node.js：工作台使用内置的 Electron Node 运行时启动侧车；开发机首次使用前仍需安装完整依赖：`npm install --include=optional --prefix integrations/homework-injector`。PDF 解析会在加载前校验 Canvas 运行时。需要单独分享时运行 `integrations/homework-injector/package-share.ps1`，生成不含凭证、临时文件和 `node_modules` 的 ZIP；接收者解压后双击 `start-homework-injector.cmd`，首次启动自动安装锁定依赖（分享包流程仍要求接收者安装 Node.js）。
```

- [ ] **Step 3: 更新 `docs/PROJECT_HANDBOOK.md`（三处）**

① §3 功能状态表「作业注入」行的 `需本机 Node 依赖与平台登录态` 改为 `内置 Node 运行时与平台登录态`。

② §5.7 运行前要求条目，把：

```
- 运行前需要 Windows x64、受支持的 x64 Node.js（20.16+ 或 22.3+，推荐 22/24 LTS）和 `integrations/homework-injector/package.json` 中的完整依赖。`@napi-rs/canvas` 是 PDF 解析的显式依赖；`fileParser` 在加载 pdfjs 前验证并补齐 DOMMatrix/ImageData/Path2D。独立分享包不捆绑 `node_modules`，启动器首次安装时包含平台可选组件，并在后续启动检测到原生组件残缺时自动重装。
```

改为：

```
- 运行前需要 Windows x64 和 `integrations/homework-injector/package.json` 中的完整依赖；侧车 Node 运行时默认使用工作台内置的 Electron Node（`ELECTRON_RUN_AS_NODE` + `process.execPath`），候选顺序为 内置 → `PERSONAL_WORKBENCH_NODE` → 系统 `node.exe`/`node`，目标机器无需安装 Node.js。`@napi-rs/canvas` 是 PDF 解析的显式依赖；`fileParser` 在加载 pdfjs 前验证并补齐 DOMMatrix/ImageData/Path2D。独立分享包不捆绑 `node_modules`，启动器首次安装时包含平台可选组件，并在后续启动检测到原生组件残缺时自动重装（分享包流程仍要求系统 Node.js，将随界面原生步骤退役）。
```

③ §11 变更记录：在表头分隔行 `|---|---|---|---|---|` 之后、`| 2026-10-10 | feat/refactor/test | 页面标签四项优化` 行之前，插入新行：

```
| 2026-10-10 | feat/test | 作业注入内置化 Step 1：侧车改用工作台内置的 Electron Node 运行时启动（`ELECTRON_RUN_AS_NODE` + `process.execPath`），候选顺序 内置 → `PERSONAL_WORKBENCH_NODE` → 系统 Node，目标机器不再需要安装 Node.js；依赖缺失报错改为「随包缺失」文案；新增零安装 e2e（剥离 PATH + 隔离 userData 真启动）与契约断言，旧「请安装 Node.js」文案禁止复活 | `main.js`、`tests/homework-injector-integration-contract.test.js`、`tests/homework-injector-zero-install.e2e.js`、`package.json`、`README.md`、`integrations/homework-injector/README.md`、`regression-checklist.md` | `npm run check`；`node --test tests/homework-injector-integration-contract.test.js`；`node tests/homework-injector-zero-install.e2e.js`；`npm run pack` 产物抽查 node_modules 随包；`npm run test:all`；`git diff --check` |
```

- [ ] **Step 4: 更新 `regression-checklist.md`（新增一条）**

在第 17 行（`- [ ] 作业注入集成执行 \`node --check integrations/homework-injector/webui.js\`；...` 那条）之后插入：

```
- [ ] 作业注入零安装链路：`node tests/homework-injector-zero-install.e2e.js`——剥离 PATH 中的 Node/Python 目录、清空 `PERSONAL_WORKBENCH_NODE/PYTHON` 后启动工作台，注入器必须由内置 Electron Node 运行时启动且 `/health` 返回 200；契约测试断言候选顺序 内置 → `PERSONAL_WORKBENCH_NODE` → 系统，旧「请安装 Node.js」文案不得复活。
```

- [ ] **Step 5: 记录改动文件（不提交）**

改动清单追加四个文档文件。

---

### Task 7: 最终全量验证

**Files:**
- 无代码改动（只运行）

- [ ] **Step 1: 全量测试（单测 → 扩展 → 全部 Electron E2E，脚本本身串行）**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
npm run test:all
```

Expected: `npm test`（含 `npm run check`）0 失败；`test:extension` 通过；`test:e2e` 全部 28 组退出码 0（含新增 `homework-injector-zero-install.e2e.js`）。任何失败必须修复后重跑，不得跳过。

- [ ] **Step 2: 交付检查**

```bash
git diff --check
git status --short
```

Expected: `git diff --check` 无输出；`git status --short` 与 `temp/step1-status-before.txt` 基线比对后，**新增条目仅为**：`main.js`、`package.json`、`tests/homework-injector-integration-contract.test.js`、`tests/homework-injector-zero-install.e2e.js`、`README.md`、`integrations/homework-injector/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md`。不得出现 `build-output/`、`temp/`、`runtime/`、Cookie/Token 或个人数据。

- [ ] **Step 3: 收尾记录（不提交）**

在 `temp/step1-status-before.txt` 追加最终结果摘要；改动保持未提交状态，提交时机由用户决定。

---

## 自查记录（写计划时已执行）

- **设计覆盖**：§4 Step 1 的五个子项（候选与 spawn 改造、依赖校验文案、打包抽查、契约测试、零安装路径）分别落在 Task 3、Task 3、Task 5、Task 1、Task 2/4；§7 阶段一的「npm run check + npm test 全绿」「零安装 e2e」「打包抽查」落在 Task 4/5/7；文档同步（§9 清单中本步相关项）落在 Task 6。
- **占位符扫描**：无 TBD/TODO；所有代码块与替换文本均为完整字面量；唯一的条件分支（Task 5 Step 3）给出了确切的替代 filter 与复跑命令。
- **类型/命名一致性**：候选对象形状 `{ command, env }` 在 Task 1 断言、Task 3 实现、Task 2 e2e 行为验证三处一致；测试文件名 `tests/homework-injector-zero-install.e2e.js` 在 Task 2/4/6/7 与 `package.json` 修改处一致；`ELECTRON_RUN_AS_NODE`/`candidate.env`/`PERSONAL_WORKBENCH_NODE` 命名统一。
- **已知限制（记录在案）**：候选回退只在 spawn ENOENT（可执行文件不存在）时发生；内置运行时「启动成功但行为异常」不会自动回退到系统 Node——如需强制外部 Node，当前语义下需要改代码而非环境变量。这与已批准设计（§4 Step 1：内置放最前）一致，实施时不得擅自改变顺序。
