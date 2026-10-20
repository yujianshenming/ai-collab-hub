# 页面标签浏览器化改造（新页面=新标签、镜像栏、单开关、弹层外点关闭）

Written against: 分支 `codex/personal-workbench-redesign`，工作台 `personal-workbench/`。

用户反馈（附截图）：「工作台的页面标签有问题，我希望可以像正常的浏览器一样，正常的浏览器什么时候多一个页面，它就多一个页面标签，还有就是现在我必须点击这个侧边栏上的按钮我才可以隐藏，我希望打开了之后，我点击其他地方它会自动隐藏，然后现在两个是不是一样的？？」

用户已确认的决策：

- 「像正常浏览器一样」= **自动新建网页标签页**：网页里新开页面（`window.open` / `target=_blank`）时，工作台新建一个网页标签并切换过去；原页面保持不动、切回不重载。
- 两个复选项 = **合并成一个**；新网页标签的「显示页面标签」默认勾选。

## 1. 目标与非目标

### 目标

- 网页里新开页面时自动新建网页标签页并切换；同一 URL 已打开时切到已有标签，不重复建。
- 新标签自动继承发起页所在标签的登录态（Cookie），避免落在登录页（per-tab 分区下的必要补充）。
- 网页左侧「页面标签」栏改为「当前打开网页标签」的实时镜像：点击=切换标签、×=关闭标签、当前项高亮、≥2 个网页标签时显示。
- 「已打开的页面」弹层支持点击其他位置 / Esc / 点击网页内容自动关闭。
- 两个复选项合并为一个「在网页左侧显示页面标签」；网页内 × 隐藏 = 取消勾选，回到标签编辑框重新勾选即恢复。
- 删除 pageTabs / return bookmark 历史机制（约 160 处引用）及其持久化字段。

### 非目标

- 不做「一个工作台标签内多个 webview」的标签内子标签页；镜像的是左侧工作台标签。
- 不支持真正的弹窗小窗口 / 指定尺寸窗口；主进程继续拒绝一切子窗口。
- 不做 rail 拖拽排序、中键关闭、右键菜单、favicon。
- 不做创建后的 Cookie 双向或持续同步；继承只在新标签创建时发生一次。
- 不迁移旧 `pageTabs` 数据；旧字段读取时忽略，不改写用户 localStorage。
- 不改 `tab-sessions.js` 的 per-tab 分区策略；手动新建标签（标签对话框）不继承 Cookie，保持既有隔离语义。

## 2. 现状与问题根因

### 2.1 新页面被当前 webview 劫持，看起来「没有多标签」

`main.js` 的 `setWindowOpenHandler`（main.js:5121-5143）拒绝子窗口、归一化 URL 后发送 `webview:new-page {webContentsId,url,disposition}`。渲染层 `onWebviewNewPage`（renderer.js:9721-9735）收到后：

```js
rememberPendingNewPage(id, url);
document.querySelectorAll(".tab-webview").forEach((webview) => {
  if (Number(webview.getWebContentsId?.()) !== id) return;
  markWebviewNavigationIntent(webview, "new-page");
  webview.loadURL(url);   // ← 同一个 webview 里直接跳走
});
```

原页面被新页面顶掉，工作台标签数量不变。用户点课程详情后原页面消失，这不是浏览器的行为。

### 2.2 「页面标签」栏是自维护历史，且依赖两个开关

- 每个网页标签 opt-in：`returnBookmarkEnabled`（默认关）+ `returnBookmarkHidden`（网页内 × 关闭）；显示条件 `enabled && !hidden && 条目数 ≥ 2`。
- 只有 `window.open` / `target=_blank` 会追加条目（`nextReturnBookmarkState` 的 `new-page` 分支）；页内跳转 / 刷新 / 后退都覆盖当前条目；条目持久化在 `tab.pageTabs` 等字段。
- 条目标题来自 `pageTabs[].title`，与左侧工作台标签的名字是两套数据，`登录中心 ×3` 这类重复就此产生。
- 弹层只有条目点击时会关闭（`createPageReturnBookmark` 内的 `closeReturnBookmarkMenu` 仅被 `rail._navigateReturnBookmark` / `rail._removeReturnBookmark` 调用），没有外点关闭 / Esc；点击网页内容不会在宿主 DOM 派发事件，因此没有任何机制能感知。

