const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const JSZip = require("jszip");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

// Run directly with node. Only synthetic files under isolateWeeklyTasks' temp root
// are read/written. Renderer actions always use real clicks/fill/keyboard events.
const ROOT = path.resolve(__dirname, "..");
const TIMEOUT = 8000;
const ROW = "tr[data-report-row-index]";
const TEXT_FIELDS = ["intro", "workTitle", "workDescription", "nonQuantifiedTitle", "backlogTitle", "backlogDescription", "issuesTitle", "issuesDescription"];
const EDITED = Object.fromEntries(TEXT_FIELDS.map((field) => [field, `Synthetic template ${field}`]));
let passed = 0;
let failed = 0;
function check(name) { passed++; console.log(`[PASS] ${name}`); }

// Local calendar day -> UTC Thursday avoids DST, Sunday, and ISO-year boundaries.
function periodAt(date, offset = 0) {
  const thursday = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  thursday.setUTCDate(thursday.getUTCDate() + offset * 7 + 4 - (thursday.getUTCDay() || 7));
  const year = thursday.getUTCFullYear();
  const week = Math.ceil(((thursday - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}
function sundayOf(period) {
  const [year, week] = period.split("-W").map(Number);
  const date = new Date(Date.UTC(year, 0, 4));
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() || 7) + week * 7);
  return date.toISOString().slice(0, 10);
}
function fixture() {
  const now = new Date();
  const periods = Object.fromEntries([["current", 0], ["previous", -1], ["older", -3], ["oldest", -8], ["next", 1], ["later", 2]].map(([name, offset]) => [name, periodAt(now, offset)]));
  const task = (id, periodKey, status = "pending", done = 1) => ({
    id, periodKey, school: `Synthetic school ${id}`, course: `Synthetic course ${id}`,
    taskType: "capability-edit", quantity: 2, status, dueDate: sundayOf(periodKey),
    completedAt: status === "completed" ? now.toISOString() : "",
    note: `Source note ${id}`, taskFolder: "", chatLogPath: "", reportPath: "",
    subtasks: [{ index: 1, status: done > 0 ? "done" : "pending" }, { index: 2, status: done > 1 ? "done" : "pending" }]
  });
  const tasks = [
    task("current", periods.current), task("prior", periods.previous),
    task("older", periods.older, "paused"), task("oldest", periods.oldest, "running", 0),
    // Keep the completed record through startup's purge, while its source week is old.
    task("completed", periods.older, "completed", 2),
    task("hundred-percent", periods.oldest, "paused", 2), task("future", periods.next)
  ];
  const legacy = {
    id: `report-${periods.previous}`, periodKey: periods.previous,
    title: "Synthetic legacy report", author: "Synthetic author", dateRange: "Synthetic legacy range",
    rows: [{ id: "legacy-source-row", sourceTaskId: "prior", course: "Legacy saved course", school: "Legacy saved school", taskName: "Legacy task", progress: "50%", quantity: "2", status: "已暂停", note: "Legacy saved note" }],
    nonQuantified: [{ id: "legacy-nonquantified", text: "Legacy supplemental text" }],
    issues: [{ id: "legacy-issue", text: "Legacy issue text" }],
    createdAt: now.toISOString(), updatedAt: now.toISOString()
  };
  return { periods, tasks, legacy };
}
async function listen(server) {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return server.address().port;
}
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function fileBytes(file) { return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null; }

// Electron's strict script-src blocks waitForFunction's internal eval. Poll DOM
// properties with a literal function instead; do not bypass or weaken app CSP.
async function waitForUi(ctx, condition) {
  await ctx.page.evaluate(({ condition, timeout }) => new Promise((resolve, reject) => {
    let frame;
    const timer = setTimeout(() => { cancelAnimationFrame(frame); reject(new Error(`UI condition timed out: ${JSON.stringify(condition)}`)); }, timeout);
    const inspect = () => {
      const period = document.querySelector("#report-period")?.value;
      const active = document.querySelector(".report-history-item.active");
      const ready = !condition.initialized || (typeof window.workbench?.readWeeklyReports === "function" && /^\d{4}-W\d{2}$/.test(period || ""));
      const selected = !condition.period || (period === condition.period && (!active || active.dataset.reportPeriod === condition.period));
      const saved = !condition.saved || document.querySelector("#report-save-state")?.textContent.trim() === "已保存";
      const focused = !condition.focus || document.activeElement?.id === condition.focus;
      if (ready && selected && saved && focused) { clearTimeout(timer); resolve(); }
      else frame = requestAnimationFrame(inspect);
    };
    inspect();
  }), { condition, timeout: TIMEOUT });
}

async function launch(ctx) {
  const env = {
    ...process.env,
    PERSONAL_WORKBENCH_USER_DATA: ctx.userData,
    PERSONAL_WORKBENCH_WEEKLY_TASKS_PATH: ctx.tasksPath,
    PERSONAL_WORKBENCH_DOWNLOAD_ROOT: ctx.downloadRoot,
    PERSONAL_WORKBENCH_LOCAL_SERVER_PORT: String(await freePort()),
    PERSONAL_WORKBENCH_LLM_API_KEY: "",
    PERSONAL_WORKBENCH_LLM_BASE_URL: "",
    PERSONAL_WORKBENCH_HERMES_DB: path.join(ctx.home, "absent-state.db"),
    USERPROFILE: ctx.home, HOME: ctx.home, APPDATA: ctx.home, LOCALAPPDATA: ctx.home
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  ctx.app = await electron.launch({
    executablePath: path.join(ROOT, "node_modules", "electron", "dist", "electron.exe"),
    args: [".", `--proxy-server=http://127.0.0.1:${ctx.proxyPort}`, "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-background-networking"],
    cwd: ROOT, env, timeout: 30000
  });
  // The loopback sink above is active from process start, before any page loads.
  // Also block session requests (including future webviews) and main-process HTTP.
  await ctx.app.evaluate(({ app, session, webContents, clipboard, dialog }, options) => {
    const fs = process.getBuiltinModule("fs");
    const path = process.getBuiltinModule("path");
    if (path.resolve(app.getPath("userData")) !== path.resolve(options.userData)) throw new Error("Refusing non-isolated Electron profile");
    const installed = new WeakSet();
    const block = (target) => {
      if (installed.has(target)) return;
      installed.add(target);
      target.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (_details, callback) => callback({ cancel: true }));
    };
    block(session.defaultSession);
    webContents.getAllWebContents().forEach((contents) => block(contents.session));
    app.on("web-contents-created", (_event, contents) => block(contents.session));
    for (const name of ["http", "https"]) {
      const module = process.getBuiltinModule(name);
      module.request = module.get = () => { throw new Error("Network forbidden in weekly report E2E"); };
    }
    globalThis.fetch = async () => { throw new Error("Network forbidden in weekly report E2E"); };
    const originalWrite = fs.writeFileSync;
    const originalClipboardWrite = clipboard.write;
    const originalSaveDialog = dialog.showSaveDialog;
    const state = globalThis.__weeklyReportManagementE2E = {
      failPrefs: false, prefsFailures: 0, clipboard: null, exportTarget: null, dialogs: [], writes: []
    };
    // Capture synthetic copy output without reading or overwriting the user's clipboard.
    clipboard.write = (value) => { state.clipboard = { text: value.text || "", html: value.html || "" }; };
    dialog.showSaveDialog = async (...args) => {
      const options = args[args.length - 1];
      if (!state.exportTarget) throw new Error("Unexpected native save dialog");
      const target = state.exportTarget;
      state.exportTarget = null;
      if (path.dirname(target) !== optionsRoot) throw new Error("Export escaped isolated root");
      state.dialogs.push({ extension: path.extname(options.defaultPath), target });
      return { canceled: false, filePath: target };
    };
    const optionsRoot = options.exports;
    fs.writeFileSync = function (target, ...args) {
      const filename = typeof target === "string" ? path.resolve(target) : "";
      const prefsPath = path.join(options.userData, "workbench-prefs.json");
      if (state.failPrefs && (filename === prefsPath || filename.startsWith(`${prefsPath}.`))) {
        state.prefsFailures++;
        throw Object.assign(new Error("Synthetic preferences write failure"), { code: "EACCES" });
      }
      const result = originalWrite.call(this, target, ...args);
      if (path.dirname(filename) === optionsRoot) state.writes.push(filename);
      return result;
    };
    state.restore = () => { fs.writeFileSync = originalWrite; clipboard.write = originalClipboardWrite; dialog.showSaveDialog = originalSaveDialog; };
  }, { userData: ctx.userData, exports: ctx.exports });
  const page = ctx.page = await ctx.app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(TIMEOUT);
  page.on("pageerror", (error) => ctx.errors.push(error.message));
  await page.waitForLoadState("domcontentloaded");
  await waitForUi(ctx, { initialized: true });
  await page.locator("#nav-weekly-report").click();
  await page.locator("#weekly-report-view").waitFor({ state: "visible" });
  // report-period is populated only after loadWeeklyTasks -> loadWeeklyReports.
  if (!ctx.baseline) {
    assert.equal(await page.locator("#report-period").inputValue(), ctx.periods.current, "Fixture and app must agree on the current ISO week");
    await history(ctx, ctx.periods.previous).waitFor({ state: "visible" });
    ctx.baseline = fs.readFileSync(ctx.tasksPath);
    assert.equal(readJson(ctx.tasksPath).length, ctx.tasks.length);
    check(`${ctx.name}: real app initialized with isolated tasks, reports and blocked network`);
  } else {
    assertTasksUnchanged(ctx);
  }
}
async function close(ctx) {
  if (!ctx.app) return;
  try { await ctx.app.evaluate(() => globalThis.__weeklyReportManagementE2E?.restore()); }
  finally { await ctx.app.close(); ctx.app = null; }
}
function assertTasksUnchanged(ctx) {
  assert.deepEqual(fs.readFileSync(ctx.tasksPath), ctx.baseline, "Report actions must not mutate the post-load source-task file");
}
function reports(ctx) { return readJson(ctx.reportsPath); }
function saved(ctx, period = ctx.periods.current) {
  const matches = reports(ctx).filter((report) => report.periodKey === period);
  assert.equal(matches.length, 1, `Exactly one saved report for ${period}`);
  return matches[0];
}
function history(ctx, period) { return ctx.page.locator(`.report-history-item[data-report-period="${period}"]`); }
function rows(ctx, table = "work") { return ctx.page.locator(`${table === "work" ? "#report-rows-body" : "#report-backlog-body"} ${ROW}`); }
function field(row, name) { return row.locator(`[data-report-field="${name}"]`); }
async function rowFor(ctx, table, course) {
  const candidates = rows(ctx, table);
  const values = await candidates.locator('[data-report-field="course"]').evaluateAll((inputs) => inputs.map((input) => input.value));
  const index = values.indexOf(course);
  assert.notEqual(index, -1, `${table} must contain ${course}; actual ${JSON.stringify(values)}`);
  return candidates.nth(index);
}
async function save(ctx) {
  await ctx.page.locator("#report-save").click();
  await waitForUi(ctx, { saved: true });
  assertTasksUnchanged(ctx);
}
async function jump(ctx, period) {
  if (await ctx.page.locator("#report-period").inputValue() === period) return;
  await ctx.page.locator("#report-period").fill(period);
  await ctx.page.locator("#report-period").press("Tab");
  await waitForUi(ctx, { period });
}
async function nativeDialog(ctx, selector) {
  const dialog = ctx.page.locator(selector);
  await dialog.waitFor({ state: "visible" });
  assert.equal(await dialog.evaluate((node) => node instanceof HTMLDialogElement && node.open && node.matches(":modal")), true, `${selector} must be a native modal dialog`);
}
async function confirm(ctx, accept, expectedMessage) {
  await nativeDialog(ctx, "#report-confirm-dialog");
  const message = await ctx.page.locator("#report-confirm-message").innerText();
  assert.ok(message.trim(), "Confirmation must describe the action");
  if (expectedMessage) assert.ok(message.includes(expectedMessage), `Confirmation identifies ${expectedMessage}`);
  await ctx.page.locator(accept ? "#report-confirm-accept" : "#report-confirm-cancel").click();
  await ctx.page.locator("#report-confirm-dialog").waitFor({ state: "hidden" });
}
async function openTemplate(ctx) {
  await ctx.page.locator("#report-template-settings").click();
  await nativeDialog(ctx, "#report-template-dialog");
}
async function templateDraft(ctx) {
  return ctx.page.locator("#report-template-dialog").evaluate((dialog) => ({
    ...Object.fromEntries(Array.from(dialog.querySelectorAll("[data-template-field]"), (input) => [input.dataset.templateField, input.value])),
    columns: Object.fromEntries(["work", "backlog"].map((table) => [table,
      Array.from(dialog.querySelectorAll(`[data-template-table="${table}"] [data-template-column-id]`), (row) => ({ id: row.dataset.templateColumnId, label: row.querySelector("[data-template-column-label]").value }))]))
  }));
}
function column(ctx, table, id) { return ctx.page.locator(`[data-template-table="${table}"] [data-template-column-id="${id}"]`); }
async function addColumn(ctx, table, label) {
  const before = (await templateDraft(ctx)).columns[table].map((item) => item.id);
  await ctx.page.locator(`[data-template-add-column="${table}"]`).click();
  const added = (await templateDraft(ctx)).columns[table].filter((item) => !before.includes(item.id));
  assert.equal(added.length, 1, "Add creates exactly one stable column ID");
  assert.match(added[0].id, /^custom_[A-Za-z0-9_-]+$/);
  await column(ctx, table, added[0].id).locator("[data-template-column-label]").fill(label);
  return added[0].id;
}
async function saveTemplate(ctx) {
  await ctx.page.locator("#report-template-save").click();
  await ctx.page.locator("#report-template-dialog").waitFor({ state: "hidden" });
}
async function applyTemplate(ctx, accept = true) {
  await ctx.page.locator("#report-apply-template").click();
  await confirm(ctx, accept);
}
async function copy(ctx, selector) {
  // Observe the real renderer -> IPC -> clipboard boundary, with no renderer
  // method calls and no reads/writes of the system clipboard.
  await ctx.app.evaluate(({ clipboard }) => {
    const state = globalThis.__weeklyReportManagementE2E;
    state.clipboardResult = new Promise((resolve) => {
      clipboard.write = (value) => {
        state.clipboard = { text: value.text || "", html: value.html || "" };
        resolve(state.clipboard);
      };
    });
  });
  const reply = ctx.app.evaluate((_electron, timeout) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Copy click did not reach native clipboard boundary")), timeout);
    globalThis.__weeklyReportManagementE2E.clipboardResult.then((value) => { clearTimeout(timer); resolve(value); });
  }), TIMEOUT);
  const [output] = await Promise.all([reply, ctx.page.locator(selector).click()]);
  return output;
}

