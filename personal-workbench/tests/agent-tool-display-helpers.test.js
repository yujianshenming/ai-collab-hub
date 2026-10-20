"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  formatToolCallViewModel,
  formatToolResultViewModel
} = require("../agent-tool-display-helpers.js");

test("formatToolCallViewModel - edit_file 显示路径、替换长度和原始参数", () => {
  const view = formatToolCallViewModel({
    toolName: "edit_file",
    rawArguments: JSON.stringify({
      path: "start-here.html",
      old_content: "old",
      new_content: "new content"
    })
  });

  assert.equal(view.summary, "修改文件：start-here.html（旧内容 3 字符 → 新内容 11 字符）");
  assert.match(view.details, /"old_content": "old"/);
  assert.equal(view.raw, JSON.stringify({
    path: "start-here.html",
    old_content: "old",
    new_content: "new content"
  }));
});

test("formatToolCallViewModel - 截断参数仍显示原始内容和参数错误", () => {
  const view = formatToolCallViewModel({
    toolName: "write_file",
    rawArguments: '{"path":"start-here.html"'
  });

  assert.equal(view.summary, "写入文件：参数不是合法 JSON");
  assert.equal(view.details, "参数不是合法 JSON");
  assert.equal(view.raw, '{"path":"start-here.html"');
});

test("formatToolCallViewModel - execute_command 显示命令而不是 JSON 外壳", () => {
  const view = formatToolCallViewModel({
    toolName: "execute_command",
    args: { command: "node --version", cwd: "scripts" }
  });

  assert.equal(view.summary, "执行命令：node --version（目录 scripts）");
  assert.match(view.details, /"cwd": "scripts"/);
});

test("formatToolResultViewModel - edit_file 成功结果显示修改摘要并保留折叠详情", () => {
  const raw = JSON.stringify({
    ok: true,
    output: JSON.stringify({ path: "start-here.html", replacements: 1 })
  });
  const view = formatToolResultViewModel({ toolName: "edit_file", rawContent: raw });

  assert.equal(view.summary, "已修改 start-here.html（替换 1 处）");
  assert.equal(view.output, JSON.stringify({ path: "start-here.html", replacements: 1 }, null, 2));
  assert.match(view.details, /replacements/);
  assert.equal(view.ok, true);
});

test("formatToolResultViewModel - 失败结果显示明确错误而不是空白卡片", () => {
  const view = formatToolResultViewModel({
    toolName: "execute_command",
    rawContent: JSON.stringify({ ok: false, error: "命令不在白名单内" })
  });

  assert.equal(view.ok, false);
  assert.equal(view.summary, "命令不在白名单内");
  assert.match(view.details, /白名单/);
});
