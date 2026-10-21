# 个人工作台 回归测试清单

> 测试工程师维护 · 2026-06-10 建立
> 最近同步：2026-10-12（作业批阅界面原生化 Step 4：批阅命令与断言描述改原生语义——主进程代理 + 原生视图、token 仅主进程、score-breakdown e2e 改为 mock HTTP 引擎 + 保存对话框落盘断言；Agent 地基收拢 M0/M1 收尾：AI 区登记审批/技能/记忆/上下文/摘要六个单测与四组串行 e2e、write_memory 工具端到端；安全区补充审批不变量，并注明 Agent e2e 串行独占与禁用 `waitForFunction`。此前同步：2026-09-23 作业批阅每份作业固定一份 PDF 报告，结果行唯一下载按钮、最早有效轮次、历史任务惰性生成与令牌/路径边界；2026-09-21 周报中心历史管理与模板；2026-09-18 页面标签独立 pages、popup 归属、真实标题、共享会话、原子分屏和 favicon CSP）；附表只保留当前未关闭的代码风险，已修复项已从表中移除。
> 适用范围：每次交付（commit/Phase）合入后必须执行。静态部分可在不启动应用的情况下完成；动态部分需启动应用。
> 启动方式（避开 AttachConsole 崩溃）：不要用 `npm start` 包装器在沙箱终端里启动；用
> `Start-Process .\node_modules\.bin\electron.cmd -ArgumentList "." -WorkingDirectory <项目目录>`
> 或 Playwright `_electron.launch`（已验证可行，见 §0.2）。

---

## 0. 每次必跑的机器检查

