const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const mainSrc = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
const preloadSrc = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
const rendererSrc = fs.readFileSync(path.join(ROOT, "renderer.js"), "utf8");

test("desktop launch is gated by a main-process realpath allowlist", () => {
  assert.match(mainSrc, /function canonicalDesktopAppPath\(candidate\)/);
  assert.match(mainSrc, /function isApprovedDesktopAppPath\(candidate\)/);
  assert.match(mainSrc, /const approvedExePath = isApprovedDesktopAppPath\(exePath\)/);
  assert.match(mainSrc, /spawn\(approvedExePath, \[\],/);
  assert.match(mainSrc, /approveDesktopAppPath\(result\.filePaths\[0\]\)/);
  assert.match(mainSrc, /loadDesktopAppAllowlist\(\);/);
});

test("todo file path is main-owned and validated before read/write", () => {
  assert.match(mainSrc, /delete next\.todoFilePath/);
  assert.match(mainSrc, /function resolveConfiguredTodoFilePath\(\)/);
  assert.match(mainSrc, /resolveConfiguredPathCandidate\(picked\)/);
  assert.match(mainSrc, /const resolved = resolveConfiguredTodoFilePath\(\);/);
});

test("local webviews receive scoped tokens rather than the session token", () => {
  assert.doesNotMatch(preloadSrc, /getSessionToken/);
  assert.doesNotMatch(rendererSrc, /getSessionToken/);
  assert.match(mainSrc, /const localAppAccessTokens = new Map\(\)/);
  assert.match(mainSrc, /LOCAL_APP_ALLOWED_ROUTES/);
  assert.match(mainSrc, /localAppAccessTokens\.set\(token/);
  assert.match(rendererSrc, /getLocalAppToken\(tab\.id\)/);
});

test("cookie HTTP access requires an explicit HTTP(S) URL", () => {
  assert.match(mainSrc, /Cookie URL is required and must use http or https/);
  assert.match(mainSrc, /function getWorkbenchCookies\(details = \{\}, source = null\)/);
  assert.match(mainSrc, /const targetSession = source\?\.cookies \? source : source\?\.session/);
  assert.match(mainSrc, /targetSession\.cookies\.get\(filter\)/);
  assert.doesNotMatch(mainSrc, /workbenchSession\(\)\.cookies\.get\(filter\)/);
  assert.ok(mainSrc.includes('if (!/^https?:\\/\\//i.test(String(filter.url || ""))) return [];'));
});

test("upload injection validates task-folder or main-process approval", () => {
  assert.match(mainSrc, /const approvedUploadPaths = new Map\(\)/);
  assert.match(mainSrc, /function validateUploadPaths\(paths, taskFolder = ""\)/);
  assert.match(mainSrc, /const validated = validateUploadPaths\(paths, request\.taskFolder\)/);
  assert.match(mainSrc, /taskFolder: activeTaskFolder/);
  assert.match(mainSrc, /rememberApprovedUploadPaths\(result\.filePaths\)/);
});

test("completed imports receive a timestamp and purge uses completedAt only", () => {
  assert.match(rendererSrc, /completedAtRaw \|\| new Date\(\)\.toISOString\(\)/);
  assert.match(rendererSrc, /importedCompletedNeedStamp/);
  assert.match(rendererSrc, /return isoWeekKeyFromIsoTimestamp\(task\?\.completedAt\) \|\| ""/);
  assert.doesNotMatch(rendererSrc, /completedOwnershipWeek[\s\S]{0,260}task\?\.updatedAt/);
});

test("report generation filters by period while retaining source orphans", () => {
  assert.match(rendererSrc, /function taskBelongsToReportPeriod\(task, periodKey\)/);
  assert.match(rendererSrc, /weeklyTasks\.filter\(\(task\) => taskBelongsToReportPeriod\(task, report\.periodKey\)\)/);
  assert.match(rendererSrc, /const orphanSourceRows = rows\.filter/);
  assert.match(rendererSrc, /return \[\.\.\.generated, \.\.\.orphanSourceRows, \.\.\.manualRows\]/);
});

test("same-lane task drops preserve running state", () => {
  assert.match(rendererSrc, /function taskStatusForDrop\(task, lane\)/);
  assert.match(rendererSrc, /fromLane !== targetLane && pipelineState\.active/);
  assert.match(rendererSrc, /const nextStatus = taskStatusForDrop\(task, targetLane\)/);
  assert.match(rendererSrc, /const statusChanged = task\.status !== nextStatus/);
});

test("artifact rename/delete and refresh retarget stored paths", () => {
  assert.match(mainSrc, /previousPath: target/);
  assert.match(rendererSrc, /function syncTaskArtifactPathAfterFileAction\(previousPath, nextPath = ""\)/);
  assert.match(rendererSrc, /await syncTaskArtifactPathAfterFileAction\(file\.path, result\.path \|\| ""\)/);
  assert.match(rendererSrc, /await syncTaskArtifactPathAfterFileAction\(file\.path, ""\)/);
  assert.match(rendererSrc, /current\.chatLogPath && !badges\.chat\.ready/);
  assert.match(rendererSrc, /current\.reportPath && !badges\.report\.ready/);
});

test("local server startup failures are observable through IPC and UI", () => {
  assert.match(mainSrc, /updateLocalServerStatus\(\{ running: false, error:/);
  assert.match(mainSrc, /ipcMain\.handle\("local-server:status"/);
  assert.match(preloadSrc, /getLocalServerStatus/);
  assert.match(preloadSrc, /onLocalServerStatus/);
  assert.match(rendererSrc, /handleLocalServerStatus/);
});

test("task path resolution delegates to the shared realpath guard (no string-prefix bypass)", () => {
  assert.match(mainSrc, /const \{ resolveContained \} = require\("\.\/safe-paths"\)/);
  assert.match(mainSrc, /function resolveTaskPath\(candidate\) \{[\s\S]*?return resolveContained\(tasksRoot, candidate\);/);
  assert.match(mainSrc, /function resolveConfiguredPathCandidate\(candidate\) \{[\s\S]*?resolveContained\(null, candidate, \{\s*extensions:\s*\[\s*"\.txt"\s*\]\s*\}\)/);
});

// agent:set-context-window 这条 IPC 边界此前只有 main 端处理器和 renderer 调用，preload 从未暴露桥，
// 导致切换上下文窗口预设静默失效（renderer 抛 TypeError）。补桥时同时为处理器补上 sender 复核，
// 与相邻 agent:resume / agent:list-subagents 等通道保持一致。本测试锁定三端接线与该通道的安全属性：
// 处理器必须复核 sender，preload 只透传 sessionId 与数字窗口大小，不得携带任何凭据参数。
test("agent:set-context-window is bridged on all three ends and re-verifies its sender", () => {
  // main 端：处理器拿 event（而非 _event）并在读写会话前复核 sender，否则直接拒绝
  assert.match(
    mainSrc,
    /ipcMain\.handle\("agent:set-context-window", \(event, sessionId, windowSize\) => \{\s*if \(!isMainRendererEvent\(event\)\) return \{ ok: false, error: "请求来源不可信" \};/
  );
  // preload 端：桥存在，且参数表只有 sessionId 与 windowSize 两项，不夹带 token/key/cookie
  const bridge = preloadSrc.match(/^\s*agentSetContextWindow:.*$/m);
  assert.ok(bridge, "preload 必须暴露 agentSetContextWindow 桥");
  assert.match(
    bridge[0],
    /agentSetContextWindow: \(sessionId, windowSize\) => ipcRenderer\.invoke\("agent:set-context-window", sessionId, windowSize\),/
  );
  assert.doesNotMatch(bridge[0], /token|key|secret|cookie|credential/i);
  // renderer 端：调用点存在，且窗口大小先经预设白名单收窄再过桥
  assert.match(rendererSrc, /window\.workbench\.agentSetContextWindow\(sessionId, size\)/);
  assert.match(rendererSrc, /\[128000, 256000, 512000, 1000000\]\.includes\(size\)/);
});
