const DEFAULT_TABS = [
  { id: "evaluation", name: "评估", url: "https://www.wl363eval.top/" }
];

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
const WEEKLY_REPORT_ID = "__weeklyreport__";
const TOKENBOX_ID = "__tokenbox__";
const HOMEWORK_VARIANCE_ID = "__homework_variance__";
const HOMEWORK_INJECTOR_ID = "__homework_injector__";
const DIAGNOSTICS_ID = "__diagnostics__";
const AGENT_CHAT_ID = "__agent_chat__";
const WORKFLOW_ID = "__workflow__";

function isBuiltinViewId(id) {
  return id === TASK_CENTER_ID || id === WEEKLY_REPORT_ID || id === TOKENBOX_ID || id === HOMEWORK_VARIANCE_ID || id === HOMEWORK_INJECTOR_ID || id === DIAGNOSTICS_ID || id === AGENT_CHAT_ID || id === WORKFLOW_ID;
}

const storageKey = "personal_workbench_tabs";
const sidebarStorageKey = "personal_workbench_sidebar_collapsed";
const themeStorageKey = "personal_workbench_theme";
const taskCenterViewStorageKey = "personal_workbench_task_center_view";
const workspaceStateStorageKey = "personal_workbench_workspace_state";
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
let lastWebTabInfo = { url: "", title: "", tabId: "" };
let activeTokenboxSnapshot = null;
let tokenboxLoading = false;
let tokenboxRefreshQueued = false;
let activeTokenboxReconciliation = null;
let activeTokenboxDonut = { segments: [], total: 0 };
let tokenboxOperationLoading = false;
let homeworkVarianceInitialized = false;
let homeworkVarianceCurrentJobId = "";
let homeworkVariancePollTimer = null;
let homeworkVarianceSelectedFiles = [];
const homeworkVarianceExpanded = new Set();
const homeworkVarianceDetailCache = new Map();
const homeworkVarianceDetailLoading = new Set();
const homeworkVarianceReportDownloadsInFlight = new Set();
let homeworkInjectorInitialized = false;
let homeworkInjectorRunning = false;
let homeworkInjectorSelectedFiles = [];
let homeworkInjectorLastResult = null;
let homeworkInjectorUnsubscribe = null;
let homeworkInjectorLlmConfigured = false;
let homeworkInjectorEventsBound = false;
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
let pageFindRoleClipboard = null;
let pageFindRoleBusy = false;
let pageFindRoleOperation = null;
let pageFindRoleOperationSequence = 0;
let pageFindRoleConfirmResolver = null;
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
  settingsForm: document.querySelector("#settings-form"),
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
  pageFindRoleRead: document.querySelector("#page-find-role-read"),
  pageFindRoleClear: document.querySelector("#page-find-role-clear"),
  pageFindRoleStatus: document.querySelector("#page-find-role-status"),
  pageFindPrevious: document.querySelector("#page-find-previous"),
  pageFindNext: document.querySelector("#page-find-next"),
  pageReplaceOne: document.querySelector("#page-replace-one"),
  pageReplaceAll: document.querySelector("#page-replace-all"),
  pageFindReplaceStatus: document.querySelector("#page-find-replace-status"),
  pageFindReplaceConfirmDialog: document.querySelector("#page-find-replace-confirm-dialog"),
  pageFindReplaceConfirmDesc: document.querySelector("#page-find-replace-confirm-desc"),
  pageFindReplaceConfirmOk: document.querySelector("#page-find-replace-confirm-ok"),
  pageFindReplaceConfirmCancel: document.querySelector("#page-find-replace-confirm-cancel"),
  pageFindReplaceConfirmX: document.querySelector("#page-find-replace-confirm-x"),
  menuMorePop: document.querySelector("#menu-more-pop"),
  menuMoreButton: document.querySelector("#menu-more-button"),
  menuFindReplaceButton: document.querySelector("#menu-find-replace-button"),
  menuReloadButton: document.querySelector("#menu-reload-button"),
  navTaskCenter: document.querySelector("#nav-task-center"),
  navWeeklyReport: document.querySelector("#nav-weekly-report"),
  navTokenbox: document.querySelector("#nav-tokenbox"),
  navHomeworkVariance: document.querySelector("#nav-homework-variance"),
  navHomeworkInjector: document.querySelector("#nav-homework-injector"),
  navDiagnostics: document.querySelector("#nav-diagnostics"),
  diagnosticsBadge: document.querySelector("#diagnostics-badge"),
  reportProblemButton: document.querySelector("#report-problem-button"),
  taskCenterBadge: document.querySelector("#task-center-badge"),
  taskCenterView: document.querySelector("#task-center-view"),
  weeklyReportView: document.querySelector("#weekly-report-view"),
  tokenboxView: document.querySelector("#tokenbox-view"),
  homeworkVarianceView: document.querySelector("#homework-variance-view"),
  homeworkInjectorView: document.querySelector("#homework-injector-view"),
  diagnosticsView: document.querySelector("#diagnostics-view"),
  navAgentChat: document.querySelector("#nav-agent-chat"),
  navWorkflow: document.querySelector("#nav-workflow"),
  agentChatView: document.querySelector("#agent-chat-view"),
  workflowView: document.querySelector("#workflow-view"),
  workflowList: document.querySelector("#workflow-list"),
  workflowSearch: document.querySelector("#workflow-search"),
  workflowName: document.querySelector("#workflow-name"),
  workflowYaml: document.querySelector("#workflow-yaml"),
  workflowVersion: document.querySelector("#workflow-version"),
  workflowValidation: document.querySelector("#workflow-validation"),
  workflowRunStatus: document.querySelector("#workflow-run-status"),
  workflowRunDetail: document.querySelector("#workflow-run-detail"),
  workflowInputs: document.querySelector("#workflow-inputs"),
  workflowHistory: document.querySelector("#workflow-history"),
  workflowNew: document.querySelector("#workflow-new"),
  workflowRefresh: document.querySelector("#workflow-refresh"),
  workflowValidate: document.querySelector("#workflow-validate"),
  workflowSave: document.querySelector("#workflow-save"),
  workflowDelete: document.querySelector("#workflow-delete"),
  workflowRun: document.querySelector("#workflow-run"),
  workflowPause: document.querySelector("#workflow-pause"),
  workflowResume: document.querySelector("#workflow-resume"),
  workflowCancel: document.querySelector("#workflow-cancel"),
  workflowScheduleCron: document.querySelector("#workflow-schedule-cron"),
  workflowScheduleCreate: document.querySelector("#workflow-schedule-create"),
  workflowSchedules: document.querySelector("#workflow-schedules"),
  workflowRequirement: document.querySelector("#workflow-requirement"),
  workflowGenerate: document.querySelector("#workflow-generate"),
  agentSessionList: document.querySelector("#agent-session-list"),
  agentNewSession: document.querySelector("#agent-new-session"),
  agentChatTitle: document.querySelector("#agent-chat-title"),
  agentContextMeter: document.querySelector("#agent-context-meter"),
  agentContextButton: document.querySelector("#agent-context-button"),
  agentContextPanel: document.querySelector("#agent-context-panel"),
  agentStop: document.querySelector("#agent-stop"),
  agentResume: document.querySelector("#agent-resume"),
  agentMessages: document.querySelector("#agent-messages"),
  agentChatStatus: document.querySelector("#agent-chat-status"),
  agentModelButton: document.querySelector("#agent-model-button"),
  agentModelPanel: document.querySelector("#agent-model-panel"),
  agentSkillsButton: document.querySelector("#agent-skills-button"),
  agentSkillsPanel: document.querySelector("#agent-skills-panel"),
  agentMemoryButton: document.querySelector("#agent-memory-button"),
  agentMemoryPanel: document.querySelector("#agent-memory-panel"),
  agentOpsButton: document.querySelector("#agent-ops-button"),
  agentOpsPanel: document.querySelector("#agent-ops-panel"),
  agentInput: document.querySelector("#agent-input"),
  agentSend: document.querySelector("#agent-send"),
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
  // ── 作业批阅原生视图（移植自 integrations/homework-variance/web/static/index.html，源页面已随 Step 4 T5 退役删除）──
  // id 与源页面一致；url/cookie/fileList/log 与注入器视图重名，一律限定在 #homework-variance-view 内查询。
  hvUrl: document.querySelector("#homework-variance-view #url"),
  hvCookie: document.querySelector("#homework-variance-view #cookie"),
  hvJwt: document.querySelector("#homework-variance-view #jwt"),
  hvParsed: document.querySelector("#homework-variance-view #parsed"),
  hvTitle: document.querySelector("#homework-variance-view #title"),
  hvTimes: document.querySelector("#homework-variance-view #times"),
  hvFixEmpty: document.querySelector("#homework-variance-view #fix_empty"),
  hvBustCache: document.querySelector("#homework-variance-view #bust_cache"),
  hvInstanceNid: document.querySelector("#homework-variance-view #instance_nid"),
  hvAgentId: document.querySelector("#homework-variance-view #agent_id"),
  hvCourseId: document.querySelector("#homework-variance-view #course_id"),
  hvUserNid: document.querySelector("#homework-variance-view #user_nid"),
  hvPollInterval: document.querySelector("#homework-variance-view #poll_interval"),
  hvDrop: document.querySelector("#homework-variance-view #drop"),
  hvFileList: document.querySelector("#homework-variance-view #fileList"),
  hvUseRubric: document.querySelector("#homework-variance-view #use_rubric"),
  hvAnalysisId: document.querySelector("#homework-variance-view #analysis_id"),
  hvBtnCreate: document.querySelector("#homework-variance-view #btnCreate"),
  hvBtnCreateOnly: document.querySelector("#homework-variance-view #btnCreateOnly"),
  hvBtnRefresh: document.querySelector("#homework-variance-view #btnRefresh"),
  hvStatusPill: document.querySelector("#homework-variance-view #statusPill"),
  hvStJob: document.querySelector("#homework-variance-view #stJob"),
  hvStProgress: document.querySelector("#homework-variance-view #stProgress"),
  hvStMsg: document.querySelector("#homework-variance-view #stMsg"),
  hvStInst: document.querySelector("#homework-variance-view #stInst"),
  hvBarLabel: document.querySelector("#homework-variance-view #barLabel"),
  hvBarDetail: document.querySelector("#homework-variance-view #barDetail"),
  hvBar: document.querySelector("#homework-variance-view #bar"),
  hvScoreHead: document.querySelector("#homework-variance-view #scoreHead"),
  hvScoreBody: document.querySelector("#homework-variance-view #scoreBody"),
  hvBtnStart: document.querySelector("#homework-variance-view #btnStart"),
  hvBtnExcel: document.querySelector("#homework-variance-view #btnExcel"),
  hvBtnCancel: document.querySelector("#homework-variance-view #btnCancel"),
  hvLog: document.querySelector("#homework-variance-view #log"),
  hvHistoryCount: document.querySelector("#homework-variance-view #historyCount"),
  hvHistoryList: document.querySelector("#homework-variance-view #historyList"),
  hvToast: document.querySelector("#homework-variance-view #toast"),
  hiWorkspace: document.querySelector("#hiWorkspace"),
  filePicker: document.querySelector("#filePicker"),
  fileCount: document.querySelector("#fileCount"),
  clearFiles: document.querySelector("#clearFiles"),
  // url/cookie/fileList/log 在批阅原生视图中重名，注入器一律限定在 #homework-injector-view 内查询。
  fileList: document.querySelector("#homework-injector-view #fileList"),
  name: document.querySelector("#name"),
  url: document.querySelector("#homework-injector-view #url"),
  urlHint: document.querySelector("#urlHint"),
  cookie: document.querySelector("#homework-injector-view #cookie"),
  model: document.querySelector("#model"),
  refreshModelsBtn: document.querySelector("#refreshModelsBtn"),
  llmEndpoint: document.querySelector("#llmEndpoint"),
  llmApiKey: document.querySelector("#llmApiKey"),
  llmKeyStatus: document.querySelector("#llmKeyStatus"),
  testLlmBtn: document.querySelector("#testLlmBtn"),
  clearLlmBtn: document.querySelector("#clearLlmBtn"),
  type: document.querySelector("#type"),
  scoreModeField: document.querySelector("#scoreModeField"),
  scoreMode: document.querySelector("#scoreMode"),
  mode: document.querySelector("#mode"),
  genModeField: document.querySelector("#genModeField"),
  genMode: document.querySelector("#genMode"),
  contentMode: document.querySelector("#contentMode"),
  namePolicy: document.querySelector("#namePolicy"),
  advancedOptions: document.querySelector("#advancedOptions"),
  sourceDefaultScore: document.querySelector("#sourceDefaultScore"),
  totalScore: document.querySelector("#totalScore"),
  score: document.querySelector("#score"),
  scores: document.querySelector("#scores"),
  aiGenerate: document.querySelector("#aiGenerate"),
  aiDesc: document.querySelector("#aiDesc"),
  runBtn: document.querySelector("#runBtn"),
  runStatus: document.querySelector("#runStatus"),
  resultBox: document.querySelector("#resultBox"),
  resultHeader: document.querySelector("#resultHeader"),
  downloadRubricBtn: document.querySelector("#downloadRubricBtn"),
  resultScroll: document.querySelector("#resultScroll"),
  resultEmpty: document.querySelector("#resultEmpty"),
  result: document.querySelector("#result"),
  log: document.querySelector("#homework-injector-view #log"),
  logEmpty: document.querySelector("#logEmpty"),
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
  tokenboxDonut: document.querySelector("#tokenbox-donut"),
  tokenboxDonutBody: document.querySelector("#tokenbox-donut-body"),
  tokenboxDonutTotal: document.querySelector("#tokenbox-donut-total"),
  tokenboxDonutLegend: document.querySelector("#tokenbox-donut-legend"),
  tokenboxDonutTip: document.querySelector("#tokenbox-donut-tip"),
  tokenboxMaintenance: document.querySelector("#tokenbox-maintenance"),
  tokenboxMaintenanceMenu: document.querySelector("#tokenbox-maintenance-menu"),
  tokenboxBackup: document.querySelector("#tokenbox-backup"),
  tokenboxRebuild: document.querySelector("#tokenbox-rebuild"),
  tokenboxAudit: document.querySelector("#tokenbox-audit"),
  tokenboxExportAuditJson: document.querySelector("#tokenbox-export-audit-json"),
  tokenboxExportAuditMd: document.querySelector("#tokenbox-export-audit-md"),
  tokenboxAuditStatus: document.querySelector("#tokenbox-audit-status"),
  tokenboxRelayFile: document.querySelector("#tokenbox-relay-file"),
  tokenboxRelayImport: document.querySelector("#tokenbox-relay-import"),
  tokenboxRelayReconcile: document.querySelector("#tokenbox-relay-reconcile"),
  tokenboxExportReconciliation: document.querySelector("#tokenbox-export-reconciliation"),
  tokenboxReconciliationStatus: document.querySelector("#tokenbox-reconciliation-status"),
  tokenboxReconciliationBody: document.querySelector("#tokenbox-reconciliation-body"),
  tokenboxEvidenceTitle: document.querySelector("#tokenbox-evidence-title"),
  tokenboxEvidenceBody: document.querySelector("#tokenbox-evidence-body"),
  tokenboxEvidenceDialog: document.querySelector("#tokenbox-evidence-dialog"),
  tokenboxEvidenceClose: document.querySelector("#tokenbox-evidence-close"),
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
  reportTemplateSettings: document.querySelector("#report-template-settings"),
  reportTemplateDialog: document.querySelector("#report-template-dialog"),
  reportTemplateStatus: document.querySelector("#report-template-status"),
  reportApplyTemplate: document.querySelector("#report-apply-template"),
  reportConfirmDialog: document.querySelector("#report-confirm-dialog"),
  reportConfirmMessage: document.querySelector("#report-confirm-message"),
  reportWorkTitle: document.querySelector("#report-work-title"),
  reportWorkDescription: document.querySelector("#report-work-description"),
  reportWorkHead: document.querySelector("#report-work-head"),
  reportNonquantifiedTitle: document.querySelector("#report-nonquantified-title"),
  reportBacklogPanel: document.querySelector("#report-backlog-panel"),
  reportBacklogTitle: document.querySelector("#report-backlog-title"),
  reportBacklogDescription: document.querySelector("#report-backlog-description"),
  reportBacklogCount: document.querySelector("#report-backlog-count"),
  reportBacklogHead: document.querySelector("#report-backlog-head"),
  reportBacklogBody: document.querySelector("#report-backlog-body"),
  reportAddBacklog: document.querySelector("#report-add-backlog"),
  reportCopyBacklog: document.querySelector("#report-copy-backlog"),
  reportIssuesTitle: document.querySelector("#report-issues-title"),
  reportIssuesDescription: document.querySelector("#report-issues-description"),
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
  prefAiUrl: document.querySelector("#pref-ai-url"),
  prefAiUrlSave: document.querySelector("#pref-ai-url-save"),
  prefAiUrlHint: document.querySelector("#pref-ai-url-hint"),
  prefAiStatus: document.querySelector("#pref-ai-status"),
  prefAiKey: document.querySelector("#pref-ai-key"),
  prefAiKeySave: document.querySelector("#pref-ai-key-save"),
  prefAiKeyClear: document.querySelector("#pref-ai-key-clear"),
  prefAiModelButton: document.querySelector("#pref-ai-model-button"),
  prefAiModelPanel: document.querySelector("#pref-ai-model-panel"),
  prefAiTestModelButton: document.querySelector("#pref-ai-test-model-button"),
  prefAiTestModelPanel: document.querySelector("#pref-ai-test-model-panel"),
  prefAiTestRun: document.querySelector("#pref-ai-test-run"),
  prefAiRefreshModels: document.querySelector("#pref-ai-refresh-models"),
  prefAiTestResult: document.querySelector("#pref-ai-test-result"),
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
  const copy = () => {
    if (next === tab) next = { ...tab };
  };

  for (const field of ["url", "lastSessionUrl"]) {
    const normalized = normalizeWorkbenchWebviewUrl(tab[field]);
    if (normalized && normalized !== tab[field]) {
      copy();
      next[field] = normalized;
    }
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
  const workspace = elements.workspace;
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

// ============ 网页标签（纯函数，供渲染层与测试共用） ============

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
  if (text.startsWith("/") || normalizeReturnBookmarkUrl(text)) return true;
  return /^(?:https?:\/\/)?(?:www\.)?(?:localhost(?::\d+)?|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#].*)?$/i.test(text);
}

function resolveWebTabName(tab, pageTitle = "") {
  const currentName = normalizeReturnBookmarkTitle(tab?.name);
  const pageManaged = tab?.nameSource === "page";
  if (tab?.nameSource === "custom" && currentName) return currentName;
  if (!pageManaged && currentName && !isUrlLikeWebTabName(currentName)) return currentName;

  const title = normalizeReturnBookmarkTitle(pageTitle);
  if (title && !isUrlLikeWebTabName(title)) return title;
  return currentName && !isUrlLikeWebTabName(currentName) ? currentName : "新页面";
}

function planWebTabOpen(pages, url) {
  const normalized = normalizeReturnBookmarkUrl(url);
  if (!normalized) return { action: "ignore" };
  const list = Array.isArray(pages) ? pages : [];
  const existing = list.find((page) => {
    if (!page || (page.type || "web") !== "web") return false;
    return sameReturnBookmarkUrl(page.lastSessionUrl || page.url, normalized);
  });
  if (existing) return { action: "activate", tabId: existing.id, url: normalized };
  return { action: "create", url: normalized, name: "新页面" };
}

function webTabDisplayTitle(page) {
  const name = normalizeReturnBookmarkTitle(page?.name);
  return name && !isUrlLikeWebTabName(name) ? name : "新页面";
}

// Decide what the toolbar "back" button should do. The webview's native
// history comes first; when it is empty (a popup-created page starts at its
// deep URL as `src`) step back to the internal page the current page was
// opened from, then to the entry's `home` page, and only then fall back to
// the configured home URL so the user can always escape a page.
function resolveBackNavigation(tab, canGoBackNative) {
  const current = tab || {};
  if (canGoBackNative) return { type: "native" };
  const pages = Array.isArray(current.pages) ? current.pages : [];
  const active = pages.find((page) => page && page.id === current.activePageId) || null;
  if (active?.openedFrom) {
    const source = pages.find((page) => page && page.id === active.openedFrom);
    if (source && source.id !== active.id) return { type: "page", pageId: source.id };
  }
  if (active && active.id !== "home") {
    const homePage = pages.find((page) => page && page.id === "home");
    if (homePage) return { type: "page", pageId: "home" };
  }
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
  const saved = normalizeReturnBookmarkUrl(current.lastSessionUrl);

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
window.webTabDisplayTitle = webTabDisplayTitle;
window.planWebTabOpen = planWebTabOpen;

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

// 只接受 CSP img-src（'self' data: https: chrome-extension:）能真正加载的图标地址，
// http/file 地址渲染成 <img> 只会被策略拒绝并产生控制台报错，直接回退内置贴纸图标。
function isSafeFaviconUrl(url) {
  return /^https:\/\//i.test(url) || /^data:image\//i.test(url);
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
  refreshVisiblePageTabRails();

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

function closePageReturnMenus(exceptRail = null) {
  let closedOpenMenu = false;
  document.querySelectorAll(".page-return-bookmark").forEach((rail) => {
    if (exceptRail && rail === exceptRail) return;
    const menu = rail.querySelector(".page-return-menu");
    const action = rail.querySelector(".page-return-action");
    if (menu && !menu.hidden) {
      menu.hidden = true;
      closedOpenMenu = true;
    }
    if (action) action.setAttribute("aria-expanded", "false");
  });
  if (closedOpenMenu) reconcilePageReturnRails();
}

function isPageReturnMenuOpen() {
  return Boolean(document.querySelector(".page-return-menu:not([hidden])"));
}

// The rail only earns its space once an entry has more than one internal
// page, but it must not disappear while its menu is open (the user may have
// just closed one of two pages). Runs after a menu actually closes and only
// toggles `hidden` - no DOM rebuild on every guest click.
function reconcilePageReturnRails() {
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    const rail = viewport.querySelector(".page-return-bookmark");
    const tab = tabs.find((candidate) => candidate.id === viewport.dataset.id);
    if (!rail || !tab || rail.hidden) return;
    const entries = ensureWebPages(tab);
    const menu = rail.querySelector(".page-return-menu");
    const menuOpen = Boolean(menu && !menu.hidden);
    const visible = Boolean(tab.returnBookmarkEnabled && (entries.length > 1 || menuOpen));
    if (!visible) rail.hidden = true;
  });
}

function refreshVisiblePageTabRails() {
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    const rail = viewport.querySelector(".page-return-bookmark");
    const tab = tabs.find((candidate) => candidate.id === viewport.dataset.id);
    if (rail && tab) refreshReturnBookmarkControl(tab, rail);
  });
}

function refreshReturnBookmarkControl(tab, rail) {
  if (!rail) return;
  const historyMenu = rail.querySelector(".page-return-menu");
  const wasOpen = Boolean(historyMenu && !historyMenu.hidden);
  const entries = ensureWebPages(tab);
  // Keep the rail and its popup alive while the menu is open: closing one of
  // two pages must not make the whole control vanish mid-interaction.
  const visible = Boolean(tab.returnBookmarkEnabled && (entries.length > 1 || wasOpen));
  rail.hidden = !visible;
  const historyCount = rail.querySelector(".page-return-count");
  const action = rail.querySelector(".page-return-action");
  if (historyCount) historyCount.textContent = entries.length > 9 ? "9+" : String(entries.length);
  if (action) {
    const currentName = webTabDisplayTitle(selectedWebPage(tab));
    action.title = entries.length > 1 ? `已打开 ${entries.length} 个页面，当前：${currentName}` : currentName;
    action.setAttribute("aria-label", action.title);
  }
  if (historyMenu) {
    historyMenu.hidden = true;
    historyMenu.replaceChildren();
    if (visible && entries.length) {
      const header = document.createElement("div");
      header.className = "page-return-menu-header";
      const headerText = document.createElement("span");
      headerText.textContent = "已打开的页面";
      header.append(headerText);
      historyMenu.append(header);

      entries.forEach((entry, index) => {
        const active = entry.id === tab.activePageId;
        const item = document.createElement("div");
        item.className = `page-return-menu-item page-tab-item${active ? " active" : ""}`;
        item.dataset.pageId = entry.id;
        item.setAttribute("role", "option");
        const titleText = webTabDisplayTitle(entry);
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
        openButton.addEventListener("click", () => {
          closePageReturnMenus();
          activateWebPage(tab.id, entry.id);
        });

        const removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className = "page-return-menu-remove page-tab-close";
        removeButton.textContent = "×";
        removeButton.setAttribute("aria-label", `关闭 ${titleText}`);
        removeButton.title = "关闭这个标签";
        removeButton.addEventListener("click", (event) => {
          event.stopPropagation();
          closeWebPage(tab.id, entry.id);
        });
        item.append(openButton, removeButton);
        historyMenu.append(item);
      });
      if (wasOpen) historyMenu.hidden = false;
    }
  }
}

function rememberTabSessionUrl(tab, nextUrl) {
  const normalized = normalizeReturnBookmarkUrl(nextUrl);
  if (!normalized || tab.lastSessionUrl === normalized) return false;
  tab.lastSessionUrl = normalized;
  return true;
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
    targetUrl || tab.lastSessionUrl || tab.url || ""
  );
  if (!targetUrl) return false;

  const previous = webviewLoadRecovery.get(webview);
  if (previous?.targetUrl !== targetUrl && previous?.timer) clearTimeout(previous.timer);
  const attempt = previous?.targetUrl === targetUrl ? previous.attempt + 1 : 1;
  if (attempt > WEBVIEW_LOAD_RETRY_DELAYS_MS.length) {
    clearWebviewLoadRecovery(webview);
    if (webview === activeWebview()) {
      showToast("网页加载失败，请点击刷新重试", "error");
    }
    return false;
  }

  const state = { targetUrl, attempt, timer: null, retrying: false };
  state.timer = setTimeout(() => {
    if (webviewLoadRecovery.get(webview) !== state || !webview.isConnected) return;
    state.timer = null;
    state.retrying = true;
    webview.loadURL(targetUrl).catch(() => {});
  }, WEBVIEW_LOAD_RETRY_DELAYS_MS[attempt - 1]);
  webviewLoadRecovery.set(webview, state);
  return true;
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

function ensureWebPages(tab) {
  if (!Array.isArray(tab.pages) || !tab.pages.length) {
    tab.pages = [{ id: "home", url: tab.url, name: webTabDisplayTitle(tab), nameSource: "page" }];
  }
  if (!tab.pages.some((page) => page.id === tab.activePageId)) tab.activePageId = tab.pages[0].id;
  return tab.pages;
}

function selectedWebPage(tab) {
  return tab?.pages?.find((page) => page.id === tab.activePageId) || null;
}

function webviewForTab(tabId) {
  return document.querySelector(`.tab-viewport[data-id="${tabId}"] .tab-webview:not([hidden])`);
}

function mountWebPage(tab, page, viewport) {
  let webview = [...viewport.querySelectorAll(".tab-webview")].find((view) => view.dataset.pageId === page.id);
  if (!webview) {
    webview = createWebPageView(tab, page);
    viewport.insertBefore(webview, viewport.querySelector(".tab-extension-resizer"));
  }
  webview.hidden = page.id !== tab.activePageId;
  return webview;
}

function syncWebPageViews(tab, viewport) {
  ensureWebPages(tab);
  mountWebPage(tab, selectedWebPage(tab), viewport);
  viewport.querySelectorAll(".tab-webview").forEach((view) => {
    view.hidden = view.dataset.pageId !== tab.activePageId;
  });
}

function activateWebPage(tabId, pageId) {
  const tab = tabs.find((entry) => entry.id === tabId);
  if (!tab?.pages?.some((page) => page.id === pageId)) return;
  closePageReturnMenus();
  tab.activePageId = pageId;
  const viewport = ensureTabViewportLoaded(tabId);
  if (viewport && !viewport.dataset.webDeferred) syncWebPageViews(tab, viewport);
  saveTabs();
  activateTab(tabId === rightSplitTabId || tabId === bottomSplitTabId ? activeTabId : tabId);
}

function closeWebPage(tabId, pageId) {
  const tab = tabs.find((entry) => entry.id === tabId);
  const index = tab?.pages?.findIndex((page) => page.id === pageId) ?? -1;
  if (index < 0) return;
  const viewport = document.querySelector(`.tab-viewport[data-id="${tabId}"]`);
  const webview = [...(viewport?.querySelectorAll(".tab-webview") || [])].find((view) => view.dataset.pageId === pageId);
  if (webview) {
    if (pageFindReplaceWebview === webview) closePageFindReplacePanel();
    clearWebviewLoadRecovery(webview);
    webview.remove();
  }
  tab.pages.splice(index, 1);
  tab.pages.forEach((page) => {
    if (page.openedFrom === pageId) delete page.openedFrom;
  });
  if (tab.activePageId === pageId) tab.activePageId = tab.pages[Math.max(0, index - 1)]?.id || "";
  ensureWebPages(tab);
  if (viewport && !viewport.dataset.webDeferred) syncWebPageViews(tab, viewport);
  saveTabs();
  refreshVisiblePageTabRails();
  if (tabId === activeTabId) {
    updateTopbarForActive(tab);
    updateActiveTabInfo();
  }
}

function updateWebPageTitle(tab, page, webview, pageTitle = "") {
  const nextName = resolveWebTabName(page, pageTitle);
  let changed = page.name !== nextName;
  page.name = nextName;
  if (page.id === "home") {
    const entryName = resolveWebTabName(tab, pageTitle);
    if (entryName !== tab.name) {
      tab.name = entryName;
      tab.nameSource = "page";
      changed = true;
      renderTabs();
    }
  }
  if (changed) saveTabs();
  refreshVisiblePageTabRails();
  if (webview === activeWebview()) {
    updateTopbarForActive(tab);
    updateActiveTabInfo();
  }
}

function createPageReturnBookmark(tab) {
  const rail = document.createElement("aside");
  rail.className = "page-return-bookmark";
  rail.hidden = true;
  rail.innerHTML = `
    <button class="page-return-action" type="button" aria-label="已打开的页面" aria-haspopup="true" aria-expanded="false">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="5" width="16" height="4" rx="1.2"></rect>
        <rect x="4" y="11" width="16" height="4" rx="1.2"></rect>
        <rect x="4" y="17" width="11" height="4" rx="1.2"></rect>
      </svg>
    </button>
    <span class="page-return-count" aria-hidden="true">0</span>
    <div class="page-return-menu" role="listbox" aria-label="已打开的页面" hidden></div>
    <button class="page-return-hide" type="button" aria-label="隐藏页面标签" title="隐藏页面标签（可在标签设置里重新勾选）">×</button>
  `;
  const openReturnBookmarkMenu = () => {
    const menu = rail.querySelector(".page-return-menu");
    const action = rail.querySelector(".page-return-action");
    if (!menu || rail.hidden) return;
    const shouldOpen = menu.hidden;
    closePageReturnMenus(rail);
    menu.hidden = !shouldOpen;
    if (action) action.setAttribute("aria-expanded", String(shouldOpen));
    if (!shouldOpen) reconcilePageReturnRails();
  };
  rail.querySelector(".page-return-action").addEventListener("click", () => openReturnBookmarkMenu());
  rail.querySelector(".page-return-hide").addEventListener("click", () => {
    tab.returnBookmarkEnabled = false;
    saveTabs();
    refreshVisiblePageTabRails();
  });
  refreshReturnBookmarkControl(tab, rail);
  return rail;
}

function createWebPageView(tab, page) {
  const localAppRegistration = tab.type === "local-web" && tab.localPath
    ? window.workbench.registerLocalApp(tab.id, tab.localPath)
    : Promise.resolve(true);
  const webview = document.createElement("webview");
  webview.className = "tab-webview";
  webview.dataset.pageId = page.id;
  const initialUrl = normalizeWorkbenchWebviewUrl(page.id === "home" ? tab.url : (page.lastSessionUrl || page.url));
  let initialNavigationPending = Boolean(initialUrl);
  page.lastSessionUrl = initialUrl;
  webview.partition = sessionPartitionsByTabId.get(tab.id);
  webview.preload = new URL("./training-pro-autopilot-bridge.js", window.location.href).href;
  webview.setAttribute("allowpopups", "true");
  webview.setAttribute("webpreferences", "contextIsolation=no");

  webview.addEventListener("did-start-loading", () => {
    cancelPageFindRoleOperationForWebview(webview, "did-start-loading");
    if (webview === activeWebview()) elements.reloadButton.classList.add("loading");
  });
  webview.addEventListener("did-stop-loading", () => {
    if (!isWebviewLoadRecoveryPending(webview)) clearWebviewLoadRecovery(webview);
    if (webview === activeWebview()) {
      elements.reloadButton.classList.remove("loading");
      updateAddressFromWebview(webview);
    }
  });
  webview.addEventListener("did-fail-load", (event) => {
    scheduleWebviewLoadRecovery(page, webview, event);
  });
  const handleMainFrameNavigation = (event, inPage = false) => {
    if (event.isMainFrame === false) return;
    cancelPageFindRoleOperationForWebview(webview, inPage ? "did-navigate-in-page" : "did-navigate");
    clearWebviewLoadRecovery(webview);
    const normalizedUrl = normalizeWorkbenchWebviewUrl(event.url);
    const navigationUrl = normalizedUrl || event.url;
    if (normalizedUrl && normalizedUrl !== event.url) replaceWebviewHistoryEntry(webview, event.url, normalizedUrl);
    rememberTabSessionUrl(page, navigationUrl);
    if (page.id === "home" && !initialNavigationPending) rememberTabSessionUrl(tab, navigationUrl);
    initialNavigationPending = false;
    saveTabs();
    updateWebPageTitle(tab, page, webview, webview.getTitle?.() || "");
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
    const currentUrl = webview.getURL() || page.url || "";
    if (isRegisteredLocalAppUrl(tab, currentUrl)) {
      Promise.resolve(localAppRegistration).catch(() => false).then(() => window.workbench.getLocalAppToken(tab.id)).then((token) => {
        if (!token || !webview.isConnected || !isRegisteredLocalAppUrl(tab, webview.getURL())) return;
        webview.executeJavaScript(`window.__workbenchSessionToken = ${JSON.stringify(token)};`).catch(() => {});
      });
    }
    updateWebPageTitle(tab, page, webview, webview.getTitle?.() || "");
    if (pageFindReplaceWebview === webview) schedulePageFindReplaceInspect();
  });
  webview.addEventListener("page-title-updated", (event) => {
    updateWebPageTitle(tab, page, webview, event.title || "");
  });
  webview.addEventListener("page-favicon-updated", (event) => {
    const favicon = (event.favicons || []).find((url) => isSafeFaviconUrl(url)) || "";
    if (page.id === "home" && favicon && rememberTabFavicon(tab.id, favicon)) renderTabs();
  });

  // Attaching src while detached races Electron's guest/session setup.
  if (initialUrl) queueMicrotask(() => {
    if (webview.isConnected) webview.src = initialUrl;
  });
  return webview;
}