### 0.1 静态检查
- [ ] `npm run check` 通过（仅语法层，查不出运行时引用错误）。
- [ ] 作业批阅集成额外执行 `python -m py_compile integrations/homework-variance/grading_report.py integrations/homework-variance/web_server.py integrations/homework-variance/polymas_grade_engine.py` 和 `python -m pytest integrations/homework-variance/tests -q`（97 项）；`node tests/homework-variance-score-breakdown.e2e.js`（原生视图 + 测试进程内 mock HTTP 引擎 + 保存对话框覆写：50 条历史、宽屏布局、分项展开与报告字节落盘）；`npm test` 包含集成边界契约测试（API-only 引擎 + 主进程代理）。
- [ ] 作业注入集成不再有独立服务文件需要单独 check：`npm run check` 链覆盖 `main.js`、`renderer.js`、`preload.js` 与集成 `core.js`/`lib/*`，`homework-injector-service.js` 由服务单测直接 require 加载；`npm test` 包含注入器边界契约测试 4 项（进程内服务层、引擎与凭证边界、固定图片上传接口、描述生成回退），并锁定已退役文件不存在。
- [ ] 作业注入零安装链路：`node tests/homework-injector-zero-install.e2e.js`——剥离 PATH 中的 Node/Python 目录、清空 `PERSONAL_WORKBENCH_NODE/PYTHON` 后启动工作台，原生注入视图/服务层必须可用：`status.available=true`、模型列表（默认 `gpt-5.6-luna`）与密钥设置状态经 IPC 正常返回、原生工作区真实渲染；引擎已进程内运行（不再有子进程启动可测），旧「请安装 Node.js」文案不得复活。
- [ ] 作业批阅零安装链路：`node tests/homework-variance-zero-install.e2e.js`——剥离 PATH 中的 Python 目录、清空 `PERSONAL_WORKBENCH_PYTHON` 后，批阅引擎必须由内置可移植 Python 运行时启动且 `/health` 返回 200（token 仅主进程，界面与 API 经 IPC 代理）；契约测试断言候选顺序 内置 → `PERSONAL_WORKBENCH_PYTHON` → 系统、`runtime/` gitignored 且随 extraResources 打包并排除下载缓存、`web_server.py` 与引擎子进程均走 `-c` runpy 引导；注入器 OCR 解释器优先走 `PERSONAL_WORKBENCH_INJECTOR_PYTHON`。
- [ ] 作业注入界面执行 `node tests/homework-injector-layout.e2e.js`（原生视图 + 夹具引擎：env `PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT` 指向临时夹具集成目录，Playwright 自带 Electron，无需另装 Chrome）：检查 1600px 双栏、799px/390px 单栏且无横向溢出，平台/模型独立分组、无 JWT 输入/请求参数、默认 Luna 与刷新保留手选值、内容模式切换、文件移除、31 题完整折叠文本、结果/日志内滚动、Blob 下载和再次执行失败清除旧结果；30 场景（1 bootstrap + 29 scenario，连续两轮全绿），不访问真实平台或保存真实凭证。
- [ ] 作业注入解析回归：`tests/homework-injector-parser.test.js` 与 `tests/homework-injector-document-rubric.test.js` 覆盖 DOCX/Markdown 题号混排不漏题、规范评分细则字段别名/得分点合计/声明总分校验、OCR 科学计数法伪题号过滤与图注题号恢复、图片片段逐题归属、源文档整题分值优先、富文本图片 URL/顺序、评分项命名和端到端 `parseSummary`；默认策略不得把分值归一化到 100，`--total` 才允许重分配。
- [ ] 作业注入评分标准回归：`tests/homework-injector-rubric.test.js` 覆盖选择/填空 exact、简答独立采分点、计算题过程分、采分点合计校验、旧版文本兼容和坏项逐题重试。
- [ ] 作业注入连接设置/Markdown 回归：`tests/homework-injector-llm-settings.test.js` 覆盖公司默认 HTTPS 端点、DPAPI 加密落盘且状态不回传密钥、连通性请求的极小 token 上限、错误脱敏，以及 Markdown 四段结构可被 `document-rubric` 解析器往返识别；视图内「测试连通性并保存」成功后清空输入，失败不覆盖旧密钥。
- [ ] 作业注入模型默认值：主进程服务层 `homework-injector:models`（IPC）返回的 `defaultModel` 为 `gpt-5.6-luna`；评分标准默认温度为 `0.2`，模型返回的 `rubric`/审计字段不能进入平台正式评分配置；完整模式额外生成可在视图内下载的题目/参考答案/得分点/扣分点/批阅说明 Markdown。
- [ ] 作业注入名称/描述/文件选择回归：批阅名称留空时使用系统对话框所选文件的原始文件名（无临时路径时间戳前缀），批阅描述始终有本地默认说明（完整模式可再由平台 AI 生成）；文件列表显示原始文件名，逐个「移除」和「清空已选文件」只清除本次待注入选择，不删除源文件；执行时这些按钮进入禁用状态。
- [x] （2026-10-12 已退役）独立分享包与启动器随界面原生步骤移除；对应引用由契约测试锁定不存在。
- [ ] **DOM 对账**：`renderer.js` 的 `elements` 映射与所有 `querySelector("#...")` 引用的 id，逐一在 `index.html` 中存在（历史前科：`rightSidebarBody` 未定义导致右分屏 TypeError，2128665 修复）。
- [ ] **IPC 三端对账**：`main.js` 的 `ipcMain.handle/on` 通道名 ↔ `preload.js` 的 `ipcRenderer.invoke/send/on` ↔ `renderer.js` 的 `window.workbench.*` 调用，三端一致；`preload-popup.js` 用到的 `workbench:get-active-tab-info`、`workbench:get-cookies`、`workbench:get-session-token` 不得删除。
- [ ] 新增 DOM 事件监听的目标元素在对应视图模板中真实存在（含动态 innerHTML 模板里的 class 选择器）。
- [ ] `cards:generate-from-script`、`cards:cancel-generation`、`cards:save-generated` 三端契约一致；生成请求取消后 renderer 不落盘，保存只允许当前活动任务的固定 `cards.md`。
- [ ] `diagnostics:record/query/create-incident/get-incident/analyze/cancel-analysis/finalize-report/export-incident/delete-incident/clear-events` 三端契约一致；实时推送只使用 `diagnostics:event` / `diagnostics:alert`。
- [ ] 周报模板输出只经 `weekly-report-template.js`（`index.html` 在 `renderer.js` 之前加载它），renderer 不得再自行拼装表头/章节文本；主进程 `weeklyReportDefaults` 与 renderer 使用同一 `normalizeTemplate`。
- [ ] `#report-template-dialog` 的 `data-template-field` / `data-template-table` / `data-template-column-*` 与 renderer 选择器一一对应；删除/应用模板确认统一复用 `#report-confirm-dialog`，不得再用 `window.confirm`。
- [ ] `tests/diagnostics-contract.test.js` 保持 renderer 无任意路径/图片注入入口，模型请求不携带 tools/functions，诊断截图/布局快照不读取文本或输入值。
- [ ] **孤儿测试接入（2026-10-21）**：`tests/safe-paths.test.js` 已接入 `npm test`；`tab-session-isolation`/`tab-session-migration`/`weekly-report-management`/`extension-guided-paste` 四个 E2E 已接入 `npm run test:e2e`。此前它们从未被任何 npm 脚本引用，回归无人察觉。新增测试文件必须同时接进脚本，否则等于没有。
- [ ] **两个夹具缺陷已修，不要误判成产品缺陷（2026-10-21）**：
  - `weekly-report-management.e2e.js`：夹具把 `USERPROFILE`/`HOME` 指向临时目录却只建了目录本身，Windows 下 `app.getPath("documents")` 展开 `%USERPROFILE%\Documents` 校验存在性，缺这一层会在导出前抛 `Failed to get 'documents' path`，保存对话框根本走不到，表现为「HTML 导出未落盘」。修复是夹具补建 `Documents` 子目录（反向验证：摘掉即复现原失败）。**产品侧无缺陷**，真实用户必有该路径；但产品确实没有 documents 取不到时的兜底，若将来要加属于增强而非回归。
  - `extension-guided-paste.e2e.js`：夹具内联脚本的正则多转义一层，发到浏览器的是 `<\/blue>`，`\` 是转义后的反斜杠，其后的 `/` 提前结束正则字面量，余下 `blue>/i` 被当成标志位 → 解析期 `SyntaxError: Invalid regular expression flags`，**整个 `<script>` 从未执行**，粘贴监听器没挂上（`window.__pasteLog` 为 `undefined`），于是走默认粘贴、插入的是扩展原始 `<blue>` 而非夹具的 `<span class="blue-block">`，表现为 `location-mismatch`。修复是把四反斜杠改回两反斜杠。**产品侧无缺陷**。
    排查教训：该夹具页面在 `HOST_MAIN` 另起的 `BrowserWindow` 里，挂在 Playwright `page` 上的 `pageerror` 监听**收不到**它的报错，当时的「零报错」是假阴性；正确做法是离线取出 served HTML 的 `<script>` 体做 `node --check`。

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
- [x] 关闭分屏（× 按钮）后 viewport 回到主栈，webview 不重载：`tests/page-tabs.e2e.js` 分屏组断言移入/移出分屏与内切页后 guest `webContentsId`、`window` 标记和未保存表单保持不变（登录态随同入口 partition 保留，无重载即不丢滚动）。
- [ ] 标签数不足时（右分屏<2、双分屏<3）有 toast 拦截。
- [ ] 分屏中的标签被删除时，分屏自动关闭且无残留引用。
- [ ] 隔离网页回归（`tests/page-tabs.e2e.js`）：`window.open` / `target=_blank` 只在所属入口 `pages` 内新建并切换，外层入口数量不变，`background-tab` 不激活；去重只匹配同入口各页当前 `lastSessionUrl || url`，不匹配已离开的初始 URL、不跨入口去重；同入口共享 partition、Cookie 和同源 localStorage，popup 不调用 Cookie 复制，不同入口仍隔离。弹层外点/Esc/点网页关闭，开关默认勾选；未开启页面标签的入口 popup 原地覆盖且原生历史可返回；工具栏返回从 popup 页切回来源页并保留现场；关单个页后面板保持打开、收起面板后不足 2 页才隐藏图标栏。
- [ ] 真实平台里点击 `target=_blank` / `window.open` 后打开本入口内部页，原页不跳转、不重载；外层自定义名称保持，内部真实标题无效、空或 URL-like 时保留旧的有效标题，无有效标题显示「新页面」而不是链接；页内跳转不新增内部页或入口，不出现失控子窗口。
- [ ] 页面标签栏只列出本入口内部页，当前页高亮；viewport 内多个常驻 `webview[data-page-id]` 仅选中页显示，点条目切页不重载且保留输入/滚动状态；条目 × 只关闭内部页，最后一页关闭后重建 `home`，不删除入口；本入口内部页不足 2 个时隐藏（弹层打开期间保持显示，收起后才收缩）。内部页以所属入口 `tabId` 注册主进程，活动 webContents 随当前内部页更新。
- [ ] 关闭入口 A 的页面标签显示不影响入口 B；栏内隐藏按钮或设置开关只隐藏 A 的内部页栏，不丢失 `pages` / `activePageId`、不销毁已加载页面；回到标签设置重新勾选「在网页左侧显示页面标签」即恢复。
- [ ] `personal_workbench_tabs` 保存 `pages`（每页 `id` 为 `home` 或稳定 pageID，含 `url`、`name`、`nameSource: 'page'`、`lastSessionUrl`，popup 页另带 `openedFrom`）和 `activePageId`，不再保存 `pageTabs` / `lastVisitedUrl` / `lastVisitedTitle` / `returnBookmarkUrl` / `returnBookmarkHistory`；重启恢复活动内部页，非 `home` 从自身 `lastSessionUrl || url` 恢复，未选页懒加载，普通地址栏后退仍可用；旧版误建外层条目缺归属时保留，不按 URL 猜测迁移删除。
- [x] webview 初始 URL 在挂载后加载；`ERR_EMPTY_RESPONSE` 等瞬时主文档错误自动退避重试，首次失败后页面可恢复（`tests/webview-load-recovery.e2e.js`）。
- [x] 教师平台持久化标签和相对 `window.open` 目标不会保留重复的 `/tch-hike/agent-course-full/` 前缀，避免公司页面进入无限 loading（`tests/webview-navigation.test.js`、`tests/webview-route-normalization.e2e.js`）。
- [x] 当前网页查找/替换：`Ctrl+H` 或顶栏按钮打开面板；查找可见文本，替换当前/全部只写回 textarea、文本输入框和 contenteditable，显示总匹配与可替换数量；`tests/webview-find-replace.test.js`、`tests/webview-find-replace.e2e.js`。
- [x] 结构化角色替换：在「查找」框填角色名或 `data-id` 可跨不同显示文字找到同一声明角色的全部引用；在「替换为」框粘贴完整角色标签后，全部替换把每处引用整体改成目标角色（优先走编辑器事务，不依赖粘贴），页面里不留标签字面量，未涉及的角色不受影响，纯文本替换行为不变，只读文本不被改写；文档里不存在的目标角色一律拒绝且不编造 id；`tests/role-transaction-path.e2e.js`（7 项）、`tests/role-selector-fidelity.e2e.js`（16 项，复刻真实 NodeView 形状且包装元素**不含** `data-id`）、`tests/role-replace-probe.e2e.js`（14 项）、`tests/role-replace-refusal.e2e.js`（7 项，自建 Electron 宿主，可与已打开的工作台并存）。
- [x] 普通文字→真实蓝色角色：点击「读取已复制角色」只接受富文本剪贴板中的单个完整角色节点，显示名称/ID；单处先选中普通 `contenteditable` 文字，粘贴前复核同一 editor 的未折叠选区和指纹，再走一次 webview 原生 `paste()`，以 `pending` 等待并验证真实节点身份、目标位置、原文减少和无标签字面量；textarea/input 命中会提示正文限制；重复节点、错位、目标失效和超时停止且不进入下一处，确定失败才尝试并报告 undo；批量每处重新查找并验证，屏蔽 inspect 重入，异步确认后恢复工作台查找框焦点；用户复制新内容时停止且不覆盖新剪贴板；`tests/webview-find-replace.test.js`、`tests/role-normal-text-paste.e2e.js`（21 项）覆盖延迟转换、单处、批量、trusted paste、重复节点、选区漂移、忽略/超时、焦点、textarea 拒绝和剪贴板变化保护。
- [ ] 真实平台角色写回：已登录平台中复制角色、读取后单处替换，确认角色可点击且复制仍带正确 `data-id`，保存/刷新/重新打开后身份不变；单处通过后再执行全部替换，任一失败停止并记录已完成数。
- [x] 查找高亮：只给**当前选中**的那一处上橙色（`#FF7A00`），不把全部匹配染色；不向网页 DOM 插入任何元素；关闭面板即清除。
- [ ] 页面标签栏与右侧扩展面板同时使用时，两侧均可点击，webview 宽度正确收缩且无覆盖。

