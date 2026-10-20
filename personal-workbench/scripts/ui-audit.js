// UI 全面审计脚本（一次性，不提交）：程序化扫描显示问题 + 截取各弹窗/面板状态
const path = require("path");
const fs = require("fs");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("../tests/e2e-isolation");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "temp", "ui-audit");
fs.mkdirSync(SHOTS, { recursive: true });

const tasksPath = isolateWeeklyTasks("ui-audit");
const sampleTasks = [
  { id: "au-t1", school: "晨光实验小学", course: "语文", taskType: "capability-setup", quantity: 2, status: "pending", dueDate: "2026-08-02", completedAt: "", sortKey: 0, archived: false, subtasks: [{ index: 1, status: "pending" }, { index: 2, status: "pending" }], step: "prepare", taskFolder: "", chatLogPath: "", reportPath: "", owner: "李老师", note: "家长会前完成" },
  { id: "au-t2", school: "云帆外国语学校", course: "英语", taskType: "capability-setup", quantity: 3, status: "paused", dueDate: "2026-08-02", completedAt: "", sortKey: 2, archived: false, subtasks: [{ index: 1, status: "done" }, { index: 2, status: "pending" }, { index: 3, status: "pending" }], step: "testing", taskFolder: "", chatLogPath: "", reportPath: "", owner: "王老师" },
  { id: "au-t3", school: "南湖小学", course: "科学", taskType: "capability-setup", quantity: 1, status: "completed", dueDate: "2026-07-28", completedAt: "2026-07-27T10:00:00.000Z", sortKey: 4, archived: false, subtasks: [{ index: 1, status: "done" }], step: "done", taskFolder: "", chatLogPath: "", reportPath: "" }
];
fs.writeFileSync(tasksPath, JSON.stringify(sampleTasks, null, 2), "utf8");

const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name) });
  console.log("shot:", name);
}

// 页面内扫描器：返回问题列表
function scannerFn() {
  const issues = [];
  const vw = window.innerWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  if (document.documentElement.scrollWidth > vw + 1) {
    issues.push("[横向溢出] document scrollWidth=" + document.documentElement.scrollWidth + " > viewport " + vw);
  }
  document.querySelectorAll("button, .btn, .filter-chip, select").forEach((el) => {
    if (!visible(el)) return;
    const label = (el.textContent || "").trim().slice(0, 20);
    if (el.scrollWidth > el.clientWidth + 2) {
      issues.push("[控件横裁] <" + el.tagName.toLowerCase() + "> \"" + label + "\" id=" + (el.id || "-") + " class=" + (el.className || "-"));
    }
    if (el.scrollHeight > el.clientHeight + 2) {
      issues.push("[控件纵裁] <" + el.tagName.toLowerCase() + "> \"" + label + "\" id=" + (el.id || "-") + " class=" + (el.className || "-"));
    }
    const fs2 = parseFloat(getComputedStyle(el).fontSize) || 13;
    const r = el.getBoundingClientRect();
    if (r.height > fs2 * 1.6 * 2.2 && label.length <= 6 && label.length > 0) {
      issues.push("[按钮疑似竖排] \"" + label + "\" id=" + (el.id || "-") + " h=" + Math.round(r.height));
    }
  });
  document.querySelectorAll("dialog[open]").forEach((dlg) => {
    const dr = dlg.getBoundingClientRect();
    const actions = dlg.querySelector(".modal-actions");
    if (actions) {
      const ar = actions.getBoundingClientRect();
      if (ar.bottom > dr.bottom + 2 || ar.top >= dr.bottom) {
        issues.push("[弹窗按钮不可见] #" + dlg.id + " modal-actions 在弹窗可视区外");
      }
    }
    const cs = getComputedStyle(dlg);
    if (cs.borderTopLeftRadius !== cs.borderBottomRightRadius || cs.borderTopLeftRadius !== cs.borderTopRightRadius) {
      issues.push("[弹窗圆角不一致] #" + dlg.id + " " + cs.borderRadius);
    }
    const closeBtn = dlg.querySelector(".icon-button");
    if (closeBtn) {
      const cr = closeBtn.getBoundingClientRect();
      const hit = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
      if (hit && !closeBtn.contains(hit) && hit !== closeBtn) {
        issues.push("[关闭按钮被遮挡] #" + dlg.id);
      }
    }
  });
  document.querySelectorAll("th").forEach((th) => {
    if (!visible(th)) return;
    const fs3 = parseFloat(getComputedStyle(th).fontSize) || 12;
    if (th.getBoundingClientRect().height > fs3 * 1.5 * 2.6) {
      issues.push("[表头换行过多] \"" + (th.textContent || "").trim() + "\" h=" + Math.round(th.getBoundingClientRect().height));
    }
  });
  return issues;
}

