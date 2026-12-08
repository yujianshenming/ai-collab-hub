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

function isBuiltinViewId(id) {
  return id === TASK_CENTER_ID || id === WEEKLY_REPORT_ID || id === TOKENBOX_ID || id === HOMEWORK_VARIANCE_ID || id === HOMEWORK_INJECTOR_ID;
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
const VALID_WORKBENCH_THEMES = new Set(["sakura", "sky", "morning", "night"]);

function normalizeWorkbenchTheme(theme) {
  return VALID_WORKBENCH_THEMES.has(theme) ? theme : "morning";
}

function applyWorkbenchTheme(theme) {
  const normalized = normalizeWorkbenchTheme(theme);
  document.body.dataset.theme = normalized;
  localStorage.setItem(themeStorageKey, normalized);
  document.querySelectorAll("[data-quick-theme]").forEach((dot) => {
    dot.classList.toggle("is-active", dot.dataset.quickTheme === normalized);
  });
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
let tokenboxQueuedCachedOnly = false;
let activeTokenboxReconciliation = null;
let activeTokenboxDonut = { segments: [], total: 0 };
let activeTokenboxTrend = { rows: [], metric: "tokens" };
let activeTokenboxEvidenceRows = [];
let tokenboxEvidenceLimit = 150;
let tokenboxDailyExpanded = false;
let tokenboxModelQuery = "";
let tokenboxModelSort = "tokens";
let tokenboxUnpricedOnly = false;
let tokenboxCustomRates = {};
let tokenboxDrillPrev = null;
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
  menuMorePop: document.querySelector("#menu-more-pop"),
  menuMoreButton: document.querySelector("#menu-more-button"),
  menuReloadButton: document.querySelector("#menu-reload-button"),
  navTaskCenter: document.querySelector("#nav-task-center"),
  navWeeklyReport: document.querySelector("#nav-weekly-report"),
  navTokenbox: document.querySelector("#nav-tokenbox"),
  navHomeworkVariance: document.querySelector("#nav-homework-variance"),
  navHomeworkInjector: document.querySelector("#nav-homework-injector"),
  navQuickSettings: document.querySelector("#nav-quick-settings"),
  cmdPaletteTrigger: document.querySelector("#cmd-palette-trigger"),
  arcThemeDots: document.querySelector("#arc-theme-dots"),
  arcLoadPolicyBtn: document.querySelector("#arc-load-policy-btn"),
  arcSleepAllBtn: document.querySelector("#arc-sleep-all-btn"),
  automationRadarBtn: document.querySelector("#automation-radar-btn"),
  automationRadarText: document.querySelector("#automation-radar-text"),
  automationHubDialog: document.querySelector("#automation-hub-dialog"),
  automationHubSub: document.querySelector("#automation-hub-sub"),
  automationHubClose: document.querySelector("#automation-hub-close"),
  autoTabRadar: document.querySelector("#auto-tab-radar"),
  autoTabRadarCount: document.querySelector("#auto-tab-radar-count"),
  autoTabDispatch: document.querySelector("#auto-tab-dispatch"),
  autoTabRules: document.querySelector("#auto-tab-rules"),
  autoTabLog: document.querySelector("#auto-tab-log"),
  autoTabLogCount: document.querySelector("#auto-tab-log-count"),
  autoPanelRadar: document.querySelector("#auto-panel-radar"),
  autoPendingActions: document.querySelector("#auto-pending-actions"),
  autoPanelDispatch: document.querySelector("#auto-panel-dispatch"),
  autoDispatchSessions: document.querySelector("#auto-dispatch-sessions"),
  autoDispatchUrls: document.querySelector("#auto-dispatch-urls"),
  autoDispatchRunBtn: document.querySelector("#auto-dispatch-run-btn"),
  autoDispatchHint: document.querySelector("#auto-dispatch-hint"),
  autoPanelRules: document.querySelector("#auto-panel-rules"),
  autoPanelLog: document.querySelector("#auto-panel-log"),
  autoRadarList: document.querySelector("#auto-radar-list"),
  autoRulesList: document.querySelector("#auto-rules-list"),
  autoWorklogList: document.querySelector("#auto-worklog-list"),
  autoCopyWorklogBtn: document.querySelector("#auto-copy-worklog-btn"),
  autoOpenReportBtn: document.querySelector("#auto-open-report-btn"),
  autoClearLogBtn: document.querySelector("#auto-clear-log-btn"),
  tcPulseBar: document.querySelector("#tc-pulse-bar"),
  tcPulseToken: document.querySelector("#tc-pulse-token"),
  tcPulseTokenText: document.querySelector("#tc-pulse-token-text"),
  tcPulseReport: document.querySelector("#tc-pulse-report"),
  tcPulseReportText: document.querySelector("#tc-pulse-report-text"),
  tcPulseCmd: document.querySelector("#tc-pulse-cmd"),
  cmdPaletteDialog: document.querySelector("#cmd-palette-dialog"),
  cmdPaletteInput: document.querySelector("#cmd-palette-input"),
  cmdPaletteList: document.querySelector("#cmd-palette-list"),
  taskCenterBadge: document.querySelector("#task-center-badge"),
  taskCenterView: document.querySelector("#task-center-view"),
  weeklyReportView: document.querySelector("#weekly-report-view"),
  tokenboxView: document.querySelector("#tokenbox-view"),
  homeworkVarianceView: document.querySelector("#homework-variance-view"),
  homeworkInjectorView: document.querySelector("#homework-injector-view"),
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
  tokenboxCustomDates: document.querySelector("#tokenbox-custom-dates"),
  tokenboxDateFrom: document.querySelector("#tokenbox-date-from"),
  tokenboxDateTo: document.querySelector("#tokenbox-date-to"),
  tokenboxRefresh: document.querySelector("#tokenbox-refresh"),
  tokenboxCustomPricingBtn: document.querySelector("#tokenbox-custom-pricing-btn"),
  tokenboxCopyBrief: document.querySelector("#tokenbox-copy-brief"),
  tokenboxExportJson: document.querySelector("#tokenbox-export-json"),
  tokenboxExportCsv: document.querySelector("#tokenbox-export-csv"),
  tokenboxStatus: document.querySelector("#tokenbox-status"),
  tokenboxDrillBanner: document.querySelector("#tokenbox-drill-banner"),
  tokenboxDrillText: document.querySelector("#tokenbox-drill-text"),
  tokenboxDrillReset: document.querySelector("#tokenbox-drill-reset"),
  tokenboxTotalTokens: document.querySelector("#tokenbox-total-tokens"),
  tokenboxTotalDelta: document.querySelector("#tokenbox-total-delta"),
  tokenboxTotalSub: document.querySelector("#tokenbox-total-sub"),
  tokenboxOfficialCost: document.querySelector("#tokenbox-official-cost"),
  tokenboxCostDelta: document.querySelector("#tokenbox-cost-delta"),
  tokenboxOfficialCostSub: document.querySelector("#tokenbox-official-cost-sub"),
  tokenboxCacheHitRate: document.querySelector("#tokenbox-cache-hit-rate"),
  tokenboxCacheDelta: document.querySelector("#tokenbox-cache-delta"),
  tokenboxCacheSavedSub: document.querySelector("#tokenbox-cache-saved-sub"),
  tokenboxActualCost: document.querySelector("#tokenbox-actual-cost"),
  tokenboxRequests: document.querySelector("#tokenbox-requests"),
  tokenboxRequestsDelta: document.querySelector("#tokenbox-requests-delta"),
  tokenboxRequestsSub: document.querySelector("#tokenbox-requests-sub"),
  tokenboxModelCount: document.querySelector("#tokenbox-model-count"),
  tokenboxModelCountSub: document.querySelector("#tokenbox-model-count-sub"),
  tokenboxBillableInput: document.querySelector("#tokenbox-billable-input"),
  tokenboxUnpricedCard: document.querySelector("#tokenbox-unpriced-card"),
  tokenboxUnpricedCount: document.querySelector("#tokenbox-unpriced-count"),
  tokenboxUnpricedSub: document.querySelector("#tokenbox-unpriced-sub"),
  tokenboxProviderStrip: document.querySelector("#tokenbox-provider-strip"),
  tokenboxInsights: document.querySelector("#tokenbox-insights"),
  tokenboxWarningList: document.querySelector("#tokenbox-warning-list"),
  tokenboxSessionsBody: document.querySelector("#tokenbox-sessions-body"),
  tokenboxModelSearch: document.querySelector("#tokenbox-model-search"),
  tokenboxModelSort: document.querySelector("#tokenbox-model-sort"),
  tokenboxUnpricedOnly: document.querySelector("#tokenbox-unpriced-only"),
  tokenboxModelsBody: document.querySelector("#tokenbox-models-body"),
  tokenboxTrendWrap: document.querySelector("#tokenbox-trend-wrap"),
  tokenboxTrendChart: document.querySelector("#tokenbox-trend-chart"),
  tokenboxTrendTip: document.querySelector("#tokenbox-trend-tip"),
  tokenboxTrendLegend: document.querySelector("#tokenbox-trend-legend"),
  tokenboxDailyBody: document.querySelector("#tokenbox-daily-body"),
  tokenboxDailyFooter: document.querySelector("#tokenbox-daily-footer"),
  tokenboxDailyToggle: document.querySelector("#tokenbox-daily-toggle"),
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
  tokenboxEvidenceSummary: document.querySelector("#tokenbox-evidence-summary"),
  tokenboxEvidenceBody: document.querySelector("#tokenbox-evidence-body"),
  tokenboxEvidenceFooter: document.querySelector("#tokenbox-evidence-footer"),
  tokenboxEvidenceMore: document.querySelector("#tokenbox-evidence-more"),
  tokenboxEvidenceDialog: document.querySelector("#tokenbox-evidence-dialog"),
  tokenboxEvidenceClose: document.querySelector("#tokenbox-evidence-close"),
  tokenboxPricingDialog: document.querySelector("#tokenbox-pricing-dialog"),
  tokenboxPricingClose: document.querySelector("#tokenbox-pricing-close"),
  tokenboxPricingModel: document.querySelector("#tokenbox-pricing-model"),
  tokenboxPricingModelList: document.querySelector("#tokenbox-pricing-model-list"),
  tokenboxPricingPreset: document.querySelector("#tokenbox-pricing-preset"),
  tokenboxPricingInput: document.querySelector("#tokenbox-pricing-input"),
  tokenboxPricingOutput: document.querySelector("#tokenbox-pricing-output"),
  tokenboxPricingCacheRead: document.querySelector("#tokenbox-pricing-cache-read"),
  tokenboxPricingCacheWrite: document.querySelector("#tokenbox-pricing-cache-write"),
  tokenboxPricingSave: document.querySelector("#tokenbox-pricing-save"),
  tokenboxPricingStatus: document.querySelector("#tokenbox-pricing-status"),
  tokenboxPricingListBody: document.querySelector("#tokenbox-pricing-list-body"),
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
  btnPurgeExpiredTasks: document.querySelector("#btn-purge-expired-tasks"),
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
    taskRailCollapsed: false,
    sidebarCollapsed: localStorage.getItem(sidebarStorageKey) === "true",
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
    taskRailCollapsed: saved.taskRailCollapsed === true,
    sidebarCollapsed: saved.sidebarCollapsed === true || fallback.sidebarCollapsed,
    rightSidebarWidth: normalizeWorkspaceDimension(saved.rightSidebarWidth, 280, 1800),
    bottomSidebarHeight: normalizeWorkspaceDimension(saved.bottomSidebarHeight, 150, 1600)
  };
}

