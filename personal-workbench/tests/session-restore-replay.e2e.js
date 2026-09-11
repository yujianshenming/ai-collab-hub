// E2E: restart starts at configured home and retains the previous deep page as
// a manual page-return entry.
//
// Reproduces the user-reported "stuck on a deep page after restart" bug at the
// navigation layer: a tab is closed while viewing a deep page, then the app is
// relaunched (same user data dir). The saved URL must remain a manual entry;
// startup uses only the configured URL.
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("session-restore-replay-e2e");
const userDataDir = process.env.PERSONAL_WORKBENCH_USER_DATA;
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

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

async function webviewUrlOf(page, id) {
  return page.evaluate((tabId) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${tabId}"] .tab-webview`);
    try {
      return webview?.getURL?.() || "";
    } catch {
      return "";
    }
  }, id);
}

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      const title = { "/detail": "Detail" }[req.url] || "Home";
      res.end(`<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const homeUrl = `http://127.0.0.1:${port}/home`;
    const detailUrl = `http://127.0.0.1:${port}/detail`;

    console.log("  [STEP] launch workbench (first session)");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);

    console.log("  [STEP] create a bookmark-enabled web tab at home");
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Replay Restore Test");
    await page.locator("#tab-url").fill(homeUrl);
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator('#tab-form button[type="submit"]').click();
    const tabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "Replay Restore Test")?.id || "";
    });
    record("web tab created for replay test", Boolean(tabId));

    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: homeUrl }, 15000);

    console.log("  [STEP] navigate into a deep page (simulates the stuck page)");
    await page.evaluate(({ id, target }) => {
      return document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`).loadURL(target);
    }, { id: tabId, target: detailUrl });
    await waitForPageCondition(page, ({ id, expected }) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return tab?.lastSessionUrl === expected && tab?.lastVisitedUrl === expected;
    }, { id: tabId, expected: detailUrl });
    record("deep page recorded as last session url", true);

    console.log("  [STEP] close app to simulate a restart");
    await app.close().catch(() => {});
    app = null;
    await new Promise((resolve) => setTimeout(resolve, 400));

    console.log("  [STEP] relaunch workbench (same user data dir = persistent tabs)");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page2 = await app.firstWindow({ timeout: 30000 });
    page2.setDefaultTimeout(10000);
    await page2.waitForTimeout(900);

    console.log("  [STEP] wait for the tab to start at configured home");
    await waitForPageCondition(page2, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: homeUrl }, 15000);
    record("tab starts at configured home after restart", true);

    const savedPageAfterRestart = await page2.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((candidate) => candidate.id === id)?.lastSessionUrl || "";
    }, tabId);
    record("previous deep page remains available as a manual entry", savedPageAfterRestart === detailUrl, savedPageAfterRestart);

    const canGoBack = await page2.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return Boolean(webview?.canGoBack?.());
      } catch {
        return false;
      }
    }, tabId);
    record("restart does not fabricate native deep-page history", canGoBack === false, String(canGoBack));

    const toolbarState = await page2.evaluate((id) => {
      const addressBar = document.querySelector("#address-bar");
      const viewport = document.querySelector(`.tab-viewport[data-id="${id}"]`);
      return {
        activeTabId: localStorage.getItem("personal_workbench_active") || "",
        workspaceClass: document.querySelector("#workspace")?.className || "",
        addressBarDisplay: getComputedStyle(addressBar).display,
        viewportActive: Boolean(viewport?.classList.contains("active"))
      };
    }, tabId);
    const toolbarReady = toolbarState.activeTabId === tabId
      && toolbarState.addressBarDisplay !== "none"
      && toolbarState.viewportActive;
    record(
      "restored web tab keeps the browser toolbar visible",
      toolbarReady,
      toolbarReady ? "" : JSON.stringify(toolbarState)
    );

  } catch (error) {
    record("session restore replay E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Session restore replay E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
