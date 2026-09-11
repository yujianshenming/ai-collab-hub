# Hermes 后端架构重构方案（模块化单体 · 高可靠 · 可扩展）

> 适用范围：ai-collab-hub / Hermes Agent 后端（`server.py` + `hermes_agent.py`）
> 目标定位：单机本地工具起步，但架构具备**水平扩展就绪**能力
> 技术栈约束：保留 **Python + FastAPI**；新增 PostgreSQL（状态兜底）+ 可选 Redis

---

## 1. 重构目标与设计原则

| 维度 | 现状痛点 | 目标 |
|------|----------|------|
| 并发/稳定性 | 同步阻塞，1 请求卡死整个事件循环 | 异步优先，事件循环零阻塞 |
| 扩展性 | 加机器无效、加功能耦合 | 模块清晰、API 无状态、状态外置 → 随时水平扩展 |
| 持久化 | 结果重启即失 | 全部落库，可追溯、可对比 |
| LLM 弹性 | 超时无重试、失败静默切 Mock（毒药开关） | 重试+退避+熔断，失败显式报错 |
| 可观测 | 只有 `print` | 结构化日志 + 指标 + 健康检查 + 告警 |

**核心原则**：
1. **模块化单体（Modular Monolith）** —— 不拆微服务，但按领域切分清晰模块，每个服务可独立测试、独立演进。
2. **异步优先（Async-first）** —— 所有 I/O（尤其是 LLM 调用）必须非阻塞。
3. **状态外置** —— HTTP 层不保存任何任务状态，全部进 DB；API 进程无状态 → 多实例天然可扩展。
4. **故障显式化** —— 杜绝"静默降级"，任何失败都返回结构化错误并记录。
5. **渐进落地** —— 分阶段，每阶段可独立上线、可回滚。

---

## 2. 目标架构图

（见对话内的架构示意图：客户端 → 无状态 API → 弹性 LLM 层 / DB 任务队列表 → Worker 轮询处理 → WebSocket 实时进度）

关键链路：
- **同步链路**：客户端 → FastAPI（无状态，可多 worker）→ 写入 `jobs` 表（status=pending）→ 立即返回 `run_id`。
- **异步链路**：Worker 进程 `SELECT ... FOR UPDATE SKIP LOCKED` 抢job → 执行 harness（分析→生成→仿真→评估→优化）→ 实时写 `runs/transcripts` → 经 WebSocket 推进度。
- **弹性 LLM 层**：httpx 异步 + 每调用超时 + 指数退避重试 + 熔断器 + 响应缓存（按 prompt hash 去重）。

---

## 3. 模块拆分（解决"加功能越来越难"）

当前 `HermesAgent` 是一个"上帝类"，所有逻辑耦合在一个 `run()` 里。重构为以下包结构：

```
hermes/
├── api/                  # FastAPI 路由层（只做协议转换，不含业务）
│   ├── routers/
│   │   ├── runs.py       # 创建/查询/取消 run
│   │   └── ws.py         # WebSocket 进度流
│   ├── deps.py           # 依赖注入（db session, llm client, settings）
│   └── schemas.py        # Pydantic 请求/响应模型
├── core/
│   ├── config.py         # pydantic-settings，环境变量驱动
│   ├── logging.py        # structlog 结构化日志
│   ├── db.py             # SQLAlchemy async engine / session
│   └── security.py       # API Key 鉴权、限流
├── llm/
│   ├── client.py         # 异步 LLM 客户端（httpx + 重试 + 熔断 + 缓存）
│   └── provider.py       # Provider 抽象（OpenAI 兼容 / Mock 显式模式）
├── services/             # 领域服务（核心可扩展点）
│   ├── analysis.py       # 任务分析（TaskAnalyzer）
│   ├── generation.py     # 提示词生成（PromptGenerator）
│   ├── simulation.py     # 仿真引擎（AgentSandbox）
│   ├── evaluation.py     # 评估（Evaluator）
│   ├── optimization.py   # 优化（Optimizer）
│   └── orchestrator.py   # 编排：把上面串成一次 harness run
├── worker/
│   └── runner.py         # 后台任务处理循环（DB 队列表）
├── models/               # SQLAlchemy ORM 模型
└── main.py               # FastAPI 应用装配
```

**为什么这样拆就能"加功能不难"**：
- 每个 `services/*` 是纯函数式领域服务，输入输出明确，**可单独单测、可单独替换模型**。
- 新增能力（例如"支持多种评估维度"）只在 `evaluation.py` 内改，不波及 API 层。
- `orchestrator.py` 用显式步骤编排，步骤可插拔、可并行、可重试。

---

## 4. 异步化与请求生命周期（解决"卡死/无法扩展"）

