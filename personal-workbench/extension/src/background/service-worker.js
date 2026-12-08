importScripts(
  "../core/role-clipboard.js",
  "../core/replace-state-machine.js",
  "../core/verification.js",
  "../storage/session-store.js",
  "../diagnostics/diagnostic-log.js"
);

(() => {
  const Clipboard = self.BlueRoleClipboard;
  const SessionStore = self.BlueRoleSessionStore;
  const operations = new Map();
  const MAX_ID = 128;

  function stringValue(value, max) {
    return String(value == null ? "" : value).slice(0, max || MAX_ID);
  }

  function validTabId(value) {
    return Number.isInteger(value) && value >= 0;
  }

  function extensionSender(sender) {
    return !sender || !sender.id || sender.id === chrome.runtime.id;
  }

  function publicState(value) {
    const state = value && typeof value === "object" ? value : {};
    return {
      phase: stringValue(state.phase, 64),
      operationId: stringValue(state.operationId, MAX_ID),
      mode: state.mode === "batch" ? "batch" : "single",
      attemptNumber: Number(state.attemptNumber || 0),
      verifiedCount: Number(state.verifiedCount || 0),
      pasteObserved: Number(state.pasteObserved || 0),
      trustedPasteObserved: Number(state.trustedPasteObserved || 0),
      lastError: state.lastError && {
        code: stringValue(state.lastError.code, 96)
      }
    };
  }

  function sendToTab(tabId, message) {
    return new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, message, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, code: "content-not-connected" });
            return;
          }
          resolve(response || { ok: true });
        });
      } catch {
        resolve({ ok: false, code: "content-not-connected" });
      }
    });
  }

  async function injectContent(tabId) {
    if (!validTabId(tabId)) return { ok: false, code: "invalid-tab" };
    if (!chrome.scripting || !chrome.scripting.executeScript) {
      return { ok: false, code: "scripting-unavailable" };
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world: "MAIN",
        files: [
          "src/core/prosemirror-engine.js",
          "src/content/page-bridge.js"
        ]
      });
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world: "ISOLATED",
        files: [
          "src/core/role-clipboard.js",
          "src/core/replace-state-machine.js",
          "src/core/verification.js",
          "src/diagnostics/diagnostic-log.js",
          "src/platform/polymas-adapter.js",
          "src/content/overlay.js",
          "src/content/floating-bar.js",
          "src/content/content-script.js"
        ]
      });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code: "content-injection-failed",
        message: stringValue(error && error.message, 160)
      };
    }
  }

  async function clearOperation(tabId, operationId) {
    const current = operations.get(tabId);
    if (!current || (operationId && current.operationId !== operationId)) return;
    operations.delete(tabId);
    await SessionStore.clear().catch(() => {});
  }

  async function startOperation(message) {
    const tabId = Number(message && message.tabId);
    if (!validTabId(tabId)) return { ok: false, code: "invalid-tab" };
    const snapshot = Clipboard.normalizeSnapshot(message && message.snapshot)
      || await SessionStore.get();
    if (!snapshot) return { ok: false, code: "invalid-role-snapshot" };
    const existing = operations.get(tabId);
    if (existing) {
      await sendToTab(tabId, { type: "operation:stop", reason: "replaced-by-new-operation" });
      operations.delete(tabId);
    }
    const injected = await injectContent(tabId);
    if (!injected.ok) return injected;
    const operationId = stringValue(message.operationId, MAX_ID)
      || "operation-" + Date.now().toString(36);
    const result = await sendToTab(tabId, {
      type: "operation:start",
      operationId,
      mode: message.mode === "batch" ? "batch" : "single",
      query: stringValue(message.query, 1000),
      snapshot,
      diagnostics: message.diagnostics === true
    });
    if (!result || result.ok !== true) return result || { ok: false, code: "start-rejected" };
    operations.set(tabId, {
      tabId,
      operationId,
      documentId: stringValue(result.documentId, MAX_ID),
      state: publicState({ phase: "role-ready", operationId }),
      startedAt: Date.now()
    });
    return {
      ok: true,
      operationId,
      documentId: stringValue(result.documentId, MAX_ID)
    };
  }

  async function stopOperation(message) {
    const tabId = Number(message && message.tabId);
    if (!validTabId(tabId)) return { ok: false, code: "invalid-tab" };
    const result = await sendToTab(tabId, {
      type: "operation:stop",
      reason: stringValue(message && message.reason, 96) || "user-cancelled"
    });
    await clearOperation(tabId);
    return result && result.ok === false ? result : { ok: true };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    if (!extensionSender(sender)) {
      sendResponse({ ok: false, code: "invalid-sender" });
      return false;
    }
    if (message.type === "role:store") {
      const snapshot = Clipboard.normalizeSnapshot(message.snapshot);
      if (!snapshot) {
        sendResponse({ ok: false, code: "invalid-role-snapshot" });
        return false;
      }
      SessionStore.set(snapshot).then((stored) => sendResponse({
        ok: Boolean(stored),
        code: stored ? "stored" : "invalid-role-snapshot",
        role: stored && {
          id: stored.role.id,
          label: stored.role.label,
          fingerprint: stored.fingerprint
        }
      })).catch(() => sendResponse({ ok: false, code: "session-store-error" }));
      return true;
    }
    if (message.type === "role:get") {
      SessionStore.get().then((snapshot) => sendResponse({
        ok: Boolean(snapshot),
        snapshot: snapshot || null
      })).catch(() => sendResponse({ ok: false, code: "session-store-error" }));
      return true;
    }
    if (message.type === "role:clear") {
      SessionStore.clear().then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false, code: "session-clear-error" }));
      return true;
    }
    if (message.type === "operation:start") {
      startOperation(message).then(sendResponse)
        .catch((error) => sendResponse({
          ok: false,
          code: "start-error",
          message: stringValue(error && error.message, 160)
        }));
      return true;
    }
    if (message.type === "operation:stop") {
      stopOperation(message).then(sendResponse)
        .catch(() => sendResponse({ ok: false, code: "stop-error" }));
      return true;
    }
    if (message.type === "operation:status") {
      const tabId = Number(message && message.tabId);
      const current = operations.get(tabId);
      if (!current) {
        sendResponse({ ok: true, active: false });
        return false;
      }
      sendResponse({
        ok: true,
        active: true,
        state: current.state,
        status: current.status || ""
      });
      return false;
    }
    if (message.type === "content:ready") {
      const tabId = sender && sender.tab && sender.tab.id;
      if (!validTabId(tabId)) {
        sendResponse({ ok: false, code: "invalid-tab" });
        return false;
      }
      const current = operations.get(tabId);
      if (current && message.documentId) current.documentId = stringValue(message.documentId, MAX_ID);
      sendResponse({
        ok: true,
        supported: message.supported === true,
        editorCount: Number(message.editorCount || 0)
      });
      return false;
    }
    if (message.type === "operation:state") {
      const tabId = sender && sender.tab && sender.tab.id;
      const current = operations.get(tabId);
      if (!current || current.operationId !== stringValue(message.operationId, MAX_ID)) {
        sendResponse({ ok: false, code: "stale-operation" });
        return false;
      }
      if (message.documentId && current.documentId
        && current.documentId !== stringValue(message.documentId, MAX_ID)) {
        sendResponse({ ok: false, code: "stale-document" });
        return false;
      }
      current.state = publicState(message.state);
      current.status = stringValue(message.status, 240);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "operation:complete") {
      const tabId = sender && sender.tab && sender.tab.id;
      const current = operations.get(tabId);
      if (current && current.operationId === stringValue(message.operationId, MAX_ID)) {
        operations.delete(tabId);
        SessionStore.clear().catch(() => {});
      }
      sendResponse({ ok: true });
      return false;
    }
    sendResponse({ ok: false, code: "unknown-message" });
    return false;
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo && changeInfo.status !== "loading") return;
    if (!operations.has(tabId)) return;
    sendToTab(tabId, { type: "operation:stop", reason: "navigation-aborted" }).catch(() => {});
    clearOperation(tabId, "navigation-aborted").catch(() => {});
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (!operations.has(tabId)) return;
    clearOperation(tabId).catch(() => {});
  });

  if (chrome.action && chrome.action.onClicked) {
    chrome.action.onClicked.addListener(async (tab) => {
      if (!tab || !validTabId(tab.id)) return;
      const toggled = await sendToTab(tab.id, { type: "bar:toggle" });
      if (toggled && toggled.ok) return;
      const injected = await injectContent(tab.id);
      if (!injected.ok) return;
      await sendToTab(tab.id, { type: "bar:open" });
    });
  }
})();
