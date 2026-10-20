# 删除工作台「能力训练助手」视图

Written against: 分支 `codex/personal-workbench-redesign`，工作台 `personal-workbench/`。

用户决策（本次会话已确认）：彻底删除导航项、视图 DOM、全部 `training-*.js` 专属模块、`training:*` 主进程 IPC / preload 方法、专属测试与文档；保留外部扩展 Pro 自动驾驶桥；保留卡片舱与其历史存储；磁盘上的历史数据文件保持不变。

## 1. 目标与非目标

### 目标

- 工作台不再出现「能力训练助手」导航入口、视图、快捷键或地址栏训练工具。
- 删除该视图专属的渲染层、主进程 IPC、preload 方法、8 个辅助模块、13 个测试文件、2 份文档，以及 `package.json` 中对应的 check / test / test:e2e 条目。
- 删除后 `npm run check`、`npm test`、关键 Electron E2E 全部通过；卡片舱、Token 统计、作业批阅、作业注入、日志大厅、周报中心不受影响。
- 用户已保存的偏好与历史文件不迁移、不删除；旧 localStorage 若停留在训练助手视图，打开应用后自动回落到任务中心。

### 非目标

- 不删除外部 Chrome 扩展侧的 Pro 自动驾驶桥（`training-pro-autopilot-bridge.js`、`preload-training-pro.js`、`workbench:extension-pro-*`、`preload-popup.js` 的 `PRO_WORKBENCH` 指令、`tests/training-pro-autopilot-bridge.test.js`）。
- 不删除卡片舱（`cards-generation.js`、`rail-cards*` 界面、`cards:*` IPC 与 `training-script-history.json`）。
- 不删除平台字段注入预研（`platformFieldMap`、`platform:test-inject`），它是独立条目，不属于助手。
- 不删除 `userData/training-prompt-history.json`、`userData/training-script-history.json`、相关 localStorage 键，也不做数据迁移。
- 不重构保留代码的既有结构，不顺带修复无关问题。

## 2. 现状与边界

### 2.1 两条互不相干的 Pro 链路

| 链路 | 组成 | 本次处置 |
| --- | --- | --- |
| 视图内 Pro WSS 对话桥 | `training-pro-helpers.js`、`training:pro-command` / `training:pro-poll`、renderer 的 `startTrainingProConversation` / `pollTrainingProEvents` / `closeTrainingProBridge`、`tests/training-pro-helpers.test.js`、`tests/training-pro-bridge.e2e.js` | 随视图删除 |
| 外部扩展自动驾驶桥 | `training-pro-autopilot-bridge.js`（renderer.js:1977 作为每个网页标签的 webview preload）、`preload-training-pro.js`、`main.js` 的 `workbench:extension-pro-command` / `-v2-command`（4370-4407）、`preload-popup.js` 的 `PRO_WORKBENCH` 与 `abilityTrain` 配置指令、`tests/training-pro-autopilot-bridge.test.js` | 保留 |

两者名称相近但不是一条链路：前者是工作台视图内的对话面板，后者由外部 Chrome 扩展驱动真实 Pro 页面。

### 2.2 必须留在原处的共享点

- `training-platform.js` 的 `parseTrainingUrl`（53-91）及其辅助函数 `normalizeIdentifier` / `extractCourseId` / `trainingE2eSourceOrigin`：`handleExtensionProCommand` 在 main.js:4382、4394 调用它，扩展桥依赖。
- `main.js` 的 `loadTrainingScriptHistory` / `saveTrainingScriptHistory`（2954-2968，文件 `userData/training-script-history.json`）：被保留的 `cards:generate-from-script`（5247-5248）与 `cards:get-history` / `cards:delete-history` / `cards:clear-history`（5271-5286）使用。
- `main.js` 的 `trainingE2eMockOrigin` / `trainingE2eMockAuth`（2159-2176）与 `getExtensionAuth`（2178-2199）：扩展桥依赖；删除训练 E2E 后不再有测试设置这两个环境变量，按用户决策保留为既有 E2E 钩子。
- `main.js` 的 `requestExtensionApi`（`workbench:extension-api-request`）：扩展桥使用，与删除的 `requestTrainingApi` 无关。
- `main.js` 自己的扩展桥常量 `extensionApiBaseUrl` / `extensionAuthCookieUrl` / `extensionAuthCookieName`（431-433）是独立字面量，不引用 `training-platform.js` 的同名导出；因此裁剪 `training-platform.js` 常量不影响扩展桥。