// Electron 的 <webview> 默认在任何 DOM 移动时都走 disconnected/connected 回调销毁并重建 guest，
// 于是分屏开合会重载页面、丢掉表单和内存状态。在元素定义前为原型注入空的 connectedMoveCallback，
// 定义时才会捕获它，此后 moveBefore() 就是保持状态的原子移动；装不上时回退为原来的 append。
function installWebviewAtomicMoveSupport() {
  if (typeof Element.prototype.moveBefore !== "function") return false;
  try {
    const define = customElements.define.bind(customElements);
    customElements.define = function (name, ctor, options) {
      if (name === "webview" && ctor?.prototype && !("connectedMoveCallback" in ctor.prototype)) {
        Object.defineProperty(ctor.prototype, "connectedMoveCallback", {
          value() {},
          configurable: true,
          writable: true
        });
      }
      return define(name, ctor, options);
    };
    return true;
  } catch (error) {
    console.warn("启用 Webview 状态保持移动失败:", error);
    return false;
  }
}

function supportsWebviewAtomicMove() {
  if (typeof Element.prototype.moveBefore !== "function") return false;
  const ctor = customElements.get?.("webview");
  return Boolean(ctor && typeof ctor.prototype?.connectedMoveCallback === "function");
}

function moveViewportTo(container, viewport) {
  if (viewport.parentElement === container) return;
  if (viewport.parentElement && supportsWebviewAtomicMove()) {
    container.moveBefore(viewport, null);
    return;
  }
  container.append(viewport);
}

installWebviewAtomicMoveSupport();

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
    ensureWebPages(tab);
    const returnBookmark = createPageReturnBookmark(tab);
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

    viewport.append(returnBookmark, resizer, extPanel);
    syncWebPageViews(tab, viewport);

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

      // 句柄必须捕获：cleanup 若落在这 100ms 内，removeEventListener 会先于
      // addEventListener 执行，随后定时器仍触发并注册一个永远无人移除的
      // resize 监听器（闭包持有已脱离文档的 canvas），反复开关白板会持续累积。
      const whiteboardResizeTimer = setTimeout(() => {
        if (!viewport.isConnected) return;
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
        clearTimeout(whiteboardResizeTimer);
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
  return webviewForTab(activeTabId);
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

function formatTokenboxCost(value, currency = "USD") {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const number = Number(raw);
  const prefix = currency === "USD" ? "$" : `${currency} `;
  return Number.isFinite(number) ? `${prefix}${number.toFixed(4)}` : raw;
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

const TOKENBOX_PROVIDER_LABELS = { codex: "Codex", claude_code: "Claude Code", grok: "Grok", hermes: "Hermes" };
const TOKENBOX_CHART_SEGMENTS = 8;
const TOKENBOX_DONUT_RADIUS = 78;

function tokenboxProviderKey(provider) {
  const value = String(provider ?? "").trim().toLowerCase().replaceAll(" ", "_");
  if (["codex", "claude_code", "claude", "grok", "hermes"].includes(value)) {
    return value === "claude" ? "claude_code" : value;
  }
  return "unknown";
}

function tokenboxProviderLabel(provider) {
  return TOKENBOX_PROVIDER_LABELS[tokenboxProviderKey(provider)] || (provider || "未知来源");
}

function tokenboxProviderBadge(provider) {
  const key = tokenboxProviderKey(provider);
  return `<span class="tokenbox-source" data-provider="${key}">${escapeHtml(tokenboxProviderLabel(provider))}</span>`;
}

function tokenboxChartColor(index, other = false) {
  return other ? "var(--chart-other)" : `var(--chart-${(index % TOKENBOX_CHART_SEGMENTS) + 1})`;
}

function hideTokenboxDonutTip() {
  if (elements.tokenboxDonutTip) elements.tokenboxDonutTip.hidden = true;
}

function showTokenboxDonutTip(index, event) {
  const tip = elements.tokenboxDonutTip;
  const body = elements.tokenboxDonutBody;
  const row = activeTokenboxDonut.segments[index];
  if (!tip || !body || !row) return;
  const share = activeTokenboxDonut.total ? Math.round((row.tokens / activeTokenboxDonut.total) * 1000) / 10 : 0;
  const cost = row.other ? "" : `<span>官方估算 ${escapeHtml(formatTokenboxCost(row.cost))}</span>`;
  tip.innerHTML = `<strong>${escapeHtml(row.model)}</strong><span>${formatTokenboxNumber(row.tokens)} Token · 占比 ${share}%</span><span>请求 ${formatTokenboxNumber(row.requests)}</span>${cost}`;
  tip.hidden = false;
  const rect = body.getBoundingClientRect();
  const left = Math.min(Math.max(event.clientX - rect.left + 16, 8), Math.max(8, rect.width - tip.offsetWidth - 8));
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(event.clientY - rect.top - 12, 8)}px`;
}

function renderTokenboxDonut(models) {
  const svg = elements.tokenboxDonut;
  const legend = elements.tokenboxDonutLegend;
  const totalElement = elements.tokenboxDonutTotal;
  hideTokenboxDonutTip();
  const rows = (Array.isArray(models) ? models : [])
    .map((row) => ({
      model: row.model || "未知模型",
      tokens: Number(tokenboxTotalTokens(row)) || 0,
      requests: Number(row.requests) || 0,
      cost: row.official_cost
    }))
    .filter((row) => row.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
  const segments = rows.slice(0, TOKENBOX_CHART_SEGMENTS);
  const rest = rows.slice(TOKENBOX_CHART_SEGMENTS);
  if (rest.length) {
    segments.push({
      model: `其他 ${rest.length} 个模型`,
      tokens: rest.reduce((sum, row) => sum + row.tokens, 0),
      requests: rest.reduce((sum, row) => sum + row.requests, 0),
      cost: null,
      other: true
    });
  }
  const total = segments.reduce((sum, row) => sum + row.tokens, 0);
  activeTokenboxDonut = { segments, total };
  if (totalElement) totalElement.textContent = formatTokenboxNumber(total);
  if (svg) {
    const circumference = 2 * Math.PI * TOKENBOX_DONUT_RADIUS;
    let offset = 0;
    const arcs = segments.map((row, index) => {
      const share = total ? row.tokens / total : 0;
      const length = share * circumference;
      const dash = `stroke-dasharray: ${length.toFixed(3)} ${(circumference - length).toFixed(3)}; stroke-dashoffset: ${(-offset).toFixed(3)}`;
      offset += length;
      const title = `${row.model}: ${formatTokenboxNumber(row.tokens)} Token (${Math.round(share * 1000) / 10}%)`;
      return `<circle class="tokenbox-donut-segment" data-tokenbox-segment="${index}" cx="110" cy="110" r="${TOKENBOX_DONUT_RADIUS}" style="stroke: ${tokenboxChartColor(index, row.other)}; ${dash}"><title>${escapeHtml(title)}</title></circle>`;
    });
    svg.innerHTML = `<circle class="tokenbox-donut-track" cx="110" cy="110" r="${TOKENBOX_DONUT_RADIUS}"></circle><g transform="rotate(-90 110 110)">${arcs.join("")}</g>`;
  }
  if (legend) {
    legend.innerHTML = segments.length
      ? segments.map((row, index) => {
        const share = total ? Math.round((row.tokens / total) * 1000) / 10 : 0;
        return `<li class="tokenbox-donut-legend-item" data-tokenbox-segment="${index}">
          <span class="tokenbox-donut-dot" style="background: ${tokenboxChartColor(index, row.other)}"></span>
          <span class="tokenbox-donut-legend-name" title="${escapeHtml(row.model)}">${escapeHtml(row.model)}</span>
          <span class="tokenbox-donut-legend-value">${formatTokenboxNumber(row.tokens)}<small>${share}%</small></span>
        </li>`;
      }).join("")
      : '<li class="tokenbox-donut-empty">当前筛选范围暂无用量</li>';
  }
}

function setTokenboxMenuOpen(open) {
  const menu = elements.tokenboxMaintenanceMenu;
  const button = elements.tokenboxMaintenance;
  if (!menu || !button) return;
  menu.hidden = !open;
  button.setAttribute("aria-expanded", String(Boolean(open)));
}

function closeTokenboxEvidenceDialog() {
  const dialog = elements.tokenboxEvidenceDialog;
  if (dialog?.open) dialog.close();
}

function closeTokenboxOverlays() {
  setTokenboxMenuOpen(false);
  closeTokenboxEvidenceDialog();
}

function setTokenboxStatus(message, state = "") {
  if (!elements.tokenboxStatus) return;
  elements.tokenboxStatus.textContent = message;
  if (state) elements.tokenboxStatus.dataset.state = state;
  else delete elements.tokenboxStatus.dataset.state;
}

function clearTokenboxTables() {
  renderTokenboxDonut([]);
  [elements.tokenboxTotalTokens, elements.tokenboxOfficialCost, elements.tokenboxActualCost, elements.tokenboxRequests, elements.tokenboxModelCount, elements.tokenboxBillableInput, elements.tokenboxUnpricedCount, elements.tokenboxDonutTotal]
    .forEach((element) => { if (element) element.textContent = "—"; });
  if (elements.tokenboxWarningList) elements.tokenboxWarningList.replaceChildren();
  if (elements.tokenboxModelsBody) elements.tokenboxModelsBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="5">暂无数据</td></tr>';
  if (elements.tokenboxDailyBody) elements.tokenboxDailyBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="5">暂无数据</td></tr>';
  closeTokenboxEvidenceDialog();
  if (elements.tokenboxEvidenceBody) elements.tokenboxEvidenceBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="7">点击模型行查看证据</td></tr>';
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
  renderTokenboxDonut(models);
  if (elements.tokenboxModelsBody) {
    elements.tokenboxModelsBody.innerHTML = models.length
      ? models.map((row) => {
        const aliases = Array.isArray(row.raw_aliases) ? row.raw_aliases : [];
        const actual = row.actual_cost ? `<br><small>实际 ${escapeHtml(formatTokenboxCost(row.actual_cost))}</small>` : "";
        const provider = tokenboxProviderKey(row.provider);
        return `<tr>
          <td title="${escapeHtml(aliases.join(", "))}"><button class="tokenbox-model-link" type="button" data-tokenbox-model="${escapeHtml(row.model || "")}" data-tokenbox-provider="${provider === "unknown" ? "" : provider}">${escapeHtml(row.model || "未知模型")}</button></td>
          <td>${tokenboxProviderBadge(row.provider)}</td>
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
  const dialog = elements.tokenboxEvidenceDialog;
  if (dialog && !dialog.open) dialog.showModal();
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
    renderTokenboxEvidence([]);
  }
}

function renderTokenboxAudit(audit) {
  if (!audit) {
    setTokenboxInlineStatus(elements.tokenboxAuditStatus, "尚未审计");
    return;
  }
  const status = audit.status || "—";
  const line = [
    `审计结果：${status}`,
    `源事件 ${formatTokenboxNumber(audit.source_unique_events)} / 账本事件 ${formatTokenboxNumber(audit.database_events)}`,
    `缺失 ${formatTokenboxNumber(audit.missing_event_ids)} · 多余 ${formatTokenboxNumber(audit.extra_event_ids)} · 字段差异 ${formatTokenboxNumber(audit.field_mismatches)}`,
    `源合计 ${formatTokenboxNumber(audit.source_totals?.total_tokens)} / 账本合计 ${formatTokenboxNumber(audit.database_totals?.total_tokens)}`,
    `待处理字节 ${formatTokenboxNumber(audit.pending_bytes)} · 不稳定文件 ${formatTokenboxNumber(audit.unstable_files)}`
  ].join(" · ");
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, line, status === "PASS" ? "success" : "warning");
}

async function runTokenboxAudit() {
  if (tokenboxOperationLoading) return;
  tokenboxOperationLoading = true;
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, "正在从源日志重新读取并核对账本…", "loading");
  try {
    const result = await window.workbench.getTokenboxAudit(tokenboxFilter());
    if (!result?.success) throw new Error(result?.error || "TokenBox 审计失败");
    renderTokenboxAudit(result.audit);
  } catch (error) {
    setTokenboxInlineStatus(elements.tokenboxAuditStatus, error?.message || String(error), "error");
  } finally {
    tokenboxOperationLoading = false;
  }
}

async function backupTokenboxDatabase() {
  const result = await window.workbench.backupTokenboxDatabase();
  if (!result?.success) throw new Error(result?.error || "TokenBox 账本备份失败");
  setTokenboxInlineStatus(elements.tokenboxAuditStatus, `已创建账本备份：${result.backup_path || "已完成"}`, "success");
}

async function rebuildTokenboxLedger() {
  if (tokenboxOperationLoading) return;
  if (!window.confirm("将先备份账本，再从本机 Codex / Claude Code 日志重建派生账本。继续吗？")) return;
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
    elements.tokenboxActualCost.textContent = formatTokenboxCost(summary.relay_actual_cost, summary.cost_currency);
  }
  if (!elements.tokenboxReconciliationBody) return;
  const rows = Array.isArray(summary?.rows) ? summary.rows : [];
  elements.tokenboxReconciliationBody.innerHTML = rows.length
    ? rows.slice(0, 100).map((row) => `<tr>
        <td>${escapeHtml(row.date || "—")}</td>
        <td>${escapeHtml(row.model || "未知模型")}</td>
        <td>${tokenboxProviderBadge(row.provider)}</td>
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
      throw new Error("Token 统计服务不可用，请重启工作台后重试");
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

// ===== 作业批阅（原生视图）=====
// 交互与渲染逻辑移植自 integrations/homework-variance/web/static/index.html 的内联脚本（源页面已随 Step 4 T5 退役删除）。
// 与源页面的差异只在传输层：页面内直连 fetch 与令牌全部退役 → window.workbench IPC（令牌只存在于主进程）；
// 答卷文件经原生对话框选择（pickHomeworkVarianceFiles，返回路径数组），下载走主进程保存对话框；
// 动态文本统一经 escapeHtml 转义。varCall：preload 代理统一返回 {success, data|error}，失败抛错、成功取 data。
async function varCall(promise) {
  const result = await promise;
  if (!result || result.success !== true) throw new Error((result && result.error) || "批阅请求失败");
  return result.data;
}

const HOMEWORK_VARIANCE_SVG_FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5"/></svg>';
const HOMEWORK_VARIANCE_SVG_CHECK = '<svg class="hv-check" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="9"/><path d="M6.5 10.5l2.3 2.3L13.5 8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function homeworkVarianceToast(message) {
  const el = elements.hvToast;
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(homeworkVarianceToast.timer);
  homeworkVarianceToast.timer = setTimeout(() => el.classList.remove("show"), 2800);
}

function homeworkVarianceAppendLog(line) {
  const el = elements.hvLog;
  if (!el) return;
  const base = el.textContent === "// 运行日志" ? "" : `${el.textContent}\n`;
  el.textContent = `${base}${line}`;
  el.scrollTop = el.scrollHeight;
}

function formatScore(value) {
  if (value == null || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(2) : escapeHtml(value);
}

function mean(arr) {
  const v = arr.filter((x) => typeof x === "number");
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

// 总体方差（÷n），与后端 pvariance 口径一致
function pvariance(arr) {
  const v = arr.filter((x) => typeof x === "number" && !Number.isNaN(x));
  if (!v.length) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length;
}

function varBadge(v) {
  if (v == null) return '<span class="hv-var-chip">—</span>';
  const cls = v < 1 ? "lo" : v < 5 ? "mid" : "hi";
  return `<span class="hv-var-chip ${cls}">${v.toFixed(2)}</span>`;
}

function homeworkVarianceClearScoreDetailState() {
  homeworkVarianceExpanded.clear();
  homeworkVarianceDetailCache.clear();
  homeworkVarianceDetailLoading.clear();
}

function renderScoreBreakdown(detail) {
  const parts = Array.isArray(detail && detail.parts) ? detail.parts : [];
  const expected = Number(detail && detail.expected_runs) || 0;
  const modeLabel = detail && detail.score_mode === "dimension" ? "维度评分" : detail && detail.score_mode === "question_item" ? "逐项评分" : "平台仅返回总分";
  const warningList = Array.isArray(detail && detail.warnings) ? detail.warnings.filter(Boolean) : [];
  const roundCount = Math.max(expected, ...parts.map((part) => Array.isArray(part.scores) ? part.scores.length : 0), 0);
  const roundHeaders = Array.from({ length: roundCount }, (_, index) => `<th>第${index + 1}次</th>`).join("");
  const rows = parts.map((part) => {
    const scores = Array.isArray(part.scores) ? part.scores : [];
    const cells = Array.from({ length: roundCount }, (_, index) => `<td class="hv-mono">${formatScore(scores[index])}</td>`).join("");
    const valid = Number(part.valid_runs) || scores.filter((score) => score != null).length;
    const coverage = roundCount ? `${valid}/${roundCount}` : `${valid}/0`;
    return `<tr>
      <td title="${escapeHtml(part.name || "评分项")}">${escapeHtml(part.name || "评分项")}</td>
      <td>${formatScore(part.max_score)}</td>
      ${cells}
      <td><b>${formatScore(part.mean)}</b></td>
      <td>${varBadge(part.variance == null ? null : Number(part.variance))}</td>
      <td class="hv-coverage">${coverage}</td>
    </tr>`;
  }).join("");
  const warning = warningList.length ? `<div class="hv-score-detail-warning">${escapeHtml(warningList.join("；"))}</div>` : "";
  const summary = `${modeLabel} · 有效总分 ${Number(detail && detail.valid_runs) || 0}/${expected || "—"}`;
  if (!parts.length) {
    return `<div class="hv-score-detail"><div class="hv-score-detail-head"><strong>${summary}</strong></div>${warning}<div class="hv-score-detail-empty">平台本轮未返回可识别的分项得分，评分表仅能保留总分。</div></div>`;
  }
  return `<div class="hv-score-detail">
    <div class="hv-score-detail-head"><strong>${summary}</strong><span class="hv-score-detail-meta">满分 ${formatScore(detail && detail.full_mark)} · 分项 ${parts.length} 项</span></div>
    ${warning}
    <div class="hv-score-detail-table-scroll"><table class="hv-score-breakdown">
      <thead><tr><th>评分项 / 评价维度</th><th>满分</th>${roundHeaders}<th>均值</th><th>方差</th><th>覆盖</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
}

async function homeworkVarianceFetchScoreBreakdown(fileIndex) {
  if (!homeworkVarianceCurrentJobId || homeworkVarianceDetailLoading.has(fileIndex) || homeworkVarianceDetailCache.has(fileIndex)) return;
  const jobId = homeworkVarianceCurrentJobId;
  homeworkVarianceDetailLoading.add(fileIndex);
  try {
    const detail = await varCall(window.workbench.getHomeworkVarianceBreakdown({ jobId, fileIndex }));
    homeworkVarianceDetailCache.set(fileIndex, detail);
  } catch (error) {
    homeworkVarianceDetailCache.set(fileIndex, { parts: [], warnings: [error?.message || "分项得分加载失败"] });
  } finally {
    homeworkVarianceDetailLoading.delete(fileIndex);
    if (homeworkVarianceCurrentJobId === jobId) void refreshHomeworkVarianceJob();
  }
}

// 自动解析：URL + JWT + Cookie → instance/agent/course/user_nid（源页面语义：失败静默）
async function homeworkVarianceAutoParse() {
  const url = elements.hvUrl.value.trim();
  const jwt = elements.hvJwt.value.trim();
  const cookie = elements.hvCookie.value.trim();
  if (!url && !jwt && !cookie) {
    elements.hvParsed.classList.remove("show");
    return;
  }
  try {
    const data = await varCall(window.workbench.parseHomeworkVarianceUrl({ url, jwt, cookie }));
    if (data.instance_nid) elements.hvInstanceNid.value = data.instance_nid;
    if (data.agent_id) elements.hvAgentId.value = data.agent_id;
    if (data.course_id) elements.hvCourseId.value = data.course_id;
    if (data.user_nid) elements.hvUserNid.value = data.user_nid;
    const src = data.user_nid_source ? ` ← ${data.user_nid_source}` : "";
    elements.hvParsed.innerHTML =
      HOMEWORK_VARIANCE_SVG_CHECK +
      `<div class="hv-kv">自动解析成功 · instance=<b>${escapeHtml(data.instance_nid || "—")}</b> agent=<b>${escapeHtml(data.agent_id || "—")}</b><br/>` +
      `course=<b>${escapeHtml(data.course_id || "—")}</b> user_nid=<b>${escapeHtml(data.user_nid || "—")}</b>${escapeHtml(src)}</div>`;
    elements.hvParsed.classList.add("show");
  } catch (error) {
    /* 解析失败保持静默，由创建任务时的校验兜底（与源页面一致） */
  }
}

let homeworkVarianceParseTimer = null;
function homeworkVarianceScheduleParse() {
  clearTimeout(homeworkVarianceParseTimer);
  homeworkVarianceParseTimer = setTimeout(() => void homeworkVarianceAutoParse(), 350);
}

function homeworkVarianceBaseName(filePath) {
  const parts = String(filePath).split(/[\\/]/);
  return parts[parts.length - 1] || String(filePath);
}

// 答卷文件扩展名白名单，与主进程 homework-variance:pick-files 对话框的 filters 一致
// （main.js 的 showOpenDialog），拖入链路必须做同等校验，否则等于绕过对话框过滤。
const HOMEWORK_VARIANCE_ALLOWED_EXTENSIONS = new Set([
  ".doc", ".docx", ".pdf", ".ppt", ".pptx", ".txt", ".png", ".jpg", ".jpeg"
]);

function homeworkVarianceIsAllowedFile(filePath) {
  const match = /\.[^.\/]+$/.exec(String(filePath || ""));
  return Boolean(match) && HOMEWORK_VARIANCE_ALLOWED_EXTENSIONS.has(match[0].toLowerCase());
}

// 处理拖入的文件：取本地绝对路径，按白名单筛选后并入待批阅列表。
// 拿不到路径的（如浏览器内存文件、目录）与扩展名不合规的都要给出明确提示，
// 不能静默丢弃，否则用户以为拖成功了。
function homeworkVarianceHandleDroppedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const accepted = [];
  const rejectedByType = [];
  let unresolvedCount = 0;
  for (const file of files) {
    const filePath = window.workbench.getDroppedFilePath(file);
    if (!filePath) {
      unresolvedCount += 1;
      continue;
    }
    if (!homeworkVarianceIsAllowedFile(filePath)) {
      rejectedByType.push(homeworkVarianceBaseName(filePath));
      continue;
    }
    accepted.push(filePath);
  }
  if (accepted.length) homeworkVarianceAddFiles(accepted);
  const notes = [];
  if (accepted.length) notes.push(`已添加 ${accepted.length} 份答卷`);
  if (rejectedByType.length) notes.push(`已跳过不支持的格式：${rejectedByType.slice(0, 3).join("、")}${rejectedByType.length > 3 ? " 等" : ""}`);
  if (unresolvedCount) notes.push(`${unresolvedCount} 项无法识别为本地文件，请改用点击选择`);
  if (notes.length) homeworkVarianceToast(notes.join("；"));
}

function homeworkVarianceAddFiles(paths) {
  for (const filePath of paths) homeworkVarianceSelectedFiles.push({ path: filePath });
  homeworkVarianceRenderFiles();
}

function homeworkVarianceRenderFiles() {
  const box = elements.hvFileList;
  if (!box) return;
  if (!homeworkVarianceSelectedFiles.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = homeworkVarianceSelectedFiles
    .map((file, index) => `
    <div class="hv-file-chip" title="${escapeHtml(file.path)}">
      ${HOMEWORK_VARIANCE_SVG_FILE}
      <span class="hv-file-name">${escapeHtml(homeworkVarianceBaseName(file.path))}</span>
      <button type="button" data-i="${index}" title="移除">×</button>
    </div>`)
    .join("");
  box.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      homeworkVarianceSelectedFiles.splice(Number(button.dataset.i), 1);
      homeworkVarianceRenderFiles();
    });
  });
}

async function homeworkVariancePickFiles() {
  try {
    const picked = await window.workbench.pickHomeworkVarianceFiles();
    if (!picked || picked.canceled) return;
    homeworkVarianceAddFiles(picked.paths || []);
  } catch (error) {
    homeworkVarianceToast(`选择文件失败：${error?.message || error}`);
  }
}

function homeworkVarianceRenderStatusPill(status) {
  const el = elements.hvStatusPill;
  if (!el) return;
  el.className = "hv-pill hv-idle";
  const map = {
    created: ["hv-idle", "created"],
    running: ["hv-run", "running"],
    done: ["hv-ok", "done"],
    error: ["hv-err", "error"],
    cancelled: ["hv-cancel", "cancelled"]
  };
  const [cls, text] = map[status] || ["hv-idle", status || "idle"];
  el.classList.add(cls);
  el.textContent = text;
}

function renderVarianceScoreTable(jobs, meta) {
  const body = elements.hvScoreBody;
  const roundCount = Math.max(Number(meta.times) || 0, ...jobs.map((job) => (job.scores || []).length), 1);
  elements.hvScoreHead.innerHTML = [
    "<th>答卷</th>",
    ...Array.from({ length: roundCount }, (_, index) => `<th>第${index + 1}次</th>`),
    "<th>均值</th><th>方差</th><th>操作</th>"
  ].join("");
  const pendingDetails = [];
  if (jobs.length) {
    body.innerHTML = jobs.map((job) => {
      const scores = Array.isArray(job.scores) ? job.scores : [];
      const nums = scores.filter((x) => x != null && Number.isFinite(Number(x))).map(Number);
      const m = mean(nums);
      const v = pvariance(nums);
      const fileIndex = job.file_index;
      const expanded = homeworkVarianceExpanded.has(fileIndex);
      const detail = homeworkVarianceDetailCache.get(fileIndex);
      const scoreCells = Array.from({ length: roundCount }, (_, index) => {
        const value = index < scores.length ? scores[index] : null;
        return `<td class="hv-mono">${index < scores.length ? formatScore(value) : "…"}</td>`;
      }).join("");
      const detailLabel = expanded ? "收起" : job.breakdown_count ? `展开分项 · ${job.breakdown_count}` : "展开分项";
      const reportReady = job.report_available === true;
      const reportTitle = reportReady
        ? job.report_status === "error" ? "上次生成失败，点击可重试" : "下载该答卷的一份批阅报告"
        : job.report_reason || (job.report_status === "pending" ? "批阅完成后可下载" : "平台未返回可识别的批阅报告");
      const assignmentName = job.filename || job.level || `答卷 ${fileIndex + 1}`;
      const reportAriaLabel = `下载 ${assignmentName} 的批阅报告。${reportTitle}`;
      let html = `<tr>
        <td title="${escapeHtml(job.level || job.filename || "—")}"><b>${escapeHtml(job.level || job.filename || "—")}</b></td>
        ${scoreCells}
        <td><b>${m == null ? "—" : m.toFixed(2)}</b></td>
        <td>${varBadge(v)}</td>
        <td><div class="hv-score-actions">
          <button class="hv-score-expand" type="button" data-score-detail="${fileIndex}" aria-expanded="${expanded}">${detailLabel}</button>
          <button class="hv-report-download" type="button" data-grading-report="${fileIndex}" aria-label="${escapeHtml(reportAriaLabel)}" title="${escapeHtml(reportTitle)}" ${reportReady ? "" : "disabled"}>下载报告</button>
        </div></td>
      </tr>`;
      if (expanded) {
        const panel = detail
          ? renderScoreBreakdown(detail)
          : '<div class="hv-score-detail"><div class="hv-score-detail-empty">正在加载分项得分…</div></div>';
        html += `<tr class="hv-score-detail-row"><td colspan="${roundCount + 4}">${panel}</td></tr>`;
        if (!detail && !homeworkVarianceDetailLoading.has(fileIndex)) pendingDetails.push(fileIndex);
      }
      return html;
    }).join("");
  } else {
    body.innerHTML = `<tr><td colspan="${roundCount + 4}" class="hv-empty">批阅结果会显示在这里</td></tr>`;
  }
  pendingDetails.forEach((fileIndex) => void homeworkVarianceFetchScoreBreakdown(fileIndex));
}

// 状态 + 进度 + 评分表 + 日志/按钮的伞函数（源页面 refreshJob 的渲染半段）
function renderHomeworkVarianceResult(jobData) {
  const meta = jobData.meta || {};
  elements.hvStJob.textContent = homeworkVarianceCurrentJobId;
  elements.hvStMsg.textContent = jobData.message || meta.status || "—";
  elements.hvStInst.textContent = meta.instance_nid || "—";
  homeworkVarianceRenderStatusPill(jobData.status);

  const progress = jobData.progress || {};
  const num = progress.progress_num || 0;
  const den = progress.progress_den || 0;
  const pct = den ? Math.round((num / den) * 100) : jobData.status === "done" ? 100 : 0;
  elements.hvBar.style.width = pct + "%";
  elements.hvBarLabel.textContent = pct + "%";
  elements.hvBarDetail.textContent = progress.progress || `${num} / ${den} runs`;
  elements.hvStProgress.textContent = progress.progress || (jobData.status === "done" ? "完成" : "—");

  const sourceJobs = progress.jobs || jobData.summary || [];
  const jobs = sourceJobs.map((job, index) => {
    const item = job && typeof job === "object" ? job : {};
    return { ...item, file_index: Number.isInteger(item.file_index) ? item.file_index : index };
  });
  renderVarianceScoreTable(jobs, meta);

  const logs = jobData.logs || [];
  if (logs.length) elements.hvLog.textContent = logs.join("\n---\n");

  elements.hvBtnStart.disabled = !(jobData.status === "created" || jobData.status === "error" || jobData.status === "cancelled");
  elements.hvBtnCancel.disabled = jobData.status !== "running";
  elements.hvBtnExcel.disabled = !(jobData.excel || jobData.status === "done");

  if (jobData.status === "done" || jobData.status === "error" || jobData.status === "cancelled") {
    homeworkVarianceStopPolling();
    void loadHomeworkVarianceHistory();
  }
}

async function refreshHomeworkVarianceJob() {
  if (!homeworkVarianceCurrentJobId) return;
  const jobId = homeworkVarianceCurrentJobId;
  try {
    const jobData = await varCall(window.workbench.getHomeworkVarianceJob(jobId));
    if (homeworkVarianceCurrentJobId !== jobId) return; /* 迟到响应：所属任务已被切换，丢弃（不渲染、不停轮询、不写详情缓存） */
    renderHomeworkVarianceResult(jobData);
  } catch (error) {
    /* 瞬时失败不打断轮询，与源页面一致 */
  }
}

function homeworkVarianceStartPolling() {
  homeworkVarianceStopPolling();
  homeworkVariancePollTimer = setInterval(() => void refreshHomeworkVarianceJob(), 2500);
  void refreshHomeworkVarianceJob();
}

function homeworkVarianceStopPolling() {
  if (homeworkVariancePollTimer) clearInterval(homeworkVariancePollTimer);
  homeworkVariancePollTimer = null;
}

function homeworkVarianceResetStatusPanel() {
  elements.hvStJob.textContent = "—";
  elements.hvStProgress.textContent = "—";
  elements.hvStMsg.textContent = "等待创建任务";
  elements.hvStInst.textContent = "—";
  elements.hvBar.style.width = "0%";
  elements.hvBarLabel.textContent = "0%";
  elements.hvBarDetail.textContent = "0 / 0 runs";
  homeworkVarianceClearScoreDetailState();
  elements.hvScoreHead.innerHTML = '<th>答卷</th><th>第1次</th><th>均值</th><th>方差</th><th>操作</th>';
  elements.hvScoreBody.innerHTML = '<tr><td colspan="5" class="hv-empty">批阅结果会显示在这里</td></tr>';
  elements.hvLog.textContent = "// 运行日志";
  homeworkVarianceRenderStatusPill(null);
  elements.hvBtnStart.disabled = true;
  elements.hvBtnCancel.disabled = true;
  elements.hvBtnExcel.disabled = true;
}

async function homeworkVarianceStartJob() {
  if (!homeworkVarianceCurrentJobId) return;
  try {
    await varCall(window.workbench.startHomeworkVarianceJob(homeworkVarianceCurrentJobId));
  } catch (error) {
    homeworkVarianceToast(error?.message || "启动失败");
    return;
  }
  homeworkVarianceToast("批阅已启动");
  homeworkVarianceStartPolling();
}

async function homeworkVarianceCancelJob() {
  if (!homeworkVarianceCurrentJobId) return;
  try {
    await varCall(window.workbench.cancelHomeworkVarianceJob(homeworkVarianceCurrentJobId));
  } catch (error) {
    homeworkVarianceToast(error?.message || "取消失败");
    return;
  }
  homeworkVarianceToast("已发送取消");
  void refreshHomeworkVarianceJob();
}

