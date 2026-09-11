# 作业批阅分项得分展示与评分表修复计划

> 文档日期：2026-09-03
>
> 适用分支：`codex/personal-workbench-redesign`
>
> 起草基线：`HEAD=122c350`，工作区已有其他未提交重构
>
> 文档性质：实施计划；本文件不代表功能已经完成
>
> 当前状态：待确认后实施，本阶段不修改业务代码

## 0. 执行约束

1. 开始实现前重新读取 `AGENTS.md`、`docs/PROJECT_HANDBOOK.md`、`README.md`、`regression-checklist.md`、本计划，以及作业批阅模块的当前 diff。
2. 当前工作区存在其他模型留下的未提交修改。不得执行 `reset`、`checkout`、`clean`，不得覆盖或顺手整理无关文件。
3. 一次只完成一个里程碑；每个里程碑先补可复现测试，再做最小实现。
4. 测试夹具只使用合成的姓名、维度、分数和任务编号。不得复制真实答卷、学生姓名、Cookie、JWT、API key、任务路径或完整平台响应。
5. 不猜测平台未见过的字段。若真实响应不符合本计划记录的两种结构，先做脱敏的键名/类型采样，再更新解析契约。
6. 本轮只解决“分项得分的采集、展示与导出”。不改评分规则、不重新分配分数、不修改平台远端配置。

## 1. 用户问题与目标

当前有两个直接问题：

- 工作台“各答卷得分（实时）”只显示每轮总分、总分均值和总分方差，看不到每道题或每个评价维度的得分。
- 下载评分表时，题卷类型可以看到评分项，论文/报告等非题卷类型只有总分，看不到各维度得分。

目标是建立同一条可靠链路：

```text
平台评分产物
  -> 题卷/论文统一解析
  -> 每轮标准化分项得分
  -> 任务状态持久化或旧任务按需重建
  -> 页面按答卷展开查看
  -> Excel 同结构导出
```

完成后，用户既能在工作台里核对分项得分，也能在下载的 Excel 中看到相同的题目/维度、满分、各轮得分、均值和方差。

## 2. 已确认的现状证据

### 2.1 平台存在两种评分产物

当前 `polymas_grade_engine.py` 的 `extract_scores()` 只读取：

```text
totalScore
overallComment
questionScores[]:
  name
  score
  totalScore
```

这正好覆盖题卷类型，因此题卷分项得分能够进入 `run["items"]`，并继续进入 Excel。

对本机既有运行产物进行了只读、仅键名和类型的结构审计，没有读取或输出答卷正文、姓名、分数和凭证。论文/报告产物使用的是另一套结构：

```text
totalScore
fullMark
comprehensiveComment
dimensionScores[]:
  evaluationDimension
  dimensionScore
  dimensionFullMark
  evaluationDescription
  scoreReason
```

其中 `dimensionScore` 可能为 `null`。所有分项均为数值的样本中，维度得分之和与总分一致；这说明维度分确实存在，不能用总分或 rubric 权重重新推算，同时空值也不能当成 0 分。

### 2.2 论文分项在解析阶段被丢失

`extract_scores()` 当前只检查 `questionScores`，不检查 `dimensionScores`。因此论文产物虽然包含维度分，保存到 `state.json` 时仍会得到：

```json
{
  "total_score": 88,
  "items": {},
  "max_items": {}
}
```

这是论文 Excel 只有总分的首要根因。

### 2.3 Excel 导出依赖 `run.items`

`cmd_report()` 通过 `discover_dims()` 遍历每轮的 `run["items"]` 来发现评分项，再生成“评分表”和“批阅明细”工作表。论文的 `items` 为空时，导出器只能生成“总分”行。

导出器本身已经具备按多轮计算均值和总体方差的基础，不需要重写整套 Excel，只需让它消费统一的分项契约，并补充满分与缺失状态。

### 2.4 页面和任务 API 也只传总分

- `cmd_status()` 的 `jobs` 只返回每轮 `total_score`。
- `GET /api/jobs/{job_id}` 的兜底状态同样只返回总分数组。
- `web/static/index.html` 的表格固定为“答卷 / 各轮总分 / 均值 / 方差”。

