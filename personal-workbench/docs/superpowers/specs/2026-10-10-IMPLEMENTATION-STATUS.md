# 公司模型 Agent 对话功能实现状态报告

> 生成日期：2026-10-10  
> 最近更新：2026-10-19（Phase E 六项补齐：失败续跑·按天用量·价格表接线·缓存可观测·审批粒度·改动撤销）
> 对应设计文档：`2026-10-10-company-model-agent-chat-design.md`  
> 当前分支：`codex/personal-workbench-redesign`

---

## 📊 总体状态：P2/P3 模块、P4 工作流与 M1 Agent 能力已接线并完成验收（2026-10-15）

**M0/M1 已完成**：工具循环、审批、技能加载与导入、记忆、上下文压缩和项目摘要均已接线并有单测/E2E 证据。工具错误（包括非法 JSON 参数）不会静默终止对话；失败结果会进入历史并允许模型继续或重试。

**M1 工具与 Skill 验收证据（2026-10-15）**：受限命令 capability、工具摘要/结构化详情/原始 payload 展示、Skill 目录/ZIP 安全导入、显式启用/取消、删除确认和重启保留均已实现；`npm test` 为 964 tests / 963 pass / 0 fail / 1 skipped；`npm run check` 通过；`node tests/agent-chat.e2e.js` 12/12、`node tests/agent-approval.e2e.js` 11/11、`node tests/agent-skill-integration.e2e.js` 10/10、`node tests/agent-skill-management.e2e.js` 10/10。新增 Skill E2E 使用隔离 userData、回环假网关和假 key，未接触真实凭据。

**M2 P4 已完成 W4/W6/W7**：工作流定义、版本/历史 JSON 管理、真实工具和独立审批、步骤边界暂停/恢复/取消、五字段 cron 调度、AI 草稿生成、原生工作流视图与重启恢复均已接入。调度语义为应用关闭/电脑休眠错过不补跑，恢复后只计算未来执行点。

**P4 端到端证据（2026-10-13）**：`npm run test:workflow` 156/156；`npm run check` 通过；`node tests/agent-workflow.e2e.js` 通过，覆盖创建→校验→执行→审批允许/拒绝→暂停/恢复→历史→真实下一分钟调度→AI 生成→重启持久化；关键 Electron 回归 `agent-chat` 12/12、`agent-approval` 11/11、`smoke` 14/14。

**全量回归备注**：本次 `npm test` 在 `--test-concurrency=4` 下为 963 tests / 962 pass / 0 fail / 1 skipped。
**仍保留的产品补充项**：对话历史生成 UI、等待审批时取消的真实 UI E2E、专用 workflow 审批卡、执行详情逐步骤 UI 展开和调度启停 UI 专门断言尚未纳入本次验收。

> 注：下方主体保留 2026-10-10 的原始快照（「接线进行中」时期的缺口清单）；其中 P2/P3 接线缺口与测试缺口（`@jest/globals`、check/测试未登记）均已由 M0/M1/F8 修复，修复计划见 `docs/superpowers/plans/2026-10-10-foundation-p2p3-and-workflow-p4.md`。

---

## ✅ 已实现功能清单

### 1. **模型接入与配置**（完整）

**文件**：
- `llm-model-registry.js` - 模型注册表与目录管理
- `llm-client.js` - OpenAI 兼容客户端（含 SSE 流式）
- `main.js` 第 4684-4773 行 - AI 配置 IPC 处理器

**功能**：
- ✅ 公司网关 URL 配置（默认 `https://llm-service.polymas.com/api/openai/v1`）
- ✅ API Key 配置与 safeStorage 加密存储
- ✅ `/models` 获取与两种格式兼容（字符串数组 + OpenAI 标准对象）
- ✅ 模型名称归一化（`sanitizeModelId` 已放宽正则，允许空格）
- ✅ 黑名单过滤（3 项垃圾项：`completions`、`jmJkd995Dc`、`bAaKoaWcvE3`）
- ✅ 非标准 SSE 解析（无空格 `data:`、无 `[DONE]`、tool_calls 分片累积）
- ✅ 逐模型连接测试（15s 超时）

**待补充**：
- ✅ **模型能力标注已实现**：`model-catalog.js` 三档 `toolSupport` 标注 + 模型选择器 ⭐/✓/⚠ 徽章（家族分类、非对话模型过滤、显示名归并均已实现）；仅「首次调用失败自动标记」未实现，见第 5 节

---

### 2. **对话 UI 与会话管理**（完整）

**文件**：
- `renderer.js` 第 9930-10237 行 - Agent 对话视图渲染
- `agent-store.js` - 会话持久化存储
- `agent-context-helpers.js` - Token 估算
- `main.js` 第 4785-4808 行 - 会话管理 IPC

