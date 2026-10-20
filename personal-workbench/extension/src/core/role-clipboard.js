(function exposeBlueRoleClipboard(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleClipboard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const ROLE_TAG = "blue";
  const ROLE_TYPE = "role";
  const ROLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const MAX_HTML = 80000;
  const MAX_TEXT = 10000;
  const MAX_LABEL = 256;
  const ALLOWED_WRAPPER_TAGS = new Set(["div", "p", "span", "br", "section", "article"]);
  const DANGEROUS_HTML = /<(?:script|style|iframe|object|embed|svg|math|form|input|textarea|select|video|audio|link|meta)\b|(?:\bon[a-z]+\s*=|javascript\s*:|data\s*:\s*text\/html)/i;

  function bounded(value, max) {
    return String(value == null ? "" : value).slice(0, max);
  }

  function escapeText(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function escapeAttribute(value) {
    return escapeText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function decodeEntities(value) {
    return String(value == null ? "" : value)
      .replace(/&#x([0-9a-f]+);?/gi, (_all, hex) => {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code) : "";
      })
      .replace(/&#([0-9]+);?/g, (_all, digits) => {
        const code = Number.parseInt(digits, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code) : "";
      })
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&#39;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");
  }

  function normalizeVisibleText(value) {
    return decodeEntities(value)
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function hash(value) {
    let result = 2166136261;
    for (const char of String(value == null ? "" : value)) {
      result ^= char.codePointAt(0);
      result = Math.imul(result, 16777619);
    }
    return (result >>> 0).toString(16).padStart(8, "0");
  }

  function parseAttributes(source) {
    const attrs = {};
    const seen = new Set();
    let offset = 0;
    const raw = String(source == null ? "" : source);
    while (offset < raw.length) {
      const space = /^\s*/.exec(raw.slice(offset));
      offset += space ? space[0].length : 0;
      if (offset >= raw.length) break;
      const match = /^([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/.exec(raw.slice(offset));
      if (!match) return null;
      const name = match[1].toLowerCase();
      if (seen.has(name) || !["data-type", "data-id", "data-label"].includes(name)) return null;
      seen.add(name);
      attrs[name] = decodeEntities(match[2]);
      offset += match[0].length;
    }
    return seen.size === 3 ? attrs : null;
  }

  function canonicalRoleHtml(role) {
    return "<blue data-type=\"role\" data-id=\"" + escapeAttribute(role.id)
      + "\" data-label=\"" + escapeAttribute(role.label) + "\">"
      + escapeText(role.text || role.label) + "</blue>";
  }

  function parseSingleRoleNode(value) {
    const raw = bounded(value, MAX_HTML).trim();
    if (!raw || raw.length > MAX_HTML || DANGEROUS_HTML.test(raw)) return null;
    const match = /^<blue\s+([^>]*)>([\s\S]*)<\/blue>$/i.exec(raw);
    if (!match) return null;
    if (/<\s*blue\b/i.test(match[2]) || /<[^>]+>/.test(match[2])) return null;
    const attrs = parseAttributes(match[1]);
    if (!attrs || attrs["data-type"] !== ROLE_TYPE) return null;
    const id = String(attrs["data-id"] || "").trim();
    const label = String(attrs["data-label"] || "").trim();
    const text = normalizeVisibleText(match[2]);
    if (!ROLE_ID_PATTERN.test(id) || !label || label.length > MAX_LABEL || !text) return null;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(id + label + text)) return null;
    return { id, label, text, html: canonicalRoleHtml({ id, label, text }) };
  }

  function wrapperTagsAreSafe(html, roleNode) {
    const rest = String(html).replace(roleNode, "");
    const tags = rest.match(/<\/?([A-Za-z][A-Za-z0-9-]*)\b[^>]*>/g) || [];
    for (const tag of tags) {
      const nameMatch = /^<\/?([A-Za-z][A-Za-z0-9-]*)\b/i.exec(tag);
      const name = nameMatch ? nameMatch[1].toLowerCase() : "";
      if (!ALLOWED_WRAPPER_TAGS.has(name)) return false;
      if (/\b(?:on[a-z]+|style|href|src|srcdoc|action|formaction)\s*=/i.test(tag)) return false;
    }
    return true;
  }

  function parseRoleClipboard(input) {
    const source = input && typeof input === "object" ? input : {};
    const html = bounded(source.html, MAX_HTML).trim();
    const plainText = bounded(source.text, MAX_TEXT).trim();
    const rtf = bounded(source.rtf, MAX_TEXT).trim();
    if (!html || DANGEROUS_HTML.test(html)) return null;
    const nodes = html.match(/<blue\b[^>]*>[\s\S]*?<\/blue>/gi) || [];
    if (nodes.length !== 1) return null;
    const role = parseSingleRoleNode(nodes[0]);
    if (!role || !wrapperTagsAreSafe(html, nodes[0])) return null;
    const visible = normalizeVisibleText(
      html.replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<[^>]*>/g, " ")
    );
    if (visible !== normalizeVisibleText(role.text)) return null;
    return {
      role: { id: role.id, label: role.label, text: role.text },
      html: role.html,
      text: plainText || role.text,
      rtf: rtf ? "[present]" : "",
      source: "html",
      fingerprint: hash(role.id + "\u0000" + role.label + "\u0000" + role.text + "\u0000" + role.html),
      createdAt: Date.now()
    };
  }

  function normalizeSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return null;
    const parsed = parseRoleClipboard({
      html: snapshot.html,
      text: snapshot.text,
      rtf: snapshot.rtf
    });
    if (!parsed || parsed.role.id !== String(snapshot.role && snapshot.role.id || "").trim()
      || parsed.role.label !== String(snapshot.role && snapshot.role.label || "").trim()) return null;
    return parsed;
  }

  function isRoleTagText(value) {
    return /<blue\b/i.test(String(value == null ? "" : value));
  }

  return {
    ROLE_TAG,
    ROLE_TYPE,
    ROLE_ID_PATTERN,
    MAX_HTML,
    MAX_TEXT,
    canonicalRoleHtml,
    decodeEntities,
    hash,
    isRoleTagText,
    normalizeSnapshot,
    parseRoleClipboard,
    parseSingleRoleNode
  };
});
