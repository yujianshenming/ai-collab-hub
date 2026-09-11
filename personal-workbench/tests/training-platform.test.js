const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_TRAINING_REQUEST_BODY_BYTES,
  TRAINING_API_BASE_URL,
  parseTrainingUrl,
  trainingContextForRenderer,
  validateTrainingRequest
} = require("../training-platform.js");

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

test("validateTrainingRequest fixes the API origin and allows only known endpoint/method pairs", () => {
  const accepted = validateTrainingRequest({
    endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
    method: "POST",
    body: { trainTaskId: "task-42", courseId: "course-7", trainSubType: "ability" }
  }, TRAINING_URL);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.url, `${TRAINING_API_BASE_URL}/teacher-course/abilityTrain/queryScriptStepList`);
  assert.equal(accepted.method, "POST");

  const arbitraryOrigin = validateTrainingRequest({
    endpoint: "https://evil.example/steal",
    method: "POST",
    body: {}
  }, TRAINING_URL);
  assert.equal(arbitraryOrigin.ok, false);

  const wrongMethod = validateTrainingRequest({
    endpoint: "/teacher-course/abilityTrain/queryScriptStepList",
    method: "GET",
    body: {}
  }, TRAINING_URL);
  assert.equal(wrongMethod.ok, false);

  const queryString = validateTrainingRequest({
    endpoint: "/teacher-course/abilityTrain/queryScriptStepList?leak=1",
    method: "POST",
    body: {}
  }, TRAINING_URL);
  assert.equal(queryString.ok, false);

  const mismatchedTask = validateTrainingRequest({
    endpoint: "/ai-tools/trainRun/chat",
    method: "POST",
    body: { taskId: "another-task", text: "hello" }
  }, TRAINING_URL);
  assert.equal(mismatchedTask.ok, false);
});

test("validateTrainingRequest rejects calls without a training context or with oversized body", () => {
  const noContext = validateTrainingRequest({
    endpoint: "/ai-tools/trainRun/chat",
    method: "POST",
    body: {}
  }, "https://example.com/");
  assert.equal(noContext.ok, false);

  const oversized = validateTrainingRequest({
    endpoint: "/ai-tools/trainRun/chat",
    method: "POST",
    body: { text: "x".repeat(MAX_TRAINING_REQUEST_BODY_BYTES) }
  }, TRAINING_URL);
  assert.equal(oversized.ok, false);
  assert.match(oversized.error, /512 KiB/);
});

test("renderer context is useful without exposing auth material", () => {
  const context = trainingContextForRenderer(`${TRAINING_URL}&accessToken=secret-token`, "训练页", true);
  assert.equal(context.ok, true);
  assert.equal(context.authenticated, true);
  assert.equal(context.trainTaskId, "task-42");
  assert.doesNotMatch(context.url, /secret-token/);
  assert.equal("authorization" in context, false);
  assert.equal("cookieHeader" in context, false);
});
