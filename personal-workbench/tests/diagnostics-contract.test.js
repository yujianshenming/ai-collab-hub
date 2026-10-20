const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.join(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(ROOT, name), "utf8");

test("diagnostics IPC exposes only the fixed V1 channels", () => {
  const main = read("main.js");
  const preload = read("preload.js");
  const store = read("diagnostics-store.js");
  const channels = [
    "diagnostics:record",
    "diagnostics:query",
    "diagnostics:create-incident",
    "diagnostics:get-incident",
    "diagnostics:update-incident-description",
    "diagnostics:share-incident",
    "diagnostics:share-status",
    "diagnostics:revoke-share",
    "diagnostics:analyze",
    "diagnostics:cancel-analysis",
    "diagnostics:finalize-report",
    "diagnostics:export-incident",
    "diagnostics:delete-incident",
    "diagnostics:clear-events"
  ];
  for (const channel of channels) {
    assert.match(main, new RegExp(`diagnostics:${channel.split(":")[1]}`));
    assert.match(preload, new RegExp(`diagnostics:${channel.split(":")[1]}`));
  }
  assert.match(store, /send\("diagnostics:event"/);
  assert.match(store, /send\("diagnostics:alert"/);
});

test("renderer layout evidence has no text, HTML, input, or arbitrary file injection", () => {
  const renderer = read("renderer.js");
  const start = renderer.indexOf("function collectDiagnosticsDomSnapshot");
  const end = renderer.indexOf("function collectDiagnosticsWebviewMeta", start);
  assert.ok(start >= 0 && end > start);
  const snapshot = renderer.slice(start, end);
  assert.doesNotMatch(snapshot, /\.value\b|innerHTML|outerHTML|textContent/);
  assert.doesNotMatch(snapshot, /filePath|imageUrl|readFile|fetch\(/);
});

test("diagnostics AI has no tool or write capability; gateway tools stay explicit opt-in", () => {
  const ai = read("diagnostics-ai.js");
  const client = read("llm-client.js");
  assert.match(ai, /MUST NOT modify/);
  assert.match(ai, /call tools/);
  // F1 工具支持（2026-10-10）契约变更：llm-client 允许调用方显式传入 tools 并仅在非空数组时附加到请求体
  //（agent 工具循环需要）；安全意图保留——仍禁止 legacy functions: 形态，诊断分析链路不得携带 tools。
  assert.match(client, /Array\.isArray\(tools\) && tools\.length/);
  assert.doesNotMatch(client, /functions\s*:/);
  assert.doesNotMatch(ai, /tools\s*:/);
  assert.match(client, /messages: normalized\.messages/);
});

test("preload incident input does not accept renderer-controlled paths or image URLs", () => {
  const preload = read("preload.js");
  const start = preload.indexOf("diagnosticsCreateIncident:");
  const end = preload.indexOf("diagnosticsGetIncident:", start);
  assert.ok(start >= 0 && end > start);
  const contract = preload.slice(start, end);
  assert.doesNotMatch(contract, /filePath|screenshotPath|imageUrl|data:image/);
  assert.match(contract, /includeScreenshot/);
  assert.match(contract, /sourceHints/);
});

test("preload Codex sharing contract exposes no path, token, or caller-controlled TTL", () => {
  const preload = read("preload.js");
  const start = preload.indexOf("diagnosticsShareIncident:");
  const end = preload.indexOf("diagnosticsGetShareStatus:", start);
  assert.ok(start >= 0 && end > start);
  const contract = preload.slice(start, end);
  assert.doesNotMatch(contract, /filePath|screenshotPath|userData|token|ttl|expiresAt/i);
  assert.match(contract, /incidentId/);
  assert.match(contract, /includeScreenshot/);
  assert.match(contract, /includeSource/);
});

test("capture freezes original-view evidence before any capture feedback is rendered", () => {
  const renderer = read("renderer.js");
  const start = renderer.indexOf("async function captureDiagnosticsIncident");
  const end = renderer.indexOf("async function captureCurrentViewForCodex", start);
  assert.ok(start >= 0 && end > start);
  const capture = renderer.slice(start, end);
  const frozen = capture.indexOf("const originEvidence");
  const busy = capture.indexOf("diagnosticsCaptureBusy = true");
  const invoke = capture.indexOf("await window.workbench.diagnosticsCreateIncident");
  assert.ok(frozen >= 0 && frozen < busy && busy < invoke);
  assert.doesNotMatch(capture.slice(0, invoke), /showToast\(/);
  assert.match(capture, /stateSnapshot:\s*originEvidence\.stateSnapshot/);
  assert.match(capture, /domSnapshot:\s*originEvidence\.domSnapshot/);
  assert.match(capture, /webviewMeta:\s*originEvidence\.webviewMeta/);
});

test("copy and export apply the current optional-evidence choices", () => {
  const renderer = read("renderer.js");
  const preload = read("preload.js");
  const main = read("main.js");
  assert.match(renderer, /function diagnosticsIncidentForDisclosure/);
  const exportStart = renderer.indexOf("async function exportDiagnosticsIncident");
  const exportEnd = renderer.indexOf("function installDiagnosticsRuntimeHooks", exportStart);
  const exportFlow = renderer.slice(exportStart, exportEnd);
  assert.match(exportFlow, /diagnosticsExportIncident\?\.\(\{/);
  assert.match(exportFlow, /diagnosticsDisclosureOptions\(\)/);
  const preloadStart = preload.indexOf("diagnosticsExportIncident:");
  const preloadEnd = preload.indexOf("diagnosticsDeleteIncident:", preloadStart);
  const contract = preload.slice(preloadStart, preloadEnd);
  assert.doesNotMatch(contract, /filePath|destination|directory|userData|token/i);
  assert.match(contract, /includeScreenshot/);
  assert.match(contract, /includeSource/);
  assert.match(main, /diagnosticsStore\.exportIncident\([\s\S]*includeScreenshot:[\s\S]*includeSource:/);
});
