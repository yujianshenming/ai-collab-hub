// ============ 审批决策纯逻辑测试（F3）：decideApproval / deriveDirFromArgs / buildEditedArgs / formatApprovalSummary ============
// 跑法：node --test tests/approval-flow.test.js
"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const {
  deriveDirFromArgs,
  decideApproval,
  deriveFileFromArgs,
  buildEditedArgs,
  formatApprovalSummary,
  MAX_SUMMARY_LENGTH
} = require("../agent-approval-core.js");

// ===== decideApproval =====

test("decideApproval - always 范围始终必问", () => {
  const verdict = decideApproval({ scope: "always", dir: "C:\\anywhere", approvedDirs: new Set(["C:\\anywhere"]) });
  assert.equal(verdict.needsAsk, true);
  assert.equal(verdict.reason, "always");
});

test("decideApproval - same_dir_this_session 已记住的目录不再问", () => {
  const dir = path.resolve("some", "dir");
  const verdict = decideApproval({ scope: "same_dir_this_session", dir, approvedDirs: new Set([dir]) });
  assert.equal(verdict.needsAsk, false);
  assert.equal(verdict.reason, "session_dir_remembered");
});

test("decideApproval - same_dir_this_session 未记住的目录必须问", () => {
  const dir = path.resolve("some", "dir");
  const verdict = decideApproval({ scope: "same_dir_this_session", dir, approvedDirs: new Set([path.resolve("other")]) });
  assert.equal(verdict.needsAsk, true);
  assert.equal(verdict.reason, "same_dir_this_session");
});

test("decideApproval - same_dir_this_session 但目录为空/缺失 approvedDirs 时仍要问", () => {
  assert.equal(decideApproval({ scope: "same_dir_this_session", dir: "", approvedDirs: new Set(["x"]) }).needsAsk, true);
  assert.equal(decideApproval({ scope: "same_dir_this_session", dir: path.resolve("a"), approvedDirs: null }).needsAsk, true);
  assert.equal(decideApproval({ scope: "same_dir_this_session", dir: "", approvedDirs: null }).needsAsk, true);
});

test("decideApproval - 未知/缺失 scope 保守必问", () => {
  assert.deepEqual(decideApproval({ scope: null, dir: "", approvedDirs: new Set() }), { needsAsk: true, reason: "unknown" });
  assert.deepEqual(decideApproval({ scope: "", dir: "x", approvedDirs: new Set() }), { needsAsk: true, reason: "unknown" });
  assert.deepEqual(decideApproval({ scope: "made_up", dir: "x", approvedDirs: new Set() }), { needsAsk: true, reason: "made_up" });
  assert.deepEqual(decideApproval({}), { needsAsk: true, reason: "unknown" });
});

// ===== deriveDirFromArgs =====

test("deriveDirFromArgs - 正常 path 返回其绝对目录", () => {
  const file = path.join(path.resolve("base"), "src", "app.js");
  assert.equal(deriveDirFromArgs({ path: file }), path.dirname(file));
});

test("deriveDirFromArgs - 相对路径先 resolve 再取目录（返回绝对目录）", () => {
  const dir = deriveDirFromArgs({ path: path.join("rel", "dir", "file.txt") });
  assert.ok(path.isAbsolute(dir));
  assert.equal(dir, path.dirname(path.resolve(path.join("rel", "dir", "file.txt"))));
});

test("deriveDirFromArgs - 无 path / 非字符串 path / 非对象参数返回空串", () => {
  assert.equal(deriveDirFromArgs({}), "");
  assert.equal(deriveDirFromArgs({ path: 123 }), "");
  assert.equal(deriveDirFromArgs({ path: "" }), "");
  assert.equal(deriveDirFromArgs(null), "");
  assert.equal(deriveDirFromArgs("C:\\x\\y.txt"), "");
});

// ===== buildEditedArgs =====

test("buildEditedArgs - write_file 映射到 content", () => {
  assert.deepEqual(buildEditedArgs("write_file", "hello"), { ok: true, editedArgs: { content: "hello" } });
});

test("buildEditedArgs - edit_file 映射到 new_content", () => {
  assert.deepEqual(buildEditedArgs("edit_file", "next"), { ok: true, editedArgs: { new_content: "next" } });
});

test("buildEditedArgs - 非字符串 editedContent 返回 null（未编辑）", () => {
  assert.deepEqual(buildEditedArgs("write_file", undefined), { ok: true, editedArgs: null });
  assert.deepEqual(buildEditedArgs("edit_file", null), { ok: true, editedArgs: null });
  assert.deepEqual(buildEditedArgs("write_file", 42), { ok: true, editedArgs: null });
});

test("buildEditedArgs - 超出大小上限拒绝", () => {
  const oversized = "a".repeat(512 * 1024 + 1);
  const verdict = buildEditedArgs("write_file", oversized);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.error.includes("大小上限"));
  // 恰好等于上限仍放行（边界）
  assert.equal(buildEditedArgs("write_file", "a".repeat(512 * 1024)).ok, true);
});

test("buildEditedArgs - 其他工具字符串也返回 null（不可编辑）", () => {
  assert.deepEqual(buildEditedArgs("execute_command", "node --version"), { ok: true, editedArgs: null });
  assert.deepEqual(buildEditedArgs("git_commit", "msg"), { ok: true, editedArgs: null });
});

// ===== formatApprovalSummary =====

test("formatApprovalSummary - execute_command 含「执行命令：」前缀与命令文本", () => {
  const text = formatApprovalSummary("execute_command", { command: "node --version" });
  assert.ok(text.startsWith("执行命令："));
  assert.ok(text.includes("node --version"));
  // 命令超长时截断到 400 字符窗口内
  const long = formatApprovalSummary("execute_command", { command: "x".repeat(1000) });
  assert.ok(long.length <= 400 + "执行命令：".length);
});

