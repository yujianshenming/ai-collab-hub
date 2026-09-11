# 能力训练插件迁移矩阵

> 目标：把 `C:\Users\24391\Downloads\chrome-extension-skill-training-course-main` 的可用能力逐项迁移到个人工作台；插件源码与 `dist` 永久保留，作为兼容后备与行为参照。本文只记录已由代码或测试证实的状态。

## 判定口径

- **原生已迁移**：工作台有独立的 main/preload/renderer 实现，且有自动化测试覆盖关键路径。
- **兼容可用**：工作台可以加载原插件，但能力仍依赖插件页面、Chrome API 或原插件代码；不计入原生迁移完成。
- **部分迁移**：已有工作台实现，但仍缺少插件中的关键分支、持久化或真实页面验收。
- **待迁移**：已从插件源码/构建产物确认功能，但工作台尚无等价实现。

## 功能矩阵

| 插件能力 | 插件证据 | 工作台现状 | 状态 | 下一验收标准 |
| --- | --- | --- | --- | --- |
| 侧边栏 AI 对话、会话恢复、自动生成/自动运行 | `pages/side-panel/src/hooks/useAgentChat.ts`、`SidePanel.tsx` | 原生训练助手支持普通对话、会话恢复、固定模型自动回答、自动运行、调试步骤，以及有界的多会话历史列表/详情、重命名、恢复、删除、清空和 TXT/DOCX 导出；Pro 对话走受控页面桥接 | 原生代码已迁移 | 隔离 E2E 已覆盖普通 AI 回答和会话历史；真实平台人工确认 Pro 和真实训练状态 |
| 训练任务 URL/任务 ID/脚本步骤识别 | `background/index.ts`、`background-bridge.ts` | 主进程返回脱敏上下文，支持精确 URL、Pro 路径、task/course ID 和嵌套步骤归一；切换上下文会清理旧 Pro 通道 | 原生代码已迁移 | 真实登录页面人工确认步骤内容、状态和重启恢复一致 |
| 平台 API 与 Cookie/Auth 代理 | `background/index.ts`、`background-bridge.ts` | 原生 API 固定 `cloudapi.polymas.com`、endpoint/method/body 和当前活动页面；主进程读取 Cookie/Auth，普通 renderer API 拒绝写端点 | 原生代码已迁移 | 真实登录/未登录和 lookalike 域名人工确认；平台写入仍需显式确认 |
| 能力训练 Pro WebSocket | `ability-training-pro-client.ts`、legacy injector bridge | 原生受控页面 bridge 主动固定连接 `wss://cloudapi.polymas.com/ai-platform/ws/trainV2`，支持 connect、输入、poll、心跳、结束和 close；不接受任意脚本；Electron renderer 运行时 bridge E2E 8/8 | 部分迁移 | 真实 Pro 页面仍需人工确认真实 WSS 收发、断线和切换页面后的关闭 |
| Prompt 编辑器、卡片修改、历史与下载 | `prompt-editor-service.ts`、`prompt-editor-storage.ts` | 原生支持卡片读取、单卡编辑、AI 批量修改预览、注册模型选择/连通性测试、历史查询/原始 Prompt 回滚/删除/清空和合并 Markdown 导出；全部/选中卡片可独立导出 TXT 并使用安全子目录，另支持评估报告/任务文档参考文件输入；写回前主进程重新读取原卡片并要求确认 | 原生代码已迁移 | 隔离 E2E 已覆盖模型选择、连通性测试和全部/选中 TXT 导出；真实平台人工确认卡片字段语义和写回结果 |
| 剧本导入、解析与 cards.md 生成 | `legacy-injector/injector.js` | 主进程支持 `.md/.txt/.doc/.docx/.pdf` 文本提取、大小限制、固定模型生成、取消、输出校验、覆盖确认和有界历史；cards.md 可进入平台注入 dry-run | 原生代码已迁移 | 复杂 DOC/PDF 真实样本和真实平台卡片语义人工确认 |
| LLM 模型配置与连通性测试 | `llm-service.ts`、`llm-config-storage.ts`、Settings | 工作台主进程密钥、注册模型、连通性测试和训练助手配置均已接线；训练回答使用固定注册模型，不回传 key | 原生代码已迁移 | 本机配置/网关失败路径已由现有 LLM 测试覆盖；真实公司网关仍按需人工确认 |
| 测试人格/角色配置 | `injector.js`、`personas` API | 原生偏好支持用户角色、对方角色、自定义系统提示、全局限制和有界测试人格 JSON；按任务会话构造消息并持久化 | 原生代码已迁移 | 与插件远端 personas 内容的字段差异需在真实业务样本上人工对照 |
| 评价项解析与创建 | `injector.js`、`createScoreItem` | 原生解析 cards.md 评价区块，合并/去重并限制数量；dry-run 展示评价项，确认后经固定 `createScoreItem` 顺序写入 | 原生代码已迁移 | 真实平台人工确认评分字段；平台写入失败返回部分完成清单，不承诺自动回滚 |
| AI 背景图生成 | `injector.js`、`GENERATE_A_BACKGROUNDS` | 原生按已注入节点重新取原始卡片，经固定图片接口生成并保留原字段写回封面；逐项返回成功/失败 | 原生代码已迁移 | 真实平台人工确认图片格式、封面展示和失败重试策略 |
| 平台配置读取与卡片注入 | legacy `content.js` 的 `INJECT_CARDS` | 原生读取平台配置/开始结束节点，生成节点/流程/配置/评价项 dry-run；确认后主进程顺序写入，partial failure 返回已完成项目 | 原生代码已迁移 | 真实登录页面人工确认；平台接口没有通用回滚，需按 partial 清单人工复核 |
| 旧版插件加载与未来回退 | `dist/manifest.json`、`dist/side-panel`、`dist/legacy-injector` | 有扩展配置、加载、顶栏入口和固定 origin/cookie bridge | 兼容可用 | 保留源码/dist；兼容性回归单独维护，不把它当原生完成 |

## 当前纵向切片

当前原生代码已形成一条完整纵向链路：训练上下文与受限 API → 普通/Pro 对话 → AI 自动回答与自动运行 → Prompt 编辑/模型测试/历史/导出 → 剧本解析与 cards.md → 平台配置、节点、连线、评价项 dry-run/确认写入 → 背景图生成。纯函数、三端契约和隔离 Electron E2E 已闭环；真实登录页面、真实 Pro 通道、复杂文档样本和平台写入结果仍是必须保留的人工验收层。

### 安全边界

1. 平台 host 固定为 `hike-teaching-center.polymas.com`，API origin 固定为 `https://cloudapi.polymas.com`。
2. renderer 只能提交已登记的 endpoint、method、JSON body；主进程决定认证 Cookie 和请求 header。平台写端点不能从通用 API IPC 调用。
3. endpoint 使用显式 allowlist；不接受绝对 URL、跨 origin、任意 header 或任意 Cookie。
4. 上下文响应只返回 URL 派生的 task/course 标识、Pro 标记和认证布尔值，不返回 Cookie/Authorization。
5. 响应和请求体有大小上限；日志只记录 endpoint、method、状态与字段名，不记录 token、Cookie、正文。所有平台写入专用 IPC 都要求 `confirmed: true`，部分失败显式返回完成清单，不伪造回滚。

## 回退策略

原插件源码、构建产物和当前扩展配置不删除。原生能力未完成或真实页面不兼容时，仍可从工作台扩展入口加载插件；兼容层的权限继续按 manifest capability gate 约束。
