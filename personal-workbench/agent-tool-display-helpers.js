"use strict";

function safeJson(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value ?? "");
  }
}

function parseArgs(rawArguments, args) {
  if (args && typeof args === "object" && !Array.isArray(args)) return args;
  if (typeof rawArguments !== "string") return null;
  try {
    const parsed = JSON.parse(rawArguments || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function formatToolCallViewModel({ toolName = "tool", rawArguments = "", args } = {}) {
  const name = String(toolName || "tool");
  const parsed = parseArgs(rawArguments, args);
  const raw = typeof rawArguments === "string" && rawArguments
    ? rawArguments
    : parsed ? JSON.stringify(parsed) : "";

  if (!parsed) {
    return {
      summary: `${name === "write_file" ? "写入文件" : name === "edit_file" ? "修改文件" : `调用 ${name}`}：参数不是合法 JSON`,
      details: "参数不是合法 JSON",
      raw
    };
  }

  let summary = `调用工具：${name}`;
  if (name === "write_file") {
    summary = `写入文件：${String(parsed.path || "（未指定路径）")}（${String(parsed.content || "").length} 字符）`;
  } else if (name === "edit_file") {
    summary = `修改文件：${String(parsed.path || "（未指定路径）")}（旧内容 ${String(parsed.old_content || "").length} 字符 → 新内容 ${String(parsed.new_content || "").length} 字符）`;
  } else if (name === "read_file") {
    summary = `读取文件：${String(parsed.path || "（未指定路径）")}`;
  } else if (name === "list_directory") {
    summary = `列出目录：${String(parsed.path || ".")}`;
  } else if (name === "search_files") {
    summary = `搜索文件：${String(parsed.pattern || "")}（${String(parsed.path || "." )}）`;
  } else if (name === "execute_command") {
    summary = `执行命令：${String(parsed.command || "（未指定命令）")}${parsed.cwd ? `（目录 ${String(parsed.cwd)}）` : ""}`;
  } else if (name === "git_commit") {
    summary = `Git 提交：${String(parsed.message || "（未指定消息）")}`;
  } else if (name === "write_memory") {
    summary = `保存记忆：${String(parsed.name || "（未指定名称）")}`;
  }

  return { summary, details: safeJson(parsed), raw };
}

function parseResult(rawContent, result) {
  if (result && typeof result === "object") return result;
  if (typeof rawContent !== "string") return { ok: false, error: "工具没有返回结果" };
  try {
    const parsed = JSON.parse(rawContent);
    return parsed && typeof parsed === "object" ? parsed : { ok: false, error: rawContent };
  } catch {
    return { ok: false, error: rawContent || "工具没有返回结果" };
  }
}

function formatToolResultViewModel({ toolName = "tool", rawContent = "", result } = {}) {
  const name = String(toolName || "tool");
  const parsed = parseResult(rawContent, result);
  const ok = parsed.ok === true;
  let output = parsed.output;
  if (typeof output === "string") {
    try { output = JSON.parse(output); } catch {}
  }
  let summary = ok ? `${name} 已完成` : String(parsed.error || "工具执行失败");
  if (ok && output && typeof output === "object") {
    if (name === "edit_file") summary = `已修改 ${String(output.path || "文件")}（替换 ${Number(output.replacements) || 0} 处）`;
    else if (name === "write_file") summary = `已写入 ${String(output.path || "文件")}（${Number(output.size) || 0} 字符）`;
    else if (name === "execute_command") summary = `命令已完成：${String(output.command || "")}`;
    else if (name === "read_file") summary = `已读取 ${String(output.path || "文件")}`;
  }
  return {
    ok,
    summary,
    output: typeof output === "string" ? output : output ? safeJson(output) : "",
    details: safeJson(parsed),
    raw: typeof rawContent === "string" ? rawContent : safeJson(parsed)
  };
}

const api = { formatToolCallViewModel, formatToolResultViewModel };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.AgentToolDisplayHelpers = api;
