// W7 原生工作流 E2E：隔离 userData 的最小真实 UI 合同，回环网关不触发真实模型费用。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');
const ROOT = path.join(__dirname, '..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-e2e-user-'));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-e2e-workspace-'));
fs.writeFileSync(path.join(workspace, 'example.txt'), 'workflow fixture', 'utf8');
const workflowYaml = `name: e2e-flow\ninputs:\n  - name: file_path\n    type: string\n    required: true\nsteps:\n  - id: read\n    tool: read_file\n    args:\n      path: "{{inputs.file_path}}"\n  - id: command\n    tool: execute_command\n    depends_on: [read]\n    args:\n      command: node --version`;
const gatewayState = { requests: [], pauseDelayMs: 700 };
function writeJson(res, payload) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}
function createGateway() {
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/models')) {
      return writeJson(res, ['claude-sonnet-4-6', 'claude-opus-4-6']);
    }
    if (req.method !== 'POST' || !req.url.startsWith('/chat/completions')) {
      res.writeHead(404); res.end('{}'); return;
    }
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      gatewayState.requests.push(body);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const text = messages.map((message) => String(message?.content || '')).join('\n');
      const content = text.includes('任务需求') || text.includes('对话摘要')
        ? JSON.stringify({
            name: '生成草稿',
            description: '回环网关生成的草稿',
            yaml: 'name: generated-flow\ninputs:\n  - name: generated_path\n    type: string\n    required: true\nsteps:\n  - id: read\n    tool: read_file\n    args: {path: "{{inputs.generated_path}}"}',
            explanation: '回环网关生成'
          })
        : '工作流 AI 步骤结果';
      const delay = text.includes('pause') ? gatewayState.pauseDelayMs : 0;
      setTimeout(() => writeJson(res, { choices: [{ message: { role: 'assistant', content } }] }), delay);
    });
  });
}
async function waitFor(fn, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('等待工作流状态超时');
}
async function workflowEvents(page) {
  return page.evaluate(() => Array.isArray(window.__workflowEvents) ? window.__workflowEvents : []);
}
async function clearWorkflowEvents(page) {
  await page.evaluate(() => { window.__workflowEvents = []; });
}
(async () => {
  let app;
  let gateway;
  try {
    gateway = createGateway();
    await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    const gatewayUrl = `http://127.0.0.1:${gateway.address().port}`;
    const launchEnv = {
      ...process.env,
      PERSONAL_WORKBENCH_USER_DATA: userData,
      PERSONAL_WORKBENCH_LLM_API_KEY: 'workflow-e2e-fake',
      PERSONAL_WORKBENCH_LLM_BASE_URL: gatewayUrl
    };
    app = await electron.launch({ executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: ROOT, env: launchEnv });
    const page = await app.firstWindow({ timeout: 30000 }); await page.waitForTimeout(1000);
    let approvalMode = 'allow';
    page.on('dialog', (dialog) => approvalMode === 'allow' ? dialog.accept() : dialog.dismiss());
    await page.evaluate(() => {
      window.__workflowEvents = [];
      window.workbench.onWorkflowEvent((event) => {
        window.__workflowEvents.push(event);
        if (window.__workflowEvents.length > 500) window.__workflowEvents.shift();
      });
    });
    const prefs = await page.evaluate((root) => window.workbench.setWorkbenchPrefs({ agentWorkspaceRoots: [root] }), workspace);
    assert.deepEqual(prefs.agentWorkspaceRoots, [workspace]);
    await page.locator('#nav-workflow').click(); await page.locator('#workflow-view').waitFor({ state: 'visible' });
    await page.locator('#workflow-name').fill('E2E 工作流'); await page.locator('#workflow-yaml').fill('name: broken\nsteps: []'); await page.locator('#workflow-validate').click();
    await waitFor(() => page.evaluate(() => document.querySelector('#workflow-validation')?.textContent.includes('步骤')));
    await page.locator('#workflow-yaml').fill(workflowYaml); await page.locator('#workflow-save').click();
    await waitFor(() => page.evaluate(() => document.querySelector('#workflow-list')?.textContent.includes('E2E 工作流')));
    await waitFor(async () => (await page.locator('#workflow-input-file_path').count()) === 1);
    await page.locator('#workflow-input-file_path').fill(path.join(workspace, 'example.txt'));
    await clearWorkflowEvents(page);
    await page.locator('#workflow-run').click();
    await waitFor(async () => {
      const progress = await page.evaluate(() => window.workbench.workflowProgress());
      return Boolean(progress?.progress?.runId);
    }, 10000);
    await waitFor(async () => (await workflowEvents(page)).some((event) => event.type === 'run-finished' && event.status === 'success'), 30000);
    const firstRunEvents = await workflowEvents(page);
    const firstRun = firstRunEvents.find((event) => event.type === 'run-finished' && event.status === 'success');
    assert.ok(firstRun?.runId);
    assert.ok(firstRunEvents.some((event) => event.type === 'tool-result' && event.stepId === 'read' && event.ok && String(event.outputPreview).includes('workflow fixture')));
    assert.ok(firstRunEvents.some((event) => event.type === 'tool-result' && event.stepId === 'command' && event.ok && String(event.outputPreview).includes('v')));
    const history = await page.evaluate(() => window.workbench.workflowHistory(document.querySelector('.workflow-list-item.active')?.dataset.workflowId || ''));
    assert.equal(history.ok, true);
    await waitFor(() => page.evaluate(() => document.querySelector('#workflow-history')?.textContent.includes('success')).catch(() => false));
    const firstDetails = await page.evaluate((runId) => window.workbench.workflowExecutionDetails(runId), firstRun.runId);
    assert.equal(firstDetails.ok, true);
    assert.deepEqual(firstDetails.run.steps.map((step) => step.status), ['success', 'success']);
    // 跑完必须直接看到每步的实际产出：只显示 success 等于没有结果可看
    // （前科：点击处理器已经把完整 run 拉回来了，却只写了一行「历史 success：<runId>」，
    //  steps[].output 全部丢弃，用户跑完 AI 步骤根本看不到 AI 说了什么）
    await waitFor(() => page.evaluate(() => (document.querySelector('#workflow-run-detail')?.textContent || '').includes('workflow fixture')).catch(() => false), 10000);
    const detailText = await page.evaluate(() => document.querySelector('#workflow-run-detail')?.textContent || '');
    assert.ok(detailText.includes('read'), '运行详情必须列出步骤 id');
    assert.ok(detailText.includes('workflow fixture'), '运行详情必须显示步骤实际输出内容');
    // 展开后必须能收起：只能展开不能关掉的话，长输出会一直占着页面
    // （跑完是自动展开的，所以第一次点击打在同一条 runId 上，语义就是收起）
    await page.locator('.workflow-history-row').first().click();
    await waitFor(() => page.evaluate(() => (document.querySelector('#workflow-run-detail')?.textContent || '') === '').catch(() => false), 10000);
    // 再点一次重新展开（收起不是单向的）
    await page.locator('.workflow-history-row').first().click();
    await waitFor(() => page.evaluate(() => (document.querySelector('#workflow-run-detail')?.textContent || '').includes('workflow fixture')).catch(() => false), 10000);
    approvalMode = 'deny';
    await clearWorkflowEvents(page);
    await page.locator('#workflow-run').click();
    await waitFor(async () => (await workflowEvents(page)).some((event) => event.type === 'approval-request' && event.toolName === 'execute_command'), 10000);
    await waitFor(async () => (await workflowEvents(page)).some((event) => event.type === 'run-finished' && event.status === 'failed'), 20000);
    const deniedEvents = await workflowEvents(page);
    assert.ok(deniedEvents.some((event) => event.type === 'tool-result' && event.stepId === 'command' && event.error === '用户拒绝了该操作'));
    assert.ok(deniedEvents.some((event) => event.type === 'run-finished' && event.status === 'failed' && event.error === '用户拒绝了该操作'));
    approvalMode = 'allow';
    await page.locator('#workflow-schedule-cron').fill('* * * * *'); await page.locator('#workflow-schedule-create').click();
    await waitFor(() => page.evaluate(() => document.querySelector('#workflow-schedules')?.textContent.includes('* * * * *')));
    const pauseYaml = `name: pause-flow
inputs:
  - name: file_path
    type: string
    required: true
steps:
  - id: read
    tool: read_file
    args:
      path: "{{inputs.file_path}}"
  - id: pause_ai
    tool: workflow_ai_prompt
    depends_on: [read]
    args:
      prompt: "pause {{steps.read.output}}"
  - id: command
    tool: execute_command
    depends_on: [pause_ai]
    args:
      command: node --version`;
    await page.locator('#workflow-new').click();
    await page.locator('#workflow-name').fill('暂停流程');
    await page.locator('#workflow-yaml').fill(pauseYaml);
    await page.locator('#workflow-save').click();
    await waitFor(() => page.evaluate(() => document.querySelector('#workflow-list')?.textContent.includes('暂停流程')));
    await waitFor(async () => (await page.locator('#workflow-input-file_path').count()) === 1);
    await page.locator('#workflow-input-file_path').fill(path.join(workspace, 'example.txt'));
    await clearWorkflowEvents(page);
    await page.locator('#workflow-run').click();
    await waitFor(async () => {
      const progress = await page.evaluate(() => window.workbench.workflowProgress());
      return Boolean(progress?.progress?.runId);
    }, 10000);
    await page.locator('#workflow-pause').click();
    await waitFor(async () => (await workflowEvents(page)).some((event) => event.type === 'run-paused'), 30000);
    const pausedProgress = await page.evaluate(() => window.workbench.workflowProgress());
    assert.equal(pausedProgress.ok, true);
    assert.equal(pausedProgress.progress?.status, 'paused');
    await page.locator('#workflow-resume').click();
    await waitFor(async () => (await workflowEvents(page)).some((event) => event.type === 'run-finished' && event.status === 'success'), 30000);
    await page.locator('#workflow-requirement').fill('读取 example.txt 并生成报告');
    await page.locator('#workflow-generate').click();
    await waitFor(() => page.evaluate(() => document.querySelector('#workflow-yaml')?.value.includes('generated-flow')), 20000);
    assert.ok(gatewayState.requests.some((request) => String(request?.model || '') === 'claude-sonnet-4-6' || String(request?.model || '') === 'claude-opus-4-6'));
    assert.ok(fs.existsSync(path.join(userData, 'workflows')));
    assert.ok(fs.existsSync(path.join(userData, 'workflow-runs')));
    const persistedRuns = fs.readdirSync(path.join(userData, 'workflow-runs')).filter((name) => name.endsWith('.json'));
    assert.ok(persistedRuns.includes(`${firstRun.runId}.json`));
    const persistedSchedules = JSON.parse(fs.readFileSync(path.join(userData, 'workflow-schedules.json'), 'utf8'));
    const persistedSchedule = persistedSchedules.schedules.find((item) => item.workflowId === firstRun.workflowId);
    assert.ok(persistedSchedule?.enabled);
    const scheduleLastRunBeforeRestart = persistedSchedule.lastRunAt;
    const historyBeforeRestart = await page.evaluate((workflowId) => window.workbench.workflowHistory(workflowId), firstRun.workflowId);
    assert.equal(historyBeforeRestart.ok, true);
    const historyCountBeforeRestart = historyBeforeRestart.runs.length;
    await app.close();
    app = await electron.launch({ executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: ROOT, env: launchEnv });
    const restored = await app.firstWindow({ timeout: 30000 });
    restored.on('dialog', (dialog) => dialog.accept());
    await restored.locator('#nav-workflow').click();
    await waitFor(() => restored.evaluate(() => document.querySelector('#workflow-list')?.textContent.includes('E2E 工作流')));
    await restored.locator('.workflow-list-item', { hasText: 'E2E 工作流' }).click();
    await waitFor(async () => (await restored.locator('#workflow-yaml').inputValue()).includes('read_file'));
    const restoredHistory = await restored.evaluate((workflowId) => window.workbench.workflowHistory(workflowId), firstRun.workflowId);
    assert.equal(restoredHistory.ok, true);
    assert.ok(restoredHistory.runs.some((run) => run.runId === firstRun.runId && run.status === 'success'));
    await waitFor(() => restored.evaluate(() => document.querySelector('#workflow-schedules')?.textContent.includes('* * * * *')));
    await waitFor(() => restored.evaluate(() => document.querySelector('#workflow-schedules')?.textContent.includes('started')), 75000);
    const restoredSchedules = await restored.evaluate(() => window.workbench.scheduleList());
    assert.equal(restoredSchedules.ok, true);
    const restoredSchedule = restoredSchedules.schedules.find((item) => item.workflowId === firstRun.workflowId);
    assert.ok(restoredSchedule?.lastRunAt);
    assert.notEqual(restoredSchedule.lastRunAt, scheduleLastRunBeforeRestart);
    const historyAfterSchedule = await restored.evaluate((workflowId) => window.workbench.workflowHistory(workflowId), firstRun.workflowId);
    assert.equal(historyAfterSchedule.ok, true);
    assert.ok(historyAfterSchedule.runs.length > historyCountBeforeRestart);
    console.log('PASS workflow create validate execute approval-deny pause-resume history schedule-ai restart persistence');
  } finally { await app?.close().catch(() => {}); await new Promise((resolve) => gateway?.close(resolve)); fs.rmSync(userData, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
