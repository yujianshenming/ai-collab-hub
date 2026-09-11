# Personal Workbench（个人工作台）

一个面向 Windows 的 Electron 桌面工作台。把全部工作入口集合进一个应用——常驻浏览器页面、企业微信、Codex / Cursor、终端、文件夹与文档，并用「任务驱动 + 文件总线 + 卡片舱」打通能力训练搭建的端到端流程。

> **定位**：打开工作台 = 完成全部工作，不再开额外的应用。
> 当前状态：V3.4 稳定能力 + 周报中心首版 + Token 统计首版接入；能力训练 Chrome 插件的原生迁移代码与自动化回归已完成，真实平台页面人工验收仍需在已登录环境执行。当前实现、架构、数据边界和维护规则以 [`docs/PROJECT_HANDBOOK.md`](docs/PROJECT_HANDBOOK.md) 为准。

## 启动

### 日常使用（推荐）

双击桌面 **`打开个人工作台.vbs`**。

- 无常驻黑窗；工作台与启动脚本进程分离，关掉启动器不会关掉应用。
- 在项目目录执行 `electron.exe .`，加载本应用（不要只双击 `electron.exe`）。
- 不生成 `personal-workbench-launch.log`；桌面不再保留 `.cmd` / `.ps1` 启动器。

### 开发启动

```powershell
cd personal-workbench
npm install
npm start
```

> Windows 沙箱/包装器下若遇到 `node-pty` 的 `AttachConsole failed` 闪退，改用独立进程启动：
> ```powershell
> Start-Process .\node_modules\electron\dist\electron.exe -ArgumentList "." -WorkingDirectory <项目目录>
> ```

## 功能总览

### 基础壳
- 多个网页以常驻 `webview` 标签承载，一个配置的网页对应一个可切换标签；切换只控制显示状态，不重新加载，保留登录态、表单输入与滚动位置。`target=_blank` / `window.open` 复用当前标签，不会把网页历史误增成新标签。初始 URL 会在 webview 挂载并配置会话后再加载；遇到 `ERR_EMPTY_RESPONSE`、连接重置、超时等瞬时主文档错误时自动退避重试，连续失败才提示手动刷新。
- 地址栏支持后退、前进、停止/刷新与直接导航；教师平台从 `/agent-course-full/` 过渡到 `/tch-hike/agent-course-full/` 时只替换当前历史项，不制造重复页面；启动和相对 `window.open` 导航会压平重复的 `/tch-hike/agent-course-full/` 前缀，避免页面进入无限加载。
- 在线网页/本地 Web 标签可逐个开启「侧边页面标签」：像浏览器标签一样列在网页左侧，显示页面标题而不是链接。只有 `window.open` / `target=_blank` 新开页面才会增加；本页内跳转和刷新不会把路由历史堆成一排标签。
- 网页标签提供「查找并替换当前页面」工具：支持 `Ctrl+H`、上一个/下一个匹配、替换当前和全部替换；只写回当前页面中的可编辑 `textarea`、文本输入框和 `contenteditable` 区域，匹配到只读文本时会显示不可替换数量。
- 富文本里的蓝色角色名是**结构化节点**，不是染色文字。在「查找」框填角色 ID 可找到该角色的全部引用（即使每处显示文字不同）；在「替换为」框粘贴一段完整的角色标签，即可把这些引用整体改成另一个角色 —— 走编辑器自己的解析路径重建节点，而不是写成一串可见标签。节点身份来自 `data-id`，功能只使用你粘贴的标签内容，不会自行编造角色 ID。
- 网页标签名若填写了网址，会在页面标题加载后自动替换为可读标题；用户填写的自定义名称保持不变。
- 工作台会保存上次关闭时的活动标签、分屏、终端/侧栏开关、面板尺寸和侧边栏折叠状态；没有已保存主题的新安装默认使用「晨光事务所」，已有主题偏好不会被覆盖。
- 标签支持添加、编辑、删除、拖拽排序、分类折叠；侧边栏可折叠。
- 左右分屏与上下分屏，分屏 resizer 可拖动。
- 底部本地 PowerShell 终端（node-pty + xterm），可展开、收起、拖动调整高度；CLI 类工具可作为独立标签常驻运行。
- Chrome 扩展加载：支持扩展 ID 或已解压扩展目录；有交互页面的扩展显示在顶栏，点击在可折叠右侧栏中使用。