async function homeworkVarianceCreateJob(autoStart) {
  if (!homeworkVarianceSelectedFiles.length) {
    homeworkVarianceToast("请先选择答卷文件");
    return;
  }
  if (!elements.hvUrl.value.trim()) {
    homeworkVarianceToast("请粘贴作业页 URL");
    return;
  }
  if (!elements.hvJwt.value.trim() && !elements.hvCookie.value.trim()) {
    homeworkVarianceToast("请填写 JWT 或 Cookie");
    return;
  }
  if (elements.hvUseRubric.checked && !elements.hvAnalysisId.value.trim()) {
    homeworkVarianceToast("请先分析并确认评分标准，或取消“带入评分标准”");
    return;
  }
  // 提交前再解析一次，确保 user_nid 最新
  await homeworkVarianceAutoParse();

  const payload = {
    title: elements.hvTitle.value.trim(),
    url: elements.hvUrl.value.trim(),
    instance_nid: elements.hvInstanceNid.value.trim(),
    agent_id: elements.hvAgentId.value.trim(),
    course_id: elements.hvCourseId.value.trim(),
    user_nid: elements.hvUserNid.value.trim(),
    jwt: elements.hvJwt.value.trim(),
    cookie: elements.hvCookie.value.trim(),
    times: elements.hvTimes.value || "3",
    poll_interval: elements.hvPollInterval.value || "3",
    fix_empty_answers: elements.hvFixEmpty.checked ? "true" : "false",
    bust_cache: elements.hvBustCache.checked ? "true" : "false",
    files: homeworkVarianceSelectedFiles.map((file) => file.path)
  };
  if (elements.hvUseRubric.checked) payload.analysis_id = elements.hvAnalysisId.value.trim();

  elements.hvBtnCreate.disabled = true;
  elements.hvBtnCreateOnly.disabled = true;
  try {
    const created = await varCall(window.workbench.createHomeworkVarianceJob(payload));
    if (homeworkVarianceCurrentJobId !== created.job_id) homeworkVarianceClearScoreDetailState();
    homeworkVarianceCurrentJobId = created.job_id;
    const uid = (created.meta && created.meta.user_nid) || "";
    const src = (created.meta && created.meta.user_nid_source) || "";
    homeworkVarianceToast("任务已创建" + (uid ? ` · user=${uid}` : "") + (src ? ` (${src})` : ""));
    await refreshHomeworkVarianceJob();
    if (autoStart) await homeworkVarianceStartJob();
    await loadHomeworkVarianceHistory();
  } catch (error) {
    homeworkVarianceToast("创建失败：" + (error?.message || "未知错误"));
  } finally {
    elements.hvBtnCreate.disabled = false;
    elements.hvBtnCreateOnly.disabled = false;
  }
}

async function homeworkVarianceDeleteJob(jobId, event) {
  event.stopPropagation();
  if (!window.confirm(`删除任务 ${jobId}？该操作不可恢复。`)) return;
  try {
    await varCall(window.workbench.deleteHomeworkVarianceJob(jobId));
    if (homeworkVarianceCurrentJobId === jobId) {
      homeworkVarianceCurrentJobId = "";
      homeworkVarianceStopPolling();
      homeworkVarianceResetStatusPanel();
    }
    homeworkVarianceToast("已删除");
    void loadHomeworkVarianceHistory();
  } catch (error) {
    homeworkVarianceToast("删除失败：" + (error?.message || "未知错误"));
  }
}

async function loadHomeworkVarianceHistory() {
  try {
    const data = await varCall(window.workbench.listHomeworkVarianceJobs());
    const list = data.jobs || [];
    const box = elements.hvHistoryList;
    elements.hvHistoryCount.textContent = `${list.length} 条 · 最多 50`;
    if (!list.length) {
      box.innerHTML = '<div class="hv-empty">暂无任务</div>';
      return;
    }
    box.innerHTML = list.map((job) => `
      <div class="hv-hist-item ${job.job_id === homeworkVarianceCurrentJobId ? "active" : ""}" data-id="${escapeHtml(job.job_id)}">
        <div>
          <div class="hv-hist-title">${escapeHtml(job.title || job.job_id)}</div>
          <div class="hv-hist-meta">${escapeHtml(job.job_id)} · ${(job.files || []).length} files × ${job.times || "?"}${job.rubric_type ? ` · ${escapeHtml(job.rubric_type)}` : ""} · ${escapeHtml(job.created_at || "")}</div>
        </div>
        <span class="hv-pill ${job.status === "done" ? "hv-ok" : job.status === "running" ? "hv-run" : job.status === "error" ? "hv-err" : job.status === "cancelled" ? "hv-cancel" : "hv-idle"}">${escapeHtml(job.status || "")}</span>
        <button class="hv-hist-del" data-del="${escapeHtml(job.job_id)}" title="删除" aria-label="删除历史任务 ${escapeHtml(job.title || job.job_id)}">×</button>
      </div>`).join("");
    box.querySelectorAll(".hv-hist-item").forEach((el) => {
      el.addEventListener("click", () => {
        if (homeworkVarianceCurrentJobId !== el.dataset.id) homeworkVarianceClearScoreDetailState();
        homeworkVarianceCurrentJobId = el.dataset.id;
        homeworkVarianceStartPolling();
      });
    });
    box.querySelectorAll(".hv-hist-del").forEach((button) => {
      button.addEventListener("click", (event) => { void homeworkVarianceDeleteJob(button.dataset.del, event); });
    });
  } catch (error) {
    /* 历史列表拉取失败保持现状，与源页面一致 */
  }
}

async function homeworkVarianceDownloadReport(fileIndex, button) {
  const jobId = homeworkVarianceCurrentJobId;
  const requestKey = `${jobId}:${fileIndex}`;
  if (!jobId || !Number.isInteger(fileIndex) || homeworkVarianceReportDownloadsInFlight.has(requestKey)) return;
  homeworkVarianceReportDownloadsInFlight.add(requestKey);
  button.disabled = true;
  button.textContent = "准备中…";
  try {
    const saved = await varCall(window.workbench.downloadHomeworkVarianceReport({ jobId, fileIndex }));
    if (!saved || !saved.canceled) homeworkVarianceToast(`已保存到 ${saved?.path || "本地下载目录"}`);
  } catch (error) {
    if (homeworkVarianceCurrentJobId === jobId) await refreshHomeworkVarianceJob();
    homeworkVarianceToast(error?.message || "批阅报告下载失败");
  } finally {
    homeworkVarianceReportDownloadsInFlight.delete(requestKey);
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = "下载报告";
    }
  }
}

async function homeworkVarianceDownloadExcel() {
  if (!homeworkVarianceCurrentJobId) return;
  try {
    const saved = await varCall(window.workbench.downloadHomeworkVarianceExcel(homeworkVarianceCurrentJobId));
    if (!saved || !saved.canceled) homeworkVarianceToast(`已保存到 ${saved?.path || "本地下载目录"}`);
  } catch (error) {
    homeworkVarianceToast(error?.message || "评分表下载失败");
  }
}

function homeworkVarianceBindEvents() {
  [elements.hvUrl, elements.hvJwt, elements.hvCookie].forEach((input) => {
    if (!input) return;
    input.addEventListener("input", homeworkVarianceScheduleParse);
    input.addEventListener("change", () => void homeworkVarianceAutoParse());
    input.addEventListener("blur", () => void homeworkVarianceAutoParse());
  });

  elements.hvDrop?.addEventListener("click", () => { void homeworkVariancePickFiles(); });
  elements.hvDrop?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void homeworkVariancePickFiles();
    }
  });
  ["dragenter", "dragover"].forEach((type) => {
    elements.hvDrop?.addEventListener(type, (event) => {
      event.preventDefault();
      elements.hvDrop.classList.add("hv-drag");
    });
  });
  ["dragleave", "drop"].forEach((type) => {
    elements.hvDrop?.addEventListener(type, (event) => {
      event.preventDefault();
      elements.hvDrop.classList.remove("hv-drag");
    });
  });
  // 拖入文件的本地绝对路径经 preload 的 webUtils.getPathForFile 取得（Electron 32+），
  // 与「点击选择」汇入同一条 homeworkVarianceAddFiles 链路
  elements.hvDrop?.addEventListener("drop", (event) => {
    homeworkVarianceHandleDroppedFiles(event.dataTransfer?.files);
  });

  elements.hvBtnCreate?.addEventListener("click", () => void homeworkVarianceCreateJob(true));
  elements.hvBtnCreateOnly?.addEventListener("click", () => void homeworkVarianceCreateJob(false));
  elements.hvBtnRefresh?.addEventListener("click", () => void loadHomeworkVarianceHistory());
  elements.hvBtnStart?.addEventListener("click", () => void homeworkVarianceStartJob());
  elements.hvBtnCancel?.addEventListener("click", () => void homeworkVarianceCancelJob());
  elements.hvBtnExcel?.addEventListener("click", () => void homeworkVarianceDownloadExcel());

  elements.hvScoreBody?.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-score-detail]");
    if (!button) return;
    const fileIndex = Number(button.dataset.scoreDetail);
    if (!Number.isInteger(fileIndex)) return;
    if (homeworkVarianceExpanded.has(fileIndex)) homeworkVarianceExpanded.delete(fileIndex);
    else homeworkVarianceExpanded.add(fileIndex);
    void refreshHomeworkVarianceJob();
  });
  elements.hvScoreBody?.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-grading-report]");
    if (!button || button.disabled) return;
    const fileIndex = Number(button.dataset.gradingReport);
    if (!Number.isInteger(fileIndex)) return;
    void homeworkVarianceDownloadReport(fileIndex, button);
  });
}

// 懒启动：首次激活批阅视图时初始化；失败在运行状态卡与日志中提示，再次激活会重试
async function homeworkVarianceEnsureService() {
  try {
    const result = await window.workbench.startHomeworkVariance();
    if (!result?.success) throw new Error(result?.error || "作业批阅服务启动失败");
    return true;
  } catch (error) {
    const message = `批阅服务启动失败：${error?.message || error}`;
    homeworkVarianceAppendLog(message);
    if (elements.hvStMsg) elements.hvStMsg.textContent = message;
    return false;
  }
}

async function renderHomeworkVarianceCenter() {
  if (!elements.homeworkVarianceView) return;
  if (!homeworkVarianceInitialized) {
    homeworkVarianceInitialized = true;
    homeworkVarianceBindEvents();
  }
  const serviceReady = await homeworkVarianceEnsureService();
  if (serviceReady) await loadHomeworkVarianceHistory();
  if (homeworkVarianceCurrentJobId) void refreshHomeworkVarianceJob();
}

// ===== 作业注入（原生视图）=====
// 交互与渲染逻辑移植自 integrations/homework-injector/webui.html 的内联脚本（T5 前该文件保留为移植源）。
// 与 webui 的差异只在传输层：fetch/NDJSON → window.workbench IPC；动态文本统一经 escapeHtml 转义。
const homeworkInjectorEscape = (value) => escapeHtml(value == null ? "" : String(value));

function setHomeworkInjectorLlmStatus(text, kind = "") {
  const el = elements.llmKeyStatus;
  if (!el) return;
  el.textContent = text || "";
  el.className = "hi-helper" + (kind ? ` ${kind}` : "");
}

function setHomeworkInjectorRunStatus(message, state = "") {
  const el = elements.runStatus;
  if (!el) return;
  el.textContent = message;
  el.dataset.state = state;
}

function appendHomeworkInjectorLog(line) {
  if (!elements.log) return;
  if (elements.logEmpty) elements.logEmpty.hidden = true;
  elements.log.textContent += String(line) + "\n";
  elements.log.scrollTop = elements.log.scrollHeight;
}

function homeworkInjectorBaseName(filePath) {
  const parts = String(filePath).split(/[\\/]/);
  return parts[parts.length - 1] || "";
}

async function homeworkInjectorLoadModels() {
  const button = elements.refreshModelsBtn;
  if (button) button.disabled = true;
  try {
    const data = await window.workbench.getHomeworkInjectorModels();
    if (!data?.success) throw new Error(data?.error || "模型列表加载失败");
    const models = Array.isArray(data.models) ? data.models : [];
    const defaultModel = String(data.defaultModel || "");
    const selected = elements.model.value;
    elements.model.replaceChildren(...models.map((model) => new Option(model + (model === defaultModel ? "（默认）" : ""), model)));
    elements.model.value = models.includes(selected) ? selected : defaultModel;
  } catch (error) {
    if (elements.model && !elements.model.value) elements.model.replaceChildren(new Option("加载失败，请刷新重试", ""));
    setHomeworkInjectorLlmStatus("模型列表加载失败，请点击刷新重试", "err");
  } finally {
    if (button) button.disabled = false;
  }
}

async function homeworkInjectorLoadLlmSettings() {
  try {
    const data = await window.workbench.getHomeworkInjectorLlmSettings();
    if (!data?.success) throw new Error(data?.error || "读取失败");
    if (data.endpoint) elements.llmEndpoint.value = data.endpoint;
    homeworkInjectorLlmConfigured = data.configured === true;
    if (homeworkInjectorLlmConfigured) setHomeworkInjectorLlmStatus("✅ 已保存 API Key；留空即可复用", "ok");
    else setHomeworkInjectorLlmStatus("尚未保存 API Key，完整模式运行前请先测试连通性", "hint");
    if (data.warning) setHomeworkInjectorLlmStatus("⚠ " + data.warning, "warn");
  } catch (error) {
    homeworkInjectorLlmConfigured = false;
    setHomeworkInjectorLlmStatus("无法读取本机连接设置，请重试或查看日志大厅", "err");
  }
}

async function homeworkInjectorTestLlm() {
  const button = elements.testLlmBtn;
  const endpoint = elements.llmEndpoint.value.trim();
  const apiKey = elements.llmApiKey.value.trim();
  if (!endpoint) { setHomeworkInjectorLlmStatus("请填写大模型 API URL", "err"); return; }
  if (!apiKey && !homeworkInjectorLlmConfigured) { setHomeworkInjectorLlmStatus("请先填写 API Key", "err"); return; }
  if (button) button.disabled = true;
  setHomeworkInjectorLlmStatus("正在测试网关连接……", "hint");
  try {
    const data = await window.workbench.testHomeworkInjectorLlm({ endpoint, apiKey, model: elements.model.value });
    if (!data?.success || data.ok !== true) throw new Error(data?.error || "测试连通性失败");
    homeworkInjectorLlmConfigured = true;
    elements.llmApiKey.value = "";
    if (data.endpoint) elements.llmEndpoint.value = data.endpoint;
    setHomeworkInjectorLlmStatus(`✅ 连通成功（${data.model || elements.model.value}，${data.latencyMs || 0}ms），API Key 已加密保存`, "ok");
  } catch (error) {
    setHomeworkInjectorLlmStatus("❌ " + (error?.message || error) + "；本次不会覆盖已保存密钥", "err");
  } finally {
    if (button) button.disabled = false;
  }
}

async function homeworkInjectorClearLlmKey() {
  const button = elements.clearLlmBtn;
  if (button) button.disabled = true;
  try {
    const data = await window.workbench.saveHomeworkInjectorLlmSettings({
      endpoint: elements.llmEndpoint.value.trim(),
      clearApiKey: true
    });
    if (!data?.success) throw new Error(data?.error || "清除失败");
    homeworkInjectorLlmConfigured = false;
    elements.llmApiKey.value = "";
    setHomeworkInjectorLlmStatus("已清除本机保存的 API Key", "ok");
  } catch (error) {
    setHomeworkInjectorLlmStatus("清除失败：" + (error?.message || error), "err");
  } finally {
    if (button) button.disabled = false;
  }
}

function homeworkInjectorMarkLlmSavedAfterRun() {
  if (!elements.llmApiKey.value.trim()) return;
  homeworkInjectorLlmConfigured = true;
  elements.llmApiKey.value = "";
  setHomeworkInjectorLlmStatus("✅ 本次注入成功，API Key 已加密保存；留空即可复用", "ok");
}

function homeworkInjectorCheckUrl() {
  const el = elements.urlHint;
  if (!el) return;
  const url = elements.url.value.trim();
  if (!url) { el.textContent = ""; el.style.color = "var(--text-muted)"; return; }
  let u;
  try { u = new URL(url); } catch (error) {
    el.textContent = "⚠ URL 格式不正确";
    el.style.color = "var(--danger)";
    return;
  }
  const segs = u.pathname.split("/").filter(Boolean);
  const acIdx = segs.indexOf("agent-course-full");
  const after = acIdx >= 0 ? segs.slice(acIdx + 1) : segs;
  const courseId = after[0] || "";
  const rest = after.slice(1);
  const resIdx = rest.indexOf("resource");
  const pathType = resIdx >= 0 ? (rest[resIdx + 1] || "") : (rest[0] || "");
  const sp = u.searchParams;
  const agentId = sp.get("agentId") || "";
  const agentCode = sp.get("agentCode") || "";
  const trainTaskId = sp.get("trainTaskId") || "";
  const libraryId = sp.get("libraryId") || "";
  const businessId = sp.get("businessId") || "";
  const instanceNid = sp.get("instanceNid") || "";
  const isEditMode = !!instanceNid;

  let typeLabel = "";
  let supported = true;
  if (pathType.includes("paper") || agentCode === "exam_paper") typeLabel = "题卷 → 逐项评分";
  else if (pathType.includes("thesis") || agentCode === "thesis_writing" || agentCode === "experiment_report") typeLabel = "论文/报告 → 维度/梯度评分";
  else if (pathType.includes("essay") || agentCode === "essay_writing") typeLabel = "语言写作";
  else if (pathType.includes("ability")) { typeLabel = "能力训练"; supported = false; }
  else if (pathType.includes("classroom")) { typeLabel = "课堂智能体"; supported = false; }
  else if (pathType.includes("skill")) { typeLabel = "批阅技能"; supported = false; }
  else typeLabel = "（未知类型）";

  const missing = [];
  if (isEditMode) {
    // 编辑模式：更新已有草稿，需要 courseId/agentId/instanceNid
    if (!courseId) missing.push("courseId");
    if (!agentId) missing.push("agentId");
  } else {
    if (!courseId) missing.push("courseId（URL路径）");
    if (!libraryId) missing.push("libraryId");
    if (!businessId) missing.push("businessId");
    if (supported && !agentId) missing.push("agentId");
  }
  if (!supported && pathType.includes("ability") && !trainTaskId) missing.push("trainTaskId");

  const parts = [`类型：${typeLabel}`];
  if (agentCode) parts.push(`agentCode=${homeworkInjectorEscape(agentCode)}`);
  if (isEditMode) parts.push("模式：编辑已有草稿(更新)");
  if (!supported) {
    parts.push('<b style="color:var(--danger);">⚠ 该类型暂不支持自动注入（目前支持 题卷 / 论文报告）</b>');
    el.style.color = "var(--danger)";
  } else if (missing.length) {
    parts.push(`<b style="color:var(--danger);">缺少：${missing.join("、")}</b>`);
    el.style.color = "var(--danger)";
  } else {
    el.style.color = "var(--ok)";
  }
  el.innerHTML = (supported ? "✅ " : "⚠ ") + parts.join(" | ");
}

function homeworkInjectorToggleScoreMode() {
  if (!elements.scoreModeField) return;
  elements.scoreModeField.hidden = elements.type.value !== "thesis";
}

function homeworkInjectorToggleContentMode() {
  const select = elements.contentMode;
  if (!select) return;
  const hint = document.querySelector("#contentModeHint");
  const nameHint = document.querySelector("#nameHint");
  const aiGenerateLabel = document.querySelector("#aiGenerateLabel");
  const aiDescLabel = document.querySelector("#aiDescLabel");
  const thesis = elements.type.value === "thesis";
  if (thesis) {
    select.value = "full";
    select.disabled = true;
    if (hint) {
      hint.textContent = "仅题目模式只适用于题卷；论文/报告固定使用评分维度或梯度。";
      hint.style.color = "var(--text-muted)";
    }
    elements.genModeField.hidden = false;
    elements.genMode.disabled = false;
    elements.model.disabled = false;
    elements.aiGenerate.disabled = false;
    elements.aiDesc.disabled = false;
    if (nameHint) nameHint.textContent = "论文/报告完整模式留空时优先使用模型建议，失败时回退原始文件名。";
    if (elements.namePolicy) {
      const headingOption = elements.namePolicy.querySelector('option[value="heading"]');
      if (headingOption) headingOption.disabled = true;
      if (elements.namePolicy.value === "heading") elements.namePolicy.value = "ordinal";
    }
    if (aiGenerateLabel) aiGenerateLabel.textContent = "浏览器模式下：填完批阅名称后自动点击平台「AI生成」按钮生成批阅描述";
    if (aiDescLabel) aiDescLabel.textContent = "API 模式下：创建后自动调用平台 AI 生成批阅描述（等效「AI生成」按钮，默认开启）";
    document.querySelectorAll('#homework-injector-view input[name="scorePolicy"]').forEach((input) => { input.disabled = false; });
  } else {
    select.disabled = false;
    const onlyQuestions = select.value === "questions-only";
    const documentRubric = select.value === "document-rubric";
    const noModel = onlyQuestions || documentRubric;
    if (hint) {
      hint.textContent = onlyQuestions
        ? "已跳过大模型评分标准生成，只注入题号、分值、题干和图片；可随时切回完整模式。"
        : (documentRubric
          ? "直接读取文档中的题目、参考答案、得分点、扣分点和批阅说明，不调用任何大模型；字段或分值不完整时不会写入平台。"
          : "完整模式会生成题目和结构化评分标准，并可下载样例格式 Markdown；可切换为其他模式以快速建卷。");
      hint.style.color = noModel ? "var(--ok)" : "var(--text-muted)";
    }
    if (nameHint) {
      nameHint.textContent = onlyQuestions
        ? "留空时使用原始文件名；批阅描述使用本地默认说明。"
        : (documentRubric
          ? "留空时使用原始文件名；批阅描述从文档标题、题量和总分自动生成。"
          : "留空时优先使用模型建议，失败时回退原始文件名。");
    }
    // 题卷由“注入内容”统一决定生成路径；论文/报告仍保留旧的注入方式选项。
    elements.genModeField.hidden = true;
    elements.genMode.disabled = true;
    elements.model.disabled = noModel;
    elements.aiGenerate.disabled = noModel;
    elements.aiDesc.disabled = noModel;
    if (aiGenerateLabel) {
      aiGenerateLabel.textContent = noModel
        ? "当前模式使用本地默认批阅描述，不点击平台「AI生成」"
        : "浏览器模式下：填完批阅名称后自动点击平台「AI生成」按钮生成批阅描述";
    }
    if (aiDescLabel) {
      aiDescLabel.textContent = noModel
        ? "当前模式使用本地默认批阅描述，不调用平台 AI"
        : "API 模式下：创建后自动调用平台 AI 生成批阅描述（等效「AI生成」按钮，默认开启）";
    }
    document.querySelectorAll('#homework-injector-view input[name="scorePolicy"]').forEach((input) => { input.disabled = documentRubric; });
    if (documentRubric) {
      const source = document.querySelector('#homework-injector-view input[name="scorePolicy"][value="source"]');
      if (source) source.checked = true;
    }
    // 标题原文命名只在文档直注模式下可用：其他模式的题目没有文档标题可读。
    if (elements.namePolicy) {
      const headingOption = elements.namePolicy.querySelector('option[value="heading"]');
      if (headingOption) headingOption.disabled = !documentRubric;
      if (documentRubric && elements.namePolicy.value !== "heading") elements.namePolicy.value = "heading";
      if (!documentRubric && elements.namePolicy.value === "heading") elements.namePolicy.value = "ordinal";
    }
  }
  homeworkInjectorToggleScorePolicy();
}

function homeworkInjectorToggleScorePolicy() {
  const policy = (document.querySelector('#homework-injector-view input[name="scorePolicy"]:checked') || {}).value || "source";
  const isTotal = policy === "total";
  const isSource = policy === "source";
  const setFieldVisible = (input, visible) => {
    if (!input) return;
    const field = input.closest("label.hi-field") || input;
    field.hidden = !visible;
  };
  setFieldVisible(elements.sourceDefaultScore, isSource);
  setFieldVisible(elements.totalScore, isTotal);
  setFieldVisible(elements.score, !isTotal && !isSource);
  setFieldVisible(elements.scores, !isTotal && !isSource);
}

async function homeworkInjectorPickFiles() {
  try {
    const result = await window.workbench.pickHomeworkInjectorFiles();
    const paths = Array.isArray(result?.paths) ? result.paths : [];
    if (!result || result.canceled || !paths.length) return;
    for (const rawPath of paths) {
      const filePath = String(rawPath || "");
      if (!filePath) continue;
      const name = homeworkInjectorBaseName(filePath);
      if (!name) continue;
      if (homeworkInjectorSelectedFiles.some((file) => file.path === filePath)) continue;
      homeworkInjectorSelectedFiles.push({ path: filePath, name });
    }
    renderHomeworkInjectorFileList();
  } catch (error) {
    appendHomeworkInjectorLog("选择文件失败: " + (error?.message || error));
  }
}

function renderHomeworkInjectorFileList() {
  const files = homeworkInjectorSelectedFiles;
  if (elements.fileCount) {
    elements.fileCount.textContent = files.length
      ? `已选 ${files.length} 个文件${files.length > 1 ? "（将按题号合并题目与答案）" : ""}`
      : "未选择文件";
  }
  if (elements.clearFiles) elements.clearFiles.hidden = files.length <= 1;
  const list = elements.fileList;
  if (!list) return;
  list.replaceChildren();
  files.forEach((file, index) => {
    const row = document.createElement("li");
    row.className = "hi-file-row";
    const name = document.createElement("span");
    name.className = "hi-file-name";
    name.textContent = file.name;
    name.title = file.path;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "hi-file-remove";
    remove.textContent = "移除";
    remove.title = `从本次待上传列表移除 ${file.name}`;
    remove.setAttribute("aria-label", `移除 ${file.name}`);
    remove.disabled = homeworkInjectorRunning;
    remove.addEventListener("click", () => {
      homeworkInjectorSelectedFiles.splice(index, 1);
      renderHomeworkInjectorFileList();
    });
    row.append(name, remove);
    list.appendChild(row);
  });
}

function homeworkInjectorSetFileControlsDisabled(disabled) {
  if (elements.filePicker) elements.filePicker.disabled = !!disabled;
  if (elements.clearFiles) elements.clearFiles.disabled = !!disabled;
  elements.fileList?.querySelectorAll("button").forEach((button) => { button.disabled = !!disabled; });
}

function clearHomeworkInjectorOutput() {
  homeworkInjectorLastResult = null;
  if (elements.result) elements.result.innerHTML = "";
  if (elements.downloadRubricBtn) elements.downloadRubricBtn.hidden = true;
  if (elements.resultEmpty) elements.resultEmpty.hidden = false;
  if (elements.resultScroll) elements.resultScroll.scrollTop = 0;
  if (elements.log) elements.log.textContent = "";
  if (elements.logEmpty) elements.logEmpty.hidden = false;
}

function renderHomeworkInjectorResult(result) {
  const j = result && typeof result === "object" ? result : {};
  homeworkInjectorLastResult = j;
  if (elements.resultEmpty) elements.resultEmpty.hidden = true;
  setHomeworkInjectorRunStatus("已完成", "ready");
  const rubricMarkdown = String(j.rubricMarkdown || "");
  if (elements.downloadRubricBtn) elements.downloadRubricBtn.hidden = !rubricMarkdown;
  const items = j.dimensions || j.scoreItems || [];
  const grads = j.gradedScores || [];
  const kindLabel = j.type === "thesis" ? (grads.length ? "论文/报告 · 梯度评分" : "论文/报告 · 维度评分") : "题卷 · 逐项评分";
  let html = `
    <div class="result-title">${homeworkInjectorEscape(j.name || "处理结果")}</div>
    <p class="hint">${kindLabel}</p>
    <div class="result-stats">
      <div class="stat"><span>${grads.length ? "评分分档" : "评分项目"}</span><strong>${grads.length || items.length}</strong></div>
      <div class="stat"><span>总分</span><strong>${j.totalScore != null ? homeworkInjectorEscape(j.totalScore) : "—"}</strong></div>
      <div class="stat"><span>写入状态</span><strong>${j.instanceNid ? "草稿" : "未提交"}</strong></div>
    </div>
    <div class="kv">
      ${j.contentMode ? `<b>注入内容</b><span>${homeworkInjectorEscape(j.contentMode === "questions-only" ? "仅题目" : (j.contentMode === "document-rubric" ? "按文档直接注入" : "题目 + 评分标准"))}</span>` : ""}
      ${j.instanceNid ? `<b>草稿 ID</b><span>${homeworkInjectorEscape(j.instanceNid)}</span><b>发布状态</b><span class="ok">未发布</span>` : ""}
    </div>
  `;
  if (j.description) {
    html += '<h3>批阅描述</h3><div class="desc">' + homeworkInjectorEscape(j.description) + "</div>";
  }
  if (rubricMarkdown) {
    html += '<p class="hint">完整评分细则已就绪，可从右上方下载 Markdown，用于下次文档直注。</p>';
  }
  if (grads.length) {
    html += '<h3>梯度分档预览</h3><div id="previewList">' + grads.map((g) => `
      <details class="item-preview">
        <summary><span class="name">${homeworkInjectorEscape(g.gradedName)}</span> <span class="badge">${homeworkInjectorEscape(g.gradedRangeMin)}-${homeworkInjectorEscape(g.gradedRangeMax)} 分</span></summary>
        <div class="preview-body"><div class="desc">${homeworkInjectorEscape(g.gradedDescription || "")}</div></div>
      </details>
    `).join("") + "</div>";
  } else if (items.length) {
    const summary = j.parseSummary || {};
    if (summary.questionNumbers && summary.questionNumbers.length) {
      html += '<div class="hint">题号完整性：已识别 ' + homeworkInjectorEscape(summary.questionNumbers.join("、")) + "（共 " + summary.questionNumbers.length + " 题）</div>";
    }
    if (summary.sourceMarks && summary.sourceMarks.length) {
      html += '<div class="hint">源文档分值：' + homeworkInjectorEscape(summary.sourceMarks.map((x) => x.no + "=" + x.mark + "分").join("、")) + "</div>";
    }
    if (summary.unmarkedQuestions && summary.unmarkedQuestions.length) {
      html += '<div class="warn">未标整题分值（已使用默认分值）：' + homeworkInjectorEscape(summary.unmarkedQuestions.join("、")) + "</div>";
    }
    if (summary.imageUpload && summary.imageUpload.total) {
      html += '<div class="hint">题干图片：已上传 ' + homeworkInjectorEscape(summary.imageUpload.uploaded) + " / " + homeworkInjectorEscape(summary.imageUpload.total) + " 张，已写入真实图片地址</div>";
    }
    if (summary.scoreItemNamePolicy) {
      const namePolicyLabel = summary.scoreItemNamePolicy === "type"
        ? "按题型命名"
        : (summary.scoreItemNamePolicy === "heading" ? "标题原文" : "第N题");
      html += '<div class="hint">评分项名称策略：' + homeworkInjectorEscape(namePolicyLabel) + "</div>";
    }
    if (summary.contentMode === "questions-only") {
      html += '<div class="hint">仅题目模式：未生成评分标准；如需评分，可重新切换为完整模式。</div>';
    } else if (summary.contentMode === "document-rubric") {
      html += '<div class="hint">评分细则来源：原文档；本次未调用本地或平台大模型。</div>';
    }
    const fallbackCount = items.filter((it) => Array.isArray(it.rubricWarnings)
      && it.rubricWarnings.some((w) => String(w).includes("保底"))).length;
    if (fallbackCount) {
      html += '<div class="warn">有 ' + homeworkInjectorEscape(fallbackCount) + " 题使用了本地保底评分模板，请在平台草稿中优先抽查。</div>";
    } else if (summary.rubricQuality && summary.rubricQuality.warnings) {
      html += '<div class="hint">评分标准已自动平衡 ' + homeworkInjectorEscape(summary.rubricQuality.warnings) + " 条轻微格式问题。</div>";
    }
    html += '<h3>内容预览 <span class="badge">' + items.length + ' 项</span></h3><p class="hint">点击题目展开完整内容，列表在此区域内滚动。</p><div id="previewList">' + items.map((it) => `
      <details class="item-preview">
        <summary><span class="name">${homeworkInjectorEscape(it.scoreItemName || it.evaluationDimension || "")}</span> <span class="badge">${homeworkInjectorEscape(it.scoreItemFullMark ?? it.dimensionFullMark ?? "")} 分</span></summary>
        <div class="preview-body">
          ${it.questionStem ? `<div class="desc">题干：${homeworkInjectorEscape(String(it.questionStem).replace(/<[^>]+>/g, " "))}${it.imageRefs && it.imageRefs.length ? ` <span class="badge">${it.imageRefs.length} 张图</span>` : ""}</div>` : ""}
          <div class="desc">${homeworkInjectorEscape(it.evaluationDescription || "")}</div>
        </div>
      </details>
    `).join("") + "</div>";
  }
  if (elements.result) elements.result.innerHTML = html;
  if (elements.resultScroll) elements.resultScroll.scrollTop = 0;
}

function downloadHomeworkInjectorRubric() {
  const result = homeworkInjectorLastResult || {};
  const markdown = String(result.rubricMarkdown || "");
  if (!markdown) return;
  const fileName = String(result.rubricMarkdownFileName || "课后习题评分细则.md");
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function homeworkInjectorSubscribeEvents() {
  if (homeworkInjectorUnsubscribe) return;
  if (typeof window.workbench.onHomeworkInjectorEvent !== "function") return;
  homeworkInjectorUnsubscribe = window.workbench.onHomeworkInjectorEvent((event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "log" && typeof event.line === "string") {
      appendHomeworkInjectorLog(event.line);
    }
  });
}

