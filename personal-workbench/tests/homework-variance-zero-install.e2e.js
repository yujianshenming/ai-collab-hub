// 零安装链路回归（迁移 Step 2）：从 PATH 中剔除 Python 目录并清空运行时覆写后，
// 批阅服务仍必须由工作台内置的可移植 Python 运行时启动。真实启动工作台，userData 隔离。
// 前置：先执行 npm run runtime:build 生成 runtime/python。
// 跑法：node tests/homework-variance-zero-install.e2e.js（必须串行，勿与 npm test 并发）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("homework-variance-zero-install");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
const runtimePython = path.join(ROOT, "runtime", "python", "python.exe");

if (!fs.existsSync(runtimePython)) {
  console.error(`缺少内置 Python 运行时：${runtimePython}\n请先执行 npm run runtime:build 再跑本测试。`);
  process.exit(1);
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

function strippedEnv(port) {
  const env = { ...process.env };
  const systemRoot = String(env.SystemRoot || "C:\\Windows").replace(/[\\/]+$/, "").toLowerCase();
  env.PATH = String(env.PATH || "")
    .split(path.delimiter)
    .filter((entry) => entry && entry.toLowerCase().startsWith(systemRoot))
    .join(path.delimiter);
  env.PERSONAL_WORKBENCH_LOCAL_SERVER_PORT = String(port);
  delete env.PERSONAL_WORKBENCH_NODE;
  delete env.PERSONAL_WORKBENCH_PYTHON;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return env;
}

function probeHealth(port) {
  return new Promise((resolve) => {
    const request = http.get({ hostname: "127.0.0.1", port, path: "/health", timeout: 2000 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on("error", () => resolve(false));
    request.on("timeout", () => { request.destroy(); resolve(false); });
  });
}

(async () => {
  let app;
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: strippedEnv(await freePort()) });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    const waitFor = async (predicate, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(predicate).catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待超时：${label}`);
    };
    await waitFor(() => typeof window.workbench?.startHomeworkVariance === "function", 15000, "preload API 就绪");
    const result = await page.evaluate(() => window.workbench.startHomeworkVariance());
    assert.equal(result?.success, true, `剥离 PATH 后批阅服务未能启动：${JSON.stringify(result).slice(0, 600)}`);
    const port = Number(new URL(result.url).port);
    assert.ok(Number.isInteger(port) && port > 0, `服务 URL 必须带有效端口：${result.url}`);
    assert.equal(await probeHealth(port), true, "批阅服务 /health 未返回 200");
    await page.evaluate(() => window.workbench.stopHomeworkVariance());
    console.log("零安装回归通过：PATH 无 Python 时批阅服务由内置运行时启动，/health 200。");
  } catch (error) {
    console.error("零安装回归失败：", error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})();
