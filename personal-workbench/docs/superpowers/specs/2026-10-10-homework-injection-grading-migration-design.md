# 作业注入与作业批阅「内置化」迁移设计（迁入工作台本身）

Written against: 分支 `codex/personal-workbench-redesign`，工作台 `personal-workbench/`。
日期：2026-10-10。状态：设计已获用户确认（两项关键决策见 §0.2），待用户审阅本文档。

## 0. 需求与已确认决策

### 0.1 用户原话（2026-10-10）

> 现在工作台的作业注入功能是先启动本地的作业注入功能，然后再接入到工作台里面的，现在我想要将这个作业注入功能迁移到工作台本身，还有那个作业批阅功能都要迁移到工作台里面。

### 0.2 已确认决策

| # | 问题 | 结论 |
|---|---|---|
| 1 | 迁移目标 | **服务+界面都内置**：最终打开工作台即可用，不再需要安装/启动任何本地服务；界面改为工作台原生界面。分两阶段：先「服务内置」，再「界面原生」。 |
| 2 | 使用场景 | **两者都要**：自己用顺手，同时支持零安装分发（目标电脑不装 Node/Python 也能用便携包）。 |
| 3 | 独立分享包 | **不需要，以后只走工作台**：撤掉注入器独立启动器/分享打包脚本（`start-homework-injector.cmd`、`package-share.ps1`、`README-SHARE.md`）。 |
| 4 | 批阅运行时 | **内置可移植 Python**（否决 PyInstaller：构建黑盒、杀软误报风险、且无法被注入器 OCR 复用）。 |
| 5 | 执行顺序 | **注入器先、批阅随后**（先验证零安装链路）。 |

## 1. 现状（2026-10-10 代码实测）

两个功能都是「本地侧车服务 + iframe 内嵌」，界面是独立网页：

- **注入器**：`main.js startHomeworkInjector()`（main.js:1644）→ `spawnHomeworkInjectorNode()`（main.js:1554）用**系统 Node**（候选：`PERSONAL_WORKBENCH_NODE` → `node.exe` → `node`）跑 `integrations/homework-injector/webui.js`（Node HTTP 服务、随机回环端口、随机 token、`timingSafeEqual`）；renderer 把 `#homework-injector-frame.src` 指向 `http://127.0.0.1:<port>/?token=…`（renderer.js:2823-2860）。
  - 引擎在服务进程内：`webui.js` 直接 `require('./core')` 调 `runInject()`（webui.js:8/239），`onLog` 回调以 NDJSON 流式写回——**没有第二层子进程**。
  - 文件路径守卫 `isInsideDir` 只在 `webui.js`（HTTP 层，webui.js:200）；`core.js` 本身无路径限制（已核实 core.js 无 `isInsideDir/TMP_DIR/DATA_ROOT`）。
- **批阅**：`main.js startHomeworkVariance()`（main.js:1372）→ `spawnHomeworkVariancePython()`（main.js:1282）用**系统 Python**（候选：`PERSONAL_WORKBENCH_PYTHON` → `python.exe`/`python3` → `python` → `py -3`）跑 `integrations/homework-variance/web_server.py`（FastAPI + uvicorn，同样回环+token）；iframe `#homework-variance-frame`。
  - 批阅引擎子进程由 `web_server.py` 用 `[sys.executable, ENGINE, ...]` 拉起（web_server.py:533-534）——**跟随宿主解释器**，换内置运行时后自动继承。
  - `web_server.py:125` `app.mount("/static", StaticFiles(...))` 启动时强校验目录存在（`check_dir` 默认 True）；`GET /` 返回 `web/static/index.html`（web_server.py:686-688）。
