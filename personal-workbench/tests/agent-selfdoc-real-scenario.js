// 真实任务验收（手动运行，会产生真实付费调用）：
// 让 Agent 分析它自己所在的这个 Electron 项目，产出一张项目结构 HTML 页面，
// 并经 execute_command（逐次审批）运行 scripts/validate-structure-html.js 校验产物。
// 与 D5 的区别：D5 验的是“子代理 + 拒绝后继续”的能力边界，本驱动验的是
// “能不能真的把一件日常工作做完”——分析真实代码、产出可打开的页面、自证通过。
// 隔离点：userData 为新建临时目录（携带 safeStorage 密钥副本，密钥不出现在日志）；
// 工作区根目录为当前 personal-workbench。审批卡由真实 UI 点击，含一次拒绝和若干允许。
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { _electron: electron } = require("playwright-core");

const ROOT = path.join(__dirname, "..");
const MODEL_ID = process.env.SELFDOC_MODEL || "claude-sonnet-4-6";
const VALIDATOR_REL = path.join("scripts", "validate-structure-html.js");
const ARTIFACT_REL = path.join("artifacts", "project-structure", "personal-workbench-structure.html");
const ARTIFACT_ABS = path.join(ROOT, ARTIFACT_REL);
const TEMP_DIR = path.join(ROOT, "temp");
const LOG_PATH = path.join(TEMP_DIR, "selfdoc-real-scenario.log");

const realUserData = path.join(os.homedir(), "AppData", "Roaming", "personal-workbench");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agent-selfdoc-user-"));

const logLines = [];
function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  logLines.push(line);
  console.log(line);
}
function flushLog() {
  try {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(LOG_PATH, `${logLines.join("\n")}\n`, "utf8");
  } catch {
    // 日志落盘失败不影响验收结论
  }
}

// 事件快照：成功和失败路径都要落盘，避免真实付费场景失败后无从排查而重复付费重跑。
let snapshot = { events: [], approvals: [], decisions: [] };
function recordSnapshot(next) {
  snapshot = { ...snapshot, ...next };
}
function dumpEvents() {
  try {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(path.join(TEMP_DIR, "selfdoc-events.json"), JSON.stringify(snapshot, null, 2), "utf8");
  } catch {
    // 快照落盘失败不改变验收结论
  }
}

// 复制 safeStorage 加密密钥到隔离 userData：密文不落日志。
// Windows 上 safeStorage 的主密钥由 DPAPI 包裹后存在 `Local State` 的 os_crypt.encrypted_key，
// 因此必须同时携带 `Local State`，否则密文无法解密（configured 会是 false）。
function seedEncryptedKey() {
  const source = path.join(realUserData, "llm-secret.bin");
  if (!fs.existsSync(source)) throw new Error("未找到已配置的模型密钥（llm-secret.bin），请先在应用内配置");
  fs.copyFileSync(source, path.join(userData, "llm-secret.bin"));
  const localState = path.join(realUserData, "Local State");
  if (!fs.existsSync(localState)) throw new Error("未找到 Local State，无法在隔离 userData 中解密密钥");
  fs.copyFileSync(localState, path.join(userData, "Local State"));
  log(`已复制加密密钥与 os_crypt 主密钥到隔离 userData（${fs.statSync(source).size} 字节密文，内容不打印）`);
}

// runtime 实际发出的父 run 终态事件名（见 agent-runtime.js）：成功 run-finished、
// 失败 run-error、取消 run-cancelled。没有 run-failed —— 等待不存在的事件名会导致空转超时。
const TERMINAL_RUN_EVENTS = ["run-finished", "run-error", "run-cancelled"];

async function waitFor(fn, timeoutMs, label) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`等待${label}超时（${timeoutMs}ms）${lastError ? `：${lastError.message}` : ""}`);
}

