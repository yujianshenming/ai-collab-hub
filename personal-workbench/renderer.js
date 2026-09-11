const DEFAULT_TABS = [
  { id: "evaluation", name: "评估", url: "https://www.wl363eval.top/" }
];
const TRAINING_PLATFORM_NAV_HOST = "hike-teaching-center.polymas.com";
const TRAINING_PLATFORM_HOME_URL = `https://${TRAINING_PLATFORM_NAV_HOST}/`;

// 流水线 5 步统一模型：所有 stepper/进度条/芯片均从此常量派生，禁止散落硬编码
const PIPELINE_STEPS = [
  { key: "prepare",    name: "准备",        desc: "建立任务文件夹" },
  { key: "testing",    name: "本地测试",    desc: "生成 dialogue.json" },
  { key: "evaluating", name: "评估上传",    desc: "评估平台自动注入" },
  { key: "report",     name: "捕获报告",    desc: "自动拦截下载归档" },
  { key: "hermes",     name: "Hermes 诊断", desc: "一键载入产物路径" }
];

// 历史数据中的旧步骤值归一映射到统一 key
function normalizePipelineStep(step) {
  if (step === "analysis") return "report";
  return PIPELINE_STEPS.some((item) => item.key === step) ? step : "testing";
}

function pipelineStepIndex(step) {
  return PIPELINE_STEPS.findIndex((item) => item.key === normalizePipelineStep(step));
}

// 任务中心作为特殊内置视图的伪标签 id
const TASK_CENTER_ID = "__taskcenter__";
const TRAINING_ASSISTANT_ID = "__training_assistant__";
const WEEKLY_REPORT_ID = "__weeklyreport__";
const TOKENBOX_ID = "__tokenbox__";
const HOMEWORK_VARIANCE_ID = "__homework_variance__";
const HOMEWORK_INJECTOR_ID = "__homework_injector__";
const DIAGNOSTICS_ID = "__diagnostics__";

function isBuiltinViewId(id) {
  return id === TASK_CENTER_ID || id === TRAINING_ASSISTANT_ID || id === WEEKLY_REPORT_ID || id === TOKENBOX_ID || id === HOMEWORK_VARIANCE_ID || id === HOMEWORK_INJECTOR_ID || id === DIAGNOSTICS_ID;
}

const storageKey = "personal_workbench_tabs";
const sidebarStorageKey = "personal_workbench_sidebar_collapsed";
const themeStorageKey = "personal_workbench_theme";
const taskCenterViewStorageKey = "personal_workbench_task_center_view";
const workspaceStateStorageKey = "personal_workbench_workspace_state";
const trainingSessionStorageKey = "personal_workbench_training_session";
const trainingSessionHistoryStorageKey = "personal_workbench_training_session_history";
let tabs = readTabs();
const sessionPartitionsByTabId = new Map();
const tabSessionPreparationPromises = new Map();
let tabSessionsReady = false;
let tabSessionMigrationError = "";
const restoredWorkspaceState = readWorkspaceState();
let activeTabId = restoredWorkspaceState.activeTabId;
let rightSplitTabId = restoredWorkspaceState.rightSplitTabId;
let bottomSplitTabId = restoredWorkspaceState.bottomSplitTabId;
let terminal;
let fitAddon;

const TERMINAL_THEMES = {
  sakura: {
    background: "#fff7fa",
    foreground: "#4d3242",
    cursor: "#e0709b",
    selectionBackground: "#fbd9e7",
    black: "#5b4250",
    blue: "#7a9fe0",
    cyan: "#4fa8a0",
    green: "#4d9b78",
    magenta: "#b088d8",
    red: "#d5606f",
    white: "#fdeef4",
    yellow: "#c08a3e"
  },
  sky: {
    background: "#ffffff",
    foreground: "#2f3650",
    cursor: "#668ce8",
    selectionBackground: "#dce8ff",
    black: "#3f4963",
    blue: "#668ce8",
    cyan: "#419fba",
    green: "#459b7d",
    magenta: "#8d79cf",
    red: "#d96868",
    white: "#eef4fb",
    yellow: "#c7973c"
  },
  morning: {
    background: "#fffdf7",
    foreground: "#24312e",
    cursor: "#2f887a",
    selectionBackground: "#dcece5",
    black: "#394943",
    blue: "#3b6f91",
    cyan: "#2f887a",
    green: "#39845d",
    magenta: "#80658d",
    red: "#c25f42",
    white: "#f4f1e9",
    yellow: "#b98a31"
  },
  night: {
    background: "#090f18",
    foreground: "#e9f2ff",
    cursor: "#54d8e8",
    selectionBackground: "#24384c",
    black: "#111927",
    blue: "#66a5ff",
    cyan: "#54d8e8",
    green: "#63d5a1",
    magenta: "#9f8cff",
    red: "#ff7d7d",
    white: "#e9f2ff",
    yellow: "#f2c96d"
  }
};

function normalizeWorkbenchTheme(theme) {
  return Object.hasOwn(TERMINAL_THEMES, theme) ? theme : "morning";
}

function terminalThemeFor(theme) {
  return TERMINAL_THEMES[normalizeWorkbenchTheme(theme)];
}

function applyWorkbenchTheme(theme) {
  const normalized = normalizeWorkbenchTheme(theme);
  document.body.dataset.theme = normalized;
  localStorage.setItem(themeStorageKey, normalized);
  if (terminal) terminal.options.theme = terminalThemeFor(normalized);
  return normalized;
}

applyWorkbenchTheme(localStorage.getItem(themeStorageKey) || "morning");
let pointerDrag = null;
let weeklyTasks = [];
let weeklyTasksLoadedSuccessfully = false;
let weeklyReports = [];
let weeklyReportsLoadedSuccessfully = false;
let activeWeeklyReport = null;
let trainingContext = null;
let trainingSteps = [];
let trainingCards = [];
let trainingPromptModifications = [];
let trainingPromptHistoryEntries = [];
let trainingPromptHistorySelection = "";
let trainingPromptReportContent = "";
let trainingPromptReportFileName = "";
let trainingPromptTaskDocContent = "";
let trainingPromptTaskDocFileName = "";
let trainingPromptModifyBusy = false;
let trainingInjectionSource = "";
let trainingInjectionPreview = null;
let trainingInjectedSteps = [];
let trainingScriptHistory = [];
let trainingRequestSequence = 0;
let lastWebTabInfo = { url: "", title: "", tabId: "" };
let trainingSession = null;
let trainingSessionHistoryEntries = [];
let trainingSessionHistorySelection = "";
let trainingSessionHistoryExpandedIndex = -1;
let trainingSessionHistoryEditing = false;
let trainingChatBusy = false;
let trainingAnswerBusy = false;
let trainingAnswerRequestId = "";
let trainingAutoRunning = false;
let trainingAutoRunToken = 0;
let trainingProPolling = false;
let trainingProPollPromise = null;
let trainingProWebContentsId = 0;
let activeTokenboxSnapshot = null;
let tokenboxLoading = false;
let tokenboxRefreshQueued = false;
let activeTokenboxAudit = null;
let activeTokenboxReconciliation = null;
let tokenboxOperationLoading = false;
let homeworkVarianceStartPromise = null;
let homeworkVarianceLoaded = false;
let homeworkInjectorStartPromise = null;
let homeworkInjectorLoaded = false;
let diagnosticsEvents = [];
let diagnosticsFilters = { level: "", source: "", category: "", search: "" };
let diagnosticsSelectedEvent = null;
let diagnosticsIncident = null;
let diagnosticsChat = [];
let diagnosticsAnalysisRequestId = "";
let diagnosticsAnalysisBusy = false;
let diagnosticsReport = "";
let diagnosticsAiConfig = { configured: null, defaultModel: "", error: false };
let diagnosticsLastErrorStack = "";
let diagnosticsShare = { active: false };
let diagnosticsCaptureBusy = false;
let diagnosticsShareBusy = false;
let diagnosticsShareExpiryTimer = null;
let pageFindReplaceWebview = null;
let pageFindReplaceRequestId = 0;
let pageFindReplaceInspectTimer = null;
let taskTransitionGeneration = 0;
let taskRailCollapsed = restoredWorkspaceState.taskRailCollapsed;
let pipelineState = {
  active: false,
  taskId: null,
  activeSubtaskIndex: null,
  step: "idle",
  chatPath: "",
  reportPath: "",
  taskFolder: "",
  uploadQueue: []
};
const tabTerminals = new Map();
const desktopStatusPollers = new Map();

// ===== per-tab 资源清理注册表（缺陷 #3）=====
// DOMNodeRemovedFromDocument 突变事件已被 Chromium 127+ 移除，原三处监听从未触发。
// 现在所有标签级资源（轮询定时器、IPC 监听器、resize 监听器等）注册到这里，
// 删除/重建标签的代码路径显式调用 runTabCleanup 统一释放，main 进程 pty/桌面应用并入同一出口。
const tabCleanupRegistry = new Map();

function registerTabCleanup(tabId, cleanup) {
  if (typeof cleanup !== "function") return;
  if (!tabCleanupRegistry.has(tabId)) tabCleanupRegistry.set(tabId, []);
  tabCleanupRegistry.get(tabId).push(cleanup);
}

function runTabCleanup(tabId) {
  const cleanups = tabCleanupRegistry.get(tabId) || [];
  tabCleanupRegistry.delete(tabId);
  for (const cleanup of cleanups) {
    try {
      cleanup();
    } catch (error) {
      console.warn(`标签 ${tabId} 资源清理失败:`, error);
    }
  }
  // main 进程侧资源（CLI pty、嵌入式桌面应用进程）走同一出口
  window.workbench.cleanupTabResources(tabId);
}

// Category configuration and state
let collapsedCategories = {};
try {
  collapsedCategories = JSON.parse(localStorage.getItem("workbench_collapsed_categories")) || {};
} catch {
  collapsedCategories = {};
}

const CATEGORY_MAP = {
  builtin: { id: "builtin", name: "内置工具" },
  "desktop-app": { id: "desktop-app", name: "桌面应用" },
  "local-web": { id: "local-web", name: "本地项目" },
  "cli-app": { id: "cli-app", name: "命令终端" },
  web: { id: "web", name: "网页浏览" }
};

function getTabCategory(tab) {
  const type = tab.type || "web";
  if (type === "builtin") return "builtin";
  if (type === "desktop-app") return "desktop-app";
  if (type === "local-web") return "local-web";
  if (type === "cli-app") return "cli-app";
  return "web";
}

const elements = {
  tabList: document.querySelector("#tab-list"),
  webviewStack: document.querySelector("#webview-stack"),
  activeTitle: document.querySelector("#active-title"),
  addressInput: document.querySelector("#address-input"),
  tabDialog: document.querySelector("#tab-dialog"),
  tabForm: document.querySelector("#tab-form"),
  settingsDialog: document.querySelector("#settings-dialog"),
  extensionList: document.querySelector("#extension-list"),
  terminalPanel: document.querySelector("#terminal-panel"),
  appShell: document.querySelector(".app-shell"),
  extensionsBar: document.querySelector("#extensions-bar"),
  rightSidebar: document.querySelector("#right-sidebar"),
  rightSidebarResizer: document.querySelector("#right-sidebar-resizer"),
  rightSidebarTitle: document.querySelector("#right-sidebar-title"),
  rightSidebarClose: document.querySelector("#right-sidebar-close"),
  rightSidebarBody: document.querySelector("#right-sidebar-body"),
  bottomSidebar: document.querySelector("#bottom-sidebar"),
  bottomSidebarResizer: document.querySelector("#bottom-sidebar-resizer"),
  bottomSidebarTitle: document.querySelector("#bottom-sidebar-title"),
  bottomSidebarClose: document.querySelector("#bottom-sidebar-close"),
  bottomSidebarBody: document.querySelector("#bottom-sidebar-body"),
  workspace: document.querySelector(".workspace"),
  crumbSub: document.querySelector("#crumb-sub"),
  addressBar: document.querySelector("#address-bar"),
  reloadButton: document.querySelector("#reload-button"),
  pageFindReplaceButton: document.querySelector("#page-find-replace-button"),
  pageFindReplacePanel: document.querySelector("#page-find-replace-panel"),
  pageFindReplaceClose: document.querySelector("#page-find-replace-close"),
  pageFindQuery: document.querySelector("#page-find-query"),
  pageReplaceValue: document.querySelector("#page-replace-value"),
  pageFindPrevious: document.querySelector("#page-find-previous"),
  pageFindNext: document.querySelector("#page-find-next"),
  pageReplaceOne: document.querySelector("#page-replace-one"),
  pageReplaceAll: document.querySelector("#page-replace-all"),
  pageFindReplaceStatus: document.querySelector("#page-find-replace-status"),
  menuMorePop: document.querySelector("#menu-more-pop"),
  menuMoreButton: document.querySelector("#menu-more-button"),
  menuSettingsButton: document.querySelector("#menu-settings-button"),
  menuFindReplaceButton: document.querySelector("#menu-find-replace-button"),
  menuReloadButton: document.querySelector("#menu-reload-button"),
  navTaskCenter: document.querySelector("#nav-task-center"),
  navTrainingAssistant: document.querySelector("#nav-training-assistant"),
  navWeeklyReport: document.querySelector("#nav-weekly-report"),
  navTokenbox: document.querySelector("#nav-tokenbox"),
  navHomeworkVariance: document.querySelector("#nav-homework-variance"),
  navHomeworkInjector: document.querySelector("#nav-homework-injector"),
  navDiagnostics: document.querySelector("#nav-diagnostics"),
  diagnosticsBadge: document.querySelector("#diagnostics-badge"),
  reportProblemButton: document.querySelector("#report-problem-button"),
  taskCenterBadge: document.querySelector("#task-center-badge"),
  taskCenterView: document.querySelector("#task-center-view"),
  trainingAssistantView: document.querySelector("#training-assistant-view"),
  trainingOpenPlatform: document.querySelector("#training-open-platform"),
  trainingTaskUrl: document.querySelector("#training-task-url"),
  trainingOpenTaskUrl: document.querySelector("#training-open-task-url"),
  trainingContextRefresh: document.querySelector("#training-context-refresh"),
  trainingStepRefresh: document.querySelector("#training-step-refresh"),
  trainingContextStatus: document.querySelector("#training-context-status"),
  trainingTaskId: document.querySelector("#training-task-id"),
  trainingTaskKind: document.querySelector("#training-task-kind"),
  trainingCourseId: document.querySelector("#training-course-id"),
  trainingAuthState: document.querySelector("#training-auth-state"),
  trainingPageTitle: document.querySelector("#training-page-title"),
  trainingPageUrl: document.querySelector("#training-page-url"),
  trainingStepCount: document.querySelector("#training-step-count"),
  trainingStepList: document.querySelector("#training-step-list"),
  trainingCardRefresh: document.querySelector("#training-card-refresh"),
  trainingCardCount: document.querySelector("#training-card-count"),
  trainingCardEditor: document.querySelector("#training-card-editor"),
  trainingPromptReportFile: document.querySelector("#training-prompt-report-file"),
  trainingPromptReportName: document.querySelector("#training-prompt-report-name"),
  trainingPromptReportClear: document.querySelector("#training-prompt-report-clear"),
  trainingPromptTaskDocFile: document.querySelector("#training-prompt-task-doc-file"),
  trainingPromptTaskDocName: document.querySelector("#training-prompt-task-doc-name"),
  trainingPromptTaskDocClear: document.querySelector("#training-prompt-task-doc-clear"),
  trainingPromptModel: document.querySelector("#training-prompt-model"),
  trainingPromptModelTest: document.querySelector("#training-prompt-model-test"),
  trainingPromptModelStatus: document.querySelector("#training-prompt-model-status"),
  trainingPromptFeedback: document.querySelector("#training-prompt-feedback"),
  trainingPromptAiModify: document.querySelector("#training-prompt-ai-modify"),
  trainingPromptHistory: document.querySelector("#training-prompt-history"),
  trainingPromptClearHistory: document.querySelector("#training-prompt-clear-history"),
  trainingPromptDownload: document.querySelector("#training-prompt-download"),
  trainingPromptHistorySelect: document.querySelector("#training-prompt-history-select"),
  trainingPromptHistoryRollback: document.querySelector("#training-prompt-history-rollback"),
  trainingPromptHistoryDelete: document.querySelector("#training-prompt-history-delete"),
  trainingPromptDownloadAll: document.querySelector("#training-prompt-download-all"),
  trainingPromptDownloadSelected: document.querySelector("#training-prompt-download-selected"),
  trainingPromptDownloadPath: document.querySelector("#training-prompt-download-path"),
  trainingPromptDownloadStatus: document.querySelector("#training-prompt-download-status"),
  trainingPromptPreview: document.querySelector("#training-prompt-preview"),
  trainingInjectionSourceStatus: document.querySelector("#training-injection-source-status"),
  trainingInjectionLoad: document.querySelector("#training-injection-load"),
  trainingInjectionPreviewRun: document.querySelector("#training-injection-preview-run"),
  trainingScriptHistory: document.querySelector("#training-script-history"),
  trainingScriptHistorySelect: document.querySelector("#training-script-history-select"),
  trainingInjectionPreview: document.querySelector("#training-injection-preview"),
  trainingInjectionApply: document.querySelector("#training-injection-apply"),
  trainingPlatformConfig: document.querySelector("#training-platform-config"),
  trainingBackgroundGenerate: document.querySelector("#training-background-generate"),
  trainingInjectionSummary: document.querySelector("#training-injection-summary"),
  trainingChatState: document.querySelector("#training-chat-state"),
  trainingChatStart: document.querySelector("#training-chat-start"),
  trainingChatAutoAnswer: document.querySelector("#training-chat-auto-answer"),
  trainingChatAutoRun: document.querySelector("#training-chat-auto-run"),
  trainingChatHistory: document.querySelector("#training-chat-history"),
  trainingChatExport: document.querySelector("#training-chat-export"),
  trainingChatReset: document.querySelector("#training-chat-reset"),
  trainingChatMessages: document.querySelector("#training-chat-messages"),
  trainingChatForm: document.querySelector("#training-chat-form"),
  trainingChatInput: document.querySelector("#training-chat-input"),
  trainingChatSend: document.querySelector("#training-chat-send"),
  trainingSessionHistoryDialog: document.querySelector("#training-session-history-dialog"),
  trainingSessionHistoryClose: document.querySelector("#training-session-history-close"),
  trainingSessionHistoryCloseBottom: document.querySelector("#training-session-history-close-bottom"),
  trainingSessionHistoryClear: document.querySelector("#training-session-history-clear"),
  trainingSessionHistoryList: document.querySelector("#training-session-history-list"),
  trainingSessionHistoryTitle: document.querySelector("#training-session-history-title"),
  trainingSessionHistoryMeta: document.querySelector("#training-session-history-meta"),
  trainingSessionHistoryRenameForm: document.querySelector("#training-session-history-rename-form"),
  trainingSessionHistoryNameInput: document.querySelector("#training-session-history-name-input"),
  trainingSessionHistoryRenameSave: document.querySelector("#training-session-history-rename-save"),
  trainingSessionHistoryRenameCancel: document.querySelector("#training-session-history-rename-cancel"),
  trainingSessionHistoryRename: document.querySelector("#training-session-history-rename"),
  trainingSessionHistoryRestore: document.querySelector("#training-session-history-restore"),
  trainingSessionHistoryExportTxt: document.querySelector("#training-session-history-export-txt"),
  trainingSessionHistoryExportDocx: document.querySelector("#training-session-history-export-docx"),
  trainingSessionHistoryDelete: document.querySelector("#training-session-history-delete"),
  trainingSessionHistoryDetail: document.querySelector("#training-session-history-detail"),
  trainingSessionHistoryStatus: document.querySelector("#training-session-history-status"),
  weeklyReportView: document.querySelector("#weekly-report-view"),
  tokenboxView: document.querySelector("#tokenbox-view"),
  homeworkVarianceView: document.querySelector("#homework-variance-view"),
  homeworkInjectorView: document.querySelector("#homework-injector-view"),
  diagnosticsView: document.querySelector("#diagnostics-view"),
  diagnosticsEventList: document.querySelector("#diagnostics-event-list"),
  diagnosticsFilterLevel: document.querySelector("#diagnostics-filter-level"),
  diagnosticsFilterSource: document.querySelector("#diagnostics-filter-source"),
  diagnosticsFilterCategory: document.querySelector("#diagnostics-filter-category"),
  diagnosticsFilterSearch: document.querySelector("#diagnostics-filter-search"),
  diagnosticsAiStatus: document.querySelector("#diagnostics-ai-status"),
  diagnosticsEventDetail: document.querySelector("#diagnostics-event-detail"),
  diagnosticsIncidentDescription: document.querySelector("#diagnostics-incident-description"),
  diagnosticsLookback: document.querySelector("#diagnostics-lookback"),
  diagnosticsCaptureButton: document.querySelector("#diagnostics-capture-button"),
  diagnosticsShareStatus: document.querySelector("#diagnostics-share-status"),
  diagnosticsShareButton: document.querySelector("#diagnostics-share-button"),
  diagnosticsRevokeShareButton: document.querySelector("#diagnostics-revoke-share-button"),
  diagnosticsAnalyzeButton: document.querySelector("#diagnostics-analyze-button"),
  diagnosticsCancelButton: document.querySelector("#diagnostics-cancel-button"),
  diagnosticsFinalizeButton: document.querySelector("#diagnostics-finalize-button"),
  diagnosticsScreenshotPreview: document.querySelector("#diagnostics-screenshot-preview"),
  diagnosticsScreenshotToggle: document.querySelector("#diagnostics-screenshot-toggle"),
  diagnosticsSourceToggle: document.querySelector("#diagnostics-source-toggle"),
  diagnosticsChat: document.querySelector("#diagnostics-chat"),
  diagnosticsChatInput: document.querySelector("#diagnostics-chat-input"),
  diagnosticsChatSend: document.querySelector("#diagnostics-chat-send"),
  diagnosticsReport: document.querySelector("#diagnostics-report"),
  diagnosticsCopyJson: document.querySelector("#diagnostics-copy-json"),
  diagnosticsCopyReport: document.querySelector("#diagnostics-copy-report"),
  diagnosticsExportButton: document.querySelector("#diagnostics-export-button"),
  diagnosticsClearButton: document.querySelector("#diagnostics-clear-button"),
  homeworkVarianceStatus: document.querySelector("#homework-variance-status"),
  homeworkVarianceFrame: document.querySelector("#homework-variance-frame"),
  homeworkVarianceEmpty: document.querySelector("#homework-variance-empty"),
  homeworkVarianceRetry: document.querySelector("#homework-variance-retry"),
  homeworkInjectorStatus: document.querySelector("#homework-injector-status"),
  homeworkInjectorFrame: document.querySelector("#homework-injector-frame"),
  homeworkInjectorEmpty: document.querySelector("#homework-injector-empty"),
  homeworkInjectorRetry: document.querySelector("#homework-injector-retry"),
  tokenboxProvider: document.querySelector("#tokenbox-provider"),
  tokenboxRange: document.querySelector("#tokenbox-range"),
  tokenboxRefresh: document.querySelector("#tokenbox-refresh"),
  tokenboxExportJson: document.querySelector("#tokenbox-export-json"),
  tokenboxExportCsv: document.querySelector("#tokenbox-export-csv"),
  tokenboxStatus: document.querySelector("#tokenbox-status"),
  tokenboxTotalTokens: document.querySelector("#tokenbox-total-tokens"),
  tokenboxOfficialCost: document.querySelector("#tokenbox-official-cost"),
  tokenboxActualCost: document.querySelector("#tokenbox-actual-cost"),
  tokenboxRequests: document.querySelector("#tokenbox-requests"),
  tokenboxModelCount: document.querySelector("#tokenbox-model-count"),
  tokenboxBillableInput: document.querySelector("#tokenbox-billable-input"),
  tokenboxUnpricedCount: document.querySelector("#tokenbox-unpriced-count"),
  tokenboxWarningList: document.querySelector("#tokenbox-warning-list"),
  tokenboxModelsBody: document.querySelector("#tokenbox-models-body"),
  tokenboxDailyBody: document.querySelector("#tokenbox-daily-body"),
  tokenboxBackup: document.querySelector("#tokenbox-backup"),
  tokenboxRebuild: document.querySelector("#tokenbox-rebuild"),
  tokenboxAudit: document.querySelector("#tokenbox-audit"),
  tokenboxExportAuditJson: document.querySelector("#tokenbox-export-audit-json"),
  tokenboxExportAuditMd: document.querySelector("#tokenbox-export-audit-md"),
  tokenboxAuditStatus: document.querySelector("#tokenbox-audit-status"),
  tokenboxAuditSummary: document.querySelector("#tokenbox-audit-summary"),
  tokenboxRelayFile: document.querySelector("#tokenbox-relay-file"),
  tokenboxRelayImport: document.querySelector("#tokenbox-relay-import"),
  tokenboxRelayReconcile: document.querySelector("#tokenbox-relay-reconcile"),
  tokenboxExportReconciliation: document.querySelector("#tokenbox-export-reconciliation"),
  tokenboxReconciliationStatus: document.querySelector("#tokenbox-reconciliation-status"),
  tokenboxReconciliationBody: document.querySelector("#tokenbox-reconciliation-body"),
  tokenboxEvidenceTitle: document.querySelector("#tokenbox-evidence-title"),
  tokenboxEvidenceBody: document.querySelector("#tokenbox-evidence-body"),
  reportGenerate: document.querySelector("#report-generate"),
  reportSave: document.querySelector("#report-save"),
  reportCopyTable: document.querySelector("#report-copy-table"),
  reportCopy: document.querySelector("#report-copy"),
  reportPeriod: document.querySelector("#report-period"),
  reportTitle: document.querySelector("#report-title"),
  reportAuthor: document.querySelector("#report-author"),
  reportRange: document.querySelector("#report-range"),
  reportSaveState: document.querySelector("#report-save-state"),
  reportRowCount: document.querySelector("#report-row-count"),
  reportRowsBody: document.querySelector("#report-rows-body"),
  reportAddRow: document.querySelector("#report-add-row"),
  reportAddNonquantified: document.querySelector("#report-add-nonquantified"),
  reportNonquantifiedList: document.querySelector("#report-nonquantified-list"),
  reportAddIssue: document.querySelector("#report-add-issue"),
  reportIssuesList: document.querySelector("#report-issues-list"),
  reportPreview: document.querySelector("#report-preview"),
  reportExportHtml: document.querySelector("#report-export-html"),
  reportExportMarkdown: document.querySelector("#report-export-markdown"),
  reportExportDocx: document.querySelector("#report-export-docx"),
  reportPeriodPrev: document.querySelector("#report-period-prev"),
  reportPeriodNext: document.querySelector("#report-period-next"),
  reportSaveDefaultAuthor: document.querySelector("#report-save-default-author"),
  reportHistoryList: document.querySelector("#report-history-list"),
  reportHistoryCount: document.querySelector("#report-history-count"),
  prefReportAuthor: document.querySelector("#pref-report-author"),
  prefReportTitlePattern: document.querySelector("#pref-report-title-pattern"),
  homeWeekSub: document.querySelector("#home-week-sub"),
  statTotal: document.querySelector("#stat-total"),
  statRunning: document.querySelector("#stat-running"),
  statPaused: document.querySelector("#stat-paused"),
  statUnsubmitted: document.querySelector("#stat-unsubmitted"),
  statCompleted: document.querySelector("#stat-completed"),
  focusCard: document.querySelector("#focus-card"),
  taskGridActive: document.querySelector("#task-grid-active"),
  sectionActive: document.querySelector("#section-active"),
  sectionUnsubmitted: document.querySelector("#section-unsubmitted"),
  sectionDone: document.querySelector("#section-done"),
  taskGridUnsubmitted: document.querySelector("#task-grid-unsubmitted"),
  taskGridDone: document.querySelector("#task-grid-done"),
  taskSearch: document.querySelector("#task-search"),
  taskFilterChips: document.querySelector("#task-filter-chips"),
  taskSchoolFilter: document.querySelector("#task-school-filter"),
  taskViewSwitch: document.querySelector("#task-view-switch"),
  taskViewSummary: document.querySelector("#task-view-summary"),
  taskDuplicateAlert: document.querySelector("#task-duplicate-alert"),
  taskDuplicateSummary: document.querySelector("#task-duplicate-summary"),
  taskDuplicateList: document.querySelector("#task-duplicate-list"),
  btnImportTodo: document.querySelector("#btn-import-todo"),
  taskDialog: document.querySelector("#task-dialog"),
  taskFormTitle: document.querySelector("#task-form-title"),
  taskForm: document.querySelector("#task-form"),
  taskStatus: document.querySelector("#task-status"),
  finishTaskDialog: document.querySelector("#finish-task-dialog"),
  finishTaskSubmitted: document.querySelector("#finish-task-submitted"),
  finishTaskUnsubmitted: document.querySelector("#finish-task-unsubmitted"),
  finishTaskCancel: document.querySelector("#finish-task-cancel"),
  finishTaskCancelX: document.querySelector("#finish-task-cancel-x"),
  deleteTaskDialog: document.querySelector("#delete-task-dialog"),
  deleteTaskDesc: document.querySelector("#delete-task-desc"),
  deleteTaskConfirm: document.querySelector("#delete-task-confirm"),
  deleteTaskCancel: document.querySelector("#delete-task-cancel"),
  deleteTaskCancelX: document.querySelector("#delete-task-cancel-x"),
  addNewTask: document.querySelector("#btn-add-new-task"),
  sbTerminal: document.querySelector("#sb-terminal"),
  sbTaskChip: document.querySelector("#sb-task-chip"),
  sbTaskChipText: document.querySelector("#sb-task-chip-text"),
  taskRail: document.querySelector("#task-rail"),
  railHandle: document.querySelector("#rail-handle"),
  railHandleText: document.querySelector("#rail-handle-text"),
  railRingBar: document.querySelector("#rail-ring-bar"),
  railCollapse: document.querySelector("#rail-collapse"),
  railTitle: document.querySelector("#rail-title"),
  railStepBadge: document.querySelector("#rail-step-badge"),
  railOwner: document.querySelector("#rail-owner"),
  railSteps: document.querySelector("#rail-steps"),
  railArtifacts: document.querySelector("#rail-artifacts"),
  railCards: document.querySelector("#rail-cards"),
  railCardsStream: document.querySelector("#rail-cards-stream"),
  railCardsGenerate: document.querySelector("#rail-cards-generate"),
  railCardsReparse: document.querySelector("#rail-cards-reparse"),
  railHermes: document.querySelector("#rail-hermes"),
  railPause: document.querySelector("#rail-pause"),
  railFinish: document.querySelector("#rail-finish"),
  filePickDialog: document.querySelector("#file-pick-dialog"),
  filePickList: document.querySelector("#file-pick-list"),
  filePickInject: document.querySelector("#file-pick-inject"),
  filePickSystem: document.querySelector("#file-pick-system"),
  filePickCancel: document.querySelector("#file-pick-cancel"),
  filePickClose: document.querySelector("#file-pick-close"),
  menuPrefsButton: document.querySelector("#menu-prefs-button"),
  prefsDialog: document.querySelector("#prefs-dialog"),
  prefsForm: document.querySelector("#prefs-form"),
  prefsFeedback: document.querySelector("#prefs-feedback"),
  prefTheme: document.querySelector("#pref-theme"),
  prefCropSide: document.querySelector("#pref-crop-side"),
  prefCropPixels: document.querySelector("#pref-crop-pixels"),
  prefTodoPath: document.querySelector("#pref-todo-path"),
  prefTodoChange: document.querySelector("#pref-todo-change"),
  prefPlatformMap: document.querySelector("#pref-platform-map"),
  prefInjectField: document.querySelector("#pref-inject-field"),
  prefInjectValue: document.querySelector("#pref-inject-value"),
  prefInjectRun: document.querySelector("#pref-inject-run"),
  prefAiModel: document.querySelector("#pref-ai-model"),
  prefAiStatus: document.querySelector("#pref-ai-status"),
  prefAiKey: document.querySelector("#pref-ai-key"),
  prefAiKeySave: document.querySelector("#pref-ai-key-save"),
  prefAiKeyClear: document.querySelector("#pref-ai-key-clear"),
  prefAiTestModel: document.querySelector("#pref-ai-test-model"),
  prefAiTestRun: document.querySelector("#pref-ai-test-run"),
  prefAiRefreshModels: document.querySelector("#pref-ai-refresh-models"),
  prefAiTestResult: document.querySelector("#pref-ai-test-result"),
  prefTrainingUserRole: document.querySelector("#pref-training-user-role"),
  prefTrainingCounterpartRole: document.querySelector("#pref-training-counterpart-role"),
  prefTrainingSystemMode: document.querySelector("#pref-training-system-mode"),
  prefTrainingSystemPrompt: document.querySelector("#pref-training-system-prompt"),
  prefTrainingGlobalConstraints: document.querySelector("#pref-training-global-constraints"),
  prefTrainingProfileId: document.querySelector("#pref-training-profile-id"),
  prefTrainingProfiles: document.querySelector("#pref-training-profiles"),
  prefTrainingCardModel: document.querySelector("#pref-training-card-model"),
  prefTrainingCardTrainer: document.querySelector("#pref-training-card-trainer"),
  prefTrainingCardHistory: document.querySelector("#pref-training-card-history"),
  prefTrainingCardRounds: document.querySelector("#pref-training-card-rounds"),
  importPreviewDialog: document.querySelector("#import-preview-dialog"),
  importPreviewSummary: document.querySelector("#import-preview-summary"),
  importPreviewGroups: document.querySelector("#import-preview-groups"),
  importPreviewApply: document.querySelector("#import-preview-apply"),
  importPreviewCancel: document.querySelector("#import-preview-cancel"),
  importPreviewCancelX: document.querySelector("#import-preview-cancel-x"),
  btnWritebackTodo: document.querySelector("#btn-writeback-todo"),
  writebackPreviewDialog: document.querySelector("#writeback-preview-dialog"),
  writebackPreviewSummary: document.querySelector("#writeback-preview-summary"),
  writebackPreviewGroups: document.querySelector("#writeback-preview-groups"),
  writebackPreviewApply: document.querySelector("#writeback-preview-apply"),
  writebackPreviewCancel: document.querySelector("#writeback-preview-cancel"),
  writebackPreviewCancelX: document.querySelector("#writeback-preview-cancel-x")
};

// 缺陷②：E2E 在真实 userData 上跑测留下的残留标签（*harness* 命名、XSS 注入名）。
// 只匹配测试特征名，用户自建标签不受影响。
function isTestResidueTab(tab) {
  const name = String(tab?.name || "");
  return /harness/i.test(name) || /<[a-z!\/]|onerror\s*=|__xss/i.test(name);
}

function normalizeWorkbenchWebviewUrl(value) {
  const rawUrl = String(value || "");
  const normalizer = window.workbenchNavigation?.normalizeTeacherShellEntryUrl;
  return typeof normalizer === "function" ? normalizer(rawUrl) : rawUrl;
}

function normalizeKnownPlatformTab(tab) {
  if (!tab || !["web", "local-web"].includes(tab.type)) return tab;
  let next = tab;
  let changed = false;
  const copy = () => {
    if (next === tab) next = { ...tab };
    changed = true;
  };

  for (const field of ["url", "lastSessionUrl", "lastVisitedUrl", "returnBookmarkUrl"]) {
    const normalized = normalizeWorkbenchWebviewUrl(tab[field]);
    if (normalized && normalized !== tab[field]) {
      copy();
      next[field] = normalized;
    }
  }

  if (Array.isArray(tab.pageTabs)) {
    const pages = tab.pageTabs.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const normalized = normalizeWorkbenchWebviewUrl(entry.url);
      if (!normalized || normalized === entry.url) return entry;
      copy();
      return { ...entry, url: normalized };
    });
    if (changed) next.pageTabs = pages;
  }

  if (Array.isArray(tab.returnBookmarkHistory)) {
    const history = tab.returnBookmarkHistory.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const normalized = normalizeWorkbenchWebviewUrl(entry.url);
      if (!normalized || normalized === entry.url) return entry;
      copy();
      return { ...entry, url: normalized };
    });
    if (changed) next.returnBookmarkHistory = history;
  }

  return next;
}

function readTabs() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (!Array.isArray(saved) || !saved.length) return DEFAULT_TABS;
    const cleaned = saved.filter((tab) => !isTestResidueTab(tab));
    const migrated = cleaned.map(normalizeKnownPlatformTab);
    if (cleaned.length !== saved.length) {
      localStorage.setItem(storageKey, JSON.stringify(cleaned));
      console.warn(`已清理 ${saved.length - cleaned.length} 个测试残留标签`);
    }
    if (migrated.some((tab, index) => tab !== cleaned[index]) || cleaned.length !== saved.length) {
      localStorage.setItem(storageKey, JSON.stringify(migrated));
    }
    return migrated.length ? migrated : DEFAULT_TABS;
  } catch {
    return DEFAULT_TABS;
  }
}

function normalizeWorkspaceDimension(value, min, max) {
  const match = String(value || "").trim().match(/^(\d+(?:\.\d+)?)px$/i);
  if (!match) return "";
  const number = Number(match[1]);
  if (!Number.isFinite(number)) return "";
  return `${Math.round(Math.max(min, Math.min(max, number)))}px`;
}

function readWorkspaceState() {
  const fallback = {
    activeTabId: localStorage.getItem("personal_workbench_active") || TASK_CENTER_ID,
    rightSplitTabId: null,
    bottomSplitTabId: null,
    rightSidebarOpen: false,
    bottomSidebarOpen: false,
    terminalOpen: false,
    taskRailCollapsed: false,
    sidebarCollapsed: localStorage.getItem(sidebarStorageKey) === "true",
    terminalHeight: "",
    rightSidebarWidth: "",
    bottomSidebarHeight: ""
  };
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(workspaceStateStorageKey) || "{}") || {};
  } catch {
    saved = {};
  }
  const validTabId = (id) => typeof id === "string" && tabs.some((tab) => tab.id === id);
  const requestedActive = saved.activeTabId || fallback.activeTabId;
  const activeTab = isBuiltinViewId(requestedActive) || validTabId(requestedActive)
    ? requestedActive
    : TASK_CENTER_ID;
  const canSplit = !isBuiltinViewId(activeTab);
  const rightOpen = canSplit && saved.rightSidebarOpen === true && validTabId(saved.rightSplitTabId) && saved.rightSplitTabId !== activeTab;
  const rightId = rightOpen ? saved.rightSplitTabId : null;
  const bottomOpen = canSplit && saved.bottomSidebarOpen === true
    && validTabId(saved.bottomSplitTabId)
    && saved.bottomSplitTabId !== activeTab
    && saved.bottomSplitTabId !== rightId;
  return {
    activeTabId: activeTab,
    rightSplitTabId: rightId,
    bottomSplitTabId: bottomOpen ? saved.bottomSplitTabId : null,
    rightSidebarOpen: rightOpen,
    bottomSidebarOpen: bottomOpen,
    terminalOpen: saved.terminalOpen === true,
    taskRailCollapsed: saved.taskRailCollapsed === true,
    sidebarCollapsed: saved.sidebarCollapsed === true || fallback.sidebarCollapsed,
    terminalHeight: normalizeWorkspaceDimension(saved.terminalHeight, 180, 1600),
    rightSidebarWidth: normalizeWorkspaceDimension(saved.rightSidebarWidth, 280, 1800),
    bottomSidebarHeight: normalizeWorkspaceDimension(saved.bottomSidebarHeight, 150, 1600)
  };
}

function saveWorkspaceState() {
  const appShell = document.querySelector(".app-shell");
  const workspace = document.querySelector("#workspace");
  const terminalPanel = document.querySelector("#terminal-panel");
  const style = document.documentElement.style;
  const state = {
    version: 1,
    activeTabId,
    rightSplitTabId: appShell?.classList.contains("right-sidebar-open") ? rightSplitTabId : null,
    bottomSplitTabId: workspace?.classList.contains("bottom-sidebar-open") ? bottomSplitTabId : null,
    rightSidebarOpen: Boolean(appShell?.classList.contains("right-sidebar-open") && rightSplitTabId),
    bottomSidebarOpen: Boolean(workspace?.classList.contains("bottom-sidebar-open") && bottomSplitTabId),
    terminalOpen: Boolean(terminalPanel?.classList.contains("open")),
    taskRailCollapsed: Boolean(taskRailCollapsed),
    sidebarCollapsed: Boolean(appShell?.classList.contains("sidebar-collapsed")),
    terminalHeight: normalizeWorkspaceDimension(style.getPropertyValue("--terminal-height"), 180, 1600),
    rightSidebarWidth: normalizeWorkspaceDimension(style.getPropertyValue("--right-sidebar-width"), 280, 1800),
    bottomSidebarHeight: normalizeWorkspaceDimension(style.getPropertyValue("--bottom-sidebar-height"), 150, 1600)
  };
  try {
    localStorage.setItem(workspaceStateStorageKey, JSON.stringify(state));
  } catch {
    // Workspace restoration is best effort and must not block navigation.
  }
}

function saveTabs() {
  localStorage.setItem(storageKey, JSON.stringify(tabs));
  window.workbench.updateTabsList(tabs);
  saveWorkspaceState();
}

function webTabSessionInput(tab) {
  if (!tab || !["web", "local-web"].includes(tab.type || "web")) return null;
  return { id: String(tab.id || ""), type: tab.type || "web", url: String(tab.url || "") };
}

async function prepareRendererTabSessions(requestedTabs = tabs) {
  const inputs = (Array.isArray(requestedTabs) ? requestedTabs : [])
    .map(webTabSessionInput)
    .filter((tab) => tab?.id);
  if (!window.workbench?.prepareTabSessions) {
    tabSessionMigrationError = "工作台未提供标签会话准备接口";
    return false;
  }
  try {
    const result = await window.workbench.prepareTabSessions(inputs);
    if (!result?.ok) {
      tabSessionMigrationError = String(result?.migration?.error || result?.error || "网页会话迁移失败，请重启后重试");
      tabSessionsReady = false;
      return false;
    }
    for (const item of Array.isArray(result.sessions) ? result.sessions : []) {
      const id = String(item?.tabId || "");
      const partition = String(item?.partition || "");
      if (id && partition) sessionPartitionsByTabId.set(id, partition);
    }
    tabSessionsReady = true;
    if (result.migration?.ok !== false) tabSessionMigrationError = "";
    return true;
  } catch (error) {
    tabSessionMigrationError = error?.message || "网页会话准备失败，请重试";
    tabSessionsReady = false;
    return false;
  }
}

async function prepareOneRendererTabSession(tab) {
  if (!webTabSessionInput(tab)) return true;
  if (sessionPartitionsByTabId.has(tab.id)) return true;
  if (!tabSessionPreparationPromises.has(tab.id)) {
    const promise = prepareRendererTabSessions([tab]).finally(() => {
      tabSessionPreparationPromises.delete(tab.id);
    });
    tabSessionPreparationPromises.set(tab.id, promise);
  }
  return tabSessionPreparationPromises.get(tab.id);
}

function normalizeUrl(value) {
  const trimmed = value.trim();
  if (/^(https?|file):\/\//i.test(trimmed)) return trimmed;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) return `http://${trimmed}`;
  if (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(trimmed)) return `http://${trimmed}`;
  if (/^([a-z0-9-]+\.)+[a-z0-9-]+(:\d+)?(\/.*)?$/i.test(trimmed) && !/\s/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://www.baidu.com/s?wd=${encodeURIComponent(trimmed)}`;
}

// ============ 网页返回书签（纯函数，供渲染层与测试共用） ============

const RETURN_BOOKMARK_HISTORY_LIMIT = 20;
const PAGE_TAB_LIMIT = RETURN_BOOKMARK_HISTORY_LIMIT;

function normalizeReturnBookmarkUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const parsed = new URL(text);
    return ["http:", "https:", "file:"].includes(parsed.protocol) ? parsed.href : "";
  } catch {
    return "";
  }
}

function returnBookmarkUrlKey(value) {
  const normalized = normalizeReturnBookmarkUrl(value);
  if (!normalized) return "";
  try {
    const parsed = new URL(normalized);
    // A trailing slash is not a meaningful page distinction for the
    // workbench's return list. Keep the stored/loadable URL intact, but use
    // one stable comparison key so did-navigate and did-navigate-in-page do
    // not create two entries for the same destination.
    if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    return parsed.href;
  } catch {
    return normalized;
  }
}

function sameReturnBookmarkUrl(left, right) {
  const leftKey = returnBookmarkUrlKey(left);
  const rightKey = returnBookmarkUrlKey(right);
  return Boolean(leftKey && rightKey && leftKey === rightKey);
}

function normalizeReturnBookmarkTitle(value) {
  const title = String(value || "").replace(/\s+/g, " ").trim();
  return title.length > 160 ? `${title.slice(0, 157)}...` : title;
}

function isUrlLikeWebTabName(value) {
  const text = normalizeReturnBookmarkTitle(value);
  if (!text) return true;
  if (normalizeReturnBookmarkUrl(text)) return true;
  return /^(?:https?:\/\/)?(?:www\.)?(?:localhost(?::\d+)?|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#].*)?$/i.test(text);
}

function readableWebTabTitle(url) {
  const normalized = normalizeReturnBookmarkUrl(url);
  if (!normalized) return "";
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.replace(/^www\./i, "");
    let pathname = parsed.pathname || "";
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      // Keep the encoded path when it is not valid UTF-8.
    }
    pathname = pathname.replace(/^\/+|\/+$/g, "");
    return normalizeReturnBookmarkTitle(`${host}${pathname ? `/${pathname}` : ""}`) || "网页";
  } catch {
    return "";
  }
}

function resolveWebTabName(tab, pageTitle = "", currentUrl = "") {
  const currentName = normalizeReturnBookmarkTitle(tab?.name);
  const pageManaged = tab?.nameSource === "page";
  if (tab?.nameSource === "custom" && currentName) return currentName;
  if (!pageManaged && currentName && !isUrlLikeWebTabName(currentName)) return currentName;

  const title = normalizeReturnBookmarkTitle(pageTitle);
  if (title && !isUrlLikeWebTabName(title)) return title;
  return readableWebTabTitle(currentUrl || tab?.lastVisitedUrl || tab?.url) || currentName || "网页";
}

function normalizeReturnBookmarkEntry(raw) {
  const source = raw && typeof raw === "object" ? raw : { url: raw };
  const url = normalizeReturnBookmarkUrl(source.url);
  if (!url) return null;
  return { url, title: normalizeReturnBookmarkTitle(source.title) };
}

function choosePageTabTitle(nextTitle = "", previousTitle = "") {
  for (const value of [nextTitle, previousTitle]) {
    const title = normalizeReturnBookmarkTitle(value);
    if (title && !isUrlLikeWebTabName(title)) return title;
  }
  return "";
}

function pageTabDisplayTitle(entry) {
  const title = choosePageTabTitle(entry?.title);
  return title || "页面";
}

function normalizePageTabEntries(tab) {
  const current = normalizeReturnBookmarkUrl(tab?.lastVisitedUrl || tab?.url);
  const currentTitle = choosePageTabTitle(tab?.lastVisitedTitle);
  const rawTabs = Array.isArray(tab?.pageTabs) ? tab.pageTabs : [];
  const entries = [];
  for (const raw of rawTabs) {
    const entry = normalizeReturnBookmarkEntry(raw);
    if (!entry || entries.some((item) => sameReturnBookmarkUrl(item.url, entry.url))) continue;
    entry.title = choosePageTabTitle(entry.title);
    entries.push(entry);
    if (entries.length >= PAGE_TAB_LIMIT) break;
  }
  if (current) {
    const existing = entries.find((item) => sameReturnBookmarkUrl(item.url, current));
    if (existing) {
      if (currentTitle) existing.title = currentTitle;
    } else {
      entries.push({ url: current, title: currentTitle });
      if (entries.length > PAGE_TAB_LIMIT) entries.splice(0, entries.length - PAGE_TAB_LIMIT);
    }
  }
  return entries;
}

function normalizeReturnBookmarkEntries(tab) {
  const current = normalizeReturnBookmarkUrl(tab?.lastVisitedUrl || tab?.url);
  return normalizePageTabEntries(tab).filter((entry) => !sameReturnBookmarkUrl(entry.url, current));
}

function normalizeReturnBookmarkHistory(tab) {
  return normalizeReturnBookmarkEntries(tab).map((entry) => entry.url);
}

function writeReturnBookmarkHistory(tab, history) {
  const current = normalizeReturnBookmarkUrl(tab?.lastVisitedUrl || tab?.url);
  const normalized = [];
  for (const raw of Array.isArray(history) ? history : []) {
    const entry = normalizeReturnBookmarkEntry(raw);
    if (!entry || sameReturnBookmarkUrl(entry.url, current) || normalized.some((item) => sameReturnBookmarkUrl(item.url, entry.url))) continue;
    entry.title = choosePageTabTitle(entry.title);
    normalized.push(entry);
    if (normalized.length >= RETURN_BOOKMARK_HISTORY_LIMIT) break;
  }
  if (normalized.length) {
    tab.returnBookmarkHistory = normalized;
    tab.returnBookmarkUrl = normalized[0].url;
    if (normalized[0].title) tab.returnBookmarkTitle = normalized[0].title;
    else delete tab.returnBookmarkTitle;
  } else {
    delete tab.returnBookmarkHistory;
    delete tab.returnBookmarkUrl;
    delete tab.returnBookmarkTitle;
  }
  return normalized;
}

function writePageTabs(tab, entries, activeUrl = "") {
  const current = normalizeReturnBookmarkUrl(activeUrl || tab?.lastVisitedUrl || tab?.url);
  const normalized = [];
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = normalizeReturnBookmarkEntry(raw);
    if (!entry || normalized.some((item) => sameReturnBookmarkUrl(item.url, entry.url))) continue;
    entry.title = choosePageTabTitle(entry.title);
    normalized.push(entry);
    if (normalized.length >= PAGE_TAB_LIMIT) break;
  }
  if (current && !normalized.some((item) => sameReturnBookmarkUrl(item.url, current))) {
    normalized.push({
      url: current,
      title: choosePageTabTitle(tab?.lastVisitedTitle)
    });
  }
  if (normalized.length) tab.pageTabs = normalized;
  else delete tab.pageTabs;
  writeReturnBookmarkHistory(tab, normalized.filter((entry) => !sameReturnBookmarkUrl(entry.url, current)));
  return normalized;
}

function nextReturnBookmarkState(tab, nextUrl, nextTitle = "", options = {}) {
  const current = { ...(tab || {}) };
  const next = normalizeReturnBookmarkUrl(nextUrl);
  if (!current.returnBookmarkEnabled || !next) return current;

  const previous = normalizeReturnBookmarkUrl(current.lastVisitedUrl || current.url);
  const previousTitle = choosePageTabTitle(current.lastVisitedTitle);
  const incomingTitle = choosePageTabTitle(nextTitle);
  const navigationType = typeof options === "string" ? options : options?.navigationType || "navigate";
  let tabs = normalizePageTabEntries(current);

  current.lastVisitedUrl = next;
  if (incomingTitle) current.lastVisitedTitle = incomingTitle;
  else if (!sameReturnBookmarkUrl(next, previous)) current.lastVisitedTitle = previousTitle;

  if (navigationType === "new-page") {
    if (previous) {
      const existingPrevious = tabs.find((entry) => sameReturnBookmarkUrl(entry.url, previous));
      if (existingPrevious) {
        if (previousTitle) existingPrevious.title = previousTitle;
      } else {
        tabs.push({ url: previous, title: previousTitle });
      }
    }
    const existingNext = tabs.find((entry) => sameReturnBookmarkUrl(entry.url, next));
    if (existingNext) {
      if (incomingTitle) existingNext.title = incomingTitle;
    } else {
      tabs.push({ url: next, title: incomingTitle });
    }
  } else {
    const existingNext = tabs.find((entry) => sameReturnBookmarkUrl(entry.url, next));
    if (existingNext) {
      if (incomingTitle) existingNext.title = incomingTitle;
    } else {
      const currentIndex = previous
        ? tabs.findIndex((entry) => sameReturnBookmarkUrl(entry.url, previous))
        : -1;
      if (currentIndex >= 0) {
        tabs[currentIndex] = {
          url: next,
          title: choosePageTabTitle(incomingTitle, tabs[currentIndex].title || previousTitle)
        };
      } else {
        tabs.push({ url: next, title: incomingTitle || previousTitle });
      }
    }
  }

  writePageTabs(current, tabs, next);
  return current;
}

function swapReturnBookmarkState(tab, currentUrl, targetUrl = "") {
  const current = { ...(tab || {}) };
  const from = normalizeReturnBookmarkUrl(currentUrl || current.lastVisitedUrl || current.url);
  const fromTitle = choosePageTabTitle(current.lastVisitedTitle);
  const tabs = normalizePageTabEntries(current);
  const target = normalizeReturnBookmarkUrl(targetUrl);
  const targetEntry = tabs.find((entry) => sameReturnBookmarkUrl(entry.url, target));
  if (!current.returnBookmarkEnabled || !target || sameReturnBookmarkUrl(target, from) || !targetEntry) {
    return { tab: current, target: "" };
  }
  const fromEntry = tabs.find((entry) => sameReturnBookmarkUrl(entry.url, from));
  if (fromEntry && fromTitle) fromEntry.title = fromTitle;
  current.lastVisitedUrl = target;
  current.lastVisitedTitle = choosePageTabTitle(targetEntry.title);
  writePageTabs(current, tabs, target);
  return { tab: current, target };
}

function removeReturnBookmarkHistoryEntry(tab, targetUrl) {
  const current = { ...(tab || {}) };
  const target = normalizeReturnBookmarkUrl(targetUrl);
  const tabs = normalizePageTabEntries(current).filter((entry) => !sameReturnBookmarkUrl(entry.url, target));
  const active = normalizeReturnBookmarkUrl(current.lastVisitedUrl || current.url);
  if (sameReturnBookmarkUrl(active, target)) {
    const nextActive = tabs[0];
    if (nextActive) {
      current.lastVisitedUrl = nextActive.url;
      current.lastVisitedTitle = choosePageTabTitle(nextActive.title);
    }
  }
  writePageTabs(current, tabs, current.lastVisitedUrl);
  return current;
}

function clearReturnBookmarkHistory(tab) {
  const current = { ...(tab || {}) };
  const active = normalizeReturnBookmarkUrl(current.lastVisitedUrl || current.url);
  writePageTabs(current, active ? [{ url: active, title: choosePageTabTitle(current.lastVisitedTitle) }] : [], active);
  return current;
}

// Decide what the toolbar "back" button should do. The webview's native
// history is frequently empty because a tab is (re)opened by loading a deep
// page as `src` (that wipes native back/forward), so we fall back to the
// custom return-bookmark stack and finally to the tab's home URL. This
// guarantees the user can always escape a page - the previous "stuck on a
// page, cannot go back" bug.
function resolveBackNavigation(tab, canGoBackNative) {
  const current = tab || {};
  if (canGoBackNative) return { type: "native" };
  const home = normalizeReturnBookmarkUrl(current.url);
  if (home) return { type: "home", url: home };
  return { type: "none" };
}

// Decide how a tab's webview should be initially loaded when (re)opened, and
// whether the previously visited page should be "replayed" AFTER the home
// page finishes loading. Replaying (home -> last page) rebuilds a native back
// history so `webview.goBack()` returns to the home page instead of being
// empty - this fixes the "stuck on a deep page, cannot go back" bug at the
// navigation layer, not just in the back-button handler.
function buildInitialWebviewLoad(tab) {
  const current = tab || {};
  const home = normalizeReturnBookmarkUrl(current.url);
  const saved =
    normalizeReturnBookmarkUrl(current.lastSessionUrl) ||
    normalizeReturnBookmarkUrl(current.lastVisitedUrl);

  // A configured tab always starts from its configured entry. Saved navigation
  // is retained as a manual page-return entry and must never be replayed on
  // startup or on every tab switch.
  if (!home) {
    return { initialUrl: "", replayUrl: null, savedUrl: saved, error: "invalid-home" };
  }
  return { initialUrl: home, replayUrl: null, savedUrl: saved };
}

window.resolveBackNavigation = resolveBackNavigation;
window.buildInitialWebviewLoad = buildInitialWebviewLoad;

window.normalizeReturnBookmarkUrl = normalizeReturnBookmarkUrl;
window.resolveWebTabName = resolveWebTabName;
window.normalizeReturnBookmarkEntry = normalizeReturnBookmarkEntry;
window.normalizeReturnBookmarkEntries = normalizeReturnBookmarkEntries;
window.normalizePageTabEntries = normalizePageTabEntries;
window.pageTabDisplayTitle = pageTabDisplayTitle;
window.normalizeReturnBookmarkHistory = normalizeReturnBookmarkHistory;
window.writeReturnBookmarkHistory = writeReturnBookmarkHistory;
window.nextReturnBookmarkState = nextReturnBookmarkState;
window.swapReturnBookmarkState = swapReturnBookmarkState;
window.removeReturnBookmarkHistoryEntry = removeReturnBookmarkHistoryEntry;
window.clearReturnBookmarkHistory = clearReturnBookmarkHistory;

// 标签图标：按应用类别显示矢量图标，网页类标签拿到真实 favicon 后优先显示 favicon
const TAB_ICON_SVG_ATTRS = 'width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const TAB_CATEGORY_ICONS = {
  builtin: `<svg ${TAB_ICON_SVG_ATTRS}><path d="M10 4.5a2 2 0 1 1 4 0V6h3.5A1.5 1.5 0 0 1 19 7.5V11h-1.5a2 2 0 1 0 0 4H19v3.5a1.5 1.5 0 0 1-1.5 1.5H14v-1.5a2 2 0 1 0-4 0V20H6.5A1.5 1.5 0 0 1 5 18.5V15H3.5a2 2 0 1 1 0-4H5V7.5A1.5 1.5 0 0 1 6.5 6H10V4.5Z"/></svg>`,
  "desktop-app": `<svg ${TAB_ICON_SVG_ATTRS}><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M9 21h6M12 17v4"/></svg>`,
  "local-web": `<svg ${TAB_ICON_SVG_ATTRS}><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V7.5Z"/></svg>`,
  "cli-app": `<svg ${TAB_ICON_SVG_ATTRS}><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="m7 9.5 3 2.5-3 2.5M12.5 15H17"/></svg>`,
  web: `<svg ${TAB_ICON_SVG_ATTRS}><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.5 3.8 5.6 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3Z"/></svg>`
};

const tabFavicons = new Map();
try {
  const savedFavicons = JSON.parse(localStorage.getItem("workbench_tab_favicons")) || {};
  for (const [id, url] of Object.entries(savedFavicons)) tabFavicons.set(id, url);
} catch {
  // 无效缓存直接忽略，回退到分类图标
}

function isSafeFaviconUrl(url) {
  return /^https?:\/\//i.test(url) || /^data:image\//i.test(url);
}

function rememberTabFavicon(tabId, url) {
  if (!isSafeFaviconUrl(url) || tabFavicons.get(tabId) === url) return false;
  tabFavicons.set(tabId, url);
  try {
    localStorage.setItem("workbench_tab_favicons", JSON.stringify(Object.fromEntries(tabFavicons)));
  } catch {
    // 写入失败不影响本次会话显示
  }
  return true;
}

function iconForTab(tab) {
  const favicon = tabFavicons.get(tab.id);
  if (favicon && isSafeFaviconUrl(favicon)) {
    // escapeHtml 防止 URL 中的引号/尖括号破坏属性边界
    return `<img class="tab-favicon" src="${escapeHtml(favicon)}" alt="" />`;
  }
  if (getTabCategory(tab) === "web") {
    // 网页标签拿不到 favicon 时，按标签 id 稳定轮流使用内置贴纸图标
    return `<img class="tab-favicon" src="${fallbackIconForTab(tab.id)}" alt="" />`;
  }
  return TAB_CATEGORY_ICONS[getTabCategory(tab)] || TAB_CATEGORY_ICONS.web;
}

// 网页标签无 favicon 时的内置贴纸图标，按标签 id 哈希轮流分配，保证同一标签每次显示一致
const TAB_FALLBACK_ICONS = [
  "assets/icons/tab-rocket.png",
  "assets/icons/tab-planet.png",
  "assets/icons/tab-coffee.png",
  "assets/icons/tab-bolt.png"
];

function fallbackIconForTab(tabId) {
  const text = String(tabId || "");
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return TAB_FALLBACK_ICONS[hash % TAB_FALLBACK_ICONS.length];
}

// ===== 品牌标识：默认黑色小猫，点击上传自定义图片，右键恢复默认 =====
const BRAND_LOGO_STORAGE_KEY = "workbench_brand_logo";
const DEFAULT_BRAND_LOGO = "assets/icons/brand-cat.png";

function applyBrandLogo() {
  const img = document.querySelector("#brand-logo");
  if (!img) return;
  const saved = localStorage.getItem(BRAND_LOGO_STORAGE_KEY);
  img.src = saved && /^data:image\//.test(saved) ? saved : DEFAULT_BRAND_LOGO;
}

function brandLogoFileToDataUrl(file, size = 128) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("无法解析这张图片"));
      image.onload = () => {
        // 居中裁切成正方形并缩到 128px，避免 localStorage 存大图
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const side = Math.min(image.width, image.height);
        const sx = (image.width - side) / 2;
        const sy = (image.height - side) / 2;
        canvas.getContext("2d").drawImage(image, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/png"));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

(function setupBrandLogo() {
  const button = document.querySelector("#brand-mark-button");
  const input = document.querySelector("#brand-logo-input");
  if (!button || !input) return;
  applyBrandLogo();
  button.addEventListener("click", () => input.click());
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (!localStorage.getItem(BRAND_LOGO_STORAGE_KEY)) return;
    if (window.confirm("恢复默认的小猫标识吗？")) {
      localStorage.removeItem(BRAND_LOGO_STORAGE_KEY);
      applyBrandLogo();
    }
  });
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    try {
      const dataUrl = await brandLogoFileToDataUrl(file);
      localStorage.setItem(BRAND_LOGO_STORAGE_KEY, dataUrl);
      applyBrandLogo();
    } catch (error) {
      window.alert(`更换标识失败：${error?.message || error}`);
    }
  });
})();

function renderTabs() {
  elements.tabList.replaceChildren();

  // Group tabs by category
  const groups = {
    builtin: [],
    "desktop-app": [],
    "local-web": [],
    "cli-app": [],
    web: []
  };

  for (const tab of tabs) {
    const cat = getTabCategory(tab);
    groups[cat].push(tab);
    
    // Make sure viewport exists
    if (!document.querySelector(`.tab-viewport[data-id="${tab.id}"]`)) {
      createTabViewport(tab);
    }
  }

  // Render group sections
  for (const catId of Object.keys(CATEGORY_MAP)) {
    const catTabs = groups[catId];
    if (catTabs.length === 0) continue; // Hide empty categories

    const section = document.createElement("div");
    section.className = `category-section${collapsedCategories[catId] ? " collapsed" : ""}`;
    section.dataset.category = catId;

    const header = document.createElement("div");
    header.className = "category-header";
    header.innerHTML = `
      <span class="category-toggle-icon"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></span>
      <span class="category-title">${CATEGORY_MAP[catId].name}</span>
      <span class="category-badge">${catTabs.length}</span>
    `;

    header.addEventListener("click", () => {
      collapsedCategories[catId] = !collapsedCategories[catId];
      localStorage.setItem("workbench_collapsed_categories", JSON.stringify(collapsedCategories));
      renderTabs();
    });

    const itemsContainer = document.createElement("div");
    itemsContainer.className = "category-items";

    for (const tab of catTabs) {
      const item = document.createElement("div");
      item.className = `tab-item${tab.id === activeTabId ? " active" : ""}${tab.id === rightSplitTabId || tab.id === bottomSplitTabId ? " split-active" : ""}`;
      item.dataset.id = tab.id;
      item.innerHTML = `
        <button class="tab-main" type="button">
          <span class="tab-icon">${iconForTab(tab)}</span>
          <span>${escapeHtml(tab.name)}</span>
        </button>
        <button class="tab-menu" type="button" aria-label="编辑 ${escapeHtml(tab.name)}" title="编辑标签">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
        </button>
      `;
      item.querySelector(".tab-menu").addEventListener("click", (e) => {
        e.stopPropagation();
        openTabDialog(tab);
      });
      item.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || event.target.closest(".tab-menu")) return;
        item.setPointerCapture(event.pointerId);
        setWebviewPointerEvents(false);
        pointerDrag = { id: tab.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, active: false };
      });
      itemsContainer.append(item);
    }

    section.append(header, itemsContainer);
    elements.tabList.append(section);
  }

  // Cleanup viewports for deleted tabs
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    if (!tabs.some((tab) => tab.id === viewport.dataset.id)) {
      runTabCleanup(viewport.dataset.id);
      viewport.remove();
      if (tabFavicons.delete(viewport.dataset.id)) {
        try {
          localStorage.setItem("workbench_tab_favicons", JSON.stringify(Object.fromEntries(tabFavicons)));
        } catch {
          // 写入失败仅影响缓存清理
        }
      }
    }
  });

  updateSidebarPulse();

  // Activate active tab（任务中心是合法的特殊视图）
  // 缺陷①修复：尾部重激活属于布局同步，不代表用户意图，禁止 auto-expand——
  // 否则折叠活动标签所在分类时会被这里立刻展开回去（折叠点击"失效"）。
  const validActiveTabId = isBuiltinViewId(activeTabId) || tabs.some((tab) => tab.id === activeTabId)
    ? activeTabId
    : tabs[0]?.id;
  if (validActiveTabId) {
    activateTab(validActiveTabId, { autoExpand: false });
  }
}

// 流程当前停留的标签页（评估上传 → 评估平台标签；Hermes 诊断 → Hermes 标签）
function pipelineFocusTabId() {
  if (!pipelineState.active) return null;
  const step = normalizePipelineStep(pipelineState.step);
  if (step === "evaluating") {
    const evalTab = tabs.find((tab) => tab.id === "evaluation") || findTabByUrlPart("wl363eval");
    return evalTab?.id || null;
  }
  if (step === "hermes") {
    return findTabByUrlPart("hermes")?.id || null;
  }
  return null;
}

function updateSidebarPulse() {
  const focusTabId = pipelineFocusTabId();
  document.querySelectorAll(".tab-item").forEach((item) => {
    const existing = item.querySelector(".running-pulse");
    if (item.dataset.id === focusTabId) {
      if (!existing) {
        const dot = document.createElement("span");
        dot.className = "running-pulse";
        dot.title = "任务流程正在此页进行";
        item.append(dot);
      }
    } else if (existing) {
      existing.remove();
    }
  });
}

function clearDragState() {
  document.querySelectorAll(".tab-item").forEach((item) => {
    item.classList.remove("dragging", "swap-target");
    item.style.transform = "";
  });
  document.querySelector("#split-drag-overlay")?.classList.remove("show");
  document.querySelector("#split-drag-overlay-bottom")?.classList.remove("show");
}

function setWebviewPointerEvents(enabled) {
  document.querySelectorAll("webview").forEach((webview) => {
    webview.style.pointerEvents = enabled ? "auto" : "none";
  });
}

// 向 guest 页补发 pointerup/mouseup，避免网页内拖拽移出 chrome 后“粘住”
let lastGuestPointerReleaseAt = 0;
function releaseGuestPointerCapture() {
  const now = Date.now();
  if (now - lastGuestPointerReleaseAt < 120) return;
  lastGuestPointerReleaseAt = now;
  document.querySelectorAll("webview").forEach((webview) => {
    webview.executeJavaScript(`(() => {
      try {
        const opts = { bubbles: true, cancelable: true, view: window, buttons: 0, button: 0, clientX: 0, clientY: 0 };
        const targets = [window, document, document.activeElement, document.body].filter(Boolean);
        for (const target of targets) {
          try { target.dispatchEvent(new PointerEvent("pointerup", opts)); } catch {}
          try { target.dispatchEvent(new MouseEvent("mouseup", opts)); } catch {}
          try { target.dispatchEvent(new PointerEvent("pointercancel", opts)); } catch {}
        }
      } catch {}
    })();`).catch(() => {});
  });
}

// 活动分屏/终端/扩展宽度拖动的统一结束回调（防止 pointerup 丢失后 webview 永久不可点）
let activeResizeEnd = null;

function endAllResizes() {
  const ender = activeResizeEnd;
  activeResizeEnd = null;
  if (typeof ender === "function") {
    try { ender(); } catch (error) {
      console.error("结束面板拖动失败:", error);
    }
  }
  elements.appShell?.classList.remove("resizing");
  elements.workspace?.classList.remove("resizing");
  document.querySelectorAll(".tab-extension-panel.resizing, .tab-extension-resizer.resizing").forEach((node) => {
    node.classList.remove("resizing");
  });
  setWebviewPointerEvents(true);
}

// 结束标签拖拽：commit=true 走投放/排序；false 仅清理残留状态
function endPointerDrag({ commit = false, event = null } = {}) {
  if (!pointerDrag) {
    setWebviewPointerEvents(true);
    return;
  }
  const drag = pointerDrag;
  pointerDrag = null;
  try {
    const dragItem = document.querySelector(`.tab-item[data-id="${drag.id}"]`);
    if (dragItem && drag.pointerId !== undefined && dragItem.hasPointerCapture?.(drag.pointerId)) {
      dragItem.releasePointerCapture(drag.pointerId);
    }
  } catch (error) {
    console.error("释放标签拖拽指针失败:", error);
  }
  setWebviewPointerEvents(true);

  if (commit) {
    try {
      if (drag.active) {
        const clientX = event?.clientX ?? -1;
        const clientY = event?.clientY ?? -1;
        const isRightSide = clientX > window.innerWidth * 0.7;
        const isBottomSide = clientY > window.innerHeight * 0.75 && clientX <= window.innerWidth * 0.7;
        if (isRightSide) {
          toggleRightSidebar(true, drag.id);
        } else if (isBottomSide) {
          toggleBottomSidebar(true, drag.id);
        } else if (clientX > 238) {
          if (rightSplitTabId === drag.id) toggleRightSidebar(false);
          else if (bottomSplitTabId === drag.id) toggleBottomSidebar(false);
          activateTab(drag.id);
        } else {
          const draggedIndex = drag.draggedIndex;
          const insertIndex = drag.insertIndex;
          if (typeof draggedIndex === "number" && typeof insertIndex === "number" && draggedIndex !== insertIndex) {
            const draggedTab = tabs.find((t) => t.id === drag.id);
            if (draggedTab) {
              const category = getTabCategory(draggedTab);
              const indices = [];
              tabs.forEach((t, idx) => {
                if (getTabCategory(t) === category) indices.push(idx);
              });
              const categoryTabs = indices.map((idx) => tabs[idx]);
              if (draggedIndex < categoryTabs.length && insertIndex < categoryTabs.length) {
                const [movedTab] = categoryTabs.splice(draggedIndex, 1);
                categoryTabs.splice(insertIndex, 0, movedTab);
                indices.forEach((originalIdx, i) => {
                  tabs[originalIdx] = categoryTabs[i];
                });
                saveTabs();
                renderTabs();
              }
            }
          }
        }
      } else {
        activateTab(drag.id);
      }
    } catch (error) {
      console.error("释放拖拽操作执行失败:", error);
    }
  }
  clearDragState();
}

function forceEndAllPointerInteractions({ commitDrag = false, event = null } = {}) {
  endAllResizes();
  endPointerDrag({ commit: commitDrag, event });
  endTaskCardDrag();
  releaseGuestPointerCapture();
}

function isLocalLoopbackUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return ["localhost", "127.0.0.1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function swapTabs(id1, id2) {
  const idx1 = tabs.findIndex((t) => t.id === id1);
  const idx2 = tabs.findIndex((t) => t.id === id2);
  if (idx1 < 0 || idx2 < 0 || idx1 === idx2) return false;
  const temp = tabs[idx1];
  tabs[idx1] = tabs[idx2];
  tabs[idx2] = temp;
  saveTabs();
  return true;
}

function returnBookmarkDestinationLabel(url) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    const label = `${parsed.hostname || parsed.protocol}${path}`;
    return label.length > 96 ? `${label.slice(0, 93)}...` : label;
  } catch {
    return url;
  }
}

function refreshReturnBookmarkControl(tab, rail, webview) {
  if (!rail) return;
  let currentUrl = tab.lastVisitedUrl || tab.url || "";
  try {
    currentUrl = webview?.getURL?.() || currentUrl;
  } catch {}
  const pages = normalizePageTabEntries({ ...tab, lastVisitedUrl: currentUrl });
  const visible = Boolean(
    tab.returnBookmarkEnabled
    && !tab.returnBookmarkHidden
    && pages.length > 1
  );
  rail.hidden = !visible;
  const historyToggle = rail.querySelector(".page-return-history-toggle");
  const historyCount = rail.querySelector(".page-return-count");
  const historyMenu = rail.querySelector(".page-return-menu");
  const action = rail.querySelector(".page-return-action");
  if (historyCount) historyCount.textContent = pages.length > 9 ? "9+" : String(pages.length);
  if (historyToggle) {
    historyToggle.hidden = !visible;
    historyToggle.setAttribute("aria-label", `查看已打开的 ${pages.length} 个页面`);
    historyToggle.title = `已打开 ${pages.length} 个页面`;
  }
  if (action) {
    const currentEntry = pages.find((entry) => sameReturnBookmarkUrl(entry.url, currentUrl)) || pages[0];
    const label = pageTabDisplayTitle(currentEntry);
    action.title = pages.length > 1 ? `已打开 ${pages.length} 个页面，当前：${label}` : label;
    action.setAttribute("aria-label", action.title);
  }
  if (historyMenu) {
    const wasOpen = !historyMenu.hidden;
    historyMenu.hidden = true;
    historyMenu.replaceChildren();
    if (visible && pages.length) {
      const header = document.createElement("div");
      header.className = "page-return-menu-header";
      const headerText = document.createElement("span");
      headerText.textContent = "已打开的页面";
      header.append(headerText);
      historyMenu.append(header);

      pages.forEach((entry, index) => {
        const active = sameReturnBookmarkUrl(entry.url, currentUrl);
        const item = document.createElement("div");
        item.className = `page-return-menu-item page-tab-item${active ? " active" : ""}`;
        item.dataset.returnIndex = String(index);
        item.setAttribute("role", "option");
        const titleText = pageTabDisplayTitle(entry);
        item.title = titleText;

        const openButton = document.createElement("button");
        openButton.type = "button";
        openButton.className = "page-return-menu-open page-tab-open";
        openButton.setAttribute("aria-label", titleText);
        openButton.setAttribute("aria-current", active ? "page" : "false");
        const indexLabel = document.createElement("span");
        indexLabel.className = "page-return-menu-index";
        indexLabel.textContent = String(index + 1);
        const label = document.createElement("span");
        label.className = "page-return-menu-label";
        const title = document.createElement("span");
        title.className = "page-return-menu-title page-tab-title";
        title.textContent = titleText;
        label.append(title);
        openButton.append(indexLabel, label);
        openButton.addEventListener("click", () => rail._navigateReturnBookmark?.(entry.url));

        const removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className = "page-return-menu-remove page-tab-close";
        removeButton.textContent = "×";
        removeButton.setAttribute("aria-label", `关闭 ${titleText}`);
        removeButton.title = "关闭这个页面";
        removeButton.addEventListener("click", (event) => {
          event.stopPropagation();
          rail._removeReturnBookmark?.(entry.url);
        });
        item.append(openButton, removeButton);
        historyMenu.append(item);
      });
      if (wasOpen) historyMenu.hidden = false;
    }
  }
}

function recordReturnBookmarkNavigation(tab, nextUrl, rail, webview, navigationType = "") {
  if (!tab.returnBookmarkEnabled) return;
  const previousUrl = tab.lastVisitedUrl || "";
  const previousTabs = JSON.stringify(tab.pageTabs || []);
  const previousTitle = tab.lastVisitedTitle || "";
  const liveTitle = choosePageTabTitle(tab.lastVisitedTitle);
  const nextState = nextReturnBookmarkState(tab, nextUrl, liveTitle, { navigationType });
  Object.assign(tab, nextState);
  if (
    tab.lastVisitedUrl !== previousUrl
    || JSON.stringify(tab.pageTabs || []) !== previousTabs
    || tab.lastVisitedTitle !== previousTitle
  ) {
    saveTabs();
  }
  refreshReturnBookmarkControl(tab, rail, webview);
}

function rememberTabSessionUrl(tab, nextUrl) {
  const normalized = normalizeReturnBookmarkUrl(nextUrl);
  if (!normalized || tab.lastSessionUrl === normalized) return false;
  tab.lastSessionUrl = normalized;
  return true;
}

const webviewNavigationIntents = new WeakMap();
const pendingNewPages = new Map();
const webviewReloads = new WeakSet();

function rememberPendingNewPage(webContentsId, url) {
  const id = Number(webContentsId);
  const normalized = normalizeReturnBookmarkUrl(url) || String(url || "").trim();
  if (!id || !normalized) return;
  pendingNewPages.set(id, { url: normalized, expires: Date.now() + 2500 });
}

function consumePendingNewPage(webview, navigationUrl = "") {
  if (!webview) return false;
  let id = 0;
  try { id = Number(webview.getWebContentsId?.()); } catch {}
  if (!id || !pendingNewPages.has(id)) return false;
  const pending = pendingNewPages.get(id);
  pendingNewPages.delete(id);
  if (!pending || Date.now() > pending.expires) return false;
  return !navigationUrl || sameReturnBookmarkUrl(pending.url, navigationUrl) || Boolean(pending.url);
}
const webviewLoadRecovery = new WeakMap();
const RETRYABLE_WEBVIEW_LOAD_ERRORS = new Set([
  -2,   // ERR_FAILED
  -21,  // ERR_NETWORK_CHANGED
  -100, // ERR_CONNECTION_CLOSED
  -101, // ERR_CONNECTION_RESET
  -102, // ERR_CONNECTION_REFUSED
  -103, // ERR_CONNECTION_ABORTED
  -105, // ERR_NAME_NOT_RESOLVED
  -106, // ERR_INTERNET_DISCONNECTED
  -109, // ERR_ADDRESS_UNREACHABLE
  -118, // ERR_TIMED_OUT
  -324  // ERR_EMPTY_RESPONSE
]);
const WEBVIEW_LOAD_RETRY_DELAYS_MS = [300, 1000, 2500];

function clearWebviewLoadRecovery(webview) {
  if (!webview) return;
  const state = webviewLoadRecovery.get(webview);
  if (state?.timer) clearTimeout(state.timer);
  webviewLoadRecovery.delete(webview);
}

function isWebviewLoadRecoveryPending(webview) {
  const state = webviewLoadRecovery.get(webview);
  return Boolean(state?.timer || state?.retrying);
}

function scheduleWebviewLoadRecovery(tab, webview, event) {
  if (!tab || !webview || !event?.isMainFrame) return false;
  const errorCode = Number(event.errorCode);
  if (!RETRYABLE_WEBVIEW_LOAD_ERRORS.has(errorCode)) return false;

  let targetUrl = String(event.validatedURL || "").trim();
  if (!targetUrl) {
    try { targetUrl = webview.getURL?.() || ""; } catch {}
  }
  targetUrl = normalizeWorkbenchWebviewUrl(
    targetUrl || tab.lastSessionUrl || tab.lastVisitedUrl || tab.url || ""
  );
  if (!targetUrl) return false;

  const previous = webviewLoadRecovery.get(webview);
  if (previous?.targetUrl !== targetUrl && previous?.timer) clearTimeout(previous.timer);
  const attempt = previous?.targetUrl === targetUrl ? previous.attempt + 1 : 1;
  if (attempt > WEBVIEW_LOAD_RETRY_DELAYS_MS.length) {
    clearWebviewLoadRecovery(webview);
    if (tab.id === activeTabId) {
      showToast("网页加载失败，请点击刷新重试", "error");
    }
    return false;
  }

  const state = { targetUrl, attempt, timer: null, retrying: false };
  state.timer = setTimeout(() => {
    if (webviewLoadRecovery.get(webview) !== state || !webview.isConnected) return;
    state.timer = null;
    state.retrying = true;
    markWebviewNavigationIntent(webview, "retry");
    webview.loadURL(targetUrl).catch(() => {});
  }, WEBVIEW_LOAD_RETRY_DELAYS_MS[attempt - 1]);
  webviewLoadRecovery.set(webview, state);
  return true;
}

function markWebviewNavigationIntent(webview, navigationType) {
  if (webview && navigationType) {
    if (navigationType !== "retry") clearWebviewLoadRecovery(webview);
    webviewNavigationIntents.set(webview, navigationType);
  }
}

function takeWebviewNavigationIntent(webview) {
  if (!webview) return "";
  const intent = webviewNavigationIntents.get(webview) || "";
  webviewNavigationIntents.delete(webview);
  return intent;
}

function markWebviewReload(webview) {
  if (!webview) return;
  webviewReloads.add(webview);
  markWebviewNavigationIntent(webview, "reload");
}

function isWebviewReloading(webview) {
  return Boolean(webview && webviewReloads.has(webview));
}

function clearWebviewReload(webview) {
  if (webview) webviewReloads.delete(webview);
}

// Teacher-center pages can briefly expose a standalone route
// (/agent-course-full/...) before the qiankun shell route is applied
// (/tch-hike/agent-course-full/...). Re-loading the canonical URL from a
// navigation event creates a second native history entry. When the user then
// clicks Back, Electron revisits the standalone entry and this handler loads
// the same canonical page again, making Back appear to do nothing. Replace
// only the current history entry so the visible URL stays canonical without
// changing the browser history sequence.
function replaceWebviewHistoryEntry(webview, sourceUrl, targetUrl) {
  if (!webview || !sourceUrl || !targetUrl || sourceUrl === targetUrl) return;
  try {
    const source = new URL(sourceUrl);
    const target = new URL(targetUrl);
    if (source.origin !== target.origin) return;
    const serializedTarget = JSON.stringify(target.href);
    webview.executeJavaScript(`(() => {
      try {
        if (location.href !== ${serializedTarget}) {
          history.replaceState(history.state, document.title, ${serializedTarget});
        }
        return location.href;
      } catch {
        return "";
      }
    })()`, true).catch((error) => {
      console.warn("规范化网页历史地址失败:", error);
    });
  } catch {
    // Ignore malformed or non-web URLs; the normal navigation state remains.
  }
}

function updateWebTabNameFromPage(tab, webview, pageTitle = "") {
  if (!tab || (tab.type && !["web", "local-web"].includes(tab.type))) return false;
  let currentUrl = tab.lastVisitedUrl || tab.url || "";
  try {
    currentUrl = webview?.getURL?.() || currentUrl;
  } catch {}
  const nextName = resolveWebTabName(tab, pageTitle, currentUrl);
  if (!nextName || nextName === tab.name) return false;
  tab.name = nextName;
  tab.nameSource = "page";
  saveTabs();
  renderTabs();
  return true;
}

function createPageReturnBookmark(tab, webview) {
  const rail = document.createElement("aside");
  rail.className = "page-return-bookmark";
  rail.hidden = true;
  rail.innerHTML = `
    <button class="page-return-action" type="button" aria-label="已打开的页面">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="5" width="16" height="4" rx="1.2"></rect>
        <rect x="4" y="11" width="16" height="4" rx="1.2"></rect>
        <rect x="4" y="17" width="11" height="4" rx="1.2"></rect>
      </svg>
    </button>
    <button class="page-return-history-toggle" type="button" aria-label="查看已打开的页面" aria-expanded="false" hidden>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M4 6h16M4 12h16M4 18h16"></path>
      </svg>
      <span class="page-return-count">0</span>
    </button>
    <div class="page-return-menu" role="listbox" aria-label="已打开的页面" hidden></div>
    <button class="page-return-hide" type="button" aria-label="隐藏页面标签" title="隐藏页面标签">×</button>
  `;
  const navigateToReturnBookmark = (targetUrl = "") => {
    let currentUrl = tab.lastVisitedUrl || tab.url || "";
    try {
      currentUrl = webview.getURL() || currentUrl;
    } catch {}
    const result = swapReturnBookmarkState(tab, currentUrl, targetUrl);
    if (!result.target) {
      refreshReturnBookmarkControl(tab, rail, webview);
      return;
    }
    Object.assign(tab, result.tab);
    saveTabs();
    refreshReturnBookmarkControl(tab, rail, webview);
    markWebviewNavigationIntent(webview, "page-tab");
    webview.loadURL(result.target).catch((error) => {
      console.warn("切换页面标签失败:", error);
    });
  };

  const closeReturnBookmarkMenu = () => {
    const menu = rail.querySelector(".page-return-menu");
    const toggle = rail.querySelector(".page-return-history-toggle");
    if (menu) menu.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  };
  const openReturnBookmarkMenu = () => {
    const menu = rail.querySelector(".page-return-menu");
    const toggle = rail.querySelector(".page-return-history-toggle");
    if (!menu || !toggle || toggle.hidden) return;
    const shouldOpen = menu.hidden;
    menu.hidden = !shouldOpen;
    toggle.setAttribute("aria-expanded", String(shouldOpen));
  };
  rail._navigateReturnBookmark = (targetUrl) => {
    closeReturnBookmarkMenu();
    navigateToReturnBookmark(targetUrl);
  };
  rail._removeReturnBookmark = (targetUrl) => {
    const currentUrl = normalizeReturnBookmarkUrl(tab.lastVisitedUrl || tab.url);
    const nextTab = removeReturnBookmarkHistoryEntry(tab, targetUrl);
    delete tab.pageTabs;
    delete tab.returnBookmarkHistory;
    delete tab.returnBookmarkUrl;
    delete tab.returnBookmarkTitle;
    Object.assign(tab, nextTab);
    saveTabs();
    refreshReturnBookmarkControl(tab, rail, webview);
    if (sameReturnBookmarkUrl(currentUrl, targetUrl) && tab.lastVisitedUrl && !sameReturnBookmarkUrl(tab.lastVisitedUrl, currentUrl)) {
      markWebviewNavigationIntent(webview, "page-tab");
      webview.loadURL(tab.lastVisitedUrl).catch((error) => {
        console.warn("关闭页面后切换失败:", error);
      });
    }
  };
  rail.querySelector(".page-return-action").addEventListener("click", () => openReturnBookmarkMenu());
  rail.querySelector(".page-return-history-toggle").addEventListener("click", () => openReturnBookmarkMenu());
  rail.querySelector(".page-return-hide").addEventListener("click", () => {
    tab.returnBookmarkHidden = true;
    saveTabs();
    refreshReturnBookmarkControl(tab, rail, webview);
  });
  refreshReturnBookmarkControl(tab, rail, webview);
  return rail;
}

function createTabViewport(tab, { deferWeb = true } = {}) {
  const viewport = document.createElement("div");
  viewport.className = "tab-viewport";
  viewport.dataset.id = tab.id;

  const type = tab.type || "web";
  const webTab = type === "web" || type === "local-web";

  if (webTab && (deferWeb || !sessionPartitionsByTabId.has(tab.id))) {
    viewport.dataset.webDeferred = "true";
    const placeholder = document.createElement("div");
    placeholder.className = "webview-placeholder";
    placeholder.textContent = tabSessionMigrationError
      ? `网页会话迁移失败：${tabSessionMigrationError}`
      : !normalizeReturnBookmarkUrl(tab.url)
        ? "此网页标签没有有效的配置入口，请编辑标签后重试。"
        : "正在启动网页工作区…";
    viewport.append(placeholder);
  } else if (webTab) {
    const localAppRegistration = type === "local-web" && tab.localPath
      ? window.workbench.registerLocalApp(tab.id, tab.localPath)
      : Promise.resolve(true);

    const webview = document.createElement("webview");
    webview.className = "tab-webview";
    // A new webview starts at the configured entry. Electron keeps its live
    // page, form and scroll state while the viewport is moved between panes.
    const loadPlan = buildInitialWebviewLoad(tab);
    const initialUrl = normalizeWorkbenchWebviewUrl(loadPlan.initialUrl);
    const partition = sessionPartitionsByTabId.get(tab.id);
    let initialNavigationPending = Boolean(initialUrl);
    webview.partition = partition;
    webview.preload = new URL("./training-pro-autopilot-bridge.js", window.location.href).href;
    // Let Electron deliver target=_blank/window.open to the main-process policy
    // handler. The handler denies child windows and reuses this webview, so the
    // page still opens inside the workbench and can be recorded by the bookmark rail.
    webview.setAttribute("allowpopups", "true");
    webview.setAttribute("webpreferences", "contextIsolation=no");

    webview.addEventListener("did-start-loading", () => {
      if (tab.id === activeTabId) elements.reloadButton.classList.add("loading");
    });
    webview.addEventListener("did-stop-loading", () => {
      const recoveryPending = isWebviewLoadRecoveryPending(webview);
      if (!recoveryPending) clearWebviewLoadRecovery(webview);
      if (tab.id === activeTabId) {
        elements.reloadButton.classList.remove("loading");
        updateAddressFromWebview(webview);
      }
      if (recoveryPending) {
        clearWebviewReload(webview);
        return;
      }
      clearWebviewReload(webview);
    });
    webview.addEventListener("did-fail-load", (event) => {
      scheduleWebviewLoadRecovery(tab, webview, event);
      if (event.isMainFrame) clearWebviewReload(webview);
    });
    const returnBookmark = createPageReturnBookmark(tab, webview);
    const handleMainFrameNavigation = (event, inPage = false) => {
      if (event.isMainFrame === false) return;
      const navigationIntent = takeWebviewNavigationIntent(webview);
      clearWebviewLoadRecovery(webview);
      const normalizedUrl = normalizeWorkbenchWebviewUrl(event.url);
      const navigationUrl = normalizedUrl && normalizedUrl !== event.url
        ? normalizedUrl
        : event.url;
      if (normalizedUrl && normalizedUrl !== event.url) {
        replaceWebviewHistoryEntry(webview, event.url, normalizedUrl);
      }
      if (initialNavigationPending) {
        initialNavigationPending = false;
        updateWebTabNameFromPage(tab, webview);
        updateAddressFromWebview(webview);
        return;
      }
      const sessionChanged = rememberTabSessionUrl(tab, navigationUrl);
      if (tab.returnBookmarkEnabled) {
        let navigationType = isWebviewReloading(webview) ? "reload" : navigationIntent;
        if (consumePendingNewPage(webview, navigationUrl)) navigationType = "new-page";
        if (!navigationType) navigationType = inPage ? "in-page" : "navigate";
        recordReturnBookmarkNavigation(tab, navigationUrl, returnBookmark, webview, navigationType);
      }
      else if (sessionChanged) saveTabs();
      updateWebTabNameFromPage(tab, webview);
      updateAddressFromWebview(webview);
      if (pageFindReplaceWebview === webview) schedulePageFindReplaceInspect();
    };
    webview.addEventListener("did-navigate", (event) => handleMainFrameNavigation(event, false));
    webview.addEventListener("did-navigate-in-page", (event) => handleMainFrameNavigation(event, true));
    webview.addEventListener("dom-ready", () => {
      try {
        const webContentsId = webview.getWebContentsId?.();
        if (webContentsId) void window.workbench.registerTabWebContents(tab.id, webContentsId);
      } catch {}
      fitWebviewZoom();
      const currentUrl = webview.getURL() || tab.url || "";
      if (isRegisteredLocalAppUrl(tab, currentUrl)) {
        Promise.resolve(localAppRegistration).catch(() => false).then(() => window.workbench.getLocalAppToken(tab.id)).then((token) => {
          if (!token) return;
          webview.executeJavaScript(`window.__workbenchSessionToken = ${JSON.stringify(token)};`).catch(() => {});
        });
      }
      if (pageFindReplaceWebview === webview) schedulePageFindReplaceInspect();
    });
    webview.addEventListener("page-title-updated", (event) => {
      const rawTitle = normalizeReturnBookmarkTitle(event.title);
      const title = rawTitle && !isUrlLikeWebTabName(rawTitle) ? rawTitle : "";
      updateWebTabNameFromPage(tab, webview, title);
      if (title && tab.returnBookmarkEnabled) {
        let currentUrl = tab.lastVisitedUrl || tab.url || "";
        try { currentUrl = webview.getURL?.() || currentUrl; } catch {}
        const pages = normalizePageTabEntries(tab).map((entry) => (
          sameReturnBookmarkUrl(entry.url, currentUrl)
            ? { ...entry, title }
            : entry
        ));
        tab.lastVisitedTitle = title;
        writePageTabs(tab, pages, currentUrl);
        saveTabs();
        refreshReturnBookmarkControl(tab, returnBookmark, webview);
      }
      if (tab.id === activeTabId && (title || rawTitle)) elements.activeTitle.textContent = tab.name;
    });
    webview.addEventListener("page-favicon-updated", (event) => {
      const favicon = (event.favicons || []).find((url) => isSafeFaviconUrl(url)) || "";
      if (favicon && rememberTabFavicon(tab.id, favicon)) renderTabs();
    });

    const extPanel = document.createElement("div");
    extPanel.className = "tab-extension-panel";
    extPanel.innerHTML = `
      <div class="tab-extension-content">
        <div class="tab-extension-header">
          <span class="tab-extension-title">扩展程序</span>
          <button class="icon-button tab-extension-close" type="button" aria-label="关闭扩展">×</button>
        </div>
        <div class="tab-extension-body"></div>
      </div>
    `;
    extPanel.querySelector(".tab-extension-close").addEventListener("click", () => {
      extPanel.classList.remove("open");
      extPanel.style.removeProperty("--tab-ext-width");
      extPanel.querySelector(".tab-extension-body")?.replaceChildren();
    });

    const resizer = document.createElement("div");
    resizer.className = "tab-extension-resizer";
    resizer.title = "拖动调整扩展宽度";
    resizer.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      endAllResizes();
      resizer.setPointerCapture(event.pointerId);
      elements.appShell.classList.add("resizing");
      extPanel.classList.add("resizing");
      resizer.classList.add("resizing");
      setWebviewPointerEvents(false);

      const startX = event.clientX;
      const startWidth = extPanel.getBoundingClientRect().width || 320;

      const onMove = (moveEvent) => {
        if (moveEvent.buttons === 0) {
          onUp();
          return;
        }
        const deltaX = startX - moveEvent.clientX;
        const width = Math.max(240, Math.min(window.innerWidth * 0.6, startWidth + deltaX));
        extPanel.style.setProperty("--tab-ext-width", `${width}px`);
      };

      const onUp = () => {
        if (activeResizeEnd === onUp) activeResizeEnd = null;
        try {
          if (resizer.hasPointerCapture(event.pointerId)) {
            resizer.releasePointerCapture(event.pointerId);
          }
        } catch {}
        elements.appShell.classList.remove("resizing");
        extPanel.classList.remove("resizing");
        resizer.classList.remove("resizing");
        setWebviewPointerEvents(true);
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
      };

      activeResizeEnd = onUp;
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });

    viewport.append(returnBookmark);
    viewport.append(webview);
    viewport.append(resizer);
    viewport.append(extPanel);

    // Configure the session before attaching the initial URL. Assigning src
    // while detached can race a slow remote page and leave a blank webview.
    if (initialUrl) {
      queueMicrotask(() => {
        if (webview.isConnected) webview.src = initialUrl;
      });
    }

  } else if (type === "desktop-app") {
    const embedMode = !!tab.embedMode;
    
    if (embedMode) {
      viewport.innerHTML = `
        <div class="desktop-dashboard embedded" style="width: 100%; height: 100%; position: relative; padding: 0; background: #fafafa;">
          <div class="desktop-embed-container" style="width: 100%; height: 100%; position: relative; overflow: hidden;">
            <div class="desktop-embed-placeholder" style="width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--text-secondary); background: #f8fafc; font-size: 13.5px; gap: 12px;">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.6;">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
                <line x1="8" y1="21" x2="16" y2="21"></line>
                <line x1="12" y1="17" x2="12" y2="21"></line>
              </svg>
              <span>程序未启动。点击下方控制条的“启动”按钮将窗口嵌套至此。</span>
            </div>
          </div>
          <div class="desktop-embed-control-overlay" style="position: absolute; bottom: 20px; right: 20px; z-index: 10000; pointer-events: auto;">
            <div class="desktop-card mini-card" style="padding: 12px 18px; border-radius: 12px; box-shadow: 0 10px 30px rgba(15,23,42,0.12); display: flex; align-items: center; gap: 14px; background: rgba(255,255,255,0.9); backdrop-filter: blur(8px); border: 1px solid var(--border-color);">
               <span class="desktop-indicator stopped" style="width: 8px; height: 8px; border-radius: 50%; display: inline-block;"></span>
               <strong style="font-size: 13px; color: var(--text-primary); margin: 0;">${escapeHtml(tab.name)}</strong>
               <span class="desktop-status-text" style="font-size: 12px; color: var(--text-secondary);">已停止</span>
               <span class="desktop-pid-text" style="font-size: 12px; font-family: monospace; color: var(--text-secondary); display: none;"></span>
               <button class="primary-button launch-btn" type="button" style="padding: 5px 12px; font-size: 12px; border-radius: 8px; margin: 0; height: auto;">启动</button>
               <button class="danger-button kill-btn" type="button" style="padding: 5px 12px; font-size: 12px; border-radius: 8px; display: none; margin: 0; height: auto;">关闭</button>
            </div>
          </div>
        </div>
      `;
    } else {
      viewport.innerHTML = `
        <div class="desktop-dashboard">
          <div class="desktop-card">
            <div class="desktop-header">
              <div class="desktop-title-wrap">
                <span class="desktop-indicator stopped"></span>
                <h3>${escapeHtml(tab.name)}</h3>
              </div>
              <span class="desktop-status-text">已停止</span>
            </div>
            <div class="desktop-body">
              <div class="desktop-info-row">
                <strong>程序文件路径:</strong>
                <span>${escapeHtml(tab.exePath)}</span>
              </div>
              <div class="desktop-info-row">
                <strong>程序运行工作目录:</strong>
                <span>${escapeHtml(tab.exeCwd || "默认程序目录")}</span>
              </div>
              <div class="desktop-info-row">
                <strong>运行状态:</strong>
                <span class="desktop-pid-text">-</span>
              </div>
              <div class="desktop-actions">
                <button class="primary-button launch-btn">启动应用</button>
                <button class="danger-button kill-btn" style="display: none;">强制关闭</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    const indicator = viewport.querySelector(".desktop-indicator");
    const statusText = viewport.querySelector(".desktop-status-text");
    const pidText = viewport.querySelector(".desktop-pid-text");
    const launchBtn = viewport.querySelector(".launch-btn");
    const killBtn = viewport.querySelector(".kill-btn");
    const placeholder = viewport.querySelector(".desktop-embed-placeholder");

    const updateStatusUI = (status) => {
      if (status.running) {
        indicator.className = "desktop-indicator running";
        statusText.textContent = "正在运行";
        pidText.textContent = `PID: ${status.pid}`;
        if (embedMode) pidText.style.display = "inline";
        launchBtn.style.display = "none";
        killBtn.style.display = "inline-block";
        if (placeholder) placeholder.style.display = "none";
      } else {
        indicator.className = "desktop-indicator stopped";
        statusText.textContent = "已停止";
        pidText.textContent = "-";
        if (embedMode) pidText.style.display = "none";
        launchBtn.style.display = "inline-block";
        killBtn.style.display = "none";
        if (placeholder) placeholder.style.display = "flex";
      }
    };

    const syncEmbeddedWindowSize = () => {
      if (!embedMode) return;
      const container = viewport.querySelector(".desktop-embed-container");
      if (!container) return;
      const rect = container.getBoundingClientRect();
      window.workbench.resizeEmbeddedWindow(tab.id, {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height
      });
    };

    window.workbench.getDesktopAppStatus(tab.id).then(updateStatusUI);

    const unsub = window.workbench.onDesktopAppStatusChange(tab.id, updateStatusUI);
    
    let unsubBound;
    if (embedMode) {
      unsubBound = window.workbench.onDesktopAppEmbeddedBound(tab.id, (res) => {
        if (res.success) {
          setTimeout(syncEmbeddedWindowSize, 500);
        } else {
          showToast(`窗口嵌套失败: ${res.error}`, "error");
        }
      });
    }

    registerTabCleanup(tab.id, () => {
      unsub();
      if (unsubBound) unsubBound();
      if (desktopStatusPollers.has(tab.id)) {
        clearInterval(desktopStatusPollers.get(tab.id));
        desktopStatusPollers.delete(tab.id);
      }
    });

    launchBtn.addEventListener("click", async () => {
      launchBtn.disabled = true;
      let rect = null;
      if (embedMode) {
        const container = viewport.querySelector(".desktop-embed-container");
        const r = container.getBoundingClientRect();
        rect = { x: r.left, y: r.top, width: r.width, height: r.height };
      }
      
      const res = await window.workbench.launchDesktopApp(tab.id, tab.exePath, tab.exeCwd, embedMode, rect);
      launchBtn.disabled = false;
      if (res.success) {
        updateStatusUI({ running: true, pid: res.pid });
        showToast("程序启动成功", "success");
        if (embedMode) {
          setTimeout(syncEmbeddedWindowSize, 1000);
        }
      } else {
        showToast(`程序启动失败: ${res.error}`, "error");
      }
    });

    killBtn.addEventListener("click", async () => {
      killBtn.disabled = true;
      const res = await window.workbench.killDesktopApp(tab.id);
      killBtn.disabled = false;
      if (res.success) {
        updateStatusUI({ running: false, pid: null });
        showToast("程序已强制关闭", "success");
      } else {
        showToast(`关闭失败: ${res.error}`, "error");
      }
    });

    const pollInterval = setInterval(async () => {
      const status = await window.workbench.getDesktopAppStatus(tab.id);
      updateStatusUI(status);
      if (status.running && embedMode) {
        syncEmbeddedWindowSize();
      }
    }, 2000);
    desktopStatusPollers.set(tab.id, pollInterval);

    if (tab.autoLaunch) {
      let rect = null;
      if (embedMode) {
        const autoLaunchTimer = setTimeout(() => {
          if (!viewport.isConnected || !tabs.some((candidate) => candidate.id === tab.id)) return;
          const container = viewport.querySelector(".desktop-embed-container");
          const r = container?.getBoundingClientRect();
          if (r) {
            rect = { x: r.left, y: r.top, width: r.width, height: r.height };
          }
          window.workbench.launchDesktopApp(tab.id, tab.exePath, tab.exeCwd, embedMode, rect).then((res) => {
            if (res.success) updateStatusUI({ running: true, pid: res.pid });
          });
        }, 500);
        registerTabCleanup(tab.id, () => clearTimeout(autoLaunchTimer));
      } else {
        window.workbench.launchDesktopApp(tab.id, tab.exePath, tab.exeCwd, embedMode, rect).then((res) => {
          if (res.success) updateStatusUI({ running: true, pid: res.pid });
        });
      }
    }

  } else if (type === "cli-app") {
    viewport.innerHTML = `
      <div class="cli-terminal-wrap">
        <div class="cli-terminal-container"></div>
      </div>
    `;

    const termContainer = viewport.querySelector(".cli-terminal-container");
    const cliTerm = new Terminal({
      cursorBlink: true,
      convertEol: true,
      fontFamily: '"Cascadia Code", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.35,
      theme: {
        background: "#ffffff",
        foreground: "#17324d",
        cursor: "#3b82f6",
        selectionBackground: "#dbeafe",
        black: "#334155",
        blue: "#2563eb",
        cyan: "#0891b2",
        green: "#059669",
        magenta: "#7c3aed",
        red: "#dc2626",
        white: "#e2e8f0",
        yellow: "#d97706"
      }
    });

    const cliFitAddon = new FitAddon.FitAddon();
    cliTerm.loadAddon(cliFitAddon);

    const cliStartTimer = setTimeout(() => {
      if (!viewport.isConnected || !tabs.some((candidate) => candidate.id === tab.id)) return;
      cliTerm.open(termContainer);
      cliFitAddon.fit();
      
      window.workbench.startCliTerminal(tab.id, tab.command, tab.cwd, {
        cols: cliTerm.cols,
        rows: cliTerm.rows
      });

      cliTerm.onData((data) => {
        window.workbench.sendCliTerminalInput(tab.id, data);
      });
    }, 100);

    const unsubData = window.workbench.onCliTerminalData(tab.id, (data) => {
      cliTerm.write(data);
    });

    tabTerminals.set(tab.id, { terminal: cliTerm, fitAddon: cliFitAddon });

    registerTabCleanup(tab.id, () => {
      clearTimeout(cliStartTimer);
      unsubData();
      tabTerminals.delete(tab.id);
      cliTerm.dispose();
    });

  } else if (type === "builtin") {
    const builtinType = tab.builtinType || "markdown";
    if (builtinType === "markdown") {
      viewport.innerHTML = `
        <div class="markdown-editor-container">
          <div class="md-toolbar">
            <button class="md-btn md-bold" title="粗体" type="button"><b>B</b></button>
            <button class="md-btn md-italic" title="斜体" type="button"><i>I</i></button>
            <button class="md-btn md-header" title="标题" type="button">H</button>
            <button class="md-btn md-code" title="代码块" type="button">&lt;/&gt;</button>
            <button class="md-btn md-link" title="链接" aria-label="插入链接" type="button"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>
            <button class="md-btn md-image" title="图片" aria-label="插入图片" type="button"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></button>
            <span class="md-toolbar-spacer"></span>
            <span class="md-saved-status">自动保存已启用</span>
          </div>
          <div class="md-work-area">
            <textarea class="md-textarea" placeholder="在此输入 Markdown 内容..."></textarea>
            <div class="md-preview-pane"></div>
          </div>
        </div>
      `;

      const textarea = viewport.querySelector(".md-textarea");
      const preview = viewport.querySelector(".md-preview-pane");

      const storageKey = `personal_workbench_builtin_md_${tab.id}`;
      textarea.value = localStorage.getItem(storageKey) || `# ${tab.name}\n\n开始编写你的文档吧...`;

      const parseMarkdown = (md) => {
        let html = md
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        
        html = html.replace(/^### (.*$)/gim, "<h3>$1</h3>");
        html = html.replace(/^## (.*$)/gim, "<h2>$1</h2>");
        html = html.replace(/^# (.*$)/gim, "<h1>$1</h1>");
        
        html = html.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
        html = html.replace(/\*(.*?)\*/g, "<em>$1</em>");
        html = html.replace(/`(.*?)`/g, "<code>$1</code>");
        html = html.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank">$1</a>');
        html = html.replace(/!\[(.*?)\]\((.*?)\)/g, '<img src="$2" alt="$1" style="max-width:100%;" />');
        html = html.replace(/\n\n/g, "</p><p>");
        html = html.replace(/\n/g, "<br>");

        return `<p>${html}</p>`;
      };

      const updatePreview = () => {
        const val = textarea.value;
        localStorage.setItem(storageKey, val);
        preview.innerHTML = parseMarkdown(val);
      };

      textarea.addEventListener("input", updatePreview);
      updatePreview();

      const insertAtCursor = (before, after) => {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const text = textarea.value;
        const selected = text.substring(start, end);
        textarea.value = text.substring(0, start) + before + selected + after + text.substring(end);
        textarea.focus();
        textarea.selectionStart = start + before.length;
        textarea.selectionEnd = start + before.length + selected.length;
        updatePreview();
      };

      viewport.querySelector(".md-bold").addEventListener("click", () => insertAtCursor("**", "**"));
      viewport.querySelector(".md-italic").addEventListener("click", () => insertAtCursor("*", "*"));
      viewport.querySelector(".md-header").addEventListener("click", () => insertAtCursor("## ", ""));
      viewport.querySelector(".md-code").addEventListener("click", () => insertAtCursor("\n```\n", "\n```\n"));
      viewport.querySelector(".md-link").addEventListener("click", () => insertAtCursor("[链接文字](", ")"));
      viewport.querySelector(".md-image").addEventListener("click", () => insertAtCursor("![描述](", ")"));

    } else if (builtinType === "whiteboard") {
      viewport.innerHTML = `
        <div class="whiteboard-container">
          <div class="wb-toolbar">
            <input type="color" class="wb-color-picker" value="#3b82f6" title="选择画笔颜色" />
            <select class="wb-brush-size" title="画笔粗细">
              <option value="2">细画笔</option>
              <option value="5" selected>中画笔</option>
              <option value="10">粗画笔</option>
              <option value="20">特粗画笔</option>
            </select>
            <button class="wb-btn wb-tool-draw active" title="画笔模式" aria-label="画笔模式" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button>
            <button class="wb-btn wb-tool-erase" title="橡皮擦" aria-label="橡皮擦" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg></button>
            <button class="wb-btn wb-clear" title="清空画板" aria-label="清空画板" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
            <span class="wb-toolbar-spacer"></span>
            <button class="wb-btn wb-download primary-button" title="导出为图片" type="button">保存图片</button>
          </div>
          <div class="wb-canvas-wrap">
            <canvas class="wb-canvas"></canvas>
          </div>
        </div>
      `;

      const canvas = viewport.querySelector(".wb-canvas");
      const ctx = canvas.getContext("2d");
      const colorPicker = viewport.querySelector(".wb-color-picker");
      const brushSize = viewport.querySelector(".wb-brush-size");
      const drawBtn = viewport.querySelector(".wb-tool-draw");
      const eraseBtn = viewport.querySelector(".wb-tool-erase");
      const clearBtn = viewport.querySelector(".wb-clear");
      const downloadBtn = viewport.querySelector(".wb-download");

      let isDrawing = false;
      let lastX = 0;
      let lastY = 0;
      let isEraser = false;

      const resizeCanvas = () => {
        const rect = canvas.parentElement.getBoundingClientRect();
        const temp = document.createElement("canvas");
        temp.width = canvas.width;
        temp.height = canvas.height;
        const tempCtx = temp.getContext("2d");
        tempCtx.drawImage(canvas, 0, 0);

        canvas.width = rect.width;
        canvas.height = rect.height;

        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.drawImage(temp, 0, 0);
      };

      setTimeout(() => {
        resizeCanvas();
        window.addEventListener("resize", resizeCanvas);
      }, 100);

      const startDrawing = (e) => {
        isDrawing = true;
        const rect = canvas.getBoundingClientRect();
        const clientX = e.clientX || e.touches?.[0]?.clientX;
        const clientY = e.clientY || e.touches?.[0]?.clientY;
        lastX = clientX - rect.left;
        lastY = clientY - rect.top;
      };

      const draw = (e) => {
        if (!isDrawing) return;
        const rect = canvas.getBoundingClientRect();
        const clientX = e.clientX || e.touches?.[0]?.clientX;
        const clientY = e.clientY || e.touches?.[0]?.clientY;
        const x = clientX - rect.left;
        const y = clientY - rect.top;

        ctx.beginPath();
        ctx.moveTo(lastX, lastY);
        ctx.lineTo(x, y);

        ctx.strokeStyle = isEraser ? "#ffffff" : colorPicker.value;
        ctx.lineWidth = Number(brushSize.value);
        ctx.stroke();

        lastX = x;
        lastY = y;
      };

      const stopDrawing = () => {
        isDrawing = false;
      };

      canvas.addEventListener("mousedown", startDrawing);
      canvas.addEventListener("mousemove", draw);
      canvas.addEventListener("mouseup", stopDrawing);
      canvas.addEventListener("mouseout", stopDrawing);

      canvas.addEventListener("touchstart", startDrawing);
      canvas.addEventListener("touchmove", draw);
      canvas.addEventListener("touchend", stopDrawing);

      drawBtn.addEventListener("click", () => {
        isEraser = false;
        drawBtn.classList.add("active");
        eraseBtn.classList.remove("active");
      });

      eraseBtn.addEventListener("click", () => {
        isEraser = true;
        eraseBtn.classList.add("active");
        drawBtn.classList.remove("active");
      });

      clearBtn.addEventListener("click", () => {
        // 破坏性操作：清空前确认，避免误触丢失手绘内容
        if (!window.confirm("确定清空画板吗？此操作无法撤销。")) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      });

      downloadBtn.addEventListener("click", () => {
        const link = document.createElement("a");
        link.download = `whiteboard-${Date.now()}.png`;
        link.href = canvas.toDataURL("image/png");
        link.click();
      });

      registerTabCleanup(tab.id, () => {
        window.removeEventListener("resize", resizeCanvas);
      });
    }
  }

  elements.webviewStack.append(viewport);
  return viewport;
}

function isRegisteredLocalAppUrl(tab, rawUrl) {
  if (tab?.type !== "local-web") return false;
  try {
    const parsed = new URL(String(rawUrl || ""));
    if (!["localhost", "127.0.0.1"].includes(parsed.hostname) || parsed.port !== "38924") return false;
    return parsed.pathname.startsWith(`/local-apps/${encodeURIComponent(tab.id)}/`);
  } catch {
    return false;
  }
}

function ensureTabViewportLoaded(tabId) {
  const viewport = document.querySelector(`.tab-viewport[data-id="${tabId}"]`);
  if (!viewport?.dataset.webDeferred) return viewport;
  const tab = tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return viewport;

  if (!sessionPartitionsByTabId.has(tab.id)) {
    void prepareOneRendererTabSession(tab).then((ready) => {
      const currentViewport = document.querySelector(`.tab-viewport[data-id="${tab.id}"]`);
      if (!ready || !currentViewport?.dataset.webDeferred) return;
      const loaded = createTabViewport(tab, { deferWeb: false });
      currentViewport.replaceWith(loaded);
      if (tab.id === activeTabId || tab.id === rightSplitTabId || tab.id === bottomSplitTabId) {
        activateTab(tab.id, { autoExpand: false });
      }
    });
    return viewport;
  }

  const loadedViewport = createTabViewport(tab, { deferWeb: false });
  viewport.remove();
  return loadedViewport;
}

function activeWebview() {
  return document.querySelector(`.tab-viewport[data-id="${activeTabId}"] .tab-webview`);
}

function tokenboxLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function tokenboxDateOffset(days) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + Number(days || 0));
  return tokenboxLocalDateKey(date);
}

function tokenboxFilter() {
  const range = elements.tokenboxRange?.value || "7";
  const provider = elements.tokenboxProvider?.value || "all";
  const filter = provider === "all" ? {} : { provider };
  if (range !== "all") {
    const days = Math.max(1, Number(range) || 7);
    filter.from = tokenboxDateOffset(-(days - 1));
    filter.to = tokenboxLocalDateKey();
  }
  return filter;
}

function formatTokenboxNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? new Intl.NumberFormat("en-US").format(number) : "—";
}

function formatTokenboxCost(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const number = Number(raw);
  return Number.isFinite(number) ? `$${number.toFixed(4)}` : raw;
}

function tokenboxTotalTokens(row = {}) {
  if (row.total_tokens !== undefined && row.total_tokens !== null) return row.total_tokens;
  return ["input_tokens", "output_tokens", "cache_write_tokens", "cache_read_tokens"]
    .reduce((total, key) => total + (Number(row[key]) || 0), 0);
}

function tokenboxBillableInputTokens(row = {}) {
  if (row.billable_input_tokens !== undefined && row.billable_input_tokens !== null) {
    return row.billable_input_tokens;
  }
  return ["input_tokens", "cache_write_tokens", "cache_read_tokens"]
    .reduce((total, key) => total + (Number(row[key]) || 0), 0);
}

function tokenboxProviderLabel(provider) {
  if (provider === "codex") return "Codex";
  if (provider === "claude" || provider === "claude_code") return "Claude Code";
  return provider || "未知来源";
}

function setTokenboxStatus(message, state = "") {
  if (!elements.tokenboxStatus) return;
  elements.tokenboxStatus.textContent = message;
  if (state) elements.tokenboxStatus.dataset.state = state;
  else delete elements.tokenboxStatus.dataset.state;
}

function clearTokenboxTables() {
  [elements.tokenboxTotalTokens, elements.tokenboxOfficialCost, elements.tokenboxActualCost, elements.tokenboxRequests, elements.tokenboxModelCount, elements.tokenboxBillableInput, elements.tokenboxUnpricedCount]
    .forEach((element) => { if (element) element.textContent = "—"; });
  if (elements.tokenboxWarningList) elements.tokenboxWarningList.replaceChildren();
  if (elements.tokenboxModelsBody) elements.tokenboxModelsBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="5">暂无数据</td></tr>';
  if (elements.tokenboxDailyBody) elements.tokenboxDailyBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="5">暂无数据</td></tr>';
  if (elements.tokenboxEvidenceBody) elements.tokenboxEvidenceBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="7">选择模型后显示证据</td></tr>';
  if (elements.tokenboxReconciliationBody) elements.tokenboxReconciliationBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="7">暂无对账记录</td></tr>';
}

function renderTokenboxSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    clearTokenboxTables();
    return;
  }
  activeTokenboxSnapshot = snapshot;
  const totals = snapshot.totals || {};
  if (elements.tokenboxTotalTokens) elements.tokenboxTotalTokens.textContent = formatTokenboxNumber(totals.total_tokens);
  if (elements.tokenboxOfficialCost) elements.tokenboxOfficialCost.textContent = formatTokenboxCost(totals.official_cost);
  if (elements.tokenboxActualCost) elements.tokenboxActualCost.textContent = formatTokenboxCost(totals.actual_cost);
  if (elements.tokenboxRequests) elements.tokenboxRequests.textContent = formatTokenboxNumber(totals.requests);
  if (elements.tokenboxModelCount) elements.tokenboxModelCount.textContent = formatTokenboxNumber(totals.model_count);
  if (elements.tokenboxBillableInput) elements.tokenboxBillableInput.textContent = formatTokenboxNumber(
    totals.billable_input_tokens ?? tokenboxBillableInputTokens(totals)
  );
  if (elements.tokenboxUnpricedCount) elements.tokenboxUnpricedCount.textContent = formatTokenboxNumber(totals.unknown_model_count);

  const models = Array.isArray(snapshot.models) ? snapshot.models : [];
  if (elements.tokenboxModelsBody) {
    elements.tokenboxModelsBody.innerHTML = models.length
      ? models.map((row) => {
        const aliases = Array.isArray(row.raw_aliases) ? row.raw_aliases : [];
        const actual = row.actual_cost ? `<br><small>实际 ${escapeHtml(formatTokenboxCost(row.actual_cost))}</small>` : "";
        const provider = row.provider === "Codex" ? "codex" : "claude_code";
        return `<tr>
          <td title="${escapeHtml(aliases.join(", "))}"><button class="tokenbox-model-link" type="button" data-tokenbox-model="${escapeHtml(row.model || "")}" data-tokenbox-provider="${provider}">${escapeHtml(row.model || "未知模型")}</button></td>
          <td>${escapeHtml(tokenboxProviderLabel(row.provider))}</td>
          <td>${formatTokenboxNumber(row.requests)}</td>
          <td>${formatTokenboxNumber(tokenboxTotalTokens(row))}</td>
          <td>${escapeHtml(formatTokenboxCost(row.official_cost))}${actual}</td>
        </tr>`;
      }).join("")
      : '<tr><td class="tokenbox-empty" colspan="5">当前筛选范围暂无模型用量</td></tr>';
    elements.tokenboxModelsBody.querySelectorAll("[data-tokenbox-model]").forEach((button) => {
      button.addEventListener("click", () => {
        void loadTokenboxEvidence(button.dataset.tokenboxModel || "", button.dataset.tokenboxProvider || "");
      });
    });
  }

  const daily = Array.isArray(snapshot.daily) ? snapshot.daily : [];
  if (elements.tokenboxDailyBody) {
    elements.tokenboxDailyBody.innerHTML = daily.length
      ? daily.map((row) => `<tr>
          <td>${escapeHtml(row.date || "—")}</td>
          <td>${formatTokenboxNumber(row.requests)}</td>
          <td>${formatTokenboxNumber(row.input_tokens)}</td>
          <td>${formatTokenboxNumber(row.output_tokens)}</td>
          <td>${formatTokenboxNumber(row.total_tokens)}</td>
        </tr>`).join("")
      : '<tr><td class="tokenbox-empty" colspan="5">当前筛选范围暂无每日用量</td></tr>';
  }

  const warnings = Array.isArray(snapshot.warnings) ? snapshot.warnings : [];
  if (elements.tokenboxWarningList) {
    elements.tokenboxWarningList.innerHTML = warnings
      .filter(Boolean)
      .map((warning) => `<div class="tokenbox-warning">${escapeHtml(warning)}</div>`)
      .join("");
  }
}

function setTokenboxInlineStatus(element, message, state = "") {
  if (!element) return;
  element.textContent = message;
  if (state) element.dataset.state = state;
  else delete element.dataset.state;
}

function downloadTokenboxText(content, filename, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([String(content ?? "")], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename || "tokenbox-export.txt";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function exportTokenboxDashboard(format) {
  const result = await window.workbench.exportTokenboxDashboard({ filter: tokenboxFilter(), format });
  if (!result?.success) throw new Error(result?.error || "TokenBox 看板导出失败");
  downloadTokenboxText(result.content, result.filename || `tokenbox-dashboard.${format}`, format === "json" ? "application/json;charset=utf-8" : "text/csv;charset=utf-8");
  setTokenboxStatus(`已导出当前筛选的 ${format.toUpperCase()} 看板`, "success");
}

function renderTokenboxEvidence(evidence) {
  if (!elements.tokenboxEvidenceBody) return;
  const rows = Array.isArray(evidence) ? evidence : [];
  elements.tokenboxEvidenceBody.innerHTML = rows.length
    ? rows.map((item) => `<tr>
        <td>${escapeHtml(item.timestamp || "—")}</td>
        <td>${escapeHtml(item.model_normalized || item.model_raw || "未知模型")}</td>
        <td>${formatTokenboxNumber(item.total_tokens)}</td>
        <td>${escapeHtml(formatTokenboxCost(item.official_cost))}</td>
        <td>${escapeHtml(formatTokenboxCost(item.actual_cost))}</td>
        <td><code>${escapeHtml(item.event_id || "")}</code></td>
        <td><code>${escapeHtml(item.source_file_hash || "")}</code><br><small>offset ${formatTokenboxNumber(item.source_offset)}</small></td>
      </tr>`).join("")
    : '<tr><td class="tokenbox-empty" colspan="7">当前模型没有事件级证据</td></tr>';
}

async function loadTokenboxEvidence(model, provider) {
  if (!model) return;
  setTokenboxInlineStatus(elements.tokenboxStatus, `正在读取 ${model} 的事件级证据…`, "loading");
  try {
    const result = await window.workbench.getTokenboxEvidence({
      filter: tokenboxFilter(),
      model,
      provider
    });
    if (!result?.success) throw new Error(result?.error || "TokenBox 证据查询失败");
    if (elements.tokenboxEvidenceTitle) elements.tokenboxEvidenceTitle.textContent = `${model} · 事件级证据`;
    renderTokenboxEvidence(result.evidence);
    setTokenboxStatus(`已加载 ${formatTokenboxNumber(result.evidence?.length || 0)} 条 ${model} 证据`, "success");
  } catch (error) {
    setTokenboxStatus(error?.message || String(error), "error");
  }
}

function renderTokenboxAudit(audit) {
  activeTokenboxAudit = audit || null;
  if (!elements.tokenboxAuditSummary) return;
  if (!audit) {
    elements.tokenboxAuditSummary.textContent = "等待源日志审计。";
    return;
  }
  const lines = [
    `结果: ${audit.status || "—"}`,
    `source events: ${formatTokenboxNumber(audit.source_unique_events)} · ledger events: ${formatTokenboxNumber(audit.database_events)}`,
    `event ID: missing ${formatTokenboxNumber(audit.missing_event_ids)} · extra ${formatTokenboxNumber(audit.extra_event_ids)} · field mismatch ${formatTokenboxNumber(audit.field_mismatches)}`,
    `source total: ${formatTokenboxNumber(audit.source_totals?.total_tokens)} · ledger total: ${formatTokenboxNumber(audit.database_totals?.total_tokens)}`,
    `pending bytes: ${formatTokenboxNumber(audit.pending_bytes)} · unstable files: ${formatTokenboxNumber(audit.unstable_files)}`,
    `raw rows: ${formatTokenboxNumber(audit.source_raw_usage_rows)} · duplicate snapshots collapsed: ${formatTokenboxNumber(audit.duplicate_rows_collapsed)}`
  ];
  elements.tokenboxAuditSummary.textContent = lines.join("\n");
}

async function runTokenboxAudit() {
  if (tokenboxOperationLoading) return;
  tokenboxOperationLoading = true;
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, "正在从源日志重新读取并核对 SQLite…", "loading");
  try {
    const result = await window.workbench.getTokenboxAudit(tokenboxFilter());
    if (!result?.success) throw new Error(result?.error || "TokenBox 审计失败");
    renderTokenboxAudit(result.audit);
    setTokenboxInlineStatus(elements.tokenboxAuditStatus, `审计结果：${result.audit?.status || "—"}`, result.audit?.status === "PASS" ? "success" : "warning");
  } catch (error) {
    setTokenboxInlineStatus(elements.tokenboxAuditStatus, error?.message || String(error), "error");
  } finally {
    tokenboxOperationLoading = false;
  }
}

async function backupTokenboxDatabase() {
  const result = await window.workbench.backupTokenboxDatabase();
  if (!result?.success) throw new Error(result?.error || "TokenBox SQLite 备份失败");
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, `已创建 SQLite 备份：${result.backup_path || "已完成"}`, "success");
}

async function rebuildTokenboxLedger() {
  if (tokenboxOperationLoading) return;
  if (!window.confirm("将先备份 SQLite，再从本机 Codex / Claude Code 日志重建派生账本。继续吗？")) return;
  tokenboxOperationLoading = true;
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, "正在备份并重建 TokenBox 账本…", "loading");
  try {
    const result = await window.workbench.rebuildTokenboxLedger();
    if (!result?.success) throw new Error(result?.error || "TokenBox 账本重建失败");
    await refreshTokenbox();
    setTokenboxInlineStatus(elements.tokenboxAuditStatus, `账本已重建，备份：${result.rebuild?.backup_path || "已创建"}`, "success");
  } catch (error) {
    setTokenboxInlineStatus(elements.tokenboxAuditStatus, error?.message || String(error), "error");
  } finally {
    tokenboxOperationLoading = false;
  }
}

async function exportTokenboxAudit(format) {
  const result = await window.workbench.exportTokenboxAudit({ filter: tokenboxFilter(), format });
  if (!result?.success) throw new Error(result?.error || "TokenBox 审计导出失败");
  downloadTokenboxText(result.content, result.filename || `tokenbox-audit.${format}`, format === "json" ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8");
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, `已导出完整 ${format.toUpperCase()} 审计证据`, "success");
}

function renderTokenboxReconciliation(summary) {
  activeTokenboxReconciliation = summary || null;
  if (elements.tokenboxActualCost && summary?.relay_actual_cost !== undefined) {
    elements.tokenboxActualCost.textContent = formatTokenboxCost(summary.relay_actual_cost);
  }
  if (!elements.tokenboxReconciliationBody) return;
  const rows = Array.isArray(summary?.rows) ? summary.rows : [];
  elements.tokenboxReconciliationBody.innerHTML = rows.length
    ? rows.slice(0, 100).map((row) => `<tr>
        <td>${escapeHtml(row.date || "—")}</td>
        <td>${escapeHtml(row.model || "未知模型")}</td>
        <td>${escapeHtml(tokenboxProviderLabel(row.provider))}</td>
        <td>${formatTokenboxNumber(row.local?.total_tokens)}</td>
        <td>${formatTokenboxNumber(row.relay?.total_tokens)}</td>
        <td>${formatTokenboxNumber(row.token_delta?.total_tokens)}</td>
        <td><span class="tokenbox-reconcile-state" data-state="${escapeHtml(row.status || "ATTENTION")}">${escapeHtml(row.status || "ATTENTION")}</span></td>
      </tr>`).join("")
    : '<tr><td class="tokenbox-empty" colspan="7">筛选范围内暂无中转站对账记录</td></tr>';
  const warning = Array.isArray(summary?.warnings) && summary.warnings.length ? ` · ${summary.warnings.join("；")}` : "";
  setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, `对账：${summary?.status || "EMPTY"} · Token 差异 ${formatTokenboxNumber(summary?.token_delta?.total_tokens)}${warning}`, summary?.status === "PASS" ? "success" : "warning");
}

async function refreshTokenboxReconciliation() {
  const result = await window.workbench.getTokenboxReconciliation(tokenboxFilter());
  if (!result?.success) throw new Error(result?.error || "TokenBox 中转站对账查询失败");
  renderTokenboxReconciliation(result.reconciliation);
}

async function importTokenboxRelay() {
  const file = elements.tokenboxRelayFile?.files?.[0];
  if (!file) return;
  if (file.size > 50 * 1024 * 1024) {
    setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, "中转站文件超过 50 MB", "error");
    return;
  }
  setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, `正在导入 ${file.name}…`, "loading");
  try {
    const result = await window.workbench.importTokenboxRelay({ content: await file.text(), sourceName: file.name, format: "auto" });
    if (!result?.success) throw new Error(result?.error || "TokenBox 中转站导入失败");
    await refreshTokenboxReconciliation();
    setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, `已导入 ${formatTokenboxNumber(result.import?.records_imported)} 条记录`, "success");
  } catch (error) {
    setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, error?.message || String(error), "error");
  } finally {
    if (elements.tokenboxRelayFile) elements.tokenboxRelayFile.value = "";
  }
}

async function exportTokenboxReconciliation() {
  const result = await window.workbench.exportTokenboxReconciliation({ filter: tokenboxFilter(), format: "json" });
  if (!result?.success) throw new Error(result?.error || "TokenBox 对账导出失败");
  downloadTokenboxText(result.content, result.filename || "tokenbox-reconciliation.json", "application/json;charset=utf-8");
  setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, "已导出对账证据", "success");
}

async function refreshTokenbox() {
  if (tokenboxLoading) {
    tokenboxRefreshQueued = true;
    return;
  }
  tokenboxLoading = true;
  tokenboxRefreshQueued = false;
  setTokenboxStatus("正在扫描本机日志并刷新账本…", "loading");
  try {
    const status = await window.workbench.getTokenboxStatus();
    if (!status?.available) {
      clearTokenboxTables();
      throw new Error("未找到 tokenbox-bridge.exe，请先构建 TokenBox sidecar");
    }
    const result = await window.workbench.refreshTokenbox(tokenboxFilter());
    if (!result?.success) throw new Error(result?.error || "TokenBox 统计刷新失败");
    renderTokenboxSnapshot(result.dashboard);
    const scan = result.scan || {};
    const dataAsOf = result.dashboard?.data_as_of ? `，数据截至 ${result.dashboard.data_as_of}` : "";
    setTokenboxStatus(`已更新：扫描 ${formatTokenboxNumber(scan.files_scanned)} 个文件，新增 ${formatTokenboxNumber(scan.events_added)} 条事件${dataAsOf}`, "success");
    void refreshTokenboxReconciliation().catch((error) => {
      setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, error?.message || String(error), "error");
    });
  } catch (error) {
    setTokenboxStatus(error?.message || String(error), "error");
  } finally {
    tokenboxLoading = false;
    if (tokenboxRefreshQueued && activeTabId === TOKENBOX_ID) void refreshTokenbox();
  }
}

function renderTokenboxCenter() {
  if (!activeTokenboxSnapshot) {
    clearTokenboxTables();
    void refreshTokenbox();
    return;
  }
  renderTokenboxSnapshot(activeTokenboxSnapshot);
}

function setHomeworkVarianceStatus(message, state = "") {
  if (!elements.homeworkVarianceStatus) return;
  elements.homeworkVarianceStatus.textContent = message;
  elements.homeworkVarianceStatus.dataset.state = state;
}

async function renderHomeworkVarianceCenter() {
  if (!elements.homeworkVarianceFrame || homeworkVarianceLoaded) return;
  if (homeworkVarianceStartPromise) return homeworkVarianceStartPromise;

  setHomeworkVarianceStatus("正在准备本地批阅服务…", "loading");
  if (elements.homeworkVarianceRetry) elements.homeworkVarianceRetry.hidden = true;
  homeworkVarianceStartPromise = (async () => {
    const result = await window.workbench.startHomeworkVariance();
    if (!result?.success || !result.url) {
      throw new Error(result?.error || "作业批阅服务启动失败");
    }
    elements.homeworkVarianceFrame.src = result.url;
    elements.homeworkVarianceFrame.hidden = false;
    if (elements.homeworkVarianceEmpty) elements.homeworkVarianceEmpty.hidden = true;
    homeworkVarianceLoaded = true;
    setHomeworkVarianceStatus("本地批阅服务已就绪，数据保存在工作台用户目录。", "ready");
  })();
  try {
    await homeworkVarianceStartPromise;
  } catch (error) {
    homeworkVarianceLoaded = false;
    if (elements.homeworkVarianceFrame) {
      elements.homeworkVarianceFrame.hidden = true;
      elements.homeworkVarianceFrame.removeAttribute("src");
    }
    if (elements.homeworkVarianceEmpty) elements.homeworkVarianceEmpty.hidden = false;
    setHomeworkVarianceStatus(error?.message || String(error), "error");
    if (elements.homeworkVarianceRetry) elements.homeworkVarianceRetry.hidden = false;
  } finally {
    homeworkVarianceStartPromise = null;
  }
}

function setHomeworkInjectorStatus(message, state = "") {
  if (!elements.homeworkInjectorStatus) return;
  elements.homeworkInjectorStatus.textContent = message;
  elements.homeworkInjectorStatus.dataset.state = state;
}

async function renderHomeworkInjectorCenter() {
  if (!elements.homeworkInjectorFrame || homeworkInjectorLoaded) return;
  if (homeworkInjectorStartPromise) return homeworkInjectorStartPromise;

  setHomeworkInjectorStatus("正在准备本地注入服务…", "loading");
  if (elements.homeworkInjectorRetry) elements.homeworkInjectorRetry.hidden = true;
  homeworkInjectorStartPromise = (async () => {
    const result = await window.workbench.startHomeworkInjector();
    if (!result?.success || !result.url) {
      throw new Error(result?.error || "作业注入服务启动失败");
    }
    elements.homeworkInjectorFrame.src = result.url;
    elements.homeworkInjectorFrame.hidden = false;
    if (elements.homeworkInjectorEmpty) elements.homeworkInjectorEmpty.hidden = true;
    homeworkInjectorLoaded = true;
    setHomeworkInjectorStatus("本地注入服务已就绪，数据保存在工作台用户目录。", "ready");
  })();
  try {
    await homeworkInjectorStartPromise;
  } catch (error) {
    homeworkInjectorLoaded = false;
    if (elements.homeworkInjectorFrame) {
      elements.homeworkInjectorFrame.hidden = true;
      elements.homeworkInjectorFrame.removeAttribute("src");
    }
    if (elements.homeworkInjectorEmpty) elements.homeworkInjectorEmpty.hidden = false;
    setHomeworkInjectorStatus(error?.message || String(error), "error");
    if (elements.homeworkInjectorRetry) elements.homeworkInjectorRetry.hidden = false;
  } finally {
    homeworkInjectorStartPromise = null;
  }
}

function setTrainingStatus(message, state = "") {
  if (!elements.trainingContextStatus) return;
  elements.trainingContextStatus.textContent = message;
  elements.trainingContextStatus.dataset.state = state;
}

function trainingContextUnavailableMessage(context) {
  if (!context?.ok) return context?.error || "无法读取当前网页上下文";
  if (context.isPlatform) {
    return "当前工作台网页标签是教师平台主页，不是具体能力训练任务页。请在工作台网页标签内进入带 trainTaskId 的任务页，再刷新页面上下文；外部 Edge 标签不会自动同步。";
  }
  try {
    if (new URL(String(context.url || "")).hostname.toLowerCase() === "login.zhihuishu.com") {
      return "当前工作台网页标签是教师平台登录页。请先完成登录，然后在工作台网页标签内打开 URL 含 trainTaskId 的能力训练任务页，再刷新页面上下文；外部 Edge 标签不会自动同步。";
    }
  } catch {}
  return "当前工作台活动页不是教师平台训练页。请点击“打开教师平台”，在工作台网页标签内登录并进入带 trainTaskId 的能力训练任务页，再刷新页面上下文；外部 Edge 标签不会自动同步。";
}

function renderTrainingSteps() {
  if (!elements.trainingStepList) return;
  elements.trainingStepList.replaceChildren();
  if (elements.trainingStepCount) elements.trainingStepCount.textContent = `${trainingSteps.length} 步`;
  if (!trainingSteps.length) {
    const empty = document.createElement("div");
    empty.className = "training-empty";
    empty.textContent = trainingContext?.isPro
      ? "Pro 页面不使用普通脚本步骤；点击“连接 Pro”开始实时训练。"
      : trainingContext?.isTraining
      ? "当前接口没有返回可显示的脚本步骤。"
      : "先打开带有 trainTaskId 的能力训练页面，再读取步骤。";
    elements.trainingStepList.append(empty);
    return;
  }

  trainingSteps.forEach((step, index) => {
    const item = document.createElement("div");
    item.className = "training-step-item";

    const order = document.createElement("span");
    order.className = "training-step-order";
    order.textContent = String(index + 1);

    const nameWrap = document.createElement("div");
    nameWrap.style.minWidth = "0";
    const name = document.createElement("div");
    name.className = "training-step-name";
    name.textContent = step.name || "未命名步骤";
    const id = document.createElement("div");
    id.className = "training-step-id";
    id.textContent = step.id;
    nameWrap.append(name, id);

    const type = document.createElement("span");
    type.className = "training-step-type";
    type.textContent = step.type || "STEP";
    item.append(order, nameWrap, type);
    if (trainingContext?.isTraining && !trainingContext.isPro && !["SCRIPT_START", "SCRIPT_END"].includes(step.type)) {
      const debug = document.createElement("button");
      debug.className = "btn btn-ghost btn-sm training-step-debug";
      debug.type = "button";
      debug.dataset.trainingDebugStep = step.id;
      debug.textContent = "调试运行";
      debug.disabled = trainingChatBusy || trainingAutoRunning;
      item.append(debug);
    }
    elements.trainingStepList.append(item);
  });
}

const TRAINING_PROMPT_REFERENCE_MAX_BYTES = 64 * 1024;
const TRAINING_PROMPT_REFERENCE_MAX_FILE_BYTES = 256 * 1024;

function trainingPromptReferenceByteLength(value) {
  const text = String(value ?? "");
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
  return unescape(encodeURIComponent(text)).length;
}

function clipTrainingPromptReference(value) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (trainingPromptReferenceByteLength(text) <= TRAINING_PROMPT_REFERENCE_MAX_BYTES) return text;
  const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
  let clipped = "";
  let bytes = 0;
  for (const character of text) {
    const characterBytes = encoder ? encoder.encode(character).byteLength : unescape(encodeURIComponent(character)).length;
    if (bytes + characterBytes > TRAINING_PROMPT_REFERENCE_MAX_BYTES) break;
    clipped += character;
    bytes += characterBytes;
  }
  return clipped;
}

function readTrainingPromptFile(file) {
  if (typeof file?.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error || new Error("无法读取参考文件"));
    reader.readAsText(file, "UTF-8");
  });
}

function trainingPromptReferenceExtensionAllowed(kind, fileName) {
  const name = String(fileName || "").trim();
  return kind === "report"
    ? /\.(?:md|txt)$/i.test(name)
    : /\.(?:md|txt|doc|docx)$/i.test(name);
}

function setTrainingPromptReference(kind, fileName = "", content = "") {
  const isReport = kind === "report";
  const name = String(fileName || "");
  const value = String(content || "");
  if (isReport) {
    trainingPromptReportFileName = name;
    trainingPromptReportContent = value;
  } else {
    trainingPromptTaskDocFileName = name;
    trainingPromptTaskDocContent = value;
  }
  const nameElement = isReport ? elements.trainingPromptReportName : elements.trainingPromptTaskDocName;
  const clearElement = isReport ? elements.trainingPromptReportClear : elements.trainingPromptTaskDocClear;
  if (nameElement) {
    nameElement.textContent = name
      ? `${name}（${trainingPromptReferenceByteLength(value)} bytes${trainingPromptReferenceByteLength(value) >= TRAINING_PROMPT_REFERENCE_MAX_BYTES ? "，已截断" : ""}）`
      : "未选择文件";
  }
  if (clearElement) clearElement.hidden = !name;
}

function clearTrainingPromptReference(kind) {
  const isReport = kind === "report";
  const input = isReport ? elements.trainingPromptReportFile : elements.trainingPromptTaskDocFile;
  if (input) input.value = "";
  setTrainingPromptReference(kind);
}

async function loadTrainingPromptReference(kind, file) {
  if (!file) {
    clearTrainingPromptReference(kind);
    return { ok: true, empty: true };
  }
  if (!trainingPromptReferenceExtensionAllowed(kind, file.name)
    || Number(file.size) > TRAINING_PROMPT_REFERENCE_MAX_FILE_BYTES) {
    clearTrainingPromptReference(kind);
    const limit = `${Math.round(TRAINING_PROMPT_REFERENCE_MAX_FILE_BYTES / 1024)} KiB`;
    const accepted = kind === "report" ? ".md/.txt" : ".md/.txt/.doc/.docx";
    const error = trainingPromptReferenceExtensionAllowed(kind, file.name)
      ? `Prompt 参考文件不能超过 ${limit}`
      : `Prompt 参考文件只支持 ${accepted}`;
    setTrainingStatus(error, "error");
    return { ok: false, error };
  }
  try {
    const content = clipTrainingPromptReference(await readTrainingPromptFile(file));
    setTrainingPromptReference(kind, file.name || "参考文件", content);
    return { ok: true, fileName: file.name || "参考文件", content };
  } catch (error) {
    clearTrainingPromptReference(kind);
    setTrainingStatus(`读取 Prompt 参考文件失败：${error?.message || String(error)}`, "error");
    return { ok: false, error: error?.message || String(error) };
  }
}

function renderTrainingCards() {
  if (!elements.trainingCardEditor) return;
  elements.trainingCardEditor.replaceChildren();
  if (elements.trainingCardCount) elements.trainingCardCount.textContent = `${trainingCards.length} 张`;
  if (!trainingCards.length) {
    const empty = document.createElement("div");
    empty.className = "training-empty";
    empty.textContent = trainingContext?.isTraining
      ? "当前接口没有返回可编辑的卡片提示词。"
      : "读取训练页面后，可按卡片查看和编辑提示词。";
    elements.trainingCardEditor.append(empty);
  } else {
    trainingCards.forEach((card, index) => {
      const row = document.createElement("article");
      row.className = "training-card-row";
      row.dataset.stepId = card.id;
      const head = document.createElement("div");
      head.className = "training-card-row-head";
      const title = document.createElement("label");
      title.className = "training-card-row-title";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "training-card-select";
      checkbox.dataset.stepId = card.id;
      checkbox.disabled = !card.hasPrompt;
      const titleText = document.createElement("span");
      titleText.textContent = `${index + 1}. ${card.name || "未命名卡片"}`;
      const id = document.createElement("small");
      id.className = "training-card-row-id";
      id.textContent = card.id;
      title.append(checkbox, titleText, id);
      head.append(title);
      const textarea = document.createElement("textarea");
      textarea.className = "training-card-prompt";
      textarea.dataset.stepId = card.id;
      textarea.maxLength = 131072;
      textarea.value = card.prompt || "";
      textarea.placeholder = "该卡片没有提示词，无法提交修改";
      const actions = document.createElement("div");
      actions.className = "training-card-row-actions";
      const hint = document.createElement("small");
      hint.textContent = card.hasPrompt ? "保存前会重新读取平台原卡片并合并 llmPrompt" : "平台未返回 llmPrompt";
      const save = document.createElement("button");
      save.className = "btn btn-ghost btn-sm";
      save.type = "button";
      save.dataset.trainingCardSave = card.id;
      save.textContent = "保存这张卡片";
      save.disabled = !card.hasPrompt;
      actions.append(hint, save);
      row.append(head, textarea, actions);
      elements.trainingCardEditor.append(row);
    });
  }
  const enabled = Boolean(trainingContext?.ok && trainingContext.isTraining && !trainingContext.isPro && trainingCards.length);
  if (elements.trainingPromptAiModify) elements.trainingPromptAiModify.disabled = !enabled || trainingPromptModifyBusy;
  if (elements.trainingPromptHistory) elements.trainingPromptHistory.disabled = !trainingContext?.isTraining;
  if (elements.trainingPromptClearHistory) elements.trainingPromptClearHistory.disabled = !trainingContext?.isTraining;
  if (elements.trainingPromptDownload) elements.trainingPromptDownload.disabled = !trainingCards.some((card) => card.hasPrompt);
  if (elements.trainingPromptDownloadAll) elements.trainingPromptDownloadAll.disabled = !trainingCards.some((card) => card.hasPrompt);
  if (elements.trainingPromptDownloadSelected) elements.trainingPromptDownloadSelected.disabled = !trainingCards.some((card) => card.hasPrompt);
  renderTrainingPromptHistory();
}

async function loadTrainingCards() {
  if (!trainingContext?.ok || !trainingContext.isTraining) {
    trainingCards = [];
    renderTrainingCards();
    return { ok: false, error: "当前没有可用的能力训练上下文" };
  }
  if (elements.trainingCardRefresh) elements.trainingCardRefresh.disabled = true;
  setTrainingStatus("正在读取平台卡片提示词…", "loading");
  try {
    const result = await window.workbench.trainingApiRequest({
      requestId: `training-cards-${++trainingRequestSequence}`,
      endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
      method: "POST",
      body: {
        trainTaskId: trainingContext.trainTaskId,
        courseId: trainingContext.courseId || "",
        trainSubType: "ability"
      }
    });
    if (!result?.ok) {
      trainingCards = [];
      renderTrainingCards();
      setTrainingStatus(result?.error || "读取卡片提示词失败", "error");
      return result || { ok: false, error: "读取卡片提示词失败" };
    }
    trainingCards = getTrainingCardHelpers().normalizeTrainingCardList?.(result.data) || [];
    renderTrainingCards();
    setTrainingStatus(`已读取 ${trainingCards.length} 张可编辑卡片`, "success");
    return { ok: true, cards: trainingCards };
  } finally {
    if (elements.trainingCardRefresh) elements.trainingCardRefresh.disabled = Boolean(trainingContext?.isPro) || !(trainingContext?.ok && trainingContext.isTraining);
  }
}

async function saveTrainingCardPrompt(stepId, prompt, options = {}) {
  const id = String(stepId || "").trim();
  const text = String(prompt || "").trim();
  if (!id || !text) {
    setTrainingStatus("卡片 ID 或提示词不能为空", "error");
    return { ok: false, error: "卡片 ID 或提示词不能为空" };
  }
  if (options.confirm !== false && !window.confirm("确认把这张卡片的提示词写回平台吗？写回后仍建议在平台页面复核。")) {
    return { ok: false, canceled: true };
  }
  const result = await window.workbench.saveTrainingCardPrompt({ stepId: id, prompt: text, confirmed: true }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    setTrainingStatus(result?.error || "保存卡片提示词失败", "error");
    return result || { ok: false, error: "保存卡片提示词失败" };
  }
  const card = trainingCards.find((item) => item.id === id);
  if (card) {
    card.prompt = text;
    card.hasPrompt = true;
  }
  renderTrainingCards();
  setTrainingStatus(`卡片「${card?.name || id}」已写回平台`, "success");
  return result;
}

function selectedTrainingPromptHistoryEntry() {
  return trainingPromptHistoryEntries.find((entry) => entry.id === trainingPromptHistorySelection) || null;
}

function renderTrainingPromptHistory() {
  const select = elements.trainingPromptHistorySelect;
  if (!select) return;
  const entries = Array.isArray(trainingPromptHistoryEntries) ? trainingPromptHistoryEntries : [];
  const selected = entries.find((entry) => entry.id === trainingPromptHistorySelection) || entries[entries.length - 1] || null;
  trainingPromptHistorySelection = selected?.id || "";
  select.replaceChildren();
  for (const entry of [...entries].reverse()) {
    const option = document.createElement("option");
    option.value = entry.id;
    const createdAt = Number(entry.createdAt);
    const timestamp = Number.isFinite(createdAt) ? new Date(createdAt).toLocaleString("zh-CN") : "未记录时间";
    const count = Array.isArray(entry.modifications) ? entry.modifications.length : 0;
    option.textContent = `${timestamp} · ${entry.taskId || "未绑定任务"} · ${count} 张卡片`;
    select.append(option);
  }
  select.value = trainingPromptHistorySelection;
  select.hidden = entries.length === 0;
  const currentTaskId = String(trainingContext?.trainTaskId || "");
  const canManage = Boolean(trainingContext?.ok && trainingContext.isTraining && !trainingContext.isPro);
  const rollbackList = selected ? (getTrainingCardHelpers().buildPromptRollbackList?.(selected) || []) : [];
  if (elements.trainingPromptHistoryRollback) {
    elements.trainingPromptHistoryRollback.disabled = !canManage
      || !selected
      || !currentTaskId
      || String(selected.taskId || "") !== currentTaskId
      || rollbackList.length === 0;
  }
  if (elements.trainingPromptHistoryDelete) elements.trainingPromptHistoryDelete.disabled = !selected;
}

function renderTrainingPromptPreview() {
  if (!elements.trainingPromptPreview) return;
  elements.trainingPromptPreview.replaceChildren();
  const modifications = Array.isArray(trainingPromptModifications) ? trainingPromptModifications : [];
  if (!modifications.length) {
    elements.trainingPromptPreview.hidden = true;
    return;
  }
  elements.trainingPromptPreview.hidden = false;
  const heading = document.createElement("div");
  heading.className = "training-prompt-tool-actions";
  const label = document.createElement("strong");
  label.textContent = `修改预览（${modifications.length} 张）`;
  const applyAll = document.createElement("button");
  applyAll.className = "btn btn-teal btn-sm";
  applyAll.type = "button";
  applyAll.dataset.trainingPromptApplyAll = "true";
  applyAll.textContent = "确认应用全部";
  heading.append(label, applyAll);
  elements.trainingPromptPreview.append(heading);
  modifications.forEach((modification) => {
    const row = document.createElement("article");
    row.className = "training-prompt-preview-row";
    const title = document.createElement("strong");
    title.textContent = `${modification.stepName || modification.stepId}`;
    const summary = document.createElement("small");
    summary.textContent = modification.modificationSummary || "模型未提供修改摘要";
    const prompt = document.createElement("pre");
    prompt.textContent = modification.modifiedPrompt;
    const apply = document.createElement("button");
    apply.className = "btn btn-ghost btn-sm";
    apply.type = "button";
    apply.dataset.trainingPromptApply = modification.stepId;
    apply.textContent = "确认应用这张卡片";
    row.append(title, summary, prompt, apply);
    elements.trainingPromptPreview.append(row);
  });
}

async function modifyTrainingPromptsWithAi() {
  if (trainingPromptModifyBusy) {
    return;
  }
  const selectedCards = [...document.querySelectorAll(".training-card-select:checked")].map((checkbox) => {
    const row = checkbox.closest(".training-card-row");
    const id = checkbox.dataset.stepId || "";
    return {
      stepId: id,
      stepName: trainingCards.find((card) => card.id === id)?.name || id,
      currentPrompt: row?.querySelector(".training-card-prompt")?.value || ""
    };
  });
  if (!selectedCards.length) {
    setTrainingStatus("请先勾选至少一张有提示词的卡片", "error");
    return;
  }
  trainingPromptModifyBusy = true;
  if (elements.trainingPromptAiModify) {
    elements.trainingPromptAiModify.disabled = true;
    elements.trainingPromptAiModify.textContent = "生成中…";
  }
  try {
    const result = await window.workbench.modifyTrainingPrompts({
      requestId: `training-prompt-${++trainingRequestSequence}`,
      modelId: elements.trainingPromptModel?.value || "",
      userInput: elements.trainingPromptFeedback?.value || "",
      reportContent: trainingPromptReportContent,
      taskDocContent: trainingPromptTaskDocContent,
      selectedCards
    });
    if (!result?.ok) {
      setTrainingStatus(result?.error || "生成 Prompt 修改失败", "error");
      return;
    }
    trainingPromptModifications = result.modifications || [];
    renderTrainingPromptPreview();
    await window.workbench.saveTrainingPromptHistory({
      taskId: trainingContext?.trainTaskId || "",
      feedback: elements.trainingPromptFeedback?.value || "",
      modifications: trainingPromptModifications
    }).catch(() => {});
    setTrainingStatus(`已生成 ${trainingPromptModifications.length} 张卡片的修改预览，请确认后写回`, "success");
  } catch (error) {
    setTrainingStatus(error?.message || String(error), "error");
  } finally {
    trainingPromptModifyBusy = false;
    renderTrainingCards();
    if (elements.trainingPromptAiModify) elements.trainingPromptAiModify.textContent = "AI 生成修改预览";
  }
}

async function applyTrainingPromptModification(modification) {
  if (!modification) return;
  await saveTrainingCardPrompt(modification.stepId, modification.modifiedPrompt);
}

async function showTrainingPromptHistory() {
  const result = await window.workbench.getTrainingPromptHistory().catch(() => ({ ok: false }));
  if (!result?.ok) {
    setTrainingStatus("读取 Prompt 修改历史失败", "error");
    return;
  }
  const entries = Array.isArray(result.entries) ? result.entries : [];
  trainingPromptHistoryEntries = entries;
  if (!entries.length) {
    trainingPromptHistorySelection = "";
    trainingPromptModifications = [];
    renderTrainingPromptHistory();
    renderTrainingPromptPreview();
    setTrainingStatus("暂无 Prompt 修改历史", "success");
    return;
  }
  trainingPromptHistorySelection = entries[entries.length - 1].id || "";
  trainingPromptModifications = selectedTrainingPromptHistoryEntry()?.modifications || [];
  renderTrainingPromptHistory();
  renderTrainingPromptPreview();
  setTrainingStatus(`已加载最近一次 Prompt 修改历史（共 ${entries.length} 条），包含 ${trainingPromptModifications.length} 张卡片`, "success");
}

async function clearTrainingPromptHistory() {
  if (!window.confirm("确认清空本机保存的 Prompt 修改历史吗？")) return;
  const result = await window.workbench.clearTrainingPromptHistory().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    setTrainingStatus(result?.error || "清空 Prompt 历史失败", "error");
    return;
  }
  trainingPromptModifications = [];
  trainingPromptHistoryEntries = [];
  trainingPromptHistorySelection = "";
  renderTrainingPromptHistory();
  renderTrainingPromptPreview();
  setTrainingStatus("Prompt 修改历史已清空", "success");
}

async function deleteTrainingPromptHistoryEntry() {
  const entry = selectedTrainingPromptHistoryEntry();
  if (!entry) return;
  if (!window.confirm("确认删除选中的 Prompt 修改历史吗？")) return;
  const result = await window.workbench.deleteTrainingPromptHistory(entry.id).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    setTrainingStatus(result?.error || "删除 Prompt 修改历史失败", "error");
    return;
  }
  trainingPromptHistoryEntries = Array.isArray(result.entries) ? result.entries : [];
  trainingPromptHistorySelection = trainingPromptHistoryEntries[trainingPromptHistoryEntries.length - 1]?.id || "";
  trainingPromptModifications = selectedTrainingPromptHistoryEntry()?.modifications || [];
  renderTrainingPromptHistory();
  renderTrainingPromptPreview();
  setTrainingStatus("已删除选中的 Prompt 修改历史", "success");
}

async function rollbackTrainingPromptHistory() {
  const entry = selectedTrainingPromptHistoryEntry();
  const currentTaskId = String(trainingContext?.trainTaskId || "");
  if (!entry || !currentTaskId || String(entry.taskId || "") !== currentTaskId) {
    setTrainingStatus("只能恢复当前训练任务的 Prompt 历史", "error");
    return;
  }
  const rollbackList = getTrainingCardHelpers().buildPromptRollbackList?.(entry) || [];
  if (!rollbackList.length) {
    setTrainingStatus("选中的历史没有可恢复的原始 Prompt", "error");
    return;
  }
  if (!window.confirm(`确认恢复这次历史中的 ${rollbackList.length} 张卡片 Prompt 吗？`)) return;
  if (elements.trainingPromptHistoryRollback) elements.trainingPromptHistoryRollback.disabled = true;
  const failures = [];
  try {
    for (const item of rollbackList) {
      const result = await saveTrainingCardPrompt(item.stepId, item.originalPrompt, { confirm: false });
      if (!result?.ok) failures.push(`${item.stepName || item.stepId}: ${result?.error || "写回失败"}`);
    }
    const refreshed = await loadTrainingCards();
    if (!refreshed?.ok) failures.push(refreshed?.error || "刷新卡片失败");
    trainingPromptModifications = [];
    renderTrainingPromptPreview();
    if (failures.length) {
      setTrainingStatus(`Prompt 历史已部分恢复：${failures.join("；")}`, "error");
    } else {
      setTrainingStatus(`已恢复历史中的 ${rollbackList.length} 张卡片 Prompt`, "success");
    }
  } finally {
    renderTrainingPromptHistory();
  }
}

function setTrainingInjectionStatus(message, state = "") {
  if (!elements.trainingInjectionSourceStatus) return;
  elements.trainingInjectionSourceStatus.textContent = message;
  elements.trainingInjectionSourceStatus.dataset.state = state;
}

function renderTrainingInjectionPreview() {
  if (!elements.trainingInjectionPreview) return;
  elements.trainingInjectionPreview.replaceChildren();
  const preview = trainingInjectionPreview;
  if (!preview?.ok) {
    elements.trainingInjectionPreview.hidden = true;
    return;
  }
  elements.trainingInjectionPreview.hidden = false;
  const summary = document.createElement("div");
  summary.className = "training-injection-summary";
  summary.textContent = `预览：${preview.summary.nodeCount} 个节点、${preview.summary.flowCount} 条连线、${preview.summary.evaluationCount} 个评价项；任务：${preview.taskName || "未命名"}`;
  const warning = document.createElement("small");
  warning.textContent = preview.warnings?.[0] || "尚未写入平台";
  const list = document.createElement("ul");
  list.className = "training-injection-step-list";
  for (const step of preview.steps || []) {
    const item = document.createElement("li");
    item.textContent = `${step.stageNum || ""} · ${step.name || step.id}`;
    list.append(item);
  }
  elements.trainingInjectionPreview.append(summary, warning, list);
  if (elements.trainingInjectionApply) elements.trainingInjectionApply.disabled = false;
}

async function loadTrainingInjectionSource() {
  const result = await window.workbench.readTrainingCardsDocument?.().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    trainingInjectionSource = "";
    trainingInjectionPreview = null;
    renderTrainingInjectionPreview();
    setTrainingInjectionStatus(result?.error || "读取 cards.md 失败", "error");
    return result || { ok: false, error: "读取 cards.md 失败" };
  }
  trainingInjectionSource = String(result.text || "");
  trainingInjectionPreview = null;
  renderTrainingInjectionPreview();
  setTrainingInjectionStatus(`已载入 ${result.path ? result.path.split(/[\\/]/).pop() : "cards.md"}，等待预览`, "success");
  return { ok: true, text: trainingInjectionSource };
}

async function loadTrainingScriptHistory() {
  const result = await window.workbench.getCardsHistory?.().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    setTrainingInjectionStatus(result?.error || "读取剧本历史失败", "error");
    return result || { ok: false, error: "读取剧本历史失败" };
  }
  trainingScriptHistory = Array.isArray(result.entries) ? result.entries : [];
  const select = elements.trainingScriptHistorySelect;
  if (select) {
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = trainingScriptHistory.length ? "选择一条生成历史…" : "暂无生成历史";
    select.append(placeholder);
    for (const entry of [...trainingScriptHistory].reverse()) {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = `${new Date(entry.createdAt).toLocaleString("zh-CN")} · ${entry.sourceName || "剧本"}`;
      select.append(option);
    }
    select.hidden = !trainingScriptHistory.length;
  }
  setTrainingInjectionStatus(`已有 ${trainingScriptHistory.length} 条剧本生成历史`, "success");
  return result;
}

async function loadTrainingScriptHistoryEntry(historyId) {
  const result = await window.workbench.loadCardsHistory?.(historyId).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    setTrainingInjectionStatus(result?.error || "读取剧本历史失败", "error");
    return result || { ok: false, error: "读取剧本历史失败" };
  }
  trainingInjectionSource = String(result.entry?.content || "");
  trainingInjectionPreview = null;
  renderTrainingInjectionPreview();
  setTrainingInjectionStatus(`已载入历史剧本：${result.entry?.sourceName || "剧本"}，等待预览`, "success");
  return result;
}

async function readTrainingCardConfig() {
  try {
    const prefs = await window.workbench.getWorkbenchPrefs();
    return window.trainingInjectionHelpers?.normalizeCardConfig?.(prefs?.trainingCardConfig) || prefs?.trainingCardConfig || {};
  } catch {
    return {};
  }
}

function promptExportCards(selectedOnly = false) {
  const selectedIds = new Set([...document.querySelectorAll(".training-card-select:checked")]
    .map((checkbox) => checkbox.dataset.stepId)
    .filter(Boolean));
  return trainingCards
    .filter((card) => card.hasPrompt && (!selectedOnly || selectedIds.has(card.id)))
    .map((card) => ({ stepId: card.id, stepName: card.name || card.id, prompt: card.prompt }));
}

async function exportTrainingPromptFiles(selectedOnly = false) {
  const cards = promptExportCards(selectedOnly);
  if (!cards.length) {
    setTrainingStatus(selectedOnly ? "请先勾选至少一张有提示词的卡片" : "当前没有可导出的卡片 Prompt", "error");
    return { ok: false, error: "没有可导出的卡片 Prompt" };
  }
  if (!window.workbench?.exportTrainingPrompts) {
    setTrainingStatus("当前版本不支持独立 TXT 导出", "error");
    return { ok: false, error: "当前版本不支持独立 TXT 导出" };
  }
  if (elements.trainingPromptDownloadStatus) elements.trainingPromptDownloadStatus.textContent = "正在准备导出目录…";
  const result = await window.workbench.exportTrainingPrompts({
    subdirectory: elements.trainingPromptDownloadPath?.value || "",
    cards
  }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (result?.cancelled) {
    if (elements.trainingPromptDownloadStatus) elements.trainingPromptDownloadStatus.textContent = "已取消导出";
    return result;
  }
  if (!result?.ok) {
    const message = result?.error || "Prompt 独立 TXT 导出失败";
    if (elements.trainingPromptDownloadStatus) elements.trainingPromptDownloadStatus.textContent = message;
    setTrainingStatus(message, "error");
    return result;
  }
  const message = `已导出 ${result.successCount || 0} 个独立 Prompt TXT${result.failures?.length ? `，失败 ${result.failures.length} 个` : ""}`;
  if (elements.trainingPromptDownloadStatus) elements.trainingPromptDownloadStatus.textContent = message;
  setTrainingStatus(message, result.failures?.length ? "error" : "success");
  return result;
}

function downloadTrainingPrompts() {
  const cards = trainingCards.filter((card) => card.hasPrompt);
  if (!cards.length) return;
  const content = cards.map((card, index) => `# ${index + 1}. ${card.name || card.id}\n\n<!-- stepId: ${card.id} -->\n\n${card.prompt}`).join("\n\n---\n\n");
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `training-prompts-${trainingContext?.trainTaskId || "export"}.md`;
  link.click();
  URL.revokeObjectURL(url);
  setTrainingStatus(`已导出 ${cards.length} 张卡片 Prompt`, "success");
}

async function testTrainingPromptModel() {
  const modelId = elements.trainingPromptModel?.value || "";
  if (!modelId || !window.workbench?.aiTestModel) return;
  if (elements.trainingPromptModelTest) elements.trainingPromptModelTest.disabled = true;
  if (elements.trainingPromptModelStatus) elements.trainingPromptModelStatus.textContent = `正在测试 ${modelId} …`;
  try {
    const result = await window.workbench.aiTestModel(modelId);
    if (elements.trainingPromptModelStatus) {
      elements.trainingPromptModelStatus.textContent = result?.ok
        ? `✓ ${modelId} 连接正常（${result.latencyMs}ms）`
        : `✗ ${modelId} 测试失败：${result?.error || "未知错误"}`;
    }
  } catch (error) {
    if (elements.trainingPromptModelStatus) elements.trainingPromptModelStatus.textContent = `✗ 测试调用失败：${error?.message || String(error)}`;
  } finally {
    if (elements.trainingPromptModelTest) elements.trainingPromptModelTest.disabled = false;
  }
}

async function previewTrainingInjection() {
  if (!trainingInjectionSource) {
    const loaded = await loadTrainingInjectionSource();
    if (!loaded?.ok) return loaded;
  }
  if (elements.trainingInjectionPreview) elements.trainingInjectionPreview.hidden = true;
  if (elements.trainingInjectionPreview) elements.trainingInjectionPreview.textContent = "正在读取平台节点并生成 dry-run…";
  if (elements.trainingInjectionPreview) elements.trainingInjectionPreview.hidden = false;
  const result = await window.workbench.previewTrainingInjection({ cardsMarkdown: trainingInjectionSource, cardConfig: await readTrainingCardConfig() }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    trainingInjectionPreview = null;
    renderTrainingInjectionPreview();
    setTrainingInjectionStatus(result?.error || "生成注入预览失败", "error");
    return result || { ok: false, error: "生成注入预览失败" };
  }
  trainingInjectionPreview = result;
  renderTrainingInjectionPreview();
  setTrainingInjectionStatus("dry-run 已完成；确认后才会写入平台", "success");
  return result;
}

async function applyTrainingInjection() {
  if (!trainingInjectionSource) {
    const loaded = await loadTrainingInjectionSource();
    if (!loaded?.ok) return loaded;
  }
  if (!trainingInjectionPreview?.ok) {
    const preview = await previewTrainingInjection();
    if (!preview?.ok) return preview;
  }
  if (!window.confirm("确认把 cards.md 注入当前能力训练任务吗？平台写入不能由工作台自动回滚，请先核对 dry-run 预览。")) return { ok: false, cancelled: true };
  if (elements.trainingInjectionApply) {
    elements.trainingInjectionApply.disabled = true;
    elements.trainingInjectionApply.textContent = "写入中…";
  }
  try {
    const result = await window.workbench.applyTrainingInjection({ cardsMarkdown: trainingInjectionSource, cardConfig: await readTrainingCardConfig(), confirmed: true }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
    if (!result?.ok) {
      setTrainingInjectionStatus(result?.partial ? `平台已部分写入：${result.error}` : (result?.error || "平台注入失败"), "error");
      return result || { ok: false, error: "平台注入失败" };
    }
    trainingInjectedSteps = Array.isArray(result.steps) ? result.steps : [];
    setTrainingInjectionStatus(`平台写入完成：${result.summary.nodeCount} 个节点、${result.summary.flowCount} 条连线、${result.summary.evaluationCount} 个评价项`, "success");
    if (elements.trainingBackgroundGenerate) elements.trainingBackgroundGenerate.disabled = !trainingInjectedSteps.length;
    return result;
  } finally {
    if (elements.trainingInjectionApply) {
      elements.trainingInjectionApply.disabled = !trainingInjectionPreview?.ok;
      elements.trainingInjectionApply.textContent = "确认写入平台";
    }
  }
}

async function loadTrainingPlatformConfig() {
  const result = await window.workbench.getTrainingPlatformConfig?.().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    setTrainingInjectionStatus(result?.error || "读取平台配置失败", "error");
    return result || { ok: false, error: "读取平台配置失败" };
  }
  const ids = [result.startNodeId && `开始 ${result.startNodeId}`, result.endNodeId && `结束 ${result.endNodeId}`].filter(Boolean).join("；");
  setTrainingInjectionStatus(`平台配置：${result.taskName || result.trainTaskId}${ids ? `（${ids}）` : ""}`, "success");
  return result;
}

async function generateTrainingBackgrounds() {
  if (!trainingInjectedSteps.length) {
    setTrainingInjectionStatus("请先完成平台节点注入", "error");
    return;
  }
  if (!window.confirm(`确认为 ${trainingInjectedSteps.length} 个已注入节点生成 AI 背景图并写回平台吗？`)) return;
  if (elements.trainingBackgroundGenerate) {
    elements.trainingBackgroundGenerate.disabled = true;
    elements.trainingBackgroundGenerate.textContent = "生成中…";
  }
  try {
    const result = await window.workbench.generateTrainingBackgrounds({
      steps: trainingInjectedSteps,
      trainName: trainingInjectionPreview?.taskName || "训练任务",
      trainDescription: trainingInjectionPreview?.taskDescription || "",
      confirmed: true
    }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
    if (!result?.ok) {
      setTrainingInjectionStatus(result?.error || `背景图部分失败（成功 ${result?.okCount || 0}/${result?.total || 0}）`, "error");
      return result;
    }
    setTrainingInjectionStatus(`背景图已生成并写回：${result.okCount}/${result.total}`, "success");
    return result;
  } finally {
    if (elements.trainingBackgroundGenerate) {
      elements.trainingBackgroundGenerate.disabled = !trainingInjectedSteps.length;
      elements.trainingBackgroundGenerate.textContent = "生成 AI 背景图";
    }
  }
}

function getTrainingAgentHelpers() {
  return window.trainingAgentHelpers || {};
}

function getTrainingLlmHelpers() {
  return window.trainingLlmHelpers || {};
}

function getTrainingCardHelpers() {
  return window.trainingCardHelpers || {};
}

function defaultTrainingSession(taskId = "") {
  return getTrainingAgentHelpers().defaultTrainingSession?.(taskId) || {
    taskId: String(taskId || ""),
    sessionId: "",
    currentStepId: "",
    workflowState: "IDLE",
    dialogueRound: 0,
    messages: [],
    updatedAt: Date.now()
  };
}

function readTrainingSession(taskId) {
  const fallback = defaultTrainingSession(taskId);
  try {
    const raw = JSON.parse(localStorage.getItem(trainingSessionStorageKey) || "null");
    const normalized = getTrainingAgentHelpers().normalizeTrainingSession?.(raw, taskId) || fallback;
    return normalized.taskId === taskId ? normalized : fallback;
  } catch {
    return fallback;
  }
}

function persistTrainingSession() {
  if (!trainingSession) return;
  try {
    localStorage.setItem(trainingSessionStorageKey, JSON.stringify(trainingSession));
  } catch (error) {
    console.warn("训练会话保存失败:", error);
  }
}

function readTrainingSessionHistory() {
  try {
    return getTrainingAgentHelpers().normalizeTrainingSessionHistory?.(
      JSON.parse(localStorage.getItem(trainingSessionHistoryStorageKey) || "[]")
    ) || [];
  } catch {
    return [];
  }
}

function sortedTrainingSessionHistory(entries = trainingSessionHistoryEntries) {
  return [...(Array.isArray(entries) ? entries : [])]
    .sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0));
}

function selectedTrainingSessionHistory() {
  return trainingSessionHistoryEntries.find((entry) => entry.sessionId === trainingSessionHistorySelection) || null;
}

function setTrainingSessionHistoryStatus(message = "", state = "") {
  if (!elements.trainingSessionHistoryStatus) return;
  elements.trainingSessionHistoryStatus.textContent = message;
  elements.trainingSessionHistoryStatus.dataset.state = state;
}

function trainingSessionRoleLabel(role) {
  return role === "assistant" ? "训练助手" : role === "user" ? "我" : "系统";
}

function trainingSessionStepLabel(session, message) {
  return message?.stepName || session?.stepNameMapping?.[message?.stepId] || message?.stepId || "未标注步骤";
}

function renderTrainingSessionHistoryList() {
  const list = elements.trainingSessionHistoryList;
  if (!list) return;
  list.replaceChildren();
  const entries = sortedTrainingSessionHistory();
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "training-empty";
    empty.textContent = "暂无历史记录";
    list.append(empty);
    return;
  }
  for (const entry of entries) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "training-session-history-item";
    button.dataset.sessionId = entry.sessionId;
    button.dataset.active = String(entry.sessionId === trainingSessionHistorySelection);
    const title = document.createElement("strong");
    title.textContent = getTrainingAgentHelpers().trainingSessionDisplayName?.(entry)
      || entry.taskName || entry.taskId || entry.sessionId || "未命名训练会话";
    const time = document.createElement("small");
    time.textContent = `${new Date(entry.updatedAt || Date.now()).toLocaleString("zh-CN")} · ${entry.messages.length} 条消息`;
    button.append(title, time);
    button.addEventListener("click", () => {
      trainingSessionHistorySelection = entry.sessionId;
      trainingSessionHistoryExpandedIndex = -1;
      trainingSessionHistoryEditing = false;
      renderTrainingSessionHistory();
    });
    list.append(button);
  }
}

function renderTrainingSessionHistoryDetail() {
  const selected = selectedTrainingSessionHistory();
  const actionButtons = [
    elements.trainingSessionHistoryRename,
    elements.trainingSessionHistoryRestore,
    elements.trainingSessionHistoryExportTxt,
    elements.trainingSessionHistoryExportDocx,
    elements.trainingSessionHistoryDelete
  ];
  actionButtons.forEach((button) => {
    if (button) button.disabled = !selected;
  });
  if (elements.trainingSessionHistoryRename) {
    elements.trainingSessionHistoryRename.disabled = !selected || trainingSessionHistoryEditing;
  }
  if (elements.trainingSessionHistoryRenameForm) {
    elements.trainingSessionHistoryRenameForm.hidden = !selected || !trainingSessionHistoryEditing;
  }
  if (elements.trainingSessionHistoryNameInput && selected && !trainingSessionHistoryEditing) {
    elements.trainingSessionHistoryNameInput.value = selected.taskName || "";
  }
  if (elements.trainingSessionHistoryTitle) {
    elements.trainingSessionHistoryTitle.textContent = selected
      ? (getTrainingAgentHelpers().trainingSessionDisplayName?.(selected) || selected.taskId || selected.sessionId)
      : "未选择日志";
  }
  if (elements.trainingSessionHistoryMeta) {
    elements.trainingSessionHistoryMeta.textContent = selected
      ? `创建于 ${new Date(selected.updatedAt || Date.now()).toLocaleString("zh-CN")} · ${selected.taskId || "无 taskId"}`
      : "";
  }
  const detail = elements.trainingSessionHistoryDetail;
  if (!detail) return;
  detail.replaceChildren();
  if (!selected) {
    const empty = document.createElement("div");
    empty.className = "training-empty";
    empty.textContent = "请选择一条日志记录查看详情。";
    detail.append(empty);
    return;
  }
  const summary = document.createElement("div");
  summary.className = "training-session-history-summary";
  summary.textContent = `会话 ID：${selected.sessionId || "—"} · 状态：${selected.workflowState || "IDLE"} · 共 ${selected.messages.length} 条消息`;
  detail.append(summary);
  const start = Math.max(0, selected.messages.length - 6);
  selected.messages.slice(start).forEach((message, offset) => {
    const index = start + offset;
    const article = document.createElement("article");
    article.className = "training-session-history-message";
    const toggle = document.createElement("button");
    toggle.type = "button";
    const label = document.createElement("span");
    label.textContent = `${trainingSessionRoleLabel(message.role)} · ${trainingSessionStepLabel(selected, message)}`;
    const time = document.createElement("small");
    time.textContent = `${new Date(message.timestamp || Date.now()).toLocaleString("zh-CN")} ${trainingSessionHistoryExpandedIndex === index ? "收起" : "展开"}`;
    toggle.append(label, time);
    toggle.addEventListener("click", () => {
      trainingSessionHistoryExpandedIndex = trainingSessionHistoryExpandedIndex === index ? -1 : index;
      renderTrainingSessionHistoryDetail();
    });
    article.append(toggle);
    if (trainingSessionHistoryExpandedIndex === index) {
      const body = document.createElement("pre");
      body.textContent = message.content;
      article.append(body);
    }
    detail.append(article);
  });
}

function renderTrainingSessionHistory() {
  renderTrainingSessionHistoryList();
  renderTrainingSessionHistoryDetail();
  if (elements.trainingSessionHistoryClear) elements.trainingSessionHistoryClear.disabled = !trainingSessionHistoryEntries.length;
}

function saveTrainingSessionHistory(entries) {
  const normalized = getTrainingAgentHelpers().normalizeTrainingSessionHistory?.(entries) || [];
  trainingSessionHistoryEntries = normalized;
  try {
    localStorage.setItem(trainingSessionHistoryStorageKey, JSON.stringify(normalized));
    return normalized;
  } catch (error) {
    console.warn("训练历史保存失败:", error);
    setTrainingSessionHistoryStatus(`训练历史保存失败：${error?.message || String(error)}`, "error");
    return normalized;
  }
}

function rememberTrainingSession(session = trainingSession) {
  if (!session?.taskId || !session.messages?.length) return;
  try {
    const history = readTrainingSessionHistory();
    const next = getTrainingAgentHelpers().upsertTrainingSessionHistory?.(history, session)
      || [...history.filter((entry) => entry.sessionId !== session.sessionId), session];
    saveTrainingSessionHistory(next);
  } catch (error) {
    console.warn("训练历史保存失败:", error);
  }
}

function loadLatestTrainingSessionHistory() {
  const latest = readTrainingSessionHistory().at(-1);
  if (!latest) {
    setTrainingStatus("暂无可恢复的历史训练日志", "success");
    return;
  }
  trainingSession = latest;
  persistTrainingSession();
  renderTrainingChat();
  setTrainingStatus(`已恢复历史日志：${latest.sessionId || latest.taskId}`, "success");
}

function exportTrainingSessionLog(session = trainingSession) {
  if (!session?.messages?.length) return false;
  const helpers = getTrainingAgentHelpers();
  const content = helpers.trainingLogText?.(session) || session.messages.map((message) => `${message.role}: ${message.content}`).join("\n");
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  const displayName = helpers.trainingSessionDisplayName?.(session) || session.taskId || "session";
  link.download = `training-${String(displayName).replace(/[^\w\u4e00-\u9fff-]+/g, "_")}.txt`;
  link.click();
  URL.revokeObjectURL(url);
  setTrainingSessionHistoryStatus("训练日志已导出为 TXT", "success");
  setTrainingStatus("训练日志已导出为 TXT", "success");
  return true;
}

async function exportTrainingSessionDocx(session = selectedTrainingSessionHistory()) {
  if (!session?.messages?.length || !window.workbench?.exportTrainingSessionDocx) return;
  const result = await window.workbench.exportTrainingSessionDocx(session).catch((error) => ({
    ok: false,
    error: error?.message || String(error)
  }));
  if (result?.cancelled) return;
  if (!result?.ok) {
    setTrainingSessionHistoryStatus(result?.error || "训练日志 DOCX 导出失败", "error");
    return;
  }
  setTrainingSessionHistoryStatus("训练日志已导出为 DOCX", "success");
  setTrainingStatus("训练日志已导出为 DOCX", "success");
}

function openTrainingSessionHistory() {
  rememberTrainingSession(trainingSession);
  trainingSessionHistoryEntries = readTrainingSessionHistory();
  const latest = sortedTrainingSessionHistory()[0];
  trainingSessionHistorySelection = latest?.sessionId || "";
  trainingSessionHistoryExpandedIndex = -1;
  renderTrainingSessionHistory();
  setTrainingSessionHistoryStatus(trainingSessionHistoryEntries.length ? "已加载本机历史日志" : "暂无可恢复的历史训练日志", "success");
  elements.trainingSessionHistoryDialog?.showModal();
}

function closeTrainingSessionHistory() {
  elements.trainingSessionHistoryDialog?.close();
}

function beginRenameSelectedTrainingSession() {
  const selected = selectedTrainingSessionHistory();
  if (!selected) return;
  trainingSessionHistoryEditing = true;
  if (elements.trainingSessionHistoryNameInput) {
    elements.trainingSessionHistoryNameInput.value = selected.taskName || "";
  }
  renderTrainingSessionHistoryDetail();
  elements.trainingSessionHistoryNameInput?.focus();
}

function commitRenameSelectedTrainingSession() {
  const selected = selectedTrainingSessionHistory();
  if (!selected) return;
  const nextName = elements.trainingSessionHistoryNameInput?.value || "";
  const entries = getTrainingAgentHelpers().updateTrainingSessionHistoryEntry?.(
    trainingSessionHistoryEntries,
    selected.sessionId,
    { taskName: nextName }
  ) || trainingSessionHistoryEntries;
  saveTrainingSessionHistory(entries);
  if (trainingSession?.sessionId === selected.sessionId) {
    trainingSession = getTrainingAgentHelpers().normalizeTrainingSession?.({ ...trainingSession, taskName: nextName }, trainingSession.taskId) || trainingSession;
    persistTrainingSession();
  }
  trainingSessionHistoryEditing = false;
  renderTrainingSessionHistory();
  setTrainingSessionHistoryStatus("训练历史名称已更新", "success");
}

function cancelRenameSelectedTrainingSession() {
  trainingSessionHistoryEditing = false;
  renderTrainingSessionHistoryDetail();
}

function deleteSelectedTrainingSession() {
  const selected = selectedTrainingSessionHistory();
  if (!selected) return;
  if (!window.confirm("确认删除选中的训练历史吗？")) return;
  const entries = getTrainingAgentHelpers().removeTrainingSessionHistoryEntry?.(
    trainingSessionHistoryEntries,
    selected.sessionId
  ) || trainingSessionHistoryEntries.filter((entry) => entry.sessionId !== selected.sessionId);
  saveTrainingSessionHistory(entries);
  trainingSessionHistorySelection = sortedTrainingSessionHistory(entries)[0]?.sessionId || "";
  trainingSessionHistoryExpandedIndex = -1;
  renderTrainingSessionHistory();
  setTrainingSessionHistoryStatus("已删除选中的训练历史", "success");
}

function clearTrainingSessionHistory() {
  if (!trainingSessionHistoryEntries.length) return;
  if (!window.confirm("确认清空全部训练历史吗？此操作不可撤销。")) return;
  saveTrainingSessionHistory([]);
  trainingSessionHistorySelection = "";
  trainingSessionHistoryExpandedIndex = -1;
  renderTrainingSessionHistory();
  setTrainingSessionHistoryStatus("训练历史已清空", "success");
}

function restoreSelectedTrainingSession() {
  const selected = selectedTrainingSessionHistory();
  const currentTaskId = String(trainingContext?.trainTaskId || "");
  if (!selected || !currentTaskId) return;
  if (selected.taskId !== currentTaskId) {
    setTrainingSessionHistoryStatus("只能把当前训练任务的历史恢复到当前对话", "error");
    return;
  }
  if (trainingSession?.messages?.length && trainingSession.sessionId !== selected.sessionId
    && !window.confirm("恢复历史会替换当前对话，是否继续？")) return;
  trainingSession = getTrainingAgentHelpers().normalizeTrainingSession?.(selected, currentTaskId) || selected;
  persistTrainingSession();
  renderTrainingChat();
  closeTrainingSessionHistory();
  setTrainingStatus("已恢复选中的训练历史", "success");
}

function updateTrainingSession(patch = {}) {
  const taskId = String(trainingContext?.trainTaskId || trainingSession?.taskId || "");
  const current = trainingSession || defaultTrainingSession(taskId);
  trainingSession = getTrainingAgentHelpers().normalizeTrainingSession?.({ ...current, ...patch }, taskId)
    || { ...current, ...patch, taskId };
  persistTrainingSession();
  renderTrainingChat();
  return trainingSession;
}

function appendTrainingChatMessage(role, content, options = {}) {
  const taskId = String(trainingContext?.trainTaskId || trainingSession?.taskId || "");
  const current = trainingSession || defaultTrainingSession(taskId);
  trainingSession = getTrainingAgentHelpers().appendTrainingMessage?.(current, role, content, options)
    || current;
  persistTrainingSession();
  renderTrainingChat();
  return trainingSession;
}

function renderTrainingChat() {
  const context = trainingContext;
  const session = trainingSession || defaultTrainingSession(context?.trainTaskId || "");
  const isTraining = Boolean(context?.ok && context.isTraining);
  const state = session.workflowState || "IDLE";
  const stateLabels = {
    IDLE: "尚未开始",
    FETCHING_STEPS: "读取步骤中",
    RUNNING_CARD: "启动卡片中",
    CHATTING: "对话进行中",
    COMPLETED: "训练已完成",
    ERROR: "需要重试"
  };
  if (elements.trainingChatState) elements.trainingChatState.textContent = stateLabels[state] || state;
  if (elements.trainingChatMessages) {
    elements.trainingChatMessages.replaceChildren();
    if (!session.messages.length) {
      const empty = document.createElement("div");
      empty.className = "training-empty";
      empty.textContent = isTraining
        ? context?.isPro
          ? "Pro 页面无需读取普通脚本步骤，点击“连接 Pro”开始实时训练。"
          : "读取到训练步骤后，可以在这里启动普通能力训练对话。"
        : "读取到训练步骤后，可以在这里启动普通能力训练对话。";
      elements.trainingChatMessages.append(empty);
    } else {
      const roleLabels = { user: "我", assistant: "训练助手", system: "系统" };
      session.messages.forEach((message) => {
        const item = document.createElement("div");
        item.className = "training-chat-message";
        item.dataset.role = message.role;
        const label = document.createElement("span");
        label.className = "training-chat-message-label";
        label.textContent = roleLabels[message.role] || "系统";
        const body = document.createElement("div");
        body.className = "training-chat-message-body";
        body.textContent = message.content;
        item.append(label, body);
        elements.trainingChatMessages.append(item);
      });
      elements.trainingChatMessages.scrollTop = elements.trainingChatMessages.scrollHeight;
    }
  }
  const canStart = isTraining && !trainingChatBusy && (context.isPro || trainingSteps.length > 0);
  const canChat = isTraining && state === "CHATTING" && Boolean(session.sessionId && session.currentStepId) && !trainingChatBusy;
  const conversation = getTrainingLlmHelpers().trainingConversationFromMessages?.(session.messages) || { question: "" };
  const canAutoAnswer = isTraining && state === "CHATTING"
    && Boolean(session.sessionId && session.currentStepId && conversation.question)
    && !trainingChatBusy && !trainingAnswerBusy;
  const canAutoRun = isTraining && state === "CHATTING"
    && Boolean(session.sessionId && session.currentStepId)
    && !trainingChatBusy && !trainingAnswerBusy;
  if (elements.trainingChatStart) {
    elements.trainingChatStart.disabled = !canStart;
    elements.trainingChatStart.textContent = context?.isPro
      ? (state === "IDLE" ? "连接 Pro" : "重连 Pro")
      : (state === "IDLE" ? "开始训练" : "重新开始");
  }
  if (elements.trainingChatAutoAnswer) {
    elements.trainingChatAutoAnswer.disabled = trainingAnswerBusy ? false : !canAutoAnswer;
    elements.trainingChatAutoAnswer.textContent = trainingAnswerBusy ? "取消 AI" : "AI 自动回答";
  }
  if (elements.trainingChatAutoRun) {
    elements.trainingChatAutoRun.disabled = trainingAutoRunning ? false : !canAutoRun;
    elements.trainingChatAutoRun.textContent = trainingAutoRunning ? "停止自动运行" : "自动运行";
  }
  if (elements.trainingChatHistory) elements.trainingChatHistory.disabled = !isTraining;
  if (elements.trainingChatExport) elements.trainingChatExport.disabled = !session.messages.length;
  if (elements.trainingChatReset) elements.trainingChatReset.disabled = !session.messages.length && !session.sessionId;
  if (elements.trainingChatInput) elements.trainingChatInput.disabled = !canChat;
  if (elements.trainingChatSend) elements.trainingChatSend.disabled = !canChat;
}

function renderTrainingContext() {
  const context = trainingContext;
  const isTraining = Boolean(context?.ok && context.isTraining);
  if (isTraining) {
    const persistedSession = readTrainingSession(context.trainTaskId);
    if (trainingSession?.taskId !== context.trainTaskId || persistedSession.messages.length > 0) {
      trainingSession = persistedSession;
    }
  } else if (!isTraining) {
    trainingSession = defaultTrainingSession();
  }
  if (elements.trainingTaskId) elements.trainingTaskId.textContent = context?.trainTaskId || "—";
  if (elements.trainingCourseId) elements.trainingCourseId.textContent = context?.courseId || "—";
  if (elements.trainingTaskKind) {
    elements.trainingTaskKind.textContent = isTraining
      ? context.isPro ? "能力训练 Pro" : "能力训练"
      : context?.isPlatform ? "平台页面，但缺少 trainTaskId" : "当前不是能力训练页面";
  }
  if (elements.trainingAuthState) {
    elements.trainingAuthState.textContent = context?.authenticated ? "已检测到登录状态" : "未检测到平台登录状态";
  }
  if (elements.trainingPageTitle) elements.trainingPageTitle.textContent = context?.title || "—";
  if (elements.trainingPageUrl) elements.trainingPageUrl.textContent = context?.url || "—";
  if (elements.trainingStepRefresh) elements.trainingStepRefresh.disabled = !isTraining || Boolean(context.isPro);
  if (elements.trainingCardRefresh) elements.trainingCardRefresh.disabled = !isTraining || Boolean(context.isPro);
  const canUsePlatformWorkflow = isTraining && !context.isPro;
  if (elements.trainingPlatformConfig) elements.trainingPlatformConfig.disabled = !canUsePlatformWorkflow;
  if (elements.trainingInjectionLoad) elements.trainingInjectionLoad.disabled = !canUsePlatformWorkflow;
  if (elements.trainingInjectionPreviewRun) elements.trainingInjectionPreviewRun.disabled = !canUsePlatformWorkflow;
  if (elements.trainingScriptHistory) elements.trainingScriptHistory.disabled = !canUsePlatformWorkflow;
  if (elements.trainingBackgroundGenerate) elements.trainingBackgroundGenerate.disabled = !canUsePlatformWorkflow || !trainingInjectedSteps.length;
  renderTrainingSteps();
  renderTrainingCards();
  renderTrainingChat();
}

async function loadTrainingSteps() {
  if (!trainingContext?.ok || !trainingContext.isTraining) {
    trainingSteps = [];
    renderTrainingSteps();
    return { ok: false, error: "当前没有可用的能力训练上下文" };
  }
  if (trainingContext.isPro) {
    trainingSteps = [];
    renderTrainingSteps();
    renderTrainingChat();
    setTrainingStatus("已识别能力训练 Pro 页面；普通脚本步骤不适用，请点击“连接 Pro”开始实时训练。", "success");
    return { ok: true, steps: [], isPro: true };
  }
  const requestId = `training-steps-${++trainingRequestSequence}`;
  const result = await window.workbench.trainingApiRequest({
    requestId,
    endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
    method: "POST",
    body: {
      trainTaskId: trainingContext.trainTaskId,
      courseId: trainingContext.courseId || "",
      trainSubType: "ability"
    }
  });
  if (!result?.ok) {
    trainingSteps = [];
    renderTrainingSteps();
    setTrainingStatus(result?.error || "读取训练脚本步骤失败", "error");
    return result || { ok: false, error: "读取训练脚本步骤失败" };
  }
  const helper = window.trainingStepHelpers;
  trainingSteps = helper?.normalizeTrainingStepList(result.data) || [];
  renderTrainingSteps();
  renderTrainingChat();
  setTrainingStatus(`已读取 ${trainingSteps.length} 个脚本步骤${trainingContext.isPro ? "（Pro 页面）" : ""}`, "success");
  return { ok: true, steps: trainingSteps };
}

function trainingStepById(stepId) {
  return trainingSteps.find((step) => step.id === stepId) || null;
}

function trainingSourceWebview() {
  const sourceId = String(lastWebTabInfo?.tabId || "");
  if (!sourceId) return null;
  const viewport = [...document.querySelectorAll(".tab-viewport[data-id]")]
    .find((candidate) => candidate.dataset.id === sourceId);
  return viewport?.querySelector(".tab-webview") || null;
}

function trainingSourceWebContentsId() {
  const webview = trainingSourceWebview();
  try {
    const id = Number(webview?.getWebContentsId?.());
    return Number.isInteger(id) && id > 0 ? id : 0;
  } catch {
    return 0;
  }
}

function createTrainingSessionId() {
  try {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID().replace(/-/g, "");
  } catch {}
  return `pw-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
}

function stopTrainingProPolling() {
  trainingProPolling = false;
  trainingProPollPromise = null;
}

function closeTrainingProBridge(sessionId = trainingSession?.sessionId, webContentsId = trainingProWebContentsId) {
  if (!sessionId || !webContentsId || !window.workbench?.trainingProCommand) return Promise.resolve();
  return window.workbench.trainingProCommand({
    webContentsId,
    command: "close",
    sessionId
  }).catch(() => {});
}

function handleTrainingProEvents(events = []) {
  const sessionId = String(trainingSession?.sessionId || "");
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.sessionId && sessionId && event.sessionId !== sessionId) continue;
    if (event?.kind === "open") {
      updateTrainingSession({ workflowState: "CHATTING" });
      appendTrainingChatMessage("system", "Pro 实时通道已连接，请输入你的回答。", { stepId: trainingSession?.currentStepId });
    } else if (event?.kind === "step") {
      const stepId = String(event.stepId || "").trim();
      if (stepId) {
        updateTrainingSession({ currentStepId: stepId, workflowState: "CHATTING" });
        appendTrainingChatMessage("system", `Pro 进入步骤：${trainingStepById(stepId)?.name || stepId}`, { stepId });
      }
    } else if (event?.kind === "assistant" && event.content) {
      appendTrainingChatMessage("assistant", event.content, { stepId: trainingSession?.currentStepId });
    } else if (event?.kind === "stepEnd") {
      updateTrainingSession({ currentStepId: "" });
      appendTrainingChatMessage("system", "当前 Pro 步骤已结束，等待下一步。", { stepId: event.stepId || "" });
    } else if (event?.kind === "end") {
      const endingSessionId = String(trainingSession?.sessionId || "");
      const endingWebContentsId = trainingProWebContentsId;
      stopTrainingProPolling();
      void closeTrainingProBridge(endingSessionId, endingWebContentsId);
      trainingProWebContentsId = 0;
      updateTrainingSession({ workflowState: "COMPLETED" });
      appendTrainingChatMessage("system", "Pro 训练已完成。");
    } else if (event?.kind === "error") {
      updateTrainingSession({ workflowState: "ERROR" });
      appendTrainingChatMessage("system", event.message || "Pro 实时通道连接失败。");
      setTrainingStatus(event.message || "Pro 实时通道连接失败", "error");
    } else if (event?.kind === "close" && trainingSession?.workflowState !== "COMPLETED") {
      stopTrainingProPolling();
      updateTrainingSession({ workflowState: "ERROR" });
      appendTrainingChatMessage("system", event.message || "Pro 实时通道已断开。");
    }
  }
}

async function pollTrainingProEvents() {
  if (trainingProPollPromise || !trainingProPolling) return trainingProPollPromise;
  trainingProPollPromise = (async () => {
    while (trainingProPolling && trainingSession?.sessionId && trainingContext?.isPro) {
      const result = await window.workbench.trainingProPoll(trainingProWebContentsId).catch((error) => ({
        ok: false,
        error: error?.message || String(error)
      }));
      if (!result?.ok) {
        handleTrainingProEvents([{ kind: "error", sessionId: trainingSession.sessionId, message: result?.error || "读取 Pro 事件失败" }]);
        break;
      }
      handleTrainingProEvents(result.events);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  })().finally(() => {
    trainingProPollPromise = null;
  });
  return trainingProPollPromise;
}

async function startTrainingProConversation() {
  if (trainingChatBusy || !trainingContext?.ok || !trainingContext.isPro) return;
  const webContentsId = trainingSourceWebContentsId();
  if (!webContentsId) {
    setTrainingStatus("当前训练页面尚未挂载，无法启动 Pro 实时通道", "error");
    return;
  }
  trainingChatBusy = true;
  trainingProWebContentsId = webContentsId;
  void closeTrainingProBridge(trainingSession?.sessionId, trainingProWebContentsId);
  stopTrainingProPolling();
  rememberTrainingSession(trainingSession);
  trainingAutoRunning = false;
  trainingAutoRunToken += 1;
  trainingSession = defaultTrainingSession(trainingContext.trainTaskId);
  persistTrainingSession();
  renderTrainingChat();
  const sessionId = createTrainingSessionId();
  try {
    appendTrainingChatMessage("system", "正在安装受控 Pro 页面桥接…");
    const install = await window.workbench.trainingProCommand({ webContentsId, command: "install" });
    if (!install?.ok) throw new Error(install?.error || "Pro 页面桥接安装失败");
    updateTrainingSession({ sessionId, workflowState: "RUNNING_CARD" });
    appendTrainingChatMessage("system", "正在连接 Pro 实时通道…");
    const connect = await window.workbench.trainingProCommand({
      webContentsId,
      command: "connect",
      taskId: trainingContext.trainTaskId,
      sessionId
    });
    if (!connect?.ok) throw new Error(connect?.error || "Pro 实时通道连接失败");
    trainingProPolling = true;
    void pollTrainingProEvents();
  } catch (error) {
    updateTrainingSession({ workflowState: "ERROR" });
    appendTrainingChatMessage("system", `Pro 启动失败：${error?.message || String(error)}`);
    setTrainingStatus(error?.message || String(error), "error");
  } finally {
    trainingChatBusy = false;
    renderTrainingChat();
  }
}

async function runTrainingCard(stepId, sessionOverride = "") {
  const helpers = getTrainingAgentHelpers();
  const current = updateTrainingSession({
    workflowState: "RUNNING_CARD",
    currentStepId: stepId,
    ...(sessionOverride ? { sessionId: sessionOverride } : {})
  });
  const result = await window.workbench.trainingApiRequest({
    requestId: `training-card-${++trainingRequestSequence}`,
    endpoint: "/ai-tools/trainRun/runCard",
    method: "POST",
    body: helpers.buildRunCardBody(trainingContext, current)
  });
  if (!result?.ok) throw new Error(result?.error || "启动训练卡片失败");
  const data = helpers.unwrapTrainingData(result);
  if (!data?.sessionId) throw new Error("训练平台未返回会话 ID");
  updateTrainingSession({
    sessionId: String(data.sessionId),
    currentStepId: stepId,
    workflowState: "CHATTING",
    dialogueRound: Math.max(1, trainingSession?.dialogueRound || 0)
  });
  if (data.text) appendTrainingChatMessage("assistant", data.text, { stepId });

  if (data.needSkipStep && data.nextStepId) {
    const nextStepId = String(data.nextStepId);
    const nextStep = trainingStepById(nextStepId);
    appendTrainingChatMessage("system", `进入下一个阶段：${nextStep?.name || nextStepId}`, { stepId: nextStepId });
    if (helpers.isTerminalTrainingStep(nextStep) || nextStepId === "defaultStepName") {
      updateTrainingSession({ workflowState: "COMPLETED", currentStepId: nextStepId });
      appendTrainingChatMessage("system", "训练已完成。");
    } else {
      await runTrainingCard(nextStepId, String(data.sessionId));
    }
  }
  return data;
}

async function startTrainingConversation() {
  if (trainingChatBusy || !trainingContext?.ok || !trainingContext.isTraining) return;
  if (trainingContext.isPro) {
    await startTrainingProConversation();
    return;
  }
  if (!trainingSteps.length) {
    setTrainingStatus("请先读取脚本步骤", "error");
    return;
  }
  trainingChatBusy = true;
  renderTrainingChat();
  try {
    const helpers = getTrainingAgentHelpers();
    rememberTrainingSession(trainingSession);
    trainingAutoRunning = false;
    trainingAutoRunToken += 1;
    trainingSession = defaultTrainingSession(trainingContext.trainTaskId);
    persistTrainingSession();
    renderTrainingChat();
    appendTrainingChatMessage("system", "正在准备训练对话…");
    updateTrainingSession({ workflowState: "FETCHING_STEPS" });
    const flowResult = await window.workbench.trainingApiRequest({
      requestId: `training-flow-${++trainingRequestSequence}`,
      endpoint: "/teacher-course/abilityTrain/queryScriptStepFlowList",
      method: "POST",
      body: { trainTaskId: trainingContext.trainTaskId }
    });
    const firstStep = helpers.selectFirstTrainingStep(
      trainingSteps,
      flowResult?.ok ? flowResult.data : null
    );
    if (!firstStep) throw new Error("无法确定首个训练步骤");
    appendTrainingChatMessage("system", `正在启动步骤：${firstStep.name || firstStep.id}`, { stepId: firstStep.id });
    await runTrainingCard(firstStep.id);
    if (trainingSession?.workflowState === "CHATTING") {
      appendTrainingChatMessage("system", "对话已开始，请输入你的回答。");
    }
  } catch (error) {
    updateTrainingSession({ workflowState: "ERROR" });
    appendTrainingChatMessage("system", `启动失败：${error?.message || String(error)}`);
    setTrainingStatus(error?.message || String(error), "error");
  } finally {
    trainingChatBusy = false;
    renderTrainingChat();
  }
}

async function sendTrainingMessage(content) {
  const text = String(content || "").trim();
  if (!text || trainingChatBusy || !trainingContext?.isTraining || !trainingSession?.sessionId || trainingSession.workflowState !== "CHATTING") return;
  const helpers = getTrainingAgentHelpers();
  trainingChatBusy = true;
  appendTrainingChatMessage("user", text, {
    stepId: trainingSession.currentStepId
  });
  try {
    const current = updateTrainingSession({ dialogueRound: (trainingSession.dialogueRound || 0) + 1 });
    if (trainingContext.isPro) {
      const webContentsId = trainingProWebContentsId || trainingSourceWebContentsId();
      const result = await window.workbench.trainingProCommand({
        webContentsId,
        command: "sendUserInput",
        sessionId: current.sessionId,
        text
      });
      if (!result?.ok) throw new Error(result?.error || "发送 Pro 训练回答失败");
      return;
    }
    const result = await window.workbench.trainingApiRequest({
      requestId: `training-chat-${++trainingRequestSequence}`,
      endpoint: "/ai-tools/trainRun/chat",
      method: "POST",
      body: helpers.buildChatBody(trainingContext, current, text)
    });
    if (!result?.ok) throw new Error(result?.error || "发送训练回答失败");
    const data = helpers.unwrapTrainingData(result) || {};
    if (data.text) appendTrainingChatMessage("assistant", data.text, { stepId: current.currentStepId });
    const transition = helpers.classifyChatResponse(data);
    if (transition === "COMPLETED") {
      updateTrainingSession({ workflowState: "COMPLETED" });
      appendTrainingChatMessage("system", "训练已完成。");
    } else if (transition === "NEXT_STEP") {
      const nextStepId = String(data.nextStepId);
      const nextStep = trainingStepById(nextStepId);
      appendTrainingChatMessage("system", `进入下一个阶段：${nextStep?.name || nextStepId}`, { stepId: nextStepId });
      if (helpers.isTerminalTrainingStep(nextStep) || nextStepId === "defaultStepName") {
        updateTrainingSession({ workflowState: "COMPLETED", currentStepId: nextStepId });
        appendTrainingChatMessage("system", "训练已完成。");
      } else {
        await runTrainingCard(nextStepId, current.sessionId);
      }
    }
  } catch (error) {
    updateTrainingSession({ workflowState: "ERROR" });
    appendTrainingChatMessage("system", `发送失败：${error?.message || String(error)}`);
    setTrainingStatus(error?.message || String(error), "error");
  } finally {
    trainingChatBusy = false;
    renderTrainingChat();
  }
}

async function runTrainingDebugStep(stepId) {
  if (trainingChatBusy || trainingAutoRunning || !trainingContext?.isTraining || trainingContext.isPro) return;
  const step = trainingStepById(stepId);
  if (!step || ["SCRIPT_START", "SCRIPT_END"].includes(step.type)) return;
  trainingChatBusy = true;
  rememberTrainingSession(trainingSession);
  if (!trainingSession || trainingSession.taskId !== trainingContext.trainTaskId) {
    trainingSession = defaultTrainingSession(trainingContext.trainTaskId);
  }
  renderTrainingChat();
  try {
    appendTrainingChatMessage("system", `调试模式：正在重新运行步骤 ${step.name || step.id}`, { stepId: step.id });
    await runTrainingCard(step.id, trainingSession.sessionId || "");
  } catch (error) {
    updateTrainingSession({ workflowState: "ERROR" });
    appendTrainingChatMessage("system", `调试运行失败：${error?.message || String(error)}`);
    setTrainingStatus(error?.message || String(error), "error");
  } finally {
    trainingChatBusy = false;
    renderTrainingSteps();
    renderTrainingChat();
  }
}

async function generateTrainingAnswer() {
  if (trainingAnswerBusy || trainingChatBusy || !trainingContext?.isTraining) return;
  const session = trainingSession;
  const conversation = getTrainingLlmHelpers().trainingConversationFromMessages?.(session?.messages) || { question: "", history: [] };
  if (!conversation.question || !session?.sessionId || !session.currentStepId || session.workflowState !== "CHATTING") {
    appendTrainingChatMessage("system", "当前没有可供 AI 回答的训练问题。请先启动训练并等待训练助手提问。");
    return;
  }
  trainingAnswerBusy = true;
  trainingChatBusy = true;
  trainingAnswerRequestId = `training-answer-${++trainingRequestSequence}`;
  appendTrainingChatMessage("system", "正在使用当前模型生成训练回答…");
  renderTrainingChat();
  let generatedAnswer = "";
  try {
    const result = await window.workbench.generateTrainingAnswer({
      requestId: trainingAnswerRequestId,
      question: conversation.question,
      history: conversation.history
    });
    if (!result?.ok) {
      if (result?.cancelled) {
        appendTrainingChatMessage("system", "AI 自动回答已取消。");
      } else {
        appendTrainingChatMessage("system", `AI 自动回答失败：${result?.error || "未知错误"}`);
      }
      return;
    }
    generatedAnswer = String(result.content || "").trim();
    if (!generatedAnswer) {
      appendTrainingChatMessage("system", "模型没有生成有效回答。");
      return;
    }
  } catch (error) {
    appendTrainingChatMessage("system", `AI 自动回答失败：${error?.message || String(error)}`);
  } finally {
    trainingAnswerBusy = false;
    trainingAnswerRequestId = "";
    trainingChatBusy = false;
    renderTrainingChat();
  }
  if (generatedAnswer) await sendTrainingMessage(generatedAnswer);
}

async function toggleTrainingAutoRun() {
  if (trainingAutoRunning) {
    trainingAutoRunning = false;
    trainingAutoRunToken += 1;
    await cancelTrainingAnswer();
    appendTrainingChatMessage("system", "自动运行已停止。");
    renderTrainingChat();
    return;
  }
  if (!trainingSession?.sessionId || !trainingSession.currentStepId || trainingSession.workflowState !== "CHATTING") {
    setTrainingStatus("请先启动训练并等待训练助手提问", "error");
    return;
  }
  trainingAutoRunning = true;
  const token = ++trainingAutoRunToken;
  appendTrainingChatMessage("system", "自动运行已开始：模型回答后会自动提交，直到完成或停止。");
  renderTrainingChat();
  try {
    while (trainingAutoRunning && token === trainingAutoRunToken && trainingSession?.workflowState === "CHATTING") {
      const before = trainingSession.messages.length;
      await generateTrainingAnswer();
      if (!trainingAutoRunning || token !== trainingAutoRunToken) break;
      if (trainingSession?.workflowState !== "CHATTING" || trainingSession.messages.length <= before) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } finally {
    if (token === trainingAutoRunToken) trainingAutoRunning = false;
    renderTrainingChat();
  }
}

async function cancelTrainingAnswer() {
  if (!trainingAnswerBusy || !trainingAnswerRequestId) return;
  await window.workbench.cancelTrainingAnswer(trainingAnswerRequestId).catch(() => {});
}

function resetTrainingConversation() {
  const previousSessionId = trainingSession?.sessionId || "";
  rememberTrainingSession(trainingSession);
  trainingAutoRunning = false;
  trainingAutoRunToken += 1;
  if (trainingContext?.isPro && previousSessionId && trainingProWebContentsId) {
    void closeTrainingProBridge(previousSessionId, trainingProWebContentsId);
  }
  stopTrainingProPolling();
  trainingProWebContentsId = 0;
  trainingSession = defaultTrainingSession(trainingContext?.trainTaskId || "");
  persistTrainingSession();
  renderTrainingChat();
  setTrainingStatus(trainingContext?.isTraining ? "训练上下文已保留，会话已重置" : "尚未读取当前网页上下文", trainingContext?.isTraining ? "success" : "");
}

let trainingContextLoading = false;
async function refreshTrainingContext({ loadSteps = true } = {}) {
  if (trainingContextLoading) return;
  trainingContextLoading = true;
  if (elements.trainingContextRefresh) elements.trainingContextRefresh.disabled = true;
  setTrainingStatus("正在读取当前活动网页上下文…", "loading");
  try {
    const result = await window.workbench.getTrainingContext();
    const previousWasPro = Boolean(trainingContext?.isPro);
    const previousSessionId = trainingSession?.sessionId || "";
    const previousWebContentsId = trainingProWebContentsId;
    if (previousWasPro && previousSessionId && previousWebContentsId) {
      void closeTrainingProBridge(previousSessionId, previousWebContentsId);
    }
    stopTrainingProPolling();
    trainingProWebContentsId = 0;
    const previousTaskId = trainingContext?.trainTaskId || "";
    if (previousTaskId && previousTaskId !== result?.trainTaskId) rememberTrainingSession(trainingSession);
    trainingContext = result?.ok ? result : { ok: false, error: result?.error || "无法读取网页上下文" };
    trainingSteps = [];
    trainingCards = [];
    trainingPromptModifications = [];
    trainingPromptHistoryEntries = [];
    trainingPromptHistorySelection = "";
    clearTrainingPromptReference("report");
    clearTrainingPromptReference("taskDoc");
    trainingInjectionSource = "";
    trainingInjectionPreview = null;
    trainingInjectedSteps = [];
    renderTrainingInjectionPreview();
    renderTrainingPromptHistory();
    setTrainingInjectionStatus("尚未载入 cards.md", "");
    renderTrainingContext();
    if (!trainingContext.ok || !trainingContext.isTraining) {
      setTrainingStatus(trainingContextUnavailableMessage(trainingContext), "error");
      return trainingContext;
    }
    setTrainingStatus("已识别能力训练页面，准备读取脚本步骤…", "loading");
    if (loadSteps) return await loadTrainingSteps();
    setTrainingStatus("训练页面上下文已就绪", "success");
    return trainingContext;
  } catch (error) {
    trainingContext = { ok: false, error: error?.message || String(error) };
    trainingSteps = [];
    renderTrainingContext();
    setTrainingStatus(trainingContext.error, "error");
    return trainingContext;
  } finally {
    trainingContextLoading = false;
    if (elements.trainingContextRefresh) elements.trainingContextRefresh.disabled = false;
    if (elements.trainingStepRefresh) elements.trainingStepRefresh.disabled = !(trainingContext?.ok && trainingContext.isTraining) || Boolean(trainingContext?.isPro);
  }
}

let isActivatingTab = false;
function activateTab(id, { autoExpand = true } = {}) {
  if (isActivatingTab) return;
  isActivatingTab = true;
  try {
    const isTaskCenter = id === TASK_CENTER_ID;
    const isTrainingAssistant = id === TRAINING_ASSISTANT_ID;
    const isWeeklyReport = id === WEEKLY_REPORT_ID;
    const isTokenbox = id === TOKENBOX_ID;
    const isHomeworkVariance = id === HOMEWORK_VARIANCE_ID;
    const isHomeworkInjector = id === HOMEWORK_INJECTOR_ID;
    const isDiagnostics = id === DIAGNOSTICS_ID;
    const isBuiltinView = isTaskCenter || isTrainingAssistant || isWeeklyReport || isTokenbox || isHomeworkVariance || isHomeworkInjector || isDiagnostics;
    if (isBuiltinView) {
      rightSplitTabId = null;
      bottomSplitTabId = null;
    } else {
      if (rightSplitTabId === id) {
        rightSplitTabId = isBuiltinViewId(activeTabId) ? null : activeTabId;
      } else if (bottomSplitTabId === id) {
        bottomSplitTabId = isBuiltinViewId(activeTabId) ? null : activeTabId;
      }

      // Prevent duplicate references
      if (rightSplitTabId && rightSplitTabId === bottomSplitTabId) {
        bottomSplitTabId = null;
      }
    }

    activeTabId = id;
    localStorage.setItem("personal_workbench_active", id);
    const tab = isBuiltinView ? null : tabs.find((candidate) => candidate.id === id);
    if (!isBuiltinView && !tab) return;

    // Auto-expand category if collapsed（仅限用户主动切换标签的调用路径）
    if (tab && autoExpand) {
      const category = getTabCategory(tab);
      if (collapsedCategories[category]) {
        collapsedCategories[category] = false;
        localStorage.setItem("workbench_collapsed_categories", JSON.stringify(collapsedCategories));
        renderTabs();
      }
    }

    // 网页标签首次进入主视图或分屏时才创建 webview，避免启动时加载所有后台页面。
    for (const visibleTabId of [activeTabId, rightSplitTabId, bottomSplitTabId]) {
      if (visibleTabId && !isBuiltinViewId(visibleTabId)) ensureTabViewportLoaded(visibleTabId);
    }

    elements.workspace.classList.toggle("task-center-active", isTaskCenter);
    elements.workspace.classList.toggle("training-assistant-active", isTrainingAssistant);
    elements.workspace.classList.toggle("weekly-report-active", isWeeklyReport);
    elements.workspace.classList.toggle("tokenbox-active", isTokenbox);
    elements.workspace.classList.toggle("homework-variance-active", isHomeworkVariance);
    elements.workspace.classList.toggle("homework-injector-active", isHomeworkInjector);
    elements.workspace.classList.toggle("diagnostics-active", isDiagnostics);
    elements.navTaskCenter?.classList.toggle("active", isTaskCenter);
    elements.navTrainingAssistant?.classList.toggle("active", isTrainingAssistant);
    elements.navWeeklyReport?.classList.toggle("active", isWeeklyReport);
    elements.navTokenbox?.classList.toggle("active", isTokenbox);
    elements.navHomeworkVariance?.classList.toggle("active", isHomeworkVariance);
    elements.navHomeworkInjector?.classList.toggle("active", isHomeworkInjector);
    elements.navDiagnostics?.classList.toggle("active", isDiagnostics);
    document.querySelectorAll(".tab-item").forEach((item) => {
      item.classList.toggle("active", !isBuiltinView && item.dataset.id === id);
      item.classList.toggle("split-active", item.dataset.id === rightSplitTabId || item.dataset.id === bottomSplitTabId);
    });

    // Move viewports to their correct parent containers
    document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
      const vpId = viewport.dataset.id;
      if (vpId === activeTabId) {
        viewport.classList.add("active");
        if (viewport.parentElement !== elements.webviewStack) {
          elements.webviewStack.append(viewport);
        }
      } else if (vpId === rightSplitTabId) {
        viewport.classList.add("active");
        if (viewport.parentElement !== elements.rightSidebarBody) {
          elements.rightSidebarBody.append(viewport);
        }
      } else if (vpId === bottomSplitTabId) {
        viewport.classList.add("active");
        if (viewport.parentElement !== elements.bottomSidebarBody) {
          elements.bottomSidebarBody.append(viewport);
        }
      } else {
        viewport.classList.remove("active");
        if (viewport.parentElement !== elements.webviewStack) {
          elements.webviewStack.append(viewport);
        }
      }
    });

    updateTopbarForActive(tab);
    void refreshExtensionsForTab(isBuiltinView ? "" : id);
    if (pageFindReplaceWebview && pageFindReplaceWebview !== activeWebview()) {
      closePageFindReplacePanel();
    }
    if (isTaskCenter) {
      renderTaskCenter();
    }
    if (isTrainingAssistant) {
      setTimeout(() => void refreshTrainingContext(), 0);
    }
    if (isWeeklyReport) {
      renderWeeklyReportCenter();
    }
    if (isTokenbox) {
      renderTokenboxCenter();
    }
    if (isHomeworkVariance) {
      void renderHomeworkVarianceCenter();
    }
    if (isHomeworkInjector) {
      void renderHomeworkInjectorCenter();
    }
    if (isDiagnostics) {
      void refreshDiagnosticsEvents();
      void refreshDiagnosticsAiConfig();
      void refreshDiagnosticsShareStatus();
      renderDiagnosticsCenter();
    }
    updateActiveTabInfo();
    fitWebviewZoom();

    // If CLI app, fit and focus it
    if (tab && tab.type === "cli-app") {
      setTimeout(() => {
        const termObj = tabTerminals.get(id);
        if (termObj) {
          termObj.fitAddon.fit();
          termObj.terminal.focus();
          window.workbench.resizeCliTerminal(id, {
            cols: termObj.terminal.cols,
            rows: termObj.terminal.rows
          });
        }
      }, 100);
    }

    // Toggle visibility of embedded desktop applications
    const visibleIds = [activeTabId, rightSplitTabId, bottomSplitTabId].filter(Boolean);
    tabs.forEach((candidate) => {
      if (candidate.type === "desktop-app" && candidate.embedMode) {
        const isVisible = visibleIds.includes(candidate.id);
        window.workbench.toggleEmbeddedWindowVisibility(candidate.id, isVisible);
        if (isVisible) {
          setTimeout(() => {
            const viewport = document.querySelector(`.tab-viewport[data-id="${candidate.id}"]`);
            const container = viewport?.querySelector(".desktop-embed-container");
            if (container) {
              const rect = container.getBoundingClientRect();
              window.workbench.resizeEmbeddedWindow(candidate.id, {
                x: rect.left,
                y: rect.top,
                width: rect.width,
                height: rect.height
              });
            }
          }, 200);
        }
      }
    });
  } finally {
    saveWorkspaceState();
    isActivatingTab = false;
  }
}

// 顶栏面包屑与地址栏显隐：任务中心隐藏地址栏，webview 标签显示地址栏
function updateTopbarForActive(tab = null) {
  // Async built-in view renders may finish after a web tab has been restored.
  // Resolve an omitted tab from the current active id so stale renders cannot
  // hide the browser controls for the active web/desktop/CLI tab.
  if (!tab && !isBuiltinViewId(activeTabId)) {
    tab = tabs.find((candidate) => candidate.id === activeTabId) || null;
  }
  if (!tab) {
    if (activeTabId === TRAINING_ASSISTANT_ID) {
      elements.activeTitle.textContent = "能力训练助手";
      elements.crumbSub.textContent = "训练上下文 · 步骤读取 · 安全 API 边界";
      elements.addressBar.style.display = "none";
      return;
    }
    if (activeTabId === TOKENBOX_ID) {
      elements.activeTitle.textContent = "Token 统计";
      elements.crumbSub.textContent = "本机日志账本 · Codex / Claude Code";
      elements.addressBar.style.display = "none";
      return;
    }
    if (activeTabId === HOMEWORK_VARIANCE_ID) {
      elements.activeTitle.textContent = "作业批阅方差";
      elements.crumbSub.textContent = "多次独立批阅 · 均值与总体方差";
      elements.addressBar.style.display = "none";
      return;
    }
    if (activeTabId === HOMEWORK_INJECTOR_ID) {
      elements.activeTitle.textContent = "作业注入";
      elements.crumbSub.textContent = "文档解析 · 模型生成 · 平台草稿写入";
      elements.addressBar.style.display = "none";
      return;
    }
    if (activeTabId === DIAGNOSTICS_ID) {
      elements.activeTitle.textContent = "日志大厅";
      elements.crumbSub.textContent = "本地持续采证 · 按需只读 AI 诊断";
      elements.addressBar.style.display = "none";
      return;
    }
    if (activeTabId === WEEKLY_REPORT_ID) {
      elements.activeTitle.textContent = "周报中心";
      elements.crumbSub.textContent = activeWeeklyReport?.title || "工作内容归档";
      elements.addressBar.style.display = "none";
      return;
    }
    const total = weeklyTasks.length;
    const running = weeklyTasks.filter((task) => task.status === "running" || task.status === "evaluating").length;
    elements.activeTitle.textContent = "任务中心";
    elements.crumbSub.textContent = `本周 ${total} 项 · 进行中 ${running} 项`;
    elements.addressBar.style.display = "none";
    return;
  }
  elements.activeTitle.textContent = tab.name;
  const isWebTab = tab.type === "web" || tab.type === "local-web" || !tab.type;
  elements.crumbSub.textContent = CATEGORY_MAP[getTabCategory(tab)]?.name || "";
  elements.addressBar.style.display = isWebTab ? "flex" : "none";
  if (isWebTab) {
    let currentUrl = tab.url || "";
    try {
      currentUrl = activeWebview()?.getURL?.() || tab.url || "";
    } catch (error) {
      console.warn("获取 Webview URL 失败:", error);
    }
    elements.addressInput.value = currentUrl;
  }
}

function fitWebviewZoom() {
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    const webview = viewport.querySelector(".tab-webview");
    if (!webview) return;
    try {
      webview.setZoomFactor?.(1.0);
      webview.executeJavaScript?.("window.dispatchEvent(new Event('resize'));").catch(() => {});
    } catch (error) {
      console.warn("设置 Zoom 失败（Webview 实例尚未就绪）：", error);
    }
  });
}

function updateAddressFromWebview(webview) {
  const tabId = webview.closest(".tab-viewport")?.dataset.id;
  if (tabId === activeTabId) {
    try {
      elements.addressInput.value = webview.getURL();
      updateActiveTabInfo();
    } catch (error) {
      console.warn("更新地址栏失败:", error);
    }
  }
}

function updateActiveTabInfo() {
  if (isBuiltinViewId(activeTabId)) {
    if (activeTabId === TRAINING_ASSISTANT_ID && lastWebTabInfo.url) {
      window.workbench.updateActiveTabInfo(lastWebTabInfo);
    } else {
      window.workbench.updateActiveTabInfo({
        url: "",
        title: activeTabId === WEEKLY_REPORT_ID
          ? "周报中心"
          : activeTabId === TRAINING_ASSISTANT_ID
            ? "能力训练助手"
            : activeTabId === TOKENBOX_ID
              ? "Token 统计"
              : activeTabId === HOMEWORK_VARIANCE_ID
                ? "作业批阅方差"
                : activeTabId === HOMEWORK_INJECTOR_ID
                  ? "作业注入"
                : activeTabId === DIAGNOSTICS_ID ? "日志大厅" : "任务中心"
      });
    }
    return;
  }
  const tab = tabs.find((candidate) => candidate.id === activeTabId);
  let activeUrl = "";
  let webContentsId = 0;
  try {
    const webview = activeWebview();
    activeUrl = webview?.getURL?.() || tab?.url || "";
    webContentsId = Number(webview?.getWebContentsId?.()) || 0;
  } catch (error) {
    activeUrl = tab?.url || "";
  }
  const nextInfo = {
    url: activeUrl,
    title: tab?.name || "",
    tabId: tab?.id || "",
    webContentsId
  };
  if (activeUrl) lastWebTabInfo = nextInfo;
  window.workbench.updateActiveTabInfo(nextInfo);
}

function isPageFindReplaceWebTab(tab) {
  return Boolean(tab && (tab.type === "web" || tab.type === "local-web" || !tab.type));
}

function pageFindReplaceTarget(targetWebContentsId = 0) {
  const requestedId = Number(targetWebContentsId) || 0;
  if (requestedId) {
    for (const webview of document.querySelectorAll(".tab-webview")) {
      try {
        if (Number(webview.getWebContentsId?.()) === requestedId) return webview;
      } catch {}
    }
  }
  const tab = tabs.find((candidate) => candidate.id === activeTabId);
  return isPageFindReplaceWebTab(tab) ? activeWebview() : null;
}

function setPageFindReplaceStatus(message, state = "") {
  if (!elements.pageFindReplaceStatus) return;
  elements.pageFindReplaceStatus.textContent = message;
  if (state) elements.pageFindReplaceStatus.dataset.state = state;
  else delete elements.pageFindReplaceStatus.dataset.state;
}

function renderPageFindReplaceResult(result) {
  if (!result || !elements.pageFindQuery) return;
  const query = elements.pageFindQuery.value;
  const total = Number(result.totalMatches) || 0;
  const editable = Number(result.editableMatches) || 0;
  const current = Number(result.currentIndex);
  const currentLabel = current >= 0 && total ? ` · 当前 ${current + 1}/${total}` : "";
  // A role tag in the replacement field switches the write to the structured
  // path; surface that so the user knows a node, not text, is about to change.
  const roleTargetLabel = result.roleTarget?.label
    ? ` · 替换为角色「${result.roleTarget.label}」`
    : "";
  const roleHint = result.roleMatches ? `，其中角色引用 ${Number(result.roleMatches)} 处` : "";
  let message = "";
  let state = "";
  if (!query) {
    message = "输入要查找的文字或角色 ID";
  } else if (result.error) {
    message = `${result.error}${total ? `（共找到 ${total} 处，可替换 ${editable} 处）` : ""}`;
    state = "error";
  } else if (result.action === "replace" && Number(result.replacedCount) > 0) {
    message = `已替换 1 处${total ? ` · 剩余 ${total} 处` : ""}${currentLabel}${roleTargetLabel}`;
    state = "success";
  } else if (result.action === "replaceAll") {
    message = `已全部替换 ${Number(result.replacedCount) || 0} 处${total ? ` · 剩余 ${total} 处` : ""}${roleTargetLabel}`;
    state = "success";
  } else if (!total) {
    message = "当前页面没有找到匹配文字";
    state = "error";
  } else {
    message = `找到 ${total} 处，可替换 ${editable} 处${roleHint}${currentLabel}${roleTargetLabel}`;
  }
  setPageFindReplaceStatus(message, state);
  const hasQuery = Boolean(query);
  if (elements.pageFindPrevious) elements.pageFindPrevious.disabled = !hasQuery || !total;
  if (elements.pageFindNext) elements.pageFindNext.disabled = !hasQuery || !total;
  if (elements.pageReplaceOne) elements.pageReplaceOne.disabled = !hasQuery || !editable;
  if (elements.pageReplaceAll) elements.pageReplaceAll.disabled = !hasQuery || !editable;
}

async function executePageFindReplace(action = "inspect") {
  const webview = pageFindReplaceWebview || pageFindReplaceTarget();
  const query = elements.pageFindQuery?.value || "";
  const replacement = elements.pageReplaceValue?.value || "";
  if (!webview || !window.workbenchFindReplace?.buildFindReplaceScript) {
    setPageFindReplaceStatus("当前没有可操作的网页标签", "error");
    return null;
  }
  pageFindReplaceWebview = webview;
  const requestId = ++pageFindReplaceRequestId;
  try {
    const script = window.workbenchFindReplace.buildFindReplaceScript({ action, query, replacement });
    const result = await webview.executeJavaScript(script, true);
    if (requestId !== pageFindReplaceRequestId) return null;
    renderPageFindReplaceResult(result);
    return result;
  } catch (error) {
    if (requestId !== pageFindReplaceRequestId) return null;
    setPageFindReplaceStatus(`当前网页暂时无法执行查找：${error?.message || "页面尚未准备好"}`, "error");
    return null;
  }
}

function schedulePageFindReplaceInspect() {
  clearTimeout(pageFindReplaceInspectTimer);
  if (elements.pageFindReplacePanel?.hidden || !pageFindReplaceWebview) return;
  pageFindReplaceInspectTimer = setTimeout(() => {
    pageFindReplaceInspectTimer = null;
    void executePageFindReplace("inspect");
  }, 120);
}

function closePageFindReplacePanel() {
  clearTimeout(pageFindReplaceInspectTimer);
  pageFindReplaceInspectTimer = null;
  pageFindReplaceRequestId += 1;
  const webview = pageFindReplaceWebview;
  pageFindReplaceWebview = null;
  if (webview?.executeJavaScript && window.workbenchFindReplace?.buildFindReplaceScript) {
    try {
      webview.executeJavaScript(window.workbenchFindReplace.buildFindReplaceScript({ action: "clear" }), true).catch(() => {});
    } catch {}
  }
  elements.pageFindReplacePanel?.setAttribute("hidden", "");
  elements.pageFindReplaceButton?.classList.remove("active");
  elements.menuMorePop?.classList.remove("open");
}

function openPageFindReplacePanel(targetWebContentsId = 0) {
  const webview = pageFindReplaceTarget(targetWebContentsId);
  if (!webview) {
    showToast("请先切换到网页标签，再使用查找与替换", "error");
    return false;
  }
  pageFindReplaceWebview = webview;
  elements.pageFindReplacePanel?.removeAttribute("hidden");
  elements.pageFindReplaceButton?.classList.add("active");
  elements.pageFindQuery?.focus();
  void executePageFindReplace("inspect");
  return true;
}

function togglePageFindReplacePanel(targetWebContentsId = 0) {
  if (!elements.pageFindReplacePanel?.hidden && !targetWebContentsId) {
    elements.pageFindQuery?.focus();
    elements.pageFindQuery?.select();
    return;
  }
  openPageFindReplacePanel(targetWebContentsId);
}

function diagnosticsSafeUrl(value) {
  try {
    const parsed = new URL(String(value || ""));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
}

function diagnosticsActiveTabSnapshot() {
  const tab = tabs.find((candidate) => candidate.id === activeTabId);
  return {
    viewId: activeTabId,
    tabId: tab?.id || "",
    tabType: tab?.type || (isBuiltinViewId(activeTabId) ? "builtin" : "unknown"),
    url: diagnosticsSafeUrl(tab?.url || lastWebTabInfo.url)
  };
}

function collectDiagnosticsDomSnapshot() {
  const elementsSnapshot = [];
  document.querySelectorAll("[id]").forEach((node) => {
    if (elementsSnapshot.length >= 200) return;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    elementsSnapshot.push({
      id: node.id.slice(0, 128),
      tag: node.tagName.toLowerCase(),
      role: node.getAttribute("role") || "",
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      },
      visible: style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0,
      position: style.position,
      zIndex: style.zIndex,
      overflow: style.overflow
    });
  });
  const focused = document.activeElement;
  return {
    schemaVersion: 1,
    viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio || 1 },
    scroll: { x: window.scrollX, y: window.scrollY },
    focused: { id: focused?.id || "", tag: focused?.tagName?.toLowerCase() || "", role: focused?.getAttribute?.("role") || "" },
    elements: elementsSnapshot
  };
}

function collectDiagnosticsWebviewMeta() {
  const webview = activeWebview?.();
  if (!webview) return { active: false };
  const rect = webview.getBoundingClientRect();
  const style = getComputedStyle(webview);
  let loading = false;
  let canGoBack = false;
  let canGoForward = false;
  let webContentsId = 0;
  try { loading = webview.isLoading?.() === true; } catch {}
  try { canGoBack = webview.canGoBack?.() === true; } catch {}
  try { canGoForward = webview.canGoForward?.() === true; } catch {}
  try { webContentsId = Number(webview.getWebContentsId?.()) || 0; } catch {}
  return {
    active: true,
    tabId: webview.closest(".tab-viewport")?.dataset.id || "",
    url: diagnosticsSafeUrl(webview.getURL?.() || ""),
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    connected: webview.isConnected === true,
    visible: style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0,
    loading,
    canGoBack,
    canGoForward,
    webContentsId
  };
}

function collectDiagnosticsStateSnapshot() {
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    active: diagnosticsActiveTabSnapshot(),
    rightSplitTabId: rightSplitTabId || "",
    bottomSplitTabId: bottomSplitTabId || "",
    terminalOpen: elements.terminalPanel?.classList.contains("open") === true,
    sidebarCollapsed: elements.appShell?.classList.contains("sidebar-collapsed") === true,
    taskRailCollapsed: Boolean(taskRailCollapsed)
  };
}

function diagnosticsSourceHints() {
  const domIds = [...document.querySelectorAll("[id]")].slice(0, 100).map((node) => node.id).filter(Boolean);
  const category = activeTabId === DIAGNOSTICS_ID
    ? "diagnostics"
    : isBuiltinViewId(activeTabId)
      ? "ui"
      : "webview";
  return { category, stack: diagnosticsLastErrorStack, domIds };
}

function diagnosticsFilterCategory(value) {
  return ({ runtime: "lifecycle", interaction: "ui", storage: "filesystem" }[value] || value || "");
}

function diagnosticsEventTime(event) {
  const time = Date.parse(event?.timestamp || "");
  return Number.isNaN(time) ? 0 : time;
}

function renderDiagnosticsEventDetail() {
  const event = diagnosticsSelectedEvent;
  if (!elements.diagnosticsEventDetail) return;
  if (!event) {
    elements.diagnosticsEventDetail.innerHTML = '<div class="diagnostics-panel-heading"><div><span class="eyebrow">EVENT DETAIL</span><h2>选择一条事件</h2></div><span class="diagnostics-muted-label">只读</span></div><p class="diagnostics-placeholder-copy">从左侧时间线选择事件后，这里会显示时间、来源、关联信息和脱敏详情。</p>';
    return;
  }
  elements.diagnosticsEventDetail.innerHTML = `
    <div class="diagnostics-panel-heading"><div><span class="eyebrow">EVENT DETAIL</span><h2>${escapeHtml(event.name || "事件")}</h2></div><span class="diagnostics-event-level level-${escapeHtml(event.level || "info")}">${escapeHtml(event.level || "info")}</span></div>
    <dl class="diagnostics-detail-list">
      <div><dt>时间</dt><dd>${escapeHtml(event.timestamp || "—")}</dd></div>
      <div><dt>来源</dt><dd>${escapeHtml(event.source || "unknown")} · ${escapeHtml(event.category || "unknown")}</dd></div>
      <div><dt>事件 ID</dt><dd><code>${escapeHtml(event.eventId || "")}</code></dd></div>
      <div><dt>关联 ID</dt><dd><code>${escapeHtml(event.correlationId || "—")}</code></dd></div>
    </dl>
    <p class="diagnostics-event-message">${escapeHtml(event.message || "（无可展示摘要）")}</p>
    <pre>${escapeHtml(JSON.stringify({ context: event.context || {}, details: event.details || {} }, null, 2))}</pre>`;
}

function renderDiagnosticsEventList() {
  if (!elements.diagnosticsEventList) return;
  const visible = diagnosticsEvents.slice().sort((a, b) => diagnosticsEventTime(b) - diagnosticsEventTime(a));
  if (!visible.length) {
    elements.diagnosticsEventList.innerHTML = '<div class="diagnostics-empty-state" role="status">当前筛选没有事件。</div>';
  } else {
    elements.diagnosticsEventList.innerHTML = visible.map((event) => `
      <button class="diagnostics-event-item${diagnosticsSelectedEvent?.eventId === event.eventId ? " active" : ""}" type="button" data-diagnostics-event-id="${escapeHtml(event.eventId || "")}" role="listitem">
        <span class="diagnostics-event-dot level-${escapeHtml(event.level || "info")}"></span>
        <span class="diagnostics-event-main"><strong>${escapeHtml(event.name || "事件")}</strong><small>${escapeHtml(event.source || "unknown")} · ${escapeHtml(event.category || "unknown")} · ${escapeHtml(event.timestamp || "")}</small><em>${escapeHtml(event.message || "")}</em></span>
      </button>`).join("");
    elements.diagnosticsEventList.querySelectorAll("[data-diagnostics-event-id]").forEach((button) => {
      button.addEventListener("click", () => {
        diagnosticsSelectedEvent = diagnosticsEvents.find((event) => event.eventId === button.dataset.diagnosticsEventId) || null;
        renderDiagnosticsEventList();
        renderDiagnosticsEventDetail();
      });
    });
  }
  const severeCount = diagnosticsEvents.filter((event) => ["error", "fatal"].includes(event.level)).length;
  if (elements.diagnosticsBadge) {
    elements.diagnosticsBadge.hidden = severeCount === 0;
    elements.diagnosticsBadge.textContent = severeCount > 99 ? "99+" : String(severeCount);
  }
}

function renderDiagnosticsScreenshot() {
  if (!elements.diagnosticsScreenshotPreview) return;
  const image = elements.diagnosticsScreenshotToggle?.checked !== false
    ? diagnosticsIncident?.screenshotDataUrl
    : "";
  elements.diagnosticsScreenshotPreview.innerHTML = `<div class="diagnostics-panel-heading"><h2>截图预览</h2><span class="diagnostics-muted-label">${image ? "已采集" : "未采集"}</span></div>${image ? `<img src="${escapeHtml(image)}" alt="当前工作台截图预览" />` : '<div class="diagnostics-screenshot-placeholder">采集问题后显示当前工作台画面</div>'}`;
}

function diagnosticsDisclosureOptions() {
  return {
    includeScreenshot: elements.diagnosticsScreenshotToggle?.checked !== false,
    includeSource: elements.diagnosticsSourceToggle?.checked !== false
  };
}

function diagnosticsIncidentForDisclosure() {
  if (!diagnosticsIncident) return {};
  const options = diagnosticsDisclosureOptions();
  return {
    ...diagnosticsIncident,
    screenshotIncluded: options.includeScreenshot && diagnosticsIncident.screenshotIncluded === true,
    screenshotDataUrl: options.includeScreenshot ? diagnosticsIncident.screenshotDataUrl || "" : "",
    sourceIncluded: options.includeSource && diagnosticsIncident.sourceIncluded === true,
    sourceEvidence: options.includeSource && Array.isArray(diagnosticsIncident.sourceEvidence)
      ? diagnosticsIncident.sourceEvidence
      : []
  };
}

function renderDiagnosticsChat() {
  if (!elements.diagnosticsChat) return;
  if (!diagnosticsChat.length) {
    elements.diagnosticsChat.textContent = diagnosticsIncident ? "证据已采集。你可以请求 AI 分析，或补充一个具体问题。" : "请先采集证据，再向 AI 描述问题。";
    return;
  }
  elements.diagnosticsChat.textContent = diagnosticsChat.map((item) => `${item.role === "assistant" ? "AI" : "你"}：\n${item.content}`).join("\n\n");
  elements.diagnosticsChat.scrollTop = elements.diagnosticsChat.scrollHeight;
}

function renderDiagnosticsReport() {
  if (!elements.diagnosticsReport) return;
  const content = diagnosticsReport || diagnosticsIncident?.report || "";
  const placeholder = content ? `<pre>${escapeHtml(content)}</pre>` : '<div class="diagnostics-report-placeholder">报告会区分已确认事实、推断根因、复现步骤、最小修复方案和回归测试。</div>';
  elements.diagnosticsReport.innerHTML = `<div class="diagnostics-panel-heading"><h2>修复建议</h2><span class="diagnostics-muted-label">${content ? "只读定稿" : "等待 AI 分析"}</span></div>${placeholder}<div class="diagnostics-report-actions"><button id="diagnostics-copy-json" class="btn btn-ghost btn-sm" type="button" aria-label="复制诊断证据 JSON">复制证据 JSON</button><button id="diagnostics-copy-report" class="btn btn-ghost btn-sm" type="button" aria-label="复制修复建议报告"${content ? "" : " disabled"}>复制修复建议</button><button id="diagnostics-export-button" class="btn btn-ghost btn-sm" type="button" aria-label="导出诊断证据包"${diagnosticsIncident ? "" : " disabled"}>导出诊断包</button></div>`;
  elements.diagnosticsCopyJson = document.querySelector("#diagnostics-copy-json");
  elements.diagnosticsCopyReport = document.querySelector("#diagnostics-copy-report");
  elements.diagnosticsExportButton = document.querySelector("#diagnostics-export-button");
  elements.diagnosticsCopyJson?.addEventListener("click", () => copyDiagnosticsText(JSON.stringify(diagnosticsIncidentForDisclosure(), null, 2), "证据 JSON 已复制"));
  elements.diagnosticsCopyReport?.addEventListener("click", () => copyDiagnosticsText(content, "修复建议已复制"));
  elements.diagnosticsExportButton?.addEventListener("click", exportDiagnosticsIncident);
}

function renderDiagnosticsAiStatus() {
  if (!elements.diagnosticsAiStatus) return;
  if (diagnosticsAiConfig.error) {
    elements.diagnosticsAiStatus.textContent = "AI 配置读取失败，请打开偏好设置检查";
    elements.diagnosticsAiStatus.dataset.state = "error";
    return;
  }
  if (diagnosticsAiConfig.configured === null) {
    elements.diagnosticsAiStatus.textContent = "正在读取 AI 配置…";
    elements.diagnosticsAiStatus.dataset.state = "loading";
    return;
  }
  if (!diagnosticsAiConfig.configured) {
    elements.diagnosticsAiStatus.textContent = "未配置 API key，请先在偏好设置配置";
    elements.diagnosticsAiStatus.dataset.state = "unconfigured";
    return;
  }
  const model = diagnosticsAiConfig.defaultModel || "默认模型待选择";
  elements.diagnosticsAiStatus.textContent = `AI 已配置 · ${model} · 仅手动调用`;
  elements.diagnosticsAiStatus.dataset.state = "ready";
}

function diagnosticsShareExpiryLabel(value) {
  const time = Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

function scheduleDiagnosticsShareExpiry() {
  if (diagnosticsShareExpiryTimer) clearTimeout(diagnosticsShareExpiryTimer);
  diagnosticsShareExpiryTimer = null;
  if (!diagnosticsShare.active) return;
  const remaining = Date.parse(diagnosticsShare.expiresAt || "") - Date.now();
  if (remaining <= 0) {
    diagnosticsShare = { active: false };
    renderDiagnosticsShareStatus();
    return;
  }
  diagnosticsShareExpiryTimer = setTimeout(() => void refreshDiagnosticsShareStatus(), Math.min(remaining + 50, 10 * 60 * 1000));
}

function renderDiagnosticsShareStatus() {
  const active = diagnosticsShare.active === true && Date.parse(diagnosticsShare.expiresAt || "") > Date.now();
  const sameIncident = active && diagnosticsIncident?.id === diagnosticsShare.incidentId;
  if (elements.diagnosticsShareStatus) {
    if (diagnosticsShare.error) {
      elements.diagnosticsShareStatus.textContent = "无法读取共享状态，请稍后重试";
    } else if (active) {
      const target = sameIncident ? "当前现场" : "另一份现场";
      const scope = `${diagnosticsShare.includeScreenshot ? "含截图" : "不含截图"}、${diagnosticsShare.includeSource ? "含源码" : "不含源码"}`;
      elements.diagnosticsShareStatus.textContent = `${target}已共享（${scope}），${diagnosticsShareExpiryLabel(diagnosticsShare.expiresAt)} 自动停止`;
    } else {
      elements.diagnosticsShareStatus.textContent = "未共享给 Codex";
    }
  }
  if (elements.diagnosticsShareButton) {
    elements.diagnosticsShareButton.disabled = !diagnosticsIncident || diagnosticsShareBusy || diagnosticsCaptureBusy;
    elements.diagnosticsShareButton.textContent = active
      ? sameIncident ? "续时共享 10 分钟" : "改为共享当前现场"
      : "共享给 Codex 10 分钟";
  }
  if (elements.diagnosticsRevokeShareButton) {
    elements.diagnosticsRevokeShareButton.disabled = !active || diagnosticsShareBusy;
  }
  if (elements.diagnosticsScreenshotToggle) {
    elements.diagnosticsScreenshotToggle.disabled = diagnosticsCaptureBusy || diagnosticsShareBusy;
  }
  if (elements.diagnosticsSourceToggle) {
    elements.diagnosticsSourceToggle.disabled = diagnosticsCaptureBusy || diagnosticsShareBusy;
  }
}

async function refreshDiagnosticsShareStatus() {
  if (typeof window.workbench?.diagnosticsGetShareStatus !== "function") {
    diagnosticsShare = { active: false, error: true };
    renderDiagnosticsShareStatus();
    return;
  }
  try {
    diagnosticsShare = await window.workbench.diagnosticsGetShareStatus() || { active: false };
  } catch {
    diagnosticsShare = { active: false, error: true };
  }
  scheduleDiagnosticsShareExpiry();
  renderDiagnosticsShareStatus();
}

function renderDiagnosticsCenter() {
  renderDiagnosticsEventList();
  renderDiagnosticsEventDetail();
  renderDiagnosticsScreenshot();
  renderDiagnosticsChat();
  renderDiagnosticsReport();
  renderDiagnosticsAiStatus();
  renderDiagnosticsShareStatus();
  const aiUnavailable = diagnosticsAiConfig.configured === false;
  if (elements.diagnosticsAnalyzeButton) elements.diagnosticsAnalyzeButton.disabled = !diagnosticsIncident || diagnosticsAnalysisBusy || aiUnavailable;
  if (elements.diagnosticsCancelButton) elements.diagnosticsCancelButton.disabled = !diagnosticsAnalysisBusy;
  if (elements.diagnosticsFinalizeButton) elements.diagnosticsFinalizeButton.disabled = !diagnosticsIncident || diagnosticsAnalysisBusy || aiUnavailable;
  if (elements.diagnosticsCaptureButton) elements.diagnosticsCaptureButton.disabled = diagnosticsAnalysisBusy || diagnosticsCaptureBusy;
}

async function refreshDiagnosticsAiConfig() {
  if (typeof window.workbench?.aiGetConfig !== "function") {
    diagnosticsAiConfig = { configured: false, defaultModel: "", error: true };
    renderDiagnosticsCenter();
    return;
  }
  try {
    const config = await window.workbench.aiGetConfig();
    diagnosticsAiConfig = {
      configured: config?.configured === true,
      defaultModel: typeof config?.defaultModel === "string" ? config.defaultModel : "",
      error: false
    };
  } catch {
    diagnosticsAiConfig = { configured: null, defaultModel: "", error: true };
  }
  renderDiagnosticsCenter();
}

async function refreshDiagnosticsEvents() {
  if (!window.workbench.diagnosticsQuery) return;
  const result = await window.workbench.diagnosticsQuery({
    ...diagnosticsFilters,
    category: diagnosticsFilterCategory(diagnosticsFilters.category),
    limit: 1000
  }).catch(() => ({ ok: false }));
  if (result?.ok) {
    diagnosticsEvents = Array.isArray(result.events) ? result.events : [];
    renderDiagnosticsEventList();
  }
}

async function captureDiagnosticsIncident(options = {}) {
  if (!window.workbench.diagnosticsCreateIncident || diagnosticsCaptureBusy) return null;
  const description = Object.hasOwn(options, "description")
    ? String(options.description || "")
    : elements.diagnosticsIncidentDescription?.value || "";
  const lookbackMinutes = Number(elements.diagnosticsLookback?.value || 15);
  const disclosure = diagnosticsDisclosureOptions();
  const originEvidence = {
    stateSnapshot: collectDiagnosticsStateSnapshot(),
    domSnapshot: collectDiagnosticsDomSnapshot(),
    webviewMeta: collectDiagnosticsWebviewMeta(),
    sourceHints: disclosure.includeSource ? diagnosticsSourceHints() : {}
  };
  diagnosticsCaptureBusy = true;
  renderDiagnosticsCenter();
  const result = await window.workbench.diagnosticsCreateIncident({
    description,
    lookbackMinutes,
    includeScreenshot: disclosure.includeScreenshot,
    stateSnapshot: originEvidence.stateSnapshot,
    domSnapshot: originEvidence.domSnapshot,
    webviewMeta: originEvidence.webviewMeta,
    includeSource: disclosure.includeSource,
    sourceHints: originEvidence.sourceHints
  }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  diagnosticsCaptureBusy = false;
  if (!result?.ok) {
    showToast(result?.error || "采集证据失败", "error");
    renderDiagnosticsCenter();
    return null;
  }
  diagnosticsIncident = result.incident;
  diagnosticsChat = [];
  diagnosticsReport = "";
  renderDiagnosticsCenter();
  if (options.announce !== false) {
    showToast(diagnosticsIncident.screenshotDataUrl ? "当前画面已采集，请预览后决定是否共享" : "现场已采集，但截图未能包含", "success");
  }
  return diagnosticsIncident;
}

async function captureCurrentViewForCodex() {
  if (diagnosticsCaptureBusy) return;
  if (elements.diagnosticsScreenshotToggle) elements.diagnosticsScreenshotToggle.checked = true;
  if (elements.diagnosticsSourceToggle) elements.diagnosticsSourceToggle.checked = true;
  const incident = await captureDiagnosticsIncident({ description: "", announce: false });
  if (!incident) return;
  if (elements.diagnosticsIncidentDescription) elements.diagnosticsIncidentDescription.value = "";
  activateTab(DIAGNOSTICS_ID);
  await refreshDiagnosticsShareStatus();
  setTimeout(() => elements.diagnosticsIncidentDescription?.focus(), 0);
  showToast(incident.screenshotDataUrl ? "已保存刚才的画面；确认预览后再共享给 Codex" : "已保存刚才的状态，但截图采集失败", incident.screenshotDataUrl ? "success" : "error");
}

async function persistDiagnosticsDescription() {
  if (!diagnosticsIncident || typeof window.workbench?.diagnosticsUpdateIncidentDescription !== "function") return true;
  const description = elements.diagnosticsIncidentDescription?.value || "";
  if (description === (diagnosticsIncident.description || "")) return true;
  const result = await window.workbench.diagnosticsUpdateIncidentDescription({
    incidentId: diagnosticsIncident.id,
    description
  }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!result?.ok) {
    showToast(result?.error || "保存现场描述失败", "error");
    return false;
  }
  diagnosticsIncident.description = description;
  return true;
}

async function shareDiagnosticsIncident() {
  if (!diagnosticsIncident || diagnosticsShareBusy || typeof window.workbench?.diagnosticsShareIncident !== "function") return;
  diagnosticsShareBusy = true;
  renderDiagnosticsShareStatus();
  if (!await persistDiagnosticsDescription()) {
    diagnosticsShareBusy = false;
    renderDiagnosticsShareStatus();
    return;
  }
  const result = await window.workbench.diagnosticsShareIncident({
    incidentId: diagnosticsIncident.id,
    description: diagnosticsIncident.description || "",
    includeScreenshot: elements.diagnosticsScreenshotToggle?.checked !== false,
    includeSource: elements.diagnosticsSourceToggle?.checked !== false
  }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  diagnosticsShareBusy = false;
  if (!result?.ok) {
    showToast(result?.error || "共享现场失败", "error");
    renderDiagnosticsShareStatus();
    return;
  }
  diagnosticsShare = result.share || { active: false };
  scheduleDiagnosticsShareExpiry();
  renderDiagnosticsShareStatus();
  showToast(`当前现场已共享，${diagnosticsShareExpiryLabel(diagnosticsShare.expiresAt)} 自动停止`, "success");
}

async function revokeDiagnosticsShare(options = {}) {
  if (diagnosticsShareBusy || typeof window.workbench?.diagnosticsRevokeShare !== "function") return;
  diagnosticsShareBusy = true;
  renderDiagnosticsShareStatus();
  const result = await window.workbench.diagnosticsRevokeShare().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  diagnosticsShareBusy = false;
  if (!result?.ok) {
    showToast(result?.error || "停止共享失败", "error");
    renderDiagnosticsShareStatus();
    return;
  }
  diagnosticsShare = { active: false };
  scheduleDiagnosticsShareExpiry();
  renderDiagnosticsShareStatus();
  showToast(options.message || "已停止向 Codex 共享现场", "success");
}

function handleDiagnosticsDisclosureChange() {
  renderDiagnosticsScreenshot();
  renderDiagnosticsCenter();
  if (diagnosticsShare.active === true) {
    void revokeDiagnosticsShare({ message: "共享范围已更改，旧共享已停止；确认后可重新共享" });
  }
}

async function sendDiagnosticsQuestion(finalize = false) {
  if (!diagnosticsIncident || diagnosticsAnalysisBusy) return;
  if (!await persistDiagnosticsDescription()) return;
  const input = elements.diagnosticsChatInput?.value?.trim() || "";
  const message = finalize ? "" : input || "请分析当前证据，说明最可能的根因和下一步验证方法。";
  const roleMessage = finalize ? "请生成最终修复建议" : message;
  diagnosticsChat.push({ role: "user", content: roleMessage });
  renderDiagnosticsChat();
  if (elements.diagnosticsChatInput) elements.diagnosticsChatInput.value = "";
  diagnosticsAnalysisBusy = true;
  diagnosticsAnalysisRequestId = `diagnostics-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  renderDiagnosticsCenter();
  const history = diagnosticsChat.slice(-12);
  const invoke = finalize ? window.workbench.diagnosticsFinalizeReport : window.workbench.diagnosticsAnalyze;
  const result = await invoke({
    incidentId: diagnosticsIncident.id,
    requestId: diagnosticsAnalysisRequestId,
    message,
    includeScreenshot: elements.diagnosticsScreenshotToggle?.checked !== false,
    includeSource: elements.diagnosticsSourceToggle?.checked !== false,
    history
  }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  diagnosticsAnalysisBusy = false;
  if (result?.cancelled) {
    showToast("已取消诊断", "success");
    renderDiagnosticsCenter();
    return;
  }
  if (!result?.ok) {
    const errorMessage = result?.error || "AI 诊断失败";
    diagnosticsChat.push({
      role: "assistant",
      content: `诊断请求未完成：${errorMessage}\n\n${diagnosticsAiConfig.configured === false ? "请打开偏好设置中的 AI 模型配置，设置 API key 后重试。" : "请检查默认模型和模型网关状态后重试。"}`
    });
    showToast(errorMessage, "error");
    if (result?.content) diagnosticsChat.push({ role: "assistant", content: result.content });
    renderDiagnosticsCenter();
    return;
  }
  diagnosticsChat.push({ role: "assistant", content: `${result.visionViewed ? "[AI 已查看截图]" : "[AI 未查看截图]"}\n${result.content}` });
  if (finalize) {
    diagnosticsReport = result.content;
    diagnosticsIncident.report = result.content;
  }
  renderDiagnosticsCenter();
  showToast(finalize ? "修复建议已生成" : "AI 已返回诊断分析", "success");
}

async function cancelDiagnosticsAnalysis() {
  if (!diagnosticsAnalysisRequestId) return;
  await window.workbench.diagnosticsCancelAnalysis?.(diagnosticsAnalysisRequestId).catch(() => {});
  diagnosticsAnalysisBusy = false;
  renderDiagnosticsCenter();
}

async function copyDiagnosticsText(text, successMessage) {
  try {
    await navigator.clipboard.writeText(String(text || ""));
    showToast(successMessage, "success");
  } catch {
    showToast("复制失败，请重试", "error");
  }
}

async function exportDiagnosticsIncident() {
  if (!diagnosticsIncident) return;
  const result = await window.workbench.diagnosticsExportIncident?.({
    incidentId: diagnosticsIncident.id,
    ...diagnosticsDisclosureOptions()
  }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (result?.ok) showToast("诊断包已导出", "success");
  else if (!result?.cancelled) showToast(result?.error || "导出失败", "error");
}

function installDiagnosticsRuntimeHooks() {
  if (!window.workbench?.diagnosticsRecord || window.__diagnosticsHooksInstalled) return;
  window.__diagnosticsHooksInstalled = true;
  for (const level of ["log", "warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      window.workbench.diagnosticsRecord({
        level: level === "error" ? "error" : level === "warn" ? "warn" : "info",
        category: "system",
        name: `console.${level}`,
        message: `console.${level}`,
        details: {
          argumentTypes: args.map((value) => Array.isArray(value) ? "array" : value === null ? "null" : typeof value),
          objectKeys: [...new Set(args
            .filter((value) => value && typeof value === "object" && !Array.isArray(value))
            .flatMap((value) => Object.keys(value).slice(0, 20)))].slice(0, 40)
        }
      });
    };
  }
  window.addEventListener("error", (event) => {
    diagnosticsLastErrorStack = String(event.error?.stack || event.message || "").slice(0, 16000);
    window.workbench.diagnosticsRecord({
      level: "error",
      category: "ui",
      name: "window-error",
      message: String(event.message || "renderer 运行时错误").slice(0, 512),
      details: { source: diagnosticsSafeUrl(event.filename || ""), line: Number(event.lineno) || 0, column: Number(event.colno) || 0 }
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    diagnosticsLastErrorStack = String(reason?.stack || reason?.message || reason || "").slice(0, 16000);
    window.workbench.diagnosticsRecord({
      level: "error",
      category: "ui",
      name: "unhandled-rejection",
      message: String(reason?.message || reason || "未处理 Promise 拒绝").slice(0, 512)
    });
  });
  document.addEventListener("click", (event) => {
    const target = event.target?.closest?.("button, [role='button'], [data-command], [data-id]");
    if (!target) return;
    const elementId = target.id || target.dataset.command || target.dataset.id || target.getAttribute("aria-label") || "anonymous-control";
    window.workbench.diagnosticsRecord({
      level: "info",
      category: "ui",
      name: "ui-click",
      message: "工作台控件点击",
      details: { elementId: String(elementId).slice(0, 128), action: target.dataset.command || target.dataset.action || "click" }
    });
  }, true);
}

function navigateToAddress() {
  const webview = activeWebview();
  if (webview) {
    markWebviewNavigationIntent(webview, "navigate");
    webview.loadURL(normalizeUrl(elements.addressInput.value));
  }
}

function switchTabFormType(type) {
  document.querySelectorAll(".form-group-type").forEach((group) => {
    group.style.display = group.dataset.type === type ? "block" : "none";
  });
  const bookmarkOptions = document.querySelector("#tab-return-bookmark-options");
  if (bookmarkOptions) bookmarkOptions.hidden = !(type === "web" || type === "local-web");
}

function syncTabReturnBookmarkForm() {
  const enabled = document.querySelector("#tab-return-bookmark-enabled");
  const visible = document.querySelector("#tab-return-bookmark-visible");
  if (!enabled || !visible) return;
  visible.disabled = !enabled.checked;
  visible.closest(".tab-option")?.classList.toggle("disabled", visible.disabled);
}

function openTabDialog(tab = null) {
  document.querySelector("#tab-dialog-title").textContent = tab ? "编辑标签页" : "添加标签页";
  document.querySelector("#tab-id").value = tab?.id || "";
  document.querySelector("#tab-name").value = tab?.name || "";

  const type = tab?.type || "web";
  document.querySelector("#tab-type").value = type;

  document.querySelector("#tab-url").value = tab?.url || "";
  document.querySelector("#tab-local-path").value = tab?.localPath || "";
  document.querySelector("#tab-exe-path").value = tab?.exePath || "";
  document.querySelector("#tab-exe-cwd").value = tab?.exeCwd || "";
  document.querySelector("#tab-exe-autolaunch").checked = !!tab?.autoLaunch;
  document.querySelector("#tab-exe-embed").checked = !!tab?.embedMode;
  document.querySelector("#tab-cli-command").value = tab?.command || "";
  document.querySelector("#tab-cli-cwd").value = tab?.cwd || "";
  document.querySelector("#tab-builtin-type").value = tab?.builtinType || "markdown";
  document.querySelector("#tab-return-bookmark-enabled").checked = Boolean(tab?.returnBookmarkEnabled);
  document.querySelector("#tab-return-bookmark-visible").checked = !tab?.returnBookmarkHidden;

  switchTabFormType(type);
  syncTabReturnBookmarkForm();

  document.querySelector("#delete-tab-button").hidden = !tab;
  const index = tab ? tabs.findIndex((candidate) => candidate.id === tab.id) : -1;
  document.querySelector("#move-up-tab-button").hidden = index <= 0;
  document.querySelector("#move-down-tab-button").hidden = index < 0 || index >= tabs.length - 1;
  elements.tabDialog.showModal();
  document.querySelector("#tab-name").focus();
}

function initTerminal() {
  terminal = new Terminal({
    cursorBlink: true,
    convertEol: true,
    fontFamily: '"Cascadia Code", Consolas, monospace',
    fontSize: 13,
    lineHeight: 1.35,
    theme: terminalThemeFor(document.body.dataset.theme)
  });
  fitAddon = new FitAddon.FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.open(document.querySelector("#terminal-container"));
  terminal.onData((data) => window.workbench.sendTerminalInput(data));
  window.workbench.onTerminalData((data) => terminal.write(data));
}

function toggleTerminal(force) {
  const open = typeof force === "boolean" ? force : !elements.terminalPanel.classList.contains("open");
  elements.terminalPanel.classList.toggle("open", open);
  elements.sbTerminal?.classList.toggle("on", open);
  saveWorkspaceState();
  if (open) {
    setTimeout(() => {
      fitAddon.fit();
      window.workbench.startTerminal({ cols: terminal.cols, rows: terminal.rows });
      terminal.focus();
    }, 220);
  }
}

function extensionRow(entry = {}) {
  const row = document.createElement("div");
  row.className = "extension-row";
  row.innerHTML = `
    <label class="check-label"><input class="extension-enabled" type="checkbox" ${entry.enabled === false ? "" : "checked"} />启用</label>
    <input class="extension-id" type="text" value="${escapeHtml(entry.id || "")}" placeholder="扩展 ID" />
    <input class="extension-path" type="text" value="${escapeHtml(entry.path || "")}" placeholder="或本地目录路径" />
    <button class="icon-button remove-extension" type="button" aria-label="删除扩展">×</button>
  `;
  row.querySelector(".remove-extension").addEventListener("click", () => row.remove());
  elements.extensionList.append(row);
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function taskTypeLabel(type) {
  return {
    "capability-setup": "能力训练搭建",
    "capability-edit": "能力训练修改",
    "capability-acceptance": "能力训练验收",
    "grading-setup": "作业批阅搭建",
    "grading-acceptance": "作业批阅验收",
    "grading-edit": "作业批阅修改"
  }[type] || type || "未分类";
}

// 任务中心搜索：匹配 school / course / owner / note / taskType 中文标签
function matchesTaskQuery(task, query, typeLabelFn = taskTypeLabel) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    task?.school,
    task?.course,
    task?.owner,
    task?.note,
    typeLabelFn(task?.taskType)
  ].map((value) => String(value || "").toLowerCase()).join("\n");
  return haystack.includes(needle);
}

// 任务中心筛选：默认隐藏 archived；status=archived 时仅显示归档
// status: all | pending | running | paused | unsubmitted | completed | archived
function filterTasks(tasks, { query = "", status = "all", school = "" } = {}, typeLabelFn = taskTypeLabel) {
  const statusFilter = String(status || "all");
  const schoolFilter = String(school || "").trim();
  const showArchivedOnly = statusFilter === "archived";
  return (Array.isArray(tasks) ? tasks : []).filter((task) => {
    const archived = Boolean(task?.archived);
    if (showArchivedOnly) {
      if (!archived) return false;
    } else if (archived) {
      return false;
    }
    if (!showArchivedOnly && statusFilter !== "all") {
      if (statusFilter === "running") {
        if (!(task.status === "running" || task.status === "evaluating")) return false;
      } else if (task.status !== statusFilter) {
        return false;
      }
    }
    if (schoolFilter && schoolFilter !== "all" && String(task.school || "") !== schoolFilter) {
      return false;
    }
    return matchesTaskQuery(task, query, typeLabelFn);
  });
}

function taskFocusPriority(task, todayYmd = formatDateYmd(new Date())) {
  const status = String(task?.status || "pending");
  if (status === "running" || status === "evaluating") return 0;
  if (status === "paused") return 1;
  if (status === "unsubmitted") return 2;
  const due = String(task?.dueDate || "");
  if (due && due < todayYmd) return 3;

  const today = parseDateYmd(todayYmd);
  if (today && due) {
    const soon = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
    if (due <= formatDateYmd(soon)) return 4;
  }
  return 5;
}

function selectFocusTasks(tasks, { todayYmd = formatDateYmd(new Date()), limit = 6 } = {}) {
  const ranked = (Array.isArray(tasks) ? tasks : [])
    .filter((task) => !task?.archived && task?.status !== "completed")
    .map((task, index) => ({ task, index, priority: taskFocusPriority(task, todayYmd) }))
    .sort((a, b) => (
      a.priority - b.priority
      || compareTasksForLane(a.task, b.task)
      || a.index - b.index
    ));
  const urgent = ranked.filter((entry) => entry.priority <= 4);
  const routine = ranked.filter((entry) => entry.priority > 4);
  const remaining = Math.max(0, Math.max(1, Number(limit) || 6) - urgent.length);
  return urgent.concat(routine.slice(0, remaining)).map((entry) => entry.task);
}

function findPotentialTaskDuplicateGroups(tasks) {
  const groups = new Map();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.archived) continue;
    const parts = [task.school, task.course, task.taskType]
      .map((value) => String(value || "").trim().toLowerCase());
    if (parts.some((value) => !value)) continue;
    const key = parts.join("\u0001");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .sort((a, b) => compareTasksForLane(a[0], b[0]));
}

window.matchesTaskQuery = matchesTaskQuery;
window.filterTasks = filterTasks;
window.taskTypeLabel = taskTypeLabel;
window.taskFocusPriority = taskFocusPriority;
window.selectFocusTasks = selectFocusTasks;
window.findPotentialTaskDuplicateGroups = findPotentialTaskDuplicateGroups;

// ============ 任务时限 / 分区 / 跨周清理（纯函数，供测试注入） ============

function formatDateYmd(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateYmd(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

// 当前 ISO 周的周日（周一为一周起点）
function defaultDueDateForWeek(date = new Date()) {
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = local.getDay() || 7; // 周日 = 7
  local.setDate(local.getDate() + (7 - day));
  return formatDateYmd(local);
}

function normalizeDueDate(value, fallbackDate = new Date()) {
  const parsed = parseDateYmd(value);
  if (parsed) return formatDateYmd(parsed);
  return defaultDueDateForWeek(fallbackDate);
}

function isoWeekKeyFromDate(date = new Date()) {
  const source = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(source.getTime())) return "";
  // 与 getIsoWeekNumber / currentReportPeriod 同一套 ISO 周算法（避免依赖后置函数定义顺序）
  const target = new Date(Date.UTC(source.getFullYear(), source.getMonth(), source.getDate()));
  const dayNumber = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target - yearStart) / 86400000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function isoWeekKeyFromYmd(value) {
  const parsed = parseDateYmd(value);
  return parsed ? isoWeekKeyFromDate(parsed) : "";
}

function isoWeekKeyFromIsoTimestamp(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "";
  return isoWeekKeyFromDate(date);
}

// 任务中心分区：active=待处理/已暂停(+进行中展示) / unsubmitted / done
function taskLaneForStatus(status) {
  if (status === "unsubmitted") return "unsubmitted";
  if (status === "completed") return "done";
  return "active";
}

function laneStatusForDrop(lane) {
  if (lane === "unsubmitted") return "unsubmitted";
  if (lane === "done") return "completed";
  return "pending";
}

function taskStatusForDrop(task, lane) {
  const currentStatus = String(task?.status || "pending");
  return taskLaneForStatus(currentStatus) === lane ? currentStatus : laneStatusForDrop(lane);
}

function compareTasksForLane(a, b) {
  const dueA = String(a?.dueDate || "");
  const dueB = String(b?.dueDate || "");
  if (dueA !== dueB) return dueA.localeCompare(dueB);
  const sortA = Number.isFinite(Number(a?.sortKey)) ? Number(a.sortKey) : 0;
  const sortB = Number.isFinite(Number(b?.sortKey)) ? Number(b.sortKey) : 0;
  if (sortA !== sortB) return sortA - sortB;
  const school = String(a?.school || "").localeCompare(String(b?.school || ""), "zh-CN");
  if (school !== 0) return school;
  return String(a?.course || "").localeCompare(String(b?.course || ""), "zh-CN");
}

function sortTasksForLane(tasks) {
  return (Array.isArray(tasks) ? tasks : [])
    .map((task, index) => ({ task, index }))
    .sort((a, b) => compareTasksForLane(a.task, b.task) || a.index - b.index)
    .map((entry) => entry.task);
}

// completed 任务的完成归属周只读取 completedAt；缺失时间戳的历史记录保留。
function completedOwnershipWeek(task) {
  return isoWeekKeyFromIsoTimestamp(task?.completedAt) || "";
}

function shouldPurgeCompletedTask(task, currentWeekKey = isoWeekKeyFromDate(new Date())) {
  if (!task || task.status !== "completed") return false;
  const week = completedOwnershipWeek(task);
  if (!week || !currentWeekKey) return false;
  return week < currentWeekKey;
}

function purgeCompletedFromPreviousWeeks(tasks, currentWeekKey = isoWeekKeyFromDate(new Date())) {
  const list = Array.isArray(tasks) ? tasks : [];
  const kept = [];
  const removed = [];
  for (const task of list) {
    if (shouldPurgeCompletedTask(task, currentWeekKey)) removed.push(task);
    else kept.push(task);
  }
  return { kept, removed };
}

function isTaskDueOverdue(task, todayYmd = formatDateYmd(new Date())) {
  if (!task || task.status === "completed") return false;
  const due = String(task.dueDate || "");
  return Boolean(due && due < todayYmd);
}

window.formatDateYmd = formatDateYmd;
window.defaultDueDateForWeek = defaultDueDateForWeek;
window.normalizeDueDate = normalizeDueDate;
window.taskLaneForStatus = taskLaneForStatus;
window.laneStatusForDrop = laneStatusForDrop;
window.taskStatusForDrop = taskStatusForDrop;
window.sortTasksForLane = sortTasksForLane;
window.shouldPurgeCompletedTask = shouldPurgeCompletedTask;
window.purgeCompletedFromPreviousWeeks = purgeCompletedFromPreviousWeeks;
window.completedOwnershipWeek = completedOwnershipWeek;
window.isTaskDueOverdue = isTaskDueOverdue;
window.isoWeekKeyFromDate = isoWeekKeyFromDate;

// ============ 任务产物徽章（纯函数，无副作用，供测试注入） ============

function basenameFromPath(filePath) {
  const raw = String(filePath || "").replace(/\\/g, "/");
  const parts = raw.split("/");
  return parts[parts.length - 1] || "";
}

function isChatArtifactName(name) {
  const lower = String(name || "");
  return /^(dialogue|dialog|chat(?:[_ -]?log)?)(?:[_ -]?\d+)?\.(json|txt|md)$/i.test(lower)
    || /^dialogue/i.test(lower);
}

function isReportArtifactName(name) {
  const lower = String(name || "");
  return /^(eval(?:uation)?[_ -]?report|report)(?:[_ -]?\d+)?\.(pdf|html?)$/i.test(lower)
    || /^eval_report/i.test(lower);
}

function isCardsArtifactName(name) {
  return /^cards\.md$/i.test(String(name || ""));
}

function artifactPathEquals(left, right) {
  const normalize = (value) => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return Boolean(left && right) && normalize(left) === normalize(right);
}

// 根据已有路径 + 文件夹文件列表推导三类产物徽章（chat / report / cards）
function taskArtifactsFromPathsAndFiles(paths = {}, files = []) {
  const list = Array.isArray(files) ? files : [];
  const normalized = list.map((entry) => {
    if (typeof entry === "string") {
      return { name: basenameFromPath(entry), path: entry };
    }
    const name = String(entry?.name || basenameFromPath(entry?.path) || "");
    return { name, path: String(entry?.path || ""), mtime: entry?.mtime, size: entry?.size };
  });

  const chatFile = normalized.find((entry) => artifactPathEquals(entry.path, paths.chatLogPath))
    || normalized.find((entry) => isChatArtifactName(entry.name));
  const reportFile = normalized.find((entry) => artifactPathEquals(entry.path, paths.reportPath))
    || normalized.find((entry) => isReportArtifactName(entry.name));
  const cardsFile = normalized.find((entry) => isCardsArtifactName(entry.name));

  const chatPath = chatFile?.path || "";
  const reportPath = reportFile?.path || "";
  const cardsPath = cardsFile?.path || "";

  return {
    chat: {
      ready: Boolean(chatPath),
      path: chatPath,
      name: basenameFromPath(chatPath) || chatFile?.name || "dialogue.json"
    },
    report: {
      ready: Boolean(reportPath),
      path: reportPath,
      name: basenameFromPath(reportPath) || reportFile?.name || "eval_report.pdf"
    },
    cards: {
      ready: Boolean(cardsPath),
      path: cardsPath,
      name: cardsFile?.name || "cards.md"
    }
  };
}

window.taskArtifactsFromPathsAndFiles = taskArtifactsFromPathsAndFiles;
window.artifactPathEquals = artifactPathEquals;
window.isChatArtifactName = isChatArtifactName;
window.isReportArtifactName = isReportArtifactName;
window.isCardsArtifactName = isCardsArtifactName;

// ============ 待做任务.txt 解析（纯函数，无副作用，供测试注入） ============

// 任务类型关键词 → 内部枚举（含 V3.2 新增的 grading-edit）
// M1：解析、字段证据、Schema 校验、差异分类已抽取到 task-import-helpers.js（index.html 先于本文件加载）
const {
  TODO_TYPE_MAP,
  TODO_WEEKDAYS,
  TODO_IMPORT_FIELDS,
  parseTodoLines,
  parseTodoDocument,
  validateImportedTask,
  normalizeImportedTodoTask,
  todoImportKey,
  taskStatusLabel,
  normalizeSubtasks
} = window.TaskImportHelpers;
let importPreviewState = null;
// AI 辅助解析（M3）：预览数据源 + 预览代际令牌（关闭/重开后迟到的 AI 结果一律丢弃）
let importPreviewSource = null;
let importPreviewToken = 0;
let importAiBusy = false;
let importAiFeedback = "";
// 问题 #4：进行中 AI 解析的 requestId，供真取消（主进程 abort 对应请求）
let importAiRequestId = "";

// ============ 待做任务.txt 写回（纯函数，无副作用，与上方解析器互为逆运算） ============

const TODO_STATUS_TEXT = { pending: "未完成", unsubmitted: "未提交", completed: "已完成" };

// 工作台扩展状态（running/evaluating/paused）txt 中无对应词，统一落回「未完成」
function normalizeWriteBackStatus(status) {
  return ["completed", "unsubmitted"].includes(status) ? status : "pending";
}

// subtasks → 括号备注文本；与 parseSubtaskNote / normalizeImportedTodoTask 的默认值约定互逆：
// completed/unsubmitted 默认全 done、其余默认全 pending，与默认一致时不写括号
function todoNoteFromSubtasks(subtasks, quantity, status) {
  const list = normalizeSubtasks(subtasks, quantity);
  const done = list.filter((item) => item.status === "done").map((item) => item.index);
  const unconfirmed = list.filter((item) => item.status === "unconfirmed").map((item) => item.index);
  const defaultAllDone = ["completed", "unsubmitted"].includes(status);
  if (defaultAllDone && done.length === list.length && !unconfirmed.length) return "";
  if (!defaultAllDone && !done.length && !unconfirmed.length) return "";
  const segments = [];
  if (done.length) segments.push(`已完成任务${done.join("/")}`);
  if (unconfirmed.length) segments.push(`任务${unconfirmed.join("/")}待确认`);
  return segments.join("，");
}

// 行尾字段序列化：数量 状态（括号备注） 负责人 星期（行首之外的全部可写字段）
function serializeTodoTail(task) {
  const quantity = Math.max(1, Number(task.quantity) || 1);
  const status = normalizeWriteBackStatus(task.status);
  const subtaskNote = todoNoteFromSubtasks(task.subtasks, quantity, status);
  // 子任务标记与纯文本备注互斥（解析器只能二选一），有标记时标记优先
  const noteText = subtaskNote || String(task.note || "").trim();
  const parts = [`${quantity}个`, `${TODO_STATUS_TEXT[status]}${noteText ? `（${noteText}）` : ""}`];
  const owner = String(task.owner || "").trim();
  if (owner) parts.push(owner);
  if (TODO_WEEKDAYS.includes(task.weekday)) parts.push(task.weekday);
  return parts.join(" ");
}

// 工作台任务 → 完整 txt 行（「仅工作台」任务追加时使用，按 §0 样例格式生成）
function serializeTodoLine(task) {
  const typeKeyword = TODO_TYPE_MAP.find(([, value]) => value === task.taskType)?.[0] || "";
  const head = `${String(task.school || "").trim()}《${String(task.course || "").trim()}》${typeKeyword}`;
  return `${head} ${serializeTodoTail(task)}`;
}

// 单行合并：行首「学校《课程》任务类型」从原行原样保留；语义无变化时原行一字不动
function mergeTodoLine(rawLine, task, parsedTask) {
  const incoming = normalizeImportedTodoTask(parsedTask);
  if (serializeTodoTail(incoming) === serializeTodoTail(task)) return rawLine;
  const headMatch = rawLine.match(/^(\s*.+?《[^》]+》)/);
  if (!headMatch) return serializeTodoLine(task);
  let head = headMatch[1];
  const typeKeyword = TODO_TYPE_MAP.find(([, value]) => value === task.taskType)?.[0] || "";
  if (typeKeyword) {
    const afterHead = rawLine.slice(head.length);
    const leadingSpaces = afterHead.match(/^\s*/)[0];
    if (afterHead.slice(leadingSpaces.length).startsWith(typeKeyword)) {
      head = rawLine.slice(0, head.length + leadingSpaces.length + typeKeyword.length);
    } else {
      head += typeKeyword;
    }
  }
  return `${head} ${serializeTodoTail(task)}`;
}

// 写回合并主函数：匹配键 = 学校+课程+任务类型 三元组；
// 只改写匹配且语义有变化的行，未匹配/无法解析行一字不动；
// appendTasks（用户勾选的「仅工作台」任务）按样例格式追加到文件末尾；
// 输出保留原文件 BOM 与换行符风格（CRLF/LF）
function mergeTodoFile(text, tasks, appendTasks = []) {
  const source = String(text || "");
  const hasBom = source.charCodeAt(0) === 0xfeff;
  const body = hasBom ? source.slice(1) : source;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const taskByKey = new Map((tasks || []).map((task) => [todoImportKey(task), task]));
  const matchedKeys = new Set();
  const entries = body.split(/\r?\n/).map((rawLine) => {
    const parsedTask = parseTodoLines(rawLine).tasks[0];
    const key = parsedTask ? todoImportKey(parsedTask) : "";
    const workbenchTask = parsedTask && !matchedKeys.has(key) ? taskByKey.get(key) : null;
    if (!workbenchTask) {
      return { oldLine: rawLine, newLine: rawLine, matched: false, changed: false };
    }
    matchedKeys.add(key);
    const newLine = mergeTodoLine(rawLine, workbenchTask, parsedTask);
    return { oldLine: rawLine, newLine, matched: true, changed: newLine !== rawLine, task: workbenchTask };
  });
  const onlyInWorkbench = (tasks || []).filter((task) => !matchedKeys.has(todoImportKey(task)));
  const appendLines = (appendTasks || []).map((task) => serializeTodoLine(task));
  let lines = entries.map((entry) => entry.newLine);
  if (appendLines.length) {
    // 保留文件结尾空行：追加内容插在末尾连续空行之前
    let insertAt = lines.length;
    while (insertAt > 0 && lines[insertAt - 1] === "") insertAt -= 1;
    lines = [...lines.slice(0, insertAt), ...appendLines, ...lines.slice(insertAt)];
  }
  const finalText = (hasBom ? "\uFEFF" : "") + lines.join(eol);
  return { entries, onlyInWorkbench, appendLines, text: finalText, eol, hasBom };
}

window.serializeTodoLine = serializeTodoLine;
window.mergeTodoFile = mergeTodoFile;

// ============ cards.md 卡片包解析（纯函数，无副作用，自包含，供测试注入） ============

// 卡片五项字段标签（顺序即卡片舱展示顺序）
const CARD_FIELD_DEFS = [
  ["name", ["卡片名称"]],
  ["rounds", ["建议轮次"]],
  ["stageDescription", ["阶段描述"]],
  ["opening", ["开场白"]],
  ["prompt", ["提示词"]]
];
// 总任务级字段标签（长名在前，避免「任务描述」抢先命中「总任务描述」）
const CARD_META_DEFS = [
  ["taskName", ["总任务名称", "任务名称"]],
  ["taskDescription", ["总任务描述", "任务描述"]],
  ["coverDescription", ["封面图文字描述", "封面图描述", "封面图"]]
];

// 去掉行首 markdown 装饰（标题井号/引用/列表符/序号/粗体），返回纯文本
function stripCardDecorations(line) {
  return String(line || "")
    .trim()
    .replace(/^[#>]+\s*/, "")
    .replace(/^[-*•]\s+/, "")
    .replace(/^\d+[.、)]\s*/, "")
    .replace(/^\*\*/, "")
    .replace(/\*\*$/, "")
    .trim();
}

// 标签行匹配：标签后必须紧跟 ：/:（允许粗体闭合符），返回标签后的内联内容；不匹配返回 null
function matchCardLabel(line, labels) {
  const cleaned = stripCardDecorations(line);
  for (const label of labels) {
    if (!cleaned.startsWith(label)) continue;
    const rest = cleaned.slice(label.length).replace(/^\*\*/, "").trimStart();
    if (rest === "") return "";
    if (/^[：:]/.test(rest)) return rest.replace(/^[：:]\s*/, "").trim();
  }
  return null;
}

// 卡片标题锚点：`## 卡片一：xxx` / `卡片1 · xxx` 这类标题行，返回卡片名（可为空串）；不匹配返回 null
function matchCardHeading(line) {
  const cleaned = stripCardDecorations(line);
  const match = cleaned.match(/^卡片\s*[一二三四五六七八九十0-9]{1,3}\s*(?:[：:·.\-—]\s*(.*))?$/);
  if (!match) return null;
  return (match[1] || "").replace(/\*\*$/, "").trim();
}

// 整段截取区锚点：评价标准 / 测试人格
function matchSectionAnchor(line) {
  const cleaned = stripCardDecorations(line).replace(/[：:]\s*$/, "");
  if (/^评价标准$/.test(cleaned)) return "evaluation";
  if (/^测试人格$/.test(cleaned)) return "testPersona";
  return null;
}

// Hermes 产出 cards.md → 结构化卡片包：
// { taskMeta: { taskName?, taskDescription?, coverDescription? },
//   cards: [{ name, rounds, stageDescription, opening, prompt }],
//   evaluation, testPersona, unparsed: [] }
// 规则：卡片名称标签或「## 卡片N」标题开新卡；字段内容延续到下一标签/锚点；
// 提示词优先取 ``` 代码块内原文（不含围栏）；评价标准/测试人格整段截取不拆分；
// 围栏内不识别任何锚点；无法归类的内容进 unparsed，不阻塞已解析部分。
function parseCardsDocument(text) {
  const result = { taskMeta: {}, cards: [], evaluation: "", testPersona: "", unparsed: [] };
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");

  let currentCard = null;
  let field = null;            // { type: "card"|"meta"|"section", key } 当前累积目标
  let fieldLines = [];
  let promptFenced = false;    // 提示词是否处于 ``` 围栏捕获中
  let inFence = false;         // 全局围栏状态（围栏内不识别锚点）
  let unparsedBuffer = [];

  const flushUnparsed = () => {
    const block = unparsedBuffer.join("\n").trim();
    if (block) result.unparsed.push(block);
    unparsedBuffer = [];
  };
  const flushField = () => {
    if (!field) return;
    const content = fieldLines.join("\n").replace(/^\n+|\n+$/g, "").trimEnd();
    if (field.type === "card" && currentCard) {
      if (content || !currentCard[field.key]) currentCard[field.key] = content || currentCard[field.key] || "";
    } else if (field.type === "meta") {
      if (content) result.taskMeta[field.key] = content;
    } else if (field.type === "section") {
      if (content) result[field.key] = content;
    }
    field = null;
    fieldLines = [];
    promptFenced = false;
  };
  const startCard = (name) => {
    flushField();
    flushUnparsed();
    currentCard = { name: name || "", rounds: "", stageDescription: "", opening: "", prompt: "" };
    result.cards.push(currentCard);
  };

  for (const rawLine of lines) {
    const fenceLine = /^\s*```/.test(rawLine);

    // —— 围栏处理 ——
    if (fenceLine) {
      if (field?.type === "card" && field.key === "prompt" && !fieldLines.some((item) => item.trim())) {
        // 提示词字段的第一个围栏：进入纯净捕获模式，围栏本身不进内容
        promptFenced = true;
        inFence = true;
        fieldLines = [];
        continue;
      }
      if (promptFenced) {
        // 提示词围栏闭合：字段完成，围栏不进内容
        inFence = false;
        flushField();
        continue;
      }
      inFence = !inFence;
      if (field) fieldLines.push(rawLine);
      else unparsedBuffer.push(rawLine);
      continue;
    }
    if (inFence) {
      // 围栏内内容原样累积，不做任何锚点识别
      if (field) fieldLines.push(rawLine);
      else unparsedBuffer.push(rawLine);
      continue;
    }

    // —— 锚点识别（围栏外） ——
    const sectionKey = matchSectionAnchor(rawLine);
    if (sectionKey) {
      flushField();
      flushUnparsed();
      field = { type: "section", key: sectionKey };
      fieldLines = [];
      continue;
    }

    const headingName = matchCardHeading(rawLine);
    if (headingName !== null) {
      startCard(headingName);
      continue;
    }

    let matchedLabel = false;
    for (const [key, labels] of CARD_FIELD_DEFS) {
      const inline = matchCardLabel(rawLine, labels);
      if (inline === null) continue;
      matchedLabel = true;
      if (key === "name") {
        // 卡片名称标签 = 开新卡锚点；但若当前卡刚由标题锚点开出且尚无任何字段内容，
        // 视为同一张卡的名称补充（`## 卡片一：xxx` + `卡片名称：xxx` 连用是常见格式）
        const cardIsBlank = currentCard && !currentCard.rounds && !currentCard.stageDescription
          && !currentCard.opening && !currentCard.prompt && !field;
        if (cardIsBlank) {
          currentCard.name = inline || currentCard.name;
        } else {
          startCard(inline);
        }
      } else if (currentCard) {
        flushField();
        field = { type: "card", key };
        fieldLines = inline ? [inline] : [];
      } else {
        matchedLabel = false;
      }
      break;
    }
    if (matchedLabel) continue;

    if (!currentCard && field?.type !== "section") {
      let matchedMeta = false;
      for (const [key, labels] of CARD_META_DEFS) {
        const inline = matchCardLabel(rawLine, labels);
        if (inline === null) continue;
        flushField();
        flushUnparsed();
        field = { type: "meta", key };
        fieldLines = inline ? [inline] : [];
        matchedMeta = true;
        break;
      }
      if (matchedMeta) continue;
    }

    // —— 普通内容行 ——
    if (field) {
      fieldLines.push(rawLine);
    } else if (rawLine.trim() && !/^-{3,}$/.test(rawLine.trim())) {
      unparsedBuffer.push(rawLine);
    } else if (!rawLine.trim() && unparsedBuffer.length) {
      unparsedBuffer.push(rawLine);
    }
  }
  flushField();
  flushUnparsed();

  return result;
}

window.parseCardsDocument = parseCardsDocument;

// 差异分类薄包装：注入 weeklyTasks 与 normalizeWeeklyTask，分类纯逻辑在 task-import-helpers.js
function buildTodoImportPreview(parsedTasks, unparsed) {
  return window.TaskImportHelpers.buildTodoImportPreview(parsedTasks, unparsed, weeklyTasks, normalizeWeeklyTask);
}

function setTodoPathDisplay(pathValue) {
  if (elements.prefTodoPath) elements.prefTodoPath.textContent = pathValue || "未设置";
}

function importPreviewTaskTitle(task) {
  const typeLabel = task.taskType ? taskTypeLabel(task.taskType) : "未匹配类型";
  return `${task.school}《${task.course}》 ${typeLabel}`;
}

// 任务舱状态接线总入口：横幅已删除，统一驱动 任务舱 + 状态栏芯片 + 侧边栏脉冲点 + 任务中心
function updateTaskRail(task = null) {
  let activeUpdate;
  if (!task) {
    activeUpdate = window.workbench.updateActiveTaskInfo({});
  } else {
    activeUpdate = window.workbench.updateActiveTaskInfo({
      school: task.school || "",
      course: task.course || "",
      taskType: task.taskType || "",
      taskTypeLabel: taskTypeLabel(task.taskType),
      taskId: task.id || "",
      step: pipelineState.step || task.step || "testing",
      folderPath: pipelineState.taskFolder || task.taskFolder || ""
    });
  }
  activeUpdate = Promise.resolve(activeUpdate).catch((error) => {
    console.warn("同步活动任务状态失败:", error);
    return { success: false };
  });
  renderTaskRail(task);
  updateStatusbarChip(task);
  updateSidebarPulse();
  renderTaskCenter();
  return activeUpdate;
}

const RAIL_RING_CIRCUMFERENCE = 50.27;

function railStepsHtml(currentStep) {
  const currentIndex = pipelineStepIndex(currentStep);
  return PIPELINE_STEPS.map((step, index) => {
    const state = index < currentIndex ? "done" : (index === currentIndex ? "now" : "");
    const dot = index < currentIndex ? svgIcon("check", 11) : String(index + 1);
    const desc = step.desc.replace(/(dialogue\.json|eval_report\.pdf)/g, "<code>$1</code>");
    return `
      <div class="rail-step ${state}">
        <div class="rs-dot">${dot}</div>
        <div>
          <div class="rs-name">${escapeHtml(step.name)}</div>
          <div class="rs-desc">${desc}</div>
        </div>
      </div>`;
  }).join("");
}

function isImageFile(name) {
  return /\.(png|jpe?g|webp)$/i.test(name);
}

function isTaskDocFile(name) {
  return /\.(docx?|pdf|md|txt)$/i.test(name) && !/^dialogue\.json$/i.test(name) && !/^eval_report/i.test(name);
}

function fileKindSvg(name) {
  const bodies = {
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    json: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M10 13a1.5 1.5 0 0 0 0 3"/><path d="M14 13a1.5 1.5 0 0 1 0 3"/>',
    pdf: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="13" y2="17"/>',
    word: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M8 13l1.5 5L12 13l2.5 5L16 13"/>',
    other: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'
  };
  const kind = isImageFile(name) ? "image"
    : /\.json$/i.test(name) ? "json"
    : /\.pdf$/i.test(name) ? "pdf"
    : /\.docx?$/i.test(name) ? "word"
    : "other";
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${bodies[kind]}</svg>`;
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatFileTime(mtime) {
  const date = new Date(mtime);
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function railActionButton({ title, svg, onClick, danger = false }) {
  const button = document.createElement("button");
  button.className = `ra-act${danger ? " danger" : ""}`;
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.innerHTML = svg;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

async function syncTaskArtifactPathAfterFileAction(previousPath, nextPath = "") {
  const affected = weeklyTasks.filter((task) =>
    pathLikeEqual(task.chatLogPath, previousPath) || pathLikeEqual(task.reportPath, previousPath)
  );
  for (const task of affected) {
    const patch = {};
    if (pathLikeEqual(task.chatLogPath, previousPath)) patch.chatLogPath = nextPath;
    if (pathLikeEqual(task.reportPath, previousPath)) patch.reportPath = nextPath;
    if (Object.keys(patch).length) await updateTaskFields(task.id, patch);
    taskArtifactCache.delete(task.id);
    scheduleArtifactRefresh(task.id, { force: true });
  }
}

async function runTaskFileAction(action, file) {
  if (action === "copy") {
    try {
      await navigator.clipboard.writeText(file.path);
      showToast("绝对路径已复制", "success");
    } catch {
      showToast("复制路径失败", "error");
    }
    return;
  }
  if (action === "crop") {
    const result = await window.workbench.cropImage(file.path);
    if (result?.ok) {
      const outName = String(result.path || "").split(/[\\/]/).pop() || file.name;
      const converted = /\.webp$/i.test(file.name) && /\.png$/i.test(outName);
      showToast(converted ? `裁切完成并覆盖为 ${outName}` : `裁切完成并已覆盖 ${outName}`, "success");
    } else {
      showToast(`裁切失败：${result?.error || "未知错误"}`, "error");
    }
    refreshRailTray();
    return;
  }
  if (action === "rename") {
    const nextName = window.prompt("重命名为：", file.name);
    if (nextName === null) return;
    const trimmed = String(nextName).trim();
    if (!trimmed) {
      showToast("文件名不能为空", "error");
      return;
    }
    if (trimmed === file.name) return;
    if (/[\\/:*?"<>|]/.test(trimmed) || trimmed === "." || trimmed === "..") {
      showToast("文件名含非法字符", "error");
      return;
    }
    const result = await window.workbench.taskFileAction("rename", file.path, { newName: trimmed });
    if (result?.ok) {
      await syncTaskArtifactPathAfterFileAction(file.path, result.path || "");
      showToast(`已重命名为 ${result.name || trimmed}`, "success");
      refreshRailTray();
    } else {
      showToast(`重命名失败：${result?.error || "未知错误"}`, "error");
    }
    return;
  }
  if (action === "delete" && !window.confirm(`确认删除 ${file.name}？此操作不可恢复。`)) return;
  const result = await window.workbench.taskFileAction(action, file.path);
  const ok = result === true || result?.ok === true;
  if (!ok) {
    showToast(result?.error ? `文件操作失败：${result.error}` : "文件操作失败（文件可能已不存在）", "error");
  } else if (action === "delete") {
    await syncTaskArtifactPathAfterFileAction(file.path, "");
    showToast(`已删除 ${file.name}`, "success");
  }
  if (action === "delete") refreshRailTray();
}

// 托盘文件行：图标 + 名称 + 大小/时间 + 悬停操作区
function railFileRow(file, { badge = "", waiting = false } = {}) {
  const row = document.createElement("div");
  row.className = `rail-artifact ${waiting ? "waiting" : "ready"}`;
  row.innerHTML = `
    <span class="ra-ico">${fileKindSvg(file.name)}</span>
    <span class="ra-info">
      <span class="ra-name">${escapeHtml(file.name)}</span>
      <span class="ra-sub">${escapeHtml(file.sub)}</span>
    </span>
  `;
  if (badge) {
    const badgeEl = document.createElement("span");
    badgeEl.className = "ra-badge";
    badgeEl.textContent = badge;
    row.append(badgeEl);
  }
  if (!waiting) {
    const actions = document.createElement("span");
    actions.className = "ra-actions";
    actions.append(
      railActionButton({
        title: "打开",
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
        onClick: () => runTaskFileAction("open", file)
      }),
      railActionButton({
        title: "在资源管理器中定位",
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
        onClick: () => runTaskFileAction("reveal", file)
      }),
      railActionButton({
        title: "复制绝对路径",
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        onClick: () => runTaskFileAction("copy", file)
      }),
      railActionButton({
        title: "重命名",
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>',
        onClick: () => runTaskFileAction("rename", file)
      })
    );
    if (isImageFile(file.name)) {
      actions.append(railActionButton({
        title: "裁切去水印",
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>',
        onClick: () => runTaskFileAction("crop", file)
      }));
    }
    actions.append(
      railActionButton({
        title: "删除",
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        onClick: () => runTaskFileAction("delete", file),
        danger: true
      })
    );
    row.append(actions);
  }
  return row;
}

let railTrayToken = 0;

// 任务文件托盘：关键产物置顶（含就绪/等待徽章），其余文件按修改时间倒序
async function renderRailTray(task) {
  const folder = pipelineState.taskFolder || task.taskFolder || "";
  const token = ++railTrayToken;
  let files = [];
  if (folder) {
    try {
      files = (await window.workbench.listTaskFiles(folder)) || [];
    } catch (error) {
      console.warn("读取任务文件托盘失败:", error);
    }
  }
  if (token !== railTrayToken || !elements.railArtifacts) return;

  const docFile = files.find((file) => isTaskDocFile(file.name));
  const chatFile = files.find((file) => /^dialogue\.json$/i.test(file.name));
  const reportFile = files.find((file) => /^eval_report/i.test(file.name));
  const keyPaths = new Set([docFile, chatFile, reportFile].filter(Boolean).map((file) => file.path));

  elements.railArtifacts.replaceChildren();
  const pinned = [
    { file: docFile, placeholder: "任务文档", waitSub: folder ? "任务文件夹内未检测到文档" : "任务文件夹未创建" },
    { file: chatFile, placeholder: "dialogue.json", waitSub: "本地测试下载后归档" },
    { file: reportFile, placeholder: "eval_report.pdf", waitSub: "评估平台报告自动拦截" }
  ];
  for (const item of pinned) {
    if (item.file) {
      elements.railArtifacts.append(railFileRow(
        { ...item.file, sub: `${formatFileSize(item.file.size)} · ${formatFileTime(item.file.mtime)}` },
        { badge: "就绪" }
      ));
    } else {
      elements.railArtifacts.append(railFileRow(
        { name: item.placeholder, sub: item.waitSub },
        { badge: "等待", waiting: true }
      ));
    }
  }

  const rest = files
    .filter((file) => !keyPaths.has(file.path))
    .sort((a, b) => b.mtime - a.mtime);
  for (const file of rest) {
    elements.railArtifacts.append(railFileRow(
      { ...file, sub: `${formatFileSize(file.size)} · ${formatFileTime(file.mtime)}` }
    ));
  }

  // 卡片舱：托盘识别到 cards.md 自动解析（mtime 未变不重渲）
  const cardsFile = files.find((file) => /^cards\.md$/i.test(file.name));
  syncRailCards(task, cardsFile || null);
}

// 托盘单独刷新（fs.watch 推送 / 文件操作后调用，不重渲整个任务舱）
function refreshRailTray() {
  if (!pipelineState.active) return;
  const task = weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId);
  if (task) renderRailTray(task);
}

// ===== 卡片舱（V3.4 P0）：cards.md → 逐字段一键复制 =====
const CARD_FIELD_LABEL_TEXT = {
  name: "卡片名称",
  rounds: "建议轮次",
  stageDescription: "阶段描述",
  opening: "开场白",
  prompt: "提示词"
};
let railCardsState = { taskId: null, parsed: null, mtime: 0, missing: true, error: "" };
let railCardsStreamOn = false;
let railCardsGenerating = false;

// cards.md 同步：mtime 未变不重渲（保留折叠/高亮状态）；force = 手动「重新解析」
async function syncRailCards(task, cardsFile, force = false) {
  if (!elements.railCards) return;
  if (!cardsFile) {
    if (railCardsState.taskId === task.id && railCardsState.missing && !force) return;
    railCardsState = { taskId: task.id, parsed: null, mtime: 0, missing: true, error: "" };
    renderRailCards(task);
    return;
  }
  if (!force && railCardsState.taskId === task.id && railCardsState.parsed && railCardsState.mtime === cardsFile.mtime) return;
  let result = null;
  try {
    result = await window.workbench.readTaskTextFile(cardsFile.path);
  } catch (error) {
    console.error("读取 cards.md 失败:", error);
  }
  if (!result?.ok) {
    railCardsState = { taskId: task.id, parsed: null, mtime: 0, missing: false, error: result?.error || "读取失败" };
  } else {
    railCardsState = { taskId: task.id, parsed: parseCardsDocument(result.text), mtime: cardsFile.mtime, missing: false, error: "" };
  }
  renderRailCards(task);
}

function cardFieldCopied(task, key) {
  return Boolean(task?.cardCopied?.[key]);
}

async function copyCardField(task, key, text, row, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    console.error("复制字段失败:", error);
    showToast("复制失败，请重试", "error");
    return;
  }
  const original = button.textContent;
  button.textContent = "✓";
  button.classList.add("ok");
  setTimeout(() => {
    button.textContent = original;
    button.classList.remove("ok");
  }, 2000);
  row.classList.add("copied");
  // 已复制状态持久化到任务数据（重启不丢，任务结束时清空）
  const copied = { ...(task.cardCopied || {}), [key]: true };
  await updateTaskFields(task.id, { cardCopied: copied });
  updateCardStreamHighlight(true);
}

// 流式模式：高亮第一个未复制字段；复制后推进；全部完成提示
function updateCardStreamHighlight(announceDone = false) {
  if (!elements.railCards) return;
  const rows = [...elements.railCards.querySelectorAll(".rc-row")];
  rows.forEach((row) => row.classList.remove("stream-now"));
  if (!railCardsStreamOn || !rows.length) return;
  const next = rows.find((row) => !row.classList.contains("copied"));
  if (!next) {
    if (announceDone) showToast("全部字段已复制完成，可以去平台逐项粘贴收尾了", "success");
    return;
  }
  const wrap = next.closest("details");
  if (wrap) wrap.open = true;
  next.classList.add("stream-now");
  next.scrollIntoView({ block: "center", behavior: "smooth" });
}

// 单个字段行：字段名 + 单行预览 + （开场白字符徽章） + 复制按钮
function railCardFieldRow(task, key, label, text) {
  const row = document.createElement("div");
  row.className = `rc-row${cardFieldCopied(task, key) ? " copied" : ""}`;
  row.dataset.key = key;

  const labelEl = document.createElement("span");
  labelEl.className = "rc-label";
  labelEl.textContent = label;

  const preview = document.createElement("span");
  preview.className = "rc-preview";
  preview.textContent = text ? text.replace(/\s+/g, " ").trim() : "（空）";
  preview.title = text ? "完整内容以复制为准（预览单行截断）" : "该字段未解析到内容";

  row.append(labelEl, preview);

  if (label === CARD_FIELD_LABEL_TEXT.opening && text) {
    const badge = document.createElement("span");
    badge.className = `rc-badge${text.length > 200 ? " over" : ""}`;
    badge.textContent = `${text.length} 字`;
    badge.title = text.length > 200 ? "超过平台 200 字符限制" : "平台限制 200 字符";
    row.append(badge);
  }

  const copyBtn = document.createElement("button");
  copyBtn.className = "rc-copy";
  copyBtn.type = "button";
  copyBtn.textContent = "复制";
  copyBtn.disabled = !text;
  copyBtn.addEventListener("click", () => copyCardField(task, key, text, row, copyBtn));
  row.append(copyBtn);
  return row;
}

function renderRailCards(task) {
  if (!elements.railCards) return;
  elements.railCards.replaceChildren();

  if (railCardsState.error) {
    const errorEl = document.createElement("div");
    errorEl.className = "rc-guide error";
    errorEl.textContent = `cards.md 读取失败：${railCardsState.error}`;
    elements.railCards.append(errorEl);
    return;
  }
  if (railCardsState.missing || !railCardsState.parsed) {
    const guide = document.createElement("div");
    guide.className = "rc-guide";
    guide.textContent = "将 Hermes 产出保存为 cards.md 到任务文件夹，卡片舱将自动解析为逐字段复制清单。";
    elements.railCards.append(guide);
    return;
  }

  const parsed = railCardsState.parsed;

  // 总任务级字段（任务描述/封面图描述/评价标准/测试人格）置顶
  const metaRows = [
    ["meta:taskName", "任务名称", parsed.taskMeta.taskName],
    ["meta:taskDescription", "任务描述", parsed.taskMeta.taskDescription],
    ["meta:coverDescription", "封面图描述", parsed.taskMeta.coverDescription],
    ["meta:evaluation", "评价标准", parsed.evaluation],
    ["meta:testPersona", "测试人格", parsed.testPersona]
  ].filter(([, , text]) => text);
  if (metaRows.length) {
    const metaWrap = document.createElement("div");
    metaWrap.className = "rc-meta";
    for (const [key, label, text] of metaRows) {
      metaWrap.append(railCardFieldRow(task, key, label, text));
    }
    elements.railCards.append(metaWrap);
  }

  parsed.cards.forEach((card, index) => {
    const wrap = document.createElement("details");
    wrap.className = "rc-card";
    if (index === 0) wrap.open = true;
    const summary = document.createElement("summary");
    summary.textContent = `卡片${index + 1} · ${card.name || "未命名"}`;
    const fields = document.createElement("div");
    fields.className = "rc-fields";
    for (const fieldKey of Object.keys(CARD_FIELD_LABEL_TEXT)) {
      fields.append(railCardFieldRow(task, `card:${index}:${fieldKey}`, CARD_FIELD_LABEL_TEXT[fieldKey], card[fieldKey]));
    }
    wrap.append(summary, fields);
    elements.railCards.append(wrap);
  });

  if (!parsed.cards.length && !metaRows.length) {
    const empty = document.createElement("div");
    empty.className = "rc-guide";
    empty.textContent = "cards.md 中未识别到卡片字段，请检查格式（卡片名称/建议轮次/阶段描述/开场白/提示词）。";
    elements.railCards.append(empty);
  }

  if (parsed.unparsed.length) {
    const unparsedWrap = document.createElement("details");
    unparsedWrap.className = "rc-unparsed";
    const summary = document.createElement("summary");
    summary.textContent = `未识别内容 ${parsed.unparsed.length} 段（不阻塞已解析卡片）`;
    unparsedWrap.append(summary);
    for (const block of parsed.unparsed) {
      const pre = document.createElement("pre");
      pre.textContent = block;
      unparsedWrap.append(pre);
    }
    elements.railCards.append(unparsedWrap);
  }

  updateCardStreamHighlight();
}

function setRailCardsGenerating(busy) {
  railCardsGenerating = Boolean(busy);
  const button = elements.railCardsGenerate;
  if (!button) return;
  button.textContent = railCardsGenerating ? "×" : "✦";
  button.title = railCardsGenerating ? "取消生成 cards.md" : "从 Markdown/TXT 剧本生成 cards.md";
  button.setAttribute("aria-label", button.title);
}

async function generateCardsFromScript() {
  if (railCardsGenerating) {
    await window.workbench.cancelCardsGeneration?.();
    return;
  }
  if (!pipelineState.active) {
    showToast("请先执行并激活一个任务", "error");
    return;
  }
  const task = weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId);
  const folder = pipelineState.taskFolder || task?.taskFolder || "";
  if (!task || !folder) {
    showToast("当前任务没有可用的任务文件夹", "error");
    return;
  }

  setRailCardsGenerating(true);
  showToast("请选择 Markdown/TXT 剧本，正在准备生成…", "success");
  try {
    const result = await window.workbench.generateCardsFromScript({
      taskFolder: folder,
      taskName: task.course || "",
      taskDescription: task.note || ""
    });
    if (result?.canceled) return;
    if (result?.cancelled) {
      showToast("已取消 cards.md 生成", "success");
      return;
    }
    if (!result?.ok) {
      showToast(result?.error || "生成 cards.md 失败", "error");
      return;
    }

    const content = String(result.content || "");
    const parsed = parseCardsDocument(content);
    const invalidCard = parsed.cards.find((card) => !card.name.trim() || !card.prompt.trim());
    if (!parsed.cards.length || invalidCard) {
      showToast("模型返回内容未形成可用卡片，未写入 cards.md", "error");
      return;
    }

    let saved = await window.workbench.saveGeneratedCards({ taskFolder: folder, content });
    if (saved?.error === "already-exists") {
      if (!window.confirm("当前任务已有 cards.md，确认覆盖吗？")) return;
      saved = await window.workbench.saveGeneratedCards({ taskFolder: folder, content, overwrite: true });
    }
    if (!saved?.ok) {
      showToast(saved?.error || "保存 cards.md 失败", "error");
      return;
    }

    let files = [];
    try {
      files = (await window.workbench.listTaskFiles(folder)) || [];
    } catch (error) {
      console.warn("生成后读取任务文件失败:", error);
    }
    const cardsFile = files.find((file) => /^cards\.md$/i.test(file.name));
    await syncRailCards(task, cardsFile || null, true);
    scheduleArtifactRefresh(task.id, { force: true });
    showToast(`已生成 cards.md：${parsed.cards.length} 张卡片`, "success");
  } catch (error) {
    console.error("生成 cards.md 失败:", error);
    showToast(`生成 cards.md 失败：${error?.message || error}`, "error");
  } finally {
    setRailCardsGenerating(false);
  }
}

// 任务舱渲染：展开态主体 + 收起态把手；无活动任务时整体隐藏
function renderTaskRail(task = null) {
  const active = Boolean(task && pipelineState.active);
  elements.appShell.classList.toggle("rail-open", active && !taskRailCollapsed);
  elements.appShell.classList.toggle("rail-collapsed", active && taskRailCollapsed);
  if (!active) return;

  const index = pipelineStepIndex(pipelineState.step);
  const stepNumber = index + 1;
  const stepName = PIPELINE_STEPS[index]?.name || "";

  elements.railTitle.textContent = `${task.school || ""} · ${task.course || ""}`;
  elements.railStepBadge.textContent = `步骤 ${stepNumber}/${PIPELINE_STEPS.length} · ${stepName}`;
  elements.railOwner.textContent = `负责人 ${task.owner || "未指定"}`;
  elements.railSteps.innerHTML = railStepsHtml(pipelineState.step);
  renderRailTray(task);

  const reportReady = Boolean(pipelineState.reportPath || task.reportPath);
  elements.railHermes.disabled = !reportReady;
  elements.railHermes.title = reportReady ? "将产物路径载入 Hermes 输入框" : "捕获报告后激活";

  elements.railRingBar.style.strokeDashoffset =
    String(RAIL_RING_CIRCUMFERENCE * (1 - stepNumber / PIPELINE_STEPS.length));
  elements.railHandleText.textContent = `任务 ${stepNumber}/${PIPELINE_STEPS.length}`;
}

function expandTaskRail() {
  if (!pipelineState.active) return;
  if (window.innerWidth <= 1050 && elements.appShell.classList.contains("right-sidebar-open")) {
    toggleRightSidebar(false);
  }
  taskRailCollapsed = false;
  saveWorkspaceState();
  renderTaskRail(weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId) || null);
}

function collapseTaskRail() {
  taskRailCollapsed = true;
  saveWorkspaceState();
  renderTaskRail(weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId) || null);
}

// 学校名缩写：去掉常见后缀，保留前 6 个字符
function schoolShortName(school = "") {
  const trimmed = school.replace(/(职业技术学院|职业学院|大学|学院)$/, "") || school;
  return trimmed.slice(0, 6);
}

function updateStatusbarChip(task = null) {
  const active = Boolean(task && pipelineState.active);
  elements.sbTaskChip.hidden = !active;
  if (!active) {
    elements.sbTaskChipText.textContent = "";
    return;
  }
  const index = pipelineStepIndex(pipelineState.step);
  const stepName = PIPELINE_STEPS[index]?.name || "";
  elements.sbTaskChipText.textContent =
    `${schoolShortName(task.school)} · ${task.course || ""} — ${stepName} ${index + 1}/${PIPELINE_STEPS.length}`;
}

// 结束询问改为居中 dialog 三出口：已提交（completed）/ 未提交（unsubmitted）/ 取消（任务继续运行）
function finishActiveTask() {
  if (!pipelineState.active || !pipelineState.taskId) return;
  const task = weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId);
  const activeIndex = pipelineState.activeSubtaskIndex;
  if (task && activeIndex) {
    const label = `子任务 ${activeIndex}/${Math.max(1, Number(task.quantity) || 1)}`;
    const description = elements.finishTaskDialog?.querySelector(".helper-text");
    if (description) description.textContent = `${label} 已完成测试，是否已提交平台？仅结束当前子任务，其他子任务保持原状态。`;
  }
  elements.finishTaskDialog?.showModal();
}

async function completeActiveTask(submitted) {
  const taskId = pipelineState.taskId;
  const task = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (!task) return;
  const folderPath = pipelineState.taskFolder || task.taskFolder || "";
  const activeSubtaskIndex = pipelineState.activeSubtaskIndex || nextRunnableSubtaskIndex(task);
  const subtasks = taskSubtasks(task);
  if (!activeSubtaskIndex || !subtasks.some((subtask) => subtask.index === activeSubtaskIndex)) return;
  taskTransitionGeneration += 1;
  const previousTask = JSON.parse(JSON.stringify(task));
  const nextSubtasks = updateSubtaskStatus(task, activeSubtaskIndex, submitted ? "done" : "unconfirmed");
  const allSubtasksDone = nextSubtasks.every((subtask) => subtask.status === "done");
  // 单个任务沿用原有“未提交”终态；多个子任务只有全部完成才清理总任务。
  const terminal = allSubtasksDone || (!submitted && nextSubtasks.length === 1);
  Object.assign(task, {
    status: allSubtasksDone ? "completed" : (terminal ? "unsubmitted" : "paused"),
    cleanupPending: Boolean(folderPath && terminal),
    cardCopied: terminal ? {} : task.cardCopied,
    subtasks: nextSubtasks
  });
  if (!folderPath && terminal) {
    task.chatLogPath = "";
    task.reportPath = "";
    task.taskFolder = "";
  }
  try {
    await persistWeeklyTasks();
  } catch (error) {
    Object.assign(task, previousTask);
    console.error("保存任务结束状态失败:", error);
    showToast("无法保存任务结束状态，临时文件未清理", "error");
    return;
  }
  pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
  await updateTaskRail(null);

  if (!terminal) {
    showToast(`子任务 ${activeSubtaskIndex} 已${submitted ? "完成" : "标记为待确认"}，其他子任务仍可单独执行`, "success");
    return;
  }

  const cleaned = !folderPath || await window.workbench.cleanupTaskFolder(folderPath).catch(() => false);
  if (!cleaned) {
    showToast("任务已结束；临时文件清理失败，应用下次启动会重试", "error");
    return;
  }
  const savedTask = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (savedTask) {
    Object.assign(savedTask, {
      cleanupPending: false,
      chatLogPath: "",
      reportPath: "",
      taskFolder: ""
    });
    try {
      await persistWeeklyTasks();
    } catch (error) {
      console.error("确认临时文件清理状态失败:", error);
      showToast("临时文件已清理；状态将在下次启动时自动核对", "error");
      return;
    }
  }
  showToast(submitted ? "任务已完成，临时文件已清理" : "任务已标记为未提交，临时文件已清理", "success");
}

// 任务表单：居中 dialog（复用原字段与校验）
function openTaskForm(task = null) {
  resetTaskForm();
  if (task) {
    document.querySelector("#task-id").value = task.id;
    document.querySelector("#task-school").value = task.school || "";
    document.querySelector("#task-course").value = task.course || "";
    document.querySelector("#task-type").value = task.taskType || "capability-setup";
    elements.taskStatus.value = ["pending", "paused", "unsubmitted", "completed"].includes(task.status)
      ? task.status
      : "pending";
    document.querySelector("#task-quantity").value = Number(task.quantity) || 1;
    document.querySelector("#task-owner").value = task.owner || "";
    if (document.querySelector("#task-due-date")) {
      document.querySelector("#task-due-date").value = normalizeDueDate(task.dueDate);
    }
    elements.taskFormTitle.textContent = "编辑任务";
  } else if (document.querySelector("#task-due-date")) {
    document.querySelector("#task-due-date").value = defaultDueDateForWeek();
  }
  elements.taskDialog.showModal();
  document.querySelector("#task-school").focus();
}

function closeTaskForm() {
  elements.taskDialog.close();
  resetTaskForm();
}

function resetTaskForm() {
  elements.taskForm?.reset();
  document.querySelector("#task-id").value = "";
  elements.taskStatus.value = "pending";
  document.querySelector("#task-quantity").value = "1";
  document.querySelector("#task-type").value = "capability-setup";
  if (document.querySelector("#task-due-date")) {
    document.querySelector("#task-due-date").value = defaultDueDateForWeek();
  }
  if (elements.taskFormTitle) elements.taskFormTitle.textContent = "添加任务";
}

function normalizeWeeklyTask(task = {}) {
  const quantity = Math.max(1, Number(task.quantity) || 1);
  const status = task.status || "pending";
  const completedAtRaw = String(task.completedAt || "").trim();
  const completedAt = status === "completed"
    ? (completedAtRaw || new Date().toISOString())
    : "";
  return {
    id: task.id || `task-${Date.now()}`,
    school: task.school || "",
    course: task.course || "",
    // 允许空字符串（txt 导入未匹配到类型时留空，预览中标黄提醒）
    taskType: typeof task.taskType === "string" ? task.taskType : "capability-setup",
    quantity,
    status,
    owner: task.owner || "",
    weekday: TODO_WEEKDAYS.includes(task.weekday) ? task.weekday : "",
    note: task.note || "",
    // 完成时限：YYYY-MM-DD；缺省为本 ISO 周周日
    dueDate: normalizeDueDate(task.dueDate),
    // 完成时间：仅 completed 保留；用于跨周清理归属
    completedAt,
    // 同 dueDate 下稳定排序；拖拽重排时写入
    sortKey: Number.isFinite(Number(task.sortKey)) ? Number(task.sortKey) : 0,
    subtasks: normalizeSubtasks(task.subtasks, quantity),
    chatLogPath: task.chatLogPath || "",
    reportPath: task.reportPath || "",
    taskFolder: task.taskFolder || "",
    step: normalizePipelineStep(task.step),
    cleanupPending: Boolean(task.cleanupPending),
    deletePending: Boolean(task.deletePending),
    // 归档：仅影响任务中心默认列表与写回，不改 status / 产物路径
    archived: Boolean(task.archived),
    // 卡片舱「已复制」状态（V3.4）：fieldKey → true，任务结束时清空
    cardCopied: task.cardCopied && typeof task.cardCopied === "object" ? task.cardCopied : {}
  };
}

function markAllSubtasksDone(subtasks, quantity) {
  return normalizeSubtasks(subtasks, quantity).map((subtask) => ({ ...subtask, status: "done" }));
}

function weekdayRank(weekday) {
  const index = TODO_WEEKDAYS.indexOf(weekday);
  return index >= 0 ? index : TODO_WEEKDAYS.length;
}

function sortTasksByWeekday(tasks) {
  // 兼容旧调用名：任务中心现按 dueDate + sortKey 排序
  return sortTasksForLane(tasks);
}

function nextSubtaskStatus(status) {
  return status === "pending" ? "done" : status === "done" ? "unconfirmed" : status === "unconfirmed" ? "pending" : "running";
}

function subtaskStatusLabel(status) {
  return {
    pending: "待做",
    running: "进行中",
    done: "已完成",
    unconfirmed: "待确认"
  }[status] || "待做";
}

function taskSubtasks(task) {
  return normalizeSubtasks(task?.subtasks, task?.quantity);
}

function runningSubtaskIndex(task) {
  return taskSubtasks(task).find((subtask) => subtask.status === "running")?.index || null;
}

function nextRunnableSubtaskIndex(task) {
  const subtasks = taskSubtasks(task);
  return runningSubtaskIndex(task)
    || subtasks.find((subtask) => ["pending", "unconfirmed"].includes(subtask.status))?.index
    || null;
}

function updateSubtaskStatus(task, index, status) {
  return taskSubtasks(task).map((subtask) =>
    subtask.index === index ? { ...subtask, status } : subtask
  );
}

function subtasksForTaskStatus(subtasks, previousStatus, nextStatus) {
  const normalized = normalizeSubtasks(subtasks, subtasks?.length);
  if (nextStatus === "completed") return normalized.map((subtask) => ({ ...subtask, status: "done" }));
  if (nextStatus === "pending" && ["completed", "unsubmitted"].includes(previousStatus)) {
    return normalized.map((subtask) => ({ ...subtask, status: "pending" }));
  }
  if (!["paused", "running", "evaluating"].includes(nextStatus)) {
    return normalized.map((subtask) => subtask.status === "running" ? { ...subtask, status: "pending" } : subtask);
  }
  return normalized;
}

async function persistWeeklyTasks() {
  if (!weeklyTasksLoadedSuccessfully) {
    throw new Error("Task data was not loaded successfully; refusing to overwrite it");
  }
  weeklyTasks = await window.workbench.writeWeeklyTasks(weeklyTasks.map(normalizeWeeklyTask));
  renderTaskCenter();
}

async function loadWeeklyTasks() {
  try {
    const rawTasks = await window.workbench.readWeeklyTasks();
    const importedCompletedNeedStamp = Array.isArray(rawTasks)
      && rawTasks.some((task) => String(task?.status || "") === "completed" && !String(task?.completedAt || "").trim());
    weeklyTasks = (Array.isArray(rawTasks) ? rawTasks : []).map(normalizeWeeklyTask);
    weeklyTasksLoadedSuccessfully = true;
    let reconciled = importedCompletedNeedStamp;
    const retainedTasks = [];
    for (const task of weeklyTasks) {
      if (task.deletePending) {
        const cleaned = !task.taskFolder
          || await window.workbench.cleanupTaskFolder(task.taskFolder).catch(() => false);
        if (cleaned) {
          reconciled = true;
          continue;
        }
      }
      if (task.cleanupPending) {
        const cleaned = !task.taskFolder
          || await window.workbench.cleanupTaskFolder(task.taskFolder).catch(() => false);
        if (cleaned) {
          task.cleanupPending = false;
          task.chatLogPath = "";
          task.reportPath = "";
          task.taskFolder = "";
          reconciled = true;
        }
      }
      if (["running", "evaluating"].includes(task.status)) {
        task.status = "paused";
        reconciled = true;
      }
      retainedTasks.push(task);
    }
    weeklyTasks = retainedTasks;

    // 跨周清理：仅移除上周及更早的已完成记录（不删文件夹）
    const purge = purgeCompletedFromPreviousWeeks(weeklyTasks, isoWeekKeyFromDate(new Date()));
    if (purge.removed.length) {
      weeklyTasks = purge.kept;
      reconciled = true;
    }

    if (reconciled) await persistWeeklyTasks();
    if (purge.removed.length) {
      showToast(`已清理 ${purge.removed.length} 条上周及更早的已完成任务`, "success");
    }
  } catch (error) {
    weeklyTasksLoadedSuccessfully = false;
    console.error("读取任务列表失败:", error);
    weeklyTasks = [];
    showToast("读取任务列表失败", "error");
  }
  renderTaskCenter();
}

function getIsoWeekNumber(date = new Date()) {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNumber = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  return Math.ceil(((target - yearStart) / 86400000 + 1) / 7);
}

// 任务当前进度：返回 { index, label, ratio, barClass }
const REPORT_STATUS_LABELS = {
  pending: "未开始",
  running: "进行中",
  evaluating: "进行中",
  paused: "已暂停",
  unsubmitted: "已完成，未提交",
  completed: "已完成"
};

let weeklyReportDirty = false;

function reportItemId(prefix = "item") {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

let weeklyReportDefaults = { author: "", titlePattern: "" };

function normalizeWeeklyReportDefaults(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    author: String(source.author || "").trim().slice(0, 80),
    titlePattern: String(source.titlePattern || "").trim().slice(0, 120)
  };
}

function applyReportTitlePattern(periodKey, pattern = "") {
  const key = String(periodKey || currentReportPeriod());
  const monday = dateFromReportPeriod(key);
  const weekOfMonth = Math.floor((monday.getUTCDate() - 1) / 7) + 1;
  const year = monday.getUTCFullYear();
  const month = monday.getUTCMonth() + 1;
  const isoWeek = String(getIsoWeekNumber(monday)).padStart(2, "0");
  const trimmed = String(pattern || "").trim();
  if (!trimmed) return `M${month}W${weekOfMonth}周报`;
  return trimmed
    .replaceAll("{period}", key)
    .replaceAll("{year}", String(year))
    .replaceAll("{isoWeek}", isoWeek)
    .replaceAll("{month}", String(month))
    .replaceAll("{weekOfMonth}", String(weekOfMonth));
}

function shiftReportPeriod(periodKey, deltaWeeks = 0) {
  const monday = dateFromReportPeriod(periodKey);
  monday.setUTCDate(monday.getUTCDate() + Number(deltaWeeks || 0) * 7);
  return currentReportPeriod(new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate()));
}

async function loadWeeklyReportDefaults() {
  try {
    const prefs = await window.workbench.getWorkbenchPrefs();
    weeklyReportDefaults = normalizeWeeklyReportDefaults(prefs?.weeklyReportDefaults);
  } catch (error) {
    weeklyReportDefaults = { author: "", titlePattern: "" };
    console.error("读取周报默认偏好失败:", error);
  }
  return weeklyReportDefaults;
}

async function saveWeeklyReportDefaults(partial = {}) {
  const next = normalizeWeeklyReportDefaults({ ...weeklyReportDefaults, ...partial });
  const prefs = await window.workbench.setWorkbenchPrefs({ weeklyReportDefaults: next });
  weeklyReportDefaults = normalizeWeeklyReportDefaults(prefs?.weeklyReportDefaults || next);
  return weeklyReportDefaults;
}

function currentReportPeriod(date = new Date()) {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNumber = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNumber);
  return `${target.getUTCFullYear()}-W${String(getIsoWeekNumber(date)).padStart(2, "0")}`;
}

function dateFromReportPeriod(periodKey) {
  const match = /^(\d{4})-W(\d{2})$/.exec(String(periodKey || ""));
  if (!match) return new Date();
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - jan4Day + 1 + (week - 1) * 7);
  return monday;
}

function reportTitleForPeriod(periodKey) {
  return applyReportTitlePattern(periodKey, weeklyReportDefaults.titlePattern);
}

function reportDateRangeForPeriod(periodKey) {
  const monday = dateFromReportPeriod(periodKey);
  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const format = (date) => `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
  return `${format(monday)} - ${format(sunday)}`;
}

function normalizeReportRow(row = {}) {
  return {
    id: row.id || reportItemId("row"),
    sourceTaskId: row.sourceTaskId || "",
    course: String(row.course || ""),
    school: String(row.school || ""),
    taskName: String(row.taskName || ""),
    progress: String(row.progress || "0%"),
    quantity: String(row.quantity || "1"),
    status: String(row.status || "未开始"),
    note: String(row.note || "")
  };
}

function normalizeWeeklyReport(report = {}) {
  const periodKey = /^\d{4}-W\d{2}$/.test(String(report.periodKey || ""))
    ? String(report.periodKey)
    : currentReportPeriod();
  return {
    id: report.id || `report-${periodKey}`,
    periodKey,
    title: String(report.title || reportTitleForPeriod(periodKey)),
    author: String(report.author || ""),
    dateRange: String(report.dateRange || reportDateRangeForPeriod(periodKey)),
    rows: Array.isArray(report.rows) ? report.rows.map(normalizeReportRow) : [],
    nonQuantified: Array.isArray(report.nonQuantified)
      ? report.nonQuantified.map((item) => ({ id: item.id || reportItemId("note"), text: String(item.text || "") }))
      : [],
    issues: Array.isArray(report.issues)
      ? report.issues.map((item) => ({ id: item.id || reportItemId("issue"), text: String(item.text || "") }))
      : [],
    createdAt: report.createdAt || new Date().toISOString(),
    updatedAt: report.updatedAt || new Date().toISOString()
  };
}

function newWeeklyReport(periodKey = currentReportPeriod()) {
  return normalizeWeeklyReport({
    id: `report-${periodKey}`,
    periodKey,
    title: reportTitleForPeriod(periodKey),
    author: weeklyReportDefaults.author || "",
    dateRange: reportDateRangeForPeriod(periodKey)
  });
}

window.applyReportTitlePattern = applyReportTitlePattern;
window.shiftReportPeriod = shiftReportPeriod;
window.normalizeWeeklyReportDefaults = normalizeWeeklyReportDefaults;

function taskReportProgress(task) {
  const subtasks = taskSubtasks(task);
  const done = subtasks.filter((subtask) => subtask.status === "done").length;
  return `${Math.round((done / Math.max(1, subtasks.length)) * 100)}%`;
}

function reportRowFromTask(task, existingRow = null) {
  return normalizeReportRow({
    id: existingRow?.id || reportItemId("row"),
    sourceTaskId: task.id,
    course: task.course,
    school: task.school,
    taskName: taskTypeLabel(task.taskType),
    progress: taskReportProgress(task),
    quantity: task.quantity,
    status: existingRow?.status || REPORT_STATUS_LABELS[task.status] || "未开始",
    note: existingRow?.note || task.note || ""
  });
}

function taskBelongsToReportPeriod(task, periodKey) {
  const explicitPeriod = String(task?.periodKey || "").trim();
  if (explicitPeriod) return explicitPeriod === periodKey;
  return isoWeekKeyFromYmd(task?.dueDate) === periodKey;
}

function generateReportRowsFromTasks(report) {
  const rows = Array.isArray(report?.rows) ? report.rows : [];
  const existingByTaskId = new Map(
    rows.filter((row) => row.sourceTaskId).map((row) => [row.sourceTaskId, row])
  );
  const reportTasks = weeklyTasks.filter((task) => taskBelongsToReportPeriod(task, report.periodKey));
  const generated = reportTasks.map((task) => reportRowFromTask(task, existingByTaskId.get(task.id)));
  const generatedIds = new Set(reportTasks.map((task) => task.id));
  const orphanSourceRows = rows.filter((row) => row.sourceTaskId && !generatedIds.has(row.sourceTaskId));
  const manualRows = rows.filter((row) => !row.sourceTaskId);
  return [...generated, ...orphanSourceRows, ...manualRows];
}

window.taskBelongsToReportPeriod = taskBelongsToReportPeriod;

function markWeeklyReportDirty() {
  weeklyReportDirty = true;
  if (elements.reportSaveState) elements.reportSaveState.textContent = "未保存";
}

function reportCellStyle() {
  return "border:1px solid #d7dee6;padding:7px 8px;vertical-align:top;";
}

const WEEKLY_REPORT_TABLE_HEADINGS = [
  "课程名称",
  "学校名称",
  "任务名称",
  "任务进度",
  "任务数量",
  "任务状态",
  "本周建议情况描述"
];

function weeklyReportTableHtml(report) {
  const safeReport = normalizeWeeklyReport(report);
  const rows = safeReport.rows.length
    ? safeReport.rows.map((row) => [row.course, row.school, row.taskName, row.progress, row.quantity, row.status, row.note])
    : [["暂无量化任务", "", "", "", "", "", ""]];
  return `<table data-workbench-weekly-report-table="true" style="width:100%;border-collapse:collapse;table-layout:fixed;">
    <thead><tr>${WEEKLY_REPORT_TABLE_HEADINGS.map((heading) => `<th style="${reportCellStyle()}background:#f3f6f8;text-align:left;font-weight:700;">${heading}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((row) => `<tr>${row.map((value) => `<td style="${reportCellStyle()}">${escapeHtml(value)}</td>`).join("")}</tr>`).join("")}</tbody>
  </table>`;
}

function weeklyReportTablePlainText(report) {
  const safeReport = normalizeWeeklyReport(report);
  const rows = safeReport.rows.length
    ? safeReport.rows.map((row) => [row.course, row.school, row.taskName, row.progress, row.quantity, row.status, row.note])
    : [["暂无量化任务", "", "", "", "", "", ""]];
  return [WEEKLY_REPORT_TABLE_HEADINGS, ...rows].map((row) => row.join("\t")).join("\n");
}

function weeklyReportHtmlBody(report) {
  const safeReport = normalizeWeeklyReport(report);
  const rows = safeReport.rows.length
    ? safeReport.rows.map((row) => `
      <tr>
        <td style="${reportCellStyle()}">${escapeHtml(row.course)}</td>
        <td style="${reportCellStyle()}">${escapeHtml(row.school)}</td>
        <td style="${reportCellStyle()}">${escapeHtml(row.taskName)}</td>
        <td style="${reportCellStyle()}">${escapeHtml(row.progress)}</td>
        <td style="${reportCellStyle()}">${escapeHtml(row.quantity)}</td>
        <td style="${reportCellStyle()}">${escapeHtml(row.status)}</td>
        <td style="${reportCellStyle()}">${escapeHtml(row.note)}</td>
      </tr>`).join("")
    : `<tr><td colspan="7" style="${reportCellStyle()}color:#7a8795;">暂无量化任务</td></tr>`;
  const listHtml = (items, emptyText) => items.length
    ? `<ol style="margin:8px 0 0 22px;padding:0;">${items.map((item) => `<li style="margin:5px 0;">${escapeHtml(item.text)}</li>`).join("")}</ol>`
    : `<p style="margin:8px 0;color:#7a8795;">${emptyText}</p>`;

  return `<div style="font-family:Arial,'Microsoft YaHei',sans-serif;color:#24313b;line-height:1.65;font-size:14px;">
    <h1 style="margin:0 0 4px;font-size:26px;line-height:1.3;">${escapeHtml(safeReport.title)}</h1>
    <p style="margin:0 0 8px;color:#7a8795;">${escapeHtml(safeReport.dateRange)}</p>
    <p style="margin:0 0 5px;font-size:18px;font-weight:700;">${escapeHtml(safeReport.author || "未填写姓名")}</p>
    <h2 style="margin:18px 0 7px;font-size:18px;">一、本周工作内容</h2>
    <p style="margin:0 0 8px;color:#5e6b77;">更新至下周一前的状态，包含本周涉及的历史遗留和新增任务。</p>
    <table style="width:100%;border-collapse:collapse;table-layout:fixed;">
      <thead><tr>
        ${["课程名称", "学校名称", "任务名称", "任务进度", "任务数量", "任务状态", "本周建议情况描述"].map((heading) => `<th style="${reportCellStyle()}background:#f3f6f8;text-align:left;font-weight:700;">${heading}</th>`).join("")}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <h3 style="margin:18px 0 0;font-size:16px;">其他无法量化的部分</h3>
    ${listHtml(safeReport.nonQuantified, "暂无补充事项")}
    <h2 style="margin:20px 0 7px;font-size:18px;">二、产品需求 / Bug / 卡点 / 疑问</h2>
    <p style="margin:0;color:#5e6b77;">记录用户反馈、交付卡点、平台问题和具有价值的后续想法。</p>
    ${listHtml(safeReport.issues, "暂无需求、Bug 或疑问")}
  </div>`;
}

function weeklyReportHtmlDocument(report) {
  const safeReport = normalizeWeeklyReport(report);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(safeReport.title)}</title></head><body style="margin:24px;background:#fff;">${weeklyReportHtmlBody(safeReport)}</body></html>`;
}

function weeklyReportPlainText(report) {
  const safeReport = normalizeWeeklyReport(report);
  const lines = [safeReport.title, safeReport.author || "未填写姓名", "", "一、本周工作内容", "课程名称\t学校名称\t任务名称\t任务进度\t任务数量\t任务状态\t本周建议情况描述"];
  safeReport.rows.forEach((row) => lines.push([row.course, row.school, row.taskName, row.progress, row.quantity, row.status, row.note].join("\t")));
  lines.push("", "其他无法量化的部分");
  safeReport.nonQuantified.forEach((item, index) => lines.push(`${index + 1}. ${item.text}`));
  lines.push("", "二、产品需求 / Bug / 卡点 / 疑问");
  safeReport.issues.forEach((item, index) => lines.push(`${index + 1}. ${item.text}`));
  return lines.join("\n");
}

function markdownReportCell(value) {
  return String(value || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function weeklyReportMarkdown(report) {
  const safeReport = normalizeWeeklyReport(report);
  const lines = [`# ${safeReport.title}`, `作者：${safeReport.author || "未填写姓名"}`, `周期：${safeReport.dateRange}`, "", "## 一、本周工作内容", "", "| 课程名称 | 学校名称 | 任务名称 | 任务进度 | 任务数量 | 任务状态 | 本周建议情况描述 |", "| --- | --- | --- | --- | --- | --- | --- |"];
  if (safeReport.rows.length) {
    safeReport.rows.forEach((row) => lines.push(`| ${[row.course, row.school, row.taskName, row.progress, row.quantity, row.status, row.note].map(markdownReportCell).join(" | ")} |`));
  } else {
    lines.push("| 暂无量化任务 |  |  |  |  |  |  |");
  }
  lines.push("", "### 其他无法量化的部分");
  safeReport.nonQuantified.forEach((item, index) => lines.push(`${index + 1}. ${item.text}`));
  if (!safeReport.nonQuantified.length) lines.push("暂无补充事项");
  lines.push("", "## 二、产品需求 / Bug / 卡点 / 疑问");
  safeReport.issues.forEach((item, index) => lines.push(`${index + 1}. ${item.text}`));
  if (!safeReport.issues.length) lines.push("暂无需求、Bug 或疑问");
  return lines.join("\n");
}

function renderWeeklyReportPreview() {
  if (!elements.reportPreview || !activeWeeklyReport) return;
  elements.reportPreview.innerHTML = weeklyReportHtmlBody(activeWeeklyReport);
}

function renderReportTextList(container, items, listName, emptyText) {
  if (!container) return;
  if (!items.length) {
    container.innerHTML = `<div class="report-empty-line">${escapeHtml(emptyText)}</div>`;
    return;
  }
  container.innerHTML = items.map((item, index) => `
    <div class="report-text-row" data-report-list="${listName}" data-report-index="${index}">
      <span class="report-list-index">${index + 1}.</span>
      <textarea data-report-field="text" rows="2" placeholder="填写内容">${escapeHtml(item.text)}</textarea>
      <button class="report-remove-button" data-report-action="remove-${listName}" type="button" title="删除此项" aria-label="删除第 ${index + 1} 项">删除</button>
    </div>`).join("");
}

function renderReportHistoryList() {
  if (!elements.reportHistoryList) return;
  const saved = [...weeklyReports]
    .map((report) => normalizeWeeklyReport(report))
    .sort((a, b) => String(b.periodKey).localeCompare(String(a.periodKey)));
  if (elements.reportHistoryCount) {
    elements.reportHistoryCount.textContent = `${saved.length} 周`;
  }
  if (!saved.length) {
    elements.reportHistoryList.innerHTML = '<div class="report-history-empty">还没有已保存的周报。编辑后点「保存草稿」会出现在这里。</div>';
    return;
  }
  const activeKey = activeWeeklyReport?.periodKey || "";
  elements.reportHistoryList.innerHTML = saved.map((report) => `
    <button class="report-history-item${report.periodKey === activeKey ? " active" : ""}" type="button" data-report-period="${escapeHtml(report.periodKey)}" title="${escapeHtml(report.title)}">
      <strong>${escapeHtml(report.periodKey)}</strong>
      <span>${escapeHtml(report.title || "未命名周报")}</span>
      <em>${escapeHtml(report.author || "未填姓名")} · ${report.rows.length} 项</em>
    </button>`).join("");
}

function renderWeeklyReportCenter() {
  if (!elements.weeklyReportView || !activeWeeklyReport) return;
  const report = normalizeWeeklyReport(activeWeeklyReport);
  activeWeeklyReport = report;
  elements.reportPeriod.value = report.periodKey;
  elements.reportTitle.value = report.title;
  elements.reportAuthor.value = report.author;
  elements.reportRange.value = report.dateRange;
  elements.reportSaveState.textContent = weeklyReportDirty ? "未保存" : "已保存";
  elements.reportRowCount.textContent = `${report.rows.length} 项`;
  renderReportHistoryList();
  if (!report.rows.length) {
    elements.reportRowsBody.innerHTML = `
      <tr class="report-empty-row">
        <td colspan="8">
          <div class="report-empty-line">暂无工作内容行。可「从任务生成」或点击下方「手动添加一行」。</div>
        </td>
      </tr>`;
  } else {
    elements.reportRowsBody.innerHTML = report.rows.map((row, index) => `
    <tr data-report-row-index="${index}">
      <td><input data-report-field="course" type="text" value="${escapeHtml(row.course)}" placeholder="课程名称"></td>
      <td><input data-report-field="school" type="text" value="${escapeHtml(row.school)}" placeholder="学校名称"></td>
      <td><input data-report-field="taskName" type="text" value="${escapeHtml(row.taskName)}" placeholder="任务名称"></td>
      <td><input data-report-field="progress" type="text" value="${escapeHtml(row.progress)}" placeholder="100%"></td>
      <td><input data-report-field="quantity" type="number" min="0" step="1" value="${escapeHtml(row.quantity)}" placeholder="1"></td>
      <td><input data-report-field="status" type="text" value="${escapeHtml(row.status)}" placeholder="任务状态"></td>
      <td><textarea data-report-field="note" rows="2" placeholder="本周建设情况">${escapeHtml(row.note)}</textarea></td>
      <td class="report-row-actions">
        <button class="report-remove-button" data-report-action="remove-row" type="button" title="删除此行" aria-label="删除第 ${index + 1} 行">删除</button>
      </td>
    </tr>`).join("");
  }
  renderReportTextList(elements.reportNonquantifiedList, report.nonQuantified, "nonquantified", "暂无补充事项，点击 + 添加");
  renderReportTextList(elements.reportIssuesList, report.issues, "issues", "暂无需求、Bug 或疑问，点击 + 添加");
  renderWeeklyReportPreview();
  updateTopbarForActive(null);
}

async function persistWeeklyReport() {
  if (!weeklyReportsLoadedSuccessfully) {
    throw new Error("Weekly report data was not loaded successfully; refusing to overwrite it");
  }
  if (!activeWeeklyReport) return;
  activeWeeklyReport = normalizeWeeklyReport({ ...activeWeeklyReport, updatedAt: new Date().toISOString() });
  const existingIndex = weeklyReports.findIndex((report) => report.periodKey === activeWeeklyReport.periodKey);
  if (existingIndex >= 0) weeklyReports[existingIndex] = activeWeeklyReport;
  else weeklyReports.push(activeWeeklyReport);
  weeklyReports = await window.workbench.writeWeeklyReports(weeklyReports.map(normalizeWeeklyReport));
  weeklyReportDirty = false;
  renderWeeklyReportCenter();
}

async function loadWeeklyReports() {
  try {
    await loadWeeklyReportDefaults();
    const rawReports = await window.workbench.readWeeklyReports();
    const reportsByPeriod = new Map();
    (Array.isArray(rawReports) ? rawReports : []).forEach((report) => {
      const normalized = normalizeWeeklyReport(report);
      const current = reportsByPeriod.get(normalized.periodKey);
      if (!current || String(normalized.updatedAt) >= String(current.updatedAt)) reportsByPeriod.set(normalized.periodKey, normalized);
    });
    weeklyReports = [...reportsByPeriod.values()];
    weeklyReportsLoadedSuccessfully = true;
    const periodKey = currentReportPeriod();
    activeWeeklyReport = weeklyReports.find((report) => report.periodKey === periodKey) || newWeeklyReport(periodKey);
    weeklyReportDirty = false;
    renderWeeklyReportCenter();
  } catch (error) {
    weeklyReportsLoadedSuccessfully = false;
    weeklyReports = [];
    activeWeeklyReport = newWeeklyReport();
    weeklyReportDirty = false;
    console.error("读取周报列表失败:", error);
    showToast("读取周报列表失败", "error");
  }
}

function reportInputChanged(field, value) {
  if (!activeWeeklyReport) return;
  activeWeeklyReport[field] = String(value || "");
  markWeeklyReportDirty();
  renderWeeklyReportPreview();
  updateTopbarForActive(null);
}

async function switchWeeklyReportPeriod(periodKey) {
  if (!/^\d{4}-W\d{2}$/.test(periodKey)) return;
  if (activeWeeklyReport?.periodKey === periodKey) return;
  if (weeklyReportDirty) await persistWeeklyReport();
  activeWeeklyReport = weeklyReports.find((report) => report.periodKey === periodKey) || newWeeklyReport(periodKey);
  weeklyReportDirty = false;
  renderWeeklyReportCenter();
}

async function copyWeeklyReportToClipboard() {
  if (!activeWeeklyReport) return;
  const result = await window.workbench.copyWeeklyReport({
    text: weeklyReportPlainText(activeWeeklyReport),
    html: weeklyReportHtmlBody(activeWeeklyReport)
  });
  if (!result?.success) throw new Error(result?.error || "复制周报失败");
  showToast("周报已复制，可直接粘贴到企业微信文档", "success");
}

async function copyWeeklyReportTableToClipboard() {
  if (!activeWeeklyReport) return;
  const result = await window.workbench.copyWeeklyReport({
    text: weeklyReportTablePlainText(activeWeeklyReport),
    html: weeklyReportTableHtml(activeWeeklyReport)
  });
  if (!result?.success) throw new Error(result?.error || "复制周报表格失败");
  showToast("表格已复制，可粘贴到目标表格的首个单元格", "success");
}

async function exportWeeklyReport(format) {
  if (!activeWeeklyReport) return;
  const isMarkdown = format === "markdown";
  const result = await window.workbench.exportWeeklyReport({
    format,
    content: format === "docx"
      ? ""
      : isMarkdown ? weeklyReportMarkdown(activeWeeklyReport) : weeklyReportHtmlDocument(activeWeeklyReport),
    report: activeWeeklyReport,
    filename: `${activeWeeklyReport.periodKey}-${activeWeeklyReport.title}`
  });
  if (result?.success) showToast(`已导出 ${format === "docx" ? "Word 文档" : isMarkdown ? "Markdown" : "HTML"}`, "success");
  else if (!result?.canceled) throw new Error(result?.error || "导出周报失败");
}

function setupWeeklyReportEvents() {
  elements.navWeeklyReport?.addEventListener("click", () => activateTab(WEEKLY_REPORT_ID));
  elements.reportGenerate?.addEventListener("click", () => {
    if (!activeWeeklyReport) return;
    const hadRows = Array.isArray(activeWeeklyReport.rows) && activeWeeklyReport.rows.length > 0;
    activeWeeklyReport.rows = generateReportRowsFromTasks(activeWeeklyReport);
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
    showToast(
      hadRows
        ? `已从 ${weeklyTasks.length} 项任务刷新，手动备注已保留`
        : `已从 ${weeklyTasks.length} 项任务生成周报初稿`,
      "success"
    );
  });
  elements.reportSave?.addEventListener("click", async () => {
    try {
      await persistWeeklyReport();
      showToast("周报草稿已保存", "success");
    } catch (error) {
      console.error("保存周报失败:", error);
      showToast("保存周报失败", "error");
    }
  });
  elements.reportCopy?.addEventListener("click", async () => {
    try {
      await copyWeeklyReportToClipboard();
    } catch (error) {
      console.error("复制周报失败:", error);
      showToast("复制周报失败", "error");
    }
  });
  elements.reportCopyTable?.addEventListener("click", async () => {
    try {
      await copyWeeklyReportTableToClipboard();
    } catch (error) {
      console.error("复制周报表格失败:", error);
      showToast("复制周报表格失败", "error");
    }
  });
  elements.reportExportHtml?.addEventListener("click", async () => {
    try {
      await exportWeeklyReport("html");
    } catch (error) {
      console.error("导出 HTML 失败:", error);
      showToast("导出 HTML 失败", "error");
    }
  });
  elements.reportExportMarkdown?.addEventListener("click", async () => {
    try {
      await exportWeeklyReport("markdown");
    } catch (error) {
      console.error("导出 Markdown 失败:", error);
      showToast("导出 Markdown 失败", "error");
    }
  });
  elements.reportExportDocx?.addEventListener("click", async () => {
    try {
      await exportWeeklyReport("docx");
    } catch (error) {
      console.error("导出 Word 文档失败:", error);
      showToast("导出 Word 文档失败", "error");
    }
  });
  elements.reportPeriod?.addEventListener("change", async () => {
    const nextPeriod = elements.reportPeriod.value;
    try {
      await switchWeeklyReportPeriod(nextPeriod);
    } catch (error) {
      elements.reportPeriod.value = activeWeeklyReport?.periodKey || currentReportPeriod();
      showToast("切换周报周期前保存失败", "error");
    }
  });
  async function jumpWeeklyReportByWeeks(delta) {
    const base = activeWeeklyReport?.periodKey || currentReportPeriod();
    try {
      await switchWeeklyReportPeriod(shiftReportPeriod(base, delta));
    } catch (error) {
      console.error("切换周报周期失败:", error);
      showToast("切换周报周期前保存失败", "error");
    }
  }
  elements.reportPeriodPrev?.addEventListener("click", () => jumpWeeklyReportByWeeks(-1));
  elements.reportPeriodNext?.addEventListener("click", () => jumpWeeklyReportByWeeks(1));
  elements.reportHistoryList?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-report-period]");
    if (!button) return;
    try {
      await switchWeeklyReportPeriod(button.dataset.reportPeriod);
    } catch (error) {
      console.error("切换历史周报失败:", error);
      showToast("切换历史周报前保存失败", "error");
    }
  });
  elements.reportSaveDefaultAuthor?.addEventListener("click", async () => {
    const author = String(elements.reportAuthor?.value || activeWeeklyReport?.author || "").trim();
    try {
      await saveWeeklyReportDefaults({ author });
      if (elements.prefReportAuthor) elements.prefReportAuthor.value = weeklyReportDefaults.author;
      showToast(author ? `已将「${author}」设为新建周报默认姓名` : "已清空周报默认姓名", "success");
    } catch (error) {
      console.error("保存周报默认姓名失败:", error);
      showToast("保存周报默认姓名失败", "error");
    }
  });
  [
    [elements.reportTitle, "title"],
    [elements.reportAuthor, "author"],
    [elements.reportRange, "dateRange"]
  ].forEach(([input, field]) => input?.addEventListener("input", () => reportInputChanged(field, input.value)));
  elements.reportAddRow?.addEventListener("click", () => {
    if (!activeWeeklyReport) return;
    activeWeeklyReport.rows.push(normalizeReportRow({ id: reportItemId("row") }));
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
  });
  elements.reportAddNonquantified?.addEventListener("click", () => {
    if (!activeWeeklyReport) return;
    activeWeeklyReport.nonQuantified.push({ id: reportItemId("note"), text: "" });
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
  });
  elements.reportAddIssue?.addEventListener("click", () => {
    if (!activeWeeklyReport) return;
    activeWeeklyReport.issues.push({ id: reportItemId("issue"), text: "" });
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
  });
  elements.weeklyReportView?.addEventListener("input", (event) => {
    const field = event.target.closest("[data-report-field]");
    if (!field || !activeWeeklyReport) return;
    const row = field.closest("[data-report-row-index]");
    if (row) {
      const index = Number(row.dataset.reportRowIndex);
      const key = field.dataset.reportField;
      if (activeWeeklyReport.rows[index] && key in activeWeeklyReport.rows[index]) activeWeeklyReport.rows[index][key] = field.value;
    } else {
      const item = field.closest("[data-report-list]");
      if (!item) return;
      const index = Number(item.dataset.reportIndex);
      const list = item.dataset.reportList === "issues" ? activeWeeklyReport.issues : activeWeeklyReport.nonQuantified;
      if (list[index] && field.dataset.reportField === "text") list[index].text = field.value;
    }
    markWeeklyReportDirty();
    renderWeeklyReportPreview();
  });
  elements.weeklyReportView?.addEventListener("click", (event) => {
    const actionButton = event.target.closest("[data-report-action]");
    const action = actionButton?.dataset.reportAction;
    if (!action || !activeWeeklyReport) return;
    event.preventDefault();
    if (action === "remove-row") {
      const row = actionButton.closest("[data-report-row-index]");
      const index = Number(row?.dataset.reportRowIndex);
      if (!Number.isInteger(index) || index < 0 || index >= activeWeeklyReport.rows.length) return;
      activeWeeklyReport.rows.splice(index, 1);
    } else if (action === "remove-nonquantified" || action === "remove-issues") {
      const item = actionButton.closest("[data-report-list]");
      const list = action === "remove-issues" ? activeWeeklyReport.issues : activeWeeklyReport.nonQuantified;
      const index = Number(item?.dataset.reportIndex);
      if (!Number.isInteger(index) || index < 0 || index >= list.length) return;
      list.splice(index, 1);
    } else {
      return;
    }
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
  });
}

function setupTokenboxEvents() {
  elements.navTokenbox?.addEventListener("click", () => activateTab(TOKENBOX_ID));
  const reload = () => {
    activeTokenboxSnapshot = null;
    void refreshTokenbox();
  };
  elements.tokenboxRefresh?.addEventListener("click", reload);
  elements.tokenboxProvider?.addEventListener("change", reload);
  elements.tokenboxRange?.addEventListener("change", reload);
  elements.tokenboxBackup?.addEventListener("click", () => {
    void backupTokenboxDatabase().catch((error) => setTokenboxInlineStatus(elements.tokenboxAuditStatus, error?.message || String(error), "error"));
  });
  elements.tokenboxRebuild?.addEventListener("click", () => void rebuildTokenboxLedger());
  elements.tokenboxExportJson?.addEventListener("click", () => {
    void exportTokenboxDashboard("json").catch((error) => setTokenboxStatus(error?.message || String(error), "error"));
  });
  elements.tokenboxExportCsv?.addEventListener("click", () => {
    void exportTokenboxDashboard("csv").catch((error) => setTokenboxStatus(error?.message || String(error), "error"));
  });
  elements.tokenboxAudit?.addEventListener("click", () => void runTokenboxAudit());
  elements.tokenboxExportAuditJson?.addEventListener("click", () => {
    void exportTokenboxAudit("json").catch((error) => setTokenboxInlineStatus(elements.tokenboxAuditStatus, error?.message || String(error), "error"));
  });
  elements.tokenboxExportAuditMd?.addEventListener("click", () => {
    void exportTokenboxAudit("md").catch((error) => setTokenboxInlineStatus(elements.tokenboxAuditStatus, error?.message || String(error), "error"));
  });
  elements.tokenboxRelayImport?.addEventListener("click", () => elements.tokenboxRelayFile?.click());
  elements.tokenboxRelayFile?.addEventListener("change", () => void importTokenboxRelay());
  elements.tokenboxRelayReconcile?.addEventListener("click", () => {
    void refreshTokenboxReconciliation().catch((error) => setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, error?.message || String(error), "error"));
  });
  elements.tokenboxExportReconciliation?.addEventListener("click", () => {
    void exportTokenboxReconciliation().catch((error) => setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, error?.message || String(error), "error"));
  });
}

function setupHomeworkVarianceEvents() {
  elements.navHomeworkVariance?.addEventListener("click", () => activateTab(HOMEWORK_VARIANCE_ID));
  elements.homeworkVarianceRetry?.addEventListener("click", () => {
    homeworkVarianceLoaded = false;
    void renderHomeworkVarianceCenter();
  });
  elements.homeworkVarianceFrame?.addEventListener("load", () => {
    if (homeworkVarianceLoaded) setHomeworkVarianceStatus("批阅台已加载，可以创建批阅任务。", "ready");
  });
}

function setupHomeworkInjectorEvents() {
  elements.navHomeworkInjector?.addEventListener("click", () => activateTab(HOMEWORK_INJECTOR_ID));
  elements.homeworkInjectorRetry?.addEventListener("click", () => {
    homeworkInjectorLoaded = false;
    void renderHomeworkInjectorCenter();
  });
  elements.homeworkInjectorFrame?.addEventListener("load", () => {
    if (homeworkInjectorLoaded) setHomeworkInjectorStatus("注入器已加载，可以上传文档并写入草稿。", "ready");
  });
}

function setupTrainingAssistantEvents() {
  elements.navTrainingAssistant?.addEventListener("click", () => activateTab(TRAINING_ASSISTANT_ID));
  elements.trainingOpenPlatform?.addEventListener("click", () => openTrainingPlatformPage());
  elements.trainingOpenTaskUrl?.addEventListener("click", () => openTrainingTaskPage());
  elements.trainingTaskUrl?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") openTrainingTaskPage();
  });
  elements.trainingContextRefresh?.addEventListener("click", () => void refreshTrainingContext());
  elements.trainingChatStart?.addEventListener("click", () => void startTrainingConversation());
  elements.trainingChatAutoAnswer?.addEventListener("click", () => {
    if (trainingAnswerBusy) void cancelTrainingAnswer();
    else void generateTrainingAnswer();
  });
  elements.trainingChatAutoRun?.addEventListener("click", () => void toggleTrainingAutoRun());
  elements.trainingChatHistory?.addEventListener("click", () => openTrainingSessionHistory());
  elements.trainingChatExport?.addEventListener("click", () => exportTrainingSessionLog());
  elements.trainingChatReset?.addEventListener("click", () => resetTrainingConversation());
  elements.trainingSessionHistoryClose?.addEventListener("click", () => closeTrainingSessionHistory());
  elements.trainingSessionHistoryCloseBottom?.addEventListener("click", () => closeTrainingSessionHistory());
  elements.trainingSessionHistoryClear?.addEventListener("click", () => clearTrainingSessionHistory());
  elements.trainingSessionHistoryRename?.addEventListener("click", () => beginRenameSelectedTrainingSession());
  elements.trainingSessionHistoryRenameSave?.addEventListener("click", () => commitRenameSelectedTrainingSession());
  elements.trainingSessionHistoryRenameCancel?.addEventListener("click", () => cancelRenameSelectedTrainingSession());
  elements.trainingSessionHistoryNameInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRenameSelectedTrainingSession();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelRenameSelectedTrainingSession();
    }
  });
  elements.trainingSessionHistoryRestore?.addEventListener("click", () => restoreSelectedTrainingSession());
  elements.trainingSessionHistoryExportTxt?.addEventListener("click", () => exportTrainingSessionLog(selectedTrainingSessionHistory()));
  elements.trainingSessionHistoryExportDocx?.addEventListener("click", () => void exportTrainingSessionDocx());
  elements.trainingSessionHistoryDelete?.addEventListener("click", () => deleteSelectedTrainingSession());
  elements.trainingChatForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = String(elements.trainingChatInput?.value || "").trim();
    if (!text) return;
    if (elements.trainingChatInput) elements.trainingChatInput.value = "";
    void sendTrainingMessage(text);
  });
  elements.trainingStepRefresh?.addEventListener("click", async () => {
    if (!trainingContext?.isTraining || trainingContext.isPro) return;
    elements.trainingStepRefresh.disabled = true;
    setTrainingStatus("正在读取训练脚本步骤…", "loading");
    try {
      await loadTrainingSteps();
    } catch (error) {
      setTrainingStatus(error?.message || String(error), "error");
    } finally {
      elements.trainingStepRefresh.disabled = Boolean(trainingContext?.isPro) || !(trainingContext?.ok && trainingContext.isTraining);
    }
  });
  elements.trainingStepList?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-training-debug-step]");
    if (button) void runTrainingDebugStep(button.dataset.trainingDebugStep);
  });
  elements.trainingCardRefresh?.addEventListener("click", () => void loadTrainingCards());
  elements.trainingPromptReportFile?.addEventListener("change", (event) => {
    void loadTrainingPromptReference("report", event.currentTarget?.files?.[0]);
  });
  elements.trainingPromptReportClear?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    clearTrainingPromptReference("report");
  });
  elements.trainingPromptTaskDocFile?.addEventListener("change", (event) => {
    void loadTrainingPromptReference("taskDoc", event.currentTarget?.files?.[0]);
  });
  elements.trainingPromptTaskDocClear?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    clearTrainingPromptReference("taskDoc");
  });
  elements.trainingPromptAiModify?.addEventListener("click", () => void modifyTrainingPromptsWithAi());
  elements.trainingPromptHistory?.addEventListener("click", () => void showTrainingPromptHistory());
  elements.trainingPromptClearHistory?.addEventListener("click", () => void clearTrainingPromptHistory());
  elements.trainingPromptHistorySelect?.addEventListener("change", () => {
    trainingPromptHistorySelection = elements.trainingPromptHistorySelect.value || "";
    trainingPromptModifications = selectedTrainingPromptHistoryEntry()?.modifications || [];
    renderTrainingPromptHistory();
    renderTrainingPromptPreview();
  });
  elements.trainingPromptHistoryRollback?.addEventListener("click", () => void rollbackTrainingPromptHistory());
  elements.trainingPromptHistoryDelete?.addEventListener("click", () => void deleteTrainingPromptHistoryEntry());
  elements.trainingPromptDownload?.addEventListener("click", () => downloadTrainingPrompts());
  elements.trainingPromptDownloadAll?.addEventListener("click", () => void exportTrainingPromptFiles(false));
  elements.trainingPromptDownloadSelected?.addEventListener("click", () => void exportTrainingPromptFiles(true));
  elements.trainingPromptModelTest?.addEventListener("click", () => void testTrainingPromptModel());
  elements.trainingScriptHistory?.addEventListener("click", () => void loadTrainingScriptHistory());
  elements.trainingScriptHistorySelect?.addEventListener("change", () => {
    const historyId = elements.trainingScriptHistorySelect.value;
    if (historyId) void loadTrainingScriptHistoryEntry(historyId);
  });
  elements.trainingInjectionLoad?.addEventListener("click", () => void loadTrainingInjectionSource());
  elements.trainingInjectionPreviewRun?.addEventListener("click", () => void previewTrainingInjection());
  elements.trainingInjectionApply?.addEventListener("click", () => void applyTrainingInjection());
  elements.trainingPlatformConfig?.addEventListener("click", () => void loadTrainingPlatformConfig());
  elements.trainingBackgroundGenerate?.addEventListener("click", () => void generateTrainingBackgrounds());
  elements.trainingCardEditor?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-training-card-save]");
    if (!button) return;
    const row = button.closest(".training-card-row");
    void saveTrainingCardPrompt(button.dataset.trainingCardSave, row?.querySelector(".training-card-prompt")?.value || "");
  });
  elements.trainingCardEditor?.addEventListener("change", (event) => {
    if (!event.target.matches(".training-card-select")) return;
    const selected = document.querySelectorAll(".training-card-select:checked").length > 0;
    if (elements.trainingPromptDownloadSelected) elements.trainingPromptDownloadSelected.disabled = !selected;
  });
  elements.trainingPromptPreview?.addEventListener("click", (event) => {
    const applyButton = event.target.closest("button[data-training-prompt-apply]");
    if (applyButton) {
      const modification = trainingPromptModifications.find((item) => item.stepId === applyButton.dataset.trainingPromptApply);
      void applyTrainingPromptModification(modification);
      return;
    }
    if (event.target.closest("button[data-training-prompt-apply-all]")) {
      if (!window.confirm("确认按当前预览逐张写回所有卡片吗？")) return;
      void (async () => {
        for (const modification of trainingPromptModifications) await applyTrainingPromptModification(modification);
      })();
    }
  });
}

function taskProgressInfo(task) {
  const isActiveTask = pipelineState.active && pipelineState.taskId === task.id;
  if (!isActiveTask && !["running", "evaluating"].includes(task.status)) {
    const subtasks = normalizeSubtasks(task.subtasks, task.quantity);
    const done = subtasks.filter((subtask) => subtask.status === "done").length;
    return {
      label: `子任务 ${done}/${subtasks.length} 完成`,
      ratio: done / subtasks.length,
      barClass: done === subtasks.length ? "full" : (task.status === "paused" ? "warn" : "")
    };
  }
  const step = isActiveTask ? pipelineState.step : task.step;
  const index = pipelineStepIndex(step);
  const stepNumber = index + 1;
  const activeSubtask = isActiveTask ? pipelineState.activeSubtaskIndex : runningSubtaskIndex(task);
  return {
    label: `${activeSubtask ? `子任务 ${activeSubtask}/${Math.max(1, Number(task.quantity) || 1)} · ` : ""}${stepNumber}/${PIPELINE_STEPS.length} ${PIPELINE_STEPS[index]?.name || ""}`,
    ratio: stepNumber / PIPELINE_STEPS.length,
    barClass: task.status === "paused" ? "warn" : ""
  };
}

function svgIcon(name, size = 14) {
  const bodies = {
    check: '<polyline points="20 6 9 17 4 12"/>',
    dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${bodies[name] || ""}</svg>`;
}

function pipelineStepperHtml(currentStep) {
  const currentIndex = pipelineStepIndex(currentStep);
  return `<div class="pipeline">${PIPELINE_STEPS.map((step, index) => {
    const state = index < currentIndex ? "done" : (index === currentIndex ? "now" : "");
    const dot = index < currentIndex ? svgIcon("check", 12) : String(index + 1);
    return `
      <div class="pl-step ${state}">
        <div class="pl-dot">${dot}</div>
        <div class="pl-name">${escapeHtml(step.name)}</div>
        <div class="pl-sub">${escapeHtml(step.desc)}</div>
      </div>`;
  }).join("")}</div>`;
}

function renderFocusCard() {
  const card = elements.focusCard;
  const task = pipelineState.active ? weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId) : null;
  if (!task) {
    card.hidden = true;
    card.replaceChildren();
    return;
  }
  const folder = pipelineState.taskFolder || task.taskFolder || "";
  card.innerHTML = `
    <div class="focus-head">
      <span class="live-dot"></span>
      <h2>${escapeHtml(task.school)} · ${escapeHtml(task.course)}</h2>
      <span class="chip">${escapeHtml(taskTypeLabel(task.taskType))} × ${Number(task.quantity) || 1}</span>
      <div class="actions">
        <button class="btn btn-ghost btn-sm focus-pause" type="button">暂停</button>
        <button class="btn btn-ghost btn-sm focus-detail" type="button">查看详情</button>
      </div>
    </div>
    <div class="focus-meta">负责人 ${escapeHtml(task.owner || "未指定")} · 时限 ${escapeHtml(task.dueDate || "未设置")} · 任务文件夹 <code>${escapeHtml(folder || "尚未创建")}</code> · 可拖到下方分区改状态</div>
    ${pipelineStepperHtml(pipelineState.step)}
  `;
  card.querySelector(".focus-pause").addEventListener("click", () => pauseTaskAutomation(task.id));
  card.querySelector(".focus-detail").addEventListener("click", () => {
    if (folder) window.workbench.openTaskFolder(folder);
  });
  card.draggable = true;
  card.dataset.id = task.id;
  card.ondragstart = (event) => {
    if (event.target.closest("button")) {
      event.preventDefault();
      return;
    }
    taskCardDrag = {
      id: task.id,
      fromLane: taskLaneForStatus(task.status),
      active: true
    };
    card.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/task-id", task.id);
    event.dataTransfer.setData("text/plain", task.id);
  };
  card.ondragend = () => endTaskCardDrag();
  card.hidden = false;
}

function closeAllCardMenus() {
  document.querySelectorAll(".tc-menu-pop.open").forEach((pop) => pop.classList.remove("open"));
}

// V3.2 P3-#3：记录当前展开子任务 popover 的任务 id。切换子任务状态会触发整卡重渲染，
// 重建后的 popover 是全新元素（无 .open），导致 popover 闪关。renderTaskCenter 末尾据此恢复。
let openSubtaskPopoverTaskId = null;

function closeAllSubtaskPopovers() {
  openSubtaskPopoverTaskId = null;
  document.querySelectorAll(".subtask-popover.open").forEach((pop) => pop.classList.remove("open"));
}

async function updateTaskSubtaskStatus(taskId, subtaskIndex, status) {
  const task = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (!task) return;
  const subtasks = normalizeSubtasks(task.subtasks, task.quantity).map((subtask) =>
    subtask.index === subtaskIndex ? { ...subtask, status } : subtask
  );
  await updateTaskFields(taskId, { subtasks });
}

// 任务中心筛选状态（仅影响网格，不影响统计卡 / pipeline / 任务舱）
const taskCenterFilters = {
  query: "",
  status: "all",
  school: ""
};
let taskCenterViewMode = localStorage.getItem(taskCenterViewStorageKey) === "all" ? "all" : "focus";
let taskSearchDebounceTimer = null;

function getVisibleTasks() {
  return filterTasks(weeklyTasks, taskCenterFilters);
}

function uniqueTaskSchools(tasks = weeklyTasks) {
  const schools = [];
  const seen = new Set();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const school = String(task?.school || "").trim();
    if (!school || seen.has(school)) continue;
    seen.add(school);
    schools.push(school);
  }
  return schools.sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function syncTaskFilterControls() {
  if (elements.taskSearch && elements.taskSearch.value !== taskCenterFilters.query) {
    elements.taskSearch.value = taskCenterFilters.query;
  }
  if (elements.taskFilterChips) {
    elements.taskFilterChips.querySelectorAll("[data-status-filter]").forEach((chip) => {
      const active = chip.dataset.statusFilter === taskCenterFilters.status;
      chip.classList.toggle("active", active);
      chip.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
  if (elements.taskSchoolFilter) {
    const schools = uniqueTaskSchools();
    const current = taskCenterFilters.school;
    const options = ['<option value="">全部学校</option>']
      .concat(schools.map((school) => `<option value="${escapeHtml(school)}">${escapeHtml(school)}</option>`));
    elements.taskSchoolFilter.innerHTML = options.join("");
    elements.taskSchoolFilter.value = schools.includes(current) ? current : "";
    if (!schools.includes(current)) taskCenterFilters.school = "";
  }
  elements.taskViewSwitch?.querySelectorAll("[data-task-view]").forEach((button) => {
    const active = button.dataset.taskView === taskCenterViewMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function renderTaskDuplicateAlert() {
  if (!elements.taskDuplicateAlert || !elements.taskDuplicateSummary || !elements.taskDuplicateList) return;
  const groups = findPotentialTaskDuplicateGroups(weeklyTasks);
  elements.taskDuplicateAlert.hidden = groups.length === 0;
  if (!groups.length) {
    elements.taskDuplicateAlert.open = false;
    elements.taskDuplicateSummary.textContent = "";
    elements.taskDuplicateList.replaceChildren();
    return;
  }
  elements.taskDuplicateSummary.textContent = `发现 ${groups.length} 组学校、课程和任务类型完全相同的记录，建议核对`;
  elements.taskDuplicateList.innerHTML = `
    <p>这里只提示，不会自动合并或删除任务。</p>
    <ul>
      ${groups.map((group) => {
        const sample = group[0];
        return `<li><b>${escapeHtml(sample.school)}《${escapeHtml(sample.course)}》</b> · ${escapeHtml(taskTypeLabel(sample.taskType))} · ${group.length} 条</li>`;
      }).join("")}
    </ul>
  `;
}

async function setTaskArchived(taskId, archived) {
  const updated = await updateTaskFields(taskId, { archived: Boolean(archived) });
  if (!updated) return;
  showToast(archived ? "任务已归档" : "已取消归档", "success");
}

// 任务产物徽章缓存：只存展示结果，不新增持久化字段
const taskArtifactCache = new Map();
const taskArtifactRefreshTimers = new Map();

function emptyTaskArtifacts(task = {}) {
  return taskArtifactsFromPathsAndFiles({
    chatLogPath: task.chatLogPath || "",
    reportPath: task.reportPath || ""
  }, []);
}

function getTaskArtifacts(task) {
  const cached = taskArtifactCache.get(task?.id);
  if (cached?.badges) return cached.badges;
  return emptyTaskArtifacts(task);
}

function artifactSigFromFiles(files = []) {
  return (Array.isArray(files) ? files : [])
    .map((file) => `${file.name || ""}:${file.mtime || 0}:${file.size || 0}`)
    .sort()
    .join("|");
}

function renderArtifactChipsHtml(artifacts) {
  const items = [
    { key: "chat", label: "对话", badge: artifacts.chat },
    { key: "report", label: "报告", badge: artifacts.report },
    { key: "cards", label: "卡片", badge: artifacts.cards }
  ];
  return items.map((item) => {
    const ready = Boolean(item.badge?.ready);
    const title = ready
      ? `打开${item.label}：${item.badge.name || item.label}`
      : `${item.label}尚未就绪`;
    return `<button type="button" class="file-chip ${ready ? "ready" : "missing"}" data-artifact="${item.key}" ${ready ? "" : "disabled"} title="${escapeHtml(title)}">${escapeHtml(item.label)}</button>`;
  }).join("");
}

function bindArtifactChipClicks(card, task) {
  card.querySelectorAll(".file-chip.ready[data-artifact]").forEach((chip) => {
    chip.addEventListener("click", async (event) => {
      event.stopPropagation();
      const artifacts = getTaskArtifacts(task);
      const key = chip.dataset.artifact;
      const badge = artifacts[key];
      if (!badge?.ready) return;
      if (badge.path) {
        const result = await window.workbench.taskFileAction("open", badge.path);
        if (!(result === true || result?.ok === true)) showToast(`无法打开${chip.textContent}`, "error");
        return;
      }
      if (task.taskFolder) {
        window.workbench.openTaskFolder(task.taskFolder);
        return;
      }
      showToast("产物路径不可用", "error");
    });
  });
}

function patchTaskCardArtifacts(taskId, artifacts) {
  const card = elements.taskCenterView?.querySelector(`.task-card[data-id="${CSS.escape(taskId)}"]`);
  if (!card) return;
  const host = card.querySelector(".tc-files");
  if (!host) return;
  host.innerHTML = renderArtifactChipsHtml(artifacts);
  const task = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (task) bindArtifactChipClicks(card, task);
}

function scheduleArtifactRefresh(taskId, { force = false } = {}) {
  if (!taskId) return;
  const existing = taskArtifactRefreshTimers.get(taskId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    taskArtifactRefreshTimers.delete(taskId);
    refreshTaskArtifacts(taskId, { force }).catch((error) => {
      console.warn("刷新任务产物徽章失败:", error);
    });
  }, 180);
  taskArtifactRefreshTimers.set(taskId, timer);
}

function scheduleVisibleArtifactRefresh() {
  for (const task of weeklyTasks) {
    if (!task?.taskFolder || task.archived) continue;
    scheduleArtifactRefresh(task.id);
  }
}

async function refreshTaskArtifacts(taskId, { force = false } = {}) {
  const task = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (!task || task.archived || !task.taskFolder) return null;
  let files = [];
  try {
    files = (await window.workbench.listTaskFiles(task.taskFolder)) || [];
  } catch (error) {
    console.warn("listTaskFiles 失败:", error);
    return null;
  }
  // 任务可能在等待期间被删除/归档
  const current = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (!current || current.archived || !current.taskFolder) return null;

  const sig = artifactSigFromFiles(files);
  const cached = taskArtifactCache.get(taskId);
  if (!force && cached && cached.sig === sig && cached.folder === current.taskFolder) {
    return cached.badges;
  }

  const badges = taskArtifactsFromPathsAndFiles({
    chatLogPath: current.chatLogPath || "",
    reportPath: current.reportPath || ""
  }, files);
  taskArtifactCache.set(taskId, {
    sig,
    folder: current.taskFolder,
    badges
  });
  patchTaskCardArtifacts(taskId, badges);

  // 文件夹扫描是产物路径的事实来源：发现新路径时 retarget，磁盘已删除时清空旧路径。
  const pathPatch = {};
  if (badges.chat.ready && badges.chat.path && !artifactPathEquals(current.chatLogPath, badges.chat.path)) {
    pathPatch.chatLogPath = badges.chat.path;
  } else if (current.chatLogPath && !badges.chat.ready) {
    pathPatch.chatLogPath = "";
  }
  if (badges.report.ready && badges.report.path && !artifactPathEquals(current.reportPath, badges.report.path)) {
    pathPatch.reportPath = badges.report.path;
  } else if (current.reportPath && !badges.report.ready) {
    pathPatch.reportPath = "";
  }
  if (Object.keys(pathPatch).length) {
    await updateTaskFields(taskId, pathPatch);
  }
  return badges;
}

function handleTaskFolderChanged(payload = {}) {
  refreshRailTray();
  const folderPath = String(payload?.folderPath || pipelineState.taskFolder || "");
  if (!folderPath) return;
  const related = weeklyTasks.filter((task) =>
    !task.archived
    && task.taskFolder
    && pathLikeEqual(task.taskFolder, folderPath)
  );
  // 若 payload 仅给活动夹，也刷新当前活动任务
  if (!related.length && pipelineState.taskId) {
    scheduleArtifactRefresh(pipelineState.taskId, { force: true });
    return;
  }
  related.forEach((task) => scheduleArtifactRefresh(task.id, { force: true }));
}

function pathLikeEqual(a, b) {
  const normalize = (value) => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return normalize(a) === normalize(b);
}

function taskCardElement(task) {
  const card = document.createElement("div");
  const overdue = isTaskDueOverdue(task);
  card.className = `task-card${task.status === "completed" ? " completed" : ""}${task.status === "unsubmitted" ? " unsubmitted" : ""}${task.archived ? " archived" : ""}${overdue ? " overdue" : ""}`;
  card.dataset.id = task.id;
  card.dataset.lane = taskLaneForStatus(task.status);
  card.draggable = true;
  const progress = taskProgressInfo(task);
  const subtasks = taskSubtasks(task);
  const subtaskRows = subtasks.map((subtask) => {
    const active = pipelineState.active && pipelineState.taskId === task.id && pipelineState.activeSubtaskIndex === subtask.index;
    let action = "";
    if (subtask.status === "running") {
      action = active
        ? '<button class="subtask-action finish" type="button" data-subtask-action="finish">结束</button>'
        : '<button class="subtask-action" type="button" data-subtask-action="resume">继续</button>';
    } else if (["pending", "unconfirmed"].includes(subtask.status)) {
      action = '<button class="subtask-action" type="button" data-subtask-action="start">开始</button>';
    }
    return `
    <div class="subtask-row" data-index="${subtask.index}" data-status="${escapeHtml(subtask.status)}">
      <span>子任务 ${subtask.index}</span>
      <span class="subtask-controls">
        <b class="subtask-state ${escapeHtml(subtask.status)}">${escapeHtml(subtaskStatusLabel(subtask.status))}</b>
        ${action}
      </span>
    </div>`;
  }).join("");
  const artifacts = getTaskArtifacts(task);
  const chipsHtml = renderArtifactChipsHtml(artifacts);
  const weekdayHtml = task.weekday ? `<span>交付 <b>${escapeHtml(task.weekday)}</b></span>` : "";
  const dueHtml = task.dueDate
    ? `<span class="tc-due${overdue ? " overdue" : ""}">时限 <b>${escapeHtml(task.dueDate)}</b>${overdue ? " · 已过期" : ""}</span>`
    : "";
  const noteHtml = task.note ? `<div class="tc-note">备注：${escapeHtml(task.note)}</div>` : "";
  const archiveMenuLabel = task.archived ? "取消归档" : "归档";

  let mainAction = "";
  if (task.status === "paused") {
    mainAction = `<button class="btn btn-teal btn-sm task-resume" type="button">${runningSubtaskIndex(task) ? "继续" : "开始下一项"}</button>`;
  } else if (task.status === "unsubmitted") {
    mainAction = '<button class="btn btn-teal btn-sm task-mark-completed" type="button">标记已完成</button>';
  } else if (task.status === "completed") {
    mainAction = '<button class="btn btn-ghost btn-sm task-open-folder" type="button">打开产物文件夹</button>';
  } else {
    mainAction = '<button class="btn btn-cta btn-sm task-run" type="button">执行</button>';
  }

  card.innerHTML = `
    <div class="tc-top">
      <div class="tc-title">
        <strong>${escapeHtml(task.school)}</strong>
        <span>${escapeHtml(task.course)} · ${escapeHtml(taskTypeLabel(task.taskType))}</span>
      </div>
      <span class="tc-status task-status status-${escapeHtml(task.status || "pending")}">${escapeHtml(taskStatusLabel(task.status || "pending"))}</span>
    </div>
    <div class="tc-meta"><span>负责人 <b>${escapeHtml(task.owner || "未指定")}</b></span><span>数量 <b>${Number(task.quantity) || 1}</b></span>${weekdayHtml}${dueHtml}</div>
    ${noteHtml}
    <button class="tc-progress" type="button" title="点击维护子任务进度">
      <div class="tc-bar ${progress.barClass}"><i style="width:${Math.round(progress.ratio * 100)}%"></i></div>
      <span>${escapeHtml(progress.label)}</span>
    </button>
    <div class="subtask-popover" aria-label="子任务清单">${subtaskRows}</div>
    <div class="tc-files">${chipsHtml}</div>
    <div class="tc-foot">
      ${mainAction}
      <span class="spacer"></span>
      <div class="tc-menu-wrap">
        <button class="icon-button tc-menu-toggle" type="button" title="更多操作" aria-label="更多操作">${svgIcon("dots")}</button>
        <div class="tc-menu-pop">
          ${["completed", "unsubmitted"].includes(task.status) ? '<button class="task-reopen" type="button">重新打开任务</button>' : ""}
          <button class="task-edit" type="button">编辑任务与状态</button>
          <button class="task-archive" type="button">${archiveMenuLabel}</button>
          <button class="task-delete danger" type="button">删除</button>
        </div>
      </div>
    </div>
  `;

  card.querySelector(".task-run")?.addEventListener("click", () => startTaskAutomation(task.id));
  card.querySelector(".task-resume")?.addEventListener("click", () => {
    const activeIndex = runningSubtaskIndex(task);
    if (activeIndex) resumeTaskAutomation(task.id);
    else startTaskAutomation(task.id, nextRunnableSubtaskIndex(task));
  });
  card.querySelector(".task-mark-completed")?.addEventListener("click", () =>
    updateTaskFields(task.id, {
      status: "completed",
      subtasks: markAllSubtasksDone(task.subtasks, task.quantity),
      completedAt: new Date().toISOString()
    }).then(() => showToast("任务已标记为已完成", "success"))
  );
  card.querySelector(".task-open-folder")?.addEventListener("click", () => {
    if (task.taskFolder) {
      window.workbench.openTaskFolder(task.taskFolder);
    } else {
      showToast("该任务没有记录产物文件夹", "error");
    }
  });
  bindArtifactChipClicks(card, task);
  const menuPop = card.querySelector(".tc-menu-pop");
  card.querySelector(".tc-menu-toggle").addEventListener("click", () => {
    const willOpen = !menuPop.classList.contains("open");
    closeAllCardMenus();
    closeAllSubtaskPopovers();
    menuPop.classList.toggle("open", willOpen);
  });
  const subtaskPopover = card.querySelector(".subtask-popover");
  card.querySelector(".tc-progress")?.addEventListener("click", () => {
    const willOpen = !subtaskPopover.classList.contains("open");
    closeAllCardMenus();
    closeAllSubtaskPopovers();
    subtaskPopover.classList.toggle("open", willOpen);
    openSubtaskPopoverTaskId = willOpen ? task.id : null;
  });
  card.querySelectorAll(".subtask-row").forEach((row) => {
    row.querySelector(".subtask-action")?.addEventListener("click", async (event) => {
      event.stopPropagation();
      const index = Number(row.dataset.index);
      const action = event.currentTarget.dataset.subtaskAction;
      if (action === "finish") {
        if (pipelineState.active && pipelineState.taskId === task.id && pipelineState.activeSubtaskIndex === index) finishActiveTask();
        return;
      }
      if (action === "resume") {
        await resumeTaskAutomation(task.id);
        return;
      }
      if (action === "start") await startTaskAutomation(task.id, index);
    });
  });
  card.querySelector(".task-reopen")?.addEventListener("click", () => {
    closeAllCardMenus();
    reopenWeeklyTask(task.id);
  });
  card.querySelector(".task-edit").addEventListener("click", () => {
    closeAllCardMenus();
    editWeeklyTask(task.id);
  });
  card.querySelector(".task-archive")?.addEventListener("click", () => {
    closeAllCardMenus();
    setTaskArchived(task.id, !task.archived);
  });
  card.querySelector(".task-delete").addEventListener("click", () => {
    closeAllCardMenus();
    deleteWeeklyTask(task.id);
  });

  // 任务卡跨区拖拽：不与标签 pointerDrag 共用状态
  card.addEventListener("dragstart", (event) => {
    if (event.target.closest("button, input, textarea, select, a, .tc-menu-pop, .subtask-popover")) {
      event.preventDefault();
      return;
    }
    closeAllCardMenus();
    closeAllSubtaskPopovers();
    taskCardDrag = {
      id: task.id,
      fromLane: taskLaneForStatus(task.status),
      active: true
    };
    card.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/task-id", task.id);
    event.dataTransfer.setData("text/plain", task.id);
  });
  card.addEventListener("dragend", () => {
    endTaskCardDrag();
  });
  return card;
}

// 任务中心拖拽状态（与标签 pointerDrag 隔离）
let taskCardDrag = null;

function clearTaskLaneDropStyles() {
  document.querySelectorAll(".task-grid.drop-target, .task-card.drop-before, .task-card.drop-after").forEach((node) => {
    node.classList.remove("drop-target", "drop-before", "drop-after");
  });
}

function endTaskCardDrag() {
  taskCardDrag = null;
  document.querySelectorAll(".task-card.dragging").forEach((node) => node.classList.remove("dragging"));
  clearTaskLaneDropStyles();
}

function setupTaskLaneDragAndDrop() {
  const grids = [
    elements.taskGridActive,
    elements.taskGridUnsubmitted,
    elements.taskGridDone
  ].filter(Boolean);
  if (!grids.length || grids[0].dataset.laneDragBound === "1") return;

  grids.forEach((grid) => {
    grid.dataset.laneDragBound = "1";
    grid.addEventListener("dragover", (event) => {
      if (!taskCardDrag?.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      clearTaskLaneDropStyles();
      grid.classList.add("drop-target");
      const overCard = event.target.closest?.(".task-card");
      if (overCard && overCard.dataset.id !== taskCardDrag.id) {
        const rect = overCard.getBoundingClientRect();
        const before = event.clientY < rect.top + rect.height / 2;
        overCard.classList.add(before ? "drop-before" : "drop-after");
      }
    });
    grid.addEventListener("dragleave", (event) => {
      if (!grid.contains(event.relatedTarget)) {
        grid.classList.remove("drop-target");
      }
    });
    grid.addEventListener("drop", async (event) => {
      if (!taskCardDrag?.id) return;
      event.preventDefault();
      const taskId = taskCardDrag.id;
      const targetLane = grid.dataset.taskLane || "active";
      const overCard = event.target.closest?.(".task-card");
      let beforeId = null;
      let afterId = null;
      if (overCard && overCard.dataset.id !== taskId) {
        const rect = overCard.getBoundingClientRect();
        if (event.clientY < rect.top + rect.height / 2) beforeId = overCard.dataset.id;
        else afterId = overCard.dataset.id;
      }
      endTaskCardDrag();
      await applyTaskCardDrop({ taskId, targetLane, beforeId, afterId });
    });
  });
}

async function applyTaskCardDrop({ taskId, targetLane, beforeId = null, afterId = null }) {
  const task = weeklyTasks.find((candidate) => candidate.id === taskId);
  if (!task || !targetLane) return;
  const fromLane = taskLaneForStatus(task.status);

  // 活动流水线任务跨区/重排前先暂停，避免假运行
  if (fromLane !== targetLane && pipelineState.active && pipelineState.taskId === taskId) {
    await pauseTaskAutomation(taskId);
  }

  const nextStatus = taskStatusForDrop(task, targetLane);
  const statusChanged = task.status !== nextStatus;

  // 目标区内的任务顺序（不含被拖任务）
  const laneTasks = sortTasksForLane(
    weeklyTasks.filter((candidate) =>
      candidate.id !== taskId
      && !candidate.archived
      && taskLaneForStatus(candidate.status) === targetLane
    )
  );

  let insertAt = laneTasks.length;
  if (beforeId) {
    const idx = laneTasks.findIndex((candidate) => candidate.id === beforeId);
    if (idx >= 0) insertAt = idx;
  } else if (afterId) {
    const idx = laneTasks.findIndex((candidate) => candidate.id === afterId);
    if (idx >= 0) insertAt = idx + 1;
  }
  laneTasks.splice(insertAt, 0, task);

  // 重写同区 sortKey，保持稳定顺序
  laneTasks.forEach((candidate, index) => {
    candidate.sortKey = index;
  });

  if (statusChanged) {
    const patch = { status: nextStatus, sortKey: task.sortKey };
    if (nextStatus === "completed") {
      patch.subtasks = markAllSubtasksDone(task.subtasks, task.quantity);
      patch.completedAt = task.completedAt || new Date().toISOString();
    } else if (task.status === "completed") {
      patch.completedAt = "";
    }
    if (nextStatus === "pending" && ["completed", "unsubmitted"].includes(task.status)) {
      patch.subtasks = subtasksForTaskStatus(task.subtasks, task.status, "pending");
    }
    Object.assign(task, patch);
  }

  await persistWeeklyTasks();
  if (statusChanged) {
    showToast(`已移至${targetLane === "done" ? "已完成" : targetLane === "unsubmitted" ? "未提交" : "待处理"}`, "success");
  }
}

// 任务中心首页整体渲染：统计卡 + 聚焦卡 + 任务卡片网格 + 角标/芯片
function renderTaskCenter() {
  if (!elements.taskCenterView) return;

  // 统计卡始终使用全局计数，不受筛选影响
  const total = weeklyTasks.length;
  const running = weeklyTasks.filter((task) => task.status === "running" || task.status === "evaluating").length;
  const paused = weeklyTasks.filter((task) => task.status === "paused").length;
  const unsubmitted = weeklyTasks.filter((task) => task.status === "unsubmitted").length;
  const completed = weeklyTasks.filter((task) => task.status === "completed").length;

  elements.statTotal.textContent = String(total);
  elements.statRunning.textContent = String(running);
  elements.statPaused.textContent = String(paused);
  if (elements.statUnsubmitted) elements.statUnsubmitted.textContent = String(unsubmitted);
  elements.statCompleted.textContent = String(completed);
  elements.homeWeekSub.textContent = `${new Date().getFullYear()} 年第 ${getIsoWeekNumber()} 周 · 任务文档目录已挂载`;

  const pendingCount = total - completed;
  elements.taskCenterBadge.hidden = pendingCount <= 0;
  elements.taskCenterBadge.textContent = String(pendingCount);

  syncTaskFilterControls();
  renderTaskDuplicateAlert();
  renderFocusCard();

  const statusFilter = taskCenterFilters.status || "all";
  const archivedOnly = statusFilter === "archived";
  const isFiltered = Boolean(taskCenterFilters.query || statusFilter !== "all" || taskCenterFilters.school);
  const filteredTasks = getVisibleTasks();
  const focusMode = taskCenterViewMode === "focus" && !isFiltered;
  const visibleTasks = focusMode ? selectFocusTasks(filteredTasks) : filteredTasks;
  const openTaskCount = weeklyTasks.filter((task) => !task.archived && task.status !== "completed").length;
  if (elements.taskViewSummary) {
    if (isFiltered) {
      elements.taskViewSummary.textContent = `筛选结果 ${visibleTasks.length} 项，顶部统计仍按全部任务计算。`;
    } else if (focusMode) {
      const hiddenCount = Math.max(0, openTaskCount - visibleTasks.length);
      elements.taskViewSummary.textContent = hiddenCount
        ? `优先展示 ${visibleTasks.length} / ${openTaskCount} 项未完成任务，另有 ${hiddenCount} 项可在「全部任务」查看。`
        : `当前 ${visibleTasks.length} 项未完成任务均已列出。`;
    } else {
      elements.taskViewSummary.textContent = `完整展示 ${visibleTasks.length} 项未归档任务。`;
    }
  }

  // 进行中/评估中默认只出现在聚焦卡；网格展示 待处理+已暂停 / 未提交 / 已完成
  // 指定状态 chip 时把可见集直接落到对应分区；归档模式单独一区
  let activeGroup = [];
  let unsubmittedGroup = [];
  let doneGroup = [];
  if (archivedOnly) {
    doneGroup = sortTasksByWeekday(visibleTasks);
  } else if (statusFilter === "pending" || statusFilter === "paused" || statusFilter === "running") {
    activeGroup = sortTasksByWeekday(visibleTasks);
  } else if (statusFilter === "unsubmitted") {
    unsubmittedGroup = visibleTasks;
  } else if (statusFilter === "completed") {
    doneGroup = visibleTasks;
  } else if (focusMode) {
    activeGroup = sortTasksByWeekday(visibleTasks.filter((task) => (
      task.status === "pending"
      || task.status === "paused"
      || task.status === "running"
      || task.status === "evaluating"
    ))).filter((task) => !(pipelineState.active && pipelineState.taskId === task.id));
    unsubmittedGroup = visibleTasks.filter((task) => task.status === "unsubmitted");
  } else {
    activeGroup = sortTasksByWeekday(visibleTasks.filter((task) => task.status === "pending" || task.status === "paused"));
    unsubmittedGroup = visibleTasks.filter((task) => task.status === "unsubmitted");
    doneGroup = visibleTasks.filter((task) => task.status === "completed");
  }

  const activeLabel = {
    all: "待处理 / 已暂停",
    pending: "待处理",
    running: "进行中",
    paused: "已暂停"
  }[statusFilter] || "待处理 / 已暂停";
  const resolvedActiveLabel = focusMode ? "现在优先处理" : activeLabel;

  if (elements.sectionActive) {
    elements.sectionActive.textContent = resolvedActiveLabel;
    elements.sectionActive.hidden = archivedOnly || statusFilter === "unsubmitted" || statusFilter === "completed";
  }
  if (elements.sectionDone) {
    elements.sectionDone.textContent = archivedOnly ? "已归档" : "已完成";
    elements.sectionDone.hidden = statusFilter === "pending" || statusFilter === "paused" || statusFilter === "running" || statusFilter === "unsubmitted";
  }

  const showActiveGrid = !(archivedOnly || statusFilter === "unsubmitted" || statusFilter === "completed");
  elements.taskGridActive.replaceChildren();
  elements.taskGridActive.hidden = !showActiveGrid;
  if (showActiveGrid) {
    if (activeGroup.length) {
      activeGroup.forEach((task) => elements.taskGridActive.append(taskCardElement(task)));
    } else {
      const empty = document.createElement("div");
      empty.className = "task-grid-empty";
      empty.textContent = isFiltered
        ? "没有符合筛选条件的任务。"
        : "暂无待处理任务。点击右上角「添加任务」开始。";
      elements.taskGridActive.append(empty);
    }
  }

  if (elements.sectionUnsubmitted && elements.taskGridUnsubmitted) {
    const showUnsubmitted = !archivedOnly && (statusFilter === "unsubmitted" || (statusFilter === "all" && unsubmittedGroup.length > 0));
    elements.sectionUnsubmitted.hidden = !showUnsubmitted;
    elements.taskGridUnsubmitted.hidden = !showUnsubmitted;
    elements.taskGridUnsubmitted.replaceChildren();
    if (showUnsubmitted) {
      if (unsubmittedGroup.length) {
        unsubmittedGroup.forEach((task) => elements.taskGridUnsubmitted.append(taskCardElement(task)));
      } else {
        const empty = document.createElement("div");
        empty.className = "task-grid-empty";
        empty.textContent = "没有符合筛选条件的未提交任务。";
        elements.taskGridUnsubmitted.append(empty);
      }
    }
  }

  const showDoneGrid = !focusMode && (archivedOnly || statusFilter === "completed" || statusFilter === "all");
  elements.taskGridDone.replaceChildren();
  if (elements.sectionDone) elements.sectionDone.hidden = !showDoneGrid;
  elements.taskGridDone.hidden = !showDoneGrid;
  if (showDoneGrid) {
    if (doneGroup.length) {
      doneGroup.forEach((task) => elements.taskGridDone.append(taskCardElement(task)));
    } else {
      const empty = document.createElement("div");
      empty.className = "task-grid-empty";
      if (archivedOnly) empty.textContent = "没有已归档的任务。";
      else empty.textContent = isFiltered ? "没有符合筛选条件的已完成任务。" : "本周还没有已完成的任务。";
      elements.taskGridDone.append(empty);
    }
  }

  if (activeTabId === TASK_CENTER_ID) {
    updateTopbarForActive(null);
  }

  // V3.2 P3-#3：重渲染后恢复之前展开的子任务 popover，避免切状态时闪关
  if (openSubtaskPopoverTaskId) {
    const card = elements.taskCenterView.querySelector(`.task-card[data-id="${openSubtaskPopoverTaskId}"]`);
    const popover = card?.querySelector(".subtask-popover");
    if (popover) popover.classList.add("open");
    else openSubtaskPopoverTaskId = null;
  }

  // 异步回扫可见任务产物徽章（不阻塞渲染；归档任务跳过）
  scheduleVisibleArtifactRefresh();
  setupTaskLaneDragAndDrop();
}

function taskFromForm() {
  const id = document.querySelector("#task-id").value || `task-${Date.now()}`;
  const existing = weeklyTasks.find((task) => task.id === id) || {};
  const status = ["pending", "paused", "unsubmitted", "completed"].includes(elements.taskStatus.value)
    ? elements.taskStatus.value
    : (existing.status || "pending");
  const existingSubtasks = normalizeSubtasks(existing.subtasks, Math.max(1, Number(document.querySelector("#task-quantity").value) || 1));
  const subtasks = subtasksForTaskStatus(existingSubtasks, existing.status, status);
  const dueDate = normalizeDueDate(document.querySelector("#task-due-date")?.value || existing.dueDate);
  let completedAt = existing.completedAt || "";
  if (status === "completed") {
    if (existing.status !== "completed" || !completedAt) completedAt = new Date().toISOString();
  } else {
    completedAt = "";
  }
  return {
    id,
    school: document.querySelector("#task-school").value.trim(),
    course: document.querySelector("#task-course").value.trim(),
    taskType: document.querySelector("#task-type").value,
    quantity: Math.max(1, Number(document.querySelector("#task-quantity").value) || 1),
    status,
    owner: document.querySelector("#task-owner").value.trim(),
    weekday: existing.weekday || "",
    note: existing.note || "",
    dueDate,
    completedAt,
    sortKey: Number.isFinite(Number(existing.sortKey)) ? Number(existing.sortKey) : 0,
    subtasks,
    chatLogPath: existing.chatLogPath || "",
    reportPath: existing.reportPath || "",
    taskFolder: existing.taskFolder || "",
    step: existing.step || "testing",
    cleanupPending: Boolean(existing.cleanupPending),
    deletePending: Boolean(existing.deletePending),
    archived: Boolean(existing.archived),
    cardCopied: existing.cardCopied && typeof existing.cardCopied === "object" ? existing.cardCopied : {}
  };
}

async function upsertWeeklyTask(task) {
  const index = weeklyTasks.findIndex((candidate) => candidate.id === task.id);
  if (index >= 0) weeklyTasks[index] = task;
  else weeklyTasks.push(task);
  await persistWeeklyTasks();
}

function editWeeklyTask(id) {
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return;
  openTaskForm(task);
}

// 重新打开已完成/未提交任务：仅回退状态到待处理；任务文件夹与产物（chatLogPath/reportPath）全部保留
async function reopenWeeklyTask(id) {
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task || !["completed", "unsubmitted"].includes(task.status)) return;
  await updateTaskFields(id, {
    status: "pending",
    subtasks: taskSubtasks(task).map((subtask) => ({ ...subtask, status: "pending" }))
  });
  showToast("任务已重新打开", "success");
}

// M4：删除任务改走确认 dialog（与结束任务三出口同风格），避免单击误删任务记录与产物
let pendingDeleteTaskId = null;
function deleteWeeklyTask(id) {
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return;
  pendingDeleteTaskId = id;
  if (elements.deleteTaskDesc) {
    elements.deleteTaskDesc.textContent =
      `确认删除「${task.school || ""} ${task.course || ""}」？删除任务记录将一并清理其临时任务文件夹（产物不可恢复），此操作无法撤销。`;
  }
  elements.deleteTaskDialog?.showModal();
}

async function performDeleteWeeklyTask(id) {
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return;
  const folderPath = pipelineState.taskId === id ? pipelineState.taskFolder : task?.taskFolder || "";
  const previousDeletePending = task.deletePending;
  task.deletePending = true;
  try {
    await persistWeeklyTasks();
  } catch (error) {
    task.deletePending = previousDeletePending;
    console.error("保存任务删除标记失败:", error);
    showToast("无法保存删除操作，任务和临时文件均已保留", "error");
    return;
  }
  taskTransitionGeneration += 1;
  if (pipelineState.taskId === id) {
    pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
    await updateTaskRail(null);
  }
  const cleaned = !folderPath || await window.workbench.cleanupTaskFolder(folderPath).catch(() => false);
  if (!cleaned) {
    showToast("任务已标记删除；临时文件清理失败，下次启动会重试", "error");
    return;
  }
  weeklyTasks = weeklyTasks.filter((candidate) => candidate.id !== id);
  try {
    await persistWeeklyTasks();
  } catch (error) {
    console.error("确认任务删除状态失败:", error);
    showToast("任务临时文件已清理；记录将在下次启动时自动移除", "error");
    return;
  }
  showToast("任务已删除", "success");
}

async function updateTaskFields(id, fields) {
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return null;
  const next = { ...fields };
  if (Object.prototype.hasOwnProperty.call(next, "status")) {
    if (next.status === "completed") {
      if (task.status !== "completed" || !task.completedAt) {
        next.completedAt = next.completedAt || new Date().toISOString();
      }
    } else if (task.status === "completed" || next.status) {
      next.completedAt = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(next, "dueDate")) {
    next.dueDate = normalizeDueDate(next.dueDate);
  }
  Object.assign(task, next);
  await persistWeeklyTasks();
  return weeklyTasks.find((candidate) => candidate.id === id) || null;
}

// 预览字段标签与来源标记文案（问题 #2：inferred/default/manual 必须明确标识）
const IMPORT_FIELD_LABELS_FULL = {
  school: "学校", course: "课程", taskType: "类型", quantity: "数量",
  status: "状态", owner: "负责人", weekday: "星期", note: "备注", subtasks: "子任务"
};
const IMPORT_EVIDENCE_LABELS = { source: "原文", derived: "推导", default: "默认", inferred: "AI推断", manual: "手动" };
// 当前展开编辑的行（问题 #2：应用前可逐字段编辑）
let importEditTarget = null;

function importRowMeta(task) {
  return importPreviewSource?.metaByKey?.get(todoImportKey(task)) || null;
}

// 行内编辑表单（问题 #2）：8 字段可改，保存前过 validateImportedTask
function renderImportEditForm(row, groupKey, index) {
  const task = row.task;
  const form = document.createElement("form");
  form.className = "import-edit-form";
  form.dataset.editGroup = groupKey;
  form.dataset.editIndex = String(index);
  const typeOptions = TODO_TYPE_MAP
    .map(([label, value]) => `<option value="${value}" ${task.taskType === value ? "selected" : ""}>${escapeHtml(label)}</option>`)
    .join("");
  const weekdayOptions = ['<option value="">未设置</option>']
    .concat(TODO_WEEKDAYS.map((day) => `<option value="${day}" ${task.weekday === day ? "selected" : ""}>${day}</option>`))
    .join("");
  const statusOptions = [["pending", "未完成"], ["unsubmitted", "未提交"], ["completed", "已完成"]]
    .map(([value, label]) => `<option value="${value}" ${task.status === value ? "selected" : ""}>${label}</option>`)
    .join("");
  form.innerHTML = `
    <div class="import-edit-grid">
      <label>学校 <input name="school" value="${escapeHtml(task.school)}" /></label>
      <label>课程 <input name="course" value="${escapeHtml(task.course)}" /></label>
      <label>类型 <select name="taskType">${typeOptions}</select></label>
      <label>数量 <input name="quantity" type="number" min="1" max="999" value="${Number(task.quantity) || 1}" /></label>
      <label>状态 <select name="status">${statusOptions}</select></label>
      <label>负责人 <input name="owner" value="${escapeHtml(task.owner)}" /></label>
      <label>星期 <select name="weekday">${weekdayOptions}</select></label>
      <label>备注 <input name="note" value="${escapeHtml(task.note)}" /></label>
    </div>
    <small class="import-edit-error" hidden></small>
    <div class="import-edit-actions">
      <button type="submit" class="secondary-button">保存修改</button>
      <button type="button" class="secondary-button" data-edit-cancel="1">取消编辑</button>
    </div>
  `;
  return form;
}

function renderImportPreviewGroup(key, title, rows, { collapsed = false, selectable = true } = {}) {
  const section = document.createElement("section");
  section.className = "import-group";
  let container = section;
  if (collapsed) {
    // 无变化组默认折叠：<details> 不带 open，点 summary 展开
    const details = document.createElement("details");
    details.innerHTML = `<summary><h3>${escapeHtml(title)} <span>${rows.length}</span></h3></summary>`;
    section.append(details);
    container = details;
  } else {
    section.innerHTML = `<h3>${escapeHtml(title)} <span>${rows.length}</span></h3>`;
  }
  const list = document.createElement("div");
  list.className = "import-list";
  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "import-empty";
    empty.textContent = "暂无";
    list.append(empty);
  } else {
    rows.forEach((row, index) => {
      const task = row.task;
      const meta = importRowMeta(task);
      const isConflict = key === "conflicts";
      const item = document.createElement("label");
      item.className = `import-row${!task.taskType || isConflict ? " warning" : ""}`;
      // 冲突行必须先选定目标任务才允许勾选（问题 #6）
      const checkboxDisabled = isConflict && !row.targetId;
      const checkbox = selectable
        ? `<input type="checkbox" data-group="${key}" data-index="${index}" ${row.selected ? "checked" : ""} ${checkboxDisabled ? "disabled" : ""} />`
        : '<input type="checkbox" disabled />';
      const diffs = row.diffs?.length
        ? `<div class="import-diffs">${row.diffs.map((diff) => `<span><b>${escapeHtml(diff.label)}</b> ${escapeHtml(diff.from)} → ${escapeHtml(diff.to)}</span>`).join("")}</div>`
        : "";
      const warning = task.taskType ? "" : '<span class="import-warning">缺少任务类型，请先编辑指定类型</span>';
      // 问题 #2：原文行、字段来源标记（非 source 的字段明确标识）、AI 置信度、告警
      const sourceHtml = meta
        ? `<small class="import-source-text">第 ${meta.sourceLine} 行原文：${escapeHtml(meta.sourceText)}</small>`
        : "";
      const originBadge = meta?.origin === "ai"
        ? `<span class="import-origin-ai">AI 解析${Number.isFinite(meta.confidence) ? ` · 置信度 ${Math.round(meta.confidence * 100)}%` : ""}</span>`
        : "";
      const evidenceChips = meta
        ? Object.entries(meta.fieldEvidence || {})
            .filter(([field, entry]) => entry && entry.kind && entry.kind !== "source" && String(task[field] ?? "") !== "")
            .map(([field, entry]) => `<span class="import-evidence import-evidence-${entry.kind}">${escapeHtml(IMPORT_FIELD_LABELS_FULL[field] || field)}：${IMPORT_EVIDENCE_LABELS[entry.kind] || entry.kind}</span>`)
            .join("")
        : "";
      const metaWarnings = meta?.warnings?.length
        ? `<small class="import-warning">${meta.warnings.map((text) => escapeHtml(text)).join("；")}</small>`
        : "";
      // 问题 #6：冲突候选清单，用户明确选择目标任务后才可勾选
      const conflictHtml = isConflict
        ? `<div class="import-conflict-list"><small>同键存在 ${row.candidates.length} 个现有任务，请选择要更新的目标：</small>${row.candidates.map((candidate) => `
            <label class="import-conflict-candidate">
              <input type="radio" name="import-conflict-${index}" value="${escapeHtml(candidate.id)}" data-conflict-index="${index}" ${row.targetId === candidate.id ? "checked" : ""} />
              <span>${escapeHtml(candidate.id)} · ${escapeHtml(taskStatusLabel(candidate.status))} · ${Number(candidate.quantity) || 1}个 · ${escapeHtml(candidate.owner || "未指定")}</span>
            </label>`).join("")}</div>`
        : "";
      const editBtn = selectable
        ? `<button type="button" class="import-edit-btn" data-edit-group="${key}" data-edit-index="${index}">编辑字段</button>`
        : "";
      item.innerHTML = `
        ${checkbox}
        <span class="import-row-body">
          <strong>${escapeHtml(importPreviewTaskTitle(task))} ${originBadge}</strong>
          <small>${escapeHtml(taskStatusLabel(task.status))} · ${Number(task.quantity) || 1}个 · ${escapeHtml(task.owner || "未指定")}${task.weekday ? ` · ${escapeHtml(task.weekday)}` : ""}</small>
          ${sourceHtml}
          ${evidenceChips ? `<span class="import-evidence-list">${evidenceChips}</span>` : ""}
          ${warning}
          ${metaWarnings}
          ${diffs}
          ${conflictHtml}
          ${editBtn}
        </span>
      `;
      list.append(item);
      if (importEditTarget && importEditTarget.group === key && importEditTarget.index === index) {
        list.append(renderImportEditForm(row, key, index));
      }
    });
  }
  container.append(list);
  return section;
}

function renderImportPreview() {
  if (!importPreviewState || !elements.importPreviewGroups) return;
  const { added, updated, unchanged, unparsed } = importPreviewState;
  const conflicts = importPreviewState.conflicts || [];
  elements.importPreviewSummary.textContent =
    `新增 ${added.length} 条，更新 ${updated.length} 条，疑似重复 ${conflicts.length} 条，无变化 ${unchanged.length} 条，无法解析 ${unparsed.length} 条。冲突与低置信度候选默认不勾选。`;
  elements.importPreviewGroups.replaceChildren(
    renderImportPreviewGroup("added", "新增", added),
    renderImportPreviewGroup("updated", "更新", updated),
    renderImportPreviewGroup("conflicts", "疑似重复/冲突", conflicts),
    renderImportPreviewGroup("unchanged", "无变化", unchanged, { collapsed: true, selectable: false }),
    renderUnparsedImportGroup(unparsed)
  );
  // 每次整体重渲染后统一注册一次事件（修复旧实现重复注册 change 监听的问题）
  elements.importPreviewGroups.querySelectorAll('input[type="checkbox"][data-group]').forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const rows = importPreviewState?.[checkbox.dataset.group];
      const row = rows?.[Number(checkbox.dataset.index)];
      if (row) row.selected = checkbox.checked;
      renderImportPreview();
    });
  });
  // 冲突组（问题 #6）：先用 radio 明确选定目标任务，行才可勾选
  elements.importPreviewGroups.querySelectorAll('input[type="radio"][data-conflict-index]').forEach((radio) => {
    radio.addEventListener("change", () => {
      const row = importPreviewState?.conflicts?.[Number(radio.dataset.conflictIndex)];
      if (!row) return;
      row.targetId = radio.value;
      row.selected = true;
      renderImportPreview();
    });
  });
  // 逐字段编辑（问题 #2）：展开/收起编辑表单，保存走 saveImportRowEdit
  elements.importPreviewGroups.querySelectorAll("button[data-edit-group]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      importEditTarget = { group: button.dataset.editGroup, index: Number(button.dataset.editIndex) };
      renderImportPreview();
    });
  });
  elements.importPreviewGroups.querySelectorAll("form.import-edit-form").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      saveImportRowEdit(form.dataset.editGroup, Number(form.dataset.editIndex), form);
    });
    form.querySelector("[data-edit-cancel]")?.addEventListener("click", () => {
      importEditTarget = null;
      renderImportPreview();
    });
  });
  // 冲突行只有选定 targetId 后才计入导入（问题 #6：禁止自动选择）
  const selectedCount =
    [...added, ...updated].filter((row) => row.selected).length +
    conflicts.filter((row) => row.selected && row.targetId).length;
  elements.importPreviewApply.disabled = selectedCount <= 0;
  elements.importPreviewApply.textContent = selectedCount > 0 ? `导入所选 (${selectedCount})` : "导入所选";
}

function renderUnparsedImportGroup(entries) {
  const section = document.createElement("section");
  section.className = "import-group";
  section.innerHTML = `<h3>无法解析 <span>${entries.length}</span></h3>`;
  const list = document.createElement("div");
  list.className = "import-list";
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "import-empty";
    empty.textContent = "暂无";
    list.append(empty);
  } else {
    entries.forEach((entry, index) => {
      // 行前勾选框：选中的行才会被发给 AI 解析（默认全选）
      // 问题 #3：逐行显示行号与失败原因，用户能看到哪些行失败/未发送
      const item = document.createElement("label");
      item.className = "import-row import-row-unparsed";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkbox.dataset.aiLine = String(index);
      const body = document.createElement("span");
      body.className = "import-row-body";
      const text = document.createElement("span");
      text.textContent = entry.sourceLine ? `第 ${entry.sourceLine} 行：${entry.sourceText}` : String(entry.sourceText || "");
      const reason = document.createElement("small");
      reason.className = "import-warning";
      reason.textContent = entry.reason || "无法解析";
      body.append(text, reason);
      item.append(checkbox, body);
      list.append(item);
    });
  }
  section.append(list);
  // AI 操作区：只在有内容可发送时启用；模型失败/超时时规则解析结果保持不变
  const actions = document.createElement("div");
  actions.className = "import-ai-actions";
  const aiSelected = document.createElement("button");
  aiSelected.type = "button";
  aiSelected.className = "secondary-button";
  aiSelected.textContent = "使用 AI 解析所选行";
  aiSelected.disabled = importAiBusy || !entries.length;
  aiSelected.addEventListener("click", () => {
    const selected = [...section.querySelectorAll("input[data-ai-line]:checked")]
      .map((input) => entries[Number(input.dataset.aiLine)])
      .filter(Boolean);
    runAiParseOnLines(selected, "selected");
  });
  const aiAll = document.createElement("button");
  aiAll.type = "button";
  aiAll.className = "secondary-button";
  aiAll.textContent = "AI 重新解析全部";
  aiAll.disabled = importAiBusy || !(importPreviewSource?.rawLines?.length);
  aiAll.addEventListener("click", () => runAiParseOnLines(importPreviewSource?.rawLines || [], "all"));
  actions.append(aiSelected, aiAll);
  // 问题 #4：请求进行中提供真取消（主进程 abort 网络请求）
  if (importAiBusy) {
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "secondary-button";
    cancelBtn.textContent = "取消解析";
    cancelBtn.addEventListener("click", () => cancelAiParse());
    actions.append(cancelBtn);
  }
  const feedback = document.createElement("small");
  feedback.className = "helper-text import-ai-feedback";
  feedback.textContent = importAiBusy ? "AI 解析中…" : importAiFeedback;
  actions.append(feedback);
  section.append(actions);
  return section;
}

// 二次确认将发送的文本 → 发送 → AI 结果按原文/行号合并进预览（问题 #3：不整体覆盖规则结果）
async function runAiParseOnLines(entries, mode) {
  if (importAiBusy || !importPreviewState || !importPreviewSource) return;
  const clean = (entries || [])
    .map((entry) => ({ sourceLine: Number(entry?.sourceLine) || 0, sourceText: String(entry?.sourceText || "").trim() }))
    .filter((entry) => entry.sourceText);
  if (!clean.length) {
    importAiFeedback = "请先勾选要发送的行";
    renderImportPreview();
    return;
  }
  // 只发送选中的任务文本；发送前逐行展示，用户确认后才出网（计划书 §M3）
  const previewLines = clean.slice(0, 10).map((entry) => `· ${entry.sourceText}`).join("\n");
  const more = clean.length > 10 ? `\n…共 ${clean.length} 行` : "";
  const label = mode === "all" ? "AI 将重新解析全部任务行" : "AI 将解析以下所选行";
  if (!window.confirm(`${label}，以下文本将发送给公司模型网关：\n\n${previewLines}${more}\n\n确认发送？`)) return;

  const token = importPreviewToken;
  // 问题 #4：requestId 交给主进程登记 AbortController，取消时真正中止网络请求
  const requestId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  importAiRequestId = requestId;
  importAiBusy = true;
  importAiFeedback = "";
  renderImportPreview();
  let result;
  try {
    result = await window.workbench.aiParseTodoLines({ lines: clean.map((entry) => entry.sourceText), requestId });
  } catch {
    result = { ok: false, error: "AI 解析调用失败" };
  }
  // 预览已关闭或重开：迟到结果不得覆盖新预览（先判代际，再改任何状态）
  if (token !== importPreviewToken || !importPreviewState || !importPreviewSource) return;
  importAiBusy = false;
  if (importAiRequestId === requestId) importAiRequestId = "";
  if (result?.cancelled) {
    // 取消后任务数据与预览数据均保持原样（问题 #4）
    importAiFeedback = "已取消 AI 解析（规则解析结果已保留）";
    renderImportPreview();
    return;
  }
  if (!result?.ok) {
    // AI 失败：规则解析结果原封不动，只提示错误
    importAiFeedback = `AI 解析失败：${result?.error || "未知错误"}（规则解析结果已保留）`;
    renderImportPreview();
    return;
  }
  const { merged, skipped, failed } = mergeAiResultIntoPreview(result, clean);
  rebuildImportPreviewState({ preserveSelection: true });
  const parts = [`AI 解析完成：${merged} 行进入预览`];
  if (skipped) parts.push(`${skipped} 行已有结果未覆盖`);
  if (failed) parts.push(`${failed} 行仍无法解析`);
  if (Array.isArray(result.warnings) && result.warnings.length) parts.push(result.warnings.join("；"));
  importAiFeedback = parts.join("，");
  renderImportPreview();
}

// AI 结果合并（问题 #3）：已有结果的原文行跳过不覆盖；新行带 origin=ai 与低置信度标记
function mergeAiResultIntoPreview(result, sentEntries) {
  const knownTexts = new Set((importPreviewSource.meta || []).map((meta) => meta.sourceText));
  let merged = 0;
  let skipped = 0;
  for (const item of result.items || []) {
    const sent = sentEntries[Number(item.sourceLine) - 1];
    const sourceText = String(item.sourceText || sent?.sourceText || "").trim();
    if (!sourceText || knownTexts.has(sourceText)) {
      skipped += 1;
      continue;
    }
    const evidence = item.evidence || {};
    const hasInferred = Object.values(evidence).some(
      (entry) => entry && (entry.kind === "inferred" || entry.kind === "default")
    );
    importPreviewSource.tasks.push({ ...item.task });
    importPreviewSource.meta.push({
      key: todoImportKey(normalizeImportedTodoTask(item.task)),
      sourceLine: sent?.sourceLine || 0,
      sourceText,
      fieldEvidence: evidence,
      confidence: Number(item.confidence),
      warnings: Array.isArray(item.warnings) ? item.warnings : [],
      origin: "ai",
      // 问题 #1/#2：低置信度或含推断/默认字段的候选默认不勾选
      lowTrust: Boolean(item.lowConfidence) || hasInferred
    });
    knownTexts.add(sourceText);
    // 成功解析的行离开「无法解析」组
    importPreviewSource.unresolved = importPreviewSource.unresolved.filter(
      (entry) => String(entry.sourceText || "").trim() !== sourceText
    );
    merged += 1;
  }
  let failed = 0;
  for (const entry of result.unresolved || []) {
    failed += 1;
    const sent = sentEntries[Number(entry.sourceLine) - 1];
    const sourceText = String(entry.sourceText || sent?.sourceText || "").trim();
    const existing = importPreviewSource.unresolved.find(
      (candidate) => String(candidate.sourceText || "").trim() === sourceText
    );
    if (existing) existing.reason = entry.reason || existing.reason;
    else if (sourceText) {
      importPreviewSource.unresolved.push({
        sourceLine: sent?.sourceLine || 0,
        sourceText,
        reason: entry.reason || "AI 无法解析"
      });
    }
  }
  return { merged, skipped, failed };
}

// 重建预览分组，保留用户已做的勾选与冲突目标选择（问题 #3：合并不重置用户操作）
function rebuildImportPreviewState({ preserveSelection = false } = {}) {
  const snapshot = new Map();
  if (preserveSelection && importPreviewState) {
    for (const group of ["added", "updated", "conflicts"]) {
      for (const row of importPreviewState[group] || []) {
        snapshot.set(`${group}:${todoImportKey(row.task)}`, { selected: row.selected, targetId: row.targetId || "" });
      }
    }
  }
  importPreviewState = buildTodoImportPreview(importPreviewSource.tasks, importPreviewSource.unresolved);
  importPreviewSource.metaByKey = new Map((importPreviewSource.meta || []).map((meta) => [meta.key, meta]));
  for (const group of ["added", "updated", "conflicts"]) {
    for (const row of importPreviewState[group] || []) {
      const key = todoImportKey(row.task);
      const saved = snapshot.get(`${group}:${key}`);
      if (saved) {
        row.selected = saved.selected;
        if (Object.prototype.hasOwnProperty.call(row, "targetId")) row.targetId = saved.targetId;
      } else if (importPreviewSource.metaByKey.get(key)?.lowTrust) {
        // 低置信度 / 含推断字段的 AI 候选默认不勾选（问题 #1/#2）
        row.selected = false;
      }
    }
  }
}

// 真取消（问题 #4）：请求主进程 abort 进行中的 AI 请求；迟到结果仍由代际令牌兜底
async function cancelAiParse() {
  const requestId = importAiRequestId;
  if (!requestId) return;
  try {
    await window.workbench.aiCancelParse?.(requestId);
  } catch {
    // 取消 IPC 失败不影响本地兜底：迟到结果由 importPreviewToken 拦截
  }
}

// 保存行内编辑（问题 #2）：先过本地 Schema 校验，失败只提示不落盘；改过的字段来源标记为 manual
function saveImportRowEdit(groupKey, index, form) {
  const row = importPreviewState?.[groupKey]?.[index];
  if (!row || !importPreviewSource) return;
  const data = new FormData(form);
  const edited = normalizeImportedTodoTask({
    ...row.task,
    school: String(data.get("school") || "").trim(),
    course: String(data.get("course") || "").trim(),
    taskType: String(data.get("taskType") || ""),
    quantity: Number(data.get("quantity")),
    status: String(data.get("status") || "pending"),
    owner: String(data.get("owner") || "").trim(),
    weekday: String(data.get("weekday") || ""),
    note: String(data.get("note") || "").trim()
  });
  const issues = validateImportedTask(edited);
  const errorBox = form.querySelector(".import-edit-error");
  if (issues.length) {
    if (errorBox) {
      errorBox.textContent = issues.join("；");
      errorBox.hidden = false;
    }
    return;
  }
  // 同步修改数据源中的对应任务（按规范化后完全相等定位，避免误改同名行）
  const oldNormalized = JSON.stringify(normalizeImportedTodoTask(row.task));
  const sourceIndex = importPreviewSource.tasks.findIndex(
    (task) => JSON.stringify(normalizeImportedTodoTask(task)) === oldNormalized
  );
  if (sourceIndex >= 0) {
    importPreviewSource.tasks[sourceIndex] = { ...importPreviewSource.tasks[sourceIndex], ...edited };
  }
  const meta = importPreviewSource.metaByKey?.get(todoImportKey(row.task));
  if (meta) {
    for (const field of TODO_IMPORT_FIELDS) {
      if (String(row.task[field] ?? "") !== String(edited[field] ?? "")) {
        meta.fieldEvidence = { ...meta.fieldEvidence, [field]: { kind: "manual", text: "" } };
      }
    }
    meta.key = todoImportKey(edited);
    // 手动确认过的行不再按低置信度处理
    meta.lowTrust = false;
  }
  importEditTarget = null;
  rebuildImportPreviewState({ preserveSelection: true });
  renderImportPreview();
}

// 接收 parseTodoDocument 契约 { items, unresolved, warnings }，为每行建立来源证据 meta（问题 #2）
function openImportPreview(doc, rawText = "") {
  importPreviewToken += 1;
  importAiBusy = false;
  importAiFeedback = "";
  importAiRequestId = "";
  importEditTarget = null;
  const items = Array.isArray(doc?.items) ? doc.items : [];
  const unresolved = Array.isArray(doc?.unresolved) ? doc.unresolved : [];
  // 原始非空行（带真实行号）：供「AI 重新解析全部」二次确认并发送
  const rawLines = [];
  String(rawText || "").replace(/\r\n/g, "\n").split("\n").forEach((line, index) => {
    const text = line.trim();
    if (text) rawLines.push({ sourceLine: index + 1, sourceText: text });
  });
  importPreviewSource = {
    tasks: items.map((item) => ({ ...item.task, subtaskMarks: item.subtaskMarks })),
    meta: items.map((item) => ({
      key: todoImportKey(normalizeImportedTodoTask(item.task)),
      sourceLine: item.sourceLine,
      sourceText: item.sourceText,
      fieldEvidence: item.fieldEvidence || {},
      confidence: NaN,
      warnings: Array.isArray(item.warnings) ? item.warnings : [],
      origin: "rule",
      lowTrust: false
    })),
    unresolved: unresolved.map((entry) => ({ ...entry })),
    metaByKey: new Map(),
    rawLines
  };
  rebuildImportPreviewState();
  renderImportPreview();
  elements.importPreviewDialog?.showModal();
}

async function applyTodoImportSelection() {
  if (!importPreviewState) return;
  const addedRows = importPreviewState.added.filter((row) => row.selected);
  const updatedRows = importPreviewState.updated.filter((row) => row.selected);
  // 冲突行必须由用户明确选定目标任务（问题 #6）
  const conflictRows = (importPreviewState.conflicts || []).filter((row) => row.selected && row.targetId);
  if (!addedRows.length && !updatedRows.length && !conflictRows.length) return;
  // 应用前明确确认（问题 #2）
  const summary = [`新增 ${addedRows.length} 条`, `更新 ${updatedRows.length} 条`];
  if (conflictRows.length) summary.push(`冲突更新 ${conflictRows.length} 条`);
  if (!window.confirm(`确认导入所选任务？（${summary.join("，")}）`)) return;
  let addedCount = 0;
  let updatedCount = 0;
  const now = Date.now();
  addedRows.forEach((row, index) => {
    weeklyTasks.push(normalizeWeeklyTask({ ...row.task, id: `task-${now}-${index}` }));
    addedCount += 1;
  });
  updatedRows.forEach((row) => {
    const target = weeklyTasks.find((task) => task.id === row.existingId);
    if (!target) return;
    for (const field of TODO_IMPORT_FIELDS) target[field] = row.task[field];
    updatedCount += 1;
  });
  conflictRows.forEach((row) => {
    const target = weeklyTasks.find((task) => task.id === row.targetId);
    if (!target) return;
    for (const field of TODO_IMPORT_FIELDS) target[field] = row.task[field];
    updatedCount += 1;
  });
  await persistWeeklyTasks();
  elements.importPreviewDialog?.close();
  importPreviewState = null;
  showToast(`导入完成：新增 ${addedCount} 条，更新 ${updatedCount} 条`, "success");
}

function todoReadErrorMessage(error) {
  return {
    "not-configured": "请先选择待做任务.txt",
    "not-found": "待做任务.txt 不存在，请重新选择",
    encoding: "文件编码不是 UTF-8，请用记事本另存为 UTF-8 后再导入"
  }[error] || error || "读取待做任务失败";
}

async function handleTodoImport() {
  try {
    const prefs = await window.workbench.getWorkbenchPrefs();
    if (!prefs?.todoFilePath) {
      const picked = await window.workbench.pickTodoFile();
      if (!picked) return;
      setTodoPathDisplay(picked);
    }
    const result = await window.workbench.readTodoFile();
    if (!result?.ok) {
      showToast(todoReadErrorMessage(result?.error), "error");
      return;
    }
    setTodoPathDisplay(result.path || "");
    openImportPreview(parseTodoDocument(result.text), result.text);
  } catch (error) {
    console.error("导入待做任务失败:", error);
    showToast("导入待做任务失败", "error");
  }
}

// ===== 任务状态写回待做任务.txt（仅手动触发） =====
let writebackState = null;

function renderWritebackChangedGroup(entries) {
  const changed = entries.filter((entry) => entry.changed);
  const section = document.createElement("section");
  section.className = "import-group";
  section.innerHTML = `<h3>变更 <span>${changed.length}</span></h3>`;
  const list = document.createElement("div");
  list.className = "import-list";
  if (!changed.length) {
    const empty = document.createElement("div");
    empty.className = "import-empty";
    empty.textContent = "暂无";
    list.append(empty);
  } else {
    for (const entry of changed) {
      const item = document.createElement("div");
      item.className = "import-row wb-diff-row";
      item.innerHTML = `
        <span class="import-row-body">
          <small class="wb-diff-old">${escapeHtml(entry.oldLine)}</small>
          <small class="wb-diff-new">${escapeHtml(entry.newLine)}</small>
        </span>
      `;
      list.append(item);
    }
  }
  section.append(list);
  return section;
}

function renderWritebackUnchangedGroup(entries) {
  const unchanged = entries.filter((entry) => !entry.changed && entry.oldLine.trim());
  const section = document.createElement("section");
  section.className = "import-group";
  const details = document.createElement("details");
  details.className = "wb-unchanged";
  details.innerHTML = `<summary>无变化 <span>${unchanged.length}</span>（含未匹配/无法解析行，原样保留）</summary>`;
  const list = document.createElement("div");
  list.className = "import-list";
  for (const entry of unchanged) {
    const item = document.createElement("div");
    item.className = "import-row import-row-unparsed";
    item.textContent = entry.oldLine;
    list.append(item);
  }
  if (!unchanged.length) {
    const empty = document.createElement("div");
    empty.className = "import-empty";
    empty.textContent = "暂无";
    list.append(empty);
  }
  details.append(list);
  section.append(details);
  return section;
}

function renderWritebackOnlyGroup(onlyInWorkbench, appendSelected) {
  const section = document.createElement("section");
  section.className = "import-group";
  section.innerHTML = `<h3>仅工作台 <span>${onlyInWorkbench.length}</span>（默认不写回，勾选后追加到文件末尾）</h3>`;
  const list = document.createElement("div");
  list.className = "import-list";
  if (!onlyInWorkbench.length) {
    const empty = document.createElement("div");
    empty.className = "import-empty";
    empty.textContent = "暂无";
    list.append(empty);
  } else {
    onlyInWorkbench.forEach((task, index) => {
      const item = document.createElement("label");
      item.className = "import-row";
      item.innerHTML = `
        <input type="checkbox" data-append-index="${index}" ${appendSelected.has(index) ? "checked" : ""} />
        <span class="import-row-body">
          <strong>${escapeHtml(importPreviewTaskTitle(task))}</strong>
          <small>${escapeHtml(serializeTodoLine(task))}</small>
        </span>
      `;
      list.append(item);
    });
  }
  section.append(list);
  return section;
}

function renderWritebackPreview() {
  if (!writebackState || !elements.writebackPreviewGroups) return;
  const { merge, appendSelected } = writebackState;
  const changedCount = merge.entries.filter((entry) => entry.changed).length;
  elements.writebackPreviewSummary.textContent =
    `变更 ${changedCount} 行，仅工作台 ${merge.onlyInWorkbench.length} 条（已勾选 ${appendSelected.size}）。确认前将自动备份 待做任务.txt.bak。`;
  elements.writebackPreviewGroups.replaceChildren(
    renderWritebackChangedGroup(merge.entries),
    renderWritebackUnchangedGroup(merge.entries),
    renderWritebackOnlyGroup(merge.onlyInWorkbench, appendSelected)
  );
  elements.writebackPreviewGroups.querySelectorAll("input[data-append-index]").forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const index = Number(checkbox.dataset.appendIndex);
      if (checkbox.checked) appendSelected.add(index);
      else appendSelected.delete(index);
      renderWritebackPreview();
    });
  });
  elements.writebackPreviewApply.disabled = changedCount <= 0 && appendSelected.size <= 0;
  elements.writebackPreviewApply.textContent =
    changedCount + appendSelected.size > 0 ? `确认写回 (${changedCount + appendSelected.size})` : "确认写回";
}

// 写回待做任务时排除已归档任务（不改文件中原有匹配行，也不追加归档项）
function activeTasksForWriteback(tasks = weeklyTasks) {
  return (Array.isArray(tasks) ? tasks : []).filter((task) => !task?.archived);
}

async function handleTodoWriteback() {
  try {
    const result = await window.workbench.readTodoFile();
    if (!result?.ok) {
      showToast(todoReadErrorMessage(result?.error), "error");
      return;
    }
    const activeTasks = activeTasksForWriteback();
    writebackState = {
      sourceText: result.text,
      merge: mergeTodoFile(result.text, activeTasks),
      appendSelected: new Set()
    };
    renderWritebackPreview();
    elements.writebackPreviewDialog?.showModal();
  } catch (error) {
    console.error("写回预览失败:", error);
    showToast("写回预览失败", "error");
  }
}

async function applyTodoWriteback() {
  if (!writebackState) return;
  const { sourceText, merge, appendSelected } = writebackState;
  const appendTasks = merge.onlyInWorkbench.filter((_task, index) => appendSelected.has(index));
  const finalMerge = mergeTodoFile(sourceText, activeTasksForWriteback(), appendTasks);
  const changedCount = finalMerge.entries.filter((entry) => entry.changed).length;
  try {
    const result = await window.workbench.writeTodoFile(finalMerge.text);
    if (!result?.ok) {
      showToast(`写回失败：${todoReadErrorMessage(result?.error)}`, "error");
      return;
    }
    elements.writebackPreviewDialog?.close();
    showToast(`写回完成：变更 ${changedCount} 行，追加 ${appendTasks.length} 行，备份已生成 .bak`, "success");
  } catch (error) {
    console.error("写回待做任务失败:", error);
    showToast("写回待做任务失败", "error");
  }
}

async function changeTodoFilePath() {
  try {
    const picked = await window.workbench.pickTodoFile();
    if (!picked) return;
    setTodoPathDisplay(picked);
    showToast("待做任务路径已更新", "success");
  } catch (error) {
    console.error("选择待做任务失败:", error);
    showToast("选择待做任务失败", "error");
  }
}

// 上传拦截（缺陷 #2 重做）：main 进程经 CDP 拦截 fileChooser 后推送 upload:choose-files，
// 这里决定注入来源：评估流水线队列优先 → 工作台浮层 → 异常时降级系统选择器
async function resolveUploadRequest(requestId, paths) {
  try {
    const result = await window.workbench.resolveUploadFiles(requestId, paths);
    if (paths.length && !result?.ok) {
      showToast(`文件注入失败：${result?.error || "未知错误"}，请改用系统选择器重试`, "error");
    }
  } catch (error) {
    console.error("上传注入回传失败:", error);
    showToast("文件注入失败，请重新点击上传按钮", "error");
  }
}

async function handleUploadChooseFiles({ requestId } = {}) {
  if (requestId === undefined) return;
  // 拦截开关由 main 按活动任务状态切换；若状态竞态导致无活动任务仍被拦截，降级系统选择器
  if (!pipelineState.active) {
    try {
      const paths = await window.workbench.pickSystemFiles();
      await resolveUploadRequest(requestId, Array.isArray(paths) ? paths : []);
    } catch (error) {
      console.error("降级系统选择器失败:", error);
      await resolveUploadRequest(requestId, []);
    }
    return;
  }
  // 评估流水线自动注入优先（行为与 V3.1 一致，不弹浮层）
  if (pipelineState.uploadQueue.length) {
    const nextPath = pipelineState.uploadQueue.shift();
    await resolveUploadRequest(requestId, nextPath ? [nextPath] : []);
    return;
  }
  if (pendingFilePick) {
    // 已有未完成的选择请求，直接取消新请求防止回调悬挂
    await resolveUploadRequest(requestId, []);
    return;
  }
  openFilePickOverlay((paths) => resolveUploadRequest(requestId, paths));
}

// ===== 全局上传注入浮层 =====
let pendingFilePick = null;
let filePickSelection = new Set();

function resolveFilePick(paths) {
  const callback = pendingFilePick;
  pendingFilePick = null;
  if (callback) {
    try { callback(paths); } catch (error) { console.warn("文件注入回调失败:", error); }
  }
  if (elements.filePickDialog.open) elements.filePickDialog.close();
}

function updateFilePickInjectButton() {
  elements.filePickInject.disabled = !filePickSelection.size;
  elements.filePickInject.textContent = filePickSelection.size
    ? `注入所选文件 (${filePickSelection.size})`
    : "注入所选文件";
}

async function openFilePickOverlay(callback) {
  pendingFilePick = callback;
  filePickSelection = new Set();
  updateFilePickInjectButton();
  elements.filePickList.replaceChildren();

  const folder = pipelineState.taskFolder || "";
  let files = [];
  if (folder) {
    try {
      files = (await window.workbench.listTaskFiles(folder)) || [];
    } catch (error) {
      console.warn("读取任务文件失败:", error);
    }
  }
  if (!pendingFilePick) return;

  if (files.length) {
    for (const file of files.sort((a, b) => b.mtime - a.mtime)) {
      const row = document.createElement("button");
      row.className = "fp-row";
      row.type = "button";
      row.innerHTML = `
        <span class="fp-check" aria-hidden="true">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </span>
        <span class="ra-ico">${fileKindSvg(file.name)}</span>
        <span class="ra-info">
          <span class="ra-name">${escapeHtml(file.relPath || file.name)}</span>
          <span class="ra-sub">${escapeHtml(`${formatFileSize(file.size)} · ${formatFileTime(file.mtime)}`)}</span>
        </span>
      `;
      row.addEventListener("click", () => {
        if (filePickSelection.has(file.path)) {
          filePickSelection.delete(file.path);
          row.classList.remove("selected");
        } else {
          filePickSelection.add(file.path);
          row.classList.add("selected");
        }
        updateFilePickInjectButton();
      });
      elements.filePickList.append(row);
    }
  } else {
    const empty = document.createElement("div");
    empty.className = "fp-empty";
    empty.textContent = "任务文件夹暂无文件。可改用系统选择器。";
    elements.filePickList.append(empty);
  }

  setWebviewPointerEvents(false);
  elements.filePickDialog.showModal();
}

function findTabByUrlPart(part) {
  return tabs.find((tab) => String(tab.url || "").toLowerCase().includes(part));
}

async function activateOrCreateTab(id, name, url) {
  const existing = tabs.find((tab) => tab.id === id) || tabs.find((tab) => tab.url === url);
  if (existing) {
    if (!(await prepareOneRendererTabSession(existing))) return false;
    activateTab(existing.id);
    return true;
  }
  const newTab = { id: id || createStableTabId("tab"), name, type: "web", url };
  if (!(await prepareOneRendererTabSession(newTab))) {
    showToast(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
    return false;
  }
  tabs.push(newTab);
  saveTabs();
  activeTabId = newTab.id;
  renderTabs();
  activateTab(newTab.id);
  return true;
}

function createStableTabId(prefix = "tab") {
  const safePrefix = String(prefix || "tab").replace(/[^a-z0-9_-]/gi, "-").slice(0, 32) || "tab";
  let candidate = "";
  try {
    candidate = `${safePrefix}-${crypto.randomUUID()}`;
  } catch {
    candidate = `${safePrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
  while (tabs.some((tab) => tab.id === candidate)) {
    candidate = `${safePrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
  return candidate;
}

function isTrainingPlatformNavigationUrl(value) {
  try {
    const parsed = new URL(String(value || ""));
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === TRAINING_PLATFORM_NAV_HOST;
  } catch {
    return false;
  }
}

function parseTrainingTaskNavigationUrl(value) {
  const rawUrl = String(value || "").trim();
  if (!rawUrl) return { ok: false, error: "请先粘贴训练页 URL" };
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "训练页 URL 无效，请粘贴完整 HTTPS 地址" };
  }
  if (!isTrainingPlatformNavigationUrl(parsed.toString())) {
    return { ok: false, error: `训练页 URL 只能使用 https://${TRAINING_PLATFORM_NAV_HOST}` };
  }
  const trainTaskId = String(parsed.searchParams.get("trainTaskId") || "").trim();
  if (!trainTaskId) {
    return { ok: false, error: "训练页 URL 必须包含 trainTaskId 参数" };
  }
  return { ok: true, url: parsed.toString(), trainTaskId };
}

async function openTrainingTaskPage(rawUrl = elements.trainingTaskUrl?.value) {
  const result = parseTrainingTaskNavigationUrl(rawUrl);
  if (!result.ok) {
    setTrainingStatus(result.error, "error");
    elements.trainingTaskUrl?.focus();
    return false;
  }

  let tab = tabs.find((candidate) => [candidate.url, candidate.lastSessionUrl, candidate.lastVisitedUrl]
    .some((value) => isTrainingPlatformNavigationUrl(value)));
  if (!tab) {
    const id = createStableTabId("training-platform");
    tab = {
      id,
      name: "教师平台",
      type: "web",
      url: TRAINING_PLATFORM_HOME_URL,
      returnBookmarkEnabled: true,
      returnBookmarkHidden: false
    };
    if (!(await prepareOneRendererTabSession(tab))) {
      setTrainingStatus(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
      return false;
    }
    tabs.push(tab);
    saveTabs();
    renderTabs();
  }

  if (!(await prepareOneRendererTabSession(tab))) {
    setTrainingStatus(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
    return false;
  }

  activateTab(tab.id);
  const webview = document.querySelector(`.tab-viewport[data-id="${tab.id}"] .tab-webview`);
  if (!webview?.loadURL) {
    setTrainingStatus("教师平台网页标签尚未就绪，请稍后重试", "error");
    return false;
  }
  const targetUrl = normalizeWorkbenchWebviewUrl(result.url);
  markWebviewNavigationIntent(webview, "navigate");
  if (tab.id === activeTabId) elements.addressInput.value = targetUrl;
  webview.loadURL(targetUrl).catch((error) => {
    console.warn("打开训练页失败:", error);
    setTrainingStatus("训练页打开失败，请确认 URL 仍有效", "error");
  });
  if (elements.trainingTaskUrl) elements.trainingTaskUrl.value = result.url;
  showToast("已在工作台打开训练任务页；返回助手后刷新页面上下文。", "success");
  return true;
}

async function openTrainingPlatformPage() {
  const existing = tabs.find((tab) => [tab.url, tab.lastSessionUrl, tab.lastVisitedUrl]
    .some((value) => isTrainingPlatformNavigationUrl(value)));
  if (existing) {
    if (!(await prepareOneRendererTabSession(existing))) {
      showToast(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
      return;
    }
    activateTab(existing.id);
    showToast("已切换到教师平台标签；进入带 trainTaskId 的能力训练任务页后，再回到助手刷新上下文。", "success");
    return;
  }

  const id = createStableTabId("training-platform");
  const tab = {
    id,
    name: "教师平台",
    type: "web",
    url: TRAINING_PLATFORM_HOME_URL,
    returnBookmarkEnabled: true,
    returnBookmarkHidden: false
  };
  if (!(await prepareOneRendererTabSession(tab))) {
    showToast(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
    return;
  }
  tabs.push(tab);
  saveTabs();
  renderTabs();
  activateTab(id);
  showToast("已打开教师平台标签；进入带 trainTaskId 的能力训练任务页后，再回到助手刷新上下文。", "success");
}

async function startTaskAutomation(id, subtaskIndex = null) {
  if (pipelineState.active) {
    showToast("当前已有正在运行的任务，请先暂停或结束当前任务。", "error");
    return;
  }
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return;
  const requestedSubtaskIndex = subtaskIndex !== null && Number.isInteger(Number(subtaskIndex)) ? Number(subtaskIndex) : null;
  const targetSubtaskIndex = requestedSubtaskIndex || nextRunnableSubtaskIndex(task);
  const subtasks = taskSubtasks(task);
  const targetSubtask = subtasks.find((subtask) => subtask.index === targetSubtaskIndex);
  const existingRunningIndex = runningSubtaskIndex(task);
  if (existingRunningIndex && existingRunningIndex !== targetSubtaskIndex) {
    showToast(`子任务 ${existingRunningIndex} 尚未结束，请先继续或结束它`, "error");
    return;
  }
  if (!targetSubtask || !["pending", "unconfirmed"].includes(targetSubtask.status)) {
    showToast("没有可开始的子任务，请先检查子任务状态", "error");
    return;
  }
  const previousStatus = task.status;
  const previousStep = task.step;
  const previousSubtasks = subtasks;
  const nextSubtasks = updateSubtaskStatus(task, targetSubtaskIndex, "running");
  const transitionGeneration = ++taskTransitionGeneration;
  // 缺陷 #7：执行先落 prepare（1/5），任务文件夹创建成功后才推进 testing（2/5）
  pipelineState = {
    active: true,
    taskId: id,
    activeSubtaskIndex: targetSubtaskIndex,
    step: "prepare",
    chatPath: task.chatLogPath || "",
    reportPath: task.reportPath || "",
    taskFolder: "",
    uploadQueue: []
  };
  try {
    await updateTaskFields(id, { status: "running", step: "prepare", subtasks: nextSubtasks });
  } catch (error) {
    Object.assign(task, { status: previousStatus, step: previousStep, subtasks: previousSubtasks });
    pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
    await updateTaskRail(null);
    console.error("保存任务启动状态失败:", error);
    showToast("无法保存任务启动状态，任务尚未开始", "error");
    return;
  }
  taskRailCollapsed = false;
  await updateTaskRail(weeklyTasks.find((candidate) => candidate.id === id) || task);
  let taskFolder = "";
  try {
    taskFolder = await window.workbench.prepareTaskFolder(task);
  } catch (error) {
    console.error("创建任务文件夹失败:", error);
  }
  if (transitionGeneration !== taskTransitionGeneration || !pipelineState.active || pipelineState.taskId !== id) {
    if (taskFolder) await window.workbench.cleanupTaskFolder(taskFolder).catch(() => false);
    return;
  }
  if (!taskFolder) {
    pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
    const currentTask = weeklyTasks.find((candidate) => candidate.id === id);
    if (currentTask) Object.assign(currentTask, { status: previousStatus, step: previousStep, subtasks: previousSubtasks });
    try { await persistWeeklyTasks(); } catch (error) { console.error("回滚任务启动状态失败:", error); }
    await updateTaskRail(null);
    showToast("任务文件夹创建失败，流程停留在「准备」步骤，请重试。", "error");
    return;
  }
  pipelineState.taskFolder = taskFolder;
  pipelineState.step = "testing";
  let activeTask;
  try {
    activeTask = await updateTaskFields(id, { taskFolder, step: "testing" });
  } catch (error) {
    await window.workbench.cleanupTaskFolder(taskFolder).catch(() => false);
    pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
    const currentTask = weeklyTasks.find((candidate) => candidate.id === id);
    if (currentTask) Object.assign(currentTask, { status: previousStatus, step: previousStep, taskFolder: "", subtasks: previousSubtasks });
    try { await persistWeeklyTasks(); } catch (rollbackError) { console.error("回滚任务文件夹状态失败:", rollbackError); }
    await updateTaskRail(null);
    console.error("保存任务文件夹状态失败:", error);
    showToast("任务启动状态保存失败，已停止本次任务", "error");
    return;
  }
  await updateTaskRail(activeTask);
  showToast(`已开始子任务 ${targetSubtaskIndex}：${task.school || ""} ${task.course || ""}。测试完成后下载对话文件即可继续。`, "success");
}

async function pauseTaskAutomation(id) {
  taskTransitionGeneration += 1;
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return;

  if (pipelineState.active && pipelineState.taskId === id) {
    task.chatLogPath = pipelineState.chatPath || "";
    task.reportPath = pipelineState.reportPath || "";
    task.taskFolder = pipelineState.taskFolder || "";
    task.step = pipelineState.step || "testing";
  }

  task.status = "paused";
  pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
  await updateTaskRail(null);
  try {
    await persistWeeklyTasks();
  } catch (error) {
    console.error("保存任务暂停状态失败:", error);
    showToast("任务已暂停，但状态保存失败；重启后会自动核对", "error");
    return;
  }
  showToast(`任务已暂停：${task.school || ""} ${task.course || ""}`, "success");
}

async function resumeTaskAutomation(id) {
  const task = weeklyTasks.find((candidate) => candidate.id === id);
  if (!task) return;
  const previousStatus = task.status;
  const activeSubtaskIndex = nextRunnableSubtaskIndex(task);
  if (!activeSubtaskIndex) {
    showToast("该任务没有待继续的子任务", "error");
    return;
  }
  if (taskSubtasks(task).find((subtask) => subtask.index === activeSubtaskIndex)?.status !== "running") {
    await startTaskAutomation(id, activeSubtaskIndex);
    return;
  }

  if (pipelineState.active) {
    showToast("当前已有正在运行的任务，请先暂停或结束当前任务。", "error");
    return;
  }

  const transitionGeneration = ++taskTransitionGeneration;
  let activation;
  try {
    activation = await window.workbench.activateTaskFolder({
      id,
      folderPath: task.taskFolder || "",
      step: task.step || "testing"
    });
  } catch {
    activation = { success: false };
  }
  if (!activation?.success) {
    showToast("任务文件夹已丢失或无效，无法恢复任务", "error");
    return;
  }
  if (transitionGeneration !== taskTransitionGeneration || pipelineState.active) return;

  const assignment = await window.workbench.updateActiveTaskInfo({
    taskId: id,
    step: task.step || "testing",
    folderPath: activation.folderPath
  }).catch(() => ({ success: false }));
  if (!assignment?.success || !assignment.folderPath) {
    showToast("任务文件夹无法在主进程激活，请重试", "error");
    return;
  }
  if (transitionGeneration !== taskTransitionGeneration || pipelineState.active) {
    await window.workbench.updateActiveTaskInfo({}).catch(() => {});
    return;
  }

  pipelineState = {
    active: true,
    taskId: id,
    activeSubtaskIndex,
    step: task.step || "testing",
    chatPath: task.chatLogPath || "",
    reportPath: task.reportPath || "",
    taskFolder: activation.folderPath,
    uploadQueue: []
  };

  const nextStatus = pipelineState.step === "evaluating" ? "evaluating" : "running";
  taskRailCollapsed = false;
  let activeTask;
  try {
    activeTask = await updateTaskFields(id, { status: nextStatus });
  } catch (error) {
    task.status = previousStatus;
    pipelineState = { active: false, taskId: null, activeSubtaskIndex: null, step: "idle", chatPath: "", reportPath: "", taskFolder: "", uploadQueue: [] };
    await updateTaskRail(null);
    console.error("保存任务恢复状态失败:", error);
    showToast("无法保存任务恢复状态，任务保持暂停", "error");
    return;
  }
  await updateTaskRail(activeTask);
  showToast(`任务已恢复执行：${task.school || ""} ${task.course || ""}`, "success");
}

async function handleDownloadCompleted(download) {
  if (download.state && download.state !== "completed") {
    const label = download.state === "cancelled" ? "下载已取消" : "下载失败或中断";
    showToast(`${label}: ${download.filename || download.originalFilename || "未知文件"}`, "error");
    return;
  }

  const matchesActiveTask = pipelineState.active
    && pipelineState.taskId
    && (!download.taskId || download.taskId === pipelineState.taskId);
  if (download.captured && download.taskId && !matchesActiveTask) {
    const targetTask = weeklyTasks.find((task) => task.id === download.taskId);
    if (targetTask && download.type === "chat") {
      if (!["prepare", "testing"].includes(targetTask.step)) {
        showToast(`已忽略原任务的过期对话下载: ${download.filename}`, "error");
        return;
      }
      await updateTaskFields(download.taskId, {
        status: "paused",
        chatLogPath: download.path,
        step: "evaluating"
      });
      scheduleArtifactRefresh(download.taskId, { force: true });
    } else if (targetTask && download.type === "report") {
      if (targetTask.step !== "evaluating") {
        showToast(`已忽略原任务的过期报告下载: ${download.filename}`, "error");
        return;
      }
      await updateTaskFields(download.taskId, {
        status: "completed",
        reportPath: download.path,
        step: "report"
      });
      scheduleArtifactRefresh(download.taskId, { force: true });
    }
    showToast(`下载已归档到原任务文件夹: ${download.filename}`, "success");
    return;
  }
  if (!pipelineState.active || !pipelineState.taskId) {
    const destination = download.captured ? "任务文件夹" : "系统下载文件夹";
    showToast(`已下载到${destination}: ${download.filename}`, "success");
    return;
  }

  if (download.type === "generic") {
    if (download.captured) {
      showToast(`已捕获到任务文件夹: ${download.filename}`, "success");
      scheduleArtifactRefresh(pipelineState.taskId, { force: true });
    }
    return;
  }

  if (download.type === "chat") {
    if (!["prepare", "testing"].includes(pipelineState.step)) {
      showToast(`已忽略当前步骤不再需要的对话下载: ${download.filename}`, "error");
      return;
    }
    pipelineState.chatPath = download.path;
    pipelineState.step = "evaluating";
    const task = await updateTaskFields(pipelineState.taskId, { status: "evaluating", chatLogPath: download.path, step: "evaluating" });
    updateTaskRail(task);
    scheduleArtifactRefresh(pipelineState.taskId, { force: true });
    void activateOrCreateTab("evaluation", "评估", "https://www.wl363eval.top/").then((ready) => {
      if (ready) setTimeout(() => runEvaluationUpload(), 1200);
    });
    return;
  }

  if (download.type === "report") {
    if (pipelineState.step !== "evaluating") {
      showToast(`已忽略当前步骤不再需要的报告下载: ${download.filename}`, "error");
      return;
    }
    pipelineState.reportPath = download.path;
    pipelineState.step = "report";
    const task = await updateTaskFields(pipelineState.taskId, { status: "completed", reportPath: download.path, step: "report" });
    updateTaskRail(task);
    scheduleArtifactRefresh(pipelineState.taskId, { force: true });
    // 前台始终 toast；后台系统通知由 main 在窗口未聚焦时发出
    showToast("评估报告已保存，可在任务舱「加载至 Hermes」后确认发送。", "success");
  }
}

function runEvaluationUpload() {
  const webview = activeWebview();
  if (!webview || !pipelineState.chatPath) return;
  pipelineState.uploadQueue = [pipelineState.chatPath];
  // M1：上传控件 click 未触发拦截时 uploadQueue 会残留，导致之后任意网页点上传被静默注入
  // dialogue.json 而非弹浮层。设超时兜底：到点仍未消费则清空队列。
  const queuePath = pipelineState.chatPath;
  const clearStaleQueue = () => {
    if (pipelineState.uploadQueue[0] === queuePath) pipelineState.uploadQueue = [];
  };
  const failTimer = setTimeout(clearStaleQueue, 8000);
  webview.executeJavaScript(`
    (() => {
      const input = document.querySelector('input[type="file"]');
      input?.click();
      const submit = document.querySelector('button[type="submit"], input[type="submit"], .submit, .send-btn');
      if (submit) setTimeout(() => submit.click(), 700);
      return { fileInputs: input ? 1 : 0, submitted: Boolean(submit) };
    })();
  `).then((result) => {
    if (!result?.fileInputs) {
      clearTimeout(failTimer);
      clearStaleQueue();
      showToast("评估页没有检测到文件上传控件，请手动上传后继续。", "error");
    }
  }).catch((error) => {
    clearTimeout(failTimer);
    clearStaleQueue();
    console.error("自动上传评估文件失败:", error);
    showToast("自动上传评估文件失败，请检查页面是否已加载完成。", "error");
  });
}

function runHermesPrompt() {
  const hermesTab = findTabByUrlPart("hermes");
  if (!hermesTab) {
    showToast("报告已记录。未找到 Hermes 标签页，请打开后粘贴自动分析提示。", "success");
    return;
  }
  if (pipelineState.active) {
    pipelineState.step = "hermes";
    updateTaskRail(weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId) || null);
  }
  activateTab(hermesTab.id);
  const promptText = [
    `测试对话记录地址：${pipelineState.chatPath || ""}`,
    `评估报告地址：${pipelineState.reportPath || ""}`,
    "请读取上述本地文件路径后进行诊断分析。"
  ].join("\n");
  setTimeout(() => {
    const webview = activeWebview();
    webview?.executeJavaScript(`
      (() => {
        const text = ${JSON.stringify(promptText)};
        const input = document.querySelector('textarea, [contenteditable="true"], #prompt-input');
        if (!input) return false;
        if (input.isContentEditable) input.textContent = text;
        else input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })();
    `).then((ok) => {
      if (ok) showToast("已加载至 Hermes 输入框，请确认后手动发送。", "success");
      else showToast("Hermes 页面未检测到输入框，请手动粘贴分析提示。", "error");
    }).catch((error) => {
      console.error("Hermes 自动填充失败:", error);
      showToast("Hermes 自动填充失败，请手动粘贴分析提示。", "error");
    });
  }, 900);
}

async function openSettings() {
  elements.extensionList.replaceChildren();
  const { entries, results } = await window.workbench.getExtensions();
  if (entries.length) entries.forEach(extensionRow);
  else extensionRow();
  renderExtensionResults(results);
  void refreshExtensionsForTab(activeTabId);
  elements.settingsDialog.showModal();
}

function renderExtensionResults(results) {
  document.querySelector("#extension-result").innerHTML = results.length
    ? results.map((result) => `
        <div class="extension-status-card ${result.ok ? "success" : "error"}">
          <span class="extension-status-dot"></span>
          <strong>${escapeHtml(result.name || result.id || result.path)}</strong>
          ${result.version ? `<span>v${escapeHtml(result.version)}</span>` : ""}
          <span>${escapeHtml(result.message)}</span>
        </div>
      `).join("")
    : "<span class=\"extension-empty\">尚未加载扩展。</span>";
}

function extensionConfigKeyForRenderer(result = {}) {
  const configuredKey = String(result.configKey || "").trim();
  if (configuredKey) return configuredKey;
  const configuredPath = String(result.path || "").trim();
  if (configuredPath) return `path:${configuredPath}`;
  return `id:${String(result.configuredId || result.id || "").trim()}`;
}

let extensionTopbarRequestSerial = 0;

async function refreshExtensionsForTab(tabId = activeTabId) {
  const id = String(tabId || "");
  const requestSerial = ++extensionTopbarRequestSerial;
  if (!id || isBuiltinViewId(id)) {
    if (requestSerial === extensionTopbarRequestSerial) elements.extensionsBar.replaceChildren();
    return;
  }
  try {
    const state = await window.workbench.getExtensions(id);
    if (requestSerial !== extensionTopbarRequestSerial || activeTabId !== id) return;
    renderExtensionsInTopbar(state?.results || [], id);
  } catch (error) {
    if (requestSerial !== extensionTopbarRequestSerial || activeTabId !== id) return;
    console.warn("读取当前标签扩展失败:", error);
    elements.extensionsBar.replaceChildren();
  }
}

async function openExtensionForActiveTab(configKey, fallbackName = "扩展") {
  const ownerTabId = String(activeTabId || "");
  if (!ownerTabId || isBuiltinViewId(ownerTabId)) {
    showToast("当前视图不支持扩展面板", "error");
    return;
  }
  try {
    // Resolve the loaded extension ID after the tab switch.  An unpacked
    // extension without manifest.key can receive a different ID per load
    // path, so the stale button's old ID must never be reused.
    const state = await window.workbench.getExtensions(ownerTabId);
    if (activeTabId !== ownerTabId) return;
    const target = (state?.results || []).find((result) =>
      result?.ok && extensionConfigKeyForRenderer(result) === configKey
    );
    if (!target?.id || !target.popupPage) {
      showToast(`${fallbackName}尚未在当前标签会话中加载`, "error");
      return;
    }
    const popupUrl = `chrome-extension://${target.id}/${String(target.popupPage).replace(/^\/+/, "")}`;
    toggleTabExtension(ownerTabId, target.name || fallbackName, popupUrl);
  } catch (error) {
    console.warn("打开扩展面板失败:", error);
    showToast("当前标签扩展面板打开失败", "error");
  }
}

function renderExtensionsInTopbar(results, ownerTabId = activeTabId) {
  elements.extensionsBar.replaceChildren();
  for (const extension of results.filter((result) => result.ok && result.popupPage)) {
    const button = document.createElement("button");
    button.className = "icon-button extension-trigger-button";
    button.type = "button";
    button.title = extension.name;
    button.setAttribute("aria-label", `打开扩展 ${extension.name}`);

    if (extension.iconDataUrl) {
      const image = document.createElement("img");
      image.src = extension.iconDataUrl;
      image.alt = "";
      button.append(image);
    } else {
      const initial = document.createElement("span");
      initial.textContent = extension.name?.[0] || "E";
      button.append(initial);
    }

    const configKey = extensionConfigKeyForRenderer(extension);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void openExtensionForActiveTab(configKey, extension.name);
    });
    button.dataset.ownerTabId = String(ownerTabId || "");
    button.dataset.extensionConfigKey = configKey;
    elements.extensionsBar.append(button);
  }
}

function toggleTabExtension(tabId, name, url) {
  const viewport = document.querySelector(`.tab-viewport[data-id="${tabId}"]`);
  const extPanel = viewport?.querySelector(".tab-extension-panel");
  const extBody = viewport?.querySelector(".tab-extension-body");
  const extTitle = viewport?.querySelector(".tab-extension-title");
  // 缺陷 #4：任务中心/桌面应用/CLI 等非 web 标签没有扩展面板结构，guard + toast，不崩不静默
  if (!viewport || !extPanel || !extBody || !extTitle) {
    showToast("当前标签页不支持扩展面板", "error");
    return;
  }
  const partition = sessionPartitionsByTabId.get(String(tabId || ""));
  if (!partition) {
    showToast("当前网页标签会话尚未准备完成，请稍后重试", "error");
    return;
  }

  // Check if this extension is already open
  const existingWebview = extBody.querySelector("webview");
  const isOpen = extPanel.classList.contains("open") && existingWebview && existingWebview.src === url;

  if (isOpen) {
    // Close it
    extPanel.classList.remove("open");
    extPanel.style.removeProperty("--tab-ext-width");
    extBody.replaceChildren();
  } else {
    // Open it
    extTitle.textContent = name;
    extPanel.classList.add("open");

    // Clear and create/re-use webview
    extBody.replaceChildren();
    const extWebview = document.createElement("webview");
    const extensionId = new URL(url).hostname;
    const allowedExtensionPrefix = `chrome-extension://${extensionId}/`;
    const isAllowedExtensionUrl = (candidate) => String(candidate || "").startsWith(allowedExtensionPrefix);
    extWebview.className = "tab-extension-webview";
    extWebview.partition = partition;
    extWebview.preload = "./preload-popup.js";
    extWebview.setAttribute("webpreferences", "contextIsolation=no");
    extWebview.addEventListener("will-navigate", (event) => {
      if (isAllowedExtensionUrl(event.url)) return;
      event.preventDefault();
      showToast("已阻止扩展面板跳转到外部页面", "error");
    });
    extWebview.addEventListener("did-navigate", (event) => {
      if (!isAllowedExtensionUrl(event.url)) extWebview.src = url;
    });
    extWebview.addEventListener("dom-ready", () => {
      console.info(`[扩展面板] ${name} 已就绪: ${url}`);
    });
    extWebview.addEventListener("console-message", (event) => {
      const message = `[扩展面板:${name}] ${event.message}`;
      if (event.level >= 2) {
        console.error(message);
      } else {
        console.info(message);
      }
    });
    extWebview.addEventListener("did-fail-load", (event) => {
      const detail = `${event.errorCode || ""} ${event.errorDescription || "扩展页面加载失败"}`.trim();
      console.error(`[扩展面板:${name}] 加载失败: ${detail}`);
      showToast(`扩展面板加载失败：${name}`, "error");
    });
    extBody.append(extWebview);
    // The session must be attached before navigation so popup/background
    // cookie and token requests stay in the owning tab's partition.
    queueMicrotask(() => {
      if (extWebview.isConnected) extWebview.src = url;
    });
  }

  setTimeout(() => {
    fitWebviewZoom();
  }, 230);
}

function toggleRightSidebar(open, tabId = null) {
  if (open && tabId) {
    if (tabs.length < 2) {
      showToast("至少需要两个标签页才能开启分屏", "error");
      return;
    }
    rightSplitTabId = tabId;
    if (bottomSplitTabId === tabId) {
      bottomSplitTabId = null;
      elements.workspace.classList.remove("bottom-sidebar-open");
    }
    if (window.innerWidth <= 1050 && pipelineState.active && !taskRailCollapsed) {
      taskRailCollapsed = true;
      renderTaskRail(weeklyTasks.find((task) => task.id === pipelineState.taskId) || null);
    }
    elements.appShell.classList.add("right-sidebar-open");
    if (activeTabId === rightSplitTabId) {
      const otherTab = tabs.find(t => t.id !== rightSplitTabId && t.id !== bottomSplitTabId);
      if (otherTab) activeTabId = otherTab.id;
    }
    elements.rightSidebarTitle.textContent = tabs.find(t => t.id === rightSplitTabId)?.name || "分屏视图";
  } else {
    rightSplitTabId = null;
    elements.appShell.classList.remove("right-sidebar-open");
    document.documentElement.style.removeProperty("--right-sidebar-width");
  }
  
  // Re-run activateTab to update viewport DOM locations
  activateTab(activeTabId);
  
  setTimeout(() => {
    if (typeof fitAddon?.fit === "function") fitAddon.fit();
    fitWebviewZoom();
  }, 230);
  saveWorkspaceState();
}

function toggleBottomSidebar(open, tabId = null) {
  if (open && tabId) {
    const requiredTabs = rightSplitTabId ? 3 : 2;
    if (tabs.length < requiredTabs) {
      showToast(`当前分屏需要至少 ${requiredTabs} 个标签页`, "error");
      return;
    }
    bottomSplitTabId = tabId;
    if (rightSplitTabId === tabId) {
      rightSplitTabId = null;
      elements.appShell.classList.remove("right-sidebar-open");
    }
    elements.workspace.classList.add("bottom-sidebar-open");
    if (activeTabId === bottomSplitTabId) {
      const otherTab = tabs.find(t => t.id !== bottomSplitTabId && t.id !== rightSplitTabId);
      if (otherTab) activeTabId = otherTab.id;
    }
    elements.bottomSidebarTitle.textContent = tabs.find(t => t.id === bottomSplitTabId)?.name || "底部分屏视图";
  } else {
    bottomSplitTabId = null;
    elements.workspace.classList.remove("bottom-sidebar-open");
    document.documentElement.style.removeProperty("--bottom-sidebar-height");
  }
  
  // Re-run activateTab to update viewport DOM locations
  activateTab(activeTabId);
  
  setTimeout(() => {
    if (typeof fitAddon?.fit === "function") fitAddon.fit();
    fitWebviewZoom();
  }, 230);
  saveWorkspaceState();
}

function setSidebarCollapsed(collapsed) {
  elements.appShell.classList.toggle("sidebar-collapsed", collapsed);
  document.querySelector("#sidebar-toggle").setAttribute("aria-expanded", String(!collapsed));
  localStorage.setItem(sidebarStorageKey, String(collapsed));
  saveWorkspaceState();
}

function applyRestoredWorkspaceState() {
  const state = restoredWorkspaceState;
  setSidebarCollapsed(state.sidebarCollapsed);
  if (state.terminalHeight) document.documentElement.style.setProperty("--terminal-height", state.terminalHeight);
  if (state.rightSidebarWidth) document.documentElement.style.setProperty("--right-sidebar-width", state.rightSidebarWidth);
  if (state.bottomSidebarHeight) document.documentElement.style.setProperty("--bottom-sidebar-height", state.bottomSidebarHeight);

  if (state.rightSidebarOpen && rightSplitTabId) {
    elements.appShell.classList.add("right-sidebar-open");
    elements.rightSidebarTitle.textContent = tabs.find((tab) => tab.id === rightSplitTabId)?.name || "分屏视图";
  }
  if (state.bottomSidebarOpen && bottomSplitTabId) {
    elements.workspace.classList.add("bottom-sidebar-open");
    elements.bottomSidebarTitle.textContent = tabs.find((tab) => tab.id === bottomSplitTabId)?.name || "底部分屏视图";
  }
  if (state.terminalOpen) toggleTerminal(true);
}

function moveTab(direction) {
  const id = document.querySelector("#tab-id").value;
  const index = tabs.findIndex((tab) => tab.id === id);
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || targetIndex < 0 || targetIndex >= tabs.length) return;
  [tabs[index], tabs[targetIndex]] = [tabs[targetIndex], tabs[index]];
  saveTabs();
  elements.tabDialog.close();
  renderTabs();
  activateTab(id);
}

document.querySelector("#add-tab-button").addEventListener("click", () => openTabDialog());
elements.menuSettingsButton?.addEventListener("click", () => {
  elements.menuMorePop.classList.remove("open");
  openSettings();
});
elements.menuReloadButton?.addEventListener("click", () => {
  elements.menuMorePop.classList.remove("open");
  activeWebview()?.reload?.();
});
function setPrefsFeedback(message = "", type = "") {
  if (!elements.prefsFeedback) return;
  elements.prefsFeedback.textContent = message;
  elements.prefsFeedback.dataset.type = type;
  const isError = type === "error";
  elements.prefsFeedback.setAttribute("role", isError ? "alert" : "status");
  elements.prefsFeedback.setAttribute("aria-live", isError ? "assertive" : "polite");
}

// 工作台偏好：裁切方向 + 像素数
elements.menuPrefsButton?.addEventListener("click", async () => {
  elements.menuMorePop.classList.remove("open");
  setPrefsFeedback();
  try {
    const prefs = await window.workbench.getWorkbenchPrefs();
    elements.prefTheme.value = normalizeWorkbenchTheme(prefs?.theme);
    elements.prefCropSide.value = prefs?.cropSide || "bottom";
    elements.prefCropPixels.value = prefs?.cropPixels || 100;
    setTodoPathDisplay(prefs?.todoFilePath || "");
    weeklyReportDefaults = normalizeWeeklyReportDefaults(prefs?.weeklyReportDefaults);
    if (elements.prefReportAuthor) elements.prefReportAuthor.value = weeklyReportDefaults.author;
    if (elements.prefReportTitlePattern) elements.prefReportTitlePattern.value = weeklyReportDefaults.titlePattern;
    const trainingConfig = getTrainingLlmHelpers().normalizeTrainingAssistantConfig?.(prefs?.trainingAssistant) || {};
    if (elements.prefTrainingUserRole) elements.prefTrainingUserRole.value = trainingConfig.userRoleName || "";
    if (elements.prefTrainingCounterpartRole) elements.prefTrainingCounterpartRole.value = trainingConfig.counterpartRoleName || "";
    if (elements.prefTrainingSystemMode) elements.prefTrainingSystemMode.value = trainingConfig.systemPromptMode || "default";
    if (elements.prefTrainingSystemPrompt) elements.prefTrainingSystemPrompt.value = trainingConfig.systemPrompt || "";
    if (elements.prefTrainingGlobalConstraints) elements.prefTrainingGlobalConstraints.value = trainingConfig.globalConstraints || "";
    if (elements.prefTrainingProfileId) elements.prefTrainingProfileId.value = trainingConfig.studentProfileId || "";
    if (elements.prefTrainingProfiles) elements.prefTrainingProfiles.value = JSON.stringify(trainingConfig.studentProfiles || [], null, 2);
    const trainingCardConfig = window.trainingInjectionHelpers?.normalizeCardConfig?.(prefs?.trainingCardConfig) || prefs?.trainingCardConfig || {};
    if (elements.prefTrainingCardModel) elements.prefTrainingCardModel.value = trainingCardConfig.modelId || "Doubao-Seed-1.6";
    if (elements.prefTrainingCardTrainer) elements.prefTrainingCardTrainer.value = trainingCardConfig.trainerName || "agent";
    if (elements.prefTrainingCardHistory) elements.prefTrainingCardHistory.value = trainingCardConfig.historyRecordNum ?? -1;
    if (elements.prefTrainingCardRounds) elements.prefTrainingCardRounds.value = trainingCardConfig.interactiveRounds ?? 0;
    if (elements.prefPlatformMap) {
      const map = prefs?.platformFieldMap || {};
      elements.prefPlatformMap.value = Object.keys(map).length ? JSON.stringify(map, null, 2) : "";
    }
    await loadAiConfigIntoPrefs();
  } catch {
    elements.prefTheme.value = normalizeWorkbenchTheme(document.body.dataset.theme);
    elements.prefCropSide.value = "bottom";
    elements.prefCropPixels.value = 100;
    setTodoPathDisplay("");
    weeklyReportDefaults = { author: "", titlePattern: "" };
    if (elements.prefReportAuthor) elements.prefReportAuthor.value = "";
    if (elements.prefReportTitlePattern) elements.prefReportTitlePattern.value = "";
    const fallbackTrainingConfig = getTrainingLlmHelpers().defaultTrainingAssistantConfig?.() || {};
    if (elements.prefTrainingUserRole) elements.prefTrainingUserRole.value = fallbackTrainingConfig.userRoleName || "学生";
    if (elements.prefTrainingCounterpartRole) elements.prefTrainingCounterpartRole.value = fallbackTrainingConfig.counterpartRoleName || "训练官";
    if (elements.prefTrainingSystemMode) elements.prefTrainingSystemMode.value = fallbackTrainingConfig.systemPromptMode || "default";
    if (elements.prefTrainingSystemPrompt) elements.prefTrainingSystemPrompt.value = fallbackTrainingConfig.systemPrompt || "";
    if (elements.prefTrainingGlobalConstraints) elements.prefTrainingGlobalConstraints.value = fallbackTrainingConfig.globalConstraints || "";
    if (elements.prefTrainingProfileId) elements.prefTrainingProfileId.value = fallbackTrainingConfig.studentProfileId || "balanced";
    if (elements.prefTrainingProfiles) elements.prefTrainingProfiles.value = JSON.stringify(fallbackTrainingConfig.studentProfiles || [], null, 2);
    if (elements.prefTrainingCardModel) elements.prefTrainingCardModel.value = "Doubao-Seed-1.6";
    if (elements.prefTrainingCardTrainer) elements.prefTrainingCardTrainer.value = "agent";
    if (elements.prefTrainingCardHistory) elements.prefTrainingCardHistory.value = -1;
    if (elements.prefTrainingCardRounds) elements.prefTrainingCardRounds.value = 0;
    if (elements.prefPlatformMap) elements.prefPlatformMap.value = "";
  }
  elements.prefsDialog.showModal();
});
document.querySelectorAll(".prefs-close").forEach((button) =>
  button.addEventListener("click", () => elements.prefsDialog.close())
);
elements.prefsForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  // platformFieldMap：空白视为清空；非法 JSON 阻止保存并提示，不污染偏好
  let platformFieldMap = {};
  const rawMap = elements.prefPlatformMap?.value.trim();
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("需为对象");
      platformFieldMap = parsed;
    } catch (error) {
      setPrefsFeedback(`平台字段映射 JSON 格式错误：${error.message}`, "error");
      return;
    }
  }
  const weeklyReportDefaultsNext = normalizeWeeklyReportDefaults({
    author: elements.prefReportAuthor?.value || "",
    titlePattern: elements.prefReportTitlePattern?.value || ""
  });
  let studentProfiles = [];
  const rawTrainingProfiles = elements.prefTrainingProfiles?.value.trim();
  if (rawTrainingProfiles) {
    try {
      const parsed = JSON.parse(rawTrainingProfiles);
      if (!Array.isArray(parsed)) throw new Error("测试人格列表需为数组");
      studentProfiles = parsed;
    } catch (error) {
      setPrefsFeedback(`测试人格 JSON 格式错误：${error.message}`, "error");
      return;
    }
  }
  const trainingAssistant = getTrainingLlmHelpers().normalizeTrainingAssistantConfig?.({
    userRoleName: elements.prefTrainingUserRole?.value || "",
    counterpartRoleName: elements.prefTrainingCounterpartRole?.value || "",
    systemPromptMode: elements.prefTrainingSystemMode?.value || "default",
    systemPrompt: elements.prefTrainingSystemPrompt?.value || "",
    globalConstraints: elements.prefTrainingGlobalConstraints?.value || "",
    studentProfileId: elements.prefTrainingProfileId?.value || "",
    studentProfiles
  }) || {};
  const trainingCardConfig = window.trainingInjectionHelpers?.normalizeCardConfig?.({
    modelId: elements.prefTrainingCardModel?.value || "",
    trainerName: elements.prefTrainingCardTrainer?.value || "",
    historyRecordNum: Number(elements.prefTrainingCardHistory?.value),
    interactiveRounds: Number(elements.prefTrainingCardRounds?.value)
  }) || {};
  const savedPrefs = await window.workbench.setWorkbenchPrefs({
    theme: applyWorkbenchTheme(elements.prefTheme.value),
    cropSide: elements.prefCropSide.value,
    cropPixels: Number(elements.prefCropPixels.value),
    platformFieldMap,
    weeklyReportDefaults: weeklyReportDefaultsNext,
    trainingAssistant,
    trainingCardConfig
  });
  weeklyReportDefaults = normalizeWeeklyReportDefaults(savedPrefs?.weeklyReportDefaults || weeklyReportDefaultsNext);
  elements.prefsDialog.close();
  showToast("工作台偏好已保存", "success");
});
// 平台单字段试注入（V3.4 P1）：读取偏好映射 → 取当前激活 webview → 注入指定字段
elements.prefInjectRun?.addEventListener("click", async () => {
  const field = elements.prefInjectField?.value.trim();
  const value = elements.prefInjectValue?.value ?? "";
  if (!field) {
    setPrefsFeedback("请填写要试注入的字段名", "error");
    return;
  }
  let prefs;
  try {
    prefs = await window.workbench.getWorkbenchPrefs();
  } catch {
    setPrefsFeedback("读取偏好失败", "error");
    return;
  }
  const selector = prefs?.platformFieldMap?.[field];
  if (!selector) {
    setPrefsFeedback(`字段「${field}」未在映射中配置选择器`, "error");
    return;
  }
  const webview = activeWebview();
  if (!webview) {
    setPrefsFeedback("当前标签页不是网页，无法注入。请先切换到平台网页标签。", "error");
    return;
  }
  let webContentsId;
  try {
    webContentsId = webview.getWebContentsId();
  } catch {
    setPrefsFeedback("当前网页尚未加载完成，请稍后重试", "error");
    return;
  }
  try {
    const result = await window.workbench.testInjectField(webContentsId, selector, value);
    if (result?.ok) {
      setPrefsFeedback(`试注入成功（${result.kind}）：${field} → ${selector}`, "success");
    } else {
      setPrefsFeedback(`试注入失败：${result?.error || "未知错误"}`, "error");
    }
  } catch (error) {
    console.error("试注入失败:", error);
    setPrefsFeedback("试注入调用失败", "error");
  }
});
// ============ AI 模型配置（M2）：主进程只回传 {configured, encryptionAvailable, defaultModel, models}，key 永不回显 ============
function renderAiModelOptions(config) {
  const models = Array.isArray(config?.models) ? config.models : [];
  const fillSelect = (select, selectedId) => {
    if (!select) return;
    select.innerHTML = "";
    for (const model of models) {
      const option = document.createElement("option");
      option.value = model.id;
      const availability = model.availability === "available" ? "" : model.availability === "unlisted" ? "（未在网关列表）" : "";
      option.textContent = `${model.label || model.id}${availability}`;
      // 不稳定模型可测试但不可设为默认，默认模型下拉里禁用
      if (select === elements.prefAiModel && !model.stableDefault) option.disabled = true;
      if (model.id === selectedId) option.selected = true;
      select.appendChild(option);
    }
  };
  fillSelect(elements.prefAiModel, config?.defaultModel);
  fillSelect(elements.prefAiTestModel, config?.defaultModel);
  fillSelect(elements.trainingPromptModel, config?.defaultModel);
}

function renderAiStatus(config) {
  if (!elements.prefAiStatus) return;
  if (config?.configured) {
    elements.prefAiStatus.textContent = config.encryptionAvailable
      ? "已配置 API key（本机加密保存）"
      : "已配置 API key（仅本次会话，系统加密不可用）";
  } else {
    elements.prefAiStatus.textContent = "未配置 API key；AI 辅助功能不可用，其他功能不受影响";
  }
}

async function loadAiConfigIntoPrefs() {
  try {
    const config = await window.workbench.aiGetConfig();
    renderAiModelOptions(config);
    renderAiStatus(config);
  } catch {
    if (elements.prefAiStatus) elements.prefAiStatus.textContent = "读取 AI 配置失败";
  }
  if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = "逐模型连接测试；在列表里不代表此刻可用。";
}

async function loadTrainingPromptModelOptions() {
  try {
    const config = await window.workbench.aiGetConfig();
    renderAiModelOptions(config);
    if (elements.trainingPromptModelStatus && !elements.trainingPromptModelStatus.textContent.trim()) {
      elements.trainingPromptModelStatus.textContent = "使用偏好中的注册模型；可单独测试当前模型。";
    }
  } catch {
    if (elements.trainingPromptModelStatus) elements.trainingPromptModelStatus.textContent = "读取 Prompt 模型列表失败";
  }
}

elements.prefAiKeySave?.addEventListener("click", async () => {
  const rawKey = elements.prefAiKey?.value || "";
  if (!rawKey.trim()) {
    setPrefsFeedback("请先输入 API key", "error");
    return;
  }
  try {
    const result = await window.workbench.aiSetSecret(rawKey);
    // 无论成败失败都立即清空输入框，key 不在界面停留（计划书 §6.1）
    if (elements.prefAiKey) elements.prefAiKey.value = "";
    if (result?.ok) {
      setPrefsFeedback(result.persisted ? "API key 已加密保存" : "API key 仅本次会话生效（系统加密不可用）", "success");
      renderAiStatus(await window.workbench.aiGetConfig());
    } else {
      setPrefsFeedback(`保存失败：${result?.error || "未知错误"}`, "error");
    }
  } catch {
    if (elements.prefAiKey) elements.prefAiKey.value = "";
    setPrefsFeedback("保存 API key 调用失败", "error");
  }
});
elements.prefAiKeyClear?.addEventListener("click", async () => {
  try {
    await window.workbench.aiClearSecret();
    setPrefsFeedback("已清除本机 API key", "success");
    renderAiStatus(await window.workbench.aiGetConfig());
  } catch {
    setPrefsFeedback("清除 API key 调用失败", "error");
  }
});
elements.prefAiModel?.addEventListener("change", async () => {
  const modelId = elements.prefAiModel.value;
  try {
    const result = await window.workbench.aiSetDefaultModel(modelId);
    if (result?.ok) {
      setPrefsFeedback(`默认模型已设为 ${modelId}`, "success");
    } else {
      setPrefsFeedback(`设置默认模型失败：${result?.error || "未知错误"}`, "error");
      loadAiConfigIntoPrefs();
    }
  } catch {
    setPrefsFeedback("设置默认模型调用失败", "error");
  }
});
elements.prefAiTestRun?.addEventListener("click", async () => {
  const modelId = elements.prefAiTestModel?.value;
  if (!modelId) return;
  if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = `正在测试 ${modelId} …`;
  elements.prefAiTestRun.disabled = true;
  try {
    const result = await window.workbench.aiTestModel(modelId);
    if (elements.prefAiTestResult) {
      elements.prefAiTestResult.textContent = result?.ok
        ? `✓ ${modelId} 连接正常（${result.latencyMs}ms）`
        : `✗ ${modelId} 测试失败：${result?.error || "未知错误"}`;
    }
  } catch {
    if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = `✗ ${modelId} 测试调用失败`;
  } finally {
    elements.prefAiTestRun.disabled = false;
  }
});
elements.prefAiRefreshModels?.addEventListener("click", async () => {
  if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = "正在刷新模型列表…";
  elements.prefAiRefreshModels.disabled = true;
  try {
    const result = await window.workbench.aiListModels();
    if (result?.ok) {
      renderAiModelOptions(await window.workbench.aiGetConfig());
      if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = "模型列表已刷新";
    } else if (elements.prefAiTestResult) {
      elements.prefAiTestResult.textContent = `刷新失败：${result?.error || "未知错误"}（保留本地注册表）`;
    }
  } catch {
    if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = "刷新模型列表调用失败";
  } finally {
    elements.prefAiRefreshModels.disabled = false;
  }
});
document.querySelectorAll("[data-command]").forEach((button) => {
  button.addEventListener("click", () => {
    elements.menuMorePop.classList.remove("open");
    document.execCommand(button.dataset.command);
  });
});
// 「⋯ 更多」popover：click 展开 + 外点关闭（composedPath 判定）
elements.menuMoreButton?.addEventListener("click", () => {
  elements.menuMorePop.classList.toggle("open");
});
window.workbench.onOpenFindReplace?.((payload = {}) => {
  openPageFindReplacePanel(Number(payload.webContentsId) || 0);
});
window.workbench.onMenuToggleTasks(() => activateTab(TASK_CENTER_ID));
window.workbench.onMenuToggleTerminal(() => toggleTerminal());
window.workbench.onMenuOpenSettings(openSettings);
window.workbench.onWebviewNewPage?.((payload) => {
  const id = Number(payload?.webContentsId);
  const url = normalizeWorkbenchWebviewUrl(payload?.url || "");
  if (!id || !url) return;
  rememberPendingNewPage(id, url);
  document.querySelectorAll(".tab-webview").forEach((webview) => {
    try {
      if (Number(webview.getWebContentsId?.()) !== id) return;
      markWebviewNavigationIntent(webview, "new-page");
      webview.loadURL(url).catch((error) => {
        console.warn("打开新页面失败:", error);
      });
    } catch {}
  });
});
elements.navTaskCenter?.addEventListener("click", () => activateTab(TASK_CENTER_ID));
elements.navDiagnostics?.addEventListener("click", () => activateTab(DIAGNOSTICS_ID));
elements.reportProblemButton?.addEventListener("click", () => void captureCurrentViewForCodex());
elements.diagnosticsCaptureButton?.addEventListener("click", () => void captureDiagnosticsIncident());
elements.diagnosticsShareButton?.addEventListener("click", () => void shareDiagnosticsIncident());
elements.diagnosticsRevokeShareButton?.addEventListener("click", () => void revokeDiagnosticsShare());
elements.diagnosticsAnalyzeButton?.addEventListener("click", () => sendDiagnosticsQuestion(false));
elements.diagnosticsCancelButton?.addEventListener("click", cancelDiagnosticsAnalysis);
elements.diagnosticsFinalizeButton?.addEventListener("click", () => sendDiagnosticsQuestion(true));
elements.diagnosticsChatSend?.addEventListener("click", () => sendDiagnosticsQuestion(false));
elements.diagnosticsScreenshotToggle?.addEventListener("change", handleDiagnosticsDisclosureChange);
elements.diagnosticsSourceToggle?.addEventListener("change", handleDiagnosticsDisclosureChange);
elements.diagnosticsChatInput?.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    void sendDiagnosticsQuestion(false);
  }
});
for (const filterElement of [elements.diagnosticsFilterLevel, elements.diagnosticsFilterSource, elements.diagnosticsFilterCategory]) {
  filterElement?.addEventListener("change", () => {
    diagnosticsFilters.level = elements.diagnosticsFilterLevel?.value === "all" ? "" : elements.diagnosticsFilterLevel?.value || "";
    diagnosticsFilters.source = elements.diagnosticsFilterSource?.value === "all" ? "" : elements.diagnosticsFilterSource?.value || "";
    diagnosticsFilters.category = elements.diagnosticsFilterCategory?.value === "all" ? "" : elements.diagnosticsFilterCategory?.value || "";
    void refreshDiagnosticsEvents();
  });
}
elements.diagnosticsFilterSearch?.addEventListener("input", () => {
  diagnosticsFilters.search = elements.diagnosticsFilterSearch.value.slice(0, 160);
  clearTimeout(window.__diagnosticsSearchTimer);
  window.__diagnosticsSearchTimer = setTimeout(() => void refreshDiagnosticsEvents(), 160);
});
elements.diagnosticsClearButton?.addEventListener("click", async () => {
  if (!window.confirm("只清理普通诊断日志，不会删除已保存事件报告。继续吗？")) return;
  const result = await window.workbench.diagnosticsClearEvents?.();
  if (result?.ok) {
    diagnosticsEvents = [];
    diagnosticsSelectedEvent = null;
    renderDiagnosticsCenter();
    showToast("普通日志已清理", "success");
  } else showToast(result?.error || "清理日志失败", "error");
});
window.workbench.onDiagnosticsEvent?.((event) => {
  if (!event || typeof event !== "object") return;
  diagnosticsEvents = [...diagnosticsEvents.filter((item) => item.eventId !== event.eventId), event].slice(-1000);
  if (activeTabId === DIAGNOSTICS_ID) renderDiagnosticsEventList();
});
window.workbench.onDiagnosticsAlert?.((payload) => {
  const name = payload?.event?.name || "严重事件";
  showToast(`检测到严重工作台事件：${name}`, "error");
  if (activeTabId === DIAGNOSTICS_ID) void refreshDiagnosticsEvents();
});
setupWeeklyReportEvents();
setupTokenboxEvents();
setupHomeworkVarianceEvents();
setupHomeworkInjectorEvents();
setupTrainingAssistantEvents();
void loadTrainingPromptModelOptions();
elements.addNewTask?.addEventListener("click", () => openTaskForm());
elements.btnImportTodo?.addEventListener("click", () => handleTodoImport());
elements.btnWritebackTodo?.addEventListener("click", () => handleTodoWriteback());
elements.taskViewSwitch?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-task-view]");
  if (!button) return;
  taskCenterViewMode = button.dataset.taskView === "all" ? "all" : "focus";
  localStorage.setItem(taskCenterViewStorageKey, taskCenterViewMode);
  renderTaskCenter();
});
// 任务中心筛选：搜索 debounce ~150ms；chip / 学校即时刷新列表
elements.taskSearch?.addEventListener("input", () => {
  clearTimeout(taskSearchDebounceTimer);
  taskSearchDebounceTimer = setTimeout(() => {
    taskCenterFilters.query = elements.taskSearch.value || "";
    renderTaskCenter();
  }, 150);
});
elements.taskFilterChips?.addEventListener("click", (event) => {
  const chip = event.target.closest("[data-status-filter]");
  if (!chip) return;
  taskCenterFilters.status = chip.dataset.statusFilter || "all";
  renderTaskCenter();
});
elements.taskSchoolFilter?.addEventListener("change", () => {
  taskCenterFilters.school = elements.taskSchoolFilter.value || "";
  renderTaskCenter();
});
elements.writebackPreviewApply?.addEventListener("click", () => applyTodoWriteback());
elements.writebackPreviewCancel?.addEventListener("click", () => elements.writebackPreviewDialog?.close());
elements.writebackPreviewCancelX?.addEventListener("click", () => elements.writebackPreviewDialog?.close());
elements.writebackPreviewDialog?.addEventListener("close", () => {
  writebackState = null;
});
elements.prefTodoChange?.addEventListener("click", (event) => {
  event.preventDefault();
  changeTodoFilePath();
});
elements.importPreviewApply?.addEventListener("click", () => applyTodoImportSelection());
elements.importPreviewCancel?.addEventListener("click", () => elements.importPreviewDialog?.close());
elements.importPreviewCancelX?.addEventListener("click", () => elements.importPreviewDialog?.close());
elements.importPreviewDialog?.addEventListener("close", () => {
  // 关闭预览时真取消进行中的 AI 请求（问题 #4：主进程 abort 网络请求）
  if (importAiBusy && importAiRequestId) {
    Promise.resolve(window.workbench.aiCancelParse?.(importAiRequestId)).catch(() => {});
  }
  importPreviewState = null;
  importPreviewSource = null;
  // 代际递增：关闭后迟到的 AI 结果不得覆盖下一次预览
  importPreviewToken += 1;
  importAiBusy = false;
  importAiRequestId = "";
  importEditTarget = null;
});
elements.sbTerminal?.addEventListener("click", () => toggleTerminal());
elements.sbTaskChip?.addEventListener("click", expandTaskRail);
elements.railHandle?.addEventListener("click", expandTaskRail);
elements.railCollapse?.addEventListener("click", collapseTaskRail);
elements.railHermes?.addEventListener("click", () => runHermesPrompt());
elements.railCardsGenerate?.addEventListener("click", () => {
  generateCardsFromScript().catch((error) => {
    console.error("cards.md 生成事件失败:", error);
    setRailCardsGenerating(false);
  });
});
elements.railCardsStream?.addEventListener("change", () => {
  railCardsStreamOn = Boolean(elements.railCardsStream.checked);
  updateCardStreamHighlight();
});
elements.railCardsReparse?.addEventListener("click", async () => {
  if (!pipelineState.active) return;
  const task = weeklyTasks.find((candidate) => candidate.id === pipelineState.taskId);
  const folder = pipelineState.taskFolder || task?.taskFolder || "";
  if (!task || !folder) return;
  let files = [];
  try {
    files = (await window.workbench.listTaskFiles(folder)) || [];
  } catch (error) {
    console.warn("重新解析读取任务文件失败:", error);
  }
  const cardsFile = files.find((file) => /^cards\.md$/i.test(file.name));
  await syncRailCards(task, cardsFile || null, true);
  showToast(cardsFile ? "cards.md 已重新解析" : "任务文件夹内未找到 cards.md", cardsFile ? "success" : "error");
});
elements.railPause?.addEventListener("click", () => {
  if (pipelineState.taskId) pauseTaskAutomation(pipelineState.taskId);
});
elements.railFinish?.addEventListener("click", () => finishActiveTask());
elements.finishTaskSubmitted?.addEventListener("click", () => {
  elements.finishTaskDialog?.close();
  completeActiveTask(true);
});
elements.finishTaskUnsubmitted?.addEventListener("click", () => {
  elements.finishTaskDialog?.close();
  completeActiveTask(false);
});
elements.finishTaskCancel?.addEventListener("click", () => elements.finishTaskDialog?.close());
elements.finishTaskCancelX?.addEventListener("click", () => elements.finishTaskDialog?.close());
elements.deleteTaskConfirm?.addEventListener("click", async () => {
  const id = pendingDeleteTaskId;
  pendingDeleteTaskId = null;
  elements.deleteTaskDialog?.close();
  if (id) await performDeleteWeeklyTask(id);
});
elements.deleteTaskCancel?.addEventListener("click", () => elements.deleteTaskDialog?.close());
elements.deleteTaskCancelX?.addEventListener("click", () => elements.deleteTaskDialog?.close());
elements.deleteTaskDialog?.addEventListener("close", () => { pendingDeleteTaskId = null; });
elements.filePickInject?.addEventListener("click", () => {
  if (filePickSelection.size) resolveFilePick([...filePickSelection]);
});
elements.filePickSystem?.addEventListener("click", async () => {
  try {
    const paths = await window.workbench.pickSystemFiles();
    resolveFilePick(Array.isArray(paths) ? paths : []);
  } catch (error) {
    console.error("系统选择器调用失败:", error);
    resolveFilePick([]);
  }
});
elements.filePickCancel?.addEventListener("click", () => resolveFilePick([]));
elements.filePickClose?.addEventListener("click", () => resolveFilePick([]));
// ESC / dialog 关闭 = 取消本次选择；恢复 webview 指针事件
elements.filePickDialog?.addEventListener("close", () => {
  setWebviewPointerEvents(true);
  if (pendingFilePick) {
    const callback = pendingFilePick;
    pendingFilePick = null;
    try { callback([]); } catch {}
  }
});
document.querySelector("#sidebar-toggle").addEventListener("click", () => {
  setSidebarCollapsed(!elements.appShell.classList.contains("sidebar-collapsed"));
});
document.querySelector("#go-button").addEventListener("click", navigateToAddress);
elements.addressInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") navigateToAddress();
});
elements.pageFindReplaceButton?.addEventListener("click", () => {
  if (elements.pageFindReplacePanel?.hidden) openPageFindReplacePanel();
  else closePageFindReplacePanel();
});
elements.menuFindReplaceButton?.addEventListener("click", () => openPageFindReplacePanel());
elements.pageFindReplaceClose?.addEventListener("click", () => closePageFindReplacePanel());
elements.pageFindQuery?.addEventListener("input", () => schedulePageFindReplaceInspect());
elements.pageFindQuery?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  void executePageFindReplace(event.shiftKey ? "previous" : "next");
});
elements.pageFindPrevious?.addEventListener("click", () => void executePageFindReplace("previous"));
elements.pageFindNext?.addEventListener("click", () => void executePageFindReplace("next"));
elements.pageReplaceOne?.addEventListener("click", () => void executePageFindReplace("replace"));
elements.pageReplaceAll?.addEventListener("click", async () => {
  const query = elements.pageFindQuery?.value || "";
  if (!query) return;
  const replacement = elements.pageReplaceValue?.value || "";
  const accepted = window.confirm(`确定将当前页面中的“${query}”全部替换为“${replacement}”吗？`);
  if (accepted) {
    const result = await executePageFindReplace("replaceAll");
    if (result?.replacedCount) showToast(`已全部替换 ${result.replacedCount} 处`, "success");
  }
});
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "h" && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    openPageFindReplacePanel();
    return;
  }
  if (event.key === "Escape" && !elements.pageFindReplacePanel?.hidden) {
    event.stopPropagation();
    closePageFindReplacePanel();
  }
});
document.querySelector("#back-button").addEventListener("click", () => {
  try {
    const webview = activeWebview();
    const tab = tabs.find((candidate) => candidate.id === activeTabId);
    const nativeCanGoBack = Boolean(webview && webview.canGoBack());
    const decision = resolveBackNavigation(tab, nativeCanGoBack);
    window.workbench?.diagnosticsRecord?.({
      level: "info",
      source: "renderer",
      category: "navigation",
      name: "toolbar-back-request",
      message: "网页工具栏后退请求",
      details: {
        activeTabId,
        currentUrl: diagnosticsSafeUrl(webview?.getURL?.() || ""),
        nativeCanGoBack,
        decision: decision.type,
        returnBookmarkEnabled: Boolean(tab?.returnBookmarkEnabled),
        returnHistoryLength: normalizeReturnBookmarkEntries(tab).length
      }
    });
    if (decision.type === "native") {
      markWebviewNavigationIntent(webview, "history-back");
      webview.goBack();
      return;
    }
    // Native history is empty (e.g. after a forced session restore as src):
    // fall back to the custom return-bookmark stack, then to the tab's home
    // URL, so the user can always leave the current page.
    if ((decision.type === "bookmark" || decision.type === "home") && webview) {
      markWebviewNavigationIntent(webview, "history-back");
      webview.loadURL(normalizeWorkbenchWebviewUrl(decision.url));
    }
  } catch (error) {
    window.workbench?.diagnosticsRecord?.({
      level: "error",
      source: "renderer",
      category: "navigation",
      name: "toolbar-back-failed",
      message: error?.message || String(error),
      details: { activeTabId }
    });
    console.warn("后退失败:", error);
  }
});
document.querySelector("#forward-button").addEventListener("click", () => {
  try {
    const webview = activeWebview();
    if (webview && webview.canGoForward()) {
      markWebviewNavigationIntent(webview, "history-forward");
      webview.goForward();
    }
  } catch (error) {
    console.warn("前进失败:", error);
  }
});
document.querySelector("#reload-button").addEventListener("click", () => {
  try {
    const webview = activeWebview();
    if (!webview) return;
    if (webview.isLoading()) {
      webview.stop();
    } else {
      markWebviewReload(webview);
      webview.reload();
    }
  } catch (error) {
    console.warn("重新加载失败:", error);
  }
});
document.querySelector("#home-button")?.addEventListener("click", () => {
  try {
    const webview = activeWebview();
    const tab = tabs.find((candidate) => candidate.id === activeTabId);
    const home = normalizeReturnBookmarkUrl(tab?.url);
    if (webview && home) {
      markWebviewNavigationIntent(webview, "navigate");
      webview.loadURL(normalizeWorkbenchWebviewUrl(home));
    }
  } catch (error) {
    console.warn("返回主页失败:", error);
  }
});

document.querySelector("#get-task-id-button").addEventListener("click", () => {
  let url = "";
  try {
    url = elements.addressInput.value || activeWebview()?.getURL?.() || "";
  } catch (error) {
    url = elements.addressInput.value || "";
  }
  if (!url) {
    showToast("当前没有打开的网页网址", "error");
    return;
  }
  try {
    const parsed = new URL(url);
    const id = parsed.searchParams.get("trainTaskId") || parsed.searchParams.get("train_task_id");
    if (id) {
      navigator.clipboard.writeText(id).then(() => {
        showToast(`已复制 trainTaskId: ${id}`, "success");
      }).catch(() => {
        showToast("复制到剪贴板失败，请重试", "error");
      });
    } else {
      showToast("当前网址中未包含 trainTaskId 参数", "error");
    }
  } catch {
    showToast("无法解析当前网址，请确认网址格式是否正确", "error");
  }
});

function showToast(message, type = "success") {
  let container = document.querySelector(".toast-container");
  if (!container) {
    container = document.createElement("div");
    container.className = "toast-container";
    document.body.append(container);
  }
  const toast = document.createElement("div");
  toast.className = `toast-message ${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
  toast.textContent = message;
  container.append(toast);
  setTimeout(() => toast.classList.add("show"), 10);
  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 300);
  }, 2500);
}

let lastLocalServerError = "";
function handleLocalServerStatus(status = {}) {
  const error = String(status.error || "");
  if (!error || error === lastLocalServerError) return;
  lastLocalServerError = error;
  showToast(`本地服务端口 ${status.port || 38924} 启动失败：${error}`, "error");
}

document.querySelector("#terminal-close").addEventListener("click", () => toggleTerminal(false));
elements.rightSidebarClose.addEventListener("click", () => toggleRightSidebar(false));
elements.bottomSidebarClose.addEventListener("click", () => toggleBottomSidebar(false));

document.querySelectorAll(".dialog-close").forEach((button) => button.addEventListener("click", () => elements.tabDialog.close()));
document.querySelectorAll(".settings-close").forEach((button) => button.addEventListener("click", () => elements.settingsDialog.close()));
document.querySelectorAll(".task-cancel").forEach((button) => button.addEventListener("click", closeTaskForm));

elements.taskForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const task = taskFromForm();
  if (!task.school || !task.course) {
    showToast("请填写学校和课程", "error");
    return;
  }
  if (pipelineState.active && pipelineState.taskId === task.id) {
    showToast("当前任务正在执行，请先暂停或结束后再修改状态", "error");
    return;
  }
  await upsertWeeklyTask(task);
  closeTaskForm();
  showToast("任务已保存", "success");
});

document.querySelector("#task-reset-button")?.addEventListener("click", resetTaskForm);

elements.tabForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = document.querySelector("#tab-id").value || createStableTabId("tab");
  const type = document.querySelector("#tab-type").value;
  const existing = tabs.findIndex((tab) => tab.id === id);
  const existingTab = existing >= 0 ? tabs[existing] : null;
  const displayName = document.querySelector("#tab-name").value.trim();
  
  const data = {
    id,
    name: displayName,
    type
  };

  if (type === "web") {
    data.url = normalizeWorkbenchWebviewUrl(normalizeUrl(document.querySelector("#tab-url").value));
  } else if (type === "local-web") {
    data.localPath = document.querySelector("#tab-local-path").value.trim();
    data.url = `http://127.0.0.1:38924/local-apps/${id}/index.html`;
  } else if (type === "desktop-app") {
    data.exePath = document.querySelector("#tab-exe-path").value.trim();
    data.exeCwd = document.querySelector("#tab-exe-cwd").value.trim();
    data.autoLaunch = document.querySelector("#tab-exe-autolaunch").checked;
    data.embedMode = document.querySelector("#tab-exe-embed").checked;
  } else if (type === "cli-app") {
    data.command = document.querySelector("#tab-cli-command").value.trim();
    data.cwd = document.querySelector("#tab-cli-cwd").value.trim();
  } else if (type === "builtin") {
    data.builtinType = document.querySelector("#tab-builtin-type").value;
  }

  if (type === "web" || type === "local-web") {
    data.nameSource = isUrlLikeWebTabName(displayName) ? "page" : "custom";
    const enabled = document.querySelector("#tab-return-bookmark-enabled").checked;
    data.returnBookmarkEnabled = enabled;
    data.returnBookmarkHidden = enabled && !document.querySelector("#tab-return-bookmark-visible").checked;
    const baseUrlChanged = Boolean(existingTab && existingTab.url !== data.url);
    let liveUrl = "";
    if (!baseUrlChanged && existingTab) {
      try {
        liveUrl = document.querySelector(`.tab-viewport[data-id="${id}"] .tab-webview`)?.getURL?.() || "";
      } catch {}
    }
    data.lastSessionUrl = normalizeReturnBookmarkUrl(
      baseUrlChanged ? data.url : (liveUrl || existingTab?.lastSessionUrl || existingTab?.lastVisitedUrl || data.url)
    );
    if (enabled) {
      data.lastVisitedUrl = data.lastSessionUrl;
      data.lastVisitedTitle = baseUrlChanged ? "" : choosePageTabTitle(existingTab?.lastVisitedTitle);
      const pages = baseUrlChanged
        ? []
        : normalizePageTabEntries({ ...existingTab, lastVisitedUrl: data.lastVisitedUrl });
      if (pages.length) data.pageTabs = pages;
      const history = pages.filter((entry) => !sameReturnBookmarkUrl(entry.url, data.lastVisitedUrl));
      if (history.length) {
        data.returnBookmarkHistory = history;
        data.returnBookmarkUrl = history[0].url;
        if (history[0].title) data.returnBookmarkTitle = history[0].title;
      }
    }
  }

  if ((type === "web" || type === "local-web") && !sessionPartitionsByTabId.has(id)) {
    const prepared = await prepareOneRendererTabSession(data);
    if (!prepared) {
      showToast(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
      return;
    }
  }

  const existingWebviewCanBePreserved = Boolean(
    existingTab
    && (type === "web" || type === "local-web")
    && (existingTab.type || "web") === type
    && existingTab.url === data.url
    && (type !== "local-web" || existingTab.localPath === data.localPath)
  );

  if (existing >= 0) {
    if (existingWebviewCanBePreserved) {
      // Editing a web tab's label or return-bookmark options must not recreate
      // its webview. Recreating it replays home -> last page and can race with
      // a user's Back click, making native history appear to disappear.
      Object.keys(existingTab).forEach((key) => delete existingTab[key]);
      Object.assign(existingTab, data);
      const viewport = document.querySelector(`.tab-viewport[data-id="${data.id}"]`);
      const webview = viewport?.querySelector(".tab-webview");
      if (webview && (type === "web" || type === "local-web")) {
        let liveUrl = existingTab.lastVisitedUrl || existingTab.url || "";
        try {
          liveUrl = webview.getURL?.() || liveUrl;
        } catch {}
        if (existingTab.nameSource === "page") {
          const pageName = resolveWebTabName(existingTab, existingTab.lastVisitedTitle, liveUrl);
          if (pageName) existingTab.name = pageName;
        }
        refreshReturnBookmarkControl(existingTab, viewport.querySelector(".page-return-bookmark"), webview);
      }
    } else {
      tabs[existing] = data;
      runTabCleanup(data.id);
      document.querySelector(`.tab-viewport[data-id="${data.id}"]`)?.remove();
    }
  } else {
    tabs.push(data);
  }

  if (type === "local-web" && data.localPath) {
    window.workbench.registerLocalApp(data.id, data.localPath);
  }

  saveTabs();
  activeTabId = data.id;
  elements.tabDialog.close();
  renderTabs();
});

document.querySelector("#delete-tab-button").addEventListener("click", () => {
  const id = document.querySelector("#tab-id").value;
  if (!id || tabs.length === 1) return;
  
  if (rightSplitTabId === id) {
    toggleRightSidebar(false);
  }
  if (bottomSplitTabId === id) {
    toggleBottomSidebar(false);
  }
  
  runTabCleanup(id);

  tabs = tabs.filter((tab) => tab.id !== id);
  document.querySelector(`.tab-viewport[data-id="${id}"]`)?.remove();
  
  if (activeTabId === id) {
    activeTabId = tabs[0].id;
  }
  
  saveTabs();
  elements.tabDialog.close();
  renderTabs();
});
document.querySelector("#move-up-tab-button").addEventListener("click", () => moveTab("up"));
document.querySelector("#move-down-tab-button").addEventListener("click", () => moveTab("down"));

document.querySelector("#add-extension-button").addEventListener("click", () => extensionRow());
document.querySelector("#settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const entries = [...document.querySelectorAll(".extension-row")].map((row) => ({
      enabled: row.querySelector(".extension-enabled").checked,
      id: row.querySelector(".extension-id").value.trim(),
      path: row.querySelector(".extension-path").value.trim()
    })).filter((entry) => entry.id || entry.path);
    
    const results = await window.workbench.saveExtensions(entries);
    renderExtensionResults(results);
    void refreshExtensionsForTab(activeTabId);
    
    // 自动关闭窗口
    elements.settingsDialog.close();
    
    // 弹出 Toast 反馈
    const failCount = results.filter(r => !r.ok).length;
    if (failCount > 0) {
      showToast(`扩展保存成功，但有 ${failCount} 个加载失败！`, "error");
    } else {
      showToast(results.length ? "扩展配置已成功保存并加载！" : "扩展配置已保存（当前无启用扩展）", "success");
    }
  } catch (error) {
    console.error("保存扩展失败:", error);
    showToast(`保存扩展失败: ${error.message || error}`, "error");
  }
});

document.querySelector("#refresh-extensions-button").addEventListener("click", async () => {
  try {
    const results = await window.workbench.refreshExtensions();
    renderExtensionResults(results);
    void refreshExtensionsForTab(activeTabId);
    
    const failCount = results.filter(r => !r.ok).length;
    if (failCount > 0) {
      showToast(`扩展重新加载成功，但有 ${failCount} 个加载失败！`, "error");
    } else {
      showToast(results.length ? "所有扩展已重新加载成功！" : "已重新加载（当前无启用扩展）", "success");
    }
  } catch (error) {
    console.error("刷新扩展失败:", error);
    showToast(`刷新扩展失败: ${error.message || error}`, "error");
  }
});

const resizer = document.querySelector("#terminal-resizer");
const terminalHeader = document.querySelector(".terminal-header");

function beginTerminalResize(event) {
  if (event.button !== 0 || event.target.closest("button")) return;
  event.preventDefault();
  endAllResizes();
  const handle = event.currentTarget;
  handle.setPointerCapture(event.pointerId);
  elements.appShell.classList.add("resizing");
  setWebviewPointerEvents(false);
  const startY = event.clientY;
  const startHeight = elements.terminalPanel.getBoundingClientRect().height;
  const onMove = (moveEvent) => {
    if (moveEvent.buttons === 0) {
      onUp();
      return;
    }
    const height = Math.max(180, Math.min(window.innerHeight * 0.7, startHeight + startY - moveEvent.clientY));
    document.documentElement.style.setProperty("--terminal-height", `${height}px`);
    fitAddon.fit();
    window.workbench.resizeTerminal({ cols: terminal.cols, rows: terminal.rows });
  };
  const onUp = () => {
    if (activeResizeEnd === onUp) activeResizeEnd = null;
    try {
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    } catch {}
    elements.appShell.classList.remove("resizing");
    setWebviewPointerEvents(true);
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onUp);
    saveWorkspaceState();
  };
  activeResizeEnd = onUp;
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onUp);
}

resizer.addEventListener("pointerdown", beginTerminalResize);
terminalHeader.addEventListener("pointerdown", beginTerminalResize);

let lastResizeTime = 0;
let resizeTimeout = null;

function throttleResizeEmbedded(tabId, rect) {
  const now = Date.now();
  if (now - lastResizeTime > 150) {
    window.workbench.resizeEmbeddedWindow(tabId, rect);
    lastResizeTime = now;
  } else {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      window.workbench.resizeEmbeddedWindow(tabId, rect);
      lastResizeTime = Date.now();
    }, 150);
  }
}

function updateAllEmbeddedPositions(throttled = false) {
  const visibleIds = [activeTabId, rightSplitTabId, bottomSplitTabId].filter(Boolean);
  tabs.forEach((candidate) => {
    if (candidate.type === "desktop-app" && candidate.embedMode && visibleIds.includes(candidate.id)) {
      const viewport = document.querySelector(`.tab-viewport[data-id="${candidate.id}"]`);
      const container = viewport?.querySelector(".desktop-embed-container");
      if (container) {
        const rect = container.getBoundingClientRect();
        const coords = {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height
        };
        if (throttled) {
          throttleResizeEmbedded(candidate.id, coords);
        } else {
          window.workbench.resizeEmbeddedWindow(candidate.id, coords);
        }
      }
    }
  });
}

function beginRightSidebarResize(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  endAllResizes();
  elements.rightSidebarResizer.setPointerCapture(event.pointerId);
  elements.appShell.classList.add("resizing");
  setWebviewPointerEvents(false);
  const startX = event.clientX;
  const startWidth = elements.rightSidebar.getBoundingClientRect().width;
  const onMove = (moveEvent) => {
    if (moveEvent.buttons === 0) {
      onUp();
      return;
    }
    const width = Math.max(280, Math.min(window.innerWidth * 0.6, startWidth + startX - moveEvent.clientX));
    document.documentElement.style.setProperty("--right-sidebar-width", `${width}px`);
    fitWebviewZoom();
    updateAllEmbeddedPositions(true);
  };
  const onUp = () => {
    if (activeResizeEnd === onUp) activeResizeEnd = null;
    try {
      if (elements.rightSidebarResizer.hasPointerCapture(event.pointerId)) {
        elements.rightSidebarResizer.releasePointerCapture(event.pointerId);
      }
    } catch {}
    elements.appShell.classList.remove("resizing");
    setWebviewPointerEvents(true);
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onUp);
    updateAllEmbeddedPositions(false);
    saveWorkspaceState();
  };
  activeResizeEnd = onUp;
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onUp);
}

function beginBottomSidebarResize(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  endAllResizes();
  elements.bottomSidebarResizer.setPointerCapture(event.pointerId);
  elements.workspace.classList.add("resizing");
  setWebviewPointerEvents(false);
  const startY = event.clientY;
  const startHeight = elements.bottomSidebar.getBoundingClientRect().height;

  const onMove = (moveEvent) => {
    if (moveEvent.buttons === 0) {
      onUp();
      return;
    }
    const maxHeight = Math.max(200, window.innerHeight * 0.7);
    const height = Math.max(150, Math.min(maxHeight, startHeight + startY - moveEvent.clientY));
    document.documentElement.style.setProperty("--bottom-sidebar-height", `${height}px`);
    updateAllEmbeddedPositions(true);
  };

  const onUp = () => {
    if (activeResizeEnd === onUp) activeResizeEnd = null;
    try {
      if (elements.bottomSidebarResizer.hasPointerCapture(event.pointerId)) {
        elements.bottomSidebarResizer.releasePointerCapture(event.pointerId);
      }
    } catch {}
    elements.workspace.classList.remove("resizing");
    setWebviewPointerEvents(true);
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onUp);
    updateAllEmbeddedPositions(false);
    saveWorkspaceState();
  };
  activeResizeEnd = onUp;
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onUp);
}

elements.rightSidebarResizer.addEventListener("pointerdown", beginRightSidebarResize);
elements.bottomSidebarResizer.addEventListener("pointerdown", beginBottomSidebarResize);

let windowResizeTimeout = null;
window.addEventListener("resize", () => {
  if (window.innerWidth <= 1050
    && elements.appShell.classList.contains("right-sidebar-open")
    && pipelineState.active
    && !taskRailCollapsed) {
    taskRailCollapsed = true;
    renderTaskRail(weeklyTasks.find((task) => task.id === pipelineState.taskId) || null);
  }
  if (typeof fitAddon?.fit === "function") fitAddon.fit();
  fitWebviewZoom();
  window.workbench.resizeTerminal({ cols: terminal.cols, rows: terminal.rows });
  
  clearTimeout(windowResizeTimeout);
  windowResizeTimeout = setTimeout(() => {
    updateAllEmbeddedPositions(false);
  }, 150);

  tabTerminals.forEach((termObj, tId) => {
    try {
      termObj.fitAddon.fit();
      window.workbench.resizeCliTerminal(tId, {
        cols: termObj.terminal.cols,
        rows: termObj.terminal.rows
      });
    } catch {}
  });
});
document.addEventListener("pointermove", (event) => {
  if (!pointerDrag) return;

  // 按键已抬起但 drag 状态残留 → 强制结束
  if (event.buttons === 0) {
    endPointerDrag({ commit: true, event });
    return;
  }

  if (!pointerDrag.active) {
    if (Math.hypot(event.clientX - pointerDrag.startX, event.clientY - pointerDrag.startY) < 6) return;

    // Initialize drag parameters on first movement
    pointerDrag.active = true;
    const dragItem = document.querySelector(`.tab-item[data-id="${pointerDrag.id}"]`);
    const categoryContainer = dragItem ? dragItem.closest(".category-items") : null;
    const items = categoryContainer ? [...categoryContainer.querySelectorAll(".tab-item")] : (dragItem ? [dragItem] : []);
    const draggedIndex = items.indexOf(dragItem);
    const itemRects = items.map(item => item.getBoundingClientRect());
    const itemHeights = itemRects.map(r => r.height);
    const itemGaps = 4; // flex gap in stylesheet
    const shiftY = (itemHeights[draggedIndex] || 44) + itemGaps;

    pointerDrag.items = items;
    pointerDrag.draggedIndex = draggedIndex;
    pointerDrag.itemRects = itemRects;
    pointerDrag.shiftY = shiftY;
    pointerDrag.insertIndex = draggedIndex;
  }

  const dragItem = pointerDrag.items[pointerDrag.draggedIndex];
  if (dragItem) {
    dragItem.classList.add("dragging");
    // Translate the item relative to mouse movement delta
    dragItem.style.transform = `translate(${event.clientX - pointerDrag.startX}px, ${event.clientY - pointerDrag.startY}px) scale(1.02)`;
  }

  const isRightSide = event.clientX > window.innerWidth * 0.7;
  const isBottomSide = event.clientY > window.innerHeight * 0.75 && event.clientX <= window.innerWidth * 0.7;
  const overlayRight = document.querySelector("#split-drag-overlay");
  const overlayBottom = document.querySelector("#split-drag-overlay-bottom");
  
  if (isRightSide) {
    overlayRight?.classList.add("show");
    overlayBottom?.classList.remove("show");
    pointerDrag.items.forEach((item) => {
      if (item.dataset.id !== pointerDrag.id) {
        item.style.transform = "";
      }
    });
  } else if (isBottomSide) {
    overlayBottom?.classList.add("show");
    overlayRight?.classList.remove("show");
    pointerDrag.items.forEach((item) => {
      if (item.dataset.id !== pointerDrag.id) {
        item.style.transform = "";
      }
    });
  } else {
    overlayRight?.classList.remove("show");
    overlayBottom?.classList.remove("show");
    
    // Calculate current insertion index
    let insertIndex = 0;
    for (let i = 0; i < pointerDrag.itemRects.length; i++) {
      const rect = pointerDrag.itemRects[i];
      const middle = rect.top + rect.height / 2;
      if (event.clientY > middle) {
        insertIndex = i;
      }
    }
    pointerDrag.insertIndex = insertIndex;
    
    // Apply smooth shift translations
    for (let i = 0; i < pointerDrag.items.length; i++) {
      const item = pointerDrag.items[i];
      if (item.dataset.id === pointerDrag.id) continue;
      
      if (pointerDrag.draggedIndex < i && i <= insertIndex) {
        // Shift UP
        item.style.transform = `translateY(-${pointerDrag.shiftY}px)`;
      } else if (insertIndex <= i && i < pointerDrag.draggedIndex) {
        // Shift DOWN
        item.style.transform = `translateY(${pointerDrag.shiftY}px)`;
      } else {
        // Reset
        item.style.transform = "";
      }
    }
  }
});

document.addEventListener("pointerup", (event) => {
  if (pointerDrag) endPointerDrag({ commit: true, event });
  else releaseGuestPointerCapture();
});

document.addEventListener("pointercancel", () => {
  forceEndAllPointerInteractions({ commitDrag: false });
});

window.addEventListener("blur", () => {
  forceEndAllPointerInteractions({ commitDrag: false });
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    forceEndAllPointerInteractions({ commitDrag: false });
    saveWorkspaceState();
  }
});

window.addEventListener("beforeunload", () => {
  forceEndAllPointerInteractions({ commitDrag: false });
  saveWorkspaceState();
});

document.addEventListener("lostpointercapture", () => {
  // capture 丢失时若仍有 drag/resize 状态，强制收尾
  if (pointerDrag || activeResizeEnd) {
    forceEndAllPointerInteractions({ commitDrag: false });
  }
});

// Register all local web app folders on startup
tabs.forEach(tab => {
  if (tab.type === "local-web" && tab.localPath) {
    window.workbench.registerLocalApp(tab.id, tab.localPath);
  }
});

document.querySelector("#tab-type").addEventListener("change", (e) => {
  switchTabFormType(e.target.value);
});
document.querySelector("#tab-return-bookmark-enabled")?.addEventListener("change", (event) => {
  const visible = document.querySelector("#tab-return-bookmark-visible");
  if (event.target.checked && visible) visible.checked = true;
  syncTabReturnBookmarkForm();
});

document.querySelector("#tab-local-path-browse").addEventListener("click", async () => {
  const path = await window.workbench.selectFolder();
  if (path) document.querySelector("#tab-local-path").value = path;
});

document.querySelector("#tab-exe-path-browse").addEventListener("click", async () => {
  const path = await window.workbench.selectFile();
  if (path) document.querySelector("#tab-exe-path").value = path;
});

document.querySelector("#tab-exe-cwd-browse").addEventListener("click", async () => {
  const path = await window.workbench.selectFolder();
  if (path) document.querySelector("#tab-exe-cwd").value = path;
});

document.querySelector("#tab-cli-cwd-browse").addEventListener("click", async () => {
  const path = await window.workbench.selectFolder();
  if (path) document.querySelector("#tab-cli-cwd").value = path;
});

window.workbench.onDragAddTab(async (payload) => {
  if (!payload) return;

  let path = "";
  let content = "";
  let isDirectory = false;

  if (typeof payload === "string") {
    path = payload;
  } else if (payload && typeof payload === "object") {
    path = payload.path || "";
    content = payload.content || "";
    isDirectory = !!payload.isDirectory;
  }

  if (!path) return;
  path = path.trim().replace(/^"(.*)"$/, '$1');

  let type = "web";
  let name = "";
  let url = "";
  let localPath = "";
  let exePath = "";
  let command = "";
  let builtinType = "";
  
  const isUrl = /^(https?:\/\/)/i.test(path);
  if (isUrl) {
    type = "web";
    url = path;
    try {
      name = new URL(path).hostname || "网页";
    } catch {
      name = "网页";
    }
  } else {
    const lowercase = path.toLowerCase();
    const basename = path.split(/[\\/]/).pop() || "本地项目";
    name = basename;
    
    if (isDirectory) {
      type = "local-web";
      localPath = path;
      url = `http://127.0.0.1:38924/local-apps/placeholder-id/index.html`;
    } else if (lowercase.endsWith(".exe") || lowercase.endsWith(".bat") || lowercase.endsWith(".cmd")) {
      type = "desktop-app";
      exePath = path;
    } else if (lowercase.endsWith(".html") || lowercase.endsWith(".htm")) {
      type = "local-web";
      const parts = path.split(/[\\/]/);
      parts.pop();
      localPath = parts.join("\\");
      url = `http://127.0.0.1:38924/local-apps/placeholder-id/${basename}`;
    } else {
      type = "builtin";
      builtinType = "markdown";
      localPath = path;
    }
  }

  // 重复性检查：避免重复添加同一个应用/网页/文件
  let existingTab = null;
  if (type === "desktop-app") {
    existingTab = tabs.find(t => t.type === "desktop-app" && (t.exePath || "").toLowerCase() === (exePath || "").toLowerCase());
  } else if (type === "local-web") {
    existingTab = tabs.find(t => t.type === "local-web" && (t.localPath || "").toLowerCase() === (localPath || "").toLowerCase());
  } else if (type === "web") {
    existingTab = tabs.find(t => t.type === "web" && (t.url || "").toLowerCase() === (url || "").toLowerCase());
  } else if (type === "builtin") {
    existingTab = tabs.find(t => t.type === "builtin" && (t.localPath || "").toLowerCase() === (localPath || "").toLowerCase());
  }

  if (existingTab) {
    activeTabId = existingTab.id;
    renderTabs();
    showToast(`已直接激活已有的标签: ${existingTab.name}`, "success");
    return;
  }

  const tabId = createStableTabId("tab-dropped");
  if (type === "local-web" && url.includes("placeholder-id")) {
    url = url.replace("placeholder-id", tabId);
  }

  const newTab = {
    id: tabId,
    name,
    nameSource: ["web", "local-web"].includes(type) && isUrlLikeWebTabName(name) ? "page" : "custom",
    type,
    url,
    localPath,
    exePath,
    embedMode: type === "desktop-app",
    command,
    builtinType
  };

  // 如果拖入的是 markdown 文件内容，将其自动存入对应的 localStorage 键
  if (type === "builtin" && builtinType === "markdown" && content) {
    localStorage.setItem(`personal_workbench_builtin_md_${tabId}`, content);
  }

  if (type === "web" || type === "local-web") {
    if (!(await prepareOneRendererTabSession(newTab))) {
      showToast(tabSessionMigrationError || "网页标签会话准备失败，请重试", "error");
      return;
    }
  }

  if (type === "local-web" && localPath) {
    window.workbench.registerLocalApp(newTab.id, localPath);
  }

  tabs.push(newTab);
  saveTabs();
  activeTabId = newTab.id;
  renderTabs();
  
  showToast(`已成功添加标签: ${name}`, "success");
});

// 全局外点关闭：「⋯ 更多」popover 与任务卡「⋯」菜单（composedPath 判定，覆盖 webview 边界）
document.addEventListener("click", (event) => {
  const path = event.composedPath();
  if (elements.menuMorePop?.classList.contains("open")
    && !path.includes(elements.menuMorePop) && !path.includes(elements.menuMoreButton)) {
    elements.menuMorePop.classList.remove("open");
  }
  const openMenu = document.querySelector(".tc-menu-pop.open");
  if (openMenu && !path.some((node) => node instanceof Element && node.classList?.contains("tc-menu-wrap"))) {
    closeAllCardMenus();
  }
  const openSubtasks = document.querySelector(".subtask-popover.open");
  if (openSubtasks && !path.some((node) => node instanceof Element && (node.classList?.contains("subtask-popover") || node.classList?.contains("tc-progress")))) {
    closeAllSubtaskPopovers();
  }
});

installDiagnosticsRuntimeHooks();
initTerminal();
applyRestoredWorkspaceState();
async function initializeWebTabSessionsAndUi() {
  const prepared = await prepareRendererTabSessions(tabs);
  if (!prepared && tabSessionMigrationError) {
    showToast(tabSessionMigrationError, "error");
  }
  renderTabs();
  activateTab(activeTabId);
  window.workbench.updateTabsList(tabs);
  const extensionState = await window.workbench.getExtensions(activeTabId).catch(() => ({ results: [] }));
  if (activeTabId && !isBuiltinViewId(activeTabId)) {
    renderExtensionsInTopbar(extensionState?.results || [], activeTabId);
  }
}
void initializeWebTabSessionsAndUi();
void refreshDiagnosticsEvents();
void refreshDiagnosticsShareStatus();
window.workbench.getWorkbenchPrefs().then((prefs) => {
  applyWorkbenchTheme(prefs?.theme);
}).catch(() => {});
window.workbench.onLocalServerStatus(handleLocalServerStatus);
window.workbench.getLocalServerStatus().then(handleLocalServerStatus).catch(() => {});
loadWeeklyTasks().then(() => loadWeeklyReports());
window.workbench.onDownloadCompleted(handleDownloadCompleted);
window.workbench.onUploadChooseFiles(handleUploadChooseFiles);
window.workbench.onTaskFolderChanged(handleTaskFolderChanged);
