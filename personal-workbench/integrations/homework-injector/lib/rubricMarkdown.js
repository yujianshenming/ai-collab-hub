// rubricMarkdown.js — 将逐题评分项渲染为可复用的评分细则 Markdown
'use strict';

const DEFAULT_GLOBAL_RULES = '每题按得分点给分；过程正确而结果笔误时保留相应过程分；等价公式、合理过程和承接前一步错误的方法可给相应分值；同一错误在本题内不重复扣分；完全无内容或完全跑题按 0 分处理。';

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\r\n?/gu, '\n').trim();
}

function oneLine(value) {
  return cleanText(value).replace(/\n+/gu, ' ').replace(/^#+\s*/u, '').trim();
}

function canonicalNo(value) {
  const raw = oneLine(value).replace(/\s+/gu, '');
  const match = raw.match(/^第(\d{1,3}(?:[-‐‑–—−－]\d{1,3})?)题$/u)
    || raw.match(/^(\d{1,3}(?:[-‐‑–—−－]\d{1,3})?)[.、．]?$/u);
  return match ? match[1].replace(/[‐‑–—−－]/gu, '-') : raw;
}

function stripHtml(value) {
  return cleanText(value)
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .trim();
}

function stripSourceHeader(value) {
  return stripHtml(value)
    .replace(/^---\s*来自《[^\n]+》\s*---\s*/u, '')
    .replace(/^题目\s*[:：]\s*/u, '')
    .trim();
}

function safeTitle(value, fallback = '课后习题评分细则') {
  const title = oneLine(value).replace(/[\\/:*?"<>|]/gu, ' ').replace(/\s{2,}/gu, ' ').trim();
  return title || fallback;
}

function formatMark(value) {
  const mark = Number(value);
  if (!Number.isFinite(mark) || mark <= 0) return '';
  return Number.isInteger(mark) ? String(mark) : String(Math.round(mark * 100) / 100);
}

function normalizeList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (item && typeof item === 'object') {
      const label = oneLine(item.label || item.name || item.error || item.type);
      const points = formatMark(item.points || item.deduction || item.score);
      const description = cleanText(item.description || item.criterion || item.when || item.rule);
      const prefix = label || description;
      if (points && prefix && !/扣\s*\d+(?:\.\d+)?\s*分/u.test(prefix)) {
        return `${prefix}（扣${points}分）${description && description !== prefix ? `：${description}` : ''}`.trim();
      }
      return cleanText(prefix || description);
    }
    return cleanText(item);
  }).filter(Boolean);
}

function sectionFromDescription(description, headings) {
  const source = cleanText(description);
  if (!source) return '';
  for (const heading of headings) {
    const escaped = String(heading).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const match = source.match(new RegExp(`(?:^|\\n)【${escaped}】[^\\n]*\\n([\\s\\S]*?)(?=\\n【|$)`, 'u'));
    if (match && cleanText(match[1])) return cleanText(match[1]);
  }
  return '';
}

function asStepLines(rubric, description) {
  const steps = Array.isArray(rubric?.steps) ? rubric.steps : [];
  if (steps.length) {
    return steps.map((step, index) => {
      const label = oneLine(step?.label || step?.name || `采分点${index + 1}`);
      const points = formatMark(step?.points);
      const criterion = cleanText(step?.criterion || step?.description || step?.give);
      const partial = cleanText(step?.partialCredit || step?.partial);
      const errors = cleanText(step?.commonErrors || step?.errors || step?.deduct);
      let text = `${label}${points ? `（${points}分）` : ''}${criterion ? `：${criterion}` : ''}`;
      if (partial) text += ` 部分分：${partial}`;
      if (errors) text += ` 常见错误：${errors}`;
      return text.trim();
    }).filter(Boolean);
  }
  const section = sectionFromDescription(description, ['得分点', '评分细则']);
  return section.split('\n').map(line => line.replace(/^[-*+]\s+/u, '').trim()).filter(Boolean);
}

