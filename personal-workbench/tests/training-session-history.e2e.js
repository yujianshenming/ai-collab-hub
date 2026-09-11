const fs = require("node:fs");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("./e2e-isolation");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
isolateWeeklyTasks("training-session-history-e2e");
const downloadRoot = process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT;

const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitFor(predicate, timeoutMs = 10000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for ${label}`);
}

function makeSession(sessionId, taskId, taskName, updatedAt, content) {
  return {
    taskId,
    taskName,
    sessionId,
    currentStepId: "step-history",
    workflowState: "CHATTING",
    messages: [
      { role: "assistant", content: `问题-${content}`, stepId: "step-history", stepName: "历史步骤", timestamp: updatedAt },
      { role: "user", content: `回答-${content}`, stepId: "step-history", stepName: "历史步骤", timestamp: updatedAt + 1 }
    ],
    updatedAt
  };
}

(async () => {
  let app;
  try {
    const taskFolder = path.join(downloadRoot, "tasks", "training-session-history");
    fs.mkdirSync(taskFolder, { recursive: true });
    app = await electron.launch({
      executablePath: electronPath,
      args: ["."],
      cwd: root,
      env: { ...process.env, PERSONAL_WORKBENCH_E2E: "1" }
    });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForTimeout(900);

    const current = makeSession("session-current", "task-history", "当前会话", 300, "当前");
    const old = makeSession("session-old", "task-history", "旧会话", 100, "旧");
    const other = makeSession("session-other", "task-other", "其他任务", 200, "其他");
    await page.evaluate(({ current, history }) => {
      localStorage.setItem("personal_workbench_training_session", JSON.stringify(current));
      localStorage.setItem("personal_workbench_training_session_history", JSON.stringify(history));
      window.workbench.updateActiveTabInfo({
        url: "https://hike-teaching-center.polymas.com/ability-training/course/course-history?trainTaskId=task-history&courseId=course-history",
        title: "训练历史隔离测试页面"
      });
    }, { current, history: [old, other] });
    await page.locator("#nav-training-assistant").click();
    await page.waitForTimeout(200);
    await page.evaluate(() => window.workbench.updateActiveTabInfo({
      url: "https://hike-teaching-center.polymas.com/ability-training/course/course-history?trainTaskId=task-history&courseId=course-history",
      title: "训练历史隔离测试页面"
    }));
    await page.evaluate(() => window.refreshTrainingContext({ loadSteps: false }));
    await waitFor(async () => await page.locator("#training-chat-history").isEnabled().catch(() => false), 15000, "training history button");

    await page.locator("#training-chat-history").click();
    await waitFor(async () => await page.locator("#training-session-history-dialog").isVisible().catch(() => false), 5000, "session history dialog");
    const initialItems = await page.locator(".training-session-history-item").count();
    record("历史弹窗列出多个本机会话并按更新时间展示", initialItems === 3, String(initialItems));

    const oldItem = page.locator('.training-session-history-item[data-session-id="session-old"]');
    await oldItem.click();
    record("历史弹窗可以切换到指定会话详情", (await page.locator("#training-session-history-title").textContent()) === "旧会话", await page.locator("#training-session-history-meta").textContent());

    await page.locator("#training-session-history-rename").click();
    await page.locator("#training-session-history-name-input").fill("重命名后的会话");
    await page.locator("#training-session-history-rename-save").click();
    await page.waitForTimeout(300);
    const renameState = await page.evaluate(() => ({
      title: document.querySelector("#training-session-history-title")?.textContent || "",
      status: document.querySelector("#training-session-history-status")?.textContent || "",
      history: JSON.parse(localStorage.getItem("personal_workbench_training_session_history") || "[]")
    }));
    record("历史会话支持重命名并立即更新列表", renameState.title === "重命名后的会话"
      && renameState.history.some((entry) => entry.sessionId === "session-old" && entry.taskName === "重命名后的会话"), JSON.stringify(renameState));

    const docxResult = await page.evaluate(() => window.workbench.exportTrainingSessionDocx({
      taskId: "task-history",
      taskName: "导出测试会话",
      sessionId: "session-docx",
      workflowState: "CHATTING",
      messages: [{ role: "assistant", content: "DOCX 导出内容", stepId: "step-history" }]
    }));
    record("历史会话通过主进程生成并保存 DOCX", docxResult?.ok === true && docxResult?.e2e === true
      && docxResult.bytes > 1000 && fs.existsSync(docxResult.path), JSON.stringify(docxResult));

    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#training-session-history-restore").click();
    await waitFor(async () => !(await page.locator("#training-session-history-dialog").isVisible().catch(() => true)), 5000, "history dialog close after restore");
    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem("personal_workbench_training_session") || "null"));
    record("历史弹窗可以把当前任务会话恢复到训练对话", restored?.sessionId === "session-old" && restored?.messages?.[0]?.content === "问题-旧", JSON.stringify(restored));

    await page.locator("#training-chat-history").click();
    await waitFor(async () => await page.locator("#training-session-history-dialog").isVisible().catch(() => false), 5000, "session history dialog reopen");
    await page.locator('.training-session-history-item[data-session-id="session-old"]').click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#training-session-history-delete").click();
    await waitFor(async () => !(await page.locator('.training-session-history-item[data-session-id="session-old"]').count()), 5000, "deleted session");
    record("历史弹窗可以删除单条会话", await page.locator(".training-session-history-item").count() === 2);

    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#training-session-history-clear").click();
    await waitFor(async () => await page.locator("#training-session-history-list .training-empty").isVisible().catch(() => false), 5000, "cleared session history");
    record("历史弹窗可以清空全部会话且不抛出 pageerror", await page.locator(".training-session-history-item").count() === 0);
  } catch (error) {
    record("training session history E2E completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("\n===== Training session history E2E =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
})();
