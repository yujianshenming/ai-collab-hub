const { app, BrowserWindow, ipcMain, session, shell, Menu, dialog, nativeImage, clipboard, Notification, safeStorage } = require("electron");
const pty = require("node-pty");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn, exec } = require("node:child_process");
const llmRegistry = require("./llm-model-registry.js");
const { createLlmClient } = require("./llm-client.js");
const { aiParseTodoLines } = require("./llm-task-parser.js");
const trainingLlmHelpers = require("./training-llm-helpers.js");
const trainingAgentHelpers = require("./training-agent-helpers.js");
const trainingCardHelpers = require("./training-card-helpers.js");
const trainingInjectionHelpers = require("./training-injection-helpers.js");
const trainingPromptExportHelpers = require("./training-prompt-export-helpers.js");
const { buildTrainingSessionDocx } = require("./training-session-docx.js");
const {
  buildProCommandScript,
  buildProInstallScript,
  buildProPollScript,
  normalizeProCommand
} = require("./training-pro-helpers.js");
const {
  buildProAutopilotCommandScript,
  normalizeProAutopilotCommand
} = require("./training-pro-autopilot-bridge.js");
const {
  ALLOWED_SCRIPT_EXTENSIONS,
  GENERATED_CARDS_FILENAME,
  MAX_GENERATED_CARDS_BYTES,
  MAX_SCRIPT_BYTES,
  MAX_SCRIPT_HISTORY_BYTES,
  MAX_SCRIPT_HISTORY_ENTRIES,
  buildCardsGenerationMessages,
  byteLength,
  extractSelectedScript,
  normalizeGeneratedCardsContent,
  normalizeScriptHistory
} = require("./cards-generation.js");
const { normalizeWebviewPopupUrl } = require("./webview-navigation-helpers.js");
const { resolveContained } = require("./safe-paths");
const diagnosticsCore = require("./diagnostics-core.js");
const diagnosticsSource = require("./diagnostics-source.js");
const diagnosticsAi = require("./diagnostics-ai.js");
const { createDiagnosticsStore, MAX_SCREENSHOT_BYTES } = require("./diagnostics-store.js");
const {
  MAX_TRAINING_RESPONSE_BYTES,
  parseTrainingUrl,
  trainingContextForRenderer,
  validateTrainingRequest
} = require("./training-platform.js");
const tabSessions = require("./tab-sessions.js");

if (process.env.PERSONAL_WORKBENCH_USER_DATA) {
  app.setPath("userData", path.resolve(process.env.PERSONAL_WORKBENCH_USER_DATA));
}

// Windows 系统通知需要固定 AppUserModelId（与 package.json build.appId 对齐）
if (process.platform === "win32") {
  app.setAppUserModelId("com.personal.workbench");
}

// Enforce single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow;
// Web tabs are the trust boundary for browser credentials.  These maps are
// populated only by the trusted main renderer's preparation/register IPC and
// are never keyed by a renderer supplied partition string.
const tabSessionStates = new Map();
const tabIdByWebContentsId = new Map();
const tabInfoById = new Map();
const initializedSessionHandlers = new WeakSet();
let tabSessionsPrepared = false;
let tabSessionMigrationResult = null;
let tabSessionFlushStarted = false;
let tabSessionFlushPromise = null;
let diagnosticsStore;
let diagnosticsConsoleInstalled = false;
const diagnosticsAnalysisControllers = new Map();
const diagnosticsVisionSupport = new Map();
let terminalProcess;
let lastTerminalSize = { cols: 80, rows: 24 };
let activeTabInfo = { url: "", title: "", webContentsId: 0 };
let extensionResults = [];
let localServer;
let activeTaskFolder = "";
let activeTaskId = "";
let activeTaskStep = "idle";
let activeTaskSchool = "";
let activeTaskCourse = "";
const localAppsMap = new Map();
const localAppAccessTokens = new Map();
const localAppTokensByTabId = new Map();
const runningDesktopApps = new Map();
const tabPtyProcesses = new Map();
const embeddedWindows = new Map();
const embeddedWindowRects = new Map();
const embeddedWindowPendingRects = new Map();
const inFlightDownloadPaths = new Set();
const extensionAccessTokens = new Map();
const extensionCapabilities = new Map();
const loadedExtensionTokens = new Map();
const extensionResultsByTabId = new Map();
const tokenboxBridge = {
  child: null,
  path: "",
  buffer: "",
  nextId: 1,
  pending: new Map(),
  lastError: "",
  stopping: false
};
const TOKENBOX_BRIDGE_REQUEST_TIMEOUT_MS = 120000;
const TOKENBOX_BRIDGE_MAX_LINE_BYTES = 8 * 1024 * 1024;
const homeworkVarianceService = {
  child: null,
  root: "",
  dataRoot: "",
  port: 0,
  token: "",
  output: "",
  lastError: "",
  lastErrorDetail: null,
  starting: null,
  generation: 0
};
const HOMEWORK_VARIANCE_READY_TIMEOUT_MS = 45000;
const HOMEWORK_VARIANCE_LOG_BYTES = 16 * 1024;
const homeworkInjectorService = {
  child: null,
  root: "",
  dataRoot: "",
  port: 0,
  token: "",
  output: "",
  lastError: "",
  lastErrorDetail: null,
  starting: null,
  generation: 0
};
const HOMEWORK_INJECTOR_READY_TIMEOUT_MS = 45000;
const HOMEWORK_INJECTOR_LOG_BYTES = 16 * 1024;

// SSE & state sharing structures
const sessionToken = crypto.randomBytes(16).toString("hex");
let allTabs = [];
const sseClients = [];
const sharedStateMap = new Map();
let heartbeatInterval = null;

function isAttachConsoleError(error) {
  return /AttachConsole failed/i.test(String(error?.message || error || ""));
}

function diagnosticArgumentSummary(args = []) {
  const argumentTypes = args.map((value) => {
    if (value === null) return "null";
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === "object") return "object";
    return typeof value;
  });
  const objectKeys = [...new Set(args
    .filter((value) => value && typeof value === "object" && !Array.isArray(value))
    .flatMap((value) => Object.keys(value).slice(0, 20)))].slice(0, 40);
  return { argumentTypes, objectKeys };
}

function normalizeDiagnosticSource(value, fallback = "main") {
  const candidate = String(value || "").trim().toLowerCase();
  const aliases = { extension: "system", console: "system" };
  const normalized = aliases[candidate] || candidate;
  return diagnosticsCore.SOURCES?.has(normalized) ? normalized : fallback;
}

function normalizeDiagnosticCategory(value, fallback = "system") {
  const candidate = String(value || "").trim().toLowerCase();
  const aliases = { console: "system", extension: "system", process: "lifecycle", diagnostics: "system" };
  const normalized = aliases[candidate] || candidate;
  return diagnosticsCore.CATEGORIES?.has(normalized) ? normalized : fallback;
}

function recordDiagnostic(input = {}) {
  if (!diagnosticsStore) return null;
  try {
    return diagnosticsStore.record({
      ...input,
      source: normalizeDiagnosticSource(input.source, "main"),
      category: normalizeDiagnosticCategory(input.category, "system"),
      context: {
        activeTab: {
          url: debugWebviewUrl(activeTabInfo.url),
          type: activeTabInfo.tabId ? "web" : "builtin"
        },
        task: {
          id: activeTaskId,
          step: activeTaskStep
        },
        ...(input.context && typeof input.context === "object" ? input.context : {})
      }
    });
  } catch {}
  return null;
}

function installMainConsoleDiagnostics() {
  if (diagnosticsConsoleInstalled) return;
  diagnosticsConsoleInstalled = true;
  for (const level of ["log", "warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      if (!diagnosticsStore) return;
      recordDiagnostic({
        level: level === "error" ? "error" : level === "warn" ? "warn" : "info",
        category: "system",
        name: `console.${level}`,
        message: `console.${level}`,
        details: diagnosticArgumentSummary(args)
      });
    };
  }
}

function reportTerminalError(error, channel = "terminal:data") {
  const message = error?.message || String(error);
  recordDiagnostic({ level: "error", category: "terminal", name: "terminal-error", message });
  console.warn("Terminal initialization failed:", message);
  sendToRenderer(channel, `\r\n[启动终端失败: ${message}]\r\n`);
}

process.on("uncaughtException", (error) => {
  if (isAttachConsoleError(error)) {
    reportTerminalError(error);
    return;
  }
  recordDiagnostic({
    level: "fatal",
    category: "lifecycle",
    name: "uncaught-exception",
    message: error?.message || "main process exception"
  });
  console.error("Unhandled main process exception:", error);
  throw error;
});

process.on("unhandledRejection", (reason) => {
  recordDiagnostic({
    level: "error",
    category: "lifecycle",
    name: "unhandled-rejection",
    message: reason?.message || String(reason || "未处理 Promise 拒绝")
  });
  console.error("Unhandled main process rejection:", reason);
});


let resolvedScriptPath = "";

function getScriptPath() {
  if (resolvedScriptPath) return resolvedScriptPath;

  const sourcePath = path.join(__dirname, "window-binder.ps1");
  if (app.isPackaged || __dirname.includes("app.asar")) {
    const targetPath = path.join(app.getPath("userData"), "window-binder.ps1");
    try {
      const content = fs.readFileSync(sourcePath);
      fs.writeFileSync(targetPath, content);
      resolvedScriptPath = targetPath;
      return targetPath;
    } catch (err) {
      console.warn("Failed to write window-binder.ps1 to userData, trying temp folder:", err);
      try {
        const tempPath = path.join(app.getPath("temp"), `personal-workbench-window-binder-${Date.now()}.ps1`);
        const content = fs.readFileSync(sourcePath);
        fs.writeFileSync(tempPath, content);
        resolvedScriptPath = tempPath;
        return tempPath;
      } catch (tempErr) {
        console.error("Critical: Failed to extract window-binder.ps1 to temp folder too:", tempErr);
        return sourcePath;
      }
    }
  } else {
    resolvedScriptPath = sourcePath;
    return sourcePath;
  }
}

function runWindowBinder(argsArray) {
  const scriptPath = getScriptPath();
  const args = [
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", scriptPath,
    ...argsArray
  ];
  const child = spawn("powershell.exe", args);
  child.on("error", (error) => console.warn("Window binder failed:", error));
  return child;
}

function bindWindow(tabId, pid, exePath, parentHwnd, rect) {
  const scriptPath = getScriptPath();
  const args = [
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", scriptPath,
    "-Action", "bind",
    "-AppPid", String(pid),
    "-ExePath", exePath,
    "-ParentHWnd", String(parentHwnd),
    "-X", String(Math.round(rect.x)),
    "-Y", String(Math.round(rect.y)),
    "-Width", String(Math.round(rect.width)),
    "-Height", String(Math.round(rect.height))
  ];
  
  const child = spawn("powershell.exe", args);
  
  let output = "";
  let errorOutput = "";
  child.stdout.on("data", (data) => {
    output += data.toString();
  });
  child.stderr.on("data", (data) => {
    errorOutput += data.toString();
  });
  
  child.on("close", (code) => {
    const hwndMatch = output.match(/BoundHWnd:(\d+)/);
    const pidMatch = output.match(/BoundPid:(\d+)/);
    
    if (hwndMatch && hwndMatch[1]) {
      const hwnd = hwndMatch[1];
      embeddedWindows.set(tabId, hwnd);
      
      if (pidMatch && pidMatch[1]) {
        const actualPid = parseInt(pidMatch[1], 10);
        const appInfo = runningDesktopApps.get(tabId);
        if (appInfo) {
          appInfo.pid = actualPid;
        }
      }
      
      sendToRenderer(`desktop-app:embedded-bound:${tabId}`, { success: true });
    } else {
      const errMsg = errorOutput.trim() || "绑定窗口超时或未找到有效窗口句柄";
      sendToRenderer(`desktop-app:embedded-bound:${tabId}`, { success: false, error: errMsg });
    }
  });
}

function handleCommandLineArgs(args) {
  const appPath = app.getAppPath();
  const candidates = args.slice(1).filter(arg => {
    if (arg.startsWith("-")) return false;
    if (arg === "." || arg === "index.html" || arg === "main.js") return false;
    try {
      if (path.resolve(arg) === path.resolve(appPath)) return false;
    } catch {}
    return /^(https?:\/\/)/i.test(arg) || fs.existsSync(arg);
  });

  if (candidates.length > 0) {
    let targetPath = candidates[0];
    let fileContent = "";
    let isDirectory = false;

    // 1. 解析 Windows 快捷方式 (.lnk) 到其真实目标
    if (targetPath.toLowerCase().endsWith(".lnk")) {
      try {
        const details = shell.readShortcutLink(targetPath);
        if (details.target && fs.existsSync(details.target)) {
          targetPath = details.target;
        }
      } catch (err) {
        console.error("解析快捷方式 .lnk 失败:", err);
      }
    }

    // 2. 解析 Internet 快捷方式 (.url) 到其真实网页 URL
    if (targetPath.toLowerCase().endsWith(".url")) {
      try {
        const content = fs.readFileSync(targetPath, "utf8");
        const match = content.match(/URL=(.+)/i);
        if (match && match[1]) {
          targetPath = match[1].trim();
        }
      } catch (err) {
        console.error("解析网页快捷方式 .url 失败:", err);
      }
    }

    // 3. 判断是否为目录以及读取常用文本文件内容
    if (fs.existsSync(targetPath)) {
      const stat = fs.statSync(targetPath);
      isDirectory = stat.isDirectory();
      if (stat.isFile()) {
        if (DESKTOP_APP_EXTENSIONS.has(path.extname(targetPath).toLowerCase())) {
          const approvedPath = approveDesktopAppPath(targetPath);
          if (!approvedPath) return;
          targetPath = approvedPath;
        }
        const lowerPath = targetPath.toLowerCase();
        if (lowerPath.endsWith(".md") || lowerPath.endsWith(".txt") || lowerPath.endsWith(".json")) {
          try {
            fileContent = fs.readFileSync(targetPath, "utf8");
          } catch (err) {
            console.error("读取文本文件内容失败:", err);
          }
        }
      }
    }

    // 4. 将富载荷传给渲染层
    sendToRenderer("tab:add-dropped-item", {
      path: targetPath,
      content: fileContent,
      isDirectory: isDirectory
    });
  }
}
// Kept as a migration source name only. New webviews must never use this
// shared partition; each one is assigned `tabSessions.partitionForTabId(id)`.
const workbenchPartition = tabSessions.LEGACY_SHARED_PARTITION;
const configuredLocalServerPort = Number(process.env.PERSONAL_WORKBENCH_LOCAL_SERVER_PORT);
const localServerPort = Number.isInteger(configuredLocalServerPort)
  && configuredLocalServerPort >= 1024
  && configuredLocalServerPort <= 65535
  ? configuredLocalServerPort
  : 38924;
const extensionApiBaseUrl = "https://cloudapi.polymas.com";
const extensionAuthCookieUrl = "https://hike-teaching-center.polymas.com/";
const extensionAuthCookieName = "ai-poly";
const LOCAL_APP_ALLOWED_ROUTES = new Set([
  "/events",
  "/broadcast",
  "/state",
  "/tabs",
  "/active-tab",
  "/active-task"
]);
const DESKTOP_APP_EXTENSIONS = new Set([".exe", ".com", ".bat", ".cmd"]);
const desktopAppAllowlist = new Set();
const downloadRoot = process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT
  ? path.resolve(process.env.PERSONAL_WORKBENCH_DOWNLOAD_ROOT)
  : path.join(__dirname, "temp");
const weeklyTasksPath = process.env.PERSONAL_WORKBENCH_WEEKLY_TASKS_PATH
  ? path.resolve(process.env.PERSONAL_WORKBENCH_WEEKLY_TASKS_PATH)
  : path.join(__dirname, "..", "tasks", "weekly_tasks.json");
let localServerStatus = { port: localServerPort, running: false, error: "" };

function weeklyReportsPath() {
  return path.join(app.getPath("userData"), "weekly-reports.json");
}

function tabSessionCookieRoot() {
  return path.join(app.getPath("userData"), "tab-sessions");
}

function tabSessionCookiePath(tabId) {
  const key = tabSessions.tabSessionKey(tabId);
  return key ? path.join(tabSessionCookieRoot(), key, "session-cookies.bin") : "";
}

function tabSessionPartitionDirectory(tabId) {
  const partition = tabSessions.partitionForTabId(tabId);
  if (!partition) return "";
  // Electron strips `persist:` from the on-disk partition directory. This is
  // also the path returned by Session.storagePath in Electron 36.
  return path.join(app.getPath("sessionData"), "Partitions", partition.slice("persist:".length));
}

function tabIdFromSession(value) {
  if (!value) return "";
  for (const [tabId, state] of tabSessionStates) {
    if (state.session === value) return tabId;
  }
  return "";
}

function sessionForTabId(tabId, { create = true } = {}) {
  const id = tabSessions.normalizeTabId(tabId);
  if (!id) return null;
  const existing = tabSessionStates.get(id);
  if (existing?.session) return existing.session;
  if (!create || !tabSessionsPrepared) return null;
  const partition = tabSessions.partitionForTabId(id);
  if (!partition) return null;
  const target = session.fromPartition(partition);
  const state = existing || {
    tabId: id,
    partition,
    session: target,
    cookieRevision: 0,
    cookiePersistQueue: null,
    cookiePersistQueueSettled: true,
    restoringCookies: false,
    extensionsLoaded: false
  };
  state.session = target;
  state.partition = partition;
  tabSessionStates.set(id, state);
  return target;
}

function workbenchSession(tabId = "") {
  // Compatibility helper for internal callers being migrated. It intentionally
  // has no shared-session fallback.
  return sessionForTabId(tabId, { create: true });
}

function extensionTokenContext(token) {
  const value = String(token || "");
  const context = extensionAccessTokens.get(value);
  return context && context.session ? context : null;
}

function sessionForLocalServerToken(token) {
  if (String(token || "") === sessionToken) return activeSourceContext()?.session || null;
  return extensionTokenContext(token)?.session || null;
}

function tabInfoForLocalServerToken(token) {
  if (String(token || "") === sessionToken) return activeTabInfo;
  const context = extensionTokenContext(token);
  if (!context?.tabId) return { url: "", title: "", tabId: "", webContentsId: 0 };
  return tabInfoById.get(context.tabId) || {
    url: "",
    title: "",
    tabId: context.tabId,
    webContentsId: 0
  };
}

function sessionForWebContents(contents) {
  if (!contents || contents.isDestroyed?.() || !webviewContentsSet.has(contents)) return null;
  try {
    const current = contents.session;
    if (current) return current;
  } catch {}
  const tabId = tabIdByWebContentsId.get(Number(contents.id));
  return tabId ? sessionForTabId(tabId) : null;
}

function tabIdForWebContents(contents) {
  const id = Number(contents?.id);
  if (!id || contents?.isDestroyed?.() || !webviewContentsSet.has(contents)) return "";
  if (tabIdByWebContentsId.has(id)) return tabIdByWebContentsId.get(id);
  const activeId = tabSessions.normalizeTabId(activeTabInfo.tabId);
  if (id && id === Number(activeTabInfo.webContentsId) && activeId) return activeId;
  return "";
}

function sourceContextForTab(tabId, url = "", webContentsId = 0) {
  const id = tabSessions.normalizeTabId(tabId);
  const targetSession = sessionForTabId(id, { create: false });
  const info = tabInfoById.get(id) || {};
  if (!id || !targetSession || (info.type && !tabSessions.isWebTab(info))) return null;
  const contentsId = Number(webContentsId || info.webContentsId || 0);
  if (!contentsId) return null;
  const contents = [...webviewContentsSet].find((candidate) =>
    Number(candidate?.id) === contentsId && !candidate.isDestroyed?.()
  );
  if (!contents || contents.session !== targetSession) return null;
  const mappedTabId = tabIdByWebContentsId.get(contentsId);
  if (mappedTabId && mappedTabId !== id) return null;
  let liveUrl = "";
  try { liveUrl = String(contents.getURL?.() || ""); } catch {}
  if (!liveUrl) return null;
  return { tabId: id, url: liveUrl, webContentsId: contentsId, session: targetSession };
}

function activeSourceContext() {
  const id = tabSessions.normalizeTabId(activeTabInfo.tabId);
  return sourceContextForTab(id, activeTabInfo.url, activeTabInfo.webContentsId);
}

function safeStorageAvailable() {
  try { return Boolean(safeStorage.isEncryptionAvailable()); } catch { return false; }
}

function isSessionCookie(cookie = {}) {
  const expiry = Number(cookie.expirationDate);
  return !Number.isFinite(expiry) || expiry <= 0;
}

function cookieUrlForRestore(cookie = {}) {
  const storedUrl = String(cookie.url || "").trim();
  if (/^https?:\/\//i.test(storedUrl)) {
    try {
      const parsed = new URL(storedUrl);
      if (["http:", "https:"].includes(parsed.protocol) && parsed.hostname) {
        const pathName = String(cookie.path || parsed.pathname || "/").startsWith("/")
          ? String(cookie.path || parsed.pathname || "/")
          : "/";
        return `${parsed.protocol}//${parsed.hostname}${pathName}`;
      }
    } catch {}
  }
  const domain = String(cookie.domain || "").replace(/^\.+/, "");
  if (!domain) return "";
  const scheme = cookie.secure ? "https" : "http";
  const pathName = String(cookie.path || "/").startsWith("/") ? String(cookie.path || "/") : "/";
  return `${scheme}://${domain}${pathName}`;
}

function normalizeCookieForRestore(cookie = {}) {
  const url = cookieUrlForRestore(cookie);
  const name = String(cookie.name || "");
  if (!url || !name || /[\u0000-\u001f\u007f]/.test(name)) return null;
  const result = {
    url,
    name,
    value: String(cookie.value || ""),
    path: String(cookie.path || "/"),
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    sameSite: ["unspecified", "no_restriction", "lax", "strict"].includes(cookie.sameSite)
      ? cookie.sameSite
      : "unspecified"
  };
  // A host-only cookie must remain host-only (notably `__Host-*` cookies).
  // Electron infers hostOnly when domain is omitted; passing the domain back
  // would silently widen the cookie to subdomains.
  if (cookie.domain && cookie.hostOnly !== true) result.domain = String(cookie.domain);
  return result;
}

