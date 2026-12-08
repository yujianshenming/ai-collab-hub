"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DEFAULT_RULES,
  classifyTitleSignal,
  classifyIncomingArtifact,
  planBatchDispatch,
  shouldSuggestWeeklyReportDraft,
  buildAutomationReportDigest,
  createAutomationStore,
  parseProbeConsoleMessage
} = require("../automation-engine.js");

test("tracks multiple sessions and sub-pages with priority sorting and sidebar aggregation", () => {
  const store = createAutomationStore();
  store.updatePageState({ tabId: "s1", pageId: "p1", tabName: "公司主页1", pageName: "AI教学中心", status: "running", isVisible: false, now: 1000 });
  store.updatePageState({ tabId: "s3", pageId: "p2", tabName: "公司主页3", pageName: "能力训练", status: "done", isVisible: false, detail: "生成完毕", now: 2000 });
  store.updatePageState({ tabId: "s3", pageId: "p3", tabName: "公司主页3", pageName: "课程资源库", status: "attention", isVisible: false, detail: "请求超时", now: 1500 });

  const summary = store.getRadarSummary();
  assert.equal(summary.totalTracked, 3);
  assert.equal(summary.runningCount, 1);
  assert.equal(summary.doneUnreadCount, 1);
  assert.equal(summary.attentionCount, 1);
  assert.equal(summary.actionableCount, 2);

  // attention ranks before done, which ranks before running
  assert.equal(summary.items[0].pageId, "p3");
  assert.equal(summary.items[1].pageId, "p2");
  assert.equal(summary.items[2].pageId, "p1");

  const s3Bucket = summary.byTab.get("s3");
  assert.equal(s3Bucket.total, 2);
  assert.equal(s3Bucket.doneUnread, 1);
  assert.equal(s3Bucket.attention, 1);
});

test("marking a sub-page seen clears unread done count without deleting tracking", () => {
  const store = createAutomationStore();
  store.updatePageState({ tabId: "s3", pageId: "p2", tabName: "公司主页3", pageName: "能力训练", status: "done", isVisible: false, now: 1000 });
  assert.equal(store.getRadarSummary().doneUnreadCount, 1);

  assert.equal(store.markPageSeen("s3", "p2", 2000), true);
  assert.equal(store.getRadarSummary().doneUnreadCount, 0);
  assert.equal(store.getRadarSummary().totalTracked, 1);

  assert.equal(store.removePage("s3", "p2"), true);
  assert.equal(store.getRadarSummary().totalTracked, 0);
});

test("parses passive SPA stream probe messages and rejects non-signal console noise", () => {
  assert.equal(parseProbeConsoleMessage("normal console log"), null);
  assert.equal(parseProbeConsoleMessage("__WB_AUTO_SIGNAL__:not-json"), null);
  assert.deepEqual(
    parseProbeConsoleMessage('__WB_AUTO_SIGNAL__:{"status":"done","detail":"内容更新完毕"}'),
    { status: "done", detail: "内容更新完毕" }
  );
  assert.equal(classifyTitleSignal("能力训练 - 批阅完成"), "done");
  assert.equal(classifyTitleSignal("502 Bad Gateway - 服务报错"), "attention");
  assert.equal(classifyTitleSignal("AI教学中心"), null);
});

test("persists rule toggles and formats invisible worklog for weekly report", () => {
  const store = createAutomationStore();
  assert.equal(DEFAULT_RULES.length >= 5, true);
  assert.equal(store.isRuleEnabled("auto-worklog"), true);

  store.appendWorklog({ session: "公司主页3", summary: "完成并验收「能力训练-AI教学中心」", timestamp: 1000 });
  store.appendWorklog({ session: "公司主页1", summary: "完成并验收「课程资源库」", timestamp: 2000 });

  const markdown = store.formatWorklogForWeeklyReport();
  assert.match(markdown, /- \[公司主页1\] 完成并验收「课程资源库」/);
  assert.match(markdown, /- \[公司主页3\] 完成并验收「能力训练-AI教学中心」/);

  assert.equal(store.toggleRule("auto-worklog"), false);
  assert.equal(store.appendWorklog({ session: "公司主页2", summary: "不应写入" }), null);
  const exported = store.exportRuleState();
  assert.equal(exported["auto-worklog"].enabled, false);
});

test("classifies incoming task folder files into exact pipeline modules", () => {
  assert.equal(classifyIncomingArtifact("计算机网络-评分标准.docx").targetModule, "homework-injector");
  assert.equal(classifyIncomingArtifact("2026秋季-学生作业提交包.zip").targetModule, "homework-variance");
  assert.equal(classifyIncomingArtifact("市场营销能力训练脚本.md").targetModule, "task-center");
  assert.equal(classifyIncomingArtifact("notes.txt").kind, "generic");
});

test("plans round-robin batch dispatch across selected sessions and ignores non-http lines", () => {
  const plan = planBatchDispatch({
    urls: [
      "https://example.com/1",
      "not-a-url",
      "https://example.com/2",
      "https://example.com/3",
      "http://localhost:3000/4"
    ],
    sessionIds: ["s1", "s2"]
  });
  assert.equal(plan.length, 4);
  assert.deepEqual(plan.map((p) => p.tabId), ["s1", "s2", "s1", "s2"]);
  assert.equal(plan[3].url, "http://localhost:3000/4");
});

test("suggests Friday afternoon weekly report draft once per ISO week and merges tasks + worklog", () => {
  const friday3pm = new Date(2026, 11, 11, 15, 0, 0).getTime(); // Fri Dec 11 2026 15:00 local
  const monday10am = new Date(2026, 11, 7, 10, 0, 0).getTime(); // Mon Dec 7 2026 10:00 local
  const first = shouldSuggestWeeklyReportDraft({ now: friday3pm, completedTasksCount: 2, worklogCount: 1 });
  assert.equal(first.suggest, true);
  const duplicate = shouldSuggestWeeklyReportDraft({
    now: friday3pm,
    completedTasksCount: 2,
    worklogCount: 1,
    lastSuggestedWeekKey: first.weekKey
  });
  assert.equal(duplicate.suggest, false);
  assert.equal(shouldSuggestWeeklyReportDraft({ now: monday10am, completedTasksCount: 5, worklogCount: 2 }).suggest, false);

  const digest = buildAutomationReportDigest({
    weeklyTasks: [
      { title: "完成能力训练验收", school: "A校", course: "导论", status: "completed", archived: false },
      { title: "未完成项", status: "pending", archived: false }
    ],
    worklog: [
      { session: "公司主页3", summary: "完成并验收「能力训练-AI教学中心」" }
    ]
  });
  assert.match(digest, /- \[A校 \/ 导论\] 完成能力训练验收/);
  assert.match(digest, /- \[公司主页3\] 完成并验收「能力训练-AI教学中心」/);
  assert.doesNotMatch(digest, /未完成项/);
});

test("pendingActions queue deduplicates by dedupeKey and supports dismissal", () => {
  const store = createAutomationStore();
  const a1 = store.pushPendingAction({ dedupeKey: "k1", title: "新评分标准", targetModule: "homework-injector" });
  const dup = store.pushPendingAction({ dedupeKey: "k1", title: "重复项", targetModule: "homework-injector" });
  assert.ok(a1);
  assert.equal(dup, null);
  assert.equal(store.getPendingActions().length, 1);
  assert.equal(store.dismissPendingAction(a1.id), true);
  assert.equal(store.getPendingActions().length, 0);
});
