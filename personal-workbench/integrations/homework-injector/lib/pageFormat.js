// pageFormat.js — 目标网页的表单格式定义 + 生成 LLM 提示词
// 针对 Polymas 题卷创建页（CreatePaperAgent，/resource/paper/create）
// 题卷类型（exam_paper）核心填写目标：批阅配置 → 逐项评分（scoreItems）
// 评分标准由本工具先结构化生成并校验，平台 AI 生成按钮仍可作为浏览器模式的补充。

const PAGE = {
  name: 'polymas-paper-create',
  title: 'Polymas 题卷创建页（试卷/题卷 Agent 配置）',
  url: 'https://hike-teaching-center.polymas.com/agent-course-full/{businessId}/resource/paper/create?agentId={agentId}&libraryId={libraryId}&createUser=1&isCreate=1&from=library&agentCode=exam_paper&businessType=course&businessId={businessId}',
  fields: [
    {
      key: 'name',
      label: '批阅名称',
      type: 'text',
      maxLength: 50,
      placeholder: '建议使用与批阅内容相关的名称',
      required: true,
      note: '该名称会在使用时展示给用户，应简洁明确地概括这份试卷/作业的内容。'
    },
    {
      key: 'scoreItems',
      label: '逐项评分（批阅配置 → 结构化评分标准）',
      type: 'array',
      item: {
        scoreItemName: '评分项名称（生成阶段先用源题号，如 2-1；写入时由工具统一命名）',
        scoreItemFullMark: '分值（数字）',
        questionStem: '题干（≤10000 字）',
        evaluationDescription: '评分标准细则（≤5000 字）'
      },
      required: true,
      note: '题卷类型填「逐项评分」：把源文档中的每道题转为一个评分项。'
    }
  ],
  actions: ['AI生成（按名称自动生成描述）', '保存（保存草稿）', '上线（发布）']
};

/**
 * 构建"评分项生成"的 system prompt。
 * @param {number} defaultScore 每题默认分值
 * @param {object} [scoreMap] 可选：按题号指定分值 { "2-1": 10, ... }
 */