function writeEncryptedTabCookieSnapshot(tabId, cookies) {
  if (!safeStorageAvailable()) {
    // A safeStorage failure must never result in a plaintext cookie fallback.
    const stalePath = tabSessionCookiePath(tabId);
    if (stalePath) {
      try { fs.rmSync(stalePath, { force: true }); } catch {}
    }
    return { ok: false, persisted: false, error: "safeStorage 不可用，已禁止明文保存网页会话 Cookie" };
  }
  const filePath = tabSessionCookiePath(tabId);
  if (!filePath) return { ok: false, persisted: false, error: "标签会话 ID 无效" };
  let temporary = "";
  try {
    const encoded = safeStorage.encryptString(JSON.stringify({
      version: 1,
      tabId: tabSessions.normalizeTabId(tabId),
      cookies: (Array.isArray(cookies) ? cookies : []).map(normalizeCookieForRestore).filter(Boolean),
      updatedAt: new Date().toISOString()
    }));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    temporary = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
    fs.writeFileSync(temporary, encoded);
    fs.renameSync(temporary, filePath);
    return { ok: true, persisted: true };
  } catch (error) {
    try {
      if (temporary && fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
    } catch {}
    return { ok: false, persisted: false, error: error?.message || String(error) };
  }
}

function readEncryptedTabCookieSnapshot(tabId) {
  const filePath = tabSessionCookiePath(tabId);
  if (!filePath || !safeStorageAvailable() || !fs.existsSync(filePath)) return [];
  try {
    const decoded = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
    if (!decoded || decoded.version !== 1 || decoded.tabId !== tabSessions.normalizeTabId(tabId)) return [];
    return Array.isArray(decoded.cookies) ? decoded.cookies.map(normalizeCookieForRestore).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function restoreTabSessionCookies(tabId, targetSession) {
  if (!targetSession?.cookies) return { ok: true, restored: 0 };
  const cookies = readEncryptedTabCookieSnapshot(tabId);
  let restored = 0;
  for (const cookie of cookies) {
    try {
      await targetSession.cookies.set(cookie);
      restored += 1;
    } catch {
      // One malformed/expired cookie must not prevent the rest of the tab
      // session from starting.
    }
  }
  return { ok: true, restored };
}

async function persistTabSessionCookies(tabId, targetSession) {
  if (!targetSession?.cookies) return { ok: false, persisted: false, error: "标签会话不存在" };
  if (!safeStorageAvailable()) return writeEncryptedTabCookieSnapshot(tabId, []);
  try {
    await targetSession.cookies.flushStore?.();
    const cookies = await targetSession.cookies.get({});
    return writeEncryptedTabCookieSnapshot(tabId, cookies.filter(isSessionCookie));
  } catch (error) {
    return { ok: false, persisted: false, error: error?.message || String(error) };
  }
}

function queueTabSessionCookiePersist(tabId) {
  const state = tabSessionStates.get(tabId);
  if (!state?.session) return Promise.resolve({ ok: false, persisted: false, error: "标签会话不存在" });
  state.cookieRevision += 1;
  state.cookieDirty = true;
  if (!state.cookiePersistQueue || state.cookiePersistQueueSettled) {
    state.cookiePersistQueueSettled = false;
    state.cookiePersistQueue = Promise.resolve().then(async () => {
      let result = { ok: true, persisted: false };
      // Coalesce changes that arrive during a write. This loop never waits for
      // the promise it is currently fulfilling, so rapid logout/login changes
      // cannot create a promise cycle.
      while (state.cookieDirty) {
        state.cookieDirty = false;
        result = await persistTabSessionCookies(tabId, state.session);
      }
      return result;
    }).catch((error) => ({ ok: false, persisted: false, error: error?.message || String(error) }))
      .finally(() => { state.cookiePersistQueueSettled = true; });
  }
  return state.cookiePersistQueue;
}

async function initializeTabSession(tabId, targetSession) {
  const state = tabSessionStates.get(tabId);
  if (!state || !targetSession) return { ok: false, error: "标签会话不存在" };
  if (state.initializationPromise) return state.initializationPromise;
  state.initializationPromise = (async () => {
    state.restoringCookies = true;
    const restored = await restoreTabSessionCookies(tabId, targetSession);
    state.restoringCookies = false;
    if (!initializedSessionHandlers.has(targetSession)) {
      initializedSessionHandlers.add(targetSession);
      installEmbedHeaderFilter(targetSession);
      installDownloadHandler(targetSession);
      targetSession.cookies?.on("changed", () => {
        if (!state.restoringCookies) void queueTabSessionCookiePersist(tabId);
      });
    }
    return { ok: true, restored: restored.restored || 0, partition: state.partition };
  })().catch((error) => {
    state.initializationPromise = null;
    return { ok: false, error: error?.message || String(error) };
  });
  return state.initializationPromise;
}

function normalizedBootstrapTabs(list) {
  const result = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const id = tabSessions.normalizeTabId(raw.id);
    const type = String(raw.type || "web");
    if (!id || seen.has(id) || !["web", "local-web"].includes(type)) continue;
    seen.add(id);
    result.push({ id, type, url: String(raw.url || "") });
  }
  return result;
}

async function prepareTabSessions(list = []) {
  const requestedTabs = normalizedBootstrapTabs(list);
  for (const tab of requestedTabs) {
    tabInfoById.set(tab.id, { ...tabInfoById.get(tab.id), ...tab, tabId: tab.id });
  }
  if (!tabSessionsPrepared) {
    const userData = app.getPath("userData");
    const sessionData = app.getPath("sessionData");
    const existingManifest = tabSessions.readMigrationManifest(userData);
    const migrationTabs = Array.isArray(existingManifest?.tabIds)
      ? existingManifest.tabIds.map((id) => ({ id, type: "web" }))
      : requestedTabs;
    tabSessionMigrationResult = tabSessions.snapshotLegacyPartition({
      sessionData,
      userData,
      tabs: migrationTabs
    });
    tabSessionsPrepared = true;
  }

  const migration = tabSessionMigrationResult;
  const manifest = tabSessions.readMigrationManifest(app.getPath("userData"));
  const migrationTabIds = new Set(
    Array.isArray(manifest?.tabIds) ? manifest.tabIds : requestedTabs.map((tab) => tab.id)
  );
  const copiedTabIds = new Set(Array.isArray(manifest?.copiedTabIds) ? manifest.copiedTabIds : []);
  const skippedTabIds = new Set(Array.isArray(manifest?.skippedTabIds) ? manifest.skippedTabIds : []);
  const migrationErrors = [];

  if (manifest?.state === "complete" && manifest.snapshotPath && migrationTabIds.size) {
    for (const tabId of migrationTabIds) {
      if (copiedTabIds.has(tabId) || skippedTabIds.has(tabId)) continue;
      const targetPath = tabSessionPartitionDirectory(tabId);
      const result = tabSessions.copySnapshotToTabPartition({
        snapshotPath: manifest.snapshotPath,
        targetPath,
        allowedSnapshotRoot: tabSessions.migrationRootForUserData(app.getPath("userData")),
        allowedTargetRoot: path.join(app.getPath("sessionData"), "Partitions")
      });
      if (result.ok) {
        (result.copied ? copiedTabIds : skippedTabIds).add(tabId);
      } else {
        migrationErrors.push(`${tabId}: ${result.error || result.state}`);
      }
    }
    const nextManifest = {
      ...manifest,
      copiedTabIds: [...copiedTabIds],
      skippedTabIds: [...skippedTabIds],
      error: migrationErrors.join("; "),
      updatedAt: new Date().toISOString()
    };
    try {
      const markerPath = tabSessions.migrationManifestPath(app.getPath("userData"));
      const tempPath = `${markerPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
      fs.writeFileSync(tempPath, JSON.stringify(nextManifest, null, 2), "utf8");
      fs.renameSync(tempPath, markerPath);
    } catch {}
  }

  const sessions = [];
  const migrationFailed = migration?.ok === false || migrationErrors.length > 0;
  if (migrationFailed && requestedTabs.some((tab) => migrationTabIds.has(tab.id))) {
    return {
      ok: false,
      sessions: [],
      migration: {
        ok: false,
        state: migration?.state || manifest?.state || "failed",
        error: migrationErrors.join("; ") || migration?.error || manifest?.error || "网页标签会话迁移失败，请重启后重试"
      }
    };
  }
  for (const tab of requestedTabs) {
    const partition = tabSessions.partitionForTabId(tab.id);
    const targetSession = sessionForTabId(tab.id);
    if (!targetSession || !partition) continue;
    const initialized = await initializeTabSession(tab.id, targetSession);
    if (initialized.ok) {
      sessions.push({ tabId: tab.id, partition });
    }
  }
  const entries = readExtensionConfig();
  for (const entry of requestedTabs) {
    const state = tabSessionStates.get(entry.id);
    if (!state || state.extensionsLoaded) continue;
    const loaded = await loadConfiguredExtensions(entries, entry.id, state.session);
    state.extensionsLoaded = true;
    extensionResultsByTabId.set(entry.id, loaded);
    if (loaded.length && !extensionResults.length) extensionResults = loaded;
  }
  const failed = migrationErrors.length || migration?.ok === false;
  return {
    ok: true,
    sessions,
    migration: {
      ok: !failed,
      state: migration?.state || manifest?.state || "unknown",
      error: migrationErrors.join("; ") || migration?.error || manifest?.error || ""
    }
  };
}

async function ensureTabSessionReady(tab) {
  if (!tabSessions.isWebTab(tab)) return { ok: true, sessions: [] };
  if (!tabSessionsPrepared) return prepareTabSessions([tab]);
  const result = await prepareTabSessions([tab]);
  return result;
}

async function flushAllTabSessions() {
  const pending = [];
  for (const [tabId, state] of tabSessionStates) {
    if (!state.session) continue;
    pending.push(Promise.resolve(state.cookiePersistQueue)
      .then(() => state.session.flushStorageData?.())
      .then(() => persistTabSessionCookies(tabId, state.session)));
  }
  await Promise.allSettled(pending);
}

function extensionDebugLog(event, details = {}) {
  recordDiagnostic({
    source: "system",
    level: details?.level === "error" ? "error" : details?.level === "warn" ? "warn" : "info",
    category: "system",
    name: String(event || "extension-event").slice(0, 120),
    message: String(event || "extension-event").slice(0, 500),
    details
  });
  try {
    const logPath = path.join(app.getPath("userData"), "extension-debug.log");
    const line = JSON.stringify({
      time: new Date().toISOString(),
      event,
      ...details
    });
    fs.appendFileSync(logPath, `${line}\n`, "utf8");
  } catch {}
}

function debugWebviewUrl(value) {
  try {
    const parsed = new URL(String(value || ""));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 960,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#f6f8fc",
    title: "个人工作台",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: false
    }
  });

  mainWindow.loadFile("index.html");
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (!isFindReplaceShortcut(input)) return;
    event.preventDefault();
    notifyFindReplaceShortcut(mainWindow.webContents.id);
  });
  mainWindow.on("unresponsive", () => {
    recordDiagnostic({ level: "error", category: "lifecycle", name: "window-unresponsive", message: "工作台窗口无响应" });
  });
  mainWindow.on("responsive", () => {
    recordDiagnostic({ level: "info", category: "lifecycle", name: "window-responsive", message: "工作台窗口已恢复响应" });
  });
  mainWindow.webContents.on("render-process-gone", (_event, details = {}) => {
    recordDiagnostic({
      level: "error",
      category: "lifecycle",
      name: "render-process-gone",
      message: "工作台 renderer 进程退出",
      details: { reason: details.reason, exitCode: details.exitCode }
    });
  });
  mainWindow.webContents.on("child-process-gone", (_event, details = {}) => {
    recordDiagnostic({
      level: "error",
      category: "lifecycle",
      name: "child-process-gone",
      message: "工作台子进程退出",
      details: { type: details.type, reason: details.reason, exitCode: details.exitCode }
    });
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    stopTerminal();
  });
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function isFindReplaceShortcut(input = {}) {
  const key = String(input.key || "").toLowerCase();
  const modifiers = Array.isArray(input.modifiers) ? input.modifiers : [];
  const modifier = Boolean(input.control || input.meta || modifiers.includes("control") || modifiers.includes("meta"));
  const hasAlt = Boolean(input.alt || modifiers.includes("alt"));
  const hasShift = Boolean(input.shift || modifiers.includes("shift"));
  return input.type === "keyDown" && key === "h" && modifier && !hasAlt && !hasShift;
}

function notifyFindReplaceShortcut(webContentsId = 0) {
  sendToRenderer("workbench:open-find-replace", { webContentsId: Number(webContentsId) || 0 });
}

function resolveDiagnosticSourceEvidence(input = {}) {
  try {
    const reader = diagnosticsSource.createSourceReader(__dirname);
    const hints = input.hints && typeof input.hints === "object" ? input.hints : {};
    const result = reader.read({
      category: hints.category || "diagnostics",
      categories: Array.isArray(hints.categories) ? hints.categories : undefined,
      stack: typeof hints.stack === "string" ? hints.stack : "",
      domIds: Array.isArray(hints.domIds) ? hints.domIds : []
    });
    return (result.files || [])
      .filter((file) => file.status === "ok")
      .map(({ fileName, snippet, bytesReturned, truncated }) => ({ fileName, snippet, bytesReturned, truncated }));
  } catch {
    return [{ fileName: "diagnostics-source", status: "error", error: "源码证据读取失败" }];
  }
}

async function initializeDiagnostics() {
  if (diagnosticsStore) return diagnosticsStore;
  diagnosticsStore = createDiagnosticsStore({
    userDataPath: app.getPath("userData"),
    send: sendToRenderer,
    sourceResolver: resolveDiagnosticSourceEvidence
  });
  diagnosticsStore.revokeShareSync();
  await diagnosticsStore.loadEvents();
  installMainConsoleDiagnostics();
  recordDiagnostic({ level: "info", category: "lifecycle", name: "diagnostics-ready", message: "诊断采集已就绪" });
  return diagnosticsStore;
}

function updateLocalServerStatus(patch = {}) {
  localServerStatus = { ...localServerStatus, ...patch, port: localServerPort };
  sendToRenderer("local-server:status", { ...localServerStatus });
}

function desktopAppAllowlistPath() {
  return path.join(app.getPath("userData"), "desktop-app-allowlist.json");
}

function desktopAppPathKey(filePath) {
  return path.normalize(String(filePath || "")).toLowerCase();
}

function canonicalDesktopAppPath(candidate) {
  const raw = String(candidate || "").trim();
  if (!raw || !path.isAbsolute(raw)) return "";
  try {
    const realPath = fs.realpathSync(raw);
    const stat = fs.statSync(realPath);
    if (!stat.isFile() || !DESKTOP_APP_EXTENSIONS.has(path.extname(realPath).toLowerCase())) return "";
    return realPath;
  } catch {
    return "";
  }
}

function loadDesktopAppAllowlist() {
  desktopAppAllowlist.clear();
  try {
    const saved = JSON.parse(fs.readFileSync(desktopAppAllowlistPath(), "utf8"));
    if (!Array.isArray(saved)) return;
    for (const candidate of saved) {
      const realPath = canonicalDesktopAppPath(candidate);
      if (realPath) desktopAppAllowlist.add(desktopAppPathKey(realPath));
    }
  } catch {}
}

function saveDesktopAppAllowlist() {
  try {
    const entries = [...desktopAppAllowlist].sort();
    fs.mkdirSync(path.dirname(desktopAppAllowlistPath()), { recursive: true });
    fs.writeFileSync(desktopAppAllowlistPath(), JSON.stringify(entries, null, 2), "utf8");
  } catch (error) {
    console.warn("保存桌面程序登记表失败:", error);
  }
}

function approveDesktopAppPath(candidate) {
  const realPath = canonicalDesktopAppPath(candidate);
  if (!realPath) return "";
  desktopAppAllowlist.add(desktopAppPathKey(realPath));
  saveDesktopAppAllowlist();
  return realPath;
}

function isApprovedDesktopAppPath(candidate) {
  const realPath = canonicalDesktopAppPath(candidate);
  return realPath && desktopAppAllowlist.has(desktopAppPathKey(realPath)) ? realPath : "";
}

function tokenboxBridgeCandidates() {
  return [...new Set([
    process.env.TOKENBOX_BRIDGE_PATH,
    path.join(app.isPackaged ? process.resourcesPath : __dirname, "sidecars", "tokenbox-bridge.exe"),
    path.resolve(__dirname, "..", "..", "tokenbox", "src-tauri", "target", "release", "tokenbox-bridge.exe"),
    path.resolve(__dirname, "..", "..", "tokenbox", "src-tauri", "target", "x86_64-pc-windows-gnu", "release", "tokenbox-bridge.exe")
  ].filter(Boolean))];
}

function resolveTokenboxBridgePath() {
  for (const candidate of tokenboxBridgeCandidates()) {
    try {
      if (path.extname(candidate).toLowerCase() === ".exe" && fs.statSync(candidate).isFile()) {
        return path.resolve(candidate);
      }
    } catch {}
  }
  return "";
}

function rejectTokenboxBridgePending(error) {
  for (const [id, request] of tokenboxBridge.pending) {
    clearTimeout(request.timer);
    request.reject(error);
    tokenboxBridge.pending.delete(id);
  }
}

function closeTokenboxBridge() {
  const child = tokenboxBridge.child;
  tokenboxBridge.stopping = true;
  tokenboxBridge.child = null;
  tokenboxBridge.buffer = "";
  if (!child) return;
  rejectTokenboxBridgePending(new Error("TokenBox bridge stopped"));
  try {
    child.kill();
  } catch {}
}

function handleTokenboxBridgeOutput(chunk) {
  tokenboxBridge.buffer += String(chunk);
  if (Buffer.byteLength(tokenboxBridge.buffer, "utf8") > TOKENBOX_BRIDGE_MAX_LINE_BYTES * 2) {
    tokenboxBridge.lastError = "TokenBox bridge response buffer exceeded the safety limit";
    closeTokenboxBridge();
    return;
  }
  let newlineIndex;
  while ((newlineIndex = tokenboxBridge.buffer.indexOf("\n")) >= 0) {
    const line = tokenboxBridge.buffer.slice(0, newlineIndex).trim();
    tokenboxBridge.buffer = tokenboxBridge.buffer.slice(newlineIndex + 1);
    if (!line) continue;
    if (Buffer.byteLength(line, "utf8") > TOKENBOX_BRIDGE_MAX_LINE_BYTES) {
      tokenboxBridge.lastError = "TokenBox bridge response line exceeded the safety limit";
      closeTokenboxBridge();
      return;
    }
    let response;
    try {
      response = JSON.parse(line);
    } catch (error) {
      tokenboxBridge.lastError = `TokenBox bridge returned invalid JSON: ${error.message}`;
      continue;
    }
    const request = tokenboxBridge.pending.get(response?.id);
    if (!request) continue;
    tokenboxBridge.pending.delete(response.id);
    clearTimeout(request.timer);
    if (response.ok) request.resolve(response.result);
    else request.reject(new Error(response.error || "TokenBox bridge request failed"));
  }
}

function startTokenboxBridge() {
  if (tokenboxBridge.child && !tokenboxBridge.child.killed) return tokenboxBridge.child;
  const bridgePath = resolveTokenboxBridgePath();
  if (!bridgePath) {
    throw new Error("找不到 tokenbox-bridge.exe，请先构建 TokenBox sidecar 或设置 TOKENBOX_BRIDGE_PATH");
  }
  const child = spawn(bridgePath, [], {
    cwd: path.dirname(bridgePath),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  });
  tokenboxBridge.child = child;
  tokenboxBridge.path = bridgePath;
  tokenboxBridge.buffer = "";
  tokenboxBridge.lastError = "";
  tokenboxBridge.stopping = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", handleTokenboxBridgeOutput);
  child.stderr.on("data", (chunk) => {
    tokenboxBridge.lastError = String(chunk).trim().slice(-2000);
  });
  child.on("error", (error) => {
    tokenboxBridge.lastError = error.message;
    if (tokenboxBridge.child === child) {
      tokenboxBridge.child = null;
      rejectTokenboxBridgePending(error);
    }
  });
  child.on("exit", (code, signal) => {
    if (tokenboxBridge.child !== child) return;
    tokenboxBridge.child = null;
    if (!tokenboxBridge.stopping && code !== 0) {
      tokenboxBridge.lastError = `TokenBox bridge exited unexpectedly (${code ?? signal ?? "unknown"})`;
    }
    rejectTokenboxBridgePending(new Error(tokenboxBridge.lastError || "TokenBox bridge exited"));
  });
  return child;
}

function requestTokenboxBridge(method, params = {}) {
  const child = startTokenboxBridge();
  const id = tokenboxBridge.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      tokenboxBridge.pending.delete(id);
      reject(new Error(`TokenBox bridge request timed out: ${method}`));
    }, TOKENBOX_BRIDGE_REQUEST_TIMEOUT_MS);
    tokenboxBridge.pending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (!error) return;
        const request = tokenboxBridge.pending.get(id);
        if (!request) return;
        clearTimeout(request.timer);
        tokenboxBridge.pending.delete(id);
        request.reject(error);
      });
    } catch (error) {
      clearTimeout(timer);
      tokenboxBridge.pending.delete(id);
      reject(error);
    }
  });
}

function tokenboxBridgeStatus() {
  const bridgePath = resolveTokenboxBridgePath();
  return {
    available: Boolean(bridgePath),
    running: Boolean(tokenboxBridge.child && !tokenboxBridge.child.killed),
    path: bridgePath || tokenboxBridge.path,
    error: tokenboxBridge.lastError
  };
}

function homeworkVarianceRootCandidates() {
  return [...new Set([
    process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_ROOT,
    app.isPackaged ? path.join(process.resourcesPath, "integrations", "homework-variance") : "",
    path.join(__dirname, "integrations", "homework-variance")
  ].filter(Boolean).map((candidate) => path.resolve(candidate)))];
}

function resolveHomeworkVarianceRoot() {
  for (const candidate of homeworkVarianceRootCandidates()) {
    try {
      if (fs.statSync(path.join(candidate, "web_server.py")).isFile()
        && fs.statSync(path.join(candidate, "polymas_grade_engine.py")).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return "";
}

function homeworkVarianceStatus() {
  const root = homeworkVarianceService.root || resolveHomeworkVarianceRoot();
  return {
    available: Boolean(root),
    running: Boolean(homeworkVarianceService.child && !homeworkVarianceService.child.killed),
    root,
    dataRoot: homeworkVarianceService.dataRoot,
    port: homeworkVarianceService.port,
    error: homeworkVarianceService.lastError,
    errorDetail: homeworkVarianceService.lastErrorDetail
  };
}

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function probeHomeworkVarianceHealth(port) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = http.get({
      hostname: "127.0.0.1",
      port,
      path: "/health",
      timeout: 1200
    }, (response) => {
      response.resume();
      finish(response.statusCode === 200);
    });
    request.on("error", () => finish(false));
    request.on("timeout", () => {
      request.destroy();
      finish(false);
    });
  });
}

async function waitForHomeworkVarianceHealth(port, child, generation) {
  const deadline = Date.now() + HOMEWORK_VARIANCE_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (generation !== homeworkVarianceService.generation) {
      throw new Error("作业批阅服务启动已取消");
    }
    if (child.exitCode !== null || child.killed) {
      throw new Error(homeworkVarianceService.lastError || "作业批阅服务提前退出");
    }
    if (await probeHomeworkVarianceHealth(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`作业批阅服务启动超时：${homeworkVarianceService.output.slice(-600)}`);
}

function homeworkVariancePythonCandidates() {
  const configured = String(process.env.PERSONAL_WORKBENCH_PYTHON || "").trim();
  const candidates = [];
  if (configured) candidates.push({ command: configured, prefix: [] });
  candidates.push({ command: process.platform === "win32" ? "python.exe" : "python3", prefix: [] });
  candidates.push({ command: "python", prefix: [] });
  if (process.platform === "win32") candidates.push({ command: "py", prefix: ["-3"] });
  return candidates;
}

function spawnHomeworkVariancePython(root, args, env) {
  const candidates = homeworkVariancePythonCandidates();
  let index = 0;
  const attempt = () => {
    if (index >= candidates.length) {
      throw new Error("找不到 Python 解释器，请安装 Python 3.10+ 或设置 PERSONAL_WORKBENCH_PYTHON");
    }
    const candidate = candidates[index++];
    return new Promise((resolve, reject) => {
      const child = spawn(candidate.command, [...candidate.prefix, ...args], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let spawned = false;
      child.once("spawn", () => {
        spawned = true;
        resolve(child);
      });
      child.once("error", (error) => {
        if (!spawned) reject(error);
      });
    }).catch((error) => {
      if (error?.code === "ENOENT") return attempt();
      throw error;
    });
  };
  return attempt();
}

function killHomeworkVarianceProcessTree(child) {
  if (!child) return;
  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore"
    });
    killer.on("error", () => {});
  } else {
    try { child.kill("SIGTERM"); } catch {}
  }
}

function appendHomeworkVarianceOutput(chunk) {
  homeworkVarianceService.output = `${homeworkVarianceService.output}${String(chunk)}`.slice(-HOMEWORK_VARIANCE_LOG_BYTES);
}

function homeworkVarianceLogDir() {
  const dataRoot = homeworkVarianceService.dataRoot || path.join(app.getPath("userData"), "homework-variance");
  return path.join(dataRoot, "logs");
}

function writeHomeworkVarianceLogLine(entry) {
  try {
    const dir = homeworkVarianceLogDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "homework-variance-service.log"), `${JSON.stringify(entry)}\n`, "utf8");
  } catch {}
}

function reportHomeworkVarianceError(stage, error, extra = {}) {
  const message = (error?.message || String(error || "")).trim();
  const detail = {
    timestamp: new Date().toISOString(),
    level: "error",
    service: "homework-variance",
    stage,
    message,
    code: error?.code ?? null,
    stack: typeof error?.stack === "string" ? error.stack.slice(0, 4000) : null,
    port: homeworkVarianceService.port || null,
    outputTail: homeworkVarianceService.output.slice(-2000),
    ...extra
  };
  homeworkVarianceService.lastError = message;
  homeworkVarianceService.lastErrorDetail = detail;
  writeHomeworkVarianceLogLine(detail);
  return detail;
}

function stopHomeworkVariance() {
  homeworkVarianceService.generation += 1;
  const child = homeworkVarianceService.child;
  homeworkVarianceService.child = null;
  homeworkVarianceService.port = 0;
  homeworkVarianceService.token = "";
  if (child) killHomeworkVarianceProcessTree(child);
}

async function startHomeworkVariance() {
  if (homeworkVarianceService.child && !homeworkVarianceService.child.killed) {
    return {
      success: true,
      url: `http://127.0.0.1:${homeworkVarianceService.port}/?token=${encodeURIComponent(homeworkVarianceService.token)}`
    };
  }
  if (homeworkVarianceService.starting) return homeworkVarianceService.starting;

  const generation = homeworkVarianceService.generation + 1;
  homeworkVarianceService.generation = generation;
  const launch = (async () => {
    const root = resolveHomeworkVarianceRoot();
    if (!root) throw new Error("找不到作业批阅集成文件，请确认 integrations/homework-variance 已随应用安装");
    const port = await reserveLoopbackPort();
    const token = crypto.randomBytes(32).toString("hex");
    const dataRoot = path.join(app.getPath("userData"), "homework-variance");
    fs.mkdirSync(dataRoot, { recursive: true });
    const env = {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1",
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA: dataRoot,
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN: token,
      PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_SECRETS: path.join(dataRoot, "secrets.json")
    };
    const child = await spawnHomeworkVariancePython(root, [
      "-u",
      "web_server.py",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--data-root",
      dataRoot,
      "--auth-token",
      token
    ], env);
    if (generation !== homeworkVarianceService.generation) {
      killHomeworkVarianceProcessTree(child);
      throw new Error("作业批阅服务启动已取消");
    }
    homeworkVarianceService.child = child;
    homeworkVarianceService.root = root;
    homeworkVarianceService.dataRoot = dataRoot;
    homeworkVarianceService.port = port;
    homeworkVarianceService.token = token;
    homeworkVarianceService.output = "";
    homeworkVarianceService.lastError = "";
    homeworkVarianceService.lastErrorDetail = null;
    writeHomeworkVarianceLogLine({
      timestamp: new Date().toISOString(),
      level: "info",
      service: "homework-variance",
      stage: "spawn",
      message: `作业批阅侧车已启动 (pid=${child.pid ?? "unknown"}, port=${port})`
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", appendHomeworkVarianceOutput);
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk);
      appendHomeworkVarianceOutput(text);
      if (/(error|traceback|exception|failed|fatal)/i.test(text)) {
        reportHomeworkVarianceError("runtime-stderr", new Error(text.trim().slice(-2000)));
      }
    });
    child.on("error", (error) => {
      reportHomeworkVarianceError("process-error", error);
    });
    child.on("exit", (code, signal) => {
      if (homeworkVarianceService.child !== child) return;
      if (code !== 0 && code !== null) {
        reportHomeworkVarianceError("process-exit", new Error(`作业批阅服务退出 (${code ?? signal ?? "unknown"})`), {
          exitCode: code,
          signal: signal ?? null
        });
      }
      homeworkVarianceService.child = null;
      homeworkVarianceService.port = 0;
      homeworkVarianceService.token = "";
    });
    await waitForHomeworkVarianceHealth(port, child, generation);
    return {
      success: true,
      url: `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`
    };
  })();
  homeworkVarianceService.starting = launch;
  try {
    return await launch;
  } catch (error) {
    const detail = reportHomeworkVarianceError("startup", error);
    stopHomeworkVariance();
    return { success: false, error: homeworkVarianceService.lastError, errorDetail: detail };
  } finally {
    if (homeworkVarianceService.starting === launch) homeworkVarianceService.starting = null;
  }
}

function homeworkInjectorRootCandidates() {
  return [...new Set([
    process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT,
    app.isPackaged ? path.join(process.resourcesPath, "integrations", "homework-injector") : "",
    path.join(__dirname, "integrations", "homework-injector")
  ].filter(Boolean).map((candidate) => path.resolve(candidate)))];
}

function resolveHomeworkInjectorRoot() {
  for (const candidate of homeworkInjectorRootCandidates()) {
    try {
      if (fs.statSync(path.join(candidate, "webui.js")).isFile()
        && fs.statSync(path.join(candidate, "core.js")).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return "";
}

function homeworkInjectorStatus() {
  const root = homeworkInjectorService.root || resolveHomeworkInjectorRoot();
  return {
    available: Boolean(root),
    running: Boolean(homeworkInjectorService.child && !homeworkInjectorService.child.killed),
    root,
    dataRoot: homeworkInjectorService.dataRoot,
    port: homeworkInjectorService.port,
    error: homeworkInjectorService.lastError,
    errorDetail: homeworkInjectorService.lastErrorDetail
  };
}

function probeHomeworkInjectorHealth(port) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = http.get({
      hostname: "127.0.0.1",
      port,
      path: "/health",
      timeout: 1200
    }, (response) => {
      response.resume();
      finish(response.statusCode === 200);
    });
    request.on("error", () => finish(false));
    request.on("timeout", () => {
      request.destroy();
      finish(false);
    });
  });
}

async function waitForHomeworkInjectorHealth(port, child, generation) {
  const deadline = Date.now() + HOMEWORK_INJECTOR_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (generation !== homeworkInjectorService.generation) {
      throw new Error("作业注入服务启动已取消");
    }
    if (child.exitCode !== null || child.killed) {
      throw new Error(homeworkInjectorService.lastError || "作业注入服务提前退出");
    }
    if (await probeHomeworkInjectorHealth(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`作业注入服务启动超时：${homeworkInjectorService.output.slice(-600)}`);
}

function homeworkInjectorNodeCandidates() {
  const configured = String(process.env.PERSONAL_WORKBENCH_NODE || "").trim();
  const candidates = [];
  if (configured) candidates.push(configured);
  candidates.push(process.platform === "win32" ? "node.exe" : "node");
  if (process.platform === "win32") candidates.push("node");
  return candidates;
}

function spawnHomeworkInjectorNode(root, args, env) {
  const candidates = homeworkInjectorNodeCandidates();
  let index = 0;
  const attempt = () => {
    if (index >= candidates.length) {
      throw new Error("找不到 Node.js，请安装 Node.js 或设置 PERSONAL_WORKBENCH_NODE");
    }
    const command = candidates[index++];
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let spawned = false;
      child.once("spawn", () => {
        spawned = true;
        resolve(child);
      });
      child.once("error", (error) => {
        if (!spawned) reject(error);
      });
    }).catch((error) => {
      if (error?.code === "ENOENT") return attempt();
      throw error;
    });
  };
  return attempt();
}

