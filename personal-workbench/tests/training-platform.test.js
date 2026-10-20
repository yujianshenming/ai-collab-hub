const test = require("node:test");
const assert = require("node:assert/strict");
const platform = require("../training-platform.js");
const { parseTrainingUrl } = platform;

const TRAINING_URL = "https://hike-teaching-center.polymas.com/ability-training-pro/course/course-7?trainTaskId=task-42&courseId=course-7";

test("parseTrainingUrl recognizes the exact training host and IDs", () => {
  const result = parseTrainingUrl(TRAINING_URL);
  assert.equal(result.ok, true);
  assert.equal(result.isPlatform, true);
  assert.equal(result.isTraining, true);
  assert.equal(result.isPro, true);
  assert.equal(result.trainTaskId, "task-42");
  assert.equal(result.courseId, "course-7");
});

test("parseTrainingUrl supports course path fallback and rejects insecure or lookalike hosts", () => {
  const pathCourse = parseTrainingUrl("https://hike-teaching-center.polymas.com/course/from-path?trainTaskId=task-1");
  assert.equal(pathCourse.courseId, "from-path");
  assert.equal(pathCourse.isTraining, true);

  const insecure = parseTrainingUrl("http://hike-teaching-center.polymas.com/ability?trainTaskId=task-1");
  assert.equal(insecure.isPlatform, false);
  assert.equal(insecure.isTraining, false);

  const lookalike = parseTrainingUrl("https://hike-teaching-center.polymas.com.attacker.example/ability?trainTaskId=task-1");
  assert.equal(lookalike.isPlatform, false);
  assert.equal(lookalike.isTraining, false);
});

test("URL parsing never echoes unknown query material into the context", () => {
  const result = parseTrainingUrl(`${TRAINING_URL}&accessToken=secret-token`);
  assert.equal(result.ok, true);
  assert.equal(result.trainTaskId, "task-42");
  assert.equal("authorization" in result, false);
  assert.equal("cookieHeader" in result, false);
  assert.doesNotMatch(JSON.stringify(result), /secret-token/);
});

test("assistant request surface is gone", () => {
  for (const name of [
    "TRAINING_API_BASE_URL",
    "TRAINING_AUTH_COOKIE_URL",
    "TRAINING_AUTH_COOKIE_NAME",
    "MAX_TRAINING_REQUEST_BODY_BYTES",
    "MAX_TRAINING_RESPONSE_BYTES",
    "TRAINING_ENDPOINTS",
    "normalizeTrainingMethod",
    "normalizeTrainingBody",
    "validateTrainingRequest",
    "trainingContextForRenderer"
  ]) {
    assert.equal(platform[name], undefined, `${name} 应该随能力训练助手一起删除`);
  }
  assert.equal(typeof platform.parseTrainingUrl, "function");
  assert.equal(platform.TRAINING_PLATFORM_HOST, "hike-teaching-center.polymas.com");
});
