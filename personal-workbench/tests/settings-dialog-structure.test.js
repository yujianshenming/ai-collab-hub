// 设置弹窗结构回归（2026-10-19 合并入口 + 分类化）
// 用途：锁住「左侧分类 + 右侧内容」的结构契约，防止后续改动把两个入口改回去、
//       把扩展表单嵌进偏好表单，或漏掉某个分类的 pane。
// 只做静态源码分析，不启动应用。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const indexSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const rendererSrc = fs.readFileSync(path.join(ROOT, "renderer.js"), "utf8");
const mainSrc = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");

// 七个分类必须一一对应：导航项 ↔ 内容面板
const CATEGORIES = ["appearance", "ai", "report", "task", "image", "extension", "advanced"];

test("设置只有一个菜单入口，旧的扩展设置入口已移除", () => {
  const prefsEntry = indexSrc.match(/<button id="menu-prefs-button"[^>]*>([^<]*)<\/button>/);
  assert.ok(prefsEntry, "菜单里必须存在 #menu-prefs-button");
  assert.equal(prefsEntry[1], "设置", "合并后的入口名称应为「设置」");
  assert.ok(!indexSrc.includes('id="menu-settings-button"'), "旧的「扩展设置」入口必须已移除");
  assert.ok(!rendererSrc.includes("menuSettingsButton"), "renderer 不应再引用已删除的入口");
});

test("旧的扩展设置弹窗已并入设置弹窗", () => {
  assert.ok(!indexSrc.includes('id="settings-dialog"'), "#settings-dialog 必须已被合并移除");
  assert.ok(!rendererSrc.includes("settingsDialog"), "renderer 不应再引用 #settings-dialog");
  // #prefs-dialog 是 E2E 依赖的稳定 id，合并后必须保留
  assert.ok(indexSrc.includes('<dialog id="prefs-dialog"'), "合并后的弹窗必须仍是 #prefs-dialog");
});

