// 上传拦截 debugger 外部 detach 自愈（回归清单原第 8 项的真实缺陷）。
//
// 背景与取证：清单原描述为「detach 后重开拦截会重复注册 message，浮层弹两次」。
// 真机探针证明该描述不成立——detach 不会移除 message listener（detach 后
// listenerCount 仍为 1），重新 attach 时既有的 WeakMap 守卫正好复用它，不会重复注册。
// 真实缺陷是另一个：外部 detach 后没有任何恢复时机。refreshUploadInterception 只在
// 启用态发生变化时才遍历下发命令（enabled === uploadInterceptionEnabled 时直接 return），
// 所以同一个活动任务期间 debugger 一旦被 devtools 抢占，上传拦截就永久失效，
// 用户点上传不再弹工作台浮层，且没有任何提示。
//
// 本测试驱动的是产品自己的 setWebviewFileChooserInterception：
// 通过真实 webview（web-contents-created → registerWebviewContents）与真实
// task:active-update 开启拦截，再从外部 detach，断言产品代码自行恢复。
// 不复刻任何被测逻辑，所以移除修复后必然转红。
// 跑法：node tests/upload-interception-detach.e2e.js
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("upload-detach-e2e");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log("  [" + (ok ? "PASS" : "FAIL") + "] " + name + (detail ? " - " + detail : ""));
}

async function waitFor(condition, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return false;
}

// 夹具页面：一个 file input，点它会触发 fileChooser（上传拦截的触发面）
const PROBE_HTML = [
  "<!doctype html><html><head><title>Upload Probe</title></head>",
  "<body style=\"margin:0\">",
  "<input type=\"file\" id=\"pick\" style=\"width:320px;height:70px\">",
  "</body></html>"
].join("");

(async () => {
  let app;
  let server;
  try {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(PROBE_HTML);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const probeUrl = "http://127.0.0.1:" + server.address().port + "/upload-probe";

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);

    // 1) 建一个真实网页标签 → 触发 web-contents-created → registerWebviewContents
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Upload Probe");
    await page.locator("#tab-url").fill(probeUrl);
    await page.locator("#tab-form button[type=\"submit\"]").click();
    const webviewReady = await waitFor(async () => app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().some((item) =>
        item.getType() === "webview" && item.getURL().includes("upload-probe"))
    ));
    record("真实 webview 已注册到主进程", webviewReady);
    if (!webviewReady) throw new Error("webview 未就绪，后续断言无意义");

    // 2) 用真实活动任务目录开启拦截（产品路径：task:active-update → refreshUploadInterception）
    // 活动任务目录必须位于 <downloadRoot>/tasks 下（resolveTaskPath 防穿越校验），
    // 隔离夹具把 downloadRoot 指到了临时目录，所以要用同一个根。
    const taskDir = path.join(process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT, "tasks", "upload-detach-probe");
    fs.mkdirSync(taskDir, { recursive: true });
    const taskAck = await page.evaluate((folderPath) => window.workbench.updateActiveTaskInfo({
      folderPath,
      taskId: "upload-detach-probe",
      step: "testing"
    }), taskDir);
    record("活动任务已生效（拦截前置条件）", Boolean(taskAck),
      JSON.stringify(taskAck || null).slice(0, 120));
    await page.waitForTimeout(700);

    // 3) 在产品已开启拦截的 webview 上验证行为
    const result = await app.evaluate(async ({ webContents }) => {
      const out = {};
      const target = webContents.getAllWebContents()
        .find((item) => item.getType() === "webview" && item.getURL().includes("upload-probe"));
      if (!target) return { error: "webview not found" };

      out.attachedByProduct = target.debugger.isAttached();
      out.messageListenersInitial = target.debugger.listenerCount("message");
      // 关键观测点：产品是否为该 webContents 注册了 detach 监听
      out.detachListenersInitial = target.debugger.listenerCount("detach");

      // 外部 detach —— devtools 抢占的等价物
      target.debugger.detach();
      await new Promise((resolve) => setTimeout(resolve, 1300)); // 等产品自愈（重接间隔 250ms）
      out.reattachedAfterDetach = target.debugger.isAttached();
      out.messageListenersAfterHeal = target.debugger.listenerCount("message");

      // 自愈后拦截必须真的可用：点 file input 应被 CDP 捕获
      let chooserHits = 0;
      const spy = (_event, method) => {
        if (method === "Page.fileChooserOpened") chooserHits += 1;
      };
      target.debugger.on("message", spy);
      const rect = JSON.parse(await target.executeJavaScript(
        "JSON.stringify(document.getElementById('pick').getBoundingClientRect())"
      ));
      const x = Math.round(rect.x + rect.width / 2);
      const y = Math.round(rect.y + rect.height / 2);
      target.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      target.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 1300));
      target.debugger.removeListener("message", spy);
      out.chooserHitsAfterHeal = chooserHits;

      // 第二次 detach：自愈必须可重复，且 listener 不累积
      target.debugger.detach();
      await new Promise((resolve) => setTimeout(resolve, 1300));
      out.reattachedSecond = target.debugger.isAttached();
      out.messageListenersFinal = target.debugger.listenerCount("message");
      out.detachListenersFinal = target.debugger.listenerCount("detach");
      return out;
    });

    if (result.error) throw new Error(result.error);

    record("产品已对 webview attach debugger 并开启拦截",
      result.attachedByProduct === true, "isAttached=" + result.attachedByProduct);
    record("产品为 webview 注册了 debugger detach 监听（修复核心）",
      result.detachListenersInitial >= 1, "detach listener=" + result.detachListenersInitial);
    record("外部 detach 后产品自行重新 attach（原缺陷：永久失效）",
      result.reattachedAfterDetach === true, "isAttached=" + result.reattachedAfterDetach);
    record("自愈后上传拦截真的可用（点上传被 CDP 捕获）",
      result.chooserHitsAfterHeal >= 1, "fileChooserOpened=" + result.chooserHitsAfterHeal);
    record("第二次 detach 后仍能自愈",
      result.reattachedSecond === true, "isAttached=" + result.reattachedSecond);
    record("message listener 不累积",
      result.messageListenersAfterHeal <= result.messageListenersInitial + 1
        && result.messageListenersFinal <= result.messageListenersInitial + 1,
      "初始=" + result.messageListenersInitial
        + " 自愈后=" + result.messageListenersAfterHeal
        + " 最终=" + result.messageListenersFinal);
    record("detach listener 不累积",
      result.detachListenersFinal === result.detachListenersInitial,
      "初始=" + result.detachListenersInitial + " 最终=" + result.detachListenersFinal);

    // 关闭拦截时必须一并摘除 detach 监听，否则无活动任务后仍会自愈重接
    const mainSrc = fs.readFileSync(path.join(root, "main.js"), "utf8");
    record("关闭拦截时摘除 detach 监听",
      /removeListener\("detach"/.test(mainSrc) && /debuggerDetachHandlers\.delete/.test(mainSrc));

    const failed = checks.filter((item) => !item.ok);
    if (failed.length) {
      console.error("\nFAIL " + failed.length + "/" + checks.length + ": "
        + failed.map((item) => item.name).join("; "));
      process.exitCode = 1;
    } else {
      console.log("\nPASS upload-interception-detach (" + checks.length + " checks)");
    }
  } finally {
    await app?.close().catch(() => {});
    await new Promise((resolve) => server?.close(resolve));
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