**功能**：
- ✅ 多会话管理（新建/重命名/删除/切换）
- ✅ 会话持久化（`userData/agent-sessions/<id>.json`）
- ✅ 行内重命名（无 prompt 弹窗，直接编辑）
- ✅ 流式输出渲染（Markdown + 代码高亮）
- ✅ 停止按钮（AbortController 取消）
- ✅ 上下文占用指示（`≈ 2.5k / 128k`）
- ✅ Enter 发送 + Ctrl+Enter 换行
- ✅ 会话级模型切换
- ✅ 消息历史显示（用户/助手区分）

**E2E 测试覆盖**（`tests/agent-chat.e2e.js`）：
- ✅ 设置保存 Base URL
- ✅ 获取模型 → 分族 + 归并 + 过滤
- ✅ 发消息 → 流式渲染
- ✅ Enter 直接发送
- ✅ 会话持久化跨重启
- ✅ 会话重命名

---

### 3. **流式对话引擎**（完整）

**文件**：
- `agent-runtime.js` - 对话运行器
- `llm-client.js` 第 218-356 行 - `streamChatCompletion`

**功能**：
- ✅ 系统提示构建（时间/平台/安全指令）
- ✅ 会话历史管理（最近 100 条消息）
- ✅ 流式事件转发（`content-delta`、`run-finished`、`run-error`、`run-cancelled`）
- ✅ Token 使用统计（`usage` 字段解析，字符串数字转数值）
- ✅ 并发控制（同时只允许一个 run）
- ✅ 取消机制（AbortController + 部分内容保留）
- ✅ 错误容错（网关异常 → UI 提示，不崩溃）

---

## ⚠️ 未接线 / 未实现功能清单（设计文档 P1-P3）

> **历史快照（2026-10-10）**：本节所列 P2/P3 接线缺口与测试缺口已由 M0/M1 全部修复（2026-10-12）；第 5 节能力标注已于其后实现，该节已就地更正（2026-10-19 复核）。

### 1. **工具调用与 Agent 循环**（P1/P2 核心功能：模块已交付、应用接线进行中）

**设计文档位置**：§4.2-4.5、§5.1-5.3、附录 A

**已交付且测试通过**：
- ✅ `agent-tools.js`：10 个工具 schema（`read_file` / `list_directory` / `search_files` / `write_file` / `edit_file` / `execute_command` / `git_status` / `git_diff` / `git_commit` / `write_memory`），含 `requires_approval` / `approval_scope`
- ✅ `agent-tool-executor.js`：`AgentToolExecutor.execute`
- ✅ `agent-workspace-guard.js`：路径校验 + 敏感文件黑名单 + 命令白名单
- ✅ `llm-client.js` / `agent-store.js`：tools 支持已落地（发送 `tools`、放行 `role:"tool"`、解析并保留 `toolCalls`）
- ✅ 单测：`tests/agent-tools.test.js`（25）+ `tests/agent-workspace-guard.test.js`（37）+ `tests/agent-tool-executor.test.js`（16）= 78/78 绿

**接线缺口（当前聊天仍不能调用工具）**：
- ❌ **工具循环**：`agent-runtime.js` 仍为单次请求（请求一次 → 转发增量 → 落库 → 报事件），`toolCalls` 无人消费
- ❌ **工具审批机制**：无审批管理器/主进程管道/事件/UI；executor 不读 `requires_approval`
- ❌ **主进程接线**：`main.js` 未实例化 executor/guard（零引用）
- ❌ **审计日志**：无工具调用记录、无参数/结果存档

**影响**：
- 🚫 **当前对话功能仅限纯文本问答**，无法执行任何文件/命令操作
- 🚫 无法使用本地 skill（skill 需要工具调用才能读取 references/执行 scripts）
- 🚫 实测支持工具调用的 11 个模型系列（Claude/GPT/Gemini/DeepSeek/Qwen/Doubao/Kimi/GLM）在工作台中**无法发挥工具调用能力**

---

### 2. **技能（Skill）接入**（P2 核心功能：模块已交付、应用接线进行中）

**设计文档位置**：§4.6

**已交付模块 / IPC**：
- ✅ `agent-skill-loader.js`：`SkillLoader` 扫描 `~/.claude/skills/*/SKILL.md` 并解析 frontmatter（`parseFrontmatter` 已导出）
- ✅ IPC：`agent:load-skills` / `agent:get-available-skills`（main.js 已存在；renderer 零调用）

**接线缺口**：
- ❌ **系统提示注入**：skill 内容未拼接到 `buildSystemPrompt()`（`buildSystemPromptWithSkills` 生产未用）
- ❌ **Skill 选择器 UI**：无会话级 skill 启用/禁用界面
- ❌ **References/Scripts 读取**：agent 无法调用 skill 附带的工具文件（依赖 P2 工具循环）
- ❌ **测试缺口**：`agent-skill-loader.test.js` 引用未安装的 `@jest/globals`，当前无法运行

**影响**：
- 🚫 工作台现有 skill（如 `ui-ux-pro-max`）无法在 agent 对话中使用
- 🚫 设计文档 §2 目标「skill 接入」尚未生效（模块已交付、接线未完成）

