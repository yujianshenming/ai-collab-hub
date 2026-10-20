// ============ Polymas OpenAI 兼容客户端（M2，仅主进程使用） ============
// 安全边界（计划书 §6）：
// - Base URL 默认公司网关（`LLM_GATEWAY_BASE_URL`）；主进程经 `getBaseUrl` 注入有效地址
//   （prefs 用户设置 > 公司默认，E2E 回环 env 覆写仅供测试）；`baseUrl` 参数仅供本地假服务测试注入。
// - API key 只经 Authorization 头发出；错误消息、返回值一律经 sanitizeErrorText 脱敏。
// - 响应体硬上限 2 MiB；默认超时 60s，连接测试 15s；AbortController 支持取消。
"use strict";

const { LLM_GATEWAY_BASE_URL, normalizeModelsResponse } = require("./llm-model-registry.js");

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60000;
const TEST_TIMEOUT_MS = 15000;
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const STREAM_IDLE_TIMEOUT_MS = 60000;
const STREAM_TOTAL_TIMEOUT_MS = 15 * 60 * 1000;
// F1：工具调用与工具消息的安全上限（防非法 id/名、超长参数注入）
const TOOL_CALL_ID_PATTERN = /^[A-Za-z0-9_\-.:]{1,120}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_\-.]{1,64}$/;
const MAX_TOOL_CALLS = 32;
const MAX_TOOL_ARGUMENT_BYTES = 64 * 1024;
const MAX_TOOL_CONTENT_BYTES = 128 * 1024;

// 网关错误 → 用户可理解的安全文案；不透传原始响应体（可能包含回显的请求头）
function safeErrorForStatus(status) {
  if (status === 401) return "认证失败：API key 无效或已过期";
  if (status === 403) return "没有权限访问该模型";
  if (status === 404) return "模型或接口不存在";
  if (status === 429) return "请求过于频繁，请稍后再试";
  if (status >= 500) return `网关服务异常（${status}）`;
  return `请求失败（${status}）`;
}

// 从任意文本中抹去 key，避免异常路径把密钥带进日志/renderer
function sanitizeErrorText(text, apiKey) {
  let safe = String(text || "");
  if (apiKey && safe.includes(apiKey)) safe = safe.split(apiKey).join("[REDACTED]");
  safe = safe.replace(/Bearer\s+[\w.\-]+/gi, "Bearer [REDACTED]");
  return safe.slice(0, 500);
}

// 读取响应体并施加 2 MiB 硬上限
async function readBodyCapped(response) {
  const lengthHeader = Number(response.headers?.get?.("content-length") || 0);
  if (lengthHeader > MAX_RESPONSE_BYTES) throw new Error("响应体超过大小上限");
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) throw new Error("响应体超过大小上限");
  return text;
}

// choices[0].message.content：兼容纯字符串与内容数组两种形状
function extractMessageContent(payload) {
  const message = payload?.choices?.[0]?.message;
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

function extractProviderErrorHints(text, apiKey) {
  try {
    const payload = JSON.parse(String(text || ""));
    const error = payload?.error && typeof payload.error === "object" ? payload.error : payload;
    const code = [error?.code, error?.type, payload?.code, payload?.type]
      .find((value) => typeof value === "string" && value.trim()) || "";
    const message = [error?.message, payload?.message, payload?.error]
      .find((value) => typeof value === "string" && value.trim()) || "";
    return {
      code: sanitizeErrorText(code, apiKey).slice(0, 160),
      message: sanitizeErrorText(message, apiKey).slice(0, 320)
    };
  } catch {
    return { code: "", message: "" };
  }
}

function normalizeMessageContent(content) {
  if (typeof content === "string") return { ok: true, content };
  if (!Array.isArray(content) || !content.length) return { ok: false, error: "消息内容格式不合法" };
  const normalized = [];
  let imageCount = 0;
  for (const part of content) {
    if (typeof part === "string") {
      normalized.push(part);
      continue;
    }
    if (!part || typeof part !== "object") return { ok: false, error: "消息内容格式不合法" };
    if (part.type === "text" && typeof part.text === "string") {
      normalized.push({ type: "text", text: part.text.slice(0, 128 * 1024) });
      continue;
    }
    if (part.type === "image_url" && part.image_url && typeof part.image_url.url === "string") {
      const url = part.image_url.url;
      const match = url.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i);
      if (!match) return { ok: false, error: "只允许发送内联图片，已拒绝外部图片地址" };
      if (Buffer.byteLength(match[2], "base64") > MAX_INLINE_IMAGE_BYTES) {
        return { ok: false, error: "图片超过大小上限" };
      }
      imageCount += 1;
      if (imageCount > 1) return { ok: false, error: "一次诊断最多发送一张图片" };
      normalized.push({ type: "image_url", image_url: { url } });
      continue;
    }
    return { ok: false, error: "消息内容格式不合法" };
  }
  return { ok: true, content: normalized };
}

