# 页面标签浏览器化改造 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 网页里新开页面时自动新建并切换到新的工作台网页标签（继承登录态），页面标签栏改为打开中标签的实时镜像，两个复选项合并成一个，弹层支持外点/Esc/点网页关闭。

**Architecture:** 主进程维持「拒绝子窗口 + URL 归一化 + `webview:new-page` 通知 + 新增 `tab:session-adopt-cookies` 一次性 Cookie 复制 + `webview:user-input` 只读通知」；渲染层把 `onWebviewNewPage` 从「当前 webview 跳转」改为「新建标签并切换」，rail 从自维护历史改为读全局 `tabs` 的镜像，删除整套 pageTabs/导航意图机制。

> 执行修正（2026-09-17）：计划里的 `webview:focus`（guest `contents.on("focus")`）在 Electron 中不成立——同一窗口的宿主与所有 guest 恒报 `isFocused() === true`，点击切换不产生 focus/blur 事件（实测）。实现改为 guest 的 `contents.on("input-event")`（仅 `mouseDown` / `keyDown` / `touchStart`）→ `webview:user-input` → preload `onWebviewUserInput`；相关命名在 main.js / preload.js / renderer.js / 本文档下述代码块中均已同步。

**Tech Stack:** Electron 36（CommonJS）、原生 DOM、node:test + Playwright `_electron`（隔离 userData）。

**约束：** 本仓库既有约定——改动**不提交、不暂存**（`git status` 只做只读检查）；不修改 `tasks/weekly_tasks.json`、`temp/`、用户数据。所有计划内步骤都不含 `git add` / `git commit`。

**Spec:** `docs/superpowers/specs/2026-09-17-page-tabs-browser-like-design.md`

---

## 文件结构

| 文件 | 责任 | 改动 |
| --- | --- | --- |
| `main.js` | 主进程：Cookie 继承 IPC、网页用户输入通知 | +2 处 |
| `preload.js` | 暴露 `adoptTabSessionCookies` / `onWebviewUserInput` | +2 处 |
| `renderer.js` | 新页面→新标签、rail 镜像、单开关、弹层关闭、删除历史机制 | 大改 |
| `index.html` | 去掉第二个复选项、改文案 | 小改 |
| `tests/page-tabs.test.js` | 纯函数单测（替代 `page-return-bookmark.test.js`） | 新建 |
| `tests/page-tabs.e2e.js` | 真机 E2E（替代 `page-return-bookmark.e2e.js`） | 新建 |
| `tests/window-open-self.e2e.js` | qiankun 真实链路断言改为「新建标签」 | 重写断言 |
| `tests/session-restore-replay.e2e.js` | 去掉 `lastVisitedUrl` 断言 | 1 行 |
| `package.json` | 两个测试文件列表改名 | 2 处 |
| `README.md` / `docs/PROJECT_HANDBOOK.md` / `regression-checklist.md` | 文档同步 | 小改 |

---

### Task 1: 基线记录

**Files:**
- Read: 仓库根 `personal-workbench`

- [ ] **Step 1: 记录 git 现状（只读）**

Run: `git status --short | head -40`
Expected: 只看到既往进行中的改动（无新删除/新文件丢失）；**不要** 执行 `git checkout` / `git stash` / `git reset`。

- [ ] **Step 2: 跑单元测试基线**

Run: `npm test 2>&1 | tail -20`
Expected: `# fail 0`，记录 `# pass` 数字（当前基线，重写后可能变化）。

---

### Task 2: main.js — Cookie 继承 IPC 与 webview 聚焦通知

**Files:**
- Modify: `main.js`（`normalizeCookieForRestore` 之后、`initializeTabSession` 之前新增函数；`registerWebviewContents` 增加监听；`tab:session-info` handler 之后新增 IPC）

- [ ] **Step 1: 新增 `adoptTabSessionCookies` 函数**

在 `main.js` 的 `queueTabSessionCookiePersist` 函数结束后（即 `initializeTabSession` 定义之前）插入：

```js
async function adoptTabSessionCookies(sourceTabId, targetTabId) {
  const sourceId = tabSessions.normalizeTabId(sourceTabId);
  const targetId = tabSessions.normalizeTabId(targetTabId);
  if (!sourceId || !targetId || sourceId === targetId) {
    return { ok: false, error: "标签会话 ID 无效" };
  }
  const source = tabSessionStates.get(sourceId);
  const target = tabSessionStates.get(targetId);
  if (!source?.session?.cookies || !target?.session?.cookies) {
    return { ok: false, error: "标签会话尚未准备" };
  }
  try {
    const existing = await target.session.cookies.get({});
    if (Array.isArray(existing) && existing.length) {
      return { ok: true, copied: 0, skipped: true };
    }
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
  let cookies = [];
  try {
    cookies = await source.session.cookies.get({});
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
  let copied = 0;
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    const normalized = normalizeCookieForRestore(cookie);
    if (!normalized) continue;
    try {
      await target.session.cookies.set(normalized);
      copied += 1;
    } catch {
      // 单条 Cookie 写入失败不阻断新标签打开
    }
  }
  recordDiagnostic({
    source: "system",
    level: "info",
    category: "system",
    name: "tab-session-adopt-cookies",
    message: "新网页标签继承发起页 Cookie",
    details: { sourceTabId: sourceId, targetTabId: targetId, copied }
  });
  return { ok: true, copied };
}
```

- [ ] **Step 2: 注册 IPC handler**

在 `main.js` 的 `ipcMain.handle("tab:session-info", ...)` 之后插入：

```js
  ipcMain.handle("tab:session-adopt-cookies", async (event, payload = {}) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error: "标签会话继承仅允许可信工作台窗口调用" };
    }
    return adoptTabSessionCookies(payload?.sourceTabId, payload?.targetTabId);
  });
```

- [ ] **Step 3: webview 用户输入通知（执行时由 focus 改为 input-event）**

在 `registerWebviewContents`（main.js:1959）里 `webviewContentsSet.add(contents);` 之后插入：

```js
  contents.on("input-event", (_event, input) => {
    if (!new Set(["mouseDown", "keyDown", "touchStart"]).has(String(input?.type || ""))) return;
    sendToRenderer("webview:user-input", { webContentsId: Number(contents.id) || 0 });
  });
```

- [ ] **Step 4: 语法检查**

Run: `node --check main.js`
Expected: 无输出（退出码 0）。

---

### Task 3: preload.js — 暴露两个新 API

**Files:**
- Modify: `preload.js`（`onWebviewNewPage` 附近）

- [ ] **Step 1: 新增 API**

在 `preload.js` 的 `onWebviewNewPage: (...) => {...},` 之前插入：

```js
  adoptTabSessionCookies: (sourceTabId, targetTabId) => ipcRenderer.invoke("tab:session-adopt-cookies", {
    sourceTabId: String(sourceTabId || ""),
    targetTabId: String(targetTabId || "")
  }),
```

在 `onWebviewNewPage` 块之后插入：

```js
  onWebviewUserInput: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("webview:user-input", listener);
    return () => ipcRenderer.removeListener("webview:user-input", listener);
  },
```

- [ ] **Step 2: 语法检查**

Run: `node --check preload.js`
Expected: 无输出。

---

### Task 4: 单元测试重写为 tests/page-tabs.test.js（先失败）

