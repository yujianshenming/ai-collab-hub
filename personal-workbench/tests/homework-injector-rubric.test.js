const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  repairStructuredRubric,
  validateStructuredRubric,
  validateAndFormatScoreItem,
  formatStructuredRubric,
  restoreLegacyMathDelimiters
} = require('../integrations/homework-injector/lib/rubricQuality');
const {
  buildScoreQuestionQueue,
  mapWithConcurrency,
  isTransientLlmError,
  buildScoreBatchText,
  normalizeInjectionContentMode,
  extractQuestionStemOnly,
  buildQuestionOnlyScoreItems,
  buildFallbackScoreItem,
  normalizeGeneratedScoreItem
} = require('../integrations/homework-injector/core');
const {
  buildScoreSystemPrompt,
  buildScoreUserPrompt,
  buildScoreRepairUserPrompt
} = require('../integrations/homework-injector/lib/pageFormat');

const paperUrl = 'https://hike-teaching-center.polymas.com/agent-course-full/course/resource/paper/create?agentId=a&libraryId=l&businessId=b&agentCode=exam_paper';

test('结构化计算题采分点合计必须等于满分并能格式化为平台文本', () => {
  const rubric = {
    scoringMode: 'partial',
    answer: 'i(t)=Cdu/dt，最终 i(t)=0.1t mA。',
    steps: [
      { label: '写出电容伏安关系', points: 5, criterion: '写出 i=Cdu/dt。' },
      { label: '求导并代入', points: 6, criterion: '正确求导并代入 C=5μF。', partialCredit: '方法正确但算术有误给部分分。' },
      { label: '写出最终结果', points: 4, criterion: '结果、单位正确。' }
    ],
    rules: ['等价单位表达均可。', '沿用前一步错误数值但方法正确，不重复扣方法分。'],
    resultOnlyCap: 4,
    zeroConditions: ['空白或完全跑题。'],
    deductionPoints: ['单位缺失扣1分。'],
    reviewNotes: '同一错误不重复扣分。'
  };
  const result = validateStructuredRubric(rubric, 15, 'calc');
  assert.equal(result.ok, true);
  const text = formatStructuredRubric(rubric, 15, 'calc');
  assert.match(text, /【标准答案】/);
  assert.match(text, /【评分细则】/);
  assert.match(text, /【参考答案】/);
  assert.match(text, /【得分点】/);
  assert.match(text, /【扣分点】/);
  assert.match(text, /【批阅说明】/);
  assert.match(text, /单位缺失/);
  assert.match(text, /只写最终结果且没有有效过程，最多得4分/);
  assert.ok(text.length < 5000);
});

test('结构化评分校验拒绝分值不相等和客观题非 exact 模式', () => {
  const badCalc = validateStructuredRubric({
    scoringMode: 'partial',
    answer: '答案',
    steps: [
      { label: '过程', points: 2, criterion: '列式' },
      { label: '结果', points: 2, criterion: '结果' }
    ]
  }, 5, 'calc');
  assert.equal(badCalc.ok, false);
  assert.match(badCalc.errors.join('；'), /合计/);

  const badChoice = validateStructuredRubric({
    scoringMode: 'partial',
    answer: 'B',
    steps: [{ label: '答案', points: 10, criterion: '选择 B。' }]
  }, 10, 'choice');
  assert.equal(badChoice.ok, false);
  assert.match(badChoice.errors.join('；'), /exact/);
});

test('快速路径可确定性平衡轻微失配的 rubric 分值，严格校验默认仍不放宽', () => {
  const draft = {
    scoringMode: 'partial',
    answer: 'u=2V',
    steps: [
      { label: '列式', points: 2, criterion: '列出节点方程。' },
      { label: '结果', points: 2, criterion: '算得 u=2V。' }
    ],
    rules: ['等价方程可得分。']
  };
  assert.equal(validateStructuredRubric(draft, 10, 'calc').ok, false);
  const repaired = repairStructuredRubric(draft, 10, 'calc');
  assert.ok(repaired);
  assert.equal(validateStructuredRubric(repaired, 10, 'calc').ok, true);
  const item = { scoreItemName: '1', scoreItemFullMark: 10, rubric: draft };
  const strict = validateAndFormatScoreItem(item, { fullMark: 10, type: 'calc' });
  assert.equal(strict.ok, false);
  const fastItem = { scoreItemName: '1', scoreItemFullMark: 10, rubric: draft };
  const fast = validateAndFormatScoreItem(fastItem, { fullMark: 10, type: 'calc', repair: true });
  assert.equal(fast.ok, true);
  assert.match(fast.warnings.join('；'), /自动平衡/);
});

