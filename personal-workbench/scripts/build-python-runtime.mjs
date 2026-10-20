// 构建工作台内置的可移植 Python 运行时（Windows x64）。
// 下载官方 embeddable 发行版并交叉安装批阅依赖与 OCR 组件到 runtime/python/。
// 产物：gitignored（runtime/）、不进 asar（files "!runtime/**"）、随 extraResources 打包。
// 用法：npm run runtime:build [-- --no-ocr] [-- --force]（--force 重新下载 ZIP）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY_VERSION = "3.11.9";
const PY_SERIES = "3.11";
const ZIP_NAME = `python-${PY_VERSION}-embed-amd64.zip`;
const ZIP_URL = `https://www.python.org/ftp/python/${PY_VERSION}/${ZIP_NAME}`;
const ZIP_URLS = [
  ZIP_URL,
  `https://mirrors.huaweicloud.com/python/${PY_VERSION}/${ZIP_NAME}`,
  `https://registry.npmmirror.com/-/binary/python/${PY_VERSION}/${ZIP_NAME}`
];
const RUNTIME_DIR = path.join(ROOT, "runtime", "python");
const DOWNLOAD_DIR = path.join(ROOT, "runtime", "downloads");
const ZIP_PATH = path.join(DOWNLOAD_DIR, ZIP_NAME);
const SITE_PACKAGES = path.join(RUNTIME_DIR, "Lib", "site-packages");
const REQUIREMENTS = path.join(ROOT, "integrations", "homework-variance", "requirements.txt");
const PYTHON_EXE = path.join(RUNTIME_DIR, "python.exe");
const PTH_PATH = path.join(RUNTIME_DIR, `python${PY_SERIES.replace(".", "")}._pth`);

const args = process.argv.slice(2);
const withOcr = !args.includes("--no-ocr");
const force = args.includes("--force");

function fail(message) {
  console.error(`runtime:build 失败：${message}`);
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: "inherit", windowsHide: true, ...options });
  if (result.error) fail(`${command} 无法执行：${result.error.message}`);
  if (result.status !== 0) fail(`${command} 退出码 ${result.status}`);
}

async function downloadZip() {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  if (fs.existsSync(ZIP_PATH) && !force) {
    if (fs.statSync(ZIP_PATH).size >= 1000000) {
      console.log(`▶ 复用已下载的 ${ZIP_NAME}`);
      return;
    }
    console.log("▶ 已缓存 ZIP 体积异常，重新下载");
  }
  for (const url of ZIP_URLS) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      console.log(`▶ 下载 ${url}（第 ${attempt} 次尝试）`);
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
        if (!response.ok) {
          console.log(`▶ 下载失败：HTTP ${response.status}，${response.status >= 500 ? "重试本源" : "换源"}`);
          if (response.status >= 400 && response.status < 500) break;
          continue;
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length < 1000000) {
          console.log(`▶ ZIP 体积异常（${buffer.length} 字节），换源`);
          break;
        }
        const partialPath = `${ZIP_PATH}.part`;
        fs.writeFileSync(partialPath, buffer);
        fs.renameSync(partialPath, ZIP_PATH);
        console.log(`▶ 已保存 ${ZIP_PATH}（${buffer.length} 字节）`);
        return;
      } catch (error) {
        console.log(`▶ 下载中断：${error.message}`);
      }
    }
  }
  fail(`全部下载源均失败（共 ${ZIP_URLS.length} 个源）：请检查网络后重试，或手动下载 ${ZIP_NAME} 到 ${DOWNLOAD_DIR}`);
}

function extractZip() {
  fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  console.log(`▶ 解压到 ${RUNTIME_DIR}`);
  run("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    `Expand-Archive -LiteralPath '${ZIP_PATH.replace(/'/g, "''")}' -DestinationPath '${RUNTIME_DIR.replace(/'/g, "''")}' -Force`
  ]);
}

function patchPth() {
  if (!fs.existsSync(PTH_PATH)) fail(`找不到 ${PTH_PATH}`);
  fs.writeFileSync(PTH_PATH, ["python311.zip", ".", "Lib\\site-packages", "import site", ""].join("\r\n"), "utf8");
  console.log(`▶ 已写入 ${PTH_PATH}（启用 site-packages）`);
}

function findHostPython() {
  const candidates = [];
  const configured = String(process.env.PERSONAL_WORKBENCH_PYTHON || "").trim();
  if (configured) candidates.push({ command: configured, prefix: [] });
  candidates.push({ command: process.platform === "win32" ? "python.exe" : "python3", prefix: [] });
  candidates.push({ command: "python", prefix: [] });
  if (process.platform === "win32") candidates.push({ command: "py", prefix: ["-3"] });
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.command, [...candidate.prefix, "--version"], { stdio: "pipe", windowsHide: true });
    if (!probe.error && probe.status === 0) {
      const version = String(probe.stdout || probe.stderr || "").trim();
      console.log(`▶ 宿主解释器：${candidate.command}（${version}）`);
      return candidate;
    }
  }
  fail("找不到可用的宿主 Python（用于执行 pip 交叉安装；可设置 PERSONAL_WORKBENCH_PYTHON）");
}

function installDependencies(host) {
  fs.mkdirSync(SITE_PACKAGES, { recursive: true });
  const packages = ["-r", REQUIREMENTS];
  if (withOcr) packages.push("winocr", "pillow");
  console.log(`▶ 交叉安装依赖到 ${SITE_PACKAGES}（win_amd64 / python ${PY_SERIES}${withOcr ? "，含 OCR" : "，不含 OCR"}）`);
  run(host.command, [
    ...host.prefix,
    "-m", "pip", "install",
    "--target", SITE_PACKAGES,
    "--platform", "win_amd64",
    "--implementation", "cp",
    "--python-version", PY_SERIES,
    "--only-binary=:all:",
    ...packages
  ], { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
}

function selfCheck() {
  const snippets = ["import fastapi, uvicorn, fitz, openpyxl, multipart, requests, pptx"];
  if (withOcr) snippets.push("from PIL import Image; from winocr import recognize_pil_sync");
  for (const snippet of snippets) {
    console.log(`▶ 自检：python -c "${snippet}"`);
    const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    const result = spawnSync(PYTHON_EXE, ["-c", snippet], { stdio: "inherit", windowsHide: true, env });
    if (result.error) fail(`自检无法执行：${result.error.message}`);
    if (result.status !== 0) fail(`自检失败：${snippet}`);
  }
}

function directorySize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? directorySize(full) : fs.statSync(full).size;
  }
  return total;
}

await downloadZip();
extractZip();
patchPth();
installDependencies(findHostPython());
selfCheck();
const sizeMb = (directorySize(RUNTIME_DIR) / (1024 * 1024)).toFixed(1);
console.log(`\n✔ 运行时构建完成：${RUNTIME_DIR}（约 ${sizeMb} MB）`);
if (!withOcr) console.log("（本次构建未包含 OCR 组件：--no-ocr）");
