// 真实任务校验：验证 Agent 生成的项目结构 HTML 页面是一个结构完整、
// 内容真实落在本仓库模块上的页面，而不是一段看起来像 HTML 的散文。
// 由 Agent 经 execute_command（逐次审批）在工作区内运行；也可作为回归脚本独立执行。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_TARGET = path.join("artifacts", "project-structure", "personal-workbench-structure.html");

// 必须出现在页面里的真实模块：这些文件都确实存在于本仓库根目录。
// 用真实文件名做判据，能挡住"结构像样但内容是编的"这种产物。
const REQUIRED_MODULES = [
  "main.js",
  "preload.js",
  "renderer.js",
  "agent-runtime.js",
  "agent-tool-executor.js",
  "agent-workflow-service.js"
];

const MIN_BYTES = 1200;
const MIN_SECTIONS = 3;
const MIN_LIST_ITEMS = 6;

function fail(message) {
  console.error(`STRUCTURE_HTML_FAIL ${message}`);
  process.exitCode = 1;
}

function countMatches(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const absolute = path.isAbsolute(target) ? target : path.join(process.cwd(), target);

  if (!fs.existsSync(absolute)) return fail(`产物不存在：${target}`);
  const raw = fs.readFileSync(absolute, "utf8");
  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes < MIN_BYTES) return fail(`产物过小（${bytes} 字节 < ${MIN_BYTES}），内容不足以描述项目结构`);

  // 1. 必须是结构完整的 HTML 文档，而不是片段。
  const lower = raw.toLowerCase();
  if (!lower.includes("<!doctype html")) return fail("缺少 <!doctype html> 声明");
  for (const tag of ["<html", "<head", "<body", "</html>"]) {
    if (!lower.includes(tag)) return fail(`缺少 ${tag} 标签`);
  }
  if (!/<title[^>]*>\s*\S/.test(raw)) return fail("缺少非空 <title>");

  // 2. 中文页面必须声明 UTF-8，否则浏览器按本地码页解析会乱码。
  if (!/<meta[^>]+charset\s*=\s*["']?utf-?8/i.test(raw)) return fail("缺少 UTF-8 charset 声明");

  // 3. 必须真实覆盖本仓库的关键模块，而不是泛泛而谈。
  const missing = REQUIRED_MODULES.filter((name) => !raw.includes(name));
  if (missing.length) return fail(`未覆盖关键模块：${missing.join("、")}`);

  // 4. 必须有分节与列表，说明是"结构说明"而不是一大段文字。
  const sections = countMatches(raw, /<(h[1-6]|section)\b/gi);
  if (sections < MIN_SECTIONS) return fail(`分节过少（${sections} < ${MIN_SECTIONS}）`);
  const listItems = countMatches(raw, /<li\b/gi) + countMatches(raw, /<tr\b/gi);
  if (listItems < MIN_LIST_ITEMS) return fail(`条目过少（${listItems} < ${MIN_LIST_ITEMS}），结构描述不充分`);

  // 5. 标签必须基本配对：Agent 生成的 HTML 很容易漏闭合，页面会塌。
  for (const tag of ["html", "head", "body"]) {
    const open = countMatches(raw, new RegExp(`<${tag}\\b`, "gi"));
    const close = countMatches(raw, new RegExp(`</${tag}>`, "gi"));
    if (open !== close) return fail(`<${tag}> 标签未配对（${open} 开 / ${close} 闭）`);
  }

  console.log(`STRUCTURE_HTML_OK bytes=${bytes} sections=${sections} items=${listItems} modules=${REQUIRED_MODULES.length}`);
}

main();