async function runHomeworkInjector() {
  if (homeworkInjectorRunning) return;
  if (!homeworkInjectorSelectedFiles.length) { window.alert("请选择源文件"); return; }
  if (!elements.url.value.trim()) { window.alert("请填写目标网页 URL"); return; }
  const contentMode = elements.contentMode.value;
  const questionsOnly = contentMode === "questions-only";
  const documentRubric = contentMode === "document-rubric";
  const noModel = questionsOnly || documentRubric;
  if (!noModel && !elements.model.value) { window.alert("请选择大模型"); return; }
  if (!noModel && !elements.llmApiKey.value.trim() && !homeworkInjectorLlmConfigured) {
    window.alert("完整模式需要 API Key，请先填写并点击“测试连通性并保存”");
    return;
  }
  if (!elements.cookie.value.trim()) { window.alert("Cookie 不能为空（每次使用需粘贴最新的 Cookie）"); return; }
  const scorePolicy = documentRubric
    ? "source"
    : ((document.querySelector('#homework-injector-view input[name="scorePolicy"]:checked') || {}).value || "source");
  const totalScoreVal = Number(elements.totalScore.value) || 100;
  const sourceDefaultScoreVal = Number(elements.sourceDefaultScore.value) || 10;
  if (scorePolicy === "total" && totalScoreVal < 1) { window.alert("总分必须大于 0"); return; }

  const payload = {
    filePaths: homeworkInjectorSelectedFiles.map((file) => file.path),
    sourceNames: homeworkInjectorSelectedFiles.map((file) => file.name),
    url: elements.url.value.trim(),
    llmEndpoint: elements.llmEndpoint.value.trim(),
    llmApiKey: elements.llmApiKey.value.trim() || undefined,
    cookie: elements.cookie.value.trim(),
    model: elements.model.value,
    type: elements.type.value,
    scoreMode: elements.type.value === "thesis" ? elements.scoreMode.value : undefined,
    mode: elements.mode.value,
    contentMode,
    direct: elements.type.value === "thesis" && elements.genMode.value === "direct",
    scorePolicy,
    namePolicy: elements.namePolicy.value,
    totalScore: scorePolicy === "total" ? totalScoreVal : undefined,
    score: scorePolicy === "source" ? sourceDefaultScoreVal : (scorePolicy === "manual" ? elements.score.value : undefined),
    scores: scorePolicy === "manual" ? elements.scores.value.trim() : undefined,
    name: elements.name.value.trim(),
    aiGenerate: elements.aiGenerate.checked,
    aiDesc: elements.aiDesc.checked
  };

  homeworkInjectorRunning = true;
  elements.runBtn.disabled = true;
  elements.runBtn.innerHTML = '<span class="hi-spinner" aria-hidden="true"></span>正在处理';
  homeworkInjectorSetFileControlsDisabled(true);
  setHomeworkInjectorRunStatus("正在处理…", "loading");
  elements.resultBox?.setAttribute("aria-busy", "true");
  clearHomeworkInjectorOutput();
  appendHomeworkInjectorLog(`▶ 正在提交 ${payload.filePaths.length} 个文件并开始任务...`);

  try {
    const response = await window.workbench.startHomeworkInjector(payload);
    if (!response?.success) throw new Error(response?.error || "注入失败");
    renderHomeworkInjectorResult(response.result);
    homeworkInjectorMarkLlmSavedAfterRun();
  } catch (error) {
    appendHomeworkInjectorLog("失败: " + (error?.message || error));
    setHomeworkInjectorRunStatus("执行失败", "error");
  } finally {
    elements.resultBox?.setAttribute("aria-busy", "false");
    homeworkInjectorRunning = false;
    homeworkInjectorSetFileControlsDisabled(false);
    elements.runBtn.disabled = false;
    elements.runBtn.textContent = "开始注入";
  }
}

async function renderHomeworkInjectorCenter() {
  if (!elements.hiWorkspace) return;
  setupHomeworkInjectorEvents();
  if (homeworkInjectorInitialized) return;
  homeworkInjectorInitialized = true;
  homeworkInjectorSubscribeEvents();
  void homeworkInjectorLoadModels();
  void homeworkInjectorLoadLlmSettings();
  homeworkInjectorToggleScoreMode();
  homeworkInjectorToggleContentMode();
  homeworkInjectorToggleScorePolicy();
  renderHomeworkInjectorFileList();
}

function renderWorkflowCenter() {
  if (workflowState.initialized) return workflowRefresh();
  workflowState.initialized = true;
  workflowBindEvents();
  workflowSyncRunControls(); // 首次进入无运行，三个控制按钮应为禁用态
  return workflowRefresh();
}

const workflowUiHelpers = window.WorkflowUiHelpers;
const workflowState = { initialized: false, workflows: [], schedules: [], current: null, runId: "", savedYaml: "", requestId: 0, detailRunId: "" };
let workflowSearchDebounceTimer = null;
// 暂停/恢复/取消：原先三个按钮一行直传且丢弃返回值 —— runId 为空或运行已结束时
// 后端回 {ok:false,error:"运行不存在或已结束"}，渲染端整个丢弃，用户只看到界面毫无反应。
// 这里统一校验 runId、上报错误，并按运行状态切按钮可用态。
const WORKFLOW_RUN_CONTROLS = {
  pause: { invoke: (runId) => window.workbench.workflowPause(runId), failed: "暂停失败" },
  resume: { invoke: (runId) => window.workbench.workflowResume(runId), failed: "恢复失败" },
  cancel: { invoke: (runId) => window.workbench.workflowCancel(runId), failed: "取消失败" }
};
async function workflowRunControl(action) {
  const control = WORKFLOW_RUN_CONTROLS[action];
  if (!control) return;
  if (!workflowState.runId) { workflowSetStatus("当前没有正在执行的运行", true); return; }
  const result = await control.invoke(workflowState.runId);
  if (!result?.ok) { workflowSetStatus(result?.error || control.failed, true); return; }
  if (action === "cancel") workflowState.runId = "";
  workflowSyncRunControls();
}
// 无运行中的 runId 时三个控制按钮必须 disabled，否则视觉上一直可点、点了没反应
function workflowSyncRunControls() {
  const hasRun = Boolean(workflowState.runId);
  for (const key of ["workflowPause", "workflowResume", "workflowCancel"]) {
    if (elements[key]) elements[key].disabled = !hasRun;
  }
}
function workflowSetStatus(text, error = false) { if (elements.workflowRunStatus) { elements.workflowRunStatus.textContent = text; elements.workflowRunStatus.classList.toggle("error", error); } }
// 运行详情：逐步骤展示实际产出。只显示 run.status 的话，跑完 AI 步骤也看不到 AI 说了什么，
// 而数据一直都在（executionDetails 返回的 run.steps[].output），此前被整个丢弃。
function workflowStepOutputText(output) {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return output;
  // read_file 等工具返回对象，正文在 content 里；其余结构整体 JSON 展开
  if (typeof output === "object" && typeof output.content === "string") return output.content;
  try { return JSON.stringify(output, null, 2); } catch { return String(output); }
}
function workflowRenderRunDetail(run) {
  if (!elements.workflowRunDetail) return;
  if (!run || !Array.isArray(run.steps) || !run.steps.length) {
    elements.workflowRunDetail.innerHTML = "";
    workflowState.detailRunId = "";
    return;
  }
  const head = `<div class="workflow-detail-head"><strong>${escapeHtml(run.status || "")}</strong><span>${escapeHtml(run.startedAt || "")}</span></div>`;
  const body = run.steps.map((step) => {
    const text = step.error ? String(step.error) : workflowStepOutputText(step.output);
    const cls = step.error ? "workflow-detail-output error" : "workflow-detail-output";
    const empty = text ? "" : "（无输出）";
    return `<section class="workflow-detail-step"><div class="workflow-detail-step-head"><strong>${escapeHtml(step.id || step.name || "")}</strong><span>${escapeHtml(step.status || "")}${Number.isFinite(step.duration) ? ` · ${step.duration}ms` : ""}</span></div><pre class="${cls}">${escapeHtml(text || empty)}</pre></section>`;
  }).join("");
  elements.workflowRunDetail.innerHTML = head + body;
  workflowState.detailRunId = run.runId || "";
}
async function workflowShowRunDetail(runId) {
  if (!runId) return;
  const result = await window.workbench.workflowExecutionDetails(runId);
  if (!result?.ok) return;
  workflowRenderRunDetail(result.run);
}
function workflowShowValidation(result) {
  if (!elements.workflowValidation) return;
  const messages = result?.ok ? (result.warnings || result.definition?.warnings || []) : (result?.errors || [result?.error || "校验失败"]);
  elements.workflowValidation.textContent = messages.length ? messages.join("\n") : "校验通过";
  elements.workflowValidation.classList.toggle("valid", Boolean(result?.ok));
}
function workflowRenderInputs(definition) {
  if (!elements.workflowInputs) return;
  const inputs = Array.isArray(definition?.inputs) ? definition.inputs : [];
  elements.workflowInputs.innerHTML = inputs.map((input) => {
    const name = String(input.name || "");
    const id = `workflow-input-${name}`;
    const required = input.required ? " *" : "";
    const requiredAttr = ` data-workflow-required="${input.required ? "true" : "false"}"`;
    if (input.type === "boolean") {
      const checked = input.default === true ? " checked" : "";
      return `<label class="workflow-input-field"><span>${escapeHtml(name)}${required}</span><input id="${escapeAttr(id)}" data-workflow-input="${escapeAttr(name)}" data-workflow-type="boolean"${requiredAttr} type="checkbox"${checked}></label>`;
    }
    const value = input.default === undefined ? "" : input.type === "object" || input.type === "array" ? JSON.stringify(input.default) : String(input.default);
    const control = input.type === "object" || input.type === "array"
      ? `<textarea id="${escapeAttr(id)}" data-workflow-input="${escapeAttr(name)}" data-workflow-type="${escapeAttr(input.type)}"${requiredAttr} rows="2">${escapeHtml(value)}</textarea>`
      : `<input id="${escapeAttr(id)}" data-workflow-input="${escapeAttr(name)}" data-workflow-type="${escapeAttr(input.type || "string")}"${requiredAttr} type="${input.type === "number" ? "number" : "text"}" value="${escapeAttr(value)}">`;
    return `<label class="workflow-input-field"><span>${escapeHtml(name)}${required}</span>${control}</label>`;
  }).join("");
}
async function workflowRefreshInputs() {
  if (!elements.workflowYaml) return;
  const result = await window.workbench.workflowValidate(elements.workflowYaml.value);
  if (result?.ok) workflowRenderInputs(result.definition);
}
function workflowCollectInputs() {
  if (workflowUiHelpers?.collectWorkflowInputs) {
    return workflowUiHelpers.collectWorkflowInputs([...elements.workflowInputs?.querySelectorAll("[data-workflow-input]") || []].map((control) => ({
      name: control.dataset.workflowInput,
      type: control.dataset.workflowType || (control.type === "checkbox" ? "boolean" : "string"),
      value: control.value,
      checked: control.checked,
      required: control.dataset.workflowRequired === "true"
    })));
  }
  const inputs = {};
  for (const control of elements.workflowInputs?.querySelectorAll("[data-workflow-input]") || []) {
    const name = control.dataset.workflowInput;
    const type = control.dataset.workflowType || (control.type === "checkbox" ? "boolean" : "string");
    if (control.type === "checkbox") inputs[name] = control.checked;
    else if (!control.value.trim()) {
      if (control.dataset.workflowRequired === "true") return { ok: false, error: `缺少必填输入：${name}` };
    } else if (type === "number") {
      const value = Number(control.value);
      if (!Number.isFinite(value)) return { ok: false, error: `输入 ${name} 必须是有效数字` };
      inputs[name] = value;
    } else if (type === "array" || type === "object") {
      try { inputs[name] = JSON.parse(control.value); } catch { return { ok: false, error: `输入 ${name} 必须是合法 JSON` }; }
    } else inputs[name] = control.value;
  }
  return { ok: true, inputs };
}
function workflowRenderList() {
  if (!elements.workflowList) return;
  elements.workflowList.innerHTML = workflowState.workflows.map((item) => `<button class="workflow-list-item ${workflowState.current?.id === item.id ? "active" : ""}" data-workflow-id="${escapeHtml(item.id)}" type="button"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.description || "无描述")}</small></button>`).join("") || '<div class="workflow-empty">暂无工作流</div>';
  elements.workflowList.querySelectorAll("[data-workflow-id]").forEach((button) => button.addEventListener("click", () => workflowSelect(button.dataset.workflowId)));
}
function workflowRenderSchedules() {
  if (!elements.workflowSchedules) return;
  elements.workflowSchedules.innerHTML = workflowState.schedules.filter((item) => item.workflowId === workflowState.current?.id).map((item) => `<div class="workflow-schedule-row"><code>${escapeHtml(item.cron)}</code><span>${item.enabled ? "启用" : "停用"} · ${item.nextRunAt ? new Date(item.nextRunAt).toLocaleString() : "无下一次"} · ${escapeHtml(item.lastStatus || "未执行")}${item.lastError ? `：${escapeHtml(item.lastError)}` : ""}</span><button type="button" data-schedule-disable="${escapeHtml(item.id)}">${item.enabled ? "停用" : "启用"}</button><button type="button" data-schedule-delete="${escapeHtml(item.id)}">删除</button></div>`).join("") || '<div class="workflow-empty">暂无调度</div>';
  elements.workflowSchedules.querySelectorAll("[data-schedule-disable]").forEach((button) => button.addEventListener("click", async () => { const row = workflowState.schedules.find((item) => item.id === button.dataset.scheduleDisable); await (row?.enabled ? window.workbench.scheduleDisable(row.id) : window.workbench.scheduleEnable(row.id)); await workflowRefreshSchedules(); }));
  elements.workflowSchedules.querySelectorAll("[data-schedule-delete]").forEach((button) => button.addEventListener("click", async () => { await window.workbench.scheduleDelete(button.dataset.scheduleDelete); await workflowRefreshSchedules(); }));
}
function workflowRenderHistory(runs = []) {
  if (!elements.workflowHistory) return;
  elements.workflowHistory.innerHTML = runs.map((run) => `<button class="workflow-history-row" type="button" data-run-id="${escapeAttr(run.runId)}"><strong>${escapeHtml(run.status)}</strong><span>${escapeHtml(run.startedAt || "")} · ${run.stepCount ?? run.steps?.length ?? 0} 步</span></button>`).join("") || '<div class="workflow-empty">暂无运行历史</div>';
  elements.workflowHistory.querySelectorAll("[data-run-id]").forEach((button) => button.addEventListener("click", async () => {
    // 点已展开的那条即收起，否则长输出会一直占着页面且无法关闭
    if (workflowState.detailRunId && workflowState.detailRunId === button.dataset.runId) {
      workflowRenderRunDetail(null);
      return;
    }
    const result = await window.workbench.workflowExecutionDetails(button.dataset.runId);
    if (!result?.ok) return;
    const run = result.run;
    workflowSetStatus(`历史 ${run.status}：${run.runId}`);
    workflowRenderRunDetail(run);
  }));
}
function workflowClearEditor() {
  if (elements.workflowName) {
    elements.workflowName.value = "";
    const editorState = workflowUiHelpers?.getWorkflowNameEditorState?.(null) || { readOnly: false, title: "" };
    elements.workflowName.readOnly = editorState.readOnly;
    elements.workflowName.title = editorState.title;
  }
  if (elements.workflowYaml) elements.workflowYaml.value = "";
  if (elements.workflowVersion) elements.workflowVersion.textContent = "未保存";
  if (elements.workflowInputs) elements.workflowInputs.innerHTML = "";
  if (elements.workflowHistory) elements.workflowHistory.innerHTML = '<div class="workflow-empty">暂无运行历史</div>';
  if (elements.workflowRunDetail) elements.workflowRunDetail.innerHTML = "";
  workflowState.detailRunId = "";
  if (elements.workflowSchedules) elements.workflowSchedules.innerHTML = '<div class="workflow-empty">暂无调度</div>';
  workflowState.savedYaml = "";
  workflowState.runId = "";
  workflowSyncRunControls();
}
async function workflowRefreshHistory() {
  const currentId = workflowState.current?.id;
  if (!elements.workflowHistory || !currentId) {
    if (elements.workflowHistory) elements.workflowHistory.innerHTML = '<div class="workflow-empty">暂无运行历史</div>';
    return;
  }
  const result = await window.workbench.workflowHistory(currentId);
  if (workflowState.current?.id !== currentId) return;
  workflowRenderHistory(result?.runs || []);
}
async function workflowRefreshSchedules() { const result = await window.workbench.scheduleList(); workflowState.schedules = result?.schedules || []; workflowRenderSchedules(); }
async function workflowRefresh() {
  const requestId = ++workflowState.requestId;
  const result = await window.workbench.workflowList({ search: elements.workflowSearch?.value || "" });
  if (requestId !== workflowState.requestId) return;
  workflowState.workflows = result?.workflows || [];
  if (!workflowState.current || !workflowState.workflows.some((item) => item.id === workflowState.current.id)) {
    const first = workflowState.workflows[0];
    workflowState.current = first ? (await window.workbench.workflowGet(first.id)).workflow || null : null;
    if (requestId !== workflowState.requestId) return;
    if (workflowState.current) workflowLoadEditor(workflowState.current);
    else workflowClearEditor();
  }
  workflowRenderList();
  await workflowRefreshSchedules();
  await workflowRefreshHistory();
}
async function workflowSelect(id) {
  const requestId = ++workflowState.requestId;
  const result = await window.workbench.workflowGet(id);
  if (requestId !== workflowState.requestId || !result?.workflow) return;
  workflowState.current = result.workflow;
  workflowRenderList();
  workflowLoadEditor(result.workflow);
  await workflowRefreshSchedules();
  await workflowRefreshHistory();
}
function workflowLoadEditor(workflow) { elements.workflowName.value = workflow.name; const editorState = workflowUiHelpers?.getWorkflowNameEditorState?.(workflow) || { readOnly: Boolean(workflow.id), title: workflow.id ? "已保存工作流的名称由创建时确定" : "" }; elements.workflowName.readOnly = editorState.readOnly; elements.workflowName.title = editorState.title; elements.workflowYaml.value = workflow.yaml; elements.workflowVersion.textContent = `版本 ${workflow.currentVersion}`; workflowState.savedYaml = workflow.yaml; workflowState.runId = ""; workflowSyncRunControls(); workflowShowValidation({ ok: true, warnings: [] }); void workflowRefreshInputs(); }
async function workflowValidate() { const result = await window.workbench.workflowValidate(elements.workflowYaml.value); workflowShowValidation(result); if (result?.ok) workflowRenderInputs(result.definition); return result; }
async function workflowSave() { const result = workflowState.current ? await window.workbench.workflowUpdate({ workflowId: workflowState.current.id, yaml: elements.workflowYaml.value, name: elements.workflowName.value }) : await window.workbench.workflowCreate({ name: elements.workflowName.value, yaml: elements.workflowYaml.value }); if (!result?.ok) { workflowShowValidation(result); return; } workflowState.current = result.workflow; workflowLoadEditor(result.workflow); await workflowRefresh(); workflowSetStatus("已保存"); }
function workflowDraftReady() {
  if (!workflowState.current) { workflowSetStatus("请先保存工作流", true); return false; }
  if (workflowUiHelpers?.isWorkflowDraftSaved && !workflowUiHelpers.isWorkflowDraftSaved(elements.workflowYaml.value, workflowState.savedYaml)) {
    workflowSetStatus("YAML 已修改，请先保存后再运行或创建调度", true);
    return false;
  }
  return true;
}
function workflowBindEvents() { elements.workflowNew?.addEventListener("click", () => { workflowState.current = null; workflowState.requestId += 1; workflowClearEditor(); elements.workflowName.value = ""; elements.workflowYaml.value = "name: new-workflow\nsteps:\n  - id: step1\n    tool: read_file\n    args: {path: example.txt}"; void workflowRefreshInputs(); }); elements.workflowRefresh?.addEventListener("click", workflowRefresh); elements.workflowSearch?.addEventListener("input", () => { clearTimeout(workflowSearchDebounceTimer); workflowSearchDebounceTimer = setTimeout(() => { void workflowRefresh(); }, 150); }); elements.workflowValidate?.addEventListener("click", workflowValidate); elements.workflowSave?.addEventListener("click", workflowSave); elements.workflowDelete?.addEventListener("click", async () => { if (workflowState.current) { if (!window.confirm(`删除工作流「${workflowState.current.name || workflowState.current.id}」？该操作不可恢复，全部版本历史将一并删除。`)) return; const result = await window.workbench.workflowDelete(workflowState.current.id); if (!result?.ok) { workflowSetStatus(result?.error || "删除失败", true); return; } workflowState.current = null; await workflowRefresh(); } }); elements.workflowRun?.addEventListener("click", async () => { if (!workflowDraftReady()) return; const checked = workflowCollectInputs(); if (!checked.ok) { workflowSetStatus(checked.error, true); return; } const result = await window.workbench.workflowRun({ workflowId: workflowState.current.id, inputs: checked.inputs }); if (result?.ok) { workflowState.runId = result.runId; workflowSyncRunControls(); workflowSetStatus(`运行中：${result.runId}`); } else workflowSetStatus(result?.error || "运行失败", true); }); elements.workflowPause?.addEventListener("click", () => workflowRunControl("pause")); elements.workflowResume?.addEventListener("click", () => workflowRunControl("resume")); elements.workflowCancel?.addEventListener("click", () => workflowRunControl("cancel")); elements.workflowScheduleCreate?.addEventListener("click", async () => { if (workflowDraftReady()) { const checked = workflowCollectInputs(); if (!checked.ok) { workflowSetStatus(checked.error, true); return; } const result = await window.workbench.scheduleCreate({ workflowId: workflowState.current.id, cron: elements.workflowScheduleCron.value, inputs: checked.inputs }); if (!result?.ok) workflowSetStatus(result.error, true); await workflowRefreshSchedules(); } }); elements.workflowGenerate?.addEventListener("click", async () => { if (elements.workflowGenerate.disabled) return; const generateButton = elements.workflowGenerate; const originalLabel = generateButton.textContent; generateButton.disabled = true; generateButton.textContent = "生成中…"; workflowSetStatus("正在生成 YAML 草稿…"); let result; try { result = await window.workbench.workflowGenerate({ requirement: elements.workflowRequirement.value }); } finally { generateButton.disabled = false; generateButton.textContent = originalLabel; } if (result?.ok) { elements.workflowYaml.value = result.yaml; workflowState.savedYaml = ""; workflowShowValidation({ ok: true, warnings: result.warnings }); void workflowRefreshInputs(); } else workflowSetStatus(result?.error || "生成失败", true); }); }
window.workbench.onWorkflowEvent?.((event) => { if (event.type === "approval-request") { if (event.workflowId && event.workflowId !== workflowState.current?.id) return; workflowSetStatus(`等待审批：${event.summary || event.toolName}`); const allow = window.confirm(`工作流需要审批：${event.summary || event.toolName}\n选择确定允许，取消拒绝`); void window.workbench.agentApproval({ approvalId: event.approvalId, decision: allow ? "allow" : "deny" }); } else if (event.type === "run-finished") { if (!workflowUiHelpers?.isCurrentWorkflowRunEvent?.(event, { workflowId: workflowState.current?.id, runId: workflowState.runId })) return; workflowSetStatus(`运行${event.status === "success" ? "完成" : "结束"}：${event.status}`, event.status !== "success"); workflowState.runId = ""; workflowSyncRunControls(); void workflowShowRunDetail(event.runId); void workflowRefreshHistory(); } else if (event.type === "schedule-triggered") { if (event.workflowId === workflowState.current?.id) void workflowRefreshSchedules(); } else if (event.runId === workflowState.runId) workflowSetStatus(`${event.type}：${event.stepId || ""}`); });