async function historyFlow(ctx) {
  const { page, periods } = ctx;
  await jump(ctx, periods.previous);
  assert.equal(await page.locator("#report-title").inputValue(), ctx.legacy.title);
  assert.equal(await page.locator("#report-backlog-panel").isVisible(), false, "Legacy report must not gain a backlog panel");
  assert.match(await page.locator("#report-preview").innerText(), /一、本周工作内容/);
  assert.match(await page.locator("#report-preview").innerText(), /Legacy saved note/);
  assert.deepEqual(saved(ctx, periods.previous), ctx.legacy);
  check("legacy snapshot loads unchanged without auto-upgrading its layout");

  await jump(ctx, periods.current);
  await page.locator("#report-generate").click();
  await page.locator("#report-title").fill("Synthetic current report");
  await save(ctx);
  const current = saved(ctx);
  await history(ctx, periods.previous).locator('[data-report-history-action="edit"]').click();
  await waitForUi(ctx, { focus: "report-title" });
  assert.equal(await page.locator("#report-period").inputValue(), periods.previous);
  await page.locator("#report-title").fill("Explicitly edited legacy report");
  await field(rows(ctx).first(), "note").fill("Explicit historical note");
  await save(ctx);
  const edited = saved(ctx, periods.previous);
  assert.equal(edited.id, ctx.legacy.id);
  assert.equal(edited.title, "Explicitly edited legacy report");
  assert.equal(edited.rows[0].note, "Explicit historical note");
  assert.equal(Object.hasOwn(edited, "template"), false, "Saving legacy edits does not assign a new template");
  assert.deepEqual(edited.nonQuantified, ctx.legacy.nonQuantified);
  assert.deepEqual(saved(ctx), current);
  assert.equal(reports(ctx).length, 2);
  check("history edit focuses title and saves an upsert without upgrading or modifying another week");

  await jump(ctx, periods.current);
  const beforeDelete = fileBytes(ctx.reportsPath);
  await history(ctx, periods.previous).locator('[data-report-history-action="delete"]').click();
  await confirm(ctx, false, periods.previous);
  assert.equal(fileBytes(ctx.reportsPath), beforeDelete);
  assert.equal(await page.locator("#report-period").inputValue(), periods.current);
  await history(ctx, periods.previous).locator('[data-report-history-action="delete"]').click();
  await nativeDialog(ctx, "#report-confirm-dialog");
  await page.keyboard.press("Escape");
  await page.locator("#report-confirm-dialog").waitFor({ state: "hidden" });
  assert.equal(fileBytes(ctx.reportsPath), beforeDelete);
  check("delete Cancel and Escape leave report storage and active report untouched");

  await history(ctx, periods.previous).locator('[data-report-history-action="delete"]').click();
  await confirm(ctx, true, periods.previous);
  await history(ctx, periods.previous).waitFor({ state: "detached" });
  assert.deepEqual(reports(ctx), [current]);
  assert.equal(await page.locator("#report-title").inputValue(), current.title);
  assertTasksUnchanged(ctx);
  check("confirmed noncurrent deletion removes only the selected report, not source tasks");

  await jump(ctx, periods.next);
  await page.locator("#report-title").fill("Synthetic next report");
  await save(ctx);
  await jump(ctx, periods.current);
  await history(ctx, periods.current).locator('[data-report-history-action="delete"]').click();
  await confirm(ctx, true, periods.current);
  await history(ctx, periods.current).waitFor({ state: "detached" });
  assert.equal(await page.locator("#report-period").inputValue(), periods.current);
  assert.equal(await rows(ctx).count(), 0);
  assert.equal(await rows(ctx, "backlog").count(), 0);
  assert.equal((await page.locator("#report-save-state").innerText()).trim(), "未保存");
  assert.notEqual(await page.locator("#report-title").inputValue(), current.title);
  await jump(ctx, periods.next);
  await jump(ctx, periods.current);
  assert.deepEqual(reports(ctx).map((report) => report.periodKey), [periods.next], "Switching must not auto-save a deleted empty draft");
  await close(ctx);
  await launch(ctx);
  assert.deepEqual(reports(ctx).map((report) => report.periodKey), [periods.next]);
  assert.equal(await rows(ctx).count(), 0);
  check("current deletion opens an empty unsaved draft and stays deleted after switching and restart");

  await jump(ctx, periods.next);
  await history(ctx, periods.next).locator('[data-report-history-action="delete"]').click();
  await confirm(ctx, true, periods.next);
  await history(ctx, periods.next).waitFor({ state: "detached" });
  assert.deepEqual(reports(ctx), []);
  assert.equal((await ctx.page.locator("#report-save-state").innerText()).trim(), "未保存");
  await jump(ctx, periods.current);
  await close(ctx);
  await launch(ctx);
  assert.deepEqual(reports(ctx), []);
  assert.equal(await ctx.page.locator(".report-history-item[data-report-period]").count(), 0);
  check("last report deletion remains empty across restart without resurrecting a draft");
}

