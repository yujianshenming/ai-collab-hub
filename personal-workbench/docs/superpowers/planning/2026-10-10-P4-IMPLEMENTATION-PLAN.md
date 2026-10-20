# P4 工作流自动化系统 - 实现计划书

**版本**: 1.0  
**状态**: M0/M1 已完成；P4 将按 merged 计划（`plans/2026-10-10-foundation-p2p3-and-workflow-p4.md` §M2）实施 ✏️  
**工期**: 14-18 天  
**子代理**: 4 个 Sonnet 5.5  
**基准**: P3 完成 → 立即启动

---

## 快速概览

| 任务 | 代码文件 | 工期 | 子代理 |
|------|---------|------|--------|
| **Task 1** | Workflow 定义验证 | 3-4 天 | Agent A |
| **Task 2** | Workflow 执行引擎 | 4-5 天 | Agent A |
| **Task 3** | Workflow 管理器 | 3-4 天 | Agent B |
| **Task 4** | Workflow 调度器 | 3-4 天 | Agent B |
| **Task 5** | AI 工作流生成 | 3-4 天 | Agent C |
| **Task 6** | UI 集成 | 2-3 天 | Agent C |
| **Task 7** | 集成验证 | 2-3 天 | Agent D |

---

## Task 1: Workflow 定义 & 验证

**文件**: `agent-workflow-definition.js`  
**工期**: 3-4 天

### 需求

```javascript
// API
WorkflowDefinition.fromYaml(yamlContent)  // 解析 YAML
definition.validate()                      // 验证
definition.getSteps()                      // 获取步骤
definition.getDependencies(stepId)         // 依赖分析
definition.renderTemplate(template, ctx)   // 变量渲染
```

### 验证规则

- ✔ name, steps 必需
- ✔ type 枚举: shell, git, http, ai, github, slack
- ✔ 依赖无环（可拓扑排序）
- ✔ 变量引用存在
- ✔ 超时是正整数

### 测试

15+ 用例覆盖：有效 YAML、无效格式、循环依赖、变量引用、错误消息

---

## Task 2: Workflow 执行引擎

**文件**: `agent-workflow-executor.js`  
**工期**: 4-5 天

### 需求

```javascript
// API
executor.execute(inputs)      // 执行工作流 → {status, steps, duration}
executor.pause()              // 暂停
executor.resume()             // 恢复
executor.cancel()             // 中止
executor.getProgress()        // 查询进度

// 返回
{
  status: "success",          // success | failed | timeout | cancelled
  steps: [{
    id, name, status, output, error, duration, completedAt
  }],
  context: { ... },           // 最终状态
  duration: 2340              // 毫秒
}
```

### 工具类型

| Type | 处理 | 返回 |
|------|------|------|
| shell | execSync | {stdout, stderr, exitCode} |
| git | git CLI | {status, output} |
| http | fetch | {statusCode, body} |
| ai | Claude API | {response, tokens} |
| github | GitHub API | {response} |
| slack | Slack API | {response} |

### 错误处理

- `continue_on_error: true` - 忽略错误继续
- `retry: N` - 失败重试（指数退避）
- `timeout: sec` - 超时中止
- `on_failure` hook - 全局错误处理

### 测试

18+ 用例：顺序执行、并行执行、依赖解析、错误恢复、超时、取消、工具 mock

---

## Task 3: Workflow 管理器

**文件**: `agent-workflow-manager.js`  
**工期**: 3-4 天

### 需求

```javascript
// CRUD
manager.createWorkflow(name, yamlContent, metadata)
manager.getWorkflow(id)
manager.listWorkflows(filter)
manager.updateWorkflow(id, yamlContent)
manager.deleteWorkflow(id)

// 执行
manager.executeWorkflow(id, inputs)
manager.getExecutionHistory(workflowId, limit)
manager.getExecutionDetails(executionId)

// 版本
manager.getVersions(workflowId)
manager.revertToVersion(workflowId, versionNumber)

// 搜索
manager.search(query, filters)
```

### SQLite Schema

```sql
workflows (id, name, yaml_content, author, tags, created_at, updated_at)
workflow_versions (version_id, workflow_id, yaml_content, version_number, created_at, created_by)
executions (execution_id, workflow_id, status, inputs, outputs, error, duration, started_at, completed_at)
```

### 测试

15+ 用例：CRUD 操作、版本管理、执行历史、搜索过滤

---

## Task 4: Workflow 调度器

**文件**: `agent-workflow-scheduler.js`  
**工期**: 3-4 天

### 需求

```javascript
// API
scheduler.scheduleWorkflow(workflowId, cronExpr, defaultInputs)
scheduler.unscheduleWorkflow(scheduleId)
scheduler.triggerWorkflow(workflowId, inputs)
scheduler.listSchedules()
scheduler.getNextExecution(scheduleId)
```

