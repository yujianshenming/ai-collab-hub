# 个人工作台 回归测试清单

> 测试工程师维护 · 2026-06-10 建立
> 最近同步：2026-09-07（补齐作业注入器独立分享包的白名单打包、首次依赖安装和 ZIP 校验）；附表只保留当前未关闭的代码风险，已修复项已从表中移除。
> 适用范围：每次交付（commit/Phase）合入后必须执行。静态部分可在不启动应用的情况下完成；动态部分需启动应用。
> 启动方式（避开 AttachConsole 崩溃）：不要用 `npm start` 包装器在沙箱终端里启动；用
> `Start-Process .\node_modules\.bin\electron.cmd -ArgumentList "." -WorkingDirectory <项目目录>`
> 或 Playwright `_electron.launch`（已验证可行，见 §0.2）。

---

## 0. 每次必跑的机器检查

### 0.1 静态检查
- [ ] `npm run check` 通过（仅语法层，查不出运行时引用错误）。
- [ ] 作业批阅集成额外执行 `python -m py_compile integrations/homework-variance/web_server.py integrations/homework-variance/polymas_grade_engine.py` 和 `python -m pytest integrations/homework-variance/tests -q`；`npm test` 包含 sidecar 边界契约测试。
- [ ] 作业注入集成执行 `node --check integrations/homework-injector/webui.js`；`npm test` 包含注入器 sidecar 边界契约测试。
- [ ] 作业注入解析回归：`tests/homework-injector-parser.test.js` 与 `tests/homework-injector-document-rubric.test.js` 覆盖 DOCX/Markdown 题号混排不漏题、规范评分细则字段别名/得分点合计/声明总分校验、OCR 科学计数法伪题号过滤与图注题号恢复、图片片段逐题归属、源文档整题分值优先、富文本图片 URL/顺序、评分项命名和端到端 `parseSummary`；默认策略不得把分值归一化到 100，`--total` 才允许重分配。
- [ ] 作业注入评分标准回归：`tests/homework-injector-rubric.test.js` 覆盖选择/填空 exact、简答独立采分点、计算题过程分、采分点合计校验、旧版文本兼容和坏项逐题重试。
- [ ] 作业注入模型默认值：侧车 `/api/models` 的 `defaultModel` 为 `gpt-5.6-sol`；评分标准默认温度为 `0.2`，模型返回的 `rubric`/审计字段不能进入平台正式评分配置。
- [ ] 作业注入名称/描述/文件选择回归：网页上传留空批阅名称时不出现侧车时间戳前缀，批阅描述始终有本地默认说明（完整模式可再由平台 AI 生成）；文件列表显示原始文件名，逐个「移除」和「清空已选文件」只清除待上传选择，不删除源文件；执行时这些按钮进入禁用状态。
- [x] 作业注入独立分享包回归：`package-share.ps1` 只复制运行白名单，ZIP 不含 `node_modules`、临时目录或凭证；解压后 `npm ci --omit=dev` 可完成，`start-homework-injector.cmd` 固定监听 `127.0.0.1` 并使用独立 `%LOCALAPPDATA%\HomeworkInjector` 数据目录（2026-09-07 已验证）。
- [ ] **DOM 对账**：`renderer.js` 的 `elements` 映射与所有 `querySelector("#...")` 引用的 id，逐一在 `index.html` 中存在（历史前科：`rightSidebarBody` 未定义导致右分屏 TypeError，2128665 修复）。
- [ ] **IPC 三端对账**：`main.js` 的 `ipcMain.handle/on` 通道名 ↔ `preload.js` 的 `ipcRenderer.invoke/send/on` ↔ `renderer.js` 的 `window.workbench.*` 调用，三端一致；`preload-popup.js` 用到的 `workbench:get-active-tab-info`、`workbench:get-cookies`、`workbench:get-session-token` 不得删除。
- [ ] 新增 DOM 事件监听的目标元素在对应视图模板中真实存在（含动态 innerHTML 模板里的 class 选择器）。
- [ ] `cards:generate-from-script`、`cards:cancel-generation`、`cards:save-generated` 三端契约一致；生成请求取消后 renderer 不落盘，保存只允许当前活动任务的固定 `cards.md`。
- [ ] `diagnostics:record/query/create-incident/get-incident/analyze/cancel-analysis/finalize-report/export-incident/delete-incident/clear-events` 三端契约一致；实时推送只使用 `diagnostics:event` / `diagnostics:alert`。
- [ ] `tests/diagnostics-contract.test.js` 保持 renderer 无任意路径/图片注入入口，模型请求不携带 tools/functions，诊断截图/布局快照不读取文本或输入值。

