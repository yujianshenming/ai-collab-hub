const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("workbench", {
  startTerminal: (size) => ipcRenderer.send("terminal:start", size),
  sendTerminalInput: (data) => ipcRenderer.send("terminal:input", data),
  resizeTerminal: (size) => ipcRenderer.send("terminal:resize", size),
  onTerminalData: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("terminal:data", listener);
    return () => ipcRenderer.removeListener("terminal:data", listener);
  },
  updateActiveTabInfo: (info) => ipcRenderer.send("tab:active-update", info),
  prepareTabSessions: (tabs) => ipcRenderer.invoke("tab:session-prepare", Array.isArray(tabs) ? tabs : []),
  registerTabWebContents: (tabId, webContentsId) => ipcRenderer.invoke("tab:session-register", tabId, webContentsId),
  getTabSessionInfo: (tabId) => ipcRenderer.invoke("tab:session-info", tabId),
  onOpenFindReplace: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("workbench:open-find-replace", listener);
    return () => ipcRenderer.removeListener("workbench:open-find-replace", listener);
  },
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
  readFindReplaceRoleClipboard: (webContentsId = 0) => ipcRenderer.invoke("find-replace:read-role-clipboard", {
    webContentsId: Number(webContentsId) || 0
  }),
  pasteFindReplaceRole: (payload = {}) => ipcRenderer.invoke("find-replace:paste-role", {
    token: typeof payload.token === "string" ? payload.token.slice(0, 128) : "",
    webContentsId: Number(payload.webContentsId) || 0,
    attemptId: typeof payload.attemptId === "string" ? payload.attemptId.slice(0, 128) : "",
    triggerInMain: payload.triggerInMain === true
  }),
  releaseFindReplaceRoleClipboard: (token) => ipcRenderer.invoke(
    "find-replace:release-role-clipboard",
    typeof token === "string" ? token.slice(0, 128) : ""
  ),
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
  // 对话（P1）：会话与消息；流式事件订阅
  agentListSessions: () => ipcRenderer.invoke("agent:list-sessions"),
  agentGetSession: (sessionId) => ipcRenderer.invoke("agent:get-session", sessionId),
  agentCreateSession: (model) => ipcRenderer.invoke("agent:create-session", model),
  agentDeleteSession: (sessionId) => ipcRenderer.invoke("agent:delete-session", sessionId),
  agentRenameSession: (sessionId, title) => ipcRenderer.invoke("agent:rename-session", sessionId, title),
  agentSend: (payload) => ipcRenderer.invoke("agent:send", payload),
  agentCancel: (runId) => ipcRenderer.invoke("agent:cancel", runId),
  agentResume: (sessionId) => ipcRenderer.invoke("agent:resume", sessionId),
  agentApproval: (payload) => ipcRenderer.invoke("agent:approval", payload),
  agentLoadSkills: (skillNames) => ipcRenderer.invoke("agent:load-skills", skillNames),
  agentGetAvailableSkills: () => ipcRenderer.invoke("agent:get-available-skills"),
  agentPickSkill: () => ipcRenderer.invoke("agent:pick-skill"),
  agentImportSkill: (sourcePath) => ipcRenderer.invoke("agent:import-skill", sourcePath),
  agentListImportedSkills: () => ipcRenderer.invoke("agent:list-imported-skills"),
  agentRemoveSkill: (name) => ipcRenderer.invoke("agent:remove-skill", name),
  agentSetSessionSkills: (sessionId, skills) => ipcRenderer.invoke("agent:set-session-skills", sessionId, skills),
  agentGenerateProjectSummary: (workspaceRoot) => ipcRenderer.invoke("agent:generate-project-summary", workspaceRoot),
  agentGetCachedSummary: (workspaceRoot) => ipcRenderer.invoke("agent:get-cached-summary", workspaceRoot),
  // P3：记忆系统
  agentWriteMemory: (memoryData) => ipcRenderer.invoke("agent:write-memory", memoryData),
  agentLoadMemories: (filters) => ipcRenderer.invoke("agent:load-memories", filters),
  agentGetMemoriesStats: () => ipcRenderer.invoke("agent:get-memories-stats"),
  agentDeleteMemory: (type, name) => ipcRenderer.invoke("agent:delete-memory", type, name),
  // P3：上下文窗口管理
  agentListSubagents: (filter) => ipcRenderer.invoke("agent:list-subagents", filter),
  agentGetSubagent: (childRunId) => ipcRenderer.invoke("agent:get-subagent", childRunId),
  agentCancelSubagent: (childRunId) => ipcRenderer.invoke("agent:cancel-subagent", childRunId),
  agentListSubagentProfiles: () => ipcRenderer.invoke("agent:list-subagent-profiles"),
  agentSearch: (payload) => ipcRenderer.invoke("agent:search", payload),
  agentGetDiagnostics: () => ipcRenderer.invoke("agent:get-diagnostics"),
  agentGetBudget: (rootRunId) => ipcRenderer.invoke("agent:get-budget", rootRunId),
  agentListBudgets: () => ipcRenderer.invoke("agent:list-budgets"),
  agentListDailyBudgets: () => ipcRenderer.invoke("agent:list-daily-budgets"),
  agentListFileChanges: () => ipcRenderer.invoke("agent:list-file-changes"),
  agentRevertFileChange: (changeId) => ipcRenderer.invoke("agent:revert-file-change", changeId),
  agentExportTimeline: (rootRunId) => ipcRenderer.invoke("agent:export-timeline", rootRunId),
  agentListProviders: () => ipcRenderer.invoke("agent:list-providers"),
  agentSetProviderPermission: (providerId, patch) => ipcRenderer.invoke("agent:set-provider-permission", providerId, patch),
  agentUnregisterProvider: (providerId) => ipcRenderer.invoke("agent:unregister-provider", providerId),
  agentGetContextStats: (sessionId) => ipcRenderer.invoke("agent:get-context-stats", sessionId),
  agentGetContextPresets: () => ipcRenderer.invoke("agent:get-context-presets"),
  agentSetContextWindow: (sessionId, windowSize) => ipcRenderer.invoke("agent:set-context-window", sessionId, windowSize),
  agentCompactSession: (sessionId) => ipcRenderer.invoke("agent:compact-session", sessionId),
  onAgentEvent: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("agent:event", listener);
    return () => ipcRenderer.removeListener("agent:event", listener);
  },
  // P4：工作流白名单 IPC
  workflowList: (filter) => ipcRenderer.invoke("workflow:list", filter),
  workflowGet: (id) => ipcRenderer.invoke("workflow:get", id),
  workflowValidate: (yaml) => ipcRenderer.invoke("workflow:validate", yaml),
  workflowCreate: (payload) => ipcRenderer.invoke("workflow:create", payload),
  workflowUpdate: (payload) => ipcRenderer.invoke("workflow:update", payload),
  workflowDelete: (id) => ipcRenderer.invoke("workflow:delete", id),
  workflowVersions: (id) => ipcRenderer.invoke("workflow:versions", id),
  workflowRevert: (id, version) => ipcRenderer.invoke("workflow:revert", id, version),
  workflowRun: (payload) => ipcRenderer.invoke("workflow:run", payload),
  workflowPause: (runId) => ipcRenderer.invoke("workflow:pause", runId),
  workflowResume: (runId) => ipcRenderer.invoke("workflow:resume", runId),
  workflowCancel: (runId) => ipcRenderer.invoke("workflow:cancel", runId),
  workflowProgress: () => ipcRenderer.invoke("workflow:progress"),
  workflowHistory: (id) => ipcRenderer.invoke("workflow:history", id),
  workflowExecutionDetails: (id) => ipcRenderer.invoke("workflow:execution-details", id),
  workflowGenerate: (payload) => ipcRenderer.invoke("workflow:generate", payload),
  scheduleList: () => ipcRenderer.invoke("workflow:schedule-list"),
  scheduleCreate: (payload) => ipcRenderer.invoke("workflow:schedule-create", payload),
  scheduleDelete: (id) => ipcRenderer.invoke("workflow:schedule-delete", id),
  scheduleEnable: (id) => ipcRenderer.invoke("workflow:schedule-enable", id),
  scheduleDisable: (id) => ipcRenderer.invoke("workflow:schedule-disable", id),
  onWorkflowEvent: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("workflow:event", listener);
    return () => ipcRenderer.removeListener("workflow:event", listener);
  },
  aiParseTodoLines: (payload) => ipcRenderer.invoke("ai:parse-todo-lines", payload),
  // 问题 #4：明确的取消入口，按 requestId 中止主进程里进行中的 AI 解析请求
  aiCancelParse: (requestId) => ipcRenderer.invoke("ai:cancel-parse", requestId),
  diagnosticsRecord: (payload = {}) => {
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    ipcRenderer.send("diagnostics:record", {
      level: typeof input.level === "string" ? input.level.slice(0, 16) : "info",
      category: typeof input.category === "string" ? input.category.slice(0, 64) : "unknown",
      name: typeof input.name === "string" ? input.name.slice(0, 96) : "renderer-event",
      message: typeof input.message === "string" ? input.message.slice(0, 512) : "",
      correlationId: typeof input.correlationId === "string" ? input.correlationId.slice(0, 96) : "",
      context: input.context && typeof input.context === "object" && !Array.isArray(input.context) ? input.context : {},
      details: input.details && typeof input.details === "object" && !Array.isArray(input.details) ? input.details : {}
    });
  },
  diagnosticsQuery: (filters = {}) => {
    const input = filters && typeof filters === "object" && !Array.isArray(filters) ? filters : {};
    return ipcRenderer.invoke("diagnostics:query", {
      level: typeof input.level === "string" ? input.level.slice(0, 16) : "",
      source: typeof input.source === "string" ? input.source.slice(0, 32) : "",
      category: typeof input.category === "string" ? input.category.slice(0, 64) : "",
      search: typeof input.search === "string" ? input.search.slice(0, 160) : "",
      from: typeof input.from === "string" ? input.from.slice(0, 40) : "",
      to: typeof input.to === "string" ? input.to.slice(0, 40) : "",
      limit: Number.isFinite(Number(input.limit)) ? Math.max(1, Math.min(1000, Number(input.limit))) : 300
    });
  },
  diagnosticsCreateIncident: (payload = {}) => {
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    const sourceHints = input.sourceHints && typeof input.sourceHints === "object" && !Array.isArray(input.sourceHints)
      ? {
        category: typeof input.sourceHints.category === "string" ? input.sourceHints.category.slice(0, 64) : "",
        categories: Array.isArray(input.sourceHints.categories) ? input.sourceHints.categories.slice(0, 8).map((item) => String(item).slice(0, 64)) : [],
        stack: typeof input.sourceHints.stack === "string" ? input.sourceHints.stack.slice(0, 16000) : "",
        domIds: Array.isArray(input.sourceHints.domIds) ? input.sourceHints.domIds.slice(0, 100).map((item) => String(item).slice(0, 128)) : []
      }
      : {};
    return ipcRenderer.invoke("diagnostics:create-incident", {
      description: typeof input.description === "string" ? input.description.slice(0, 16000) : "",
      lookbackMinutes: [5, 15, 30].includes(Number(input.lookbackMinutes)) ? Number(input.lookbackMinutes) : 15,
      includeScreenshot: input.includeScreenshot !== false,
      stateSnapshot: input.stateSnapshot && typeof input.stateSnapshot === "object" ? input.stateSnapshot : {},
      domSnapshot: input.domSnapshot && typeof input.domSnapshot === "object" ? input.domSnapshot : {},
      webviewMeta: input.webviewMeta && typeof input.webviewMeta === "object" ? input.webviewMeta : {},
      includeSource: input.includeSource !== false,
      sourceHints
    });
  },
  diagnosticsGetIncident: (incidentId) => ipcRenderer.invoke("diagnostics:get-incident", typeof incidentId === "string" ? incidentId.slice(0, 80) : ""),
  diagnosticsUpdateIncidentDescription: (payload = {}) => {
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("diagnostics:update-incident-description", {
      incidentId: typeof input.incidentId === "string" ? input.incidentId.slice(0, 80) : "",
      description: typeof input.description === "string" ? input.description.slice(0, 16000) : ""
    });
  },
  diagnosticsShareIncident: (payload = {}) => {
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("diagnostics:share-incident", {
      incidentId: typeof input.incidentId === "string" ? input.incidentId.slice(0, 80) : "",
      description: typeof input.description === "string" ? input.description.slice(0, 16000) : "",
      includeScreenshot: input.includeScreenshot !== false,
      includeSource: input.includeSource !== false
    });
  },
  diagnosticsGetShareStatus: () => ipcRenderer.invoke("diagnostics:share-status"),
  diagnosticsRevokeShare: () => ipcRenderer.invoke("diagnostics:revoke-share"),
  diagnosticsAnalyze: (payload = {}) => {
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("diagnostics:analyze", {
      incidentId: typeof input.incidentId === "string" ? input.incidentId.slice(0, 80) : "",
      requestId: typeof input.requestId === "string" ? input.requestId.slice(0, 64) : "",
      model: typeof input.model === "string" ? input.model.slice(0, 120) : "",
      includeScreenshot: input.includeScreenshot !== false,
      includeSource: input.includeSource !== false,
      message: typeof input.message === "string" ? input.message.slice(0, 12000) : "",
      history: Array.isArray(input.history) ? input.history.slice(-12).map((item) => ({
        role: item?.role === "assistant" ? "assistant" : "user",
        content: typeof item?.content === "string" ? item.content.slice(0, 12000) : ""
      })) : []
    });
  },
  diagnosticsCancelAnalysis: (requestId) => ipcRenderer.invoke("diagnostics:cancel-analysis", typeof requestId === "string" ? requestId.slice(0, 64) : ""),
  diagnosticsFinalizeReport: (payload = {}) => {
    const input = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("diagnostics:finalize-report", {
      incidentId: typeof input.incidentId === "string" ? input.incidentId.slice(0, 80) : "",
      requestId: typeof input.requestId === "string" ? input.requestId.slice(0, 64) : "",
      model: typeof input.model === "string" ? input.model.slice(0, 120) : "",
      includeScreenshot: input.includeScreenshot !== false,
      includeSource: input.includeSource !== false,
      history: Array.isArray(input.history) ? input.history.slice(-12).map((item) => ({
        role: item?.role === "assistant" ? "assistant" : "user",
        content: typeof item?.content === "string" ? item.content.slice(0, 12000) : ""
      })) : []
    });
  },
  diagnosticsExportIncident: (payload = {}) => {
    const input = typeof payload === "string"
      ? { incidentId: payload }
      : payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("diagnostics:export-incident", {
      incidentId: typeof input.incidentId === "string" ? input.incidentId.slice(0, 80) : "",
      includeScreenshot: input.includeScreenshot !== false,
      includeSource: input.includeSource !== false
    });
  },
  diagnosticsDeleteIncident: (incidentId) => ipcRenderer.invoke("diagnostics:delete-incident", typeof incidentId === "string" ? incidentId.slice(0, 80) : ""),
  diagnosticsClearEvents: () => ipcRenderer.invoke("diagnostics:clear-events"),
  onDiagnosticsEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("diagnostics:event", listener);
    return () => ipcRenderer.removeListener("diagnostics:event", listener);
  },
  onDiagnosticsAlert: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("diagnostics:alert", listener);
    return () => ipcRenderer.removeListener("diagnostics:alert", listener);
  },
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
  refreshTokenbox: (filter) => ipcRenderer.invoke("tokenbox:refresh", { filter }),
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
  onMenuToggleTerminal: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("menu:toggle-terminal", listener);
    return () => ipcRenderer.removeListener("menu:toggle-terminal", listener);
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
  startCliTerminal: (tabId, command, cwd, size) => ipcRenderer.send("cli-terminal:start", tabId, command, cwd, size),
  sendCliTerminalInput: (tabId, data) => ipcRenderer.send("cli-terminal:input", tabId, data),
  resizeCliTerminal: (tabId, size) => ipcRenderer.send("cli-terminal:resize", tabId, size),
  onCliTerminalData: (tabId, callback) => {
    const channel = `cli-terminal:data:${tabId}`;
    const listener = (_event, data) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  updateTabsList: (tabs) => ipcRenderer.send("tabs:list-update", tabs),
  cleanupTabResources: (tabId) => ipcRenderer.invoke("tab:cleanup-resources", tabId)
});
