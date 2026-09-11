const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const os = require("node:os");

const ROOT = path.resolve(__dirname, "..");
const integration = path.join(ROOT, "integrations", "homework-injector");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

test("homework injector integration keeps the sidecar boundary explicit", () => {
  const main = read("main.js");
  const preload = read("preload.js");
  const renderer = read("renderer.js");
  const index = read("index.html");
  const server = fs.readFileSync(path.join(integration, "webui.js"), "utf8");
  const page = fs.readFileSync(path.join(integration, "webui.html"), "utf8");
  const core = fs.readFileSync(path.join(integration, "core.js"), "utf8");
  const polymas = fs.readFileSync(path.join(integration, "lib", "polymasClient.js"), "utf8");
  const inject = fs.readFileSync(path.join(integration, "inject.js"), "utf8");
  const launcher = fs.readFileSync(path.join(integration, "start-homework-injector.cmd"), "utf8");
  const packager = fs.readFileSync(path.join(integration, "package-share.ps1"), "utf8");
  const shareReadme = fs.readFileSync(path.join(integration, "README-SHARE.md"), "utf8");
  const packageJson = JSON.parse(read("package.json"));

  assert.match(main, /homework-injector:start/);
  assert.match(main, /127\.0\.0\.1/);
  assert.match(main, /--auth-token/);
  assert.match(main, /taskkill/);
  assert.match(main, /homework-injector/);
  assert.match(main, /webui\.js/);
  assert.match(preload, /startHomeworkInjector/);
  assert.match(renderer, /HOMEWORK_INJECTOR_ID/);
  assert.match(renderer, /renderHomeworkInjectorCenter/);
  assert.match(index, /id="homework-injector-frame"/);
  assert.match(index, /allow-downloads/);
  assert.match(server, /timingSafeEqual/);
  assert.match(server, /["']\/health["']/);
  assert.match(server, /MAX_UPLOAD_BYTES/);
  assert.match(server, /PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA/);
  assert.match(server, /x-workbench-token/);
  assert.match(server, /listen\([^)]*HOST/);
  assert.match(page, /X-Workbench-Token/);
  assert.match(core, /renderRichBlocks/);
  assert.match(core, /normalizeInjectionContentMode/);
  assert.match(core, /questions-only/);
  assert.match(core, /document-rubric/);
  assert.match(core, /parseRubricDocument/);
  assert.match(core, /namePolicy/);
  assert.match(core, /platformScoreItems/);
  assert.match(polymas, /IMAGE_UPLOAD_PATH\s*=\s*['"]\/basic-resource\/file\/easy\/upload['"]/);
  assert.match(polymas, /new FormData\(\)/);
  assert.match(polymas, /identifyCode/);
  assert.match(polymas, /ossUrl/);
  assert.doesNotMatch(polymas, /opts\.uploadUrl/);
  assert.match(inject, /--name-policy/);
  assert.match(inject, /--content-mode/);
  assert.match(inject, /--questions-only/);
  assert.match(inject, /--document-rubric/);
  assert.match(page, /id="contentMode"/);
  assert.match(page, /仅注入题目/);
  assert.match(page, /按文档直接注入/);
  assert.match(server, /contentMode/);
  assert.match(server, /sourceNames/);
  assert.match(page, /removeSelectedFile/);
  assert.match(page, /clearSelectedFiles/);
  assert.match(page, /aria-label.*移除/);
  assert.match(core, /buildDefaultReviewDescription/);
  assert.match(core, /descriptionForWrite/);
  assert.match(launcher, /npm ci --omit=dev/);
  assert.match(launcher, /chcp 65001/);
  assert.match(launcher, /--host 127\.0\.0\.1/);
  assert.match(launcher, /--data-root/);
  assert.equal(launcher.includes("\r\n"), true);
  assert.equal(launcher.replace(/\r\n/g, "").includes("\n"), false);
  assert.match(packager, /requiredFiles/);
  assert.match(packager, /Compress-Archive/);
  assert.match(packager, /Get-FileHash -Algorithm SHA256/);
  assert.match(packager, /node_modules/);
  assert.match(shareReadme, /start-homework-injector\.cmd/);
  assert.match(shareReadme, /%LOCALAPPDATA%\\HomeworkInjector/);

  const extraResources = packageJson.build?.extraResources || [];
  assert.ok(extraResources.some((entry) => entry.to === "integrations/homework-injector"));
  assert.equal(fs.existsSync(path.join(integration, "webui.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "core.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "lib", "polymasClient.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "lib", "rubricDocumentParser.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "tmp")), false);
});

function httpJson(port, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      hostname: "127.0.0.1",
      port,
      path: pathname,
      headers,
      timeout: 3000
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: response.statusCode, json, body });
      });
    });
    request.on("error", reject);
    request.on("timeout", () => {
      request.destroy();
      reject(new Error("request timeout"));
    });
  });
}

