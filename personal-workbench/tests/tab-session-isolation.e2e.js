// Real Electron isolation coverage for ordinary web tabs. The fixture uses a
// local origin and synthetic account markers; it never touches a real account.
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("tab-session-isolation-e2e");
const userDataDir = process.env.PERSONAL_WORKBENCH_USER_DATA;
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitFor(condition, timeout = 15000) {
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
  throw lastError || new Error(`condition timed out after ${timeout}ms`);
}

async function createTab(page, name, url) {
  await page.locator("#add-tab-button").click();
  await page.locator("#tab-name").fill(name);
  await page.locator("#tab-url").fill(url);
  await page.locator('#tab-form button[type="submit"]').click();
  const id = await page.evaluate((tabName) => {
    const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
    return saved.find((tab) => tab.name === tabName)?.id || "";
  }, name);
  if (!id) throw new Error(`tab ${name} was not persisted`);
  await waitFor(async () => page.evaluate((tabId) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${tabId}"] .tab-webview`);
    try { return webview?.getURL?.() === webview?.src; } catch { return false; }
  }, id));
  return id;
}

async function webviewEvaluate(page, tabId, source) {
  return page.evaluate(async ({ id, script }) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    if (!webview?.executeJavaScript) throw new Error(`webview ${id} is not ready`);
    return webview.executeJavaScript(script, true);
  }, { id: tabId, script: source });
}

async function webviewUrl(page, tabId) {
  return page.evaluate((id) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    try { return webview?.getURL?.() || ""; } catch { return ""; }
  }, tabId);
}

async function waitForWebviewUrl(page, tabId, expected) {
  await waitFor(async () => (await webviewUrl(page, tabId)) === expected);
}