## 1.1 工作台状态恢复与默认主题
- [ ] 未保存过主题的新用户启动后使用「晨光事务所」；已有 `workbench-prefs.json` / 主题偏好不被覆盖。
- [ ] 关闭并重新打开工作台后恢复上次活动标签、右/底分屏、侧边栏折叠、终端开关、任务舱折叠和面板尺寸。
- [ ] 主页恢复（`tests/session-restore-replay.e2e.js`）：`home` 始终从所属入口配置 `url` 加载，即使保存了入口级 `lastSessionUrl` 深页也不回放；活动内部页由 `activePageId` 恢复，非 `home` 使用自身 `lastSessionUrl || url`，未选页懒加载；异步周报加载不得隐藏地址栏，活动入口、内部页 viewport、地址栏及后退/前进状态应一致，不能以旧的主页→深页重放制造原生后退历史。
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
- [ ] **上传拦截 debugger 被外部 detach 后必须自愈（2026-10-20，`tests/upload-interception-detach.e2e.js` 锁定）**：devtools 抢占或页面崩溃会从外部 detach debugger，而 `refreshUploadInterception` 只在启用态变化时才重新下发命令（`enabled === uploadInterceptionEnabled` 直接 return），所以同一个活动任务期间没有任何恢复时机——一旦被抢占，上传拦截永久失效，点上传不再弹工作台浮层且无任何提示。`setWebviewFileChooserInterception` 必须为每个 webContents 注册一次 `debugger.on("detach")`，在回调里清掉 `debuggerMessageHandlers`/`appAttachedDebuggers` 并在仍需拦截时延迟重建；关闭拦截时必须一并 `removeListener("detach")`，否则无活动任务后仍会自愈重接。注意清单原第 8 项「detach 后重开拦截会重复注册 message、浮层弹两次」的描述已被真机探针证伪：detach **不会**移除 message listener（detach 后 listenerCount 仍为 1），既有 WeakMap 守卫正好复用它，不存在重复注册；不要照着那个错误描述去「修」重复注册。
- [ ] 评估页流水线自动注入行为不变（uploadQueue 优先，不弹浮层）。
- [ ] 图片裁切：默认底部 100px，覆盖原图；偏好（方向/像素）修改后生效；webp 输出为同主名 png。

## 5.1 剧本转卡片（工作台原生首版）
- [ ] 任务舱点击「从剧本生成」只打开 `.md`/`.txt`/`.doc`/`.docx`/`.pdf` 原生选择器；取消选择不写入任务文件夹。
- [ ] 超过 256 KiB、空文件、无效 UTF-8 或非文件输入被友好拒绝；源文件内容不通过 renderer 直接读取。
- [ ] 已配置模型时生成候选卡片；输出先经过 `cards.md` 解析，空卡片/缺名称/缺提示词不写盘。
- [ ] 已存在 `cards.md` 时必须二次确认覆盖；取消覆盖保留原文件；成功后卡片舱和产物徽章刷新。
- [ ] 未配置模型、网关失败、用户取消或点击取消生成时，任务目录中的 `cards.md` 保持不变。
- [ ] 成功生成的剧本写入有界的生成历史文件（`userData/training-script-history.json`），条目数量/内容有上限；复杂 DOC/PDF 需人工抽样核对文本。

## 5.2 能力训练助手已删除（2026-09-17，不得回退）

- [x] 导航、视图 DOM、偏好分组、地址栏 trainTaskId 按钮、5 个 helper 脚本引用已从 `index.html` 删除；`.training-*` 样式与专属媒体查询已从 `style.css` 删除。
- [x] `renderer.js` 不再有训练常量、状态、元素映射、函数块（3207-4952）、`setupTrainingAssistantEvents`、视图分发分支与入口辅助；`TRAINING_ASSISTANT_ID` 已从内置视图判定移除。
- [x] `preload.js` 的 21 个 `training:*` 方法已删除，`readTaskTextFile`、`testInjectField` 等保留方法未受影响。
- [x] `main.js` 的 `TRAINING_WRITE_ENDPOINTS`、`requestTrainingApi`、`training:*` IPC（约 20 个 handler）、`training-prompt-history.json` 读写与训练偏好字段已删除；`userData/training-prompt-history.json` 文件本身保留在磁盘。
- [x] 8 个专属模块（`training-step-helpers` / `training-agent-helpers` / `training-llm-helpers` / `training-pro-helpers` / `training-card-helpers` / `training-injection-helpers` / `training-prompt-export-helpers` / `training-session-docx`）与 13 个专属测试、真机验收记录与插件迁移矩阵两篇专属文档已删除。
- [x] `training-platform.js` 只保留 `TRAINING_PLATFORM_HOST` 与 `parseTrainingUrl`；`tests/training-platform.test.js` 覆盖 URL 解析与「请求校验面已删除」守卫（4/4）。
- [x] `tests/smoke.e2e.js` 断言导航、视图 DOM、preload API 均已移除，并覆盖旧 localStorage `__training_assistant__` 自动回落到内置视图。
- [x] `tests/diagnostics-source.test.js` 不再断言训练模块；`tests/cards-bay.e2e.js` 与 `tests/popup-compat-regression.test.js`、`tests/training-pro-autopilot-bridge.test.js` 全绿。
- [ ] 人工验收：启动工作台确认导航无「能力训练助手」；卡片舱生成/读取正常；外部扩展的 Pro 自动驾驶桥在真实 Pro 页面仍可用（连接、发送、轮询、关闭）。
- [ ] 人工验收：确认 `userData/training-prompt-history.json`、`userData/training-script-history.json` 未被删除或改写。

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

## 5.4 Token 统计原生核心（2026-09-17 新增，不得回退）

- [x] `tests/tokenbox-scanner.test.js`：2026-09-17 定向通过（1 项符号链接用例因本机 EPERM 跳过）。覆盖 Codex 累计差值/单计数器回退/`last_token_usage` 回退、`input = raw − cache_read`；Claude 5m/1h 拆分、显式总数与拆分取 max、残余补 5m、全零跳过、`message.id` keyed hash 去重；完整行与 `pending_bytes`；`event_id` 与 canonical JSON 哈希稳定性；`source_file_hash` 路径归一化；发现日志不跟随符号链接。
- [x] `tests/tokenbox-pricing.test.js`：2026-09-17 定向通过。覆盖别名精确/前缀/未知模型；长上下文严格 `>` 阈值与缺倍率「待确认」；BigInt 定点金额去尾零、无科学计数法、范围与精度拒绝；`sha256sum` 复核 `assets/tokenbox/pricing-catalog.json`（`cab6aa14…`）与 `pricing-aliases.json`（`508838fb…`）和 TokenBox 根 `pricing/` 逐字节一致。
- [x] `tests/tokenbox-store.test.js`：2026-09-17 定向通过。覆盖四文件读写、坏行跳过、`.transaction.json` 事务恢复、各阶段 rename 失败可回滚、journal 损坏不覆盖证据、备份唯一目录且不修改源文件、`EPERM` 不当作缺失。
- [x] `tests/tokenbox-core.test.js`：2026-09-17 定向通过 27/27。覆盖手算 totals/models/daily；重复 refresh 不重复计事件；审计 PASS 与账本篡改后 ATTENTION；逐桶与请求数差异；中转站导入幂等、未标来源汇总优先并告警；多币种不混加；导出公式注入防护；备份/重建保留 relay 与未选来源；并发操作串行且失败不毒化队列。
- [x] `tests/tokenbox-hermes.test.js`：2026-09-17 定向通过。Hermes 用量库只读打开 `state.db` 的 `session_model_usage` 用量表（不读取 `messages`）；`api_call_count` 记为请求数、`first_seen`/`last_seen` 取秒级时间；仅在 `sessions` 同时具备 `id` 与 `started_at` 时才 JOIN 回填会话时间；`PERSONAL_WORKBENCH_HERMES_DB` 可指向夹具库；库不存在静默返回空，库损坏/被占用时降级为 `Hermes usage database unavailable` 警告且不破坏其他来源。
- [x] `tests/tokenbox-integration-contract.test.js`：2026-09-17 通过。断言主进程不再包含 TokenBox 子进程逻辑（`child_process`/`tokenbox-bridge`/`sidecars` 全仓库零命中）；11 个 `tokenbox:*` 通道参数白名单（丢弃未知字段、拒绝非法 provider/日期/model/format、50 MiB relay 上限）；preload 方法名与 index.html 的 `tokenbox-*` id 不变；`package.json` 无 bridge 构建脚本与 sidecars 打包项；对账金额币种不被强制标注为 USD；来源下拉包含 `codex`/`claude`/`grok`/`hermes`；页面上不存在常驻的 `tokenbox-audit-summary` 与事件证据面板，改为「维护操作」菜单与证据弹窗；renderer 保留环形图/徽标/菜单/弹窗 helper。
- [x] **无子进程依赖**：2026-09-17 `tokenbox-native.e2e.js` 首项断言 `getTokenboxStatus()` 返回 `{ available: true, mode: "native" }`，且 `sidecars/` 与 bridge 脚本已删除、主进程启动期不再派生任何子进程。
- [x] **数据边界**：2026-09-17 临时目录探针实测（合成日志 + 中转站导入）：数据目录只有 `cursors.json`、`ledger.ndjson`、`relay.ndjson`、`state.json`（备份按需另建）；游标键全部为 64 位 sha256、无盘符/绝对路径；账本字段仅事件与 Token 白名单，输入中含 prompt/`Cookie`/`Authorization` 时账本、状态、中转站文件均不含这些文本，原始 CSV 正文不落盘。
- [x] `tests/tokenbox-native.e2e.js`：2026-09-17 合成夹具 13/13（原生状态、筛选、provider、事件证据、审计 PASS、JSON/CSV 导出、导入对账、非法导入报错、备份、重建保留 relay、任务中心与 renderer 无异常），夹具含 Codex / Claude Code / Grok 三类日志与临时 `state.db` 用量库：核对 7 天与全时段合计、Grok `turn_completed` 与 Hermes `api_call_count` 计入、四个来源筛选值与合计（Codex 150 / Claude Code 170 / Grok 150 / Hermes 350）；`TOKENBOX_LIVE_PROBE=1` 真实日志只读运行见下条。
- [x] **界面结构（2026-09-17 改版，不得回退）**：按模型 Token 占比环形图（Top 8 + 其他 N 个模型，图例显示金额与占比，悬浮显示请求数与官方估算金额）随来源/日期筛选联动；模型表来源徽标按 Codex 青 / Claude Code 橙 / Grok 靛 / Hermes 琥珀固定配色；备份账本、重建账本、运行审计、导出审计（JSON/MD）全部收进右上角「维护操作」下拉菜单，执行期间菜单保持展开并在菜单内显示状态行，点击外部或 Esc 关闭；事件级证据改为点击模型行弹出的模态对话框（遮罩点击/关闭按钮/Esc 关闭），页面上不再常驻源日志审计摘要与事件证据面板。
- [ ] 人工验收：真实 Codex / Claude / Grok 日志与真实 Hermes 用量库首次扫描出数、来源筛选与环形图占比、重启后账本复用、审计实际状态如实显示（不强行宣称 PASS）；真实 Hermes `state.db` 只由用户在本机查看，自动化夹具不读取。