**Files:**
- Create: `tests/page-tabs.test.js`
- Delete: `tests/page-return-bookmark.test.js`
- Modify: `package.json`（`test` 脚本中的文件名）

- [ ] **Step 1: 写新测试文件**

创建 `tests/page-tabs.test.js`：

```js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadWebTabHelpers() {
  const rendererPath = path.resolve(__dirname, "..", "renderer.js");
  const source = fs.readFileSync(rendererPath, "utf8");
  const start = source.indexOf("// ============ 网页标签（纯函数，供渲染层与测试共用） ============");
  const endMarker = "window.planWebTabOpen = planWebTabOpen;";
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, "web tab helpers block missing");
  assert.notEqual(end, -1, "web tab helpers export missing");

  const sandbox = {
    window: {},
    URL,
    String,
    Array,
    Object
  };
  vm.runInNewContext(source.slice(start, end + endMarker.length), sandbox, { filename: rendererPath });
  return sandbox.window;
}

const helpers = loadWebTabHelpers();

test("tab URLs only accept loadable web and file URLs", () => {
  assert.equal(helpers.normalizeReturnBookmarkUrl("javascript:alert(1)"), "");
  assert.equal(helpers.normalizeReturnBookmarkUrl("not a url"), "");
  assert.equal(helpers.normalizeReturnBookmarkUrl("https://example.test/a"), "https://example.test/a");
  assert.equal(helpers.normalizeReturnBookmarkUrl("file:///C:/tmp/a.html"), "file:///C:/tmp/a.html");
});

test("planWebTabOpen creates a new tab for an unseen URL", () => {
  const plan = helpers.planWebTabOpen(
    [{ id: "a", type: "web", url: "https://example.test/home" }],
    "https://example.test/detail"
  );
  assert.equal(plan.action, "create");
  assert.equal(plan.url, "https://example.test/detail");
  assert.equal(plan.name, "example.test/detail");
});

test("planWebTabOpen activates a URL that is already open", () => {
  const plan = helpers.planWebTabOpen([
    { id: "a", type: "web", url: "https://example.test/home" },
    { id: "b", type: "web", url: "https://example.test/detail" }
  ], "https://example.test/detail");
  assert.equal(plan.action, "activate");
  assert.equal(plan.tabId, "b");
});

test("planWebTabOpen matches the last visited page of an open tab", () => {
  const plan = helpers.planWebTabOpen([
    { id: "a", type: "web", url: "https://example.test/home", lastSessionUrl: "https://example.test/deep" }
  ], "https://example.test/deep");
  assert.equal(plan.action, "activate");
  assert.equal(plan.tabId, "a");
});

test("planWebTabOpen ignores unloadable URLs and never reuses non-web tabs", () => {
  assert.equal(helpers.planWebTabOpen([], "javascript:alert(1)").action, "ignore");
  const plan = helpers.planWebTabOpen(
    [{ id: "l", type: "local-web", url: "https://example.test/x" }],
    "https://example.test/x"
  );
  assert.equal(plan.action, "create");
});

test("resolveWebTabName keeps custom labels and resolves page titles", () => {
  assert.equal(
    helpers.resolveWebTabName({ name: "我的课程", nameSource: "custom" }, "课程首页", "https://example.test/course"),
    "我的课程"
  );
  assert.equal(
    helpers.resolveWebTabName({ name: "https://example.test/course" }, "课程首页", "https://example.test/course"),
    "课程首页"
  );
  assert.equal(
    helpers.resolveWebTabName({ name: "https://example.test/course" }, "https://example.test/course", "https://example.test/course"),
    "example.test/course"
  );
});

test("webTabDisplayTitle never shows a raw URL", () => {
  assert.equal(helpers.webTabDisplayTitle({ name: "课程首页", url: "https://example.test/x" }), "课程首页");
  assert.equal(helpers.webTabDisplayTitle({ name: "example.test/x", url: "https://example.test/x" }), "example.test/x");
  assert.equal(helpers.webTabDisplayTitle({ name: "", url: "https://example.test/x" }), "example.test/x");
  assert.equal(helpers.webTabDisplayTitle({}), "页面");
});

test("resolveBackNavigation prefers native history then the tab home page", () => {
  assert.equal(helpers.resolveBackNavigation({ url: "https://example.test/home" }, true).type, "native");
  const home = helpers.resolveBackNavigation({ url: "https://example.test/home" }, false);
  assert.equal(home.type, "home");
  assert.equal(home.url, "https://example.test/home");
  assert.equal(helpers.resolveBackNavigation({}, false).type, "none");
});

test("buildInitialWebviewLoad starts at the configured home without replaying a saved page", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "https://example.test/home",
    lastSessionUrl: "https://example.test/deep"
  });
  assert.equal(plan.initialUrl, "https://example.test/home");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://example.test/deep");
});

test("buildInitialWebviewLoad reports a missing configured home instead of falling back", () => {
  const plan = helpers.buildInitialWebviewLoad({ lastSessionUrl: "https://saved.test/page" });
  assert.equal(plan.initialUrl, "");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://saved.test/page");
  assert.equal(plan.error, "invalid-home");
});

test("buildInitialWebviewLoad rejects unloadable URLs", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "javascript:alert(1)",
    lastSessionUrl: "javascript:alert(1)"
  });
  assert.equal(plan.initialUrl, "");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "");
});
```

- [ ] **Step 2: 改 package.json 的 test 列表**

把 `test` 脚本中的 `tests/page-return-bookmark.test.js` 替换为 `tests/page-tabs.test.js`。

- [ ] **Step 3: 删除旧测试文件并运行新测试（应失败）**

Run: `rm tests/page-return-bookmark.test.js && node --test tests/page-tabs.test.js 2>&1 | tail -20`
Expected: FAIL —— `web tab helpers block missing`（renderer.js 里还没有新标记/函数）。

---

### Task 5: renderer.js — 纯函数块改造

**Files:**
- Modify: `renderer.js:718`（块起始标记）至 `renderer.js:1037`（导出尾部）

- [ ] **Step 1: 改块起始标记与常量**

把：

```js
// ============ 网页返回书签（纯函数，供渲染层与测试共用） ============

const RETURN_BOOKMARK_HISTORY_LIMIT = 20;
const PAGE_TAB_LIMIT = RETURN_BOOKMARK_HISTORY_LIMIT;
```

改为：

```js
// ============ 网页标签（纯函数，供渲染层与测试共用） ============
```

- [ ] **Step 2: 删除历史机制纯函数**

删除以下函数定义（含其上方注释）：`choosePageTabTitle`、`normalizeReturnBookmarkEntry`、`normalizePageTabEntries`、`pageTabDisplayTitle`、`normalizeReturnBookmarkEntries`、`normalizeReturnBookmarkHistory`、`writeReturnBookmarkHistory`、`writePageTabs`、`nextReturnBookmarkState`、`swapReturnBookmarkState`、`removeReturnBookmarkHistoryEntry`、`clearReturnBookmarkHistory`。

保留：`normalizeReturnBookmarkUrl`、`returnBookmarkUrlKey`、`sameReturnBookmarkUrl`、`normalizeReturnBookmarkTitle`、`isUrlLikeWebTabName`、`readableWebTabTitle`、`resolveWebTabName`。

