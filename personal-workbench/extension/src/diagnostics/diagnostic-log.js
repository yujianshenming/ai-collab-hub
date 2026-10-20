(function exposeBlueRoleDiagnostics(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleDiagnostics = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const MAX_EVENTS = 120;
  const ALLOWED = new Set([
    "phase", "selection", "paste", "verification", "focus", "navigation", "error", "cleanup"
  ]);
  const PRIVATE_KEYS = new Set([
    "query", "text", "html", "plainText", "clipboard", "cookie", "token", "authorization", "body"
  ]);

  function bounded(value, max) {
    return String(value == null ? "" : value).slice(0, max || 160);
  }

  function sanitize(value, depth) {
    if (depth > 2 || value == null) return undefined;
    if (typeof value === "string") return bounded(value, 160);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.slice(0, 10).map((item) => sanitize(item, depth + 1));
    if (typeof value !== "object") return undefined;
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      if (PRIVATE_KEYS.has(String(key).toLowerCase())) continue;
      const next = sanitize(item, depth + 1);
      if (next !== undefined) output[bounded(key, 48)] = next;
    }
    return output;
  }

  function createDiagnosticLog(options) {
    const config = options && typeof options === "object" ? options : {};
    const enabled = config.enabled === true;
    const operationId = bounded(config.operationId, 96);
    const events = [];
    function add(type, detail) {
      if (!enabled || !ALLOWED.has(type)) return;
      events.push({
        type,
        at: Date.now(),
        operationId,
        detail: sanitize(detail && typeof detail === "object" ? detail : {}, 0)
      });
      while (events.length > MAX_EVENTS) events.shift();
    }
    function exportEvents() {
      return events.map((event) => ({
        type: event.type,
        at: event.at,
        operationId: event.operationId,
        detail: event.detail
      }));
    }
    return { add, exportEvents };
  }

  return { createDiagnosticLog, sanitize };
});