## 5.5 周报中心历史管理与模板（2026-09-21 新增）

- [x] `tests/weekly-report-template.test.js`：共享模板模块（`window.WeeklyReportTemplate` / `module.exports`）默认新模板文本（框架说明、三段标题与树洞说明、本周 7 列末列「本周建设情况描述」、历史遗留 6 列无任务状态且末列「卡点说明」）与旧模板文本逐字一致；缺 `template` 的已保存周报按旧模板往返且忽略同名其它字段；默认/规范化快照与 `tableData` 每次返回新副本；自定义标题/说明/列改名/重排/增删经 JSON 往返后保持，移除列不清除 `row.cells`；空说明不产生段落块；空表占位符列数与所选列一致；非法模板整体回退；原型属性、继承属性、重复与非法列 id、超长文本被拒绝或截断；HTML 转义用户文本与列名且保留 `data-workbench-weekly-report-table="true"`；Markdown 转义原始 HTML、链接、管道、反斜杠与换行；TSV 单元格内换行折叠为空格。
- [x] `tests/weekly-report-helpers.test.js`：历史遗留筛选只取所选周之前、非归档、状态非已完成、进度 <100% 的任务（含更早的历史周，排除当前周/未来周/已完成/100%/归档）；刷新保留手写卡点、手动行、孤儿行与自定义列单元格；行规范化保留用户清空的备注（`??` 语义，不再被源任务备注覆盖）；缺模板的已保存周报保持旧模板且保存其它周报时不补写 `template`/`backlogRows`/`cells`，新草稿取默认模板快照且互不共享；保存失败不修改内存中的已保存列表并保持未保存状态；切周后编辑不影响已保存记录；`saveWorkbenchPrefs` 写盘失败向上抛出，不再静默返回成功。
- [x] `tests/weekly-report-docx.test.js`：新模板导出两张不同列数的表格与动态列宽；自定义列顺序/名称、章节说明；旧模板报告不新增历史遗留表且文档 XML 与改造前逐字节一致；导出文本 XML 安全、不泄漏私有链接。
- [x] `tests/weekly-report.e2e.js`（14/14，2026-09-21 复跑）：隔离 userData 下从任务生成、增删行、保存、复制周报与复制表格、默认姓名、切周与历史切换、再次生成保留手动备注、重启持久化与无 `pageerror`。
- [ ] `tests/weekly-report-management.e2e.js`：历史卡片显式编辑/取消删除/确认删除当前、非当前与最后一份周报后重启不复活；默认模板设置取消不生效、保存后只影响新草稿、旧周报在「应用新版模板」确认前不变、应用后保留已填内容与自定义列；跨周未完成任务进入历史遗留表且不受专注视图数量限制；导出 HTML/Markdown/DOCX 内容与模板一致。
- [ ] 人工验收：真实周报（含改造前的历史周报）打开后文字与旧版一致，按需应用新版模板；删除确认文案与实际行为一致，任务中心数据未被改动。

## 6. 安全四项（每次交付必测，不得回退）
- [ ] **composedPath 外点关闭**：任务卡「⋯」菜单内点删除，菜单行为正常、面板不误关（task_system_requirements §1）。
- [ ] **Token 注入白名单**：打开普通外网页面（如 baidu.com），在其 webview 控制台验证 `window.__workbenchSessionToken === undefined`；local-web 标签与 `http://127.0.0.1:*` 页面能拿到 token（§2.1）。
- [ ] **静态服务路径穿越**：`http://127.0.0.1:38924/local-apps/{tabId}/..%2F..%2F` 及同名前缀目录（如 base 为 `C:\X`，请求解析到 `C:\X-secret`）一律 403（§2.2）。
- [ ] **temp/tasks IPC 防穿越**：`tasks:open-folder / list-folder / list-files / file-action / crop-image / cleanup-folder / task:active-update` 传入 temp/tasks 之外的绝对路径（如 `C:\Windows`）、`..` 相对路径，全部拒绝；`temp/tasks` 根目录本身不可被 delete/cleanup。
- [ ] 本地 HTTP API 鉴权：`/cookies /events /broadcast /state /tabs /active-tab /active-task` 无 token 返回 401。
- [ ] 作业批阅：token 仅主进程；引擎本地服务只监听 `127.0.0.1` 动态端口，renderer 零 fetch/不接触端口与令牌（数据与下载经 `homework-variance:*` IPC 代理）；无 `X-Workbench-Token` 的 `/api/jobs` 返回 401；退出工作台时主进程停止引擎进程，任务数据仍只留在 `userData/homework-variance`。
- [ ] 作业注入引擎在主进程内运行：renderer 只能经 IPC 白名单通道（pick-files/models/llm-settings:get|save/llm:test/inject:start + `homework-injector:event` 日志流）提交结构化参数与系统文件对话框选择的本地文件路径，不能指定命令、端口或数据目录；临时 Cookie/JWT 只写 `userData/homework-injector/tmp` 并在注入结束后删除；不再有回环端口与访问令牌。
- [ ] 作业注入写回前完整性：源文档题号与解析题号缺失/多余时停止写回；图片型章节样例应识别 `10-1`~`10-31` 且全部媒体资产可追溯；结果 `parseSummary` 显示识别题号、源分值、未标分题、DOCX 媒体/图片上传计数和命名策略；平台 API/浏览器填写只携带 HTTPS 图片 URL 与正式评分字段，不携带本地审计字段或图片占位符。
- [ ] 作业注入评分标准完整性：每个题目必须有标准答案和采分点，采分点合计等于题目满分；客观题采用 exact，主观/计算题保留等价方法、单位、参考方向和承接错误规则；`document-rubric` 模式直接保留文档四段评分细则并锁定源文档分值，缺字段/分值或长度超限时不写回；小文档失败时只重试失败题目并阻止不合格项写回，大文档/OCR 走有界并发、输入长度上限与单次补偿；超时/连接失败不得误判为格式异常拆批，连续两批网络失败后直接使用明确标注的本地保底模板并进入 `rubricWarnings`，不得静默伪装为模型结果。
- [ ] 作业批阅评分标准前置（第 4 部分默认隐藏，重新启用后适用）：来源文件经主进程代理只进入 `/api/analyses`，分析请求不携带 JWT/Cookie；题卷映射到“逐项评分”、论文/报告映射到“维度评分”；低于 0.60 置信度禁止写回；`sync-preview` 仅返回脱敏字段映射，不发起远端写入。
- [ ] 作业批阅默认形态（2026-09-17；2026-10-12 界面原生后为原生双栏视图，不再有 iframe 承载）：工作台导航项/视图标题为「作业批阅」；批阅台第 1 部分顺序为作业页 URL → Cookie → Authorization JWT；第 4 部分「评分标准分析」默认不可见且 `use_rubric` 默认未勾选，新建任务不因未确认评分标准被拦截；执行 `node tests/homework-variance-score-breakdown.e2e.js`。
- [ ] 评分标准分析目录 `userData/homework-variance/analyses/<analysis_id>/` 不出现 Authorization、Cookie、LLM API key；来源文件扩展名、大小和路径均受限，分析失败目录可清理。
- [ ] 作业批阅结果：题卷 `questionScores` 与论文/报告 `dimensionScores` 均进入 `score-breakdown.v1`；批阅台逐轮分列、可展开查看分项得分/满分/均值/方差/覆盖轮次，评分表与批阅明细不得退化为只有总分。
- [ ] 作业批阅旧任务：缺少新字段的 `state.json` 能从对应 `runs/*_run<n>.json` 按需回读分项，归档不存在或平台未返回分项时明确显示“仅总分/未返回”，不伪造分项。
- [ ] 作业批阅宽屏布局：桌面宽度下双栏可伸展，分数矩阵自身横向滚动，历史任务列表自身纵向滚动且最多展示接口返回的 50 条，不把整个工作台无限向下撑开（原生视图 `.hv-layout`：宽屏双栏 / 1024px 单栏）；执行 `node tests/homework-variance-score-breakdown.e2e.js`（测试进程内 mock HTTP 引擎 + 保存对话框覆写，断言 50 条历史可滚、分项展开与报告字节落盘）。
- [x] 作业批阅报告：结果表每份作业恰好一个下载按钮（不随轮次数增长）；报告固定一份并取最早有效成功轮次，题卷/论文字段来自平台原始归档；历史任务首次下载惰性生成；令牌缺失返回 401、PDF 下载安全限制在任务 `reports/` 目录；下载经主进程保存对话框落盘（缺省文件名取自 content-disposition，e2e 断言实际字节）；总分-only 无可识别报告时显示不可用；执行 `python -m pytest integrations/homework-variance/tests -q` 和 `node tests/homework-variance-score-breakdown.e2e.js`。
- [x] **会话权限策略（2026-09-18 新增，不得回退）**：`node tests/webview-permission-guard.e2e.js` 8/8——远程网页 geolocation/notifications/camera/microphone 权限查询与请求、通知请求、剪贴板读取全部被拒（加固前实测为 `granted`）；宿主 `file://` 页面剪贴板仍可读写；拒绝事件（`permission-denied`）进入诊断日志。静态回归 `tests/security-v34-regression.test.js` 安全⑤ 断言：`web-contents-created` 为首个装配点安装 request+check 双 handler、拒绝集合覆盖设备/位置/消息/注入面、`clipboard-read` 仅对 `file:`/`chrome-extension:` 放行、全屏/指针锁/媒体键等浏览器式能力不误伤。
- [ ] 人工验收（会话权限策略）：扩展面板「读取已复制角色」等 `chrome-extension:` 剪贴板流程仍可用（popup 的 `navigator.clipboard.read()` 能读到内容）；真实平台页不再弹出摄像头/麦克风/定位授权请求。