- [ ] **Step 3: 新增 `planWebTabOpen` 与 `webTabDisplayTitle`**

在 `resolveWebTabName` 之后插入：

```js
// Decide how a page-initiated popup (window.open / target=_blank) maps onto
// workbench tabs: reuse a tab that already shows the URL, otherwise open a new
// web tab seeded with a readable URL label.
function planWebTabOpen(tabs, url) {
  const normalized = normalizeReturnBookmarkUrl(url);
  if (!normalized) return { action: "ignore" };
  const list = Array.isArray(tabs) ? tabs : [];
  const existing = list.find((tab) => {
    if (!tab || (tab.type || "web") !== "web") return false;
    return sameReturnBookmarkUrl(tab.url, normalized)
      || sameReturnBookmarkUrl(tab.lastSessionUrl, normalized);
  });
  if (existing) return { action: "activate", tabId: existing.id, url: normalized };
  return { action: "create", url: normalized, name: readableWebTabTitle(normalized) || "网页" };
}

function webTabDisplayTitle(tab) {
  const name = normalizeReturnBookmarkTitle(tab?.name);
  if (name && !isUrlLikeWebTabName(name)) return name;
  return readableWebTabTitle(tab?.url || tab?.lastSessionUrl) || name || "页面";
}
```

- [ ] **Step 4: 简化 `buildInitialWebviewLoad` 与 `resolveBackNavigation`**

`buildInitialWebviewLoad` 里：

```js
  const saved =
    normalizeReturnBookmarkUrl(current.lastSessionUrl) ||
    normalizeReturnBookmarkUrl(current.lastVisitedUrl);
```

改为：

```js
  const saved = normalizeReturnBookmarkUrl(current.lastSessionUrl);
```

`resolveBackNavigation` 上方注释改为（删除 return-bookmark 描述）：

```js
// Decide what the toolbar "back" button should do. The webview's native
// history is frequently empty because a tab is (re)opened by loading a deep
// page as `src` (that wipes native back/forward), so we fall back to the
// tab's configured home URL. This guarantees the user can always escape a page.
```

- [ ] **Step 5: 重写导出尾部**

把从 `window.resolveBackNavigation = ...` 到 `window.clearReturnBookmarkHistory = clearReturnBookmarkHistory;` 的整段导出替换为：

```js
window.resolveBackNavigation = resolveBackNavigation;
window.buildInitialWebviewLoad = buildInitialWebviewLoad;

window.normalizeReturnBookmarkUrl = normalizeReturnBookmarkUrl;
window.resolveWebTabName = resolveWebTabName;
window.planWebTabOpen = planWebTabOpen;
```

（`planWebTabOpen` 必须是块内最后一个导出——测试按它定位块尾。）

- [ ] **Step 6: 语法检查 + 单测通过**

Run: `node --check renderer.js && node --test tests/page-tabs.test.js 2>&1 | tail -12`
Expected: `node --check` 无输出；`# fail 0`、`# pass 11`。

---

### Task 6: renderer.js — 页面标签栏镜像 + 关闭标签共用函数 + 弹层关闭

**Files:**
- Modify: `renderer.js`（`refreshReturnBookmarkControl`、`recordReturnBookmarkNavigation`、`createPageReturnBookmark`、`createTabViewport`、`renderTabs`、`activateTab`、`#delete-tab-button`、全局 click/keydown）

- [ ] **Step 1: 删除 `returnBookmarkDestinationLabel` 与 `recordReturnBookmarkNavigation`**

删除 `renderer.js:1452-1461` 的 `returnBookmarkDestinationLabel`（无引用）与 `renderer.js:1548-1564` 的 `recordReturnBookmarkNavigation`。

- [ ] **Step 2: 新增共用关闭/刷新函数并重写 rail 刷新**

在 `swapTabs` 之后（原 `returnBookmarkDestinationLabel` 位置）插入：

```js
function closePageReturnMenus(exceptRail = null) {
  document.querySelectorAll(".page-return-bookmark").forEach((rail) => {
    if (exceptRail && rail === exceptRail) return;
    const menu = rail.querySelector(".page-return-menu");
    const toggle = rail.querySelector(".page-return-history-toggle");
    if (menu && !menu.hidden) menu.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  });
}

function isPageReturnMenuOpen() {
  return Boolean(document.querySelector(".page-return-menu:not([hidden])"));
}

function refreshVisiblePageTabRails() {
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    const rail = viewport.querySelector(".page-return-bookmark");
    const tab = tabs.find((candidate) => candidate.id === viewport.dataset.id);
    if (rail && tab) refreshReturnBookmarkControl(tab, rail);
  });
}
```

- [ ] **Step 3: 重写 `refreshReturnBookmarkControl`**

整个函数替换为（数据源改为全局 `tabs` 里 `type==="web"` 的标签镜像）：

```js
function refreshReturnBookmarkControl(tab, rail) {
  if (!rail) return;
  const entries = Array.isArray(tabs) ? tabs.filter((candidate) => (candidate.type || "web") === "web") : [];
  const visible = Boolean(tab.returnBookmarkEnabled && entries.length > 1);
  rail.hidden = !visible;
  const historyToggle = rail.querySelector(".page-return-history-toggle");
  const historyCount = rail.querySelector(".page-return-count");
  const historyMenu = rail.querySelector(".page-return-menu");
  const action = rail.querySelector(".page-return-action");
  if (historyCount) historyCount.textContent = entries.length > 9 ? "9+" : String(entries.length);
  if (historyToggle) {
    historyToggle.hidden = !visible;
    historyToggle.setAttribute("aria-label", `查看已打开的 ${entries.length} 个页面`);
    historyToggle.title = `已打开 ${entries.length} 个页面`;
  }
  if (action) {
    const currentName = webTabDisplayTitle(tab);
    action.title = entries.length > 1 ? `已打开 ${entries.length} 个页面，当前：${currentName}` : currentName;
    action.setAttribute("aria-label", action.title);
  }
  if (historyMenu) {
    const wasOpen = !historyMenu.hidden;
    historyMenu.hidden = true;
    historyMenu.replaceChildren();
    if (visible && entries.length) {
      const header = document.createElement("div");
      header.className = "page-return-menu-header";
      const headerText = document.createElement("span");
      headerText.textContent = "已打开的页面";
      header.append(headerText);
      historyMenu.append(header);

      entries.forEach((entry, index) => {
        const active = entry.id === tab.id;
        const item = document.createElement("div");
        item.className = `page-return-menu-item page-tab-item${active ? " active" : ""}`;
        item.dataset.tabId = entry.id;
        item.setAttribute("role", "option");
        const titleText = webTabDisplayTitle(entry);
        item.title = titleText;

        const openButton = document.createElement("button");
        openButton.type = "button";
        openButton.className = "page-return-menu-open page-tab-open";
        openButton.setAttribute("aria-label", titleText);
        openButton.setAttribute("aria-current", active ? "page" : "false");
        const indexLabel = document.createElement("span");
        indexLabel.className = "page-return-menu-index";
        indexLabel.textContent = String(index + 1);
        const label = document.createElement("span");
        label.className = "page-return-menu-label";
        const title = document.createElement("span");
        title.className = "page-return-menu-title page-tab-title";
        title.textContent = titleText;
        label.append(title);
        openButton.append(indexLabel, label);
        openButton.addEventListener("click", () => {
          closePageReturnMenus();
          if (entry.id !== tab.id) activateTab(entry.id);
        });

        const removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className = "page-return-menu-remove page-tab-close";
        removeButton.textContent = "×";
        removeButton.setAttribute("aria-label", `关闭 ${titleText}`);
        removeButton.title = "关闭这个标签";
        removeButton.addEventListener("click", (event) => {
          event.stopPropagation();
          closePageReturnMenus();
          closeWorkbenchTab(entry.id);
        });
        item.append(openButton, removeButton);
        historyMenu.append(item);
      });
      if (wasOpen) historyMenu.hidden = false;
    }
  }
}
```

