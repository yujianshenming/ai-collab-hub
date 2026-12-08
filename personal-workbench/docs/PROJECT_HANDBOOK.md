# Personal Workbench 项目手册

> 这是 `personal-workbench` 的当前事实主文档。它描述产品边界、功能、架构、数据、测试、版本状态和维护规则。规格书、审查报告与交接文档可以补充历史背景，但与本手册冲突时，必须先核对代码和测试，再更新本手册。

- 最后更新：2026-10-13
- 项目类型：Windows Electron 桌面应用
- 代码入口：`main.js`、`preload.js`、`renderer.js`
- 当前工作分支：`codex/personal-workbench-redesign`
- 上一稳定基线：`personal-workbench-stable-2026-07-16`
- 本次检查点：2026-09-14，在上述基线之上继续修复图片型 DOCX 的 OCR 题号与图片归属：过滤科学计数法/公式伪题号、恢复“如题…图”内联题号，按逐图片 OCR 片段把全部媒体资产归入题目，并将 OCR-only 题干中的图片回写为真实 HTTPS URL；OCR 默认缓存不再污染源码目录。针对大文档评分生成增加快速路径（3 题批次、默认 2 路并发、45 秒请求上限、输入长度上限、轻微 rubric 自动平衡与本地保底），超时/连接失败不会再被误判为格式异常拆批，连续两批网络失败会熔断剩余请求，避免模型网关波动拖垮整单；题卷现在支持 `full`、`questions-only` 和 `document-rubric` 三种内容模式，后两者不调用评分标准模型，`document-rubric` 直接校验并写入规范文档中的完整评分细则；评分标准仍按题型生成结构化 `rubric`，默认模型为 `gpt-5.6-luna`。视图内留空批阅名称会使用所选文件的原始文件名，留空批阅描述会生成本地确定性说明，已选文件可移除/清空且不删除本地源文件。PDF 解析现将 Windows Canvas 作为显式运行依赖，在加载 pdfjs 前补齐 `DOMMatrix`/`ImageData`/`Path2D`；独立启动器（已随 2026-10-12 界面原生化退役）校验 Node 版本和原生组件健康状态，残缺安装自动重装，不再以 `DOMMatrix is not defined` 失败。本轮还为网页查找/替换增加了“读取已复制角色”模式，并修复其批量状态机：从富文本剪贴板提取单个真实角色，准备→复核选区→单次原生 paste→有界等待→身份/位置验证；pending 不撤销、不进入下一处，重复角色、错位、目标编辑器失效和超时会停止并报告，批量每处重新扫描，应用内异步确认和收尾焦点恢复避免 webview 吞掉工作台输入。角色快照只驻留内存并在剪贴板变化、面板关闭、任务结束或窗口关闭时清理。真实平台写回仍需在已登录环境人工核对。

作业注入器本检查点还包含：视图内默认公司 LLM URL、加密 API Key 设置/连通性测试与清除；完整评分模式输出“参考答案/得分点/扣分点/批阅说明”结构，并可下载样例 Markdown 供后续 `document-rubric` 直注。

## 1. 新成员 / 新模型先读什么

按以下顺序建立上下文：

1. 本文件：了解当前系统，而不是只看历史计划。
2. `personal-workbench/README.md`：了解启动方式和用户可见功能。
3. `personal-workbench/package.json`：了解脚本、依赖和打包入口。
4. `personal-workbench/regression-checklist.md`：了解已修复缺陷、仍需人工验证的风险和验收标准。
5. 与当前任务直接相关的代码和测试；不要为了“熟悉项目”一次性阅读整个 `renderer.js` 或 `main.js`。
6. `docs/NEXT_PHASE_DEVELOPMENT_PLAN_2026-07-28.md`：执行任务中心 AI、公司模型网关、AI 助手或性能重构时阅读。
7. 根目录的 `personal-workbench-roadmap.md`、`personal-workbench-automation-plan.md` 和 `decisions/`：只在需要旧路线图或历史决策时阅读。

### 日常启动（推荐）

Windows 用户日常打开工作台，使用桌面 **`打开个人工作台.vbs`**（本机路径通常为 `C:\Users\<用户名>\Desktop\打开个人工作台.vbs`）：

- 无常驻黑窗；启动脚本结束后工作台进程独立运行，关闭启动器不会关掉应用。
- 会先进入项目目录，再执行 `electron.exe .`，确保加载 `main.js`（不要只双击 `electron.exe`，否则只会看到 Electron 默认欢迎页）。
- 不写 `personal-workbench-launch.log`；不依赖桌面 `.cmd` / `.ps1` 启动器（已弃用，只保留 vbs）。
- 若上次异常退出导致“已在运行却打不开”，脚本会尝试清理 `%APPDATA%\personal-workbench\Singleton*` 锁文件。

脚本不在 Git 仓库内（属于本机桌面入口）；修改启动方式时必须同步本节与 `README.md`。

### 开发启动

```powershell
cd personal-workbench
npm install
npm start
```

Windows 下如果通过包装器启动导致 `node-pty` 报 `AttachConsole failed`，使用独立 Electron 进程：

```powershell
Start-Process .\node_modules\electron\dist\electron.exe -ArgumentList "." -WorkingDirectory (Get-Location)
```

## 2. 项目定位与边界

Personal Workbench 是一个“任务优先”的桌面工作台：把常驻网页、企业微信/平台页面、Chrome 扩展、终端、本地应用、任务文件和周报整理到一个 Electron 窗口中。

### 目标

- 保留网页登录态、表单状态和滚动位置。
- 用任务状态和文件夹把网页操作产生的文件归档到正确位置。
- 给能力训练类任务提供准备、测试、评估、报告和结束的可见流程。
- 用卡片舱和平台注入辅助重复填写，但不把外部平台完全自动化当作前提。
- 让工作结果可复盘：任务、文件、卡片复制状态和周报各自持久化。

### 非目标

- 不在工作台内实现企业微信或腾讯文档的服务端 API 集成；周报首版通过富文本剪贴板粘贴到企业微信文档。
- 不把用户本地任务数据、登录 Cookie、扩展路径或个人配置提交到 Git。
- 不把所有网页都当成可信来源；普通外网标签不能拿到工作台会话 Token。

## 3. 当前功能状态

| 模块 | 当前状态 | 入口 / 主要代码 |
|---|---|---|
| 常驻网页标签 | 已实现 | `renderer.js` 的固定外层入口、`tab.pages` / `tab.activePageId`、同入口多个常驻 webview 与分屏逻辑；页面标签栏仅列出所属入口的内部页，可单独隐藏，单入口按钮+数量角标，关单页保持弹层；未开启开关的入口 popup 原地覆盖、后退链含来源页；分屏开合走 `moveBefore` 原子移动，guest 不重载 |
| 本地 PowerShell 终端 | 已实现 | `main.js` 的 `node-pty` IPC、`renderer.js` 的 xterm |
| CLI / 桌面应用标签 | 已实现 | `main.js` 的 CLI PTY 与桌面进程管理 |
| 任务中心 | 已实现 | 专注/全部视图、疑似重复提示、任务卡、搜索筛选、归档、跨区拖拽改状态、完成时限、跨周清理 |
| 五步任务流水线 | 已实现 | `PIPELINE_STEPS`、任务舱、下载/报告事件 |
| 任务暂停、继续、子任务 | 已实现并有 E2E | `startTaskAutomation`、`pauseTaskAutomation`、`resumeTaskAutomation` |
| 任务筛选 / 搜索 / 归档 | 已实现 | `matchesTaskQuery`、`filterTasks`、任务中心 filter bar、卡片归档菜单 |
| 任务跨区拖拽 / 时限 / 周清理 | 已实现 | 三区拖拽改 status；`dueDate` 默认本周日；`purgeCompletedFromPreviousWeeks` |
| 文件总线 | 已实现 | 下载归档、上传注入、任务文件托盘（打开/定位/复制/重命名/裁切/删除）、图片裁切覆盖原图 |
| 任务产物徽章 | 已实现 | 任务卡对话/报告/卡片徽章；文件夹回扫；`taskArtifactsFromPathsAndFiles` |
| 报告到达系统通知 | 已实现 | 主进程 `Notification`（窗口未聚焦 + 活动任务 report 完成） |
| 指针拖拽收尾 | 已实现 | 标签拖/分屏拖在 blur、visibility、buttons=0 时强制结束；guest 页补发 mouseup |
| `cards.md` 卡片舱 | 已实现并有 E2E | `renderRailCards`、卡片字段复制和持久化；Markdown/TXT/DOC/DOCX/PDF 剧本经主进程模型网关生成后由用户确认写回，并保留有界生成历史 |
| Chrome 扩展兼容层 | 已实现，依赖真实扩展与登录态 | `preload-popup.js`、扩展兼容 IPC；Pro 自动对话另有页面早期 bridge 与受限 `PRO_WORKBENCH_V2_COMMAND`，主动连接固定 `cloudapi`，不伪造通用 tabs 消息 |
| 能力训练 Pro 扩展桥 | 已实现，依赖真实扩展与登录态 | `training-pro-autopilot-bridge.js`（renderer 作为网页标签 webview 的 preload 加载）、`workbench:extension-pro-command`/`-v2`；只接受 connect/send/poll/close 与固定 taskId，不开放任意脚本。**2026-10-23 更正**：原记的 `preload-training-pro.js` 已删除——它自 2026-09-11 引入起，在整个 git 历史中从未被任何 js/html 引用过（`git grep` 逐版本核验），唯一提及是 `package.json` 的 `check`（只做语法检查，不是使用）；实际加载的一直是 `training-pro-autopilot-bridge.js` 本身 |
| 平台字段试注入 | 预研 / 辅助能力 | `platformFieldMap`、`platform:test-inject` |
| 主题 | 已实现 | 默认 `morning`（晨光事务所），并可切换 `sakura`、`sky`、`night`；已有偏好保持不变 |
| 周报中心首版 | 已实现 | `__weeklyreport__`、历史周次、模板姓名/标题、编辑器、预览、HTML/Markdown/DOCX 导出和表格复制 |
| Token 统计 | 已实现，工作台原生 | `__tokenbox__`、`tokenbox-scanner.js`/`tokenbox-hermes.js`/`tokenbox-pricing.js`/`tokenbox-store.js`/`tokenbox-core.js`、Codex/Claude Code/Grok 日志与 Hermes 用量库扫描、模型/日期筛选、环形图与来源徽标、维护菜单、证据弹窗、导出、relay 对账 |
| 作业批阅 | 已完成界面原生（主进程代理 + 原生视图；原 iframe 内嵌已退役；token 仅主进程），内置 Python 运行时与平台登录态 | `__homework_variance__`、`integrations/homework-variance`、`homework-variance-client.js`、懒启动 FastAPI 批阅引擎（API-only）、批阅进度/均值/总体方差/Excel 导出 |
| 作业注入 | 已集成并完成界面原生与引擎内置（主进程内 `homework-injector-service.js`、原生视图、系统对话框选文件、无回环服务），保留题号/分值完整性、评分标准质量、图片型 OCR 归属、规范评分细则直注模式与 llm-only 注入方式，内置 Node 运行时与平台登录态 | `__homework_injector__`、`integrations/homework-injector`、混排题号解析/源分值审计/题型 rubric 校验与定向重试/OCR 伪题号过滤与图注恢复/图片资产归题/模型生成/文档评分细则确定性解析/平台草稿写入/原生双栏视图（默认模型 gpt-5.6-luna） |
| 任务导入确定性解析器 | 已实现并有契约测试 | `task-import-helpers.js`：字段级证据、`validateImportedTask` Schema 校验、新增/更新/不变差异分类 |
| AI 模型网关（主进程） | 已实现，需本机配置 API key；支持自定义 Base URL（prefs `llmBaseUrl`，回环 http/https 校验）与 `/models` 动态目录（分类/排序/归并，缓存 `userData/model-catalog.json`）；「对话」内置视图（多会话流式对话，事件 `agent:event`）；工具系统：`agent-tools.js` 定义 + `agent-workspace-guard.js` 路径守护 + `agent-tool-executor.js` 执行，工具循环经事件 `tool-call-requested`/`approval-*`/`tool-result` 驱动，审批管道 `agent:approval` 对 `always` 范围必问（`same_dir_this_session` 按目录会话内记忆）；技能 `agent-skill-loader.js` 多根扫描、身份=目录名，会话启用后注入系统提示；记忆 `agent-memory-manager.js` 与「记忆」面板、`write_memory` 工具共用 userData 同源目录；上下文窗口单源 `session.contextConfig`（默认 256000），自动/手动压缩；子代理与工具生态（Phase C/D）：`agent-subagent-profile.js` 只读 `researcher` / 可写 `builder` 两档（均不含 `git_commit`），`agent-subagent-manager.js` 独立 session/run 与超时级联取消（超时回传部分摘要，父 run 继续），`agent-tool-registry.js` 统一 builtin/plugin/MCP 来源，`agent-mcp-client.js` 导入/启用/执行三段语义分离，`agent-budget-manager.js` 按 `rootRunId` 归集父子预算，`agent-audit-log.js` 脱敏 JSONL 审计与时间线导出，`agent-search.js` 与运维面板统一检索会话/Skill/子代理 | `llm-model-registry.js`、`llm-client.js`、`model-catalog.js`、`agent-store.js`、`agent-runtime.js`、`agent-tools.js`、`agent-workspace-guard.js`、`agent-tool-executor.js`、`agent-approval-core.js`、`agent-skill-loader.js`、`agent-memory-manager.js`、`agent-context-manager.js`、`agent-context-compressor.js`、`agent-project-summarizer.js`、`agent-subagent-profile.js`、`agent-subagent-manager.js`、`agent-tool-registry.js`、`agent-mcp-client.js`、`agent-budget-manager.js`、`agent-retry-policy.js`、`agent-audit-log.js`、`agent-search.js`、safeStorage 密钥（`userData/llm-secret.bin`）、审计日志（`userData/agent-audit/events.jsonl`）、偏好界面「AI 模型」区 |
| 原生工作流自动化（P4） | 已实现并有单测/E2E；YAML 定义、版本与历史 JSON 持久化、真实工具和独立审批、步骤边界暂停/恢复/取消、五字段 cron 调度（应用运行时生效，错过不补跑）、AI 草稿生成和重启恢复 | `agent-workflow-definition.js`、`agent-workflow-manager.js`、`agent-workflow-executor.js`、`agent-workflow-generator.js`、`agent-workflow-scheduler.js`、`agent-workflow-service.js`、`index.html` `#workflow-view`、`renderer.js`、`preload.js` |
| AI 辅助任务解析 | 已实现并有契约测试 | `llm-task-parser.js`、导入预览「未解析行」AI 按钮；审阅优先，低置信度默认不勾选 |
| 日志大厅、按需 Codex 现场会诊与只读 AI | V1 已实现并有单元/契约/E2E；只读 MCP 已注册，需重启 Codex 后人工确认真实现场隐私预览 | `__diagnostics__`、`diagnostics-*.js`、`workbench-observer-core.js`、`workbench-observer-mcp.js`、`tests/diagnostics.*`、`tests/workbench-observer-*.test.js` |
| 直接上传企业微信/腾讯文档 | 未实现 | 当前使用 HTML/纯文本剪贴板或 DOCX 文件导出 |

### 网页页面标签行为

- 功能只适用于 `web` / `local-web` 入口；外层 `tab` 是固定的工作空间入口，内部页保存在 `tab.pages`，由 `tab.activePageId` 指定当前页。开关是标签设置里的「在网页左侧显示页面标签」，新入口默认勾选；未勾选时新页面改为浏览器式原地覆盖（见下一条）。
- 网页里 `window.open` / `target=_blank` 新开页面时，主进程拒绝创建子窗口，把归一化后的 URL 通过 `webview:new-page` 通知渲染层；渲染层只向发起页所属入口的 `pages` 追加内部页并切换过去，不新增外层入口，原页不跳转、不重载。`disposition === "background-tab"` 时只追加或复用，不激活。本入口未开启页面标签（`returnBookmarkEnabled` 为假）时例外：不创建内部页，改为在发起页 webview 上直接 `loadURL` 原地覆盖（与当前 URL 相同则忽略；`background-tab` 同样覆盖——单视图入口没有可放后台页的位置），返回/前进交给 webview 原生历史。
- popup 去重只比较同入口各内部页当前的 `lastSessionUrl || url`，命中则复用该页（非后台请求才切换）；不匹配该页已离开的初始 URL，也不跨入口去重。本页内跳转、SPA 路由、刷新和地址栏后退只更新当前内部页的地址和标题，不新增内部页或外层入口。
- 同入口内部页直接使用所属入口的 partition（`persist:personal-workbench-tab-<hash>`），共享 Cookie 和同源 localStorage，popup 不调用 `tab:session-adopt-cookies`。不同入口的 partition 仍隔离；会话 Cookie 沿用既有加密快照恢复机制，手动新建入口不复制 Cookie。
- 每个入口 viewport 可挂载多个常驻 `webview[data-page-id]`，仅选中内部页显示，切页不重新加载。网页左侧页面标签栏只列出该入口的内部页并高亮当前页，点条目切换、条目 × 关闭内部页而不删除入口；关闭最后一页后按入口配置重建 `home`。仅当本入口开启页面标签且内部页 ≥2 时显示，不再镜像外层网页入口；弹层打开期间图标栏与列表保持显示（即使关闭后只剩 1 页），等弹层收起后不足 2 页才隐藏。
- 分屏开合（右/底部、× 关闭或拖动触发）在主栈与分屏容器之间移动整个 viewport 时使用 `Element.moveBefore` 原子移动：`installWebviewAtomicMoveSupport` 在 `<webview>` 定义前为原型注入空的 `connectedMoveCallback`（否则 Electron 的 disconnected/connected 回调会销毁并重建 guest），`moveViewportTo` 只在原子能力可用且节点已有父级时走 `moveBefore`，否则回退 `append`。页面表单、脚本内存、`webContentsId` 与同入口多个内部页在移入/移出分屏时都保持不变。
- 页面标签栏只有一个唤出入口：青绿色书签按钮（角标显示本入口内部页数量，超过 9 显示「9+」），点击开合「已打开的页面」弹层；隐藏按钮及设置开关只控制本入口内部页栏显示，不关闭 webview、不清空 `pages`，不影响其他入口；回到标签设置重新勾选即恢复。
- 「已打开的页面」弹层只列出本入口内部页；点击工作台其他区域、按 Esc、或点击网页内容（主进程 `webview:user-input` 通知，源自 guest 的 `input-event`）都会自动关闭。关闭单个内部页（条目 ×）不收起弹层，列表原地刷新并继续显示剩余页面。
- 对教师平台 `/tch-hike/` 壳产生的同源 `/agent-course-full/` 目标，主进程会映射回 `/tch-hike/agent-course-full/`；renderer 在已完成的导航事件中用 `history.replaceState` 替换当前历史项，不用 `loadURL` 追加重复历史；共享导航 helper 还会压平重复的 `/tch-hike/agent-course-full/` 前缀，覆盖相对 `window.open` 解析后形成的 malformed route；工作台启动时也会迁移已保存的根入口，保留外层侧栏和 qiankun 事件桥；独立入口与跨域地址保持原样。
- 网页顶栏的查找/替换只在用户主动打开工具后对当前 webview 执行受限脚本：查找可见主文档中的 `textarea`、文本输入框和 `contenteditable` 文本；普通替换只写回可编辑匹配，返回匹配总数/可替换数，不读取或持久化网页正文；`Ctrl+H` 由主进程和 renderer 双层桥接，覆盖工作台与网页焦点。
- 查找框输入角色节点的 `data-id` 时按身份匹配；真实平台（Polymas 教师平台）的 NodeView 包装元素**不写 `data-id`/`data-label`**，因此同时支持按**屏幕上渲染出来的角色名**匹配。替换框里保留完整角色标签仍用于已有的“角色 → 角色”结构化事务替换；“普通文字 → 角色”必须使用旁边的「读取已复制角色」模式。纯文本替换路径不变。
- 面板的「读取已复制角色」只接受剪贴板 `text/html` 中恰好一个完整、属性严格受限的 `<blue data-type="role" data-id="…" data-label="…">…</blue>` 节点；仅有 `text/plain` 标签、多个节点、缺少身份属性或带额外/恶意属性均拒绝。读取结果只返回角色名称/ID，角色富文本快照和原始 `text/html`/`text/plain`/`text/rtf` 只驻留主进程内存。
- 角色快照模式只对 `contenteditable` 正文的普通文字生效：每一处先由网页脚本重新查找并选中文字，renderer 在原生 paste 前用同一 editor、未折叠选区和匹配指纹复核；主进程校验快照、调用来源、目标 webview 归属和剪贴板指纹，然后通过 webview 的原生 `paste()` 写入。每次尝试最多发出一次原生 paste；`verifyRolePaste` 返回 `pending`/`verified`/`failed`，有界等待期间不撤销、不进入下一处，成功必须确认指定 editor 的原文减少、目标位置出现正确 ID/label 的真实角色节点且没有可见 `<blue>` 字面量。重复节点、错位、身份不符、编辑器失效和超时会停止；确定失败且焦点仍属于同一 editor 时才尝试 editor undo，并返回是否恢复的证据。命中 textarea/input 时明确提示“角色粘贴只支持可编辑的富文本正文”，不会把标签写入控件。批量每次重新查找并从已更新页面继续；应用内异步确认和收尾焦点恢复避免 webview 吞掉工作台输入；用户复制新内容时不会被覆盖，快照在面板关闭、任务结束、目标 webview 销毁、窗口关闭或超时后清理。
- 结构化替换写入优先走**编辑器自己的事务**：`view.state.tr.replaceWith(pos, pos + nodeSize, roleBlockType.create(attrs))`。这是唯一能精确定位节点、并通过 schema 实例化目标角色的路径，也是唯一**不需要依赖粘贴管线**的路径。只有拿不到 EditorView 时才退回「选中整个 NodeView 包装元素 + 派发 paste」（该路径在真实平台手工粘贴时有效，但合成派发依赖编辑器对事件选区的读取方式）。
- 结构化替换的硬约束：目标角色的身份**以文档为准** —— 目标名字必须已在正文里存在过某个角色节点，`data-id` 取自文档中该角色的样本；文档里没有的角色一律拒绝（提示先在文档里引用一次），**从不编造 id**。标签畸形（缺属性、id 非法、嵌套标签、带多余尾巴）一律拒绝，不落入普通文字写入路径。
- 角色匹配**不能**用 `data-id` 是否存在来判断：真实平台的包装元素没有该属性，早期实现因此把每个角色都误判成普通文字，替换走文本层写出标签字面量却仍报成功。角色身份必须由显式标记（`kind: "role"`）承载。回归探针 `tests/role-selector-fidelity.e2e.js` 复刻真实 DOM 形状固定这一点。
- `replaceAll` 每替换一处就**重新扫描**，而不是在首次快照上批量执行：拥有文档模型的编辑器每次事务都会重渲染，首次快照里其余匹配的文本节点引用会全部失效，批量写法只会改写第一处。
- 匹配高亮使用 **CSS Custom Highlight API**：只给**当前选中的那一处**上橙色（`#FF7A00`），目的是让用户看见替换点在哪里，而不是把整篇文档染色。不向网页 DOM 插入任何元素（`<mark>` 之类会被编辑器 schema 拒绝），关闭面板即清除。
- 网页内的隐藏按钮只影响所属入口的内部页栏显示；回到标签设置重新勾选「在网页左侧显示页面标签」即恢复，`pages` 与 `activePageId` 不丢失。
- 标签持久化保存 `pages` 与 `activePageId`；每页包含 `id`（`home` 或稳定 pageID）、`url`、`name`、`nameSource: 'page'`、`lastSessionUrl`，popup 新建的内部页另带 `openedFrom`（来源内部页 id，关闭来源页时自动清理；旧数据无该字段即跳过来源页层级）。不再保存 `pageTabs` / `lastVisitedUrl` / `lastVisitedTitle` / `returnBookmarkUrl` / `returnBookmarkHistory` 等旧历史字段。旧版误建的外层条目缺少归属证据，保留原条目，不按 URL 猜测迁移或删除。
- 地址栏后退的决策链：当前内部页 webview 原生历史 → 打开当前页的来源页（`openedFrom`，切回该页并保留其 webview 现场）→ 本入口 `home` 内部页 → 入口配置主页 URL 的 `loadURL` 兜底。页面标签栏用于切换本入口已打开的内部页，不是浏览历史栈。
- 外层入口的 `nameSource: 'custom'` 自定义名称不会被网页标题覆盖；内部页名称跟随真实 `<title>`，新标题无效、为空或 URL-like 时保留旧的有效标题，没有有效标题则显示「新页面」，不回退成 URL/hostname/path。
- 工作台重启恢复 `pages` 和 `activePageId`；非 `home` 页从自身 `lastSessionUrl || url` 恢复，未选中页懒加载；`home` 始终从入口配置 `url` 加载，不回放入口级 `lastSessionUrl` 深页。地址栏和后退/前进按钮由当前 `activeTabId` 及其 `activePageId` 对应的 webview 决定，周报等内置视图的异步渲染不得隐藏活动网页的浏览器控制。
- webview 初始 URL 必须在 `partition` 配置和 DOM 挂载完成后再设置；主文档遇到可恢复的瞬时网络错误（含 `ERR_EMPTY_RESPONSE`、连接重置、连接拒绝、名称解析失败和超时）时按 300ms / 1s / 2.5s 自动重试；教师平台 malformed shell route 必须在持久化恢复和 popup 导航入口处先归一化；超过上限才提示用户刷新。

### 任务中心专注视图

- 默认使用「专注视图」：依次优先进行中/评估中、暂停、未提交、过期、两天内到期任务，再按时限补足到 6 项；紧急任务超过 6 项时全部保留。
- 「全部任务」保留原有三分区卡片；视图选择保存在 renderer `localStorage` 的 `personal_workbench_task_center_view`。
- 搜索、状态 chip 或学校筛选属于用户的明确查询，会临时绕过专注数量限制，确保列表之外的任务仍可找到；顶部统计卡始终按全量任务计算。
- 学校、课程、任务类型三项标准化后完全相同的记录会显示“疑似重复”提示。该提示只提供证据，不自动合并、归档或删除任务。

### 周报中心行为

- 从当前任务生成一份独立的周报快照，不直接修改任务记录。
- 模板分为两个版本：`weekly-report-template.js`（UMD，renderer 与主进程、Node 测试共用）同时定义新模板（version 2）与旧模板（version 1）。没有 `template` 字段的已保存周报一律按旧模板渲染，行为与文字保持原样，不会被自动升级；保存其它周报时也不会给它们补写 `template`/`backlogRows`/`cells`，只有用户点「应用新版模板」才写入模板快照。
- 新模板结构：框架说明「周报框架如下，复制框架，进行填写：」→「一：本周工作内容（更新至下周一前的状态，本周所有工作内容，包含本周涉及到的历史遗留、新增的任务）」+ 说明文字 + 表格 →「其他无法量化的部分进行文本表述：」→「二、历史遗留任务（进度<100%）卡点说明」+ 表格 →「三、产品需求/卡点/疑问/吐槽」+ 树洞说明。
- 本周表默认列：课程名称、学校名称、任务名称、任务进度、任务数量、任务状态、本周建设情况描述；历史遗留表默认列去掉任务状态，末列为卡点说明。两表共用同一行结构，自定义列的值保存在 `row.cells[custom_*]`，稳定列沿用原名与 `sourceTaskId` 合并逻辑。
- 历史遗留行来自任务中心：周次（显式 `periodKey`，否则由 `dueDate` 推导）早于所选周、未归档、状态不是已完成、进度 <100% 的全部任务，不受任务中心当前筛选或专注视图数量限制；刷新时保留手写卡点说明、手动行和已不在来源中的历史行；不编造任务创建时间。
- 模板设置（`#report-template-settings`）可修改框架说明、三段章节标题与说明，以及两张表的列名称、顺序、增删；保存的是 `weeklyReportDefaults.template`，只影响新建周报。已保存周报在周报里点「应用新版模板」并确认后，才把自己的模板快照替换为当前默认模板，已填内容与自定义列单元格保留。
- 支持手动添加/删除表格行、非量化事项和产品需求/卡点/疑问/吐槽；表格「操作」列 sticky 固定在右侧，删除按钮始终可见。
- 周报按 `YYYY-Www` 保存；标题、姓名和日期范围可编辑。历史周次卡片提供「打开/编辑」与「删除」；删除前必须确认，只删周报文件中的记录，不触碰任务数据；删除当前打开且未保存的周报时会丢弃该草稿并回到空白草稿，重启后不会复活。
- 支持历史周次列表（已保存草稿）、上一周 / 下一周切换，以及 `type=week` 输入任意跳转；切换前若有未保存修改会先落盘，切换/删除失败时保留未保存修改并显示失败原因。
- 新建周次草稿可使用偏好模板：默认姓名 `weeklyReportDefaults.author`、可选标题模式 `weeklyReportDefaults.titlePattern`（占位符 `{period}` `{year}` `{isoWeek}` `{month}` `{weekOfMonth}`）和默认周报模板；周报信息区提供「存为默认」姓名按钮。模板只影响新建草稿，不覆盖已保存周报。
- 「从任务生成」按 `sourceTaskId` 合并刷新进度/学校/课程等字段，保留手动备注（包括被用户清空的备注）与无来源任务的手动行；新版模板下同时刷新历史遗留表并保留手写卡点。
- 完整周报复制操作同时写入纯文本和 HTML，适合粘贴到企业微信文档；「复制表格」「复制遗留表格」只写入对应表格的 HTML 和 TSV，适合粘贴到目标表格首个单元格。
- 支持导出 HTML、Markdown 和 DOCX；导出时由主进程打开系统保存对话框，三种格式与复制都消费 `weekly-report-template.js` 的 `documentBlocks`，DOCX 由 `weekly-report-docx.js` 按模板动态列数与章节生成 OOXML。
- 周报保存前不修改内存中的已保存列表：写盘成功后才更新 `weeklyReports`/`activeWeeklyReport`，写盘失败保留未保存修改并显示「保存失败，修改未保存」；保存进行中会临时禁用周报区域控件。
- 周报数据保存到 Electron `userData/weekly-reports.json`，与 `tasks/weekly_tasks.json` 分离，并有备份与临时文件原子替换。
- 周报默认值保存在 `userData/workbench-prefs.json` 的 `weeklyReportDefaults` 字段；偏好写入失败会向界面报错而不是假装成功。