function saveWorkspaceState() {
  const appShell = document.querySelector(".app-shell");
  const workspace = elements.workspace;
  const style = document.documentElement.style;
  const state = {
    version: 1,
    activeTabId,
    rightSplitTabId: appShell?.classList.contains("right-sidebar-open") ? rightSplitTabId : null,
    bottomSplitTabId: workspace?.classList.contains("bottom-sidebar-open") ? bottomSplitTabId : null,
    rightSidebarOpen: Boolean(appShell?.classList.contains("right-sidebar-open") && rightSplitTabId),
    bottomSidebarOpen: Boolean(workspace?.classList.contains("bottom-sidebar-open") && bottomSplitTabId),
    taskRailCollapsed: Boolean(taskRailCollapsed),
    sidebarCollapsed: Boolean(appShell?.classList.contains("sidebar-collapsed")),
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
  if (typeof markAutomationPageSeen === "function") markAutomationPageSeen(tabId, pageId);
}

function closeWebPage(tabId, pageId) {
  const tab = tabs.find((entry) => entry.id === tabId);
  const index = tab?.pages?.findIndex((page) => page.id === pageId) ?? -1;
  if (index < 0) return;
  const viewport = document.querySelector(`.tab-viewport[data-id="${tabId}"]`);
  const webview = [...(viewport?.querySelectorAll(".tab-webview") || [])].find((view) => view.dataset.pageId === pageId);
  if (webview) {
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
  if (typeof removeAutomationPage === "function") removeAutomationPage(tabId, pageId);
  if (typeof updateTabLoadHud === "function") updateTabLoadHud();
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
    if (webview === activeWebview()) elements.reloadButton.classList.add("loading");
    reportAutomationPageEvent(tab, page, webview, "running", "页面正在加载或运行");
  });
  webview.addEventListener("did-stop-loading", () => {
    if (!isWebviewLoadRecoveryPending(webview)) clearWebviewLoadRecovery(webview);
    if (webview === activeWebview()) {
      elements.reloadButton.classList.remove("loading");
      updateAddressFromWebview(webview);
    }
    const isVisible = isWebPageCurrentlyVisible(tab.id, page.id);
    reportAutomationPageEvent(tab, page, webview, isVisible ? "idle" : "done", isVisible ? "已就绪" : "后台加载完成，可查看结果");
  });
  webview.addEventListener("did-fail-load", (event) => {
    scheduleWebviewLoadRecovery(page, webview, event);
    if (event?.errorCode !== -3) {
      reportAutomationPageEvent(tab, page, webview, "attention", `加载异常 (${event?.errorDescription || event?.errorCode || "网络错误"})`);
    }
  });
  const handleMainFrameNavigation = (event, inPage = false) => {
    if (event.isMainFrame === false) return;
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
    installSpaStreamProbeOnWebview(webview);
    updateTabLoadHud();
  });
  webview.addEventListener("console-message", (event) => {
    if (!window.WorkbenchAutomation || !automationStore?.isRuleEnabled("spa-stream-probe")) return;
    const signal = window.WorkbenchAutomation.parseProbeConsoleMessage(event?.message);
    if (!signal) return;
    reportAutomationPageEvent(tab, page, webview, signal.status, signal.detail);
  });
  webview.addEventListener("page-title-updated", (event) => {
    updateWebPageTitle(tab, page, webview, event.title || "");
    const titleSignal = window.WorkbenchAutomation?.classifyTitleSignal(event.title || "");
    if (titleSignal && !isWebPageCurrentlyVisible(tab.id, page.id)) {
      reportAutomationPageEvent(tab, page, webview, titleSignal, `标题更新：${String(event.title || "").slice(0, 48)}`);
    }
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
  if (range === "month") {
    const today = new Date();
    filter.from = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
    filter.to = tokenboxLocalDateKey(today);
  } else if (range === "custom") {
    const from = String(elements.tokenboxDateFrom?.value || "").trim();
    const to = String(elements.tokenboxDateTo?.value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) filter.from = from;
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) filter.to = to;
    if (filter.from && filter.to && filter.from > filter.to) {
      const swap = filter.from;
      filter.from = filter.to;
      filter.to = swap;
    }
  } else if (range !== "all") {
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

function formatTokenboxCompact(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const abs = Math.abs(number);
  if (abs >= 1e9) return `${(number / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(number / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(number / 1e3).toFixed(1)}K`;
  return new Intl.NumberFormat("en-US").format(number);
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

const TOKENBOX_COST_SCALE = 10000000000n;
const TOKENBOX_TOKENS_PER_MILLION = 1000000n;
function tokenboxParseDecimalScaled(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d+(?:\.\d{1,10})?$/.test(raw)) return null;
  const [integer, fraction = ""] = raw.split(".");
  return BigInt(integer) * TOKENBOX_COST_SCALE + BigInt(fraction.padEnd(10, "0"));
}
function tokenboxFormatScaled(value) {
  const negative = value < 0n;
  const text = (negative ? -value : value).toString().padStart(11, "0");
  const fraction = text.slice(-10).replace(/0+$/, "");
  return `${negative ? "-" : ""}${text.slice(0, -10)}${fraction ? `.${fraction}` : ""}`;
}
function tokenboxRoundScaled(numerator, denominator) {
  let quotient = numerator / denominator;
  const twice = (numerator % denominator) * 2n;
  if (twice > denominator || (twice === denominator && quotient % 2n !== 0n)) quotient += 1n;
  return quotient;
}
function tokenboxComputeCustomCostScaled(row, rate) {
  if (!row || !rate) return null;
  const inRate = tokenboxParseDecimalScaled(rate.input);
  const outRate = tokenboxParseDecimalScaled(rate.output);
  const crRate = tokenboxParseDecimalScaled(rate.cache_read ?? "0");
  const cwRate = tokenboxParseDecimalScaled(rate.cache_write ?? "0");
  if (inRate === null || outRate === null || crRate === null || cwRate === null) return null;
  const inTok = BigInt(Math.max(0, Math.round(Number(row.input_tokens) || 0)));
  const outTok = BigInt(Math.max(0, Math.round(Number(row.output_tokens) || 0)));
  const crTok = BigInt(Math.max(0, Math.round(Number(row.cache_read_tokens) || 0)));
  const cwTok = BigInt(Math.max(0, Math.round(Number(row.cache_write_tokens) || 0)));
  const numerator = inTok * inRate + outTok * outRate + crTok * crRate + cwTok * cwRate;
  return tokenboxRoundScaled(numerator, TOKENBOX_TOKENS_PER_MILLION);
}
function tokenboxModelCustomRate(row) {
  if (!row || !tokenboxCustomRates) return null;
  if (row.model && tokenboxCustomRates[row.model]) return tokenboxCustomRates[row.model];
  if (Array.isArray(row.raw_aliases)) {
    for (const alias of row.raw_aliases) {
      if (tokenboxCustomRates[alias]) return tokenboxCustomRates[alias];
    }
  }
  return null;
}

const TOKENBOX_PROVIDER_LABELS = { codex: "Codex", claude_code: "Claude Code", grok: "Grok", hermes: "Hermes" };
const TOKENBOX_CHART_SEGMENTS = 8;
const TOKENBOX_DONUT_RADIUS = 78;
const TOKENBOX_DAILY_COLLAPSED_LIMIT = 30;
const TOKENBOX_EVIDENCE_PAGE_SIZE = 150;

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
          <span class="tokenbox-donut-legend-value">${formatTokenboxCompact(row.tokens)}<small>${share}%</small></span>
        </li>`;
      }).join("")
      : '<li class="tokenbox-donut-empty">当前筛选范围暂无用量</li>';
  }
}

function renderTokenboxProviderStrip(providers) {
  const container = elements.tokenboxProviderStrip;
  if (!container) return;
  const list = Array.isArray(providers) ? providers : [];
  if (!list.length) {
    container.innerHTML = "";
    return;
  }
  const activeProvider = tokenboxProviderKey(elements.tokenboxProvider?.value || "all");
  container.innerHTML = list.map((item) => {
    const key = tokenboxProviderKey(item.provider_key || item.provider);
    const selectVal = key === "claude_code" ? "claude" : key;
    const isSelected = activeProvider === key;
    const share = Number(item.token_share) || 0;
    const costText = item.cost_status === "未定价模型"
      ? "待补单价"
      : formatTokenboxCost(item.official_cost);
    return `<button class="tokenbox-provider-card${isSelected ? " is-selected" : ""}" type="button" data-provider="${key}" data-tokenbox-pick-provider="${selectVal}" title="点击${isSelected ? "取消" : "筛选"} ${escapeHtml(item.provider)}">
      <div class="tokenbox-provider-top">
        ${tokenboxProviderBadge(item.provider)}
        <span class="tokenbox-provider-share">${share.toFixed(1)}%</span>
      </div>
      <div class="tokenbox-provider-tokens">${formatTokenboxCompact(item.total_tokens)} Token</div>
      <div class="tokenbox-provider-bar"><i style="width:${Math.min(100, Math.max(2, share))}%"></i></div>
      <div class="tokenbox-provider-meta">
        <span>${formatTokenboxNumber(item.requests)} 请求</span>
        <span>${formatTokenboxNumber(item.sessions)} 会话</span>
        <span>缓存 ${escapeHtml(item.cache_hit_rate || "0.00%")}</span>
        <span>${escapeHtml(costText)}</span>
      </div>
    </button>`;
  }).join("");
}

function hideTokenboxTrendTip() {
  if (elements.tokenboxTrendTip) elements.tokenboxTrendTip.hidden = true;
}

function showTokenboxTrendTip(index, event) {
  const tip = elements.tokenboxTrendTip;
  const wrap = elements.tokenboxTrendWrap;
  const row = activeTokenboxTrend.rows[index];
  if (!tip || !wrap || !row) return;
  tip.innerHTML = `<strong>${escapeHtml(row.date || "—")}</strong>
    <span>总计 ${formatTokenboxNumber(row.total_tokens)} Token</span>
    <span>输入 ${formatTokenboxCompact(row.input_tokens)} · 输出 ${formatTokenboxCompact(row.output_tokens)}</span>
    <span>缓存读 ${formatTokenboxCompact(row.cache_read_tokens)} · 缓存写 ${formatTokenboxCompact(row.cache_write_tokens)}</span>
    <span>请求 ${formatTokenboxNumber(row.requests)} · 会话 ${formatTokenboxNumber(row.sessions)} · 命中 ${escapeHtml(row.cache_hit_rate || "0.00%")}</span>
    <span>官方估算 ${escapeHtml(formatTokenboxCost(row.official_cost))}</span>`;
  tip.hidden = false;
  const rect = wrap.getBoundingClientRect();
  const left = Math.min(Math.max(event.clientX - rect.left + 14, 8), Math.max(8, rect.width - tip.offsetWidth - 8));
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(event.clientY - rect.top - 10, 8)}px`;
}

function setTokenboxDeltaBadge(element, value, { suffix = "%", higherIsGood = false, title = "" } = {}) {
  if (!element) return;
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    element.hidden = true;
    element.textContent = "";
    element.className = "tokenbox-delta";
    return;
  }
  const num = Number(value);
  const sign = num > 0 ? "↑" : num < 0 ? "↓" : "→";
  const tone = num === 0
    ? ""
    : higherIsGood
      ? (num > 0 ? " is-good" : " is-bad")
      : (num > 0 ? " is-up" : " is-down");
  element.textContent = `${sign} ${Math.abs(num).toFixed(1)}${suffix}`;
  element.className = `tokenbox-delta${tone}`;
  element.title = title;
  element.hidden = false;
}

function renderTokenboxInsights(insights) {
  const container = elements.tokenboxInsights;
  if (!container) return;
  const list = Array.isArray(insights) ? insights : [];
  container.innerHTML = list.map((item) => `<article class="tokenbox-insight-card" data-kind="${escapeHtml(item.kind || "info")}">
      <div class="tokenbox-insight-head">
        <strong>${escapeHtml(item.title || "")}</strong>
        <span class="tokenbox-insight-metric">${escapeHtml(item.metric || "")}</span>
      </div>
      <p>${escapeHtml(item.detail || "")}</p>
    </article>`).join("");
}

function renderTokenboxSessions(sessions) {
  const body = elements.tokenboxSessionsBody;
  if (!body) return;
  const rows = Array.isArray(sessions) ? sessions : [];
  body.innerHTML = rows.length
    ? rows.map((row) => {
      const models = Array.isArray(row.models) ? row.models : [];
      const pills = models.slice(0, 3).map((m) => `<span class="tokenbox-model-pill">${escapeHtml(m)}</span>`).join("")
        + (models.length > 3 ? `<span class="tokenbox-model-pill">+${models.length - 3}</span>` : "");
      const span = row.first_date === row.last_date ? row.first_date : `${row.first_date} ~ ${row.last_date}`;
      const shortId = String(row.session_id || "").length > 26
        ? `${String(row.session_id).slice(0, 24)}…`
        : String(row.session_id || "—");
      return `<tr>
        <td title="${escapeHtml(row.session_id || "")}"><span class="tokenbox-session-id">${escapeHtml(shortId)}</span><span class="tokenbox-sub">占比 ${Number(row.token_share || 0).toFixed(1)}%</span></td>
        <td>${tokenboxProviderBadge(row.provider)}</td>
        <td><div class="tokenbox-model-pills">${pills}</div></td>
        <td>${escapeHtml(span || "—")}</td>
        <td>${formatTokenboxNumber(row.requests)}</td>
        <td><strong>${formatTokenboxNumber(row.total_tokens)}</strong><span class="tokenbox-sub">缓存 ${escapeHtml(row.cache_hit_rate || "0.00%")}</span></td>
        <td>${escapeHtml(formatTokenboxCost(row.official_cost))}<span class="tokenbox-sub">${escapeHtml(row.cost_status || "")}</span></td>
      </tr>`;
    }).join("")
    : '<tr><td class="tokenbox-empty" colspan="7">当前筛选范围暂无会话数据</td></tr>';
}

function buildTokenboxMarkdownBrief(snapshot) {
  if (!snapshot) return "";
  const t = snapshot.totals || {};
  const c = snapshot.comparison;
  const f = snapshot.forecast;
  const lines = [
    `# TokenBox 用量简报`,
    ``,
    `- **统计范围**：${elements.tokenboxProvider?.selectedOptions?.[0]?.textContent || "全部来源"} · ${elements.tokenboxRange?.selectedOptions?.[0]?.textContent || "自定义"}`,
    `- **总 Token**：${formatTokenboxNumber(t.total_tokens)}（输入 ${formatTokenboxCompact(t.input_tokens)} / 输出 ${formatTokenboxCompact(t.output_tokens)} / 缓存读 ${formatTokenboxCompact(t.cache_read_tokens)}）${c?.total_tokens_pct != null ? `，较上周期 ${c.total_tokens_pct > 0 ? "+" : ""}${c.total_tokens_pct}%` : ""}`,
    `- **官方估算成本**：${formatTokenboxCost(t.official_cost)}${c?.official_cost_pct != null ? `（较上周期 ${c.official_cost_pct > 0 ? "+" : ""}${c.official_cost_pct}%）` : ""}`,
    `- **缓存效率**：命中率 ${t.cache_hit_rate || "0.00%"}，预计节省 ${formatTokenboxCost(t.cache_saved_estimate)}`,
    `- **请求 / 会话**：${formatTokenboxNumber(t.requests)} 次请求 · ${formatTokenboxNumber(t.sessions)} 个会话 · ${formatTokenboxNumber(t.active_days)} 个活跃日`
  ];
  if (f?.basis_days > 0) {
    lines.push(`- **月度推算**：按日均 ${formatTokenboxCompact(f.daily_burn_tokens)} 推算，30 天预计 ${formatTokenboxCompact(f.projected_30d_tokens)} Token / ${formatTokenboxCost(f.projected_30d_cost)}`);
  }
  if (Array.isArray(snapshot.providers) && snapshot.providers.length) {
    lines.push(``, `## 来源分布`, ``, `| 来源 | Token | 占比 | 请求 | 缓存命中 | 官方估算 |`, `| --- | ---: | ---: | ---: | ---: | ---: |`);
    for (const p of snapshot.providers) {
      lines.push(`| ${p.provider} | ${formatTokenboxCompact(p.total_tokens)} | ${Number(p.token_share || 0).toFixed(1)}% | ${formatTokenboxNumber(p.requests)} | ${p.cache_hit_rate} | ${formatTokenboxCost(p.official_cost)} |`);
    }
  }
  if (Array.isArray(snapshot.insights) && snapshot.insights.length) {
    lines.push(``, `## 智能诊断`, ``);
    for (const item of snapshot.insights) {
      lines.push(`- **${item.title}（${item.metric}）**：${item.detail}`);
    }
  }
  return lines.join("\n") + "\n";
}

function renderTokenboxTrend(daily, anomalies = []) {
  const svg = elements.tokenboxTrendChart;
  if (!svg) return;
  hideTokenboxTrendTip();
  const metric = activeTokenboxTrend.metric || "tokens";
  if (elements.tokenboxTrendLegend) {
    elements.tokenboxTrendLegend.style.display = metric === "tokens" ? "" : "none";
  }
  const allRows = Array.isArray(daily) ? daily : [];
  const anomalySet = new Set((Array.isArray(anomalies) ? anomalies : []).map((a) => a.date));
  // Show up to the latest 60 active days so bars remain crisp and hoverable.
  const rows = allRows.length > 60 ? allRows.slice(allRows.length - 60) : allRows;
  activeTokenboxTrend = { rows, metric };
  if (!rows.length) {
    svg.innerHTML = '<text x="480" y="112" text-anchor="middle" class="tokenbox-trend-axis">当前筛选范围暂无趋势数据</text>';
    return;
  }
  const W = 960;
  const H = 210;
  const padL = 58;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const valueOf = (row) => {
    if (metric === "cost") return Number(row.official_cost) || 0;
    if (metric === "requests") return Number(row.requests) || 0;
    return Number(row.total_tokens) || 0;
  };
  const maxVal = Math.max(1e-9, ...rows.map(valueOf));
  const formatAxis = (val) => {
    if (metric === "cost") return `$${val >= 100 ? val.toFixed(0) : val >= 1 ? val.toFixed(2) : val.toFixed(4)}`;
    return formatTokenboxCompact(val);
  };
  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const y = padT + plotH * (1 - ratio);
    const label = formatAxis(maxVal * ratio);
    return `<line class="tokenbox-trend-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"></line>
      <text class="tokenbox-trend-axis" x="${padL - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end">${escapeHtml(label)}</text>`;
  }).join("");
  const step = plotW / rows.length;
  const barW = Math.max(4, Math.min(28, step * 0.68));
  const labelStride = Math.max(1, Math.ceil(rows.length / 10));
  const bars = rows.map((row, idx) => {
    const cx = padL + step * idx + step / 2;
    const x = cx - barW / 2;
    let body = "";
    let topY = padT + plotH;
    if (metric === "tokens") {
      const total = Number(row.total_tokens) || 0;
      const totalH = (total / maxVal) * plotH;
      let cursorY = padT + plotH;
      const parts = [
        [Number(row.input_tokens) || 0, "#0d9488"],
        [Number(row.cache_read_tokens) || 0, "#0ea5e9"],
        [Number(row.cache_write_tokens) || 0, "#6366f1"],
        [Number(row.output_tokens) || 0, "#f59e0b"]
      ];
      for (const [val, color] of parts) {
        if (!val || !total) continue;
        const h = Math.max(0.8, (val / total) * totalH);
        cursorY -= h;
        body += `<rect x="${x.toFixed(1)}" y="${cursorY.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${color}"></rect>`;
      }
      topY = cursorY;
    } else {
      const val = valueOf(row);
      const h = val > 0 ? Math.max(2, (val / maxVal) * plotH) : 0;
      const y = padT + plotH - h;
      const fill = metric === "cost" ? "#0ea5e9" : "#6366f1";
      body = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${fill}"></rect>`;
      topY = y;
    }
    const spikeDot = anomalySet.has(row.date)
      ? `<circle cx="${cx.toFixed(1)}" cy="${Math.max(6, topY - 6).toFixed(1)}" r="3.5" fill="#f59e0b"><title>峰值异常日 ${escapeHtml(row.date)}</title></circle>`
      : "";
    const tick = (idx % labelStride === 0 || idx === rows.length - 1)
      ? `<text class="tokenbox-trend-axis" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${escapeHtml((row.date || "").slice(5))}</text>`
      : "";
    const hit = `<rect class="tokenbox-trend-hit" data-tokenbox-trend-idx="${idx}" x="${(padL + step * idx).toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${plotH}"><title>点击下钻 ${escapeHtml(row.date || "")}</title></rect>`;
    return body + spikeDot + tick + hit;
  }).join("");
  svg.innerHTML = gridLines + bars;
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

