# Agent 系统架构完善方案（修订版）：打造独立的 Agent 工作台

> 日期：2026-10-10  
> 修订目标：不集成到 Claude/Codex，而是建立工作台**自身就是一个完整的 Agent IDE**，与它们平行存在  
> 核心理念：工作台 = 自己的生态，有自己的 Agent 能力、工具链、工作流

---

## 1. 目标转变：从"集成"到"平行生态"

### 旧思路（已否决）
```
Claude Desktop / Codex (主)
        ↓
工作台作为工具提供者 (从属)
```

### 新思路（采纳）
```
╔════════════════════════╗     ╔════════════════════════╗     ╔════════════════════════╗
║   Claude Desktop       ║     ║   工作台 Agent IDE      ║     ║   Codex / Cursor      ║
║   - Sonnet/Opus       ║     ║   - Agent Chat        ║     ║   - Agent Mode        ║
║   - MCP 生态          ║     ║   - 工具系统           ║     ║   - MCP 支持          ║
║   - 云同步            ║     ║   - Skill 生态         ║     ║   - 编辑器集成        ║
║   - 通用助手          ║     ║   - 项目工作区         ║     ║   - 代码辅助          ║
╚════════════════════════╝     ╚════════════════════════╝     ╚════════════════════════╝
        │                              │                              │
        │                              │                              │
        └──────────────┬───────────────┴──────────────┬───────────────┘
                       │
            （可选互联）公司模型网关 (Polymas)
                       │
            ┌──────────┴──────────┐
            │                     │
      Claude API           公司内模型
```

**关键区别**：
- ✅ 工作台是**独立的生态**，有完整的 Agent 能力
- ✅ 针对**项目本地工作**而优化（文件系统、命令、构建系统）
- ✅ 可选择与 Claude Desktop/Codex 互联，但**不依赖**它们
- ✅ 用户可以选择在哪个工具里工作，互不干扰

---

## 2. 工作台 Agent 系统的完整图景

### 2.1 核心架构（P1-P4）

```
┌─────────────────────────────────────────────────────────────┐
│              工作台 Agent IDE (Personal Workbench)            │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌────────────────────────────────────────────────────┐    │
│  │ P1: 基础对话引擎                                   │    │
│  │ - 多会话管理 (持久化)                              │    │
│  │ - 流式 Markdown 输出                              │    │
│  │ - 模型切换 (公司网关)                              │    │
│  │ - 上下文占用显示                                  │    │
│  └────────────────────────────────────────────────────┘    │
│         ↓                                                    │
│  ┌────────────────────────────────────────────────────┐    │
│  │ P2: 工具系统 (真正的 Agent 能力)                    │    │
│  │ - 文件读写工具 (with 审批)                         │    │
│  │ - 命令执行工具 (沙箱隔离)                         │    │
│  │ - 文件搜索/编辑工具                              │    │
│  │ - Git 工具 (fetch/commit/branch)                 │    │
│  │ - 构建/测试工具 (npm/pytest/gradle)              │    │
│  │ - 单工具循环 (10 轮上限)                          │    │
│  │ - 审批机制 (危险操作确认)                         │    │
│  └────────────────────────────────────────────────────┘    │
│         ↓                                                    │
│  ┌────────────────────────────────────────────────────┐    │
│  │ P3: Skill 与上下文管理                             │    │
│  │ - 本地 Skill 加载 (.claude/skills/*/SKILL.md)     │    │
│  │ - 跨会话记忆系统                                  │    │
│  │ - 上下文自动压缩 (超 70% 预算时总结)             │    │
│  │ - 项目上下文注入 (README/代码摘要)                │    │
│  │ - Skill 市场 (社区 Skill 离线安装)               │    │
│  └────────────────────────────────────────────────────┘    │
│         ↓                                                    │
│  ┌────────────────────────────────────────────────────┐    │
│  │ P4: 工作流与自动化                                 │    │
│  │ - 多步工作流定义                                  │    │
│  │ - 条件判断与循环                                  │    │
│  │ - 与任务流水线集成                               │    │
│  │ - 工作流录制 & 回放                               │    │
│  │ - AI 自动生成工作流                              │    │
│  └────────────────────────────────────────────────────┘    │
│                                                              │
└─────────────────────────────────────────────────────────────┘
         ↓ (可选：互联)
    Claude Desktop / Codex
    (通过标准协议或手工导出)
```

