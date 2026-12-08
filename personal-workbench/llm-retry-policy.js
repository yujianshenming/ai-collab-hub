// LLM 请求的有限重试策略；不包装有副作用的工具调用。
"use strict";

// undici 的 fetch 把传输层失败归一成 UND_ERR_* 系列（对端中途关闭连接为 UND_ERR_SOCKET），
// 这些与 ECONNRESET 同类，都属于可安全重试的瞬时故障。
const DEFAULT_RETRYABLE_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

function isRetryable(error) {
  if (!error || typeof error !== "object") return false;
  if (DEFAULT_RETRYABLE_CODES.has(String(error.code || ""))) return true;
  // 客户端侧超时（首字节或流中途空闲超限）是瞬时故障，和 408/429/5xx 同类：
  // 它由本地 AbortController 触发，没有 HTTP status，必须单独识别，否则整轮请求直接失败。
  // 注意这里是刻意宽松的：本函数只判断"错误类型是否瞬时"，不判断"此刻重试是否安全"。
  // 流式调用重试会复用同一个 onEvent，已经吐出过正文的超时再重试会让界面正文重复，
  // 因此"尚未产出内容"这一前置条件由调用方把关（见 llm-client.js streamChatCompletion
  // 的 emittedContent 判断）。新增调用方必须自行满足该前置条件。
  if (error.timedOut === true || error.result?.timedOut === true) return true;
  const status = Number(error.status ?? error.statusCode);
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function createRetryPolicy({ maxAttempts = 3, baseDelayMs = 250, sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay)), classify = isRetryable } = {}) {
  const attemptsLimit = Math.max(1, Math.min(10, Number(maxAttempts) || 1));
  const delayBase = Math.max(0, Math.min(60_000, Number(baseDelayMs) || 0));

  async function run(operation, { signal, sideEffect = false, onRetry } = {}) {
    if (typeof operation !== "function") throw new TypeError("retry operation 必须是函数");
    let attempt = 0;
    while (attempt < attemptsLimit) {
      if (signal?.aborted) throw new Error("操作已取消");
      attempt += 1;
      try {
        return await operation({ attempt, signal });
      } catch (error) {
        if (signal?.aborted) throw new Error("操作已取消");
        if (sideEffect || attempt >= attemptsLimit || !classify(error)) throw error;
        const delayMs = delayBase * (2 ** (attempt - 1));
        const event = { attempt, nextAttempt: attempt + 1, delayMs, code: String(error?.code || ""), status: Number(error?.status ?? error?.statusCode) || 0 };
        try { onRetry?.(event); } catch { /* 观察器失败不影响重试。 */ }
        await sleep(delayMs, { signal, attempt });
      }
    }
    throw new Error("重试次数耗尽");
  }

  return { run, isRetryable: classify };
}

module.exports = { createRetryPolicy, isRetryable };
