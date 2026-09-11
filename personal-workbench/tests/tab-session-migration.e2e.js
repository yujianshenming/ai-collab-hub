// Real Electron migration coverage. The seed process creates a legacy shared
// partition before the workbench is ever opened, so the first-run no-source
// marker cannot hide the migration path being exercised.
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("tab-session-migration-e2e");
const userDataDir = process.env.PERSONAL_WORKBENCH_USER_DATA;
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitFor(condition, timeout = 20000) {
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

async function webviewUrl(page, tabId) {
  return page.evaluate((id) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    try { return webview?.getURL?.() || ""; } catch { return ""; }
  }, tabId);
}

async function waitForWebviewUrl(page, tabId, expected) {
  await waitFor(async () => (await webviewUrl(page, tabId)) === expected);
}

async function webviewEvaluate(page, tabId, source) {
  return page.evaluate(async ({ id, script }) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    if (!webview?.executeJavaScript) throw new Error(`webview ${id} is not ready`);
    return webview.executeJavaScript(script, true);
  }, { id: tabId, script: source });
}

function readLegacySessionScript() {
  return `(() => new Promise((resolve) => {
    const request = indexedDB.open("legacy-workbench-e2e", 1);
    request.onerror = () => resolve({
      cookie: document.cookie,
      storage: localStorage.getItem("legacyAccount"),
      indexed: null
    });
    request.onsuccess = () => {
      const db = request.result;
      let transaction;
      try { transaction = db.transaction("accounts", "readonly"); } catch {
        resolve({ cookie: document.cookie, storage: localStorage.getItem("legacyAccount"), indexed: null });
        return;
      }
      const get = transaction.objectStore("accounts").get("account");
      get.onsuccess = () => resolve({
        cookie: document.cookie,
        storage: localStorage.getItem("legacyAccount"),
    indexed: typeof get.result === "object" ? (get.result?.value || null) : (get.result || null)
      });
      get.onerror = () => resolve({
        cookie: document.cookie,
        storage: localStorage.getItem("legacyAccount"),
        indexed: null
      });
    };
  }))()`;
}

function writeLegacySessionScript(account) {
  return `(() => new Promise((resolve, reject) => {
    // A persistent legacy cookie is the only cookie class Chromium can carry
    // across a closed application; session cookies intentionally expire with
    // the old process and cannot be migrated after shutdown.
    document.cookie = "sid=${account}; Max-Age=3600; Path=/";
    localStorage.setItem("legacyAccount", ${JSON.stringify(account)});
    const request = indexedDB.open("legacy-workbench-e2e", 1);
    request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("accounts")) {
        request.result.createObjectStore("accounts");
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("accounts", "readwrite");
      transaction.objectStore("accounts").put(${JSON.stringify(account)}, "account");
      transaction.oncomplete = () => resolve({ cookie: document.cookie, storage: localStorage.getItem("legacyAccount") });
      transaction.onerror = () => reject(transaction.error || new Error("IndexedDB write failed"));
    };
  }))()`;
}

