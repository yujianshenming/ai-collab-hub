const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("window-open-self-e2e");

async function waitForPageCondition(page, predicate, argument, timeout = 10000) {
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

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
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
          <button id="window-open-self" type="button" onclick="window.dispatchEvent(new CustomEvent('qiankun:event', { detail: { messageType: 'COURSE_HOME', data: { type: 'agent', info: { courseId: 'course-123' } } } }))">Open course</button>
        </body></html>`);
        return;
      }
      res.end("<!doctype html><html><head><title>Detail</title></head><body><h1>Detail</h1></body></html>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const homeUrl = `http://127.0.0.1:${port}/home`;
    const detailUrl = `http://127.0.0.1:${port}/detail?courseId=course-123`;

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Window Open Self Test");
    await page.locator("#tab-url").fill(homeUrl);
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator('#tab-form button[type="submit"]').click();

    const tabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "Window Open Self Test")?.id || "";
    });
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: homeUrl }, 15000);

    await page.evaluate((id) => {
      return document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)
        ?.executeJavaScript("document.querySelector('#window-open-self')?.click()");
    }, tabId);
    await waitForPageCondition(page, ({ id, expected }) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return tab?.lastVisitedUrl === expected.current
        && tab?.lastSessionUrl === expected.current
        && tab?.returnBookmarkUrl === expected.previous;
    }, { id: tabId, expected: { current: detailUrl, previous: homeUrl } }, 15000);
    console.log("[PASS] qiankun COURSE_HOME event reuses the current web tab");
  } catch (error) {
    console.error("[FAIL] qiankun COURSE_HOME event regression", error?.stack || error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }
})();
