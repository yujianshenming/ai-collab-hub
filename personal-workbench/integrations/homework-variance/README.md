# 作业批阅方差集成

这是个人工作台内置的 Polymas / 智慧树作业批阅方差工具。它保留原项目的 Python 批阅引擎和 FastAPI 页面，由 Electron 主进程按需启动本地服务，再通过 iframe 放进工作台。

## 能做什么

- 对同一批作业执行多次独立 AI 批阅。
- 默认开启破缓存：每轮重新上传（新 fileId / 文件名），并在作答文本开头和末尾加入唯一标记；可在创建任务时取消勾选。
- 根据平台返回的评分产物计算均值和总体方差（除以 `n`）。
- 查看批阅进度、学生评分卡和历史任务；评分卡按轮次分列，点击“展开分项”可查看每个题目/评价维度的得分、满分、均值、方差和覆盖轮次。
- 导出评分表 Excel；`评分表`同时包含总分、各题目/维度、满分、均值、总体方差、有效轮次和数据状态，`批阅明细`保留逐轮分项列。
- 自动从作业 URL、JWT、Cookie 解析 `instance_nid`、`agent_id`、`course_id` 和 `user_nid`。
- 可选地调用 Polymas OpenAI-compatible 网关回填空答案。
- 上传评分标准来源文件后，先由模型识别为题卷或论文/报告：题卷生成“逐项评分”字段，论文/报告生成“维度评分”字段；页面支持逐项人工核对、来源证据和分值确认。
- 已确认的评分标准会以 `analysis_id` 追溯并带入批阅任务，`sync-preview` 会展示截图对应的目标字段。平台远端写回接口需要先用脱敏协议夹具确认，当前不会猜测接口或自动写入。

平台题卷通常返回 `questionScores`，论文/报告通常返回 `dimensionScores`。引擎会统一规范化为 `score-breakdown.v1`：新任务把分项结果写入状态；旧任务查看明细或重新导出时会从 `runs/*.json` 归档按需回读，因此不会因为升级而要求重新批阅。分项 API 为 `GET /api/jobs/{job_id}/score-breakdown?file_index=0`，仅返回脱敏后的分数矩阵，不返回答案正文、JWT 或 Cookie。

批阅台在宽屏下使用可伸展的双栏布局；评分矩阵在自身容器内横向滚动，历史任务列表在视口相关高度内纵向滚动并保留最多 50 条记录，不会把整个工作台无限向下撑开。

## 在工作台中使用

1. 启动个人工作台，点击左侧「作业批阅方差」。
2. 首次进入时，工作台懒启动本地 Python 服务；它只监听 `127.0.0.1` 的动态端口。
3. 在批阅台中填写作业 URL、JWT / Cookie；另选一份评分标准来源文件，点击“分析评分标准”。
4. 在预览区核对类型、条目、分值和来源证据，点击“确认评分标准”，再上传答卷文件并创建任务。
5. 批阅完成后，在工具内下载 Excel 评分表。

Python 解释器默认按 `python.exe`、`python`、`py -3` 顺序查找。依赖安装：

```powershell
python -m pip install -r integrations/homework-variance/requirements.txt
```

也可以设置 `PERSONAL_WORKBENCH_PYTHON` 指向明确的 Python 可执行文件。

## 数据与凭证边界

- 运行数据保存在 Electron `userData/homework-variance`，包括任务配置、上传文件、状态文件和 Excel；不写入代码目录。
- 评分标准分析保存在 `userData/homework-variance/analyses/<analysis_id>/`，只保存来源文件、抽取正文和结构化 rubric；分析请求本身不接收 JWT / Cookie。
- 平台 JWT / Cookie 由批阅台写入本机任务配置，仅用于该任务调用平台接口；不要提交到 Git。
- LLM 凭证不写入任务配置。引擎只读取环境变量 `POLY_LLM_API_KEY` 等，或用户数据目录下的 `homework-variance/secrets.json`。
- 仓库只保留 `secrets.example.json`，不包含真实 `secrets.json`。
- PDF/PPTX 正文抽取使用 `requirements.txt` 中的可选解析依赖；扫描图片或不支持的旧格式会明确提示转换/OCR，不会让模型凭空补写内容。
- 服务 API 在工作台启动时使用随机访问令牌；没有令牌的 `/api/*` 请求返回 `401`。评分表下载使用短时 URL 参数，因为浏览器下载请求不能可靠附加自定义请求头。
- 应用退出时由主进程结束 Python 服务及其子进程。

定向验证：

```powershell
python -m pytest integrations/homework-variance/tests -q
node tests/homework-variance-score-breakdown.e2e.js
```

## 独立调试

源码副本仍可独立启动，默认端口为 `8765`：

```powershell
python integrations/homework-variance/web_server.py
```

工作台启动时会显式传入 `--host 127.0.0.1`、动态 `--port`、`--data-root` 和 `--auth-token`。独立调试不传令牌时保持兼容，但不应把服务暴露到局域网或公网。

## 打包说明

`package.json` 的 `extraResources` 会把集成源代码放到打包应用的 `resources/integrations/homework-variance`。便携包不会自动捆绑 Python 解释器和第三方依赖，目标机器需要安装 Python 3.10+ 并安装 `requirements.txt`；后续如果要实现完全免安装分发，应另行引入固定 Python runtime 和依赖封装，不在本次集成中隐式扩大范围。
