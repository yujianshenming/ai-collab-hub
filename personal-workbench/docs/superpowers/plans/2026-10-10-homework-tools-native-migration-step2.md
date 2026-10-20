# 作业批阅内置化 Step 2（内置可移植 Python + OCR 复用）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给工作台捆绑一个内置可移植 Python 运行时（官方 embeddable 3.11.9 + 交叉安装批阅依赖与 winocr），批阅侧车改为「内置运行时优先」，注入器 OCR 复用同一运行时——目标机器不装 Python 也能用批阅与图片型 DOCX 的 OCR。

**Architecture:** 新增构建脚本生成 `runtime/python/`（gitignored、不进 asar、随 extraResources 打包）。`main.js` 新增 `resolveBuiltinPythonRuntime()` 并把批阅候选顺序改为 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统，spawn 前清理 `PYTHONHOME`/`PYTHONPATH`；批阅引擎子进程用 `sys.executable` 自动继承运行时（无需改 Python 代码）。注入器子进程经 env 获知内置解释器，`fileParser` OCR 优先使用它、失败温和降级。验证用契约测试 + 批阅零安装 e2e + 打包抽查 + 全量回归。

**Tech Stack:** Node 24（构建脚本，`.mjs`）、官方 `python-3.11.9-embed-amd64.zip`（11,249,023 字节，实测可达）、宿主 pip 交叉安装（`--platform win_amd64 --only-binary=:all: --python-version 3.11`，已 dry-run 验证 32 个发行版全部有 wheel）、PowerShell `Expand-Archive`（解压）、electron-builder 24（打包）、playwright-core `_electron`（e2e）。

**设计依据:** `docs/superpowers/specs/2026-10-10-homework-injection-grading-migration-design.md` §4 Step 2、§7 阶段一验收、§8 风险 1-4。前置 Step 1 已完成（注入器已走内置 Electron Node）。

**实测事实（2026-10-10 侦察，实施以此为准）:**
- `lib/ocrDocx.py` 只依赖 `PIL`(Pillow) 与 `winocr`（`recognize_pil_sync`）；winocr 0.0.15 的传递依赖是 `winrt-* 6 件 + winrt-runtime 3.2.1`（均有 cp311 win_amd64 wheel）；**不需要 winsdk**。
- 交叉解析实测安装集（32 个发行版）：fastapi、starlette、pydantic(-core)、uvicorn(click/h11)、pymupdf、openpyxl、python-pptx(lxml/xlsxwriter)、requests、python-multipart、pillow、winocr、winrt-* 等——全部有 win_amd64 wheel。
- 本机 `python` = hermes venv（3.11.15，pip 26.2.1）；`PYTHONHOME`/`PYTHONPATH` 未设置。
- 批阅 `web_server.py` 引擎子进程走 `[sys.executable, ...]`（web_server.py:533-534），自动继承运行时。
- `@electron/asar` 可从 `node_modules` 解析（打包排除抽查用）。

**交付纪律（覆盖通用模板的 Commit 步骤）:**
- 改动默认**不 `git add`、不 commit、不 push**；「Commit」一律替换为「记录改动清单，不提交」。
- 记录与长日志放 `temp/`（gitignored）；`runtime/` 构建产物 gitignored，不得入库。
- Electron E2E 必须**串行单独执行**，不得与 `npm test` 并发。
- 工作树开工时是脏的（118 项既有未提交改动 + Step 1 的 2 处新文件）；Task 1 先记录基线，收尾只比对增量。

---

### Task 1: 基线 + 契约断言 + 批阅零安装 e2e（红）

**Files:**
- Create: `temp/step2-status-before.txt`（基线快照，gitignored）
- Modify: `tests/homework-variance-integration-contract.test.js`（末尾追加新 test）
- Modify: `tests/homework-injector-integration-contract.test.js`（末尾追加新 test）
- Create: `tests/homework-variance-zero-install.e2e.js`
- Modify: `package.json`（`scripts.test:e2e` 串入新 e2e）