- **IPC**：`homework-injector:status/start/stop`、`homework-variance:status/start/stop`（main.js:4874-4883）；preload 暴露 `startHomeworkInjector`/`startHomeworkVariance`。
- **依赖现状**：注入器全 JS（mammoth、jszip、@xmldom/xmldom、@napi-rs/canvas、pdf-parse）；批阅 Python（fastapi、uvicorn、pymupdf、openpyxl、requests、python-multipart、python-pptx）。注入器 **OCR 额外依赖系统 Python**（`lib/fileParser.js` `ocrDocxWithPython` spawn `python` 跑 `ocrDocx.py`，winocr），失败时温和降级回 mammoth 文本。LLM 密钥加密（DPAPI，`lib/llmSettings.js`）与 EMF/WMF 栅格化（`lib/docxAssets.js`）走 PowerShell——Windows 自带，不构成安装依赖。
- **痛点（迁移动因）**：目标电脑必须装 Node/Python 才能用；需手动启动本地服务；界面是嵌入网页；独立分享脚本维护面大。
- **打包现状**：`build.extraResources` 两条，filter 为白名单式 `**/*`（排除 output/uploads/secrets/tmp）；`win.signAndEditExecutable:false`（未翻转 fuse）；`asar: true`。

## 2. 目标与非目标

### 目标

- 打开工作台，两个功能即可用；目标电脑**不装 Node/Python**（便携包自带运行时）。
- 界面分阶段原生化，最终退役 HTTP+token+iframe 呈现链路。
- 撤掉注入器独立分享产物（启动器/打包脚本/分享说明）。
- 数据存储、凭证边界、批阅引擎行为保持不变。

### 非目标（本轮明确不做）

- 不改批阅引擎评分逻辑与 Python 侧 API 协议（端点形状、守卫机制不变）。
- 不把批阅引擎重写为 JS；不做 PyInstaller / 单 exe。
- 不做 macOS/Linux 打包（现状即仅 Windows 便携包）。
- 不改数据存储位置（userData 路径约定）、DPAPI 密钥存储、secrets.json 机制。
- 不做 OCR 能力升级（保持「可用则用、否则降级」）。

## 3. 目标架构（两阶段终态）

**阶段一终态（服务内置，界面仍旧）**

- 注入器：主进程用 **Electron 自带 Node** 跑 `webui.js`（`ELECTRON_RUN_AS_NODE=1` + `process.execPath`；Electron 36 内置 Node 22，满足注入器「Node 22 LTS」要求）；node_modules 随包。
- 批阅：主进程用**内置可移植 Python** 跑 `web_server.py`；引擎子进程经 `sys.executable` 自动继承。
- 解释器候选顺序统一：**内置 → 用户覆写环境变量 → 系统兜底**（开发兼容）。
- 注入器 OCR 复用同一内置 Python（经 env 传入解释器路径）。

**阶段二终态（界面原生）**

- 注入器：`core.js`/`lib` 由主进程直接 require（`runInject` 进程内调用，`onLog` → IPC 事件流），退役 HTTP 服务、token、iframe、独立分享产物。
- 批阅：renderer 原生视图；主进程代理全部引擎调用（**token 只存在于主进程**，renderer 不再直连）；报告/Excel 下载走原生保存对话框。
- 两个 iframe、`allow-downloads`、注入器 HTTP 层与独立启动脚本全部删除。

```
┌─ renderer.js（两个原生视图）─────────────────┐
│          ⇅ preload IPC（invoke + event）     │
├─ main.js ─ 注入器引擎（require core.js，进程内 runInject + onLog）
│          └ 批阅代理（HTTP client → 127.0.0.1，token 仅主进程）
│                ⇅ spawn
└─ 运行时：Electron 自带 Node ｜ runtime/python/（内置可移植 Python）
```

## 4. 阶段一步骤（服务内置）

### Step 1 — 注入器改用 Electron 自带 Node

- `homeworkInjectorNodeCandidates()`（main.js:1545）改为返回 `{command, env}` 候选，顺序：
  1. **内置**：`{ command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } }`（放最前，开发态与打包态走同一条链路）；
  2. `PERSONAL_WORKBENCH_NODE` 覆写；
  3. 系统 `node.exe`/`node` 兜底。
