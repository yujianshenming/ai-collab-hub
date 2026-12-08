(function exposeBlueRoleProseMirrorEngine(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleProseMirrorEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (root) => {
  const HIGHLIGHT_ALL = "blue-role-ext-find";
  const HIGHLIGHT_CURRENT = "blue-role-ext-find-current";
  const HIGHLIGHT_STYLE_ID = "blue-role-ext-find-highlight-style";
  const ROLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const editorKeys = new WeakMap();
  let nextEditorKey = 1;

  function text(value) {
    return String(value == null ? "" : value);
  }

  function isVisibleElement(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    try {
      const style = root && root.getComputedStyle ? root.getComputedStyle(el) : null;
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
      if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) {
        const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
        if (!rect || (rect.width === 0 && rect.height === 0)) return false;
      }
    } catch {}
    return true;
  }

  function isEditableElement(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    const mode = text(el.getAttribute && el.getAttribute("contenteditable")).toLowerCase();
    if (mode === "false" || mode === "plaintext-only") return false;
    if (el.hasAttribute && (el.hasAttribute("readonly") || el.hasAttribute("disabled"))) return false;
    return true;
  }

  function roleNodeTypeOf(view) {
    try {
      const nodes = view && view.state && view.state.schema && view.state.schema.nodes;
      if (!nodes) return null;
      if (nodes.roleBlock) return nodes.roleBlock;
      return Object.values(nodes).find((nodeType) => nodeType && /role/i.test(text(nodeType.name))) || null;
    } catch {
      return null;
    }
  }

  function roleAttrName(nodeType, wanted) {
    try {
      const keys = Object.keys((nodeType && nodeType.spec && nodeType.spec.attrs) || {});
      const lowerWanted = text(wanted).toLowerCase();
      const exact = keys.find((k) => k.toLowerCase() === lowerWanted);
      if (exact) return exact;
      if (lowerWanted === "label") {
        const nameMatch = keys.find((k) => k.toLowerCase() === "name" || k.toLowerCase().includes("label"));
        if (nameMatch) return nameMatch;
      }
      if (lowerWanted === "id") {
        const idMatch = keys.find((k) => k.toLowerCase().includes("id"));
        if (idMatch) return idMatch;
      }
      return keys.find((k) => k.toLowerCase().includes(lowerWanted)) || wanted;
    } catch {
      return wanted;
    }
  }

  function isValidView(candidate) {
    return Boolean(
      candidate
      && candidate.state
      && candidate.state.doc
      && candidate.state.schema
      && typeof candidate.dispatch === "function"
    );
  }

  function editorViewFor(element) {
    if (!element || element.nodeType !== 1) return null;
    const candidates = [];
    const seen = new Set();
    const pushCandidate = (candidate) => {
      if (!candidate || seen.has(candidate) || !isValidView(candidate)) return;
      seen.add(candidate);
      candidates.push(candidate);
    };
    const inspectEl = (el) => {
      if (!el) return;
      try {
        if (el.editor && el.editor.view) pushCandidate(el.editor.view);
        if (el.editorView) pushCandidate(el.editorView);
        if (el.pmViewDesc && el.pmViewDesc.view) pushCandidate(el.pmViewDesc.view);
      } catch {}
    };
    let current = element;
    for (let depth = 0; current && depth < 5; depth += 1) {
      inspectEl(current);
      current = current.parentElement;
    }
    if (!candidates.length && element.querySelector) {
      try {
        const inner = element.querySelector(".ProseMirror");
        if (inner) inspectEl(inner);
      } catch {}
    }
    return candidates.find((v) => Boolean(roleNodeTypeOf(v))) || candidates[0] || null;
  }

  function editorKeyFor(element, view) {
    const anchor = (view && view.dom) || element;
    if (!anchor) return "";
    const existing = editorKeys.get(anchor);
    if (existing) return existing;
    const stable = text(
      (anchor.getAttribute && (anchor.getAttribute("data-editor-key") || anchor.id))
      || (element && element.getAttribute && (element.getAttribute("data-editor-key") || element.id))
      || ""
    ).trim();
    const key = stable ? "pm:" + stable : "pm:auto-" + nextEditorKey++;
    editorKeys.set(anchor, key);
    return key;
  }

  function getProseMirrorEditors(doc) {
    const documentLike = doc || (root && root.document);
    if (!documentLike || !documentLike.querySelectorAll) return [];
    const elements = new Set();
    for (const selector of ["[contenteditable]", ".ProseMirror"]) {
      let found = [];
      try { found = [...documentLike.querySelectorAll(selector)]; } catch {}
      for (const el of found) elements.add(el);
    }
    const entries = [];
    const seenViews = new Set();
    for (const el of elements) {
      if (!isEditableElement(el) || !isVisibleElement(el)) continue;
      const view = editorViewFor(el);
      if (!view || seenViews.has(view)) continue;
      if (view.editable === false) continue;
      seenViews.add(view);
      const dom = view.dom || el;
      const roleType = roleNodeTypeOf(view);
      entries.push({
        key: editorKeyFor(dom, view),
        dom,
        view,
        roleType,
        supportsRoles: Boolean(roleType)
      });
    }
    return entries;
  }

  function extractRoleFromNode(node, roleType) {
    if (!node || !roleType || !node.type || node.type.name !== roleType.name) return null;
    const attrs = node.attrs && typeof node.attrs === "object" ? node.attrs : {};
    const idKey = roleAttrName(roleType, "id");
    const labelKey = roleAttrName(roleType, "label");
    const typeKey = roleAttrName(roleType, "type");
    const id = text(attrs[idKey]).trim();
    const label = text(attrs[labelKey]).trim() || text(node.textContent).trim();
    const type = text(attrs[typeKey] || "role").trim() || "role";
    if (!id && !label) return null;
    return { id, label, type, attrs: { ...attrs } };
  }

  function scanPageRoles(doc, editorsInput) {
    const editors = Array.isArray(editorsInput) ? editorsInput : getProseMirrorEditors(doc);
    const byKey = new Map();
    for (const entry of editors) {
      if (!entry.roleType) continue;
      try {
        entry.view.state.doc.descendants((node) => {
          const info = extractRoleFromNode(node, entry.roleType);
          if (!info) return true;
          const dedupeKey = info.id ? "id:" + info.id : "label:" + info.label;
          const existing = byKey.get(dedupeKey);
          if (existing) {
            existing.count += 1;
            if (!existing.label && info.label) existing.label = info.label;
          } else {
            byKey.set(dedupeKey, {
              id: info.id,
              label: info.label,
              type: info.type,
              attrs: info.attrs,
              count: 1,
              source: "page"
            });
          }
          return true;
        });
      } catch {}
    }
    return [...byKey.values()].sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label, "zh-CN"));
  }

  function findTextMatchesInView(entry, query, options) {
    const needle = text(query);
    if (!needle) return [];
    const caseSensitive = !(options && options.caseSensitive === false);
    const compareNeedle = caseSensitive ? needle : needle.toLowerCase();
    const matches = [];
    const doc = entry.view.state.doc;

    const flushRun = (run) => {
      if (!run.length) return;
      const fullText = run.map((seg) => seg.text).join("");
      const haystack = caseSensitive ? fullText : fullText.toLowerCase();
      let cursor = 0;
      while (cursor <= haystack.length - compareNeedle.length) {
        const idx = haystack.indexOf(compareNeedle, cursor);
        if (idx < 0) break;
        const endIdx = idx + compareNeedle.length;
        const from = mapRunOffsetToPos(run, idx);
        const to = mapRunOffsetToPos(run, endIdx);
        const marks = marksAtRunOffset(run, idx);
        if (from >= 0 && to > from) {
          const before = fullText.slice(Math.max(0, idx - 18), idx);
          const hit = fullText.slice(idx, endIdx);
          const after = fullText.slice(endIdx, endIdx + 18);
          matches.push({
            kind: "text",
            editorKey: entry.key,
            view: entry.view,
            dom: entry.dom,
            roleType: entry.roleType,
            from,
            to,
            marks,
            matchedText: hit,
            preview: (before ? "…" + before : "") + "[" + hit + "]" + (after ? after + "…" : "")
          });
        }
        cursor = endIdx;
      }
    };

    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      let run = [];
      let childOffset = pos + 1;
      node.forEach((child) => {
        if (child.isText && child.text) {
          run.push({
            text: child.text,
            pos: childOffset,
            marks: child.marks || []
          });
        } else {
          flushRun(run);
          run = [];
        }
        childOffset += child.nodeSize;
      });
      flushRun(run);
      return false;
    });

    return matches;
  }

  function mapRunOffsetToPos(run, offset) {
    let acc = 0;
    for (const seg of run) {
      const next = acc + seg.text.length;
      if (offset <= next) return seg.pos + (offset - acc);
      acc = next;
    }
    return -1;
  }

  function marksAtRunOffset(run, offset) {
    let acc = 0;
    for (const seg of run) {
      const next = acc + seg.text.length;
      if (offset < next) return seg.marks || [];
      acc = next;
    }
    return [];
  }

  function findRoleMatchesInView(entry, findSpec) {
    if (!entry.roleType) return [];
    const wantId = text(findSpec && findSpec.roleId).trim();
    const wantLabel = text(findSpec && findSpec.roleLabel).trim();
    if (!wantId && !wantLabel) return [];
    const matches = [];
    entry.view.state.doc.descendants((node, pos) => {
      const info = extractRoleFromNode(node, entry.roleType);
      if (!info) return true;
      const hit = wantId
        ? (info.id ? info.id === wantId : (wantLabel && info.label === wantLabel))
        : (info.label === wantLabel);
      if (hit) {
        matches.push({
          kind: "role",
          editorKey: entry.key,
          view: entry.view,
          dom: entry.dom,
          roleType: entry.roleType,
          from: pos,
          to: pos + node.nodeSize,
          role: { id: info.id, label: info.label, type: info.type },
          matchedText: info.label,
          preview: "[角色: " + info.label + (info.id ? " #" + info.id : "") + "]"
        });
      }
      return true;
    });
    return matches;
  }

  function filterEditorsByScope(editors, scope, focusedEditorKey) {
    if (scope === "focused" && focusedEditorKey) {
      const exact = editors.filter((e) => e.key === focusedEditorKey);
      if (exact.length) return { editors: exact, scopeApplied: "focused" };
    }
    return { editors, scopeApplied: "all" };
  }

  function searchMatches(doc, findSpec, options) {
    const allEditors = Array.isArray(options && options.editors)
      ? options.editors
      : getProseMirrorEditors(doc);
    const scoped = filterEditorsByScope(
      allEditors,
      options && options.scope,
      options && options.focusedEditorKey
    );
    const kind = findSpec && findSpec.kind === "role" ? "role" : "text";
    const matches = [];
    const editorHitSet = new Set();
    for (const entry of scoped.editors) {
      const found = kind === "role"
        ? findRoleMatchesInView(entry, findSpec)
        : findTextMatchesInView(entry, findSpec && findSpec.query, options);
      if (found.length) editorHitSet.add(entry.key);
      for (const m of found) matches.push(m);
    }
    return {
      matches,
      editors: scoped.editors,
      allEditors,
      scopeApplied: scoped.scopeApplied,
      editorsWithMatches: editorHitSet.size
    };
  }

  function resolveRoleAttrs(view, roleType, targetRole, allEditors) {
    if (!roleType || !targetRole) return null;
    const wantId = text(targetRole.id).trim();
    const wantLabel = text(targetRole.label).trim();
    if (!wantId || !wantLabel) return null;
    if (!ROLE_ID_PATTERN.test(wantId)) return null;

    const idKey = roleAttrName(roleType, "id");
    const labelKey = roleAttrName(roleType, "label");
    const typeKey = roleAttrName(roleType, "type");

    // 1. Prefer cloning exact live schema attrs from a matching role already on the page
    const pageRoles = scanPageRoles(null, allEditors);
    const exactMatch = pageRoles.find((r) => r.id === wantId && r.label === wantLabel)
      || pageRoles.find((r) => r.id === wantId);
    if (exactMatch && exactMatch.attrs) {
      const attrs = { ...exactMatch.attrs, [idKey]: wantId, [labelKey]: wantLabel };
      if (typeKey && !attrs[typeKey]) attrs[typeKey] = targetRole.type || "role";
      return attrs;
    }

    // 2. Otherwise borrow attr template from any existing role node in this editor or page
    const templateRole = pageRoles[0];
    const attrs = templateRole && templateRole.attrs ? { ...templateRole.attrs } : {};
    attrs[idKey] = wantId;
    attrs[labelKey] = wantLabel;
    const specAttrs = (roleType.spec && roleType.spec.attrs) || {};
    if (typeKey && (Object.prototype.hasOwnProperty.call(specAttrs, typeKey) || !attrs[typeKey])) {
      attrs[typeKey] = targetRole.type || "role";
    }
    return attrs;
  }

  function buildReplacementNode(view, roleType, replaceSpec, match, allEditors) {
    if (!replaceSpec || typeof replaceSpec !== "object") {
      return { ok: false, code: "invalid-replace-spec" };
    }
    if (replaceSpec.kind === "role") {
      if (!roleType) return { ok: false, code: "editor-no-role-schema" };
      const attrs = resolveRoleAttrs(view, roleType, replaceSpec.role, allEditors);
      if (!attrs) return { ok: false, code: "invalid-target-role" };
      try {
        const node = typeof roleType.create === "function"
          ? roleType.create(attrs)
          : (typeof roleType.createAndFill === "function" ? roleType.createAndFill(attrs) : null);
        if (!node) return { ok: false, code: "role-node-create-failed" };
        return { ok: true, mode: "replace", node, attrs };
      } catch (error) {
        return { ok: false, code: "role-node-create-failed", message: text(error && error.message) };
      }
    }
    const replacementText = text(replaceSpec.text);
    if (!replacementText) {
      return { ok: true, mode: "delete", node: null };
    }
    try {
      const marks = match && match.kind === "text" && Array.isArray(match.marks) && match.marks.length
        ? match.marks
        : undefined;
      const textNode = view.state.schema.text(replacementText, marks);
      return { ok: true, mode: "replace", node: textNode };
    } catch (error) {
      return { ok: false, code: "text-node-create-failed", message: text(error && error.message) };
    }
  }

  function isNoOpReplacement(findSpec, replaceSpec) {
    if (!findSpec || !replaceSpec) return false;
    if (findSpec.kind === "role" && replaceSpec.kind === "role") {
      const fId = text(findSpec.roleId).trim();
      const rId = text(replaceSpec.role && replaceSpec.role.id).trim();
      const fLabel = text(findSpec.roleLabel).trim();
      const rLabel = text(replaceSpec.role && replaceSpec.role.label).trim();
      return Boolean(fId && rId && fId === rId && fLabel === rLabel);
    }
    if (findSpec.kind !== "role" && replaceSpec.kind !== "role") {
      return text(findSpec.query) === text(replaceSpec.text);
    }
    return false;
  }

  function countRoleInDoc(doc, roleType, roleId, roleLabel) {
    if (!doc || !roleType) return 0;
    let count = 0;
    doc.descendants((node) => {
      const info = extractRoleFromNode(node, roleType);
      if (!info) return true;
      if (info.id === roleId && (!roleLabel || info.label === roleLabel)) count += 1;
      return true;
    });
    return count;
  }

  function countVisibleBlueLiterals(view) {
    try {
      const dom = view && view.dom;
      const content = dom ? text(dom.innerText || dom.textContent) : text(view && view.state && view.state.doc && view.state.doc.textContent);
      const hits = content.match(/<blue\b/gi);
      return hits ? hits.length : 0;
    } catch {
      return 0;
    }
  }

  function applyMatchesForView(view, roleType, viewMatches, replaceSpec, allEditors) {
    const ordered = viewMatches.slice().sort((a, b) => b.from - a.from);
    const beforeRoleCount = replaceSpec.kind === "role" && replaceSpec.role
      ? countRoleInDoc(view.state.doc, roleType, text(replaceSpec.role.id).trim(), text(replaceSpec.role.label).trim())
      : 0;
    const beforeLiteralCount = replaceSpec.kind === "role" ? countVisibleBlueLiterals(view) : 0;

    let tr = view.state.tr;
    let applied = 0;
    for (const match of ordered) {
      const built = buildReplacementNode(view, roleType, replaceSpec, match, allEditors);
      if (!built.ok) return { ok: false, code: built.code, message: built.message || "" };
      if (built.mode === "delete") {
        tr = tr.delete(match.from, match.to);
      } else {
        tr = tr.replaceWith(match.from, match.to, built.node);
      }
      applied += 1;
    }
    if (!applied) return { ok: true, replaced: 0, verified: true };

    view.dispatch(tr);

    if (replaceSpec.kind === "role" && replaceSpec.role) {
      const afterRoleCount = countRoleInDoc(
        view.state.doc,
        roleType,
        text(replaceSpec.role.id).trim(),
        text(replaceSpec.role.label).trim()
      );
      if (countVisibleBlueLiterals(view) > beforeLiteralCount) {
        return { ok: false, code: "literal-tag-detected", replaced: applied };
      }
      if (afterRoleCount < beforeRoleCount + applied) {
        return { ok: false, code: "role-verification-mismatch", replaced: applied };
      }
    }
    return { ok: true, replaced: applied, verified: true };
  }

  function replaceAtIndex(doc, findSpec, replaceSpec, index, options) {
    if (isNoOpReplacement(findSpec, replaceSpec)) {
      return { ok: false, code: "noop-replacement", replaced: 0 };
    }
    const found = searchMatches(doc, findSpec, options);
    if (!found.matches.length) {
      return { ok: false, code: "no-matches", replaced: 0, remaining: 0 };
    }
    const safeIndex = ((Number(index) || 0) % found.matches.length + found.matches.length) % found.matches.length;
    const match = found.matches[safeIndex];
    const outcome = applyMatchesForView(match.view, match.roleType, [match], replaceSpec, found.allEditors);
    if (!outcome.ok) return outcome;
    const after = searchMatches(doc, findSpec, options);
    const nextIndex = after.matches.length ? Math.min(safeIndex, after.matches.length - 1) : -1;
    return {
      ok: true,
      replaced: outcome.replaced,
      remaining: after.matches.length,
      activeIndex: nextIndex,
      matches: after.matches,
      verified: true
    };
  }

  function replaceAllMatches(doc, findSpec, replaceSpec, options) {
    if (isNoOpReplacement(findSpec, replaceSpec)) {
      return { ok: false, code: "noop-replacement", replaced: 0 };
    }
    const found = searchMatches(doc, findSpec, options);
    if (!found.matches.length) {
      return { ok: false, code: "no-matches", replaced: 0, remaining: 0, editorCount: 0 };
    }
    const byView = new Map();
    for (const m of found.matches) {
      if (!byView.has(m.view)) byView.set(m.view, { roleType: m.roleType, items: [] });
      byView.get(m.view).items.push(m);
    }
    let totalReplaced = 0;
    let touchedEditors = 0;
    for (const [view, group] of byView.entries()) {
      const outcome = applyMatchesForView(view, group.roleType, group.items, replaceSpec, found.allEditors);
      if (!outcome.ok) {
        return {
          ...outcome,
          replaced: totalReplaced,
          editorCount: touchedEditors
        };
      }
      totalReplaced += outcome.replaced;
      if (outcome.replaced > 0) touchedEditors += 1;
    }
    const after = searchMatches(doc, findSpec, options);
    return {
      ok: true,
      replaced: totalReplaced,
      editorCount: touchedEditors,
      remaining: after.matches.length,
      verified: true
    };
  }

  // --- CSS Custom Highlight API (zero DOM mutation) ---
  function highlightSupported() {
    return Boolean(root && typeof root.Highlight === "function" && root.CSS && root.CSS.highlights);
  }

  function ensureHighlightStyle(doc) {
    const documentLike = doc || (root && root.document);
    if (!documentLike || documentLike.getElementById(HIGHLIGHT_STYLE_ID)) return;
    try {
      const style = documentLike.createElement("style");
      style.id = HIGHLIGHT_STYLE_ID;
      style.textContent =
        `::highlight(${HIGHLIGHT_ALL}){background-color:rgba(255,163,61,0.38);color:inherit;}` +
        `::highlight(${HIGHLIGHT_CURRENT}){background-color:#ff7a00;color:#ffffff;}`;
      (documentLike.head || documentLike.documentElement).appendChild(style);
    } catch {}
  }

  function clearHighlights() {
    if (!highlightSupported()) return;
    try {
      root.CSS.highlights.delete(HIGHLIGHT_ALL);
      root.CSS.highlights.delete(HIGHLIGHT_CURRENT);
    } catch {}
  }

  function rangeForMatch(match, doc) {
    const documentLike = doc || (root && root.document);
    if (!match || !match.view || !documentLike || !documentLike.createRange) return null;
    try {
      const range = documentLike.createRange();
      if (match.kind === "role" && typeof match.view.nodeDOM === "function") {
        const dom = match.view.nodeDOM(match.from);
        if (dom && dom.isConnected) {
          range.selectNode(dom);
          return range;
        }
      }
      if (typeof match.view.domAtPos === "function") {
        const start = match.view.domAtPos(match.from);
        const end = match.view.domAtPos(match.to);
        if (start && end && start.node && end.node) {
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset);
          return range;
        }
      }
    } catch {}
    return null;
  }

  function paintHighlights(matches, activeIndex, doc) {
    clearHighlights();
    if (!Array.isArray(matches) || !matches.length) return;
    let activeRange = null;
    const allRanges = [];
    for (let i = 0; i < matches.length; i += 1) {
      const range = rangeForMatch(matches[i], doc);
      if (!range) continue;
      if (i === activeIndex) {
        activeRange = range;
      } else {
        allRanges.push(range);
      }
    }
    if (highlightSupported()) {
      ensureHighlightStyle(doc);
      try {
        if (allRanges.length) root.CSS.highlights.set(HIGHLIGHT_ALL, new root.Highlight(...allRanges));
        if (activeRange) root.CSS.highlights.set(HIGHLIGHT_CURRENT, new root.Highlight(activeRange));
      } catch {}
    }
    if (activeRange) {
      try {
        const el = activeRange.startContainer.nodeType === 1
          ? activeRange.startContainer
          : activeRange.startContainer.parentElement;
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
        }
      } catch {}
    }
  }

  return {
    HIGHLIGHT_ALL,
    HIGHLIGHT_CURRENT,
    clearHighlights,
    editorKeyFor,
    editorViewFor,
    extractRoleFromNode,
    getProseMirrorEditors,
    paintHighlights,
    replaceAllMatches,
    replaceAtIndex,
    resolveRoleAttrs,
    roleAttrName,
    roleNodeTypeOf,
    scanPageRoles,
    searchMatches
  };
});