### 4.1 异步弹性 LLM 客户端（最关键的一改）

替换阻塞的 `urllib` 实现，核心要点：
- **每调用超时**（如 60s），绝不无限等待；
- **指数退避重试**（最多 3 次，base=1s）；
- **熔断器**（连续失败 N 次后快速失败，避免雪崩）；
- **响应缓存**（按 `model + messages hash` 去重，省成本省延迟）；
- **去掉 sticky mock 毒药开关**：Mock 仅作为显式配置模式，重试耗尽后返回结构化错误，绝不偷偷切 Mock 还假装成功。

```python
# llm/client.py（示意）
import httpx, hashlib, json
from tenacity import retry, stop_after_attempt, wait_exponential
import pybreaker

breaker = pybreaker.CircuitBreaker(fail_max=5, reset_timeout=60)

class AsyncLLMClient:
    def __init__(self, settings, cache):
        self.cfg = settings
        self.cache = cache  # Redis 或 DB -backed
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(60.0))

    def _cache_key(self, messages, temperature):
        payload = json.dumps({"m": self.cfg.model, "t": temperature,
                              "msgs": messages}, ensure_ascii=False)
        return "llm:" + hashlib.sha256(payload.encode()).hexdigest()

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, max=8))
    @breaker
    async def chat(self, messages, temperature=0.35):
        key = self._cache_key(messages, temperature)
        hit = await self.cache.get(key)
        if hit:
            return hit

        if self.cfg.mock_mode:           # Mock 必须是显式开关，而非失败兜底
            return self._mock(messages)

        resp = await self._client.post(
            self.cfg.base_url.rstrip("/") + "/chat/completions",
            json={"model": self.cfg.model, "messages": messages,
                  "temperature": temperature},
            headers={"Authorization": f"Bearer {self.cfg.api_key}"},
        )
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        await self.cache.set(key, content, ttl=3600)
        return content
```

### 4.2 基于数据库的队列表（单机零额外依赖，扩展就绪）

不引入 Redis 也能做可靠队列：用一个 `jobs` 表 + `SKIP LOCKED` 行锁，Worker 安全地抢任务。这是经典可靠的"数据库队列"模式（类似 Oban / delayed_job）。

```python
# worker/runner.py（示意核心循环）
async def claim_job(session):
    # 原子地认领一个 pending job，多 worker 并发安全
    row = await session.execute(
        text("SELECT id FROM jobs WHERE status='pending' "
             "ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED"),
    )
    jid = row.scalar_one_or_none()
    if jid:
        await session.execute(
            text("UPDATE jobs SET status='running', claimed_at=now() "
                 "WHERE id=:id"), {"id": jid})
        await session.commit()
    return jid

async def loop():
    while True:
        async with db.session() as s:
            jid = await claim_job(s)
            if jid:
                await process_run(jid)   # 调用 orchestrator
            else:
                await asyncio.sleep(1)   # 空闲轮询
```

**扩展性论证**：API 进程完全无状态（状态都在 PostgreSQL），所以你可以直接起 **N 个 API 实例 + M 个 Worker 实例**，靠 `SKIP LOCKED` 天然分摊负载——这就是"水平扩展就绪"，而当前单机部署无需任何改动即可享受。

### 4.3 实时进度（WebSocket）

长任务进度通过 WebSocket 推送，避免前端轮询风暴：

```python
# api/routers/ws.py
@router.websocket("/ws/runs/{run_id}")
async def progress(ws: WebSocket, run_id: str):
    await ws.accept()
    async for evt in subscribe_run(run_id):   # 订阅 DB 变更或 Redis pub/sub
        await ws.send_json(evt)               # {stage, progress, transcript_delta}
```

---

## 5. 持久化设计（解决"结果丢失无记录"）

核心表（PostgreSQL）：

```sql
CREATE TABLE jobs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payload       JSONB NOT NULL,            -- 原始请求参数
    status        TEXT NOT NULL DEFAULT 'pending',  -- pending/running/done/failed
    claimed_at    TIMESTAMPTZ,
    created_at    TIMESTAMPTZ DEFAULT now(),
    finished_at   TIMESTAMPTZ
);
CREATE INDEX idx_jobs_status ON jobs(status) WHERE status='pending';

CREATE TABLE runs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id        UUID REFERENCES jobs(id),
    task_summary  TEXT,
    threshold     INT,
    status        TEXT DEFAULT 'running',
    created_at    TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE rounds (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id        UUID REFERENCES runs(id),
    round_number  INT,
    trainer_prompt TEXT,
    evaluation    JSONB,                     -- score / dimensions / diagnosis
    created_at    TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_rounds_run ON rounds(run_id);

CREATE TABLE transcripts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id      UUID REFERENCES rounds(id),
    speaker       TEXT,
    role          TEXT,
    content       TEXT,
    seq           INT
);
CREATE INDEX idx_transcripts_round ON transcripts(round_id, seq);

CREATE TABLE llm_cache (
    key           TEXT PRIMARY KEY,
    value         TEXT,
    expires_at    TIMESTAMPTZ
);
```