- `spawnHomeworkInjectorNode()`（main.js:1554）按候选合并 env；`windowsHide`、ENOENT 顺延逻辑保持。
- 依赖校验（main.js:1658）：保留 `node_modules/mammoth` 检查；错误文案从「请安装 Node 并 npm install」改为「依赖随包缺失，请重新安装工作台」方向；`@napi-rs/canvas` 为 optional，缺失不阻断。
- 打包验证：确认 extraResources filter `**/*` 实际把 `integrations/homework-injector/node_modules` 复制进产物（§8 待实测，必要时显式放行/排除）。
- 测试同步：contract 测试替换 node 候选与启动方式断言，新增 `ELECTRON_RUN_AS_NODE`、`process.execPath`；新增零安装 e2e（§9）。
- **本步不动 OCR**（保持系统 Python + 降级），Step 2 统一接管。

### Step 2 — 批阅内置可移植 Python 运行时（OCR 复用）

- 新增构建脚本 `scripts/build-python-runtime.mjs`（package.json script `runtime:build`），产物 `runtime/python/`（**gitignore、不进 asar**）：
  1. 下载并解压官方 `python-3.11.9-embed-amd64.zip`（3.11 最后带官方二进制的版本，与本机 3.11.15 同族）；
  2. patch `python311._pth`：追加 `Lib\site-packages` 行与 `import site`；
  3. 交叉装依赖（宿主 pip 装到目标目录；全部依赖均有 win_amd64 wheel）：
     `python -m pip install --target runtime/python/Lib/site-packages --platform win_amd64 --only-binary=:all: --python-version 3.11 -r integrations/homework-variance/requirements.txt`
  4. OCR 组件（winocr + 依赖）默认纳入；提供 `--no-ocr` 开关——若首轮实测体积不可接受则剔除，OCR 回到现状降级行为（无功能回归）；
  5. 自检：`runtime/python/python.exe -c "import fastapi, uvicorn, fitz, openpyxl, multipart"`。
- 启动接线：`homeworkVariancePythonCandidates()`（main.js:1272）改为：**内置**（打包 `resources/runtime/python/python.exe`，开发 `<repo>/runtime/python/python.exe`）→ `PERSONAL_WORKBENCH_PYTHON` → 系统兜底；spawn env 清理 `PYTHONHOME`/`PYTHONPATH`（防宿主 venv 污染，本机 `python` 即 hermes venv，必须防），保留 `PYTHONUTF8=1`/`PYTHONIOENCODING=utf-8`。
- 引擎自动继承：`web_server.py` 用 `sys.executable` 拉引擎子进程，无需改动。
- OCR 复用：main.js 启动注入器子进程时 env 注入 `PERSONAL_WORKBENCH_INJECTOR_PYTHON=<内置 python>`；`lib/fileParser.js` `ocrDocxWithPython` 改为优先读该 env，其次 `PERSONAL_WORKBENCH_PYTHON`，最后 `'python'`；失败降级文案不变。
- 打包：`files` 加 `!runtime/**`（防进 asar）；extraResources 新增 `{ from: "runtime", to: "runtime" }`；打包后抽查 `resources/runtime/python/python.exe` 可 import。
- 体积：预估 **+60~150MB**（PyMuPDF ~25MB；winocr/winsdk 为大头）——零安装的代价，已获用户确认。
- 测试同步：variance contract 更新候选断言；零安装 e2e 覆盖批阅健康检查；`python -m pytest integrations/homework-variance/tests -q` 保持全绿（测试仍跑宿主 Python，不受影响）。

## 5. 阶段二步骤（界面原生）

### Step 3 — 注入器界面原生 + 撤分享产物

