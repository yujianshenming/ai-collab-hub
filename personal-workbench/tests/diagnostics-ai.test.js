'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const diagnostics = require('../diagnostics-ai');

const validImage = `data:image/png;base64,${Buffer.from('png-fixture').toString('base64')}`;

function completeReport() {
  return diagnostics.REPORT_HEADINGS.map(heading => `## ${heading}\n证据、分析和建议。`).join('\n\n') + '\n';
}

test('system prompt enforces read-only analysis without executable capabilities', () => {
  const prompt = diagnostics.buildSystemPrompt();
  assert.match(prompt, /read-only/i);
  assert.match(prompt, /MUST NOT MODIFY|MUST NOT.*modify/i);
  assert.match(prompt, /execute commands/i);
  assert.match(prompt, /call tools/i);
  assert.doesNotMatch(prompt, /api[_-]?key\s*[:=]\s*[^\s]+/i);
  assert.doesNotMatch(prompt, /writeFile|unlink|child_process|function_call|tool_choice/i);
});

test('incident messages redact secrets and do not expose write or tool definitions', () => {
  const messages = diagnostics.buildIncidentMessages({
    title: '按钮显示异常',
    description: 'Authorization: Bearer super-secret-token',
    apiKey: 'sk-live-secret-value',
    headers: { Cookie: 'session=private' },
    sourceSnippets: [{ file: 'renderer.js', code: 'const x = 1;' }]
  });
  const serialized = JSON.stringify(messages);
  assert.doesNotMatch(serialized, /super-secret-token|sk-live-secret-value|session=private/);
  assert.doesNotMatch(serialized, /writeFile|unlink|child_process|function_call|tool_choice/);
  assert.equal(Object.prototype.hasOwnProperty.call(messages[0], 'tools'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(messages[1], 'tools'), false);
  assert.match(serialized, /AI 未查看截图/);
});

test('only controlled data image URLs are accepted', () => {
  assert.equal(diagnostics.isControlledImageUrl(validImage), true);
  assert.equal(diagnostics.isControlledImageUrl('https://example.com/problem.png'), false);
  assert.equal(diagnostics.isControlledImageUrl('file:///tmp/problem.png'), false);
  assert.throws(
    () => diagnostics.buildIncidentMessages({ imageUrl: 'https://example.com/problem.png' }, { vision: true }),
    /拒绝外部图片 URL/
  );
});

test('vision messages include only the approved image block', () => {
  const messages = diagnostics.buildIncidentMessages({
    description: '布局错位',
    imageUrl: validImage
  }, { vision: true });
  assert.equal(Array.isArray(messages[1].content), true);
  assert.deepEqual(messages[1].content[1], {
    type: 'image_url',
    image_url: { url: validImage }
  });
  assert.doesNotMatch(messages[1].content[0].text, /AI 未查看截图/);
});

test('vision=false and fallback explicitly tell the model that the screenshot was not viewed', () => {
  const textOnly = diagnostics.buildIncidentMessages({ description: '纯文本问题' }, { vision: false });
  const fallback = diagnostics.buildIncidentMessages({ description: '视觉协议失败', imageUrl: validImage }, {
    vision: true,
    visionFallback: true
  });
  assert.match(String(textOnly[1].content), /AI 未查看截图/);
  assert.match(String(fallback[1].content), /AI 未查看截图/);
  assert.equal(Array.isArray(fallback[1].content), false);
});

test('report validation enforces all required sections and bounded output', () => {
  const valid = diagnostics.validateReportText(completeReport());
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.missingSections, []);

  const incomplete = diagnostics.validateReportText('## 问题摘要与影响范围\n内容');
  assert.equal(incomplete.valid, false);
  assert.ok(incomplete.missingSections.length > 0);

  const tooLong = diagnostics.validateReportText(completeReport() + 'x'.repeat(1000), { maxLength: 300 });
  assert.equal(tooLong.truncated, true);
  assert.equal(tooLong.valid, false);
  assert.ok(tooLong.text.length <= 300);
});

test('only explicit visual capability errors are degradable', () => {
  assert.equal(diagnostics.isVisionUnsupportedError(new Error('model does not support image input')), true);
  assert.equal(diagnostics.isVisionUnsupportedError({ code: 'multimodal_not_supported', status: 400 }), true);
  assert.equal(diagnostics.isVisionUnsupportedError({ message: 'invalid content type: image_url', status: 400 }), true);
  assert.equal(diagnostics.isVisionUnsupportedError({ message: 'invalid image_url', status: 400 }), false);
  assert.equal(diagnostics.isVisionUnsupportedError({ message: 'vision unsupported', status: 401 }), false);
  assert.equal(diagnostics.isVisionUnsupportedError({ message: 'vision unavailable: network timeout' }), false);
  assert.equal(diagnostics.shouldFallbackToText({ message: 'text-only model: vision not supported' }), true);
});

test('cancellation and late responses are decided by pure request state', () => {
  const state = diagnostics.createRequestState('request-1');
  assert.deepEqual(state, { requestId: 'request-1', cancelled: false });
  assert.equal(diagnostics.shouldAcceptResponse({ requestId: 'request-1', activeRequestId: 'request-1' }), true);
  assert.equal(diagnostics.isLateResponse({ requestId: 'request-1', activeRequestId: 'request-2' }), true);
  assert.equal(diagnostics.isLateResponse({ requestId: 'request-1', activeRequestId: 'request-1', cancelled: true }), true);
  assert.equal(diagnostics.shouldAcceptResponse({ requestId: 'request-1', activeRequestId: 'request-2' }), false);
});

test('incident normalization bounds source snippets and incident text', () => {
  const incident = {
    sourceSnippets: Array.from({ length: 10 }, (_, index) => ({ file: `file-${index}.js`, code: 'x'.repeat(20) })),
    detail: 'y'.repeat(1000)
  };
  const bounded = diagnostics.normalizeIncident(incident);
  assert.ok(bounded.incident.sourceSnippets.length <= diagnostics.getProtocolLimits().maxSourceSnippets);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded.incident.sourceSnippets), 'utf8') <= diagnostics.getProtocolLimits().maxSourceBytes);
  const result = diagnostics.normalizeIncident(incident, { maxIncident: 500 });
  assert.equal(result.incidentTruncated, true);
});