---

### 3. **记忆管理**（P2 功能：模块已交付、应用接线进行中）

**设计文档位置**：§4.7

**已交付模块 / IPC**：
- ✅ `agent-memory-manager.js`：`userData/agent-memory/<type>/<name>.md` 持久化
- ✅ `agent-tools.js` 含 `write_memory` 工具 schema（因 executor 未接线，agent 尚无法调用）
- ✅ IPC：`agent:write-memory` / `agent:load-memories` / `agent:get-memories-stats`（main.js 已存在；renderer 零调用）

**接线缺口**：
- ❌ **记忆注入**：新会话启动时未加载记忆到系统提示（`buildSystemPromptWithMemories` 生产未用）
- ❌ **记忆管理 UI**：无查看/编辑/删除记忆的界面；`loadMemories` 虽支持 filters，但无搜索界面
- ❌ **路径漂移**：`new MemoryManager()` 未传 userData 目录

**影响**：
- 🚫 Agent 无法跨会话记住用户偏好、项目上下文
- 🚫 每次新对话都是"健忘"的，用户需要重复告知背景

---

### 4. **上下文管理**（P2 功能：Token 计量已接入；压缩模块已交付、接线进行中）

**设计文档位置**：§4.8

**已接入（生效）**：
- ✅ Token 估算（简易版，CJK 1 token，其他 1/3.5）
- ✅ 占用指示显示（`≈ 2.5k / 128k`）

**已交付模块（未接线）**：
- ✅ `agent-context-manager.js`（`ContextManager`：128k/256k/512k/1M 预设、60% 告警 / 70% 压缩阈值）
- ✅ `agent-context-compressor.js`（`ContextCompressor`，当前为死模块）
- ✅ `agent-project-summarizer.js`（`ProjectSummarizer`；`agent:generate-project-summary` / `get-cached-summary` IPC 已存在，renderer 零调用）

**接线缺口**：
- ❌ **压缩不执行**：runtime 超阈值只发 `context-compressed` 事件，无实际压缩
- ❌ **手动压缩按钮**：UI 无"压缩历史"按钮
- ❌ **预算口径分裂**：占用计量（`context-usage`）用 `agentContextBudget`（131072），压缩判定用 `session.contextConfig.windowSize`（默认 256000），未读取模型真实上下文窗口
- ❌ **摘要未注入**：`ProjectSummarizer` 结果未进入系统提示

**影响**：
- ⚠️ 长对话会持续增长，用户只能手动删除会话重建
- ⚠️ 估算精度低（实际 tokenizer 与简化算法有偏差）

---

### 5. **模型能力标注**（P1 关键功能，已实现；2026-10-19 复核更正）

**设计文档位置**：§1.4、§4.1、附录 A

> 本节原记为「0% 完成」，2026-10-19 对照代码复核后更正：能力标注与 UI 徽章均已落地，仅「首次失败自动标记」一项仍未实现。

**已实现**：
- ✅ **能力标注字段**：`model-catalog.js` 以 `TOOL_SUPPORT_BY_ID` 三档映射（`verified` / `supported` / `unsupported`）标注，`resolveToolSupport(id)` 对归并后的 kebab 形式 id 做大小写不敏感精确匹配，未在表内返回空串；目录对象经 `toolSupport` 字段对外暴露
- ✅ **实测结果录入**：`TOOL_SUPPORT_VERIFIED` 4 个（`claude-sonnet-4-6`、`claude-opus-4-8`、`gpt-5.4`、`gpt-4o`）、`TOOL_SUPPORT_SUPPORTED` 7 个、`TOOL_SUPPORT_UNSUPPORTED` 3 个
- ✅ **UI 能力徽章**：`renderer.js` 的 `TOOL_SUPPORT_MARKS` 在模型选择器逐项渲染 ⭐ / ✓ / ⚠ 并带 title 说明（⚠ 文案为「实测不支持/不稳定，不建议用于工具调用」）

**仍缺失**：
- ❌ **工具调用错误检测**：首次工具调用失败时不会自动回写该模型的能力标记或提示用户换模型（标注目前是静态实测表，不随运行时结果更新）

**影响**：
- ⚠️ 实测表未覆盖的新模型没有任何标记，用户需自行判断；工具调用失败后也不会被提示该模型可能不支持工具
- 🚫 选中 `gpt-6-sol` 等不支持工具的模型时，UI 无预警

---

### 6. **家族分类与非对话模型过滤**（P1 功能，✅ 已实现）

**设计文档位置**：§4.1、附录 B