### 2.3 `training-platform.js` 裁剪后的保留面

保留：`TRAINING_PLATFORM_HOST`、`normalizeIdentifier`、`extractCourseId`、`trainingE2eSourceOrigin`、`parseTrainingUrl` 及其导出。

删除（导出与内部实现一并删）：`TRAINING_API_BASE_URL`、`TRAINING_AUTH_COOKIE_URL`、`TRAINING_AUTH_COOKIE_NAME`、`MAX_TRAINING_REQUEST_BODY_BYTES`、`MAX_TRAINING_RESPONSE_BYTES`、`TRAINING_ENDPOINTS`、`TRAINING_ENDPOINT_BY_PATH`、`normalizeTrainingMethod`、`normalizeTrainingBody`、`validateTrainingRequest`、`trainingContextForRenderer`。仓库内已确认无其它消费者的引用：`main.js` 仅导入 `MAX_TRAINING_RESPONSE_BYTES` / `parseTrainingUrl` / `trainingContextForRenderer` / `validateTrainingRequest`（后三者的调用点全在待删的 `training:*` IPC 块内）。

### 2.4 需要同批修改的软耦合

- `diagnostics-source.js`：25-30 行（训练模块 source allowlist）、53 行（`training:` 类别映射）、66 行（`"training-assistant"` DOM 映射）、216 行（`normalized.startsWith("training-")` 分支）。
- `tests/diagnostics-source.test.js:29`：断言 `training-step-helpers.js` 在 allowlist 中，必须随模块删除一起改。
- `tests/smoke.e2e.js:57-86`：既有断言 `#nav-training-assistant`、`#training-assistant-view`、`window.workbench.trainingApiRequest`、`#training-context-status`，需改写为「这些入口已不存在」的断言，其余冒烟项保持不动。
- `package.json` 的 `check` / `test` / `test:e2e` 三处脚本清单。
- README.md、`regression-checklist.md` §5.1/§5.2、`docs/PROJECT_HANDBOOK.md`（能力矩阵行、内置视图 ID 清单、变更记录）。

## 3. 保留清单

| 保留项 | 位置 |
| --- | --- |
| 扩展 Pro 自动驾驶桥 | `training-pro-autopilot-bridge.js`、`preload-training-pro.js`、`main.js:4370-4407`、`renderer.js:1977`、`preload-popup.js` 训练指令、`tests/training-pro-autopilot-bridge.test.js` |
| 平台 URL 解析 | `training-platform.js` 的 `TRAINING_PLATFORM_HOST`、`parseTrainingUrl` / `normalizeIdentifier` / `extractCourseId` / `trainingE2eSourceOrigin`（其余导出按 §2.3 删除） |
| E2E 认证钩子 | `main.js:2159-2199`（`trainingE2eMockOrigin` / `trainingE2eMockAuth` / `getExtensionAuth`） |
| 卡片舱 | `cards-generation.js`、renderer `rail-cards*` 与 `parseCardsDocument`、`cards:*` IPC（含历史读取/删除/清空）、`training-script-history.json` 读写、任务类型「能力训练搭建/修改/验收」 |
| 平台字段注入预研 | `platformFieldMap`、`pref-platform-map`、`platform:test-inject`、`preload.js:121` `testInjectField` |
| 其它 preload 方法 | `readTaskTextFile`（preload.js:30）及其前后所有非 `training:*` 方法 |
| 磁盘数据 | `userData/training-prompt-history.json`、`userData/training-script-history.json`、localStorage 中训练偏好与历史键 |
| 外部集成 | `integrations/`、`extension/` 目录 |