- [ ] **Step 1: 记录开工基线**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
git status --short > temp/step2-status-before.txt
git rev-parse HEAD >> temp/step2-status-before.txt
```

并把已知基线追加到文件末尾：

```
# baseline recorded by controller 2026-10-10 (Step 2 start):
# npm run check: PASS; npm test: 502 tests, 501 pass, 1 skip, 0 fail
# Step 1 已完成：main.js 注入器走内置 Electron Node；tests/homework-injector-zero-install.e2e.js 已存在
```

- [ ] **Step 2: 批阅契约测试追加新 test（当前应为红）**

把以下 test 块追加到 `tests/homework-variance-integration-contract.test.js` 文件末尾：

```js
test("homework variance prefers the bundled Python runtime with explicit fallbacks", () => {
  const main = read("main.js");
  const packageJson = JSON.parse(read("package.json"));
  const gitignore = read(".gitignore");
  const candidatesStart = main.indexOf("function homeworkVariancePythonCandidates()");
  const spawnStart = main.indexOf("function spawnHomeworkVariancePython");
  assert.ok(candidatesStart > -1 && spawnStart > candidatesStart, "必须能找到方差 Python 候选与 spawn 函数");
  const candidates = main.slice(candidatesStart, spawnStart);
  const builtin = candidates.indexOf("resolveBuiltinPythonRuntime");
  const override = candidates.indexOf("PERSONAL_WORKBENCH_PYTHON");
  const system = candidates.indexOf("python.exe");
  assert.ok(builtin > -1, "内置运行时解析（resolveBuiltinPythonRuntime）必须是候选");
  assert.ok(override > -1 && system > -1, "PERSONAL_WORKBENCH_PYTHON 覆写与系统兜底必须保留");
  assert.ok(builtin < override && override < system, "候选顺序必须是 内置 → PERSONAL_WORKBENCH_PYTHON → 系统");
  assert.match(main, /function resolveBuiltinPythonRuntime\(/);
  assert.match(main, /"runtime", "python", "python\.exe"/);
  assert.match(main, /delete env\.PYTHONHOME/);
  assert.match(main, /delete env\.PYTHONPATH/);
  assert.match(main, /PERSONAL_WORKBENCH_INJECTOR_PYTHON/);
  const extraResources = packageJson.build?.extraResources || [];
  assert.ok(extraResources.some((entry) => entry.to === "runtime"), "extraResources 必须带入 runtime/");
  assert.ok((packageJson.build?.files || []).includes("!runtime/**"), "files 必须排除 runtime/** 防进 asar");
  assert.match(gitignore, /^runtime\/$/m);
});
```

- [ ] **Step 3: 注入器契约测试追加 OCR 断言（当前应为红）**

把以下 test 块追加到 `tests/homework-injector-integration-contract.test.js` 文件末尾：

```js
test("homework injector OCR prefers the workbench-injected Python interpreter", () => {
  const fileParser = fs.readFileSync(path.join(integration, "lib", "fileParser.js"), "utf8");
  const start = fileParser.indexOf("function ocrDocxWithPython(");
  const end = fileParser.indexOf("/**", start + 1);
  assert.ok(start > -1 && end > start, "必须能找到 ocrDocxWithPython 函数块");
  const block = fileParser.slice(start, end);
  const injected = block.indexOf("PERSONAL_WORKBENCH_INJECTOR_PYTHON");
  const fallback = block.indexOf("PERSONAL_WORKBENCH_PYTHON");
  const system = block.indexOf("'python'");
  assert.ok(injected > -1 && fallback > -1 && system > -1, "三级解释器候选必须齐全");
  assert.ok(injected < fallback && fallback < system, "优先顺序必须是 INJECTOR → PYTHON → python");
  assert.match(block, /delete pyEnv\.PYTHONHOME/);
  assert.match(block, /delete pyEnv\.PYTHONPATH/);
  assert.match(block, /spawn\(pyCommand,/);
  assert.doesNotMatch(block, /spawn\((['"])python\1,/);
});
```

- [ ] **Step 4: 新建批阅零安装 e2e**

创建 `tests/homework-variance-zero-install.e2e.js`，完整内容如下：

```js
// 零安装链路回归（迁移 Step 2）：从 PATH 中剔除 Python 目录并清空运行时覆写后，
// 批阅服务仍必须由工作台内置的可移植 Python 运行时启动。真实启动工作台，userData 隔离。
// 前置：先执行 npm run runtime:build 生成 runtime/python。
// 跑法：node tests/homework-variance-zero-install.e2e.js（必须串行，勿与 npm test 并发）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("homework-variance-zero-install");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
const runtimePython = path.join(ROOT, "runtime", "python", "python.exe");

if (!fs.existsSync(runtimePython)) {
  console.error(`缺少内置 Python 运行时：${runtimePython}\n请先执行 npm run runtime:build 再跑本测试。`);
  process.exit(1);
}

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
    await page.waitForFunction(() => typeof window.workbench?.startHomeworkVariance === "function", null, { timeout: 15000 });
    const result = await page.evaluate(() => window.workbench.startHomeworkVariance());
    assert.equal(result?.success, true, `剥离 PATH 后批阅服务未能启动：${JSON.stringify(result).slice(0, 600)}`);
    const port = Number(new URL(result.url).port);
    assert.ok(Number.isInteger(port) && port > 0, `服务 URL 必须带有效端口：${result.url}`);
    assert.equal(await probeHealth(port), true, "批阅服务 /health 未返回 200");
    await page.evaluate(() => window.workbench.stopHomeworkVariance());
    console.log("零安装回归通过：PATH 无 Python 时批阅服务由内置运行时启动，/health 200。");
  } catch (error) {
    console.error("零安装回归失败：", error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})();
```

- [ ] **Step 5: 把新 e2e 串入 `test:e2e` 脚本**

修改 `package.json`：把 `scripts.test:e2e` 中 `node tests/homework-injector-zero-install.e2e.js && node tests/tokenbox-native.e2e.js` 一段改为：

```
node tests/homework-injector-zero-install.e2e.js && node tests/homework-variance-zero-install.e2e.js && node tests/tokenbox-native.e2e.js
```

- [ ] **Step 6: 运行确认红**

```bash
node --test tests/homework-variance-integration-contract.test.js
node --test tests/homework-injector-integration-contract.test.js
node tests/homework-variance-zero-install.e2e.js
```

Expected:
- 批阅契约：新 test FAIL（首个断言「内置运行时解析…」）；既有 test 全 PASS。
- 注入器契约：新 test FAIL（`PERSONAL_WORKBENCH_INJECTOR_PYTHON` 尚未出现）；既有 7 test 全 PASS。
- 零安装 e2e：exit 1，输出为守卫信息 `缺少内置 Python 运行时…请先执行 npm run runtime:build`（此时运行时尚未构建，属预期；**行为性红** 在 Task 2 构建完成后见证）。

- [ ] **Step 7: 记录改动文件（不提交）**

追加到 `temp/step2-status-before.txt`：`changed: tests/homework-variance-integration-contract.test.js, tests/homework-injector-integration-contract.test.js, tests/homework-variance-zero-install.e2e.js(new), package.json (test:e2e)`

---

### Task 2: 构建脚本 + 运行时产物 + 打包/ignore 配置

**Files:**
- Modify: `.gitignore`（build-output/ 之后加一行 `runtime/`）
- Create: `scripts/build-python-runtime.mjs`
- Modify: `package.json`（scripts 加 `runtime:build`；`check` 串入新脚本语法检查；`build.files` 加 `!runtime/**`；`build.extraResources` 加 runtime 条目）

- [ ] **Step 1: `.gitignore` 加 `runtime/`**

把：

```
temp/
build-output/
sidecars/*.exe
```

改为：

```
temp/
build-output/
runtime/
sidecars/*.exe
```

- [ ] **Step 2: 创建 `scripts/build-python-runtime.mjs`**

完整内容：

```js
// 构建工作台内置的可移植 Python 运行时（Windows x64）。
// 下载官方 embeddable 发行版并交叉安装批阅依赖与 OCR 组件到 runtime/python/。
// 产物：gitignored（runtime/）、不进 asar（files "!runtime/**"）、随 extraResources 打包。
// 用法：npm run runtime:build [-- --no-ocr] [-- --force]（--force 重新下载 ZIP）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY_VERSION = "3.11.9";
const PY_SERIES = "3.11";
const ZIP_NAME = `python-${PY_VERSION}-embed-amd64.zip`;
const ZIP_URL = `https://www.python.org/ftp/python/${PY_VERSION}/${ZIP_NAME}`;
const ZIP_URLS = [
  ZIP_URL,
  `https://mirrors.huaweicloud.com/python/${PY_VERSION}/${ZIP_NAME}`,
  `https://registry.npmmirror.com/-/binary/python/${PY_VERSION}/${ZIP_NAME}`
];
const RUNTIME_DIR = path.join(ROOT, "runtime", "python");
const DOWNLOAD_DIR = path.join(ROOT, "runtime", "downloads");
const ZIP_PATH = path.join(DOWNLOAD_DIR, ZIP_NAME);
const SITE_PACKAGES = path.join(RUNTIME_DIR, "Lib", "site-packages");
const REQUIREMENTS = path.join(ROOT, "integrations", "homework-variance", "requirements.txt");
const PYTHON_EXE = path.join(RUNTIME_DIR, "python.exe");
const PTH_PATH = path.join(RUNTIME_DIR, `python${PY_SERIES.replace(".", "")}._pth`);

const args = process.argv.slice(2);
const withOcr = !args.includes("--no-ocr");
const force = args.includes("--force");

function fail(message) {
  console.error(`runtime:build 失败：${message}`);
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: "inherit", windowsHide: true, ...options });
  if (result.error) fail(`${command} 无法执行：${result.error.message}`);
  if (result.status !== 0) fail(`${command} 退出码 ${result.status}`);
}

async function downloadZip() {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  if (fs.existsSync(ZIP_PATH) && !force) {
    if (fs.statSync(ZIP_PATH).size >= 1000000) {
      console.log(`▶ 复用已下载的 ${ZIP_NAME}`);
      return;
    }
    console.log("▶ 已缓存 ZIP 体积异常，重新下载");
  }
  for (const url of ZIP_URLS) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      console.log(`▶ 下载 ${url}（第 ${attempt} 次尝试）`);
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
        if (!response.ok) {
          console.log(`▶ 下载失败：HTTP ${response.status}，${response.status >= 500 ? "重试本源" : "换源"}`);
          if (response.status >= 400 && response.status < 500) break;
          continue;
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length < 1000000) {
          console.log(`▶ ZIP 体积异常（${buffer.length} 字节），换源`);
          break;
        }
        const partialPath = `${ZIP_PATH}.part`;
        fs.writeFileSync(partialPath, buffer);
        fs.renameSync(partialPath, ZIP_PATH);
        console.log(`▶ 已保存 ${ZIP_PATH}（${buffer.length} 字节）`);
        return;
      } catch (error) {
        console.log(`▶ 下载中断：${error.message}`);
      }
    }
  }
  fail(`全部下载源均失败（共 ${ZIP_URLS.length} 个源）：请检查网络后重试，或手动下载 ${ZIP_NAME} 到 ${DOWNLOAD_DIR}`);
}

function extractZip() {
  fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  console.log(`▶ 解压到 ${RUNTIME_DIR}`);
  run("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    `Expand-Archive -LiteralPath '${ZIP_PATH.replace(/'/g, "''")}' -DestinationPath '${RUNTIME_DIR.replace(/'/g, "''")}' -Force`
  ]);
}

function patchPth() {
  if (!fs.existsSync(PTH_PATH)) fail(`找不到 ${PTH_PATH}`);
  fs.writeFileSync(PTH_PATH, ["python311.zip", ".", "Lib\\site-packages", "import site", ""].join("\r\n"), "utf8");
  console.log(`▶ 已写入 ${PTH_PATH}（启用 site-packages）`);
}

function findHostPython() {
  const candidates = [];
  const configured = String(process.env.PERSONAL_WORKBENCH_PYTHON || "").trim();
  if (configured) candidates.push({ command: configured, prefix: [] });
  candidates.push({ command: process.platform === "win32" ? "python.exe" : "python3", prefix: [] });
  candidates.push({ command: "python", prefix: [] });
  if (process.platform === "win32") candidates.push({ command: "py", prefix: ["-3"] });
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.command, [...candidate.prefix, "--version"], { stdio: "pipe", windowsHide: true });
    if (!probe.error && probe.status === 0) {
      const version = String(probe.stdout || probe.stderr || "").trim();
      console.log(`▶ 宿主解释器：${candidate.command}（${version}）`);
      return candidate;
    }
  }
  fail("找不到可用的宿主 Python（用于执行 pip 交叉安装；可设置 PERSONAL_WORKBENCH_PYTHON）");
}

function installDependencies(host) {
  fs.mkdirSync(SITE_PACKAGES, { recursive: true });
  const packages = ["-r", REQUIREMENTS];
  if (withOcr) packages.push("winocr", "pillow");
  console.log(`▶ 交叉安装依赖到 ${SITE_PACKAGES}（win_amd64 / python ${PY_SERIES}${withOcr ? "，含 OCR" : "，不含 OCR"}）`);
  run(host.command, [
    ...host.prefix,
    "-m", "pip", "install",
    "--target", SITE_PACKAGES,
    "--platform", "win_amd64",
    "--implementation", "cp",
    "--python-version", PY_SERIES,
    "--only-binary=:all:",
    ...packages
  ], { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
}

function selfCheck() {
  const snippets = ["import fastapi, uvicorn, fitz, openpyxl, multipart, requests, pptx"];
  if (withOcr) snippets.push("from PIL import Image; from winocr import recognize_pil_sync");
  for (const snippet of snippets) {
    console.log(`▶ 自检：python -c "${snippet}"`);
    const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    const result = spawnSync(PYTHON_EXE, ["-c", snippet], { stdio: "inherit", windowsHide: true, env });
    if (result.error) fail(`自检无法执行：${result.error.message}`);
    if (result.status !== 0) fail(`自检失败：${snippet}`);
  }
}

function directorySize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? directorySize(full) : fs.statSync(full).size;
  }
  return total;
}

await downloadZip();
extractZip();
patchPth();
installDependencies(findHostPython());
selfCheck();
const sizeMb = (directorySize(RUNTIME_DIR) / (1024 * 1024)).toFixed(1);
console.log(`\n✔ 运行时构建完成：${RUNTIME_DIR}（约 ${sizeMb} MB）`);
if (!withOcr) console.log("（本次构建未包含 OCR 组件：--no-ocr）");
```

- [ ] **Step 3: `package.json` 四处小改**

1. `scripts` 中 `"pack"` 之前插入：`"runtime:build": "node scripts/build-python-runtime.mjs",`（保持 JSON 合法，注意逗号）。
2. `check` 脚本：把 `node --check integrations/homework-injector/webui.js && node scripts/validate-extension.js` 改为 `node --check integrations/homework-injector/webui.js && node --check scripts/build-python-runtime.mjs && node scripts/validate-extension.js`。
3. `build.files`：`["**/*", "!dist/*", "!build-output/*"]` 改为 `["**/*", "!dist/*", "!build-output/*", "!runtime/**"]`。
4. `build.extraResources` 数组追加一条（放在最后，注意逗号；排除下载缓存）：

```json
{ "from": "runtime", "to": "runtime", "filter": ["**/*", "!downloads/**"] }
```

- [ ] **Step 4: 运行构建**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
npm run runtime:build
```

Expected: 退出码 0；输出包含 `▶ 下载 …`（或复用）、`▶ 已写入 …_pth`、`▶ 宿主解释器：…`、`▶ 交叉安装依赖…`、两条自检（均无报错）、`✔ 运行时构建完成：…（约 NN MB）`。耗时约 2–6 分钟（下载 ZIP + 全部 wheel）。若网络失败：重试一次；仍失败以 BLOCKED 回报。

- [ ] **Step 5: 产物抽查**

```bash
node -e "const fs=require('fs');const p='runtime/python';console.log('python.exe:',fs.existsSync(p+'/python.exe'));console.log('site-packages:',fs.existsSync(p+'/Lib/site-packages/fastapi'));console.log('fitz:',fs.existsSync(p+'/Lib/site-packages/fitz'));console.log('winocr:',fs.existsSync(p+'/Lib/site-packages/winocr'))"
git check-ignore -v runtime/python/python.exe
```

Expected: 四个 `true`；`git check-ignore` 命中 `.gitignore` 的 `runtime/` 行（确认不入库）。

- [ ] **Step 6: 见证行为性红（关键证据）**

```bash
node tests/homework-variance-zero-install.e2e.js
```

Expected: exit 1，失败消息为 `剥离 PATH 后批阅服务未能启动：{"success":false,"error":"找不到 Python 解释器，请安装 Python 3.10+ 或设置 PERSONAL_WORKBENCH_PYTHON",…}`——证明「PATH 无 Python 时系统解释器不可达、内置运行时尚未接线」，这是接线前的真实红灯。

- [ ] **Step 7: 记录（不提交）**

追加：`Task 2: runtime build OK (~NN MB), gitignored; behavioral RED witnessed (old python candidates unreachable with stripped PATH)`

---

### Task 3: main.js 接线 + fileParser OCR 复用（绿）

**Files:**
- Modify: `main.js`（四处）
- Modify: `integrations/homework-injector/lib/fileParser.js`（一处）

- [ ] **Step 1: 新增内置运行时解析并重写批阅候选（main.js，约 1272 行）**

把：

```js
function homeworkVariancePythonCandidates() {
  const configured = String(process.env.PERSONAL_WORKBENCH_PYTHON || "").trim();
  const candidates = [];
  if (configured) candidates.push({ command: configured, prefix: [] });
  candidates.push({ command: process.platform === "win32" ? "python.exe" : "python3", prefix: [] });
  candidates.push({ command: "python", prefix: [] });
  if (process.platform === "win32") candidates.push({ command: "py", prefix: ["-3"] });
  return candidates;
}
```

替换为：

```js
function builtinPythonRuntimeCandidates() {
  return [...new Set([
    app.isPackaged ? path.join(process.resourcesPath, "runtime", "python", "python.exe") : "",
    path.join(__dirname, "runtime", "python", "python.exe")
  ].filter(Boolean).map((candidate) => path.resolve(candidate)))];
}

function resolveBuiltinPythonRuntime() {
  for (const candidate of builtinPythonRuntimeCandidates()) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return "";
}

function homeworkVariancePythonCandidates() {
  const candidates = [];
  const builtin = resolveBuiltinPythonRuntime();
  if (builtin) candidates.push({ command: builtin, prefix: [] });
  const configured = String(process.env.PERSONAL_WORKBENCH_PYTHON || "").trim();
  if (configured) candidates.push({ command: configured, prefix: [] });
  candidates.push({ command: process.platform === "win32" ? "python.exe" : "python3", prefix: [] });
  candidates.push({ command: "python", prefix: [] });
  if (process.platform === "win32") candidates.push({ command: "py", prefix: ["-3"] });
  return candidates;
}
```

- [ ] **Step 2: 批阅 spawn env 清理（main.js `startHomeworkVariance()` 内）**

把：

```js
    const env = {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1",
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA: dataRoot,
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN: token,
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_SECRETS: path.join(dataRoot, "secrets.json")
    };
```

改为（追加两行 delete，不改原字段）：

```js
    const env = {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1",
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA: dataRoot,
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN: token,
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_SECRETS: path.join(dataRoot, "secrets.json")
    };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
```

- [ ] **Step 3: 注入器 spawn env 注入 OCR 解释器（main.js `startHomeworkInjector()` 内）**

把：

```js
    const env = {
      ...process.env,
      PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA: dataRoot,
      PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_TOKEN: token
    };
```

改为：

```js
    const env = {
      ...process.env,
      PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA: dataRoot,
      PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_TOKEN: token
    };
    const builtinPython = resolveBuiltinPythonRuntime();
    if (builtinPython) env.PERSONAL_WORKBENCH_INJECTOR_PYTHON = builtinPython;
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
```

- [ ] **Step 4: fileParser OCR 解释器解析**

把 `integrations/homework-injector/lib/fileParser.js` 的 `ocrDocxWithPython` 开头：

```js
function ocrDocxWithPython(filePath) {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'ocrDocx.py');
    const py = spawn('python', ['-u', script, filePath, '--segments'], {
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    });
```

替换为：

```js
function ocrDocxWithPython(filePath) {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'ocrDocx.py');
    const pyCommand = String(
      process.env.PERSONAL_WORKBENCH_INJECTOR_PYTHON
      || process.env.PERSONAL_WORKBENCH_PYTHON
      || 'python'
    ).trim() || 'python';
    const pyEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
    delete pyEnv.PYTHONHOME;
    delete pyEnv.PYTHONPATH;
    const py = spawn(pyCommand, ['-u', script, filePath, '--segments'], {
      windowsHide: true,
      env: pyEnv
    });
```

（失败降级逻辑不动：spawn error 与超时都会 reject，由调用方 catch 后回退 mammoth 纯文本。）

- [ ] **Step 5: 语法检查 + 契约测试转绿**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
node --check main.js
node --check integrations/homework-injector/lib/fileParser.js
node --test tests/homework-variance-integration-contract.test.js
node --test tests/homework-injector-integration-contract.test.js
```

Expected: check 无输出；批阅契约 2 个 test 全 PASS；注入器契约 8 个 test 全 PASS。

- [ ] **Step 6: 两个零安装 e2e 转绿**

```bash
node tests/homework-variance-zero-install.e2e.js
node tests/homework-injector-zero-install.e2e.js
```

Expected: 两条都输出「零安装回归通过…」且 exit 0（批阅条含 `/health` 200；注入器条为 Step 1 的既有测试，确认未被本次改动破坏）。

- [ ] **Step 7: 记录（不提交）**

追加：`Task 3: main.js wiring + fileParser OK; variance contract 2/2, injector contract 8/8; both zero-install e2e GREEN`

---

### Task 4: 定向回归

**Files:** 无代码改动（只运行）

- [ ] **Step 1: 语法检查全链**

```bash
npm run check
```

Expected: 退出码 0（新增 `node --check scripts/build-python-runtime.mjs` 一并通过）。

- [ ] **Step 2: 注入器 + 批阅单测**

```bash
node --test tests/homework-injector-integration-contract.test.js tests/homework-injector-parser.test.js tests/homework-injector-rubric.test.js tests/homework-injector-document-rubric.test.js tests/homework-injector-llm-settings.test.js tests/homework-variance-integration-contract.test.js
```

Expected: 全部 PASS 0 失败。

- [ ] **Step 3: Python 侧单测（宿主解释器，不受运行时影响）**

```bash
python -m pytest integrations/homework-variance/tests -q
```

Expected: 全部通过（既有跳过项允许保留）。

- [ ] **Step 4: 批阅 UI e2e（在真实运行时下走一遍）**

```bash
node tests/homework-variance-score-breakdown.e2e.js
```

Expected: 通过（该 e2e 会真启动工作台，批阅服务此时应自动选用内置运行时）。

- [ ] **Step 5: 记录（不提交）**

追加：`Task 4: check OK; node tests 6 files pass; pytest OK; score-breakdown e2e OK`

---

### Task 5: 打包抽查——runtime 随包且不进 asar

**Files:** 可能修改：`package.json`（仅当抽查失败）

- [ ] **Step 1: 打包**

```bash
npm run pack
```

Expected: `build-output/win-unpacked/` 更新，退出码 0（耗时可达数分钟）。

- [ ] **Step 2: 抽查产物**

```bash
node -e "const fs=require('fs');const r='build-output/win-unpacked/resources';console.log('runtime exe:',fs.existsSync(r+'/runtime/python/python.exe'));console.log('runtime fastapi:',fs.existsSync(r+'/runtime/python/Lib/site-packages/fastapi'));console.log('variance src:',fs.existsSync(r+'/integrations/homework-variance/web_server.py'));console.log('runtime downloads leak:',fs.existsSync(r+'/runtime/downloads'));"
"build-output/win-unpacked/resources/runtime/python/python.exe" -c "import fastapi, uvicorn, fitz, openpyxl, multipart; print('packaged runtime imports ok')"
node -e "const asar=require('@electron/asar');const list=asar.listPackage('build-output/win-unpacked/resources/app.asar');console.log('asar runtime/python entries:',list.filter((p)=>p.includes('runtime/python')).length)"
```

Expected: 前三个 `true`、`runtime downloads leak: false`（extrarResources filter 已排除下载缓存）；打包内 python 打印 `packaged runtime imports ok` 且退出码 0；asar 内 `runtime/python` 条目数为 `0`（已在 `files` 中排除）。

- [ ] **Step 3: 若 runtime 缺失的处置**

若 `resources/runtime` 缺失：检查 `build.extraResources` 的 runtime 条目与 `filter`，修正后重跑 `npm run pack` 复查；并把发现记入 `docs/PROJECT_HANDBOOK.md` §5.6 再继续。

- [ ] **Step 4: 记录（不提交）**

追加：`Task 5: pack OK; resources/runtime 随包且可 import; asar runtime=0`

---

### Task 6: 文档同步

**Files:**
- Modify: `integrations/homework-variance/README.md`（四处）
- Modify: `integrations/homework-injector/README.md`（一处：OCR 句）
- Modify: `README.md`（根，批阅节一条）
- Modify: `docs/PROJECT_HANDBOOK.md`（§5.6 一条 + §11 变更记录行）
- Modify: `regression-checklist.md`（新增一条）

- [ ] **Step 1: `integrations/homework-variance/README.md` 四处**

① 第 27 行，把：

```
2. 首次进入时，工作台懒启动本地 Python 服务；它只监听 `127.0.0.1` 的动态端口。
```

改为：

```
2. 首次进入时，工作台懒启动本地 Python 服务（由工作台内置的可移植 Python 运行时执行，无需系统安装 Python）；它只监听 `127.0.0.1` 的动态端口。
```

② 第 34 行，把：

```
Python 解释器默认按 `python.exe`、`python`、`py -3` 顺序查找。依赖安装：
```

改为：

```
Python 解释器默认使用工作台内置的可移植 Python 运行时（`runtime/python`，随包分发，已含 `requirements.txt` 依赖与 OCR 组件）；内置运行时无法启动时依次回退 `PERSONAL_WORKBENCH_PYTHON` 指定的解释器与系统 `python.exe`/`python`/`py -3`。开发机为系统解释器安装依赖（可选）：
```

③ 第 40 行，把：

```
也可以设置 `PERSONAL_WORKBENCH_PYTHON` 指向明确的 Python 可执行文件。
```

改为：

```
开发/排查时仍可用 `PERSONAL_WORKBENCH_PYTHON` 指向明确的 Python 可执行文件。
```

④ 第 72 行，把：

```
`package.json` 的 `extraResources` 会把集成源代码放到打包应用的 `resources/integrations/homework-variance`。便携包不会自动捆绑 Python 解释器和第三方依赖，目标机器需要安装 Python 3.10+ 并安装 `requirements.txt`；后续如果要实现完全免安装分发，应另行引入固定 Python runtime 和依赖封装，不在本次集成中隐式扩大范围。
```

改为：

```
`package.json` 的 `extraResources` 会把集成源代码与内置 Python 运行时（`runtime/`）放到打包应用的 `resources/`。目标机器无需安装 Python：内置运行时由 `npm run runtime:build` 构建（产物 `runtime/python` 已 gitignore，随包分发，含 `requirements.txt` 依赖与 winocr OCR 组件）。系统 Python 仅用于开发与 Python 单元测试。
```

- [ ] **Step 2: `integrations/homework-injector/README.md` OCR 句（第 37 行内）**

把：

```
图片型 docx 的 OCR 仍需要本机 Python 与 `winocr`；EMF/WMF 图片需要 Windows PowerShell 与 `System.Drawing`（Windows 工作台默认具备）。
```

改为：

```
图片型 docx 的 OCR 使用工作台内置 Python 运行时中的 `winocr`（随包，无需本机 Python；单独调试未配置运行时时回退系统 `python`，失败时温和降级为纯文本）；EMF/WMF 图片需要 Windows PowerShell 与 `System.Drawing`（Windows 工作台默认具备）。
```

- [ ] **Step 3: 根 `README.md` 批阅节一条**

把：

```
- 需要本机 Python 3.10+ 和依赖：`python -m pip install -r integrations/homework-variance/requirements.txt`。便携包当前不捆绑 Python runtime。
```

改为：

```
- 运行批阅不再需要系统 Python：工作台使用内置的可移植 Python 运行时（随包分发，含批阅依赖与 winocr OCR 组件；开发机构建一次 `npm run runtime:build`）。系统 Python 仅用于开发与 Python 单元测试。
```

- [ ] **Step 4: `docs/PROJECT_HANDBOOK.md`（两处）**

① §5.6，把：

```
- 运行前需要 Python 3.10+ 和 `integrations/homework-variance/requirements.txt` 中的依赖（PDF/PPTX 正文提取依赖可选，未安装时接口明确提示）。便携包通过 `extraResources` 带入 Python 源码，但当前不捆绑 Python runtime，未安装依赖时工作台应显示明确错误。
```

改为：

```
- 运行器默认使用工作台内置的可移植 Python 运行时（`runtime/python`，由 `npm run runtime:build` 生成，随 `extraResources` 打包，内含 `requirements.txt` 依赖与 winocr OCR 组件；候选顺序 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统 `python.exe`/`python`/`py -3`，spawn 前清理 `PYTHONHOME`/`PYTHONPATH`）。系统 Python 仅用于开发与单元测试；PDF/PPTX 正文提取依赖缺失时接口明确提示。
```

② §11 变更记录：在表头分隔行 `|---|---|---|---|---|` 之后、`| 2026-10-10 | feat/test | 作业注入内置化 Step 1` 行之前，插入：

```
| 2026-10-10 | feat/test | 作业批阅内置化 Step 2：捆绑工作台内置可移植 Python 运行时（官方 embeddable 3.11.9 + 交叉安装批阅依赖与 winocr；`npm run runtime:build` 生成 `runtime/`，gitignored、不进 asar、随 extraResources 打包）；批阅侧车候选顺序 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统，spawn 清理 `PYTHONHOME`/`PYTHONPATH`；注入器 OCR 复用同一运行时（主进程注入 `PERSONAL_WORKBENCH_INJECTOR_PYTHON`，fileParser 优先读取，失败温和降级）；新增批阅零安装 e2e 与契约断言 | `scripts/build-python-runtime.mjs`（新增）、`main.js`、`integrations/homework-injector/lib/fileParser.js`、`tests/homework-variance-zero-install.e2e.js`（新增）、`tests/homework-variance-integration-contract.test.js`、`tests/homework-injector-integration-contract.test.js`、`package.json`、`.gitignore`、`README.md`、`integrations/homework-variance/README.md`、`integrations/homework-injector/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run runtime:build` 自检通过；`node tests/homework-variance-zero-install.e2e.js`；`npm run pack` 产物含 `resources/runtime/python`；`python -m pytest integrations/homework-variance/tests -q`；`npm run test:all`；`git diff --check` |
```

- [ ] **Step 5: `regression-checklist.md` 新增一条**

在「作业注入零安装链路」条目之后插入：

```
- [ ] 作业批阅零安装链路：`node tests/homework-variance-zero-install.e2e.js`——剥离 PATH 中的 Python 目录、清空 `PERSONAL_WORKBENCH_PYTHON` 后，批阅服务必须由内置可移植 Python 运行时启动且 `/health` 返回 200；契约测试断言候选顺序 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统，`runtime/` 必须 gitignored、随 extraResources 打包且不进 asar；注入器 OCR 解释器优先走 `PERSONAL_WORKBENCH_INJECTOR_PYTHON`。
```

- [ ] **Step 6: 记录（不提交）**

追加：`changed: integrations/homework-variance/README.md, integrations/homework-injector/README.md, README.md, docs/PROJECT_HANDBOOK.md, regression-checklist.md (docs)`

---

### Task 7: 最终全量验证

**Files:** 无代码改动（只运行）

- [ ] **Step 1: 全量测试**

```bash
cd "C:\Users\24391\Documents\ai-collab-hub\personal-workbench"
npm run test:all > temp/step2-testall.log 2>&1; echo "EXIT=$?"
```

Expected: `EXIT=0`。`npm test` 应为 **505 项（504 pass / 1 skip / 0 fail）**（Step 1 后为 502；本步新增 3 个契约 test：批阅候选 1、注入器 OCR 1、引擎引导守卫 1）；extension 8/8；全部 e2e（含两个零安装）退出码 0。命令很重（10–30 分钟）：用后台运行并在完成通知后读取；期间不得并发其他命令。任何失败如实回报 BLOCKED（引用日志段），不要修复。

- [ ] **Step 2: 交付检查**

```bash
git diff --check
git status --short
```

基线对比：先取快照行数，再 diff：

```bash
N=$(grep -n "^# baseline" temp/step2-status-before.txt | head -1 | cut -d: -f1)
N=$((N - 1))
diff <(head -"$N" temp/step2-status-before.txt | sort) <(git status --short | sort)
```

Expected: `git diff --check` 退出码 0（仅 autocrlf 既有提示）；diff 逐行**分类核对**——属于本步的增量应恰为 4 行：

```
>  M .gitignore
>  M tests/homework-variance-integration-contract.test.js
> ?? scripts/build-python-runtime.mjs
> ?? tests/homework-variance-zero-install.e2e.js
```

其余 delta 行必须逐条能归因到并行进行中的「公司模型接入」工作流（`llm-model-registry.js`、`tests/llm-model-registry.test.js`、`model-catalog.js`、`tests/model-catalog.test.js` 等，可能继续演化）——归因不明的一律停下核对。不得出现 `runtime/`、`temp/`、`build-output/` 相关条目（均已 ignore）。

- [ ] **Step 3: 收尾记录（不提交）**

追加：`Task 7: test:all EXIT=0 (npm test 504: 503 pass / 1 skip / 0 fail); git diff --check clean; git status vs baseline = +2 (two new files); 全部完成`

---

## 执行偏差记录（已批准，2026-10-10 执行期补充）

1. **main.js 增加 runpy 引导启动 web_server.py**：内置 Python 为 embeddable 发行版，`python311._pth` 隔离使脚本目录不进入 `sys.path`（`PYTHONPATH` 亦被忽略），`python web_server.py` 会 `ModuleNotFoundError: polymas_grade_engine`（web_server.py 自身有三处同目录导入）。修复：`HOMEWORK_VARIANCE_SCRIPT_BOOTSTRAP` 常量 + spawn 参数改为 `["-u", "-c", BOOTSTRAP, "web_server.py", "--host", …]`（`sys.argv` 重排 + 脚本目录插入 `sys.path[0]` + `runpy.run_path(..., run_name='__main__')`）；对系统兜底解释器语义等价。验证：批阅零安装 e2e `/health` 200。
2. **web_server.py `engine_cmd` 同样引导（Task 3b）**：引擎子进程 `polymas_grade_engine.py` 有同目录导入（`from grading_report import ensure_grading_report`），embeddable 运行时下必现 `ModuleNotFoundError`（已实测复现）。修复：`_ENGINE_BOOTSTRAP` + `[sys.executable, "-c", _ENGINE_BOOTSTRAP, str(ENGINE), *args]`；新增契约守卫（红→绿）；功能探针 `--help` exit 0；`pytest 95 passed / 2 skipped`。**真实判分链路仍需人工验收**（无平台凭证，不在自动化内）。
3. **downloadZip 多源回退**：官方 python.org 大文件 GET 曾被网络中断两次（小请求可达），增加华为云 / npmmirror 镜像回退 + 每源 2 次重试 + 90s 超时 + 复用体积校验 + `.part` 原子写；华为云镜像经 undici 探针验证（11,249,023 字节）。脚本与本文档代码块保持字节一致（EQUAL 6516）。
4. **package.json runtime extraResources 加 filter**：`["**/*", "!downloads/**"]`，避免下载缓存（11.2MB）随包（pack 级实证在 Task 5）。

## 自查记录（写计划时已执行）

- **设计覆盖**：§4 Step 2 五个子项——构建脚本（Task 2）、启动接线与 PYTHONHOME 清理（Task 3）、引擎 sys.executable 继承（无需改，Task 3 验证覆盖）、OCR 复用（Task 3/6）、打包与体积（Task 2/5）——全部有任务落点；§7 阶段一验收的「零安装 e2e（批阅）」「打包抽查」「check + test 全绿」落在 Task 1/2/5/7。
- **占位符扫描**：无 TBD/TODO；所有代码块与替换文本为完整字面量；Task 5 Step 3 为带确切修正方向的应急分支。
- **类型/命名一致性**：`resolveBuiltinPythonRuntime`/`builtinPythonRuntimeCandidates` 在断言（Task 1）、实现（Task 3）、文档（Task 6）三处同名；`PERSONAL_WORKBENCH_INJECTOR_PYTHON`（main.js 注入、fileParser 读取、契约断言、清单条目）一致；`runtime/python/python.exe` 路径在 helper/脚本/e2e/抽查命令四处一致；e2e 文件名 `tests/homework-variance-zero-install.e2e.js` 在 Task 1/5/6/7 与 package.json 一致。
- **红→绿顺序**：Task 1 契约红 + e2e 守卫红；Task 2 构建后见证**行为性红**（剥离 PATH → 旧候选 ENOENT → 旧报错文案）；Task 3 接线后全部转绿——避免「红只因缺产物」的弱证据。
- **已知限制（记录在案）**：候选回退仅 spawn ENOENT 生效（与 Step 1 相同语义，设计 §4 已记录）；winocr/winsdk 体积由 build 实测（若超预算可 `-- --no-ocr`，OCR 回退现状行为）；OCR 走 `winocr`+`winrt-*`（不需要 winsdk），构建自检覆盖两段 import。
