const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseRubricDocument,
  formatRubricDescription
} = require('../integrations/homework-injector/lib/rubricDocumentParser');
const {
  runInject,
  normalizeInjectionContentMode,
  mergeRubricDocuments,
  buildDefaultReviewDescription
} = require('../integrations/homework-injector/core');

const paperUrl = 'https://hike-teaching-center.polymas.com/agent-course-full/course/resource/paper/create?agentId=a&libraryId=l&businessId=b&agentCode=exam_paper';

const DOCUMENT = `# 测试评分细则

习题 1-2 每题 5 分，全卷 10 分

格式说明：过程正确但结果笔误，保留过程分；等价方法同样给分。

---

### 第1题（5分）

**题目**：求电阻两端电压。

**参考答案**：
\`U=IR\`，代入得 \`U=2V\`。

**得分点**：
- 写出欧姆定律（2分）
- 计算并写出单位（3分）

**扣分点**：
- 单位错误扣1分。

**批阅说明**：允许使用等价符号表达。

---

### 第2题（5分）

**题干**：说明基尔霍夫电流定律。

**标准答案**：任一节点流入电流代数和等于流出电流代数和。

**评分点**：
- 写出节点电流守恒（3分）
- 说明代数和含义（2分）

**扣分标准**：
- 只写“电流相等”但未说明代数和，扣1分。

**评阅说明**：同义表述可得分。

## 三、本章分值汇总
| 题号 | 分值 |
|---|---|
| 合计 | 10 |
`;

test('文档评分细则解析能拆分题目与四段评分字段，并保留通用规则', () => {
  const parsed = parseRubricDocument(DOCUMENT);
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.calculatedTotal, 10);
  assert.equal(parsed.declaredTotal, 10);
  assert.equal(parsed.questions[0].stem, '求电阻两端电压。');
  assert.doesNotMatch(parsed.questions[0].stem, /参考答案|得分点/);
  assert.deepEqual(parsed.questions[0].scoringPointScores, [2, 3]);
  assert.equal(parsed.questions[1].answer, '任一节点流入电流代数和等于流出电流代数和。');
  assert.match(parsed.globalRules, /等价方法/);
  const description = formatRubricDescription(parsed.questions[0], { globalRules: parsed.globalRules });
  assert.match(description, /【通用评分规则】/);
  assert.match(description, /【参考答案】/);
  assert.match(description, /【得分点】/);
  assert.match(description, /【扣分点】/);
  assert.match(description, /【批阅说明】/);
  assert.doesNotMatch(description, /本章分值汇总/);
});

test('文档评分细则解析兼容纯文本题头、字段别名和大题标题', () => {
  const text = `第一大题：选择题（4分）
题目：1. 甲是（ ）\nA. 对；B. 错
答案：A
给分点：
- 选择正确答案（4分）
`;
  const parsed = parseRubricDocument(text);
  assert.equal(parsed.questions[0].no, '1');
  assert.equal(parsed.questions[0].name, '第一大题：选择题');
  assert.equal(parsed.questions[0].score, 4);
  assert.match(parsed.questions[0].stem, /甲是/);
});

test('文档评分细则题头兼容 OCR 章节连接符', () => {
  const text = `第10一1题（2分）
题目：求电场。
答案：E。
得分点：
- 写出场强方向（2分）`;
  const parsed = parseRubricDocument(text);
  assert.equal(parsed.questions[0].no, '10-1');
});

test('文档评分细则在得分点缺失或合计不一致时拒绝写入', () => {
  const missing = DOCUMENT.replace('- 写出欧姆定律（2分）', '- 写出欧姆定律');
  assert.throws(() => parseRubricDocument(missing), /缺少有效分值/);
  const mismatch = DOCUMENT.replace('- 计算并写出单位（3分）', '- 计算并写出单位（2分）');
  assert.throws(() => parseRubricDocument(mismatch), /得分点合计.*不一致/);
});

test('文档直注模式保留 OCR 按题号归属的图片资产', () => {
  const merged = mergeRubricDocuments([{
    name: 'rubric.md',
    text: DOCUMENT,
    richBlocks: [],
    ocrImageRefsByQuestion: { '1': ['asset-1', 'asset-2'] }
  }]);
  assert.deepEqual(merged.questions[0].imageRefs, ['asset-1', 'asset-2']);
  assert.deepEqual(merged.questions[1].imageRefs, []);
});

