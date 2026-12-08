#!/usr/bin/env node
// scripts/standalone-variance.js — 脱离 Electron 独立启动「作业批阅」本地 Web 控制台
// 复用工作台内置 Python 运行时（或系统 Python）启动 API-only 的 web_server.py，
// 本地轻量 HTTP 代理把 /api/* 转发到后端并注入一次性随机令牌，浏览器直开即用。
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const VARIANCE_DIR = path.join(ROOT, "integrations", "homework-variance");
const STATIC_HTML = path.join(VARIANCE_DIR, "web", "static", "index.html");
const PYTHON_BOOTSTRAP = "import os, runpy, sys; script=sys.argv.pop(1); sys.path.insert(0, os.path.dirname(os.path.abspath(script))); runpy.run_path(script, run_name='__main__')";

function parseArgs(argv) {
  const out = { port: 8766, open: true, dataRoot: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1]) { out.port = Number(argv[++i]) || 8766; }
    else if (arg === "--data-root" && argv[i + 1]) { out.dataRoot = argv[++i]; }
    else if (arg === "--no-open") { out.open = false; }
    else if (arg === "--help" || arg === "-h") {
      console.log("用法: node scripts/standalone-variance.js [--port 8766] [--data-root <dir>] [--no-open]");
      process.exit(0);
    }
  }
  return out;
}

function defaultDataRoot() {
  if (process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA) {
    return path.resolve(process.env.PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA);
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "personal-workbench", "homework-variance");
}

function canRunVarianceBackend(bin, extraArgs = []) {
  try {
    const env = { ...process.env, PYTHONUTF8: "1" };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    execFileSync(bin, [...extraArgs, "-c", "import ssl, fastapi, uvicorn"], {
      env,
      stdio: "ignore",
      timeout: 5000
    });
    return true;
  } catch {
    return false;
  }
}

function resolvePython() {
  const candidates = [];
  if (process.env.PERSONAL_WORKBENCH_PYTHON) {
    candidates.push({ bin: process.env.PERSONAL_WORKBENCH_PYTHON, args: [] });
  }
  const builtin = path.join(ROOT, "runtime", "python", "python.exe");
  if (fs.existsSync(builtin)) candidates.push({ bin: builtin, args: [] });
  if (process.platform === "win32") {
    candidates.push({ bin: "python.exe", args: [] });
    candidates.push({ bin: "python", args: [] });
    candidates.push({ bin: "py", args: ["-3"] });
  } else {
    candidates.push({ bin: "python3", args: [] });
    candidates.push({ bin: "python", args: [] });
  }
  for (const candidate of candidates) {
    if (canRunVarianceBackend(candidate.bin, candidate.args)) return candidate;
  }
  return candidates[0] || { bin: "python", args: [] };
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitHealthy(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ok = await new Promise((resolve) => {
        const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        });
        req.on("error", () => resolve(false));
        req.setTimeout(1000, () => { req.destroy(); resolve(false); });
      });
      if (ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(STATIC_HTML)) {
    console.error("找不到前端页面:", STATIC_HTML);
    process.exit(1);
  }
  const apiPort = await pickFreePort();
  const token = crypto.randomBytes(24).toString("hex");
  const dataRoot = args.dataRoot ? path.resolve(args.dataRoot) : defaultDataRoot();
  fs.mkdirSync(dataRoot, { recursive: true });

  const pythonSpec = resolvePython();
  const env = { ...process.env, PYTHONUTF8: "1", PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA: dataRoot };
  delete env.PYTHONHOME;
  delete env.PYTHONPATH;

  const py = spawn(pythonSpec.bin, [
    ...pythonSpec.args,
    "-c", PYTHON_BOOTSTRAP,
    path.join(VARIANCE_DIR, "web_server.py"),
    "--host", "127.0.0.1",
    "--port", String(apiPort),
    "--data-root", dataRoot,
    "--auth-token", token
  ], { cwd: VARIANCE_DIR, env, stdio: ["ignore", "pipe", "pipe"] });

  py.stderr.on("data", (chunk) => process.stderr.write(chunk));
  py.on("exit", (code) => {
    if (code && code !== 0) console.error(`[homework-variance] 后端已退出 (code=${code})`);
  });

  const cleanup = () => {
    try {
      if (process.platform === "win32" && py.pid) {
        spawn("taskkill", ["/PID", String(py.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        py.kill("SIGTERM");
      }
    } catch {}
  };
  process.on("SIGINT", () => { cleanup(); process.exit(0); });
  process.on("SIGTERM", () => { cleanup(); process.exit(0); });
  process.on("exit", cleanup);

  console.log(`[homework-variance] 正在启动批阅引擎 (${pythonSpec.bin})...`);
  const healthy = await waitHealthy(apiPort, 30000);
  if (!healthy) {
    console.error("[homework-variance] 批阅引擎启动超时，请检查上方日志。");
    cleanup();
    process.exit(1);
  }

  const server = http.createServer((req, res) => {
    const reqUrl = req.url || "/";
    if (req.method === "GET" && (reqUrl === "/" || reqUrl.startsWith("/?"))) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      fs.createReadStream(STATIC_HTML).pipe(res);
      return;
    }
    if (reqUrl === "/health" || reqUrl.startsWith("/api/")) {
      const headers = { ...req.headers, host: `127.0.0.1:${apiPort}`, "x-workbench-token": token };
      const proxy = http.request({
        hostname: "127.0.0.1",
        port: apiPort,
        path: reqUrl,
        method: req.method,
        headers
      }, (upstream) => {
        res.writeHead(upstream.statusCode || 502, upstream.headers);
        upstream.pipe(res);
      });
      proxy.on("error", (err) => {
        if (!res.headersSent) res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: `后端连接失败: ${err.message}` }));
      });
      req.pipe(proxy);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  server.listen(args.port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${args.port}/`;
    console.log("==================================================");
    console.log("  Polymas 作业批阅（独立浏览器模式，无需 Electron）");
    console.log(`  访问地址: ${url}`);
    console.log(`  数据目录: ${dataRoot}`);
    console.log("  按 Ctrl+C 停止服务");
    console.log("==================================================");
    if (args.open && process.platform === "win32") {
      spawn("cmd.exe", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref();
    }
  });
}

main().catch((err) => {
  console.error("[homework-variance] 启动失败:", err);
  process.exit(1);
});
