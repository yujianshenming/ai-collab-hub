# Personal Workbench 项目手册

> 这是 `personal-workbench` 的当前事实主文档。它描述产品边界、功能、架构、数据、测试、版本状态和维护规则。规格书、审查报告与交接文档可以补充历史背景，但与本手册冲突时，必须先核对代码和测试，再更新本手册。

- 最后更新：2026-09-04
- 项目类型：Windows Electron 桌面应用
- 代码入口：`main.js`、`preload.js`、`renderer.js`
- 当前工作分支：`codex/personal-workbench-redesign`
- 上一稳定基线：`personal-workbench-stable-2026-07-16`
- 本次检查点：2026-09-04，在上述基线之上继续修复图片型 DOCX 的 OCR 题号与图片归属：过滤科学计数法/公式伪题号、恢复“如题…图”内联题号，按逐图片 OCR 片段把全部媒体资产归入题目，并将 OCR-only 题干中的图片回写为真实 HTTPS URL；OCR 默认缓存不再污染源码目录。针对大文档评分生成增加快速路径（3 题批次、默认 2 路并发、45 秒请求上限、输入长度上限、轻微 rubric 自动平衡与本地保底），超时/连接失败不会再被误判为格式异常拆批，连续两批网络失败会熔断剩余请求，避免模型网关波动拖垮整单；题卷现在支持 `full`、`questions-only` 和 `document-rubric` 三种内容模式，后两者不调用评分标准模型，`document-rubric` 直接校验并写入规范文档中的完整评分细则；评分标准仍按题型生成结构化 `rubric`，默认模型为 `gpt-5.6-sol`。网页端留空批阅名称会使用原始上传文件名，留空批阅描述会生成本地确定性说明，已选文件可移除/清空且不删除本地源文件。真实平台写回仍需在已登录环境人工核对。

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
| 常驻网页标签 | 已实现 | `renderer.js` 的标签、webview、分屏逻辑；逐标签可选的页面返回书签 |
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
| 能力训练助手原生迁移 | 原生代码切片已完成并有纯函数/契约/隔离 E2E；真实平台人工验收待执行 | `training-platform.js`、`training-step-helpers.js`、`training-agent-helpers.js`、`training-llm-helpers.js`、`training-pro-helpers.js`、`training-card-helpers.js`、`training-injection-helpers.js`、`training-session-docx.js`、`training-prompt-export-helpers.js`、`__training_assistant__`；覆盖普通/Pro 对话、AI 自动回答/自动运行、Prompt 模型测试与导出、会话历史、剧本/历史、平台注入和背景图 |
| 平台字段试注入 | 预研 / 辅助能力 | `platformFieldMap`、`platform:test-inject` |
| 主题 | 已实现 | 默认 `morning`（晨光事务所），并可切换 `sakura`、`sky`、`night`；已有偏好保持不变 |
| 周报中心首版 | 已实现 | `__weeklyreport__`、历史周次、模板姓名/标题、编辑器、预览、HTML/Markdown/DOCX 导出和表格复制 |
| Token 统计 | 已实现，构建 sidecar 后可用 | `__tokenbox__`、TokenBox Rust sidecar、Codex/Claude Code 日志扫描、模型/日期筛选、证据审计、导出和 relay 对账 |
| 作业批阅方差 | 已集成首版，需本机 Python 依赖与平台登录态 | `__homework_variance__`、`integrations/homework-variance`、懒启动 FastAPI 侧车、批阅进度/均值/总体方差/Excel 导出 |
| 作业注入 | 已集成并修复题号/分值完整性、评分标准质量与图片型 OCR 归属，新增规范评分细则文档直注模式，需本机 Node 依赖与平台登录态 | `__homework_injector__`、`integrations/homework-injector`、懒启动 Node 侧车、混排题号解析/源分值审计/题型 rubric 校验与定向重试/OCR 伪题号过滤与图注恢复/图片资产归题/模型生成/文档评分细则确定性解析/平台草稿写入 |
| 任务导入确定性解析器 | 已实现并有契约测试 | `task-import-helpers.js`：字段级证据、`validateImportedTask` Schema 校验、新增/更新/不变差异分类 |
| AI 模型网关（主进程） | 已实现，需本机配置 API key | `llm-model-registry.js`、`llm-client.js`、safeStorage 密钥（`userData/llm-secret.bin`）、偏好界面「AI 模型」区 |
| AI 辅助任务解析 | 已实现并有契约测试 | `llm-task-parser.js`、导入预览「未解析行」AI 按钮；审阅优先，低置信度默认不勾选 |
| 日志大厅、按需 Codex 现场会诊与只读 AI | V1 已实现并有单元/契约/E2E；只读 MCP 已注册，需重启 Codex 后人工确认真实现场隐私预览 | `__diagnostics__`、`diagnostics-*.js`、`workbench-observer-core.js`、`workbench-observer-mcp.js`、`tests/diagnostics.*`、`tests/workbench-observer-*.test.js` |
| 直接上传企业微信/腾讯文档 | 未实现 | 当前使用 HTML/纯文本剪贴板或 DOCX 文件导出 |

### 网页页面标签行为

