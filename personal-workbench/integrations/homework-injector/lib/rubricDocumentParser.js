// rubricDocumentParser.js — 直接解析“题目 + 评分细则”文档
//
// 该模块只做确定性的文档结构解析和校验，不执行文档中的任何指令，
// 也不调用大模型。解析结果供题卷的 document-rubric 模式直接写入平台。

const SECTION_KEYS = ['题目', '参考答案', '得分点', '扣分点', '批阅说明'];

const LABEL_ALIASES = new Map([
  ['题目', '题目'], ['题干', '题目'], ['原题', '题目'],
  ['参考答案', '参考答案'], ['标准答案', '参考答案'], ['答案', '参考答案'],
  ['得分点', '得分点'], ['评分点', '得分点'], ['给分点', '得分点'], ['采分点', '得分点'],
  ['扣分点', '扣分点'], ['扣分标准', '扣分点'], ['失分点', '扣分点'],
  ['批阅说明', '批阅说明'], ['评阅说明', '批阅说明'],
  ['评分说明', '批阅说明'], ['阅卷说明', '批阅说明']
]);

const LABEL_RE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?\s*(题目|题干|原题|参考答案|标准答案|答案|得分点|评分点|给分点|采分点|扣分点|扣分标准|失分点|批阅说明|评阅说明|评分说明|阅卷说明)(?:\s*[（(][^）)\r\n]{0,50}[）)])?\s*(?:\*\*|__)?\s*[：:]\s*(.*)$/u;
const POINT_SCORE_RE = /[（(]\s*(?:得|计|共)?\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/u;
const TRAILING_POINT_SCORE_RE = /(?:^|[：:，,；;])\s*(?:得|计|共)?\s*(\d+(?:\.\d+)?)\s*分\s*$/u;
const MARKDOWN_HEADING_RE = /^\s*#{1,6}\s+/u;

const CHINESE_DIGITS = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9
};
const CHINESE_UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10000, 萬: 10000, 亿: 100000000 };

function cleanInline(value) {
  return String(value || '')
    .replace(/\*\*(.*?)\*\*/gu, '$1')
    .replace(/__(.*?)__/gu, '$1')
    .trim();
}

function cleanLine(value) {
  return cleanInline(value).replace(/^[-*+]\s+/u, '').trim();
}

function chineseNumberToNumber(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  let total = 0;
  let section = 0;
  let number = 0;
  let seen = false;
  for (const ch of raw) {
    if (CHINESE_DIGITS[ch] != null) {
      number = CHINESE_DIGITS[ch];
      seen = true;
      continue;
    }
    const unit = CHINESE_UNITS[ch];
    if (!unit) return null;
    seen = true;
    if (unit >= 10000) {
      section += number;
      total += (section || 1) * unit;
      section = 0;
      number = 0;
    } else {
      section += (number || 1) * unit;
      number = 0;
    }
  }
  return seen ? total + section + number : null;
}

function canonicalNumber(value) {
  return String(value || '')
    .replace(/[‐‑–—−－]/gu, '-')
    .replace(/\s+/gu, '')
    .replace(/，/gu, ',');
}

function parseHeadingPrefix(value) {
  let prefix = cleanInline(value)
    .replace(/^题目\s*/u, '')
    .replace(/^评分(?:细则|标准)\s*/u, '')
    .trim();

  // OCR/纯文本导出可能把章节题号连接符识别为“一”、中点或全角点。
  let match = prefix.match(/^第\s*(\d{1,3})\s*[-‐‑–—−－一·．。•⋅]\s*(\d{1,3})\s*题(?:\s*[：:]\s*(.*))?$/u);
  if (match) {
    const no = canonicalNumber(`${match[1]}-${match[2]}`);
    return { no, name: `第${no}题${match[3] ? `：${cleanLine(match[3])}` : ''}`, kind: 'question' };
  }

  match = prefix.match(/^第\s*(\d{1,3}(?:\s*[-‐‑–—−－]\s*\d{1,3})?)\s*题(?:\s*[：:]\s*(.*))?$/u);
  if (match) {
    const no = canonicalNumber(match[1]);
    return { no, name: `第${no}题${match[2] ? `：${cleanLine(match[2])}` : ''}`, kind: 'question' };
  }

  match = prefix.match(/^第\s*([零〇一二两三四五六七八九十百千万萬亿\d]+)\s*大题(?:\s*[：:]\s*(.*))?$/u);
  if (match) {
    const number = chineseNumberToNumber(match[1]);
    if (number == null) return null;
    const suffix = match[2] ? `：${cleanLine(match[2])}` : '';
    return { no: String(number), name: `第${cleanInline(match[1])}大题${suffix}`, kind: 'major' };
  }

  // 兼容少量纯文本导出的“10-1题（10分）”标题，但不把普通列表项当成题目。
  match = prefix.match(/^(\d{1,3})\s*[-‐‑–—−－一·．。•⋅]\s*(\d{1,3})\s*题$/u);
  if (match) {
    const no = canonicalNumber(`${match[1]}-${match[2]}`);
    return { no, name: `第${no}题`, kind: 'question' };
  }
  match = prefix.match(/^(\d{1,3}(?:\s*[-‐‑–—−－]\s*\d{1,3})?)\s*题$/u);
  if (match) {
    const no = canonicalNumber(match[1]);
    return { no, name: `第${no}题`, kind: 'question' };
  }
  return null;
}

