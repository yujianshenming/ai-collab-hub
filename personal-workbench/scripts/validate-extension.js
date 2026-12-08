const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");

const projectRoot = path.resolve(__dirname, "..");
const extensionRoot = path.join(projectRoot, "extension");
const manifestPath = path.join(extensionRoot, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const failures = [];

function requireValue(condition, message) {
  if (!condition) failures.push(message);
}

requireValue(manifest.manifest_version === 3, "manifest_version must be 3");
requireValue(manifest.background && manifest.background.service_worker, "service worker is missing");
requireValue(manifest.action && typeof manifest.action === "object", "action entry is missing");
requireValue(Array.isArray(manifest.permissions), "permissions must be an array");
requireValue(!manifest.permissions.includes("<all_urls>"), "broad <all_urls> permission is forbidden");
requireValue(!manifest.permissions.includes("debugger"), "debugger permission is forbidden in MVP");
requireValue(!manifest.permissions.includes("cookies"), "cookies permission is forbidden in MVP");
requireValue(!manifest.host_permissions || manifest.host_permissions.length === 0,
  "MVP must not declare fixed host_permissions");
requireValue(Array.isArray(manifest.optional_host_permissions)
  && manifest.optional_host_permissions.every((value) => /^https:\/\/\*\.polymas\.com\/\*$/.test(value)),
  "optional host access must stay on the supported Polymas origin pattern");
requireValue(
  manifest.content_security_policy
    && manifest.content_security_policy.extension_pages === "script-src 'self'; object-src 'self'",
  "extension page CSP must disallow remote code");

const files = [
  manifest.background.service_worker,
  "src/core/prosemirror-engine.js",
  "src/core/role-clipboard.js",
  "src/core/replace-state-machine.js",
  "src/core/verification.js",
  "src/storage/session-store.js",
  "src/diagnostics/diagnostic-log.js",
  "src/platform/polymas-adapter.js",
  "src/content/page-bridge.js",
  "src/content/overlay.js",
  "src/content/floating-bar.js",
  "src/content/content-script.js"
];

for (const relative of files) {
  const absolute = path.join(extensionRoot, relative);
  requireValue(fs.existsSync(absolute), "missing extension file: " + relative);
  if (!fs.existsSync(absolute) || !relative.endsWith(".js")) continue;
  try {
    childProcess.execFileSync(process.execPath, ["--check", absolute], {
      cwd: projectRoot,
      stdio: "pipe"
    });
  } catch (error) {
    failures.push("syntax error in extension file: " + relative + "\n" + String(error.stderr || error.message));
  }
}

if (failures.length) {
  console.error(failures.map((item) => "[FAIL] " + item).join("\n"));
  process.exitCode = 1;
} else {
  console.log("Extension manifest and " + files.length + " referenced files are valid.");
}
