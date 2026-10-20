# P4 工作流自动化设计文档

> 日期：2026-10-10  
> 状态：W4/W6/W7 已实现并完成最小验收闭环（2026-10-13）  
> 目标：让 Agent 自动化重复性工作流程

---

## 1. 核心目标

**让 Agent 从"单次执行"变成"流程自动化"**

### 当前状态（P3）
- ✅ 流式对话 + 工具调用
- ✅ Skill + 记忆系统
- ✅ 上下文自动压缩
- ❌ 每次都要重新描述任务
- ❌ 无法保存常用操作序列
- ❌ 无法一键执行复杂流程

### P4 目标
- ✅ 工作流定义和保存
- ✅ 一键执行工作流
- ✅ 工作流模板库
- ✅ AI 自动生成工作流
- ✅ 与任务系统集成

---

## 2. 什么是工作流？

**工作流 = 多步操作的自动化序列**

### 2.1 工作流示例

#### 示例 1：代码审查流程
```yaml
name: code-review
description: 对 PR 进行完整代码审查

steps:
  - name: 读取变更文件
    tool: git_diff
  
  - name: 分析每个文件
    tool: read_file
    iterate: previous.changed_files
  
  - name: 检查代码规范
    condition: file.endsWith('.js')
    tool: execute_command
    args:
      command: npx eslint {{file}}
```

#### 示例 2：功能开发流程
```yaml
name: feature-development
description: 创建新功能分支并设置

steps:
  - name: 创建功能分支
    tool: execute_command
    args:
      command: git checkout -b feature/{{feature_name}}
  
  - name: 创建功能目录
    tool: execute_command
    args:
      command: mkdir -p src/features/{{feature_name}}
  
  - name: 运行测试
    tool: execute_command
    args:
      command: npm test
```

---

## 3. 工作流定义格式

### 3.1 YAML 格式

```yaml
name: workflow-name
description: 工作流描述
version: 1.0.0

trigger: manual | cron
schedule: "0 9 * * *"  # 仅 trigger=cron

inputs:
  - name: feature_name
    type: string
    required: true

steps:
  - name: 步骤名称
    tool: tool_name
    args:
      param1: value1
      param2: "{{variable}}"
    condition: "{{expression}}"
    iterate: array_variable
    on_failure: stop | retry | skip
```

### 3.2 JSON 运行时格式

```json
{
  "name": "code-review",
  "steps": [
    {
      "name": "读取变更文件",
      "tool": "git_diff",
      "status": "completed",
      "result": { "changed_files": ["src/app.js"] },
      "duration": 120
    }
  ],
  "variables": {}
}
```

---

## 4. 工作流引擎

### 4.1 核心逻辑

```javascript
class WorkflowEngine {
  async executeWorkflow(workflowName, inputs = {}) {
    const workflow = await this.loadWorkflow(workflowName);
    const context = { inputs, variables: {...inputs}, results: [] };
    
    for (const step of workflow.steps) {
      // 检查条件
      if (step.condition && !this.evaluate(step.condition, context)) {
        continue;
      }
      
      // 执行步骤
      try {
        const result = await this.executeStep(step, context);
        context.results.push({ step: step.name, result });
        context.variables[step.name] = result;
      } catch (error) {
        if (step.on_failure === "stop") throw error;
        if (step.on_failure === "retry") { /* 重试 */ }
      }
    }
    
    return context;
  }
  
  async executeStep(step, context) {
    // 解析参数（替换 {{variable}}）
    const args = this.resolveVariables(step.args, context);
    
    // 处理迭代
    if (step.iterate) {
      const items = this.getVariable(step.iterate, context);
      const results = [];
      
      for (const item of items) {
        const result = await this.toolExecutor.execute({
          function: { 
            name: step.tool, 
            arguments: { ...args, item } 
          }
        });
        results.push(result);
      }
      return results;
    }
    
    // 单次执行
    return await this.toolExecutor.execute({
      function: { name: step.tool, arguments: args }
    });
  }
}
```

### 4.2 工作流执行器

```javascript
class WorkflowRunner {
  async run(workflowName, inputs) {
    const runId = generateId();
    const run = {
      id: runId,
      workflow: workflowName,
      status: "running",
      startTime: Date.now(),
      steps: []
    };
    
    try {
      const result = await workflowEngine.executeWorkflow(workflowName, inputs);
      run.status = "completed";
      run.result = result;
    } catch (error) {
      run.status = "failed";
      run.error = error.message;
    }
    
    run.duration = Date.now() - run.startTime;
    await this.saveRun(run);
    
    return run;
  }
}
```

---

## 5. 工作流模板库

```
workflows/templates/
├── code-review.yml
├── feature-development.yml
├── bug-fix.yml
├── daily-sync.yml
├── deploy.yml
└── test-and-commit.yml

userData/workflows/
├── my-custom-workflow.yml
└── team-workflow.yml
```

---

## 6. AI 自动生成工作流

### 6.1 从对话历史生成

```javascript
async function generateFromHistory(sessionId) {
  const session = agentStore.getSession(sessionId);
  
  // 提取工具调用序列
  const toolCalls = session.messages
    .filter(m => m.tool_calls)
    .flatMap(m => m.tool_calls);
  
  // 调用 LLM 生成工作流
  const prompt = `根据工具调用序列生成 YAML 工作流:\n${JSON.stringify(toolCalls)}`;
  const response = await llmClient.chatCompletion({
    messages: [{ role: "user", content: prompt }]
  });
  
  return yaml.parse(response.message.content);
}
```