因此，即使题卷分项已经保存在状态文件里，当前页面仍看不到它们。这是独立于论文解析问题的第二处缺口。

## 3. 产品方案

### 3.1 统一术语

界面统一使用“评分部分”作为上位概念：

- 题卷：显示为“评分项/题目”。
- 论文、报告等非题卷：显示为“评价维度”。
- 平台只返回总分：显示“平台本轮未返回分项得分”，不得按 rubric 比例拆分或伪造分项。

### 3.2 页面交互

保留现有总分表作为快速总览，每份答卷增加“查看分项（N）”入口。展开后显示该答卷的明细表：

| 评分项/评价维度 | 满分 | 第 1 次 | 第 2 次 | … | 均值 | 方差 | 完整性 |
|---|---:|---:|---:|---:|---:|---:|---|
| 示例维度 A | 20 | 18 | 17 | … | 17.50 | 0.25 | 2/2 |

交互规则：

1. 总分继续实时刷新；分项数据在用户展开某份答卷时按需加载，避免每次轮询传输全部答卷的全部维度。
2. 已完成轮次立即出现在明细中；尚未完成显示“等待批阅”。
3. 平台返回 `null` 或缺失分数时显示“未返回”，不显示 0；均值和方差只使用有效数值，并同时显示有效轮次，例如 `2/3`。
4. 若所有分项均为数值但分项合计与平台总分不一致，保留双方原值并显示“合计不一致”警告，不能自动改分。
5. 评分部分的顺序优先使用已确认 rubric 的顺序；没有 rubric 时使用平台首次返回顺序。只做去首尾空白的精确名称匹配，首版不做模糊匹配。
6. 平台返回同名评分部分时不得相互覆盖；按出现顺序生成稳定内部编号，显示名可追加“（2）”。
7. 首版不新增长篇评分理由、综合评语和改进建议的展示，以免把“看分项得分”扩展成新的报告阅读器。

### 3.3 Excel 结果

“评分表”工作表保持当前按答卷分组的结构，但统一输出：

- 第一行：总分。
- 后续行：题卷的评分项，或论文/报告的评价维度。
- 新增“满分”列。
- 每个评分部分均包含各轮得分、均值、总体方差和有效轮次。
- 缺失得分写空单元格，不写 0。
- 合计不一致或平台未返回分项时，在“数据状态”列及“说明”工作表记录明确提示。

“批阅明细”工作表继续保持“一次批阅一行”，但列集合改由统一分项契约生成，使 `dimensionScores` 与 `questionScores` 都能成为独立列。题卷当前可见的分项不得回退或改变分数。

## 4. 目标数据契约

### 4.1 解析器输出

`extract_scores()` 升级后保留现有字段，并新增版本化的标准化字段：

```json
{
  "schema_version": "score-breakdown.v1",
  "score_mode": "dimension",
  "total": 88,
  "full_mark": 100,
  "items": {
    "示例维度 A": 18
  },
  "max_items": {
    "示例维度 A": 20
  },
  "breakdown": [
    {
      "id": "dimension:0",
      "name": "示例维度 A",
      "score": 18,
      "max_score": 20,
      "source_index": 0
    }
  ],
  "overall_comment": null,
  "warnings": []
}
```

设计原则：

- `score_mode` 取 `question_item`、`dimension` 或 `total_only`。
- `breakdown` 是页面和新版 Excel 的权威来源，保留顺序和同名项。
- `items`、`max_items` 暂时保留，兼容现有状态、导出逻辑和测试；新逻辑不再依赖它们表达重复名称。
- 题卷映射：`name`、`score`、`totalScore`。
- 论文映射：`evaluationDimension`、`dimensionScore`、`dimensionFullMark`。
- 只接受有限数值；`null` 保持为空。不得用 `Number(value) || 0` 一类逻辑吞掉缺失值。
- 平台已给总分时以平台总分为准。只有平台总分缺失、存在分项且所有分项得分均有效时，才允许求和作为派生总分。
- 不把原始平台任务、答卷正文、评分理由或凭证放进页面 API。

### 4.2 每轮状态

未来新任务的每个 `run` 增加：