### 按需 Codex 现场会诊行为

- 顶部「给 Codex 看」先采集点击前的活动内置视图或网页，再切换到日志大厅；因此截图、DOM 布局和活动标签元数据必须指向原页面，不能采到日志大厅自身。
- 采集只在本地生成事件包。用户预览截图、可选描述并选择是否包含截图/相关源码后，还必须显式点击「共享给 Codex 10 分钟」；未点击共享时 MCP 一律返回 `not_shared`。
- 共享指针固定为 `userData/diagnostics/share/active-share.json`，只含事件包 ID、签发/到期时间、工作台进程 ID 和两项共享开关，不含描述、证据、文件路径、令牌或可由调用方控制的 TTL。
- `workbench-observer-mcp.js` 是本机 stdio、只读、无参数 MCP，只能读取共享指针指定且位于诊断目录内的一个事件包；会再次脱敏并执行 realpath、常规文件、大小、PNG 签名、TTL、工作台进程存活和共享指针竞态校验，不监听网络、不写文件、不控制工作台。
- 用户点击「停止共享」、10 分钟到期、工作台正常退出/重启或签发进程不存在时均拒绝读取。事件包本身继续留在本地，除非用户另行删除。
- Codex MCP 配置在桌面/CLI/IDE 间共享，但新增配置需要重启 Codex 才加载。标准工具名为 `inspect_shared_workbench_case`；本机配置通过 `WORKBENCH_USER_DATA_PATH` 固定用户数据根目录，工具调用不能提交路径、事件 ID、TTL 或权限开关。

### 任务导入与 AI 辅助解析行为

- 待办导入的确定性解析由 `task-import-helpers.js` 提供（UMD，renderer 与 Node 测试共用）：`parseTodoDocument` 输出统一契约 `{ items, unresolved, warnings }`，每行带 `sourceLine/sourceText/fieldEvidence/confidence/warnings`；`validateImportedTask` Schema 校验（必填/枚举/长度/数量 1-999），缺少或未知 `taskType` 的行进入 unresolved，不会伪装成「未分类」导入项。
- 负责人只认明确语法（`负责人：X` / `@X`）或「像人名」token（常见单姓 2-3 字/复姓 3-4 字，允许末尾单个数字后缀如「李漫1」）；无法证明时 owner 留空、剩余文本进备注并保留 warning，不为提高解析数量猜测负责人。
- 差异分类 `buildTodoImportPreview`：同稳定键（学校+课程+类型）恰有一个现有任务才进 updated；多个现有任务进 conflicts（默认不勾选、`targetId` 为空、附候选任务 ID/状态/数量/负责人），必须由用户明确选定目标后才能更新，禁止自动选最后一个。
- 导入预览（renderer）：每行显示原文行号与原文；规则与 AI 共用 `fieldEvidence` 结构，非 source 来源字段（推导/默认/AI推断/手动）在预览中打标；「编辑字段」支持逐字段修改，保存前再过 `validateImportedTask`，改过的字段来源标为 manual；「应用所选」前有 confirm 明确确认。
- AI 能力经公司 Polymas 网关，默认 Base URL 为 `https://llm-service.polymas.com/api/openai/v1`；用户可在设置界面保存自定义地址，经主进程专用 IPC `ai:set-base-url` 校验（仅 https，或本机回环 http：127.0.0.1/localhost/::1；空串回默认）后持久化到 prefs `llmBaseUrl`，模型请求仍只由主进程发起；webview 网页（独立 preload）完全触达不到该入口；API key 行为不变（safeStorage 加密、永不回显、错误脱敏）；`ai:test-model` 与 `ai:parse-todo-lines` 均校验模型属于本地注册表，未注册模型直接拒绝、不出网。
- API key 优先级：环境变量 `PERSONAL_WORKBENCH_LLM_API_KEY` > 会话内临时 key > `userData/llm-secret.bin`（safeStorage 加密）。key 不写日志、不进任何 IPC 返回值；`ai:get-config` 只返回 `configured/encryptionAvailable/baseUrl/defaultBaseUrl/defaultModel/catalog`，不含密钥明文或密文。
- 模型注册表内置 9 个模型，默认模型可设为目录内任意已知模型（`ai:set-default-model` 经 `sanitizeModelId + isKnownModelId` 校验，prefs 归一化无效值回落默认 ID）；`stableDefault` 仅作历史标注，不再限制选择；默认模型保存在 `workbench-prefs.json` 的 `llmDefaultModel`（初始默认 `claude-sonnet-4-6`）。
- AI 辅助解析（`llm-task-parser.js`）为审阅优先：只对导入预览中「未解析行」按用户勾选发送，发送前有二次确认展示将发送的行；候选过同一套 `validateImportedTask` 校验；学校/课程/负责人必须逐字出现在原文，否则进 unresolved；每个非空字段必须有来源证据，关键字段（学校/课程/类型/负责人）缺证据整行进 unresolved；置信度低于 0.75 或含推断/默认字段的候选默认不勾选。
- 超 80 行自动分批请求且保留原始 `sourceLine`（不静默截断），超 400 行明确拒绝并提示；单批失败该批行进 unresolved 并留 warning，其余批继续；模型漏行一律补进 unresolved。
- AI 结果按原文行合并进预览（已有结果不覆盖、成功行离开「无法解析」组、失败行更新原因），不整体替换任务列表；AI 失败/部分失败只提示，规则解析结果原样保留。
- 取消是真取消：renderer 每次请求生成 `requestId`，主进程按 requestId 登记 `AbortController`，`ai:cancel-parse`（校验 senderId）真正 abort 网络请求；关闭预览或发起新请求也会 abort 旧请求；迟到结果仍由代际 token 兜底丢弃；取消后任务数据与预览数据均不变，只有「应用所选」才修改 `tasks/weekly_tasks.json`。

## 4. 系统架构

```mermaid
flowchart LR
  UI[renderer.js + index.html + style.css]
  PRELOAD[preload.js / preload-popup.js]
  MAIN[Electron main.js]
  WEB[常驻 webview / Chrome 扩展页面]
  DATA[用户数据目录 userData]
  TASKS[tasks/weekly_tasks.json]
  BUS[任务文件总线 temp/tasks / Downloads]
  PTY[node-pty / 桌面进程]
  HTTP[本地 HTTP 服务 :38924]
  TOKENCORE[tokenbox-core.js 原生核心]
  TOKENDB[userData/tokenbox 文件账本]
  LOGS[Codex / Claude Code JSONL 日志]
  HW[作业批阅原生视图]
  PY[Python FastAPI 批阅引擎（API-only）]
  HWDATA[userData/homework-variance]
  INJ[作业注入原生视图]
  NODE[作业注入服务层（主进程内）]
  INJDATA[userData/homework-injector]
  POLY[Polymas 作业接口]
  LLMGW[Polymas 模型网关 HTTPS]
  DIAG[诊断服务：JSONL / 事件包 / 只读 AI]
  DIAGDATA[userData/diagnostics]
  OBSERVER[只读 Codex MCP / stdio]
  CODEX[Codex Desktop]

  UI -->|受限 API| PRELOAD
  PRELOAD -->|IPC| MAIN
  UI --> WEB
  MAIN --> DATA
  MAIN --> TASKS
  MAIN --> BUS
  MAIN --> PTY
  MAIN --> HTTP
  MAIN -->|白名单 IPC| TOKENCORE
  TOKENCORE --> TOKENDB
  TOKENCORE -->|只读增量扫描| LOGS
  UI -->|启动/重试| PRELOAD
  MAIN -->|动态回环端口 + 随机令牌（token 仅主进程）| PY
  PY -->|批阅状态 / Excel / 每份作业一份 PDF| HWDATA
  PY --> POLY
  UI --> HW
  HW -->|homework-variance:* IPC 白名单代理| MAIN
  MAIN -->|进程内创建/编排| NODE
  NODE --> INJDATA
  NODE --> POLY
  UI --> INJ
  INJ -->|IPC 白名单| MAIN
  MAIN -->|Base URL 可配置（https/回环 http）+ 主进程持钥| LLMGW
  MAIN --> DIAG
  DIAG --> DIAGDATA
  DIAG -->|用户主动分析后，普通 Chat Completion| LLMGW
  CODEX -->|仅用户显式共享期间| OBSERVER
  OBSERVER -->|只读当前共享指针与事件包| DIAGDATA
```

模型接入与对话（P1）：`model-catalog.js` 提供 `/models` 目录的纯逻辑清洗/归并/分类/排序与回退目录；`agent-runtime.js` 是主进程对话运行器（多会话流式对话、成功/失败/取消链路、并发拒绝），会话持久化在 `userData/agent-sessions/<id>.json`，流式事件经 `agent:event` 推送到 renderer。

工具循环与审批（M0）：`llm-client.js` 支持 `tools` 请求与流式 tool_calls 解析（arguments 分片累积、id/name 白名单净化）；`agent-runtime.js` 消费 toolCalls → 审批（`agent-approval-core.js` 纯逻辑：目录由主进程推导、放行判定、edit 负载净化、摘要）→ 执行（`agent-tool-executor.js`，路径经 `agent-workspace-guard.js` 校验）→ tool 结果落库并重建历史继续循环（≤MAX_TOOL_STEPS；悬空 tool_calls/孤儿 tool 消息在发送前净化，防网关 400）；审批管道 `agent:approval` 经 `approval-request`/`approval-resolved` 事件与 renderer 往返，`always` 范围必问，`same_dir_this_session` 按目录会话内记忆；「编辑后执行」只按主进程映射写回 `write_file→content` / `edit_file→new_content`；工具卡事件 `tool-call-requested`/`approval-*`/`tool-result` 经 `agent:event` 推送。

技能/记忆/压缩接线（M1）：`agent-skill-loader.js` 按多根扫描并以目录名作为技能身份，会话启用技能在 run 开始时注入系统提示；`agent-skill-library.js` 将目录或 ZIP 安全导入隔离的 `userData/agent-skills`，校验 frontmatter、路径、符号链接与大小限制，导入不覆盖、不执行 scripts；导入后仍需在当前会话勾选，取消勾选只停止后续注入，不删除 Skill。`agent-memory-manager.js` 与「记忆」面板、`write_memory` 工具共用 `userData/agent-memory`（同源，显式传 `app.getPath("userData")`）并在 run 开始时注入 `【跨会话记忆】`（`agentAutoMemory=false` 停注入）；上下文窗口单源 `session.contextConfig.windowSize`（未设置默认 256000），`agent-context-manager.js` 提供预设/预算，`agent-context-compressor.js` 在超阈值或手动时真压缩（LLM 总结、失败半量回退，保留尾部 ≤90 条并修复 tool 配对边界），摘要块落库并随会话持久化；`agent-project-summarizer.js` 生成项目摘要注入系统提示（不存在的目录显式返回 `error`）。

子代理与工具生态（Phase C/D）：`agent-subagent-profile.js` 定义两套档案——`researcher` 只读（`read_file`/`list_directory`/`search_files`/`git_status`/`git_diff`，深度 1、并发 2、≤8 步、120s、结果 16 KiB、≤64000 token），`builder` 增加 `write_file`/`edit_file`/`execute_command`/`write_memory`（≤12 步、180s），两者都永不获得 `git_commit`；`agent-subagent-manager.js` 给每个子代理独立 session/run，超时按 `timed_out` 收口并把部分摘要作为 `ok: false` 的工具结果回传父 run，父 run 据此继续推进而非整体失败。`agent-tool-registry.js` 统一注册 builtin/plugin/MCP 三类来源并按 profile 过滤工具定义；`agent-mcp-client.js` 的导入/启用/执行三段语义分离——导入只落库不启用，启用只影响后续注入，执行受同一套审批与路径守卫约束。`agent-budget-manager.js` 按 `rootRunId` 归集父子 run 的 token/`toolSteps`/`outputBytes`；`agent-audit-log.js` 以脱敏 JSONL 追加到 `userData/agent-audit/events.jsonl`（敏感键 `[REDACTED]`、字符串 4 KiB 截断），`exportTimeline` 导出 `agent-timeline-<safeId>.json`；`agent-search.js` 与运维面板提供会话/Skill/子代理统一检索（结果按 kind 标注，标题摘要全部转义）。权限边界未放宽：`execute_command` 与 `git_commit` 始终逐次审批，工作流与子代理都不继承对话视图的目录授权、不使用 `rememberDir`，provider 执行只在主进程且 `shell: false`，renderer 永不接触凭据。2026-10-19 真实网关场景实测：拒绝一次命令后 Agent 继续推进、委派 researcher 生成架构图产物并经逐次审批的 `execute_command` 通过结构校验、预算跨父子两 run 累计、导出时间线可追溯且不含凭据。

工作流自动化（P4/W4/W6/W7）：`agent-workflow-definition.js` 解析并校验 YAML，manager 以 JSON 保存定义/版本/运行历史；`agent-workflow-service.js` 复用真实工具执行器、独立 workflow 审批来源和现有模型网关，运行同步返回 runId，完成历史落盘后再发事件；`agent-workflow-executor.js` 在步骤边界支持暂停/恢复/取消。`agent-workflow-scheduler.js` 实现五字段 cron、DOM/DOW OR 语义和原子持久化，调度只在应用运行时有效，关闭/休眠错过不补跑；原生 `#workflow-view` 通过 preload 白名单 API 提供编辑、运行、历史、调度和 AI 草稿生成。2026-10-13 工作流单测 156/156、静态检查通过，工作流 E2E 覆盖创建/校验/审批允许与拒绝/暂停恢复/历史/真实下一分钟调度/AI 生成/重启恢复。

### 进程职责

#### `main.js`：主进程与系统边界

- 创建主窗口，配置 `contextIsolation: true`、`nodeIntegration: false` 和 `webviewTag`。
- 管理 Electron session、下载、文件系统、任务目录、本地 HTTP 服务、终端 PTY、CLI 和桌面应用进程。
- 负责所有需要系统权限的操作：读写文件、打开目录、系统文件选择器、剪贴板、导出文件。
- Token 统计 IPC 每个入口绑定固定核心方法，不把任意命令、路径或 method 转发给 renderer；核心不启动子进程、不读取 TokenBox 桌面版数据库。
- 按需启动并回收作业批阅 Python 引擎：分配 loopback 动态端口、生成访问令牌（仅主进程持有）、健康检查、注入用户数据根目录，并在退出时结束 Python 进程树；界面与下载经 `homework-variance:*` IPC 由主进程代理调用（renderer 不接触端口/令牌）。
- 通过 IPC 验证任务路径、扩展能力和本地服务 Token，不把 Node.js 直接暴露给网页。

#### `preload.js`：主窗口的最小桥接层

- 使用 `contextBridge.exposeInMainWorld("workbench", ...)` 暴露白名单 API。
- 任务、周报、偏好、扩展、终端、上传、下载和窗口操作都应经过这里。
- 新增 IPC 时必须同时检查：调用方是否真的需要、参数是否在主进程验证、是否有回归测试。

#### `preload-popup.js`：扩展页面兼容层

- 为嵌入扩展提供必要的 runtime、storage、tabs、cookies 或平台 API 代理。
- 扩展能力由 manifest 权限、host permission 和发送方扩展 ID 共同决定。
- 不要为了修复一个扩展页面而放宽所有扩展或所有网页的权限。
- 能力训练 Pro 自动对话只允许 `connect`、`send`、`poll`、`close` 四类固定命令；`training-pro-autopilot-bridge.js` 作为单文件沙箱 preload 在真实 Pro 页面脚本前安装 bridge，由页面世界主动创建固定 `cloudapi` `trainV2`，不观察或复用平台自己的 WebSocket。
- 普通网页和普通能力训练不会被识别为 Pro；扩展不能借此执行任意 JavaScript、指定任意 webview、读取 Cookie/JWT 或创建第二条 WebSocket。

#### `renderer.js`：界面状态与业务编排

- 管理标签、内置任务中心、内置周报中心、Token 统计视图、作业批阅视图、作业注入视图、日志大厅、任务状态、任务舱、卡片复制状态和 UI 事件。
- 任务数据和周报数据都通过 `window.workbench` 读写；renderer 不直接访问文件系统。
- `TASK_CENTER_ID`、`WEEKLY_REPORT_ID`、`TOKENBOX_ID`、`HOMEWORK_VARIANCE_ID`、`HOMEWORK_INJECTOR_ID` 和 `DIAGNOSTICS_ID` 是内置视图 ID，不能当成普通网页标签创建 webview；历史 localStorage 中的 `__training_assistant__` 会由 `readWorkspaceState()` 自动回落到任务中心。
- `updateTopbarForActive` 在未传入显式标签时从 `activeTabId` 解析普通标签，防止异步内置视图渲染覆盖活动网页的地址栏状态。
- 固定入口以 `tab.pages` / `tab.activePageId` 管理内部页，每页独立维护 `lastSessionUrl`；刷新、后退/前进和页内路由只更新对应内部页，popup 只在所属入口内按当前地址去重或追加。viewport 内多个常驻 `webview[data-page-id]` 仅切换显示；内部页向主进程注册时使用所属入口 `tabId`，活动 webContents 随当前内部页更新，不把 pageID 当外层入口 ID。
- 外层入口的 `nameSource: "custom"` 名称保持不变；内部页 `nameSource: "page"` 的名称取真实网页 `<title>`，无效、空或 URL-like 标题不会覆盖旧的有效标题，无有效标题显示「新页面」。
- 日志大厅只提交问题描述、时间范围和受限布局快照；截图/源码片段/普通日志在用户预览和主动点击分析后才进入模型请求，renderer 不接触 API key、源码路径或原始文件内容。
- 「给 Codex 看」必须先采集原活动视图再切换日志大厅；renderer 只能通过固定 IPC 创建/共享/停止共享事件包，不能设置共享路径、令牌或时长。

## 5. 关键数据与持久化

### 5.1 版本库中的文件

| 路径 | 作用 | 提交规则 |
|---|---|---|
| `personal-workbench/*.js`、`index.html`、`style.css` | 应用源码 | 应提交 |
| `personal-workbench/tests/` | 静态和 Electron 回归测试 | 应提交 |
| `personal-workbench/assets/tokenbox/` | 工作台随包的官方价格目录与模型别名快照 | 应提交；由 `tests/tokenbox-pricing.test.js` 固定 SHA-256 |
| `personal-workbench/integrations/homework-variance/` | 作业批阅集成源码、FastAPI 引擎服务与依赖说明（界面为工作台原生视图） | 提交代码与示例配置；不提交 `secrets.json`、`output/`、上传文件和 `__pycache__/` |
| `personal-workbench/integrations/homework-injector/` | 作业注入器集成源码、引擎库与依赖说明（界面由工作台原生视图承载，引擎在主进程内运行） | 提交代码；不提交 `node_modules/`、`tmp/`、OCR 缓存和 Cookie/JWT 临时文件 |
| `personal-workbench/wb-audit/sample-cards.md` | `cards-bay.e2e.js` 使用的脱敏卡片夹具 | 应提交；不是运行时个人数据 |
| `personal-workbench/docs/PROJECT_HANDBOOK.md` | 当前项目主手册 | 每次功能/缺陷变化维护 |
| `personal-workbench/regression-checklist.md` | 回归标准和风险登记 | 修复/发现缺陷时维护 |
| `tasks/weekly_tasks.json` | 用户本地任务数据 | 默认不提交，不覆盖用户改动 |
| `personal-workbench/temp/` | 运行时产物 | 不提交 |

### 5.2 用户数据目录 `app.getPath("userData")`

以下文件由应用运行时产生，不属于源码版本：

- `weekly-reports.json`：周报快照。
- `backups/weekly_tasks.json`、`backups/weekly-reports.json`：写入前备份。
- `workbench-prefs.json`：主题、裁切、待办路径、平台字段映射、周报默认姓名/标题模板、AI 默认模型 `llmDefaultModel` 等偏好。
- `llm-secret.bin`：safeStorage 加密的模型网关 API key，只属于本机，不得复制到版本库或日志。
- `extensions.json`：扩展配置；可能包含本机路径，只能留在本机。
- `extension-debug.log`：扩展兼容调试日志。
- `diagnostics/events/events-YYYY-MM-DD.jsonl`：主进程与 renderer 的结构化诊断事件；最多保留 14 天、总量 200 MiB，旧 `extension-debug.log` 不迁移不删除。
- `diagnostics/incidents/{id}/`：用户主动保存的事件包，包含 `incident.json`、可选 `incident.md` 与 `screenshot.png`；只由用户显式删除或导出。
- `diagnostics/share/active-share.json`：可选的短期共享指针；启动默认删除，固定 10 分钟，停止共享、退出或重启时删除；不得放入证据正文或任何绝对路径。
- `homework-variance/`：作业批阅引擎的任务 JSON、上传文件、状态、Excel 和可选 LLM 凭证（界面经 IPC 代理读写，token 不落盘在渲染层）。
- `homework-injector/`：作业注入运行数据目录（LLM 设置与 DPAPI 密钥 `llm-settings.json`、`tmp/` 下用后即删的临时 Cookie/JWT）。
- `workflows/`：工作流定义与版本快照（`<workflowId>.json`、`versions/<workflowId>/<version>.json`）。
- `workflow-runs/`：每次工作流执行历史 JSON；重启扫描遗留 `running/paused` 并标记为 `cancelled`，不自动续跑。
- `workflow-schedules.json`：工作流 cron 调度记录（含 enabled、next/last 状态和错误）；调度只在应用运行时检查，关闭/休眠期间错过的点不补跑。
- Electron session、缓存和其他运行时文件。

renderer 的 `localStorage` 也位于 Electron 用户数据目录。其中：

- `personal_workbench_tabs` 保存固定入口配置及 `pages: [{ id, url, name, nameSource: 'page', lastSessionUrl }]`、`activePageId`，页 ID 为 `home` 或稳定 pageID；页面标签显示开关不清空内部页。重启恢复活动内部页，非 `home` 页使用自身 `lastSessionUrl || url`，未选页懒加载；`home` 始终使用入口配置 `url`，不使用入口级 `lastSessionUrl` 回放深页。不再保存 `pageTabs` / `lastVisitedUrl` / `lastVisitedTitle` / `returnBookmarkUrl` / `returnBookmarkHistory` 等旧历史字段；缺少归属信息的旧版误建外层条目不按 URL 猜测迁移或删除。
- `personal_workbench_workspace_state` 保存上次关闭时的活动标签、右/底分屏、终端和任务舱折叠状态、侧边栏折叠状态及三个可拖动面板尺寸。恢复时只接受当前仍存在的标签 ID，失效或重复分屏会被丢弃。
- `personal_workbench_task_center_view` 保存任务中心的 `focus` / `all` 视图偏好。
- 上述地址可能包含用户访问路径，只属于本机运行时数据，不得复制到版本库、日志夹具或文档示例。

测试通过以下环境变量隔离这些数据：

```text
PERSONAL_WORKBENCH_USER_DATA
PERSONAL_WORKBENCH_WEEKLY_TASKS_PATH
PERSONAL_WORKBENCH_DOWNLOAD_ROOT
PERSONAL_WORKBENCH_LOCAL_SERVER_PORT
```

`PERSONAL_WORKBENCH_LOCAL_SERVER_PORT` 只用于自动化隔离：生产启动未设置时仍固定使用 `38924`。安全 HTTP E2E 会预留随机 loopback 端口，避免用户正在运行的工作台截获测试请求并造成假 `401/404`。

### 5.3 任务记录的核心字段

任务记录以 `tasks/weekly_tasks.json` 的数组保存，核心字段包括：

```json
{
  "id": "task-id",
  "school": "学校",
  "course": "课程",
  "taskType": "capability-setup",
  "quantity": 1,
  "status": "pending",
  "dueDate": "2026-07-19",
  "completedAt": "",
  "sortKey": 0,
  "archived": false,
  "subtasks": [{ "index": 1, "status": "pending" }],
  "step": "testing",
  "taskFolder": "",
  "chatLogPath": "",
  "reportPath": ""
}
```

任务状态包括 `pending`、`running`、`evaluating`、`paused`、`unsubmitted`、`completed`。应用重启时会把未恢复的 `running/evaluating` 任务收敛为 `paused`，避免假装仍在执行。

可选字段 `archived`（默认 `false`）只影响任务中心默认列表与「写回待做任务」；归档不改变 `status`、不删除任务文件夹、不清除 `chatLogPath`/`reportPath`。默认列表隐藏已归档任务；状态 chip「已归档」才显示。写回「待做任务.txt」时不会把归档任务写回。

`dueDate` 为 `YYYY-MM-DD` 完成时限；创建/导入缺省时设为当前 ISO 周周日。任务中心各分区内按 `dueDate` 升序，再按 `sortKey`、学校、课程排序。过期未完成任务有轻微过期样式。

任务卡可在「待处理/已暂停」「未提交」「已完成」三区间拖拽：区内拖动只重排（写 `sortKey`）；跨区松手按目标区改 `status`（active→`pending`、unsubmitted→`unsubmitted`、done→`completed`）。若拖的是当前流水线活动任务，会先暂停流水线再改状态。

标记为 `completed` 时写入 `completedAt`。每次成功加载任务列表后，会移除「完成归属周」早于当前 ISO 周的已完成记录（归属周优先 `completedAt`，其次 `dueDate`）；只删 `weekly_tasks.json` 记录，不删任务文件夹。

### 5.4 周报记录的核心字段

周报是任务的独立快照，不把编辑后的周报字段写回任务：

```json
{
  "id": "report-2026-W29",
  "periodKey": "2026-W29",
  "title": "M7W2周报",
  "author": "",
  "dateRange": "7月13日 - 7月19日",
  "rows": [{
    "sourceTaskId": "task-id",
    "course": "",
    "school": "",
    "taskName": "能力训练搭建",
    "progress": "100%",
    "quantity": "1",
    "status": "已完成",
    "note": ""
  }],
  "nonQuantified": [{ "text": "" }],
  "issues": [{ "text": "" }],
  "createdAt": "ISO-8601",
  "updatedAt": "ISO-8601"
}
```

默认状态映射：`pending` → 未开始，`running/evaluating` → 进行中，`paused` → 已暂停，`unsubmitted` → 已完成、未提交，`completed` → 已完成。用户在周报中手动改状态不会改变任务状态。

### 5.5 Token 统计与 TokenBox 账本

- `main.js` 懒创建 `tokenbox-core.js`，通过固定 IPC 直接调用本地 JavaScript 核心；不启动 TokenBox 子进程，不需要 exe、Rust 工具链或桌面版数据库。
- `tokenbox-scanner.js` 只读用户目录下 `.codex/sessions` / `.claude/projects` / `.grok/sessions` 的完整 JSONL 行，以字节游标增量解析、指纹复用和逻辑事件 ID 去重；Claude 重复快照保留最终用量，Codex 累计计数逐字段求差。截断或同大小改写重新扫描，不跟随日志目录中的符号链接。Grok 只取 `_x.ai/session/update` 且 `sessionUpdate === "turn_completed"` 的用量，按 `modelUsage` 逐模型拆成事件，其余流式中间态一律不计数。
- `tokenbox-hermes.js` 以只读方式打开 Hermes 用量库（`PERSONAL_WORKBENCH_HERMES_DB`，默认 `%LOCALAPPDATA%/hermes/state.db`），只 `SELECT` `session_model_usage` 的计数与时间列（必要时按 `sessions.id` 关联 `started_at`），不读取 `messages` 等对话正文。库缺失时静默跳过，被占用或结构不可用时降级为一条警告，不阻断其他来源的账本。
- `tokenbox-pricing.js` 使用工作台随包的 `assets/tokenbox/pricing-catalog.json` 与 `pricing-aliases.json`，金额采用 BigInt 定点运算后输出十进制字符串。未知模型保留用量并警告；价格表并非在线实时更新，需显式更新版本化资产。
- `tokenbox-store.js` 保存 `userData/tokenbox/ledger.ndjson`、`cursors.json`、`relay.ndjson`、`state.json`；游标按源文件哈希索引，`.transaction.json` 与同目录原子替换保证中断后可恢复。备份位于 `backups/` 下唯一时间戳目录，不覆盖旧备份；重建先备份并在内存中完成重扫后提交，保留 relay 以及未选来源的数据。
- core 串行处理刷新/导入/备份/重建，保持原有 preload 名称与返回字段；看板、事件证据、源日志审计（含坏行/未完成行/不稳定文件）、JSON/CSV/Markdown 导出和逐字段中转对账均原生实现。审计可复用稳定文件缓存，导出审计报告强制重新读源文件。
- 官方估算与实际账单分开：没有导入账单时实际金额为空，不把估算冒充实付，不向事件分摊汇总账单；多币种不能混加，不做汇率换算。中转导入同一文件幂等，未标来源汇总优先于同日期/模型的分来源记录，并显示范围冲突警告。
- renderer 只提交 provider、from、to、model、format 等白名单参数，不可指定路径或方法。relay 正文上限 50 MiB，持久化仅保留规范账单字段与哈希；CSV 导出中不可信文字做公式注入防护。首次使用从本机日志创建工作台账本，不迁移或修改桌面版 `tokenbox.db`。
- Token 统计视图采用数据大屏式排版：渐变指标卡（总 Token 为主卡）、按模型 Token 占比的环形图（Top 8 + 其他，随来源/日期筛选联动，悬浮显示请求数与官方金额）、按模型表格的来源徽标（Codex / Claude Code / Grok / Hermes 使用固定配色）。源日志审计与事件级证据不再常驻页面：备份账本、重建账本、运行审计、导出审计收进右上角「维护操作」下拉菜单（操作期间菜单保持展开并在菜单内显示状态行），事件级证据改为点击模型行后弹出的模态对话框。
- 直接 `npm start` / `npm run dist`；已移除 bridge 构建脚本、`sidecars/` 目录及打包条目，价格 JSON 与模块由应用 ASAR 打包。

