# 作业批阅集成

这是个人工作台内置的 Polymas / 智慧树作业批阅（方差评测）工具。它保留原项目的 Python 批阅引擎；界面已原生迁入工作台（「作业批阅」视图），由 Electron 主进程按需启动本地 API 服务并由主进程代理调用，渲染层不接触端口/令牌；原独立网页与 iframe 形态已退役（2026-10-12 界面原生化）。

## 能做什么

- 对同一批作业执行多次独立 AI 批阅。
- 默认开启破缓存：每轮重新上传（新 fileId / 文件名），并在作答文本开头和末尾加入唯一标记；可在创建任务时取消勾选。
- 根据平台返回的评分产物计算均值和总体方差（除以 `n`）。
- 查看批阅进度、学生评分卡和历史任务；评分卡按轮次分列，点击“展开分项”可查看每个题目/评价维度的得分、满分、均值、方差和覆盖轮次。
- 批阅完成后，每份答卷结果行旁只有一个“下载报告”按钮，与批阅轮数无关；每份作业只保存一份可搜索 PDF，内容取该作业最早一次有效成功批阅。仍有原始轮次归档的历史任务会在首次下载时惰性生成并复用同一文件。
- 导出评分表 Excel；`评分表`同时包含总分、各题目/维度、满分、均值、总体方差、有效轮次和数据状态，`批阅明细`保留逐轮分项列。
- 自动从作业 URL、Cookie、JWT 解析 `instance_nid`、`agent_id`、`course_id` 和 `user_nid`。
- 可选地调用 Polymas OpenAI-compatible 网关回填空答案。
- 评分标准分析（第 4 部分）当前默认隐藏：上传评分标准来源文件后，仍可由模型识别为题卷或论文/报告——题卷生成“逐项评分”字段，论文/报告生成“维度评分”字段，并支持逐项人工核对、来源证据和分值确认；重新启用只需移除工作台 `index.html` 中 `#homework-variance-view` 内该段落（`#rubricSection`）的 `hidden` 属性。
- 已确认的评分标准会以 `analysis_id` 追溯并带入批阅任务（`use_rubric` 复选框默认不勾选，新建任务默认不带入），`sync-preview` 会展示截图对应的目标字段。平台远端写回接口需要先用脱敏协议夹具确认，当前不会猜测接口或自动写入。

平台题卷通常返回 `questionScores`，论文/报告通常返回 `dimensionScores`。引擎会统一规范化为 `score-breakdown.v1`：新任务把分项结果写入状态；旧任务查看明细或重新导出时会从 `runs/*.json` 归档按需回读，因此不会因为升级而要求重新批阅。分项 API 为 `GET /api/jobs/{job_id}/score-breakdown?file_index=0`，仅返回脱敏后的分数矩阵，不返回答案正文、JWT 或 Cookie。

批阅报告按 `grading-report.v1` 从同一归档读取题目/维度得分、平台评语和改进建议；不会合并不同轮次，也不包含作答正文或平台凭证。固定文件位于任务目录 `reports/report_<file_index>.pdf`，清单只保存状态、来源轮次和相对文件名。报告下载使用带 `X-Workbench-Token` 的 `POST /api/jobs/{job_id}/grading-reports/{file_index}/download`；旧任务缺少清单时会按首次下载惰性生成。总分存在但没有可识别题卷/论文结构的作业会显示不可用，不会补造报告内容。

批阅台在宽屏下使用可伸展的双栏布局；评分矩阵在自身容器内横向滚动，历史任务列表在视口相关高度内纵向滚动并保留最多 50 条记录，不会把整个工作台无限向下撑开。

## 在工作台中使用

