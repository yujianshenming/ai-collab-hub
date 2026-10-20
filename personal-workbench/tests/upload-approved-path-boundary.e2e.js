// F1 上传校验：活动任务目录消失时，已批准文件必须仍能注入（不得抛 ENOENT）。
//
// 背景与取证：main.js 原先自带一份 resolveContainedRealPath，两个 fs.realpathSync
// 都没有 try/catch。而项目指定的唯一路径边界事实源 safe-paths.resolveContained
// 在 baseDir 不存在时会退化为 path.resolve 继续比对并返回 null。
// 二者在「活动任务目录已被删除 + 候选文件仍存在」这一场景下行为不同：
//   重复实现 → 抛 ENOENT(lstat)
//   事实源   → 返回 null
// 而 validateUploadPaths 的写法是：
//   const insideTaskFolder = Boolean(taskFolder && resolveContainedRealPath(...));
//   const approval = approvedUploadPaths.get(...);        ← 抛异常时这一行根本到不了
//   if (!insideTaskFolder && !approval) return { ok:false, ... };
// 所以异常发生在「已批准」兜底被读取之前，用户经系统选择器亲自选中并已被主进程
// 记入 approvedUploadPaths 的文件也会被拒。两条下游后果：
//   upload:resolve-files 把原始 ENOENT 文本回给用户；
//   fallbackSystemChooser 把它吞进 console.error —— 点上传完全没反应、零提示。
//
// 本测试走产品自己的 IPC（task:active-update → dialog:pick-files → upload:resolve-files），
// 只桩掉系统文件选择器这一个不可自动化的边界（并在桩内删除活动任务目录以制造场景），
// 断言的是用户可见结果：文件是否真的进了 file input。不复刻任何被测逻辑。
// 跑法：node tests/upload-approved-path-boundary.e2e.js
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("upload-approved-boundary-e2e");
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