## 7. AI 网关与 AI 辅助导入解析（2026-07-28 新增）

### 7.1 契约测试（npm test 已覆盖，合入前必跑）
- [ ] `tests/llm-model-registry.test.js`：注册表 9 模型、默认模型可设任意可净化 ID（known 集动态扩充；非法回落默认）、`sanitizeModelId` 只接受字符串（前科：数字 42 被 String 强转放行）。
- [ ] `tests/llm-client.test.js`：本地假网关（注入 baseUrl），验证 Bearer 头、非标准流式 SSE 容错、超时/取消/非 2xx 处理；不碰真实网关。
- [ ] `tests/model-catalog.test.js`：`/models` 字符串数组清洗/归并/分类/排序/回退目录；`node --test tests/model-catalog.test.js` 单跑（纯逻辑，无网络）。
- [ ] `tests/agent-store.test.js`：会话 CRUD、id 白名单防穿越、损坏容错、单调时间戳；`node --test tests/agent-store.test.js` 单跑（临时目录隔离）。
- [ ] `tests/agent-runtime.test.js`：成功/失败/取消链路、并发拒绝、标题与落库；`node --test tests/agent-runtime.test.js` 单跑（假客户端，无网络）。
- [ ] `tests/agent-context-helpers.test.js`：对话上下文 token 估算纯逻辑（近似值）；`node --test` 单跑。
- [ ] `tests/model-picker-helpers.test.js`：模型选择器裁剪纯逻辑（每族最新 10、显示全部、搜索、非对话开关）；`node --test` 单跑。
- [ ] `tests/agent-chat.e2e.js`（串行单独跑，勿与 `npm test` 并发）：设置保存回环 URL → 获取模型分族/归并/过滤 → 流式回复渲染 → 重启会话持久化 → 行内重命名（11/11）。
- [ ] `tests/approval-flow.test.js`：审批纯逻辑——`decideApproval`（`always` 范围始终必问；`same_dir_this_session` 仅已记住目录放行，空/缺失 approvedDirs 仍必问；未知 scope 保守必问）、`deriveDirFromArgs`（目录由主进程从参数推导、相对路径先 resolve）、`buildEditedArgs`（仅 `write_file`→`content`、`edit_file`→`new_content`，其它工具与非字符串/超限拒绝）、`formatApprovalSummary`（专用前缀与截断上限）。
- [ ] `tests/agent-skill-loader.test.js`：多根扫描（独有技能命中第二根）、身份=目录名（metadata.name 错位时双名可载、content/data 配对仍正确）、CRLF frontmatter、junction 目录、data 仅收 md/txt、空名防御。
- [ ] `tests/agent-memory-manager.test.js`：记忆写读删统计——user/project/task 分类、kebab-case 名称规范化、更新保留 createdAt、按标签/日期过滤、frontmatter 解析、`loadRelevantMemories` 按更新时间取最近。
- [ ] `tests/agent-context-manager.test.js`：上下文窗口预设与预算计算（128k/256k/512k/1M）、告警/压缩阈值状态、各窗口大小对比与静态方法。
- [ ] `tests/agent-context-compressor.test.js`：压缩执行——`compress/summarize/_fallbackSummary`、force 旁路阈值（手动语义）、极短历史不压、model/signal 透传与缺省回落、tool 配对边界（边界落在 assistant 与 tool 回复之间时整对保留）、总结失败降级、大历史保留封顶 90 且落在 `SESSION_HISTORY_LIMIT=100` 发送窗口内。
- [ ] `tests/agent-project-summarizer.test.js`：项目名/README（2000 字符上限）/语言检测/结构分析（跳过隐藏目录）/缓存与清缓存；不存在的目录显式返回 `error` 字段（子步骤吞错不得掩盖该状态）。
- [ ] `tests/agent-project-summarizer.e2e.js`（纯 Node `node --test` 集成文件，随 `npm test` 运行，非 Playwright）：完整摘要信息、Markdown 格式化与长度界（>300 且 <10000；fixture 自然输出约 370）、跨项目独立缓存、错误恢复不抛出。
- [ ] `tests/agent-subagent-contract.test.js`：子代理契约（19 项）——`researcher` 只读工具集与 `builder` 可写工具集、两者都不含 `git_commit`、深度/并发/步数/超时/结果字节/token 上限；`delegate_task` 与子代理工具调用必须进审计日志（子代理记录标注 `source: "subagent"`）；D5 真实场景驱动等待的终态事件名必须与 runtime 实际发出的一致（runtime 只发 `run-finished`/`run-error`/`run-cancelled`，不存在 `run-failed`），且失败路径必须落盘事件快照（这两条按花括号配对取代码块、并先剥注释再匹配——前科：固定字符窗口与含注释的 `includes` 会让断言目标漂出窗口或被注释里的事件名蒙过，用例为错误的原因转绿）；manager 给 `createRuntime` 的上下文字段名必须覆盖 `execute` 侧实际读取的子 run 标识（前科：manager 只给 `runId`、`execute` 读 `childRunId`，导致 21/21 条子代理留痕的 run 标识为空，而当时的源文本断言照样全绿）；`delegate_task` 等待子代理期间抛错也必须先写审计再抛出。
- [ ] `tests/agent-ops.test.js`：审计与检索纯逻辑——args/output 脱敏（敏感键 `[REDACTED]`）与 4 KiB 截断；`query`/`exportTimeline` 必须保留第 7 条之后的完整行（前科：`.map(sanitize)` 把数组下标当成 `depth` 传入，下标 ≥7 的行整行退化成字符串 `"[TRUNCATED]"`，实测 37 行里 30 行丢失、`delegate_task` 留痕不可见）。
- [ ] `tests/agent-runtime.test.js`（Phase D 新增项）：runtime 发起流式请求必须显式传入 `timeoutMs` 且不小于 120s（前科：不传则沿用按短提示词设计的 60s 空闲上限，工具循环把上下文推到数万 token 后首字节超时直接打死整个 run）。
- [ ] `tests/llm-client.test.js`（Phase D 新增项）：`streamChatCompletion` 超时（`timedOut`）必须进入重试而不是直接失败（前科：客户端 abort 产生的结果没有 HTTP status，`isRetryable` 只认错误码与 408/429/5xx，一次瞬时慢响应即终止整轮）。
- [ ] `node tests/agent-subagent.e2e.js`、`node tests/agent-tool-ecosystem.e2e.js`、`node tests/agent-ops.e2e.js`（各自串行独占）：子代理生命周期、工具生态三类来源、运维面板检索/预算/审计导出；全部隔离 userData + 回环假网关 + 假 key。
- [ ] `node tests/agent-d5-real-scenario.js`（**手动**，会产生真实付费调用，不计入 `npm test`/`test:e2e`）：真实公司网关下拒绝一次命令后 Agent 继续推进、委派 researcher 子代理（`childRunId` 不等于父 `runId`）、写入架构图产物并经逐次审批的 `execute_command` 通过 `scripts/validate-architecture-mmd.js` 结构校验、预算跨父子两 run 累计、导出时间线含 `delegate_task`/`write_file`/`execute_command` 且不含 `Bearer`/`sk-` 形态凭据（凭据断言按真实 Authorization 头形态匹配 `Bearer\s+[\w.-]{16,}`——前科：宽松的 `Bearer\s+\S` 会把工具结果里「讨论凭据」的本仓散文误判成泄漏，第六跑即为此类误报）；且每条 `source: "subagent"` 的留痕都必须带非空 `runId`/`childRunId`（前科：字段名错配导致全部为空）。该驱动会在工作区留下架构图产物，文档引用的校验数值以最近一次成功跑为准。
- [ ] `node tests/agent-selfdoc-real-scenario.js`（**手动**，会产生真实付费调用，不计入 `npm test`/`test:e2e`）：真实公司网关下 Agent 分析本仓真实代码并产出项目结构页面 `artifacts/project-structure/personal-workbench-structure.html`，经逐次审批的 `execute_command` 自行通过 `scripts/validate-structure-html.js` 校验（`STRUCTURE_HTML_OK`）。断言覆盖：必须真实用过 `read_file`/`list_directory`/`search_files` 之一（不得凭空生成页面）、拒绝一次 `node --version` 后仍正常 `run-finished`、无悬空 tool call、**预算 `costKnown: true` 且 `costMicros > 0`**（这是分模型价目表在真实网关上唯一的端到端验证，回环假网关验不了）、导出时间线含 `write_file`/`execute_command` 且无 `Bearer`/`sk-` 形态凭据。驱动每跑前会先删除上一跑的产物——产物若是旧的，本跑就什么也没证明。判据脚本 `scripts/validate-structure-html.js` 事先用「缺失/片段/结构齐全但模块名是编的/真实模块名但 body 未闭合/合格」五种产物验证过判别力。
- [ ] `tests/agent-runtime.test.js`（Phase E 新增项）：`resumeChat` 必须存在且**不得追加任何新的用户消息**，模型取会话落库值而非调用方传入（前科：此前唯一入口 `startChat` 必须带新用户文本，任何 `run-error` 都只能从零重开，D5 三次失败各作废 30+ 次工具调用）；变异验证——把 `resumeChat` 改成伪造一条 user 消息后该用例必须立刻转红。
- [ ] `tests/agent-budget-retry.test.js`（Phase E 新增项）：`listDaily()` 按**本地日历日**归集并跨进程可恢复（归集依据是持久化的 `startedAt`，不得用 `updatedAt`，否则长任务跨午夜会整体跳到第二天）；未配置价格时必须 `costKnown: false` 且 `costMicros: 0`，不得把「未知」谎报成「免费」（注意 `Number(null) === 0` 且有限非负，判定「价格已配置」必须先排除 null/undefined/空串）；小数单价必须参与计算（$0.15/1M → 每 token 0.15 微美元，旧 `integer()` 会静默归零，便宜模型永远显示免费），整数单价结果保持不变。
- [ ] `tests/llm-client.test.js`（Phase E 新增项）：usage 解析必须透出缓存命中指标，兼容 `prompt_tokens_details.cached_tokens` 与 `cache_read_input_tokens` / `cache_creation_input_tokens` 两种形态，且**网关未返回时不得补零**（补零会让「网关不支持缓存」与「支持但本轮未命中」无法区分）；`agent-runtime.js` 的 usage 归一化同样不得用三字段白名单把缓存指标抹掉。
- [ ] `tests/approval-flow.test.js`（Phase E 新增项）：新增 `same_file_this_session` 档位只放行被批准过的那个文件，**不得被目录级授权顺带放行**（否则「只批这一个文件」是假承诺）；文件路径与目录一样由主进程从落库参数推导，不接受 renderer 传入。
- [ ] `tests/agent-tool-executor.test.js`（Phase E 新增项）：`write_file` / `edit_file` 写入前留快照且**只在写入成功后登记**（失败的写入不留噪声记录）；`revertFileChange` 原先存在则写回原内容、原先不存在则删除（新建的撤销语义是删除，不是留下空文件）；撤销必须重新过路径守卫校验工作区边界，撤销成功后移除记录避免重复撤销；`listFileChanges` 只返回 `previousBytes`，不得回传文件内容。
- [ ] `tests/agent-price-catalog.test.js`（2026-10-19 新增）：内置价目数值必须与官方定价页一致（Sonnet 4.6 $3/$15/缓存 $0.30、Opus 4.8 $5/$25/$0.50、gpt-5.4 $2.50/$15/$0.25、gpt-5.5 $5/$30/$0.50）；**未查到官方价的模型必须留空，不得臆造**；价目键必须都在 `llm-model-registry.js` 注册表里（防拼写漂移）；用户配置逐模型整条覆盖而非逐字段混合（半条用户价加半条官方价没有来源可言）；非法形状与负价必须被拒绝并回落默认（负价会算出负成本，把预算上限架空）。
- [ ] `tests/agent-budget-retry.test.js`（2026-10-19 按模型计价新增项）：必须**按模型**查价，一张全局表套所有模型会整倍算错（比「未配置」更糟，因为看起来是准的）；配置了分模型价目却缺某一项时必须如实未知，**不得回退到全局档**；缓存命中按 `cache_read` 低价计（Sonnet 4.6 十倍差，不拆分就是按原价多收钱）；模型随快照持久化，否则重启后 `costKnown` 退化成「是否配了任何价格」，未登记模型会被谎称成本已知；按天合计只要有一个 run 成本未知就必须整桶标为未知（混合桶必然少报）。
- [ ] `node tests/agent-recovery.e2e.js`（Phase E 新增，串行独占，隔离 userData + 临时工作区 + 回环假网关 + 假 key）：首跑因传输中断且重试耗尽而真实失败（假网关须销毁整轮重试的连接——`UND_ERR_SOCKET` 可重试，只打掉第一次会让首跑在重试里成功）→ 界面放出续跑入口 → 续跑完成且 user 消息数保持不变 → `write_file` 覆盖目标文件 → 运维面板出现该改动 → 真实点击撤销后文件逐字节恢复 → `run-usage` 透出 `cachedPromptTokens` / `cacheWriteTokens` → 按天用量贯通界面且未配置价格时显示「成本未配置」而不是 `0 μ` → renderer 不持有凭据。该驱动已登记进 `test:e2e` 与 `test:agent:ops:e2e`。
- [ ] **Agent e2e 串行约束（不得回退）**：`tests/agent-approval.e2e.js`、`tests/agent-skill-integration.e2e.js`、`tests/agent-skill-management.e2e.js`、`tests/agent-memory-integration.e2e.js`、`tests/agent-context.e2e.js`（连同 `tests/agent-chat.e2e.js`）都以 Playwright 启动真实 Electron，必须逐个 `node tests/xxx.e2e.js` **串行独占**运行，勿与 `npm test` 或其它 Electron e2e 并发；全部使用隔离 userData + 回环假网关 + 假 key。等待一律用 Node 侧 `page.evaluate` 轮询，**禁用 `page.waitForFunction`**（页面 CSP `script-src 'self'` 会拦截注入的等待脚本）。
- [ ] `tests/agent-approval.e2e.js`（串行单独跑）：工具卡与审批卡渲染（`always` 范围隐藏「本会话此目录不再问」）、allow 后执行收尾、deny 与取消文案、历史重建含已调用/已拒绝工具卡、假网关只收假 key（11/11）。
- [ ] `tests/agent-skill-integration.e2e.js`（串行单独跑）：技能面板列出多根技能、无会话时勾选禁用、勾选后注入 SKILL body 且重启持久化、目录名身份错位仍注入（10/10）。
- [ ] `tests/agent-skill-management.e2e.js`（串行单独跑）：通过真实 Skill 面板和主进程文件对话框接线导入目录与 ZIP，明确验证导入后仍需勾选、取消勾选停止后续注入、导入库重启保留、删除需确认且不影响其他 Skill、假网关只收假 key（10/10）。
- [ ] `tests/agent-memory-integration.e2e.js`（串行单独跑）：预置记忆注入 `【跨会话记忆】`、面板手动保存/删除与统计、重启持久化、`agentAutoMemory=false` 停注入，以及 `write_memory` 工具端到端：tool_call → tool 结果进下一请求 → 落盘 `agent-memory/user/e2e-tool-memo.md` 含标记 → 面板可见（12/12）。
- [ ] `tests/agent-context.e2e.js`（串行单独跑）：meter/面板预设反映会话窗口（128k↔256k 切换并持久化）、运行后占用口径一致、手动压缩触发总结请求并重建会话头、摘要块渲染与重启保留（12/12）。
- [ ] `tests/llm-task-parser.test.js`：防编造（学校/课程/负责人逐字在原文）、防注入、未知字段丢弃、低置信度标记、漏行补 unresolved；关键字段（学校/课程/类型/负责人）非空缺证据整行进 unresolved；分批保留原始 sourceLine，超 400 行明确拒绝，单批失败该批进 unresolved 其余批继续。
- [ ] `tests/parse-todo-lines.test.js` + `tests/task-import-helpers.test.js`：缺 taskType 行进 unresolved（不伪装「未分类」）；模糊负责人不猜测（仅明确语法/常见姓氏规则）；尾部备注不丢；同稳定键多个现有任务进 conflicts 且默认不勾选、禁止自动选最后一个。
- [ ] `tests/ai-import-regression.test.js`：`ai:test-model`/`ai:parse-todo-lines` 拒绝未注册模型；`ai:cancel-parse` 三端接线 + AbortController 登记/清理 + senderId 校验；renderer 迟到保护先于状态重置；合并按原文行不整体覆盖；编辑字段 manual 标记 + 应用前 confirm。
- [ ] `tests/ai-import.e2e.js`：隔离 userData/任务文件 + 本地随机端口假网关（不碰真实网关）；覆盖预览分组、冲突候选选择、逐字段编辑、AI 合并（inferred 默认不勾选）、真取消（网关连接被 abort、任务文件不写）、应用流程落盘。

