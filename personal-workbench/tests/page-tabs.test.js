const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadWebTabHelpers() {
  const rendererPath = path.resolve(__dirname, "..", "renderer.js");
  const source = fs.readFileSync(rendererPath, "utf8");
  const start = source.indexOf("// ============ 网页标签（纯函数，供渲染层与测试共用） ============");
  const endMarker = "window.planWebTabOpen = planWebTabOpen;";
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, "web tab helpers block missing");
  assert.notEqual(end, -1, "web tab helpers export missing");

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

const helpers = loadWebTabHelpers();

test("tab URLs only accept loadable web and file URLs", () => {
  assert.equal(helpers.normalizeReturnBookmarkUrl("javascript:alert(1)"), "");
  assert.equal(helpers.normalizeReturnBookmarkUrl("not a url"), "");
  assert.equal(helpers.normalizeReturnBookmarkUrl("https://example.test/a"), "https://example.test/a");
  assert.equal(helpers.normalizeReturnBookmarkUrl("file:///C:/tmp/a.html"), "file:///C:/tmp/a.html");
});

test("planWebTabOpen creates a new tab for an unseen URL", () => {
  const plan = helpers.planWebTabOpen(
    [{ id: "a", type: "web", url: "https://example.test/home" }],
    "https://example.test/detail"
  );
  assert.equal(plan.action, "create");
  assert.equal(plan.url, "https://example.test/detail");
  assert.equal(plan.name, "新页面");
});

test("planWebTabOpen activates a URL that is already open", () => {
  const plan = helpers.planWebTabOpen([
    { id: "a", type: "web", url: "https://example.test/home" },
    { id: "b", type: "web", url: "https://example.test/detail" }
  ], "https://example.test/detail");
  assert.equal(plan.action, "activate");
  assert.equal(plan.tabId, "b");
});

test("planWebTabOpen matches the last visited page of an open tab", () => {
  const plan = helpers.planWebTabOpen([
    { id: "a", type: "web", url: "https://example.test/home", lastSessionUrl: "https://example.test/deep" }
  ], "https://example.test/deep");
  assert.equal(plan.action, "activate");
  assert.equal(plan.tabId, "a");
});

test("planWebTabOpen ignores unloadable URLs and never reuses non-web tabs", () => {
  assert.equal(helpers.planWebTabOpen([], "javascript:alert(1)").action, "ignore");
  const plan = helpers.planWebTabOpen(
    [{ id: "l", type: "local-web", url: "https://example.test/x" }],
    "https://example.test/x"
  );
  assert.equal(plan.action, "create");
});

test("resolveWebTabName keeps custom labels and resolves page titles", () => {
  assert.equal(
    helpers.resolveWebTabName({ name: "我的课程", nameSource: "custom" }, "课程首页", "https://example.test/course"),
    "我的课程"
  );
  assert.equal(
    helpers.resolveWebTabName({ name: "https://example.test/course" }, "课程首页", "https://example.test/course"),
    "课程首页"
  );
  assert.equal(
    helpers.resolveWebTabName({ name: "https://example.test/course" }, "https://example.test/course", "https://example.test/course"),
    "新页面"
  );
});

test("page names survive navigation and empty or URL-like title events", () => {
  const page = { name: "课程详情", nameSource: "page", url: "https://example.test/course" };
  assert.equal(helpers.resolveWebTabName(page, "", "https://example.test/course/edit"), "课程详情");
  assert.equal(helpers.resolveWebTabName(page, "https://example.test/course/edit"), "课程详情");
  assert.equal(helpers.resolveWebTabName(page, "/course/edit"), "课程详情");
  assert.equal(helpers.resolveWebTabName(page, "新的课程标题"), "新的课程标题");
});

test("webTabDisplayTitle never shows a URL or host/path as its label", () => {
  assert.equal(helpers.webTabDisplayTitle({ name: "课程首页", url: "https://example.test/x" }), "课程首页");
  assert.equal(helpers.webTabDisplayTitle({ name: "example.test/x", url: "https://example.test/x" }), "新页面");
  assert.equal(helpers.webTabDisplayTitle({ name: "", url: "https://example.test/x" }), "新页面");
  assert.equal(helpers.webTabDisplayTitle({}), "新页面");
});

test("a page that navigated away is not reused for its initial URL", () => {
  const plan = helpers.planWebTabOpen([
    { id: "p1", url: "https://example.test/course", lastSessionUrl: "https://example.test/other" }
  ], "https://example.test/course");
  assert.equal(plan.action, "create");
});