async function templateFlow(ctx) {
  const { page, periods } = ctx;
  const reportBytes = fileBytes(ctx.reportsPath);
  const prefsBytes = fileBytes(ctx.prefsPath);
  await openTemplate(ctx);
  const original = await templateDraft(ctx);
  assert.deepEqual(Object.keys(original).filter((key) => key !== "columns").sort(), [...TEXT_FIELDS].sort());
  const labels = await page.locator("[data-template-field]").evaluateAll((inputs) => inputs.map((input) => ({ field: input.dataset.templateField, labelled: Array.from(input.labels || []).some((label) => label.textContent.trim()) })));
  assert.ok(labels.every((input) => input.labelled), `Every template field needs a visible label: ${JSON.stringify(labels)}`);
  await page.locator('[data-template-field="workTitle"]').fill("Discarded title");
  await addColumn(ctx, "work", "Discarded column");
  await page.locator("#report-template-cancel").click();
  await page.locator("#report-template-dialog").waitFor({ state: "hidden" });
  await openTemplate(ctx);
  assert.deepEqual(await templateDraft(ctx), original);
  await page.locator('[data-template-field="intro"]').fill("Escape draft");
  await page.keyboard.press("Escape");
  await page.locator("#report-template-dialog").waitFor({ state: "hidden" });
  assert.equal(fileBytes(ctx.prefsPath), prefsBytes);
  assert.equal(fileBytes(ctx.reportsPath), reportBytes);
  check("native labelled template dialog discards both text and column drafts on Cancel/Escape");

  await page.locator("#report-generate").click();
  await field(rows(ctx).first(), "note").fill("Current manual note");
  await save(ctx);
  const currentBefore = saved(ctx);
  await openTemplate(ctx);
  for (const name of TEXT_FIELDS) await page.locator(`[data-template-field="${name}"]`).fill(EDITED[name]);
  await column(ctx, "work", "course").locator("[data-template-column-label]").fill("Renamed course column");
  await column(ctx, "work", "course").locator('[data-template-column-action="down"]').click();
  await column(ctx, "backlog", "note").locator('[data-template-column-action="up"]').click();
  const customWork = await addColumn(ctx, "work", "Synthetic delivery column");
  const customBacklog = await addColumn(ctx, "backlog", "Synthetic blocker owner");
  const firstDraft = await templateDraft(ctx);
  assert.deepEqual(firstDraft.columns.work.map((item) => item.id).sort(), [...original.columns.work.map((item) => item.id), customWork].sort());
  assert.equal(firstDraft.columns.work[1].id, "course");
  assert.equal(firstDraft.columns.backlog.at(-3).id, "note");
  await saveTemplate(ctx);
  assert.deepEqual(saved(ctx), currentBefore, "Saving defaults must not mutate the current saved snapshot");
  assert.deepEqual(saved(ctx, periods.previous), ctx.legacy, "Saving defaults must not upgrade a legacy report");
  await applyTemplate(ctx, false);
  assert.deepEqual(saved(ctx), currentBefore);
  assert.notEqual(await page.locator("#report-work-title").innerText(), EDITED.workTitle);
  await applyTemplate(ctx);
  assert.equal((await page.locator("#report-save-state").innerText()).trim(), "未保存");
  await save(ctx);
  const applied = saved(ctx);
  assert.deepEqual(applied.template, { version: 2, ...firstDraft });
  assert.deepEqual(applied.rows, currentBefore.rows, "Applying a template preserves source row IDs and values");
  for (const [selector, name] of [["#report-work-title", "workTitle"], ["#report-work-description", "workDescription"], ["#report-nonquantified-title", "nonQuantifiedTitle"], ["#report-issues-title", "issuesTitle"], ["#report-issues-description", "issuesDescription"]]) {
    assert.equal(await page.locator(selector).innerText(), EDITED[name]);
  }
  for (const value of Object.values(EDITED)) assert.ok((await page.locator("#report-preview").innerText()).includes(value));
  const workRow = await rowFor(ctx, "work", "Synthetic course current");
  await field(workRow, customWork).fill("Synthetic Friday delivery");
  await field(await rowFor(ctx, "backlog", "Synthetic course prior"), customBacklog).fill("Synthetic backlog owner");
  await save(ctx);
  assert.equal(saved(ctx).rows[0].cells[customWork], "Synthetic Friday delivery");
  assert.equal(saved(ctx).backlogRows.find((row) => row.sourceTaskId === "prior").cells[customBacklog], "Synthetic backlog owner");
  check("defaults save is separate from confirmed apply; renamed/reordered/custom columns retain row data");

  await openTemplate(ctx);
  await column(ctx, "work", "school").locator('[data-template-column-action="remove"]').click();
  await column(ctx, "work", customWork).locator('[data-template-column-action="remove"]').click();
  await saveTemplate(ctx);
  const beforeRemoval = saved(ctx);
  await applyTemplate(ctx);
  await save(ctx);
  const afterRemoval = saved(ctx);
  assert.equal(await field(rows(ctx).first(), "school").count(), 0);
  assert.equal(await field(rows(ctx).first(), customWork).count(), 0);
  assert.deepEqual(afterRemoval.rows, beforeRemoval.rows, "Hidden built-in and custom column values are retained");
  assert.equal(afterRemoval.rows[0].school, "Synthetic school current");
  assert.equal(afterRemoval.rows[0].cells[customWork], "Synthetic Friday delivery");
  assert.deepEqual(afterRemoval.template.columns.work.map((item) => item.id), beforeRemoval.template.columns.work.map((item) => item.id).filter((id) => id !== "school" && id !== customWork));
  check("removing columns hides them without losing their stable row data");

  const snapshot = saved(ctx);
  await jump(ctx, periods.next);
  await page.locator("#report-title").fill("New week inherits custom defaults");
  await save(ctx);
  assert.deepEqual(saved(ctx, periods.next).template, snapshot.template);
  await openTemplate(ctx);
  await page.locator('[data-template-field="workTitle"]').fill("Later default work title");
  await saveTemplate(ctx);
  assert.deepEqual(saved(ctx), snapshot);
  assert.deepEqual(saved(ctx, periods.next).template, snapshot.template);
  await jump(ctx, periods.later);
  assert.equal(await page.locator("#report-work-title").innerText(), "Later default work title");
  await jump(ctx, periods.current);
  assert.equal(await page.locator("#report-work-title").innerText(), EDITED.workTitle);
  assert.deepEqual(saved(ctx), snapshot);
  check("new weeks inherit defaults while existing saved snapshots ignore later default changes");

  await jump(ctx, periods.previous);
  assert.equal(await page.locator("#report-backlog-panel").isVisible(), false);
  assert.deepEqual(saved(ctx, periods.previous), ctx.legacy);
  await applyTemplate(ctx, false);
  assert.equal(await page.locator("#report-backlog-panel").isVisible(), false);
  await applyTemplate(ctx);
  await save(ctx);
  const upgraded = saved(ctx, periods.previous);
  assert.equal(upgraded.template.version, 2);
  assert.equal(upgraded.template.workTitle, "Later default work title");
  assert.deepEqual(upgraded.rows, ctx.legacy.rows);
  assert.deepEqual(upgraded.nonQuantified, ctx.legacy.nonQuantified);
  assert.deepEqual(upgraded.issues, ctx.legacy.issues);
  assert.equal(await page.locator("#report-backlog-panel").isVisible(), true);
  check("only explicit confirmed apply upgrades a legacy snapshot and preserves all existing content");

  await jump(ctx, periods.current);
  await openTemplate(ctx);
  const recoveredDraft = await templateDraft(ctx);
  const diskBeforeFailure = fileBytes(ctx.prefsPath);
  await page.locator('[data-template-field="workTitle"]').fill("Recovered template title");
  await ctx.app.evaluate(() => { globalThis.__weeklyReportManagementE2E.failPrefs = true; });
  try {
    await page.locator("#report-template-save").click();
    await page.locator('#report-template-error[role="alert"]').waitFor({ state: "visible" });
    assert.ok((await page.locator("#report-template-error").innerText()).trim());
    assert.equal(await page.locator("#report-template-dialog").isVisible(), true);
    assert.equal(await page.locator('[data-template-field="workTitle"]').inputValue(), "Recovered template title");
    assert.equal(fileBytes(ctx.prefsPath), diskBeforeFailure);
    assert.deepEqual(saved(ctx), snapshot);
    assert.ok(await ctx.app.evaluate(() => globalThis.__weeklyReportManagementE2E.prefsFailures > 0), "Fault must reach the real preferences filesystem write");
  } finally {
    await ctx.app.evaluate(() => { globalThis.__weeklyReportManagementE2E.failPrefs = false; });
  }
  await saveTemplate(ctx);
  await openTemplate(ctx);
  assert.deepEqual(await templateDraft(ctx), { ...recoveredDraft, workTitle: "Recovered template title" });
  await page.locator("#report-template-cancel").click();
  assert.deepEqual(saved(ctx), snapshot);
  check("failed native preference write stays visible, preserves draft/disk/snapshot and can be retried");

  await verifyExports(ctx, snapshot);
  await close(ctx);
  await launch(ctx);
  assert.deepEqual(saved(ctx), snapshot);
  assert.deepEqual(saved(ctx, periods.previous), upgraded);
  await openTemplate(ctx);
  assert.equal((await templateDraft(ctx)).workTitle, "Recovered template title");
  await ctx.page.locator("#report-template-cancel").click();
  check("template defaults and independent report snapshots survive a real Electron restart");
}

