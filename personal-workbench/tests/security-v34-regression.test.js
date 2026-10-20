// V3.4 安全四项 + 三个修复回归（测试工程师）—— 回归清单 §6 + 附表 V3.4 三修复
// 纯静态/逻辑层校验，不启动应用：
//   安全四项：composedPath 外点关闭、token 注入白名单、静态服务路径穿越、temp/tasks 防穿越 + HTTP 鉴权
//   V3.4 三修复：分类折叠尾部重激活不自动展开、测试残留标签过滤、托盘悬停抖动 CSS 修复
// 跑法：node --test tests/security-v34-regression.test.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const mainSrc = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
const safePathsSrc = fs.readFileSync(path.join(ROOT, "safe-paths.js"), "utf8");
const rendererSrc = fs.readFileSync(path.join(ROOT, "renderer.js"), "utf8");
const styleSrc = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");

// ============ 安全①：temp/tasks 防穿越（resolveTaskPath 逻辑复刻） ============
// 复刻 main.js resolveTaskPath 的判定，固定 tasksRoot 后跑攻击向量，验证拒绝/放行口径
function makeResolveTaskPath(tasksRoot) {
  return (candidate) => {
    const target = path.resolve(String(candidate || ""));
    if (target !== tasksRoot && !target.startsWith(`${tasksRoot}${path.sep}`)) return null;
    return target;
  };
}

test("安全① temp/tasks 防穿越：合法子路径放行，越界路径拒绝", () => {
  const tasksRoot = path.resolve("C:/wb/temp/tasks");
  const resolve = makeResolveTaskPath(tasksRoot);

  // 合法：根本身、子文件夹、子文件
  assert.equal(resolve(tasksRoot), tasksRoot);
  assert.equal(resolve(path.join(tasksRoot, "t1_school")), path.join(tasksRoot, "t1_school"));
  assert.equal(resolve(path.join(tasksRoot, "t1", "dialogue.json")), path.join(tasksRoot, "t1", "dialogue.json"));

  // 越界：系统目录、.. 穿越、同名前缀目录（tasks-secret）
  assert.equal(resolve("C:/Windows"), null);
  assert.equal(resolve("C:/Windows/System32/cmd.exe"), null);
  assert.equal(resolve(path.join(tasksRoot, "..", "..", "secret.txt")), null);
  assert.equal(resolve("C:/wb/temp/tasks-secret/x"), null, "同名前缀目录必须拒绝（依赖 path.sep 边界）");
  assert.equal(resolve("C:/wb/temp/tasksX"), null);
});

test("安全① resolveTaskPath 与 cleanupTaskFolder 在 main.js 中真实存在且根目录不可清理", () => {
  assert.match(mainSrc, /function resolveTaskPath\(candidate\)/);
  // 所有任务文件 IPC 都经过 resolveTaskPath
  for (const ch of ["tasks:open-folder", "tasks:list-folder", "tasks:list-files", "tasks:file-action", "tasks:crop-image", "tasks:cleanup-folder"]) {
    assert.ok(mainSrc.includes(ch), `缺少通道 ${ch}`);
  }
  // cleanupTaskFolder 拒绝删除 tasks 根
  assert.match(mainSrc, /if \(!target \|\| target === path\.resolve\(downloadRoot, "tasks"\)\) return false/);
});

// ============ 安全②：静态服务路径穿越（local-apps base 边界复刻） ============
function makeStaticGuard(baseDir) {
  return (relPath) => {
    const resolvedBase = path.resolve(baseDir);
    // Windows 反斜杠在 POSIX 上不是路径分隔符；测试向量先归一化，避免 Linux CI 假阴性。
    // 生产路径在 Windows 宿主由 path.resolve 原生处理反斜杠。
    const normalizedRel = String(relPath || "").replace(/\\/g, "/");
    const targetPath = path.resolve(resolvedBase, normalizedRel);
    const baseWithSep = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
    return targetPath !== resolvedBase && !targetPath.startsWith(baseWithSep) ? "403" : "ok";
  };
}

test("安全② 静态服务路径穿越：..%2F 解码后越界与同名前缀目录一律 403", () => {
  const guard = makeStaticGuard("C:/X");
  assert.equal(guard("index.html"), "ok");
  assert.equal(guard("sub/app.js"), "ok");
  // ..%2F..%2F 解码后即 ../../，越界
  assert.equal(guard("../../etc/passwd"), "403");
  assert.equal(guard("..\\..\\windows"), "403");
  // base=C:\X，请求解析到 C:\X-secret —— 同名前缀目录必须 403
  assert.equal(guard("../X-secret/leak.txt"), "403");
});

