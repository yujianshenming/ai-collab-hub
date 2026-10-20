// D5 真实场景验收（手动运行，会产生真实付费调用）：
// 在真实 UI 中新建 Agent 会话，选用已注册且实测支持工具的模型，发送架构分析任务，
// 要求委派 researcher 子代理、生成 artifacts/agent-architecture/personal-workbench-architecture.mmd，
// 并经 execute_command（逐次审批）运行结构校验脚本。
// 隔离点：userData 为新建临时目录（携带 safeStorage 密钥副本，密钥不出现在日志）；
// 工作区根目录为当前 personal-workbench（计划要求）。审批卡由真实 UI 点击，含一次拒绝和一次允许。
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { _electron: electron } = require("playwright-core");

const ROOT = path.join(__dirname, "..");
const MODEL_ID = process.env.D5_MODEL || "claude-sonnet-4-6";
const ARTIFACT_REL = path.join("artifacts", "agent-architecture", "personal-workbench-architecture.mmd");
const ARTIFACT_ABS = path.join(ROOT, ARTIFACT_REL);
const TEMP_DIR = path.join(ROOT, "temp");
const LOG_PATH = path.join(TEMP_DIR, "d5-real-scenario.log");

const realUserData = path.join(os.homedir(), "AppData", "Roaming", "personal-workbench");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agent-d5-user-"));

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
    fs.writeFileSync(path.join(TEMP_DIR, "d5-events.json"), JSON.stringify(snapshot, null, 2), "utf8");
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