function createSeedScript() {
  const seedPath = path.join(os.tmpdir(), `personal-workbench-tab-migration-seed-${process.pid}-${Date.now()}.js`);
  const source = `
const { app, BrowserWindow, session } = require("electron");
app.setPath("userData", process.env.PERSONAL_WORKBENCH_USER_DATA);
const legacyPartition = "persist:personal-workbench";
const origin = process.env.PERSONAL_WORKBENCH_E2E_SEED_ORIGIN;
const appIndex = process.env.PERSONAL_WORKBENCH_E2E_APP_INDEX;
let windows = [];
async function loadWindow(win, url) {
  await win.loadURL(url);
  return win;
}
app.whenReady().then(async () => {
  const legacy = session.fromPartition(legacyPartition);
  const legacyWindow = await loadWindow(new BrowserWindow({
    show: false,
    webPreferences: { partition: legacyPartition, contextIsolation: false, nodeIntegration: false }
  }), origin + "/legacy-seed");
  windows.push(legacyWindow);
  await legacyWindow.webContents.executeJavaScript(${JSON.stringify(writeLegacySessionScript("legacy-shared"))}, true);
  await legacy.cookies.flushStore();
  const seedState = await legacyWindow.webContents.executeJavaScript(${JSON.stringify(readLegacySessionScript())}, true);
  const seedCookies = await legacy.cookies.get({ url: origin + "/" });

  const defaultWindow = await loadWindow(new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: false }
  }), "file:///" + appIndex.replace(/\\\\/g, "/").replace(/^\\/+/, ""));
  windows.push(defaultWindow);
  await defaultWindow.webContents.executeJavaScript(${JSON.stringify(`(() => {
    localStorage.setItem("personal_workbench_tabs", ${JSON.stringify(JSON.stringify([
      { id: "legacy-A", name: "Legacy A", type: "web", url: "__HOME_A__" },
      { id: "legacy-B", name: "Legacy B", type: "web", url: "__HOME_B__" }
    ]))});
    localStorage.setItem("personal_workbench_active", "legacy-A");
    return true;
  })()` )}, true);
  // Keep the seed app alive with the default window while closing the only
  // legacy-partition renderer. This lets Chromium checkpoint IndexedDB and the
  // cookie SQLite WAL before the migration snapshot is taken.
  legacyWindow.close();
  await new Promise((resolve) => setTimeout(resolve, 700));
  await legacy.cookies.flushStore();
  globalThis.__seedDone = {
    storagePath: String(legacy.storagePath || ""),
    sessionData: app.getPath("sessionData"),
    legacyDirectoryExists: require("node:fs").existsSync(String(legacy.storagePath || "")),
    seedState,
    seedCookies: seedCookies.map((cookie) => ({ name: cookie.name, value: cookie.value, url: cookie.url, domain: cookie.domain }))
  };
}).catch((error) => {
  globalThis.__seedError = error?.stack || String(error);
});
`;
  fs.writeFileSync(seedPath, source, "utf8");
  return seedPath;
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
  await waitForWebviewUrl(page, id, url);
  return id;
}

