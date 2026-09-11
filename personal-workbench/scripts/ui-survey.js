// UI 现状勘察脚本（一次性，不提交）：隔离环境启动应用并截取多主题/多尺寸界面图
const path = require("path");
const fs = require("fs");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("../tests/e2e-isolation");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "temp", "ui-shots");
fs.mkdirSync(SHOTS, { recursive: true });

const tasksPath = isolateWeeklyTasks("ui-survey");

const sampleTasks = [
  {
    id: "sv-task-1", school: "晨光实验小学", course: "语文", taskType: "capability-setup",
    quantity: 2, status: "pending", dueDate: "2026-08-02", completedAt: "", sortKey: 0,
    archived: false, subtasks: [{ index: 1, status: "pending" }, { index: 2, status: "pending" }],
    step: "prepare", taskFolder: "", chatLogPath: "", reportPath: "",
    owner: "李老师", note: "家长会前完成搭建"
  },
  {
    id: "sv-task-2", school: "星河中学", course: "数学", taskType: "capability-setup",
    quantity: 1, status: "pending", dueDate: "2026-07-30", completedAt: "", sortKey: 1,
    archived: false, subtasks: [{ index: 1, status: "pending" }],
    step: "prepare", taskFolder: "", chatLogPath: "", reportPath: ""
  },
  {
    id: "sv-task-3", school: "云帆外国语学校", course: "英语", taskType: "capability-setup",
    quantity: 3, status: "paused", dueDate: "2026-08-02", completedAt: "", sortKey: 2,
    archived: false, subtasks: [{ index: 1, status: "done" }, { index: 2, status: "pending" }, { index: 3, status: "pending" }],
    step: "testing", taskFolder: "", chatLogPath: "", reportPath: "", owner: "王老师"
  },
  {
    id: "sv-task-4", school: "青山职业技术学校", course: "信息技术", taskType: "capability-setup",
    quantity: 1, status: "unsubmitted", dueDate: "2026-07-29", completedAt: "", sortKey: 3,
    archived: false, subtasks: [{ index: 1, status: "done" }],
    step: "done", taskFolder: "", chatLogPath: "", reportPath: ""
  },
  {
    id: "sv-task-5", school: "南湖小学", course: "科学", taskType: "capability-setup",
    quantity: 1, status: "completed", dueDate: "2026-07-28", completedAt: "2026-07-27T10:00:00.000Z", sortKey: 4,
    archived: false, subtasks: [{ index: 1, status: "done" }],
    step: "done", taskFolder: "", chatLogPath: "", reportPath: ""
  },
  {
    id: "sv-task-6", school: "北辰双语实验中学", course: "物理（竞赛班）", taskType: "capability-setup",
    quantity: 2, status: "completed", dueDate: "2026-07-28", completedAt: "2026-07-28T02:30:00.000Z", sortKey: 5,
    archived: false, subtasks: [{ index: 1, status: "done" }, { index: 2, status: "done" }],
    step: "done", taskFolder: "", chatLogPath: "", reportPath: ""
  },
  {
    id: "sv-task-7", school: "临江国际学校", course: "综合实践", taskType: "capability-setup",
    quantity: 1, status: "pending", dueDate: "2026-08-02", completedAt: "", sortKey: 6,
    archived: false, subtasks: [{ index: 1, status: "pending" }],
    step: "prepare", taskFolder: "", chatLogPath: "", reportPath: "",
    note: "需要同时准备中英文双语版本的卡片，提示词要覆盖低年级和高年级两个学段，注意开场白长度不要超过平台限制的字符数"
  },
  {
    id: "sv-task-8", school: "旧校区", course: "历史", taskType: "capability-setup",
    quantity: 1, status: "pending", dueDate: "2026-08-02", completedAt: "", sortKey: 7,
    archived: true, subtasks: [{ index: 1, status: "pending" }],
    step: "prepare", taskFolder: "", chatLogPath: "", reportPath: ""
  }
];
fs.writeFileSync(tasksPath, JSON.stringify(sampleTasks, null, 2), "utf8");

