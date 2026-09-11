# Hermes 后端重构 — Task #6 + #7 落地总结

## 目标
消除 API「卡死」根源，并把弹性 LLM 客户端真正接入业务代码：
- **Task #6**：让 `OpenAICompatibleClient` 复用 Phase 1 的 `AsyncLLMClient`（重试/熔断/缓存/httpx 异步），并**彻底移除「sticky mock」毒药开关**。
- **Task #7**：把 `/api/start-harness` 从「同步阻塞跑完才返回」改为「立即返回 `run_id`，后台执行 + 轮询」。

## 关键改动

### 1. `hermes_agent.py` — `OpenAICompatibleClient` 重写
- 保留同步 `chat(messages) -> str` 契约，**上层 5 个组件（TaskAnalyzer / PromptGenerator / AgentSandbox / Evaluator / Optimizer）零改动**，12 个既有纯函数测试不受影响。
- 真实分支：`asyncio.run(self._achat(...))` 委托给 `AsyncLLMClient`，配置从 `config.json` + `HERMES_*` 环境变量构建。
- Mock 分支：保留原 `_mock_response`（向后兼容），仅当显式 `HERMES_MOCK_MODE` / `HERMES_FORCE_MOCK` 或**无 config** 时进入。
- **毒药开关已删除**：真实调用失败 → 抛 `LLMUnavailable`，不再静默切 mock 永久污染后续请求。
- 删除旧的阻塞 `urllib` 调用与 `force_mock` 残留。

### 2. `server.py` — 端点后台化
- `POST /api/start-harness`：存 `run_id`（`status=pending`）后**立即返回**。
- 用 **daemon 线程**跑 `HermesAgent.run`（而非在 async 端点里同步阻塞）。这保证 API 事件循环完全不被 harness 触碰——连 `chat()` 内的 `asyncio.run` 都在 worker 线程执行，**从根上杜绝「卡死」**。
- 新增进程内 `jobs` 存储 + `GET /api/runs/{run_id}` 轮询接口（含 404）。
- 失败时记录 `failed` 状态与错误，而非让进程崩溃。
- 注：水平扩展所需的 PostgreSQL DB 队列表（SKIP LOCKED）属于 Phase 4，本期按「单机本地工具」务实落地。

## 自测结果
- 新增 `tests/python/test_openai_client_integration.py`（3 例：mock 兼容 / 真实委托 / 失败显式抛出不静默）。
- 改写 `tests/python/test_server.py` 改为轮询 run 端点（含「立即返回 run_id」「404」「阈值钳制」）。
- **最终 `pytest tests/python` → 30 passed，0 失败（原 18 + 新增 12），零回归。**

## 过程中踩的坑
- 本机运行时疑似设置了 mock 环境变量，真实分支测试须 `delenv` 才能稳定复现。
- `asyncio.create_task` 在 `TestClient`（anyio portal）下不会被调度，导致后台任务永远不执行、轮询超时；改用 `threading.Thread(daemon=True)` 既保证可测，也更彻底地隔离事件循环。

## 后续（待用户确认）
- Phase 4：PostgreSQL DB 队列表 + Worker（`SKIP LOCKED`）替换进程内 `jobs`，实现多实例水平扩展与运行态持久化。
- Phase 2/3：拆分 `services/*` + WebSocket 实时进度；Bearer 鉴权、限流、Prometheus `/metrics`、健康检查。
