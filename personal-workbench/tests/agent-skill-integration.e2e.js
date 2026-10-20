// M1-F5 e2e：技能选择器 UI + 会话技能注入系统提示 + 重启持久化（隔离 userData + 回环假网关）。
// 跑法：node tests/agent-skill-integration.e2e.js（必须串行单独跑，不要与其他 Electron e2e 并发）
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const ROOT = path.join(__dirname, "..");
isolateWeeklyTasks("agent-skill-e2e");
delete process.env.PERSONAL_WORKBENCH_LLM_BASE_URL;
process.env.PERSONAL_WORKBENCH_LLM_API_KEY = "e2e-fake-key-not-real";

const FAKE_KEY = "e2e-fake-key-not-real";
const USER_DATA = path.resolve(process.env.PERSONAL_WORKBENCH_USER_DATA);
const SKILL_BODY_MARKER = "SKILL-BODY-MARKER-7788";
const SKILL_DESCRIPTION = "E2E 演示技能";
const MISMATCH_BODY_MARKER = "SKILL-MISMATCH-MARKER-9900";

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// Node 侧单发轮询：CDP 求值不受页面 CSP（script-src 'self'）限制（禁用 waitForFunction）。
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

const MODEL_LIST = ["claude-sonnet-4-6", "gpt-5.4"];