function asDeductionLines(rubric, description) {
  const direct = normalizeList(rubric?.deductionPoints);
  if (direct.length) return direct;
  const section = sectionFromDescription(description, ['扣分点', '失分点', '扣分标准']);
  return section.split('\n').map(line => line.replace(/^[-*+]\s+/u, '').trim()).filter(Boolean);
}

function asReviewNotes(rubric, description) {
  const notes = cleanText(rubric?.reviewNotes || rubric?.notes || rubric?.reviewNote);
  if (notes) return notes;
  const section = sectionFromDescription(description, ['批阅说明', '评阅说明', '评分说明', '阅卷说明']);
  if (section) return section;
  const extras = [];
  if (Array.isArray(rubric?.rules) && rubric.rules.length) extras.push(`评分边界：${rubric.rules.join('；')}`);
  if (rubric?.resultOnlyCap != null) extras.push(`只写最终结果且无有效过程，最多得${formatMark(rubric.resultOnlyCap)}分。`);
  if (Array.isArray(rubric?.zeroConditions) && rubric.zeroConditions.length) extras.push(`0分条件：${rubric.zeroConditions.join('；')}`);
  return extras.join('\n');
}

function getQuestionStem(question, item) {
  // 文档直注模式以文档原文为准：richStemText 由富文本块切出，评分细则文档里会被小题编号截短。
  const source = question?.rubricDocument?.stem || question?.richStemText || question?.text || item?.questionStem || '';
  return stripSourceHeader(source);
}

