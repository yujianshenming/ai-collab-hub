(function installBlueRolePageBridge(root) {
  if (!root || root.__blueRolePageBridgeInstalled) return;
  root.__blueRolePageBridgeInstalled = true;

  const REQUEST = "blue-role-extension:inspect";
  const RESPONSE = "blue-role-extension:inspect:result";
  const MAX_NONCE = 96;
  let lastFocusedEditorKey = "";
  let lastFindState = { findSpec: null, options: null, activeIndex: 0 };

  function stringValue(value, max) {
    return String(value == null ? "" : value).slice(0, max || 256);
  }

  function engine() {
    return root.BlueRoleProseMirrorEngine || null;
  }

  function trackFocusedEditor(target) {
    const eng = engine();
    if (!eng || !target || target.nodeType !== 1) return;
    const host = target.closest ? target.closest("[contenteditable], .ProseMirror") : null;
    if (!host) return;
    const view = eng.editorViewFor(host);
    if (!view) return;
    lastFocusedEditorKey = eng.editorKeyFor(view.dom || host, view);
  }

  try {
    root.document.addEventListener("focusin", (event) => trackFocusedEditor(event && event.target), true);
    root.document.addEventListener("pointerdown", (event) => trackFocusedEditor(event && event.target), true);
  } catch {}

  function roleElements() {
    const seen = new Set();
    for (const selector of ['[data-type="role"]', ".blue-block", "[data-node-view-wrapper]"]) {
      let elements = [];
      try { elements = [...root.document.querySelectorAll(selector)]; } catch {}
      for (const element of elements) {
        seen.add(element);
      }
    }
    return [...seen].filter((element) => ![...seen].some(
      (other) => other !== element && other.contains(element)
    ));
  }

  function nodeIdentity(element) {
    const data = {
      id: stringValue(element.getAttribute && element.getAttribute("data-id"), 64).trim(),
      label: stringValue(element.getAttribute && element.getAttribute("data-label"), 256).trim(),
      type: stringValue(element.getAttribute && element.getAttribute("data-type"), 32).trim()
    };
    const candidates = [
      element.__node,
      element.__nodeView && element.__nodeView.node,
      element.pmViewDesc && element.pmViewDesc.node,
      element.__reactProps$ && element.__reactProps$.node
    ];
    for (const node of candidates) {
      if (!node || typeof node !== "object") continue;
      const attrs = node.attrs && typeof node.attrs === "object" ? node.attrs : node;
      if (!data.id) data.id = stringValue(attrs.id || attrs.roleId || attrs.userId, 64).trim();
      if (!data.label) data.label = stringValue(attrs.label || attrs.name || attrs.text, 256).trim();
      if (!data.type) data.type = stringValue(attrs.type || attrs.dataType, 32).trim();
    }
    if (!data.label) data.label = stringValue(element.textContent, 256).replace(/\s+/g, " ").trim();
    return {
      id: data.id,
      label: data.label,
      type: data.type,
      identityConfirmed: Boolean(data.id && data.label)
    };
  }

  function inspectRoles() {
    return roleElements().slice(0, 500).map((element, index) => {
      const identity = nodeIdentity(element);
      return {
        index,
        id: identity.id,
        label: identity.label,
        type: identity.type,
        identityConfirmed: identity.identityConfirmed
      };
    });
  }

  function serializeRoles(roles) {
    return (Array.isArray(roles) ? roles : []).slice(0, 200).map((r) => ({
      id: stringValue(r.id, 64),
      label: stringValue(r.label, 256),
      type: stringValue(r.type, 32),
      count: Number(r.count || 0),
      source: stringValue(r.source || "page", 32)
    }));
  }

  function handlePmAction(action, params) {
    const eng = engine();
    if (!eng) return { ok: false, code: "engine-unavailable" };
    const args = params && typeof params === "object" ? params : {};

    if (action === "pm:scan") {
      const editors = eng.getProseMirrorEditors(root.document);
      const roleEditors = editors.filter((e) => e.supportsRoles);
      const roles = serializeRoles(eng.scanPageRoles(root.document, editors));
      const focusedValid = Boolean(lastFocusedEditorKey && editors.some((e) => e.key === lastFocusedEditorKey));
      return {
        ok: true,
        action,
        hasProseMirror: editors.length > 0,
        editorCount: editors.length,
        roleEditorCount: roleEditors.length,
        focusedEditorKey: focusedValid ? lastFocusedEditorKey : "",
        roles
      };
    }

    if (action === "pm:clearHighlight") {
      eng.clearHighlights();
      return { ok: true, action };
    }

    if (action === "pm:find") {
      const findSpec = args.findSpec || {};
      const options = {
        scope: args.scope === "focused" ? "focused" : "all",
        focusedEditorKey: lastFocusedEditorKey,
        caseSensitive: args.caseSensitive !== false
      };
      const found = eng.searchMatches(root.document, findSpec, options);
      const total = found.matches.length;
      const requestedIndex = Number.isInteger(args.activeIndex) ? args.activeIndex : 0;
      const activeIndex = total ? ((requestedIndex % total) + total) % total : -1;
      lastFindState = { findSpec, options, activeIndex: Math.max(0, activeIndex) };
      if (total) {
        eng.paintHighlights(found.matches, activeIndex, root.document);
      } else {
        eng.clearHighlights();
      }
      return {
        ok: true,
        action,
        total,
        activeIndex,
        editorsWithMatches: found.editorsWithMatches,
        scopeApplied: found.scopeApplied,
        activePreview: activeIndex >= 0 ? stringValue(found.matches[activeIndex].preview, 120) : ""
      };
    }

    if (action === "pm:navigate") {
      const findSpec = args.findSpec || lastFindState.findSpec;
      if (!findSpec) return { ok: true, action, total: 0, activeIndex: -1 };
      const options = {
        scope: args.scope === "focused" ? "focused" : (lastFindState.options && lastFindState.options.scope) || "all",
        focusedEditorKey: lastFocusedEditorKey,
        caseSensitive: args.caseSensitive !== false
      };
      const found = eng.searchMatches(root.document, findSpec, options);
      const total = found.matches.length;
      if (!total) {
        eng.clearHighlights();
        return { ok: true, action, total: 0, activeIndex: -1, activePreview: "" };
      }
      const delta = Number(args.delta || 1);
      const base = Number.isInteger(args.activeIndex) ? args.activeIndex : lastFindState.activeIndex;
      const activeIndex = (((base + delta) % total) + total) % total;
      lastFindState = { findSpec, options, activeIndex };
      eng.paintHighlights(found.matches, activeIndex, root.document);
      return {
        ok: true,
        action,
        total,
        activeIndex,
        editorsWithMatches: found.editorsWithMatches,
        scopeApplied: found.scopeApplied,
        activePreview: stringValue(found.matches[activeIndex].preview, 120)
      };
    }

    if (action === "pm:replaceCurrent") {
      const findSpec = args.findSpec || lastFindState.findSpec;
      const replaceSpec = args.replaceSpec || {};
      const options = {
        scope: args.scope === "focused" ? "focused" : "all",
        focusedEditorKey: lastFocusedEditorKey,
        caseSensitive: args.caseSensitive !== false
      };
      const idx = Number.isInteger(args.activeIndex) ? args.activeIndex : lastFindState.activeIndex;
      const outcome = eng.replaceAtIndex(root.document, findSpec, replaceSpec, idx, options);
      if (!outcome.ok) return { ok: false, action, code: outcome.code, message: outcome.message || "" };
      if (outcome.remaining > 0 && outcome.matches) {
        lastFindState = { findSpec, options, activeIndex: outcome.activeIndex };
        eng.paintHighlights(outcome.matches, outcome.activeIndex, root.document);
      } else {
        eng.clearHighlights();
      }
      const roles = serializeRoles(eng.scanPageRoles(root.document));
      return {
        ok: true,
        action,
        replaced: outcome.replaced,
        remaining: outcome.remaining,
        activeIndex: outcome.activeIndex,
        activePreview: outcome.activeIndex >= 0 && outcome.matches && outcome.matches[outcome.activeIndex]
          ? stringValue(outcome.matches[outcome.activeIndex].preview, 120)
          : "",
        roles
      };
    }

    if (action === "pm:replaceAll") {
      const findSpec = args.findSpec || lastFindState.findSpec;
      const replaceSpec = args.replaceSpec || {};
      const options = {
        scope: args.scope === "focused" ? "focused" : "all",
        focusedEditorKey: lastFocusedEditorKey,
        caseSensitive: args.caseSensitive !== false
      };
      const outcome = eng.replaceAllMatches(root.document, findSpec, replaceSpec, options);
      eng.clearHighlights();
      if (!outcome.ok) return { ok: false, action, code: outcome.code, message: outcome.message || "" };
      const roles = serializeRoles(eng.scanPageRoles(root.document));
      return {
        ok: true,
        action,
        replaced: outcome.replaced,
        editorCount: outcome.editorCount,
        remaining: outcome.remaining,
        roles
      };
    }

    return { ok: false, code: "unsupported-action" };
  }

  root.addEventListener("message", (event) => {
    if (event.source !== root || event.origin !== root.location.origin) return;
    const message = event.data;
    if (!message || message.kind !== REQUEST) return;
    const nonce = stringValue(message.nonce, MAX_NONCE);
    if (!nonce || !/^[A-Za-z0-9_-]{8,96}$/.test(nonce)) return;
    const action = stringValue(message.action, 48);
    let payload = { ok: false, code: "bridge-error" };
    try {
      if (action === "inspectRoles") {
        payload = { ok: true, action, roles: inspectRoles() };
      } else if (action.startsWith("pm:")) {
        payload = handlePmAction(action, message.params);
      } else {
        return;
      }
    } catch {
      payload = { ok: false, code: "bridge-error" };
    }
    root.postMessage({
      kind: RESPONSE,
      nonce,
      operationId: stringValue(message.operationId, 96),
      documentId: stringValue(message.documentId, 128),
      payload
    }, root.location.origin);
  }, true);
})(typeof window !== "undefined" ? window : null);
