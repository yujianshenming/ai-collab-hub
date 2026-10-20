# P3 Skill + 记忆系统设计文档

> 日期：2026-10-10  
> 状态：规划中  
> 目标：让 Agent 拥有领域知识和跨会话记忆

---

## 1. 核心目标

**让 Agent 从"通用助手"变成"项目专家"**

### 当前状态（P2）
- ✅ 流式对话
- ✅ 工具调用（文件、命令、Git）
- ❌ 每次对话都是"健忘"的
- ❌ 无法学习项目特定知识
- ❌ 长对话会耗尽上下文

### P3 目标
- ✅ 本地 Skill 加载（领域知识）
- ✅ 跨会话记忆系统
- ✅ 上下文自动压缩
- ✅ 项目摘要注入

---

## 2. Skill 系统

### 2.1 什么是 Skill？

**Skill = 领域专业知识的打包**

例如：
- `react-best-practices` - React 开发规范
- `python-testing` - Python 测试方法论
- `git-workflow` - Git 工作流指南
- `project-specific` - 项目特定的业务规则

### 2.2 Skill 目录结构

```
.claude/skills/
├── react-best-practices/
│   ├── SKILL.md           # 核心指令
│   ├── data/
│   │   ├── patterns.md    # 常见模式
│   │   └── anti-patterns.md
│   └── scripts/
│       └── check-deps.js
├── project-architecture/
│   ├── SKILL.md
│   └── data/
│       ├── modules.md     # 模块说明
│       └── apis.md        # API 文档
└── ui-ux-pro-max/         # 已存在
    └── ...
```

### 2.3 SKILL.md 格式

```markdown
---
name: react-best-practices
description: React 开发最佳实践与常见陷阱
version: 1.0.0
tags: [react, frontend, javascript]
---

# React Best Practices

## 核心原则

1. **组件设计**
   - 单一职责原则
   - Props 命名规范
   - 避免过度抽象

2. **性能优化**
   - 使用 React.memo
   - 避免内联函数
   - 正确使用 useMemo/useCallback

## 工具使用规则
- 遇到 React 代码时，检查是否符合原则
- 提出改进建议
```

### 2.4 Skill 加载流程

```javascript
class SkillLoader {
  async loadSkills(skillNames) {
    const skills = [];
    
    for (const name of skillNames) {
      const skillPath = path.join(SKILLS_DIR, name, "SKILL.md");
      const content = await fs.readFile(skillPath, "utf8");
      
      // 解析 frontmatter
      const { metadata, body } = parseSkillFile(content);
      
      // 加载 data/ 目录中的引用文件
      const dataFiles = await this.loadDataFiles(name);
      
      skills.push({
        name: metadata.name,
        description: metadata.description,
        content: body,
        data: dataFiles
      });
    }
    
    return skills;
  }
}
```

### 2.5 Skill 注入到系统提示

```javascript
function buildSystemPrompt({ skills, ...other }) {
  let prompt = `你是「个人工作台」内置的 Agent 助手。

【项目信息】
- 项目: personal-workbench
- 根目录: /path/to/workspace

【你的能力】(P3阶段)
- 完整的工具调用能力
- 使用项目特定的 Skill
- 跨会话记忆
`;

  // 注入 Skill
  if (skills && skills.length > 0) {
    prompt += `\n【已启用的 Skills】\n`;
    
    for (const skill of skills) {
      prompt += `\n## ${skill.name}\n${skill.content}\n`;
    }
  }
  
  return prompt;
}
```

---

## 3. 记忆系统

### 3.1 什么是记忆？

**记忆 = Agent 在不同会话间共享的知识**

记忆类型：
- **用户偏好**：编码风格、命名习惯
- **项目知识**：模块结构、API 端点
- **历史决策**：为什么选择某个方案

### 3.2 记忆存储结构

```
userData/agent-memory/
├── user/
│   ├── coding-style.md
│   └── preferences.md
├── project/
│   ├── architecture.md
│   └── modules.md
└── tasks/
    └── bug-fixes.md
```

### 3.3 记忆文件格式

```markdown
---
id: user-coding-style
type: user
created: 2026-10-10T10:00:00Z
updated: 2026-10-10T15:30:00Z
tags: [coding, style]
---

# 用户编码偏好

## 命名规范
- 变量使用 camelCase
- 常量使用 UPPER_SNAKE_CASE
- 私有方法使用 _ 前缀