### 5.6 作业批阅集成

- 工作台入口与视图标题为「作业批阅」（`__homework_variance__`、`integrations/homework-variance`），界面为工作台原生双栏视图（布局移植自原独立页面，该页面已退役：2026-10-12 界面原生化）。批阅台第 1 部分字段顺序为作业页 URL → Cookie → Authorization JWT。
- 第 4 部分「评分标准分析」当前默认隐藏（工作台 `index.html` 的 `#homework-variance-view` 内 `#rubricSection` 带 `hidden`），`use_rubric` 复选框默认不勾选，新建任务不再默认带入评分标准；后端 `/api/analyses*` 分析与确认接口保留，重新启用只需移除该段落的 `hidden` 属性。
- `integrations/homework-variance/polymas_grade_engine.py` 保留原项目的批阅状态机：`init` → 多轮 `next` / 平台轮询 → `report`；评分以平台返回产物为准，再计算均值和总体方差。
- 评分解析统一使用 `score-breakdown.v1`：题卷读取 `questionScores`，论文/报告读取 `dimensionScores`，并保留总分、满分、分项得分、分项满分、缺失警告和评分模式；新任务把规范化结果写入每轮状态。
- `GET /api/jobs/{job_id}/score-breakdown?file_index=<n>` 返回单份答卷的逐轮总分与分项矩阵，接口只返回分数、状态和脱敏元数据。旧状态会按需读取对应 `runs/*_run<n>.json`，必要时重新解析归档中的平台产物，不要求重新批阅。
- Excel `评分表` 现在包含总分/分项、满分、每轮得分、均值、总体方差、有效轮次和数据状态；`批阅明细` 保留每一轮的分项列，论文/报告不会退化为只有总分。
- 每份作业在 `reports/report_<file_index>.pdf` 固定维护一份文本型批阅报告，取最早有效成功轮次，报告结构由 `grading-report.v1` 规范化；首次生成后来源轮次稳定，不跨轮拼接。`grading_report.py` 只白名单提取题卷/维度分数、评语、建议和字数，不携带答卷正文或认证字段；PyMuPDF 使用系统中文字体并嵌入 PDF。
- `POST /api/jobs/{job_id}/grading-reports/{file_index}/download` 复用引擎随机令牌（由主进程代理在请求头携带），结果行下载 PDF 时经系统保存对话框落盘；新任务由 `cmd_report()` 在 Excel 后生成，旧任务在首次下载时惰性生成。manifest 仅记相对文件名、状态和来源轮次；任务状态只额外返回 `report_available`、`report_status` 和 `report_source_run_index`。总分-only 且没有可识别题卷/论文结构时禁用下载，不伪造报告。
- `integrations/homework-variance/web_server.py` 是 API-only 的批阅引擎服务（仅 `/health` 与 `/api/*`，静态页面与根路由已退役）。它由 `main.js` 懒启动，监听 `127.0.0.1` 的动态端口，令牌只存在于主进程；所有 `/api/*` 路由在工作台模式下必须带随机令牌；报告下载检查任务已完成、`file_index` 有效并把 PDF realpath 限制在任务 `reports/` 子目录。
- 批阅界面为工作台原生视图（`#homework-variance-view`，布局与控件移植自原独立批阅页面，该页面已退役：2026-10-12 界面原生化）：上传、任务历史、进度卡片和报告/Excel 下载都在原生视图内完成，数据与下载全部经 `homework-variance:*` IPC 由主进程经 `homework-variance-client.js` 代理调用引擎（token 仅主进程、renderer 零 fetch/零令牌）；报告/Excel 下载走系统保存对话框，结果行每份答卷只渲染一个报告按钮。
- 批阅台宽屏使用可伸展双栏；评分矩阵自身横向滚动，答卷列保持可读并支持按需展开分项；历史任务列表限制在视口相关高度内纵向滚动，接口仍保留最多 50 条历史记录。
- 评分标准前置链路由 `POST /api/analyses`、`PATCH /api/analyses/{id}`、`POST /api/analyses/{id}/approve` 和 `sync-preview` 组成：来源正文先经过 `rubric_analysis.py` 归一化为题卷（逐项评分）或论文/报告（维度评分），前端逐项编辑并要求来源证据后确认。
- `analyses/<analysis_id>/` 只保存来源文件、抽取正文和 rubric；分析接口不接收 JWT/Cookie。确认后的 `analysis_id` 会写入批阅任务配置/元数据，当前平台写回故意停留在脱敏映射预览，未确认真实接口协议前不发起远端写入。
- 任务配置、平台凭证、上传文件、状态文件、评分表和可选 `secrets.json` 位于 `app.getPath("userData")/homework-variance`，不是源码目录；仓库只提交引擎、服务与示例凭证配置。
- 运行器默认使用工作台内置的可移植 Python 运行时（`runtime/python`，由 `npm run runtime:build` 生成，随 `extraResources` 打包、下载缓存已过滤，内含 `requirements.txt` 依赖与 winocr OCR 组件；候选顺序 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统 `python.exe`/`python`/`py -3`，spawn 前清理 `PYTHONHOME`/`PYTHONPATH`）。侧车与批阅引擎子进程均经 `-c` runpy 引导以适配 embeddable `._pth` 的 sys.path 隔离（同目录导入；两处引导需保持同步）。系统 Python 仅用于开发与单元测试；PDF/PPTX 正文提取依赖缺失时接口明确提示。
- 集成入口文档：`integrations/homework-variance/README.md`；Electron 边界契约测试：`tests/homework-variance-integration-contract.test.js`。

### 5.7 作业注入集成

- `integrations/homework-injector/core.js` 保留原项目的文档解析、题目切分、大模型生成和 Polymas 草稿写入。
- 评分标准生成由 `lib/pageFormat.js` 提供题型模板与结构化 JSON 提示，`lib/rubricQuality.js` 负责校验采分点合计、客观题 exact 约束、过程题拆分和平台文本格式化；旧版 `evaluationDescription` 仍可兼容，但会在结果摘要标记为 legacy。`core.js` 先按 `full`/`questions-only`/`document-rubric` 内容模式分流：仅题目模式不调用模型，直接从源文档生成最小题目评分项；文档直注模式由 `lib/rubricDocumentParser.js` 确定性解析“题目、参考答案、得分点、扣分点、批阅说明”，校验每题得分点合计、声明总分和平台长度后直接写入；完整模式的小文档按题型控制批次并对漏题/坏 JSON/校验失败执行单题重试，大文档/OCR 使用 3 题混合批次和有界并发，限制每题/每批输入长度，轻微分值失配先确定性修补；超时/连接失败不拆批，连续两批失败会熔断剩余请求并使用带 `rubricWarnings` 的本地保底项，不让单题无限重试拖垮整单。
- `lib/fileParser.js` 对 DOCX 的 HTML/Markdown/纯文本候选统一扫描题号，不再按单一正则族择一；支持数字点号、反斜杠转义点号、顿号、`第 N 题` 和 `N-M` 混排。解析完成后 `validateQuestionSet` 对源题号与最终题号做缺失/多余校验，失败时在任何平台写回前中止。
- 图片型章节 DOCX 进入 Windows OCR 后，会先归一化中点/中文连接符等题号变体；同章节题号形成主簇时过滤科学计数法、单位字母和解题步骤产生的伪标记，并从“如题 10一9图”这类内联图注恢复缺失题号。题号选择在整份 OCR 文本上完成，避免前半章被后半章的伪题号挤掉。
- 题卷 `scorePolicy` 默认是 `source`：从题目标题首行提取“本题/满分/（N 分）”整题分值，未标分题才使用默认值；`total` 和 `manual` 仍可显式选择。`parseSummary` 返回题号、源分值、未标分题和 DOCX 媒体/提取警告，`sourceMark`/`scoreSource` 只用于本地审计，平台配置发送前会剥离。
- DOCX 图片由 `lib/docxAssets.js` 按 Mammoth HTML 中的出现顺序建立富文本块和 asset id；OOXML 尺寸用于恢复显示比例，PNG/JPG 直接上传，EMF/WMF 通过受控 `render-vector.ps1` 转 PNG。对于图片本身承载题号的 OCR-only DOCX，Python 侧同时返回逐图片片段，解析器按题号把每个 asset 归入题目；`core.js` 再把没有 Mammoth 富文本块的图片追加到题干。`polymasClient.js` 只允许固定 `/basic-resource/file/easy/upload`，成功后将 `ossUrl` 写入 `questionStem` 的 `<img>`；Mammoth 的 VML/OLE/图片警告仍进入实时日志和结果摘要，便于人工复核复杂公式、电路图。
- `homework-injector-service.js` 是主进程内的服务层：承载 getModels/llm-settings/testLlm/runInject 编排（临时 Cookie/JWT 写入 `userData/homework-injector/tmp` 并在结束后删除；LLM 密钥仅在整单成功后才保存）；renderer 原生视图（`#homework-injector-view`，宽屏双栏/窄窗单栏、结果/日志区域内部滚动、31 题等全量折叠查看、评分细则 Markdown 经 Blob 下载；动态文本一律经 `escapeHtml` 转义；默认模型 `gpt-5.6-luna`，刷新列表保留手选值）；IPC 通道清单：pick-files/models/llm-settings:get|save/llm:test/inject:start + `homework-injector:event` 日志流；旧网页界面与独立分享包已随界面原生步骤退役。
- 原生视图的文件列表显示每个所选文件的原始文件名，提供带无障碍标签的「移除」和多文件「清空已选文件」操作；操作只重建本次待注入的选择，不触碰电脑上的源文件。名称为空时使用原始文件名，描述为空时由 `core.js` 根据标题、题量、总分和内容模式生成默认说明。
- 运行时临时 Cookie/JWT 位于 `app.getPath("userData")/homework-injector`（`tmp/`，用后即删），不是源码目录；OCR 缓存默认写入 `userData/homework-injector/tmp/ocr_cache`，未配置数据目录的独立调试回退系统临时目录，避免在集成源码树生成 `tmp`。
- 运行前需要 Windows x64 和 `integrations/homework-injector/package.json` 中的完整依赖（打包前已安装的 `node_modules` 随 extraResources 随包）；注入引擎在主进程内运行，无独立服务可启动，目标机器无需安装 Node.js。`@napi-rs/canvas` 是 PDF 解析的显式依赖；`fileParser` 在加载 pdfjs 前验证并补齐 DOMMatrix/ImageData/Path2D；图片型 DOCX 的 OCR 经 `PERSONAL_WORKBENCH_INJECTOR_PYTHON`（随包的内置 Python 运行时）→ `PERSONAL_WORKBENCH_PYTHON` → 系统 `python` 依次回退，失败时温和降级为纯文本。
- 集成入口文档：`integrations/homework-injector/README.md`；Electron 边界契约测试：`tests/homework-injector-integration-contract.test.js`。

## 6. 任务与文件数据流

1. 用户在任务中心创建或导入任务。
2. 开始任务后，主进程在下载根目录下建立任务文件夹，并通过 `task:active-update` 注册当前任务。
3. 符合来源域名和流水线步骤的下载进入任务文件夹；没有活动任务时回到系统 Downloads 行为。
4. 任务舱选择 Markdown/TXT/DOC/DOCX/PDF 剧本后，主进程按大小和文本提取约束读取源文件，调用固定 AI 网关生成候选 `cards.md`；renderer 先解析并校验卡片，只有用户确认后才写入当前任务文件夹，并把成功生成记录保存在有界历史中。
5. `fs.watch` 观察活动任务文件夹，任务舱读取 `dialogue.json`、`eval_report.pdf`、`cards.md` 等产物。
6. 任务中心异步 `listTaskFiles` 回扫未归档任务的产物徽章（对话/报告/卡片）；路径为空且发现标准文件名时可写回 `chatLogPath`/`reportPath`，已有路径不覆盖。
7. 评估报告下载完成：renderer 前台 toast；若主窗口未聚焦，主进程发系统 `Notification`（仅活动任务 `type=report`）。
8. 上传通过 CDP 文件选择器拦截，把已选文件注入网页；系统文件选择器作为降级路径。
8a. 作业注入视图经 IPC 调用主进程服务层；引擎就地解析文档（系统对话框选中的真实路径）、生成评分项并写回平台，日志经 `homework-injector:event` 事件流实时推送；不再有回环 HTTP 服务与令牌。引擎先解析并统一扫描题号、提取源分值和媒体警告，再做完整性校验，之后按 `full`/`questions-only`/`document-rubric` 分流。文档直注模式先按规范标题和字段别名解析完整评分细则，锁定源文档分值并在任何平台 API 写回前校验得分点合计、声明总分和长度；图片型 DOCX 的 OCR 题号会过滤公式伪标记、补回图注题号，并把逐图片片段映射到当前题目；`source` 策略把题头分值传入评分配置，`total`/`manual` 只有显式选择时覆盖（文档直注模式禁止覆盖）；LLM 评分标准按题型分批生成结构化 rubric，大文档使用有界并发、超时和有限补偿，避免单题重复等待；DOCX 图片先转为平台可上传格式并上传资源服务，再把真实 URL 回填到富文本题干；评分项展示名最后由 `ordinal`/`type` 策略生成，源题号仍用于匹配；审计摘要随结果返回。
9. 任务舱托盘可对任务夹内文件重命名（`tasks:file-action` + `resolveTaskPath`）；图片裁切覆盖原路径（先写临时文件再 rename；`webp` 输出为同主名 `.png` 并删除原文件）。
10. 任务结束后按用户选择清理临时任务目录；任务记录保留必要的状态和产物路径。
11. 训练助手从活动任务 `cards.md` 读取剧本，先通过主进程读取当前平台配置和开始/结束节点生成 dry-run；平台节点、连线、配置、评价项和背景图写入均由固定 IPC 顺序执行，界面确认后才调用写端点，失败返回 partial 清单。
12. 周报中心只读取当前任务，生成可编辑快照；保存周报不会改变第 1 至 11 步的数据。

## 7. 安全边界

- 主窗口使用 context isolation，普通 webview 不拥有 Node.js 能力。
- 工作台 session Token 只允许注入本地项目或 `localhost` / `127.0.0.1` 页面；普通外网网页不能读取。
- 本地 HTTP 服务默认监听 `38924`，敏感路由需要 session Token。
- `local-apps` 静态服务和 `temp/tasks` IPC 必须进行绝对路径边界检查，不能只用字符串前缀比较。
- 主进程的路径包含判断只有一个事实源 `safe-paths.js` 的 `resolveContained`（`main.js` 顶部 require）：它先 `realpathSync` 解析符号链接/junction 再比对，解析失败时退化为 `path.resolve` 继续比对并返回 `null`（fail-closed，`null` 即「拒绝」）。**不要在 `main.js` 里再写第二份 realpath 包含判断** —— 曾存在的重复实现两个 `realpathSync` 都没有 try/catch，在活动任务目录消失时抛 ENOENT，异常位置恰在上传校验读取「已批准路径」兜底之前，导致用户亲自选中并已被主进程批准的文件也被拒。该约束由 `tests/security-v34-regression.test.js` 与 `tests/adversarial-regression.test.js` 锁定（禁止重新出现 `function resolveContainedRealPath`），行为由 `tests/upload-approved-path-boundary.e2e.js` 锁定。
- 扩展 API 按扩展 ID、manifest 权限和 host permission 门控；修复扩展问题时不能把权限扩大到 `<all_urls>`。
- 能力训练只剩扩展桥一条通道：`parseTrainingUrl` 只接受 HTTPS 精确平台域名并解析 task/course/Pro 标记；扩展请求必须同时满足 manifest `tabs` 权限、host permission、当前活动 webContents、Pro URL 与 taskId 一致，命令固定为 connect/send/poll/close，工作台不代理平台 Cookie/Authorization 给 renderer。
- 剧本转卡片只允许主进程原生选择器选取 `.md`/`.txt`/`.doc`/`.docx`/`.pdf`，源文件上限 256 KiB，`cards.md` 上限 2 MiB；renderer 不能提交任意源文件路径或写入路径。DOC/PDF 解析为本地有界 best-effort 文本提取，复杂样本必须人工复核。
- AI 密钥和网关请求只在主进程执行；生成内容先在 renderer 通过既有 `cards.md` 解析器校验，保存目标固定为当前活动任务目录的 `cards.md`，覆盖已有文件必须经用户确认，不自动提交到平台。
- 诊断事件在落盘前统一脱敏：URL 去掉 query/hash、用户目录归一化，Bearer/API key/JWT/Cookie、请求/响应正文、终端输入输出、剪贴板、网页正文和表单值不进入新日志。`extension-debug.log` 继续作为旧的只读历史文件保留，扩展事件只同步一份摘要到新日志。
- 日志大厅的源码证据只经过 `diagnostics-source.js` 固定白名单、规范路径、扩展名和 6 文件/80 KiB 限制；导出目录由主进程系统选择器产生。AI 请求使用普通 Chat Completion，不提供 tool/function calling，模型只能读取已批准证据并生成文本建议，不能修改源码、写业务数据、执行命令或重启应用。
- 截图最大 1920 像素宽、4 MiB，始终先在日志大厅预览；视觉协议仅接受受控 `data:image/*;base64`，明确视觉不支持才降级为文本并标注“AI 未查看截图”，鉴权/网络/超时不做视觉降级。
- Codex 现场会诊默认关闭；MCP 只提供一个无参数只读工具，不暴露网络端口、写操作、控制操作或任意路径。读取必须同时满足固定 10 分钟 TTL、签发工作台进程仍存活、共享指针未变化、事件包 realpath 位于 `userData/diagnostics/incidents` 内；截图/源码共享开关在观察器侧再次执行，不能只依赖 UI。
- Token 统计核心不启动任何子进程：renderer 只能提交 provider、日期、model、format 等白名单参数，不能指定路径、方法名或命令。账本、游标与备份固定写入 `userData/tokenbox`；源日志只读，且不跟随符号链接。relay content 在主进程与核心内均限制为 50 MiB，持久化仅保留规范账单字段与哈希，导出对不可信文本做公式注入防护。
- 作业批阅引擎只由主进程启动，固定绑定 `127.0.0.1` 动态端口；主进程生成随机令牌且 token 只存在于主进程，Python 服务保护所有 `/api/*` 路由，renderer 不可指定任意 Python 命令、端口或数据目录，也不含 fetch、端口或令牌；报告与 Excel 下载经系统保存对话框落盘。
- 作业注入引擎在主进程内运行，renderer 只能经 IPC 白名单通道（pick-files/models/llm-settings:get|save/llm:test/inject:start + `homework-injector:event` 日志流）提交结构化参数与用户经系统文件对话框选择的本地文件路径，不可指定命令、端口或数据目录。
- 作业注入解析阶段不读取或回传 Cookie/JWT；临时 Cookie/JWT 仅写 `userData/homework-injector/tmp` 临时文件并在注入结束后删除，源题号完整性校验在任何平台 API 写回前执行。图片上传只使用固定资源接口，凭证沿用用户 Cookie，返回的 `ossUrl` 才能进入平台题干；DOCX 媒体警告与上传计数只进入本地日志/结果摘要，不改变凭证边界。
- 作业批阅引擎限制任务编号、单文件大小和文件数量；评分表下载路径限制在对应任务目录内，批阅报告还会校验任务目录与 `reports/` 子目录 realpath、忽略 manifest 中的任意文件路径，并通过每个作业的锁保证重复/并发请求复用固定 PDF，不让下载路由带出数据根目录。
- 不同外层入口的 partition 仍隔离，同入口内部页直接共享 partition、Cookie 和同源 localStorage；popup 只创建或复用本入口内部页，不执行 Cookie 复制。`tab:session-adopt-cookies` IPC 仍保留但 popup 不再调用，既有安全限定不变：复制只在主进程执行，渲染层只能提交来源/目标两个标签 ID，两个会话都必须已准备、目标分区必须为空（防跳用），逐条 best-effort 写入并只记录复制数量，不回传任何 Cookie 值，也不在日志中记录 URL 或 Cookie 内容。
- 网页用户输入通知（`webview:user-input`）是主进程到渲染层的单向只读事件，来源为 guest webContents 的 `input-event`（仅 `mouseDown` / `keyDown` / `touchStart`），payload 只有 `webContentsId`，不携带页面数据。
- 每个工作台会话（主窗口默认会话与所有网页标签分区）在 `web-contents-created` 时安装统一权限策略：摄像头/麦克风/地理位置/通知/MIDI/HID/串口/USB/空闲检测/键盘锁/扬声器选择/窗口管理/文件系统/屏幕捕获等设备与注入面权限一律拒绝，请求（`setPermissionRequestHandler`）与查询（`setPermissionCheckHandler`）共用同一判定；仅宿主 `file:` 页面与 `chrome-extension:` 扩展面板保留剪贴板读取（受控粘贴与扩展流程依赖），全屏、指针锁、`clipboard-sanitized-write`、EME 和存储访问等浏览器式能力不受影响；拒绝事件按权限+origin 去重（上限 50）记录为诊断事件 `permission-denied`，不写入页面 URL、Cookie 或页面数据。
- 所有用户路径、Cookie、Token、扩展目录和调试日志都不应写进 Markdown、测试夹具或 Git 提交。

安全相关代码变更必须至少运行静态安全回归、HTTP 安全 E2E，并记录结果；不能只凭“页面看起来正常”结案。

### 7.1 Adversarial review remediation (2026-07-25)

- Desktop application launch is main-process gated by canonical realpath, approved extension, and a persisted allowlist populated only by the file picker or dropped-file registration.
- `prefs:set-workbench` cannot set `todoFilePath`; the main process accepts only a canonical existing `.txt` selected by the dialog for read/write.
- Upload injection accepts canonical files inside the captured active task folder or paths approved by the main-process picker; cookie HTTP access requires an explicit `http`/`https` URL.
- Local webviews receive a per-tab scoped token with no cookie route; the full session token is not exposed through the renderer preload.
- Weekly report generation filters tasks by `periodKey` and retains orphan source rows. Completed imports receive `completedAt`; same-lane reorder preserves status.
- Artifact refresh treats disk state as authoritative, retargets renamed paths, clears deleted paths, and the fixed-port local server reports startup failures through IPC and a toast.

## 8. 测试与验收

在 `personal-workbench` 目录执行：

```powershell
npm run check
npm test
npm run test:e2e
npm run test:all
npm run pack
npm run dist
```

当前 E2E 覆盖：启动冒烟、日志大厅与只读 AI 诊断、卡片舱、P1 缺陷、HTTP 安全、主题和 webview 生命周期、下载归档、页面标签（popup 只新增所属入口内部页、后台页不激活、同入口当前地址去重与共享会话、不同入口隔离、真实标题与兜底、常驻切页不重载、内部关闭及最后一页重建 home、隐藏栏保留 pages、弹层关闭）、会话恢复（内部页与 activePageId、非 home 当前地址与未选页懒加载、home 从入口配置 URL 启动而不重放深页）、瞬时 webview 加载失败恢复、教师平台持久化路由归一化、网页查找/替换、普通文字到真实角色的原生剪贴板粘贴、任务专注/完整视图、任务重启恢复、任务状态/子任务、周报生成与持久化、AI 导入、`tests/agent-chat.e2e.js`（模型接入+对话：设置 URL→获取模型→流式对话→重启续聊→行内重命名，串行单独跑）、`tests/agent-approval.e2e.js`（审批管道：always 必问、allow/deny 与取消、工具卡与历史重建，串行单独跑）、`tests/agent-skill-integration.e2e.js`（技能面板、勾选注入与重启持久化、目录名身份，串行单独跑）、`tests/agent-memory-integration.e2e.js`（记忆注入/面板 CRUD/重启持久化/开关消费，以及 write_memory 工具端到端：tool_call→tool 结果进下一请求→落盘含标记→面板可见，串行单独跑）、`tests/agent-context.e2e.js`（meter/面板窗口口径 128k↔256k、运行后口径一致、手动压缩与摘要块重启保留，串行单独跑），以及批阅台分项评分/宽屏/历史滚动回归（2026-10-12 起为原生视图 + mock HTTP 引擎 + 保存对话框覆写）；本轮完整测试结果以交付报告为准，真实平台写回仍属于人工验收范围。
`tests/diagnostics.e2e.js` 使用隔离 userData 和本地假网关覆盖实时事件、筛选、长时间线内部滚动、AI 配置状态、无错误布局快照、原活动视图采集、截图预览/取消、显式十分钟共享、权限缩小后撤销、未点击前不出网、文本降级、网关失败对话留痕、固定报告、按当前范围复制/导出、徽标、持久化恢复与冷启动关闭共享（25/25）。扩展 Pro 自动驾驶桥的命令 allowlist、host/taskId 校验与页面脚本固定 WSS 由 `tests/training-pro-autopilot-bridge.test.js` 覆盖；平台 URL 解析只保留 `tests/training-platform.test.js`（含「请求校验面已删除」守卫）。

作业批阅集成的本地验证：

```powershell
python -m py_compile integrations/homework-variance/grading_report.py integrations/homework-variance/web_server.py integrations/homework-variance/polymas_grade_engine.py
python -m pytest integrations/homework-variance/tests -q
node tests/homework-variance-score-breakdown.e2e.js
node --test tests/homework-injector-parser.test.js tests/homework-injector-rubric.test.js
```

另有一次不接触平台网络的 Uvicorn 冒烟：健康检查返回 `200`；无令牌访问 `/api/jobs` 返回 `401`；带令牌可读取空任务列表；本轮 API 测试还覆盖新状态分项矩阵、旧归档回读和令牌保护，Electron E2E（原生视图 + 测试进程内 mock HTTP 引擎 + 保存对话框覆写）覆盖宽屏双栏、分项展开、50 条历史列表内部滚动与报告字节落盘。真实批阅仍需要用户提供有效的 Polymas 作业 URL、JWT/Cookie、作业文件和平台登录态，不能用离线契约测试替代。

2026-07-24 洁癖收尾核对结果：`npm run check` 通过；`npm test` 通过（69/69）；`npm run pack` 通过，但因当前机器没有 Rust MSVC `link.exe`，构建产物不包含 `tokenbox-bridge.exe`。最近一次完整 E2E 尝试中，启动冒烟通过，随后 `cards-bay.e2e.js` 长时间无输出，已停止该测试进程，因此不能把 `npm run test:e2e` 或 `npm run test:all` 标记为全量通过。

2026-07-24 作业批阅集成后的最新回归：`npm test` 通过（70/70）；隔离 Electron 点击「作业批阅方差」并加载本地 iframe 通过（该 iframe 形态已退役：2026-10-12 界面原生化为原生视图）；`npm run pack` 已确认 `resources/integrations/homework-variance/web_server.py` 存在。`npm run test:all` 已通过冒烟、卡片舱和 P1 缺陷，随后在既有 `security-http.e2e.js` 以 8/10 失败停止：正确 session token 访问 `/tabs` 仍返回 401，以及联接目录安全用例返回 404 而不是测试期望的 403；这两项不属于本次作业批阅改动，仍不能把全量 E2E 标记为通过。

2026-07-28 最新回归：上述安全 E2E 失败已确认是生产工作台与测试实例争用固定 `38924`，请求误入生产实例所致，并非 token 或联接目录保护失效。测试改用随机 loopback 端口后，`npm run test:all` 全量通过：单元/契约测试 89/89，E2E 从启动冒烟到周报流程 111 项断言全部通过；用户的生产工作台可在测试期间保持打开。

2026-07-28 导入 7 项修复后的回归：`npm test` 通过（155/155，含新增 `tests/ai-import-regression.test.js` 契约测试与按新语义重写的 `tests/parse-todo-lines.test.js`）；`npm run test:e2e` 全链通过并新增 `tests/ai-import.e2e.js`（19/19：隔离 userData/任务文件 + 本地随机端口假网关，覆盖预览分组、冲突候选选择、逐字段编辑、AI 合并、真取消、应用落盘）；`git diff --check` 无空白错误。

2026-09-17 Token 统计原生化后的回归：`npm test` 483/483（1 项符号链接权限用例跳过）；`node tests/tokenbox-native.e2e.js` 合成夹具 12/12；`TOKENBOX_LIVE_PROBE=1` 真实日志只读探针 8/8（账本 21,056 事件与源日志逐 `event_id` 一致，审计如实为 `ATTENTION`，唯一未通过项是 6 个未定价模型）；其余 Electron E2E 通过（当时 `training-assistant.e2e.js` 与 `training-session-history.e2e.js` 因依赖本机已登录的真实教师平台页面超时失败，这两个文件随后已随能力训练助手一起删除）。

2026-09-17 Token 统计新增 Grok / Hermes 与界面改版后的回归：`npm test` 497/497（1 项符号链接权限用例跳过，含新增 `tests/tokenbox-hermes.test.js` 与更新后的契约断言）；`node tests/tokenbox-native.e2e.js` 合成夹具 13/13，夹具包含 Codex / Claude Code / Grok 三类日志与一个临时 `state.db` 用量库，核对了 7 天与全时段合计、来源筛选（Codex 150 / Claude Code 170 / Grok 150 / Hermes 350）、环形图分段与图例、来源徽标排序、证据弹窗开关、维护菜单内运行审计（PASS）与菜单保持展开、导出、导入对账、备份与重建；界面在隔离 Electron 中逐一截图核对（主卡渐变、环形图悬浮提示、来源徽标配色、维护菜单状态行、证据弹窗与遮罩）。Hermes 的真实 `state.db` 只由用户在本机手工验收，自动化夹具始终写入隔离目录，不读取真实库。

