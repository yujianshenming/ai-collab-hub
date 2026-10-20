// rubricQuality.js — 评分标准的结构校验与平台文本格式化
'use strict';

const OBJECTIVE_TYPES = new Set(['choice', 'fill']);

/**
 * 旧版提示词要求模型用「」包裹公式，导致这些符号被原样写入平台。
 * 只恢复具有明显数学特征的片段，普通中文引号（如「注意事项」）保持不变。
 */
function looksLikeMathExpression(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 240 || text.includes('$')) return false;
  const hanCount = (text.match(/[\u3400-\u9fff]/gu) || []).length;
  if (hanCount / Math.max(1, text.length) > 0.35) return false;
  // 题号/章节编号中的连字符和斜线不是公式。
  if (/^\d+\s*[-/]\s*\d+$/u.test(text)) return false;
  if (/\\[A-Za-z]+|[{}_^]/u.test(text)) return true;
  if (/[=<>≤≥≠≈∈∉⊂⊆⊃⊇∪∩∞∑∏√±×÷→←↔∫∂∇∆]/u.test(text)) return true;
  if (/(?:^|\s)(?:lim|sup|inf|max|min|sin|cos|tan|cot|log|ln|exp)\b/i.test(text)) return true;
  if (/^[A-Za-zα-ωΑ-Ω][A-Za-z0-9α-ωΑ-Ω]*\s*\([^()]{0,100}\)$/u.test(text)) return true;
  return /(?:^|[\s(])(?:[A-Za-zα-ωΑ-Ω]\d?|\d+)\s*[+\-−*/]\s*(?:[A-Za-zα-ωΑ-Ω]\d?|\d+)(?=$|[\s),.;])/u.test(text);
}

/** 把历史模型结果中的数学角引号恢复为平台可解析的 LaTeX 定界符。 */
function restoreLegacyMathDelimiters(value) {
  return String(value == null ? '' : value).replace(/「([^「」\r\n]{1,240})」/gu, (whole, inner) => {
    const expression = String(inner || '').trim();
    // 兼容模型已经输出 LaTeX、但仍额外套了一层角引号的结果。
    if (/^\${1,2}[\s\S]+\${1,2}$/u.test(expression)) return expression;
    return looksLikeMathExpression(expression) ? `$${expression}$` : whole;
  });
}

function cleanText(value) {
  return restoreLegacyMathDelimiters(String(value == null ? '' : value).replace(/\s+/g, ' ').trim());
}

function normalizeType(value) {
  const type = cleanText(value).toLowerCase();
  return ['choice', 'fill', 'short', 'calc', 'other'].includes(type) ? type : 'other';
}

function normalizeList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(cleanText).filter(Boolean);
}

function normalizeDeductionPoints(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (item && typeof item === 'object') {
      const label = cleanText(item.label || item.name || item.error || item.type);
      const points = normalizePoints(item.points || item.deduction || item.score);
      const criterion = cleanText(item.criterion || item.description || item.when || item.rule);
      const base = label || criterion;
      if (!base) return '';
      if (points && !/扣\s*\d+(?:\.\d+)?\s*分/.test(base)) {
        return `${base}（扣${points}分）${criterion && criterion !== base ? `：${criterion}` : ''}`.trim();
      }
      return base;
    }
    return cleanText(item);
  }).filter(Boolean);
}

function normalizePoints(value) {
  const points = Number(value);
  if (!Number.isFinite(points) || points <= 0) return 0;
  return Math.round(points * 100) / 100;
}

function normalizeRubricDraft(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const steps = Array.isArray(source.steps)
    ? source.steps.map((step, index) => {
      const item = step && typeof step === 'object' ? step : {};
      return {
        label: cleanText(item.label || item.name || `采分点${index + 1}`),
        points: normalizePoints(item.points),
        criterion: cleanText(item.criterion || item.give || item.description),
        partialCredit: cleanText(item.partialCredit || item.partial || item.incomplete),
        commonErrors: cleanText(item.commonErrors || item.errors || item.deduct)
      };
    })
    : [];
  const cap = source.resultOnlyCap == null || source.resultOnlyCap === ''
    ? null
    : normalizePoints(source.resultOnlyCap);
  return {
    scoringMode: cleanText(source.scoringMode || source.mode || ''),
    answer: restoreLegacyMathDelimiters(String(source.answer || source.standardAnswer || '').trim()),
    steps,
    rules: normalizeList(source.rules || source.boundaries || source.scoringRules),
    resultOnlyCap: cap,
    zeroConditions: normalizeList(source.zeroConditions || source.zeroRules),
    deductionPoints: normalizeDeductionPoints(source.deductionPoints || source.deductions || source.deductPoints),
    reviewNotes: cleanText(source.reviewNotes || source.reviewNote || source.notes)
  };
}

