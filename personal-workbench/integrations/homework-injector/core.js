// core.js — 注入器核心逻辑（CLI 与 Web UI 共用）
const fs = require('fs');
const path = require('path');
const {
  parseFiles, selectQuestionMarkers, normalizeQuestionMarkers
} = require('./lib/fileParser');
const { chatJson, loadConfig, explainLlmError } = require('./lib/llm');
const {
  buildScoreSystemPrompt, buildScoreUserPrompt,
  buildScoreRepairUserPrompt,
  buildScoreAllocSystemPrompt, buildScoreAllocUserPrompt,
  buildDimensionSystemPrompt, buildDimensionUserPrompt,
  buildGradientSystemPrompt, buildGradientUserPrompt
} = require('./lib/pageFormat');
const {
  validateAndFormatScoreItem,
  restoreLegacyMathDelimiters,
  summarizeRubricQuality
} = require('./lib/rubricQuality');
const { fillForm } = require('./lib/browserFill');
const { createAgent, updateAgent, uploadImageAssets, parseAgentCoursePath } = require('./lib/polymasClient');
const {
  renderRichBlocks,
  escapeHtml,
  removeLeadingQuestionMarker
} = require('./lib/docxAssets');
const {
  parseRubricDocument,
  formatRubricDescription
} = require('./lib/rubricDocumentParser');
const { renderRubricMarkdown, markdownFileName } = require('./lib/rubricMarkdown');

/** 从 URL 推断类型 */
function inferType(url) {
  const m = url.match(/agentCode=([a-z_]+)/);
  const code = m ? m[1] : '';
  if (code === 'exam_paper') return 'paper';
  if (['thesis_writing', 'essay_writing', 'experiment_report'].includes(code)) return 'thesis';
  return 'paper';
}

/** 解析分值表 "1：10,2：5" / "2-1:10,2-2:15" → { '1': 10, '2': 5 }（支持中英文标点） */
function parseScoreMap(str) {
  const map = {};
  if (!str) return map;
  str.split(/[,，;；]/).forEach(part => {
    const m = part.trim().match(/^([^:：,，]+?)\s*[:：]\s*(\d+)$/);
    if (m && Number(m[2]) > 0) map[canonicalQuestionNo(m[1].trim())] = Number(m[2]);
  });
  return map;
}

/** 应用分值：先精确匹配评分项名称（如 "2-1"），再匹配题号后缀（"2-1" → "1"） */
function applyScore(itemName, scoreMap, defaultScore) {
  const raw = String(itemName || '').trim();
  const no = canonicalQuestionNo(raw);
  if (scoreMap[no] != null) return scoreMap[no];
  const suffix = no.split('-').pop();
  if (scoreMap[suffix] != null) return scoreMap[suffix];
  return defaultScore;
}

function canonicalQuestionNo(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^第\s*(\d{1,3}(?:\s*-\s*\d{1,3})?)\s*题$/) || raw.match(/^(\d{1,3})\\?[.、．]$/);
  if (match) return match[1];
  return raw.replace(/\s+/g, '').replace(/^题(?=\d)/, '');
}

function normalizeQuestionNamePolicy(value) {
  const policy = String(value || '').trim().toLowerCase();
  if (['type', 'question-type', 'by-type', 'typed'].includes(policy)) return 'type';
  // 文档直注模式用文档标题原文命名评分项，不改写成"第N题"。
  if (['heading', 'title', 'doc-heading', '标题', '标题原文'].includes(policy)) return 'heading';
  return 'ordinal';
}

function stripDisplayExtension(value) {
  const raw = String(value || '').trim();
  const base = path.basename(raw).replace(/[\u0000]/gu, '').trim();
  // 为避免同名覆盖，上传文件会落成“时间戳_序号_原名”；这个前缀只属于临时上传路径，不能进入平台名称。
  const withoutTempPrefix = base.replace(/^\d{10,14}_\d+_/u, '');
  return withoutTempPrefix.replace(/\.[^.]+$/u, '').trim() || '作业批阅';
}

function isTempUploadName(value) {
  return /^\d{10,14}_\d+_/u.test(path.basename(String(value || '').trim()));
}

function extractDocumentTitle(text) {
  const source = String(text || '').replace(/\r\n?/gu, '\n');
  const line = source.split('\n').find(item => /^\s*#\s+\S/u.test(item));
  if (!line) return '';
  return line.replace(/^\s*#\s+/u, '')
    .replace(/\*\*(.*?)\*\*/gu, '$1')
    .replace(/__(.*?)__/gu, '$1')
    .trim();
}

/** 为不调用平台 AI 的路径生成可复核的批阅描述，避免创建后描述为空。 */
function buildDefaultReviewDescription(options = {}) {
  const sourceName = stripDisplayExtension(options.sourceName || options.documentTitle);
  const title = String(options.documentTitle || '').trim();
  const subject = title && title !== sourceName ? title : sourceName;
  const count = Number(options.questionCount) > 0 ? Number(options.questionCount) : 0;
  const total = Number(options.totalScore) > 0 ? Number(options.totalScore) : 0;
  const stats = count && total ? `共${count}题，总分${total}分` : (count ? `共${count}题` : '按源文档内容');
  const mode = String(options.contentMode || 'full');
  const basis = mode === 'document-rubric'
    ? '依据文档中的参考答案、得分点、扣分点和批阅说明逐题评分'
    : (mode === 'questions-only'
      ? '本次仅注入题目、分值、题干和图片，不含评分标准'
      : '依据生成的评分标准逐题评分');
  return `本批阅用于《${subject}》，${stats}。${basis}，具体认定以各题评分细则为准。`.slice(0, 1800);
}

/** 题卷内容注入模式：full=模型生成评分标准，questions-only=只写入题目，document-rubric=直接使用文档评分细则。 */
function normalizeInjectionContentMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return ['questions-only', 'question-only', 'questions', 'question', 'only-questions', '题目', '仅题目'].includes(mode)
    ? 'questions-only'
    : ['document-rubric', 'rubric-document', 'direct-rubric', 'direct-document', 'document', 'direct', '评分细则', '按文档', '文档直注', '直接注入'].includes(mode)
      ? 'document-rubric'
    : 'full';
}

function classifyQuestionType(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return { key: 'other', label: '题目', confidence: 0 };
  if (/(?:选择题|单选题|多选题)|(?:^|[\s。；;])(?:A|B|C|D)[．.、)]/.test(raw)
    || /[（(]\s*[A-DＡ-Ｄ](?:\s*[）)])/.test(raw)) {
    return { key: 'choice', label: '选择题', confidence: 0.95 };
  }
  if (/(?:填空题|填空|补全下列|填写下列)/.test(raw) || /_{2,}|（\s*）|\(\s*\)/.test(raw)) {
    return { key: 'fill', label: '填空题', confidence: 0.9 };
  }
  if (/(?:计算题|计算|求解|求出|求取|求电|求(?:[A-Za-z一-鿿]|I|U|P|R)|列出方程|功率|频率响应|判断.*功率)/.test(raw)) {
    return { key: 'calc', label: '计算题', confidence: 0.82 };
  }
  if (/(?:简答题|简述|说明|解释|概述|为什么|有何特点|能否|是否|定义|区别|联系)/.test(raw)) {
    return { key: 'short', label: '简答题', confidence: 0.78 };
  }
  return { key: 'other', label: '题目', confidence: 0.35 };
}

/** 在最终写入前统一生成用户可读的评分项名称，内部匹配仍使用 canonical 题号。 */
function assignScoreItemNames(scoreItems, questions, policy = 'ordinal') {
  const normalized = normalizeQuestionNamePolicy(policy);
  const items = Array.isArray(scoreItems) ? scoreItems : [];
  const qs = Array.isArray(questions) ? questions : [];
  const byNo = new Map(qs.map(q => [canonicalQuestionNo(q.no), q]));
  const typeCounters = new Map();
  // 标题原文可能重复（同一文档里两个"计算题"），记下已用次数给第二个及之后补序号。
  // 补出来的号还要避开文档里本来就叫"计算题2"的标题，否则照样产生两个同名评分项。
  const headingCounters = new Map();
  const usedHeadingNames = new Set();
  items.forEach((item, index) => {
    const canonical = canonicalQuestionNo(item.scoreItemName);
    const q = byNo.get(canonical) || qs[index] || {};
    const no = canonicalQuestionNo(q.no || canonical || String(index + 1));
    const classification = classifyQuestionType(q.richStemText || q.text || item.questionStem || '');
    const headingName = normalized === 'heading'
      ? String((q.rubricDocument && q.rubricDocument.name) || '').trim()
      : '';
    let display;
    if (headingName) {
      let count = (headingCounters.get(headingName) || 0) + 1;
      let candidate = count > 1 ? `${headingName}${count}` : headingName;
      while (usedHeadingNames.has(candidate)) {
        count += 1;
        candidate = `${headingName}${count}`;
      }
      headingCounters.set(headingName, count);
      usedHeadingNames.add(candidate);
      display = candidate;
    } else if (normalized === 'type' && classification.key !== 'other' && classification.confidence >= 0.7) {
      const count = (typeCounters.get(classification.key) || 0) + 1;
      typeCounters.set(classification.key, count);
      display = `${classification.label}${count}`;
    } else {
      display = `第${no}题`;
    }
    item.scoreItemName = display;
    item.sourceNo = no;
    item.questionType = classification.key;
    item.questionTypeLabel = classification.label;
  });
  return items;
}

function isSimpleRubricType(type) {
  return type === 'choice' || type === 'fill';
}

/** 默认按输出复杂度分批：客观题可合并，主观/计算题减少为每批一到两题。
 * fast=true 用于大篇幅/OCR 文档：保留题型提示，但允许混合题型并统一每批最多 3 题，
 * 以减少单次响应过长导致的网关超时；每题仍由本地校验按真实题型落地。 */
function buildScoreQuestionQueue(questions, requestedBatch, options = {}) {
  const source = Array.isArray(questions) ? questions : [];
  const explicit = Number(requestedBatch);
  const hasExplicit = Number.isFinite(explicit) && explicit > 0;
  const fast = options && options.fast === true;
  const queue = [];
  let index = 0;
  while (index < source.length) {
    const first = source[index];
    const firstType = classifyQuestionType(first.text || first.richStemText || '').key;
    const limit = hasExplicit ? Math.max(1, Math.round(explicit)) : (fast ? 3 : (isSimpleRubricType(firstType) ? 4 : 2));
    const batch = [];
    while (index < source.length && batch.length < limit) {
      const current = source[index];
      const currentType = classifyQuestionType(current.text || current.richStemText || '').key;
      if (!hasExplicit && !fast && batch.length && isSimpleRubricType(currentType) !== isSimpleRubricType(firstType)) break;
      batch.push(current);
      index += 1;
    }
    if (!batch.length) {
      batch.push(source[index]);
      index += 1;
    }
    queue.push({
      questions: batch,
      label: `${batch[0].no}~${batch[batch.length - 1].no}`,
      splits: 0,
      typeHints: batch.map(q => {
        const kind = classifyQuestionType(q.text || q.richStemText || '');
        return `${q.no}：${kind.label}（${kind.key}）`;
      })
    });
  }
  return queue;
}

function mapWithConcurrency(items, requestedConcurrency, worker) {
  const source = Array.isArray(items) ? items : [];
  if (!source.length) return Promise.resolve([]);
  const concurrency = Math.max(1, Math.min(source.length, Math.round(Number(requestedConcurrency) || 1)));
  const results = new Array(source.length);
  let next = 0;
  const runWorker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= source.length) return;
      results[index] = await worker(source[index], index);
    }
  };
  return Promise.all(Array.from({ length: concurrency }, () => runWorker())).then(() => results);
}

function isTransientLlmError(error, friendlyText = '') {
  // AbortError 的原始 message 常常只是 “This operation was aborted”，
  // 只有 explainLlmError 后才会出现“网关超时”。两者都要参与判断，
  // 否则超时会被误判成格式异常并触发无意义的拆批重试。
  const raw = error && error.message ? error.message : error;
  const text = `${String(raw || '')} ${String(friendlyText || '')}`.toLowerCase();
  return /fetch failed|timeout|timed out|超时|aborted|aborterror|连接|econn|socket|502|503|504|网关服务异常|请求失败/.test(text);
}

/**
 * 将送给模型的材料限制在有界长度内。保留首尾，避免长答案把题号、题干
 * 或最终结果完全挤出上下文；非快速路径传 Infinity 时不做任何截断。
 */
