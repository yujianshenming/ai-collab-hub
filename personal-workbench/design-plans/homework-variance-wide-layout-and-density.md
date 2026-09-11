# 让作业批阅台充分利用宽屏并约束高密度区域

Written against: `122c350` + 当前未提交的 `integrations/homework-variance/web/static/index.html`

配套功能计划：`docs/HOMEWORK_VARIANCE_SCORE_BREAKDOWN_PLAN_2026-09-03.md`。本文件只规定作业批阅台的界面布局和高密度数据呈现；不实现评分解析、API 或 Excel 逻辑。

## Design language

- Audited surface: 工作台内置 `__homework_variance__` 视图加载的 FastAPI 根页面 `/`，包括“新建批阅任务”“运行状态/批阅分数”和“历史任务”。
- Design sources: 用户提供的 2026-09-03 宽屏运行截图；`integrations/homework-variance/web/static/index.html` 内的局部 CSS/HTML/渲染函数；外层 iframe 宿主 `index.html`、`style.css` 和 `renderer.js`；仓库 `DESIGN.md` 中的字体、等宽数字、圆角和语义状态原则。
- Documented decisions: 内页已有紫色品牌、白色卡片、10/12px 圆角、系统字体、等宽数字和状态色体系；本轮保留这些视觉身份。外层 `DESIGN.md` 不会穿透 iframe，因此不得假设内页自动继承工作台主题令牌。
- Governing owners and consumers: `.shell`、`.layout`、`.col-right`、`table.score`、`.hist`、`refreshJob()`、`loadHistory()`；消费者是工作台中的 `#homework-variance-frame`。
- Explicit exceptions: None documented.

## Findings

| # | Problem | Evidence | Proposed change | Scope | Confidence |
| --- | --- | --- | --- | --- | --- |
| 1 | 宽屏两侧存在大块无效留白，真正工作的两栏仍被限制在中间 | 宽屏截图中 iframe 约 1640px，但内容只有约 1180px；源码 `.shell` 明确设置 `max-width: 1180px` 并居中。外层 `.homework-variance-frame` 已是 `width: 100%`，因此瓶颈在内页 | 移除内页 1180px 上限，让 shell 使用 iframe 可用宽度；宽屏两栏调整为左 45% / 右 55%，优先给结果区空间 | 作业批阅台根布局 | High |
| 2 | 多轮总分被拼在一个单元格中，长答卷名和 5 个分数已经换行拥挤；加入分项得分后会进一步失控 | 截图中答卷名占两行，`31 · 27 · 31 · 37 · 33` 被挤成两行；源码右栏仅占 `.92fr`，`refreshJob()` 使用 `scores.map(...).join(" · ")` 把所有轮次放进一个 `<td>` | 把总分区改成一轮一列的可横向滚动矩阵，答卷列固定，数字不换行；分项展开复用同一种矩阵 | 运行状态卡中的总分和后续分项表 | High |
| 3 | 历史任务会随记录数持续拉长右栏 | 源码 `.hist` 没有 `max-height`/`overflow`；`loadHistory()` 一次渲染接口返回的全部记录；后端目前最多返回 50 条，因此最坏可形成约 50 行的长卡片 | 限定历史列表的视口高度并在卡片内部纵向滚动，标题和记录数留在滚动区外 | 历史任务卡 | High |

## Improve first

先把分数改成“一轮一列、表内横向滚动”的矩阵。仅扩大页面宽度只能缓解当前 5 轮数据，无法承受上限 20 轮和即将加入的分项得分；矩阵是避免信息继续挤压的关键结构。

## Evidence chain

- Surface: `renderer.js::renderHomeworkVarianceCenter()` 将本地 sidecar URL 写入 `#homework-variance-frame`；实际页面由 `integrations/homework-variance/web/static/index.html` 独立渲染。
- Problem: 可用宽度被内页固定上限浪费；多轮分数在单元格内无结构换行；历史列表没有高度边界。
- Design evidence: 用户截图直接显示留白和分数拥挤；`.shell { max-width: 1180px }`、`.layout { grid-template-columns: 1.08fr 0.92fr }`、`join(" · ")`、无高度限制的 `.hist` 分别证明运行路径。
- Owner: 上述问题都由 sidecar 静态页面自己的 CSS、HTML 和两个渲染函数拥有，不需要修改 Electron 外壳尺寸。
- Scope and affected surfaces: 只影响作业批阅 iframe 的桌面/窄屏布局、总分表、配套分项表和历史任务卡。
- Uncertainty: 当前接口只返回最近 50 条且不返回历史总数；本计划可以约束 50 条内的界面增长，但不解决第 51 条之后的访问与分页。