function killHomeworkInjectorProcessTree(child) {
  if (!child) return;
  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore"
    });
    killer.on("error", () => {});
  } else {
    try { child.kill("SIGTERM"); } catch {}
  }
}

function appendHomeworkInjectorOutput(chunk) {
  homeworkInjectorService.output = `${homeworkInjectorService.output}${String(chunk)}`.slice(-HOMEWORK_INJECTOR_LOG_BYTES);
}

function homeworkInjectorLogDir() {
  const dataRoot = homeworkInjectorService.dataRoot || path.join(app.getPath("userData"), "homework-injector");
  return path.join(dataRoot, "logs");
}

function writeHomeworkInjectorLogLine(entry) {
  try {
    const dir = homeworkInjectorLogDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "homework-injector-service.log"), `${JSON.stringify(entry)}\n`, "utf8");
  } catch {}
}

function reportHomeworkInjectorError(stage, error, extra = {}) {
  const message = (error?.message || String(error || "")).trim();
  const detail = {
    timestamp: new Date().toISOString(),
    level: "error",
    service: "homework-injector",
    stage,
    message,
    code: error?.code ?? null,
    stack: typeof error?.stack === "string" ? error.stack.slice(0, 4000) : null,
    port: homeworkInjectorService.port || null,
    outputTail: homeworkInjectorService.output.slice(-2000),
    ...extra
  };
  homeworkInjectorService.lastError = message;
  homeworkInjectorService.lastErrorDetail = detail;
  writeHomeworkInjectorLogLine(detail);
  return detail;
}

function stopHomeworkInjector() {
  homeworkInjectorService.generation += 1;
  const child = homeworkInjectorService.child;
  homeworkInjectorService.child = null;
  homeworkInjectorService.port = 0;
  homeworkInjectorService.token = "";
  if (child) killHomeworkInjectorProcessTree(child);
}

async function startHomeworkInjector() {
  if (homeworkInjectorService.child && !homeworkInjectorService.child.killed) {
    return {
      success: true,
      url: `http://127.0.0.1:${homeworkInjectorService.port}/?token=${encodeURIComponent(homeworkInjectorService.token)}`
    };
  }
  if (homeworkInjectorService.starting) return homeworkInjectorService.starting;

  const generation = homeworkInjectorService.generation + 1;
  homeworkInjectorService.generation = generation;
  const launch = (async () => {
    const root = resolveHomeworkInjectorRoot();
    if (!root) throw new Error("找不到作业注入集成文件，请确认 integrations/homework-injector 已随应用安装");
    const mammothPath = path.join(root, "node_modules", "mammoth");
    if (!fs.existsSync(mammothPath)) {
      throw new Error("作业注入器依赖未安装，请在 integrations/homework-injector 执行 npm install");
    }
    const port = await reserveLoopbackPort();
    const token = crypto.randomBytes(32).toString("hex");
    const dataRoot = path.join(app.getPath("userData"), "homework-injector");
    fs.mkdirSync(dataRoot, { recursive: true });
    const env = {
      ...process.env,
      PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA: dataRoot,
      PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_TOKEN: token
    };
    const child = await spawnHomeworkInjectorNode(root, [
      "webui.js",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--data-root",
      dataRoot,
      "--auth-token",
      token
    ], env);
    if (generation !== homeworkInjectorService.generation) {
      killHomeworkInjectorProcessTree(child);
      throw new Error("作业注入服务启动已取消");
    }
    homeworkInjectorService.child = child;
    homeworkInjectorService.root = root;
    homeworkInjectorService.dataRoot = dataRoot;
    homeworkInjectorService.port = port;
    homeworkInjectorService.token = token;
    homeworkInjectorService.output = "";
    homeworkInjectorService.lastError = "";
    homeworkInjectorService.lastErrorDetail = null;
    writeHomeworkInjectorLogLine({
      timestamp: new Date().toISOString(),
      level: "info",
      service: "homework-injector",
      stage: "spawn",
      message: `作业注入侧车已启动 (pid=${child.pid ?? "unknown"}, port=${port})`
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", appendHomeworkInjectorOutput);
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk);
      appendHomeworkInjectorOutput(text);
      if (/(error|traceback|exception|failed|fatal)/i.test(text)) {
        reportHomeworkInjectorError("runtime-stderr", new Error(text.trim().slice(-2000)));
      }
    });
    child.on("error", (error) => {
      reportHomeworkInjectorError("process-error", error);
    });
    child.on("exit", (code, signal) => {
      if (homeworkInjectorService.child !== child) return;
      if (code !== 0 && code !== null) {
        reportHomeworkInjectorError("process-exit", new Error(`作业注入服务退出 (${code ?? signal ?? "unknown"})`), {
          exitCode: code,
          signal: signal ?? null
        });
      }
      homeworkInjectorService.child = null;
      homeworkInjectorService.port = 0;
      homeworkInjectorService.token = "";
    });
    await waitForHomeworkInjectorHealth(port, child, generation);
    return {
      success: true,
      url: `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`
    };
  })();
  homeworkInjectorService.starting = launch;
  try {
    return await launch;
  } catch (error) {
    const detail = reportHomeworkInjectorError("startup", error);
    stopHomeworkInjector();
    return { success: false, error: homeworkInjectorService.lastError, errorDetail: detail };
  } finally {
    if (homeworkInjectorService.starting === launch) homeworkInjectorService.starting = null;
  }
}

function normalizeTokenboxFilter(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("TokenBox filter must be an object");
  }
  const normalized = {};
  const provider = String(value.provider || "").trim().toLowerCase();
  if (provider && !["all", "codex", "claude", "claude_code"].includes(provider)) {
    throw new Error("TokenBox provider is not supported");
  }
  if (provider && provider !== "all") normalized.provider = provider;
  for (const field of ["from", "to"]) {
    if (value[field] === undefined || value[field] === null || value[field] === "") continue;
    const date = String(value[field]).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(`TokenBox ${field} must use YYYY-MM-DD`);
    }
    const [year, month, day] = date.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (year < 1 || parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
      throw new Error(`TokenBox ${field} is not a valid date`);
    }
    normalized[field] = date;
  }
  return normalized;
}

function normalizeTokenboxFormat(value, allowed) {
  const format = String(value || "").trim().toLowerCase();
  if (!allowed.includes(format)) {
    throw new Error(`TokenBox format must be one of ${allowed.join(", ")}`);
  }
  return format;
}

function normalizeTokenboxModel(value) {
  const model = String(value || "").trim();
  if (!model) throw new Error("TokenBox model is required");
  if (model.length > 256) throw new Error("TokenBox model is too long");
  return model;
}

function normalizeTokenboxProvider(value, { allowEmpty = true } = {}) {
  const provider = String(value || "").trim().toLowerCase();
  if (!provider && allowEmpty) return "";
  if (!["all", "codex", "claude", "claude_code"].includes(provider)) {
    throw new Error("TokenBox provider is not supported");
  }
  return provider;
}

function normalizeTokenboxSourceName(value) {
  const sourceName = String(value || "").trim();
  if (sourceName.length > 512) throw new Error("TokenBox source name is too long");
  return sourceName;
}

async function callTokenboxBridge(method, params = {}) {
  try {
    const result = await requestTokenboxBridge(method, params);
    return { success: true, ...result };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}

function setAppMenu() {
  const template = [
    {
      label: "工作台",
      submenu: [
        {
          label: "扩展设置",
          click: () => sendToRenderer("menu:open-settings")
        },
        { type: "separator" },
        { label: "退出", role: "quit" }
      ]
    },
    {
      label: "任务",
      accelerator: "CmdOrCtrl+T",
      click: () => sendToRenderer("menu:toggle-tasks")
    },
    {
      label: "终端",
      accelerator: "CmdOrCtrl+`",
      click: () => sendToRenderer("menu:toggle-terminal")
    },
    {
      label: "编辑",
      submenu: [
        { label: "撤销", role: "undo" },
        { label: "重做", role: "redo" },
        { type: "separator" },
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "全选", role: "selectAll" }
      ]
    },
    {
      label: "视图",
      submenu: [
        { label: "重新加载", role: "reload" },
        { label: "开发者工具", role: "toggleDevTools" },
        { type: "separator" },
        { label: "实际大小", role: "resetZoom" },
        { label: "放大", role: "zoomIn" },
        { label: "缩小", role: "zoomOut" }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function startTerminal(size = {}) {
  if (terminalProcess) return;

  updateTerminalSize(size);
  try {
    terminalProcess = pty.spawn("cmd.exe", ["/Q", "/K", "chcp 65001>nul"], {
      cols: lastTerminalSize.cols,
      rows: lastTerminalSize.rows,
      cwd: os.homedir(),
      env: { ...process.env, TERM: "xterm-256color" }
    });
  } catch (error) {
    terminalProcess = null;
    reportTerminalError(error);
    return;
  }

  const startedTerminal = terminalProcess;
  recordDiagnostic({ level: "info", category: "terminal", name: "terminal-started", message: "本地终端已启动" });
  startedTerminal.onData((data) => sendToRenderer("terminal:data", data));
  startedTerminal.onExit(({ exitCode }) => {
    if (terminalProcess !== startedTerminal) return;
    terminalProcess = null;
    recordDiagnostic({ level: "info", category: "terminal", name: "terminal-exited", message: "本地终端已退出", details: { exitCode } });
    sendToRenderer("terminal:data", `\r\n[命令提示符已退出，代码 ${exitCode ?? "未知"}]\r\n`);
  });
}

function updateTerminalSize(size = {}) {
  const cols = Number(size.cols);
  const rows = Number(size.rows);
  if (Number.isFinite(cols)) lastTerminalSize.cols = Math.max(20, cols);
  if (Number.isFinite(rows)) lastTerminalSize.rows = Math.max(6, rows);
}

function canLoadInWebview(url) {
  return /^(https?|file|chrome-extension):\/\//i.test(url);
}

// ===== 上传拦截（缺陷 #2 重做）：CDP Page.setInterceptFileChooserDialog =====
// 旧实现监听 webview 的 select-file-dialog 事件，该事件不在 Electron 36 官方事件列表中，从未触发。
// 新机制：活动任务期间对所有 webview webContents attach debugger 并开启 fileChooser 拦截；
// Page.fileChooserOpened 事件转发 renderer 弹工作台浮层，选择结果用 DOM.setFileInputFiles 注入。
// 任一环节异常 → 降级为主进程系统选择器注入，保证上传按钮不会点了没反应。
const webviewContentsSet = new Set();
const pendingUploadRequests = new Map();
const approvedUploadPaths = new Map();
const debuggerMessageHandlers = new WeakMap();
const appAttachedDebuggers = new WeakSet();
let uploadRequestSeq = 0;
let uploadInterceptionEnabled = false;
const UPLOAD_APPROVAL_TTL_MS = 2 * 60 * 1000;

function setWebviewFileChooserInterception(contents, enabled) {
  if (contents.isDestroyed()) return;
  try {
    if (enabled) {
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach("1.3");
        appAttachedDebuggers.add(contents);
      }
      if (!debuggerMessageHandlers.has(contents)) {
        const messageHandler = (_event, method, params) => {
          if (method === "Page.fileChooserOpened") {
            handleFileChooserOpened(contents, params);
          }
        };
        debuggerMessageHandlers.set(contents, messageHandler);
        contents.debugger.on("message", messageHandler);
      }
      contents.debugger.sendCommand("Page.enable").catch(() => {});
      contents.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true }).catch((error) => {
        console.warn("开启上传拦截失败，保持系统选择器:", error);
      });
    } else if (contents.debugger.isAttached()) {
      contents.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
      const messageHandler = debuggerMessageHandlers.get(contents);
      if (messageHandler) contents.debugger.removeListener("message", messageHandler);
      debuggerMessageHandlers.delete(contents);
      if (appAttachedDebuggers.has(contents)) {
        try { contents.debugger.detach(); } catch {}
        appAttachedDebuggers.delete(contents);
      }
    }
  } catch (error) {
    // attach 失败（如 devtools 占用）：不拦截，webview 走原生系统选择器，属于自然降级
    console.warn("上传拦截 debugger 操作失败，降级系统选择器:", error);
  }
}

function refreshUploadInterception() {
  const enabled = Boolean(activeTaskFolder);
  if (enabled === uploadInterceptionEnabled) return;
  uploadInterceptionEnabled = enabled;
  for (const contents of webviewContentsSet) {
    setWebviewFileChooserInterception(contents, enabled);
  }
}

function registerWebviewContents(contents) {
  webviewContentsSet.add(contents);
  contents.on("before-input-event", (event, input) => {
    if (!isFindReplaceShortcut(input)) return;
    event.preventDefault();
    notifyFindReplaceShortcut(contents.id);
  });
  contents.once("destroyed", () => {
    webviewContentsSet.delete(contents);
    tabIdByWebContentsId.delete(Number(contents.id));
    if (Number(activeTabInfo.webContentsId) === Number(contents.id)) {
      activeTabInfo = { ...activeTabInfo, webContentsId: 0 };
      const activeId = tabSessions.normalizeTabId(activeTabInfo.tabId);
      if (activeId && tabInfoById.has(activeId)) {
        tabInfoById.set(activeId, { ...tabInfoById.get(activeId), webContentsId: 0 });
      }
    }
    for (const [requestId, request] of pendingUploadRequests) {
      if (request.contents === contents) pendingUploadRequests.delete(requestId);
    }
  });
  if (uploadInterceptionEnabled) {
    setWebviewFileChooserInterception(contents, true);
  }
  contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    recordDiagnostic({
      level: "error",
      source: "webview",
      category: "webview",
      name: "did-fail-load",
      message: errorDescription || "网页加载失败",
      details: {
        errorCode,
        target: debugWebviewUrl(validatedURL),
        isMainFrame
      }
    });
    extensionDebugLog("webview:navigation-failed", {
      source: debugWebviewUrl(contents.getURL()),
      target: debugWebviewUrl(validatedURL),
      errorCode,
      errorDescription
    });
  });
  contents.on("console-message", (_event, level, message, line, sourceId) => {
    const numericLevel = Number(level);
    if (numericLevel < 2) return;
    recordDiagnostic({
      level: numericLevel >= 3 ? "error" : "warn",
      source: "webview",
      category: "webview",
      name: "webview-console-message",
      message: String(message || "").slice(0, 1000),
      details: { line: Number(line) || 0, source: debugWebviewUrl(sourceId) }
    });
  });
  contents.on("render-process-gone", (_event, details = {}) => {
    recordDiagnostic({
      level: "error",
      source: "webview",
      category: "lifecycle",
      name: "webview-render-process-gone",
      message: "网页标签 renderer 进程退出",
      details: { reason: details.reason, exitCode: details.exitCode, url: debugWebviewUrl(contents.getURL()) }
    });
  });
}

async function injectUploadFiles(contents, backendNodeId, paths) {
  if (!Array.isArray(paths) || !paths.length) return { ok: true, injected: 0 };
  await contents.debugger.sendCommand("DOM.setFileInputFiles", {
    files: paths.map((item) => String(item)),
    backendNodeId
  });
  return { ok: true, injected: paths.length };
}

function uploadPathKey(filePath) {
  return path.normalize(String(filePath || "")).toLowerCase();
}

function canonicalUploadFilePath(candidate) {
  const raw = String(candidate || "").trim();
  if (!raw) return "";
  try {
    const realPath = fs.realpathSync(raw);
    return fs.statSync(realPath).isFile() ? realPath : "";
  } catch {
    return "";
  }
}

function rememberApprovedUploadPaths(paths = []) {
  const now = Date.now();
  for (const candidate of Array.isArray(paths) ? paths : []) {
    const realPath = canonicalUploadFilePath(candidate);
    if (realPath) approvedUploadPaths.set(uploadPathKey(realPath), { path: realPath, approvedAt: now });
  }
}

function cleanupApprovedUploadPaths() {
  const cutoff = Date.now() - UPLOAD_APPROVAL_TTL_MS;
  for (const [key, entry] of approvedUploadPaths) {
    if (!entry || entry.approvedAt < cutoff || !fs.existsSync(entry.path)) approvedUploadPaths.delete(key);
  }
}

function validateUploadPaths(paths, taskFolder = "") {
  if (!Array.isArray(paths)) return { ok: false, error: "上传路径必须是数组" };
  if (!paths.length) return { ok: true, paths: [] };
  cleanupApprovedUploadPaths();
  const accepted = [];
  for (const candidate of paths) {
    const realPath = canonicalUploadFilePath(candidate);
    if (!realPath) return { ok: false, error: "上传文件不存在或不是文件" };
    const insideTaskFolder = Boolean(taskFolder && resolveContainedRealPath(taskFolder, realPath));
    const approval = approvedUploadPaths.get(uploadPathKey(realPath));
    if (!insideTaskFolder && !approval) {
      return { ok: false, error: "上传文件未通过工作台文件选择或当前任务目录校验" };
    }
    accepted.push(realPath);
  }
  return { ok: true, paths: accepted };
}

// 降级路径：浮层流程不可用时，直接弹系统选择器并注入，绝不让上传点击无响应
async function fallbackSystemChooser(contents, backendNodeId, mode) {
  try {
    const properties = ["openFile"];
    if (mode === "selectMultiple") properties.push("multiSelections");
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, { properties });
    if (result.canceled || !result.filePaths.length) return;
    rememberApprovedUploadPaths(result.filePaths);
    const validated = validateUploadPaths(result.filePaths, activeTaskFolder);
    if (validated.ok) await injectUploadFiles(contents, backendNodeId, validated.paths);
  } catch (error) {
    console.error("上传降级系统选择器失败:", error);
  }
}

function handleFileChooserOpened(contents, params = {}) {
  const backendNodeId = params.backendNodeId;
  if (!backendNodeId) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    fallbackSystemChooser(contents, backendNodeId, params.mode);
    return;
  }
  uploadRequestSeq += 1;
  const requestId = uploadRequestSeq;
  pendingUploadRequests.set(requestId, {
    contents,
    backendNodeId,
    mode: params.mode,
    taskFolder: activeTaskFolder
  });
  try {
    sendToRenderer("upload:choose-files", { requestId, mode: params.mode || "selectSingle" });
  } catch (error) {
    console.warn("上传拦截转发 renderer 失败，降级系统选择器:", error);
    pendingUploadRequests.delete(requestId);
    fallbackSystemChooser(contents, backendNodeId, params.mode);
  }
}

async function getWorkbenchCookies(details = {}, source = null) {
  const filter = { ...details };
  if (!/^https?:\/\//i.test(String(filter.url || ""))) return [];
  const targetSession = source?.cookies ? source : source?.session || (source?.tabId ? sessionForTabId(source.tabId, { create: false }) : null);
  if (!targetSession?.cookies) return [];
  try {
    return await targetSession.cookies.get(filter);
  } catch {
    return [];
  }
}

function trainingE2eMockOrigin() {
  if (process.env.PERSONAL_WORKBENCH_E2E !== "1") return "";
  try {
    const mock = new URL(String(process.env.PERSONAL_WORKBENCH_TRAINING_API_MOCK_URL || ""));
    const port = Number(mock.port);
    if (mock.protocol !== "http:" || mock.hostname !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535) return "";
    return mock.origin;
  } catch {
    return "";
  }
}

function trainingE2eMockAuth() {
  if (!trainingE2eMockOrigin()) return "";
  const value = String(process.env.PERSONAL_WORKBENCH_TRAINING_API_MOCK_AUTH || "").trim();
  return value && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value) ? value : "";
}

async function getExtensionAuth(source = null) {
  const mockAuth = trainingE2eMockAuth();
  if (mockAuth) {
    return { authorization: mockAuth, cookieHeader: `ai-poly=${mockAuth}` };
  }
  let cookies = await getWorkbenchCookies({ url: extensionAuthCookieUrl }, source);
  const mockOrigin = trainingE2eMockOrigin();
  if (!cookies.length && mockOrigin && source?.url) {
    try {
      if (new URL(source.url).origin === mockOrigin) {
        // E2E-only local training pages use the same tab-bound cookie store;
        // this keeps the test accounts distinct while production remains
        // pinned to the real platform origin above.
        cookies = await getWorkbenchCookies({ url: `${mockOrigin}/` }, source);
      }
    } catch {}
  }
  const authorization = cookies.find((cookie) => cookie.name === extensionAuthCookieName)?.value || "";
  return {
    authorization,
    cookieHeader: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ")
  };
}

function resolveExtensionApiUrl(endpoint = "") {
  const resolved = new URL(String(endpoint || "/"), extensionApiBaseUrl);
  if (resolved.origin !== extensionApiBaseUrl) {
    throw new Error("Unsupported extension API origin");
  }
  return resolved.toString();
}

async function requestExtensionApi(payload = {}, source = null) {
  const targetSession = source?.cookies ? source : source?.session || (source?.tabId ? sessionForTabId(source.tabId, { create: false }) : null);
  if (!targetSession?.cookies) {
    return { success: false, error: "扩展请求缺少明确的来源标签会话" };
  }
  const { authorization, cookieHeader } = await getExtensionAuth(targetSession);
  const endpoint = String(payload.endpoint || "");
  extensionDebugLog("api-request:start", {
    endpoint,
    method: payload.method || "GET",
    hasAuthorization: Boolean(authorization),
    cookieNames: cookieHeader
      ? cookieHeader.split(";").map((item) => item.trim().split("=")[0]).filter(Boolean)
      : [],
    bodyKeys: payload.body && typeof payload.body === "object" ? Object.keys(payload.body) : []
  });
  if (!authorization && !cookieHeader) {
    extensionDebugLog("api-request:no-auth", { endpoint });
    return { success: false, error: "Failed to get auth info" };
  }

  const headers = {
    "Content-Type": "application/json",
    ...(payload.headers && typeof payload.headers === "object" ? payload.headers : {})
  };
  if (authorization) headers.Authorization = authorization;
  if (cookieHeader) headers.Cookie = cookieHeader;

  try {
    const requestUrl = resolveExtensionApiUrl(endpoint);
    const response = await fetch(requestUrl, {
      method: payload.method || "GET",
      headers,
      body: payload.body ? JSON.stringify(payload.body) : undefined
    });
    const rawText = await response.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {}
    extensionDebugLog("api-request:response", {
      endpoint,
      status: response.status,
      ok: response.ok,
      responseKeys: data && typeof data === "object" ? Object.keys(data) : [],
      dataType: Array.isArray(data?.data) ? "data-array" : typeof data?.data,
      dataLength: Array.isArray(data?.data) ? data.data.length : null,
      code: data?.code ?? data?.status ?? null,
      message: data?.message ?? data?.msg ?? data?.error ?? null,
      textPreview: rawText.slice(0, 300)
    });
    if (!response.ok) return { success: false, error: `HTTP error: ${response.status}` };
    return { success: true, data };
  } catch (error) {
    extensionDebugLog("api-request:error", { endpoint, error: error?.message || String(error) });
    return { success: false, error: error?.message || String(error) };
  }
}

async function readResponseTextLimited(response, maxBytes) {
  if (!response?.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("平台响应超过允许大小");
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("平台响应超过允许大小");
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks).toString("utf8");
}

const TRAINING_WRITE_ENDPOINTS = new Set([
  "/teacher-course/abilityTrain/editConfiguration",
  "/teacher-course/abilityTrain/createScoreItem",
  "/teacher-course/abilityTrain/editScriptStep",
  "/teacher-course/abilityTrain/createScriptStep",
  "/teacher-course/abilityTrain/createScriptStepFlow",
  "/teacher-course/abilityTrain/editScriptStepFlow",
  "/ai-tools/image/generate"
]);

function trainingRequestUrl(validated) {
  const mockOrigin = trainingE2eMockOrigin();
  return mockOrigin ? `${mockOrigin}${validated.endpoint}` : validated.url;
}

