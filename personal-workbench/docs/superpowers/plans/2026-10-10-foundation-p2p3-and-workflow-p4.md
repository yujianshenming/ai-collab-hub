# 地基收拢（P2/P3 接线）+ P4 工作流自动化 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development。Steps 用 `- [ ]` 跟踪。**本计划分三段：M0 地基（P2 工具真正可用）、M1 知识接线（P3 真正生效）+ 收尾、M2 P4 工作流。**

**Goal:** 把"只有模块没有接线"的 P2/P3 收拢到端到端可用（工具循环+审批+技能/记忆/压缩生效），并在此地基上实现 P4 工作流自动化（定义/执行/管理/调度/生成/UI）。

**Architecture:** 沿用 P1 主进程架构（工厂函数、JSON userData 存储、`agent:event` 单一事件通道、preload 白名单 IPC）。工作流**复用** P2 工具执行器与审批管道，不另开执行路径；无 SQLite、无 execSync、无独立 HTML 页面。**对用户所持《P4-IMPLEMENTATION-PLAN.md》的修正**见 §2。

**Spec 基准:** `docs/superpowers/specs/2026-10-10-company-model-agent-chat-design.md`（§4.5-4.8 审批/工具/技能/记忆/压缩、§5 安全边界、§10-§11 可靠性细则）；`2026-10-10-P2-TOOL-SYSTEM-DESIGN.md` / `P3-*` / `P4-WORKFLOW-DESIGN.md` 作参考（与本计划冲突处以本计划为准）。

**交付纪律（用户既有规则）:** 全程 **不 git add/commit/push**；UI/Electron 验证隔离 userData；Electron e2e 串行单独跑；e2e 等待一律用 `page.evaluate` 轮询（**禁止 `waitForFunction`**——CSP 拒绝主世界 eval，前车之鉴）；每任务以测试通过为检查点。

---

## §0 实测接口事实（2026-10-10 侦察，实施必须以此为准）

**已存在且测试通过的模块（untracked 新文件）：**
- `agent-tools.js`：`{ ALL_TOOLS, getToolDefinitions, getToolByName, requiresApproval, getApprovalScope }`；**10 个工具**（read_file / list_directory / search_files / write_file / edit_file / execute_command / git_status / git_diff / git_commit / write_memory）；schema 为 OpenAI tools 形状；`requires_approval`+`approval_scope`（`same_dir_this_session` | `always`）；**无自定义注册 API**。
- `agent-tool-executor.js`：`class AgentToolExecutor(workspaceRoot, memoryManager=null)`，`async execute({name, parameters}) → {success, data|error}`；**无审批、无取消、无截断**；`execute_command` 用 promisify(exec)、30s 超时、cmd.exe；`edit_file` 只替换第一处；`git commit -m "${message}"` 未转义。
- `agent-workspace-guard.js`：`class WorkspaceGuard(root)`，`validatePath` 抛错式拒绝、敏感文件黑名单、`validateCommand` 白名单（npm/git/python/node/npx）；`startsWith(root)` 无分隔符校验。
- `agent-skill-loader.js`：`class SkillLoader()`，硬编码 `~/.claude/skills`；`parseFrontmatter` 导出。
- `agent-memory-manager.js`：`class MemoryManager(userDataDir=null)`，`userData/agent-memory/<type>/<name>.md`。
- `agent-context-manager.js`（`ContextManager` 预设 128k/256k/512k/1M、60% 告警/70% 压缩阈值）、`agent-context-compressor.js`（`ContextCompressor`，死模块）、`agent-project-summarizer.js`（`ProjectSummarizer`）。

