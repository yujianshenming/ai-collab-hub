// 品牌小猫 + 贴纸图标验证（一次性，不提交）
const path = require("path");
const fs = require("fs");
const { _electron: electron } = require("playwright-core");
const { isolateWeeklyTasks } = require("../tests/e2e-isolation");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "temp", "ui-verify");
fs.mkdirSync(SHOTS, { recursive: true });
isolateWeeklyTasks("brand-verify");

const electronPath = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? "  [PASS] " : "  [FAIL] ") + name + (detail ? " - " + detail : ""));
  if (!ok) failures += 1;
}

(async () => {
  const app = await electron.launch({ executablePath: electronPath, args: ["."], cwd: ROOT });
  try {
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (err) => { console.log("PAGEERROR:", String(err)); failures += 1; });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(1500);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 模拟用户的多标签场景：4 个网页标签
    await page.evaluate(() => {
      localStorage.setItem("personal_workbench_tabs", JSON.stringify([
        { id: "tab-a", name: "公司主页", type: "web", url: "https://example.com" },
        { id: "tab-b", name: "评估", type: "web", url: "https://example.org" },
        { id: "tab-c", name: "豆包", type: "web", url: "https://doubao.com" },
        { id: "tab-d", name: "chatgpt", type: "web", url: "https://chatgpt.com" }
      ]));
    });
    await page.reload();
    await page.waitForTimeout(2000);

    const brand = await page.evaluate(() => {
      const img = document.querySelector("#brand-logo");
      return img ? { src: img.getAttribute("src"), loaded: img.naturalWidth > 0, w: img.naturalWidth } : null;
    });
    check("品牌小猫图片加载成功", brand && brand.loaded, JSON.stringify(brand));

    const icons = await page.evaluate(() => {
      return [...document.querySelectorAll(".tab-item .tab-icon")].map((el) => {
        const img = el.querySelector("img");
        return {
          name: el.parentElement.textContent.trim().slice(0, 10),
          img: img ? img.getAttribute("src") : null,
          loaded: img ? img.naturalWidth > 0 : false
        };
      });
    });
    console.log("tab icons:", JSON.stringify(icons, null, 2));
    const stickers = icons.filter((i) => i.img && i.img.includes("assets/icons/"));
    check("网页标签使用贴纸图标", stickers.length > 0 && stickers.every((i) => i.loaded));
    const distinct = new Set(stickers.map((i) => i.img));
    check("贴纸图标有轮换（不止一种）", distinct.size >= 2, [...distinct].join(", "));

    await page.screenshot({ path: path.join(SHOTS, "v-brand-and-stickers.png") });
    console.log("shot: v-brand-and-stickers.png");
    console.log("failures =", failures);
  } finally {
    await app.close().catch(() => {});
  }
  process.exit(failures > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
