#!/usr/bin/env node
// scripts/standalone-injector.js — 脱离 Electron 独立运行「作业注入」CLI
// 自动接入内置可移植 Python（供图片型 DOCX OCR）与统一用户数据缓存目录，
// 可直接在终端运行或供外部 AI Agent (Antigravity / Codex / Claude Code) 调用。
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const INJECTOR_DIR = path.join(ROOT, "integrations", "homework-injector");
const INJECT_SCRIPT = path.join(INJECTOR_DIR, "inject.js");

function defaultDataRoot() {
  if (process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA) {
    return path.resolve(process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA);
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "personal-workbench", "homework-injector");
}

function main() {
  const dataRoot = defaultDataRoot();
  fs.mkdirSync(dataRoot, { recursive: true });

  const env = { ...process.env, PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA: dataRoot };
  const builtinPython = path.join(ROOT, "runtime", "python", "python.exe");
  if (!env.PERSONAL_WORKBENCH_INJECTOR_PYTHON && fs.existsSync(builtinPython)) {
    env.PERSONAL_WORKBENCH_INJECTOR_PYTHON = builtinPython;
  }

  const passArgs = process.argv.slice(2);
  const child = spawn(process.execPath, [INJECT_SCRIPT, ...(passArgs.length ? passArgs : ["--help"])], {
    cwd: INJECTOR_DIR,
    env,
    stdio: "inherit"
  });

  child.on("exit", (code) => process.exit(code ?? 0));
  child.on("error", (err) => {
    console.error("[homework-injector] 启动失败:", err.message);
    process.exit(1);
  });
}

main();