```json
{
  "score_schema_version": "score-breakdown.v1",
  "score_mode": "dimension",
  "total_score": 88,
  "full_mark": 100,
  "score_breakdown": [],
  "score_warnings": []
}
```

现有 `items` 和 `max_items` 继续写入，避免破坏旧代码。状态升级是增量的，不对用户数据做一次性破坏性迁移。

### 4.3 聚合规则

新增纯函数把同一答卷的多轮 `score_breakdown` 聚合为：

```json
{
  "file_index": 0,
  "score_mode": "dimension",
  "totals": [88, 86, null],
  "parts": [
    {
      "id": "dimension:0",
      "name": "示例维度 A",
      "max_score": 20,
      "scores": [18, 17, null],
      "mean": 17.5,
      "variance": 0.25,
      "valid_runs": 2,
      "expected_runs": 3
    }
  ],
  "warnings": []
}
```

均值与方差沿用当前定义：总体方差，除以 `n`。`n` 是有效数值个数；界面和 Excel 必须同时显示有效轮次，避免缺失数据被误解为完整样本。

## 5. API 方案

### 5.1 保持轮询轻量

现有 `GET /api/jobs/{job_id}` 继续返回总分进度，只为每份答卷补一个不含路径的 `file_index` 和可用分项数量，不直接塞入所有分项矩阵。

### 5.2 按需获取一份答卷的分项

新增受现有本地令牌保护的只读接口：

```text
GET /api/jobs/{job_id}/score-breakdown?file_index=0
```

接口只返回：

- 答卷显示标签或脱敏内部索引；
- 各轮总分；
- 评分部分名称、满分、各轮分数、均值、方差、有效轮次；
- 数据完整性警告。

接口不得返回：

- JWT、Cookie、Authorization；
- 本机绝对路径；
- 原始 `task`/`artifacts`；
- 答卷正文；
- 平台任务 ID；
- 评分理由和综合评语。

`job_id` 继续使用现有白名单校验，`file_index` 必须是范围内整数，不接受文件名或路径参数。

## 6. 历史任务兼容与重新导出

既有论文任务的 `state.json` 可能已经把 `dimensionScores` 丢掉，但每轮归档 JSON 中仍保存了原始平台产物。因此计划提供非破坏性兼容：

1. 新任务直接从 `run.score_breakdown` 读取。
2. 旧任务若 `score_breakdown` 缺失，则按需读取该任务目录内受边界约束的 `runs/*.json`，使用新版纯解析器在内存中重建。
3. 不修改原始归档 JSON，不重新请求平台，也不重新批阅。
4. 历史任务页面增加“生成新版分项评分表”。新版文件使用独立文件名，例如 `评分表_<job_id>_分项.xlsx`，保留旧 Excel。
5. 若原始运行文件已缺失或损坏，明确提示“历史数据不足，无法恢复分项”，不得根据总分和 rubric 反推。

## 7. 分阶段实施

### 里程碑 A：固定双格式解析契约

涉及文件：

- `integrations/homework-variance/polymas_grade_engine.py`
- `integrations/homework-variance/tests/test_grade_engine_pure.py`

工作内容：

1. 用合成数据建立 `questionScores` 和 `dimensionScores` 两类夹具。
2. 扩展 `extract_scores()`，产出 `score-breakdown.v1`。
3. 保留旧 `items/max_items` 兼容字段。
4. 覆盖空值、重复名称、缺少总分、总分不一致、仅总分等边界。

退出条件：题卷原有测试全部通过；论文维度名称、得分、满分、顺序和空值均被准确保留。

### 里程碑 B：状态与聚合纯函数

涉及文件：

- `integrations/homework-variance/polymas_grade_engine.py`
- 新增或扩展 Python 纯函数测试

工作内容：

1. 每轮保存 `score_mode/full_mark/score_breakdown/score_warnings`。
2. 实现跨轮聚合，不把缺失分数当成 0。
3. 实现 rubric 顺序优先、平台顺序回退和精确名称对齐。
4. 实现旧 `items/max_items` 与旧运行归档的只读适配。

退出条件：同一合成答卷的题卷/论文多轮均值、总体方差、有效轮次和警告可由纯函数稳定复现。