- [ ] **Step 4: 重写 `createPageReturnBookmark`**

整个函数替换为（保留 DOM 结构与 `open/closeReturnBookmarkMenu`，去掉导航意图与历史；× 改为取消勾选）：

```js
function createPageReturnBookmark(tab) {
  const rail = document.createElement("aside");
  rail.className = "page-return-bookmark";
  rail.hidden = true;
  rail.innerHTML = `
    <button class="page-return-action" type="button" aria-label="已打开的页面">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="5" width="16" height="4" rx="1.2"></rect>
        <rect x="4" y="11" width="16" height="4" rx="1.2"></rect>
        <rect x="4" y="17" width="11" height="4" rx="1.2"></rect>
      </svg>
    </button>
    <button class="page-return-history-toggle" type="button" aria-label="查看已打开的页面" aria-expanded="false" hidden>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M4 6h16M4 12h16M4 18h16"></path>
      </svg>
      <span class="page-return-count">0</span>
    </button>
    <div class="page-return-menu" role="listbox" aria-label="已打开的页面" hidden></div>
    <button class="page-return-hide" type="button" aria-label="隐藏页面标签" title="隐藏页面标签（可在标签设置里重新勾选）">×</button>
  `;
  const closeReturnBookmarkMenu = () => {
    const menu = rail.querySelector(".page-return-menu");
    const toggle = rail.querySelector(".page-return-history-toggle");
    if (menu) menu.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  };
  const openReturnBookmarkMenu = () => {
    const menu = rail.querySelector(".page-return-menu");
    const toggle = rail.querySelector(".page-return-history-toggle");
    if (!menu || !toggle || toggle.hidden) return;
    const shouldOpen = menu.hidden;
    if (shouldOpen) closePageReturnMenus(rail);
    menu.hidden = !shouldOpen;
    toggle.setAttribute("aria-expanded", String(shouldOpen));
  };
  rail._closeReturnBookmarkMenu = closeReturnBookmarkMenu;
  rail.querySelector(".page-return-action").addEventListener("click", () => openReturnBookmarkMenu());
  rail.querySelector(".page-return-history-toggle").addEventListener("click", () => openReturnBookmarkMenu());
  rail.querySelector(".page-return-hide").addEventListener("click", () => {
    tab.returnBookmarkEnabled = false;
    saveTabs();
    refreshVisiblePageTabRails();
  });
  refreshReturnBookmarkControl(tab, rail);
  return rail;
}
```

- [ ] **Step 5: 提取 `closeWorkbenchTab` 并改 `#delete-tab-button`**

在 `activateOrCreateTab` 之后插入：

```js
function closeWorkbenchTab(id) {
  if (!id || tabs.length === 1) return false;
  if (rightSplitTabId === id) {
    toggleRightSidebar(false);
  }
  if (bottomSplitTabId === id) {
    toggleBottomSidebar(false);
  }
  runTabCleanup(id);
  tabs = tabs.filter((tab) => tab.id !== id);
  document.querySelector(`.tab-viewport[data-id="${id}"]`)?.remove();
  if (activeTabId === id) {
    activeTabId = tabs[0].id;
  }
  saveTabs();
  renderTabs();
  return true;
}
```

`#delete-tab-button` 处理器（renderer.js:10291-10314）替换为：

```js
document.querySelector("#delete-tab-button").addEventListener("click", () => {
  const id = document.querySelector("#tab-id").value;
  if (!id || tabs.length === 1) return;
  closeWorkbenchTab(id);
  elements.tabDialog.close();
});
```

- [ ] **Step 6: `createTabViewport` 内三处改动**

1. `const returnBookmark = createPageReturnBookmark(tab, webview);` → `const returnBookmark = createPageReturnBookmark(tab);`
2. `allowpopups` 上方注释改为：

```js
    // Let Electron deliver target=_blank/window.open to the main-process policy
    // handler. The handler denies child windows and notifies the renderer, which
    // opens the page in a new workbench web tab.
```

3. `handleMainFrameNavigation` 与 `page-title-updated` 分别替换为：

```js
    const handleMainFrameNavigation = (event, inPage = false) => {
      if (event.isMainFrame === false) return;
      cancelPageFindRoleOperationForWebview(webview, inPage ? "did-navigate-in-page" : "did-navigate");
      clearWebviewLoadRecovery(webview);
      const normalizedUrl = normalizeWorkbenchWebviewUrl(event.url);
      const navigationUrl = normalizedUrl && normalizedUrl !== event.url
        ? normalizedUrl
        : event.url;
      if (normalizedUrl && normalizedUrl !== event.url) {
        replaceWebviewHistoryEntry(webview, event.url, normalizedUrl);
      }
      if (initialNavigationPending) {
        initialNavigationPending = false;
        updateWebTabNameFromPage(tab, webview);
        updateAddressFromWebview(webview);
        return;
      }
      if (rememberTabSessionUrl(tab, navigationUrl)) saveTabs();
      updateWebTabNameFromPage(tab, webview);
      updateAddressFromWebview(webview);
      if (pageFindReplaceWebview === webview) schedulePageFindReplaceInspect();
    };
```

```js
    webview.addEventListener("page-title-updated", (event) => {
      const rawTitle = normalizeReturnBookmarkTitle(event.title || "");
      const title = rawTitle && !isUrlLikeWebTabName(rawTitle) ? rawTitle : "";
      updateWebTabNameFromPage(tab, webview, title);
      refreshVisiblePageTabRails();
      if (tab.id === activeTabId && (title || rawTitle)) elements.activeTitle.textContent = tab.name;
    });
```

- [ ] **Step 7: rail 刷新时机**

1. `renderTabs()` 末尾（`updateSidebarPulse();` 之后、`const validActiveTabId = ...` 之前）插入：

```js
  refreshVisiblePageTabRails();
```

2. `activateTab` 里 `updateActiveTabInfo();` 之前插入同一行：

```js
    refreshVisiblePageTabRails();
```

- [ ] **Step 8: 全局外点 / Esc / webview 聚焦关闭弹层**

1. 全局 click 处理器（renderer.js:10846）里，在「⋯ 更多」分支之后插入：

```js
  if (isPageReturnMenuOpen()) {
    const railPath = path.find((node) => node instanceof Element && node.classList?.contains("page-return-bookmark"));
    closePageReturnMenus(railPath || null);
  }
```

2. 在文件末尾附近的 `window.workbench.onWebviewNewPage?.(...)` 注册旁插入：

```js
window.workbench.onWebviewUserInput?.(() => closePageReturnMenus());
```

