// E2E: a transient main-frame load failure must not leave a web tab blank forever.
// The first request is deliberately reset by the local server; subsequent
// requests return a valid page. This is the smallest repro for a white webview
// whose address bar still contains the requested URL.
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("webview-load-recovery-e2e");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitForPageCondition(page, predicate, argument, timeout = 8000) {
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
  let attempts = 0;
  try {
    server = http.createServer((req, res) => {
      if (req.url !== "/flaky") {
        res.writeHead(404);
        res.end();
        return;
      }

      attempts += 1;
      if (attempts === 1) {
        req.socket.destroy();
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><title>Recovered</title></head><body>Recovered after transient failure</body></html>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const flakyUrl = `http://127.0.0.1:${port}/flaky`;

    console.log("  [STEP] launch isolated workbench");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.locator("#add-tab-button").waitFor({ state: "visible", timeout: 30000 });

    console.log("  [STEP] create web tab against a server that fails once");
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Flaky load recovery");
    await page.locator("#tab-url").fill(flakyUrl);
    await page.locator('#tab-form button[type="submit"]').click();

    const tabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "Flaky load recovery")?.id || "";
    });
    record("flaky web tab created", Boolean(tabId));

    await waitForPageCondition(page, () => {
      return Boolean(document.querySelector(".tab-webview"));
    }, null, 5000);
    await new Promise((resolve) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (attempts >= 1 || Date.now() >= deadline) return resolve();
        setTimeout(poll, 50);
      };
      poll();
    });
    record("the first request reaches the deliberate transient failure", attempts >= 1, `attempts=${attempts}`);

    await waitForPageCondition(page, async (id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        const body = await webview?.executeJavaScript?.("document.body?.innerText || ''");
        return String(body || "").includes("Recovered after transient failure");
      } catch {
        return false;
      }
    }, tabId, 8000);
    record("a transient webview failure recovers without manual reload", attempts >= 2, `attempts=${attempts}`);
  } catch (error) {
    record("webview load recovery E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Webview load recovery E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
