(function exposeBlueRolePolymasAdapter(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRolePolymasAdapter = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (root) => {
  const editorKeys = new WeakMap();
  let nextEditorKey = 1;

  function text(value) {
    return String(value == null ? "" : value);
  }

  function isSupportedOrigin(locationLike) {
    const location = locationLike || (root && root.location);
    if (!location) return false;
    const host = text(location.hostname).toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      return Boolean(root && root.document && root.document.documentElement
        && root.document.documentElement.hasAttribute("data-blue-role-fixture"));
    }
    return host === "polymas.com" || host.endsWith(".polymas.com");
  }

  function isRichEditor(element) {
    if (!element || !element.matches || !element.isConnected) return false;
    const mode = text(element.getAttribute("contenteditable")).toLowerCase();
    return mode !== "false" && mode !== "plaintext-only"
      && !element.hasAttribute("readonly")
      && !element.hasAttribute("disabled");
  }

  function getEditors(doc) {
    const documentLike = doc || root.document;
    if (!documentLike || !documentLike.querySelectorAll) return [];
    return [...documentLike.querySelectorAll("[contenteditable]")].filter(isRichEditor);
  }

  function editorKey(editor) {
    if (!editor) return "";
    const known = editorKeys.get(editor);
    if (known) return known;
    const stable = text(editor.getAttribute("data-editor-key") || editor.id || "").trim();
    const key = stable ? "editor:" + stable : "editor:auto-" + nextEditorKey++;
    editorKeys.set(editor, key);
    return key;
  }

  function isRoleWrapper(element) {
    if (!element || element.nodeType !== 1) return false;
    try {
      return element.matches('[data-type="role"], .blue-block, [data-node-view-wrapper]');
    } catch {
      return false;
    }
  }

  function roleWrapper(element) {
    if (!element) return null;
    let current = element.nodeType === 1 ? element : element.parentElement;
    while (current && current !== root.document.body) {
      if (isRoleWrapper(current)) return current;
      current = current.parentElement;
    }
    return isRoleWrapper(current) ? current : null;
  }

  function getRoleElements(editor) {
    if (!editor || !editor.querySelectorAll) return [];
    const candidates = new Set();
    for (const selector of ['[data-type="role"]', ".blue-block", "[data-node-view-wrapper]"]) {
      for (const element of editor.querySelectorAll(selector)) candidates.add(element);
    }
    return [...candidates].filter((element) => {
      if (!element.isConnected) return false;
      for (const other of candidates) {
        if (other !== element && other.contains(element)) return false;
      }
      return true;
    });
  }

  function roleIdentity(element) {
    const wrapper = roleWrapper(element) || element;
    if (!wrapper) return null;
    const id = text(wrapper.getAttribute && wrapper.getAttribute("data-id")).trim();
    const label = text(wrapper.getAttribute && wrapper.getAttribute("data-label")).trim()
      || text(wrapper.textContent).replace(/\s+/g, " ").trim();
    if (!id && !label) return null;
    return {
      id,
      label,
      text: label,
      confidence: id ? "dom-id" : "label-only",
      element: wrapper
    };
  }

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    try {
      const style = root.getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden";
    } catch {
      return true;
    }
  }

  function isOrdinaryTextNode(node, editor) {
    if (!node || node.nodeType !== 3 || !node.parentElement) return false;
    if (!editor.contains(node) || roleWrapper(node)) return false;
    if (node.parentElement.closest("script,style,noscript,template,svg")) return false;
    return isVisible(editor);
  }

  function findTextMatches(editor, query) {
    const needle = text(query);
    if (!editor || !needle || !isRichEditor(editor)) return [];
    const matches = [];
    const doc = editor.ownerDocument || root.document;
    const walker = doc.createTreeWalker(editor, 4);
    let node;
    while ((node = walker.nextNode())) {
      if (!isOrdinaryTextNode(node, editor)) continue;
      const value = text(node.nodeValue);
      let from = 0;
      while (from <= value.length - needle.length) {
        const index = value.indexOf(needle, from);
        if (index < 0) break;
        matches.push({ node, start: index, end: index + needle.length, editor });
        from = index + needle.length;
      }
    }
    return matches;
  }

  function textCount(editor, query) {
    return findTextMatches(editor, query).length;
  }

  function allRoleIdentities(editor) {
    return getRoleElements(editor).map(roleIdentity).filter(Boolean);
  }

  function pathToNode(node, rootElement) {
    const path = [];
    let current = node;
    while (current && current !== rootElement && current.parentNode) {
      let index = 0;
      for (let sibling = current; sibling.previousSibling; sibling = sibling.previousSibling) index += 1;
      path.unshift(index);
      current = current.parentNode;
    }
    return path.join(".");
  }

  function locationFingerprint(editor, node, start, end) {
    return editorKey(editor) + "|" + pathToNode(node, editor) + "|" + start + "|" + end;
  }

  function contextFingerprint(editor, match) {
    if (!match || !match.node) return "";
    const value = text(match.node.nodeValue);
    const before = value.slice(Math.max(0, match.start - 48), match.start);
    const after = value.slice(match.end, match.end + 48);
    return editorKey(editor) + "|" + before + "|" + after;
  }

  function visibleLiteral(editor) {
    return Boolean(editor && /<blue\b/i.test(text(editor.innerText || editor.textContent)));
  }

  function snapshot(editor, query) {
    const matches = findTextMatches(editor, query);
    return {
      editorKey: editorKey(editor),
      queryCount: matches.length,
      text: text(editor && (editor.innerText || editor.textContent)),
      roles: allRoleIdentities(editor).map((role) => ({
        id: role.id,
        label: role.label,
        text: role.text,
        confidence: role.confidence
      })),
      literalTagVisible: visibleLiteral(editor),
      roleCount: getRoleElements(editor).length
    };
  }

  function locateRoleNear(editor, expected, beforeRoles) {
    const roles = allRoleIdentities(editor);
    const previous = Array.isArray(beforeRoles) ? beforeRoles : [];
    const candidates = roles.filter((role) => role.id === expected.id && role.label === expected.label);
    if (candidates.length !== 1) return null;
    const priorKey = previous.map((role) => role.id + "\u0000" + role.label).join("|");
    const currentKey = roles.map((role) => role.id + "\u0000" + role.label).join("|");
    return {
      role: candidates[0],
      identityDelta: currentKey === priorKey ? 0 : 1,
      locationFingerprint: editorKey(editor) + "|" + roles.indexOf(candidates[0])
    };
  }

  function describe(editor) {
    return {
      editorKey: editorKey(editor),
      connected: Boolean(editor && editor.isConnected),
      rich: isRichEditor(editor),
      roleCount: getRoleElements(editor).length
    };
  }

  return {
    contextFingerprint,
    describe,
    editorKey,
    findTextMatches,
    getEditors,
    getRoleElements,
    isRichEditor,
    isSupportedOrigin,
    locateRoleNear,
    locationFingerprint,
    roleIdentity,
    snapshot,
    textCount,
    visibleLiteral
  };
});
