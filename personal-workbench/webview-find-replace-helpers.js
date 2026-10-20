(function exposeFindReplaceHelpers(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else if (root) {
    root.workbenchFindReplace = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const ACTIONS = new Set([
    "inspect",
    "next",
    "previous",
    "replace",
    "replaceAll",
    "prepareRolePaste",
    "recheckRolePaste",
    "verifyRolePaste",
    "abortRolePaste",
    "clear"
  ]);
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

  function decodeHtmlEntities(value) {
    return String(value ?? "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }

  function parseRoleAttributes(source) {
    const attrs = {};
    const seen = new Set();
    const raw = String(source ?? "");
    let offset = 0;
    while (offset < raw.length) {
      const whitespace = /^\s*/.exec(raw.slice(offset))?.[0] || "";
      offset += whitespace.length;
      if (offset >= raw.length) break;
      const match = /^([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/.exec(raw.slice(offset));
      if (!match) return null;
      const name = match[1].toLowerCase();
      if (seen.has(name) || !["data-type", "data-id", "data-label"].includes(name)) return null;
      seen.add(name);
      attrs[name] = decodeHtmlEntities(match[2]);
      offset += match[0].length;
    }
    return seen.size === 3 ? attrs : null;
  }

  /**
   * Read a role mention out of a serialised tag pair. Returns null when the
   * value is ordinary text. Role-looking malformed strings are rejected by the
   * write path instead of being emitted as visible tag text.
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
      ""
    ).exec(raw);
    if (!match) return null;
    const attrs = parseRoleAttributes(match[1]);
    if (!attrs) return null;
    if (String(attrs["data-type"] || "") !== ROLE_DATA_TYPE) return null;
    const id = String(attrs["data-id"] || "").trim();
    const label = String(attrs["data-label"] || "").trim();
    if (!ROLE_ID_PATTERN.test(id) || !label) return null;
    // Nested tags inside the pair mean this is not a single clean node.
    const rawText = String(match[2] ?? "");
    if (rawText.includes("<")) return null;
    const decoded = decodeHtmlEntities(rawText).trim();
    return { id, label, text: decoded || label };
  }

  /**
   * Extract one role mention from clipboard data without treating arbitrary HTML
   * as a trusted replacement. The host normally exposes the custom <blue> node
   * in text/html; text/plain is retained only as a paste format and is never
   * trusted on its own or used as the success signal by the caller.
   */
  function parseRoleClipboard(input = {}) {
    const source = input && typeof input === "object" ? input : {};
    const html = String(source.html ?? "").slice(0, MAX_REPLACEMENT_LENGTH * 8);
    const plainText = String(source.text ?? "").slice(0, MAX_REPLACEMENT_LENGTH);
    const candidates = [];
    const tagPattern = /<blue\b[^>]*>[\s\S]*?<\/blue>/g;
    let match;
    while ((match = tagPattern.exec(html)) !== null) candidates.push(match[0]);
    const parsedHtml = candidates.length === 1 ? parseRoleMention(candidates[0]) : null;
    if (parsedHtml) {
      // HTML clipboard payloads may wrap the node in a paragraph/span, but
      // they must not carry a second visible text fragment alongside it.
      const visibleHtmlText = decodeHtmlEntities(
        html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ")
      ).replace(/\s+/g, " ").trim();
      if (visibleHtmlText !== String(parsedHtml.text || "").replace(/\s+/g, " ").trim()) return null;
      return {
        role: parsedHtml,
        html: candidates[0],
        text: plainText || candidates[0],
        source: "html"
      };
    }
    // A text-only serialization is deliberately rejected. It is indistinguish-
    // able from a tag copied out of the replacement field and would bypass the
    // platform's rich-text parser, which is the only trusted node source.
    return null;
  }

  function normalizeRoleTarget(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const id = String(value.id ?? "").trim();
    const label = String(value.label ?? "").trim();
    if (!ROLE_ID_PATTERN.test(id) || !label || label.length > MAX_REPLACEMENT_LENGTH) return null;
    return { id, label };
  }

  function normalizeFindReplaceRequest(input = {}) {
    const request = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const action = ACTIONS.has(request.action) ? request.action : "inspect";
    const replacement = String(request.replacement ?? "").slice(0, MAX_REPLACEMENT_LENGTH);
    // A replacement that is itself a role tag means "re-point this reference at
    // that role", which must go through the editor's parser, not the text layer.
    const roleTarget = normalizeRoleTarget(request.roleTarget) || parseRoleMention(replacement);
    return {
      action,
      query: String(request.query ?? "").slice(0, MAX_QUERY_LENGTH),
      replacement,
      roleTarget: roleTarget ? { id: roleTarget.id, label: roleTarget.label } : null,
      roleMode: request.roleMode === true
    };
  }

  // The function is serialized and executed only after an explicit user action
  // in the active webview. It returns counts and selection state, never page text.
  function guestFindReplace(request = {}) {
    const stateKey = "__personalWorkbenchFindReplaceState";
    const action = String(request.action || "inspect");
    const query = String(request.query || "");
    const replacement = String(request.replacement || "");
    const roleMode = request.roleMode === true;
    const looksLikeRoleTag = /<blue\b/i.test(replacement);
    const roleTarget = request && typeof request.roleTarget === "object" && request.roleTarget
      && /^[A-Za-z0-9_-]{1,64}$/.test(String(request.roleTarget.id || ""))
      && String(request.roleTarget.label || "").trim()
      ? { id: String(request.roleTarget.id), label: String(request.roleTarget.label).trim() }
      : null;
    const state = window[stateKey] || {
      query: "",
      currentIndex: -1,
      rolePastePlan: null,
      rolePasteObserved: 0,
      rolePasteTrusted: 0,
      rolePasteObserver: null
    };
    if (!state.rolePasteObserver && document?.addEventListener) {
      state.rolePasteObserver = (event) => {
        state.rolePasteObserved = Math.min(10000, Number(state.rolePasteObserved || 0) + 1);
        if (event?.isTrusted === true) state.rolePasteTrusted = Math.min(10000, Number(state.rolePasteTrusted || 0) + 1);
      };
      try { document.addEventListener("paste", state.rolePasteObserver, true); } catch { state.rolePasteObserver = null; }
    }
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

    // Diagnostics intentionally use bounded structural identifiers and hashes.
    // They never include page text, clipboard payloads, cookies, or tokens.
    function shortHash(value) {
      let hash = 2166136261;
      const input = String(value ?? "").slice(0, 2000);
      for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(16).padStart(8, "0");
    }

    function elementPath(root, element) {
      if (!root || !element || !root.contains(element)) return "";
      const parts = [];
      let current = element;
      for (let depth = 0; current && current !== root && depth < 8; depth += 1) {
        let index = 0;
        let sibling = current;
        while ((sibling = sibling.previousElementSibling)) index += 1;
        parts.unshift(`${String(current.tagName || "").toLowerCase()}:${index}`);
        current = current.parentElement;
      }
      return parts.join("/").slice(0, 180);
    }

    function editorKey(editor) {
      if (!editor) return "";
      try {
        const explicit = editor.id
          || editor.getAttribute("data-editor-id")
          || editor.getAttribute("data-node-view-wrapper");
        const root = document.body || document.documentElement;
        return String(explicit || elementPath(root, editor) || editor.tagName || "editor").slice(0, 180);
      } catch {
        return "editor";
      }
    }

    function selectionSnapshot(expectedEditor = null) {
      const active = document.activeElement;
      const snapshot = {
        activeTag: String(active?.tagName || "").toLowerCase().slice(0, 24),
        activeEditable: Boolean(active?.isContentEditable),
        editorKey: editorKey(expectedEditor),
        rangeCount: 0,
        collapsed: true,
        textLength: 0,
        textHash: "",
        inEditor: false,
        sameNode: false,
        startOffset: -1,
        endOffset: -1
      };
      try {
        const selection = window.getSelection?.();
        snapshot.rangeCount = Number(selection?.rangeCount || 0);
        if (!selection || !selection.rangeCount) return snapshot;
        const range = selection.getRangeAt(0);
        const anchorNode = selection.anchorNode;
        const focusNode = selection.focusNode;
        const owner = (node) => node?.nodeType === Node.ELEMENT_NODE
          ? node.closest?.("[contenteditable]")
          : node?.parentElement?.closest?.("[contenteditable]");
        const anchorEditor = owner(anchorNode);
        const focusEditor = owner(focusNode);
        snapshot.collapsed = Boolean(selection.isCollapsed || range.collapsed);
        snapshot.textLength = String(range.toString?.() || "").length;
        snapshot.textHash = shortHash(range.toString?.() || "");
        snapshot.inEditor = Boolean(expectedEditor && anchorEditor === expectedEditor && focusEditor === expectedEditor);
        snapshot.sameNode = Boolean(anchorNode && focusNode && anchorNode === focusNode);
        snapshot.startOffset = Number(range.startOffset ?? -1);
        snapshot.endOffset = Number(range.endOffset ?? -1);
      } catch {}
      return snapshot;
    }

    function selectionMatchesPlan(plan) {
      if (!plan?.editor || !plan.editor.isConnected || !plan.targetNode?.isConnected) {
        return { ok: false, code: "target-editor-disconnected", snapshot: selectionSnapshot(plan?.editor) };
      }
      const snapshot = selectionSnapshot(plan.editor);
      if (!snapshot.inEditor || snapshot.collapsed || !snapshot.sameNode) {
        return { ok: false, code: "selection-changed", snapshot };
      }
      try {
        const selection = window.getSelection?.();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const current = String(plan.targetNode.nodeValue || "");
        const fingerprint = [plan.query, current, plan.start, plan.end].join("\u0000");
        if (!range || range.startContainer !== plan.targetNode || range.endContainer !== plan.targetNode
          || range.startOffset !== plan.start || range.endOffset !== plan.end
          || current.slice(plan.start, plan.end) !== plan.query
          || fingerprint !== plan.matchFingerprint) {
          return { ok: false, code: "selection-changed", snapshot };
        }
      } catch {
        return { ok: false, code: "selection-changed", snapshot };
      }
      return { ok: true, code: "ok", snapshot };
    }

    function rolePasteDiagnostics(plan, extra = {}) {
      const selection = selectionSnapshot(plan?.editor);
      return {
        editorKey: editorKey(plan?.editor),
        editorConnected: Boolean(plan?.editor?.isConnected),
        selection: {
          activeTag: selection.activeTag,
          activeEditable: selection.activeEditable,
          rangeCount: selection.rangeCount,
          collapsed: selection.collapsed,
          inEditor: selection.inEditor,
          sameNode: selection.sameNode,
          textLength: selection.textLength,
          textHash: selection.textHash,
          startOffset: selection.startOffset,
          endOffset: selection.endOffset
        },
        pasteObserved: Number(state.rolePasteObserved || 0),
        pasteTrusted: Number(state.rolePasteTrusted || 0),
        ...extra
      };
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

    function richTextEditor(element) {
      if (!element) return false;
      const mode = String(element.getAttribute?.("contenteditable") || "").trim().toLowerCase();
      // Chromium's plaintext-only mode accepts a selection but cannot consume
      // the platform role markup as a schema node. Keep it out of the native
      // role-paste path while leaving ordinary text replacement compatible.
      return mode !== "false" && mode !== "plaintext-only";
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

    function plainEditableMatches(matches) {
      return matches.filter((match) => match.kind === "text"
        && match.editable
        && richTextEditor(editorFor(match.node)));
    }

    function roleDocumentContains(editor, target) {
      if (!editor || !target) return false;
      const view = editorViewFor(editor);
      if (view) {
        try {
          const nodeType = roleNodeTypeOf(view);
          const idKey = roleAttrName(nodeType, "id");
          const labelKey = roleAttrName(nodeType, "label");
          let found = false;
          view.state.doc.descendants((node) => {
            if (found || node.type?.name !== nodeType?.name) return !found;
            const id = String(node.attrs?.[idKey] || "").trim();
            const label = String(node.attrs?.[labelKey] || "").trim();
            if (id === target.id && label === target.label) found = true;
            return !found;
          });
          if (found) return true;
        } catch {}
      }
      try {
        return [...editor.querySelectorAll('[data-type="role"], .blue-block')].some((element) => {
          const identity = roleIdentityOf(element);
          return identity?.id === target.id && identity?.label === target.label;
        });
      } catch {
        return false;
      }
    }

    // Confirm that the role produced by the paste is adjacent to the caret the
    // editor left at the replacement site.  A count delta alone cannot detect a
    // paste that inserted a valid role elsewhere in the same editor.
    function roleAtPasteSelection(editor, target) {
      if (!editor || !target) return null;
      const view = editorViewFor(editor);
      if (view) {
        try {
          const nodeType = roleNodeTypeOf(view);
          const idKey = roleAttrName(nodeType, "id");
          const labelKey = roleAttrName(nodeType, "label");
          const selection = view.state.selection;
          const before = selection?.$from?.nodeBefore;
          const after = selection?.$from?.nodeAfter;
          const matches = (node) => Boolean(node
            && node.type?.name === nodeType?.name
            && String(node.attrs?.[idKey] || "").trim() === target.id
            && String(node.attrs?.[labelKey] || "").trim() === target.label);
          if (matches(before) || matches(after)) return true;
          return false;
        } catch {
          return null;
        }
      }
      try {
        const selection = window.getSelection?.();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!range || !selection?.isCollapsed) return null;
        let candidate = null;
        let node = range.startContainer;
        if (node?.nodeType === Node.TEXT_NODE) {
          candidate = node.previousSibling;
          node = node.parentElement;
        } else if (node?.nodeType === Node.ELEMENT_NODE) {
          candidate = node.childNodes?.[Math.max(0, range.startOffset - 1)] || null;
        }
        while (!candidate && node && node !== editor) {
          candidate = node.previousElementSibling;
          node = node.parentElement;
        }
        const candidateElement = candidate?.nodeType === Node.ELEMENT_NODE
          ? candidate
          : candidate?.parentElement;
        const wrapper = roleWrapper(candidateElement);
        if (!wrapper || !editor.contains(wrapper)) return false;
        const identity = roleIdentityOf(wrapper);
        return identity?.id === target.id && identity?.label === target.label;
      } catch {
        return null;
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
     * Roll back a definite failed native paste only while the same editor still
     * owns focus.  A pending verification never calls this function.  The
     * before/after counts are returned so the host can report an unconfirmed
     * rollback instead of claiming the user's document was restored.
     */
    function rollbackRolePaste(plan, failureCode) {
      const result = {
        attempted: false,
        commandAccepted: false,
        restored: false,
        failureCode: String(failureCode || "failed").slice(0, 48)
      };
      if (!plan?.editor?.isConnected) {
        result.reason = "target-editor-disconnected";
        return result;
      }
      const selection = selectionSnapshot(plan.editor);
      if (!selection.inEditor) {
        result.reason = "focus-moved";
        return result;
      }
      try {
        plan.editor.focus?.({ preventScroll: true });
        result.commandAccepted = document.execCommand("undo", false, null) !== false;
        result.attempted = true;
      } catch {
        result.attempted = true;
        result.reason = "undo-threw";
      }
      try {
        const afterRoles = roleSnapshot(plan.editor);
        const beforeTarget = countOf(plan.beforeRoles.identityKeys, JSON.stringify([plan.roleTarget.id, plan.roleTarget.label]));
        const afterTarget = countOf(afterRoles.identityKeys, JSON.stringify([plan.roleTarget.id, plan.roleTarget.label]));
        const afterTextMatches = collectMatches().filter((match) => match.kind === "text" && editorFor(match.node) === plan.editor).length;
        const literalPresent = hasVisibleTagLiteral();
        result.restored = afterTarget === beforeTarget
          && afterTextMatches === plan.beforeTextMatches
          && (plan.beforeLiteral || !literalPresent);
        if (!result.restored && !result.reason) result.reason = "rollback-unconfirmed";
      } catch {
        if (!result.reason) result.reason = "rollback-unconfirmed";
      }
      return result;
    }

    /**
     * Role elements currently in the document, keyed for the verification below.
     */
    function roleSnapshot(scopeEditor = null) {
      const ids = [];
      const labels = [];
      const identityKeys = [];
      const modelEditors = new Set();
      const modelViews = new Set();
      const addIdentity = (id, label) => {
        const normalizedId = String(id || "").trim();
        const normalizedLabel = String(label || "").trim();
        if (normalizedId) ids.push(normalizedId);
        if (normalizedLabel) labels.push(normalizedLabel);
        if (normalizedId && normalizedLabel) identityKeys.push(JSON.stringify([normalizedId, normalizedLabel]));
      };
      try {
        // Prefer the editor model when the host exposes it: live NodeView
        // wrappers may intentionally omit data-id/data-label from the DOM.
        document.querySelectorAll('[contenteditable="true"]').forEach((editor) => {
          if (scopeEditor && editor !== scopeEditor) return;
          const view = editorViewFor(editor);
          const nodeType = roleNodeTypeOf(view);
          if (!view || !nodeType) return;
          modelEditors.add(editor);
          if (modelViews.has(view)) return;
          modelViews.add(view);
          const idKey = roleAttrName(nodeType, "id");
          const labelKey = roleAttrName(nodeType, "label");
          view.state.doc.descendants((node) => {
            if (node.type?.name !== nodeType.name) return true;
            addIdentity(node.attrs?.[idKey], node.attrs?.[labelKey]);
            return true;
          });
        });
        for (const el of roleElements()) {
          const editor = editorFor(el);
          if (scopeEditor && editor !== scopeEditor) continue;
          if (editor && modelEditors.has(editor)) continue;
          const id = String(el.getAttribute?.("data-id") || "").trim();
          const label = roleLabelOf(el);
          addIdentity(id, label);
        }
      } catch {}
      return { ids, labels, identityKeys };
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
        // A validated role target must never fall through to the text writer.
        // The trusted renderer orchestrates a native paste for plain-text
        // matches; this guard prevents direct script callers from leaving a
        // visible <blue> tag literal behind.
        if (roleTarget || looksLikeRoleTag) return false;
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
        return `编辑器未把 ${target} 识别为角色节点：标签被当成普通文字写入了。`;
      }
      if (kind === "duplicate-role") {
        return `一次粘贴生成了多个 ${target} 角色节点，已停止后续替换。`;
      }
      if (kind === "identity-mismatch") {
        return `粘贴产生的角色身份与 ${target} 不一致，已停止后续替换。`;
      }
      if (kind === "original-not-reduced") {
        return `角色节点已出现但原文字没有减少，已停止后续替换。`;
      }
      if (kind === "multiple-text-changed") {
        return `一次操作改变了多处原文字，已停止后续替换。`;
      }
      if (kind === "target-location-mismatch") {
        return `角色身份正确但位置无法确认，已停止后续替换。`;
      }
      if (kind === "timeout") {
        return `等待编辑器确认 ${target} 角色超时，结果未确认。`;
      }
      if (kind === "target-editor-disconnected") {
        return "目标编辑器已失效，已停止替换。";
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
        roleMode,
        currentIndex,
        ...extra
      };
    }

    if (action === "clear") {
      try {
        if (state.rolePasteObserver) document.removeEventListener("paste", state.rolePasteObserver, true);
      } catch {}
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
    if (!matches.length && !["verifyRolePaste", "recheckRolePaste", "abortRolePaste"].includes(action)) {
      paintMatches(matches, -1);
      return summary(matches, { error: "当前页面没有找到匹配文字" });
    }
    if (action === "prepareRolePaste") {
      if (!roleMode || !roleTarget) {
        return summary(matches, { rolePasteReady: false, error: "请先读取一个真实的蓝色角色" });
      }
      const candidates = plainEditableMatches(matches);
      if (!candidates.length) {
        const hasControl = matches.some((match) => match.kind === "control" && match.editable);
        const hasPlaintextOnly = matches.some((match) => match.kind === "text"
          && match.editable
          && String(editorFor(match.node)?.getAttribute?.("contenteditable") || "").trim().toLowerCase() === "plaintext-only");
        return summary(matches, {
          rolePasteReady: false,
          error: hasControl || hasPlaintextOnly
            ? "角色粘贴只支持可编辑的富文本正文"
            : "没有可粘贴角色的普通文字匹配"
        });
      }
      const current = state.currentIndex >= 0 && state.currentIndex < matches.length
        ? state.currentIndex
        : -1;
      const target = candidates.find((match) => matches.indexOf(match) >= current) || candidates[0];
      const targetIndex = matches.indexOf(target);
      const editor = editorFor(target.node);
      const matchFingerprint = target.kind === "text"
        ? [query, String(target.node?.nodeValue || ""), target.start, target.end].join("\u0000")
        : "";
      if (!editor || !selectMatch(target)) {
        return summary(matches, {
          rolePasteReady: false,
          rolePasteStatus: "failed",
          failureCode: "selection-changed",
          diagnostics: rolePasteDiagnostics({ editor }, { failureCode: "selection-changed" }),
          error: "无法选中目标文字"
        });
      }
      const plan = {
        query,
        roleTarget,
        editor,
        targetNode: target.node,
        start: target.start,
        end: target.end,
        matchFingerprint,
        editorKey: editorKey(editor),
        beforeRoles: roleSnapshot(editor),
        beforeTextMatches: matches.filter((match) => match.kind === "text" && editorFor(match.node) === editor).length,
        beforeLiteral: hasVisibleTagLiteral(),
        preparedAt: Date.now()
      };
      const selected = selectionMatchesPlan(plan);
      if (!selected.ok) {
        return summary(matches, {
          rolePasteReady: false,
          rolePasteStatus: "failed",
          failureCode: selected.code,
          diagnostics: rolePasteDiagnostics(plan, { failureCode: selected.code }),
          error: "目标文字选区已变化，请重新定位后再试"
        });
      }
      state.currentIndex = targetIndex;
      state.rolePastePlan = plan;
      paintMatches(matches, targetIndex);
      return summary(matches, {
        currentIndex: targetIndex,
        rolePasteReady: true,
        rolePasteStatus: "prepared",
        rolePasteIndex: targetIndex,
        rolePasteFingerprint: shortHash(matchFingerprint),
        diagnostics: rolePasteDiagnostics(plan, { phase: "prepared" })
      });
    }
    if (action === "recheckRolePaste") {
      const plan = state.rolePastePlan;
      if (!plan || plan.query !== query || !roleTarget
        || plan.roleTarget.id !== roleTarget.id || plan.roleTarget.label !== roleTarget.label) {
        return summary(matches, {
          rolePasteReady: false,
          rolePasteStatus: "failed",
          failureCode: "no-plan",
          error: "没有待粘贴的角色选区"
        });
      }
      const selected = selectionMatchesPlan(plan);
      if (!selected.ok) {
        return summary(matches, {
          rolePasteReady: false,
          rolePasteRechecked: false,
          rolePasteStatus: "failed",
          failureCode: selected.code,
          diagnostics: rolePasteDiagnostics(plan, { phase: "recheck", failureCode: selected.code }),
          error: "目标文字选区已变化，未执行粘贴"
        });
      }
      return summary(matches, {
        rolePasteReady: true,
        rolePasteRechecked: true,
        rolePasteStatus: "rechecked",
        rolePasteFingerprint: shortHash(plan.matchFingerprint),
        diagnostics: rolePasteDiagnostics(plan, { phase: "rechecked" })
      });
    }
    if (action === "verifyRolePaste") {
      const plan = state.rolePastePlan;
      if (!plan || plan.query !== query || !roleTarget
        || plan.roleTarget.id !== roleTarget.id || plan.roleTarget.label !== roleTarget.label) {
        return summary(matches, {
          rolePasteVerified: false,
          rolePastePending: false,
          rolePasteStatus: "failed",
          failureCode: "no-plan",
          error: "没有待确认的角色粘贴操作"
        });
      }
      const editor = plan.editor?.isConnected ? plan.editor : null;
      if (!editor) {
        state.rolePastePlan = null;
        state.currentIndex = -1;
        return summary(matches, {
          rolePasteVerified: false,
          rolePastePending: false,
          rolePasteStatus: "failed",
          failureCode: "target-editor-disconnected",
          diagnostics: rolePasteDiagnostics(plan, { phase: "verify", failureCode: "target-editor-disconnected" }),
          error: "目标编辑器已失效，已停止替换"
        });
      }
      const afterRoles = roleSnapshot(editor);
      const targetCountBefore = countOf(plan.beforeRoles.labels, roleTarget.label);
      const targetCountAfter = countOf(afterRoles.labels, roleTarget.label);
      const targetIdentityKey = JSON.stringify([roleTarget.id, roleTarget.label]);
      const targetIdentityBefore = countOf(plan.beforeRoles.identityKeys, targetIdentityKey);
      const targetIdentityAfter = countOf(afterRoles.identityKeys, targetIdentityKey);
      const roleCountBefore = plan.beforeRoles.labels.length;
      const roleCountAfter = afterRoles.labels.length;
      const afterTextMatches = matches.filter((match) => match.kind === "text" && editorFor(match.node) === editor).length;
      const markerInEditor = editor
        ? roleElements().some((element) => element !== editor && editor.contains(element))
        : false;
      const literalPresent = hasVisibleTagLiteral();
      const roleInDocument = roleDocumentContains(editor, roleTarget);
      const locationEvidence = roleAtPasteSelection(editor, roleTarget);
      const locationConfirmed = locationEvidence === true;
      const verified = targetCountAfter === targetCountBefore + 1
        && targetIdentityAfter === targetIdentityBefore + 1
        && afterTextMatches === plan.beforeTextMatches - 1
        && markerInEditor
        && roleInDocument
        && locationConfirmed
        && !literalPresent;
      if (verified) {
        state.rolePastePlan = null;
        state.currentIndex = -1;
        paintMatches([], -1);
        const remaining = collectMatches();
        return summary(remaining, {
          rolePasteVerified: true,
          rolePastePending: false,
          rolePasteStatus: "verified",
          replacedCount: 1,
          diagnostics: rolePasteDiagnostics(plan, {
            phase: "verified",
            targetCountBefore,
            targetCountAfter,
            targetIdentityBefore,
            targetIdentityAfter,
            beforeTextMatches: plan.beforeTextMatches,
            afterTextMatches
          }),
          error: ""
        });
      }
      const targetDelta = targetCountAfter - targetCountBefore;
      const identityDelta = targetIdentityAfter - targetIdentityBefore;
      const textDelta = afterTextMatches - plan.beforeTextMatches;
      const failureCode = literalPresent && !plan.beforeLiteral
        ? "literal"
          : targetDelta > 1 || identityDelta > 1
            ? "duplicate-role"
          : roleCountAfter > roleCountBefore && !(targetDelta === 1 && identityDelta === 1)
            ? "identity-mismatch"
          : targetDelta === 1 && identityDelta === 1 && textDelta === -1 && !locationConfirmed
            ? "target-location-mismatch"
          : (targetDelta === 1 || identityDelta === 1) && textDelta === 0
            ? "original-not-reduced"
            : textDelta < -1
              ? "multiple-text-changed"
              : null;
      const diagnosticCounts = {
        phase: "verify",
        targetCountBefore,
        targetCountAfter,
        targetIdentityBefore,
        targetIdentityAfter,
        roleCountBefore,
        roleCountAfter,
        locationEvidence: locationConfirmed,
        beforeTextMatches: plan.beforeTextMatches,
        afterTextMatches,
        textDelta,
        failureCode: failureCode || "pending"
      };
      if (!failureCode) {
        return summary(matches, {
          rolePasteVerified: false,
          rolePastePending: true,
          rolePasteStatus: "pending",
          failureCode: "pending",
          diagnostics: rolePasteDiagnostics(plan, diagnosticCounts),
          error: ""
        });
      }
      const rollback = rollbackRolePaste(plan, failureCode);
      state.rolePastePlan = null;
      state.currentIndex = -1;
      const remaining = collectMatches();
      paintMatches(remaining, -1);
      return summary(remaining, {
        rolePasteVerified: false,
        rolePastePending: false,
        rolePasteStatus: "failed",
        replacedCount: 0,
        failureCode,
        rollback,
        diagnostics: rolePasteDiagnostics(plan, { ...diagnosticCounts, rollback }),
        error: `${roleFailureMessage(failureCode, roleTarget.label)}${rollback.restored ? " 已撤销本次写入。" : " 撤销状态未确认，请检查本处。"}`
      });
    }
    if (action === "abortRolePaste") {
      const plan = state.rolePastePlan;
      if (!plan) {
        return summary(matches, { rolePasteStatus: "cancelled", rolePastePending: false, error: "" });
      }
      state.rolePastePlan = null;
      state.currentIndex = -1;
      const remaining = collectMatches();
      paintMatches(remaining, -1);
      return summary(remaining, {
        rolePasteStatus: "cancelled",
        rolePastePending: false,
        failureCode: "cancelled",
        diagnostics: rolePasteDiagnostics(plan, { phase: "cancelled", failureCode: "cancelled" }),
        error: "角色粘贴已取消，结果未确认"
      });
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
          roleMode: ${JSON.stringify(request.roleMode)},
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
    parseRoleMention,
    parseRoleClipboard
  };
});