/**
 * 对模型已经给出答案/采分点、但分值或模式轻微不规范的结果做一次确定性修补。
 * 严格校验函数仍保持原行为；只有调用方显式传 repair=true 时才启用，避免
 * 把真正缺少内容的模型输出伪装成合格结果。
 */
function repairStructuredRubric(raw, fullMark, type = 'other') {
  const rubric = normalizeRubricDraft(raw);
  const mark = Number(fullMark);
  const kind = normalizeType(type);
  if (!Number.isFinite(mark) || mark <= 0 || !rubric.answer || !rubric.steps.length) return null;

  const steps = rubric.steps
    .filter(step => step && step.label)
    .map(step => ({
      ...step,
      criterion: step.criterion || `完成“${step.label}”且结论与标准答案一致。`
    }));
  if (!steps.length) return null;

  if (OBJECTIVE_TYPES.has(kind)) {
    const criteria = steps.map(step => step.criterion).filter(Boolean).join('；');
    rubric.scoringMode = 'exact';
    rubric.steps = [{
      ...steps[0],
      points: mark,
      criterion: criteria || '最终答案与标准答案一致。'
    }];
    rubric.resultOnlyCap = null;
    return rubric;
  }

  // 计算题的“过程至少两个采分点”仍是质量底线；缺少过程内容时交给
  // 后续单题修复/保底模板，不在这里编造具体步骤。
  if (kind === 'calc' && mark >= 4 && steps.length < 2) return null;

  rubric.scoringMode = 'partial';
  const weights = steps.map(step => step.points > 0 ? step.points : 1);
  const totalWeight = weights.reduce((sum, value) => sum + value, 0) || steps.length;
  let remaining = mark;
  rubric.steps = steps.map((step, index) => {
    if (index === steps.length - 1) {
      return { ...step, points: Math.round(remaining * 100) / 100 };
    }
    const minForRest = 0.01 * (steps.length - index - 1);
    const proportional = mark * (weights[index] / totalWeight);
    const value = Math.min(
      Math.max(0.01, remaining - minForRest),
      Math.max(0.01, Math.round(proportional * 100) / 100)
    );
    remaining = Math.round((remaining - value) * 100) / 100;
    return { ...step, points: value };
  });
  return rubric.steps.every(step => step.points > 0) ? rubric : null;
}

function validateStructuredRubric(raw, fullMark, type = 'other') {
  const rubric = normalizeRubricDraft(raw);
  const mark = Number(fullMark);
  const kind = normalizeType(type);
  const errors = [];
  const warnings = [];

  if (!Number.isFinite(mark) || mark <= 0) errors.push('题目满分不是正数');
  if (!rubric.answer) errors.push('缺少标准答案');
  if (!rubric.steps.length) errors.push('缺少结构化采分点');

  let total = 0;
  rubric.steps.forEach((step, index) => {
    if (!step.points) errors.push(`第${index + 1}个采分点分值无效`);
    if (!step.criterion) errors.push(`第${index + 1}个采分点缺少给分条件`);
    total += step.points;
  });
  if (Number.isFinite(mark) && Math.abs(total - mark) > 0.001) {
    errors.push(`采分点合计 ${total} 分，不等于本题满分 ${mark} 分`);
  }

  if (OBJECTIVE_TYPES.has(kind)) {
    if (rubric.scoringMode !== 'exact') {
      errors.push('客观题必须使用 exact 评分模式');
    }
    if (rubric.steps.length !== 1 || rubric.steps[0]?.points !== mark) {
      errors.push('客观题只能有一个合计本题满分的最终答案采分点');
    }
    if (rubric.resultOnlyCap != null) warnings.push('客观题不需要设置只写结果上限，已忽略');
  } else if (kind === 'calc' && mark >= 4 && rubric.steps.length < 2) {
    errors.push('计算题至少需要拆成两个过程采分点');
  } else if (rubric.scoringMode !== 'partial') {
    errors.push('主观题和计算题必须使用 partial 评分模式');
  }

  if (rubric.resultOnlyCap != null && rubric.resultOnlyCap > mark) {
    errors.push('只写结果上限不能超过本题满分');
  }
  if (kind === 'calc' && mark >= 5 && !rubric.rules.length) {
    warnings.push('计算题未提供评分边界规则');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    rubric,
    total,
    type: kind
  };
}