人工验收仍然重要的场景：

- 真实浏览器中的扩展注入和重新打开扩展后的行为。
- 外部扩展的 Pro 自动驾驶桥：在真实 Pro 页面完成 connect、send、poll、close，并确认平台只有平台自己的一条 `trainV2`；切换网页或内置视图后旧通道关闭。
- 扩展回退路径：工作台扩展设置仍能从插件 `dist` 加载，不删除或覆盖插件源码/dist。
- 报告下载完成后：前台 toast；窗口在后台时 Windows 系统通知（依赖通知权限与专注助手设置）。
- 企业微信文档对完整周报 HTML、表格 HTML/TSV 剪贴板的实际粘贴效果；目标编辑器可能选择新建表格或按 TSV 填充已有表格，这是第三方粘贴策略，应用无法强制改变。
- Token 统计首次扫描本机 Codex / Claude Code / Grok 日志与 Hermes 用量库、筛选结果与重启后的账本复用需要在本机手工验收；自动化夹具使用隔离的合成日志与临时用量库，`TOKENBOX_LIVE_PROBE=1` 的只读探针会扫描真实日志但把账本写入隔离 userData，不修改源日志，也不读取真实 Hermes 库。
- 作业批阅需要手工验收 Python 解释器/依赖、平台认证、真实上传、批阅轮询、方差结果和 Excel 下载；自动化测试只验证 Electron/Python 边界和本地令牌，不读取真实 Cookie、作业或平台数据。
- 桌面 `打开个人工作台.vbs` 一键启动（无黑窗、独立进程）；开发态 `npm start` / 独立 `electron.exe .`；`node-pty` 与不同代理/登录态下的启动。

任何测试失败都应先保存错误日志和复现步骤，再修改代码；不要为了让测试变绿而删除测试或放宽安全边界。

## 9. Git 版本控制规则

### 分支与提交

- 功能开发、缺陷修复和重构使用 `codex/<topic>` 分支；本项目当前使用 `codex/personal-workbench-redesign`。
- 提交信息使用简短前缀：`feat:`、`fix:`、`refactor:`、`test:`、`docs:`、`chore:`。
- 一个提交应能说明一个可回滚的逻辑单元；如果代码、测试和文档属于同一功能，可以放在同一提交。
- 发布或交接前创建可读 tag，例如 `personal-workbench-stable-YYYY-MM-DD`。

### 提交前检查

```powershell
git status --short --branch
git diff --check
npm run test:all
git diff --stat
```

提交时显式选择源码、测试和文档。除非用户明确要求，不要把以下内容加入提交：

- `tasks/weekly_tasks.json` 和其他个人任务数据。
- `personal-workbench/temp/`、下载文件、截图和运行日志。
- 本机扩展路径、Cookie、Token、API key 和用户目录。

### 本次维护约定

本手册是“当前状态”文档，不是一次性方案。以后每次新功能或 Bug 修复完成后，必须同步：

1. 更新“当前功能状态”表和受影响的架构/数据流说明。
2. 在“变更记录”增加日期、类型、行为变化、关键文件和验证命令。
3. 新增或更新对应回归测试；若只能人工验证，明确写出缺口。
4. 维护 `personal-workbench/README.md` 或相关规格书的入口链接，避免出现多个互相矛盾的现状描述。
5. 提交前重新阅读本节，确认没有把本地数据或秘密带进版本库。

## 10. 当前风险与后续方向

### 已知风险

- `main.js` 和 `renderer.js` 仍是较大的编排文件；后续重构必须保持 IPC 契约和 E2E 行为不变。
- Token 统计的原生核心与渲染层都在工作台仓库内；源日志解析异常时保留用量并产生警告，不会静默丢弃事件或退化为猜测。
- 作业批阅默认使用内置可移植 Python 运行时（`runtime/python` 随包分发，含 FastAPI/PyMuPDF/winocr 等依赖；`npm run runtime:build` 构建），不再要求目标机器安装 Python；系统 Python 仅用于开发与单元测试。
- 作业批阅视图仍需要用户输入平台 JWT/Cookie；引擎只保证本地服务边界（token 仅主进程）和数据目录隔离，不负责刷新或验证平台登录态。
- 扩展兼容层依赖第三方扩展版本、登录态和平台页面结构，自动化测试不能覆盖所有真实页面变化。
- 平台字段注入是辅助能力，selector 映射失效时应提供明确反馈，而不是静默写入。
- 周报目前没有企业微信/腾讯文档 API 直连，也没有多人协作冲突合并；它是本地快照 + 剪贴板工作流。
- DOCX 导出保留周报表格结构；企业微信/腾讯文档的实际粘贴行为仍由目标编辑器决定，表格专用复制通过 HTML + TSV 提高兼容性但不承诺填充每一种已有表格。
- 系统通知依赖 Windows 通知权限与专注助手；失败时静默，不阻塞下载归档与前台 toast。
- 任务卡产物回扫依赖 `listTaskFiles` 与内存 cache；任务很多时靠 debounce + 仅未归档任务回扫控制 IPC 频率。
- 图片裁切覆盖原图不可撤销；`webp` 会变成 `.png`，需在真实样本上确认平台是否仍接受。
- 完整 E2E 会启动多个 Electron 实例，开发时应使用测试隔离环境，不能让夹具污染真实用户数据。
- 完整 E2E 会占用较多时间并顺序启动多个 Electron 实例；必须保留随机端口和独立 userData/task/download 根目录，防止测试请求或夹具落入用户正在运行的工作台。
- `regression-checklist.md` 末尾未关闭风险表的「描述」与「位置」两个字段都出现过错误（#15 结论与运行时实际行为相反、#16 位置指向不含该代码的函数、原 #8 描述被真机探针证伪）。处理该表条目时必须先按位置字段实读代码确认缺陷成立再动手，不要仅凭描述改代码。
- 审计日志（`agent-audit-log.js`）写满 8MB 上限后返回 `{ok:false}`，模块内无任何轮转/截断/清理，三个调用点均 `try{}catch{}` 并丢弃返回值 —— 文件一满，子代理工具调用审计会永久且不可见地停止，而手册把它定位为防篡改记录。该上限目前也无测试覆盖拒绝分支。**尚未修复**。
- 亮色主题（晴空/晨雾/樱绯）的 `--ok` 等状态色 token 本身对比度约 4.3:1，略低于 WCAG AA 的 4.5:1，影响全库约 20 处状态文本；这是调色板层面的既有问题，不是单个视图的问题，修它要动主题 token，需单独评估。
- `homework-variance-client.js` 不在 `npm run check` 的语法校验链里。
- **扩展 API 响应体大小上限已失效（2026-10-23 死代码清理时发现，未改）**：`main.js` 的扩展 API 代理（`api-request`）在 `972ab39` 时用 `readResponseTextLimited(response, MAX_TRAINING_RESPONSE_BYTES)` 读响应，有大小上限防 OOM；`243a5a3`（2026-10-10，P1 agent 那次）把它改成了裸 `await response.text()` 并删掉了 `MAX_TRAINING_RESPONSE_BYTES` 常量，只剩 `readResponseTextLimited` 函数孤悬无人调用。即平台返回超大响应时主进程会无限制读入内存。**清理时刻意没有删这个函数，也没有擅自恢复调用**——删它等于默认放弃这条防护，恢复它则是改安全行为，两者都应由人决定。要恢复只需把该调用点改回 `readResponseTextLimited(response, 上限)` 并重新定义上限常量。
- **作业批阅「评分标准分析」面板未接线（2026-10-23 死代码清理时发现，未删）**：`index.html` 的 `#analysisPanel`/`#analysisState`/`#analysisBadges`/`#analysisSummary`/`#analysisWarning`/`#analysisNote`/`#rubricItems`/`#rubricSourceFile`/`#btnAnalyzeRubric`/`#btnApproveRubric`/`#btnSyncPreview` 共 11 个元素，全库（含 `renderer.js`、`homework-variance-client.js`、所有测试）零引用，按钮点了没有任何处理器。但同区块的 `#use_rubric`/`#analysis_id` 是接线的（`renderer.js` 的 `hvUseRubric`/`hvAnalysisId`，勾选后真的把 `analysis_id` 发给后端），后端 `integrations/homework-variance/rubric_analysis.py` 也认 `rubricItems` 字段，迁移计划 `docs/superpowers/plans/2026-10-10-homework-tools-native-migration-step4.md` 更明确要求保留全部 id。**判定为未完成的迁移，不是死代码，故保留**。后续要么补完渲染与事件绑定，要么连同计划一起明确作废再删；不要只看「零引用」就删。
- `tests/agent-tool-executor.test.js` 的杀树竞态在 Windows 上失败（「慢脚本被终止后不应再写出 marker 文件」）。**2026-10-21 更正：原记「单独连跑 3 次均通过」已不再成立**——当日单独运行即 33 通过/1 失败，并非只在并发跑全量时偶发。已用 stash 回退到 HEAD 原状复测，结果同为 33/1，确认属预先存在缺陷、与第 4 批改动无关，但**不要再按「偶发 flake」对待**：它现在是稳定失败，需要单独排查（Windows 下杀进程树后子进程仍完成了 writeFileSync，疑为 taskkill 返回与子进程真正退出之间存在窗口）。
- `tests/page-tabs.e2e.js` 第 16 组（`:152` 选中入口页后断言内部页 URL，实际得空串）在 **HEAD 原状同样失败且报错完全相同**，已于 2026-10-21 用 stash 回退实测确认，属预先存在缺陷，不是第 3 批性能改动引入；尚未定性是夹具时序还是产品缺陷，排查前不要把它当成本批回归。
- `tests/task-persistence.e2e.js` 的 `pending finish cleanup` / `pending task deletion` 两项（`cleanupPending` 未被清理）在 **HEAD 原状连跑两次均 4/2**，同日用同样方式确认为预先存在的 flake；该链路走 `cleanupTaskFolder`，与 `tasks:list-files` 异步化无关（测试内零命中）。偶尔会跑出 6/6，**所以单次通过不能作为「已修好」的证据**，判定必须连跑并与 HEAD 对照。

### 推荐顺序

1. A/B/C 与近期拖拽/托盘/裁切修复已落地；继续人工验收企业微信粘贴、Windows 后台报告通知、裁切覆盖与拖拽收尾。
2. `regression-checklist.md` 末尾未关闭风险表现仅剩 #12（待办写回覆盖外部改动）与 #16（本地服务器 404/500 状态码语义）两项，均为 P3；#14 已修复关闭、#15 已证伪删除。处理前先实读代码确认缺陷成立。
3. 在不改变 IPC 的前提下拆分任务状态、文件总线、扩展兼容和报告生成模块。
4. 只有在真实需求明确后，才评估企业微信/腾讯文档的官方接口或导出格式。

## 11. 变更记录