function sse(res, payload) {
  res.write(`data:${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

(async () => {
  // 临时技能根：demo-skill/SKILL.md（body 含唯一标记，用于断言系统提示注入）
  const skillRoot = fs.mkdtempSync(path.join(os.tmpdir(), "skill-e2e-root-"));
  fs.mkdirSync(path.join(skillRoot, "demo-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(skillRoot, "demo-skill", "SKILL.md"),
    `---\nname: demo-skill\ndescription: ${SKILL_DESCRIPTION}\nversion: 1.0.0\ntags: [e2e]\n---\n\n# Demo Skill\n\n${SKILL_BODY_MARKER}\n`,
    "utf8"
  );
  // 错位技能：目录名 mismatch-dir ≠ metadata.name e2e-mismatch-skill（目录名 = 唯一 ID 的端到端回归）
  fs.mkdirSync(path.join(skillRoot, "mismatch-dir"), { recursive: true });
  fs.writeFileSync(
    path.join(skillRoot, "mismatch-dir", "SKILL.md"),
    `---\nname: e2e-mismatch-skill\ndescription: E2E 错位技能\nversion: 1.0.0\ntags: [e2e]\n---\n\n# Mismatch Skill\n\n${MISMATCH_BODY_MARKER}\n`,
    "utf8"
  );

  // 假网关观测：每次 chat 请求体与 Authorization 头
  const gatewayState = { bodies: [], authHeaders: [] };

  const gateway = http.createServer((req, res) => {
    gatewayState.authHeaders.push(String(req.headers.authorization || ""));
    if (req.method === "GET" && req.url.startsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(MODEL_LIST));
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

  const systemOf = (body) => {
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const system = messages.find((message) => message && message.role === "system");
    return typeof system?.content === "string" ? system.content : "";
  };

  let app;
  try {
    await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${gateway.address().port}`;
    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

    // 隔离 userData 下预写 prefs：技能根指向测试临时技能目录；回环假网关 + 默认模型（免走设置 UI）
    fs.writeFileSync(
      path.join(USER_DATA, "workbench-prefs.json"),
      JSON.stringify({ agentSkillRoots: [skillRoot], llmBaseUrl: baseUrl, llmDefaultModel: "claude-sonnet-4-6" }, null, 2),
      "utf8"
    );

    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    let page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);

    // 1) 打开对话视图 → 技能面板出现 demo-skill（含描述）；无会话时提示并禁用勾选
    await page.locator("#nav-agent-chat").click();
    await page.locator("#agent-chat-view").waitFor({ state: "visible" });
    await page.locator("#agent-skills-button").click();
    await waitFor(() => page.evaluate(() => {
      const panel = document.querySelector("#agent-skills-panel");
      return Boolean(
        panel && !panel.hidden &&
        panel.textContent.includes("demo-skill") &&
        panel.textContent.includes("E2E 演示技能")
      );
    }), 10000, "skills panel shows demo-skill with description");
    record("skills panel lists demo-skill with description", true);

    const noSessionState = await page.evaluate(() => {
      const panel = document.querySelector("#agent-skills-panel");
      const box = panel?.querySelector(".agent-skills-check");
      return {
        visible: Boolean(panel && !panel.hidden),
        hint: panel?.textContent.includes("先发送一条消息创建会话"),
        disabled: box?.disabled === true
      };
    });
    record("no-session hint shown and checkbox disabled", noSessionState.visible && noSessionState.hint && noSessionState.disabled, JSON.stringify(noSessionState));

    // 2) 关闭面板 → 发第一条消息创建会话（此时技能未启用）
    await page.locator("#agent-skills-button").click();
    await page.locator("#agent-input").fill("第一条消息");
    await page.locator("#agent-send").click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-messages")?.textContent.includes("已收到")), 20000, "first reply");
    record("first message creates session", true);
    record("pre-skill request has no marker", gatewayState.bodies.length >= 1 && !systemOf(gatewayState.bodies[0]).includes(SKILL_BODY_MARKER), `requests=${gatewayState.bodies.length}`);

    // 3) 打开技能面板 → 勾选 demo-skill → 按钮文案变 技能 · 1
    await page.locator("#agent-skills-button").click();
    await waitFor(() => page.evaluate(() => {
      const box = document.querySelector('.agent-skills-check[data-skill-name="demo-skill"]');
      return Boolean(box && !box.disabled);
    }), 10000, "skill checkbox enabled after session exists");
    await page.locator('.agent-skills-check[data-skill-name="demo-skill"]').check();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-skills-button")?.textContent.includes("技能 · 1")), 10000, "button shows 技能 · 1");
    record("checkbox toggles and button shows 技能 · 1", true);
    await page.locator("#agent-skills-button").click(); // 关闭面板

    // 4) 发第二条消息 → 假网关收到的 system 消息包含 SKILL-BODY-MARKER-7788
    await page.locator("#agent-input").fill("第二条消息");
    await page.locator("#agent-send").click();
    await waitFor(() => {
      const last = gatewayState.bodies[gatewayState.bodies.length - 1];
      return gatewayState.bodies.length >= 2 && last && systemOf(last).includes(SKILL_BODY_MARKER);
    }, 20000, "skill marker injected into gateway system prompt", 150);
    record("gateway system prompt contains SKILL-BODY-MARKER-7788", true);
    await waitFor(() => page.evaluate(() => (document.querySelector("#agent-messages")?.textContent.match(/已收到/g) || []).length >= 2), 20000, "second reply");

    // 5) 重启应用 → 会话技能仍在（按钮 技能 · 1）
    await page.waitForTimeout(600);
    await app.close();
    app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT, env: { ...process.env } });
    page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(1200);
    await page.locator("#nav-agent-chat").click();
    await waitFor(() => page.evaluate(() => Boolean(document.querySelector(".agent-session-open"))), 10000, "session list restored");
    await page.locator(".agent-session-open").first().click();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-skills-button")?.textContent.includes("技能 · 1")), 10000, "skills persisted after restart");
    record("session skills persist across restart", true);

    // 6) 存储侧证据：会话 JSON 的 skills 字段持久化
    const sessionDir = path.join(USER_DATA, "agent-sessions");
    const sessionFiles = fs.readdirSync(sessionDir).filter((name) => name.endsWith(".json"));
    const persisted = sessionFiles
      .map((name) => JSON.parse(fs.readFileSync(path.join(sessionDir, name), "utf8")))
      .filter((session) => Array.isArray(session.skills) && session.skills.includes("demo-skill"));
    record("session file persists skills: [demo-skill]", persisted.length >= 1, `${persisted.length}/${sessionFiles.length} session file(s)`);

    // 6.5) 错位技能（目录名 mismatch-dir ≠ metadata.name e2e-mismatch-skill）：UI 以目录名为勾选 ID、显示 metadata 名；勾选后同样注入系统提示
    await page.locator("#agent-skills-button").click();
    await waitFor(() => page.evaluate(() => {
      const box = document.querySelector('.agent-skills-check[data-skill-name="mismatch-dir"]');
      return Boolean(box && !box.disabled && box.closest("label")?.textContent.includes("e2e-mismatch-skill"));
    }), 10000, "mismatch skill row keyed by directory id, labeled by metadata name");
    await page.locator('.agent-skills-check[data-skill-name="mismatch-dir"]').check();
    await waitFor(() => page.evaluate(() => document.querySelector("#agent-skills-button")?.textContent.includes("技能 · 2")), 10000, "button shows 技能 · 2");
    await page.locator("#agent-skills-button").click(); // 关闭面板
    await page.locator("#agent-input").fill("第三条消息");
    await page.locator("#agent-send").click();
    await waitFor(() => {
      const last = gatewayState.bodies[gatewayState.bodies.length - 1];
      return gatewayState.bodies.length >= 3 && last && systemOf(last).includes(MISMATCH_BODY_MARKER);
    }, 20000, "mismatch skill marker injected into gateway system prompt", 150);
    record("mismatched metadata.name still injects via directory id", true);

    // 7) 全程假网关只收到假 key
    const badAuth = gatewayState.authHeaders.filter((value) => value !== `Bearer ${FAKE_KEY}`);
    record("gateway only received fake key", gatewayState.authHeaders.length > 0 && badAuth.length === 0, `${gatewayState.authHeaders.length} requests, bad=${badAuth.length}`);
  } catch (error) {
    record("e2e run", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    gateway.close();
    try { fs.rmSync(skillRoot, { recursive: true, force: true }); } catch {}
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