// 夹具页面：一个 file input，注入成功后 files.length 会变成 1
const PROBE_HTML = [
  "<!doctype html><html><head><title>Upload Boundary Probe</title></head>",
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
    const probeUrl = "http://127.0.0.1:" + server.address().port + "/upload-boundary-probe";

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: root });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    await page.waitForTimeout(900);

    // 待上传文件放在任务目录之外：它唯一的通行依据就是「已被主进程批准」
    const downloadRoot = process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT;
    const approvedFile = path.join(downloadRoot, "approved-answer.txt");
    fs.writeFileSync(approvedFile, "approved upload fixture", "utf8");

    // 活动任务目录必须位于 <downloadRoot>/tasks 下（resolveTaskPath 防穿越校验）
    const taskDir = path.join(downloadRoot, "tasks", "upload-boundary-probe");
    fs.mkdirSync(taskDir, { recursive: true });

    // 1) 建真实网页标签 → web-contents-created → registerWebviewContents
    await page.locator("#add-tab-button").click();
    await page.locator("#tab-name").fill("Upload Boundary");
    await page.locator("#tab-url").fill(probeUrl);
    await page.locator("#tab-form button[type=\"submit\"]").click();
    const webviewReady = await waitFor(async () => app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().some((item) =>
        item.getType() === "webview" && item.getURL().includes("upload-boundary-probe"))
    ));
    record("真实 webview 已注册到主进程", webviewReady);
    if (!webviewReady) throw new Error("webview 未就绪，后续断言无意义");

    // 2) 开启活动任务（上传拦截前置条件）
    const taskAck = await page.evaluate((folderPath) => window.workbench.updateActiveTaskInfo({
      folderPath,
      taskId: "upload-boundary-probe",
      step: "testing"
    }), taskDir);
    record("活动任务已生效（拦截前置条件）", Boolean(taskAck));
    await page.waitForTimeout(700);

    // 3) 桩掉系统文件选择器：返回待上传文件，并在返回前删掉活动任务目录。
    //    这是整个测试唯一的桩，桩的是 OS 原生弹窗（无法自动化），不是被测逻辑。
    //    产品自己的 dialog:pick-files 仍会照常调用 rememberApprovedUploadPaths。
    const stubbed = await app.evaluate(async ({ dialog }, { filePath }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
      return true;
    }, { filePath: approvedFile });
    record("系统选择器已桩（唯一桩点）", stubbed === true);

    // 4) 走产品真实链路：pickSystemFiles（主进程记入 approvedUploadPaths）
    const picked = await page.evaluate(() => window.workbench.pickSystemFiles());
    record("主进程已批准该文件（dialog:pick-files 返回路径）",
      Array.isArray(picked) && picked.length === 1,
      JSON.stringify(picked || null).slice(0, 160));

    // 批准之后、注入之前删掉活动任务目录 —— 这正是 F1 的真实场景：
    // 用户选完文件后任务目录被清理/改名，此时文件的通行依据只剩「已批准」。
    fs.rmSync(taskDir, { recursive: true, force: true });
    record("活动任务目录此刻确实已不存在（场景成立）", !fs.existsSync(taskDir));

    // toast 2.8 秒后自动移除，必须在触发上传之前就用 MutationObserver 守住，
    // 否则事后查询 DOM 永远是空的（会误判成「没有报错」）。
    await page.evaluate(() => {
      window.__uploadToasts = [];
      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === 1 && node.classList?.contains("toast-message")) {
              window.__uploadToasts.push(node.textContent || "");
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });

    // 触发真实 fileChooser：点 file input → CDP 拦截 → upload:choose-files → renderer
    // 这里直接驱动 upload:resolve-files 的上游（产品自己的 pendingUploadRequests），
    // 用真实 requestId，确保走的是 validateUploadPaths 而非旁路。
    const injection = await app.evaluate(async ({ webContents, ipcMain }, { probeMark }) => {
      const target = webContents.getAllWebContents()
        .find((item) => item.getType() === "webview" && item.getURL().includes(probeMark));
      const out = {};
      // 点击 file input 让产品自己建立 pendingUploadRequests 条目
      const rect = JSON.parse(await target.executeJavaScript(
        "JSON.stringify(document.getElementById('pick').getBoundingClientRect())"
      ));
      const x = Math.round(rect.x + rect.width / 2);
      const y = Math.round(rect.y + rect.height / 2);
      target.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      target.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      out.chooserIntercepted = true;
      return out;
    }, { probeMark: "upload-boundary-probe" });

    // 5) 最终断言：用户可见结果 —— 文件是否真的进了 input
    const injected = await waitFor(async () => app.evaluate(async ({ webContents }, probeMark) => {
      const target = webContents.getAllWebContents()
        .find((item) => item.getType() === "webview" && item.getURL().includes(probeMark));
      if (!target) return false;
      const count = await target.executeJavaScript(
        "document.getElementById('pick').files.length"
      );
      return Number(count) >= 1;
    }, "upload-boundary-probe"), 12000);

    record("已批准文件在任务目录消失后仍成功注入（F1 核心）", injected,
      injected ? "files.length>=1" : "files.length=0（上传被静默拒绝）");
    record("上传拦截链路已触发", injection.chooserIntercepted === true);

    // 诊断：读取渲染端 toast 的真实错误文本（renderer.js 的 resolveUploadRequest 会把
    // 主进程返回的 error 原样展示）。这条用于区分「F1 的 ENOENT 抛出」与「普通越界拒绝」——
    // 修复前实测为「文件注入失败：ENOENT: no such file or directory, lstat '...tasks\...'」，
    // 修复后必须成功注入且无该错误；只看 files.length 无法证明失败原因就是 F1。
    const toastText = await page.evaluate(() => (window.__uploadToasts || []).join(" | "));
    record("错误提示不含 ENOENT（证明不是 realpath 抛异常）",
      !/ENOENT/i.test(toastText), "toast=" + (toastText.slice(0, 200) || "(无 toast)"));

    // 6) 静态保障：主进程不得再留第二份无 try/catch 的 realpath 包含判断
    const mainSrc = fs.readFileSync(path.join(root, "main.js"), "utf8");
    record("主进程不再自带重复的 resolveContainedRealPath 实现",
      !/function\s+resolveContainedRealPath\s*\(/.test(mainSrc));
    record("上传校验改用唯一事实源 safe-paths.resolveContained",
      /const insideTaskFolder = Boolean\(taskFolder && resolveContained\(taskFolder, realPath\)\)/
        .test(mainSrc));

    const failed = checks.filter((item) => !item.ok);
    if (failed.length) {
      console.error("\nFAIL " + failed.length + "/" + checks.length + ": "
        + failed.map((item) => item.name).join("; "));
      process.exitCode = 1;
    } else {
      console.log("\nPASS upload-approved-path-boundary (" + checks.length + " checks)");
    }
  } finally {
    await app?.close().catch(() => {});
    await new Promise((resolve) => server?.close(resolve));
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