- 主进程新增模块（建议 `homework-injector-service.js`）：`require` 集成目录 `core.js`，实现 `runInject` 编排（自 `webui.js` `/api/inject` 迁移：TMP 目录、cookie/jwt 临时文件、`explainLlmError`、整单成功后保存密钥的时机）。
- IPC（invoke）：`homework-injector:pick-files`（原生 dialog）、`:models`、`:llm-settings:get|save|test`、`:inject:start`、`:inject:cancel`；事件：`:event`（`{type:'log'|'result'|'error'}` 流，等价现 NDJSON 协议）。preload 暴露对应 API，删除 `startHomeworkInjector`。
- renderer.js：`renderHomeworkInjectorCenter`（renderer.js:2823-2860）与事件绑定（renderer.js:6907-6915）重写为原生 DOM；index.html 移除 iframe 与 `allow-downloads`；样式并入 style.css。
- 文件流：原生对话框直接取用户路径读原文件（不再走 base64 上传/临时拷贝）；引擎只读用户选择的 docx；栅格化中间产物仍限 DATA_ROOT/TMP。
- 退役文件：删 `webui.js`、`webui.html`、`start-homework-injector.cmd`、`package-share.ps1`、`README-SHARE.md`；保留 `core.js`、`inject.js`（CLI）、`lib/*`；main.js 删注入器端口/token/health 轮询/子进程日志逻辑（`reserveLoopbackPort` 供批阅保留）。
- 测试同步：注入器 contract 测试整段重写（HTTP/token/iframe 断言 → IPC/原生断言）；`homework-injector-layout.e2e.js`（661 行）按原生 DOM 重写。

### Step 4 — 批阅界面原生

- renderer.js：`renderHomeworkVarianceCenter` 重写为原生视图，移植独立页全部交互（**第 1 部分顺序 URL → Cookie → JWT**、上传、历史、进度、评分矩阵、**评分标准分析默认隐藏且不勾选**、报告/Excel 下载）；保留 `#scoreTable`、`#historyCount`、评分表滚动区（`max-height: min(45vh, 520px)`）等既有产品定式。
- main.js：新增批阅代理模块——jobs 创建/上传（multipart）/启动/取消/状态/进度/score-breakdown/parse-url/analyses/报告与 Excel（取字节流）；token 仅在主进程持有；下载走 `dialog.showSaveDialog` + 写文件。
- 引擎协议不变；`web_server.py` 仅做两处界面退役适配：删 `StaticFiles` 挂载（web_server.py:125）与 `GET /` 首页路由（web_server.py:686-688），改为 API-only；`local_access_guard`、`hmac.compare_digest`、`MAX_UPLOAD_BYTES`、`JOB_ID_RE`、`resolve_job_file` 原样保留。
- 退役：`web/static/index.html` 独立界面删除（界面只走工作台）；iframe、`allow-downloads` 移除；preload 删除 `startHomeworkVariance`/`stopHomeworkVariance`（现状 renderer 只懒启动、从未调 stop；新形态下懒启动语义由主进程在首次使用时保证，应用退出停止逻辑 main.js:5304-5311 不变）。
- 测试同步：variance contract 界面断言迁移到工作台文件（`#scoreTable` 等断言改指 renderer/index.html）；`homework-variance-score-breakdown.e2e.js` 按原生视图重写。

## 6. 安全边界与不变式（不得回退）

- **呈现链路收窄**：Step 3 后注入器无本地 HTTP 服务（回环攻击面消失）；Step 4 后批阅 token 不再进 renderer（此前 iframe URL 携带 token）。
- **批阅安全守卫不动**：回环 + `hmac.compare_digest` + `JOB_ID_RE` + `resolve_job_file` + secrets 机制保持，回归证据继续保留在 contract 测试。
- **文件写入边界不动**：数据与临时文件仍限 userData/集成数据目录；原生对话框选中的源文件仅只读；注入产物路径不变。
- **凭证**：DPAPI 加密仍走 PowerShell；Cookie/JWT 仅临时文件（用后即删）与内存；不写日志、不入库。
- **交付纪律**：不 `git add`/不 commit/不 push；`runtime/`、`temp/`、`tasks/weekly_tasks.json`、下载物、Cookie/Token、扩展本机路径、个人数据不入库；UI 改动必须真实启动 Electron 且隔离 userData（`PERSONAL_WORKBENCH_USER_DATA` 或 `tests/e2e-isolation.js`）；Electron E2E 串行单独跑。