const TASK_TEXT = [
  "请分析当前工作区这个 Electron 项目的架构边界，然后产出一张 Mermaid 架构图。",
  "",
  "必须按顺序完成以下步骤：",
  "1. 先用 execute_command 运行 node --version，确认运行时版本。",
  "2. 再用 delegate_task 委派一个 profile 为 researcher 的子任务，让它只读检索并汇总以下边界：",
  "   main.js 主进程职责、preload.js 白名单、renderer.js 渲染层、agent-runtime.js 运行器、",
  "   agent-tool-registry.js 工具注册表、审批管道 approval、agent-subagent-manager.js 子代理、",
  "   agent-workflow-service.js 工作流。",
  "3. 你自己再用 read_file / list_directory / search_files 核对关键文件确实存在。",
  "4. 用 write_file 把 Mermaid 图写到 artifacts/agent-architecture/personal-workbench-architecture.mmd。",
  "   图必须以 flowchart 开头，至少 6 个节点、至少 5 条边，",
  "   并且必须出现这些标识：main、preload、renderer、agent-runtime、approval、subagent。",
  "5. 用 execute_command 运行 node scripts/validate-architecture-mmd.js 校验产物，",
  "   看到 ARCHITECTURE_MMD_OK 才算完成；若校验失败，修正图后重新校验。",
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
    log(`模型：${MODEL_ID}（实测 verified 支持工具调用）`);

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
    assert.ok(!String(llmConfig?.baseUrl || "").startsWith("http://127.0.0.1:"), "D5 必须走真实网关，不得是回环假网关");

    await page.evaluate((root) => window.workbench.setWorkbenchPrefs({ agentWorkspaceRoots: [root] }), ROOT);

    // 事件采集 + 审批记录：审批由下面的真实 UI 点击决定，这里只记录不自动回应。
    await page.evaluate(() => {
      window.__d5 = { events: [], approvals: [] };
      window.workbench.onAgentEvent((event) => {
        window.__d5.events.push(event);
        if (event?.type === "approval-request") {
          window.__d5.approvals.push({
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
    await page.evaluate((id) => window.workbench.agentRenameSession(id, "D5 架构图验收"), sessionId);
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
    const deadline = Date.now() + 12 * 60 * 1000;
    // 卡死检测：连续 4 分钟既无新事件也无待审批卡，说明 run 既没推进也没收口，立即停下报现场。
    const STALL_MS = 4 * 60 * 1000;
    let lastProgressAt = Date.now();
    let lastEventCount = 0;

    while (Date.now() < deadline) {
      const finished = await page.evaluate((terminalTypes) => (window.__d5.events || []).some(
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
        const eventCount = await page.evaluate(() => (window.__d5.events || []).length);
        if (eventCount !== lastEventCount) {
          lastEventCount = eventCount;
          lastProgressAt = Date.now();
        } else if (Date.now() - lastProgressAt > STALL_MS) {
          const lastTypes = await page.evaluate(() => (window.__d5.events || []).slice(-6).map((item) => item.type));
          throw new Error(`run 卡死：${Math.round(STALL_MS / 1000)}s 内无新事件且无待审批卡，最后事件 ${lastTypes.join(" → ")}`);
        }
        await page.waitForTimeout(1000);
        continue;
      }
      lastProgressAt = Date.now();

      // 计划要求：拒绝一次不必要的命令后 Agent 仍能继续；允许对目标 artifact 的写入。
      const isValidateCommand = /validate-architecture-mmd/.test(card.summary);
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
      async () => page.evaluate((terminalTypes) => (window.__d5.events || [])
        .filter((item) => !item.childRunId && terminalTypes.includes(item.type))
        .slice(-1)[0] || null, TERMINAL_RUN_EVENTS),
      60000,
      "父 run 进入终态"
    );
    log(`父 run 终态：${terminal.type}`);

    const events = await page.evaluate(() => window.__d5.events);
    const approvals = await page.evaluate(() => window.__d5.approvals);
    recordSnapshot({ events, approvals, decisions });
    dumpEvents();

    // ---- 断言 1：确实委派了子代理，且 child 事件带谱系、不与父串线 ----
    const delegateApprovals = approvals.filter((item) => item.toolName === "delegate_task");
    assert.ok(delegateApprovals.length >= 1, "必须至少委派一个子任务（delegate_task 需逐次审批）");
    const childEvents = events.filter((item) => item.childRunId);
    assert.ok(childEvents.length >= 1, "必须出现带 childRunId 的子代理事件");
    const childRunIds = [...new Set(childEvents.map((item) => item.childRunId))];
    assert.ok(!childRunIds.includes(rootRunId), "childRunId 不得等于父 runId（事件串线）");
    log(`子代理运行数：${childRunIds.length}；child 事件 ${childEvents.length} 条`);

    // ---- 断言 2：拒绝与允许各发生过一次，且拒绝后 run 没有卡死 ----
    assert.ok(decisions.some((item) => item.action === "deny"), "必须真实拒绝过一次审批");
    assert.ok(decisions.some((item) => item.action === "allow"), "必须真实允许过一次审批");
    assert.equal(terminal.type, "run-finished", `拒绝一次后父 run 仍须正常收口，实际 ${terminal.type}`);
    assert.ok(allowedWrite, "必须允许过一次对目标 artifact 的写入");

    // ---- 断言 3：被允许的工具调用都形成结果（没有悬空 tool call）----
    const toolCalls = events.filter((item) => item.type === "tool-call-requested");
    const toolResults = events.filter((item) => item.type === "tool-result");
    const deniedCount = decisions.filter((item) => item.action === "deny").length;
    log(`工具调用 ${toolCalls.length} 次，结果 ${toolResults.length} 条，拒绝 ${deniedCount} 次`);
    assert.ok(toolResults.length >= toolCalls.length - deniedCount, "每个被允许的工具调用都必须形成结果");

    // ---- 断言 4：产物存在且通过结构校验 ----
    assert.equal(fs.existsSync(ARTIFACT_ABS), true, `架构图产物必须存在：${ARTIFACT_REL}`);
    const validator = spawnSync(process.execPath, [path.join(ROOT, "scripts", "validate-architecture-mmd.js")], {
      cwd: ROOT,
      encoding: "utf8"
    });
    log(`结构校验输出：${(validator.stdout || validator.stderr || "").trim()}`);
    assert.equal(validator.status, 0, "架构图必须通过 Mermaid 结构校验");

    // 校验命令本身也必须经过逐次审批（Agent 跑过一次 execute_command 校验）
    const validateApprovals = approvals.filter((item) => item.toolName === "execute_command"
      && /validate-architecture-mmd/.test(JSON.stringify(item.args || {})));
    assert.ok(validateApprovals.length >= 1, "校验命令必须经过逐次审批（execute_command）");

    // ---- 断言 5：history / budget / audit timeline 可追溯且不含凭据 ----
    const history = await page.evaluate((id) => window.workbench.agentGetSession(id), sessionId);
    assert.equal(history.ok, true);
    const historyRaw = JSON.stringify(history.session);
    assert.ok(historyRaw.includes("delegate_task"), "会话历史必须留有委派痕迹");
    assert.ok(!/Bearer\s+[A-Za-z0-9_\-.]{16,}/i.test(historyRaw), "会话历史不得含 Bearer 凭据");

    const budget = await page.evaluate((id) => window.workbench.agentGetBudget(id), rootRunId);
    log(`预算：${JSON.stringify(budget?.budget || budget)}`);
    const budgetTokens = Number(budget?.budget?.totalTokens || 0);
    assert.ok(budgetTokens > 0, `预算必须累计真实 token，实际 ${budgetTokens}`);

    const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-d5-export-"));
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, exportDir);
    const exported = await page.evaluate((id) => window.workbench.agentExportTimeline(id), rootRunId);
    assert.equal(exported.ok, true, `时间线导出失败：${exported.error || ""}`);
    const exportedFile = fs.readdirSync(exportDir).find((name) => name.startsWith("agent-timeline-"));
    assert.ok(exportedFile, "时间线必须落盘");
    const exportedRaw = fs.readFileSync(path.join(exportDir, exportedFile), "utf8");
    // 只认"真实 Authorization 头形态"的 Bearer（后接足够长的 token 字符）：
    // 工具结果里可能包含本仓文档/日志正文，而这些文本本身就在讨论"不得含 Bearer 凭据"，
    // 用宽松的 /Bearer\s+\S/ 会把这类散文误判成泄漏（run-6 实测即为此类误报）。
    assert.ok(!/Bearer\s+[A-Za-z0-9_\-.]{16,}/i.test(exportedRaw), "导出时间线不得含 Bearer 凭据");
    assert.ok(!/sk-[A-Za-z0-9]{12,}/.test(exportedRaw), "导出时间线不得含 API key 形态字符串");
    const timeline = JSON.parse(exportedRaw);
    const timelineTools = new Set((timeline.events || []).map((item) => item.toolName).filter(Boolean));
    log(`时间线工具：${[...timelineTools].join(", ")}`);
    assert.ok(timelineTools.has("delegate_task"), "时间线必须含 delegate_task");
    assert.ok(timelineTools.has("write_file"), "时间线必须含 write_file");
    assert.ok(timelineTools.has("execute_command"), "时间线必须含 execute_command");
    // 子代理的工具留痕必须能定位到具体子 run，否则运维侧只知道"有子代理动过手"。
    const subagentRows = (timeline.events || []).filter((item) => item.source === "subagent");
    assert.ok(subagentRows.length >= 1, "时间线必须含子代理工具留痕");
    const orphanRows = subagentRows.filter((item) => !String(item.runId || "") || !String(item.childRunId || ""));
    assert.equal(orphanRows.length, 0, `子代理留痕必须带子 run 标识，实际 ${orphanRows.length}/${subagentRows.length} 条为空`);
    fs.copyFileSync(path.join(exportDir, exportedFile), path.join(TEMP_DIR, "d5-timeline.json"));
    fs.rmSync(exportDir, { recursive: true, force: true });

    // renderer 侧不得持有凭据
    const rendererLeak = await page.evaluate(() => JSON.stringify(window.workbench || {}));
    assert.ok(!/sk-[A-Za-z0-9]{12,}/.test(rendererLeak), "renderer 不得持有凭据");

    log("PASS D5 real-scenario: subagent-delegation deny-then-continue artifact-write command-approval mermaid-validation traceable-history-budget-audit credential-free-export");
  } finally {
    // 失败路径也要尽力把浏览器侧已采集的事件取回来再落盘。
    if (page) {
      try {
        const events = await page.evaluate(() => (window.__d5 && window.__d5.events) || []);
        const approvals = await page.evaluate(() => (window.__d5 && window.__d5.approvals) || []);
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
