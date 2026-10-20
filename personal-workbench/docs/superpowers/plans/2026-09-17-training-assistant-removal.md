# 删除能力训练助手 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从个人工作台彻底删除「能力训练助手」视图（导航、DOM、渲染层逻辑、`training:*` IPC、8 个专属模块、13 个测试、2 份文档），同时保留外部扩展 Pro 自动驾驶桥、卡片舱与磁盘历史数据。

**Architecture:** 用一次性的「标记锚点裁剪脚本」做块级删除（锚点文本匹配，不依赖行号），配合 Edit 做 4 处结构性改写；解耦共享点先行，随后删渲染层 → 主进程/preload → 模块与测试；每阶段结束跑一次回归。

**Tech Stack:** Electron 36 / CommonJS 平面模块；`node --test`（`npm test`）；`playwright-core` 驱动的隔离 Electron E2E（`tests/*.e2e.js`）；Git Bash（工作目录 `personal-workbench/`）。

**提交约定：** 本计划不包含 `git commit` 步骤。按用户既有约束，改动默认不提交、不推送；提交由用户在验收后决定。

**基线：** 最近一次全量 `npm test` 为 498 个测试 / 497 通过 / 0 失败 / 1 跳过（1 项符号链接用例因本机 EPERM 跳过）。

---

## 文件结构

| 文件 | 动作 |
| --- | --- |
| `diagnostics-source.js` | 改：删训练模块 allowlist、`training` 类别、`training-assistant` DOM 映射、`training-` 前缀分支 |
| `tests/diagnostics-source.test.js` | 改：第 29 行断言换成保留模块 |
| `index.html` | 改：删导航项、视图 + 会话历史 dialog、训练偏好、5 个脚本引用、地址栏 trainTaskId 按钮 |
| `style.css` | 改：删 236-366（`.training-*` 与专属媒体查询） |
| `renderer.js` | 改：删训练常量/状态/元素映射/函数块/事件绑定/入口辅助/偏好读写/地址栏按钮监听；改写 `isBuiltinView` 与 `updateActiveTabInfo` |
| `preload.js` | 改：删 21 个 `training:*` 方法（31-120） |
| `main.js` | 改：删 8 个 requires、训练导入、`TRAINING_WRITE_ENDPOINTS`/`requestTrainingApi`、Prompt 历史存储、偏好字段、`training:*` IPC 块、`registerIpc` 内控制器；改写 prefs 返回行 |
| `training-platform.js` | 改：只留 `TRAINING_PLATFORM_HOST` 与 `parseTrainingUrl` 面 |
| `tests/training-platform.test.js` | 改：只留 `parseTrainingUrl` 用例 + 新增删除守卫 |
| `tests/smoke.e2e.js` | 改：训练断言改为「已移除」+ 新增 localStorage 回落断言 |
| 8 个模块 / 13 个测试 / 2 份文档 | 删 |
| `package.json` / `README.md` / `regression-checklist.md` / `docs/PROJECT_HANDBOOK.md` | 改 |
| `temp/cut-ranges.js` | 新建（临时工具，最后删除） |

---

## Task 1: 建立基线

**Files:**
- 无改动

- [ ] **Step 1: 确认工作区状态**

Run: `git status --porcelain | head -40`
Expected: 只有本次会话已知的改动与未跟踪文件；若出现没有预期的改动，先停下来问用户。

- [ ] **Step 2: 跑基线测试**

Run: `npm test`
Expected: `# pass 497` / `# fail 0` / `# skipped 1`。若基线不是全绿，先报告再决定是否继续（不能把既有失败算到本次删除头上）。

---

## Task 2: 解耦 diagnostics-source 与它的测试（阶段①）

**Files:**
- Modify: `diagnostics-source.js`
- Modify: `tests/diagnostics-source.test.js:29`

- [ ] **Step 1: 删除 5 条训练模块 allowlist**

`diagnostics-source.js` 里删除这 5 行：

```js
  { name: "training-agent-helpers.js", role: "helper" },
  { name: "training-card-helpers.js", role: "helper" },
  { name: "training-injection-helpers.js", role: "helper" },
  { name: "training-llm-helpers.js", role: "helper" },
  { name: "training-pro-helpers.js", role: "helper" },
  { name: "training-step-helpers.js", role: "helper" },
```

（共 6 行，`training-pro-helpers.js` 也删；保留 `cards-generation.js`、`llm-*.js`、`safe-paths.js`、`task-import-helpers.js`、`webview-navigation-helpers.js`。）

- [ ] **Step 2: 删除 training 类别映射行**

删除 `CATEGORY_FILE_MAP` 中的：

```js
  training: ["renderer.js", "main.js", "training-step-helpers.js", "training-agent-helpers.js"],
```

- [ ] **Step 3: 删除 training-assistant DOM 映射行**

删除 `DOM_ID_FILE_MAP` 中的：

```js
  "training-assistant": ["renderer.js", "index.html", "style.css"],
```

- [ ] **Step 4: 删除 DOM 前缀分支**

删除：

```js
    if (normalized.startsWith("training-")) add(DOM_ID_FILE_MAP["training-assistant"]);
```

（保留上一行的 `task-` 分支。）

- [ ] **Step 5: 更新 diagnostics-source 测试断言**

`tests/diagnostics-source.test.js` 第 29 行：

```js
  assert.ok(names.includes("training-step-helpers.js"));
```

替换为：

```js
  assert.ok(names.includes("training-pro-autopilot-bridge.js"));
```

同时把 `diagnostics-source.js` 的 allowlist 补上这一条（扩展桥保留，允许诊断读取）：

```js
  { name: "training-pro-autopilot-bridge.js", role: "helper" },
```

位置放在 `task-import-helpers.js` 之后。

- [ ] **Step 6: 运行定向测试**

Run: `node --test tests/diagnostics-source.test.js`
Expected: 6 个测试全部通过，0 失败。

- [ ] **Step 7: 跑全量单测**

Run: `npm test`
Expected: `# pass 497` / `# fail 0` / `# skipped 1`（数值不变；此时功能仍然存在）。

---

## Task 3: 一次性裁剪脚本（阶段②工具）

**Files:**
- Create: `temp/cut-ranges.js`

- [ ] **Step 1: 写裁剪脚本**