test("popup handling keeps internal pages out of the workspace list", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const body = source.slice(source.indexOf("async function handleWebviewNewPage("), source.indexOf('elements.navTaskCenter?.addEventListener', source.indexOf("async function handleWebviewNewPage(")));
  assert.doesNotMatch(body, /tabs\.push\(/);
  assert.doesNotMatch(body, /adoptTabSessionCookies/);
  assert.match(body, /\.pages\.push\(/);
});

test("internal page selection keeps its entry in either split pane", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const body = source.slice(source.indexOf("function activateWebPage("), source.indexOf("function closeWebPage("));
  for (const split of ["rightSplitTabId", "bottomSplitTabId"]) {
    const tab = { id: "entry", pages: [{ id: "home" }, { id: "detail" }], activePageId: "home" };
    const state = {
      tabs: [tab], activeTabId: "main", rightSplitTabId: "", bottomSplitTabId: "",
      closePageReturnMenus() {}, ensureTabViewportLoaded() { return { dataset: {} }; }, syncWebPageViews() {}, saveTabs() {},
      activateTab(id) { state.activeTabId = id; }
    };
    state[split] = tab.id;
    vm.runInNewContext(body, state);
    state.activateWebPage(tab.id, "detail");
    assert.equal(tab.activePageId, "detail");
    assert.equal(state.activeTabId, "main", split);
  }
});

test("toolbar loading state is refreshed from the selected internal webview", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const body = source.slice(source.indexOf("function updateTopbarForActive("), source.indexOf("function fitWebviewZoom("));
  let shownLoading = true;
  let actualLoading = false;
  const state = {
    elements: {
      activeTitle: {}, crumbSub: {}, addressBar: { style: {} }, addressInput: {},
      reloadButton: { classList: { toggle(name, enabled) { if (name === "loading") shownLoading = enabled; } } }
    },
    CATEGORY_MAP: {}, getTabCategory() { return "web"; },
    activeWebview() { return { getURL: () => "https://example.test/", isLoading: () => actualLoading }; }
  };
  vm.runInNewContext(body, state);
  state.updateTopbarForActive({ name: "Entry", type: "web" });
  assert.equal(shownLoading, false);
  actualLoading = true;
  state.updateTopbarForActive({ name: "Entry", type: "web" });
  assert.equal(shownLoading, true);
});

function loadAtomicMoveBlock() {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const start = source.indexOf("function installWebviewAtomicMoveSupport(");
  const end = source.indexOf("function createTabViewport(");
  assert.notEqual(start, -1, "atomic viewport move block missing");
  assert.notEqual(end, -1, "createTabViewport marker missing");
  return source.slice(start, end);
}

test("webview atomic move support is injected before the element definition", () => {
  const registered = new Map();
  const sandbox = {
    Element: { prototype: { moveBefore() {} } },
    console: { warn() {} },
    customElements: {
      define(name, ctor) { registered.set(name, ctor); },
      get(name) { return registered.get(name); }
    }
  };
  vm.runInNewContext(loadAtomicMoveBlock(), sandbox, { filename: "renderer.js" });
  class WebViewStub {}
  sandbox.customElements.define("webview", WebViewStub);
  assert.equal(typeof WebViewStub.prototype.connectedMoveCallback, "function", "webview definition must capture the injected move callback");
  class OtherStub {}
  sandbox.customElements.define("other-widget", OtherStub);
  assert.equal("connectedMoveCallback" in OtherStub.prototype, false, "unrelated elements must stay untouched");
});

test("viewport moves between panes keep guests alive with an atomic move", () => {
  const atomic = [];
  const sandbox = {
    Element: { prototype: { moveBefore() {} } },
    console: { warn() {} },
    customElements: { define() {}, get(name) { return name === "webview" ? { prototype: { connectedMoveCallback() {} } } : undefined; } }
  };
  vm.runInNewContext(loadAtomicMoveBlock(), sandbox, { filename: "renderer.js" });
  const container = { moveBefore(node, reference) { atomic.push([node, reference]); } };
  const viewport = { parentElement: { id: "main-stack" } };
  sandbox.moveViewportTo(container, viewport);
  assert.deepEqual(atomic, [[viewport, null]], "reparenting must use moveBefore");
});

test("viewport moves fall back to append when atomic move is unavailable", () => {
  const sandbox = {
    Element: { prototype: {} },
    console: { warn() {} },
    customElements: { define() {}, get() { return undefined; } }
  };
  vm.runInNewContext(loadAtomicMoveBlock(), sandbox, { filename: "renderer.js" });
  const appended = [];
  const container = { append(node) { appended.push(node); } };
  const viewport = { parentElement: { id: "main-stack" } };
  sandbox.moveViewportTo(container, viewport);
  assert.deepEqual(appended, [viewport], "unsupported platforms keep the plain append path");
  const orphan = { parentElement: null };
  sandbox.moveViewportTo(container, orphan);
  assert.deepEqual(appended, [viewport, orphan], "unattached viewports are appended directly");
  const placed = { parentElement: container };
  sandbox.moveViewportTo(container, placed);
  assert.deepEqual(appended, [viewport, orphan], "already placed viewports are left alone");
});

