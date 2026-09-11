const assert = require("node:assert/strict");
const test = require("node:test");

const {
  normalizeTeacherShellEntryUrl,
  normalizeWebviewPopupUrl
} = require("../webview-navigation-helpers.js");

test("saved standalone teacher-center entries migrate to the host shell", () => {
  assert.equal(
    normalizeTeacherShellEntryUrl(
      "https://hike-teaching-center.polymas.com/agent-course-full/4Axeg93P8QsPz8PElaQV/ability-training/create?trainTaskId=task-1#step"
    ),
    "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/4Axeg93P8QsPz8PElaQV/ability-training/create?trainTaskId=task-1#step"
  );
});

test("repeated teacher shell prefixes collapse to one host route", () => {
  assert.equal(
    normalizeTeacherShellEntryUrl(
      "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/tch-hike/agent-course-full/4Axeg93P8QsPz8PElaQV/ability-training/create?trainTaskId=task-1"
    ),
    "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/4Axeg93P8QsPz8PElaQV/ability-training/create?trainTaskId=task-1"
  );
});

test("teacher-center migration does not rewrite unrelated origins", () => {
  assert.equal(
    normalizeTeacherShellEntryUrl("https://example.com/agent-course-full/course-123"),
    "https://example.com/agent-course-full/course-123"
  );
});

test("teacher shell popup stays inside the qiankun host route", () => {
  const source = "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/ai-course-center";
  const popup = "https://hike-teaching-center.polymas.com/agent-course-full/course-123/course-home?from=card#top";

  assert.equal(
    normalizeWebviewPopupUrl(source, popup),
    "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/course-123/course-home?from=card#top"
  );
});

test("relative teacher shell popup does not duplicate the qiankun host route", () => {
  const source = "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/ai-course-center";
  const popup = "tch-hike/agent-course-full/course-123/course-home";

  assert.equal(
    normalizeWebviewPopupUrl(source, popup),
    "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/course-123/course-home"
  );
});

test("standalone agent routes remain unchanged", () => {
  const source = "https://hike-teaching-center.polymas.com/agent-course-full/ai-course-center";
  const popup = "https://hike-teaching-center.polymas.com/agent-course-full/course-123/course-home";

  assert.equal(normalizeWebviewPopupUrl(source, popup), popup);
});

test("cross-origin popups remain unchanged", () => {
  const source = "https://hike-teaching-center.polymas.com/tch-hike/agent-course-full/ai-course-center";
  const popup = "https://example.com/agent-course-full/course-123/course-home";

  assert.equal(normalizeWebviewPopupUrl(source, popup), popup);
});

test("relative popups resolve from the current page without changing unrelated paths", () => {
  const source = "https://example.com/tch-hike/agent-course-full/ai-course-center";

  assert.equal(
    normalizeWebviewPopupUrl(source, "/other-page"),
    "https://example.com/other-page"
  );
});