test("homework injector sidecar binds loopback and requires the workbench token", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "homework-injector-"));
  const token = "a".repeat(64);
  const child = spawn(process.execPath, [
    path.join(integration, "webui.js"),
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--data-root",
    dataRoot,
    "--auth-token",
    token
  ], {
    cwd: integration,
    env: { ...process.env, PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA: dataRoot },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    const started = await new Promise((resolve, reject) => {
      const deadline = Date.now() + 8000;
      const timer = setInterval(() => {
        const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (match) {
          clearInterval(timer);
          resolve(Number(match[1]));
        } else if (Date.now() > deadline || child.exitCode !== null) {
          clearInterval(timer);
          reject(new Error(`sidecar did not start: ${output.slice(-400) || child.exitCode}`));
        }
      }, 50);
    });
    const health = await httpJson(started, "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json?.ok, true);
    const denied = await httpJson(started, "/api/models");
    assert.equal(denied.status, 401);
    const allowed = await httpJson(started, "/api/models", { "X-Workbench-Token": token });
    assert.equal(allowed.status, 200);
    assert.ok(Array.isArray(allowed.json?.models));
    assert.equal(allowed.json?.defaultModel, "gpt-5.6-sol");
  } finally {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
    try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch {}
  }
});

test("image upload client uses the fixed resource endpoint and HTTPS OSS URL", async () => {
  const client = require(path.join(integration, "lib", "polymasClient.js"));
  const originalFetch = global.fetch;
  let request = null;
  global.fetch = async (url, options) => {
    request = { url, options };
    assert.equal(options.method, "POST");
    assert.match(String(options.headers.Cookie), /a=b/);
    assert.equal(options.body.get("showName"), "test.png");
    assert.equal(options.body.get("size"), "3");
    return {
      status: 200,
      text: async () => JSON.stringify({
        code: 200,
        success: true,
        data: { fileId: "file-1", ossUrl: "https://cdn.example/test.png", fileName: "test.png" }
      })
    };
  };
  try {
    const out = await client.uploadImageAsset({
      cookieStr: "a=b",
      folderId: "library-1",
      prepared: { bytes: Buffer.from("abc"), mime: "image/png", fileName: "test.png" }
    });
    assert.equal(out.fileId, "file-1");
    assert.equal(out.ossUrl, "https://cdn.example/test.png");
    assert.match(request.url, /\/basic-resource\/file\/easy\/upload\?/);
    assert.match(request.url, /folderId=library-1/);
    assert.match(request.url, /syncLibrary=1/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("API 描述生成返回空/过短内容时保留本地默认说明", async () => {
  const client = require(path.join(integration, "lib", "polymasClient.js"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "homework-desc-fallback-"));
  const cookieFile = path.join(root, "cookie.txt");
  const payload = Buffer.from(JSON.stringify({ userNid: "user-1" })).toString("base64url");
  fs.writeFileSync(cookieFile, `ai-poly=a.${payload}.c; AI-POLY-UINFO=${encodeURIComponent(JSON.stringify({ schoolId: "school-1" }))}`, "utf8");
  const originalFetch = global.fetch;
  const requests = [];
  const localDescription = "本批阅用于《第十章课后习题》，共31题，总分310分。请依据各题评分细则逐题评分。";
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    requests.push({ pathname, body: JSON.parse(options.body) });
    const data = pathname.endsWith("/create/agent")
      ? { code: 200, data: "instance-1" }
      : pathname.endsWith("/call/tool")
        ? { code: 200, data: { text: "短" } }
        : { code: 200, data: {} };
    return { status: 200, text: async () => JSON.stringify(data) };
  };
  try {
    const result = await client.createAgent({
      url: "https://hike-teaching-center.polymas.com/agent-course-full/course/resource/paper/create?agentId=agent-1&libraryId=library-1&businessId=course-1&agentCode=exam_paper",
      cookieFile,
      instanceName: "第十章课后习题",
      desc: localDescription,
      aiDesc: true,
      businessConfig: {}
    });
    assert.equal(result.desc, localDescription);
    const update = requests.find(request => request.pathname.endsWith("/update/agent"));
    assert.equal(update?.body?.desc, localDescription);
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
