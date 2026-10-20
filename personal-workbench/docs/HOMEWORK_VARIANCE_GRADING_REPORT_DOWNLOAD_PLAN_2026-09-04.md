# 作业批阅报告单份下载修改计划

> 日期：2026-09-04
>
> 状态：已于 2026-09-23 完成代码实现与自动化验证；真实 Polymas 页面人工验收仍需有效登录态，本次未使用已失效的 URL、Cookie 或 JWT。
>
> 范围：`personal-workbench/integrations/homework-variance/`

## 1. 目标

在“作业批阅方差”的每一份作业结果旁增加且只增加一个“下载批阅报告”按钮。

- 一份上传作业对应一份可下载的 PDF 批阅报告。
- 同一份作业无论批阅 1 次、3 次还是更多次，页面都只显示一个报告按钮，也只维护一个报告文件。
- 报告包含平台实际返回的分项得分、评分理由/评语、综合评语和改进建议。
- 多轮得分的均值、方差仍由现有页面和 Excel 负责；报告正文不把多轮内容拼接成一份未经平台生成的“综合评语”。
- 新任务和仍保留原始轮次归档的历史任务均可下载。

## 2. 明确不做的内容

- 不为每一轮增加一个下载按钮。
- 不让用户在页面上选择“下载第几轮”。
- 不删除其他轮次的原始归档；它们仍用于方差计算、审计和故障恢复。
- 不从平台前端复制压缩后的实现代码，也不把平台在线脚本作为工作台运行时依赖。
- 不把 Cookie、JWT、答卷正文或原始平台响应返回给 renderer。
- 不改变已经完成的分项得分、Excel 和历史列表功能。

## 3. 已确认的证据

### 3.1 平台报告是浏览器临时生成的 PDF

对用户提供页面的公开前端资源进行了只读检查。报告详情组件会：

1. 根据批阅产物渲染报告 DOM；
2. 使用 `html2canvas` 将报告区域分段转为画布；
3. 使用 `jsPDF` 生成 A4 PDF；
4. 调用浏览器保存方法下载 `*.pdf`。

因此，当前平台任务响应中不存在一个稳定的“报告 PDF 下载地址”可供工作台直接转发。工作台应根据已有结构化批阅产物在本地生成内容等价、可搜索的 PDF，而不是抓取临时 DOM 或依赖有效登录态。

### 3.2 当前每轮归档已经保留报告所需数据

对本机 `userData/homework-variance/web_jobs/*/runs/*.json` 做了只读结构审计，只统计键名和类型，没有输出答卷内容、姓名、分数或凭证。现有 138 份归档分为两种稳定结构：

| 类型 | 数量（审计时） | 可用报告字段 |
|---|---:|---|
| 题卷 | 96 | `questionScores[]`、`totalScore`、`overallComment`、`improvementSuggestions[]` |
| 论文/报告 | 42 | `dimensionScores[]`、`totalScore`、`fullMark`、`comprehensiveComment`、`improvementSuggestions[]`、`wordCount` |

题卷分项还包含 `name`、`score`、`totalScore`、`comment`；论文/报告维度还包含 `evaluationDimension`、`dimensionScore`、`dimensionFullMark`、`evaluationDescription`、`scoreReason`。

现有引擎会为每次成功批阅保存完整原始任务产物，因此无需为了下载报告再次请求平台，也无需在下载时读取 Cookie/JWT。

### 3.3 当前缺口

- 引擎只生成总体 Excel 和 `summary.json`，没有“一份作业一份 PDF”的报告生成阶段。
- 侧车只有 Excel、分项矩阵和摘要下载接口，没有批阅报告接口。
- 结果行目前只有分项展开操作，没有单份报告下载操作。
- 历史任务虽然保留原始轮次归档，但没有从旧归档惰性生成报告的兼容路径。

## 4. 核心产品决策

### 4.1 “一份作业”的边界

一份作业对应批阅状态中的一个 `state.jobs[file_index]`，而不是整个批次，也不是其中某个 `run`。

如果一次批量上传 5 份作业，页面显示 5 行结果和 5 个报告按钮；每行始终只有一个按钮。

### 4.2 报告来源轮次

默认采用“最早的有效成功轮次”：