// F1：工具调用数组净化——非法条目丢弃（不整体拒绝），最多保留 32 条有效项；
// arguments 必须为字符串且 ≤64KB；id/name 经白名单模式校验后重新组装固定形状
function normalizeToolCalls(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_TOOL_CALLS) break;
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const fn = item.function;
    const name = fn && typeof fn.name === "string" ? fn.name.trim() : "";
    const args = fn ? fn.arguments : undefined;
    if (!TOOL_CALL_ID_PATTERN.test(id) || !TOOL_NAME_PATTERN.test(name) || typeof args !== "string") continue;
    if (Buffer.byteLength(args, "utf8") > MAX_TOOL_ARGUMENT_BYTES) continue;
    out.push({ id, type: "function", function: { name, arguments: args } });
  }
  return out;
}

function normalizeMessages(messages, { maxMessages = 32 } = {}) {
  if (!Array.isArray(messages)) return { ok: false, error: "消息格式不合法" };
  if (!messages.length) return { ok: true, messages: [] };
  const normalized = [];
  for (const message of messages.slice(0, maxMessages)) {
    if (!message || typeof message !== "object") return { ok: false, error: "消息格式不合法" };
    const role = String(message.role || "").trim();
    if (!["system", "user", "assistant", "tool"].includes(role)) return { ok: false, error: "消息角色不合法" };
    if (role === "tool") {
      // F1：工具回传消息必须携带合法 tool_call_id（与 assistant.tool_calls[].id 对应）
      const toolCallId = typeof message.tool_call_id === "string" ? message.tool_call_id.trim() : "";
      if (!TOOL_CALL_ID_PATTERN.test(toolCallId)) return { ok: false, error: "工具消息缺少合法的 tool_call_id" };
      if (typeof message.content !== "string") return { ok: false, error: "工具消息内容必须是字符串" };
      normalized.push({ role, tool_call_id: toolCallId, content: message.content.slice(0, MAX_TOOL_CONTENT_BYTES) });
      continue;
    }
    const content = normalizeMessageContent(message.content);
    if (!content.ok) return content;
    const entry = { role, content: content.content };
    if (role === "assistant") {
      const toolCalls = normalizeToolCalls(message.tool_calls);
      if (toolCalls.length) entry.tool_calls = toolCalls;
    }
    normalized.push(entry);
  }
  return { ok: true, messages: normalized };
}