3. 在 `document.addEventListener("keydown", ...)`（renderer.js:10019 的查找替换面板处理器）之后插入：

```js
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isPageReturnMenuOpen()) closePageReturnMenus();
});
```

- [ ] **Step 9: 语法检查**

Run: `node --check renderer.js`
Expected: 无输出。

---

### Task 7: renderer.js — 新页面流程重写与历史记录块删除

**Files:**
- Modify: `renderer.js`（导航意图集合、`onWebviewNewPage`、工具栏/地址栏、诊断字段）

- [ ] **Step 1: 删除导航意图与 pending new page 机制**

删除 `renderer.js:1573-1591`（`webviewNavigationIntents` / `pendingNewPages` / `webviewReloads` 三个集合与 `rememberPendingNewPage` / `consumePendingNewPage`），删除 `markWebviewNavigationIntent` / `takeWebviewNavigationIntent` / `markWebviewReload` / `isWebviewReloading` / `clearWebviewReload` 五个函数。

- [ ] **Step 2: 删除全部 `mark*` 调用点**

- `renderer.js:~1652`（`scheduleWebviewLoadRecovery` 重试回调内）：删除 `markWebviewNavigationIntent(webview, "retry");` 一行。
- `renderer.js:~1871/1874/1878`（`did-stop-loading` / `did-fail-load` / 另一处）：删除 `clearWebviewReload(webview);`（`did-stop-loading` 里的 `if (recoveryPending) { clearWebviewReload(webview); return; }` 改为 `if (recoveryPending) return;`）。
- `renderer.js:~4577`（`navigateToAddress`）：`webview.loadURL(normalizeUrl(elements.addressInput.value));` 保留，删掉上一行的 `markWebviewNavigationIntent(webview, "navigate");`。
- `renderer.js:~10058/10066`（后退）：删除两处 `markWebviewNavigationIntent(webview, "history-back");`，并把该处「fall back to the custom return-bookmark stack, then to the tab's home URL」注释改为「fall back to the tab's home URL」；`(decision.type === "bookmark" || decision.type === "home")` 改为 `decision.type === "home"`。
- `renderer.js:~10085`（前进）：删除 `markWebviewNavigationIntent(webview, "history-forward");`。
- `renderer.js:~10099`（刷新）：删除 `markWebviewReload(webview);`。
- `renderer.js:~10112`（主页按钮）：删除 `markWebviewNavigationIntent(webview, "navigate");`。

- [ ] **Step 3: 后退按钮诊断字段调整**

`#back-button` 处理器 diagnostics details 中把：

```js
        returnBookmarkEnabled: Boolean(tab?.returnBookmarkEnabled),
        returnHistoryLength: normalizeReturnBookmarkEntries(tab).length
```

改为：

```js
        pageTabsEnabled: Boolean(tab?.returnBookmarkEnabled),
        webTabCount: tabs.filter((candidate) => (candidate.type || "web") === "web").length
```

- [ ] **Step 4: 重写 `onWebviewNewPage`**

`window.workbench.onWebviewNewPage?.((payload) => {...});`（renderer.js:9721-9735）整块替换为：

```js
window.workbench.onWebviewNewPage?.((payload) => {
  void handleWebviewNewPage(payload);
});
```

并在其后插入：

```js
function tabIdForWebContents(webContentsId) {
  const id = Number(webContentsId) || 0;
  if (!id) return "";
  const webview = [...document.querySelectorAll(".tab-webview")].find((candidate) => {
    try { return Number(candidate.getWebContentsId?.()) === id; } catch { return false; }
  });
  return webview?.closest?.(".tab-viewport")?.dataset?.id || "";
}

async function handleWebviewNewPage(payload = {}) {
  const webContentsId = Number(payload?.webContentsId) || 0;
  const url = normalizeWorkbenchWebviewUrl(payload?.url || "");
  if (!webContentsId || !url) return;
  const decision = planWebTabOpen(tabs, url);
  if (decision.action === "ignore") return;
  if (decision.action === "activate") {
    const existing = tabs.find((candidate) => candidate.id === decision.tabId);
    if (!existing) return;
    if (!(await prepareOneRendererTabSession(existing))) return;
    activateTab(existing.id);
    return;
  }
  const newTab = {
    id: createStableTabId("tab"),
    name: decision.name,
    type: "web",
    url: decision.url,
    returnBookmarkEnabled: true
  };
  if (!(await prepareOneRendererTabSession(newTab))) {
    showToast(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
    return;
  }
  const sourceTabId = tabIdForWebContents(webContentsId);
  if (sourceTabId && sourceTabId !== newTab.id) {
    try {
      await window.workbench.adoptTabSessionCookies?.(sourceTabId, newTab.id);
    } catch (error) {
      console.warn("继承标签登录态失败:", error);
    }
  }
  tabs.push(newTab);
  saveTabs();
  renderTabs();
  if (payload?.disposition === "background-tab") return;
  activeTabId = newTab.id;
  activateTab(newTab.id);
}
```

- [ ] **Step 5: 语法检查**

Run: `node --check renderer.js`
Expected: 无输出。

---

### Task 8: index.html + 标签对话框（单开关）

**Files:**
- Modify: `index.html:1103-1118`、`renderer.js`（`syncTabReturnBookmarkForm`、`openTabDialog`、保存逻辑、change 监听）

- [ ] **Step 1: 合并复选项**

`index.html` 的 `#tab-return-bookmark-options` 块替换为：

```html
        <div id="tab-return-bookmark-options" class="tab-return-bookmark-options">
          <label class="tab-option">
            <input id="tab-return-bookmark-enabled" type="checkbox" />
            <span>
              <b>在网页左侧显示页面标签</b>
              <small>像浏览器标签一样列在网页左侧，网页里新开页面会自动新增。点网页里的 × 隐藏，回到这里重新勾选可恢复。</small>
            </span>
          </label>
        </div>
```

- [ ] **Step 2: 删除 `syncTabReturnBookmarkForm`**

删除 `renderer.js:4590-4596` 的 `syncTabReturnBookmarkForm` 函数，并把 `openTabDialog` 里的：

```js
  document.querySelector("#tab-return-bookmark-enabled").checked = Boolean(tab?.returnBookmarkEnabled);
  document.querySelector("#tab-return-bookmark-visible").checked = !tab?.returnBookmarkHidden;

  switchTabFormType(type);
  syncTabReturnBookmarkForm();
```

改为：

```js
  document.querySelector("#tab-return-bookmark-enabled").checked = tab ? Boolean(tab.returnBookmarkEnabled) : true;

  switchTabFormType(type);
```

- [ ] **Step 3: 保存逻辑**

`renderer.js:10206-10232` 一段：

```js
  if (type === "web" || type === "local-web") {
    data.nameSource = isUrlLikeWebTabName(displayName) ? "page" : "custom";
    const enabled = document.querySelector("#tab-return-bookmark-enabled").checked;
    data.returnBookmarkEnabled = enabled;
    data.returnBookmarkHidden = enabled && !document.querySelector("#tab-return-bookmark-visible").checked;
    const baseUrlChanged = Boolean(existingTab && existingTab.url !== data.url);
    let liveUrl = "";
    if (!baseUrlChanged && existingTab) {
      try {
        liveUrl = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)?.getURL?.() || "";
      } catch {}
    }
    data.lastSessionUrl = normalizeReturnBookmarkUrl(
      baseUrlChanged ? data.url : (liveUrl || existingTab?.lastSessionUrl || existingTab?.lastVisitedUrl || data.url)
    );
    if (enabled) {
      ... 历史字段写入 ...
    }
  }
```