### 0.2 自动化冒烟（Playwright + playwright-core）
- [ ] `npm i --no-save playwright-core` 后用 `_electron.launch({ args: ["."] })` 启动。
- [ ] 涉及本地 HTTP API 的隔离测试使用 `PERSONAL_WORKBENCH_LOCAL_SERVER_PORT` 随机端口；生产工作台保持打开时，测试请求仍只进入测试实例。
- [ ] 应用窗口出现，标题为「个人工作台」。
- [ ] `#task-center-view` 可见（任务中心为默认落地页）；统计卡数字非空。
- [ ] 侧边栏 `#nav-task-center`、状态栏 `#sb-terminal` 可见。
- [ ] 监听 `pageerror` 与 `console.error`，3 秒内零未捕获异常。
- 注意：冒烟阶段**不要打开终端面板**（node-pty 在包装器控制台下可能 AttachConsole 失败）；终端相关用例放人工部分。

---

## 1. 分屏（右分屏 / 底部分屏）
- [ ] 拖动标签到窗口右侧 30% 区域 → 右分屏开启，分屏视图正确挂载（前科：rightSidebarBody）。
- [ ] 拖动标签到窗口底部 25% 区域 → 底部分屏开启。
- [ ] 同一标签不能同时占据右分屏与底部分屏；主视图与分屏不能是同一标签。
- [ ] 分屏 resizer 拖动正常，松手后嵌入式桌面应用窗口位置同步。
- [ ] 关闭分屏（× 按钮）后 viewport 回到主栈，webview 不重载（保留登录态/滚动位置）。
- [ ] 标签数不足时（右分屏<2、双分屏<3）有 toast 拦截。
- [ ] 分屏中的标签被删除时，分屏自动关闭且无残留引用。
- [ ] 为网页 A 开启「保存跳转前的页面」，从 A1 跳转 A2 后左侧书签出现；点击回到 A1，再点可回 A2。
- [ ] 网页 A 连续访问至少 3 个页面后，返回书签显示历史数量；历史入口可选择更早页面，默认按钮仍返回最近一页。
- [ ] 历史项优先显示网页 `<title>`，并附 hostname/path；没有标题时才显示地址作为主文本。
- [x] 隔离网页回归：3 个配置网页保持 3 个可切换标签；网址型标签名回填页面标题；`target=_blank` 不创建新标签；刷新当前页面不新增返回项；编辑书签设置不重建当前 webview；原生后退/前进不把前进页加入返回栈；教师平台壳路由规范化不制造重复历史（`tests/page-return-bookmark.e2e.js`，20 项断言）。
- [ ] 历史菜单可逐条删除、清空全部；删除最后一条后书签栏和历史入口一起消失。
- [ ] 网页内点击 `target=_blank` / `window.open` 链接后，新页面在当前工作台标签打开，并在左侧增加一个页面标签（标题不是 URL）；本页内跳转不会继续堆标签；不出现失控子窗口。
- [ ] 隐藏网页 A 的返回书签后不影响网页 B；编辑网页 A 并勾选「显示返回书签」后恢复。
- [ ] 关闭网页 A 的返回书签功能后，`personal_workbench_tabs` 不再保存其 `lastVisitedUrl` / `returnBookmarkUrl` / `returnBookmarkHistory`；普通地址栏后退仍可用。
- [x] 清空网页 A 的自定义返回历史后，地址栏后退仍可用；若 webview 原生历史为空，回退到标签主页（同上隔离 E2E）。
- [x] webview 初始 URL 在挂载后加载；`ERR_EMPTY_RESPONSE` 等瞬时主文档错误自动退避重试，首次失败后页面可恢复（`tests/webview-load-recovery.e2e.js`）。
- [x] 教师平台持久化标签和相对 `window.open` 目标不会保留重复的 `/tch-hike/agent-course-full/` 前缀，避免公司页面进入无限 loading（`tests/webview-navigation.test.js`、`tests/webview-route-normalization.e2e.js`）。
- [x] 当前网页查找/替换：`Ctrl+H` 或顶栏按钮打开面板；查找可见文本，替换当前/全部只写回 textarea、文本输入框和 contenteditable，显示总匹配与可替换数量；`tests/webview-find-replace.test.js`、`tests/webview-find-replace.e2e.js`。
- [x] 结构化角色替换：在「查找」框填角色名或 `data-id` 可跨不同显示文字找到同一声明角色的全部引用；在「替换为」框粘贴完整角色标签后，全部替换把每处引用整体改成目标角色（优先走编辑器事务，不依赖粘贴），页面里不留标签字面量，未涉及的角色不受影响，纯文本替换行为不变，只读文本不被改写；文档里不存在的目标角色一律拒绝且不编造 id；`tests/role-transaction-path.e2e.js`（7 项）、`tests/role-selector-fidelity.e2e.js`（16 项，复刻真实 NodeView 形状且包装元素**不含** `data-id`）、`tests/role-replace-probe.e2e.js`（14 项）、`tests/role-replace-refusal.e2e.js`（7 项，自建 Electron 宿主，可与已打开的工作台并存）。
- [x] 查找高亮：只给**当前选中**的那一处上橙色（`#FF7A00`），不把全部匹配染色；不向网页 DOM 插入任何元素；关闭面板即清除。
- [ ] 返回书签与右侧扩展面板同时使用时，两侧均可点击，webview 宽度正确收缩且无覆盖。