## 注释习惯
- 所有函数必须有 JSDoc
- 复杂逻辑必须有行内注释
```

### 3.4 记忆写入工具

新增工具：`write_memory`

```javascript
{
  name: "write_memory",
  description: "写入跨会话记忆",
  requires_approval: false,
  parameters: {
    type: { type: "string", enum: ["user", "project", "task"] },
    name: { type: "string", description: "记忆名称（kebab-case）" },
    content: { type: "string", description: "记忆内容（Markdown）" },
    tags: { type: "array", items: { type: "string" } }
  }
}
```

### 3.5 记忆注入流程

```javascript
async function buildSystemPromptWithMemories(sessionId) {
  // 1. 加载相关记忆
  const memories = await memoryManager.loadRelevantMemories({
    projectPath: workspaceRoot
  });
  
  // 2. 构建基础提示
  let prompt = buildSystemPrompt({ ...session });
  
  // 3. 注入记忆
  if (memories.length > 0) {
    prompt += `\n【跨会话记忆】\n`;
    for (const memory of memories) {
      prompt += `\n## ${memory.name}\n${memory.content}\n`;
    }
  }
  
  return prompt;
}
```

---

## 4. 上下文管理（可调节窗口）

### 4.1 可调节窗口架构

**用户可以选择上下文预算**

```javascript
const CONTEXT_PRESETS = {
  small: {
    name: "小 (128k)",
    totalTokens: 128000,
    description: "轻量级对话，足以处理一般问题"
  },
  medium: {
    name: "中 (256k)",
    totalTokens: 256000,
    description: "默认配置，支持工具调用和 Skill"
  },
  large: {
    name: "大 (512k)",
    totalTokens: 512000,
    description: "适合复杂项目和长对话"
  },
  xlarge: {
    name: "超大 (1M)",
    totalTokens: 1000000,
    description: "企业级配置，完整上下文保留"
  }
};
```

### 4.2 动态计算压缩阈值

```javascript
class ContextManager {
  constructor(windowSize = 256000) {
    this.totalTokens = windowSize;
    this.fixedCost = {
      systemPrompt: 5000,
      skills: 10000,
      memories: 3000
    };
    this.calculateBudgets();
  }
  
  calculateBudgets() {
    const fixedTotal = Object.values(this.fixedCost).reduce((a, b) => a + b);
    
    // 分配比例
    this.availableTokens = this.totalTokens - fixedTotal;
    this.compressionThreshold = this.totalTokens * 0.7;  // 70% 触发
    this.warningThreshold = this.totalTokens * 0.6;      // 60% 警告
    
    // 对话预算：80% 用于对话，20% 留作工具结果缓冲
    this.messagesBudget = Math.floor(this.availableTokens * 0.8);
    this.bufferBudget = Math.floor(this.availableTokens * 0.2);
  }
  
  getCompressionStrategy() {
    return {
      totalBudget: this.totalTokens,
      fixedCost: this.fixedCost,
      availableForChat: this.messagesBudget,
      compressionTriggeredAt: this.compressionThreshold,
      warningTriggeredAt: this.warningThreshold,
      compressionPreservesRounds: Math.floor(this.messagesBudget / 1000)  // 大约多少轮
    };
  }
}
```

### 4.3 窗口大小影响

| 窗口 | 固定成本 | 对话预算 | 可保持轮数 | 适用场景 |
|-----|--------|--------|----------|---------|
| 128k | 18k | 88k | ~88 轮 | 简单对话 |
| 256k | 18k | 190k | ~190 轮 | 一般工作 |
| 512k | 18k | 395k | ~395 轮 | 复杂项目 |
| 1M | 18k | 786k | ~786 轮 | 企业级 |

### 4.4 压缩策略（与窗口联动）

```javascript
class SmartCompressor {
  async compress(messages, windowSize) {
    const strategy = new ContextManager(windowSize);
    const currentTokens = estimateTokens(messages);
    
    if (currentTokens < strategy.compressionThreshold) {
      return { messages, compressed: false };
    }
    
    // 计算保留轮数：窗口越大，保留越多
    const preserveRounds = Math.max(
      10,  // 最少保留 10 轮
      Math.floor(strategy.messagesBudget / 1500)
    );
    
    const recentMessages = messages.slice(-preserveRounds);
    const oldMessages = messages.slice(0, -preserveRounds);
    
    // 总结旧消息
    const summary = await this.summarize(oldMessages, strategy);
    
    return {
      messages: [
        {
          role: "system",
          content: `【历史对话总结】\n${summary}`
        },
        ...recentMessages
      ],
      compressed: true,
      stats: {
        beforeTokens: currentTokens,
        preservedRounds,
        compressedRounds: oldMessages.length / 2
      }
    };
  }
  