test("安全② serveFile 与 local-apps 边界判定在 main.js 真实存在", () => {
  assert.match(mainSrc, /function serveFile\(res, filePath\)/);
  assert.match(mainSrc, /targetPath !== resolvedBase && !targetPath\.startsWith\(baseWithSep\)/);
  assert.match(mainSrc, /sendJson\(res, 403, \{ error: "Access denied" \}\)/);
  // 路径包含判定统一走 safe-paths.resolveContained（主进程唯一路径边界事实源），
  // 不再在 main.js 内自带第二份 realpath 实现（那份两个 realpathSync 都没有
  // try/catch，baseDir 被删时会抛 ENOENT，导致已批准上传被静默拒绝）。
  assert.match(mainSrc, /const \{ resolveContained \} = require\("\.\/safe-paths"\)/);
  assert.match(mainSrc, /resolveContained\(resolvedBase, targetPath\)/);
  assert.doesNotMatch(mainSrc, /function resolveContainedRealPath\(/);
  assert.match(safePathsSrc, /fs\.realpathSync\(raw\)/);
});

// ============ 安全③：本地 HTTP API 鉴权（401） ============
test("安全③ 七条敏感路由要求 token，否则 401", () => {
  // 七条受保护路由齐全
  assert.match(mainSrc, /const secureRoutes = \[([^\]]+)\]/);
  const m = mainSrc.match(/const secureRoutes = \[([^\]]+)\]/);
  const routes = m[1];
  for (const r of ["/cookies", "/events", "/broadcast", "/state", "/tabs", "/active-tab", "/active-task"]) {
    assert.ok(routes.includes(`"${r}"`), `secureRoutes 缺少 ${r}`);
  }
  // token 不匹配返回 401
  assert.match(mainSrc, /if \(!tokenCanAccessRoute\(token, parsedUrl\.pathname\)\)/);
  assert.match(mainSrc, /res\.writeHead\(401/);
});

// ============ 安全④：token 注入白名单 + composedPath 外点关闭 ============
test("安全④ token 仅注入当前标签注册的本地项目地址", () => {
  assert.match(rendererSrc, /if \(isRegisteredLocalAppUrl\(tab, currentUrl\)\)/);
  assert.match(rendererSrc, /parsed\.pathname\.startsWith\(`\/local-apps\/\$\{encodeURIComponent\(tab\.id\)\}\/`\)/);
  // isLocalLoopbackUrl 仅放行 localhost / 127.0.0.1
  assert.match(rendererSrc, /\["localhost", "127\.0\.0\.1"\]\.includes\(parsed\.hostname\)/);
  // 不存在无差别注入（旧 bug：dom-ready 对所有 webview 注入）
  const injectMatches = rendererSrc.match(/__workbenchSessionToken = \$\{JSON\.stringify\(token\)\}/g) || [];
  assert.equal(injectMatches.length, 1, "token 注入点应唯一且受门控");
});

test("安全④ 外点关闭使用 composedPath（覆盖 webview 边界）", () => {
  assert.match(rendererSrc, /event\.composedPath\(\)/);
  assert.match(rendererSrc, /!path\.includes\(elements\.menuMorePop\)/);
});

// ============ V3.4 修复①：分类折叠尾部重激活不自动展开 ============
test("V3.4修复① activateTab 支持 autoExpand 且尾部重激活传 false", () => {
  // 函数签名带 autoExpand 默认 true
  assert.match(rendererSrc, /function activateTab\(id, \{ autoExpand = true \} = \{\}\)/);
  // 自动展开受 autoExpand 门控
  assert.match(rendererSrc, /if \(tab && autoExpand\)/);
  // renderTabs 尾部重激活显式传 autoExpand:false
  assert.match(rendererSrc, /activateTab\(validActiveTabId, \{ autoExpand: false \}\)/);
});

// ============ V3.4 修复②：测试残留标签过滤 ============
function makeIsTestResidueTab() {
  return (tab) => {
    const name = String(tab?.name || "");
    return /harness/i.test(name) || /<[a-z!\/]|onerror\s*=|__xss/i.test(name);
  };
}

test("V3.4修复② isTestResidueTab 过滤测试残留，保留用户标签", () => {
  const isResidue = makeIsTestResidueTab();
  // 测试残留：harness 命名、XSS 注入名
  assert.equal(isResidue({ name: "harness-tab-1" }), true);
  assert.equal(isResidue({ name: "E2E harness" }), true);
  assert.equal(isResidue({ name: "<img src=x onerror=alert(1)>" }), true);
  assert.equal(isResidue({ name: "__xss_probe" }), true);
  // 用户正常标签：不误删
  assert.equal(isResidue({ name: "评估" }), false);
  assert.equal(isResidue({ name: "Hermes 诊断" }), false);
  assert.equal(isResidue({ name: "我的本地项目" }), false);
  assert.equal(isResidue({ name: "" }), false);
  assert.equal(isResidue(null), false);
});

test("V3.4修复② readTabs 调用过滤并持久化清理后列表", () => {
  assert.match(rendererSrc, /function isTestResidueTab\(tab\)/);
  assert.match(rendererSrc, /const cleaned = saved\.filter\(\(tab\) => !isTestResidueTab\(tab\)\)/);
  assert.match(rendererSrc, /localStorage\.setItem\(storageKey, JSON\.stringify\(cleaned\)\)/);
});