### 7.2 安全边界（每次交付必查，不得回退）
- [ ] API key 只存在于主进程（env > 会话 key > `userData/llm-secret.bin`）；grep 确认 key 不出现在任何 IPC 返回值、console/日志输出。
- [ ] Base URL 默认公司网关；仅设置界面经 `ai:set-base-url` 可改（主进程校验：仅 https 或本机回环 http；空串回默认），renderer/preload 无其他可注入地址的入口；回环保存路径由 `tests/agent-chat.e2e.js`（串行单独跑）覆盖。
- [ ] `ai:get-config` 返回值只含 `configured/encryptionAvailable/baseUrl/defaultBaseUrl/defaultModel/catalog`，不含密钥明文或密文。
- [ ] `tasks/weekly_tasks.json`、`llm-secret.bin`、真实 key 均未进入 git 暂存区。
- [ ] 剧本转卡片 IPC 拒绝任意路径：源文件只来自主进程 picker 且限 `.md`/`.txt` 与 256 KiB；保存目标固定为当前活动任务目录的 `cards.md`，生成内容限 2 MiB；IPC 返回不包含 API key 或源文件绝对路径。
- [ ] **审批不变量（2026-10-12 M0/F8 登记，不得回退）**：`always` 范围（`execute_command`/`git_commit`/`write_file`/`edit_file` 等）始终必问，UI 不提供「本会话此目录不再问」；`same_dir_this_session` 仅在同会话内记住该目录后才免问，且目录由主进程从工具参数推导（`deriveDirFromArgs`，相对路径 resolve 后取 dirname），renderer 不能自报目录；「编辑后执行」只在主进程按工具映射 `editedContent`（仅 `write_file`→`content`、`edit_file`→`new_content`），其它工具与非字符串负载一律不注入；未注册工具与只读工具不进入审批；等待审批期间取消不悬挂（resolve 为取消并按拒绝收尾）。

