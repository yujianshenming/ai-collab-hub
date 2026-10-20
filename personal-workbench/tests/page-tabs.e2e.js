// Synthetic Electron coverage for fixed entries and their resident internal pages.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("page-tabs-e2e");
const screenshotEnabled = /^(1|true)$/i.test(process.env.PW_SCREENSHOT || "");
let screenshotDir;
let passed = 0;

function pass(name) {
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function waitFor(condition, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}: ${lastError?.message || "timed out"}`);
}

async function remains(check, duration = 600) {
  const deadline = Date.now() + duration;
  do {
    await check();
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
}

async function screenshot(page, name) {
  if (!screenshotEnabled || !page || page.isClosed()) return;
  screenshotDir ||= fs.mkdtempSync(path.join(os.tmpdir(), "page-tabs-pw-"));
  const file = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  console.log(`  [SCREENSHOT] ${file}`);
}

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

// Observe accepted main-process updates, not a mock of renderer IPC.
async function observeMainActive(page, port) {
  const token = await page.evaluate(async (dir) => {
    if (!await window.workbench.registerLocalApp("page-tabs-observer", dir)) {
      throw new Error("cannot register isolated SSE observer");
    }
    return window.workbench.getLocalAppToken("page-tabs-observer");
  }, process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT);
  assert.ok(token, "isolated observer requires a scoped token");
  return new Promise((resolve, reject) => {
    let stopped = false;
    const state = { latest: null, error: null, close: () => { stopped = true; request.destroy(); } };
    const request = http.get({
      host: "127.0.0.1", port, path: "/events", headers: { Authorization: `Bearer ${token}` }
    }, (response) => {
      clearTimeout(timer);
      if (response.statusCode !== 200) {
        response.resume();
        request.destroy();
        reject(new Error(`SSE observer returned ${response.statusCode}`));
        return;
      }
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        buffer += chunk;
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame.split("\n").find((line) => line.startsWith("data: "));
          if (!data) continue;
          try {
            const message = JSON.parse(data.slice(6));
            if (message.event === "active-tab-changed") state.latest = message.payload;
          } catch (error) { state.error = error; }
        }
      });
      response.on("error", (error) => { if (!stopped) state.error = error; });
      response.on("end", () => { if (!stopped) state.error = new Error("SSE observer disconnected"); });
      resolve(state);
    });
    const timer = setTimeout(() => request.destroy(new Error("SSE observer connection timed out")), 10000);
    request.on("error", (error) => {
      clearTimeout(timer);
      if (!stopped) state.error = error;
      reject(error);
    });
  });
}

function viewportSelector(tabId) {
  return `.tab-viewport[data-id="${tabId}"]`;
}

function webviewSelector(tabId, pageId) {
  return `${viewportSelector(tabId)} .tab-webview${pageId ? `[data-page-id="${pageId}"]` : ":not([hidden])"}`;
}

async function savedTabs(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]"));
}

async function entry(page, tabId) {
  const tab = (await savedTabs(page)).find((candidate) => candidate.id === tabId);
  assert.ok(tab, `fixed entry ${tabId} must survive`);
  assert.ok(Array.isArray(tab.pages), "entry.pages must be persisted");
  return tab;
}

async function webviewEvaluate(page, tabId, pageId, script) {
  return page.locator(webviewSelector(tabId, pageId)).evaluate((webview, source) => webview.executeJavaScript(source, true), script);
}

async function viewState(page, tabId) {
  return page.locator(viewportSelector(tabId)).evaluate((viewport) => ({
    active: viewport.classList.contains("active"),
    views: [...viewport.querySelectorAll(".tab-webview")].map((view) => {
      let url = "";
      let contentsId = 0;
      try { url = view.getURL(); contentsId = view.getWebContentsId(); } catch {}
      return { id: view.dataset.pageId, hidden: view.hidden, url, contentsId, partition: view.getAttribute("partition") };
    })
  }));
}

async function selected(page, tabId, pageId, expectedUrl, observer) {
  await waitFor(async () => {
    const tab = await entry(page, tabId);
    const state = await viewState(page, tabId);
    const visible = state.views.filter((view) => !view.hidden);
    assert.equal(tab.activePageId, pageId);
    assert.equal(state.active, true);
    assert.equal(visible.length, 1, "exactly one webview must be selected");
    assert.equal(visible[0].id, pageId);
    assert.ok(visible[0].contentsId > 0);
    if (expectedUrl) assert.equal(visible[0].url, expectedUrl);
    if (observer) {
      if (observer.error) throw observer.error;
      assert.equal(observer.latest?.tabId, tabId, "main active entry");
      assert.equal(observer.latest?.webContentsId, visible[0].contentsId, "main active webContents");
      assert.equal(observer.latest?.url, visible[0].url, "main active URL");
    }
    assert.equal((await page.locator("#active-title").textContent()).trim(), tab.name);
    return true;
  }, `select ${tabId}/${pageId}`);
}

async function outerIdentity(page) {
  return (await savedTabs(page)).map(({ id, name, url }) => ({ id, name, url }));
}

async function assertOuter(page, expected) {
  assert.deepEqual(await outerIdentity(page), expected, "popups must not change outer entries or custom names");
  const rendered = await page.locator(".tab-item[data-id]").evaluateAll((items) => items.map((item) => ({
    id: item.dataset.id, name: item.querySelector(".tab-main > span:last-child")?.textContent.trim()
  })));
  assert.equal(rendered.length, expected.length, "outer DOM count");
  for (const tab of expected) assert.equal(rendered.find((item) => item.id === tab.id)?.name, tab.name);
}

async function createEntry(page, name, url, { pageTabs = true } = {}) {
  await page.locator("#add-tab-button").click();
  await page.locator("#tab-name").fill(name);
  await page.locator("#tab-url").fill(url);
  if (pageTabs) await page.locator("#tab-return-bookmark-enabled").check();
  else await page.locator("#tab-return-bookmark-enabled").uncheck();
  await page.locator('#tab-form button[type="submit"]').click();
  let tab;
  await waitFor(async () => {
    tab = (await savedTabs(page)).find((candidate) => candidate.name === name);
    return Boolean(tab);
  }, `persist entry ${name}`);
  await selected(page, tab.id, "home", url);
  await waitFor(() => webviewEvaluate(page, tab.id, "home", "Boolean(document.querySelector('#draft'))"), "home fixture ready");
  assert.deepEqual((await entry(page, tab.id)).pages.map((item) => item.id), ["home"]);
  return tab.id;
}

async function railState(page, tabId) {
  return page.locator(`${viewportSelector(tabId)} .page-return-bookmark`).evaluate((rail) => ({
    hidden: rail.hidden,
    menuOpen: !rail.querySelector(".page-return-menu").hidden,
    count: rail.querySelector(".page-return-count").textContent,
    items: [...rail.querySelectorAll(".page-return-menu-item")].map((item) => ({
      id: item.dataset.pageId,
      text: item.querySelector(".page-return-menu-title").textContent,
      active: item.classList.contains("active")
    }))
  }));
}

async function openRailMenu(page, tabId) {
  if (!(await railState(page, tabId)).menuOpen) {
    await page.locator(`${viewportSelector(tabId)} .page-return-action`).click();
  }
  await waitFor(async () => (await railState(page, tabId)).menuOpen, "rail menu opens");
}

async function clickRail(page, tabId, pageId, action = "open") {
  await openRailMenu(page, tabId);
  await page.locator(`${viewportSelector(tabId)} .page-return-menu-item[data-page-id="${pageId}"] .page-return-menu-${action}`).click();
  await waitFor(async () => {
    const tab = await entry(page, tabId);
    return action === "open" ? tab.activePageId === pageId : !tab.pages.some((item) => item.id === pageId);
  }, `rail ${action} ${pageId}`);
  if (action === "remove") assert.equal(await page.locator(webviewSelector(tabId, pageId)).count(), 0);
}

async function openPopup(page, tabId, targetUrl, method = "link") {
  await webviewEvaluate(page, tabId, null, `(() => {
    const control = document.querySelector(${JSON.stringify(method === "link" ? "#open-report" : "#open-detail")});
    if (!control) throw new Error("popup fixture control missing");
    if (${JSON.stringify(method)} === "link") control.href = ${JSON.stringify(targetUrl)};
    else window.detailTarget = ${JSON.stringify(targetUrl)};
    control.click();
    return true;
  })()`);
  let opened;
  await waitFor(async () => {
    const tab = await entry(page, tabId);
    opened = tab.pages.find((item) => (item.lastSessionUrl || item.url) === targetUrl);
    return Boolean(opened && tab.activePageId === opened.id);
  }, `popup stays inside ${tabId}`);
  await selected(page, tabId, opened.id, targetUrl);
  await waitFor(() => webviewEvaluate(page, tabId, opened.id, "Boolean(document.querySelector('#draft'))"), "popup fixture ready");
  return opened;
}

async function markPage(page, tabId, pageId) {
  const marker = randomUUID();
  await webviewEvaluate(page, tabId, pageId, `window.__marker = ${JSON.stringify(marker)}; document.querySelector('#draft').value = 'synthetic unsaved form'; true`);
  const view = (await viewState(page, tabId)).views.find((item) => item.id === pageId);
  return { marker, contentsId: view.contentsId };
}

async function assertAlive(page, tabId, pageId, before) {
  assert.equal((await viewState(page, tabId)).views.find((item) => item.id === pageId)?.contentsId, before.contentsId, `${pageId} guest must keep its webContents`);
  assert.deepEqual(await webviewEvaluate(page, tabId, pageId, "({ marker: window.__marker, draft: document.querySelector('#draft').value })"), {
    marker: before.marker, draft: "synthetic unsaved form"
  }, `${pageId} marker and unsaved form survive`);
}

async function assertTitle(page, tabId, pageId, expected) {
  await waitFor(async () => {
    const item = (await entry(page, tabId)).pages.find((candidate) => candidate.id === pageId);
    const label = (await railState(page, tabId)).items.find((candidate) => candidate.id === pageId);
    return item?.name === expected && item.nameSource === "page" && label?.text === expected;
  }, `page title ${expected}`);
}

async function setTitle(page, tabId, pageId, title) {
  await page.locator(webviewSelector(tabId, pageId)).evaluate(async (webview, nextTitle) => {
    await new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); webview.removeEventListener("page-title-updated", done); resolve(); };
      const timer = setTimeout(() => {
        webview.removeEventListener("page-title-updated", done);
        reject(new Error("native title event timed out"));
      }, 10000);
      webview.addEventListener("page-title-updated", done);
      webview.executeJavaScript(`document.title = ${JSON.stringify(nextTitle)}; true`).catch((error) => {
        clearTimeout(timer); webview.removeEventListener("page-title-updated", done); reject(error);
      });
    });
  }, title);
}

(async () => {
  let app;
  let page;
  let server;
  let observer;
  let finishLoading;
  const pageErrors = [];
  const requests = [];
  try {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://fixture.invalid");
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      requests.push({ path: req.url, cookie: req.headers.cookie || "" });
      if (url.pathname === "/loading") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.write('<!doctype html><title>Loading</title><input id="draft"><p>Pending response</p>');
        finishLoading = () => res.end();
        return;
      }
      const title = url.pathname.startsWith("/home") ? (url.searchParams.get("entry") === "b" ? "Home B" : "Home A")
        : url.pathname === "/report" ? "" : url.pathname.startsWith("/report") ? "Report" : "Detail";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<!doctype html><html><head><title>${title}</title></head><body>
        <main style="min-height:1800px;padding:40px"><h1>Synthetic page fixture</h1>
          <input id="draft" aria-label="Unsaved draft">
          <a id="open-report" href="/report" target="_blank">Open report</a>
          <button id="open-detail" onclick="window.open(window.detailTarget || '/detail', '_blank')">Open detail</button>
        </main></body></html>`);
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const homeUrl = `${origin}/home?entry=a`;
    const homeBUrl = `${origin}/home?entry=b`;
    const reportUrl = `${origin}/report`;
    const routedUrl = `${origin}/report/routed?case=synthetic`;
    const detailUrl = `${origin}/detail`;
    const queuedUrl = `${origin}/detail/queued?case=synthetic`;
    const deepHomeUrl = `${origin}/home/deep?entry=a`;

    const launch = async () => {
      const port = await reserveLoopbackPort();
      process.env.PERSONAL_WORKBENCH_LOCAL_SERVER_PORT = String(port);
      app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
      page = await app.firstWindow({ timeout: 30000 });
      page.setDefaultTimeout(10000);
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") pageErrors.push(message.text()); });
      await page.locator("#add-tab-button").waitFor({ state: "visible" });
      observer = await observeMainActive(page, port);
    };
    await launch();
    const tabA = await createEntry(page, "Pinned Entry A", homeUrl);
    const homeA = await markPage(page, tabA, "home");
    const outerA = await outerIdentity(page);
    assert.equal(await page.evaluate(() => typeof activateWebPage === "function" && typeof closeWebPage === "function"), true);
    await webviewEvaluate(page, tabA, "home", "document.cookie = 'sid=alpha-one; Path=/'; localStorage.setItem('shared-state', 'alpha-one'); true");
    pass("新入口只创建 home，内部页操作函数可用");

    const report = await openPopup(page, tabA, reportUrl);
    await selected(page, tabA, report.id, reportUrl, observer);
    await assertOuter(page, outerA);
    await assertAlive(page, tabA, "home", homeA);
    const reportA = await markPage(page, tabA, report.id);
    const pair = (await viewState(page, tabA)).views;
    assert.equal(pair.length, 2);
    assert.equal(pair.find((view) => view.id === "home").hidden, true);
    assert.ok(pair[0].partition?.startsWith("persist:"));
    assert.equal(pair[0].partition, pair[1].partition);
    await assertTitle(page, tabA, report.id, "新页面");
    await setTitle(page, tabA, report.id, "Report");
    await assertTitle(page, tabA, report.id, "Report");
    await assertTitle(page, tabA, "home", "Home A");
    const rail = await railState(page, tabA);
    assert.deepEqual(rail.items, [{ id: "home", text: "Home A", active: false }, { id: report.id, text: "Report", active: true }]);
    assert.equal(rail.count, "2");
    assert.equal(rail.hidden, false);
    pass("target=_blank 创建同入口内部页；外层名称/数量固定，真实标题回填而非 URL");

    const storage = "({ cookie: document.cookie, value: localStorage.getItem('shared-state') })";
    assert.deepEqual(await webviewEvaluate(page, tabA, report.id, storage), { cookie: "sid=alpha-one", value: "alpha-one" });
    await webviewEvaluate(page, tabA, report.id, "document.cookie = 'sid=alpha-two; Path=/'; localStorage.setItem('shared-state', 'alpha-two'); true");
    await waitFor(async () => (await webviewEvaluate(page, tabA, "home", storage)).value === "alpha-two", "live localStorage sharing");
    assert.deepEqual(await webviewEvaluate(page, tabA, "home", storage), { cookie: "sid=alpha-two", value: "alpha-two" });
    await webviewEvaluate(page, tabA, "home", "document.cookie = 'sid=alpha-three; Path=/'; localStorage.setItem('shared-state', 'alpha-three'); true");
    await waitFor(async () => (await webviewEvaluate(page, tabA, report.id, storage)).cookie === "sid=alpha-three", "live cookie sharing");
    assert.deepEqual(await webviewEvaluate(page, tabA, report.id, storage), { cookie: "sid=alpha-three", value: "alpha-three" });
    pass("同入口 partition 相等，Cookie/localStorage 双向后续更新同步");

    await clickRail(page, tabA, "home");
    await selected(page, tabA, "home", homeUrl, observer);
    const detail = await openPopup(page, tabA, detailUrl, "window");
    await selected(page, tabA, detail.id, detailUrl, observer);
    const detailA = await markPage(page, tabA, detail.id);
    await assertTitle(page, tabA, detail.id, "Detail");
    await assertOuter(page, outerA);
    assert.equal((await viewState(page, tabA)).views.length, 3);
    assert.equal(new Set((await viewState(page, tabA)).views.map((view) => view.partition)).size, 1);
    await assertAlive(page, tabA, "home", homeA);
    await assertAlive(page, tabA, report.id, reportA);
    pass("window.open 保持原页和后台表单，main active webContents 跟随所选内部页");

    await clickRail(page, tabA, report.id);
    await webviewEvaluate(page, tabA, report.id, `history.pushState({}, '', ${JSON.stringify(routedUrl)}); true`);
    await waitFor(async () => (await entry(page, tabA)).pages.find((item) => item.id === report.id)?.lastSessionUrl === routedUrl, "persist SPA URL");
    await selected(page, tabA, report.id, routedUrl, observer);
    await assertTitle(page, tabA, report.id, "Report");
    for (const invalidTitle of ["", routedUrl, new URL(routedUrl).host, new URL(routedUrl).pathname]) {
      await setTitle(page, tabA, report.id, invalidTitle);
      await remains(async () => {
        assert.equal((await entry(page, tabA)).pages.find((item) => item.id === report.id).name, "Report");
        assert.equal((await railState(page, tabA)).items.find((item) => item.id === report.id).text, "Report");
        await assertOuter(page, outerA);
      });
    }
    await setTitle(page, tabA, report.id, "Report");
    await setTitle(page, tabA, "home", "Home A updated");
    await selected(page, tabA, report.id, routedUrl, observer);
    assert.equal((await entry(page, tabA)).pages.length, 3);
    pass("pushState 仅更新内部 URL，空/URL/域名/路径标题不覆盖真标题；后台标题不抢活动页");

    await clickRail(page, tabA, "home");
    assert.equal((await openPopup(page, tabA, routedUrl)).id, report.id);
    await remains(async () => assert.equal((await entry(page, tabA)).pages.length, 3));
    await clickRail(page, tabA, "home");
    assert.equal((await openPopup(page, tabA, detailUrl, "window")).id, detail.id);
    await remains(async () => assert.equal((await entry(page, tabA)).pages.length, 3));
    await clickRail(page, tabA, "home");
    const originalUrlPage = await openPopup(page, tabA, reportUrl);
    assert.notEqual(originalUrlPage.id, report.id, "old navigation URL must not deduplicate a routed page");
    assert.equal((await entry(page, tabA)).pages.length, 4);
    await clickRail(page, tabA, originalUrlPage.id, "remove");
    const survivor = (await entry(page, tabA)).activePageId;
    assert.ok(["home", report.id, detail.id].includes(survivor));
    await selected(page, tabA, survivor, undefined, observer);
    await assertAlive(page, tabA, "home", homeA);
    await assertAlive(page, tabA, report.id, reportA);
    await assertAlive(page, tabA, detail.id, detailA);
    await assertOuter(page, outerA);
    pass("去重只匹配同入口当前 URL；关闭当前内部页保留入口与全部幸存页面");

    const tabB = await createEntry(page, "Pinned Entry B", homeBUrl);
    const homeB = await markPage(page, tabB, "home");
    await webviewEvaluate(page, tabB, "home", "document.cookie = 'sid=beta-only; Path=/'; localStorage.setItem('shared-state', 'beta-only'); true");
    let expectedOuter = await outerIdentity(page);
    const activeA = (await entry(page, tabA)).activePageId;
    const reportB = await openPopup(page, tabB, routedUrl);
    const markedB = await markPage(page, tabB, reportB.id);
    await selected(page, tabB, reportB.id, routedUrl, observer);
    assert.equal((await entry(page, tabA)).activePageId, activeA);
    assert.equal((await viewState(page, tabA)).active, false);
    assert.equal((await entry(page, tabB)).pages.length, 2);
    const bViews = (await viewState(page, tabB)).views;
    assert.equal(bViews[0].partition, bViews[1].partition);
    assert.notEqual(bViews[0].partition, pair[0].partition);
    assert.deepEqual(await webviewEvaluate(page, tabB, reportB.id, storage), { cookie: "sid=beta-only", value: "beta-only" });
    assert.deepEqual(await webviewEvaluate(page, tabA, report.id, storage), { cookie: "sid=alpha-three", value: "alpha-three" });
    await clickRail(page, tabB, "home");
    assert.equal((await openPopup(page, tabB, routedUrl, "window")).id, reportB.id);
    await assertOuter(page, expectedOuter);
    await assertAlive(page, tabB, "home", homeB);
    await assertAlive(page, tabB, reportB.id, markedB);
    pass("两个入口同 URL 不串页、不串会话，重复打开只激活本入口页面");

    await page.locator(`.tab-item[data-id="${tabA}"] .tab-main`).click();
    await clickRail(page, tabA, report.id);
    await selected(page, tabA, report.id, routedUrl, observer);
    await clickRail(page, tabA, detail.id, "remove");
    await selected(page, tabA, report.id, routedUrl, observer);
    assert.deepEqual((await entry(page, tabA)).pages.map((item) => item.id), ["home", report.id]);
    await assertAlive(page, tabA, "home", homeA);
    await assertAlive(page, tabA, report.id, reportA);
    await assertAlive(page, tabB, reportB.id, markedB);
    await assertOuter(page, expectedOuter);
    pass("真实 rail 点击关闭后台页不切换当前页、不删除入口或其他入口页面");

    await openRailMenu(page, tabA);
    await screenshot(page, "internal-pages");
    await page.locator("header.brand").click();
    await waitFor(async () => !(await railState(page, tabA)).menuOpen, "outside click dismisses rail");
    await openRailMenu(page, tabA);
    await page.keyboard.press("Escape");
    await waitFor(async () => !(await railState(page, tabA)).menuOpen, "Escape dismisses rail");
    await openRailMenu(page, tabA);
    const box = await page.locator(webviewSelector(tabA)).boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100);
    await page.mouse.click(box.x + box.width - 60, box.y + box.height / 2);
    await waitFor(async () => !(await railState(page, tabA)).menuOpen, "guest mouse click dismisses rail");
    pass("外点、Esc、真实网页点击均关闭弹层");

    await page.locator("#add-tab-button").click();
    assert.equal(await page.locator("#tab-return-bookmark-visible").count(), 0);
    assert.equal(await page.locator("#tab-return-bookmark-enabled").isChecked(), true);
    await page.keyboard.press("Escape");
    await page.locator(`.tab-item[data-id="${tabA}"] .tab-menu`).click();
    await page.locator("#tab-return-bookmark-enabled").uncheck();
    await page.locator('#tab-form button[type="submit"]').click();
    await waitFor(async () => (await railState(page, tabA)).hidden, "setting hides rail");
    assert.equal((await railState(page, tabB)).hidden, false);
    await page.locator(`.tab-item[data-id="${tabA}"] .tab-menu`).click();
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator("#tab-name").fill("Pinned Entry A renamed");
    await page.locator('#tab-form button[type="submit"]').click();
    expectedOuter = expectedOuter.map((tab) => tab.id === tabA ? { ...tab, name: "Pinned Entry A renamed" } : tab);
    await waitFor(async () => !(await railState(page, tabA)).hidden, "setting restores rail");
    await page.locator(`${viewportSelector(tabA)} .page-return-hide`).click();
    await waitFor(async () => (await railState(page, tabA)).hidden, "rail hide button");
    await page.locator(`.tab-item[data-id="${tabA}"] .tab-menu`).click();
    assert.equal(await page.locator("#tab-return-bookmark-enabled").isChecked(), false);
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator('#tab-form button[type="submit"]').click();
    await waitFor(async () => !(await railState(page, tabA)).hidden, "restore hidden rail from settings");
    await assertAlive(page, tabA, "home", homeA);
    await assertAlive(page, tabA, report.id, reportA);
    await assertTitle(page, tabA, report.id, "Report");
    await assertOuter(page, expectedOuter);
    pass("单开关默认勾选；设置/栏内隐藏可恢复，重命名入口不重载、不覆盖网页标题");

    await clickRail(page, tabA, "home");
    const queued = await openPopup(page, tabA, detailUrl, "window");
    assert.notEqual(queued.id, detail.id);
    await webviewEvaluate(page, tabA, queued.id, `history.pushState({}, '', ${JSON.stringify(queuedUrl)}); true`);
    await waitFor(async () => (await entry(page, tabA)).pages.find((item) => item.id === queued.id)?.lastSessionUrl === queuedUrl, "persist inactive internal route");
    await clickRail(page, tabA, "home");
    await webviewEvaluate(page, tabA, "home", `history.pushState({}, '', ${JSON.stringify(deepHomeUrl)}); true`);
    await waitFor(async () => (await entry(page, tabA)).pages.find((item) => item.id === "home")?.lastSessionUrl === deepHomeUrl, "persist home route");
    await clickRail(page, tabA, report.id);
    await selected(page, tabA, report.id, routedUrl, observer);
    await assertAlive(page, tabA, report.id, reportA);
    await assertAlive(page, tabA, "home", homeA);
    const beforeRestartA = await entry(page, tabA);
    const beforeRestartB = await entry(page, tabB);
    assert.equal(beforeRestartA.url, homeUrl);
    observer.close();
    observer = null;
    await app.close();
    app = null;
    requests.length = 0;

    await launch();
    await selected(page, tabA, report.id, routedUrl);
    const restoredA = await entry(page, tabA);
    const restoredB = await entry(page, tabB);
    const pageFields = (items) => items.map(({ id, url, name, nameSource, lastSessionUrl }) => ({ id, url, name, nameSource, lastSessionUrl }));
    assert.deepEqual(pageFields(restoredA.pages.filter((item) => item.id !== "home")), pageFields(beforeRestartA.pages.filter((item) => item.id !== "home")));
    assert.deepEqual(restoredA.pages.map((item) => item.id), beforeRestartA.pages.map((item) => item.id));
    assert.deepEqual(pageFields(restoredB.pages.filter((item) => item.id !== "home")), pageFields(beforeRestartB.pages.filter((item) => item.id !== "home")));
    assert.deepEqual(restoredB.pages.map((item) => item.id), beforeRestartB.pages.map((item) => item.id));
    assert.equal(restoredB.activePageId, beforeRestartB.activePageId);
    assert.equal(restoredA.activePageId, beforeRestartA.activePageId);
    await remains(async () => {
      assert.equal(requests.some((request) => request.path.startsWith("/detail")), false, "inactive internal page stays lazy");
      assert.equal(requests.some((request) => request.path === new URL(deepHomeUrl).pathname + new URL(deepHomeUrl).search), false, "home must not replay its deep route");
      assert.equal(requests.filter((request) => request.path.startsWith("/report")).length, 1, "only the selected entry's internal report loads");
    });
    assert.deepEqual(await webviewEvaluate(page, tabA, report.id, storage), { cookie: "sid=alpha-three", value: "alpha-three" });
    assert.ok(requests.some((request) => request.path === "/report/routed?case=synthetic" && request.cookie === "sid=alpha-three"), "restored cookie is available on first request, not reseeded by fixture");
    await assertOuter(page, expectedOuter);
    await assertTitle(page, tabA, report.id, "Report");
    pass("重启恢复内部页 ID/URL/真标题/activePageId 和 Cookie，未选内部页不加载");

    const restartedReport = await markPage(page, tabA, report.id);
    const reportLoads = requests.filter((request) => request.path.startsWith("/report")).length;
    await clickRail(page, tabA, "home");
    await selected(page, tabA, "home", homeUrl, observer);
    assert.deepEqual(await webviewEvaluate(page, tabA, "home", storage), { cookie: "sid=alpha-three", value: "alpha-three" });
    await clickRail(page, tabA, queued.id);
    await selected(page, tabA, queued.id, queuedUrl, observer);
    assert.ok(requests.some((request) => request.path === "/detail/queued?case=synthetic"));
    await clickRail(page, tabA, report.id);
    await selected(page, tabA, report.id, routedUrl, observer);
    await assertAlive(page, tabA, report.id, restartedReport);
    assert.equal(requests.filter((request) => request.path.startsWith("/report")).length, reportLoads, "switching resident pages must not reload");
    await page.locator(`.tab-item[data-id="${tabB}"] .tab-main`).click();
    await selected(page, tabB, reportB.id, routedUrl, observer);
    assert.deepEqual(await webviewEvaluate(page, tabB, reportB.id, storage), { cookie: "sid=beta-only", value: "beta-only" });
    await assertOuter(page, expectedOuter);
    await screenshot(page, "restored-pages");
    pass("home 重启后使用入口 URL；懒页按需恢复，切页不重载，另一入口会话和自定义名称不变");

    const backgroundUrl = `${origin}/detail/background`;
    const requestBackground = () => page.evaluate(({ id, url }) => handleWebviewNewPage({
      webContentsId: webviewForTab(id).getWebContentsId(), url, disposition: "background-tab"
    }), { id: tabB, url: backgroundUrl });
    await requestBackground();
    let backgroundPage;
    await waitFor(async () => {
      backgroundPage = (await entry(page, tabB)).pages.find((item) => item.url === backgroundUrl);
      return backgroundPage && (await viewState(page, tabB)).views.some((view) => view.id === backgroundPage.id && view.url === backgroundUrl && view.hidden);
    }, "background page mounted without selection");
    await selected(page, tabB, reportB.id, routedUrl, observer);
    const backgroundCount = (await entry(page, tabB)).pages.length;
    await requestBackground();
    assert.equal((await entry(page, tabB)).pages.length, backgroundCount);
    await selected(page, tabB, reportB.id, routedUrl, observer);
    await clickRail(page, tabB, backgroundPage.id, "remove");
    await assertOuter(page, expectedOuter);
    pass("background-tab 通知只在所属入口创建或复用后台页，不抢选中页面");

    await webviewEvaluate(page, tabB, null, `window.open(${JSON.stringify(`${origin}/loading`)}, '_blank'); true`);
    let loading;
    await waitFor(async () => {
      const tab = await entry(page, tabB);
      loading = tab.pages.find((item) => item.url === `${origin}/loading`);
      return finishLoading && loading && tab.activePageId === loading.id
        && await page.locator(webviewSelector(tabB, loading.id)).evaluate((view) => view.isLoading());
    }, "streaming page is loading");
    await clickRail(page, tabB, reportB.id);
    assert.equal(await page.locator("#reload-button").evaluate((button) => button.classList.contains("loading")), false, "loaded page must not inherit a background page's stop state");
    await clickRail(page, tabB, loading.id);
    assert.equal(await page.locator("#reload-button").evaluate((button) => button.classList.contains("loading")), true, "loading page must restore its stop state");
    finishLoading();
    await waitFor(() => page.locator(webviewSelector(tabB, loading.id)).evaluate((view) => !view.isLoading()), "streaming page completed");
    await clickRail(page, tabB, loading.id, "remove");
    await selected(page, tabB, reportB.id, routedUrl, observer);
    pass("切换加载中和已完成页面时，停止/刷新状态对应当前内部页");

    const splitReport = await markPage(page, tabA, report.id);
    await page.evaluate((id) => toggleRightSidebar(true, id), tabA);
    await assertAlive(page, tabA, report.id, splitReport);
    await clickRail(page, tabA, "home");
    assert.equal(await page.evaluate(() => rightSplitTabId), tabA, "internal page selection must not move its entry out of the split");
    assert.equal(await page.evaluate(() => activeTabId), tabB, "split page selection must not replace the main entry");
    assert.equal(await page.locator(`${viewportSelector(tabA)} .tab-webview:not([hidden])`).getAttribute("data-page-id"), "home");
    await assertAlive(page, tabA, report.id, splitReport);
    await page.evaluate(() => toggleRightSidebar(false));
    await assertAlive(page, tabA, report.id, splitReport);
    pass("分屏开合与内切页保持页面状态，且不交换外层入口位置");

    await page.locator(`.tab-item[data-id="${tabB}"] .tab-main`).click();
    await clickRail(page, tabB, "home", "remove");
    await selected(page, tabB, reportB.id, routedUrl, observer);
    await page.evaluate(({ tabId, pageId }) => closeWebPage(tabId, pageId), { tabId: tabB, pageId: reportB.id });
    await selected(page, tabB, "home", homeBUrl, observer);
    assert.deepEqual((await entry(page, tabB)).pages.map((item) => item.id), ["home"]);
    await page.keyboard.press("Escape");
    await waitFor(async () => {
      const rail = await railState(page, tabB);
      return !rail.menuOpen && rail.hidden;
    }, "rail collapses once the surviving menu closes");
    await assertOuter(page, expectedOuter);
    assert.deepEqual(await webviewEvaluate(page, tabB, "home", storage), { cookie: "sid=beta-only", value: "beta-only" });
    pass("关闭 home 和最后内部页仍保留固定入口及会话，并重建 home");

    // 关单个页签后面板保持打开；面板收起后不足 2 页才隐藏图标栏。
    await page.locator(`.tab-item[data-id="${tabA}"] .tab-main`).click();
    await clickRail(page, tabA, "home");
    await openRailMenu(page, tabA);
    const removable = (await entry(page, tabA)).pages.filter((item) => item.id !== "home").map((item) => item.id);
    assert.ok(removable.length >= 2, "entry needs at least two closable pages");
    for (const pageId of removable) {
      await page.locator(`${viewportSelector(tabA)} .page-return-menu-item[data-page-id="${pageId}"] .page-return-menu-remove`).click();
      await waitFor(async () => {
        const rail = await railState(page, tabA);
        return rail.menuOpen && !rail.hidden && rail.items.every((item) => item.id !== pageId);
      }, `menu survives closing ${pageId}`);
    }
    assert.equal((await railState(page, tabA)).items.length, 1, "menu keeps showing the last page");
    await page.keyboard.press("Escape");
    await waitFor(async () => {
      const rail = await railState(page, tabA);
      return !rail.menuOpen && rail.hidden;
    }, "single-page rail collapses once the menu closes");
    pass("关单个页后面板保持打开，面板收起后不足 2 页才隐藏图标栏");

    // 工具栏返回恢复"上一个页面"（来源页）而不是重载入口首页。
    const backSource = await markPage(page, tabA, "home");
    const navTargetUrl = `${origin}/report/nav-target?case=back`;
    const navTarget = await openPopup(page, tabA, navTargetUrl);
    await waitFor(async () => (await entry(page, tabA)).pages.find((item) => item.id === navTarget.id)?.openedFrom === "home", "popup records its source page");
    await page.locator("#back-button").click();
    await waitFor(async () => (await entry(page, tabA)).activePageId === "home", "back selects the source page");
    await waitFor(async () => {
      const visible = (await viewState(page, tabA)).views.filter((view) => !view.hidden);
      return visible.length === 1 && visible[0].id === "home" && visible[0].url === homeUrl;
    }, "source page view is restored without a reload");
    assert.ok((await entry(page, tabA)).pages.some((item) => item.id === navTarget.id), "popup page stays in the list");
    await assertAlive(page, tabA, "home", backSource);
    pass("工具栏返回切回来源页并保留现场，popup 页仍在列表");

    // 不开启页面标签：popup 原地覆盖当前页，返回用原生历史回到被覆盖的页。
    const overlayHomeUrl = `${origin}/home?entry=c`;
    const tabC = await createEntry(page, "Pinned Entry C", overlayHomeUrl, { pageTabs: false });
    const overlayTargetUrl = `${origin}/detail/overlay?case=cover`;
    await webviewEvaluate(page, tabC, null, `(() => {
      const control = document.querySelector("#open-report");
      if (!control) throw new Error("popup fixture control missing");
      control.href = ${JSON.stringify(overlayTargetUrl)};
      control.click();
      return true;
    })()`);
    await waitFor(async () => {
      const view = (await viewState(page, tabC)).views.find((item) => item.id === "home");
      return view?.url === overlayTargetUrl;
    }, "popup overwrites the source page in place");
    assert.deepEqual((await entry(page, tabC)).pages.map((item) => item.id), ["home"], "overlay mode never creates internal pages");
    assert.equal(await page.locator(`${viewportSelector(tabC)} .page-return-bookmark`).isHidden(), true, "rail stays hidden without page tabs");
    assert.equal(await page.locator(webviewSelector(tabC, "home")).evaluate((webview) => webview.canGoBack()), true, "overlay navigation keeps native back history");
    await page.locator("#back-button").click();
    await waitFor(async () => {
      const view = (await viewState(page, tabC)).views.find((item) => item.id === "home");
      return view?.url === overlayHomeUrl;
    }, "toolbar back returns to the overwritten page");
    await page.evaluate(({ id, url }) => handleWebviewNewPage({
      webContentsId: webviewForTab(id).getWebContentsId(), url, disposition: "background-tab"
    }), { id: tabC, url: `${origin}/detail/overlay-bg?case=cover` });
    await waitFor(async () => {
      const view = (await viewState(page, tabC)).views.find((item) => item.id === "home");
      return view?.url === `${origin}/detail/overlay-bg?case=cover`;
    }, "background popup overwrites in overlay mode too");
    assert.deepEqual((await entry(page, tabC)).pages.map((item) => item.id), ["home"]);
    pass("不开启页面标签时 popup 原地覆盖并可返回，背景请求同样覆盖");

    assert.deepEqual(pageErrors, [], "internal page interactions must not emit renderer errors");
  } catch (error) {
    console.error("  [FAIL] page tabs E2E", error?.stack || error);
    process.exitCode = 1;
    await screenshot(page, "failure").catch((captureError) => console.error("[SCREENSHOT FAILED]", captureError.message));
  } finally {
    finishLoading?.();
    observer?.close();
    if (app) await app.close().catch((error) => { console.error("[FAIL] Electron cleanup", error.message); process.exitCode = 1; });
    if (server) await new Promise((resolve) => server.close(resolve));
  }
  console.log(`\n===== Page tabs E2E: ${passed} groups passed; exit ${process.exitCode || 0} =====`);
  process.exit(process.exitCode || 0);
})();