async function requestTrainingApi(payload = {}, signal, options = {}) {
  if (TRAINING_WRITE_ENDPOINTS.has(String(payload.endpoint || "").trim()) && !options.allowWrite) {
    return { ok: false, error: "平台写操作必须通过工作台的显式确认流程" };
  }
  const source = options.sourceContext || (options.sourceSession
    ? { session: options.sourceSession, tabId: options.sourceTabId || "", url: options.sourceUrl || "" }
    : activeSourceContext());
  if (!source?.session || !source.tabId || !source.url) {
    return { ok: false, error: "训练请求缺少明确的来源标签会话" };
  }
  const validated = validateTrainingRequest(payload, source.url);
  if (!validated.ok) return { ok: false, error: validated.error };

  const { authorization, cookieHeader } = await getExtensionAuth(source);
  if (!authorization && !cookieHeader) {
    return { ok: false, error: "未检测到能力训练平台登录状态" };
  }

  extensionDebugLog("training-api-request:start", {
    endpoint: validated.endpoint,
    method: validated.method,
    requestBytes: validated.requestBytes,
    hasAuthorization: Boolean(authorization),
    cookieNames: cookieHeader
      ? cookieHeader.split(";").map((item) => item.trim().split("=")[0]).filter(Boolean)
      : []
  });

  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json"
  };
  if (authorization) headers.Authorization = authorization;
  if (cookieHeader) headers.Cookie = cookieHeader;

  try {
    const response = await fetch(trainingRequestUrl(validated), {
      method: validated.method,
      headers,
      body: validated.serializedBody,
      signal
    });
    const rawText = await readResponseTextLimited(response, MAX_TRAINING_RESPONSE_BYTES);
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      return { ok: false, error: "训练平台返回的不是 JSON", status: response.status };
    }
    extensionDebugLog("training-api-request:response", {
      endpoint: validated.endpoint,
      status: response.status,
      ok: response.ok,
      responseKeys: data && typeof data === "object" ? Object.keys(data).slice(0, 40) : [],
      dataType: Array.isArray(data?.data) ? "data-array" : typeof data?.data
    });
    if (!response.ok) return { ok: false, error: `训练平台请求失败（HTTP ${response.status}）`, status: response.status };
    return { ok: true, status: response.status, data };
  } catch (error) {
    const message = error?.name === "AbortError" ? "训练平台请求已取消" : error?.message || String(error);
    extensionDebugLog("training-api-request:error", { endpoint: validated.endpoint, error: message });
    return { ok: false, error: message, cancelled: error?.name === "AbortError" };
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".eot": "application/vnd.ms-fontobject",
    ".wasm": "application/wasm"
  };
  return map[ext] || "application/octet-stream";
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal server error" }));
      return;
    }
    const mime = getMimeType(filePath);
    res.writeHead(200, { "Content-Type": mime });
    res.end(data);
  });
}

function tokenCanAccessRoute(token, route) {
  if (token === sessionToken) return true;
  const localAppCapabilities = localAppAccessTokens.get(token);
  if (localAppCapabilities) return localAppCapabilities.routes.has(route);
  const capabilities = extensionTokenContext(token);
  if (!capabilities) return false;
  if (route === "/active-tab") return Boolean(capabilities.tabs);
  if (route === "/cookies") return Boolean(capabilities.cookies);
  if (route === "/extension-debug-log") return true;
  return false;
}

function extensionCanAccessUrl(capabilities, rawUrl) {
  if (!capabilities || !rawUrl) return false;
  let target;
  try { target = new URL(rawUrl); } catch { return false; }
  return capabilities.hostPermissions.some((permission) => {
    if (permission === "<all_urls>") return ["http:", "https:"].includes(target.protocol);
    const match = String(permission).match(/^(\*|https?):\/\/(\*\.)?([^/]+)\//i);
    if (!match) return false;
    if (match[1] !== "*" && `${match[1].toLowerCase()}:` !== target.protocol) return false;
    const allowedHost = match[3].toLowerCase();
    const targetHost = target.hostname.toLowerCase();
    return match[2] ? targetHost === allowedHost || targetHost.endsWith(`.${allowedHost}`) : targetHost === allowedHost;
  });
}

function resolveContainedRealPath(baseDir, candidatePath) {
  const realBase = fs.realpathSync(baseDir);
  const realTarget = fs.realpathSync(candidatePath);
  const baseWithSep = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
  if (realTarget !== realBase && !realTarget.startsWith(baseWithSep)) return null;
  return realTarget;
}

function broadcastToSse(eventName, payload) {
  const dataStr = JSON.stringify({ event: eventName, payload });
  sseClients.forEach((res) => {
    try {
      res.write(`event: message\ndata: ${dataStr}\n\n`);
    } catch (error) {
      console.warn("发送 SSE 消息失败:", error);
    }
  });
}

function getRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1e6) { // 1MB payload limit
        req.destroy();
        reject(new Error("Request payload too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", (err) => reject(err));
  });
}

function startLocalServer() {
  if (localServer) return;
  updateLocalServerStatus({ running: false, error: "" });

  localServer = http.createServer((req, res) => {
    void (async () => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url, `http://127.0.0.1:${localServerPort}`);
    const token = parsedUrl.searchParams.get("token") || req.headers["authorization"]?.split(" ")[1];

    const secureRoutes = ["/cookies", "/events", "/broadcast", "/state", "/tabs", "/active-tab", "/active-task", "/extension-debug-log"];
    if (secureRoutes.includes(parsedUrl.pathname)) {
      if (!tokenCanAccessRoute(token, parsedUrl.pathname)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
    }

    if (parsedUrl.pathname === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      });
      res.write(": ok\n\n");
      sseClients.push(res);

      req.on("close", () => {
        const idx = sseClients.indexOf(res);
        if (idx >= 0) {
          sseClients.splice(idx, 1);
        }
      });
      return;
    }

    if (parsedUrl.pathname === "/tabs") {
      sendJson(res, 200, allTabs);
      return;
    }

    if (parsedUrl.pathname === "/active-task") {
      sendJson(res, 200, { folderPath: activeTaskFolder });
      return;
    }

    if (parsedUrl.pathname === "/active-tab") {
      const tokenTabInfo = tabInfoForLocalServerToken(token);
      extensionDebugLog("local-server:active-tab", {
        hasUrl: Boolean(tokenTabInfo.url),
        url: tokenTabInfo.url || "",
        title: tokenTabInfo.title || "",
        tabId: tokenTabInfo.tabId || ""
      });
      sendJson(res, 200, tokenTabInfo);
      return;
    }

    if (parsedUrl.pathname === "/cookies") {
      const filter = {};
      const url = String(parsedUrl.searchParams.get("url") || "").trim();
      const name = parsedUrl.searchParams.get("name");
      if (!/^https?:\/\//i.test(url)) {
        sendJson(res, 400, { error: "Cookie URL is required and must use http or https" });
        return;
      }
      try {
        const parsedCookieUrl = new URL(url);
        if (!["http:", "https:"].includes(parsedCookieUrl.protocol) || !parsedCookieUrl.hostname) {
          sendJson(res, 400, { error: "Cookie URL is invalid" });
          return;
        }
      } catch {
        sendJson(res, 400, { error: "Cookie URL is invalid" });
        return;
      }
      filter.url = url;
      if (name) filter.name = name;
      const scopedCapabilities = token === sessionToken ? null : extensionAccessTokens.get(token);
      if (scopedCapabilities && !extensionCanAccessUrl(scopedCapabilities, url)) {
        sendJson(res, 403, { error: "Cookie host permission denied" });
        return;
      }
      const targetSession = sessionForLocalServerToken(token);
      if (!targetSession?.cookies) {
        sendJson(res, 409, { error: "Cookie 来源标签会话不可用" });
        return;
      }
      const cookies = await targetSession.cookies.get(filter);
      extensionDebugLog("local-server:cookies", {
        url: filter.url || "",
        name: filter.name || "",
        tabId: extensionTokenContext(token)?.tabId || activeTabInfo.tabId || "",
        count: cookies.length,
        cookieNames: cookies.map((cookie) => cookie.name)
      });
      sendJson(res, 200, cookies);
      return;
    }

    if (parsedUrl.pathname === "/extension-debug-log" && req.method === "POST") {
      try {
        const body = await getRequestBody(req);
        extensionDebugLog(
          String(body.event || "extension-background"),
          body.details && typeof body.details === "object" ? body.details : {}
        );
        sendJson(res, 200, { success: true });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (parsedUrl.pathname === "/broadcast" && req.method === "POST") {
      try {
        const body = await getRequestBody(req);
        broadcastToSse("broadcast", body);
        sendJson(res, 200, { success: true });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (parsedUrl.pathname === "/state") {
      if (req.method === "GET") {
        const key = parsedUrl.searchParams.get("key");
        const value = key ? sharedStateMap.get(key) : undefined;
        sendJson(res, 200, { key, value });
      } else if (req.method === "POST") {
        try {
          const body = await getRequestBody(req);
          if (body && body.key !== undefined) {
            sharedStateMap.set(body.key, body.value);
            broadcastToSse("state-changed", { key: body.key, value: body.value });
            sendJson(res, 200, { success: true });
          } else {
            sendJson(res, 400, { error: "Missing key in state body" });
          }
        } catch (err) {
          sendJson(res, 400, { error: err.message });
        }
      }
      return;
    }

    const localAppMatch = parsedUrl.pathname.match(/^\/local-apps\/([^/]+)\/(.*)$/);
    if (localAppMatch) {
      const tabId = localAppMatch[1];
      let relPath = decodeURIComponent(localAppMatch[2] || "");
      if (!relPath || relPath.endsWith("/")) {
        relPath += "index.html";
      }
      const baseDir = localAppsMap.get(tabId);
      if (!baseDir) {
        sendJson(res, 404, { error: "Local app directory not registered" });
        return;
      }
      
      const resolvedBase = path.resolve(baseDir);
      const targetPath = path.resolve(resolvedBase, relPath);
      const baseWithSep = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
      if (targetPath !== resolvedBase && !targetPath.startsWith(baseWithSep)) {
        sendJson(res, 403, { error: "Access denied" });
        return;
      }

      if (!fs.existsSync(targetPath)) {
        sendJson(res, 404, { error: "File not found" });
        return;
      }

      const realTargetPath = resolveContainedRealPath(resolvedBase, targetPath);
      if (!realTargetPath) {
        sendJson(res, 403, { error: "Access denied" });
        return;
      }

      const stat = fs.statSync(realTargetPath);
      if (stat.isDirectory()) {
        const indexPath = path.join(realTargetPath, "index.html");
        if (fs.existsSync(indexPath)) {
          const realIndexPath = resolveContainedRealPath(resolvedBase, indexPath);
          if (realIndexPath) serveFile(res, realIndexPath);
          else sendJson(res, 403, { error: "Access denied" });
        } else {
          sendJson(res, 404, { error: "Index file not found in directory" });
        }
        return;
      }

      serveFile(res, realTargetPath);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
    })().catch((error) => {
      console.error("Local server request failed:", error);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendJson(res, error instanceof URIError ? 400 : 500, {
        error: error instanceof URIError ? "Malformed URL encoding" : "Internal server error"
      });
    });
  });

  localServer.on("error", (error) => {
    extensionDebugLog("local-server:error", { port: localServerPort, error: error?.message || String(error) });
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    updateLocalServerStatus({ running: false, error: error?.message || String(error) });
    localServer = null;
  });
  localServer.listen(localServerPort, "127.0.0.1", () => {
    extensionDebugLog("local-server:listening", { port: localServerPort });
    updateLocalServerStatus({ running: true, error: "" });
  });

  heartbeatInterval = setInterval(() => {
    sseClients.forEach((res) => {
      try {
        res.write(": keepalive\n\n");
      } catch (e) {
        const idx = sseClients.indexOf(res);
        if (idx >= 0) sseClients.splice(idx, 1);
      }
    });
  }, 15000);
}

function stopLocalServer() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  sseClients.forEach((res) => {
    try {
      res.write("event: close\ndata: {}\n\n");
      res.end();
    } catch (e) {}
  });
  sseClients.length = 0;
  if (!localServer) {
    updateLocalServerStatus({ running: false });
    return;
  }
  localServer.close();
  localServer = null;
  updateLocalServerStatus({ running: false });
}


function stopTerminal() {
  if (terminalProcess) {
    terminalProcess.kill();
  }
  terminalProcess = null;
}

function ensureJsonArrayFile(filePath) {
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "[]", "utf8");
  }
}

