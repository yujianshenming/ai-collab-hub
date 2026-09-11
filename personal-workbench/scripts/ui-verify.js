// 本轮改动验收脚本（一次性，不提交）：sakura 主题 + 弹窗修复 + 周报/Token/图标验证
const path = require("path");
const fs = require("fs");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("../tests/e2e-isolation");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "temp", "ui-verify");
fs.mkdirSync(SHOTS, { recursive: true });

const tasksPath = isolateWeeklyTasks("ui-verify");
const sampleTasks = [
  { id: "v-t1", school: "晨光实验小学", course: "语文", taskType: "capability-setup", quantity: 2, status: "pending", dueDate: "2026-08-02", completedAt: "", sortKey: 0, archived: false, subtasks: [{ index: 1, status: "pending" }, { index: 2, status: "pending" }], step: "prepare", taskFolder: "", chatLogPath: "", reportPath: "", owner: "李老师", note: "家长会前完成" },
  { id: "v-t2", school: "云帆外国语学校", course: "英语", taskType: "capability-setup", quantity: 3, status: "paused", dueDate: "2026-08-02", completedAt: "", sortKey: 2, archived: false, subtasks: [{ index: 1, status: "done" }, { index: 2, status: "pending" }, { index: 3, status: "pending" }], step: "testing", taskFolder: "", chatLogPath: "", reportPath: "", owner: "王老师" },
  { id: "v-t3", school: "南湖小学", course: "科学", taskType: "capability-setup", quantity: 1, status: "completed", dueDate: "2026-07-28", completedAt: "2026-07-27T10:00:00.000Z", sortKey: 4, archived: false, subtasks: [{ index: 1, status: "done" }], step: "done", taskFolder: "", chatLogPath: "", reportPath: "" }
];
fs.writeFileSync(tasksPath, JSON.stringify(sampleTasks, null, 2), "utf8");

const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? "  [PASS] " : "  [FAIL] ") + name + (detail ? " - " + detail : ""));
  if (!ok) failures += 1;
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name) });
  console.log("shot:", name);
}