## 1.1 工作台状态恢复与默认主题
- [ ] 未保存过主题的新用户启动后使用「晨光事务所」；已有 `workbench-prefs.json` / 主题偏好不被覆盖。
- [ ] 关闭并重新打开工作台后恢复上次活动标签、右/底分屏、侧边栏折叠、终端开关、任务舱折叠和面板尺寸。
- [x] 网页标签恢复到上次深层页面时，异步周报加载不得隐藏地址栏；`tests/session-restore-replay.e2e.js` 同时验证活动标签、viewport、地址栏可见和原生后退。
- [ ] 删除或失效的标签不会在恢复时重新创建；重复分屏引用会被清理，任务中心等内置视图不会被错误放入分屏。

## 2. 终端（主终端 + CLI 标签）
- [ ] 状态栏「终端」按钮开关终端面板，按钮高亮 `.on` 态正确。
- [ ] 终端可输入命令并回显（node-pty 正常）；AttachConsole 失败时应用不闪退、终端区显示失败信息（main.js uncaughtException 守护）。
- [ ] 终端 resizer 拖动调高，xterm fit 后无错位。
- [ ] CLI 类型标签打开后自动启动命令、可输入；删除 CLI 标签后对应 pty 被杀掉（`tab:cleanup-resources`）。
- [ ] 窗口 resize 时各 CLI 终端 fit 不抛错。

## 3. 扩展
- [ ] 扩展设置弹窗可打开、可添加/删除行、保存后结果卡片显示成功/失败。
- [ ] 有 popup 的扩展出现在顶栏；点击在当前标签内打开扩展面板，再点关闭。
- [ ] 扩展按钮在 web/local-web 标签上可用；非 web 标签点击时应显示“不支持扩展面板”提示且不抛异常。
- [ ] 「刷新并重新加载扩展」按钮可用。
- [ ] preload-popup 的 chrome.tabs/chrome.cookies mock 不回归（扩展内能拿到活动标签与 cookie）。

## 4. 任务流水线（V3 任务驱动 UI）
- [ ] 任务中心为默认落地页；统计卡（总数/进行中/已暂停/已完成）与 weekly_tasks.json 一致。
- [ ] 首次进入默认是「专注视图」；进行中、暂停、未提交、过期/临期任务优先，普通待办最多补足到 6 项，紧急项不会因数量限制被隐藏。
- [ ] 切换「全部任务」可看到全部未归档记录；搜索、状态 chip 或学校筛选能命中专注列表之外的任务，且统计卡仍按全局计数。
- [ ] 学校、课程、任务类型三项完全相同的多条记录显示疑似重复提示；提示不修改、合并或删除任务 JSON。
- [ ] 添加/编辑/删除任务走居中 dialog，校验（学校/课程必填）生效。
- [ ] 「执行」→ 任务文件夹创建于 `temp/tasks/{id}_{school}_{course}/`，任务舱自动展开，步骤推进到「本地测试」。
- [ ] 下载 dialogue（json）→ 步骤推进「评估上传」，自动切到评估标签并尝试注入。
- [ ] 捕获 report（pdf）→ 状态变已完成、步骤「捕获报告」，「加载至 Hermes」按钮解除 disabled。
- [ ] 暂停：任务舱/把手/状态栏芯片全部消失，卡片变「已暂停」+「继续」；继续后状态完整恢复；双任务防冲突 toast。
- [ ] 结束任务：临时文件夹被清理，任务舱隐藏。
- [ ] 重新打开已完成任务（04ebbb3）：状态回退待处理，taskFolder/chatLogPath/reportPath 保留；再次执行复用同名文件夹，产物不丢失。
- [ ] 任务舱收起把手进度环、状态栏芯片文案 `n/5` 与当前步骤一致。
- [ ] 侧边栏脉冲点：评估上传亮评估标签、Hermes 阶段亮 Hermes 标签；`findTabByUrlPart` 对无 `url` 的标签不抛异常。