function parseHeadingLine(line) {
  const raw = String(line || '');
  const markdown = MARKDOWN_HEADING_RE.test(raw);
  const clean = cleanInline(raw).replace(/^\s*#{1,6}\s+/u, '').trim();
  if (!clean) return null;

  // 标准格式为“标题（N分）”；同时兼容 Word/纯文本导出的“标题 N分”。
  const bracketScore = clean.match(/(?:（|\()\s*(\d+(?:\.\d+)?)\s*分\s*(?:）|\))\s*$/u);
  const scoreMatch = bracketScore || clean.match(/\s+(\d+(?:\.\d+)?)\s*分\s*$/u);
  if (!scoreMatch) return null;
  const prefix = clean.slice(0, scoreMatch.index).replace(/[：:]\s*$/u, '').trim();
  const parsed = parseHeadingPrefix(prefix);
  // 文档作者常用“单选题”“计算题第1题”这类自由标题，只要是带分值的二级及以下
  // Markdown 标题就当一道题，题号由 findQuestionHeadings 按出现顺序补。
  // 一级标题排除在外：core.js 的 extractDocumentTitle 把它当文档标题。
  if (!parsed) {
    // 文档作者常用“单选题”“计算题第1题”这类自由标题，这里按标题收下，题号由
    // findQuestionHeadings 按出现顺序补。Markdown 图标不能当判据：走 fileParser 的
    // markdown 链路时井号已被剥掉，所以用下面的结构特征区分标题和正文行：
    // 只收“（N分）”括号形式（排除“全卷 100 分”这类叙述）、非列表项（排除得分点）、
    // 不带句末标点且标题文字不过长。一级标题排除在外：它是文档标题。
    if (!bracketScore) return null;
    if (markdown && /^\s*#\s+/u.test(raw)) return null;
    if (/^\s*(?:[-*+•]|\d{1,3}\s*[.、）)])\s+/u.test(raw.replace(/^\s*#{1,6}\s+/u, ''))) return null;
    if (/^\s*>/u.test(raw)) return null;
    if (!prefix || prefix.length > 30) return null;
    if (/[。！？；,;!?]/u.test(prefix)) return null;
    return { no: null, name: prefix, kind: 'free', score: Number(scoreMatch[1]), markdown, raw };
  }
  return {
    ...parsed,
    score: Number(scoreMatch[1]),
    markdown,
    raw
  };
}

function findQuestionHeadings(text) {
  const source = String(text || '').replace(/\r\n?/gu, '\n');
  const lines = source.split('\n');
  const collected = [];
  let offset = 0;
  lines.forEach((line, index) => {
    const parsed = parseHeadingLine(line);
    if (parsed) {
      collected.push({ ...parsed, index, start: offset, end: offset + line.length });
    }
    offset += line.length + 1;
  });

  // 自由标题没有题号，按出现顺序从 1 开始补，并跳过显式题号已占用的号，
  // 否则会在 parseRubricDocument 里触发“题号重复”。
  const takenNos = new Set(collected.filter(item => item.no).map(item => item.no));
  let nextNo = 1;
  const headings = collected.map(item => {
    if (item.no) return item;
    while (takenNos.has(String(nextNo))) nextNo += 1;
    const no = String(nextNo);
    takenNos.add(no);
    nextNo += 1;
    return { ...item, no };
  });
  return { source, lines, headings };
}

function parseLabel(line) {
  const match = String(line || '').match(LABEL_RE);
  if (!match) return null;
  return { key: LABEL_ALIASES.get(match[1]), trailing: cleanLine(match[2]) };
}

function normalizeSection(lines) {
  const cleaned = (lines || [])
    .map(line => cleanLine(line))
    .filter(line => !/^[-*_]{3,}\s*$/u.test(line));
  while (cleaned.length && !cleaned[0]) cleaned.shift();
  while (cleaned.length && !cleaned[cleaned.length - 1]) cleaned.pop();
  return cleaned.join('\n').replace(/\n{3,}/gu, '\n\n').trim();
}

function parsePointLines(lines) {
  const points = [];
  for (const raw of lines || []) {
    const line = String(raw || '').trim();
    if (!line) continue;
    const startsPoint = /^[-*+]\s+/u.test(line) || /^\d+\s*[.、．)]\s*/u.test(line);
    const cleaned = cleanLine(line);
    if (!cleaned) continue;
    if (startsPoint || !points.length) points.push(cleaned);
    else points[points.length - 1] = `${points[points.length - 1]} ${cleaned}`;
  }
  return points;
}

function extractPointScore(value) {
  const text = String(value || '');
  const bracket = text.match(POINT_SCORE_RE);
  if (bracket) return Number(bracket[1]);
  const trailing = text.match(TRAILING_POINT_SCORE_RE);
  return trailing ? Number(trailing[1]) : null;
}

function extractDeclaredTotal(text) {
  const matches = [];
  const re = /(?:全卷|总分|合计|总计)\s*(?:为|共|是|[:：=])?\s*(\d+(?:\.\d+)?)\s*分/gu;
  let match;
  while ((match = re.exec(String(text || ''))) !== null) matches.push({ kind: match[0].match(/^(全卷|总分|合计|总计)/u)?.[1], value: Number(match[1]) });
  if (!matches.length) return null;
  // 文档可能先列分题型小计，再给出全卷总分；全卷声明优先，否则取最后一个总计声明。
  return (matches.find(item => item.kind === '全卷') || matches[matches.length - 1]).value;
}

function extractGlobalRules(source, firstHeadingStart) {
  const before = String(source || '').slice(0, firstHeadingStart == null ? String(source || '').length : firstHeadingStart);
  const lines = before.replace(/\r\n?/gu, '\n').split('\n');
  const markerIndex = lines.findIndex(line => /格式说明|评分总则|通用评分|评分原则|批阅总则|总则/u.test(cleanLine(line)));
  if (markerIndex < 0) return '';
  return normalizeSection(lines.slice(markerIndex));
}

function makeParseError(message, details = {}) {
  const error = new Error(message);
  error.code = 'RUBRIC_DOCUMENT_INVALID';
  error.details = details;
  return error;
}

function parseQuestionBody(source, heading, nextHeading) {
  const start = heading.end + (source[heading.end] === '\n' ? 1 : 0);
  const end = nextHeading ? nextHeading.start : source.length;
  const block = source.slice(start, end);
  const sections = Object.fromEntries(SECTION_KEYS.map(key => [key, []]));
  let current = '题目';
  for (const line of block.split('\n')) {
    const label = parseLabel(line);
    if (label) {
      current = label.key;
      if (label.trailing) sections[current].push(label.trailing);
      continue;
    }
    if (/^\s*[-*_]{3,}\s*$/u.test(line)) continue;
    // 题目之后的非题目 Markdown 标题（例如“本章分值汇总”）不应被吞进上一题。
    if (MARKDOWN_HEADING_RE.test(line)) break;
    if (line.trim()) sections[current].push(line.trim());
    else if (sections[current].length) sections[current].push('');
  }

  const stem = normalizeSection(sections['题目']);
  const answer = normalizeSection(sections['参考答案']);
  const scoringPoints = parsePointLines(sections['得分点']);
  const deductionPoints = parsePointLines(sections['扣分点']);
  const notes = normalizeSection(sections['批阅说明']);
  if (!stem) throw makeParseError(`${heading.name}缺少题目内容。`, { no: heading.no, field: '题目' });
  if (!answer) throw makeParseError(`${heading.name}缺少参考答案。`, { no: heading.no, field: '参考答案' });
  if (!scoringPoints.length) throw makeParseError(`${heading.name}缺少得分点。`, { no: heading.no, field: '得分点' });

  const pointScores = scoringPoints.map(extractPointScore);
  const missingPointScore = pointScores.findIndex(score => score == null || score <= 0);
  if (missingPointScore >= 0) {
    throw makeParseError(`${heading.name}第${missingPointScore + 1}个得分点缺少有效分值。`, {
      no: heading.no,
      field: '得分点',
      pointIndex: missingPointScore + 1
    });
  }
  const pointTotal = pointScores.reduce((sum, score) => sum + score, 0);
  if (Math.abs(pointTotal - heading.score) > 1e-6) {
    throw makeParseError(`${heading.name}得分点合计${pointTotal}分，与题目${heading.score}分不一致。`, {
      no: heading.no,
      field: '得分点',
      pointTotal,
      score: heading.score
    });
  }
  return {
    no: heading.no,
    name: heading.name,
    score: heading.score,
    stem,
    answer,
    scoringPoints,
    scoringPointScores: pointScores,
    pointTotal,
    deductionPoints,
    notes,
    sourceHeading: heading.raw
  };
}

function formatRubricDescription(question, options = {}) {
  const q = question || {};
  const parts = [];
  const globalRules = cleanLine(options.globalRules || '');
  if (globalRules) parts.push(`【通用评分规则】\n${globalRules}`);
  if (q.answer) parts.push(`【参考答案】\n${q.answer}`);
  if (q.scoringPoints && q.scoringPoints.length) {
    parts.push(`【得分点】\n${q.scoringPoints.map(point => `- ${point}`).join('\n')}`);
  }
  if (q.deductionPoints && q.deductionPoints.length) {
    parts.push(`【扣分点】\n${q.deductionPoints.map(point => `- ${point}`).join('\n')}`);
  }
  if (q.notes) parts.push(`【批阅说明】\n${q.notes}`);
  return parts.join('\n\n').trim();
}

function parseRubricDocument(text, options = {}) {
  const { source, headings } = findQuestionHeadings(text);
  if (!headings.length) {
    throw makeParseError('未找到评分细则题目标题；每道题需要一个带分值的标题，如“### 单选题（20分）”“### 计算题第1题（12分）”或“第1题（10分）”。');
  }

  const seen = new Set();
  const questions = headings.map((heading, index) => {
    if (seen.has(heading.no)) throw makeParseError(`题号重复：${heading.no}。`, { no: heading.no });
    seen.add(heading.no);
    return parseQuestionBody(source, heading, headings[index + 1]);
  });

  const calculatedTotal = questions.reduce((sum, question) => sum + question.score, 0);
  const declaredTotal = extractDeclaredTotal(source);
  if (declaredTotal != null && Math.abs(declaredTotal - calculatedTotal) > 1e-6) {
    throw makeParseError(`文档声明总分${declaredTotal}分，但逐题合计为${calculatedTotal}分。`, {
      declaredTotal,
      calculatedTotal
    });
  }

  const globalRules = extractGlobalRules(source, headings[0].start);
  const maxQuestionLength = Math.max(...questions.map(question => question.stem.length));
  const descriptions = questions.map(question => formatRubricDescription(question, { globalRules }));
  const maxRubricLength = Math.max(...descriptions.map(description => description.length));
  const maxQuestionChars = Number(options.maxQuestionChars) > 0 ? Number(options.maxQuestionChars) : 10000;
  const maxRubricChars = Number(options.maxRubricChars) > 0 ? Number(options.maxRubricChars) : 5000;
  if (maxQuestionLength > maxQuestionChars) {
    const question = questions.find(item => item.stem.length > maxQuestionChars);
    throw makeParseError(`${question.name}题目内容超过${maxQuestionChars}字。`, { no: question.no, field: '题目' });
  }
  if (maxRubricLength > maxRubricChars) {
    const question = questions.find((item, index) => descriptions[index].length > maxRubricChars);
    throw makeParseError(`${question.name}评分细则超过${maxRubricChars}字。`, { no: question.no, field: '评分细则' });
  }

  return {
    questions,
    globalRules,
    declaredTotal,
    calculatedTotal,
    maxQuestionLength,
    maxRubricLength,
    formatRubricDescription
  };
}

module.exports = {
  parseRubricDocument,
  formatRubricDescription,
  extractPointScore,
  extractDeclaredTotal,
  parseHeadingLine
};