// ============ V3.4 修复③：托盘悬停抖动 CSS（绝对定位 + visibility/opacity，几何零变化） ============
test("V3.4修复③ 托盘操作区无几何抖动且键盘可达", () => {
  // .rail-artifact 提供定位上下文
  assert.match(styleSrc, /\.rail-artifact \{ position: relative; \}/);
  // .ra-actions 绝对定位
  assert.match(styleSrc, /\.rail-artifact \.ra-actions \{[\s\S]*?position: absolute;[\s\S]*?\}/);
  assert.match(styleSrc, /\.rail-artifact \.ra-actions \{[\s\S]*?opacity: 0;[\s\S]*?pointer-events: none;[\s\S]*?\}/);
  assert.match(styleSrc, /\.rail-artifact:focus-within \.ra-actions \{ opacity: 1; pointer-events: auto; \}/);
  // 徽章用 visibility 隐藏（保留盒模型占位），不再 display:none
  assert.match(styleSrc, /\.rail-artifact:focus-within \.ra-badge \{ visibility: hidden; \}/);
  // 旧 bug 写法（display:none ↔ inline-flex 切换）已移除
  assert.doesNotMatch(styleSrc, /\.rail-artifact:hover \.ra-actions \{ display: inline-flex; \}/);
  assert.doesNotMatch(styleSrc, /\.rail-artifact:hover \.ra-badge \{ display: none; \}/);
});

// ============ 安全⑤：会话权限策略（远程页面无设备/位置/通知/剪贴板读取） ============
// 复刻 main.js sessionPermissionAllowed 的判定，拒绝集合直接从源码提取，避免测试与实现漂移。
function extractDeniedSessionPermissions() {
  const match = mainSrc.match(/const DENIED_SESSION_PERMISSIONS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(match, "main.js 缺少 DENIED_SESSION_PERMISSIONS 定义");
  return [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
}

function makeSessionPermissionAllowed() {
  const denied = new Set(extractDeniedSessionPermissions());
  const trusted = (rawUrl) => {
    try {
      const protocol = new URL(String(rawUrl || "")).protocol;
      return protocol === "file:" || protocol === "chrome-extension:";
    } catch {
      return false;
    }
  };
  return (permission, requestingUrl) => {
    const type = String(permission || "");
    if (type === "clipboard-read" || type === "deprecated-sync-clipboard-read") return trusted(requestingUrl);
    return !denied.has(type);
  };
}

test("安全⑤ 每个会话安装权限策略，request 与 check 共用同一判定", () => {
  assert.match(mainSrc, /function configureSessionPermissions\(targetSession\)/);
  assert.match(mainSrc, /setPermissionRequestHandler\(\(contents, permission, callback, details\) => \{/);
  assert.match(mainSrc, /setPermissionCheckHandler\(\(_contents, permission, requestingOrigin, details\) => \{/);
  // 统一入口：所有 webContents（宿主窗口 / 各标签分区 / 扩展面板）创建时挂策略
  assert.match(mainSrc, /app\.on\("web-contents-created", \(_event, contents\) => \{\s*configureSessionPermissions\(contents\.session\);/);
  // WeakSet 幂等，同一会话不重复安装
  assert.match(mainSrc, /if \(!targetSession \|\| permissionConfiguredSessions\.has\(targetSession\)\) return;/);
  // 拒绝仍要 callback(false) 并记一条去重诊断（只有权限类型与 origin，不带 URL 路径）
  assert.match(mainSrc, /if \(!allowed\) recordPermissionDenial\(permission, requestingUrl\);/);
  assert.match(mainSrc, /name: "permission-denied"/);
  assert.doesNotMatch(mainSrc, /details: \{ permission: String\(permission \|\| ""\), origin, url/);
});

test("安全⑤ 拒绝集合覆盖设备/位置/消息/注入面，且不误伤浏览器式能力", () => {
  const denied = extractDeniedSessionPermissions();
  for (const type of ["media", "geolocation", "notifications", "midi", "midiSysex", "hid", "serial", "usb", "display-capture", "openExternal", "unknown"]) {
    assert.ok(denied.includes(type), `拒绝集合缺少 ${type}`);
  }
  const allowed = makeSessionPermissionAllowed();
  for (const type of ["media", "geolocation", "notifications", "usb", "serial", "hid", "idle-detection", "keyboardLock", "fileSystem"]) {
    assert.equal(allowed(type, "https://example.com/page"), false, `${type} 对远程页面必须拒绝`);
  }
  assert.equal(allowed("clipboard-read", "https://example.com/page"), false, "远程页面剪贴板读取必须拒绝");
  assert.equal(allowed("clipboard-read", "file:///C:/wb/index.html"), true, "宿主 file:// 页面保留剪贴板读取");
  assert.equal(allowed("clipboard-read", "chrome-extension://abcdef/popup.html"), true, "扩展面板保留剪贴板读取");
  for (const type of ["fullscreen", "pointerLock", "clipboard-sanitized-write", "mediaKeySystem", "storage-access"]) {
    assert.equal(allowed(type, "https://example.com/page"), true, `${type} 浏览器式能力保持放行`);
  }
});
