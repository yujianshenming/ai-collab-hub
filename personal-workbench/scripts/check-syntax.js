"use strict";

// 批量语法检查：替代 package.json 里 73 条串行的 `node --check`。
// 原写法每个文件各起一个 Node 进程，实测 8.4s，其中绝大部分是进程冷启动
// （单次 `node --check` 含启动约 194ms），真正的解析只占 0.3s 量级。
//
// 这里在单进程内用 vm.Script 解析，但必须保持与 `node --check` 等价：
// vm.Script 按 CommonJS 脚本解析，遇到 import/export 或顶层 await 会抛
// SyntaxError —— 而 `node --check` 对这两种都放行（.mjs 按模块解析，.js
// 解析失败时按 ESM 重试）。因此判定为 ESM 的文件回落到 `node --check`
// 子进程，避免把合法的 ESM 误报成语法错。

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { spawnSync } = require("child_process");

const files = process.argv.slice(2);
if (!files.length) {
  console.error("用法: node scripts/check-syntax.js <文件...>");
  process.exit(2);
}

// 是否按 ESM 解析：.mjs 固定是；.js 要看最近的 package.json 的 type 字段。
const typeCache = new Map();
function packageTypeFor(file) {
  let dir = path.dirname(path.resolve(file));
  const seen = [];
  while (true) {
    if (typeCache.has(dir)) {
      const hit = typeCache.get(dir);
      for (const d of seen) typeCache.set(d, hit);
      return hit;
    }
    seen.push(dir);
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest)) {
      let type = "commonjs";
      try {
        type = JSON.parse(fs.readFileSync(manifest, "utf8")).type || "commonjs";
      } catch {}
      for (const d of seen) typeCache.set(d, type);
      return type;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      for (const d of seen) typeCache.set(d, "commonjs");
      return "commonjs";
    }
    dir = parent;
  }
}

function isModule(file) {
  if (file.endsWith(".mjs")) return true;
  if (file.endsWith(".cjs")) return false;
  return packageTypeFor(file) === "module";
}

let failed = 0;
for (const file of files) {
  let source;
  try {
    source = fs.readFileSync(file, "utf8");
  } catch (error) {
    console.error(`${file}\n  读取失败: ${error.message}`);
    failed += 1;
    continue;
  }
  if (isModule(file)) {
    // ESM 交回 node --check，保持与原脚本完全一致的判定
    const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (result.status !== 0) {
      console.error(`${file}\n${(result.stderr || "").trim()}`);
      failed += 1;
    }
    continue;
  }
  try {
    // eslint-disable-next-line no-new
    new vm.Script(source, { filename: file });
  } catch (error) {
    console.error(`${file}\n  ${error.message}`);
    failed += 1;
  }
}

if (failed) {
  console.error(`\n语法检查失败 ${failed} 个文件（共 ${files.length} 个）`);
  process.exit(1);
}
console.log(`语法检查通过：${files.length} 个文件`);
