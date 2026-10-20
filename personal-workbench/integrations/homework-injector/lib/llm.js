// llm.js — OpenAI 兼容的大模型客户端（默认 Polymas 公司网关，兼容 DeepSeek）
const fs = require('fs');
const os = require('os');
const path = require('path');

function loadConfig() {
  const cfgPath = path.join(__dirname, '..', 'config.json');
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

function readCredentialsYaml() {
  try {
    const credPath = path.join(os.homedir(), '.dsh', '.credentials.yaml');
    if (!fs.existsSync(credPath)) return {};
    const keys = {};
    for (const line of fs.readFileSync(credPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*(POLYMAS_API_KEY|DEEPSEEK_API_KEY)\s*:\s*(\S+)/);
      if (m) keys[m[1]] = m[2];
    }
    return keys;
  } catch (e) { return {}; }
}

/**
 * 解析 API Key：优先级
 *   1. opts.apiKey / 环境变量 LLM_API_KEY
 *   2. config.json 的 llm.apiKey
 *   3. 环境变量 POLYMAS_API_KEY / DEEPSEEK_API_KEY
 *   4. ~/.dsh/.credentials.yaml（按 endpoint 域选择：polymas 网关用 POLYMAS_API_KEY，否则用 DEEPSEEK_API_KEY）
 */
function resolveApiKey(opts, cfg) {
  if (opts.apiKey) return opts.apiKey;
  if (process.env.LLM_API_KEY) return process.env.LLM_API_KEY;
  if (cfg.apiKey) return cfg.apiKey;
  if (process.env.POLYMAS_API_KEY) return process.env.POLYMAS_API_KEY;
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;
  const cred = readCredentialsYaml();
  if (cred.POLYMAS_API_KEY || cred.DEEPSEEK_API_KEY) {
    const endpoint = opts.endpoint || process.env.LLM_ENDPOINT || cfg.endpoint;
    if (endpoint.includes('polymas.com') && cred.POLYMAS_API_KEY) return cred.POLYMAS_API_KEY;
    return cred.DEEPSEEK_API_KEY || cred.POLYMAS_API_KEY;
  }
  return '';
}

/**
 * 调用大模型（OpenAI 兼容 chat/completions）。
 * @param {Array<{role:string, content:string}>} messages
 * @param {object} [opts] 覆盖配置，如 {model, temperature, jsonMode, apiKey}
 * @returns {Promise<string>} 模型返回文本
 */
async function chat(messages, opts = {}) {
  const cfg = loadConfig().llm;
  const endpoint = opts.endpoint || process.env.LLM_ENDPOINT || cfg.endpoint;
  const apiKey = resolveApiKey(opts, cfg);
  if (!apiKey) {
    throw new Error('缺少 LLM API Key：请在 tool/config.json 的 llm.apiKey 填写，或设置环境变量（POLYMAS_API_KEY / DEEPSEEK_API_KEY）');
  }
  const model = opts.model || process.env.LLM_MODEL || cfg.model;
  const body = {
    model,
    messages,
    temperature: opts.temperature ?? cfg.temperature,
    stream: false
  };
  if (opts.jsonMode) {
    body.response_format = { type: 'json_object' };
  }
  if (Number.isFinite(Number(opts.maxTokens)) && Number(opts.maxTokens) > 0) {
    body.max_tokens = Math.max(1, Math.round(Number(opts.maxTokens)));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || cfg.timeoutMs || 120000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`LLM API 错误 ${resp.status}: ${errText.substring(0, 500)}`);
    }
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    if (content == null) throw new Error('LLM 返回中没有内容: ' + JSON.stringify(data).substring(0, 500));
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调用 LLM 并要求返回 JSON 对象。
 * @param {Array<{role:string, content:string}>} messages
 * @returns {Promise<object>}
 */
/**
 * 修复模型常见的非法 JSON：字符串内未转义引号/换行、非法反斜杠、尾逗号。
 */
function repairLlmJson(raw) {
  let s = String(raw || '').replace(/^\uFEFF/, '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);

  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inStr) {
      if (c === '"') inStr = true;
      out += c;
      continue;
    }
    if (c === '\\') {
      const n = s[i + 1];
      if (n && '"\\/bfnrtu'.includes(n)) {
        out += c;
        out += n;
        i += 1;
      } else {
        out += '\\\\';
      }
      continue;
    }
    if (c === '\n') { out += '\\n'; continue; }
    if (c === '\r') { out += '\\r'; continue; }
    if (c === '\t') { out += '\\t'; continue; }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && /[ \t\r\n]/.test(s[j])) j += 1;
      const next = s[j];
      if (next === ':' || next === ',' || next === '}' || next === ']' || next === undefined) {
        inStr = false;
        out += c;
      } else {
        out += '\\"';
      }
      continue;
    }
    out += c;
  }
  out = out.replace(/,\s*([}\]])/g, '$1');
  return out;
}

