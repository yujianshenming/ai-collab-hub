// ============ P4 工作流执行器（W3）：复用工具系统与审批管道执行 YAML 步骤 ============
// 仿 agent-runtime.js 风格：工厂函数 + 全局单 run + AbortController 取消 + emit 事件流。
// 依赖 W1（agent-workflow-definition.js）的校验/拓扑/模板渲染，不重复实现；无网络/无 DOM/无 Electron。
// 语义要点（与 W3 规格逐条对应）：
//   - run 先 validateDefinition，不合法 → {status:"failed", error:"工作流定义不合法", steps:[]}（不发任何事件）；
//   - topoSortSteps 顺序逐步骤执行；stepOutputs[id] = 步骤输出值（condition/on_failure=skip 置空串 "");
//     模板 ctx = buildTemplateContext({inputs, stepOutputs})，与 W1 测试锁定的扁平点路径口径一致
//     （ctx["steps.<id>.output"] 直接绑定输出值，故渲染 { 或不渲染 records）；
//   - condition 白名单求值：单表达式真值（非 ""/"false"/"0"）/ "A == B" / "A != B" / "A contains B"
//     （运算符两侧先渲染再按字符串比较）；两侧渲染后为空串 → 表达式不合法 → 步骤失败；
//   - iterate 渲染后 JSON.parse 须为数组；逐项执行，ctx 追加 {item, "item.index"}，聚合数组逐项 {index, ok, output|error}；
//   - 工具调用复用 F2/F3 契约：tooling.needsApproval → approval.requestApproval（sessionId ""）→
//     editedArgs 合并 → tooling.execute({name,args,signal})；拒绝文案「用户拒绝了该操作」，取消文案「运行已取消」；
//     workflow_ai_prompt 走 aiPrompt({prompt, workflowId, stepId})，无审批；
//   - on_failure：stop（默认）→ run 失败终止；retry → 至多 step.retry 次（0..3，指数退避 500ms×2^(n-1)，重试间检查取消），
//     耗尽仍失败按 stop 处理；skip → 步骤 skipped 继续（iterate 保留已得数组）；
//   - timeout：步骤级子 AbortController 计时，超时该次执行 {ok:false, error:"步骤超时"} 按 on_failure 处理；
//     父（run 级）控制器 abort 时子控制器同步 abort，该次执行按取消收尾；
//   - pause/resume/cancel 均为步骤边界语义：执行中 pause 不中断当前步骤，下一步开始前 emit run-paused 并等待；
//   - runResult status：timeout 归并为 failed（selected semantics：runResult.status 不新增 "timeout"，
//     超时步骤 error="步骤超时" 且 run.status="failed"，见测试锁定）；
//   - 单 run：run 进行中再调 → {status:"failed", error:"已有工作流在运行中", steps:[]}。
"use strict";

const {
  validateDefinition,
  topoSortSteps,
  renderTemplate,
  buildTemplateContext
} = require("./agent-workflow-definition.js");

const AI_PROMPT_TOOL = "workflow_ai_prompt";
const ARGS_PREVIEW_BYTES = 1024;
const OUTPUT_PREVIEW_BYTES = 8 * 1024;
const RETRY_BASE_DELAY_MS = 500;
const APPROVAL_DENIED = "用户拒绝了该操作";
const RUN_CANCELLED = "运行已取消";
const STEP_TIMEOUT = "步骤超时";
const INVALID_DEFINITION = "工作流定义不合法";
const ALREADY_RUNNING = "已有工作流在运行中";
const CANCEL_TOKEN = "cancel";
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 按 UTF-8 字节数截断（截断处若落在多字节字符中间，丢掉残缺尾字符）
function truncateUtf8(value, maxBytes) {
  const text = String(value ?? "");
  if (maxBytes <= 0 || !text) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8").replace(/\uFFFD+$/, "");
}

function safeJson(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text === "string") return text;
  } catch {
    /* 循环引用等异常结构 */
  }
  return "{}";
}

// 事件载荷用输出预览：字符串直取 / 其他类型 JSON 化，统一截断 ≤8KB
function previewOutput(output) {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return truncateUtf8(output, OUTPUT_PREVIEW_BYTES);
  return truncateUtf8(safeJson(output), OUTPUT_PREVIEW_BYTES);
}