## Design decision

作业批阅台改为“宽屏工作区 + 受控数据视口”：

1. 内页占满 iframe 提供的宽度，不再二次居中收窄。
2. 桌面两栏从“表单更宽”改为“结果更宽”，左栏承载输入，右栏承载状态、总分和历史。
3. 分数不再是用分隔点拼接的文本，而是结构化矩阵；轮次增加时只在矩阵内部横向滚动，不增加整页宽度，也不随意换行。
4. 历史任务保留卡片标题，列表本身使用有限高度和内部滚动；记录增加不再无限推长页面。
5. 保留当前紫色品牌、卡片、阴影、圆角、状态色、字号和按钮层级，不做换肤或视觉重写。

## Reuse

- 继续使用内页现有 `--card`、`--border`、`--fill`、`--muted`、`--brand-soft`、`--radius-md`、`--shadow` 和 `--mono`。
- 分数继续使用现有 `font-variant-numeric: tabular-nums` 和 `.var-chip` 三档方差状态。
- 总分/分项的滚动容器共享同一 `.score-table-scroll` 规则，不创建两套不同表格行为。
- 历史记录继续复用 `.hist-item`、`.pill` 和 active 状态，只给其父列表增加边界。
- Exemplar: 当前运行状态卡、进度条和历史 active 行，它们已经体现该页面的品牌和状态层级。

现有系统没有“可横向滚动的数据矩阵”所有者，因此允许在本页面新增一个局部 `.score-table-scroll` 组合；它只供总分表和分项表共同使用，不提升为全应用组件。

## Changes

### 1. `integrations/homework-variance/web/static/index.html`：释放宽屏空间

- Change:
  - `.shell` 改为 `width: 100%; max-width: none; margin: 0;`，保留现有 `24px 24px 48px` 内边距。
  - `.layout` 在宽屏使用 `grid-template-columns: minmax(480px, 0.9fr) minmax(560px, 1.1fr)`，让结果栏约占 55%。
  - 两栏最小宽度、20px 间距和 48px shell 横向内边距合计约 1108px，因此单栏断点从 960px 调整为 1120px；低于该宽度时保持 `grid-template-columns: 1fr`。
  - `.col-right` 保持普通文档流，不设 sticky，避免运行卡与历史卡总高度超过视口时产生不可达内容。
- Preserve:
  - 现有 header、卡片样式、表单字段宽度、24px 页面节奏和 20px 栏间距。
  - iframe 外层 `style.css`、圆角和边框，不修改 Electron 宿主。
- Verify:
  - 在用户截图对应的约 1640px iframe 宽度下，内容左右只保留 24px 内边距，不再各空约 230px。
  - 1120px 以下自动单栏，无页面级横向滚动。

### 2. `integrations/homework-variance/web/static/index.html`：把总分改成轮次矩阵

- Change:
  - 在 `table.score` 外增加 `.score-table-scroll`，设置 `overflow-x: auto`、`overscroll-behavior-inline: contain` 和 `scrollbar-gutter: stable`。
  - 表头由 `refreshJob()` 根据任务轮次生成：`答卷 | 第1次 | 第2次 | … | 均值 | 方差 | 明细`。
  - 答卷列宽 240px，并在滚动时 `position: sticky; left: 0`；保持卡片背景和右侧分隔线，防止数字从其下方穿过。
  - 每个轮次列最小宽度 58px，均值/方差列最小宽度 72px，明细入口最小宽度 76px；数值右对齐、等宽、`white-space: nowrap`。
  - 长答卷名最多显示两行，超出截断，并把完整名称放入原生 `title`。
  - 未完成轮次显示 `…`，明确缺失显示 `—`；两者不得用 0 替代。
  - 删除把多轮值拼成 `31 · 27 · ...` 的单元格呈现。
  - 依照配套功能计划，每份答卷的“查看分项”在该行之后插入一行全宽明细；明细内部复用 `.score-table-scroll`，表头为 `评分项/评价维度 | 满分 | 第1次 | … | 均值 | 方差 | 完整性`。
- Preserve:
  - 当前均值、总体方差计算定义和 `.var-chip` 颜色语义。
  - “运行中实时更新”的刷新节奏；UI 改造不能改变批阅状态机。
- Verify:
  - 1、3、5 轮在 1440px 以上无需横向滚动即可读取。
  - 20 轮时只有表格内部横向滚动，答卷列持续可见，卡片和页面不溢出。
  - 3 个长中文文件名不会挤压均值/方差，也不会出现随机断字。

### 3. `integrations/homework-variance/web/static/index.html`：限制历史记录高度