function waitForFile(file) {
  // Watch only our export directory. No sleeps, external polling, or source watching.
  let watcher;
  let timer;
  const promise = new Promise((resolve, reject) => {
    const inspect = () => { if (fs.existsSync(file) && fs.statSync(file).size > 0) resolve(); };
    watcher = fs.watch(path.dirname(file), inspect);
    timer = setTimeout(() => reject(new Error(`Native export did not create ${file}`)), TIMEOUT);
    inspect();
  });
  return promise.finally(() => { watcher?.close(); clearTimeout(timer); });
}
async function verifyExports(ctx, snapshot) {
  assert.equal(await ctx.page.evaluate(() => typeof window.WeeklyReportTemplate?.htmlBody), "function", "Shared template API is exposed in the real browser");
  for (const [table, selector, include, exclude] of [
    ["work", "#report-copy-table", "Synthetic course current", "Synthetic course prior"],
    ["backlog", "#report-copy-backlog", "Synthetic course prior", "Synthetic course current"]
  ]) {
    const output = await copy(ctx, selector);
    assert.ok(output.text.includes(include));
    assert.ok(output.html.includes(include));
    assert.ok(!output.text.includes(exclude));
    assert.ok(!output.html.includes(exclude));
    assert.match(output.text, /\t/);
    assert.equal((output.html.match(/<table\b/g) || []).length, 1);
    assert.ok(output.html.includes('data-workbench-weekly-report-table="true"'));
    assert.doesNotMatch(output.html, /<h[123]\b/);
    const heads = await ctx.page.locator(table === "work" ? "#report-work-head th" : "#report-backlog-head th").allTextContents();
    assert.deepEqual(heads.slice(0, snapshot.template.columns[table].length).map((text) => text.trim()), snapshot.template.columns[table].map((item) => item.label));
  }
  const fullCopy = await copy(ctx, "#report-copy");
  assert.ok(fullCopy.text.includes(EDITED.workTitle));
  assert.ok(fullCopy.text.includes(EDITED.backlogTitle));
  assert.equal((fullCopy.html.match(/<table\b/g) || []).length, 2);
  check("real copy buttons produce separate work/backlog tables and complete snapshot headings");

  for (const [extension, button] of [["html", "#report-export-html"], ["md", "#report-export-markdown"], ["docx", "#report-export-docx"]]) {
    const target = path.join(ctx.exports, `synthetic-report.${extension}`);
    await ctx.app.evaluate((_electron, target) => { globalThis.__weeklyReportManagementE2E.exportTarget = target; }, target);
    const written = waitForFile(target);
    // Attach both promises immediately so a failed click cannot leak a rejected timer.
    await Promise.all([written, ctx.page.locator(button).click()]);
    const evidence = await ctx.app.evaluate(() => ({ dialogs: globalThis.__weeklyReportManagementE2E.dialogs, writes: globalThis.__weeklyReportManagementE2E.writes }));
    assert.deepEqual(evidence.dialogs.at(-1), { extension: `.${extension}`, target });
    assert.ok(evidence.writes.includes(target), "Export must reach native filesystem through renderer -> IPC -> save dialog");
    const bytes = fs.readFileSync(target);
    const content = extension === "docx" ? await (await JSZip.loadAsync(bytes)).file("word/document.xml").async("string") : bytes.toString("utf8");
    for (const value of [EDITED.workTitle, EDITED.workDescription, EDITED.backlogTitle, EDITED.issuesTitle, "Renamed course column", "Synthetic course current", "Synthetic course prior", "Synthetic backlog owner"]) {
      assert.ok(content.includes(value), `${extension} must contain snapshot value ${value}`);
    }
    assert.ok(!content.includes("Later default work title"));
    assert.ok(!content.includes("Recovered template title"));
    if (extension === "html") assert.equal((content.match(/<table\b/g) || []).length, 2);
    if (extension === "docx") assert.equal((content.match(/<w:tbl>/g) || []).length, 2);
    check(`${extension} export through native save dialog retains custom headings, columns and both tables`);
  }
  assert.deepEqual(saved(ctx), snapshot, "Copy/export cannot mutate a saved report");
}