function compactPromptText(value, maxChars) {
  const text = String(value || '');
  const limit = Number(maxChars);
  if (!text || !Number.isFinite(limit) || limit <= 0 || text.length <= limit) return text;
  const marker = `\n...[材料过长，中间省略 ${text.length - limit} 字]...\n`;
  const keep = limit - marker.length;
  if (keep <= 0) return text.slice(0, limit);
  const head = Math.ceil(keep * 0.62);
  const tail = keep - head;
  return `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(-tail) : ''}`;
}

function buildScoreBatchText(batch, fast = false) {
  const b = batch && typeof batch === 'object' ? batch : {};
  const questions = Array.isArray(b.questions) ? b.questions : [];
  const source = b.text || questions.map(q => q && q.text).join('\n\n');
  if (!fast) return String(source || '');
  const perQuestion = 3600;
  const chunks = questions.length
    ? questions.map(q => compactPromptText(q && q.text, perQuestion))
    : [String(source || '')];
  return compactPromptText(chunks.join('\n\n'), 10500);
}

function splitFallbackQuestionText(text) {
  const source = String(text || '').replace(/^---\s*来自《[^\n]+》\s*---\s*\n?/u, '').trim();
  const match = source.match(/(?:^|\n)\s*(?:解|解答|答案|参考答案)\s*[:：]?\s*/u);
  if (!match) return { stem: source, answer: '按题目原文中的标准解析判定；建议核对答案内容。' };
  const stem = source.slice(0, match.index).trim();
  const answer = source.slice(match.index + match[0].length).trim();
  return {
    stem: stem || source,
    answer: answer || '按题目原文中的标准解析判定；建议核对答案内容。'
  };
}

/** 仅题目模式使用：优先采用 DOCX 富文本切题结果，否则从纯文本中去掉解答段。 */
function extractQuestionStemOnly(question) {
  const q = question && typeof question === 'object' ? question : {};
  const rich = String(q.richStemText || '').trim();
  if (rich) return rich;
  return splitFallbackQuestionText(q.text || '').stem;
}

/** 生成“仅题目”模式的最小评分项：保留题号、分值、题干和图片，不生成 rubric。 */
function buildQuestionOnlyScoreItems(questions, options = {}) {
  const scoreMap = options.scoreMap || {};
  const defaultScore = options.defaultScore || 10;
  const useTotal = options.useTotal === true;
  const useSource = options.useSource === true;
  return (Array.isArray(questions) ? questions : []).map(q => {
    const no = canonicalQuestionNo(q && q.no);
    const sourceMark = q && q.sourceMark != null ? q.sourceMark : null;
    const classification = classifyQuestionType(q && (q.richStemText || q.text || ''));
    return {
      scoreItemName: no,
      scoreItemFullMark: applyScore(no, scoreMap, defaultScore),
      scoreSource: useTotal
        ? 'allocated'
        : (useSource && sourceMark != null && !q?.markConflict ? 'document' : (useSource ? 'default' : 'manual')),
      sourceMark,
      questionType: classification.key,
      questionTypeLabel: classification.label,
      imageRefs: Array.isArray(q && q.imageRefs) ? [...q.imageRefs] : [],
      questionStem: extractQuestionStemOnly(q),
      evaluationDescription: ''
    };
  });
}

/** 网络/模型完全失败时的有界保底项，保证大批量任务不会因一题卡死。 */
function buildFallbackScoreItem(question, options = {}) {
  const q = question && typeof question === 'object' ? question : {};
  const no = canonicalQuestionNo(q.no || q.sourceNo || '');
  if (!no) return null;
  const scoreMap = options.scoreMap || {};
  const mark = applyScore(no, scoreMap, options.defaultScore || 10);
  const source = splitFallbackQuestionText(q.richStemText || q.text || '');
  const fallbackAnswer = String(source.answer || '').slice(0, 3800);
  const type = classifyQuestionType(source.stem).key;
  const objective = isSimpleRubricType(type);
  let steps;
  if (objective) {
    steps = [{
      label: '最终答案',
      points: mark,
      criterion: '答案与题目标准答案一致；错误、漏答或含糊答案不得分。'
    }];
  } else if (mark >= 2) {
    const processPoints = Math.max(1, Math.round(mark * 0.6));
    steps = [
      {
        label: '关键方法与过程',
        points: processPoints,
        criterion: '列出正确的概念、公式、方程或推导过程，过程清晰。',
        partialCredit: '方法正确但中间计算有误时保留方法分。'
      },
      {
        label: '结论与表达',
        points: mark - processPoints,
        criterion: '最终结论正确，且数值、单位、方向或文字表述完整。'
      }
    ];
  } else {
    steps = [{
      label: '答案要点',
      points: mark,
      criterion: '回答包含题目要求的关键要点，结论与标准答案一致。'
    }];
  }
  const item = {
    scoreItemName: no,
    scoreItemFullMark: mark,
    questionStem: source.stem,
    rubric: {
      scoringMode: objective ? 'exact' : 'partial',
      answer: fallbackAnswer,
      steps,
      rules: objective ? [] : ['等价表述、等价方法和合理承接前一步错误均按对应采分点给分。'],
      resultOnlyCap: !objective && type === 'calc' ? Math.max(1, mark - steps[0].points) : null,
      zeroConditions: ['空白、完全跑题或无法判断答案要点。']
    }
  };
  const normalized = normalizeGeneratedScoreItem(item, { ...q, text: source.stem, richStemText: '' }, {
    scoreMap,
    useTotal: options.useTotal,
    useSource: options.useSource,
    defaultScore: options.defaultScore || 10,
    repairRubric: true
  });
  if (!normalized.quality.ok) return null;
  normalized.item.rubricWarnings = [
    ...(normalized.item.rubricWarnings || []),
    '模型请求失败，已使用本地保底评分模板，请抽查该题'
  ];
  return normalized.item;
}

function dedupeScoreItems(items) {
  const seen = new Set();
  return (items || []).filter(item => {
    const key = canonicalQuestionNo(item?.sourceNo || item?.scoreItemName || '');
    if (!key || seen.has(key)) return Boolean(!key);
    seen.add(key);
    return true;
  });
}

/** 统一应用确定性分值，并校验/格式化模型返回的 rubric。 */
function normalizeGeneratedScoreItem(item, sourceQuestion, options = {}) {
  const target = item && typeof item === 'object' ? item : {};
  const questionNo = canonicalQuestionNo(target.scoreItemName || sourceQuestion?.no || '');
  if (questionNo) target.scoreItemName = questionNo;
  const scoreMap = options.scoreMap || {};
  const hasMap = Object.keys(scoreMap).length > 0;
  let fullMark;
  if (options.useTotal) {
    fullMark = hasMap ? applyScore(questionNo, scoreMap, 1) : (Number(target.scoreItemFullMark) || 1);
  } else {
    fullMark = applyScore(questionNo, scoreMap, options.defaultScore || 10);
  }
  target.scoreItemFullMark = fullMark;
  const sourceMark = sourceQuestion?.sourceMark != null ? sourceQuestion.sourceMark : null;
  target.scoreSource = options.useTotal
    ? 'allocated'
    : (options.useSource && sourceMark != null && !sourceQuestion?.markConflict ? 'document' : (options.useSource ? 'default' : 'manual'));
  const stem = sourceQuestion?.richStemText || sourceQuestion?.text || target.questionStem || '';
  target.questionType = classifyQuestionType(stem).key;
  target.questionStem = restoreLegacyMathDelimiters(
    stripTrailingInstructions(String(target.questionStem || stem).trim())
  );
  const quality = validateAndFormatScoreItem(target, {
    fullMark,
    type: target.questionType,
    repair: options.repairRubric === true
  });
  if (quality.ok) {
    target.rubricQuality = quality.status;
    target.rubricWarnings = quality.warnings || [];
  }
  return { item: target, quality };
}

function normalizeGeneratedScoreItems(items, questions, questionByNo, options = {}) {
  const rows = Array.isArray(items) ? items : [];
  const kept = [];
  const failures = [];
  let dropped = 0;
  rows.forEach(raw => {
    const rawNo = canonicalQuestionNo(raw?.scoreItemName || '');
    const fallbackQuestion = rows.length === 1 && Array.isArray(questions) && questions.length === 1 ? questions[0] : null;
    const sourceQuestion = questionByNo.get(rawNo) || fallbackQuestion;
    // 有可核对的源题号时，模型多出的“评分说明/规范”不能变成平台评分项。
    if (Array.isArray(questions) && questions.length && !sourceQuestion) {
      dropped += 1;
      return;
    }
    if (sourceQuestion && !rawNo && raw && typeof raw === 'object') raw.scoreItemName = sourceQuestion.no;
    const normalized = normalizeGeneratedScoreItem(raw, sourceQuestion, options);
    if (isInstructionBlock(normalized.item.questionStem) || isInstructionBlock(normalized.item.scoreItemName)) {
      dropped += 1;
      return;
    }
    if (!normalized.quality.ok) {
      failures.push({
        no: canonicalQuestionNo(normalized.item.scoreItemName || sourceQuestion?.no || ''),
        errors: normalized.quality.errors || ['评分标准未通过结构校验']
      });
      return;
    }
    kept.push(normalized.item);
  });
  return { kept, failures, dropped };
}

/**
 * 分值策略：source（优先使用文档整题分值）/ total（按总分重新分配）/ manual（手动分值）。
 * 显式 scorePolicy 优先；未指定时默认 source，只有显式提供 totalScore/score/scores 才切换策略。
 */
function resolveScorePolicy(p = {}) {
  const policy = String(p.scorePolicy || '').trim();
  if (policy === 'total' || policy === 'manual' || policy === 'source') return policy;
  if (p.scores && String(p.scores).trim()) return 'manual';
  if (p.score != null && p.score !== '') return 'manual';
  if (p.totalScore != null && p.totalScore !== '') return 'total';
  return 'source';
}

/**
 * 把一组分值校准为正整数且合计恰好等于 target。
 * 题目数大于总分时无法同时满足「每题≥1 且合计=target」，退化为每题 1 分。
 */
function normalizeMarks(items, key, target) {
  if (!Array.isArray(items) || !items.length) return items;
  const targetNum = Math.round(Number(target) || 0);
  if (targetNum <= 0) return items;
  const n = items.length;
  if (n > targetNum) {
    items.forEach(it => { it[key] = 1; });
    return items;
  }
  const nums = items.map(it => Math.max(1, Math.round(Number(it[key]) || 1)));
  let sum = nums.reduce((a, b) => a + b, 0);
  if (sum !== targetNum) {
    const scaled = nums.map(v => Math.max(1, Math.round(v * targetNum / sum)));
    let s2 = scaled.reduce((a, b) => a + b, 0);
    let diff = targetNum - s2;
    let guard = 0;
    let i = scaled.length - 1;
    while (diff !== 0 && guard < scaled.length * (Math.abs(diff) + 2)) {
      if (diff > 0) { scaled[i] += 1; diff -= 1; }
      else if (scaled[i] > 1) { scaled[i] -= 1; diff += 1; }
      i = (i - 1 + scaled.length) % scaled.length;
      guard += 1;
    }
    nums.splice(0, nums.length, ...scaled);
  }
  items.forEach((it, idx) => { it[key] = nums[idx]; });
  return items;
}

/** 按题干长度粗分（LLM 失败时的回退），合计等于总分 */
function allocateByLength(questions, totalScore) {
  const items = (questions || []).map(q => ({
    no: q.no,
    scoreItemFullMark: Math.max(1, String(q.text || '').length)
  }));
  normalizeMarks(items, 'scoreItemFullMark', totalScore);
  const map = {};
  items.forEach(it => { map[it.no] = it.scoreItemFullMark; });
  return map;
}

function sumMarks(items, key) {
  return (items || []).reduce((s, it) => s + Number(it[key] || 0), 0);
}