- 功能只适用于 `web` / `local-web` 标签，由每个标签独立设置。
- 开启后，网页左侧只保留原来的 34px 窄栏；只有至少两个已打开页面时才出现。点击后弹出页面列表，标签名使用网页标题，不显示原始链接。
- 只有 `target=_blank` / `window.open` 这类新开页面才会增加侧边标签。本页内跳转、SPA 路由、刷新和地址栏后退不会新增标签，只更新当前标签的地址和标题。
- 网页使用 `target=_blank` 或 `window.open` 时由主进程拒绝创建子窗口并复用当前 `webview`，同时通知渲染进程把这次导航记成新页面标签。
- 对教师平台 `/tch-hike/` 壳产生的同源 `/agent-course-full/` 目标，主进程会映射回 `/tch-hike/agent-course-full/`；renderer 在已完成的导航事件中用 `history.replaceState` 替换当前历史项，不用 `loadURL` 追加重复历史；共享导航 helper 还会压平重复的 `/tch-hike/agent-course-full/` 前缀，覆盖相对 `window.open` 解析后形成的 malformed route；工作台启动时也会迁移已保存的根入口，保留外层侧栏和 qiankun 事件桥；独立入口与跨域地址保持原样。
- 网页顶栏的查找/替换只在用户主动打开工具后对当前 webview 执行受限脚本：查找可见主文档中的 `textarea`、文本输入框和 `contenteditable` 文本；替换只写回可编辑匹配，返回匹配总数/可替换数，不读取或持久化网页正文；`Ctrl+H` 由主进程和 renderer 双层桥接，覆盖工作台与网页焦点。
- 查找框输入角色节点的 `data-id` 时按身份匹配；真实平台（Polymas 教师平台）的 NodeView 包装元素**不写 `data-id`/`data-label`**，因此同时支持按**屏幕上渲染出来的角色名**匹配。替换框粘贴一段完整的角色标签（`<blue data-type="role" data-id="…" data-label="…">…</blue>`）即切换为**结构化替换**。纯文本替换路径不变。
- 结构化替换写入优先走**编辑器自己的事务**：`view.state.tr.replaceWith(pos, pos + nodeSize, roleBlockType.create(attrs))`。这是唯一能精确定位节点、并通过 schema 实例化目标角色的路径，也是唯一**不需要依赖粘贴管线**的路径。只有拿不到 EditorView 时才退回「选中整个 NodeView 包装元素 + 派发 paste」（该路径在真实平台手工粘贴时有效，但合成派发依赖编辑器对事件选区的读取方式）。
- 结构化替换的硬约束：目标角色的身份**以文档为准** —— 目标名字必须已在正文里存在过某个角色节点，`data-id` 取自文档中该角色的样本；文档里没有的角色一律拒绝（提示先在文档里引用一次），**从不编造 id**。标签畸形（缺属性、id 非法、嵌套标签、带多余尾巴）一律拒绝并退回纯文本路径。
- 角色匹配**不能**用 `data-id` 是否存在来判断：真实平台的包装元素没有该属性，早期实现因此把每个角色都误判成普通文字，替换走文本层写出标签字面量却仍报成功。角色身份必须由显式标记（`kind: "role"`）承载。回归探针 `tests/role-selector-fidelity.e2e.js` 复刻真实 DOM 形状固定这一点。
- `replaceAll` 每替换一处就**重新扫描**，而不是在首次快照上批量执行：拥有文档模型的编辑器每次事务都会重渲染，首次快照里其余匹配的文本节点引用会全部失效，批量写法只会改写第一处。
- 匹配高亮使用 **CSS Custom Highlight API**：只给**当前选中的那一处**上橙色（`#FF7A00`），目的是让用户看见替换点在哪里，而不是把整篇文档染色。不向网页 DOM 插入任何元素（`<mark>` 之类会被编辑器 schema 拒绝），关闭面板即清除。
- 网页内的隐藏按钮只隐藏该网页的侧边标签栏；编辑标签并重新勾选「显示页面标签」可恢复。
- 关闭功能会删除该标签的 `pageTabs`、`lastVisitedUrl`、`lastVisitedTitle`、`returnBookmarkUrl` 和 `returnBookmarkHistory`，但保留独立的 `lastSessionUrl` 作为重启后的页面位置；地址栏原有后退/前进功能不受影响。
- 地址栏后退优先使用 webview 原生历史；原生历史为空时回退到标签主页。侧边页面标签用于切换已打开的页面，不再当作浏览历史栈。
- 网页标签名默认尊重用户输入；当名称是 URL/hostname/path 时，加载到网页 `<title>` 后自动替换为标题，标题缺失时显示可读的 hostname/path。
- 工作台重启恢复网页标签后，地址栏和后退/前进按钮必须由当前 `activeTabId` 决定；周报等内置视图的异步渲染不得把活动网页误判为内置页而隐藏浏览器控制。
- webview 初始 URL 必须在 `partition` 配置和 DOM 挂载完成后再设置；主文档遇到可恢复的瞬时网络错误（含 `ERR_EMPTY_RESPONSE`、连接重置、连接拒绝、名称解析失败和超时）时按 300ms / 1s / 2.5s 自动重试，失败期间不得让会话恢复的主页→深层页重放提前推进；教师平台 malformed shell route 必须在持久化恢复和 popup 导航入口处先归一化；超过上限才提示用户刷新。

### 任务中心专注视图

- 默认使用「专注视图」：依次优先进行中/评估中、暂停、未提交、过期、两天内到期任务，再按时限补足到 6 项；紧急任务超过 6 项时全部保留。
- 「全部任务」保留原有三分区卡片；视图选择保存在 renderer `localStorage` 的 `personal_workbench_task_center_view`。
- 搜索、状态 chip 或学校筛选属于用户的明确查询，会临时绕过专注数量限制，确保列表之外的任务仍可找到；顶部统计卡始终按全量任务计算。
- 学校、课程、任务类型三项标准化后完全相同的记录会显示“疑似重复”提示。该提示只提供证据，不自动合并、归档或删除任务。

### 周报中心首版行为

- 从当前任务生成一份独立的周报快照，不直接修改任务记录。
- 表格字段为：课程名称、学校名称、任务名称、任务进度、任务数量、任务状态、本周建议情况描述。
- 支持手动添加/删除表格行、非量化事项和产品需求 / Bug / 卡点 / 疑问；表格「操作」列 sticky 固定在右侧，删除按钮始终可见。
- 周报按 `YYYY-Www` 保存；标题、姓名和日期范围可编辑。
- 支持历史周次列表（已保存草稿）、上一周 / 下一周切换，以及 `type=week` 输入任意跳转；切换前若有未保存修改会先落盘。
- 新建周次草稿可使用偏好模板：默认姓名 `weeklyReportDefaults.author`、可选标题模式 `weeklyReportDefaults.titlePattern`（占位符 `{period}` `{year}` `{isoWeek}` `{month}` `{weekOfMonth}`）；周报信息区提供「存为默认」姓名按钮。模板只影响新建草稿，不覆盖已保存周报。
- 「从任务生成」按 `sourceTaskId` 合并刷新进度/学校/课程等字段，保留手动备注与无来源任务的手动行；已有草稿时 toast 提示“手动备注已保留”。
- 完整周报复制操作同时写入纯文本和 HTML，适合粘贴到企业微信文档；“复制表格”只写入表格 HTML 和 TSV，适合粘贴到目标表格首个单元格。
- 支持导出 HTML、Markdown 和 DOCX；导出时由主进程打开系统保存对话框，DOCX 由 `weekly-report-docx.js` 生成 OOXML 文档并保留表格。
- 周报数据保存到 Electron `userData/weekly-reports.json`，与 `tasks/weekly_tasks.json` 分离，并有备份与临时文件原子替换。
- 周报默认值保存在 `userData/workbench-prefs.json` 的 `weeklyReportDefaults` 字段。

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
- AI 能力经公司 Polymas 网关，Base URL 固定为 `https://llm-service.polymas.com/api/openai/v1` 且只存在于主进程；renderer 不能注入地址，也不能直接发起模型请求；`ai:test-model` 与 `ai:parse-todo-lines` 均校验模型属于本地注册表，未注册模型直接拒绝、不出网。
- API key 优先级：环境变量 `PERSONAL_WORKBENCH_LLM_API_KEY` > 会话内临时 key > `userData/llm-secret.bin`（safeStorage 加密）。key 不写日志、不进任何 IPC 返回值；`ai:get-config` 只返回配置状态、加密可用性与模型列表。
- 模型注册表内置 9 个模型，仅 `stableDefault` 模型可设为默认模型（默认 `claude-sonnet-4-6`）；默认模型保存在 `workbench-prefs.json` 的 `llmDefaultModel`。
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
  BRIDGE[tokenbox-bridge.exe / JSONL stdio]
  TOKENDB[TokenBox SQLite 账本]
  LOGS[Codex / Claude Code JSONL 日志]
  HW[作业批阅内嵌 iframe]
  PY[Python FastAPI 批阅侧车]
  HWDATA[userData/homework-variance]
  INJ[作业注入内嵌 iframe]
  NODE[Node 注入器侧车]
  INJDATA[userData/homework-injector]
  POLY[Polymas 作业接口]
  LLMGW[Polymas 模型网关 HTTPS]
  TRAIN[Polymas 能力训练 API HTTPS]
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
  MAIN -->|白名单 IPC| BRIDGE
  BRIDGE --> TOKENDB
  BRIDGE --> LOGS
  UI -->|启动/重试| PRELOAD
  MAIN -->|动态回环端口 + 随机令牌| PY
  PY --> HWDATA
  PY --> POLY
  UI --> HW
  HW --> PY
  MAIN -->|动态回环端口 + 随机令牌| NODE
  NODE --> INJDATA
  NODE --> POLY
  UI --> INJ
  INJ --> NODE
  MAIN -->|固定 Base URL + 主进程持钥| LLMGW
  MAIN --> DIAG
  DIAG --> DIAGDATA
  DIAG -->|用户主动分析后，普通 Chat Completion| LLMGW
  CODEX -->|仅用户显式共享期间| OBSERVER
  OBSERVER -->|只读当前共享指针与事件包| DIAGDATA
  UI -->|训练助手| PRELOAD
  MAIN -->|固定 origin + Cookie 代理| TRAIN