test("每个分类都有导航项和对应的内容面板", () => {
  for (const category of CATEGORIES) {
    assert.ok(
      indexSrc.includes(`data-settings-category="${category}"`),
      `分类 ${category} 缺少左侧导航项`
    );
    assert.ok(
      indexSrc.includes(`data-settings-pane="${category}"`),
      `分类 ${category} 缺少右侧内容面板`
    );
  }
  const navCount = (indexSrc.match(/data-settings-category="/g) || []).length;
  const paneCount = (indexSrc.match(/data-settings-pane="/g) || []).length;
  assert.equal(navCount, CATEGORIES.length, "导航项数量应与分类数一致");
  assert.equal(paneCount, CATEGORIES.length, "内容面板数量应与分类数一致");
});

test("两个表单保持同级，不得嵌套（HTML 禁止 form 嵌套）", () => {
  const prefsStart = indexSrc.indexOf('<form id="prefs-form"');
  const prefsEnd = indexSrc.indexOf("</form>", prefsStart);
  const settingsStart = indexSrc.indexOf('<form id="settings-form"');
  assert.ok(prefsStart > -1 && settingsStart > -1, "两个表单都必须存在");
  assert.ok(settingsStart > prefsEnd, "#settings-form 必须在 #prefs-form 闭合之后，不能嵌套其中");
});

test("扩展分类保留自己的提交按钮，语义与偏好保存区分开", () => {
  const settingsForm = indexSrc.slice(
    indexSrc.indexOf('<form id="settings-form"'),
    indexSrc.indexOf("</form>", indexSrc.indexOf('<form id="settings-form"'))
  );
  assert.ok(settingsForm.includes("保存并加载扩展"), "扩展表单必须保留「保存并加载扩展」按钮");
  assert.ok(settingsForm.includes('data-settings-pane="extension"'), "扩展面板应在扩展表单内");
});

test("重复打开设置不会对已打开的 dialog 再次 showModal", () => {
  assert.ok(
    /if \(!elements\.prefsDialog\.open\) elements\.prefsDialog\.showModal\(\);/.test(rendererSrc),
    "openSettings 必须先判断 dialog.open，否则重复打开会抛 InvalidStateError"
  );
  const showModalCalls = (rendererSrc.match(/prefsDialog\.showModal\(\)/g) || []).length;
  assert.equal(showModalCalls, 1, "设置弹窗应只有一条打开路径");
});

test("英文眉标和内部代号已从设置界面移除", () => {
  assert.ok(!indexSrc.includes("Preferences</span>"), "不应再有 Preferences 眉标");
  assert.ok(!indexSrc.includes("Chrome Extensions"), "不应再有 Chrome Extensions 眉标");
  assert.ok(!indexSrc.includes("V3.4 预研"), "不应再向用户暴露内部代号");
});

test("原生菜单项与应用内名称一致", () => {
  assert.ok(mainSrc.includes('label: "设置"'), "原生菜单应使用「设置」");
  assert.ok(!mainSrc.includes('label: "扩展设置"'), "原生菜单不应再叫「扩展设置」");
});

test("裁切像素改为 JS 校验：隐藏面板里的 required 会静默阻断提交", () => {
  const cropInput = indexSrc.match(/<input id="pref-crop-pixels"[^>]*>/);
  assert.ok(cropInput, "裁切像素输入框必须存在");
  assert.ok(!cropInput[0].includes("required"), "不可见控件上的 required 会让表单静默提交失败");
  assert.ok(
    rendererSrc.includes('showSettingsCategory("image")'),
    "校验失败时必须把用户切回「图片处理」分类，否则看不到错误原因"
  );
});

test("设置弹窗关闭后不得残留在页面上", () => {
  const styleSrc = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");
  const base = styleSrc.match(/^\.settings-modal \{[^}]*\}/m);
  assert.ok(base, ".settings-modal 基础规则必须存在");
  // 无条件的 display:flex 会盖掉 dialog:not([open]) 的 display:none，
  // 关闭后的弹窗仍铺在页面上，挡住所有点击
  assert.ok(!/display:\s*flex/.test(base[0]), ".settings-modal 基础规则不得无条件 display:flex");
  assert.ok(
    /\.settings-modal\[open\] \{[^}]*display:\s*flex/.test(styleSrc),
    "flex 布局必须限定在 [open] 状态"
  );
});

test("保存扩展不得关闭整个设置弹窗（会丢掉其他分类未保存的修改）", () => {
  const formStart = rendererSrc.indexOf('document.querySelector("#settings-form").addEventListener("submit"');
  assert.ok(formStart > -1, "扩展表单提交处理器必须存在");
  const formEnd = rendererSrc.indexOf('document.querySelector("#refresh-extensions-button")', formStart);
  const handler = rendererSrc.slice(formStart, formEnd);
  // 合并弹窗后两个 form 共用一个 dialog：扩展保存若关掉 dialog，
  // 用户在「外观」「AI 模型」里改了还没保存的内容会被静默丢弃
  assert.ok(
    !/prefsDialog\.close\(\)/.test(handler),
    "扩展保存必须留在弹窗内，不得关闭共用的设置弹窗"
  );
});

// ---- 设置分类导航的键盘语义（WAI-ARIA tablist 惯例）----
// 用途：锁住 tablist/tab/tabpanel 角色、roving tabindex 和方向键处理，
//       防止后续改动把导航退回成「只能点击」的一排普通按钮。

// 左侧导航的标记片段：断言都限定在这一段里，避免误伤弹窗其他部分
function readSettingsNav() {
  const start = indexSrc.indexOf('<nav class="settings-nav"');
  assert.ok(start > -1, "左侧分类导航必须存在");
  const end = indexSrc.indexOf("</nav>", start);
  assert.ok(end > start, "分类导航必须正常闭合");
  return indexSrc.slice(start, end);
}

test("分类导航具备完整的 tablist / tab / tabpanel 角色", () => {
  const nav = readSettingsNav();
  assert.match(nav, /<nav class="settings-nav"[^>]*role="tablist"/, "导航容器必须是 role=tablist");
  assert.match(nav, /<nav class="settings-nav"[^>]*aria-orientation="vertical"/, "纵向导航必须声明 aria-orientation");
  const tabCount = (nav.match(/role="tab"/g) || []).length;
  assert.equal(tabCount, CATEGORIES.length, "每个导航项都必须是 role=tab");
  // tabpanel 在两个 form 里分散着，所以在整份文档里数
  const panelCount = (indexSrc.match(/role="tabpanel"/g) || []).length;
  assert.equal(panelCount, CATEGORIES.length, "每个内容面板都必须是 role=tabpanel");
});

test("tab 与 pane 通过 aria-controls / aria-labelledby 双向关联", () => {
  const nav = readSettingsNav();
  for (const category of CATEGORIES) {
    const tab = nav.match(new RegExp(`<button[^>]*data-settings-category="${category}"[^>]*>`));
    assert.ok(tab, `分类 ${category} 的导航项必须存在`);
    const tabId = tab[0].match(/id="([^"]+)"/);
    assert.ok(tabId, `分类 ${category} 的 tab 必须有 id，否则 pane 无法 aria-labelledby 指回来`);
    const controls = tab[0].match(/aria-controls="([^"]+)"/);
    assert.ok(controls, `分类 ${category} 的 tab 必须 aria-controls 指向自己的 pane`);
    // aria-controls 指向的 id 必须真实存在，且就是对应分类的 pane
    const pane = indexSrc.match(new RegExp(`<section[^>]*data-settings-pane="${category}"[^>]*>`));
    assert.ok(pane, `分类 ${category} 的内容面板必须存在`);
    assert.ok(
      pane[0].includes(`id="${controls[1]}"`),
      `分类 ${category} 的 aria-controls="${controls[1]}" 必须落在自己的 pane 上`
    );
    assert.ok(
      pane[0].includes(`aria-labelledby="${tabId[1]}"`),
      `分类 ${category} 的 pane 必须 aria-labelledby 指回自己的 tab`
    );
  }
});

test("aria-selected 与 active 类同步，初始只有一个选中项", () => {
  const nav = readSettingsNav();
  const selectedTrue = (nav.match(/aria-selected="true"/g) || []).length;
  const selectedFalse = (nav.match(/aria-selected="false"/g) || []).length;
  assert.equal(selectedTrue, 1, "初始应只有一个 aria-selected=true");
  assert.equal(selectedFalse, CATEGORIES.length - 1, "其余导航项必须显式 aria-selected=false");
  // 视觉态（.active）和无障碍态（aria-selected）必须落在同一项上
  const activeItem = nav.match(/<button class="settings-nav-item active"[^>]*>/);
  assert.ok(activeItem, "初始选中项必须保留 .active 类，否则外观会变");
  assert.ok(activeItem[0].includes('aria-selected="true"'), ".active 项必须同时是 aria-selected=true");
  // 切换时两者必须一起更新，否则屏幕阅读器读到的状态和看到的不一致
  const switcher = rendererSrc.slice(
    rendererSrc.indexOf("function showSettingsCategory(category)"),
    rendererSrc.indexOf("async function loadExtensionsIntoSettings()")
  );
  assert.ok(switcher.includes("aria-selected"), "showSettingsCategory 必须同步 aria-selected");
  assert.ok(/classList\.toggle\("active"/.test(switcher), "showSettingsCategory 必须仍然同步 .active 类");
});

test("roving tabindex：导航里只有选中项能被 Tab 聚焦", () => {
  const nav = readSettingsNav();
  const focusable = (nav.match(/tabindex="0"/g) || []).length;
  const skipped = (nav.match(/tabindex="-1"/g) || []).length;
  assert.equal(focusable, 1, "只有当前选中项可以 tabindex=0");
  assert.equal(skipped, CATEGORIES.length - 1, "其余导航项必须 tabindex=-1，让 Tab 一次跳过整个导航");
  // 切换分类后 tabindex 必须跟着走，否则 Tab 会聚焦到未选中的旧项
  const switcher = rendererSrc.slice(
    rendererSrc.indexOf("function showSettingsCategory(category)"),
    rendererSrc.indexOf("async function loadExtensionsIntoSettings()")
  );
  assert.ok(/tabIndex = isActive \? 0 : -1/.test(switcher), "showSettingsCategory 必须同步 roving tabindex");
});

test("方向键与 Home / End 在分类间移动并切换", () => {
  assert.ok(
    /\.settings-nav"\)[\s\S]{0,400}?addEventListener\("keydown"/.test(rendererSrc)
      || /settingsNav\??\.addEventListener\("keydown"/.test(rendererSrc),
    "分类导航必须绑定 keydown，否则方向键不起作用"
  );
  const handlerStart = rendererSrc.indexOf('settingsNav?.addEventListener("keydown"');
  assert.ok(handlerStart > -1, "键盘处理必须挂在分类导航容器上（事件委托），而不是逐个按钮");
  const handler = rendererSrc.slice(handlerStart, rendererSrc.indexOf("\r\n});", handlerStart));
  for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]) {
    assert.ok(handler.includes(key) || rendererSrc.includes(`${key}:`), `必须处理 ${key} 键`);
  }
  assert.ok(handler.includes("showSettingsCategory"), "方向键移动时必须同时切换分类内容");
  assert.ok(/\.focus\(\)/.test(handler), "方向键移动后必须把焦点移到新分类上");
  assert.ok(handler.includes("preventDefault"), "必须阻止方向键滚动页面的默认行为");
});
