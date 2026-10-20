// 零安装链路回归（Step 3 版）：剥离 PATH 中 Node/Python 后，原生注入视图仍可初始化并完成
// 不含平台的真实操作（状态、模型列表、密钥设置状态），证明引擎已完全进程内运行、无系统依赖。
// 跑法：node tests/homework-injector-zero-install.e2e.js（串行）
const assert = require("node:assert/strict");
const net = require("node:net");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
const llmSettings = require(path.join(ROOT, "integrations", "homework-injector", "lib", "llmSettings.js"));
isolateWeeklyTasks("homework-injector-zero-install");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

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

(async () => {
  let app;
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: strippedEnv(await freePort()) });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    // 工作台 CSP script-src 'self' 无 unsafe-eval：禁用 page.waitForFunction/waitForSelector（注入式轮询会 EvalError），
    // 统一用 Node 侧 page.evaluate 轮询（CDP 编译路径不受 CSP 影响）。
    const waitFor = async (predicate, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(predicate).catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待超时：${label}`);
    };
    await waitFor(() => typeof window.workbench?.getHomeworkInjectorStatus === "function", 15000, "preload API 就绪");
    const status = await page.evaluate(() => window.workbench.getHomeworkInjectorStatus());
    assert.equal(status?.available, true, `集成目录不可用：${JSON.stringify(status)}`);
    const models = await page.evaluate(() => window.workbench.getHomeworkInjectorModels());
    assert.equal(models?.success, true, `模型列表加载失败：${JSON.stringify(models)}`);
    assert.equal(models.defaultModel, "gpt-5.6-luna");
    assert.ok(Array.isArray(models.models) && models.models.length > 0);
    const settings = await page.evaluate(() => window.workbench.getHomeworkInjectorLlmSettings());
    assert.equal(settings?.success, true);
    assert.equal(settings.endpoint, llmSettings.DEFAULT_ENDPOINT);
    // 原生视图真实渲染
    await page.evaluate(() => document.querySelector("#nav-homework-injector")?.click());
    await waitFor(() => !!document.querySelector("#homework-injector-view .hi-workspace"), 15000, "原生工作区渲染");
    const workspaceVisible = await page.evaluate(() => {
      const node = document.querySelector("#homework-injector-view .hi-workspace");
      return Boolean(node && node.offsetParent !== null);
    });
    assert.equal(workspaceVisible, true, "原生工作区应可见");
    const runStatus = await page.locator("#runStatus").innerText();
    assert.match(runStatus, /等待开始/);
    console.log("零安装回归通过：PATH 无 Node/Python 时，原生注入视图与服务层（模型/密钥状态）均正常。");
  } catch (error) {
    console.error("零安装回归失败：", error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})();