function buildScoreSystemPrompt(defaultScore = 10, scoreMap = null, opts = {}) {
  const hasMap = scoreMap && Object.keys(scoreMap).length;
  let scoreRule;
  if (hasMap) {
    scoreRule = `必须严格使用以下分值（不得改动）${opts.totalScore ? `，合计 ${opts.totalScore} 分` : ''}（未列出的题号用 ${defaultScore} 分）：\n${Object.entries(scoreMap).map(([k, v]) => `${k}: ${v} 分`).join('\n')}`;
  } else if (opts.totalScore) {
    scoreRule = `各题分值由你根据题目难度、步骤数、计算量自行决定（正整数，每题至少 1 分）。所有评分项分值之和必须恰好等于 ${opts.totalScore} 分。不要平均分配，难题/综合题/多问分题多分，简单判断/填空少分。`;
  } else {
    scoreRule = `本题集每题统一 ${defaultScore} 分。`;
  }
  return `你是"作业注入器"的评分项生成引擎。你的任务：读取用户上传的课后习题/作业文档内容，将其中每一道题转换为一个"逐项评分"评分项，输出 JSON。

目标场景：Polymas AI 教学中心"题卷"Agent 的【批阅配置 → 逐项评分（结构化评分标准）】。平台按评分项对答卷逐项批阅打分后得到总分。

评分项字段（必须严格按此格式）：
1. "scoreItemName" —— 生成阶段先用源题号，如 "2-1"、"2-2"（字符串）。写入平台前工具会统一改成「第N题」或「选择题1/简答题1/计算题1」，不要自行改题号。
2. "scoreItemFullMark" —— 分值（数字）。${scoreRule}
3. "questionStem" —— 题干，题目的完整文字描述（含已知条件与问题，≤10000 字）。只写题目，不要写答案。
4. "evaluationDescription" —— 评分标准（≤5000 字），必须且只能由下面两段组成，用换行分隔，不要省略任何一段：

【标准答案】
写出该题完整标准解答：关键思路、主要公式、中间关键结果、最终答案（含单位）。有小问则按 (1)(2)(3) 分问作答。若材料中已给参考答案，必须忠实采用并写完整，不得只写结论；若未给答案，则根据题意自行给出完整可批阅的标准解。

【评分细则】
按老师平时批改作业的方式写，必须能给出中间分，禁止两级分化（要么满分要么零分）。
硬性要求：
- 各条分值之和必须恰好等于本题 scoreItemFullMark
- 过程分明显大于结果分（建议过程约 60%～80%，最终结果约 20%～40%）。方法对、结果错：只扣结果分，过程分照给
- 每一步独立给分：公式对、代入错、计算错、单位漏，分别扣该步对应的小分，不得因一处错误整题归零
- 后续步骤若方法正确，即使沿用了前面的错误中间值，仍给方法分（错值不重复惩罚）
- 常见错误只写“扣几分/该步扣几分”，禁止写“本问不得分”“整题零分”。只有完全空白或完全跑题才 0 分
- 细则要让中等学生做对关键步骤、结果有小失误时，能拿到大约一半到八成的分，分数呈中间多、两头少
- 多问按小问拆分；每问内部再拆成：思路/公式、关键中间量、最终结果
- 用老师口吻写清：对在哪里给分、错在哪里扣分
示例格式：
【标准答案】
(1) 对 m1、m2 整体受力分析，细线张力 T=(m1+m2)(g+a)。
(2) 剪断瞬间弹簧弹力不突变，对 m1、m2 分别列牛顿第二定律，得 a1=...，a2=...。
【评分细则】
(1) 共4分：受力分析思路正确给2分；写出 T=(m1+m2)(g+a) 再给2分。漏掉重力或加速度只扣1分，公式对数字错扣1分。
(2) 共6分：指出剪断瞬间弹簧弹力不突变给2分；对 m1、m2 分别列牛顿第二定律给2分；两个加速度结果正确各1分。弹力突变判断错扣2分，方程列对但结果算错只扣结果分，前面用错的 T 代入后方法仍正确则方法分照给。
完全空白或完全不相关作答才给 0 分。不得因一处概念错误把整题打成 0 分。

要求：
- 逐题转换：文档中每一道真正的题目对应一个评分项，编号连续，不要遗漏、不要合并。
- 严禁把非题目内容做成评分项，也禁止写入 questionStem。包括但不限于：书写规范性要求、卷面整洁/格式规范、过程完整性要求、注意事项、考生须知、考试说明、考核要求、姓名/学号/班级等封面信息。
- 题型标题加给分说明也不是题目。例如「综合应用题（书写规范与过程完整性）：在完成第1题和第2题的基础上，要求计算过程完整……结果按各组成部分正确程度评定。」应忽略，不要单独生成评分项；相关要求可并入第1题、第2题的【评分细则】，不要另开一条题干。
- 材料可能来自多个文档（题目 + 答案/参考解答）。questionStem 只写题目本身，禁止把参考答案写入题干。
- evaluationDescription 必须同时包含【标准答案】和【评分细则】两段，禁止只写得分点摘要，禁止压缩成一两句话。
- 评分细则必须像老师批改：可给中间分、过程分与结果分分开、常见错误只扣对应小分。严禁“对了满分、错了零分”。
- 若提供了答案，标准答案必须依据该答案展开；评分细则必须能对照标准答案逐步给分。
- questionStem 忠实还原题目，不要改写题意；数学公式保留源文档的 LaTeX，行内使用 $...$、独立公式使用 $$...$$，禁止用「」或反引号包裹公式。文档中的「[文档图片：…]」仅是生成阶段的图片提示，工具会在写入平台前换回真实图片，不要把占位符当成题目文字扩写。
- JSON 的字段名照常使用双引号；字符串值内部如需英文双引号，必须按 JSON 规则转义，不要为了避免转义而全局替换成「」；不要输出 markdown 围栏；不要尾逗号。
- 只输出一个 JSON 对象：{"name": "<批阅名称，简洁概括本题集，如：大学物理第二章课后习题>", "scoreItems": [{"scoreItemName":"2-1","scoreItemFullMark":10,"questionStem":"...","evaluationDescription":"..."}, ...]}，不要输出其他文字。`;
}

/**
 * 生成"分批生成"的 user prompt（每批若干道题）。
 */
function buildScoreAllocSystemPrompt(totalScore) {
  return `你是评分分配引擎。根据每道题的题型、步骤数、计算量和难度，为每题分配正整数分值。
硬性约束：
- 每题至少 1 分
- 所有题目分值之和必须恰好等于 ${totalScore}
- 难题/综合题/多问分题多分，判断题/填空/简单计算少分
- 不要平均分配，除非题目难度确实接近
只输出 JSON：{"scores":[{"no":"8-1","score":4}, ...]}，不要输出其他文字。`;
}