let isActivatingTab = false;
function activateTab(id, { autoExpand = true } = {}) {
  if (isActivatingTab) return;
  isActivatingTab = true;
  try {
    const isTaskCenter = id === TASK_CENTER_ID;
    const isWeeklyReport = id === WEEKLY_REPORT_ID;
    const isTokenbox = id === TOKENBOX_ID;
    const isHomeworkVariance = id === HOMEWORK_VARIANCE_ID;
    const isHomeworkInjector = id === HOMEWORK_INJECTOR_ID;
    const isDiagnostics = id === DIAGNOSTICS_ID;
    const isAgentChat = id === AGENT_CHAT_ID;
    const isWorkflow = id === WORKFLOW_ID;
    const isBuiltinView = isTaskCenter || isWeeklyReport || isTokenbox || isHomeworkVariance || isHomeworkInjector || isDiagnostics || isAgentChat || isWorkflow;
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
    if (!isTokenbox) closeTokenboxOverlays();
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
    elements.workspace.classList.toggle("weekly-report-active", isWeeklyReport);
    elements.workspace.classList.toggle("tokenbox-active", isTokenbox);
    elements.workspace.classList.toggle("homework-variance-active", isHomeworkVariance);
    elements.workspace.classList.toggle("homework-injector-active", isHomeworkInjector);
    elements.workspace.classList.toggle("diagnostics-active", isDiagnostics);
    elements.workspace.classList.toggle("agent-chat-active", isAgentChat);
    elements.workspace.classList.toggle("workflow-active", isWorkflow);
    elements.navTaskCenter?.classList.toggle("active", isTaskCenter);
    elements.navWeeklyReport?.classList.toggle("active", isWeeklyReport);
    elements.navTokenbox?.classList.toggle("active", isTokenbox);
    elements.navHomeworkVariance?.classList.toggle("active", isHomeworkVariance);
    elements.navHomeworkInjector?.classList.toggle("active", isHomeworkInjector);
    elements.navDiagnostics?.classList.toggle("active", isDiagnostics);
    elements.navAgentChat?.classList.toggle("active", isAgentChat);
    elements.navWorkflow?.classList.toggle("active", isWorkflow);
    document.querySelectorAll(".tab-item").forEach((item) => {
      item.classList.toggle("active", !isBuiltinView && item.dataset.id === id);
      item.classList.toggle("split-active", item.dataset.id === rightSplitTabId || item.dataset.id === bottomSplitTabId);
    });

    // Move viewports to their correct parent containers
    document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
      const vpId = viewport.dataset.id;
      if (vpId === activeTabId) {
        viewport.classList.add("active");
        moveViewportTo(elements.webviewStack, viewport);
      } else if (vpId === rightSplitTabId) {
        viewport.classList.add("active");
        moveViewportTo(elements.rightSidebarBody, viewport);
      } else if (vpId === bottomSplitTabId) {
        viewport.classList.add("active");
        moveViewportTo(elements.bottomSidebarBody, viewport);
      } else {
        viewport.classList.remove("active");
        moveViewportTo(elements.webviewStack, viewport);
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
    if (isAgentChat) {
      void initAgentChatView();
    }
    if (isWorkflow) {
      void renderWorkflowCenter();
    }
    refreshVisiblePageTabRails();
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
    if (activeTabId === TOKENBOX_ID) {
      elements.activeTitle.textContent = "Token 统计";
      elements.crumbSub.textContent = "本机日志账本 · Codex / Claude Code";
      elements.addressBar.style.display = "none";
      return;
    }
    if (activeTabId === HOMEWORK_VARIANCE_ID) {
      elements.activeTitle.textContent = "作业批阅";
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
    if (activeTabId === AGENT_CHAT_ID) {
      elements.activeTitle.textContent = "对话";
      elements.crumbSub.textContent = "公司模型接入 · 多会话流式对话";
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
    let loading = false;
    try {
      const webview = activeWebview();
      currentUrl = webview?.getURL?.() || tab.url || "";
      loading = Boolean(webview?.isLoading?.());
    } catch (error) {
      console.warn("获取 Webview URL 失败:", error);
    }
    elements.addressInput.value = currentUrl;
    elements.reloadButton.classList.toggle("loading", loading);
  }
}

function fitWebviewZoom() {
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    const webview = viewport.querySelector(".tab-webview:not([hidden])");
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
  if (webview === activeWebview()) {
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
    window.workbench.updateActiveTabInfo({
      url: "",
      title: activeTabId === WEEKLY_REPORT_ID
        ? "周报中心"
        : activeTabId === TOKENBOX_ID
          ? "Token 统计"
          : activeTabId === HOMEWORK_VARIANCE_ID
            ? "作业批阅"
            : activeTabId === HOMEWORK_INJECTOR_ID
              ? "作业注入"
            : activeTabId === DIAGNOSTICS_ID ? "日志大厅" : "任务中心"
    });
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
    title: selectedWebPage(tab)?.name || tab?.name || "",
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

function setPageFindRoleStatus(message, state = "") {
  if (!elements.pageFindRoleStatus) return;
  elements.pageFindRoleStatus.textContent = message;
  if (state) elements.pageFindRoleStatus.dataset.state = state;
  else delete elements.pageFindRoleStatus.dataset.state;
}

function pageFindRoleTarget() {
  const role = pageFindRoleClipboard?.role;
  if (!role?.id || !role?.label) return null;
  return { id: String(role.id), label: String(role.label) };
}

function pageFindRoleRequest(action, query, replacement) {
  const roleTarget = pageFindRoleTarget();
  return {
    action,
    query,
    replacement,
    roleTarget,
    roleMode: Boolean(roleTarget)
  };
}

function pageFindWebContentsId(webview) {
  try { return Number(webview?.getWebContentsId?.()) || 0; } catch { return 0; }
}

function delayPageFindReplace(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pageFindRoleOperationId(prefix = "role-replace") {
  pageFindRoleOperationSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${pageFindRoleOperationSequence.toString(36)}`.slice(0, 96);
}

function pageFindFocusSnapshot() {
  const active = document.activeElement;
  return {
    tag: String(active?.tagName || "").toLowerCase().slice(0, 24),
    id: String(active?.id || "").slice(0, 80),
    className: String(active?.className || "").slice(0, 80),
    panelVisible: !Boolean(elements.pageFindReplacePanel?.hidden)
  };
}

function recordPageFindRoleDiagnostic(name, operation, details = {}, level = "info") {
  const op = operation || pageFindRoleOperation;
  const bounded = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string") bounded[key] = value.slice(0, 96);
    else if (typeof value === "number" || typeof value === "boolean") bounded[key] = value;
  }
  bounded.operationId = String(op?.operationId || "").slice(0, 96);
  bounded.attemptId = String(op?.attemptId || "").slice(0, 96);
  bounded.requestId = Number(op?.requestId || 0);
  bounded.webContentsId = Number(op?.webContentsId || 0);
  bounded.phase = String(op?.phase || "idle").slice(0, 40);
  bounded.focus = pageFindFocusSnapshot();
  try {
    window.workbench?.diagnosticsRecord?.({
      level,
      source: "renderer",
      category: "page-find-replace-role",
      name,
      message: name,
      details: bounded
    });
  } catch {}
}

function pageFindRoleOperationOwned(operation) {
  return Boolean(operation
    && pageFindRoleOperation === operation
    && operation.requestId === pageFindReplaceRequestId
    && !operation.cancelled
    && pageFindReplaceWebview
    && pageFindReplaceWebview === operation.webview
    && !elements.pageFindReplacePanel?.hidden);
}

function cancelPageFindRoleOperationForWebview(webview, reason = "navigation") {
  const operation = pageFindRoleOperation;
  if (!operation || pageFindReplaceWebview !== webview) return false;
  operation.cancelled = true;
  operation.phase = "cancelled";
  recordPageFindRoleDiagnostic("operation-cancel-requested", operation, { reason }, "warn");
  // Invalidate every outstanding await before the new document can be selected.
  pageFindReplaceRequestId += 1;
  return true;
}

function restorePageFindRoleFocus(operation) {
  if (!operation || operation.requestId !== pageFindReplaceRequestId || elements.pageFindReplacePanel?.hidden) return;
  // The replacement controls are disabled while the operation runs. Restore a
  // real workbench input after webview.paste() so the next keystroke does not
  // remain captured by a detached webview. Do not steal focus after a close or
  // page switch.
  const input = elements.pageFindQuery;
  if (!input || input.disabled) return;
  try {
    const active = document.activeElement;
    const deliberateFocus = active
      && active !== input
      && active !== document.body
      && active !== document.documentElement
      && active !== elements.pageFindReplacePanel
      && !elements.pageFindReplacePanel.contains(active)
      && !elements.pageFindReplaceConfirmDialog?.contains?.(active)
      && active !== pageFindReplaceWebview;
    if (deliberateFocus) {
      // A user deliberately focused another workbench control while the batch
      // was running; preserve that choice.
      return;
    }
    try { window.focus?.(); } catch {}
    try { pageFindReplaceWebview?.blur?.(); } catch {}
    input.focus({ preventScroll: true });
    recordPageFindRoleDiagnostic("focus-restored", operation, { target: "page-find-query" });
    // Electron's <webview> can restore its native focus on the next turn after
    // paste(). A short, bounded second handoff prevents that late focus event
    // from swallowing the next keystroke in the workbench panel.
    const restoreLater = () => {
      if (operation.requestId !== pageFindReplaceRequestId || elements.pageFindReplacePanel?.hidden) return;
      const current = document.activeElement;
      if (current === pageFindReplaceWebview || current === document.body || current === document.documentElement) {
        try { window.focus?.(); } catch {}
        try { pageFindReplaceWebview?.blur?.(); } catch {}
        try { input.focus({ preventScroll: true }); } catch {}
      }
    };
    setTimeout(restoreLater, 0);
    setTimeout(restoreLater, 60);
  } catch {}
}

function clearRoleOperationInspectTimer() {
  clearTimeout(pageFindReplaceInspectTimer);
  pageFindReplaceInspectTimer = null;
}

function setPageFindRoleBusy(busy) {
  pageFindRoleBusy = Boolean(busy);
  const controls = [
    elements.pageFindRoleRead,
    elements.pageFindRoleClear,
    elements.pageFindQuery,
    elements.pageReplaceValue,
    elements.pageFindPrevious,
    elements.pageFindNext,
    elements.pageReplaceOne,
    elements.pageReplaceAll
  ];
  controls.forEach((control) => {
    if (control) control.disabled = pageFindRoleBusy || (control === elements.pageFindRoleClear && !pageFindRoleClipboard);
  });
  if (elements.pageReplaceValue && pageFindRoleClipboard) elements.pageReplaceValue.disabled = true;
}

function clearPageFindRoleClipboard() {
  const hadRole = Boolean(pageFindRoleClipboard?.token);
  const token = pageFindRoleClipboard?.token || "";
  pageFindRoleClipboard = null;
  if (hadRole && elements.pageReplaceValue) {
    elements.pageReplaceValue.disabled = false;
    elements.pageReplaceValue.value = "";
    elements.pageReplaceValue.removeAttribute("title");
  }
  if (elements.pageFindRoleClear) elements.pageFindRoleClear.hidden = true;
  setPageFindRoleStatus("未读取角色");
  if (token && window.workbench.releaseFindReplaceRoleClipboard) {
    void window.workbench.releaseFindReplaceRoleClipboard(token).catch(() => {});
  }
  schedulePageFindReplaceInspect();
}

function requestPageFindReplaceConfirmation(message) {
  const dialog = elements.pageFindReplaceConfirmDialog;
  if (!dialog || typeof dialog.showModal !== "function") return Promise.resolve(false);
  if (pageFindRoleConfirmResolver) {
    try { pageFindRoleConfirmResolver(false); } catch {}
    pageFindRoleConfirmResolver = null;
  }
  if (elements.pageFindReplaceConfirmDesc) elements.pageFindReplaceConfirmDesc.textContent = String(message || "");
  return new Promise((resolve) => {
    pageFindRoleConfirmResolver = resolve;
    try {
      dialog.showModal();
      elements.pageFindReplaceConfirmOk?.focus?.({ preventScroll: true });
    } catch {
      pageFindRoleConfirmResolver = null;
      resolve(false);
    }
  });
}

function finishPageFindReplaceConfirmation(accepted) {
  const resolver = pageFindRoleConfirmResolver;
  pageFindRoleConfirmResolver = null;
  try { elements.pageFindReplaceConfirmDialog?.close?.(); } catch {}
  try { resolver?.(Boolean(accepted)); } catch {}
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
  if (elements.pageReplaceOne) elements.pageReplaceOne.disabled = pageFindRoleBusy || !hasQuery || !editable;
  if (elements.pageReplaceAll) elements.pageReplaceAll.disabled = pageFindRoleBusy || !hasQuery || !editable;
  if (elements.pageFindPrevious) elements.pageFindPrevious.disabled = pageFindRoleBusy || !hasQuery || !total;
  if (elements.pageFindNext) elements.pageFindNext.disabled = pageFindRoleBusy || !hasQuery || !total;
  if (elements.pageFindRoleRead) elements.pageFindRoleRead.disabled = pageFindRoleBusy;
  if (elements.pageFindRoleClear) elements.pageFindRoleClear.disabled = pageFindRoleBusy || !pageFindRoleClipboard;
  if (elements.pageReplaceValue && pageFindRoleClipboard) elements.pageReplaceValue.disabled = true;
}

async function executePageFindReplace(action = "inspect") {
  if (pageFindRoleBusy || pageFindRoleOperation) {
    if (action !== "inspect") recordPageFindRoleDiagnostic("operation-reentry-blocked", pageFindRoleOperation, { action }, "warn");
    return null;
  }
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
    if (pageFindRoleClipboard?.token && (action === "replace" || action === "replaceAll")) {
      return await executePageRolePasteReplace(action, webview, query, requestId);
    }
    const script = window.workbenchFindReplace.buildFindReplaceScript(
      pageFindRoleRequest(action, query, replacement)
    );
    const result = await webview.executeJavaScript(script, true);
    if (requestId !== pageFindReplaceRequestId) return null;
    renderPageFindReplaceResult(result);
    if ((action === "replace" || action === "replaceAll") && Number(result?.replacedCount) > 0) {
      restorePageFindRoleFocus({
        operationId: pageFindRoleOperationId("plain-replace"),
        attemptId: "",
        requestId,
        webview,
        webContentsId: pageFindWebContentsId(webview),
        phase: "plain-finish"
      });
    }
    return result;
  } catch (error) {
    if (requestId !== pageFindReplaceRequestId) return null;
    setPageFindReplaceStatus(`当前网页暂时无法执行查找：${error?.message || "页面尚未准备好"}`, "error");
    return null;
  }
}

async function executePageRolePasteReplace(action, webview, query, requestId) {
  if (pageFindRoleBusy && pageFindRoleOperation) {
    recordPageFindRoleDiagnostic("operation-reentry-blocked", pageFindRoleOperation, {}, "warn");
    return null;
  }
  const roleTarget = pageFindRoleTarget();
  const token = pageFindRoleClipboard?.token || "";
  const webContentsId = pageFindWebContentsId(webview);
  if (!roleTarget || !token || !webContentsId) {
    setPageFindReplaceStatus("角色剪贴板或目标网页已失效，请重新读取角色", "error");
    return null;
  }
  const operation = {
    operationId: pageFindRoleOperationId(),
    attemptId: "",
    requestId,
    webview,
    webContentsId,
    action,
    phase: "start",
    nativePasteIssued: false,
    pasteObserved: -1,
    cancelled: false
  };
  pageFindRoleOperation = operation;
  clearRoleOperationInspectTimer();
  setPageFindRoleBusy(true);
  recordPageFindRoleDiagnostic("operation-start", operation, { queryLength: query.length });
  let replacedCount = 0;
  let finalResult = null;
  let stopError = "";
  let stopCode = "";
  const max = action === "replaceAll" ? 2000 : 1;
  const verifyTimeoutMs = 3000;
  const verifyPollMs = 100;
  const prepareRetryLimit = 2;
  try {
    for (let attempt = 0; attempt < max; attempt += 1) {
      if (!pageFindRoleOperationOwned(operation)) {
        operation.cancelled = true;
        stopCode = "cancelled";
        stopError = "角色替换已取消，结果未确认";
        recordPageFindRoleDiagnostic("operation-cancelled", operation, {}, "warn");
        break;
      }
      operation.attemptId = pageFindRoleOperationId("role-attempt");
      operation.phase = "prepare";
      operation.nativePasteIssued = false;
      recordPageFindRoleDiagnostic("attempt-prepare", operation, { attempt: attempt + 1 });

      let prepare = null;
      let rechecked = null;
      for (let prepareTry = 0; prepareTry < prepareRetryLimit; prepareTry += 1) {
        if (!pageFindRoleOperationOwned(operation)) break;
        try { webview.focus?.(); } catch {}
        prepare = await webview.executeJavaScript(
          window.workbenchFindReplace.buildFindReplaceScript(
            pageFindRoleRequest("prepareRolePaste", query, elements.pageReplaceValue?.value || "")
          ),
          true
        );
        if (!pageFindRoleOperationOwned(operation)) break;
        finalResult = prepare;
        recordPageFindRoleDiagnostic("selection-prepared", operation, {
          ready: Boolean(prepare?.rolePasteReady),
          failureCode: prepare?.failureCode || "",
          editorConnected: Boolean(prepare?.diagnostics?.editorConnected),
          selectionInEditor: Boolean(prepare?.diagnostics?.selection?.inEditor),
          selectionCollapsed: Boolean(prepare?.diagnostics?.selection?.collapsed)
        }, prepare?.rolePasteReady ? "info" : "warn");
        if (!prepare?.rolePasteReady) break;
        operation.phase = "recheck";
        rechecked = await webview.executeJavaScript(
          window.workbenchFindReplace.buildFindReplaceScript(
            pageFindRoleRequest("recheckRolePaste", query, elements.pageReplaceValue?.value || "")
          ),
          true
        );
        if (!pageFindRoleOperationOwned(operation)) break;
        finalResult = rechecked;
        recordPageFindRoleDiagnostic("selection-rechecked", operation, {
          ready: Boolean(rechecked?.rolePasteReady && rechecked?.rolePasteRechecked),
          failureCode: rechecked?.failureCode || ""
        }, rechecked?.rolePasteReady ? "info" : "warn");
        if (rechecked?.rolePasteReady && rechecked?.rolePasteRechecked) break;
        if (rechecked?.failureCode !== "selection-changed" || prepareTry + 1 >= prepareRetryLimit) break;
      }
      if (!pageFindRoleOperationOwned(operation)) break;
      if (!prepare?.rolePasteReady || !rechecked?.rolePasteReady || !rechecked?.rolePasteRechecked) {
        const exhausted = action === "replaceAll" && replacedCount > 0
          && (!prepare?.totalMatches || prepare.error === "没有可粘贴角色的普通文字匹配");
        stopCode = rechecked?.failureCode || prepare?.failureCode || "selection-changed";
        stopError = exhausted
          ? ""
          : (rechecked?.error || prepare?.error || (replacedCount ? "没有更多可替换的普通文字" : "无法确认目标文字选区"));
        recordPageFindRoleDiagnostic("attempt-stop-before-paste", operation, { failureCode: stopCode }, "warn");
        break;
      }

      operation.phase = "clipboard";
      let pasted = await window.workbench.pasteFindReplaceRole({ token, webContentsId, attemptId: operation.attemptId });
      if (!pageFindRoleOperationOwned(operation)) break;
      if (!pasted?.ok) {
        stopCode = pasted?.code || "clipboard-failed";
        stopError = pasted?.error || "角色剪贴板准备失败，已停止替换";
        recordPageFindRoleDiagnostic("clipboard-failed", operation, { failureCode: stopCode }, "error");
        break;
      }
      operation.phase = "native-paste";
      try {
        // Exactly one native paste dispatch per attempt. Mark the attempt before
        // invoking the API so a thrown/late call can never trigger a fallback
        // second paste.
        operation.nativePasteIssued = true;
        recordPageFindRoleDiagnostic("native-paste-dispatch", operation, { path: typeof webview.paste === "function" ? "webview" : "main" });
        if (typeof webview.paste === "function") {
          webview.paste();
          pasted = { ...pasted, pasted: true };
        } else {
          pasted = await window.workbench.pasteFindReplaceRole({ token, webContentsId, attemptId: operation.attemptId, triggerInMain: true });
        }
      } catch (error) {
        stopCode = "native-paste-failed";
        stopError = error?.message || "网页原生粘贴失败，已停止替换";
        recordPageFindRoleDiagnostic("native-paste-failed", operation, { failureCode: stopCode }, "error");
        break;
      }
      if (!pasted?.ok || !pasted.pasted) {
        stopCode = pasted?.code || "native-paste-failed";
        stopError = pasted?.error || "网页原生粘贴失败，已停止替换";
        recordPageFindRoleDiagnostic("native-paste-rejected", operation, { failureCode: stopCode }, "error");
        break;
      }

      operation.phase = "verify-pending";
      recordPageFindRoleDiagnostic("paste-dispatched", operation, { pasted: true });
      let verified = null;
      const verifyDeadline = Date.now() + verifyTimeoutMs;
      while (Date.now() < verifyDeadline) {
        await delayPageFindReplace(verifyPollMs);
        if (!pageFindRoleOperationOwned(operation)) break;
        verified = await webview.executeJavaScript(
          window.workbenchFindReplace.buildFindReplaceScript(
            pageFindRoleRequest("verifyRolePaste", query, elements.pageReplaceValue?.value || "")
          ),
          true
        );
        if (!pageFindRoleOperationOwned(operation)) break;
        finalResult = verified || finalResult;
        const status = verified?.rolePasteStatus || (verified?.rolePasteVerified ? "verified" : "failed");
        const observed = Number(verified?.diagnostics?.pasteObserved);
        if (Number.isFinite(observed) && observed !== operation.pasteObserved) {
          operation.pasteObserved = observed;
          recordPageFindRoleDiagnostic("paste-observed", operation, {
            observed,
            trusted: Number(verified?.diagnostics?.pasteTrusted || 0)
          });
        }
        recordPageFindRoleDiagnostic("paste-verification", operation, {
          status,
          failureCode: verified?.failureCode || "",
          targetIdentityAfter: verified?.diagnostics?.targetIdentityAfter,
          afterTextMatches: verified?.diagnostics?.afterTextMatches,
          pasteObserved: verified?.diagnostics?.pasteObserved,
          pasteTrusted: verified?.diagnostics?.pasteTrusted
        }, status === "failed" ? "error" : "info");
        if (verified?.rolePasteVerified || status === "verified") break;
        if (status === "failed" || verified?.error) break;
      }
      if (!pageFindRoleOperationOwned(operation)) break;
      if (!verified?.rolePasteVerified) {
        if (verified?.rolePasteStatus === "failed" || verified?.error) {
          stopCode = verified?.failureCode || "verification-failed";
          stopError = verified?.error || "编辑器未确认真实蓝色角色，已停止替换";
        } else {
          stopCode = "timeout";
          stopError = "等待编辑器确认真实蓝色角色超时，结果未确认";
          operation.phase = "abort-pending";
          try {
            await webview.executeJavaScript(
              window.workbenchFindReplace.buildFindReplaceScript(
                pageFindRoleRequest("abortRolePaste", query, elements.pageReplaceValue?.value || "")
              ),
              true
            );
          } catch {}
        }
        recordPageFindRoleDiagnostic("attempt-stop-after-paste", operation, { failureCode: stopCode }, "error");
        break;
      }
      replacedCount += 1;
      operation.phase = "stabilize";
      recordPageFindRoleDiagnostic("attempt-success", operation, { replacedCount });
      if (action === "replace") break;
      await delayPageFindReplace(80);
    }
    if (action === "replaceAll" && replacedCount >= max && !stopError) {
      stopCode = "max-attempts";
      stopError = "达到批量替换上限，仍有匹配文字";
    }
  } catch (error) {
    stopCode = "execution-error";
    stopError = error?.message || "角色替换执行失败";
    recordPageFindRoleDiagnostic("operation-error", operation, { failureCode: stopCode }, "error");
  } finally {
    operation.phase = "finish";
    setPageFindRoleBusy(false);
    restorePageFindRoleFocus(operation);
    recordPageFindRoleDiagnostic("operation-finish", operation, { replacedCount, failureCode: stopCode });
    if (pageFindRoleOperation === operation) pageFindRoleOperation = null;
    if (operation.cancelled && !elements.pageFindReplacePanel?.hidden && pageFindReplaceWebview === webview) {
      setTimeout(() => schedulePageFindReplaceInspect(), 0);
    }
  }
  if (requestId !== pageFindReplaceRequestId) return null;
  const result = {
    ...(finalResult || {}),
    action,
    roleTarget,
    roleMode: true,
    replacedCount,
    failureCode: stopCode,
    error: stopError && !replacedCount ? stopError : ""
  };
  if (stopError && replacedCount) {
    result.error = `已替换 ${replacedCount} 处，后续停止：${stopError}`;
  }
  renderPageFindReplaceResult(result);
  return result;
}

function schedulePageFindReplaceInspect() {
  clearRoleOperationInspectTimer();
  if (pageFindRoleBusy || pageFindRoleOperation || elements.pageFindReplacePanel?.hidden || !pageFindReplaceWebview) return;
  pageFindReplaceInspectTimer = setTimeout(() => {
    pageFindReplaceInspectTimer = null;
    if (pageFindRoleBusy || pageFindRoleOperation) return;
    void executePageFindReplace("inspect");
  }, 120);
}

function closePageFindReplacePanel() {
  clearRoleOperationInspectTimer();
  if (pageFindRoleConfirmResolver) finishPageFindReplaceConfirmation(false);
  if (pageFindRoleOperation) {
    pageFindRoleOperation.cancelled = true;
    pageFindRoleOperation.phase = "cancelled";
    recordPageFindRoleDiagnostic("operation-cancel-requested", pageFindRoleOperation, {}, "warn");
    pageFindRoleOperation = null;
  }
  pageFindReplaceRequestId += 1;
  const webview = pageFindReplaceWebview;
  pageFindReplaceWebview = null;
  clearPageFindRoleClipboard();
  if (webview?.executeJavaScript && window.workbenchFindReplace?.buildFindReplaceScript) {
    try {
      const abort = webview.executeJavaScript(
        window.workbenchFindReplace.buildFindReplaceScript({ action: "abortRolePaste", query: elements.pageFindQuery?.value || "" }),
        true
      );
      Promise.resolve(abort).catch(() => {}).finally(() => {
        try { webview.executeJavaScript(window.workbenchFindReplace.buildFindReplaceScript({ action: "clear" }), true).catch(() => {}); } catch {}
      });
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
  if (pageFindReplaceWebview && pageFindReplaceWebview !== webview) {
    // A target change during a pending paste must invalidate the old operation
    // before the new webview is assigned; otherwise an awaited callback could
    // continue writing into the previous page.
    closePageFindReplacePanel();
  }
  pageFindReplaceWebview = webview;
  elements.pageFindReplacePanel?.removeAttribute("hidden");
  elements.pageFindReplaceButton?.classList.add("active");
  elements.pageFindQuery?.focus();
  void executePageFindReplace("inspect");
  return true;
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
  document.querySelector("#tab-return-bookmark-enabled").checked = tab ? Boolean(tab.returnBookmarkEnabled) : true;

  switchTabFormType(type);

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

function escapeAttr(value) {
  return escapeHtml(value);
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

  // A role snapshot is task-scoped. Release it as soon as the task reaches a
  // terminal state, even when the find/replace panel remains open.
  clearPageFindRoleClipboard();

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

function sortTasksByWeekday(tasks) {
  // 兼容旧调用名：任务中心现按 dueDate + sortKey 排序
  return sortTasksForLane(tasks);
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
    titlePattern: String(source.titlePattern || "").trim().slice(0, 120),
    template: window.WeeklyReportTemplate.normalizeTemplate(source.template)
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
  const normalized = {
    id: row.id || reportItemId("row"),
    sourceTaskId: row.sourceTaskId || "",
    course: String(row.course || ""),
    school: String(row.school || ""),
    taskName: String(row.taskName || ""),
    progress: String(row.progress || "0%"),
    quantity: String(row.quantity ?? "1"),
    status: String(row.status || "未开始"),
    note: String(row.note || "")
  };
  // Cells stay absent until a custom column is filled, so unrelated saved rows keep their exact shape.
  if (row.cells !== undefined) {
    normalized.cells = Object.fromEntries(Object.entries(row.cells && typeof row.cells === "object" ? row.cells : {})
      .filter(([key]) => /^custom_[a-zA-Z0-9_-]+$/.test(key))
      .map(([key, value]) => [key, String(value ?? "")]));
  }
  return normalized;
}

function normalizeWeeklyReport(report = {}) {
  const periodKey = /^\d{4}-W\d{2}$/.test(String(report.periodKey || ""))
    ? String(report.periodKey)
    : currentReportPeriod();
  const normalized = {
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
  // Reports without a template stay legacy until the user applies one, so saving any other
  // report must not rewrite them into the new shape.
  if (report.template !== undefined) normalized.template = window.WeeklyReportTemplate.templateForReport(report);
  if (Array.isArray(report.backlogRows)) normalized.backlogRows = report.backlogRows.map(normalizeReportRow);
  return normalized;
}

function newWeeklyReport(periodKey = currentReportPeriod()) {
  return normalizeWeeklyReport({
    id: `report-${periodKey}`,
    periodKey,
    title: reportTitleForPeriod(periodKey),
    author: weeklyReportDefaults.author || "",
    dateRange: reportDateRangeForPeriod(periodKey),
    template: window.WeeklyReportTemplate.normalizeTemplate(weeklyReportDefaults.template),
    backlogRows: []
  });
}

function reportTableRows(report, table) {
  const rows = table === "backlog" ? report.backlogRows : report.rows;
  return Array.isArray(rows) ? rows : [];
}

function ensureReportTableRows(report, table) {
  if (table === "backlog" && !Array.isArray(report.backlogRows)) report.backlogRows = [];
  return reportTableRows(report, table);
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
    status: existingRow?.status ?? REPORT_STATUS_LABELS[task.status] ?? "未开始",
    note: existingRow?.note ?? task.note ?? "",
    cells: existingRow?.cells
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

function generateReportBacklogFromTasks(report) {
  const rows = Array.isArray(report.backlogRows) ? report.backlogRows : [];
  const existing = new Map(rows.filter((row) => row.sourceTaskId).map((row) => [row.sourceTaskId, row]));
  const tasks = weeklyTasks.filter((task) => {
    const period = String(task.periodKey || isoWeekKeyFromYmd(task.dueDate) || "");
    return !task.archived && /^\d{4}-W\d{2}$/.test(period) && period < report.periodKey
      && task.status !== "completed" && Number.parseFloat(taskReportProgress(task)) < 100;
  });
  const ids = new Set(tasks.map((task) => task.id));
  return [
    ...tasks.map((task) => reportRowFromTask(task, existing.get(task.id))),
    ...rows.filter((row) => !row.sourceTaskId || !ids.has(row.sourceTaskId)).map(normalizeReportRow)
  ];
}

function markWeeklyReportDirty() {
  weeklyReportDirty = true;
  if (elements.reportSaveState) elements.reportSaveState.textContent = "未保存";
}

function weeklyReportTableHtml(report, table = "work") {
  return window.WeeklyReportTemplate.tableHtml(report, table);
}

function weeklyReportTablePlainText(report, table = "work") {
  return window.WeeklyReportTemplate.tablePlainText(report, table);
}

function weeklyReportHtmlBody(report) {
  return window.WeeklyReportTemplate.htmlBody(report);
}

function weeklyReportHtmlDocument(report) {
  return window.WeeklyReportTemplate.htmlDocument(report);
}

function weeklyReportPlainText(report) {
  return window.WeeklyReportTemplate.plainText(report);
}

function weeklyReportMarkdown(report) {
  return window.WeeklyReportTemplate.markdown(report);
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
      <textarea data-report-field="text" rows="2" placeholder="填写内容" aria-label="第 ${index + 1} 项内容">${escapeHtml(item.text)}</textarea>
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
    <div class="report-history-item${report.periodKey === activeKey ? " active" : ""}" data-report-period="${escapeHtml(report.periodKey)}">
      <button class="report-history-open" type="button" data-report-history-action="open" aria-label="打开 ${escapeHtml(report.periodKey)} 周报">
        <strong>${escapeHtml(report.periodKey)}</strong>
        <span>${escapeHtml(report.title || "未命名周报")}</span>
        <em>${escapeHtml(report.author || "未填姓名")} · ${report.rows.length} 项</em>
      </button>
      <div class="report-history-actions">
        <button class="btn btn-ghost btn-sm" type="button" data-report-history-action="edit">编辑</button>
        <button class="report-remove-button" type="button" data-report-history-action="delete" aria-label="删除 ${escapeHtml(report.periodKey)} 周报">删除</button>
      </div>
    </div>`).join("");
}

function renderWeeklyReportTable(report, table, template) {
  const columns = template.columns[table];
  const rows = reportTableRows(report, table);
  const body = table === "backlog" ? elements.reportBacklogBody : elements.reportRowsBody;
  const head = table === "backlog" ? elements.reportBacklogHead : elements.reportWorkHead;
  head.innerHTML = `<tr>${columns.map((column) => `<th scope="col">${escapeHtml(column.label)}</th>`).join("")}<th scope="col" class="report-col-actions">操作</th></tr>`;
  body.closest("table").style.minWidth = `${Math.max(640, columns.length * 145 + 72)}px`;
  body.innerHTML = rows.length ? rows.map((row, index) => `
    <tr data-report-row-index="${index}" data-report-table="${table}">
      ${columns.map((column) => {
        const value = escapeHtml(window.WeeklyReportTemplate.cellValue(row, column));
        const label = escapeHtml(`第 ${index + 1} 行 ${column.label}`);
        return `<td>${column.id === "note" || column.id.startsWith("custom_")
          ? `<textarea data-report-field="${column.id}" rows="2" aria-label="${label}">${value}</textarea>`
          : `<input data-report-field="${column.id}" type="text" value="${value}" aria-label="${label}">`}</td>`;
      }).join("")}
      <td class="report-row-actions"><button class="report-remove-button" data-report-action="remove-row" type="button" aria-label="删除第 ${index + 1} 行">删除</button></td>
    </tr>`).join("") : `<tr class="report-empty-row"><td colspan="${columns.length + 1}"><div class="report-empty-line">暂无内容。可「从任务生成」或手动添加一行。</div></td></tr>`;
}

function renderWeeklyReportCenter() {
  if (!elements.weeklyReportView || !activeWeeklyReport) return;
  const report = normalizeWeeklyReport(activeWeeklyReport);
  activeWeeklyReport = report;
  const template = window.WeeklyReportTemplate.templateForReport(report);
  elements.reportPeriod.value = report.periodKey;
  elements.reportTitle.value = report.title;
  elements.reportAuthor.value = report.author;
  elements.reportRange.value = report.dateRange;
  const saved = weeklyReports.some((item) => item.periodKey === report.periodKey);
  elements.reportSaveState.textContent = weeklyReportDirty || !saved ? "未保存" : "已保存";
  elements.reportSave.textContent = saved ? "保存修改" : "保存草稿";
  elements.reportRowCount.textContent = `${report.rows.length} 项`;
  elements.reportTemplateStatus.textContent = template.version === 1 ? "旧版模板 · 原内容保留" : "使用此周报的模板快照";
  for (const [id, key] of [["work-title", "workTitle"], ["work-description", "workDescription"], ["nonquantified-title", "nonQuantifiedTitle"], ["backlog-title", "backlogTitle"], ["backlog-description", "backlogDescription"], ["issues-title", "issuesTitle"], ["issues-description", "issuesDescription"]]) {
    document.querySelector(`#report-${id}`).textContent = template[key];
  }
  elements.reportBacklogPanel.hidden = template.version === 1;
  elements.reportBacklogCount.textContent = `${reportTableRows(report, "backlog").length} 项`;
  renderReportHistoryList();
  renderWeeklyReportTable(report, "work", template);
  renderWeeklyReportTable(report, "backlog", template);
  renderReportTextList(elements.reportNonquantifiedList, report.nonQuantified, "nonquantified", "暂无补充事项，点击 + 添加");
  renderReportTextList(elements.reportIssuesList, report.issues, "issues", "暂无需求、卡点或疑问，点击 + 添加");
  renderWeeklyReportPreview();
  updateTopbarForActive(null);
}

let weeklyReportSaving = false;

function lockWeeklyReportControls() {
  const controls = [...(elements.weeklyReportView?.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)") || [])];
  controls.forEach((control) => { control.disabled = true; });
  return () => controls.forEach((control) => { control.disabled = false; });
}

async function persistWeeklyReport() {
  if (!weeklyReportsLoadedSuccessfully) {
    throw new Error("Weekly report data was not loaded successfully; refusing to overwrite it");
  }
  if (weeklyReportSaving) throw new Error("周报正在保存，请稍后重试");
  if (!activeWeeklyReport) return;
  const saved = normalizeWeeklyReport({ ...activeWeeklyReport, updatedAt: new Date().toISOString() });
  const next = [...weeklyReports.filter((report) => report.periodKey !== saved.periodKey), saved];
  weeklyReportSaving = true;
  const unlock = lockWeeklyReportControls();
  try {
    const written = await window.workbench.writeWeeklyReports(next.map(normalizeWeeklyReport));
    weeklyReports = written;
    activeWeeklyReport = normalizeWeeklyReport(saved);
    weeklyReportDirty = false;
    renderWeeklyReportCenter();
  } finally {
    weeklyReportSaving = false;
    unlock();
  }
}

async function deleteWeeklyReport(periodKey) {
  if (!weeklyReportsLoadedSuccessfully || weeklyReportSaving) throw new Error("周报尚未就绪，请稍后重试");
  if (!weeklyReports.some((report) => report.periodKey === periodKey)) return;
  const deletingCurrent = activeWeeklyReport?.periodKey === periodKey;
  const accepted = await confirmWeeklyReport(`删除 ${periodKey} 的已保存周报？${deletingCurrent && weeklyReportDirty ? "当前未保存的修改也将丢弃。" : ""}只删除周报，不会删除任务中心的任务。`);
  if (!accepted) return;
  weeklyReportSaving = true;
  const unlock = lockWeeklyReportControls();
  try {
    const next = weeklyReports.filter((report) => report.periodKey !== periodKey);
    const written = await window.workbench.writeWeeklyReports(next);
    weeklyReports = written;
    if (deletingCurrent) {
      activeWeeklyReport = newWeeklyReport(periodKey);
      weeklyReportDirty = false;
    }
    renderWeeklyReportCenter();
    if (deletingCurrent) elements.reportTitle?.focus();
  } finally {
    weeklyReportSaving = false;
    unlock();
  }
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
    activeWeeklyReport = normalizeWeeklyReport(weeklyReports.find((report) => report.periodKey === periodKey) || newWeeklyReport(periodKey));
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
  activeWeeklyReport = normalizeWeeklyReport(weeklyReports.find((report) => report.periodKey === periodKey) || newWeeklyReport(periodKey));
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

async function copyWeeklyReportTableToClipboard(table = "work") {
  if (!activeWeeklyReport) return;
  const result = await window.workbench.copyWeeklyReport({
    text: weeklyReportTablePlainText(activeWeeklyReport, table),
    html: weeklyReportTableHtml(activeWeeklyReport, table)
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

function confirmWeeklyReport(message) {
  const dialog = elements.reportConfirmDialog;
  if (dialog.open) return Promise.resolve(false);
  elements.reportConfirmMessage.textContent = message;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "accept"), { once: true });
    dialog.showModal();
  });
}

let weeklyReportTemplateDraft = null;
let weeklyReportTemplateSaving = false;

function renderWeeklyReportTemplateColumns() {
  const dialog = document.querySelector("#report-template-dialog");
  for (const table of ["work", "backlog"]) {
    const section = dialog.querySelector(`[data-template-table="${table}"]`);
    const columns = weeklyReportTemplateDraft.columns[table];
    section.querySelector("[data-template-columns-list]").innerHTML = columns.map((column, index) => `
      <div class="report-template-column" data-template-column-id="${column.id}">
        <input data-template-column-label type="text" maxlength="100" value="${escapeHtml(column.label)}" aria-label="第 ${index + 1} 列名称">
        <button class="btn btn-ghost btn-sm" data-template-column-action="up" type="button" aria-label="上移第 ${index + 1} 列" ${index === 0 ? "disabled" : ""}>上移</button>
        <button class="btn btn-ghost btn-sm" data-template-column-action="down" type="button" aria-label="下移第 ${index + 1} 列" ${index === columns.length - 1 ? "disabled" : ""}>下移</button>
        <button class="report-remove-button" data-template-column-action="remove" type="button" aria-label="移除第 ${index + 1} 列" ${columns.length === 1 ? "disabled" : ""}>移除</button>
      </div>`).join("");
    section.querySelector("[data-template-add-column]").disabled = columns.length >= 20;
  }
}

function setupWeeklyReportTemplateEvents() {
  const dialog = elements.reportTemplateDialog;
  document.querySelector("#report-confirm-cancel").addEventListener("click", () => elements.reportConfirmDialog.close("cancel"));
  document.querySelector("#report-confirm-accept").addEventListener("click", () => elements.reportConfirmDialog.close("accept"));
  elements.reportTemplateSettings.addEventListener("click", () => {
    weeklyReportTemplateDraft = window.WeeklyReportTemplate.normalizeTemplate(weeklyReportDefaults.template);
    dialog.querySelectorAll("[data-template-field]").forEach((field) => { field.value = weeklyReportTemplateDraft[field.dataset.templateField]; });
    document.querySelector("#report-template-error").textContent = "";
    renderWeeklyReportTemplateColumns();
    dialog.showModal();
  });
  document.querySelector("#report-template-cancel").addEventListener("click", () => { if (!weeklyReportTemplateSaving) dialog.close(); });
  dialog.addEventListener("cancel", (event) => { if (weeklyReportTemplateSaving) event.preventDefault(); });
  dialog.addEventListener("close", () => { weeklyReportTemplateDraft = null; });
  dialog.addEventListener("input", (event) => {
    if (!weeklyReportTemplateDraft || weeklyReportTemplateSaving) return;
    const field = event.target.dataset.templateField;
    if (field && Object.hasOwn(weeklyReportTemplateDraft, field) && field !== "columns") weeklyReportTemplateDraft[field] = event.target.value;
    const column = event.target.closest("[data-template-column-id]");
    const table = column?.closest("[data-template-table]")?.dataset.templateTable;
    if (column && table) weeklyReportTemplateDraft.columns[table].find((item) => item.id === column.dataset.templateColumnId).label = event.target.value;
  });
  dialog.addEventListener("click", (event) => {
    if (!weeklyReportTemplateDraft || weeklyReportTemplateSaving) return;
    const add = event.target.closest("[data-template-add-column]");
    if (add) {
      const table = add.dataset.templateAddColumn;
      const columns = weeklyReportTemplateDraft.columns[table];
      if (columns.length >= 20) return;
      const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      columns.push({ id, label: "自定义列" });
      renderWeeklyReportTemplateColumns();
      dialog.querySelector(`[data-template-column-id="${id}"] input`).focus();
      return;
    }
    const button = event.target.closest("[data-template-column-action]");
    if (!button) return;
    const row = button.closest("[data-template-column-id]");
    const table = row.closest("[data-template-table]").dataset.templateTable;
    const columns = weeklyReportTemplateDraft.columns[table];
    const index = columns.findIndex((column) => column.id === row.dataset.templateColumnId);
    const action = button.dataset.templateColumnAction;
    const target = action === "up" ? index - 1 : index + 1;
    if (action === "remove" && columns.length > 1) columns.splice(index, 1);
    else if (target >= 0 && target < columns.length) [columns[index], columns[target]] = [columns[target], columns[index]];
    renderWeeklyReportTemplateColumns();
    dialog.querySelector(`[data-template-table="${table}"] [data-template-column-id="${columns[Math.min(index, columns.length - 1)].id}"] input`).focus();
  });
  document.querySelector("#report-template-save").addEventListener("click", async () => {
    if (!weeklyReportTemplateDraft || weeklyReportTemplateSaving) return;
    const errorLabel = document.querySelector("#report-template-error");
    if (Object.values(weeklyReportTemplateDraft.columns).some((columns) => columns.some((column) => !column.label.trim()))) {
      errorLabel.textContent = "请填写所有列名称。";
      const empty = [...dialog.querySelectorAll("[data-template-column-label]")].find((input) => !input.value.trim());
      empty?.focus();
      return;
    }
    weeklyReportTemplateSaving = true;
    const controls = [...dialog.querySelectorAll("button:not(:disabled), textarea, input")];
    controls.forEach((control) => { control.disabled = true; });
    errorLabel.textContent = "正在保存…";
    try {
      await saveWeeklyReportDefaults({ template: weeklyReportTemplateDraft });
      dialog.close();
      showToast("默认模板已保存；已有周报不会自动更改", "success");
    } catch (error) {
      errorLabel.textContent = "模板保存失败，修改仍保留，请重试。";
    } finally {
      weeklyReportTemplateSaving = false;
      controls.forEach((control) => { control.disabled = false; });
    }
  });
  document.querySelector("#report-apply-template").addEventListener("click", async () => {
    if (!activeWeeklyReport) return;
    if (!await confirmWeeklyReport("将当前默认模板应用到这份周报？已填写内容保留，章节和可见列会按模板调整；保存后生效。")) return;
    activeWeeklyReport.template = window.WeeklyReportTemplate.normalizeTemplate(weeklyReportDefaults.template);
    if (activeWeeklyReport.template.version === 2) ensureReportTableRows(activeWeeklyReport, "backlog");
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
  });
}

function setupWeeklyReportEvents() {
  setupWeeklyReportTemplateEvents();
  elements.navWeeklyReport?.addEventListener("click", () => activateTab(WEEKLY_REPORT_ID));
  elements.reportGenerate?.addEventListener("click", () => {
    if (!activeWeeklyReport) return;
    const hadRows = Array.isArray(activeWeeklyReport.rows) && activeWeeklyReport.rows.length > 0;
    activeWeeklyReport.rows = generateReportRowsFromTasks(activeWeeklyReport);
    if (window.WeeklyReportTemplate.templateForReport(activeWeeklyReport).version === 2) {
      activeWeeklyReport.backlogRows = generateReportBacklogFromTasks(activeWeeklyReport);
    }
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
      elements.reportSaveState.textContent = "保存失败，修改未保存";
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
    const card = event.target.closest("[data-report-period]");
    if (!card || weeklyReportSaving) return;
    const deleting = event.target.closest('[data-report-history-action="delete"]');
    try {
      if (deleting) await deleteWeeklyReport(card.dataset.reportPeriod);
      else {
        await switchWeeklyReportPeriod(card.dataset.reportPeriod);
        elements.reportTitle.focus();
      }
    } catch (error) {
      elements.reportSaveState.textContent = deleting ? "删除失败，原周报已保留" : "切换前保存失败，修改未丢失";
      showToast(deleting ? "删除失败，原周报已保留" : "切换历史周报前保存失败", "error");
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
  document.querySelector("#report-add-backlog").addEventListener("click", () => {
    if (!activeWeeklyReport) return;
    ensureReportTableRows(activeWeeklyReport, "backlog").push(normalizeReportRow({ id: reportItemId("row") }));
    markWeeklyReportDirty();
    renderWeeklyReportCenter();
  });
  document.querySelector("#report-copy-backlog").addEventListener("click", async () => {
    try {
      await copyWeeklyReportTableToClipboard("backlog");
    } catch (error) {
      showToast("复制遗留表格失败", "error");
    }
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
      const table = row.dataset.reportTable === "backlog" ? "backlog" : "work";
      const target = reportTableRows(activeWeeklyReport, table)[index];
      if (!target || !window.WeeklyReportTemplate.templateForReport(activeWeeklyReport).columns[table].some((column) => column.id === key)) return;
      if (key.startsWith("custom_")) {
        target.cells = { ...target.cells, [key]: field.value };
      } else {
        target[key] = field.value;
      }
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
      const rows = row?.dataset.reportTable === "backlog"
        ? ensureReportTableRows(activeWeeklyReport, "backlog")
        : activeWeeklyReport.rows;
      if (!Number.isInteger(index) || index < 0 || index >= rows.length) return;
      rows.splice(index, 1);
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

  // The maintenance menu stays open while its actions run so the status line
  // next to them remains readable.
  elements.tokenboxMaintenance?.addEventListener("click", (event) => {
    event.stopPropagation();
    setTokenboxMenuOpen(elements.tokenboxMaintenanceMenu?.hidden !== false);
  });
  elements.tokenboxMaintenanceMenu?.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", () => setTokenboxMenuOpen(false));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (elements.tokenboxMaintenanceMenu?.hidden === false) {
      setTokenboxMenuOpen(false);
      elements.tokenboxMaintenance?.focus();
    }
  });

  const donutBody = elements.tokenboxDonutBody;
  donutBody?.addEventListener("pointerover", (event) => {
    const segment = event.target.closest?.("[data-tokenbox-segment]");
    if (segment) showTokenboxDonutTip(Number(segment.dataset.tokenboxSegment), event);
    else hideTokenboxDonutTip();
  });
  donutBody?.addEventListener("pointerleave", () => hideTokenboxDonutTip());

  elements.tokenboxEvidenceClose?.addEventListener("click", () => closeTokenboxEvidenceDialog());
  elements.tokenboxEvidenceDialog?.addEventListener("click", (event) => {
    if (event.target === elements.tokenboxEvidenceDialog) closeTokenboxEvidenceDialog();
  });
}

function setupHomeworkVarianceEvents() {
  elements.navHomeworkVariance?.addEventListener("click", () => activateTab(HOMEWORK_VARIANCE_ID));
}

function setupHomeworkInjectorEvents() {
  if (homeworkInjectorEventsBound) return;
  homeworkInjectorEventsBound = true;
  elements.navHomeworkInjector?.addEventListener("click", () => activateTab(HOMEWORK_INJECTOR_ID));
  elements.filePicker?.addEventListener("click", () => { void homeworkInjectorPickFiles(); });
  elements.clearFiles?.addEventListener("click", () => {
    homeworkInjectorSelectedFiles = [];
    renderHomeworkInjectorFileList();
  });
  elements.refreshModelsBtn?.addEventListener("click", () => { void homeworkInjectorLoadModels(); });
  elements.testLlmBtn?.addEventListener("click", () => { void homeworkInjectorTestLlm(); });
  elements.clearLlmBtn?.addEventListener("click", () => { void homeworkInjectorClearLlmKey(); });
  elements.runBtn?.addEventListener("click", () => { void runHomeworkInjector(); });
  elements.downloadRubricBtn?.addEventListener("click", () => downloadHomeworkInjectorRubric());
  elements.url?.addEventListener("input", homeworkInjectorCheckUrl);
  elements.type?.addEventListener("change", () => {
    homeworkInjectorToggleScoreMode();
    homeworkInjectorToggleContentMode();
  });
  elements.mode?.addEventListener("change", () => homeworkInjectorToggleContentMode());
  elements.contentMode?.addEventListener("change", () => homeworkInjectorToggleContentMode());
  elements.advancedOptions?.addEventListener("change", (event) => {
    if (event.target && event.target.matches && event.target.matches('input[name="scorePolicy"]')) {
      homeworkInjectorToggleScorePolicy();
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

// 名字叫 Visible，但原先遍历的是 weeklyTasks 全量（与当前筛选/专注视图无关），
// 每个任务各发一次 listTaskFiles，而主进程侧 tasks:list-files 是同步目录扫描。
// 实测 40 个任务目录（每个 8 文件 + 2 子目录各 5 文件）一次渲染要 693ms 同步 IO，
// 只扫专注视图下真正可见的 8 个则为 149ms。缓存比对发生在 IPC 返回之后，
// 省掉的是 DOM 重绘、省不掉目录扫描，所以必须在发起前就只取可见集合。
function scheduleVisibleArtifactRefresh(visibleTasks) {
  const targets = Array.isArray(visibleTasks) ? visibleTasks : weeklyTasks;
  for (const task of targets) {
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
  scheduleVisibleArtifactRefresh(visibleTasks);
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

function closeWorkbenchTab(id) {
  if (!id || tabs.length === 1) return false;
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
  renderTabs();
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

// 设置弹窗：左侧分类切换右侧内容。
// 扩展分类用的是独立的 settings-form（提交语义是「保存并加载扩展」，
// 且 HTML 不允许 form 嵌套），所以切换时整表单显隐，其余分类切换 pane。
function showSettingsCategory(category) {
  const target = category || "appearance";
  const isExtension = target === "extension";
  document.querySelectorAll(".settings-nav-item").forEach((item) => {
    const isActive = item.dataset.settingsCategory === target;
    item.classList.toggle("active", isActive);
    // aria-selected 给屏幕阅读器，.active 给视觉，两者必须同步
    item.setAttribute("aria-selected", isActive ? "true" : "false");
    // roving tabindex：只有选中项留在 Tab 序列里，Tab 一次跳过整个导航
    item.tabIndex = isActive ? 0 : -1;
  });
  if (elements.prefsForm) elements.prefsForm.hidden = isExtension;
  if (elements.settingsForm) elements.settingsForm.hidden = !isExtension;
  if (!isExtension) {
    document.querySelectorAll("#prefs-form .settings-pane").forEach((pane) => {
      pane.classList.toggle("active", pane.dataset.settingsPane === target);
    });
  }
}

async function loadExtensionsIntoSettings() {
  elements.extensionList.replaceChildren();
  const { entries, results } = await window.workbench.getExtensions();
  if (entries.length) entries.forEach(extensionRow);
  else extensionRow();
  renderExtensionResults(results);
  void refreshExtensionsForTab(activeTabId);
}

// 唯一的设置入口：应用内菜单和原生菜单都走这里。
// dialog 已打开时重复 showModal 会抛 InvalidStateError，所以先判断 open。
async function openSettings(category) {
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
    if (elements.prefPlatformMap) elements.prefPlatformMap.value = "";
  }
  try {
    await loadExtensionsIntoSettings();
  } catch {
    // 扩展读取失败不应挡住其他设置分类
  }
  showSettingsCategory(typeof category === "string" ? category : "appearance");
  if (!elements.prefsDialog.open) elements.prefsDialog.showModal();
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

// 设置入口：菜单项打开合并后的设置弹窗
elements.menuPrefsButton?.addEventListener("click", () => {
  elements.menuMorePop.classList.remove("open");
  void openSettings();
});
document.querySelectorAll(".settings-nav-item").forEach((item) =>
  item.addEventListener("click", () => showSettingsCategory(item.dataset.settingsCategory))
);
// 设置分类导航的键盘语义（WAI-ARIA tablist）：方向键在分类间移动并立即切换内容，
// Home / End 跳到首尾。配合 roving tabindex，Tab 键一次跳过整个导航进到内容区。
const settingsNav = document.querySelector(".settings-nav");
settingsNav?.addEventListener("keydown", (event) => {
  const navItems = [...settingsNav.querySelectorAll(".settings-nav-item")];
  const currentIndex = navItems.indexOf(event.target);
  if (currentIndex === -1) return;
  let nextIndex = currentIndex;
  // 纵向排布，但上下左右都支持，和常见桌面设置面板的手感一致
  if (event.key === "ArrowDown" || event.key === "ArrowRight") {
    nextIndex = (currentIndex + 1) % navItems.length;
  } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
    nextIndex = (currentIndex - 1 + navItems.length) % navItems.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = navItems.length - 1;
  } else {
    return;
  }
  // 阻止方向键滚动导航列和 Home / End 跳到页首页尾
  event.preventDefault();
  const nextItem = navItems[nextIndex];
  showSettingsCategory(nextItem.dataset.settingsCategory);
  // showSettingsCategory 已把 tabindex 切到新项上，这里再把焦点跟过去
  nextItem.focus();
});
document.querySelectorAll(".prefs-close").forEach((button) =>
  button.addEventListener("click", () => elements.prefsDialog.close())
);
elements.prefsForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  // 裁切像素：分类切换后该控件可能不可见，浏览器原生校验会静默失败，
  // 所以在这里显式校验，并把用户带回出问题的分类。
  const cropPixels = Number(elements.prefCropPixels.value);
  if (!Number.isFinite(cropPixels) || cropPixels < 1 || cropPixels > 2000) {
    showSettingsCategory("image");
    setPrefsFeedback("裁切像素需为 1-2000 之间的数字", "error");
    return;
  }
  // platformFieldMap：空白视为清空；非法 JSON 阻止保存并提示，不污染偏好
  let platformFieldMap = {};
  const rawMap = elements.prefPlatformMap?.value.trim();
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("需为对象");
      platformFieldMap = parsed;
    } catch (error) {
      showSettingsCategory("advanced");
      setPrefsFeedback(`平台字段映射 JSON 格式错误：${error.message}`, "error");
      return;
    }
  }
  const weeklyReportDefaultsNext = normalizeWeeklyReportDefaults({
    ...weeklyReportDefaults,
    author: elements.prefReportAuthor?.value || "",
    titlePattern: elements.prefReportTitlePattern?.value || ""
  });
  let savedPrefs;
  try {
    savedPrefs = await window.workbench.setWorkbenchPrefs({
      theme: applyWorkbenchTheme(elements.prefTheme.value),
      cropSide: elements.prefCropSide.value,
      cropPixels,
      platformFieldMap,
      weeklyReportDefaults: weeklyReportDefaultsNext,
    });
  } catch (error) {
    console.error("保存工作台偏好失败:", error);
    setPrefsFeedback("保存失败，偏好文件未被修改，请重试", "error");
    return;
  }
  weeklyReportDefaults = normalizeWeeklyReportDefaults(savedPrefs?.weeklyReportDefaults || weeklyReportDefaultsNext);
  elements.prefsDialog.close();
  showToast("设置已保存", "success");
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
// ============ 共享模型选择器（P1）：按钮 + 搜索/分族/top10/显示全部/非对话开关 ============
// W0：工具调用实测标注 —— 与 model-catalog.js 的 model.toolSupport 对齐；仅渲染文本符号 + title 提示，
// 样式复用既有最小内联 class（本任务不加 style.css 规则）；未知/缺省不渲染。
const TOOL_SUPPORT_MARKS = new Map([
  ["verified", `<span class="agent-tool-mark agent-tool-mark-star" title="实测支持工具调用（一级推荐）">⭐</span>`],
  ["supported", `<span class="agent-tool-mark" title="实测支持工具调用">✓</span>`],
  ["unsupported", `<span class="agent-tool-mark agent-tool-mark-warn" title="实测不支持/不稳定，不建议用于工具调用">⚠</span>`]
]);
function createModelPicker({ button, panel, onSelect }) {
  if (!button || !panel) return null;
  const helpersRef = window.ModelPickerHelpers;
  let catalog = null;
  let currentId = "";
  let query = "";
  let expanded = {};
  let showNonChat = false;
  let listEl = null;
  let searchEl = null;

  function labelFor(id) {
    return helpersRef && catalog ? helpersRef.findModelLabel(catalog, id) : String(id || "");
  }
  function syncButton() {
    button.textContent = currentId ? labelFor(currentId) : button.dataset.placeholder || "选择模型";
  }
  function setCatalog(nextCatalog) {
    catalog = nextCatalog && Array.isArray(nextCatalog.families) ? nextCatalog : null;
    syncButton();
    if (!panel.hidden) renderList();
  }
  function setCurrent(id) {
    currentId = String(id || "");
    syncButton();
  }
  function close() {
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
  // 稳定骨架：搜索输入框只建一次、永不重建（在 input 事件里替换焦点元素会把在途的输入法组合文本
  // 重新插入到新元素上，造成逐键翻倍/查询串损坏）；输入事件只重渲染下方列表容器。
  function ensureSkeleton() {
    if (listEl) return;
    // role="option" 必须有 listbox 父级才有效，否则屏幕阅读器不把这些按钮当选项播报
    panel.innerHTML = `<div class="agent-picker-search"><input type="search" class="agent-picker-input" placeholder="搜索模型…" aria-label="搜索模型" /></div><div class="agent-picker-list" role="listbox" aria-label="可选模型"></div>`;
    searchEl = panel.querySelector(".agent-picker-input");
    listEl = panel.querySelector(".agent-picker-list");
    searchEl.addEventListener("input", () => {
      query = searchEl.value;
      renderList();
    });
    listEl.addEventListener("click", (event) => {
      const item = event.target.closest(".agent-picker-item");
      if (item?.dataset.modelId) {
        setCurrent(item.dataset.modelId);
        close();
        onSelect?.(item.dataset.modelId);
        return;
      }
      const more = event.target.closest(".agent-picker-more");
      if (more?.dataset.expand) {
        expanded = { ...expanded, [more.dataset.expand]: true };
        renderList();
      }
    });
    listEl.addEventListener("change", (event) => {
      if (event.target.classList.contains("agent-picker-nonchat")) {
        showNonChat = event.target.checked;
        renderList();
      }
    });
  }
  function renderList() {
    if (!helpersRef || !catalog || !listEl) return;
    const view = helpersRef.buildPickerView(catalog, { query, expanded, showNonChat });
    const rows = [];
    if (!view.families.length) rows.push(`<div class="agent-picker-empty">没有匹配的模型</div>`);
    for (const family of view.families) {
      rows.push(`<div class="agent-picker-family"><span>${escapeHtml(family.label)}</span><small>${family.total}</small></div>`);
      for (const model of family.visible) {
        const active = model.id === currentId ? " active" : "";
        const mark = TOOL_SUPPORT_MARKS.get(model.toolSupport) || "";
        // aria-selected 给屏幕阅读器，.active 给视觉，两者必须同步（原先选中态只有颜色）
        rows.push(`<button type="button" class="agent-picker-item${active}" data-model-id="${escapeAttr(model.id)}" role="option" aria-selected="${model.id === currentId ? "true" : "false"}">${escapeHtml(model.displayName || model.id)}${mark}</button>`);
      }
      if (family.hiddenCount > 0) {
        rows.push(`<button type="button" class="agent-picker-more" data-expand="${escapeAttr(family.key)}">显示全部（还有 ${family.hiddenCount} 个）</button>`);
      }
    }
    if (!view.searching) {
      rows.push(`<label class="agent-picker-toggle"><input type="checkbox" class="agent-picker-nonchat" ${showNonChat ? "checked" : ""}/> 显示非对话模型</label>`);
    }
    listEl.innerHTML = rows.join("");
  }
  function open() {
    if (!catalog) return;
    ensureSkeleton();
    query = "";
    if (searchEl) searchEl.value = "";
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    renderList();
    searchEl?.focus();
  }
  button.addEventListener("click", () => { if (panel.hidden) open(); else close(); });
  document.addEventListener("click", (event) => {
    if (panel.hidden) return;
    if (panel.contains(event.target) || button.contains(event.target)) return;
    close();
  });
  // 原先只能靠鼠标点外部关闭：键盘用户打开后无法退出，焦点还留在已隐藏的面板里。
  // 写法对齐本文件 tokenbox 维护菜单（Escape 关闭 + 焦点归还触发按钮）。
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
    button.focus();
  });
  return { setCatalog, setCurrent, getCurrent: () => currentId, open, close };
}

// ============ 技能选择器（M1-F5）：会话级 Skills 勾选（技能 · N），骨架与模型选择器一致 ============
function createSkillPicker({ button, panel }) {
  if (!button || !panel) return null;
  let listEl = null;
  let searchEl = null;
  let loadError = "";
  let importedNames = new Set();

  function selectedNames() {
    return Array.isArray(agentChatState.session?.skills) ? agentChatState.session.skills : [];
  }
  function syncButton() {
    const count = selectedNames().length;
    button.textContent = count ? `技能 · ${count}` : "技能";
  }
  function close() {
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
  // 稳定骨架：搜索输入框只建一次、永不重建（同模型选择器的输入法防抖教训），输入只重渲染列表容器
  function ensureSkeleton() {
    if (listEl) return;
    panel.innerHTML = `<div class="agent-picker-search"><input type="search" class="agent-picker-input" placeholder="搜索技能…" aria-label="搜索技能" /></div><div class="agent-skills-actions"><button type="button" class="btn btn-ghost btn-sm agent-skill-import">导入 Skill</button><span class="agent-skills-help">导入后仍需勾选，下一条消息生效</span></div><div class="agent-picker-list"></div>`;
    searchEl = panel.querySelector(".agent-picker-input");
    listEl = panel.querySelector(".agent-picker-list");
    searchEl.addEventListener("input", () => {
      agentChatState.skillQuery = searchEl.value;
      renderList();
    });
    listEl.addEventListener("change", (event) => {
      const box = event.target.closest(".agent-skills-check");
      if (box) void toggleSkill(box.dataset.skillName || "", box.checked);
    });
    listEl.addEventListener("click", (event) => {
      const remove = event.target.closest(".agent-skill-remove");
      if (remove) void removeSkill(remove.dataset.skillName || "");
    });
    panel.querySelector(".agent-skill-import")?.addEventListener("click", () => { void importSkill(); });
  }
  function renderList() {
    if (!listEl) return;
    const skills = Array.isArray(agentChatState.availableSkills) ? agentChatState.availableSkills : [];
    const query = String(agentChatState.skillQuery || "").trim().toLowerCase();
    const selected = new Set(selectedNames());
    const hasSession = Boolean(agentChatState.session?.id);
    const visible = skills.filter((skill) => {
      if (!query) return true;
      return String(skill?.name || "").toLowerCase().includes(query)
        || String(skill?.displayName || "").toLowerCase().includes(query)
        || String(skill?.description || "").toLowerCase().includes(query);
    });
    const rows = [];
    if (!hasSession) rows.push(`<div class="agent-picker-empty">先发送一条消息创建会话</div>`);
    if (loadError) rows.push(`<div class="agent-picker-empty">${escapeHtml(loadError)}</div>`);
    if (!visible.length && !loadError) {
      rows.push(`<div class="agent-picker-empty">${skills.length ? "没有匹配的技能" : "没有可用技能"}</div>`);
    }
    for (const skill of visible) {
      // name = 目录名（唯一 ID，checkbox/提交/勾选态一律用它）；displayName 与目录名错位时仅作展示
      const name = String(skill?.name || "");
      const label = String(skill?.displayName || "") || name;
      const checked = selected.has(name) ? " checked" : "";
      const disabled = hasSession ? "" : " disabled";
      const desc = String(skill?.description || "");
      const imported = importedNames.has(name);
      rows.push(`<label class="agent-skills-item"><input type="checkbox" class="agent-skills-check" data-skill-name="${escapeAttr(name)}"${checked}${disabled}/><span class="agent-skills-text"><span class="agent-skills-label">${escapeHtml(label)}${imported ? " · 已导入" : ""}</span>${desc ? `<span class="agent-skills-desc">${escapeHtml(desc)}</span>` : ""}</span>${imported ? `<button type="button" class="btn btn-ghost btn-sm agent-skill-remove" data-skill-name="${escapeAttr(name)}">删除</button>` : ""}</label>`);
    }
    listEl.innerHTML = rows.join("");
  }
  async function refreshSkills() {
    loadError = "";
    try {
      const [availableResult, importedResult] = await Promise.all([
        window.workbench.agentGetAvailableSkills(),
        window.workbench.agentListImportedSkills?.() || Promise.resolve({ ok: true, skills: [] })
      ]);
      if (availableResult?.ok) {
        agentChatState.availableSkills = Array.isArray(availableResult.skills) ? availableResult.skills : [];
      } else {
        agentChatState.availableSkills = [];
        loadError = String(availableResult?.error || "技能列表不可用");
      }
      importedNames = new Set(importedResult?.ok && Array.isArray(importedResult.skills) ? importedResult.skills.map((skill) => skill.name) : []);
    } catch {
      agentChatState.availableSkills = [];
      importedNames = new Set();
      loadError = "技能列表不可用";
    }
    if (!panel.hidden) renderList();
  }
  async function importSkill() {
    const picked = await window.workbench.agentPickSkill?.().catch(() => null);
    if (!picked?.ok || picked.cancelled || !picked.path) return;
    const result = await window.workbench.agentImportSkill?.(picked.path).catch(() => null);
    if (!result?.ok) {
      showToast(`导入 Skill 失败：${result?.error || "未知错误"}`, "error");
      return;
    }
    showToast(`已导入 Skill：${result.skill?.name || "Skill"}`, "success");
    agentChatState.skillQuery = "";
    if (searchEl) searchEl.value = "";
    await refreshSkills();
  }
  async function removeSkill(name) {
    if (!name || !window.confirm(`删除已导入 Skill「${name}」？`)) return;
    const result = await window.workbench.agentRemoveSkill?.(name).catch(() => null);
    if (!result?.ok) {
      showToast(`删除 Skill 失败：${result?.error || "未知错误"}`, "error");
      return;
    }
    if (agentChatState.session?.skills?.includes(name)) {
      await toggleSkill(name, false);
    }
    showToast(`已删除 Skill：${name}`, "success");
    await refreshSkills();
  }
  async function toggleSkill(name, checked) {
    const sessionId = agentChatState.session?.id || "";
    if (!sessionId) {
      showToast("先发送一条消息创建会话", "error");
      renderList();
      return;
    }
    const current = selectedNames();
    const next = checked ? [...current.filter((item) => item !== name), name] : current.filter((item) => item !== name);
    const result = await window.workbench.agentSetSessionSkills(sessionId, next).catch(() => null);
    if (!result?.ok) {
      showToast(`技能更新失败：${result?.error || "未知错误"}`, "error");
      renderList();
      return;
    }
    if (agentChatState.session) {
      agentChatState.session.skills = Array.isArray(result.skills) ? result.skills : next;
    }
    syncButton();
  }
  async function open() {
    ensureSkeleton();
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    agentChatState.skillQuery = "";
    if (searchEl) searchEl.value = "";
    renderList();
    await refreshSkills();
    searchEl?.focus();
  }
  // 会话切换/删除后同步按钮文案；面板打开时列表勾选态也跟随刷新
  function syncSession() {
    syncButton();
    if (!panel.hidden) renderList();
  }
  button.addEventListener("click", () => { if (panel.hidden) void open(); else close(); });
  document.addEventListener("click", (event) => {
    if (panel.hidden) return;
    if (panel.contains(event.target) || button.contains(event.target)) return;
    close();
  });
  // 同模型选择器：原先只能点外部关闭，键盘用户打开后无法退出。
  // 技能项用的是原生 label + checkbox，勾选态已由原生语义表达，故只补 Escape，不加 ARIA 角色。
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
    button.focus();
  });
  return { syncButton, syncSession, close };
}

// ============ 记忆面板（M1-F6）：跨会话记忆的查看/新增/删除（列表来自 userData 同源 manager） ============
let agentMemoryBound = false;

function memoryKeyOf(memory) {
  return `${String(memory?.type || "")}/${String(memory?.name || "")}`;
}

function memoryDateLabel(metadata) {
  const updated = metadata && metadata.updated ? new Date(metadata.updated) : null;
  return updated && !Number.isNaN(updated.getTime()) ? updated.toLocaleString() : "";
}

// 稳定骨架：只建一次（含表单控件），后续操作只重渲染列表容器，输入中的草稿不丢
function ensureAgentMemoryPanelSkeleton() {
  const panel = elements.agentMemoryPanel;
  if (!panel || panel.dataset.skeleton === "1") return;
  panel.dataset.skeleton = "1";
  panel.innerHTML = `
    <div class="agent-memory-head">
      <strong class="agent-memory-title">跨会话记忆</strong>
      <span id="agent-memory-stats" class="agent-memory-stats">—</span>
      <button id="agent-memory-refresh" class="btn btn-ghost btn-sm" type="button">刷新</button>
    </div>
    <div id="agent-memory-error" class="agent-memory-error" hidden></div>
    <div id="agent-memory-list" class="agent-memory-list"></div>
    <div class="agent-memory-add">
      <div class="agent-memory-add-row">
        <select id="agent-memory-type" class="agent-memory-select" aria-label="记忆类型">
          <option value="user">user</option>
          <option value="project">project</option>
          <option value="task">task</option>
        </select>
        <input id="agent-memory-name" class="agent-memory-input" type="text" maxlength="60" placeholder="名称（kebab-case，如 demo-note）" aria-label="记忆名称" />
      </div>
      <textarea id="agent-memory-content" class="agent-memory-textarea" rows="3" maxlength="8000" placeholder="记忆内容（Markdown；下次会话会带进系统提示）" aria-label="记忆内容"></textarea>
      <div class="agent-memory-add-actions">
        <button id="agent-memory-save" class="btn btn-teal btn-sm" type="button">保存</button>
      </div>
    </div>`;
}

function renderAgentMemoryStats() {
  const statsEl = document.querySelector("#agent-memory-stats");
  if (!statsEl) return;
  const stats = agentChatState.memoryStats;
  if (!stats) {
    statsEl.textContent = `${agentChatState.memories.length} 条`;
    return;
  }
  const byType = stats.byType || {};
  statsEl.textContent = `${stats.total} 条（user ${byType.user || 0} / project ${byType.project || 0} / task ${byType.task || 0}）`;
}

function renderAgentMemoryList() {
  const listEl = document.querySelector("#agent-memory-list");
  const errorEl = document.querySelector("#agent-memory-error");
  if (!listEl || !errorEl) return;
  errorEl.hidden = !agentChatState.memoryError;
  errorEl.textContent = agentChatState.memoryError || "";
  const memories = agentChatState.memories;
  if (!memories.length) {
    listEl.innerHTML = `<div class="agent-memory-empty">还没有记忆。Agent 可用 write_memory 工具写入，也可在下方手动保存。</div>`;
    return;
  }
  // 动态内容全部 escape（内容来自模型/文件，防范注入）
  listEl.innerHTML = memories.map((memory) => {
    const type = String(memory?.type || "");
    const name = String(memory?.name || "");
    const key = memoryKeyOf(memory);
    const content = String(memory?.content || "").trim();
    const expanded = Boolean(agentChatState.memoryExpanded[key]);
    const expandable = content.length > 300;
    const preview = expanded ? content : content.slice(0, 300);
    const stamp = memoryDateLabel(memory?.metadata);
    return `<div class="agent-memory-item" data-memory-key="${escapeAttr(key)}">
      <div class="agent-memory-item-head">
        <span class="agent-memory-badge agent-memory-badge-${escapeAttr(type)}">${escapeHtml(type)}</span>
        <span class="agent-memory-item-name">${escapeHtml(name)}</span>
        <span class="agent-memory-updated">${escapeHtml(stamp)}</span>
        ${expandable ? `<button type="button" class="agent-memory-expand" data-memory-expand="${escapeAttr(key)}">${expanded ? "收起" : "展开"}</button>` : ""}
        <button type="button" class="agent-memory-delete" data-memory-delete="${escapeAttr(key)}" title="删除该记忆">删除</button>
      </div>
      <div class="agent-memory-preview${expanded ? " agent-memory-preview-full" : ""}">${escapeHtml(preview)}${!expanded && expandable ? "…" : ""}</div>
    </div>`;
  }).join("");
}

async function refreshAgentMemories() {
  let error = "";
  let memories = [];
  try {
    const [loaded, stats] = await Promise.all([
      window.workbench.agentLoadMemories({}),
      window.workbench.agentGetMemoriesStats()
    ]);
    if (loaded?.ok) memories = Array.isArray(loaded.memories) ? loaded.memories : [];
    else error = String(loaded?.error || "记忆列表不可用");
    if (stats?.ok) agentChatState.memoryStats = stats.stats || null;
    else if (!error) error = String(stats?.error || "记忆统计不可用");
  } catch {
    error = "记忆列表不可用";
  }
  memories.sort((a, b) => new Date(b?.metadata?.updated || 0) - new Date(a?.metadata?.updated || 0));
  agentChatState.memories = memories;
  agentChatState.memoryError = error;
  renderAgentMemoryList();
  renderAgentMemoryStats();
}

async function saveAgentMemory() {
  const typeEl = document.querySelector("#agent-memory-type");
  const nameEl = document.querySelector("#agent-memory-name");
  const contentEl = document.querySelector("#agent-memory-content");
  const saveBtn = document.querySelector("#agent-memory-save");
  const type = String(typeEl?.value || "user");
  const name = String(nameEl?.value || "").trim();
  const content = String(contentEl?.value || "").trim();
  if (!name) { showToast("请填写记忆名称", "error"); return; }
  if (!content) { showToast("请填写记忆内容", "error"); return; }
  if (saveBtn) saveBtn.disabled = true;
  try {
    const result = await window.workbench.agentWriteMemory({ type, name, content }).catch(() => null);
    if (!result?.ok) {
      showToast(`保存失败：${result?.error || "未知错误"}`, "error");
      return;
    }
    if (nameEl) nameEl.value = "";
    if (contentEl) contentEl.value = "";
    await refreshAgentMemories();
    const normalized = String(result.id || "").startsWith(`${type}-`) ? String(result.id).slice(type.length + 1) : "";
    showToast(normalized && normalized !== name ? `已保存：${normalized}（名称已规范化为 kebab-case）` : `已保存记忆：${normalized || name}`, "success");
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function deleteAgentMemory(type, name) {
  if (!type || !name) return;
  if (!window.confirm(`删除记忆「${type}/${name}」？此操作不可撤销。`)) return;
  const result = await window.workbench.agentDeleteMemory(type, name).catch(() => null);
  if (!result?.ok) {
    showToast(`删除失败：${result?.error || "未知错误"}`, "error");
    return;
  }
  delete agentChatState.memoryExpanded[`${type}/${name}`];
  await refreshAgentMemories();
}

function openAgentMemoryPanel() {
  const panel = elements.agentMemoryPanel;
  if (!panel) return;
  ensureAgentMemoryPanelSkeleton();
  panel.hidden = false;
  elements.agentMemoryButton?.setAttribute("aria-expanded", "true");
  void refreshAgentMemories();
}

function closeAgentMemoryPanel() {
  const panel = elements.agentMemoryPanel;
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  elements.agentMemoryButton?.setAttribute("aria-expanded", "false");
}

function initAgentMemoryPanel() {
  if (agentMemoryBound) return;
  const button = elements.agentMemoryButton;
  const panel = elements.agentMemoryPanel;
  if (!button || !panel) return;
  agentMemoryBound = true;
  button.addEventListener("click", () => { if (panel.hidden) openAgentMemoryPanel(); else closeAgentMemoryPanel(); });
  // 事件委托：刷新/保存/展开/删除（列表会整体重渲染，委托挂在不重建的面板上）
  panel.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("#agent-memory-refresh")) { void refreshAgentMemories(); return; }
    if (target.closest("#agent-memory-save")) { void saveAgentMemory(); return; }
    const expandBtn = target.closest("[data-memory-expand]");
    if (expandBtn) {
      const key = String(expandBtn.dataset.memoryExpand || "");
      if (key) {
        agentChatState.memoryExpanded[key] = !agentChatState.memoryExpanded[key];
        renderAgentMemoryList();
      }
      return;
    }
    const delBtn = target.closest("[data-memory-delete]");
    if (delBtn) {
      const key = String(delBtn.dataset.memoryDelete || "");
      const slash = key.indexOf("/");
      if (slash > 0) void deleteAgentMemory(key.slice(0, slash), key.slice(slash + 1));
    }
  });
  document.addEventListener("click", (event) => {
    if (panel.hidden) return;
    if (panel.contains(event.target) || button.contains(event.target)) return;
    closeAgentMemoryPanel();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeAgentMemoryPanel();
  });
}
initAgentMemoryPanel();

let agentOpsBound = false;
function initAgentOpsPanel() {
  if (agentOpsBound) return;
  const button = elements.agentOpsButton;
  const panel = elements.agentOpsPanel;
  if (!button || !panel) return;
  agentOpsBound = true;
  button.addEventListener("click", toggleAgentOpsPanel);
  // 搜索框回车等同点击搜索按钮。
  panel.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key !== "Enter" || !target?.closest("[data-agent-search-input]")) return;
    event.preventDefault();
    void runAgentOpsSearch(target.value || "");
  });
  panel.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("[data-agent-ops-refresh]")) { void refreshAgentOpsPanel(); return; }
    if (target.closest("[data-agent-search-submit]")) {
      const input = panel.querySelector("[data-agent-search-input]");
      void runAgentOpsSearch(input?.value || "");
      return;
    }
    const cancel = target.closest("[data-agent-cancel-child]");
    if (cancel?.dataset.agentCancelChild) {
      void window.workbench.agentCancelSubagent(cancel.dataset.agentCancelChild).then(() => refreshAgentOpsPanel());
      return;
    }
    const revert = target.closest("[data-agent-revert-change]");
    if (revert?.dataset.agentRevertChange) {
      void revertAgentFileChange(revert.dataset.agentRevertChange);
      return;
    }
    if (target.closest("[data-agent-export-timeline]")) {
      void window.workbench.agentExportTimeline(agentChatState.runId || "").then((result) => {
        if (result?.ok) showToast("Agent 时间线已导出", "success");
        else if (!result?.cancelled) showToast(result?.error || "导出失败", "error");
      });
    }
  });
}
initAgentOpsPanel();

// ============ 上下文控制面板（M1-F7）：窗口预设 + 当前占用 + 立即压缩 ============
let agentContextBound = false;

// 预设兜底（agentGetContextPresets IPC 不可用时）：与 agent-context-manager 的 CONTEXT_PRESETS 同值
const AGENT_CONTEXT_PRESETS_FALLBACK = [
  { key: "small", name: "小 (128k)", totalTokens: 128000 },
  { key: "medium", name: "中 (256k)", totalTokens: 256000 },
  { key: "large", name: "大 (512k)", totalTokens: 512000 },
  { key: "xlarge", name: "超大 (1M)", totalTokens: 1000000 }
];

// 稳定骨架：只建一次；后续刷新只改内容，重复打开不重建
function ensureAgentContextPanelSkeleton() {
  const panel = elements.agentContextPanel;
  if (!panel || panel.dataset.skeleton === "1") return;
  panel.dataset.skeleton = "1";
  panel.innerHTML = `
    <div class="agent-context-head">
      <strong class="agent-context-title">上下文</strong>
      <span id="agent-context-usage" class="agent-context-usage">—</span>
      <button id="agent-context-refresh" class="btn btn-ghost btn-sm" type="button">刷新</button>
    </div>
    <div class="agent-context-row">
      <label class="agent-context-label" for="agent-context-preset">窗口大小</label>
      <select id="agent-context-preset" class="agent-context-select" aria-label="上下文窗口大小"></select>
    </div>
    <div id="agent-context-stats" class="agent-context-stats"></div>
    <div class="agent-context-actions">
      <button id="agent-context-compact" class="btn btn-teal btn-sm" type="button">立即压缩</button>
      <span id="agent-context-note" class="agent-context-note"></span>
    </div>`;
}

function renderAgentContextPanel() {
  const panel = elements.agentContextPanel;
  if (!panel || panel.dataset.skeleton !== "1") return;
  const session = agentChatState.session;
  const windowSize = Number(session?.contextConfig?.windowSize) || 256000;
  const select = panel.querySelector("#agent-context-preset");
  if (select && select.dataset.loaded === "1") select.value = String(windowSize);
  const usageEl = panel.querySelector("#agent-context-usage");
  if (usageEl) usageEl.textContent = `${Math.round(agentChatState.contextTokens)} / ${windowSize} tokens`;
  const statsEl = panel.querySelector("#agent-context-stats");
  const stats = agentChatState.contextStats;
  if (statsEl) {
    if (!session) statsEl.textContent = "先打开或创建会话";
    else if (!stats) statsEl.textContent = "占用统计不可用";
    else statsEl.textContent = `已用 ${Math.round(stats.currentUsage)} / ${stats.totalBudget} tokens（${Number(stats.utilization || 0).toFixed(1)}%）· 压缩阈值 ${stats.compressionThreshold}`;
  }
  const noteEl = panel.querySelector("#agent-context-note");
  if (noteEl) noteEl.textContent = stats?.shouldCompress ? "已超过压缩阈值，可立即压缩" : "";
}

// 打开/刷新面板：预设下拉优先经 IPC 读取（失败回落同值硬编码）；统计来自 agentGetContextStats
async function refreshAgentContextPanel() {
  const panel = elements.agentContextPanel;
  if (!panel || panel.dataset.skeleton !== "1") return;
  const select = panel.querySelector("#agent-context-preset");
  if (select && select.dataset.loaded !== "1") {
    let presets = AGENT_CONTEXT_PRESETS_FALLBACK;
    try {
      const result = await window.workbench.agentGetContextPresets();
      if (result?.ok && Array.isArray(result.presets) && result.presets.length) presets = result.presets;
    } catch {}
    select.innerHTML = presets
      .map((preset) => `<option value="${escapeAttr(String(preset.totalTokens))}">${escapeHtml(String(preset.name || preset.totalTokens))}</option>`)
      .join("");
    select.dataset.loaded = "1";
  }
  agentChatState.contextStats = null;
  const sessionId = agentChatState.session?.id || "";
  if (sessionId) {
    try {
      const result = await window.workbench.agentGetContextStats(sessionId);
      if (result?.ok) agentChatState.contextStats = result.stats || null;
    } catch {}
  }
  renderAgentContextPanel();
}

// 切换窗口预设：落盘（agent:set-context-window）后同步本地 session 与 meter 口径
async function applyAgentContextWindow(windowSize) {
  const sessionId = agentChatState.session?.id || "";
  if (!sessionId) {
    showToast("先打开或创建会话", "error");
    renderAgentContextPanel();
    return;
  }
  const size = Number(windowSize);
  if (![128000, 256000, 512000, 1000000].includes(size)) return;
  const result = await window.workbench.agentSetContextWindow(sessionId, size).catch(() => null);
  if (!result?.ok) {
    showToast(`窗口设置失败：${result?.error || "未知错误"}`, "error");
    renderAgentContextPanel();
    return;
  }
  const next = Number(result.windowSize) || size;
  if (agentChatState.session) agentChatState.session.contextConfig = { windowSize: next };
  agentChatState.budget = next;
  renderAgentContextMeter();
  renderAgentContextPanel();
  showToast(`上下文窗口已切换为 ${Math.round(next / 1000)}k`, "success");
}

// 立即压缩：force 语义（跳过 70% 阈值检查）；成功后重开会话刷新消息（含摘要块）与 meter
async function compactAgentSession() {
  const sessionId = agentChatState.session?.id || "";
  if (!sessionId) {
    showToast("先打开或创建会话", "error");
    return;
  }
  const button = elements.agentContextPanel?.querySelector("#agent-context-compact");
  if (button) button.disabled = true;
  try {
    const result = await window.workbench.agentCompactSession(sessionId).catch(() => null);
    if (!result?.ok) {
      showToast(`压缩失败：${result?.error || "未知错误"}`, "error");
      setAgentChatStatus("压缩失败，历史保持不变");
      return;
    }
    if (result.compressed === false) {
      setAgentChatStatus("无需压缩：历史已在保留窗口内");
      return;
    }
    const rounds = Number(result.stats?.compressedRounds) || 0;
    setAgentChatStatus(`已压缩 ${rounds} 条历史`);
    showToast(`已压缩 ${rounds} 条历史`, "success");
    await openAgentSession(sessionId);
    await refreshAgentContextPanel();
  } finally {
    if (button) button.disabled = false;
  }
}

function openAgentContextPanel() {
  const panel = elements.agentContextPanel;
  if (!panel) return;
  ensureAgentContextPanelSkeleton();
  panel.hidden = false;
  elements.agentContextButton?.setAttribute("aria-expanded", "true");
  void refreshAgentContextPanel();
}

function closeAgentContextPanel() {
  const panel = elements.agentContextPanel;
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  elements.agentContextButton?.setAttribute("aria-expanded", "false");
}

function initAgentContextPanel() {
  if (agentContextBound) return;
  const button = elements.agentContextButton;
  const panel = elements.agentContextPanel;
  if (!button || !panel) return;
  agentContextBound = true;
  button.addEventListener("click", () => { if (panel.hidden) openAgentContextPanel(); else closeAgentContextPanel(); });
  // 事件委托：刷新/立即压缩（骨架只建一次，按钮不重建）
  panel.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("#agent-context-refresh")) { void refreshAgentContextPanel(); return; }
    if (target.closest("#agent-context-compact")) void compactAgentSession();
  });
  panel.addEventListener("change", (event) => {
    const target = event.target;
    if (target instanceof HTMLSelectElement && target.id === "agent-context-preset") {
      void applyAgentContextWindow(Number(target.value));
    }
  });
  document.addEventListener("click", (event) => {
    if (panel.hidden) return;
    if (panel.contains(event.target) || button.contains(event.target)) return;
    closeAgentContextPanel();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeAgentContextPanel();
  });
}
initAgentContextPanel();

