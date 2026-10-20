"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SCHEMA_VERSION = 1;
const MAX_FILES = 6;
const MAX_TOTAL_BYTES = 80 * 1024;
const MAX_SNIPPET_BYTES = 16 * 1024;

// This is deliberately a fixed list. New files must be reviewed and added here
// explicitly before a diagnostic report can include them.
const SOURCE_DEFINITIONS = Object.freeze([
  { name: "main.js", role: "main" },
  { name: "preload.js", role: "bridge" },
  { name: "renderer.js", role: "renderer" },
  { name: "index.html", role: "markup" },
  { name: "style.css", role: "styles" },
  { name: "diagnostics-source.js", role: "diagnostics" },
  { name: "cards-generation.js", role: "helper" },
  { name: "llm-model-registry.js", role: "helper" },
  { name: "llm-task-parser.js", role: "helper" },
  { name: "safe-paths.js", role: "security-helper" },
  { name: "task-import-helpers.js", role: "helper" },
  { name: "training-pro-autopilot-bridge.js", role: "helper" },
  { name: "webview-navigation-helpers.js", role: "helper" },
  { name: "llm-client.js", role: "helper" },
  { name: "model-catalog.js", role: "helper" },
  { name: "agent-store.js", role: "helper" },
  { name: "agent-runtime.js", role: "helper" },
  { name: "agent-context-helpers.js", role: "helper" },
  { name: "model-picker-helpers.js", role: "helper" },
  { name: "agent-approval-core.js", role: "helper" },
  { name: "agent-skill-loader.js", role: "helper" },
  { name: "agent-skill-library.js", role: "helper" },
  { name: "agent-memory-manager.js", role: "helper" },
  { name: "agent-context-manager.js", role: "helper" },
  { name: "agent-context-compressor.js", role: "helper" },
  { name: "agent-project-summarizer.js", role: "helper" },
  { name: "agent-tools.js", role: "helper" },
  { name: "agent-workspace-guard.js", role: "helper" },
  { name: "agent-tool-executor.js", role: "helper" },
  { name: "agent-tool-display-helpers.js", role: "helper" },
  { name: "agent-subagent-profile.js", role: "helper" },
  { name: "agent-subagent-manager.js", role: "helper" },
  { name: "agent-tool-registry.js", role: "helper" },
  { name: "agent-mcp-client.js", role: "helper" },
  { name: "agent-budget-manager.js", role: "helper" },
  { name: "agent-retry-policy.js", role: "helper" },
  { name: "agent-audit-log.js", role: "helper" },
  { name: "agent-search.js", role: "helper" },
  { name: "agent-workflow-definition.js", role: "workflow" },
  { name: "agent-workflow-manager.js", role: "workflow" },
  { name: "agent-workflow-executor.js", role: "workflow" },
  { name: "agent-workflow-generator.js", role: "workflow" },
  { name: "agent-workflow-scheduler.js", role: "workflow" },
  { name: "agent-workflow-service.js", role: "workflow" },
  { name: "agent-workflow-ui-helpers.js", role: "workflow" }
]);

const SOURCE_NAMES = new Set(SOURCE_DEFINITIONS.map((entry) => entry.name));
const ALLOWED_EXTENSIONS = new Set([".js", ".html", ".css"]);

const CATEGORY_FILE_MAP = Object.freeze({
  main: ["main.js", "preload.js", "renderer.js"],
  process: ["main.js", "preload.js"],
  crash: ["main.js", "preload.js", "renderer.js"],
  bridge: ["preload.js", "main.js", "renderer.js"],
  renderer: ["renderer.js", "index.html", "style.css", "preload.js"],
  ui: ["renderer.js", "index.html", "style.css"],
  visual: ["renderer.js", "style.css", "index.html"],
  display: ["renderer.js", "style.css", "index.html"],
  layout: ["renderer.js", "style.css", "index.html"],
  dom: ["renderer.js", "index.html", "style.css"],
  navigation: ["renderer.js", "webview-navigation-helpers.js", "main.js", "preload.js"],
  webview: ["renderer.js", "webview-navigation-helpers.js", "main.js"],
  tabs: ["renderer.js", "main.js", "preload.js"],
  tasks: ["renderer.js", "main.js", "task-import-helpers.js"],
  task: ["renderer.js", "main.js", "task-import-helpers.js"],
  llm: ["main.js", "renderer.js", "llm-model-registry.js", "llm-task-parser.js"],
  ai: ["main.js", "renderer.js", "llm-model-registry.js", "llm-task-parser.js"],
  security: ["main.js", "preload.js", "safe-paths.js", "diagnostics-source.js"],
  diagnostics: ["diagnostics-source.js", "main.js", "preload.js", "renderer.js"],
  import: ["renderer.js", "main.js", "task-import-helpers.js"]
});

