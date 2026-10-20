# Token 统计原生化为工作台功能（去掉 tokenbox-bridge.exe 依赖）

Written against: 分支 `codex/personal-workbench-redesign`，工作台 `personal-workbench/`。

参考实现：`C:\Users\24391\Documents\tokenbox`（Tauri 2 + Rust）的 scanner / pricing / storage / commands / relay 与 `tokenbox-bridge.exe` 协议。本设计把工作台当前通过 sidecar 进程调用的 Token 统计能力移植为工作台自身的纯 JS 模块；不修改 TokenBox 桌面项目。

## 1. 目标与非目标

### 目标

- 工作台「Token 统计」视图在没有任何外部 exe、没有 TokenBox 安装、没有 SQLite 数据库的机器上完整可用。
- 保留现有全部能力：概览与筛选（provider / 日期范围）、模型用量、每日用量、事件级 evidence、源日志审计（PASS/ATTENTION 与逐项指标）、看板导出（JSON/CSV）、中转站导入（JSON/CSV，自动识别）、逐字段对账与导出、备份、带备份的账本重建。
- 渲染层与用户可见行为不变；`preload.js` 暴露的 API 名称与参数不变，`renderer.js` 只做文字层面的修正。

### 非目标

- 不移植自定义价格设置 / 价格档位 UI（工作台从未暴露 `get_price_settings` / `save_price_setting`）。
- 不读写 TokenBox 桌面应用的 `%LOCALAPPDATA%\TokenBox\tokenbox.db`，不做历史数据迁移；工作台从本机日志重建自己的账本。
- 不保留 `sidecars/`、`TOKENBOX_BRIDGE_PATH` 或任何 exe 查找逻辑。
- 不新增界面功能（不改表格列、不加按钮）。

## 2. 现状与问题

- `main.js` 通过 `tokenboxBridge` 子进程栈（`tokenboxBridgeCandidates` / `startTokenboxBridge` / `requestTokenboxBridge`，main.js:1090-1235）启动 `tokenbox-bridge.exe`，11 个 `tokenbox:*` IPC 全部经由 `callTokenboxBridge` 代理（main.js:5461-5565）。
- 该 exe 在四个候选路径（环境变量、`sidecars/`、TokenBox `target/release` 的 msvc/gnu 变体）与打包资源中当前均不存在；本机 Rust 只有 MSVC 工具链且缺少 VS C++ 链接器，Git 自带的 `/usr/bin/link.exe` 还会误导构建脚本的 `commandExists("link.exe")`，因此现状是该功能整体不可用。
- 结论：功能价值 100% 依赖一个外部二进制，而构建/分发链路已断。改为工作台内实现即可根除该依赖。

## 3. 架构

四个 CommonJS 模块放在 `personal-workbench/` 根目录，与 `diagnostics-*.js`、`training-*.js` 等文件同级，风格统一（`'use strict'`、末尾 `module.exports`）：

| 模块 | 职责 | 依赖 |
| --- | --- | --- |
| `tokenbox-scanner.js` | 发现日志文件、按游标增量解析 JSONL、生成事件与 `event_id`、审计式全量重读 | 无（纯函数 + fs） |
| `tokenbox-pricing.js` | 模型别名归一化、长上下文倍率、定点金额计算与格式化 | `assets/tokenbox/*.json` |
| `tokenbox-store.js` | 账本/游标/中转站/状态文件的读写与备份 | fs、path |
| `tokenbox-core.js` | 编排十项能力，输入输出与 bridge 协议逐字段一致 | 上述三个模块 |

价格资产复制为工作台版本化文件：

- `personal-workbench/assets/tokenbox/pricing-catalog.json` ← `tokenbox/pricing/catalog.json`（Rust 侧 `include_str!` 实际指向 TokenBox **根目录** `pricing/`，不是 `src-tauri/pricing/`）
- `personal-workbench/assets/tokenbox/pricing-aliases.json` ← `tokenbox/pricing/aliases.json`

复制后工作台对该目录有完整所有权，运行时不再读取 TokenBox 项目路径。每个文件保留原 `version` / `captured_at` 字段，更新价格即更新这两个文件。

`tokenbox-core.js` 导出的方法名、参数与返回结构与 bridge 协议一致：

`refresh_dashboard`、`get_dashboard`、`get_evidence`、`export_dashboard`、`get_audit_summary`、`export_audit_report`、`import_relay`、`get_reconciliation`、`export_reconciliation`、`backup_database`、`rebuild_usage_ledger`。

## 4. 模块规格

### 4.1 tokenbox-scanner.js

