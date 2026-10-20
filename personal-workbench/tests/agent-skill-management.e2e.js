// M1-F5 e2e：Skill 导入入口（目录/ZIP）、会话启用、取消、删除与重启持久化。
// 跑法：node tests/agent-skill-management.e2e.js（必须串行单独跑，不要与其他 Electron e2e 并发）
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const JSZip = require("jszip");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("agent-skill-management-e2e");
delete process.env.PERSONAL_WORKBENCH_LLM_BASE_URL;
process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "e2e-fake-key-not-real";

const FAKE_KEY = "e2e-fake-key-not-real";
const USER_DATA = path.resolve(process.env.PERSONAL_WORKBENCH_USER_DATA);
const DIR_SKILL = "managed-dir-skill";
const ZIP_SKILL = "managed-zip-skill";
const DIR_MARKER = "MANAGED-DIR-SKILL-MARKER-1201";
const ZIP_MARKER = "MANAGED-ZIP-SKILL-MARKER-1202";

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function waitFor(fn, timeoutMs, label, intervalMs = 100) {
  const started = Date.now();
  for (;;) {
    let ok = false;
    try { ok = Boolean(await fn()); } catch {}
    if (ok) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

function sse(res, payload) {
  res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

function systemOf(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const system = messages.find((message) => message && message.role === "system");
  return typeof system?.content === "string" ? system.content : "";
}

async function setPickedPath(app, pickedPath) {
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, pickedPath);
}

(async () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "skill-management-fixture-"));
  const dirSource = path.join(fixtureRoot, "directory-source");
  fs.mkdirSync(path.join(dirSource, "data"), { recursive: true });
  fs.writeFileSync(
    path.join(dirSource, "SKILL.md"),
    `---\nname: ${DIR_SKILL}\ndescription: 目录导入技能\nversion: 1.0.0\ntags: [e2e]\n---\n\n${DIR_MARKER}\n`,
    "utf8"
  );
  fs.writeFileSync(path.join(dirSource, "data", "guide.txt"), "directory-data", "utf8");

  const zipSource = path.join(fixtureRoot, "managed.zip");
  const zip = new JSZip();
  zip.file(`${ZIP_SKILL}/SKILL.md`, `---\nname: ${ZIP_SKILL}\ndescription: ZIP 导入技能\nversion: 1.0.0\ntags: [e2e]\n---\n\n${ZIP_MARKER}\n`);
  zip.file(`${ZIP_SKILL}/data/guide.txt`, "zip-data");
  fs.writeFileSync(zipSource, await zip.generateAsync({ type: "nodebuffer" }));

  const gatewayState = { bodies: [], authHeaders: [] };
  const gateway = http.createServer((req, res) => {
    gatewayState.authHeaders.push(String(req.headers.authorization || ""));
    if (req.method === "GET" && req.url.startsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(["claude-sonnet-4-6"]));
      return;
    }
    if (req.method === "POST" && req.url.startsWith("/chat/completions")) {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw); } catch {}
        gatewayState.bodies.push(body);
        res.writeHead(200, { "Content-Type": "text/event-stream;charset=UTF-8" });
        sse(res, { choices: [{ index: 0, message: { role: "assistant", content: "" } }] });
        sse(res, { choices: [{ index: 0, message: { content: "已收到。" } }] });
        sse(res, { choices: [{ index: 0, message: { content: null }, finish_reason: "stop" }] });
        sse(res, { usage: { prompt_tokens: "10", completion_tokens: "8", total_tokens: "18" }, choices: [] });
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

  let app;
  try {
    await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.address().port}`;
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
    fs.writeFileSync(
      path.join(USER_DATA, "workbench-prefs.json"),
      JSON.stringify({ llmBaseUrl: baseUrl, llmDefaultModel: "claude-sonnet-4-6" }, null, 2),
      "utf8"
    );

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    let page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    await page.locator("#nav-agent-chat").click();
    await page.locator("#agent-chat-view").waitFor({ state: "visible" });
    await page.locator("#agent-skills-button").click();

    await setPickedPath(app, dirSource);
    await page.locator(".agent-skill-import").click();
    await waitFor(() => page.evaluate(() => document.querySelector('.agent-skills-check[data-skill-name="managed-dir-skill"]')?.closest("label")?.textContent.includes("已导入")), 15000, "directory skill imported and listed");
    record("directory import appears as imported", true);

    await setPickedPath(app, zipSource);
    await page.locator(".agent-skill-import").click();
    await waitFor(() => page.evaluate(() => document.querySelector('.agent-skills-check[data-skill-name="managed-zip-skill"]')?.closest("label")?.textContent.includes("已导入")), 15000, "ZIP skill imported and listed");
    record("ZIP import appears as imported", true);

    await page.locator("#agent-skills-button").click();
    await page.locator("#agent-input").fill("创建会话");
    await page.locator("#agent-send").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-messages")?.textContent.includes("已收到")), 20000, "first reply creates session");
    record("import flow creates a session", true);

    await page.locator("#agent-skills-button").click();
    await page.locator('.agent-skills-check[data-skill-name="managed-dir-skill"]').check();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-skills-button")?.textContent.includes("技能 · 1")), 10000, "directory skill enabled");
    record("imported skill must be explicitly enabled", true);
    await page.locator("#agent-skills-button").click();
    await page.locator("#agent-input").fill("启用目录技能后发送");
    await page.locator("#agent-send").click();
    await waitFor(() => gatewayState.bodies.length >= 2 && systemOf(gatewayState.bodies.at(-1)).includes(DIR_MARKER), 20000, "directory skill marker injected", 150);
    record("enabled directory skill is injected into the next run", true);

    await page.locator("#agent-skills-button").click();
    await page.locator('.agent-skills-check[data-skill-name="managed-dir-skill"]').uncheck();
    await waitFor(() => page.evaluate(() => !document.querySelector("#agent-skills-button")?.textContent.includes("技能 · 1")), 10000, "directory skill disabled");
    await page.locator("#agent-skills-button").click();
    await page.locator("#agent-input").fill("取消目录技能后发送");
    await page.locator("#agent-send").click();
    await waitFor(() => gatewayState.bodies.length >= 3 && !systemOf(gatewayState.bodies.at(-1)).includes(DIR_MARKER), 20000, "disabled skill marker absent", 150);
    record("取消勾选后后续 run 不再注入 Skill", true);

    await page.waitForTimeout(500);
    await app.close();
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    await page.locator("#nav-agent-chat").click();
    await waitFor(() => page.locator(".agent-session-open").count().then((count) => count > 0), 10000, "session restored after restart");
    await page.locator(".agent-session-open").first().click();
    await page.locator("#agent-skills-button").click();
    await waitFor(() => page.evaluate(() => {
      const dir = document.querySelector('.agent-skills-check[data-skill-name="managed-dir-skill"]')?.closest("label");
      const zipRow = document.querySelector('.agent-skills-check[data-skill-name="managed-zip-skill"]')?.closest("label");
      return Boolean(dir?.textContent.includes("已导入") && zipRow?.textContent.includes("已导入"));
    }), 15000, "imported skills persist after restart");
    record("imported skills persist after restart", true);

    const confirmMessages = [];
    page.once("dialog", async (dialog) => {
      confirmMessages.push(dialog.message());
      await dialog.accept();
    });
    await page.locator('.agent-skill-remove[data-skill-name="managed-dir-skill"]').click();
    await waitFor(() => page.evaluate(() => !document.querySelector('.agent-skills-check[data-skill-name="managed-dir-skill"]')), 15000, "directory skill removed");
    record("delete requires confirmation and removes imported skill", confirmMessages.length === 1 && /managed-dir-skill/.test(confirmMessages[0]));
    record("remaining imported ZIP skill stays selectable", await page.locator('.agent-skills-check[data-skill-name="managed-zip-skill"]').count() === 1);

    const badAuth = gatewayState.authHeaders.filter((value) => value !== `Bearer ${FAKE_KEY}`);
    record("gateway only received fake key", gatewayState.authHeaders.length > 0 && badAuth.length === 0, `${gatewayState.authHeaders.length} requests, bad=${badAuth.length}`);
  } catch (error) {
    record("e2e run", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise((resolve) => gateway.close(resolve));
    try { fs.rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}
  }
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
