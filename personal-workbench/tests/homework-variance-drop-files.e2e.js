// 作业批阅拖拽上传回归：拖入真实文件必须进入待批阅列表，与「点击选择」同一条链路。
// 原实现把 drop 降级成一句「请点击拖拽区」提示（renderer.js），而界面文案写的是
// 「拖入文件，或点击选择」，拖拽等于不可用。
//
// 真实拖放用 CDP Input.dispatchDragEvent 投递真实文件路径（Playwright 的
// setInputFiles 走的是 <input type=file>，绕不到 drop 事件，测不到这条链路）。
// 跑法：node tests/homework-variance-drop-files.e2e.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("homework-variance-drop-files");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

let passed = 0;
let failed = 0;
function check(ok, label, detail) {
  if (ok) {
    passed += 1;
    console.log(`  [PASS] ${label}${detail === undefined ? "" : ` - ${JSON.stringify(detail)}`}`);
  } else {
    failed += 1;
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` - ${JSON.stringify(detail)}`}`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// 用 CDP 投递一次完整的拖放序列（dragEnter → dragOver → drop）
async function dispatchDrop(page, targetSelector, filePaths) {
  // CDP 按视口坐标投递，拖拽区在长表单底部，必须先滚进视口，否则坐标落在元素外、drop 不触发
  await page.locator(targetSelector).scrollIntoViewIfNeeded();
  await new Promise((resolve) => setTimeout(resolve, 400));
  const box = await page.locator(targetSelector).boundingBox();
  if (!box) throw new Error(`找不到拖放目标：${targetSelector}`);
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const session = await page.context().newCDPSession(page);
  const data = {
    items: filePaths.map((filePath) => ({ mimeType: "application/octet-stream", data: filePath })),
    files: filePaths,
    dragOperationsMask: 1,
  };
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await session.send("Input.dispatchDragEvent", { type, x, y, data });
  }
  await session.detach().catch(() => {});
}

(async () => {
  const dropDir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-drop-"));
  const docxPath = path.join(dropDir, "答卷甲.docx");
  const pdfPath = path.join(dropDir, "答卷乙.pdf");
  const exePath = path.join(dropDir, "恶意程序.exe");
  fs.writeFileSync(docxPath, "docx content", "utf8");
  fs.writeFileSync(pdfPath, "pdf content", "utf8");
  fs.writeFileSync(exePath, "MZ", "utf8");

  let app;
  try {
    app = await electron.launch({
      executablePath: electronPath,
      args: ["."],
      cwd: ROOT,
      env: {
        ...process.env,
        PERSONAL_WORKBENCH_LOCAL_SERVER_PORT: String(await freePort()),
      },
    });
    const page = await app.firstWindow({ timeout: 30000 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String((error && error.stack) || error)));
    await page.waitForLoadState("domcontentloaded").catch(() => {});

    // 工作台 CSP 无 unsafe-eval，统一 Node 侧轮询
    const waitFor = async (predicate, timeoutMs, label, arg) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(predicate, arg).catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待超时：${label}`);
    };

    await waitFor(
      () => !!document.querySelector("#nav-homework-variance"),
      15000,
      "导航就绪"
    );
    await page.setViewportSize({ width: 1640, height: 900 });
    await page.evaluate(() => document.querySelector("#nav-homework-variance")?.click());
    await waitFor(
      () => {
        const zone = document.querySelector("#homework-variance-view #drop");
        return !!zone && zone.getBoundingClientRect().height > 0;
      },
      15000,
      "拖拽区可见"
    );

    const chipPaths = () => page.evaluate(() =>
      Array.from(document.querySelectorAll("#homework-variance-view #fileList .hv-file-chip"))
        .map((chip) => chip.getAttribute("title")));

    check((await chipPaths()).length === 0, "初始无待批阅文件");

    // 1) 拖入两个合法答卷：必须出现在列表里，且带正确的本地绝对路径
    await dispatchDrop(page, "#homework-variance-view #drop", [docxPath, pdfPath]);
    await waitFor(
      () => document.querySelectorAll("#homework-variance-view #fileList .hv-file-chip").length === 2,
      8000,
      "拖入两个文件后列表应有两项"
    ).catch(() => {});
    const afterDrop = await chipPaths();
    check(afterDrop.length === 2, "拖入两个合法文件后列表有两项", afterDrop);
    check(afterDrop.includes(docxPath), "docx 的本地绝对路径正确进入列表", afterDrop);
    check(afterDrop.includes(pdfPath), "pdf 的本地绝对路径正确进入列表", afterDrop);

    // 2) 拖入不在白名单内的可执行文件：必须被拒绝，不得混进待批阅列表
    await dispatchDrop(page, "#homework-variance-view #drop", [exePath]);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const afterExe = await chipPaths();
    check(!afterExe.includes(exePath), "白名单外的 .exe 不进入列表", afterExe);
    check(afterExe.length === 2, "拒绝非法文件后列表仍只有两项", afterExe);

    // 3) 拖放后不应残留拖拽高亮
    const stillDragging = await page.evaluate(() =>
      document.querySelector("#homework-variance-view #drop")?.classList.contains("hv-drag"));
    check(stillDragging === false, "拖放结束后移除拖拽高亮样式", stillDragging);

    check(pageErrors.length === 0, "无页面错误", pageErrors.slice(0, 3));
  } finally {
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(dropDir, { recursive: true, force: true }); } catch {}
  }

  console.log(`\n===== 作业批阅拖拽上传 E2E =====`);
  console.log(`Total ${passed + failed}, passed ${passed}, failed ${failed}`);
  if (failed) process.exit(1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