- [ ] **子代理与工具生态不变量（2026-10-19 Phase C/D 登记，不得回退）**：子代理档案永不包含 `git_commit`，`researcher` 不得获得写入或命令能力；工作流与子代理都不继承对话视图的目录授权、不使用 `rememberDir`；`execute_command` 与 `git_commit` 始终逐次审批（子代理内亦然）；MCP 的导入/启用/执行三段语义分离——导入只落库不启用，启用只影响后续注入，执行受同一套审批与路径守卫约束；全部 provider 执行只在主进程且 `shell: false`，renderer 永不接触 API key 或原始凭据。
- [ ] **恢复与成本诚实性不变量（2026-10-19 Phase E 登记，不得回退）**：续跑永不伪造用户输入，模型只取会话落库值；按天归集只认持久化的 `startedAt`；价格未配置时界面必须显示「成本未配置」，禁止以 `0 μ` 冒充已知成本；缓存指标只在网关确实返回时才带上字段，禁止补零；`same_file_this_session` 不得被目录级授权放行；文件改动撤销必须重新过路径守卫，`listFileChanges` 不得回传文件内容。
- [ ] **DOM/IPC 静态对账（2026-10-19 接入 `npm test`，不得摘除）**：`tests/reconcile-dom-ipc.js` 已是 `npm test` 第一步。它抓的是「renderer 查了一个 HTML 里不存在的 id」这类失配——这类缺陷不会抛异常，只会让功能静默失效（前科：底部分栏持久化、注入器四处提示，都因此长期无人发现）。脚本报错时**先假定代码有问题，不要改脚本的判定去迁就代码**；唯一的例外是判定本身过时，比如 `workbench:get-session-token` 曾被列为「popup 必需」，而它恰恰是被安全修复删掉的通道，照着改等于重新引入漏洞。
- [ ] **共用弹窗的保存边界（2026-10-19 登记）**：设置弹窗里两个 form 共用一个 dialog，任何一侧保存后**都不得关闭 dialog**，否则另一侧未保存的修改会被静默丢弃，且用户没有任何提示。由 `tests/settings-dialog-structure.test.js` 锁定。
- [ ] **工作区分栏持久化（2026-10-19 登记）**：右侧与**底部**分栏都必须跨重启恢复。底部分栏此前因选择器写成 `#workspace`（实际是 `.workspace`）而永远存成关闭，现由 `tests/theme-memory.e2e.js` 两项断言锁定——一项查 localStorage 真写进去了，一项查重启后真恢复了，缺一不可（只查后者会被「默认就是关」蒙混过去）。
- [ ] **设置弹窗不变量（2026-10-19 登记，不得回退）**：弹窗布局样式必须限定在 `.settings-modal[open]`，**绝不能无条件写 `display: flex`**——那会盖掉浏览器对 `dialog:not([open])` 的 `display: none`，关闭后的弹窗仍铺满整页，底下所有按钮都点不中，而界面上看不出任何异常（前科：此改动初版即如此，`agent-approval` e2e 的点击被不可见弹窗拦截才暴露）；设置弹窗内的下拉面板（`.agent-picker-panel`）必须向下弹出，向上会被标题栏遮住；分类面板用 `display:none` 隐藏，因此**未选中分类里的表单控件不得依赖 `required` 等原生校验**——浏览器无法聚焦不可见控件时会静默阻断提交且不给任何提示，必须在提交处显式校验并把用户切回出问题的分类；两个 form 必须保持同级（HTML 禁止嵌套），扩展侧的「保存并加载扩展」语义不得与偏好保存合并；`#menu-prefs-button`、`#prefs-dialog`、`#prefs-form .primary-button`、`#pref-theme`、`#pref-ai-*` 这些 id 被三个 e2e 依赖，改名前先改测试。由 `tests/settings-dialog-structure.test.js` 锁定。
- [ ] **设置分类导航的键盘语义（2026-10-19 登记）**：左侧分类导航是 WAI-ARIA tablist，不得退回成「只能点击」的一排普通按钮。`role="tablist"` + `aria-orientation="vertical"` 在容器上，七个导航项 `role="tab"` 且 `aria-controls` 指向自己的 pane，七个 pane `role="tabpanel"` 且 `aria-labelledby` 指回自己的 tab；roving tabindex 必须只有选中项为 `0`、其余为 `-1`，让 Tab 一次跳过整个导航进到内容区；`showSettingsCategory` 必须同时同步 `.active` 类、`aria-selected` 和 tabindex——只同步其中一部分会让屏幕阅读器读到的状态与看到的不一致；方向键（上下左右，首尾回绕）与 Home / End 必须移动焦点并立即切换分类内容，且 `preventDefault` 挡掉方向键滚页。由 `tests/settings-dialog-structure.test.js` 的五项键盘断言锁定。
- [ ] **`agent:set-context-window` 三端桥接（2026-10-19 登记）**：该通道必须 main 处理器、preload 桥、renderer 调用三端齐全——此前 `preload.js` 从未暴露桥，renderer 一调用就 `TypeError`，上下文窗口设置整条路径静默失效（`reconcile-dom-ipc` 早有告警但脚本未接入 npm 脚本故无人看见）。处理器必须用 `isMainRendererEvent(event)` 复核来源（与 `agent:resume` 等一致），桥的参数只能是 `sessionId` + `windowSize`，**不得携带 token / key / secret / cookie / 凭据**，窗口值必须在主进程白名单内校验。由 `tests/adversarial-fix-regression.test.js` 与 `tests/agent-context.e2e.js` 锁定。
- [ ] **按模型计价不变量（2026-10-19 登记，不得回退）**：价格按模型 id 查，配置了分模型价目却缺某一项时必须如实返回未知，**绝不回退到全局档**（那等于拿别的模型的价格冒充本模型的）；模型随预算快照持久化，否则重启后 `costKnown` 会从按模型判定退化成「是否配了任何价格」；按天桶内只要有一个 run 成本未知，整桶必须标 `costKnown: false`（合计那时必然少报）；缓存命中按 `cache_read` 低价计且其 token 是 `promptTokens` 的子集、不另计入总量；用户覆盖价按整条替换，非法形状整条丢弃，不与官方价逐字段混合；查不到官方价的模型一律留空（当前为 `qwen3.7-max`），由 `tests/agent-price-catalog.test.js` 锁定——填一个「差不多」的数比留空更危险，因为它看起来是准的。
- [ ] **审计可追溯（含子 run 定位）不变量（2026-10-19 登记，不得回退）**：`delegate_task` 在成功/失败/不等待三条返回路径上都写审计；子代理每次工具调用都进审计与预算且标注 `source: "subagent"`；审计导出 `agent-timeline-<safeId>.json` 不得出现整行被截断成字符串的行，且不含 `Bearer` 或 `sk-` 形态凭据。