test('旧版自由文本仍可兼容，并统一参考答案标题', () => {
  const item = {
    scoreItemName: '1',
    scoreItemFullMark: 4,
    evaluationDescription: '【参考答案】\nKCL。\n【评分细则】\n答对给分。'
  };
  const result = validateAndFormatScoreItem(item, { fullMark: 4, type: 'short' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'legacy');
  assert.match(item.evaluationDescription, /^【标准答案】/);
});

test('恢复历史模型用角引号包裹的数学公式，但保留普通中文引号', () => {
  const source = '设「{a_n}」「n∈N」且「a_n≤b_n」，另有「x-y」。普通说明「注意单位统一」。';
  const restored = restoreLegacyMathDelimiters(source);
  assert.match(restored, /\$\{a_n\}\$/);
  assert.match(restored, /\$n∈N\$/);
  assert.match(restored, /\$a_n≤b_n\$/);
  assert.match(restored, /\$x-y\$/);
  assert.equal(restoreLegacyMathDelimiters('已定界「$z^2$」'), '已定界$z^2$');
  assert.match(restored, /「注意单位统一」/);

  const item = {
    scoreItemName: '1',
    questionStem: '证明「{a_n}」有界。',
    rubric: {
      scoringMode: 'partial',
      answer: '由「a_n≤b_n」可得结论。',
      steps: [
        { label: '列出关系', points: 2, criterion: '写出「a_n≤b_n」。' },
        { label: '得出结论', points: 2, criterion: '说明数列有界。' }
      ],
      reviewNotes: '普通说明「注意单位统一」。'
    }
  };
  const normalized = normalizeGeneratedScoreItem(item, {
    no: '1',
    text: '证明数列有界。',
    sourceMark: 4,
    markConflict: false
  }, { scoreMap: { '1': 4 }, useSource: true, defaultScore: 10 });
  assert.equal(normalized.quality.ok, true);
  assert.match(normalized.item.questionStem, /\$\{a_n\}\$/);
  assert.match(normalized.item.evaluationDescription, /\$a_n≤b_n\$/);
  assert.match(normalized.item.evaluationDescription, /「注意单位统一」/);
});

test('默认批次按题型控制复杂度，主观/计算题不与客观题混批', () => {
  const queue = buildScoreQuestionQueue([
    { no: '1', text: 'A．正确 B．错误' },
    { no: '2', text: '选择下列说法（ ）' },
    { no: '3', text: '简述基尔霍夫定律。' },
    { no: '4', text: '求节点电压。' },
    { no: '5', text: '计算电阻功率。' }
  ]);
  assert.deepEqual(queue.map(batch => batch.questions.map(q => q.no)), [['1', '2'], ['3', '4'], ['5']]);
  assert.match(queue[0].typeHints.join('\n'), /选择题/);
  assert.match(queue[1].typeHints.join('\n'), /简答题|计算题/);
});

test('大文档快速批次允许混合题型并限制并发，减少串行请求', async () => {
  const questions = Array.from({ length: 31 }, (_, index) => ({
    no: `10-${index + 1}`,
    text: index % 2 ? '求节点电压。' : '选择正确答案。A．甲 B．乙'
  }));
  const queue = buildScoreQuestionQueue(questions, undefined, { fast: true });
  assert.equal(queue.length, 11);
  assert.deepEqual(queue[0].questions.map(q => q.no), ['10-1', '10-2', '10-3']);

  const compacted = buildScoreBatchText({ questions: [{ text: '题干'.repeat(2500) }] }, true);
  assert.ok(compacted.length <= 3600);
  assert.match(compacted, /材料过长/);

  let active = 0;
  let maxActive = 0;
  const result = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async value => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(result, [2, 4, 6, 8, 10]);
  assert.equal(maxActive, 2);
});

test('模型请求完全失败时快速路径使用有界保底项，不阻塞整份题卷', () => {
  const item = buildFallbackScoreItem({ no: '10-31', text: '10-31 求节点电压。\n解：U=2V。' }, {
    scoreMap: { '10-31': 10 },
    useSource: true,
    defaultScore: 10
  });
  assert.ok(item);
  assert.equal(item.scoreItemFullMark, 10);
  assert.match(item.evaluationDescription, /【标准答案】/);
  assert.match(item.rubricWarnings.join('；'), /保底/);
});

test('仅题目模式保留题干和图片引用，不生成评分标准', () => {
  assert.equal(normalizeInjectionContentMode('questions-only'), 'questions-only');
  assert.equal(normalizeInjectionContentMode('题目'), 'questions-only');
  assert.equal(normalizeInjectionContentMode('full'), 'full');
  const question = {
    no: '1',
    text: '1. 求电流 i。\n解：i=2A。',
    sourceMark: 6,
    imageRefs: ['img-1']
  };
  assert.equal(extractQuestionStemOnly(question), '1. 求电流 i。');
  const [item] = buildQuestionOnlyScoreItems([question], {
    scoreMap: { '1': 6 },
    useSource: true,
    defaultScore: 10
  });
  assert.equal(item.scoreItemName, '1');
  assert.equal(item.scoreItemFullMark, 6);
  assert.equal(item.evaluationDescription, '');
  assert.deepEqual(item.imageRefs, ['img-1']);
});

test('仅题目模式不调用模型，并可保留源分值与去掉解答段', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-questions-only-'));
  const file = path.join(root, 'paper.txt');
  fs.writeFileSync(file, '第1题（本题4分）求电流 i。\n解：i=2A。\n第2题（本题6分）求电压 u。\n答案：u=3V。', 'utf8');
  let calls = 0;
  try {
    const { runInject } = require('../integrations/homework-injector/core');
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      contentMode: 'questions-only',
      chatJson: async () => {
        calls += 1;
        throw new Error('仅题目模式不应调用模型');
      }
    });
    assert.equal(calls, 0);
    assert.equal(result.contentMode, 'questions-only');
    assert.equal(result.parseSummary.contentMode, 'questions-only');
    assert.deepEqual(result.scoreItems.map(item => item.scoreItemName), ['第1题', '第2题']);
    assert.deepEqual(result.scoreItems.map(item => item.scoreItemFullMark), [4, 6]);
    assert.match(result.scoreItems[0].questionStem, /求电流 i/);
    assert.doesNotMatch(result.scoreItems[0].questionStem, /i=2A/);
    assert.equal(result.scoreItems[0].evaluationDescription, '');
    assert.equal(result.parseSummary.rubricQuality, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AbortError 被解释为网关超时时不会误判成格式异常', () => {
  const abort = new Error('This operation was aborted');
  abort.name = 'AbortError';
  assert.equal(isTransientLlmError(abort, '大模型网关超时，请稍后重试或更换模型'), true);
  assert.equal(isTransientLlmError(new Error('LLM 返回的不是有效 JSON'), '输出格式异常'), false);
});