### 里程碑 C：只读明细 API

涉及文件：

- `integrations/homework-variance/web_server.py`
- 新增 `integrations/homework-variance/tests/test_score_breakdown_api.py`

工作内容：

1. 新增按 `file_index` 获取分项的只读接口。
2. 保持现有轮询响应轻量。
3. 兼容运行中、新完成、重启恢复和历史任务。
4. 验证令牌、任务编号、索引边界和返回字段白名单。

退出条件：无令牌返回 401；越界索引被拒绝；合法请求只返回分数契约，不包含原始产物、正文、路径或凭证。

### 里程碑 D：页面展开明细

涉及文件：

- `integrations/homework-variance/web/static/index.html`
- 对应的隔离 UI/E2E 测试

工作内容：

1. 在现有总分行增加“查看分项”。
2. 实现加载、空数据、部分缺失、成功和错误状态。
3. 题卷显示“评分项”，论文显示“评价维度”。
4. 展示各轮分数、满分、均值、方差、有效轮次和一致性警告。
5. 切换历史任务时清理旧展开状态，避免不同任务数据串位。

退出条件：无需下载 Excel 即可看到题卷和论文的每个评分部分；切换任务、轮询刷新和缺失值均不会显示旧数据或假 0 分。

### 里程碑 E：Excel 双类型一致导出

涉及文件：

- `integrations/homework-variance/polymas_grade_engine.py`
- 新增 `integrations/homework-variance/tests/test_score_breakdown_excel.py`

工作内容：

1. “评分表”从统一分项契约生成题卷评分项或论文评价维度。
2. 新增满分、有效轮次和数据状态。
3. “批阅明细”补齐论文维度列。
4. 增加历史任务“生成新版分项评分表”，保留旧文件。
5. 使用临时目录和 `openpyxl` 读取生成文件进行断言，不靠人工打开截图验收。

退出条件：相同合成输入在页面 API、评分表和批阅明细中的名称、满分、每轮得分、均值、方差完全一致；题卷现有导出无回退。

### 里程碑 F：文档、全量回归与真实平台验收

涉及文件：

- `integrations/homework-variance/README.md`
- `docs/PROJECT_HANDBOOK.md`
- `regression-checklist.md`
- 必要时 `package.json`（只增加可复现的 Python 测试入口）

工作内容：

1. 更新数据契约、历史任务兼容和用户操作说明。
2. 增加题卷/论文分项显示与导出回归条目。
3. 在隔离数据目录完成自动化，再用各一个真实题卷和真实论文任务做人工对账。

退出条件：自动化、隐私检查、真实题卷和真实论文四类证据齐全后，才可标记功能完成。

## 8. 测试闭环

### 8.1 Python 纯函数测试

至少覆盖：

- 题卷 `questionScores` 现有行为不变。
- 论文 `dimensionScores` 正确映射名称、得分和满分。
- artifact 中的 JSON 对象与 JSON 字符串两种形式。
- `dimensionScore=null` 保持缺失，不转为 0。
- 同名维度不相互覆盖。
- 总分存在时不被分项和覆盖。
- 总分缺失且全部分项有效时可派生；存在缺失分项时不生成伪总分。
- 分项合计与总分不一致时只产生警告。
- 跨轮均值、总体方差和有效轮次正确。
- 旧 `items/max_items` 状态可适配。

### 8.2 API 测试

至少覆盖：

- 无令牌 401、错误令牌 401、合法令牌 200。
- 非法 `job_id`、负数/非整数/越界 `file_index` 被拒绝。
- 运行中只返回已完成轮次。
- 题卷、论文、总分-only、部分缺失四种响应。
- 历史运行归档可按需重建。
- JSON 响应不包含 `auth`、`cookie`、`jwt`、`Authorization`、绝对路径、原始答卷内容或平台任务 ID。

### 8.3 Excel 测试

使用临时任务目录生成并用 `openpyxl` 重新打开：

- 论文每个 `evaluationDimension` 都出现在“评分表”。
- `dimensionFullMark` 出现在满分列。
- `dimensionScore` 出现在对应轮次。
- “批阅明细”包含论文维度列。
- 空分数对应空单元格，不是 0。
- 均值、总体方差和有效轮次符合输入。
- 题卷原有评分项继续存在。
- 历史新版导出不会覆盖旧 Excel。