**关键缺口（P4 的前置）：**
1. `llm-client` 不发 `tools`；`normalizeMessages` 拒绝 `role:"tool"`；`agent-store` 丢弃 `tool_calls/tool_call_id`。
2. `agent-runtime` **无工具循环**（单次请求、`toolCalls` 被丢弃）；`buildSystemPromptWithSkills/WithMemories` 生产未用；`ProjectSummarizer` 结果未注入。
3. **审批机制整体缺位**（无 manager/IPC/事件/UI）；executor 不读 `requires_approval`。
4. `main.js` 零引用 tools/executor/guard；prefs 的 `agentWorkspaceRoots/agentSkillRoots/agentAutoMemory/agentAutoCompact` 无消费方。
5. 压缩只发事件不执行；renderer 对 10 个 P3 preload API 0 调用（无记忆/技能/上下文 UI）。
6. 测试资产：`agent-skill-loader.test.js` 引 `@jest/globals`（加载失败）；summarizer 4 用例失败；memory e2e 状态污染；5 个 P3 模块未进 `check`；多测试未登记。
7. `MemoryManager()` 未传 userData（路径漂移）；口径分裂：meter 用 `agentContextBudget`(131072) vs 压缩用 `session.contextConfig.windowSize`(256000)。

**既有事件（`agent:event`）:** `run-started / content-delta / run-finished / run-error / run-cancelled / context-usage / context-warning / context-compressed`。
**既有 IPC:** 会话 7 个 + `agent:write-memory / load-memories / get-memories-stats / load-skills / get-available-skills / generate-project-summary / get-cached-summary / set-context-window / get-context-stats / get-context-presets`。

---

## §1 关键接口契约（新增，后续任务全部按此对接）

### 1.1 审批契约（F3）

```
主进程 main.js：
  pendingApprovals: Map<approvalId, {resolve, runId}>
  sessionApprovedDirs: Map<sessionId, Set<dir>>   // "本会话此目录不再问"

  requestApproval({ runId, sessionId, toolName, args, scope, summary }) → Promise<{allow, editedArgs?, rememberDir?}>
    1. approvalId = randomUUID；登记 pending
    2. sendToRenderer("agent:event", { type:"approval-request", runId, sessionId, approvalId, toolName, args, scope, summary })
    3. run 取消/退出 → 该 run 的 pending 全部 resolve({allow:false, cancelled:true})

  ipcMain.handle("agent:approval", (_e, p))  // renderer 应答
    - 校验 approvalId 存在；decision ∈ {"allow","deny"}
    - editedArgs：仅允许 { content: string }（write_file/edit_file）；主进程只接受该白名单字段
    - rememberDir：布尔；目录由主进程从 args.path 推导（dirname），不接受 renderer 传目录
    - resolve + sendToRenderer {type:"approval-resolved", runId, approvalId, allow}
```
**自动放行规则（主进程判定，runtime 只管调用）：** `requiresApproval(name)===false` → 不询问；`write_file/edit_file` 且 `dirname(args.path)` ∈ sessionApprovedDirs → 不询问；`execute_command` 与 `git_commit`（scope=always）→ 始终询问；其余需审批工具按 scope 询问。

### 1.2 事件目录扩展（F2/F3，全部走 `agent:event`）

```
tool-call-requested { runId, sessionId, toolName, args }              // 即将审批/执行
approval-request    { runId, sessionId, approvalId, toolName, args, scope, summary }
approval-resolved   { runId, sessionId, approvalId, allow }
tool-result         { runId, sessionId, toolName, ok, output, error, truncated }
```
（`output` 为主进程已截断的字符串预览，≤8KB；完整结果存会话消息。）

### 1.3 会话消息与存储（F1）

- `agent-store` 角色白名单 += `"tool"`；`normalizeMessage` 新增保留字段：`toolCalls`（assistant，数组：`{id,type,function:{name,arguments}}`，逐字段净化、≤32 个）、`toolCallId`（tool）、`name`（tool 工具名）。
- 会话新增字段：`skills: string[]`（会话挂载技能，默认 []）。
- `llm-client.normalizeMessages`：允许 `role:"tool"`（需 `tool_call_id` 字符串）；assistant 保留 `tool_calls`（形状校验）且 `content` 可为空串；上限仍 `maxMessages`。

### 1.4 工具注入 runtime 的形状（F2）