## 5. 文件总线（V3.1）
- [ ] 活动任务期间任意标签下载 → 文件落任务文件夹（非系统下载目录），toast「已捕获到任务文件夹」；重名追加 ` (2)`。
- [ ] 无活动任务时下载行为不变（temp/chats|reports|downloads）。
- [ ] 托盘实时刷新：资源管理器中增删文件，500ms 内托盘同步（fs.watch + debounce）。
- [ ] 托盘五操作可用：打开 / 定位 / 复制路径 / 裁切（仅图片）/ 删除（带确认），全部不能越出 temp/tasks。
- [ ] 活动任务期间任意网页点上传 → 弹工作台文件浮层；多选注入成功；「改用系统选择器」fallback 正常；ESC 取消等同用户取消。**（待确认项：`select-file-dialog` 事件在 stock Electron 是否存在，需真机点上传验证）**
- [ ] 评估页流水线自动注入行为不变（uploadQueue 优先，不弹浮层）。
- [ ] 图片裁切：默认底部 100px，覆盖原图；偏好（方向/像素）修改后生效；webp 输出为同主名 png。

## 5.1 剧本转卡片（工作台原生首版）
- [ ] 任务舱点击「从剧本生成」只打开 `.md`/`.txt`/`.doc`/`.docx`/`.pdf` 原生选择器；取消选择不写入任务文件夹。
- [ ] 超过 256 KiB、空文件、无效 UTF-8 或非文件输入被友好拒绝；源文件内容不通过 renderer 直接读取。
- [ ] 已配置模型时生成候选卡片；输出先经过 `cards.md` 解析，空卡片/缺名称/缺提示词不写盘。
- [ ] 已存在 `cards.md` 时必须二次确认覆盖；取消覆盖保留原文件；成功后卡片舱和产物徽章刷新。
- [ ] 未配置模型、网关失败、用户取消或点击取消生成时，任务目录中的 `cards.md` 保持不变。
- [ ] 成功生成的剧本可在能力训练助手中读取；历史列表有数量/内容上限，可单条删除或全部清空；复杂 DOC/PDF 需人工抽样核对文本。

