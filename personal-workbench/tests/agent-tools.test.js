// ============ Agent 工具定义测试（P2）============
"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  ALL_TOOLS,
  getToolDefinitions,
  getToolByName,
  requiresApproval,
  getApprovalScope
} = require("../agent-tools.js");

test("ALL_TOOLS - 应包含 11 个工具", () => {
  assert.equal(ALL_TOOLS.length, 11);
});

test("ALL_TOOLS - 每个工具必须有 name 和 description", () => {
  ALL_TOOLS.forEach((tool) => {
    assert.ok(tool.name, `工具必须有 name: ${JSON.stringify(tool)}`);
    assert.equal(typeof tool.name, "string");
    assert.ok(tool.description, `工具必须有 description: ${tool.name}`);
    assert.equal(typeof tool.description, "string");
  });
});

test("ALL_TOOLS - 每个工具必须有 parameters 且符合 JSON Schema", () => {
  ALL_TOOLS.forEach((tool) => {
    assert.ok(tool.parameters, `工具 ${tool.name} 必须有 parameters`);
    assert.equal(tool.parameters.type, "object");
    assert.ok(tool.parameters.properties, `工具 ${tool.name} parameters 必须有 properties`);
  });
});

test("ALL_TOOLS - 每个工具必须有 requires_approval 属性", () => {
  ALL_TOOLS.forEach((tool) => {
    assert.equal(typeof tool.requires_approval, "boolean", `工具 ${tool.name} 必须有 boolean 类型的 requires_approval`);
  });
});

test("getToolDefinitions - 返回符合 OpenAI function calling 格式的数组", () => {
  const defs = getToolDefinitions();
  assert.ok(Array.isArray(defs));
  assert.equal(defs.length, 11);

  defs.forEach((def) => {
    assert.equal(def.type, "function");
    assert.ok(def.function);
    assert.ok(def.function.name);
    assert.ok(def.function.description);
    assert.ok(def.function.parameters);
  });
});

test("getToolDefinitions - 不应包含内部字段（requires_approval, approval_scope）", () => {
  const defs = getToolDefinitions();
  defs.forEach((def) => {
    assert.equal(def.function.requires_approval, undefined);
    assert.equal(def.function.approval_scope, undefined);
  });
});

test("getToolByName - 应找到存在的工具", () => {
  const tool = getToolByName("read_file");
  assert.ok(tool);
  assert.equal(tool.name, "read_file");
});

test("getToolByName - 不存在的工具应返回 null", () => {
  const tool = getToolByName("nonexistent_tool");
  assert.equal(tool, null);
});

test("getToolByName - 所有 9 个工具都能通过名称找到", () => {
  const names = [
    "read_file",
    "list_directory",
    "search_files",
    "write_file",
    "edit_file",
    "execute_command",
    "git_status",
    "git_diff",
    "git_commit"
  ];

  names.forEach((name) => {
    const tool = getToolByName(name);
    assert.ok(tool, `应找到工具: ${name}`);
    assert.equal(tool.name, name);
  });
});

test("requiresApproval - 只读工具不需要审批", () => {
  assert.equal(requiresApproval("read_file"), false);
  assert.equal(requiresApproval("list_directory"), false);
  assert.equal(requiresApproval("search_files"), false);
  assert.equal(requiresApproval("git_status"), false);
  assert.equal(requiresApproval("git_diff"), false);
});

test("requiresApproval - 写入工具需要审批", () => {
  assert.equal(requiresApproval("write_file"), true);
  assert.equal(requiresApproval("edit_file"), true);
});

test("requiresApproval - 命令执行工具需要审批", () => {
  assert.equal(requiresApproval("execute_command"), true);
});

test("requiresApproval - Git 提交需要审批", () => {
  assert.equal(requiresApproval("git_commit"), true);
});

test("requiresApproval - 不存在的工具返回 false", () => {
  assert.equal(requiresApproval("nonexistent"), false);
});

test("getApprovalScope - write_file 和 edit_file 使用 same_dir_this_session", () => {
  assert.equal(getApprovalScope("write_file"), "same_dir_this_session");
  assert.equal(getApprovalScope("edit_file"), "same_dir_this_session");
});

test("getApprovalScope - execute_command 使用 always", () => {
  assert.equal(getApprovalScope("execute_command"), "always");
});

test("getApprovalScope - git_commit 使用 always", () => {
  assert.equal(getApprovalScope("git_commit"), "always");
});

test("getApprovalScope - 只读工具返回 null", () => {
  assert.equal(getApprovalScope("read_file"), null);
  assert.equal(getApprovalScope("git_status"), null);
});

test("工具参数验证 - read_file 必须有 path 参数", () => {
  const tool = getToolByName("read_file");
  assert.ok(tool.parameters.required.includes("path"));
  assert.equal(tool.parameters.properties.path.type, "string");
});

test("工具参数验证 - write_file 必须有 path 和 content 参数", () => {
  const tool = getToolByName("write_file");
  assert.ok(tool.parameters.required.includes("path"));
  assert.ok(tool.parameters.required.includes("content"));
});

test("工具参数验证 - edit_file 必须有 path, old_content, new_content 参数", () => {
  const tool = getToolByName("edit_file");
  assert.ok(tool.parameters.required.includes("path"));
  assert.ok(tool.parameters.required.includes("old_content"));
  assert.ok(tool.parameters.required.includes("new_content"));
});

test("工具参数验证 - execute_command 必须有 command 参数，cwd 可选", () => {
  const tool = getToolByName("execute_command");
  assert.ok(tool.parameters.required.includes("command"));
  assert.ok(tool.parameters.properties.cwd);
  assert.equal(tool.parameters.required.includes("cwd"), false);
});

test("工具参数验证 - search_files 必须有 pattern 参数，path 可选", () => {
  const tool = getToolByName("search_files");
  assert.ok(tool.parameters.required.includes("pattern"));
  assert.ok(tool.parameters.properties.path);
  assert.equal(tool.parameters.required.includes("path"), false);
});

test("工具参数验证 - execute_command 声明可选 timeout_ms 且限制为正数", () => {
  const tool = getToolByName("execute_command");
  assert.ok(tool.parameters.properties.timeout_ms);
  assert.equal(tool.parameters.properties.timeout_ms.type, "number");
  assert.equal(tool.parameters.required.includes("timeout_ms"), false);
  assert.equal(tool.parameters.properties.timeout_ms.minimum, 1);
});

test("delegate_task - 委派始终逐次审批并限制 profile 与任务长度", () => {
  const tool = getToolByName("delegate_task");
  assert.ok(tool);
  assert.equal(tool.requires_approval, true);
  assert.equal(tool.approval_scope, "always");
  assert.deepEqual(tool.parameters.required, ["profile", "task"]);
  assert.deepEqual(tool.parameters.properties.profile.enum, ["researcher", "builder"]);
  assert.equal(tool.parameters.properties.task.maxLength, 8000);
  assert.equal(tool.parameters.properties.wait.type, "boolean");
});
test("命令白名单 - execute_command 保留可审计的程序提示", () => {
  const tool = getToolByName("execute_command");
  assert.deepEqual(tool.allowed_commands, ["npm", "git", "python", "node", "npx"]);
});

test("命令白名单 - 白名单应包含常见命令", () => {
  const tool = getToolByName("execute_command");
  assert.ok(tool.allowed_commands.includes("npm"));
  assert.ok(tool.allowed_commands.includes("git"));
  assert.ok(tool.allowed_commands.includes("node"));
});