function scannerFn() {
  const issues = [];
  const vw = window.innerWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  if (document.documentElement.scrollWidth > vw + 1) {
    issues.push("[横向溢出] scrollWidth=" + document.documentElement.scrollWidth + " > " + vw);
  }
  document.querySelectorAll("button, .btn, .filter-chip, select").forEach((el) => {
    if (!visible(el)) return;
    const label = (el.textContent || "").trim().slice(0, 20);
    if (el.scrollWidth > el.clientWidth + 2) issues.push("[控件横裁] \"" + label + "\" id=" + (el.id || "-"));
    if (el.scrollHeight > el.clientHeight + 2) issues.push("[控件纵裁] \"" + label + "\" id=" + (el.id || "-"));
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
        issues.push("[弹窗按钮不可见] #" + dlg.id);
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
  check("扫描[" + label + "] 无显示问题", issues.length === 0, issues.join(" | "));
  return issues;
}

(async () => {
  const app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
  try {
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (err) => { console.log("PAGEERROR:", String(err)); failures += 1; });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2000);

    // ===== 1. sakura 默认主题 =====
    const theme = await page.evaluate(() => document.body.dataset.theme);
    check("默认主题为 sakura", theme === "sakura", "actual=" + theme);

    // ===== 2. 侧边栏标签图标为 SVG/favicon 而非首字母 =====
    const iconInfo = await page.evaluate(() => {
      const icons = [...document.querySelectorAll(".tab-icon")];
      return {
        total: icons.length,
        svg: icons.filter((el) => el.querySelector("svg")).length,
        favicon: icons.filter((el) => el.querySelector("img.tab-favicon")).length,
        letters: icons.filter((el) => !el.querySelector("svg") && !el.querySelector("img") && (el.textContent || "").trim()).length
      };
    });
    check("标签图标全部为 SVG/favicon（无字母块）", iconInfo.total > 0 && iconInfo.letters === 0, JSON.stringify(iconInfo));

    // ===== 3. 任务中心多尺寸扫描 + 截图（sakura） =====
    for (const [w, h] of [[1440, 900], [1280, 720], [1920, 1080], [1080, 700]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(600);
      await shot(page, `v-task-center-sakura-${w}x${h}.png`);
      await scan(page, `任务中心 sakura ${w}x${h}`);
    }

    // ===== 4. 偏好弹窗：sakura 与 night，检查 input 对比度 + 按钮可见 =====
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(500);
    for (const t of ["sakura", "night"]) {
      await page.evaluate((th) => { document.body.dataset.theme = th; }, t);
      await page.locator("#menu-more-button").click();
      await page.waitForTimeout(200);
      await page.locator("#menu-prefs-button").click();
      await page.waitForTimeout(500);
      const contrast = await page.evaluate(() => {
        const input = document.querySelector("#prefs-dialog input[type='text'], #prefs-dialog input[type='number']");
        if (!input) return null;
        const s = getComputedStyle(input);
        return { bg: s.backgroundColor, color: s.color };
      });
      check(`偏好弹窗 input 背景非硬编码白 (${t})`, contrast && contrast.bg !== "rgb(248, 250, 252)", JSON.stringify(contrast));
      // 滚动到底验证 sticky 按钮
      await page.evaluate(() => {
        const form = document.querySelector("#prefs-dialog form");
        if (form) form.scrollTop = form.scrollHeight;
      });
      await page.waitForTimeout(300);
      const actionsVisible = await page.evaluate(() => {
        const dlg = document.querySelector("#prefs-dialog");
        const actions = dlg && dlg.querySelector(".modal-actions");
        if (!actions) return false;
        const ar = actions.getBoundingClientRect();
        const dr = dlg.getBoundingClientRect();
        return ar.bottom <= dr.bottom + 2 && ar.top < dr.bottom;
      });
      check(`偏好弹窗底部按钮可见 (${t})`, actionsVisible);
      await shot(page, `v-prefs-${t}-1280.png`);
      await scan(page, `偏好弹窗 ${t} 1280`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
    await page.evaluate(() => { document.body.dataset.theme = "sakura"; });

    // ===== 5. 其余弹窗（night 下检查对比度 + sticky） =====
    await page.evaluate(() => { document.body.dataset.theme = "night"; });
    await page.locator("#add-tab-button").click();
    await page.waitForTimeout(400);
    await page.locator("#tab-type").selectOption("desktop-app").catch(() => {});
    await page.waitForTimeout(300);
    await shot(page, "v-tab-dialog-night.png");
    await scan(page, "标签页弹窗 night");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector("#file-pick-dialog").showModal());
    await page.waitForTimeout(300);
    await shot(page, "v-file-pick-night.png");
    await scan(page, "文件选择浮层 night");
    await page.evaluate(() => document.querySelector("#file-pick-dialog").close());
    await page.evaluate(() => { document.body.dataset.theme = "sakura"; });

    // ===== 6. 周报：生成数据后 1440/1280 =====
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("#nav-weekly-report").click();
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "从任务生成" }).click().catch((e) => console.log("gen fail:", e.message));
    await page.waitForTimeout(900);
    await shot(page, "v-weekly-sakura-1440.png");
    await scan(page, "周报 sakura 1440");
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(700);
    await shot(page, "v-weekly-sakura-1280.png");
    await scan(page, "周报 sakura 1280");
    // 周次输入框宽度
    const weekInput = await page.evaluate(() => {
      const el = document.querySelector("#report-period-input");
      return el ? Math.round(el.getBoundingClientRect().width) : null;
    });
    check("周次输入框宽度足够 (>=120px)", weekInput === null || weekInput >= 120, "width=" + weekInput);

    // ===== 7. Token 统计 1280：按钮不裁切 =====
    await page.locator("#nav-tokenbox").click();
    await page.waitForTimeout(700);
    await shot(page, "v-tokenbox-sakura-1280.png");
    await scan(page, "Token统计 sakura 1280");

    // ===== 8. 作业批阅空态 =====
    await page.locator("#nav-homework-variance").click().catch(() => {});
    await page.waitForTimeout(1200);
    const emptyState = await page.evaluate(() => {
      const el = document.querySelector("#homework-variance-empty");
      if (!el) return { exists: false };
      const frame = document.querySelector("#homework-variance-frame, .homework-variance-frame webview, .homework-variance-frame");
      return { exists: true, hidden: el.hidden, frameExists: !!frame };
    });
    check("作业批阅空态元素存在", emptyState.exists, JSON.stringify(emptyState));
    await shot(page, "v-homework-sakura-1280.png");

    console.log("\n===== UI 验收结果 =====");
    console.log("failures =", failures);
    console.log("shots at:", SHOTS);
  } finally {
    await app.close().catch(() => {});
  }
  process.exit(failures > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
