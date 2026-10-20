const assert = require("node:assert/strict");
const test = require("node:test");

const {
  getSubagentProfile,
  listSubagentProfiles,
  validateSubagentProfile,
  filterToolsForProfile
} = require("../agent-subagent-profile.js");

const definitions = [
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
].map((name) => ({ type: "function", function: { name, description: name, parameters: { type: "object" } } }));

test("内置 profile 暴露完整的资源与权限边界", () => {
  const profile = getSubagentProfile("researcher");
  assert.ok(profile);
  for (const key of ["name", "description", "allowedTools", "maxDepth", "maxConcurrent", "maxToolSteps", "timeoutMs", "maxResultBytes", "maxTotalTokens", "allowWrite", "allowCommand", "approvalPolicy"]) {
    assert.ok(Object.hasOwn(profile, key), `缺少 ${key}`);
  }
  assert.equal(profile.allowWrite, false);
  assert.equal(profile.allowCommand, false);
  assert.ok(profile.maxDepth >= 1);
  assert.ok(profile.maxToolSteps > 0);
});

test("未知 profile 和越界配置被拒绝，不能由调用方提高权限", () => {
  assert.equal(getSubagentProfile("unknown"), null);
  assert.equal(validateSubagentProfile({ name: "unknown" }).ok, false);
  const researcher = getSubagentProfile("researcher");
  const result = validateSubagentProfile({
    ...researcher,
    maxDepth: 99,
    maxTotalTokens: Number.MAX_SAFE_INTEGER,
    allowedTools: [...researcher.allowedTools, "write_file"]
  });
  assert.equal(result.ok, false);
});

test("researcher 不能看到写入和命令工具，builder 仍不能提交 git", () => {
  const researcher = getSubagentProfile("researcher");
  const builder = getSubagentProfile("builder");
  const readOnly = filterToolsForProfile(researcher, definitions).map((item) => item.function.name);
  const writable = filterToolsForProfile(builder, definitions).map((item) => item.function.name);
  assert.ok(readOnly.includes("read_file"));
  assert.ok(readOnly.includes("git_diff"));
  assert.ok(!readOnly.includes("write_file"));
  assert.ok(!readOnly.includes("execute_command"));
  assert.ok(writable.includes("write_file"));
  assert.ok(writable.includes("execute_command"));
  assert.ok(!writable.includes("git_commit"));
});

test("列表只返回固定 profile 的脱敏元数据，结果互不共享可变数组", () => {
  const profiles = listSubagentProfiles();
  assert.deepEqual(profiles.map((item) => item.name), ["researcher", "builder"]);
  assert.ok(profiles.every((item) => !Object.hasOwn(item, "secret")));
  profiles[0].allowedTools.push("git_commit");
  assert.ok(!getSubagentProfile("researcher").allowedTools.includes("git_commit"));
});