### 任务驱动（V3）
- 任务中心作为默认落地页，统计卡：总数 / 进行中 / 已暂停 / 未提交 / 已完成。
- 默认「专注视图」优先列出进行中、暂停、未提交、过期/临期任务，再补足最近待办；可切换「全部任务」，任何搜索或筛选都能查到专注列表之外的任务。
- 对学校、课程和任务类型完全相同的记录给出疑似重复提示，只提示核对，不自动合并或删除。
- 任务卡列表 + 居中表单 dialog（学校/课程必填校验）。
- **流水线五步模型**：准备 → 本地测试 → 评估上传 → 捕获报告 → 完成；任务舱与状态栏芯片同步进度。
- 任务暂停 / 继续（带防冲突拦截）、结束任务清理临时文件夹、重新打开已完成任务复用同名文件夹。

### 文件总线（V3.1）
- 活动任务期间全局下载自动落到任务文件夹（重名追加序号）；无活动任务时下载行为不变。
- 文件托盘基于 `fs.watch` 实时刷新；托盘操作：打开 / 定位 / 复制路径 / 重命名 / 裁切（仅图片）/ 删除。
- 网页上传自动注入任务文件，支持「改用系统选择器」fallback。
- 图片裁切去水印（默认底部约 100px）会**覆盖原图**；`webp` 源因编码限制输出为同主文件名的 `.png` 并删除原 `.webp`。

### 任务源头（V3.2，验收通过）
- 解析桌面「待做任务.txt」导入为任务卡（带预览 dialog：原文行号与字段来源可见、逐字段编辑、疑似重复需手选目标、可选 AI 辅助解析未解析行且可真取消）。
- 未提交状态、子任务进度环。

### 可靠性 + 写回（V3.3，已合入 master）
- 文件总线 6 缺陷清零、上传拦截改用 CDP 重做、按来源域名门控下载归档。
- 任务状态写回「待做任务.txt」（预览 + 备份 + 反向安全合并）。

### 平台填写助手「卡片舱」（V3.4，回归验收通过，待补真机上传验证）
- 解析任务文件夹下的 `cards.md`（Hermes 能力训练五项制产出）为结构化卡片包。
- 任务舱「卡片」区逐字段一键复制（卡片名称 / 建议轮次 / 阶段描述 / 开场白 / 提示词，及任务描述/封面图描述/评价标准/测试人格）。
- 流式「逐项填写」模式：高亮下一个未复制字段，把多次「选中-切页-定位-粘贴」压缩成逐项点击；已复制状态持久化。
- 开场白超 200 字符标红徽章；提示词复制为代码块内原文（不含围栏）。
- 任务舱支持从 Markdown/TXT/DOC/DOCX/PDF 剧本调用工作台主进程模型网关生成 `cards.md`：先在界面解析和校验，再由用户确认写入当前任务文件夹；已有文件会明确询问覆盖，异常输出不写盘；生成记录可在训练助手中复用。
- 平台表单注入预研铺垫（`platformFieldMap` 选择器映射 + 单字段试注入）；V3.5 将重点增强任务、文件、页面、报告之间的协作，建设强辅助工作台，自动化只作为辅助能力，不追求全自动填卡。

### 能力训练插件迁移（原生代码已完成，真机验收待执行）
- 原插件源码与 `dist` 保留在 `C:\Users\24391\Downloads\chrome-extension-skill-training-course-main`，工作台扩展兼容入口继续作为回退路径。
- 原生「能力训练助手」覆盖普通训练上下文/步骤、开始卡片、人工回答、下一步骤、会话恢复、AI 自动回答、自动运行、调试日志，以及有界的多会话历史列表/详情、重命名、恢复、删除、清空和 TXT/DOCX 导出；Pro 通过固定 WSS 的受控页面桥接收发事件、心跳、输入、结束和关闭。
- 原生工具覆盖 Prompt 读取/编辑、注册模型选择与连通性测试、AI 修改预览、历史保留/回滚/删除/清空、合并 Markdown 导出，以及全部/选中卡片的独立 TXT 导出（带安全子目录）；评估报告/任务文档参考文件输入、剧本解析、平台配置读取、卡片/流程/评价项 dry-run、确认写入和 AI 背景图写回均由主进程固定接口编排。
- 所有平台读写均绑定当前活动训练页面；Cookie/Authorization 只由主进程代理，renderer 不可传任意 URL/header/Cookie，平台写入 IPC 还要求确认标志。部分写入失败会返回已完成清单，工作台不会伪造回滚成功。
- 自动化契约、纯函数和隔离 Electron E2E 见 `tests/training-*.test.js`、`tests/training-assistant-contract.test.js`、`tests/training-assistant.e2e.js`、`tests/training-session-history.e2e.js`、`tests/training-pro-bridge.e2e.js`；训练助手 19/19、会话历史 7/7、Prompt/平台编排 22/22、固定 Pro bridge 8/8 已通过，真实登录页面的步骤内容、真实 Pro WebSocket、上传/评估/报告和平台写入仍需人工验收。
- 工作台内嵌的独立 Pro 自动对话扩展使用 `training-pro-autopilot-bridge.js` 作为单文件沙箱 preload，在页面脚本前安装固定页面级 bridge，由 bridge 主动创建 `wss://cloudapi.polymas.com/ai-platform/ws/trainV2`；renderer 通过 `PRO_WORKBENCH_V2_COMMAND` 受限桥执行 connect、send、poll、close，不复用普通训练检测、不开放通用 `tabs.sendMessage`/任意脚本注入，也不把平台 WebSocket 当作可观察资源。
- 完整功能迁移矩阵见 [`docs/PLUGIN_MIGRATION_MATRIX.md`](docs/PLUGIN_MIGRATION_MATRIX.md)。

