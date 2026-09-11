const { contextBridge, ipcRenderer } = require("electron");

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
  getTrainingContext: () => ipcRenderer.invoke("training:get-context"),
  trainingApiRequest: (payload = {}) => {
    const request = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("training:api-request", {
      requestId: typeof request.requestId === "string" ? request.requestId.slice(0, 64) : "",
      endpoint: typeof request.endpoint === "string" ? request.endpoint : "",
      method: typeof request.method === "string" ? request.method : "POST",
      body: request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body : request.body
    });
  },
  cancelTrainingRequest: (requestId) => ipcRenderer.invoke("training:cancel-request", requestId),
  generateTrainingAnswer: (payload = {}) => {
    const request = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("training:generate-answer", {
      requestId: typeof request.requestId === "string" ? request.requestId.slice(0, 64) : "",
      question: typeof request.question === "string" ? request.question : "",
      history: Array.isArray(request.history) ? request.history : []
    });
  },
  cancelTrainingAnswer: (requestId) => ipcRenderer.invoke("training:cancel-answer", requestId),
  trainingProCommand: (payload = {}) => {
    const request = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("training:pro-command", {
      webContentsId: Number(request.webContentsId),
      command: typeof request.command === "string" ? request.command : "",
      taskId: typeof request.taskId === "string" ? request.taskId : "",
      sessionId: typeof request.sessionId === "string" ? request.sessionId : "",
      text: typeof request.text === "string" ? request.text : ""
    });
  },
  trainingProPoll: (webContentsId) => ipcRenderer.invoke("training:pro-poll", {
    webContentsId: Number(webContentsId)
  }),
  saveTrainingCardPrompt: (payload = {}) => {
    const request = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("training:save-card-prompt", {
      stepId: typeof request.stepId === "string" ? request.stepId : "",
      prompt: typeof request.prompt === "string" ? request.prompt : "",
      confirmed: request.confirmed === true
    });
  },
  modifyTrainingPrompts: (payload = {}) => {
    const request = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("training:modify-prompts", {
      requestId: typeof request.requestId === "string" ? request.requestId.slice(0, 64) : "",
      modelId: typeof request.modelId === "string" ? request.modelId.slice(0, 120) : "",
      userInput: typeof request.userInput === "string" ? request.userInput : "",
      reportContent: typeof request.reportContent === "string" ? request.reportContent : "",
      taskDocContent: typeof request.taskDocContent === "string" ? request.taskDocContent : "",
      selectedCards: Array.isArray(request.selectedCards) ? request.selectedCards : []
    });
  },
  cancelTrainingPromptModification: (requestId) => ipcRenderer.invoke("training:cancel-prompt-modification", requestId),
  exportTrainingSessionDocx: (session) => ipcRenderer.invoke("training:export-session-docx", {
    session: session && typeof session === "object" && !Array.isArray(session) ? session : {}
  }),
  exportTrainingPrompts: (payload = {}) => {
    const request = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke("training:export-prompts", {
      subdirectory: typeof request.subdirectory === "string" ? request.subdirectory.slice(0, 240) : "",
      cards: Array.isArray(request.cards) ? request.cards : []
    });
  },
  getTrainingPromptHistory: () => ipcRenderer.invoke("training:get-prompt-history"),
  saveTrainingPromptHistory: (entry) => ipcRenderer.invoke("training:save-prompt-history", entry),
  clearTrainingPromptHistory: () => ipcRenderer.invoke("training:clear-prompt-history"),
  deleteTrainingPromptHistory: (historyId) => ipcRenderer.invoke("training:delete-prompt-history", historyId),
  readTrainingCardsDocument: () => ipcRenderer.invoke("training:read-cards-document"),
  getTrainingPlatformConfig: () => ipcRenderer.invoke("training:get-platform-config"),
  previewTrainingInjection: (payload = {}) => ipcRenderer.invoke("training:preview-injection", {
    cardsMarkdown: typeof payload.cardsMarkdown === "string" ? payload.cardsMarkdown : "",
    taskName: typeof payload.taskName === "string" ? payload.taskName : "",
    taskDescription: typeof payload.taskDescription === "string" ? payload.taskDescription : "",
    evaluationItems: Array.isArray(payload.evaluationItems) ? payload.evaluationItems : [],
    cardConfig: payload.cardConfig && typeof payload.cardConfig === "object" ? payload.cardConfig : {}
  }),
  applyTrainingInjection: (payload = {}) => ipcRenderer.invoke("training:apply-injection", {
    cardsMarkdown: typeof payload.cardsMarkdown === "string" ? payload.cardsMarkdown : "",
    taskName: typeof payload.taskName === "string" ? payload.taskName : "",
    taskDescription: typeof payload.taskDescription === "string" ? payload.taskDescription : "",
    evaluationItems: Array.isArray(payload.evaluationItems) ? payload.evaluationItems : [],
    cardConfig: payload.cardConfig && typeof payload.cardConfig === "object" ? payload.cardConfig : {},
    confirmed: payload.confirmed === true
  }),
  generateTrainingBackgrounds: (payload = {}) => ipcRenderer.invoke("training:generate-backgrounds", {
    trainName: typeof payload.trainName === "string" ? payload.trainName : "",
    trainDescription: typeof payload.trainDescription === "string" ? payload.trainDescription : "",
    steps: Array.isArray(payload.steps) ? payload.steps : [],
    confirmed: payload.confirmed === true
  }),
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
  getHomeworkInjectorStatus: () => ipcRenderer.invoke("homework-injector:status"),
  startHomeworkInjector: () => ipcRenderer.invoke("homework-injector:start"),
  stopHomeworkInjector: () => ipcRenderer.invoke("homework-injector:stop"),
  onWebviewNewPage: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on("webview:new-page", listener);
    return () => ipcRenderer.removeListener("webview:new-page", listener);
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
