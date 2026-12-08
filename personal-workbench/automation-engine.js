// automation-engine.js — 工作台自动化规则与子页面「子代理雷达」纯状态引擎（浏览器 + Node CommonJS 双端复用）
// 设计原则：纯事件驱动、零轮询开销、可持久化开关、安全护栏优先（写操作默认需确认）。
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.WorkbenchAutomation = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_RULES = Object.freeze([
    Object.freeze({
      id: "subpage-radar",
      name: "子代理雷达",
      description: "实时追踪 5+ 会话及所有子页面的运行/完成/异常状态，侧边栏亮角标并支持一键直达",
      category: "radar",
      defaultEnabled: true,
      mode: "auto"
    }),
    Object.freeze({
      id: "spa-stream-probe",
      name: "SPA 流式完成感知",
      description: "对后台子页面启用轻量被动 DOM 静默探针，AI 生成或异步结果渲染完毕后自动标绿提醒",
      category: "radar",
      defaultEnabled: true,
      mode: "auto"
    }),
    Object.freeze({
      id: "folder-auto-notify",
      name: "任务文件夹入件感知",
      description: "监听当前任务文件夹新增文件，自动写入动态流并给出一步处理提示",
      category: "pipeline",
      defaultEnabled: true,
      mode: "confirm"
    }),
    Object.freeze({
      id: "token-sentinel",
      name: "Token 异常哨兵",
      description: "复用毫秒级账本快照，仅在缓存命中率骤降或日消耗异常飙升时发出轻量提示",
      category: "sentinel",
      defaultEnabled: true,
      mode: "auto"
    }),
    Object.freeze({
      id: "auto-worklog",
      name: "隐形工作日志",
      description: "在雷达中「已阅并关闭」子页面或完成任务时自动记一条进展，支持一键汇总进周报",
      category: "report",
      defaultEnabled: true,
      mode: "auto"
    }),
    Object.freeze({
      id: "job-relay",
      name: "批阅/注入完结接力",
      description: "作业注入或批阅方差后台任务完成时，自动沉淀工作日志并推送一键验收/导出卡片",
      category: "pipeline",
      defaultEnabled: true,
      mode: "confirm"
    }),
    Object.freeze({
      id: "weekly-report-autopilot",
      name: "周五周报草稿提醒",
      description: "每周五下午检测本周已完成任务与隐形日志，提醒一键合成周报要点并直达周报中心",
      category: "report",
      defaultEnabled: true,
      mode: "confirm"
    })
  ]);

  const STATUS_PRIORITY = Object.freeze({
    attention: 3,
    done: 2,
    running: 1,
    idle: 0
  });

  const ATTENTION_TITLE_RE = /(报错|错误|失败|异常|超时|断开|登录已过期|请登录|验证|error|failed|timeout|502|503|504)/i;
  const DONE_TITLE_RE = /(已完成|完成|成功|生成完毕|评测完成|批阅完成|ready|completed|finished|done)/i;
  const RUBRIC_FILE_RE = /(评分标准|评分细则|评分表|rubric|标准|打分表|量规)/i;
  const HOMEWORK_BATCH_RE = /(作业|批阅|提交|学生|答卷|homework|submission|batch)/i;
  const TRAINING_SCRIPT_RE = /(能力训练|实训|脚本|卡片|剧本|场景|对话|training|script|card)/i;

  function classifyIncomingArtifact(fileName) {
    const raw = String(fileName || "").trim();
    const base = raw.replace(/\\/g, "/").split("/").pop() || raw;
    const ext = (base.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
    if (!base) {
      return { kind: "generic", targetModule: "task-center", actionLabel: "前往任务中心查看", reason: "检测到新文件" };
    }
    if (RUBRIC_FILE_RE.test(base)) {
      return {
        kind: "rubric",
        targetModule: "homework-injector",
        actionLabel: "前往作业注入",
        reason: `识别为评分标准文档（${base}），可直接导入作业注入`
      };
    }
    if (ext === "zip" || ext === "rar" || ext === "7z" || HOMEWORK_BATCH_RE.test(base)) {
      return {
        kind: "homework-batch",
        targetModule: "homework-variance",
        actionLabel: "前往作业批阅",
        reason: `识别为作业/提交包（${base}），可发起多轮批阅方差分析`
      };
    }
    if (TRAINING_SCRIPT_RE.test(base)) {
      return {
        kind: "training-script",
        targetModule: "task-center",
        actionLabel: "打开任务舱生成卡片",
        reason: `识别为能力训练/脚本材料（${base}），可在任务舱直接解析生成卡片`
      };
    }
    return {
      kind: "generic",
      targetModule: "task-center",
      actionLabel: "前往任务中心查看",
      reason: `任务文件夹新增文件（${base}）`
    };
  }

  function planBatchDispatch({ urls = [], sessionIds = [] } = {}) {
    const cleanUrls = [];
    for (const raw of Array.isArray(urls) ? urls : []) {
      const text = String(raw || "").trim();
      if (/^https?:\/\//i.test(text)) cleanUrls.push(text);
    }
    const cleanSessions = (Array.isArray(sessionIds) ? sessionIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
    if (!cleanUrls.length || !cleanSessions.length) return [];
    return cleanUrls.map((url, idx) => ({
      tabId: cleanSessions[idx % cleanSessions.length],
      url,
      index: idx
    }));
  }

  function getIsoWeekKey(now = Date.now()) {
    const d = new Date(now);
    const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
    return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
  }

  function shouldSuggestWeeklyReportDraft({
    now = Date.now(),
    completedTasksCount = 0,
    worklogCount = 0,
    lastSuggestedWeekKey = ""
  } = {}) {
    const d = new Date(now);
    const day = d.getDay(); // 5 = Friday
    const hour = d.getHours();
    const totalItems = (Number(completedTasksCount) || 0) + (Number(worklogCount) || 0);
    if (totalItems <= 0) return { suggest: false, weekKey: getIsoWeekKey(now) };
    const weekKey = getIsoWeekKey(now);
    if (lastSuggestedWeekKey === weekKey) return { suggest: false, weekKey };
    const isFridayAfternoon = day === 5 && hour >= 14;
    return { suggest: isFridayAfternoon, weekKey };
  }

  function buildAutomationReportDigest({ worklog = [], weeklyTasks = [] } = {}) {
    const seen = new Set();
    const lines = [];
    const pushLine = (line) => {
      const clean = String(line || "").trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      lines.push(clean);
    };

    for (const task of Array.isArray(weeklyTasks) ? weeklyTasks : []) {
      if (!task || task.archived || task.status !== "completed") continue;
      const title = String(task.title || task.name || "").trim();
      if (!title) continue;
      const meta = [task.school, task.course].filter(Boolean).join(" / ");
      pushLine(`- ${meta ? `[${meta}] ` : ""}${title}${task.note ? `（${String(task.note).trim()}）` : ""}`);
    }

    for (const item of Array.isArray(worklog) ? worklog : []) {
      if (!item?.summary) continue;
      const prefix = item.session ? `[${item.session}] ` : "";
      pushLine(`- ${prefix}${String(item.summary).trim()}`);
    }

    return lines.join("\n");
  }

  function makePageKey(tabId, pageId) {
    return `${String(tabId || "")}::${String(pageId || "")}`;
  }

  function buildDefaultRuleState(savedState) {
    const state = {};
    const input = savedState && typeof savedState === "object" ? savedState : {};
    for (const rule of DEFAULT_RULES) {
      const saved = input[rule.id];
      state[rule.id] = {
        enabled: typeof saved?.enabled === "boolean" ? saved.enabled : rule.defaultEnabled,
        mode: saved?.mode === "auto" || saved?.mode === "confirm" ? saved.mode : rule.mode
      };
    }
    return state;
  }

  function classifyTitleSignal(title) {
    const text = String(title || "").trim();
    if (!text) return null;
    if (ATTENTION_TITLE_RE.test(text)) return "attention";
    if (DONE_TITLE_RE.test(text)) return "done";
    return null;
  }

  function createAutomationStore(options = {}) {
    const maxLogs = Number.isFinite(options.maxLogs) ? Math.max(10, options.maxLogs) : 80;
    const maxWorklog = Number.isFinite(options.maxWorklog) ? Math.max(10, options.maxWorklog) : 120;
    const rules = buildDefaultRuleState(options.savedRules);
    const pages = new Map(); // pageKey -> { key, tabId, pageId, tabName, pageName, url, status, unread, detail, updatedAt, startedAt }
    const logs = Array.isArray(options.savedLogs) ? options.savedLogs.slice(0, maxLogs) : [];
    const worklog = Array.isArray(options.savedWorklog) ? options.savedWorklog.slice(0, maxWorklog) : [];
    const pendingActions = []; // 待确认接力建议队列（安全护栏）

    function isRuleEnabled(ruleId) {
      return Boolean(rules[ruleId]?.enabled);
    }

    function setRuleEnabled(ruleId, enabled) {
      if (!rules[ruleId]) return false;
      rules[ruleId].enabled = Boolean(enabled);
      return true;
    }

    function toggleRule(ruleId) {
      if (!rules[ruleId]) return null;
      rules[ruleId].enabled = !rules[ruleId].enabled;
      return rules[ruleId].enabled;
    }

    function getRulesSnapshot() {
      return DEFAULT_RULES.map((def) => ({
        ...def,
        enabled: Boolean(rules[def.id]?.enabled),
        mode: rules[def.id]?.mode || def.mode
      }));
    }

    function exportRuleState() {
      const out = {};
      for (const def of DEFAULT_RULES) {
        out[def.id] = {
          enabled: Boolean(rules[def.id]?.enabled),
          mode: rules[def.id]?.mode || def.mode
        };
      }
      return out;
    }

    function appendLog(entry) {
      const item = {
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        ruleId: String(entry?.ruleId || "system"),
        level: entry?.level === "warn" || entry?.level === "success" ? entry.level : "info",
        title: String(entry?.title || "").trim(),
        detail: String(entry?.detail || "").trim(),
        tabId: entry?.tabId ? String(entry.tabId) : "",
        pageId: entry?.pageId ? String(entry.pageId) : "",
        timestamp: Number.isFinite(entry?.timestamp) ? entry.timestamp : Date.now()
      };
      if (!item.title) return null;
      logs.unshift(item);
      if (logs.length > maxLogs) logs.length = maxLogs;
      return item;
    }

    function appendWorklog(entry) {
      if (!isRuleEnabled("auto-worklog") && !entry?.force) return null;
      const summary = String(entry?.summary || "").trim();
      if (!summary) return null;
      const item = {
        id: `wl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        source: String(entry?.source || "radar"),
        session: String(entry?.session || "").trim(),
        summary,
        timestamp: Number.isFinite(entry?.timestamp) ? entry.timestamp : Date.now()
      };
      worklog.unshift(item);
      if (worklog.length > maxWorklog) worklog.length = maxWorklog;
      return item;
    }

    function updatePageState({
      tabId,
      pageId,
      tabName = "",
      pageName = "",
      url = "",
      status = "idle",
      isVisible = false,
      detail = "",
      now = Date.now()
    } = {}) {
      if (!tabId || !pageId) return null;
      const key = makePageKey(tabId, pageId);
      const prev = pages.get(key);
      const nextStatus = Object.prototype.hasOwnProperty.call(STATUS_PRIORITY, status) ? status : "idle";
      const next = {
        key,
        tabId: String(tabId),
        pageId: String(pageId),
        tabName: String(tabName || prev?.tabName || "网页会话"),
        pageName: String(pageName || prev?.pageName || "子页面"),
        url: String(url || prev?.url || ""),
        status: nextStatus,
        unread: prev ? prev.unread : false,
        detail: String(detail || prev?.detail || ""),
        startedAt: nextStatus === "running"
          ? (prev?.status === "running" && prev.startedAt ? prev.startedAt : now)
          : (prev?.startedAt || 0),
        updatedAt: now
      };

      if (isVisible) {
        next.unread = false;
        if (next.status === "done") {
          // 用户正在看这个页面，不需要标未读
          next.unread = false;
        }
      } else if (nextStatus === "done" || nextStatus === "attention") {
        // 只有从运行/静默进入完成或异常，且页面不在前台时才标记未读
        if (!prev || prev.status !== nextStatus || !prev.unread) {
          next.unread = true;
        }
      } else if (nextStatus === "running") {
        next.unread = false;
      }

      pages.set(key, next);
      return next;
    }

    function markPageSeen(tabId, pageId, now = Date.now()) {
      const key = makePageKey(tabId, pageId);
      const item = pages.get(key);
      if (!item) return false;
      item.unread = false;
      if (item.status === "done") {
        item.status = "idle";
        item.detail = "已查看";
      }
      item.updatedAt = now;
      return true;
    }

    function removePage(tabId, pageId) {
      return pages.delete(makePageKey(tabId, pageId));
    }

    function removeTabPages(tabId) {
      const prefix = `${String(tabId || "")}::`;
      let removed = 0;
      for (const key of [...pages.keys()]) {
        if (key.startsWith(prefix)) {
          pages.delete(key);
          removed += 1;
        }
      }
      return removed;
    }

    function getRadarSummary() {
      const items = [...pages.values()];
      items.sort((a, b) => {
        const unreadDiff = Number(b.unread) - Number(a.unread);
        if (unreadDiff !== 0) return unreadDiff;
        const prioDiff = (STATUS_PRIORITY[b.status] || 0) - (STATUS_PRIORITY[a.status] || 0);
        if (prioDiff !== 0) return prioDiff;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });

      const byTab = new Map();
      let runningCount = 0;
      let doneUnreadCount = 0;
      let attentionCount = 0;

      for (const item of items) {
        if (item.status === "running") runningCount += 1;
        if (item.status === "done" && item.unread) doneUnreadCount += 1;
        if (item.status === "attention") attentionCount += 1;

        let bucket = byTab.get(item.tabId);
        if (!bucket) {
          bucket = { tabId: item.tabId, total: 0, running: 0, doneUnread: 0, attention: 0 };
          byTab.set(item.tabId, bucket);
        }
        bucket.total += 1;
        if (item.status === "running") bucket.running += 1;
        if (item.status === "done" && item.unread) bucket.doneUnread += 1;
        if (item.status === "attention") bucket.attention += 1;
      }

      return {
        totalTracked: items.length,
        runningCount,
        doneUnreadCount,
        attentionCount,
        actionableCount: doneUnreadCount + attentionCount,
        items,
        byTab
      };
    }

    function formatWorklogForWeeklyReport() {
      if (!worklog.length) return "";
      const lines = worklog.map((item) => {
        const prefix = item.session ? `[${item.session}] ` : "";
        return `- ${prefix}${item.summary}`;
      });
      return lines.join("\n");
    }

    function clearWorklog() {
      worklog.length = 0;
    }

    function clearLogs() {
      logs.length = 0;
    }

    function pushPendingAction(action) {
      const title = String(action?.title || "").trim();
      if (!title) return null;
      const dedupeKey = String(action?.dedupeKey || "");
      if (dedupeKey && pendingActions.some((item) => item.dedupeKey === dedupeKey)) return null;
      const item = {
        id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        dedupeKey,
        ruleId: String(action?.ruleId || "pipeline"),
        title,
        detail: String(action?.detail || "").trim(),
        actionLabel: String(action?.actionLabel || "前往处理"),
        targetModule: String(action?.targetModule || "task-center"),
        payload: action?.payload && typeof action.payload === "object" ? action.payload : {},
        timestamp: Number.isFinite(action?.timestamp) ? action.timestamp : Date.now()
      };
      pendingActions.unshift(item);
      if (pendingActions.length > 12) pendingActions.length = 12;
      return item;
    }

    function dismissPendingAction(actionId) {
      const idx = pendingActions.findIndex((item) => item.id === actionId);
      if (idx < 0) return false;
      pendingActions.splice(idx, 1);
      return true;
    }

    return {
      isRuleEnabled,
      setRuleEnabled,
      toggleRule,
      getRulesSnapshot,
      exportRuleState,
      appendLog,
      appendWorklog,
      updatePageState,
      markPageSeen,
      removePage,
      removeTabPages,
      getRadarSummary,
      formatWorklogForWeeklyReport,
      pushPendingAction,
      dismissPendingAction,
      getPendingActions: () => pendingActions.slice(),
      getLogs: () => logs.slice(),
      getWorklog: () => worklog.slice(),
      clearLogs,
      clearWorklog
    };
  }

  /**
   * 注入到后台 <webview> 内的零轮询被动 DOM 静默探针脚本。
   * 仅通过 console.debug 输出极短结构化信号，不修改页面任何业务逻辑。
   */
  const SPA_STREAM_PROBE_SCRIPT = `(() => {
    if (window.__wbAutoProbeInstalled) return;
    window.__wbAutoProbeInstalled = true;
    const PREFIX = "__WB_AUTO_SIGNAL__:";
    const ERROR_RE = /(生成失败|请求失败|网络异常|服务异常|报错|超时|登录已过期|error|failed)/i;
    let burstCount = 0;
    let runningEmitted = false;
    let settleTimer = null;
    let lastEmitAt = 0;
    const emit = (status, detail) => {
      const now = Date.now();
      if (status === "running" && now - lastEmitAt < 1800) return;
      lastEmitAt = now;
      try { console.debug(PREFIX + JSON.stringify({ status, detail: String(detail || "").slice(0, 80) })); } catch {}
    };
    const observer = new MutationObserver((mutations) => {
      if (!mutations || !mutations.length) return;
      let addedChars = 0;
      let errorText = "";
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === "characterData") {
          addedChars += (m.target?.nodeValue || "").length;
        } else if (m.addedNodes && m.addedNodes.length) {
          for (let j = 0; j < m.addedNodes.length; j++) {
            const node = m.addedNodes[j];
            if (node.nodeType === 1) {
              const cls = String(node.className || "");
              const role = node.getAttribute ? String(node.getAttribute("role") || "") : "";
              const txt = String(node.textContent || "").trim();
              addedChars += Math.min(txt.length, 400);
              if (!errorText && (role === "alert" || /error|danger|fail/i.test(cls)) && ERROR_RE.test(txt)) {
                errorText = txt.slice(0, 60);
              }
            } else if (node.nodeType === 3) {
              addedChars += (node.nodeValue || "").length;
            }
          }
        }
      }
      if (errorText) {
        if (settleTimer) clearTimeout(settleTimer);
        burstCount = 0;
        runningEmitted = false;
        emit("attention", errorText);
        return;
      }
      if (addedChars < 24) return;
      burstCount += 1;
      if (burstCount >= 3 && !runningEmitted) {
        runningEmitted = true;
        emit("running", "页面内容正在持续更新");
      }
      if (settleTimer) clearTimeout(settleTimer);
      if (burstCount >= 3) {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          burstCount = 0;
          runningEmitted = false;
          emit("done", "内容更新完毕，结果已就绪");
        }, 3200);
      }
    });
    const start = () => {
      if (!document.body) return;
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    };
    if (document.body) start();
    else window.addEventListener("DOMContentLoaded", start, { once: true });
  })();`;

  function parseProbeConsoleMessage(message) {
    const prefix = "__WB_AUTO_SIGNAL__:";
    const text = String(message || "");
    if (!text.startsWith(prefix)) return null;
    try {
      const parsed = JSON.parse(text.slice(prefix.length));
      if (!parsed || typeof parsed !== "object") return null;
      if (!Object.prototype.hasOwnProperty.call(STATUS_PRIORITY, parsed.status)) return null;
      return {
        status: parsed.status,
        detail: String(parsed.detail || "").slice(0, 120)
      };
    } catch {
      return null;
    }
  }

  return {
    DEFAULT_RULES,
    STATUS_PRIORITY,
    makePageKey,
    buildDefaultRuleState,
    classifyTitleSignal,
    classifyIncomingArtifact,
    planBatchDispatch,
    getIsoWeekKey,
    shouldSuggestWeeklyReportDraft,
    buildAutomationReportDigest,
    createAutomationStore,
    SPA_STREAM_PROBE_SCRIPT,
    parseProbeConsoleMessage
  };
});