### 8.4 UI/E2E 测试

使用隔离 `userData`、本地回环 sidecar 和合成状态，不访问真实平台：

1. 打开“作业批阅方差”。
2. 选择合成论文任务。
3. 展开某份答卷，确认评价维度、满分和各轮分数可见。
4. 确认 `null` 显示“未返回”。
5. 切换题卷任务，确认标签和分项正确且没有论文数据残留。
6. 切回总分-only 任务，确认有明确空状态而不是空白表或假分数。
7. 触发历史“生成新版分项评分表”，确认原文件仍存在，新文件可下载。

### 8.5 交付前命令

```powershell
python -m py_compile integrations/homework-variance/web_server.py integrations/homework-variance/polymas_grade_engine.py
python -m pytest integrations/homework-variance/tests
npm run check
npm test
npm run test:e2e
git diff --check
git status --short
```

发布候选还必须运行 `npm run test:all`。若 Python 测试尚未纳入 npm 脚本，实施阶段应补一个明确的 `test:homework-variance` 入口，而不是依赖开发者记忆。

## 9. 真实平台人工验收

准备一个题卷任务和一个论文/报告任务，各执行至少两轮。验收只记录脱敏结果：

1. 页面总分与平台总分一致。
2. 题卷页面能看到全部评分项；论文页面能看到全部评价维度。
3. 每轮分项得分与平台原始评分结果逐项一致。
4. 分项合计与总分一致时不报警；不一致时只提示，不改分。
5. 下载 Excel 的“评分表”和“批阅明细”均包含论文维度。
6. 页面、Excel 与平台三方的名称、满分、每轮得分一致。
7. 对一个既有论文历史任务生成新版分项评分表，无需重新批阅，旧 Excel 保留。
8. 浏览器开发者工具与返回 JSON 中没有 Cookie、JWT、Authorization、答卷正文和本机路径。

## 10. 完成标准

以下条件必须全部满足：

- [ ] 题卷和论文/报告都能在页面查看各部分得分。
- [ ] 论文/报告下载的 Excel 包含全部评价维度及各轮得分。
- [ ] 题卷现有分项展示和导出没有回退。
- [ ] 缺失分数不被转换成 0。
- [ ] 页面与 Excel 使用同一聚合逻辑，均值和总体方差一致。
- [ ] 总分与分项不一致时可见告警，但不自动改分。
- [ ] 有原始运行归档的既有论文任务可以非破坏性重新导出。
- [ ] 明细 API 保持本地令牌、编号、索引和字段白名单边界。
- [ ] 自动化测试使用合成数据，不含任何用户凭证或答卷内容。
- [ ] Python、Node、Electron E2E、`git diff --check` 全部通过。
- [ ] 真实题卷和真实论文各完成一次脱敏人工对账。

## 11. 明确不做

- 不修改平台评分标准或远端任务。
- 不根据 rubric 权重拆分总分。
- 不把缺失维度当作 0 分。
- 不重新批阅历史任务来补数据。
- 不在首版增加评分理由、综合评语、改进建议阅读器。
- 不重写 FastAPI sidecar、Electron 壳或整个静态页面。
- 不借本功能清理现有未提交重构。

## 12. 预计文件影响范围

实施时预计只涉及：

```text
integrations/homework-variance/polymas_grade_engine.py
integrations/homework-variance/web_server.py
integrations/homework-variance/web/static/index.html
integrations/homework-variance/tests/test_grade_engine_pure.py
integrations/homework-variance/tests/test_score_breakdown_api.py       # 新增
integrations/homework-variance/tests/test_score_breakdown_excel.py     # 新增
tests/homework-variance-score-breakdown.e2e.js                         # 视测试架构新增
integrations/homework-variance/README.md
docs/PROJECT_HANDBOOK.md
regression-checklist.md
package.json                                                           # 仅在补测试入口时
```

若实现过程中必须修改此列表之外的业务文件，应先说明原因和风险，不得静默扩大范围。
