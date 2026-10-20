// ============ 上下文压缩器（P3）：消息总结 + 历史压缩 ============
// compress() 保留最近 N 轮，使用 summarize() 总结其他消息。
// F7：compress 支持对象形态 { windowSize, model, signal, force }（number 参数保持向后兼容）；
// 手动压缩（force）跳过 70% 阈值检查；配对边界修复保证 assistant(toolCalls) 与 tool 回复成对。
// F7 评审修复：保留条数封顶 MAX_RETAIN_MESSAGES=90（≤ runtime 发送窗口 SESSION_HISTORY_LIMIT=100 − 摘要 1 − 余量 9，
// 摘要必进下一轮请求，解除 shadowing）；保留启发式覆盖全体且 >10 条时半量回退（自动路径不再静默 no-op，与 force 统一）；
// ≤10 条维持 {compressed:false}；配对回拉优先保证成对，允许小幅超出保留上限。
"use strict";

const { estimateMessagesTokens } = require("./agent-context-helpers.js");

// F7：总结模型缺省回落（不再硬编码 gpt-4o-mini，路由到调用方会话模型/公司网关默认轻量模型）
const DEFAULT_SUMMARY_MODEL = "claude-sonnet-4-6";
// 半量回退时最少保留的消息条数（force 手动压缩与自动路径共用；历史不足时无可压缩）
const MIN_PRESERVE_MESSAGES = 10;
// F7 评审修复：保留条数硬上限。与 runtime 发送窗口对齐（agent-runtime.js SESSION_HISTORY_LIMIT=100，
// toRequestMessages 对落库历史 slice(-100)）：保留 90 + 摘要 1 + 余量 9（给配对回拉与后续 tool 轮留位），
// 保证压缩后的摘要必落在下一轮请求窗口内，不被 slice(-100) 截掉（shadowing）。
const MAX_RETAIN_MESSAGES = 90;

class ContextCompressor {
  constructor({ client = null } = {}) {
    this.client = client;
  }

  /**
   * 压缩消息列表：保留最近 N 轮，总结其他
   * @param {Array} messages - 消息列表 [{ role, content }, ...]
   * @param {number|object} optionsOrWindowSize - 窗口大小（number，向后兼容）或 { windowSize, model, signal, force }
   * @returns {Promise<{ messages, compressed, stats }>}
   */
  async compress(messages, optionsOrWindowSize = 256000) {
    const options = typeof optionsOrWindowSize === "number"
      ? { windowSize: optionsOrWindowSize }
      : (optionsOrWindowSize && typeof optionsOrWindowSize === "object" ? optionsOrWindowSize : {});
    const windowSize = Number(options.windowSize) || 256000;
    const force = options.force === true;
    const model = typeof options.model === "string" ? options.model.trim() : "";
    const signal = options.signal;

    if (!Array.isArray(messages) || messages.length === 0) {
      return { messages: [], compressed: false, stats: null };
    }

    // 计算当前 token 占用
    const currentTokens = estimateMessagesTokens(messages);
    const threshold = Math.floor(windowSize * 0.7);

    // 未超阈值，无需压缩（force 是手动压缩语义：用户主动要求，跳过该检查）
    if (!force && currentTokens < threshold) {
      return {
        messages: messages.slice(),
        compressed: false,
        stats: null
      };
    }

    // 计算保留条数（每轮约 1500 token；保留 max(10, ...) 轮 → *2 条）
    const preserveRounds = Math.max(10, Math.floor((windowSize * 0.8) / 1500));
    // F7 评审修复：启发式公式保留，仅作为上限来源之一——先封顶到 MAX_RETAIN_MESSAGES（90）。
    // 大窗口（≥256k）下启发式会算出 136+ 条 > 发送窗口 100 条，导致摘要被 slice(-100) 截掉。
    let keepCount = Math.min(preserveRounds * 2, MAX_RETAIN_MESSAGES);
    if (keepCount >= messages.length) {
      // 保留即全体、无可移除：≤10 条无足够历史可压，维持不压缩（force 同语义）；
      // >10 条则半量回退压缩前半部分（与 force 的「窗口内半量」语义统一）——
      // 自动路径在超阈值但保留启发式覆盖全体时同样生效，不再静默 no-op。
      if (messages.length <= MIN_PRESERVE_MESSAGES) {
        return {
          messages: messages.slice(),
          compressed: false,
          stats: null
        };
      }
      keepCount = Math.max(MIN_PRESERVE_MESSAGES, Math.floor(messages.length / 2));
    }

    let boundary = messages.length - keepCount;

    // 配对边界修复：保留区首条是 role:"tool"（其 assistant tool_calls 被切到总结侧）时，
    // 向前把该 assistant 一并纳入保留；边界切在同一 assistant 的多个 tool 回复中间时同理。
    // 选择「把 assistant 纳入保留」（而非把 tool 推入总结侧），保证 assistant(toolCalls) 与 role:"tool"
    // 在保留区始终成对出现，压缩产物可通过 toRequestMessages 净化为合法请求。
    // F7 评审修复注记：回拉使保留条数超过 MAX_RETAIN_MESSAGES 时优先保证配对完整（允许小幅超出，勿拆对）。
    while (boundary > 0 && messages[boundary]?.role === "tool") {
      const toolCallId = messages[boundary]?.toolCallId;
      let owner = -1;
      for (let index = boundary - 1; index >= 0; index--) {
        const candidate = messages[index];
        if (candidate?.role === "assistant" && Array.isArray(candidate.toolCalls)
          && candidate.toolCalls.some((call) => call && call.id === toolCallId)) {
          owner = index;
          break;
        }
      }
      if (owner < 0) break; // 孤儿 tool（历史中无对应 assistant）：不为它扩展保留区
      boundary = owner;
    }

    const recentMessages = messages.slice(boundary);
    const oldMessages = messages.slice(0, boundary);

    if (oldMessages.length === 0) {
      // 没有足够的历史可压缩
      return {
        messages: messages.slice(),
        compressed: false,
        stats: null
      };
    }

    // 总结旧消息
    let summary = "";
    try {
      summary = await this.summarize(oldMessages, { model, signal });
    } catch (error) {
      console.warn("上下文总结失败:", error?.message || String(error));
      summary = this._fallbackSummary(oldMessages);
    }

    // 构造压缩后的消息
    const compressedMessages = [
      {
        role: "system",
        content: `【历史对话总结】\n${summary}`
      },
      ...recentMessages
    ];

    return {
      messages: compressedMessages,
      compressed: true,
      stats: {
        beforeTokens: currentTokens,
        afterTokens: estimateMessagesTokens(compressedMessages),
        preservedRounds: Math.ceil(recentMessages.length / 2),
        compressedRounds: Math.ceil(oldMessages.length / 2)
      }
    };
  }