| 日期 | 类型 | 内容 | 关键文件 | 验证 |
|---|---|---|---|---|
| 2026-11-13 | fix | 多账号标签下扩展（Hike Teaching Center）反复重启：`tabs.query` 的 polyfill 无视 filter 恒回一条，且 id 写死 `9999`，插件 background 的三级回退（活动标签 → 同窗口 → 全部）全部退化成同一个结果；同时 `/active-tab` 返回的是 `tabInfoById` 里创建/上报那一刻的 URL，非活动标签不随导航刷新，插件按 URL 里的 `trainTaskId` 认训练页时会读到陈旧地址，误判成「换了页面」而重新初始化。改动：① `tabs.query` 尊重 `active`/`currentWindow`/`url` 过滤（url 支持 RegExp 与字符串）；② 回真实 `tabId`（映射为 Chrome 的 `id`），补齐 `active`/`currentWindow`；③ `/active-tab` 经 `liveUrlForTabId` 取 webview 实时地址；④ 只交出扩展自己那一页——每个网页标签是独立 partition、独立登录态，把别的账号页面递过去既越权也会让它切换目标。曾尝试新开 `/extension-tabs` 路由返回全量标签，因改动面与越权面都更大已撤销 | `main.js`、`tests/extension-tabs-query.test.js`（新增）、`package.json`（`test:extension`）、`tests/popup-compat-regression.test.js`（旧断言写死无参签名，已同步） | `npm test` 1116 项（1115 pass / 0 fail / 1 skip），与改动前基线一致；`npm run test:extension` 14/14；`npm run check` 74 个文件通过；4 处变异逐项验证（filter 失效 / id 回 9999 / 遍历全部标签 / 去掉实时 URL），各自只转红对应那条测试，无交叉污染；`tests/security-http.e2e.js` 无法启动（Playwright 用 `node_modules/electron/dist` 的二进制，受目录 ACL 影响，走 `npm run start:clean` 才正常），属既有环境问题非本次回归 |
| 2026-10-30 | fix | 工作台启动失败（Chromium 沙箱初始化）定位与绕行：`Documents`/`Downloads` 继承了非标准 ACE（`Everyone Deny DeleteSubdirectoriesAndFiles` 等），沿继承链覆盖整个 `ai-collab-hub`，Chromium 沙箱初始化读到这些 ACE 后命中 `EXCEPTION_BREAKPOINT`（`0x80000003`），进程以退出码 3 结束，**连 `--version` 都跑不起来**，失败发生在任何 JS 执行之前，因此与应用代码、杀毒软件均无关（AV 假设已被证伪：同一二进制复制到干净路径即 exit 0）；关键发现是**只有 electron 可执行文件所在目录的 ACL 有影响，仓库本身不需要搬走**，故新增 `scripts/start-clean.js`，把运行时指向 `~/.electron-dist/<version>/` 下的干净副本（经 `ELECTRON_OVERRIDE_DIST_PATH`，版本号由已装 electron 实际版本推导，不写死；按手册 §7 用 `os.homedir()` 而非硬编码用户路径），并保持 Chromium 沙箱开启 —— 未采用 `--no-sandbox`，因为 webview 承载外部网页，沙箱是其与系统之间的隔离层；**未修改任何文件系统 ACL**（用户明确要求）。沙箱复核：唯一无沙箱的渲染进程是工作台自身界面，源于 `main.js:1044` 既有的 `sandbox: false`（出自初始提交 `6701703`，2026-06-04，非本次改动，preload 需 Node 的常规写法，同时仍为 `contextIsolation: true` + `nodeIntegration: false`）；承载外部网页的 webview 只设 `webpreferences="contextIsolation=no"`，全库无 `nodeintegration`/`disablewebsecurity`，故外部网页的渲染进程**带沙箱** | `scripts/start-clean.js`（新增）、`package.json`（新增 `start:clean`）、`docs/PROJECT_HANDBOOK.md` | 新目录二进制自检 `--version` exit 0（坏路径下同一二进制 exit 3）；`npm run start:clean` 真启动成功（4 个 electron 进程，主窗口「个人工作台」，主进程命令行确认加载 `~/.electron-dist/36.9.5/electron.exe`）；沙箱分布复核 = 1 个无沙箱（应用界面）+ 其余 renderer/gpu/utility 全部 sandboxed，与干净路径探针下一致，诊断日志无新 `launch-failed`；`npm run check` 74 个文件通过；`git diff --check` 无空白问题；探针产物已按证据清理（`elec-clean-probe` 289MB、`.acl-probe` 232MB 及 4 个日志，均经 `git ls-files` 确认 untracked，共释放约 521MB） |
| 2026-10-29 | fix/test | 评分细则文档注入标准的**终审修复**（全分支终审由独立 reviewer 在 fresh context 执行，返回 1 Critical / 3 Important / 4 Minor，按「用户真实后果」重新定级后修 5 项）。**Critical：图片归属错乱。** `mergeRubricDocuments` 里按标题切富文本块的 `splitRichQuestionsByHeading` 外面套了一层「标记切题一个都没匹配上才执行」的守卫；而大题题干正文含 `1.` `2.` `23.` 时标记切题恰好会「匹配成功」，于是按标题切题永不执行——图片要么落不到任何题上，要么落到隔壁题上。这正是根因一的同一个坑在图片路径上的复发。修法：按标题切出来的结果无条件优先，标题定位失败时才退回标记切题。**Important 一：标题补序号会撞车。** 文档里同时存在两个 `计算题` 和一个本来就叫 `计算题2` 的标题时，给第二个 `计算题` 补出来的 `计算题2` 与既有标题同名，照样产生两个同名评分项。修法：除 `headingCounters` 外再记一个 `usedHeadingNames`，用 while 循环把序号顶到不冲突为止。**Important 二：去重键的前缀剥离过宽。** `headingCompareKey` 的 `^[^：:]{0,12}[：:]` 前缀剥离原本是为了让标题 `第一大题：单选题第1至3题` 能和题干首行 `单选题第1至3题` 对上，但它对题干行也生效：标题 `求下列极限` 配题干首行 `1．计算题：求下列极限` 时，剥掉 `1．计算题：` 后剩下的恰好等于标题，**整行真实题干被当成重复标题删掉**。修法：前缀剥离改成只作用于标题侧（`options.stripLeadingLabel`），标题剥与不剥各比一次，题干行一律按原文比，只认整行相同。**Important 三：导出 md 往返仍未闭环。** Task 3 只改了题干来源与标题行，但 `renderQuestion` 仍把名称写在 `**题目**：` 行、紧接着又输出以同一句标题开头的题干原文；导出的 md 再注入一次，去重只能去掉一行，题干比原始注入多一行。修法：导出前比对题干首行与标题（标题侧同样剥一次前缀），重复则丢弃该行。**Minor#5 重新定级为 Important 并修复：** `inject.js:86` 的 `namePolicy: args['name-policy'] || 'ordinal'` 把默认值写死，CLI 用户加 `--document-rubric` 拿到的仍是「第N题」——本轮要修的缺陷之一在 CLI 上原样复现。修法：不传时传 `undefined` 交给 core 决定，并更新 usage 文案。 | `integrations/homework-injector/core.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/lib/rubricMarkdown.js`、`tests/homework-injector-document-rubric.test.js` | 五项修复**全部先写红再修绿**，该文件 26→33 项。**四次变异验证**（逐个摘掉修复，各自只让对应用例转红，baseline 与恢复后均 0 失败）：恢复旧守卫→图片两项红；去掉 `usedHeadingNames` 避让→重名项红；前缀剥离改回两侧生效→冒号项红；导出不去重标题行→往返项红。**两次「测试先绿」的教训**：验证 Important 二时前两版夹具都一开始就绿——第一版题干行冒号后还有尾随文字（剥完前缀不等于标题，不触发）、第二版把该行放在了第二行（去重只看首行）。测试一上来就绿是关于夹具的发现，不是关于代码的结论；必须改夹具直到真红，再下结论。**往返测试的写法**：不断言导出文本长什么样，而是「注入→导出→再注入」，断言两次写入平台的 `questionStem` 与 `scoreItemName` 完全相等——这才是「往返闭环」本身。回归：`npm run check` 74 文件通过；`npm test` **1116 项 0 失败 1 skip**（上一轮记录的 3 项失败本轮单跑全绿，确认为环境抖动）；行尾按字节核对（`core.js` 1913 CRLF、`inject.js` 113 CRLF、`rubricMarkdown.js` 237 LF、测试文件 813 LF）。**两项遗留**：① CLI 修复只有**源码级**回归测试（`inject.js` 是顶层 IIFE、无导出，行为测试需起进程与假网关），非行为验证；② `tests/homework-injector-layout.e2e.js` 的三条新增/修改场景**仍未运行**（E2E 会弹 Electron 窗口并覆盖剪贴板，按用户要求不自行运行）。 |
| 2026-10-29 | feat/fix/test | 评分细则文档 → 作业注入标准（设计 `docs/superpowers/specs/2026-10-29-rubric-document-injection-standard-design.md`，计划 `docs/superpowers/plans/2026-10-29-rubric-document-injection-standard.md`）。用户换一份新评分细则做注入，结果**题干只剩第一题、评分项名称全是「第N题」**。**根因一（题干截断）**：`core.js` 的 `applySourceRichStems()` 是为 DOCX 设计的，用 `splitRichQuestions()` 按「第N题」标记切富文本块再覆盖题干；评分细则文档的 `题目` 字段正文里 `1.` `2.` …… `23.` 这些**小题编号被当成了题目边界**，于是 `no=1` 只匹配到第一块。五个真实样本全部中招，且不只是截短还有抓错（第七章第三次 `no=2` 90→243 字、`no=3` 97→375 字，抓的是隔壁小题）。评分标准细则不走这条路径所以完好——用户观察到的「细则对、题干不对」的不对称正来源于此。修法：`applySourceRichStems` 新增 `options.stemFromRich`（默认 `true`，DOCX 路径一行不动），文档直注模式传 `false`，改走「题干文字取解析器原文 → 按行 `escapeHtml` 渲染成 `<p>` 段落 → 再把 `q.imageRefs` 的图片 HTML 追加到末尾」。**纯文本 `\n` 不能直接写入平台**：`browserFill.js:228` 在题干含 `<img>` 时整段按 HTML 粘贴，纯文本换行会塌掉，故统一按行渲染为 HTML。另去掉题干开头与标题重复的那一行（文档作者常在 `**题目**：` 后把标题再写一遍），比较用规范化键（去空白/加粗符号/冒号前缀/首尾标点），以容纳标题 `第一大题：单选题第1至10题` 与首行 `单选题第1至10题` 只是部分相同的情形。**根因二（命名）**：`assignScoreItemNames()` 在默认 `ordinal` 策略下直接拼 `第${no}题`，解析器早已记录的标题原文（`rubricDocument.name`）从未被使用。新增 `heading` 策略（别名 `title`/`doc-heading`/`标题`/`标题原文`），取标题原文，重名时第二个及之后补序号（`计算题`、`计算题2`），`rubricDocument` 缺失时回退 `第${no}题`；`documentRubric` 为真且调用方未指定策略时默认 `heading`。**未改动 `item.sourceNo = no`**——下游 `renderRubricMarkdown` 的 `itemByNo` 和分值匹配都依赖它。**根因三（导出 md 不闭环，本轮一并修）**：`rubricMarkdown.js` 的 `getQuestionStem()` 优先读被切短的 `richStemText`，题目标题行又写死 `### 第${no}题（${mark}分）`，导致「导出 md 再导入」时题干和名称双双退化。把 `rubricDocument.stem` 提到 `richStemText` 之前，标题行在 `rubricDocument.name` 存在时用标题原文。**UI**：`#contentMode` 默认值由 `full` 改为 `document-rubric`；`#namePolicy` 新增「标题原文」，仅在文档直注模式下可选并自动选中，切到其他内容模式或论文类型时回退 `ordinal` 且该选项置 `disabled`；结果摘要的名称策略文案改为三分支。**按用户明确要求不校验平台单项 100 分上限**（「就是让平台截，我自己心里有数」），工具不拦截、不警告、不改写分值。 | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/rubricMarkdown.js`、`index.html`、`renderer.js`、`tests/homework-injector-document-rubric.test.js`、`tests/homework-injector-layout.e2e.js` | **一条必须记住的坑**：`llm-only` 模式传 `useRich:false`，`applySourceRichStems` 两个分支都不执行、题干本来就是对的——而原有 `tests/homework-injector-document-rubric.test.js` **整个文件都是 `llm-only`**，在那里加用例会一开始就是绿的，变异验证也测不出东西。新用例一律写成 `mode:'api'` + mock `createAgent`/`uploadImageAssets`。另一个夹具陷阱：首版 `MULTI_SUB_DOCUMENT` 三道小题之间没留空行，Markdown 把三题合成同一个富文本块，三条该红的测试全绿；真实评分细则每小题之间都有空行，照改后才正确转红。新增单测 11 项（题干保留全部小题、去掉重复首行、按行渲染并转义 `<`/`&`、题目字段只有标题一行时题干为空、图片仍追加到末尾、标题原文命名、未指定策略时默认标题原文、重名补序号、无 `rubricDocument` 回退、策略别名、导出 md 题干与标题），该文件 26/26 通过。**六次变异验证**，每次只摘一处修复：`stemFromRich` 恒 `true`→3 红；去掉首行去重→2 红；`headingName` 恒空→3 红；去掉补序号→1 红；导出题干优先级还原→1 红；导出标题还原 `第N题`→1 红。**真实样本回归 7 份**（高等数学 B 四份 + 电路原理 A/B/C 卷，三卷因 `mergeRubricDocuments` 跨文件题号重复会抛错故分三次独立运行）：把平台题干 HTML 还原成逐行纯文本，与解析器原文去掉重复标题行后的内容**逐行比对**（不只看字数）——第一章测验 4 项 100/100/30/10 分、题干 26/22/6/1 行；第七章第三次 5 项 35/16/1/1/1 行；第二章作业2 9 项 23/29/33/5/1×5 行；第十一章第四次 3 项 33/26/2 行；电路原理三卷各 8 项各 1 行各 1 张图，**24/24 图片归属正确**；七份样本「首行重复标题」全部为否，导出 md 标题行全部为标题原文、无 `### 第N题` 残留。回归：`npm run check` 74 文件通过、`reconcile-dom-ipc` 通过、`settings-dialog-structure` 16/16、`npm test` 1109 项 1105 通过 1 skip，3 项失败全部与本次无关且单独重跑转绿（`llm-client` 取消用例与 `agent-runtime` SSE 用例合跑 68/68，`agent-tool-executor` 为 EBUSY 临时目录竞争，同一文件在未含本次改动的 HEAD 基线上也失败一项）。**E2E 未运行**（会弹 Electron 窗口并覆盖用户剪贴板，按用户要求不自行运行）：`tests/homework-injector-layout.e2e.js` 的两条新断言与「手选模型」场景的修补仅经语法检查，待下次跑 E2E 时验证。该修补的理由：该场景在 bootstrap 后没有任何代码碰过 `#contentMode`、走 HTML 默认值，默认改成 `document-rubric` 后 `#model` 会被禁用，Playwright 的 `selectOption` 带可操作性检查会超时。 |
| 2026-10-28 | fix/test | 放宽文档评分细则的题目标题格式。用户把评分细则标题从 `### 第1题（20分）` 改成语义化的 `### 单选题（20分）``### 计算题第1题（12分）` 后注入失败（`未找到评分细则题目标题`）。根因：`rubricDocumentParser.js` 的 `parseHeadingLine()` 其实**已经成功取到分值**，但紧接着调用的 `parseHeadingPrefix()` 只认 `第N题`/`第N-M题`/`第N大题`/`N题` 四种前缀，`单选题`、`计算题第1题` 全部返回 `null`，于是所有标题被丢弃、`findQuestionHeadings()` 返回空数组。按用户要求（"别太死板，标题而已，啥标题也可以啊"）改为：**任何带分值的标题都算一道题，题号按出现顺序自动补**，`name` 保留用户自己写的标题文字。自动补号会跳过文档里显式题号已占用的号，避免在 `parseRubricDocument()` 里撞上"题号重复"。**判据不能用 Markdown 井号**：走 `fileParser.js` 的 markdown 链路时 `stripMarkdownInline()` 已经把 `###` 剥掉了（井号在 `parseHeadingLine` 看到时已不存在），故改用结构特征区分标题行与正文行——只接受 `（N分）`括号形式（排除"全卷 100 分"这类叙述句）、非列表项（排除每个得分点都以 `- …（2分）` 结尾）、不含句末标点、标题文字不超过 30 字；一级标题继续排除在外，因为 `core.js:85` 的 `extractDocumentTitle()` 把它当文档标题。**连带修掉一个更隐蔽的问题**：`mergeRubricDocuments()` 用 `splitRichQuestions()` 按"第N题"标记切富文本块，自由标题文档没有任何标记可匹配，结果 8 张图片虽然提取成功却**一张都落不到题目上**（`imageRefs` 全为 0）；新增 `splitRichQuestionsByHeading()`，在标记切题颗粒无一命中时回退到按解析器已记录的 `sourceHeading` 定位标题块切分。原有 `第N题` 格式路径完全未改动。 | `integrations/homework-injector/lib/rubricDocumentParser.js`、`integrations/homework-injector/core.js`、`tests/homework-injector-document-rubric.test.js` | 新增单测 4 项（任意文字标题按序补号、自由标题补号不与显式题号冲突、非 Markdown 标题的普通文本行不被误判为题目、自由标题文档的图片仍按题归属）；**两次变异验证**：摘掉解析器的自由标题兜底→恰好 3 项新断言转红，仅摘掉 `core.js` 的按标题切块兜底→恰好 1 项图片归属断言转红，证明两处修改各自被独立覆盖；**真实文件验证**（陆军军医大学《电路原理》A/B/C 卷评分细则）：三卷各解析出 8 题、声明总分与逐题合计均为 100/100、得分点逐题齐全；经 `mergeRubricDocuments` 核对，24/24 张图片各自落到对应题目（每题 1 张），题干无 `![` 与 `figures/` 残留。回归：`npm run check` 74 文件通过；该文件 14/14 通过；`npm test` 1097 项 1096 通过 0 失败（1 项 skip） |
| 2026-10-28 | feat/fix/test | 作业注入支持 Markdown 真实图片注入。原先 `.md` 与 `.markdown` 混在 `EXT_TEXT` 纯文本分支走 `parseTxt`，只读文字、不提取图片，`![alt](figures/x.png)` 整段作为字面量注入到题干里（用户实际遇到的现象）；而 DOCX 早已有完整的「提取图片资产 → `uploadImageAssets` 上传平台 → HTTPS 地址回填题干 HTML」链路（`lib/docxAssets.js`），Markdown 只是没接进去。修法：Markdown 拆出独立的 `EXT_MARKDOWN` 分支与 `parseMarkdown()`，把图片语法替换成 `docx-image://<id>` 占位并产出与 DOCX **同形**的 `{assets, richBlocks, richHtml, imageCount, mediaCount, extractor}`，从而复用 `core.js` 既有的上传与 `applySourceRichStems` 回填，**未改动上传链路与 IPC**。资产形状 `{id, bytes, contentType, ext, altText, widthPx, heightPx}` 与 `docxAssets.js` 一致，alt 文本保留为图片说明。**安全边界**：新增 `resolveMarkdownImagePath()` 做 fail-closed 收敛——只接受 md 所在目录及其子目录的相对路径，绝对路径、`../` 逃逸一律拒绝（注入会把文件内容读出来上传，必须和 `safe-paths.js` 的思路一致）；`data:`/`http(s):` 等协议引用本轮不下载，明确报错而非静默跳过。**缺图按用户要求报错中止并列出缺哪些**，不静默丢图——注入是一次性写入平台的动作，悄悄少几张图比直接失败更难发现。**一处自造回归已修**：首版 `stripMarkdownInline()` 把所有层级的 `#` 都剥掉，导致 `core.js:85` 的 `extractDocumentTitle()`（依赖 `^#␠` 找标题）失效，批阅描述从书名回退成文件名，`homework-injector-document-rubric.test.js` 的「默认批阅描述」用例转红；改为只剥二级及以下标题、保留一级标题前缀后恢复。 | `integrations/homework-injector/lib/fileParser.js`、`tests/homework-injector-markdown-images.test.js`（新增，已接入 `npm test`）、`package.json` | 新增单测 4/4 通过（相对路径提取与占位回填、缺图报错含文件名、无图 md 行为不变、目录逃逸被拒）；**两次变异验证**：把 md 退回纯文本分支→3 项转红，仅摘掉目录越界校验→恰好 1 项安全断言转红，证明断言耦合真实行为；**真实文件验证**（陆军军医大学《电路原理》A/B/C 卷评分细则，各 8 张 `figures/*.png`）：24/24 张提取为真实字节（最大 434KB）、alt 文本保留、题干无 `![` 与 `figures/` 残留、模拟上传后 8/8 回填为 HTTPS 且无本地占位残留、一级标题完整保留；经 `splitRichQuestions` 核对图片归属，8 题各 1 张图且与分值（选择 20、填空 10、计算 12×5、末题 10）逐项对应。回归：`npm run check` 74 文件通过；injector 全部单测 59/59；`npm test` 1093 项 1091 通过（唯一失败 `agent-tool-executor.test.js` kill-tree 项为既有问题，单独跑 34/34 通过，已对照 HEAD 确认与本次无关） |
| 2026-10-28 | fix/test | 修复作业批阅「拖入文件」失效：界面文案写的是「拖入文件，或点击选择」，但 `renderer.js` 的 drop 监听只弹一句「请点击拖拽区，通过系统文件对话框选择答卷」，拖拽实际不可用（引入自 `f9571c0`，当时注释称「Electron 渲染层拿不到拖入文件的本地路径」）。**该前提不成立**：Electron 32+ 提供 `webUtils.getPathForFile()` 正是用于此，本机 36.9.5 真机探针实测拖入文件可取回准确的本地绝对路径（含中文名）；内存构造的 `File` 返回空串，故调用方按空串处理。修法：preload 引入 `webUtils` 并暴露 `getDroppedFilePath(file)`（preload 内直接调用，不新增 IPC 通道，190 个通道数不变）；renderer 的 drop 改为取路径后汇入与「点击选择」同一条 `homeworkVarianceAddFiles` 链路。**安全边界**：`homework-variance:pick-files` 对话框有扩展名白名单，而 `homework-variance-client.js` 的 `createJob` 直接 `fs.readFileSync(filePath)` 无任何校验，若拖入不设限等于绕过对话框过滤；故新增 `HOMEWORK_VARIANCE_ALLOWED_EXTENSIONS`（9 个扩展名，与 `main.js` 对话框 filters 逐项一致）在入列前校验，被拒文件与无法识别为本地文件的项都给出明确提示而非静默丢弃。 | `preload.js`、`renderer.js`、`tests/homework-variance-drop-files.e2e.js`（新增） | 新增 E2E 8/8 通过，走真机 CDP `Input.dispatchDragEvent` 投递真实文件（Playwright 的 `setInputFiles` 走 `<input type=file>`，绕不到 drop 事件，测不到这条链路）；**两次变异验证**：摘掉 drop 处理→4 项转红，仅摘白名单校验→恰好 2 项安全断言转红（`.exe` 混入列表），证明断言耦合真实行为；调试中发现首版测试全红并非产品问题而是 CDP 按视口坐标投递、拖拽区在长表单底部（y=844/视口 900）坐标落在元素外，补 `scrollIntoViewIfNeeded` 后 `dropFired` 由 0 变 1；回归：`npm run check` 74 文件通过、`reconcile-dom-ipc.js` 通过（190 通道齐全）、安全静态 33/33、`security-http.e2e.js` 11/11、`homework-variance-score-breakdown.e2e.js` 通过、`homework-variance-integration-contract.test.js` 3/3、`npm test` 1089 项 1088 通过（唯一失败 `agent-tool-executor.test.js` 单独跑 34/34 通过，已对照 HEAD 确认为既有并发顺序问题，与本次无关） |
| 2026-10-23 | perf/test | `npm run check` 的语法检查由 73 条串行 `node --check` 改为单进程批量（新增 `scripts/check-syntax.js`）。**动机来自实测**：单次 `node --check` 含进程冷启动约 194ms，73 条串行合计 **8.4s**，而真正的解析只占 0.3s 量级——瓶颈是进程数，不是代码量。**等价性是这条改动的核心风险，已逐项验证**：`vm.Script` 按 CommonJS 脚本解析，遇到 `import`/`export` 或**顶层 await** 会抛 SyntaxError，而 `node --check` 对这两种都放行（`.mjs` 按模块解析，`.js` 解析失败时按 ESM 重试）——直接换会把合法 ESM 误报成语法错。故脚本按模块类型分派：`.mjs`、`.cjs` 与最近 `package.json` 的 `type` 字段共同判定，ESM 回落到 `node --check` 子进程（本仓库仅 `scripts/build-python-runtime.mjs` 一个，开销可忽略）。**连带修了一处被改坏的契约断言**：`tests/agent-subagent-contract.test.js:139` 原先断言 `pkg.scripts.check.includes('node --check ' + moduleName)`，绑死了已不存在的前缀。改为按空白切分后精确匹配模块名，意图不变（模块必须登记进 check）且避免子串误配。`tests/tokenbox-integration-contract.test.js:129` 只断言文件名，与新写法天然兼容，未改。新脚本自身也纳入检查列表（74 个文件），保持 check 覆盖全部构建脚本的惯例 | `scripts/check-syntax.js`（新增）、`package.json`、`tests/agent-subagent-contract.test.js` | **等价性验证**：73 个文件逐个比对 `node --check` 与新脚本的退出码，73/73 判定一致。**变异验证**：5 个构造样本（函数签名缺括号、对象字面量未闭合、ESM 语法错、**ESM 顶层 await**、正常 CJS）两种方式判定逐个相同——其中顶层 await 那例正是 `vm.Script` 会误报而新脚本正确放行的关键用例；另向 `main.js` 真实注入语法错，新脚本正确捕获并退出 1，还原后行尾完好（CRLF 6384/0）。断言修复同样做了变异验证：从 check 摘掉 `agent-search.js` 立刻转红，还原即绿。**耗时**：纯语法检查 8.4s → **0.36s（23×）**；`npm run check` 整体 8.4s → 3.0s（余下为 `validate-extension` 1.2s 与 npm 自身开销）；`npm test` **35.3s → 24.3s**。回归：`npm test` 1087 通过（唯一失败为既有杀树项 `agent-tool-executor.test.js:583`）、`reconcile-dom-ipc` 通过、`smoke` 14/14、`agent-subagent` E2E PASS |
| 2026-10-23 | chore | 死代码清理（全库机械化扫描 + 逐项人工核实，共删 88 行）。**①`preload-training-pro.js` 整文件删除**：9 行，内容是 require 并调用 `installProAutopilotBridge(window)`。证据链——逐版本 `git grep` 确认它自 `c05d840`（2026-09-11）引入起**从未有过任何 js/html 消费方**，诞生即孤儿；运行时三个 preload 入口（`main.js` 的 `preload.js`、`renderer.js:10732` 的 `preload-popup.js`、`renderer.js:1741` 的 `training-pro-autopilot-bridge.js`）无一指向它；唯一提及是 `package.json` 的 `check`（语法检查不等于使用）。**注意 2026-09-17 的训练助手删除计划曾明确要求保留它**，但该计划的前提（它在用）本身就是误记，手册对应条目同步更正。**②`main.js` 删 4 个零调用函数**（29 行）：`canLoadInWebview`（调用方在 `8af46ca` 后被删）、`tabIdFromSession`/`sessionForWebContents`/`ensureTabSessionReady`（`972ab39` 引入即无调用方，逐版本计数全程为 1 次=仅定义）。**③`renderer.js` 删 4 个零调用函数**（27 行）：`weekdayRank`、`nextSubtaskStatus`、`updateTaskSubtaskStatus`、`togglePageFindReplacePanel`（`openPageFindReplacePanel` 的未接线包装器）。**④`webview-find-replace-helpers.js` 删 2 个注入态零调用函数**（17 行）：`roleNodeCountIn`、`findRoleById`。**⑤`diagnostics-store.js` 删 `eventBytes`**（4 行）、**`tab-sessions.js` 删 `getPartitionForTabId` 别名导出**（1 行，它只是 `partitionForTabId` 的同值别名，别名无人用而本体在 `main.js` 四处在用）。**明确不删的三类（证据不足或并非死代码）**：IPC 层 190 注册/190 暴露，零孤立通道；约 60 个「导出多余但模块内部在用」的符号（删导出无收益、徒增风险）；作业批阅评分标准分析面板的 11 个 DOM id（`analysisPanel`/`rubricItems`/`btnAnalyzeRubric` 等）—— 它们确实零引用，但 `use_rubric`/`analysis_id` 已接线并真的向后端发 `analysis_id`，迁移计划 `2026-10-10-homework-tools-native-migration-step4.md` 也要求保留全部 id，判定为**未完成的迁移而非死代码**，详见「当前风险」 | `preload-training-pro.js`（删除）、`main.js`、`renderer.js`、`webview-find-replace-helpers.js`、`diagnostics-store.js`、`tab-sessions.js`、`package.json` | 扫描方法本身先做了可信度验证：首版裸标识符扫描报出 91 个「无用导出」，抽查 `planLegacySessionMigration`/`readSourceFiles` 发现测试用 `tabSessions.xxx` 点号调用而被漏判，遂改为计入成员访问重扫，并区分「本体零使用」与「仅导出多余」两类；HTML id 扫描首版报 42 个，补上 `aria-labelledby`/`for`/`data-*` 等 html 内部属性引用后降为 13 个（29 个是误报，其中多数正是第 4 批刚加的 aria 目标）。删除后回归：`npm run check` exit 0、`reconcile-dom-ipc` 通过、`npm test` 1087 通过（唯一失败为既有杀树项，与删除前基线完全一致）、`smoke` 14/14、`tab-session-isolation` 10/10、`tab-session-migration` 9/9、`webview-find-replace` 8/8、`diagnostics` 25/25、`task-focus-view` 4/4、`role-normal-text-paste` 21/21、`role-replace-probe` 14/14、`role-selector-fidelity` 16/16、`extension-guided-paste` 8/8 |
| 2026-10-21 | ui/test | 广域优化第 4 批（无障碍 + 孤儿测试接入）。**①U2 九个 `<dialog>` 缺可访问名**：`showModal()` 后屏幕阅读器只播报「对话框」，不说是哪一个——`#delete-task-dialog` 这类破坏性确认框尤其危险。九个弹窗都已有 `<h2>`（如「确认删除」），只是没指过去；给缺 id 的 7 个 `<h2>` 补 id 并 `aria-labelledby` 指向（`#task-dialog`、`#tab-dialog` 复用已有 id），两个确认框补 `aria-describedby` 指向说明文字。改完全库 12/12 弹窗均有可访问名、0 个悬空引用。另给 `#page-find-replace-confirm-cancel`、`#delete-task-cancel` 加 `autofocus`，让破坏性弹窗的初始焦点落在「取消」而非确认。**②U3 弹窗内 `<select>` 焦点环被移除且未补回**：`style.css:1612` 对弹窗内 select 设 `outline: 0`，只补了 `:focus` 的 border/shadow；`:3605` 的诊断筛选栏 select 同样 `outline: 0` 却**连补偿都没有**；而全局兜底 `:1995` 只含 `button`/`input`，全库零处 `select:focus-visible`。把兜底选择器扩成含 `select`（一行）。**③U4 模型/技能选择器不响应 Escape、选中态只靠颜色**：两个面板只有 click 与外部点击关闭，键盘用户打开后无法退出，焦点还留在已隐藏的面板里；模型面板发出 `role="option"` 却**无 `role="listbox"` 父级**（无父级时该角色对屏幕阅读器无效），且从不设 `aria-selected`，当前项仅由 `.active` 的背景色表达。照同文件 tokenbox 菜单既有写法补 Escape 关闭 + 焦点归还触发按钮，并补 listbox 父级与 `aria-selected`。技能项用的是原生 `label`+`checkbox`，勾选态已有原生语义，故只补 Escape、不加冗余 ARIA。**④T2 四个孤儿 E2E 接入脚本**：`tab-session-isolation`(10/10)、`tab-session-migration`(9/9) 本就通过，直接接入；另两个失败的**按计划先定性再决定，两个都查实为夹具缺陷、产品侧无缺陷**，修夹具后接入（详见回归清单 §0.1 新增两条）。`test:e2e` 条目 41 → 45 | `index.html`、`style.css`、`renderer.js`、`package.json`、`regression-checklist.md` | U2/U3/U4 写了 18 条运行时断言（真机 Playwright 读 DOM/焦点/ARIA，不是源码字符串匹配），18/18 通过后做**变异验证**：仅摘掉模型选择器 Escape 处理与删除弹窗 `autofocus`，4 条断言立刻转红（焦点落到 `×` 按钮、模型面板三条全红），未变异的技能选择器保持绿，证明断言耦合的是真实行为而非代码存在。第一版脚本曾因猜错选择器 id 全部 SKIP、第二版因面板未打开而出现**假绿**（断言「Escape 能关闭」在从未打开的面板上恒真），故补了门控断言：面板没打开就跳过而非记通过。两个夹具修复各自做了反向验证——`weekly-report-management` 摘掉 `Documents` 目录即复现原失败（26/26 → 22 通过 1 失败）、`extension-guided-paste` 修复前后同一组断言 6/8 → 8/8。回归：`settings-dialog-structure.test.js` 16/16、`reconcile-dom-ipc.js` PASS、`smoke.e2e.js` 14/14、`npm run check` exit 0 |
| 2026-10-21 | perf | 广域优化第 3 批（四处主进程/渲染进程阻塞）。**①P1 工作流运行历史全量读盘**：`getExecutionHistory` 为了拿 9 个摘要字段，把每条候选运行记录整文件读回来再 `JSON.parse`，绕过了 `syncRunIndex` 已经维护好的增量索引；单条上限 `MAX_RUN_FILE_BYTES` 为 1MB，200 条（合计 3.37MB）实测一次调用 **3172.6ms**（注意不是计划书估的 256ms——那个数字对应 `limit=20`，而 `agent-workflow-service.js` 固定请求 200）。逐段剖析定位到杠杆在 `readFileSync`（2891ms，10 次均值）而非 `statSync`（全量仅 45ms），故新增 `runSummaryCache`（runId → `{token, summary}`，token = `mtimeMs:size`）：先 stat 比对令牌，未变就复用摘要。缓存的是扁平原始值摘要而非整条记录，且仍返回浅拷贝，彻底避免跨次调用共享同一对象。三处显式失效：`syncRunIndex` 的 readdir 失败分支整表清空、索引同步时剪掉已消失的 runId、`recordRun` 按 runId 删除（**同 runId 覆盖写若落在同一毫秒且字节数不变，mtime+size 令牌不会变化，必须显式失效**）、`pruneRuns` 删除。结果 **3172ms → 77.4ms（41×）**。**②P2 窗口 resize 每帧 N 次跨进程调用**：`fitWebviewZoom`、`resizeTerminal` IPC、`tabTerminals` 循环内的 `resizeCliTerminal` 全部未节流，只有 `updateAllEmbeddedPositions` 被包进原作者已写好的 150ms `windowResizeTimeout`——3 个 webview + 2 个 CLI 标签时约 360 次跨进程调用/秒。把漏掉的三个子步骤并入同一个定时器（终端尺寸与缩放只需「停下来之后是对的」，节流不改变可见结果）。**③P3 冷启动无条件同步读全部运行记录**：`agent-workflow-service` 构造期对 `workflow-runs` 下每个文件 `readFileSync` + `JSON.parse`，目的只是把上次中断的 `running`/`paused` 标记为 cancelled（这类记录通常 0~1 条），却读了全部记录；该调用点在 `app.whenReady()` 内、`createWindow()` 之后首帧之前，实测同组 200 条记录 **每次冷启动 2650.5ms 纯同步 IO 卡在首帧前**。改为惰性：首次 `run`/`history`/`executionDetails`/`start` 时才扫一次。**延后引入一个新风险并已显式处理**：扫描若发生在本次运行写盘之后，会把本进程正在跑的那条 `running` 记录误当成「上次重启遗留」取消掉——故同时加 `active.runId` 跳过守卫 **且** 在 `run()` 顶部（`active` 检查之后、创建新运行之前）先补调一次，保证扫描永远先于任何新运行落盘。结果 **2650ms → 11.1ms**。**④P4 `scheduleVisibleArtifactRefresh` 名为 Visible 实则全量扇出**：原函数遍历 `weeklyTasks` 全量（与当前筛选/专注视图无关），每个任务各发一次 `listTaskFiles`，而主进程侧 `tasks:list-files` 是同步目录扫描；缓存比对发生在 IPC 返回**之后**，省掉的是 DOM 重绘、省不掉目录扫描，所以必须在发起前就只取可见集合——改为接收 `renderTaskCenter` 已算好的 `visibleTasks`（保留 `Array.isArray` 回落，不影响其他调用方）。同时把 `tasks:list-files` 改为 `fs.promises` 异步并发，并消掉重复 stat（原实现对每个顶层文件 stat 两次：循环内判目录 + `pushFile` 内取 size）。**异步化时有两个必须保住的语义**：顺序——消费方 `taskArtifactsFromPathsAndFiles`/`renderRailTray` 及两处 `cards.md` 查找都用 `.find()` 按 basename 取首个命中，而根目录与子目录可能存在同名文件，故并发结果按槽位回填展平而非无序 push；符号链接——`dirent.isDirectory()` 是 lstat 语义，指向目录的 junction 会被判成非目录，而原 `statSync` 跟随链接并展开一层，故对链接项回落到 `stat` 再判。IPC 契约与返回结构不变（`tasks:list-files` 由同步 handler 改为 async，`ipcMain.handle` 两者等价，renderer 侧本来就 `await`） | `agent-workflow-manager.js`、`agent-workflow-service.js`、`main.js`、`renderer.js` | 四项均**先量化基线、再改、再变异验证**，不只看代码存在。P1：200 条记录 3172.6ms → 77.4ms，5 条正确性断言（摘要与完整记录逐字段一致、调用方改写不污染缓存、外部原地改写被捕获、`recordRun` 覆盖同 runId 立刻可见、已删除记录不再从缓存返回）全绿；**变异验证**仅关掉命中分支即回退到 3687ms。P3：构造耗时 2650.5ms → 11.1ms，行为等价四断言（running+paused 均转 cancelled、已完成记录未被改动、中断原因文案正确、重复调用幂等）。P2：**第一版测量被判为不可用并重做**——用主进程 `setBounds` 驱动时 resize 事件中位间隔 251ms（宽于 150ms 窗口），每个事件各自触发一次回调，结果 18/22 与 16/3 重叠无法区分节流有无，改为从 renderer 内部按 16ms 连发 60 次（真实拖拽密度）后结论唯一：**修复后 1 次 IPC、变异后 60 次（降 98%）**，零 pageerror。P4：改前同步 693.5ms/521.6ms（阻塞主进程）→ 改后异步并发 241.0ms（不阻塞）；新旧实现四场景逐条比对全部字节级一致，含两个关键坑——根目录与子目录同名 `cards.md` 时 `.find()` 命中同一个（size 一致）、junction 指向目录仍展开一层（含 `linked/inside.txt`），另验证去掉 `existsSync` 后目录缺失与空路径仍返回 `[]`。回归：`npm run check` exit 0、`npm run test:workflow` 166/166、`node tests/agent-workflow.e2e.js` PASS（含 restart persistence + pause-resume）、`task-focus-view.e2e.js` 4/4、`smoke.e2e.js` 14/14（零 pageerror、零 console.error）。**两处失败经 stash 回 HEAD 原状实测判定为预先存在、与本批无关**：`page-tabs.e2e.js` 第 16 组（`:152` 入口页 URL 断言得空串）HEAD 同样失败且报错完全相同；`task-persistence.e2e.js` 的 `cleanupPending` 两项 HEAD 连跑两次均 4/2（该链路走 `cleanupTaskFolder`，与 `tasks:list-files` 无关，测试内也零命中），本批改动前首次跑出的 6/6 才是偶发 |
| 2026-10-20 | fix/sec/test | 广域优化第 2 批（七处静默失效）＋回归清单复核纠正。**①F1 上传静默拒绝（安全路径，最高优先级）**：`main.js` 自带一份重复的 `resolveContainedRealPath`，两个 `fs.realpathSync` 均无 try/catch，而项目指定的唯一路径边界事实源 `safe-paths.resolveContained` 在同场景（活动任务目录已删除 + 候选文件仍存在）会退化为 `path.resolve` 比对并返回 `null`。重复实现抛 ENOENT 的位置恰在 `validateUploadPaths` 读取 `approvedUploadPaths` 兜底**之前**，因此用户经系统选择器亲自选中、且已被主进程批准的文件也会被拒；下游两条后果是 `upload:resolve-files` 把原始 ENOENT 文本回给用户、`fallbackSystemChooser` 把它吞进 `console.error`（点上传零反应）。修法：删掉重复实现，三个调用点（任务目录包含判断、本地服务器 target/index 解析）统一改用 `resolveContained`，不再各写一份 realpath 逻辑。**②F6**：`agent:set-context-window` 丢弃 `store.saveSession` 返回值，写盘失败仍回 `{ok:true}`，渲染端提示「已切换」而设置重启后消失；改为检查返回值并回 `{ok:false,error:"保存失败"}`，与同通道 `agent:set-session-skills`、compact handler 写法对齐。**③F7 白板 resize 监听器永久泄漏**（回归清单 #14 的白板半边）：原 `setTimeout` 未捕获句柄，cleanup 只 `removeEventListener`；cleanup 落在 100ms 窗口内时移除先于添加执行，随后定时器仍注册一个永远无人移除的 `window.resize` 监听器（闭包持有已脱离文档的 canvas），反复开关白板持续累积；改为捕获句柄 + 回调内 `isConnected` 守卫 + 既有 cleanup 内 `clearTimeout`。**④工作流四项**：暂停/恢复/取消三个按钮既不校验 `runId` 也不接返回值（后端明确回 `ok:false, error:'运行不存在或已结束'`，渲染端整个丢弃），按钮从不 disabled、点了毫无反应——改为按 `runId` 切 disabled 并把 error 送进状态行；`.workflow-run-status.error` 在两个 CSS 文件里**完全不存在**，而这是工作流视图唯一的反馈出口，「运行失败」「删除失败」「cron 不合法」全部渲染成成功绿，补齐失败态样式；「生成 YAML 草稿」走真实 LLM 调用却无 loading 态与防重，用户必然重复点击导致多个并发请求各自计费，加 disabled + 文案 + finally 恢复；工作流删除是全库唯一无二次确认的破坏性操作（其余 14 处 `window.confirm` 覆盖删会话/记忆/Skill/任务/文件），`.btn-danger` 紧挨「保存」误点即永久丢失全部版本历史，按既有约定补确认。**⑤P1 一半**：工作流搜索框 input 无 debounce，每敲一个字符同步读全部运行记录文件，与同文件任务搜索/诊断搜索对齐补 150ms debounce。**⑥回归清单纠正**：#14 两半边均已关闭（CLI 半边的「pty 仍被拉起」经四重防护证伪且本条目写下前即已修好）；**#15 经 Electron 36.9.5 真实主进程读取 `dialog.showOpenDialog.toString()` 证伪并删除**，运行时自带参数归一化 `!e||e instanceof BaseWindow?e:null`，首参 `undefined` 时正好路由到官方无窗口重载，`mainWindow ?? undefined` 是正确写法，已附「不要去修」的反向警告；#16 位置字段指错函数（`serveFile` 内只有一次 `fs.readFile`，根本没有 `existsSync`），真实竞态在调用方 `main.js:2616-2622`，已改写。安全边界未变：仍只注入经任务目录或主进程批准的路径，不新增 IPC 通道，路径判断收敛到唯一事实源 | `main.js`、`renderer.js`、`workflow-view.css`、`tests/upload-approved-path-boundary.e2e.js`（新增）、`tests/security-v34-regression.test.js`、`tests/adversarial-regression.test.js`、`regression-checklist.md` | F1 **先红后绿 + 变异验证**：新增 e2e 走产品真实 IPC 链（`task:active-update` → `dialog:pick-files` → 点 file input → CDP `fileChooserOpened` → `upload:resolve-files`），只桩系统原生弹窗这一个不可自动化的边界，断言用户可见结果（文件是否真进了 file input）；修前用 MutationObserver 在触发前守住 toast（toast 2.8s 自动移除，事后查 DOM 永远是空的会误判成「没报错」），抓到确定性证据 `文件注入失败：ENOENT: no such file or directory, lstat '...\tasks\f1probe'`；修后 10/10 通过，摘掉修复后两条行为断言转红（静态断言仍绿，证明断言与行为真实耦合）。安全回归 39/39（原断言要求重复实现必须存在，已改写为更强的三条：必须 require 唯一事实源、必须在该调用点使用它、禁止重新出现 `function resolveContainedRealPath`）；工作流单测 166/166；`node tests/agent-workflow.e2e.js` PASS（含 pause-resume）、`upload-interception-detach.e2e.js` 10/10、`smoke.e2e.js` 14/14（零 pageerror、零 console.error）、`reconcile-dom-ipc.js` 通过、`npm run check` exit 0。四项工作流修复均经真实运行时核验而非仅查代码存在：按钮初始 `disabled:true`、点击回「当前没有正在执行的运行」、失败态 `rgb(189,85,72)` vs 成功 `rgb(57,132,93)`、生成按钮即时变 `{"disabled":true,"text":"生成中…"}` |
| 2026-10-20 | fix/test | 修掉上传拦截 debugger 被外部 detach 后永久失效的缺陷（回归清单原第 8 项）。**清单原描述被真机探针证伪**：原记「detach 后重开拦截会重复注册 `message`、浮层弹两次」，实测 detach 并不会移除 message listener（detach 后 `listenerCount` 仍为 1），重新 attach 时既有 WeakMap 守卫正好复用它，不存在重复注册。真实缺陷是另一个：外部 detach（devtools 抢占）后没有任何恢复时机——`refreshUploadInterception` 只在启用态变化时才遍历下发命令（`enabled === uploadInterceptionEnabled` 直接 return），同一个活动任务期间 debugger 一旦被抢占，上传拦截永久失效，点上传不再弹工作台浮层且无提示。修法：`setWebviewFileChooserInterception` 为每个 webContents 注册一次 `debugger.on("detach")`，回调清掉 `debuggerMessageHandlers`/`appAttachedDebuggers` 并在仍需拦截时延迟 250ms 重建；关闭拦截时一并摘除 detach 监听，避免无活动任务后仍自愈重接。安全边界未变：仍只注入经任务目录或主进程选择器批准的路径，不新增 IPC 通道，renderer 不接触 debugger。 | `main.js`、`tests/upload-interception-detach.e2e.js`（新增，已接入 `npm run test:e2e`）、`package.json`、`regression-checklist.md` | 新增 e2e 10/10 通过，走真实 webview + 真实 `task:active-update` + 真实 CDP，断言行为而非源码字符串；**变异验证**：移除修复后 5 项转红，关键证据是自愈后 `fileChooserOpened` 由 1 变 0（即用户点上传不再被拦截）；`npm run check` exit 0 |
| 2026-10-20 | chore | 删除死代码 `swapTabs`（renderer.js，10 行）。删除依据：全仓库唯一出现在定义处（`build-output/app.asar` 命中为 10-13 日的旧打包产物且已 gitignore，文档命中是历史计划书与风险清单的文字提及）；未 `module.exports`、未挂 `window`；`renderer.js` 内无真实 `eval()` 与 `new Function`，不存在按字符串名动态调用的途径；标签拖拽重排的职责已由 `categoryTabs.splice`（renderer.js:1343-1344）承担。同步把回归清单未关闭风险表的第 13 项移除 | `renderer.js`、`regression-checklist.md` | `npm run check` exit 0；`tests/reconcile-dom-ipc.js` 通过；`node --test tests/page-tabs.test.js` 24/24；删除前后 CRLF 计数 13899→13888（恰好 11 行，无 bare LF），`git diff` 仅此一段 |
| 2026-10-20 | feat/fix/test | 工作流两处可用性缺陷：①运行详情只能展开不能收起，长输出（尤其 AI 步骤）会一直占着页面——点已展开的那条历史即收起，`workflowState.detailRunId` 记录当前展开来源；注意「跑完自动展开」与点击切换会叠加，所以跑完后第一次点击该条的语义是收起，测试按此锁定。②已保存的工作流不能改名——`getWorkflowNameEditorState` 把名称输入框设成只读（「名称由创建时确定」），而 `updateWorkflow` 也只更新 YAML 与版本号、不碰 name。现改为：`updateWorkflow` 接受可选 `name`，**只替换 name，`id` 与 `slug` 保持原值**（id 变了会让已有运行历史、版本快照目录和调度全部指空），空白名被忽略不得把名字清空；service 透传、renderer 保存时带上名称、输入框解除只读。`workflow:update` 的 `workflowPayload` 本就整对象透传，主进程无需改动 | `agent-workflow-manager.js`、`agent-workflow-service.js`、`agent-workflow-ui-helpers.js`、`renderer.js`、`tests/agent-workflow-manager.test.js`、`tests/agent-workflow-ui-helpers.test.js`、`tests/agent-workflow.e2e.js` | 两项均先红后绿：改名单测红 1（manager 21 项 20 pass→21 pass），收起 e2e 在第 122 行超时转红后 exit 0；双变异验证——删掉 `updated.name = nextName` 改名测试立刻转红，删掉收起分支 e2e 立刻转红；执行期发现并修正既有契约测试「新建工作流时名称编辑器必须恢复可编辑状态」，它锁的正是被本次改掉的只读契约，已改写为「名称编辑器始终可编辑」；`npm test` 1083 项（1082 pass / 0 fail / 1 跳过）、`npm run test:extension` 8/8、`npm run check` exit 0、`node tests/reconcile-dom-ipc.js` 通过、`git diff --check` 干净 |
| 2026-10-20 | fix/test | 工作流运行结果在界面上不可见：跑完只显示一行 `success`，点历史也只换成 `历史 success：<runId>`，用户跑完 `workflow_ai_prompt` 步骤根本看不到 AI 说了什么。数据一直是完整的——`workflow:execution-details` 返回的 `run.steps[].output` 已落盘，点击处理器也已经把完整 run 拉回渲染端，然后整个丢弃只取了 `status` 和 `runId` 两个字段。新增 `#workflow-run-detail` 宿主与 `workflowRenderRunDetail`，逐步骤展示 id、状态、耗时与实际产出（`read_file` 等工具输出取 `content`，字符串直取，其余 JSON 展开；失败步骤显示 `error` 并标红）；`run-finished` 事件直接渲染本次结果，不必再手点历史；清空编辑器时一并清空详情 | `index.html`、`renderer.js`、`workflow-view.css`、`tests/agent-workflow.e2e.js` | 先红后绿：新增两项断言（详情须列出步骤 id、须含步骤实际输出内容）在实现前因 `#workflow-run-detail` 不存在而超时转红，实现后 `node tests/agent-workflow.e2e.js` exit 0；变异验证把输出渲染改回空串后立即转红，确认断言测的是输出内容而非元素存在；另用用户真实运行记录 `cc05095f6adcb48e` 套新取值逻辑核对，两步分别渲染 447 / 409 字符而非此前的 0；`npm run check` exit 0、`node tests/reconcile-dom-ipc.js` 通过、结构回归 16/16 |
| 2026-10-19 | fix/sec/test | 补齐 `agent:set-context-window` 的 preload 桥：`main.js` 早有处理器、`renderer.js:11530` 早在调用，但 `preload.js` 从未暴露该桥，用户在对话界面改上下文窗口直接 `TypeError: window.workbench.agentSetContextWindow is not a function`，整条路径静默失效（`reconcile-dom-ipc` 一直有告警，但脚本此前未接入任何 npm 脚本故无人看见）。顺带补上处理器缺失的来源复核 `if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };`，与 `agent:resume` 等同通道一致；桥只传 `sessionId` + `windowSize`，不携带任何凭据，窗口值仍由主进程白名单校验 | `preload.js`、`main.js`、`tests/adversarial-fix-regression.test.js`、`regression-checklist.md` | 先红后绿：修前 `agent-context.e2e.js` 2/3 失败并复现出上述 `PAGE-ERROR`，修后 12/12 exit 0；新增安全回归断言（处理器复核来源、桥参数不含 token/key/secret/cookie/凭据、窗口值走白名单），安全回归 25/25；`node tests/reconcile-dom-ipc.js` 通过（preload 190 ↔ main 190）；`npm run check` exit 0 |
| 2026-10-19 | refactor | 界面眉标全部改为中文，完成「朴素直白」命名决定在设置弹窗之外的剩余部分：22 处 `<span class="eyebrow">` 的英文标签按所在区块的实际语义译出（如 `WEEKLY REPORT`→周报、`TOKEN USAGE`→Token 用量、`RELAY LEDGER`→中转站账本、`HOMEWORK VARIANCE`→批阅方差、`WORKBENCH DIAGNOSTICS`→工作台诊断、`WORKFLOW AUTOMATION`→自动化、`Todo Writeback`→待办写回），只改元素内的文本，不动结构、class 与样式；改前已 grep `tests/` 与 `scripts/` 确认无任何测试或脚本依赖这些英文字符串。其中两处译后与紧邻标题同义重复（`模型占比`/`<h2>模型占比</h2>`、`作业注入`/`<h1>作业注入</h1>`），按兄弟区块既有的「眉标写维度、标题写内容」惯例（`按模型`/模型用量、`按天`/每日用量、`批阅方差`/作业批阅）分别改为 `用量分布` 与 `平台工具`，保留元素不删 | `index.html` | `node tests/reconcile-dom-ipc.js` exit 0；`npm run check` exit 0；全量验证见下条合并记录 |
| 2026-10-19 | feat/a11y/test | 设置弹窗左侧分类导航补上 WAI-ARIA tablist 键盘语义：`<nav class="settings-nav">` 添 `role="tablist"` 与 `aria-orientation="vertical"`，七个导航项添 `role="tab"`、`id="settings-tab-*"`、`aria-selected`、`aria-controls="settings-pane-*"`，七个面板添 `role="tabpanel"`、`id="settings-pane-*"`、`aria-labelledby` 指回自己的 tab；`showSettingsCategory` 在同步 `.active` 类的同时同步 `aria-selected` 和 roving tabindex（选中项 0 / 其余 -1，Tab 键一次跳过整个导航进到内容区）；导航容器上新增 keydown 事件委托，上下左右四个方向键在分类间循环移动（首尾回绕）并立即切换内容，Home / End 跳到首尾，并 `preventDefault` 挡掉方向键滚页。外观零改动：`style.css` 未动，视觉态仍由 `.settings-nav-item.active` / `.settings-pane.active` 驱动，ARIA 属性只做无障碍标注。extension 分类的整表单显隐这条特殊路径、点击切换、`openSettings(category)` 指定初始分类均维持原行为 | `index.html`、`renderer.js`、`tests/settings-dialog-structure.test.js`、`docs/PROJECT_HANDBOOK.md` | 新增 5 项键盘断言先红后绿（实现前 11 pass / 5 fail，实现后 16/16）；`npm run check` exit 0；`node tests/reconcile-dom-ipc.js` 通过（428 个 id 对账）；E2E：`theme-memory` 7/7、`agent-chat` 12/12、`agent-approval` 11/11；另在真实 Electron 窗口里做了 13 项运行时键盘核对（方向键/回绕/Home/End/Tab 跳出导航/extension 表单显隐/点击切换/`openSettings("image")`）全部通过 |
| 2026-10-19 | fix/test | 设置改版后的回归清查，修掉 4 个缺陷并给静态对账接上电：①**本次改版引入的跨表单数据丢失**——合并后两个 form 共用一个 dialog，扩展侧「保存并加载扩展」仍沿用旧的关弹窗行为，会把「外观」「AI 模型」里尚未保存的修改静默丢掉，改为保存后留在弹窗内；②**底部分栏从来没能持久化**（既有缺陷）——`saveWorkspaceState` 查的是 `#workspace`，但实际标记是 `<main class="workspace">`，选择器恒为 `null`，于是 `bottomSidebarOpen` 永远存成 `false`、`bottomSplitTabId` 永远是 `null`，底部分栏开着重启就消失，改用已有的 `elements.workspace`；③**作业注入器四处模式提示永不显示**（既有缺陷）——`#contentModeHint`/`#nameHint`/`#aiGenerateLabel`/`#aiDescLabel` 在 `index.html` 中根本不存在，renderer 写好的文案被 `if (hint)` 全部静默吞掉，用户看不出「仅题目」「按文档直接注入」与完整模式的差别，补齐宿主元素与 `.hi-hint` 样式；④`tests/reconcile-dom-ipc.js` 把**已被安全修复主动删除**的 `workbench:get-session-token` 列为「popup 必需通道」，等于反过来要求重新引入漏洞（该通道不得复活由 `adversarial-fix-regression` 锁定），改为列入禁止清单、复活即报错。根因是这个静态对账脚本从未接入任何 npm 脚本，上述 DOM/IPC 失配一直亮着红灯没人看见——现已接进 `npm test` 首位 | `renderer.js`、`index.html`、`style.css`、`package.json`、`tests/reconcile-dom-ipc.js`、`tests/settings-dialog-structure.test.js`、`tests/theme-memory.e2e.js`、`tests/homework-injector-layout.e2e.js`、`regression-checklist.md` | `npm run check` exit 0；`node tests/reconcile-dom-ipc.js` 由「2 处不一致」转为通过并进入 `npm test`；`npm test` 1075 项（1074 pass / 1 跳过，另有 `agent-tool-executor` 杀树竞态既有 Windows flake，单独连跑 3 次均 0 失败且本轮未触碰该文件）；三项修复均先红后绿：扩展关弹窗断言先红、`theme-memory` 新增底部分栏两项先红（实测 `{"open":false,"tab":null}`，与诊断一致）后 7/7 全绿、注入器提示断言经变异验证（删掉四个元素后 30→28 通过，2 转红）|
| 2026-10-19 | feat/fix/test | 设置界面分类化并合并入口：原先「扩展设置」「工作台偏好」两个菜单项各自一个弹窗，偏好弹窗里 11 组控件平铺在一条滚动列表里。现合并为单一「设置」入口（保留 `#menu-prefs-button` 与 `#prefs-dialog` 两个 id，E2E 依赖），改为左侧分类 + 右侧内容：外观 / AI 模型 / 周报 / 任务 / 图片处理 / 扩展 / 高级；移除英文眉标 `Preferences`、`Chrome Extensions` 与内部代号「V3.4 预研」，原生菜单同步改名。HTML 不允许 form 嵌套，而扩展的提交语义是「保存并加载扩展」，与偏好保存不同，故两个 form 同级并存、各留各的底部按钮，切换分类时整表单显隐。执行期修出两个真实缺陷：①`.settings-modal` 无条件 `display:flex` 盖掉了 `dialog:not([open])` 的 `display:none`，关闭后的弹窗仍铺满页面挡住全部点击（`agent-approval` e2e 直接转红）——改为只在 `[open]` 时 flex；②模型选择面板默认向上弹出，在设置弹窗的滚动容器里被标题栏遮住点不中（`agent-chat` e2e 转红）——设置弹窗内改为向下弹出。另把 `#pref-crop-pixels` 的 `required` 改为 JS 显式校验：控件在未选中的分类里不可见时，浏览器原生校验会静默阻断提交且无任何提示，现校验失败会把用户切回「图片处理」分类并给出原因 | `index.html`、`style.css`、`renderer.js`、`main.js`、`scripts/ui-audit.js`、`scripts/ui-survey.js`、`tests/settings-dialog-structure.test.js`（新增）、`tests/agent-chat.e2e.js`、`tests/agent-approval.e2e.js`、`package.json` | `npm run check` exit 0；`npm test` 1074 项（1073 pass / 0 fail / 1 跳过），含新增结构回归 10 项；`npm run test:extension` 8/8；E2E：`theme-memory` 5/5（主题保存经新结构仍落盘）、`agent-chat` 12/12、`agent-approval` 11/11、`agent-skill-management` 10/10、`agent-memory-integration` 12/12、`agent-workflow`/`agent-subagent`/`agent-tool-ecosystem`/`agent-ops`/`agent-recovery` 均 exit 0。`tests/agent-context.e2e.js` 2/3 失败属既有缺陷、与本次改动无关：`renderer.js:11530` 调用 `window.workbench.agentSetContextWindow`，但 `preload.js` 从未暴露该桥（`main.js:5482` 有 `agent:set-context-window` 处理器），`reconcile-dom-ipc` 早有告警；修它要动 IPC 边界，另案处理 |
| 2026-10-19 | test | 真实任务验收：让 Agent 读本仓真实代码并产出项目结构 HTML 页面，自己跑校验直到通过。先立判据再花钱——`scripts/validate-structure-html.js`（检查完整文档结构、UTF-8 charset、六个真实模块覆盖、分节与条目数、标签配对）在跑付费任务前先用五种人造产物验证判别力：缺失/片段/结构齐全但模块名是编的/真实模块名但 body 未闭合（四者均拒）、合格产物（过）。新增手动付费驱动 `tests/agent-selfdoc-real-scenario.js`（隔离 userData + 真实公司网关 + 本仓工作区，每跑前先删上一跑产物），断言覆盖「真实读过文件而非凭空生成」「拒绝一次后仍 run-finished」「无悬空 tool call」「`costKnown: true` 且 `costMicros > 0`」「导出时间线无凭据」。与 D5 分工：D5 验子代理与拒绝后继续的能力边界，本驱动验一件完整工作的交付 | `tests/agent-selfdoc-real-scenario.js`（新增）、`scripts/validate-structure-html.js`（新增）、`package.json`、`docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md`、`regression-checklist.md` | `npm run check` exit 0；`node tests/agent-selfdoc-real-scenario.js` exit 0 一次跑通（run `9feb3ff610d83f1f`，真实网关 `llm-service.polymas.com`）：第一次 `node --version` 被真实 UI 拒绝后 Agent 直接推进；13 次工具调用 / 13 条结果无悬空；产物 25284 字节经自身审批后的 `execute_command` 通过校验 `STRUCTURE_HTML_OK bytes=25284 sections=23 items=87 modules=6`；内容抽查七处属实（端口 38924、血统哨兵三层杀树、`toRequestMessages` 净化、`MAX_TOOL_STEPS=25`、`SEARCH_MATCH_LIMIT_DEFAULT=200`、工作流 300 条事件缓存、`window-binder.ps1`）；预算 total 139524、`costKnown: true`、`costMicros 430200`（约 $0.43）——分模型价目表在真实网关上的端到端验证；时间线与 renderer 均无凭据 |
| 2026-10-19 | feat/test | Agent 成本计价按模型分档（Phase E 第 3 项收口）：查官方定价页后发现价格按模型分档（`gpt-5.4` $2.50/$15、`claude-opus-4-8` $5/$25、`gpt-4o` $2.50/$10），而原管道只有一张全局表，填任何一个值换模型就整倍算错——比「成本未配置」更糟，因为看起来是准的。新增 `agent-price-catalog.js` 内置官方价（Anthropic / OpenAI 定价页 2026-10-19 查得），`recordUsage({ model })` 按模型 id 大小写不敏感查价、模型随快照持久化（否则重启后 `costKnown` 退化）；未查到官方价的 5 个模型一律留空如实显示「成本未配置」；配置了分模型价目却缺某项时不回退全局档；缓存命中按 `cache_read` 低价计（Sonnet 4.6 $0.30 vs $3）；按天合计混有无价模型时整桶标未知（必然少报）；用户可经 prefs `agentPriceTable.models` 逐模型覆盖为公司网关实际费率，非法形状整条丢弃回落默认 | `agent-price-catalog.js`（新增）、`agent-budget-manager.js`、`agent-runtime.js`、`main.js`、`package.json`、`tests/agent-price-catalog.test.js`（新增）、`tests/agent-budget-retry.test.js`、`tests/agent-recovery.e2e.js`、`docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md`、`regression-checklist.md` | `npm run check` exit 0；`npm test` 1061 项（1060 pass / 0 fail / 1 跳过）；Agent 单测 176/176；`node tests/agent-recovery.e2e.js` 全绿，按天用量实测 `total=940 cost=3048μ`（两 run 各 1524，与手算 `200*3+30*15+180*0.3+40*3+20*15` 逐项一致，缓存部分省 486μ）；`agent-ops` PASS、`agent-chat` 12/12、`agent-approval` 11/11 |
| 2026-10-19 | feat/fix/test | Agent Phase E 六项补齐（可协助日常工作）：①失败后可续跑——`agent-runtime.js` 抽出共用 `launchRun`，新增 `resumeChat({ sessionId })` 不追加新用户消息、模型取会话落库值，IPC `agent:resume` 复核 sender，界面在 `run-error`/`run-cancelled` 后放出「续跑」按钮；②按天用量——`listDaily()` 按本地日历日归集，依据新增并持久化的 `startedAt`（用 `updatedAt` 会让长任务跨午夜整体跳到第二天），IPC 取最近 30 天、面板展示 7 天；③价格表接线——`main.js` 此前根本不传 `priceTable` 导致 `costMicros` 恒为 0 却显示「0 μ」，现默认价格为 `null` 表示未配置、对外附加 `costKnown`，界面显示「成本未配置」，单价改为允许小数（旧 `integer()` 会把 $0.15/1M 静默归零）；④缓存命中可观测——`llm-client.js` 与 `agent-runtime.js` 两处三字段白名单都透出 `cachedPromptTokens`/`cacheWriteTokens`，兼容两种形态且网关未返回时不补零；⑤审批粒度——新增更紧的 `same_file_this_session`，不得被目录级授权顺带放行，路径由主进程从落库参数推导；⑥文件改动可撤销——`write_file`/`edit_file` 写入前留快照、成功后登记，`revertFileChange` 原先存在写回、原先不存在删除，撤销重新过路径守卫，内存上限 50 条。**仍需用户提供**公司网关真实费率（配置入口 prefs `agentPriceTable`），未配置时如实标注未知 | `agent-runtime.js`、`llm-client.js`、`agent-budget-manager.js`、`agent-tool-executor.js`、`agent-approval-core.js`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`package.json`、`tests/agent-recovery.e2e.js`（新增）、`tests/agent-runtime.test.js`、`tests/agent-budget-retry.test.js`、`tests/llm-client.test.js`、`tests/approval-flow.test.js`、`tests/agent-tool-executor.test.js`、`docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md`、`regression-checklist.md` | `npm run check` exit 0；`npm test` 1049 项（1048 pass / 0 fail / 1 跳过）；Agent 相关单测 257/257；关键修复经变异验证（`resumeChat` 改成伪造 user 消息后立刻转红）；`node tests/agent-recovery.e2e.js` PASS（隔离 userData + 临时工作区 + 回环假网关 + 假 key，真实 Electron 窗口串起六项：首跑真实失败→续跑入口→user 消息数 1→1→文件被改→面板出现改动→点击撤销逐字节恢复→`cached=180 write=40`→`2026-10-19 total=940` 且显示「成本未配置」→renderer 无凭据）；回归 `node tests/agent-ops.e2e.js` PASS、`agent-chat` 12/12、`agent-approval` 11/11 |
| 2026-10-19 | feat/fix/test | Agent Phase C/D 验收：子代理、工具生态（builtin/plugin/MCP）、运维面板（审计/预算/检索）接线并修复 7 个真实缺陷——委派与子代理工具调用在审计中无痕；长上下文首字节 60s 超时打死整个 run（改 `STREAM_IDLE_BUDGET_MS = 180000`）；客户端 `timedOut` 不重试；审计导出 `.map(sanitize)` 把数组下标当 `depth`，下标 ≥7 的行整行退化成 `"[TRUNCATED]"`（实测 37 行丢 30 行）；传输中断 `UND_ERR_SOCKET` 挂在 `error.cause.code` 导致不可重试；子代理留痕 `childRunId` 字段名错配致 21/21 条 run 标识为空；重试让 `STREAM_TOTAL_TIMEOUT_MS` 总时长上限失效（最坏 45min） | `agent-subagent-profile.js`、`agent-subagent-manager.js`、`agent-tool-registry.js`、`agent-mcp-client.js`、`agent-budget-manager.js`、`agent-retry-policy.js`、`agent-audit-log.js`、`agent-search.js`、`agent-runtime.js`、`llm-client.js`、`main.js`、`preload.js`、`renderer.js`、`tests/agent-*`、`docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md`、`regression-checklist.md` | `npm run check` exit 0；相关单测 100/100；`node tests/agent-ops.e2e.js`、`agent-subagent.e2e.js`、`agent-tool-ecosystem.e2e.js` 全 PASS；真实场景 D5（`node tests/agent-d5-real-scenario.js` exit 0，真实公司网关，run `2c0ca33a4aedd937`）：拒绝一次命令后继续推进、委派 researcher 子 run `7734b39f23405226`、35 次工具调用无悬空、产物经审批后的 `execute_command` 结构校验 `nodes=30 edges=22`、预算跨父子累计 total 180056、导出时间线 34 行无退化且无凭据 |
| 2026-10-12 | feat/refactor/test | 作业批阅界面原生化 Step 4：批阅台独立页面已退役——从 iframe 内嵌改为工作台原生视图 + 主进程全量代理：新增 `homework-variance-client.js`（回环 fetch，`X-Workbench-Token` 只在主进程）与 17 个 `homework-variance:*` IPC（任务/分项/分析全链、原生选文件、`jobs:create`、报告/Excel 保存对话框下载）；renderer 移植原页面全部交互为原生 DOM（保留 URL→Cookie→JWT 与 `#rubricSection` 默认 `hidden`、`use_rubric` 默认不勾选等定式，2500ms 轮询语义）；`web_server.py` 改为 API-only（仅 `/health` 与 `/api/*`，静态挂载与根路由删除），`integrations/homework-variance/web/` 整体删除；score-breakdown e2e 重写（测试进程内 mock HTTP 引擎 + `PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL/_TOKEN` 覆写缝不 spawn + 保存对话框覆写断言落盘字节）；契约测试改写为 API-only + 主进程代理语义；清理批次（注入器 pick-files 白名单改并集、死代码与陈旧注释）；执行期修复 client `this` 绑定、variance client 缓存键补 token、迟到响应守卫与 `data-*="0"` 裸插值 | `homework-variance-client.js`（新增）、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`integrations/homework-variance/web_server.py`、`integrations/homework-variance/web/`（删除）、`tests/homework-variance-score-breakdown.e2e.js`、`tests/homework-variance-integration-contract.test.js`、`tests/homework-variance-zero-install.e2e.js`、`tests/homework-injector-layout.e2e.js`、`package.json`、`README.md`、`integrations/homework-variance/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md`、`docs/superpowers/plans/2026-10-10-homework-tools-native-migration-step4.md` | `npm run check`；`node --test tests/homework-variance-integration-contract.test.js`（3/3）；`node tests/homework-variance-score-breakdown.e2e.js` 连续两轮全绿（mock HTTP + 保存对话框覆写）；`node tests/homework-variance-zero-install.e2e.js` 与 `node tests/homework-injector-zero-install.e2e.js` 绿；`node tests/homework-injector-layout.e2e.js` 30/30×2；`python -m pytest integrations/homework-variance/tests -q`（97 项：95 passed / 2 skipped，跳过为本机 Windows 符号链接环境用例）；`npm run pack` 抽查（`web/` 不在包、`web_server.py` 与 `runtime/` 在包）；`git diff --check` |
| 2026-10-12 | feat | Agent 地基收拢（M0/M1）：工具循环+审批管道+技能/记忆/压缩接线端到端可用——`llm-client` 支持 `tools` 请求与流式 tool_calls（分片累积、id/name 净化）；`agent-runtime` 工具循环（审批→执行→tool 结果落库再循环，悬空 tool_calls/孤儿 tool 消息发送前净化）；审批纯逻辑 `agent-approval-core.js`（`always` 必问、目录由主进程推导、编辑负载仅 `write_file→content`/`edit_file→new_content`、摘要截断）+ `agent:approval` 管道与 `tool-call-requested`/`approval-*`/`tool-result` 事件；`agent-skill-loader.js` 多根扫描（身份=目录名）注入系统提示 + 技能面板；`agent-memory-manager.js` 与「记忆」面板、`write_memory` 工具共用 userData 同源目录（run 开始时注入、`agentAutoMemory=false` 停注入）；上下文窗口单源 `session.contextConfig`（默认 256000），`agent-context-compressor.js` 自动/手动真压缩（保留尾部 ≤90、tool 配对边界、失败半量回退）；`agent-project-summarizer.js` 不存在目录显式返回 `error`；收尾：6 个未登记单测与新 e2e 登记进 `npm test`/`test:e2e`、`safe-paths.js` 与 6 个新模块补进 `check`、6 个模块补进诊断源码白名单 | `agent-approval-core.js`、`agent-tools.js`、`agent-tool-executor.js`、`agent-workspace-guard.js`、`agent-runtime.js`、`llm-client.js`、`agent-skill-loader.js`、`agent-memory-manager.js`、`agent-context-manager.js`、`agent-context-compressor.js`、`agent-project-summarizer.js`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`diagnostics-source.js`、`tests/approval-flow.test.js`、`tests/agent-skill-loader.test.js`、`tests/agent-memory-manager.test.js`、`tests/agent-context-manager.test.js`、`tests/agent-context-compressor.test.js`、`tests/agent-project-summarizer.test.js`、`tests/agent-project-summarizer.e2e.js`、`tests/agent-approval.e2e.js`、`tests/agent-skill-integration.e2e.js`、`tests/agent-memory-integration.e2e.js`、`tests/agent-context.e2e.js`、`docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md` | `npm run check`；`npm test` 775 项 774 通过（1 跳过＝既有符号链接环境用例）；串行独占 e2e：`tests/smoke.e2e.js` 14/14、`tests/ai-import.e2e.js` 19/19、`tests/agent-chat.e2e.js` 11/11、`tests/agent-approval.e2e.js` 11/11、`tests/agent-skill-integration.e2e.js` 10/10、`tests/agent-memory-integration.e2e.js` 12/12（含 write_memory 工具端到端新场景）、`tests/agent-context.e2e.js` 12/12；`python -m pytest integrations/homework-variance/tests -q` 95 passed / 2 skipped；`git diff --check` |
| 2026-10-10 | feat | 公司模型原生接入 P1：自定义 Base URL + 动态模型目录 + 对话视图（流式/多会话/行内重命名） | `model-catalog.js`、`agent-*.js`、`llm-client.js`、`main.js`、`renderer.js`、`index.html`、`style.css`、`tests/agent-chat.e2e.js` | `npm run check`；`npm test` 533 项 531 通过（1 skip；唯一失败＝并行工作流遗留 `integrations/homework-variance/output/` 目录导致的既有环境断言，非本 P1 引入）；`node tests/agent-chat.e2e.js` 9/9；`node tests/smoke.e2e.js` 14/14；`node tests/ai-import.e2e.js` 19/19；`python -m pytest integrations/homework-variance/tests -q` 95 passed / 2 skipped |
| 2026-10-12 | feat/refactor/test | 作业注入界面原生化：引擎编排进主进程（`homework-injector-service.js`，含临时凭证/LLM 设置/模型/runInject 编排/错误脱敏）；renderer 原生视图 + IPC 七通道与日志事件流；文件改系统对话框真实路径直读；删除 `webui.js`/`webui.html`/独立启动器/分享打包脚本/分享说明；注入方式补回 llm-only；零安装 e2e 改原生语义；测试重构（契约 4 test + 服务单测 3 + 原生布局 e2e 30 场景 + 零安装 e2e） | `main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`homework-injector-service.js`、`tests/*`、`integrations/homework-injector/*`、`package.json`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run check`；契约 4/4；服务单测 3/3；layout e2e 30/30×2；零安装 e2e；`npm run pack` 抽查；`npm run test:all`；`git diff --check` |
| 2026-10-10 | feat/test | 作业批阅内置化 Step 2：捆绑工作台内置可移植 Python 运行时（官方 embeddable 3.11.9 + 宿主 pip 交叉安装批阅依赖与 winocr；`npm run runtime:build` 生成 `runtime/`，gitignored、不进 asar、随 extraResources 打包且排除下载缓存；下载支持华为云/npmmirror 多源回退）；批阅侧车候选顺序 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统，spawn 清理 `PYTHONHOME`/`PYTHONPATH`；侧车与批阅引擎子进程均经 `-c` runpy 引导适配 embeddable `._pth` 的 sys.path 隔离；注入器 OCR 复用同一运行时（主进程注入 `PERSONAL_WORKBENCH_INJECTOR_PYTHON`，fileParser 优先读取，失败温和降级）；新增批阅零安装 e2e 与三组契约断言 | `scripts/build-python-runtime.mjs`（新增）、`main.js`、`integrations/homework-variance/web_server.py`、`integrations/homework-injector/lib/fileParser.js`、`tests/homework-variance-zero-install.e2e.js`（新增）、`tests/homework-variance-integration-contract.test.js`、`tests/homework-injector-integration-contract.test.js`、`package.json`、`.gitignore`、`README.md`、`integrations/homework-variance/README.md`、`integrations/homework-injector/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run runtime:build` 自检通过（~126.9 MB）；`node tests/homework-variance-zero-install.e2e.js`；`npm run pack` 产物含 `resources/runtime/python` 且 asar=0、下载缓存不随包；`python -m pytest integrations/homework-variance/tests -q`（95 passed / 2 skipped）；`npm run test:all`；`git diff --check` |
| 2026-10-10 | feat/test | 作业注入内置化 Step 1：注入器进程改用工作台内置的 Electron Node 运行时启动（`ELECTRON_RUN_AS_NODE` + `process.execPath`），候选顺序 内置 → `PERSONAL_WORKBENCH_NODE` → 系统 Node，目标机器不再需要安装 Node.js（该子进程形态已随 2026-10-12 界面原生步骤改为主进程内运行）；依赖缺失报错改为「随包缺失」文案；新增零安装 e2e（剥离 PATH + 隔离 userData 真启动）与契约断言，旧「请安装 Node.js」文案禁止复活 | `main.js`、`tests/homework-injector-integration-contract.test.js`、`tests/homework-injector-zero-install.e2e.js`、`package.json`、`README.md`、`integrations/homework-injector/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run check`；`node --test tests/homework-injector-integration-contract.test.js`；`node tests/homework-injector-zero-install.e2e.js`；`npm run pack` 产物抽查 node_modules 随包；`npm run test:all`；`git diff --check` |
| 2026-10-10 | feat/refactor/test | 页面标签四项优化：①工具栏后退新增来源页层级——popup 新建内部页记录 `openedFrom`（持久化，关闭来源页时自动清理），后退决策链＝当前页原生历史 → 来源页（切回并保留 webview 现场）→ `home` 内部页 → 入口 URL `loadURL` 兜底；②未开启页面标签的入口里 popup 不再新建内部页，改为在来源 webview 上原地 `loadURL` 覆盖（同 URL 忽略、`background-tab` 同样覆盖），返回/前进交给原生历史；③图标栏删除重复的三横线列表按钮，只保留青绿书签入口，数量角标（9+ 截断）并入书签右上角，aria 收敛到书签按钮；④关闭单个内部页不再收起弹层（原地刷新并继续显示，含只剩 1 页时），弹层收起后不足 2 页才隐藏图标栏（新增轻量 `reconcilePageReturnRails`，避免 guest 点击重建菜单） | `renderer.js`、`style.css`、`tests/page-tabs.test.js`、`tests/page-tabs.e2e.js`、`tests/window-open-self.e2e.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run check`；`npm test` 501 项（500 pass / 1 跳过，含 4 个新增 `resolveBackNavigation` 断言）；`node tests/page-tabs.e2e.js` 19/19（其中新增返回恢复、面板保持、覆盖模式 3 组，连续两轮通过）；`node tests/window-open-self.e2e.js`；`node tests/session-restore-replay.e2e.js` 6/6；`node tests/tab-session-isolation.e2e.js` 10/10、`tests/tab-session-migration.e2e.js` 9/9、`tests/smoke.e2e.js` 14/14、`tests/webview-route-normalization.e2e.js` 1/1、`tests/webview-load-recovery.e2e.js` 3/3；`npm run test:extension` 8/8；隔离 userData 真机截图核验单一书签入口+角标与「已打开的页面」弹层 |
| 2026-09-23 | feat/security/test | 每份作业结果行提供唯一 PDF 批阅报告下载；报告固定取最早有效成功轮次，旧任务惰性生成，题卷/论文字段白名单映射并隔离作答正文和认证信息；总分-only 无结构时禁用下载 | `integrations/homework-variance/grading_report.py`、`polymas_grade_engine.py`、`web_server.py`、`web/static/index.html`（已退役：2026-10-12 界面原生化）、`tests/test_grading_report.py`、`tests/test_grading_report_api.py`、`tests/test_score_breakdown_report.py`、`tests/homework-variance-score-breakdown.e2e.js`、`README.md`、`regression-checklist.md` | `npm run check`；`npm run test:all`（497 pass / 1 skipped；扩展 8/8；Electron E2E 全链通过）；Python sidecar 测试（2 个 Windows symlink 用例跳过）；`py_compile`；`git diff --check` |
| 2026-09-21 | feat/refactor/test | 周报中心历史管理与模板改造：新增 `weekly-report-template.js`（UMD，renderer/主进程/测试共用），同时定义新模板（version 2：框架说明 + 「一：本周工作内容」+ 非量化事项 + 「二、历史遗留任务（进度<100%）卡点说明」+「三、产品需求/卡点/疑问/吐槽」，本周表末列为「本周建设情况描述」，历史遗留表去掉任务状态、末列为「卡点说明」）与旧模板（version 1，文字与旧版一致）；没有 `template` 字段的已保存周报一律按旧模板渲染，不自动升级，只有用户点「应用新版模板」并确认后才写入当前周报的模板快照；模板设置对话框可改章节标题/说明与两张表的列名称、顺序、增删（自定义列值存 `row.cells[custom_*]`，稳定列沿用原名），保存到 `weeklyReportDefaults.template` 只影响新建周报；新版模板下新增「历史遗留」第二表，自动带入所选周之前、未归档、非已完成、进度<100% 的全部任务（不受专注视图数量限制），刷新保留手写卡点、手动行与孤儿行；历史周次卡片改为「打开/编辑 + 删除」，删除走统一的确认对话框且只删周报不删任务，删除当前草稿后回到空白草稿、重启不复活；保存改为先写盘成功再更新内存（失败保留修改并显示「保存失败，修改未保存」），保存期间临时禁用控件；偏好写入失败不再被静默吞掉（`saveWorkbenchPrefs` 向上抛出，偏好面板显示错误而不是假装已保存）；HTML/Markdown/纯文本/复制/TSV/DOCX 六种输出统一消费 `documentBlocks`，DOCX 按模板动态列数与两表生成 | `weekly-report-template.js`（新增）、`weekly-report-docx.js`、`renderer.js`、`main.js`、`index.html`、`style.css`、`package.json`、`tests/weekly-report-template.test.js`（新增）、`tests/weekly-report-helpers.test.js`、`tests/weekly-report-docx.test.js`、`tests/weekly-report.e2e.js`、`tests/weekly-report-management.e2e.js`（新增）、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test` 498 项 0 失败（1 跳过）；`tests/weekly-report-template.test.js` 22 项（默认模板文本/旧模板往返/自定义列与新快照/原型污染与非法 id/六种输出转义/双表 DOCX）与 `tests/weekly-report-helpers.test.js` 11 项（含历史遗留筛选只取跨周未完成、刷新保留手写卡点、保存失败不改内存、切周克隆、偏好写入失败上报）；旧模板 DOCX 文档 XML 与改造前逐字节一致；`node tests/weekly-report.e2e.js` 14/14；`node tests/weekly-report-management.e2e.js` 与全量 `npm run test:all` 结果见本轮交付报告；界面在隔离 userData 的 Electron 中实际操作核对 |
| 2026-09-18 | feat/refactor/test | 页面标签层级与命名修正：外层 `tab` 收敛为固定工作空间入口，每个 web/local-web 入口维护自己的内部页列表（`tab.pages` / `tab.activePageId`）；网页 `window.open` / `target=_blank` 由主进程 `webview:new-page` 通知后在**来源入口内部**追加或复用页面（`background-tab` 只追加不激活，去重只比较同入口各页当前 `lastSessionUrl || url`），不再新增外层入口、不再调用 `tab:session-adopt-cookies`（同入口内部页直接共用 `persist:personal-workbench-tab-<hash>` partition 的 Cookie/localStorage，不同入口仍隔离）；网页左侧页面标签栏只列本入口内部页（点=切换、×=关闭内部页，关闭最后一页按入口配置重建 `home`），列内隐藏与设置开关不丢 `pages`；内部页名称跟随真实 `<title>`，空/无效/URL-like 标题不覆盖有效标题，无有效标题显示「新页面」，外层自定义名称不被覆盖；持久化只保留 `pages`/`activePageId` 与每页 `id`/`url`/`name`/`nameSource`/`lastSessionUrl`，重启恢复非 `home` 页至 `lastSessionUrl || url`、`home` 回入口配置 URL，未选中页懒加载；旧版误建外层条目保留、不按 URL 猜测迁移。分屏开合改为原子移动：`installWebviewAtomicMoveSupport` 在 `<webview>` 定义前包装 `customElements.define` 注入空 `connectedMoveCallback`，`moveViewportTo` 在 `Element.moveBefore` 可用且节点已有父级时原子移动 viewport，否则回退 `append`（否则 Electron 36 的 disconnected/connected 回调会销毁并重建 guest，分屏开合重载页面并丢表单/内存）；favicon 过滤收紧为仅 `https:`/`data:image:`，与 `img-src`（'self' data: https: chrome-extension:）一致，http 地址不再产生 CSP 拒绝报错 | `renderer.js`、`main.js`、`preload.js`、`index.html`、`tests/page-tabs.test.js`、`tests/page-tabs.e2e.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test` 470 项 0 失败（1 跳过，含 `tests/page-tabs.test.js` 21 项与本轮新增的原子移动/favicon 5 项）；`npm run test:extension` 8/8；完整 `npm run test:e2e` 27 组全部 exit 0（含 `tests/page-tabs.e2e.js` 16 组：popup 归属、真实标题、共享会话、主页恢复与分屏移入/移出后 guest `webContentsId`、`window` 标记、未保存表单保持且 `pageErrors` 为空）；Electron 36 独立探针实测 append 与未注入 `moveBefore` 均会重建 guest、注入后 `contentsId` 不变且无网络重载；隔离 userData 截图核对内部页栏与重启恢复列表（合成数据） |
| 2026-09-18 | security/test | 会话权限加固：主窗口默认会话与所有网页标签分区在 `web-contents-created` 装配点统一安装权限策略——远程网页的设备类权限（摄像头/麦克风/地理位置/通知/MIDI/HID/串口/USB/空闲检测/键盘锁/扬声器选择/窗口管理/文件系统/屏幕捕获/openExternal）由 `setPermissionRequestHandler` 与 `setPermissionCheckHandler` 共用同一判定并全部拒绝（Electron 36 默认批准，加固前实测 `permissions.query` 返回 granted）；仅宿主 `file:` 页与 `chrome-extension:` 扩展面板保留剪贴板读取（受控粘贴流程依赖），全屏/指针锁/`clipboard-sanitized-write`/EME/存储访问等浏览器式能力不受影响；拒绝按权限+origin 去重（上限 50）记录诊断事件 `permission-denied`，不写入 URL 与页面数据 | `main.js`、`tests/webview-permission-guard.e2e.js`（新增）、`tests/security-v34-regression.test.js`、`package.json`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | 加固前基线探针：远程页 geolocation/notifications/camera/microphone 权限查询均 granted、`Notification.requestPermission()` 返回 granted；加固后 `node tests/webview-permission-guard.e2e.js` 8/8（五类权限查询与请求全部 denied、宿主 `file://` 剪贴板仍可读写、诊断含 `permission-denied`）；`node --test tests/security-v34-regression.test.js` 13/13（新增安全⑤ 2 项）；`npm test` 460 项 0 失败（1 跳过）；完整 `npm run test:e2e` 27 组 exit 0（含 `security-http.e2e.js` 11/11、`webview-permission-guard.e2e.js` 8/8） |
| 2026-09-17 | feat/refactor/security/test | 页面标签浏览器化：网页里 `window.open` / `target=_blank` 改为由主进程 `webview:new-page` 通知后**新建并切换到新的工作台网页标签**（原标签不跳转不重载，`background-tab` 只建不切），同一 URL（含 `lastSessionUrl`）复用已有标签；新标签经 `tab:session-adopt-cookies` 一次性继承发起页分区 Cookie（目标分区必须为空、只记录复制数量，手动新建标签仍为空存储）；网页左侧页面标签栏改为全局网页标签的实时镜像（点=切换、×=关闭）；两个复选项合并为「在网页左侧显示页面标签」（新标签默认勾选，网页内 × 取消勾选后可回设置重新勾选）；弹层支持外点/Esc/点网页关闭，点网页信号用 guest `input-event` → `webview:user-input`（实测同窗口内所有 webContents 恒报 focused，focus 事件不可用）；删除 pageTabs/导航意图/返回栈机制与 `lastVisitedUrl` 等字段，`normalizeKnownPlatformTab` 只保留 `url`/`lastSessionUrl` | `main.js`、`preload.js`、`renderer.js`、`index.html`、`tests/page-tabs.test.js`（替代 `page-return-bookmark.test.js`）、`tests/page-tabs.e2e.js`（替代 `page-return-bookmark.e2e.js`）、`tests/window-open-self.e2e.js`、`tests/session-restore-replay.e2e.js`、`package.json`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run check`；`npm test` 458 项 0 失败（1 跳过）；`node tests/page-tabs.e2e.js` 15/15；`node tests/window-open-self.e2e.js` 通过；`node tests/session-restore-replay.e2e.js` 6/6；`node tests/security-http.e2e.js` 11/11；`node --test tests/security-v34-regression.test.js tests/adversarial-regression.test.js tests/adversarial-fix-regression.test.js` 30/30；`tests/tab-session-isolation.e2e.js` 10/10、`tests/tab-session-migration.e2e.js` 9/9；完整 `npm run test:e2e` 26 组全部通过（exit 0） |
| 2026-09-17 | feat | 作业批阅方差改名为「作业批阅」并调整批阅台默认形态：工作台导航项、视图标题、iframe 标题（当时形态，已退役：2026-10-12 界面原生化）与标题映射统一去掉「方差」后缀；批阅台第 1 部分字段顺序改为作业页 URL → Cookie → Authorization JWT（Cookie 提前，仍要求二者至少填一）；第 4 部分「评分标准分析」整段默认隐藏（`#rubricSection` 加 `hidden`，DOM/JS 保留），`use_rubric` 复选框默认不勾选，新建任务不再默认带入评分标准，后端 `/api/analyses*` 分析/确认接口保持不变 | `index.html`、`renderer.js`、`integrations/homework-variance/web/static/index.html`（已退役）、`README.md`、`integrations/homework-variance/README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run check`；`npm test` 467 项 0 失败；`node tests/homework-variance-integration-contract.test.js`；`node tests/homework-variance-score-breakdown.e2e.js`；`python -m pytest integrations/homework-variance/tests -q` 全通过；隔离 userData 实测：导航/视图标题为「作业批阅」、Cookie 渲染在 JWT 之上、第 4 部分不可见、复选框默认未勾选 |
| 2026-09-17 | refactor/security/test | 删除工作台内的「能力训练助手」视图：导航项、视图 DOM、会话历史 dialog、训练偏好分组、地址栏 trainTaskId 按钮、`renderer.js` 训练函数块与入口辅助、`preload.js` 21 个 `training:*` 方法、`main.js` 的 `TRAINING_WRITE_ENDPOINTS`/`requestTrainingApi`/约 20 个 `training:*` handler/`training-prompt-history.json` 读写与训练偏好字段、8 个专属模块、13 个专属测试与 2 份文档全部删除；`training-platform.js` 只保留 `TRAINING_PLATFORM_HOST` 与 `parseTrainingUrl`。保留外部扩展 Pro 自动驾驶桥（`training-pro-autopilot-bridge.js`、`workbench:extension-pro-*`）、卡片舱与 `cards:*`（含 `training-script-history.json` 历史）、平台字段注入预研；磁盘上的 `training-prompt-history.json` 与 `training-script-history.json` 不迁移、不删除 | `index.html`、`style.css`、`renderer.js`、`preload.js`、`main.js`、`training-platform.js`、`diagnostics-source.js`、`package.json`、`tests/smoke.e2e.js`、`tests/diagnostics-source.test.js`、`tests/training-platform.test.js`、`README.md`、`regression-checklist.md` | `npm run check`；`npm test`（0 失败）；`node tests/smoke.e2e.js`（含训练入口已移除与 localStorage 回落断言）；`node tests/cards-bay.e2e.js`；`node tests/training-pro-autopilot-bridge.test.js` 证明扩展桥仍在；`git diff --check` |
| 2026-09-17 | feat/test | Token 统计新增 Grok 与 Hermes 用量来源并完成视觉改版：Grok 扫描 `~/.grok/sessions`，只把 `_x.ai/session/update` 且 `turn_completed` 的记录计入，按 `modelUsage` 分模型、`cachedReadTokens` 从输入中扣除；Hermes 以只读方式查询 `state.db` 的 `session_model_usage` 用量表（可被 `PERSONAL_WORKBENCH_HERMES_DB` 覆盖，不读取 `messages`，库缺失静默、不可用降级为警告）；新增按模型 Token 占比的环形图（Top 8 + 其他，随来源/日期筛选联动，悬浮显示请求数与官方金额）、来源徽标与配色；源日志审计与事件级证据不再常驻页面，备份账本/重建账本/运行审计/导出审计收进右上角「维护操作」下拉菜单（操作期间菜单保持展开并显示状态行），事件级证据改为点击模型行弹出的模态对话框；指标卡、表格与配色整体改为数据大屏风格 | `tokenbox-scanner.js`、`tokenbox-hermes.js`、`tokenbox-core.js`、`main.js`、`index.html`、`renderer.js`、`style.css`、`tests/tokenbox-hermes.test.js`、`tests/tokenbox-native.e2e.js`、`tests/tokenbox-integration-contract.test.js`、`package.json`、`README.md`、`regression-checklist.md` | `npm test` 497/497（1 项符号链接权限用例跳过，含新增 `tests/tokenbox-hermes.test.js` 与更新后的契约断言）；`node tests/tokenbox-native.e2e.js` 合成夹具 13/13（含 Grok/Hermes 合计、环形图分段与徽标、证据弹窗、维护菜单审计）；界面在隔离 Electron 中截图核对（环形图悬浮提示、来源徽标、维护菜单状态行、证据弹窗） |
| 2026-09-17 | feat/refactor/security/test | Token 统计原生化为工作台功能：删除 `tokenbox-bridge.exe` 子进程栈、`sidecars/`、bridge 构建/staging 脚本与打包条目；新增 `tokenbox-scanner/pricing/store/core` 四个纯 JS 模块直接扫描本机 Codex / Claude Code 日志并写入 `userData/tokenbox` 文件账本（四文件 + `.transaction.json` 原子事务 + 时间戳备份，不读写桌面版数据库）；能力全部保留（概览与筛选、模型/每日用量、事件级证据、源日志审计、JSON/CSV 导出、中转站导入与逐字段对账、备份、重建）；价格目录复制为工作台资产 `assets/tokenbox/`（与 TokenBox 根 `pricing/` 逐字节一致）；界面措辞由 SQLite 改为账本，preload 方法与 `tokenbox:*` 通道/id 不变 | `tokenbox-scanner.js`、`tokenbox-pricing.js`、`tokenbox-store.js`、`tokenbox-core.js`、`assets/tokenbox/`、`main.js`、`renderer.js`、`index.html`、`package.json`、`tests/tokenbox-*.test.js`、`tests/tokenbox-native.e2e.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test` 483/483（1 项符号链接权限用例跳过）；`node tests/tokenbox-native.e2e.js` 合成夹具 12/12；`TOKENBOX_LIVE_PROBE=1` 真实日志只读探针 8/8：账本 21,056 事件与源日志逐 `event_id` 一致（missing 0 / extra 0 / field mismatch 0，归并 2,482 条重复快照），审计如实显示 `ATTENTION`，唯一未通过项为 6 个未定价模型（`claude-sonnet-5`、`codex-auto-review`、`gpt-5.3-codex`、`gpt-6-astra`、`step-3.5-flash-2603`、`unknown`），未强行宣称 PASS；其余 26 组 Electron E2E 通过，`training-assistant.e2e.js` 与既有 `training-session-history.e2e.js` 仍因真实平台页超时失败（与本次无关）；`git diff --check` 干净 |
| 2026-09-17 | feat/test | 作业注入界面改版：宽屏改为左设置右结果的双栏工作区，窄窗自动单栏；平台配置与模型配置拆为独立卡片；界面移除 JWT 输入与请求参数（Cookie、后端与 CLI 的 JWT 能力不变）；结果与日志在固定区域内滚动，所有题目/维度/梯度均可折叠查看完整文本、不再截断前 20 项或固定字符数，下载按钮固定于结果标题区，重新运行先清空旧结果；默认模型改为 `gpt-5.6-luna`，刷新模型列表保留手选值 | `config.json`（默认模型，本机 gitignored）、`inject.js`、`tests/homework-injector-layout.e2e.js`、`tests/homework-injector-integration-contract.test.js`、`package.json`、`README.md`、`integrations/homework-injector/README.md`、`regression-checklist.md` | `npm test` 364/364（含 `npm run check` 语法检查）；`node tests/homework-injector-layout.e2e.js` 30/30（默认拒绝网络拦截，全部为合成数据）；`git diff --check` 通过；默认模型存于本机 gitignored `config.json`，更换机器需同样配置 |
| 2026-09-14 | feat/security/test | 作业注入器新增可持久化的大模型连接设置：界面填写 API URL/Key 后可测试连通性并保存，Key 使用 Windows 当前用户 DPAPI 加密且状态接口不返回密钥；完整题卷评分标准扩展为参考答案/得分点/扣分点/批阅说明，并生成可下载、可再次直注的样例格式 Markdown；平台写回仍只携带正式评分字段 | `integrations/homework-injector/lib/llmSettings.js`、`lib/llm.js`、`lib/rubricQuality.js`、`lib/rubricMarkdown.js`、`pageFormat.js`、`core.js`、对应测试、README/回归清单 | `npm run check`；`npm test`（361/361）；独立分享包已生成并核验 ZIP 不含 node_modules/临时目录/密钥（该分享形态已随 2026-10-12 界面原生化退役）；`npm run test:all` 单测通过，但在既有 `training-session-history.e2e.js` 等待按钮时超时，与本功能无关；真实公司网关/平台写回需人工验收 |
| 2026-09-14 | fix/test | 修复 PDF 上传解析时报 `DOMMatrix is not defined`：根因是 `@napi-rs/canvas` 的 Windows 原生可选包未落盘，而 pdf-parse 仅警告后继续加载。将 Canvas 固定为直接依赖，解析前显式校验并补齐 DOMMatrix/ImageData/Path2D，释放 PDF parser；独立启动器（已随 2026-10-12 界面原生化退役）校验受支持 Node 版本及 Canvas/pdf-parse 健康状态，残缺安装使用 `npm ci --include=optional` 自动修复并保留失败窗口 | `integrations/homework-injector/lib/fileParser.js`、`package.json`、`package-lock.json`、`README.md`、`tests/homework-injector-parser.test.js`、`tests/homework-injector-integration-contract.test.js`、根 README、回归清单 | PDF/注入器定向测试 20/20；`npm run check`；`npm test` 354/354。`npm run test:all` 的单测部分通过，后续既有 `training-assistant.e2e.js` 在等待直接训练任务 URL 时连续超时（17/18），与本次 PDF 路径无关 |
| 2026-09-14 | fix/test | 修复普通文字→真实蓝色角色的单处/批量竞态：新增 operationId/attemptId 诊断摘要与准备→选区复核→单次原生 paste→pending 等待→身份/位置验证状态机；重复节点、错位、目标编辑器断开、超时和剪贴板变化会停止，确定失败仅在同一编辑器焦点仍有效时尝试并报告 undo 恢复结果；批量每处重新扫描，屏蔽 inspect 重入，全部替换改为应用内异步确认，结束后恢复查找框焦点；保留严格富文本角色 ID/label 验证和原有角色事务路径 | `webview-find-replace-helpers.js`、`renderer.js`、`main.js`、`preload.js`、`index.html`、`tests/webview-find-replace.test.js`、`tests/role-normal-text-paste.e2e.js`、`docs/蓝色角色批量替换修复书.md` | `node --check` 四个入口；角色查找/替换单测 13/13；普通文字→角色隔离 E2E 21/21（450ms 延迟、剪贴板变化、textarea 拒绝、批量、重复节点、选区漂移、忽略/超时、焦点恢复）；真实平台保存/刷新/复开及中文输入法仍待人工验收 |
| 2026-09-14 | feat/security/test | 网页查找/替换新增“普通文字 → 真实蓝色角色”流程：主进程受限读取并解析富文本剪贴板中的单个完整角色节点，按来源指纹防止覆盖用户新剪贴板；renderer 先调用网页脚本定位普通 contenteditable 文本，再写入角色剪贴板并调用 webview 原生 `paste()`，最后验证目标 `data-id`/`data-label`、原文减少和无可见标签字面量。textarea/input 明确拒绝，面板/任务/窗口生命周期释放内存快照；原有角色事务替换保留，批量逐处重新扫描 | `main.js`、`preload.js`、`renderer.js`、`webview-find-replace-helpers.js`、`index.html`、`style.css`、`tests/webview-find-replace.test.js`、`tests/webview-find-replace.e2e.js`、`tests/role-normal-text-paste.e2e.js`、`package.json` | `npm run check`；网页查找/替换单测与普通文字回归；普通文字→真实角色 E2E 单处/批量、原生 trusted paste、textarea 拒绝、剪贴板变化保护；真实平台保存/刷新复开仍待人工验收 |
| 2026-09-03 | perf/fix/test | 针对大篇幅/OCR 题卷评分生成过慢与网关波动：快速路径改为最多 3 题、默认 2 路有界并发和 45 秒请求上限，同时限制每题/每批输入长度；超时/连接失败不再被误判为格式异常拆批，连续两批网络失败会熔断剩余请求；轻微 rubric 分值失配确定性平衡，仍失败使用带警告的本地保底模板，避免整单因少数题目阻塞 | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/rubricQuality.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/README.md`、`tests/homework-injector-rubric.test.js`、`README.md`、`regression-checklist.md` | 定向测试覆盖超时误判、输入压缩、并发与熔断；大文档模拟请求失败仍返回 31 个有界评分项 |
| 2026-09-03 | feat/test | 题卷新增可切换的 `full`/`questions-only` 内容模式：仅题目模式跳过评分标准模型与平台 AI 描述生成，保留题号、源分值/本地总分、题干和图片；CLI 与界面均可切换，并补充零模型请求与答案剥离测试 | `integrations/homework-injector/core.js`、`integrations/homework-injector/inject.js`、`tests/homework-injector-rubric.test.js`、`tests/homework-injector-integration-contract.test.js` | 题目模式定向测试与全量回归通过；论文/报告仍固定使用评分模式 |
| 2026-09-04 | feat/test | 题卷新增 `document-rubric` 文档直注模式：按规范 Markdown/TXT/DOCX/PDF 文本确定性解析题目、参考答案、得分点、扣分点和批阅说明，校验每题得分点/总分/长度后直接写回；不调用本地或平台大模型；旧 `--direct` 先识别完整细则，旧题目文档自动回退兼容解析 | `integrations/homework-injector/lib/rubricDocumentParser.js`、`integrations/homework-injector/core.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/package.json`、`tests/homework-injector-document-rubric.test.js`、`tests/homework-injector-integration-contract.test.js` | 文档直注单测覆盖字段别名/分值拦截/零模型/API AI 关闭/OCR 图片归属；真实大学物理第10章样本识别 31 题、310 分 |
| 2026-09-04 | fix/test | 修复作业注入器默认元数据与待选择文件管理：留空批阅名称时沿用所选文件的原始文件名并去掉扩展名，避免临时路径时间戳进入批阅名称；留空批阅描述时由本地生成包含标题、题量、总分和模式的确定性说明，完整模式仅在需要时调用平台 AI；文件列表显示原始名称，支持逐个移除/一键清空，执行期间禁用操作且不删除电脑源文件；平台 AI 返回空/过短描述时也回退到本地说明 | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/fileParser.js`、`integrations/homework-injector/lib/polymasClient.js`、`integrations/homework-injector/lib/browserFill.js`、`tests/homework-injector-document-rubric.test.js`、`tests/homework-injector-integration-contract.test.js`、`README.md`、`integrations/homework-injector/README.md`、`regression-checklist.md` | 定向注入器测试 44/44；`npm run check`；`npm test` 337/337；真实平台写回仍需人工验收 |
| 2026-09-03 | fix/test | 修复图片型章节 DOCX 的 OCR 题号不完整与图片丢失：归一化中点/中文连接符，过滤科学计数法、单位字母和解题步骤伪题号，从“如题…图”内联引用恢复缺失题号；Python 返回逐图片 OCR 片段并按题号归属全部媒体，OCR-only 题干回写真实 HTTPS 图片；独立调试缓存移到系统临时目录，避免污染源码树；单元测试并发固定为 4 以适配 Windows/Node 24 的本机 OCR 样例 | `integrations/homework-injector/lib/fileParser.js`、`integrations/homework-injector/lib/ocrDocx.py`、`integrations/homework-injector/core.js`、`integrations/homework-injector/README.md`、`tests/homework-injector-parser.test.js`、`package.json`、`README.md`、`regression-checklist.md` | 真实大学物理样例识别 10-1~10-31（31/31），179 个图片资产全部归属；注入器解析定向测试 15/15；全量单测以 `--test-concurrency=4` 运行 319/319；`npm run check`、Python `py_compile`、`git diff --check` |
| 2026-09-03 | feat/fix/test | 修复论文/报告批阅只显示总分的问题：统一解析 `dimensionScores` 与题卷 `questionScores`，保存 `score-breakdown.v1`，为旧归档提供按需回读；评分表增加分项、满分、有效轮次和状态；批阅台改为宽屏双栏、分项展开矩阵和历史列表内部滚动 | `integrations/homework-variance/polymas_grade_engine.py`、`web_server.py`、`web/static/index.html`（已退役：2026-10-12 界面原生化）、`tests/test_grade_engine_pure.py`、`tests/test_score_breakdown_api.py`、`tests/test_score_breakdown_report.py`、`tests/homework-variance-score-breakdown.e2e.js`、`tests/homework-variance-integration-contract.test.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | Python 侧车测试通过、`py_compile` 通过、内联脚本语法检查通过、`npm run check` 通过、完整 `npm run test:e2e` 通过；`npm test` 仍被既有未跟踪作业注入器重构的 11 个失败阻断 |
| 2026-09-02 | feat/fix/test | 评分标准生成改为按题型分批的结构化 `rubric`：选择/填空题 exact 全对全错，简答题独立概念采分点，计算题公式/列式/结果过程分；校验采分点合计、答案与平台文本长度，漏题或坏项只对对应题目定向重试；兼容旧版 `evaluationDescription`，默认模型切换为 `gpt-5.6-sol` | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/pageFormat.js`、`integrations/homework-injector/lib/rubricQuality.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/config.json`、`tests/homework-injector-rubric.test.js`、`README.md`、`regression-checklist.md` | 注入器 rubric 定向测试 8/8；解析/集成定向测试 22/22；`npm test` 315/315；`npm run test:all` 通过（单测 315/315，隔离 E2E 全部通过）；真实平台仍需人工验收 |
| 2026-09-01 | fix/feat/test | 修复作业注入器 DOCX 题号混排选择单一正则导致 1-6 题静默丢失的问题；统一扫描多种题号格式并在写回前做完整性校验；题卷默认保留题头整题分值，显式 `total` 才重分配；DOCX 图片按顺序提取、EMF/WMF 转 PNG、固定资源接口上传并写入富文本真实 URL；评分项支持 `第N题`/按题型命名；增加图片资产映射与源分值回归 | `integrations/homework-injector/lib/fileParser.js`、`integrations/homework-injector/lib/docxAssets.js`、`integrations/homework-injector/lib/render-vector.ps1`、`integrations/homework-injector/lib/polymasClient.js`、`integrations/homework-injector/core.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/lib/pageFormat.js`、`integrations/homework-injector/README.md`、`tests/homework-injector-parser.test.js` | 定向解析/图片资产/端到端审计测试；`node --check`；真实 `第一章.docx` 解析 11/11 题、16 张图片、源分值 5-11 保留；真实平台图片上传协议已在临时登录页探查确认 |
| 2026-08-27 | feat/fix/test | 公司主页侧边书签改为浏览器式页面标签：只在 window.open/target=_blank 时新增，页内路由只更新当前标签；侧边显示网页标题而不是 URL | `renderer.js`、`main.js`、`preload.js`、`index.html`、`style.css`、`tests/page-return-bookmark.test.js`、`tests/page-return-bookmark.e2e.js` | 书签纯函数测试；隔离 Electron 书签 E2E |
| 2026-08-27 | feat/security/test | 集成作业注入器：保留 Node 解析/生成/草稿写入，新增本机服务形态（当时为懒启动 loopback 服务、动态端口、随机令牌、用户数据目录、工作台内嵌页面和契约测试；已随 2026-10-12 界面原生化改为引擎主进程内运行）；上传文件与 Cookie/JWT 临时文件不进源码目录 | `integrations/homework-injector/`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`.gitignore`、`tests/homework-injector-integration-contract.test.js` | `npm test`（290/290）；本机服务 `/health` 200、无令牌 `/api/models` 401、带令牌可访问 |
| 2026-08-10 | fix/security/test | 修复独立能力训练 Pro 自动对话扩展在工作台内永远卡在“页面未就绪”：不再调用被工作台明确禁用的 `tabs.sendMessage`/`scripting.executeScript`，改由绝对 `file:` webview preload 在页面脚本前捕获当前任务的真实 `trainV2`，扩展经 host permission、活动 webContents、Pro URL、taskId 和三命令 allowlist 校验后轮询与发送；不新建 WebSocket | `training-pro-autopilot-bridge.js`、`preload-training-pro.js`、`preload-popup.js`、`main.js`、`renderer.js`、`tests/training-pro-autopilot-bridge.test.js`、`package.json`、独立扩展 `ability-training-pro-autopilot` 0.1.3 | 独立扩展 `npm run check`、16/16 单测；工作台 `npm run check`、281/281 单元/契约；会话恢复重放 E2E 6/6；完整 `npm run test:e2e` 22 组全部通过 |
| 2026-08-10 | feat/security/test | 作业批阅新增评分标准前置链路：上传来源文件后由模型分类题卷/论文报告，生成逐项评分或维度评分草稿；支持来源证据、分值和规则人工编辑/确认，确认的 `analysis_id` 带入批阅任务并写入批阅状态/Excel 摘要；平台写回暂只提供对应位置映射预览，不猜测未确认的远端接口 | `integrations/homework-variance/rubric_analysis.py`、`web_server.py`、`polymas_grade_engine.py`、`web/static/index.html`（已退役：2026-10-12 界面原生化）、`requirements.txt`、`tests/test_rubric_analysis.py`、`integrations/homework-variance/README.md` | Python rubric 单测与既有侧车单测；`py_compile`；HTML 内联脚本语法检查；平台真实写回待脱敏协议夹具与已登录环境 |
| 2026-08-10 | fix/test | 修复公司教师平台页面因重复 shell 路由持续转圈：诊断日志确认活动路径出现 `/tch-hike/agent-course-full/tch-hike/agent-course-full/...`，共享导航 helper 现在会压平重复前缀，并覆盖相对 `window.open` 目标；持久化标签在 webview 加载前完成迁移 | `webview-navigation-helpers.js`、`renderer.js`、`tests/webview-navigation.test.js`、`tests/webview-route-normalization.e2e.js`、`package.json`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `node --test tests/webview-navigation.test.js`（8/8）；`node tests/webview-route-normalization.e2e.js`（1/1）；完整 `npm run test:all`（单元/契约 252/252；21 组隔离 Electron E2E 全部通过） |
| 2026-08-11 | feat/security/test | 新增按需 Codex 现场会诊：顶部先采集原活动页面再进入预览，用户显式选择截图/源码并固定共享 10 分钟；本机 stdio MCP 只读当前共享事件包，无路径参数、网络监听、写入或控制能力，停止/到期/退出/重启/签发进程消失即拒绝读取；共享清单严格拒绝未知字段，补齐硬链接、证据大小、指针竞态与权限缩小撤销回归；完成本机 Codex MCP 注册 | `diagnostics-store.js`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`diagnostics-core.js`、`workbench-observer-core.js`、`workbench-observer-mcp.js`、`tests/diagnostics*.js`、`tests/workbench-observer-*.test.js`、`package.json`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test`（288/288）；观察器定向测试 26/26；诊断 E2E 25/25；完整 `npm run test:all` 22 组隔离 Electron E2E 全部通过；`codex mcp get personal-workbench-observer` 显示 enabled |
| 2026-08-10 | feat/test | 新增当前网页查找与替换：顶栏按钮与 `Ctrl+H` 打开面板，支持上下匹配、替换当前和全部替换；只对 textarea/文本输入框/contenteditable 写回，统计只读匹配并通过 InputEvent 通知页面框架，不持久化网页正文 | `webview-find-replace-helpers.js`、`index.html`、`style.css`、`main.js`、`preload.js`、`renderer.js`、`tests/webview-find-replace.test.js`、`tests/webview-find-replace.e2e.js`、`package.json`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | 定向单测 3/3；查找替换 E2E 6/6；完整 `npm run test:all`（单元/契约 255/255；22 组隔离 Electron E2E 全部通过） |
| 2026-08-10 | fix/test | 修复网页 webview 偶发白屏：初始 URL 改为在会话配置和 DOM 挂载后加载；对 `ERR_EMPTY_RESPONSE`、连接重置/拒绝、名称解析失败、断网变化和超时等瞬时主文档错误增加 300ms/1s/2.5s 退避重试；失败后的 `did-stop-loading` 不再提前推进会话恢复重放；连续失败后给活动标签显示刷新提示 | `renderer.js`、`tests/webview-load-recovery.e2e.js`、`package.json`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `node --check renderer.js`；`node tests/webview-load-recovery.e2e.js`（3/3）；`npm run test:all`（单元/契约 250/250；20 组隔离 Electron E2E 全部通过） |
| 2026-08-05 | fix/test | 修复网页标签与返回书签混淆：每个配置网页保持一个可切换标签，`target=_blank`/`window.open` 不增标签；URL-like 标签名自动回填网页标题；刷新、同 URL 重复事件和显式 reload 重定向不新增返回项；原生后退/前进修剪返回栈，清空自定义历史后仍保留原生返回并在必要时回退主页；编辑网页标签名称或书签设置时原地更新，不重建当前 webview，避免主页回放竞态 | `renderer.js`、`tests/page-return-bookmark.test.js`、`tests/page-return-bookmark.e2e.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `node --test tests/page-return-bookmark.test.js`（18/18）；`node tests/page-return-bookmark.e2e.js`（19/19，连续 3 次）；`npm run test:all`（单元/契约 250/250，19 组 E2E 全部通过）；仅有既存 Node/Electron deprecation warning |
| 2026-08-03 | fix/test | 明确能力训练助手只绑定工作台自己的网页标签：教师平台主页、登录页和外部 Edge 标签不再造成“已打开任务却仍不可用”的误解；新增严格校验的任务 URL 入口，可把含 `trainTaskId` 的真实 URL 直接打开到工作台并拒绝 lookalike 域名 | `renderer.js`、`index.html`、`style.css`、`tests/training-assistant.e2e.js`、`tests/training-assistant-contract.test.js`、`docs/TRAINING_REAL_PAGE_ACCEPTANCE.md`、`README.md`、`regression-checklist.md` | `node --check renderer.js`；训练助手 E2E 19/19；真实页面普通/Pro/平台写入仍需人工验收 |
| 2026-08-03 | fix/test | 补齐普通训练运行时 `runCard → chat → 下一步骤 → 完成` 的隔离 E2E 与会话持久化断言；Pro 收到 `stepEnd` 时清空当前步骤，收到 `end` 后主动关闭 bridge，避免输入状态和心跳残留 | `renderer.js`、`tests/training-assistant.e2e.js`、`README.md`、`regression-checklist.md` | `node --check renderer.js`；训练助手 E2E 16/16；真实 Pro WebSocket 和真实平台仍需人工验收 |
| 2026-08-03 | fix/test | 修正能力训练 Pro 上下文刷新后的误导性失败状态：Pro 页面不再显示“实时通道尚未接入”，普通脚本步骤保持禁用，并明确引导点击“连接 Pro”进入固定 WSS bridge；新增 Pro 状态回归断言 | `renderer.js`、`tests/training-assistant.e2e.js` | `npm test` 247/247；`npm run test:e2e` 19 组全部通过；训练助手 11/11；真实 Pro WebSocket 仍需人工验收 |
| 2026-08-03 | fix/test | 修复能力训练助手在登录页/平台主页时“看起来完全不可用”的引导断点：识别 `login.zhihuishu.com` 登录页，明确要求进入带 `trainTaskId` 的具体训练任务，并提供只打开精确教师平台 host 的入口；不放宽训练 API host 校验，补充非训练页与未登录跳转回归 | `renderer.js`、`index.html`、`tests/training-assistant.e2e.js`、`tests/training-assistant-contract.test.js`、`docs/TRAINING_REAL_PAGE_ACCEPTANCE.md`、`README.md`、`regression-checklist.md` | `node --check renderer.js`；训练契约/平台单测 8/8；训练助手 E2E 11/11；未登录入口会按实际跳转显示 `login.zhihuishu.com`，真实登录后仍需人工验收 |
| 2026-08-03 | fix/test | 修复日志大厅时间线在桌面宽度下无高度边界、AI 配置状态不可见、网关失败只显示短暂 toast 和图片协议错误未降级；时间线改为视口相关的内部滚动，诊断页显示配置/默认模型，失败原因写入对话，新增图片协议与长时间线回归 | `style.css`、`renderer.js`、`index.html`、`diagnostics-ai.js`、`tests/diagnostics-ai.test.js`、`tests/diagnostics.e2e.js`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test`（247/247）；`node tests/diagnostics.e2e.js`（20/20）；`npm run test:all` 通过；真实公司网关仍需人工确认 |
| 2026-07-31 | feat/security/test | 新增日志大厅与只读 AI 诊断中枢 V1：结构化 JSONL 采证、脱敏/保留/告警、布局与截图证据、源码白名单、固定诊断 IPC、视觉成功/明确拒绝后的文本降级、取消与迟到隔离、只读十段修复建议和导出；并行使用多个子 agent 完成纯模块与静态 UI 后由主线集成 | `diagnostics-core.js`、`diagnostics-store.js`、`diagnostics-source.js`、`diagnostics-ai.js`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`llm-client.js`、`tests/diagnostics.*` | `npm run check`；`npm test`（247/247）；`node tests/diagnostics.e2e.js`（17/17）；完整 `npm run test:e2e` 通过；真实公司网关和私人信息截图仍需人工确认 |
| 2026-07-31 | feat/security/test | 补齐能力训练插件迁移的会话历史与 Prompt 工具：多会话列表/详情/内联重命名/当前任务恢复/删除/清空、TXT/DOCX 会话导出、注册模型选择/连通性测试、全部/选中卡片独立 TXT 导出和安全子目录；修复任务焦点 E2E 的异步加载竞态；新增真实页面四组验收记录模板；保留原插件源码/dist 作为回退 | `training-agent-helpers.js`、`training-session-docx.js`、`training-prompt-export-helpers.js`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`tests/training-session-docx.test.js`、`tests/training-prompt-export.test.js`、`tests/training-session-history.e2e.js`、`tests/training-platform-workflow.e2e.js`、`tests/task-focus-view.e2e.js`、`README.md`、`docs/PLUGIN_MIGRATION_MATRIX.md`、`docs/TRAINING_REAL_PAGE_ACCEPTANCE.md`、`regression-checklist.md` | `npm run check`；`npm test`（247/247）；`npm run test:e2e`（19 组全部通过，诊断 17/17、训练助手 9/9、会话历史 7/7、平台编排 22/22、Pro bridge 8/8）；`git diff --check`；真实平台人工验收待已登录环境 |
| 2026-07-31 | feat/security/test | 完成能力训练插件原生迁移主链路：普通/Pro 对话、AI 自动回答/自动运行/测试人格、Prompt 编辑与历史（含回滚/删除/清空/评估报告与任务文档参考输入）、Markdown/TXT/DOC/DOCX/PDF 剧本解析与历史、平台配置读取、卡片/流程/评价项 dry-run 与确认写入、AI 背景图写回；所有平台写入专用 IPC 要求 `confirmed: true`，切换离开 Pro 页面会关闭旧 bridge；新增 loopback mock 运行时编排和 Pro bridge E2E | `main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`training-*.js`、`cards-generation.js`、`tests/training-*.test.js`、`tests/training-assistant.e2e.js`、`tests/training-platform-workflow.e2e.js`、`tests/training-pro-bridge.e2e.js`、`README.md`、`docs/PLUGIN_MIGRATION_MATRIX.md`、`regression-checklist.md` | `npm run check`；`npm test`（209/209）；`npm run test:e2e`（17 组全部通过，平台编排 19/19、训练助手 9/9、Pro bridge 8/8）；`git diff --check`；真实平台人工验收待已登录环境 |
| 2026-07-31 | fix/security | 平台写入边界加固：通用训练 API IPC 拒绝写端点，Prompt/注入/背景图专用 IPC 必须携带主进程验证的确认标志；Pro 上下文刷新/切换时主动关闭旧实时通道，避免遗留 WebSocket | `main.js`、`preload.js`、`renderer.js`、`tests/training-assistant-contract.test.js` | `npm run check`；`npm test`；隔离训练 E2E |
| 2026-07-31 | feat/security/test | 继续能力训练插件原生迁移：普通训练增加开始卡片、人工回答、下一步骤、会话恢复和受限消息/响应归一；保留 Pro/AI 自动回答等未迁移分支为明确待办 | `training-agent-helpers.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`tests/training-agent-helpers.test.js`、`tests/training-assistant.e2e.js`、`README.md`、`docs/PLUGIN_MIGRATION_MATRIX.md` | `npm run check`；`npm test`（190/190）；`npm run test:e2e` 全部通过（153 项断言，含训练助手 3/3）；`git diff --check`；真实登录页面仍需人工验收 |
| 2026-07-31 | feat/security/test | 新增任务舱「从 Markdown/TXT 剧本生成 cards.md」：主进程原生选择与固定模型网关、UTF-8/256 KiB 输入限制、2 MiB 输出限制、renderer 解析校验、覆盖确认和当前任务目录固定写回；保留既有 Chrome 扩展兼容层作为后备路径 | `main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`cards-generation.js`、`tests/cards-generation.test.js`、`tests/smoke.e2e.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md`、`package.json` | `npm test`（177/177）；后续 8 组 E2E 全部通过；完整 E2E 的既有下载组功能断言全部通过，但清理临时 Electron profile 时遇到 Windows `EPERM`；`git diff --check` |
| 2026-07-31 | fix/test | 修复重启恢复网页标签后地址栏被异步周报渲染隐藏的问题：运行时证据显示 `activeTabId`、网页 viewport 和原生 `canGoBack()` 均正常，只有地址栏计算样式错误；顶栏无显式标签时改为从当前活动标签解析，并新增回归断言 | `renderer.js`、`tests/session-restore-replay.e2e.js`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test`（173/173）；`npm run test:e2e` 全部通过；`git diff --check` |
| 2026-07-29 | fix | 修复教师平台课程中心在工作台中跳转到无侧栏独立入口后卡片无法点击的问题：同源 `/tch-hike/` 壳生成的 `/agent-course-full/` 弹出目标会保留宿主路径，启动时还会迁移已保存的根入口；独立入口、跨域目标和普通网页不改写 | `main.js`、`renderer.js`、`index.html`、`webview-navigation-helpers.js`、`package.json`、`tests/webview-navigation.test.js`、`tests/window-open-self.e2e.js`、`README.md` | `npm test`（165/165）；启动冒烟 8/8；qiankun `window.open` Electron 回归通过；`npm run check` |
| 2026-07-29 | feat/fix | 返回书签历史升级为标题+地址条目：优先显示网页标题，支持单条删除/全部清空；放行 `target=_blank`/`window.open` 到主进程策略后复用当前 webview；新增工作台布局状态保存/恢复（活动标签、分屏、终端、侧栏和面板尺寸）；新安装主题默认改为晨光且不覆盖已有偏好 | `renderer.js`、`main.js`、`index.html`、`style.css`、`tests/page-return-bookmark.test.js`、`tests/page-return-bookmark.e2e.js`、`tests/theme-memory.e2e.js`、`tests/theme-lifecycle-regression.test.js`、`README.md`、`regression-checklist.md` | `npm run check`；书签纯函数/E2E；主题与布局恢复 E2E；`npm run test:all` |
| 2026-07-28 | docs/plan | 新增下一阶段可执行计划：先建立任务解析证据与 Schema，再接入主进程公司模型网关、AI 辅助导入和可编辑预览，随后实施通用 AI 助手、测量驱动的模块化与性能优化；明确密钥边界、多模型协作、测试矩阵、停止和退出条件 | `docs/NEXT_PHASE_DEVELOPMENT_PLAN_2026-07-28.md`、`README.md`、`docs/PROJECT_HANDBOOK.md` | 文档事实核对；`git diff --check`；敏感信息扫描 |
| 2026-07-29 | feat/fix | 将逐网页返回书签从单层 URL 升级为每标签最多 20 条的返回历史；保留旧 `returnBookmarkUrl` 兼容字段，默认按钮返回最近一页，历史入口可选择更早页面，并补充迁移、上限和 Electron E2E 测试 | `renderer.js`、`style.css`、`tests/page-return-bookmark.test.js`、`tests/page-return-bookmark.e2e.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm run test:all`；多级历史纯函数与 E2E |
| 2026-07-28 | fix/security | 修复导入 7 项已确认问题：缺/未知 taskType 进 unresolved 且不默认勾选；规则与 AI 统一 fieldEvidence（原文行号/来源标记/逐字段编辑/manual 标记/应用前 confirm）；AI 超限分批保留 sourceLine、按原文行合并不覆盖规则结果；requestId + AbortController 真取消；模糊负责人不猜测（剩余文本进备注）；同稳定键多现有任务进冲突组（禁自动选最后一个，用户选定 targetId 才可更新）；`ai:test-model`/`ai:parse-todo-lines` 拒绝未注册模型 | `task-import-helpers.js`、`llm-task-parser.js`、`main.js`、`preload.js`、`renderer.js`、`style.css`、`package.json`、`tests/ai-import-regression.test.js`、`tests/ai-import.e2e.js`、`tests/parse-todo-lines.test.js`、`tests/task-import-helpers.test.js`、`tests/llm-task-parser.test.js`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | `npm test`（155/155）；`npm run test:e2e` 全链通过（新增 AI 导入 E2E 19/19）；`git diff --check` |
| 2026-07-28 | feat/fix | 网页标签增加逐标签可选的一层返回书签（返回/切回、隐藏/恢复、关闭即清除历史）；任务中心增加默认专注视图、完整视图和保守的疑似重复提示，筛选始终可查完整数据；安全 HTTP E2E 使用随机端口，消除生产工作台占用 `38924` 导致的假失败 | `renderer.js`、`index.html`、`style.css`、`main.js`、`tests/page-return-bookmark.test.js`、`tests/page-return-bookmark.e2e.js`、`tests/task-focus-helpers.test.js`、`tests/task-focus-view.e2e.js`、`tests/security-http.e2e.js`、`README.md`、`regression-checklist.md` | `npm run test:all`（单元/契约 89/89；E2E 111 项断言全通过）；书签 E2E（6/6）；专注视图 E2E（4/4）；安全 HTTP E2E（11/11） |
| 2026-07-25 | feat | 完成 TokenBox headless JSONL gateway 与工作台扩展：模型事件证据、源日志/SQLite 审计、JSON/CSV 导出、中转站导入和逐字段对账；Rust core 继续拥有扫描、去重、游标、Decimal 计价和账本规则 | `../../tokenbox/src-tauri/src/bin/tokenbox-bridge.rs`、`../../tokenbox/src-tauri/src/commands/mod.rs`、`../../tokenbox/src-tauri/src/storage/mod.rs`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css` | `npm test`（81/81）；`npm run test:all`；`npm run build:bridge:stage`；TokenBox `npm run build`；桥接 UI smoke（2,495 Token / 3 models / audit PASS） |
| 2026-07-25 | fix | Apply the 2026-07-24 adversarial review: IPC path/token boundaries, report period/orphan preservation, completion timestamps, same-lane reorder, artifact lifecycle, and local server status | `main.js`, `preload.js`, `renderer.js`, `tests/adversarial-fix-regression.test.js` | `npm test`; `npm run test:e2e` |
| 2026-07-24 | feat/security | 集成作业批阅方差工具：保留 Python 批阅引擎，新增懒启动 FastAPI 侧车、动态 loopback 端口、随机令牌、用户数据目录、上传/路径约束、工作台内嵌视图（已退役：2026-10-12 界面原生化为原生视图）和契约测试；排除真实密钥与运行产物 | `integrations/homework-variance/`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`.gitignore`、`tests/homework-variance-integration-contract.test.js` | `npm test`（70/70）；Python `py_compile`；Uvicorn health/401/authorized smoke；隔离 Electron iframe smoke（已退役：2026-10-12 界面原生化）；`npm run pack` |
| 2026-07-24 | docs/chore | 完成洁癖收尾：同步当前稳定基线与工作区状态，清理已关闭回归登记，标记历史计划与验收清单，明确 E2E 挂起和 sidecar linker 阻塞；确认运行时个人数据、E2E 夹具与本地 agent 配置边界 | `README.md`、`.gitignore`、`docs/PROJECT_HANDBOOK.md`、`docs/FEATURE_PLAN_THREE.md`、`docs/ACCEPTANCE_CHECKLIST_ABC.md`、`regression-checklist.md` | `npm run check`；`npm test`（69/69）；`npm run pack`；只读 Git/残留盘点 |
| 2026-07-22 | feat/refactor | 接入长期 Token 统计方案：TokenBox 增加 headless JSONL sidecar，工作台通过白名单 IPC 展示模型/日期筛选、账本汇总和扫描警告；补充 sidecar staging 与契约测试 | `main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`scripts/stage-tokenbox-bridge.js`、`tests/tokenbox-integration-contract.test.js`、`../../tokenbox/src-tauri/src/bin/tokenbox-bridge.rs` | `npm test`（69 项）；TokenBox `npm run build`；`cargo fmt --check`；真实 bridge 构建待本机 linker |
| 2026-07-17 | fix | 删除任务确认弹窗加宽并补内边距/换行，避免说明文字被裁切 | `index.html`、`style.css`、`docs/PROJECT_HANDBOOK.md` | 打开删除确认，长任务名说明完整可见 |
| 2026-07-17 | feat | 任务卡三区拖拽改状态、完成时限 dueDate（默认本周日）、跨周清理已完成任务（completedAt 归属周） | `renderer.js`、`index.html`、`style.css`、`tests/task-lane-helpers.test.js`、`package.json`、`docs/PROJECT_HANDBOOK.md` | `npm test`；人工：跨区拖拽、时限排序、上周 completed 加载后消失 |
| 2026-07-17 | docs | 同步手册检查点与数据流：托盘重命名、裁切覆盖原图、拖拽收尾；检查点改为 2026-07-17 | `docs/PROJECT_HANDBOOK.md` | 手册与 README/代码行为核对 |
| 2026-07-17 | fix/feat | 修复主体拖拽“粘住”（blur/visibility/buttons=0 强制结束 + guest mouseup）；任务托盘支持重命名；裁切改为覆盖原图（webp→png） | `renderer.js`、`main.js`、`preload.js`、`README.md`、`docs/PROJECT_HANDBOOK.md` | `npm test`；人工：拖出再回、托盘改名、裁切后无 `_cropped` |
| 2026-07-17 | fix | 终端/右分屏/底部分屏拖动尺寸可覆盖主题：从 `body[data-theme]` 与相关 media 移除 `--terminal-height`、`--right-sidebar-width`，默认只保留在 `:root` | `style.css`、`docs/PROJECT_HANDBOOK.md` | 主题下拖动终端高度、右分屏宽度、底部分屏高度；`node --check` 无语法影响 |
| 2026-07-17 | docs | 日常启动改为桌面 `打开个人工作台.vbs`：独立进程、无黑窗、无 launch.log；弃用桌面 cmd/ps1；手册与 README 同步 | 本机桌面 `打开个人工作台.vbs`、`docs/PROJECT_HANDBOOK.md`、`README.md` | 双击 vbs 打开工作台；关闭启动器不影响应用 |
| 2026-07-16 | fix | 周报表格删除入口可见性：操作列 sticky、删除按钮文案与样式增强；允许表格删空 | `renderer.js`、`index.html`、`style.css`、`tests/weekly-report.e2e.js` | `npm test`；`node tests/weekly-report.e2e.js` |
| 2026-07-16 | feat | 任务卡产物徽章（对话/报告/卡片）、文件夹回扫缓存、报告完成后台系统通知；归档任务不回扫 | `renderer.js`、`main.js`、`style.css`、`tests/task-artifact-helpers.test.js`、`package.json`、`docs/FEATURE_PLAN_THREE.md` | `npm run check`；`npm test` |
| 2026-07-16 | feat | 任务中心搜索/状态 chips/学校筛选与归档：默认隐藏 archived，写回待做任务排除归档；统计卡仍用全局计数 | `renderer.js`、`index.html`、`style.css`、`tests/task-filter-helpers.test.js`、`package.json`、`docs/FEATURE_PLAN_THREE.md` | `npm run check`；`npm test` |
| 2026-07-16 | feat | 周报历史周次列表、上一周/下一周、默认姓名与标题模板（prefs.weeklyReportDefaults）；从任务再生成保留手动备注 | `main.js`、`renderer.js`、`index.html`、`style.css`、`tests/weekly-report-helpers.test.js`、`tests/weekly-report.e2e.js`、`docs/FEATURE_PLAN_THREE.md` | `npm test`；`node tests/weekly-report.e2e.js` |
| 2026-07-16 | feat | 增加 DOCX 周报导出、完整周报 HTML/纯文本复制和表格专用 HTML/TSV 复制，明确已有表格粘贴受目标编辑器控制 | `weekly-report-docx.js`、`main.js`、`renderer.js`、`index.html`、`tests/weekly-report-docx.test.js`、`tests/weekly-report.e2e.js` | `npm run test:all` |
| 2026-07-16 | feat | 新增周报中心：从任务生成、独立快照、手动编辑、预览、企业微信富文本复制、HTML/Markdown 导出 | `main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css` | `npm run test:all` |
| 2026-09-07 | feat | 增加作业注入器独立分享包（白名单复制源码、生成清单与 SHA-256 校验文件；Windows 启动脚本首次自动安装锁定依赖，运行数据与分享包隔离；该分享形态已随 2026-10-12 界面原生化退役，打包脚本/启动器/接收者说明均已删除） | `integrations/homework-injector/README.md`、`README.md` | `npm run check`；`npm test`；PowerShell 运行打包脚本并核对 ZIP 内容/校验和 |
| 2026-07-16 | docs | 建立本项目主手册、维护规则和代码入口 | `docs/PROJECT_HANDBOOK.md`、`README.md`、`AGENTS.md` | 文档入口与状态核对 |

## 12. 相关文档

- 应用快速介绍：`personal-workbench/README.md`
- 下一阶段实施计划：`personal-workbench/docs/NEXT_PHASE_DEVELOPMENT_PLAN_2026-07-28.md`
- A/B/C 本机验收清单：`personal-workbench/docs/ACCEPTANCE_CHECKLIST_ABC.md`
- 回归清单：`personal-workbench/regression-checklist.md`
- 任务系统要求：`personal-workbench/task_system_requirements.md`
- 自动化重构方案：`personal-workbench-automation-plan.md`
- 产品路线图：`personal-workbench-roadmap.md`
- 交接记录：`handoff/`
- 架构决策：`decisions/architecture-decisions.md`
- 协作协议：`PROTOCOL.md`
- Token 统计原生设计：`personal-workbench/docs/superpowers/specs/2026-09-17-tokenbox-native-design.md`
- 作业批阅集成说明：`integrations/homework-variance/README.md`
- 作业注入集成说明：`integrations/homework-injector/README.md`