1. 按 `run_index` 从小到大检查；
2. 选择第一个状态成功、原始归档存在且报告字段可解析的轮次；
3. 如果第 1 轮失败或产物不完整，自动顺延到第 2、3……轮；
4. 选定后把 `source_run_index` 写入报告清单，后续重复下载仍使用同一轮；
5. 不因为后来增加批阅次数而静默改变已经选定的报告来源。

选择“最早有效轮次”可以保持结果稳定，也不会用本地算法伪造一份平台从未生成过的跨轮综合报告。

### 4.3 报告格式

第一版固定输出 PDF，信息结构与平台报告等价，但不追求逐像素复刻平台样式。

PDF 内容：

- 标题和作业文件名；
- 总分、满分、可用时的字数；
- 题卷：每题名称、得分/满分、题目评语；
- 论文/报告：每个评价维度、得分/满分、评分理由和维度说明；
- 综合评语；
- 改进建议；
- 报告来源轮次和生成时间放入页脚/文档元数据，避免干扰正文。

缺失得分显示“未返回”，不能转成 0 分；缺失章节直接省略或明确标注“平台未返回”，不能由工作台补写。

## 5. 目标数据契约

新增内部规范化契约 `grading-report.v1`：

```json
{
  "schema_version": "grading-report.v1",
  "report_type": "question_item | dimension",
  "source_run_index": 1,
  "assignment_name": "仅用于报告标题的安全文件名",
  "total_score": 82,
  "full_mark": 100,
  "word_count": null,
  "items": [
    {
      "id": "dimension:0",
      "name": "结构",
      "score": 34,
      "max_score": 40,
      "reason": "平台返回的评分理由",
      "description": "平台返回的维度说明"
    }
  ],
  "overall_comment": "平台返回的综合评语",
  "improvement_suggestions": ["平台返回的建议"]
}
```

约束：

- 只接受有限数值和字符串/字符串数组；保留 `null`，拒绝把字符串分数强转为 0。
- 所有富文本在进入 PDF 模板前转义，不执行平台返回的 HTML/脚本。
- 不包含作答正文、文件上传地址、`task_id`、Authorization、Cookie 或 JWT。
- API 只暴露“报告是否可用”和 PDF 文件，不暴露上述完整 JSON。

## 6. 实施设计

### 阶段 A：报告解析与轮次选择

新增聚焦模块 `integrations/homework-variance/grading_report.py`：

- `extract_grading_report(task_payload)`：分别解析题卷和论文/报告字段，输出 `grading-report.v1`。
- `is_renderable_report(payload)`：至少要求有效总分或一个有效分项，并且存在可识别报告类型。
- `select_report_source(job, runs_dir)`：按“最早有效成功轮次”选择来源；优先使用已登记的 `source_run_index`，历史任务再读取对应轮次归档。
- `safe_report_basename(filename, file_index)`：生成安全、稳定的内部文件名和下载展示名。

验证：纯函数测试覆盖两类平台结构、空分数、缺少评语、畸形数组、失败轮次顺延和稳定选取。

### 阶段 B：每份作业只生成一个 PDF

使用现有依赖 PyMuPDF 生成文本型 A4 PDF，不引入远程 CDN 或平台脚本。

- 新任务在现有 `cmd_report()` 完成 Excel 后，为每个 `state.jobs[file_index]` 生成一次报告。
- 内部固定保存到任务目录的 `reports/report_<file_index>.pdf`，不会按轮次建立多个 PDF。
- 先写同目录临时文件，校验 PDF 可打开后再原子替换目标文件，避免中断留下半文件。
- 写入 `reports/manifest.json`，记录 `file_index`、`source_run_index`、schema、状态、相对文件名和生成时间；不记录绝对路径或报告正文。
- 单份报告生成失败不破坏已经完成的 Excel；在 manifest 和页面中显示明确失败原因。
- 历史任务没有 manifest 时，下载操作只惰性生成该作业的一个固定 PDF，之后复用同一路径。

PyMuPDF 中文字体是实施前置门槛：先用合成中文夹具验证渲染和文本抽取。若当前环境无法正确嵌入中文字体，停止该阶段并解决字体许可/打包问题，不交付乱码 PDF。

### 阶段 C：受保护的下载接口

在 `web_server.py` 增加固定接口：

```text
POST /api/jobs/{job_id}/grading-reports/{file_index}/download
```

