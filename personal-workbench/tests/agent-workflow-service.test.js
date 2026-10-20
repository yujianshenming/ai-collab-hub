const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkflowManager } = require('../agent-workflow-manager');
let moduleUnderTest = {};
try { moduleUnderTest = require('../agent-workflow-service'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const { createWorkflowService } = moduleUnderTest;
const yaml = 'name: example\nsteps:\n  - id: read\n    tool: read_file\n    args: {path: example.txt}';
function fixture(t, extra = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-service-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const events = [];
  const deps = { baseDir, tooling: { needsApproval: () => false, execute: async () => ({ ok: true, output: '真实结果' }) },
    client: { chatCompletion: async () => ({ ok: true, content: '模型结果' }) }, getModel: () => 'test-model', isModelAllowed: (model) => model === 'test-model', emit: (event) => events.push(event), ...extra };
  const service = createWorkflowService(deps);
  return { service, deps, events, baseDir };
}
test('服务公开可用', () => assert.equal(typeof createWorkflowService, 'function'));
test('运行立即返回 ID，并持久化版本/inputs/步骤/最终结果', async (t) => {
  const { service, events } = fixture(t);
  const workflow = service.create({ name: '示例', yaml }).workflow;
  const started = service.run({ workflowId: workflow.id });
  assert.equal(started.ok, true); assert.ok(started.runId);
  await service.waitForIdle();
  const details = service.executionDetails(started.runId).run;
  assert.equal(details.status, 'success'); assert.equal(details.workflowVersion, 1);
  assert.equal(details.steps[0].output, '真实结果');
  assert.equal(events.at(-1).type, 'run-finished');
  assert.equal(service.history(workflow.id).runs.length, 1);
});
test('缺必填/类型错误/未知模型/无效定义不执行', (t) => {
  const { service } = fixture(t);
  assert.equal(service.create({ yaml: 'invalid' }).ok, false);
  const required = service.create({ name: '输入', yaml: yaml.replace('steps:', 'inputs:\n  - name: count\n    type: number\n    required: true\nsteps:') }).workflow;
  assert.equal(service.run({ workflowId: required.id }).ok, false);
  assert.equal(service.run({ workflowId: required.id, inputs: { count: '错误' } }).ok, false);
  assert.equal(service.run({ workflowId: required.id, inputs: { count: 1 }, model: 'unknown' }).ok, false);
});
test('单 run 并发拒绝，控制必须匹配 runId，活动工作流禁止删除', async (t) => {
  let release;
  const { service } = fixture(t, { tooling: { needsApproval: () => false, execute: () => new Promise((resolve) => { release = resolve; }) } });
  const workflow = service.create({ name: '示例', yaml }).workflow;
  const first = service.run({ workflowId: workflow.id });
  assert.equal(service.run({ workflowId: workflow.id }).busy, true);
  assert.equal(service.pause('wrong').ok, false); assert.equal(service.delete(workflow.id).ok, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.cancel(first.runId).ok, true);
  release?.({ ok: true, output: '取消后不执行' });
  await service.waitForIdle();
  assert.equal(service.executionDetails(first.runId).run.status, 'cancelled');
});
test('重启将遗留运行标中断，不续跑', (t) => {
  const { deps, baseDir } = fixture(t);
  const manager = createWorkflowManager({ baseDir });
  const workflow = manager.createWorkflow('示例', yaml).workflow;
  manager.recordRun({ workflowId: workflow.id, runId: 'deadbeef12345678', status: 'running', startedAt: new Date().toISOString() });
  const restored = createWorkflowService(deps);
  const run = restored.executionDetails('deadbeef12345678').run;
  assert.equal(run.status, 'cancelled'); assert.match(run.error, /重启/);
  assert.equal(restored.progress().progress, null);
});
test('审批拒绝无执行，取消清理审批来源', async (t) => {
  let executed = 0; const cleaned = [];
  const { service } = fixture(t, { tooling: { needsApproval: () => true, execute: async () => { executed++; return { ok: true }; } },
    approval: { requestApproval: async () => ({ allow: false }) }, clearApprovals: (id) => cleaned.push(id) });
  const workflow = service.create({ name: '示例', yaml }).workflow;
  const run = service.run({ workflowId: workflow.id }); await service.waitForIdle();
  assert.equal(executed, 0); assert.equal(service.executionDetails(run.runId).run.status, 'failed');
  assert.deepEqual(cleaned, [run.runId]);
});
test('AI 步骤接选定模型和可取消 signal', async (t) => {
  let request;
  const { service } = fixture(t, { client: { chatCompletion: async (payload) => { request = payload; return { ok: true, content: 'AI结果' }; } } });
  const workflow = service.create({ name: 'AI', yaml: 'name: ai\nsteps:\n  - id: analyse\n    tool: workflow_ai_prompt\n    args: {prompt: 请分析}' }).workflow;
  const run = service.run({ workflowId: workflow.id }); await service.waitForIdle();
  assert.equal(request.model, 'test-model'); assert.ok(request.signal instanceof AbortSignal);
  assert.equal(service.executionDetails(run.runId).run.steps[0].output, 'AI结果');
});
test('删除工作流清理调度；调度复用运行和历史', async (t) => {
  let time = new Date(2026, 9, 13, 8, 0).getTime();
  const { service } = fixture(t, { now: () => time });
  const workflow = service.create({ name: '示例', yaml }).workflow;
  assert.equal(service.scheduleCreate({ workflowId: workflow.id, cron: '* * * * *' }).ok, true);
  assert.equal(service.scheduleCreate({ workflowId: 'missing', cron: '* * * * *' }).ok, false);
  time += 60000; await service.scheduler.tick(); await service.waitForIdle();
  assert.equal(service.history(workflow.id).runs[0].status, 'success');
  assert.equal(service.delete(workflow.id).ok, true); assert.equal(service.scheduleList().schedules.length, 0);
});
test('AI 生成只返回草稿，不保存/执行', async (t) => {
  const { service } = fixture(t, { client: { chatCompletion: async () => ({ ok: true, content: JSON.stringify({ name: 'example', description: '', yaml, explanation: '解释' }) }) } });
  const result = await service.generate({ requirement: '读取文件' });
  assert.equal(result.ok, true); assert.equal(result.yaml, yaml); assert.equal(service.list().workflows.length, 0);
});