/** 由大模型按题目难度分配分值；失败则按题干长度回退，最后校准到总分 */
async function allocateQuestionScores(questions, totalScore, model, say, chatImpl = chatJson) {
  const fallback = allocateByLength(questions, totalScore);
  let out = null;
  for (let attempt = 1; attempt <= 2 && !out; attempt++) {
    try {
      out = await chatImpl([
        { role: 'system', content: buildScoreAllocSystemPrompt(totalScore) },
        { role: 'user', content: buildScoreAllocUserPrompt(questions, totalScore) }
      ], { model });
    } catch (e) {
      const friendly = explainLlmError(e);
      say(`  分值分配失败（第 ${attempt} 次）: ${friendly}`);
      if (/额度不足/.test(friendly)) break;
      if (attempt === 1) await new Promise(r => setTimeout(r, 2000));
    }
  }
  const rows = Array.isArray(out && out.scores) ? out.scores : [];
  const raw = {};
  rows.forEach(s => {
    const no = canonicalQuestionNo(s.no || s.scoreItemName || '');
    const sc = Math.round(Number(s.score || s.scoreItemFullMark));
    if (no && sc > 0) raw[no] = sc;
  });
  const missing = questions.filter(q => raw[q.no] == null).length;
  if (!rows.length) say('  ⚠ 大模型未返回分值分配，改按题干长度估算');
  else if (missing) say(`  ⚠ ${missing} 题未分到分值，已按题干长度补齐`);
  const items = questions.map(q => ({
    scoreItemName: q.no,
    scoreItemFullMark: raw[q.no] || fallback[q.no] || 1
  }));
  normalizeMarks(items, 'scoreItemFullMark', totalScore);
  const map = {};
  items.forEach(it => { map[it.scoreItemName] = it.scoreItemFullMark; });
  return map;
}

const INSTRUCTION_HEAD = /^(?:【?书写规范性要求】?|书写规范(?:性)?要求|注意事项|考生须知|考试说明|作答要求|考核要求|卷面要求|过程完整性(?:要求)?)/;
const INSTRUCTION_HINT = /书写规范(?:性)?要求|作答时需书写工整|卷面整洁|格式规范|考生须知|考试说明|注意事项|装订线|密封线|过程完整性|按各组成部分.*评定/;
const SECTION_TITLE = /^(?:综合应用题|计算题|简答题|填空题|选择题|证明题|分析题|应用题|论述题)/;
const PROBLEM_CUE = /[？?]|(?:^|[\n；;。])\s*(?:已知|设 |设有|试[求证算]|求[:：]|下列|请(?:写|计算|简述|分析|证明)|填入)/;
const RUBRIC_CUE = /结果按.{0,24}评定|按各组成部分.{0,12}评定|过程完整|均需列出|给分(?:标准|办法)|评分(?:标准|细则|要求)/;

/** 判断一段文字是不是试卷说明/给分要求，而不是题目 */
function isInstructionBlock(text) {
  const raw = String(text || '').trim();
  if (!raw) return true;
  const compact = raw.replace(/\s+/g, '');
  if (INSTRUCTION_HEAD.test(compact) || INSTRUCTION_HEAD.test(raw)) return true;
  if (compact.length <= 80 && INSTRUCTION_HINT.test(compact) && !/[？?]/.test(raw)) return true;
  const lines = raw.split(/\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length <= 3 && lines.every(l => INSTRUCTION_HINT.test(l) || /姓名|学号|班级|专业|日期/.test(l))) return true;
  // 题型标题 + 书写规范/过程完整 + 评定要求，例如「综合应用题（书写规范与过程完整性）：…结果按…评定」
  if (SECTION_TITLE.test(raw) && /书写规范|过程完整/.test(raw) && RUBRIC_CUE.test(raw)) return true;
  if (/在完成第\s*\d+\s*题/.test(raw) && /要求/.test(raw) && RUBRIC_CUE.test(raw) && !PROBLEM_CUE.test(raw)) return true;
  if (!PROBLEM_CUE.test(raw) && RUBRIC_CUE.test(raw) && /书写规范|过程完整|均需列出/.test(raw) && compact.length < 220) return true;
  return false;
}

/** 去掉题干末尾粘上的书写规范/注意事项/给分说明 */
function stripTrailingInstructions(text) {
  return String(text || '')
    .replace(/(?:\n+)\s*(?:【?书写规范性要求】?|书写规范(?:性)?要求|注意事项|考生须知|考试说明|作答要求|考核要求|卷面要求|过程完整性(?:要求)?)\s*[：:][\s\S]*$/g, '')
    .replace(/(?:\n+)\s*(?:综合应用题|计算题|简答题|填空题|选择题)[（(][^）)]{0,40}[）)]\s*[：:][\s\S]*$/g, '')
    .trim();
}