## 4. 删除清单

| 层面 | 内容（含位置） |
| --- | --- |
| `index.html` | 导航项 34-37；视图 `#training-assistant-view` 268-481（含 433-481 会话历史 `<dialog>`）；训练偏好 1195-1244；脚本引用 1484-1488（5 个 helpers）；地址栏按钮 `#get-task-id-button` 107 |
| `style.css` | 236-366：`.workspace.training-assistant-active`、全部 `.training-*` 规则、仅为其服务的 `@media (max-width: 800px)` 块 |
| `renderer.js` | 常量 4-5（`TRAINING_PLATFORM_NAV_HOST` / `TRAINING_PLATFORM_HOME_URL`）与 28（`TRAINING_ASSISTANT_ID`）、36 行 `isBuiltinViewId` 中的 `TRAINING_ASSISTANT_ID` 分支；训练状态；元素映射（318、328-406、597-608 中的训练项）；训练函数块 3207-4952；`setupTrainingAssistantEvents` 8886-9012 与 11989 调用；视图分发 4960 / 4966 / 5005 / 5012 / 5057-5059；顶栏 5134-5139；`updateActiveTabInfo` 5219-5227；偏好读写 11620-11657、11685-11719；`loadTrainingPromptModelOptions` 11812-11823；入口辅助 10838-10949；地址栏监听 12320-12345 |
| `preload.js` | 31-120（`getTrainingContext` 至 `generateTrainingBackgrounds`，共 21 个方法） |
| `main.js` | `TRAINING_WRITE_ENDPOINTS` 2296-2305、`requestTrainingApi` 2311-2375；`trainingPromptHistoryPath` 与读取器 2927-2948；偏好归一化中的 `trainingAssistant` / `trainingCardConfig`（2902-2903、2906）；`training:*` IPC 4409-4958；8 个模块的 require 15-26（第 27-30 行的 autopilot bridge require 保留）；`MAX_TRAINING_RESPONSE_BYTES` / `trainingContextForRenderer` / `validateTrainingRequest` 的导入（51-56） |
| 模块 | 删：`training-step-helpers.js`、`training-agent-helpers.js`、`training-llm-helpers.js`、`training-pro-helpers.js`、`training-card-helpers.js`、`training-injection-helpers.js`、`training-prompt-export-helpers.js`、`training-session-docx.js`。裁剪：`training-platform.js`（保留面与删除面见 §2.3） |
| 测试 | 删 13 个：`training-step-helpers.test.js`、`training-agent-helpers.test.js`、`training-llm-helpers.test.js`、`training-pro-helpers.test.js`、`training-card-helpers.test.js`、`training-injection-helpers.test.js`、`training-prompt-export.test.js`、`training-session-docx.test.js`、`training-assistant-contract.test.js`、`training-assistant.e2e.js`、`training-session-history.e2e.js`、`training-platform-workflow.e2e.js`、`training-pro-bridge.e2e.js`。裁剪：`tests/training-platform.test.js`（只保留 `parseTrainingUrl` 相关用例） |
| 文档 | 删 `docs/TRAINING_REAL_PAGE_ACCEPTANCE.md`、`docs/PLUGIN_MIGRATION_MATRIX.md`。改 `README.md`（能力段、章节、脚本说明）、`regression-checklist.md`（§5.1 提及与 §5.2 整节）、`docs/PROJECT_HANDBOOK.md`（能力矩阵行 87、内置视图 ID 清单 258、安全边界相关行、变更记录） |
| `package.json` | `check` 去 8 个模块；`test` 去 9 项（保留 `tests/training-platform.test.js`、`tests/training-pro-autopilot-bridge.test.js`）；`test:e2e` 去 4 项 |