function closeTokenboxPricingDialog() {
  const dialog = elements.tokenboxPricingDialog;
  if (dialog?.open) dialog.close();
}

function closeTokenboxOverlays() {
  setTokenboxMenuOpen(false);
  closeTokenboxEvidenceDialog();
  closeTokenboxPricingDialog();
}

function setTokenboxStatus(message, state = "") {
  if (!elements.tokenboxStatus) return;
  elements.tokenboxStatus.textContent = message;
  if (state) elements.tokenboxStatus.dataset.state = state;
  else delete elements.tokenboxStatus.dataset.state;
}

function updateTokenboxCustomPricingButton() {
  if (!elements.tokenboxCustomPricingBtn) return;
  const count = Object.keys(tokenboxCustomRates || {}).length;
  elements.tokenboxCustomPricingBtn.textContent = count ? `自定义单价 (${count})` : "自定义单价";
}

function renderTokenboxCustomPricingTable() {
  const body = elements.tokenboxPricingListBody;
  if (!body) return;
  const entries = Object.entries(tokenboxCustomRates || {}).sort(([a], [b]) => a.localeCompare(b));
  body.innerHTML = entries.length
    ? entries.map(([model, rate]) => `<tr>
        <td><button class="tokenbox-model-link" type="button" data-tokenbox-edit-rate="${escapeHtml(model)}">${escapeHtml(model)}</button></td>
        <td>$${escapeHtml(rate.input)}</td>
        <td>$${escapeHtml(rate.output)}</td>
        <td>$${escapeHtml(rate.cache_read || "0")}</td>
        <td>$${escapeHtml(rate.cache_write || "0")}</td>
        <td><button class="tokenbox-inline-btn" type="button" data-tokenbox-del-rate="${escapeHtml(model)}">删除</button></td>
      </tr>`).join("")
    : '<tr><td class="tokenbox-empty" colspan="6">尚未配置自定义单价</td></tr>';
}

function openTokenboxPricingDialog(prefillModel = "") {
  const dialog = elements.tokenboxPricingDialog;
  if (!dialog) return;
  const models = Array.isArray(activeTokenboxSnapshot?.models) ? activeTokenboxSnapshot.models : [];
  if (elements.tokenboxPricingModelList) {
    const names = [...new Set(models.map((row) => row.model).filter(Boolean))].sort();
    elements.tokenboxPricingModelList.innerHTML = names.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
  }
  const model = String(prefillModel || "").trim();
  if (elements.tokenboxPricingModel) elements.tokenboxPricingModel.value = model;
  const existing = model ? tokenboxCustomRates[model] : null;
  if (elements.tokenboxPricingInput) elements.tokenboxPricingInput.value = existing?.input ?? "";
  if (elements.tokenboxPricingOutput) elements.tokenboxPricingOutput.value = existing?.output ?? "";
  if (elements.tokenboxPricingCacheRead) elements.tokenboxPricingCacheRead.value = existing?.cache_read ?? "";
  if (elements.tokenboxPricingCacheWrite) elements.tokenboxPricingCacheWrite.value = existing?.cache_write ?? "";
  if (elements.tokenboxPricingPreset) elements.tokenboxPricingPreset.value = "";
  setTokenboxInlineStatus(elements.tokenboxPricingStatus, "");
  renderTokenboxCustomPricingTable();
  if (!dialog.open) dialog.showModal();
  if (!model) elements.tokenboxPricingModel?.focus();
  else elements.tokenboxPricingInput?.focus();
}

async function saveTokenboxCustomRate(modelName, rate) {
  const next = { ...(tokenboxCustomRates || {}) };
  if (rate) next[modelName] = rate;
  else delete next[modelName];
  const saved = await window.workbench.setWorkbenchPrefs({ tokenboxCustomRates: next });
  tokenboxCustomRates = saved?.tokenboxCustomRates && typeof saved.tokenboxCustomRates === "object"
    ? saved.tokenboxCustomRates
    : next;
  updateTokenboxCustomPricingButton();
  renderTokenboxCustomPricingTable();
  if (activeTokenboxSnapshot) renderTokenboxSnapshot(activeTokenboxSnapshot);
}

function clearTokenboxTables() {
  renderTokenboxDonut([]);
  renderTokenboxProviderStrip([]);
  renderTokenboxInsights([]);
  renderTokenboxTrend([], []);
  renderTokenboxSessions([]);
  [
    elements.tokenboxTotalDelta, elements.tokenboxCostDelta,
    elements.tokenboxCacheDelta, elements.tokenboxRequestsDelta
  ].forEach((el) => setTokenboxDeltaBadge(el, null));
  [
    elements.tokenboxTotalTokens, elements.tokenboxOfficialCost, elements.tokenboxCacheHitRate,
    elements.tokenboxActualCost, elements.tokenboxRequests, elements.tokenboxModelCount,
    elements.tokenboxBillableInput, elements.tokenboxUnpricedCount, elements.tokenboxDonutTotal
  ].forEach((element) => { if (element) element.textContent = "—"; });
  if (elements.tokenboxWarningList) elements.tokenboxWarningList.replaceChildren();
  if (elements.tokenboxModelsBody) elements.tokenboxModelsBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="5">暂无数据</td></tr>';
  if (elements.tokenboxDailyBody) elements.tokenboxDailyBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="7">暂无数据</td></tr>';
  if (elements.tokenboxDailyFooter) elements.tokenboxDailyFooter.hidden = true;
  closeTokenboxEvidenceDialog();
  if (elements.tokenboxEvidenceSummary) elements.tokenboxEvidenceSummary.innerHTML = "";
  if (elements.tokenboxEvidenceBody) elements.tokenboxEvidenceBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="7">点击模型行查看证据</td></tr>';
  if (elements.tokenboxEvidenceFooter) elements.tokenboxEvidenceFooter.hidden = true;
  if (elements.tokenboxReconciliationBody) elements.tokenboxReconciliationBody.innerHTML = '<tr><td class="tokenbox-empty" colspan="7">暂无对账记录</td></tr>';
}

function renderTokenboxModelsTable(models) {
  if (!elements.tokenboxModelsBody) return;
  const query = tokenboxModelQuery.trim().toLowerCase();
  const list = (Array.isArray(models) ? models : []).map((row) => {
    const isUnpriced = row.cost_status === "未定价模型";
    const customRate = isUnpriced ? tokenboxModelCustomRate(row) : null;
    const customScaled = customRate ? tokenboxComputeCustomCostScaled(row, customRate) : null;
    const customCostStr = customScaled !== null ? tokenboxFormatScaled(customScaled) : null;
    const effectiveCostNum = isUnpriced
      ? (customCostStr ? Number(customCostStr) : 0)
      : (Number(row.official_cost) || 0);
    const cacheRateNum = Number(String(row.cache_hit_rate || "0").replace("%", "")) || 0;
    return { row, isUnpriced, customRate, customCostStr, effectiveCostNum, cacheRateNum };
  }).filter(({ row, isUnpriced }) => {
    if (tokenboxUnpricedOnly && !isUnpriced) return false;
    if (!query) return true;
    const haystack = [row.model, row.provider, ...(Array.isArray(row.raw_aliases) ? row.raw_aliases : [])]
      .join(" ").toLowerCase();
    return haystack.includes(query);
  });

  const sortBy = tokenboxModelSort || "tokens";
  list.sort((a, b) => {
    if (sortBy === "cost") return (b.effectiveCostNum - a.effectiveCostNum) || (tokenboxTotalTokens(b.row) - tokenboxTotalTokens(a.row));
    if (sortBy === "requests") return ((Number(b.row.requests) || 0) - (Number(a.row.requests) || 0)) || (tokenboxTotalTokens(b.row) - tokenboxTotalTokens(a.row));
    if (sortBy === "cache") return (b.cacheRateNum - a.cacheRateNum) || (tokenboxTotalTokens(b.row) - tokenboxTotalTokens(a.row));
    return (tokenboxTotalTokens(b.row) - tokenboxTotalTokens(a.row)) || (b.effectiveCostNum - a.effectiveCostNum);
  });

  elements.tokenboxModelsBody.innerHTML = list.length
    ? list.map(({ row, isUnpriced, customCostStr }) => {
      const aliases = Array.isArray(row.raw_aliases) ? row.raw_aliases : [];
      const provider = tokenboxProviderKey(row.provider_key || row.provider);
      const tokens = tokenboxTotalTokens(row);
      const share = Number(row.token_share) || 0;
      const actual = row.actual_cost ? `<span class="tokenbox-sub">实际 ${escapeHtml(formatTokenboxCost(row.actual_cost))}</span>` : "";
      let costHtml = "";
      if (isUnpriced && customCostStr !== null) {
        costHtml = `<span class="tokenbox-cost-tag is-custom">自定义 ${escapeHtml(formatTokenboxCost(customCostStr))}</span>
          <button class="tokenbox-inline-btn" type="button" data-tokenbox-set-price="${escapeHtml(row.model || "")}">改价</button>`;
      } else if (isUnpriced) {
        costHtml = `<span class="tokenbox-cost-tag is-unpriced">未定价</span>
          <button class="tokenbox-inline-btn" type="button" data-tokenbox-set-price="${escapeHtml(row.model || "")}">设单价</button>`;
      } else {
        const saved = Number(row.cache_saved_estimate) > 0.005
          ? `<span class="tokenbox-sub">缓存省 ${escapeHtml(formatTokenboxCost(row.cache_saved_estimate))}</span>`
          : "";
        costHtml = `${escapeHtml(formatTokenboxCost(row.official_cost))}${saved}`;
      }
      const sessionsSub = row.sessions != null ? `<span class="tokenbox-sub">${formatTokenboxNumber(row.sessions)} 会话</span>` : "";
      const cacheSub = row.cache_hit_rate ? `<span class="tokenbox-sub">缓存 ${escapeHtml(row.cache_hit_rate)}</span>` : "";
      return `<tr>
        <td title="${escapeHtml(aliases.join(", "))}">
          <div class="tokenbox-model-cell">
            <div class="tokenbox-model-head">
              <button class="tokenbox-model-link" type="button" data-tokenbox-model="${escapeHtml(row.model || "")}" data-tokenbox-provider="${provider === "unknown" ? "" : provider}">${escapeHtml(row.model || "未知模型")}</button>
            </div>
            <div class="tokenbox-share-track">
              <span class="tokenbox-share-bar"><i style="width:${Math.min(100, Math.max(share > 0 ? 2 : 0, share))}%"></i></span>
              <span class="tokenbox-share-pct">${share.toFixed(1)}%</span>
            </div>
          </div>
        </td>
        <td>${tokenboxProviderBadge(row.provider)}</td>
        <td>${formatTokenboxNumber(row.requests)}${sessionsSub}</td>
        <td>${formatTokenboxNumber(tokens)}${cacheSub}</td>
        <td>${costHtml}${actual}</td>
      </tr>`;
    }).join("")
    : '<tr><td class="tokenbox-empty" colspan="5">当前筛选条件下暂无匹配模型</td></tr>';
}

function renderTokenboxDailyTable(daily) {
  if (!elements.tokenboxDailyBody) return;
  const rows = Array.isArray(daily) ? [...daily].reverse() : [];
  const truncated = !tokenboxDailyExpanded && rows.length > TOKENBOX_DAILY_COLLAPSED_LIMIT;
  const visible = truncated ? rows.slice(0, TOKENBOX_DAILY_COLLAPSED_LIMIT) : rows;
  elements.tokenboxDailyBody.innerHTML = visible.length
    ? visible.map((row) => `<tr>
        <td>${escapeHtml(row.date || "—")}</td>
        <td>${formatTokenboxNumber(row.requests)}<span class="tokenbox-sub">${formatTokenboxNumber(row.sessions)} 会话</span></td>
        <td>${formatTokenboxNumber(row.input_tokens)}</td>
        <td>${formatTokenboxNumber(row.output_tokens)}</td>
        <td>${formatTokenboxNumber(row.cache_read_tokens)}<span class="tokenbox-sub">${escapeHtml(row.cache_hit_rate || "0.00%")}</span></td>
        <td><strong>${formatTokenboxNumber(row.total_tokens)}</strong></td>
        <td>${escapeHtml(formatTokenboxCost(row.official_cost))}</td>
      </tr>`).join("")
    : '<tr><td class="tokenbox-empty" colspan="7">当前筛选范围暂无每日用量</td></tr>';
  if (elements.tokenboxDailyFooter && elements.tokenboxDailyToggle) {
    if (rows.length > TOKENBOX_DAILY_COLLAPSED_LIMIT) {
      elements.tokenboxDailyFooter.hidden = false;
      elements.tokenboxDailyToggle.textContent = tokenboxDailyExpanded
        ? `收起至最近 ${TOKENBOX_DAILY_COLLAPSED_LIMIT} 天`
        : `展开全部 ${rows.length} 天（当前显示最近 ${TOKENBOX_DAILY_COLLAPSED_LIMIT} 天）`;
    } else {
      elements.tokenboxDailyFooter.hidden = true;
    }
  }
}

function renderTokenboxSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    clearTokenboxTables();
    return;
  }
  activeTokenboxSnapshot = snapshot;
  const totals = snapshot.totals || {};
  const comparison = snapshot.comparison || null;
  const forecast = snapshot.forecast || null;
  const models = Array.isArray(snapshot.models) ? snapshot.models : [];
  const daily = Array.isArray(snapshot.daily) ? snapshot.daily : [];
  const providers = Array.isArray(snapshot.providers) ? snapshot.providers : [];
  const insights = Array.isArray(snapshot.insights) ? snapshot.insights : [];
  const anomalies = Array.isArray(snapshot.anomalies) ? snapshot.anomalies : [];
  const topSessions = Array.isArray(snapshot.top_sessions) ? snapshot.top_sessions : [];

  const cmpTitle = comparison ? `对比上一周期 (${comparison.previous_from} ~ ${comparison.previous_to})` : "";
  setTokenboxDeltaBadge(elements.tokenboxTotalDelta, comparison?.total_tokens_pct, { title: cmpTitle });
  setTokenboxDeltaBadge(elements.tokenboxCostDelta, comparison?.official_cost_pct, { title: cmpTitle });
  setTokenboxDeltaBadge(elements.tokenboxCacheDelta, comparison?.cache_hit_rate_delta_pp, { suffix: "pp", higherIsGood: true, title: cmpTitle });
  setTokenboxDeltaBadge(elements.tokenboxRequestsDelta, comparison?.requests_pct, { title: cmpTitle });

  // Aggregate optional user-configured custom estimates (strictly separate from official_cost).
  let customTotalScaled = 0n;
  let customCoveredCount = 0;
  for (const row of models) {
    if (row.cost_status !== "未定价模型") continue;
    const rate = tokenboxModelCustomRate(row);
    const scaled = rate ? tokenboxComputeCustomCostScaled(row, rate) : null;
    if (scaled !== null) {
      customTotalScaled += scaled;
      customCoveredCount++;
    }
  }

  if (elements.tokenboxTotalTokens) elements.tokenboxTotalTokens.textContent = formatTokenboxNumber(totals.total_tokens);
  if (elements.tokenboxTotalSub) {
    const avgDaily = totals.avg_daily_tokens ? ` · 日均 ${formatTokenboxCompact(totals.avg_daily_tokens)}` : "";
    elements.tokenboxTotalSub.textContent = `输入 ${formatTokenboxCompact(totals.input_tokens)} · 输出 ${formatTokenboxCompact(totals.output_tokens)} · 缓存读 ${formatTokenboxCompact(totals.cache_read_tokens)}${avgDaily}`;
  }
  if (elements.tokenboxOfficialCost) elements.tokenboxOfficialCost.textContent = formatTokenboxCost(totals.official_cost);
  if (elements.tokenboxOfficialCostSub) {
    const projText = forecast?.basis_days > 0 && Number(forecast.projected_30d_cost) > 0
      ? ` · 30天推算 ${formatTokenboxCost(forecast.projected_30d_cost)}`
      : "";
    elements.tokenboxOfficialCostSub.textContent = customCoveredCount > 0
      ? `官方目录 · 另含 ${customCoveredCount} 个自定义估算 ${formatTokenboxCost(tokenboxFormatScaled(customTotalScaled))}`
      : `按目录估算${projText}`;
  }
  if (elements.tokenboxCacheHitRate) elements.tokenboxCacheHitRate.textContent = totals.cache_hit_rate || "0.00%";
  if (elements.tokenboxCacheSavedSub) {
    const savedNum = Number(totals.cache_saved_estimate) || 0;
    elements.tokenboxCacheSavedSub.textContent = savedNum > 0
      ? `缓存命中预计节省 ${formatTokenboxCost(totals.cache_saved_estimate)}`
      : "缓存读占总 Token 比例";
  }
  if (elements.tokenboxActualCost) elements.tokenboxActualCost.textContent = formatTokenboxCost(totals.actual_cost);
  if (elements.tokenboxRequests) elements.tokenboxRequests.textContent = formatTokenboxNumber(totals.requests);
  if (elements.tokenboxRequestsSub) {
    const sessions = totals.sessions != null ? `${formatTokenboxNumber(totals.sessions)} 个会话` : "";
    const avgReq = totals.avg_tokens_per_request ? ` · 均 ${formatTokenboxCompact(totals.avg_tokens_per_request)}/次` : "";
    elements.tokenboxRequestsSub.textContent = sessions ? `${sessions}${avgReq}` : "已纳入账本的请求";
  }
  if (elements.tokenboxModelCount) elements.tokenboxModelCount.textContent = formatTokenboxNumber(totals.model_count);
  if (elements.tokenboxModelCountSub) {
    elements.tokenboxModelCountSub.textContent = totals.active_days
      ? `覆盖 ${formatTokenboxNumber(totals.active_days)} 个活跃日`
      : "当前筛选范围内";
  }
  if (elements.tokenboxBillableInput) elements.tokenboxBillableInput.textContent = formatTokenboxNumber(
    totals.billable_input_tokens ?? tokenboxBillableInputTokens(totals)
  );
  if (elements.tokenboxUnpricedCount) elements.tokenboxUnpricedCount.textContent = formatTokenboxNumber(totals.unknown_model_count);
  if (elements.tokenboxUnpricedSub) {
    elements.tokenboxUnpricedSub.textContent = customCoveredCount > 0
      ? `已为其中 ${customCoveredCount} 个配置自定义单价`
      : "Token 保留，点击筛选或补自定义价";
  }
  if (elements.tokenboxUnpricedCard) {
    elements.tokenboxUnpricedCard.classList.toggle("is-active", tokenboxUnpricedOnly);
  }
  updateTokenboxCustomPricingButton();

  renderTokenboxProviderStrip(providers);
  renderTokenboxInsights(insights);
  renderTokenboxDonut(models);
  renderTokenboxModelsTable(models);
  renderTokenboxTrend(daily, anomalies);
  renderTokenboxDailyTable(daily);
  renderTokenboxSessions(topSessions);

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

function renderTokenboxEvidencePage() {
  if (!elements.tokenboxEvidenceBody) return;
  const rows = activeTokenboxEvidenceRows;
  const visible = rows.slice(0, tokenboxEvidenceLimit);
  elements.tokenboxEvidenceBody.innerHTML = visible.length
    ? visible.map((item) => `<tr>
        <td>${escapeHtml(item.timestamp || "—")}</td>
        <td>${escapeHtml(item.model_normalized || item.model_raw || "未知模型")}</td>
        <td>${formatTokenboxNumber(item.total_tokens)}<span class="tokenbox-sub">入 ${formatTokenboxCompact(item.input_tokens)} · 出 ${formatTokenboxCompact(item.output_tokens)} · 缓 ${formatTokenboxCompact(item.cache_read_tokens)}</span></td>
        <td>${escapeHtml(formatTokenboxCost(item.official_cost))}</td>
        <td>${escapeHtml(formatTokenboxCost(item.actual_cost))}</td>
        <td><code>${escapeHtml(item.event_id || "")}</code></td>
        <td><code>${escapeHtml(item.source_file_hash || "")}</code><br><small>offset ${formatTokenboxNumber(item.source_offset)}</small></td>
      </tr>`).join("")
    : '<tr><td class="tokenbox-empty" colspan="7">当前模型没有事件级证据</td></tr>';
  if (elements.tokenboxEvidenceFooter && elements.tokenboxEvidenceMore) {
    const remaining = rows.length - visible.length;
    elements.tokenboxEvidenceFooter.hidden = remaining <= 0;
    if (remaining > 0) {
      elements.tokenboxEvidenceMore.textContent = `加载更多（已显示 ${formatTokenboxNumber(visible.length)} / ${formatTokenboxNumber(rows.length)}，剩余 ${formatTokenboxNumber(remaining)} 条）`;
    }
  }
}

