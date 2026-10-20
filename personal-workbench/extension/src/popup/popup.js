(function installBlueRolePopup(root) {
  const Clipboard = root.BlueRoleClipboard;
  const $ = (id) => root.document.getElementById(id);
  const readButton = $("read-role");
  const singleButton = $("start-single");
  const batchButton = $("start-batch");
  const stopButton = $("stop");
  const queryInput = $("query");
  const status = $("status");
  const preview = $("role-preview");
  const label = $("role-label");
  const id = $("role-id");
  let snapshot = null;
  let tabId = null;
  let pollTimer = 0;

  function setStatus(message) {
    status.textContent = String(message || "");
  }

  function setBusy(busy) {
    readButton.disabled = busy;
    singleButton.disabled = busy || !snapshot;
    batchButton.disabled = busy || !snapshot;
    queryInput.disabled = busy;
    stopButton.hidden = !busy;
  }

  function showSnapshot(next) {
    snapshot = next || null;
    preview.hidden = !snapshot;
    label.textContent = snapshot ? "角色：" + snapshot.role.label : "";
    id.textContent = snapshot ? "ID：" + snapshot.role.id : "";
    singleButton.disabled = !snapshot;
    batchButton.disabled = !snapshot;
  }

  async function runtimeMessage(message) {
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

  async function activeTab() {
    const tabs = await new Promise((resolve) => {
      try {
        root.chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      } catch {
        resolve([]);
      }
    });
    return Array.isArray(tabs) && tabs[0] ? tabs[0] : null;
  }

  async function readClipboardPayload() {
    if (!root.navigator.clipboard || typeof root.navigator.clipboard.read !== "function") {
      throw new Error("当前浏览器不能读取富文本剪贴板，请使用支持 Clipboard read 的 Chrome/Edge。");
    }
    const items = await root.navigator.clipboard.read();
    if (!items || !items.length) throw new Error("剪贴板为空。");
    let html = "";
    let text = "";
    let rtf = "";
    for (const item of items.slice(0, 4)) {
      if (item.types.includes("text/html")) {
        html = await (await item.getType("text/html")).text();
      }
      if (item.types.includes("text/plain")) {
        text = await (await item.getType("text/plain")).text();
      }
      if (item.types.includes("text/rtf")) {
        rtf = await (await item.getType("text/rtf")).text();
      }
      if (html) break;
    }
    return { html, text, rtf };
  }

  async function readRole() {
    setStatus("正在读取富文本剪贴板…");
    try {
      const payload = await readClipboardPayload();
      const parsed = Clipboard.parseRoleClipboard(payload);
      if (!parsed) {
        showSnapshot(null);
        setStatus("未找到恰好一个合法蓝色角色。请从平台正文复制真实角色，不要复制替换框里的标签。");
        return;
      }
      const stored = await runtimeMessage({ type: "role:store", snapshot: parsed });
      if (!stored.ok) {
        showSnapshot(null);
        setStatus("角色读取失败：" + (stored.code || "session-store-error"));
        return;
      }
      showSnapshot(parsed);
      setStatus("已读取角色。现在输入查找文字。");
    } catch (error) {
      setStatus(String(error && error.message || "读取剪贴板失败。"));
    }
  }

  async function start(mode) {
    const query = String(queryInput.value || "").trim();
    if (!snapshot) {
      setStatus("请先读取已复制角色。");
      return;
    }
    if (!query) {
      setStatus("请输入查找文字。");
      queryInput.focus();
      return;
    }
    const tab = await activeTab();
    if (!tab || !Number.isInteger(tab.id)) {
      setStatus("找不到当前标签页。");
      return;
    }
    tabId = tab.id;
    setBusy(true);
    setStatus(mode === "batch"
      ? "正在准备引导式批量替换…"
      : "正在准备单处替换…");
    const result = await runtimeMessage({
      type: "operation:start",
      tabId,
      mode,
      query,
      snapshot,
      diagnostics: false,
      operationId: "popup-" + Date.now().toString(36)
    });
    if (!result.ok) {
      setBusy(false);
      setStatus("启动失败：" + (result.code || "unknown"));
      return;
    }
    setStatus("已在正文中选中目标，请按 Ctrl+V/⌘V。");
    pollTimer = root.setInterval(pollState, 350);
  }

  async function pollState() {
    if (!Number.isInteger(tabId)) return;
    const result = await runtimeMessage({ type: "operation:status", tabId });
    if (!result.ok || !result.active) {
      if (pollTimer) root.clearInterval(pollTimer);
      pollTimer = 0;
      setBusy(false);
      if (result.status) setStatus(result.status);
      return;
    }
    if (result.status) setStatus(result.status);
  }

  async function stop() {
    if (!Number.isInteger(tabId)) return;
    await runtimeMessage({ type: "operation:stop", tabId, reason: "user-cancelled" });
    if (pollTimer) root.clearInterval(pollTimer);
    pollTimer = 0;
    setBusy(false);
    setStatus("已停止，不会自动重试。");
  }

  readButton.addEventListener("click", readRole);
  singleButton.addEventListener("click", () => start("single"));
  batchButton.addEventListener("click", () => start("batch"));
  stopButton.addEventListener("click", stop);
  showSnapshot(null);
})(typeof window !== "undefined" ? window : null);
