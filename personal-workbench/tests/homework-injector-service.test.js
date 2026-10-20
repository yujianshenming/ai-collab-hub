const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createHomeworkInjectorService } = require("../homework-injector-service.js");

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "homework-injector-service-"));
  const integrationRoot = path.join(root, "integration");
  const dataRoot = path.join(root, "data");
  fs.mkdirSync(path.join(integrationRoot, "lib"), { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  globalThis.__coreCalls = [];
  globalThis.__savedKeys = [];
  globalThis.__llmTested = [];
  fs.writeFileSync(path.join(integrationRoot, "config.json"), JSON.stringify({ llm: { model: "gpt-test-model", models: ["gpt-test-model", "gpt-other"] } }), "utf8");
  const calls = { runInject: [], savedKeys: [], tested: [] };
  fs.writeFileSync(path.join(integrationRoot, "core.js"), `
    module.exports = {
      runInject: async (p) => {
        globalThis.__coreCalls.push({ filePaths: p.filePaths, cookie: p.cookieFile ? require("fs").readFileSync(p.cookieFile, "utf8") : null, jwt: p.jwtFile ? require("fs").readFileSync(p.jwtFile, "utf8") : null, contentMode: p.contentMode, model: p.model, llmApiKey: p.llmApiKey, totalScore: p.totalScore });
        p.onLog && p.onLog("fake-log-line");
        return { name: p.name || "fake", type: "paper", totalScore: 31 };
      }
    };
  `, "utf8");
  fs.writeFileSync(path.join(integrationRoot, "lib", "llm.js"), `
    module.exports = {
      explainLlmError: (e) => "MAPPED:" + (e && e.message || e),
      testConnection: async ({ endpoint, apiKey, model }) => { globalThis.__llmTested.push({ endpoint, apiKey, model }); return { latencyMs: 12 }; }
    };
  `, "utf8");
  fs.writeFileSync(path.join(integrationRoot, "lib", "llmSettings.js"), `
    const state = { endpoint: "", apiKeyProtected: "", configured: false };
    module.exports = {
      DEFAULT_ENDPOINT: "https://llm-service.polymas.com/api/openai/v1/chat/completions",
      loadLlmSettings: () => ({ endpoint: state.endpoint, apiKey: state.apiKeyProtected ? "decrypted" : "" }),
      saveLlmSettings: (root, { endpoint, apiKey, clearApiKey }) => { globalThis.__savedKeys.push({ endpoint, apiKey, clearApiKey: !!clearApiKey }); state.endpoint = endpoint || state.endpoint; state.apiKeyProtected = apiKey ? "protected" : ""; state.configured = !!state.apiKeyProtected; return { endpoint: state.endpoint, configured: state.configured }; },
      getLlmSettingsStatus: () => ({ endpoint: state.endpoint, configured: state.configured }),
      validateEndpoint: (value) => String(value || "").trim()
    };
  `, "utf8");
  return { root, integrationRoot, dataRoot, calls };
}

test("service maps run parameters, streams logs and cleans temp credential files", async () => {
  const fx = makeFixture();
  const service = createHomeworkInjectorService({ integrationRoot: fx.integrationRoot, dataRoot: fx.dataRoot });
  const sourceFile = path.join(fx.root, "题目.txt");
  fs.writeFileSync(sourceFile, "第1题（10分）", "utf8");
  const events = [];
  const result = await service.runInject({
    filePaths: [sourceFile],
    sourceNames: ["题目.txt"],
    url: "https://example.invalid/paper",
    cookie: "a=b",
    jwt: "j.w.t",
    contentMode: "questions-only",
    model: "gpt-test-model",
    totalScore: "31",
    llmApiKey: "sk-test"
  }, { onEvent: (event) => events.push(event) });
  assert.equal(result.totalScore, 31);
  assert.equal(events.some((event) => event.type === "log" && event.line === "fake-log-line"), true);
  assert.equal(globalThis.__coreCalls.length, 1);
  assert.equal(globalThis.__coreCalls[0].cookie, "a=b");
  assert.equal(globalThis.__coreCalls[0].jwt, "j.w.t");
  assert.equal(globalThis.__coreCalls[0].contentMode, "questions-only");
  assert.equal(globalThis.__coreCalls[0].totalScore, 31);
  const tmpDir = path.join(fx.dataRoot, "tmp");
  assert.equal(fs.existsSync(tmpDir), true);
  assert.equal(fs.readdirSync(tmpDir).filter((name) => /cookie|jwt/.test(name)).length, 0);
  assert.equal(globalThis.__savedKeys.length, 1);
  assert.equal(globalThis.__savedKeys[0].apiKey, "sk-test");
  fs.rmSync(fx.root, { recursive: true, force: true });
});

test("service reads models, wraps llm settings and maps errors", async () => {
  const fx = makeFixture();
  const service = createHomeworkInjectorService({ integrationRoot: fx.integrationRoot, dataRoot: fx.dataRoot });
  const models = service.getModels();
  assert.equal(models.defaultModel, "gpt-test-model");
  assert.deepEqual(models.models, ["gpt-test-model", "gpt-other"]);
  const statusBefore = service.getLlmSettingsStatus();
  assert.equal(statusBefore.configured, false);
  const saved = service.saveLlmSettings({ endpoint: "https://x.invalid/v1/chat/completions", apiKey: "k1" });
  assert.equal(saved.configured, true);
  const tested = await service.testLlm({ apiKey: "k1", model: "gpt-test-model" });
  assert.equal(tested.latencyMs, 12);
  assert.throws(() => createHomeworkInjectorService({ integrationRoot: path.join(fx.root, "no-such-integration"), dataRoot: fx.dataRoot }));
  assert.match(service.mapError(new Error("boom")), /MAPPED:/);
  fs.rmSync(fx.root, { recursive: true, force: true });
});

test("service rejects concurrent runs", async () => {
  const fx = makeFixture();
  const service = createHomeworkInjectorService({ integrationRoot: fx.integrationRoot, dataRoot: fx.dataRoot });
  const sourceFile = path.join(fx.root, "题目.txt");
  fs.writeFileSync(sourceFile, "第1题（10分）", "utf8");
  const first = service.runInject({ filePaths: [sourceFile], cookie: "a=b" }, { onEvent: () => {} });
  await assert.rejects(() => service.runInject({ filePaths: [sourceFile], cookie: "a=b" }, { onEvent: () => {} }), /已在执行/);
  await first;
  fs.rmSync(fx.root, { recursive: true, force: true });
});