```
createAgentRuntime({ client, store, sendEvent, getBudget, getWindowSize, tooling, skills, memories, approval })
  tooling: { getDefinitions(): OpenAI tools[], needsApproval(name, args): boolean,
             execute({name, args}): Promise<{ok, output|error, truncated?}> }
  approval: requestApproval(payload) → Promise<decision>   // 见 1.1
  skills:   loadForSession(session) → Array<{name, content, description}>  （F5 提供；可空）
  memories: loadForSession(session) → Array<{name, content}>               （F6 提供；可空）
```

### 1.5 P4 工作流修正要点（对用户《P4-IMPLEMENTATION-PLAN.md》的逐条修正）

| 原计划 | 修正 |
|---|---|
| `shell: execSync`、独立工具表（git/http/ai/github/slack） | **步骤即工具**：`tool:` 引用 P2 的 10 个工具名，全部走 executor+审批+审计；另加内置 `workflow_ai_prompt`（主进程调 llmClient，无需审批，用于分析类步骤）。**不含 github/slack** |
| `data/workflows.db`（SQLite） | `userData/workflows/` + `userData/workflow-runs/` JSON（仿 agent-store；版本=快照文件；历史=每次执行一个 JSON） |
| `workflow-panel.html/js` 独立页 | `renderer.js` 原生「工作流」视图（index.html section + style.css，与「对话」同模式） |
| `class` 风格 / 修改 `agent-runtime.js` 的虚构片段 | 工厂函数模块；工作流通过 §1.4 的 tooling 适配器复用工具系统，**不改 agent-runtime 的工具链路**（只在其外新增模块） |
| `pause()/resume()` | 语义=**步骤边界暂停**：当前步骤跑完停在下一步之前；`execute_command` 进行中不可暂停（可 cancel） |
| "740+ 测试 / 覆盖率 80%" | 删除画饼数字；验收=新增测试全绿 + 既有套件不回归（基线以运行时实际为准） |
| `taskManager.on("task-completed")` 触发 | v1 不做事件触发；仅手动 + cron |

---

## §2 程序结构与执行波次

```
M0 地基（P2 真正可用）     F1 llm-client/store → F2 runtime 工具循环 → F3 审批管道+接线（main/preload/renderer/UI）
                            F4 executor/guard 加固（与 F2 并行，文件不相交）
M1 知识（P3 真正生效）     F5 技能接线 → F6 记忆接线 → F7 上下文/压缩接线（均改 main+renderer，串行）
   收尾                    F8 测试修复/登记/文档同步
M2 P4 工作流               W1 定义 → W2 管理 + W5 生成（并行） → W3 执行器（依赖 F 系） → W4 调度 → W6 UI → W7 e2e+登记
```

**执行波次（子代理串并行规则）：** Wave A=F0 文档更正 + F1；Wave B=F2 + F4（并行）；Wave C=F3；Wave D=F5→F6→F7（串行）；Wave E=F8；Wave F=W1；Wave G=W2+W5；Wave H=W3；Wave I=W4；Wave J=W6；Wave K=W7。**同一文件（main.js/renderer.js/index.html/style.css/package.json）同一时间只允许一个写者。**

---

## M0 地基

### Task F0: 文档事实更正（可与 F1 并行）

**Files:** Modify `docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md`

- [ ] 更正三处与代码不符的表述（这些 P1 功能**已实现**，含测试/ e2e 断言）：① 家族分类含 MaaS→openai、Spark→豆包（`model-catalog.js` FAMILY_RULES）；② 显示名归并已实现（`mergeDisplayAliases`，"Claude Opus 4.6"↔"claude-opus-4-6"）；③ 非对话模型已标 `kind` 且选择器默认隐藏（含"显示非对话模型"开关）。
- [ ] 把"P2/P3 未实现"更新为"**模块已交付、应用接线进行中**"，并列出 §0 的缺口清单（引用本计划）。
- [ ] 检查点：`git status --short -- docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md` 未暂存；不改其他文件。

### Task F1: `llm-client` tools 支持 + `agent-store` 工具消息与 skills 字段

**Files:** Modify `llm-client.js`、`agent-store.js`、`tests/llm-client.test.js`（追加）、`tests/agent-store.test.js`（追加）