**已实现**：
- ✅ 基础家族分类（Claude/GPT/Gemini/DeepSeek/Qwen/Doubao/Kimi/GLM）
- ✅ 黑名单过滤（3 项垃圾项：`completions`、`jmJkd995Dc`、`bAaKoaWcvE3`）
- ✅ MaaS 系列分类：`MaaS 4.1`、`MaaS-5-chat` 等归入 OpenAI 家族（`model-catalog.js` `FAMILY_RULES`：`^maas|\bmaas\b` → openai）
- ✅ Spark 系列分类：`Spark Lite` 等归入 Doubao 家族（`FAMILY_RULES`：`doubao|spark` → doubao）
- ✅ 非对话模型标记：embedding/图像/语音/翻译 OCR 四族标 `kind: "non-chat"`
- ✅ 默认隐藏非对话模型 +「显示非对话模型」开关（`renderer.js` `createModelPicker`，默认 `showNonChat = false`）
- ✅ 显示名归并：`mergeDisplayAliases`（`Claude Opus 4.6` ↔ `claude-opus-4-6`）

**持久测试证据**：
- `tests/model-catalog.test.js`（5 用例：清洗/归并/分类边界——含 `MaaS 4.1`→openai、`Spark Lite`→doubao/排序/分族）
- `tests/model-picker-helpers.test.js`（6 用例：非对话族默认隐藏、开关显示、跨族搜索）
- `tests/agent-chat.e2e.js`（断言 dall-e-3 默认不可见、claude-opus-4-6 已归并）
- 以上单测 11/11 绿（2026-10-10 实测）

**剩余缺口**：
- ⚠️ 工具能力标注的「首次失败自动标记」仍未实现（见第 5 节；三档静态标注与 UI 徽章已落地）

---

## 💡 用户可见行为总结

### 当前可以做的事：
1. ✅ 在设置中配置公司 API URL + Key
2. ✅ 点「获取模型」拉取 277 个模型（垃圾项已过滤、显示名已归并、非对话模型默认隐藏，可经「显示非对话模型」开关查看）
3. ✅ 选择模型开始纯文本对话
4. ✅ 流式输出 Markdown 格式回复
5. ✅ 创建/切换/重命名/删除会话
6. ✅ 会话跨重启持久化
7. ✅ 查看上下文占用估算
8. ✅ 停止正在生成的回复

### 当前**不能**做的事：
1. ❌ 让 agent 读取项目文件
2. ❌ 让 agent 执行命令
3. ❌ 让 agent 搜索文件
4. ❌ 使用本地 skill
5. ❌ 跨会话记忆（每次新对话都是"健忘"的）
6. ❌ 自动压缩上下文（长对话会卡住）
7. ❌ 快速识别哪些模型支持工具调用

---

## 🎯 修复路径

**修复计划**：`docs/superpowers/plans/2026-10-10-foundation-p2p3-and-workflow-p4.md`（M0/M1 地基收拢 + M2 P4 工作流）

> M0/M1 已于 2026-10-12 全部完成并有端到端证据；M2 P4 的 W4/W6/W7 已于 2026-10-13 完成并取得单测、静态检查和 Electron E2E 证据。

### M0 地基收拢（让 P2 工具真正可用）
1. `agent-runtime` 工具循环（调用 → 执行 → 回传 → 再调用）
2. 审批管道 + 主进程接线 + UI（危险操作确认、"本次会话同意"）
3. executor/guard 加固

### M1 知识接线（让 P3 真正生效）+ 收尾
4. 技能接线（含 UI）
5. 记忆接线（含面板）
6. 上下文/压缩接线（真实压缩执行、预算口径统一）
7. 测试修复/登记/文档（`@jest/globals`、check 登记等）

### M2 P4 工作流自动化（W4/W6/W7 已完成）
8. `agent-workflow-definition.js`、`agent-workflow-manager.js`、`agent-workflow-executor.js`、`agent-workflow-scheduler.js`、`agent-workflow-generator.js` 与 `agent-workflow-service.js` 已接入主进程、preload 和原生 renderer 视图。
9. `npm run test:workflow` 156/156 通过；`npm run check` 通过；`node tests/agent-workflow.e2e.js` 通过。
10. 关键 E2E 覆盖创建/校验/真实工具执行/审批允许与拒绝/步骤边界暂停恢复/历史/cron 下一分钟触发/AI 需求生成/重启恢复；调度关闭或休眠期间错过不补跑。

**补充说明**：对话历史生成 UI、等待审批时取消的真实 UI E2E、专用 workflow 审批卡、执行详情逐步骤 UI 展开及调度启停专门 UI 断言属于后续增强，不计入本次 W7 最小验收闭环。

**遗留缺口**：工具能力标注的「首次失败自动标记」（见第 5 节）仍未实现；三档静态标注与模型选择器徽章已落地。

---

## 🧩 Phase C/D：子代理、工具生态与运维面板（2026-10-19 验收）

### 已接线模块