function formatStructuredRubric(raw, fullMark, type = 'other') {
  const result = validateStructuredRubric(raw, fullMark, type);
  const rubric = result.rubric;
  // 平台文本采用与可下载 Markdown 一致的四段结构；“参考答案”括号内
  // 保留“标准答案”别名，兼容旧版外部脚本和历史草稿的关键词校验。
  const lines = ['【参考答案】（【标准答案】）', rubric.answer, '【评分细则】', '【得分点】'];

  rubric.steps.forEach((step, index) => {
    let line = `${index + 1}. ${step.label}（${step.points}分）：${step.criterion}`;
    if (step.partialCredit) line += ` 部分分：${step.partialCredit}`;
    if (step.commonErrors) line += ` 常见错误：${step.commonErrors}`;
    lines.push(line);
  });
  if (rubric.deductionPoints.length) {
    lines.push('【扣分点】');
    rubric.deductionPoints.forEach((point, index) => lines.push(`${index + 1}. ${point}`));
  }
  const reviewNotes = [];
  if (rubric.reviewNotes) reviewNotes.push(rubric.reviewNotes);
  if (rubric.rules.length) {
    reviewNotes.push(`评分边界：${rubric.rules.join('；')}`);
  }
  if (rubric.resultOnlyCap != null) {
    reviewNotes.push(`只写最终结果且没有有效过程，最多得${rubric.resultOnlyCap}分。`);
  }
  if (rubric.zeroConditions.length) {
    reviewNotes.push(`0分条件：${rubric.zeroConditions.join('；')}`);
  }
  if (reviewNotes.length) lines.push('【批阅说明】', ...reviewNotes);
  return lines.join('\n').trim();
}

function normalizeLegacyDescription(description) {
  let text = restoreLegacyMathDelimiters(String(description || '').trim());
  if (!text) return '';
  // 兼容人工样例常用的“参考答案”标题，但平台统一使用“标准答案”。
  text = text.replace(/^【参考答案】/u, '【标准答案】');
  return text;
}

function validateLegacyDescription(description) {
  const text = normalizeLegacyDescription(description);
  const errors = [];
  if (!text) errors.push('缺少评分标准文本');
  if (!/【标准答案】/.test(text)) errors.push('缺少【标准答案】段落');
  if (!/【评分细则】/.test(text)) errors.push('缺少【评分细则】段落');
  if (text.length > 5000) errors.push('评分标准超过5000字');
  return { ok: errors.length === 0, errors, text };
}

/**
 * 校验一个模型评分项，并在存在结构化 rubric 时生成平台文本。
 * 旧版模型只返回 evaluationDescription 时保留兼容通路，状态会标记为 legacy。
 */
function validateAndFormatScoreItem(item, options = {}) {
  const target = item && typeof item === 'object' ? item : {};
  const fullMark = Number(options.fullMark != null ? options.fullMark : target.scoreItemFullMark);
  const type = normalizeType(options.type || target.questionType);
  if (target.rubric && typeof target.rubric === 'object') {
    let result = validateStructuredRubric(target.rubric, fullMark, type);
    if (!result.ok && options.repair === true) {
      const repaired = repairStructuredRubric(target.rubric, fullMark, type);
      if (repaired) {
        const repairedResult = validateStructuredRubric(repaired, fullMark, type);
        if (repairedResult.ok) {
          target.rubric = repaired;
          result = {
            ...repairedResult,
            warnings: [...(repairedResult.warnings || []), '已自动平衡采分点分值，请抽查生成结果']
          };
        }
      }
    }
    if (!result.ok) return { ...result, status: 'structured' };
    const description = formatStructuredRubric(result.rubric, fullMark, type);
    if (description.length > 5000) {
      return {
        ...result,
        ok: false,
        status: 'structured',
        errors: [...result.errors, '格式化后的评分标准超过5000字']
      };
    }
    target.evaluationDescription = description;
    // 供本地 Markdown 复用渲染；写入平台前由 core 统一移除该审计字段。
    target.rubricData = result.rubric;
    delete target.rubric;
    return { ...result, status: 'structured', description };
  }

  const legacy = validateLegacyDescription(target.evaluationDescription);
  if (legacy.ok) {
    target.evaluationDescription = legacy.text;
    return {
      ok: true,
      status: 'legacy',
      errors: [],
      warnings: ['模型未返回结构化 rubric，沿用兼容文本'],
      total: null,
      type,
      description: legacy.text
    };
  }
  return { ok: false, status: 'legacy', errors: legacy.errors, warnings: [], type, description: legacy.text };
}

function summarizeRubricQuality(items) {
  const summary = { total: 0, structured: 0, legacy: 0, failed: 0, warnings: 0 };
  (items || []).forEach(item => {
    summary.total += 1;
    if (item?.rubricQuality === 'structured') summary.structured += 1;
    else if (item?.rubricQuality === 'legacy') summary.legacy += 1;
    if (Array.isArray(item?.rubricWarnings) && item.rubricWarnings.length) summary.warnings += item.rubricWarnings.length;
    if (item?.rubricQuality === 'failed') summary.failed += 1;
  });
  return summary;
}

module.exports = {
  OBJECTIVE_TYPES,
  restoreLegacyMathDelimiters,
  normalizeRubricDraft,
  repairStructuredRubric,
  validateStructuredRubric,
  formatStructuredRubric,
  validateLegacyDescription,
  validateAndFormatScoreItem,
  summarizeRubricQuality
};