/** 提取题目标题行中的整题分值，不扫描答案中的小问给分。 */
function extractSourceMark(text) {
  const first = String(text || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean) || '';
  const m = first.match(/(?:本题(?:总分)?\s*|满分\s*[:：]?\s*|[（(]\s*)(\d{1,3})\s*分/)
    || first.match(/^\s*(\d{1,3})\s*分(?=\s|[，。,：:；;]|$)/);
  return m ? Number(m[1]) : null;
}

/**
 * 按题目编号切分，支持混排的 2-1 / 第1题 / 1. / 1\. / 1、 / 1．。
 * 不能再在多套正则中择一，否则题号格式变化会静默丢题。
 */
function splitQuestions(text) {
  const src = normalizeQuestionMarkers(String(text || ''));
  const markers = selectQuestionMarkers(src);
  const split = markers.map((marker, index) => {
    const next = markers[index + 1];
    const questionText = stripTrailingInstructions(src.substring(marker.end, next ? next.index : src.length).trim());
    return {
      no: canonicalQuestionNo(marker.no),
      text: questionText,
      sourceMark: extractSourceMark(questionText),
      markerStyle: marker.style
    };
  });
  const cleaned = split
    .filter(q => q.text && !isInstructionBlock(q.text));
  return mergeQuestionDuplicates(preferChapterCluster(cleaned));
}

function trimRichBlocksToStem(blocks) {
  const answerStart = /^(?:参考答案|参考解答|答案|答|分析|解析|评分标准|评分细则|给分标准)\s*[：:]/;
  const out = [];
  for (const block of blocks || []) {
    const text = String(block.text || '').replace(/\s+/g, ' ').trim();
    const afterQuestion = out.length > 0;
    const headingOnly = out.length === 1 && /(?:——|—)\s*[^。！？?]{0,50}$/.test(String(out[0].text || '').trim());
    const isQuestionContinuation = headingOnly && /^解\s*[：:]/.test(text) && /如图|求|已知|若/.test(text);
    if (afterQuestion && !isQuestionContinuation
      && (answerStart.test(text) || /^解\s*[：:]/.test(text) || /^解法\s*[：:]/.test(text))) break;
    out.push({ ...block, assetIds: Array.isArray(block.assetIds) ? [...block.assetIds] : [] });
  }
  return out;
}

/**
 * 按评分细则文档的原始标题行切富文本块。
 *
 * splitRichQuestions 依赖“第N题”这类题号标记，而文档作者常用“单选题”“计算题第1题”
 * 这类自由标题，这时没有任何标记可匹配，图片会全部落空。这里用解析器已经记下的
 * sourceHeading 定位每道题的标题块，再切到下一道题的标题块为止。
 */
function splitRichQuestionsByHeading(blocks, rubricQuestions) {
  const source = Array.isArray(blocks) ? blocks : [];
  const questions = Array.isArray(rubricQuestions) ? rubricQuestions : [];
  if (!source.length || !questions.length) return new Map();
  const normalize = value => String(value || '').replace(/^\s*#{1,6}\s+/u, '').replace(/\s+/gu, '').trim();

  // 先把每道题的标题定位到富文本块下标，按文档顺序向后找，避开重名标题误匹配
  const anchors = [];
  let cursor = 0;
  for (const question of questions) {
    const target = normalize(question && question.sourceHeading);
    if (!target) return new Map();
    const found = source.findIndex((block, index) => index >= cursor && normalize(block && block.text) === target);
    if (found < 0) return new Map();
    anchors.push({ no: canonicalQuestionNo(question.no), blockIndex: found });
    cursor = found + 1;
  }

  const result = new Map();
  anchors.forEach((anchor, index) => {
    const next = anchors[index + 1];
    const slice = source.slice(anchor.blockIndex + 1, next ? next.blockIndex : source.length).map(block => ({
      ...block,
      assetIds: Array.isArray(block.assetIds) ? [...block.assetIds] : []
    }));
    const stemBlocks = trimRichBlocksToStem(slice);
    const imageRefs = [...new Set(stemBlocks.flatMap(block => block.assetIds || []))];
    const text = stemBlocks.map(block => String(block.text || '').trim()).filter(Boolean).join('\n');
    if (text || imageRefs.length) {
      result.set(anchor.no, { no: anchor.no, markerStyle: 'heading', richBlocks: stemBlocks, imageRefs, text });
    }
  });
  return result;
}

/** 按 Mammoth 富文本块切题，保留题干中的图片及其原始前后顺序。 */
function splitRichQuestions(blocks) {
  const source = Array.isArray(blocks) ? blocks : [];
  const markers = [];
  source.forEach((block, blockIndex) => {
    selectQuestionMarkers(String(block.text || '')).forEach(marker => {
      markers.push({ ...marker, blockIndex });
    });
  });
  const questions = [];
  markers.forEach((marker, index) => {
    const next = markers[index + 1];
    const endBlock = next ? next.blockIndex : source.length;
    const richBlocks = source.slice(marker.blockIndex, endBlock).map(block => ({
      ...block,
      assetIds: Array.isArray(block.assetIds) ? [...block.assetIds] : []
    }));
    if (richBlocks.length) {
      richBlocks[0].html = removeLeadingQuestionMarker(richBlocks[0].html, marker.raw);
      const token = String(marker.raw || '').trim().replace(/\\([.、．])/g, '$1');
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      richBlocks[0].text = String(richBlocks[0].text || '').replace(new RegExp(`^\\s*${escaped}\\s*[：:]?`), '');
    }
    const stemBlocks = trimRichBlocksToStem(richBlocks);
    const imageRefs = [...new Set(stemBlocks.flatMap(block => block.assetIds || []))];
    const text = stemBlocks.map(block => String(block.text || '').trim()).filter(Boolean).join('\n');
    if (text || imageRefs.length) {
      questions.push({
        no: canonicalQuestionNo(marker.no),
        markerStyle: marker.style,
        richBlocks: stemBlocks,
        imageRefs,
        text
      });
    }
  });
  return questions;
}

/** 若大多数题号同属一章（如 10-1、10-2），丢掉 OCR 误切的 16-2、2-7 等 */
function preferChapterCluster(items) {
  const prefixCount = {};
  for (const it of items) {
    const p = String(it.no).split('-')[0];
    prefixCount[p] = (prefixCount[p] || 0) + 1;
  }
  const ranked = Object.entries(prefixCount).sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  if (!best || !String(best[0]).match(/^\d+$/)) return items;
  if (best[1] >= 5 && best[1] >= items.length * 0.4) {
    return items.filter(it => String(it.no).split('-')[0] === best[0]);
  }
  return items;
}

function mergeQuestionDuplicates(items) {
  const byNo = new Map();
  const order = [];
  for (const q of items) {
    if (!byNo.has(q.no)) {
      byNo.set(q.no, { ...q });
      order.push(q.no);
    } else {
      const previous = byNo.get(q.no);
      previous.text += `\n\n${q.text}`;
      if (previous.sourceMark == null) previous.sourceMark = q.sourceMark;
      else if (q.sourceMark != null && previous.sourceMark !== q.sourceMark) previous.markConflict = true;
    }
  }
  return order.map(no => byNo.get(no));
}

/**
 * 多文件按题号合并：同一题号的题干与答案拼在一起。
 * 未能按题号切分的文件作为补充材料（extras）。
 */
function mergeQuestionsFromParsed(parsedFiles) {
  const byNo = new Map();
  const order = [];
  const extras = [];
  for (const f of parsedFiles || []) {
    const qs = splitQuestions(f.text);
    const richQs = splitRichQuestions(f.richBlocks || []);
    const ocrImageRefs = f.ocrImageRefsByQuestion && typeof f.ocrImageRefsByQuestion === 'object'
      ? f.ocrImageRefsByQuestion
      : {};
    const richByNo = new Map();
    richQs.forEach(q => {
      if (!richByNo.has(q.no)) richByNo.set(q.no, q);
    });
    if (!qs.length) {
      extras.push(f);
      continue;
    }
    for (const q of qs) {
      const rich = richByNo.get(q.no);
      const fallbackImageRefs = Array.isArray(ocrImageRefs[q.no]) ? ocrImageRefs[q.no] : [];
      const tagged = `--- 来自《${f.name}》 ---\n${q.text}`;
      if (!byNo.has(q.no)) {
        byNo.set(q.no, {
          no: q.no,
          text: tagged,
          sourceMark: q.sourceMark,
          markConflict: false,
          sources: [f.name],
          richBlocks: rich ? rich.richBlocks : [],
          richStemText: rich ? rich.text : '',
          imageRefs: [...new Set([...(rich ? rich.imageRefs : []), ...fallbackImageRefs])]
        });
        order.push(q.no);
      } else {
        const prev = byNo.get(q.no);
        prev.text += `\n\n${tagged}`;
        prev.sources.push(f.name);
        if ((!prev.richBlocks || !prev.richBlocks.length) && rich) {
          prev.richBlocks = rich.richBlocks;
          prev.richStemText = rich.text;
          prev.imageRefs = rich.imageRefs;
        }
        if (fallbackImageRefs.length) {
          prev.imageRefs = [...new Set([...(prev.imageRefs || []), ...fallbackImageRefs])];
        }
        if (prev.sourceMark == null) prev.sourceMark = q.sourceMark;
        else if (q.sourceMark != null && prev.sourceMark !== q.sourceMark) prev.markConflict = true;
      }
    }
  }
  return {
    questions: order.map(no => byNo.get(no)),
    extras,
    extraText: extras.map((f, i) => `===== 补充材料${i + 1}《${f.name}》 =====\n${f.text}`).join('\n\n')
  };
}

/** 从文本中提取分值：支持 "（10分）" "(10分)" "10分" "满分10分" */
function extractMark(text, defaultScore) {
  const sourceMark = extractSourceMark(text);
  return sourceMark == null ? defaultScore : sourceMark;
}

/** 校验源文档题号与最终题目集合，防止解析阶段静默漏题。 */
function validateQuestionSet(text, questions) {
  const markers = selectQuestionMarkers(normalizeQuestionMarkers(text));
  const sourceNos = [...new Set(markers.map(m => canonicalQuestionNo(m.no)))];
  const parsedNos = [...new Set((questions || []).map(q => canonicalQuestionNo(q.no)))];
  const missing = sourceNos.filter(no => !parsedNos.includes(no));
  const extra = parsedNos.filter(no => !sourceNos.includes(no));
  const numeric = sourceNos
    .filter(no => /^\d+$/.test(no))
    .map(Number)
    .sort((a, b) => a - b);
  const gaps = [];
  if (numeric.length >= 2) {
    for (let n = numeric[0] + 1; n < numeric[numeric.length - 1]; n += 1) {
      if (!numeric.includes(n)) gaps.push(String(n));
    }
  }
  return {
    ok: markers.length > 0 && missing.length === 0 && extra.length === 0,
    markerCount: markers.length,
    sourceNos,
    parsedNos,
    missing,
    extra,
    gaps
  };
}

/**
 * 直接解析模式（不调用大模型）：从规范文档提取评分项/维度。
 * paper：按题号切分，题干=题目文本，分值从文本提取，细则留空
 * thesis：按 "N. 名称（分值分）" 或 "一、名称（分值分）" 提取维度
 */
function parseDirect(text, type, defaultScore) {
  if (type === 'thesis') {
    // 匹配评分项行：阿拉伯数字编号 + 名称 + 分值，如 "1. 模型建立代码完整性（20分）"
    // 排除节标题（中文数字"一、"、含冒号/括号如"实验步骤（一）：模型建立"）
    const re = /(?:^|\n)\s*\d+[\.、]\s*([^\n（(:]{1,40}?)\s*[（(]?\s*(\d{1,3})\s*分\s*[）)]?/g;
    const items = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      const name = m[1].trim();
      const mark = Number(m[2]);
      items.push({ evaluationDimension: name, dimensionFullMark: mark, evaluationDescription: '' });
    }
    return items;
  }
  // paper：按题号切分
  const questions = splitQuestions(text);
  return questions.map(q => ({
    scoreItemName: q.no,
    scoreItemFullMark: extractMark(q.text, defaultScore),
    sourceMark: q.sourceMark,
    questionStem: q.text,
    evaluationDescription: ''
  }));
}

/**
 * 解析一份或多份“题目 + 评分细则”文档，并把 DOCX 富文本题干/图片挂回题号。
 * 该路径完全确定性，不进入 LLM 生成队列；重复题号直接拒绝，避免覆盖评分细则。
 */
function mergeRubricDocuments(parsedFiles) {
  const byNo = new Map();
  const order = [];
  const documents = [];
  for (const file of parsedFiles || []) {
    let parsed;
    try {
      parsed = parseRubricDocument(file.text);
    } catch (error) {
      const prefix = file && file.name ? `文件《${file.name}》` : '评分细则文档';
      const wrapped = new Error(`${prefix}解析失败：${error.message}`);
      wrapped.code = error.code || 'RUBRIC_DOCUMENT_INVALID';
      wrapped.details = { ...(error.details || {}), file: file && file.name };
      throw wrapped;
    }
    documents.push({
      name: file.name,
      questionCount: parsed.questions.length,
      declaredTotal: parsed.declaredTotal,
      calculatedTotal: parsed.calculatedTotal,
      globalRules: parsed.globalRules,
      maxQuestionLength: parsed.maxQuestionLength,
      maxRubricLength: parsed.maxRubricLength
    });
    const richByNo = new Map();
    splitRichQuestions(file.richBlocks || []).forEach(question => {
      if (!richByNo.has(question.no)) richByNo.set(question.no, question);
    });
    // 文档评分细则按标题分题，标题才是题目边界；而 splitRichQuestions 认的“第N题”标记
    // 在这里会把题干正文里的 1. 2. 23. 这些小题编号当成边界，于是图片要么落不到任何题上，
    // 要么落到隔壁题上。所以按标题切出来的结果优先，标题定位失败时才退回标记切题。
    splitRichQuestionsByHeading(file.richBlocks || [], parsed.questions).forEach((question, no) => {
      richByNo.set(no, question);
    });
    const ocrImageRefs = file.ocrImageRefsByQuestion && typeof file.ocrImageRefsByQuestion === 'object'
      ? file.ocrImageRefsByQuestion
      : {};
    parsed.questions.forEach(rubricQuestion => {
      const no = canonicalQuestionNo(rubricQuestion.no);
      if (byNo.has(no)) {
        throw new Error(`评分细则文档中题号重复：${no}。请合并为一份完整文档或删除重复题目。`);
      }
      const rich = richByNo.get(no);
      const fallbackImageRefs = Array.isArray(ocrImageRefs[no]) ? ocrImageRefs[no] : [];
      const question = {
        no,
        text: rubricQuestion.stem,
        sourceMark: rubricQuestion.score,
        markConflict: false,
        sources: [file.name],
        richBlocks: rich ? rich.richBlocks : [],
        richStemText: rich ? rich.text : rubricQuestion.stem,
        imageRefs: [...new Set([...(rich ? rich.imageRefs || [] : []), ...fallbackImageRefs])],
        rubricDocument: rubricQuestion,
        rubricDescription: formatRubricDescription(rubricQuestion, { globalRules: parsed.globalRules }),
        rubricGlobalRules: parsed.globalRules
      };
      byNo.set(no, question);
      order.push(no);
    });
  }
  return {
    questions: order.map(no => byNo.get(no)),
    extras: [],
    extraText: '',
    rubricDocuments: documents
  };
}

function sourceQuestionMap(questions) {
  return new Map((questions || []).map(q => [canonicalQuestionNo(q.no), q]));
}

/** 标题与题干首行的比较键：去掉空白、加粗符号、冒号前缀和首尾标点。 */
function headingCompareKey(value, options = {}) {
  // 标题常带“第一大题：”这类前缀，去掉后才能和题干首行比对；
  // 但题干正文里的“1．计算题：”是题干自己的内容，照样剥前缀会把整行误判成重复标题删掉。
  const stripLeadingLabel = options.stripLeadingLabel === true;
  let text = String(value || '')
    .replace(/[*_`]/gu, '')
    .replace(/\s+/gu, '');
  if (stripLeadingLabel) text = text.replace(/^[^：:]{0,12}[：:]/u, '');
  return text
    .replace(/^[【（(\[]+|[】）)\]。，,；;：:]+$/gu, '')
    .trim();
}

/**
 * 把评分细则文档的纯文本题干渲染成 HTML 段落。
 *
 * 平台富文本字段是否把纯文本换行渲染成换行无法在本地验证，且 browserFill 在题干含图片时
 * 会整段按 HTML 粘贴、使纯文本换行塌掉；统一渲染成段落是目前唯一已被证实能正确换行的形式。
 * 题干首行常常是标题本身的重复（文档作者在 `题目：` 后又抄了一遍标题），与标题相同时丢弃。
 */
function renderPlainStemHtml(stem, headingName) {
  // 标题剥前缀后与首行比一次，不剥再比一次：两种写法的重复标题都要去掉，
  // 但只认整行相同，不让剥前缀的结果去吃掉题干正文。
  const headingKey = headingCompareKey(headingName, { stripLeadingLabel: true });
  const rawHeadingKey = headingCompareKey(headingName);
  const lines = String(stem || '').split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length) {
    const firstKey = headingCompareKey(lines[0]);
    if ((headingKey && firstKey === headingKey) || (rawHeadingKey && firstKey === rawHeadingKey)) lines.shift();
  }
  return lines.map(line => `<p>${escapeHtml(line)}</p>`).join('');
}

/** 用源 DOCX 的富文本题干覆盖/补齐模型题干，确保图片不会被模型改写成占位符。 */
function applySourceRichStems(scoreItems, questions, assetMap, options = {}) {
  const map = sourceQuestionMap(questions);
  const allowUnresolved = options.allowUnresolved === true;
  const useRich = options.useRich !== false;
  // 文档直注模式的题干以文档原文为准：富文本块只贡献图片，不参与题干文字。
  // 富文本块按“第N题”标记切分，而评分细则正文里的 1. 2. 23. 是题干文字不是题目边界，
  // 用它覆盖会把整段题干截成第一个小题。
  const stemFromRich = options.stemFromRich !== false;
  (scoreItems || []).forEach(item => {
    const no = canonicalQuestionNo(item.sourceNo || item.scoreItemName);
    const q = map.get(no);
    if (!q) return;
    item.sourceNo = no;
    const classification = classifyQuestionType(q.richStemText || q.text || '');
    item.questionType = item.questionType || classification.key;
    item.questionTypeLabel = item.questionTypeLabel || classification.label;
    if (Array.isArray(q.imageRefs) && q.imageRefs.length) item.imageRefs = [...q.imageRefs];
    if (useRich && !stemFromRich) {
      const plainHtml = renderPlainStemHtml(item.questionStem, q.rubricDocument && q.rubricDocument.name);
      const imageBlocks = (Array.isArray(q.imageRefs) ? q.imageRefs : []).map(id => ({
        html: `<p><img src="docx-image://${id}" data-docx-asset="${id}" /></p>`,
        text: '',
        assetIds: [id]
      }));
      const imageHtml = imageBlocks.length ? renderRichBlocks(imageBlocks, assetMap || {}, { allowUnresolved }) : '';
      item.questionStem = `${plainHtml}${imageHtml}`;
    } else if (useRich && Array.isArray(q.richBlocks) && q.richBlocks.length) {
      const html = renderRichBlocks(q.richBlocks, assetMap || {}, { allowUnresolved });
      if (html) item.questionStem = html;
    } else if (useRich && Array.isArray(q.imageRefs) && q.imageRefs.length) {
      // OCR-only DOCX 没有可按题号切分的 Mammoth HTML；保留模型题干，
      // 将已上传的真实图片追加到题干末尾，避免回退为文字占位符。
      const imageBlocks = q.imageRefs.map(id => ({
        html: `<p><img src="docx-image://${id}" data-docx-asset="${id}" /></p>`,
        text: '',
        assetIds: [id]
      }));
      const imageHtml = renderRichBlocks(imageBlocks, assetMap || {}, { allowUnresolved });
      if (imageHtml) item.questionStem = `${String(item.questionStem || '').trim()}${imageHtml}`;
    }
  });
  return scoreItems;
}

/**
 * 执行注入。
 * @param {object} p
 * @param {string} p.filePath 源文档路径
 * @param {string} p.url 目标页 URL
 * @param {string} [p.cookieFile]
 * @param {string} [p.jwtFile]
 * @param {string} [p.type] auto|paper|thesis
 * @param {string} [p.mode] api|browser|llm-only
 * @param {string} [p.contentMode] full|questions-only|document-rubric（题卷仅题目或文档直注模式）
 * @param {string[]} [p.sourceNames] 与 filePaths 对应的原始文件名（仅用于显示和审计）
 * @param {string} [p.model] LLM 模型
 * @param {number} [p.score] 默认分值
 * @param {string} [p.scores] 分值表
 * @param {number} [p.batch]
 * @param {string} [p.name] 手动名称
 * @param {string} [p.description] 手动批阅描述；未提供时使用确定性默认描述
 * @param {string} [p.namePolicy] 评分项名称 ordinal|type|heading
 * @param {string} [p.keepJson] 复用生成结果文件
 * @param {boolean} [p.aiGenerate] 浏览器模式点击平台 AI生成
 * @param {string} [p.attachFile]
 * @param {string[]} [p.actions]
 * @param {boolean} [p.dryRun]
 * @param {string} [p.term]
 */
/**
 * URL 预检：解析 URL，识别类型与参数完整性，快速失败。
 * @returns {{urlType:string, typeLabel:string, missing:string[], supported:boolean, error?:string}}
 */
function precheckUrl(url) {
  let u;
  try { u = new URL(url); } catch (e) { return { urlType: 'invalid', typeLabel: '格式错误', missing: [], supported: false, error: 'URL 格式不正确，请检查' }; }
  const { courseId, pathType } = parseAgentCoursePath(u.pathname);
  const sp = u.searchParams;
  const agentId = sp.get('agentId') || '';
  const agentCode = sp.get('agentCode') || '';
  const trainTaskId = sp.get('trainTaskId') || '';
  const libraryId = sp.get('libraryId') || '';
  const businessId = sp.get('businessId') || '';
  const instanceNid = sp.get('instanceNid') || '';
  const isEditMode = !!instanceNid;

  let urlType = 'unknown', typeLabel = '（未知类型）', supported = false;
  if (pathType.includes('paper') || agentCode === 'exam_paper') { urlType = 'paper'; typeLabel = '题卷 → 逐项评分'; supported = true; }
  else if (pathType.includes('thesis') || pathType.includes('essay') || ['thesis_writing', 'essay_writing', 'experiment_report'].includes(agentCode)) { urlType = 'thesis'; typeLabel = (pathType.includes('essay') || agentCode === 'essay_writing') ? '语言写作' : '论文/报告'; supported = true; }
  else if (pathType.includes('ability')) { urlType = 'ability'; typeLabel = '能力训练'; }
  else if (pathType.includes('classroom')) { urlType = 'classroom'; typeLabel = '课堂智能体'; }
  else if (pathType.includes('skill')) { urlType = 'skill'; typeLabel = '批阅技能'; }

  if (!supported && urlType !== 'unknown') {
    return { urlType, typeLabel, missing: [], supported: false, error: `页面类型「${typeLabel}」暂不支持自动注入（目前支持 题卷 / 论文报告）` };
  }
  if (!supported) {
    return { urlType, typeLabel, missing: [], supported: false, error: `无法识别的页面类型（路径: ${pathType || '/'}），请确认是题卷(paper)或论文报告(thesis)创建页` };
  }
  // 编辑模式：instanceNid 存在 → 更新已有草稿（不需要 businessId）
  if (isEditMode) {
    const missingEdit = [];
    if (!courseId) missingEdit.push('courseId');
    if (!agentId) missingEdit.push('agentId');
    if (missingEdit.length) {
      return { urlType, typeLabel, missing: missingEdit, supported: false, editMode: true, error: `编辑模式 URL 缺少参数：${missingEdit.join('、')}` };
    }
    return { urlType, typeLabel, missing: [], supported: true, editMode: true, instanceNid, agentCode, agentId, courseId, libraryId };
  }
  const missing = [];
  if (!courseId) missing.push('courseId（URL路径第3段）');
  if (!libraryId) missing.push('libraryId');
  if (!businessId) missing.push('businessId');
  if (supported && !agentId) missing.push('agentId');
  if (missing.length) {
    return { urlType, typeLabel, missing, supported: false, error: `URL 缺少参数：${missing.join('、')}` };
  }
  return { urlType, typeLabel, missing, supported: true, agentCode, agentId, courseId, libraryId, businessId };
}

async function runInject(p) {
  // 0. URL 前置预检（输入即校验，快速失败，避免运行一半才报错）
  const urlInfo = precheckUrl(p.url);
  if (!urlInfo.supported) {
    throw new Error(`URL 校验失败：${urlInfo.error}`);
  }
  const editMode = !!urlInfo.editMode;
  const type = (p.type && p.type !== 'auto') ? p.type : inferType(p.url);
  const mode = p.mode || 'api';
  const scoreMode = p.scoreMode || (type === 'thesis' ? 'dimension' : 'none'); // thesis: dimension | gradient
  const rawContentMode = p.contentMode || p.injectMode || p.injectionMode || '';
  let contentMode = normalizeInjectionContentMode(rawContentMode || (p.questionsOnly ? 'questions-only' : 'full'));
  // 兼容旧版 CLI/UI：题卷的 --direct 优先尝试读取完整评分细则；
  // 如果输入仍是旧版“题目/答案”文档，则在解析失败时回退旧直接解析，避免破坏既有脚本。
  if (p.direct && type === 'paper' && !rawContentMode && !p.questionsOnly) contentMode = 'document-rubric';
  const legacyDirectCandidate = !!(p.direct && type === 'paper' && !rawContentMode && !p.questionsOnly);
  let questionsOnly = contentMode === 'questions-only';
  let documentRubric = contentMode === 'document-rubric';
  if (questionsOnly && type !== 'paper') {
    throw new Error('仅题目模式只支持题卷类型；论文/报告请切换为“题目 + 评分标准”模式');
  }
  const scorePolicy = resolveScorePolicy(p);
  if (documentRubric && type !== 'paper') {
    throw new Error('按文档直接注入模式只支持题卷类型；论文/报告请切换为“题目 + 评分标准”模式');
  }
  if (documentRubric && scorePolicy !== 'source' && !legacyDirectCandidate) {
    throw new Error('按文档直接注入模式必须使用“源文档分值”；请取消总分重分配/手动分值，或先修改评分细则文档。');
  }
  const useTotal = scorePolicy === 'total';
  const useSource = scorePolicy === 'source';
  const targetTotal = useTotal ? (Number(p.totalScore) || 100) : 0;
  const requestedDefaultScore = Number(p.score);
  const defaultScore = Number.isFinite(requestedDefaultScore) && requestedDefaultScore > 0
    ? Math.round(requestedDefaultScore)
    : 10;
  let scoreMap = parseScoreMap(p.scores);
  const cfg = loadConfig();
  const cookieFile = path.resolve(p.cookieFile || path.join(__dirname, '..', 'credentials', 'cookie.txt'));
  const jwtFile = path.resolve(p.jwtFile || path.join(__dirname, '..', 'credentials', 'jwt.txt'));

  const log = [];
  const say = (...args) => {
    const line = args.map(a => (typeof a === 'string' ? a : String(a))).join(' ');
    log.push(line);
    console.log(...args);
    if (typeof p.onLog === 'function') {
      try { p.onLog(line); } catch (e) { /* 前端断开时忽略 */ }
    }
  };

  const typeLabel = type === 'thesis'
    ? `thesis（论文/报告 → ${scoreMode === 'gradient' ? '梯度评分' : '维度评分'}）`
    : 'paper（题卷 → 逐项评分）';
  const contentModeLabel = legacyDirectCandidate
    ? '旧版 direct（自动识别完整评分细则）'
    : (questionsOnly
      ? '仅题目'
      : (documentRubric ? '按文档直接注入' : '题目 + 评分标准'));
  const modelLabel = questionsOnly || documentRubric ? '不调用大模型' : (p.model || cfg.llm.model);
  say(`▶ 类型: ${typeLabel}`, '| 模型:', modelLabel, '| 注入内容:', contentModeLabel,
    editMode ? '| 模式: 编辑已有草稿(更新)' : '| 模式: 新建草稿');
  if (useTotal) say(`▶ 分值策略: 总分 ${targetTotal}（按题目难度分配，合计必须等于总分）`);
  else if (Object.keys(scoreMap).length) say('▶ 分值策略: 自定义分值表', JSON.stringify(scoreMap));
  else if (useSource) say(`▶ 分值策略: 源文档分值优先（未标分题使用默认 ${defaultScore} 分）`);
  else say(`▶ 分值策略: 每题默认 ${defaultScore} 分`);

  const sourcePaths = Array.isArray(p.filePaths) && p.filePaths.length
    ? p.filePaths
    : (p.filePath ? [p.filePath] : []);
  if (!sourcePaths.length) throw new Error('缺少文件');
  const sourceNames = Array.isArray(p.sourceNames) ? p.sourceNames : [];
  const requestedNames = sourcePaths.map((filePath, index) => {
    const supplied = String(sourceNames[index] || '').trim();
    return path.basename(supplied || filePath);
  });
  say('▶ 解析源文件:', requestedNames.join('、'));
  const parsedBundle = await parseFiles(sourcePaths, { displayNames: sourceNames });
  const { text, name, files: parsedFiles } = parsedBundle;
  parsedFiles.forEach(f => {
    say(`  《${f.name}》 ${f.text.length} 字`);
    if (f.extractor) say(`    提取器: ${f.extractor}`);
    if (f.mediaCount || f.imageCount) say(`    媒体: ${f.mediaCount || 0} 个文件，${f.imageCount || 0} 个图片资产`);
    if (Array.isArray(f.warnings) && f.warnings.length) {
      say(`    ⚠ DOCX 提取警告 ${f.warnings.length} 条：${f.warnings.slice(0, 3).join('；')}`);
    }
  });
  let mergedQ;
  if (documentRubric) {
    try {
      mergedQ = mergeRubricDocuments(parsedFiles);
      if (legacyDirectCandidate && scorePolicy !== 'source') {
        throw new Error('按文档直接注入模式必须使用“源文档分值”；请取消总分重分配/手动分值，或先修改评分细则文档。');
      }
      const docSummary = mergedQ.rubricDocuments || [];
      say(`▶ 直接解析评分细则：${mergedQ.questions.length} 题，逐题分值合计 ${mergedQ.questions.reduce((sum, q) => sum + Number(q.sourceMark || 0), 0)} 分`);
      docSummary.forEach(doc => {
        say(`  《${doc.name}》${doc.declaredTotal != null ? ` 声明总分 ${doc.declaredTotal} 分` : ''}，评分细则最长 ${doc.maxRubricLength} 字`);
      });
    } catch (error) {
      // 旧版 --direct 支持没有“参考答案/得分点”四段结构的题目文档。
      // 只有未显式指定 contentMode 的 direct 调用允许回退；显式 document-rubric 仍严格失败。
      if (!legacyDirectCandidate || !error || error.code !== 'RUBRIC_DOCUMENT_INVALID') throw error;
      documentRubric = false;
      contentMode = 'full';
      questionsOnly = false;
      mergedQ = mergeQuestionsFromParsed(parsedFiles);
      const integrityText = parsedFiles.map(f => f.text).join('\n\n');
      const integrity = validateQuestionSet(integrityText, mergedQ.questions);
      if (integrity.markerCount && !integrity.ok) {
        throw new Error(`题号解析不完整：源文档题号 ${integrity.sourceNos.join(', ')}，实际解析 ${integrity.parsedNos.join(', ')}，缺失 ${integrity.missing.join(', ') || '未知'}`);
      }
      if (integrity.gaps.length) say(`  ⚠ 源文档题号本身存在断档：${integrity.gaps.join(', ')}`);
      if (integrity.markerCount) say(`▶ 题号完整性校验通过：${integrity.parsedNos.length} 题（${integrity.parsedNos.join(', ')}）`);
      say(`⚠ --direct 未找到完整评分细则字段，已回退旧版直接解析模式：${error.message}`);
    }
  } else {
    mergedQ = mergeQuestionsFromParsed(parsedFiles);
    const integrityText = parsedFiles.map(f => f.text).join('\n\n');
    const integrity = validateQuestionSet(integrityText, mergedQ.questions);
    if (integrity.markerCount && !integrity.ok) {
      throw new Error(`题号解析不完整：源文档题号 ${integrity.sourceNos.join(', ')}，实际解析 ${integrity.parsedNos.join(', ')}，缺失 ${integrity.missing.join(', ') || '未知'}`);
    }
    if (integrity.gaps.length) say(`  ⚠ 源文档题号本身存在断档：${integrity.gaps.join(', ')}`);
    if (integrity.markerCount) say(`▶ 题号完整性校验通过：${integrity.parsedNos.length} 题（${integrity.parsedNos.join(', ')}）`);
    if (parsedFiles.length > 1) {
      say(`▶ 多文件合并：按题号识别 ${mergedQ.questions.length} 题` +
        (mergedQ.extras.length ? `，补充材料 ${mergedQ.extras.map(e => e.name).join('、')}` : ''));
    }
  }

  let fillName = p.name || '';
  let scoreItems = [];
  let dimensions = [];
  let gradedScores = [];
  let totalScore = 0;
  let generatedName = '';

  const model = p.model || cfg.llm.model;
  const chatForRun = typeof p.chatJson === 'function' ? p.chatJson : chatJson;
  // Web UI 会传入已验证的端点和本次会话密钥；未传入时仍沿用环境变量/配置文件兼容路径。
  const llmOptions = {
    model,
    ...(String(p.llmEndpoint || '').trim() ? { endpoint: String(p.llmEndpoint).trim() } : {}),
    ...(String(p.llmApiKey || '').trim() ? { apiKey: String(p.llmApiKey).trim() } : {})
  };
  const callLlmJson = (messages, options = {}) => chatForRun(messages, { ...llmOptions, ...options });

  if (type === 'paper' && questionsOnly) {
    // ===== 仅题目模式（不调用大模型） =====
    const questions = mergedQ.questions.length ? mergedQ.questions : splitQuestions(text);
    if (!questions.length) {
      throw new Error('仅题目模式未识别到题号，无法生成题目评分项；请检查文档是否包含“第1题/1.”等题号');
    }
    say('▶ 仅题目模式：跳过大模型和评分标准生成，只注入题号、分值、题干与图片');
    if (useTotal) {
      scoreMap = allocateByLength(questions, targetTotal);
      totalScore = targetTotal;
      say(`▶ 未调用大模型，已按题干长度本地分配总分 ${targetTotal}`);
    } else if (useSource) {
      scoreMap = {};
      const unmarked = [];
      questions.forEach(q => {
        if (q.sourceMark != null && !q.markConflict) scoreMap[q.no] = q.sourceMark;
        else {
          scoreMap[q.no] = defaultScore;
          unmarked.push(q.no);
        }
      });
      if (unmarked.length) say(`  ⚠ 源文档未标整题分值：${unmarked.join(', ')}，使用默认 ${defaultScore} 分`);
      const conflicts = questions.filter(q => q.markConflict).map(q => q.no);
      if (conflicts.length) say(`  ⚠ 同题在多个材料中的分值冲突：${conflicts.join(', ')}，使用默认 ${defaultScore} 分`);
    }
    scoreItems = buildQuestionOnlyScoreItems(questions, {
      scoreMap,
      useTotal,
      useSource,
      defaultScore
    });
    if (!totalScore) totalScore = sumMarks(scoreItems, 'scoreItemFullMark');
    say(`▶ 已生成 ${scoreItems.length} 个题目评分项（不含评分标准），总分 ${totalScore}`);
  } else if (type === 'paper' && documentRubric) {
    // ===== 文档评分细则直注模式（不调用大模型） =====
    scoreItems = mergedQ.questions.map(question => ({
      scoreItemName: question.no,
      scoreItemFullMark: Number(question.rubricDocument.score),
      scoreSource: 'document',
      sourceMark: Number(question.rubricDocument.score),
      questionStem: question.rubricDocument.stem,
      evaluationDescription: question.rubricDescription,
      rubricQuality: 'document'
    }));
    totalScore = sumMarks(scoreItems, 'scoreItemFullMark');
    say('▶ 文档评分细则已通过结构校验，跳过本地大模型和平台 AI 描述生成');
    say(`▶ 已生成 ${scoreItems.length} 个完整评分项，题目分值合计 ${totalScore} 分`);
  } else if (p.keepJson) {
    const saved = JSON.parse(fs.readFileSync(path.resolve(p.keepJson), 'utf8'));
    generatedName = saved.name || '';
    scoreItems = saved.scoreItems || [];
    dimensions = saved.dimensions || [];
    gradedScores = saved.gradedScores || [];
    totalScore = saved.totalScore || 0;
    say('▶ 使用已有生成结果:', path.resolve(p.keepJson));
  } else if (p.direct) {
    // ===== 直接解析模式（不调用大模型）=====
    say('▶ 直接解析模式（跳过 LLM）...');
    const items = (type !== 'thesis' && mergedQ.questions.length)
      ? mergedQ.questions.map(q => ({
        scoreItemName: q.no,
        scoreItemFullMark: q.sourceMark != null ? q.sourceMark : extractMark(q.text, defaultScore),
        sourceMark: q.sourceMark,
        questionStem: q.text,
        evaluationDescription: ''
      }))
      : parseDirect(text, type, defaultScore);
    if (type === 'thesis' && scoreMode === 'gradient') {
      say('  ⚠ 梯度评分需要总分与分档，无法直接解析，建议改用"大模型生成"');
      gradedScores = [];
    } else if (type === 'thesis') {
      dimensions = items;
      if (useTotal && dimensions.length) {
        const before = sumMarks(dimensions, 'dimensionFullMark');
        normalizeMarks(dimensions, 'dimensionFullMark', targetTotal);
        totalScore = targetTotal;
        say(`▶ 直接解析出 ${dimensions.length} 个维度，已校准总分 ${before} → ${sumMarks(dimensions, 'dimensionFullMark')}`);
      } else {
        say(`▶ 直接解析出 ${dimensions.length} 个维度`);
      }
      dimensions.slice(0, 3).forEach(d => say(`   [${d.evaluationDimension}] ${d.dimensionFullMark}分`));
    } else {
      if (useTotal) {
        scoreItems = items.map(it => ({ ...it, scoreSource: 'allocated' }));
        const before = sumMarks(scoreItems, 'scoreItemFullMark');
        normalizeMarks(scoreItems, 'scoreItemFullMark', targetTotal);
        totalScore = targetTotal;
        say(`▶ 直接解析出 ${scoreItems.length} 个评分项，已校准总分 ${before} → ${sumMarks(scoreItems, 'scoreItemFullMark')}`);
      } else {
        scoreItems = items.map(it => {
          const sourceMark = it.sourceMark != null ? it.sourceMark : null;
          return {
            ...it,
            scoreItemFullMark: useSource && sourceMark != null ? sourceMark : applyScore(it.scoreItemName, scoreMap, defaultScore),
            scoreSource: useSource && sourceMark != null ? 'document' : (useSource ? 'default' : 'manual')
          };
        });
        say(`▶ 直接解析出 ${scoreItems.length} 个评分项`);
      }
      scoreItems.slice(0, 3).forEach(it => say(`   [${it.scoreItemName}] ${it.scoreItemFullMark}分`));
    }
  } else if (type === 'thesis' && scoreMode === 'gradient') {
    // ===== thesis + 梯度评分 =====
    say('▶ 调用大模型从批阅标准生成梯度分档...');
    const sys = buildGradientSystemPrompt();
    const user = buildGradientUserPrompt(name, text);
    let out = null;
    for (let attempt = 1; attempt <= 2 && !out; attempt++) {
      try {
        out = await callLlmJson([{ role: 'system', content: sys }, { role: 'user', content: user }]);
      } catch (e) {
        say(`  生成失败（第 ${attempt} 次）: ${explainLlmError(e)}`);
        if (/额度不足/.test(explainLlmError(e))) throw new Error(explainLlmError(e));
        if (attempt === 1) await new Promise(r => setTimeout(r, 3000));
      }
    }
    if (!out) throw new Error('梯度分档生成失败，请更换模型后重试');
    gradedScores = Array.isArray(out.gradedScores) ? out.gradedScores : [];
    totalScore = useTotal ? targetTotal : (Number(out.totalScore) || defaultScore);
    generatedName = out.name || '';
    gradedScores.forEach(g => {
      g.gradedName = String(g.gradedName || '').trim();
      g.gradedLabel = String(g.gradedLabel || g.gradedName || '').trim();
      g.gradedRangeMin = Number(g.gradedRangeMin) || 0;
      g.gradedRangeMax = Number(g.gradedRangeMax) || 0;
      g.gradedDescription = String(g.gradedDescription || '').trim();
    });
    // 按区间降序排列（高档在前）
    gradedScores.sort((a, b) => b.gradedRangeMax - a.gradedRangeMax);
    say(`▶ 生成分档 ${gradedScores.length} 个，总分 ${totalScore}`);
    gradedScores.slice(0, 3).forEach(g => say(`   [${g.gradedName}] ${g.gradedRangeMin}-${g.gradedRangeMax}分 | ${(g.gradedDescription || '').substring(0, 40)}...`));
  } else if (type === 'thesis') {
    say('▶ 调用大模型从批阅标准生成维度评分...');
    const sys = buildDimensionSystemPrompt(defaultScore, useTotal ? { totalScore: targetTotal } : {});
    const user = buildDimensionUserPrompt(name, text);
    let out = null;
    for (let attempt = 1; attempt <= 2 && !out; attempt++) {
      try {
        out = await callLlmJson([{ role: 'system', content: sys }, { role: 'user', content: user }]);
      } catch (e) {
        say(`  生成失败（第 ${attempt} 次）: ${explainLlmError(e)}`);
        if (/额度不足/.test(explainLlmError(e))) throw new Error(explainLlmError(e));
        if (attempt === 1) await new Promise(r => setTimeout(r, 3000));
      }
    }
    if (!out) throw new Error('维度生成失败，请更换模型后重试');
    dimensions = Array.isArray(out.dimensions) ? out.dimensions : [];
    generatedName = out.name || '';
    dimensions.forEach(d => {
      d.evaluationDimension = String(d.evaluationDimension || '').trim();
      d.dimensionFullMark = Number(d.dimensionFullMark) || defaultScore;
      d.evaluationDescription = String(d.evaluationDescription || '').trim();
    });
    if (useTotal && dimensions.length) {
      const before = sumMarks(dimensions, 'dimensionFullMark');
      normalizeMarks(dimensions, 'dimensionFullMark', targetTotal);
      totalScore = targetTotal;
      if (before !== targetTotal) say(`▶ 已校准维度总分：${before} → ${targetTotal}`);
    }
    say(`▶ 生成维度 ${dimensions.length} 个`);
    dimensions.slice(0, 3).forEach(d => say(`   [${d.evaluationDimension}] ${d.dimensionFullMark}分 | ${(d.evaluationDescription || '').substring(0, 50)}...`));
  } else {
    const questions = mergedQ.questions.length ? mergedQ.questions : splitQuestions(text);
    const questionByNo = new Map(questions.map(q => [canonicalQuestionNo(q.no), q]));
    say(`▶ 识别到 ${questions.length} 道题: ${questions.map(q => q.no).join(', ')}`);
    if (!questions.length) say('  ⚠ 未能按题号切分（支持 2-1 / 第1题 / 1.），将整篇交给大模型处理');
    if (mergedQ.questions.length && parsedFiles.length > 1) {
      const dual = mergedQ.questions.filter(q => (q.sources || []).length > 1).length;
      if (dual) say(`  其中 ${dual} 题已合并题干与答案材料`);
    }

    if (useTotal && questions.length) {
      say(`▶ 按题目难度分配分值（合计 ${targetTotal}）...`);
      scoreMap = await allocateQuestionScores(questions, targetTotal, model, say, callLlmJson);
      say(`▶ 已分配: ${questions.map(q => `${q.no}=${scoreMap[q.no]}`).join(', ')}`);
      say(`  分配合计: ${Object.values(scoreMap).reduce((a, b) => a + b, 0)} / ${targetTotal}`);
    }

    if (useSource && questions.length) {
      scoreMap = {};
      const unmarked = [];
      questions.forEach(q => {
        if (q.sourceMark != null && !q.markConflict) scoreMap[q.no] = q.sourceMark;
        else {
          scoreMap[q.no] = defaultScore;
          unmarked.push(q.no);
        }
      });
      if (unmarked.length) say(`  ⚠ 源文档未标整题分值：${unmarked.join(', ')}，使用默认 ${defaultScore} 分`);
      const conflicts = questions.filter(q => q.markConflict).map(q => q.no);
      if (conflicts.length) say(`  ⚠ 同题在多个材料中的分值冲突：${conflicts.join(', ')}，使用默认 ${defaultScore} 分`);
    }
    const hasMap = Object.keys(scoreMap).length > 0;
    const scoreRule = hasMap
      ? `必须使用以下分值（不得改动）${useTotal ? `，合计 ${targetTotal}` : ''}：${JSON.stringify(scoreMap)}`
      : (useTotal
        ? `各题分值由你根据题目难度自行决定（正整数，每题≥1），所有评分项分值之和必须恰好等于 ${targetTotal} 分。不要平均分配。`
        : `每题统一 ${defaultScore} 分`);
    const requestedBatch = p.batch ? Number(p.batch) : undefined;
    const fastGeneration = p.fastGeneration !== false
      && (questions.length >= 12 || parsedFiles.some(file => file.extractor === 'ocr'));
    const requestedConcurrency = Number(p.llmConcurrency || p.generationConcurrency);
    const generationConcurrency = fastGeneration
      ? Math.max(1, Math.min(4, Math.round(Number.isFinite(requestedConcurrency) && requestedConcurrency > 0 ? requestedConcurrency : 2)))
      : 1;
    const configuredRubricTimeout = Number(p.rubricTimeoutMs);
    const rubricTimeoutMs = Number.isFinite(configuredRubricTimeout) && configuredRubricTimeout > 0
      ? Math.max(30000, Math.min(300000, Math.round(configuredRubricTimeout)))
      : (fastGeneration ? 45000 : (Number(cfg.llm.timeoutMs) || 300000));
    const sys = buildScoreSystemPrompt(defaultScore, hasMap ? scoreMap : null, useTotal ? { totalScore: targetTotal } : {});
    const rubricTemperature = Number.isFinite(Number(p.rubricTemperature)) ? Number(p.rubricTemperature) : 0.2;
    const jsonHint = 'JSON 字符串值内如需英文双引号请按 JSON 规则转义；公式保留 LaTeX 的 $...$ 或 $$...$$，禁止使用「」或反引号包裹公式。不要 markdown 围栏。';
    const queue = questions.length
      ? buildScoreQuestionQueue(questions, requestedBatch, { fast: fastGeneration })
      : [{ questions: [], label: '全部', text, splits: 0, typeHints: [] }];
    const batchHint = requestedBatch
      ? `每批 ≤${Math.max(1, Math.round(requestedBatch))} 题`
      : (fastGeneration ? '快速模式每批≤3题' : '客观题每批≤4题，主观/计算题每批≤2题');
    if (fastGeneration) {
      say(`▶ 大文档快速生成：${queue.length} 批并发 ${generationConcurrency}，单次请求超时 ${Math.round(rubricTimeoutMs / 1000)} 秒`);
      say('  快速输入上限：每题 3600 字、本批 10500 字（超长材料保留首尾）');
    }
    say(`▶ 调用大模型分批生成评分项（共 ${queue.length} 批，${batchHint}）...`);
    const qualityFailures = new Map();
    const transientFailures = new Set();
    let transientBatchFailureCount = 0;
    const promptExtraText = fastGeneration
      ? compactPromptText(mergedQ.extraText, 6000)
      : mergedQ.extraText;
    let bi = 0;
    const pendingBatches = queue.slice();
    const runBatch = async (b) => {
      const batchNo = ++bi;
      const batchText = buildScoreBatchText(b, fastGeneration);
      say(`  批次 ${batchNo}（${b.label}）...`);
      try {
        const out = await callLlmJson([
          { role: 'system', content: sys },
          { role: 'user', content: buildScoreUserPrompt(name, batchText, b.label, scoreRule, promptExtraText, { questionTypes: b.typeHints }) + '\n' + jsonHint }
        ], { temperature: rubricTemperature, timeoutMs: rubricTimeoutMs });
        const normalized = normalizeGeneratedScoreItems(
          Array.isArray(out && out.scoreItems) ? out.scoreItems : [],
          b.questions,
          questionByNo,
          { scoreMap, useTotal, useSource, defaultScore, repairRubric: fastGeneration }
        );
        if (normalized.dropped) say(`    已忽略 ${normalized.dropped} 条非题目内容（如书写规范/给分说明）`);
        if (normalized.failures.length) {
          say(`    ${normalized.failures.length} 项评分标准未通过结构校验，将逐题修复`);
        }
        say(`    该批生成 ${normalized.kept.length} 项`);
        return { batch: b, out, normalized };
      } catch (e) {
        const friendly = explainLlmError(e);
        const transient = isTransientLlmError(e, friendly);
        say(`    批次失败: ${friendly}`);
        if (/额度不足/.test(friendly)) throw new Error(friendly);
        // 网络/超时类错误拆批没有收益，直接交给后面的保底/单题补偿；
        // 只有疑似 JSON/批量格式问题才拆分，避免请求数量指数膨胀。
        if (!transient && b.questions && b.questions.length > 1 && b.splits < 2) {
          const mid = Math.ceil(b.questions.length / 2);
          const left = b.questions.slice(0, mid);
          const right = b.questions.slice(mid);
          say(`    输出格式异常，拆成 ${left.map(q => q.no).join(',')} 与 ${right.map(q => q.no).join(',')} 重试`);
          return {
            batch: b,
            split: [
              { ...buildScoreQuestionQueue(left, left.length)[0], splits: b.splits + 1 },
              { ...buildScoreQuestionQueue(right, right.length)[0], splits: b.splits + 1 }
            ]
          };
        }
        say(`    ⚠ 本批失败，${fastGeneration && transient ? '网络/超时题目直接转入保底' : '转入单题补偿'}`);
        return { batch: b, failed: true, transient };
      }
    };
    while (pendingBatches.length) {
      const wave = pendingBatches.splice(0, generationConcurrency);
      const outcomes = await mapWithConcurrency(wave, generationConcurrency, runBatch);
      outcomes.forEach(result => {
        if (result.split) pendingBatches.push(...result.split);
        if (result.transient && result.batch && Array.isArray(result.batch.questions)) {
          transientBatchFailureCount += 1;
          result.batch.questions.forEach(q => transientFailures.add(canonicalQuestionNo(q.no)));
        }
        if (!result.normalized) return;
        if (!generatedName && result.out && result.out.name) generatedName = result.out.name;
        result.normalized.failures.forEach(failure => {
          if (failure.no) qualityFailures.set(failure.no, failure.errors);
        });
        scoreItems = scoreItems.concat(result.normalized.kept);
      });
      // 网关不可用时，继续等待每一批只会把整单拖到超时。快速路径连续
      // 两批出现网络/超时后，剩余题目直接走本地保底，用户可立即拿到草稿。
      if (fastGeneration && transientBatchFailureCount >= 2 && pendingBatches.length) {
        const skipped = pendingBatches.splice(0);
        skipped.forEach(batch => (batch.questions || []).forEach(q => {
          transientFailures.add(canonicalQuestionNo(q.no));
        }));
        say(`▶ 连续 ${transientBatchFailureCount} 批网络/超时，剩余 ${skipped.length} 批停止等待网关，直接使用本地保底`);
      }
    }
    if (questions.length) {
      const questionOrder = new Map(questions.map((q, index) => [canonicalQuestionNo(q.no), index]));
      scoreItems.sort((a, b) => (questionOrder.get(canonicalQuestionNo(a.scoreItemName)) ?? Number.MAX_SAFE_INTEGER)
        - (questionOrder.get(canonicalQuestionNo(b.scoreItemName)) ?? Number.MAX_SAFE_INTEGER));
      const got = new Set(scoreItems.map(it => canonicalQuestionNo(it.scoreItemName)));
      const retryQuestions = questions.filter(q => !got.has(canonicalQuestionNo(q.no)) || qualityFailures.has(q.no));
      if (retryQuestions.length) {
        const directFallbackQuestions = fastGeneration
          ? retryQuestions.filter(q => transientFailures.has(canonicalQuestionNo(q.no)))
          : [];
        const repairQuestions = retryQuestions.filter(q => !directFallbackQuestions.includes(q));
        if (directFallbackQuestions.length) {
          say(`▶ 网络/超时题目跳过重复请求，直接使用保底: ${directFallbackQuestions.map(q => q.no).join(', ')}`);
        }
        if (repairQuestions.length) say(`▶ 逐题修复评分标准: ${repairQuestions.map(q => q.no).join(', ')}`);
        const repairOne = async (q) => {
          let repaired = null;
          let lastErrors = qualityFailures.get(q.no) || [];
          const maxAttempts = fastGeneration ? 1 : 2;
          for (let attempt = 1; attempt <= maxAttempts && !repaired; attempt += 1) {
            try {
              const userPrompt = lastErrors.length
                ? buildScoreRepairUserPrompt(name, compactPromptText(q.text, fastGeneration ? 5000 : Infinity), q.no, scoreRule, promptExtraText, lastErrors, { questionType: classifyQuestionType(q.text || '').label })
                : buildScoreUserPrompt(name, compactPromptText(q.text, fastGeneration ? 5000 : Infinity), q.no, scoreRule, promptExtraText, { questionTypes: [`${q.no}：${classifyQuestionType(q.text || '').label}`] });
              const out = await callLlmJson([
                { role: 'system', content: sys },
                { role: 'user', content: userPrompt + '\n' + jsonHint }
              ], { temperature: rubricTemperature, timeoutMs: rubricTimeoutMs });
              const normalized = normalizeGeneratedScoreItems(
                Array.isArray(out.scoreItems) ? out.scoreItems : [],
                [q],
                questionByNo,
                { scoreMap, useTotal, useSource, defaultScore, repairRubric: fastGeneration }
              );
              const match = normalized.kept.find(it => canonicalQuestionNo(it.scoreItemName) === canonicalQuestionNo(q.no));
              if (match) {
                repaired = match;
                return { q, item: match, attempt };
              } else {
                lastErrors = normalized.failures.flatMap(f => f.errors || []);
                if (!lastErrors.length) lastErrors = ['模型未返回可用的评分标准'];
              }
            } catch (e) {
              const friendly = explainLlmError(e);
              lastErrors = [friendly];
              say(`    ⚠ ${q.no} 第${attempt}次修复失败: ${friendly}`);
              if (/额度不足/.test(friendly)) break;
            }
          }
          return { q, item: null, errors: lastErrors };
        };
        const repairs = await mapWithConcurrency(repairQuestions, fastGeneration ? generationConcurrency : 1, repairOne);
        directFallbackQuestions.forEach(q => repairs.push({ q, item: null, errors: ['网络或网关超时'] }));
        repairs.forEach(({ q, item, attempt, errors }) => {
          const no = canonicalQuestionNo(q.no);
          scoreItems = scoreItems.filter(it => canonicalQuestionNo(it.scoreItemName) !== no);
          if (item) {
            qualityFailures.delete(no);
            scoreItems.push(item);
            say(`    ${attempt > 1 ? '修复' : '补得'} ${no}`);
            return;
          }
          if (fastGeneration) {
            const fallback = buildFallbackScoreItem(q, { scoreMap, useTotal, useSource, defaultScore });
            if (fallback) {
              scoreItems.push(fallback);
              qualityFailures.delete(no);
              say(`    ⚠ ${no} 模型未返回，已使用本地保底评分模板（建议抽查）`);
              return;
            }
          }
          say(`    ⚠ ${no} 仍未生成合格评分标准${errors && errors.length ? `：${errors[0]}` : ''}`);
        });
      }
      scoreItems = dedupeScoreItems(scoreItems);
      const still = questions.filter(q => !scoreItems.some(it => canonicalQuestionNo(it.scoreItemName) === canonicalQuestionNo(q.no)));
      if (still.length) {
        throw new Error(`有 ${still.length} 题生成失败（${still.map(q => q.no).join(', ')}），未写入平台，请重试`);
      }
    }
    if (useTotal && scoreItems.length) {
      const before = sumMarks(scoreItems, 'scoreItemFullMark');
      normalizeMarks(scoreItems, 'scoreItemFullMark', targetTotal);
      totalScore = targetTotal;
      const after = sumMarks(scoreItems, 'scoreItemFullMark');
      if (before !== after) say(`▶ 已校准总分：${before} → ${after}（目标 ${targetTotal}）`);
      else say(`▶ 总分: ${after}`);
    }
  }

  if (!p.keepJson) {
    if (type === 'thesis' && scoreMode === 'gradient') {
      if (!gradedScores.length) throw new Error('未生成梯度分档，请更换模型后重试');
    } else if (type === 'thesis') {
      if (!dimensions.length) throw new Error('未生成任何评分维度，请检查文档或更换模型后重试');
    } else if (!scoreItems.length) {
      throw new Error('未生成任何评分项。请确认文档含题目编号，或更换大模型后重试（若提示额度不足请换模型）。');
    }
  }

  // DOCX 图片先上传到平台资源服务，再把返回的 HTTPS 地址写入题干 HTML。
  // llm-only 明确不触网，只保留 imageRefs 审计信息，避免输出不可用的本地路径。
  let imageUpload = { map: {}, uploaded: 0, total: 0, bytes: 0 };
  const docxAssets = parsedFiles.flatMap(file => Array.isArray(file.assets) ? file.assets : []);
  if (type !== 'thesis' && docxAssets.length && mode !== 'llm-only') {
    say(`▶ 上传题干图片 ${docxAssets.length} 张（EMF/WMF 将先转换为 PNG）...`);
    const uploadImages = typeof p.uploadImageAssets === 'function' ? p.uploadImageAssets : uploadImageAssets;
    imageUpload = await uploadImages(docxAssets, {
      cookieFile,
      jwtFile,
      folderId: urlInfo.libraryId,
      courseId: urlInfo.courseId,
      term: p.term ? Number(p.term) : 20271,
      onProgress: (done, total) => say(`  图片上传进度: ${done}/${total}`)
    });
    say(`▶ 图片上传完成：${imageUpload.uploaded}/${imageUpload.total} 张，${Math.round(imageUpload.bytes / 1024)}KB`);
  }

  if (type !== 'thesis' && scoreItems.length) {
    applySourceRichStems(scoreItems, mergedQ.questions, imageUpload.map, {
      useRich: mode !== 'llm-only',
      allowUnresolved: mode === 'llm-only',
      stemFromRich: !documentRubric
    });
    assignScoreItemNames(scoreItems, mergedQ.questions, p.namePolicy || p.scoreItemNamePolicy || (documentRubric ? 'heading' : 'ordinal'));
  }

  const cleanName = (n) => String(n || '').replace(/[（(]\d{1,2}-\d{1,2}\s*[~～\-至到]+\s*\d{1,2}-\d{1,2}[）)]/g, '').replace(/\s+$/, '').trim();
  const generatedNameCandidate = cleanName(generatedName);
  fillName = String(fillName || '').trim()
    || (generatedNameCandidate && !isTempUploadName(generatedNameCandidate) ? generatedNameCandidate : '')
    || stripDisplayExtension(name);
  say(`▶ 批阅名称: ${fillName}`);
  if (type === 'thesis' && scoreMode === 'gradient') {
    say(`▶ 梯度分档数量: ${gradedScores.length}，总分: ${totalScore}`);
  } else if (type === 'thesis') {
    if (!totalScore) totalScore = sumMarks(dimensions, 'dimensionFullMark');
    say(`▶ 维度数量: ${dimensions.length}，总分: ${totalScore}`);
  } else {
    if (!totalScore) totalScore = sumMarks(scoreItems, 'scoreItemFullMark');
    say(`▶ 评分项数量: ${scoreItems.length}，总分: ${totalScore}`);
  }

  const documentTitle = extractDocumentTitle(parsedFiles[0] && parsedFiles[0].text);
  const requestedDescription = String(p.description || '').trim();
  const defaultDescription = buildDefaultReviewDescription({
    sourceName: name,
    documentTitle,
    questionCount: mergedQ.questions.length,
    totalScore,
    contentMode
  });
  const fillDescription = requestedDescription || defaultDescription;
  // 编辑已有草稿时，没有明确传入描述就保留平台原值；新建和显式描述才写回。
  const descriptionForWrite = editMode && !requestedDescription ? '' : fillDescription;
  if (descriptionForWrite) say(`▶ 批阅描述: ${descriptionForWrite.substring(0, 120)}${descriptionForWrite.length > 120 ? '...' : ''}`);

  // 完整模式/文档直注模式同时生成一份可下载的 Markdown 评分细则。
  // 评分项写入平台前会移除 rubricData 审计字段，避免内部结构进入正式配置。
  let rubricMarkdown = '';
  let rubricMarkdownFileName = '';
  if (type === 'paper' && !questionsOnly && scoreItems.length) {
    const rubricTitle = generatedNameCandidate || fillName || extractDocumentTitle(parsedFiles[0] && parsedFiles[0].text) || '课后习题评分细则';
    const globalRules = (mergedQ.rubricDocuments || [])
      .map(doc => doc.globalRules)
      .filter(Boolean)
      .join('\n');
    rubricMarkdown = renderRubricMarkdown(scoreItems, mergedQ.questions, {
      title: rubricTitle,
      documentTitle,
      globalRules
    });
    rubricMarkdownFileName = markdownFileName(rubricTitle);
    if (rubricMarkdown) say(`▶ 已生成 Markdown 评分细则：${rubricMarkdownFileName}`);
  }
  scoreItems.forEach(item => { if (item && item.rubricData) delete item.rubricData; });

  // 内部审计字段不写入平台；题干中的 img src 已在上面替换为 HTTPS 资源地址。
  const platformScoreItems = scoreItems.map(({
    sourceMark,
    scoreSource,
    sourceNo,
    questionType,
    questionTypeLabel,
    imageRefs,
    rubric,
    rubricQuality,
    rubricWarnings,
    ...item
  }) => item);
  const payload = type === 'thesis'
    ? (scoreMode === 'gradient' ? { name: fillName, gradedScores, totalScore, sourceFile: name, description: descriptionForWrite } : { name: fillName, dimensions, totalScore, sourceFile: name, description: descriptionForWrite })
    : { name: fillName, scoreItems, totalScore, sourceFile: name, description: descriptionForWrite };
  payload.scorePolicy = scorePolicy;
  payload.contentMode = contentMode;
  if (rubricMarkdown) {
    payload.rubricMarkdown = rubricMarkdown;
    payload.rubricMarkdownFileName = rubricMarkdownFileName;
  }
  payload.parseSummary = {
    contentMode,
    questionCount: mergedQ.questions.length,
    questionNumbers: mergedQ.questions.map(q => q.no),
    sourceMarks: mergedQ.questions
      .filter(q => q.sourceMark != null && !q.markConflict)
      .map(q => ({ no: q.no, mark: q.sourceMark })),
    unmarkedQuestions: mergedQ.questions.filter(q => q.sourceMark == null || q.markConflict).map(q => q.no),
    media: parsedFiles.map(f => ({
      name: f.name,
      mediaCount: Number(f.mediaCount || 0),
      imageCount: Number(f.imageCount || 0),
      richBlockCount: Array.isArray(f.richBlocks) ? f.richBlocks.length : 0,
      warnings: Array.isArray(f.warnings) ? f.warnings.slice(0, 10) : []
    })),
    imageUpload: {
      total: imageUpload.total,
      uploaded: imageUpload.uploaded,
      bytes: imageUpload.bytes
    },
    rubricSource: type === 'thesis' ? null : (documentRubric ? 'document' : (questionsOnly ? 'none' : 'model')),
    rubricQuality: type === 'thesis' || p.keepJson || questionsOnly
      ? null
      : (documentRubric
        ? {
          source: 'document',
          structured: scoreItems.length,
          warnings: 0,
          questionCount: scoreItems.length,
          documents: (mergedQ.rubricDocuments || []).map(doc => ({ name: doc.name, questionCount: doc.questionCount }))
        }
        : summarizeRubricQuality(scoreItems)),
    scoreItemNamePolicy: type === 'thesis' ? null : (normalizeQuestionNamePolicy(p.namePolicy || p.scoreItemNamePolicy || (documentRubric ? 'heading' : 'ordinal')))
  };
  if (p.out) {
    fs.writeFileSync(path.resolve(p.out), JSON.stringify(payload, null, 2), 'utf8');
    say('▶ 生成结果已保存到', path.resolve(p.out));
  }

  if (mode === 'llm-only') {
    say('\n✅ 生成完成（未操作网页）。');
    return { ...payload, type, log, mode };
  }

  let instanceNid = '';
  if (mode === 'api') {
    const defaultCfg = type === 'thesis' ? 'businessConfigThesisDefault.json' : 'businessConfigDefault.json';
    const businessConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', defaultCfg), 'utf8'));
    if (type === 'thesis') {
      if (scoreMode === 'gradient') {
        businessConfig.compositionGradingConfig.dimensionScore.isOpen = false;
        businessConfig.compositionGradingConfig.dimensionScore.dimensionScores = [];
        businessConfig.compositionGradingConfig.gradedScore.isOpen = true;
        businessConfig.compositionGradingConfig.gradedScore.gradedScores = gradedScores;
        if (totalScore) businessConfig.compositionGradingConfig.gradedScore.totalScore = totalScore;
      } else {
        businessConfig.compositionGradingConfig.dimensionScore.isOpen = true;
        businessConfig.compositionGradingConfig.dimensionScore.dimensionScores = dimensions;
        businessConfig.compositionGradingConfig.gradedScore.isOpen = false;
      }
    } else {
      businessConfig.compositionGradingConfig.scoreItem.isOpen = true;
      businessConfig.compositionGradingConfig.scoreItem.scoreItems = platformScoreItems;
    }
    if (editMode) {
      // ===== 编辑模式：更新已有草稿 =====
      say(`▶ API 模式（编辑）：更新已有草稿 ${urlInfo.instanceNid} ...`);
      const update = typeof p.updateAgent === 'function' ? p.updateAgent : updateAgent;
      const result = await update({
        cookieFile,
        jwtFile,
        instanceNid: urlInfo.instanceNid,
        instanceName: fillName,
        ...(descriptionForWrite ? { desc: descriptionForWrite } : {}),
        businessConfig,
        courseId: urlInfo.courseId,
        term: p.term ? Number(p.term) : 20271
      });
      instanceNid = result.instanceNid;
      say('✅ 更新成功');
      say('  agentInstanceNid:', instanceNid);
      say('  （已更新评分配置；批阅描述保留原值）');
      return { ...payload, type, log, mode, instanceNid, editMode: true };
    }
    say(`▶ API 模式：创建 ${type === 'thesis' ? '论文/报告' : '题卷'} Agent（草稿，不发布）...`);
    const create = typeof p.createAgent === 'function' ? p.createAgent : createAgent;
    const result = await create({
      url: p.url,
      cookieFile,
      jwtFile,
      instanceName: fillName,
      desc: fillDescription,
      businessConfig,
      aiDesc: !questionsOnly && !documentRubric && p.aiDesc !== false,
      term: p.term ? Number(p.term) : 20271
    });
    instanceNid = result.instanceNid;
    say('✅ 创建成功');
    say('  agentInstanceNid:', instanceNid);
    if (result.desc) say('  批阅描述（AI生成）:', result.desc.substring(0, 80) + '...');
    say('  （草稿 isPublish=0，未发布）');
    return { ...payload, type, log, mode, instanceNid, desc: result.desc || fillDescription, description: result.desc || fillDescription };
  }

  // 浏览器模式
  const browserFill = type === 'thesis'
    ? (scoreMode === 'gradient' ? { name: fillName, description: descriptionForWrite, gradedScores, totalScore } : { name: fillName, description: descriptionForWrite, dimensions })
    : { name: fillName, description: descriptionForWrite, scoreItems: platformScoreItems };
  say(`▶ 浏览器模式：打开页面并填写${type === 'thesis' ? (scoreMode === 'gradient' ? '梯度评分' : '维度评分') : '逐项评分'}...`);
  const result = await fillForm({
    url: p.url,
    cookieFile,
    fill: browserFill,
    attachFile: p.attachFile ? path.resolve(p.attachFile) : undefined,
    actions: p.actions || [],
    clickSave: p.dryRun ? false : true,
    aiGenerate: !questionsOnly && !documentRubric && p.aiGenerate !== false,
    browserCfg: cfg.browser
  });
  say('✅ 填写完成');
  say('  最终 URL:', result.url);
  result.inputs.forEach(i => say(' ', JSON.stringify(i)));
  return { ...payload, type, log, mode, browserResult: result };
}

module.exports = {
  runInject, inferType, parseScoreMap, splitQuestions, splitRichQuestions, applyScore, precheckUrl, parseDirect,
  resolveScorePolicy, normalizeMarks, allocateByLength, mergeQuestionsFromParsed,
  isInstructionBlock, stripTrailingInstructions, extractSourceMark,
  validateQuestionSet, canonicalQuestionNo, classifyQuestionType,
  normalizeQuestionNamePolicy, normalizeInjectionContentMode, assignScoreItemNames, trimRichBlocksToStem,
  stripDisplayExtension, extractDocumentTitle, buildDefaultReviewDescription,
  buildScoreQuestionQueue, mapWithConcurrency, isTransientLlmError,
  compactPromptText, buildScoreBatchText,
  extractQuestionStemOnly, buildQuestionOnlyScoreItems,
  buildFallbackScoreItem, normalizeGeneratedScoreItem, normalizeGeneratedScoreItems,
  mergeRubricDocuments, applySourceRichStems
};