## 5.2 能力训练插件原生迁移（代码闭环，真机验收待执行）
- [x] `tests/training-platform.test.js`：只接受 HTTPS 精确平台域名，正确解析 `trainTaskId` / `courseId` / Pro 路径；拒绝 lookalike host、任意绝对 URL、query string 和错误 method。
- [x] `tests/training-step-helpers.test.js`：插件已知的嵌套步骤响应、开始/结束节点、重复/畸形项归一正确。
- [x] `tests/training-agent-helpers.test.js`、`tests/training-llm-helpers.test.js`：普通训练请求体、首步骤选择、终止判定、会话恢复、消息上限、用户/对方角色、系统提示、测试人格和自动回答消息归一正确。
- [x] `tests/training-pro-helpers.test.js`：Pro 命令只接受固定 allowlist、绑定当前 taskId，页面脚本固定 WSS 且不接受 renderer 任意脚本。
- [x] `tests/training-pro-autopilot-bridge.test.js`：独立 Pro 扩展只接受 `connect/send/poll/close` 受限命令，主动创建当前活动 `trainTaskId` 对应的固定 `cloudapi` `trainV2`，发送 `userTextInput` 与 `continueCurrentStep`；工作台桥同时校验扩展 tabs 权限和 host permission，不开放通用消息或任意脚本。
- [x] `tests/training-card-helpers.test.js`：卡片过滤、原卡字段合并写回、选中卡片限定、Prompt JSON 解析、历史数量/总大小上限和原始 Prompt 回滚列表正确。
- [x] `tests/training-injection-helpers.test.js`：工作台与插件 A/B cards.md 解析、评价项提取、配置/节点/流程/评价项请求体、背景图原字段保留正确。
- [x] `tests/training-assistant-contract.test.js`：main/preload/renderer 三端 IPC 名称和原生视图入口保持接线；renderer 不可传入原生训练请求 headers；平台写入通用 IPC 被拒绝，专用写入 IPC 要求 `confirmed: true`。
- [x] 启动冒烟：`#nav-training-assistant`、上下文状态、读取步骤入口、普通对话/自动回答/自动运行/Prompt/注入控件和 preload API 存在；非训练页面只显示提示。
- [x] 隔离 Electron E2E：Pro 上下文显示脱敏 task/course/Pro 状态，不误启用普通步骤/写入接口；普通训练覆盖首卡、人工回答、下一步骤、完成和会话持久化，自动回答只访问测试网关并携带脱敏 Bearer key；登录主页、教师平台主页和外部 Edge 标签不误判为当前工作台训练任务，合法训练 URL 可直接打开到工作台且 lookalike 域名会被拒绝；训练助手共 19/19，且验证自定义测试人格与用户角色实际进入模型消息。
- [x] `tests/training-session-docx.test.js`、`tests/training-prompt-export.test.js`：会话历史元数据/日志/DOCX 生成、Prompt 文件名清洗/去重/数量与字节上限以及子目录穿越拒绝正确。
- [x] `tests/training-session-history.e2e.js`：多会话列表/详情、内联重命名、DOCX 导出、恢复当前任务、删除和清空，共 7/7。
- [x] `tests/training-platform-workflow.e2e.js`：loopback mock 下实际验证主进程认证代理、活动任务 `cards.md`、dry-run、配置/节点/流程/评价项写入、Prompt 写回、注册模型选择与连通性测试、AI Prompt 修改预览/历史（含历史 UI 的回滚/删除/清空）、全部/选中卡片 TXT 导出以及评估报告/任务文档参考文件选择、注入和清除，背景图写回，共 22/22。
- [x] `tests/training-pro-bridge.e2e.js`：在 Electron renderer 中执行固定 Pro bridge，验证固定 WSS、心跳、步骤/助手事件、用户输入、轮询和关闭，共 8/8。
- [x] `npm run check`、`npm test`（247/247）和 `npm run test:e2e`（19 组）在本次迁移收尾均通过；仅存在既有 Node/Electron deprecation warning；另有诊断 E2E 17/17。
- [ ] 真实人工验收：已登录普通能力训练页面能显示脱敏 task/course/Pro 状态与脚本步骤，能开始卡片、发送回答、自动运行、切换下一步骤并在重启后恢复；浏览器开发者工具确认 renderer 无 Cookie/Authorization 字段。
- [ ] 真实人工验收：已登录 Pro 页面能连接固定 WSS、收发消息、心跳、步骤切换、结束和关闭；切换网页/内置视图后旧通道关闭。
- [ ] 真实人工验收：完整重启工作台并刷新 Pro 页面后，独立扩展 0.1.3 不再显示 `tabs.sendMessage is not connected`，平台点击“测试”后显示通道已连接，并能完成至少一轮自动回答；开发者工具确认只有平台原有的一条 `trainV2`。
- [ ] 真实人工验收：cards.md dry-run、Prompt 写回、节点/流程/配置/评价项写入与背景图写回在真实平台结果一致；失败时按 partial 清单复核，不假设自动回滚。
- [ ] 真实页面验收按 [`docs/TRAINING_REAL_PAGE_ACCEPTANCE.md`](docs/TRAINING_REAL_PAGE_ACCEPTANCE.md) 记录普通训练、Pro bridge、平台注入/背景图和 Prompt/插件回退四组脱敏证据；四组均通过后再关闭本节。
- [ ] 原插件回退：工作台扩展设置仍能加载插件 `dist`，原生切片失败时不删除或覆盖插件源码/dist。

## 5.3 日志大厅与只读 AI 诊断中枢 V1

- [x] `tests/diagnostics-core.test.js`：事件 schema/枚举、URL query/hash 清理、用户目录归一化、Bearer/API key/JWT/Cookie 脱敏、详情截断、严重事件去重和 14 天/200 MiB 保留决策。
- [x] `tests/diagnostics-source.test.js`：源码固定白名单、扩展名/规范路径校验、路径穿越与 symlink 越界拒绝、最多 6 文件/80 KiB。
- [x] `tests/diagnostics-ai.test.js`：只读系统提示、固定十段报告、受控内联图片、视觉能力明确拒绝后的文本降级、鉴权/网络/超时不误降级、取消和迟到响应隔离。
- [x] `tests/diagnostics-store.test.js`：按日 JSONL、内存查询、事件包保存/导出/删除、源码/截图选项、普通日志清理不触碰已保存事件包。
- [x] `tests/diagnostics-contract.test.js`：主进程/preload/renderer IPC 对账；API key 不进诊断请求；无 tool/function calling；DOM 快照不含文本、HTML、输入值或路径入口。
- [x] `tests/diagnostics.e2e.js`：日志大厅切换、实时事件、分类筛选、长时间线内部滚动、AI 配置状态、无错误布局 Bug 证据、点击「给 Codex 看」先采集原活动视图、截图预览/取消、显式共享、固定 10 分钟、共享指针不含证据/描述、立即停止共享、权限缩小后撤销、重启默认关闭、未点击分析前无模型请求、文本降级明确显示未查看截图、网关失败对话留痕、十段定稿、按当前范围复制与系统选择器导出、严重徽标和重启恢复（25/25）。
- [x] `tests/workbench-observer-core.test.js`：真实 store 事件包交叉读取、固定 TTL、进程退出拒绝、截图/源码开关二次执行、路径/软链接/硬链接/大小/PNG 签名/共享竞态边界和再次脱敏。
- [x] `tests/workbench-observer-mcp.test.js`：stdio JSON-RPC 握手、单一无参数只读工具、文本+图片内容、默认未共享、非法工具/参数拒绝、无网络监听和无写文件依赖。
- [x] `tests/diagnostics-ai.test.js`：明确的 `image_url` 内容协议拒绝可降级文本；一般图片错误、鉴权、网络和超时仍不误降级。
- [x] 诊断事件不采集网页正文、表单值、Cookie、Authorization、剪贴板、终端输入输出或用户文件内容；旧 `extension-debug.log` 不删除、不迁移重写。
- [x] 本机已注册并启用 `personal-workbench-observer` stdio MCP；环境配置只固定 `userData` 根目录。新增 MCP 需重启 Codex 才进入工具列表，注册本身不会开启共享。
- [x] 本轮 `npm test` 已通过（294/294）；观察器定向测试 26/26，诊断 E2E 25/25；仅保留现有 Node/Electron deprecation warning，不作为失败。
- [ ] 人工隐私确认：重启工作台与 Codex 后，在真实页面点击「给 Codex 看」，确认采集的是点击前页面；预览并分别取消截图/源码后共享，使用 `inspect_shared_workbench_case` 核对返回范围；停止共享和 10 分钟到期后再次调用必须返回 `not_shared`。确认真实公司模型网关只返回建议，不执行命令、不改源码、不重启应用。
- [ ] 人工异常确认：真实 webview 连续加载失败、renderer 异常、窗口无响应和终端/sidecar 退出时，徽标/toast 规则符合“崩溃立即、加载失败 60 秒内三次”约束，且不自动调用 AI。

