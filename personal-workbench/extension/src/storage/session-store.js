(function exposeBlueRoleSessionStore(root, factory) {
  const api = factory(root && root.chrome);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleSessionStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (chromeApi) => {
  const KEY = "blueRoleExtensionSession";
  const MAX_TTL_MS = 15 * 60 * 1000;
  let memory = null;

  function sanitize(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return null;
    return {
      role: snapshot.role && {
        id: String(snapshot.role.id || "").slice(0, 64),
        label: String(snapshot.role.label || "").slice(0, 256),
        text: String(snapshot.role.text || "").slice(0, 256)
      },
      html: String(snapshot.html || "").slice(0, 2048),
      text: String(snapshot.text || "").slice(0, 512),
      fingerprint: String(snapshot.fingerprint || "").slice(0, 96),
      createdAt: Number(snapshot.createdAt || Date.now())
    };
  }

  function fresh(value) {
    const item = sanitize(value);
    if (!item || !item.role || !item.role.id || !item.role.label) return null;
    if (Date.now() - item.createdAt > MAX_TTL_MS) return null;
    return item;
  }

  async function set(snapshot) {
    const item = fresh(snapshot);
    memory = item;
    if (chromeApi && chromeApi.storage && chromeApi.storage.session && item) {
      await chromeApi.storage.session.set({ [KEY]: item });
    }
    return item;
  }

  async function get() {
    if (memory) {
      const item = fresh(memory);
      if (item) return item;
      memory = null;
    }
    if (chromeApi && chromeApi.storage && chromeApi.storage.session) {
      const result = await chromeApi.storage.session.get(KEY);
      const item = fresh(result && result[KEY]);
      memory = item;
      return item;
    }
    return null;
  }

  async function clear() {
    memory = null;
    if (chromeApi && chromeApi.storage && chromeApi.storage.session) {
      await chromeApi.storage.session.remove(KEY);
    }
  }

  function ttlMs() {
    return MAX_TTL_MS;
  }

  return { clear, get, set, ttlMs };
});