test('大文档批量请求失败时仍在一次单题补偿后完成整单', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-fast-fallback-'));
  const file = path.join(root, 'paper.txt');
  fs.writeFileSync(file, Array.from({ length: 31 }, (_, index) =>
    `第${index + 1}题 求节点电压。\n解：U=${index + 1}V。`
  ).join('\n'), 'utf8');
  let calls = 0;
  try {
    const { runInject } = require('../integrations/homework-injector/core');
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      chatJson: async () => {
        calls += 1;
        const error = new Error('This operation was aborted');
        error.name = 'AbortError';
        throw error;
      }
    });
    assert.equal(result.scoreItems.length, 31);
    assert.ok(calls <= 4); // 连续网络/超时会熔断剩余批次，不再为 31 题逐个重复请求
    assert.doesNotMatch(result.log.join('\n'), /输出格式异常，拆成/);
    assert.match(result.log.join('\n'), /停止等待网关/);
    assert.equal(result.parseSummary.rubricQuality.structured, 31);
    assert.equal(result.parseSummary.rubricQuality.warnings, 31);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('模型评分项使用确定性源分值，并将结构化 rubric 转为评价描述', () => {
  const item = {
    scoreItemName: '1',
    questionStem: '选择正确答案。',
    rubric: {
      scoringMode: 'exact',
      answer: 'B',
      steps: [{ label: '最终答案', points: 15, criterion: '选择 B 或明确写出对应正确结果。' }],
      rules: ['错选、多选、未选或含糊均为 0 分。'],
      resultOnlyCap: null,
      zeroConditions: ['答案错误或缺失。']
    }
  };
  const out = normalizeGeneratedScoreItem(item, {
    no: '1',
    text: '选择题：A．甲 B．乙',
    sourceMark: 15,
    markConflict: false
  }, {
    scoreMap: { '1': 15 },
    useSource: true,
    useTotal: false,
    defaultScore: 10
  });
  assert.equal(out.quality.ok, true);
  assert.equal(out.item.scoreItemFullMark, 15);
  assert.equal(out.item.rubricQuality, 'structured');
  assert.match(out.item.evaluationDescription, /【评分细则】/);
});

