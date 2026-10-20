const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkflowService } = require('../agent-workflow-service');
const { createWorkflowManager } = require('../agent-workflow-manager');
const { createWorkflowScheduler } = require('../agent-workflow-scheduler');

test('产品合同：服务模块和主进程/预加载包含工作流接入点', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(main, /createWorkflowService/); assert.match(main, /workflow:list/); assert.match(main, /workflow:event/);
  assert.match(preload, /workflowRun/); assert.match(preload, /onWorkflowEvent/);
});
test('产品合同：工作流数据目录不使用 SQLite/execSync/独立页面', () => {
  const service = fs.readFileSync(path.join(__dirname, '..', 'agent-workflow-service.js'), 'utf8');
  const scheduler = fs.readFileSync(path.join(__dirname, '..', 'agent-workflow-scheduler.js'), 'utf8');
  assert.doesNotMatch(`${service}\n${scheduler}`, /sqlite|execSync|workflow-panel\.html/i);
});
test('产品合同：调度持久化文件与 manager 共存于 userData', (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'workflow-contract-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manager = createWorkflowManager({ baseDir: dir });
  const created = manager.createWorkflow('合同', 'name: contract\nsteps:\n  - id: a\n    tool: read_file\n    args: {path: a.txt}');
  const scheduler = createWorkflowScheduler({ baseDir: dir });
  const result = scheduler.create({ workflowId: created.workflow.id, cron: '0 9 * * 1-5' });
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'workflow-schedules.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'workflows', `${created.workflow.id}.json`)), true);
});
