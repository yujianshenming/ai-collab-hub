const TEACHING_CENTER_ORIGIN = "https://hike-teaching-center.polymas.com";
const TEACHER_SHELL_PATH_PREFIX = "/tch-hike/agent-course-full/";

function collapseTeacherShellPath(pathname) {
  let nextPath = String(pathname || "");
  const repeatedPrefix = `${TEACHER_SHELL_PATH_PREFIX}tch-hike/agent-course-full/`;
  while (nextPath.startsWith(repeatedPrefix)) {
    nextPath = `${TEACHER_SHELL_PATH_PREFIX}${nextPath.slice(repeatedPrefix.length)}`;
  }
  return nextPath;
}

function normalizeTeacherShellEntryUrl(value) {
  const rawUrl = String(value || "");
  let target;

  try {
    target = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  if (target.origin === TEACHING_CENTER_ORIGIN) {
    if (target.pathname.startsWith("/agent-course-full/")) {
      target.pathname = `/tch-hike${target.pathname}`;
    }
    target.pathname = collapseTeacherShellPath(target.pathname);
  }

  return target.toString();
}

function normalizeWebviewPopupUrl(sourceUrl, popupUrl) {
  const rawPopupUrl = String(popupUrl || "");
  let source;
  let target;

  try {
    source = new URL(String(sourceUrl || ""));
    target = new URL(rawPopupUrl, source);
  } catch {
    return rawPopupUrl;
  }

  const isTeacherShellSource = source.pathname.startsWith("/tch-hike/");
  const isStandaloneAgentTarget = target.pathname.startsWith("/agent-course-full/");
  if (source.origin === target.origin && isTeacherShellSource && isStandaloneAgentTarget) {
    target.pathname = `/tch-hike${target.pathname}`;
  }
  if (target.origin === TEACHING_CENTER_ORIGIN) {
    target.pathname = collapseTeacherShellPath(target.pathname);
  }

  return target.toString();
}

const navigationHelpers = {
  normalizeTeacherShellEntryUrl,
  normalizeWebviewPopupUrl
};

if (typeof window !== "undefined") {
  window.workbenchNavigation = navigationHelpers;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = navigationHelpers;
}