// ============ AI 模型配置（P1）：URL/key/获取模型/目录；key 永不回显 ============
let aiConfigCache = null;
let prefAiModelPicker = null;
let prefAiTestPicker = null;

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

function renderAiCatalogSummary(config) {
  if (!elements.prefAiTestResult) return;
  const catalog = config?.catalog;
  if (!catalog) return;
  const stamp = catalog.fetchedAt ? new Date(catalog.fetchedAt).toLocaleString() : "";
  const chatFamilies = (catalog.families || []).filter((family) => family.kind === "chat").length;
  const prefix = catalog.fetchedAt ? "目录已更新" : "当前离线回退列表";
  elements.prefAiTestResult.textContent = `${prefix}：共 ${catalog.total} 个模型 / ${chatFamilies} 个对话家族${stamp ? `（${stamp}）` : ""}。逐模型连接测试；在列表里不代表此刻可用。`;
}

async function loadAiConfigIntoPrefs() {
  try {
    const config = await window.workbench.aiGetConfig();
    aiConfigCache = config;
    const isDefault = !config?.baseUrl || config.baseUrl === config.defaultBaseUrl;
    if (elements.prefAiUrl) elements.prefAiUrl.value = isDefault ? "" : config.baseUrl;
    if (elements.prefAiUrlHint) {
      elements.prefAiUrlHint.textContent = isDefault
        ? "默认使用公司网关；保存非默认地址会提示风险。"
        : `当前使用自定义地址：${config.baseUrl}`;
    }
    prefAiModelPicker?.setCatalog(config?.catalog);
    prefAiModelPicker?.setCurrent(config?.defaultModel);
    prefAiTestPicker?.setCatalog(config?.catalog);
    if (!prefAiTestPicker?.getCurrent()) prefAiTestPicker?.setCurrent(config?.defaultModel);
    renderAiStatus(config);
    renderAiCatalogSummary(config);
  } catch {
    if (elements.prefAiStatus) elements.prefAiStatus.textContent = "读取 AI 配置失败";
  }
}

