// ============ 待做任务导入纯逻辑（M1 自 renderer.js 抽取） ============
// 职责：确定性解析（parseTodoDocument）、字段来源证据、Schema 校验、差异分类。
// 双端加载：Node 测试走 module.exports；渲染进程在 index.html 中先于 renderer.js
// 以普通 <script> 加载，挂到 window.TaskImportHelpers（并保留 window.parseTodoLines 兼容入口）。
// 本模块禁止任何 DOM / IPC / 网络依赖。
"use strict";

(() => {
  const TODO_TYPE_MAP = [
    ["能力训练搭建", "capability-setup"],
    ["搭建能力训练", "capability-setup"],
    ["能力卡片搭建", "capability-setup"],
    ["搭建能力卡片", "capability-setup"],
    ["实训搭建", "capability-setup"],
    ["卡片搭建", "capability-setup"],
    ["能力训练修改", "capability-edit"],
    ["修改能力训练", "capability-edit"],
    ["能力训练优化", "capability-edit"],
    ["能力卡片修改", "capability-edit"],
    ["实训修改", "capability-edit"],
    ["实训优化", "capability-edit"],
    ["卡片修改", "capability-edit"],
    ["能力训练验收", "capability-acceptance"],
    ["验收能力训练", "capability-acceptance"],
    ["能力训练测试", "capability-acceptance"],
    ["能力卡片验收", "capability-acceptance"],
    ["实训验收", "capability-acceptance"],
    ["卡片验收", "capability-acceptance"],
    ["新增作业批阅skill", "grading-setup"],
    ["作业批阅skill", "grading-setup"],
    ["作业批阅搭建", "grading-setup"],
    ["搭建作业批阅", "grading-setup"],
    ["作业批改搭建", "grading-setup"],
    ["批阅搭建", "grading-setup"],
    ["批改搭建", "grading-setup"],
    ["评分搭建", "grading-setup"],
    ["作业批阅验收", "grading-acceptance"],
    ["验收作业批阅", "grading-acceptance"],
    ["作业批改验收", "grading-acceptance"],
    ["批阅验收", "grading-acceptance"],
    ["批改验收", "grading-acceptance"],
    ["作业批阅修改", "grading-edit"],
    ["修改作业批阅", "grading-edit"],
    ["作业批改修改", "grading-edit"],
    ["批阅修改", "grading-edit"],
    ["批阅优化", "grading-edit"],
    ["批改修改", "grading-edit"],
    ["HTML搭建", "html-setup"],
    ["html搭建", "html-setup"],
    ["页面搭建", "html-setup"],
    ["网页搭建", "html-setup"],
    ["专家智能体skill", "expert-agent"],
    ["专家智能体搭建", "expert-agent"],
    ["专家智能体", "expert-agent"],
    ["智能体搭建", "expert-agent"]
  ];
  const TODO_TYPE_VALUES = [...new Set(TODO_TYPE_MAP.map(([, value]) => value))];
  const TODO_WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const TODO_IMPORT_FIELDS = ["quantity", "status", "owner", "weekday", "dueDate", "subtasks", "note"];
  const TODO_IMPORT_FIELD_LABELS = {
    quantity: "数量",
    status: "状态",
    owner: "负责人",
    weekday: "星期",
    dueDate: "截止日期",
    subtasks: "子任务",
    note: "备注"
  };
  // Schema 长度/范围约束（计划书 §5.1）
  const TODO_IMPORT_LIMITS = {
    school: 120,
    course: 160,
    owner: 80,
    note: 1000,
    quantityMin: 1,
    quantityMax: 999
  };
  // 负责人候选词里出现这些片段时判定为“任务类型词污染”，不得作为负责人
  const TYPE_FRAGMENTS = ["能力训练", "作业批阅", "搭建", "修改", "验收", "批阅"];
  // 状态类词片段：出现在剩余文本中说明是状态/进度描述，进备注而非负责人
  const STATUS_FRAGMENTS = ["已完成", "未完成", "未提交", "进行中", "已暂停", "待确认", "完成", "提交"];
  // 负责人只接受“像人名”的中文 token（常见单姓 2-3 字 / 复姓 3-4 字）或明确负责人语法；
  // 不为提高解析数量而猜测负责人（问题 #5）
  const OWNER_SINGLE_SURNAMES =
    "王李张刘陈杨黄赵吴周徐孙马朱胡郭何林罗高郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦傅方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤温康施文屈柳邢伍倪葛樊滕殷毕邬安常乐时皮卞齐元卜穆湛祁禹狄米贝明臧计伏成谈茅庞纪舒项祝阮蓝闵席季麻强路娄危童颜梅盛刁骆凌霍虞支柯昝管经房裘缪干解应宗宣郁单杭洪包诸左吉钮嵇滑裴荣翁荀羊惠甄曲封芮储靳汲松井富巫乌焦巴弓牧山谷车蓬全班仰秋仲伊宫宁仇栾暴甘厉戎祖符景詹束幸司郜薄印宿怀蒲从鄂索咸籍赖卓蔺屠蒙池乔阴胥苍闻党翟贡劳姬申冉宰雍桑桂牛寿通边燕冀浦尚农别庄晏柴瞿阎连茹习艾鱼容古易慎戈居衡步都耿满匡国寇广禄阙东欧沃利蔚越隆师巩聂晁勾敖融冷辛阚那简饶沙鞠须丰关蒯相查荆游竺权盖桓岳帅亢况归海楚法汝鄢涂钦商牟佘墨哈年阳佟言福";
  const OWNER_DOUBLE_SURNAMES = ["欧阳", "司马", "上官", "诸葛", "东方", "皇甫", "尉迟", "公孙", "令狐", "慕容"];

  // 括号备注 → 子任务标记：{ 编号: "done"|"unconfirmed" }；无法识别返回 null
  function parseSubtaskNote(text) {
    const marks = {};
    let matched = false;
    const splitNums = (raw) => raw.split(/[/、,，\s]+/).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    const doneMatch = text.match(/已完成任务([\d/、,，\s]+)/) || text.match(/任务([\d/、,，\s]+)已完成/);
    if (doneMatch) {
      for (const n of splitNums(doneMatch[1])) marks[n] = "done";
      matched = true;
    }
    const unconfirmedMatch = text.match(/任务([\d/、,，\s]+)待确认/) || text.match(/待确认任务([\d/、,，\s]+)/);
    if (unconfirmedMatch) {
      for (const n of splitNums(unconfirmedMatch[1])) marks[n] = "unconfirmed";
      matched = true;
    }
    return matched ? marks : null;
  }

  function clampText(value, limit) {
    const text = String(value || "").trim();
    return text.length > limit ? text.slice(0, limit) : text;
  }

  function looksLikeOwner(token) {
    if (!token || token.length > TODO_IMPORT_LIMITS.owner) return false;
    if (TYPE_FRAGMENTS.some((fragment) => token.includes(fragment))) return false;
    if (STATUS_FRAGMENTS.some((fragment) => token.includes(fragment))) return false;
    return true;
  }

  // “像人名”判定（问题 #5）：纯中文（允许少数民族名的 ·），且
  // - 单姓：2-3 字且首字在常见姓氏表；或
  // - 复姓：3-4 字且前两字在常见复姓表。
  // 不满足者一律不作为负责人候选，留给备注 + 告警。
  function isLikelyPersonName(token) {
    if (!token) return false;
    // 允许末尾单个数字后缀（规格 §0 真实样例「李漫1」：同名同姓用数字区分）
    if (!/^[\u4e00-\u9fa5·]+\d?$/.test(token)) return false;
    const clean = token.replace(/·/g, "").replace(/\d$/, "");
    if (clean.length >= 3 && clean.length <= 4 && OWNER_DOUBLE_SURNAMES.includes(clean.slice(0, 2))) return true;
    if (clean.length >= 2 && clean.length <= 3 && OWNER_SINGLE_SURNAMES.includes(clean[0])) return true;
    return false;
  }

  // 跳过明显的分隔线、Markdown 标题、纯日期/星期分组标题行（不把章节标题报成无法解析）
  function isIgnorableSectionLine(line) {
    const trimmed = String(line || "").trim();
    if (!trimmed) return true;
    if (/^[-=*_~—─]{3,}$/.test(trimmed)) return true;
    if (/^#{1,6}\s+/.test(trimmed)) return true;
    if (/^(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?|\d{1,2}[-/.月]\d{1,2}日?|周[一二三四五六日天]|星期[一二三四五六日天]|本周任务|待做任务|待办事项|已完成|未完成)\s*[:：]?\s*$/.test(trimmed)) {
      return true;
    }
    return false;
  }

  // 区分「疑似写错格式的任务行」与「纯随笔/笔记行」：
  // 没有任何书名号/括弧，且完全不含数量、状态、ddl/截止日期、星期、负责人语法的行视为随笔，不报成无法解析。
  function looksLikeMalformedTaskLine(line) {
    const text = String(line || "").trim();
    if (!text) return false;
    if (/[《》〈〉【】]/.test(text)) return true;
    if (/(\d+)\s*(?:个|套|题|份|次|门)/.test(text)) return true;
    if (/(已完成|未完成|未提交)/.test(text)) return true;
    if (/(?:\bddl\b|截止)\s*[:：]?\s*\d/i.test(text)) return true;
    if (/(?:周|星期)[一二三四五六日天]/.test(text)) return true;
    if (/负责人[:：]/.test(text)) return true;
    return false;
  }

  // 去除常见列表前缀（1. / 1、 / (1) / - / • / - [ ] / - [x] / ✅），并提取勾选状态提示
  function stripListPrefix(rawLine) {
    let text = String(rawLine || "").trim();
    let checkboxDone = false;
    const checkboxMatch = text.match(/^(?:[-*•]\s*)?\[([ xX✓√])\]\s+/);
    if (checkboxMatch) {
      checkboxDone = checkboxMatch[1] !== " ";
      text = text.slice(checkboxMatch[0].length).trim();
    } else if (/^(?:✅|☑|✔)\s*/.test(text)) {
      checkboxDone = true;
      text = text.replace(/^(?:✅|☑|✔)\s*/, "").trim();
    } else if (/^(?:⬜|☐|□)\s*/.test(text)) {
      text = text.replace(/^(?:⬜|☐|□)\s*/, "").trim();
    }
    text = text.replace(/^(?:\(?\d{1,3}\)?[.)、:：]\s*|[-*•·]\s+)/, "").trim();
    return { text, checkboxDone };
  }

  function extractDueDateFromRest(rest, referenceDate = new Date()) {
    const refYear = referenceDate.getFullYear();
    const pad2 = (n) => String(n).padStart(2, "0");
    // 1. 完整 YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
    const fullMatch = rest.match(/(?:(?:\bddl\b|截止)\s*[:：]?\s*)?(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/i);
    if (fullMatch) {
      const y = Number(fullMatch[1]);
      const m = Number(fullMatch[2]);
      const d = Number(fullMatch[3]);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return { dueDate: `${y}-${pad2(m)}-${pad2(d)}`, matched: fullMatch[0] };
      }
    }
    // 2. ddl 12.7 / ddl 12-11 / ddl 12/4 / 截止12.10
    const mdExplicitMatch = rest.match(/(?:\bddl\b|截止)\s*[:：]?\s*(\d{1,2})[-/.月](\d{1,2})[日号]?/i);
    if (mdExplicitMatch) {
      const m = Number(mdExplicitMatch[1]);
      const d = Number(mdExplicitMatch[2]);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return { dueDate: `${refYear}-${pad2(m)}-${pad2(d)}`, matched: mdExplicitMatch[0] };
      }
    }
    // 3. M月D日
    const mdCnMatch = rest.match(/(\d{1,2})月(\d{1,2})[日号]?/);
    if (mdCnMatch) {
      const m = Number(mdCnMatch[1]);
      const d = Number(mdCnMatch[2]);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return { dueDate: `${refYear}-${pad2(m)}-${pad2(d)}`, matched: mdCnMatch[0] };
      }
    }
    return { dueDate: "", matched: "" };
  }

  // 单行解析 → 契约 item：字段按明确语义顺序消费（学校课程 → 类型 → 数量 → 状态 → 日期/星期 → 负责人 → 剩余进备注）
  // 每个字段附带来源证据 {kind: "source"|"derived"|"default", text}
  function parseTodoLineItem(line, sourceLine) {
    const warnings = [];
    const fieldEvidence = {};
    let confidence = 1;

    const { text: cleanedLine, checkboxDone } = stripListPrefix(line);
    // 兼容 《课程》、〈课程〉、<课程>、【课程】 四种常见书名号/括弧写法
    const head = cleanedLine.match(/^(.+?)《([^》]+)》(.*)$/)
      || cleanedLine.match(/^(.+?)〈([^〉]+)〉(.*)$/)
      || cleanedLine.match(/^(.+?)<([^<>]+)>(.*)$/)
      || cleanedLine.match(/^(.+?)【([^】]+)】(.*)$/);
    if (!head) return null;

    let school = clampText(head[1], TODO_IMPORT_LIMITS.school);
    if (head[1].trim().length > TODO_IMPORT_LIMITS.school) {
      warnings.push(`学校名超过 ${TODO_IMPORT_LIMITS.school} 字，已截断`);
      confidence -= 0.1;
    }
    let course = clampText(head[2], TODO_IMPORT_LIMITS.course);
    if (head[2].trim().length > TODO_IMPORT_LIMITS.course) {
      warnings.push(`课程名超过 ${TODO_IMPORT_LIMITS.course} 字，已截断`);
      confidence -= 0.1;
    }
    fieldEvidence.school = { kind: "source", text: head[1].trim() };
    fieldEvidence.course = { kind: "source", text: head[2].trim() };
    let rest = head[3];

    let taskType = "";
    const restLower = rest.toLowerCase();
    for (const [keyword, value] of TODO_TYPE_MAP) {
      const idx = restLower.indexOf(keyword.toLowerCase());
      if (idx >= 0) {
        taskType = value;
        const matchedSlice = rest.slice(idx, idx + keyword.length);
        fieldEvidence.taskType = { kind: "source", text: matchedSlice };
        rest = `${rest.slice(0, idx)} ${rest.slice(idx + keyword.length)}`;
        break;
      }
    }
    if (!taskType) {
      fieldEvidence.taskType = { kind: "default", text: "" };
      warnings.push("未匹配到已知任务类型");
      confidence -= 0.2;
    }

    let quantity = 1;
    const quantityMatch = rest.match(/(\d+)\s*(?:个|套|题|份|次|门|章|节)/) || rest.match(/[x×*]\s*(\d+)\b/i);
    if (quantityMatch) {
      const rawQuantity = Number(quantityMatch[1]);
      quantity = Math.min(TODO_IMPORT_LIMITS.quantityMax, Math.max(TODO_IMPORT_LIMITS.quantityMin, rawQuantity));
      fieldEvidence.quantity = { kind: "source", text: quantityMatch[0] };
      if (quantity !== rawQuantity) {
        warnings.push(`数量 ${rawQuantity} 超出 ${TODO_IMPORT_LIMITS.quantityMin}-${TODO_IMPORT_LIMITS.quantityMax}，已修正为 ${quantity}`);
        confidence -= 0.1;
      }
      rest = rest.replace(quantityMatch[0], " ");
    } else {
      fieldEvidence.quantity = { kind: "default", text: "1" };
    }

    let status = checkboxDone ? "completed" : "pending";
    let parenNote = "";
    let subtaskMarks = null;
    const statusMatch = rest.match(/(已完成|未完成|未提交)\s*(（[^）]*）|\([^)]*\))?/);
    if (statusMatch) {
      status = statusMatch[1] === "已完成" ? "completed" : statusMatch[1] === "未提交" ? "unsubmitted" : "pending";
      fieldEvidence.status = { kind: "source", text: statusMatch[1] };
      if (statusMatch[2]) {
        const inner = statusMatch[2].slice(1, -1).trim();
        subtaskMarks = parseSubtaskNote(inner);
        if (subtaskMarks) fieldEvidence.subtasks = { kind: "source", text: inner };
        else parenNote = inner;
      }
      rest = rest.replace(statusMatch[0], " ");
    } else if (checkboxDone) {
      fieldEvidence.status = { kind: "derived", text: "勾选已完成" };
    } else {
      fieldEvidence.status = { kind: "default", text: "未完成" };
    }
    if (!fieldEvidence.subtasks) fieldEvidence.subtasks = { kind: "default", text: "按数量与状态推导" };

    // 提取显式截止日期（如 ddl 12.7 / 2026-12-10 / 12月10日 / 截止12-10）
    const extractedDue = extractDueDateFromRest(rest);
    const dueDate = extractedDue.dueDate;
    if (extractedDue.matched) {
      rest = rest.replace(extractedDue.matched, " ");
      // 清除同行可能多写的孤立 ddl 标记（例如 "ddl 郭佳佳 ddl 12.11"）
      rest = rest.replace(/\bddl\b/gi, " ");
    }

    let weekday = "";
    const weekdayMatch = rest.match(/(?:周|星期)([一二三四五六日天])/);
    if (weekdayMatch) {
      const dayChar = weekdayMatch[1] === "天" ? "日" : weekdayMatch[1];
      weekday = `周${dayChar}`;
      fieldEvidence.weekday = { kind: "source", text: weekdayMatch[0] };
      rest = rest.replace(weekdayMatch[0], " ");
    } else {
      fieldEvidence.weekday = { kind: "default", text: "" };
    }

    // 负责人（问题 #5）：先认明确语法（负责人：X / @X），否则只接受“像人名”的 token；
    // 无法证明的一律留空进备注，并保留 warning，不猜测负责人
    let owner = "";
    const explicitOwnerMatch = rest.match(/负责人[:：]?\s*(\S+)/) || rest.match(/@([^\s@]+)/);
    if (explicitOwnerMatch && looksLikeOwner(explicitOwnerMatch[1])) {
      owner = clampText(explicitOwnerMatch[1], TODO_IMPORT_LIMITS.owner);
      fieldEvidence.owner = { kind: "source", text: explicitOwnerMatch[0] };
      rest = rest.replace(explicitOwnerMatch[0], " ");
    }
    let ownerExplicitTbd = false;
    const tailTokens = [];
    for (const token of rest.trim().split(/\s+/).filter(Boolean)) {
      if (!owner && (token === "待定" || token === "未定")) {
        ownerExplicitTbd = true;
        fieldEvidence.owner = { kind: "source", text: token };
        continue;
      }
      if (!owner && looksLikeOwner(token) && isLikelyPersonName(token)) {
        owner = token;
        fieldEvidence.owner = { kind: "source", text: token };
        continue;
      }
      if (!owner && TYPE_FRAGMENTS.some((fragment) => token.includes(fragment))) {
        warnings.push(`「${token}」疑似任务类型词，未作为负责人`);
        confidence -= 0.15;
      }
      tailTokens.push(token);
    }
    if (!owner && !ownerExplicitTbd) {
      fieldEvidence.owner = { kind: "default", text: "" };
      confidence -= 0.1;
      if (tailTokens.length) warnings.push("未能确认负责人，剩余文本已计入备注");
    }

    // 所有剩余文本进入备注，绝不静默丢弃
    const tailText = tailTokens.join(" ");
    const rawNote = [parenNote, tailText].filter(Boolean).join(" ");
    const note = clampText(rawNote, TODO_IMPORT_LIMITS.note);
    if (rawNote.length > TODO_IMPORT_LIMITS.note) warnings.push(`备注超过 ${TODO_IMPORT_LIMITS.note} 字，已截断`);
    if (tailText) {
      warnings.push(`尾部文本已计入备注：${tailText}`);
      confidence -= 0.05;
    }
    fieldEvidence.note = note
      ? { kind: tailText ? "derived" : "source", text: rawNote }
      : { kind: "default", text: "" };

    return {
      sourceLine,
      sourceText: line,
      task: { school, course, taskType, quantity, status, owner, weekday, dueDate, note },
      subtaskMarks,
      fieldEvidence,
      confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100,
      warnings
    };
  }

  // 文档级解析：统一契约 { version, items, unresolved, ignoredNotes, warnings }（计划书 §5.1）
  function parseTodoDocument(text) {
    const items = [];
    const unresolved = [];
    const ignoredNotes = [];
    const warnings = [];
    const lines = String(text || "").split(/\r?\n/);
    let sawBlankAfterTask = false;
    lines.forEach((raw, index) => {
      const line = raw.trim();
      if (!line) {
        if (items.length > 0) sawBlankAfterTask = true;
        return;
      }
      if (isIgnorableSectionLine(line)) return;
      const sourceLine = index + 1;
      const item = parseTodoLineItem(line, sourceLine);
      if (!item) {
        // 已有任务且空行之后出现的非任务随笔行（无书名号、无数量/状态/ddl/星期等结构），静默归入 ignoredNotes
        if (items.length > 0 && sawBlankAfterTask && !looksLikeMalformedTaskLine(line)) {
          ignoredNotes.push({ sourceLine, sourceText: line });
          return;
        }
        unresolved.push({ sourceLine, sourceText: line, reason: "缺少《课程》书名号结构，无法定位学校与课程" });
        return;
      }
      const issues = validateImportedTask(item.task);
      if (issues.length) {
        // Schema 校验失败的行不伪装成成功任务，送入 unresolved（冲突面板在 M4 接线）
        unresolved.push({ sourceLine, sourceText: line, reason: issues.join("；") });
        return;
      }
      sawBlankAfterTask = false;
      items.push(item);
    });
    if (!items.length && !unresolved.length) warnings.push("没有可解析的内容");
    return { version: 1, items, unresolved, ignoredNotes, warnings };
  }

  // Schema 校验：必填、枚举、长度/范围；返回问题列表（空数组 = 通过）
  // taskType 必须是已知枚举，缺失也算校验失败（问题 #1：缺类型不得静默进入导入项）
  function validateImportedTask(task) {
    const issues = [];
    if (!task || typeof task !== "object") return ["任务不是对象"];
    if (!String(task.school || "").trim()) issues.push("缺少学校");
    if (!String(task.course || "").trim()) issues.push("缺少课程");
    if (String(task.school || "").length > TODO_IMPORT_LIMITS.school) issues.push("学校名过长");
    if (String(task.course || "").length > TODO_IMPORT_LIMITS.course) issues.push("课程名过长");
    if (!TODO_TYPE_VALUES.includes(task.taskType)) {
      issues.push(task.taskType ? `未知任务类型：${task.taskType}` : "缺少任务类型，需人工指定");
    }
    const quantity = Number(task.quantity);
    if (!Number.isInteger(quantity) || quantity < TODO_IMPORT_LIMITS.quantityMin || quantity > TODO_IMPORT_LIMITS.quantityMax) {
      issues.push(`数量必须是 ${TODO_IMPORT_LIMITS.quantityMin}-${TODO_IMPORT_LIMITS.quantityMax} 的整数`);
    }
    if (!["pending", "unsubmitted", "completed"].includes(task.status)) issues.push(`未知状态：${task.status}`);
    if (String(task.owner || "").length > TODO_IMPORT_LIMITS.owner) issues.push("负责人过长");
    if (task.weekday && !TODO_WEEKDAYS.includes(task.weekday)) issues.push(`未知星期：${task.weekday}`);
    if (String(task.note || "").length > TODO_IMPORT_LIMITS.note) issues.push("备注过长");
    return issues;
  }

  // 契约 → 旧 parseTodoLines 形状 { tasks: [9 字段], unparsed: [原文行] }，供既有调用方与测试
  function toLegacyParseResult(parsedDocument) {
    return {
      tasks: (parsedDocument.items || []).map((item) => ({
        school: item.task.school,
        course: item.task.course,
        taskType: item.task.taskType,
        quantity: item.task.quantity,
        status: item.task.status,
        owner: item.task.owner,
        weekday: item.task.weekday,
        note: item.task.note,
        subtaskMarks: item.subtaskMarks
      })),
      unparsed: (parsedDocument.unresolved || []).map((entry) => entry.sourceText)
    };
  }

  // 兼容入口：行为对齐旧解析器，另修复“尾部文本静默丢弃”缺陷（尾部进 note）
  function parseTodoLines(text) {
    return toLegacyParseResult(parseTodoDocument(text));
  }

  // ============ 导入差异分类（自 renderer.js 抽取的纯函数） ============

  // 子任务标记 + 数量 → subtasks 数组（index 从 1 起，未标记默认 pending）
  function subtasksFromMarks(quantity, marks) {
    const list = [];
    for (let index = 1; index <= Math.max(1, Number(quantity) || 1); index += 1) {
      list.push({ index, status: marks?.[index] || "pending" });
    }
    return list;
  }

  // 子任务清单与 quantity 联动：长度不足补 pending，超出截断；index 重排为 1..N
  function normalizeSubtasks(subtasks, quantity) {
    const count = Math.max(1, Number(quantity) || 1);
    const source = Array.isArray(subtasks) ? subtasks : [];
    const list = [];
    for (let index = 1; index <= count; index += 1) {
      const status = source[index - 1]?.status;
      list.push({ index, status: ["pending", "running", "done", "unconfirmed"].includes(status) ? status : "pending" });
    }
    return list;
  }

  function todoImportKey(task) {
    return [task.school, task.course, task.taskType].map((part) => String(part || "").trim()).join("\u0001");
  }

  function normalizeImportedTodoTask(task) {
    const quantity = Math.max(1, Number(task.quantity) || 1);
    const defaultMarks = task.subtaskMarks || (["completed", "unsubmitted"].includes(task.status)
      ? Object.fromEntries(Array.from({ length: quantity }, (_item, index) => [index + 1, "done"]))
      : {});
    return {
      school: task.school || "",
      course: task.course || "",
      taskType: typeof task.taskType === "string" ? task.taskType : "",
      quantity,
      status: task.status || "pending",
      owner: task.owner || "",
      weekday: TODO_WEEKDAYS.includes(task.weekday) ? task.weekday : "",
      dueDate: String(task.dueDate || "").trim(),
      note: task.note || "",
      subtasks: subtasksFromMarks(quantity, defaultMarks)
    };
  }

  function taskStatusLabel(status) {
    return {
      pending: "待处理",
      running: "进行中",
      evaluating: "评估中",
      paused: "已暂停",
      unsubmitted: "未提交",
      completed: "已完成"
    }[status] || "待处理";
  }

  function subtaskSummary(subtasks) {
    const list = normalizeSubtasks(subtasks, subtasks?.length || 1);
    const done = list.filter((item) => item.status === "done").map((item) => item.index);
    const unconfirmed = list.filter((item) => item.status === "unconfirmed").map((item) => item.index);
    const parts = [`${done.length}/${list.length} 已完成`];
    if (done.length) parts.push(`完成 ${done.join("/")}`);
    if (unconfirmed.length) parts.push(`待确认 ${unconfirmed.join("/")}`);
    return parts.join("，");
  }

  function importFieldDisplayValue(field, value) {
    if (field === "status") return taskStatusLabel(value);
    if (field === "subtasks") return subtaskSummary(value);
    if (field === "weekday" || field === "dueDate") return value || "未设置";
    if (field === "note") return value || "无";
    return String(value ?? "");
  }

  function importFieldComparableValue(field, value) {
    if (field === "subtasks") return JSON.stringify(normalizeSubtasks(value, value?.length || 1));
    return JSON.stringify(value ?? "");
  }

  function todoImportDiffs(existing, incoming) {
    return TODO_IMPORT_FIELDS
      .filter((field) => {
        if (field === "dueDate" && !String(incoming[field] || "").trim()) return false;
        return importFieldComparableValue(field, existing[field]) !== importFieldComparableValue(field, incoming[field]);
      })
      .map((field) => ({
        field,
        label: TODO_IMPORT_FIELD_LABELS[field],
        from: importFieldDisplayValue(field, existing[field]),
        to: importFieldDisplayValue(field, incoming[field])
      }));
  }

  // 差异分类：existingTasks / normalizeExisting 由调用方注入（renderer 传 weeklyTasks + normalizeWeeklyTask）
  // 同一稳定键对应多个现有任务时进入 conflicts（问题 #6）：禁止自动选最后一个，
  // 冲突候选默认不勾选，必须由用户在候选列表中明确选择目标任务后才能更新。
  function buildTodoImportPreview(parsedTasks, unparsed, existingTasks, normalizeExisting) {
    const normalize = typeof normalizeExisting === "function" ? normalizeExisting : (task) => task;
    const existingByKey = new Map();
    const duplicateKeys = [];
    for (const task of existingTasks || []) {
      const key = todoImportKey(task);
      if (!existingByKey.has(key)) existingByKey.set(key, []);
      else if (!duplicateKeys.includes(key)) duplicateKeys.push(key);
      existingByKey.get(key).push(task);
    }
    const groups = { added: [], updated: [], unchanged: [], conflicts: [], unparsed: unparsed || [], duplicateKeys };
    (parsedTasks || []).map(normalizeImportedTodoTask).forEach((incoming) => {
      const matches = existingByKey.get(todoImportKey(incoming)) || [];
      if (!matches.length) {
        groups.added.push({ task: incoming, selected: true });
        return;
      }
      if (matches.length > 1) {
        groups.conflicts.push({
          task: incoming,
          selected: false,
          targetId: "",
          candidates: matches.map((candidate) => ({
            id: candidate.id,
            school: candidate.school,
            course: candidate.course,
            taskType: candidate.taskType,
            quantity: candidate.quantity,
            status: candidate.status,
            owner: candidate.owner
          }))
        });
        return;
      }
      const existing = matches[0];
      const diffs = todoImportDiffs(normalize(existing), incoming);
      if (diffs.length) groups.updated.push({ task: incoming, existingId: existing.id, diffs, selected: true });
      else groups.unchanged.push({ task: incoming, existingId: existing.id, selected: false });
    });
    return groups;
  }

  const TaskImportHelpers = {
    TODO_TYPE_MAP,
    TODO_TYPE_VALUES,
    TODO_WEEKDAYS,
    TODO_IMPORT_FIELDS,
    TODO_IMPORT_FIELD_LABELS,
    TODO_IMPORT_LIMITS,
    parseSubtaskNote,
    parseTodoDocument,
    validateImportedTask,
    toLegacyParseResult,
    parseTodoLines,
    subtasksFromMarks,
    normalizeSubtasks,
    todoImportKey,
    normalizeImportedTodoTask,
    taskStatusLabel,
    subtaskSummary,
    importFieldDisplayValue,
    importFieldComparableValue,
    todoImportDiffs,
    buildTodoImportPreview
  };

  if (typeof module !== "undefined" && module.exports) module.exports = TaskImportHelpers;
  if (typeof window !== "undefined") {
    window.TaskImportHelpers = TaskImportHelpers;
    // 兼容入口：旧调用方与 e2e 依赖 window.parseTodoLines
    window.parseTodoLines = parseTodoLines;
  }
})();
