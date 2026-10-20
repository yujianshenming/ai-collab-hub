const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("window-open-self-e2e");

async function waitForPageCondition(page, predicate, argument, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(predicate, argument)) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw lastError || new Error(`page condition timed out after ${timeout}ms`);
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

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      if (req.url === "/home") {
        res.end(`<!doctype html><html><head><title>Home</title></head><body>
          <script>
            window.addEventListener("qiankun:event", (event) => {
              const detail = event.detail || {};
              if (detail.messageType === "COURSE_HOME" && detail.data?.type === "agent") {
                window.open("/detail?courseId=" + encodeURIComponent(detail.data.info.courseId), "_blank");
              }
            });
          </script>
          <input id="draft" aria-label="Unsaved course draft">
          <button id="window-open-self" type="button" onclick="window.dispatchEvent(new CustomEvent('qiankun:event', { detail: { messageType: 'COURSE_HOME', data: { type: 'agent', info: { courseId: 'course-123' } } } }))">Open course</button>
        </body></html>`);
        return;
      }
      res.end("<!doctype html><html><head><title>Detail</title></head><body><h1>Detail</h1></body></html>");
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const { port } = server.address();
    const homeUrl = `http://127.0.0.1:${port}/home`;
    const detailUrl = `http://127.0.0.1:${port}/detail?courseId=course-123`;

    process.env.PERSONAL_WORKBENCH_LOCAL_SERVER_PORT = String(await reserveLoopbackPort());
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Window Open Self Test");
    await page.locator("#tab-url").fill(homeUrl);
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator('#tab-form button[type="submit"]').click();

    const savedTabs = () => page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]"));
    await waitForPageCondition(page, () => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]")
      .some((tab) => tab.name === "Window Open Self Test"));
    const before = await savedTabs();
    const tabId = before.find((tab) => tab.name === "Window Open Self Test").id;
    const viewport = `.tab-viewport[data-id="${tabId}"]`;
    const homeSelector = `${viewport} .tab-webview[data-page-id="home"]`;
    await waitForPageCondition(page, ({ selector, expected }) => {
      const webview = document.querySelector(selector);
      try { return webview?.getURL() === expected && !webview.hidden; } catch { return false; }
    }, { selector: homeSelector, expected: homeUrl });
    await waitForPageCondition(page, async (selector) => document.querySelector(selector)
      .executeJavaScript("Boolean(document.querySelector('#window-open-self'))"), homeSelector);
    assert.deepEqual((await savedTabs()).find((tab) => tab.id === tabId).pages.map((item) => item.id), ["home"]);
    const marker = randomUUID();
    const homeContentsId = await page.locator(homeSelector).evaluate(async (webview, value) => {
      await webview.executeJavaScript(`window.__marker = ${JSON.stringify(value)}; document.querySelector('#draft').value = 'synthetic course draft'; true`);
      return webview.getWebContentsId();
    }, marker);

    const openCourse = () => page.locator(`${viewport} .tab-webview:not([hidden])`).evaluate((webview) =>
      webview.executeJavaScript("document.querySelector('#window-open-self').click(); true", true));
    await openCourse();
    await waitForPageCondition(page, ({ id, expected }) => {
      const tab = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]").find((item) => item.id === id);
      const detail = tab?.pages?.find((item) => (item.lastSessionUrl || item.url) === expected);
      const viewport = document.querySelector(`.tab-viewport[data-id="${id}"]`);
      const visible = viewport?.querySelectorAll(".tab-webview:not([hidden])");
      try {
        return Boolean(detail && detail.name === "Detail" && detail.nameSource === "page"
          && tab.activePageId === detail.id && viewport.classList.contains("active")
          && visible.length === 1 && visible[0].dataset.pageId === detail.id && visible[0].getURL() === expected);
      } catch { return false; }
    }, { id: tabId, expected: detailUrl });

    const after = await savedTabs();
    const identity = (tabs) => tabs.map(({ id, name, url }) => ({ id, name, url }));
    assert.deepEqual(identity(after), identity(before), "qiankun must not add or rename an outer entry");
    assert.equal(await page.locator(".tab-item[data-id]").count(), before.length);
    assert.equal((await page.locator("#active-title").textContent()).trim(), "Window Open Self Test");
    const entry = after.find((tab) => tab.id === tabId);
    assert.equal(entry.pages.length, 2);
    const detail = entry.pages.find((item) => item.id !== "home");
    assert.equal(detail.lastSessionUrl, detailUrl);
    const resident = await page.locator(`${viewport} .tab-webview`).evaluateAll((views) => views.map((view) => ({
      id: view.dataset.pageId, hidden: view.hidden, partition: view.getAttribute("partition")
    })));
    assert.equal(resident.length, 2);
    assert.equal(resident.find((view) => view.id === "home").hidden, true);
    assert.ok(resident[0].partition);
    assert.equal(resident[0].partition, resident[1].partition);
    const homeState = await page.locator(homeSelector).evaluate(async (webview) => ({
      contentsId: webview.getWebContentsId(), url: webview.getURL(),
      state: await webview.executeJavaScript("({ marker: window.__marker, draft: document.querySelector('#draft').value })")
    }));
    assert.deepEqual(homeState, { contentsId: homeContentsId, url: homeUrl, state: { marker, draft: "synthetic course draft" } });

    await page.locator(`${viewport} .page-return-action`).click();
    assert.equal((await page.locator(`${viewport} .page-return-menu-item[data-page-id="${detail.id}"] .page-return-menu-title`).textContent()).trim(), "Detail");
    await page.locator(`${viewport} .page-return-menu-item[data-page-id="home"] .page-return-menu-open`).click();
    await waitForPageCondition(page, (id) => {
      const tab = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]").find((item) => item.id === id);
      return tab?.activePageId === "home" && document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview:not([hidden])`)?.dataset.pageId === "home";
    }, tabId);
    await openCourse();
    await waitForPageCondition(page, ({ id, pageId }) => {
      const tab = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]").find((item) => item.id === id);
      return tab?.activePageId === pageId && tab.pages.length === 2;
    }, { id: tabId, pageId: detail.id });
    assert.deepEqual(identity(await savedTabs()), identity(before));
    console.log("[PASS] qiankun COURSE_HOME opens/reuses same-entry detail; outer entry and home state survive");
  } catch (error) {
    console.error("[FAIL] qiankun COURSE_HOME event regression", error?.stack || error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch((error) => { console.error("[FAIL] Electron cleanup", error.message); process.exitCode = 1; });
    if (server) await new Promise((resolve) => server.close(resolve));
  }
})();
