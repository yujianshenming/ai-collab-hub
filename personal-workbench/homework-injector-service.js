// homework-injector-service.js — 作业注入引擎的服务层（主进程内运行）。
// 承载原 webui.js HTTP 侧的全部编排职责：数据目录与临时凭证文件、LLM 设置、
// 模型列表、runInject 编排与日志事件、错误脱敏。界面经 IPC 调用；
// 不再有 HTTP 服务、端口、令牌或子进程。依赖以 integrationRoot 为根注入，便于单测。
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function createHomeworkInjectorService({ integrationRoot, dataRoot }) {
  if (!integrationRoot) throw new Error("作业注入集成目录未解析");
  if (!dataRoot) throw new Error("作业注入数据目录未提供");
  const integration = path.resolve(integrationRoot);
  const data = path.resolve(dataRoot);
  const tmpDir = path.join(data, "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });

  const core = require(path.join(integrationRoot, "core.js"));
  const llm = require(path.join(integration, "lib", "llm.js"));
  const llmSettings = require(path.join(integration, "lib", "llmSettings.js"));

  let running = false;

  function readConfig() {
    return JSON.parse(fs.readFileSync(path.join(integration, "config.json"), "utf8"));
  }

  function getModels() {
    const config = readConfig();
    return {
      models: Array.isArray(config?.llm?.models) ? config.llm.models : [],
      defaultModel: config?.llm?.model || ""
    };
  }

  function getLlmSettingsStatus() {
    return llmSettings.getLlmSettingsStatus(data);
  }

  function saveLlmSettings(payload = {}) {
    const stored = llmSettings.loadLlmSettings(data);
    const endpoint = String(payload.endpoint || stored.endpoint || llmSettings.DEFAULT_ENDPOINT).trim();
    return llmSettings.saveLlmSettings(data, {
      endpoint,
      apiKey: String(payload.apiKey || "").trim(),
      clearApiKey: payload.clearApiKey === true
    });
  }

  async function testLlm(payload = {}) {
    const stored = llmSettings.loadLlmSettings(data);
    const endpoint = llmSettings.validateEndpoint(String(payload.endpoint || stored.endpoint || llmSettings.DEFAULT_ENDPOINT).trim());
    const apiKey = String(payload.apiKey || "").trim() || stored.apiKey;
    const model = String(payload.model || "").trim() || readConfig()?.llm?.model || "";
    const result = await llm.testConnection({ endpoint, apiKey, model });
    if (String(payload.apiKey || "").trim()) {
      llmSettings.saveLlmSettings(data, { endpoint, apiKey: String(payload.apiKey).trim() });
    }
    return { ok: true, endpoint, configured: Boolean(apiKey), model, latencyMs: result?.latencyMs ?? null };
  }

  function writeTempCredential(kind, content) {
    const file = path.join(tmpDir, `${Date.now()}_${crypto.randomBytes(6).toString("hex")}_${kind}.txt`);
    fs.writeFileSync(file, String(content).trim(), "utf8");
    return file;
  }

  async function runInject(params = {}, { onEvent = () => {} } = {}) {
    if (running) throw new Error("注入任务已在执行");
    const filePaths = Array.isArray(params.filePaths) ? params.filePaths.map((item) => path.resolve(String(item))) : [];
    if (!filePaths.length) throw new Error("缺少文件");
    for (const filePath of filePaths) {
      if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) throw new Error(`文件不存在：${path.basename(filePath)}`);
    }
    const cookie = String(params.cookie || "").trim();
    if (!cookie) throw new Error("Cookie 不能为空（每次使用需粘贴最新 Cookie）");
    const sourceNames = Array.isArray(params.sourceNames) && params.sourceNames.length === filePaths.length
      ? params.sourceNames.map((name) => String(name))
      : filePaths.map((filePath) => path.basename(filePath));
    const stored = llmSettings.loadLlmSettings(data);
    const requestEndpoint = String(params.llmEndpoint || stored.endpoint || llmSettings.DEFAULT_ENDPOINT).trim();
    const requestApiKey = String(params.llmApiKey || "").trim() || stored.apiKey;
    running = true;
    const tempFiles = [];
    try {
      const cookieFile = writeTempCredential("cookie", cookie);
      tempFiles.push(cookieFile);
      let jwtFile;
      if (String(params.jwt || "").trim()) {
        jwtFile = writeTempCredential("jwt", String(params.jwt));
        tempFiles.push(jwtFile);
      }
      const number = (value, fallback) => (value !== undefined && value !== null && value !== "" ? Number(value) : fallback);
      const result = await core.runInject({
        filePath: filePaths[0],
        filePaths,
        sourceNames,
        url: params.url,
        cookieFile,
        jwtFile,
        type: params.type || "auto",
        mode: params.mode || "api",
        contentMode: params.contentMode,
        model: params.model,
        llmEndpoint: llmSettings.validateEndpoint(requestEndpoint),
        llmApiKey: requestApiKey || undefined,
        direct: params.direct === true,
        scoreMode: params.scoreMode,
        scorePolicy: params.scorePolicy,
        namePolicy: params.namePolicy,
        totalScore: number(params.totalScore, undefined),
        score: number(params.score, undefined),
        scores: params.scores,
        batch: number(params.batch, undefined),
        name: params.name,
        aiGenerate: params.aiGenerate !== false,
        aiDesc: params.aiDesc !== false,
        term: number(params.term, undefined),
        onLog: (line) => onEvent({ type: "log", line: String(line) })
      });
      if (String(params.llmApiKey || "").trim()) {
        try {
          llmSettings.saveLlmSettings(data, { endpoint: requestEndpoint, apiKey: String(params.llmApiKey).trim() });
        } catch { /* 密钥保存失败不影响已完成的注入结果 */ }
      }
      return result;
    } finally {
      running = false;
      for (const file of tempFiles) {
        try { fs.rmSync(file, { force: true }); } catch { /* 清理失败不影响结果 */ }
      }
    }
  }

  function mapError(error) {
    let message = "";
    try {
      message = llm.explainLlmError(error) || "";
    } catch {
      message = "";
    }
    message = String(message || error?.message || error || "作业注入失败").replace(/Bearer\s+\S+/giu, "Bearer [已隐藏]");
    return message;
  }

  return { getModels, getLlmSettingsStatus, saveLlmSettings, testLlm, runInject, mapError, paths: { data, tmp: tmpDir } };
}

module.exports = { createHomeworkInjectorService };