## 5. 分阶段执行

每个阶段结束跑一次检查点，任一环节失败只回退该阶段，便于定位。

| 阶段 | 动作 | 检查点 |
| --- | --- | --- |
| ① 解耦共享点 | 改 `diagnostics-source.js`、`tests/diagnostics-source.test.js:29`、`tests/smoke.e2e.js:57-86` | `npm test`（此时功能仍存在，指标不变） |
| ② 删渲染层 | `index.html`、`style.css`、`renderer.js` | `npm run check`；`node tests/smoke.e2e.js`；`node tests/cards-bay.e2e.js` |
| ③ 删主进程与 preload | `main.js`、`preload.js` | `npm test` |
| ④ 删模块 / 测试 / 文档 | 8 个模块、`training-platform.js` 裁剪、13 个测试、2 份文档、README / 手册 / 回归清单 / `package.json` | `npm test` + 关键 E2E + 手工启动 |

## 6. 数据兼容

- `isBuiltinViewId` 去掉 `TRAINING_ASSISTANT_ID` 后，`readWorkspaceState()` 现有的兜底逻辑（既不是内置视图也不是有效标签时回落 `TASK_CENTER_ID`）即可覆盖旧 localStorage，无需额外迁移代码。
- 偏好中的 `trainingAssistant` / `trainingCardConfig` 字段被主进程归一化丢弃，磁盘 JSON 中的旧键保留不动；渲染层保存偏好时不再写这两组键。
- `training-prompt-history.json` 不再被任何代码读写，文件留在磁盘；`training-script-history.json` 继续由卡片舱读写。

## 7. 验证

1. `npm run check`：语法检查通过，且不再列出已删模块。
2. `npm test`：套件数与断言数与删除后的清单一致，0 失败。
3. 关键 E2E：`tests/smoke.e2e.js`、`tests/cards-bay.e2e.js`、`tests/tokenbox-native.e2e.js`、`tests/popup-compat-regression.test.js`（扩展桥契约）、`tests/diagnostics-source.test.js`。
4. 手工启动：导航中无「能力训练助手」；把 localStorage 的 `personal_workbench_active` 手工设为 `__training_assistant__` 后重启落到任务中心；卡片舱生成/读取正常；地址栏无 trainTaskId 按钮；其余视图无异常。
5. `git diff --check` 无空白错误；不提交、不推送。

## 8. 风险与回退

| 风险 | 处置 |
| --- | --- |
| 误删扩展桥依赖（`parseTrainingUrl`、`getExtensionAuth`） | 保留清单显式列出；`tests/training-pro-autopilot-bridge.test.js` 与 `tests/popup-compat-regression.test.js` 守住 |
| `diagnostics-source.js` 仍引用已删模块导致日志大厅报错 | 阶段 ① 先改，并跑 `tests/diagnostics-source.test.js` |
| 卡片舱历史链路被连带删除 | `training-script-history.json` 读写与 `cards:*` 历史 IPC 保留；`tests/cards-generation.test.js` 守住 |
| renderer 残留引用（如 `elements.trainingAssistantView`）导致启动报错 | 阶段 ② 结束前用 `node --check` + 冒烟 E2E + 手工启动核对控制台 |
| 误删与训练无关的冒烟断言 | 阶段 ① 只改 `tests/smoke.e2e.js:57-86`，其余断言不动 |

回退方式：全部改动都在 Git 跟踪范围内（`git status` 中 `personal-workbench/` 已在分支上），逐阶段回退即 `git checkout` 对应文件；不存在不可逆的数据迁移。

## 9. 不做的事

- 不删除外部扩展、`integrations/`、`extension/` 目录及其构建产物。
- 不删除 `userData` 下任何训练历史文件。
- 不重命名或重构保留模块（如 `cards-generation.js`、`training-platform.js` 的保留部分）。
- 不为「将来可能恢复」保留注释块、导出或死代码。
