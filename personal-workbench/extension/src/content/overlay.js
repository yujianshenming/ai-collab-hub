(function exposeBlueRoleOverlay(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleOverlay = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (root) => {
  function createOverlay(options) {
    const config = options && typeof options === "object" ? options : {};
    if (!root || !root.document || !root.document.body) return null;
    const host = root.document.createElement("div");
    host.setAttribute("data-blue-role-extension-overlay", "true");
    host.style.cssText = [
      "position:fixed", "z-index:2147483647", "right:18px", "bottom:18px",
      "width:300px", "font:13px/1.45 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      "color:#173042", "pointer-events:none"
    ].join(";");
    const shadow = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;
    const style = root.document.createElement("style");
    style.textContent = [
      ":host{all:initial}", ".card{pointer-events:auto;background:#fffdf7;border:1px solid #96b7b0;",
      "border-radius:12px;box-shadow:0 8px 28px rgba(17,46,58,.22);padding:12px}",
      ".title{font-weight:700;margin-bottom:6px}.role{background:#e9f4ff;border-radius:7px;padding:7px;",
      "margin:7px 0;color:#0b4778}.role strong{display:block}.role small{color:#42677e}",
      ".status{margin:7px 0;white-space:pre-wrap}.hint{color:#526873;font-size:12px}",
      ".actions{display:flex;gap:6px;justify-content:flex-end;margin-top:9px}",
      "button{border:1px solid #9bb8b2;border-radius:7px;background:#fff;padding:5px 9px;",
      "cursor:pointer;font:inherit;color:#173042}button.primary{background:#0a6e8a;color:white;border-color:#0a6e8a}",
      "button:focus-visible{outline:2px solid #f59e0b;outline-offset:2px}"
    ].join("");
    const card = root.document.createElement("div");
    card.className = "card";
    const title = root.document.createElement("div");
    title.className = "title";
    title.textContent = config.title || "蓝色角色替换";
    const role = root.document.createElement("div");
    role.className = "role";
    const roleName = root.document.createElement("strong");
    const roleId = root.document.createElement("small");
    role.append(roleName, roleId);
    const status = root.document.createElement("div");
    status.className = "status";
    const hint = root.document.createElement("div");
    hint.className = "hint";
    const actions = root.document.createElement("div");
    actions.className = "actions";
    const stop = root.document.createElement("button");
    stop.type = "button";
    stop.textContent = "停止";
    stop.addEventListener("click", () => config.onStop && config.onStop());
    actions.append(stop);
    card.append(style, title, role, status, hint, actions);
    shadow.append(card);
    root.document.body.append(host);

    function update(next) {
      const state = next && typeof next === "object" ? next : {};
      roleName.textContent = state.label ? "角色：" + state.label : "尚未读取角色";
      roleId.textContent = state.id ? "ID：" + state.id : "";
      status.textContent = state.status || "";
      hint.textContent = state.hint || "";
      stop.disabled = state.canStop === false;
      stop.style.display = state.canStop === false ? "none" : "";
    }

    function destroy() {
      try { host.remove(); } catch {}
    }

    update({
      label: config.label,
      id: config.id,
      status: config.status || "",
      hint: config.hint || "",
      canStop: true
    });
    return { destroy, update };
  }

  return { createOverlay };
});
