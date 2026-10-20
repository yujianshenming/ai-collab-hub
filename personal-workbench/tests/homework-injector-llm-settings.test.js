const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_ENDPOINT,
  SETTINGS_FILE,
  validateEndpoint,
  loadLlmSettings,
  getLlmSettingsStatus,
  saveLlmSettings
} = require('../integrations/homework-injector/lib/llmSettings');
const { testConnection, explainLlmError } = require('../integrations/homework-injector/lib/llm');
const { renderRubricMarkdown } = require('../integrations/homework-injector/lib/rubricMarkdown');
const { parseRubricDocument } = require('../integrations/homework-injector/lib/rubricDocumentParser');

test('大模型连接设置默认使用公司端点，拒绝带凭证/非安全 URL', () => {
  assert.equal(validateEndpoint(''), DEFAULT_ENDPOINT);
  assert.equal(validateEndpoint(DEFAULT_ENDPOINT), DEFAULT_ENDPOINT);
  assert.throws(() => validateEndpoint('http://example.com/v1/chat/completions'), /HTTPS/);
  assert.throws(() => validateEndpoint('https://user:pass@example.com/v1'), /账号或密码/);
  assert.throws(() => validateEndpoint('https://example.com/v1#secret'), /fragment/);
  assert.throws(() => validateEndpoint('https://example.com/v1?api_key=unit-test-secret'), /query.*凭证/);
  assert.equal(validateEndpoint('http://127.0.0.1:7789/v1/chat/completions'), 'http://127.0.0.1:7789/v1/chat/completions');
});

test('API Key 落盘为当前用户加密值，读取状态不返回密钥，支持显式清除', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-llm-settings-'));
  try {
    const saved = saveLlmSettings(root, { endpoint: DEFAULT_ENDPOINT, apiKey: 'unit-test-secret-value' });
    assert.equal(saved.configured, true);
    const raw = fs.readFileSync(path.join(root, SETTINGS_FILE), 'utf8');
    assert.doesNotMatch(raw, /unit-test-secret-value/);
    assert.match(raw, /apiKeyProtected/);
    assert.equal(loadLlmSettings(root).apiKey, 'unit-test-secret-value');
    const status = getLlmSettingsStatus(root);
    assert.deepEqual(status, { endpoint: DEFAULT_ENDPOINT, configured: true });
    saveLlmSettings(root, { endpoint: DEFAULT_ENDPOINT, clearApiKey: true });
    assert.equal(loadLlmSettings(root).configured, false);
    assert.equal(getLlmSettingsStatus(root).configured, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('清除密钥可以修复损坏或无法解密的旧设置', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-llm-settings-repair-'));
  const file = path.join(root, SETTINGS_FILE);
  try {
    fs.writeFileSync(file, '{not-json', 'utf8');
    assert.doesNotThrow(() => saveLlmSettings(root, { clearApiKey: true }));
    assert.equal(loadLlmSettings(root).configured, false);
    fs.writeFileSync(file, JSON.stringify({ endpoint: DEFAULT_ENDPOINT, apiKeyProtected: { algorithm: 'unknown', value: 'bad' } }), 'utf8');
    assert.doesNotThrow(() => saveLlmSettings(root, { clearApiKey: true }));
    assert.equal(loadLlmSettings(root).configured, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('连通性测试使用传入端点/密钥和极小请求，不返回模型内容', async () => {
  const originalFetch = global.fetch;
  let request;
  global.fetch = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'OK' } }] })
    };
  };
  try {
    const result = await testConnection({
      endpoint: 'https://gateway.example/v1/chat/completions',
      apiKey: 'unit-test-secret-value',
      model: 'gpt-5.6-sol'
    });
    assert.equal(result.ok, true);
    assert.equal(result.model, 'gpt-5.6-sol');
    assert.equal(request.url, 'https://gateway.example/v1/chat/completions');
    assert.equal(request.options.headers.Authorization, 'Bearer unit-test-secret-value');
    assert.equal(request.body.max_tokens, 8);
    assert.equal(request.body.temperature, 0);
    assert.equal(request.body.stream, false);
    assert.equal(Object.hasOwn(result, 'content'), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('模型错误摘要不会把 Bearer/API Key 带入日志', () => {
  const message = explainLlmError(new Error('LLM API 错误 401: Bearer super-secret-token api_key=another-secret'));
  assert.doesNotMatch(message, /super-secret-token|another-secret/);
  assert.match(message, /已隐藏/);
});

test('完整评分项可渲染并重新被文档解析器识别为样例四段结构', () => {
  const markdown = renderRubricMarkdown([
    {
      sourceNo: '1-1',
      scoreItemName: '第1-1题',
      scoreItemFullMark: 10,
      rubricData: {
        answer: 'U=IR，代入得 U=2V。',
        steps: [
          { label: '写出公式', points: 4, criterion: '写出欧姆定律。' },
          { label: '计算结果', points: 6, criterion: '代入数值并写出单位。' }
        ],
        deductionPoints: ['单位缺失扣1分。'],
        reviewNotes: '等价符号表达可得分。'
      }
    }
  ], [{ no: '1-1', text: '求电压 U。', richStemText: '求电压 U。' }], { title: '第1章课后习题评分细则' });
  assert.match(markdown, /^# 第1章课后习题评分细则/m);
  assert.match(markdown, /\*\*参考答案\*\*/);
  assert.match(markdown, /\*\*得分点\*\*/);
  assert.match(markdown, /\*\*扣分点\*\*/);
  assert.match(markdown, /\*\*批阅说明\*\*/);
  const parsed = parseRubricDocument(markdown);
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].score, 10);
  assert.deepEqual(parsed.questions[0].scoringPointScores, [4, 6]);
  assert.match(parsed.questions[0].deductionPoints.join('\n'), /单位缺失/);
});

// 侧车 HTTP 层已退役；设置接口的行为由 tests/homework-injector-service.test.js 覆盖。