function parseJsonLoose(raw) {
  const cleaned = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (e1) {
    try {
      const sliced = cleaned.match(/\{[\s\S]*\}/);
      if (sliced) return JSON.parse(sliced[0]);
    } catch (e2) { /* 继续修复 */ }
    try {
      return JSON.parse(repairLlmJson(raw));
    } catch (e3) {
      throw new Error('LLM 返回的不是有效 JSON: ' + String(e3.message || e3) + ' | ' + String(raw).substring(0, 280));
    }
  }
}

async function chatJson(messages, opts = {}) {
  const raw = await chat(messages, { ...opts, jsonMode: true });
  try {
    return parseJsonLoose(raw);
  } catch (e) {
    if (/额度不足|quota/i.test(explainLlmError(e))) throw e;
    // 修复仍失败时，再要模型用不带 json_object 的方式输出一次
    const raw2 = await chat(messages, { ...opts, jsonMode: false });
    return parseJsonLoose(raw2);
  }
}

/** 把网关/模型错误转成可操作的中文提示 */
function explainLlmError(err) {
  const msg = String((err && err.message) || err || '');
  if (/quota|insufficient.?quota|exceeded your current quota/i.test(msg)) {
    return '当前模型额度不足或无权使用，请更换其他模型后重试（如 gpt-5.6-sol、claude-sonnet-4-6）';
  }
  if (/rate.?limit|too many requests|429/i.test(msg)) {
    return '当前模型请求过于频繁，请稍后重试或更换模型';
  }
  if (/504|timeout|aborted|AbortError/i.test(msg)) {
    return '大模型网关超时，请稍后重试或更换模型';
  }
  // 网关错误有时会回显请求头/请求体；对外只保留可操作的摘要，避免密钥进入日志或 UI。
  return msg
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [已隐藏]')
    .replace(/(?:api[-_ ]?key|token|密钥)\s*[:=]\s*[^\s,;，；]+/giu, '$1: [已隐藏]')
    .replace(/\s+/g, ' ')
    .substring(0, 240);
}

/** 使用极短请求验证网关、模型和密钥；不返回模型内容，避免把意外回显带进 UI。 */
async function testConnection(opts = {}) {
  const started = Date.now();
  const model = opts.model || loadConfig().llm.model;
  await chat([
    { role: 'system', content: '你是连通性测试服务。只回复 OK。' },
    { role: 'user', content: '只回复 OK' }
  ], {
    ...opts,
    model,
    temperature: 0,
    maxTokens: Number(opts.maxTokens) > 0 ? opts.maxTokens : 8,
    timeoutMs: Number(opts.timeoutMs) > 0 ? opts.timeoutMs : 15000
  });
  return { ok: true, model, latencyMs: Date.now() - started };
}

module.exports = { chat, chatJson, testConnection, loadConfig, explainLlmError, parseJsonLoose, repairLlmJson };