### 2.3 两个复选项的真实语义（回答用户疑问）

- 「侧边显示页面标签」= 总开关（`returnBookmarkEnabled`，默认未勾选；未勾选时第二项被 `syncTabReturnBookmarkForm` 置灰）。
- 「显示页面标签」= 当前未被网页内 × 隐藏（`returnBookmarkHidden=false`）。

二者不是同一个东西，但对用户是重复且反直觉的，合并为一个。

### 2.4 per-tab 会话分区带来的约束

`tab-sessions.js` 为每个网页标签创建独立分区 `persist:personal-workbench-tab-<sha256(tabId)>`，会话 Cookie 另有加密快照（`session-cookies.bin`，`safeStorage` 加密）。新标签 = 全新分区 = 平台未登录；若直接加载课程页会跳登录页。因此新标签必须复制发起页分区的 Cookie（见 3.2）。

## 3. 设计

### 3.1 新页面 = 新网页标签页

主进程职责不变：仍拒绝子窗口、仍做 URL 归一化、仍发送 `webview:new-page {webContentsId,url,disposition}`。渲染层 `onWebviewNewPage` 重写：

1. 用 `webview.getWebContentsId()` 匹配到来源 webview，再从其 viewport 的 `data-id` 得到来源 tab id。
2. `url = normalizeWorkbenchWebviewUrl(payload.url)`；无效则忽略（与现状一致，保留 teacher-shell 归一化）。
3. 纯函数决策 `planWebTabOpen(tabs, url)`：
   - 已有网页标签（`type === "web"`）的 `url` 或 `lastSessionUrl` 与目标相同 → `{ action: "activate", tabId }`；
   - 否则 → `{ action: "create", url, name: readableWebTabTitle(url) }`；
   - URL 无可加载形式 → `{ action: "ignore" }`。
4. `activate`：必要时 `prepareOneRendererTabSession`，然后 `activateTab(tabId)`。
5. `create`：
   - `newTab = { id: createStableTabId("tab"), name, type: "web", url, returnBookmarkEnabled: true }`；
   - `await prepareOneRendererTabSession(newTab)`（失败则 toast，与 `activateOrCreateTab` 一致）；
   - `await window.workbench.adoptTabSessionCookies(sourceTabId, newTab.id)`（best-effort，失败不阻断）；
   - `tabs.push` + `saveTabs()` + `renderTabs()`；`disposition === "background-tab"` 时不激活，否则 `activateTab(newTab.id)`。
6. 初始名称用 `readableWebTabTitle(url)`（URL-like），页面标题到达后由既有 `updateWebTabNameFromPage` / `resolveWebTabName` 替换为真实标题；rail 项名称因此显示「Detail」而不是 URL。

顺序保证：Cookie 复制先于 webview 创建（webview 在 `activateTab` → `createTabViewport` 时才建），新标签的首个请求就带登录态。

原标签完全不动：不 `loadURL`、不写导航意图、不写任何历史字段。

### 3.2 新标签继承发起页登录态（一次性 Cookie 复制）

新增 IPC `tab:session-adopt-cookies`（main.js）：

- 入参 `{ sourceTabId, targetTabId }`；调用者必须是主窗口 `webContents`（与 `tab:session-*` 同门控）。
- 校验：两个 id 经 `tabSessions.normalizeTabId`；两者都有已准备的会话（`tabSessionStates` 有 `session`）；`source !== target`；**目标分区当前必须没有任何 Cookie**（防止借该 IPC 覆盖/跳进别的标签会话）。
- 复制：`source.session.cookies.get({})` 全量（含 httpOnly；沿用 `normalizeCookieForRestore` 保持 hostOnly 语义）→ 逐条 `target.session.cookies.set()`，逐条 try/catch；返回 `{ ok, copied }`（只记数量）。
- 日志只记录数量与两个 tab id；不落 Cookie 值与 URL。
- 目标会话已由 `initializeTabSession` 挂上 `cookies.on("changed")` 监听，复制写入会走既有 `queueTabSessionCookiePersist`，会话 Cookie 自动进入该标签的加密快照，重启后仍在。
- `preload.js` 暴露 `adoptTabSessionCookies(sourceTabId, targetTabId)`。
- `tests/tab-session-isolation.e2e.js:158`「新标签空存储」断言不受影响（手动新建不复制）。

