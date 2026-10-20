(function installBlueRolePageBridge(root) {
  if (!root || root.__blueRolePageBridgeInstalled) return;
  root.__blueRolePageBridgeInstalled = true;

  const REQUEST = "blue-role-extension:inspect";
  const RESPONSE = "blue-role-extension:inspect:result";
  const MAX_NONCE = 96;

  function stringValue(value, max) {
    return String(value == null ? "" : value).slice(0, max || 256);
  }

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

  root.addEventListener("message", (event) => {
    if (event.source !== root || event.origin !== root.location.origin) return;
    const message = event.data;
    if (!message || message.kind !== REQUEST) return;
    const nonce = stringValue(message.nonce, MAX_NONCE);
    if (!nonce || !/^[A-Za-z0-9_-]{8,96}$/.test(nonce)) return;
    const action = message.action === "inspectRoles" ? message.action : "";
    if (!action) return;
    let payload = { ok: false, code: "bridge-error" };
    try {
      payload = { ok: true, action, roles: inspectRoles() };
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