- [ ] **Step 1（TDD）**：新增测试（先红）：
  - llm-client：`streamChatCompletion` 请求体含 `tools`（仅当传入时）；`normalizeMessages([{role:"tool", tool_call_id:"c1", content:"x"}])` → ok；assistant 带 `tool_calls` 保留（净化为 `{id,type,function:{name,arguments}}`）；非法 `tool_call_id` 拒绝；`content` 为空的 assistant+tool_calls 合法。
  - agent-store：`{role:"tool", toolCallId, name, content}` 与 assistant `toolCalls` 能落盘读回；未知角色仍剔除；`skills:["a"]` 会话往返保留；`toolCalls` 超 32 个截断；`toolCallId` 非字符串剔除。
- [ ] **Step 2**：实现：
  - `llm-client.normalizeMessages`：`VALID_ROLES` 逻辑改为显式分支；tool 消息要求 `tool_call_id`（字符串≤64）与字符串 content；assistant 的 `tool_calls` 数组逐项净化（id/fn.name ≤120、fn.arguments 字符串 ≤64KB、type 固定 "function"），非法项丢弃而非整体拒绝。
  - `streamChatCompletion` 增加 `tools` 参数：`body.tools = tools` 仅当非空数组；`chatCompletion` 同步支持 `tools`（供 F5 生成器等非流式调用）。
  - `agent-store`：`VALID_ROLES` += "tool"；`normalizeMessage` 保留 `toolCalls/toolCallId/name` 并按上限净化；`normalizeSession` 保留 `skills`（≤16 个、kebab 净化）。
- [ ] **Step 3**：`node --test tests/llm-client.test.js tests/agent-store.test.js` 全绿；`node --test tests/agent-runtime.test.js`（旧契约不回归）；`node --check` 两文件。

### Task F2: `agent-runtime` 工具循环

**Files:** Modify `agent-runtime.js`、`tests/agent-runtime.test.js`（追加）

- [ ] **Step 1（TDD，假 client/假 tooling）**：用例——单轮工具→最终回答（事件序列 `run-started → tool-call-requested → tool-result → content-delta → run-finished`；历史落库含 assistant(toolCalls)+tool）；拒绝→tool 结果含"用户拒绝了该操作"且循环继续；参数非法 JSON→tool 结果报错不中断；步数上限 25（假 client 永远返回 toolCalls → 最终 `run-error("达到步数上限")`）；取消（循环中断、未决审批按 1.1 解决）；无 tooling 注入时行为与现版完全一致（向后兼容用例保留）。
- [ ] **Step 2**：实现（严格按 §1.4 契约）：
  - `startChat` 循环体：`tools: tooling?.getDefinitions()`；`result.toolCalls` 非空 → 落库 assistant{toolCalls}；逐个：解析 arguments（失败→错误结果）；`needsApproval` → `emit tool-call-requested` → `approval.requestApproval`（deny→结果"用户拒绝了该操作"）；`execute` → 结果截断为字符串 ≤32KB 落库 `{role:"tool", toolCallId, name, content}`；`emit tool-result`；把最新历史重建为 prompt 继续。
  - `context-usage` 每次工具轮次后重算；`MAX_TOOL_STEPS=25`；`deps.skills/memories` 存在时用 `buildSystemPromptWithSkills/WithMemories` + `projectSummary`（由 deps.getProjectSummary() 提供，可空）。
  - 取消：`controller.abort` 同时通知 approval gate 拒绝该 run 未决项。
- [ ] **Step 3**：全部 runtime 用例绿；`node -e` 冒烟：无 tooling 时 `startChat ok:true`。

### Task F3: 审批管道 + 主进程接线 + 对话视图工具/审批 UI（大任务）

**Files:** Modify `main.js`、`preload.js`、`renderer.js`、`index.html`、`style.css`；Create `tests/approval-flow.test.js`（纯逻辑：放行规则+remember 集合）

- [ ] **Step 1**：主进程：
  - 实例化 `AgentToolExecutor`（WorkspaceGuard 多根版见 F4；根取 `prefs.agentWorkspaceRoots`）与审批管理器（§1.1）。
  - `agentRuntime()` 注入 §1.4 的 `tooling/approval`（executor 适配：`{name, parameters}` ↔ tool_call 形状；audit：每次调用 `recordDiagnostic`（ai/filesystem/terminal/security 分类））。
  - 新 IPC：`agent:approval`（§1.1）；preload 暴露 `agentApproval(payload)`。
