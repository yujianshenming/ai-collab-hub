'use strict';

const SCHEMA_VERSION = 1;
const DEFAULT_MAX_TEXT = 24000;
const DEFAULT_MAX_INCIDENT = 120000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_SOURCE_SNIPPETS = 6;
const MAX_SOURCE_BYTES = 80 * 1024;

const REPORT_HEADINGS = Object.freeze([
  '问题摘要与影响范围',
  '证据时间线',
  '已确认事实与待验证推断',
  '按概率和置信度排序的根因',
  '稳定复现步骤',
  '受影响文件、函数和界面组件',
  '最小修复方案与数据流变化',
  '测试、验收条件和回归风险',
  '缺失证据及进一步采证方法',
  '可直接复制给其他开发模型的完整交接提示'
]);

const SENSITIVE_KEYS = /^(?:api[_-]?key|access[_-]?token|auth(?:orization)?|bearer|cookie|set-cookie|password|secret|private[_-]?key|refresh[_-]?token|client[_-]?secret|credential|credentials|headers?)$/i;
const SENSITIVE_TEXT = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:api[_-]?key|access[_-]?token|authorization|cookie|password|secret|token)\s*[:=]\s*[^\s,;]+/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]{10,}\.[A-Za-z0-9._-]{10,}\b/g,
  /\b(?:sk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g
];

function buildSystemPrompt() {
  return [
    'You are a read-only diagnostic analyst for a desktop workbench.',
    'Analyze only the evidence supplied in the user message. Never invent facts, logs, files, or reproduction results.',
    'You MUST NOT modify, create, delete, or write files; edit source code; return a patch; execute commands; call tools, functions, plugins, or external APIs; change application data; restart processes; or claim that a fix was applied.',
    'Give advice only. Separate confirmed evidence from hypotheses, rank root causes with confidence, and state what is missing.',
    'When screenshots are absent or the request is text-only, explicitly state: AI 未查看截图.',
    'Return a professional Markdown repair recommendation using every required section named in the user request.'
  ].join('\n');
}

function truncateText(value, maxLength = DEFAULT_MAX_TEXT) {
  const text = String(value == null ? '' : value);
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : DEFAULT_MAX_TEXT;
  if (text.length <= limit) return { text, truncated: false };
  const marker = '\n\n[内容已截断]';
  const end = Math.max(0, limit - marker.length);
  return { text: text.slice(0, end) + marker, truncated: true };
}

function redactText(value) {
  let text = String(value == null ? '' : value);
  for (const pattern of SENSITIVE_TEXT) {
    text = text.replace(pattern, match => {
      const label = match.match(/^[^:=\s]+/u);
      return label ? `${label[0]}=[REDACTED]` : '[REDACTED]';
    });
  }
  return text.replace(/[A-Za-z]:\\Users\\[^\\\s]+/gi, '<user-path>');
}

function sanitizeValue(value, options = {}, seen = new WeakSet()) {
  const maxText = options.maxText || DEFAULT_MAX_TEXT;
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return truncateText(redactText(value), maxText).text;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[循环保留值已省略]';
  seen.add(value);

  if (Array.isArray(value)) {
    const result = value.slice(0, options.maxArray || 1000)
      .map(item => sanitizeValue(item, options, seen))
      .filter(item => item !== undefined);
    seen.delete(value);
    return result;
  }

  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEYS.test(key)) continue;
    if (/^(?:image|screenshot)(?:url|path)?$/i.test(key)) continue;
    const clean = sanitizeValue(item, options, seen);
    if (clean !== undefined) result[key] = clean;
  }
  seen.delete(value);
  return result;
}

function isControlledImageUrl(value) {
  if (typeof value !== 'string') return false;
  const match = value.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return false;
  const payload = match[2].replace(/=+$/u, '');
  if (!payload || payload.length % 4 === 1) return false;
  return Math.floor(match[2].length * 3 / 4) <= MAX_IMAGE_BYTES;
}

function getImageUrl(incident) {
  if (!incident || typeof incident !== 'object') return undefined;
  return incident.imageUrl || incident.screenshotDataUrl || incident.screenshotUrl;
}

function normalizeIncident(incident, options = {}) {
  const input = incident && typeof incident === 'object' ? incident : {};
  const imageUrl = getImageUrl(input);
  if (imageUrl !== undefined && !isControlledImageUrl(imageUrl)) {
    throw new TypeError('只允许受控的 data:image/*;base64 图片，拒绝外部图片 URL。');
  }

  const clean = sanitizeValue(input, {
    maxText: options.maxText || DEFAULT_MAX_TEXT,
    maxArray: 1000
  });
  if (clean && typeof clean === 'object') {
    delete clean.imageUrl;
    delete clean.screenshotDataUrl;
    delete clean.screenshotUrl;
  }

  const sourceSnippets = Array.isArray(input.sourceSnippets) ? input.sourceSnippets : [];
  let sourceBytes = 0;
  clean.sourceSnippets = sourceSnippets.slice(0, MAX_SOURCE_SNIPPETS).map(snippet => {
    const item = sanitizeValue(snippet, { maxText: 12000, maxArray: 50 }) || {};
    const serializedItem = JSON.stringify(item);
    const itemBytes = Buffer.byteLength(serializedItem, 'utf8');
    if (sourceBytes + itemBytes > MAX_SOURCE_BYTES) return undefined;
    sourceBytes += itemBytes;
    return item;
  }).filter(Boolean);

  const serialized = JSON.stringify(clean);
  const limited = truncateText(serialized, options.maxIncident || DEFAULT_MAX_INCIDENT);
  return {
    incident: limited.truncated ? { evidence: limited.text } : clean,
    imageUrl,
    incidentTruncated: limited.truncated
  };
}

