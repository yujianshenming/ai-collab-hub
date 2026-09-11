const TRAINING_PLATFORM_HOST = "hike-teaching-center.polymas.com";
const TRAINING_API_BASE_URL = "https://cloudapi.polymas.com";
const TRAINING_AUTH_COOKIE_URL = `https://${TRAINING_PLATFORM_HOST}/`;
const TRAINING_AUTH_COOKIE_NAME = "ai-poly";
const MAX_TRAINING_REQUEST_BODY_BYTES = 512 * 1024;
const MAX_TRAINING_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_TRAINING_IDENTIFIER_LENGTH = 256;

const TRAINING_ENDPOINTS = Object.freeze({
  queryScriptStepList: { path: "/teacher-course/abilityTrain/queryScriptStepList", method: "POST" },
  queryScriptStepFlowList: { path: "/teacher-course/abilityTrain/queryScriptStepFlowList", method: "POST" },
  queryConfiguration: { path: "/teacher-course/abilityTrain/queryConfiguration", method: "POST" },
  runCard: { path: "/ai-tools/trainRun/runCard", method: "POST" },
  chat: { path: "/ai-tools/trainRun/chat", method: "POST" },
  editConfiguration: { path: "/teacher-course/abilityTrain/editConfiguration", method: "POST" },
  createScoreItem: { path: "/teacher-course/abilityTrain/createScoreItem", method: "POST" },
  editScriptStep: { path: "/teacher-course/abilityTrain/editScriptStep", method: "POST" },
  createScriptStep: { path: "/teacher-course/abilityTrain/createScriptStep", method: "POST" },
  createScriptStepFlow: { path: "/teacher-course/abilityTrain/createScriptStepFlow", method: "POST" },
  editScriptStepFlow: { path: "/teacher-course/abilityTrain/editScriptStepFlow", method: "POST" },
  generateBackground: { path: "/ai-tools/image/generate", method: "POST" }
});

const TRAINING_ENDPOINT_BY_PATH = new Map(
  Object.values(TRAINING_ENDPOINTS).map((entry) => [entry.path, entry])
);

function normalizeIdentifier(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > MAX_TRAINING_IDENTIFIER_LENGTH) return "";
  if(/[\u0000-\u001f\u007f]/.test(text)) return "";
  return text;
}

function extractCourseId(url) {
  const fromQuery = normalizeIdentifier(url.searchParams.get("courseId") || url.searchParams.get("course_id"));
  if (fromQuery) return fromQuery;
  const pathMatch = url.pathname.match(/\/course\/([^/]+)/i) || url.pathname.match(/\/courseId[=\/]([^/&]+)/i);
  return normalizeIdentifier(pathMatch?.[1] || "");
}

function trainingE2eSourceOrigin() {
  if (process.env.PERSONAL_WORKBENCH_E2E !== "1") return "";
  try {
    const parsed = new URL(String(process.env.PERSONAL_WORKBENCH_TRAINING_API_MOCK_URL || ""));
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

function parseTrainingUrl(rawUrl) {
  const raw = String(rawUrl || "");
  if (!raw) {
    return {
      ok: true,
      isPlatform: false,
      isTraining: false,
      isPro: false,
      trainTaskId: "",
      courseId: "",
      url: ""
    };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: "当前标签页 URL 无效" };
  }

  const isRealPlatform = parsed.protocol === "https:" && parsed.hostname.toLowerCase() === TRAINING_PLATFORM_HOST;
  const isE2eSource = trainingE2eSourceOrigin() && parsed.origin === trainingE2eSourceOrigin();
  const isPlatform = isRealPlatform || Boolean(isE2eSource);
  const trainTaskId = normalizeIdentifier(parsed.searchParams.get("trainTaskId"));
  const courseId = extractCourseId(parsed);
  const isTraining = isPlatform && Boolean(trainTaskId);
  const isPro = isTraining && /ability-training-pro/i.test(parsed.pathname);

  return {
    ok: true,
    isPlatform,
    isTraining,
    isPro,
    trainTaskId,
    courseId,
    url: parsed.toString()
  };
}

function normalizeTrainingMethod(method) {
  const normalized = String(method || "POST").trim().toUpperCase();
  return normalized || "POST";
}

function normalizeTrainingBody(body) {
  if (body === undefined || body === null) return { ok: true, body: undefined, bytes: 0 };
  if (typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "训练平台请求 body 必须是 JSON 对象" };
  }
  let serialized;
  try {
    serialized = JSON.stringify(body);
  } catch {
    return { ok: false, error: "训练平台请求 body 无法序列化" };
  }
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_TRAINING_REQUEST_BODY_BYTES) {
    return { ok: false, error: "训练平台请求 body 超过 512 KiB" };
  }
  return { ok: true, body, serialized, bytes };
}

