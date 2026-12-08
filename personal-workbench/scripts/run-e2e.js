"use strict";

// 并行跑 E2E：替代 package.json 里用 && 串起来的 45 条 `node tests/x.e2e.js`。
// 每个 E2E 都要启一个 Electron 实例，单个耗时以秒计，串行时 CPU 大部分时间在等
// 进程启动和渲染，机器核数完全没用上。实测 45 个全量：串行 436.7s，并发 4 为 288.6s。
//
// 并行安全性的前提（已逐条核对）：45 个 E2E 全部通过 tests/e2e-isolation.js 或
// 自己的 mkdtemp 拿到独立的 userData / 周任务文件 / 下载根目录；无硬编码端口；
// 不写仓库目录。main.js 的 requestSingleInstanceLock 按 userData 维度加锁，
// userData 互不相同所以不会互斥。
//
// 输出按测试整段缓冲后打印，避免多个进程的行交错在一起无法阅读。

const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

// 对 CPU 时序敏感、不能和别的测试抢资源的测试：并行阶段跑完后再单独串行跑。
// extension-guided-paste 校验的是扩展内写死的 3500ms 粘贴校验窗口
// （extension/src/content/content-script.js:414），并行时 CPU 被抢会在窗口内
// 完不成校验而误报 timeout；单跑稳定通过，属于时序敏感而非产品缺陷。
const SERIAL_ONLY = new Set(["extension-guided-paste.e2e.js"]);

const args = process.argv.slice(2);
const files = [];
let concurrency = 0;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--concurrency" || arg === "-c") {
    concurrency = Number(args[i + 1]);
    i += 1;
  } else if (arg.startsWith("--concurrency=")) {
    concurrency = Number(arg.slice("--concurrency=".length));
  } else {
    files.push(arg);
  }
}

if (!files.length) {
  console.error("用法: node scripts/run-e2e.js [--concurrency N] <测试文件...>");
  process.exit(2);
}

if (!Number.isFinite(concurrency) || concurrency <= 0) {
  const fromEnv = Number(process.env.PERSONAL_WORKBENCH_E2E_CONCURRENCY);
  // 每个 Electron 实例是多进程的（主进程 + 渲染 + GPU）。16 核机器上实测：
  // 并发 4 最快且 0 失败，并发 6/8 反而更慢且出现超时型 flake。取核数的四分之一，
  // 夹在 2~4 之间。
  concurrency = Number.isFinite(fromEnv) && fromEnv > 0
    ? fromEnv
    : Math.max(2, Math.min(4, Math.floor((os.cpus().length || 4) / 4)));
}

const serialFiles = files.filter((file) => SERIAL_ONLY.has(path.basename(file)));
const parallelFiles = files.filter((file) => !SERIAL_ONLY.has(path.basename(file)));
concurrency = Math.max(1, Math.min(concurrency, parallelFiles.length || 1));

const results = new Map();
const startedAt = Date.now();

// 以 limit 个并发跑完 queue 里的全部测试
function runQueue(queue, limit) {
  if (!queue.length) return Promise.resolve();
  return new Promise((resolveAll) => {
    let nextIndex = 0;
    let running = 0;
    const pump = () => {
      while (running < limit && nextIndex < queue.length) {
        const file = queue[nextIndex];
        nextIndex += 1;
        running += 1;
        const fileStartedAt = Date.now();
        const child = spawn(process.execPath, [file], {
          cwd: process.cwd(),
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk) => { output += chunk; });
        child.stderr.on("data", (chunk) => { output += chunk; });
        child.on("error", (error) => {
          output += `\n无法启动进程: ${error.message}\n`;
        });
        child.on("close", (code) => {
          running -= 1;
          const ms = Date.now() - fileStartedAt;
          results.set(file, { code, ms, output });
          const label = code === 0 ? "PASS" : "FAIL";
          process.stdout.write(`\n===== ${label} ${file} (${ms}ms) =====\n${output}`);
          if (nextIndex >= queue.length && running === 0) resolveAll();
          else pump();
        });
      }
    };
    pump();
  });
}

runQueue(parallelFiles, concurrency)
  .then(() => runQueue(serialFiles, 1))
  .then(() => {
    const failed = files.filter((file) => results.get(file).code !== 0);
    const totalMs = Date.now() - startedAt;
    const slowest = [...results.entries()]
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, 5)
      .map(([file, result]) => `${path.basename(file)} ${(result.ms / 1000).toFixed(1)}s`)
      .join(", ");
    const serialNote = serialFiles.length ? `，另有 ${serialFiles.length} 个串行` : "";
    console.log(`\n===== E2E 汇总 =====`);
    console.log(`并发 ${concurrency}${serialNote}，共 ${files.length} 个，耗时 ${(totalMs / 1000).toFixed(1)}s`);
    console.log(`最慢 5 个: ${slowest}`);
    if (failed.length) {
      console.error(`失败 ${failed.length} 个:`);
      for (const file of failed) {
        console.error(`  ${file} (exit ${results.get(file).code})`);
      }
      process.exit(1);
    }
    console.log(`全部通过`);
  });
