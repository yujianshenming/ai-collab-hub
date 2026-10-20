const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const integration = path.join(ROOT, "integrations", "homework-injector");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

test("homework injector runs in-process through the workbench service layer", () => {
  const main = read("main.js");
  const preload = read("preload.js");
  const renderer = read("renderer.js");
  const index = read("index.html");
  const service = read("homework-injector-service.js");

  assert.match(service, /createHomeworkInjectorService/);
  assert.match(service, /require\(path\.join\(integrationRoot, "core\.js"\)\)/);
  assert.doesNotMatch(service, /require\("node:http"\)|auth-token|timingSafeEqual|x-workbench-token/i);

  assert.match(main, /require\("\.\/homework-injector-service\.js"\)/);
  assert.match(main, /homework-injector:pick-files/);
  assert.match(main, /homework-injector:models/);
  assert.match(main, /homework-injector:llm-settings:get/);
  assert.match(main, /homework-injector:llm-settings:save/);
  assert.match(main, /homework-injector:llm:test/);
  assert.match(main, /homework-injector:inject:start/);
  assert.match(main, /homework-injector:event/);
  assert.doesNotMatch(main, /webui\.js/);
  assert.doesNotMatch(main, /homeworkInjectorNodeCandidates/);
  assert.doesNotMatch(main, /killHomeworkInjectorProcessTree/);
  assert.doesNotMatch(main, /spawnHomeworkInjectorNode/);

  assert.match(preload, /pickHomeworkInjectorFiles/);
  assert.match(preload, /getHomeworkInjectorModels/);
  assert.match(preload, /saveHomeworkInjectorLlmSettings/);
  assert.match(preload, /testHomeworkInjectorLlm/);
  assert.match(preload, /startHomeworkInjector/);
  assert.match(preload, /onHomeworkInjectorEvent/);
  assert.doesNotMatch(preload, /stopHomeworkInjector/);

  assert.match(renderer, /HOMEWORK_INJECTOR_ID/);
  assert.match(renderer, /renderHomeworkInjectorCenter/);
  assert.match(renderer, /renderHomeworkInjectorResult/);
  assert.doesNotMatch(renderer, /homework-injector-frame/);
  assert.match(index, /id="homework-injector-view"/);
  assert.match(index, /id="runStatus"/);
  assert.match(index, /id="resultScroll"/);
  assert.match(index, /id="platformSettings"/);
  assert.match(index, /id="modelSettings"/);
  assert.match(index, /id="contentMode"/);
  assert.match(index, /id="downloadRubricBtn"/);
  const injectorSection = index.slice(index.indexOf('id="homework-injector-view"'), index.indexOf('id="diagnostics-view"'));
  assert.ok(injectorSection.length > 0 && index.indexOf('id="diagnostics-view"') > index.indexOf('id="homework-injector-view"'), "必须能定位注入器 section");
  assert.doesNotMatch(injectorSection, /homework-injector-frame|allow-downloads|sandbox=/, "注入器 section 不得再有 iframe 相关痕迹（批阅 iframe 的退役属 Step 4）");

  for (const retired of ["webui.js", "webui.html", "start-homework-injector.cmd", "package-share.ps1", "README-SHARE.md"]) {
    assert.equal(fs.existsSync(path.join(integration, retired)), false, `${retired} 必须退役`);
  }
  assert.equal(fs.existsSync(path.join(integration, "core.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "inject.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "lib", "fileParser.js")), true);
  assert.equal(fs.existsSync(path.join(integration, "tmp")), false);

  const injectorPackageJson = JSON.parse(fs.readFileSync(path.join(integration, "package.json"), "utf8"));
  assert.equal("main" in injectorPackageJson, false);
  assert.equal("scripts" in injectorPackageJson, false);
  const packageJson = JSON.parse(read("package.json"));
  const extraResources = packageJson.build?.extraResources || [];
  assert.ok(extraResources.some((entry) => entry.to === "integrations/homework-injector"));
});

test("homework injector keeps engine and credential boundaries intact", () => {
  const core = read("integrations/homework-injector/core.js");
  const polymas = read("integrations/homework-injector/lib/polymasClient.js");
  const llmSettings = read("integrations/homework-injector/lib/llmSettings.js");
  const fileParser = read("integrations/homework-injector/lib/fileParser.js");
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
  assert.match(llmSettings, /ProtectedData/);
  assert.match(llmSettings, /apiKeyProtected/);
  assert.match(fileParser, /PERSONAL_WORKBENCH_INJECTOR_PYTHON/);
  assert.match(fileParser, /delete pyEnv\.PYTHONHOME/);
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
  } finally {
    global.fetch = originalFetch;
  }
});

test("API 描述生成返回空/过短内容时保留本地默认说明", async () => {
  const client = require(path.join(integration, "lib", "polymasClient.js"));
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "homework-desc-fallback-"));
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
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});