- [ ] **Step 2**：renderer 对话视图：
  - 事件处理扩展：`tool-call-requested`/`approval-request`/`approval-resolved`/`tool-result`；工具卡片（名称+参数摘要+状态徽标+可折叠输出）；审批卡片（`允许`/`拒绝` 按钮；write_file/edit_file 附内容预览与可编辑 textarea；`本会话此目录不再问` 勾选）；运行中发送禁用已有（复用）。
  - 历史渲染：assistant 消息含 `toolCalls` → 渲染工具卡片；`role:"tool"` 消息 → 输出折叠块。
  - `index.html` 增 `#agent-tooling-hint` 等锚点（如需要）；`style.css` 增 `.agent-tool-card/.agent-approval-card` 样式（含 night 主题）。
- [ ] **Step 3**：`tests/approval-flow.test.js` 绿（纯逻辑抽到 `agent-approval-core.js` 或 main 内可导出函数——抽独立纯模块更利于测试：`agent-approval-core.js`：`decideApproval({toolName, args, scope, approvedDirs}) → {needsAsk, autoAllowReason}` + `deriveDirFromArgs`）。
- [ ] **Step 4**：`node --check` 全部改动文件；`node --test tests/approval-flow.test.js tests/agent-runtime.test.js tests/ai-import-regression.test.js`。

### Task F4: executor/guard 加固（与 F2 并行）

**Files:** Modify `agent-tool-executor.js`、`agent-workspace-guard.js`、`tests/agent-tool-executor.test.js`、`tests/agent-workspace-guard.test.js`

- [ ] `WorkspaceGuard` 支持多根：`constructor(root|roots[])`；`validatePath` 对任一根在内即通过；修复 `startsWith` 补 `path.sep` 边界（含 F2 之外的既有用例同步改）。
- [ ] `execute_command` 改 `spawn`（PowerShell `-NoProfile -Command`，与 spec §4.6 一致）+ `AbortSignal` 取消（kill 进程树）+ 输出截断 64KB + 超时参数（默认 120s，上限 600s）。
- [ ] `edit_file`：`old_content` 出现次数 ≠1 → `{success:false, error:"old_content 未唯一命中"}`；==1 才替换。
- [ ] `git_commit`：改用参数化调用（`spawn git commit -m message`，不经 shell 拼接）；`read_file` 截断 2000 行/256KB；`search_files` 上限 200 命中。
- [ ] 测试更新+新增（多根、取消、截断、唯一性、含空格消息提交）。
- [ ] 检查点：`node --test tests/agent-tool-executor.test.js tests/agent-workspace-guard.test.js` 全绿；`node --check`。

---

## M1 知识接线（P3 真正生效）

### Task F5: 技能接线（含 UI）

**Files:** `agent-skill-loader.js`、`main.js`、`agent-runtime.js`（仅 startChat 组装处小改）、`renderer.js`、`index.html`、`style.css`、`agent-store.js`（skills 字段已由 F1 落）、`tests/agent-skill-loader.test.js`（重写为 node:test）

- [ ] SkillLoader 改为 `constructor(roots[])`（默认取调用方传入的 `prefs.agentSkillRoots`，main 注入）；扫描每个根下 `*/SKILL.md`；保留 `loadDataFiles`。
- [ ] main：技能 IPC 扩展 `agent:set-session-skills`（校验技能名 ∈ 可用列表，≤16）；runtime 的 `skills.loadForSession` 实现（读 session.skills → loadSkills）。
- [ ] renderer：对话底部「技能」按钮 + 面板（复选列表、搜索可选），保存即 `agent:set-session-skills`。
- [ ] 测试：skill-loader 单测（多根/frontmatter/缺失）；`tests/agent-skill-integration.e2e.js` 修复（去 jest、独立 temp 目录）并登记。
- [ ] 验收：挂载后系统提示含技能内容（单测断言 prompt 组装）。