function renderTokenboxEvidence(evidence) {
  const rows = Array.isArray(evidence) ? evidence : [];
  activeTokenboxEvidenceRows = rows;
  tokenboxEvidenceLimit = TOKENBOX_EVIDENCE_PAGE_SIZE;
  if (elements.tokenboxEvidenceSummary) {
    if (!rows.length) {
      elements.tokenboxEvidenceSummary.innerHTML = "";
    } else {
      const totalTokens = rows.reduce((sum, item) => sum + (Number(item.total_tokens) || 0), 0);
      const cacheRead = rows.reduce((sum, item) => sum + (Number(item.cache_read_tokens) || 0), 0);
      const basis = rows[0]?.pricing_basis;
      const basisLabel = basis?.kind === "official"
        ? `官方目录 v${basis.catalog_version}（${basis.catalog_captured_at}）`
        : "未定价模型（可在看板配置自定义单价）";
      elements.tokenboxEvidenceSummary.innerHTML = `<span>事件数 <strong>${formatTokenboxNumber(rows.length)}</strong></span>
        <span>总 Token <strong>${formatTokenboxNumber(totalTokens)}</strong></span>
        <span>缓存读 <strong>${formatTokenboxCompact(cacheRead)}</strong></span>
        <span>计价依据 <strong>${escapeHtml(basisLabel)}</strong></span>`;
    }
  }
  renderTokenboxEvidencePage();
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

async function refreshTokenbox({ cachedOnly = false } = {}) {
  if (tokenboxLoading) {
    tokenboxRefreshQueued = true;
    tokenboxQueuedCachedOnly = tokenboxQueuedCachedOnly && cachedOnly;
    return;
  }
  tokenboxLoading = true;
  tokenboxRefreshQueued = false;
  tokenboxQueuedCachedOnly = true;
  setTokenboxStatus(cachedOnly ? "正在切换筛选视图…" : "正在扫描本机日志并刷新账本…", "loading");
  try {
    const status = await window.workbench.getTokenboxStatus();
    if (!status?.available) {
      clearTokenboxTables();
      throw new Error("Token 统计服务不可用，请重启工作台后重试");
    }
    const result = await window.workbench.refreshTokenbox(tokenboxFilter(), { cachedOnly });
    if (!result?.success) throw new Error(result?.error || "TokenBox 统计刷新失败");
    renderTokenboxSnapshot(result.dashboard);
    const dataAsOf = result.dashboard?.data_as_of ? `，数据截至 ${result.dashboard.data_as_of}` : "";
    if (cachedOnly) {
      setTokenboxStatus(`已切换筛选（缓存视图，共 ${formatTokenboxNumber(result.dashboard?.totals?.requests)} 次请求${dataAsOf}）`, "success");
    } else {
      const scan = result.scan || {};
      setTokenboxStatus(`已更新：扫描 ${formatTokenboxNumber(scan.files_scanned)} 个文件，复用 ${formatTokenboxNumber(scan.files_reused)} 个，新增 ${formatTokenboxNumber(scan.events_added)} 条事件${dataAsOf}`, "success");
    }
    void refreshTokenboxReconciliation().catch((error) => {
      setTokenboxInlineStatus(elements.tokenboxReconciliationStatus, error?.message || String(error), "error");
    });
  } catch (error) {
    setTokenboxStatus(error?.message || String(error), "error");
  } finally {
    tokenboxLoading = false;
    if (tokenboxRefreshQueued && activeTabId === TOKENBOX_ID) {
      const nextCached = tokenboxQueuedCachedOnly;
      void refreshTokenbox({ cachedOnly: nextCached });
    }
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
    if (typeof notifyAutomationVarianceJobState === "function") notifyAutomationVarianceJobState(jobData);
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
    if (typeof notifyAutomationInjectorFinished === "function") {
      notifyAutomationInjectorFinished({ ok: true, payload, result: response.result });
    }
  } catch (error) {
    appendHomeworkInjectorLog("失败: " + (error?.message || error));
    setHomeworkInjectorRunStatus("执行失败", "error");
    if (typeof notifyAutomationInjectorFinished === "function") {
      notifyAutomationInjectorFinished({ ok: false, payload, error: String(error?.message || error) });
    }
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
    const isBuiltinView = isTaskCenter || isWeeklyReport || isTokenbox || isHomeworkVariance || isHomeworkInjector;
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
    const nowTs = Date.now();
    for (const visibleTabId of [activeTabId, rightSplitTabId, bottomSplitTabId]) {
      if (visibleTabId && !isBuiltinViewId(visibleTabId)) {
        tabLastActiveAt.set(visibleTabId, nowTs);
        hibernatedTabState.delete(visibleTabId);
        ensureTabViewportLoaded(visibleTabId);
        const visibleTab = tabs.find((candidate) => candidate.id === visibleTabId);
        const activePageId = visibleTab?.activePageId || visibleTab?.pages?.[0]?.id || "home";
        if (typeof markAutomationPageSeen === "function") markAutomationPageSeen(visibleTabId, activePageId);
      }
    }
    scheduleTabHibernationCheck();

    elements.workspace.classList.toggle("task-center-active", isTaskCenter);
    elements.workspace.classList.toggle("weekly-report-active", isWeeklyReport);
    elements.workspace.classList.toggle("tokenbox-active", isTokenbox);
    elements.workspace.classList.toggle("homework-variance-active", isHomeworkVariance);
    elements.workspace.classList.toggle("homework-injector-active", isHomeworkInjector);
    elements.navTaskCenter?.classList.toggle("active", isTaskCenter);
    elements.navWeeklyReport?.classList.toggle("active", isWeeklyReport);
    elements.navTokenbox?.classList.toggle("active", isTokenbox);
    elements.navHomeworkVariance?.classList.toggle("active", isHomeworkVariance);
    elements.navHomeworkInjector?.classList.toggle("active", isHomeworkInjector);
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
    refreshVisiblePageTabRails();
    updateActiveTabInfo();
    fitWebviewZoom();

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
    "grading-edit": "作业批阅修改",
    "html-setup": "HTML搭建",
    "expert-agent": "专家智能体"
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

function shiftDateYmd(ymd, deltaDays) {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(deltaDays || 0)));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function shouldPurgeExpiredTask(task, { todayYmd = formatDateYmd(new Date()), graceDays = 7 } = {}) {
  if (!task || task.archived || task.status === "completed") return false;
  const due = String(task.dueDate || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !/^\d{4}-\d{2}-\d{2}$/.test(String(todayYmd || ""))) return false;
  const days = Number(graceDays);
  if (!Number.isFinite(days) || days <= 0) return due < todayYmd;
  const cutoff = shiftDateYmd(todayYmd, -days);
  return Boolean(cutoff && due <= cutoff);
}

function purgeExpiredOverdueTasks(tasks, options = {}) {
  const list = Array.isArray(tasks) ? tasks : [];
  const kept = [];
  const removed = [];
  for (const task of list) {
    if (shouldPurgeExpiredTask(task, options)) removed.push(task);
    else kept.push(task);
  }
  return { kept, removed };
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
window.shouldPurgeExpiredTask = shouldPurgeExpiredTask;
window.purgeExpiredOverdueTasks = purgeExpiredOverdueTasks;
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

    // 跨周清理：移除上周及更早的已完成记录 + 超期超过 7 天的陈旧过期任务（不删本地文件夹）
    const todayYmd = formatDateYmd(new Date());
    const purge = purgeCompletedFromPreviousWeeks(weeklyTasks, isoWeekKeyFromDate(new Date()));
    if (purge.removed.length) {
      weeklyTasks = purge.kept;
      reconciled = true;
    }
    const expiredPurge = purgeExpiredOverdueTasks(weeklyTasks, { todayYmd, graceDays: 7 });
    if (expiredPurge.removed.length) {
      weeklyTasks = expiredPurge.kept;
      reconciled = true;
    }

    if (reconciled) await persistWeeklyTasks();
    if (purge.removed.length || expiredPurge.removed.length) {
      const parts = [];
      if (purge.removed.length) parts.push(`${purge.removed.length} 条上周已完成任务`);
      if (expiredPurge.removed.length) parts.push(`${expiredPurge.removed.length} 条超期 7 天以上过期任务`);
      showToast(`已自动清理 ${parts.join("与 ")}`, "success");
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
  const fullReload = () => {
    activeTokenboxSnapshot = null;
    void refreshTokenbox({ cachedOnly: false });
  };
  const fastFilterReload = () => {
    const useCache = Boolean(activeTokenboxSnapshot);
    void refreshTokenbox({ cachedOnly: useCache });
  };
  elements.tokenboxRefresh?.addEventListener("click", fullReload);
  elements.tokenboxProvider?.addEventListener("change", fastFilterReload);
  elements.tokenboxRange?.addEventListener("change", () => {
    const isCustom = elements.tokenboxRange?.value === "custom";
    if (elements.tokenboxCustomDates) elements.tokenboxCustomDates.hidden = !isCustom;
    if (isCustom) {
      if (elements.tokenboxDateFrom && !elements.tokenboxDateFrom.value) {
        elements.tokenboxDateFrom.value = tokenboxDateOffset(-29);
      }
      if (elements.tokenboxDateTo && !elements.tokenboxDateTo.value) {
        elements.tokenboxDateTo.value = tokenboxLocalDateKey();
      }
    }
    fastFilterReload();
  });
  elements.tokenboxDateFrom?.addEventListener("change", fastFilterReload);
  elements.tokenboxDateTo?.addEventListener("change", fastFilterReload);

  // Provider comparison strip click -> toggle provider filter immediately from cache.
  elements.tokenboxProviderStrip?.addEventListener("click", (event) => {
    const card = event.target.closest?.("[data-tokenbox-pick-provider]");
    if (!card || !elements.tokenboxProvider) return;
    const picked = card.dataset.tokenboxPickProvider || "all";
    elements.tokenboxProvider.value = elements.tokenboxProvider.value === picked ? "all" : picked;
    fastFilterReload();
  });

  // Models table search / sort / unpriced-only filter + delegated evidence / set-price actions.
  elements.tokenboxModelSearch?.addEventListener("input", () => {
    tokenboxModelQuery = elements.tokenboxModelSearch.value || "";
    if (activeTokenboxSnapshot) renderTokenboxModelsTable(activeTokenboxSnapshot.models);
  });
  elements.tokenboxModelSort?.addEventListener("change", () => {
    tokenboxModelSort = elements.tokenboxModelSort.value || "tokens";
    if (activeTokenboxSnapshot) renderTokenboxModelsTable(activeTokenboxSnapshot.models);
  });
  const toggleUnpricedFilter = () => {
    tokenboxUnpricedOnly = !tokenboxUnpricedOnly;
    if (elements.tokenboxUnpricedOnly) {
      elements.tokenboxUnpricedOnly.setAttribute("aria-pressed", String(tokenboxUnpricedOnly));
    }
    if (elements.tokenboxUnpricedCard) {
      elements.tokenboxUnpricedCard.classList.toggle("is-active", tokenboxUnpricedOnly);
    }
    if (activeTokenboxSnapshot) renderTokenboxModelsTable(activeTokenboxSnapshot.models);
  };
  elements.tokenboxUnpricedOnly?.addEventListener("click", toggleUnpricedFilter);
  elements.tokenboxUnpricedCard?.addEventListener("click", toggleUnpricedFilter);
  elements.tokenboxModelsBody?.addEventListener("click", (event) => {
    const priceBtn = event.target.closest?.("[data-tokenbox-set-price]");
    if (priceBtn) {
      openTokenboxPricingDialog(priceBtn.dataset.tokenboxSetPrice || "");
      return;
    }
    const modelBtn = event.target.closest?.("[data-tokenbox-model]");
    if (modelBtn) {
      void loadTokenboxEvidence(modelBtn.dataset.tokenboxModel || "", modelBtn.dataset.tokenboxProvider || "");
    }
  });

  // Daily trend metric switch + hover tooltip + click bar to drill down into that day + daily table expand/collapse.
  elements.tokenboxView?.querySelectorAll("[data-tokenbox-trend-metric]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const metric = btn.dataset.tokenboxTrendMetric || "tokens";
      activeTokenboxTrend.metric = metric;
      elements.tokenboxView?.querySelectorAll("[data-tokenbox-trend-metric]").forEach((el) => {
        el.classList.toggle("is-active", el === btn);
      });
      if (activeTokenboxSnapshot) renderTokenboxTrend(activeTokenboxSnapshot.daily, activeTokenboxSnapshot.anomalies);
    });
  });
  elements.tokenboxTrendWrap?.addEventListener("pointerover", (event) => {
    const hit = event.target.closest?.("[data-tokenbox-trend-idx]");
    if (hit) showTokenboxTrendTip(Number(hit.dataset.tokenboxTrendIdx), event);
    else hideTokenboxTrendTip();
  });
  elements.tokenboxTrendWrap?.addEventListener("pointerleave", () => hideTokenboxTrendTip());
  elements.tokenboxTrendWrap?.addEventListener("click", (event) => {
    const hit = event.target.closest?.("[data-tokenbox-trend-idx]");
    if (!hit) return;
    const row = activeTokenboxTrend.rows[Number(hit.dataset.tokenboxTrendIdx)];
    if (!row?.date || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return;
    if (!tokenboxDrillPrev) {
      tokenboxDrillPrev = {
        range: elements.tokenboxRange?.value || "7",
        from: elements.tokenboxDateFrom?.value || "",
        to: elements.tokenboxDateTo?.value || ""
      };
    }
    if (elements.tokenboxRange) elements.tokenboxRange.value = "custom";
    if (elements.tokenboxCustomDates) elements.tokenboxCustomDates.hidden = false;
    if (elements.tokenboxDateFrom) elements.tokenboxDateFrom.value = row.date;
    if (elements.tokenboxDateTo) elements.tokenboxDateTo.value = row.date;
    if (elements.tokenboxDrillText) elements.tokenboxDrillText.textContent = `当前已下钻至单日视图：${row.date}`;
    if (elements.tokenboxDrillBanner) elements.tokenboxDrillBanner.hidden = false;
    fastFilterReload();
  });
  elements.tokenboxDrillReset?.addEventListener("click", () => {
    const prev = tokenboxDrillPrev || { range: "7", from: "", to: "" };
    tokenboxDrillPrev = null;
    if (elements.tokenboxRange) elements.tokenboxRange.value = prev.range;
    if (elements.tokenboxDateFrom) elements.tokenboxDateFrom.value = prev.from;
    if (elements.tokenboxDateTo) elements.tokenboxDateTo.value = prev.to;
    if (elements.tokenboxCustomDates) elements.tokenboxCustomDates.hidden = prev.range !== "custom";
    if (elements.tokenboxDrillBanner) elements.tokenboxDrillBanner.hidden = true;
    fastFilterReload();
  });
  elements.tokenboxCopyBrief?.addEventListener("click", async () => {
    if (!activeTokenboxSnapshot) return;
    const md = buildTokenboxMarkdownBrief(activeTokenboxSnapshot);
    try {
      await navigator.clipboard.writeText(md);
      setTokenboxStatus("已复制 Markdown 周期简报到剪贴板", "success");
    } catch {
      downloadTokenboxText(md, "tokenbox-brief.md", "text/markdown;charset=utf-8");
      setTokenboxStatus("剪贴板不可用，已改为下载 Markdown 简报", "success");
    }
  });
  elements.tokenboxDailyToggle?.addEventListener("click", () => {
    tokenboxDailyExpanded = !tokenboxDailyExpanded;
    if (activeTokenboxSnapshot) renderTokenboxDailyTable(activeTokenboxSnapshot.daily);
  });

  // Evidence pagination
  elements.tokenboxEvidenceMore?.addEventListener("click", () => {
    tokenboxEvidenceLimit += TOKENBOX_EVIDENCE_PAGE_SIZE;
    renderTokenboxEvidencePage();
  });

  // Custom pricing modal
  elements.tokenboxCustomPricingBtn?.addEventListener("click", () => openTokenboxPricingDialog(""));
  elements.tokenboxPricingClose?.addEventListener("click", () => closeTokenboxPricingDialog());
  elements.tokenboxPricingDialog?.addEventListener("click", (event) => {
    if (event.target === elements.tokenboxPricingDialog) closeTokenboxPricingDialog();
  });
  elements.tokenboxPricingPreset?.addEventListener("change", () => {
    const value = elements.tokenboxPricingPreset?.value || "";
    if (!value) return;
    const [inp, out, cr, cw] = value.split(",");
    if (elements.tokenboxPricingInput) elements.tokenboxPricingInput.value = inp || "";
    if (elements.tokenboxPricingOutput) elements.tokenboxPricingOutput.value = out || "";
    if (elements.tokenboxPricingCacheRead) elements.tokenboxPricingCacheRead.value = cr || "0";
    if (elements.tokenboxPricingCacheWrite) elements.tokenboxPricingCacheWrite.value = cw || "0";
  });
  elements.tokenboxPricingSave?.addEventListener("click", async () => {
    const model = String(elements.tokenboxPricingModel?.value || "").trim();
    const input = String(elements.tokenboxPricingInput?.value || "").trim();
    const output = String(elements.tokenboxPricingOutput?.value || "").trim();
    const cacheRead = String(elements.tokenboxPricingCacheRead?.value || "0").trim() || "0";
    const cacheWrite = String(elements.tokenboxPricingCacheWrite?.value || "0").trim() || "0";
    const valid = /^\d+(?:\.\d{1,6})?$/;
    if (!model) {
      setTokenboxInlineStatus(elements.tokenboxPricingStatus, "请填写模型名称", "error");
      return;
    }
    if (!valid.test(input) || !valid.test(output) || !valid.test(cacheRead) || !valid.test(cacheWrite)) {
      setTokenboxInlineStatus(elements.tokenboxPricingStatus, "单价必须为非负数字（最多 6 位小数）", "error");
      return;
    }
    try {
      await saveTokenboxCustomRate(model, { input, output, cache_read: cacheRead, cache_write: cacheWrite });
      setTokenboxInlineStatus(elements.tokenboxPricingStatus, `已保存 ${model} 的自定义单价`, "success");
    } catch (error) {
      setTokenboxInlineStatus(elements.tokenboxPricingStatus, error?.message || String(error), "error");
    }
  });
  elements.tokenboxPricingListBody?.addEventListener("click", (event) => {
    const delBtn = event.target.closest?.("[data-tokenbox-del-rate]");
    if (delBtn) {
      const model = delBtn.dataset.tokenboxDelRate || "";
      if (model) {
        void saveTokenboxCustomRate(model, null)
          .then(() => setTokenboxInlineStatus(elements.tokenboxPricingStatus, `已删除 ${model} 的自定义单价`, "success"))
          .catch((error) => setTokenboxInlineStatus(elements.tokenboxPricingStatus, error?.message || String(error), "error"));
      }
      return;
    }
    const editBtn = event.target.closest?.("[data-tokenbox-edit-rate]");
    if (editBtn) {
      openTokenboxPricingDialog(editBtn.dataset.tokenboxEditRate || "");
    }
  });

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
  if (folderPath && typeof inspectTaskFolderForAutomation === "function") {
    void inspectTaskFolderForAutomation(folderPath);
  }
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
  if (statusChanged && nextStatus === "completed" && typeof recordAutomationTaskCompleted === "function") {
    recordAutomationTaskCompleted(task);
  }
  if (statusChanged) {
    showToast(`已移至${targetLane === "done" ? "已完成" : targetLane === "unsubmitted" ? "未提交" : "待处理"}`, "success");
  }
}

// 任务中心首页整体渲染：统计卡 + 聚焦卡 + 任务卡片网格 + 角标/芯片
function renderTaskCenter() {
  if (!elements.taskCenterView) return;
  if (elements.btnPurgeExpiredTasks) {
    const overdueCount = weeklyTasks.filter((task) => !task?.archived && isTaskDueOverdue(task)).length;
    elements.btnPurgeExpiredTasks.hidden = overdueCount === 0;
    elements.btnPurgeExpiredTasks.textContent = `清理过期 (${overdueCount})`;
    elements.btnPurgeExpiredTasks.title = `一键删除 ${overdueCount} 条已过期任务（不删除本地任务文件夹）`;
  }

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
  const wasCompleted = task.status === "completed";
  Object.assign(task, next);
  await persistWeeklyTasks();
  if (!wasCompleted && task.status === "completed" && typeof recordAutomationTaskCompleted === "function") {
    recordAutomationTaskCompleted(task);
  }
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
    for (const field of TODO_IMPORT_FIELDS) {
      if (field === "dueDate" && !String(row.task.dueDate || "").trim()) continue;
      target[field] = row.task[field];
    }
    updatedCount += 1;
  });
  conflictRows.forEach((row) => {
    const target = weeklyTasks.find((task) => task.id === row.targetId);
    if (!target) return;
    for (const field of TODO_IMPORT_FIELDS) {
      if (field === "dueDate" && !String(row.task.dueDate || "").trim()) continue;
      target[field] = row.task[field];
    }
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
window.workbench.onMenuToggleTasks(() => activateTab(TASK_CENTER_ID));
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

elements.navTaskCenter?.addEventListener("click", () => activateTab(TASK_CENTER_ID));
setupWeeklyReportEvents();
setupTokenboxEvents();
setupHomeworkVarianceEvents();
setupHomeworkInjectorEvents();
elements.addNewTask?.addEventListener("click", () => openTaskForm());
elements.btnImportTodo?.addEventListener("click", () => handleTodoImport());
elements.btnWritebackTodo?.addEventListener("click", () => handleTodoWriteback());
elements.btnPurgeExpiredTasks?.addEventListener("click", async () => {
  const overdueCount = weeklyTasks.filter((task) => !task?.archived && isTaskDueOverdue(task)).length;
  if (!overdueCount) {
    showToast("当前没有过期任务", "success");
    return;
  }
  if (!window.confirm(`确认删除 ${overdueCount} 条已过期任务？（仅从任务列表移除，不会删除本地任务文件夹）`)) return;
  const res = purgeExpiredOverdueTasks(weeklyTasks, { todayYmd: formatDateYmd(new Date()), graceDays: 0 });
  if (!res.removed.length) return;
  weeklyTasks = res.kept;
  await persistWeeklyTasks();
  renderTaskCenter();
  if (typeof updateTaskCenterPulseBar === "function") updateTaskCenterPulseBar();
  showToast(`已清理 ${res.removed.length} 条过期任务`, "success");
});
// 跨日/跨周定时巡检（每 30 分钟）：长期不重启工作台也能自动清理上周已完成及超期 7 天以上的过期任务
setInterval(async () => {
  if (!weeklyTasksLoadedSuccessfully || !Array.isArray(weeklyTasks) || !weeklyTasks.length) return;
  const todayYmd = formatDateYmd(new Date());
  const p1 = purgeCompletedFromPreviousWeeks(weeklyTasks, isoWeekKeyFromDate(new Date()));
  const p2 = purgeExpiredOverdueTasks(p1.kept, { todayYmd, graceDays: 7 });
  const totalRemoved = p1.removed.length + p2.removed.length;
  if (!totalRemoved) return;
  weeklyTasks = p2.kept;
  await persistWeeklyTasks();
  renderTaskCenter();
  if (typeof updateTaskCenterPulseBar === "function") updateTaskCenterPulseBar();
  showToast(`定时清理完成：已移除 ${totalRemoved} 条历史已完成/过期任务`, "success");
}, 30 * 60 * 1000);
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
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isPageReturnMenuOpen()) closePageReturnMenus();
});
document.querySelector("#back-button").addEventListener("click", () => {
  try {
    const webview = activeWebview();
    const tab = tabs.find((candidate) => candidate.id === activeTabId);
    const nativeCanGoBack = Boolean(webview && webview.canGoBack());
    const decision = resolveBackNavigation(tab, nativeCanGoBack);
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

applyRestoredWorkspaceState();
async function initializeWebTabSessionsAndUi() {
  const startOnBuiltin = isBuiltinViewId(activeTabId);
  if (startOnBuiltin) {
    // 内置视图（任务中心/周报/Token等）首帧立即渲染，绝不等待后台网页会话分区初始化。
    renderTabs();
    activateTab(activeTabId);
    updateTabLoadHud();
  }
  const prepared = await prepareRendererTabSessions(tabs);
  if (!prepared && tabSessionMigrationError) {
    showToast(tabSessionMigrationError, "error");
  }
  if (!startOnBuiltin) {
    renderTabs();
    activateTab(activeTabId);
  }
  window.workbench.updateTabsList(tabs);
  updateTabLoadHud();
  if (activeTabId && !isBuiltinViewId(activeTabId)) {
    const extensionState = await window.workbench.getExtensions(activeTabId).catch(() => ({ results: [] }));
    renderExtensionsInTopbar(extensionState?.results || [], activeTabId);
  }
}
void initializeWebTabSessionsAndUi();
window.workbench.getWorkbenchPrefs().then((prefs) => {
  applyWorkbenchTheme(prefs?.theme);
  if (prefs?.tokenboxCustomRates && typeof prefs.tokenboxCustomRates === "object") {
    tokenboxCustomRates = prefs.tokenboxCustomRates;
    updateTokenboxCustomPricingButton();
    if (activeTokenboxSnapshot) renderTokenboxSnapshot(activeTokenboxSnapshot);
  }
}).catch(() => {});
window.workbench.onLocalServerStatus(handleLocalServerStatus);
window.workbench.getLocalServerStatus().then(handleLocalServerStatus).catch(() => {});
Promise.all([loadWeeklyTasks(), loadWeeklyReports()]).then(() => updateTaskCenterPulseBar()).catch(() => {});
window.workbench.onDownloadCompleted(handleDownloadCompleted);
window.workbench.onUploadChooseFiles(handleUploadChooseFiles);
window.workbench.onTaskFolderChanged(handleTaskFolderChanged);

// ===== 零负载多页面自动休眠引擎 (O(1) 后台进程上限) =====
const TAB_SLEEP_POLICY_KEY = "workbench_tab_sleep_policy";
const tabLastActiveAt = new Map();
const hibernatedTabState = new Map();
let tabSleepPolicyKey = window.TabHibernation?.normalizePolicyKey(localStorage.getItem(TAB_SLEEP_POLICY_KEY)) || "off";
let tabHibernationTimer = null;

function listLoadedWebTabs() {
  const loaded = [];
  document.querySelectorAll(".tab-viewport[data-id]").forEach((viewport) => {
    if (viewport.dataset.webDeferred === "true") return;
    const id = viewport.dataset.id;
    const tab = tabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    const type = tab.type || "web";
    if (type !== "web" && type !== "local-web") return;
    const wv = viewport.querySelector("webview.page-webview.active") || viewport.querySelector("webview");
    if (!wv) return;
    let audible = false;
    let loading = false;
    try { audible = typeof wv.isCurrentlyAudible === "function" && wv.isCurrentlyAudible(); } catch {}
    try { loading = typeof wv.isLoading === "function" && wv.isLoading(); } catch {}
    loaded.push({
      id,
      lastActiveAt: tabLastActiveAt.get(id) || 0,
      audible,
      loading,
      keepAwake: Boolean(tab.keepAwake)
    });
  });
  return loaded;
}

function updateTabLoadHud() {
  const webTabs = Array.isArray(tabs) ? tabs.filter((t) => {
    const type = t?.type || "web";
    return type === "web" || type === "local-web";
  }) : [];
  const loaded = listLoadedWebTabs();
  const loadedIds = new Set(loaded.map((item) => item.id));
  document.querySelectorAll(".tab-item[data-id]").forEach((item) => {
    const id = item.dataset.id;
    const isHibernated = hibernatedTabState.has(id) && !loadedIds.has(id);
    item.classList.toggle("is-hibernated", isHibernated);
  });
  if (elements.arcLoadPolicyBtn) {
    const policy = window.TabHibernation?.getSleepPolicy(tabSleepPolicyKey) || { key: "off", label: "无损常驻 (不自动休眠)" };
    const totalWebviews = document.querySelectorAll('.tab-viewport[data-id]:not([data-web-deferred="true"]) webview').length;
    const subPageSuffix = totalWebviews > loaded.length ? ` · ${totalWebviews}页` : "";
    elements.arcLoadPolicyBtn.textContent = webTabs.length
      ? `活跃 ${loaded.length}/${webTabs.length}${subPageSuffix}`
      : "0 网页";
    elements.arcLoadPolicyBtn.title = policy.key === "off"
      ? `当前策略：${policy.label}（${loaded.length} 个侧边栏会话 / 共 ${totalWebviews} 个页面正在后台无损降频运行，不会自动销毁结果）。点击可切换自动休眠策略。`
      : `当前策略：${policy.label}（${loaded.length} 个侧边栏会话 / 共 ${totalWebviews} 个活跃页面，已休眠 ${hibernatedTabState.size} 个）。点击切换休眠策略。`;
  }
}

function hibernateWebTab(tabId) {
  const viewport = document.querySelector(`.tab-viewport[data-id="${tabId}"]`);
  if (!viewport || viewport.dataset.webDeferred === "true") return false;
  const tab = tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return false;
  const wv = viewport.querySelector("webview.page-webview.active") || viewport.querySelector("webview");
  let savedUrl = "";
  let savedTitle = tab.title || "";
  if (wv) {
    try { savedUrl = String(wv.getURL() || "").trim(); } catch {}
    try { savedTitle = String(wv.getTitle() || savedTitle).trim(); } catch {}
  }
  // 记住休眠前所在子页面地址，唤醒时无损恢复（登录态由持久化 session 分区完整保留）。
  if (/^https?:\/\//i.test(savedUrl)) {
    if (Array.isArray(tab.webPages) && tab.webPages.length) {
      const activePage = tab.webPages.find((p) => p.id === tab.activeWebPageId) || tab.webPages[0];
      if (activePage) activePage.url = savedUrl;
    } else {
      tab.url = savedUrl;
    }
  }
  hibernatedTabState.set(tabId, { url: savedUrl || tab.url || "", title: savedTitle, hibernatedAt: Date.now() });

  const placeholder = document.createElement("div");
  placeholder.className = "tab-viewport";
  placeholder.dataset.id = tab.id;
  placeholder.dataset.webDeferred = "true";
  placeholder.dataset.webHibernated = "true";
  const box = document.createElement("div");
  box.className = "webview-placeholder";
  box.textContent = `已自动休眠以释放内存（${savedTitle || tab.title || "网页标签"}），点击即可恢复原页面`;
  placeholder.append(box);
  viewport.replaceWith(placeholder);
  return true;
}

function enforceTabHibernationBudget({ forceAllHidden = false } = {}) {
  if (!window.TabHibernation) return 0;
  const visibleIds = new Set([activeTabId, rightSplitTabId, bottomSplitTabId].filter(Boolean));
  const loadedTabs = listLoadedWebTabs();
  const victims = window.TabHibernation.selectTabsToHibernate({
    loadedTabs,
    visibleIds,
    now: Date.now(),
    policyKey: tabSleepPolicyKey,
    forceAllHidden
  });
  let hibernatedCount = 0;
  for (const id of victims) {
    if (hibernateWebTab(id)) hibernatedCount += 1;
  }
  updateTabLoadHud();
  return hibernatedCount;
}

function scheduleTabHibernationCheck() {
  if (tabHibernationTimer) clearTimeout(tabHibernationTimer);
  tabHibernationTimer = setTimeout(() => {
    tabHibernationTimer = null;
    enforceTabHibernationBudget({ forceAllHidden: false });
  }, 180);
}

// ===== Arc 快捷体验层：主题点切换 + 全局命令面板 (Ctrl+K) + 跨模块速览条 =====
let cmdPaletteItems = [];
let cmdPaletteSelected = 0;

function updateTaskCenterPulseBar() {
  if (elements.tcPulseReportText) {
    const completed = Array.isArray(weeklyTasks) ? weeklyTasks.filter((t) => t?.status === "completed").length : 0;
    const total = Array.isArray(weeklyTasks) ? weeklyTasks.length : 0;
    const reportsCount = Array.isArray(weeklyReports) ? weeklyReports.length : 0;
    elements.tcPulseReportText.textContent = total
      ? `周报中心 · 本周已完成 ${completed}/${total} · 历史 ${reportsCount} 份`
      : `周报中心 · 历史 ${reportsCount} 份`;
  }
}

async function refreshTaskCenterTokenPulse() {
  if (!elements.tcPulseTokenText || !window.workbench?.refreshTokenbox) return;
  try {
    const res = await window.workbench.refreshTokenbox({}, { cachedOnly: true });
    if (!res?.success || !res.dashboard?.totals) return;
    const t = res.dashboard.totals;
    const saved = Number(t.cache_saved_estimate) || 0;
    const savedPart = saved >= 0.01 ? ` · 缓存省 $${saved >= 100 ? saved.toFixed(0) : saved.toFixed(2)}` : "";
    elements.tcPulseTokenText.textContent = `Token 账本 · ${formatTokenboxCompact(t.total_tokens)} · 命中 ${t.cache_hit_rate || "0%"}${savedPart}`;
    runAutomationTokenSentinel(res.dashboard);
  } catch {
    if (elements.tcPulseTokenText) elements.tcPulseTokenText.textContent = "Token 账本 · 点击查看";
  }
}

function buildCommandPaletteEntries(rawQuery) {
  const query = String(rawQuery || "").trim().toLowerCase();
  const entries = [];
  const push = (group, title, sub, hint, run, keywords = "") => {
    const hay = `${group} ${title} ${sub} ${hint} ${keywords}`.toLowerCase();
    if (!query || hay.includes(query)) entries.push({ group, title, sub, hint, run });
  };

  push("内置模块", "任务中心", "本周任务管理与右侧任务舱", "Alt+1", () => activateTab(TASK_CENTER_ID), "task renwu");
  push("内置模块", "周报中心", "自动归集本周成果并导出 DOCX", "Alt+2", () => activateTab(WEEKLY_REPORT_ID), "report zhoubao");
  push("内置模块", "Token 统计", "本机 AI 用量、缓存效率与成本诊断", "Alt+3", () => activateTab(TOKENBOX_ID), "token cost");
  push("内置模块", "作业批阅", "多次独立 AI 批阅与方差分析", "Alt+4", () => activateTab(HOMEWORK_VARIANCE_ID), "variance piyue");
  push("内置模块", "作业注入", "解析评分标准并注入到平台", "Alt+5", () => activateTab(HOMEWORK_INJECTOR_ID), "injector zhuru");
  push("自动化", "子代理雷达与自动化中心", "查看所有后台会话/子页面状态、自动化规则与隐形工作日志", "Alt+A", () => openAutomationHub("radar"), "radar automation zhu代理 雷达 自动化");
  push("自动化", "复制隐形工作日志（周报要点）", "将雷达与任务自动沉淀的进展一键复制到剪贴板", "周报", () => copyAutomationWorklog(), "worklog report zhoubao 日志");

  if (Array.isArray(tabs)) {
    for (const tab of tabs) {
      if (!tab?.id) continue;
      push("工作空间网页", tab.title || tab.url || "未命名标签", tab.url || "", "网页", () => activateTab(tab.id), "web tab");
    }
  }

  if (Array.isArray(weeklyTasks)) {
    const statusLabel = { running: "进行中", paused: "已暂停", unsubmitted: "未提交", completed: "已完成", pending: "待处理" };
    for (const task of weeklyTasks.slice(0, 40)) {
      if (!task?.id) continue;
      push(
        "本周任务",
        task.title || task.name || "未命名任务",
        task.note || task.folderPath || "",
        statusLabel[task.status] || "任务",
        () => {
          activateTab(TASK_CENTER_ID);
          if (typeof focusTaskInCenter === "function") focusTaskInCenter(task.id);
        },
        task.status || ""
      );
    }
  }

  push("快捷操作", "+ 新建本周任务", "快速记录新任务并创建任务目录", "任务", () => {
    activateTab(TASK_CENTER_ID);
    document.querySelector("#btn-add-new-task")?.click();
  }, "add new");
  push("快捷操作", "从待做任务导入", "读取配置的待做任务.txt 并智能解析", "导入", () => {
    activateTab(TASK_CENTER_ID);
    document.querySelector("#btn-import-todo")?.click();
  }, "import todo");
  push("快捷操作", "刷新 Token 统计", "扫描本机最新日志并更新 OLAP 账本", "刷新", () => {
    activateTab(TOKENBOX_ID);
    void refreshTokenbox({ cachedOnly: false });
  }, "refresh token");
  push("快捷操作", "休眠全部后台网页（释放内存）", "销毁所有非可见 webview 进程，保留登录态与页面地址", "💤 省电", () => {
    const count = enforceTabHibernationBudget({ forceAllHidden: true });
    showToast(count > 0 ? `已休眠 ${count} 个后台网页，释放内存与 CPU` : "当前没有可休眠的后台网页", "success");
  }, "sleep hibernate memory 休眠 内存");
  push("快捷操作", "切换网页自动休眠策略", `当前：${window.TabHibernation?.getSleepPolicy(tabSleepPolicyKey)?.label || "均衡"}`, "策略", () => {
    if (!window.TabHibernation) return;
    tabSleepPolicyKey = window.TabHibernation.nextSleepPolicyKey(tabSleepPolicyKey);
    localStorage.setItem(TAB_SLEEP_POLICY_KEY, tabSleepPolicyKey);
    enforceTabHibernationBudget({ forceAllHidden: false });
    showToast(`自动休眠策略已切换为：${window.TabHibernation.getSleepPolicy(tabSleepPolicyKey).label}`, "success");
  }, "policy sleep 休眠 策略");
  push("快捷操作", "切换侧边栏显示 / 隐藏", "沉浸全宽画布模式", "Ctrl+B", () => {
    document.querySelector("#sidebar-toggle")?.click();
  }, "sidebar toggle");
  push("快捷操作", "打开工作台设置", "外观、AI 模型、周报模板、扩展配置", "设置", () => {
    void openSettings("appearance");
  }, "settings prefs");

  const themeMeta = [
    ["morning", "晨雾鼠尾草（Morning）", "莫兰迪灰绿外壳 + 浮起纯白画布"],
    ["sky", "晴空雾蓝（Sky）", "北欧雾蓝外壳 + 纯白画布"],
    ["sakura", "暖樱石英（Sakura）", "柔粉石英外壳 + 纯白画布"],
    ["night", "极夜深炭（Night）", "护眼深炭外壳 + 暗黑 Bento 画布"]
  ];
  for (const [key, label, desc] of themeMeta) {
    push("外观主题", `切换主题：${label}`, desc, key, () => {
      applyWorkbenchTheme(key);
      void window.workbench.setWorkbenchPrefs({ theme: key }).catch(() => {});
    }, "theme zhuti dark light");
  }
  return entries.slice(0, 32);
}

function renderCommandPaletteList() {
  const list = elements.cmdPaletteList;
  if (!list) return;
  if (!cmdPaletteItems.length) {
    list.innerHTML = '<div class="cmd-palette-empty">未找到匹配的命令、任务或标签</div>';
    return;
  }
  let lastGroup = "";
  const html = [];
  cmdPaletteItems.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      html.push(`<div class="cmd-palette-group">${escapeHtml(item.group)}</div>`);
    }
    html.push(`<button class="cmd-palette-item${idx === cmdPaletteSelected ? " is-selected" : ""}" type="button" role="option" data-cmd-idx="${idx}">
      <span class="cmd-palette-item-main">
        <span class="cmd-palette-item-title">${escapeHtml(item.title)}</span>
        ${item.sub ? `<span class="cmd-palette-item-sub">${escapeHtml(item.sub)}</span>` : ""}
      </span>
      <span class="cmd-palette-item-hint">${escapeHtml(item.hint)}</span>
    </button>`);
  });
  list.innerHTML = html.join("");
  list.querySelector(".cmd-palette-item.is-selected")?.scrollIntoView({ block: "nearest" });
}