### 2.2 与 Claude/Codex 的区别

| 维度 | Claude Desktop | Codex/Cursor | 工作台 |
|-----|-------|--------|--------|
| **定位** | 通用 AI 助手 | 编码辅助工具 | 项目工作台 |
| **主要用户** | 所有人 | 开发者 | 项目团队 |
| **工具系统** | MCP 通用工具 | 编辑器集成 | **项目特定工具** |
| **工作区** | 云端同步 | 编辑器目录 | **本地项目目录** |
| **记忆** | 云端跨设备 | 会话级 | **跨会话 + 项目级** |
| **工作流** | 无 | 代码补全为主 | **完整工作流系统** |
| **Skill** | 无 | 无 | **完整 Skill 生态** |
| **特色** | 多功能对话 | 实时代码补全 | **项目自动化** |

---

## 3. P1-P4 详细规划（修订版）

### 3.1 P1（现在）：基础对话 + 项目上下文

**新增概念**：项目上下文自动注入

```javascript
// agent-runtime.js
function buildSystemPrompt({ 
  workspaceRoot,
  projectMetadata,
  recentFiles 
}) {
  return `
你是「个人工作台」内置的 Agent 助手。

【项目信息】
- 项目: ${projectMetadata.name}
- 根目录: ${workspaceRoot}
- 主要语言: ${projectMetadata.languages.join('/')}
- 关键文件:
${recentFiles.map(f => `  - ${f}`).join('\n')}

【你的能力】(P1阶段，P2解锁工具)
- 回答问题与分析代码
- 查看上下文（通过设置 URL）
- 使用项目相关的 Skill

【约束】
- 仅限于项目工作区内操作
- 无法执行命令（P2 解锁）
- 无法写文件（P2 解锁）
`;
}
```

**P1 交付**：
- ✅ 多会话管理
- ✅ 流式 Markdown 输出
- ✅ 模型切换
- ✅ **项目上下文自动注入**（新增）
- ✅ 上下文占用显示

---

### 3.2 P2（1 周）：工具系统 + Agent 循环

**核心价值**：让 Agent **真正能帮你做事**

```javascript
// agent-tools.js (P2 核心)
const AGENT_TOOLS = {
  // 🔴 需要审批的工具
  write_file: {
    name: "write_file",
    description: "Write or create a file in the workspace",
    requires_approval: true,
    approval_scope: "same_dir_this_session", // 同目录同会话内可跳过
    icon: "✎"
  },
  
  execute_command: {
    name: "execute_command", 
    description: "Run command in workspace (npm/python/etc)",
    requires_approval: true,
    approval_scope: "always", // 每次都需要
    icon: "⚙️",
    allowed_commands: ["npm", "python", "git", "cargo", "go"]
  },
  
  edit_file: {
    name: "edit_file",
    description: "Edit specific lines in a file",
    requires_approval: true,
    approval_scope: "same_dir_this_session",
    icon: "📝"
  },
  
  // 🟢 无需审批的工具
  read_file: {
    name: "read_file",
    description: "Read file content from workspace",
    requires_approval: false,
    icon: "📖"
  },
  
  list_directory: {
    name: "list_directory",
    description: "List files in a directory",
    requires_approval: false,
    icon: "📁"
  },
  
  search_files: {
    name: "search_files",
    description: "Search for files/text in workspace",
    requires_approval: false,
    icon: "🔍"
  },
  
  // 🟡 项目特定工具
  run_tests: {
    name: "run_tests",
    description: "Run project test suite",
    requires_approval: true,
    approval_scope: "once_per_session",
    icon: "🧪"
  },
  
  git_status: {
    name: "git_status",
    description: "Get git status of the project",
    requires_approval: false,
    icon: "🌿"
  },
  
  git_commit: {
    name: "git_commit",
    description: "Create git commit with message",
    requires_approval: true,
    approval_scope: "always",
    icon: "📌"
  }
};
```

**P2 交付**：
- ✅ 文件读写工具
- ✅ 命令执行工具
- ✅ 搜索编辑工具
- ✅ Git 工具
- ✅ 审批机制（带跳过选项）
- ✅ 工具循环（最多 10 轮）
- ✅ 工作区白名单守卫

