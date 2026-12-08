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
const modelCatalog = require("./model-catalog.js");
const { createAgentStore } = require("./agent-store.js");
const { createAgentRuntime } = require("./agent-runtime.js");
const { ContextCompressor } = require("./agent-context-compressor.js");
const { SkillLoader } = require("./agent-skill-loader.js");
const { createSkillLibrary } = require("./agent-skill-library.js");
const { createTokenboxCore } = require("./tokenbox-core.js");
const { defaultHermesDbPath } = require("./tokenbox-hermes.js");
const { aiParseTodoLines } = require("./llm-task-parser.js");
const { ProjectSummarizer } = require("./agent-project-summarizer.js");
const AgentToolExecutor = require("./agent-tool-executor.js");
const { getToolDefinitions, getToolByName, requiresApproval, getApprovalScope } = require("./agent-tools.js");
const { createSubagentManager } = require("./agent-subagent-manager.js");
const { getSubagentProfile, listSubagentProfiles, filterToolsForProfile } = require("./agent-subagent-profile.js");
const { createBudgetManager } = require("./agent-budget-manager.js");
const { mergePriceTable } = require("./agent-price-catalog.js");
const { createAgentAuditLog } = require("./agent-audit-log.js");
const { createAgentSearch } = require("./agent-search.js");
const { createToolRegistry } = require("./agent-tool-registry.js");
const { createRetryPolicy } = require("./agent-retry-policy.js");
const approvalCore = require("./agent-approval-core.js");
const { MemoryManager } = require("./agent-memory-manager.js");
const { createWorkflowService } = require("./agent-workflow-service.js");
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
const { parseRoleClipboard, serializeRoleMention } = require("./webview-find-replace-helpers.js");
const { resolveContained } = require("./safe-paths");
const diagnosticsCore = require("./diagnostics-core.js");
const diagnosticsSource = require("./diagnostics-source.js");
const diagnosticsAi = require("./diagnostics-ai.js");
const { createDiagnosticsStore, MAX_SCREENSHOT_BYTES } = require("./diagnostics-store.js");
const { parseTrainingUrl } = require("./training-platform.js");
const tabSessions = require("./tab-sessions.js");
const { createHomeworkInjectorService } = require("./homework-injector-service.js");
const { createHomeworkVarianceClient } = require("./homework-variance-client.js");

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
let tokenboxCore;
const projectSummarizer = new ProjectSummarizer();
const projectSummaryCache = new Map();
// P3 项目摘要注入（F8 收尾）：runtime 在每次 run 开始时同步取 getProjectSummary() 字符串，
// 而 ProjectSummarizer.generateSummary/format 是异步实现——用「后台预热 + 文本缓存」接线：
// 命中缓存则注入系统提示【项目信息】段；冷缓存（首次/根目录刚变更）触发后台刷新并返回空串，下一次 run 生效。
const projectSummaryTextCache = new Map();
const projectSummaryRefreshing = new Set();

function firstWorkspaceRoot() {
  const roots = loadWorkbenchPrefs().agentWorkspaceRoots;
  return Array.isArray(roots) ? String(roots[0] || "").trim() : "";
}

function refreshProjectSummaryText(root) {
  const clean = String(root || "").trim();
  if (!clean || projectSummaryRefreshing.has(clean)) return;
  projectSummaryRefreshing.add(clean);
  projectSummarizer.generateSummary(clean)
    .then(async (summary) => {
      // 错误摘要不写缓存：目录恢复后允许重试（与 summarizer 内 buildErrorSummary 语义一致）
      if (!summary || summary.error) return;
      const text = await projectSummarizer.format(clean); // format 命中实例缓存，成本低
      if (text) projectSummaryTextCache.set(clean, String(text));
    })
    .catch(() => {})
    .finally(() => projectSummaryRefreshing.delete(clean));
}

// runtime 注入用：同步返回缓存的格式化摘要文本（冷缓存触发后台预热，本轮返回空串）
function getInjectedProjectSummary() {
  try {
    const root = firstWorkspaceRoot();
    if (!root) return "";
    const cached = projectSummaryTextCache.get(root);
    if (cached) return cached;
    refreshProjectSummaryText(root);
    return "";
  } catch {
    return "";
  }
}
const homeworkVarianceService = {
  child: null,
  root: "",
  dataRoot: "",
  port: 0,
  token: "",
  externalBaseUrl: "",
  output: "",
  lastError: "",
  lastErrorDetail: null,
  starting: null,
  generation: 0
};
const HOMEWORK_VARIANCE_READY_TIMEOUT_MS = 45000;
const HOMEWORK_VARIANCE_LOG_BYTES = 16 * 1024;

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

// Remote pages must never obtain devices, location, messaging or screen APIs.
// Only the workbench's own local pages (host file://, extension panels) keep
// clipboard reads, because the guided-paste flow depends on them. Checks and
// requests share one policy so navigator.permissions reports what actually
// happens.
const DENIED_SESSION_PERMISSIONS = new Set([
  "media", "geolocation", "notifications", "midi", "midiSysex", "hid",
  "serial", "usb", "idle-detection", "keyboardLock", "speaker-selection",
  "window-management", "fileSystem", "display-capture", "openExternal", "unknown"
]);
const permissionConfiguredSessions = new WeakSet();
const loggedPermissionDenials = new Set();

function isLocalTrustedPageUrl(rawUrl) {
  try {
    const protocol = new URL(String(rawUrl || "")).protocol;
    return protocol === "file:" || protocol === "chrome-extension:";
  } catch {
    return false;
  }
}

function sessionPermissionAllowed(permission, requestingUrl) {
  const type = String(permission || "");
  if (type === "clipboard-read" || type === "deprecated-sync-clipboard-read") {
    return isLocalTrustedPageUrl(requestingUrl);
  }
  return !DENIED_SESSION_PERMISSIONS.has(type);
}

function recordPermissionDenial(permission, requestingUrl) {
  let origin = "";
  try { origin = new URL(String(requestingUrl || "")).origin; } catch {}
  const key = `${permission}|${origin}`;
  if (loggedPermissionDenials.has(key) || loggedPermissionDenials.size >= 50) return;
  loggedPermissionDenials.add(key);
  recordDiagnostic({
    source: "system",
    level: "warn",
    category: "system",
    name: "permission-denied",
    message: "网页权限请求被拒绝",
    details: { permission: String(permission || ""), origin }
  });
}

function configureSessionPermissions(targetSession) {
  if (!targetSession || permissionConfiguredSessions.has(targetSession)) return;
  permissionConfiguredSessions.add(targetSession);
  targetSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || contents?.getURL?.() || "";
    const allowed = sessionPermissionAllowed(permission, requestingUrl);
    if (!allowed) recordPermissionDenial(permission, requestingUrl);
    callback(allowed);
  });
  targetSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    return sessionPermissionAllowed(permission, requestingOrigin || details?.requestingUrl || "");
  });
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

function tabInfoForExtensionSession(extensionId, targetSession) {
  const empty = { url: "", title: "", tabId: "", webContentsId: 0 };
  if (!extensionId || !targetSession) return empty;
  const context = [...extensionAccessTokens.values()].find((entry) =>
    entry.extensionId === extensionId && entry.session === targetSession && entry.tabId
  );
  if (!context) return empty;
  const known = tabInfoById.get(context.tabId) || {};
  const liveUrl = liveUrlForTabId(context.tabId);
  if (liveUrl) return { ...known, url: liveUrl, tabId: context.tabId };
  return { ...empty, ...known, tabId: context.tabId };
}

function tabInfoForLocalServerToken(token) {
  if (String(token || "") === sessionToken) return activeTabInfo;
  const context = extensionTokenContext(token);
  if (!context?.tabId) return { url: "", title: "", tabId: "", webContentsId: 0 };
  // tabInfoById 记的是标签创建/上报那一刻的地址，非活动标签不会随导航刷新，
  // 而插件靠 URL 里的 trainTaskId 认训练页，读旧地址会把它当成「换了页面」而重置。
  const known = tabInfoById.get(context.tabId) || {};
  const liveUrl = liveUrlForTabId(context.tabId);
  if (liveUrl) return { ...known, url: liveUrl, tabId: context.tabId };
  return known || {
    url: "",
    title: "",
    tabId: context.tabId,
    webContentsId: 0
  };
}