```js
"use strict";
// 一次性块级删除工具：按标记文本匹配删除连续区间，不用行号。
// 用法: node temp/cut-ranges.js <html|css|renderer|preload|main>
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

// ranges：按文件内从上到下的顺序排列。start 从上一个区间结束位置之后开始搜索。
// end 省略时只删 start 那一行；tail 表示区间末尾再多删 N 行；trimBlanks 表示再吃掉后面的空行。
const TABLES = {
  html: {
    "index.html": [
      { start: 'id="nav-training-assistant"', end: "能力训练助手", tail: 1 },
      { start: 'id="get-task-id-button"', tail: 2 },
      { start: 'id="training-assistant-view"', end: "</dialog>", trimBlanks: true },
      { start: "能力训练自动回答", end: 'id="pref-training-card-rounds"', tail: 1 },
      { start: "training-step-helpers.js", end: "training-injection-helpers.js" }
    ]
  },
  css: {
    "style.css": [
      {
        start: ".workspace.training-assistant-active .address-bar,",
        end: ".training-session-history-detail-panel { min-height: 300px; }",
        tail: 1
      }
    ]
  },
  renderer: {
    "renderer.js": [
      { start: "const TRAINING_PLATFORM_NAV_HOST", end: "const TRAINING_PLATFORM_HOME_URL" },
      { start: "const TRAINING_ASSISTANT_ID" },
      { start: "const trainingSessionStorageKey", end: "const trainingSessionHistoryStorageKey" },
      { start: "let trainingContext = null;", end: "let trainingRequestSequence = 0;" },
      { start: "let trainingSession = null;", end: "let trainingProWebContentsId = 0;" },
      { start: 'navTrainingAssistant: document.querySelector("#nav-training-assistant"),' },
      {
        start: 'trainingAssistantView: document.querySelector("#training-assistant-view"),',
        end: 'trainingSessionHistoryStatus: document.querySelector("#training-session-history-status"),'
      },
      {
        start: 'prefTrainingUserRole: document.querySelector("#pref-training-user-role"),',
        end: 'prefTrainingCardRounds: document.querySelector("#pref-training-card-rounds"),'
      },
      {
        start: "function setTrainingStatus",
        end: "elements.trainingStepRefresh.disabled",
        tail: 1,
        trimBlanks: true
      },
      { start: "const isTrainingAssistant = id === TRAINING_ASSISTANT_ID;" },
      { start: 'elements.workspace.classList.toggle("training-assistant-active", isTrainingAssistant);' },
      { start: 'elements.navTrainingAssistant?.classList.toggle("active", isTrainingAssistant);' },
      {
        start: "if (isTrainingAssistant) {",
        end: "setTimeout(() => void refreshTrainingContext(), 0);",
        tail: 1
      },
      {
        start: "if (activeTabId === TRAINING_ASSISTANT_ID) {",
        end: 'elements.addressBar.style.display = "none";',
        tail: 2
      },
      {
        start: "function setupTrainingAssistantEvents() {",
        end: "await applyTrainingPromptModification(modification);",
        tail: 4,
        trimBlanks: true
      },
      {
        start: "function isTrainingPlatformNavigationUrl(value) {",
        end: 'showToast("已打开教师平台标签；进入带 trainTaskId 的能力训练任务页后，再回到助手刷新上下文。", "success");',
        tail: 1,
        trimBlanks: true
      },
      {
        start: "const trainingConfig = getTrainingLlmHelpers().normalizeTrainingAssistantConfig?.(prefs?.trainingAssistant) || {};",
        end: "if (elements.prefTrainingCardRounds) elements.prefTrainingCardRounds.value = trainingCardConfig.interactiveRounds ?? 0;"
      },
      {
        start: "const fallbackTrainingConfig = getTrainingLlmHelpers().defaultTrainingAssistantConfig?.() || {};",
        end: "if (elements.prefTrainingCardRounds) elements.prefTrainingCardRounds.value = 0;"
      },
      {
        start: "let studentProfiles = [];",
        end: "interactiveRounds: Number(elements.prefTrainingCardRounds?.value)",
        tail: 1
      },
      { start: "    trainingAssistant,", end: "    trainingCardConfig" },
      { start: "fillSelect(elements.trainingPromptModel, config?.defaultModel);" },
      {
        start: "async function loadTrainingPromptModelOptions() {",
        end: 'elements.trainingPromptModelStatus.textContent = "读取 Prompt 模型列表失败";',
        tail: 2,
        trimBlanks: true
      },
      { start: "setupTrainingAssistantEvents();", end: "void loadTrainingPromptModelOptions();" },
      {
        start: 'document.querySelector("#get-task-id-button").addEventListener("click", () => {',
        end: 'showToast("无法解析当前网址，请确认网址格式是否正确", "error");',
        tail: 2,
        trimBlanks: true
      }
    ]
  },
  preload: {
    "preload.js": [
      {
        start: 'getTrainingContext: () => ipcRenderer.invoke("training:get-context"),',
        end: "confirmed: payload.confirmed === true",
        tail: 1
      }
    ]
  },
  main: {
    "main.js": [
      {
        start: 'const trainingLlmHelpers = require("./training-llm-helpers.js");',
        end: '} = require("./training-pro-helpers.js");'
      },
      {
        start: "const TRAINING_WRITE_ENDPOINTS = new Set([",
        end: 'return { ok: false, error: message, cancelled: error?.name === "AbortError" };',
        tail: 2,
        trimBlanks: true
      },
      {
        start: "const trainingAssistant = trainingLlmHelpers.normalizeTrainingAssistantConfig(prefs.trainingAssistant);",
        end: "const trainingCardConfig = trainingInjectionHelpers.normalizeCardConfig(prefs.trainingCardConfig);"
      },
      {
        start: "function trainingPromptHistoryPath() {",
        end: "return normalized;",
        tail: 1,
        trimBlanks: true
      },
      {
        start: "const trainingRequestControllers = new Map();",
        end: "const trainingRequestKey = (senderId, requestId) => `${senderId}:${String(requestId || \"\").slice(0, 64)}`;",
        tail: 1,
        trimBlanks: true
      },
      {
        start: 'ipcMain.handle("training:get-context", async () => {',
        end: 'return { ok: failed.length === 0, total: ids.length, okCount: completed.length, completed, failed, error: failed.length ? "部分背景图生成或写回失败" : "" };',
        tail: 1,
        trimBlanks: true
      }
    ]
  }
};

const key = process.argv[2];
const table = TABLES[key];
if (!table) {
  console.error(`用法: node temp/cut-ranges.js <${Object.keys(TABLES).join("|")}>`);
  process.exit(2);
}