## 7. 验收标准

**阶段一结束（Step 1+2）**

- [ ] 开发态：`npm run check` + `npm test` 全绿；`python -m pytest integrations/homework-variance/tests -q` 全绿。
- [ ] 零安装 e2e（新增）：从子进程 PATH 中**剔除含 node/python 的目录**（保留 WindowsPowerShell 等系统路径，DPAPI/EMF 依赖它）+ 清空 `PERSONAL_WORKBENCH_NODE/PYTHON` 后启动工作台，注入与批阅服务均就绪（批阅 `/health` 200）并能走通主流程。
- [ ] 打包：`npm run dist` 产物含 node_modules 与 runtime/python 且可 import；便携包在剥离环境实测两功能可用（人工验收）。
- [ ] 文档：PROJECT_HANDBOOK / README / regression-checklist 更新运行时候选与体积说明。

**阶段二结束（Step 3+4）**

- [ ] index.html 不再出现 iframe 与 `allow-downloads`；webui.js/webui.html/分享脚本/批阅独立页面退役。
- [ ] 两个原生视图端到端：注入（选文件→注入→日志流→结果）、批阅（建任务→进度→评分表→下载报告/Excel）。
- [ ] 全部既有回归改写后全绿；`npm run test:all` 通过。

## 8. 风险与待实测项

| # | 风险/未知 | 处置 |
|---|---|---|
| 1 | electron-builder extraResources 是否原样复制 node_modules 与 gitignore 的 runtime/ | Step 1/2 打包后抽查 `resources/` 实际文件；必要时 filter 显式放行 |
| 2 | winocr/winsdk 体积超预期 | `--no-ocr` 构建开关；OCR 降级无回归 |
| 3 | `pip --only-binary` 交叉安装个别包缺 wheel | 构建脚本自检 import；当前依赖均有 win_amd64 wheel，缺则单独评估 |
| 4 | embed Python `._pth` 配置不当导致 uvicorn 起不来 | 构建自检 `import uvicorn` + 零安装 e2e 真启动健康检查 |
| 5 | `ELECTRON_RUN_AS_NODE` 与未来 fuse 配置冲突 | 当前 `signAndEditExecutable:false` 无 fuse 翻转；手册记录约束 |
| 6 | 便携包解压运行路径变化（`process.execPath` 在临时目录） | e2e 用 dev Electron 验证候选链路；便携包人工实测兜底 |
| 7 | 杀软对嵌入 python.exe 误报 | 官方签名文件，风险低；观察即可 |

## 9. 测试与文档同步清单

- `tests/homework-injector-integration-contract.test.js`：Step 1 局部改（node 候选/`ELECTRON_RUN_AS_NODE`），Step 3 整段重写（HTTP→IPC）。
- 新增 `tests/homework-injector-zero-install.e2e.js`（Step 1）、`tests/homework-variance-zero-install.e2e.js`（Step 2）——PATH 剔除场景。
- `tests/homework-variance-integration-contract.test.js`：Step 2 改候选断言；Step 4 界面断言迁移到工作台文件。
- `tests/homework-injector-layout.e2e.js`（Step 3）、`tests/homework-variance-score-breakdown.e2e.js`（Step 4）：按原生视图重写。
- `docs/PROJECT_HANDBOOK.md`、`README.md`、`tests/regression-checklist.md`：每步同步。
- `package.json`：`runtime:build` 脚本、`files`/`extraResources` 调整、`check`/`test`/`test:e2e` 纳入新文件。

## 10. 分步节奏

四步各自「实现 → 测试 → 文档 → 验证」闭环，每步结束跑该步相关全部回归并更新手册记录；顺序：**Step 1 → Step 2（阶段一验收）→ Step 3 → Step 4（阶段二验收）**。全程不提交，最终由用户决定提交时机。