function readWeeklyTasks() {
  ensureJsonArrayFile(weeklyTasksPath);
  const parsed = JSON.parse(fs.readFileSync(weeklyTasksPath, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("Weekly tasks file must contain a JSON array");
  return parsed;
}

function writeWeeklyTasks(tasks) {
  if (!Array.isArray(tasks)) throw new Error("Weekly tasks payload must be an array");
  fs.mkdirSync(path.dirname(weeklyTasksPath), { recursive: true });
  if (fs.existsSync(weeklyTasksPath)) {
    const current = JSON.parse(fs.readFileSync(weeklyTasksPath, "utf8"));
    if (!Array.isArray(current)) throw new Error("Refusing to overwrite an invalid weekly tasks file");
    const backupPath = path.join(app.getPath("userData"), "backups", "weekly_tasks.json");
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    fs.copyFileSync(weeklyTasksPath, backupPath);
  }
  const tempPath = `${weeklyTasksPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(tasks, null, 2), "utf8");
    fs.renameSync(tempPath, weeklyTasksPath);
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
  return tasks;
}

function readWeeklyReports() {
  const filePath = weeklyReportsPath();
  if (!fs.existsSync(filePath)) return [];
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("Weekly reports file must contain a JSON array");
  return parsed;
}

function writeWeeklyReports(reports) {
  if (!Array.isArray(reports)) throw new Error("Weekly reports payload must be an array");
  const filePath = weeklyReportsPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const current = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(current)) throw new Error("Refusing to overwrite an invalid weekly reports file");
    const backupPath = path.join(app.getPath("userData"), "backups", "weekly-reports.json");
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    fs.copyFileSync(filePath, backupPath);
  }
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(reports, null, 2), "utf8");
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
  return reports;
}

function safeDownloadName(filename) {
  const fallback = "download.bin";
  return path.basename(filename || fallback).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_") || fallback;
}

function safePathPart(value) {
  return String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 60) || "untitled";
}

// 已登记的测试页/评估页域名常量表（缺陷 #5）：仅这些来源的下载才允许走
// dialogue.json / eval_report 特殊归档与流水线推进；其余一切下载按通用规则处理
const PIPELINE_SOURCE_HOSTS = ["wl363eval.top"];

function isPipelineSourceUrl(rawUrl) {
  let candidate = String(rawUrl || "");
  if (candidate.startsWith("blob:")) candidate = candidate.slice(5);
  try {
    const host = new URL(candidate).hostname.toLowerCase();
    return PIPELINE_SOURCE_HOSTS.some((entry) => host === entry || host.endsWith(`.${entry}`));
  } catch {
    return false;
  }
}

function classifyDownload(filename, fromPipelineSource = false, expectedStep = "") {
  const lowerName = filename.toLowerCase();
  if (fromPipelineSource) {
    const chatArtifact = /^(dialogue|dialog|chat(?:[_ -]?log)?)(?:[_ -]?\d+)?\.(json|txt|md)$/i.test(lowerName);
    const reportArtifact = /^(eval(?:uation)?[_ -]?report|report)(?:[_ -]?\d+)?\.(pdf|html?)$/i.test(lowerName);
    if (["prepare", "testing"].includes(expectedStep) && chatArtifact) {
      return { type: "chat", folder: "chats" };
    }
    if (["evaluating", "report"].includes(expectedStep) && reportArtifact) {
      return { type: "report", folder: "reports" };
    }
  }
  return { type: "generic", folder: "downloads" };
}

// 工作台偏好：裁切方向 + 像素数，持久化到 userData/workbench-prefs.json
function workbenchPrefsPath() {
  return path.join(app.getPath("userData"), "workbench-prefs.json");
}

// platformFieldMap（V3.4 P1）：字段名 → CSS 选择器 的映射，用户可在偏好里编辑。
// 仅保留字符串键值对，过滤非法项，避免脏数据写入注入路径。
function normalizePlatformFieldMap(value) {
  const map = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [field, selector] of Object.entries(value)) {
      const key = String(field || "").trim();
      const sel = String(selector || "").trim();
      if (key && sel) map[key] = sel;
    }
  }
  return map;
}

function normalizeWeeklyReportDefaults(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    author: String(source.author || "").trim().slice(0, 80),
    titlePattern: String(source.titlePattern || "").trim().slice(0, 120)
  };
}

function normalizeWorkbenchPrefs(prefs = {}) {
  const side = ["bottom", "top", "right"].includes(prefs.cropSide) ? prefs.cropSide : "bottom";
  const pixels = Math.max(1, Math.min(2000, Math.round(Number(prefs.cropPixels) || 100)));
  const todoFilePath = typeof prefs.todoFilePath === "string" ? prefs.todoFilePath : "";
  const platformFieldMap = normalizePlatformFieldMap(prefs.platformFieldMap);
  const theme = ["sakura", "sky", "morning", "night"].includes(prefs.theme) ? prefs.theme : "morning";
  const weeklyReportDefaults = normalizeWeeklyReportDefaults(prefs.weeklyReportDefaults);
  const trainingAssistant = trainingLlmHelpers.normalizeTrainingAssistantConfig(prefs.trainingAssistant);
  const trainingCardConfig = trainingInjectionHelpers.normalizeCardConfig(prefs.trainingCardConfig);
  // 默认模型只存模型 ID（仅限 stableDefault 注册模型），API key 绝不入 prefs
  const llmDefaultModel = llmRegistry.normalizeDefaultModel(prefs.llmDefaultModel);
  return { cropSide: side, cropPixels: pixels, todoFilePath, platformFieldMap, theme, weeklyReportDefaults, trainingAssistant, trainingCardConfig, llmDefaultModel };
}

function saveWorkbenchPrefs(prefs) {
  const normalized = normalizeWorkbenchPrefs(prefs);
  try {
    fs.writeFileSync(workbenchPrefsPath(), JSON.stringify(normalized, null, 2));
  } catch (error) {
    console.warn("保存工作台偏好失败:", error);
  }
  return normalized;
}

function loadWorkbenchPrefs() {
  try {
    return normalizeWorkbenchPrefs(JSON.parse(fs.readFileSync(workbenchPrefsPath(), "utf8")));
  } catch {
    return normalizeWorkbenchPrefs();
  }
}

function trainingPromptHistoryPath() {
  return path.join(app.getPath("userData"), "training-prompt-history.json");
}

function loadTrainingPromptHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(trainingPromptHistoryPath(), "utf8"));
    return trainingCardHelpers.normalizeHistory(parsed);
  } catch {
    return [];
  }
}

function saveTrainingPromptHistory(entries) {
  const normalized = trainingCardHelpers.normalizeHistory(entries);
  try {
    fs.writeFileSync(trainingPromptHistoryPath(), JSON.stringify(normalized, null, 2));
  } catch (error) {
    console.warn("保存训练 Prompt 历史失败:", error?.message || String(error));
  }
  return normalized;
}

function trainingScriptHistoryPath() {
  return path.join(app.getPath("userData"), "training-script-history.json");
}

function loadTrainingScriptHistory() {
  try {
    return normalizeScriptHistory(JSON.parse(fs.readFileSync(trainingScriptHistoryPath(), "utf8")));
  } catch {
    return [];
  }
}

function saveTrainingScriptHistory(entries) {
  const normalized = normalizeScriptHistory(entries);
  try {
    fs.writeFileSync(trainingScriptHistoryPath(), JSON.stringify(normalized, null, 2), "utf8");
  } catch (error) {
    console.warn("保存剧本历史失败:", error?.message || String(error));
  }
  return normalized;
}

// ============ 公司模型网关密钥（M2）：仅主进程可见，safeStorage 加密落盘 ============
// 优先级：环境变量（开发/CI 覆盖，不写日志）> 会话内密钥 > 加密文件
// safeStorage 不可用时只允许会话内使用，绝不明文落盘（计划书 §6.1）
function llmSecretPath() {
  return path.join(app.getPath("userData"), "llm-secret.bin");
}

let llmSessionKey = "";
let llmRemoteModelIds = null; // 最近一次 /models 成功结果；失败保留旧值，本地注册表永不删除
const cardsGenerationControllers = new Map();

function readLlmApiKey() {
  const envKey = String(process.env.PERSONAL_WORKBENCH_LLM_API_KEY || "").trim();
  if (envKey) return envKey;
  if (llmSessionKey) return llmSessionKey;
  try {
    if (safeStorage.isEncryptionAvailable() && fs.existsSync(llmSecretPath())) {
      return safeStorage.decryptString(fs.readFileSync(llmSecretPath())).trim();
    }
  } catch (error) {
    console.warn("读取模型密钥失败:", error?.message);
  }
  return "";
}

function storeLlmApiKey(rawKey) {
  const key = String(rawKey || "").trim();
  if (!key || key.length < 8 || key.length > 512) return { ok: false, error: "key 长度不合法" };
  if (safeStorage.isEncryptionAvailable()) {
    try {
      fs.writeFileSync(llmSecretPath(), safeStorage.encryptString(key));
      llmSessionKey = "";
      return { ok: true, persisted: true };
    } catch {
      return { ok: false, error: "保存密钥失败" };
    }
  }
  llmSessionKey = key;
  return { ok: true, persisted: false };
}

function clearLlmApiKey() {
  llmSessionKey = "";
  try {
    fs.rmSync(llmSecretPath(), { force: true });
  } catch {
    // 文件不存在或删除失败都视为已清除会话态
  }
  return { ok: true };
}

// 客户端固定公司网关；不接受 renderer 传入的任何 Base URL。
// 唯一例外：E2E 假网关经环境变量注入，且只接受 127.0.0.1 回环地址（renderer 无法触达该变量）。
function llmBaseUrlOverride() {
  const raw = String(process.env.PERSONAL_WORKBENCH_LLM_BASE_URL || "");
  return raw.startsWith("http://127.0.0.1:") ? raw : "";
}
const llmClient = createLlmClient({ getApiKey: readLlmApiKey, baseUrl: llmBaseUrlOverride() || undefined });

// renderer 只能看到 configured 布尔与注册表快照，拿不到 key/密文/密钥路径
function llmConfigForRenderer() {
  return {
    configured: Boolean(readLlmApiKey()),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    defaultModel: loadWorkbenchPrefs().llmDefaultModel,
    models: llmRegistry.buildModelList(llmRemoteModelIds)
  };
}

function resolveConfiguredPathCandidate(candidate) {
  const raw = String(candidate || "").trim();
  if (!raw || path.extname(raw).toLowerCase() !== ".txt") return "";
  // 复用 safe-paths.resolveContained(realpath 比对),与 resolveTaskPath 统一守卫实现
  const resolved = resolveContained(null, candidate, { extensions: [".txt"] });
  if (!resolved) return "";
  try {
    return fs.statSync(resolved).isFile() ? resolved : "";
  } catch {
    return "";
  }
}

function resolveConfiguredTodoFilePath() {
  const candidate = String(loadWorkbenchPrefs().todoFilePath || "").trim();
  if (!candidate) return { path: "", error: "not-configured" };
  if (path.extname(candidate).toLowerCase() !== ".txt") return { path: "", error: "invalid-file-type" };
  const resolved = resolveConfiguredPathCandidate(candidate);
  return resolved ? { path: resolved, error: "" } : { path: "", error: "not-found" };
}

// temp/tasks 防穿越校验：合法返回真实绝对路径，否则返回 null（所有任务文件 IPC 统一走这里）
// 统一用 safe-paths.resolveContained(realpath 比对),杜绝 Windows junction/symlink 逃逸。
function resolveTaskPath(candidate) {
  const tasksRoot = path.resolve(downloadRoot, "tasks");
  return resolveContained(tasksRoot, candidate);
}

function cleanupTaskFolder(folderPath) {
  const target = resolveTaskPath(folderPath);
  if (!target || target === path.resolve(downloadRoot, "tasks")) return false;
  if (activeTaskFolder && path.resolve(activeTaskFolder) === target) {
    activeTaskFolder = "";
    activeTaskId = "";
    activeTaskStep = "idle";
    activeTaskSchool = "";
    activeTaskCourse = "";
    watchActiveTaskFolder();
    refreshUploadInterception();
    broadcastToSse("active-task-changed", { folderPath: "" });
  }
  if (!fs.existsSync(target)) return true;
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    console.warn("Failed to clean task folder:", error);
    return false;
  }
  return true;
}

// 活动任务文件夹监听：500ms 防抖推送托盘刷新
let taskFolderWatcher = null;
let taskFolderWatchTimer = null;
function watchActiveTaskFolder() {
  if (taskFolderWatcher) {
    try { taskFolderWatcher.close(); } catch {}
    taskFolderWatcher = null;
  }
  clearTimeout(taskFolderWatchTimer);
  if (!activeTaskFolder || !fs.existsSync(activeTaskFolder)) return;
  try {
    taskFolderWatcher = fs.watch(activeTaskFolder, { recursive: true }, () => {
      clearTimeout(taskFolderWatchTimer);
      taskFolderWatchTimer = setTimeout(() => {
        sendToRenderer("task-folder-changed", { folderPath: activeTaskFolder });
      }, 500);
    });
    // H1：FSWatcher 必须挂 error 监听——用户在资源管理器删除活动任务文件夹时
    // watcher 会发 error 事件，未捕获会冒泡成主进程 uncaughtException 崩溃。
    // 这里关闭失效 watcher 并清空活动任务，安全降级。
    taskFolderWatcher.on("error", (error) => {
      console.warn("任务文件夹监听异常，已停止监听:", error);
      try { taskFolderWatcher?.close(); } catch {}
      taskFolderWatcher = null;
      clearTimeout(taskFolderWatchTimer);
      if (activeTaskFolder && !fs.existsSync(activeTaskFolder)) {
        activeTaskFolder = "";
        activeTaskId = "";
        activeTaskStep = "idle";
        activeTaskSchool = "";
        activeTaskCourse = "";
        refreshUploadInterception();
        broadcastToSse("active-task-changed", { folderPath: activeTaskFolder });
      }
    });
  } catch (error) {
    console.warn("监听任务文件夹失败:", error);
  }
}

// 重名文件追加 " (2)"、" (3)" 后缀
function dedupeFileName(dir, filename) {
  const extension = path.extname(filename);
  const base = path.basename(filename, extension);
  let candidate = filename;
  let counter = 2;
  while (fs.existsSync(path.join(dir, candidate)) || inFlightDownloadPaths.has(path.resolve(dir, candidate))) {
    candidate = `${base} (${counter})${extension}`;
    counter += 1;
  }
  return candidate;
}

function installDownloadHandler(targetSession) {
  if (!targetSession?.on) return;
  targetSession.on("will-download", (_event, item, webContents) => {
    const filename = safeDownloadName(item.getFilename());
    const hasActiveTask = Boolean(activeTaskFolder);
    const downloadTaskId = hasActiveTask ? activeTaskId : "";
    const downloadTaskStep = hasActiveTask ? activeTaskStep : "idle";
    let pageUrl = "";
    try {
      pageUrl = webContents?.getURL?.() || "";
    } catch {}
    const fromPipelineSource = isPipelineSourceUrl(item.getURL()) || isPipelineSourceUrl(pageUrl);
    const classification = hasActiveTask
      ? classifyDownload(filename, fromPipelineSource, downloadTaskStep)
      : { type: "generic", folder: "downloads" };
    const extension = path.extname(filename) || ".bin";
    let saveDir;
    let archiveName;
    if (hasActiveTask) {
      // 活动任务期间：所有下载汇入任务文件夹；eval_report/dialogue 特殊归档命名优先
      saveDir = activeTaskFolder;
      fs.mkdirSync(saveDir, { recursive: true });
      const preferredName = {
        chat: "dialogue.json",
        report: `eval_report${extension}`
      }[classification.type];
      archiveName = preferredName ? dedupeFileName(saveDir, preferredName) : dedupeFileName(saveDir, filename);
    } else {
      // 无活动任务：按普通浏览器行为保存到系统下载目录。
      saveDir = app.getPath("downloads");
      fs.mkdirSync(saveDir, { recursive: true });
      archiveName = dedupeFileName(saveDir, filename);
    }
    const savePath = path.join(saveDir, archiveName);
    inFlightDownloadPaths.add(path.resolve(savePath));
    item.setSavePath(savePath);

    const captured = hasActiveTask;
    const notifySchool = activeTaskSchool;
    const notifyCourse = activeTaskCourse;
    item.once("done", (_doneEvent, state) => {
      inFlightDownloadPaths.delete(path.resolve(savePath));
      sendToRenderer("download-completed", {
        state,
        type: classification.type,
        path: savePath,
        filename: path.basename(savePath),
        originalFilename: filename,
        captured,
        taskId: downloadTaskId,
        taskStep: downloadTaskStep
      });
      // 仅活动任务的评估报告：窗口未聚焦时发系统通知；权限失败静默
      if (
        state === "completed"
        && classification.type === "report"
        && captured
        && mainWindow
        && !mainWindow.isFocused()
      ) {
        try {
          if (Notification.isSupported()) {
            const body = [notifySchool, notifyCourse].filter(Boolean).join(" ").trim()
              || path.basename(savePath);
            new Notification({
              title: "评估报告已就绪",
              body
            }).show();
          }
        } catch {
          // 通知失败不阻塞下载归档与 renderer toast
        }
      }
    });
  });
}

function extensionConfigPath() {
  return path.join(app.getPath("userData"), "extensions.json");
}

function readExtensionConfig() {
  const configPath = extensionConfigPath();
  if (!fs.existsSync(configPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function resolveExtensionPath(entry) {
  if (entry.path) return path.resolve(entry.path);
  if (!entry.id) return null;

  const profilesRoot = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "Google",
    "Chrome",
    "User Data"
  );
  if (!fs.existsSync(profilesRoot)) return null;

  const profiles = fs
    .readdirSync(profilesRoot, { withFileTypes: true })
    .filter((item) => item.isDirectory() && (item.name === "Default" || item.name.startsWith("Profile ")));

  for (const profile of profiles) {
    const root = path.join(profilesRoot, profile.name, "Extensions", entry.id);
    if (!fs.existsSync(root)) continue;
    const versions = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((item) => item.isDirectory())
      .map((item) => item.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (versions[0]) return path.join(root, versions[0]);
  }
  return null;
}

function readExtensionIcon(extensionPath, iconPath) {
  if (!iconPath) return "";
  const fullPath = path.resolve(extensionPath, iconPath);
  if (!fullPath.startsWith(`${path.resolve(extensionPath)}${path.sep}`) || !fs.existsSync(fullPath)) return "";
  const mimeType = {
    ".gif": "image/gif",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp"
  }[path.extname(fullPath).toLowerCase()];
  return mimeType ? `data:${mimeType};base64,${fs.readFileSync(fullPath).toString("base64")}` : "";
}

function getExtensionCapabilities(manifest = {}) {
  const permissions = new Set(Array.isArray(manifest.permissions) ? manifest.permissions : []);
  const hostPermissions = [
    ...(Array.isArray(manifest.host_permissions) ? manifest.host_permissions : []),
    ...[...permissions].filter((permission) => /^(<all_urls>|\*|https?:\/\/)/.test(permission))
  ];
  const polymasHostAccess = hostPermissions.some((permission) =>
    permission === "<all_urls>" || /polymas\.com/i.test(permission)
  );
  const capabilities = {
    tabs: permissions.has("tabs") || permissions.has("activeTab"),
    cookies: permissions.has("cookies") && hostPermissions.length > 0,
    api: false,
    hostPermissions
  };
  capabilities.api = polymasHostAccess && extensionCanAccessUrl(capabilities, extensionApiBaseUrl);
  return capabilities;
}

function extensionConfigKey(entry = {}, index = -1) {
  const configuredId = String(entry?.id || "").trim();
  if (configuredId) return `id:${configuredId}`;
  const configuredPath = String(entry?.path || "").trim();
  if (configuredPath) return `path:${path.resolve(configuredPath)}`;
  return `entry:${Number.isInteger(index) && index >= 0 ? index : "unknown"}`;
}

function resolveExtensionRelativePath(rootPath, relativePath) {
  const value = String(relativePath || "");
  if (!value || path.isAbsolute(value)) return null;
  const root = path.resolve(rootPath);
  const target = path.resolve(root, value);
  if (!target.startsWith(`${root}${path.sep}`)) return null;
  if (fs.existsSync(root) && fs.existsSync(target)) {
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(target);
    if (!realTarget.startsWith(`${realRoot}${path.sep}`)) return null;
  }
  return target;
}

function extensionStoragePolyfillSource(token, capabilities = {}) {
  return `;(() => {
  const chromeApi = globalThis.chrome = globalThis.chrome || {};
  const workbenchApiBase = "http://127.0.0.1:${localServerPort}";
  const workbenchToken = ${JSON.stringify(token)};
  const workbenchFetchJson = async (path) => {
    const response = await fetch(\`\${workbenchApiBase}\${path}\`, {
      headers: { Authorization: \`Bearer \${workbenchToken}\` }
    });
    if (!response.ok) throw new Error(\`Workbench API \${path} failed: \${response.status}\`);
    return response.json();
  };
  const workbenchDebugLog = (event, details = {}) => {
    fetch(\`\${workbenchApiBase}/extension-debug-log\`, {
      method: "POST",
      headers: {
        Authorization: \`Bearer \${workbenchToken}\`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ event, details })
    }).catch(() => {});
  };
  const asChromeAsync = (executor) => (...args) => {
    const callback = typeof args[args.length - 1] === "function" ? args.pop() : null;
    const promise = Promise.resolve().then(() => executor(...args));
    if (callback) {
      promise.then(
        (value) => callback(value),
        (error) => {
          chromeApi.runtime = chromeApi.runtime || {};
          chromeApi.runtime.lastError = { message: error?.message || String(error) };
          try { callback(); } finally { delete chromeApi.runtime.lastError; }
        }
      );
      return undefined;
    }
    return promise;
  };
  const listeners = new Set();
  const notify = (changes, areaName) => {
    for (const listener of listeners) {
      try { listener(changes, areaName); } catch {}
    }
  };
  const createArea = (areaName) => {
    const store = Object.create(null);
    return {
      get: asChromeAsync(async (keys) => {
        if (keys == null) return { ...store };
        if (typeof keys === "string") return { [keys]: store[keys] };
        if (Array.isArray(keys)) return keys.reduce((acc, key) => {
          acc[key] = store[key];
          return acc;
        }, {});
        if (typeof keys === "object") return Object.keys(keys).reduce((acc, key) => {
          acc[key] = Object.prototype.hasOwnProperty.call(store, key) ? store[key] : keys[key];
          return acc;
        }, {});
        return {};
      }),
      set: asChromeAsync(async (items = {}) => {
        const changes = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: store[key], newValue: value };
          store[key] = value;
        }
        notify(changes, areaName);
      }),
      remove: asChromeAsync(async (keys) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
      }),
      clear: asChromeAsync(async () => {
        for (const key of Object.keys(store)) delete store[key];
      }),
      setAccessLevel: asChromeAsync(async () => {})
    };
  };
  chromeApi.storage = chromeApi.storage || {};
  chromeApi.storage.local = chromeApi.storage.local || createArea("local");
  chromeApi.storage.sync = chromeApi.storage.sync || createArea("sync");
  chromeApi.storage.session = chromeApi.storage.session || createArea("session");
  chromeApi.storage.onChanged = chromeApi.storage.onChanged || {
    addListener(listener) { if (typeof listener === "function") listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
    hasListener(listener) { return listeners.has(listener); }
  };
  if (${Boolean(capabilities.tabs)}) {
  chromeApi.tabs = chromeApi.tabs || {};
  chromeApi.tabs.query = asChromeAsync(async () => {
    const tab = await workbenchFetchJson("/active-tab");
    const result = tab && tab.url
      ? [{ id: 9999, url: tab.url, title: tab.title || "", active: true, currentWindow: true }]
      : [];
    workbenchDebugLog("background-polyfill:tabs-query", { hasUrl: Boolean(tab && tab.url), count: result.length });
    return result;
  });
  chromeApi.tabs.onUpdated = chromeApi.tabs.onUpdated || {
    addListener() {},
    removeListener() {},
    hasListener() { return false; }
  };
  }
  if (${Boolean(capabilities.cookies)}) {
  chromeApi.cookies = chromeApi.cookies || {};
  chromeApi.cookies.getAll = asChromeAsync(async (details = {}) => {
    const params = new URLSearchParams();
    if (details.url) params.set("url", details.url);
    if (details.name) params.set("name", details.name);
    const cookies = await workbenchFetchJson(\`/cookies?\${params.toString()}\`);
    workbenchDebugLog("background-polyfill:cookies-get-all", {
      url: details.url || "",
      name: details.name || "",
      count: Array.isArray(cookies) ? cookies.length : 0,
      cookieNames: Array.isArray(cookies) ? cookies.map((cookie) => cookie.name) : []
    });
    return cookies;
  });
  chromeApi.cookies.get = asChromeAsync(async (details = {}) => {
    const cookies = await chromeApi.cookies.getAll(details);
    return cookies[0] || null;
  });
  }
})();`;
}

function prepareExtensionForElectron(extensionPath, manifest = {}, token, capabilities) {
  const backgroundScript = manifest.background?.service_worker || manifest.background?.scripts?.[0];
  if (!backgroundScript) return extensionPath;
  const sourceBackgroundPath = resolveExtensionRelativePath(extensionPath, backgroundScript);
  if (!sourceBackgroundPath) throw new Error("Extension background script escapes its directory");
  if (!fs.existsSync(sourceBackgroundPath)) return extensionPath;

  const hash = crypto
    .createHash("sha1")
    .update(`${extensionPath}\0${fs.statSync(sourceBackgroundPath).mtimeMs}`)
    .digest("hex")
    .slice(0, 12);
  const scopeKey = tabSessions.tabSessionKey(capabilities?.tabId) || "shared";
  const targetRoot = path.join(app.getPath("userData"), "extension-compat", hash, scopeKey);
  fs.rmSync(targetRoot, { recursive: true, force: true });
  fs.cpSync(extensionPath, targetRoot, { recursive: true });

  const targetBackgroundPath = resolveExtensionRelativePath(targetRoot, backgroundScript);
  if (!targetBackgroundPath) throw new Error("Extension background target escapes its directory");
  const backgroundSource = fs.readFileSync(targetBackgroundPath, "utf8");
  if (!backgroundSource.includes("workbench-electron-storage-polyfill")) {
    fs.writeFileSync(
      targetBackgroundPath,
      `/* workbench-electron-storage-polyfill */\n${extensionStoragePolyfillSource(token, capabilities)}\n${backgroundSource}`,
      "utf8"
    );
  }
  extensionDebugLog("extension:compat-prepared", { source: extensionPath, target: targetRoot, backgroundScript });
  return targetRoot;
}

async function loadConfiguredExtensions(entries = readExtensionConfig(), tabId = "", targetSession = null) {
  const results = [];
  const normalizedTabId = tabSessions.normalizeTabId(tabId);
  const scopedSession = targetSession || (normalizedTabId ? sessionForTabId(normalizedTabId, { create: false }) : null);
  if (!normalizedTabId || !scopedSession?.extensions) {
    return entries.map((entry, entryIndex) => ({ entry, entryIndex }))
      .filter(({ entry }) => entry && entry.enabled !== false)
      .map(({ entry, entryIndex }) => ({
        ...entry,
        configKey: extensionConfigKey(entry, entryIndex),
        ok: false,
        message: "标签会话尚未准备"
      }));
  }
  for (const [entryIndex, entry] of entries.entries()) {
    if (!entry || entry.enabled === false) continue;
    const configKey = extensionConfigKey(entry, entryIndex);
    const extensionPath = resolveExtensionPath(entry);
    if (!extensionPath || !fs.existsSync(extensionPath)) {
      results.push({ ...entry, configKey, ok: false, message: "未找到扩展目录" });
      continue;
    }
    let accessToken = "";
    try {
      const manifestPath = path.join(extensionPath, "manifest.json");
      const manifest = fs.existsSync(manifestPath)
        ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
        : {};
      const action = manifest.action || manifest.browser_action || {};
      const capabilities = getExtensionCapabilities(manifest);
      accessToken = crypto.randomBytes(24).toString("hex");
      const tokenContext = {
        ...capabilities,
        tabId: normalizedTabId,
        session: scopedSession,
        extensionId: ""
      };
      extensionAccessTokens.set(accessToken, tokenContext);
      const defaultIcon = typeof action.default_icon === "string"
        ? action.default_icon
        : action.default_icon?.["16"] || action.default_icon?.["32"] || manifest.icons?.["16"] || manifest.icons?.["32"] || "";
      const loadPath = prepareExtensionForElectron(extensionPath, manifest, accessToken, tokenContext);

      const extension = await scopedSession.extensions.loadExtension(loadPath, {
        allowFileAccess: true
      });
      extensionCapabilities.set(extension.id, capabilities);
      tokenContext.extensionId = extension.id;
      loadedExtensionTokens.set(`${normalizedTabId}:${extension.id}`, accessToken);
      results.push({
        ...entry,
        configKey,
        id: extension.id,
        ok: true,
        name: extension.name,
        version: extension.version,
        path: extensionPath,
        loadPath,
        popupPage: action.default_popup || manifest.side_panel?.default_path || manifest.options_page || manifest.options_ui?.page || "",
        defaultIcon,
        iconDataUrl: readExtensionIcon(extensionPath, defaultIcon),
        message: "已成功启用"
      });
    } catch (error) {
      if (accessToken) extensionAccessTokens.delete(accessToken);
      results.push({ ...entry, configKey, ok: false, path: extensionPath, message: error.message });
    }
  }
  return results;
}

async function unloadConfiguredExtensions(tabId = "") {
  const ids = tabId
    ? [tabSessions.normalizeTabId(tabId)].filter(Boolean)
    : [...tabSessionStates.keys()];
  for (const id of ids) {
    const state = tabSessionStates.get(id);
    const targetSession = state?.session;
    if (!targetSession?.extensions) continue;
    for (const extension of targetSession.extensions.getAllExtensions()) {
      try {
        await targetSession.extensions.removeExtension(extension.id);
      } catch {}
      const tokenKey = `${id}:${extension.id}`;
      const token = loadedExtensionTokens.get(tokenKey);
      if (token) extensionAccessTokens.delete(token);
      loadedExtensionTokens.delete(tokenKey);
      const remains = [...extensionAccessTokens.values()].some((entry) => entry.extensionId === extension.id);
      if (!remains) extensionCapabilities.delete(extension.id);
    }
    state.extensionsLoaded = false;
    extensionResultsByTabId.delete(id);
  }
}

async function loadConfiguredExtensionsForAllTabs(entries = readExtensionConfig()) {
  const firstResults = [];
  for (const [id, state] of tabSessionStates) {
    // A deleted tab keeps its session data on disk, but its extension
    // background must not be restarted by a later settings refresh.
    if (!tabInfoById.has(id)) continue;
    if (!state?.session || !state.session.extensions) continue;
    const loaded = await loadConfiguredExtensions(entries, id, state.session);
    state.extensionsLoaded = true;
    extensionResultsByTabId.set(id, loaded);
    if (!firstResults.length) firstResults.push(...loaded);
  }
  extensionResults = firstResults;
  return firstResults;
}

function installEmbedHeaderFilter(targetSession) {
  if (!targetSession?.webRequest) return;
  targetSession.webRequest.onHeadersReceived(
    { urls: ["http://*/*", "https://*/*"], types: ["subFrame"] },
    (details, callback) => {
      const responseHeaders = { ...details.responseHeaders };
      for (const name of Object.keys(responseHeaders)) {
        const normalized = name.toLowerCase();
        if (normalized === "x-frame-options" || normalized === "content-security-policy") {
          delete responseHeaders[name];
        }
      }
      callback({ cancel: false, responseHeaders });
    }
  );
}

function extensionIdFromIpcEvent(event) {
  const senderUrl = String(event?.senderFrame?.url || event?.sender?.getURL?.() || "");
  const match = senderUrl.match(/^chrome-extension:\/\/([a-p]{32})(?:\/|$)/i);
  return match ? match[1] : "";
}

function requireExtensionCapability(event, capability) {
  const extensionId = extensionIdFromIpcEvent(event);
  const loadedForSession = extensionId && [...extensionAccessTokens.values()].some((entry) =>
    entry.extensionId === extensionId && entry.session === event?.sender?.session
      && entry[capability]
  );
  if (!extensionId || !extensionCapabilities.get(extensionId)?.[capability] || !loadedForSession) {
    throw new Error(`Extension is not allowed to use ${capability}`);
  }
  return extensionId;
}

async function captureDiagnosticScreenshot() {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: "工作台窗口不可用" };
  try {
    let image = await mainWindow.webContents.capturePage();
    let buffer = image.toPNG();
    if (buffer.length > MAX_SCREENSHOT_BYTES) {
      const size = image.getSize();
      const width = Math.min(1920, Math.max(1, Number(size.width) || 1));
      image = image.resize({ width });
      buffer = image.toPNG();
    }
    if (buffer.length > MAX_SCREENSHOT_BYTES) return { ok: false, error: "截图超过大小上限" };
    return { ok: true, buffer, dataUrl: `data:image/png;base64,${buffer.toString("base64")}` };
  } catch (error) {
    return { ok: false, error: `截图失败：${error?.message || String(error)}` };
  }
}

function normalizeDiagnosticHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.slice(-12).map((item) => {
    const role = item?.role === "assistant" ? "assistant" : "user";
    const content = diagnosticsAi.redactText(String(item?.content || "").slice(0, 12000));
    return { role, content };
  }).filter((item) => item.content.trim());
}

function diagnosticRequestKey(senderId, requestId) {
  return `${Number(senderId) || 0}:${String(requestId || "").slice(0, 64)}`;
}

function diagnosticModelFromPayload(payload = {}) {
  const raw = String(payload.model || loadWorkbenchPrefs().llmDefaultModel || "").trim();
  const model = llmRegistry.sanitizeModelId(raw);
  if (!model || !llmRegistry.isKnownModelId(model)) return { ok: false, error: "未注册的模型，已拒绝诊断请求" };
  return { ok: true, model };
}

async function runDiagnosticAnalysis(event, payload = {}, { finalize = false } = {}) {
  if (!diagnosticsStore) return { ok: false, error: "诊断服务尚未就绪" };
  const incidentId = String(payload.incidentId || "").trim();
  const requestId = String(payload.requestId || `diagnostics-${Date.now()}-${crypto.randomUUID()}`).slice(0, 64);
  const incident = await diagnosticsStore.getIncident(incidentId);
  if (!incident) return { ok: false, error: "事件包不存在" };
  const modelResult = diagnosticModelFromPayload(payload);
  if (!modelResult.ok) return modelResult;
  const model = modelResult.model;
  const includeScreenshot = payload.includeScreenshot !== false;
  const includeSource = payload.includeSource !== false;
  const imageUrl = includeScreenshot
    ? incident.screenshotDataUrl || await diagnosticsStore.readScreenshotDataUrl(incidentId)
    : "";
  const key = diagnosticRequestKey(event.sender.id, requestId);
  diagnosticsAnalysisControllers.get(key)?.controller.abort(new Error("replaced"));
  const controller = new AbortController();
  diagnosticsAnalysisControllers.set(key, { senderId: event.sender.id, controller });
  const support = diagnosticsVisionSupport.get(model);
  const useVision = Boolean(imageUrl) && support !== false;
  const startedAt = Date.now();
  recordDiagnostic({
    level: "info",
    category: "ai",
    name: "diagnostics-analysis-start",
    correlationId: requestId,
    details: { incidentId, model, finalize, visionRequested: useVision }
  });
  const baseIncident = {
    ...incident,
    imageUrl,
    sourceSnippets: includeSource ? incident.sourceEvidence || [] : [],
    conversation: normalizeDiagnosticHistory(payload.history)
  };
  const question = diagnosticsAi.redactText(String(payload.message || "").slice(0, 12000));
  const makeMessages = (vision, fallback) => {
    const messages = diagnosticsAi.buildIncidentMessages(baseIncident, { vision, visionFallback: fallback });
    if (question || finalize) {
      messages.push({
        role: "user",
        content: finalize
          ? "请基于以上证据生成最终固定结构的 Markdown 修复建议。只给建议，不要修改任何文件。"
          : `用户补充问题：${question}`
      });
    }
    return messages;
  };
  try {
    let visionFallback = false;
    let result = await llmClient.chatCompletion({
      model,
      messages: makeMessages(useVision, false),
      temperature: 0.1,
      maxTokens: finalize ? 4096 : 2048,
      timeoutMs: 60000,
      signal: controller.signal
    });
    if (!result.ok && useVision && diagnosticsAi.shouldFallbackToText(result)) {
      diagnosticsVisionSupport.set(model, false);
      visionFallback = true;
      result = await llmClient.chatCompletion({
        model,
        messages: makeMessages(false, true),
        temperature: 0.1,
        maxTokens: finalize ? 4096 : 2048,
        timeoutMs: 60000,
        signal: controller.signal
      });
    } else if (result.ok && useVision) {
      diagnosticsVisionSupport.set(model, true);
    }
    const current = diagnosticsAnalysisControllers.get(key);
    if (!current || current.controller !== controller) {
      recordDiagnostic({ level: "warn", category: "ai", name: "diagnostics-analysis-late-response", correlationId: requestId, details: { incidentId, model, durationMs: Date.now() - startedAt } });
      return { ok: false, cancelled: true, error: "诊断响应已过期" };
    }
    if (!result.ok) {
      recordDiagnostic({ level: result.cancelled ? "info" : "warn", category: "ai", name: result.cancelled ? "diagnostics-analysis-cancelled" : "diagnostics-analysis-failed", correlationId: requestId, details: { incidentId, model, status: result.status, code: result.code, durationMs: Date.now() - startedAt } });
      return result;
    }
    const content = diagnosticsAi.redactText(String(result.content || "").slice(0, 64 * 1024));
    if (!content.trim()) {
      recordDiagnostic({ level: "warn", category: "ai", name: "diagnostics-analysis-empty", correlationId: requestId, details: { incidentId, model, durationMs: Date.now() - startedAt } });
      return { ok: false, error: "模型未返回诊断内容" };
    }
    if (finalize) {
      const validation = diagnosticsAi.validateReportText(content);
      if (!validation.valid) {
        recordDiagnostic({ level: "warn", category: "ai", name: "diagnostics-report-invalid", correlationId: requestId, details: { incidentId, model, missingSections: validation.missingSections.length, durationMs: Date.now() - startedAt } });
        return { ok: false, error: "模型报告未包含完整的固定章节", content: validation.text, missingSections: validation.missingSections };
      }
      const saved = await diagnosticsStore.updateIncidentReport(incidentId, validation.text);
      if (!saved.ok) return saved;
    }
    recordDiagnostic({ level: "info", category: "ai", name: "diagnostics-analysis-complete", correlationId: requestId, details: { incidentId, model, finalize, visionViewed: useVision && !visionFallback, visionFallback, durationMs: Date.now() - startedAt, status: "ok" } });
    return { ok: true, requestId, incidentId, model, content, visionViewed: useVision && !visionFallback, visionFallback };
  } finally {
    const current = diagnosticsAnalysisControllers.get(key);
    if (current?.controller === controller) diagnosticsAnalysisControllers.delete(key);
  }
}

function registerIpc() {
  const trainingRequestControllers = new Map();
  const trainingRequestKey = (senderId, requestId) => `${senderId}:${String(requestId || "").slice(0, 64)}`;

  ipcMain.on("terminal:start", (_event, size) => startTerminal(size));
  ipcMain.on("terminal:input", (_event, data) => {
    if (!terminalProcess) startTerminal();
    terminalProcess?.write(data);
  });
  ipcMain.on("terminal:resize", (_event, size) => {
    updateTerminalSize(size);
    if (!terminalProcess) return;
    terminalProcess.resize(lastTerminalSize.cols, lastTerminalSize.rows);
  });
  ipcMain.on("tab:active-update", (event, info = {}) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    const requestedTabId = tabSessions.normalizeTabId(info.tabId);
    const knownTab = requestedTabId ? tabInfoById.get(requestedTabId) : null;
    const webContentsId = Number.isInteger(Number(info.webContentsId)) && Number(info.webContentsId) > 0
      ? Number(info.webContentsId)
      : 0;
    if (requestedTabId && (!knownTab || !tabSessions.isWebTab(knownTab))) return;
    if (requestedTabId && webContentsId) {
      const targetState = tabSessionStates.get(requestedTabId);
      const targetContents = [...webviewContentsSet].find((contents) => contents.id === webContentsId);
      if (!targetState?.session || !targetContents || targetContents.session !== targetState.session) return;
    }
    activeTabInfo = {
      url: String(info.url || ""),
      title: String(info.title || ""),
      tabId: requestedTabId,
      webContentsId
    };
    if (requestedTabId) {
      tabInfoById.set(requestedTabId, { ...knownTab, ...activeTabInfo });
      if (webContentsId) tabIdByWebContentsId.set(webContentsId, requestedTabId);
    }
    broadcastToSse("active-tab-changed", activeTabInfo);
  });
  ipcMain.handle("task:active-update", (_event, info = {}) => {
    // 活动任务文件夹必须位于 temp/tasks 下，非法路径一律视为无活动任务
    const validated = info.folderPath ? resolveTaskPath(info.folderPath) : null;
    let isValidDirectory = false;
    try {
      isValidDirectory = Boolean(validated && fs.statSync(validated).isDirectory());
    } catch {}
    activeTaskFolder = isValidDirectory ? validated : "";
    activeTaskId = activeTaskFolder ? String(info.taskId || "") : "";
    activeTaskStep = activeTaskFolder ? String(info.step || "testing") : "idle";
    activeTaskSchool = activeTaskFolder ? String(info.school || "") : "";
    activeTaskCourse = activeTaskFolder ? String(info.course || "") : "";
    watchActiveTaskFolder();
    refreshUploadInterception();
    broadcastToSse("active-task-changed", { folderPath: activeTaskFolder });
    return {
      success: true,
      folderPath: activeTaskFolder,
      taskId: activeTaskId,
      step: activeTaskStep
    };
  });
  ipcMain.on("tabs:list-update", (event, list = []) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    allTabs = Array.isArray(list) ? list : [];
    const currentIds = new Set();
    for (const tab of allTabs) {
      const id = tabSessions.normalizeTabId(tab?.id);
      if (!id) continue;
      currentIds.add(id);
      tabInfoById.set(id, { ...tabInfoById.get(id), ...tab, tabId: id });
    }
    for (const id of tabInfoById.keys()) {
      if (!currentIds.has(id)) tabInfoById.delete(id);
    }
    broadcastToSse("tab-list-changed", allTabs);
  });
  ipcMain.handle("tab:session-prepare", async (event, list = []) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error: "标签会话准备仅允许可信工作台窗口调用" };
    }
    return prepareTabSessions(list);
  });
  ipcMain.handle("tab:session-register", (event, tabId, webContentsId) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error: "标签会话注册仅允许可信工作台窗口调用" };
    }
    const id = tabSessions.normalizeTabId(tabId);
    const contentsId = Number(webContentsId);
    if (!id || !tabSessionStates.has(id) || !contentsId || !Number.isInteger(contentsId)) {
      return { ok: false, error: "标签或 webContents 无效" };
    }
    const targetContents = [...webviewContentsSet].find((contents) => contents.id === contentsId);
    const targetState = tabSessionStates.get(id);
    if (!targetContents || !targetState?.session || targetContents.session !== targetState.session) {
      return { ok: false, error: "webContents 与标签会话不匹配" };
    }
    tabIdByWebContentsId.set(contentsId, id);
    return { ok: true, tabId: id, partition: tabSessions.partitionForTabId(id) };
  });
  ipcMain.handle("tab:session-info", (event, tabId) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error: "标签会话信息仅允许可信工作台窗口调用" };
    }
    const id = tabSessions.normalizeTabId(tabId);
    const state = id ? tabSessionStates.get(id) : null;
    if (!state?.session) return { ok: false, error: "标签会话尚未准备" };
    return { ok: true, tabId: id, partition: state.partition };
  });
  ipcMain.handle("local-server:status", () => ({ ...localServerStatus }));
  ipcMain.handle("tab:cleanup-resources", async (_event, tabId) => {
    const appInfo = runningDesktopApps.get(tabId);
    if (appInfo) {
      try {
        process.kill(appInfo.pid, 9);
      } catch (err) {
        if (appInfo.child) {
          try { appInfo.child.kill(); } catch (e) {}
        }
      }
      embeddedWindows.delete(tabId);
      embeddedWindowRects.delete(tabId);
      embeddedWindowPendingRects.delete(tabId);
      runningDesktopApps.delete(tabId);
    }
    const localId = String(tabId || "");
    try {
      await unloadConfiguredExtensions(localId);
    } catch (error) {
      console.warn("清理标签扩展后台失败:", error?.message || String(error));
    }
    localAppsMap.delete(localId);
    const localToken = localAppTokensByTabId.get(localId);
    if (localToken) localAppAccessTokens.delete(localToken);
    localAppTokensByTabId.delete(localId);
    for (const [contentsId, mappedTabId] of tabIdByWebContentsId) {
      if (mappedTabId === localId) tabIdByWebContentsId.delete(contentsId);
    }
    tabInfoById.delete(localId);
    if (tabSessions.normalizeTabId(activeTabInfo.tabId) === localId) {
      activeTabInfo = { url: "", title: "", tabId: "", webContentsId: 0 };
    }
    const ptyProcess = tabPtyProcesses.get(tabId);
    if (ptyProcess) {
      try {
        ptyProcess.kill();
      } catch (e) {}
      tabPtyProcesses.delete(tabId);
    }
    return { success: true };
  });
  ipcMain.handle("tasks:prepare-folder", (_event, task = {}) => {
    const folderName = [
      safePathPart(task.id),
      safePathPart(task.school),
      safePathPart(task.course)
    ].join("_");
    const folderPath = path.join(downloadRoot, "tasks", folderName);
    fs.mkdirSync(folderPath, { recursive: true });
    activeTaskFolder = folderPath;
    activeTaskId = String(task.id || "");
    activeTaskStep = "prepare";
    activeTaskSchool = String(task.school || "");
    activeTaskCourse = String(task.course || "");
    watchActiveTaskFolder();
    refreshUploadInterception();
    broadcastToSse("active-task-changed", { folderPath: activeTaskFolder });
    return folderPath;
  });
  ipcMain.handle("tasks:activate-folder", (_event, task = {}) => {
    const validated = task.folderPath ? resolveTaskPath(task.folderPath) : null;
    if (!validated || !fs.existsSync(validated) || !fs.statSync(validated).isDirectory()) {
      return { success: false, error: "Task folder is missing or invalid" };
    }
    return { success: true, folderPath: validated };
  });
  // 上传拦截浮层结果回传：paths 为空 = 用户取消（不注入，等同原生取消）
  ipcMain.handle("upload:resolve-files", async (_event, requestId, paths) => {
    const request = pendingUploadRequests.get(Number(requestId));
    if (!request) return { ok: false, error: "请求不存在或已处理" };
    pendingUploadRequests.delete(Number(requestId));
    if (request.contents.isDestroyed()) return { ok: false, error: "页面已关闭" };
    try {
      const validated = validateUploadPaths(paths, request.taskFolder);
      if (!validated.ok) return validated;
      return await injectUploadFiles(request.contents, request.backendNodeId, validated.paths);
    } catch (error) {
      console.error("上传文件注入失败:", error);
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle("tasks:cleanup-folder", (_event, folderPath) => {
    const res = cleanupTaskFolder(folderPath);
    broadcastToSse("active-task-changed", { folderPath: activeTaskFolder });
    return res;
  });
  // 打开任务产物文件夹：仅允许 temp/tasks 下的路径，防止路径穿越
  ipcMain.handle("tasks:open-folder", async (_event, folderPath) => {
    const target = resolveTaskPath(folderPath);
    if (!target || !fs.existsSync(target)) return false;
    return (await shell.openPath(target)) === "";
  });
  // 列出任务文件夹内文件名（任务舱产物检测用），同样限制在 temp/tasks 内
  ipcMain.handle("tasks:list-folder", (_event, folderPath) => {
    const target = resolveTaskPath(folderPath);
    if (!target || !fs.existsSync(target)) return [];
    try {
      return fs.readdirSync(target);
    } catch {
      return [];
    }
  });
  // 托盘文件列表：任务文件夹下全部文件（子文件夹仅展开一层，不递归深层）
  ipcMain.handle("tasks:list-files", (_event, folderPath) => {
    const target = resolveTaskPath(folderPath);
    if (!target || !fs.existsSync(target)) return [];
    const entries = [];
    const pushFile = (absPath, relPath) => {
      try {
        const stat = fs.statSync(absPath);
        if (stat.isDirectory()) return;
        entries.push({ name: path.basename(absPath), relPath, path: absPath, size: stat.size, mtime: stat.mtimeMs });
      } catch {}
    };
    try {
      for (const entry of fs.readdirSync(target)) {
        const absPath = path.join(target, entry);
        let stat;
        try { stat = fs.statSync(absPath); } catch { continue; }
        if (stat.isDirectory()) {
          try {
            for (const child of fs.readdirSync(absPath)) {
              pushFile(path.join(absPath, child), `${entry}/${child}`);
            }
          } catch {}
        } else {
          pushFile(absPath, entry);
        }
      }
    } catch {}
    return entries;
  });
  // 上传浮层 fallback：系统文件选择器（用户主动选择，结果直接回注 webview）
  ipcMain.handle("dialog:pick-files", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"]
    });
    if (result.canceled) return [];
    rememberApprovedUploadPaths(result.filePaths);
    return result.filePaths;
  });
  // 工作台偏好：读取 / 保存（持久化到 userData）
  ipcMain.handle("prefs:get-workbench", () => loadWorkbenchPrefs());
  ipcMain.handle("prefs:set-workbench", (_event, prefs) => {
    // todoFilePath 只由主进程文件选择器写入，renderer 传入的同名字段一律忽略。
    const current = loadWorkbenchPrefs();
    const next = prefs && typeof prefs === "object" && !Array.isArray(prefs) ? { ...prefs } : {};
    delete next.todoFilePath;
    return saveWorkbenchPrefs({ ...current, ...next, todoFilePath: current.todoFilePath });
  });
  // 选择待做任务.txt：系统对话框定位后写入偏好，之后一键直读
  ipcMain.handle("dialog:pick-todo-file", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile"],
      filters: [{ name: "文本文件", extensions: ["txt"] }]
    });
    if (result.canceled || !result.filePaths.length) return "";
    const picked = String(result.filePaths[0] || "");
    const resolved = path.extname(picked).toLowerCase() === ".txt" ? resolveConfiguredPathCandidate(picked) : "";
    if (!resolved) return "";
    saveWorkbenchPrefs({ ...loadWorkbenchPrefs(), todoFilePath: resolved });
    return resolved;
  });
  // 读取待做任务.txt：只允许读偏好中登记的这一个路径；UTF-8 + BOM 兼容；
  // 出现替换字符（U+FFFD）视为非 UTF-8 编码，提示用户转存，不做 GBK 转码（范围外）
  ipcMain.handle("tasks:read-todo-file", () => {
    const resolved = resolveConfiguredTodoFilePath();
    const todoPath = resolved.path;
    if (!todoPath) return { ok: false, error: resolved.error };
    let text;
    try {
      text = fs.readFileSync(todoPath, "utf8");
    } catch (error) {
      return { ok: false, error: `读取失败: ${error.message}`, path: todoPath };
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.includes("\uFFFD")) return { ok: false, error: "encoding", path: todoPath };
    return { ok: true, text, path: todoPath };
  });
  // 平台单字段试注入（V3.4 P1 预研）：对目标 webview 按 CSS 选择器注入一个字段值，
  // 验证 CDP/JS 注入路径可行。同时支持 input/textarea（value）与 contenteditable 富文本编辑器。
  // 仅试注入，不点击提交按钮（提交动作永远由用户人工确认）。
  ipcMain.handle("platform:test-inject", async (_event, payload = {}) => {
    const webContentsId = Number(payload.webContentsId);
    const selector = String(payload.selector || "").trim();
    const value = String(payload.value ?? "");
    if (!webContentsId || !selector) return { ok: false, error: "缺少目标页面或选择器" };
    const target = [...webviewContentsSet].find(
      (contents) => !contents.isDestroyed() && contents.id === webContentsId
    );
    if (!target) return { ok: false, error: "目标 webview 不存在或已销毁" };
    try {
      const result = await target.executeJavaScript(`
        (() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { ok: false, error: "未找到匹配选择器的元素" };
          const text = ${JSON.stringify(value)};
          el.focus();
          if (el.isContentEditable) {
            el.textContent = text;
            el.dispatchEvent(new InputEvent("input", { bubbles: true }));
            return { ok: true, kind: "contenteditable" };
          }
          if ("value" in el) {
            const setter = Object.getOwnPropertyDescriptor(el.__proto__, "value")?.set;
            if (setter) setter.call(el, text); else el.value = text;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, kind: el.tagName.toLowerCase() };
          }
          return { ok: false, error: "目标元素既非输入框也非可编辑区" };
        })();
      `, true);
      return result || { ok: false, error: "注入脚本无返回" };
    } catch (error) {
      return { ok: false, error: `注入失败: ${error.message}` };
    }
  });
  // 读取任务文件夹内文本文件（卡片舱 cards.md 用）：限制在 temp/tasks 内 + 2MB 上限
  ipcMain.handle("tasks:read-text-file", (_event, filePath) => {
    const target = resolveTaskPath(filePath);
    if (!target || !fs.existsSync(target)) return { ok: false, error: "文件不存在或越出任务目录" };
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile()) return { ok: false, error: "目标不是文件" };
      if (stat.size > 2 * 1024 * 1024) return { ok: false, error: "文件超过 2MB，疑似非文本产物" };
      let text = fs.readFileSync(target, "utf8");
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return { ok: true, text, mtime: stat.mtimeMs };
    } catch (error) {
      return { ok: false, error: `读取失败: ${error.message}` };
    }
  });
  // 写回待做任务.txt：只允许写偏好中登记的那一个 txt 路径 + 同目录 .bak（每次覆盖，保留最近一次）；
  // renderer 负责生成完整新文本（BOM/换行风格已在纯函数中保持），这里不做内容加工
  ipcMain.handle("tasks:write-todo-file", (_event, newText) => {
    const resolved = resolveConfiguredTodoFilePath();
    const todoPath = resolved.path;
    if (!todoPath) return { ok: false, error: resolved.error };
    if (typeof newText !== "string" || !newText.trim()) return { ok: false, error: "写回内容为空，已取消" };
    const backupPath = `${todoPath}.bak`;
    try {
      fs.copyFileSync(todoPath, backupPath);
    } catch (error) {
      return { ok: false, error: `备份失败，已取消写回: ${error.message}`, path: todoPath };
    }
    try {
      fs.writeFileSync(todoPath, newText, "utf8");
    } catch (error) {
      return { ok: false, error: `写入失败: ${error.message}`, path: todoPath };
    }
    return { ok: true, path: todoPath, backupPath };
  });
  // 图片裁切去水印：nativeImage 实现；裁切结果覆盖原文件（先写临时文件再 rename）
  // webp 源只能输出 png：覆盖为同主文件名 .png，并删除原 .webp
  ipcMain.handle("tasks:crop-image", (_event, filePath) => {
    const target = resolveTaskPath(filePath);
    if (!target || !fs.existsSync(target)) return { ok: false, error: "文件不存在或越出任务目录" };
    if (!/\.(png|jpe?g|webp)$/i.test(target)) return { ok: false, error: "仅支持 png/jpg/jpeg/webp 图片" };
    const prefs = loadWorkbenchPrefs();
    const image = nativeImage.createFromPath(target);
    if (image.isEmpty()) return { ok: false, error: "图片读取失败" };
    const { width, height } = image.getSize();
    const limit = prefs.cropSide === "right" ? width : height;
    const pixels = Math.min(prefs.cropPixels, limit - 1);
    if (pixels <= 0) return { ok: false, error: "图片尺寸过小，无法裁切" };
    const rect = { x: 0, y: 0, width, height };
    if (prefs.cropSide === "bottom") rect.height = height - pixels;
    else if (prefs.cropSide === "top") { rect.y = pixels; rect.height = height - pixels; }
    else rect.width = width - pixels;
    const cropped = image.crop(rect);
    const extension = path.extname(target);
    const dir = path.dirname(target);
    const base = path.basename(target, extension);
    // nativeImage 无法编码 webp，webp 源输出为 png 并替换原文件
    const outExtension = /\.jpe?g$/i.test(extension) ? extension : /\.webp$/i.test(extension) ? ".png" : extension;
    const finalPath = path.join(dir, `${base}${outExtension}`);
    const finalResolved = resolveTaskPath(finalPath);
    if (!finalResolved) return { ok: false, error: "输出路径越出任务目录" };
    const tempPath = path.join(dir, `.${base}.crop-tmp-${Date.now()}${outExtension}`);
    const tempResolved = resolveTaskPath(tempPath);
    if (!tempResolved) return { ok: false, error: "临时路径越出任务目录" };
    const buffer = /\.jpe?g$/i.test(outExtension) ? cropped.toJPEG(90) : cropped.toPNG();
    try {
      fs.writeFileSync(tempResolved, buffer);
      fs.renameSync(tempResolved, finalResolved);
      if (/\.webp$/i.test(extension) && path.resolve(target) !== path.resolve(finalResolved) && fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
      }
    } catch (error) {
      try { if (fs.existsSync(tempResolved)) fs.rmSync(tempResolved, { force: true }); } catch {}
      return { ok: false, error: `写入失败: ${error.message}` };
    }
    return { ok: true, path: finalResolved };
  });
  // 托盘文件操作：打开 / 资源管理器定位 / 重命名 / 删除，全部限制在 temp/tasks 内
  ipcMain.handle("tasks:file-action", async (_event, payload = {}) => {
    const target = resolveTaskPath(payload.filePath);
    if (!target || target === path.resolve(downloadRoot, "tasks") || !fs.existsSync(target)) {
      return { ok: false, error: "文件不存在或越出任务目录" };
    }
    const action = String(payload.action || "");
    if (action === "open") {
      const err = await shell.openPath(target);
      return err ? { ok: false, error: err } : { ok: true, path: target };
    }
    if (action === "reveal") {
      shell.showItemInFolder(target);
      return { ok: true, path: target };
    }
    if (action === "delete") {
      fs.rmSync(target, { recursive: true, force: true });
      return { ok: true };
    }
    if (action === "rename") {
      const rawName = String(payload.newName || "").trim();
      if (!rawName) return { ok: false, error: "新文件名不能为空" };
      if (rawName === "." || rawName === ".." || /[\\/:*?"<>|]/.test(rawName)) {
        return { ok: false, error: "文件名含非法字符" };
      }
      if (rawName.includes("\0")) return { ok: false, error: "文件名非法" };
      const dest = path.join(path.dirname(target), rawName);
      const destResolved = resolveTaskPath(dest);
      if (!destResolved) return { ok: false, error: "目标路径越出任务目录" };
      if (path.resolve(destResolved) === path.resolve(target)) {
        return { ok: true, path: target, name: path.basename(target) };
      }
      // 禁止改到其他任务文件夹：必须仍在原父目录下
      if (path.resolve(path.dirname(destResolved)) !== path.resolve(path.dirname(target))) {
        return { ok: false, error: "只能在同一任务文件夹内重命名" };
      }
      if (fs.existsSync(destResolved)) return { ok: false, error: "同目录已存在同名文件" };
      try {
        fs.renameSync(target, destResolved);
      } catch (error) {
        return { ok: false, error: `重命名失败: ${error.message}` };
      }
      return { ok: true, previousPath: target, path: destResolved, name: path.basename(destResolved) };
    }
    return { ok: false, error: "未知操作" };
  });
  ipcMain.handle("workbench:get-active-tab-info", (event) => {
    requireExtensionCapability(event, "tabs");
    return activeTabInfo;
  });
  ipcMain.handle("workbench:get-cookies", async (event, details = {}) => {
    const extensionId = requireExtensionCapability(event, "cookies");
    if (!extensionCanAccessUrl(extensionCapabilities.get(extensionId), details.url)) return [];
    return getWorkbenchCookies(details, event.sender.session);
  });
  ipcMain.on("workbench:extension-debug-log", (event, payload = {}) => {
    if (!extensionIdFromIpcEvent(event)) return;
    const { event: logEvent = "preload", details = {} } = payload && typeof payload === "object" ? payload : {};
    extensionDebugLog(String(logEvent), details && typeof details === "object" ? details : {});
  });
  ipcMain.handle("workbench:extension-api-request", async (event, payload = {}) => {
    const extensionId = requireExtensionCapability(event, "api");
    const tokenContext = [...extensionAccessTokens.values()].find((entry) =>
      entry.extensionId === extensionId && entry.session === event.sender.session
    );
    if (!tokenContext?.session || tokenContext.session !== event.sender.session) {
      return { success: false, error: "扩展请求来源标签会话不明确" };
    }
    return requestExtensionApi(payload, event.sender.session);
  });
  const handleExtensionProCommand = async (event, payload = {}) => {
    const extensionId = requireExtensionCapability(event, "tabs");
    const capabilities = extensionCapabilities.get(extensionId);
    const source = activeSourceContext();
    const extensionSession = event?.sender?.session;
    if (!source?.session || !extensionSession || source.session !== extensionSession) {
      return { success: false, error: "扩展请求来源标签会话不明确" };
    }
    if (!extensionCanAccessUrl(capabilities, source.url)) {
      return { success: false, error: "扩展没有当前 Pro 页面的主机权限" };
    }

    const context = parseTrainingUrl(source.url);
    if (!context.ok || !context.isTraining || !context.isPro) {
      return { success: false, error: "当前活动网页不是能力训练 Pro 页面" };
    }
    const command = normalizeProAutopilotCommand(payload, context);
    if (!command.ok) return { success: false, error: command.error };

    const targetId = Number(activeTabInfo.webContentsId);
    const target = [...webviewContentsSet].find(
      (contents) => !contents.isDestroyed() && contents.id === targetId
    );
    if (!target) return { success: false, error: "当前 Pro 页面尚未挂载到工作台" };
    const targetContext = parseTrainingUrl(target.getURL());
    if (!targetContext.ok || !targetContext.isPro || targetContext.trainTaskId !== context.trainTaskId) {
      return { success: false, error: "目标页面不是当前活动训练任务的 Pro 页面" };
    }

    try {
      const result = await target.executeJavaScript(buildProAutopilotCommandScript(command), true);
      if (!result?.ok) return { success: false, error: result?.error || "Pro 页面监听没有返回结果" };
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: `Pro 页面监听调用失败：${error?.message || String(error)}` };
    }
  };
  ipcMain.handle("workbench:extension-pro-command", handleExtensionProCommand);
  ipcMain.handle("workbench:extension-pro-v2-command", handleExtensionProCommand);
  ipcMain.handle("training:get-context", async () => {
    const source = activeSourceContext();
    if (!source) return { ok: false, error: "当前没有可用的网页标签会话" };
    const auth = await getExtensionAuth(source);
    return trainingContextForRenderer(
      source.url,
      activeTabInfo.title,
      Boolean(auth.authorization || auth.cookieHeader)
    );
  });
  ipcMain.handle("training:api-request", async (event, payload = {}) => {
    const requestId = typeof payload?.requestId === "string" && payload.requestId.trim()
      ? payload.requestId.trim().slice(0, 64)
      : `training-${Date.now()}-${crypto.randomUUID()}`;
    const key = trainingRequestKey(event.sender.id, requestId);
    const previous = trainingRequestControllers.get(key);
    previous?.controller.abort();
    const controller = new AbortController();
    trainingRequestControllers.set(key, { senderId: event.sender.id, controller });
    const source = activeSourceContext();
    try {
      return await requestTrainingApi(payload, controller.signal, { sourceContext: source });
    } finally {
      const current = trainingRequestControllers.get(key);
      if (current?.controller === controller) trainingRequestControllers.delete(key);
    }
  });
  ipcMain.handle("training:cancel-request", (event, requestId) => {
    const key = trainingRequestKey(event.sender.id, requestId);
    const current = trainingRequestControllers.get(key);
    if (!current || current.senderId !== event.sender.id) return { ok: true, cancelled: false };
    current.controller.abort();
    trainingRequestControllers.delete(key);
    return { ok: true, cancelled: true };
  });
  const trainingAnswerControllers = new Map();
  ipcMain.handle("training:generate-answer", async (event, payload = {}) => {
    const input = trainingLlmHelpers.normalizeTrainingAnswerInput(payload);
    if (!input.ok) return input;
    const source = activeSourceContext();
    if (!source?.session || !source.tabId || !source.url) {
      return { ok: false, error: "训练请求缺少明确的来源标签会话" };
    }
    const page = parseTrainingUrl(source.url);
    if (!page.isTraining) return { ok: false, error: "当前活动网页不是能力训练页面" };
    const model = loadWorkbenchPrefs().llmDefaultModel;
    if (!model || !llmRegistry.isKnownModelId(model)) {
      return { ok: false, error: "当前默认模型不可用，请先在偏好中选择已注册模型" };
    }
    const requestId = input.requestId || `training-answer-${Date.now()}-${crypto.randomUUID()}`;
    const key = trainingRequestKey(event.sender.id, requestId);
    trainingAnswerControllers.get(key)?.controller.abort();
    const controller = new AbortController();
    trainingAnswerControllers.set(key, { senderId: event.sender.id, controller });
    try {
      const prompt = trainingLlmHelpers.buildTrainingAnswerMessages({
        question: input.question,
        history: input.history,
        config: loadWorkbenchPrefs().trainingAssistant
      });
      if (!prompt.ok) return prompt;
      const result = await llmClient.chatCompletion({
        model,
        messages: prompt.messages,
        temperature: 0.7,
        maxTokens: 1024,
        timeoutMs: 60000,
        signal: controller.signal
      });
      if (!result.ok) return result;
      const content = trainingLlmHelpers.text(result.content, 64 * 1024);
      if (!content) return { ok: false, error: "模型未返回有效训练回答" };
      return { ok: true, content, model, profileId: prompt.profileId };
    } finally {
      const current = trainingAnswerControllers.get(key);
      if (current?.controller === controller) trainingAnswerControllers.delete(key);
    }
  });
  ipcMain.handle("training:cancel-answer", (event, requestId) => {
    const key = trainingRequestKey(event.sender.id, requestId);
    const current = trainingAnswerControllers.get(key);
    if (!current || current.senderId !== event.sender.id) return { ok: true, cancelled: false };
    current.controller.abort();
    trainingAnswerControllers.delete(key);
    return { ok: true, cancelled: true };
  });
  function findTrainingProWebContents(payload = {}) {
    const source = activeSourceContext();
    const context = parseTrainingUrl(source?.url || "");
    if (!context.ok || !context.isTraining || !context.isPro) {
      return { ok: false, error: "当前活动网页不是能力训练 Pro 页面" };
    }
    const webContentsId = Number(payload.webContentsId);
    const target = [...webviewContentsSet].find(
      (contents) => !contents.isDestroyed() && contents.id === webContentsId
    );
    if (!target) return { ok: false, error: "目标 Pro 页面不存在或已销毁" };
    if (!source?.session || target.session !== source.session) {
      return { ok: false, error: "目标 Pro 页面不属于当前来源标签会话" };
    }
    const targetContext = parseTrainingUrl(target.getURL());
    if (!targetContext.ok || !targetContext.isPro || targetContext.trainTaskId !== context.trainTaskId) {
      return { ok: false, error: "目标页面不是当前活动训练任务的 Pro 页面" };
    }
    return { ok: true, target, context };
  }
  async function executeTrainingProCommand(payload = {}) {
    const targetResult = findTrainingProWebContents(payload);
    if (!targetResult.ok) return targetResult;
    const command = normalizeProCommand(payload, targetResult.context);
    if (!command.ok) return command;
    let script;
    if (command.command === "install") script = buildProInstallScript();
    else if (command.command === "poll") script = buildProPollScript();
    else script = buildProCommandScript(command);
    try {
      const result = await targetResult.target.executeJavaScript(script, true);
      return result && typeof result === "object" ? result : { ok: false, error: "Pro 页面桥接没有返回结果" };
    } catch (error) {
      return { ok: false, error: `Pro 页面桥接执行失败：${error?.message || String(error)}` };
    }
  }
  ipcMain.handle("training:pro-command", (_event, payload = {}) => executeTrainingProCommand(payload));
  ipcMain.handle("training:pro-poll", (_event, payload = {}) => executeTrainingProCommand({ ...payload, command: "poll" }));
  ipcMain.handle("training:save-card-prompt", async (event, payload = {}) => {
    if (payload?.confirmed !== true) return { ok: false, error: "平台写回必须经过工作台的明确确认" };
    const source = activeSourceContext();
    const context = parseTrainingUrl(source?.url || "");
    if (!context.ok || !context.isTraining) return { ok: false, error: "当前活动网页不是能力训练页面" };
    const stepId = trainingLlmHelpers.text(payload.stepId, 256);
    if (/[\u0000-\u001f\u007f]/.test(stepId)) return { ok: false, error: "卡片 ID 含非法控制字符" };
    const prompt = trainingLlmHelpers.text(payload.prompt, trainingCardHelpers.MAX_PROMPT_BYTES);
    if (!stepId || !prompt) return { ok: false, error: "缺少卡片 ID 或提示词" };
    const query = await requestTrainingApi({
      endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
      method: "POST",
      body: { trainTaskId: context.trainTaskId, courseId: context.courseId || "", trainSubType: "ability" }
    }, undefined, { sourceContext: source });
    if (!query?.ok) return query;
    const card = trainingCardHelpers.normalizeRawCardList(query.data).find((entry) => entry.normalized.id === stepId);
    if (!card) return { ok: false, error: "平台未找到要保存的卡片" };
    const edit = trainingCardHelpers.buildCardEditBody(context, card.raw, prompt);
    if (!edit.ok) return edit;
    const result = await requestTrainingApi({
      endpoint: "/teacher-course/abilityTrain/editScriptStep",
      method: "POST",
      body: edit.body
    }, undefined, { allowWrite: true, sourceContext: source });
    return result?.ok ? { ok: true, stepId, prompt } : result;
  });
  const trainingPromptModifyControllers = new Map();
  ipcMain.handle("training:modify-prompts", async (event, payload = {}) => {
    const source = activeSourceContext();
    const context = parseTrainingUrl(source?.url || "");
    if (!context.ok || !context.isTraining) return { ok: false, error: "当前活动网页不是能力训练页面" };
    const input = trainingCardHelpers.normalizeModificationInput(payload);
    if (!input.ok) return input;
    const prompt = trainingCardHelpers.buildModificationMessages(input);
    if (!prompt.ok) return prompt;
    let model = loadWorkbenchPrefs().llmDefaultModel;
    const requestedModel = trainingLlmHelpers.text(payload.modelId, 120);
    if (requestedModel) {
      const clean = llmRegistry.sanitizeModelId(requestedModel);
      if (!clean || !llmRegistry.isKnownModelId(clean)) return { ok: false, error: "未注册的模型，已拒绝请求" };
      model = clean;
    }
    if (!model || !llmRegistry.isKnownModelId(model)) return { ok: false, error: "当前默认模型不可用" };
    const requestId = trainingLlmHelpers.text(payload.requestId, 64) || `training-prompt-${Date.now()}-${crypto.randomUUID()}`;
    const key = trainingRequestKey(event.sender.id, requestId);
    trainingPromptModifyControllers.get(key)?.controller.abort();
    const controller = new AbortController();
    trainingPromptModifyControllers.set(key, { senderId: event.sender.id, controller });
    try {
      const result = await llmClient.chatCompletion({
        model,
        messages: prompt.messages,
        temperature: 0.3,
        maxTokens: 8192,
        timeoutMs: 120000,
        signal: controller.signal
      });
      if (!result.ok) return result;
      const parsed = trainingCardHelpers.parseModificationResponse(result.content, input.selectedCards);
      return parsed.ok ? { ok: true, modifications: parsed.modifications, model } : parsed;
    } finally {
      const current = trainingPromptModifyControllers.get(key);
      if (current?.controller === controller) trainingPromptModifyControllers.delete(key);
    }
  });
  ipcMain.handle("training:cancel-prompt-modification", (event, requestId) => {
    const key = trainingRequestKey(event.sender.id, requestId);
    const current = trainingPromptModifyControllers.get(key);
    if (!current || current.senderId !== event.sender.id) return { ok: true, cancelled: false };
    current.controller.abort();
    trainingPromptModifyControllers.delete(key);
    return { ok: true, cancelled: true };
  });
  ipcMain.handle("training:export-session-docx", async (_event, payload = {}) => {
    const rawSession = payload?.session && typeof payload.session === "object" && !Array.isArray(payload.session)
      ? payload.session
      : {};
    const session = trainingAgentHelpers.normalizeTrainingSession(rawSession, rawSession.taskId || "");
    if (!session.messages.length) return { ok: false, error: "没有可导出的训练对话" };
    let buffer;
    try {
      buffer = await buildTrainingSessionDocx(session);
    } catch (error) {
      return { ok: false, error: `生成 DOCX 失败：${error?.message || String(error)}` };
    }
    const baseName = trainingAgentHelpers.trainingSessionDisplayName(session)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "training-session";
    if (process.env.PERSONAL_WORKBENCH_E2E === "1") {
      const testPath = path.join(downloadRoot, `${baseName}.docx`);
      try {
        fs.mkdirSync(downloadRoot, { recursive: true });
        fs.writeFileSync(testPath, buffer);
        return { ok: true, path: testPath, bytes: buffer.length, e2e: true };
      } catch (error) {
        return { ok: false, error: `写入测试 DOCX 失败：${error?.message || String(error)}` };
      }
    }
    const result = await dialog.showSaveDialog(mainWindow ?? undefined, {
      defaultPath: path.join(app.getPath("documents"), `${baseName}.docx`),
      filters: [{ name: "Word Document", extensions: ["docx"] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
    try {
      fs.writeFileSync(result.filePath, buffer);
      return { ok: true, path: result.filePath, bytes: buffer.length };
    } catch (error) {
      return { ok: false, error: `保存 DOCX 失败：${error?.message || String(error)}` };
    }
  });
  ipcMain.handle("training:export-prompts", async (_event, payload = {}) => {
    const context = parseTrainingUrl(activeTabInfo.url);
    if (!context.ok || !context.isTraining) return { ok: false, error: "当前活动网页不是能力训练页面" };
    const cards = trainingPromptExportHelpers.buildPromptExportFiles(payload?.cards);
    if (!cards.length) return { ok: false, error: "没有可导出的卡片 Prompt" };
    const subdirectory = trainingPromptExportHelpers.normalizeSubdirectory(payload?.subdirectory);
    if (!subdirectory.ok) return subdirectory;
    let baseDirectory = "";
    if (process.env.PERSONAL_WORKBENCH_E2E === "1") {
      baseDirectory = path.join(downloadRoot, "training-prompt-exports");
    } else {
      const selected = await dialog.showOpenDialog(mainWindow ?? undefined, {
        properties: ["openDirectory", "createDirectory"],
        title: "选择 Prompt 导出目录"
      });
      if (selected.canceled || !selected.filePaths?.[0]) return { ok: false, cancelled: true };
      baseDirectory = selected.filePaths[0];
    }
    const outputDirectory = path.resolve(baseDirectory, subdirectory.value || ".");
    try {
      fs.mkdirSync(outputDirectory, { recursive: true });
      const safeBase = resolveContained(null, baseDirectory);
      const safeOutput = resolveContained(safeBase, outputDirectory);
      if (!safeBase || !safeOutput) return { ok: false, error: "Prompt 导出目录不在允许范围内" };
    } catch (error) {
      return { ok: false, error: `创建 Prompt 导出目录失败：${error?.message || String(error)}` };
    }
    const completed = [];
    const failed = [];
    for (const card of cards) {
      try {
        fs.writeFileSync(path.join(outputDirectory, card.fileName), card.prompt, "utf8");
        completed.push(card.fileName);
      } catch (error) {
        failed.push({ stepId: card.stepId, error: error?.message || String(error) });
      }
    }
    return {
      ok: failed.length === 0,
      successCount: completed.length,
      failures: failed,
      files: completed,
      directory: outputDirectory,
      error: failed.length ? "部分 Prompt 导出失败" : ""
    };
  });
  ipcMain.handle("training:get-prompt-history", () => ({ ok: true, entries: loadTrainingPromptHistory() }));
  ipcMain.handle("training:save-prompt-history", (_event, entry = {}) => ({
    ok: true,
    entries: saveTrainingPromptHistory([...loadTrainingPromptHistory(), entry])
  }));
  ipcMain.handle("training:clear-prompt-history", () => {
    saveTrainingPromptHistory([]);
    return { ok: true };
  });
  ipcMain.handle("training:delete-prompt-history", (_event, historyId) => {
    const id = trainingLlmHelpers.text(historyId, 96);
    const next = loadTrainingPromptHistory().filter((entry) => entry.id !== id);
    return { ok: true, entries: saveTrainingPromptHistory(next) };
  });

  function currentTrainingWriteContext(source = activeSourceContext()) {
    if (!source?.session || !source.tabId || !source.url) {
      return { ok: false, error: "训练请求缺少明确的来源标签会话" };
    }
    const context = parseTrainingUrl(source.url);
    if (!context.ok || !context.isTraining) return { ok: false, error: "当前活动网页不是能力训练页面" };
    if (context.isPro) return { ok: false, error: "能力训练 Pro 页面暂不支持普通卡片注入" };
    return { ok: true, context };
  }

  function trainingRandomId() {
    return `pw-${crypto.randomBytes(16).toString("base64url")}`.slice(0, 64);
  }

  function findNestedString(value, keys, depth = 0) {
    if (depth > 5 || value === null || value === undefined) return "";
    if (typeof value === "object") {
      for (const key of keys) {
        const candidate = value[key];
        if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
        if (typeof candidate === "number") return String(candidate);
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findNestedString(item, keys, depth + 1);
          if (found) return found;
        }
      } else {
        for (const item of Object.values(value)) {
          const found = findNestedString(item, keys, depth + 1);
          if (found) return found;
        }
      }
    }
    return "";
  }

  async function prepareTrainingInjection(payload = {}, source = activeSourceContext()) {
    const contextResult = currentTrainingWriteContext(source);
    if (!contextResult.ok) return contextResult;
    const input = trainingInjectionHelpers.normalizeInjectionInput(payload);
    if (!input.ok) return input;
    const stepsResult = await requestTrainingApi({
      endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
      method: "POST",
      body: {
        trainTaskId: contextResult.context.trainTaskId,
        courseId: contextResult.context.courseId || "",
        trainSubType: "ability"
      }
    }, undefined, { sourceContext: source });
    if (!stepsResult?.ok) return stepsResult;
    const currentSteps = trainingInjectionHelpers.findStartEndNodes(stepsResult.data);
    const plan = trainingInjectionHelpers.buildInjectionPlan(
      input,
      contextResult.context,
      currentSteps,
      trainingRandomId
    );
    return plan.ok ? { ok: true, context: contextResult.context, input, plan } : plan;
  }

  ipcMain.handle("training:read-cards-document", () => {
    if (!activeTaskFolder) return { ok: false, error: "请先执行并激活一个任务" };
    const target = resolveTaskPath(path.join(activeTaskFolder, "cards.md"));
    if (!target || !fs.existsSync(target)) return { ok: false, error: "当前活动任务没有 cards.md" };
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile()) return { ok: false, error: "cards.md 不是普通文件" };
      if (stat.size > trainingInjectionHelpers.MAX_CARDS_MARKDOWN_BYTES) return { ok: false, error: "cards.md 超过 2 MiB" };
      return { ok: true, text: fs.readFileSync(target, "utf8").replace(/^\uFEFF/, ""), path: target };
    } catch (error) {
      return { ok: false, error: `读取 cards.md 失败: ${error?.message || String(error)}` };
    }
  });

  ipcMain.handle("training:get-platform-config", async () => {
    const source = activeSourceContext();
    const contextResult = currentTrainingWriteContext(source);
    if (!contextResult.ok) return contextResult;
    const auth = await getExtensionAuth(source);
    const [configResult, stepsResult] = await Promise.all([
      requestTrainingApi({
        endpoint: "/teacher-course/abilityTrain/queryConfiguration",
        method: "POST",
        body: { trainTaskId: contextResult.context.trainTaskId }
      }, undefined, { sourceContext: source }),
      requestTrainingApi({
        endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
        method: "POST",
        body: { trainTaskId: contextResult.context.trainTaskId, courseId: contextResult.context.courseId || "", trainSubType: "ability" }
      }, undefined, { sourceContext: source })
    ]);
    if (!configResult?.ok && !stepsResult?.ok) return { ok: false, error: configResult?.error || stepsResult?.error || "读取平台配置失败" };
    const nodes = stepsResult?.ok ? trainingInjectionHelpers.findStartEndNodes(stepsResult.data) : {};
    return {
      ok: true,
      trainTaskId: contextResult.context.trainTaskId,
      courseId: contextResult.context.courseId,
      taskName: findNestedString(configResult?.data, ["taskName", "trainTaskName", "name"]),
      description: findNestedString(configResult?.data, ["description", "taskDescription"]),
      startNodeId: nodes.startNodeId || "",
      endNodeId: nodes.endNodeId || "",
      authenticated: Boolean(auth.authorization || auth.cookieHeader)
    };
  });

  ipcMain.handle("training:preview-injection", async (_event, payload = {}) => {
    const source = activeSourceContext();
    const prepared = await prepareTrainingInjection(payload, source);
    if (!prepared.ok) return prepared;
    const { plan } = prepared;
    return {
      ok: true,
      summary: plan.summary,
      taskName: plan.taskName,
      taskDescription: plan.taskDescription,
      steps: plan.nodes.map((node) => ({ id: node.id, name: node.card.name, stageNum: node.card.stageNum })),
      evaluationItems: plan.evaluationItems.map((item) => ({ ...item })),
      warnings: ["预览不会写入平台；确认后主进程会按顺序创建节点、连线和评价项。"]
    };
  });

  ipcMain.handle("training:apply-injection", async (_event, payload = {}) => {
    if (payload?.confirmed !== true) return { ok: false, error: "平台注入必须经过工作台的明确确认" };
    const source = activeSourceContext();
    const prepared = await prepareTrainingInjection(payload, source);
    if (!prepared.ok) return prepared;
    const { context, plan } = prepared;
    const completed = [];
    const createdStepIds = [];
    const fail = (error) => ({
      ok: false,
      partial: completed.length > 0,
      error,
      completed,
      createdStepIds,
      summary: plan.summary
    });

    const configResult = await requestTrainingApi({
      endpoint: "/teacher-course/abilityTrain/editConfiguration",
      method: "POST",
      body: plan.configBody
    }, undefined, { allowWrite: true, sourceContext: source });
    if (!configResult?.ok) return fail(`更新平台任务配置失败：${configResult?.error || "未知错误"}`);
    completed.push("configuration");

    for (const node of plan.nodes) {
      const result = await requestTrainingApi({
        endpoint: "/teacher-course/abilityTrain/createScriptStep",
        method: "POST",
        body: node.body
      }, undefined, { allowWrite: true, sourceContext: source });
      if (!result?.ok) return fail(`创建节点「${node.card.name}」失败：${result?.error || "未知错误"}`);
      createdStepIds.push(node.id);
      completed.push(`node:${node.id}`);
    }

    for (const flow of plan.flows) {
      const result = await requestTrainingApi({
        endpoint: "/teacher-course/abilityTrain/createScriptStepFlow",
        method: "POST",
        body: flow.createBody
      }, undefined, { allowWrite: true, sourceContext: source });
      if (!result?.ok) return fail(`创建连线失败：${result?.error || "未知错误"}`);
      const actualFlowId = findNestedString(result.data, ["flowId", "id"]) || flow.flowId;
      if (flow.editBody) {
        const editBody = { ...flow.editBody, flowId: actualFlowId };
        const editResult = await requestTrainingApi({
          endpoint: "/teacher-course/abilityTrain/editScriptStepFlow",
          method: "POST",
          body: editBody
        }, undefined, { allowWrite: true, sourceContext: source });
        if (!editResult?.ok) return fail(`写入连线过渡提示失败：${editResult?.error || "未知错误"}`);
      }
      completed.push(`flow:${actualFlowId}`);
    }

    let scoreCount = 0;
    for (const item of plan.evaluationItems) {
      const result = await requestTrainingApi({
        endpoint: "/teacher-course/abilityTrain/createScoreItem",
        method: "POST",
        body: trainingInjectionHelpers.buildScoreItemBody(context, item)
      }, undefined, { allowWrite: true, sourceContext: source });
      if (!result?.ok) return fail(`创建评价项「${item.itemName}」失败：${result?.error || "未知错误"}`);
      scoreCount += 1;
      completed.push(`evaluation:${item.itemName}`);
    }
    return {
      ok: true,
      summary: { ...plan.summary, evaluationCount: scoreCount },
      createdStepIds,
      steps: plan.nodes.map((node) => ({ id: node.id, name: node.card.name, stageNum: node.card.stageNum }))
    };
  });

  ipcMain.handle("training:generate-backgrounds", async (_event, payload = {}) => {
    if (payload?.confirmed !== true) return { ok: false, error: "背景图写回必须经过工作台的明确确认" };
    const source = activeSourceContext();
    const contextResult = currentTrainingWriteContext(source);
    if (!contextResult.ok) return contextResult;
    const selected = Array.isArray(payload.steps) ? payload.steps.slice(0, trainingInjectionHelpers.MAX_INJECT_CARDS) : [];
    const ids = selected.map((step) => String(step?.id || "").trim().slice(0, 256)).filter(Boolean);
    if (!ids.length) return { ok: false, error: "请先选择已注入的训练节点" };
    const query = await requestTrainingApi({
      endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
      method: "POST",
      body: { trainTaskId: contextResult.context.trainTaskId, courseId: contextResult.context.courseId || "", trainSubType: "ability" }
    }, undefined, { sourceContext: source });
    if (!query?.ok) return query;
    const rawSteps = trainingInjectionHelpers.extractTrainingSteps(query.data);
    const byId = new Map(rawSteps.map((step) => [step.id, step.raw]));
    const failed = [];
    const completed = [];
    for (const id of ids) {
      const raw = byId.get(id);
      if (!raw || ["SCRIPT_START", "SCRIPT_END"].includes(trainingInjectionHelpers.extractTrainingSteps([raw])[0]?.type)) {
        failed.push({ id, error: "平台未找到可编辑的训练节点" });
        continue;
      }
      const detail = raw.stepDetailDTO || raw.detail || raw;
      const image = await requestTrainingApi({
        endpoint: "/ai-tools/image/generate",
        method: "POST",
        body: {
          trainName: String(payload.trainName || "训练任务").trim().slice(0, 256),
          trainDescription: String(payload.trainDescription || "").trim().slice(0, 4000),
          stageName: String(detail.stepName || "").trim().slice(0, 256),
          stageDescription: String(detail.description || "").trim().slice(0, 4000)
        }
      }, undefined, { allowWrite: true, sourceContext: source });
      if (!image?.ok) {
        failed.push({ id, error: image?.error || "图片生成失败" });
        continue;
      }
      const imageRef = trainingInjectionHelpers.extractImageReference(image.data);
      const edit = trainingInjectionHelpers.buildBackgroundEditBody(raw, imageRef);
      if (!edit.ok) {
        failed.push({ id, error: edit.error });
        continue;
      }
      const saved = await requestTrainingApi({
        endpoint: "/teacher-course/abilityTrain/editScriptStep",
        method: "POST",
        body: edit.body
      }, undefined, { allowWrite: true, sourceContext: source });
      if (!saved?.ok) failed.push({ id, error: saved?.error || "图片写回失败" });
      else completed.push(id);
    }
    return { ok: failed.length === 0, total: ids.length, okCount: completed.length, completed, failed, error: failed.length ? "部分背景图生成或写回失败" : "" };
  });
  ipcMain.handle("tasks:read-weekly", () => readWeeklyTasks());
  ipcMain.handle("tasks:write-weekly", (_event, tasks) => writeWeeklyTasks(tasks));

  // ===== 只读诊断中心：日志/证据/AI 均由主进程受限控制 =====
  const isMainRendererEvent = (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
  ipcMain.on("diagnostics:record", (event, payload = {}) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return;
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    recordDiagnostic({
      source: "renderer",
      level: input.level,
      category: input.category,
      name: input.name,
      message: input.message,
      correlationId: input.correlationId,
      context: input.context,
      details: input.details
    });
  });
  ipcMain.handle("diagnostics:query", async (event, filters = {}) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    await diagnosticsStore.loadEvents();
    const input = filters && typeof filters === "object" && !Array.isArray(filters) ? filters : {};
    return { ok: true, events: diagnosticsStore.query({
      level: input.level,
      source: input.source,
      category: input.category,
      search: input.search,
      query: input.search,
      from: input.from,
      to: input.to,
      limit: input.limit
    }) };
  });
  ipcMain.handle("diagnostics:create-incident", async (event, payload = {}) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    const screenshot = input.includeScreenshot === false ? { ok: false, error: "用户未选择截图" } : await captureDiagnosticScreenshot();
    const incident = await diagnosticsStore.createIncident({
      description: input.description,
      lookbackMinutes: input.lookbackMinutes,
      includeScreenshot: input.includeScreenshot !== false && screenshot.ok,
      screenshotDataUrl: screenshot.ok ? screenshot.dataUrl : "",
      screenshotBuffer: screenshot.ok ? screenshot.buffer : null,
      stateSnapshot: input.stateSnapshot,
      domSnapshot: input.domSnapshot,
      webviewMeta: input.webviewMeta,
      sourceHints: input.sourceHints,
      includeSource: input.includeSource !== false
    });
    if (!incident) return { ok: false, error: "事件包创建失败" };
    return {
      ok: true,
      incident: {
        ...incident,
        screenshotError: input.includeScreenshot === false ? "" : screenshot.ok ? "" : screenshot.error
      }
    };
  });
  ipcMain.handle("diagnostics:get-incident", async (event, incidentId) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    const incident = await diagnosticsStore.getIncident(incidentId);
    if (!incident) return { ok: false, error: "事件包不存在" };
    if (!incident.screenshotDataUrl && incident.screenshotIncluded) {
      incident.screenshotDataUrl = await diagnosticsStore.readScreenshotDataUrl(incident.id);
    }
    return { ok: true, incident };
  });
  ipcMain.handle("diagnostics:update-incident-description", async (event, payload = {}) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return diagnosticsStore.updateIncidentDescription(
      String(input.incidentId || "").slice(0, 80),
      String(input.description || "").slice(0, 16000)
    );
  });
  ipcMain.handle("diagnostics:share-incident", async (event, payload = {}) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return diagnosticsStore.shareIncident(String(input.incidentId || "").slice(0, 80), {
      description: String(input.description || "").slice(0, 16000),
      includeScreenshot: input.includeScreenshot !== false,
      includeSource: input.includeSource !== false
    });
  });
  ipcMain.handle("diagnostics:share-status", async (event) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { active: false };
    return diagnosticsStore.getShareStatus();
  });
  ipcMain.handle("diagnostics:revoke-share", async (event) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    return diagnosticsStore.revokeShare();
  });
  ipcMain.handle("diagnostics:analyze", async (event, payload = {}) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "诊断访问被拒绝" };
    return runDiagnosticAnalysis(event, payload, { finalize: false });
  });
  ipcMain.handle("diagnostics:cancel-analysis", (event, requestId) => {
    const key = diagnosticRequestKey(event.sender.id, requestId);
    const entry = diagnosticsAnalysisControllers.get(key);
    if (!entry || entry.senderId !== event.sender.id) return { ok: true, cancelled: false };
    entry.controller.abort(new Error("cancelled"));
    diagnosticsAnalysisControllers.delete(key);
    return { ok: true, cancelled: true };
  });
  ipcMain.handle("diagnostics:finalize-report", async (event, payload = {}) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "诊断访问被拒绝" };
    return runDiagnosticAnalysis(event, payload, { finalize: true });
  });
  ipcMain.handle("diagnostics:export-incident", async (event, payload = {}) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    const picker = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
    if (picker.canceled || !picker.filePaths[0]) return { ok: true, cancelled: true };
    return diagnosticsStore.exportIncident(String(input.incidentId || "").slice(0, 80), picker.filePaths[0], {
      includeScreenshot: input.includeScreenshot !== false,
      includeSource: input.includeSource !== false
    });
  });
  ipcMain.handle("diagnostics:delete-incident", async (event, incidentId) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    return diagnosticsStore.deleteIncident(incidentId);
  });
  ipcMain.handle("diagnostics:clear-events", async (event) => {
    if (!isMainRendererEvent(event) || !diagnosticsStore) return { ok: false, error: "诊断访问被拒绝" };
    return diagnosticsStore.clearEvents();
  });

  // ===== 公司模型网关（M2）：白名单 IPC，参数逐字段归一，key 永不回传 renderer =====
  ipcMain.handle("ai:get-config", () => llmConfigForRenderer());
  ipcMain.handle("ai:set-secret", (_event, rawKey) => {
    const result = storeLlmApiKey(rawKey);
    return { ...result, configured: Boolean(readLlmApiKey()) };
  });
  ipcMain.handle("ai:clear-secret", () => {
    clearLlmApiKey();
    return { ok: true, configured: Boolean(readLlmApiKey()) };
  });
  ipcMain.handle("ai:set-default-model", (_event, modelId) => {
    const clean = llmRegistry.sanitizeModelId(modelId);
    if (!llmRegistry.isAllowedDefaultModel(clean)) return { ok: false, error: "该模型不能设为默认模型" };
    saveWorkbenchPrefs({ ...loadWorkbenchPrefs(), llmDefaultModel: clean });
    return { ok: true, defaultModel: clean };
  });
  ipcMain.handle("ai:list-models", async () => {
    const result = await llmClient.listModels();
    if (result.ok) llmRemoteModelIds = result.ids;
    return {
      ok: result.ok,
      error: result.ok ? "" : result.error,
      models: llmRegistry.buildModelList(llmRemoteModelIds)
    };
  });
  ipcMain.handle("ai:test-model", async (_event, modelId) => {
    const clean = llmRegistry.sanitizeModelId(modelId);
    if (!clean) return { ok: false, error: "模型 ID 不合法" };
    // 问题 #7：不在本地注册表的模型直接拒绝，不向网关发出请求
    if (!llmRegistry.isKnownModelId(clean)) return { ok: false, error: "未注册的模型，已拒绝请求" };
    const result = await llmClient.testModel(clean);
    return { ok: result.ok, latencyMs: result.latencyMs, error: result.ok ? "" : result.error };
  });
  // AI 辅助解析（M3）：只接收 renderer 选中的任务行文本，候选在主进程过同一套 Schema 校验
  // 问题 #4：保存进行中的 AbortController，支持真取消；新请求会中止同一 renderer 的旧请求
  // 问题 #7：显式传入的模型必须在本地注册表内，未知模型直接拒绝
  const aiParseControllers = new Map();
  const abortAiParseForSender = (senderId) => {
    for (const [id, entry] of aiParseControllers) {
      if (entry.senderId === senderId) {
        entry.controller.abort(new Error("cancelled"));
        aiParseControllers.delete(id);
      }
    }
  };
  ipcMain.handle("ai:parse-todo-lines", async (event, payload) => {
    const lines = Array.isArray(payload?.lines) ? payload.lines : [];
    const rawModel = payload?.model;
    let model = loadWorkbenchPrefs().llmDefaultModel;
    if (rawModel !== undefined && rawModel !== null && String(rawModel).trim() !== "") {
      const clean = llmRegistry.sanitizeModelId(rawModel);
      if (!clean || !llmRegistry.isKnownModelId(clean)) return { ok: false, error: "未注册的模型，已拒绝请求" };
      model = clean;
    }
    abortAiParseForSender(event.sender.id);
    const requestId = typeof payload?.requestId === "string" && payload.requestId
      ? payload.requestId.slice(0, 64)
      : `auto-${Date.now()}-${crypto.randomUUID()}`;
    const controller = new AbortController();
    aiParseControllers.set(requestId, { controller, senderId: event.sender.id });
    try {
      return await aiParseTodoLines({ client: llmClient, model, lines, signal: controller.signal });
    } finally {
      aiParseControllers.delete(requestId);
    }
  });
  // 问题 #4：preload 暴露的取消入口；请求已结束时返回 cancelled:false（幂等）
  ipcMain.handle("ai:cancel-parse", (event, requestId) => {
    const key = typeof requestId === "string" ? requestId.slice(0, 64) : "";
    const entry = aiParseControllers.get(key);
    if (entry && entry.senderId === event.sender.id) {
      entry.controller.abort(new Error("cancelled"));
      aiParseControllers.delete(key);
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  });

  // 能力训练卡片生成：只允许写入当前活动任务的 cards.md；脚本由用户主动选择，
  // 内容先在主进程读取并送入固定模型网关，renderer 校验后再显式调用保存入口。
  function resolveActiveCardsTaskFolder(candidate) {
    const target = resolveTaskPath(candidate);
    if (!target || !activeTaskFolder || path.resolve(activeTaskFolder) !== target) return null;
    try {
      return fs.statSync(target).isDirectory() ? target : null;
    } catch {
      return null;
    }
  }

  function abortCardsGenerationForSender(senderId) {
    const entry = cardsGenerationControllers.get(senderId);
    if (!entry) return false;
    entry.controller.abort(new Error("cancelled"));
    cardsGenerationControllers.delete(senderId);
    return true;
  }

  ipcMain.handle("cards:generate-from-script", async (event, payload = {}) => {
    const taskFolder = resolveActiveCardsTaskFolder(payload.taskFolder);
    if (!taskFolder) return { ok: false, error: "请先执行并激活一个任务" };

    const picked = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile"],
      filters: [{ name: "剧本文件", extensions: ["md", "txt", "doc", "docx", "pdf"] }]
    });
    if (picked.canceled || !picked.filePaths.length) return { ok: true, canceled: true };

    const sourcePath = resolveContained(null, picked.filePaths[0], { extensions: ALLOWED_SCRIPT_EXTENSIONS });
    if (!sourcePath) return { ok: false, error: "只支持已选择的 Markdown、TXT、DOC、DOCX 或 PDF 文件" };

    let sourceStat;
    try {
      sourceStat = fs.statSync(sourcePath);
    } catch {
      return { ok: false, error: "脚本文件无法读取" };
    }
    if (!sourceStat.isFile()) return { ok: false, error: "脚本选择项不是文件" };
    if (sourceStat.size > MAX_SCRIPT_BYTES) {
      return { ok: false, error: `脚本超过 ${Math.round(MAX_SCRIPT_BYTES / 1024)} KiB，未发送给模型` };
    }

    const extension = path.extname(sourcePath).toLowerCase();
    if (!ALLOWED_SCRIPT_EXTENSIONS.includes(extension)) return { ok: false, error: "只支持 Markdown、TXT、DOC、DOCX 或 PDF 文件" };

    let sourceText;
    try {
      sourceText = await extractSelectedScript(fs.readFileSync(sourcePath), extension);
    } catch {
      return { ok: false, error: "脚本文件解析失败" };
    }
    if (!sourceText.ok) return sourceText;

    const model = loadWorkbenchPrefs().llmDefaultModel;
    if (!model || !llmRegistry.isKnownModelId(model)) {
      return { ok: false, error: "当前默认模型不可用，请先在偏好中选择已注册模型" };
    }

    abortCardsGenerationForSender(event.sender.id);
    const controller = new AbortController();
    cardsGenerationControllers.set(event.sender.id, { controller });
    try {
      const result = await llmClient.chatCompletion({
        model,
        messages: buildCardsGenerationMessages({
          taskName: payload.taskName,
          taskDescription: payload.taskDescription,
          sourceText: sourceText.text
        }),
        temperature: 0.2,
        maxTokens: 12000,
        timeoutMs: 120000,
        signal: controller.signal
      });
      if (!result.ok) return result;
      const content = normalizeGeneratedCardsContent(result.content);
      if (!content) return { ok: false, error: "模型未返回 cards.md 内容" };
      if (byteLength(content) > MAX_GENERATED_CARDS_BYTES) {
        return { ok: false, error: "模型返回的 cards.md 超过 2 MiB，未保存" };
      }
      const history = loadTrainingScriptHistory();
      saveTrainingScriptHistory([
        ...history,
        {
          id: `script-history-${Date.now()}-${crypto.randomUUID()}`,
          sourceName: path.basename(sourcePath),
          taskName: payload.taskName,
          createdAt: Date.now(),
          model,
          content
        }
      ]);
      return { ok: true, content, sourceName: path.basename(sourcePath), format: sourceText.format, model };
    } finally {
      const current = cardsGenerationControllers.get(event.sender.id);
      if (current?.controller === controller) cardsGenerationControllers.delete(event.sender.id);
    }
  });

  ipcMain.handle("cards:cancel-generation", (event) => ({
    ok: true,
    cancelled: abortCardsGenerationForSender(event.sender.id)
  }));

  ipcMain.handle("cards:get-history", () => ({ ok: true, entries: loadTrainingScriptHistory().map(({ content, ...entry }) => entry) }));
  ipcMain.handle("cards:load-history", (_event, historyId) => {
    const id = String(historyId || "").trim().slice(0, 96);
    const entry = loadTrainingScriptHistory().find((candidate) => candidate.id === id);
    return entry ? { ok: true, entry } : { ok: false, error: "剧本历史不存在" };
  });
  ipcMain.handle("cards:delete-history", (_event, historyId) => {
    const id = String(historyId || "").trim().slice(0, 96);
    const next = loadTrainingScriptHistory().filter((entry) => entry.id !== id);
    saveTrainingScriptHistory(next);
    return { ok: true, entries: next.map(({ content, ...entry }) => entry) };
  });
  ipcMain.handle("cards:clear-history", () => {
    saveTrainingScriptHistory([]);
    return { ok: true };
  });

  ipcMain.handle("cards:save-generated", (_event, payload = {}) => {
    const taskFolder = resolveActiveCardsTaskFolder(payload.taskFolder);
    if (!taskFolder) return { ok: false, error: "当前任务未激活，未写入 cards.md" };
    const content = normalizeGeneratedCardsContent(payload.content);
    if (!content) return { ok: false, error: "cards.md 内容为空，未写入" };
    if (byteLength(content) > MAX_GENERATED_CARDS_BYTES) {
      return { ok: false, error: "cards.md 超过 2 MiB，未写入" };
    }

    const target = path.join(taskFolder, GENERATED_CARDS_FILENAME);
    const exists = fs.existsSync(target);
    if (exists) {
      const canonicalTarget = resolveTaskPath(target);
      if (!canonicalTarget || path.resolve(canonicalTarget).toLowerCase() !== path.resolve(target).toLowerCase()) {
        return { ok: false, error: "cards.md 路径不是任务目录内的普通文件" };
      }
      if (!payload.overwrite) return { ok: false, error: "already-exists", path: target };
    }

    try {
      fs.writeFileSync(target, content, { encoding: "utf8", flag: exists ? "w" : "wx" });
      return { ok: true, path: target, bytes: byteLength(content) };
    } catch (error) {
      return { ok: false, error: `保存 cards.md 失败: ${error.message}` };
    }
  });

  ipcMain.handle("tokenbox:status", () => tokenboxBridgeStatus());
  ipcMain.handle("tokenbox:backup", async () => callTokenboxBridge("backup_database", {}));
  ipcMain.handle("tokenbox:rebuild", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const provider = normalizeTokenboxProvider(body.provider);
      return await callTokenboxBridge("rebuild_usage_ledger", {
        ...(provider && provider !== "all" ? { provider } : {})
      });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:refresh", async (_event, payload = {}) => {
    try {
      const filter = normalizeTokenboxFilter(payload && typeof payload === "object" ? payload.filter : {});
      const result = await requestTokenboxBridge("refresh_dashboard", { filter });
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:evidence", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      const model = normalizeTokenboxModel(body.model);
      const provider = normalizeTokenboxProvider(body.provider);
      return await callTokenboxBridge("get_evidence", {
        filter,
        model,
        ...(provider && provider !== "all" ? { provider } : {})
      });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:export-dashboard", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      const format = normalizeTokenboxFormat(body.format, ["json", "csv"]);
      return await callTokenboxBridge("export_dashboard", { filter, format });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:audit", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      return await callTokenboxBridge("get_audit_summary", { filter });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:export-audit", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      const format = normalizeTokenboxFormat(body.format, ["json", "md"]);
      return await callTokenboxBridge("export_audit_report", { filter, format });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:relay-import", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      if (typeof body.content !== "string" || !body.content.trim()) {
        throw new Error("TokenBox relay content is required");
      }
      if (Buffer.byteLength(body.content, "utf8") > 50 * 1024 * 1024) {
        throw new Error("TokenBox relay file exceeds 50 MB");
      }
      const format = body.format ? normalizeTokenboxFormat(body.format, ["auto", "json", "csv"]) : "auto";
      const sourceName = normalizeTokenboxSourceName(body.sourceName);
      return await callTokenboxBridge("import_relay", {
        content: body.content,
        format,
        source_name: sourceName
      });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:reconciliation", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      return await callTokenboxBridge("get_reconciliation", { filter });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:export-reconciliation", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      const format = normalizeTokenboxFormat(body.format, ["json", "csv"]);
      return await callTokenboxBridge("export_reconciliation", { filter, format });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("homework-variance:status", () => homeworkVarianceStatus());
  ipcMain.handle("homework-variance:start", () => startHomeworkVariance());
  ipcMain.handle("homework-variance:stop", () => {
    stopHomeworkVariance();
    return { success: true };
  });
  ipcMain.handle("homework-injector:status", () => homeworkInjectorStatus());
  ipcMain.handle("homework-injector:start", () => startHomeworkInjector());
  ipcMain.handle("homework-injector:stop", () => {
    stopHomeworkInjector();
    return { success: true };
  });

  ipcMain.handle("reports:read-weekly", () => readWeeklyReports());
  ipcMain.handle("reports:write-weekly", (_event, reports) => writeWeeklyReports(reports));
  ipcMain.handle("reports:copy-weekly", (_event, payload = {}) => {
    const text = typeof payload.text === "string" ? payload.text : "";
    const html = typeof payload.html === "string" ? payload.html : "";
    if (!text && !html) return { success: false, error: "Weekly report content is empty" };
    clipboard.write({ text, html });
    return { success: true };
  });
  ipcMain.handle("reports:export-weekly", async (_event, payload = {}) => {
    const format = payload.format === "docx"
      ? "docx"
      : payload.format === "markdown"
        ? "markdown"
        : "html";
    const suggestedName = safePathPart(payload.filename || "weekly-report") || "weekly-report";
    if (format === "docx") {
      try {
        const { buildWeeklyReportDocx } = require("./weekly-report-docx");
        const buffer = await buildWeeklyReportDocx(payload.report || {});
        const result = await dialog.showSaveDialog(mainWindow ?? undefined, {
          defaultPath: path.join(app.getPath("documents"), `${suggestedName}.docx`),
          filters: [{ name: "Word Document", extensions: ["docx"] }]
        });
        if (result.canceled || !result.filePath) return { success: false, canceled: true };
        fs.writeFileSync(result.filePath, buffer);
        return { success: true, path: result.filePath };
      } catch (error) {
        return { success: false, error: error?.message || String(error) };
      }
    }
    const content = typeof payload.content === "string" ? payload.content : "";
    if (!content) return { success: false, error: "Weekly report content is empty" };
    const extension = format === "markdown" ? "md" : "html";
    const result = await dialog.showSaveDialog(mainWindow ?? undefined, {
      defaultPath: path.join(app.getPath("documents"), `${suggestedName}.${extension}`),
      filters: format === "markdown"
        ? [{ name: "Markdown", extensions: ["md"] }]
        : [{ name: "HTML", extensions: ["html"] }]
    });
    if (result.canceled || !result.filePath) return { success: false, canceled: true };
    fs.writeFileSync(result.filePath, content, "utf8");
    return { success: true, path: result.filePath };
  });


  ipcMain.handle("extensions:get", (event, tabId = "") => {
    if (mainWindow && !mainWindow.isDestroyed() && event.sender !== mainWindow.webContents) {
      return { entries: [], results: [] };
    }
    const id = tabSessions.normalizeTabId(tabId);
    return {
      entries: readExtensionConfig(),
      results: id
        ? (extensionResultsByTabId.get(id) || [])
        : extensionResults
    };
  });
  ipcMain.handle("extensions:save", async (_event, entries) => {
    const safeEntries = Array.isArray(entries)
      ? entries.map(({ id = "", path: extensionPath = "", enabled = true }) => ({
          id: String(id).trim(),
          path: String(extensionPath).trim(),
          enabled: Boolean(enabled)
        }))
      : [];
    fs.mkdirSync(path.dirname(extensionConfigPath()), { recursive: true });
    fs.writeFileSync(extensionConfigPath(), JSON.stringify(safeEntries, null, 2), "utf8");
    await unloadConfiguredExtensions();
    extensionResults = await loadConfiguredExtensionsForAllTabs(safeEntries);
    return extensionResults;
  });
  ipcMain.handle("extensions:refresh", async () => {
    await unloadConfiguredExtensions();
    extensionResults = await loadConfiguredExtensionsForAllTabs();
    return extensionResults;
  });

  ipcMain.handle("dialog:select-folder", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"]
    });
    if (result.canceled) return null;
    return result.filePaths[0];
  });

  ipcMain.handle("dialog:select-file", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile"],
      filters: [{ name: "Desktop applications", extensions: ["exe", "com", "bat", "cmd"] }]
    });
    if (result.canceled) return null;
    return approveDesktopAppPath(result.filePaths[0]) || null;
  });

  ipcMain.handle("local-apps:register", (_event, tabId, baseDir) => {
    if (!tabId || !baseDir) return false;
    try {
      const realBaseDir = fs.realpathSync(String(baseDir));
      if (!fs.statSync(realBaseDir).isDirectory()) return false;
      localAppsMap.set(String(tabId), realBaseDir);
      const id = String(tabId);
      const previousToken = localAppTokensByTabId.get(id);
      if (previousToken) localAppAccessTokens.delete(previousToken);
      const token = crypto.randomBytes(24).toString("hex");
      localAppTokensByTabId.set(id, token);
      localAppAccessTokens.set(token, { tabId: id, routes: LOCAL_APP_ALLOWED_ROUTES });
    } catch {
      return false;
    }
    return true;
  });

  ipcMain.handle("local-apps:get-token", (_event, tabId) => {
    const token = localAppTokensByTabId.get(String(tabId || ""));
    return token && localAppAccessTokens.has(token) ? token : "";
  });

  ipcMain.handle("desktop-app:launch", async (_event, tabId, exePath, cwd, embedMode, rect) => {
    const approvedExePath = isApprovedDesktopAppPath(exePath);
    if (!approvedExePath) {
      return { success: false, error: "桌面程序必须先通过工作台文件选择器或拖入登记" };
    }
    let approvedCwd = path.dirname(approvedExePath);
    if (cwd) {
      try {
        const realCwd = fs.realpathSync(String(cwd));
        if (fs.statSync(realCwd).isDirectory()) approvedCwd = realCwd;
      } catch {}
    }
    const existing = runningDesktopApps.get(tabId);
    if (existing) {
      try {
        process.kill(existing.pid, 0);
        
        // 如果程序已启动但未成功绑定窗口，重新尝试绑定
        if (embedMode && rect && !embeddedWindows.has(tabId)) {
          const buffer = mainWindow.getNativeWindowHandle();
          const parentHwnd = buffer.length === 8 
            ? buffer.readBigInt64LE(0).toString() 
            : buffer.readInt32LE(0).toString();
          bindWindow(tabId, existing.pid, approvedExePath, parentHwnd, rect);
        }
        
        return { success: true, pid: existing.pid };
      } catch (e) {
        embeddedWindows.delete(tabId);
        embeddedWindowRects.delete(tabId);
        embeddedWindowPendingRects.delete(tabId);
        runningDesktopApps.delete(tabId);
      }
    }

    try {
      const options = {};
      options.cwd = approvedCwd;

      const child = spawn(approvedExePath, [], {
        ...options,
        detached: false,
        stdio: "ignore"
      });

      const appInfo = {
        pid: child.pid,
        child: child
      };
      runningDesktopApps.set(tabId, appInfo);

      child.on("exit", () => {
        if (runningDesktopApps.get(tabId) !== appInfo) return;
        // 如果窗口已成功绑定，则包装/启动器进程的退出属于正常现象，不清理状态
        if (embeddedWindows.has(tabId)) {
          return;
        }
        embeddedWindows.delete(tabId);
        embeddedWindowRects.delete(tabId);
        embeddedWindowPendingRects.delete(tabId);
        runningDesktopApps.delete(tabId);
        sendToRenderer(`desktop-app:status-change:${tabId}`, { running: false, pid: null });
      });

      child.on("error", (err) => {
        if (runningDesktopApps.get(tabId) !== appInfo) return;
        if (embeddedWindows.has(tabId)) {
          return;
        }
        embeddedWindows.delete(tabId);
        embeddedWindowRects.delete(tabId);
        embeddedWindowPendingRects.delete(tabId);
        runningDesktopApps.delete(tabId);
        sendToRenderer(`desktop-app:status-change:${tabId}`, { running: false, pid: null, error: err.message });
      });

      if (embedMode && rect) {
        const buffer = mainWindow.getNativeWindowHandle();
        const parentHwnd = buffer.length === 8 
          ? buffer.readBigInt64LE(0).toString() 
          : buffer.readInt32LE(0).toString();
        bindWindow(tabId, child.pid, approvedExePath, parentHwnd, rect);
      }

      return { success: true, pid: child.pid };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle("desktop-app:status", (_event, tabId) => {
    const appInfo = runningDesktopApps.get(tabId);
    if (!appInfo) return { running: false, pid: null };
    try {
      process.kill(appInfo.pid, 0);
      return { running: true, pid: appInfo.pid };
    } catch {
      embeddedWindows.delete(tabId);
      embeddedWindowRects.delete(tabId);
      embeddedWindowPendingRects.delete(tabId);
      runningDesktopApps.delete(tabId);
      return { running: false, pid: null };
    }
  });

  ipcMain.handle("desktop-app:kill", (_event, tabId) => {
    const appInfo = runningDesktopApps.get(tabId);
    if (!appInfo) return { success: false, error: "Not running" };
    try {
      process.kill(appInfo.pid, 9);
    } catch (err) {
      if (appInfo.child) {
        try {
          appInfo.child.kill();
        } catch (e) {}
      }
    }
    embeddedWindows.delete(tabId);
    embeddedWindowRects.delete(tabId);
    embeddedWindowPendingRects.delete(tabId);
    runningDesktopApps.delete(tabId);
    return { success: true };
  });

  ipcMain.handle("desktop-app:resize-window", (_event, tabId, rect) => {
    const childHwnd = embeddedWindows.get(tabId);
    if (childHwnd && rect) {
      const normalizedRect = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };
      const rectKey = JSON.stringify(normalizedRect);
      if (embeddedWindowRects.get(tabId) === rectKey || embeddedWindowPendingRects.get(tabId) === rectKey) return true;
      embeddedWindowPendingRects.set(tabId, rectKey);
      const binder = runWindowBinder([
        "-Action", "resize",
        "-ChildHWnd", childHwnd,
        "-X", String(normalizedRect.x),
        "-Y", String(normalizedRect.y),
        "-Width", String(normalizedRect.width),
        "-Height", String(normalizedRect.height)
      ]);
      binder.once("error", () => {
        if (embeddedWindowPendingRects.get(tabId) === rectKey) embeddedWindowPendingRects.delete(tabId);
      });
      binder.once("close", (code) => {
        if (embeddedWindowPendingRects.get(tabId) === rectKey) embeddedWindowPendingRects.delete(tabId);
        if (code === 0) embeddedWindowRects.set(tabId, rectKey);
        else embeddedWindowRects.delete(tabId);
      });
    }
    return true;
  });

  ipcMain.handle("desktop-app:toggle-visibility", (_event, tabId, visible) => {
    const childHwnd = embeddedWindows.get(tabId);
    if (childHwnd) {
      runWindowBinder([
        "-Action", visible ? "show" : "hide",
        "-ChildHWnd", childHwnd
      ]);
    }
    return true;
  });

  ipcMain.on("cli-terminal:start", (event, tabId, command, cwd, size = {}) => {
    if (tabPtyProcesses.has(tabId)) {
      return;
    }

    const cols = Number(size.cols) || 80;
    const rows = Number(size.rows) || 24;
    const finalCwd = cwd && fs.existsSync(cwd) ? cwd : os.homedir();

    let ptyProcess;
    try {
      const args = ["/Q"];
      if (command) {
        args.push("/K", `chcp 65001>nul && ${command}`);
      } else {
        args.push("/K", "chcp 65001>nul");
      }

      ptyProcess = pty.spawn("cmd.exe", args, {
        cols: Math.max(20, cols),
        rows: Math.max(6, rows),
        cwd: finalCwd,
        env: { ...process.env, TERM: "xterm-256color" }
      });
    } catch (err) {
      event.sender.send(`cli-terminal:data:${tabId}`, `\r\n[启动终端失败: ${err.message}]\r\n`);
      return;
    }

    tabPtyProcesses.set(tabId, ptyProcess);

    ptyProcess.onData((data) => {
      event.sender.send(`cli-terminal:data:${tabId}`, data);
    });

    ptyProcess.onExit(({ exitCode }) => {
      if (tabPtyProcesses.get(tabId) !== ptyProcess) return;
      tabPtyProcesses.delete(tabId);
      event.sender.send(`cli-terminal:data:${tabId}`, `\r\n[终端会话已退出，代码 ${exitCode ?? "未知"}]\r\n`);
    });
  });

  ipcMain.on("cli-terminal:input", (_event, tabId, data) => {
    const ptyProcess = tabPtyProcesses.get(tabId);
    if (ptyProcess) {
      ptyProcess.write(data);
    }
  });

  ipcMain.on("cli-terminal:resize", (_event, tabId, size = {}) => {
    const ptyProcess = tabPtyProcesses.get(tabId);
    if (ptyProcess) {
      const cols = Math.max(20, Number(size.cols) || 80);
      const rows = Math.max(6, Number(size.rows) || 24);
      try {
        ptyProcess.resize(cols, rows);
      } catch {}
    }
  });
}

app.whenReady().then(async () => {
  await initializeDiagnostics();
  loadDesktopAppAllowlist();
  setAppMenu();
  registerIpc();

  app.on("second-instance", (event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      handleCommandLineArgs(commandLine);
    }
  });

  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() === "webview") {
      registerWebviewContents(contents);
      contents.setWindowOpenHandler(({ url, frameName, disposition }) => {
        const sourceUrl = contents.getURL();
        const resolvedUrl = normalizeWebviewPopupUrl(sourceUrl, url);
        extensionDebugLog("webview:window-open", {
          source: debugWebviewUrl(sourceUrl),
          target: debugWebviewUrl(url),
          resolvedTarget: debugWebviewUrl(resolvedUrl),
          frameName: String(frameName || ""),
          disposition: String(disposition || "")
        });
        let protocol = "";
        try { protocol = new URL(resolvedUrl).protocol; } catch {}
        if (["http:", "https:"].includes(protocol)) {
          sendToRenderer("webview:new-page", {
            webContentsId: contents.id,
            url: resolvedUrl,
            disposition: String(disposition || "")
          });
        } else if (protocol === "mailto:") {
          shell.openExternal(resolvedUrl).catch(() => {});
        }
        return { action: "deny" };
      });
    }
  });

  startLocalServer();
  createWindow();

  // Check if dragged onto icon on cold startup
  setTimeout(() => {
    handleCommandLineArgs(process.argv);
  }, 1500);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let tabSessionQuitFlushed = false;
app.on("before-quit", (event) => {
  if (!tabSessionQuitFlushed) {
    event.preventDefault();
    if (!tabSessionFlushStarted) {
      tabSessionFlushStarted = true;
      tabSessionFlushPromise = flushAllTabSessions().catch(() => {}).finally(() => {
        tabSessionQuitFlushed = true;
        app.quit();
      });
    }
    return;
  }
  diagnosticsStore?.revokeShareSync?.();
  stopHomeworkVariance();
  stopHomeworkInjector();
});

app.on("window-all-closed", () => {
  closeTokenboxBridge();
  stopTerminal();
  stopHomeworkVariance();
  stopHomeworkInjector();
  stopLocalServer();
  for (const appInfo of runningDesktopApps.values()) {
    try {
      process.kill(appInfo.pid, 9);
    } catch {
      if (appInfo.child) {
        try { appInfo.child.kill(); } catch {}
      }
    }
  }
  runningDesktopApps.clear();
  for (const ptyProc of tabPtyProcesses.values()) {
    try { ptyProc.kill(); } catch {}
  }
  tabPtyProcesses.clear();
  if (process.platform !== "darwin") app.quit();
});