function accountScript(account, formValue) {
  return `(() => {
    document.cookie = "sid=${account}; Path=/";
    localStorage.setItem("account", ${JSON.stringify(account)});
    const input = document.querySelector("#account-form");
    if (input) input.value = ${JSON.stringify(formValue)};
    const scroller = document.scrollingElement || document.documentElement;
    scroller.scrollTop = 180;
    return { cookie: document.cookie, storage: localStorage.getItem("account"), form: input?.value || "", scroll: scroller.scrollTop };
  })()`;
}

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      const title = req.url.includes("deep") ? "Deep" : "Home";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>${title}</title><body><form><input id="account-form"></form><main style="height:2400px">${title}</main></body>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const homeA = `http://127.0.0.1:${port}/home?tab=A`;
    const homeB = `http://127.0.0.1:${port}/home?tab=B`;
    const homeC = `http://127.0.0.1:${port}/home?tab=C`;
    const deepB = `http://127.0.0.1:${port}/deep?tab=B`;

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(800);

    const tabA = await createTab(page, "Isolation A", homeA);
    const accountA = await webviewEvaluate(page, tabA, accountScript("test-account-A", "A-form"));
    const tabB = await createTab(page, "Isolation B", homeB);
    const accountB = await webviewEvaluate(page, tabB, accountScript("test-account-B", "B-form"));
    record("same-origin tabs keep independent cookies and storage", accountA.cookie.includes("sid=test-account-A")
      && accountB.cookie.includes("sid=test-account-B")
      && accountA.storage === "test-account-A"
      && accountB.storage === "test-account-B");

    const isolatedRead = await Promise.all([tabA, tabB].map((id) => webviewEvaluate(page, id,
      "({ cookie: document.cookie, storage: localStorage.getItem('account'), form: document.querySelector('#account-form')?.value || '', scroll: (document.scrollingElement || document.documentElement).scrollTop })")));
    record("switching tabs preserves form and scroll state", isolatedRead[0].form === "A-form"
      && isolatedRead[1].form === "B-form"
      && isolatedRead[0].scroll >= 100
      && isolatedRead[1].scroll >= 100);

    await page.evaluate((id) => activateTab(id), tabA);
    await page.evaluate((id) => activateTab(id), tabB);
    await page.evaluate((id) => toggleRightSidebar(true, id), tabA);
    const splitState = await page.evaluate(({ a, b }) => ({
      aParent: document.querySelector(`.tab-viewport[data-id="${a}"]`)?.parentElement?.id || "",
      bParent: document.querySelector(`.tab-viewport[data-id="${b}"]`)?.parentElement?.id || ""
    }), { a: tabA, b: tabB });
    record("split view keeps both tab webviews mounted", [splitState.aParent, splitState.bParent].every(Boolean)
      && splitState.aParent !== splitState.bParent);
    await page.evaluate(() => toggleRightSidebar(false));

    await page.evaluate((id) => activateTab(id), tabB);
    await webviewEvaluate(page, tabB, `location.href = ${JSON.stringify(deepB)}`);
    await waitForWebviewUrl(page, tabB, deepB);
    await page.evaluate((id) => document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)?.reload(), tabB);
    await waitForWebviewUrl(page, tabB, deepB);
    const afterRefresh = await webviewEvaluate(page, tabB,
      "({ cookie: document.cookie, storage: localStorage.getItem('account') })");
    record("refresh keeps the tab's authenticated storage", afterRefresh.cookie.includes("sid=test-account-B")
      && afterRefresh.storage === "test-account-B");

    // Change A's label and configured entry. Its stable id keeps the same
    // partition, so the account survives the recreated webview.
    await page.evaluate((id) => openTabDialog(tabs.find((tab) => tab.id === id)), tabA);
    await page.locator("#tab-name").fill("Isolation A renamed");
    const changedA = `http://127.0.0.1:${port}/home?tab=A&entry=changed`;
    await page.locator("#tab-url").fill(changedA);
    await page.locator('#tab-form button[type="submit"]').click();
    await page.evaluate((id) => activateTab(id), tabA);
    await waitForWebviewUrl(page, tabA, changedA);
    const renamedAccount = await webviewEvaluate(page, tabA, "({ cookie: document.cookie, storage: localStorage.getItem('account') })");
    record("renaming and changing the entry URL keep the account", renamedAccount.cookie.includes("sid=test-account-A")
      && renamedAccount.storage === "test-account-A");

    const tabC = await createTab(page, "Isolation C new", homeC);
    const newTabState = await webviewEvaluate(page, tabC,
      "({ cookie: document.cookie, storage: localStorage.getItem('account') })");
    record("a newly created tab starts with empty site storage", !newTabState.cookie.includes("sid=") && newTabState.storage === null);

    await webviewEvaluate(page, tabA, "document.cookie = 'sid=; Max-Age=0; Path=/'; localStorage.removeItem('account'); true");
    const logoutState = await webviewEvaluate(page, tabB,
      "({ cookie: document.cookie, storage: localStorage.getItem('account') })");
    record("logging out of A does not affect B", !logoutState.cookie.includes("sid=test-account-A")
      && logoutState.cookie.includes("sid=test-account-B")
      && logoutState.storage === "test-account-B");

    await app.close().catch(() => {});
    app = null;
    await new Promise((resolve) => setTimeout(resolve, 400));

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page2 = await app.firstWindow({ timeout: 30000 });
    page2.setDefaultTimeout(10000);
    await page2.waitForTimeout(800);
    await page2.evaluate((id) => activateTab(id), tabA);
    await waitForWebviewUrl(page2, tabA, changedA);
    await page2.evaluate((id) => activateTab(id), tabB);
    await waitForWebviewUrl(page2, tabB, homeB);
    await page2.evaluate((id) => activateTab(id), tabC);
    await waitForWebviewUrl(page2, tabC, homeC);
    const afterRestart = await Promise.all([tabA, tabB, tabC].map((id) => webviewEvaluate(page2, id,
      "({ cookie: document.cookie, storage: localStorage.getItem('account') })")));
    record("restart returns each tab to its configured entry", await webviewUrl(page2, tabB) === homeB
      && await webviewUrl(page2, tabC) === homeC);
    record("restart preserves B and does not resurrect logged-out A", !afterRestart[0].cookie.includes("sid=test-account-A")
      && afterRestart[0].storage === null
      && afterRestart[1].cookie.includes("sid=test-account-B")
      && afterRestart[1].storage === "test-account-B");
    record("restart keeps a new tab empty", !afterRestart[2].cookie.includes("sid=") && afterRestart[2].storage === null);
  } catch (error) {
    record("tab session isolation E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Tab session isolation E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
