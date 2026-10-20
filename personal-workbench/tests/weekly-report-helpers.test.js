const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadWeeklyReportHelpers() {
  const rendererPath = path.resolve(__dirname, "..", "renderer.js");
  const source = fs.readFileSync(rendererPath, "utf8");

  const start = source.indexOf("function getIsoWeekNumber(date = new Date()) {");
  const endMarker = "window.normalizeWeeklyReportDefaults = normalizeWeeklyReportDefaults;";
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, "renderer.js should contain getIsoWeekNumber");
  assert.notEqual(end, -1, "renderer.js should expose weekly report helpers on window");

  const sliceEnd = end + endMarker.length;
  const block = source.slice(start, sliceEnd);

  const sandbox = {
    window: { WeeklyReportTemplate: require("../weekly-report-template") },
    console,
    Date,
    Math,
    String,
    Number,
    Array,
    Object,
    Map,
    Boolean
  };
  vm.runInNewContext(block, sandbox, { filename: rendererPath });
  return sandbox.window;
}

const helpers = loadWeeklyReportHelpers();

test("applyReportTitlePattern falls back to M{month}W{weekOfMonth}周报", () => {
  const title = helpers.applyReportTitlePattern("2026-W29", "");
  assert.match(title, /^M\d+W\d+周报$/);
});

test("applyReportTitlePattern expands known placeholders", () => {
  const title = helpers.applyReportTitlePattern(
    "2026-W29",
    "{period} / {year}-W{isoWeek} / M{month}W{weekOfMonth}"
  );
  assert.equal(title.includes("2026-W29"), true);
  assert.equal(title.includes("2026-W"), true);
  assert.match(title, /M\d+W\d+/);
});

test("shiftReportPeriod moves by whole ISO weeks", () => {
  const next = helpers.shiftReportPeriod("2026-W29", 1);
  const prev = helpers.shiftReportPeriod("2026-W29", -1);
  assert.equal(next, "2026-W30");
  assert.equal(prev, "2026-W28");
});

test("normalizeWeeklyReportDefaults trims and clamps dirty input", () => {
  const normalized = helpers.normalizeWeeklyReportDefaults({
    author: "  刘毅  ",
    titlePattern: "  {period}周报  ",
    extra: "drop-me"
  });
  assert.equal(normalized.author, "刘毅");
  assert.equal(normalized.titlePattern, "{period}周报");
  const empty = helpers.normalizeWeeklyReportDefaults(null);
  assert.equal(empty.author, "");
  assert.equal(empty.titlePattern, "");
});