// 扩展侧 chrome.tabs.query 的数据源。
// 插件 background 解析目标标签时会三级回退：先当前活动标签，再同窗口找，最后全局找。
// 早先这里只回一个全局活动标签，切到别的公司页面后插件就找不到训练页，表现为重启一遍。
// 取某个标签 webview 当前的实时地址。
// tabInfoById 里记的是标签创建/上报那一刻的 URL，之后页面内导航不会回写，
// 而插件靠 URL 里的 trainTaskId 认训练页，必须拿到导航后的真实地址。
function liveUrlForTabId(tabId) {
  const id = tabSessions.normalizeTabId(tabId);
  if (!id) return "";
  // 一个公司主页可含多个页面（入口页 + 从入口页打开的训练页），各有自己的 webContents。
  // 必须优先取该标签「当前活动页」，不能取遇到的第一个，否则会读到入口页地址而认不出训练页。
  const preferredId = Number(tabInfoById.get(id)?.webContentsId) || 0;
  let fallbackUrl = "";
  for (const contents of webviewContentsSet) {
    if (!contents || contents.isDestroyed?.()) continue;
    if (tabIdByWebContentsId.get(Number(contents.id)) !== id) continue;
    let url = "";
    try { url = String(contents.getURL?.() || ""); } catch { url = ""; }
    if (preferredId && Number(contents.id) === preferredId) return url;
    if (!fallbackUrl) fallbackUrl = url;
  }
  return fallbackUrl;
  return "";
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

// A page-initiated popup becomes a new workbench web tab with its own
// partition, so the new tab starts logged out. Copy the opener tab's cookies
// once, before its webview is created. The target partition must be empty:
// this IPC must never be usable to hop into another tab's session.
async function adoptTabSessionCookies(sourceTabId, targetTabId) {
  const sourceId = tabSessions.normalizeTabId(sourceTabId);
  const targetId = tabSessions.normalizeTabId(targetTabId);
  if (!sourceId || !targetId || sourceId === targetId) {
    return { ok: false, error: "标签会话 ID 无效" };
  }
  const source = tabSessionStates.get(sourceId);
  const target = tabSessionStates.get(targetId);
  if (!source?.session?.cookies || !target?.session?.cookies) {
    return { ok: false, error: "标签会话尚未准备" };
  }
  try {
    const existing = await target.session.cookies.get({});
    if (Array.isArray(existing) && existing.length) {
      return { ok: true, copied: 0, skipped: true };
    }
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
  let cookies = [];
  try {
    cookies = await source.session.cookies.get({});
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
  let copied = 0;
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    const normalized = normalizeCookieForRestore(cookie);
    if (!normalized) continue;
    try {
      await target.session.cookies.set(normalized);
      copied += 1;
    } catch {
      // 单条 Cookie 写入失败不阻断新标签打开
    }
  }
  recordDiagnostic({
    source: "system",
    level: "info",
    category: "system",
    name: "tab-session-adopt-cookies",
    message: "新网页标签继承发起页 Cookie",
    details: { sourceTabId: sourceId, targetTabId: targetId, copied }
  });
  return { ok: true, copied };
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
    for (const [token, snapshot] of findReplaceClipboardSnapshots) {
      restoreFindReplaceClipboard(snapshot);
      findReplaceClipboardSnapshots.delete(token);
    }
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

function getTokenboxCore() {
  if (!tokenboxCore) {
    tokenboxCore = createTokenboxCore({
      dataDir: path.join(app.getPath("userData"), "tokenbox"),
      homeDir: os.homedir(),
      hermesDbPath: process.env.PERSONAL_WORKBENCH_HERMES_DB || defaultHermesDbPath()
    });
  }
  return tokenboxCore;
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
    running: Boolean((homeworkVarianceService.child && !homeworkVarianceService.child.killed) || homeworkVarianceService.externalBaseUrl),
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

function builtinPythonRuntimeCandidates() {
  return [...new Set([
    app.isPackaged ? path.join(process.resourcesPath, "runtime", "python", "python.exe") : "",
    path.join(__dirname, "runtime", "python", "python.exe")
  ].filter(Boolean).map((candidate) => path.resolve(candidate)))];
}

function resolveBuiltinPythonRuntime() {
  for (const candidate of builtinPythonRuntimeCandidates()) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return "";
}

// 内置 Python 为 embeddable 发行版（python311._pth 隔离 → sys.path 不含脚本目录），
// 直接执行 web_server.py 会找不到同目录模块；用 -c 引导恢复“脚本目录语义”，
// 对系统兜底解释器同样成立（runpy 为标准库，路径插入与默认 path0 等价）。
// 同语义引导也用于 variance 集成的 web_server.py engine_cmd（_ENGINE_BOOTSTRAP），两处需保持同步。
const HOMEWORK_VARIANCE_SCRIPT_BOOTSTRAP = "import os, runpy, sys; script = sys.argv[1]; sys.argv = sys.argv[1:]; sys.path.insert(0, os.path.dirname(os.path.abspath(script))); runpy.run_path(script, run_name='__main__')";

function homeworkVariancePythonCandidates() {
  const candidates = [];
  const builtin = resolveBuiltinPythonRuntime();
  if (builtin) candidates.push({ command: builtin, prefix: [] });
  const configured = String(process.env.PERSONAL_WORKBENCH_PYTHON || "").trim();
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
  homeworkVarianceService.externalBaseUrl = "";
  if (child) killHomeworkVarianceProcessTree(child);
}

async function startHomeworkVariance() {
  const externalBase = String(process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_URL || "").trim();
  if (externalBase) {
    homeworkVarianceService.externalBaseUrl = externalBase.replace(/\/+$/, "");
    homeworkVarianceService.token = String(process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN || "").trim();
    homeworkVarianceService.lastError = "";
    return { success: true, url: homeworkVarianceService.externalBaseUrl };
  }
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
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    const child = await spawnHomeworkVariancePython(root, [
      "-u",
      "-c",
      HOMEWORK_VARIANCE_SCRIPT_BOOTSTRAP,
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
    homeworkVarianceService.externalBaseUrl = "";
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

let homeworkVarianceClientInstance = null;
let homeworkVarianceClientKey = "";
function getHomeworkVarianceClient() {
  const baseUrl = homeworkVarianceService.externalBaseUrl || (homeworkVarianceService.port ? `http://127.0.0.1:${homeworkVarianceService.port}` : "");
  if (!baseUrl) throw new Error("批阅服务尚未启动");
  const token = homeworkVarianceService.token || "";
  const key = `${baseUrl}|${token}`;
  if (!homeworkVarianceClientInstance || homeworkVarianceClientKey !== key) {
    homeworkVarianceClientInstance = createHomeworkVarianceClient({ baseUrl, token });
    homeworkVarianceClientKey = key;
  }
  return homeworkVarianceClientInstance;
}
async function runHomeworkVarianceProxy(action) {
  try {
    return { success: true, data: await action(getHomeworkVarianceClient()) };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}

async function saveHomeWorkVarianceDownload(bytes, filename) {
  if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
  const safeName = String(filename || "download.bin").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 180);
  const picked = await dialog.showSaveDialog(mainWindow, { title: "保存文件", defaultPath: path.join(app.getPath("downloads"), safeName) });
  if (picked.canceled || !picked.filePath) return { canceled: true };
  fs.writeFileSync(picked.filePath, bytes);
  return { canceled: false, path: picked.filePath, filename: safeName };
}

let homeworkInjectorServiceInstance = null;
// 注入器选文件白名单（多次选择并集累积）：inject:start 只接受「经对话框选择过」的路径（resolve 后比对），防止伪造路径直通。
let homeworkInjectorLastPickedPaths = new Set();

function resolveHomeworkInjectorRoot() {
  for (const candidate of homeworkInjectorRootCandidates()) {
    try {
      if (fs.statSync(path.join(candidate, "core.js")).isFile()
        && fs.statSync(path.join(candidate, "lib", "fileParser.js")).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return "";
}

function homeworkInjectorRootCandidates() {
  return [...new Set([
    process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_ROOT,
    app.isPackaged ? path.join(process.resourcesPath, "integrations", "homework-injector") : "",
    path.join(__dirname, "integrations", "homework-injector")
  ].filter(Boolean).map((candidate) => path.resolve(candidate)))];
}

function getHomeworkInjectorService() {
  if (homeworkInjectorServiceInstance) return homeworkInjectorServiceInstance;
  const root = resolveHomeworkInjectorRoot();
  if (!root) throw new Error("找不到作业注入集成文件，请确认 integrations/homework-injector 已随应用安装");
  const dataRoot = path.join(app.getPath("userData"), "homework-injector");
  fs.mkdirSync(dataRoot, { recursive: true });
  if (!process.env.PERSONAL_WORKBENCH_INJECTOR_PYTHON) {
    const builtinPython = resolveBuiltinPythonRuntime();
    if (builtinPython) process.env.PERSONAL_WORKBENCH_INJECTOR_PYTHON = builtinPython;
  }
  if (!process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA) {
    process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA = dataRoot;
  }
  homeworkInjectorServiceInstance = createHomeworkInjectorService({
    integrationRoot: root,
    dataRoot
  });
  return homeworkInjectorServiceInstance;
}

function getHomeworkInjectorServiceSafeMessage(error) {
  try {
    return getHomeworkInjectorService().mapError(error);
  } catch {
    return String(error?.message || error || "作业注入失败");
  }
}

function normalizeTokenboxFilter(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("TokenBox filter must be an object");
  }
  const normalized = {};
  const provider = String(value.provider || "").trim().toLowerCase();
  if (provider && !["all", "codex", "claude", "claude_code", "grok", "hermes"].includes(provider)) {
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
  if (!["all", "codex", "claude", "claude_code", "grok", "hermes"].includes(provider)) {
    throw new Error("TokenBox provider is not supported");
  }
  return provider;
}

function normalizeTokenboxSourceName(value) {
  const sourceName = String(value || "").trim();
  if (sourceName.length > 512) throw new Error("TokenBox source name is too long");
  return sourceName;
}

async function callTokenboxCore(method, params = {}) {
  try {
    const result = await getTokenboxCore()[method](params);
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
          label: "设置",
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

// ===== 上传拦截（缺陷 #2 重做）：CDP Page.setInterceptFileChooserDialog =====
// 旧实现监听 webview 的 select-file-dialog 事件，该事件不在 Electron 36 官方事件列表中，从未触发。
// 新机制：活动任务期间对所有 webview webContents attach debugger 并开启 fileChooser 拦截；
// Page.fileChooserOpened 事件转发 renderer 弹工作台浮层，选择结果用 DOM.setFileInputFiles 注入。
// 任一环节异常 → 降级为主进程系统选择器注入，保证上传按钮不会点了没反应。
const webviewContentsSet = new Set();
const pendingUploadRequests = new Map();
const approvedUploadPaths = new Map();
const findReplaceClipboardSnapshots = new Map();
const FIND_REPLACE_CLIPBOARD_TTL_MS = 10 * 60 * 1000;
const FIND_REPLACE_CLIPBOARD_MAX_HTML = 256 * 1024;
const FIND_REPLACE_CLIPBOARD_MAX_TEXT = 64 * 1024;
const FIND_REPLACE_CLIPBOARD_MAX_RTF = 256 * 1024;
const debuggerMessageHandlers = new WeakMap();
const debuggerDetachHandlers = new WeakMap();
const appAttachedDebuggers = new WeakSet();
let uploadRequestSeq = 0;
let uploadInterceptionEnabled = false;
const UPLOAD_APPROVAL_TTL_MS = 2 * 60 * 1000;
// debugger 被外部 detach 后的重接间隔
const UPLOAD_INTERCEPTION_REATTACH_DELAY_MS = 250;

function boundedClipboardValue(value, maxBytes) {
  const text = String(value || "");
  const encoded = Buffer.from(text, "utf8");
  if (encoded.length <= maxBytes) return text;
  // Truncate on a UTF-8 boundary so an oversized payload cannot smuggle an
  // unbounded string through a character-count slice or leave broken text.
  return encoded.subarray(0, Math.max(0, Number(maxBytes) || 0)).toString("utf8");
}

function readFindReplaceClipboardPayload() {
  const read = (reader, maxBytes) => {
    let raw = "";
    try { raw = String(reader() || ""); } catch {}
    return {
      value: boundedClipboardValue(raw, maxBytes),
      bytes: Buffer.byteLength(raw, "utf8"),
      hash: crypto.createHash("sha256").update(raw, "utf8").digest("hex")
    };
  };
  const html = read(() => clipboard.readHTML(), FIND_REPLACE_CLIPBOARD_MAX_HTML);
  const text = read(() => clipboard.readText(), FIND_REPLACE_CLIPBOARD_MAX_TEXT);
  const rtf = read(() => clipboard.readRTF(), FIND_REPLACE_CLIPBOARD_MAX_RTF);
  return {
    html: html.value,
    text: text.value,
    rtf: rtf.value,
    htmlBytes: html.bytes,
    textBytes: text.bytes,
    rtfBytes: rtf.bytes,
    htmlHash: html.hash,
    textHash: text.hash,
    rtfHash: rtf.hash
  };
}

function clipboardFieldFingerprint(value, bytes, hash) {
  const raw = String(value || "");
  const size = Number.isFinite(Number(bytes)) ? Number(bytes) : Buffer.byteLength(raw, "utf8");
  const digest = /^[a-f0-9]{64}$/i.test(String(hash || ""))
    ? String(hash).toLowerCase()
    : crypto.createHash("sha256").update(raw, "utf8").digest("hex");
  return `${digest}:${size}`;
}

function findReplaceClipboardFingerprint(payload = {}) {
  return crypto.createHash("sha256")
    .update(clipboardFieldFingerprint(payload.html, payload.htmlBytes, payload.htmlHash), "utf8")
    .update("\0")
    .update(clipboardFieldFingerprint(payload.text, payload.textBytes, payload.textHash), "utf8")
    .update("\0")
    .update(clipboardFieldFingerprint(payload.rtf, payload.rtfBytes, payload.rtfHash), "utf8")
    .digest("hex");
}

function pruneFindReplaceClipboardSnapshots() {
  const now = Date.now();
  for (const [token, snapshot] of findReplaceClipboardSnapshots) {
    if (now - snapshot.createdAt > FIND_REPLACE_CLIPBOARD_TTL_MS) {
      restoreFindReplaceClipboard(snapshot);
      findReplaceClipboardSnapshots.delete(token);
    }
  }
}

function trustedFindReplaceSender(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents);
}

function findReplaceSnapshotFor(event, token) {
  pruneFindReplaceClipboardSnapshots();
  const value = String(token || "");
  const snapshot = findReplaceClipboardSnapshots.get(value);
  if (!snapshot || snapshot.senderId !== event?.sender?.id) return null;
  return snapshot;
}

function findReplaceTargetContents(webContentsId) {
  const id = Number(webContentsId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const target = [...webviewContentsSet].find((contents) =>
    !contents.isDestroyed?.() && Number(contents.id) === id
  );
  if (!target || !tabIdForWebContents(target)) return null;
  return target;
}

function writeFindReplaceClipboard(snapshot) {
  const data = { text: snapshot.text, html: snapshot.html };
  if (snapshot.rtf) data.rtf = snapshot.rtf;
  clipboard.write(data);
  snapshot.lastWrittenFingerprint = findReplaceClipboardFingerprint(readFindReplaceClipboardPayload());
  snapshot.wrote = true;
}

function restoreFindReplaceClipboard(snapshot) {
  if (!snapshot?.wrote) return;
  const current = readFindReplaceClipboardPayload();
  if (findReplaceClipboardFingerprint(current) !== snapshot.lastWrittenFingerprint) return;
  const original = snapshot.original;
  if (!original?.html && !original?.text && !original?.rtf) {
    try { clipboard.clear(); } catch {}
    return;
  }
  const data = { text: original.text || "", html: original.html || "" };
  if (original.rtf) data.rtf = original.rtf;
  try { clipboard.write(data); } catch {}
}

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
      // devtools 抢占或页面崩溃会从外部 detach debugger，而
      // refreshUploadInterception 只在启用态变化时才重新下发命令：
      // 同一个活动任务期间没有任何恢复时机，上传拦截会永久失效，
      // 点上传不再弹工作台浮层。这里监听 detach 后清掉状态并自愈。
      if (!debuggerDetachHandlers.has(contents)) {
        const detachHandler = () => {
          const staleHandler = debuggerMessageHandlers.get(contents);
          if (staleHandler) contents.debugger.removeListener("message", staleHandler);
          debuggerMessageHandlers.delete(contents);
          appAttachedDebuggers.delete(contents);
          if (!uploadInterceptionEnabled || contents.isDestroyed()) return;
          // devtools 关闭前重接会再次被抢占，留出重试间隔避免热循环
          setTimeout(() => {
            if (!uploadInterceptionEnabled || contents.isDestroyed()) return;
            setWebviewFileChooserInterception(contents, true);
          }, UPLOAD_INTERCEPTION_REATTACH_DELAY_MS);
        };
        debuggerDetachHandlers.set(contents, detachHandler);
        contents.debugger.on("detach", detachHandler);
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
      const detachHandler = debuggerDetachHandlers.get(contents);
      if (detachHandler) contents.debugger.removeListener("detach", detachHandler);
      debuggerDetachHandlers.delete(contents);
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

const WEBVIEW_USER_INPUT_TYPES = new Set(["mouseDown", "keyDown", "touchStart"]);

function registerWebviewContents(contents) {
  webviewContentsSet.add(contents);
  // Clicks inside a page never reach the host document, so the renderer cannot
  // dismiss its own popovers from DOM events. Guest focus events are unusable
  // (every webContents of a focused window reports itself focused), so forward
  // real user input on the guest instead.
  contents.on("input-event", (_event, input) => {
    if (!WEBVIEW_USER_INPUT_TYPES.has(String(input?.type || ""))) return;
    sendToRenderer("webview:user-input", { webContentsId: Number(contents.id) || 0 });
  });
  contents.on("before-input-event", (event, input) => {
    if (!isFindReplaceShortcut(input)) return;
    event.preventDefault();
    notifyFindReplaceShortcut(contents.id);
  });
  contents.once("destroyed", () => {
    webviewContentsSet.delete(contents);
    tabIdByWebContentsId.delete(Number(contents.id));
    for (const [token, snapshot] of findReplaceClipboardSnapshots) {
      if (Number(snapshot.targetWebContentsId) !== Number(contents.id)) continue;
      restoreFindReplaceClipboard(snapshot);
      findReplaceClipboardSnapshots.delete(token);
    }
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
    const insideTaskFolder = Boolean(taskFolder && resolveContained(taskFolder, realPath));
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

      const realTargetPath = resolveContained(resolvedBase, targetPath);
      if (!realTargetPath) {
        sendJson(res, 403, { error: "Access denied" });
        return;
      }

      const stat = fs.statSync(realTargetPath);
      if (stat.isDirectory()) {
        const indexPath = path.join(realTargetPath, "index.html");
        if (fs.existsSync(indexPath)) {
          const realIndexPath = resolveContained(resolvedBase, indexPath);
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
    titlePattern: String(source.titlePattern || "").trim().slice(0, 120),
    template: require("./weekly-report-template").normalizeTemplate(source.template)
  };
}

// ============ 对话/Agent 偏好字段（P1 落地；根目录字段供 P2/P3 使用） ============
function defaultAgentWorkspaceRoots() {
  const home = os.homedir();
  return [path.join(home, "Documents", "ai-collab-hub"), path.join(home, "Desktop"), path.join(home, ".agents", "skills")];
}

function defaultAgentSkillRoots() {
  const home = os.homedir();
  return [path.join(home, ".agents", "skills"), path.join(home, ".qoder", "skills")];
}

function normalizeRootList(value, defaults) {
  if (!Array.isArray(value)) return defaults;
  const roots = value.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 20);
  return roots.length ? Array.from(new Set(roots)) : defaults;
}

// 仅接受 https，或本机回环 http；其余返回空串（表示使用默认公司网关）
function normalizeLlmBaseUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 300) return "";
  try {
    const parsed = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) return "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function normalizeWorkbenchPrefs(prefs = {}) {
  const side = ["bottom", "top", "right"].includes(prefs.cropSide) ? prefs.cropSide : "bottom";
  const pixels = Math.max(1, Math.min(2000, Math.round(Number(prefs.cropPixels) || 100)));
  const todoFilePath = typeof prefs.todoFilePath === "string" ? prefs.todoFilePath : "";
  const platformFieldMap = normalizePlatformFieldMap(prefs.platformFieldMap);
  const theme = ["sakura", "sky", "morning", "night"].includes(prefs.theme) ? prefs.theme : "morning";
  const weeklyReportDefaults = normalizeWeeklyReportDefaults(prefs.weeklyReportDefaults);
  // 默认模型只存模型 ID（目录校验在 ai:set-default-model IPC 层做），API key 绝不入 prefs
  const llmDefaultModel = llmRegistry.normalizeDefaultModel(prefs.llmDefaultModel);
  const llmBaseUrl = normalizeLlmBaseUrl(prefs.llmBaseUrl);
  const agentWorkspaceRoots = normalizeRootList(prefs.agentWorkspaceRoots, defaultAgentWorkspaceRoots());
  const agentSkillRoots = normalizeRootList(prefs.agentSkillRoots, defaultAgentSkillRoots());
  const agentContextBudget = Math.max(16000, Math.min(2000000, Math.round(Number(prefs.agentContextBudget) || 131072)));
  const agentAutoMemory = prefs.agentAutoMemory !== false;
  const agentAutoCompact = prefs.agentAutoCompact !== false;
  return {
    cropSide: side, cropPixels: pixels, todoFilePath, platformFieldMap, theme, weeklyReportDefaults, llmDefaultModel,
    llmBaseUrl, agentWorkspaceRoots, agentSkillRoots, agentContextBudget, agentAutoMemory, agentAutoCompact
  };
}

function saveWorkbenchPrefs(prefs) {
  const normalized = normalizeWorkbenchPrefs(prefs);
  try {
    fs.writeFileSync(workbenchPrefsPath(), JSON.stringify(normalized, null, 2));
  } catch (error) {
    console.warn("保存工作台偏好失败:", error);
    throw error;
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

// 有效 Base URL：E2E 回环覆写（测试）> 用户设置（prefs）> 空串（client 使用公司网关默认常量）。
// 用户设置经 ai:set-base-url 专用 IPC 持久化（spec §5）；renderer 其余通道无法注入地址。
function llmBaseUrlOverride() {
  const raw = String(process.env.PERSONAL_WORKBENCH_LLM_BASE_URL || "");
  return raw.startsWith("http://127.0.0.1:") ? raw : "";
}
function currentLlmBaseUrl() {
  const override = llmBaseUrlOverride();
  if (override) return override;
  return loadWorkbenchPrefs().llmBaseUrl || "";
}
const llmClient = createLlmClient({
  getApiKey: readLlmApiKey,
  getBaseUrl: currentLlmBaseUrl,
  retryPolicy: createRetryPolicy({ maxAttempts: 3, baseDelayMs: 250 })
});
// F7：上下文压缩器单例（与 llmClient 并列）。自动压缩经 runtime 注入触发；
// 手动压缩经 agent:compact-session IPC 触发（force 语义，跳过 70% 阈值检查）。
const contextCompressor = new ContextCompressor({ client: llmClient });

// renderer 只能看到 configured 布尔、baseUrl 与目录快照，拿不到 key/密文/密钥路径
function llmConfigForRenderer() {
  return {
    configured: Boolean(readLlmApiKey()),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    baseUrl: currentLlmBaseUrl() || llmRegistry.LLM_GATEWAY_BASE_URL,
    defaultBaseUrl: llmRegistry.LLM_GATEWAY_BASE_URL,
    defaultModel: loadWorkbenchPrefs().llmDefaultModel,
    catalog: loadModelCatalog()
  };
}

// ============ 模型目录（P1）：/models 抓取 → 清洗分类 → userData 缓存 ============
function modelCatalogPath() {
  return path.join(app.getPath("userData"), "model-catalog.json");
}
let modelCatalogCache = null;

function applyCatalogKnownIds(catalog) {
  const ids = [];
  for (const family of catalog?.families || []) {
    for (const model of family.models || []) ids.push(model.id);
  }
  llmRegistry.setKnownModelIds(ids);
}

function loadModelCatalog() {
  if (!modelCatalogCache) {
    try {
      const parsed = JSON.parse(fs.readFileSync(modelCatalogPath(), "utf8"));
      if (parsed && Array.isArray(parsed.families) && typeof parsed.total === "number") modelCatalogCache = parsed;
    } catch {}
    if (!modelCatalogCache) modelCatalogCache = modelCatalog.buildFallbackCatalog();
    applyCatalogKnownIds(modelCatalogCache);
  }
  return modelCatalogCache;
}

async function refreshModelCatalog() {
  const result = await llmClient.listModels();
  if (!result.ok) return result;
  const catalog = modelCatalog.buildCatalog(result.ids, { fetchedAt: new Date().toISOString() });
  modelCatalogCache = catalog;
  try {
    fs.writeFileSync(modelCatalogPath(), JSON.stringify(catalog, null, 2), "utf8");
  } catch (error) {
    console.warn("保存模型目录失败:", error?.message || String(error));
  }
  applyCatalogKnownIds(catalog);
  recordDiagnostic({ level: "info", category: "ai", name: "model-catalog-refreshed", details: { total: catalog.total, families: catalog.families.length } });
  return { ok: true, catalog };
}

// ============ 对话会话与运行时（P1） ============
let agentStoreInstance = null;
let agentRuntimeInstance = null;
let skillLoaderCache = { key: "", loader: null };
let skillLibraryInstance = null;
// F3：审批管道状态。pendingApprovals 记录等待用户决定的审批（resolver 由 runtime 等待）；
// sessionApprovedDirs 记录「本会话此目录不再问」的目录；activeAgentSessionId 追踪当前 run 的会话。
const pendingApprovals = new Map();      // approvalId -> { resolve, runId, sessionId, toolName, args }
const sessionApprovedDirs = new Map();   // sessionId -> Set<dir>
// 文件级授权：比目录级更紧的一档，只放行被批准过的那个文件。
// 没有它，用户只能在"每次都问"和"整个目录都别问了"之间二选一。
const sessionApprovedFiles = new Map();  // sessionId -> Set<absoluteFilePath>
let activeAgentSessionId = "";
let toolExecutorCache = { key: "", executor: null };

// M1-F6：记忆管理器单例。显式传 app.getPath("userData")，与 agentStore 的 agent-sessions 同目录树，
// 杜绝 MemoryManager 默认路径漂移到 %APPDATA%/personal-workbench。
let memoryManagerInstance = null;
let workflowServiceInstance = null;
let subagentManagerInstance = null;
let budgetManagerInstance = null;
let agentAuditLogInstance = null;
let agentSearchInstance = null;
let agentToolRegistryInstance = null;
function getAgentToolRegistry() {
  if (!agentToolRegistryInstance) {
    agentToolRegistryInstance = createToolRegistry({
      baseDir: app.getPath("userData"),
      builtins: getToolDefinitions().map((item) => ({
        ...item.function,
        source: "builtin",
        requiresApproval: requiresApproval(item.function.name),
        approvalScope: getApprovalScope(item.function.name),
        timeoutMs: Number(item.function.parameters?.properties?.timeout_ms?.maximum) || 600000,
        outputLimit: 256 * 1024,
        supportsCancel: true,
        capabilities: [requiresApproval(item.function.name) ? "write" : "read"]
      })),
      audit: getAgentAuditLog()
    });
  }
  return agentToolRegistryInstance;
}
async function loadAgentProviderManifest() {
  const manifestPath = path.join(app.getPath("userData"), "agent-tool-registry", "manifest.json");
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return { ok: true, providers: [] };
  }
  if (!Array.isArray(entries)) return { ok: false, error: "provider manifest 必须是数组" };
  const results = [];
  for (const entry of entries.slice(0, 16)) {
    if (!entry || typeof entry !== "object") continue;
    const command = String(entry.command || "").trim();
    const args = Array.isArray(entry.args) ? entry.args.slice(0, 32).map((item) => String(item).slice(0, 256)) : [];
    if (!command || path.isAbsolute(command) || command.includes("\\") || command.includes("/")) continue;
    const result = await getAgentToolRegistry().registerMcpManifest({
      id: String(entry.id || "").slice(0, 120),
      command,
      args,
      descriptor: entry.descriptor && typeof entry.descriptor === "object" ? entry.descriptor : {}
    });
    results.push({ id: String(entry.id || ""), ok: Boolean(result.ok), error: result.error || "", tools: result.tools || [] });
  }
  return { ok: true, providers: results };
}
function getAgentAuditLog() {
  if (!agentAuditLogInstance) agentAuditLogInstance = createAgentAuditLog({ baseDir: app.getPath("userData") });
  return agentAuditLogInstance;
}
function getBudgetManager() {
  if (!budgetManagerInstance) {
    budgetManagerInstance = createBudgetManager({
      baseDir: app.getPath("userData"),
      limits: loadWorkbenchPrefs().agentRunBudget || undefined,
      // 价目表：内置各厂商官方价（每 token 微美元，等于"每百万 token 若干美元"的数值），
      // 用户可在 prefs 的 agentPriceTable.models 下逐模型覆盖为公司网关的实际费率。
      // 没有官方价的模型不预置价格，budget manager 会如实标为成本未知而不是谎报为 0。
      priceTable: mergePriceTable(loadWorkbenchPrefs().agentPriceTable)
    });
  }
  return budgetManagerInstance;
}
function getAgentSearch() {
  if (!agentSearchInstance) {
    agentSearchInstance = createAgentSearch({
      store: agentStore(),
      skillLoader: getSkillLoader(),
      subagentManager: getSubagentManager(),
      providers: () => getAgentToolRegistry().list({ includeDisabled: true }).filter((item) => item.kind !== "builtin"),
      pendingApprovals: () => [...pendingApprovals.keys()].map((id) => ({ id })),
      budgets: () => getBudgetManager().list(),
      activeRuns: () => agentRuntimeInstance?.isRunning?.() ? [{ runId: "active" }] : []
    });
  }
  return agentSearchInstance;
}
function getWorkflowService() {
  if (!workflowServiceInstance) {
    workflowServiceInstance = createWorkflowService({
      baseDir: app.getPath("userData"),
      tooling: {
        needsApproval: (name, args) => Boolean(getToolByName(name) && requiresApproval(name)),
        getScope: (name) => getApprovalScope(name),
        execute: async ({ name, args, signal }) => {
          const executor = getToolExecutor();
          if (!executor) return { ok: false, error: "工作区根目录未配置" };
          const result = await executor.execute({ name, parameters: args || {} }, { signal });
          return { ok: Boolean(result?.success), output: result?.data, error: result?.error };
        }
      },
      approval: { requestApproval: (payload) => new Promise((resolve) => {
        const approvalId = crypto.randomUUID();
        pendingApprovals.set(approvalId, { resolve, runId: String(payload.runId || ""), sessionId: "", toolName: String(payload.toolName || ""), args: payload.args || {}, source: "workflow" });
        sendToRenderer("workflow:event", { type: "approval-request", approvalId, runId: payload.runId, workflowId: payload.workflowId, stepId: payload.stepId, toolName: payload.toolName, args: payload.args, scope: payload.scope || "always", summary: approvalCore.formatApprovalSummary(payload.toolName, payload.args) });
      }) },
      client: llmClient,
      getModel: () => loadWorkbenchPrefs().llmDefaultModel,
      isModelAllowed: (model) => llmRegistry.isKnownModelId(model),
      clearApprovals: (runId) => resolvePendingApprovalsForRun(String(runId || ""), { allow: false, cancelled: true }),
      emit: (event) => sendToRenderer("workflow:event", event)
    });
    workflowServiceInstance.start();
  }
  return workflowServiceInstance;
}
function getSubagentManager() {
  if (!subagentManagerInstance) {
    subagentManagerInstance = createSubagentManager({
      baseDir: app.getPath("userData"),
      store: agentStore(),
      getProfile: getSubagentProfile,
      getModel: () => loadWorkbenchPrefs().llmDefaultModel,
      emit: (payload) => sendToRenderer("agent:event", payload),
      createRuntime: (context = {}) => createAgentRuntime({
        client: llmClient,
        store: agentStore(),
        sendEvent: context.sendEvent,
        getBudget: () => loadWorkbenchPrefs().agentContextBudget,
        getUsageBudget: ({ rootRunId, systemPrompt }) => {
          const estimate = getBudgetManager().estimateUsage({ promptTokens: Math.ceil(Buffer.byteLength(String(systemPrompt || ""), "utf8") / 4), toolSteps: 1 });
          return getBudgetManager().canSpend(rootRunId, estimate);
        },
        recordUsage: (payload) => getBudgetManager().recordUsage(payload),
        getWindowSize: (session) => Number(session?.contextConfig?.windowSize) || 256000,
        maxToolSteps: context.maxToolSteps,
        tooling: {
          getDefinitions: () => filterToolsForProfile(getSubagentProfile(context.profile), getToolDefinitions()),
          getScope: (name) => getApprovalScope(name),
          needsApproval: (name, args, runContext) => {
            if (!getToolByName(String(name)) || !requiresApproval(name)) return false;
            return true;
          },
          execute: async ({ name, args, signal }, runContext = {}) => {
            if (name === "delegate_task") return { ok: false, error: "子代理不能继续委派子代理" };
            const profile = getSubagentProfile(context.profile);
            if (!profile || !profile.allowedTools.includes(String(name))) return { ok: false, error: "当前 profile 不允许该工具" };
            const executor = getToolExecutor();
            if (!executor) return { ok: false, error: "工作区根目录未配置，工具不可用" };
            const startedAt = Date.now();
            const result = await executor.execute({ name, parameters: args || {} }, { signal });
            const ok = Boolean(result?.success);
            // 子 run 标识优先取每次调用的 runContext，再回落到 runtime 级上下文的两个字段名：
            // manager 以 runId 建 runtime、以 childRunId 标记事件，任一缺失都会让留痕的 run 标识为空。
            const childRunId = String(runContext?.childRunId || context.childRunId || context.runId || "");
            // 子代理的每次工具调用同样进审计与预算，否则子代理做过什么在运维侧完全不可追溯。
            try {
              getAgentAuditLog().append({
                rootRunId: context.rootRunId || context.parentRunId || "",
                runId: childRunId,
                sessionId: context.sessionId || "",
                source: "subagent",
                profile: profile.name,
                parentRunId: context.parentRunId || "",
                childRunId,
                toolName: String(name),
                args,
                outcome: { ok, error: ok ? "" : String(result?.error || ""), output: ok ? result?.data : "" },
                durationMs: Date.now() - startedAt,
                provider: "builtin"
              });
              getBudgetManager().recordUsage({
                rootRunId: context.rootRunId || context.parentRunId || "",
                runId: childRunId,
                toolSteps: 1,
                outputBytes: Buffer.byteLength(JSON.stringify(result?.data ?? result?.error ?? ""), "utf8")
              });
            } catch { /* 运维记录失败不改变工具结果。 */ }
            return {
              ok,
              output: result?.data,
              error: ok ? undefined : String(result?.error || "工具执行失败")
            };
          }
        },
        approval: {
          requestApproval: (payload = {}) => new Promise((resolve) => {
            const approvalId = crypto.randomUUID();
            pendingApprovals.set(approvalId, {
              resolve,
              runId: String(payload.runId || context.runId || ""),
              sessionId: String(payload.sessionId || context.sessionId || ""),
              toolName: String(payload.toolName || ""),
              args: payload.args && typeof payload.args === "object" ? payload.args : {},
              source: "subagent",
              parentRunId: String(payload.parentRunId || context.parentRunId || ""),
              childRunId: String(payload.childRunId || context.childRunId || context.runId || ""),
              rootRunId: String(payload.rootRunId || context.rootRunId || ""),
              profile: String(payload.profile || context.profile || "")
            });
            sendToRenderer("agent:event", {
              type: "approval-request",
              source: "subagent",
              approvalId,
              runId: payload.runId || context.runId,
              sessionId: payload.sessionId || context.sessionId,
              parentRunId: payload.parentRunId || context.parentRunId,
              childRunId: payload.childRunId || context.childRunId,
              rootRunId: payload.rootRunId || context.rootRunId,
              profile: payload.profile || context.profile,
              toolName: payload.toolName,
              args: payload.args,
              scope: "always",
              summary: approvalCore.formatApprovalSummary(payload.toolName, payload.args)
            });
          })
        },
        onRunCancelled: ({ runId }) => subagentManagerInstance?.cancelChildren(runId)
      })
    });
  }
  return subagentManagerInstance;
}
function getMemoryManager() {
  if (!memoryManagerInstance) {
    try { memoryManagerInstance = new MemoryManager(app.getPath("userData")); }
    catch (error) { console.warn("初始化记忆管理器失败:", error?.message || String(error)); return null; }
  }
  return memoryManagerInstance;
}

function getToolExecutor() {
  const roots = loadWorkbenchPrefs().agentWorkspaceRoots;
  const key = Array.isArray(roots) ? roots.join("|") : "";
  if (toolExecutorCache.key !== key || !toolExecutorCache.executor) {
    // M1-F6：write_memory 工具与 IPC/会话注入共用同一 manager（同源 userData），
    // 工具写记忆不再落入 executor 的 fallback 路径；manager 为 null 时保持旧行为。
    try { toolExecutorCache = { key, executor: new AgentToolExecutor(roots, getMemoryManager()) }; }
    catch (error) { console.warn("初始化工具执行器失败:", error?.message); toolExecutorCache = { key: "", executor: null }; }
  }
  return toolExecutorCache.executor;
}

// 取消/退出时的兜底：把等待中的审批全部按拒绝（cancelled）解开，绝不悬挂 runtime 的 await。
// runId 为空串时处理全部悬挂审批；否则只处理该 run。
function resolvePendingApprovalsForRun(runId, resolution) {
  for (const [approvalId, entry] of pendingApprovals) {
    if (runId && entry.runId !== runId) continue;
    pendingApprovals.delete(approvalId);
    entry.resolve(resolution);
    sendToRenderer(entry.source === "workflow" ? "workflow:event" : "agent:event", { type: "approval-resolved", runId: entry.runId, sessionId: entry.sessionId, approvalId, allow: false, cancelled: Boolean(resolution?.cancelled) });
  }
}

function agentStore() {
  if (!agentStoreInstance) agentStoreInstance = createAgentStore({ baseDir: path.join(app.getPath("userData"), "agent-sessions") });
  return agentStoreInstance;
}
function agentRuntime() {
  if (!agentRuntimeInstance) {
    agentRuntimeInstance = createAgentRuntime({
      client: llmClient,
      store: agentStore(),
      sendEvent: (payload) => {
        if (payload?.type === "run-started" && payload.sessionId) activeAgentSessionId = String(payload.sessionId);
        sendToRenderer("agent:event", payload);
      },
      getBudget: () => loadWorkbenchPrefs().agentContextBudget,
      getUsageBudget: ({ rootRunId, systemPrompt }) => getBudgetManager().canSpend(rootRunId, getBudgetManager().estimateUsage({ promptTokens: Math.ceil(Buffer.byteLength(String(systemPrompt || ""), "utf8") / 4), toolSteps: 1 })),
      recordUsage: (payload) => getBudgetManager().recordUsage(payload),
      // M1-F7 口径统一：会话窗口优先于全局预算——meter 的 budget、告警/压缩阈值、
      // 压缩器 windowSize 全部来自 session.contextConfig.windowSize；未设置时单源默认 256000
      // （与 renderer 基线 / ContextManager 预设一致），不再返回 0 回落 getBudget=131072 造成三源分裂。
      getWindowSize: (session) => Number(session?.contextConfig?.windowSize) || 256000,
      // M1-F7：自动压缩接线。compressor 透传 llmClient（总结走会话模型，缺省回落 sonnet）；
      // prefs.agentAutoCompact=false 时 runtime 只发警告不压缩（在此消费该开关）
      compressor: { compress: (messages, opts) => contextCompressor.compress(messages, opts) },
      getAutoCompact: () => loadWorkbenchPrefs().agentAutoCompact !== false,
      tooling: {
        getDefinitions: (context = {}) => {
          const profile = context.profile ? getSubagentProfile(context.profile) : null;
          return getAgentToolRegistry().getDefinitions(profile ? { profile } : {});
        },
        getScope: (name) => getApprovalScope(name) || getAgentToolRegistry().list({ includeDisabled: true }).find((item) => item.name === String(name))?.approvalScope || null,
        needsApproval: (name, args, context = {}) => {
          const registryTool = getAgentToolRegistry().list({ includeDisabled: true }).find((item) => item.name === String(name));
          if (registryTool && registryTool.source !== "builtin") return Boolean(registryTool.requiresApproval);
          // 未注册工具与只读工具都不进入审批；子代理永远不继承聊天目录记忆。
          if (!getToolByName(String(name)) || !requiresApproval(name)) return false;
          if (context.source === "subagent" || context.source === "workflow") return true;
          const scope = getApprovalScope(name);
          const dir = approvalCore.deriveDirFromArgs(args);
          const sessionId = String(context.sessionId || activeAgentSessionId || "");
          const approved = sessionApprovedDirs.get(sessionId) || new Set();
          const approvedFiles = sessionApprovedFiles.get(sessionId) || new Set();
          const filePath = approvalCore.deriveFileFromArgs(args);
          return approvalCore.decideApproval({ scope, dir, filePath, approvedDirs: approved, approvedFiles }).needsAsk;
        },
        execute: async ({ name, args, signal }, context = {}) => {
          if (name === "delegate_task") {
            const profile = getSubagentProfile(args?.profile);
            if (!profile || !context.runId) return { ok: false, error: "子代理委派参数或父运行无效" };
            const delegateStartedAt = Date.now();
            // 委派本身也是一次需要留痕的运维动作：无论成功、失败还是子代理未完成，都写审计。
            const auditDelegate = (outcome, childRunId) => {
              try {
                getAgentAuditLog().append({
                  rootRunId: context.rootRunId || context.runId || "",
                  runId: context.runId || "",
                  sessionId: context.sessionId || "",
                  source: context.source || "chat",
                  toolName: "delegate_task",
                  args: { profile: profile.name, task: args?.task, wait: args?.wait !== false },
                  childRunId: childRunId || "",
                  outcome,
                  durationMs: Date.now() - delegateStartedAt,
                  provider: "subagent"
                });
              } catch { /* 运维记录失败不改变委派结果。 */ }
            };
            const created = getSubagentManager().spawn({
              parentRunId: context.runId,
              parentSessionId: context.sessionId,
              rootRunId: context.rootRunId || context.runId,
              depth: Number(context.depth || 0) + 1,
              profile: profile.name,
              task: args.task,
              model: context.model || ""
            });
            if (!created.ok) {
              auditDelegate({ ok: false, error: String(created.error || "子代理创建失败"), output: "" }, "");
              return created;
            }
            if (args.wait === false) {
              auditDelegate({ ok: true, error: "", output: "running" }, created.childRunId);
              return { ok: true, output: JSON.stringify({ childRunId: created.childRunId, status: "running" }) };
            }
            // 子代理已创建，等待期间抛错（如中断信号）必须先留痕再抛出，
            // 否则运维侧看不到"有个子代理被创建后被放弃"。
            let child;
            try {
              child = await getSubagentManager().wait(created.childRunId, { signal });
            } catch (error) {
              auditDelegate({ ok: false, error: String(error?.message || error), output: "abandoned" }, created.childRunId);
              throw error;
            }
            const childOk = child.status === "completed";
            auditDelegate({ ok: childOk, error: childOk ? "" : String(child.error || "子代理未完成"), output: child.status }, child.childRunId);
            return {
              ok: childOk,
              output: JSON.stringify({ childRunId: child.childRunId, status: child.status, summary: child.summary || "" }),
              error: childOk ? undefined : String(child.error || "子代理未完成")
            };
          }
          const registryTool = getAgentToolRegistry().list({ includeDisabled: true }).find((item) => item.name === String(name));
          if (registryTool && registryTool.source !== "builtin") {
            const providerResult = await getAgentToolRegistry().execute(name, args, { signal, runId: context.runId, sessionId: context.sessionId, profile: context.profile || "" });
            return providerResult;
          }
          const executor = getToolExecutor();
          if (!executor) return { ok: false, error: "工作区根目录未配置，工具不可用" };
          const startedAt = Date.now();
          let result;
          try { result = await executor.execute({ name, parameters: args || {} }, { signal }); }
          catch (error) { result = { success: false, error: error?.message || "工具执行失败" }; }
          const ok = Boolean(result && result.success);
          const category = name === "execute_command" || String(name).startsWith("git") ? "terminal" : name === "write_memory" ? "ai" : "filesystem";
          try {
            getAgentAuditLog().append({
              rootRunId: context.rootRunId || context.runId || "",
              runId: context.runId || "",
              sessionId: context.sessionId || "",
              source: context.source || "chat",
              toolName: String(name),
              args,
              outcome: { ok, error: ok ? "" : String(result?.error || ""), output: ok ? result?.data : "" },
              durationMs: Date.now() - startedAt,
              provider: "builtin"
            });
            getBudgetManager().recordUsage({
              rootRunId: context.rootRunId || context.runId || "",
              runId: context.runId || "",
              toolSteps: 1,
              outputBytes: Buffer.byteLength(JSON.stringify(result?.data ?? result?.error ?? ""), "utf8")
            });
          } catch { /* 运维记录失败不改变工具结果。 */ }
          recordDiagnostic({ level: ok ? "info" : "warn", category, name: "agent-tool-call", details: {
            tool: String(name).slice(0, 64), ok, durationMs: Date.now() - startedAt,
            path: typeof args?.path === "string" ? args.path.slice(0, 260) : "",
            command: typeof args?.command === "string" ? args.command.slice(0, 200) : ""
          } });
          return {
            ok,
            output: ok ? JSON.stringify(result.data ?? null) : undefined,
            error: ok ? undefined : String(result.error || "工具执行失败"),
            truncated: Boolean(result.data && result.data.truncated)
          };
        }
      },
      approval: {
        requestApproval: (payload = {}) => new Promise((resolve) => {
          const approvalId = crypto.randomUUID();
          pendingApprovals.set(approvalId, { resolve, runId: String(payload.runId || ""), sessionId: String(payload.sessionId || ""), toolName: String(payload.toolName || ""), args: payload.args && typeof payload.args === "object" ? payload.args : {} });
          sendToRenderer("agent:event", {
            type: "approval-request", runId: payload.runId, sessionId: payload.sessionId, approvalId,
            toolName: payload.toolName, args: payload.args, scope: payload.scope || null,
            summary: approvalCore.formatApprovalSummary(payload.toolName, payload.args)
          });
        })
      },
      // M1-F5：会话启用的 Skills 每次 run 开始时加载并注入系统提示（runtime 封版，不在此处兜底）
      skills: {
        loadForSession: async (session) => {
          const loader = getSkillLoader();
          const names = Array.isArray(session?.skills) ? session.skills : [];
          if (!loader || !names.length) return [];
          try { return await loader.loadSkills(names); } catch { return []; }
        }
      },
      // M1-F6：跨会话记忆每次 run 开始时加载并注入系统提示（【跨会话记忆】段）。
      // prefs.agentAutoMemory=false 时跳过（在此消费该开关）；返回形状与 runtime 期望的 {name, content} 对齐。
      memories: {
        loadForSession: async () => {
          if (loadWorkbenchPrefs().agentAutoMemory === false) return [];
          const mgr = getMemoryManager();
          if (!mgr) return [];
          try {
            const loaded = await mgr.loadRelevantMemories({});
            return (Array.isArray(loaded) ? loaded : []).map((memory) => ({
              name: String(memory?.name || ""),
              content: String(memory?.content || "")
            }));
          } catch { return []; }
        }
      },
      // P3 项目摘要注入：runtime 同步取字符串拼【项目信息】段（预热/冷缓存语义见 getInjectedProjectSummary）。
      getProjectSummary: getInjectedProjectSummary
    });
  }
  return agentRuntimeInstance;
}
// 技能加载器按 prefs 根目录缓存（同 getToolExecutor 的 key 模式）：prefs 变化时失效重建；
// 非法根（空数组等）时不缓存失败态，下次调用重试。
function getSkillLibrary() {
  if (!skillLibraryInstance) {
    try {
      skillLibraryInstance = createSkillLibrary({ baseDir: path.join(app.getPath("userData"), "agent-skills") });
    } catch (error) {
      console.warn("初始化导入 Skill 库失败:", error?.message || String(error));
      return null;
    }
  }
  return skillLibraryInstance;
}

function getSkillLoader() {
  const roots = loadWorkbenchPrefs().agentSkillRoots;
  const importedRoot = getSkillLibrary()?.rootDir;
  const allRoots = importedRoot ? [importedRoot, ...(Array.isArray(roots) ? roots : [])] : roots;
  const key = Array.isArray(allRoots) ? allRoots.join("|") : "";
  if (skillLoaderCache.key !== key || !skillLoaderCache.loader) {
    try { skillLoaderCache = { key, loader: new SkillLoader(allRoots) }; }
    catch (error) { console.warn("初始化技能加载器失败:", error?.message || String(error)); skillLoaderCache = { key: "", loader: null }; }
  }
  return skillLoaderCache.loader;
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
  // 按 filter 过滤：插件 background 用 {active:true} 拿当前页，用 {} 兜底找训练页。
  // 旧实现无视所有 filter 恒回一条，且 id 写死 9999，会把「换页面」误报成「换标签」。
  const matchTabFilter = (tab, filter = {}) => {
    if (filter.active === true && !tab.active) return false;
    if (filter.currentWindow === true && !tab.currentWindow) return false;
    if (filter.url != null) {
      const pattern = filter.url instanceof RegExp ? filter.url : new RegExp(String(filter.url));
      if (!pattern.test(tab.url)) return false;
    }
    return true;
  };
  chromeApi.tabs.query = asChromeAsync(async (filter = {}) => {
    // 每个网页标签是独立 partition、独立登录态，插件按标签各加载一份，
    // 所以只回自己那一页：把别的账号的页面递过去既越权也会让它切换目标。
    const tab = await workbenchFetchJson("/active-tab");
    // /active-tab 只回 url/title/tabId 这些业务字段，active/currentWindow 由这里补齐：
    // 插件有调用点只查 {active:true} 且没有回退分支，缺这两个字段会直接取不到页面。
    // /active-tab 的业务字段叫 tabId，Chrome 的 tab 对象叫 id，这里做一次改名
    const list = tab && tab.url
      ? [{ ...tab, id: tab.tabId, active: true, currentWindow: true }]
      : [];
    const result = list.filter((item) => matchTabFilter(item, filter));
    workbenchDebugLog("background-polyfill:tabs-query", { count: result.length });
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
  ipcMain.handle("tab:session-adopt-cookies", async (event, payload = {}) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error: "标签会话继承仅允许可信工作台窗口调用" };
    }
    return adoptTabSessionCookies(payload?.sourceTabId, payload?.targetTabId);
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
  // 改为异步并发：原实现是同步目录扫描，renderTaskCenter 每次渲染对每个任务各发一次，
  // 实测 40 个任务目录（每个 8 文件 + 2 子目录各 5 文件）合计 693ms 同步阻塞主进程，
  // 期间所有 webview 标签、终端 IPC、agent 流式回复一起卡住。异步后同组数据 320ms 且不阻塞。
  // 顺便消掉重复 stat：原实现对每个顶层文件 stat 两次（循环内判目录 + pushFile 内取 size）。
  // 两个必须保住的语义：
  // 1) 顺序 —— 消费方 taskArtifactsFromPathsAndFiles / renderRailTray 用 .find() 按 basename
  //    取首个命中，根目录与子目录可能存在同名文件，所以并发结果必须按原顺序回填，不能乱序 push。
  // 2) 符号链接 —— dirent.isDirectory() 是 lstat 语义，指向目录的链接/junction 会被判成非目录；
  //    原 statSync 跟随链接并展开一层，因此对链接项回落到 stat 再判，保持原行为。
  ipcMain.handle("tasks:list-files", async (_event, folderPath) => {
    const target = resolveTaskPath(folderPath);
    if (!target) return [];
    const fileEntry = async (absPath, relPath) => {
      try {
        const stat = await fs.promises.stat(absPath);
        if (stat.isDirectory()) return null;
        return { name: path.basename(absPath), relPath, path: absPath, size: stat.size, mtime: stat.mtimeMs };
      } catch {
        return null;
      }
    };
    let top;
    try {
      top = await fs.promises.readdir(target, { withFileTypes: true });
    } catch {
      return [];
    }
    // 每个顶层项各占一个槽位（目录展开成数组，文件是单条），最后按槽位顺序展平
    const slots = await Promise.all(top.map(async (dirent) => {
      const name = dirent.name;
      const absPath = path.join(target, name);
      let isDir = dirent.isDirectory();
      if (!isDir && dirent.isSymbolicLink()) {
        try { isDir = (await fs.promises.stat(absPath)).isDirectory(); } catch { return []; }
      }
      if (!isDir) {
        const entry = await fileEntry(absPath, name);
        return entry ? [entry] : [];
      }
      let children;
      try {
        children = await fs.promises.readdir(absPath, { withFileTypes: true });
      } catch {
        return [];
      }
      const childEntries = await Promise.all(children.map((child) => (
        fileEntry(path.join(absPath, child.name), `${name}/${child.name}`)
      )));
      return childEntries.filter(Boolean);
    }));
    return slots.flat();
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
  ipcMain.handle("find-replace:read-role-clipboard", (event, request = {}) => {
    if (!trustedFindReplaceSender(event)) {
      return { ok: false, error: "查找替换剪贴板仅允许可信工作台窗口调用" };
    }
    pruneFindReplaceClipboardSnapshots();
    // There is only one active role source per trusted workbench window. If a
    // renderer retries the read without reaching its normal release callback,
    // retire the old bounded snapshot instead of accumulating clipboard data.
    for (const [oldToken, oldSnapshot] of findReplaceClipboardSnapshots) {
      if (oldSnapshot.senderId !== event.sender.id) continue;
      restoreFindReplaceClipboard(oldSnapshot);
      findReplaceClipboardSnapshots.delete(oldToken);
    }
    const requestedWebContentsId = Number(request?.webContentsId) || 0;
    if (!requestedWebContentsId) {
      return { ok: false, error: "未指定目标网页，无法读取角色剪贴板" };
    }
    const target = findReplaceTargetContents(requestedWebContentsId);
    if (!target || Number(activeTabInfo.webContentsId) !== Number(target.id)) {
      return { ok: false, error: "目标网页不是当前活动标签" };
    }
    const payload = readFindReplaceClipboardPayload();
    const parsed = parseRoleClipboard(payload);
    if (!parsed?.role || !parsed.html) {
      return {
        ok: false,
        error: "剪贴板中没有可识别的真实蓝色角色，请先在平台正文复制一个角色"
      };
    }
    const token = crypto.randomUUID();
    findReplaceClipboardSnapshots.set(token, {
      senderId: event.sender.id,
      createdAt: Date.now(),
      capturedFingerprint: findReplaceClipboardFingerprint(payload),
      targetWebContentsId: target?.id || 0,
      role: parsed.role,
      html: boundedClipboardValue(parsed.html, FIND_REPLACE_CLIPBOARD_MAX_HTML),
      text: boundedClipboardValue(parsed.text || serializeRoleMention(parsed.role), FIND_REPLACE_CLIPBOARD_MAX_TEXT),
      rtf: boundedClipboardValue(payload.rtf, FIND_REPLACE_CLIPBOARD_MAX_RTF),
      original: null,
      lastWrittenFingerprint: "",
      wrote: false,
      nativePasteAttempts: new Set(),
      preparedPasteAttempts: new Set()
    });
    return {
      ok: true,
      token,
      role: {
        id: parsed.role.id,
        label: parsed.role.label,
        text: parsed.role.text
      },
      preview: serializeRoleMention(parsed.role),
      source: parsed.source
    };
  });
  ipcMain.handle("find-replace:paste-role", (event, payload = {}) => {
    if (!trustedFindReplaceSender(event)) {
      return { ok: false, error: "查找替换剪贴板仅允许可信工作台窗口调用" };
    }
    const snapshot = findReplaceSnapshotFor(event, payload?.token);
    if (!snapshot) return { ok: false, error: "角色剪贴板快照已失效，请重新读取角色" };
    const target = findReplaceTargetContents(payload?.webContentsId);
    if (!target) return { ok: false, error: "目标网页标签不存在或已切换" };
    if (Number(activeTabInfo.webContentsId) !== Number(target.id)) {
      return { ok: false, error: "目标网页不是当前活动标签" };
    }
    if (snapshot.targetWebContentsId && Number(snapshot.targetWebContentsId) !== Number(target.id)) {
      return { ok: false, error: "角色快照不属于当前网页，请重新读取角色" };
    }
    const attemptId = String(payload?.attemptId || "").slice(0, 128);
    if (attemptId && payload?.triggerInMain !== true) {
      if (snapshot.preparedPasteAttempts?.has(attemptId)) {
        return { ok: false, code: "duplicate-paste-attempt", error: "同一替换尝试已准备过原生粘贴，已阻止重复操作" };
      }
      snapshot.preparedPasteAttempts ||= new Set();
      snapshot.preparedPasteAttempts.add(attemptId);
      while (snapshot.preparedPasteAttempts.size > 2048) {
        const first = snapshot.preparedPasteAttempts.values().next().value;
        snapshot.preparedPasteAttempts.delete(first);
      }
    }
    if (!snapshot.wrote) {
      const current = readFindReplaceClipboardPayload();
      if (findReplaceClipboardFingerprint(current) !== snapshot.capturedFingerprint) {
        return { ok: false, code: "clipboard-changed", error: "检测到剪贴板已被用户更新，已停止替换" };
      }
      snapshot.targetWebContentsId = target.id;
      snapshot.original = current;
      try {
        writeFindReplaceClipboard(snapshot);
      } catch (error) {
        return { ok: false, error: `角色剪贴板写入失败: ${error?.message || String(error)}` };
      }
    } else {
      const currentFingerprint = findReplaceClipboardFingerprint(readFindReplaceClipboardPayload());
      if (currentFingerprint !== snapshot.lastWrittenFingerprint) {
        return { ok: false, code: "clipboard-changed", error: "检测到剪贴板已被用户更新，已停止替换" };
      }
    }
    if (payload?.triggerInMain === true) {
      if (attemptId && snapshot.nativePasteAttempts?.has(attemptId)) {
        return { ok: false, code: "duplicate-paste-attempt", error: "同一替换尝试已发出原生粘贴，已阻止重复操作" };
      }
      try {
        if (attemptId) {
          snapshot.nativePasteAttempts ||= new Set();
          snapshot.nativePasteAttempts.add(attemptId);
          while (snapshot.nativePasteAttempts.size > 2048) {
            const first = snapshot.nativePasteAttempts.values().next().value;
            snapshot.nativePasteAttempts.delete(first);
          }
        }
        target.paste();
        return { ok: true, pasted: true, token: String(payload.token || ""), attemptId };
      } catch (error) {
        return { ok: false, error: `网页原生粘贴失败: ${error?.message || String(error)}` };
      }
    }
    return { ok: true, clipboardReady: true, token: String(payload.token || "") };
  });
  ipcMain.handle("find-replace:release-role-clipboard", (event, token) => {
    if (!trustedFindReplaceSender(event)) {
      return { ok: false, error: "查找替换剪贴板仅允许可信工作台窗口调用" };
    }
    const snapshot = findReplaceSnapshotFor(event, token);
    if (!snapshot) return { ok: true, released: false };
    restoreFindReplaceClipboard(snapshot);
    findReplaceClipboardSnapshots.delete(String(token || ""));
    return { ok: true, released: true };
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
    const extensionId = requireExtensionCapability(event, "tabs");
    // 侧边面板属于某个标签的会话：只返回它自己标签的实时地址。
    // 以前这里直接回全局 activeTabInfo，切到别的公司主页后，后台面板轮询到的
    // 就是别的标签的地址，插件把它当成「换了训练页」而重置。
    return tabInfoForExtensionSession(extensionId, event.sender.session);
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
    if (!clean || !llmRegistry.isKnownModelId(clean)) return { ok: false, error: "未知模型，无法设为默认" };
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
  ipcMain.handle("ai:set-base-url", (_event, rawUrl) => {
    const trimmed = String(rawUrl ?? "").trim();
    const next = trimmed ? normalizeLlmBaseUrl(trimmed) : "";
    if (trimmed && !next) return { ok: false, error: "地址不合法：仅支持 https，或本机回环 http（127.0.0.1/localhost）" };
    saveWorkbenchPrefs({ ...loadWorkbenchPrefs(), llmBaseUrl: next });
    return { ok: true, baseUrl: next || llmRegistry.LLM_GATEWAY_BASE_URL, isDefault: !next };
  });
  ipcMain.handle("ai:fetch-models", async () => {
    if (!readLlmApiKey()) return { ok: false, error: "尚未配置 API key" };
    const result = await refreshModelCatalog();
    if (!result.ok) return result;
    const catalog = result.catalog;
    return {
      ok: true,
      catalog,
      stats: {
        total: catalog.total,
        chatFamilies: catalog.families.filter((f) => f.kind === "chat").length,
        nonChatFamilies: catalog.families.filter((f) => f.kind === "non-chat").length,
        fetchedAt: catalog.fetchedAt
      }
    };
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

  // ===== 工作流（P4）：定义/执行/历史/调度均由主进程统一校验 =====
  const workflow = () => getWorkflowService();
  const workflowSenderOk = (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
  const workflowPayload = (payload) => payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  ipcMain.handle("workflow:list", (event, filter) => workflowSenderOk(event) ? workflow().list(workflowPayload(filter)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:get", (event, id) => workflowSenderOk(event) ? workflow().get(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:validate", (event, yaml) => workflowSenderOk(event) ? workflow().validate(typeof yaml === "string" ? yaml : "") : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:create", (event, payload) => workflowSenderOk(event) ? workflow().create(workflowPayload(payload)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:update", (event, payload) => workflowSenderOk(event) ? workflow().update(workflowPayload(payload)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:delete", (event, id) => workflowSenderOk(event) ? workflow().delete(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:versions", (event, id) => workflowSenderOk(event) ? workflow().versions(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:revert", (event, id, version) => workflowSenderOk(event) ? workflow().revert(String(id || ""), Number(version)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:run", (event, payload) => workflowSenderOk(event) ? workflow().run(workflowPayload(payload)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:pause", (event, id) => workflowSenderOk(event) ? workflow().pause(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:resume", (event, id) => workflowSenderOk(event) ? workflow().resume(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:cancel", (event, id) => workflowSenderOk(event) ? workflow().cancel(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:progress", (event) => workflowSenderOk(event) ? workflow().progress() : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:history", (event, id) => workflowSenderOk(event) ? workflow().history(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:execution-details", (event, id) => workflowSenderOk(event) ? workflow().executionDetails(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:generate", (event, payload) => workflowSenderOk(event) ? workflow().generate(workflowPayload(payload)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:schedule-list", (event) => workflowSenderOk(event) ? workflow().scheduleList() : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:schedule-create", (event, payload) => workflowSenderOk(event) ? workflow().scheduleCreate(workflowPayload(payload)) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:schedule-delete", (event, id) => workflowSenderOk(event) ? workflow().scheduler.delete(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:schedule-enable", (event, id) => workflowSenderOk(event) ? workflow().scheduler.enable(String(id || "")) : { ok: false, error: "请求来源不可信" });
  ipcMain.handle("workflow:schedule-disable", (event, id) => workflowSenderOk(event) ? workflow().scheduler.disable(String(id || "")) : { ok: false, error: "请求来源不可信" });

  // ===== 对话（P1）：会话 CRUD 与消息发送；流式事件经 "agent:event" 推送 =====
  ipcMain.handle("agent:list-sessions", () => ({ ok: true, sessions: agentStore().listSessions() }));
  ipcMain.handle("agent:get-session", (_event, sessionId) => {
    const session = agentStore().readSession(String(sessionId || ""));
    return session ? { ok: true, session } : { ok: false, error: "会话不存在" };
  });
  ipcMain.handle("agent:create-session", (_event, model) => {
    const clean = llmRegistry.sanitizeModelId(model) || loadWorkbenchPrefs().llmDefaultModel;
    return { ok: true, session: agentStore().createSession({ model: clean }) };
  });
  ipcMain.handle("agent:delete-session", (_event, sessionId) => ({ ok: agentStore().deleteSession(String(sessionId || "")) }));
  ipcMain.handle("agent:rename-session", (_event, sessionId, title) => {
    const session = agentStore().renameSession(String(sessionId || ""), title);
    return session ? { ok: true, session } : { ok: false, error: "会话不存在" };
  });
  ipcMain.handle("agent:send", (_event, payload = {}) => {
    const clean = llmRegistry.sanitizeModelId(payload?.model) || loadWorkbenchPrefs().llmDefaultModel;
    const model = llmRegistry.isKnownModelId(clean) ? clean : loadWorkbenchPrefs().llmDefaultModel;
    return agentRuntime().startChat({
      sessionId: String(payload?.sessionId || ""),
      text: payload?.text,
      model
    });
  });
  // 失败/中断后的续跑：不需要新的用户输入，模型取会话落库值。
  // renderer 不得指定模型 —— 续跑的语义是"接着原来那次跑"，换模型就不是续跑了。
  ipcMain.handle("agent:resume", (event, sessionId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return agentRuntime().resumeChat({ sessionId: String(sessionId || "") });
  });
  ipcMain.handle("agent:list-subagents", (event, filter = {}) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const input = filter && typeof filter === "object" && !Array.isArray(filter) ? filter : {};
    return { ok: true, subagents: getSubagentManager().list({
      parentRunId: String(input.parentRunId || ""),
      rootRunId: String(input.rootRunId || ""),
      status: String(input.status || "")
    }).slice(0, 100) };
  });
  ipcMain.handle("agent:get-subagent", (event, childRunId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const subagent = getSubagentManager().get(String(childRunId || ""));
    return subagent ? { ok: true, subagent } : { ok: false, error: "子代理不存在" };
  });
  ipcMain.handle("agent:cancel-subagent", (event, childRunId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return getSubagentManager().cancel(String(childRunId || ""));
  });
  ipcMain.handle("agent:list-subagent-profiles", (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return { ok: true, profiles: listSubagentProfiles() };
  });
  // 被 await 的 requestApproval 才会立刻以 cancelled 收口，run 不会带着半截工具结果继续。
  ipcMain.handle("agent:cancel", (_event, runId) => {
    const clean = String(runId || "");
    const result = agentRuntime().cancel(clean);
    getSubagentManager().cancelChildren(clean);
    resolvePendingApprovalsForRun(clean, { allow: false, cancelled: true });
    return result;
  });
  // F3：审批决定。目录由主进程从 pending args 推导，不接受 renderer 传入；
  // editedContent 净化后按工具映射为 executor 参数名（write_file→content / edit_file→new_content）。
  ipcMain.handle("agent:approval", (event, payload = {}) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error: "请求来源不可信" };
    const approvalId = String(payload?.approvalId || "");
    const entry = pendingApprovals.get(approvalId);
    if (!entry) return { ok: false, error: "审批不存在或已处理" };
    const decision = payload?.decision === "allow" ? "allow" : payload?.decision === "deny" ? "deny" : "";
    if (!decision) return { ok: false, error: "审批决定不合法" };
    const edited = approvalCore.buildEditedArgs(entry.toolName, payload?.editedContent);
    if (!edited.ok) return { ok: false, error: edited.error };
    pendingApprovals.delete(approvalId);
    let rememberDir = false;
    if (decision === "allow" && payload?.rememberDir === true && entry.sessionId && entry.source !== "workflow") {
      const dir = approvalCore.deriveDirFromArgs(entry.args);   // 目录由主进程推导，不接受 renderer 传入
      if (dir) {
        const set = sessionApprovedDirs.get(entry.sessionId) || new Set();
        set.add(dir);
        sessionApprovedDirs.set(entry.sessionId, set);
        rememberDir = true;
      }
    }
    // 文件级授权：路径同样由主进程从落库参数推导，不接受 renderer 传入，
    // 否则 renderer 可以把授权范围指到任意文件上。
    let rememberFile = false;
    if (decision === "allow" && payload?.rememberFile === true && entry.sessionId && entry.source !== "workflow") {
      const filePath = approvalCore.deriveFileFromArgs(entry.args);
      if (filePath) {
        const set = sessionApprovedFiles.get(entry.sessionId) || new Set();
        set.add(filePath);
        sessionApprovedFiles.set(entry.sessionId, set);
        rememberFile = true;
      }
    }
    entry.resolve({ allow: decision === "allow", editedArgs: edited.editedArgs || undefined, rememberDir, rememberFile });
    sendToRenderer(entry.source === "workflow" ? "workflow:event" : "agent:event", { type: "approval-resolved", runId: entry.runId, sessionId: entry.sessionId, approvalId, allow: decision === "allow" });
    if (decision === "deny") recordDiagnostic({ level: "warn", category: "security", name: "agent-approval-denied", details: { tool: entry.toolName, source: entry.source || "agent" } });
    return { ok: true };
  });

  ipcMain.handle("agent:search", async (event, payload = {}) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    try {
      const results = await getAgentSearch().query({
        query: String(input.query || "").slice(0, 200),
        kinds: Array.isArray(input.kinds) ? input.kinds.slice(0, 4).map((item) => String(item).slice(0, 24)) : [],
        limit: Math.max(1, Math.min(100, Number(input.limit) || 50))
      });
      return { ok: true, results };
    } catch (error) {
      return { ok: false, error: String(error?.message || "Agent 搜索失败") };
    }
  });
  ipcMain.handle("agent:get-diagnostics", (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return { ok: true, diagnostics: getAgentSearch().diagnostics() };
  });
  ipcMain.handle("agent:get-budget", (event, rootRunId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const budget = getBudgetManager().get(String(rootRunId || ""));
    return budget ? { ok: true, budget } : { ok: false, error: "预算记录不存在" };
  });
  ipcMain.handle("agent:list-budgets", (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return { ok: true, budgets: getBudgetManager().list().slice(-100) };
  });
  // 按本地日历日归集：回答"今天/这周花了多少"。只取最近 30 天，避免面板无界增长。
  // 文件改动撤销：Agent 写坏文件后的唯一回退手段（本仓大量文件未被 git 跟踪）。
  ipcMain.handle("agent:list-file-changes", (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const executor = getToolExecutor();
    if (!executor) return { ok: false, error: "工具执行器不可用" };
    return { ok: true, changes: executor.listFileChanges() };
  });
  ipcMain.handle("agent:revert-file-change", async (event, changeId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const executor = getToolExecutor();
    if (!executor) return { ok: false, error: "工具执行器不可用" };
    const result = await executor.revertFileChange(String(changeId || ""));
    return result?.success ? { ok: true, data: result.data } : { ok: false, error: result?.error || "撤销失败" };
  });
  ipcMain.handle("agent:list-daily-budgets", (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return { ok: true, daily: getBudgetManager().listDaily().slice(0, 30) };
  });
  ipcMain.handle("agent:export-timeline", async (event, rootRunId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: "窗口不可用" };
    const picked = await dialog.showOpenDialog(mainWindow, { title: "选择 Agent 时间线导出目录", properties: ["openDirectory", "createDirectory"] });
    if (picked.canceled || !picked.filePaths.length) return { ok: true, cancelled: true };
    return getAgentAuditLog().exportTimeline({ rootRunId: String(rootRunId || ""), targetDir: picked.filePaths[0] });
  });
  ipcMain.handle("agent:list-providers", (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return { ok: true, providers: getAgentToolRegistry().list({ includeDisabled: true }).filter((item) => item.kind !== "builtin") };
  });
  ipcMain.handle("agent:set-provider-permission", (event, providerId, patch = {}) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const id = String(providerId || "").slice(0, 120);
    const input = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    return getAgentToolRegistry().setPermission(id, { enabled: input.enabled === true });
  });
  ipcMain.handle("agent:unregister-provider", (event, providerId) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    return getAgentToolRegistry().unregisterProvider(String(providerId || "").slice(0, 120));
  });

  // ===== 记忆系统 (P3/M1-F6)：跨会话记忆，统一走 getMemoryManager()（userData 同源，与工具执行器共用） =====
  const memoryManagerUnavailable = () => ({ ok: false, error: "记忆目录不可用" });
  // 类型白名单：IPC 边界守卫，拒绝 `..` 等路径片段（delete/load 不接受未知 type）
  const isMemoryType = (value) => ["user", "project", "task"].includes(value);

  ipcMain.handle("agent:write-memory", async (_event, memoryData = {}) => {
    const mgr = getMemoryManager();
    if (!mgr) return memoryManagerUnavailable();
    try {
      const { type, name, content, tags = [] } = memoryData;
      const result = await mgr.writeMemory(
        String(type || ""),
        String(name || ""),
        String(content || ""),
        Array.isArray(tags) ? tags : []
      );
      return { ok: result.success, ...result };
    } catch (err) {
      return { ok: false, error: String(err?.message || "写入记忆失败") };
    }
  });

  ipcMain.handle("agent:load-memories", async (_event, filters = {}) => {
    const mgr = getMemoryManager();
    if (!mgr) return memoryManagerUnavailable();
    try {
      const cleanFilters = filters && typeof filters === "object" && !Array.isArray(filters) ? { ...filters } : {};
      if (cleanFilters.type !== undefined && !isMemoryType(String(cleanFilters.type))) delete cleanFilters.type;
      const memories = await mgr.loadMemories(cleanFilters);
      return { ok: true, memories };
    } catch (err) {
      return { ok: false, error: String(err?.message || "加载记忆失败") };
    }
  });

  ipcMain.handle("agent:get-memories-stats", async () => {
    const mgr = getMemoryManager();
    if (!mgr) return memoryManagerUnavailable();
    try {
      const stats = await mgr.getMemoriesStats();
      return { ok: true, stats };
    } catch (err) {
      return { ok: false, error: String(err?.message || "获取记忆统计失败") };
    }
  });

  // M1-F6：删除记忆。deleteMemory 返回 {success, error?}；type 走白名单；
  // name 拒绝路径分隔符/控制字符（拼接目标固定为 <userData>/agent-memory/<type>/<name>.md，防 `../` 穿越）。
  ipcMain.handle("agent:delete-memory", async (_event, type, name) => {
    const mgr = getMemoryManager();
    if (!mgr) return memoryManagerUnavailable();
    const cleanType = String(type || "");
    const cleanName = String(name || "").trim();
    if (!isMemoryType(cleanType)) return { ok: false, error: "记忆类型不合法" };
    if (!cleanName || cleanName.length > 200 || /[/\\\u0000-\u001f]/.test(cleanName)) return { ok: false, error: "记忆名称不合法" };
    try {
      const result = await mgr.deleteMemory(cleanType, cleanName);
      return result && result.success ? { ok: true } : { ok: false, error: String(result?.error || "删除失败") };
    } catch (err) {
      return { ok: false, error: String(err?.message || "删除失败") };
    }
  });

  // ===== Skill 系统（P3/M1-F5）：加载领域知识；根目录来自 prefs.agentSkillRoots =====
  ipcMain.handle("agent:load-skills", async (_event, skillNames) => {
    const loader = getSkillLoader();
    if (!loader) return { ok: false, error: "技能目录未配置或不可用" };
    try {
      const skills = await loader.loadSkills(Array.isArray(skillNames) ? skillNames : []);
      return { ok: true, skills };
    } catch (err) {
      return { ok: false, error: String(err?.message || "加载 Skills 失败") };
    }
  });

  ipcMain.handle("agent:get-available-skills", async () => {
    const loader = getSkillLoader();
    if (!loader) return { ok: false, error: "技能目录未配置或不可用" };
    try {
      const skills = await loader.listAvailableSkills();
      return { ok: true, skills };
    } catch (err) {
      return { ok: false, error: String(err?.message || "列出 Skills 失败") };
    }
  });

  ipcMain.handle("agent:pick-skill", async (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: "窗口不可用" };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择 Skill 目录或 ZIP 文件",
      properties: ["openFile", "openDirectory"],
      filters: [{ name: "Skill 包", extensions: ["zip"] }]
    });
    if (picked.canceled || !picked.filePaths.length) return { ok: true, cancelled: true };
    return { ok: true, path: picked.filePaths[0] };
  });

  ipcMain.handle("agent:import-skill", async (event, sourcePath) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const library = getSkillLibrary();
    if (!library) return { ok: false, error: "Skill 存储不可用" };
    return library.importSkill(String(sourcePath || ""));
  });

  ipcMain.handle("agent:list-imported-skills", async (event) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const library = getSkillLibrary();
    if (!library) return { ok: false, error: "Skill 存储不可用" };
    try { return { ok: true, skills: await library.listImportedSkills() }; }
    catch (err) { return { ok: false, error: String(err?.message || "列出已导入 Skills 失败") }; }
  });

  ipcMain.handle("agent:remove-skill", async (event, name) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    const library = getSkillLibrary();
    if (!library) return { ok: false, error: "Skill 存储不可用" };
    const result = await library.removeSkill(String(name || ""));
    if (result.ok) skillLoaderCache = { key: "", loader: null };
    return result;
  });

  // M1-F5：设置会话启用的 Skills（以当前可用列表过滤 + 上限 16，形状与 agent-store 净化一致）
  ipcMain.handle("agent:set-session-skills", async (_event, sessionId, skills) => {
    const session = agentStore().readSession(String(sessionId || ""));
    if (!session) return { ok: false, error: "会话不存在" };
    const loader = getSkillLoader();
    const available = new Set(loader ? (await loader.listAvailableSkills()).map((s) => s.name) : []);
    const clean = Array.isArray(skills) ? skills.map((s) => String(s || "").trim()).filter((s) => available.has(s)).slice(0, 16) : [];
    session.skills = clean;
    const saved = agentStore().saveSession(session);
    return saved ? { ok: true, skills: saved.skills } : { ok: false, error: "保存失败" };
  });

  // P3 项目摘要：生成或获取缓存的项目信息（用于 Agent 系统提示）
  ipcMain.handle("agent:generate-project-summary", async (_event, workspaceRoot = "") => {
    try {
      const root = String(workspaceRoot || "").trim();
      if (!root) return { ok: false, error: "未指定工作目录" };

      const cacheKey = `summary:${root}`;
      if (projectSummaryCache.has(cacheKey)) {
        return { ok: true, summary: projectSummaryCache.get(cacheKey), cached: true };
      }

      const summary = await projectSummarizer.generateSummary(root);
      // F8：错误摘要不写缓存——目录恢复后重试仍可生成（与 summarizer 内 buildErrorSummary 语义一致）
      if (summary && !summary.error) {
        projectSummaryCache.set(cacheKey, summary);
        // 注入用文本缓存同步刷新（format 命中实例缓存，避免 run 时冷启动）
        try {
          const text = await projectSummarizer.format(root);
          if (text) projectSummaryTextCache.set(root, String(text));
        } catch {}
      }
      return { ok: true, summary, cached: false };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle("agent:get-cached-summary", (_event, workspaceRoot = "") => {
    try {
      const root = String(workspaceRoot || "").trim();
      if (!root) return { ok: false, summary: null };

      const cacheKey = `summary:${root}`;
      const summary = projectSummaryCache.get(cacheKey);
      return { ok: Boolean(summary), summary: summary || null };
    } catch (error) {
      return { ok: false, summary: null, error: error?.message || String(error) };
    }
  });

  // P3：上下文窗口管理
  ipcMain.handle("agent:set-context-window", (event, sessionId, windowSize) => {
    if (!isMainRendererEvent(event)) return { ok: false, error: "请求来源不可信" };
    try {
      const store = agentStore();
      const session = store.readSession(String(sessionId || ""));
      if (!session) return { ok: false, error: "会话不存在" };

      const size = Number(windowSize);
      if (![128000, 256000, 512000, 1000000].includes(size)) {
        return { ok: false, error: "无效的窗口大小" };
      }

      session.contextConfig = { windowSize: size };
      // saveSession 写盘失败只会 console.warn 并返回 null，必须据此回报失败，
      // 否则渲染端提示「已切换」而设置在重启后丢失（与同级 set-session-skills 对齐）
      const saved = store.saveSession(session);
      if (!saved) return { ok: false, error: "保存失败" };
      return { ok: true, windowSize: size };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle("agent:get-context-stats", (_event, sessionId) => {
    try {
      const { ContextManager } = require("./agent-context-manager.js");
      const { estimateMessagesTokens } = require("./agent-context-helpers.js");
      const store = agentStore();
      const session = store.readSession(String(sessionId || ""));
      if (!session) return { ok: false, error: "会话不存在" };

      const windowSize = session.contextConfig?.windowSize || 256000;
      const manager = new ContextManager(windowSize);
      const currentTokens = estimateMessagesTokens(session.messages);

      return {
        ok: true,
        stats: {
          windowSize,
          totalBudget: manager.totalTokens,
          currentUsage: currentTokens,
          utilization: manager.getUtilization(currentTokens),
          remaining: manager.getRemainingBudget(currentTokens),
          warningThreshold: manager.warningThreshold,
          compressionThreshold: manager.compressionThreshold,
          shouldWarn: manager.shouldWarn(currentTokens),
          shouldCompress: manager.shouldCompress(currentTokens)
        }
      };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle("agent:get-context-presets", () => {
    try {
      const { ContextManager } = require("./agent-context-manager.js");
      return { ok: true, presets: ContextManager.getPresets() };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  // M1-F7：手动强制压缩（force 跳过 70% 阈值检查）。成功后写回并保存会话；
  // 失败/保存失败一律保持原历史不变，仅返回错误文案（renderer toast）。
  ipcMain.handle("agent:compact-session", async (_event, sessionId) => {
    const session = agentStore().readSession(String(sessionId || ""));
    if (!session) return { ok: false, error: "会话不存在" };
    try {
      const result = await contextCompressor.compress(session.messages, {
        windowSize: session.contextConfig?.windowSize || 256000,
        model: session.model || undefined,
        force: true
      });
      if (!result?.compressed) {
        // 历史条数不足以压缩（如低于最低保留量）：视为成功但无事发生
        return { ok: true, compressed: false, stats: null, messageCount: session.messages.length };
      }
      session.messages = result.messages;
      const saved = agentStore().saveSession(session);
      if (!saved) return { ok: false, error: "保存失败" };
      return { ok: true, compressed: true, stats: result.stats || null, messageCount: saved.messages.length };
    } catch (error) {
      return { ok: false, error: "压缩失败，历史保持不变" };
    }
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

  ipcMain.handle("tokenbox:status", () => ({ available: true, mode: "native" }));
  ipcMain.handle("tokenbox:backup", async () => callTokenboxCore("backup_database", {}));
  ipcMain.handle("tokenbox:rebuild", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const provider = normalizeTokenboxProvider(body.provider);
      return await callTokenboxCore("rebuild_usage_ledger", {
        ...(provider && provider !== "all" ? { provider } : {})
      });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:refresh", async (_event, payload = {}) => {
    try {
      const filter = normalizeTokenboxFilter(payload && typeof payload === "object" ? payload.filter : {});
      const result = await getTokenboxCore().refresh_dashboard({ filter });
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
      return await callTokenboxCore("get_evidence", {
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
      return await callTokenboxCore("export_dashboard", { filter, format });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:audit", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      return await callTokenboxCore("get_audit_summary", { filter });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:export-audit", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      const format = normalizeTokenboxFormat(body.format, ["json", "md"]);
      return await callTokenboxCore("export_audit_report", { filter, format });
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
      return await callTokenboxCore("import_relay", {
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
      return await callTokenboxCore("get_reconciliation", { filter });
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });
  ipcMain.handle("tokenbox:export-reconciliation", async (_event, payload = {}) => {
    try {
      const body = payload && typeof payload === "object" ? payload : {};
      const filter = normalizeTokenboxFilter(body.filter || {});
      const format = normalizeTokenboxFormat(body.format, ["json", "csv"]);
      return await callTokenboxCore("export_reconciliation", { filter, format });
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
  ipcMain.handle("homework-variance:parse-url", (_e, payload) => runHomeworkVarianceProxy((c) => c.parseUrl(payload || {})));
  ipcMain.handle("homework-variance:jobs:list", () => runHomeworkVarianceProxy((c) => c.listJobs()));
  ipcMain.handle("homework-variance:jobs:get", (_e, jobId) => runHomeworkVarianceProxy((c) => c.getJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:jobs:start", (_e, jobId) => runHomeworkVarianceProxy((c) => c.startJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:jobs:cancel", (_e, jobId) => runHomeworkVarianceProxy((c) => c.cancelJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:jobs:delete", (_e, jobId) => runHomeworkVarianceProxy((c) => c.deleteJob(String(jobId || ""))));
  ipcMain.handle("homework-variance:score-breakdown", (_e, payload) => runHomeworkVarianceProxy((c) => c.scoreBreakdown(String(payload?.jobId || ""), Number(payload?.fileIndex || 0))));
  ipcMain.handle("homework-variance:summary", (_e, jobId) => runHomeworkVarianceProxy((c) => c.summary(String(jobId || ""))));
  ipcMain.handle("homework-variance:pick-files", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true, paths: [] };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择作业文件",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "作业文件", extensions: ["doc", "docx", "pdf", "ppt", "pptx", "txt", "png", "jpg", "jpeg"] }]
    });
    return { canceled: picked.canceled, paths: picked.filePaths || [] };
  });
  ipcMain.handle("homework-variance:jobs:create", (_e, payload) => runHomeworkVarianceProxy((c) => {
    const { files = [], ...fields } = payload || {};
    return c.createJob(fields, files);
  }));
  ipcMain.handle("homework-variance:report:download", (_e, payload) => runHomeworkVarianceProxy(async (c) => {
    const { bytes, filename } = await c.downloadReport(String(payload?.jobId || ""), Number(payload?.fileIndex || 0));
    return saveHomeWorkVarianceDownload(bytes, filename);
  }));
  ipcMain.handle("homework-variance:excel:download", (_e, jobId) => runHomeworkVarianceProxy(async (c) => {
    const { bytes, filename } = await c.exportExcel(String(jobId || ""));
    return saveHomeWorkVarianceDownload(bytes, filename);
  }));
  ipcMain.handle("homework-variance:analyses:create", (_e, payload) => runHomeworkVarianceProxy((c) => c.createAnalysis(String(payload?.filePath || ""), payload?.url)));
  ipcMain.handle("homework-variance:analyses:get", (_e, analysisId) => runHomeworkVarianceProxy((c) => c.getAnalysis(String(analysisId || ""))));
  ipcMain.handle("homework-variance:analyses:update", (_e, payload) => runHomeworkVarianceProxy((c) => c.updateAnalysis(String(payload?.analysisId || ""), payload?.rubric)));
  ipcMain.handle("homework-variance:analyses:approve", (_e, analysisId) => runHomeworkVarianceProxy((c) => c.approveAnalysis(String(analysisId || ""))));
  ipcMain.handle("homework-variance:analyses:sync-preview", (_e, analysisId) => runHomeworkVarianceProxy((c) => c.syncPreview(String(analysisId || ""))));
  ipcMain.handle("homework-injector:status", () => ({ available: Boolean(resolveHomeworkInjectorRoot()) }));
  ipcMain.handle("homework-injector:pick-files", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true, paths: [] };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择作业文档",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "作业文档", extensions: ["docx", "pdf", "doc", "txt", "md"] },
        { name: "全部文件", extensions: ["*"] }
      ]
    });
    const pickedPaths = picked.filePaths || [];
    if (!homeworkInjectorLastPickedPaths) homeworkInjectorLastPickedPaths = new Set();
    for (const pickedPath of pickedPaths) homeworkInjectorLastPickedPaths.add(path.resolve(pickedPath));
    return { canceled: picked.canceled, paths: pickedPaths };
  });
  ipcMain.handle("homework-injector:models", () => {
    try { return { success: true, ...getHomeworkInjectorService().getModels() }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:llm-settings:get", () => {
    try { return { success: true, ...getHomeworkInjectorService().getLlmSettingsStatus() }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:llm-settings:save", (_event, payload) => {
    try { return { success: true, ...getHomeworkInjectorService().saveLlmSettings(payload || {}) }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:llm:test", async (_event, payload) => {
    try { return { success: true, ...(await getHomeworkInjectorService().testLlm(payload || {})) }; }
    catch (error) { return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) }; }
  });
  ipcMain.handle("homework-injector:inject:start", async (_event, payload) => {
    const requestedPaths = Array.isArray(payload?.filePaths) ? payload.filePaths : [];
    if (!requestedPaths.length || !requestedPaths.every((filePath) => homeworkInjectorLastPickedPaths.has(path.resolve(filePath)))) {
      return { success: false, error: "文件未经过本次选择，请重新选择文件" };
    }
    try {
      const service = getHomeworkInjectorService();
      const result = await service.runInject(payload || {}, {
        onEvent: (event) => sendToRenderer("homework-injector:event", event)
      });
      return { success: true, result };
    } catch (error) {
      return { success: false, error: getHomeworkInjectorServiceSafeMessage(error) };
    }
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

  // P3：预热项目摘要文本缓存——agent run 开始时 runtime 同步取用（见 getInjectedProjectSummary），
  // 在窗口加载/用户发首条消息前完成，避免首个 run 注入缺失。
  refreshProjectSummaryText(firstWorkspaceRoot());

  app.on("second-instance", (event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      handleCommandLineArgs(commandLine);
    }
  });

  app.on("web-contents-created", (_event, contents) => {
    configureSessionPermissions(contents.session);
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
  getWorkflowService();
  await loadAgentProviderManifest();

  // Check if dragged onto icon on cold startup
  setTimeout(() => {
    handleCommandLineArgs(process.argv);
  }, 1500);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let tabSessionQuitFlushed = false;
let workflowQuitFlushed = false;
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
  if (!workflowQuitFlushed) {
    event.preventDefault();
    workflowQuitFlushed = true;
    Promise.resolve(workflowServiceInstance?.shutdown?.()).catch(() => {}).finally(() => {
      app.quit();
    });
    Promise.resolve(subagentManagerInstance?.shutdown?.()).catch(() => {});
    return;
  }
  diagnosticsStore?.revokeShareSync?.();
  getAgentToolRegistry()?.close?.();
  stopHomeworkVariance();
  agentRuntimeInstance?.shutdown?.();
  // F3：退出兜底——把仍悬挂的审批全部按 cancelled 解开，避免 runtime 的 await 悬挂泄漏
  resolvePendingApprovalsForRun("", { allow: false, cancelled: true });
});

app.on("window-all-closed", () => {
  stopTerminal();
  stopHomeworkVariance();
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
