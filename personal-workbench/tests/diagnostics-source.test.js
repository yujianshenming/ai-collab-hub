"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const source = require("../diagnostics-source.js");

function withFixture(callback) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "personal-workbench-diagnostics-source-"));
  try {
    return callback(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("exposes a fixed allowlist and never includes project data files", () => {
  const allowlist = source.getSourceAllowlist();
  const names = allowlist.map((entry) => entry.name);

  assert.ok(names.includes("main.js"));
  assert.ok(names.includes("preload.js"));
  assert.ok(names.includes("renderer.js"));
  assert.ok(names.includes("index.html"));
  assert.ok(names.includes("style.css"));
  assert.ok(names.includes("training-pro-autopilot-bridge.js"));
  assert.ok(names.includes("agent-tool-display-helpers.js"));
  assert.ok(names.includes("agent-skill-library.js"));
  assert.ok(names.includes("agent-subagent-manager.js"));
  assert.ok(names.includes("agent-tool-registry.js"));
  assert.ok(names.includes("agent-audit-log.js"));
  assert.ok(!names.includes("package.json"));
  assert.ok(!names.includes("tasks/weekly_tasks.json"));
  assert.ok(!names.includes("extensions/example/background.js"));
});

test("maps categories, stack frames, and DOM ids to bounded candidate names", () => {
  const visual = source.selectSourceFiles({ category: "visual" });
  assert.deepEqual(visual.slice(0, 3), ["renderer.js", "style.css", "index.html"]);

  const candidates = source.selectSourceFiles({
    category: "navigation",
    stack: "Error at C:\\Users\\test\\personal-workbench\\renderer.js:42:5",
    domIds: ["back-button"]
  });
  assert.ok(candidates.includes("renderer.js"));
  assert.ok(candidates.includes("webview-navigation-helpers.js"));
  assert.ok(candidates.every((name) => !name.includes("\\") && !name.includes("/")));
  assert.ok(candidates.length <= source.MAX_FILES);
});

test("rejects traversal, absolute, external, unknown, and disallowed-extension paths", () => {
  withFixture((root) => {
    fs.writeFileSync(path.join(root, "main.js"), "module.exports = 1;", "utf8");
    assert.equal(source.validateSourcePath(root, "..\\main.js").error.code, "PATH_NOT_ALLOWED");
    assert.equal(source.validateSourcePath(root, path.join(root, "main.js")).error.code, "PATH_NOT_ALLOWED");
    assert.equal(source.validateSourcePath(root, "outside.exe").error.code, "EXTENSION_NOT_ALLOWED");
    assert.equal(source.validateSourcePath(root, "unknown.js").error.code, "NOT_ALLOWLISTED");
    assert.equal(source.validateSourcePath(root, "package.json").error.code, "EXTENSION_NOT_ALLOWED");
    assert.equal(source.validateSourcePath(root, "main.js").ok, true);
  });
});

test("rejects a symlink that resolves outside the application root when supported", () => {
  withFixture((root) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "personal-workbench-diagnostics-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.js"), "const API_KEY = 'sk-secret';", "utf8");
      try {
        fs.symlinkSync(path.join(outside, "secret.js"), path.join(root, "main.js"), "file");
      } catch (error) {
        if (error.code === "EPERM" || error.code === "EACCES") return;
        throw error;
      }
      assert.equal(source.validateSourcePath(root, "main.js").error.code, "PATH_NOT_ALLOWED");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("returns bounded redacted snippets and never returns the source root", () => {
  withFixture((root) => {
    const secretPath = path.join(root, "main.js");
    fs.writeFileSync(secretPath, `const API_KEY = "sk-very-secret";\nthrow new Error("C:\\\\Users\\\\Alice\\\\private.txt");\n${"x".repeat(30000)}`, "utf8");
    const reader = source.createSourceReader(root);
    const result = reader.read({ category: "main" });
    const main = result.files.find((entry) => entry.fileName === "main.js");

    assert.equal(main.status, "ok");
    assert.equal(main.truncated, true);
    assert.ok(main.bytesReturned <= source.MAX_SNIPPET_BYTES);
    assert.ok(result.totalBytes <= source.MAX_TOTAL_BYTES);
    assert.ok(!main.snippet.includes("sk-very-secret"));
    assert.ok(!main.snippet.includes("C:\\\\Users\\\\Alice"));
    assert.ok(main.snippet.includes("<redacted>"));
    assert.ok(main.snippet.includes("<user-path>"));
    assert.ok(!JSON.stringify(result).includes(root));
  });
});

test("enforces six-file and 80 KiB limits with explicit errors", () => {
  withFixture((root) => {
    for (const name of ["main.js", "preload.js", "renderer.js", "index.html", "style.css", "diagnostics-source.js"]) {
      fs.writeFileSync(path.join(root, name), "a".repeat(30000), "utf8");
    }
    const result = source.createSourceReader(root).read({ category: "diagnostics", stack: "index.html style.css" });
    assert.ok(result.files.length <= source.MAX_FILES);
    assert.ok(result.totalBytes <= source.MAX_TOTAL_BYTES);
    assert.ok(result.files.some((entry) => entry.status === "error" && entry.error.code === "SOURCE_BUDGET_EXCEEDED"));
  });
});

test("missing allowlisted files produce explicit, path-free errors", () => {
  withFixture((root) => {
    const result = source.createSourceReader(root).read({ category: "main" });
    assert.ok(result.files.some((entry) => entry.status === "error"));
    for (const entry of result.files) {
      if (entry.status === "error") {
        assert.equal(typeof entry.error.code, "string");
        assert.ok(!JSON.stringify(entry).includes(root));
      }
    }
  });
});
