const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");

const mainSource = fs.readFileSync(require.resolve("../main.js"), "utf8");
const preloadSource = fs.readFileSync(require.resolve("../preload.js"), "utf8");

test("main 接入受控子代理 manager、profile 和审批来源", () => {
  assert.match(mainSource, /createSubagentManager/);
  assert.match(mainSource, /getSubagentManager/);
  assert.match(mainSource, /source:\s*["']subagent["']/);
  assert.match(mainSource, /parentRunId/);
  assert.match(mainSource, /childRunId/);
  assert.match(mainSource, /rememberDir/);
});

test("取消和退出路径都必须调用子代理级联收口", () => {
  assert.match(mainSource, /cancelChildren\(clean\)/);
  assert.match(mainSource, /subagentManagerInstance\?\.shutdown/);
});

test("子代理 IPC 只通过显式 preload 白名单暴露", () => {
  for (const name of ["agentListSubagents", "agentGetSubagent", "agentCancelSubagent", "agentListSubagentProfiles"]) {
    assert.match(preloadSource, new RegExp(`${name}:`));
  }
  assert.doesNotMatch(preloadSource, /invoke\(\s*channel\s*,/);
});

test("Agent 运维 API 通过主进程白名单暴露", () => {
  for (const name of ["agentSearch", "agentGetDiagnostics", "agentExportTimeline", "agentGetBudget", "agentListBudgets"]) {
    assert.match(preloadSource, new RegExp(`${name}:`));
  }
  assert.match(mainSource, /createAgentAuditLog/);
  assert.match(mainSource, /createAgentSearch/);
  assert.match(mainSource, /agent:search/);
  assert.match(mainSource, /agent:get-diagnostics/);
  assert.match(mainSource, /agent:export-timeline/);
  assert.match(mainSource, /agent:get-budget/);
});

// 文件改动必须可撤销到界面：executor 里有快照与 revert，但没有 IPC / preload / UI 入口时，
// 用户仍然无法在 Agent 写坏文件后回退（本仓大量文件未被 git 跟踪，git 救不回来）。
test("文件改动撤销必须贯通主进程、preload 与界面", () => {
  assert.match(mainSource, /listFileChanges\(\)/, "主进程必须暴露改动列表");
  assert.match(mainSource, /revertFileChange\(/, "主进程必须调用 revertFileChange");
  for (const channel of ["agent:list-file-changes", "agent:revert-file-change"]) {
    const index = mainSource.indexOf(`ipcMain.handle(\"${channel}\"`);
    assert.ok(index >= 0, `必须注册 ${channel} 通道`);
    assert.match(mainSource.slice(index, index + 700), /isMainRendererEvent\(event\)/, `${channel} 必须复核主 renderer sender`);
  }
  assert.match(preloadSource, /agentListFileChanges:/, "preload 必须白名单暴露改动列表");
  assert.match(preloadSource, /agentRevertFileChange:/, "preload 必须白名单暴露撤销");
  const rendererSource = fs.readFileSync(require.resolve("../renderer.js"), "utf8");
  assert.match(rendererSource, /agentRevertFileChange/, "renderer 必须提供撤销入口");
});

// 续跑必须贯通到界面：runtime 有 resumeChat 但没有 IPC / preload / UI 入口时，
// 用户在 run-error 之后依然只能从零重开，已完成的 30+ 次工具调用照样作废。
// 这条钉住三层贯通 + 模型由主进程会话决定（续跑没有新输入，不接受 renderer 传模型）。
test("失败续跑必须贯通主进程、preload 与界面", () => {
  assert.match(mainSource, /resumeChat\(/, "主进程必须调用 runtime.resumeChat");
  const index = mainSource.indexOf('ipcMain.handle("agent:resume"');
  assert.ok(index >= 0, "必须注册 agent:resume 通道");
  assert.match(mainSource.slice(index, index + 700), /isMainRendererEvent\(event\)/, "该通道必须复核主 renderer sender");
  assert.doesNotMatch(mainSource.slice(index, index + 700), /payload\?\.model|payload\.model/, "续跑的模型必须取会话落库值，不得由 renderer 指定");
  assert.match(preloadSource, /agentResume:/, "preload 必须显式白名单暴露");
  const rendererSource = fs.readFileSync(require.resolve("../renderer.js"), "utf8");
  assert.match(rendererSource, /agentResume/, "renderer 必须提供续跑入口");
});

// 按天归集的用量必须真正到达界面：budget manager 里有 listDaily 但没有 IPC、
// 没有 preload 白名单、renderer 也不渲染，等于"今天花了多少"这个问题仍然无法回答。
// 这条同时把 sender 复核与渲染落点一起钉住，任一环缺失即转红。
test("按天归集的预算用量必须贯通主进程、preload 与界面", () => {
  assert.match(mainSource, /listDaily\(\)/, "主进程必须调用 budget manager 的 listDaily");
  const index = mainSource.indexOf('ipcMain.handle("agent:list-daily-budgets"');
  assert.ok(index >= 0, "必须注册 agent:list-daily-budgets 通道");
  assert.match(mainSource.slice(index, index + 700), /isMainRendererEvent\(event\)/, "该通道必须复核主 renderer sender");
  assert.match(preloadSource, /agentListDailyBudgets:/, "preload 必须显式白名单暴露");
  const rendererSource = fs.readFileSync(require.resolve("../renderer.js"), "utf8");
  assert.match(rendererSource, /agentListDailyBudgets/, "renderer 必须读取按天用量");
  assert.match(rendererSource, /dailyBudgets/, "renderer 必须把按天用量存入状态并渲染");
});

test("主 Agent runtime 使用 registry 定义并将外部 provider 交给 registry 执行", () => {
  assert.match(mainSource, /createToolRegistry/);
  assert.match(mainSource, /getAgentToolRegistry/);
  assert.match(mainSource, /getAgentToolRegistry\(\)\.getDefinitions/);
  assert.match(mainSource, /getAgentToolRegistry\(\)\.execute/);
});

test("Agent 运维 IPC 重新校验主 renderer sender", () => {
  for (const channel of ["agent:search", "agent:get-diagnostics", "agent:export-timeline", "agent:get-budget", "agent:list-budgets"]) {
    const index = mainSource.indexOf(`ipcMain.handle(\"${channel}\"`);
    assert.ok(index >= 0, `missing ${channel}`);
    assert.match(mainSource.slice(index, index + 700), /isMainRendererEvent\(event\)/);
  }
});

const mcpSource = fs.readFileSync(require.resolve("../agent-mcp-client.js"), "utf8");

test("Agent provider 只从主进程 manifest 受控发现，renderer 不可提交命令", () => {
  assert.match(mainSource, /agent-tool-registry[\\"']\s*,\s*[\\"']manifest\.json/);
  assert.match(mainSource, /registerMcpManifest/);
  assert.match(mcpSource, /shell:\s*false/);
  assert.match(preloadSource, /agentListProviders:/);
  assert.doesNotMatch(preloadSource, /agentRegisterProvider:/);
});

const rendererSource = fs.readFileSync(require.resolve("../renderer.js"), "utf8");

test("子代理终态事件不能清理父 Agent 聊天运行状态", () => {
  const handlerSource = rendererSource.slice(rendererSource.indexOf("function handleAgentEvent"));
  const childGuardIndex = handlerSource.indexOf("if (event.childRunId)");
  const terminalIndex = handlerSource.indexOf('event.type === "run-finished"');
  assert.ok(childGuardIndex >= 0, "missing child event guard");
  assert.ok(terminalIndex > childGuardIndex, "child event guard must run before chat terminal handlers");
  assert.match(handlerSource.slice(childGuardIndex, terminalIndex), /updateAgentSubagentEvent\(event\);/);
  assert.match(handlerSource.slice(childGuardIndex, terminalIndex), /return;/);
  assert.match(rendererSource, /function renderAgentMarkdown\(text\)\s*\{/);
});

const path = require("node:path");

// Phase C/D 的新模块与新测试必须进入默认检查和回归套件，否则全量回归看不到它们。
test("Phase C/D 模块与测试已登记进 check / test / test:e2e", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  const modules = [
    "agent-subagent-profile.js",
    "agent-subagent-manager.js",
    "agent-tool-registry.js",
    "agent-mcp-client.js",
    "agent-budget-manager.js",
    "agent-retry-policy.js",
    "agent-audit-log.js",
    "agent-search.js"
  ];
  for (const moduleName of modules) {
    assert.ok(pkg.scripts.check.includes(`node --check ${moduleName}`), `check 缺少 ${moduleName}`);
  }
  const unitTests = [
    "tests/agent-subagent-profile.test.js",
    "tests/agent-subagent-manager.test.js",
    "tests/agent-subagent-contract.test.js",
    "tests/agent-runtime-subagent-contract.test.js",
    "tests/agent-tool-registry.test.js",
    "tests/agent-mcp-client.test.js",
    "tests/agent-budget-retry.test.js",
    "tests/agent-ops.test.js"
  ];
  for (const testFile of unitTests) {
    assert.ok(pkg.scripts.test.includes(testFile), `test 缺少 ${testFile}`);
  }
  for (const e2eFile of ["tests/agent-subagent.e2e.js", "tests/agent-tool-ecosystem.e2e.js"]) {
    assert.ok(pkg.scripts["test:e2e"].includes(e2eFile), `test:e2e 缺少 ${e2eFile}`);
  }
});

// 运维 E2E 单独成项：脚本已经引用它，文件必须真实存在并进入默认 E2E 回归。
test("Agent 运维 E2E 已存在并登记进 test:e2e", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.ok(pkg.scripts["test:e2e"].includes("tests/agent-ops.e2e.js"), "test:e2e 缺少 tests/agent-ops.e2e.js");
  // 独立脚本引用的 E2E 文件必须真实存在，否则脚本必然失败。
  for (const script of ["test:subagent:e2e", "test:agent:ops:e2e"]) {
    for (const match of pkg.scripts[script].matchAll(/tests\/[\w.-]+\.e2e\.js/g)) {
      assert.ok(fs.existsSync(path.join(__dirname, "..", match[0])), `${script} 引用了不存在的 ${match[0]}`);
    }
  }
});

// 运维面板必须把已接通的 agent:search 暴露成可用的搜索界面，而不是只留 IPC。
test("运维面板接入会话/Skill/子代理搜索 UI", () => {
  const panelSource = rendererSource.slice(
    rendererSource.indexOf("function renderAgentOpsPanel"),
    rendererSource.indexOf("function toggleAgentOpsPanel")
  );
  assert.ok(panelSource.length > 0, "missing renderAgentOpsPanel");
  // 搜索输入与结果区必须渲染出来，且结果文本经过转义。
  assert.match(panelSource, /data-agent-search-input/);
  assert.match(panelSource, /data-agent-search-results/);
  assert.match(panelSource, /escapeHtml\(/);
  // 搜索动作必须走 preload 白名单方法，并由面板事件绑定触发。
  const bindSource = rendererSource.slice(
    rendererSource.indexOf("function initAgentOpsPanel"),
    rendererSource.indexOf("initAgentOpsPanel();")
  );
  assert.match(bindSource, /data-agent-search-submit/);
  assert.match(rendererSource, /window\.workbench\.agentSearch/);
  // 搜索结果必须区分 kind，便于用户辨认来源。
  assert.match(rendererSource, /agentSearchResults/);
});

// D5 真实场景驱动必须按 runtime 真实发出的终态事件名等待，否则 run-error 结束会被当成「仍在运行」而空转超时。
// 注释里把三个事件名都念一遍也能让 includes 通过，所以必须先剥掉注释再匹配：
// 真正要约束的是驱动代码里那个等待用的事件名数组，不是文档说明。
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("真实场景驱动等待的终态事件名与 runtime 实际发出的一致", () => {
  const runtimeSource = fs.readFileSync(require.resolve("../agent-runtime.js"), "utf8");
  const emitted = new Set(
    [...runtimeSource.matchAll(/type:\s*"(run-(?:finished|error|cancelled|failed))"/g)].map((match) => match[1])
  );
  assert.ok(emitted.size >= 3, `runtime 终态事件应至少 3 种，实际 ${[...emitted].join(", ")}`);
  const rawDriverSource = fs.readFileSync(require.resolve("./agent-d5-real-scenario.js"), "utf8");
  const driverSource = stripComments(rawDriverSource);
  // 等待用的终态事件名必须出现在可执行代码里（当前是 TERMINAL_RUN_EVENTS 数组）。
  const terminalArray = driverSource.match(/TERMINAL_RUN_EVENTS\s*=\s*\[([^\]]*)\]/);
  assert.ok(terminalArray, "D5 驱动必须用显式数组声明等待的终态事件名");
  for (const type of emitted) {
    assert.ok(terminalArray[1].includes(`"${type}"`), `TERMINAL_RUN_EVENTS 未含 runtime 终态事件 ${type}`);
  }
  // 反向约束：不得等待 runtime 从不发出的事件名，避免再次出现「永远等不到」的空转。
  for (const match of driverSource.matchAll(/"(run-[a-z-]+)"/g)) {
    const type = match[1];
    if (!/^run-(finished|error|cancelled|started|usage|paused)$/.test(type)) {
      assert.fail(`D5 驱动等待了 runtime 不发出的事件名 ${type}`);
    }
  }
});

// 真实付费场景失败时必须留下事件快照，否则每次排查都要重新付费重跑。
test("真实场景驱动在失败路径也会落盘事件快照", () => {
  const driverSource = fs.readFileSync(require.resolve("./agent-d5-real-scenario.js"), "utf8");
  const dumpIndex = driverSource.indexOf("function dumpEvents");
  assert.ok(dumpIndex >= 0, "缺少 dumpEvents 事件快照函数");
  // 只认主流程那个 finally：取最后一个 finally 到其配对右括号之间的代码，
  // 否则「任意位置有 finally + 后文任意位置有 dumpEvents(」就能蒙过去。
  const code = stripComments(driverSource);
  const finallyIndex = code.lastIndexOf("} finally {");
  assert.ok(finallyIndex >= 0, "缺少 finally 收尾块");
  let depth = 0;
  let end = -1;
  for (let i = code.indexOf("{", finallyIndex + 1); i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > finallyIndex, "finally 块括号不配对");
  assert.match(code.slice(finallyIndex, end), /dumpEvents\(/, "finally 块内部必须落盘事件快照");
});

// D5 实测缺陷：delegate_task 在 main 的 execute 中于审计 append 之前就 return，
// 子代理 runtime 的 execute 也完全没有审计/预算调用，导致委派与子代理工具调用在
// agent-audit/events.jsonl 中无痕，违反「child summary / tool calls 可追溯」要求。
test("delegate_task 与子代理工具调用必须进入审计日志", () => {
  const executeIndex = mainSource.indexOf("execute: async ({ name, args, signal }, context = {})");
  assert.ok(executeIndex >= 0, "missing chat tooling execute");
  const delegateIndex = mainSource.indexOf('if (name === "delegate_task") {', executeIndex);
  assert.ok(delegateIndex >= 0, "missing delegate_task branch");
  const delegateBranch = mainSource.slice(delegateIndex, mainSource.indexOf("const registryTool", delegateIndex));
  assert.match(delegateBranch, /getAgentAuditLog\(\)\.append/, "delegate_task 分支必须写审计日志");

  // 子代理 runtime 的工具执行同样必须留痕，否则子代理做过什么完全不可追溯。
  // 注意：这里按花括号配对取整个 execute 函数体，不用固定字符窗口 ——
  // 固定窗口会在分支长出几十个字符后把断言目标挤出去，用例就为了错误的原因转绿。
  const childExecuteIndex = mainSource.indexOf("if (name === \"delegate_task\") return { ok: false, error: \"子代理不能继续委派子代理\" };");
  assert.ok(childExecuteIndex >= 0, "missing child tooling execute");
  let childDepth = 1;
  let childEnd = -1;
  for (let i = childExecuteIndex; i < mainSource.length; i += 1) {
    if (mainSource[i] === "{") childDepth += 1;
    else if (mainSource[i] === "}") {
      childDepth -= 1;
      if (childDepth === 0) { childEnd = i; break; }
    }
  }
  assert.ok(childEnd > childExecuteIndex, "子代理 execute 函数体括号不配对");
  const childBranch = mainSource.slice(childExecuteIndex, childEnd);
  assert.match(childBranch, /getAgentAuditLog\(\)\.append/, "子代理工具执行必须写审计日志");
  // 审计 append 的入参里必须带 source: "subagent"，不能靠分支内别处（如审批载荷）
  // 出现同样的字面量就算过。
  const appendIndex = childBranch.indexOf("getAgentAuditLog().append({");
  const appendArgs = childBranch.slice(appendIndex, childBranch.indexOf("});", appendIndex));
  assert.match(appendArgs, /source:\s*["']subagent["']/, "子代理审计记录必须标注 source 为 subagent");
  assert.match(appendArgs, /runId:\s*childRunId,/, "子代理审计行的 runId 必须取解析后的 childRunId，不能为空");
  assert.match(appendArgs, /^\s*childRunId,\s*$/m, "子代理审计行必须带 childRunId");
});

// 独立评审发现：delegate_task 的三条 return 路径都写了审计，但 `await manager.wait(...)`
// 本身不在 try 里 —— 子代理已创建却因 wait 抛错而被放弃时，运维侧没有任何留痕。
// 当前 manager 的 wait 只 resolve 不 reject，所以这是潜在而非已发生的漏洞；
// 但 signal 中断等未来改动会让它变成真实漏洞，必须补齐。
test("delegate_task 等待子代理期间抛错也必须留下审计痕迹", () => {
  const executeIndex = mainSource.indexOf("execute: async ({ name, args, signal }, context = {})");
  const delegateIndex = mainSource.indexOf('if (name === "delegate_task") {', executeIndex);
  const delegateBranch = mainSource.slice(delegateIndex, mainSource.indexOf("const registryTool", delegateIndex));
  const waitIndex = delegateBranch.indexOf("getSubagentManager().wait(created.childRunId");
  assert.ok(waitIndex >= 0, "缺少等待子代理的调用");
  // 等待调用必须被 try 包住，且其 catch 里要写审计后再抛出。
  const beforeWait = delegateBranch.slice(0, waitIndex);
  const lastTry = beforeWait.lastIndexOf("try {");
  const lastCatchBeforeWait = beforeWait.lastIndexOf("} catch");
  assert.ok(lastTry > lastCatchBeforeWait, "等待子代理的调用必须处于 try 块内");
  const afterWait = delegateBranch.slice(waitIndex);
  const catchIndex = afterWait.indexOf("} catch");
  assert.ok(catchIndex >= 0, "等待子代理必须有 catch 分支");
  const catchBody = afterWait.slice(catchIndex, afterWait.indexOf("}", afterWait.indexOf("{", catchIndex + 7)) + 1);
  assert.match(catchBody, /auditDelegate\(/, "等待抛错时必须先写审计再抛出");
});

// 独立评审发现的字段名错配：execute 侧按 childRunId 取子 run 标识，
// 而 manager 只在 createRuntime 上下文里给了 runId，导致所有子代理留痕 runId 为空。
// 这是跨文件契约，必须两端一起断言，否则任一侧改名都不会被发现。
test("manager 提供的 runtime 上下文字段名必须覆盖 execute 侧实际读取的子 run 标识", () => {
  const managerSource = fs.readFileSync(require.resolve("../agent-subagent-manager.js"), "utf8");
  const createIndex = managerSource.indexOf("createRuntime({");
  assert.ok(createIndex >= 0, "manager 必须通过 createRuntime 建子 runtime");
  const createArgs = managerSource.slice(createIndex, managerSource.indexOf("});", createIndex));
  assert.match(createArgs, /childRunId:\s*record\.childRunId/, "createRuntime 上下文必须显式给出 childRunId");
  assert.match(createArgs, /sessionId:\s*record\.childSessionId/, "createRuntime 上下文必须显式给出 child sessionId");
});
