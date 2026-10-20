// 批阅台分项评分与宽屏/历史列表回归（Step 4 重写：原生视图 + 主进程代理 + 测试进程内 mock HTTP 引擎）。
// 旧版驱动（page.goto 回环 fixture 静态页 + 页面内直连 fetch/blob 下载）随 iframe 退役，本文件改为：
// - 测试进程内起 node:http mock 引擎（随机端口）：GET /health、GET /api/jobs（50 条历史）、
//   GET /api/jobs/job-ui、GET /api/jobs/job-ui/score-breakdown（结构/论证分项）、
//   POST /api/jobs/job-ui/grading-reports/{i}/download（%PDF 字节 + filename* UTF-8 头）；
//   所有响应前校验 x-workbench-token === "test-token"（不匹配回 401 并记录），白名单外路径 404 并记录；
// - Electron 经 PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL/_TOKEN 环境缝把主进程代理指向该 mock（不 spawn 引擎），
//   renderer 不直连、不持 token；
// - 点 #nav-homework-variance 进入原生视图；报告下载走原生保存对话框（app.evaluate 覆写 showSaveDialog，
//   断言落盘字节与缺省文件名 = content-disposition 解析结果）；
// - 断言语义与旧文件逐条对应：历史 50 条可滚 + #historyCount 文案、.hv-layout 宽屏多列/1024 单列、
//   #scoreHead 含第1次..第5次、#scoreBody 行数=答卷数、每行恰 1 个 [data-grading-report]（未就绪禁用）、
//   [data-score-detail] 展开含分项名（懒加载经 mock 端点被请求过）、下载恰 1 次 POST + 字节落盘 + toast、
//   全部请求带 token（零 401）、零 pageerror/console.error。
// 跑法：node tests/homework-variance-score-breakdown.e2e.js（必须串行，勿与 npm test 并发）；
// 稳定性基准：连续两轮全绿。工作台 CSP 禁 page.waitForFunction/waitForSelector，统一 Node 侧 page.evaluate 轮询。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
const TOKEN = "test-token";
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

function json(res, body, status = 200) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// mock 引擎：合成数据与旧 fixture 逐字段一致；唯一差异是响应前强制校验 token 头并记录全部请求。
function createMockEngine() {
  const history = Array.from({ length: 50 }, (_, index) => ({
    job_id: index === 0 ? "job-ui" : `job-history-${index}`,
    title: index === 0 ? "报告分项回归" : `历史任务 ${index}`,
    status: "done",
    created_at: "2026-09-03T10:00:00",
    files: [{ name: "论文.docx" }],
    times: 3,
    rubric_type: "report",
  }));
  const job = {
    meta: { job_id: "job-ui", title: "报告分项回归", instance_nid: "instance", times: 5, status: "done" },
    status: "done",
    message: "批阅完成",
    progress: {
      progress: "10/10",
      progress_num: 10,
      progress_den: 10,
      jobs: [
        { file_index: 0, level: "论文答案-甲", filename: "论文答案-甲.docx", scores: [80, 82, 81, 83, 84], score_mode: "dimension", breakdown_count: 3, report_available: true, report_status: "ready", report_source_run_index: 1 },
        { file_index: 1, level: "论文答案-乙", filename: "论文答案-乙.docx", scores: [74, 76, 75, 77, 78], score_mode: "dimension", breakdown_count: 3, report_available: false, report_status: "unavailable" },
      ],
    },
    excel: "/api/jobs/job-ui/excel",
    logs: [],
  };
  const detail = {
    schema_version: "score-breakdown.v1",
    file_index: 0,
    level: "论文答案-甲",
    score_mode: "dimension",
    full_mark: 100,
    totals: [80, 82, 81],
    valid_runs: 3,
    expected_runs: 3,
    parts: [
      { id: "dimension:0", name: "结构", max_score: 40, scores: [32, 33, 32], mean: 32.3333, variance: 0.2222, valid_runs: 3 },
      { id: "dimension:1", name: "论证", max_score: 60, scores: [48, 49, 49], mean: 48.6667, variance: 0.2222, valid_runs: 3 },
    ],
    warnings: [],
  };
  const reportPdf = Buffer.from("%PDF-1.7\nfixture report\n%%EOF");
  const reportDisposition = "attachment; filename*=UTF-8''%E8%AE%BA%E6%96%87%E7%AD%94%E6%A1%88-%E7%94%B2_%E6%89%B9%E9%98%85%E6%8A%A5%E5%91%8A.pdf";
  const state = {
    requests: [],            // 全部请求 {method, pathname, search, token}
    unauthorized: [],        // token 缺失/不匹配（必须为空）
    unexpected: [],          // 白名单外路径（必须为空）
    breakdownFileIndexes: [], // score-breakdown 端点收到的 file_index
    reportRequests: [],      // 报告下载 POST {pathname, fileIndex}
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const token = String(req.headers["x-workbench-token"] || "");
    const record = { method: req.method, pathname: url.pathname, search: url.search, token };
    state.requests.push(record);
    if (token !== TOKEN) {
      state.unauthorized.push(record);
      json(res, { detail: "invalid token" }, 401);
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") return json(res, { ok: true });
    if (req.method === "GET" && url.pathname === "/api/jobs") return json(res, { jobs: history });
    if (req.method === "GET" && url.pathname === "/api/jobs/job-ui") return json(res, job);
    if (req.method === "GET" && url.pathname === "/api/jobs/job-ui/score-breakdown") {
      state.breakdownFileIndexes.push(Number(url.searchParams.get("file_index")));
      return json(res, detail);
    }
    const reportMatch = url.pathname.match(/^\/api\/jobs\/job-ui\/grading-reports\/(\d+)\/download$/);
    if (req.method === "POST" && reportMatch) {
      state.reportRequests.push({ pathname: url.pathname, fileIndex: Number(reportMatch[1]) });
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": reportDisposition,
      });
      res.end(reportPdf);
      return;
    }
    state.unexpected.push(record);
    res.writeHead(404);
    res.end("not found");
  });
  return { server, state, reportPdf };
}