(async () => {
  let app;
  let seedApp;
  let server;
  let seedPath;
  try {
    server = http.createServer((req, res) => {
      const requestUrl = new URL(req.url, "http://127.0.0.1");
      const title = requestUrl.pathname === "/deep" ? "Deep" : "Workbench fixture";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>${title}</title><body><h1>${title}</h1><main style="height:1800px">session fixture</main></body>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const homeA = `http://127.0.0.1:${port}/home?tab=A`;
    const homeB = `http://127.0.0.1:${port}/home?tab=B`;
    const homeC = `http://127.0.0.1:${port}/home?tab=C`;
    const deepA = `http://127.0.0.1:${port}/deep?tab=A`;

    seedPath = createSeedScript();
    let seedSource = fs.readFileSync(seedPath, "utf8");
    seedSource = seedSource.replaceAll("__HOME_A__", homeA).replaceAll("__HOME_B__", homeB);
    fs.writeFileSync(seedPath, seedSource, "utf8");
    const seedEnv = {
      ...process.env,
      PERSONAL_WORKBENCH_E2E_SEED_ORIGIN: `http://127.0.0.1:${port}`,
      PERSONAL_WORKBENCH_E2E_APP_INDEX: path.join(root, "index.html")
    };
    seedApp = await electron.launch({ executablePath: electronPath, args: [seedPath], cwd: root, env: seedEnv });
    seedApp.process().stderr?.on("data", (chunk) => console.error(`[seed stderr] ${chunk}`));
    const seedResult = await new Promise(async (resolve, reject) => {
      try {
        await waitFor(async () => {
          const value = await seedApp.evaluate(() => ({ done: globalThis.__seedDone, error: globalThis.__seedError }));
          if (value.error) throw new Error(value.error);
          if (value.done) { resolve(value.done); return true; }
          return false;
        });
      } catch (error) {
        reject(error);
      }
    });
    const expectedLegacyPath = path.join(seedResult.sessionData, "Partitions", "personal-workbench");
    record("fixture seeded the real legacy partition before app bootstrap",
      path.normalize(seedResult.storagePath) === path.normalize(expectedLegacyPath)
        && seedResult.legacyDirectoryExists
        && seedResult.seedState?.cookie?.includes("sid=legacy-shared")
        && seedResult.seedState.storage === "legacy-shared"
        && seedResult.seedState.indexed === "legacy-shared"
        && seedResult.seedCookies?.some((cookie) => cookie.name === "sid" && cookie.value === "legacy-shared")
        && fs.existsSync(expectedLegacyPath));
    await seedApp.close().catch(() => {});
    seedApp = null;
    await new Promise((resolve) => setTimeout(resolve, 500));

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);
    await waitFor(() => page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.some((tab) => tab.id === "legacy-A") && saved.some((tab) => tab.id === "legacy-B");
    }));
    const tabA = "legacy-A";
    const tabB = "legacy-B";
    await waitForWebviewUrl(page, tabA, homeA);
    await page.evaluate((id) => activateTab(id), tabB);
    await waitForWebviewUrl(page, tabB, homeB);

    const initialStates = await Promise.all([tabA, tabB].map((id) => webviewEvaluate(page, id, readLegacySessionScript())));
    record("legacy A and B receive cookie, localStorage, and IndexedDB data", initialStates.every((state) =>
      state.cookie.includes("sid=legacy-shared") && state.storage === "legacy-shared" && state.indexed === "legacy-shared"), JSON.stringify(initialStates));
    const sessionInfo = await Promise.all([tabA, tabB].map((id) => page.evaluate((tabId) => window.workbench.getTabSessionInfo(tabId), id)));
    record("migrated tabs use distinct tab-scoped partitions", sessionInfo[0]?.partition?.startsWith("persist:personal-workbench-tab-")
      && sessionInfo[1]?.partition?.startsWith("persist:personal-workbench-tab-")
      && sessionInfo[0].partition !== sessionInfo[1].partition);

    await webviewEvaluate(page, tabA, writeLegacySessionScript("migrated-A"));
    const bAfterA = await webviewEvaluate(page, tabB, readLegacySessionScript());
    record("changing A does not change B before restart", bAfterA.cookie.includes("sid=legacy-shared")
      && bAfterA.storage === "legacy-shared" && bAfterA.indexed === "legacy-shared", JSON.stringify(bAfterA));

    const tabC = await createTab(page, "Legacy C", homeC);
    const cInitial = await webviewEvaluate(page, tabC, readLegacySessionScript());
    record("new C starts with an empty session", !cInitial.cookie.includes("sid=")
      && cInitial.storage === null && cInitial.indexed === null);

    await page.evaluate((id) => activateTab(id), tabA);
    await webviewEvaluate(page, tabA, `location.href = ${JSON.stringify(deepA)}; true`);
    await waitForWebviewUrl(page, tabA, deepA);
    await page.waitForTimeout(600);
    const manifestPath = path.join(userDataDir, "tab-session-migration", "migration.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    record("migration manifest records A and B as copied", manifest.state === "complete"
      && manifest.copiedTabIds.includes(tabA) && manifest.copiedTabIds.includes(tabB));

    await app.close().catch(() => {});
    app = null;
    await new Promise((resolve) => setTimeout(resolve, 500));
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page2 = await app.firstWindow({ timeout: 30000 });
    page2.setDefaultTimeout(10000);
    await page2.waitForTimeout(900);
    for (const [id, url] of [[tabA, homeA], [tabB, homeB], [tabC, homeC]]) {
      await page2.evaluate((tabId) => activateTab(tabId), id);
      await waitForWebviewUrl(page2, id, url);
    }
    const afterRestart = await Promise.all([tabA, tabB, tabC].map((id) => webviewEvaluate(page2, id, readLegacySessionScript())));
    record("restart starts every tab at its configured URL", await webviewUrl(page2, tabA) === homeA
      && await webviewUrl(page2, tabB) === homeB && await webviewUrl(page2, tabC) === homeC);
    record("restart keeps A's changed account and B's legacy account", afterRestart[0].cookie.includes("sid=migrated-A")
      && afterRestart[0].storage === "migrated-A" && afterRestart[0].indexed === "migrated-A"
      && afterRestart[1].cookie.includes("sid=legacy-shared")
      && afterRestart[1].storage === "legacy-shared" && afterRestart[1].indexed === "legacy-shared", JSON.stringify(afterRestart));
    record("restart keeps new C empty", !afterRestart[2].cookie.includes("sid=")
      && afterRestart[2].storage === null && afterRestart[2].indexed === null);
  } catch (error) {
    record("tab session migration E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (seedApp) await seedApp.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    if (seedPath) {
      try { fs.rmSync(seedPath, { force: true }); } catch {}
    }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Tab session migration E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