test('document-rubric 模式不调用模型，直接生成完整评分项', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-document-rubric-'));
  const file = path.join(root, 'rubric.md');
  fs.writeFileSync(file, DOCUMENT, 'utf8');
  let calls = 0;
  try {
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      contentMode: 'document-rubric',
      chatJson: async () => {
        calls += 1;
        throw new Error('document-rubric 不应调用模型');
      }
    });
    assert.equal(calls, 0);
    assert.equal(result.contentMode, 'document-rubric');
    assert.equal(result.scoreItems.length, 2);
    assert.deepEqual(result.scoreItems.map(item => item.scoreItemFullMark), [5, 5]);
    assert.equal(result.totalScore, 10);
    assert.equal(result.parseSummary.rubricSource, 'document');
    assert.equal(result.parseSummary.rubricQuality.source, 'document');
    assert.match(result.scoreItems[0].evaluationDescription, /【参考答案】/);
    assert.match(result.scoreItems[0].evaluationDescription, /【得分点】/);
    assert.doesNotMatch(result.scoreItems[0].questionStem, /参考答案|得分点/);
    assert.match(result.log.join('\n'), /跳过本地大模型和平台 AI 描述生成/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('默认批阅名称使用原始文件名，并生成非空批阅描述', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-document-meta-'));
  const physicalName = '1788510511348_0_第17章课后习题评分细则.md';
  const originalName = '第17章课后习题评分细则.md';
  const file = path.join(root, physicalName);
  fs.writeFileSync(file, DOCUMENT, 'utf8');
  try {
    const result = await runInject({
      filePath: file,
      filePaths: [file],
      sourceNames: [originalName],
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      contentMode: 'document-rubric'
    });
    assert.equal(result.name, '第17章课后习题评分细则');
    assert.equal(result.sourceFile, originalName);
    assert.match(result.description, /测试评分细则/);
    assert.match(result.description, /共2题，总分10分/);
    assert.doesNotMatch(result.name, /1788510511348|_0_/);
    assert.match(result.log.join('\n'), /解析源文件: 第17章课后习题评分细则\.md/);

    const physicalFallback = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      contentMode: 'document-rubric'
    });
    assert.equal(physicalFallback.name, '第17章课后习题评分细则');
    assert.doesNotMatch(physicalFallback.name, /1788510511348|_0_/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('默认描述生成器按模式给出可执行说明', () => {
  assert.match(buildDefaultReviewDescription({
    sourceName: '第17章课后习题评分细则.md',
    documentTitle: '大学物理第17章课后习题',
    questionCount: 31,
    totalScore: 310,
    contentMode: 'document-rubric'
  }), /共31题，总分310分/);
  assert.match(buildDefaultReviewDescription({
    sourceName: '题目.docx',
    questionCount: 2,
    totalScore: 10,
    contentMode: 'questions-only'
  }), /仅注入题目/);
});

test('document-rubric API 写入关闭平台 AI 描述，并兼容旧 direct 参数', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-document-rubric-api-'));
  const file = path.join(root, 'rubric.md');
  fs.writeFileSync(file, DOCUMENT, 'utf8');
  let createOptions = null;
  try {
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'api',
      direct: true,
      createAgent: async options => {
        createOptions = options;
        return { instanceNid: 'instance-test', desc: '' };
      }
    });
    assert.equal(result.contentMode, 'document-rubric');
    assert.equal(result.scoreItems.length, 2);
    assert.equal(createOptions.aiDesc, false);
    assert.ok(createOptions.desc);
    assert.match(createOptions.desc, /共2题，总分10分/);
    const platformItems = createOptions.businessConfig.compositionGradingConfig.scoreItem.scoreItems;
    assert.deepEqual(platformItems.map(item => item.scoreItemFullMark), [5, 5]);
    assert.match(platformItems[0].evaluationDescription, /【得分点】/);
    assert.equal(Object.hasOwn(platformItems[0], 'rubricQuality'), false);
    assert.equal(result.instanceNid, 'instance-test');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('文档评分细则模式固定使用源文档分值', async () => {
  assert.equal(normalizeInjectionContentMode('按文档'), 'document-rubric');
  await assert.rejects(
    runInject({
      filePath: 'missing.md',
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      contentMode: 'document-rubric',
      scorePolicy: 'total',
      totalScore: 100
    }),
    /必须使用“源文档分值”/
  );
});