### 周报中心（首版）
- 从当前任务生成独立周报快照，不反向修改任务数据。
- 支持周报表格、非量化事项、产品需求 / Bug / 卡点 / 疑问的手动编辑。
- 支持历史周次切换、上一周/下一周，以及默认姓名/标题模板（工作台偏好）。
- 支持完整周报复制纯文本 + HTML 到企业微信文档；另可单独复制表格（HTML + TSV），便于粘贴到已有表格的首个单元格；支持 HTML / Markdown / DOCX 导出。
- 周报保存于 Electron `userData/weekly-reports.json`，不写入版本库中的任务数据。

### Token 统计（长期方案首版）
- 工作台内置 Token 统计视图，按 provider 和日期范围展示总 Token、官方估算成本、请求次数、模型用量与每日用量。
- 统计由独立 TokenBox Rust sidecar 扫描本机 Codex / Claude Code JSONL，并从 `%LOCALAPPDATA%\TokenBox\tokenbox.db` 读取统一账本；工作台不复制解析和计费逻辑。
- 统计视图还提供事件级 evidence、源日志/SQLite 审计、JSON/CSV 看板导出、中转站 JSON/CSV 导入与逐字段 Token 对账；官方估算与中转站实际金额分栏显示，未定价模型保留 Token 并显示状态，并提供 SQLite 备份和带备份的派生账本重建。
- sidecar 使用 JSONL gateway contract（`ping`、`refresh_dashboard`、`get_evidence`、`get_audit_summary`、`import_relay`、`get_reconciliation` 等），宿主只传 provider/date/model/filter，不传任意源文件路径或会话正文。
- 开发态先构建并 staging sidecar：`npm run build:bridge:stage`；再运行 `npm start` 或 `npm run dist`。未构建 sidecar 时页面会明确提示，不会伪造统计数据。

### 日志大厅、按需 Codex 现场会诊与只读 AI（V1）
- 顶部「给 Codex 看」会先采集点击前的当前页面，再进入「日志大厅与现场会诊」供用户预览；左侧「日志大厅」仍可单独查看本地结构化事件。事件按日写入 `userData/diagnostics/events/`，自动脱敏并保留 14 天/200 MiB，旧 `extension-debug.log` 保持原样。
- 采集问题时可选择最近 5/15/30 分钟，预览并取消当前截图、源码片段；证据包包含受限 DOM 布局快照、活动状态、webview 元数据和最多 1,000 条相关事件，不含网页正文、表单值、Cookie、终端输入输出或用户文件内容。
- 只有再次点击「共享给 Codex 10 分钟」才会生成一份短期共享指针。Codex 通过本机只读 stdio MCP 读取这一份事件包；工具没有控制、写入、网络监听或任意路径参数。可随时点击「停止共享」，10 分钟到期、工作台退出或重启也会自动拒绝读取；截图和源码可分别取消共享。
- 本机一次性注册命令（在本目录运行 PowerShell）：`codex mcp add personal-workbench-observer --env "WORKBENCH_USER_DATA_PATH=$env:APPDATA\personal-workbench" -- node "$PWD\workbench-observer-mcp.js"`。注册后重启 Codex；以后出现问题时点击「给 Codex 看」→确认预览→共享，然后在 Codex 中说“查看最新工作台现场”。
- 只有用户主动点击「请求 AI 分析」后才调用主进程模型网关。AI 只能读取经白名单和大小限制的证据，不能改源码、写业务数据、执行命令或重启应用；生成的 Markdown 修复建议可复制给其他开发模型。
- 视觉模型明确不支持图片时自动降级文本证据，并明确标注「AI 未查看截图」；鉴权、网络和超时错误不会伪装成视觉降级。自动化闭环见 `tests/diagnostics*.test.js`、`tests/workbench-observer-*.test.js` 和 `tests/diagnostics.e2e.js`。

