// E2E: a persisted duplicate teacher-center shell route is repaired before
// the webview starts loading the page. This protects real tabs created by a
// relative window.open target such as "tch-hike/agent-course-full/...".
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("webview-route-normalization-e2e");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

(async () => {
  let app;
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.locator("#add-tab-button").waitFor({ state: "visible", timeout: 30000 });

    const duplicateUrl = "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/tch-hike/agent-course-full/4Axeg93P8QsPz8PElaQV/ability-training/create?trainTaskId=task-1";
    const expectedUrl = "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/4Axeg93P8QsPz8PElaQV/ability-training/create?trainTaskId=task-1";
    await page.evaluate(({ duplicateUrl }) => {
      const tab = {
        id: "company-route-normalization",
        name: "公司主页",
        type: "web",
        url: duplicateUrl,
        nameSource: "custom",
        returnBookmarkEnabled: false,
      };
      localStorage.setItem("personal_workbench_tabs", JSON.stringify([tab]));
      localStorage.setItem("personal_workbench_active", tab.id);
    }, { duplicateUrl });

    await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await page.locator("#add-tab-button").waitFor({ state: "visible", timeout: 30000 });
    const normalized = await page.evaluate(() => {
      const tabs = JSON.parse(localStorage.getItem("personal_workbench_tabs") || "[]");
      return tabs.find((tab) => tab.id === "company-route-normalization")?.url || "";
    });
    record(
      "persisted duplicate teacher-center route is normalized before webview load",
      normalized === expectedUrl,
      normalized
    );
  } catch (error) {
    record("webview route normalization E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Webview route normalization E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
