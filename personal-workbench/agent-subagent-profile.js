// 受控子代理 profile：权限只由主进程内置配置决定，不接受 renderer 自定义。
"use strict";

const TOOL_NAMES = new Set([
  "read_file",
  "list_directory",
  "search_files",
  "write_file",
  "edit_file",
  "execute_command",
  "git_status",
  "git_diff",
  "git_commit",
  "write_memory"
]);

const LIMITS = Object.freeze({
  maxDepth: 2,
  maxConcurrent: 4,
  maxToolSteps: 25,
  timeoutMs: 10 * 60 * 1000,
  maxResultBytes: 256 * 1024,
  maxTotalTokens: 256000
});

const BUILTIN_PROFILES = Object.freeze({
  researcher: Object.freeze({
    name: "researcher",
    description: "只读分析子代理，用于检索文件、代码和 Git 信息。",
    allowedTools: Object.freeze(["read_file", "list_directory", "search_files", "git_status", "git_diff"]),
    maxDepth: 1,
    maxConcurrent: 2,
    maxToolSteps: 8,
    timeoutMs: 120000,
    maxResultBytes: 16 * 1024,
    maxTotalTokens: 64000,
    allowWrite: false,
    allowCommand: false,
    approvalPolicy: "inherit-but-always-for-side-effects"
  }),
  builder: Object.freeze({
    name: "builder",
    description: "受控实现子代理，可写文件和执行白名单命令，但不能提交 Git。",
    allowedTools: Object.freeze(["read_file", "list_directory", "search_files", "write_file", "edit_file", "execute_command", "git_status", "git_diff", "write_memory"]),
    maxDepth: 1,
    maxConcurrent: 1,
    maxToolSteps: 12,
    timeoutMs: 180000,
    maxResultBytes: 32 * 1024,
    maxTotalTokens: 96000,
    allowWrite: true,
    allowCommand: true,
    approvalPolicy: "always-for-side-effects"
  })
});

function cloneProfile(profile) {
  if (!profile || typeof profile !== "object") return null;
  return {
    ...profile,
    allowedTools: Array.isArray(profile.allowedTools) ? [...profile.allowedTools] : []
  };
}

function validateSubagentProfile(profile) {
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    return { ok: false, error: "子代理 profile 必须是对象" };
  }
  const name = String(profile.name || "").trim();
  const builtin = BUILTIN_PROFILES[name];
  if (!builtin) return { ok: false, error: "未知的子代理 profile" };
  const expected = builtin;
  const allowedTools = Array.isArray(profile.allowedTools) ? [...new Set(profile.allowedTools.map(String))] : [];
  if (allowedTools.length !== profile.allowedTools.length || allowedTools.some((tool) => !TOOL_NAMES.has(tool))) {
    return { ok: false, error: "profile 包含未知或重复工具" };
  }
  for (const key of ["maxDepth", "maxConcurrent", "maxToolSteps", "timeoutMs", "maxResultBytes", "maxTotalTokens"]) {
    const value = Number(profile[key]);
    if (!Number.isSafeInteger(value) || value < 1 || value > LIMITS[key]) {
      return { ok: false, error: `profile ${key} 超出安全上限` };
    }
  }
  if (profile.allowWrite !== Boolean(expected.allowWrite) || profile.allowCommand !== Boolean(expected.allowCommand)) {
    return { ok: false, error: "profile 权限字段不可自行提升" };
  }
  if (!Array.isArray(profile.allowedTools) || profile.allowedTools.length !== expected.allowedTools.length
    || expected.allowedTools.some((tool) => !allowedTools.includes(tool))) {
    return { ok: false, error: "profile 工具集合不可自行修改" };
  }
  if (String(profile.approvalPolicy || "") !== expected.approvalPolicy) {
    return { ok: false, error: "profile 审批策略不可自行修改" };
  }
  return { ok: true, profile: cloneProfile(expected) };
}

function getSubagentProfile(name) {
  const profile = BUILTIN_PROFILES[String(name || "").trim()];
  return cloneProfile(profile);
}

function listSubagentProfiles() {
  return Object.values(BUILTIN_PROFILES).map((profile) => ({
    name: profile.name,
    description: profile.description,
    allowedTools: [...profile.allowedTools],
    maxDepth: profile.maxDepth,
    maxConcurrent: profile.maxConcurrent,
    maxToolSteps: profile.maxToolSteps,
    timeoutMs: profile.timeoutMs,
    maxResultBytes: profile.maxResultBytes,
    maxTotalTokens: profile.maxTotalTokens,
    allowWrite: profile.allowWrite,
    allowCommand: profile.allowCommand,
    approvalPolicy: profile.approvalPolicy
  }));
}

function filterToolsForProfile(profile, definitions) {
  const validated = validateSubagentProfile(profile);
  if (!validated.ok || !Array.isArray(definitions)) return [];
  const allowed = new Set(validated.profile.allowedTools);
  return definitions.filter((definition) => allowed.has(String(definition?.function?.name || "")));
}

module.exports = {
  BUILTIN_PROFILES,
  LIMITS,
  getSubagentProfile,
  listSubagentProfiles,
  validateSubagentProfile,
  filterToolsForProfile
};