test('新版提示词要求按题型返回 rubric，并支持单题修复提示', () => {
  const system = buildScoreSystemPrompt(10, { '1': 15 });
  assert.match(system, /rubric/);
  assert.match(system, /choice\/fill/);
  assert.match(system, /参考答案是证据而非绝对真理/);
  assert.match(system, /deductionPoints/);
  assert.match(system, /reviewNotes/);
  assert.match(system, /LaTeX/);
  assert.match(system, /禁止用「」/);
  assert.doesNotMatch(system, /公式和强调一律用「」/);
  const user = buildScoreUserPrompt('测试题卷', '1. 选择题', '1', '1=15分', '', { questionTypes: ['1：选择题（choice）'] });
  assert.match(user, /题型提示/);
  assert.match(user, /结构化 rubric/);
  assert.match(user, /扣分点/);
  const repair = buildScoreRepairUserPrompt('测试题卷', '第1题内容', '1', '1=15分', '', ['采分点合计不等于满分'], { questionType: '选择题' });
  assert.match(repair, /需要修复/);
  assert.match(repair, /采分点合计不等于满分/);
});

test('runInject 接收结构化 rubric 后逐题校验、格式化并保留源文档分值', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-rubric-run-'));
  const file = path.join(root, 'paper.txt');
  fs.writeFileSync(file, '第1题（本题4分）求电流 i。\n第2题（本题6分）求电压 u。', 'utf8');
  const calls = [];
  try {
    const { runInject } = require('../integrations/homework-injector/core');
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      model: 'gpt-5.6-sol',
      chatJson: async (messages) => {
        calls.push(messages);
        return {
          name: '结构化测试题卷',
          scoreItems: [
            {
              scoreItemName: '1',
              scoreItemFullMark: 99,
              questionStem: '第1题求电流。',
              rubric: {
                scoringMode: 'partial',
                answer: 'i=1A',
                steps: [
                  { label: '列出关系式', points: 2, criterion: '列出正确电路关系。' },
                  { label: '计算结果', points: 2, criterion: '结果为1A。' }
                ],
                rules: ['等价列式可得分。'],
                resultOnlyCap: 2,
                zeroConditions: ['空白或跑题。']
              }
            },
            {
              scoreItemName: '2',
              scoreItemFullMark: 1,
              questionStem: '第2题求电压。',
              rubric: {
                scoringMode: 'partial',
                answer: 'u=2V',
                steps: [
                  { label: '列出关系式', points: 3, criterion: '列出正确电路关系。' },
                  { label: '计算结果', points: 3, criterion: '结果为2V。' }
                ],
                rules: ['沿用前一步错误值但方法正确，不重复扣方法分。'],
                resultOnlyCap: 3,
                zeroConditions: ['空白或跑题。']
              }
            }
          ]
        };
      }
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(result.scoreItems.map(item => item.scoreItemFullMark), [4, 6]);
    assert.equal(result.parseSummary.rubricQuality.structured, 2);
    assert.match(result.scoreItems[0].evaluationDescription, /【评分细则】/);
    assert.equal(result.scoreItems[0].rubric, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('采分点校验失败时只重试对应题目，并阻止不合格项写回', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-rubric-retry-'));
  const file = path.join(root, 'paper.txt');
  fs.writeFileSync(file, '第1题（本题6分）求节点电压。', 'utf8');
  let attempts = 0;
  try {
    const { runInject } = require('../integrations/homework-injector/core');
    const result = await runInject({
      filePath: file,
      url: paperUrl,
      type: 'paper',
      mode: 'llm-only',
      chatJson: async () => {
        attempts += 1;
        const valid = attempts > 1;
        return {
          scoreItems: [{
            scoreItemName: '1',
            questionStem: '求节点电压。',
            rubric: {
              scoringMode: 'partial',
              answer: 'u=2V',
              steps: valid
                ? [
                  { label: '列式', points: 3, criterion: '列出正确节点方程。' },
                  { label: '结果', points: 3, criterion: '算得 u=2V。' }
                ]
                : [{ label: '结果', points: 1, criterion: '结果正确。' }],
              rules: ['等价方程可得分。'],
              resultOnlyCap: 2,
              zeroConditions: ['空白或跑题。']
            }
          }]
        };
      }
    });
    assert.equal(attempts, 2);
    assert.equal(result.scoreItems.length, 1);
    assert.equal(result.parseSummary.rubricQuality.structured, 1);
    assert.match(result.log.join('\n'), /逐题修复/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
