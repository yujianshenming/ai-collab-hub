// ============ 审批决策纯逻辑（F3）：目录推导/放行判定/编辑参数净化/摘要 ============
"use strict";
const path = require("node:path");

const MAX_SUMMARY_LENGTH = 1024;
const MAX_EDITED_CONTENT_LENGTH = 512 * 1024;

function deriveDirFromArgs(args) {
  const raw = args && typeof args === "object" && typeof args.path === "string" ? args.path : "";
  if (!raw) return "";
  try { return path.dirname(path.resolve(raw)); } catch { return ""; }
}

// 审批记住的是绝对文件路径（目录级用 deriveDirFromArgs）。
function deriveFileFromArgs(args) {
  const raw = args && typeof args === "object" && typeof args.path === "string" ? args.path : "";
  if (!raw) return "";
  try { return path.resolve(raw); } catch { return ""; }
}

// scope: "always" | "same_dir_this_session" | "same_file_this_session" | null/其他
// approvedDirs / approvedFiles: Set<string>
// same_file_this_session 比目录级更紧：只放行被批准过的那个文件，
// 且不得被目录级授权顺带放宽 —— 否则"只批这一个文件"的承诺就是假的。
function decideApproval({ scope, dir, filePath, approvedDirs, approvedFiles }) {
  if (scope === "same_file_this_session") {
    if (filePath && approvedFiles && approvedFiles.has(filePath)) {
      return { needsAsk: false, reason: "session_file_remembered" };
    }
    return { needsAsk: true, reason: "same_file_this_session" };
  }
  if (scope === "same_dir_this_session" && dir && approvedDirs && approvedDirs.has(dir)) {
    return { needsAsk: false, reason: "session_dir_remembered" };
  }
  return { needsAsk: true, reason: scope === "always" ? "always" : scope || "unknown" };
}

// renderer 只回传 editedContent 字符串；按工具映射为 executor 参数名
function buildEditedArgs(toolName, editedContent) {
  if (typeof editedContent !== "string") return { ok: true, editedArgs: null };
  if (editedContent.length > MAX_EDITED_CONTENT_LENGTH) return { ok: false, error: "编辑内容超过大小上限" };
  if (toolName === "write_file") return { ok: true, editedArgs: { content: editedContent } };
  if (toolName === "edit_file") return { ok: true, editedArgs: { new_content: editedContent } };
  return { ok: true, editedArgs: null };
}

function formatApprovalSummary(toolName, args) {
  const a = args && typeof args === "object" ? args : {};
  let text = "";
  if (toolName === "execute_command") text = `执行命令：${String(a.command || "").slice(0, 400)}`;
  else if (toolName === "write_file") text = `写入文件：${String(a.path || "")}（${String(a.content || "").length} 字符）`;
  else if (toolName === "edit_file") text = `修改文件：${String(a.path || "")}`;
  else if (toolName === "git_commit") text = `Git 提交：${String(a.message || "").slice(0, 200)}`;
  else text = `工具 ${toolName}：${JSON.stringify(a).slice(0, 400)}`;
  return text.slice(0, MAX_SUMMARY_LENGTH);
}

module.exports = { deriveDirFromArgs, deriveFileFromArgs, decideApproval, buildEditedArgs, formatApprovalSummary, MAX_SUMMARY_LENGTH };