async function backlogFlow(ctx) {
  const { page, periods } = ctx;
  await page.locator("#report-generate").click();
  assert.equal(await page.locator("#report-backlog-panel").isVisible(), true, "Generated v2 report needs the new backlog panel");
  await save(ctx);
  const generated = saved(ctx);
  assert.deepEqual(generated.rows.map((row) => row.sourceTaskId), ["current"]);
  assert.deepEqual(generated.backlogRows.map((row) => row.sourceTaskId).sort(), ["oldest", "older", "prior"].sort(), "Backlog includes ALL earlier unfinished tasks, not only a previous report/week");
  assert.equal(generated.backlogRows.find((row) => row.sourceTaskId === "prior").note, "Source note prior", "Generate from all source tasks rather than copying the previous report");
  assert.equal(generated.backlogRows.find((row) => row.sourceTaskId === "oldest").progress, "0%");
  assert.equal(generated.backlogRows.find((row) => row.sourceTaskId === "older").progress, "50%");
  assert.equal((await page.locator("#report-backlog-count").innerText()).trim(), "3 项");
  assert.deepEqual(saved(ctx, periods.previous), ctx.legacy);
  check("backlog spans three old weeks including tasks absent from reports; current/future/completed/100% excluded");

  await openTemplate(ctx);
  const custom = await addColumn(ctx, "backlog", "Synthetic blocker detail");
  await saveTemplate(ctx);
  await applyTemplate(ctx);
  await field(await rowFor(ctx, "backlog", "Synthetic course older"), "note").fill("Manual blocker note\nSecond line");
  await field(await rowFor(ctx, "backlog", "Synthetic course prior"), "note").fill("");
  await field(await rowFor(ctx, "backlog", "Synthetic course oldest"), custom).fill("Manual custom blocker");
  await field(rows(ctx).first(), "note").fill("");
  await page.locator("#report-add-backlog").click();
  await field(rows(ctx, "backlog").last(), "course").fill("Synthetic manual backlog");
  await field(rows(ctx, "backlog").last(), "note").fill("Manual row survives regenerate");
  await field(rows(ctx, "backlog").last(), custom).fill("Manual row custom value");
  await page.locator("#report-add-row").click();
  await field(rows(ctx).last(), "course").fill("Synthetic manual work");
  await save(ctx);
  const before = saved(ctx);
  await page.locator("#report-generate").click();
  await save(ctx);
  const regenerated = saved(ctx);
  assert.deepEqual(regenerated.rows, before.rows, "Regeneration preserves manual work rows and intentionally cleared notes");
  assert.deepEqual(regenerated.backlogRows, before.backlogRows, "Regeneration preserves row identities, blank/manual notes, custom cells and manual backlog rows");
  assert.equal(regenerated.backlogRows.find((row) => row.sourceTaskId === "prior").note, "");
  assert.equal(regenerated.backlogRows.find((row) => row.sourceTaskId === "oldest").cells[custom], "Manual custom blocker");
  assert.equal((await page.locator("#report-backlog-count").innerText()).trim(), "4 项");
  check("regeneration preserves explicit blank notes, multiline notes, custom cells and manual rows in both tables");

  const workBefore = regenerated.rows;
  await (await rowFor(ctx, "backlog", "Synthetic manual backlog")).locator('[data-report-action="remove-row"]').click();
  assert.equal((await page.locator("#report-save-state").innerText()).trim(), "未保存");
  assert.equal(await rows(ctx, "backlog").count(), 3);
  assert.equal((await page.locator("#report-backlog-count").innerText()).trim(), "3 项");
  await save(ctx);
  assert.deepEqual(saved(ctx).rows, workBefore, "Backlog remove-row must not splice the work table at the same index");
  const backlogBefore = saved(ctx).backlogRows;
  await (await rowFor(ctx, "work", "Synthetic manual work")).locator('[data-report-action="remove-row"]').click();
  await save(ctx);
  assert.deepEqual(saved(ctx).backlogRows, backlogBefore, "Work remove-row must not splice backlog");
  const persisted = saved(ctx);
  await close(ctx);
  await launch(ctx);
  assert.deepEqual(saved(ctx), persisted);
  assert.equal(await field(await rowFor(ctx, "backlog", "Synthetic course prior"), "note").inputValue(), "");
  assert.equal(await field(await rowFor(ctx, "backlog", "Synthetic course oldest"), custom).inputValue(), "Manual custom blocker");
  check("identical remove-row selectors target their own tables, with custom cells and cleared notes surviving restart");
}