### Cron 格式 (5 字段)

```
分  时  日  月  周
0   9   *   *   *       # 每天 9:00
0   9   *   *   1-5     # 周一-五 9:00
*/5 *   *   *   *       # 每 5 分钟
0   0   1   *   *       # 每月 1 号午夜
```

### SQLite Schema

```sql
schedules (schedule_id, workflow_id, cron_expression, enabled, inputs, created_at, next_run, last_run)
```

### 测试

12+ 用例：Cron 解析、下次执行计算、定时触发、历史记录

---

## Task 5: AI 工作流生成器

**文件**: `agent-workflow-generator.js`  
**工期**: 3-4 天

### 需求

```javascript
// API
generator.generateFromConversation(messages, summary)  // {yaml, explanation, confidence}
generator.generateFromRequirement(requirement)        // {yaml, explanation}
generator.optimizeWorkflow(yaml)                      // {optimizedYaml, suggestions}
generator.validateGenerated(yaml)                     // {valid, errors, warnings}
```

### 流程

```
1. 对话/需求 → 总结关键任务
2. 提取步骤和依赖关系
3. AI Prompt 生成 YAML
4. 结构化输出（JSON Schema）
5. 验证生成的 YAML
6. 返回 YAML + 解释 + 信心指标
```

### AI Prompt 模板

```
根据以下对话，生成工作流 YAML。
要求:
- 工作流名称描述性
- 每个步骤有清晰 id、name、type
- 依赖关系正确且无环
- 包含错误处理

对话摘要:
{{summary}}

返回 JSON: {name, description, yaml, explanation}
```

### 测试

10+ 用例：生成有效 YAML、依赖正确、类型合法、变量一致

---

## Task 6: UI 集成

**文件**: `workflow-panel.html` + `workflow-panel.js`  
**工期**: 2-3 天

### 需求

- ✔ 工作流列表视图（状态 badge）
- ✔ YAML 编辑器（实时验证）
- ✔ 执行监控（步骤进度、输出、错误）
- ✔ 执行历史（时间戳、耗时、状态）
- ✔ 调度管理（Cron 设置、下次执行）

### 主要操作

- 创建、编辑、删除工作流
- 保存前验证 + 错误提示
- 一键执行
- 实时进度显示
- 步骤详情（输入/输出/耗时）
- 错误日志
- 历史导出

### 界面框架

```
┌─ Workflow Manager ─────────────────┐
│ [新建] [导入] [搜索...]              │
│ ┌─ List ──────────────────────────┐│
│ │ • code-review (✅ 上次成功)      ││
│ │ • backup (⏰ 计划中)             ││
│ │ • deploy (❌ 失败)               ││
│ └─────────────────────────────────┘│
│ [编辑] [运行] [删除]                │
└────────────────────────────────────┘

┌─ Editor ──────────────────────────┐
│ code-review.yaml                  │
│ [YAML 编辑区, 实时验证]            │
│ [保存] [验证] [生成] [执行]        │
└────────────────────────────────────┘

┌─ Execution ───────────────────────┐
│ checkout (✅ 12s)                 │
│ test (✅ 45s)                      │
│ coverage (✅ 8s)                   │
│ review (⏳ 30s...)                 │
│ comment (⏳ pending)               │
│ 总耗时: 1m 35s / 预计 2m 15s      │
└────────────────────────────────────┘
```

### 测试

8 个 E2E：编辑保存、验证反馈、执行监控、历史查看

---

## Task 7: 集成验证

**文件**: `tests/agent-workflow-integration.e2e.js`  
**工期**: 2-3 天

### 核心场景

```javascript
✔ 执行包含 AI 步骤的完整工作流
✔ 工作流失败时触发 on_failure hook
✔ Cron 调度按时触发工作流
✔ 从对话历史生成有效工作流
✔ 多个工作流并发执行
✔ 超时被正确中止
✔ 暂停后能恢复执行
✔ 与 P3 Skills/Memory 无冲突
✔ 执行延迟 < 100ms（定时）
✔ 并发工作流不相互干扰
✔ 大型工作流（50+ 步骤）可正确执行
✔ 工作流版本回退正常工作
```

### 性能基准

| 指标 | 目标 | 测试方法 |
|------|------|---------|
| 工作流启动 | < 50ms | 时间戳测量 |
| 步骤转换 | < 100ms | 步骤间延迟 |
| Cron 触发 | < 200ms | 定时精准度 |
| 历史查询 | < 500ms | 数据库查询 |

### 验收标准

- ✅ 740+ 测试全通过
- ✅ 覆盖率 ≥ 80%
- ✅ 无 CRITICAL 审查问题
- ✅ 性能达标
- ✅ 集成无冲突

---

## 并行执行方案