- Change:
  - 给历史卡增加局部类 `.history-card`，保持 `.card-h` 在滚动容器之外。
  - `.hist` 设置 `max-height: min(45vh, 520px)`、`overflow-y: auto`、`overscroll-behavior: contain` 和 `scrollbar-gutter: stable`。
  - 把静态 `JOBS` 改成带 id 的计数文本；`loadHistory()` 更新为 `N 条 · 最多 50`，让用户知道当前显示范围。
  - 每次重新渲染历史列表后，如果当前任务仍存在，使用 `scrollIntoView({ block: "nearest" })` 让 active 行保持可见，但不滚动整页。
  - 空历史保持现有居中空状态，不强制占满 45vh。
- Preserve:
  - 当前历史排序、active 背景、状态 pill、删除操作和后端最多 50 条的行为。
  - 页面本身仍可随左侧长表单正常纵向滚动。
- Verify:
  - 0 条时卡片紧凑；10 条和 50 条时卡片高度均不超过约 45vh/520px。
  - 滚动历史列表不会拖动整个批阅页面到不可预期位置。
  - 切换并刷新一个位于列表中部的任务后，active 行仍在历史视口内。

### 4. 配套测试与文档（由实现者在功能代码完成后执行）

- Change:
  - 在配套的作业批阅 UI/E2E 测试中加入宽屏、20 轮、长文件名、50 条历史和展开分项状态。
  - 验收后把最终断点、滚动规则和历史上限记录到 `docs/PROJECT_HANDBOOK.md` 与 `regression-checklist.md`。
  - 测试页面中的 URL、JWT、Cookie、文件名和分数全部使用合成占位数据；不得复用用户截图中的凭证文本。
- Preserve:
  - 本设计计划阶段不修改上述产品与设计文档。
- Verify:
  - 自动截图中没有真实凭证、用户路径或学生信息。

## Scope

- Inherit: 作业批阅台的运行总分表和配套功能计划新增的分项表，共享宽屏和矩阵规则。
- Verify: 新建任务长表单、评分标准分析的动态高度、运行日志展开、空历史、10 条历史、50 条历史、1/5/20 轮得分、超长答卷名。
- Exclude: 作业注入、能力训练助手、工作台其他内置页、全局主题同步、历史搜索、服务端分页、50 条以上的历史访问、评分解析与 Excel 生成逻辑。

## Validation

- Product: 创建或加载一个包含 3 份答卷、5 轮结果的合成任务；用户无需横向挤读即可比较总分，并可展开分项。
- Interface:
  - 视口：1024×768、1280×800、1440×900、用户截图对应的约 1640×760、1920×1080。
  - 数据：0/1/3/5/20 轮；短名与 60 字符中文文件名；0/10/50 条历史；0/5/20 个分项；正常、等待、缺失和高方差。
  - 断言：1120px 以下单栏；以上为约 45/55 两栏；页面无横向滚动；只有分数矩阵可横向滚动；历史只在卡片内纵向滚动。
- System: 总分和分项必须复用同一滚动矩阵规则；历史不得创建第二套卡片/状态 pill；外层 iframe 样式不因本计划改变。
- Repository:
  - `python -m pytest integrations/homework-variance/tests` → 作业批阅 Python 测试全部通过。
  - 配套隔离 Electron/UI E2E → 宽屏、20 轮与 50 条历史断言通过。
  - `npm run check`、`npm test`、`npm run test:e2e` → 无既有回归。
  - `git diff --check` → 无空白错误。

## Stop conditions

- Stop if 当前实现时 `integrations/homework-variance/web/static/index.html` 与本计划证据不再一致；先重做布局审计，不能覆盖其他模型的新结构。
- Stop if 分项展示不再采用配套功能计划的按答卷展开结构；重新确定矩阵所有者，不能同时保留两套分数布局。
- Stop if需要访问第 51 条及更早历史；这需要服务端分页/游标，是独立功能任务，不用无限增高列表绕过。
- Stop if 1120px 单栏断点导致目标设备的实际 iframe 内容区明显过窄或过早切栏；以真实 iframe viewport 测量修订断点，并记录证据。
- Stop if实现要求修改工作台全局主题或其他内置页；先单独确认扩展范围。

## Design documentation

- After acceptance and validation: 在 `docs/PROJECT_HANDBOOK.md` 的作业批阅方差行为中记录“内页占满 iframe、桌面 45/55 两栏、分数矩阵内部横向滚动、历史最多 50 条且列表内部滚动”；在 `regression-checklist.md` 增加 20 轮和 50 条历史的布局回归。