function reportState(extra = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const sandbox = {
    window: { WeeklyReportTemplate: require("../weekly-report-template"), workbench: {} },
    console, Date, Math, String, Number, Array, Object, Map, Boolean, Set, Promise,
    weeklyReports: [], weeklyReportsLoadedSuccessfully: true, activeWeeklyReport: null,
    weeklyTasks: [], elements: {},
    taskSubtasks: (task) => task.subtasks || [],
    taskTypeLabel: (value) => value,
    isoWeekKeyFromYmd: (value) => value === "2026-09-01" ? "2026-W36" : "",
    showToast: () => {}, updateTopbarForActive: () => {}, ...extra
  };
  vm.createContext(sandbox);
  vm.runInContext(source.slice(source.indexOf("function getIsoWeekNumber(date = new Date()) {"), source.indexOf("function setupTokenboxEvents() {")), sandbox);
  return sandbox;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test("row normalization retains custom values and intentional empty notes", () => {
  const state = reportState();
  const row = state.normalizeReportRow({ course: "课程", note: "", cells: { custom_owner: "负责人" } });
  assert.deepEqual(plain(row.cells), { custom_owner: "负责人" });
  const updated = state.reportRowFromTask({ id: "a", note: "源备注", subtasks: [] }, row);
  assert.equal(updated.note, "");
  assert.deepEqual(plain(updated.cells), { custom_owner: "负责人" });
});

test("backlog includes every prior week below 100 percent, not current or future or completed", () => {
  const pending = [{ status: "pending" }];
  const state = reportState({ weeklyTasks: [
    { id: "old1", periodKey: "2026-W35", status: "paused", subtasks: pending },
    { id: "old2", dueDate: "2026-09-01", status: "pending", subtasks: pending },
    { id: "year", periodKey: "2025-W52", status: "pending", subtasks: pending },
    { id: "current", periodKey: "2026-W39", subtasks: pending },
    { id: "future", periodKey: "2026-W40", subtasks: pending },
    { id: "done", periodKey: "2026-W35", status: "completed", subtasks: pending },
    { id: "full", periodKey: "2026-W35", subtasks: [{ status: "done" }] },
    { id: "archived", periodKey: "2026-W35", archived: true, subtasks: pending },
    { id: "unknown", subtasks: pending }
  ] });
  assert.equal(typeof state.generateReportBacklogFromTasks, "function");
  const rows = state.generateReportBacklogFromTasks({ periodKey: "2026-W39", backlogRows: [] });
  assert.deepEqual(plain(rows.map((row) => row.sourceTaskId)), ["old1", "old2", "year"]);
});

test("backlog refresh preserves manual, orphan, cleared notes and custom cells", () => {
  const state = reportState({ weeklyTasks: [{ id: "old", periodKey: "2026-W35", note: "源备注", subtasks: [{ status: "pending" }] }] });
  const rows = state.generateReportBacklogFromTasks({ periodKey: "2026-W39", backlogRows: [
    { id: "r", sourceTaskId: "old", note: "", cells: { custom_owner: "手填" } },
    { id: "orphan", sourceTaskId: "gone", note: "保留" },
    { id: "manual", note: "手动" }
  ] });
  assert.deepEqual(plain(rows.map((row) => row.id)), ["r", "orphan", "manual"]);
  assert.equal(rows[0].note, "");
  assert.equal(rows[0].cells.custom_owner, "手填");
});

test("new reports get independent defaults while missing-template reports remain legacy", () => {
  const state = reportState();
  const old = state.normalizeWeeklyReport({ periodKey: "2026-W35", rows: [{ note: "旧内容" }] });
  assert.equal(Object.hasOwn(old, "template"), false, "旧周报不得被写入 template 字段");
  assert.equal(Object.hasOwn(old, "backlogRows"), false, "旧周报不得被补上 backlogRows");
  assert.equal(Object.hasOwn(old.rows[0], "cells"), false, "旧周报的行结构必须保持不变");
  assert.equal(state.window.WeeklyReportTemplate.templateForReport(old).version, 1);
  assert.equal(old.rows[0].note, "旧内容");
  const fresh = state.newWeeklyReport("2026-W39");
  assert.equal(fresh.template.version, 2);
  assert.deepEqual(plain(fresh.backlogRows), []);
  fresh.template.workTitle = "改动";
  assert.notEqual(state.newWeeklyReport("2026-W40").template.workTitle, "改动");
});

test("failed report save never mutates saved list and remains dirty", async () => {
  const saved = { periodKey: "2026-W39", title: "已保存", rows: [] };
  const state = reportState({ weeklyReports: [saved], activeWeeklyReport: { ...saved, title: "未保存修改" } });
  state.window.workbench.writeWeeklyReports = async () => { throw new Error("disk unavailable"); };
  vm.runInContext("weeklyReportDirty = true", state);
  await assert.rejects(state.persistWeeklyReport(), /disk unavailable/);
  assert.equal(state.weeklyReports[0].title, "已保存");
  assert.equal(state.activeWeeklyReport.title, "未保存修改");
  assert.equal(vm.runInContext("weeklyReportDirty", state), true);
});

test("switching to a saved report clones it before edits", async () => {
  const state = reportState({ weeklyReports: [{ periodKey: "2026-W35", rows: [{ note: "旧值" }] }], activeWeeklyReport: { periodKey: "2026-W39" } });
  await state.switchWeeklyReportPeriod("2026-W35");
  state.activeWeeklyReport.rows[0].note = "新值";
  assert.equal(state.weeklyReports[0].rows[0].note, "旧值");
});

test("preference writes propagate disk errors rather than claiming success", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "main.js"), "utf8");
  const start = source.indexOf("function saveWorkbenchPrefs(prefs) {");
  const end = source.indexOf("function loadWorkbenchPrefs()", start);
  const sandbox = {
    console: { warn() {} }, normalizeWorkbenchPrefs: (prefs) => prefs,
    workbenchPrefsPath: () => "isolated-preferences.json",
    fs: { writeFileSync() { throw new Error("disk unavailable"); } }
  };
  vm.createContext(sandbox);
  vm.runInContext(source.slice(start, end), sandbox);
  assert.throws(() => sandbox.saveWorkbenchPrefs({ weeklyReportDefaults: {} }), /disk unavailable/);
});