**示例对话** (P2)：
```
用户：帮我修复这个 test 失败
Agent: 我来看看失败原因
  → read_file(test/app.test.js)
  → 分析代码 → 找到问题
  → 提议修复
用户：同意修复
Agent: 开始修复
  → edit_file(src/app.js) [需要审批] ✓ 用户同意
  → run_tests [需要审批] ✓ 用户同意
  → 所有测试通过！
```

---

### 3.3 P3（2 周）：Skill + 记忆 + 压缩

**核心**：工作台自己的生态系统

```
┌─────────────────────────────┐
│   工作台 Skill 生态          │
├─────────────────────────────┤
│ .claude/skills/             │
│ ├── ai-collab-hub/         │
│ │   ├── SKILL.md           │
│ │   ├── references/        │
│ │   └── scripts/           │
│ ├── react-patterns/         │
│ ├── typescript-testing/     │
│ └── project-automation/    │
└─────────────────────────────┘
```

**P3 交付**：
- ✅ Skill 扫描 & 加载
- ✅ 会话级 Skill 启用/禁用
- ✅ 跨会话记忆系统
- ✅ 记忆管理 UI（查看/编辑/删除）
- ✅ 自动上下文压缩（70% 时总结）
- ✅ 项目摘要注入（README + 关键文件）

**示例**（P3）：
```
用户：分析这个项目的架构
Agent: 启用 "project-analysis" Skill
  → 读取 README.md
  → 扫描项目结构
  → 运行 git log 统计
  → 获取最近编辑的文件
  → 总结架构设计
  
用户：后续问题
Agent: 自动使用之前的项目分析作为上下文
  (会话记忆：项目用 Node.js + React + GraphQL)
```

---

### 3.4 P4（3 周）：工作流 + 自动化

**终极能力**：Agent 能定义和执行自己的工作流

```javascript
// agent-workflow.js (P4)
class AgentWorkflow {
  // 工作流定义
  defineWorkflow(name, steps) {
    // 用户可视化编辑或 Agent 生成
    return {
      name,
      steps: [
        { type: 'action', tool: 'run_tests' },
        { type: 'condition', if: 'tests_pass', then: 'next', else: 'branch1' },
        { type: 'action', tool: 'git_commit', params: '...' },
        { type: 'parallel', tasks: [...] }
      ]
    };
  }
  
  // 执行工作流
  async executeWorkflow(workflowName, params) {
    // 遍历 steps，条件判断，循环控制
  }
  
  // AI 生成工作流
  async generateWorkflow(goal) {
    // Agent 根据目标自动生成工作流定义
    // 例：用户说"自动化发布流程"
    // Agent 生成：git status → tests → build → publish
  }
  
  // 工作流录制（学习）
  recordWorkflow() {
    // Agent 操作被自动录制为工作流定义
    // 下次可以回放
  }
}
```

**P4 交付**：
- ✅ 工作流可视化编辑器
- ✅ 条件判断 & 循环
- ✅ 并行执行支持
- ✅ 与任务流水线集成
- ✅ AI 自动生成工作流
- ✅ 工作流录制 & 回放

**示例** (P4)：
```
用户：自动化我的发布流程
Agent: 我来帮你生成工作流
  → 询问发布步骤
  → 用户：运行测试 → 构建 → 发布到 npm
  → Agent 生成工作流定义
  → 用户确认
  
下次发布：
用户：执行发布工作流
Agent: 开始运行
  → [Test] npm test ✓
  → [Build] npm run build ✓
  → [Publish] npm publish ✓
  → 发布完成！
```

---

## 4. 与 Claude Desktop/Codex 的可选互联

### 4.1 导出/导入（不依赖）

**完全可选，工作台独立存在**

```javascript
// 工作台可导出会话
exportSession(sessionId) → JSON
  → Claude Desktop 可导入进行进一步分析

// Claude Desktop 可导出会话  
→ 工作台可导入进行本地工具操作
```

**不是必需，只是可能有用的补充**

### 4.2 工具共享（可选 MCP）

