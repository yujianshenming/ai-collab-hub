const TRAINING_PLATFORM_HOST = "hike-teaching-center.polymas.com";
const MAX_TRAINING_IDENTIFIER_LENGTH = 256;

function normalizeIdentifier(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > MAX_TRAINING_IDENTIFIER_LENGTH) return "";
  if (/[\u0000-\u001f\u007f]/.test(text)) return "";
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
    return { ok: true, isPlatform: false, isTraining: false, isPro: false, trainTaskId: "", courseId: "", url: "" };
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

  const displayUrl = new URL(`${parsed.origin}${parsed.pathname}`);
  if (trainTaskId) displayUrl.searchParams.set("trainTaskId", trainTaskId);
  if (courseId) displayUrl.searchParams.set("courseId", courseId);

  return { ok: true, isPlatform, isTraining, isPro, trainTaskId, courseId, url: displayUrl.toString() };
}

module.exports = {
  TRAINING_PLATFORM_HOST,
  parseTrainingUrl
};