替换为：

```js
  if (type === "web" || type === "local-web") {
    data.nameSource = isUrlLikeWebTabName(displayName) ? "page" : "custom";
    data.returnBookmarkEnabled = document.querySelector("#tab-return-bookmark-enabled").checked;
    const baseUrlChanged = Boolean(existingTab && existingTab.url !== data.url);
    let liveUrl = "";
    if (!baseUrlChanged && existingTab) {
      try {
        liveUrl = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)?.getURL?.() || "";
      } catch {}
    }
    data.lastSessionUrl = normalizeReturnBookmarkUrl(
      baseUrlChanged ? data.url : (liveUrl || existingTab?.lastSessionUrl || data.url)
    );
  }
```

- [ ] **Step 4: 保留 webview 的编辑分支适配新签名**

同文件 `existingWebviewCanBePreserved` 分支内：

```js
        let liveUrl = existingTab.lastVisitedUrl || existingTab.url || "";
        try {
          liveUrl = webview.getURL?.() || liveUrl;
        } catch {}
        if (existingTab.nameSource === "page") {
          const pageName = resolveWebTabName(existingTab, existingTab.lastVisitedTitle, liveUrl);
          if (pageName) existingTab.name = pageName;
        }
        refreshReturnBookmarkControl(existingTab, viewport.querySelector(".page-return-bookmark"), webview);
```

改为：

```js
        let liveUrl = existingTab.url || "";
        try {
          liveUrl = webview.getURL?.() || liveUrl;
        } catch {}
        if (existingTab.nameSource === "page") {
          const pageName = resolveWebTabName(existingTab, "", liveUrl);
          if (pageName) existingTab.name = pageName;
        }
        refreshReturnBookmarkControl(existingTab, viewport.querySelector(".page-return-bookmark"));
```

- [ ] **Step 5: 删除旧的 change 监听**

删除 `renderer.js:10698-10702`：

```js
document.querySelector("#tab-return-bookmark-enabled")?.addEventListener("change", (event) => {
  const visible = document.querySelector("#tab-return-bookmark-visible");
  if (event.target.checked && visible) visible.checked = true;
  syncTabReturnBookmarkForm();
});
```

- [ ] **Step 6: 残留引用清零 + 语法检查 + smoke**

Run: `grep -n "returnBookmarkHidden\|syncTabReturnBookmarkForm\|tab-return-bookmark-visible\|normalizePageTabEntries\|pageTabDisplayTitle\|nextReturnBookmarkState\|swapReturnBookmarkState\|returnBookmarkHistory\|lastVisitedUrl\|markWebviewNavigationIntent\|isWebviewReloading" renderer.js; node --check renderer.js`
Expected: grep 无输出；`node --check` 无输出。

Run: `node tests/smoke.e2e.js 2>&1 | tail -8`
Expected: 通过（应用可启动、渲染层无报错）。

---

### Task 9: E2E 重写

**Files:**
- Create: `tests/page-tabs.e2e.js`
- Delete: `tests/page-return-bookmark.e2e.js`
- Modify: `tests/window-open-self.e2e.js`、`tests/session-restore-replay.e2e.js`、`package.json`

- [ ] **Step 1: 写 `tests/page-tabs.e2e.js`**

```js
// Real Electron coverage for browser-like page tabs: a page-initiated popup
// opens a NEW workbench web tab (carrying the opener tab's cookies), the page
// tab rail mirrors the open web tabs, and the rail popup closes on outside
// click / Escape / a click into the web page. Fixture data is synthetic.
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("page-tabs-e2e");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitFor(condition, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return true;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw lastError || new Error(`condition timed out after ${timeout}ms`);
}

async function savedTabs(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]"));
}

async function webviewUrl(page, tabId) {
  return page.evaluate((id) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    try { return webview?.getURL?.() || ""; } catch { return ""; }
  }, tabId);
}

async function webviewEvaluate(page, tabId, source) {
  return page.evaluate(async ({ id, script }) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    if (!webview?.executeJavaScript) throw new Error(`webview ${id} is not ready`);
    return webview.executeJavaScript(script, true);
  }, { id: tabId, script: source });
}

async function waitForWebviewUrl(page, tabId, expected) {
  await waitFor(async () => (await webviewUrl(page, tabId)) === expected);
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
  await waitForWebviewUrl(page, id, url);
  return id;
}

async function railState(page, tabId) {
  return page.evaluate((id) => {
    const rail = document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-bookmark`);
    if (!rail) return { present: false };
    const items = [...rail.querySelectorAll(".page-return-menu-item")].map((item) => ({
      text: item.querySelector(".page-return-menu-title")?.textContent || "",
      active: item.classList.contains("active")
    }));
    return {
      present: true,
      hidden: Boolean(rail.hidden),
      count: rail.querySelector(".page-return-count")?.textContent || "",
      menuOpen: Boolean(rail.querySelector(".page-return-menu") && !rail.querySelector(".page-return-menu").hidden),
      items
    };
  }, tabId);
}