function openCommandPalette() {
  const dialog = elements.cmdPaletteDialog;
  if (!dialog) return;
  if (elements.cmdPaletteInput) elements.cmdPaletteInput.value = "";
  cmdPaletteSelected = 0;
  cmdPaletteItems = buildCommandPaletteEntries("");
  renderCommandPaletteList();
  if (!dialog.open) dialog.showModal();
  elements.cmdPaletteInput?.focus();
}

function executeCommandPaletteItem(index) {
  const item = cmdPaletteItems[index];
  if (!item) return;
  if (elements.cmdPaletteDialog?.open) elements.cmdPaletteDialog.close();
  try { item.run(); } catch (error) { console.warn("命令执行失败:", error); }
}

function setupArcEnhancements() {
  applyWorkbenchTheme(document.body.dataset.theme || "morning");
  elements.navQuickSettings?.addEventListener("click", () => { void openSettings("appearance"); });
  elements.cmdPaletteTrigger?.addEventListener("click", () => openCommandPalette());
  elements.tcPulseCmd?.addEventListener("click", () => openCommandPalette());
  elements.tcPulseToken?.addEventListener("click", () => activateTab(TOKENBOX_ID));
  elements.tcPulseReport?.addEventListener("click", () => activateTab(WEEKLY_REPORT_ID));

  elements.arcThemeDots?.addEventListener("click", (event) => {
    const dot = event.target.closest?.("[data-quick-theme]");
    const next = dot?.dataset.quickTheme;
    if (!next || !VALID_WORKBENCH_THEMES.has(next)) return;
    applyWorkbenchTheme(next);
    void window.workbench.setWorkbenchPrefs({ theme: next }).catch(() => {});
  });

  elements.cmdPaletteInput?.addEventListener("input", () => {
    cmdPaletteSelected = 0;
    cmdPaletteItems = buildCommandPaletteEntries(elements.cmdPaletteInput.value);
    renderCommandPaletteList();
  });
  elements.cmdPaletteInput?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (cmdPaletteItems.length) {
        cmdPaletteSelected = (cmdPaletteSelected + 1) % cmdPaletteItems.length;
        renderCommandPaletteList();
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (cmdPaletteItems.length) {
        cmdPaletteSelected = (cmdPaletteSelected - 1 + cmdPaletteItems.length) % cmdPaletteItems.length;
        renderCommandPaletteList();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      executeCommandPaletteItem(cmdPaletteSelected);
    }
  });
  elements.cmdPaletteList?.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-cmd-idx]");
    if (btn) executeCommandPaletteItem(Number(btn.dataset.cmdIdx));
  });
  elements.cmdPaletteDialog?.addEventListener("click", (event) => {
    if (event.target === elements.cmdPaletteDialog) elements.cmdPaletteDialog.close();
  });

  document.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (elements.cmdPaletteDialog?.open) elements.cmdPaletteDialog.close();
      else openCommandPalette();
      return;
    }
    const target = event.target;
    const inEditable = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
    if (inEditable) return;
    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
      event.preventDefault();
      document.querySelector("#sidebar-toggle")?.click();
      return;
    }
    if (event.altKey && !mod && !event.shiftKey) {
      if (event.key.toLowerCase() === "a") {
        event.preventDefault();
        if (elements.automationHubDialog?.open) elements.automationHubDialog.close();
        else openAutomationHub("radar");
        return;
      }
      const map = { "1": TASK_CENTER_ID, "2": WEEKLY_REPORT_ID, "3": TOKENBOX_ID, "4": HOMEWORK_VARIANCE_ID, "5": HOMEWORK_INJECTOR_ID };
      if (map[event.key]) {
        event.preventDefault();
        activateTab(map[event.key]);
      }
    }
  });

  elements.arcLoadPolicyBtn?.addEventListener("click", () => {
    if (!window.TabHibernation) return;
    tabSleepPolicyKey = window.TabHibernation.nextSleepPolicyKey(tabSleepPolicyKey);
    localStorage.setItem(TAB_SLEEP_POLICY_KEY, tabSleepPolicyKey);
    const count = enforceTabHibernationBudget({ forceAllHidden: false });
    const label = window.TabHibernation.getSleepPolicy(tabSleepPolicyKey).label;
    showToast(count > 0 ? `休眠策略：${label}（已立即休眠 ${count} 页）` : `休眠策略：${label}`, "success");
  });
  elements.arcSleepAllBtn?.addEventListener("click", () => {
    const count = enforceTabHibernationBudget({ forceAllHidden: true });
    showToast(count > 0 ? `已休眠 ${count} 个后台网页，释放内存与 CPU` : "所有后台网页均已处于休眠或未加载状态", "success");
  });
  setInterval(() => {
    if (tabSleepPolicyKey === "off") return;
    enforceTabHibernationBudget({ forceAllHidden: false });
  }, 60 * 1000);

  const scheduleIdlePulse = () => {
    updateTaskCenterPulseBar();
    void refreshTaskCenterTokenPulse();
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(scheduleIdlePulse, { timeout: 2000 });
  } else {
    setTimeout(scheduleIdlePulse, 1200);
  }
}