移植 `tokenbox/src-tauri/src/scanner/{mod,codex,claude}.rs` 的语义，逐条对齐：

- **完整行才处理**：缓冲区按 `\n` 切分，只有以换行结束的行才解析；行尾残片计入 `pending_bytes`。
- **游标**：每个文件保存 `{ offset, last_cumulative, session_id, model, request_id }`；`offset` 为该文件已消费字节数；若文件当前大小小于 `offset`（日志被截断/轮转），游标整体重置并从 0 重扫。
- **事件标识**：`event_id` 与 Rust 实现逐字节一致——provider 标识、NUL 分隔、`source_file_hash`、offset 的小端 u64 字节，最后是**规范化 JSON**（`serde_json::Value` 序列化结果：对象键按字节序排序、忽略原始空白与转义写法）的文本做 sha256。实现时以 `scanner/mod.rs::event_id` 为准，JS 侧必须复刻 canonical 序列化，不能直接哈希原始行字符串。`source_file_hash` 为「路径字符串把 `/` 替换为 `\` 后的 sha256」十六进制。Claude 有 `message.id` 时改用 keyed hash：`provider 标识 + NUL + (sessionId 或 source_file_hash) + NUL + message.id`。
- **Claude 解析**（`message.usage` + `message.model` 缺一不可）：`cache_creation.ephemeral_5m/1h_input_tokens` 拆分；存在显式 `cache_creation_input_tokens` 时取 `max(显式值, 5m+1h)`；剩余量补进 5m 桶；全部计数为 0 的记录跳过（不算请求、不建模型行）。逻辑请求身份用 `message.id`，配 `sessionId` 生成 `event_id_for_key`；无 sessionId 时以文件 hash 兜底，防止两个日志文件互相吞并。
- **Codex 解析**：`session_meta` 更新 session_id 并清空累计；`turn_context` 更新 model/request_id；`token_count` 用 `total_token_usage` 与上一游标的差值（`checked_delta`：单计数器回退只把该计数器按重置处理，其余计数器继续作差），无 `total` 时回退 `last_token_usage`；四项差值全 0 跳过；`input = max(0, raw_input − cache_read)`；`context_tokens = total.input + total.cache_write`。
- **审计重读**：`auditSource(path, provider)` 返回 `{ events, raw_events, duplicate_rows, zero_usage_rows, ignored_lines, pending_bytes }`；`raw_events` 为未去重快照，`events` 按 `event_id` 去重后的唯一集合。

### 4.2 tokenbox-pricing.js

移植 `pricing` 模块的解析与计价语义：

- **归一化**：先精确匹配 `aliases.json` 的 `exact` 映射；未命中时按 `prefix_families` 前缀归族；都未命中则返回原始模型名，并计入 `unknown_model_count`。
- **长上下文**：`long_context.threshold_tokens` 与 `context_tokens`（缺省为 `input + cache_read + cache_write`）比较，严格大于才命中；命中后对 `input` / `cache_read` / `cache_write`（含 5m/1h 拆分）/ `output` 分别应用各自倍率，缺失的倍率按 1 计但状态必须显示「长上下文价格待确认」。
- **金额**：定点十进制。内部用 BigInt，比例 1e10；`formatAmount(bigint)` 复刻 `rust_decimal::Decimal::normalize().to_string()`：去掉尾随 0、无小数点时输出整数、负值保留符号、不使用科学计数法。对外金额一律为字符串（当前 `official_cost` / `actual_cost` / `relay_actual_cost` 均是字符串，renderer 用 `formatTokenboxCost` 转数字展示）。
- **每事件计价函数**：`priceEvent(event)` → `{ model_raw, model_normalized, official_cost, actual_cost, cost_status, price_source, lines }`；未定价模型照常返回 token，`official_cost` 为 `null`、`cost_status` 为「未定价」；`actual_cost` 恒为 `null`（真实账单只在 relay 对账里，不向事件分摊）。

### 4.3 tokenbox-store.js

工作台自有存储，全部位于 `app.getPath("userData")/tokenbox/`：

| 文件 | 内容 |
| --- | --- |
| `ledger.ndjson` | 每行一个 `UsageEvent` JSON（含 provider、时间戳、各 token 计数、`event_id`、`source_file_hash`、`source_offset`） |
| `cursors.json` | `{ files: { "<source_file_hash>": ScanCursor } }`（按源文件哈希索引，不保存绝对路径） |
| `relay.ndjson` | 每行一个 `RelayLedgerRecord`（标准化字段 + `source_hash`，不落原始 CSV/JSON 正文） |
| `state.json` | `{ version, last_refresh, last_scan: { files_scanned, files_reused, events_added, pending_bytes } }` |
| `.transaction.json` | 写前完整快照；中断后下次启动据此 roll-forward，恢复未完成的多文件替换 |
| `backups/<ISO 时间戳>-<随机后缀>/` | 上述数据文件的字节副本（含坏行），目录唯一，不覆盖旧备份 |

- 写入使用同目录独占临时文件 + `fsync` + 重命名保证原子性，失败时只删自己的临时文件，绝不先删目标文件。
- 读取时损坏行跳过并计数，返回记录集合；由 core 汇总为警告，不抛异常。账本缺失或损坏而游标仍在时，重置游标以强制重扫去重。
- `backup()` 复制全部数据文件到新建的唯一备份目录并返回路径；重建不清中转站数据（它是导入的独立证据，不是派生数据），且先在内存完成重扫、成功后才提交。
- 无迁移逻辑：首次运行目录为空即视为全新账本。

### 4.4 tokenbox-core.js

对外十一个方法，返回结构与渲染层字段一一对应：

- **`refresh_dashboard({ filter })`** → `{ scan, dashboard }`。流程：发现日志（Codex：`%USERPROFILE%\.codex\sessions`；Claude Code：`%USERPROFILE%\.claude\projects`；递归 `*.jsonl`）→ 逐文件指纹（大小 + mtime 纳秒）未变则跳过并计入 `files_reused` → 变化文件从游标增量解析 → 新事件追加进 `ledger.ndjson` → 更新游标 → 构建看板。
  - `scan` = `{ files_scanned, files_reused, events_added, pending_bytes }`（renderer 只用 `files_scanned` / `events_added`）。
  - `dashboard` = `{ totals, models, daily, warnings, data_as_of }`：
    - `totals` = `{ total_tokens, official_cost, actual_cost, requests, model_count, billable_input_tokens, unknown_model_count, sessions, cost_status, actual_cost_by_currency, actual_currency }`；`billable_input_tokens = input + cache_write + cache_read`。`actual_cost` 只在存在**中转账单**且币种为 USD 时给出，否则为 `null`；不把官方估算冒充实付、不做汇率换算。
    - `models[]` = `{ model（归一化名）, provider（"Codex" / "Claude Code"）, raw_aliases[], requests, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, total_tokens, billable_input_tokens, official_cost, actual_cost }`，按 `official_cost` 降序、再按 model/provider 排序。
    - `daily[]` = `{ date（本地日期）, requests, input_tokens, output_tokens, total_tokens }`，按日期升序（与现 Rust 输出一致；实现时以 `build_dashboard_with_resolver` 的排序为准）。
    - `warnings[]` = 字符串数组：未定价模型、`pending_bytes`、日志目录缺失说明等。
    - `data_as_of` = 事件时间戳最大值（无数据时为空串）。
  - **筛选**：`filter.provider` ∈ `codex` / `claude` / `claude_code`；`from`/`to` 为本地日期（`YYYY-MM-DD`），经 `local_date_bounds` 转成本地零点 → UTC RFC3339 边界比较；事件时间戳缺失时取其前 10 位日期字符兜底。
- **`get_dashboard({ filter })`** → `{ dashboard }`，读活跃账本重算，不触发扫描。
- **`get_evidence({ filter, model, provider })`** → `{ evidence: [...] }`，每行 `{ timestamp, model_normalized, model_raw, total_tokens, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, official_cost, actual_cost, event_id, source_file_hash, source_offset }`，按时间倒序，含未定价模型的 `official_cost`（`"0"`）。
- **`export_dashboard({ filter, format })`** → `{ content, filename }`，`format` ∈ `json` / `csv`；CSV 列与现 `dashboard_csv` 一致（总数、模型、每日三节）。
- **`get_audit_summary({ filter })`** → `{ audit }`，字段沿用渲染层已消费的名字：`status`（`PASS` / `ATTENTION`）、`source_unique_events`、`database_events`（= 活跃账本事件数，名字保留以兼容渲染层）、`missing_event_ids`、`extra_event_ids`、`field_mismatches`、`source_totals.total_tokens`、`database_totals.total_tokens`、`pending_bytes`、`unstable_files`、`source_raw_usage_rows`、`duplicate_rows_collapsed`。逐文件指纹缓存：本次审计内相同文件只完整重读一次；读取期间指纹变化计入 `unstable_files` 且结果不进缓存。
- **`export_audit_report({ filter, format })`** → `{ content, filename }`，`format` ∈ `json` / `md`（Markdown 章节与现输出同构）。
- **`import_relay({ content, format, source_name })`** → `{ import: { records_imported, ... } }`。CSV/JSON 自动识别；字段映射沿用现有导入器；标准化后逐条写 `relay.ndjson`（同 `source_hash` 的记录去重覆盖）；**不持久化原始正文**。
- **`get_reconciliation({ filter })`** → `{ reconciliation }`：`{ status（PASS / ATTENTION / EMPTY）, rows[], token_delta: { total_tokens }, relay_actual_cost, warnings[] }`；行 = `{ date, model, provider, local: { total_tokens, official_cost }, relay: { total_tokens, actual_cost }, token_delta: { total_tokens }, status }`，按 (date, model, provider) 对齐，缺一侧即为 ATTENTION。
- **`export_reconciliation({ filter, format })`** → `{ content, filename }`，`format` ∈ `json` / `csv`。
- **`backup_database()`** → `{ backup_path }`（内部仍叫 backup_database 以保持 IPC/preload 兼容，语义是备份账本目录）。
- **`rebuild_usage_ledger({ provider? })`** → `{ rebuild: { backup_path, scan } }`。流程：备份 → 在内存中对选定来源全量重扫并解析 → 成功后一次性提交账本与游标；解析失败不覆盖旧账本，relay 与未选 provider 的事件保持原样。

## 5. main.js / preload.js / renderer.js / index.html 改动

**main.js**

- 删除整个 bridge 子进程栈（main.js:111-123 的 `tokenboxBridge` 常量与对象、1090-1235 的候选路径/启动/输出处理/请求/状态函数）及 `callTokenboxBridge`。
- 保留 `normalizeTokenboxFilter` / `normalizeTokenboxFormat` / `normalizeTokenboxModel` / `normalizeTokenboxProvider` / `normalizeTokenboxSourceName` 白名单校验（输入仍在系统边界上校验）。
- 11 个 `tokenbox:*` IPC handler 改为 `await tokenboxCore.<method>(params)`，统一 `try/catch` 返回 `{ success: false, error }`；**IPC 通道名、参数名、成功返回结构不变**。
- `tokenbox:status` 返回 `{ available: true, mode: "native" }`；`refresh` / `evidence` 等仍带 `{ success: true, ... }`。
- 启动期不再有任何子进程派生。

**preload.js**：不改（`getTokenboxStatus`、`refreshTokenbox`、`getTokenboxEvidence`、`exportTokenboxDashboard`、`getTokenboxAudit`、`exportTokenboxAudit`、`backupTokenboxDatabase`、`rebuildTokenboxLedger`、`importTokenboxRelay`、`getTokenboxReconciliation`、`exportTokenboxReconciliation`）。

**renderer.js**：`refreshTokenbox` 里的错误文案去掉 exe 提示（`status.available` 现在恒为 true，保留判断但错误信息改为通用失败原因）；把「SQLite」措辞改为「账本」四处（renderer.js:2868、2883、2884、2889）。

**index.html**：`tokenbox-audit` 面板标题「源日志 / SQLite 审计」→「源日志 / 账本审计」（index.html:706）；按钮「备份 SQLite」→「备份账本」（index.html:709）。其余 id 与结构不动。

## 6. 存储与数据流

```
%USERPROFILE%\.codex\sessions\**\*.jsonl ─┐
%USERPROFILE%\.claude\projects\**\*.jsonl ─┤→ scanner → 增量事件 → ledger.ndjson
                                          └→ 游标 cursors.json