  /**
   * 使用 LLM 总结消息
   * @param {Array} messages - 消息列表
   * @param {object} [options] - { model, signal }（F7：模型与取消信号透传）
   * @returns {Promise<string>}
   */
  async summarize(messages, options = {}) {
    if (!this.client) {
      return this._fallbackSummary(messages);
    }

    const model = String(options.model || "").trim() || DEFAULT_SUMMARY_MODEL;
    const signal = options.signal;

    // 构造总结提示
    const conversationText = messages
      .map((m) => `[${m.role}]: ${m.content}`)
      .join("\n\n");

    const summaryPrompt = [
      "请用简洁的语言总结以下对话的关键信息和决策。限制在 500 字以内。",
      "只保留重要的背景信息、用户需求和已达成的共识，不包括冗余细节。",
      "",
      conversationText
    ].join("\n");

    try {
      const result = await this.client.streamChatCompletion({
        model, // F7：使用调用方会话模型 / 缺省回落，不再硬编码轻量模型
        messages: [
          {
            role: "user",
            content: summaryPrompt
          }
        ],
        signal
      });

      if (result.ok) {
        return result.content.trim();
      } else {
        return this._fallbackSummary(messages);
      }
    } catch (error) {
      console.warn("LLM 总结失败:", error?.message || String(error));
      return this._fallbackSummary(messages);
    }
  }

  /**
   * 降级处理：如果 LLM 总结失败，使用简单统计
   * @private
   */
  _fallbackSummary(messages) {
    const userMessages = messages.filter((m) => m.role === "user");
    const assistantMessages = messages.filter((m) => m.role === "assistant");

    const topics = userMessages
      .slice(-5) // 最后 5 条用户消息
      .map((m) => m.content.slice(0, 100).split("\n")[0])
      .filter(Boolean);

    return [
      `对话包含 ${messages.length} 条消息（用户: ${userMessages.length}, 助手: ${assistantMessages.length}）。`,
      topics.length > 0 ? `涉及话题：${topics.join("; ")}。` : "",
      "详细内容已被压缩以节省上下文空间。"
    ]
      .filter(Boolean)
      .join(" ");
  }
}

module.exports = { ContextCompressor, MAX_RETAIN_MESSAGES };
