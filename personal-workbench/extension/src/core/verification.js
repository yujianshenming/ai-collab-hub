(function exposeBlueRoleVerification(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleVerification = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  function text(value) {
    return String(value == null ? "" : value);
  }

  function countOccurrences(value, query) {
    const source = text(value);
    const needle = text(query);
    if (!needle) return 0;
    let count = 0;
    let from = 0;
    while (from <= source.length - needle.length) {
      const index = source.indexOf(needle, from);
      if (index < 0) break;
      count += 1;
      from = index + needle.length;
    }
    return count;
  }

  function roleKey(role) {
    if (!role || typeof role !== "object") return "";
    return text(role.id).trim() + "\u0000" + text(role.label).trim();
  }

  function countRole(roles, expected) {
    const key = roleKey(expected);
    return (Array.isArray(roles) ? roles : [])
      .filter((role) => roleKey(role) === key).length;
  }

  function verifyReplacement(before, after, expected) {
    const prior = before && typeof before === "object" ? before : {};
    const next = after && typeof after === "object" ? after : {};
    const target = expected && typeof expected === "object" ? expected : {};
    if (next.literalTagVisible === true) {
      return { ok: false, code: "literal-tag", reason: "页面出现可见蓝色标签字面量" };
    }
    const beforeCount = Number.isFinite(prior.queryCount)
      ? prior.queryCount : countOccurrences(prior.text, target.query);
    const afterCount = Number.isFinite(next.queryCount)
      ? next.queryCount : countOccurrences(next.text, target.query);
    if (beforeCount - afterCount !== 1) {
      return {
        ok: false,
        code: "original-count-mismatch",
        beforeCount,
        afterCount
      };
    }
    const beforeRoleCount = countRole(prior.roles, target.role);
    const afterRoleCount = countRole(next.roles, target.role);
    if (afterRoleCount - beforeRoleCount !== 1) {
      return {
        ok: false,
        code: "identity-count-mismatch",
        beforeRoleCount,
        afterRoleCount
      };
    }
    if (target.locationFingerprint && next.locationFingerprint !== target.locationFingerprint) {
      return {
        ok: false,
        code: "location-mismatch",
        expected: target.locationFingerprint,
        actual: next.locationFingerprint || ""
      };
    }
    if (target.editorKey && next.editorKey && target.editorKey !== next.editorKey) {
      return {
        ok: false,
        code: "editor-mismatch",
        expected: target.editorKey,
        actual: next.editorKey
      };
    }
    if (target.role && (!text(target.role.id).trim() || !text(target.role.label).trim())) {
      return { ok: false, code: "invalid-role-identity" };
    }
    return {
      ok: true,
      code: "verified",
      beforeCount,
      afterCount,
      beforeRoleCount,
      afterRoleCount
    };
  }

  function noVisibleRoleLiteral(value) {
    return !/<blue\b/i.test(text(value));
  }

  return {
    countOccurrences,
    noVisibleRoleLiteral,
    roleKey,
    verifyReplacement
  };
});
