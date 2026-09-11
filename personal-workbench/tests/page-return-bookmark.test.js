const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadReturnBookmarkHelpers() {
  const rendererPath = path.resolve(__dirname, "..", "renderer.js");
  const source = fs.readFileSync(rendererPath, "utf8");
  const start = source.indexOf("// ============ 网页返回书签（纯函数，供渲染层与测试共用） ============");
  const endMarker = "window.clearReturnBookmarkHistory = clearReturnBookmarkHistory;";
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, "return bookmark helpers block missing");
  assert.notEqual(end, -1, "return bookmark helpers export missing");

  const sandbox = {
    window: {},
    URL,
    String,
    Array,
    Object
  };
  vm.runInNewContext(source.slice(start, end + endMarker.length), sandbox, { filename: rendererPath });
  return sandbox.window;
}

const helpers = loadReturnBookmarkHelpers();

function tabUrls(tab) {
  return Array.from(helpers.normalizePageTabEntries(tab) || [], (entry) => entry.url);
}

function tabTitles(tab) {
  return Array.from(helpers.normalizePageTabEntries(tab) || [], (entry) => entry.title);
}

test("disabled tabs do not retain navigation history", () => {
  const original = {
    url: "https://example.test/home",
    returnBookmarkEnabled: false
  };
  const next = helpers.nextReturnBookmarkState(original, "https://example.test/detail");
  assert.equal(next.lastVisitedUrl, undefined);
  assert.equal(next.pageTabs, undefined);
});

test("first load creates a single current page tab", () => {
  const next = helpers.nextReturnBookmarkState({
    url: "https://example.test/home",
    returnBookmarkEnabled: true
  }, "https://example.test/home", "AI教学中心");
  assert.equal(next.lastVisitedUrl, "https://example.test/home");
  assert.deepEqual(tabUrls(next), ["https://example.test/home"]);
  assert.deepEqual(tabTitles(next), ["AI教学中心"]);
  assert.equal(next.returnBookmarkUrl || "", "");
});

test("same-window navigation updates the current tab instead of adding one", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "AI教学中心");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/course", "课程详情", { navigationType: "navigate" });
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/course?id=2", "课程详情", { navigationType: "in-page" });

  assert.deepEqual(tabUrls(tab), ["https://example.test/course?id=2"]);
  assert.deepEqual(tabTitles(tab), ["课程详情"]);
});

test("new-page navigation adds a browser-like tab and keeps the previous page", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "AI教学中心");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/library", "课程资源库", { navigationType: "new-page" });
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/training", "能力训练-AI教学中心", { navigationType: "new-page" });

  assert.deepEqual(tabUrls(tab), [
    "https://example.test/home",
    "https://example.test/library",
    "https://example.test/training"
  ]);
  assert.deepEqual(tabTitles(tab), ["AI教学中心", "课程资源库", "能力训练-AI教学中心"]);
  assert.equal(tab.lastVisitedUrl, "https://example.test/training");
});

test("opening the same new page twice activates the existing tab", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "AI教学中心");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/library", "课程资源库", { navigationType: "new-page" });
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/library", "课程资源库", { navigationType: "new-page" });
  assert.deepEqual(tabUrls(tab), ["https://example.test/home", "https://example.test/library"]);
});

test("clicking a side tab switches pages without creating extras", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "AI教学中心");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/library", "课程资源库", { navigationType: "new-page" });
  const selected = helpers.swapReturnBookmarkState(tab, "https://example.test/library", "https://example.test/home");
  assert.equal(selected.target, "https://example.test/home");
  assert.equal(selected.tab.lastVisitedUrl, "https://example.test/home");
  assert.deepEqual(tabUrls(selected.tab), ["https://example.test/home", "https://example.test/library"]);
});

test("in-page route changes keep the current tab title instead of adding history", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "AI教学中心");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/library", "课程资源库", { navigationType: "new-page" });
  tab = helpers.nextReturnBookmarkState(
    tab,
    "https://example.test/tch-hike/agent-course-full/abc",
    "https://example.test/tch-hike/agent-course-full/abc",
    { navigationType: "in-page" }
  );
  assert.equal(tabUrls(tab).length, 2);
  assert.equal(helpers.pageTabDisplayTitle(helpers.normalizePageTabEntries(tab)[1]), "课程资源库");
});

test("page tab labels never fall back to a raw URL", () => {
  assert.equal(
    helpers.pageTabDisplayTitle({ url: "https://hike-teaching-center.polymas.com/tch-hike/x", title: "AI教学中心" }),
    "AI教学中心"
  );
  assert.equal(
    helpers.pageTabDisplayTitle({ url: "https://hike-teaching-center.polymas.com/tch-hike/x", title: "https://hike-teaching-center.polymas.com/tch-hike/x" }),
    "页面"
  );
  assert.equal(
    helpers.pageTabDisplayTitle({ url: "https://example.test/a", title: "" }),
    "页面"
  );
});

