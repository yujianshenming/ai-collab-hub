# P2 工具系统设计文档

> 日期：2026-10-10  
> 状态：设计中  
> 目标：让 Agent 真正能执行文件和命令操作

---

## 1. 核心目标

**让 Agent 从"只能聊天"变成"真正能干活"**

### 当前状态（P1）
- ✅ 流式对话
- ✅ 多会话管理
- ❌ 无法读写文件
- ❌ 无法执行命令
- ❌ 无法搜索代码

### P2 目标
- ✅ 读取项目文件
- ✅ 修改文件内容
- ✅ 执行 npm/git 命令
- ✅ 搜索文件和代码
- ✅ 危险操作审批

---

## 2. 工具清单

### 2.1 文件操作工具（🟢 安全）

#### `read_file`
```javascript
{
  name: "read_file",
  description: "读取工作区文件内容",
  requires_approval: false,
  parameters: {
    path: {
      type: "string",
      description: "文件路径（相对于工作区根目录）"
    }
  }
}
```

#### `list_directory`
```javascript
{
  name: "list_directory",
  description: "列出目录下的文件",
  requires_approval: false,
  parameters: {
    path: {
      type: "string",
      description: "目录路径"
    }
  }
}
```

#### `search_files`
```javascript
{
  name: "search_files",
  description: "在文件中搜索文本",
  requires_approval: false,
  parameters: {
    pattern: {
      type: "string",
      description: "搜索模式"
    },
    path: {
      type: "string",
      description: "搜索路径"
    }
  }
}
```

### 2.2 文件修改工具（🔴 需审批）

#### `write_file`
```javascript
{
  name: "write_file",
  description: "创建或覆盖文件",
  requires_approval: true,
  approval_scope: "same_dir_this_session",
  parameters: {
    path: { type: "string" },
    content: { type: "string" }
  }
}
```

#### `edit_file`
```javascript
{
  name: "edit_file",
  description: "修改文件的特定内容",
  requires_approval: true,
  approval_scope: "same_dir_this_session",
  parameters: {
    path: { type: "string" },
    old_content: { type: "string" },
    new_content: { type: "string" }
  }
}
```

### 2.3 命令执行工具（🔴 需审批）

#### `execute_command`
```javascript
{
  name: "execute_command",
  description: "执行命令（npm/git/python 等）",
  requires_approval: true,
  approval_scope: "always",
  parameters: {
    command: { type: "string" },
    cwd: { type: "string", description: "工作目录（可选）" }
  },
  allowed_commands: ["npm", "git", "python", "node"]
}
```

### 2.4 Git 工具（🟡 有条件审批）

#### `git_status`
```javascript
{
  name: "git_status",
  description: "查看 git 状态",
  requires_approval: false
}
```

#### `git_diff`
```javascript
{
  name: "git_diff",
  description: "查看 git diff",
  requires_approval: false,
  parameters: {
    file: { type: "string", description: "文件路径（可选）" }
  }
}
```

---

## 3. 审批机制

### 3.1 审批级别

| 级别 | 说明 | 示例 |
|-----|------|------|
| **无需审批** | 只读操作 | read_file, list_directory, git_status |
| **同目录同会话** | 第一次审批后，同目录操作跳过 | write_file, edit_file |
| **每次审批** | 每次都需要确认 | execute_command |

### 3.2 审批 UI 对话框

```
┌─────────────────────────────────────┐
│ 🔧 Agent 请求执行工具                │
├─────────────────────────────────────┤
│ 工具：write_file                    │
│ 文件：src/utils/helper.js          │
│ 操作：创建新文件（124 行）         │
│                                     │
│ 风险：🟡 中等（修改文件）          │
│                                     │
│ ☐ 本次会话在 src/utils/ 下自动同意 │
│                                     │
│  [拒绝]  [查看内容]  [同意]        │
└─────────────────────────────────────┘
```

---

## 4. 工作区白名单守卫

### 4.1 路径验证