const DOM_ID_FILE_MAP = Object.freeze({
  "address-bar": ["renderer.js", "index.html", "style.css"],
  "back-button": ["renderer.js", "index.html", "style.css"],
  "forward-button": ["renderer.js", "index.html", "style.css"],
  "task-center": ["renderer.js", "index.html", "style.css"],
  "weekly-report": ["renderer.js", "index.html", "style.css"],
  "tokenbox": ["renderer.js", "main.js", "index.html"],
  "homework-variance": ["renderer.js", "main.js", "index.html"],
  "homework-injector": ["renderer.js", "main.js", "index.html"],
  "webview": ["renderer.js", "main.js", "preload.js"],
  "diagnostics": ["renderer.js", "index.html", "style.css", "diagnostics-source.js"]
});

function copyAllowlist() {
  return SOURCE_DEFINITIONS.map((entry) => ({ ...entry }));
}

function safeString(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function normalizeCategory(value) {
  return safeString(value, 64).toLowerCase().replace(/\s+/g, "-");
}

function normalizeDomId(value) {
  return safeString(value, 128).toLowerCase();
}

function truncateUtf8(value, maxBytes) {
  const text = String(value || "");
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const buffer = Buffer.from(text, "utf8").subarray(0, Math.max(0, maxBytes));
  let end = buffer.length;
  while (end > 0 && (buffer[end - 1] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString("utf8");
}

function redactText(value) {
  let text = String(value || "");

  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>");
  text = text.replace(/((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|cookie|password|secret|token)\s*[:=]\s*)(["'])(?:\\.|(?!\2)[^\r\n])*\2/gi, "$1$2<redacted>$2");
  text = text.replace(/((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|cookie|password|secret|token)\s*[:=]\s*)(?!["'])([^\s,;}\]]+)/gi, "$1<redacted>");
  text = text.replace(/\b(?:sk|rk|ghp|xox[baprs])[-_][A-Za-z0-9._-]+\b/gi, "<redacted>");
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+\b/g, "<redacted>");

  // Do not expose a developer's user directory or any other absolute local path.
  text = text.replace(/\b[A-Za-z]:[\\/][^\r\n"'<>]+/g, "<user-path>");
  text = text.replace(/(?:^|[^A-Za-z0-9])(?:\\\\|\/(?:Users|home|private|tmp|var)[\\/])[^\r\n"'<>]+/gi, (match) => {
    const prefix = match.startsWith("/") || match.startsWith("\\\\") ? "" : match.slice(0, 1);
    return `${prefix}<user-path>`;
  });

  return text;
}

function pathError(code) {
  const messages = {
    INVALID_FILE_NAME: "源码文件名无效。",
    PATH_NOT_ALLOWED: "只允许读取白名单中的根目录源码文件。",
    NOT_ALLOWLISTED: "源码文件不在诊断白名单中。",
    EXTENSION_NOT_ALLOWED: "源码文件扩展名不受支持。",
    SOURCE_ROOT_UNAVAILABLE: "应用源码根目录不可用。",
    FILE_UNAVAILABLE: "白名单源码当前不可读取。",
    NOT_A_FILE: "白名单路径不是普通文件。",
    SOURCE_BUDGET_EXCEEDED: "已达到本次源码证据大小上限。"
  };
  return { code, message: messages[code] || "源码读取失败。" };
}

function isContained(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function resolveRoot(appRoot) {
  const root = typeof appRoot === "string" && appRoot.trim() ? appRoot : __dirname;
  try {
    return fs.realpathSync(root);
  } catch {
    const error = new Error(pathError("SOURCE_ROOT_UNAVAILABLE").message);
    error.code = "SOURCE_ROOT_UNAVAILABLE";
    throw error;
  }
}

function validateSourcePath(appRoot, fileName) {
  const raw = typeof fileName === "string" ? fileName.trim() : "";
  if (!raw) return { ok: false, error: pathError("INVALID_FILE_NAME") };
  if (path.isAbsolute(raw) || raw.includes("/") || raw.includes("\\") || raw === "." || raw === "..") {
    return { ok: false, error: pathError("PATH_NOT_ALLOWED") };
  }
  if (!ALLOWED_EXTENSIONS.has(path.extname(raw).toLowerCase())) {
    return { ok: false, error: pathError("EXTENSION_NOT_ALLOWED") };
  }
  if (!SOURCE_NAMES.has(raw)) return { ok: false, error: pathError("NOT_ALLOWLISTED") };

  let root;
  try {
    root = resolveRoot(appRoot);
  } catch (error) {
    return { ok: false, error: pathError(error.code || "SOURCE_ROOT_UNAVAILABLE") };
  }

  const candidate = path.join(root, raw);
  let realCandidate;
  try {
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return { ok: false, error: pathError("FILE_UNAVAILABLE") };
  }
  if (!isContained(root, realCandidate)) return { ok: false, error: pathError("PATH_NOT_ALLOWED") };

  let stat;
  try {
    stat = fs.statSync(realCandidate);
  } catch {
    return { ok: false, error: pathError("FILE_UNAVAILABLE") };
  }
  if (!stat.isFile()) return { ok: false, error: pathError("NOT_A_FILE") };
  return { ok: true, fileName: raw };
}

function extractStackFiles(stack) {
  const text = safeString(stack, 16 * 1024).toLowerCase();
  if (!text) return [];
  return SOURCE_DEFINITIONS
    .map((entry) => entry.name)
    .filter((name) => text.includes(name.toLowerCase()));
}

function selectSourceFiles({ category, categories, stack, domIds } = {}) {
  const selected = [];
  const add = (fileNames) => {
    for (const fileName of fileNames || []) {
      if (SOURCE_NAMES.has(fileName) && !selected.includes(fileName)) selected.push(fileName);
      if (selected.length >= MAX_FILES) return;
    }
  };

  const requestedCategories = [];
  if (Array.isArray(categories)) requestedCategories.push(...categories);
  if (category) requestedCategories.push(category);
  for (const requested of requestedCategories) add(CATEGORY_FILE_MAP[normalizeCategory(requested)]);

  add(extractStackFiles(stack));

  const ids = Array.isArray(domIds) ? domIds.slice(0, 100) : domIds ? [domIds] : [];
  for (const id of ids) {
    const normalized = normalizeDomId(id);
    add(DOM_ID_FILE_MAP[normalized]);
    if (normalized.startsWith("task-")) add(DOM_ID_FILE_MAP["task-center"]);
  }

  if (!selected.length) add(["renderer.js", "main.js", "preload.js", "index.html", "style.css"]);
  return selected.slice(0, MAX_FILES);
}

function readLimitedFile(filePath, maxBytes) {
  const handle = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(handle);
    const readSize = Math.min(stat.size, maxBytes + 1);
    const buffer = Buffer.alloc(readSize);
    const bytesRead = readSize ? fs.readSync(handle, buffer, 0, readSize, 0) : 0;
    return { stat, bytesRead, text: buffer.subarray(0, bytesRead).toString("utf8") };
  } finally {
    fs.closeSync(handle);
  }
}

function readSourceFiles(criteria = {}) {
  return createSourceReader(__dirname).read(criteria);
}

function createSourceReader(appRoot = __dirname) {
  const root = resolveRoot(appRoot);

  function read(criteria = {}) {
    const fileNames = selectSourceFiles(criteria).slice(0, MAX_FILES);
    const files = [];
    let totalBytes = 0;

    for (const fileName of fileNames) {
      const validation = validateSourcePath(root, fileName);
      if (!validation.ok) {
        files.push({ fileName, status: "error", error: validation.error });
        continue;
      }
      if (totalBytes >= MAX_TOTAL_BYTES) {
        files.push({ fileName, status: "error", error: pathError("SOURCE_BUDGET_EXCEEDED") });
        continue;
      }

      const absolutePath = path.join(root, fileName);
      try {
        const limited = readLimitedFile(absolutePath, MAX_SNIPPET_BYTES);
        if (!limited.stat.isFile()) {
          files.push({ fileName, status: "error", error: pathError("NOT_A_FILE") });
          continue;
        }
        const redacted = redactText(limited.text.replace(/^\uFEFF/, ""));
        const remaining = MAX_TOTAL_BYTES - totalBytes;
        const snippet = truncateUtf8(redacted, Math.min(MAX_SNIPPET_BYTES, remaining));
        const bytesReturned = Buffer.byteLength(snippet, "utf8");
        totalBytes += bytesReturned;
        files.push({
          fileName,
          status: "ok",
          snippet,
          sourceBytes: limited.stat.size,
          bytesReturned,
          truncated: limited.stat.size > limited.bytesRead || bytesReturned < Buffer.byteLength(redacted, "utf8")
        });
      } catch {
        files.push({ fileName, status: "error", error: pathError("FILE_UNAVAILABLE") });
      }
    }

    return {
      schemaVersion: SCHEMA_VERSION,
      files,
      totalBytes,
      limits: { maxFiles: MAX_FILES, maxTotalBytes: MAX_TOTAL_BYTES, maxSnippetBytes: MAX_SNIPPET_BYTES }
    };
  }

  return Object.freeze({
    getSourceAllowlist: copyAllowlist,
    getCandidateFiles: selectSourceFiles,
    read,
    validateSourcePath: (fileName) => validateSourcePath(root, fileName)
  });
}

module.exports = {
  SCHEMA_VERSION,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  MAX_SNIPPET_BYTES,
  SOURCE_DEFINITIONS,
  getSourceAllowlist: copyAllowlist,
  selectSourceFiles,
  validateSourcePath,
  redactText,
  truncateUtf8,
  createSourceReader,
  readSourceFiles
};