### 7.3 人工动态检查
- [ ] 未配置 key 时：导入预览、规则解析、应用所选等全部功能不受影响；点 AI 按钮只得到友好失败提示。
- [ ] 偏好→AI 模型区：状态三态（加密保存/仅会话/未配置）正确；key 保存后输入框立即清空；默认模型下拉可选目录内任意模型；无效值不会被保存。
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

## 7.5 原生工作流自动化（W4/W6/W7，2026-10-13）

- [x] `npm run check`：工作流 definition/manager/executor/generator/scheduler/service 已纳入语法检查，扩展清单检查通过。
- [x] `npm run test:workflow`：工作流 definition、manager、executor、generator、scheduler、service、integration contract 共 156/156 通过。
- [x] `node tests/agent-workflow.e2e.js`（串行独占）：隔离 userData/workspace + 回环模型网关，覆盖创建、无效 YAML 校验、真实 `read_file`、审批允许/拒绝、历史、步骤边界暂停/恢复、AI 需求生成、真实下一分钟 cron 触发和重启恢复。
- [x] W4 cron：五字段 `* , - /`、范围/步长校验、星期日 0/7、DOM/DOW OR、月末/闰日/不可达日期、原子 JSON 持久化、启停/删除、同一分钟去重、busy/failed/missed 可见；关闭/休眠错过执行不补跑。
- [x] W6 安全接线：workflow API 使用 preload 白名单和主 renderer sender 校验；工具执行仍走 workspace guard；`execute_command`/写工具逐次审批；workflow 审批不继承聊天 session 目录授权，事件使用 `workflow:event` 独立路由。
- [x] 关键串行 Electron 回归：`node tests/agent-chat.e2e.js` 12/12、`node tests/agent-approval.e2e.js` 11/11、`node tests/smoke.e2e.js` 14/14。
- [ ] 全量 `npm test`：本次并发度 4 为 935 tests / 931 pass / 3 fail / 1 skipped；失败为既有 `agent-tool-executor` timeout/AbortSignal 耗时上界与 `llm-client` 流式取消增量保留，三个文件串行重跑均通过，暂判为并发资源竞争，后续应在低并发/独占环境复核，不将其写成全量全绿。
- [ ] 未覆盖的补充验收：workflow 对话历史生成 UI、等待审批时取消的真实 UI 场景、专用审批卡（当前为原生 `window.confirm`）、执行详情逐步骤 UI 展开、调度启停 UI 专门断言。

---


> 2026-07-24 已移除有代码/回归证据的历史条目 #1、#2、#3、#4、#5、#6、#7、#9、#11。
> 2026-10-20 复核剩余 4 项：#14 已修复并关闭、#15 已证伪并删除、#16 描述指错函数已改写、#12 描述准确保留。
> 现剩 2 项（#12、#16）仍需单独修复或人工确认；不要把它们误写成“已解决”。
> 本次复核的教训：本表的「位置」字段曾出现指向不含该代码的函数（#16），「描述」也曾出现与运行时实际行为相反的结论（#15、原 #8）。
> 后续处理本表条目时，先按位置字段实读代码确认缺陷成立，再动手修；不要仅凭描述改代码。

| # | 级别 | 描述 | 位置 |
|---|------|------|------|
| 12 | P3 | 写回用打开预览时读到的 sourceText，预览停留期间 txt 被外部改动会被覆盖（有 .bak 兜底）；建议确认时重读比对（原扫描 L1） | renderer.js `applyTodoWriteback` |
| 16 | P3 | **描述已于 2026-10-20 改写。** 原描述「`serveFile` 中 existsSync 与 readFile 之间竞态」不成立：`serveFile`（main.js:2356）内只有一次 `fs.readFile`，根本没有 `existsSync`，不存在函数内竞态。真实竞态在**调用方** main.js:2619-2622：`fs.existsSync(indexPath)` 通过后才调 `serveFile(res, realIndexPath)`，两步之间 index.html 若被删除，`serveFile` 的 err 分支统一回 500，而语义上应为 404。另有同类：main.js:2616 `fs.statSync(realTargetPath)` 在 `resolveContained` 之后，目标在这期间消失会抛进外层 catch 回 500。仅状态码语义问题，无安全影响（原扫描 L5） | main.js:2616-2622（本地静态服务器请求处理，**不是** `serveFile` 内部） |

### 已关闭 / 已证伪条目（2026-10-20）

- **#14 已修复关闭**（原描述：CLI/白板视图 100ms setTimeout 初始化与「创建后立即删除标签」竞态，cleanup 先跑、pty 仍被拉起 / resize 监听仍注册）。
  该条目实为两个半边，证据如下：
  - **CLI 半边：原描述「pty 仍被拉起」已证伪**，且在本条目写下之前就已修好 —— `renderer.js` CLI 视图定时器回调内有 `isConnected` 守卫、定时器句柄被 `clearTimeout`、`main.js` 侧 pty 启动有幂等守卫、cleanup 会杀 pty。四重防护叠加，竞态窗口内不会留下孤儿 pty。
  - **白板半边：描述成立，本次已修**。原 `setTimeout` **未捕获句柄**，无法 `clearTimeout`；cleanup 只做 `removeEventListener`。若 cleanup 落在 100ms 窗口内，移除先于添加执行，随后定时器仍触发并注册一个**永远无人移除**的 `window.resize` 监听器（闭包持有已脱离文档的 canvas），反复开关白板会持续累积。
    修复：捕获 `whiteboardResizeTimer` 句柄、回调内加 `viewport.isConnected` 守卫、在既有 `registerTabCleanup` 内 `clearTimeout`。

- **#15 已证伪删除，请不要去「修」它。** 原描述：`fallbackSystemChooser` 中 `dialog.showOpenDialog(mainWindow ?? undefined, ...)` 首参传 `undefined`，建议改条件分支传参。
  **反向警告：`mainWindow ?? undefined` 是正确写法，改成条件分支是纯噪声，不要提交这种改动。**
  证据（Electron 36.9.5 真实主进程内读取 `dialog.showOpenDialog.toString()`）：
  ```js
  function showOpenDialog(e,t){const r=!e||e instanceof n.BaseWindow?e:null,o=!e||e instanceof n.BaseWindow?t:e;return openDialog(!1,r,o)}
  ```
  运行时自带参数归一化：首参为 `undefined` 时 `!e` 为真 → 窗口参数取 `undefined`、选项参数取第二个实参，正好路由到官方的无窗口重载（`electron.d.ts` 同时声明了 `showOpenDialog(window, options)` 与 `showOpenDialog(options)` 两个重载）。
  即 `undefined` 不会被当成窗口对象使用，不会抛参数类型错误，行为与「不传窗口」完全一致。此处 `?? undefined` 的用途恰恰是把 `null`（`mainWindow` 的初始值/销毁后取值）转成 `undefined`，避免落进 `e instanceof BaseWindow` 为假的那一支。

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