- `agent-subagent-profile.js`：两套只读/可写档案。`researcher` 仅 `read_file`/`list_directory`/`search_files`/`git_status`/`git_diff`，`maxDepth 1`、`maxConcurrent 2`、`maxToolSteps 8`、`timeoutMs 120000`、`maxResultBytes 16 KiB`、`maxTotalTokens 64000`，`allowWrite`/`allowCommand` 均为 false；`builder` 增加 `write_file`/`edit_file`/`execute_command`/`write_memory`，`maxToolSteps 12`、`timeoutMs 180000`，两者都永不获得 `git_commit`。
- `agent-subagent-manager.js`：独立 session/run、并发与深度上限、超时与级联取消；子代理超时按 `timed_out` 收口并把部分摘要回传父 run，父 run 收到 `ok: false` 的工具结果后继续推进而非整体失败（D5 第二跑实证）。
- `agent-tool-registry.js`：builtin / plugin / MCP 三类来源统一注册，工具定义按 profile 过滤。
- `agent-mcp-client.js`：MCP 通道的导入/启用/执行三段语义分离——导入只落库不启用，启用只影响后续注入，执行受同一套审批与路径守卫约束。
- `agent-budget-manager.js`：按 `rootRunId` 归集父子两个 run 的 token、`toolSteps` 与 `outputBytes`。
- `agent-audit-log.js`：`userData/agent-audit/events.jsonl` 追加脱敏 JSONL（`SENSITIVE_KEY` → `[REDACTED]`，字符串按 4 KiB 截断），`exportTimeline` 落盘 `agent-timeline-<safeId>.json`。
- `agent-search.js` 与运维面板：会话 / Skill / 子代理统一检索，结果按 kind 标注，标题与摘要全部 `escapeHtml`。

### 审批与权限边界（未放宽）

- `execute_command` 与 `git_commit` 始终 `always` 范围，逐次审批；`write_file`/`edit_file` 为 `same_dir_this_session`；只读工具与 `write_memory` 不需审批。
- 工作流与子代理都不继承对话视图的目录授权，也不使用 `rememberDir`。
- 全部 provider 执行只在主进程、`shell: false`；renderer 永不接触 API key 或原始凭据。

### 本轮发现并修复的真实缺陷（均 RED→GREEN）

1. **委派与子代理工具调用在审计中无痕**：`main.js` 的 `delegate_task` 分支在三条返回路径上都早于审计 append 返回，子代理 runtime 的 `execute` 则完全没有审计/预算调用。现已在委派的成功/失败/不等待三条路径都写审计（`provider: "subagent"`），子代理每次工具调用也进审计与预算（`source: "subagent"`）。注意：此修复只保证留痕存在，留痕能否定位到具体子 run 由缺陷 6 解决。
2. **长上下文首字节超时打死整个 run**：`agent-runtime.js` 未显式传 `timeoutMs`，沿用按短提示词设计的 60s 空闲上限；工具循环把上下文推到数万 token 后网关首字节常慢于 60s。现显式传 `STREAM_IDLE_BUDGET_MS = 180000`，总时长仍由客户端 `STREAM_TOTAL_TIMEOUT_MS = 15min` 兜住。
3. **客户端超时不重试**：客户端 abort 产生的 `{ timedOut: true }` 没有 HTTP status，`agent-retry-policy.js` 的 `isRetryable` 只认 `DEFAULT_RETRYABLE_CODES` 与 408/429/5xx，一次瞬时慢响应即终止整轮。现将 `timedOut` 与 429/5xx 同等视为可重试。
4. **审计导出静默丢数据**：`query` 的 `.map(sanitize)` 把数组下标当成 `sanitize(value, depth)` 的第二参，下标 ≥7 的行命中 `depth > 6` 保护后整行退化成字符串 `"[TRUNCATED]"`（实测 37 行里 30 行退化，`delegate_task` 等留痕在导出时间线中不可见）。现改为 `.map((row) => sanitize(row))`。既有审计用例只写 1 条记录，永远碰不到下标 7，故此前无覆盖。
5. **传输层中断不可重试**：流式 catch 末尾的「无法连接」分支只回 error 文本，丢掉了 `error.code`；而 undici 的 fetch 把传输失败码挂在 `error.cause.code`（对端中途关闭为 `UND_ERR_SOCKET`），因此 `isRetryable` 永远匹配不上，一次瞬时断流即打死整个 run（D5 第五跑实测死于 43255 token 轮次）。现透出 `error.code || error.cause.code`，并把 `UND_ERR_SOCKET` 纳入可重试码集。
6. **子代理工具留痕无法定位子 run**（独立评审发现）：`main.js` 的子代理 `tooling.execute` 按 `context.childRunId` 写审计与预算，但 `agent-subagent-manager.js` 传给 `createRuntime` 的上下文只有 `runId`，没有 `childRunId` 键。后果是子代理的每条工具留痕 `runId` / `childRunId` 均为空字符串（修复前实测 21/21 条为空），运维侧只知道「有子代理动过手」却无法定位是哪个子 run；`recordUsage({ runId: "" })` 也因不匹配 `ID_PATTERN` 而丢弃该标识。现由 manager 显式给出 `childRunId`，`execute` 侧按 `runContext.childRunId || context.childRunId || context.runId` 解析，并新增跨文件契约测试，任一端改名都会转红。
7. **重试让总时长上限失效**（独立评审发现）：`armIdleTimer` 的 `startedAt` 在不重试的函数体内初始化，每次重试尝试都重新计时，于是 `STREAM_TOTAL_TIMEOUT_MS` 只约束单次尝试，一次逻辑请求最坏为 `maxAttempts × 15min = 45min`。现把绝对截止时间 `deadlineAt` 由重试包装算好后传给每次尝试，总上限跨重试共享。