```javascript
class WorkspaceGuard {
  validatePath(targetPath) {
    const resolved = path.resolve(this.root, targetPath);
    
    // 防止路径穿越
    if (!resolved.startsWith(this.root)) {
      throw new Error("路径穿越攻击");
    }
    
    // 防止访问敏感文件
    const forbidden = [".env", ".git/config"];
    if (forbidden.some(f => resolved.includes(f))) {
      throw new Error("禁止访问敏感文件");
    }
    
    return resolved;
  }
}
```

### 4.2 命令白名单

```javascript
const ALLOWED_COMMANDS = {
  npm: ["install", "test", "run", "ci"],
  git: ["status", "diff", "log", "add", "commit"],
  python: ["-m", "-c"],
  node: []
};
```

---

## 5. 工具循环引擎

### 5.1 循环流程

```
用户发送消息
  ↓
LLM 生成回复
  ↓
检测 finish_reason
  ↓
┌─────────────────────┐
│ stop → 完成         │
│ tool_calls → 循环   │
└─────────────────────┘
  ↓
解析 tool_calls[]
  ↓
逐个执行工具
  ├─ 需审批 → 等待用户
  └─ 无需审批 → 直接执行
  ↓
收集工具结果
  ↓
回传给 LLM（role: tool）
  ↓
继续生成 → 循环计数 +1
  ↓
<10 轮？─ 是 ─→ 继续
  │
  否 → 强制结束
```

### 5.2 循环限制

```javascript
const MAX_TOOL_LOOPS = 10;
const TOOL_TIMEOUT = 30000;
```

---

## 6. 文件结构

```
agent-tools.js              // 工具定义
agent-tool-executor.js      // 工具执行器
agent-workspace-guard.js    // 工作区守卫
agent-approval-manager.js   // 审批管理器

tests/agent-tools.test.js
tests/agent-tool-executor.test.js
tests/agent-tools-integration.e2e.js
```

---

## 7. 系统提示词更新

### P2 提示词（新增工具）
```
你是「个人工作台」内置的 Agent 助手，拥有文件和命令执行能力。

【你的能力】(P2阶段)
- 读取和修改项目文件
- 搜索代码和文件
- 执行 npm/git/python 等命令
- 查看 git 状态

【工具使用规则】
1. 先读取文件再修改，不要盲目覆盖
2. 修改文件前说明你的意图
3. 执行命令前解释命令的作用
4. 遇到错误后分析原因，不要重复相同操作
5. 工具循环最多 10 轮，合理规划步骤

【约束】
- 仅限于项目工作区内操作
- 所有文件路径必须相对于工作区根目录
- 危险操作需要用户审批
```

---

## 8. IPC 扩展

```javascript
// main.js 新增
ipcMain.handle("agent:execute-tool", async (_event, toolCall) => {
  return await toolExecutor.execute(toolCall);
});

ipcMain.handle("agent:request-approval", async (_event, request) => {
  const result = await dialog.showMessageBox(mainWindow, {
    type: "question",
    title: "Agent 工具执行请求",
    message: `工具：${request.tool}\n操作：${request.description}`,
    buttons: ["拒绝", "同意"]
  });
  return result.response === 1;
});
```

---

## 9. 测试计划

### 9.1 单元测试
- read_file 读取存在的文件
- read_file 拒绝路径穿越
- write_file 需要审批
- execute_command 命令白名单验证

### 9.2 E2E 测试
- 完整工具循环：读取 → 分析 → 修改
- 审批流程：拒绝后 Agent 收到错误
- 路径穿越防护测试

---

## 10. 成功标准

### P2 完成的标志
- ✅ 9 个核心工具实现并测试通过
- ✅ 审批机制完整可用
- ✅ 工作区守卫防止路径穿越
- ✅ 工具循环正常运行（<10 轮）
- ✅ E2E 测试覆盖核心场景
- ✅ 零回归（所有 P1 测试仍通过）

### 示例对话（P2）
```
用户：帮我修复 src/app.js 里的拼写错误

Agent：我来看看文件内容
→ read_file("src/app.js")

Agent：发现第 42 行 "functon" 应该是 "function"，我来修复
→ edit_file("src/app.js", "functon", "function")
→ [需要审批] 用户同意

Agent：已修复拼写错误，现在运行测试确认
→ execute_command("npm test")
→ [需要审批] 用户同意

Agent：所有测试通过！✅
```
