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
  buildDefaultReviewDescription,
  normalizeQuestionNamePolicy,
  assignScoreItemNames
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

test('文档评分细则接受任意文字的 Markdown 题目标题，按出现顺序补题号', () => {
  const text = `# 《电路原理》A卷 · 评分细则

### 单选题（20分）

**题目**：选出正确项。

**参考答案**：A。

**得分点**：
- 逐小题计分（20分）

### 计算题第1题（10分）

**题目**：求等效电阻。

**参考答案**：\`R=2Ω\`。

**得分点**：
- 写出串并联关系（4分）
- 算出结果并带单位（6分）
`;
  const parsed = parseRubricDocument(text);
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.questions[0].no, '1');
  assert.equal(parsed.questions[0].name, '单选题');
  assert.equal(parsed.questions[0].score, 20);
  assert.equal(parsed.questions[1].no, '2');
  assert.equal(parsed.questions[1].name, '计算题第1题');
  assert.equal(parsed.questions[1].score, 10);
  assert.equal(parsed.calculatedTotal, 30);
});

test('自由标题补号不会与文档里的显式题号冲突', () => {
  const text = `### 第1题（5分）

题目：求电压。
答案：2V。
得分点：
- 写出欧姆定律（5分）

### 综合应用题（3分）

题目：分析电路。
答案：见解析。
得分点：
- 分析思路正确（3分）
`;
  const parsed = parseRubricDocument(text);
  assert.deepEqual(parsed.questions.map(q => q.no), ['1', '2']);
  assert.equal(parsed.questions[1].name, '综合应用题');
});

test('非 Markdown 标题的普通文本行不会被当成题目标题', () => {
  const text = `本卷合计 10 分
### 第1题（10分）

题目：求电流。
答案：1A。
得分点：
- 列出方程（10分）
`;
  const parsed = parseRubricDocument(text);
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].no, '1');
});