### 3.3 「页面标签」栏 = 打开中的网页标签实时镜像

- 数据源：全局 `tabs` 中 `type === "web"` 的标签，顺序与左侧一致。
- 显示条件：`tab.returnBookmarkEnabled && 网页标签数 ≥ 2`（rail 仍随 webview 创建，可见性由刷新函数计算）。
- 项目：标题 = 工作台标签名（`resolveWebTabName` 已维护）；当前标签高亮；点击 = `activateTab`（必要时先 prepare）；每项 × = 关闭该标签。
- 计数徽标 = 打开中的网页标签数（>9 显示 `9+`，沿用）。
- 刷新时机：`renderTabs` / `activateTab` / 关闭标签 / 页面标题更新，统一走 `refreshVisiblePageTabRails()`（遍历 viewport 重刷 rail）。
- 关闭逻辑从 `#delete-tab-button` 处理器（renderer.js:10291-10314）提取为 `closeWorkbenchTab(id)` 供按钮与 rail × 共用：rightSplit/bottomSplit 清理、`runTabCleanup`、移除 viewport、`activeTabId` 兜底（`tabs[0].id`）、`saveTabs`、`renderTabs`；保留 `tabs.length === 1` 守卫。
- 弹层标题保持「已打开的页面」，与用户截图一致。

### 3.4 合并为一个复选项

- `index.html`：删除第二个 label（`#tab-return-bookmark-visible`）；第一项文案改为「在网页左侧显示页面标签」，small 说明改为「像浏览器标签一样列在网页左侧。网页里新开页面会自动新增；点网页里的 × 隐藏，回到这里重新勾选可恢复。」
- `renderer.js`：删除 `syncTabReturnBookmarkForm` 的禁用联动与 `returnBookmarkHidden` 的全部读写；标签表单保存只写 `data.returnBookmarkEnabled`；dialog 填充时编辑已有标签保持其已存值，新建（含页面内自动新建）默认勾选。
- 网页内 × 按钮 = `tab.returnBookmarkEnabled = false` + `saveTabs()` + 刷新 rail（等价「取消勾选」）；在标签编辑框重新勾选即恢复。

### 3.5 弹层自动关闭

- 宿主 DOM 外点：扩展全局 click 处理器（renderer.js:10846 的 `composedPath` 模式）——任一 `.page-return-menu.open` 不在路径内且不属于其 rail 触发按钮 → 关闭。
- Esc：全局 `keydown` 关闭所有打开的 rail 弹层。
- 点进网页内容：点击 guest 页面不会在宿主 DOM 派发事件，`WebviewTag` 也无 DOM `focus` 事件（electron.d.ts 的 WebviewTag 事件列表已核对）。改为主进程 `registerWebviewContents`（main.js:1959）增加 `contents.on("focus")` → `sendToRenderer("webview:focus", { webContentsId })` → `preload.js` 暴露 `onWebviewFocus` → 渲染层关闭所有打开的 rail 弹层。

  > 实现偏差（2026-09-17 执行时修正）：Electron 里同一窗口的**每个** webContents（宿主与所有 guest）都恒报 `isFocused() === true`，点击在宿主与 guest 之间切换时不产生任何 `focus`/`blur` 事件（探针实测）。最终改用 guest webContents 的 `input-event`（仅 `mouseDown` / `keyDown` / `touchStart`）→ `sendToRenderer("webview:user-input", { webContentsId })` → `preload.js` 的 `onWebviewUserInput` → 渲染层关闭所有打开的 rail 弹层。
- 切换标签 / rail 重渲染时弹层自然消失（innerHTML 重建）。

### 3.6 删除清单（页签历史机制）