## 6. 安全四项（每次交付必测，不得回退）
- [ ] **composedPath 外点关闭**：任务卡「⋯」菜单内点删除，菜单行为正常、面板不误关（task_system_requirements §1）。
- [ ] **Token 注入白名单**：打开普通外网页面（如 baidu.com），在其 webview 控制台验证 `window.__workbenchSessionToken === undefined`；local-web 标签与 `http://127.0.0.1:*` 页面能拿到 token（§2.1）。
- [ ] **静态服务路径穿越**：`http://127.0.0.1:38924/local-apps/{tabId}/..%2F..%2F` 及同名前缀目录（如 base 为 `C:\X`，请求解析到 `C:\X-secret`）一律 403（§2.2）。
- [ ] **temp/tasks IPC 防穿越**：`tasks:open-folder / list-folder / list-files / file-action / crop-image / cleanup-folder / task:active-update` 传入 temp/tasks 之外的绝对路径（如 `C:\Windows`）、`..` 相对路径，全部拒绝；`temp/tasks` 根目录本身不可被 delete/cleanup。
- [ ] 本地 HTTP API 鉴权：`/cookies /events /broadcast /state /tabs /active-tab /active-task` 无 token 返回 401。
- [ ] 作业批阅侧车只监听 `127.0.0.1` 动态端口；无 `X-Workbench-Token` 的 `/api/jobs` 返回 401，带令牌可访问；关闭 Electron 后 Python 进程退出，任务数据仍只留在 `userData/homework-variance`。
- [ ] 作业注入侧车只监听 `127.0.0.1` 动态端口；无 `X-Workbench-Token` 的 `/api/models` 返回 401，带令牌可访问；关闭 Electron 后 Node 进程退出，临时文件仍只留在 `userData/homework-injector`。
- [ ] 作业注入写回前完整性：源文档题号与解析题号缺失/多余时停止写回；图片型章节样例应识别 `10-1`~`10-31` 且全部媒体资产可追溯；结果 `parseSummary` 显示识别题号、源分值、未标分题、DOCX 媒体/图片上传计数和命名策略；平台 API/浏览器填写只携带 HTTPS 图片 URL 与正式评分字段，不携带本地审计字段或图片占位符。
- [ ] 作业注入评分标准完整性：每个题目必须有标准答案和采分点，采分点合计等于题目满分；客观题采用 exact，主观/计算题保留等价方法、单位、参考方向和承接错误规则；`document-rubric` 模式直接保留文档四段评分细则并锁定源文档分值，缺字段/分值或长度超限时不写回；小文档失败时只重试失败题目并阻止不合格项写回，大文档/OCR 走有界并发、输入长度上限与单次补偿；超时/连接失败不得误判为格式异常拆批，连续两批网络失败后直接使用明确标注的本地保底模板并进入 `rubricWarnings`，不得静默伪装为模型结果。
- [ ] 作业批阅评分标准前置：来源文件只进入 `/api/analyses`，分析请求不携带 JWT/Cookie；题卷映射到“逐项评分”、论文/报告映射到“维度评分”；低于 0.60 置信度禁止写回；`sync-preview` 仅返回脱敏字段映射，不发起远端写入。
- [ ] 评分标准分析目录 `userData/homework-variance/analyses/<analysis_id>/` 不出现 Authorization、Cookie、LLM API key；来源文件扩展名、大小和路径均受限，分析失败目录可清理。
- [ ] 作业批阅结果：题卷 `questionScores` 与论文/报告 `dimensionScores` 均进入 `score-breakdown.v1`；批阅台逐轮分列、可展开查看分项得分/满分/均值/方差/覆盖轮次，评分表与批阅明细不得退化为只有总分。
- [ ] 作业批阅旧任务：缺少新字段的 `state.json` 能从对应 `runs/*_run<n>.json` 按需回读分项，归档不存在或平台未返回分项时明确显示“仅总分/未返回”，不伪造分项。
- [ ] 作业批阅宽屏布局：桌面宽度下双栏可伸展，分数矩阵自身横向滚动，历史任务列表自身纵向滚动且最多展示接口返回的 50 条，不把整个工作台无限向下撑开；执行 `node tests/homework-variance-score-breakdown.e2e.js`。