  async summarize(messages, strategy) {
    // 使用更轻量的模型减少成本
    const model = strategy.totalTokens > 500000 
      ? "gpt-4o"      // 超大窗口用 GPT-4
      : "gpt-4o-mini"; // 其他用 mini 版本
    
    const response = await llmClient.chatCompletion({
      model,
      messages: [
        {
          role: "user",
          content: `请总结以下对话（限制在 ${Math.floor(strategy.availableTokens * 0.1)} 字以内）：\n\n${JSON.stringify(messages)}`
        }
      ]
    });
    
    return response.message.content;
  }
}
```

### 4.5 实时窗口监控 UI

```
┌─────────────────────────────────────┐
│ 📊 上下文窗口：256k (中)             │
├─────────────────────────────────────┤
│ ┌──────────────────────────────────┐ │
│ │ 总预算: 256k                     │ │
│ ├──────────────────────────────────┤ │
│ │ 固定成本：                       │ │
│ │ ├─ 系统提示: 5k                  │ │
│ │ ├─ Skill: 10k                    │ │
│ │ └─ 记忆: 3k                      │ │
│ │ ───────────── 18k (7%)          │ │
│ │                                  │ │
│ │ 对话历史：190k (74%) ████████    │ │
│ │ 工具缓冲：48k (19%)  ████        │ │
│ │ ───────────── 238k (93%)        │ │
│ └──────────────────────────────────┘ │
│                                     │
│ 状态：💛 接近阈值 (60% 警告)       │
│ 压缩会在 256k*70% = 180k 触发     │
│                                     │
│ 建议：考虑压缩或升级窗口大小      │
│  [压缩]  [升级到 512k]  [关闭]    │
└─────────────────────────────────────┘
```

### 4.6 窗口选择器（设置页）

```
┌─────────────────────────────────────┐
│ ⚙️ 设置 - 上下文窗口                │
├─────────────────────────────────────┤
│ 当前窗口大小                        │
│ ○ 小 (128k) - 轻量级               │
│ ● 中 (256k) - 默认推荐  ← 当前    │
│ ○ 大 (512k) - 复杂项目             │
│ ○ 超大 (1M) - 企业级               │
│                                     │
│ 说明：                              │
│ 更大的窗口 = 更多对话历史 + 更贵   │
│ 更小的窗口 = 更频繁压缩 + 更便宜   │
│                                     │
│ 成本估算（月均）：                 │
│ 128k: $10    256k: $20              │
│ 512k: $40    1M: $80                │
│                                     │
│  [保存]  [重置为默认]              │
└─────────────────────────────────────┘
```

### 4.7 压缩不需要压缩

```javascript
class ContextCompressor {
  async compress(messages) {
    const currentTokens = estimateTokens(messages);
    
    if (currentTokens < this.threshold) {
      return messages; // 不需要压缩
    }
    
    // 保留最近 N 轮，总结其他
    const recentMessages = messages.slice(-20);
    const oldMessages = messages.slice(0, -20);
    
    const summary = await this.summarize(oldMessages);
    
    return [
      {
        role: "system",
        content: `【历史对话总结】\n${summary}`
      },
      ...recentMessages
    ];
  }
}
```

---

## 5. 项目摘要注入

### 5.1 什么是项目摘要？

**自动生成的项目概览**

包含：
- README.md 内容
- 项目结构摘要
- 最近编辑的文件
- Git 提交历史

### 5.2 项目摘要生成

```javascript
class ProjectSummarizer {
  async generate(workspaceRoot) {
    return {
      name: await this.getProjectName(workspaceRoot),
      languages: await this.detectLanguages(workspaceRoot),
      structure: await this.analyzeStructure(workspaceRoot),
      readme: await this.readREADME(workspaceRoot),
      recentFiles: await this.getRecentFiles(workspaceRoot)
    };
  }
}
```

### 5.3 注入时机

```javascript
async function startNewSession(sessionId) {
  if (!session.projectSummary) {
    session.projectSummary = await projectSummarizer.generate(workspaceRoot);
  }
  
  const systemPrompt = buildSystemPrompt({
    ...session,
    projectSummary: session.projectSummary
  });
  
  return systemPrompt;
}
```

---

## 6. 文件结构

```
agent-skill-loader.js         // Skill 加载器
agent-memory-manager.js       // 记忆管理器
agent-context-compressor.js   // 上下文压缩器
agent-project-summarizer.js   // 项目摘要生成器

tests/agent-skill-loader.test.js
tests/agent-memory-manager.test.js
tests/agent-context-compressor.test.js
tests/agent-skill-memory-integration.e2e.js
```

---

## 7. IPC 扩展（P3）

```javascript
ipcMain.handle("agent:load-skills", async (_event, skillNames) => {
  return await skillLoader.loadSkills(skillNames);
});

ipcMain.handle("agent:get-available-skills", async () => {
  return await skillLoader.listAvailableSkills();
});

ipcMain.handle("agent:write-memory", async (_event, memory) => {
  return await memoryManager.writeMemory(memory);
});

ipcMain.handle("agent:load-memories", async (_event, filters) => {
  return await memoryManager.loadMemories(filters);
});

ipcMain.handle("agent:compress-context", async (_event, sessionId) => {
  const session = agentStore.getSession(sessionId);
  session.messages = await contextCompressor.compress(session.messages);
  agentStore.saveSession(session);
  return { success: true };
});
```

---

## 8. 成功标准

### P3 完成的标志
- ✅ Skill 系统可用（加载 + 注入）
- ✅ 记忆系统可用（写入 + 读取 + 跨会话）
- ✅ 上下文自动压缩（70% 触发）
- ✅ 项目摘要生成
- ✅ E2E 测试覆盖
- ✅ 零回归

### 示例对话（P3）
```
【第一次会话】
用户：我喜欢用 const 而不是 let
Agent：好的，我记住了
→ write_memory("user-coding-style", "...")

【第二次会话】
用户：帮我写一个函数
Agent：根据你的偏好，我会使用 const
→ 自动加载记忆
```

---

## 9. 与 P4 的关系

**P3 为 P4 打基础**：
- Skill 定义工作流模板
- 记忆记录常用操作
- 上下文压缩让工作流执行不卡
- P4 工作流可以一键重放
