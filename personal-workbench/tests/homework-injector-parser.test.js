const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  runInject,
  splitQuestions,
  validateQuestionSet,
  parseDirect,
  parseScoreMap,
  applyScore,
  resolveScorePolicy,
  assignScoreItemNames,
  classifyQuestionType,
  splitRichQuestions,
  mergeQuestionsFromParsed
} = require('../integrations/homework-injector/core');
const {
  htmlToNumberedText,
  scanQuestionMarkers,
  assignOcrImageRefs,
  ensurePdfRuntime,
  parseFile
} = require('../integrations/homework-injector/lib/fileParser');
const { htmlToRichBlocks, renderRichBlocks } = require('../integrations/homework-injector/lib/docxAssets');

function createMinimalPdf(text) {
  const escaped = String(text).replace(/([\\()])/g, '\\$1');
  const stream = `BT /F1 18 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'ascii'));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(output, 'ascii');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(output, 'ascii');
}

const mixedPaper = [
  '1\\. 说明正弦稳态电路的相量表示。',
  '2\\. 求电路的等效阻抗。',
  '3．判断下列说法是否正确。',
  '4．如图所示，求支路电流。',
  '5\\.（本题4分）求节点电压。',
  '6\\.（本题10分）写出完整计算过程。',
  '第7题（本题10分）分析电路的频率响应。',
  '第8题（本题5分）求输出电压。',
  '第9题：（本题8分）判断网络性质。',
  '第10题：（本题8分）计算有功功率。',
  '第11题：（本题8分）说明实验结论。'
].join('\n');

test('PDF 解析会主动补齐 Node Canvas 运行时并提取文本', async () => {
  const names = ['DOMMatrix', 'ImageData', 'Path2D'];
  const descriptors = Object.fromEntries(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  names.forEach(name => { delete globalThis[name]; });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-injector-pdf-'));
  const file = path.join(root, 'sample.pdf');
  fs.writeFileSync(file, createMinimalPdf('PDF parser test'));
  try {
    ensurePdfRuntime();
    names.forEach(name => assert.equal(typeof globalThis[name], 'function'));
    const parsed = await parseFile(file);
    assert.equal(parsed.ext, '.pdf');
    assert.match(parsed.text, /PDF parser test/);
  } finally {
    names.forEach((name) => {
      if (descriptors[name]) Object.defineProperty(globalThis, name, descriptors[name]);
      else delete globalThis[name];
    });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('题号混排时统一扫描，不会因正则格式选择而漏掉前半部分', () => {
  const questions = splitQuestions(mixedPaper);
  assert.deepEqual(questions.map(q => q.no), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
  assert.deepEqual(questions.map(q => q.sourceMark), [null, null, null, null, 4, 10, 10, 5, 8, 8, 8]);
  assert.deepEqual(validateQuestionSet(mixedPaper, questions), {
    ok: true,
    markerCount: 11,
    sourceNos: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'],
    parsedNos: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'],
    missing: [],
    extra: [],
    gaps: []
  });
});

test('章节题号和带空格的第 N-M 题格式也能规范化', () => {
  const questions = splitQuestions('第 2-1 题（6分）第一小题。\n第2-2题（4分）第二小题。');
  assert.deepEqual(questions.map(q => q.no), ['2-1', '2-2']);
  assert.deepEqual(questions.map(q => q.sourceMark), [6, 4]);
});

test('OCR 章节题号归一化并过滤公式中的伪题号', () => {
  const ocrText = [
    '10 · 4 求电四极子场强。',
    '16-2 = 1.8 × 10^4 N/C',
    '10巧 求带电直线场强。',
    '10 · 6 求细棒电场。',
    '2-7 = 7.29',
    '10 · 20 求细线电势能。',
    '10 · 21 求电四极子电势。',
    '10 · 22 求圆环电势。'
  ].join('\n');
  const questions = splitQuestions(ocrText);
  assert.deepEqual(questions.map(q => q.no), ['10-4', '10-5', '10-6', '10-20', '10-21', '10-22']);
  const integrity = validateQuestionSet(ocrText, questions);
  assert.equal(integrity.ok, true);
  assert.deepEqual(integrity.missing, []);
  assert.deepEqual(integrity.extra, []);
});

test('OCR 题号后接单位字母或公式等号时不会误切，图注题号可补回', () => {
  const ocrText = [
    '10-3 在直角三角形中求场强。',
    'q = 1.8 × 10-9c，继续计算。',
    '10-4 求电四极子场强。',
    '两平行无限大带电平面，如题10一9图所示，求三个区域的场强。',
    '10-10 圆洞轴线上场强。',
    '10-11 匀强带电圆弧场强。',
    '10-19 计算三点电势。',
    '10-9',
    '= 90 V',
    '10-20 计算电势能。'
  ].join('\n');
  const questions = splitQuestions(ocrText);
  assert.deepEqual(questions.map(q => q.no), ['10-3', '10-4', '10-9', '10-10', '10-11', '10-19', '10-20']);
  assert.match(questions.find(q => q.no === '10-9').text, /两平行/);
  assert.match(questions.find(q => q.no === '10-9').text, /三个区域/);
});

test('OCR 图片片段按题号归属，所有资产均可追溯', () => {
  const assets = [{ id: 'asset-1' }, { id: 'asset-2' }, { id: 'asset-3' }];
  const refs = assignOcrImageRefs([
    { kind: 'image', imageIndex: 1, text: '\n1-1 题干\n' },
    { kind: 'image', imageIndex: 2, text: '\n解：\n' },
    { kind: 'text', text: '\n1-2 下一题\n' },
    { kind: 'image', imageIndex: 3, text: '\n答案图片\n' }
  ], assets);
  assert.deepEqual(refs, {
    '1-1': ['asset-1', 'asset-2'],
    '1-2': ['asset-3']
  });
});

test('中文序号会转换为可用于评分项的数字题号', () => {
  assert.deepEqual(splitQuestions('十一、（3分）第十一题内容。\n十二、（4分）第十二题内容。').map(q => q.no), ['11', '12']);
});

test('源文档整题分值优先，答案小问分值不会覆盖题头分值', () => {
  const questions = splitQuestions('第1题（本题12分）求解。\n参考答案：\n（2分）列出方程；（10分）计算结果。');
  assert.equal(questions[0].sourceMark, 12);
  assert.equal(splitQuestions('第2题\n8分 计算节点电压。')[0].sourceMark, 8);
  assert.equal(splitQuestions('第3题\n参考答案：2分列式，8分计算。')[0].sourceMark, null);
  const items = parseDirect('第1题（本题12分）求解。\n参考答案：\n（2分）列出方程；（10分）计算结果。', 'paper', 10);
  assert.equal(items[0].scoreItemFullMark, 12);
  assert.equal(resolveScorePolicy({}), 'source');
  assert.equal(resolveScorePolicy({ totalScore: 100 }), 'total');
  assert.equal(resolveScorePolicy({ score: 6 }), 'manual');
});

test('分值表和模型输出的题号格式会规范到同一题号', () => {
  const map = parseScoreMap('第 7 题：10, 8．：5, 第2-1题：6');
  assert.deepEqual(map, { '7': 10, '8': 5, '2-1': 6 });
  assert.equal(applyScore('第7题', map, 1), 10);
  assert.equal(applyScore('8．', map, 1), 5);
  assert.equal(applyScore('第2-1题', { '2-1': 6 }, 1), 6);
});

test('纯文本提示保留图片标记，且图片不会吞掉相邻题干', () => {
  const text = htmlToNumberedText('<p>1. 如图求电流</p><img alt="电路图" src="x"><p>2. 求电压</p>');
  assert.match(text, /\[文档图片：电路图\]/);
  assert.deepEqual(scanQuestionMarkers(text).map(m => m.no), ['1', '2']);
});

test('富文本题干保留图片节点与前后顺序，渲染后使用平台 HTTPS 地址', () => {
  const blocks = htmlToRichBlocks('<p>1. 如图求电流</p><p>A．<img data-docx-asset="img-a" src="docx-image://img-a" /> B．<img data-docx-asset="img-b" src="docx-image://img-b" /></p><p>2. 求电压</p>');
  const rich = splitRichQuestions(blocks);
  assert.deepEqual(rich.map(q => q.no), ['1', '2']);
  assert.deepEqual(rich[0].imageRefs, ['img-a', 'img-b']);
  const html = renderRichBlocks(rich[0].richBlocks, {
    'img-a': { ossUrl: 'https://cdn.example/img-a.png', widthPx: 20, heightPx: 10 },
    'img-b': { ossUrl: 'https://cdn.example/img-b.png', widthPx: 30, heightPx: 15 }
  });
  assert.equal((html.match(/<img\b/g) || []).length, 2);
  assert.ok(html.indexOf('img-a.png') < html.indexOf('img-b.png'));
  assert.doesNotMatch(html, /docx-image:\/\//);
});

test('评分项名称支持第N题与按题型两种展示策略，源题号仍可追溯', () => {
  const questions = [
    { no: '1', text: 'A．选项一 B．选项二' },
    { no: '2', text: '简述基尔霍夫定律。' },
    { no: '3', text: '计算节点电压，求 U。' },
    { no: '4', text: '求电流 I。' }
  ];
  const ordinal = questions.map(q => ({ scoreItemName: q.no }));
  assignScoreItemNames(ordinal, questions, 'ordinal');
  assert.deepEqual(ordinal.map(it => it.scoreItemName), ['第1题', '第2题', '第3题', '第4题']);
  const typed = questions.map(q => ({ scoreItemName: q.no }));
  assignScoreItemNames(typed, questions, 'type');
  assert.deepEqual(typed.map(it => it.scoreItemName), ['选择题1', '简答题1', '计算题1', '计算题2']);
  assert.deepEqual(typed.map(it => it.sourceNo), ['1', '2', '3', '4']);
  assert.equal(classifyQuestionType(questions[0].text).label, '选择题');
});

test('样例 DOCX 的 16 张图片全部映射到 11 道题（本机有样例时执行）', async (t) => {
  const sample = 'C:/Users/24391/Desktop/任务/淮南师范学院/电路分析/作业批阅/任务文档/【阶梯1】作业批阅/第一章.docx';
  if (!fs.existsSync(sample)) return t.skip('本机未提供用户样例 DOCX');
  const { parseFile } = require('../integrations/homework-injector/lib/fileParser');
  const parsed = await parseFile(sample);
  const merged = mergeQuestionsFromParsed([parsed]);
  assert.equal(parsed.assets.length, 16);
  assert.equal(merged.questions.length, 11);
  assert.equal(merged.questions.find(q => q.no === '1').imageRefs.length, 2);
  assert.equal(merged.questions.find(q => q.no === '4').imageRefs.length, 10);
  assert.equal(merged.questions.find(q => q.no === '8').imageRefs.length, 1);
  assert.equal(merged.questions.find(q => q.no === '11').imageRefs.length, 1);
});

test('样例 DOCX 回写平台时使用真实图片 URL，评分项按题型命名（本机有样例时执行）', async (t) => {
  const sample = 'C:/Users/24391/Desktop/任务/淮南师范学院/电路分析/作业批阅/任务文档/【阶梯1】作业批阅/第一章.docx';
  if (!fs.existsSync(sample)) return t.skip('本机未提供用户样例 DOCX');
  let captured = null;
  const result = await runInject({
    filePath: sample,
    url: 'https://hike-teaching-center.polymas.com/agent-course-full/course/resource/paper/create?agentId=a&libraryId=library-1&businessId=course&agentCode=exam_paper',
    type: 'paper',
    mode: 'api',
    direct: true,
    scorePolicy: 'source',
    namePolicy: 'type',
    aiDesc: false,
    uploadImageAssets: async (assets) => ({
      map: Object.fromEntries(assets.map((asset, index) => [asset.id, {
        ossUrl: `https://cdn.example/homework-${index + 1}.png`,
        widthPx: asset.widthPx,
        heightPx: asset.heightPx
      }])),
      uploaded: assets.length,
      total: assets.length,
      bytes: assets.reduce((sum, asset) => sum + asset.bytes.length, 0)
    }),
    createAgent: async (options) => {
      captured = options;
      return { instanceNid: 'fake-instance', desc: '' };
    }
  });
  assert.equal(result.parseSummary.imageUpload.total, 16);
  assert.equal(result.parseSummary.imageUpload.uploaded, 16);
  assert.deepEqual(result.scoreItems.map(item => item.scoreItemName), [
    '选择题1', '选择题2', '选择题3', '选择题4', '简答题1', '简答题2',
    '计算题1', '计算题2', '计算题3', '计算题4', '计算题5'
  ]);
  const platformItems = captured.businessConfig.compositionGradingConfig.scoreItem.scoreItems;
  assert.equal(platformItems.length, 11);
  assert.equal((platformItems[0].questionStem.match(/<img\b/g) || []).length, 2);
  assert.equal((platformItems[3].questionStem.match(/<img\b/g) || []).length, 10);
  assert.equal((platformItems[7].questionStem.match(/<img\b/g) || []).length, 1);
  platformItems.forEach(item => {
    assert.doesNotMatch(item.questionStem, /docx-image:\/\//);
    assert.doesNotMatch(item.questionStem, /\[文档图片/);
    const urls = [...item.questionStem.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]);
    urls.forEach(url => assert.match(url, /^https:\/\//));
    assert.doesNotMatch(item.questionStem, /C:\\Users\\/i);
  });
});

test('图片型章节 DOCX OCR 题号完整且图片资产不丢失（本机有样例时执行）', async (t) => {
  const sample = 'C:/Users/24391/Desktop/任务/太原理工大学/大学物理/作业批阅/任务文档/大学物理上课后习题/习题解答/第七版第10章课本习题解答.docx';
  if (!fs.existsSync(sample)) return t.skip('本机未提供用户样例 DOCX');
  const { parseFile } = require('../integrations/homework-injector/lib/fileParser');
  const parsed = await parseFile(sample);
  const merged = mergeQuestionsFromParsed([parsed]);
  assert.equal(parsed.extractor, 'ocr');
  assert.equal(merged.questions.length, 31);
  assert.deepEqual(merged.questions.map(q => q.no), Array.from({ length: 31 }, (_, i) => `10-${i + 1}`));
  assert.match(merged.questions.find(q => q.no === '10-9').text, /两平行/);
  assert.match(merged.questions.find(q => q.no === '10-9').text, /三个区域/);
  const imageRefs = new Set(merged.questions.flatMap(q => q.imageRefs || []));
  assert.equal(imageRefs.size, parsed.assets.length);
});

test('直接注入默认保留源文档分值，并返回题号审计摘要', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-injector-parser-'));
  const file = path.join(root, '第一章.txt');
  fs.writeFileSync(file, mixedPaper, 'utf8');
  try {
    const result = await runInject({
      filePath: file,
      url: 'https://hike-teaching-center.polymas.com/agent-course-full/course/resource/paper/create?agentId=a&libraryId=l&businessId=b&agentCode=exam_paper',
      type: 'paper',
      mode: 'llm-only',
      direct: true,
      scorePolicy: 'source',
      score: 10
    });
    assert.deepEqual(result.scoreItems.map(item => item.scoreItemName), ['第1题', '第2题', '第3题', '第4题', '第5题', '第6题', '第7题', '第8题', '第9题', '第10题', '第11题']);
    assert.deepEqual(result.scoreItems.map(item => item.scoreItemFullMark), [10, 10, 10, 10, 4, 10, 10, 5, 8, 8, 8]);
    assert.equal(result.totalScore, 93);
    assert.equal(result.scorePolicy, 'source');
    assert.equal(result.parseSummary.questionCount, 11);
    assert.deepEqual(result.parseSummary.questionNumbers, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