```
时间轴 (天)
┌─────────────────────────────────────────────────┐
│ 1-4   [Task 1+2]  [Task 3+4]  [Task 5+6]  [Task 7 监控]
│       Agent A     Agent B     Agent C     Agent D
│
│ 5-8   [Task 1+2 收尾]  [继续并行...]
│
│ 9-12  [Task 5+6 继续]  [Task 7 开始]
│
│ 13-16 [集成验证、测试、修复]  ← Agent D 主导
│
│ 17-18 [最终检查、文档、发布] ← 主会话
└─────────────────────────────────────────────────┘

预期完成: 14-18 天
```

---

## 代码布局

```
personal-workbench/
├── agent-workflow-definition.js          ← Task 1
├── agent-workflow-executor.js            ← Task 2
├── agent-workflow-manager.js             ← Task 3
├── agent-workflow-scheduler.js           ← Task 4
├── agent-workflow-generator.js           ← Task 5
├── workflow-panel.html                   ← Task 6
├── workflow-panel.js
├── tests/
│   ├── agent-workflow-definition.test.js
│   ├── agent-workflow-executor.test.js
│   ├── agent-workflow-manager.test.js
│   ├── agent-workflow-scheduler.test.js
│   ├── agent-workflow-generator.e2e.js
│   └── agent-workflow-integration.e2e.js
├── data/
│   └── workflows.db                      ← SQLite
└── docs/superpowers/
    ├── specs/2026-10-10-P4-WORKFLOW-DESIGN.md  ← 设计文档
    └── planning/2026-10-10-P4-IMPLEMENTATION-PLAN.md  ← 本文
```

---

## 集成检查项

### 与 P3 的兼容性

- ✅ Skill 系统：工作流中可使用 Skill
- ✅ Memory 系统：工作流可读写记忆
- ✅ Context 压缩：工作流执行时自动压缩
- ✅ 项目摘要：工作流可访问元数据

### agent-runtime.js 修改

```javascript
// 导入 P4 模块
const WorkflowManager = require('./agent-workflow-manager.js');
const WorkflowScheduler = require('./agent-workflow-scheduler.js');

// 初始化
this.workflowManager = new WorkflowManager('./data/workflows.db');
this.workflowScheduler = new WorkflowScheduler(this.workflowManager);

// 工具注册
const toolRegistry = {
  shell: { handler: execSync, ... },
  ai: { handler: this.callAI.bind(this), ... },
  ...
};

// 处理 /workflow 命令
if (msg.includes('/workflow')) {
  return await this.handleWorkflowCommand(msg);
}
```

---

## 代码质量标准

- ✅ 文件大小 < 800 行
- ✅ 函数大小 < 50 行
- ✅ 100% 中文注释
- ✅ 无硬编码常数
- ✅ 完整错误处理
- ✅ 所有公共方法验证输入

---

## 测试统计

| Task | 单元测试 | E2E | 总计 |
|------|---------|-----|------|
| 1 | 15 | - | 15 |
| 2 | 18 | - | 18 |
| 3 | 15 | - | 15 |
| 4 | 12 | - | 12 |
| 5 | - | 10 | 10 |
| 6 | - | 8 | 8 |
| 7 | - | 20 | 20 |
| **合计** | **60** | **38** | **98+** |

**目标**: npm test 通过 **740+ 用例** (P1-P3: 610 + P4: 98+)

---

## 交付检查清单

### Task 1
- [ ] agent-workflow-definition.js 完成
- [ ] 15+ 测试通过
- [ ] YAML 格式文档

### Task 2
- [ ] agent-workflow-executor.js 完成
- [ ] 18+ 测试通过
- [ ] 工具类型文档

### Task 3
- [ ] agent-workflow-manager.js 完成
- [ ] 15+ 测试通过
- [ ] SQLite schema 初始化脚本

### Task 4
- [ ] agent-workflow-scheduler.js 完成
- [ ] 12+ 测试通过
- [ ] Cron 表达式参考

### Task 5
- [ ] agent-workflow-generator.js 完成
- [ ] 10 个 E2E 通过
- [ ] AI Prompt 模板

### Task 6
- [ ] workflow-panel.html/js 完成
- [ ] 8 个 E2E 通过
- [ ] UI 功能验证

### Task 7
- [ ] 集成测试全通过
- [ ] 性能基准报告
- [ ] 最终统计：740+/740+ ✅

---

## 成功标准

✅ **所有 7 个 Task 完成**  
✅ **740+ 测试全通过**  
✅ **代码审查通过**  
✅ **性能达标**  
✅ **与 P3 无冲突**  
✅ **可用于 P5+ 后续阶段**  

---

**计划版本**: 1.0  
**准备状态**: ✅ **就绪** - 可交给其他大模型执行  
**相关文档**: `2026-10-10-P4-WORKFLOW-DESIGN.md` (详细设计)  
**更新时间**: 2026-10-10 16:50 UTC