### Task F6: 记忆接线（含面板）

**Files:** `main.js`、`renderer.js`、`index.html`、`style.css`、`agent-memory-manager.js`（小改：接受 userDataDir 由 main 传）

- [ ] main：`new MemoryManager(app.getPath("userData"))`（IPC 与 executor 注入同源）；runtime `memories.loadForSession`（`agentAutoMemory` 为真时 `loadRelevantMemories({limit:20})`）；`agent:delete-memory` 新增。
- [ ] renderer：「记忆」面板（列表：类型/名称/更新时间；删除；手动新增），入口放对话视图头部；写记忆事件（tool-result write_memory）在状态行提示。
- [ ] 修 `tests/agent-memory-integration.e2e.js` 状态污染（每用例独立 tempDir）并登记；memory-manager 单测保持绿。
- [ ] 验收：新会话系统提示含记忆（单测）；面板 CRUD 走通（e2e 或探针）。

### Task F7: 上下文/压缩接线

**Files:** `agent-runtime.js`、`agent-context-compressor.js`（summary 调 session.model、传 signal）、`main.js`、`renderer.js`、`index.html`、`style.css`

- [ ] 口径统一：窗口大小单源 = `session.contextConfig.windowSize`（默认 256000，ContextManager 预设）；meter/`context-usage`/告警阈值全部用它；`agentContextBudget` 字段保留但不再驱动运行时。
- [ ] 真压缩：`shouldCompress` 为真且 `agentAutoCompact` 开 → 调 `ContextCompressor.compress(messages, windowSize)`（summary 用当前 session.model）；把压缩结果写回 session.messages（首条 system 摘要）；发 `context-compressed {…, compressedRounds, beforeTokens, afterTokens}`；失败降级保留原历史并发 warning 事件。
- [ ] renderer：处理 `context-warning/context-compressed`（状态行 + 提示）；头部上下文控件（预设下拉 + 「立即压缩」按钮）；meter 与控件同源。
- [ ] 测试：compressor 单测补（保留条数、system 摘要形状、失败降级）+ runtime 假 client 触发压缩用例。
- [ ] 验收：长会话触发压缩后 `session.messages` 首条为摘要且总 token 降（单测）。

### Task F8: 测试修复 / 登记 / 文档同步

**Files:** `package.json`、`diagnostics-source.js`、`tests/agent-skill-loader.test.js`（已在 F5）、`tests/agent-project-summarizer.e2e.js`（修或改实现）、`regression-checklist.md`、`docs/PROJECT_HANDBOOK.md`、`docs/superpowers/specs/2026-10-10-IMPLEMENTATION-STATUS.md`

- [ ] 修 summarizer 4 个失败用例（按实际语义修实现或测试，写明取舍）。
- [ ] `check` 登记 5 个 P3 模块 + `agent-approval-core.js`（F3 产物）；`test` 登记全部 agent-*.test.js；`test:e2e` 登记 skill/memory/approval 相关 e2e。
- [ ] `diagnostics-source.js` 白名单补 5 个 P3 模块。
- [ ] 手册/清单/STATUS 文档更新（P2/P3 状态、新事件与 IPC 清单）。
- [ ] 全量回归：`npm run check`；`npm test`（期望全绿，除并行工作流既有残留——如实记录）；串行 e2e 关键子集（agent-chat / skill / memory）；`python -m pytest integrations/homework-variance/tests -q`。

---

## M2 P4 工作流（修正版；在执行到对应 Wave 前会细化到代码级）

### Task W1: `agent-workflow-definition.js`（纯逻辑）
- [ ] 依赖：`npm install js-yaml`；`fromYaml(content)` → `{name, description, version, trigger, schedule, inputs[], steps[]}`；`validate()`（必需字段/type 枚举=现有工具名∪`workflow_ai_prompt`/依赖无环（topo）/变量引用存在/超时正整数）；`getDependencies(stepId)`；`renderTemplate(tpl, ctx)`（`{{var}}` 白名单替换，不执行表达式）；15+ 单测含循环依赖/未定义变量/非法 YAML。