行为：

- 继续使用现有 `X-Workbench-Token`，前端通过 `apiFetch` 发起请求，不把 token 放入报告 URL。
- 校验 `job_id`、非负 `file_index`、任务归属和 manifest。
- 新任务直接返回已生成 PDF；旧任务缺少 PDF 时先执行一次幂等惰性生成。
- 返回 `application/pdf` 和安全的 UTF-8 `Content-Disposition` 文件名。
- 报告不存在时返回可区分的 404/409 业务错误，不能以空 PDF 或 Excel 冒充成功。
- 所有解析后的路径必须仍位于该任务的 `reports/` 目录，拒绝绝对路径、`..`、同名前缀目录和符号链接越界。
- 同一作业并发点击使用任务内锁或原子文件规则，只产生一个有效目标文件。

在任务状态/摘要中仅增加：

```json
{
  "report_available": true,
  "report_status": "ready | unavailable | error",
  "report_source_run_index": 1
}
```

不返回内部磁盘路径或报告正文。

### 阶段 D：结果行增加唯一按钮

在现有每份作业结果行的操作区增加一个按钮：

```text
[展开分项] [下载批阅报告]
```

UI 约束：

- 按钮由作业行生成，绝不能在每个轮次单元格或分项明细内生成。
- `times=1`、`times=3`、`times=10` 时，同一作业都只有一个报告按钮。
- 按钮数量必须始终等于当前批次的作业行数量，而不是“作业数 × 批阅次数”。
- 报告未准备好时禁用并说明原因；下载时显示“准备中…”并防止重复点击；失败后恢复可重试状态并显示 toast。
- 使用 `fetch → Blob → object URL → download`，下载结束后立即 `URL.revokeObjectURL()`。
- `aria-label` 包含安全显示的作业名；键盘焦点、禁用态和现有主题保持一致。
- 不增加报告列表、轮次下拉框、报告预览弹窗或其他未请求入口。

### 阶段 E：历史任务兼容

- 新格式任务优先读取 manifest 和固定 PDF。
- 旧任务从 `runs/<level>_run<n>.json` 读取第一个有效报告来源，并生成一个固定 PDF。
- 旧归档不存在、损坏或只有总分时，按钮显示不可用原因；不能伪造评语和建议。
- 删除历史任务沿用现有任务目录删除流程，报告随所属任务目录一起处理，不新增跨目录孤儿文件。

## 7. 预计修改文件

| 文件 | 修改内容 |
|---|---|
| `integrations/homework-variance/grading_report.py` | 新增报告解析、轮次选择、PDF 生成和 manifest |
| `integrations/homework-variance/polymas_grade_engine.py` | 在最终报表阶段为每份作业生成一个报告，并把可用状态写入摘要 |
| `integrations/homework-variance/web_server.py` | 增加受保护的单份报告下载接口和历史任务惰性兼容 |
| `integrations/homework-variance/web/static/index.html` | 每份作业结果行增加唯一下载按钮及状态交互 |
| `integrations/homework-variance/requirements.txt` | 明确 PyMuPDF 同时承担 PDF 报告生成依赖 |
| `integrations/homework-variance/tests/test_grading_report.py` | 解析、选择、PDF 和单文件规则测试 |
| `integrations/homework-variance/tests/test_grading_report_api.py` | 鉴权、下载、路径边界和旧归档测试 |
| `tests/homework-variance-score-breakdown.e2e.js` 或独立报告 E2E | 按钮数量、单次下载、历史任务和错误态 |
| `integrations/homework-variance/README.md` | 使用方法、来源轮次规则和数据边界 |
| `docs/PROJECT_HANDBOOK.md`、`regression-checklist.md` | 架构、数据流、变更记录和人工验收项 |

## 8. 测试闭环

### 8.1 纯函数与 PDF

- 题卷报告映射 `questionScores[].comment`。
- 论文/报告映射 `dimensionScores[].scoreReason/evaluationDescription`。
- `dimensionScore=null` 显示“未返回”，不变成 0。
- 第 1 轮失败、第 2 轮成功时只选择第 2 轮。
- 多轮都成功时固定选择最早有效轮次。
- 生成 PDF 可被 PyMuPDF 重新打开，页数大于 0，文本包含合成夹具中的中文标题、分项和建议。
- 一份作业无论有多少轮，内部 `reports/` 只有一个对应 PDF。