// getApiKey: () => string|Promise<string>，由 main.js 注入（safeStorage/env）
function createLlmClient(options = {}) {
  const staticBaseUrl = String(options.baseUrl || LLM_GATEWAY_BASE_URL).replace(/\/+$/, "");
  const getBaseUrlOption = typeof options.getBaseUrl === "function" ? options.getBaseUrl : null;
  const getApiKey = typeof options.getApiKey === "function" ? options.getApiKey : () => "";
  const fetchImpl = options.fetchImpl || fetch;
  const retryPolicy = options.retryPolicy && typeof options.retryPolicy.run === "function"
    ? options.retryPolicy
    : null;

  async function runWithRetry(operation, { signal } = {}) {
    if (!retryPolicy) return operation(signal);
    let lastResult = null;
    try {
      return await retryPolicy.run(async ({ signal: retrySignal }) => {
        const result = await operation(retrySignal || signal);
        lastResult = result;
        if (!result?.ok && typeof retryPolicy.isRetryable === "function" && retryPolicy.isRetryable(result)) {
          const retryError = new Error(String(result.error || "模型网关请求失败"));
          retryError.status = Number(result.status) || undefined;
          retryError.code = result.code || undefined;
          retryError.result = result;
          throw retryError;
        }
        return result;
      }, { signal, onRetry: options.onRetry });
    } catch (error) {
      if (error?.result) return error.result;
      if (lastResult && !lastResult.ok) return lastResult;
      if (signal?.aborted) return { ok: false, error: "请求已取消", cancelled: true };
      return { ok: false, error: `无法连接模型网关：${sanitizeErrorText(error?.message)}` };
    }
  }

  function resolveBaseUrl() {
    if (getBaseUrlOption) {
      try {
        const fromPrefs = String(getBaseUrlOption() || "").trim().replace(/\/+$/, "");
        if (fromPrefs) return fromPrefs;
      } catch {}
    }
    return staticBaseUrl;
  }

  async function request(pathname, { method = "GET", body, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
    const apiKey = String((await getApiKey()) || "");
    if (!apiKey) return { ok: false, error: "尚未配置 API key" };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);
    const onOuterAbort = () => controller.abort(signal?.reason || new Error("cancelled"));
    if (signal) {
      if (signal.aborted) onOuterAbort();
      else signal.addEventListener("abort", onOuterAbort, { once: true });
    }

    try {
      const response = await fetchImpl(`${resolveBaseUrl()}${pathname}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal
      });
      const text = await readBodyCapped(response);
      if (!response.ok) {
        const provider = extractProviderErrorHints(text, apiKey);
        return {
          ok: false,
          status: response.status,
          error: safeErrorForStatus(response.status),
          ...(provider.code ? { code: provider.code } : {}),
          ...(provider.message ? { message: provider.message } : {})
        };
      }
      if (!text.trim()) return { ok: false, error: "网关返回空响应" };
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        return { ok: false, error: "网关响应不是合法 JSON" };
      }
      return { ok: true, payload };
    } catch (error) {
      if (controller.signal.aborted) {
        const reason = String(controller.signal.reason?.message || controller.signal.reason || "");
        if (reason.includes("timeout")) return { ok: false, error: "请求超时", timedOut: true };
        return { ok: false, error: "请求已取消", cancelled: true };
      }
      return { ok: false, error: `无法连接模型网关：${sanitizeErrorText(error?.message, apiKey)}` };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onOuterAbort);
    }
  }

  // GET /models：返回 { ok, ids }；形状不识别按失败处理，调用方保留本地注册表
  async function listModels({ signal, timeoutMs = TEST_TIMEOUT_MS } = {}) {
    const result = await request("/models", { timeoutMs, signal });
    if (!result.ok) return result;
    const ids = normalizeModelsResponse(result.payload);
    if (!ids) return { ok: false, error: "无法识别 /models 返回形状" };
    return { ok: true, ids };
  }

  // POST /chat/completions：返回 { ok, content }（无 tool_calls 时）/ { ok, content, toolCalls, finishReason? }；
  // 空内容且无工具调用视为失败
  async function chatCompletion({ model, messages, tools, temperature = 0, maxTokens, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const normalized = normalizeMessages(messages);
    if (!normalized.ok) return normalized;
    const body = { model, messages: normalized.messages, temperature };
    if (Array.isArray(tools) && tools.length) body.tools = tools;
    if (Number.isInteger(maxTokens) && maxTokens > 0) body.max_tokens = maxTokens;
    const result = await runWithRetry(
      (requestSignal) => request("/chat/completions", { method: "POST", body, timeoutMs, signal: requestSignal }),
      { signal }
    );
    if (!result.ok) return result;
    const content = extractMessageContent(result.payload);
    const toolCalls = normalizeToolCalls(result.payload?.choices?.[0]?.message?.tool_calls);
    const finishReason = String(result.payload?.choices?.[0]?.finish_reason || "");
    if (!String(content).trim() && !toolCalls.length) return { ok: false, error: "模型返回了空内容" };
    if (toolCalls.length) {
      return { ok: true, content: String(content || ""), toolCalls, ...(finishReason ? { finishReason } : {}) };
    }
    return { ok: true, content };
  }

  // POST /chat/completions（stream:true）：兼容标准 delta 与部分网关的 message 增量。
  // 形状契约：data: 后无空格、增量在 choices[0].delta/message.content、tool_calls 分片按 index 累积、
  // 无 [DONE]（以流关闭为结束）、usage 为字符串数字。
  // deadlineAt：逻辑上一次请求的绝对截止时间，由重试包装算好后传给每次尝试。
  // 不传则由单次尝试自己从现在起算 —— 但那样 STREAM_TOTAL_TIMEOUT_MS 只能约束单次尝试，
  // 重试会让一次逻辑请求最坏变成 maxAttempts × 15min。
  async function streamChatCompletion({ model, messages, tools, signal, timeoutMs = STREAM_IDLE_TIMEOUT_MS, maxMessages = 200, onEvent, onRetry, deadlineAt = 0, _disableRetry = false } = {}) {
    if (!_disableRetry && retryPolicy && typeof retryPolicy.run === "function") {
      const sharedDeadlineAt = Number(deadlineAt) || (Date.now() + STREAM_TOTAL_TIMEOUT_MS);
      try {
        return await retryPolicy.run(async ({ signal: retrySignal }) => {
          const result = await streamChatCompletion({ model, messages, tools, signal: retrySignal || signal, timeoutMs, maxMessages, onEvent, deadlineAt: sharedDeadlineAt, _disableRetry: true });
          // 已经通过 onEvent 吐出过正文的超时不能重试：重试会复用同一个 onEvent 从头再发一遍，
          // 界面上表现为正文重复/交错。此时原样返回部分结果，由上层决定如何收口。
          const emittedContent = Boolean(String(result?.content || ""));
          const retryableTimeout = result?.timedOut === true && !emittedContent;
          if (!result?.ok && result?.timedOut === true && !retryableTimeout) return result;
          if (!result?.ok && typeof retryPolicy.isRetryable === "function" && retryPolicy.isRetryable(result)) {
            const retryError = new Error(String(result.error || "模型网关请求失败"));
            retryError.status = Number(result.status) || undefined;
            retryError.code = result.code || undefined;
            retryError.result = result;
            throw retryError;
          }
          return result;
        }, { signal, onRetry });
      } catch (error) {
        if (error?.result) return error.result;
        if (signal?.aborted) return { ok: false, error: "请求已取消", cancelled: true };
        return { ok: false, error: `无法连接模型网关：${sanitizeErrorText(error?.message)}` };
      }
    }

    const normalized = normalizeMessages(messages, { maxMessages });
    if (!normalized.ok) return normalized;
    const apiKey = String((await getApiKey()) || "");
    if (!apiKey) return { ok: false, error: "尚未配置 API key" };

    const controller = new AbortController();
    // 截止时间由调用方（重试包装）给出，使多次尝试共享同一个总预算。
    const totalDeadlineAt = Number(deadlineAt) || (Date.now() + STREAM_TOTAL_TIMEOUT_MS);
    let idleTimer = null;
    const armIdleTimer = () => {
      clearTimeout(idleTimer);
      const remainingTotal = totalDeadlineAt - Date.now();
      idleTimer = setTimeout(() => controller.abort(new Error("timeout")), Math.max(1, Math.min(timeoutMs, remainingTotal)));
    };
    const onOuterAbort = () => controller.abort(signal?.reason || new Error("cancelled"));
    if (signal) {
      if (signal.aborted) onOuterAbort();
      else signal.addEventListener("abort", onOuterAbort, { once: true });
    }
    armIdleTimer();

    let content = "";
    let receivedBytes = 0;
    let finishReason = "";
    let usage = null;
    const toolCalls = [];
    const emit = (event) => { try { onEvent?.(event); } catch {} };

    const absorbChunk = (payload) => {
      const choice = Array.isArray(payload?.choices) ? payload.choices[0] : null;
      const message = choice?.message || {};
      const delta = choice?.delta || {};
      const contentPart = typeof delta.content === "string" ? delta.content : message.content;
      if (typeof contentPart === "string" && contentPart) {
        content += contentPart;
        emit({ type: "content-delta", text: contentPart });
      }
      const toolCallFragments = Array.isArray(delta.tool_calls) ? delta.tool_calls : message.tool_calls;
      if (Array.isArray(toolCallFragments)) {
        for (const fragment of toolCallFragments) {
          const index = Number.isInteger(fragment?.index) ? fragment.index : 0;
          const target = toolCalls[index] || (toolCalls[index] = { id: "", type: "function", function: { name: "", arguments: "" } });
          if (fragment?.id) target.id = target.id || fragment.id;
          if (fragment?.type) target.type = fragment.type;
          if (fragment?.function?.name) target.function.name = target.function.name || fragment.function.name;
          if (typeof fragment?.function?.arguments === "string") target.function.arguments += fragment.function.arguments;
        }
      }
      if (choice?.finish_reason) finishReason = String(choice.finish_reason);
      if (payload?.usage && typeof payload.usage === "object") {
        const toNumber = (value) => Number(value) || 0;
        usage = {
          promptTokens: toNumber(payload.usage.prompt_tokens),
          completionTokens: toNumber(payload.usage.completion_tokens),
          totalTokens: toNumber(payload.usage.total_tokens)
        };
        // 缓存命中指标：兼容两种形态（OpenAI 兼容层的 prompt_tokens_details.cached_tokens
        // 与 Anthropic 直通的 cache_*_input_tokens）。只在网关确实返回时才带上字段 ——
        // 补零会让"网关不支持缓存"和"支持但本轮未命中"无法区分。
        const cachedRaw = payload.usage.prompt_tokens_details?.cached_tokens
          ?? payload.usage.cached_tokens
          ?? payload.usage.cache_read_input_tokens;
        if (cachedRaw !== undefined && cachedRaw !== null) usage.cachedPromptTokens = toNumber(cachedRaw);
        const cacheWriteRaw = payload.usage.cache_creation_input_tokens ?? payload.usage.cache_write_input_tokens;
        if (cacheWriteRaw !== undefined && cacheWriteRaw !== null) usage.cacheWriteTokens = toNumber(cacheWriteRaw);
        emit({ type: "usage", usage });
      }
    };

    try {
      const body = { model, messages: normalized.messages, temperature: 0, stream: true };
      if (Array.isArray(tools) && tools.length) body.tools = tools;
      const response = await fetchImpl(`${resolveBaseUrl()}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      if (!response.ok) {
        const text = await readBodyCapped(response).catch(() => "");
        const provider = extractProviderErrorHints(text, apiKey);
        const result = {
          ok: false,
          status: response.status,
          error: safeErrorForStatus(response.status),
          ...(provider.code ? { code: provider.code } : {}),
          ...(provider.message ? { message: provider.message } : {})
        };
        return result;
      }
      if (!response.body || typeof response.body.getReader !== "function") {
        return { ok: false, error: "网关不支持流式响应" };
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let crCarry = "";
      const drainEvents = () => {
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawEvent = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 2);
          if (rawEvent) {
            for (const line of rawEvent.split("\n")) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              const data = trimmed.slice(5).trim();
              if (!data || data === "[DONE]") continue;
              try { absorbChunk(JSON.parse(data)); } catch {}
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        armIdleTimer();
        let text = decoder.decode(value, { stream: true });
        if (crCarry) {
          text = crCarry + text;
          crCarry = "";
        }
        if (text.endsWith("\r")) {
          crCarry = "\r";
          text = text.slice(0, -1);
        }
        buffer += text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        receivedBytes += value?.byteLength || 0;
        if (receivedBytes > MAX_RESPONSE_BYTES) throw new Error("响应体超过大小上限");
        drainEvents();
      }
      // 流结束：冲刷扣留的半截 \r（作为行结束符时归一为 \n），并做最后一次事件提取
      buffer += crCarry.replace(/\r/g, "\n");
      crCarry = "";
      drainEvents();
      const finalToolCalls = normalizeToolCalls(toolCalls.filter(Boolean));
      if (!String(content).trim() && !finalToolCalls.length) return { ok: false, error: "模型返回了空内容" };
      emit({ type: "finish", reason: finishReason });
      return { ok: true, content, toolCalls: finalToolCalls, usage, finishReason };
    } catch (error) {
      if (controller.signal.aborted) {
        const reason = String(controller.signal.reason?.message || controller.signal.reason || "");
        if (reason.includes("timeout")) return { ok: false, error: "请求超时", timedOut: true, content };
        return { ok: false, error: "请求已取消", cancelled: true, content };
      }
      // 传输层错误码挂在 undici 的 error.cause.code（如 UND_ERR_SOCKET / ECONNRESET），
      // 必须透出，否则重试策略看不到错误码，一次瞬时断流就会打死整个 run。
      const transportCode = String(error?.code || error?.cause?.code || "");
      return { ok: false, error: `无法连接模型网关：${sanitizeErrorText(error?.message, apiKey)}`, content, ...(transportCode ? { code: transportCode } : {}) };
    } finally {
      clearTimeout(idleTimer);
      if (signal) signal.removeEventListener("abort", onOuterAbort);
    }
  }

  // 逐模型连接测试：短请求 + 15s 超时；返回 { ok, latencyMs, error? }
  async function testModel(modelId, { signal } = {}) {
    const startedAt = Date.now();
    const result = await chatCompletion({
      model: modelId,
      messages: [{ role: "user", content: "连接测试，请只回复：OK" }],
      maxTokens: 16,
      timeoutMs: TEST_TIMEOUT_MS,
      signal
    });
    const latencyMs = Date.now() - startedAt;
    return result.ok ? { ok: true, latencyMs } : { ok: false, latencyMs, error: result.error };
  }

  return { listModels, chatCompletion, streamChatCompletion, testModel, get baseUrl() { return resolveBaseUrl(); } };
}

module.exports = {
  createLlmClient,
  sanitizeErrorText,
  extractMessageContent,
  normalizeMessageContent,
  normalizeMessages,
  normalizeToolCalls,
  safeErrorForStatus,
  MAX_RESPONSE_BYTES,
  MAX_INLINE_IMAGE_BYTES,
  DEFAULT_TIMEOUT_MS,
  TEST_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  STREAM_TOTAL_TIMEOUT_MS
};
