# 📋 可调节上下文窗口设计

> 用户需求：支持 128k、256k、512k、1M 窗口大小可选  
> 集成到：P3 上下文管理

---

## 1. 核心特性

### 1.1 4 个预设窗口

```javascript
const CONTEXT_PRESETS = {
  small: { name: "小 (128k)", totalTokens: 128000 },
  medium: { name: "中 (256k)", totalTokens: 256000 },
  large: { name: "大 (512k)", totalTokens: 512000 },
  xlarge: { name: "超大 (1M)", totalTokens: 1000000 }
};
```

### 1.2 动态压缩阈值

每个窗口大小自动计算压缩参数：

```javascript
class ContextManager {
  constructor(windowSize = 256000) {
    this.totalTokens = windowSize;
    this.fixedCost = 18000;  // 系统提示(5k) + Skill(10k) + 记忆(3k)
    this.availableTokens = windowSize - this.fixedCost;
    this.compressionThreshold = windowSize * 0.7;
    this.warningThreshold = windowSize * 0.6;
    this.messagesBudget = Math.floor(this.availableTokens * 0.8);
  }
}
```

### 1.3 窗口对比

| 窗口 | 对话预算 | 可保留轮数 | 用途 |
|-----|--------|----------|------|
| **128k** | 88k | ~90 轮 | 轻量级工作 |
| **256k** | 190k | ~200 轮 | 日常推荐 |
| **512k** | 395k | ~400 轮 | 复杂项目 |
| **1M** | 786k | ~800 轮 | 企业级 |

---

## 2. UI 设计

### 2.1 会话创建时选择

```
┌────────────────────────────────────┐
│ 🆕 新建会话                         │
├────────────────────────────────────┤
│ 上下文窗口大小：                    │
│                                    │
│ ○ 128k (小) - 轻量级               │
│ ● 256k (中) - 推荐                 │
│ ○ 512k (大) - 复杂项目             │
│ ○ 1M (超大) - 企业级               │
│                                    │
│ 💰 估算月成本：$20                 │
│  [创建]                            │
└────────────────────────────────────┘
```

### 2.2 实时监控

```
┌────────────────────────────────────┐
│ 📊 上下文占用：193k / 256k (75%)   │
│                                    │
│ 固定成本：18k (7%)                 │
│ 对话历史：127k (50%)               │
│ 缓冲：48k (19%)                    │
│                                    │
│ ⚠️ 接近阈值（70%）                 │
│  [压缩]  [升级到 512k]             │
└────────────────────────────────────┘
```

---

## 3. IPC 接口

```javascript
// 设置窗口大小
ipcRenderer.invoke("agent:set-context-window", sessionId, 512000)

// 获取统计信息
ipcRenderer.invoke("agent:get-context-stats", sessionId)

// 手动压缩
ipcRenderer.invoke("agent:compress-context", sessionId)

// 获取预设列表
ipcRenderer.invoke("agent:get-context-presets")
```

---

## 4. 运行时调整

用户可以在任何时刻修改窗口大小：

- **升级**（如 256k → 512k）：直接更新配置
- **降级**（如 512k → 256k）：自动压缩历史

---

## 5. 成本模型

每个窗口对应不同的运行成本（基于 LLM 定价）

```
128k: ~$10/月  (1 会话 × 200 轮)
256k: ~$20/月  (推荐)
512k: ~$40/月
1M: ~$80/月
```

---

## 6. 智能建议

Agent 会根据使用情况建议升级/降级：

- **升级**：频繁压缩 → 建议更大窗口
- **降级**：长期低占用 → 建议节省成本

---

## 集成到 P3

该特性作为 P3 上下文管理的核心模块：

- ✅ ContextManager 类（动态计算）
- ✅ UI 选择器（新建 + 设置）
- ✅ IPC 接口（设置 + 查询）
- ✅ 自动建议系统

**预计 3-4 天完成**（P3 总时间内）
