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

  function normalizeFindReplaceRequest(input = {}) {
    const request = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const action = ACTIONS.has(request.action) ? request.action : "inspect";
    return {
      action,
      query: String(request.query ?? "").slice(0, MAX_QUERY_LENGTH),
      replacement: String(request.replacement ?? "").slice(0, MAX_REPLACEMENT_LENGTH)
    };
  }

  // The function is serialized and executed only after an explicit user action
  // in the active webview. It returns counts and selection state, never page text.
  function guestFindReplace(request = {}) {
    const stateKey = "__personalWorkbenchFindReplaceState";
    const action = String(request.action || "inspect");
    const query = String(request.query || "");
    const replacement = String(request.replacement || "");
    const state = window[stateKey] || { query: "", currentIndex: -1 };
    if (state.query !== query) {
      state.query = query;
      state.currentIndex = -1;
    }
    window[stateKey] = state;

    function isVisible(element) {
      if (!element || !element.isConnected) return false;
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
      return element.getClientRects().length > 0;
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

    function collectMatches() {
      if (!query || !document.body) return [];
      const matches = [];
      document.querySelectorAll("textarea, input").forEach((element) => {
        if (!searchableControl(element) || !isVisible(element)) return;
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
        const text = String(node.nodeValue || "");
        const nodePositions = positions(text);
        for (const position of nodePositions) {
          matches.push({
            kind: "text",
            node,
            start: position.start,
            end: position.end,
            editable: editableTextNode(node)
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

    function replaceMatch(match) {
      try {
        if (!match?.editable) return false;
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
      const replaced = replaceMatch(matches[index]);
      matches = collectMatches();
      state.currentIndex = matches.length ? Math.min(index, matches.length - 1) : -1;
      if (matches[state.currentIndex]) selectMatch(matches[state.currentIndex]);
      return summary(matches, { replacedCount: replaced ? 1 : 0, error: replaced ? "" : "当前匹配已变化，请重新查找" });
    }

    if (action === "replaceAll") {
      const editableMatches = matches.filter((match) => match.editable);
      let replacedCount = 0;
      for (const match of [...editableMatches].reverse()) {
        if (replaceMatch(match)) replacedCount += 1;
      }
      state.currentIndex = -1;
      matches = collectMatches();
      return summary(matches, {
        replacedCount,
        error: replacedCount ? "" : "没有可替换的匹配文字"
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
          currentIndex: -1,
          error: String(error?.message || error || "页面查找执行失败").slice(0, 240)
        };
      }
    })()`;
  }

  return {
    buildFindReplaceScript,
    normalizeFindReplaceRequest
  };
});