中转站文件（文件选择器读取）→ import_relay → relay.ndjson
ledger.ndjson + relay.ndjson → core → dashboard / evidence / audit / reconciliation
backup_database → backups/<唯一时间戳>/
rebuild_usage_ledger → 备份 → 内存全量重扫 → 提交（失败保留旧账本）
```

- 筛选与聚合全部发生在内存中：事件量级（本机 275 个日志文件量级、数万事件）一次全量读入可接受；`loadTokenboxEvidence` 等与 UI 交互同频。
- 备份目录只增不改；重建不清中转站数据。

## 7. 错误处理

- 日志目录不存在 → 空扫描，`warnings` 中说明「未找到 Codex / Claude Code 日志目录」，`available` 仍为 true。
- JSONL 坏行 / 非 JSON 行 → 计入 `ignored_lines` 并进入警告，不中断扫描。
- 账本或游标文件损坏 → 跳过坏行并计数警告；游标无法解析时按全量重扫处理。
- 备份/重建/写入失败 → IPC 返回 `{ success: false, error }`，渲染层在对应状态区标红；重建采用「先备份、内存重扫、后提交」，解析或提交失败时旧账本保持可用。
- 多文件写入以 `.transaction.json` 作为写前快照：中断后下一次读写先按快照恢复，避免出现「事件已写入、游标未推进」或反向的半完成状态。
- 所有文件 IO 使用异步 API，避免阻塞主进程。

## 8. 测试与验收

- **单元测试**（新增，放 `personal-workbench/tests/`）：
  - `tokenbox-scanner.test.js`：Claude 解析（5m/1h 拆分、残余入 5m、零用量跳过、message.id 去重）；Codex 解析（累计差值、回退 `last_token_usage`、单计数器重置、`input = raw − cache_read`）；完整行/残片；游标截断重置；`event_id` 稳定性（同输入同 id、不同文件不同 id）。
  - `tokenbox-pricing.test.js`：别名精确/前缀/未知模型；长上下文倍率；定点金额格式（尾随 0、整数、四位以上小数）。
  - `tokenbox-store.test.js`：账本追加与读取、坏行跳过、备份内容、重置范围（不清 relay）。
  - `tokenbox-core.test.js`：合成日志全流程——首次 refresh 后 totals/models/daily 与手算一致；第二次 refresh 无重复事件；审计 PASS；篡改账本后 ATTENTION 且 `missing_event_ids`/`extra_event_ids` 正确；中转站导入后对账 PASS 与 ATTENTION（token 差异）两分支；rebuild 后事件数与重建前一致。
- **契约测试重写** `tests/tokenbox-integration-contract.test.js`：断言 main.js 不再包含 **TokenBox 子进程逻辑**（候选路径 / `tokenbox-bridge` / `sidecars`；main.js 其他功能仍在用 `child_process`，不做整文件禁令）；四个模块文件存在且导出规定方法；`package.json` 不含 `build:bridge` / `stage:bridge` / bridge `extraResources`；preload 方法名不变；index.html 的 `tokenbox-*` id 不变；`sidecars/` 目录不存在。
- **原生 E2E** `tests/tokenbox-native.e2e.js`：隔离 userData 与合成 `HOME` 下的假 Codex/Claude 日志，走真实 Electron + preload IPC，不用 mock core。覆盖状态、三档筛选、provider 切换、未定价警告、事件证据不含夹具哨兵文本、源日志审计、JSON/CSV 导出、中转站导入与对账、备份、重建后 relay 保留、无 renderer 异常；可选 `TOKENBOX_LIVE_PROBE=1` 只读本机真实日志，产物仍隔离。
- **回归**：`npm test` 全绿；`npm run test:all`（Electron E2E）全绿；`git diff --check` 干净；`git status --short` 无意外文件。
- **机器验收**：在本机真实日志（现有 144 个 Codex + 131 个 Claude 文件）下打开「Token 统计」，7 日/30 日/全部三档筛选与 provider 切换均出数；审计报告实际状态如实记录；导出 JSON/CSV 可打开；中转站导入一份样例文件后对账有行。

## 9. 实施清单（供 writing-plans 展开）

1. 复制价格资产到 `assets/tokenbox/`。
2. 实现并单测 `tokenbox-scanner.js`。
3. 实现并单测 `tokenbox-pricing.js`。
4. 实现并单测 `tokenbox-store.js`。
5. 实现并单测 `tokenbox-core.js`（含导出与对账）。
6. 改写 main.js（删 bridge、接 core、status 常量）、改 index.html/renderer.js 文案。
7. 删除 `scripts/build-tokenbox-bridge.js`、`scripts/stage-tokenbox-bridge.js`、`sidecars/`，清理 `package.json` 脚本与 `extraResources`。
8. 重写契约测试、跑全量测试。
9. 同步 README / PROJECT_HANDBOOK / regression-checklist 的 Token 统计与 sidecar 描述。

## 10. 风险与备注

- **Rust 等价性风险**：`event_id` 的 canonical JSON 序列化、金额 `normalize()` 输出、日期边界与聚合排序是本移植的四个高危点；实现时以 Rust 源码为准逐一对齐，并用固定样例测试锁定。
- **实现期发现的旧桥接缺口**：`tokenbox-bridge.exe` 实际只实现了 `scan_local_logs` / `get_dashboard` / `refresh_dashboard` / `shutdown`，其余方法返回 unsupported。原生版按已确认范围补齐审计、导入对账、备份和重建，不是对旧 exe 的逐行等价复制。
- **性能**：全量首扫约 275 个文件；实现时按需解析，审计的逐文件指纹缓存必须保留（否则每次全量重读会明显变慢）。
- 价格目录更新方式从「TokenBox 项目内更新」变为「工作台内更新两个 JSON」，属于接受的维护成本。
