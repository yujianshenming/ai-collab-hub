(function exposeFindReplaceHelpers(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else if (root) {
    root.workbenchFindReplace = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const ACTIONS = new Set(["inspect", "next", "previous", "replace", "replaceAll", "clear"]);
  const MAX_QUERY_LENGTH = 1000;
  const MAX_REPLACEMENT_LENGTH = 10000;

  // Role mentions are structured inline nodes, not styled text. The host format
  // serialises one as a self-describing tag pair; identity comes from data-id,
  // never from the colour or the display text.
  const ROLE_TAG = "blue";
  const ROLE_DATA_TYPE = "role";
  const ROLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

  function escapeHtmlText(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function escapeHtmlAttribute(value) {
    return escapeHtmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /**
   * Serialise one role mention into the host's tag form. Attribute order and
   * quoting deliberately match the host format; parsers can be order-sensitive
   * and a "prettier" rewrite risks failing to rebuild the node.
   */
  function serializeRoleMention(role = {}) {
    const id = String(role.id ?? "").trim();
    const label = String(role.label ?? "").trim();
    if (!ROLE_ID_PATTERN.test(id) || !label) return "";
    const text = String(role.text ?? label).trim() || label;
    return `<${ROLE_TAG} data-type="${ROLE_DATA_TYPE}" data-id="${escapeHtmlAttribute(id)}" data-label="${escapeHtmlAttribute(label)}">${escapeHtmlText(text)}</${ROLE_TAG}>`;
  }

  /**
   * Read a role mention out of a serialised tag pair. Returns null when the
   * value is ordinary text, so callers fall back to plain-text replacement.
   *
   * Parsed with a strict full-string match rather than DOMParser: the host
   * format is exact, and a strict match keeps malformed or partial paste
   * attempts from being treated as a role reference.
   */
  function parseRoleMention(value) {
    const raw = String(value ?? "").trim();
    if (!raw || raw.length > MAX_REPLACEMENT_LENGTH) return null;
    const match = new RegExp(
      `^<${ROLE_TAG}\\s+([^>]*)>([\\s\\S]*)</${ROLE_TAG}>$`,
      "i"
    ).exec(raw);
    if (!match) return null;
    const attrs = {};
    const attrPattern = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/g;
    let attr;
    while ((attr = attrPattern.exec(match[1])) !== null) {
      attrs[attr[1].toLowerCase()] = attr[2];
    }
    if (String(attrs["data-type"] || "") !== ROLE_DATA_TYPE) return null;
    const id = String(attrs["data-id"] || "").trim();
    const label = String(attrs["data-label"] || "").trim();
    if (!ROLE_ID_PATTERN.test(id) || !label) return null;
    // Nested tags inside the pair mean this is not a single clean node.
    const rawText = String(match[2] ?? "");
    if (rawText.includes("<")) return null;
    const decoded = rawText
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .trim();
    return { id, label, text: decoded || label };
  }

  function normalizeFindReplaceRequest(input = {}) {
    const request = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const action = ACTIONS.has(request.action) ? request.action : "inspect";
    const replacement = String(request.replacement ?? "").slice(0, MAX_REPLACEMENT_LENGTH);
    // A replacement that is itself a role tag means "re-point this reference at
    // that role", which must go through the editor's parser, not the text layer.
    const roleTarget = parseRoleMention(replacement);
    return {
      action,
      query: String(request.query ?? "").slice(0, MAX_QUERY_LENGTH),
      replacement,
      roleTarget: roleTarget ? { id: roleTarget.id, label: roleTarget.label } : null
    };
  }

  // The function is serialized and executed only after an explicit user action
  // in the active webview. It returns counts and selection state, never page text.
  function guestFindReplace(request = {}) {
    const stateKey = "__personalWorkbenchFindReplaceState";
    const action = String(request.action || "inspect");
    const query = String(request.query || "");
    const replacement = String(request.replacement || "");
    const roleTarget = request && typeof request.roleTarget === "object" && request.roleTarget
      && /^[A-Za-z0-9_-]{1,64}$/.test(String(request.roleTarget.id || ""))
      && String(request.roleTarget.label || "").trim()
      ? { id: String(request.roleTarget.id), label: String(request.roleTarget.label).trim() }
      : null;
    const state = window[stateKey] || { query: "", currentIndex: -1 };
    if (state.query !== query) {
      state.query = query;
      state.currentIndex = -1;
    }
    window[stateKey] = state;

    const ROLE_TAG = "blue";
    const ROLE_DATA_TYPE = "role";

    function isVisible(element) {
      if (!element || !element.isConnected) return false;
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
      return element.getClientRects().length > 0;
    }

    /** The nearest structured inline role node wrapping this text node, if any. */
    function roleNodeFor(node) {
      const element = node?.parentElement?.closest?.(`${ROLE_TAG}[data-type="${ROLE_DATA_TYPE}"]`);
      return element && element.isConnected ? element : null;
    }

    /** Role identity of the node wrapping this text node, or null for plain text. */
    function roleOf(node) {
      const element = roleNodeFor(node);
      if (!element) return null;
      const id = String(element.getAttribute("data-id") || "").trim();
      const label = String(element.getAttribute("data-label") || "").trim();
      if (!id || !label) return null;
      return { id, label, text: String(element.textContent || ""), element };
    }

    function escapeHtmlText(value) {
      return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function escapeHtmlAttribute(value) {
      return escapeHtmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    /** Host-format tag pair for the target role; empty when the target is unusable. */
    function targetRoleHtml() {
      if (!roleTarget) return "";
      return `<${ROLE_TAG} data-type="${ROLE_DATA_TYPE}"` +
        ` data-id="${escapeHtmlAttribute(roleTarget.id)}"` +
        ` data-label="${escapeHtmlAttribute(roleTarget.label)}">` +
        `${escapeHtmlText(roleTarget.label)}</${ROLE_TAG}>`;
    }

    /**
     * Insert HTML through the editor's own paste path so a schema-owning editor
     * (ProseMirror/Tiptap) rebuilds a real node. Writing a text node straight
     * into the DOM instead would either be rejected on the next render or leave
     * a visible tag literal behind.
     */
    function insertHtmlViaEditor(editor, html, plainText) {
      if (!editor || !html) return false;
      try {
        editor.focus?.({ preventScroll: true });
      } catch {}
      let accepted = false;
      try {
        const transfer = new DataTransfer();
        transfer.setData("text/html", html);
        transfer.setData("text/plain", plainText || html);
        const event = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: transfer
        });
        editor.dispatchEvent(event);
        // A schema-owning editor consumes the paste (default prevented); one that
        // ignores it leaves the tag as literal text, which we must not keep.
        accepted = event.defaultPrevented;
      } catch {
        accepted = false;
      }
      if (!accepted) {
        try {
          accepted = document.execCommand("insertHTML", false, html);
        } catch {
          accepted = false;
        }
      }
      return accepted;
    }

    function editorFor(node) {
      return node?.parentElement?.closest?.("[contenteditable]") || null;
    }

    function searchableControl(element) {
      if (element?.tagName === "TEXTAREA") return true;
      const type = String(element?.type || "text").toLowerCase();
      return ["text", "search", "email", "url", "tel", "number"].includes(type);
    }

    function editableControl(element) {
      return Boolean(element && !element.disabled && !element.readOnly);
    }

    function editableTextNode(node) {
      const editor = node.parentElement?.closest?.("[contenteditable]");
      return Boolean(editor && editor.getAttribute("contenteditable") !== "false");
    }

    function visibleTextNode(node) {
      const parent = node.parentElement;
      const editor = parent?.closest?.("[contenteditable]");
      if (editor) {
        const style = window.getComputedStyle(editor);
        return editor.isConnected && editor.getAttribute("contenteditable") !== "false"
          && style.display !== "none" && style.visibility !== "hidden";
      }
      if (!parent || !isVisible(parent)) return false;
      if (parent.closest("script, style, noscript, template, svg")) return false;
      try {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length > 0;
      } catch {
        return false;
      }
    }

    function positions(text) {
      const found = [];
      if (!query) return found;
      let from = 0;
      while (from <= text.length - query.length) {
        const index = text.indexOf(query, from);
        if (index < 0) break;
        found.push({ start: index, end: index + query.length });
        from = index + query.length;
      }
      return found;
    }

    function collectMatches(skips) {
      if (!query || !document.body) return [];
      const skipSet = skips instanceof Set ? skips : null;
      const matches = [];
      document.querySelectorAll("textarea, input").forEach((element) => {
        if (!searchableControl(element) || !isVisible(element)) return;
        if (skipSet?.has(element)) return;
        const value = String(element.value || "");
        for (const position of positions(value)) {
          matches.push({
            kind: "control",
            element,
            start: position.start,
            end: position.end,
            editable: editableControl(element)
          });
        }
      });

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (!visibleTextNode(node)) continue;
        if (skipSet?.has(node)) continue;
        const text = String(node.nodeValue || "");
        const role = roleOf(node);
        // A role node carries its identity in data-id, so a role query matches
        // every reference to that role even when each one is displayed with a
        // different label ("陈教授" / "他" / "该角色").
        const roleHit = role && role.id === query;
        const nodePositions = roleHit && !text.includes(query)
          ? [{ start: 0, end: text.length }]
          : positions(text);
        for (const position of nodePositions) {
          matches.push({
            kind: "text",
            node,
            start: position.start,
            end: position.end,
            editable: editableTextNode(node),
            roleId: role ? role.id : "",
            roleLabel: role ? role.label : "",
            roleText: role ? role.text : ""
          });
        }
      }
      return matches.slice(0, 5000);
    }

    function selectMatch(match) {
      if (!match) return false;
      try {
        if (match.kind === "control") {
          match.element.focus({ preventScroll: true });
          match.element.setSelectionRange(match.start, match.end);
          match.element.scrollIntoView({ block: "center", inline: "nearest" });
          return true;
        }
        const editor = match.node.parentElement?.closest?.("[contenteditable]");
        editor?.focus?.({ preventScroll: true });
        const range = document.createRange();
        range.setStart(match.node, match.start);
        range.setEnd(match.node, match.end);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        match.node.parentElement?.scrollIntoView?.({ block: "center", inline: "nearest" });
        return true;
      } catch {
        return false;
      }
    }

    function setControlValue(element, value) {
      const prototype = Object.getPrototypeOf(element);
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
      if (descriptor?.set) descriptor.set.call(element, value);
      else element.value = value;
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        inputType: "insertReplacementText",
        data: replacement
      }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    /**
     * Replace one whole role node by re-pointing it at the target role. The node
     * is removed and the target's tag pair is inserted through the editor's paste
     * path, so the editor rebuilds a real node instead of a tag literal.
     *
     * Only the reference changes: the target's data-id and data-label are taken
     * verbatim from what the user supplied. Nothing is ever invented, and an
     * absent or malformed target refuses the replacement rather than guessing.
     */
    function replaceRoleMatch(match) {
      const element = roleNodeFor(match.node);
      if (!element) return false;
      if (!roleTarget) return false;
      if (String(element.getAttribute("data-id") || "") === roleTarget.id) {
        // Already the target role: count it as done so the replace-all loop
        // cannot spin on a reference that is already correct.
        if (match.skips) match.skips.add(match.node);
        return false;
      }
      const editor = editorFor(match.node);
      if (!editor) return false;
      const html = targetRoleHtml();
      if (!html) return false;
      try {
        editor.focus?.({ preventScroll: true });
        const range = document.createRange();
        range.selectNode(element);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        const done = insertHtmlViaEditor(editor, html, roleTarget.label);
        if (!done && match.skips) match.skips.add(match.node);
        return done;
      } catch {
        if (match.skips) match.skips.add(match.node);
        return false;
      }
    }

    function replaceMatch(match) {
      try {
        if (!match?.editable) return false;
        if (match.roleId) return replaceRoleMatch(match);
        if (match.kind === "control") {
          const current = String(match.element.value || "");
          if (current.slice(match.start, match.end) !== query) return false;
          const next = `${current.slice(0, match.start)}${replacement}${current.slice(match.end)}`;
          setControlValue(match.element, next);
          const cursor = match.start + replacement.length;
          match.element.focus({ preventScroll: true });
          match.element.setSelectionRange(cursor, cursor);
          return true;
        }
        const current = String(match.node.nodeValue || "");
        if (current.slice(match.start, match.end) !== query) return false;
        const range = document.createRange();
        range.setStart(match.node, match.start);
        range.setEnd(match.node, match.end);
        range.deleteContents();
        let caretNode = match.node;
        let caretOffset = match.start;
        if (replacement) {
          const inserted = document.createTextNode(replacement);
          range.insertNode(inserted);
          caretNode = inserted;
          caretOffset = replacement.length;
        }
        const selection = window.getSelection();
        const caret = document.createRange();
        caret.setStart(caretNode, caretOffset);
        caret.collapse(true);
        selection?.removeAllRanges();
        selection?.addRange(caret);
        const editor = match.node.parentElement?.closest?.("[contenteditable]");
        editor?.dispatchEvent(new InputEvent("input", {
          bubbles: true,
          inputType: "insertReplacementText",
          data: replacement
        }));
        editor?.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      } catch {
        return false;
      }
    }

    function summary(matches, extra = {}) {
      const currentIndex = state.currentIndex >= 0 && state.currentIndex < matches.length
        ? state.currentIndex
        : -1;
      return {
        ok: true,
        action,
        query,
        totalMatches: matches.length,
        editableMatches: matches.filter((match) => match.editable).length,
        roleMatches: matches.filter((match) => match.roleId).length,
        roleTarget: roleTarget ? { id: roleTarget.id, label: roleTarget.label } : null,
        currentIndex,
        ...extra
      };
    }

    if (action === "clear") {
      delete window[stateKey];
      return { ok: true, action, query: "", totalMatches: 0, editableMatches: 0, currentIndex: -1 };
    }
    if (!query) return summary([]);

    let matches = collectMatches();
    if (action === "inspect") return summary(matches);
    if (!matches.length) return summary(matches, { error: "当前页面没有找到匹配文字" });

    if (action === "next" || action === "previous") {
      state.currentIndex = action === "next"
        ? (state.currentIndex + 1 + matches.length) % matches.length
        : (state.currentIndex - 1 + matches.length) % matches.length;
      selectMatch(matches[state.currentIndex]);
      return summary(matches);
    }

    if (action === "replace") {
      let index = state.currentIndex >= 0 && state.currentIndex < matches.length ? state.currentIndex : 0;
      if (!matches[index].editable) {
        const editableIndex = matches.findIndex((match, offset) => match.editable && offset >= index);
        index = editableIndex >= 0 ? editableIndex : matches.findIndex((match) => match.editable);
      }
      if (index < 0) return summary(matches, { error: "匹配文字不在可编辑区域" });
      state.currentIndex = index;
      const target = matches[index];
      const replaced = replaceMatch(target);
      matches = collectMatches();
      state.currentIndex = matches.length ? Math.min(index, matches.length - 1) : -1;
      if (matches[state.currentIndex]) selectMatch(matches[state.currentIndex]);
      const failure = target?.roleId && roleTarget
        ? `未能改到「${roleTarget.label}」：编辑器拒绝了这次节点写入`
        : "当前匹配已变化，请重新查找";
      return summary(matches, { replacedCount: replaced ? 1 : 0, error: replaced ? "" : failure });
    }

    if (action === "replaceAll") {
      // Re-scan after every single replacement. A schema-owning editor re-renders
      // from its own document on each transaction, which invalidates every other
      // match's text-node reference; a batch over the first snapshot would then
      // silently rewrite only the first match.
      const skips = new Set();
      let replacedCount = 0;
      let editableSeen = 0;
      const MAX_ATTEMPTS = 2000;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const pass = collectMatches(skips);
        const next = pass.find((match) => match.editable);
        if (!next) {
          // Nothing further is replaceable; remember whether any existed at all.
          if (attempt === 0) editableSeen = pass.length;
          break;
        }
        editableSeen += 1;
        next.skips = skips;
        if (replaceMatch(next)) {
          replacedCount += 1;
        } else if (!next.roleId) {
          // A plain-text match that cannot be written will never become writable.
          break;
        }
      }
      state.currentIndex = -1;
      matches = collectMatches();
      return summary(matches, {
        replacedCount,
        error: replacedCount ? "" : (editableSeen === 0 ? "没有可替换的匹配文字" : "编辑器拒绝了这次节点写入")
      });
    }

    return summary(matches);
  }

  function buildFindReplaceScript(input = {}) {
    const request = normalizeFindReplaceRequest(input);
    const serializedRequest = JSON.stringify(request);
    return `(() => {
      try {
        return (${guestFindReplace.toString()})(${serializedRequest});
      } catch (error) {
        return {
          ok: false,
          action: ${JSON.stringify(request.action)},
          query: ${JSON.stringify(request.query)},
          totalMatches: 0,
          editableMatches: 0,
          roleMatches: 0,
          roleTarget: ${JSON.stringify(request.roleTarget)},
          currentIndex: -1,
          error: String(error?.message || error || "页面查找执行失败").slice(0, 240)
        };
      }
    })()`;
  }

  return {
    buildFindReplaceScript,
    normalizeFindReplaceRequest,
    serializeRoleMention,
    parseRoleMention
  };
});