function buildScoreAllocUserPrompt(questions, totalScore) {
  const list = (questions || []).map(q => {
    const stem = String(q.text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    return `${q.no}：${stem}`;
  }).join('\n');
  return `共 ${questions.length} 道题，总分必须为 ${totalScore} 分。请按题目难度分配整数分值。

${list}

输出 {"scores":[...]}，题号必须与上面完全一致，不要遗漏。`;
}

function buildScoreUserPrompt(sourceName, batchText, batchLabel, scoreRule, extraText) {
  const extra = extraText
    ? `\n\n补充材料（可能含总答案或评分说明，请按题号对应使用，不要把答案写入题干）：\n${extraText}\n`
    : '';
  return `文档《${sourceName}》，请将其中属于 ${batchLabel} 的题目转换为评分项。材料中可能同时包含题目与答案。
不要把“书写规范性要求、过程完整性、卷面要求、注意事项、封面信息、题型给分说明”等非题目内容转成评分项。例如「综合应用题（书写规范与过程完整性）：……结果按各组成部分正确程度评定」不是题干。

${scoreRule}

evaluationDescription 必须按以下结构写（这是硬性格式，两段都要有，不能简写）：
【标准答案】
（完整解答，含公式、关键中间结果、最终答案）
【评分细则】
（按老师批改作业来写：过程分大于结果分；方法对结果错只扣结果分；常见错误只扣对应小分，禁止“本问不得分/整题零分”；各条分值之和 = 该题满分。分数应能拉开中间档，而不是两级分化。）

文档片段：
${batchText}
${extra}
  输出该批所有题目的评分项 JSON（{"name": "...", "scoreItems": [...]}）。`;
}

// 新版评分标准提示：模型先返回 rubric 结构，程序再负责分值校验和平台文本格式化。
function buildRubricTypeInstruction() {
  return `题型评分模板（必须按题目实际类型选择）：
- choice/fill（选择题、填空题）：scoringMode 使用 exact；正确最终答案得本题满分，错误、多选、未答或含糊得 0 分，不强行拆过程分。
- short（简答、定义、说明）：把概念拆成相互独立的采分点；等价术语和同义表述可得分；遗漏或概念混淆只扣对应采分点。
- calc（计算、证明、综合应用）：按建模/公式、列式或推导、代入/中间量、最终结果或物理判断拆分；保留等价方法、参考方向、单位、承接错误不重复扣分和只写结果上限。
- 多小问：在 steps 的 label 中标明（1）（2）（3），每问独立计分，合计必须等于该题满分。`;
}

function buildScoreRuleText(defaultScore, scoreMap, opts = {}) {
  const hasMap = scoreMap && Object.keys(scoreMap).length;
  if (hasMap) {
    return `必须严格使用以下分值（不得改动）${opts.totalScore ? `，合计 ${opts.totalScore} 分` : ''}（未列出的题号用 ${defaultScore} 分）：\n${Object.entries(scoreMap).map(([k, v]) => `${k}: ${v} 分`).join('\n')}`;
  }
  if (opts.totalScore) return `各题分值由你根据题型、步骤数和计算量决定（正整数，每题至少1分），所有评分项分值之和必须恰好等于 ${opts.totalScore} 分。`;
  return `本题集每题统一 ${defaultScore} 分。`;
}

function buildScoreSystemPromptV2(defaultScore = 10, scoreMap = null, opts = {}) {
  const scoreRule = buildScoreRuleText(defaultScore, scoreMap, opts);
  return `你是“作业注入器”的评分标准生成引擎，目标是生成 Polymas 题卷 Agent 的逐项评分 JSON。

${scoreRule}

每个 scoreItems 元素必须包含：
1. scoreItemName：源题号字符串，如“2-1”，不要自行改成展示名称。
2. scoreItemFullMark：数字，必须使用上面的分值。
3. questionStem：完整题目（含已知条件、图示说明和问题），只写题目，不写答案。
4. rubric：结构化评分标准对象：
   - scoringMode：choice/fill 用 exact，其余用 partial；
   - answer：完整标准答案，包含公式、关键中间结果、最终结果和单位；
   - steps：数组，每项包含 label、points、criterion，可选 partialCredit、commonErrors；points 必须为正数，合计恰好等于本题满分；
   - deductionPoints：数组，列出常见失分点及对应扣分（可写成字符串，或包含 label/points/description 的对象）；没有额外扣分点时返回空数组；
   - reviewNotes：批阅说明字符串，写明等价答案、单位/符号、承接错误、重复错误和只写结果等判定边界；
   - rules：数组，写明等价答案、参考方向/符号、单位、承接错误和常见错误等边界；
   - resultOnlyCap：只写最终结果且无过程时的最高分，客观题填 null；
   - zeroConditions：明确的空白、跑题或客观题错误答案条件。

${buildRubricTypeInstruction()}

通用要求：
- 每道真正的题目对应一个评分项，不遗漏、不合并；题型标题、书写规范、卷面要求、注意事项和给分说明不是题目。
- 参考答案是证据而非绝对真理：复核算术、公式、单位、符号和电路关系；发现原稿错误时使用核验后的答案，并在 rules 中说明冲突。
- 过程正确而中间值或最终值算错时，只扣对应结果点；后续沿用前一步错误但方法正确，不重复扣方法分。
- 得分点、扣分点和批阅说明必须与 answer/steps 一一对应，禁止凭空增加题目之外的要求；扣分点只扣对应小分，不用“整题不得分”替代。
- 题干、标准答案和评分细则中的数学公式保留 LaTeX 定界符：行内用 $...$，独立公式用 $$...$$；禁止用「」或反引号代替公式定界符。
- 主观题不能用“对了满分、错了零分”概括；客观题才使用 exact 规则。不要写没有明确分值的“酌情给分”。
- 只输出一个 JSON 对象，不要 markdown 围栏、额外解释或 evaluationDescription 字段。`;
}

function buildScoreUserPromptV2(sourceName, batchText, batchLabel, scoreRule, extraText, opts = {}) {
  const typeHints = Array.isArray(opts.questionTypes) && opts.questionTypes.length
    ? `\n题型提示（仅供分类，最终以题干为准）：\n${opts.questionTypes.join('\n')}\n`
    : '';
  const extra = extraText
    ? `\n\n补充材料（只在与本批题号相关时使用，不要把答案写入题干）：\n${extraText}\n`
    : '';
  return `文档《${sourceName}》，请将 ${batchLabel} 范围内的每道题转换为一个评分项。\n${scoreRule}\n${typeHints}\n请严格返回结构化 rubric，不要只写一段无法核对分值的自由文本。评分标准需要能直接整理成“参考答案、得分点、扣分点、批阅说明”四段。\n题目材料：\n${batchText}${extra}\n\n返回 {"name":"...","scoreItems":[{"scoreItemName":"题号","scoreItemFullMark":10,"questionStem":"...","rubric":{"scoringMode":"partial","answer":"...","steps":[{"label":"关键步骤","points":2,"criterion":"..."}],"deductionPoints":["单位缺失扣1分"],"reviewNotes":"等价方法按对应得分点给分。","rules":[],"resultOnlyCap":2,"zeroConditions":[]}}]}。题号必须与材料一致，不要遗漏。`;
}

function buildScoreRepairUserPrompt(sourceName, questionText, questionNo, scoreRule, extraText, errors = [], opts = {}) {
  const type = opts.questionType ? `题型：${opts.questionType}\n` : '';
  const issue = errors.length ? `上一次输出未通过校验：${errors.join('；')}。\n` : '';
  const extra = extraText ? `\n仅在与第${questionNo}题相关时参考：\n${extraText}\n` : '';
  return `文档《${sourceName}》的第${questionNo}题需要修复评分标准。\n${type}${issue}${scoreRule}\n请只返回这一题的一个 scoreItems 元素，必须使用 rubric 结构，steps 分值合计严格等于本题满分。客观题使用 exact，不设置过程分；主观/计算题写清等价方法、承接错误、扣分点和批阅说明（适用时）。\n\n题目材料：\n${questionText}${extra}`;
}

/**
 * 构建"评分标准文档 → 维度评分"的 system prompt（论文/报告等类型）。
 * @param {number} defaultScore 未标分维度时使用
 */
function buildDimensionSystemPrompt(defaultScore = 10, opts = {}) {
  const scoreLine = opts.totalScore
    ? `分值（数字）：根据文档中各评分项的权重与重要程度自行分配，所有维度分值之和必须恰好等于 ${opts.totalScore}`
    : `分值（数字），取文档中该评分项标注的分值（如 20 分、45 分）；未标注的用 ${defaultScore}`;
  return `你是"作业注入器"的评分维度生成引擎。你的任务：读取用户上传的批阅标准/评分标准文档，将其中每一个评分项转换为一个"维度评分"维度，输出 JSON。

目标场景：Polymas AI 教学中心"论文/报告"Agent 的【批阅配置 → 维度评分】。平台按设定的维度给作业整体批阅打分，最终成绩为各维度之和。

维度字段（必须严格按此格式）：
1. "evaluationDimension" —— 维度名称，直接用文档中的评分项名称，如 "模型建立代码完整性"、"实验理解与分析"（≤20 字）
2. "dimensionFullMark" —— ${scoreLine}
3. "evaluationDescription" —— 维度描述（≤5000 字）：包含两部分——① 评价内容（该维度考察什么，来自文档中的评价描述）；② 评分细则（文档中的分段得分标准，如 "18-20分：...；14-17分：...；8-13分：...；0分：..."）

要求：
- 逐项转换：文档中每个评分项对应一个维度，不要遗漏、不要合并、不要新增文档中不存在的维度。
- evaluationDescription 忠实保留文档的评价内容与分段细则，不要改写或简化。
- 只输出一个 JSON 对象：{"name": "<批阅名称，简洁概括本文档，如：岩层控制模拟技术实验报告批阅标准>", "dimensions": [{"evaluationDimension":"模型建立代码完整性","dimensionFullMark":20,"evaluationDescription":"评价学生是否完成依据地质概况建立块体模型的代码编写。评分细则：18-20分：..."}, ...]}，不要输出其他文字。`;
}

/**
 * 构建"评分标准文档 → 维度评分"的 user prompt。
 */
function buildDimensionUserPrompt(sourceName, docText) {
  return `文档《${sourceName}》内容如下：

${docText}

请将文档中每个评分项转换为维度评分 JSON（{"name": "...", "dimensions": [...]}）。`;
}

/**
 * 构建"评分标准文档 → 梯度评分"的 system prompt（论文/报告等类型）。
 */
function buildGradientSystemPrompt() {
  return `你是"作业注入器"的梯度分档生成引擎。你的任务：读取用户上传的批阅标准/评分标准文档，计算作业总分，并设计一套梯度分档（等级区间），输出 JSON。

目标场景：Polymas AI 教学中心"论文/报告"Agent 的【批阅配置 → 梯度评分】。平台根据预设的分档标准，将作业整体表现归入相应的等级区间并给出评分。

输出字段：
1. "name" —— 批阅名称，简洁概括本文档
2. "totalScore" —— 总分值（数字）：文档中各评分项分值之和（如 20+10+15+20+10+15+10=100）
3. "gradedScores" —— 分档数组（建议 5 档：优秀/良好/中等/较差/差），每档：
   - "gradedName" —— 档名（优秀/良好/中等/较差/差）
   - "gradedRangeMin" —— 区间下限（整数）
   - "gradedRangeMax" —— 区间上限（整数，与下一档衔接：优秀 90-100、良好 80-89、中等 70-79、较差 60-69、差 0-59）
   - "gradedLabel" —— 标签（同档名）
   - "gradedDescription" —— 分档描述（≤5000 字）：该档对应的整体表现标准，结合文档中的评分细则综合描述（如"实验报告完整规范，代码完整，分析深入，图表清晰"）

要求：
- 分档区间连续覆盖 0 到 totalScore，高档在下（如 90-100 在最前）。
- gradedDescription 结合文档中各评分项的标准，写出每个档位对应的整体质量特征。
- 只输出一个 JSON 对象：{"name": "...", "totalScore": 100, "gradedScores": [{"gradedName":"优秀","gradedRangeMin":90,"gradedRangeMax":100,"gradedLabel":"优秀","gradedDescription":"..."}, ...]}，不要输出其他文字。`;
}

/**
 * 构建"评分标准文档 → 梯度评分"的 user prompt。
 */
function buildGradientUserPrompt(sourceName, docText) {
  return `文档《${sourceName}》内容如下：

${docText}

请计算总分并设计梯度分档，输出 JSON（{"name": "...", "totalScore": ..., "gradedScores": [...]}）。`;
}

module.exports = {
  PAGE,
  buildScoreSystemPrompt: buildScoreSystemPromptV2,
  buildScoreUserPrompt: buildScoreUserPromptV2,
  buildScoreRepairUserPrompt,
  buildRubricTypeInstruction,
  // 旧版自由文本提示保留导出，便于外部脚本平滑迁移。
  buildLegacyScoreSystemPrompt: buildScoreSystemPrompt,
  buildLegacyScoreUserPrompt: buildScoreUserPrompt,
  buildScoreAllocSystemPrompt, buildScoreAllocUserPrompt,
  buildDimensionSystemPrompt, buildDimensionUserPrompt,
  buildGradientSystemPrompt, buildGradientUserPrompt
};