test("favicon URLs are limited to what the app image policy can load", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const body = source.slice(source.indexOf("function isSafeFaviconUrl("), source.indexOf("function rememberTabFavicon("));
  assert.notEqual(body.indexOf("function isSafeFaviconUrl("), -1, "favicon filter missing");
  const sandbox = {};
  vm.runInNewContext(body, sandbox, { filename: "renderer.js" });
  assert.equal(sandbox.isSafeFaviconUrl("https://example.test/fav.ico"), true);
  assert.equal(sandbox.isSafeFaviconUrl("data:image/png;base64,AAAA"), true);
  assert.equal(sandbox.isSafeFaviconUrl("http://127.0.0.1:8080/favicon.ico"), false, "the CSP refuses http images, so they must never reach an img tag");
  assert.equal(sandbox.isSafeFaviconUrl("javascript:alert(1)"), false);
  assert.equal(sandbox.isSafeFaviconUrl("file:///C:/tmp/fav.ico"), false);
});

test("split pane reparenting goes through the atomic move helper", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "renderer.js"), "utf8");
  const start = source.indexOf("// Move viewports to their correct parent containers");
  const end = source.indexOf("updateTopbarForActive(tab);", start);
  const body = source.slice(start, end);
  assert.notEqual(body.indexOf("moveViewportTo("), -1, "activateTab must move viewports through the helper");
  assert.doesNotMatch(body, /\.append\(viewport\)/, "activateTab must not append viewports directly");
});

test("resolveBackNavigation prefers native history then the tab home page", () => {
  assert.equal(helpers.resolveBackNavigation({ url: "https://example.test/home" }, true).type, "native");
  const home = helpers.resolveBackNavigation({ url: "https://example.test/home" }, false);
  assert.equal(home.type, "home");
  assert.equal(home.url, "https://example.test/home");
  assert.equal(helpers.resolveBackNavigation({}, false).type, "none");
});

test("resolveBackNavigation steps back to the internal page a popup was opened from", () => {
  const tab = {
    url: "https://example.test/home",
    activePageId: "deep",
    pages: [
      { id: "home", url: "https://example.test/home" },
      { id: "mid", url: "https://example.test/mid", openedFrom: "home" },
      { id: "deep", url: "https://example.test/deep", openedFrom: "mid" }
    ]
  };
  const decision = helpers.resolveBackNavigation(tab, false);
  assert.equal(decision.type, "page");
  assert.equal(decision.pageId, "mid");
});

test("resolveBackNavigation falls back to the home page when the source page is gone", () => {
  const staleSource = helpers.resolveBackNavigation({
    url: "https://example.test/home",
    activePageId: "deep",
    pages: [
      { id: "home", url: "https://example.test/home" },
      { id: "deep", url: "https://example.test/deep", openedFrom: "closed" }
    ]
  }, false);
  assert.equal(staleSource.type, "page");
  assert.equal(staleSource.pageId, "home");

  const orphan = helpers.resolveBackNavigation({
    url: "https://example.test/home",
    activePageId: "orphan",
    pages: [
      { id: "home", url: "https://example.test/home" },
      { id: "orphan", url: "https://example.test/orphan" }
    ]
  }, false);
  assert.equal(orphan.type, "page");
  assert.equal(orphan.pageId, "home");
});

test("resolveBackNavigation keeps the entry URL fallback for the home page itself", () => {
  const decision = helpers.resolveBackNavigation({
    url: "https://example.test/home",
    activePageId: "home",
    pages: [{ id: "home", url: "https://example.test/home" }]
  }, false);
  assert.equal(decision.type, "home");
  assert.equal(decision.url, "https://example.test/home");
});

test("buildInitialWebviewLoad starts at the configured home without replaying a saved page", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "https://example.test/home",
    lastSessionUrl: "https://example.test/deep"
  });
  assert.equal(plan.initialUrl, "https://example.test/home");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://example.test/deep");
});

test("buildInitialWebviewLoad reports a missing configured home instead of falling back", () => {
  const plan = helpers.buildInitialWebviewLoad({ lastSessionUrl: "https://saved.test/page" });
  assert.equal(plan.initialUrl, "");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "https://saved.test/page");
  assert.equal(plan.error, "invalid-home");
});

test("buildInitialWebviewLoad rejects unloadable URLs", () => {
  const plan = helpers.buildInitialWebviewLoad({
    url: "javascript:alert(1)",
    lastSessionUrl: "javascript:alert(1)"
  });
  assert.equal(plan.initialUrl, "");
  assert.equal(plan.replayUrl, null);
  assert.equal(plan.savedUrl, "");
});