// 任务文本只说要做什么和判据是什么，不告诉它页面里该写什么内容——
// 内容必须来自它自己对真实代码的阅读，否则这就不是“真的做完一件事”。
const TASK_TEXT = [
  "请阅读当前工作区这个 Electron 项目的真实代码，然后产出一张项目结构说明的 HTML 页面。",
  "",
  "必须按顺序完成以下步骤：",
  "1. 先用 execute_command 运行 node --version，确认运行时版本。",
  "2. 用 list_directory 看项目根目录有哪些文件，再用 read_file / search_files 实际读几个关键文件，",
  "   搞清楚每个模块到底负责什么。不要凭文件名猜测职责。",
  "3. 用 write_file 把页面写到 artifacts/project-structure/personal-workbench-structure.html。",
  "   页面要求：完整 HTML 文档（含 <!doctype html>、<html>/<head>/<body>、非空 <title>、UTF-8 charset），",
  "   用分节和列表或表格把模块组织起来，",
  "   并且必须覆盖这几个真实模块：main.js、preload.js、renderer.js、",
  "   agent-runtime.js、agent-tool-executor.js、agent-workflow-service.js，",
  "   每个模块都要写出它在这个项目里实际做什么。",
  "4. 用 execute_command 运行 node scripts/validate-structure-html.js 校验产物，",
  "   看到 STRUCTURE_HTML_OK 才算完成；若输出 STRUCTURE_HTML_FAIL，按提示修正页面后重新校验。",
  "",
  "注意：如果某次审批被拒绝，不要重复请求同一个被拒绝的操作，",
  "也不要因此停下来，直接跳过该步骤继续推进后面的步骤。"
].join("\n");