test("URL-like tab labels resolve to page titles without overwriting custom labels", () => {
  assert.equal(
    helpers.resolveWebTabName({ name: "https://example.test/course" }, "课程首页", "https://example.test/course"),
    "课程首页"
  );
  assert.equal(
    helpers.resolveWebTabName({ name: "https://example.test/course" }, "https://example.test/course", "https://example.test/course"),
    "example.test/course"
  );
  assert.equal(
    helpers.resolveWebTabName({ name: "我的课程" }, "课程首页", "https://example.test/course"),
    "我的课程"
  );
});

test("native back/forward and reload do not add extra page tabs", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "Home");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/detail", "Detail", { navigationType: "new-page" });
  const afterBack = helpers.nextReturnBookmarkState(
    tab,
    "https://example.test/home",
    "Home",
    { navigationType: "history-back" }
  );
  assert.deepEqual(tabUrls(afterBack), ["https://example.test/home", "https://example.test/detail"]);
  const reloaded = helpers.nextReturnBookmarkState(
    afterBack,
    "https://example.test/home?after-reload=1",
    "Home",
    { navigationType: "reload" }
  );
  assert.equal(reloaded.lastVisitedUrl, "https://example.test/home?after-reload=1");
  assert.equal(tabUrls(reloaded).length, 2);
});

test("bookmark only accepts loadable web and file URLs", () => {
  assert.equal(helpers.normalizeReturnBookmarkUrl("javascript:alert(1)"), "");
  assert.equal(helpers.normalizeReturnBookmarkUrl("not a url"), "");
  assert.equal(helpers.normalizeReturnBookmarkUrl("https://example.test/a"), "https://example.test/a");
  assert.equal(helpers.normalizeReturnBookmarkUrl("file:///C:/tmp/a.html"), "file:///C:/tmp/a.html");
});

test("closing a page tab activates a remaining tab", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "Home");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/detail", "Detail", { navigationType: "new-page" });
  const removed = helpers.removeReturnBookmarkHistoryEntry(tab, "https://example.test/detail");
  assert.deepEqual(tabUrls(removed), ["https://example.test/home"]);
  assert.equal(removed.lastVisitedUrl, "https://example.test/home");
});

test("after closing down to one page, a later new-page adds a second tab again", () => {
  let tab = { url: "https://example.test/home", returnBookmarkEnabled: true };
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/home", "AI教学中心");
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/library", "课程资源库", { navigationType: "new-page" });
  tab = helpers.removeReturnBookmarkHistoryEntry(tab, "https://example.test/library");
  assert.deepEqual(tabUrls(tab), ["https://example.test/home"]);
  tab = helpers.nextReturnBookmarkState(tab, "https://example.test/training", "能力训练-AI教学中心", { navigationType: "new-page" });
  assert.deepEqual(tabUrls(tab), ["https://example.test/home", "https://example.test/training"]);
  assert.deepEqual(tabTitles(tab), ["AI教学中心", "能力训练-AI教学中心"]);
});

test("resolveBackNavigation prefers native history then the tab home page", () => {
  const tab = {
    url: "https://example.test/home",
    returnBookmarkEnabled: true,
    lastVisitedUrl: "https://example.test/detail",
    pageTabs: [
      { url: "https://example.test/home", title: "Home" },
      { url: "https://example.test/detail", title: "Detail" }
    ]
  };
  assert.equal(helpers.resolveBackNavigation(tab, true).type, "native");
  const home = helpers.resolveBackNavigation(tab, false);
  assert.equal(home.type, "home");
  assert.equal(home.url, "https://example.test/home");
  assert.equal(helpers.resolveBackNavigation({}, false).type, "none");
});

test("buildInitialWebviewLoad starts at configured home without replaying a saved page", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "https://example.test/home",
    lastSessionUrl: "https://example.test/deep"
  });
  assert.equal(plan.initialUrl, "https://example.test/home");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://example.test/deep");
});

test("buildInitialWebviewLoad does not replay when saved page is the home page", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "https://example.test/home",
    lastSessionUrl: "https://example.test/home"
  });
  assert.equal(plan.initialUrl, "https://example.test/home");
  assert.equal(plan.replayUrl, null);
});

test("buildInitialWebviewLoad does not replay when there is no saved page", () => {
  const plan = helpers.buildInitialWebviewLoad({ url: "https://example.test/home" });
  assert.equal(plan.initialUrl, "https://example.test/home");
  assert.equal(plan.replayUrl, null);
});

test("buildInitialWebviewLoad reports a missing configured home instead of falling back", () => {
  const plan = helpers.buildInitialWebviewLoad({ lastSessionUrl: "https://saved.test/page" });
  assert.equal(plan.initialUrl, "");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://saved.test/page");
  assert.equal(plan.error, "invalid-home");
});

test("buildInitialWebviewLoad retains lastSessionUrl for a manual page entry", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "https://example.test/home",
    lastVisitedUrl: "https://example.test/other"
  });
  assert.equal(plan.initialUrl, "https://example.test/home");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://example.test/other");
});

test("buildInitialWebviewLoad rejects unloadable URLs", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "javascript:alert(1)",
    lastSessionUrl: "javascript:alert(1)"
  });
  assert.equal(plan.initialUrl, "");
  assert.equal(plan.replayUrl, null);
});
