const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const live = process.env.TOKENBOX_LIVE_PROBE === "1";
const realHome = os.homedir();
const sandbox = path.dirname(isolateWeeklyTasks("tokenbox-native"));
const home = live ? realHome : path.join(sandbox, "home");
const hermesDbFile = path.join(home, "hermes", "state.db");
const day = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const today = new Date();
today.setHours(12, 0, 0, 0);
const old = new Date(today);
old.setDate(old.getDate() - 40);
let passed = 0;
const check = (name) => { passed++; console.log(`[PASS] ${name}`); };

function writeLog(relative, rows) {
  const file = path.join(home, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

// 用量库夹具：只建 sessions / session_model_usage 两张表，字段与 Hermes 只读查询一致。
function writeHermesDb() {
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(path.dirname(hermesDbFile), { recursive: true });
  fs.rmSync(hermesDbFile, { force: true });
  const db = new DatabaseSync(hermesDbFile);
  try {
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL);
      CREATE TABLE session_model_usage (
        session_id TEXT, model TEXT, billing_provider TEXT, billing_base_url TEXT,
        billing_mode TEXT, task TEXT, input_tokens INTEGER, output_tokens INTEGER,
        cache_read_tokens INTEGER, cache_write_tokens INTEGER, api_call_count INTEGER,
        first_seen REAL, last_seen REAL
      );
    `);
    const seen = Math.floor(today.getTime() / 1000) - 600;
    db.prepare("INSERT INTO sessions (id, started_at) VALUES (?, ?)").run("hermes-session", seen);
    db.prepare(`INSERT INTO session_model_usage
      (session_id, model, billing_provider, billing_base_url, billing_mode, task,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, api_call_count, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run("hermes-session", "gpt-5.6-sol", "openai", "https://api.openai.com", "api", "chat", 200, 100, 50, 0, 3, seen, seen + 300);
  } finally {
    db.close();
  }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(page, predicate, label, timeout = 120000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(predicate)) return;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await page.waitForTimeout(200);
  }
}

async function updated(page) {
  await waitFor(page, () => !tokenboxLoading && document.querySelector("#tokenbox-status")?.dataset.state === "success", "token refresh");
}

async function openMaintenance(page) {
  if (await page.evaluate(() => document.querySelector("#tokenbox-maintenance-menu")?.hidden !== false)) {
    await page.locator("#tokenbox-maintenance").click();
  }
  await page.locator("#tokenbox-maintenance-menu").waitFor({ state: "visible" });
}

(async () => {
  let app;
  const errors = [];
  try {
    if (!live) {
      writeLog(".codex/sessions/sample.jsonl", [
        { type: "session_meta", payload: { id: "fixture-codex" } },
        { type: "turn_context", payload: { model: "gpt-5.5", turn_id: "turn-1" } },
        { timestamp: today.toISOString(), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 120, cached_input_tokens: 20, output_tokens: 30 } } } }
      ]);
      writeLog(".claude/projects/sample.jsonl", [
        { timestamp: today.toISOString(), sessionId: "fixture-claude", message: { id: "message-1", model: "claude-sonnet-4-6", content: "PRIVATE_FIXTURE_DO_NOT_EXPORT", usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 60, cache_creation_input_tokens: 30 } } },
        { timestamp: old.toISOString(), sessionId: "fixture-claude", message: { id: "message-old", model: "unpriced-local-test", usage: { input_tokens: 10, output_tokens: 10 } } }
      ]);
      const grokSecond = Math.floor(today.getTime() / 1000);
      writeLog(".grok/sessions/c-fixture/grok-session/updates.jsonl", [
        { timestamp: grokSecond, method: "_x.ai/session/update", params: { update: { sessionUpdate: "turn_completed", usage: { inputTokens: 100, outputTokens: 50, cachedReadTokens: 20, modelCalls: 2, modelUsage: { "grok-4.5": { inputTokens: 100, outputTokens: 50, cachedReadTokens: 20, modelCalls: 2 } } } } } },
        { timestamp: grokSecond, method: "_x.ai/session/update", params: { update: { sessionUpdate: "streaming", usage: { inputTokens: 999, outputTokens: 999 } } } }
      ]);
      writeHermesDb();
    }
    const env = { ...process.env, USERPROFILE: home, HOME: home, PERSONAL_WORKBENCH_LOCAL_SERVER_PORT: String(await freePort()) };
    if (!live) env.PERSONAL_WORKBENCH_HERMES_DB = hermesDbFile;
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ executablePath: path.join(root, "node_modules/electron/dist/electron.exe"), args: ["."], cwd: root, env });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(120000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.locator("#nav-tokenbox").click();
    await updated(page);
    assert.deepEqual(await page.evaluate(() => window.workbench.getTokenboxStatus()), { available: true, mode: "native" });
    check("native status and first refresh without an executable");
    const displayed = () => page.locator("#tokenbox-total-tokens").innerText();
    if (!live) assert.equal(await displayed(), "800");
    else assert.ok(Number((await displayed()).replaceAll(",", "")) > 0);
    check("local logs appear in the Token statistics view");

    await page.locator("#tokenbox-range").selectOption("30");
    await updated(page);
    if (!live) assert.equal(await displayed(), "800");
    await page.locator("#tokenbox-range").selectOption("all");
    await updated(page);
    if (!live) {
      assert.equal(await displayed(), "820");
      assert.match(await page.locator("#tokenbox-warning-list").innerText(), /未定价/);
    }
    check("date range changes and unknown-model warning");
    if (!live) {
      const legend = await page.locator("#tokenbox-donut-legend").innerText();
      assert.match(legend, /gpt-5\.6-sol/);
      assert.match(legend, /grok-4\.5/);
      assert.equal(await page.locator("#tokenbox-donut-total").innerText(), "820");
      assert.equal(await page.evaluate(() => document.querySelectorAll("#tokenbox-donut [data-tokenbox-segment]").length), 5);
      const badges = await page.locator("#tokenbox-models-body .tokenbox-source").evaluateAll((nodes) => nodes.map((node) => node.dataset.provider).sort());
      assert.deepEqual(badges, ["claude_code", "claude_code", "codex", "grok", "hermes"]);
      assert.equal(await page.evaluate(() => document.querySelector("#tokenbox-donut-tip")?.hidden), true);
    }
    check("model share donut and source badges reflect every log family");
    await page.locator("#tokenbox-provider").selectOption("codex");
    await updated(page);
    if (!live) assert.equal(await displayed(), "150");
    await page.locator("#tokenbox-provider").selectOption("claude");
    await updated(page);
    if (!live) assert.equal(await displayed(), "170");
    await page.locator("#tokenbox-provider").selectOption("grok");
    await updated(page);
    if (!live) {
      assert.equal(await displayed(), "150");
      assert.equal(await page.locator("#tokenbox-requests").innerText(), "2");
      assert.equal(await page.locator("#tokenbox-model-count").innerText(), "1");
    }
    await page.locator("#tokenbox-provider").selectOption("hermes");
    await updated(page);
    if (!live) {
      assert.equal(await displayed(), "350");
      assert.equal(await page.locator("#tokenbox-requests").innerText(), "3");
      assert.equal(await page.locator("#tokenbox-donut-total").innerText(), "350");
    }
    check("provider filters cover Codex, Claude Code, Grok and Hermes");
    await page.locator(".tokenbox-model-link").first().click();
    await waitFor(page, () => document.querySelectorAll("#tokenbox-evidence-body tr td").length >= 7, "evidence rows");
    assert.equal(await page.evaluate(() => document.querySelector("#tokenbox-evidence-dialog")?.open), true);
    assert.doesNotMatch(await page.locator("#tokenbox-evidence-body").innerText(), /PRIVATE_FIXTURE_DO_NOT_EXPORT/);
    await page.locator("#tokenbox-evidence-close").click();
    assert.equal(await page.evaluate(() => document.querySelector("#tokenbox-evidence-dialog")?.open), false);
    check("model click opens the evidence dialog and the close button restores the page");

    await page.locator("#tokenbox-provider").selectOption("codex");
    await updated(page);
    await openMaintenance(page);
    await page.locator("#tokenbox-audit").click();
    await waitFor(page, () => /审计结果/.test(document.querySelector("#tokenbox-audit-status")?.textContent || ""), "audit result");
    assert.equal(await page.evaluate(() => document.querySelector("#tokenbox-maintenance-menu")?.hidden), false);
    assert.match(await page.locator("#tokenbox-maintenance-menu").innerText(), /源事件/);
    const audit = await page.evaluate(() => window.workbench.getTokenboxAudit({ provider: "codex" }));
    assert.equal(audit.success, true);
    if (!live) assert.equal(audit.audit.status, "PASS");
    check(`source audit runs from the maintenance menu (${audit.audit.status})`);
    await page.keyboard.press("Escape");
    await waitFor(page, () => document.querySelector("#tokenbox-maintenance-menu")?.hidden === true, "menu close");

    for (const format of ["json", "csv"]) {
      const result = await page.evaluate((format) => window.workbench.exportTokenboxDashboard({ filter: { provider: "codex" }, format }), format);
      assert.equal(result.success, true);
      assert.ok(result.content.length > 10);
      assert.doesNotMatch(result.content, /PRIVATE_FIXTURE_DO_NOT_EXPORT/);
      if (format === "json") assert.ok(JSON.parse(result.content));
    }
    check("dashboard JSON and CSV exports contain normalized data");
    if (!live) {
      const content = `date,provider,model,input_tokens,output_tokens,cache_read_tokens,actual_cost,requests\n${day(today)},codex,gpt-5.5,100,30,20,0.1,1\n`;
      await page.locator("#tokenbox-relay-file").setInputFiles({ name: "sample.csv", mimeType: "text/csv", buffer: Buffer.from(content) });
      await waitFor(page, () => /已导入 1 条记录/.test(document.querySelector("#tokenbox-reconciliation-status")?.textContent || ""), "relay import");
      assert.match(await page.locator("#tokenbox-reconciliation-body").innerText(), /PASS/);
      const reconciliation = await page.evaluate(() => window.workbench.getTokenboxReconciliation({ provider: "codex" }));
      assert.equal(reconciliation.reconciliation.relay_actual_cost, "0.1");
      check("file picker import and per-field reconciliation");
      await page.locator("#tokenbox-relay-file").setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("not-json") });
      await waitFor(page, () => document.querySelector("#tokenbox-reconciliation-status")?.dataset.state === "error", "import error state");
      check("invalid import displays an error without losing the ledger");
      await openMaintenance(page);
      await page.locator("#tokenbox-backup").click();
      await waitFor(page, () => /已创建账本备份/.test(document.querySelector("#tokenbox-audit-status")?.textContent || ""), "ledger backup");
      check("backup button writes an isolated ledger backup");
      page.once("dialog", (dialog) => dialog.accept());
      await page.locator("#tokenbox-rebuild").click();
      await waitFor(page, () => /账本已重建/.test(document.querySelector("#tokenbox-audit-status")?.textContent || ""), "ledger rebuild");
      assert.equal(await displayed(), "150");
      const after = await page.evaluate(() => window.workbench.getTokenboxReconciliation({ provider: "codex" }));
      assert.equal(after.reconciliation.relay_actual_cost, "0.1");
      check("confirmed rebuild preserves imported relay evidence");
    }
    if (process.env.TOKENBOX_E2E_SCREENSHOT) {
      await page.screenshot({ path: process.env.TOKENBOX_E2E_SCREENSHOT, fullPage: true });
    }
    await page.locator("#nav-task-center").click();
    assert.equal(await page.locator("#task-center-view").isVisible(), true);
    assert.deepEqual(errors, []);
    check("task center remains usable and renderer has no uncaught errors");
    console.log(`TokenBox ${live ? "live" : "fixture"} E2E: ${passed} checks passed`);
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})();
