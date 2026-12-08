const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const mainSrc = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");

// 把 main.js 里的 extensionStoragePolyfillSource 整体抽出来执行。
// 它是模板字符串，正则匹配容易漏，这里按花括号配平扫描，跳过字符串与模板字面量。
function extractPolyfillFactory(source) {
  const start = source.indexOf("function extensionStoragePolyfillSource");
  assert.ok(start >= 0, "main.js 中找不到 extensionStoragePolyfillSource");

  const parenStart = source.indexOf("(", start);
  let depth = 0;
  let bodyStart = -1;
  for (let i = parenStart; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        bodyStart = source.indexOf("{", i);
        break;
      }
    }
  }
  assert.ok(bodyStart >= 0, "找不到函数体起始位置");

  const BACKSLASH = String.fromCharCode(92);
  const BACKTICK = String.fromCharCode(96);
  let i = bodyStart;
  let d = 0;
  let end = -1;
  let inStr = null;
  let inTpl = false;
  let esc = false;
  for (; i < source.length; i += 1) {
    const c = source[i];
    if (esc) { esc = false; continue; }
    if (c === BACKSLASH) { esc = true; continue; }
    if (inStr) { if (c === inStr) inStr = null; continue; }
    if (inTpl) { if (c === BACKTICK) inTpl = false; continue; }
    if (c === '"' || c === "'") { inStr = c; continue; }
    if (c === BACKTICK) { inTpl = true; continue; }
    if (c === "{") d += 1;
    else if (c === "}") {
      d -= 1;
      if (d === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > bodyStart, "polyfill 函数体未闭合");

  // localServerPort 是 main.js 的外部常量，注入固定端口
  const fnSource = `${source.slice(start, end)}; return extensionStoragePolyfillSource;`;
  return new Function("localServerPort", fnSource)(38924);
}

// 在 vm 里跑 polyfill，用可控 fetch 喂 /active-tab 的返回值
function buildQuery(activeTab) {
  const factory = extractPolyfillFactory(mainSrc);
  const polyfillSource = factory("TEST_TOKEN", { tabs: true, cookies: false });
  const context = {
    console, Promise, Set, Map, Object, Array, String, Boolean, RegExp, JSON, Error
  };
  context.globalThis = context;
  context.fetch = async (target) => {
    if (String(target).includes("/active-tab")) {
      return { ok: true, json: async () => activeTab };
    }
    return { ok: true, json: async () => ({}) };
  };
  vm.createContext(context);
  vm.runInContext(polyfillSource, context);
  return context.chrome.tabs.query;
}

const OWN_TAB = {
  url: "https://hike-teaching-center.polymas.com/x?trainTaskId=7",
  title: "训练页",
  tabId: "tab-x",
  webContentsId: 1
};

test("tabs.query 尊重 active 过滤，不再无视 filter 恒回一条", async () => {
  const query = buildQuery(OWN_TAB);
  const activeOnly = await query({ active: true, currentWindow: true });
  assert.equal(activeOnly.length, 1, "只查活动标签时仍应拿到自己那一页");
  assert.equal(activeOnly[0].url, OWN_TAB.url);

  const noMatch = await query({ url: /nonexistent-domain/ });
  assert.equal(noMatch.length, 0, "url 不匹配时必须返回空，旧实现会照样回一条");
});

test("tabs.query 回真实 tabId，不用写死的 9999", async () => {
  const query = buildQuery(OWN_TAB);
  const result = await query({});
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "tab-x");
  assert.notEqual(result[0].id, 9999);
});

test("tabs.query 补齐 active/currentWindow，因为插件有调用点只查活动标签且无回退", async () => {
  const query = buildQuery(OWN_TAB);
  const [tab] = await query({ active: true, currentWindow: true });
  assert.equal(tab.active, true);
  assert.equal(tab.currentWindow, true);
});

test("tabs.query 只交出扩展自己那一页，不把其他账号的标签递过去", () => {
  const factory = extractPolyfillFactory(mainSrc);
  const polyfillSource = factory("TEST_TOKEN", { tabs: true, cookies: false });
  // 数据源必须只取单条 /active-tab，不能改成请求标签清单后遍历
  assert.match(polyfillSource, /const tab = await workbenchFetchJson\("\/active-tab"\)/);
  assert.match(polyfillSource, /const list = tab && tab\.url/);
});

test("/active-tab 返回 webview 实时地址，避免插件把陈旧 URL 当成换了页面", () => {
  const fnStart = mainSrc.indexOf("function tabInfoForLocalServerToken(token)");
  assert.ok(fnStart >= 0);
  const fnEnd = mainSrc.indexOf("\nfunction ", fnStart + 10);
  const fnSrc = mainSrc.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
  assert.match(fnSrc, /liveUrlForTabId\(context\.tabId\)/, "应按 tabId 取实时地址");
  assert.match(mainSrc, /function liveUrlForTabId\(tabId\)/);
  assert.match(mainSrc, /contents\.getURL\?\.\(\)/);
});

test("tabs.query 数据源仍是 /active-tab，不新增本地应用那条 /tabs", () => {
  const factory = extractPolyfillFactory(mainSrc);
  const polyfillSource = factory("TEST_TOKEN", { tabs: true, cookies: false });
  assert.match(polyfillSource, /workbenchFetchJson\("\/active-tab"\)/);
  assert.doesNotMatch(polyfillSource, /workbenchFetchJson\("\/tabs"\)/);
});