if (elements.prefAiModelButton) elements.prefAiModelButton.dataset.placeholder = "默认模型";
prefAiModelPicker = createModelPicker({
  button: elements.prefAiModelButton,
  panel: elements.prefAiModelPanel,
  onSelect: async (modelId) => {
    try {
      const result = await window.workbench.aiSetDefaultModel(modelId);
      if (result?.ok) setPrefsFeedback(`默认模型已设为 ${modelId}`, "success");
      else {
        setPrefsFeedback(`设置默认模型失败：${result?.error || "未知错误"}`, "error");
        await loadAiConfigIntoPrefs();
      }
    } catch {
      setPrefsFeedback("设置默认模型调用失败", "error");
    }
  }
});
prefAiModelPicker?.setCatalog(null);
if (elements.prefAiTestModelButton) elements.prefAiTestModelButton.dataset.placeholder = "测试模型…";
prefAiTestPicker = createModelPicker({ button: elements.prefAiTestModelButton, panel: elements.prefAiTestModelPanel, onSelect: () => {} });

elements.prefAiUrlSave?.addEventListener("click", async () => {
  const trimmed = String(elements.prefAiUrl?.value || "").trim();
  const defaultUrl = aiConfigCache?.defaultBaseUrl || "";
  const isLoopback = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/i.test(trimmed);
  if (trimmed && !isLoopback && trimmed.replace(/\/+$/, "") !== String(defaultUrl).replace(/\/+$/, "")) {
    if (!window.confirm("此地址将收到你的 API key 与对话内容，确认保存？")) return;
  }
  try {
    const result = await window.workbench.aiSetBaseUrl(trimmed);
    if (result?.ok) {
      setPrefsFeedback(result.isDefault ? "已恢复默认公司网关" : `网关地址已保存：${result.baseUrl}`, "success");
      await loadAiConfigIntoPrefs();
    } else {
      setPrefsFeedback(`保存地址失败：${result?.error || "未知错误"}`, "error");
    }
  } catch {
    setPrefsFeedback("保存地址调用失败", "error");
  }
});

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
elements.prefAiTestRun?.addEventListener("click", async () => {
  const modelId = prefAiTestPicker?.getCurrent() || aiConfigCache?.defaultModel;
  if (!modelId) {
    setPrefsFeedback("请先选择要测试的模型", "error");
    return;
  }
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
  if (elements.prefAiTestResult) elements.prefAiTestResult.textContent = "正在获取模型列表…";
  elements.prefAiRefreshModels.disabled = true;
  try {
    const result = await window.workbench.aiFetchModels();
    if (result?.ok) {
      setPrefsFeedback(`模型列表已更新：${result.stats.total} 个模型 / ${result.stats.chatFamilies} 个对话家族`, "success");
      await loadAiConfigIntoPrefs();
    } else {
      setPrefsFeedback(`获取失败：${result?.error || "未知错误"}（保留本地目录）`, "error");
    }
  } catch {
    setPrefsFeedback("获取模型列表调用失败", "error");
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
window.workbench.onMenuOpenSettings(() => void openSettings());
window.workbench.onWebviewNewPage?.((payload) => {
  void handleWebviewNewPage(payload);
});
window.workbench.onWebviewUserInput?.(() => closePageReturnMenus());

function webviewForWebContents(webContentsId) {
  const id = Number(webContentsId) || 0;
  if (!id) return null;
  return [...document.querySelectorAll(".tab-webview")].find((candidate) => {
    try { return Number(candidate.getWebContentsId?.()) === id; } catch { return false; }
  }) || null;
}

function tabIdForWebContents(webContentsId) {
  return webviewForWebContents(webContentsId)?.closest?.(".tab-viewport")?.dataset?.id || "";
}

async function handleWebviewNewPage(payload = {}) {
  const webContentsId = Number(payload?.webContentsId) || 0;
  const url = normalizeWorkbenchWebviewUrl(payload?.url || "");
  if (!webContentsId || !url) return;
  const sourceView = webviewForWebContents(webContentsId);
  const sourceTabId = sourceView?.closest?.(".tab-viewport")?.dataset?.id || "";
  const tab = tabs.find((entry) => entry.id === sourceTabId);
  if (!tab || !["web", "local-web"].includes(tab.type || "web")) return;
  // Page tabs disabled: the popup overwrites its source page in place
  // (browser-style), so the webview's own back/forward history carries the
  // return path. Background requests overwrite too - a single-view entry has
  // no visible place to keep a background page.
  if (!tab.returnBookmarkEnabled && sourceView) {
    let currentUrl = "";
    try { currentUrl = normalizeWorkbenchWebviewUrl(sourceView.getURL?.() || ""); } catch { currentUrl = ""; }
    if (!sameReturnBookmarkUrl(currentUrl, url)) sourceView.loadURL(url);
    return;
  }
  const decision = planWebTabOpen(ensureWebPages(tab), url);
  if (decision.action === "ignore") return;
  const background = payload?.disposition === "background-tab";
  if (decision.action === "activate") {
    if (!background) activateWebPage(tab.id, decision.tabId);
    return;
  }
  const page = {
    id: createStableTabId("page"),
    name: decision.name,
    nameSource: "page",
    url: decision.url,
    openedFrom: sourceView?.dataset?.pageId || ""
  };
  tab.pages.push(page);
  const viewport = document.querySelector(`.tab-viewport[data-id="${tab.id}"]`);
  mountWebPage(tab, page, viewport);
  saveTabs();
  refreshVisiblePageTabRails();
  if (!background) activateWebPage(tab.id, page.id);
}

// ============ 对话视图（P1） ============
const agentChatState = {
  catalog: null,
  sessions: [],
  session: null,
  runId: "",
  streamText: "",
  streamMessageEl: null,
  // F3：本轮 run 的 live 工具卡（元素引用），runtime 串行执行保证可按 FIFO 配对
  toolCards: [],
  contextTokens: 0,
  // M1-F7 口径统一：budget 初值与会话窗口一致（openAgentSession 从 session.contextConfig.windowSize 同步），
  // 不再以 prefs.agentContextBudget 作为对话视图初值
  budget: 256000,
  // M1-F7：上下文面板缓存的 agentGetContextStats 结果
  contextStats: null,
  status: "",
  renamingSessionId: "",
  renameDraft: "",
  // M1-F5：技能面板缓存 + 搜索词（打开面板时从主进程拉取可用列表）
  availableSkills: [],
  skillQuery: "",
  // M1-F6：记忆面板缓存（打开/操作后面板内刷新）
  memories: [],
  memoryStats: null,
  memoryError: "",
  memoryExpanded: {},
  subagents: [],
  budgets: [],
  diagnostics: null,
  opsExpanded: false,
  initialized: false
};
let agentModelPicker = null;
let agentSkillPicker = null;
let agentStreamTimer = null;

function agentActiveModel() {
  return agentModelPicker?.getCurrent() || agentChatState.session?.model || aiConfigCache?.defaultModel || "";
}

function renderAgentOpsPanel() {
  const panel = elements.agentOpsPanel;
  if (!panel) return;
  const diagnostics = agentChatState.diagnostics || {};
  const budgets = Array.isArray(agentChatState.budgets) ? agentChatState.budgets : [];
  const subagents = Array.isArray(agentChatState.subagents) ? agentChatState.subagents : [];
  panel.innerHTML = `<div class="agent-ops-head"><strong>Agent 运维</strong><button class="btn btn-ghost btn-sm" type="button" data-agent-ops-refresh>刷新</button></div>
    <div class="agent-ops-summary">会话 ${Number(diagnostics.sessions) || 0} · 子代理 ${Number(diagnostics.subagents) || 0} · 活动运行 ${Number(diagnostics.activeRuns) || 0} · 待审批 ${Number(diagnostics.pendingApprovals) || 0}</div>
    <div class="agent-ops-budget"><strong>预算</strong>${budgets.length ? budgets.slice(-3).map((item) => `<div class="agent-ops-row"><span>${escapeHtml(item.rootRunId || "root")}</span><span>${Number(item.totalTokens) || 0} tokens / ${formatAgentCost(item)}</span></div>`).join("") : "<span class=\"agent-ops-muted\">暂无预算记录</span>"}</div>
    <div class="agent-ops-daily"><strong>按天用量</strong>${renderAgentDailyBudgets()}</div>
    <div class="agent-ops-changes"><strong>文件改动</strong>${renderAgentFileChanges()}</div>
    <div class="agent-ops-children"><strong>子代理时间线</strong>${subagents.length ? subagents.slice(-8).map((item) => `<div class="agent-subagent-row"><div><b>${escapeHtml(item.profile || "subagent")}</b><span>${escapeHtml(item.status || "")}</span></div><div>${escapeHtml(item.summary || item.task || "无摘要")}</div>${["queued", "running", "awaiting_approval", "paused"].includes(item.status) ? `<button class="btn btn-ghost btn-sm" type="button" data-agent-cancel-child="${escapeAttr(item.childRunId || "")}">取消</button>` : ""}</div>`).join("") : "<span class=\"agent-ops-muted\">暂无子代理运行</span>"}</div>
    <div class="agent-ops-search"><strong>搜索</strong>
      <div class="agent-ops-search-bar"><input class="input input-sm" type="search" placeholder="搜索会话 / Skill / 子代理" aria-label="搜索会话、Skill 与子代理" autocomplete="off" value="${escapeAttr(agentChatState.searchQuery || "")}" data-agent-search-input><button class="btn btn-ghost btn-sm" type="button" data-agent-search-submit>搜索</button></div>
      <div class="agent-ops-search-results" data-agent-search-results>${renderAgentSearchResults()}</div></div>
    <div class="agent-ops-actions"><button class="btn btn-ghost btn-sm" type="button" data-agent-export-timeline>导出时间线</button></div>`;
}

// 文件改动与撤销：Agent 写坏文件后的回退入口。只展示最近若干条，路径与字节数均转义。
function renderAgentFileChanges() {
  const changes = Array.isArray(agentChatState.fileChanges) ? agentChatState.fileChanges : [];
  if (!changes.length) return "<span class=\"agent-ops-muted\">本次会话暂无文件改动</span>";
  return changes.slice(-8).reverse().map((item) => {
    const label = item.existedBefore ? "覆盖" : "新建";
    const undoLabel = item.existedBefore ? "恢复原内容" : "删除新建文件";
    return `<div class="agent-ops-row"><span>${escapeHtml(item.path || "")}</span><span class="agent-ops-muted">${label} · ${Number(item.previousBytes) || 0} B</span><button class="btn btn-ghost btn-sm" type="button" title="${escapeAttr(undoLabel)}" data-agent-revert-change="${escapeAttr(item.id || "")}">撤销</button></div>`;
  }).join("");
}

async function revertAgentFileChange(changeId) {
  if (!changeId) return;
  try {
    const response = await window.workbench.agentRevertFileChange?.(changeId);
    if (!response?.ok) {
      showToast(response?.error || "撤销失败", "error");
      return;
    }
    showToast(`已撤销：${response.data?.path || ""}`, "success");
  } catch {
    showToast("撤销失败", "error");
  }
  void refreshAgentOpsPanel();
}

// 成本展示：价格未配置时必须说"未配置"，显示「0 μ」会被读成"这次免费"。
function formatAgentCost(item) {
  if (item && item.costKnown === false) return "成本未配置";
  return `${Number(item?.costMicros) || 0} μ`;
}

// 按天用量：回答"今天/这周花了多少"。只展示最近 7 天，日期与数字均转义后输出。
function renderAgentDailyBudgets() {
  const daily = Array.isArray(agentChatState.dailyBudgets) ? agentChatState.dailyBudgets : [];
  if (!daily.length) return "<span class=\"agent-ops-muted\">暂无按天用量</span>";
  return daily.slice(0, 7).map((item) => `<div class="agent-ops-row"><span>${escapeHtml(item.date || "")}</span><span>${Number(item.totalTokens) || 0} tokens · ${Number(item.runs) || 0} 次运行 / ${formatAgentCost(item)}</span></div>`).join("");
}

// 搜索结果按 kind 标注来源；标题与摘要全部转义，结果为空与未搜索分别提示。
function renderAgentSearchResults() {
  const agentSearchResults = Array.isArray(agentChatState.searchResults) ? agentChatState.searchResults : [];
  if (!agentChatState.searchQuery) return "<span class=\"agent-ops-muted\">输入关键词后搜索</span>";
  if (!agentSearchResults.length) return "<span class=\"agent-ops-muted\">没有匹配结果</span>";
  const kindLabels = { session: "会话", skill: "Skill", subagent: "子代理" };
  return agentSearchResults.slice(0, 20).map((item) => {
    const kind = String(item.kind || "");
    return `<div class="agent-ops-row"><span class="agent-ops-kind">${escapeHtml(kindLabels[kind] || kind || "结果")}</span><span>${escapeHtml(item.title || item.id || "无标题")}</span><span class="agent-ops-muted">${escapeHtml(item.snippet || item.status || "")}</span></div>`;
  }).join("");
}

async function runAgentOpsSearch(query) {
  const trimmed = String(query || "").trim().slice(0, 200);
  agentChatState.searchQuery = trimmed;
  if (!trimmed) {
    agentChatState.searchResults = [];
    renderAgentOpsPanel();
    return;
  }
  try {
    const response = await window.workbench.agentSearch?.({ query: trimmed, kinds: ["session", "skill", "subagent"], limit: 20 });
    agentChatState.searchResults = Array.isArray(response?.results) ? response.results : [];
    if (response && response.ok === false) showToast(response.error || "搜索失败", "error");
  } catch {
    agentChatState.searchResults = [];
    showToast("搜索失败", "error");
  }
  renderAgentOpsPanel();
}

async function refreshAgentOpsPanel() {
  try {
    const [diagnostics, budgets, children, daily, changes] = await Promise.all([
      window.workbench.agentGetDiagnostics?.(),
      window.workbench.agentListBudgets?.(),
      window.workbench.agentListSubagents?.({ rootRunId: "" }),
      window.workbench.agentListDailyBudgets?.(),
      window.workbench.agentListFileChanges?.()
    ]);
    agentChatState.diagnostics = diagnostics?.diagnostics || {};
    agentChatState.budgets = Array.isArray(budgets?.budgets) ? budgets.budgets : [];
    agentChatState.subagents = Array.isArray(children?.subagents) ? children.subagents : [];
    agentChatState.dailyBudgets = Array.isArray(daily?.daily) ? daily.daily : [];
    agentChatState.fileChanges = Array.isArray(changes?.changes) ? changes.changes : [];
  } catch {
    agentChatState.diagnostics = {};
    agentChatState.budgets = [];
    agentChatState.subagents = [];
    agentChatState.dailyBudgets = [];
    agentChatState.fileChanges = [];
  }
  renderAgentOpsPanel();
}

function toggleAgentOpsPanel() {
  const panel = elements.agentOpsPanel;
  if (!panel) return;
  agentChatState.opsExpanded = !agentChatState.opsExpanded;
  panel.hidden = !agentChatState.opsExpanded;
  elements.agentOpsButton?.setAttribute("aria-expanded", String(agentChatState.opsExpanded));
  if (agentChatState.opsExpanded) void refreshAgentOpsPanel();
}
function renderAgentMarkdown(text) {
  const source = String(text || "");
  if (window.marked && window.DOMPurify) {
    try {
      return window.DOMPurify.sanitize(window.marked.parse(source, { gfm: true, breaks: true }));
    } catch {}
  }
  return `<pre class="agent-md-fallback">${escapeHtml(source)}</pre>`;
}

function renderAgentContextMeter() {
  if (!elements.agentContextMeter) return;
  const used = Math.round(agentChatState.contextTokens);
  const budget = Math.round(agentChatState.budget);
  elements.agentContextMeter.textContent = `≈ ${used >= 1000 ? `${(used / 1000).toFixed(1)}k` : used} / ${Math.round(budget / 1000)}k`;
}

function renderAgentChatStatus() {
  if (elements.agentChatStatus) elements.agentChatStatus.textContent = agentChatState.status || "";
}

function renderAgentSessionList() {
  if (!elements.agentSessionList) return;
  const sessions = agentChatState.sessions;
  if (!sessions.length) {
    elements.agentSessionList.innerHTML = `<div class="agent-sessions-empty">还没有会话，发送第一条消息即可创建。</div>`;
    return;
  }
  elements.agentSessionList.innerHTML = sessions.map((session) => {
    const active = session.id === agentChatState.session?.id ? " active" : "";
    const renaming = session.id === agentChatState.renamingSessionId;
    const title = renaming ? agentChatState.renameDraft || session.title : session.title;
    const titleNode = renaming
      ? `<input type="text" class="agent-session-rename-input" data-session-id="${escapeAttr(session.id)}" maxlength="60" value="${escapeAttr(title)}" aria-label="重命名会话" />`
      : `<button type="button" class="agent-session-open" data-session-id="${escapeAttr(session.id)}" title="${escapeAttr(session.title)}">${escapeHtml(session.title)}</button>`;
    return `<div class="agent-session-item${active}" role="listitem">
      ${titleNode}
      <span class="agent-session-actions">
        <button type="button" class="agent-session-rename" data-session-id="${escapeAttr(session.id)}" title="重命名" aria-label="重命名会话">✎</button>
        <button type="button" class="agent-session-delete" data-session-id="${escapeAttr(session.id)}" title="删除" aria-label="删除会话">✕</button>
      </span>
    </div>`;
  }).join("");
  const renameInput = elements.agentSessionList.querySelector(".agent-session-rename-input");
  if (renameInput) {
    renameInput.focus();
    renameInput.setSelectionRange(renameInput.value.length, renameInput.value.length);
    renameInput.addEventListener("input", () => { agentChatState.renameDraft = renameInput.value; });
    renameInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void commitAgentSessionRename(renameInput.dataset.sessionId, renameInput.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        agentChatState.renamingSessionId = "";
        agentChatState.renameDraft = "";
        renderAgentSessionList();
      }
    });
    renameInput.addEventListener("blur", () => {
      void commitAgentSessionRename(renameInput.dataset.sessionId, renameInput.value);
    });
  }
}

async function commitAgentSessionRename(sessionId, value) {
  if (agentChatState.renamingSessionId !== sessionId) return; // 防 Enter+blur 双提交
  agentChatState.renamingSessionId = "";
  agentChatState.renameDraft = "";
  const next = String(value || "").trim();
  const current = agentChatState.sessions.find((session) => session.id === sessionId);
  if (!next || (current && next === current.title)) {
    renderAgentSessionList();
    return;
  }
  await window.workbench.agentRenameSession(sessionId, next).catch(() => {});
  await refreshAgentSessions();
  if (agentChatState.session?.id === sessionId) await openAgentSession(sessionId);
  renderAgentSessionList();
}

// F3：历史消息里的工具卡与工具结果块（从持久化消息重建，escapeHtml 全量防注入）
const AGENT_TOOL_ARGS_PREVIEW_LENGTH = 200;
const AGENT_TOOL_RESULT_DISPLAY_LENGTH = 8 * 1024;

function renderAgentToolPayloadDetails(view, labels = {}) {
  if (!view) return "";
  const detailsLabel = labels.details || "查看结构化详情";
  const rawLabel = labels.raw || "查看原始 payload";
  return `<details class="agent-tool-details">
    <summary>${escapeHtml(detailsLabel)}</summary>
    <pre>${escapeHtml(view.details || "")}</pre>
  </details>
  <details class="agent-tool-details agent-tool-raw">
    <summary>${escapeHtml(rawLabel)}</summary>
    <pre>${escapeHtml(view.raw || "")}</pre>
  </details>`;
}

function getHistoricalAgentToolCallView(call) {
  const helper = window.AgentToolDisplayHelpers;
  const name = String(call?.function?.name || "tool");
  const rawArguments = String(call?.function?.arguments || "");
  if (helper?.formatToolCallViewModel) {
    return helper.formatToolCallViewModel({ toolName: name, rawArguments });
  }
  return { summary: rawArguments || `调用工具：${name}`, details: rawArguments, raw: rawArguments };
}

function renderAgentToolCallCardHtml(call) {
  const name = String(call?.function?.name || "tool");
  const view = getHistoricalAgentToolCallView(call);
  return `<div class="agent-tool-card agent-tool-card-called">
    <div class="agent-tool-head"><span class="agent-tool-name">${escapeHtml(name)}</span><span class="agent-tool-badge agent-tool-badge-called">已调用</span></div>
    <div class="agent-tool-summary">${escapeHtml(view.summary)}</div>
    ${renderAgentToolPayloadDetails(view, { details: "查看参数详情", raw: "查看原始参数" })}
  </div>`;
}

function renderAgentToolResultHtml(message) {
  const name = String(message.name || "tool");
  const content = String(message.content || "");
  const helper = window.AgentToolDisplayHelpers;
  const view = helper?.formatToolResultViewModel
    ? helper.formatToolResultViewModel({ toolName: name, rawContent: content })
    : { summary: content || "工具执行失败", details: content, raw: content, ok: false };
  return `<details class="agent-tool-result">
    <summary>${escapeHtml(name)}：${escapeHtml(view.summary)}</summary>
    <div class="agent-tool-summary">${escapeHtml(view.summary)}</div>
    ${view.output ? `<pre>${escapeHtml(view.output)}${view.truncated ? "\n…（结果已截断）" : ""}</pre>` : ""}
    ${renderAgentToolPayloadDetails(view, { details: "查看结果详情", raw: "查看原始结果" })}
  </details>`;
}

// M1-F7：压缩历史摘要块（role:"system" 的【历史对话总结】消息；默认只展开前 300 字，可展开全文）
const AGENT_SUMMARY_PREVIEW_LENGTH = 300;

function renderAgentSummaryBlock(message) {
  const content = String(message.content || "");
  const header = "【历史对话总结】";
  const body = content.startsWith(header) ? content.slice(header.length).trim() : content;
  const preview = body.slice(0, AGENT_SUMMARY_PREVIEW_LENGTH);
  const expandable = body.length > AGENT_SUMMARY_PREVIEW_LENGTH;
  return `<div class="agent-summary-block">
    <div class="agent-summary-title">历史对话总结</div>
    <div class="agent-summary-preview">${escapeHtml(preview)}${expandable ? "…" : ""}</div>
    ${expandable ? `<details class="agent-summary-details"><summary>展开全文</summary><div class="agent-summary-full">${escapeHtml(body)}</div></details>` : ""}
  </div>`;
}

function renderAgentMessageNode(message) {
  if (message.role === "tool") {
    return `<div class="agent-message agent-message-tool">${renderAgentToolResultHtml(message)}</div>`;
  }
  // F7：压缩产物的 system 摘要消息渲染为折叠摘要块，不渲染成普通 assistant 气泡
  if (message.role === "system") {
    return renderAgentSummaryBlock(message);
  }
  const role = message.role === "user" ? "user" : "assistant";
  const meta = role === "assistant" && message.model ? `<div class="agent-message-meta">${escapeHtml(message.model)}</div>` : "";
  const callCards = role === "assistant" && Array.isArray(message.toolCalls) && message.toolCalls.length
    ? message.toolCalls.map(renderAgentToolCallCardHtml).join("")
    : "";
  let body = "";
  if (role === "user") {
    body = `<div class="agent-message-plain">${escapeHtml(message.content)}</div>`;
  } else if (String(message.content || "").trim()) {
    body = `<div class="agent-message-md">${renderAgentMarkdown(message.content)}</div>`;
  }
  return `<div class="agent-message agent-message-${role}">${body}${callCards}${meta}</div>`;
}

function scrollAgentMessages() {
  if (elements.agentMessages) elements.agentMessages.scrollTop = elements.agentMessages.scrollHeight;
}

function renderAgentMessages() {
  if (!elements.agentMessages) return;
  const session = agentChatState.session;
  if (!session || !session.messages.length) {
    elements.agentMessages.innerHTML = `<div class="agent-chat-empty"><h2>开始一段新对话</h2><p>先在设置里配置 API key 并「获取模型」，然后在下方输入消息。</p></div>`;
    return;
  }
  elements.agentMessages.innerHTML = session.messages.map(renderAgentMessageNode).join("");
  scrollAgentMessages();
}

async function refreshAgentSessions() {
  try {
    const result = await window.workbench.agentListSessions();
    agentChatState.sessions = result?.sessions || [];
  } catch {
    agentChatState.sessions = [];
  }
  renderAgentSessionList();
}

async function openAgentSession(sessionId) {
  if (!sessionId) {
    agentChatState.session = null;
    agentChatState.budget = 256000; // 无会话：回到默认窗口口径
    renderAgentContextMeter();
    renderAgentMessages();
    renderAgentSessionList();
    agentSkillPicker?.syncSession();
    return;
  }
  try {
    const result = await window.workbench.agentGetSession(sessionId);
    if (result?.ok) {
      agentChatState.session = result.session;
      agentModelPicker?.setCurrent(result.session.model || "");
      localStorage.setItem("personal_workbench_agent_session", sessionId);
    }
  } catch {}
  if (elements.agentChatTitle) elements.agentChatTitle.textContent = agentChatState.session?.title || "对话";
  const estimated = window.AgentContextHelpers?.estimateMessagesTokens(
    [{ role: "system", content: " " }].concat((agentChatState.session?.messages || []).map((m) => ({ role: m.role, content: m.content })))
  ) || 0;
  agentChatState.contextTokens = estimated;
  // M1-F7 口径统一：meter 的 budget 与会话窗口（session.contextConfig.windowSize）同源，
  // 与 runtime context-usage 事件（预算优先 getWindowSize）一致，不再被 prefs 初值覆盖
  agentChatState.budget = Number(agentChatState.session?.contextConfig?.windowSize) || 256000;
  renderAgentContextMeter();
  renderAgentMessages();
  renderAgentSessionList();
  agentSkillPicker?.syncSession();
}

function setAgentChatStatus(text) {
  agentChatState.status = text;
  renderAgentChatStatus();
}

function setAgentRunning(running) {
  if (elements.agentSend) elements.agentSend.disabled = running;
  if (elements.agentInput) elements.agentInput.disabled = running;
  if (elements.agentStop) elements.agentStop.hidden = !running;
  // 运行中不提供续跑入口；失败/中断后才由对应事件分支单独放出。
  if (running && elements.agentResume) elements.agentResume.hidden = true;
}

// 续跑：不要求新的用户输入，直接从落库历史接着跑。
// 没有它，一次失败就让本轮已完成的全部工具调用作废。
async function resumeAgentRun() {
  const sessionId = agentChatState.session?.id || "";
  if (!sessionId) return;
  if (elements.agentResume) elements.agentResume.hidden = true;
  try {
    const response = await window.workbench.agentResume?.(sessionId);
    if (!response?.ok) {
      showToast(response?.error || "续跑失败", "error");
      if (elements.agentResume) elements.agentResume.hidden = false;
      return;
    }
    agentChatState.runId = response.runId || "";
    setAgentRunning(true);
    setAgentChatStatus("已从上次中断处续跑");
  } catch {
    showToast("续跑失败", "error");
    if (elements.agentResume) elements.agentResume.hidden = false;
  }
}

function appendAgentStreamDelta(text) {
  agentChatState.streamText += text;
  if (agentStreamTimer) return;
  agentStreamTimer = setTimeout(() => {
    agentStreamTimer = null;
    if (!elements.agentMessages || !agentChatState.streamMessageEl) return;
    agentChatState.streamMessageEl.innerHTML = `<div class="agent-message-md">${renderAgentMarkdown(agentChatState.streamText)}</div>`;
    scrollAgentMessages();
  }, 60);
}

async function sendAgentMessage() {
  const input = elements.agentInput;
  const text = String(input?.value || "").trim();
  if (!text) return;
  const model = agentActiveModel();
  if (!model) {
    showToast("请先选择模型", "error");
    return;
  }
  input.value = "";
  setAgentChatStatus("正在请求模型…");
  setAgentRunning(true);
  let result;
  try {
    result = await window.workbench.agentSend({ sessionId: agentChatState.session?.id || "", text, model });
  } catch {
    result = { ok: false, error: "发送失败" };
  }
  if (!result?.ok) {
    setAgentRunning(false);
    setAgentChatStatus("");
    showToast(`发送失败：${result?.error || "未知错误"}`, "error");
    input.value = text;
    return;
  }
  agentChatState.runId = result.runId;
  agentChatState.streamText = "";
  await openAgentSession(result.sessionId);
  if (elements.agentMessages) {
    const placeholder = document.createElement("div");
    placeholder.className = "agent-message agent-message-assistant";
    placeholder.innerHTML = `<div class="agent-message-md agent-typing">…</div>`;
    elements.agentMessages.appendChild(placeholder);
    agentChatState.streamMessageEl = placeholder;
    scrollAgentMessages();
  }
  await refreshAgentSessions();
}

function stopAgentRun() {
  if (!agentChatState.runId) return;
  window.workbench.agentCancel(agentChatState.runId).catch(() => {});
}

// F3：live 工具卡（本轮 run 内在对话流尾部实时更新；run 结束后的历史由 openAgentSession 重建）
const AGENT_TOOL_STATUS_LABELS = {
  running: "准备执行",
  awaiting: "等待审批",
  done: "已完成",
  failed: "失败",
  denied: "已拒绝",
  cancelled: "已取消"
};

function getAgentToolCallView(card) {
  const helper = window.AgentToolDisplayHelpers;
  if (helper?.formatToolCallViewModel) {
    return helper.formatToolCallViewModel({
      toolName: card.toolName,
      rawArguments: card.rawArguments,
      args: card.args
    });
  }
  const raw = card.rawArguments || "";
  return { summary: card.summary || raw || `调用工具：${card.toolName}`, details: raw, raw };
}

function getAgentToolResultView(card) {
  const helper = window.AgentToolDisplayHelpers;
  const result = {
    ok: card.status === "done",
    output: card.output || "",
    error: card.error || "",
    truncated: Boolean(card.truncated)
  };
  if (helper?.formatToolResultViewModel) {
    return helper.formatToolResultViewModel({
      toolName: card.toolName,
      rawContent: JSON.stringify(result),
      result
    });
  }
  return { summary: result.ok ? "工具已完成" : result.error || "工具执行失败", details: JSON.stringify(result, null, 2), raw: JSON.stringify(result) };
}

function renderAgentToolCard(card) {
  const el = card.el;
  if (!el) return;
  const status = AGENT_TOOL_STATUS_LABELS[card.status] ? card.status : "running";
  const callView = getAgentToolCallView(card);
  let body = `<div class="agent-tool-summary">${escapeHtml(callView.summary)}</div>`;
  if (status === "awaiting") {
    const editable = typeof card.editableContent === "string";
    body += `${editable ? `<textarea class="agent-approval-content" aria-label="工具参数（可编辑）">${escapeHtml(card.editableContent)}</textarea>` : ""}
      <div class="agent-approval-actions">
        <button type="button" class="btn btn-teal btn-sm" data-approval-action="allow" data-approval-id="${escapeAttr(card.approvalId)}">允许</button>
        <button type="button" class="btn btn-ghost btn-sm" data-approval-action="deny" data-approval-id="${escapeAttr(card.approvalId)}">拒绝</button>
        <label class="agent-approval-remember"${card.scope === "same_dir_this_session" ? "" : " hidden"}><input type="checkbox" /> 本会话此目录不再问</label>
        <label class="agent-approval-remember-file"${card.scope === "same_dir_this_session" || card.scope === "same_file_this_session" ? "" : " hidden"}><input type="checkbox" /> 只记住这个文件</label>
      </div>`;
  } else if (status === "done" || status === "failed") {
    const resultView = getAgentToolResultView(card);
    const outputPreview = resultView.output || (status === "failed" ? resultView.summary : "");
    body += `<div class="agent-tool-result-summary">${escapeHtml(resultView.summary)}</div>
      ${outputPreview ? `<pre class="agent-tool-output${status === "failed" ? " agent-tool-output-error" : ""}">${escapeHtml(outputPreview)}${card.truncated ? "\n…（输出已截断）" : ""}</pre>` : ""}
      ${renderAgentToolPayloadDetails(resultView, { details: "查看结果详情", raw: "查看原始结果" })}`;
  } else if (status === "called" || status === "running") {
    body += renderAgentToolPayloadDetails(callView, { details: "查看参数详情", raw: "查看原始参数" });
  }
  el.className = `agent-tool-card agent-tool-card-${status}`;
  el.innerHTML = `<div class="agent-tool-head"><span class="agent-tool-name">${escapeHtml(card.toolName)}</span><span class="agent-tool-badge agent-tool-badge-${status}">${AGENT_TOOL_STATUS_LABELS[status]}</span></div>${body}`;
}

function pushAgentToolCard(runId, toolName, options = {}) {
  const card = {
    runId: String(runId || ""),
    toolName: String(toolName || ""),
    status: "running",
    output: "",
    error: "",
    truncated: false,
    approvalId: "",
    scope: "",
    summary: "",
    args: options.args && typeof options.args === "object" ? options.args : null,
    rawArguments: typeof options.rawArguments === "string" ? options.rawArguments : "",
    el: null
  };
  agentChatState.toolCards.push(card);
  if (elements.agentMessages) {
    card.el = document.createElement("div");
    card.el.className = "agent-tool-card agent-tool-card-running";
    elements.agentMessages.appendChild(card.el);
  }
  renderAgentToolCard(card);
  scrollAgentMessages();
  return card;
}

// 历史重渲染会整体替换 innerHTML；已被替换掉的 live 卡做剪枝，防止旧卡干扰 FIFO 配对
function pruneAgentToolCards() {
  if (!agentChatState.toolCards.length) return;
  agentChatState.toolCards = agentChatState.toolCards.filter((card) => card.el && card.el.isConnected);
}

function findAgentToolCard(runId, toolName, predicate, fromEnd = false) {
  const match = (card) => card.runId === String(runId || "") && card.toolName === String(toolName || "") && predicate(card);
  if (fromEnd) {
    for (let i = agentChatState.toolCards.length - 1; i >= 0; i--) {
      if (match(agentChatState.toolCards[i])) return agentChatState.toolCards[i];
    }
    return null;
  }
  return agentChatState.toolCards.find(match) || null;
}

// run 结束时兜底：仍在等待审批的卡（等待期间 run 被取消/出错）一律收口为 cancelled，防 UI 泄漏
function cancelAwaitingAgentToolCards(runId) {
  for (const card of agentChatState.toolCards) {
    if (card.status !== "awaiting") continue;
    if (runId && card.runId !== String(runId)) continue;
    card.status = "cancelled";
    renderAgentToolCard(card);
  }
}

function updateAgentSubagentEvent(event) {
  if (!event?.childRunId) return;
  const childRunId = String(event.childRunId);
  const existing = agentChatState.subagents.find((item) => item.childRunId === childRunId) || { childRunId };
  Object.assign(existing, event);
  if (event.type === "run-finished") existing.status = event.status || "completed";
  if (event.type === "run-error") existing.status = "failed";
  if (event.type === "run-cancelled") existing.status = "cancelled";
  if (!agentChatState.subagents.includes(existing)) agentChatState.subagents.push(existing);
  if (agentChatState.opsExpanded) void refreshAgentOpsPanel();
}

function handleAgentEvent(event) {
  if (!event || typeof event !== "object") return;
  const isCurrent = !agentChatState.session || event.sessionId === agentChatState.session.id;
  // 子代理事件只更新运维时间线，不能落入父 Agent 的聊天消息、工具卡或终态处理。
  if (event.childRunId) {
    updateAgentSubagentEvent(event);
    return;
  }
  if (event.type === "run-started") {
    setAgentChatStatus(`模型 ${event.model} 正在回复…`);
  } else if (event.type === "content-delta") {
    if (isCurrent) appendAgentStreamDelta(event.text || "");
  } else if (event.type === "tool-call-requested") {
    // runtime 同一 run 内串行执行工具：新卡即 FIFO 队尾，配对顺序可成立
    pruneAgentToolCards();
    pushAgentToolCard(event.runId, event.toolName, {
      args: event.args,
      rawArguments: event.rawArguments || event.argsPreview || ""
    });
  } else if (event.type === "approval-request") {
    pruneAgentToolCards();
    // 配对：该 run 下最后一个同名、尚未挂 approvalId 的卡；理论不可达时新建卡兜底
    let card = findAgentToolCard(event.runId, event.toolName, (item) => !item.approvalId, true);
    if (!card) card = pushAgentToolCard(event.runId, event.toolName, {
      args: event.args,
      rawArguments: event.argsPreview || ""
    });
    card.args = event.args && typeof event.args === "object" ? event.args : card.args;
    if (typeof event.argsPreview === "string" && !card.rawArguments) card.rawArguments = event.argsPreview;
    card.approvalId = String(event.approvalId || "");
    card.status = "awaiting";
    card.scope = String(event.scope || "");
    card.summary = String(event.summary || "");
    const toolName = String(event.toolName || "");
    const args = event.args && typeof event.args === "object" ? event.args : null;
    if (args && (toolName === "write_file" || toolName === "edit_file")) {
      const editable = toolName === "write_file" ? args.content : args.new_content;
      if (typeof editable === "string") card.editableContent = editable;
    }
    renderAgentToolCard(card);
    scrollAgentMessages();
  } else if (event.type === "approval-resolved") {
    const card = agentChatState.toolCards.find((item) => item.approvalId && item.approvalId === String(event.approvalId || ""));
    if (card) {
      card.status = event.allow ? "running" : event.cancelled ? "cancelled" : "denied";
      renderAgentToolCard(card);
    }
  } else if (event.type === "tool-result") {
    // FIFO：同一 run 下最早一个仍 running 的同名卡（串行执行保证先到先配）
    const card = findAgentToolCard(event.runId, event.toolName, (item) => item.status === "running");
    if (card) {
      card.status = event.ok ? "done" : "failed";
      card.output = String(event.output || "");
      card.error = String(event.error || "");
      card.truncated = Boolean(event.truncated);
      renderAgentToolCard(card);
      scrollAgentMessages();
    }
    // M1-F6：Agent 写入记忆成功时给状态提示，并在记忆面板打开时同步刷新列表
    if (event.ok && String(event.toolName || "") === "write_memory") {
      setAgentChatStatus("已记住新内容，可在「记忆」面板查看");
      if (elements.agentMemoryPanel && !elements.agentMemoryPanel.hidden) void refreshAgentMemories();
    }
  } else if (event.type === "subagent-created" || event.type === "subagent-started" || event.type === "subagent-finished" || event.type === "run-usage" && event.childRunId) {
    if (event.childRunId) {
      updateAgentSubagentEvent(event);
    }
  } else if (event.type === "run-finished") {
    cancelAwaitingAgentToolCards(event.runId);
    agentChatState.streamText = "";
    agentChatState.streamMessageEl = null;
    agentChatState.runId = "";
    setAgentRunning(false);
    setAgentChatStatus("");
    if (isCurrent) void openAgentSession(event.sessionId);
    void refreshAgentSessions();
  } else if (event.type === "run-error") {
    cancelAwaitingAgentToolCards(event.runId);
    agentChatState.runId = "";
    setAgentRunning(false);
    setAgentChatStatus("");
    showToast(`对话失败：${event.error || "未知错误"}`, "error");
    // 失败后放出续跑入口：已完成的工具调用都已落库，不必从零重开。
    if (isCurrent && elements.agentResume) elements.agentResume.hidden = false;
    if (isCurrent) void openAgentSession(event.sessionId);
  } else if (event.type === "run-cancelled") {
    cancelAwaitingAgentToolCards(event.runId);
    agentChatState.streamText = "";
    agentChatState.streamMessageEl = null;
    agentChatState.runId = "";
    setAgentRunning(false);
    setAgentChatStatus("已停止本次回复，未保存半截回答");
    if (isCurrent && elements.agentResume) elements.agentResume.hidden = false;
    if (isCurrent) void openAgentSession(event.sessionId);
  } else if (event.type === "context-usage") {
    agentChatState.contextTokens = Number(event.estimatedTokens) || 0;
    agentChatState.budget = Number(event.budget) || agentChatState.budget;
    renderAgentContextMeter();
    if (elements.agentContextPanel && !elements.agentContextPanel.hidden) renderAgentContextPanel();
  } else if (event.type === "context-warning") {
    // F7：接近窗口上限（约 XX% = 当前估算 / 会话窗口）
    if (isCurrent) {
      const budget = Number(agentChatState.budget) || 0;
      const percent = budget > 0 ? Math.round((Number(event.current) || 0) / budget * 100) : 0;
      setAgentChatStatus(`上下文接近上限（约 ${percent}%）`);
    }
  } else if (event.type === "context-compressed") {
    // F7：压缩成功。meter 随后会被 runtime 重发的 context-usage 事件校准
    if (isCurrent) {
      const rounds = Number(event.compressedRounds) || 0;
      const saved = Math.max(0, (Number(event.beforeTokens) || 0) - (Number(event.afterTokens) || 0));
      setAgentChatStatus(`已压缩历史：${rounds} 条 → 节省约 ${saved} tokens`);
      if (Number(event.afterTokens) > 0) agentChatState.contextTokens = Number(event.afterTokens);
      renderAgentContextMeter();
      if (elements.agentContextPanel && !elements.agentContextPanel.hidden) void refreshAgentContextPanel();
    }
  } else if (event.type === "context-compress-failed") {
    if (isCurrent) setAgentChatStatus("自动压缩失败，历史保持不变");
  }
}

elements.agentSessionList?.addEventListener("click", async (event) => {
  const open = event.target.closest(".agent-session-open");
  const rename = event.target.closest(".agent-session-rename");
  const del = event.target.closest(".agent-session-delete");
  if (open?.dataset.sessionId) {
    void openAgentSession(open.dataset.sessionId);
    return;
  }
  if (rename?.dataset.sessionId) {
    const current = agentChatState.sessions.find((session) => session.id === rename.dataset.sessionId);
    agentChatState.renamingSessionId = rename.dataset.sessionId;
    agentChatState.renameDraft = current?.title || "";
    renderAgentSessionList();
    return;
  }
  if (del?.dataset.sessionId) {
    if (!window.confirm("删除该会话？此操作不可撤销。")) return;
    await window.workbench.agentDeleteSession(del.dataset.sessionId).catch(() => {});
    if (agentChatState.session?.id === del.dataset.sessionId) {
      agentChatState.session = null;
      localStorage.removeItem("personal_workbench_agent_session");
      renderAgentMessages();
      if (elements.agentChatTitle) elements.agentChatTitle.textContent = "对话";
    }
    await refreshAgentSessions();
  }
});
elements.agentSend?.addEventListener("click", () => { void sendAgentMessage(); });
elements.agentInput?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  if (event.isComposing || event.keyCode === 229) return; // IME 组合确认时回车不发送
  if (event.ctrlKey || event.metaKey) {
    // 探针证据：Chromium(Blink) 在 Windows/Linux 对 Ctrl+Enter 不插入换行（macOS 为 Cmd），
    // 走默认行为等于无响应；此处手动在光标处插入换行，兑现“Enter 发送、Ctrl+Enter 换行”。
    event.preventDefault();
    const input = elements.agentInput;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.value = input.value.slice(0, start) + "\n" + input.value.slice(end);
    input.selectionStart = start + 1;
    input.selectionEnd = start + 1;
    return;
  }
  if (event.shiftKey || event.altKey) return; // Shift/Alt+Enter 走默认换行
  event.preventDefault();
  void sendAgentMessage();
});
elements.agentStop?.addEventListener("click", stopAgentRun);
elements.agentResume?.addEventListener("click", () => { void resumeAgentRun(); });