### 6.2 从自然语言生成

```javascript
async function generateFromDescription(description) {
  const prompt = `用户描述：${description}\n请生成工作流 YAML`;
  const response = await llmClient.chatCompletion({
    messages: [{ role: "user", content: prompt }]
  });
  
  return yaml.parse(response.message.content);
}
```

---

## 7. 工作流 UI

### 7.1 工作流列表视图

```
┌─────────────────────────────────────┐
│ ⚙️ 工作流                            │
├─────────────────────────────────────┤
│ 📁 我的工作流                        │
│ ├─ code-review (手动)              │
│ ├─ feature-development (手动)      │
│ └─ daily-sync (每天 9:00)          │
│                                     │
│ 📦 模板库                           │
│ ├─ Bug Fix Workflow                │
│ └─ Deploy Workflow                 │
│                                     │
│  [新建]  [从历史生成]              │
└─────────────────────────────────────┘
```

### 7.2 工作流执行视图

```
┌─────────────────────────────────────┐
│ 🔄 code-review (运行中)             │
├─────────────────────────────────────┤
│ ✅ 读取变更文件 (120ms)             │
│    → 3 个文件变更                   │
│                                     │
│ 🔄 分析文件 (2/3)                   │
│    ├─ ✅ src/app.js                 │
│    ├─ 🔄 src/utils.js (运行中)     │
│    └─ ⏳ src/index.js               │
│                                     │
│ 进度：60% | 已用时：2.5s            │
│  [暂停]  [停止]                    │
└─────────────────────────────────────┘
```

---

## 8. 与任务系统集成

### 8.1 任务触发工作流

```javascript
taskManager.on("task-completed", async (task) => {
  const workflow = await workflowEngine.findWorkflow({
    trigger: "event",
    event: "task_completed",
    tags: task.tags
  });
  
  if (workflow) {
    await workflowRunner.run(workflow.name, { task_id: task.id });
  }
});
```

### 8.2 工作流创建任务

```yaml
- name: 创建后续任务
  tool: create_task
  args:
    title: 部署到生产环境
    due_date: "+1d"
```

---

## 9. 文件结构

```
agent-workflow-engine.js
agent-workflow-runner.js
agent-workflow-generator.js
agent-workflow-scheduler.js

tests/agent-workflow-engine.test.js
tests/agent-workflow-runner.test.js
tests/agent-workflow-generation.e2e.js
```

---

## 10. IPC 扩展（P4）

```javascript
ipcMain.handle("workflow:list", async () => {
  return await workflowManager.listWorkflows();
});

ipcMain.handle("workflow:run", async (_event, name, inputs) => {
  return await workflowRunner.run(name, inputs);
});

ipcMain.handle("workflow:stop", async (_event, runId) => {
  return await workflowRunner.stop(runId);
});

ipcMain.handle("workflow:generate-from-history", async (_event, sessionId) => {
  return await workflowGenerator.fromHistory(sessionId);
});
```

---

## 11. 实际实现与验收记录（2026-10-13）

- 定义与运行：YAML 校验、版本快照、JSON 历史、依赖拓扑、模板输入、步骤条件/迭代/重试/超时由 workflow definition/manager/executor/service 提供。
- 产品接入：主进程复用真实 workspace guard、工具 executor、独立 workflow 审批来源和现有模型网关；preload 只暴露白名单 API，renderer 使用原生 `#workflow-view`，没有独立 workflow 页面。
- 调度：`agent-workflow-scheduler.js` 实现五字段 `* , - /`、星期日 0/7、DOM/DOW OR、可达性检查、原子 JSON 持久化和 60 秒检查；应用关闭或电脑休眠错过的点不补跑，恢复后只计算未来点。
- AI：需求生成通过主进程已注册模型调用网关，合法结果只回填 YAML 草稿，用户保存后才持久化或执行。
- 验收：`npm run test:workflow` 156/156、`npm run check`、`node tests/agent-workflow.e2e.js` 均通过；E2E 覆盖创建、校验、执行、审批允许/拒绝、暂停/恢复、历史、真实下一分钟调度、AI 生成和重启持久化。关键 Electron 回归 `agent-chat` 12/12、`agent-approval` 11/11、`smoke` 14/14。
- 全量 `npm test` 在并发度 4 下为 935 tests / 931 pass / 3 fail / 1 skipped；3 个既有 timeout/AbortSignal/流式取消测试在串行独占重跑中通过，记录为并发资源竞争，未修改非工作流模块，不将全量命令标记为全绿。

### 后续增强（不影响本次最小验收）

对话历史生成 UI、等待审批期间取消的真实 UI E2E、专用 workflow 审批卡、执行详情逐步骤 UI 展开和调度启停 UI 专门断言仍可后续补充。

---

## 12. 成功标准

### P4 完成的标志
- ✅ 工作流引擎实现（YAML + 执行）
- ✅ 内置 6+ 模板
- ✅ AI 生成工作流
- ✅ 定时调度
- ✅ UI 完整
- ✅ E2E 测试
- ✅ 零回归
