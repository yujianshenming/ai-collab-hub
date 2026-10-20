// 工作流 renderer 的无 DOM 逻辑，供 UI 与 node:test 共用。
'use strict';

function collectWorkflowInputs(controls = []) {
  const inputs = {};
  for (const control of controls) {
    const name = String(control?.name || '');
    if (!name) continue;
    const type = control.type || 'string';
    if (control.type === 'checkbox' || type === 'boolean') {
      inputs[name] = Boolean(control.checked);
      continue;
    }
    const raw = String(control.value ?? '');
    if (!raw.trim()) {
      if (control.required) return { ok: false, error: `缺少必填输入：${name}` };
      continue;
    }
    if (type === 'number') {
      const value = Number(raw);
      if (!Number.isFinite(value)) return { ok: false, error: `输入 ${name} 必须是有效数字` };
      inputs[name] = value;
    } else if (type === 'array' || type === 'object') {
      try {
        const value = JSON.parse(raw);
        const valid = type === 'array'
          ? Array.isArray(value)
          : value !== null && typeof value === 'object' && !Array.isArray(value);
        if (!valid) return { ok: false, error: `输入 ${name} 类型应为 ${type}` };
        inputs[name] = value;
      } catch {
        return { ok: false, error: `输入 ${name} 必须是合法 JSON` };
      }
    } else {
      inputs[name] = raw;
    }
  }
  return { ok: true, inputs };
}

function isLatestWorkflowRequest(requestId, latestRequestId) {
  return requestId === latestRequestId;
}

function isCurrentWorkflowRunEvent(event, state) {
  return Boolean(
    event && state && event.workflowId === state.workflowId
      && event.runId && event.runId === state.runId
  );
}

function isWorkflowDraftSaved(draftYaml, savedYaml) {
  return typeof draftYaml === 'string'
    && typeof savedYaml === 'string'
    && draftYaml === savedYaml
    && savedYaml.length > 0;
}

// 名称始终可改：改名只更新 name，id/slug 保持不变，所以运行历史与调度不会断
function getWorkflowNameEditorState(workflow) {
  return workflow?.id
    ? { readOnly: false, title: '可直接修改名称，保存后生效' }
    : { readOnly: false, title: '' };
}

const workflowUiHelpersApi = {
  collectWorkflowInputs,
  isLatestWorkflowRequest,
  isCurrentWorkflowRunEvent,
  isWorkflowDraftSaved,
  getWorkflowNameEditorState
};

if (typeof module !== 'undefined' && module.exports) module.exports = workflowUiHelpersApi;
if (typeof window !== 'undefined') window.WorkflowUiHelpers = workflowUiHelpersApi;
