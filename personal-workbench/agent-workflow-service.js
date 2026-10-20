// 产品编排：定义/版本、运行快照、调度与 AI 共用同一执行入口。
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseWorkflowYaml } = require('./agent-workflow-definition');
const { createWorkflowManager } = require('./agent-workflow-manager');
const { createWorkflowExecutor } = require('./agent-workflow-executor');
const { createWorkflowGenerator } = require('./agent-workflow-generator');
const { createWorkflowScheduler } = require('./agent-workflow-scheduler');

function createWorkflowService({ baseDir, tooling, approval, client, getModel, isModelAllowed, emit = () => {}, clearApprovals = () => {}, now = Date.now } = {}) {
  const manager = createWorkflowManager({ baseDir });
  let active = null; let runningPromise = Promise.resolve(); let stopping = false;
  const generationControllers = new Set();
  const events = [];
  function publish(event) {
    events.push(event); if (events.length > 300) events.shift();
    try { emit(event); } catch { /* 渲染窗口关闭不改变执行结果。 */ }
  }
  function resolveModel(value) {
    const model = value || getModel();
    return typeof model === 'string' && isModelAllowed(model) ? { ok: true, model } : { ok: false, error: '未注册的模型，已拒绝请求' };
  }
  function inputsFor(definition, raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'inputs 必须是对象' };
    let text;
    try { text = JSON.stringify(raw); } catch { return { ok: false, error: 'inputs 无法序列化' }; }
    if (text.length > 64000) return { ok: false, error: 'inputs 超过大小上限' };
    const inputs = {};
    for (const input of definition.inputs || []) {
      const value = Object.hasOwn(raw, input.name) ? raw[input.name] : input.default;
      if (value === undefined) { if (input.required) return { ok: false, error: `缺少必填输入：${input.name}` }; continue; }
      const matches = input.type === 'array' ? Array.isArray(value) : input.type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : typeof value === input.type;
      if (!matches || (input.type === 'number' && !Number.isFinite(value))) return { ok: false, error: `输入 ${input.name} 类型应为 ${input.type}` };
      Object.defineProperty(inputs, input.name, { value: JSON.parse(JSON.stringify(value)), enumerable: true });
    }
    return { ok: true, inputs };
  }
  const executor = createWorkflowExecutor({ tooling, approval, now,
    aiPrompt: async ({ prompt, signal }) => {
      const result = await client.chatCompletion({ model: active.model, messages: [{ role: 'user', content: prompt }], maxTokens: 4096, signal });
      return result?.ok ? { ok: true, output: result.content } : { ok: false, error: result?.error || '模型请求失败' };
    },
    emit: (event) => {
      if (event.type === 'run-finished') return; // 历史落盘之后才宣布完成。
      if (active && event.type === 'run-paused') active.status = 'paused';
      if (active && event.type === 'run-resumed') active.status = 'running';
      publish(event);
    }
  });
  function run(payload = {}) {
    if (stopping) return { ok: false, error: '应用正在退出' };
    if (active) return { ok: false, busy: true, error: '已有工作流在运行中' };
    // 先补上被延后的重启恢复，再创建新运行：这样扫描永远发生在本次运行写盘之前
    recoverInterruptedRuns();
    const workflow = manager.getWorkflow(payload.workflowId);
    if (!workflow) return { ok: false, error: '工作流不存在' };
    const parsed = parseWorkflowYaml(workflow.yaml);
    if (!parsed.ok) return parsed;
    const checked = inputsFor(parsed.definition, payload.inputs);
    if (!checked.ok) return checked;
    const selected = resolveModel(payload.model);
    if (!selected.ok) return selected;
    const runId = crypto.randomBytes(8).toString('hex');
    const startedAt = new Date(now()).toISOString();
    const initial = { runId, workflowId: workflow.id, workflowVersion: workflow.currentVersion, status: 'running', inputs: checked.inputs, startedAt, steps: [] };
    const saved = manager.recordRun(initial);
    if (!saved.ok) return saved;
    active = { ...initial, model: selected.model };
    events.length = 0;
    runningPromise = (async () => {
      let result;
      try { result = await executor.run(parsed.definition, checked.inputs, { workflowId: workflow.id, runId }); }
      catch (error) { result = { status: 'failed', error: error.message, steps: [], duration: now() - new Date(startedAt).getTime() }; }
      const record = manager.recordRun({ ...initial, ...result, completedAt: new Date(now()).toISOString() });
      clearApprovals(runId);
      active = null;
      publish({ type: 'run-finished', workflowId: workflow.id, runId, status: result.status, duration: result.duration,
        error: record.ok ? result.error || '' : record.error, persisted: record.ok });
      return result;
    })();
    // 所有后台错误可见，避免未处理 Promise 让主进程崩溃。
    runningPromise = runningPromise.catch((error) => { clearApprovals(runId); active = null; publish({ type: 'run-finished', runId, workflowId: workflow.id, status: 'failed', error: error.message, persisted: false }); });
    return { ok: true, runId };
  }
  const scheduler = createWorkflowScheduler({ baseDir, now, execute: (schedule) => {
    const result = run({ workflowId: schedule.workflowId, inputs: schedule.inputs, model: schedule.model });
    publish({ type: 'schedule-triggered', scheduleId: schedule.id, workflowId: schedule.workflowId, ...result });
    return result;
  } });
  // 重启只恢复数据；未完成的操作不能自动重放。
  // 这段扫描原先在构造期无条件同步跑完：对 workflow-runs 下每个文件全量 readFileSync + JSON.parse，
  // 只为挑出 running/paused 两种状态。实测 200 条（合计 3.37MB）耗时 2650ms，却通常只有 0~1 条命中，
  // 而构造点在 app.whenReady() 内、createWindow() 之后首帧之前 —— 等于每次冷启动白等 2.6 秒。
  // 改为惰性执行：首次任何可能观察到 running/paused 状态的入口（history / executionDetails / list /
  // 调度启动）都会先跑完它，因此对外可见行为不变；只是不再卡首帧。
  let interruptedRecovered = false;
  function recoverInterruptedRuns() {
    if (interruptedRecovered) return;
    interruptedRecovered = true;
    try {
      for (const name of fs.readdirSync(path.join(baseDir, 'workflow-runs'))) {
        if (!/^[a-z0-9-]+\.json$/.test(name)) continue;
        const runId = name.slice(0, -5);
        // 本进程正在跑的那条记录状态本来就是 running，绝不能把它当成「上次重启遗留」取消掉。
        // 原先这段在构造期跑完，此时不可能存在活动运行；改为惰性后必须显式排除。
        if (active && active.runId === runId) continue;
        const record = manager.getExecutionDetails(runId);
        if (record && ['running', 'paused'].includes(record.status)) manager.recordRun({ ...record, status: 'cancelled', completedAt: new Date(now()).toISOString(), error: '应用重启，运行已中断' });
      }
    } catch { /* 首次运行没有历史目录。 */ }
  }
  for (const row of scheduler.listSchedules()) if (!manager.getWorkflow(row.workflowId)) scheduler.disable(row.id);
  function control(runId, method) {
    if (!active || active.runId !== runId) return { ok: false, error: '运行不存在或已结束' };
    const result = executor[method]();
    if (method === 'cancel') clearApprovals(runId);
    return result;
  }
  return {
    scheduler,
    list: (filter = {}) => ({ ok: true, workflows: manager.listWorkflows(filter) }),
    get: (id) => { const workflow = manager.getWorkflow(id); return workflow ? { ok: true, workflow } : { ok: false, error: '工作流不存在' }; },
    validate: (yaml) => parseWorkflowYaml(yaml),
    create: (payload = {}) => manager.createWorkflow(payload.name, payload.yaml, { tags: payload.tags }),
    update: (payload = {}) => manager.updateWorkflow(payload.workflowId, payload.yaml, { note: payload.note, name: payload.name }),
    delete: (id) => {
      if (active?.workflowId === id) return { ok: false, error: '运行中不能删除工作流' };
      for (const row of scheduler.listSchedules()) if (row.workflowId === id) { const removed = scheduler.delete(row.id); if (!removed.ok) return removed; }
      return { ok: manager.deleteWorkflow(id) };
    },
    versions: (id) => ({ ok: true, versions: manager.getVersions(id) }),
    revert: (id, version) => manager.revertToVersion(id, version),
    run, pause: (id) => control(id, 'pause'), resume: (id) => control(id, 'resume'), cancel: (id) => control(id, 'cancel'),
    progress: () => ({ ok: true, progress: active ? { runId: active.runId, workflowId: active.workflowId, status: active.status, inputs: active.inputs, workflowVersion: active.workflowVersion, startedAt: active.startedAt, ...executor.getProgress(), events: [...events] } : null }),
    history: (id) => { recoverInterruptedRuns(); return { ok: true, runs: manager.getExecutionHistory(id, 200) }; },
    executionDetails: (id) => { recoverInterruptedRuns(); const record = manager.getExecutionDetails(id); return record ? { ok: true, run: record } : { ok: false, error: '历史不存在' }; },
    scheduleList: () => ({ ok: true, schedules: scheduler.listSchedules() }),
    scheduleCreate: (payload = {}) => {
      const workflow = manager.getWorkflow(payload.workflowId);
      if (!workflow) return { ok: false, error: '工作流不存在' };
      const selected = resolveModel(payload.model); if (!selected.ok) return selected;
      const parsed = parseWorkflowYaml(workflow.yaml); if (!parsed.ok) return parsed;
      const checked = inputsFor(parsed.definition, payload.inputs); if (!checked.ok) return checked;
      return scheduler.create({ ...payload, inputs: checked.inputs, model: selected.model });
    },
    generate: async (payload = {}) => {
      const selected = resolveModel(payload.model); if (!selected.ok) return selected;
      const controller = new AbortController(); generationControllers.add(controller);
      try {
        const generator = createWorkflowGenerator({ client, getModel: () => selected.model });
        return payload.messages ? await generator.generateFromConversation(payload.messages, { signal: controller.signal }) : await generator.generateFromRequirement(payload.requirement, { signal: controller.signal });
      } finally { generationControllers.delete(controller); }
    },
    waitForIdle: () => runningPromise,
    start: () => { recoverInterruptedRuns(); return scheduler.start(); },
    shutdown: async () => { stopping = true; scheduler.stop(); for (const controller of generationControllers) controller.abort(); if (active) control(active.runId, 'cancel'); await runningPromise; }
  };
}
module.exports = { createWorkflowService };
