#!/usr/bin/env node
"use strict";

// 从干净路径启动工作台。
//
// 背景：node_modules/electron/dist 所在目录继承了非标准 ACE（Everyone Deny
// DeleteSubdirectoriesAndFiles 等），Chromium 沙箱初始化会在读到这些 ACE 时
// 命中 EXCEPTION_BREAKPOINT，进程以退出码 3 结束，连 --version 都跑不起来，
// 所以不是应用代码的问题，发生在任何 JS 执行之前。
//
// 只有 electron 可执行文件所在目录的 ACL 有影响，仓库本身不需要搬走。
// 这里把运行时指向用户目录下的干净副本，沙箱保持开启 —— 不用 --no-sandbox，
// 因为工作台的 webview 会加载外部网页，沙箱是它们与系统之间的隔离层。

const os = require("os");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const projectRoot = path.resolve(__dirname, "..");

// 以实际装上的 electron 版本定位运行时副本，避免写死版本号后升级失配
const installedVersion = require(
  path.join(projectRoot, "node_modules", "electron", "package.json")
).version;

const cleanDistDir = path.join(os.homedir(), ".electron-dist", installedVersion);
const cleanBinary = path.join(
  cleanDistDir,
  process.platform === "win32" ? "electron.exe" : "electron"
);

if (fs.existsSync(cleanBinary)) {
  // 必须在 require("electron") 之前设置：该变量在模块加载时就被读取
  process.env.ELECTRON_OVERRIDE_DIST_PATH = cleanDistDir;
  console.log("[start-clean] 使用干净运行时: " + cleanDistDir);
} else {
  console.warn(
    "[start-clean] 未找到干净运行时，回落到 node_modules/electron/dist\n" +
      "[start-clean] 若启动失败（退出码 3），请把 node_modules/electron/dist 复制到:\n" +
      "[start-clean]   " + cleanDistDir
  );
}

const electronBinary = require("electron");

const child = spawn(electronBinary, [projectRoot], {
  stdio: "inherit",
  env: process.env
});

child.on("exit", code => {
  if (code === 3) {
    console.error(
      "[start-clean] 退出码 3：Chromium 沙箱初始化失败，运行时目录 ACL 仍不干净。\n" +
        "[start-clean] 预期的干净运行时路径: " + cleanDistDir
    );
  }
  process.exit(code === null ? 1 : code);
});

child.on("error", err => {
  console.error("[start-clean] 启动失败: " + err.message);
  process.exit(1);
});
