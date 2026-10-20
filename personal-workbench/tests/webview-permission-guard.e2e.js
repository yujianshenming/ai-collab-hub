// 会话权限守卫运行时验证：远程网页（webview + http/https 分区）不能获得摄像头/麦克风、
// 地理位置、通知与剪贴板读取；本机受控来源（宿主 file://、扩展面板 chrome-extension://）
// 保留剪贴板读取。夹具为本地 loopback 合成页面，不触发真实硬件采集。
// 跑法：node tests/webview-permission-guard.e2e.js
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("webview-permission-e2e");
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
      if (await condition()) return true;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw lastError || new Error(`condition timed out after ${timeout}ms`);
}

async function webviewUrl(page, tabId) {
  return page.evaluate((id) => {
    const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
    try { return webview?.getURL?.() || ""; } catch { return ""; }
  }, tabId);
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
  await waitFor(async () => (await webviewUrl(page, id)) === url);
  return id;
}

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><title>Permission Probe</title></head><body><h1>probe</h1></body></html>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const probeUrl = `http://127.0.0.1:${port}/probe`;

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);
    const tabId = await createTab(page, "Permission Probe", probeUrl);

    const guest = await page.evaluate(async ({ id, script }) => {
      const webview = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`);
      if (!webview?.executeJavaScript) throw new Error(`webview ${id} is not ready`);
      return webview.executeJavaScript(script, true);
    }, { id: tabId, script: `(async () => {
      const out = {};
      const toState = async (name) => {
        try { return (await navigator.permissions.query({ name })).state; }
        catch (error) { return "error:" + (error && error.name || "unknown"); }
      };
      out.queryGeolocation = await toState("geolocation");
      out.queryNotifications = await toState("notifications");
      out.queryCamera = await toState("camera");
      out.queryMicrophone = await toState("microphone");
      out.queryClipboardRead = await toState("clipboard-read");
      out.geolocation = await new Promise((resolve) => {
        let settled = false;
        const done = (value) => { if (!settled) { settled = true; resolve(value); } };
        try {
          navigator.geolocation.getCurrentPosition(
            () => done("granted"),
            () => done("denied"),
            { timeout: 3000 }
          );
        } catch (error) { done("error:" + (error && error.name)); }
        setTimeout(() => done("timeout"), 4000);
      });
      out.notifications = await Notification.requestPermission().catch((error) => "error:" + (error && error.name));
      out.clipboardRead = await navigator.clipboard.readText()
        .then((text) => "granted:" + String(text || "").slice(0, 16))
        .catch((error) => "denied:" + (error && error.name));
      return out;
    })()` });

    record("远程网页地理位置权限查询被拒绝", guest.queryGeolocation === "denied", `state=${guest.queryGeolocation}`);
    record("远程网页摄像头权限查询被拒绝", guest.queryCamera === "denied", `state=${guest.queryCamera}`);
    record("远程网页麦克风权限查询被拒绝", guest.queryMicrophone === "denied", `state=${guest.queryMicrophone}`);
    record("远程网页地理位置请求被拒绝", guest.geolocation === "denied", `result=${guest.geolocation}`);
    record("远程网页通知请求被拒绝", guest.notifications === "denied", `result=${guest.notifications}`);
    record("远程网页剪贴板读取被拒绝", String(guest.clipboardRead || "").startsWith("denied:"), `result=${guest.clipboardRead}`);

    const hostClipboard = await page.evaluate(async () => {
      await navigator.clipboard.writeText("__wb_perm_probe__");
      return await navigator.clipboard.readText().catch((error) => "denied:" + (error && error.name));
    });
    record("宿主 file:// 页面仍可读取剪贴板", hostClipboard === "__wb_perm_probe__", `result=${hostClipboard}`);

    let diag = 0;
    await waitFor(async () => {
      diag = await page.evaluate(async () => {
        const result = await window.workbench.diagnosticsQuery({ search: "permission-denied", limit: 20 }).catch(() => null);
        return (result?.events || []).filter((entry) => entry?.name === "permission-denied").length;
      });
      return Number(diag) > 0;
    }, 5000).catch(() => {});
    record("拒绝事件进入诊断日志", Number(diag) > 0, `permission-denied=${diag}`);
  } catch (error) {
    record("会话权限守卫 e2e 执行", false, String((error && error.stack) || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== 会话权限守卫结果 =====");
  console.log(`总计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) {
    for (const item of failed) console.log(`  x ${item.name}${item.detail ? ` - ${item.detail}` : ""}`);
    process.exit(1);
  } else {
    console.log("全部通过。");
    process.exit(0);
  }
})();