async function openRailMenu(page, tabId) {
  await page.evaluate((id) => {
    document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-history-toggle`)?.click();
  }, tabId);
}

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      const requestUrl = String(req.url || "/");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      if (requestUrl.startsWith("/home")) {
        res.end(`<!doctype html><html><head><title>Home</title></head><body>
          <script>
            document.cookie = "sid=e2e-cookie; Path=/";
            window.__marker = "alive";
            window.openDetail = () => window.open("/detail", "_blank");
          </script>
          <button id="open-detail" type="button" onclick="window.openDetail()">Open detail</button>
          <a id="open-report" href="/report" target="_blank">Open report</a>
        </body></html>`);
        return;
      }
      if (requestUrl.startsWith("/report")) {
        res.end(`<!doctype html><html><head><title>Report</title></head><body><main style="height:2000px">Report page</main></body></html>`);
        return;
      }
      res.end(`<!doctype html><html><head><title>Detail</title></head><body><main style="height:2000px">Detail page</main></body></html>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const homeUrl = `http://127.0.0.1:${port}/home`;
    const reportUrl = `http://127.0.0.1:${port}/report`;

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    let page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);

    const homeTab = await createTab(page, "Home Tab", homeUrl);
    await page.evaluate((id) => activateTab(id), homeTab);

    // 1. target=_blank opens a NEW workbench web tab and activates it
    await webviewEvaluate(page, homeTab, "document.querySelector('#open-report')?.click(), true");
    await waitFor(async () => (await savedTabs(page)).length === 2);
    const afterOpen = await savedTabs(page);
    const reportTab = afterOpen.find((tab) => tab.id !== homeTab);
    await waitForWebviewUrl(page, reportTab.id, reportUrl);
    const reportActive = await page.evaluate((id) => {
      const viewport = document.querySelector(`.tab-viewport[data-id="${id}"]`);
      return Boolean(viewport?.classList.contains("active"));
    }, reportTab.id);
    record("页面里打开新页面时新建并切换到新的工作台标签", reportTab.url === reportUrl && reportActive);

    // 2. the opener tab is untouched and was not reloaded
    const homeMarker = await webviewEvaluate(page, homeTab, "window.__marker");
    record("原标签保持不变且未被重新加载", (await webviewUrl(page, homeTab)) === homeUrl && homeMarker === "alive");

    // 3. the new tab inherited the opener tab's cookies
    const carriedCookie = await webviewEvaluate(page, reportTab.id, "document.cookie");
    record("新标签继承发起页的登录态 Cookie", String(carriedCookie).includes("sid=e2e-cookie"));

    // 4. page title becomes the rail / tab label
    await waitFor(async () => (await savedTabs(page)).find((tab) => tab.id === reportTab.id)?.name === "Report");
    record("新标签名称被页面标题回填", true);

    // 5. opening the same URL again activates the existing tab
    await page.evaluate((id) => activateTab(id), homeTab);
    await webviewEvaluate(page, homeTab, "document.querySelector('#open-report')?.click(), true");
    await page.waitForTimeout(600);
    const afterSecondOpen = await savedTabs(page);
    const reportActiveAgain = await page.evaluate((id) => Boolean(document.querySelector(`.tab-viewport[data-id="${id}"]`)?.classList.contains("active")), reportTab.id);
    record("同一 URL 再次打开时切换到已有标签而不是重复新建", afterSecondOpen.length === 2 && reportActiveAgain);

    // 6. the rail mirrors the open web tabs
    const mirror = await railState(page, reportTab.id);
    record("页面标签栏镜像打开中的网页标签",
      !mirror.hidden
      && mirror.count === "2"
      && mirror.items.length === 2
      && mirror.items[0].text === "Home Tab"
      && mirror.items[1].text === "Report"
      && mirror.items[1].active === true);

    // 7. clicking a rail entry switches to that tab
    await page.evaluate((id) => {
      document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-menu-item .page-return-menu-open`)?.click();
    }, reportTab.id);
    const homeActive = await page.evaluate((id) => Boolean(document.querySelector(`.tab-viewport[data-id="${id}"]`)?.classList.contains("active")), homeTab);
    record("点页面标签栏条目切换到对应标签", homeActive);

    // 8. the rail × closes that tab
    await page.evaluate((id) => {
      document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-menu-item .page-return-menu-remove`)?.click();
    }, homeTab);
    await waitFor(async () => (await savedTabs(page)).length === 1);
    await page.evaluate((id) => activateTab(id), homeTab);
    const railAfterClose = await railState(page, homeTab);
    record("页面标签栏的 × 关闭对应标签", railAfterClose.hidden === true);

    // 9. outside click closes the popup
    await webviewEvaluate(page, homeTab, "document.querySelector('#open-report')?.click(), true");
    await waitFor(async () => (await savedTabs(page)).length === 2);
    const reopenedTabId = (await savedTabs(page)).find((tab) => tab.id !== homeTab).id;
    await waitForWebviewUrl(page, reopenedTabId, reportUrl);
    await openRailMenu(page, reopenedTabId);
    await waitFor(async () => (await railState(page, reopenedTabId)).menuOpen === true);
    await page.locator("header.brand").click();
    await waitFor(async () => (await railState(page, reopenedTabId)).menuOpen === false);
    record("点击工作台其他区域时弹层自动关闭", true);

    // 10. Escape closes the popup
    await openRailMenu(page, reopenedTabId);
    await waitFor(async () => (await railState(page, reopenedTabId)).menuOpen === true);
    await page.keyboard.press("Escape");
    await waitFor(async () => (await railState(page, reopenedTabId)).menuOpen === false);
    record("按 Esc 关闭弹层", true);

    // 11. clicking inside the web page closes the popup
    await openRailMenu(page, reopenedTabId);
    await waitFor(async () => (await railState(page, reopenedTabId)).menuOpen === true);
    const box = await page.locator(`.tab-viewport[data-id="${reopenedTabId}"] .tab-webview`).boundingBox();
    await page.mouse.click(box.x + box.width - 80, box.y + box.height / 2);
    await waitFor(async () => (await railState(page, reopenedTabId)).menuOpen === false);
    record("点击网页内容时弹层自动关闭", true);

    // 12. the merged checkbox: only one option remains and new web tabs default to checked
    await page.evaluate((id) => openTabDialog(tabs.find((tab) => tab.id === id)), reopenedTabId);
    const dialogState = await page.evaluate(() => ({
      visibleBoxExists: Boolean(document.querySelector("#tab-return-bookmark-visible")),
      enabledChecked: Boolean(document.querySelector("#tab-return-bookmark-enabled")?.checked)
    }));
    await page.evaluate(() => document.querySelector("#tab-dialog")?.close());
    record("页面标签只有一个开关且新标签默认勾选", dialogState.visibleBoxExists === false && dialogState.enabledChecked === true);

    // 13. unchecking hides the rail; re-checking restores it
    await page.evaluate((id) => openTabDialog(tabs.find((tab) => tab.id === id)), reopenedTabId);
    await page.locator("#tab-return-bookmark-enabled").uncheck();
    await page.locator('#tab-form button[type="submit"]').click();
    await page.evaluate((id) => activateTab(id), reopenedTabId);
    await waitFor(async () => (await railState(page, reopenedTabId)).hidden === true);
    record("取消勾选后页面标签栏隐藏", true);
    await page.evaluate((id) => openTabDialog(tabs.find((tab) => tab.id === id)), reopenedTabId);
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator('#tab-form button[type="submit"]').click();
    await page.evaluate((id) => activateTab(id), reopenedTabId);
    await waitFor(async () => (await railState(page, reopenedTabId)).hidden === false);
    record("重新勾选后页面标签栏恢复", true);

    // 14. restart keeps the inherited session cookie on the new tab
    await app.close().catch(() => {});
    app = null;
    await new Promise((resolve) => setTimeout(resolve, 500));
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);
    await page.evaluate((id) => activateTab(id), reopenedTabId);
    await waitForWebviewUrl(page, reopenedTabId, reportUrl);
    const afterRestart = await webviewEvaluate(page, reopenedTabId, "document.cookie");
    record("重启后新标签仍保留继承的会话 Cookie", String(afterRestart).includes("sid=e2e-cookie"));
  } catch (error) {
    record("page tabs E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Page tabs E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
```

- [ ] **Step 2: 删旧 E2E、改 window-open-self 断言**

Run: `rm tests/page-return-bookmark.e2e.js`

`tests/window-open-self.e2e.js`：把 74-84 行的等待/断言块替换为：

```js
    const afterOpen = await page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]"));
    const detailTab = afterOpen.find((tab) => tab.url === expected);
    await waitForPageCondition(page, ({ id, expected }) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      if (!tab || tab.url !== expected) return false;
      const viewport = document.querySelector(`.tab-viewport[data-id="${id}"]`);
      return Boolean(viewport?.classList.contains("active"))
        && document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-bookmark`);
    }, { id: detailTab?.id || "", expected: detailUrl }, 15000);
    console.log("[PASS] qiankun COURSE_HOME event opens a new workbench web tab");
```

其中 `detailUrl` 变量按文件现有变量名对应（该测试已有 `homeUrl` / `detailUrl`）。原第 81-83 行的 `lastVisitedUrl` / `lastSessionUrl` / `returnBookmarkUrl` 断言全部删除（这些字段已不存在）。

- [ ] **Step 3: `tests/session-restore-replay.e2e.js`**

第 97 行改为：

```js
      return tab?.lastSessionUrl === expected;
```

- [ ] **Step 4: `package.json` 的 test:e2e 列表**

把 `node tests/page-return-bookmark.e2e.js` 替换为 `node tests/page-tabs.e2e.js`。

- [ ] **Step 5: 运行新 E2E**

Run: `node tests/page-tabs.e2e.js 2>&1 | tail -22`
Expected: `Total 14, passed 14, failed 0`（若个别断言失败，先修实现再重跑，不允许放宽容差）。

Run: `node tests/window-open-self.e2e.js 2>&1 | tail -5`
Expected: `[PASS] qiankun COURSE_HOME event opens a new workbench web tab`。

Run: `node tests/session-restore-replay.e2e.js 2>&1 | tail -5`
Expected: 通过。

---

### Task 10: 回归验证

**Files:** 无（只运行）

- [ ] **Step 1: 静态 + 单测**

Run: `npm run check && npm test 2>&1 | tail -12`
Expected: `# fail 0`；`# pass` 数量与 Task 1 基线相比只按删除/新增的测试条数变化。

- [ ] **Step 2: 安全回归（手册 §7 要求）**

Run: `node tests/security-http.e2e.js 2>&1 | tail -8`
Expected: 全通过。

Run: `node --test tests/security-v34-regression.test.js tests/adversarial-regression.test.js tests/adversarial-fix-regression.test.js 2>&1 | tail -8`
Expected: `# fail 0`。

- [ ] **Step 3: 会话隔离不回归**

Run: `node tests/tab-session-isolation.e2e.js 2>&1 | tail -6 && node tests/tab-session-migration.e2e.js 2>&1 | tail -6`
Expected: 两个测试全通过（手动新建标签仍为独立空存储）。

- [ ] **Step 4: 全量 E2E**

Run: `npm run test:e2e 2>&1 | tail -30`
Expected: 全通过。

---

### Task 11: 文档同步

**Files:**
- Modify: `README.md:36`、`docs/PROJECT_HANDBOOK.md`（§3 网页页面标签行为、§7 安全边界、§11 变更记录）、`regression-checklist.md:54`

- [ ] **Step 1: README**

`README.md:36` 改为（新页面→新标签、rail=镜像、单开关、Cookie 继承）：

```markdown
- 在线网页/本地 Web 标签的「页面标签」像浏览器一样工作：网页里新开页面（`window.open` / `target=_blank`）会自动新建并切换到新的工作台标签，原页面保持不动；新标签继承发起页的登录态。网页左侧的页面标签栏实时列出发起/打开中的所有网页标签（点=切换、×=关闭），开关在标签设置里的「在网页左侧显示页面标签」（新标签默认勾选）。
```

- [ ] **Step 2: PROJECT_HANDBOOK §3**

`### 网页页面标签行为` 小节正文改为：

```markdown
- 网页里 `window.open` / `target=_blank` 新开页面时，主进程拒绝创建子窗口，把归一化后的 URL 通过 `webview:new-page` 通知渲染层；渲染层新建一个工作台网页标签并切换过去，原标签不跳转、不重载。`disposition === "background-tab"` 时只新建不切换。
- 同一 URL（含标签的 `lastSessionUrl`）已在某个网页标签打开时，改为切换到该标签，不重复新建。
- 新标签创建时由主进程执行一次 `tab:session-adopt-cookies`：把发起页分区（`persist:personal-workbench-tab-<hash>`）的 Cookie 复制到新标签分区（目标分区必须为空；只记录复制数量），新标签的首个请求即带登录态；会话 Cookie 会经既有加密快照在重启后恢复。手动新建标签不复制，保持空存储隔离。
- 网页左侧页面标签栏是「打开中的网页标签」的实时镜像：顺序与左侧一致，当前标签高亮，点条目切换标签，× 关闭该标签；仅当该标签开启页面标签且打开的网页标签 ≥2 时显示。
- 页面标签只有一个开关「在网页左侧显示页面标签」：新网页标签默认勾选；网页内点 × 会取消勾选，回到标签设置重新勾选即恢复。
- 「已打开的页面」弹层点击工作台其他区域、按 Esc、或点击网页内容（主进程 `webview:user-input` 通知）都会自动关闭。
```

- [ ] **Step 3: PROJECT_HANDBOOK §7 安全边界新增两条**

```markdown
- 新网页标签继承 Cookie 只在主进程执行：渲染层只能提交来源/目标两个标签 ID，两个会话都必须已准备、目标分区必须为空（防跳用），逐条 best-effort 写入并只记录复制数量，不回传任何 Cookie 值，也不在日志中记录 URL 或 Cookie 内容。
- 网页用户输入通知（`webview:user-input`）是主进程到渲染层的单向只读事件，来源为 guest webContents 的 `input-event`（仅 `mouseDown` / `keyDown` / `touchStart`），payload 只有 `webContentsId`，不携带页面数据。
```

- [ ] **Step 4: PROJECT_HANDBOOK §11 变更记录新增一行**

在表格追加（不改历史行）：

```markdown
| 2026-09-17 | 页面标签浏览器化：网页新开页面自动新建工作台网页标签并继承发起页 Cookie；页面标签栏改为打开中标签的实时镜像（点=切换、×=关闭）；两个复选项合并为一个「在网页左侧显示页面标签」（新标签默认勾选）；弹层支持外点/Esc/点网页关闭；删除 pageTabs 历史与导航意图机制（`tests/page-tabs.e2e.js`） |
```

- [ ] **Step 5: regression-checklist.md**

第 54 行改为：

```markdown
- [x] 隔离网页回归：`window.open` / `target=_blank` 新建并切换到工作台网页标签、原标签不重载、新标签继承发起页 Cookie、同 URL 不重复建、页面标签栏镜像（点=切换、×=关闭）、弹层外点/Esc/点网页关闭、单开关与默认勾选（`tests/page-tabs.e2e.js`，14 项断言）。
```

- [ ] **Step 6: 收尾检查（不提交）**

Run: `git status --short | head -20`
Expected: 只包含本次计划涉及的文件；确认**没有** `tasks/weekly_tasks.json`、`temp/`、用户数据被改动。**不执行** `git add` / `git commit`。

---

## Self-Review 结论

- **Spec 覆盖**：3.1→Task 7；3.2→Task 2/3/7；3.3→Task 6；3.4→Task 8；3.5→Task 2/3/6；3.6→Task 5/7；3.7→Task 4/5；安全边界→Task 2/10；测试与验收→Task 4/9/10；文档→Task 11。
- **占位符**：无 TBD/TODO；每个改动步骤都带完整代码或精确替换串。
- **命名一致性**：`planWebTabOpen` / `webTabDisplayTitle` / `closePageReturnMenus` / `isPageReturnMenuOpen` / `refreshVisiblePageTabRails` / `closeWorkbenchTab` / `handleWebviewNewPage` / `tabIdForWebContents` / `adoptTabSessionCookies` 在测试、renderer、main、preload 中名称一致；`refreshReturnBookmarkControl(tab, rail)` 新签名在 Task 6/8 内所有调用点同步。