## 7. AI 网关与 AI 辅助导入解析（2026-07-28 新增）

### 7.1 契约测试（npm test 已覆盖，合入前必跑）
- [ ] `tests/llm-model-registry.test.js`：注册表 9 模型、仅 stableDefault 可设默认、`sanitizeModelId` 只接受字符串（前科：数字 42 被 String 强转放行）。
- [ ] `tests/llm-client.test.js`：本地假网关，验证固定 Base URL、Bearer 头、超时/取消/非 2xx 处理；不碰真实网关。
- [ ] `tests/llm-task-parser.test.js`：防编造（学校/课程/负责人逐字在原文）、防注入、未知字段丢弃、低置信度标记、漏行补 unresolved；关键字段（学校/课程/类型/负责人）非空缺证据整行进 unresolved；分批保留原始 sourceLine，超 400 行明确拒绝，单批失败该批进 unresolved 其余批继续。
- [ ] `tests/parse-todo-lines.test.js` + `tests/task-import-helpers.test.js`：缺 taskType 行进 unresolved（不伪装「未分类」）；模糊负责人不猜测（仅明确语法/常见姓氏规则）；尾部备注不丢；同稳定键多个现有任务进 conflicts 且默认不勾选、禁止自动选最后一个。
- [ ] `tests/ai-import-regression.test.js`：`ai:test-model`/`ai:parse-todo-lines` 拒绝未注册模型；`ai:cancel-parse` 三端接线 + AbortController 登记/清理 + senderId 校验；renderer 迟到保护先于状态重置；合并按原文行不整体覆盖；编辑字段 manual 标记 + 应用前 confirm。
- [ ] `tests/ai-import.e2e.js`：隔离 userData/任务文件 + 本地随机端口假网关（不碰真实网关）；覆盖预览分组、冲突候选选择、逐字段编辑、AI 合并（inferred 默认不勾选）、真取消（网关连接被 abort、任务文件不写）、应用流程落盘。

### 7.2 安全边界（每次交付必查，不得回退）
- [ ] API key 只存在于主进程（env > 会话 key > `userData/llm-secret.bin`）；grep 确认 key 不出现在任何 IPC 返回值、console/日志输出。
- [ ] Base URL 固定在 `llm-client.js`，renderer/preload 无任何可注入网关地址的入口。
- [ ] `ai:get-config` 返回值只含 `configured/encryptionAvailable/defaultModel/models`，不含密钥明文或密文。
- [ ] `tasks/weekly_tasks.json`、`llm-secret.bin`、真实 key 均未进入 git 暂存区。
- [ ] 剧本转卡片 IPC 拒绝任意路径：源文件只来自主进程 picker 且限 `.md`/`.txt` 与 256 KiB；保存目标固定为当前活动任务目录的 `cards.md`，生成内容限 2 MiB；IPC 返回不包含 API key 或源文件绝对路径。

### 7.3 人工动态检查
- [ ] 未配置 key 时：导入预览、规则解析、应用所选等全部功能不受影响；点 AI 按钮只得到友好失败提示。
- [ ] 偏好→AI 模型区：状态三态（加密保存/仅会话/未配置）正确；key 保存后输入框立即清空；非 stableDefault 模型在默认模型下拉中不可选。
- [ ] 导入预览未解析行：勾选行→「使用 AI 解析所选行」前有二次确认展示将发送的行；AI 失败/超时时规则解析结果原样保留。
- [ ] 低置信度（<0.75）或含推断/默认字段的 AI 候选在预览中默认不勾选；取消预览不写盘，只有「应用所选」并经 confirm 确认后才修改任务 JSON。
- [ ] AI 请求进行中关闭预览再重新打开：迟到的旧结果被代际 token 丢弃，不污染新预览。

