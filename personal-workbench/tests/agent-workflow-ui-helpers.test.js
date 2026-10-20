const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  collectWorkflowInputs,
  isLatestWorkflowRequest,
  isCurrentWorkflowRunEvent,
  isWorkflowDraftSaved,
  getWorkflowNameEditorState
} = require('../agent-workflow-ui-helpers');

test('工作流 helper 可与其他页面 helper 在同一脚本上下文加载', () => {
  const context = vm.createContext({ window: {} });
  for (const fileName of ['agent-tool-display-helpers.js', 'agent-workflow-ui-helpers.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', fileName), 'utf8');
    assert.doesNotThrow(() => vm.runInContext(source, context, { filename: fileName }));
  }
  assert.equal(typeof context.window.WorkflowUiHelpers, 'object');
  assert.equal(typeof context.window.WorkflowUiHelpers.isCurrentWorkflowRunEvent, 'function');
});

test('工作流输入收集保留 boolean 默认值并解析复杂类型', () => {
  const result = collectWorkflowInputs([
    { name: 'enabled', type: 'boolean', checked: true, required: false },
    { name: 'count', type: 'number', value: '3', required: true },
    { name: 'paths', type: 'array', value: '["a.txt"]', required: true },
    { name: 'options', type: 'object', value: '{"mode":"fast"}', required: false }
  ]);

  assert.deepEqual(result, {
    ok: true,
    inputs: {
      enabled: true,
      count: 3,
      paths: ['a.txt'],
      options: { mode: 'fast' }
    }
  });
});

test('工作流输入收集拒绝缺失的必填 number，而不是静默转换为 0', () => {
  const result = collectWorkflowInputs([
    { name: 'count', type: 'number', value: '', required: true }
  ]);

  assert.deepEqual(result, { ok: false, error: '缺少必填输入：count' });
});

test('工作流输入收集跳过空的可选 number', () => {
  const result = collectWorkflowInputs([
    { name: 'count', type: 'number', value: '', required: false }
  ]);

  assert.deepEqual(result, { ok: true, inputs: {} });
});

test('工作流异步响应只接受最新请求', () => {
  assert.equal(isLatestWorkflowRequest(7, 7), true);
  assert.equal(isLatestWorkflowRequest(6, 7), false);
});

test('工作流完成事件必须匹配当前 workflow 和 tracked run', () => {
  const state = { workflowId: 'wf-a', runId: 'run-a' };
  assert.equal(isCurrentWorkflowRunEvent({ workflowId: 'wf-a', runId: 'run-a' }, state), true);
  assert.equal(isCurrentWorkflowRunEvent({ workflowId: 'wf-b', runId: 'run-a' }, state), false);
  assert.equal(isCurrentWorkflowRunEvent({ workflowId: 'wf-a', runId: 'run-b' }, state), false);
  assert.equal(isCurrentWorkflowRunEvent({ workflowId: 'wf-a', runId: '' }, state), false);
});

test('工作流运行和调度前可判断 YAML 是否已保存', () => {
  assert.equal(isWorkflowDraftSaved('name: flow', 'name: flow'), true);
  assert.equal(isWorkflowDraftSaved('name: flow\n', 'name: flow'), false);
  assert.equal(isWorkflowDraftSaved('name: flow', ''), false);
});

test('名称编辑器始终可编辑：新建可填，已保存可改名', () => {
  assert.deepEqual(getWorkflowNameEditorState(null), {
    readOnly: false,
    title: ''
  });
  // 已保存的工作流也必须能改名：改名只换 name，id/slug 不变，运行历史与调度不会断
  assert.deepEqual(getWorkflowNameEditorState({ id: 'wf-1' }), {
    readOnly: false,
    title: '可直接修改名称，保存后生效'
  });
});