### 作业批阅方差（集成首版）
- 左侧「作业批阅方差」按需启动 Python + FastAPI 批阅侧车，原工具的批阅轮询、均值/总体方差、历史任务和 Excel 导出都在工作台内使用。
- 侧车只监听 `127.0.0.1` 的动态端口，主进程生成随机令牌；任务数据、上传文件、评分表和可选 LLM 配置保存在 `userData/homework-variance`。
- 需要本机 Python 3.10+ 和依赖：`python -m pip install -r integrations/homework-variance/requirements.txt`。便携包当前不捆绑 Python runtime。
- 使用说明、安全边界和独立调试方式见 [`integrations/homework-variance/README.md`](integrations/homework-variance/README.md)。

### 作业注入（题号/分值完整性已修复）
- 左侧「作业注入」按需启动 Node 注入器侧车，原工具的文档解析、大模型生成和平台草稿写入都在工作台内使用。
- 侧车只监听 `127.0.0.1` 的动态端口，主进程生成随机令牌；上传文件、临时 Cookie/JWT 和 OCR 缓存保存在 `userData/homework-injector`（独立调试未设置数据根时回退到系统临时目录，不写入源码树）。
- DOCX 题号支持多种格式混排，写回前会拦截漏题；图片型章节 DOCX 会过滤科学计数法/公式伪题号、恢复“如题…图”内联题号，并按逐图片片段把全部图片归入题目。题卷默认保留源文档整题分值，只有显式选择总分策略才重分配。DOCX 图片会按原文顺序转为富文本真实图片并上传到平台，评分项名称支持「第N题」或按题型命名；题卷现在支持三种内容模式：完整模式（题目 + 结构化评分标准）、仅题目模式（只写入题号、分值、题干、图片）和按文档直接注入模式（直接读取文档中的题目、参考答案、得分点、扣分点、批阅说明，不调用任何大模型）。完整模式下大文档自动启用每批 3 题、默认 2 路并发和 45 秒单请求上限，并限制每题/每批输入长度；网络/超时不会被误判为格式异常拆批，连续两批网络失败会熔断剩余请求并使用明确标注的保底模板，避免整单长时间失败；结果返回 `parseSummary` 审计摘要。注入器默认模型为 `gpt-5.6-sol`。
- 网页端留空批阅名称时使用上传时的原始文件名（去掉扩展名），避免把临时上传路径中的时间戳写入批阅名称；留空批阅描述时自动生成包含文档标题、题量、总分和注入模式的本地说明。文件列表支持逐个「移除」和「清空已选文件」，仅清除待上传选择，不删除电脑上的源文件。
- 需要本机 Node.js 和依赖：`npm install --prefix integrations/homework-injector`。需要单独分享时运行 `integrations/homework-injector/package-share.ps1`，生成不含凭证、临时文件和 `node_modules` 的 ZIP；接收者解压后双击 `start-homework-injector.cmd`，首次启动自动安装锁定依赖。
- 使用说明、安全边界和独立调试方式见 [`integrations/homework-injector/README.md`](integrations/homework-injector/README.md)。

## 安全说明

- 使用 `contextIsolation` 与受限的 preload IPC，不向网页暴露 Node.js；网页的 `target=_blank`/`window.open` 由主进程策略拦截后复用当前工作台标签，不创建失控的子窗口。
- 对教师平台 `/tch-hike/` 壳生成的同源 `/agent-course-full/` 跳转，工作台会保留 `/tch-hike/` 宿主路径，并在启动时迁移已保存的旧根入口，避免丢失平台侧栏和 qiankun 事件桥；独立入口与跨域跳转不改写。
- 会话 Token 仅注入 `local-web` 标签或 `localhost`/`127.0.0.1` 本地服务，不向外网第三方站点泄露。
- 静态文件服务与 temp/tasks IPC 均做路径穿越防护；本地 HTTP API 需 token 鉴权。
- Chrome 扩展配置保存在 Electron 用户数据目录，不提交本机路径或隐私配置到仓库。

## 相关文档

- **项目主手册（新成员 / 新模型首先阅读）**：`./docs/PROJECT_HANDBOOK.md`
- 下一阶段实施计划（任务中心可信导入、公司模型网关、AI 助手与性能重构）：`./docs/NEXT_PHASE_DEVELOPMENT_PLAN_2026-07-28.md`
- 版本路线图：`../personal-workbench-roadmap.md`
- 回归测试清单（含 7 个当前待处理风险登记）：`./regression-checklist.md`
- 各版本规格书：`../personal-workbench-*-spec.md`
- 项目全景介绍页：`../personal-workbench-overview.html`
