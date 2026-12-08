(function exposeBlueRoleFloatingBar(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleFloatingBar = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (root) => {
  const ERROR_MESSAGES = {
    "no-matches": "当前没有匹配项。",
    "noop-replacement": "查找目标与替换目标完全相同，无需替换。",
    "invalid-target-role": "目标角色缺少合法 ID 或名称，请从页面角色列表选择或重新读取剪贴板。",
    "editor-no-role-schema": "当前编辑框不支持蓝色角色节点。",
    "role-node-create-failed": "编辑器拒绝创建该角色节点，未做修改。",
    "literal-tag-detected": "检测到异常标签字面量，已中止。请按 Ctrl+Z 撤销检查。",
    "role-verification-mismatch": "替换后节点校验不一致，请核对文档内容。",
    "engine-unavailable": "未检测到 ProseMirror 编辑器桥接，请刷新页面后重试。"
  };

  function el(doc, tag, attrs, text) {
    const node = doc.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "className") node.className = v;
        else if (k === "hidden") node.hidden = Boolean(v);
        else node.setAttribute(k, String(v));
      }
    }
    if (text != null) node.textContent = String(text);
    return node;
  }

  function createFloatingBar(options) {
    const config = options && typeof options === "object" ? options : {};
    const doc = root && root.document;
    const Clipboard = root && root.BlueRoleClipboard;
    if (!doc || !doc.body) return null;

    const state = {
      visible: false,
      hasProseMirror: false,
      editorCount: 0,
      roleEditorCount: 0,
      focusedEditorKey: "",
      pageRoles: [],
      clipboardRoles: [],
      findKind: "text",       // "text" | "role"
      replaceKind: "role",    // "role" | "text"
      scope: "all",           // "all" | "focused"
      total: 0,
      activeIndex: -1,
      activePreview: ""
    };

    const host = doc.createElement("div");
    host.setAttribute("data-blue-role-floating-bar", "true");
    host.style.cssText = [
      "position:fixed",
      "top:16px",
      "right:16px",
      "z-index:2147483647",
      "width:388px",
      "max-width:calc(100vw - 24px)",
      "pointer-events:none"
    ].join(";");

    const shadow = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;
    const style = doc.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .bar {
        pointer-events: auto;
        font: 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        color: #162836;
        background: #ffffff;
        border: 1px solid #cbd9e2;
        border-radius: 12px;
        box-shadow: 0 12px 34px rgba(15, 39, 56, 0.22), 0 2px 8px rgba(15, 39, 56, 0.08);
        overflow: hidden;
        user-select: none;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 12px;
        background: #f4f8fb;
        border-bottom: 1px solid #e1ebf1;
        cursor: move;
      }
      .header-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .title {
        font-weight: 700;
        font-size: 13px;
        color: #0e2a3d;
        white-space: nowrap;
      }
      .badge {
        font-size: 11px;
        padding: 1px 7px;
        border-radius: 999px;
        background: #e3f5ec;
        color: #0d6840;
        border: 1px solid #bfe6d3;
        white-space: nowrap;
      }
      .badge.warn {
        background: #fff4e0;
        color: #8f4f00;
        border-color: #f3d29c;
      }
      .header-actions {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .icon-btn {
        border: 1px solid transparent;
        background: transparent;
        color: #466071;
        border-radius: 6px;
        padding: 3px 7px;
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .icon-btn:hover { background: #e6eff5; color: #0e2a3d; }
      .body {
        padding: 10px 12px 11px;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .row {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .row-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .label {
        font-size: 12px;
        font-weight: 600;
        color: #3b5566;
      }
      .seg {
        display: inline-flex;
        background: #edf3f7;
        border-radius: 7px;
        padding: 2px;
        gap: 2px;
      }
      .seg button {
        border: 0;
        background: transparent;
        color: #4b6577;
        font: inherit;
        font-size: 11.5px;
        padding: 2px 8px;
        border-radius: 5px;
        cursor: pointer;
      }
      .seg button.active {
        background: #ffffff;
        color: #0b5c8a;
        font-weight: 600;
        box-shadow: 0 1px 2px rgba(15, 39, 56, 0.12);
      }
      .input-line {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      input[type="text"], select {
        flex: 1;
        min-width: 0;
        height: 31px;
        border: 1px solid #c3d4df;
        border-radius: 7px;
        padding: 0 9px;
        font: inherit;
        color: #132836;
        background: #ffffff;
        outline: none;
      }
      input[type="text"]:focus, select:focus {
        border-color: #1677b3;
        box-shadow: 0 0 0 2px rgba(22, 119, 179, 0.16);
      }
      .counter {
        font-size: 11.5px;
        color: #4f6a7c;
        min-width: 44px;
        text-align: center;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .nav-btn, .btn {
        height: 31px;
        border: 1px solid #c3d4df;
        border-radius: 7px;
        background: #ffffff;
        color: #173042;
        font: inherit;
        font-size: 12.5px;
        padding: 0 9px;
        cursor: pointer;
        white-space: nowrap;
      }
      .nav-btn { padding: 0 8px; }
      .nav-btn:hover, .btn:hover { background: #f0f6fa; border-color: #9fb9ca; }
      .nav-btn:disabled, .btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .btn.primary {
        background: #0d6fa6;
        border-color: #0d6fa6;
        color: #ffffff;
        font-weight: 600;
      }
      .btn.primary:hover:not(:disabled) { background: #0a5c8a; border-color: #0a5c8a; }
      .btn.subtle {
        background: #eef6fc;
        border-color: #bfd9ec;
        color: #0b5582;
        font-size: 12px;
        padding: 0 8px;
      }
      .btn.subtle:hover:not(:disabled) { background: #e0f0fb; }
      .paste-catcher {
        background: #f2f8ff;
        border: 1px dashed #69a9d6;
        border-radius: 7px;
        padding: 6px 8px;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .paste-catcher input {
        height: 26px;
        font-size: 12px;
      }
      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-top: 2px;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .preview {
        font-size: 11.5px;
        color: #4f6a7c;
        background: #f6f9fb;
        border-radius: 6px;
        padding: 4px 8px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .status {
        font-size: 12px;
        color: #2f5166;
        min-height: 17px;
        line-height: 1.4;
        user-select: text;
      }
      .status.ok { color: #0e6b40; }
      .status.err { color: #b42318; }
    `;

    const bar = el(doc, "div", { className: "bar", role: "dialog", "aria-label": "蓝色角色查找与替换" });

    // Header
    const header = el(doc, "div", { className: "header" });
    const headerLeft = el(doc, "div", { className: "header-left" });
    const title = el(doc, "span", { className: "title" }, "蓝色角色替换");
    const engineBadge = el(doc, "span", { className: "badge" }, "检测中…");
    headerLeft.append(title, engineBadge);

    const headerActions = el(doc, "div", { className: "header-actions" });
    const refreshBtn = el(doc, "button", { type: "button", className: "icon-btn", title: "重新扫描页面角色与编辑器" }, "刷新");
    const closeBtn = el(doc, "button", { type: "button", className: "icon-btn", title: "关闭 (Esc)", "aria-label": "关闭" }, "×");
    headerActions.append(refreshBtn, closeBtn);
    header.append(headerLeft, headerActions);

    const body = el(doc, "div", { className: "body" });

    // Row 1: Find
    const findRow = el(doc, "div", { className: "row" });
    const findTop = el(doc, "div", { className: "row-top" });
    const findLabel = el(doc, "span", { className: "label" }, "查找");
    const findSeg = el(doc, "div", { className: "seg" });
    const findModeTextBtn = el(doc, "button", { type: "button", className: "active" }, "文字");
    const findModeRoleBtn = el(doc, "button", { type: "button" }, "角色");
    findSeg.append(findModeTextBtn, findModeRoleBtn);
    findTop.append(findLabel, findSeg);

    const findLine = el(doc, "div", { className: "input-line" });
    const findTextInput = el(doc, "input", { type: "text", placeholder: "输入要查找的普通文字，如：陈教授" });
    const findRoleSelect = el(doc, "select", { hidden: true });
    const counter = el(doc, "span", { className: "counter" }, "0 / 0");
    const prevBtn = el(doc, "button", { type: "button", className: "nav-btn", title: "上一个 (Shift+Enter)" }, "↑");
    const nextBtn = el(doc, "button", { type: "button", className: "nav-btn", title: "下一个 (Enter)" }, "↓");
    findLine.append(findTextInput, findRoleSelect, counter, prevBtn, nextBtn);
    findRow.append(findTop, findLine);

    const previewLine = el(doc, "div", { className: "preview", hidden: true });

    // Row 2: Replace
    const replaceRow = el(doc, "div", { className: "row" });
    const replaceTop = el(doc, "div", { className: "row-top" });
    const replaceLabel = el(doc, "span", { className: "label" }, "替换为");
    const replaceSeg = el(doc, "div", { className: "seg" });
    const replaceModeRoleBtn = el(doc, "button", { type: "button", className: "active" }, "蓝色角色");
    const replaceModeTextBtn = el(doc, "button", { type: "button" }, "普通文字");
    replaceSeg.append(replaceModeRoleBtn, replaceModeTextBtn);
    replaceTop.append(replaceLabel, replaceSeg);

    const replaceLine = el(doc, "div", { className: "input-line" });
    const replaceRoleSelect = el(doc, "select");
    const readClipBtn = el(doc, "button", {
      type: "button",
      className: "btn subtle",
      title: "如果目标角色尚未出现在当前页面，先在正文复制该角色再点此读取"
    }, "读剪贴板");
    const replaceTextInput = el(doc, "input", {
      type: "text",
      hidden: true,
      placeholder: "输入替换后的普通文字（留空表示删除）"
    });
    replaceLine.append(replaceRoleSelect, readClipBtn, replaceTextInput);

    // Zero-permission fallback paste catcher
    const pasteCatcher = el(doc, "div", { className: "paste-catcher", hidden: true });
    const pasteInput = el(doc, "input", {
      type: "text",
      placeholder: "在此按一次 Ctrl+V 粘贴角色，自动识别 ID"
    });
    const pasteCancelBtn = el(doc, "button", { type: "button", className: "icon-btn" }, "取消");
    pasteCatcher.append(pasteInput, pasteCancelBtn);

    replaceRow.append(replaceTop, replaceLine, pasteCatcher);

    // Row 3: Scope & Action buttons
    const footer = el(doc, "div", { className: "footer" });
    const scopeSeg = el(doc, "div", { className: "seg" });
    const scopeAllBtn = el(doc, "button", { type: "button", className: "active" }, "全部框");
    const scopeFocusedBtn = el(doc, "button", { type: "button" }, "当前框");
    scopeSeg.append(scopeAllBtn, scopeFocusedBtn);

    const actions = el(doc, "div", { className: "actions" });
    const replaceOneBtn = el(doc, "button", { type: "button", className: "btn" }, "替换当前");
    const replaceAllBtn = el(doc, "button", { type: "button", className: "btn primary" }, "全部替换");
    actions.append(replaceOneBtn, replaceAllBtn);
    footer.append(scopeSeg, actions);

    const statusLine = el(doc, "div", { className: "status", role: "status" }, "");

    body.append(findRow, previewLine, replaceRow, footer, statusLine);
    bar.append(header, body);
    shadow.append(style, bar);

    // --- Dragging ---
    let dragState = null;
    header.addEventListener("pointerdown", (e) => {
      if (e.target && e.target.closest && e.target.closest("button")) return;
      const rect = host.getBoundingClientRect();
      dragState = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      try { header.setPointerCapture(e.pointerId); } catch {}
    });
    header.addEventListener("pointermove", (e) => {
      if (!dragState) return;
      const maxX = Math.max(0, root.innerWidth - host.offsetWidth - 8);
      const maxY = Math.max(0, root.innerHeight - 60);
      const left = Math.min(maxX, Math.max(8, e.clientX - dragState.dx));
      const top = Math.min(maxY, Math.max(8, e.clientY - dragState.dy));
      host.style.left = left + "px";
      host.style.top = top + "px";
      host.style.right = "auto";
    });
    const endDrag = () => { dragState = null; };
    header.addEventListener("pointerup", endDrag);
    header.addEventListener("pointercancel", endDrag);

    // --- Helpers ---
    function setStatus(message, tone) {
      statusLine.textContent = String(message || "");
      statusLine.className = "status" + (tone ? " " + tone : "");
    }

    function allAvailableRoles() {
      const merged = [];
      const seen = new Set();
      for (const r of state.pageRoles) {
        const key = r.id ? "id:" + r.id : "label:" + r.label;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(r);
      }
      for (const r of state.clipboardRoles) {
        const key = r.id ? "id:" + r.id : "label:" + r.label;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(r);
      }
      return merged;
    }

    function populateRoleSelect(selectEl, roles, emptyText, preferredKey) {
      const previous = preferredKey != null ? preferredKey : selectEl.value;
      selectEl.textContent = "";
      if (!roles.length) {
        const opt = el(doc, "option", { value: "" }, emptyText);
        selectEl.append(opt);
        selectEl.value = "";
        return;
      }
      for (const r of roles) {
        const key = JSON.stringify({ id: r.id || "", label: r.label || "", type: r.type || "role" });
        const suffix = r.source === "clipboard"
          ? " [剪贴板]"
          : (r.count ? " · " + r.count + "处" : "");
        const idTag = r.id ? " (" + r.id.slice(0, 10) + ")" : "";
        const opt = el(doc, "option", { value: key }, r.label + idTag + suffix);
        selectEl.append(opt);
      }
      if (previous && [...selectEl.options].some((o) => o.value === previous)) {
        selectEl.value = previous;
      } else {
        selectEl.selectedIndex = 0;
      }
    }

    function parseSelectedRole(selectEl) {
      if (!selectEl.value) return null;
      try {
        const parsed = JSON.parse(selectEl.value);
        return parsed && (parsed.id || parsed.label) ? parsed : null;
      } catch {
        return null;
      }
    }

    function currentFindSpec() {
      if (state.findKind === "role") {
        const role = parseSelectedRole(findRoleSelect);
        if (!role) return null;
        return { kind: "role", roleId: role.id || "", roleLabel: role.label || "" };
      }
      const query = String(findTextInput.value || "");
      if (!query) return null;
      return { kind: "text", query };
    }

    function currentReplaceSpec() {
      if (state.replaceKind === "role") {
        const role = parseSelectedRole(replaceRoleSelect);
        if (!role) return null;
        return { kind: "role", role };
      }
      return { kind: "text", text: String(replaceTextInput.value || "") };
    }

    function syncControls() {
      findModeTextBtn.classList.toggle("active", state.findKind === "text");
      findModeRoleBtn.classList.toggle("active", state.findKind === "role");
      findTextInput.hidden = state.findKind !== "text";
      findRoleSelect.hidden = state.findKind !== "role";

      replaceModeRoleBtn.classList.toggle("active", state.replaceKind === "role");
      replaceModeTextBtn.classList.toggle("active", state.replaceKind !== "role");
      replaceRoleSelect.hidden = state.replaceKind !== "role";
      readClipBtn.hidden = state.replaceKind !== "role";
      replaceTextInput.hidden = state.replaceKind !== "text";
      if (state.replaceKind !== "role") pasteCatcher.hidden = true;

      scopeAllBtn.classList.toggle("active", state.scope === "all");
      scopeFocusedBtn.classList.toggle("active", state.scope === "focused");

      if (state.hasProseMirror) {
        engineBadge.textContent = "直写就绪 · " + state.editorCount + " 框";
        engineBadge.className = "badge";
      } else {
        engineBadge.textContent = "未发现编辑器";
        engineBadge.className = "badge warn";
      }

      counter.textContent = state.total > 0
        ? (state.activeIndex + 1) + " / " + state.total
        : "0 / 0";
      prevBtn.disabled = state.total <= 1;
      nextBtn.disabled = state.total <= 1;

      const canReplace = state.hasProseMirror && state.total > 0 && Boolean(currentReplaceSpec());
      replaceOneBtn.disabled = !canReplace;
      replaceAllBtn.disabled = !canReplace;

      if (state.activePreview && state.total > 0) {
        previewLine.hidden = false;
        previewLine.textContent = "当前命中：" + state.activePreview;
      } else {
        previewLine.hidden = true;
      }
    }

    function applyRoles(roles, preferredReplaceKey) {
      state.pageRoles = Array.isArray(roles) ? roles : [];
      populateRoleSelect(findRoleSelect, state.pageRoles, "页面中暂无蓝色角色");
      populateRoleSelect(
        replaceRoleSelect,
        allAvailableRoles(),
        "暂无角色（点右侧「读剪贴板」）",
        preferredReplaceKey
      );
      syncControls();
    }

    async function callBridge(action, params) {
      if (typeof config.requestBridge !== "function") {
        return { ok: false, code: "engine-unavailable" };
      }
      return config.requestBridge(action, params);
    }

    async function refreshScan(silent) {
      const res = await callBridge("pm:scan", {});
      if (!res || !res.ok) {
        state.hasProseMirror = false;
        state.editorCount = 0;
        syncControls();
        if (!silent) setStatus(ERROR_MESSAGES[res && res.code] || "扫描页面编辑器失败。", "err");
        return false;
      }
      state.hasProseMirror = Boolean(res.hasProseMirror);
      state.editorCount = Number(res.editorCount || 0);
      state.roleEditorCount = Number(res.roleEditorCount || 0);
      state.focusedEditorKey = String(res.focusedEditorKey || "");
      applyRoles(res.roles || []);
      if (!state.hasProseMirror) {
        setStatus("当前页面未检测到可编辑的富文本框。请先点开目标编辑页面后点「刷新」。", "err");
      } else if (!silent) {
        const roleCount = state.pageRoles.length;
        setStatus(
          roleCount
            ? `已就绪：发现 ${state.editorCount} 个编辑框、${roleCount} 个页面角色。`
            : `已发现 ${state.editorCount} 个编辑框；当前页暂无角色，可点「读剪贴板」捕获目标角色。`,
          ""
        );
      }
      return true;
    }

    let findTimer = 0;
    async function runFind(activeIndex) {
      const findSpec = currentFindSpec();
      if (!findSpec) {
        state.total = 0;
        state.activeIndex = -1;
        state.activePreview = "";
        await callBridge("pm:clearHighlight", {});
        syncControls();
        return;
      }
      const res = await callBridge("pm:find", {
        findSpec,
        scope: state.scope,
        activeIndex: Number.isInteger(activeIndex) ? activeIndex : 0
      });
      if (!res || !res.ok) {
        state.total = 0;
        state.activeIndex = -1;
        state.activePreview = "";
        syncControls();
        return;
      }
      state.total = Number(res.total || 0);
      state.activeIndex = Number.isInteger(res.activeIndex) ? res.activeIndex : -1;
      state.activePreview = String(res.activePreview || "");
      if (state.scope === "focused" && res.scopeApplied === "all" && state.editorCount > 1) {
        setStatus("未检测到先前聚焦的编辑框，已自动在全部编辑框中查找。", "");
      }
      syncControls();
    }

    function scheduleFind() {
      if (findTimer) root.clearTimeout(findTimer);
      findTimer = root.setTimeout(() => {
        findTimer = 0;
        void runFind(0);
      }, 90);
    }

    async function navigate(delta) {
      const findSpec = currentFindSpec();
      if (!findSpec || state.total <= 0) return;
      const res = await callBridge("pm:navigate", {
        findSpec,
        scope: state.scope,
        activeIndex: state.activeIndex,
        delta
      });
      if (!res || !res.ok) return;
      state.total = Number(res.total || 0);
      state.activeIndex = Number.isInteger(res.activeIndex) ? res.activeIndex : -1;
      state.activePreview = String(res.activePreview || "");
      syncControls();
    }

    async function doReplace(all) {
      const findSpec = currentFindSpec();
      const replaceSpec = currentReplaceSpec();
      if (!findSpec) {
        setStatus("请先输入或选择要查找的内容。", "err");
        return;
      }
      if (!replaceSpec) {
        setStatus("请先选择替换目标角色（或点「读剪贴板」捕获）。", "err");
        return;
      }
      const action = all ? "pm:replaceAll" : "pm:replaceCurrent";
      const res = await callBridge(action, {
        findSpec,
        replaceSpec,
        scope: state.scope,
        activeIndex: state.activeIndex
      });
      if (!res || !res.ok) {
        const msg = ERROR_MESSAGES[res && res.code] || (res && res.message) || "替换失败。";
        setStatus(msg, "err");
        return;
      }
      if (Array.isArray(res.roles)) {
        const currentChoice = replaceRoleSelect.value;
        applyRoles(res.roles, currentChoice);
      }
      if (all) {
        state.total = Number(res.remaining || 0);
        state.activeIndex = state.total > 0 ? 0 : -1;
        state.activePreview = "";
        setStatus(
          `已完成全部替换：共 ${res.replaced} 处（${res.editorCount || 1} 个编辑框）。按 Ctrl+Z 可一步撤销。`,
          "ok"
        );
      } else {
        state.total = Number(res.remaining || 0);
        state.activeIndex = Number.isInteger(res.activeIndex) ? res.activeIndex : -1;
        state.activePreview = String(res.activePreview || "");
        setStatus(
          state.total > 0
            ? `已替换 1 处，剩余 ${state.total} 处。按 Ctrl+Z 可撤销。`
            : "已替换最后 1 处，按 Ctrl+Z 可撤销。",
          "ok"
        );
      }
      syncControls();
    }

    function acceptParsedClipboardRole(parsed) {
      if (!parsed || !parsed.role) {
        setStatus("未识别到合法蓝色角色，请先在 Polymas 正文选中并复制一个真实蓝色角色。", "err");
        return false;
      }
      const roleObj = {
        id: parsed.role.id,
        label: parsed.role.label,
        type: "role",
        count: 0,
        source: "clipboard"
      };
      state.clipboardRoles = state.clipboardRoles.filter((r) => r.id !== roleObj.id);
      state.clipboardRoles.unshift(roleObj);
      const key = JSON.stringify({ id: roleObj.id, label: roleObj.label, type: "role" });
      applyRoles(state.pageRoles, key);
      pasteCatcher.hidden = true;
      pasteInput.value = "";
      setStatus(`已从剪贴板捕获角色「${roleObj.label}」(${roleObj.id})，可直接一键替换。`, "ok");
      syncControls();
      return true;
    }

    async function readClipboardRole() {
      if (!Clipboard) {
        setStatus("剪贴板解析模块不可用。", "err");
        return;
      }
      let triedAsyncApi = false;
      if (root.navigator && root.navigator.clipboard && typeof root.navigator.clipboard.read === "function") {
        triedAsyncApi = true;
        try {
          const items = await root.navigator.clipboard.read();
          let html = "";
          let plain = "";
          for (const item of (items || []).slice(0, 4)) {
            if (item.types.includes("text/html")) {
              html = await (await item.getType("text/html")).text();
            }
            if (item.types.includes("text/plain")) {
              plain = await (await item.getType("text/plain")).text();
            }
            if (html) break;
          }
          const parsed = Clipboard.parseRoleClipboard({ html, text: plain });
          if (parsed) {
            acceptParsedClipboardRole(parsed);
            return;
          }
          setStatus("剪贴板里没有合法蓝色角色，请先在 Polymas 正文选中并复制一个真实蓝色角色后再点此按钮。", "err");
          return;
        } catch {
          // Permission denied or blocked on this origin -> fall through to zero-permission paste catcher
        }
      }
      pasteCatcher.hidden = false;
      pasteInput.value = "";
      pasteInput.focus();
      setStatus(
        triedAsyncApi
          ? "浏览器未授权直接读取剪贴板，请在上方输入框里按一次 Ctrl+V 捕获角色。"
          : "请在上方输入框里按一次 Ctrl+V 捕获角色。",
        ""
      );
    }

    // --- Event wiring ---
    refreshBtn.addEventListener("click", () => {
      void refreshScan(false).then(() => runFind(0));
    });
    closeBtn.addEventListener("click", () => hide());

    findModeTextBtn.addEventListener("click", () => {
      state.findKind = "text";
      syncControls();
      findTextInput.focus();
      void runFind(0);
    });
    findModeRoleBtn.addEventListener("click", () => {
      state.findKind = "role";
      syncControls();
      void runFind(0);
    });

    replaceModeRoleBtn.addEventListener("click", () => {
      state.replaceKind = "role";
      syncControls();
    });
    replaceModeTextBtn.addEventListener("click", () => {
      state.replaceKind = "text";
      syncControls();
      replaceTextInput.focus();
    });

    scopeAllBtn.addEventListener("click", () => {
      state.scope = "all";
      syncControls();
      void runFind(0);
    });
    scopeFocusedBtn.addEventListener("click", () => {
      state.scope = "focused";
      syncControls();
      void runFind(0);
    });

    findTextInput.addEventListener("input", scheduleFind);
    findTextInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void navigate(e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        hide();
      }
    });
    findRoleSelect.addEventListener("change", () => void runFind(0));
    replaceRoleSelect.addEventListener("change", syncControls);
    replaceTextInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        hide();
      }
    });

    prevBtn.addEventListener("click", () => void navigate(-1));
    nextBtn.addEventListener("click", () => void navigate(1));
    replaceOneBtn.addEventListener("click", () => void doReplace(false));
    replaceAllBtn.addEventListener("click", () => void doReplace(true));
    readClipBtn.addEventListener("click", () => void readClipboardRole());

    pasteInput.addEventListener("paste", (e) => {
      e.preventDefault();
      const html = e.clipboardData ? e.clipboardData.getData("text/html") : "";
      const plain = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
      const parsed = Clipboard ? Clipboard.parseRoleClipboard({ html, text: plain }) : null;
      acceptParsedClipboardRole(parsed);
    });
    pasteCancelBtn.addEventListener("click", () => {
      pasteCatcher.hidden = true;
      pasteInput.value = "";
    });

    bar.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        hide();
      }
    });

    async function show() {
      if (!host.isConnected) doc.body.append(host);
      host.style.display = "";
      state.visible = true;
      await refreshScan(false);
      if (state.findKind === "text") {
        findTextInput.focus();
        findTextInput.select();
      }
      if (currentFindSpec()) await runFind(0);
    }

    function hide() {
      state.visible = false;
      host.style.display = "none";
      void callBridge("pm:clearHighlight", {});
      if (typeof config.onClose === "function") config.onClose();
    }

    function toggle() {
      if (state.visible) {
        hide();
      } else {
        void show();
      }
    }

    function destroy() {
      void callBridge("pm:clearHighlight", {});
      try { host.remove(); } catch {}
    }

    return {
      destroy,
      hide,
      isVisible: () => state.visible,
      refreshScan,
      show,
      toggle
    };
  }

  return { ERROR_MESSAGES, createFloatingBar };
});