1. 启动个人工作台，点击左侧「作业批阅」。
2. 首次进入时，主进程懒启动本地 Python 引擎服务（由工作台内置的可移植 Python 运行时执行，无需系统安装 Python）；它只监听 `127.0.0.1` 的动态端口，令牌只存在于主进程，界面数据与下载经 IPC 代理调用。
3. 在批阅台中填写作业 URL 和 Cookie（或 JWT，第 1 部分按 URL → Cookie → JWT 排列，二者至少填一）。
4. 上传答卷文件，创建并开始批阅。
5. 批阅完成后，可下载 Excel 评分表；也可在每份答卷的评分行旁单独下载该作业的一份批阅报告。

评分标准分析（第 4 部分）默认隐藏；需要启用时移除工作台 `index.html` 中该段落（`#homework-variance-view` 内 `#rubricSection`）的 `hidden` 属性，即可恢复“上传评分标准 → 分析 → 确认 → 带入任务”的流程，`use_rubric` 需手动勾选。

Python 解释器默认使用工作台内置的可移植 Python 运行时（`runtime/python`，随包分发，已含 `requirements.txt` 依赖与 OCR 组件）；内置运行时无法启动时依次回退 `PERSONAL_WORKBENCH_PYTHON` 指定的解释器与系统 `python.exe`/`python`/`py -3`。开发机为系统解释器安装依赖（可选）：

```powershell
python -m pip install -r integrations/homework-variance/requirements.txt
```

开发/排查时仍可用 `PERSONAL_WORKBENCH_PYTHON` 指向明确的 Python 可执行文件。

## 数据与凭证边界

- 运行数据保存在 Electron `userData/homework-variance`，包括任务配置、上传文件、状态文件、Excel 和每份作业的一份 PDF 报告；不写入代码目录。
- 评分标准分析保存在 `userData/homework-variance/analyses/<analysis_id>/`，只保存来源文件、抽取正文和结构化 rubric；分析请求本身不接收 JWT / Cookie。
- 平台 JWT / Cookie 由批阅台写入本机任务配置，仅用于该任务调用平台接口；不要提交到 Git。
- LLM 凭证不写入任务配置。引擎只读取环境变量 `POLY_LLM_API_KEY` 等，或用户数据目录下的 `homework-variance/secrets.json`。
- 仓库只保留 `secrets.example.json`，不包含真实 `secrets.json`。
- 批阅报告 PDF 生成需要 `requirements.txt` 中的 PyMuPDF 和系统可用的中文字体（Windows 推荐微软雅黑、宋体或黑体）；找不到字体时会报告生成失败并允许重试，不影响 Excel。评分标准 PDF/PPTX 正文抽取对扫描图片或不支持格式会明确提示转换/OCR，不会让模型凭空补写内容。
- 引擎 API 使用随机访问令牌且令牌只在主进程；没有令牌的 `/api/*` 请求返回 `401`。报告与评分表下载均由主进程在请求头携带令牌取回字节并经系统保存对话框落盘，令牌不进入 URL，也不进入渲染层。
- 应用退出时由主进程结束 Python 服务及其子进程。

定向验证：

```powershell
python -m pytest integrations/homework-variance/tests -q
node tests/homework-variance-score-breakdown.e2e.js
```

## 独立调试

源码副本仍可独立启动（API-only，无网页界面），默认端口为 `8765`：

```powershell
python integrations/homework-variance/web_server.py
```

工作台启动时会显式传入 `--host 127.0.0.1`、动态 `--port`、`--data-root` 和 `--auth-token`。独立调试不传令牌时保持兼容，但不应把服务暴露到局域网或公网。

## 打包说明

`package.json` 的 `extraResources` 会把集成引擎与依赖、内置 Python 运行时（`runtime/`）放到打包应用的 `resources/`（`web/` 目录已退役，不随包）。目标机器无需安装 Python：内置运行时由 `npm run runtime:build` 构建（产物 `runtime/python` 已 gitignore，随包分发，含 `requirements.txt` 依赖与 winocr OCR 组件；下载缓存不随包）。系统 Python 仅用于开发与 Python 单元测试。