### 8.2 API 与安全

- 无 token 返回 401；错误 token 返回 401。
- 非法 job id、越界/负数 file index、路径穿越和符号链接越界被拒绝。
- 返回类型为 `application/pdf`，文件名经过清洗且支持中文。
- PDF、API JSON、日志和 manifest 均不出现合成 Cookie/JWT/Authorization 标记。
- 重复请求复用同一 `source_run_index` 和目标文件，不新增 `_run2.pdf` 等文件。
- 历史归档可惰性生成；归档缺失时得到明确错误而不是 500 堆栈。

### 8.3 Electron/UI E2E

使用 loopback fixture，不访问真实平台：

- 2 份作业、每份 5 轮时，结果表恰好有 2 个“下载批阅报告”按钮。
- 按钮位于作业结果行，展开分项后不会再出现额外报告按钮。
- 点击后只发出一次受 token 保护的报告请求，并得到 PDF 下载。
- 下载中的重复点击被抑制；失败 toast 后可重试。
- 旧历史任务仍显示一个按钮并能下载。
- 页面无 console error/pageerror，宽屏和窄屏布局不回退。

### 8.4 交付命令

```powershell
python -m py_compile integrations/homework-variance/grading_report.py integrations/homework-variance/polymas_grade_engine.py integrations/homework-variance/web_server.py
python -m pytest integrations/homework-variance/tests -q
node --test tests/homework-variance-integration-contract.test.js
node tests/homework-variance-score-breakdown.e2e.js
npm run check
npm run test:all
git diff --check
git status --short
```

如果完整测试仍存在本任务开始前的无关失败，必须记录前后基线并证明本功能没有新增失败，不能把既有失败误报为本功能通过。

## 9. 验收标准

- [x] 每份作业结果行只有一个“下载批阅报告”按钮。
- [x] 改变批阅次数不会改变该行按钮数量。
- [x] 每份作业只生成/维护一个内部 PDF。
- [x] 报告来源轮次按“最早有效成功轮次”稳定选择并可审计。
- [x] 题卷报告包含每题得分和评语。
- [x] 论文/报告包含每个维度得分、评分理由、综合评语和改进建议。
- [x] 历史任务在原始归档仍存在时无需重新批阅即可下载。
- [x] 下载不依赖当前平台登录态，也不向 renderer 暴露 Cookie/JWT。
- [x] 不可用、生成失败和字体异常都有明确提示，不生成空白/乱码 PDF。
- [x] 现有 Excel、分项明细、均值/方差和历史滚动功能全部保持通过。

## 10. 实施停止条件

出现以下任一情况时停止编码并先补证据：

- 实际平台产物出现第三种无法映射的报告结构；
- PyMuPDF 无法稳定渲染和嵌入中文字体；
- 原始归档缺少报告字段，必须依赖新的平台接口；
- 产品决定要下载“最接近均值的一轮”或跨轮综合报告，而不是本计划的“最早有效轮次”；
- 要求像素级复刻平台报告，而不是内容等价的工作台 PDF。

## 11. 实施记录

- 每份作业结果行增加唯一“下载报告”按钮；无论批阅几轮，固定报告文件与按钮数都不增加。
- 使用平台返回的题卷/维度结构生成可搜索 PDF；按最早有效成功轮次固定来源，报告不拼接多轮内容。旧任务首次下载时惰性生成；无可识别分项结构时明确不可用。
- 报告接口复用侧车令牌，下载请求不把令牌放入 URL；PDF 仅从任务 `reports/` 目录提供。报告白名单字段不含作答正文、Cookie、JWT 或 Authorization。
- 验证：`npm run check`、`npm run test:all`、作业批阅 Python 测试、`py_compile`、`node tests/homework-variance-score-breakdown.e2e.js`、`git diff --check` 均通过。全量 Node 测试 497 项通过、1 项既有跳过；扩展测试 8 项通过；Electron E2E 全链通过。Python 测试中 2 项 Windows 符号链接用例因当前环境权限跳过，其余通过。仅见既有 Node/Electron deprecation warnings。
- 留待用户：在仍登录的真实 Polymas 页面做一次人工外观/下载验收；该验收不阻塞离线功能交付，也未复用已失效凭证。
