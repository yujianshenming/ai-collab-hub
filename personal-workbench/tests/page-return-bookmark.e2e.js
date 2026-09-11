const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("page-return-bookmark-e2e");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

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

async function openPageTabMenu(rail) {
  const menu = rail.locator(".page-return-menu");
  if (!(await menu.isVisible())) {
    await rail.locator(".page-return-history-toggle").click();
  }
  await menu.waitFor({ state: "visible" });
}

async function createWebTab(page, { name, url, bookmark = false }) {
  await page.locator("#add-tab-button").click();
  await page.locator("#tab-name").fill(name);
  await page.locator("#tab-url").fill(url);
  if (bookmark) await page.locator("#tab-return-bookmark-enabled").check();
  await page.locator('#tab-form button[type="submit"]').click();
  return page.evaluate((targetUrl) => {
    const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
    return saved.filter((tab) => tab.url === targetUrl).slice(-1)[0]?.id || "";
  }, url);
}

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      const title = {
        "/detail": "Detail",
        "/report": "Report",
        "/settings": "Settings"
      }[req.url] || "Home";
      const newPageLink = '<a id="new-page" href="/detail" target="_blank">Open detail</a><a id="open-report" href="/report" target="_blank">Open report</a>';
      const teacherShellLink = req.url === "/home"
        ? '<a id="teacher-shell-route" href="/agent-course-full/deep">Open teacher route</a>'
        : "";
      res.end(`<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${newPageLink}${teacherShellLink}</body></html>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const homeUrl = `http://127.0.0.1:${port}/home`;
    const detailUrl = `http://127.0.0.1:${port}/detail`;
    const teacherShellUrl = `http://127.0.0.1:${port}/tch-hike/agent-course-full/deep`;

    console.log("  [STEP] launch isolated workbench");
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);

    console.log("  [STEP] create bookmark-enabled web tab");
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Return Bookmark Test");
    await page.locator("#tab-url").fill(homeUrl);
    await page.locator("#tab-return-bookmark-enabled").check();
    await page.locator('#tab-form button[type="submit"]').click();

    const tabId = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.name === "Return Bookmark Test")?.id || "";
    });
    record("web tab stores its own bookmark preference", Boolean(tabId));

    console.log("  [STEP] wait for home page");
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: homeUrl }, 15000);

    console.log("  [STEP] refresh the current page without creating return history");
    await page.locator("#reload-button").click();
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: homeUrl });
    const refreshedState = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return { pageTabs: (tab?.pageTabs || []).map((entry) => entry.url), returnUrl: tab?.returnBookmarkUrl || "" };
    }, tabId);
    record(
      "refreshing the current page does not add a page tab",
      refreshedState.pageTabs.length <= 1 && !refreshedState.returnUrl,
      JSON.stringify(refreshedState)
    );

    const initialTabCount = await page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]").length);

    console.log("  [STEP] click a target=_blank link to open the next page");
    await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      return webview?.executeJavaScript("document.querySelector('#new-page')?.click()");
    }, tabId);
    await waitForPageCondition(page, ({ id, expected }) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      const urls = (tab?.pageTabs || []).map((entry) => entry.url);
      return tab?.lastVisitedUrl === expected.current
        && tab?.lastSessionUrl === expected.current
        && urls.includes(expected.previous)
        && urls.includes(expected.current)
        && urls.length === 2;
    }, { id: tabId, expected: { current: detailUrl, previous: homeUrl } });
    const nativeAfterDetail = await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return Boolean(webview?.canGoBack?.());
      } catch {
        return false;
      }
    }, tabId);
    record("a real navigation keeps native browser history", nativeAfterDetail);
    const reusedTabCount = await page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]").length);
    record(
      "target=_blank reuses the current web tab instead of creating a bookmark-like tab",
      reusedTabCount === initialTabCount,
      JSON.stringify({ initialTabCount, reusedTabCount })
    );

    const reportUrl = `http://127.0.0.1:${port}/report`;
    const settingsUrl = `http://127.0.0.1:${port}/settings`;
    const siblingTabId = await createWebTab(page, { name: "课程资源库", url: reportUrl });
    const thirdTabId = await createWebTab(page, { name: "论文/报告", url: settingsUrl });
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: siblingTabId, expected: reportUrl });
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: thirdTabId, expected: settingsUrl });
    const siblingState = await page.evaluate((ids) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return {
        count: ids.filter((id) => saved.some((tab) => tab.id === id)).length,
        names: ids.map((id) => saved.find((tab) => tab.id === id)?.name || "")
      };
    }, [tabId, siblingTabId, thirdTabId]);
    record(
      "three configured web pages remain three switchable tabs",
      siblingState.count === 3 && JSON.stringify(siblingState.names) === JSON.stringify(["Return Bookmark Test", "课程资源库", "论文/报告"]),
      JSON.stringify(siblingState)
    );
    await page.locator(`.tab-item[data-id="${tabId}"] .tab-main`).click();
    await waitForPageCondition(page, (id) => localStorage.getItem("personal_workbench_active") === id, tabId);

    console.log("  [STEP] replace a URL-like label with the loaded page title");
    await page.locator(`.tab-item[data-id="${tabId}"] .tab-menu`).click();
    await page.locator("#tab-name").fill(detailUrl);
    await page.locator('#tab-form button[type="submit"]').click();
    await waitForPageCondition(page, ({ id, expected }) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((tab) => tab.id === id)?.name === expected;
    }, { id: tabId, expected: "Detail" });
    record("URL-like tab labels become readable page titles", true);

    const rail = page.locator(`.tab-viewport[data-id="${tabId}"] .page-return-bookmark`);
    record("navigation reveals the left page tabs", await rail.isVisible());
    const firstPageTitles = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return (tab?.pageTabs || []).map((entry) => entry.title);
    }, tabId);
    record(
      "new pages show titles instead of URLs",
      firstPageTitles.includes("Home") && firstPageTitles.includes("Detail") && firstPageTitles.every((title) => title && !/^https?:/i.test(title)),
      JSON.stringify(firstPageTitles)
    );
    console.log("  [STEP] switch and hide the page tabs");
    await openPageTabMenu(rail);
    await rail.locator('.page-tab-item[data-return-index="0"] .page-tab-open').click();
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: homeUrl });
    const swapped = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return { current: tab?.lastVisitedUrl, tabs: (tab?.pageTabs || []).map((entry) => entry.url) };
    }, tabId);
    record(
      "clicking a side tab keeps both opened pages",
      swapped.current === homeUrl && swapped.tabs.includes(homeUrl) && swapped.tabs.includes(detailUrl) && swapped.tabs.length === 2,
      JSON.stringify(swapped)
    );

    await page.evaluate(({ id, target }) => {
      return document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`).loadURL(target);
    }, { id: tabId, target: settingsUrl });
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: settingsUrl });
    const sameWindowState = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return {
        current: tab?.lastVisitedUrl,
        count: (tab?.pageTabs || []).length
      };
    }, tabId);
    record(
      "same-window navigation does not add extra page tabs",
      sameWindowState.count === 2,
      JSON.stringify(sameWindowState)
    );

    await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      return webview?.executeJavaScript("document.querySelector('#open-report')?.click()");
    }, tabId);
    await waitForPageCondition(page, ({ id, expected }) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return tab?.lastVisitedUrl === expected && (tab?.pageTabs || []).length === 3;
    }, { id: tabId, expected: reportUrl });
    const multiTabs = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return tab?.pageTabs || [];
    }, tabId);
    const multiTitles = multiTabs.map((entry) => entry.title);
    record(
      "window.open adds a third page tab with a readable title",
      multiTabs.length === 3 && multiTitles.includes("Report") && multiTitles.every((title) => title && !/^https?:/i.test(title)),
      JSON.stringify(multiTitles)
    );
    await openPageTabMenu(rail);
    record(
      "side rail lists opened pages",
      await rail.locator(".page-tab-item").count() === 3
    );
    await rail.locator('.page-tab-item[data-return-index="1"] .page-tab-open').click();
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: detailUrl });
    record("side tab can open another opened page", true);

    await openPageTabMenu(rail);
    await rail.locator('.page-tab-item[data-return-index="1"] .page-tab-close').click();
    await waitForPageCondition(page, (id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((candidate) => candidate.id === id)?.pageTabs?.length === 2;
    }, tabId);
    record("side tab can close one page", true);

    await openPageTabMenu(rail);
    await rail.locator('.page-tab-item[data-return-index="1"] .page-tab-close').click();
    await waitForPageCondition(page, (id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      const railNode = document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-bookmark`);
      return tab?.pageTabs?.length === 1 && Boolean(railNode?.hidden);
    }, tabId);
    record("rail hides when only one page remains", true);

    await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      return webview?.executeJavaScript(`(() => {
        const current = location.pathname;
        const selector = current === "/detail" ? "#open-report" : "#new-page";
        document.querySelector(selector)?.click();
      })()`);
    }, tabId);
    await waitForPageCondition(page, (id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      const railNode = document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-bookmark`);
      return (tab?.pageTabs || []).length === 2 && railNode && !railNode.hidden;
    }, tabId);
    record("opening a new page after closing down to one restores the rail", true);

    await rail.locator(".page-return-hide").click();
    const hiddenState = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return saved.find((candidate) => candidate.id === id)?.returnBookmarkHidden;
    }, tabId);
    record("hide control persists only for this tab", hiddenState === true && !(await rail.isVisible()));

    console.log("  [STEP] restore and then disable from tab settings");
    const webviewMarker = await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      const marker = `page-return-webview-${id}`;
      webview?.setAttribute("data-e2e-webview-identity", marker);
      return marker;
    }, tabId);
    await page.locator(`.tab-item[data-id="${tabId}"] .tab-menu`).click();
    await page.locator("#tab-return-bookmark-visible").check();
    await page.locator('#tab-form button[type="submit"]').click();
    const urlBeforeRestore = await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try { return webview?.getURL?.() || ""; } catch { return ""; }
    }, tabId);
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: tabId, expected: urlBeforeRestore });
    const preservedWebviewState = await page.evaluate(({ id, marker }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      return {
        sameWebview: webview?.getAttribute("data-e2e-webview-identity") === marker,
        currentUrl: webview?.getURL?.() || ""
      };
    }, { id: tabId, marker: webviewMarker });
    record(
      "editing bookmark settings preserves the current webview and page",
      preservedWebviewState.sameWebview && preservedWebviewState.currentUrl === urlBeforeRestore,
      JSON.stringify(preservedWebviewState)
    );
    await waitForPageCondition(page, (id) => {
      const railNode = document.querySelector(`.tab-viewport[data-id="${id}"] .page-return-bookmark`);
      return railNode && !railNode.hidden;
    }, tabId);
    record("tab settings can show page tabs hidden inside the page", true);

    const beforeBackUrl = preservedWebviewState.currentUrl;
    const canGoBack = await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try { return Boolean(webview?.canGoBack?.()); } catch { return false; }
    }, tabId);
    if (canGoBack) {
      await page.locator("#back-button").click();
      await waitForPageCondition(page, ({ id, current }) => {
        const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
        try {
          return Boolean(webview?.getURL?.()) && webview.getURL() !== current;
        } catch {
          return false;
        }
      }, { id: tabId, current: beforeBackUrl });
    }
    const nativeBackUrl = await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() || "";
      } catch {
        return "";
      }
    }, tabId);
    record(
      "page tabs do not break browser back",
      !canGoBack || nativeBackUrl !== beforeBackUrl,
      JSON.stringify({ canGoBack, nativeBackUrl })
    );

    await page.locator(`.tab-item[data-id="${tabId}"] .tab-menu`).click();
    await page.locator("#tab-return-bookmark-enabled").uncheck();
    await page.locator('#tab-form button[type="submit"]').click();
    const disabledState = await page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      const tab = saved.find((candidate) => candidate.id === id);
      return {
        enabled: tab?.returnBookmarkEnabled,
        hasCurrent: Object.hasOwn(tab || {}, "lastVisitedUrl"),
        hasPrevious: Object.hasOwn(tab || {}, "returnBookmarkUrl"),
        hasHistory: Object.hasOwn(tab || {}, "returnBookmarkHistory"),
        hasPages: Object.hasOwn(tab || {}, "pageTabs")
      };
    }, tabId);
    record(
      "disabling the feature stops retaining page tabs",
      disabledState.enabled === false
        && !disabledState.hasCurrent
        && !disabledState.hasPrevious
        && !disabledState.hasHistory
        && !disabledState.hasPages,
      JSON.stringify(disabledState)
    );

    console.log("  [STEP] reproduce a teacher-center route normalization during native back");
    await page.evaluate(() => {
      // The real platform uses this exact origin. Remap only the local test
      // origin so the E2E can exercise the same renderer navigation branch.
      window.workbenchNavigation.normalizeTeacherShellEntryUrl = (value) => {
        const raw = String(value || "");
        try {
          const url = new URL(raw);
          if (url.hostname === "127.0.0.1" && url.pathname.startsWith("/agent-course-full/")) {
            url.pathname = `/tch-hike${url.pathname}`;
          }
          return url.toString();
        } catch {
          return raw;
        }
      };
    });
    const teacherTabId = await createWebTab(page, {
      name: "Teacher route back test",
      url: homeUrl,
      bookmark: true
    });
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: teacherTabId, expected: homeUrl });
    await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      return webview?.executeJavaScript("document.querySelector('#teacher-shell-route')?.click()");
    }, teacherTabId);
    await waitForPageCondition(page, ({ id, expected }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return webview?.getURL?.() === expected;
      } catch {
        return false;
      }
    }, { id: teacherTabId, expected: teacherShellUrl });
    let teacherBackReturnedHome = true;
    await page.locator(`.tab-item[data-id="${teacherTabId}"] .tab-main`).click();
    await page.locator("#back-button").click();
    try {
      await waitForPageCondition(page, ({ id, expected }) => {
        const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
        try {
          return webview?.getURL?.() === expected;
        } catch {
          return false;
        }
      }, { id: teacherTabId, expected: homeUrl }, 8000);
    } catch {
      teacherBackReturnedHome = false;
    }
    const teacherBackState = await page.evaluate((id) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      try {
        return {
          url: webview?.getURL?.() || "",
          canGoBack: Boolean(webview?.canGoBack?.())
        };
      } catch {
        return { url: "", canGoBack: false };
      }
    }, teacherTabId);
    record(
      "teacher-center route normalization preserves toolbar back",
      teacherBackReturnedHome && teacherBackState.url === homeUrl,
      JSON.stringify(teacherBackState)
    );

  } catch (error) {
    record("page return bookmark E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Page return bookmark E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