function stemFirstLineRepeatsTitle(stem, title) {
  // 导出时 `**题目**：` 行写的是标题，而题干原文第一行常常也是同一句标题。
  // 两处都写出去，导出的 md 再注入一次就会多出一行标题，往返就不闭环了。
  const normalize = value => String(value || '').replace(/[*_`]/gu, '').replace(/\s+/gu, '').trim();
  const firstLine = String(stem || '').split('\n').map(line => line.trim()).filter(Boolean)[0];
  const key = normalize(firstLine);
  const titleKey = normalize(title);
  // 标题常带“第一大题：”这类前缀，题干里重复的那行往往没有；比对时把前缀也剥一次。
  const titleKeyNoLabel = titleKey.replace(/^[^：:]{0,12}[：:]/u, '');
  return Boolean(key) && (key === titleKey || key === titleKeyNoLabel);
}

function getQuestionTitle(question, item, no) {
  const raw = oneLine(question?.questionTitle || question?.title || question?.rubricDocument?.name || '');
  if (raw && raw !== `第${no}题` && raw !== `第${no}题：`) return raw;
  return `第${no}题`;
}

function renderQuestion(item, question, index) {
  const no = canonicalNo(question?.no || item?.sourceNo || item?.scoreItemName || String(index + 1)) || String(index + 1);
  const mark = formatMark(item?.scoreItemFullMark ?? question?.sourceMark ?? question?.rubricDocument?.score) || '0';
  const description = item?.evaluationDescription || question?.rubricDescription || '';
  const rubric = item?.rubricData || item?.rubric || {};
  const answer = cleanText(rubric.answer || question?.rubricDocument?.answer || sectionFromDescription(description, ['参考答案', '标准答案']));
  const steps = asStepLines(rubric, description);
  const deductions = rubric?.deductionPoints?.length
    ? asDeductionLines(rubric, description)
    : (question?.rubricDocument ? normalizeList(question.rubricDocument.deductionPoints) : asDeductionLines(rubric, description));
  const notes = cleanText(rubric.reviewNotes || question?.rubricDocument?.notes || asReviewNotes(rubric, description));
  const title = getQuestionTitle(question, item, no);
  const rawStem = getQuestionStem(question, item);
  // 题干首行与标题重复时去掉那一行，使导出的 md 再注入一次仍得到同一份题干。
  const stemLines = String(rawStem || '').split('\n');
  const firstIndex = stemLines.findIndex(line => line.trim());
  const stem = stemFirstLineRepeatsTitle(rawStem, title)
    ? stemLines.slice(firstIndex + 1).join('\n').replace(/^\s*\n/u, '')
    : rawStem;
  const lines = [
    `### ${question?.rubricDocument?.name || `第${no}题`}（${mark}分）`,
    '',
    `**题目**：${title}`,
    stem,
    '',
    '**参考答案**：',
    answer || '请以题目原文中的标准解析为准。',
    '',
    '**得分点**：',
    ...(steps.length ? steps.map(line => `- ${line}`) : ['- 按题目要求给出正确答案（' + mark + '分）']),
    '',
    '**扣分点**：',
    ...(deductions.length ? deductions.map(line => `- ${line}`) : ['- 结果、单位或关键过程缺失时，按对应得分点扣分。']),
    '',
    '**批阅说明**：',
    notes || '等价公式、合理过程和同义表述可按对应得分点给分；同一错误不重复扣分。'
  ];
  return lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim();
}

/**
 * 将内部评分项和源题目渲染为样例同款 Markdown。该输出只用于下载/复核，
 * 平台仍接收每题独立的 evaluationDescription。
 */
function renderRubricMarkdown(scoreItems, questions, options = {}) {
  const items = Array.isArray(scoreItems) ? scoreItems : [];
  const source = Array.isArray(questions) ? questions : [];
  if (!items.length && !source.length) return '';
  const itemByNo = new Map(items.map(item => [canonicalNo(item?.sourceNo || item?.scoreItemName), item]));
  const rows = source.length
    ? source.map((question, index) => ({ question, item: itemByNo.get(canonicalNo(question?.no)) || items[index] || {} }))
    : items.map((item, index) => ({ question: null, item, index }));
  const validRows = rows.filter(row => row.item || row.question);
  const numbers = validRows.map((row, index) => canonicalNo(row.question?.no || row.item?.sourceNo || row.item?.scoreItemName || String(index + 1))).filter(Boolean);
  const marks = validRows.map(row => Number(row.item?.scoreItemFullMark ?? row.question?.sourceMark ?? row.question?.rubricDocument?.score)).filter(mark => Number.isFinite(mark) && mark > 0);
  const total = marks.reduce((sum, mark) => sum + mark, 0);
  const first = numbers[0] || '1';
  const last = numbers[numbers.length - 1] || first;
  const sameMark = marks.length === validRows.length && marks.every(mark => mark === marks[0]);
  const markSummary = sameMark
    ? `每题 ${formatMark(marks[0])} 分`
    : `共${validRows.length}题`;
  const title = safeTitle(options.title || options.documentTitle, '课后习题评分细则');
  let rules = cleanText(options.globalRules || DEFAULT_GLOBAL_RULES)
    .replace(/^格式说明\s*[:：]\s*/u, '')
    .replace(/^#+\s*/u, '')
    .trim();
  if (!rules) rules = DEFAULT_GLOBAL_RULES;
  const lines = [
    `# ${title}`,
    '',
    `习题 ${first}～${last}　${markSummary}　全卷 ${formatMark(total)} 分`,
    '',
    `格式说明：${rules}`,
    '',
    '---',
    ''
  ];
  validRows.forEach((row, index) => {
    if (index) lines.push('', '---', '');
    lines.push(renderQuestion(row.item || {}, row.question || {}, index));
  });
  return lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim() + '\n';
}

function markdownFileName(value) {
  const title = safeTitle(value, '课后习题评分细则');
  const base = title.endsWith('.md') ? title.slice(0, -3) : title;
  return `${/评分细则$/u.test(base) ? base : `${base}评分细则`}.md`;
}

module.exports = {
  DEFAULT_GLOBAL_RULES,
  renderRubricMarkdown,
  markdownFileName,
  canonicalNo,
  stripHtml
};
