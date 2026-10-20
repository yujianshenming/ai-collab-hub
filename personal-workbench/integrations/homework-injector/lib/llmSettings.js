// llmSettings.js — 作业注入器的大模型连接设置
//
// API Key 只在进程内短暂使用，落盘时使用 Windows 当前用户 DPAPI 加密。
// 该模块不返回密钥给 Web UI；UI 只能看到是否已配置。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DEFAULT_ENDPOINT = 'https://llm-service.polymas.com/api/openai/v1/chat/completions';
const SETTINGS_VERSION = 1;
const SETTINGS_FILE = 'llm-settings.json';

function cleanText(value) {
  return String(value == null ? '' : value).trim();
}

/**
 * 只允许 API 网关 URL，不接受把密钥放进 query、fragment 或 URL 用户信息。
 * HTTPS 是默认要求；为了本地开发，loopback 的 HTTP 端点也可以使用。
 */
function validateEndpoint(value, options = {}) {
  const raw = cleanText(value) || DEFAULT_ENDPOINT;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new Error('大模型 API URL 格式不正确');
  }
  const allowLoopbackHttp = options.allowLoopbackHttp !== false;
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !(allowLoopbackHttp && parsed.protocol === 'http:' && loopback)) {
    throw new Error('大模型 API URL 必须使用 HTTPS（本机 127.0.0.1/localhost 调试可使用 HTTP）');
  }
  if (parsed.username || parsed.password) throw new Error('大模型 API URL 不能包含账号或密码');
  if (parsed.hash) throw new Error('大模型 API URL 不能包含 fragment');
  for (const [key] of parsed.searchParams) {
    if (/(?:api[-_ ]?key|token|secret|password|passwd|credential|authorization|auth)/iu.test(key)) {
      throw new Error('大模型 API URL 不能在 query 中携带凭证');
    }
  }
  return parsed.toString();
}

function settingsPath(dataRoot) {
  const root = path.resolve(dataRoot || path.join(__dirname, '..', 'tmp'));
  return { root, file: path.join(root, SETTINGS_FILE) };
}

function ensureRoot(root) {
  fs.mkdirSync(root, { recursive: true });
}

function runPowerShell(script, input) {
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script
  ], {
    input: String(input || ''),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 1024 * 1024
  });
  if (result.error || result.status !== 0) {
    throw new Error('本机安全存储不可用，请清除旧设置后重试');
  }
  const output = String(result.stdout || '').trim();
  if (!output) throw new Error('本机安全存储未返回结果');
  return output;
}

function protectWithDpapi(secret) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$value = [Console]::In.ReadToEnd()',
    '$bytes = [Text.Encoding]::UTF8.GetBytes($value)',
    '$protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($protected)'
  ].join('; ');
  return runPowerShell(script, secret);
}

function unprotectWithDpapi(ciphertext) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$value = [Console]::In.ReadToEnd()',
    '$blob = [Convert]::FromBase64String($value)',
    '$bytes = [Security.Cryptography.ProtectedData]::Unprotect($blob, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Text.Encoding]::UTF8.GetString($bytes)'
  ].join('; ');
  return runPowerShell(script, ciphertext);
}

// 非 Windows 主要用于开发/单测，仍然使用认证加密而不是明文。生产 Windows
// 始终优先走 DPAPI；便携回退的密钥由当前用户与主机信息派生，不能跨用户解密。
function portableKey() {
  const identity = [
    os.userInfo?.().username || process.env.USERNAME || process.env.USER || 'user',
    os.hostname(),
    process.platform
  ].join('|');
  return crypto.createHash('sha256').update(identity, 'utf8').digest();
}

function protectSecret(secret) {
  if (process.platform === 'win32') return { algorithm: 'dpapi-current-user', value: protectWithDpapi(secret) };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', portableKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  return {
    algorithm: 'portable-aes-256-gcm',
    value: `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`
  };
}

function unprotectSecret(record) {
  const algorithm = cleanText(record && record.algorithm);
  const value = cleanText(record && record.value);
  if (!algorithm || !value) return '';
  if (algorithm === 'dpapi-current-user') {
    if (process.platform !== 'win32') throw new Error('该设置由 Windows 当前用户加密，无法在此系统解密');
    return unprotectWithDpapi(value);
  }
  if (algorithm === 'portable-aes-256-gcm') {
    const [ivText, tagText, encryptedText] = value.split('.');
    if (!ivText || !tagText || !encryptedText) throw new Error('已保存的密钥格式无效');
    const decipher = crypto.createDecipheriv('aes-256-gcm', portableKey(), Buffer.from(ivText, 'base64'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(encryptedText, 'base64')), decipher.final()]).toString('utf8');
  }
  throw new Error('已保存的密钥加密方式不受支持');
}

function readRecord(dataRoot) {
  const { file } = settingsPath(dataRoot);
  if (!fs.existsSync(file)) return {};
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error('已保存的大模型连接设置损坏，请清除后重新填写');
  }
  if (!record || typeof record !== 'object') throw new Error('已保存的大模型连接设置无效，请清除后重新填写');
  return record;
}

function loadLlmSettings(dataRoot) {
  const record = readRecord(dataRoot);
  const endpoint = validateEndpoint(record.endpoint || DEFAULT_ENDPOINT);
  let apiKey = '';
  if (record.apiKeyProtected) apiKey = unprotectSecret(record.apiKeyProtected);
  return { endpoint, apiKey, configured: Boolean(apiKey) };
}

function getLlmSettingsStatus(dataRoot) {
  try {
    const settings = loadLlmSettings(dataRoot);
    return { endpoint: settings.endpoint, configured: settings.configured };
  } catch (error) {
    return { endpoint: DEFAULT_ENDPOINT, configured: false, warning: error.message };
  }
}

function atomicWrite(file, value) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (ignore) { /* best effort */ }
    fs.renameSync(temp, file);
  }
}

/** 保存 endpoint；apiKey 为空时保留已有密钥，clearApiKey=true 才会清除。 */
function saveLlmSettings(dataRoot, options = {}) {
  const { root, file } = settingsPath(dataRoot);
  ensureRoot(root);
  let existing = {};
  try {
    existing = readRecord(dataRoot);
  } catch (error) {
    // “清除密钥”必须能修复损坏或无法在当前用户解密的旧设置，不能被旧密文卡死。
    if (options.clearApiKey !== true) throw error;
  }
  const endpoint = validateEndpoint(options.endpoint || existing.endpoint || DEFAULT_ENDPOINT);
  let apiKey = '';
  if (options.clearApiKey !== true) {
    if (existing.apiKeyProtected) apiKey = unprotectSecret(existing.apiKeyProtected);
    if (options.apiKey != null && cleanText(options.apiKey)) apiKey = cleanText(options.apiKey);
  }
  const next = { version: SETTINGS_VERSION, endpoint, updatedAt: new Date().toISOString() };
  if (apiKey) next.apiKeyProtected = protectSecret(apiKey);
  atomicWrite(file, next);
  return { endpoint, configured: Boolean(apiKey) };
}

module.exports = {
  DEFAULT_ENDPOINT,
  SETTINGS_FILE,
  validateEndpoint,
  loadLlmSettings,
  getLlmSettingsStatus,
  saveLlmSettings,
  protectSecret,
  unprotectSecret
};