const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name) });
  console.log("shot:", name);
}

(async () => {
  const app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
  try {
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (err) => console.log("PAGEERROR:", String(err)));
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2000);

    // 基准 1440x900 / sky
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(800);
    await shot(page, "01-task-center-sky-1440x900.png");

    // 任务表单 dialog
    await page.locator("#btn-add-new-task").click().catch((e) => console.log("add dialog fail:", e.message));
    await page.waitForTimeout(500);
    await shot(page, "02-task-dialog.png");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 工作台偏好 dialog（菜单 -> 偏好）
    await page.locator("#menu-more-button").click().catch((e) => console.log("menu fail:", e.message));
    await page.waitForTimeout(300);
    await page.locator("#menu-prefs-button").click().catch((e) => console.log("prefs fail:", e.message));
    await page.waitForTimeout(500);
    await shot(page, "03-prefs-dialog.png");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 周报中心
    await page.locator("#nav-weekly-report").click().catch((e) => console.log("weekly fail:", e.message));
    await page.waitForTimeout(900);
    await shot(page, "04-weekly-report-1440x900.png");

    // Token 统计
    await page.locator("#nav-tokenbox").click().catch((e) => console.log("tokenbox fail:", e.message));
    await page.waitForTimeout(900);
    await shot(page, "05-tokenbox-1440x900.png");

    // 作业批阅方差
    await page.locator("#nav-homework-variance").click().catch((e) => console.log("homework fail:", e.message));
    await page.waitForTimeout(900);
    await shot(page, "06-homework-variance-1440x900.png");

    // 回到任务中心，切换主题
    await page.locator("#nav-task-center").click().catch(() => {});
    await page.waitForTimeout(500);
    await page.evaluate(() => { document.body.dataset.theme = "morning"; });
    await page.waitForTimeout(500);
    await shot(page, "07-task-center-morning.png");
    await page.evaluate(() => { document.body.dataset.theme = "night"; });
    await page.waitForTimeout(500);
    await shot(page, "08-task-center-night.png");
    await page.evaluate(() => { document.body.dataset.theme = "sky"; });
    await page.waitForTimeout(400);

    // 周报在 night 主题下的可读性
    await page.locator("#nav-weekly-report").click().catch(() => {});
    await page.evaluate(() => { document.body.dataset.theme = "night"; });
    await page.waitForTimeout(500);
    await shot(page, "09-weekly-report-night.png");
    await page.evaluate(() => { document.body.dataset.theme = "sky"; });
    await page.locator("#nav-task-center").click().catch(() => {});
    await page.waitForTimeout(400);

    // 多尺寸验收
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(800);
    await shot(page, "10-task-center-1280x720.png");
    await page.locator("#nav-weekly-report").click().catch(() => {});
    await page.waitForTimeout(600);
    await shot(page, "11-weekly-report-1280x720.png");
    await page.locator("#nav-task-center").click().catch(() => {});
    await page.waitForTimeout(400);

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForTimeout(800);
    await shot(page, "12-task-center-1920x1080.png");

    await page.setViewportSize({ width: 1080, height: 700 });
    await page.waitForTimeout(800);
    await shot(page, "13-task-center-narrow-1080x700.png");

    // 窄窗口 + 偏好弹窗（检查圆角与滚动）
    await page.locator("#menu-more-button").click().catch(() => {});
    await page.waitForTimeout(200);
    await page.locator("#menu-prefs-button").click().catch(() => {});
    await page.waitForTimeout(500);
    await shot(page, "14-prefs-dialog-narrow.png");
    await page.keyboard.press("Escape");

    console.log("DONE. shots at:", SHOTS);
  } finally {
    await app.close().catch(() => {});
  }
})().catch((e) => { console.error(e); process.exit(1); });