async function scan(page, label) {
  const issues = await page.evaluate(scannerFn);
  if (issues.length) {
    console.log("--- 扫描[" + label + "] " + issues.length + " 项:");
    for (const i of issues) console.log("   ", i);
  } else {
    console.log("--- 扫描[" + label + "] 无问题");
  }
  return issues;
}

(async () => {
  const app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
  const all = {};
  try {
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (err) => console.log("PAGEERROR:", String(err)));
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(700);

    // 1. 设置弹窗 - 扩展分类（空态 + 添加两行）
    await page.locator("#menu-more-button").click();
    await page.waitForTimeout(200);
    await page.locator("#menu-prefs-button").click();
    await page.waitForTimeout(500);
    await page.locator('[data-settings-category="extension"]').click();
    await page.waitForTimeout(300);
    await page.locator("#add-extension-button").click().catch(() => {});
    await page.waitForTimeout(200);
    await page.locator("#add-extension-button").click().catch(() => {});
    await page.waitForTimeout(300);
    await shot(page, "a01-ext-settings-dialog.png");
    all["ext-settings-1440"] = await scan(page, "设置弹窗-扩展分类 1440");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 2. 标签页弹窗（桌面应用类型，字段最多）
    await page.locator("#add-tab-button").click();
    await page.waitForTimeout(400);
    await page.locator("#tab-type").selectOption("desktop-app").catch(() => {});
    await page.waitForTimeout(300);
    await shot(page, "a02-tab-dialog-desktop.png");
    all["tab-dialog"] = await scan(page, "标签页弹窗(desktop)");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 3. 删除确认弹窗（直接 showModal 检查样式）
    await page.evaluate(() => document.querySelector("#delete-task-dialog").showModal());
    await page.waitForTimeout(300);
    await shot(page, "a03-delete-dialog.png");
    all["delete-dialog"] = await scan(page, "删除确认弹窗");
    await page.evaluate(() => document.querySelector("#delete-task-dialog").close());

    // 4. 结束任务弹窗
    await page.evaluate(() => document.querySelector("#finish-task-dialog").showModal());
    await page.waitForTimeout(300);
    await shot(page, "a04-finish-dialog.png");
    all["finish-dialog"] = await scan(page, "结束任务弹窗");
    await page.evaluate(() => document.querySelector("#finish-task-dialog").close());

    // 5. 文件选择浮层
    await page.evaluate(() => document.querySelector("#file-pick-dialog").showModal());
    await page.waitForTimeout(300);
    await shot(page, "a05-file-pick-dialog.png");
    all["file-pick"] = await scan(page, "文件选择浮层");
    await page.evaluate(() => document.querySelector("#file-pick-dialog").close());

    // 6. 周报中心：从任务生成后看表格与按钮
    await page.locator("#nav-weekly-report").click();
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "从任务生成" }).click().catch((e) => console.log("gen fail:", e.message));
    await page.waitForTimeout(900);
    await shot(page, "a06-weekly-with-rows-1440.png");
    all["weekly-rows-1440"] = await scan(page, "周报(有数据) 1440");

    // 7. 周报 1280x720
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(700);
    await shot(page, "a07-weekly-with-rows-1280.png");
    all["weekly-rows-1280"] = await scan(page, "周报(有数据) 1280");

    // 8. 任务中心 1280
    await page.locator("#nav-task-center").click();
    await page.waitForTimeout(500);
    all["task-center-1280"] = await scan(page, "任务中心 1280");

    // 9. Token 统计 1440 / 1280
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("#nav-tokenbox").click();
    await page.waitForTimeout(700);
    all["tokenbox-1440"] = await scan(page, "Token统计 1440");
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(600);
    await shot(page, "a08-tokenbox-1280.png");
    all["tokenbox-1280"] = await scan(page, "Token统计 1280");

    // 10. 任务舱（尝试展开）
    await page.locator("#nav-task-center").click();
    await page.waitForTimeout(400);
    const railVisible = await page.locator("#rail-handle").isVisible().catch(() => false);
    console.log("rail-handle visible:", railVisible);
    if (railVisible) {
      await page.locator("#rail-handle").click().catch(() => {});
      await page.waitForTimeout(500);
      await shot(page, "a09-task-rail.png");
      all["rail"] = await scan(page, "任务舱");
    }

    // 11. 偏好弹窗在 night 主题下（对比度）
    await page.evaluate(() => { document.body.dataset.theme = "night"; });
    await page.locator("#menu-more-button").click();
    await page.waitForTimeout(200);
    await page.locator("#menu-prefs-button").click();
    await page.waitForTimeout(400);
    await shot(page, "a10-prefs-night.png");
    all["prefs-night"] = await scan(page, "偏好弹窗 night");
    await page.keyboard.press("Escape");
    await page.evaluate(() => { document.body.dataset.theme = "sky"; });

    console.log("DONE. shots at:", SHOTS);
  } finally {
    await app.close().catch(() => {});
  }
})().catch((e) => { console.error(e); process.exit(1); });
