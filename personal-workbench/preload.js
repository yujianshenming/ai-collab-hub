const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("workbench", {
  updateActiveTabInfo: (info) => ipcRenderer.send("tab:active-update", info),
  prepareTabSessions: (tabs) => ipcRenderer.invoke("tab:session-prepare", Array.isArray(tabs) ? tabs : []),
  registerTabWebContents: (tabId, webContentsId) => ipcRenderer.invoke("tab:session-register", tabId, webContentsId),
  getTabSessionInfo: (tabId) => ipcRenderer.invoke("tab:session-info", tabId),
  updateActiveTaskInfo: (info) => ipcRenderer.invoke("task:active-update", info),
  prepareTaskFolder: (task) => ipcRenderer.invoke("tasks:prepare-folder", task),
  activateTaskFolder: (task) => ipcRenderer.invoke("tasks:activate-folder", task),
  cleanupTaskFolder: (folderPath) => ipcRenderer.invoke("tasks:cleanup-folder", folderPath),
  openTaskFolder: (folderPath) => ipcRenderer.invoke("tasks:open-folder", folderPath),
  listTaskFolder: (folderPath) => ipcRenderer.invoke("tasks:list-folder", folderPath),
  listTaskFiles: (folderPath) => ipcRenderer.invoke("tasks:list-files", folderPath),
  taskFileAction: (action, filePath, extra = {}) =>
    ipcRenderer.invoke("tasks:file-action", { action, filePath, ...(extra && typeof extra === "object" ? extra : {}) }),
  readTaskTextFile: (filePath) => ipcRenderer.invoke("tasks:read-text-file", filePath),
  testInjectField: (webContentsId, selector, value) =>
    ipcRenderer.invoke("platform:test-inject", { webContentsId, selector, value }),
  onTaskFolderChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("task-folder-changed", listener);
    return () => ipcRenderer.removeListener("task-folder-changed", listener);
  },
  pickSystemFiles: () => ipcRenderer.invoke("dialog:pick-files"),
  onUploadChooseFiles: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("upload:choose-files", listener);
    return () => ipcRenderer.removeListener("upload:choose-files", listener);
  },
  resolveUploadFiles: (requestId, paths) => ipcRenderer.invoke("upload:resolve-files", requestId, paths),
  cropImage: (filePath) => ipcRenderer.invoke("tasks:crop-image", filePath),
  getWorkbenchPrefs: () => ipcRenderer.invoke("prefs:get-workbench"),
  setWorkbenchPrefs: (prefs) => ipcRenderer.invoke("prefs:set-workbench", prefs),
  // 公司模型网关（M2）：key 只进不出，renderer 仅能拿到 configured 布尔与注册表快照
  aiGetConfig: () => ipcRenderer.invoke("ai:get-config"),
  aiSetSecret: (key) => ipcRenderer.invoke("ai:set-secret", key),
  aiClearSecret: () => ipcRenderer.invoke("ai:clear-secret"),
  aiSetDefaultModel: (modelId) => ipcRenderer.invoke("ai:set-default-model", modelId),
  aiListModels: () => ipcRenderer.invoke("ai:list-models"),
  aiTestModel: (modelId) => ipcRenderer.invoke("ai:test-model", modelId),
  aiSetBaseUrl: (url) => ipcRenderer.invoke("ai:set-base-url", url),
  aiFetchModels: () => ipcRenderer.invoke("ai:fetch-models"),
  aiParseTodoLines: (payload) => ipcRenderer.invoke("ai:parse-todo-lines", payload),
  // 问题 #4：明确的取消入口，按 requestId 中止主进程里进行中的 AI 解析请求
  aiCancelParse: (requestId) => ipcRenderer.invoke("ai:cancel-parse", requestId),
  generateCardsFromScript: (payload) => ipcRenderer.invoke("cards:generate-from-script", payload),
  cancelCardsGeneration: () => ipcRenderer.invoke("cards:cancel-generation"),
  saveGeneratedCards: (payload) => ipcRenderer.invoke("cards:save-generated", payload),
  getCardsHistory: () => ipcRenderer.invoke("cards:get-history"),
  loadCardsHistory: (historyId) => ipcRenderer.invoke("cards:load-history", historyId),
  deleteCardsHistory: (historyId) => ipcRenderer.invoke("cards:delete-history", historyId),
  clearCardsHistory: () => ipcRenderer.invoke("cards:clear-history"),
  pickTodoFile: () => ipcRenderer.invoke("dialog:pick-todo-file"),
  readTodoFile: () => ipcRenderer.invoke("tasks:read-todo-file"),
  writeTodoFile: (text) => ipcRenderer.invoke("tasks:write-todo-file", text),
  readWeeklyTasks: () => ipcRenderer.invoke("tasks:read-weekly"),
  writeWeeklyTasks: (tasks) => ipcRenderer.invoke("tasks:write-weekly", tasks),
  readWeeklyReports: () => ipcRenderer.invoke("reports:read-weekly"),
  writeWeeklyReports: (reports) => ipcRenderer.invoke("reports:write-weekly", reports),
  copyWeeklyReport: (payload) => ipcRenderer.invoke("reports:copy-weekly", payload),
  exportWeeklyReport: (payload) => ipcRenderer.invoke("reports:export-weekly", payload),
  getTokenboxStatus: () => ipcRenderer.invoke("tokenbox:status"),
  backupTokenboxDatabase: () => ipcRenderer.invoke("tokenbox:backup"),
  rebuildTokenboxLedger: (provider) => ipcRenderer.invoke("tokenbox:rebuild", { provider }),
  refreshTokenbox: (filter, options) => ipcRenderer.invoke("tokenbox:refresh",
    options && options.cachedOnly === true ? { filter, cachedOnly: true } : { filter }),
  getTokenboxEvidence: (payload) => ipcRenderer.invoke("tokenbox:evidence", payload),
  exportTokenboxDashboard: (payload) => ipcRenderer.invoke("tokenbox:export-dashboard", payload),
  getTokenboxAudit: (filter) => ipcRenderer.invoke("tokenbox:audit", { filter }),
  exportTokenboxAudit: (payload) => ipcRenderer.invoke("tokenbox:export-audit", payload),
  importTokenboxRelay: (payload) => ipcRenderer.invoke("tokenbox:relay-import", payload),
  getTokenboxReconciliation: (filter) => ipcRenderer.invoke("tokenbox:reconciliation", { filter }),
  exportTokenboxReconciliation: (payload) => ipcRenderer.invoke("tokenbox:export-reconciliation", payload),
  getHomeworkVarianceStatus: () => ipcRenderer.invoke("homework-variance:status"),
  startHomeworkVariance: () => ipcRenderer.invoke("homework-variance:start"),
  stopHomeworkVariance: () => ipcRenderer.invoke("homework-variance:stop"),
  parseHomeworkVarianceUrl: (payload) => ipcRenderer.invoke("homework-variance:parse-url", payload),
  listHomeworkVarianceJobs: () => ipcRenderer.invoke("homework-variance:jobs:list"),
  getHomeworkVarianceJob: (jobId) => ipcRenderer.invoke("homework-variance:jobs:get", jobId),
  startHomeworkVarianceJob: (jobId) => ipcRenderer.invoke("homework-variance:jobs:start", jobId),
  cancelHomeworkVarianceJob: (jobId) => ipcRenderer.invoke("homework-variance:jobs:cancel", jobId),
  deleteHomeworkVarianceJob: (jobId) => ipcRenderer.invoke("homework-variance:jobs:delete", jobId),
  getHomeworkVarianceBreakdown: (payload) => ipcRenderer.invoke("homework-variance:score-breakdown", payload),
  getHomeworkVarianceSummary: (jobId) => ipcRenderer.invoke("homework-variance:summary", jobId),
  pickHomeworkVarianceFiles: () => ipcRenderer.invoke("homework-variance:pick-files"),
  // 拖入的 File 对象在渲染层只有文件名，本地绝对路径必须经 webUtils 取得；
  // 内存构造的 File（非真实文件）会返回空串，调用方需按空串处理。
  getDroppedFilePath: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  createHomeworkVarianceJob: (payload) => ipcRenderer.invoke("homework-variance:jobs:create", payload),
  downloadHomeworkVarianceReport: (payload) => ipcRenderer.invoke("homework-variance:report:download", payload),
  downloadHomeworkVarianceExcel: (jobId) => ipcRenderer.invoke("homework-variance:excel:download", jobId),
  createHomeworkVarianceAnalysis: (payload) => ipcRenderer.invoke("homework-variance:analyses:create", payload),
  getHomeworkVarianceAnalysis: (analysisId) => ipcRenderer.invoke("homework-variance:analyses:get", analysisId),
  updateHomeworkVarianceAnalysis: (payload) => ipcRenderer.invoke("homework-variance:analyses:update", payload),
  approveHomeworkVarianceAnalysis: (analysisId) => ipcRenderer.invoke("homework-variance:analyses:approve", analysisId),
  syncPreviewHomeworkVarianceAnalysis: (analysisId) => ipcRenderer.invoke("homework-variance:analyses:sync-preview", analysisId),
  getHomeworkInjectorStatus: () => ipcRenderer.invoke("homework-injector:status"),
  pickHomeworkInjectorFiles: () => ipcRenderer.invoke("homework-injector:pick-files"),
  getHomeworkInjectorModels: () => ipcRenderer.invoke("homework-injector:models"),
  getHomeworkInjectorLlmSettings: () => ipcRenderer.invoke("homework-injector:llm-settings:get"),
  saveHomeworkInjectorLlmSettings: (payload) => ipcRenderer.invoke("homework-injector:llm-settings:save", payload),
  testHomeworkInjectorLlm: (payload) => ipcRenderer.invoke("homework-injector:llm:test", payload),
  startHomeworkInjector: (payload) => ipcRenderer.invoke("homework-injector:inject:start", payload),
  onHomeworkInjectorEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("homework-injector:event", listener);
    return () => ipcRenderer.removeListener("homework-injector:event", listener);
  },
  adoptTabSessionCookies: (sourceTabId, targetTabId) => ipcRenderer.invoke("tab:session-adopt-cookies", {
    sourceTabId: String(sourceTabId || ""),
    targetTabId: String(targetTabId || "")
  }),
  onWebviewNewPage: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("webview:new-page", listener);
    return () => ipcRenderer.removeListener("webview:new-page", listener);
  },
  onWebviewUserInput: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("webview:user-input", listener);
    return () => ipcRenderer.removeListener("webview:user-input", listener);
  },
  onDownloadCompleted: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("download-completed", listener);
    return () => ipcRenderer.removeListener("download-completed", listener);
  },
  onMenuToggleTasks: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("menu:toggle-tasks", listener);
    return () => ipcRenderer.removeListener("menu:toggle-tasks", listener);
  },
  onMenuOpenSettings: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("menu:open-settings", listener);
    return () => ipcRenderer.removeListener("menu:open-settings", listener);
  },
  getExtensions: (tabId = "") => ipcRenderer.invoke("extensions:get", String(tabId || "")),
  saveExtensions: (entries) => ipcRenderer.invoke("extensions:save", entries),
  refreshExtensions: () => ipcRenderer.invoke("extensions:refresh"),
  selectFolder: () => ipcRenderer.invoke("dialog:select-folder"),
  selectFile: () => ipcRenderer.invoke("dialog:select-file"),
  registerLocalApp: (tabId, baseDir) => ipcRenderer.invoke("local-apps:register", tabId, baseDir),
  getLocalAppToken: (tabId) => ipcRenderer.invoke("local-apps:get-token", tabId),
  getLocalServerStatus: () => ipcRenderer.invoke("local-server:status"),
  onLocalServerStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("local-server:status", listener);
    return () => ipcRenderer.removeListener("local-server:status", listener);
  },
  launchDesktopApp: (tabId, exePath, cwd, embedMode, rect) => ipcRenderer.invoke("desktop-app:launch", tabId, exePath, cwd, embedMode, rect),
  getDesktopAppStatus: (tabId) => ipcRenderer.invoke("desktop-app:status", tabId),
  killDesktopApp: (tabId) => ipcRenderer.invoke("desktop-app:kill", tabId),
  resizeEmbeddedWindow: (tabId, rect) => ipcRenderer.invoke("desktop-app:resize-window", tabId, rect),
  toggleEmbeddedWindowVisibility: (tabId, visible) => ipcRenderer.invoke("desktop-app:toggle-visibility", tabId, visible),
  onDesktopAppEmbeddedBound: (tabId, callback) => {
    const channel = `desktop-app:embedded-bound:${tabId}`;
    const listener = (_event, res) => callback(res);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  onDragAddTab: (callback) => {
    const listener = (_event, path) => callback(path);
    ipcRenderer.on("tab:add-dropped-item", listener);
    return () => ipcRenderer.removeListener("tab:add-dropped-item", listener);
  },
  onDesktopAppStatusChange: (tabId, callback) => {
    const channel = `desktop-app:status-change:${tabId}`;
    const listener = (_event, status) => callback(status);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  updateTabsList: (tabs) => ipcRenderer.send("tabs:list-update", tabs),
  cleanupTabResources: (tabId) => ipcRenderer.invoke("tab:cleanup-resources", tabId)
});