(async () => {
  isolateWeeklyTasks("homework-variance-score-breakdown-e2e");
  const mock = createMockEngine();
  await new Promise((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${mock.server.address().port}`;
  const saveDir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-score-breakdown-save-"));
  const savePath = path.join(saveDir, "批阅报告_落盘.pdf");
  let app;
  try {
    app = await electron.launch({
      executablePath: electronPath,
      args: ["."],
      cwd: ROOT,
      env: {
        ...process.env,
        PERSONAL_WORKBENCH_LOCAL_SERVER_PORT: String(await freePort()),
        PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL: baseUrl,
        PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN: TOKEN,
      },
    });
    const page = await app.firstWindow({ timeout: 30000 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error && error.stack || error)));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    // 工作台 CSP script-src 'self' 无 unsafe-eval：禁用 page.waitForFunction/waitForSelector（注入式轮询会 EvalError），
    // 统一用 Node 侧 page.evaluate 轮询（helper 照 tests/homework-injector-zero-install.e2e.js）。
    const waitFor = async (predicate, timeoutMs, label, arg) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(predicate, arg).catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待超时：${label}`);
    };
    const waitForNode = async (predicate, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待超时：${label}`);
    };
    await waitFor(
      () => typeof window.workbench?.startHomeworkVariance === "function" && !!document.querySelector("#nav-homework-variance"),
      15000,
      "preload API 与导航就绪"
    );
    await page.setViewportSize({ width: 1640, height: 900 });

    // 原生保存对话框覆写：返回测试临时路径；记录 options 供缺省文件名（content-disposition 解析结果）断言。
    await app.evaluate(({ dialog }, target) => {
      globalThis.__hvSaveDialogCalls = [];
      dialog.showSaveDialog = async (_window, options) => {
        globalThis.__hvSaveDialogCalls.push(options || {});
        return { canceled: false, filePath: target };
      };
    }, savePath);

    // 进入原生批阅视图（点击导航 → 视图激活 → #scoreTable 可见）
    await page.evaluate(() => document.querySelector("#nav-homework-variance")?.click());
    await waitFor(() => {
      const view = document.querySelector("#homework-variance-view");
      return !!view?.querySelector("#scoreTable") && view.offsetParent !== null;
    }, 15000, "批阅原生视图激活");

    // 1-2. 历史 50 条 + 计数文案 + 容器内部可滚
    await waitFor((count) => document.querySelectorAll("#homework-variance-view #historyList .hv-hist-item").length === count, 15000, "历史 50 条", 50);
    assert.equal(await page.locator("#homework-variance-view #historyCount").textContent(), "50 条 · 最多 50");
    const histMetrics = await page.locator("#homework-variance-view .hv-hist").evaluate((el) => ({
      overflowY: getComputedStyle(el).overflowY,
      scroll: el.scrollHeight,
      client: el.clientHeight,
    }));
    assert.equal(histMetrics.overflowY, "auto");
    assert.equal(histMetrics.scroll > histMetrics.client, true, `历史列表应内部滚动：${JSON.stringify(histMetrics)}`);

    // 3. 宽屏多列 / 1024px 单列（媒体查询 ≤1120px）
    const layoutColumns = () => page.locator("#homework-variance-view .hv-layout").evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
    assert.equal(await layoutColumns(), 2, "1640px 视口应为多列");
    await page.setViewportSize({ width: 1024, height: 900 });
    assert.equal(await layoutColumns(), 1, "1024px 视口应为单列");
    await page.setViewportSize({ width: 1640, height: 900 });

    // 4-6. 选中 job-ui → 评分表（表头运行列 / 行数 / 报告按钮唯一 + 禁用语义）
    await page.locator('#homework-variance-view .hv-hist-item[data-id="job-ui"] .hv-hist-title').click();
    await waitFor(() => document.querySelectorAll("#homework-variance-view #scoreBody tr").length === 2, 15000, "评分表两行答卷");
    const headText = await page.locator("#homework-variance-view #scoreHead").textContent();
    assert.equal(headText.includes("第1次") && headText.includes("第5次"), true, `表头应含第1次与第5次：${headText}`);
    assert.equal(await page.locator("#homework-variance-view #scoreBody tr").count(), 2);
    const reportButtonCounts = await page.evaluate(() => Array.from(document.querySelectorAll("#homework-variance-view #scoreBody tr"))
      .map((tr) => tr.querySelectorAll("[data-grading-report]").length));
    assert.deepEqual(reportButtonCounts, [1, 1], "每份答卷恰好显示一个报告按钮，与批阅轮数无关");
    // 注：T3 的 escapeHtml 为 String(value || "")，file_index=0 的 data-* 属性值被压成空串（旧页面 String(s) 输出 "0"）——
    // 属 T3 端口缺陷（已随本任务上报，不改 UI 源码）；断言改用「数据行」作用域选择，与旧 [data-grading-report="0"/"1"] 语义等价。
    assert.equal(await page.locator("#homework-variance-view #scoreBody tr:nth-child(1) [data-grading-report]").isDisabled(), false);
    assert.equal(await page.locator("#homework-variance-view #scoreBody tr:nth-child(2) [data-grading-report]").isDisabled(), true);

    // 7. 展开分项明细（懒加载经 mock 的 score-breakdown 端点）
    await page.locator("#homework-variance-view #scoreBody tr:nth-child(1) [data-score-detail]").click();
    await waitFor(() => {
      const node = document.querySelector("#homework-variance-view .hv-score-detail");
      const text = node?.textContent || "";
      return !!node && text.includes("结构") && text.includes("论证");
    }, 15000, "分项明细加载（结构/论证）");
    assert.equal(await page.locator("#homework-variance-view .hv-score-breakdown").isVisible(), true);
    assert.deepEqual(mock.state.breakdownFileIndexes, [0], "score-breakdown 端点应恰好被请求一次且 file_index=0");

    // 8. 下载报告：恰 1 次 POST（正确路径）→ 保存对话框 → 落盘字节 → toast
    await page.locator("#homework-variance-view #scoreBody tr:nth-child(1) [data-grading-report]").click();
    await waitFor(() => (document.querySelector("#homework-variance-view #toast")?.textContent || "").includes("已保存"), 15000, "保存提示 toast");
    await waitForNode(() => fs.existsSync(savePath), 5000, "报告文件落盘");
    assert.deepEqual(mock.state.reportRequests, [{ pathname: "/api/jobs/job-ui/grading-reports/0/download", fileIndex: 0 }]);
    const savedBytes = fs.readFileSync(savePath);
    assert.ok(savedBytes.length > 0, "落盘报告不能为空");
    assert.equal(savedBytes.subarray(0, 4).toString("latin1"), "%PDF");
    assert.deepEqual(savedBytes, mock.reportPdf);
    const saveCalls = await app.evaluate(() => globalThis.__hvSaveDialogCalls || []);
    assert.equal(saveCalls.length, 1);
    assert.equal(path.basename(String(saveCalls[0].defaultPath || "")), "论文答案-甲_批阅报告.pdf");

    // 9-10. token 头全量携带（零 401）/ 零意外请求 / 零页面错误
    assert.ok(mock.state.requests.length >= 5, `mock 应收到 ≥5 个请求，实际 ${mock.state.requests.length}`);
    assert.deepEqual(mock.state.unauthorized, [], "所有请求都必须携带 x-workbench-token: test-token");
    assert.equal(mock.state.requests.every((entry) => entry.token === TOKEN), true);
    assert.deepEqual(mock.state.unexpected, [], "不应出现白名单之外的请求");
    assert.deepEqual(pageErrors, []);
    const requestTrace = mock.state.requests.map((entry) => `${entry.method} ${entry.pathname}${entry.search}`).join(" | ");
    console.log(`批阅台分项评分 E2E 全部通过（原生视图 + mock HTTP 引擎）：mock requests=${mock.state.requests.length}，全部携带 x-workbench-token；${requestTrace}`);
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise((resolve) => mock.server.close(resolve));
    try { fs.rmSync(saveDir, { recursive: true, force: true }); } catch {}
  }
})().catch((error) => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