// 注入工具/审批结果归一：非对象 → {ok:false}；error 归一为字符串；output 原样透传（undefined 保留）
function normalizeOutcome(outcome) {
  if (!outcome || typeof outcome !== "object") return { ok: false, error: "工具执行无结果" };
  return {
    ok: Boolean(outcome.ok),
    output: outcome.output,
    error: outcome.error === undefined || outcome.error === null ? "" : String(outcome.error),
    truncated: Boolean(outcome.truncated)
  };
}

function uniqueList(items) {
  return [...new Set(items)];
}

// 逐值渲染：字符串叶子过 renderTemplate，数组/对象递归重组（不 JSON 往返，避免值内引号破坏结构）
function renderValue(value, ctx, missing) {
  if (typeof value === "string") {
    const result = renderTemplate(value, ctx);
    if (result.missing.length) missing.push(...result.missing);
    return result.text;
  }
  if (Array.isArray(value)) return value.map((item) => renderValue(item, ctx, missing));
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      out[key] = renderValue(value[key], ctx, missing);
    }
    return out;
  }
  return value;
}

function renderArgs(args, ctx) {
  const missing = [];
  const rendered = renderValue(isPlainObject(args) ? args : {}, ctx, missing);
  return { args: rendered, missing: uniqueList(missing) };
}

const CONDITION_OPERATOR_RE = /\s+(==|!=|contains)\s+/;

// condition 白名单求值：
//   ② 命中 "A == B" / "A != B" / "A contains B"（运算符两侧先渲染，再按字符串比较/包含）
//   ① 其余按单表达式真值：渲染结果非 ""/"false"/"0" 为真
// 返回 {ok:true, value} | {ok:false, missing:[...]} | {ok:false, invalid:true}
function evaluateCondition(raw, ctx) {
  const match = raw.match(CONDITION_OPERATOR_RE);
  if (match) {
    const left = renderTemplate(raw.slice(0, match.index), ctx);
    const right = renderTemplate(raw.slice(match.index + match[0].length), ctx);
    const missing = uniqueList([...left.missing, ...right.missing]);
    if (missing.length) return { ok: false, missing };
    if (!left.text.trim() || !right.text.trim()) return { ok: false, invalid: true };
    if (match[1] === "==") return { ok: true, value: left.text === right.text };
    if (match[1] === "!=") return { ok: true, value: left.text !== right.text };
    return { ok: true, value: left.text.includes(right.text) };
  }
  const rendered = renderTemplate(raw, ctx);
  if (rendered.missing.length) return { ok: false, missing: uniqueList(rendered.missing) };
  const text = rendered.text;
  return { ok: true, value: text !== "" && text !== "false" && text !== "0" };
}