function validateTrainingRequest(payload = {}, activeUrl = "") {
  const context = parseTrainingUrl(activeUrl);
  if (!context.ok) return context;
  if (!context.isTraining) {
    return { ok: false, error: "请先打开带有 trainTaskId 的能力训练页面" };
  }

  const endpoint = String(payload.endpoint || "").trim();
  const method = normalizeTrainingMethod(payload.method);
  const entry = TRAINING_ENDPOINT_BY_PATH.get(endpoint);
  if (!entry || entry.method !== method || !endpoint.startsWith("/")) {
    return { ok: false, error: "训练平台 endpoint 或 method 不在允许范围内" };
  }

  const body = normalizeTrainingBody(payload.body);
  if (!body.ok) return body;
  for (const key of ["trainTaskId", "taskId"]) {
    const taskIdInBody = normalizeIdentifier(body.body?.[key]);
    if (taskIdInBody && taskIdInBody !== context.trainTaskId) {
      return { ok: false, error: "请求 taskId 与当前活动训练页面不一致" };
    }
  }
  for (const key of ["courseId", "course_id"]) {
    const courseIdInBody = normalizeIdentifier(body.body?.[key]);
    if (courseIdInBody && context.courseId && courseIdInBody !== context.courseId) {
      return { ok: false, error: "请求 courseId 与当前活动训练页面不一致" };
    }
  }

  return {
    ok: true,
    context,
    endpoint,
    method,
    body: body.body,
    serializedBody: body.serialized,
    requestBytes: body.bytes,
    url: `${TRAINING_API_BASE_URL}${endpoint}`
  };
}

function trainingDisplayUrl(parsed) {
  const display = new URL(`${parsed.url.split("?")[0].split("#")[0]}`);
  if (parsed.trainTaskId) display.searchParams.set("trainTaskId", parsed.trainTaskId);
  if (parsed.courseId) display.searchParams.set("courseId", parsed.courseId);
  return display.toString();
}

function trainingContextForRenderer(rawUrl, title, authenticated = false) {
  const parsed = parseTrainingUrl(rawUrl);
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      url: "",
      title: String(title || ""),
      isPlatform: false,
      isTraining: false,
      isPro: false,
      trainTaskId: "",
      courseId: "",
      authenticated: false
    };
  }
  return {
    ok: true,
    url: trainingDisplayUrl(parsed),
    title: String(title || ""),
    isPlatform: parsed.isPlatform,
    isTraining: parsed.isTraining,
    isPro: parsed.isPro,
    trainTaskId: parsed.trainTaskId,
    courseId: parsed.courseId,
    authenticated: Boolean(authenticated)
  };
}

module.exports = {
  TRAINING_PLATFORM_HOST,
  TRAINING_API_BASE_URL,
  TRAINING_AUTH_COOKIE_URL,
  TRAINING_AUTH_COOKIE_NAME,
  MAX_TRAINING_REQUEST_BODY_BYTES,
  MAX_TRAINING_RESPONSE_BYTES,
  TRAINING_ENDPOINTS,
  parseTrainingUrl,
  normalizeTrainingMethod,
  normalizeTrainingBody,
  validateTrainingRequest,
  trainingContextForRenderer
};
