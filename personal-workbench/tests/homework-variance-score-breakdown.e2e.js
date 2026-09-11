// 批阅台分项评分与宽屏/历史列表回归。
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
const STATIC = path.join(ROOT, "integrations", "homework-variance", "web", "static", "index.html");
const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

function json(res, body) {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function createFixtureServer() {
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
    meta: { job_id: "job-ui", title: "报告分项回归", instance_nid: "instance", times: 3, status: "done" },
    status: "done",
    message: "批阅完成",
    progress: {
      progress: "6/6",
      progress_num: 6,
      progress_den: 6,
      jobs: [
        { file_index: 0, level: "论文答案-甲", scores: [80, 82, 81], score_mode: "dimension", breakdown_count: 3 },
        { file_index: 1, level: "论文答案-乙", scores: [74, 76, 75], score_mode: "dimension", breakdown_count: 3 },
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
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(STATIC));
      return;
    }
    if (url.pathname === "/api/jobs") return json(res, { jobs: history });
    if (url.pathname === "/api/jobs/job-ui") return json(res, job);
    if (url.pathname === "/api/jobs/job-ui/score-breakdown") return json(res, detail);
    res.writeHead(404);
    res.end("not found");
  });
  return server;
}

(async () => {
  isolateWeeklyTasks("homework-variance-score-breakdown-e2e");
  const server = createFixtureServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  let app;
  try {
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
    const page = await app.firstWindow({ timeout: 30000 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error && error.stack || error)));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    await page.setViewportSize({ width: 1640, height: 900 });
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForLoadState("domcontentloaded");

    await page.waitForFunction(() => document.querySelectorAll(".hist-item").length === 50);
    assert.equal(await page.locator("#historyCount").textContent(), "50 条 · 最多 50");
    assert.equal(await page.locator(".hist").evaluate((el) => getComputedStyle(el).overflowY), "auto");
    assert.equal(await page.locator(".hist").evaluate((el) => el.scrollHeight > el.clientHeight), true);
    assert.notEqual(await page.locator(".layout").evaluate((el) => getComputedStyle(el).gridTemplateColumns), "1fr");
    await page.setViewportSize({ width: 1024, height: 900 });
    assert.equal(await page.locator(".layout").evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length), 1);
    await page.setViewportSize({ width: 1640, height: 900 });

    await page.locator('.hist-item[data-id="job-ui"]').click();
    await page.waitForSelector('[data-score-detail="0"]');
    assert.equal(await page.locator("#scoreHead").textContent().then((text) => text.includes("第1次") && text.includes("第3次")), true);
    assert.equal(await page.locator("#scoreBody tr").count(), 2);

    await page.locator('[data-score-detail="0"]').click();
    await page.waitForSelector(".score-detail");
    await page.waitForFunction(() => {
      const text = document.querySelector(".score-detail")?.textContent || "";
      return text.includes("结构") && text.includes("论证");
    });
    assert.equal(await page.locator(".score-breakdown").isVisible(), true);
    assert.deepEqual(pageErrors, []);
    console.log("批阅台分项评分 E2E 全部通过。");
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
