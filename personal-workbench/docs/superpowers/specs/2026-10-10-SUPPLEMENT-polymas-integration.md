# Polymas API 原生接入方案补充（基于真实 API 特性）

> 补充到主设计文档 §19 章节  
> 基于 `模型支持.md`（2026-10-09）的实际 API 审计结果  
> 处置记录（2026-10-10）：本文已复核并入主文档（见主文档 §12 评审记录）；§5 中 Base URL 条款以主文档 §9 决策 7「任意 https + 警告」为准。

---

## 总结：关键修正点

基于真实 Polymas API 审计，原计划书 §19 需要以下修正：

1. **`sanitizeModelId` 必须允许空格**（Polymas 返回 `Claude Opus 4.6` 等显示名）
2. **黑名单过滤 3 项**：`completions`、`jmJkd995Dc`、`bAaKoaWcvE3`
3. **家族分类增补**：`MaaS`（OpenAI）、`Spark`（豆包）、大小写不敏感的 `Claude`
4. **显示名与 ID 去重**：`Claude Opus 4.6` = `claude-opus-4-6`
5. **非对话模型标记**：embedding/图像/语音 ~40 个，默认隐藏
6. **删除复杂的健康探测与自动降级**：Polymas `/models` 不保证可用性，改为"失败提示 + 手动切换"
7. **默认模型推荐**：`claude-sonnet-4-6`、`gpt-5.4`（而非 `gpt-5.5`，后者不稳定）

---

## 1. Polymas API 真实特性

### 1.1 核心差异

| 特性 | Polymas | OpenAI 标准 | 影响 |
|------|---------|-------------|------|
| `/models` 格式 | 字符串数组 | `{ object, data }` | 部分客户端失败 |
| 模型总数 | 268 个有效 | < 50 | 必须分类折叠 |
| 模型名 | 含空格（`Claude Opus 4.6`） | kebab-case | 正则必须放宽 |
| 垃圾项 | 3 个黑名单项 | 无 | 显式过滤 |
| 非对话模型 | ~40 个混在列表 | 单独端点 | 标记隐藏 |
| 可用性 | 列表中模型可能 500/空响应 | 列表=可用 | 不能信任 `/models` |

### 1.2 推荐模型（来自审计）

| 场景 | 推荐 | 备注 |
|------|------|------|
| 日常编程 | `claude-sonnet-4-6` | 最稳定 |
| 复杂推理 | `claude-opus-4-8` | 高质量 |
| OpenAI | `gpt-5.4` | 比 5.5 稳定 |
| 长上下文 | `gemini-3.1-pro-preview` | 可能空响应，先测 |
| 国产 | `qwen3.7-max` / `kimi-k2.6` / `glm-5` | 按抽测结果 |

---

## 2. 代码修正

### 2.1 `sanitizeModelId` 放宽

```javascript
// 原版（拒绝空格）：
return /^[A-Za-z0-9][\w.\-:/]*$/.test(id) ? id : '';

// 修正版（允许空格）：
return /^[A-Za-z0-9][\w.\-:/ ]*$/.test(id) ? id : '';
```

### 2.2 黑名单过滤

```javascript
const BLACKLIST = ['completions', 'jmJkd995Dc', 'bAaKoaWcvE3'];
function isBlacklisted(id) {
  return BLACKLIST.includes(id);
}
```

### 2.3 家族分类增补

```javascript
// 增补规则：
if (/claude/i.test(modelId)) return 'claude';  // 大小写不敏感
if (/gpt|o\d|MaaS/i.test(modelId)) return 'openai';  // MaaS 系列
if (/doubao|spark/i.test(modelId)) return 'doubao';  // Spark 系列
```

### 2.4 显示名处理

```javascript
// 目录对象增强
{
  id: "claude-opus-4-6",          // API 调用用这个
  displayName: "Claude Opus 4.6", // UI 显示用这个（可选）
  family: "claude",
  kind: "chat"
}
```

---

## 3. 简化的 LlmGatewayAdapter

**删除**：复杂的健康探测、自动降级、熔断机制  
**保留**：配置管理、模型目录获取、故障统计、链路追踪

核心接口：
- `setConfig(baseUrl, apiKey)` - URL 校验 + Key 存储
- `fetchModels()` - 获取 `/models` + 缓存
- `recordFailure(model, error)` - 统计失败（不自动降级）
- `recordSuccess(model)` - 清除失败计数
- `recordApiCall(metadata)` - 链路追踪

---

## 4. 故障场景处理

| 场景 | 处理 |
|------|------|
| `/models` 失败 | 回退本地 9 模型 + 提示 + 重试按钮 |
| 特定模型 500 | 显示错误 + **不自动切换** + 3 次后提示 |
| API Key 401 | 清空 key + 弹窗提示 + 跳设置 |
| 空响应 | 显示提示 + 记录日志 + 不重试 |

---

## 5. 安全验证清单

- [ ] URL 仅允许 `llm-service.polymas.com`（HTTPS）或 localhost
- [ ] 模型名正则允许空格，拒绝控制字符
- [ ] 黑名单过滤 3 项
- [ ] API Key 加密存储（safeStorage）
- [ ] 错误消息脱敏
- [ ] 非对话模型标记 `kind: non-chat`
- [ ] 故障**不**自动降级
- [ ] 完整链路追踪

---

## 6. 迁移检查清单

- [ ] 确认 Base URL：`https://llm-service.polymas.com/api/openai/v1`
- [ ] 确认 API Key 来源：桌面 `api_key.txt` "公司的apikey"下一行
- [ ] 修改 `sanitizeModelId`：允许空格
- [ ] 添加黑名单：3 项
- [ ] 家族分类：`MaaS`、`Spark`、`Claude`（不敏感）
- [ ] 显示名去重：`Claude Opus 4.6` vs `claude-opus-4-6`
- [ ] 非对话模型隐藏
- [ ] `/models` 失败回退本地注册表
- [ ] 连续失败 3 次 UI 提示
- [ ] 不自动降级：用户选的模型失败不切换
- [ ] 更新 `diagnostics-source.js`
- [ ] 更新 `PROJECT_HANDBOOK.md`

---

## 7. 用户文档要点

**获取 API Key**：
> 桌面 `api_key.txt` 文件中"公司的apikey"下一行（不是首行 `sk-`）

**配置步骤**：
> 设置 → AI 模型 → Base URL 填公司地址 → API Key 粘贴 → 点"获取模型"

**如果自动获取失败**：
> 直接手动选择：`claude-sonnet-4-6` 或 `gpt-5.4`

**模型推荐**：
> - 日常编程：`claude-sonnet-4-6`
> - 复杂推理：`claude-opus-4-8`
> - OpenAI：`gpt-5.4`（比 5.5 稳）
> - 国产：`qwen3.7-max`、`kimi-k2.6`、`glm-5`

**排查异常**：
> - 401 → 检查 API Key
> - 500 → 切换模型
> - 空响应 → 该模型不可用，切换
> - 连续失败 → 查诊断日志