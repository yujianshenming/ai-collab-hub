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

    /**
     * Role nodes rendered by the host.
     *
     * Verified against the live Polymas teacher platform: a role is a
     * ProseMirror `roleBlock` inline atom (attrs type/label/id, parseDOM tag
     * `blue`) drawn by a NodeView, so the DOM is a wrapper element that is NOT
     * a `<blue>` tag and whose rendered text comes from the label attribute -
     * there is no text node inside the document's node to walk.
     *
     * Detection therefore matches the serialised marker first, then the class
     * the host's NodeView uses.
     */
    function roleElements() {
      try {
        // Several independent markers, because the live host's NodeView wrapper
        // was observed to carry `.blue-block` and `data-node-view-wrapper` while
        // `data-type="role"` could not be confirmed on the wrapper itself.
        const found = new Set();
        for (const sel of ['[data-type="role"]', '.blue-block', '[data-node-view-wrapper]']) {
          try {
            for (const el of document.querySelectorAll(sel)) found.add(el);
          } catch {}
        }
        // An outer wrapper and an inner marker element can both match; keep the
        // outermost one so the atom is replaced as a unit.
        return [...found].filter((el) => {
          if (!el.isConnected) return false;
          for (const other of found) {
            if (other !== el && other.contains(el)) return false;
          }
          return true;
        });
      } catch {
        return [];
      }
    }

    /** The host wrapper element for a role element (the atom's outer DOM node). */
    function roleWrapper(element) {
      if (!element) return null;
      try {
        return element.closest('[data-node-view-wrapper], [data-type="role"]') || element;
      } catch {
        return element;
      }
    }

    function roleLabelOf(element) {
      const wrapper = roleWrapper(element);
      if (!wrapper) return "";
      const attr = wrapper.getAttribute?.("data-label");
      if (attr) return String(attr).trim();
      const text = String(wrapper.textContent || "").trim();
      if (text) return text;
      const inner = wrapper.querySelector?.("span");
      return inner ? String(inner.textContent || "").trim() : "";
    }

    /**
     * Identity of a role element. The live host renders the NodeView without a
     * data-id on the wrapper, so when the attribute is absent the label is used
     * as the query key instead; identity is never invented.
     */
    function roleIdentityOf(element) {
      const wrapper = roleWrapper(element);
      if (!wrapper) return null;
      const id = String(wrapper.getAttribute?.("data-id") || "").trim();
      const label = roleLabelOf(wrapper);
      if (!label && !id) return null;
      return { id, label, text: label, element: wrapper };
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
     *
     * Deliberately no `execCommand('insertHTML')` fallback: it is not reliable in
     * modern Chromium and, when it does run, it inserts the tag as text. The
     * caller verifies the DOM afterwards and rolls back a failed attempt.
     */
    function insertHtmlViaEditor(editor, html, plainText) {
      if (!editor || !html) return false;
      try {
        editor.focus?.({ preventScroll: true });
        const transfer = new DataTransfer();
        transfer.setData("text/html", html);
        transfer.setData("text/plain", plainText || html);
        editor.dispatchEvent(new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: transfer
        }));
        return true;
      } catch {
        return false;
      }
    }

    function editorFor(node) {
      return node?.parentElement?.closest?.("[contenteditable]")
        || node?.closest?.("[contenteditable]")
        || null;
    }

    /** The schema node type that carries roles, if the editor exposes one. */
    function roleNodeTypeOf(view) {
      try {
        return view.state.schema.nodes.roleBlock
          || Object.values(view.state.schema.nodes).find((t) => /role/i.test(t.name))
          || null;
      } catch {
        return null;
      }
    }

    /**
     * The editor's own EditorView, if reachable. Tiptap exposes it on the editor
     * element as `editor.view`; raw ProseMirror keeps it on the view descriptor.
     */
    function editorViewFor(element) {
      const candidates = [];
      let el = element;
      for (let depth = 0; el && depth < 4; depth += 1) {
        if (el.editor?.view?.state?.doc) candidates.push(el.editor.view);
        if (el.editorView?.state?.doc) candidates.push(el.editorView);
        if (el.pmViewDesc?.view?.state?.doc) candidates.push(el.pmViewDesc.view);
        el = el.parentElement;
      }
      return candidates.find((v) => roleNodeTypeOf(v)) || null;
    }

    /**
     * Document position of a role node, found through the editor's own document by
     * identity. DOM position arithmetic is unreliable for inline atoms whose
     * rendered node is the atom itself.
     */
    function rolePosInDoc(view, wrapper) {
      if (!view || !wrapper) return -1;
      try {
        let hit = -1;
        view.state.doc.descendants((node, pos) => {
          if (hit >= 0) return false;
          if (node.type?.name !== roleNodeTypeOf(view)?.name) return true;
          let dom = null;
          try { dom = view.nodeDOM(pos); } catch {}
          const element = dom && dom.nodeType === 1 ? dom : (dom?.parentElement || null);
          if (element && (element === wrapper || element.contains(wrapper) || wrapper.contains(element))) {
            hit = pos;
            return false;
          }
          return true;
        });
        return hit;
      } catch {
        return -1;
      }
    }

    /** Attribute name a schema node type uses for a given semantic field. */
    function roleAttrName(nodeType, wanted) {
      try {
        const keys = Object.keys(nodeType.spec?.attrs || {});
        const exact = keys.find((k) => k.toLowerCase() === wanted);
        if (exact) return exact;
        return keys.find((k) => k.toLowerCase().includes(wanted)) || wanted;
      } catch {
        return wanted;
      }
    }

    /**
     * Attributes for the target role. The document is the only authority: a role
     * the user pasted may omit an id, but the same role already present in the
     * document carries one. A role absent from the document is refused rather
     * than guessed at, and no id is ever invented.
     */
    function resolveTargetRole(view) {
      const nodeType = roleNodeTypeOf(view);
      if (!nodeType || !roleTarget) return null;
      const idKey = roleAttrName(nodeType, "id");
      const labelKey = roleAttrName(nodeType, "label");
      const typeKey = roleAttrName(nodeType, "type");
      let sample = null;
      try {
        view.state.doc.descendants((node) => {
          if (sample) return false;
          if (node.type.name !== nodeType.name) return true;
          if (String(node.attrs?.[labelKey] || "").trim() === roleTarget.label) {
            sample = { ...node.attrs };
            return false;
          }
          return true;
        });
      } catch {}
      if (!sample) return null;
      const attrs = { ...sample, [labelKey]: roleTarget.label };
      if (typeKey && !attrs[typeKey]) attrs[typeKey] = "role";
      // Kept only when the document's own sample has no id to offer.
      if (!String(sample[idKey] || "").trim() && roleTarget.id) attrs[idKey] = roleTarget.id;
      return { nodeType, attrs };
    }

    // --- match highlighting -------------------------------------------------
    // Uses the CSS Custom Highlight API so the page's own DOM is never modified:
    // no wrapper elements are inserted, which matters because the editor owns a
    // schema and rejects foreign nodes.
    const HIGHLIGHT_NAME = "personal-workbench-find";
    const HIGHLIGHT_STYLE_ID = "personal-workbench-find-highlight-style";

    function highlightApiAvailable() {
      try {
        return typeof Highlight === "function" && Boolean(CSS && CSS.highlights);
      } catch {
        return false;
      }
    }

    function ensureHighlightStyle() {
      try {
        if (document.getElementById(HIGHLIGHT_STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = HIGHLIGHT_STYLE_ID;
        // Orange, to match the workbench's find affordance.
        style.textContent =
          `::highlight(${HIGHLIGHT_NAME}){background-color:#FFA33D;color:#1f1300;}` +
          `::highlight(${HIGHLIGHT_NAME}-current){background-color:#FF7A00;color:#1f1300;}`;
        (document.head || document.documentElement).appendChild(style);
      } catch {}
    }

    /** Ranges covering one match. A role wrapper is box-like; text is inline. */
    function rangesForMatch(match) {
      const ranges = [];
      if (!match) return ranges;
      try {
        if (match.kind === "role") {
          const el = match.element;
          if (!el || !el.isConnected) return ranges;
          const range = document.createRange();
          range.selectNode(el);
          ranges.push(range);
          return ranges;
        }
        if (match.kind === "text" && match.node?.isConnected) {
          const range = document.createRange();
          range.setStart(match.node, match.start);
          range.setEnd(match.node, match.end);
          ranges.push(range);
        }
      } catch {}
      return ranges;
    }

    /**
     * Mark ONLY the active match, so the panel shows where the user currently is
     * rather than colouring the whole document. Called with no index to clear.
     */
    function paintMatches(matches, currentIndex) {
      if (!highlightApiAvailable()) return false;
      try {
        CSS.highlights.delete(HIGHLIGHT_NAME);
        CSS.highlights.delete(`${HIGHLIGHT_NAME}-current`);
        if (!matches.length) return true;
        const ranges = rangesForMatch(matches[currentIndex]);
        if (!ranges.length) return true;
        ensureHighlightStyle();
        CSS.highlights.set(`${HIGHLIGHT_NAME}-current`, new Highlight(...ranges));
        return true;
      } catch {
        return false;
      }
    }

    function clearHighlights() {
      if (!highlightApiAvailable()) return;
      try {
        CSS.highlights.delete(HIGHLIGHT_NAME);
        CSS.highlights.delete(`${HIGHLIGHT_NAME}-current`);
      } catch {}
    }

    /**
     * Is this text node rendered chrome inside a role node's NodeView rather than
     * document text? Such text is not a searchable match of its own.
     */
    function insideRoleNode(node) {
      try {
        return Boolean(node?.parentElement?.closest?.('[data-type="role"], .blue-block, [data-node-view-wrapper]'));
      } catch {
        return false;
      }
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

      // Role nodes are collected separately: on the live host they are NodeView
      // atoms whose document node holds no text, so a text walker never sees
      // them. Their rendered label lives on the wrapper element instead.
      const roleSkip = new Set();
      roleElements().forEach((element) => {
        const wrapper = roleWrapper(element);
        if (!wrapper || skipSet?.has(wrapper) || roleSkip.has(wrapper)) return;
        roleSkip.add(wrapper);
        // The wrapper itself is contenteditable="false" (it is a NodeView), so
        // membership of an editor is decided by the enclosing contenteditable.
        if (!editorFor(wrapper)) return;
        const identity = roleIdentityOf(wrapper);
        if (!identity) return;
        // Identity first: a role id finds every reference to that role even when
        // the display label differs, and the label finds it by what is on screen.
        const hit = (identity.id && identity.id === query) || identity.label === query;
        if (!hit) return;
        matches.push({
          kind: "role",
          element: wrapper,
          node: wrapper,
          start: 0,
          end: 0,
          editable: true,
          isRole: true,
          // The live host renders the NodeView without data-id, so an empty id is
          // normal; role membership is carried by `kind`/`isRole`, never by the id
          // being non-empty.
          roleId: identity.id,
          roleLabel: identity.label,
          roleText: identity.text
        });
      });

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (!visibleTextNode(node)) continue;
        if (skipSet?.has(node)) continue;
        const text = String(node.nodeValue || "");
        // Text inside a role NodeView is rendered chrome, not a searchable match.
        if (insideRoleNode(node)) continue;
        for (const position of positions(text)) {
          matches.push({
            kind: "text",
            node,
            start: position.start,
            end: position.end,
            editable: editableTextNode(node),
            roleId: "",
            roleLabel: "",
            roleText: ""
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
     * Did the write actually produce a role node instead of leaving the tag as
     * visible text? Checked against the DOM because a "the editor consumed the
     * paste" signal is not the same as "a node exists" - a handler can consume
     * the event and still emit the tag as literal text.
     */
    /** Record why a structured write failed, so the caller can report it honestly. */
    function noteRoleFailure(kind) {
      if (!state.roleFailure) state.roleFailure = kind;
    }

    function roleNodeCountIn(editor) {
      try {
        return editor.querySelectorAll(`${ROLE_TAG}[data-type="${ROLE_DATA_TYPE}"]`).length;
      } catch {
        return 0;
      }
    }

    /** Visible tag text anywhere in the document, i.e. the failure signature. */
    function hasVisibleTagLiteral() {
      try {
        return String(document.body?.innerText || "").includes(`<${ROLE_TAG}`);
      } catch {
        return false;
      }
    }

    function removeInsertedLiteral(editor, html) {
      // A rejected paste can still leave the tag as text; take it back out so a
      // failed attempt does not corrupt the document.
      try {
        const plain = String(html).replace(/<[^>]*>/g, "");
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const value = String(node.nodeValue || "");
          if (!value.includes(`<${ROLE_TAG}`)) continue;
          node.nodeValue = value
            .replace(new RegExp(`<${ROLE_TAG}[^>]*>[\\s\\S]*?</${ROLE_TAG}>`, "gi"), "")
            .replace(new RegExp(`<${ROLE_TAG}[^>]*>`, "gi"), "")
            .replace(new RegExp(plain, "g"), "");
          return true;
        }
      } catch {}
      return false;
    }

    function findRoleById(editor, id) {
      try {
        return [...editor.querySelectorAll('[data-type="role"], .blue-block')]
          .find((n) => String(n.getAttribute("data-id") || "") === id) || null;
      } catch {
        return null;
      }
    }

    /**
     * Undo a write that did not produce a role node.
     *
     * A model-owning editor re-renders from its own document, so rebuilding the
     * tag in the DOM is futile - the next render erases it. The editor's own undo
     * is the only durable way back, and it is verified to work on the live host.
     */
    function undoFailedWrite(editor) {
      if (!editor) return false;
      try {
        editor.focus?.({ preventScroll: true });
        document.execCommand("undo", false, null);
        return true;
      } catch {
        return false;
      }
    }

    /**
     * Role elements currently in the document, keyed for the verification below.
     */
    function roleSnapshot() {
      const ids = [];
      const labels = [];
      try {
        for (const el of roleElements()) {
          const id = String(el.getAttribute?.("data-id") || "").trim();
          if (id) ids.push(id);
          const label = roleLabelOf(el);
          if (label) labels.push(label);
        }
      } catch {}
      return { ids, labels };
    }

    function countOf(list, value) {
      let n = 0;
      for (const item of list) if (item === value) n += 1;
      return n;
    }

    /**
     * Re-point one whole role node at the target role.
     *
     * Verified against the live host: the node is a NodeView atom wrapper, so the
     * ENTIRE wrapper must be selected before pasting. Selecting only a text node
     * leaves the replacement landing inside the atom and shatters it into plain
     * text - that was the original defect.
     *
     * Only the reference changes: data-id and data-label come verbatim from the
     * tag the user pasted. Nothing is invented, and a malformed or same-role
     * target refuses rather than guessing.
     *
     * Success is decided from the DOM afterwards; a paste can be consumed and
     * still leave the tag as text, so a failed attempt is undone.
     */
    /**
     * Re-point one whole role node at the target role.
     *
     * Two write paths, in order of reliability against the live host:
     *
     *  1. The editor's own transaction. This is exact - it names the node by
     *     position and instantiates the target through the schema - and it is the
     *     only path that can be verified before it is applied.
     *  2. A paste of a complete role tag. Confirmed on the live host to rebuild a
     *     node when a user pastes the tag directly, so it is kept as a fallback,
     *     but it depends on the editor's paste plumbing and on the selection
     *     being read the way a real paste would.
     *
     * Only the reference changes. The target's id comes from the document's own
     * role of that name whenever it has one; nothing is invented, and a role the
     * document does not know is refused rather than guessed at.
     *
     * Success is decided from the DOM afterwards, and a failed attempt is undone.
     */
    function replaceRoleMatch(match) {
      const element = match.element || roleWrapper(match.node);
      if (!element || !element.isConnected) return false;
      if (!roleTarget) return false;
      const identity = roleIdentityOf(element);
      const sourceLabel = identity ? identity.label : "";
      const sourceId = identity ? identity.id : "";
      // Already the target: count it done so replace-all cannot spin on it.
      const sameRole = (roleTarget.id && sourceId && sourceId === roleTarget.id)
        || (sourceLabel && sourceLabel === roleTarget.label);
      if (sameRole) {
        if (match.skips) match.skips.add(element);
        return false;
      }
      const editor = editorFor(element);
      if (!editor) return false;
      const html = targetRoleHtml();
      if (!html) return false;

      const literalBefore = hasVisibleTagLiteral();
      const before = roleSnapshot();

      // --- path 1: the editor's own transaction ---------------------------
      let wrote = false;
      const view = editorViewFor(element);
      if (view) {
        const resolved = resolveTargetRole(view);
        const pos = resolved ? rolePosInDoc(view, element) : -1;
        if (resolved && pos >= 0) {
          try {
            const current = view.state.doc.nodeAt(pos);
            if (current && current.type.name === resolved.nodeType.name) {
              const tr = view.state.tr.replaceWith(
                pos,
                pos + current.nodeSize,
                resolved.nodeType.create(resolved.attrs)
              );
              view.dispatch(tr);
              wrote = true;
            }
          } catch {
            wrote = false;
          }
        } else if (!resolved) {
          // The document has no role by that name, so its identity is unknown.
          noteRoleFailure("unknown-role");
        }
      }

      // --- path 2: paste, when the transaction was unavailable or refused ---
      if (!wrote && !state.roleFailure) {
        try {
          editor.focus?.({ preventScroll: true });
          const range = document.createRange();
          // The whole atom wrapper, not a text node inside it.
          range.selectNode(element);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          insertHtmlViaEditor(editor, html, roleTarget.label);
        } catch {
          noteRoleFailure("ignored");
          if (match.skips) match.skips.add(element);
          return false;
        }
      }

      const after = roleSnapshot();
      const labelAppeared = countOf(after.labels, roleTarget.label) > countOf(before.labels, roleTarget.label);
      const sourceGone = sourceLabel ? countOf(after.labels, sourceLabel) < countOf(before.labels, sourceLabel) : true;
      const literalAppeared = !literalBefore && hasVisibleTagLiteral();
      if (labelAppeared && sourceGone && !literalAppeared) return true;

      // Failed: a write can still have replaced the node with plain text, which
      // silently destroys a reference. Take it back out and undo.
      removeInsertedLiteral(editor, html);
      undoFailedWrite(editor);
      if (!state.roleFailure) {
        if (literalAppeared) noteRoleFailure("literal");
        else if (element.isConnected) noteRoleFailure("ignored");
        else noteRoleFailure("no-node");
      }
      if (match.skips) match.skips.add(element);
      return false;
    }

    function replaceMatch(match) {
      try {
        if (!match?.editable) return false;
        if (match.kind === "role" || match.isRole) return replaceRoleMatch(match);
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

    /** Human-readable reason a structured write could not be completed. */
    function roleFailureMessage(kind, label) {
      const target = label ? `「${label}」` : "目标角色";
      if (kind === "unknown-role") {
        return `正文里找不到角色${target}，无法确定它的身份，所以没有改动。` +
          `请先在文档里引用一次该角色（或用平台的角色选单插入一次），再替换。`;
      }
      if (kind === "literal") {
        return `编辑器未把 ${target} 识别为角色节点：标签被当成普通文字写入了，已撤销。`;
      }
      if (kind === "ignored") {
        return `编辑器忽略了这次角色写入，原文未改动。`;
      }
      if (kind === "no-node") {
        return `写入未生成 ${target} 角色节点，原文未改动。`;
      }
      return `未能改到 ${target}：编辑器拒绝了这次节点写入。`;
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
        roleMatches: matches.filter((match) => match.kind === "role" || match.isRole).length,
        roleTarget: roleTarget ? { id: roleTarget.id, label: roleTarget.label } : null,
        currentIndex,
        ...extra
      };
    }

    if (action === "clear") {
      delete window[stateKey];
      clearHighlights();
      return { ok: true, action, query: "", totalMatches: 0, editableMatches: 0, currentIndex: -1 };
    }
    if (!query) {
      clearHighlights();
      return summary([]);
    }

    let matches = collectMatches();
    // Where the user currently is. With nothing chosen yet, land on the first
    // match so a search always marks something they can then step through.
    const activeIndex = () => {
      if (!matches.length) return -1;
      return state.currentIndex >= 0 && state.currentIndex < matches.length
        ? state.currentIndex
        : 0;
    };
    if (!matches.length) {
      paintMatches(matches, -1);
      return summary(matches, { error: "当前页面没有找到匹配文字" });
    }
    if (action === "inspect") {
      state.currentIndex = activeIndex();
      paintMatches(matches, state.currentIndex);
      return summary(matches);
    }

    if (action === "next" || action === "previous") {
      state.currentIndex = action === "next"
        ? (state.currentIndex + 1 + matches.length) % matches.length
        : (state.currentIndex - 1 + matches.length) % matches.length;
      paintMatches(matches, state.currentIndex);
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
      state.roleFailure = null;
      const replaced = replaceMatch(target);
      const roleFailure = state.roleFailure;
      state.roleFailure = null;
      matches = collectMatches();
      state.currentIndex = matches.length ? Math.min(index, matches.length - 1) : -1;
      paintMatches(matches, state.currentIndex);
      if (matches[state.currentIndex]) selectMatch(matches[state.currentIndex]);
      const failure = (target?.kind === "role" || target?.isRole) && roleTarget
        ? roleFailureMessage(roleFailure, roleTarget.label)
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
      state.roleFailure = null;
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
        } else if (next.kind !== "role" && !next.isRole) {
          // A plain-text match that cannot be written will never become writable.
          break;
        } else if (state.roleFailure) {
          // A structured write failed for a reason that will repeat for every
          // remaining reference, so stop instead of churning through them.
          break;
        }
      }
      const roleFailure = state.roleFailure;
      state.roleFailure = null;
      state.currentIndex = -1;
      matches = collectMatches();
      paintMatches(matches, state.currentIndex);
      const error = replacedCount
        ? ""
        : (roleFailure
          ? roleFailureMessage(roleFailure, roleTarget?.label)
          : (editableSeen === 0 ? "没有可替换的匹配文字" : "编辑器拒绝了这次节点写入"));
      return summary(matches, { replacedCount, error });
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