**如果用户同时用 Claude Desktop**：
- 工作台可以作为 MCP Server（提供工具给 Claude）
- **但这不是必需的**，工作台可以 100% 独立使用

---

## 5. 与现有工作台功能的集成

### 不重复建设

- ✅ 复用现有的**任务中心** → Agent 可以查看/创建任务
- ✅ 复用现有的**周报系统** → Agent 可以生成周报摘要
- ✅ 复用现有的**诊断系统** → Agent 操作被记录到诊断
- ✅ 复用现有的**TokenBox** → 显示 Agent 的 Token 使用

---

## 6. P1 现在应该做的调整

### 不需要改代码，只需改文档

在计划文档中补充：

**工作台 Agent 系统的定位** (新)
```
工作台内置的 Agent 系统是一个**完整的、独立的 Agent IDE**，
类似于 Claude Desktop 或 Codex，但专注于**项目本地工作**。

定位：
- 不是"集成到 Claude Desktop"
- 不是"从属工具"
- 而是"平行的、专业化的 Agent 工作台"

用户可以：
1. 在工作台内做 Agent 工作（推荐用于项目工作）
2. 也可用 Claude Desktop（推荐用于通用问题）
3. 工作台与 Claude Desktop 可选互联（但不依赖）
```

---

## 7. 文件结构无需改动

P1-P4 的文件结构保持不变，只是**理念转变**：

| P | 文件 | 旧理念 | 新理念 |
|-|-----|--------|--------|
| 1 | `agent-runtime.js` | 简单聊天引擎 | 项目-aware 对话引擎 |
| 2 | `agent-tools.js` | 辅助工具 | **核心工具系统** |
| 3 | `agent-skills.js` | 可选技能 | **完整 Skill 生态** |
| 4 | `agent-workflow.js` | 无 | **工作流自动化** |

---

## 8. 成功指标（修订）

### P1
- ✅ 工作台有独立的 Agent 对话界面
- ✅ 可以选择模型（公司网关）
- ✅ 项目上下文自动注入

### P2
- ✅ Agent 能执行文件/命令操作
- ✅ 用户可以批准/拒绝操作
- ✅ 工具循环正常工作

### P3
- ✅ Skill 生态可用
- ✅ 记忆系统跨会话
- ✅ 上下文自动压缩

### P4
- ✅ 可视化工作流编辑
- ✅ AI 能生成工作流
- ✅ 工作流自动执行

---

## 9. 与 Claude Desktop/Codex 的关系

```
平行关系示意图：

  Claude Desktop      工作台 Agent IDE      Codex
  ┌──────────┐        ┌──────────┐        ┌──────────┐
  │ 通用助手  │        │项目工作台 │        │代码编辑  │
  │ 云同步    │◄──────►│本地Skill │◄──────►│集成工具  │
  │ MCP生态   │(可选)  │工作流    │(可选)  │编译调试  │
  └──────────┘        └──────────┘        └──────────┘
  
  各自独立，各有侧重，可选互联
```

**用户选择**：
- 通用问题 → Claude Desktop
- 代码编辑 → Codex/Cursor  
- 项目工作 → 工作台 ✨（现在最强）

---

## 10. 行动清单

### 立即修改（P1 内）
- [ ] 更新计划文档中的定位说明
- [ ] 明确"不依赖外部工具"的设计原则
- [ ] 补充"项目上下文注入"的设计

### P2 启动前
- [ ] 完成 P1 所有工作
- [ ] 确认 P2 工具系统的范围
- [ ] 设计审批机制 UI

### P3 启动前
- [ ] P2 所有工具可用
- [ ] Skill 生态框架就绪

### P4 启动前
- [ ] P3 完整交付
- [ ] 工作流引擎设计完成

---

## 总结

**从这一刻起**，工作台不再是"添加到 Claude 的工具"，而是**自己的完整 Agent IDE**：

- 🎯 **独立**：有完整的 Agent 能力，不依赖外部工具
- 🛠️ **专业**：专注于项目工作（文件、命令、工作流）
- 🌱 **生态**：自己的 Skill、记忆、工作流系统
- 🔗 **可联动**：与 Claude/Codex 可选互联，但不必需
- 👥 **面向团队**：多会话、权限管理、工作流共享

这样的系统才是真正有价值的。