test('自由标题文档按标题切题，图片资产仍能落到对应题目', () => {
  const text = `### 单选题（20分）

题目：单选题

原卷单选题如下。

参考答案：A。

得分点：
- 逐小题计分（20分）

### 计算题第1题（10分）

题目：计算题

如图所示电路。

参考答案：R=2Ω。

得分点：
- 写出串并联关系（10分）
`;
  const richBlocks = [
    { html: '<p>### 单选题（20分）</p>', text: '### 单选题（20分）', assetIds: [] },
    { html: '<p>题目：单选题</p>', text: '题目：单选题', assetIds: [] },
    { html: '<p><img src="docx-image://img-a" data-docx-asset="img-a" /></p>', text: '', assetIds: ['img-a'] },
    { html: '<p>参考答案：A。</p>', text: '参考答案：A。', assetIds: [] },
    { html: '<p>### 计算题第1题（10分）</p>', text: '### 计算题第1题（10分）', assetIds: [] },
    { html: '<p>题目：计算题</p>', text: '题目：计算题', assetIds: [] },
    { html: '<p><img src="docx-image://img-b" data-docx-asset="img-b" /></p>', text: '', assetIds: ['img-b'] },
    { html: '<p>参考答案：R=2Ω。</p>', text: '参考答案：R=2Ω。', assetIds: [] }
  ];
  const merged = mergeRubricDocuments([{ name: 'free.md', text, richBlocks }]);
  assert.deepEqual(merged.questions.map(q => q.no), ['1', '2']);
  assert.deepEqual(merged.questions[0].imageRefs, ['img-a']);
  assert.deepEqual(merged.questions[1].imageRefs, ['img-b']);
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

// ===== Task 1: 文档直注模式题干按原文注入 =====

const MULTI_SUB_DOCUMENT = `# 测试评分细则

全卷 100 分

### 第一大题：单选题第1至3题（100分）

**题目**：单选题第1至3题

1. 【单选题】甲是（  ）. A. 对  B. 错

2. 【单选题】乙是（  ）. A. 对  B. 错

3. 【单选题】丙是（  ）. A. 对  B. 错

**参考答案**：1 选 A。2 选 B。3 选 A。

**得分点**：
- 第 1 小题选 A（40分）
- 第 2 小题选 B（30分）
- 第 3 小题选 A（30分）
`;

/** 跑一次 document-rubric 的 api 注入，返回写入平台的 scoreItems。 */
async function injectDocumentRubric(documentText, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-stem-'));
  const file = path.join(root, 'rubric.md');
  fs.writeFileSync(file, documentText, 'utf8');
  let createOptions = null;
  try {
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'api',
      contentMode: 'document-rubric',
      createAgent: async options => {
        createOptions = options;
        return { instanceNid: 'instance-test', desc: '' };
      },
      ...extra
    });
    return {
      platformItems: createOptions.businessConfig.compositionGradingConfig.scoreItem.scoreItems,
      result
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('文档直注模式题干保留全部小题，不被富文本块切短', async () => {
  const { platformItems } = await injectDocumentRubric(MULTI_SUB_DOCUMENT);
  const stem = platformItems[0].questionStem;
  assert.match(stem, /甲是/);
  assert.match(stem, /乙是/);
  assert.match(stem, /丙是/);
});

test('文档直注模式题干去掉与标题重复的首行', async () => {
  const { platformItems } = await injectDocumentRubric(MULTI_SUB_DOCUMENT);
  const stem = platformItems[0].questionStem;
  assert.doesNotMatch(stem, /^\s*(?:<p>)?单选题第1至3题/);
});

test('文档直注模式题干按行渲染为 HTML 段落并转义元字符', async () => {
  const text = MULTI_SUB_DOCUMENT.replace(
    '3. 【单选题】丙是（  ）. A. 对  B. 错',
    '3. 【单选题】设 x < 0 且 a & b，丙是（  ）. A. 对  B. 错'
  );
  const { platformItems } = await injectDocumentRubric(text);
  const stem = platformItems[0].questionStem;
  assert.match(stem, /<p>/);
  assert.match(stem, /x &lt; 0/);
  assert.match(stem, /a &amp; b/);
  assert.doesNotMatch(stem, /x < 0/);
});

test('题目字段只有标题一行时题干为空而非写入标题', async () => {
  const text = `# 测试评分细则

全卷 100 分

### 单选题（100分）

**题目**：单选题

**参考答案**：A。

**得分点**：
- 选对得分（100分）
`;
  const { platformItems } = await injectDocumentRubric(text);
  assert.equal(String(platformItems[0].questionStem || '').trim(), '');
});

test('文档直注模式图片仍追加到题干末尾', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-stem-img-'));
  const figures = path.join(root, 'figures');
  fs.mkdirSync(figures);
  // 1x1 PNG，仅用于让 markdown 解析器产出真实图片资产
  fs.writeFileSync(path.join(figures, 'a.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  ));
  const file = path.join(root, 'rubric.md');
  fs.writeFileSync(file, `# 测试评分细则

全卷 100 分

### 单选题（100分）

**题目**：单选题

原卷单选题如下。

![单选题原卷](figures/a.png)

**参考答案**：A。

**得分点**：
- 选对得分（100分）
`, 'utf8');
  let createOptions = null;
  try {
    await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'api',
      contentMode: 'document-rubric',
      uploadImageAssets: async assets => ({
        map: Object.fromEntries(assets.map(asset => [asset.id, { ossUrl: 'https://cdn/a.png' }])),
        uploaded: assets.length,
        total: assets.length,
        bytes: 0
      }),
      createAgent: async options => {
        createOptions = options;
        return { instanceNid: 'instance-test', desc: '' };
      }
    });
    const stem = createOptions.businessConfig.compositionGradingConfig.scoreItem.scoreItems[0].questionStem;
    assert.match(stem, /<img[^>]+https:\/\/cdn\/a\.png/);
    assert.match(stem, /原卷单选题如下/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const DUP_HEADING_DOCUMENT = `# 测试评分细则

全卷 100 分

### 计算题（50分）

**题目**：计算题

1. 求 f(1)。

**参考答案**：1。

**得分点**：
- 算对得分（50分）

### 计算题（50分）

**题目**：计算题

2. 求 f(2)。

**参考答案**：2。

**得分点**：
- 算对得分（50分）
`;

test('标题原文命名策略使用文档标题而非第N题', async () => {
  const { platformItems } = await injectDocumentRubric(MULTI_SUB_DOCUMENT, { namePolicy: 'heading' });
  assert.equal(platformItems[0].scoreItemName, '第一大题：单选题第1至3题');
});

test('文档直注模式未指定命名策略时默认用标题原文', async () => {
  const { platformItems } = await injectDocumentRubric(MULTI_SUB_DOCUMENT);
  assert.equal(platformItems[0].scoreItemName, '第一大题：单选题第1至3题');
});

test('标题重名时补序号区分', async () => {
  const { platformItems } = await injectDocumentRubric(DUP_HEADING_DOCUMENT, { namePolicy: 'heading' });
  assert.deepEqual(platformItems.map(item => item.scoreItemName), ['计算题', '计算题2']);
});

test('question 上没有 rubricDocument 时 heading 策略回退为第N题', () => {
  const items = [{ scoreItemName: '第1题', questionStem: '求导' }];
  assignScoreItemNames(items, [{ no: '1', text: '求导' }], 'heading');
  assert.equal(items[0].scoreItemName, '第1题');
  assert.equal(items[0].sourceNo, '1');
});

test('normalizeQuestionNamePolicy 接受标题原文别名', () => {
  assert.equal(normalizeQuestionNamePolicy('heading'), 'heading');
  assert.equal(normalizeQuestionNamePolicy('标题原文'), 'heading');
  assert.equal(normalizeQuestionNamePolicy('ordinal'), 'ordinal');
  assert.equal(normalizeQuestionNamePolicy(''), 'ordinal');
});

test('导出 Markdown 题干含全部小题', async () => {
  const { result } = await injectDocumentRubric(MULTI_SUB_DOCUMENT);
  assert.match(result.rubricMarkdown, /甲是/);
  assert.match(result.rubricMarkdown, /丙是/);
});

test('导出 Markdown 标题用标题原文', async () => {
  const { result } = await injectDocumentRubric(MULTI_SUB_DOCUMENT);
  assert.match(result.rubricMarkdown, /### 第一大题：单选题第1至3题（100分）/);
  assert.doesNotMatch(result.rubricMarkdown, /### 第1题（100分）/);
});

test('大题题干含小题编号时图片仍归属该题', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-stem-sub-img-'));
  const figures = path.join(root, 'figures');
  fs.mkdirSync(figures);
  fs.writeFileSync(path.join(figures, 'z.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  ));
  const file = path.join(root, 'rubric.md');
  fs.writeFileSync(file, `# 测试评分细则

全卷 100 分

### 第一大题：单选题第1至3题（100分）

**题目**：单选题第1至3题

1. 【单选题】甲是（  ）. A. 对  B. 错

2. 【单选题】乙是（  ）. A. 对  B. 错

3. 【单选题】丙是（  ），如下图.

![电路图](figures/z.png)

**参考答案**：1 选 A。2 选 B。3 选 A。

**得分点**：
- 第 1 小题选 A（40分）
- 第 2 小题选 B（30分）
- 第 3 小题选 A（30分）
`, 'utf8');
  let createOptions = null;
  try {
    await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'api',
      contentMode: 'document-rubric',
      uploadImageAssets: async assets => ({
        map: Object.fromEntries(assets.map(asset => [asset.id, { ossUrl: 'https://cdn/z.png' }])),
        uploaded: assets.length,
        total: assets.length,
        bytes: 0
      }),
      createAgent: async options => {
        createOptions = options;
        return { instanceNid: 'instance-test', desc: '' };
      }
    });
    const items = createOptions.businessConfig.compositionGradingConfig.scoreItem.scoreItems;
    assert.equal(items.length, 1);
    const stem = items[0].questionStem;
    assert.match(stem, /丙是/, '题干应保留全部小题');
    assert.match(stem, /<img[^>]+https:\/\/cdn\/z\.png/, '小题编号不得让图片落不到题目上');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('多个大题各自带图时图片不串题', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-stem-multi-img-'));
  const figures = path.join(root, 'figures');
  fs.mkdirSync(figures);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  fs.writeFileSync(path.join(figures, 'a.png'), png);
  fs.writeFileSync(path.join(figures, 'b.png'), png);
  const file = path.join(root, 'rubric.md');
  fs.writeFileSync(file, `# 测试评分细则

全卷 100 分

### 第一大题：单选题第1至2题（50分）

**题目**：单选题第1至2题

1. 【单选题】甲是（  ）.

2. 【单选题】乙是（  ），如下图.

![甲图](figures/a.png)

**参考答案**：1 选 A。2 选 B。

**得分点**：
- 第 1 小题选 A（25分）
- 第 2 小题选 B（25分）

### 第二大题：计算题（50分）

**题目**：第二大题：计算题

求下图阴影面积。

![乙图](figures/b.png)

**参考答案**：面积为 2。

**得分点**：
- 列式正确（25分）
- 结果正确（25分）
`, 'utf8');
  let createOptions = null;
  try {
    await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'api',
      contentMode: 'document-rubric',
      uploadImageAssets: async assets => ({
        map: Object.fromEntries(assets.map(asset => [asset.id, { ossUrl: `https://cdn/${asset.altText === '乙图' ? 'b' : 'a'}.png` }])),
        uploaded: assets.length,
        total: assets.length,
        bytes: 0
      }),
      createAgent: async options => {
        createOptions = options;
        return { instanceNid: 'instance-test', desc: '' };
      }
    });
    const items = createOptions.businessConfig.compositionGradingConfig.scoreItem.scoreItems;
    assert.equal(items.length, 2);
    assert.match(items[0].questionStem, /<img[^>]+https:\/\/cdn\/a\.png/, '第一大题应拿到自己的图');
    assert.doesNotMatch(items[0].questionStem, /cdn\/b\.png/, '第一大题不得拿到第二大题的图');
    assert.match(items[1].questionStem, /<img[^>]+https:\/\/cdn\/b\.png/, '第二大题应拿到自己的图');
    assert.doesNotMatch(items[1].questionStem, /cdn\/a\.png/, '第二大题不得拿到第一大题的图');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('标题补序号后与文档里已有的同名标题不冲突', () => {
  const cases = [
    { names: ['计算题', '计算题', '计算题2'], label: '补号撞上后面的原名' },
    { names: ['计算题2', '计算题', '计算题'], label: '补号撞上前面的原名' },
    { names: ['计算题', '计算题', '计算题'], label: '三个同名' }
  ];
  for (const { names, label } of cases) {
    const items = names.map((_, index) => ({ scoreItemName: `第${index + 1}题`, questionStem: '' }));
    const questions = names.map((name, index) => ({ no: String(index + 1), rubricDocument: { name } }));
    assignScoreItemNames(items, questions, 'heading');
    const display = items.map(item => item.scoreItemName);
    assert.equal(new Set(display).size, display.length, `${label}：不得产生两个同名评分项（${display.join('、')}）`);
  }
});

test('题干首行只是碰巧含冒号时不得被当成重复标题删掉', async () => {
  const text = `# 测试评分细则

全卷 100 分

### 求下列极限（100分）

**题目**：求下列极限

1．计算题：求下列极限 lim(x→0) sin x / x。

2．计算题：求下列极限 lim(x→1) (x²−1)/(x−1)。

**参考答案**：1 为 1。2 为 2。

**得分点**：
- 第 1 小题（50分）
- 第 2 小题（50分）
`;
  const { platformItems } = await injectDocumentRubric(text);
  const stem = platformItems[0].questionStem;
  assert.match(stem, /计算题：求下列极限 lim\(x→0\)/, '首行含冒号不等于它就是重复标题');
  assert.match(stem, /lim\(x→1\)/);
});

test('题干首行冒号后恰好与标题同字时不得整行删掉', async () => {
  const text = `# 测试评分细则

全卷 100 分

### 求下列极限（100分）

**题目**：1．计算题：求下列极限

2．其中 x 趋于 0。

**参考答案**：按洛必达法则。

**得分点**：
- 第 1 小题（50分）
- 第 2 小题（50分）
`;
  const { platformItems } = await injectDocumentRubric(text);
  const stem = platformItems[0].questionStem;
  assert.match(stem, /计算题：求下列极限/, '只有整行与标题重复才算重复标题行');
  assert.match(stem, /其中 x 趋于 0/);
});

test('导出 Markdown 再注入一次，题干与名称不漂移', async () => {
  const first = await injectDocumentRubric(MULTI_SUB_DOCUMENT);
  const exported = first.result.rubricMarkdown;
  const second = await injectDocumentRubric(exported);
  assert.equal(
    second.platformItems[0].scoreItemName,
    first.platformItems[0].scoreItemName,
    '名称往返后应保持不变'
  );
  assert.equal(
    second.platformItems[0].questionStem,
    first.platformItems[0].questionStem,
    '题干往返后应保持不变'
  );
});

// inject.js 是顶层 IIFE、无导出，无法在单测里跑起来，这里只能做源码级回归：
// 一旦 CLI 把 namePolicy 写死成 ordinal，文档直注模式的标题原文默认值就永远走不到。
test('CLI 不把 namePolicy 写死成 ordinal，否则文档直注默认值失效', () => {
  const injectSource = fs.readFileSync(
    path.join(__dirname, '..', 'integrations', 'homework-injector', 'inject.js'),
    'utf8'
  );
  assert.doesNotMatch(injectSource, /namePolicy:\s*args\['name-policy'\]\s*\|\|\s*'ordinal'/);
  assert.match(injectSource, /namePolicy:\s*args\['name-policy'\]/);
});