test("formatApprovalSummary - write_file 显示路径与内容字符数", () => {
  const text = formatApprovalSummary("write_file", { path: "src/a.js", content: "12345" });
  assert.ok(text.includes("写入文件："));
  assert.ok(text.includes("src/a.js"));
  assert.ok(text.includes("5 字符"));
});

test("formatApprovalSummary - edit_file 与 git_commit 有专用前缀", () => {
  assert.ok(formatApprovalSummary("edit_file", { path: "a.txt" }).startsWith("修改文件：a.txt"));
  assert.ok(formatApprovalSummary("git_commit", { message: "feat: x" }).startsWith("Git 提交：feat: x"));
});

test("formatApprovalSummary - 未知工具回退 JSON 摘要且总长不超过上限", () => {
  const text = formatApprovalSummary("mystery_tool", { a: 1 });
  assert.ok(text.startsWith("工具 mystery_tool："));
  assert.ok(text.includes('"a":1'));
});

test("formatApprovalSummary - 任意超长负载都截断到 MAX_SUMMARY_LENGTH 内", () => {
  const text = formatApprovalSummary("mystery_tool", { blob: "z".repeat(20000) });
  assert.ok(text.length <= MAX_SUMMARY_LENGTH);
  assert.equal(MAX_SUMMARY_LENGTH, 1024);
  // 空参数/非法参数不抛异常
  assert.ok(formatApprovalSummary("execute_command", null).startsWith("执行命令："));
  assert.ok(formatApprovalSummary("execute_command", undefined).includes(""));
});

// ===== 审批粒度（新增）=====
// 现有只有两档：always（每次必问）与 same_dir_this_session（同目录本会话内一律放行）。
// 后者在"放宽"方向上过粗：批准改一个文件，等于把那个目录里所有文件的写权限都给出去了。
// 缺的是更紧的一档 —— 只记住被批准的那个文件。
test("decideApproval - same_file_this_session 只放行同一个文件", () => {
  const dir = path.resolve("proj");
  const filePath = path.join(dir, "a.txt");
  const other = path.join(dir, "b.txt");
  // 已批准该文件 → 不再问
  assert.equal(decideApproval({
    scope: "same_file_this_session", dir, filePath,
    approvedDirs: new Set(), approvedFiles: new Set([filePath])
  }).needsAsk, false, "已批准的同一文件不应再问");
  // 同目录下的另一个文件 → 必须问
  assert.equal(decideApproval({
    scope: "same_file_this_session", dir, filePath: other,
    approvedDirs: new Set(), approvedFiles: new Set([filePath])
  }).needsAsk, true, "同目录的另一个文件必须重新审批");
  // 即使该目录被整体批准过，更紧的一档也不得被目录授权顺带放行
  assert.equal(decideApproval({
    scope: "same_file_this_session", dir, filePath: other,
    approvedDirs: new Set([dir]), approvedFiles: new Set()
  }).needsAsk, true, "文件级范围不得被目录级授权放宽");
});

test("decideApproval - same_file_this_session 缺少文件路径或集合时保守必问", () => {
  const dir = path.resolve("proj");
  assert.equal(decideApproval({ scope: "same_file_this_session", dir, filePath: "", approvedFiles: new Set(["x"]) }).needsAsk, true);
  assert.equal(decideApproval({ scope: "same_file_this_session", dir, filePath: path.join(dir, "a.txt"), approvedFiles: null }).needsAsk, true);
});

// 目录级授权不得反向放宽成文件级之外的东西：原有两档行为必须完全不变。
test("decideApproval - 新增文件级档位不改变原有两档行为", () => {
  const dir = path.resolve("proj");
  assert.equal(decideApproval({ scope: "always", dir, approvedDirs: new Set([dir]), approvedFiles: new Set([path.join(dir, "a.txt")]) }).needsAsk, true);
  assert.equal(decideApproval({ scope: "same_dir_this_session", dir, approvedDirs: new Set([dir]) }).needsAsk, false);
});

// 文件级路径推导：审批记住的必须是绝对文件路径，不能是目录。
test("deriveFileFromArgs - 返回绝对文件路径", () => {
  assert.equal(deriveFileFromArgs({ path: "proj/a.txt" }), path.resolve("proj/a.txt"));
  assert.equal(deriveFileFromArgs({}), "");
  assert.equal(deriveFileFromArgs(null), "");
});

// ===== 文件级授权的三层贯通 =====
// 纯逻辑支持文件级范围还不够：主进程必须维护 approvedFiles 集合、
// 审批解析必须接受 rememberFile，renderer 必须给出"只记住这个文件"的选项。
// 否则用户仍然只有"每次都问"和"整个目录都别问了"两种选择。
test("文件级授权必须贯通主进程、preload 与界面", () => {
  const fsSync = require("node:fs");
  const mainSource = fsSync.readFileSync(require.resolve("../main.js"), "utf8");
  const rendererSource = fsSync.readFileSync(require.resolve("../renderer.js"), "utf8");
  assert.match(mainSource, /sessionApprovedFiles/, "主进程必须维护会话级文件授权集合");
  assert.match(mainSource, /deriveFileFromArgs/, "主进程必须用核心逻辑推导文件路径");
  assert.match(mainSource, /approvedFiles/, "needsApproval 必须把文件集合传给 decideApproval");
  assert.match(mainSource, /rememberFile/, "审批解析必须支持只记住单个文件");
  assert.match(rendererSource, /rememberFile/, "renderer 必须提供文件级授权选项");
});