### 7.4 导入 7 项修复的行为验收（2026-07-28 新增，不得回退）
- [ ] 缺少/未知 taskType 的行只出现在「无法解析」组（带行号与原因），不进导入项、不默认勾选；编辑指定合法类型后才可导入。
- [ ] 预览每行显示原文行号与原文；非 source 来源字段（推导/默认/AI推断/手动）有明确标识；AI 行显示置信度徽章。
- [ ] 「编辑字段」可逐字段修改，保存前过本地 Schema 校验（失败仅提示不落盘），改过的字段来源变「手动」。
- [ ] 「AI 重新解析全部」超 80 行分批发送（sourceLine 不漂移）、超 400 行明确拒绝；AI 失败/部分失败/取消时规则解析结果原样保留，合并按原文行进行、不整体覆盖。
- [ ] AI 解析进行中出现「取消解析」按钮：点击后主进程 abort 网络请求（不是仅忽略结果），预览与任务数据不变。
- [ ] 同稳定键（学校+课程+类型）存在多个现有任务时进「疑似重复/冲突」组：默认不勾选、勾选框禁用，必须先在候选（含任务 ID/状态/数量/负责人）中选定目标才可导入。
- [ ] 普通备注（如「本月重点跟进」）不会被误判为负责人；无法证明负责人时 owner 留空、剩余文本进备注并带 warning。
- [ ] renderer 传入未注册模型 ID 时 `ai:test-model`/`ai:parse-todo-lines` 直接拒绝，不向网关发请求。

---

## 附：当前未关闭问题登记

> 2026-07-24 已移除有代码/回归证据的历史条目 #1、#2、#3、#4、#5、#6、#7、#9、#11。剩余 7 项仍需单独修复或人工确认；不要把它们误写成“已解决”。

| # | 级别 | 描述 | 位置 |
|---|------|------|------|
| 8 | P2 | 上传拦截 debugger 意外 detach（devtools 抢占）后重开拦截会重复注册 `debugger.on("message")`，fileChooserOpened 双处理、浮层弹两次（原扫描 M2） | main.js `setWebviewFileChooserInterception` |
| 12 | P3 | 写回用打开预览时读到的 sourceText，预览停留期间 txt 被外部改动会被覆盖（有 .bak 兜底）；建议确认时重读比对（原扫描 L1） | renderer.js `applyTodoWriteback` |
| 13 | P3 | `swapTabs` 为死代码，拖拽重排已改用 categoryTabs splice 实现，可删除（原扫描 L2） | renderer.js `swapTabs` |
| 14 | P3 | CLI/白板视图 100ms setTimeout 初始化与「创建后立即删除标签」存在竞态：cleanup 先跑、pty 仍被拉起/resize 监听仍注册（极小窗口）（原扫描 L3） | renderer.js CLI/whiteboard 视图 |
| 15 | P3 | `fallbackSystemChooser` 中 `dialog.showOpenDialog(mainWindow ?? undefined, ...)` 首参传 undefined，建议改条件分支传参（原扫描 L4） | main.js `fallbackSystemChooser` |
| 16 | P3 | `serveFile` 中 existsSync 与 readFile 之间竞态会把已删除文件回 500 而非 404（仅状态码语义）（原扫描 L5） | main.js `serveFile` |

## 8. Adversarial review closure ? 2026-07-25

- [x] SEC-01 desktop launch uses canonical executable validation plus a persisted main-process allowlist.
- [x] SEC-03 todo path writes are dialog-owned and read/write paths are canonical existing `.txt` files.
- [x] COR-01 historical reports filter tasks by ISO period and retain orphan source rows.
- [x] SEC-04 local webviews receive per-tab scoped tokens; the full session token is not exposed in renderer preload.
- [x] SEC-05 cookie requests require an explicit HTTP(S) URL.
- [x] SEC-06 upload injection accepts only task-folder files or main-process approved picker paths.
- [x] COR-02 completed imports get `completedAt`; purge ignores records without that timestamp.
- [x] COR-03 same-lane reorder preserves running/paused/evaluating status.
- [x] COR-04 rename/delete retargets or clears stored artifact paths.
- [x] COR-05 artifact badges follow the current folder scan and stale paths show missing.
- [x] ARC-02 fixed-port startup errors are reported through IPC and a renderer toast.

Evidence: `npm test` and `npm run test:e2e`.
