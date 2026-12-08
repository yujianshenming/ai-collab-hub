(function installBlueRoleContentScript(root) {
  if (!root || !root.document || !root.chrome || !root.chrome.runtime) return;
  if (root.__blueRoleContentScriptInstalled) return;
  root.__blueRoleContentScriptInstalled = true;

  const Clipboard = root.BlueRoleClipboard;
  const StateApi = root.BlueRoleReplaceState;
  const Verification = root.BlueRoleVerification;
  const Adapter = root.BlueRolePolymasAdapter;
  const OverlayApi = root.BlueRoleOverlay;
  const FloatingBarApi = root.BlueRoleFloatingBar;
  const Diagnostics = root.BlueRoleDiagnostics;
  const PHASES = StateApi && StateApi.PHASES;
  const DOCUMENT_ID = randomId("document");
  const BRIDGE_REQUEST = "blue-role-extension:inspect";
  const BRIDGE_RESPONSE = "blue-role-extension:inspect:result";
  const pendingBridge = new Map();
  let operation = null;
  let floatingBar = null;

  function randomId(prefix) {
    const bytes = new Uint8Array(12);
    try {
      root.crypto && root.crypto.getRandomValues(bytes);
    } catch {}
    let suffix = "";
    for (const byte of bytes) suffix += byte.toString(16).padStart(2, "0");
    return String(prefix || "id") + "-" + suffix;
  }

  function stringValue(value, max) {
    return String(value == null ? "" : value).slice(0, max || 256);
  }

  function send(message) {
    return new Promise((resolve) => {
      try {
        root.chrome.runtime.sendMessage(message, (response) => {
          if (root.chrome.runtime.lastError) {
            resolve({ ok: false, code: "runtime-message-error" });
            return;
          }
          resolve(response || { ok: true });
        });
      } catch {
        resolve({ ok: false, code: "runtime-message-error" });
      }
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => root.setTimeout(resolve, ms));
  }

  function eventInsideEditor(event, editor) {
    if (!editor || !editor.isConnected) return false;
    const target = event && event.target;
    if (target && target.nodeType === 1 && editor.contains(target)) return true;
    const selection = root.getSelection && root.getSelection();
    const anchor = selection && selection.anchorNode;
    return Boolean(anchor && editor.contains(anchor));
  }

  function activeSelectionInEditor(editor) {
    const selection = root.getSelection && root.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return false;
    return Boolean(editor && editor.contains(selection.anchorNode)
      && editor.contains(selection.focusNode));
  }

  function selectionSnapshot() {
    const selection = root.getSelection && root.getSelection();
    if (!selection || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    return {
      anchorNode: selection.anchorNode,
      focusNode: selection.focusNode,
      startContainer: range.startContainer,
      endContainer: range.endContainer,
      startOffset: range.startOffset,
      endOffset: range.endOffset,
      collapsed: Boolean(selection.isCollapsed || range.collapsed)
    };
  }

  function textOffsetWithin(parent, node, offset) {
    if (!parent || !node) return -1;
    let total = 0;
    const documentLike = parent.ownerDocument || root.document;
    const walker = documentLike.createTreeWalker(parent, 4);
    let current;
    while ((current = walker.nextNode())) {
      if (current === node) return total + Number(offset || 0);
      total += stringValue(current.nodeValue);
    }
    return -1;
  }

  function makePlan(editor, match, before) {
    const parent = match.node && match.node.parentElement;
    const parentOffset = textOffsetWithin(parent, match.node, match.start);
    const parentText = stringValue(parent && parent.textContent);
    const prefix = parentOffset >= 0 ? parentText.slice(Math.max(0, parentOffset - 80), parentOffset) : "";
    const suffix = parentOffset >= 0
      ? parentText.slice(match.start + (match.end - match.start) + Math.max(0, parentOffset - match.start), parentOffset + (match.end - match.start) + 80)
      : "";
    const editorKey = Adapter.editorKey(editor);
    const locationFingerprint = editorKey + "|" + (parentOffset >= 0 ? parentOffset : "unknown")
      + "|" + Clipboard.hash(prefix + "\u0000" + suffix);
    const currentText = stringValue(match.node.nodeValue);
    const matchFingerprint = Clipboard.hash(
      editorKey + "\u0000" + currentText + "\u0000" + match.start + "\u0000" + match.end
        + "\u0000" + prefix + "\u0000" + suffix
    );
    return {
      editor,
      node: match.node,
      start: match.start,
      end: match.end,
      query: operation.query,
      editorKey,
      matchFingerprint,
      locationFingerprint,
      contextFingerprint: Clipboard.hash(prefix + "\u0000" + suffix),
      parent,
      parentPrefix: prefix,
      parentSuffix: suffix,
      before
    };
  }

  function planStillSelected(plan) {
    if (!plan || !plan.editor || !plan.node || !plan.editor.isConnected || !plan.node.isConnected) {
      return { ok: false, code: "target-editor-disconnected" };
    }
    if (!plan.editor.contains(plan.node)) return { ok: false, code: "target-editor-disconnected" };
    const currentText = stringValue(plan.node.nodeValue);
    if (currentText.slice(plan.start, plan.end) !== plan.query) {
      return { ok: false, code: "selection-changed" };
    }
    const selected = selectionSnapshot();
    if (!selected || selected.collapsed
      || selected.startContainer !== plan.node
      || selected.endContainer !== plan.node
      || selected.startOffset !== plan.start
      || selected.endOffset !== plan.end
      || !activeSelectionInEditor(plan.editor)) {
      return { ok: false, code: "selection-changed" };
    }
    const fingerprint = Clipboard.hash(
      plan.editorKey + "\u0000" + currentText + "\u0000" + plan.start + "\u0000" + plan.end
        + "\u0000" + plan.parentPrefix + "\u0000" + plan.parentSuffix
    );
    if (fingerprint !== plan.matchFingerprint) return { ok: false, code: "selection-changed" };
    return { ok: true, code: "ok" };
  }

  function roleElementsInDocument() {
    const result = [];
    for (const editor of Adapter.getEditors(root.document)) {
      for (const element of Adapter.getRoleElements(editor)) result.push({ editor, element });
    }
    return result;
  }

  async function requestBridge(action, params, timeoutMs) {
    const nonce = randomId("nonce");
    return new Promise((resolve) => {
      const timer = root.setTimeout(() => {
        pendingBridge.delete(nonce);
        resolve({ ok: false, code: "bridge-timeout", roles: [] });
      }, Number(timeoutMs || 1500));
      pendingBridge.set(nonce, {
        timer,
        resolve
      });
      try {
        root.postMessage({
          kind: BRIDGE_REQUEST,
          action: stringValue(action, 48),
          params: params && typeof params === "object" ? params : undefined,
          nonce,
          operationId: operation && operation.operationId || "",
          documentId: DOCUMENT_ID
        }, root.location.origin);
      } catch {
        root.clearTimeout(timer);
        pendingBridge.delete(nonce);
        resolve({ ok: false, code: "bridge-error", roles: [] });
      }
    });
  }

  async function inspectBridge() {
    return requestBridge("inspectRoles", null, 600);
  }

  function ensureFloatingBar() {
    if (floatingBar) return floatingBar;
    if (!FloatingBarApi || typeof FloatingBarApi.createFloatingBar !== "function") return null;
    floatingBar = FloatingBarApi.createFloatingBar({
      requestBridge: (action, params) => requestBridge(action, params, 2000)
    });
    return floatingBar;
  }

  function mergeBridgeRoles(entries, bridgeRoles) {
    const rows = Array.isArray(bridgeRoles) ? bridgeRoles : [];
    return entries.map((entry, index) => {
      const dom = Adapter.roleIdentity(entry.element) || {};
      const row = rows[index] || {};
      return {
        element: entry.element,
        editor: entry.editor,
        id: stringValue(row.id || dom.id, 64).trim(),
        label: stringValue(row.label || dom.label, 256).trim(),
        text: stringValue(dom.text || row.label, 256).trim(),
        confidence: row.identityConfirmed || row.id || dom.id ? "confirmed" : "unconfirmed"
      };
    });
  }

  async function roleEntriesForEditor(editor) {
    const allEntries = roleElementsInDocument();
    const bridge = await inspectBridge();
    const merged = mergeBridgeRoles(allEntries, bridge.roles);
    return merged.filter((entry) => entry.editor === editor);
  }

  async function snapshotWithBridge(editor) {
    const base = Adapter.snapshot(editor, operation && operation.query || "");
    const entries = await roleEntriesForEditor(editor);
    return {
      ...base,
      roles: entries.map((entry) => ({
        id: entry.id,
        label: entry.label,
        text: entry.text,
        confidence: entry.confidence
      })),
      roleCount: entries.length,
      entries
    };
  }

  function countRole(roles, role) {
    return (Array.isArray(roles) ? roles : []).filter(
      (item) => item.id === role.id && item.label === role.label
    ).length;
  }

  function locationMatches(plan, entry) {
    if (!plan || !entry || !entry.element) return false;
    const parent = entry.element.parentElement;
    const parentText = stringValue(parent && parent.textContent);
    const fragment = plan.parentPrefix + entry.label + plan.parentSuffix;
    if (fragment && parentText.includes(fragment)) return true;
    if (!plan.parentPrefix && !plan.parentSuffix) return Boolean(parent);
    return false;
  }

  function buildVerificationOutcome(op, current) {
    const expected = op.snapshot.role;
    const before = op.before;
    const targetBefore = countRole(before.roles, expected);
    const targetAfter = countRole(current.roles, expected);
    const roleDelta = Number(current.roleCount || current.roles.length) - Number(before.roleCount || before.roles.length);
    const queryDelta = Number(before.queryCount || 0) - Number(current.queryCount || 0);
    if (current.literalTagVisible) {
      return { ok: false, terminal: true, code: "literal-tag" };
    }
    if (roleDelta > 1 || targetAfter - targetBefore > 1) {
      return {
        ok: false,
        terminal: true,
        code: "duplicate-role",
        roleDelta,
        targetDelta: targetAfter - targetBefore
      };
    }
    const candidates = (current.entries || []).filter(
      (entry) => entry.id === expected.id && entry.label === expected.label
    );
    if (roleDelta === 1 && candidates.length === 0) {
      return { ok: false, terminal: true, code: "identity-mismatch" };
    }
    if (roleDelta === 1 && candidates.length !== 1) {
      return { ok: false, terminal: true, code: "identity-unconfirmed" };
    }
    if (roleDelta === 1 && !candidates[0].id) {
      return { ok: false, terminal: true, code: "identity-unconfirmed" };
    }
    if (roleDelta === 1 && !locationMatches(op.plan, candidates[0])) {
      return { ok: false, terminal: true, code: "location-mismatch" };
    }
    if (roleDelta === 1 && queryDelta === 1 && targetAfter - targetBefore === 1) {
      const verified = Verification.verifyReplacement(
        {
          queryCount: before.queryCount,
          roles: before.roles,
          text: before.text
        },
        {
          queryCount: current.queryCount,
          roles: current.roles,
          text: current.text,
          literalTagVisible: current.literalTagVisible,
          editorKey: current.editorKey
        },
        {
          query: op.query,
          role: expected
        }
      );
      if (verified.ok) return { ...verified, locationVerified: true };
      if (verified.code !== "original-count-mismatch") {
        return { ...verified, terminal: true };
      }
    }
    if (queryDelta < 0 || roleDelta < 0) {
      return { ok: false, terminal: true, code: "unexpected-editor-change", queryDelta, roleDelta };
    }
    return {
      ok: false,
      terminal: false,
      code: queryDelta === 1 ? "role-not-ready" : "waiting-for-editor",
      queryDelta,
      roleDelta
    };
  }

  function diagnosticLog(op) {
    return op && op.diagnostics;
  }

  function publishState(status, hint) {
    if (!operation) return;
    const op = operation;
    if (op.overlay) {
      op.overlay.update({
        label: op.snapshot && op.snapshot.role.label,
        id: op.snapshot && op.snapshot.role.id,
        status,
        hint,
        canStop: ![PHASES.VERIFIED, PHASES.FAILED, PHASES.CANCELLED].includes(op.machine.snapshot().phase)
      });
    }
    diagnosticLog(op).add("phase", {
      phase: op.machine.snapshot().phase,
      attemptNumber: op.machine.snapshot().attemptNumber,
      verifiedCount: op.machine.snapshot().verifiedCount
    });
    send({
      type: "operation:state",
      operationId: op.operationId,
      documentId: DOCUMENT_ID,
      state: op.machine.snapshot(),
      status: stringValue(status, 240),
      hint: stringValue(hint, 240)
    });
  }

  function detachListeners(op) {
    if (!op) return;
    try { root.document.removeEventListener("paste", op.onPaste, true); } catch {}
    try { root.document.removeEventListener("selectionchange", op.onSelectionChange, true); } catch {}
    try { root.document.removeEventListener("compositionstart", op.onCompositionStart, true); } catch {}
    try { root.document.removeEventListener("compositionend", op.onCompositionEnd, true); } catch {}
    if (op.verifyTimer) root.clearTimeout(op.verifyTimer);
    op.verifyTimer = 0;
  }

  function restoreFocus(op) {
    if (!op || !op.editor || !op.editor.isConnected) return;
    const active = root.document.activeElement;
    const overlayHost = active && active.getAttribute
      && active.getAttribute("data-blue-role-extension-overlay") === "true";
    if (!active || active === root.document.body || overlayHost) {
      try { op.editor.focus({ preventScroll: true }); } catch { try { op.editor.focus(); } catch {} }
    }
  }

  async function finish(code, detail) {
    if (!operation) return;
    const op = operation;
    if (op.finished) return;
    op.finished = true;
    detachListeners(op);
    restoreFocus(op);
    const state = op.machine.snapshot();
    publishState(
      code === "completed" ? "已验证完成 " + state.verifiedCount + " 处" : "已停止：" + stringValue(detail && detail.reason || code, 160),
      code === "completed" ? "请保存页面；重新打开后再次确认角色 ID。" : "本次操作已停止，不会自动重试或继续下一处。"
    );
    await send({
      type: "operation:complete",
      operationId: op.operationId,
      documentId: DOCUMENT_ID,
      code,
      verifiedCount: state.verifiedCount,
      detail: detail && typeof detail === "object" ? {
        reason: stringValue(detail.reason || "", 160),
        phase: state.phase,
        attemptNumber: state.attemptNumber
      } : {}
    });
    if (op.overlay) {
      op.overlay.update({
        label: op.snapshot.role.label,
        id: op.snapshot.role.id,
        status: code === "completed" ? "已验证完成 " + state.verifiedCount + " 处" : "已停止：" + stringValue(detail && detail.reason || code, 160),
        hint: code === "completed" ? "请保存页面并复开确认身份。" : "请检查本处状态；插件不会自动重试。",
        canStop: false
      });
    }
    root.setTimeout(() => {
      if (op.overlay) op.overlay.destroy();
      if (operation === op) operation = null;
    }, 10000);
  }

  async function failOperation(code, detail) {
    if (!operation || operation.finished) return;
    const op = operation;
    const failure = op.machine.fail(code, detail);
    diagnosticLog(op).add("error", { code, phase: failure.phase });
    await finish("failed", { reason: code, detail });
  }

  async function verifyAttempt(op) {
    const deadline = Date.now() + 3500;
    let lastOutcome = { code: "waiting-for-editor" };
    while (operation === op && !op.finished && Date.now() <= deadline) {
      if (op.machine.snapshot().phase !== PHASES.PENDING) return;
      let current;
      try {
        current = await snapshotWithBridge(op.editor);
      } catch {
        current = null;
      }
      if (current) {
        lastOutcome = buildVerificationOutcome(op, current);
        diagnosticLog(op).add("verification", {
          code: lastOutcome.code,
          terminal: Boolean(lastOutcome.terminal),
          queryDelta: lastOutcome.queryDelta,
          roleDelta: lastOutcome.roleDelta
        });
        if (lastOutcome.ok) {
          op.machine.verify(lastOutcome);
          publishState(
            "第 " + op.machine.snapshot().verifiedCount + " 处已验证",
            op.mode === "batch" ? "正在重新扫描下一处。" : "请保存并复开确认角色身份。"
          );
          if (op.mode === "batch") {
            await sleep(80);
            beginNextAttempt();
          } else {
            await finish("completed");
          }
          return;
        }
        if (lastOutcome.terminal) {
          await failOperation(lastOutcome.code, lastOutcome);
          return;
        }
      }
      await sleep(80);
    }
    await failOperation("timeout", lastOutcome);
  }

  async function onPaste(event) {
    const op = operation;
    if (!op || op.finished || op.machine.snapshot().phase !== PHASES.WAITING) return;
    if (!eventInsideEditor(event, op.editor)) return;
    diagnosticLog(op).add("paste", {
      trusted: event && event.isTrusted === true,
      editorKey: Adapter.editorKey(op.editor)
    });
    const decision = op.machine.observePaste(event && event.isTrusted === true, {
      trusted: event && event.isTrusted === true
    });
    if (!decision.ok) {
      if (decision.code === "untrusted-paste") {
        publishState("未接受这次粘贴", "请在正文中使用真实 Ctrl+V/⌘V；插件不会把脚本事件当作成功。");
        return;
      }
      if (decision.code === "duplicate-paste-attempt") {
        await failOperation("duplicate-paste", decision);
      }
      return;
    }
    publishState("等待平台完成角色转换…", "正在验证身份、位置和原文字数量，请不要再次粘贴。");
    op.verifyTimer = root.setTimeout(() => verifyAttempt(op), 70);
  }

  function onSelectionChange() {
    if (!operation || operation.finished) return;
    const phase = operation.machine.snapshot().phase;
    if (phase !== PHASES.WAITING && phase !== PHASES.PREPARED && phase !== PHASES.RECHECKED) return;
    const check = planStillSelected(operation.plan);
    if (!check.ok && phase === PHASES.WAITING) {
      failOperation(check.code, { phase });
    }
  }

  function onCompositionStart() {
    if (operation) operation.composing = true;
  }

  function onCompositionEnd() {
    if (operation) operation.composing = false;
  }

  async function prepareNextAttempt(op) {
    if (!op || op.finished || op.composing) return;
    const editors = Adapter.getEditors(root.document);
    const matches = [];
    for (const editor of editors) {
      for (const match of Adapter.findTextMatches(editor, op.query)) matches.push(match);
    }
    if (!matches.length) {
      if (op.machine.snapshot().verifiedCount > 0) await finish("completed");
      else await failOperation("no-match", {});
      return;
    }
    const match = matches[0];
    const editor = match.editor;
    const before = await snapshotWithBridge(editor);
    const plan = makePlan(editor, match, before);
    const prepared = op.machine.prepare(plan);
    if (!prepared.ok) {
      await failOperation(prepared.code, prepared);
      return;
    }
    op.editor = editor;
    op.plan = plan;
    op.before = before;
    try {
      editor.focus({ preventScroll: true });
      const selection = root.getSelection();
      const range = root.document.createRange();
      range.setStart(match.node, match.start);
      range.setEnd(match.node, match.end);
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      await failOperation("selection-failed", {});
      return;
    }
    const recheck = planStillSelected(plan);
    if (!op.machine.recheck(recheck.ok, recheck).ok) {
      await failOperation(recheck.code, recheck);
      return;
    }
    op.machine.waitForPaste();
    publishState(
      "已选中第 " + (op.machine.snapshot().verifiedCount + 1) + " 处",
      "请在目标正文按 Ctrl+V/⌘V。一次只粘贴一次，完成后插件会验证真实角色。"
    );
  }

  function beginNextAttempt() {
    const op = operation;
    if (!op || op.finished || op.advancing) return;
    op.advancing = true;
    Promise.resolve(prepareNextAttempt(op)).catch((error) => {
      failOperation("prepare-error", { message: stringValue(error && error.message, 120) });
    }).finally(() => {
      if (operation === op) op.advancing = false;
    });
  }

  async function stop(reason) {
    if (!operation || operation.finished) return;
    const op = operation;
    op.machine.cancel(reason || "user-cancelled");
    await finish("cancelled", { reason: reason || "user-cancelled" });
  }

  async function start(message) {
    if (operation && !operation.finished) {
      await stop("replaced-by-new-operation");
    }
    const snapshot = Clipboard.normalizeSnapshot(message && message.snapshot);
    const query = stringValue(message && message.query, 1000).trim();
    if (!snapshot) return { ok: false, code: "invalid-role-snapshot" };
    if (!query) return { ok: false, code: "empty-query" };
    if (!Adapter.isSupportedOrigin(root.location)) return { ok: false, code: "unsupported-page" };
    const editors = Adapter.getEditors(root.document);
    if (!editors.length) return { ok: false, code: "editor-unsupported" };
    const operationId = stringValue(message && message.operationId, 96) || randomId("operation");
    const machine = StateApi.createReplaceStateMachine({
      operationId,
      mode: message && message.mode === "batch" ? "batch" : "single",
      queryHash: Clipboard.hash(query),
      roleFingerprint: snapshot.fingerprint
    });
    const started = machine.start();
    if (!started.ok) return started;
    operation = {
      operationId,
      mode: message && message.mode === "batch" ? "batch" : "single",
      query,
      snapshot,
      machine,
      editor: null,
      plan: null,
      before: null,
      composing: false,
      advancing: false,
      finished: false,
      verifyTimer: 0,
      overlay: null,
      diagnostics: Diagnostics.createDiagnosticLog({ operationId, enabled: message && message.diagnostics === true })
    };
    operation.overlay = OverlayApi.createOverlay({
      label: snapshot.role.label,
      id: snapshot.role.id,
      status: "准备替换",
      hint: "插件只接受真实角色粘贴。",
      onStop: () => stop("user-cancelled")
    });
    operation.onPaste = onPaste;
    operation.onSelectionChange = onSelectionChange;
    operation.onCompositionStart = onCompositionStart;
    operation.onCompositionEnd = onCompositionEnd;
    root.document.addEventListener("paste", operation.onPaste, true);
    root.document.addEventListener("selectionchange", operation.onSelectionChange, true);
    root.document.addEventListener("compositionstart", operation.onCompositionStart, true);
    root.document.addEventListener("compositionend", operation.onCompositionEnd, true);
    publishState("已读取角色：" + snapshot.role.label, "正在查找普通文字“" + query + "”。");
    beginNextAttempt();
    return { ok: true, operationId, documentId: DOCUMENT_ID };
  }

  root.addEventListener("message", (event) => {
    if (event.source !== root || event.origin !== root.location.origin) return;
    const message = event.data;
    if (!message || message.kind !== BRIDGE_RESPONSE) return;
    const pending = pendingBridge.get(stringValue(message.nonce, 96));
    if (!pending) return;
    pendingBridge.delete(message.nonce);
    root.clearTimeout(pending.timer);
    pending.resolve(message.payload || { ok: false, code: "bridge-error", roles: [] });
  }, true);

  root.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    if (message.type === "bar:toggle" || message.type === "bar:open" || message.type === "bar:close") {
      const bar = ensureFloatingBar();
      if (!bar) {
        sendResponse({ ok: false, code: "floating-bar-unavailable" });
        return false;
      }
      if (message.type === "bar:close") {
        bar.hide();
        sendResponse({ ok: true, visible: false });
        return false;
      }
      const action = message.type === "bar:open" ? bar.show() : bar.toggle();
      Promise.resolve(action)
        .then(() => sendResponse({ ok: true, visible: bar.isVisible() }))
        .catch(() => sendResponse({ ok: false, code: "bar-error" }));
      return true;
    }
    if (message.type === "operation:start") {
      start(message).then(sendResponse).catch((error) => sendResponse({
        ok: false,
        code: "start-error",
        message: stringValue(error && error.message, 160)
      }));
      return true;
    }
    if (message.type === "operation:stop") {
      stop(stringValue(message.reason, 96) || "user-cancelled")
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false, code: "stop-error" }));
      return true;
    }
    if (message.type === "operation:ping") {
      sendResponse({
        ok: true,
        documentId: DOCUMENT_ID,
        active: Boolean(operation && !operation.finished)
      });
      return false;
    }
    return false;
  });

  send({
    type: "content:ready",
    documentId: DOCUMENT_ID,
    supported: Adapter.isSupportedOrigin(root.location),
    editorCount: Adapter.getEditors(root.document).length
  });
})(typeof window !== "undefined" ? window : null);