let aborted = false;
for (const [file, ranges] of Object.entries(table)) {
  const abs = path.resolve(ROOT, file);
  const original = fs.readFileSync(abs, "utf8");
  const lines = original.split("\n");
  const removed = [];
  let cursor = 0;

  for (const range of ranges) {
    let startIdx = -1;
    for (let i = cursor; i < lines.length; i += 1) {
      if (lines[i].includes(range.start)) { startIdx = i; break; }
    }
    if (startIdx === -1) {
      console.error(`ABORT ${file}: 找不到起始锚点 ${JSON.stringify(range.start)}（游标 ${cursor + 1}）`);
      aborted = true;
      break;
    }
    let endIdx = startIdx;
    if (range.end && range.end !== range.start) {
      let found = -1;
      for (let i = startIdx; i < lines.length; i += 1) {
        if (lines[i].includes(range.end)) { found = i; break; }
      }
      if (found === -1) {
        console.error(`ABORT ${file}: 找不到结束锚点 ${JSON.stringify(range.end)}`);
        aborted = true;
        break;
      }
      endIdx = found;
    }
    endIdx += Number(range.tail) || 0;
    if (range.trimBlanks) {
      while (endIdx + 1 < lines.length && lines[endIdx + 1].trim() === "") endIdx += 1;
    }
    removed.push(`${startIdx + 1}-${endIdx + 1}`);
    lines.splice(startIdx, endIdx - startIdx + 1);
    cursor = startIdx;
  }

  if (aborted) break;
  fs.writeFileSync(abs, lines.join("\n"));
  console.log(`OK ${file}: 删除 ${removed.length} 段 → ${removed.join(", ")}`);
}
if (aborted) {
  console.error("未写入任何文件。请先修锚点。");
  process.exit(1);
}
```

- [ ] **Step 2: 确认 temp 不被跟踪**

Run: `git check-ignore -v temp/cut-ranges.js || echo "NOT IGNORED"`
Expected: 输出 `NOT IGNORED` 或一条 `.gitignore` 规则。无论哪种都不提交该文件，最后删除。

---

## Task 4: 删渲染层 —— index.html（阶段②）

**Files:**
- Modify: `index.html`

- [ ] **Step 1: 记录删除前锚点上下文**

Run: `grep -n -i "training" index.html | wc -l && grep -n "get-task-id-button\|nav-training-assistant\|training-assistant-view\|pref-training-card-rounds\|training-injection-helpers.js" index.html`
Expected: 命中数约 60+，且列出的锚点各出现一次（`能力训练助手` 会出现两次：导航项与视图标题）。

- [ ] **Step 2: 执行裁剪**

Run: `node temp/cut-ranges.js html`
Expected: `OK index.html: 删除 5 段 → 34-37, 107-109, 268-482, 1195-1244, 1484-1488`（行号可能与这里的锚点计算结果差 ±1，以输出为准）。

- [ ] **Step 3: 验证**

Run: `grep -n -i "training" index.html; grep -c "get-task-id-button" index.html`
Expected: 两条命令都无输出（0 命中）。
Run: `grep -n "nav-weekly-report\|id=\"weekly-report-view\"\|id=\"pref-platform-map\"\|id=\"go-button\"" index.html`
Expected: 4 个相邻元素都还在，说明删除边界没有吃掉邻居。

---

## Task 5: 删渲染层 —— style.css（阶段②）

**Files:**
- Modify: `style.css`

- [ ] **Step 1: 执行裁剪**

Run: `node temp/cut-ranges.js css`
Expected: `OK style.css: 删除 1 段 → 236-366`。

- [ ] **Step 2: 验证**

Run: `grep -n -i "training" style.css`
Expected: 无输出。
Run: `grep -n "task-center-view\|weekly-report-active\|weekly-report-view" style.css | head`
Expected: `.workspace.weekly-report-active .address-bar,` 紧跟在被删区块原来的位置之后，任务中心规则未被破坏。

---

## Task 6: 删渲染层 —— renderer.js（阶段②）

**Files:**
- Modify: `renderer.js:4966`（改写）、`renderer.js:5217-5232`（改写）
- Modify: `renderer.js`（其余 22 处块删除）

- [ ] **Step 1: 改写 `isBuiltinView`（必须在裁剪前做）**

把：

```js
    const isBuiltinView = isTaskCenter || isTrainingAssistant || isWeeklyReport || isTokenbox || isHomeworkVariance || isHomeworkInjector || isDiagnostics;
```

替换为：

```js
    const isBuiltinView = isTaskCenter || isWeeklyReport || isTokenbox || isHomeworkVariance || isHomeworkInjector || isDiagnostics;