### 验收证据（2026-10-19 实测）

- 单测：`tests/agent-ops.test.js`、`tests/agent-subagent-contract.test.js`、`tests/agent-subagent-manager.test.js`、`tests/agent-runtime.test.js`、`tests/llm-client.test.js`、`tests/agent-budget-retry.test.js`、`tests/agent-runtime-subagent-contract.test.js`、`tests/agent-subagent-profile.test.js` 合计 100/100 通过；`npm run check` exit 0。
- E2E（隔离 userData + 临时工作区 + 回环假网关 + 假 key，不接触真实凭据）：`node tests/agent-ops.e2e.js` PASS、`node tests/agent-subagent.e2e.js` PASS、`node tests/agent-tool-ecosystem.e2e.js` PASS。
- 真实场景 D5（`node tests/agent-d5-real-scenario.js` exit 0，真实公司网关，run `2c0ca33a4aedd937`，2026-10-19 05:35 第七跑）：真实 UI 拒绝一次 `execute_command node --version` 后 Agent 继续推进；委派 researcher 子代理（子 run `7734b39f23405226`，400 条 child 事件，`childRunId` 全程不等于父 `runId`）；35 次工具调用 / 35 条结果 / 1 次拒绝（无悬空 tool call）；产物 `artifacts/agent-architecture/personal-workbench-architecture.mmd` 经逐次审批的 `execute_command` 运行结构校验通过（`ARCHITECTURE_MMD_OK nodes=30 edges=22 bytes=4887`，产物保留在工作区可复现校验）；预算跨父子两 run 累计 prompt 176628 / completion 3428 / total 180056、`toolSteps 33`；导出时间线 34 行含 `list_directory`、`read_file`、`search_files`、`delegate_task`、`write_file`、`execute_command`，其中 21 条子代理留痕的 `runId` / `childRunId` 全部非空（修复前为 21/21 空），无整行退化为字符串，不含 `Bearer` 或 `sk-` 形态凭据，renderer 侧无凭据。
- D5 历次失败均已定位到产品缺陷并修复，不是「偶发绿」：第二跑死于首字节超时（缺陷 2/3）、第三跑死于审计导出丢数据（缺陷 4）、第五跑死于传输中断不重试（缺陷 5）、第六跑死于驱动自身的 `Bearer` 断言误报（工具结果里含本仓讨论凭据的散文，已把断言收紧为真实 Authorization 头形态）。

---

## 🧰 Phase E：可协助日常工作的六项补齐（2026-10-19）

起因是一个产品性问题——「它作为能协助人正常工作的 agent 系统还差什么」。对照 D5 实跑证据定位出六项缺口，全部按 RED→GREEN 实现并贯通到界面。

### 1. 失败后可续跑（最大缺口）

此前唯一入口 `startChat` 必须带一条新的用户文本，于是任何 `run-error` 都只能从零重开。D5 三次失败分别死在 33649 token / 37 行导出 / 43255 token 的轮次，每次都已完成 30+ 次工具调用，全部作废。

现把 run 启动与工具循环抽成共用的 `launchRun`，新增 `resumeChat({ sessionId })`：不追加新的用户消息，直接以落库历史重开循环，模型取会话落库值（续跑没有新输入，也就没有模型参数可传；renderer 不得指定模型，否则换模型就不是续跑）。悬空 `tool_calls` 由既有的 `toRequestMessages` 配对净化兜住，不会让续跑的首个请求被网关 400。IPC `agent:resume` 复核 sender，界面在 `run-error` / `run-cancelled` 后放出「续跑」按钮。

### 2. 按天用量归集

`listDaily()` 按本地日历日（不是 UTC——用户问「今天花了多少」问的是本地时间）归集所有 root run。归集依据是新增并持久化的 `startedAt`：用 `updatedAt` 会让长任务跨午夜时整体跳到第二天。IPC `agent:list-daily-budgets` 取最近 30 天，运维面板展示最近 7 天。

### 3. 价格表接线与「成本未知」

`costMicros` 此前恒为 0——`main.js` 构造 budget manager 时根本不传 `priceTable`，而 `DEFAULT_PRICE_TABLE` 全 0，界面却照直显示「0 μ」，与「真的免费」无法区分。现改为：默认价格为 `null` 表示未配置，对外输出附加 `costKnown` 字段，界面在未配置时显示「成本未配置」而不是 0。单价改为允许小数——真实价格多为「每百万 token 若干美元」，换算成每 token 微美元正好等于那个美元数，而便宜模型（$0.15/1M → 0.15）会被原先的 `integer()` 静默归零。