删除 renderer.js 中：`nextReturnBookmarkState`、`swapReturnBookmarkState`、`removeReturnBookmarkHistoryEntry`、`clearReturnBookmarkHistory`、`normalizePageTabEntries`、`pageTabDisplayTitle`、`choosePageTabTitle`、`normalizeReturnBookmarkEntries`、`normalizeReturnBookmarkHistory`、`writeReturnBookmarkHistory`、`writePageTabs`、`recordReturnBookmarkNavigation`、`rememberPendingNewPage`、`consumePendingNewPage`、`markWebviewNavigationIntent`、`takeWebviewNavigationIntent`、`markWebviewReload`、`clearWebviewReload`、`isWebviewReloading` 及集合 `webviewNavigationIntents` / `pendingNewPages` / `webviewReloads`（已核对：这三套集合只被历史记录块消费——`takeWebviewNavigationIntent` / `isWebviewReloading` 仅在 `handleMainFrameNavigation` 的记录分支内使用，其余 `mark*` 调用点 1652/1768/1803/4577/10058-10099/10112 全部只服务该分支）；tab 字段 `pageTabs`、`returnBookmarkHistory`、`returnBookmarkUrl`、`returnBookmarkTitle`、`lastVisitedUrl`、`lastVisitedTitle`、`returnBookmarkHidden`；`handleMainFrameNavigation` 里的 `if (tab.returnBookmarkEnabled) {...}` 记录块；诊断日志中 `normalizeReturnBookmarkEntries(...).length` 改为网页标签数。

保留：`normalizeReturnBookmarkUrl`、`returnBookmarkUrlKey` / `sameReturnBookmarkUrl`、`normalizeReturnBookmarkTitle`、`isUrlLikeWebTabName`、`readableWebTabTitle`、`resolveWebTabName`、`lastSessionUrl` / `rememberTabSessionUrl`、`createStableTabId`、`buildInitialWebviewLoad`（`savedUrl` 去掉 `lastVisitedUrl` 兜底）、`resolveBackNavigation`（native → `tab.url`）、`normalizeKnownPlatformTab`（字段循环缩短为 `url` / `lastSessionUrl`）。内部函数名不强制改词（避免无谓 diff）；本次只改测试文件名与用户可见文案。

新增纯函数：`planWebTabOpen(tabs, url)`。

### 3.7 纯函数块标记（vm 测试依赖）

- 起始注释改为：`// ============ 网页标签（纯函数，供渲染层与测试共用） ============`
- 结束标记改为：`window.planWebTabOpen = planWebTabOpen;`（块内最后一个导出）
- `tests/page-tabs.test.js` 按新标记加载。

注：`tests/page-return-bookmark.test.js` 是目前唯一通过 vm 加载该块的测试文件，重写为 `tests/page-tabs.test.js` 时按新标记加载；其他测试不引用块内符号。

## 4. 安全边界

- 主进程仍拒绝一切子窗口（`setWindowOpenHandler` 保持 deny）；新能力只是「在受信任工作台窗口里新开一个标签并切换」。
- Cookie 复制只发生在主进程；renderer 只能提交两个 tab id；目标分区必须为空；逐条 best-effort；日志只记数量；不提供任何把 Cookie 值回传 renderer 的通道。
- `webview:user-input` 为单向只读通知，payload 仅 `webContentsId`（该 id 已通过既有事件暴露给 renderer，无新增信息面）。
- 不新增网络端口 / HTTP 路由；不扩大扩展权限；不触碰 Token 注入边界。
- 手册 §7 新增两条 bullet（Cookie 继承、网页用户输入通知）；按手册要求执行静态安全回归（`npm test` 中的 `security-v34-regression` / `adversarial-*`）与 HTTP 安全 E2E（`tests/security-http.e2e.js`），并记录结果。

## 5. 测试与验收

### 单元

`tests/page-return-bookmark.test.js` → `tests/page-tabs.test.js`（重写）：

- 保留：`normalizeReturnBookmarkUrl` 白名单（javascript:/无 scheme/无空格）、`resolveWebTabName` 系列（不覆盖自定义名、URL-like 名解析为页面标题）。
- 新增 `planWebTabOpen`：空列表 → create；同 URL（`url` 或 `lastSessionUrl` 命中）→ activate；无效 URL → ignore；create 名称 = `readableWebTabTitle(url)`。

### E2E（隔离 userData，真 Electron + 本地 fixture）