setupArcEnhancements();

// ===== 子代理雷达与工作台自动化中心 (Phase 1) =====
const AUTOMATION_RULES_STORAGE_KEY = "workbench_automation_rules_v1";
const AUTOMATION_WORKLOG_STORAGE_KEY = "workbench_automation_worklog_v1";
let automationActivePanel = "radar";
let lastRadarToastAt = 0;
let tokenSentinelChecked = false;

function readJsonStorageSafe(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

const automationStore = window.WorkbenchAutomation
  ? window.WorkbenchAutomation.createAutomationStore({
      savedRules: readJsonStorageSafe(AUTOMATION_RULES_STORAGE_KEY, null),
      savedWorklog: readJsonStorageSafe(AUTOMATION_WORKLOG_STORAGE_KEY, [])
    })
  : null;

function persistAutomationState() {
  if (!automationStore) return;
  try {
    localStorage.setItem(AUTOMATION_RULES_STORAGE_KEY, JSON.stringify(automationStore.exportRuleState()));
    localStorage.setItem(AUTOMATION_WORKLOG_STORAGE_KEY, JSON.stringify(automationStore.getWorklog()));
  } catch {}
}

function isWebPageCurrentlyVisible(tabId, pageId) {
  const visibleTabIds = new Set([activeTabId, rightSplitTabId, bottomSplitTabId].filter(Boolean));
  if (!visibleTabIds.has(tabId)) return false;
  const tab = tabs.find((entry) => entry.id === tabId);
  if (!tab) return false;
  const activePageId = tab.activePageId || tab.pages?.[0]?.id || "home";
  return activePageId === pageId;
}

function installSpaStreamProbeOnWebview(webview) {
  if (!webview || !window.WorkbenchAutomation?.SPA_STREAM_PROBE_SCRIPT) return;
  if (!automationStore?.isRuleEnabled("spa-stream-probe")) return;
  try {
    if (webview.isConnected && typeof webview.executeJavaScript === "function") {
      webview.executeJavaScript(window.WorkbenchAutomation.SPA_STREAM_PROBE_SCRIPT, false).catch(() => {});
    }
  } catch {}
}

function reportAutomationPageEvent(tab, page, webview, status, detail = "") {
  if (!automationStore || !automationStore.isRuleEnabled("subpage-radar")) return;
  if (!tab?.id || !page?.id) return;
  const isVisible = isWebPageCurrentlyVisible(tab.id, page.id);
  let url = page.url || tab.url || "";
  try {
    if (webview && typeof webview.getURL === "function") url = webview.getURL() || url;
  } catch {}
  const prevSummary = automationStore.getRadarSummary();
  const updated = automationStore.updatePageState({
    tabId: tab.id,
    pageId: page.id,
    tabName: tab.name || tab.title || "网页会话",
    pageName: page.name || tab.name || "子页面",
    url,
    status,
    isVisible,
    detail
  });
  updateAutomationRadarUi();

  if (updated && !isVisible && (status === "done" || status === "attention")) {
    const nextSummary = automationStore.getRadarSummary();
    const becameNewlyActionable = nextSummary.actionableCount > prevSummary.actionableCount;
    const now = Date.now();
    if (becameNewlyActionable && now - lastRadarToastAt > 4500) {
      lastRadarToastAt = now;
      const prefix = status === "attention" ? "⚠️ 需介入" : "✅ 已出结果";
      showToast(`${prefix}：${updated.tabName} · ${updated.pageName}（Alt+A 直达）`, status === "attention" ? "error" : "success");
    }
    automationStore.appendLog({
      ruleId: "subpage-radar",
      level: status === "attention" ? "warn" : "success",
      title: `${status === "attention" ? "需人工介入" : "后台结果就绪"}：${updated.tabName} · ${updated.pageName}`,
      detail: detail || updated.url,
      tabId: tab.id,
      pageId: page.id
    });
    renderAutomationHubIfOpen();
  }
}

function markAutomationPageSeen(tabId, pageId) {
  if (!automationStore) return;
  if (automationStore.markPageSeen(tabId, pageId)) {
    updateAutomationRadarUi();
    renderAutomationHubIfOpen();
  }
}

function removeAutomationPage(tabId, pageId) {
  if (!automationStore) return;
  if (automationStore.removePage(tabId, pageId)) {
    updateAutomationRadarUi();
    renderAutomationHubIfOpen();
  }
}

function runAutomationTokenSentinel(dashboard) {
  if (tokenSentinelChecked || !automationStore?.isRuleEnabled("token-sentinel") || !dashboard?.totals) return;
  tokenSentinelChecked = true;
  const totals = dashboard.totals;
  const totalTokens = Number(totals.total_tokens) || 0;
  const hitRateNum = Number.parseFloat(String(totals.cache_hit_rate || "0").replace("%", "")) || 0;
  const anomalies = Array.isArray(dashboard.anomalies) ? dashboard.anomalies : [];
  if (anomalies.length > 0) {
    const top = anomalies[0];
    automationStore.appendLog({
      ruleId: "token-sentinel",
      level: "warn",
      title: `Token 异常哨兵：检测到 ${anomalies.length} 天用量突增`,
      detail: top?.date ? `${top.date} 消耗异常偏高，建议前往 Token 统计排查` : "建议前往 Token 统计查看异常明细"
    });
    renderAutomationHubIfOpen();
  } else if (totalTokens >= 500_000 && hitRateNum < 25) {
    automationStore.appendLog({
      ruleId: "token-sentinel",
      level: "warn",
      title: `Token 缓存哨兵：当前缓存命中率仅 ${totals.cache_hit_rate}`,
      detail: "建议检查长对话上下文复用或切换支持 Prompt Cache 的模型"
    });
    renderAutomationHubIfOpen();
  }
}

function updateAutomationRadarUi() {
  if (!automationStore) return;
  const radarEnabled = automationStore.isRuleEnabled("subpage-radar");
  const summary = automationStore.getRadarSummary();

  if (elements.automationRadarBtn && elements.automationRadarText) {
    elements.automationRadarBtn.classList.remove("is-running", "is-done", "is-attention");
    if (!radarEnabled) {
      elements.automationRadarText.textContent = "雷达 · 已暂停";
    } else if (summary.attentionCount > 0) {
      elements.automationRadarBtn.classList.add("is-attention");
      elements.automationRadarText.textContent = `雷达 · ${summary.attentionCount} 需介入`;
    } else if (summary.doneUnreadCount > 0) {
      elements.automationRadarBtn.classList.add("is-done");
      elements.automationRadarText.textContent = `雷达 · ${summary.doneUnreadCount} 已出结果`;
    } else if (summary.runningCount > 0) {
      elements.automationRadarBtn.classList.add("is-running");
      elements.automationRadarText.textContent = `雷达 · ${summary.runningCount} 运行中`;
    } else {
      elements.automationRadarText.textContent = summary.totalTracked > 0
        ? `雷达 · ${summary.totalTracked} 页监控中`
        : "雷达 · 就绪";
    }
  }

  // 同步侧边栏每个网页会话的实时角标
  document.querySelectorAll(".tab-item[data-id]").forEach((item) => {
    const tabId = item.dataset.id;
    let badge = item.querySelector(".tab-radar-badge");
    const bucket = radarEnabled ? summary.byTab.get(tabId) : null;
    if (!bucket || (!bucket.attention && !bucket.doneUnread && !bucket.running)) {
      if (badge) badge.hidden = true;
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "tab-radar-badge";
      item.append(badge);
    }
    badge.hidden = false;
    badge.classList.remove("is-done", "is-attention", "is-running");
    if (bucket.attention > 0) {
      badge.classList.add("is-attention");
      badge.textContent = `${bucket.attention}!`;
      badge.title = `${bucket.attention} 个子页面需人工介入`;
    } else if (bucket.doneUnread > 0) {
      badge.classList.add("is-done");
      badge.textContent = `${bucket.doneUnread}✓`;
      badge.title = `${bucket.doneUnread} 个子页面已出结果待查看`;
    } else {
      badge.classList.add("is-running");
      badge.textContent = `${bucket.running}…`;
      badge.title = `${bucket.running} 个子页面正在后台运行`;
    }
  });

  if (elements.autoTabRadarCount) elements.autoTabRadarCount.textContent = String(summary.totalTracked);
  if (elements.autoTabLogCount) {
    elements.autoTabLogCount.textContent = String(automationStore.getWorklog().length + automationStore.getLogs().length);
  }
}

function formatAutoRelativeTime(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 1000));
  if (diffSec < 10) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  return `${Math.floor(diffMin / 60)} 小时前`;
}

const AUTOMATION_WEEKLY_REMIND_KEY = "workbench_automation_weekly_remind_v1";
const automationNotifiedVarianceJobs = new Set();

function recordAutomationTaskCompleted(task) {
  if (!automationStore || !task) return;
  const title = String(task.title || task.name || "").trim();
  if (!title) return;
  const meta = [task.school, task.course].filter(Boolean).join(" / ");
  automationStore.appendWorklog({
    source: "task",
    session: meta || "本周任务",
    summary: `完成任务「${title}」`
  });
  persistAutomationState();
  updateAutomationRadarUi();
  renderAutomationHubIfOpen();
}

function notifyAutomationInjectorFinished({ ok, payload, error = "" } = {}) {
  if (!automationStore || !automationStore.isRuleEnabled("job-relay")) return;
  const names = Array.isArray(payload?.sourceNames) && payload.sourceNames.length
    ? payload.sourceNames.slice(0, 2).join("、")
    : (payload?.name || "作业评分标准");
  if (ok) {
    automationStore.appendWorklog({
      source: "homework-injector",
      session: "作业注入",
      summary: `完成评分标准注入「${names}」`
    });
    automationStore.pushPendingAction({
      dedupeKey: `hi-done:${names}:${Math.floor(Date.now() / 10000)}`,
      ruleId: "job-relay",
      title: `作业注入已完成：${names}`,
      detail: "建议点击前往任务中心或平台验收注入结果",
      actionLabel: "前往作业注入查看",
      targetModule: "homework-injector"
    });
    automationStore.appendLog({
      ruleId: "job-relay",
      level: "success",
      title: `作业注入完成：${names}`,
      detail: "已自动记入隐形工作日志"
    });
    persistAutomationState();
    updateAutomationRadarUi();
    renderAutomationHubIfOpen();
    showToast(`✅ 作业注入完成：${names}（已自动记入工作日志）`, "success");
  } else {
    automationStore.appendLog({
      ruleId: "job-relay",
      level: "warn",
      title: `作业注入失败：${names}`,
      detail: String(error || "请检查 Cookie 或评分标准格式").slice(0, 100)
    });
    updateAutomationRadarUi();
    renderAutomationHubIfOpen();
  }
}

function notifyAutomationVarianceJobState(jobData) {
  if (!automationStore || !automationStore.isRuleEnabled("job-relay") || !jobData?.job_id) return;
  const status = String(jobData.status || "");
  if (status !== "done" && status !== "error") return;
  const key = `${jobData.job_id}:${status}`;
  if (automationNotifiedVarianceJobs.has(key)) return;
  automationNotifiedVarianceJobs.add(key);
  const label = String(jobData.title || jobData.job_id);
  if (status === "done") {
    automationStore.appendWorklog({
      source: "homework-variance",
      session: "作业批阅",
      summary: `完成作业批阅方差分析「${label}」`
    });
    automationStore.pushPendingAction({
      dedupeKey: `hv-done:${jobData.job_id}`,
      ruleId: "job-relay",
      title: `批阅方差分析已完成：${label}`,
      detail: "可一键直达查看分数方差分布或导出评分表 Excel",
      actionLabel: "查看批阅结果",
      targetModule: "homework-variance"
    });
    automationStore.appendLog({
      ruleId: "job-relay",
      level: "success",
      title: `批阅方差完成：${label}`,
      detail: "已自动记入隐形工作日志并生成验收接力卡"
    });
    persistAutomationState();
    updateAutomationRadarUi();
    renderAutomationHubIfOpen();
    showToast(`✅ 批阅方差完成：${label}（Alt+A 查看接力）`, "success");
  } else {
    automationStore.appendLog({
      ruleId: "job-relay",
      level: "warn",
      title: `批阅方差异常：${label}`,
      detail: String(jobData.error || "后台批阅任务出错").slice(0, 100)
    });
    updateAutomationRadarUi();
    renderAutomationHubIfOpen();
  }
}

async function inspectTaskFolderForAutomation(folderPath) {
  if (!automationStore || !automationStore.isRuleEnabled("folder-auto-notify") || !window.WorkbenchAutomation) return;
  const folderName = String(folderPath || "").replace(/\\/g, "/").split("/").filter(Boolean).pop() || folderPath;
  let newestFile = "";
  try {
    if (typeof window.workbench?.listTaskFiles === "function") {
      const files = await window.workbench.listTaskFiles(folderPath);
      if (Array.isArray(files) && files.length) {
        const sorted = [...files].sort((a, b) => (Number(b?.mtimeMs) || 0) - (Number(a?.mtimeMs) || 0));
        newestFile = String(sorted[0]?.name || sorted[0]?.path || "");
      }
    }
  } catch {}
  const classified = window.WorkbenchAutomation.classifyIncomingArtifact(newestFile);
  automationStore.appendLog({
    ruleId: "folder-auto-notify",
    level: "info",
    title: newestFile ? `入件识别：${newestFile}` : `任务文件夹变动：${folderName}`,
    detail: classified.reason
  });
  if (newestFile) {
    automationStore.pushPendingAction({
      dedupeKey: `folder:${folderName}:${newestFile}`,
      ruleId: "folder-auto-notify",
      title: `检测到新材料：${newestFile}`,
      detail: classified.reason,
      actionLabel: classified.actionLabel,
      targetModule: classified.targetModule
    });
  }
  persistAutomationState();
  updateAutomationRadarUi();
  renderAutomationHubIfOpen();
}