```

- [ ] **Step 2: 改写 `updateActiveTabInfo` 的内置视图分支**

把：

```js
function updateActiveTabInfo() {
  if (isBuiltinViewId(activeTabId)) {
    if (activeTabId === TRAINING_ASSISTANT_ID && lastWebTabInfo.url) {
      window.workbench.updateActiveTabInfo(lastWebTabInfo);
    } else {
      window.workbench.updateActiveTabInfo({
        url: "",
        title: activeTabId === WEEKLY_REPORT_ID
          ? "周报中心"
          : activeTabId === TRAINING_ASSISTANT_ID
            ? "能力训练助手"
            : activeTabId === TOKENBOX_ID
              ? "Token 统计"
              : activeTabId === HOMEWORK_VARIANCE_ID
                ? "作业批阅方差"
                : activeTabId === HOMEWORK_INJECTOR_ID
                  ? "作业注入"
                : activeTabId === DIAGNOSTICS_ID ? "日志大厅" : "任务中心"
      });
    }
    return;
  }
```

替换为：

```js
function updateActiveTabInfo() {
  if (isBuiltinViewId(activeTabId)) {
    window.workbench.updateActiveTabInfo({
      url: "",
      title: activeTabId === WEEKLY_REPORT_ID
        ? "周报中心"
        : activeTabId === TOKENBOX_ID
          ? "Token 统计"
          : activeTabId === HOMEWORK_VARIANCE_ID
            ? "作业批阅方差"
            : activeTabId === HOMEWORK_INJECTOR_ID
              ? "作业注入"
            : activeTabId === DIAGNOSTICS_ID ? "日志大厅" : "任务中心"
    });
    return;
  }
```

- [ ] **Step 3: 确认关键锚点唯一**

Run: `grep -c "function setTrainingStatus\|function setupTrainingAssistantEvents() {\|let studentProfiles = \[\];\|function isTrainingPlatformNavigationUrl" renderer.js`
Expected: `4`（每个锚点各 1 次）。

- [ ] **Step 4: 执行裁剪**

Run: `node temp/cut-ranges.js renderer`
Expected: `OK renderer.js: 删除 22 段 → ...`，且没有任何 `ABORT`。

- [ ] **Step 5: 验证语法与残留**

Run: `node --check renderer.js && grep -n -i "training" renderer.js`
Expected: 语法通过；grep 只剩一行：`webview.preload = new URL("./training-pro-autopilot-bridge.js", window.location.href).href;`（扩展桥保留）。

- [ ] **Step 6: 验证没有悬空引用**

Run: `grep -n "trainingContext\|trainingSteps\|trainingCards\|trainingSession\|refreshTrainingContext\|setTrainingStatus\|renderTrainingContext\|trainingProPoll\|trainingAnswerRequestId" renderer.js`
Expected: 无输出。任何残留都说明裁剪区间的边界没对齐，必须回到 Step 4 之前修正锚点重做（`git checkout -- renderer.js` 后重来）。

- [ ] **Step 7: 检查内置视图 ID 与状态块**

Run: `sed -n '/^const TASK_CENTER_ID/,/^const DIAGNOSTICS_ID/p' renderer.js; sed -n '/^let activeWeeklyReport/,/^let activeTokenboxSnapshot/p' renderer.js`
Expected: 内置视图 ID 不含 `TRAINING_ASSISTANT_ID`；状态块只剩 `lastWebTabInfo` 一行夹在周报与 Token 状态之间。

---

## Task 7: 阶段②检查点

- [ ] **Step 1: 语法检查**

Run: `npm run check`
Expected: 通过（此时 `check` 仍包含待删的 8 个模块，属正常）。

- [ ] **Step 2: 卡片舱 E2E**

Run: `node tests/cards-bay.e2e.js`
Expected: 全部通过（`cards-bay e2e passed`）。

- [ ] **Step 3: 确认训练 DOM 与导航消失、其他视图仍在**

Run: `node -e "const fs=require('fs');const h=fs.readFileSync('index.html','utf8');const r=fs.readFileSync('renderer.js','utf8');console.log(/nav-training-assistant|training-assistant-view|training-context-status/.test(h)||/TRAINING_ASSISTANT_ID/.test(r)?'FAIL':'OK')"`
Expected: `OK`。

---

## Task 8: 删 preload.js 的 21 个训练方法（阶段③）

**Files:**
- Modify: `preload.js:31-120`

- [ ] **Step 1: 执行裁剪**

Run: `node temp/cut-ranges.js preload`
Expected: `OK preload.js: 删除 1 段 → 31-120`。

- [ ] **Step 2: 验证**

Run: `node --check preload.js && grep -n -i "training" preload.js`
Expected: 语法通过；无输出（`preload-training-pro.js` 是独立文件，不在 `preload.js` 里）。
Run: `grep -n "readTaskTextFile\|testInjectField\|readFindReplaceRoleClipboard" preload.js`
Expected: 三个保留方法都还在。

---

## Task 9: 删 main.js 的训练代码（阶段③）

**Files:**
- Modify: `main.js:51-56`（改写导入）、`main.js:2906`（改写返回行）
- Modify: `main.js`（其余 6 处块删除）

- [ ] **Step 1: 改写 training-platform 导入（裁剪前）**

把：

```js
const {
  MAX_TRAINING_RESPONSE_BYTES,
  parseTrainingUrl,
  trainingContextForRenderer,
  validateTrainingRequest
} = require("./training-platform.js");
```

替换为：

```js
const { parseTrainingUrl } = require("./training-platform.js");
```

- [ ] **Step 2: 改写 prefs 返回行（裁剪前）**

把：

```js
  return { cropSide: side, cropPixels: pixels, todoFilePath, platformFieldMap, theme, weeklyReportDefaults, trainingAssistant, trainingCardConfig, llmDefaultModel };
```

替换为：

```js
  return { cropSide: side, cropPixels: pixels, todoFilePath, platformFieldMap, theme, weeklyReportDefaults, llmDefaultModel };
```

- [ ] **Step 3: 确认锚点唯一**

Run: `grep -c "const TRAINING_WRITE_ENDPOINTS\|function trainingPromptHistoryPath\|const trainingRequestControllers\|handle(\"training:get-context\"" main.js`
Expected: `4`。

- [ ] **Step 4: 执行裁剪**

Run: `node temp/cut-ranges.js main`
Expected: `OK main.js: 删除 6 段 → ...`，无 `ABORT`。

- [ ] **Step 5: 验证语法与残留**

Run: `node --check main.js && grep -n -i "training" main.js | awk -F: '{print $1}' | tr '\n' ' '`
Expected: 语法通过；剩余命中应只在扩展桥相关区域：
`normalizeProAutopilotCommand`/`buildProAutopilotCommandScript` 的 require（约 27-30 行）、`trainingE2eMockOrigin`/`trainingE2eMockAuth`/`getExtensionAuth`（约 2150-2195 行）、`handleExtensionProCommand` 里的 `parseTrainingUrl`（4380 附近）、`training-script-history` 的读写函数与 `cards:*` handler（约 2940、5200、5270 附近）。
若出现 `training:pro-`、`training:generate-`、`training:save-card-prompt`、`requestTrainingApi`、`trainingPromptHistory`、`trainingLlmHelpers` 等字样，说明裁剪没删干净，必须修正。

- [ ] **Step 6: 验证扩展桥完整**

Run: `grep -c "workbench:extension-pro-command\|workbench:extension-pro-v2-command\|workbench:extension-api-request" main.js`
Expected: `3`。

Run: `grep -n "loadTrainingScriptHistory\|saveTrainingScriptHistory" main.js | wc -l`
Expected: `6`（1 处定义 + 1 处定义 + `cards:generate-from-script` 的 2 处 + `cards:get-history`/`delete`/`clear` 的各 1 处；只要不是 0 就说明卡片舱历史还在）。

---

## Task 10: 阶段③检查点（含 smoke 测试改写）

**Files:**
- Modify: `tests/smoke.e2e.js:57-86`

- [ ] **Step 1: 把训练导航断言改成移除断言**

把：

```js
    const trainingNavVisible = await page.locator("#nav-training-assistant").isVisible().catch(() => false);
    record("#nav-training-assistant 可见", trainingNavVisible);
```

替换为：

```js
    const trainingNavCount = await page.locator("#nav-training-assistant").count().catch(() => 0);
    record("能力训练助手导航已移除", trainingNavCount === 0);
```

- [ ] **Step 2: 把训练 API + 视图断言改成移除断言**

把：

```js
    const trainingApiReady = await page.evaluate(() => (
      typeof window.workbench?.getTrainingContext === "function"
      && typeof window.workbench?.trainingApiRequest === "function"
      && typeof window.workbench?.cancelTrainingRequest === "function"
    )).catch(() => false);
    record("能力训练原生 preload API 已暴露", trainingApiReady);

    await page.locator("#nav-training-assistant").click();
    await page.waitForTimeout(300);
    const trainingViewVisible = await page.locator("#training-assistant-view").isVisible().catch(() => false);
    record("能力训练助手视图可切换", trainingViewVisible);
    const trainingStatus = (await page.locator("#training-context-status").textContent().catch(() => "")) || "";
    record("无训练网页时显示上下文提示", trainingStatus.trim().length > 0);
    await page.locator("#nav-task-center").click();
```

替换为：

```js
    const trainingApiGone = await page.evaluate(() => (
      typeof window.workbench?.getTrainingContext === "undefined"
      && typeof window.workbench?.trainingApiRequest === "undefined"
      && typeof window.workbench?.cancelTrainingRequest === "undefined"
    )).catch(() => false);
    record("能力训练 preload API 已移除", trainingApiGone);
    const trainingViewCount = await page.locator("#training-assistant-view").count().catch(() => 0);
    record("能力训练助手视图 DOM 已移除", trainingViewCount === 0);
```

- [ ] **Step 3: 追加 localStorage 回落断言**

在同一测试的「零未捕获异常」断言之前插入：

```js
    await page.evaluate(() => localStorage.setItem("personal_workbench_active", "__training_assistant__"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(600);
    const fallbackToTaskCenter = await page.evaluate(() => (
      localStorage.getItem("personal_workbench_active") !== "__training_assistant__"
    )).catch(() => false);
    record("旧训练视图 localStorage 自动回落到内置视图", fallbackToTaskCenter);
```

- [ ] **Step 4: 运行冒烟 E2E**

Run: `node tests/smoke.e2e.js`
Expected: 全部断言通过，包含新增的 3 条训练移除/回落断言，且 `零 console.error`、`零 pageerror` 仍然通过。

- [ ] **Step 5: 跑全量单测**

Run: `npm test`
Expected: `# fail 0`；此时 `tests/training-pro-helpers.test.js`、`tests/training-card-helpers.test.js`、`tests/training-agent-helpers.test.js`、`tests/training-llm-helpers.test.js`、`tests/training-injection-helpers.test.js`、`tests/training-step-helpers.test.js`、`tests/training-session-docx.test.js`、`tests/training-prompt-export.test.js`、`tests/training-assistant-contract.test.js`、`tests/training-platform.test.js` 会因为模块已删/接口已删而失败——这是预期的，Task 11/12 会处理。若**其他**测试失败，必须停下来定位。

---

## Task 11: 裁剪 training-platform.js（阶段④）

**Files:**
- Modify: `training-platform.js`

- [ ] **Step 1: 把文件收敛到 URL 解析面**

用下面的完整内容覆盖 `training-platform.js`：

```js
const TRAINING_PLATFORM_HOST = "hike-teaching-center.polymas.com";
const MAX_TRAINING_IDENTIFIER_LENGTH = 256;

function normalizeIdentifier(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > MAX_TRAINING_IDENTIFIER_LENGTH) return "";
  if (/[\u0000-\u001f\u007f]/.test(text)) return "";
  return text;
}

function extractCourseId(url) {
  const fromQuery = normalizeIdentifier(url.searchParams.get("courseId") || url.searchParams.get("course_id"));
  if (fromQuery) return fromQuery;
  const pathMatch = url.pathname.match(/\/course\/([^/]+)/i) || url.pathname.match(/\/courseId[=\/]([^/&]+)/i);
  return normalizeIdentifier(pathMatch?.[1] || "");
}

function trainingE2eSourceOrigin() {
  if (process.env.PERSONAL_WORKBENCH_E2E !== "1") return "";
  try {
    const parsed = new URL(String(process.env.PERSONAL_WORKBENCH_TRAINING_API_MOCK_URL || ""));
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

function parseTrainingUrl(rawUrl) {
  const raw = String(rawUrl || "");
  if (!raw) {
    return { ok: true, isPlatform: false, isTraining: false, isPro: false, trainTaskId: "", courseId: "", url: "" };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: "当前标签页 URL 无效" };
  }

  const isRealPlatform = parsed.protocol === "https:" && parsed.hostname.toLowerCase() === TRAINING_PLATFORM_HOST;
  const isE2eSource = trainingE2eSourceOrigin() && parsed.origin === trainingE2eSourceOrigin();
  const isPlatform = isRealPlatform || Boolean(isE2eSource);
  const trainTaskId = normalizeIdentifier(parsed.searchParams.get("trainTaskId"));
  const courseId = extractCourseId(parsed);
  const isTraining = isPlatform && Boolean(trainTaskId);
  const isPro = isTraining && /ability-training-pro/i.test(parsed.pathname);

  return { ok: true, isPlatform, isTraining, isPro, trainTaskId, courseId, url: parsed.toString() };
}

module.exports = {
  TRAINING_PLATFORM_HOST,
  parseTrainingUrl
};
```

> 注意：`isPro` 的正则保留 `ability-training-pro`，这是平台路径字面量，不是助手界面。

- [ ] **Step 2: 语法检查**

Run: `node --check training-platform.js`
Expected: 通过。

---

## Task 12: 重写 training-platform 测试（阶段④）

**Files:**
- Modify: `tests/training-platform.test.js`（整文件覆盖）

- [ ] **Step 1: 覆盖为「保留 parseTrainingUrl + 删除守卫」**

用下面的完整内容覆盖 `tests/training-platform.test.js`：

```js
const test = require("node:test");
const assert = require("node:assert/strict");
const platform = require("../training-platform.js");
const { parseTrainingUrl } = platform;

const TRAINING_URL = "https://hike-teaching-center.polymas.com/ability-training-pro/course/course-7?trainTaskId=task-42&courseId=course-7";

test("parseTrainingUrl recognizes the exact training host and IDs", () => {
  const result = parseTrainingUrl(TRAINING_URL);
  assert.equal(result.ok, true);
  assert.equal(result.isPlatform, true);
  assert.equal(result.isTraining, true);
  assert.equal(result.isPro, true);
  assert.equal(result.trainTaskId, "task-42");
  assert.equal(result.courseId, "course-7");
});

test("parseTrainingUrl supports course path fallback and rejects insecure or lookalike hosts", () => {
  const pathCourse = parseTrainingUrl("https://hike-teaching-center.polymas.com/course/from-path?trainTaskId=task-1");
  assert.equal(pathCourse.courseId, "from-path");
  assert.equal(pathCourse.isTraining, true);

  const insecure = parseTrainingUrl("http://hike-teaching-center.polymas.com/ability?trainTaskId=task-1");
  assert.equal(insecure.isPlatform, false);
  assert.equal(insecure.isTraining, false);

  const lookalike = parseTrainingUrl("https://hike-teaching-center.polymas.com.attacker.example/ability?trainTaskId=task-1");
  assert.equal(lookalike.isPlatform, false);
  assert.equal(lookalike.isTraining, false);
});

test("URL parsing never echoes unknown query material into the context", () => {
  const result = parseTrainingUrl(`${TRAINING_URL}&accessToken=secret-token`);
  assert.equal(result.ok, true);
  assert.equal(result.trainTaskId, "task-42");
  assert.equal("authorization" in result, false);
  assert.equal("cookieHeader" in result, false);
  assert.doesNotMatch(JSON.stringify(result), /secret-token/);
});

test("assistant request surface is gone", () => {
  for (const name of [
    "TRAINING_API_BASE_URL",
    "TRAINING_AUTH_COOKIE_URL",
    "TRAINING_AUTH_COOKIE_NAME",
    "MAX_TRAINING_REQUEST_BODY_BYTES",
    "MAX_TRAINING_RESPONSE_BYTES",
    "TRAINING_ENDPOINTS",
    "normalizeTrainingMethod",
    "normalizeTrainingBody",
    "validateTrainingRequest",
    "trainingContextForRenderer"
  ]) {
    assert.equal(platform[name], undefined, `${name} 应该随能力训练助手一起删除`);
  }
  assert.equal(typeof platform.parseTrainingUrl, "function");
  assert.equal(platform.TRAINING_PLATFORM_HOST, "hike-teaching-center.polymas.com");
});
```

- [ ] **Step 2: 运行**

Run: `node --test tests/training-platform.test.js`
Expected: 4 个测试全部通过。

---

## Task 13: 删模块、测试与文档（阶段④）

**Files:**
- Delete: 8 个模块、13 个测试、2 份文档

- [ ] **Step 1: 删模块**

Run:
```bash
rm training-step-helpers.js training-agent-helpers.js training-llm-helpers.js training-pro-helpers.js training-card-helpers.js training-injection-helpers.js training-prompt-export-helpers.js training-session-docx.js
```

- [ ] **Step 2: 删测试**

Run:
```bash
rm tests/training-step-helpers.test.js tests/training-agent-helpers.test.js tests/training-llm-helpers.test.js tests/training-pro-helpers.test.js tests/training-card-helpers.test.js tests/training-injection-helpers.test.js tests/training-prompt-export.test.js tests/training-session-docx.test.js tests/training-assistant-contract.test.js tests/training-assistant.e2e.js tests/training-session-history.e2e.js tests/training-platform-workflow.e2e.js tests/training-pro-bridge.e2e.js
```

- [ ] **Step 3: 删文档**

Run:
```bash
rm docs/TRAINING_REAL_PAGE_ACCEPTANCE.md docs/PLUGIN_MIGRATION_MATRIX.md
```

- [ ] **Step 4: 确认保留项还在**

Run: `ls training-pro-autopilot-bridge.js preload-training-pro.js preload-popup.js cards-generation.js tests/training-pro-autopilot-bridge.test.js docs/PROJECT_HANDBOOK.md`
Expected: 7 个文件全部存在。
Run: `grep -rn "training-pro-helpers\|training-step-helpers\|training-agent-helpers\|training-llm-helpers\|training-card-helpers\|training-injection-helpers\|training-prompt-export-helpers\|training-session-docx" --include=*.js --include=*.json --include=*.md . | grep -v node_modules | grep -v "^./docs/superpowers"`
Expected: 无输出（`docs/superpowers/` 下的设计与计划文档允许保留历史描述）。若仍有命中，逐条确认是保留项还是漏改。

---

## Task 14: 更新 package.json（阶段④）

**Files:**
- Modify: `package.json:8`（check）、`package.json:9`（test）、`package.json:10`（test:e2e）

- [ ] **Step 1: 精简 `check`**

从 `check` 脚本中删掉这些片段（保留 `training-platform.js`、`training-pro-autopilot-bridge.js`、`preload-training-pro.js`）：

```text
 && node --check training-step-helpers.js && node --check training-agent-helpers.js && node --check training-session-docx.js && node --check training-prompt-export-helpers.js && node --check training-llm-helpers.js && node --check training-pro-helpers.js && node --check training-card-helpers.js && node --check training-injection-helpers.js
```

- [ ] **Step 2: 精简 `test`**

从 `test` 脚本的 `node --test` 列表里删掉：

```text
tests/training-step-helpers.test.js tests/training-agent-helpers.test.js tests/training-session-docx.test.js tests/training-prompt-export.test.js tests/training-llm-helpers.test.js tests/training-pro-helpers.test.js tests/training-card-helpers.test.js tests/training-injection-helpers.test.js tests/training-assistant-contract.test.js
```

保留 `tests/training-platform.test.js` 与 `tests/training-pro-autopilot-bridge.test.js`。

- [ ] **Step 3: 精简 `test:e2e`**

从 `test:e2e` 链里删掉：

```text
 && node tests/training-assistant.e2e.js && node tests/training-session-history.e2e.js && node tests/training-platform-workflow.e2e.js && node tests/training-pro-bridge.e2e.js
```

- [ ] **Step 4: 验证**

Run: `npm run check`
Expected: 通过；输出里不再出现已删模块。
Run: `node -e "const s=require('./package.json').scripts;console.log(/training-assistant|training-session-history|training-platform-workflow|training-pro-bridge/.test(s.test+s['test:e2e'])?'FAIL':'OK')"`
Expected: `OK`。

- [ ] **Step 5: 跑全量单测**

Run: `npm test`
Expected: `# fail 0`，`# skipped 1`，通过数 = 498 − 9（删掉的 9 个单测文件里的用例数）− 4（`training-platform.test.js` 被删的用例）+ 1（新增删除守卫用例）；具体数字以实际输出为准，关键是 **0 失败**。

---

## Task 15: 更新 README.md（阶段④）

**Files:**
- Modify: `README.md:6`、`README.md:76-83`

- [ ] **Step 1: 改定位段**

把：

```markdown
> 当前状态：V3.4 稳定能力 + 周报中心首版 + Token 统计首版接入；能力训练 Chrome 插件的原生迁移代码与自动化回归已完成，真实平台页面人工验收仍需在已登录环境执行。当前实现、架构、数据边界和维护规则以 [`docs/PROJECT_HANDBOOK.md`](docs/PROJECT_HANDBOOK.md) 为准。
```

替换为：

```markdown
> 当前状态：V3.4 稳定能力 + 周报中心首版 + Token 统计接入；外部 Chrome 扩展的 Pro 自动驾驶桥继续保留，工作台内的「能力训练助手」视图与原生 IPC 已移除。当前实现、架构、数据边界和维护规则以 [`docs/PROJECT_HANDBOOK.md`](docs/PROJECT_HANDBOOK.md) 为准。
```

- [ ] **Step 2: 删除整节「能力训练插件迁移」**

把 `### 能力训练插件迁移（原生代码已完成，真机验收待执行）` 这一节（到 `- 完整功能迁移矩阵见 [docs/PLUGIN_MIGRATION_MATRIX.md](docs/PLUGIN_MIGRATION_MATRIX.md)。` 为止）整段替换为：

```markdown
### 能力训练 Pro 扩展桥（保留）
- 外部 Chrome 扩展 `ability-training-pro-autopilot` 仍由 `training-pro-autopilot-bridge.js`（单文件沙箱 preload）驱动真实 Pro 页面：bridge 在页面脚本前安装，主动创建 `wss://cloudapi.polymas.com/ai-platform/ws/trainV2`，扩展经 host permission、活动 webContents、Pro URL、taskId 与固定命令 allowlist 校验后执行 connect、send、poll、close。
- 工作台内的「能力训练助手」视图、`training:*` IPC 与 `training-platform.js` 的请求校验面已删除；平台 URL 解析（`parseTrainingUrl`）仅为扩展桥保留。
- 原插件源码与 `dist` 保留在插件目录，工作台扩展兼容入口继续作为回退路径。
```

- [ ] **Step 3: 修卡片舱一节里的历史入口描述**

把：

```markdown
- 任务舱支持从 Markdown/TXT/DOC/DOCX/PDF 剧本调用工作台主进程模型网关生成 `cards.md`：先在界面解析和校验，再由用户确认写入当前任务文件夹；已有文件会明确询问覆盖，异常输出不写盘；生成记录可在训练助手中复用。
```

替换为：

```markdown
- 任务舱支持从 Markdown/TXT/DOC/DOCX/PDF 剧本调用工作台主进程模型网关生成 `cards.md`：先在界面解析和校验，再由用户确认写入当前任务文件夹；已有文件会明确询问覆盖，异常输出不写盘；每次成功生成仍写入有界的生成历史文件。
```

- [ ] **Step 4: 验证**

Run: `grep -n -i "training\|能力训练" README.md`
Expected: 只剩 Step 2 写入的 Pro 扩展桥小节与卡片舱小节里的「能力训练」字样；不出现 `PLUGIN_MIGRATION_MATRIX`、`TRAINING_REAL_PAGE_ACCEPTANCE`、`training-assistant.e2e.js` 等已删文件。

---

## Task 16: 更新 regression-checklist.md（阶段④）

**Files:**
- Modify: `regression-checklist.md:119`、`regression-checklist.md:121-142`

- [ ] **Step 1: 修 §5.1 的历史复用描述**

把：

```markdown
- [ ] 成功生成的剧本可在能力训练助手中读取；历史列表有数量/内容上限，可单条删除或全部清空；复杂 DOC/PDF 需人工抽样核对文本。
```

替换为：

```markdown
- [ ] 成功生成的剧本写入有界的生成历史文件（`userData/training-script-history.json`），条目数量/内容有上限；复杂 DOC/PDF 需人工抽样核对文本。
```

- [ ] **Step 2: 用「已删除」小节替换 §5.2**

把 `## 5.2 能力训练插件原生迁移（代码闭环，真机验收待执行）` 整节（第 121-142 行，含全部子项）替换为：

```markdown
## 5.2 能力训练助手已删除（2026-09-17，不得回退）

- [x] 导航、视图 DOM、偏好分组、地址栏 trainTaskId 按钮、5 个 helper 脚本引用已从 `index.html` 删除；`.training-*` 样式与专属媒体查询已从 `style.css` 删除。
- [x] `renderer.js` 不再有训练常量、状态、元素映射、函数块（3207-4952）、`setupTrainingAssistantEvents`、视图分发分支与入口辅助；`TRAINING_ASSISTANT_ID` 已从内置视图判定移除。
- [x] `preload.js` 的 21 个 `training:*` 方法已删除，`readTaskTextFile`、`testInjectField` 等保留方法未受影响。
- [x] `main.js` 的 `TRAINING_WRITE_ENDPOINTS`、`requestTrainingApi`、`training:*` IPC（约 20 个 handler）、`training-prompt-history.json` 读写与训练偏好字段已删除；`userData/training-prompt-history.json` 文件本身保留在磁盘。
- [x] 8 个专属模块（`training-step-helpers` / `training-agent-helpers` / `training-llm-helpers` / `training-pro-helpers` / `training-card-helpers` / `training-injection-helpers` / `training-prompt-export-helpers` / `training-session-docx`）与 13 个专属测试、`docs/TRAINING_REAL_PAGE_ACCEPTANCE.md`、`docs/PLUGIN_MIGRATION_MATRIX.md` 已删除。
- [x] `training-platform.js` 只保留 `TRAINING_PLATFORM_HOST` 与 `parseTrainingUrl`；`tests/training-platform.test.js` 覆盖 URL 解析与「请求校验面已删除」守卫（4/4）。
- [x] `tests/smoke.e2e.js` 断言导航、视图 DOM、preload API 均已移除，并覆盖旧 localStorage `__training_assistant__` 自动回落到内置视图。
- [x] `tests/diagnostics-source.test.js` 不再断言训练模块；`tests/cards-bay.e2e.js` 与 `tests/popup-compat-regression.test.js`、`tests/training-pro-autopilot-bridge.test.js` 全绿。
- [ ] 人工验收：启动工作台确认导航无「能力训练助手」；卡片舱生成/读取正常；外部扩展的 Pro 自动驾驶桥在真实 Pro 页面仍可用（连接、发送、轮询、关闭）。
- [ ] 人工验收：确认 `userData/training-prompt-history.json`、`userData/training-script-history.json` 未被删除或改写。
```

- [ ] **Step 3: 验证**

Run: `grep -n "TRAINING_REAL_PAGE_ACCEPTANCE\|PLUGIN_MIGRATION_MATRIX\|tests/training-assistant\|tests/training-step-helpers" regression-checklist.md`
Expected: 无输出。

---

## Task 17: 更新 PROJECT_HANDBOOK.md（阶段④）

**Files:**
- Modify: `docs/PROJECT_HANDBOOK.md:87`、`172`、`191`、`257-258`、`447`、`482-486`、`507`、`512-518`、`591+`（新增变更记录行）

- [ ] **Step 1: 删能力矩阵行**

删除这一整行（能力矩阵表内）：

```markdown
| 能力训练助手原生迁移 | 原生代码切片已完成并有纯函数/契约/隔离 E2E；真实平台人工验收待执行 | `training-platform.js`、`training-step-helpers.js`、… `__training_assistant__`；覆盖普通/Pro 对话、AI 自动回答/自动运行、Prompt 模型测试与导出、会话历史、剧本/历史、平台注入和背景图 |
```

替换为：

```markdown
| 能力训练 Pro 扩展桥 | 已实现，依赖真实扩展与登录态 | `training-pro-autopilot-bridge.js`、`preload-training-pro.js`、`workbench:extension-pro-command`/`-v2`；只接受 connect/send/poll/close 与固定 taskId，不开放任意脚本 |
```

- [ ] **Step 2: 删架构图里的训练 API 节点**

把：

```markdown
  TRAIN[Polymas 能力训练 API HTTPS]
```

整行删除（该 API 只由已删除的 `requestTrainingApi` 调用；Pro 页面 WebSocket 由扩展桥在页面世界建立，不经工作台）。

- [ ] **Step 3: 删安全边界里的原生训练 API 条目**

把：

```markdown
- 原生能力训练 API 只接受 `training-platform.js` 中的固定 endpoint/method、JSON body 和当前活动训练页面；API origin 固定为 `https://cloudapi.polymas.com`，Cookie/Authorization 由主进程读取，renderer 只收到脱敏上下文与 JSON 响应。通用训练 API IPC 拒绝写端点，Prompt/注入/背景图专用 IPC 还必须收到 `confirmed: true`。
```

替换为：

```markdown
- 能力训练只剩扩展桥一条通道：`parseTrainingUrl` 只接受 HTTPS 精确平台域名并解析 task/course/Pro 标记；扩展请求必须同时满足 manifest `tabs` 权限、host permission、当前活动 webContents、Pro URL 与 taskId 一致，命令固定为 connect/send/poll/close，工作台不代理平台 Cookie/Authorization 给 renderer。
```

- [ ] **Step 4: 改 renderer 职责描述与内置视图清单**

把：

```markdown
- 管理标签、内置任务中心、能力训练助手、内置周报中心、Token 统计视图、作业批阅方差视图、作业注入视图、日志大厅、任务状态、任务舱、卡片复制状态和 UI 事件。
```

替换为：

```markdown
- 管理标签、内置任务中心、内置周报中心、Token 统计视图、作业批阅方差视图、作业注入视图、日志大厅、任务状态、任务舱、卡片复制状态和 UI 事件。
```

把：

```markdown
- `TASK_CENTER_ID`、`TRAINING_ASSISTANT_ID`、`WEEKLY_REPORT_ID`、`TOKENBOX_ID`、`HOMEWORK_VARIANCE_ID`、`HOMEWORK_INJECTOR_ID` 和 `DIAGNOSTICS_ID` 是内置视图 ID，不能当成普通网页标签创建 webview。
```

替换为：

```markdown
- `TASK_CENTER_ID`、`WEEKLY_REPORT_ID`、`TOKENBOX_ID`、`HOMEWORK_VARIANCE_ID`、`HOMEWORK_INJECTOR_ID` 和 `DIAGNOSTICS_ID` 是内置视图 ID，不能当成普通网页标签创建 webview；历史 localStorage 中的 `__training_assistant__` 会由 `readWorkspaceState()` 自动回落到任务中心。
```

- [ ] **Step 5: 删 E2E 覆盖与流程描述**

把：

```markdown
当前 E2E 覆盖：启动冒烟、日志大厅与只读 AI 诊断、训练助手、会话历史、平台编排、Pro bridge、卡片舱、P1 缺陷、…
```

里的 `训练助手、会话历史、平台编排、Pro bridge、` 删掉；并把同一区域描述训练测试的那一整段（从 "能力训练原生切片的 URL/API 边界…" 到 "…训练平台真实登录、真实网关、真实 Pro 页面和平台写入仍属于人工验收范围。"）替换为：

```markdown
扩展 Pro 自动驾驶桥的命令 allowlist、host/taskId 校验与页面脚本固定 WSS 由 `tests/training-pro-autopilot-bridge.test.js` 覆盖；平台 URL 解析只保留 `tests/training-platform.test.js`（含「请求校验面已删除」守卫）。
```

- [ ] **Step 6: 清理人工验收清单**

删除这些条目（`人工验收仍然重要的场景` 列表内）：

```markdown
- 已登录的普通能力训练页面：步骤读取、开始卡片、回答、下一步、自动回答/自动运行、Prompt 写回和重启恢复；开发者工具确认 renderer 没有 Cookie/Authorization 字段。
- 已登录的能力训练 Pro 页面：受控 bridge 连接固定 WSS，真实收发用户/机器人消息、心跳、步骤切换、结束和切换页面后的关闭；未登录、普通平台页和 lookalike 域名不误调用训练接口。
- 已登录平台的 cards.md dry-run、配置/节点/流程/评价项写入与背景图写回；必须按 partial 清单复核平台结果，复杂 DOC/PDF 样本需核对解析内容。
- 真实页面验收按 [`TRAINING_REAL_PAGE_ACCEPTANCE.md`](./TRAINING_REAL_PAGE_ACCEPTANCE.md) 的普通训练、Pro、平台注入、Prompt/回退四组记录；没有脱敏证据时不得把人工验收标记为完成。
```

替换为：

```markdown
- 外部扩展的 Pro 自动驾驶桥：在真实 Pro 页面完成 connect、send、poll、close，并确认平台只有平台自己的一条 `trainV2`；切换网页或内置视图后旧通道关闭。
```

把：

```markdown
- 插件回退路径：工作台扩展设置仍能从插件 `dist` 加载，原生切片失败时不删除或覆盖插件源码/dist。
```

替换为：

```markdown
- 扩展回退路径：工作台扩展设置仍能从插件 `dist` 加载，不删除或覆盖插件源码/dist。
```

- [ ] **Step 7: 改 2026-09-17 原生 TokenBox 回归段落里的训练超时说明**

把：

```markdown
其余 26 组 Electron E2E 通过。`training-assistant.e2e.js`（真实平台页判定）与 `training-session-history.e2e.js`（等待历史按钮）超时失败，两者依赖本机已登录的真实教师平台页面，与本次改动无关，且在 2026-09-14 的变更记录中已出现过同类超时。
```

替换为：

```markdown
其余 Electron E2E 通过（当时 `training-assistant.e2e.js` 与 `training-session-history.e2e.js` 因依赖本机已登录的真实教师平台页面超时失败，这两个文件随后已随能力训练助手一起删除）。
```

- [ ] **Step 8: 新增变更记录行**

在 §11 变更记录表的第一行（表头下一行）插入：

```markdown
| 2026-09-17 | refactor/security/test | 删除工作台内的「能力训练助手」视图：导航项、视图 DOM、会话历史 dialog、训练偏好分组、地址栏 trainTaskId 按钮、`renderer.js` 训练函数块与入口辅助、`preload.js` 21 个 `training:*` 方法、`main.js` 的 `TRAINING_WRITE_ENDPOINTS`/`requestTrainingApi`/约 20 个 `training:*` handler/`training-prompt-history.json` 读写与训练偏好字段、8 个专属模块、13 个专属测试与 2 份文档全部删除；`training-platform.js` 只保留 `TRAINING_PLATFORM_HOST` 与 `parseTrainingUrl`。保留外部扩展 Pro 自动驾驶桥（`training-pro-autopilot-bridge.js`、`workbench:extension-pro-*`）、卡片舱与 `cards:*`（含 `training-script-history.json` 历史）、平台字段注入预研；磁盘上的 `training-prompt-history.json` 与 `training-script-history.json` 不迁移、不删除 | `index.html`、`style.css`、`renderer.js`、`preload.js`、`main.js`、`training-platform.js`、`diagnostics-source.js`、`package.json`、`tests/smoke.e2e.js`、`tests/diagnostics-source.test.js`、`tests/training-platform.test.js`、`README.md`、`regression-checklist.md` | `npm run check`；`npm test`（0 失败）；`node tests/smoke.e2e.js`（含训练入口已移除与 localStorage 回落断言）；`node tests/cards-bay.e2e.js`；`node tests/training-pro-autopilot-bridge.test.js` 证明扩展桥仍在；`git diff --check` |
```

- [ ] **Step 9: 验证**

Run: `grep -n "TRAINING_REAL_PAGE_ACCEPTANCE\|PLUGIN_MIGRATION_MATRIX" docs/PROJECT_HANDBOOK.md`
Expected: 只剩历史变更记录行（2026-07-31 / 2026-08-03 那几行）里的文件名引用——历史行保留不改写；功能性段落（安全边界、人工验收、E2E 覆盖）不得再有引用。

---

## Task 18: 最终验证与清理

**Files:**
- Delete: `temp/cut-ranges.js`

- [ ] **Step 1: 语法 + 单测**

Run: `npm run check && npm test`
Expected: 全绿、`# fail 0`、`# skipped 1`。

- [ ] **Step 2: 关键 E2E**

Run: `node tests/smoke.e2e.js`
Expected: 全部断言通过。

Run: `node tests/cards-bay.e2e.js`
Expected: 通过。

Run: `node tests/webview-route-normalization.e2e.js`
Expected: 通过（训练 URL 归一化用例仍保留，属导航 helper 能力）。

Run: `node tests/tokenbox-native.e2e.js`
Expected: `13 checks passed`（证明未误删其他视图）。

- [ ] **Step 3: 全仓库残留扫描**

Run:
```bash
grep -rn "training-step-helpers\|training-agent-helpers\|training-llm-helpers\|training-card-helpers\|training-injection-helpers\|training-prompt-export-helpers\|training-session-docx\|training-pro-helpers\|training-assistant-view\|nav-training-assistant\|pref-training-\|getTrainingContext\|trainingApiRequest\|TRAINING_ASSISTANT_ID" . --include=*.js --include=*.html --include=*.css --include=*.json --include=*.md | grep -v node_modules | grep -v "^./docs/superpowers" | grep -v "docs/PROJECT_HANDBOOK.md"
```
Expected: 无输出。

- [ ] **Step 4: 手动启动检查**

Run: `PERSONAL_WORKBENCH_USER_DATA="$TEMP/pw-remove-training-check" npx electron . &` 然后观察窗口（或用隔离 userData 的 E2E 脚本核对控制台）
Expected: 窗口正常启动；左侧导航没有「能力训练助手」；能切到任务中心、Token 统计、卡片舱；开发者工具无 `ReferenceError`/`TypeError`。

- [ ] **Step 5: 空白与差异检查**

Run: `git diff --check && git status --short | head -50`
Expected: 无空白错误；改动文件清单与本计划「文件结构」表一致；`temp/cut-ranges.js` 已删除、`temp/` 下没有新增跟踪文件。

- [ ] **Step 6: 清理临时脚本**

Run:
```bash
rm temp/cut-ranges.js
git status --short | grep -c "temp/" || true
```
Expected: 无 `temp/` 字样进入版本库。**不提交、不推送。**

---

## 自查记录

**Spec 覆盖：**

| Spec 章节 | 对应任务 |
| --- | --- |
| §2.2 共享点（`parseTrainingUrl`、script history、E2E 钩子、扩展常量） | Task 9 Step 5/6、Task 11 |
| §2.3 `training-platform.js` 保留/删除面 | Task 11、Task 12 |
| §2.4 软耦合（diagnostics-source、两个测试、package.json、三份文档） | Task 2、Task 10、Task 14-17 |
| §4 删除清单（index.html / style.css / renderer.js / preload.js / main.js / 模块 / 测试 / 文档 / package.json） | Task 4-6、8、9、13、14 |
| §5 四阶段执行 | Task 2（①）、4-7（②）、8-10（③）、11-17（④） |
| §6 数据兼容（localStorage 回落、偏好字段丢弃、历史文件保留） | Task 10 Step 3、Task 16 Step 2、Task 13 Step 4 |
| §7 验证 | Task 1、7、10、18 |
| §8 风险与回退 | Task 6 Step 6、Task 9 Step 5/6、Task 13 Step 4、Task 18 Step 3 |

**类型/命名一致性：** 裁剪锚点在 Task 3 的表里一次性定义，Task 4-9 只引用同一份表，改写片段（`isBuiltinView`、`updateActiveTabInfo`、prefs 返回行、导入行）在 Task 6/9 给出完整替换文本，Task 11/12 给出完整文件内容，不存在"类似上文"的省略。

**已知取舍：** 历史变更记录行（2026-07-31 / 2026-08-03 / 2026-08-10）保留原样不改写；它们描述的是当时的提交，文件被删不影响历史真实性。