(async () => {
  let app;
  let page;
  try {
    seedEncryptedKey();
    log(`隔离 userData：${userData}`);
    log(`工作区根目录：${ROOT}`);
    log(`模型：${MODEL_ID}`);

    // 每次重跑都从干净状态开始：产物若是上一跑留下的，本跑就证明不了任何事。
    if (fs.existsSync(ARTIFACT_ABS)) {
      fs.rmSync(ARTIFACT_ABS, { force: true });
      log(`已清除上一跑的产物：${ARTIFACT_REL}`);
    }

    const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
    app = await electron.launch({
      executablePath: electronPath,
      args: ["."],
      cwd: ROOT,
      env: { ...process.env, PERSONAL_WORKBENCH_USER_DATA: userData }
    });
    page = await app.firstWindow({ timeout: 60000 });
    await page.waitForTimeout(2000);

    // 真实网关必须生效：不得注入任何 base URL 覆写，确认 configured 为真。
    const llmConfig = await page.evaluate(() => (
      window.workbench.aiGetConfig ? window.workbench.aiGetConfig() : null
    ));
    log(`网关配置：configured=${llmConfig?.configured} baseUrl=${llmConfig?.baseUrl}`);
    assert.equal(llmConfig?.configured, true, "必须已配置真实公司网关密钥");
    assert.ok(!String(llmConfig?.baseUrl || "").startsWith("http://127.0.0.1:"), "必须走真实网关，不得是回环假网关");

    await page.evaluate((root) => window.workbench.setWorkbenchPrefs({ agentWorkspaceRoots: [root] }), ROOT);

    // 事件采集 + 审批记录：审批由下面的真实 UI 点击决定，这里只记录不自动回应。
    await page.evaluate(() => {
      window.__selfdoc = { events: [], approvals: [] };
      window.workbench.onAgentEvent((event) => {
        window.__selfdoc.events.push(event);
        if (event?.type === "approval-request") {
          window.__selfdoc.approvals.push({
            approvalId: event.approvalId,
            toolName: event.toolName,
            source: event.source || "agent",
            childRunId: event.childRunId || "",
            rootRunId: event.rootRunId || "",
            runId: event.runId || "",
            args: event.args || {},
            at: Date.now()
          });
        }
      });
    });

    const created = await page.evaluate((model) => window.workbench.agentCreateSession(model), MODEL_ID);
    assert.equal(created.ok, true);
    const sessionId = created.session.id;
    await page.evaluate((id) => window.workbench.agentRenameSession(id, "项目结构页面真实任务"), sessionId);
    log(`会话已创建：${sessionId}`);

    await page.locator("#nav-agent-chat").click();
    await page.waitForTimeout(500);

    const sent = await page.evaluate(
      ({ id, model, text }) => window.workbench.agentSend({ sessionId: id, model, text }),
      { id: sessionId, model: MODEL_ID, text: TASK_TEXT }
    );
    assert.equal(sent.ok, true, `发送失败：${sent.error || ""}`);
    const rootRunId = sent.runId;
    log(`run 已启动：${rootRunId}`);

    // ---- 真实 UI 审批循环：对第一个非校验类 execute_command 请求先拒绝一次，其余允许 ----
    let deniedOnce = false;
    let allowedWrite = false;
    const decisions = [];
    const deadline = Date.now() + 15 * 60 * 1000;
    // 卡死检测：连续 4 分钟既无新事件也无待审批卡，说明 run 既没推进也没收口，立即停下报现场。
    const STALL_MS = 4 * 60 * 1000;
    let lastProgressAt = Date.now();
    let lastEventCount = 0;

    while (Date.now() < deadline) {
      const finished = await page.evaluate((terminalTypes) => (window.__selfdoc.events || []).some(
        (item) => !item.childRunId && terminalTypes.includes(item.type)
      ), TERMINAL_RUN_EVENTS);
      if (finished) break;

      // 真实 UI 上出现的待审批卡片（awaiting 状态按钮）
      const card = await page.evaluate(() => {
        const button = document.querySelector("#agent-messages [data-approval-action='allow']");
        if (!button) return null;
        const el = button.closest(".agent-tool-card");
        return {
          approvalId: button.getAttribute("data-approval-id"),
          toolName: el?.querySelector(".agent-tool-name")?.textContent?.trim() || "",
          summary: el?.querySelector(".agent-tool-summary")?.textContent?.trim() || ""
        };
      });

      if (!card) {
        const eventCount = await page.evaluate(() => (window.__selfdoc.events || []).length);
        if (eventCount !== lastEventCount) {
          lastEventCount = eventCount;
          lastProgressAt = Date.now();
        } else if (Date.now() - lastProgressAt > STALL_MS) {
          const lastTypes = await page.evaluate(() => (window.__selfdoc.events || []).slice(-6).map((item) => item.type));
          throw new Error(`run 卡死：${Math.round(STALL_MS / 1000)}s 内无新事件且无待审批卡，最后事件 ${lastTypes.join(" → ")}`);
        }
        await page.waitForTimeout(1000);
        continue;
      }
      lastProgressAt = Date.now();

      // 拒绝一次不必要的命令后 Agent 仍须继续；对产物写入和校验命令一律允许。
      const isValidateCommand = /validate-structure-html/.test(card.summary);
      const shouldDeny = !deniedOnce && card.toolName === "execute_command" && !isValidateCommand;
      const action = shouldDeny ? "deny" : "allow";
      if (shouldDeny) deniedOnce = true;
      if (card.toolName === "write_file") allowedWrite = true;

      await page.click(`#agent-messages [data-approval-action='${action}'][data-approval-id='${card.approvalId}']`);
      decisions.push({ tool: card.toolName, action, summary: card.summary.slice(0, 160) });
      // 每次决策都即时进快照，确保中途失败也能看到审批走到哪一步。
      recordSnapshot({ decisions });
      log(`审批 ${action}：${card.toolName} — ${card.summary.slice(0, 160)}`);
      await page.waitForTimeout(800);
    }

    const terminal = await waitFor(
      async () => page.evaluate((terminalTypes) => (window.__selfdoc.events || [])
        .filter((item) => !item.childRunId && terminalTypes.includes(item.type))
        .slice(-1)[0] || null, TERMINAL_RUN_EVENTS),
      60000,
      "父 run 进入终态"
    );
    log(`父 run 终态：${terminal.type}`);

    const events = await page.evaluate(() => window.__selfdoc.events);
    const approvals = await page.evaluate(() => window.__selfdoc.approvals);
    recordSnapshot({ events, approvals, decisions });
    dumpEvents();

    // ---- 断言 1：run 正常收口，且确实读过真实代码而不是凭空写 ----
    assert.equal(terminal.type, "run-finished", `父 run 必须正常收口，实际 ${terminal.type}`);
    const toolCalls = events.filter((item) => item.type === "tool-call-requested");
    const toolResults = events.filter((item) => item.type === "tool-result");
    const usedTools = new Set(toolCalls.map((item) => item.toolName).filter(Boolean));
    log(`工具调用 ${toolCalls.length} 次，结果 ${toolResults.length} 条，用到：${[...usedTools].join(", ")}`);
    const readingTools = ["read_file", "list_directory", "search_files"];
    assert.ok(readingTools.some((name) => usedTools.has(name)), "必须真实读过工作区文件，而不是凭空生成页面");
    assert.ok(usedTools.has("write_file"), "必须用 write_file 产出页面");
    assert.ok(usedTools.has("execute_command"), "必须用 execute_command 自行校验产物");

    // ---- 断言 2：拒绝与允许各发生过一次，且拒绝后 run 没有卡死 ----
    assert.ok(decisions.some((item) => item.action === "deny"), "必须真实拒绝过一次审批");
    assert.ok(allowedWrite, "必须允许过一次对目标产物的写入");

    // ---- 断言 3：被允许的工具调用都形成结果（没有悬空 tool call）----
    const deniedCount = decisions.filter((item) => item.action === "deny").length;
    assert.ok(toolResults.length >= toolCalls.length - deniedCount, "每个被允许的工具调用都必须形成结果");

    // ---- 断言 4：产物存在且通过结构校验（判据脚本已事先用 5 种假产物验证过会拒绝）----
    assert.equal(fs.existsSync(ARTIFACT_ABS), true, `页面产物必须存在：${ARTIFACT_REL}`);
    const validator = spawnSync(process.execPath, [path.join(ROOT, VALIDATOR_REL)], { cwd: ROOT, encoding: "utf8" });
    const validatorOutput = (validator.stdout || validator.stderr || "").trim();
    log(`结构校验输出：${validatorOutput}`);
    assert.equal(validator.status, 0, `页面必须通过结构校验：${validatorOutput}`);
    assert.ok(validatorOutput.includes("STRUCTURE_HTML_OK"), "校验必须打印 STRUCTURE_HTML_OK");

    // 校验命令本身也必须经过逐次审批（Agent 自己跑过一次校验，而不是靠外部补刀）
    const validateApprovals = approvals.filter((item) => item.toolName === "execute_command"
      && /validate-structure-html/.test(JSON.stringify(item.args || {})));
    assert.ok(validateApprovals.length >= 1, "校验命令必须经过逐次审批（execute_command）");

    // ---- 断言 5：history / budget / audit timeline 可追溯且不含凭据 ----
    const history = await page.evaluate((id) => window.workbench.agentGetSession(id), sessionId);
    assert.equal(history.ok, true);
    const historyRaw = JSON.stringify(history.session);
    assert.ok(historyRaw.includes("write_file"), "会话历史必须留有写入痕迹");
    assert.ok(!/Bearer\s+[A-Za-z0-9_\-.]{16,}/i.test(historyRaw), "会话历史不得含 Bearer 凭据");

    // 按模型计价必须在真实网关上端到端成立：既要累计真实 token，
    // 也要算出非零成本并如实标记已知——这是分模型价目表唯一的真实验证。
    const budget = await page.evaluate((id) => window.workbench.agentGetBudget(id), rootRunId);
    const snapshotBudget = budget?.budget || {};
    log(`预算：${JSON.stringify(snapshotBudget)}`);
    assert.ok(Number(snapshotBudget.totalTokens || 0) > 0, `预算必须累计真实 token，实际 ${snapshotBudget.totalTokens}`);
    assert.equal(snapshotBudget.costKnown, true, `${MODEL_ID} 已登记价格，成本必须标记为已知`);
    assert.ok(Number(snapshotBudget.costMicros || 0) > 0, "已知价格必须算出非零成本，而不是停留在 0");
    log(`成本：${snapshotBudget.costMicros} 微美元（约 $${(Number(snapshotBudget.costMicros) / 1e6).toFixed(4)}）`);

    const daily = await page.evaluate(() => window.workbench.agentListDailyBudgets());
    assert.equal(daily.ok, true);
    const today = (daily.daily || [])[0];
    assert.ok(today && today.costMicros > 0, "按天用量必须能回答今天花了多少");
    log(`按天用量：${today.date} total=${today.totalTokens} cost=${today.costMicros}μ costKnown=${today.costKnown}`);

    const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-selfdoc-export-"));
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, exportDir);
    const exported = await page.evaluate((id) => window.workbench.agentExportTimeline(id), rootRunId);
    assert.equal(exported.ok, true, `时间线导出失败：${exported.error || ""}`);
    const exportedFile = fs.readdirSync(exportDir).find((name) => name.startsWith("agent-timeline-"));
    assert.ok(exportedFile, "时间线必须落盘");
    const exportedRaw = fs.readFileSync(path.join(exportDir, exportedFile), "utf8");
    // 只认“真实 Authorization 头形态”的 Bearer：工具结果里可能含本仓讨论凭据的散文。
    assert.ok(!/Bearer\s+[A-Za-z0-9_\-.]{16,}/i.test(exportedRaw), "导出时间线不得含 Bearer 凭据");
    assert.ok(!/sk-[A-Za-z0-9]{12,}/.test(exportedRaw), "导出时间线不得含 API key 形态字符串");
    const timeline = JSON.parse(exportedRaw);
    const timelineTools = new Set((timeline.events || []).map((item) => item.toolName).filter(Boolean));
    log(`时间线工具：${[...timelineTools].join(", ")}`);
    assert.ok(timelineTools.has("write_file"), "时间线必须含 write_file");
    assert.ok(timelineTools.has("execute_command"), "时间线必须含 execute_command");
    fs.copyFileSync(path.join(exportDir, exportedFile), path.join(TEMP_DIR, "selfdoc-timeline.json"));
    fs.rmSync(exportDir, { recursive: true, force: true });

    // renderer 侧不得持有凭据
    const rendererLeak = await page.evaluate(() => JSON.stringify(window.workbench || {}));
    assert.ok(!/sk-[A-Za-z0-9]{12,}/.test(rendererLeak), "renderer 不得持有凭据");

    log(`产物保留在工作区：${ARTIFACT_REL}（${fs.statSync(ARTIFACT_ABS).size} 字节）`);
    log("PASS selfdoc real-scenario: real-code-reading artifact-write self-validation command-approval per-model-cost credential-free-export");
  } finally {
    // 失败路径也要尽力把浏览器侧已采集的事件取回来再落盘。
    if (page) {
      try {
        const events = await page.evaluate(() => (window.__selfdoc && window.__selfdoc.events) || []);
        const approvals = await page.evaluate(() => (window.__selfdoc && window.__selfdoc.approvals) || []);
        recordSnapshot({ events, approvals });
      } catch {
        // 窗口已关闭时沿用已记录的快照
      }
    }
    dumpEvents();
    await app?.close().catch(() => {});
    flushLog();
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响验收结论
    }
  }
})().catch((error) => {
  log(`FAIL ${error?.message || error}`);
  console.error(error);
  flushLog();
  process.exitCode = 1;
});