`tests/page-return-bookmark.e2e.js` → `tests/page-tabs.e2e.js`（重写）：

1. fixture `/home` 含 `target=_blank` 链接与 `window.open` 按钮，`/detail` 页面标题 `Detail`。
2. 点新开 → 工作台标签数 +1、新标签激活、URL = detail URL、rail 项名为 `Detail`。
3. 原标签 URL 不变；切回后页面内标记（`window.__marker`）仍在，证明未重载。
4. Cookie 继承：`/home` 内设置 `document.cookie` 后新开 → 新标签 `document.cookie` 含该值。
5. rail 镜像：两个网页标签 → rail 两项、当前高亮；点第二项切换；× 关闭该标签（数量 -1、rail 同步）。
6. 同 URL 再开 → 不新增（数量不变，切到已有标签）。
7. 弹层：点宿主其他区域关闭 / 按 Esc 关闭 / 点进网页内容关闭。
8. 复选项：新网页标签默认勾选；取消勾选 → rail 消失；编辑框重新勾选 → rail 恢复（仍 ≥2 个网页标签）。
9. （强断言）重启应用后：新标签仍保留继承的会话 Cookie（验证加密快照链路）。

其他测试改动：

- `tests/window-open-self.e2e.js` 改写：qiankun COURSE_HOME → `window.open` → 断言新建并激活工作台标签、原标签 `lastSessionUrl` 不变（去掉 `returnBookmarkUrl` / `lastVisitedUrl` 断言）；[PASS] 文案改为「qiankun COURSE_HOME 事件新建网页标签」。
- `tests/session-restore-replay.e2e.js:97` 去掉 `lastVisitedUrl` 断言。
- `tests/webview-route-normalization.e2e.js:35` 的 `returnBookmarkEnabled:false` 字段保留即可（无影响）。
- `tests/tab-session-isolation.e2e.js`、`tests/tab-session-migration.e2e.js` 不改且必须继续通过（隔离保证）。
- `package.json` 的 `test` / `test:e2e` 显式文件列表同步改名。

### 命令与门槛

```powershell
npm run check
npm test                                   # 基线 497 pass；重写后数量变化，0 fail
node tests/page-tabs.e2e.js
node tests/window-open-self.e2e.js
node tests/session-restore-replay.e2e.js
node tests/security-http.e2e.js            # 手册 §7 要求的 HTTP 安全 E2E
npm run test:e2e                           # 全量
```

### 文档同步

- `README.md:36` 改写（新页面自动新建标签、rail = 镜像、单开关）。
- `docs/PROJECT_HANDBOOK.md` §3「网页页面标签行为」（约 100-122 行）重写；§7 增两条 bullet；§11 变更记录新增一行（保留历史行不动）。
- `regression-checklist.md:54` 重写为 page-tabs 断言与文件名。
- 不提交（改由用户验收后决定）。

## 6. 影响面（文件清单）

| 文件 | 改动 |
| --- | --- |
| `renderer.js` | 主改造：`onWebviewNewPage` 重写、rail 镜像、`planWebTabOpen`、`closeWorkbenchTab` 提取、删除历史机制、外点/Esc/点网页输入关闭 |
| `index.html` | 删第二个复选项、改文案 |
| `style.css` | 无需新增（rail / 菜单 / 计数样式沿用） |
| `main.js` | `tab:session-adopt-cookies` IPC、`webview:user-input` 通知 |
| `preload.js` | `adoptTabSessionCookies`、`onWebviewUserInput` |
| `tests/` | `page-return-bookmark.*` 改名重写为 `page-tabs.*`；`window-open-self.e2e.js` 改写；`session-restore-replay.e2e.js` 微调 |
| `package.json` | 测试文件列表改名 |
| `README.md` / `docs/PROJECT_HANDBOOK.md` / `regression-checklist.md` | 行为与安全说明同步 |

## 7. 实施时需确认的点

- 旧 tab 数据中的 `returnBookmarkHidden` 与历史字段读取时直接忽略，不做清理写回。
- rail 的「×」关闭当前标签后，`activeTabId` 兜底沿用现有 `tabs[0].id` 行为（与标签对话框删除按钮一致，不改成"相邻标签"）。