这样每次 harness 运行都有完整的 `run → rounds → transcripts → evaluation` 历史，可对比、可复现、可回放。

---

## 6. LLM 弹性层（解决"调用不稳定"）

已在 §4.1 给出客户端骨架。补充策略：
- **超时分级**：分析/生成类单次调用 60s；仿真多轮调用按轮次累加预算。
- **重试不重试写操作**：LLM 是只读推理，重试安全。
- **熔断后行为**：熔断打开时直接返回 `503 LLM_UNAVAILABLE`，并记录指标告警，**绝不静默降级**。
- **缓存命中即跳过**：相同 prompt 不重复花钱，也天然幂等。

---

## 7. 安全与配置（解决"明文密钥/无鉴权"）

- **配置**：`core/config.py` 用 `pydantic-settings`，全部走环境变量，杜绝硬编码路径与密钥；`config.json` 中的 `api_key` 改为环境变量 `HERMES_API_KEY`。
- **鉴权**：本地工具至少加一个 Bearer API Key 中间件（为后续内部多人使用铺路）。
- **限流**：`slowapi` 对 `/api/*` 做基础限流，防止单客户端打爆。
- **输入校验**：请求体全部 Pydantic 校验；上传文件限制大小（如 ≤ 10MB）与类型白名单。
- **密钥**：API Key 不落库、不进日志；日志中脱敏。

---

## 8. 可观测性（解决"缺监控告警"）

- **结构化日志**：`structlog` 输出 JSON，含 `run_id`/`stage`/`latency` 等上下文字段，便于检索。
- **指标**：`prometheus-fastapi-instrumentator` 暴露 `/metrics`（QPS、P99 延迟、LLM 调用成功率、队列积压长度、熔断状态）。
- **健康检查**：`/health` 返回 DB/LLM 可达性；`/ready` 用于优雅上下线。
- **告警规则**：队列积压 > N、LLM 错误率 > X%、熔断打开 → 触发本地日志告警（后续可接邮件/企微）。

---

## 9. 落地路线图（分阶段，低风险）

| 阶段 | 内容 | 产出 / 价值 |
|------|------|------------|
| **Phase 0** | 项目脚手架：`core/config.py`、`core/logging.py`、`core/db.py`、包结构 | 统一配置与日志底座 |
| **Phase 1** | 异步 LLM 客户端 + 重试/熔断/缓存 + PostgreSQL 持久化 + DB 队列表 + Worker | **最大收益**：异步不卡死、结果不丢、扩展就绪 |
| **Phase 2** | `services/*` 拆分、`orchestrator` 编排、WebSocket 进度 | 模块清晰、前端实时进度 |
| **Phase 3** | 安全（鉴权/限流/校验）、可观测（指标/告警） | 生产可用的稳定性与监控 |
| **Phase 4** | 水平扩展验证：起多 API + 多 Worker 实例压测；可选引入 Redis 作为 broker/cache | 验证"加机器真有用" |

> 建议优先级：**Phase 1 是必做且收益最高**，它同时解决了"卡死/扩展/不稳定/结果丢失"四个核心痛点。

---

## 10. 关键权衡与风险

- **数据库队列 vs Redis 队列**：单机零依赖选 DB 队列（已实现 `SKIP LOCKED`）；若任务量极大、轮询成瓶颈，Phase 4 平滑切换到 Redis broker，API/Worker 代码几乎不动。
- **Mock 模式**：保留但改为**显式配置**，不再作为失败兜底，避免"假数据污染"。
- **PostgreSQL 依赖**：若坚持"零外部依赖纯本地"，PostgreSQL 可降级为 SQLite（asyncpg→aiosqlite），代价是失去 `SKIP LOCKED`，需改用单 Worker + 应用层锁——扩展能力打折但单机完全可用。
- **迁移成本**：现有 `HermesAgent` 逻辑可整体平移进 `services/orchestrator.py`，业务语义不变，主要工作量在"异步化 + 落库 + 拆层"，而非重写算法。

---

## 11. 一句话总结

> 把"单进程同步阻塞的脚本式服务"，重构成"无状态异步 API + 数据库兜底队列 + 弹性 LLM 层 + 全量持久化 + 可观测"的模块化单体——**今天单机就能跑稳，明天加实例就能扛量**。