**价目已按模型分档填入（2026-10-19 补）**：查官方定价页后发现一个必须先解决的结构问题——价格是按模型分档的（`gpt-5.4` $2.50/$15、`claude-opus-4-8` $5/$25、`gpt-4o` $2.50/$10），而原管道只有一张全局表，填任何一个值，换模型就整倍算错。那比「成本未配置」更糟，因为它看起来是准的。

现改为按模型查价：新增 `agent-price-catalog.js` 内置各厂商官方价（来源 [Anthropic 定价页](https://platform.claude.com/docs/en/about-claude/pricing)、[OpenAI 定价页](https://developers.openai.com/api/docs/pricing)，2026-10-19 查得），`recordUsage({ model })` 按模型 id 大小写不敏感匹配，模型随快照持久化（否则重启后 `costKnown` 会从按模型判定退化）。**未查到官方价的模型一律留空**（4 个国产模型 + Gemini 预览版），如实显示「成本未配置」而不是填一个「差不多」的数。配置了分模型价目却没有某一项时，绝不回退到全局档——那等于拿别的模型的价格冒充本模型的。

同时补上缓存计价：缓存命中按 `cache_read` 低价计（Sonnet 4.6 为 $0.30 vs $3，十倍差），这正是 Phase E 第 4 项「先能观测」之后必须接的一步——不拆分就是按原价多收钱。E2E 实测两轮 usage（含 180 token 缓存命中）算出 1524 微美元，与手算逐项一致，缓存部分省下 486 微美元。

**公司网关实际费率仍可能不同**（转售、折扣、内部结算）：用户可在 prefs 的 `agentPriceTable.models` 下逐模型覆盖，非法形状的条目整条丢弃并回落到内置默认价，不与官方价逐字段混合——半条用户价加半条官方价算出来的数字没有任何来源可言。

### 4. 缓存命中可观测

此前「网关支不支持 prompt caching」在本地无法回答，原因不是网关没返回，而是本地解析层遮蔽：`llm-client.js` 的 usage 解析是硬编码三字段白名单，`agent-runtime.js` 又按同样三字段重建一次。现两处都透出缓存指标，兼容 `prompt_tokens_details.cached_tokens` 与 `cache_read_input_tokens` / `cache_creation_input_tokens` 两种形态，**且只在网关确实返回时才带上字段**——补零会让「网关不支持缓存」和「支持但本轮未命中」混为一谈。注意这一项交付的是可观测性，不是缓存本身：先能观测，才谈得上判断该不该接。

### 5. 审批粒度：新增文件级档位

原有两档中 `same_dir_this_session` 在放宽方向上过粗——批准改一个文件，等于把该目录下所有文件的写权限都交出去。新增更紧的 `same_file_this_session`：只放行被批准过的那个文件，且**不得被目录级授权顺带放行**，否则「只批这一个文件」就是假承诺。文件路径与目录一样由主进程从落库参数推导，不接受 renderer 传入。界面在允许时多一个「只记住这个文件」选项，两个都勾时按更紧的一档走。

### 6. 文件改动可撤销

`write_file` / `edit_file` 此前直接覆盖，原内容不留任何副本。本仓大量文件未被 git 跟踪，git 也救不回来。现在写入前留快照（成功写入后才登记，失败的写入不留噪声记录），`listFileChanges()` / `revertFileChange(id)` 支持撤销：原先存在则写回原内容，原先不存在则删除（新建的撤销语义是删除，不是留下空文件）。撤销同样过路径守卫重新校验工作区边界，撤销成功后移除记录避免重复撤销。内存中最多保留 50 条。

### Phase E 验收证据（2026-10-19 实测）

- 全量单测：`npm test` → 1049 tests / 1048 pass / 0 fail / 1 skipped；`npm run check` exit 0。
- Agent 相关单测 257/257 通过（含 `agent-runtime` 34、`llm-client` 34、`agent-budget-retry` 9、`approval-flow` 23、`agent-tool-executor` 34、`agent-subagent-contract` 19）。
- 关键修复均经变异验证：把 `resumeChat` 改成伪造一条新 user 消息后，对应测试立刻转红。
- 新增 E2E `node tests/agent-recovery.e2e.js` PASS（隔离 userData + 临时工作区 + 回环假网关 + 假 key，不接触真实凭据），在真实 Electron 窗口中串起全部六项：首跑因传输中断且重试耗尽而真实失败 → 界面放出续跑入口 → 续跑完成且 user 消息数保持 1→1（未伪造新输入）→ `write_file` 覆盖目标文件 → 运维面板出现该改动 → 点击撤销后文件内容逐字节恢复 → `run-usage` 透出 `cachedPromptTokens=180` / `cacheWriteTokens=40` → 按天用量 `2026-10-19 total=940` 且界面显示「成本未配置」→ renderer 不持有凭据。该驱动已登记进 `test:e2e` 与 `test:agent:ops:e2e`。
- 既有 E2E 回归：`node tests/agent-ops.e2e.js` PASS、`node tests/agent-chat.e2e.js` 12/12、`node tests/agent-approval.e2e.js` 11/11。
- 按模型价目补入后的复跑（2026-10-19）：`npm test` → 1061 tests / 1060 pass / 0 fail / 1 skipped；`npm run check` exit 0；Agent 单测 176/176；`node tests/agent-recovery.e2e.js` 全绿且按天用量实测 `total=940 cost=3048μ`（两个 run 各 1524，与手算逐项一致）；`agent-ops`、`agent-chat` 12/12、`agent-approval` 11/11 均 PASS。该轮 E2E 曾正确转红一次——断言还停在「未配置价格必须显示未知」，而 `claude-sonnet-4-6` 已有内置价，属断言过时而非产品缺陷，已改为同时锁住「有价模型算出非零成本」与「无价模型如实未知」两侧。
- 附带观察：Phase C/D 遗留的 `tests/agent-tool-executor.test.js` kill-tree 用例在本轮多次运行中时绿时红，确认为 Windows 杀树竞态，与改动无关。

**本轮未纳入**（用户确认暂不做）：MCP 真实外部 server 端到端连通、子代理并发上限压力场景、额外安全边界。

---

## 🧪 真实任务验收：让它给自己写项目结构页面（2026-10-19）

前面所有验收都在验「能力是否接线」。这一轮验的是另一个问题——**能不能真的把一件日常工作做完**。任务是：读本仓真实代码，产出一张项目结构 HTML 页面，自己跑校验直到通过。

### 先立判据，再花钱

`scripts/validate-structure-html.js` 是这件事的客观判据：检查完整 HTML 文档结构（doctype / html / head / body / 非空 title / UTF-8 charset）、最小体量、是否真实覆盖六个本仓模块名、分节与条目数量、标签是否配对。**在跑真实付费任务之前**，先用五种人造产物验证这个判据本身有判别力：产物缺失（拒）、只有片段（拒）、结构齐全但模块名是编的（拒）、真实模块名但 body 未闭合（拒）、合格产物（过）。判据先于任务——否则跑完只能靠人眼判断「写得还行」，那不是验收。

### 真实跑结果（`node tests/agent-selfdoc-real-scenario.js` exit 0，run `9feb3ff610d83f1f`，2026-10-19 07:46）

隔离 userData + 真实公司网关（`llm-service.polymas.com`，`configured=true`，非回环）+ 工作区根目录为本仓。一次跑通：

- 审批三次，**第一次 `node --version` 被真实 UI 拒绝**，Agent 没有重试也没有停下，直接推进后续步骤。
- 13 次工具调用 / 13 条结果，无悬空 tool call；实际用到 `list_directory`、`read_file`、`write_file`、`execute_command`。
- 产物 25284 字节，经它**自己**经逐次审批的 `execute_command` 跑校验通过：`STRUCTURE_HTML_OK bytes=25284 sections=23 items=87 modules=6`。
- 内容抽查七处全部属实且无法靠文件名猜出：内置 HTTP 服务端口 38924、`agent-tool-executor.js` 的 Windows「血统哨兵」三层杀树机制、`toRequestMessages` 净化悬空 tool_calls、`MAX_TOOL_STEPS = 25`、`SEARCH_MATCH_LIMIT_DEFAULT = 200`、工作流事件最近 300 条缓存、`window-binder.ps1` 嵌入外部窗口。页面还覆盖了二十余个辅助模块，职责描述与源码一致。
- 预算 prompt 138555 / completion 969 / total 139524、`toolSteps 12`，**`costKnown: true`、`costMicros 430200`（约 $0.43）**，按天用量同口径。这是按模型价目表在真实网关上唯一的端到端验证——回环假网关验不了真实 usage。
- 导出时间线含 `list_directory` / `read_file` / `write_file` / `execute_command`，不含 `Bearer` 或 `sk-` 形态凭据；renderer 侧无凭据。

该驱动每跑前先删除上一跑的产物：产物若是旧的，本跑就什么也没证明。与 D5 的分工是——D5 验「子代理 + 拒绝后继续」的能力边界，本驱动验「一件完整工作的交付」。两者都不计入 `npm test` / `test:e2e`，手动运行。

---

**Phase C/D 本轮未纳入验收**：MCP 真实外部 server 的端到端连通、子代理并发上限的压力场景、运维面板搜索的大结果集分页。

**既有未修复缺陷**：`tests/agent-tool-executor.test.js` 的「timeout_ms 超时应报超时并终止命令」在本机稳定失败于 marker 断言（Windows 杀树竞态），与本轮改动无关，单独排查。