function buildReportInstruction({ vision = false, visionFallback = false } = {}) {
  const screenshotNote = !vision || visionFallback
    ? '截图状态：AI 未查看截图。不要根据不存在的视觉证据下结论。'
    : '截图状态：AI 已查看用户明确提供的受控截图，并必须把截图观察与其他证据分开。';
  return [
    '请生成固定结构的 Markdown 诊断报告。',
    screenshotNote,
    '每个章节都必须出现；没有证据时写“未提供证据”，不要补写事实。',
    ...REPORT_HEADINGS.map((heading, index) => `${index + 1}. ## ${heading}`),
    '报告只能提出修复建议，不能声称已修改文件、执行命令或验证通过。'
  ].join('\n');
}

function buildIncidentMessages(incident, options = {}) {
  const vision = options.vision === true;
  const visionFallback = options.visionFallback === true;
  const normalized = normalizeIncident(incident, options);
  const hasImage = vision && !visionFallback && Boolean(normalized.imageUrl);
  const context = [
    '以下是经过脱敏和大小限制的只读诊断证据。',
    hasImage || !normalized.imageUrl ? '' : '截图状态：AI 未查看截图。',
    buildReportInstruction({ vision: hasImage, visionFallback }),
    '证据 JSON：',
    JSON.stringify(normalized.incident, null, 2)
  ].filter(Boolean).join('\n\n');

  const content = [{ type: 'text', text: context }];
  if (hasImage) content.push({ type: 'image_url', image_url: { url: normalized.imageUrl } });

  return [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: hasImage ? content : context }
  ];
}

function findHeading(text, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s{0,3}#{1,6}\\s+${escaped}(?:\\s|$)`, 'im').test(text);
}

function validateReportText(value, options = {}) {
  const maxLength = options.maxLength || DEFAULT_MAX_TEXT;
  const limited = truncateText(value, maxLength);
  const text = limited.text;
  const missingSections = REPORT_HEADINGS.filter(heading => !findHeading(text, heading));
  const minLength = options.minLength || 240;
  return {
    valid: !limited.truncated && text.trim().length >= minLength && missingSections.length === 0,
    text,
    truncated: limited.truncated,
    missingSections,
    tooShort: text.trim().length < minLength,
    complete: missingSections.length === 0
  };
}

function isVisionUnsupportedError(error) {
  const status = Number(error && (error.status || error.statusCode || error.httpStatus));
  if ([401, 403, 408, 409, 429].includes(status) || status >= 500) return false;
  const code = String(error && error.code || '').toLowerCase();
  const message = String(error && (error.message || error.error || error.body) || '').toLowerCase();
  const explicitCode = /(?:vision|multimodal|image)[_-]?(?:unsupported|not[_-]?supported|unavailable)/i.test(code);
  const explicitMessage = [
    /(?:vision|multimodal|image[_ -]?url|image input|image content).{0,50}(?:does not support|not supported|unsupported|not available|unavailable)/i,
    /(?:does not support|not supported|unsupported|not available|unavailable).{0,50}(?:vision|multimodal|image[_ -]?url|image input|image content)/i
  ].some(pattern => pattern.test(message));
  const protocolMessage = [
    /(?:unsupported|not allowed|unknown|unrecognized).{0,80}(?:image[_ -]?url|image input|image content|multimodal)/i,
    /invalid.{0,80}(?:content\s*(?:type|part)|message\s+format|input\s+type|multimodal)/i,
    /(?:content\s*(?:type|part)|message\s+format|input\s+type).{0,80}(?:image[_ -]?url|image input|image content|multimodal)/i
  ].some(pattern => pattern.test(message));
  if (!explicitCode && !explicitMessage && !protocolMessage) return false;
  if (/authentication|unauthori[sz]ed|forbidden|timeout|timed out|network|econn|fetch failed|rate limit/i.test(message)) return false;
  return true;
}

function shouldFallbackToText(error) {
  return isVisionUnsupportedError(error);
}

function createRequestState(requestId = '') {
  return Object.freeze({ requestId: String(requestId), cancelled: false });
}

function isLateResponse({ requestId, activeRequestId, cancelled = false } = {}) {
  return Boolean(cancelled) || String(requestId || '') !== String(activeRequestId || '');
}

function shouldAcceptResponse(state = {}) {
  return !isLateResponse(state);
}

function getProtocolLimits() {
  return Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    maxImageBytes: MAX_IMAGE_BYTES,
    maxSourceSnippets: MAX_SOURCE_SNIPPETS,
    maxSourceBytes: MAX_SOURCE_BYTES,
    maxReportChars: DEFAULT_MAX_TEXT,
    maxIncidentChars: DEFAULT_MAX_INCIDENT
  });
}

module.exports = {
  SCHEMA_VERSION,
  REPORT_HEADINGS,
  MAX_IMAGE_BYTES,
  buildSystemPrompt,
  buildReportInstruction,
  buildIncidentMessages,
  normalizeIncident,
  sanitizeValue,
  redactText,
  truncateText,
  isControlledImageUrl,
  validateReportText,
  isVisionUnsupportedError,
  shouldFallbackToText,
  createRequestState,
  isLateResponse,
  shouldAcceptResponse,
  getProtocolLimits
};