### Task W2: `agent-workflow-manager.js`（CRUD+版本+历史，JSON）
- [ ] `userData/workflows/<id>.json`（当前）+ `<id>.versions/<n>.json`（快照，≤20 版）+ `userData/workflow-runs/<runId>.json`；API：`create/get/list/update/delete/versions/revertToVersion/history/recordRun`；搜索=名称/标签子串；15+ 单测（含损坏文件容错）。

### Task W3: `agent-workflow-executor.js`（复用工具+审批）
- [ ] 输入：definition + inputs + 运行时依赖 `{ tooling, approval, aiPrompt, emit, signal }`；逐步执行：`{{var}}` 已渲染 → `condition`（简单相等/包含表达式白名单）→ `iterate`（数组变量展开）→ 调 `tooling.execute`（**同审批管道**，事件复用 `tool-call-requested/approval-*`）→ `on_failure: stop|retry(≤3,退避)|skip`；`timeout` 步骤级；**步骤边界暂停**：`pause()` 置标志，下一步前等待 `resume()`/`cancel()`；输出 `{status: success|failed|timeout|cancelled, steps:[{id,name,status,output,error,duration}], context, duration}`；事件 `workflow:event {runId, workflowId, type, step…}`；18+ 单测（假 tooling）。

### Task W4: `agent-workflow-scheduler.js`（cron 纯解析 + 定时器）
- [x] 无外部 cron 依赖：实现 5 字段解析（`* , - /`）→ `nextRunTime(expr, from)`；调度器 `setInterval(60s)` 检查、`listSchedules/getNextExecution/enable/disable`；持久化 `userData/workflow-schedules.json`；12+ 单测（边界：月末/跨日/闰日简化）。

### Task W5: `agent-workflow-generator.js`（AI 生成）
- [ ] `generateFromConversation(messages, summary)`/`generateFromRequirement(text)`：主进程拼 prompt → `llmClient.chatCompletion`（非流式，走 session 选定模型）→ 提取 JSON `{name, description, yaml, explanation}`（容错解析）→ `definition.validate` → 返回 `{yaml, explanation, confidence, valid, errors}`；10+ 单测（假 client，含模型输出夹带 markdown 代码块的清洗）。

### Task W6: 工作流 UI（原生视图）
- [x] `index.html` 新增 `#nav-workflow` + `#workflow-view`（列表/编辑器 textarea+实时验证/执行监视/历史/调度）；`renderer.js` 视图逻辑 + `workflow:event` 处理；preload：`workflowList/workflowCreate/workflowUpdate/workflowDelete/workflowRun/workflowPause/workflowResume/workflowCancel/workflowHistory/workflowGenerate/scheduleList/scheduleCreate/scheduleDelete/onWorkflowEvent`；main：对应 IPC（sender 校验、参数净化）；`style.css` 样式含 night。

### Task W7: e2e + 登记 + 文档
- [x] `tests/agent-workflow.e2e.js`（隔离 userData + 假网关）：创建→验证→运行（含 `workflow_ai_prompt` 步骤）→ 审批卡片（shell 步骤 allow/deny 各一）→ 历史→ 暂停/恢复 → 重启持久化；等待一律 `page.evaluate` 轮询；登记 `test`/`test:e2e`/`check`；手册/清单/`P4` 文档状态同步。

---

## Self-Review 与验收

- **地基验收（M0/M1）**：聊天中模型能发起工具调用→出现审批卡→允许后执行→结果回传→最终回答；拒绝路径可用；技能挂载后影响回答；记忆跨会话注入；压缩真实发生；全部新增/修复测试绿，既有套件不回归（已知并行残留除外）。
- **P4 验收（M2）**：创建 YAML→验证→运行（含审批）→历史/暂停/恢复→cron 调度→AI 生成→重启持久化；e2e 全绿；无 SQLite/execSync/独立页面。
- **风险**：F3 是安全关键（审批不可绕过、editedArgs 白名单）；F7 压缩边界不得拆散 assistant(tool_calls)+tool 配对；W3 复用审批时不得给 `execute_command` 任何"工作流预授权"例外（scope=always 保持）。