// F3：审批卡按钮（事件委托）。立即禁用防重复提交；approval-resolved 事件撤下审批区收尾，失败恢复并 toast。
elements.agentMessages?.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const button = target ? target.closest("[data-approval-action]") : null;
  if (!button) return;
  const card = agentChatState.toolCards.find((item) => item.approvalId && item.approvalId === String(button.dataset.approvalId || ""));
  if (!card || card.status !== "awaiting" || !card.el) return;
  const decision = button.dataset.approvalAction === "allow" ? "allow" : "deny";
  const textarea = card.el.querySelector(".agent-approval-content");
  // 仅当 textarea 处于可编辑展示态（非 hidden）才收集 editedContent；
  // hidden 态（如 write_file 且 args.content 非字符串，卡片不可编辑）不携带该字段，
  // 避免空串被映射为 {content:""} 误覆盖。
  const editedContent = textarea && !textarea.hidden ? textarea.value : undefined;
  const rememberInput = card.el.querySelector(".agent-approval-remember:not([hidden]) input");
  const rememberDir = Boolean(rememberInput && rememberInput.checked);
  // 文件级授权比目录级更紧；两个都勾时按更紧的一档走，不把整个目录放出去。
  const rememberFileInput = card.el.querySelector(".agent-approval-remember-file:not([hidden]) input");
  const rememberFile = Boolean(rememberFileInput && rememberFileInput.checked);
  const actionButtons = card.el.querySelectorAll("[data-approval-action]");
  actionButtons.forEach((node) => { node.disabled = true; });
  window.workbench.agentApproval({
    approvalId: card.approvalId,
    decision,
    ...(editedContent !== undefined ? { editedContent } : {}),
    ...(rememberDir && !rememberFile ? { rememberDir: true } : {}),
    ...(rememberFile ? { rememberFile: true } : {})
  }).then((result) => {
    if (result && result.ok === false) {
      actionButtons.forEach((node) => { node.disabled = false; });
      showToast(`审批提交失败：${result.error || "未知错误"}`, "error");
    }
  }).catch(() => {
    actionButtons.forEach((node) => { node.disabled = false; });
    showToast("审批提交失败", "error");
  });
});
elements.agentNewSession?.addEventListener("click", () => {
  agentChatState.session = null;
  agentChatState.budget = 256000; // F7：新建会话回到默认窗口口径
  localStorage.removeItem("personal_workbench_agent_session");
  setAgentChatStatus("");
  if (elements.agentChatTitle) elements.agentChatTitle.textContent = "新对话";
  renderAgentContextMeter();
  renderAgentMessages();
  renderAgentSessionList();
  agentSkillPicker?.syncSession();
});

async function initAgentChatView() {
  if (!agentChatState.initialized) {
    agentChatState.initialized = true;
    agentModelPicker = createModelPicker({ button: elements.agentModelButton, panel: elements.agentModelPanel, onSelect: () => {} });
    if (elements.agentModelButton) elements.agentModelButton.dataset.placeholder = "选择模型";
    agentSkillPicker = createSkillPicker({ button: elements.agentSkillsButton, panel: elements.agentSkillsPanel });
    window.workbench.onAgentEvent?.(handleAgentEvent);
  }
  try {
    // F7 口径统一：对话视图 budget 不再以 prefs.agentContextBudget 为初值，
    // 打开会话时从 session.contextConfig.windowSize 同步（renderer 只保留 256k 缺省）
    const config = await window.workbench.aiGetConfig();
    agentChatState.catalog = config?.catalog || null;
    agentModelPicker?.setCatalog(config?.catalog);
    if (!agentModelPicker?.getCurrent()) agentModelPicker?.setCurrent(config?.defaultModel || "");
  } catch {}
  await refreshAgentSessions();
  const saved = localStorage.getItem("personal_workbench_agent_session");
  if (saved && agentChatState.sessions.some((session) => session.id === saved)) {
    await openAgentSession(saved);
  } else {
    renderAgentMessages();
  }
  renderAgentContextMeter();
  renderAgentChatStatus();
}

elements.navTaskCenter?.addEventListener("click", () => activateTab(TASK_CENTER_ID));
elements.navDiagnostics?.addEventListener("click", () => activateTab(DIAGNOSTICS_ID));
elements.navWorkflow?.addEventListener("click", () => activateTab(WORKFLOW_ID));
elements.navAgentChat?.addEventListener("click", () => activateTab(AGENT_CHAT_ID));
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
elements.pageFindRoleRead?.addEventListener("click", async () => {
  if (pageFindRoleBusy || !window.workbench.readFindReplaceRoleClipboard) return;
  setPageFindRoleBusy(true);
  try {
    const previousToken = pageFindRoleClipboard?.token || "";
    if (previousToken && window.workbench.releaseFindReplaceRoleClipboard) {
      await window.workbench.releaseFindReplaceRoleClipboard(previousToken).catch(() => {});
    }
    pageFindRoleClipboard = null;
    if (elements.pageReplaceValue) {
      elements.pageReplaceValue.disabled = false;
      elements.pageReplaceValue.value = "";
      elements.pageReplaceValue.removeAttribute("title");
    }
    if (elements.pageFindRoleClear) elements.pageFindRoleClear.hidden = true;
    setPageFindRoleStatus("正在读取剪贴板…");
    const readTarget = pageFindReplaceWebview || pageFindReplaceTarget();
    const readTargetId = pageFindWebContentsId(readTarget);
    if (!readTarget || !readTargetId) {
      setPageFindRoleStatus("当前没有可操作的网页标签", "error");
      return;
    }
    const result = await window.workbench.readFindReplaceRoleClipboard(readTargetId).catch((error) => ({
      ok: false,
      error: error?.message || "读取剪贴板失败"
    }));
    if (!result?.ok || !result.token || !result.role?.id || !result.role?.label) {
      if (elements.pageFindRoleClear) elements.pageFindRoleClear.hidden = true;
      setPageFindRoleStatus(result?.error || "剪贴板中没有真实蓝色角色", "error");
      return;
    }
    pageFindRoleClipboard = result;
    if (elements.pageReplaceValue) {
      // Show a human-readable preview; the serialized tag stays in the protected
      // main-process snapshot and is never used as a text replacement value.
      elements.pageReplaceValue.value = result.role.label;
      elements.pageReplaceValue.title = `真实角色 ID: ${result.role.id}`;
      elements.pageReplaceValue.disabled = true;
    }
    if (elements.pageFindRoleClear) {
      elements.pageFindRoleClear.hidden = false;
      elements.pageFindRoleClear.disabled = false;
    }
    setPageFindRoleStatus(`已读取角色「${result.role.label}」 · ID: ${result.role.id}`, "ready");
    schedulePageFindReplaceInspect();
  } finally {
    setPageFindRoleBusy(false);
    schedulePageFindReplaceInspect();
  }
});
elements.pageFindRoleClear?.addEventListener("click", () => clearPageFindRoleClipboard());
elements.pageFindReplaceConfirmOk?.addEventListener("click", () => finishPageFindReplaceConfirmation(true));
elements.pageFindReplaceConfirmCancel?.addEventListener("click", () => finishPageFindReplaceConfirmation(false));
elements.pageFindReplaceConfirmX?.addEventListener("click", () => finishPageFindReplaceConfirmation(false));
elements.pageFindReplaceConfirmDialog?.addEventListener("cancel", (event) => {
  event.preventDefault();
  finishPageFindReplaceConfirmation(false);
});
elements.pageFindReplaceConfirmDialog?.addEventListener("close", () => {
  if (pageFindRoleConfirmResolver) finishPageFindReplaceConfirmation(false);
});
elements.pageFindQuery?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  void executePageFindReplace(event.shiftKey ? "previous" : "next");
});
elements.pageFindPrevious?.addEventListener("click", () => void executePageFindReplace("previous"));
elements.pageFindNext?.addEventListener("click", () => void executePageFindReplace("next"));
elements.pageReplaceOne?.addEventListener("click", () => void executePageFindReplace("replace"));
elements.pageReplaceAll?.addEventListener("click", async () => {
  if (pageFindRoleBusy || pageFindRoleOperation) return;
  const query = elements.pageFindQuery?.value || "";
  if (!query) return;
  const replacement = elements.pageReplaceValue?.value || "";
  const roleTarget = pageFindRoleTarget();
  const destination = roleTarget
    ? `真实蓝色角色「${roleTarget.label}」（ID: ${roleTarget.id}）`
    : `“${replacement}”`;
  const accepted = await requestPageFindReplaceConfirmation(`确定将当前页面中的“${query}”全部替换为${destination}吗？`);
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
  if (event.key === "Escape" && elements.pageFindReplaceConfirmDialog?.open) {
    event.preventDefault();
    event.stopPropagation();
    finishPageFindReplaceConfirmation(false);
    return;
  }
  if (event.key === "Escape" && !elements.pageFindReplacePanel?.hidden) {
    event.stopPropagation();
    closePageFindReplacePanel();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isPageReturnMenuOpen()) closePageReturnMenus();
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
        decisionPageId: decision.pageId || "",
        pageTabsEnabled: Boolean(tab?.returnBookmarkEnabled),
        webTabCount: tabs.filter((candidate) => (candidate.type || "web") === "web").length
      }
    });
    if (decision.type === "native") {
      webview.goBack();
      return;
    }
    // Native history is empty (e.g. a popup-created page starts at its deep
    // URL): step back to the internal page this page was opened from, or to
    // the entry's home page when the source is gone.
    if (decision.type === "page") {
      activateWebPage(tab.id, decision.pageId);
      return;
    }
    // Last resort: the entry's configured home URL, so the user can always
    // leave the current page.
    if (decision.type === "home" && webview) {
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
      webview.loadURL(normalizeWorkbenchWebviewUrl(home));
    }
  } catch (error) {
    console.warn("返回主页失败:", error);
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
    data.returnBookmarkEnabled = document.querySelector("#tab-return-bookmark-enabled").checked;
    const baseUrlChanged = Boolean(existingTab && existingTab.url !== data.url);
    let liveUrl = "";
    if (!baseUrlChanged && existingTab) {
      try {
        liveUrl = webviewForTab(id)?.getURL?.() || "";
      } catch {}
      if ((existingTab.type || "web") === type && (type !== "local-web" || existingTab.localPath === data.localPath)) {
        data.pages = existingTab.pages;
        data.activePageId = existingTab.activePageId;
      }
    }
    data.lastSessionUrl = normalizeReturnBookmarkUrl(
      baseUrlChanged ? data.url : (liveUrl || existingTab?.lastSessionUrl || data.url)
    );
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
      Object.keys(existingTab).forEach((key) => delete existingTab[key]);
      Object.assign(existingTab, data);
      if (existingTab.nameSource === "page") {
        existingTab.name = resolveWebTabName(existingTab, existingTab.pages?.find((page) => page.id === "home")?.name || "");
      }
      refreshVisiblePageTabRails();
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
  closeWorkbenchTab(id);
  elements.tabDialog.close();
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
    
    // 不关闭弹窗：扩展表单与偏好表单共用一个 dialog，
    // 关掉会把其他分类里尚未保存的修改一起丢掉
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

  // 拖拽窗口会以接近每帧的频率触发 resize，而下面三件事每次都要跨进程：
  // fitWebviewZoom 对每个可见 webview 做 setZoomFactor + executeJavaScript（并在 guest 页内触发完整重排）、
  // resizeTerminal 一次 IPC、tabTerminals 循环内每个 CLI 标签各一次 resizeCliTerminal IPC。
  // 3 个 webview + 2 个 CLI 标签时约 360 次跨进程调用/秒，明显掉帧。
  // 原作者已为 updateAllEmbeddedPositions 写了 150ms 节流，只是漏了其余子步骤 —— 现在一并并入同一个定时器。
  // 终端尺寸与缩放都只需要「停下来之后是对的」，不需要每一帧都对，所以节流不改变可见结果。
  clearTimeout(windowResizeTimeout);
  windowResizeTimeout = setTimeout(() => {
    updateAllEmbeddedPositions(false);
    fitWebviewZoom();
    window.workbench.resizeTerminal({ cols: terminal.cols, rows: terminal.rows });
    tabTerminals.forEach((termObj, tId) => {
      try {
        termObj.fitAddon.fit();
        window.workbench.resizeCliTerminal(tId, {
          cols: termObj.terminal.cols,
          rows: termObj.terminal.rows
        });
      } catch {}
    });
  }, 150);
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
  if (isPageReturnMenuOpen()) {
    const railPath = path.find((node) => node instanceof Element && node.classList?.contains("page-return-bookmark"));
    closePageReturnMenus(railPath || null);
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