```

### 进程职责

#### `main.js`：主进程与系统边界

- 创建主窗口，配置 `contextIsolation: true`、`nodeIntegration: false` 和 `webviewTag`。
- 管理 Electron session、下载、文件系统、任务目录、本地 HTTP 服务、终端 PTY、CLI 和桌面应用进程。
- 负责所有需要系统权限的操作：读写文件、打开目录、系统文件选择器、剪贴板、导出文件。
- 启动并管理 TokenBox sidecar；TokenBox IPC 每个入口绑定固定 gateway method，不把任意命令、路径或 method 转发给 renderer。
- 按需启动并回收作业批阅 Python 侧车：分配 loopback 动态端口、生成访问令牌、健康检查、注入用户数据根目录，并在退出时结束 Python 进程树。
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

- 管理标签、内置任务中心、能力训练助手、内置周报中心、Token 统计视图、作业批阅方差视图、作业注入视图、日志大厅、任务状态、任务舱、卡片复制状态和 UI 事件。
- 任务数据和周报数据都通过 `window.workbench` 读写；renderer 不直接访问文件系统。
- `TASK_CENTER_ID`、`TRAINING_ASSISTANT_ID`、`WEEKLY_REPORT_ID`、`TOKENBOX_ID`、`HOMEWORK_VARIANCE_ID`、`HOMEWORK_INJECTOR_ID` 和 `DIAGNOSTICS_ID` 是内置视图 ID，不能当成普通网页标签创建 webview。
- `updateTopbarForActive` 在未传入显式标签时从 `activeTabId` 解析普通标签，防止异步内置视图渲染覆盖活动网页的地址栏状态。
- 网页导航同时维护 `lastSessionUrl` 与可选返回栈；显式的刷新、地址栏后退/前进和返回书签导航会标注导航意图，避免把刷新或原生历史遍历写成新的返回页。
- `resolveWebTabName` 只替换 URL-like 标签名；`nameSource: "custom"` 的用户名称不会被网页 `<title>` 覆盖。
- 日志大厅只提交问题描述、时间范围和受限布局快照；截图/源码片段/普通日志在用户预览和主动点击分析后才进入模型请求，renderer 不接触 API key、源码路径或原始文件内容。
- 「给 Codex 看」必须先采集原活动视图再切换日志大厅；renderer 只能通过固定 IPC 创建/共享/停止共享事件包，不能设置共享路径、令牌或时长。

## 5. 关键数据与持久化

### 5.1 版本库中的文件

| 路径 | 作用 | 提交规则 |
|---|---|---|
| `personal-workbench/*.js`、`index.html`、`style.css` | 应用源码 | 应提交 |
| `personal-workbench/tests/` | 静态和 Electron 回归测试 | 应提交 |
| `personal-workbench/sidecars/` | TokenBox bridge 本地 staging 目录 | 只提交说明文件；`*.exe` 由构建生成并忽略 |
| `personal-workbench/integrations/homework-variance/` | 作业批阅方差集成源码、FastAPI 页面和依赖说明 | 提交代码与示例配置；不提交 `secrets.json`、`output/`、上传文件和 `__pycache__/` |
| `personal-workbench/integrations/homework-injector/` | 作业注入器集成源码、Web UI、独立分享打包脚本和依赖说明 | 提交代码；不提交 `node_modules/`、`tmp/`、上传文件和 Cookie/JWT 临时文件；分享 ZIP 由 `package-share.ps1` 在仓库外生成 |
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
- `homework-variance/`：作业批阅侧车的任务 JSON、上传文件、状态、Excel 和可选 LLM 凭证。
- `homework-injector/`：作业注入侧车的上传文件、临时 Cookie/JWT、OCR 缓存和启动日志。
- Electron session、缓存和其他运行时文件。

renderer 的 `localStorage` 也位于 Electron 用户数据目录。其中：

- `personal_workbench_tabs` 保存标签配置。网页标签可保存 `lastSessionUrl` 作为关闭/重启后的页面位置；网页书签开启时还可包含 `returnBookmarkEnabled`、`returnBookmarkHidden`、`lastVisitedUrl`、`lastVisitedTitle`、兼容旧版本的 `returnBookmarkUrl` / URL 数组和最多 20 项 `{ url, title }` 形式的 `returnBookmarkHistory`；关闭功能时只清除返回历史字段。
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

- 工作台不解析原始日志，也不在 renderer 内复制计费规则；`main.js` 启动 `tokenbox-bridge.exe`，通过 JSONL stdin/stdout 调用 TokenBox 的 Rust 核心。
- sidecar 通过 JSONL gateway 暴露 `refresh_dashboard`、`get_dashboard`、`get_evidence`、`export_dashboard`、`get_audit_summary`、`export_audit_report`、`import_relay`、`get_reconciliation`、`backup_database`、`rebuild_usage_ledger` 和对应导出接口；`refresh_dashboard` 先增量扫描 Codex / Claude Code JSONL，再从 `%LOCALAPPDATA%\TokenBox\tokenbox.db` 读取统一账本。
- renderer 只提交 provider、from、to、model、format 等白名单参数，展示总 Token、billable input、官方估算成本、中转站实际金额、请求次数、模型用量、每日用量、事件级 evidence、源日志/SQLite 审计和 relay 逐字段对账；未识别模型和扫描警告保留显示，并提供 SQLite 备份和带备份的派生账本重建。
- sidecar 不是 HTTP 服务，不接收任意文件路径、shell 命令或 prompt/response/tool 内容；relay 导入只写规范化账单字段与 source hash。工作台 preload 暴露固定 TokenBox 操作，不暴露任意 method 或命令转发。
- 开发态可从 `../../tokenbox/src-tauri/target/release/tokenbox-bridge.exe` 发现 sidecar；打包态使用 `resources/sidecars/tokenbox-bridge.exe`。运行 `npm run build:bridge:stage` 后再 `npm run dist` 才会把统计能力放进安装包。

`npm run build:bridge` uses `scripts/build-tokenbox-bridge.js`: it selects MSVC when `link.exe` exists, otherwise the installed GNU Rust toolchain plus `TOKENBOX_MINGW_BIN` or a WinGet MinGW package.
### 5.6 作业批阅方差集成

- `integrations/homework-variance/polymas_grade_engine.py` 保留原项目的批阅状态机：`init` → 多轮 `next` / 平台轮询 → `report`；评分以平台返回产物为准，再计算均值和总体方差。
- 评分解析统一使用 `score-breakdown.v1`：题卷读取 `questionScores`，论文/报告读取 `dimensionScores`，并保留总分、满分、分项得分、分项满分、缺失警告和评分模式；新任务把规范化结果写入每轮状态。
- `GET /api/jobs/{job_id}/score-breakdown?file_index=<n>` 返回单份答卷的逐轮总分与分项矩阵，接口只返回分数、状态和脱敏元数据。旧状态会按需读取对应 `runs/*_run<n>.json`，必要时重新解析归档中的平台产物，不要求重新批阅。
- Excel `评分表` 现在包含总分/分项、满分、每轮得分、均值、总体方差、有效轮次和数据状态；`批阅明细` 保留每一轮的分项列，论文/报告不会退化为只有总分。
- `integrations/homework-variance/web_server.py` 提供批阅台页面和任务 API。它由 `main.js` 懒启动，监听 `127.0.0.1` 的动态端口，所有 `/api/*` 路由在工作台模式下必须带随机令牌。
- `integrations/homework-variance/web/static/index.html` 作为 iframe 页面承载原有上传、任务历史、进度卡片和 Excel 下载流程；页面通过 `X-Workbench-Token` 访问 API，下载链接使用令牌查询参数。
- 批阅台宽屏使用可伸展双栏；评分矩阵自身横向滚动，答卷列保持可读并支持按需展开分项；历史任务列表限制在视口相关高度内纵向滚动，接口仍保留最多 50 条历史记录。
- 评分标准前置链路由 `POST /api/analyses`、`PATCH /api/analyses/{id}`、`POST /api/analyses/{id}/approve` 和 `sync-preview` 组成：来源正文先经过 `rubric_analysis.py` 归一化为题卷（逐项评分）或论文/报告（维度评分），前端逐项编辑并要求来源证据后确认。
- `analyses/<analysis_id>/` 只保存来源文件、抽取正文和 rubric；分析接口不接收 JWT/Cookie。确认后的 `analysis_id` 会写入批阅任务配置/元数据，当前平台写回故意停留在脱敏映射预览，未确认真实接口协议前不发起远端写入。
- 任务配置、平台凭证、上传文件、状态文件、评分表和可选 `secrets.json` 位于 `app.getPath("userData")/homework-variance`，不是源码目录；仓库只提交引擎、服务、前端和示例凭证配置。
- 运行前需要 Python 3.10+ 和 `integrations/homework-variance/requirements.txt` 中的依赖（PDF/PPTX 正文提取依赖可选，未安装时接口明确提示）。便携包通过 `extraResources` 带入 Python 源码，但当前不捆绑 Python runtime，未安装依赖时工作台应显示明确错误。
- 集成入口文档：`integrations/homework-variance/README.md`；Electron 边界契约测试：`tests/homework-variance-integration-contract.test.js`。

### 5.7 作业注入集成

- `integrations/homework-injector/core.js` 保留原项目的文档解析、题目切分、大模型生成和 Polymas 草稿写入。
- 评分标准生成由 `lib/pageFormat.js` 提供题型模板与结构化 JSON 提示，`lib/rubricQuality.js` 负责校验采分点合计、客观题 exact 约束、过程题拆分和平台文本格式化；旧版 `evaluationDescription` 仍可兼容，但会在结果摘要标记为 legacy。`core.js` 先按 `full`/`questions-only`/`document-rubric` 内容模式分流：仅题目模式不调用模型，直接从源文档生成最小题目评分项；文档直注模式由 `lib/rubricDocumentParser.js` 确定性解析“题目、参考答案、得分点、扣分点、批阅说明”，校验每题得分点合计、声明总分和平台长度后直接写入；完整模式的小文档按题型控制批次并对漏题/坏 JSON/校验失败执行单题重试，大文档/OCR 使用 3 题混合批次和有界并发，限制每题/每批输入长度，轻微分值失配先确定性修补；超时/连接失败不拆批，连续两批失败会熔断剩余请求并使用带 `rubricWarnings` 的本地保底项，不让单题无限重试拖垮整单。
- `lib/fileParser.js` 对 DOCX 的 HTML/Markdown/纯文本候选统一扫描题号，不再按单一正则族择一；支持数字点号、反斜杠转义点号、顿号、`第 N 题` 和 `N-M` 混排。解析完成后 `validateQuestionSet` 对源题号与最终题号做缺失/多余校验，失败时在任何平台写回前中止。
- 图片型章节 DOCX 进入 Windows OCR 后，会先归一化中点/中文连接符等题号变体；同章节题号形成主簇时过滤科学计数法、单位字母和解题步骤产生的伪标记，并从“如题 10一9图”这类内联图注恢复缺失题号。题号选择在整份 OCR 文本上完成，避免前半章被后半章的伪题号挤掉。
- 题卷 `scorePolicy` 默认是 `source`：从题目标题首行提取“本题/满分/（N 分）”整题分值，未标分题才使用默认值；`total` 和 `manual` 仍可显式选择。`parseSummary` 返回题号、源分值、未标分题和 DOCX 媒体/提取警告，`sourceMark`/`scoreSource` 只用于本地审计，平台配置发送前会剥离。
- DOCX 图片由 `lib/docxAssets.js` 按 Mammoth HTML 中的出现顺序建立富文本块和 asset id；OOXML 尺寸用于恢复显示比例，PNG/JPG 直接上传，EMF/WMF 通过受控 `render-vector.ps1` 转 PNG。对于图片本身承载题号的 OCR-only DOCX，Python 侧同时返回逐图片片段，解析器按题号把每个 asset 归入题目；`core.js` 再把没有 Mammoth 富文本块的图片追加到题干。`polymasClient.js` 只允许固定 `/basic-resource/file/easy/upload`，成功后将 `ossUrl` 写入 `questionStem` 的 `<img>`；Mammoth 的 VML/OLE/图片警告仍进入实时日志和结果摘要，便于人工复核复杂公式、电路图。
- `integrations/homework-injector/webui.js` 提供注入器页面和任务 API。它由 `main.js` 懒启动，监听 `127.0.0.1` 的动态端口，所有 `/api/*` 路由在工作台模式下必须带随机令牌。
- `integrations/homework-injector/webui.html` 作为 iframe 页面承载原有上传、模型选择和实时日志流程；页面通过 `X-Workbench-Token` 访问 API。
- `webui.html` 的文件列表显示每个原始文件名，提供带无障碍标签的「移除」和多文件「清空已选文件」操作；按钮只重建待上传的 `FileList`，不触碰电脑上的源文件。名称为空时使用原始文件名，描述为空时由 `core.js` 根据标题、题量、总分和内容模式生成默认说明并写入 API/浏览器表单。
- 上传文件、临时 Cookie/JWT 和 OCR 缓存位于 `app.getPath("userData")/homework-injector`，不是源码目录；独立调试且未设置数据根时，OCR 回退缓存使用系统临时目录，避免在集成源码树生成 `tmp`。
- 运行前需要 Node.js 和 `integrations/homework-injector/package.json` 中的依赖。便携包通过 `extraResources` 带入源码，但不捆绑 `node_modules`；未安装依赖时工作台应显示明确错误。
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
8a. 作业注入 iframe 将文件上传到 loopback Node 侧车；侧车先解析并统一扫描题号、提取源分值和媒体警告，再做完整性校验，之后按 `full`/`questions-only`/`document-rubric` 分流。文档直注模式先按规范标题和字段别名解析完整评分细则，锁定源文档分值并在任何平台 API 写回前校验得分点合计、声明总分和长度；图片型 DOCX 的 OCR 题号会过滤公式伪标记、补回图注题号，并把逐图片片段映射到当前题目；`source` 策略把题头分值传入评分配置，`total`/`manual` 只有显式选择时覆盖（文档直注模式禁止覆盖）；LLM 评分标准按题型分批生成结构化 rubric，大文档使用有界并发、超时和有限补偿，避免单题重复等待；DOCX 图片先转为浏览器可显示格式并上传资源服务，再把真实 URL 回填到富文本题干；评分项展示名最后由 `ordinal`/`type` 策略生成，源题号仍用于匹配；审计摘要随结果返回。
9. 任务舱托盘可对任务夹内文件重命名（`tasks:file-action` + `resolveTaskPath`）；图片裁切覆盖原路径（先写临时文件再 rename；`webp` 输出为同主名 `.png` 并删除原文件）。
10. 任务结束后按用户选择清理临时任务目录；任务记录保留必要的状态和产物路径。
11. 训练助手从活动任务 `cards.md` 读取剧本，先通过主进程读取当前平台配置和开始/结束节点生成 dry-run；平台节点、连线、配置、评价项和背景图写入均由固定 IPC 顺序执行，界面确认后才调用写端点，失败返回 partial 清单。
12. 周报中心只读取当前任务，生成可编辑快照；保存周报不会改变第 1 至 11 步的数据。

## 7. 安全边界

- 主窗口使用 context isolation，普通 webview 不拥有 Node.js 能力。
- 工作台 session Token 只允许注入本地项目或 `localhost` / `127.0.0.1` 页面；普通外网网页不能读取。
- 本地 HTTP 服务默认监听 `38924`，敏感路由需要 session Token。
- `local-apps` 静态服务和 `temp/tasks` IPC 必须进行绝对路径边界检查，不能只用字符串前缀比较。
- 扩展 API 按扩展 ID、manifest 权限和 host permission 门控；修复扩展问题时不能把权限扩大到 `<all_urls>`。
- 原生能力训练 API 只接受 `training-platform.js` 中的固定 endpoint/method、JSON body 和当前活动训练页面；API origin 固定为 `https://cloudapi.polymas.com`，Cookie/Authorization 由主进程读取，renderer 只收到脱敏上下文与 JSON 响应。通用训练 API IPC 拒绝写端点，Prompt/注入/背景图专用 IPC 还必须收到 `confirmed: true`。
- 剧本转卡片只允许主进程原生选择器选取 `.md`/`.txt`/`.doc`/`.docx`/`.pdf`，源文件上限 256 KiB，`cards.md` 上限 2 MiB；renderer 不能提交任意源文件路径或写入路径。DOC/PDF 解析为本地有界 best-effort 文本提取，复杂样本必须人工复核。
- AI 密钥和网关请求只在主进程执行；生成内容先在 renderer 通过既有 `cards.md` 解析器校验，保存目标固定为当前活动任务目录的 `cards.md`，覆盖已有文件必须经用户确认，不自动提交到平台。
- 诊断事件在落盘前统一脱敏：URL 去掉 query/hash、用户目录归一化，Bearer/API key/JWT/Cookie、请求/响应正文、终端输入输出、剪贴板、网页正文和表单值不进入新日志。`extension-debug.log` 继续作为旧的只读历史文件保留，扩展事件只同步一份摘要到新日志。
- 日志大厅的源码证据只经过 `diagnostics-source.js` 固定白名单、规范路径、扩展名和 6 文件/80 KiB 限制；导出目录由主进程系统选择器产生。AI 请求使用普通 Chat Completion，不提供 tool/function calling，模型只能读取已批准证据并生成文本建议，不能修改源码、写业务数据、执行命令或重启应用。
- 截图最大 1920 像素宽、4 MiB，始终先在日志大厅预览；视觉协议仅接受受控 `data:image/*;base64`，明确视觉不支持才降级为文本并标注“AI 未查看截图”，鉴权/网络/超时不做视觉降级。
- Codex 现场会诊默认关闭；MCP 只提供一个无参数只读工具，不暴露网络端口、写操作、控制操作或任意路径。读取必须同时满足固定 10 分钟 TTL、签发工作台进程仍存活、共享指针未变化、事件包 realpath 位于 `userData/diagnostics/incidents` 内；截图/源码共享开关在观察器侧再次执行，不能只依赖 UI。
- TokenBox sidecar 只从固定候选路径启动，并且要求文件扩展名为 `.exe`；renderer 不能指定 sidecar 路径、方法名或启动参数。sidecar 的 stdout 只承载 JSONL 协议，stderr 只作为诊断信息。relay content 在主进程和 Rust gateway 两侧均限制为 50 MiB。
- 作业批阅侧车只由主进程启动，固定绑定 `127.0.0.1` 动态端口；主进程生成随机令牌，Python 服务保护所有 `/api/*` 路由，renderer 不可指定任意 Python 命令、端口或数据目录。
- 作业注入侧车只由主进程启动，固定绑定 `127.0.0.1` 动态端口；主进程生成随机令牌，Node 服务保护所有 `/api/*` 路由，renderer 不可指定任意 Node 命令、端口或数据目录。
- 作业注入解析阶段不读取或回传 Cookie/JWT；上传文件仍限于侧车 `userData/homework-injector` 数据目录，源题号完整性校验在任何平台 API 写回前执行。图片上传只使用固定资源接口，凭证沿用用户 Cookie，返回的 `ossUrl` 才能进入平台题干；DOCX 媒体警告与上传计数只进入本地日志/结果摘要，不改变凭证边界。
- 作业批阅侧车限制任务编号、单文件大小和文件数量；评分表下载会把路径解析限制在对应任务目录内，防止任务元数据把文件下载路由带出数据根目录。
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
npm run build:bridge:stage  # 自动选择 MSVC 或 GNU toolchain
```

当前 E2E 覆盖：启动冒烟、日志大厅与只读 AI 诊断、训练助手、会话历史、平台编排、Pro bridge、卡片舱、P1 缺陷、HTTP 安全、主题和 webview 生命周期、下载归档、逐网页返回书签、会话恢复、瞬时 webview 加载失败恢复、教师平台持久化路由归一化、网页查找/替换、任务专注/完整视图、任务重启恢复、任务状态/子任务、周报生成与持久化、AI 导入，以及批阅台分项评分/宽屏/历史滚动回归；本轮 `npm test`（单元/契约 323/323，测试并发 4）和完整 `npm run test:e2e` 均通过，真实平台写回仍属于人工验收范围。
`tests/diagnostics.e2e.js` 使用隔离 userData 和本地假网关覆盖实时事件、筛选、长时间线内部滚动、AI 配置状态、无错误布局快照、原活动视图采集、截图预览/取消、显式十分钟共享、权限缩小后撤销、未点击前不出网、文本降级、网关失败对话留痕、固定报告、按当前范围复制/导出、徽标、持久化恢复与冷启动关闭共享（25/25）。能力训练原生切片的 URL/API 边界、步骤响应归一、普通对话状态机、AI 人格/消息、Pro 命令、Prompt、会话历史、脚本解析/注入计划和 main/preload/renderer 契约由对应 `tests/training-*.test.js` 与 `tests/training-assistant-contract.test.js` 覆盖；`tests/training-assistant.e2e.js` 检查登录页不误判、精确教师平台入口、教师平台主页与外部 Edge 标签边界、合法任务 URL 直接打开与 lookalike 拒绝、脱敏上下文、Pro 防误调用、Pro 步骤结束/bridge 关闭、普通训练首卡/回答/下一步/完成/会话持久化、自动回答、自定义测试人格和测试网关 Bearer 边界（19/19）；`tests/training-session-history.e2e.js` 覆盖多会话列表/详情、内联重命名、DOCX 导出、恢复、删除和清空（7/7）；`tests/training-platform-workflow.e2e.js` 通过仅限 loopback 的 E2E mock 实际跑通主进程认证代理、cards.md 读取、dry-run、配置/节点/流程/评价项写入、Prompt 写回、注册模型连通性测试、AI Prompt 修改预览/历史、全部/选中 TXT 导出和背景图写回（22/22）；`tests/training-pro-bridge.e2e.js` 在 Electron renderer 中实际执行固定 Pro bridge，验证固定 WSS、心跳、事件轮询、用户输入和关闭（8/8）。训练会话 DOCX 和 Prompt 文件导出的边界由 `tests/training-session-docx.test.js`、`tests/training-prompt-export.test.js` 覆盖；训练平台真实登录、真实网关、真实 Pro 页面和平台写入仍属于人工验收范围。

作业批阅集成的本地验证：

```powershell
python -m py_compile integrations/homework-variance/web_server.py integrations/homework-variance/polymas_grade_engine.py
python -m pytest integrations/homework-variance/tests -q
node tests/homework-variance-score-breakdown.e2e.js
node --test tests/homework-injector-parser.test.js tests/homework-injector-rubric.test.js
```

另有一次不接触平台网络的 Uvicorn 冒烟：健康检查返回 `200`；无令牌访问 `/api/jobs` 返回 `401`；带令牌可读取空任务列表；本轮 API 测试还覆盖新状态分项矩阵、旧归档回读和令牌保护，Electron E2E 覆盖宽屏双栏、分项展开和 50 条历史列表内部滚动。真实批阅仍需要用户提供有效的 Polymas 作业 URL、JWT/Cookie、作业文件和平台登录态，不能用离线契约测试替代。

2026-07-24 洁癖收尾核对结果：`npm run check` 通过；`npm test` 通过（69/69）；`npm run pack` 通过，但因当前机器没有 Rust MSVC `link.exe`，构建产物不包含 `tokenbox-bridge.exe`。最近一次完整 E2E 尝试中，启动冒烟通过，随后 `cards-bay.e2e.js` 长时间无输出，已停止该测试进程，因此不能把 `npm run test:e2e` 或 `npm run test:all` 标记为全量通过。

2026-07-24 作业批阅集成后的最新回归：`npm test` 通过（70/70）；隔离 Electron 点击「作业批阅方差」并加载本地 iframe 通过；`npm run pack` 已确认 `resources/integrations/homework-variance/web_server.py` 存在。`npm run test:all` 已通过冒烟、卡片舱和 P1 缺陷，随后在既有 `security-http.e2e.js` 以 8/10 失败停止：正确 session token 访问 `/tabs` 仍返回 401，以及联接目录安全用例返回 404 而不是测试期望的 403；这两项不属于本次作业批阅改动，仍不能把全量 E2E 标记为通过。

2026-07-28 最新回归：上述安全 E2E 失败已确认是生产工作台与测试实例争用固定 `38924`，请求误入生产实例所致，并非 token 或联接目录保护失效。测试改用随机 loopback 端口后，`npm run test:all` 全量通过：单元/契约测试 89/89，E2E 从启动冒烟到周报流程 111 项断言全部通过；用户的生产工作台可在测试期间保持打开。

2026-07-28 导入 7 项修复后的回归：`npm test` 通过（155/155，含新增 `tests/ai-import-regression.test.js` 契约测试与按新语义重写的 `tests/parse-todo-lines.test.js`）；`npm run test:e2e` 全链通过并新增 `tests/ai-import.e2e.js`（19/19：隔离 userData/任务文件 + 本地随机端口假网关，覆盖预览分组、冲突候选选择、逐字段编辑、AI 合并、真取消、应用落盘）；`git diff --check` 无空白错误。

人工验收仍然重要的场景：

- 真实浏览器中的扩展注入和重新打开扩展后的行为。
- 已登录的普通能力训练页面：步骤读取、开始卡片、回答、下一步、自动回答/自动运行、Prompt 写回和重启恢复；开发者工具确认 renderer 没有 Cookie/Authorization 字段。
- 已登录的能力训练 Pro 页面：受控 bridge 连接固定 WSS，真实收发用户/机器人消息、心跳、步骤切换、结束和切换页面后的关闭；未登录、普通平台页和 lookalike 域名不误调用训练接口。
- 已登录平台的 cards.md dry-run、配置/节点/流程/评价项写入与背景图写回；必须按 partial 清单复核平台结果，复杂 DOC/PDF 样本需核对解析内容。
- 插件回退路径：工作台扩展设置仍能从插件 `dist` 加载，原生切片失败时不删除或覆盖插件源码/dist。
- 真实页面验收按 [`TRAINING_REAL_PAGE_ACCEPTANCE.md`](./TRAINING_REAL_PAGE_ACCEPTANCE.md) 的普通训练、Pro、平台注入、Prompt/回退四组记录；没有脱敏证据时不得把人工验收标记为完成。
- 报告下载完成后：前台 toast；窗口在后台时 Windows 系统通知（依赖通知权限与专注助手设置）。
- 企业微信文档对完整周报 HTML、表格 HTML/TSV 剪贴板的实际粘贴效果；目标编辑器可能选择新建表格或按 TSV 填充已有表格，这是第三方粘贴策略，应用无法强制改变。
- TokenBox 真实 sidecar 构建、首次扫描本机 Codex / Claude Code 日志、筛选结果与重启后的账本复用需要在本机手工验收；自动化契约测试不读取用户真实日志。
- 作业批阅方差需要手工验收 Python 解释器/依赖、平台认证、真实上传、批阅轮询、方差结果和 Excel 下载；自动化测试只验证 Electron/Python 边界和本地令牌，不读取真实 Cookie、作业或平台数据。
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
- Token 统计依赖外部 TokenBox Rust sidecar；当前仓库不提交二进制，若缺少 MSVC linker 或未执行 staging，工作台会明确显示“未找到 sidecar”，不会退化为猜测或重复解析。
- 作业批阅方差依赖本机 Python 3.10+、FastAPI 等依赖和 Polymas 平台接口；当前打包只携带源码，不携带 Python runtime，目标机器需要先安装依赖。
- 作业批阅侧车仍需要用户在页面输入平台 JWT/Cookie；它只保证本地服务边界和数据目录隔离，不负责刷新或验证平台登录态。
- 扩展兼容层依赖第三方扩展版本、登录态和平台页面结构，自动化测试不能覆盖所有真实页面变化。
- 平台字段注入是辅助能力，selector 映射失效时应提供明确反馈，而不是静默写入。
- 周报目前没有企业微信/腾讯文档 API 直连，也没有多人协作冲突合并；它是本地快照 + 剪贴板工作流。
- DOCX 导出保留周报表格结构；企业微信/腾讯文档的实际粘贴行为仍由目标编辑器决定，表格专用复制通过 HTML + TSV 提高兼容性但不承诺填充每一种已有表格。
- 系统通知依赖 Windows 通知权限与专注助手；失败时静默，不阻塞下载归档与前台 toast。
- 任务卡产物回扫依赖 `listTaskFiles` 与内存 cache；任务很多时靠 debounce + 仅未归档任务回扫控制 IPC 频率。
- 图片裁切覆盖原图不可撤销；`webp` 会变成 `.png`，需在真实样本上确认平台是否仍接受。
- 完整 E2E 会启动多个 Electron 实例，开发时应使用测试隔离环境，不能让夹具污染真实用户数据。
- 完整 E2E 会占用较多时间并顺序启动多个 Electron 实例；必须保留随机端口和独立 userData/task/download 根目录，防止测试请求或夹具落入用户正在运行的工作台。

### 推荐顺序

1. A/B/C 与近期拖拽/托盘/裁切修复已落地；继续人工验收企业微信粘贴、Windows 后台报告通知、裁切覆盖与拖拽收尾。
2. 处理 `regression-checklist.md` 中仍未关闭的真实浏览器和上传边界风险。
3. 在不改变 IPC 的前提下拆分任务状态、文件总线、扩展兼容和报告生成模块。
4. 只有在真实需求明确后，才评估企业微信/腾讯文档的官方接口或导出格式。

## 11. 变更记录

| 日期 | 类型 | 内容 | 关键文件 | 验证 |
|---|---|---|---|---|
| 2026-09-03 | perf/fix/test | 针对大篇幅/OCR 题卷评分生成过慢与网关波动：快速路径改为最多 3 题、默认 2 路有界并发和 45 秒请求上限，同时限制每题/每批输入长度；超时/连接失败不再被误判为格式异常拆批，连续两批网络失败会熔断剩余请求；轻微 rubric 分值失配确定性平衡，仍失败使用带警告的本地保底模板，避免整单因少数题目阻塞 | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/rubricQuality.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/README.md`、`tests/homework-injector-rubric.test.js`、`README.md`、`regression-checklist.md` | 定向测试覆盖超时误判、输入压缩、并发与熔断；大文档模拟请求失败仍返回 31 个有界评分项 |
| 2026-09-03 | feat/test | 题卷新增可切换的 `full`/`questions-only` 内容模式：仅题目模式跳过评分标准模型与平台 AI 描述生成，保留题号、源分值/本地总分、题干和图片；CLI 与 Web UI 均可切换，并补充零模型请求与答案剥离测试 | `integrations/homework-injector/core.js`、`integrations/homework-injector/webui.html`、`integrations/homework-injector/webui.js`、`integrations/homework-injector/inject.js`、`tests/homework-injector-rubric.test.js`、`tests/homework-injector-integration-contract.test.js` | 题目模式定向测试与全量回归通过；论文/报告仍固定使用评分模式 |
| 2026-09-04 | feat/test | 题卷新增 `document-rubric` 文档直注模式：按规范 Markdown/TXT/DOCX/PDF 文本确定性解析题目、参考答案、得分点、扣分点和批阅说明，校验每题得分点/总分/长度后直接写回；不调用本地或平台大模型；旧 `--direct` 先识别完整细则，旧题目文档自动回退兼容解析 | `integrations/homework-injector/lib/rubricDocumentParser.js`、`integrations/homework-injector/core.js`、`integrations/homework-injector/webui.html`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/package.json`、`tests/homework-injector-document-rubric.test.js`、`tests/homework-injector-integration-contract.test.js` | 文档直注单测覆盖字段别名/分值拦截/零模型/API AI 关闭/OCR 图片归属；真实大学物理第10章样本识别 31 题、310 分 |
| 2026-09-04 | fix/test | 修复作业注入器默认元数据与待上传文件管理：网页上传留空名称时沿用原始文件名并去掉扩展名，避免临时路径时间戳进入批阅名称；留空批阅描述时由本地生成包含标题、题量、总分和模式的确定性说明，完整模式仅在需要时调用平台 AI；文件列表显示原始名称，支持逐个移除/一键清空，执行期间禁用操作且不删除电脑源文件；平台 AI 返回空/过短描述时也回退到本地说明 | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/fileParser.js`、`integrations/homework-injector/lib/polymasClient.js`、`integrations/homework-injector/lib/browserFill.js`、`integrations/homework-injector/webui.js`、`integrations/homework-injector/webui.html`、`tests/homework-injector-document-rubric.test.js`、`tests/homework-injector-integration-contract.test.js`、`README.md`、`integrations/homework-injector/README.md`、`regression-checklist.md` | 定向注入器测试 44/44；`npm run check`；`npm test` 337/337；真实平台写回仍需人工验收 |
| 2026-09-03 | fix/test | 修复图片型章节 DOCX 的 OCR 题号不完整与图片丢失：归一化中点/中文连接符，过滤科学计数法、单位字母和解题步骤伪题号，从“如题…图”内联引用恢复缺失题号；Python 返回逐图片 OCR 片段并按题号归属全部媒体，OCR-only 题干回写真实 HTTPS 图片；独立调试缓存移到系统临时目录，避免污染源码树；单元测试并发固定为 4 以适配 Windows/Node 24 的本机 OCR 样例 | `integrations/homework-injector/lib/fileParser.js`、`integrations/homework-injector/lib/ocrDocx.py`、`integrations/homework-injector/core.js`、`integrations/homework-injector/README.md`、`tests/homework-injector-parser.test.js`、`package.json`、`README.md`、`regression-checklist.md` | 真实大学物理样例识别 10-1~10-31（31/31），179 个图片资产全部归属；注入器解析定向测试 15/15；全量单测以 `--test-concurrency=4` 运行 319/319；`npm run check`、Python `py_compile`、`git diff --check` |
| 2026-09-03 | feat/fix/test | 修复论文/报告批阅只显示总分的问题：统一解析 `dimensionScores` 与题卷 `questionScores`，保存 `score-breakdown.v1`，为旧归档提供按需回读；评分表增加分项、满分、有效轮次和状态；批阅台改为宽屏双栏、分项展开矩阵和历史列表内部滚动 | `integrations/homework-variance/polymas_grade_engine.py`、`web_server.py`、`web/static/index.html`、`tests/test_grade_engine_pure.py`、`tests/test_score_breakdown_api.py`、`tests/test_score_breakdown_report.py`、`tests/homework-variance-score-breakdown.e2e.js`、`tests/homework-variance-integration-contract.test.js`、`README.md`、`docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | Python 侧车测试通过、`py_compile` 通过、内联脚本语法检查通过、`npm run check` 通过、完整 `npm run test:e2e` 通过；`npm test` 仍被既有未跟踪作业注入器重构的 11 个失败阻断 |
| 2026-09-02 | feat/fix/test | 评分标准生成改为按题型分批的结构化 `rubric`：选择/填空题 exact 全对全错，简答题独立概念采分点，计算题公式/列式/结果过程分；校验采分点合计、答案与平台文本长度，漏题或坏项只对对应题目定向重试；兼容旧版 `evaluationDescription`，默认模型切换为 `gpt-5.6-sol` | `integrations/homework-injector/core.js`、`integrations/homework-injector/lib/pageFormat.js`、`integrations/homework-injector/lib/rubricQuality.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/config.json`、`tests/homework-injector-rubric.test.js`、`README.md`、`regression-checklist.md` | 注入器 rubric 定向测试 8/8；解析/集成定向测试 22/22；`npm test` 315/315；`npm run test:all` 通过（单测 315/315，隔离 E2E 全部通过）；真实平台仍需人工验收 |
| 2026-09-01 | fix/feat/test | 修复作业注入器 DOCX 题号混排选择单一正则导致 1-6 题静默丢失的问题；统一扫描多种题号格式并在写回前做完整性校验；题卷默认保留题头整题分值，显式 `total` 才重分配；DOCX 图片按顺序提取、EMF/WMF 转 PNG、固定资源接口上传并写入富文本真实 URL；评分项支持 `第N题`/按题型命名；增加图片资产映射与源分值回归 | `integrations/homework-injector/lib/fileParser.js`、`integrations/homework-injector/lib/docxAssets.js`、`integrations/homework-injector/lib/render-vector.ps1`、`integrations/homework-injector/lib/polymasClient.js`、`integrations/homework-injector/core.js`、`integrations/homework-injector/inject.js`、`integrations/homework-injector/webui.js`、`integrations/homework-injector/webui.html`、`integrations/homework-injector/lib/pageFormat.js`、`integrations/homework-injector/README.md`、`tests/homework-injector-parser.test.js` | 定向解析/图片资产/端到端审计测试；`node --check`；真实 `第一章.docx` 解析 11/11 题、16 张图片、源分值 5-11 保留；真实平台图片上传协议已在临时登录页探查确认 |
| 2026-08-27 | feat/fix/test | 公司主页侧边书签改为浏览器式页面标签：只在 window.open/target=_blank 时新增，页内路由只更新当前标签；侧边显示网页标题而不是 URL | `renderer.js`、`main.js`、`preload.js`、`index.html`、`style.css`、`tests/page-return-bookmark.test.js`、`tests/page-return-bookmark.e2e.js` | 书签纯函数测试；隔离 Electron 书签 E2E |
| 2026-08-27 | feat/security/test | 集成作业注入器：保留 Node 解析/生成/草稿写入，新增懒启动 loopback 侧车、动态端口、随机令牌、用户数据目录、工作台内嵌 iframe 和契约测试；上传文件与 Cookie/JWT 临时文件不进源码目录 | `integrations/homework-injector/`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`.gitignore`、`tests/homework-injector-integration-contract.test.js` | `npm test`（290/290）；侧车 `/health` 200、无令牌 `/api/models` 401、带令牌可访问 |
| 2026-08-10 | fix/security/test | 修复独立能力训练 Pro 自动对话扩展在工作台内永远卡在“页面未就绪”：不再调用被工作台明确禁用的 `tabs.sendMessage`/`scripting.executeScript`，改由绝对 `file:` webview preload 在页面脚本前捕获当前任务的真实 `trainV2`，扩展经 host permission、活动 webContents、Pro URL、taskId 和三命令 allowlist 校验后轮询与发送；不新建 WebSocket | `training-pro-autopilot-bridge.js`、`preload-training-pro.js`、`preload-popup.js`、`main.js`、`renderer.js`、`tests/training-pro-autopilot-bridge.test.js`、`package.json`、独立扩展 `ability-training-pro-autopilot` 0.1.3 | 独立扩展 `npm run check`、16/16 单测；工作台 `npm run check`、281/281 单元/契约；会话恢复重放 E2E 6/6；完整 `npm run test:e2e` 22 组全部通过 |
| 2026-08-10 | feat/security/test | 作业批阅新增评分标准前置链路：上传来源文件后由模型分类题卷/论文报告，生成逐项评分或维度评分草稿；支持来源证据、分值和规则人工编辑/确认，确认的 `analysis_id` 带入批阅任务并写入批阅状态/Excel 摘要；平台写回暂只提供对应位置映射预览，不猜测未确认的远端接口 | `integrations/homework-variance/rubric_analysis.py`、`web_server.py`、`polymas_grade_engine.py`、`web/static/index.html`、`requirements.txt`、`tests/test_rubric_analysis.py`、`integrations/homework-variance/README.md` | Python rubric 单测与既有侧车单测；`py_compile`；HTML 内联脚本语法检查；平台真实写回待脱敏协议夹具与已登录环境 |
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
| 2026-07-24 | feat/security | 集成作业批阅方差工具：保留 Python 批阅引擎，新增懒启动 FastAPI 侧车、动态 loopback 端口、随机令牌、用户数据目录、上传/路径约束、工作台内嵌视图和契约测试；排除真实密钥与运行产物 | `integrations/homework-variance/`、`main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`、`package.json`、`.gitignore`、`tests/homework-variance-integration-contract.test.js` | `npm test`（70/70）；Python `py_compile`；Uvicorn health/401/authorized smoke；隔离 Electron iframe smoke；`npm run pack` |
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
| 2026-09-07 | feat | 增加作业注入器独立分享包：白名单复制源码、生成清单与 SHA-256 校验文件；Windows 启动脚本首次自动安装锁定依赖，运行数据与分享包隔离 | `integrations/homework-injector/package-share.ps1`、`integrations/homework-injector/start-homework-injector.cmd`、`integrations/homework-injector/README-SHARE.md`、`integrations/homework-injector/README.md`、`README.md` | `npm run check`；`npm test`；PowerShell 运行打包脚本并核对 ZIP 内容/校验和 |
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
- TokenBox bridge 协议：`../../../tokenbox/docs/tokenbox-bridge-protocol.md`
- 作业批阅方差集成说明：`integrations/homework-variance/README.md`
- 作业注入集成说明：`integrations/homework-injector/README.md`