function createWorkflowExecutor({ tooling, approval, aiPrompt, emit, now } = {}) {
  const clock = typeof now === "function" ? now : Date.now;

  // 全局单 run 状态
  let active = null; // { runId, workflowId, totalSteps, currentStepIndex, controller }
  let cancelRequested = false;
  let pausedFlag = false;
  let pauseWaiter = null; // { resolve }
  let cancelWaiters = new Set(); // { resolve }：退避睡眠 / 审批等待的取消唤醒点

  function emitEvent(payload) {
    try {
      if (typeof emit === "function") emit(payload);
    } catch {
      /* 事件回调异常不影响执行 */
    }
  }

  // 取消统一入口：标记 + abort run 控制器（子控制器随之同步 abort）+ 唤醒所有等待点
  function requestCancel() {
    if (!active) return;
    cancelRequested = true;
    active.controller.abort();
    if (pauseWaiter) {
      const waiter = pauseWaiter;
      pauseWaiter = null;
      waiter.resolve(CANCEL_TOKEN);
    }
    for (const entry of [...cancelWaiters]) entry.resolve();
  }

  // 可取消睡眠（重试退避）：resolve "ok" | "cancel"
  function waitCancelable(ms) {
    if (cancelRequested) return Promise.resolve(CANCEL_TOKEN);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cancelWaiters.delete(entry);
        resolve(value);
      };
      const timer = setTimeout(() => finish("ok"), ms);
      const entry = { resolve: () => finish(CANCEL_TOKEN) };
      cancelWaiters.add(entry);
    });
  }

  // 审批等待的取消竞速：cancel 时立刻以 {__cancel} 收口，避免 run 被永不落定的审批卡死
  function waitCancelSignal() {
    if (cancelRequested) return { promise: Promise.resolve(CANCEL_TOKEN), dispose: () => {} };
    let resolveFn = null;
    const promise = new Promise((resolve) => {
      resolveFn = resolve;
    });
    const entry = { resolve: () => resolveFn(CANCEL_TOKEN) };
    cancelWaiters.add(entry);
    return { promise, dispose: () => cancelWaiters.delete(entry) };
  }

  // 模板上下文：每次都按当前 stepOutputs 重建（stepOutputs[id] 即输出值，W1 扁平点路径口径）
  function buildStepContext(effectiveInputs, stepOutputs, extra) {
    const ctx = buildTemplateContext({ inputs: effectiveInputs, stepOutputs });
    if (isPlainObject(extra)) Object.assign(ctx, extra);
    return ctx;
  }

  // 单次执行（工具/aiPrompt）竞速：超时 / 取消 / 正常结果三者先到者胜。
  // fn 可能忽略 signal 永不落定（如假工具），竞速保证超时与取消仍能收口；其悬挂 promise 由 then 链兜底。
  function runExecution(step, invoke) {
    const runController = active.controller;
    const child = new AbortController();
    const onRunAbort = () => child.abort();
    if (runController.signal.aborted) child.abort();
    else runController.signal.addEventListener("abort", onRunAbort, { once: true });

    const timeoutMs = Number.isInteger(step.timeout) && step.timeout > 0 ? step.timeout : 0;
    let timedOut = false;
    let timer = null;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        runController.signal.removeEventListener("abort", onRunAbort);
        resolve(value);
      };
      const abortOutcome = () => finish({ ok: false, error: timedOut ? STEP_TIMEOUT : RUN_CANCELLED });

      if (child.signal.aborted) {
        abortOutcome();
        return;
      }
      child.signal.addEventListener("abort", abortOutcome, { once: true });
      if (timeoutMs) {
        timer = setTimeout(() => {
          timedOut = true;
          child.abort();
        }, timeoutMs);
      }
      Promise.resolve()
        .then(() => {
          if (child.signal.aborted) return { ok: false, error: timedOut ? STEP_TIMEOUT : RUN_CANCELLED };
          return invoke(child.signal);
        })
        .then(
          (outcome) => finish(normalizeOutcome(outcome)),
          (error) => finish({ ok: false, error: String(error?.message || error || "执行失败") })
        );
    });
  }

  function missingError(stepId, paths) {
    return `步骤 "${stepId}" 引用了未定义的变量：${uniqueList(paths).join(", ")}`;
  }

  // workflow_ai_prompt：无审批，直接调注入的 aiPrompt（同样受步骤 timeout/取消约束）
  async function runAiPrompt(step, args) {
    if (typeof aiPrompt !== "function") return { ok: false, error: "AI 提示词未配置" };
    if (typeof args.prompt !== "string") return { ok: false, error: "缺少 prompt 参数" };
    return runExecution(step, (signal) =>
      aiPrompt({ prompt: args.prompt, workflowId: active.workflowId, stepId: step.id, signal }));
  }

  // 常规工具：needsApproval → requestApproval（同 F2/F3 审批管道，无任何工作流预授权例外）→
  // editedArgs 合并 → tooling.execute；拒绝/审批取消分别归为「用户拒绝了该操作」/「运行已取消」。
  async function runToolWithApproval(step, initialArgs) {
    let args = initialArgs;
    if (!tooling || typeof tooling.execute !== "function") return { ok: false, error: "工具系统未启用" };

    let needsApproval = false;
    try {
      needsApproval = Boolean(tooling.needsApproval?.(step.tool, args));
    } catch {
      return { ok: false, error: "工具审批判定失败" };
    }

    if (needsApproval) {
      if (!approval || typeof approval.requestApproval !== "function") return { ok: false, error: "审批系统未启用" };
      let scope = null;
      try {
        scope = tooling.getScope?.(step.tool) || null;
      } catch {
        scope = null;
      }
      const cancellation = waitCancelSignal();
      let decision;
      try {
        decision = await Promise.race([
          approval.requestApproval({
            runId: active.runId,
            sessionId: "",
            toolName: step.tool,
            workflowId: active.workflowId,
            stepId: step.id,
            args,
            scope,
            summary: truncateUtf8(safeJson(args), ARGS_PREVIEW_BYTES)
          }),
          cancellation.promise
        ]);
      } catch (error) {
        cancellation.dispose();
        return { ok: false, error: String(error?.message || error || "审批请求失败") };
      }
      cancellation.dispose();
      if (decision === CANCEL_TOKEN) return { ok: false, error: RUN_CANCELLED };
      if (!decision || !decision.allow) {
        return { ok: false, error: decision?.cancelled ? RUN_CANCELLED : APPROVAL_DENIED };
      }
      if (isPlainObject(decision.editedArgs)) args = { ...args, ...decision.editedArgs };
    }

    return runExecution(step, (signal) => tooling.execute({ name: step.tool, args, signal }));
  }

  // 单次工具调用（含事件）；返回归一 outcome
  async function performToolCall(step, callArgs, meta = {}) {
    const payloadBase = {
      runId: active.runId,
      workflowId: active.workflowId,
      stepId: step.id,
      toolName: step.tool,
      ...(meta.itemIndex !== undefined ? { itemIndex: meta.itemIndex } : {})
    };
    emitEvent({ type: "tool-call-requested", ...payloadBase, argsPreview: truncateUtf8(safeJson(callArgs), ARGS_PREVIEW_BYTES) });

    const outcome = step.tool === AI_PROMPT_TOOL
      ? await runAiPrompt(step, callArgs)
      : await runToolWithApproval(step, callArgs);

    emitEvent({
      type: "tool-result",
      ...payloadBase,
      ok: Boolean(outcome.ok),
      outputPreview: previewOutput(outcome.output),
      error: String(outcome.error || ""),
      truncated: Boolean(outcome.truncated)
    });
    return outcome;
  }

  // 一次步骤尝试（不含重试）：condition → iterate/单次 → 执行
  async function attemptStep(step, effectiveInputs, stepOutputs) {
    const label = `步骤 "${step.id}"`;

    if (typeof step.condition === "string" && step.condition.trim() !== "") {
      const condition = evaluateCondition(step.condition, buildStepContext(effectiveInputs, stepOutputs));
      if (!condition.ok) {
        return condition.invalid
          ? { kind: "failure", error: `${label} 的 condition 表达式不合法` }
          : { kind: "failure", error: missingError(step.id, condition.missing) };
      }
      if (!condition.value) {
        stepOutputs[step.id] = ""; // 不执行、不参与输出
        return { kind: "skipped" };
      }
    }

    if (typeof step.iterate === "string" && step.iterate.trim() !== "") {
      const renderedIterate = renderTemplate(step.iterate, buildStepContext(effectiveInputs, stepOutputs));
      if (renderedIterate.missing.length) {
        return { kind: "failure", error: missingError(step.id, renderedIterate.missing) };
      }
      let items = null;
      try {
        items = JSON.parse(renderedIterate.text);
      } catch {
        items = null;
      }
      if (!Array.isArray(items)) return { kind: "failure", error: `${label} 的 iterate 必须是 JSON 数组` };

      const aggregated = [];
      for (let index = 0; index < items.length; index += 1) {
        if (cancelRequested) return { kind: "cancelled", output: aggregated };
        const itemCtx = buildStepContext(effectiveInputs, stepOutputs, { item: items[index], "item.index": index });
        const rendered = renderArgs(step.args, itemCtx);
        if (rendered.missing.length) {
          const error = missingError(step.id, rendered.missing);
          aggregated.push({ index, ok: false, error });
          return { kind: "failure", error, output: aggregated };
        }
        const outcome = await performToolCall(step, rendered.args, { itemIndex: index });
        if (cancelRequested) return { kind: "cancelled", output: aggregated };
        if (outcome.ok) {
          aggregated.push({ index, ok: true, output: outcome.output });
        } else {
          const error = String(outcome.error || "执行失败");
          aggregated.push({ index, ok: false, error });
          return { kind: "failure", error, output: aggregated };
        }
      }
      stepOutputs[step.id] = aggregated;
      return { kind: "success", output: aggregated };
    }

    const rendered = renderArgs(step.args, buildStepContext(effectiveInputs, stepOutputs));
    if (rendered.missing.length) return { kind: "failure", error: missingError(step.id, rendered.missing) };
    const outcome = await performToolCall(step, rendered.args);
    if (cancelRequested) return { kind: "cancelled", output: undefined };
    if (!outcome.ok) return { kind: "failure", error: String(outcome.error || "执行失败") };
    stepOutputs[step.id] = outcome.output === undefined ? "" : outcome.output;
    return { kind: "success", output: outcome.output };
  }

  // 步骤级策略：on_failure stop/retry/skip（retry 仅重试该步骤，指数退避，重试间检查取消）
  async function executeStepWithPolicy(step, effectiveInputs, stepOutputs) {
    const onFailure = step.on_failure === "retry" || step.on_failure === "skip" ? step.on_failure : "stop";
    const retryLimit = onFailure === "retry" && Number.isInteger(step.retry) ? step.retry : 0;

    for (let attempt = 0; ; attempt += 1) {
      const outcome = await attemptStep(step, effectiveInputs, stepOutputs);
      if (outcome.kind === "skipped") return { status: "skipped", output: "", error: "" };
      if (outcome.kind === "cancelled") {
        if (stepOutputs[step.id] === undefined) stepOutputs[step.id] = outcome.output === undefined ? "" : outcome.output;
        return { status: "cancelled", output: outcome.output, error: RUN_CANCELLED };
      }
      if (outcome.kind === "success") return { status: "success", output: outcome.output };

      // 失败：取消优先于一切 on_failure 语义
      if (cancelRequested) {
        if (stepOutputs[step.id] === undefined) stepOutputs[step.id] = outcome.output === undefined ? "" : outcome.output;
        return { status: "cancelled", output: outcome.output, error: RUN_CANCELLED };
      }
      if (attempt < retryLimit) {
        const woke = await waitCancelable(RETRY_BASE_DELAY_MS * 2 ** attempt);
        if (woke === CANCEL_TOKEN || cancelRequested) {
          if (stepOutputs[step.id] === undefined) stepOutputs[step.id] = outcome.output === undefined ? "" : outcome.output;
          return { status: "cancelled", output: outcome.output, error: RUN_CANCELLED };
        }
        continue;
      }
      const output = outcome.output === undefined ? "" : outcome.output;
      if (stepOutputs[step.id] === undefined) stepOutputs[step.id] = output;
      if (onFailure === "skip") return { status: "skipped", output, error: outcome.error || "" };
      return { status: "failed", output, error: outcome.error || "步骤执行失败" };
    }
  }

  // 未执行到的步骤收尾：cancel → cancelled（error 留空，run 级 error 已说明）；stop 终止 → skipped
  function finalizeRemaining(records, status) {
    for (const record of records) {
      if (record.status !== "pending") continue;
      record.status = status;
      record.output = "";
      record.error = "";
    }
  }

  // 输入合并：先铺 definition.inputs 的 default，再以显式传入值覆盖（显式值优先）
  function resolveInputs(definition, inputs) {
    const provided = isPlainObject(inputs) ? inputs : {};
    const effective = {};
    const declared = Array.isArray(definition.inputs) ? definition.inputs : [];
    for (const input of declared) {
      if (!isPlainObject(input) || typeof input.name !== "string") continue;
      if (input.default !== undefined) effective[input.name] = input.default;
    }
    for (const key of Object.keys(provided)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      if (provided[key] !== undefined) effective[key] = provided[key];
    }
    return effective;
  }

  async function run(definition, inputs, options = {}) {
    if (active) return { status: "failed", error: ALREADY_RUNNING, steps: [] };
    const check = validateDefinition(definition);
    if (!check.ok) return { status: "failed", error: INVALID_DEFINITION, steps: [] };
    const topo = topoSortSteps(definition);
    if (!topo.ok) return { status: "failed", error: INVALID_DEFINITION, steps: [] }; // 防御：validate 已含环检测
    const orderedSteps = topo.order;

    const workflowId = String(options?.workflowId || "");
    const runId = String(options?.runId || "");
    const externalSignal = options?.signal;
    const effectiveInputs = resolveInputs(definition, inputs);
    const stepOutputs = {};
    const stepRecords = orderedSteps.map((step) => ({
      id: String(step.id || ""),
      name: typeof step.name === "string" && step.name ? step.name : String(step.id || ""),
      status: "pending",
      output: "",
      error: "",
      duration: 0
    }));

    cancelRequested = false;
    pausedFlag = false;
    pauseWaiter = null;
    cancelWaiters = new Set();
    const controller = new AbortController();
    active = { runId, workflowId, totalSteps: orderedSteps.length, currentStepIndex: 0, controller };

    const onExternalAbort = () => requestCancel();
    if (externalSignal && typeof externalSignal.addEventListener === "function") {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const runStartedAt = clock();
    let runStatus = "success";
    let runError = "";
    emitEvent({ type: "run-started", runId, workflowId, totalSteps: orderedSteps.length });

    try {
      for (let index = 0; index < orderedSteps.length; index += 1) {
        const step = orderedSteps[index];
        const record = stepRecords[index];
        active.currentStepIndex = index;

        if (cancelRequested) {
          runStatus = "cancelled";
          runError = RUN_CANCELLED;
          break;
        }

        // 暂停边界：执行中调用 pause 不中断当前步骤，只影响下一步开始前。
        // 先挂 waiter 再 emit，保证 emit 回调内同步 resume()/cancel() 也不会错过唤醒。
        if (pausedFlag) {
          const waitPromise = new Promise((resolve) => {
            pauseWaiter = { resolve };
          });
          emitEvent({ type: "run-paused", runId, workflowId });
          const resolution = await waitPromise;
          if (resolution === CANCEL_TOKEN || cancelRequested) {
            runStatus = "cancelled";
            runError = RUN_CANCELLED;
            break;
          }
          emitEvent({ type: "run-resumed", runId, workflowId });
        }
        if (cancelRequested) {
          runStatus = "cancelled";
          runError = RUN_CANCELLED;
          break;
        }

        emitEvent({ type: "step-started", runId, workflowId, step: { id: record.id, name: record.name, tool: step.tool } });
        const stepStartedAt = clock();
        let outcome;
        try {
          outcome = await executeStepWithPolicy(step, effectiveInputs, stepOutputs);
        } catch (error) {
          outcome = { status: "failed", output: "", error: String(error?.message || error || "步骤执行失败") };
        }
        record.status = outcome.status;
        record.output = outcome.output === undefined ? "" : outcome.output;
        record.error = outcome.error || "";
        record.duration = Math.max(0, clock() - stepStartedAt);
        emitEvent({ type: "step-finished", runId, workflowId, stepId: record.id, status: record.status, duration: record.duration });

        if (outcome.status === "cancelled") {
          runStatus = "cancelled";
          runError = RUN_CANCELLED;
          break;
        }
        if (outcome.status === "failed") {
          runStatus = "failed";
          runError = record.error || "步骤执行失败";
          break;
        }
        if (cancelRequested) {
          // 取消竞态落在成功步骤之后：剩余步骤不再执行
          runStatus = "cancelled";
          runError = RUN_CANCELLED;
          break;
        }
      }
    } catch (error) {
      runStatus = "failed";
      runError = String(error?.message || error || "工作流执行失败");
    } finally {
      if (externalSignal && typeof externalSignal.removeEventListener === "function") {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      active = null;
      cancelRequested = false;
      pausedFlag = false;
      pauseWaiter = null;
      cancelWaiters = new Set();
    }

    if (runStatus !== "success") finalizeRemaining(stepRecords, runStatus === "cancelled" ? "cancelled" : "skipped");

    const duration = Math.max(0, clock() - runStartedAt);
    const result = {
      status: runStatus,
      steps: stepRecords.map((record) => ({
        id: record.id,
        name: record.name,
        status: record.status,
        output: record.output,
        error: record.error,
        duration: record.duration
      })),
      context: { inputs: effectiveInputs, stepOutputs },
      duration
    };
    if (runError) result.error = runError;
    emitEvent({ type: "run-finished", runId, workflowId, status: runStatus, duration });
    return result;
  }

  function pause() {
    if (!active) return { ok: false, error: "没有进行中的工作流" };
    pausedFlag = true;
    return { ok: true };
  }

  function resume() {
    if (!active) return { ok: false, error: "没有进行中的工作流" };
    pausedFlag = false;
    if (pauseWaiter) {
      const waiter = pauseWaiter;
      pauseWaiter = null;
      waiter.resolve("resume");
    }
    return { ok: true };
  }

  function cancel() {
    if (!active) return { ok: false, error: "没有进行中的工作流" };
    requestCancel();
    return { ok: true };
  }

  function getProgress() {
    if (!active) return null;
    return {
      runId: active.runId,
      workflowId: active.workflowId,
      currentStepIndex: active.currentStepIndex,
      totalSteps: active.totalSteps,
      paused: Boolean(pausedFlag)
    };
  }

  function isRunning() {
    return Boolean(active);
  }

  return { run, pause, resume, cancel, getProgress, isRunning };
}

module.exports = { createWorkflowExecutor };