async function run(name, flow) {
  const tasksPath = isolateWeeklyTasks(`weekly-report-management-${name}`);
  const sandbox = path.dirname(tasksPath);
  const ctx = {
    ...fixture(), name, tasksPath, sandbox,
    userData: process.env.PERSONAL_WORKBENCH_USER_DATA,
    downloadRoot: process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT,
    home: path.join(sandbox, "synthetic-home"), exports: path.join(sandbox, "exports"), errors: []
  };
  ctx.reportsPath = path.join(ctx.userData, "weekly-reports.json");
  ctx.prefsPath = path.join(ctx.userData, "workbench-prefs.json");
  const proxy = net.createServer((socket) => socket.destroy());
  try {
    fs.mkdirSync(ctx.home);
    fs.mkdirSync(path.join(ctx.home, "Documents"));
    fs.mkdirSync(ctx.exports);
    fs.writeFileSync(tasksPath, JSON.stringify(ctx.tasks, null, 2));
    fs.writeFileSync(ctx.reportsPath, JSON.stringify([ctx.legacy], null, 2));
    fs.writeFileSync(path.join(ctx.userData, "extensions.json"), "[]");
    ctx.proxyPort = await listen(proxy);
    await launch(ctx);
    await flow(ctx);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${name}: ${error.stack || error}`);
  } finally {
    try {
      if (ctx.baseline) { assertTasksUnchanged(ctx); check(`${name}: source-task bytes unchanged after report actions`); }
      assert.deepEqual(ctx.errors, [], "No uncaught renderer errors");
    } catch (error) { failed++; console.error(`[FAIL] ${name} safety: ${error.stack || error}`); }
    try { await close(ctx); }
    catch (error) { failed++; console.error(`[FAIL] ${name} close: ${error.message}`); }
    if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
  }
}

(async () => {
  await run("history", historyFlow);
  await run("templates-and-exports", templateFlow);
  await run("cross-week-backlog", backlogFlow);
  console.log(`\nWeekly report management E2E: ${passed} checks passed, ${failed} failures`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