function checkWeeklyReportAutopilot() {
  if (!automationStore || !automationStore.isRuleEnabled("weekly-report-autopilot") || !window.WorkbenchAutomation) return;
  const completedTasksCount = Array.isArray(weeklyTasks)
    ? weeklyTasks.filter((t) => !t?.archived && t?.status === "completed").length
    : 0;
  const worklogCount = automationStore.getWorklog().length;
  const lastKey = localStorage.getItem(AUTOMATION_WEEKLY_REMIND_KEY) || "";
  const decision = window.WorkbenchAutomation.shouldSuggestWeeklyReportDraft({
    now: Date.now(),
    completedTasksCount,
    worklogCount,
    lastSuggestedWeekKey: lastKey
  });
  if (!decision.suggest) return;
  localStorage.setItem(AUTOMATION_WEEKLY_REMIND_KEY, decision.weekKey);
  automationStore.pushPendingAction({
    dedupeKey: `weekly-report:${decision.weekKey}`,
    ruleId: "weekly-report-autopilot",
    title: `本周周报草稿已就绪（${completedTasksCount} 项完成任务 · ${worklogCount} 条日志）`,
    detail: "点击一键复制本周成果要点并直达周报中心",
    actionLabel: "复制要点并写周报",
    targetModule: "weekly-report-sync"
  });
  updateAutomationRadarUi();
  renderAutomationHubIfOpen();
}

function executeAutomationPendingAction(action) {
  if (!action) return;
  automationStore?.dismissPendingAction(action.id);
  elements.automationHubDialog?.close();
  if (action.targetModule === "homework-injector") {
    activateTab(HOMEWORK_INJECTOR_ID);
  } else if (action.targetModule === "homework-variance") {
    activateTab(HOMEWORK_VARIANCE_ID);
  } else if (action.targetModule === "weekly-report-sync") {
    copyAutomationWorklog();
    activateTab(WEEKLY_REPORT_ID);
  } else {
    activateTab(TASK_CENTER_ID);
  }
  updateAutomationRadarUi();
}

function renderDispatchPanel() {
  if (!elements.autoDispatchSessions) return;
  elements.autoDispatchSessions.innerHTML = "";
  const webTabs = Array.isArray(tabs)
    ? tabs.filter((t) => {
        const type = t?.type || "web";
        return type === "web" || type === "local-web";
      })
    : [];
  if (!webTabs.length) {
    const empty = document.createElement("div");
    empty.className = "auto-radar-sub";
    empty.textContent = "暂无可用的侧边栏网页会话，请先添加网页标签。";
    elements.autoDispatchSessions.append(empty);
    return;
  }
  webTabs.forEach((tab, idx) => {
    const label = document.createElement("label");
    label.className = "auto-dispatch-chip";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = tab.id;
    checkbox.checked = idx < 5;
    const span = document.createElement("span");
    span.textContent = tab.name || tab.title || "网页会话";
    label.append(checkbox, span);
    elements.autoDispatchSessions.append(label);
  });
}

function runAutomationBatchDispatch() {
  if (!window.WorkbenchAutomation || !elements.autoDispatchSessions || !elements.autoDispatchUrls) return;
  const sessionIds = [...elements.autoDispatchSessions.querySelectorAll('input[type="checkbox"]:checked')]
    .map((el) => el.value)
    .filter(Boolean);
  const urls = String(elements.autoDispatchUrls.value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const plan = window.WorkbenchAutomation.planBatchDispatch({ urls, sessionIds });
  if (!plan.length) {
    showToast("请至少选择 1 个会话并粘贴至少 1 条 http/https 链接", "error");
    return;
  }
  let openedCount = 0;
  for (const item of plan) {
    const tab = tabs.find((candidate) => candidate.id === item.tabId);
    if (!tab) continue;
    const viewport = ensureTabViewportLoaded(tab.id);
    if (!viewport || viewport.dataset.webDeferred === "true") continue;
    ensureWebPages(tab);
    const page = {
      id: createStableTabId("page"),
      name: item.url.replace(/^https?:\/\//i, "").slice(0, 32),
      nameSource: "page",
      url: item.url,
      openedFrom: tab.activePageId || "home"
    };
    tab.pages.push(page);
    mountWebPage(tab, page, viewport);
    openedCount += 1;
  }
  if (openedCount > 0) {
    saveTabs();
    refreshVisiblePageTabRails();
    updateTabLoadHud();
    elements.autoDispatchUrls.value = "";
    automationStore?.appendLog({
      ruleId: "subpage-radar",
      level: "success",
      title: `批量派发 ${openedCount} 个子页面到 ${sessionIds.length} 个会话`,
      detail: "子代理雷达已开始自动追踪所有派发页面的运行与完成状态"
    });
    updateAutomationRadarUi();
    setAutomationHubPanel("radar");
    showToast(`已并发派发 ${openedCount} 个子页面，雷达正在追踪结果`, "success");
  }
}

function setAutomationHubPanel(panelKey) {
  automationActivePanel = panelKey;
  const pairs = [
    ["radar", elements.autoTabRadar, elements.autoPanelRadar],
    ["dispatch", elements.autoTabDispatch, elements.autoPanelDispatch],
    ["rules", elements.autoTabRules, elements.autoPanelRules],
    ["log", elements.autoTabLog, elements.autoPanelLog]
  ];
  for (const [key, tabEl, panelEl] of pairs) {
    const active = key === panelKey;
    tabEl?.classList.toggle("is-active", active);
    tabEl?.setAttribute("aria-selected", String(active));
    if (panelEl) panelEl.hidden = !active;
  }
  if (panelKey === "dispatch") renderDispatchPanel();
  renderAutomationHubContent();
}

function renderAutomationHubContent() {
  if (!automationStore) return;
  const summary = automationStore.getRadarSummary();
  const pendingActions = automationStore.getPendingActions();
  if (elements.automationHubSub) {
    elements.automationHubSub.textContent = `正在追踪 ${summary.totalTracked} 个页面 · ${summary.runningCount} 运行中 · ${summary.doneUnreadCount} 已出结果 · ${pendingActions.length} 条待确认接力`;
  }

  if (elements.autoPendingActions) {
    elements.autoPendingActions.innerHTML = "";
    elements.autoPendingActions.hidden = pendingActions.length === 0;
    for (const action of pendingActions) {
      const card = document.createElement("div");
      card.className = "auto-pending-item";
      const meta = document.createElement("div");
      meta.className = "auto-radar-meta";
      const title = document.createElement("div");
      title.className = "auto-radar-name";
      title.textContent = `⚡ ${action.title}`;
      const sub = document.createElement("div");
      sub.className = "auto-radar-sub";
      sub.textContent = action.detail || "点击一键接力执行";
      meta.append(title, sub);

      const actions = document.createElement("div");
      actions.className = "auto-radar-actions";
      const goBtn = document.createElement("button");
      goBtn.type = "button";
      goBtn.className = "auto-mini-btn primary";
      goBtn.textContent = action.actionLabel || "立即处理";
      goBtn.addEventListener("click", () => executeAutomationPendingAction(action));
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "auto-mini-btn";
      dismissBtn.textContent = "忽略";
      dismissBtn.addEventListener("click", () => {
        automationStore.dismissPendingAction(action.id);
        updateAutomationRadarUi();
        renderAutomationHubContent();
      });
      actions.append(goBtn, dismissBtn);
      card.append(meta, actions);
      elements.autoPendingActions.append(card);
    }
  }

  if (elements.autoRadarList) {
    elements.autoRadarList.innerHTML = "";
    if (!summary.items.length) {
      const empty = document.createElement("div");
      empty.className = "auto-empty-state";
      empty.textContent = "暂未监测到后台运行的网页子页面。打开侧边栏会话或使用「批量派发」后，这里会自动追踪它们的运行与完成状态。";
      elements.autoRadarList.append(empty);
    } else {
      const chipText = { done: "已出结果", attention: "需介入", running: "运行中", idle: "已就绪" };
      for (const item of summary.items) {
        const row = document.createElement("div");
        row.className = `auto-radar-item${item.status === "done" && item.unread ? " is-done" : ""}${item.status === "attention" ? " is-attention" : ""}`;
        const meta = document.createElement("div");
        meta.className = "auto-radar-meta";
        const titleRow = document.createElement("div");
        titleRow.className = "auto-radar-title-row";
        const chip = document.createElement("span");
        chip.className = `auto-status-chip ${item.status}`;
        chip.textContent = chipText[item.status] || "就绪";
        const name = document.createElement("span");
        name.className = "auto-radar-name";
        name.textContent = `${item.tabName} · ${item.pageName}`;
        titleRow.append(chip, name);
        const sub = document.createElement("div");
        sub.className = "auto-radar-sub";
        sub.textContent = `${item.detail || item.url || "后台常驻中"} · ${formatAutoRelativeTime(item.updatedAt)}`;
        meta.append(titleRow, sub);

        const actions = document.createElement("div");
        actions.className = "auto-radar-actions";
        const jumpBtn = document.createElement("button");
        jumpBtn.type = "button";
        jumpBtn.className = "auto-mini-btn primary";
        jumpBtn.textContent = "直达查看";
        jumpBtn.addEventListener("click", () => {
          elements.automationHubDialog?.close();
          activateWebPage(item.tabId, item.pageId);
        });
        actions.append(jumpBtn);

        if (item.pageId !== "home") {
          const closeBtn = document.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "auto-mini-btn";
          closeBtn.textContent = "已阅并关闭";
          closeBtn.title = "关闭此子页面释放内存，并自动记入隐形工作日志";
          closeBtn.addEventListener("click", () => {
            automationStore.appendWorklog({
              source: "radar",
              session: item.tabName,
              summary: `完成并验收「${item.pageName}」`
            });
            persistAutomationState();
            closeWebPage(item.tabId, item.pageId);
            showToast(`已关闭「${item.pageName}」并记入工作日志`, "success");
            renderAutomationHubContent();
          });
          actions.append(closeBtn);
        }
        row.append(meta, actions);
        elements.autoRadarList.append(row);
      }
    }
  }

  if (elements.autoRulesList) {
    elements.autoRulesList.innerHTML = "";
    for (const rule of automationStore.getRulesSnapshot()) {
      const card = document.createElement("div");
      card.className = "auto-rule-card";
      const info = document.createElement("div");
      info.className = "auto-rule-info";
      const name = document.createElement("div");
      name.className = "auto-rule-name";
      name.textContent = `${rule.name}${rule.mode === "confirm" ? "（带确认护栏）" : ""}`;
      const desc = document.createElement("div");
      desc.className = "auto-rule-desc";
      desc.textContent = rule.description;
      info.append(name, desc);

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = `auto-rule-toggle${rule.enabled ? " is-on" : ""}`;
      toggle.textContent = rule.enabled ? "已开启" : "已关闭";
      toggle.addEventListener("click", () => {
        const next = automationStore.toggleRule(rule.id);
        persistAutomationState();
        updateAutomationRadarUi();
        renderAutomationHubContent();
        showToast(`${rule.name}已${next ? "开启" : "关闭"}`, "success");
      });
      card.append(info, toggle);
      elements.autoRulesList.append(card);
    }
  }

  if (elements.autoWorklogList) {
    elements.autoWorklogList.innerHTML = "";
    const worklog = automationStore.getWorklog();
    const logs = automationStore.getLogs();
    if (!worklog.length && !logs.length) {
      const empty = document.createElement("div");
      empty.className = "auto-empty-state";
      empty.textContent = "暂无记录。完成本周任务、批阅/注入完结、或在雷达中点「已阅并关闭」时，这里会自动沉淀工作进展。";
      elements.autoWorklogList.append(empty);
    } else {
      for (const wl of worklog) {
        const row = document.createElement("div");
        row.className = "auto-log-item";
        const meta = document.createElement("div");
        meta.className = "auto-radar-meta";
        const title = document.createElement("div");
        title.className = "auto-radar-name";
        title.textContent = `✓ ${wl.session ? `[${wl.session}] ` : ""}${wl.summary}`;
        const sub = document.createElement("div");
        sub.className = "auto-radar-sub";
        sub.textContent = `隐形工作日志 · ${formatAutoRelativeTime(wl.timestamp)}`;
        meta.append(title, sub);
        row.append(meta);
        elements.autoWorklogList.append(row);
      }
      for (const lg of logs.slice(0, 30)) {
        const row = document.createElement("div");
        row.className = "auto-log-item";
        const meta = document.createElement("div");
        meta.className = "auto-radar-meta";
        const title = document.createElement("div");
        title.className = "auto-radar-name";
        title.textContent = lg.title;
        const sub = document.createElement("div");
        sub.className = "auto-radar-sub";
        sub.textContent = `${lg.detail || lg.ruleId} · ${formatAutoRelativeTime(lg.timestamp)}`;
        meta.append(title, sub);
        row.append(meta);
        elements.autoWorklogList.append(row);
      }
    }
  }
}

function renderAutomationHubIfOpen() {
  if (elements.automationHubDialog?.open) renderAutomationHubContent();
}

function openAutomationHub(panelKey = "radar") {
  if (!elements.automationHubDialog) return;
  setAutomationHubPanel(panelKey);
  if (!elements.automationHubDialog.open) elements.automationHubDialog.showModal();
}

function copyAutomationWorklog() {
  if (!automationStore || !window.WorkbenchAutomation) return;
  const text = window.WorkbenchAutomation.buildAutomationReportDigest({
    worklog: automationStore.getWorklog(),
    weeklyTasks
  });
  if (!text) {
    showToast("当前还没有已完成的任务或工作日志要点", "error");
    return;
  }
  navigator.clipboard?.writeText(text).then(() => {
    showToast("已复制本周成果要点（合并已完成任务 + 隐形日志），可直接粘贴到周报中心", "success");
  }).catch(() => {
    showToast("复制失败，请手动选中复制", "error");
  });
}

function setupAutomationHubUi() {
  elements.automationRadarBtn?.addEventListener("click", () => openAutomationHub("radar"));
  elements.automationHubClose?.addEventListener("click", () => elements.automationHubDialog?.close());
  elements.automationHubDialog?.addEventListener("click", (event) => {
    if (event.target === elements.automationHubDialog) elements.automationHubDialog.close();
  });
  elements.autoTabRadar?.addEventListener("click", () => setAutomationHubPanel("radar"));
  elements.autoTabDispatch?.addEventListener("click", () => setAutomationHubPanel("dispatch"));
  elements.autoTabRules?.addEventListener("click", () => setAutomationHubPanel("rules"));
  elements.autoTabLog?.addEventListener("click", () => setAutomationHubPanel("log"));
  elements.autoDispatchRunBtn?.addEventListener("click", () => runAutomationBatchDispatch());
  elements.autoCopyWorklogBtn?.addEventListener("click", () => copyAutomationWorklog());
  elements.autoOpenReportBtn?.addEventListener("click", () => {
    elements.automationHubDialog?.close();
    activateTab(WEEKLY_REPORT_ID);
  });
  elements.autoClearLogBtn?.addEventListener("click", () => {
    if (!automationStore) return;
    automationStore.clearWorklog();
    automationStore.clearLogs();
    persistAutomationState();
    updateAutomationRadarUi();
    renderAutomationHubContent();
    showToast("已清空自动化工作日志与动态", "success");
  });
  updateAutomationRadarUi();
  setTimeout(() => checkWeeklyReportAutopilot(), 2500);
}

setupAutomationHubUi();
