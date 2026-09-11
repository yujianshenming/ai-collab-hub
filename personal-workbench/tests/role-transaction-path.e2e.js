// Transaction-path probe for role replacement.
//
// On the live host a paste of the role tag DOES rebuild a node when a user pastes
// it by hand, so the remaining failure is in the synthetic paste action itself.
// The helper now prefers the editor's own transaction, which names the node by
// position and instantiates the target through the schema. This probe models a
// ProseMirror-shaped editor (schema, document, transactions, node views) and
// checks that path end to end - including that no paste is needed at all.
const fs = require("node:fs");
const os = require("node:os");
const http = require("node:http");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const root = path.join(__dirname, "..");
const electronPath = path.join(root, "node_modules", "electron", "dist", "electron.exe");
const checks = [];

function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` - ${detail}` : ""}`);
}

// Models the live editor closely enough to exercise the transaction path:
// a schema with an inline atom roleBlock (attrs type/label/id), a document model
// that owns the roles, node views for rendering, and transactions whose result
// is written back to the DOM. Pastes are tracked so a test can assert that the
// transaction path never needed one.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>transaction host</title></head><body>
<div id="editor" contenteditable="true"></div>
<script>
window.__pastes = 0;

function RoleBlockType() {}
RoleBlockType.prototype.name = 'roleBlock';
RoleBlockType.prototype.isInline = true;
RoleBlockType.prototype.isAtom = true;
RoleBlockType.prototype.spec = { attrs: { type: {}, label: {}, id: {} } };
RoleBlockType.prototype.create = function (attrs) {
  return { type: this, attrs: Object.assign({ type: 'role', label: '', id: '' }, attrs), content: null };
};

function makeDoc(blocks) { return { blocks: blocks }; }

// A minimal document/view pair with the API surface the helper uses.
function makeView(container) {
  var roleType = new RoleBlockType();
  var schema = { nodes: { roleBlock: roleType, doc: { name: 'doc' }, paragraph: { name: 'paragraph' } } };
  var doc = { blocks: [] };

  function render() {
    container.innerHTML = '';
    var p = document.createElement('p');
    p.appendChild(document.createTextNode('甲'));
    doc.blocks.forEach(function (b, i) {
      var wrapper = document.createElement('span');
      wrapper.className = 'blue-block pointer';
      wrapper.setAttribute('data-node-view-wrapper', '');
      wrapper.setAttribute('contenteditable', 'false');
      // Mirrors the live host: no data-id / data-label on the wrapper.
      var inner = document.createElement('span');
      inner.textContent = b.attrs.label;
      wrapper.appendChild(inner);
      wrapper.__blockIndex = i;
      p.appendChild(wrapper);
    });
    p.appendChild(document.createTextNode('负责。'));
    container.appendChild(p);
  }

  var view = {
    state: {
      schema: schema,
      doc: {
        descendants: function (fn) {
          var pos = 1;
          for (var i = 0; i < doc.blocks.length; i++) {
            if (fn(doc.blocks[i], pos) === false) break;
            pos += 1;
          }
        },
        nodeAt: function (pos) {
          for (var i = 0; i < doc.blocks.length; i++) if (i + 1 === pos) return doc.blocks[i];
          return null;
        },
        content: { size: doc.blocks.length + 1 }
      },
      tr: null
    },
    nodeDOM: function (pos) {
      var wraps = container.querySelectorAll('.blue-block');
      return wraps[pos - 1] || null;
    },
    someProp: function () { return null; },
    dispatch: function (tr) {
      tr.__apply(doc);
      render();
    }
  };

  function makeTr() {
    return {
      __ops: [],
      replaceWith: function (from, to, node) { this.__ops.push({ from: from, to: to, node: node }); return this; },
      __apply: function (d) {
        this.__ops.forEach(function (op) {
          d.blocks[op.from - 1] = op.node;
        });
      }
    };
  }
  Object.defineProperty(view.state, 'tr', { get: makeTr });

  view.__setBlocks = function (blocks) { doc.blocks = blocks; render(); };
  return view;
}

var container = document.getElementById('editor');
var view = makeView(container);
container.editor = { view: view };
view.__setBlocks([
  { type: view.state.schema.nodes.roleBlock, attrs: { type: 'role', label: '陈教授', id: 'oqYdJAIzu7' }, content: null },
  { type: view.state.schema.nodes.roleBlock, attrs: { type: 'role', label: '用户', id: 'user' }, content: null },
  { type: view.state.schema.nodes.roleBlock, attrs: { type: 'role', label: '用户', id: 'user' }, content: null }
]);
window.__view = view;

container.addEventListener('paste', function (event) { window.__pastes++; });
</script></body></html>`;

const HOST_MAIN = `const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 700 });
  await win.loadURL(process.env.FIXTURE_URL);
});
app.on('window-all-closed', () => app.quit());
`;

(async () => {
  let app;
  let server;
  let hostDir = "";
  try {
    server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIXTURE);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;

    hostDir = fs.mkdtempSync(path.join(os.tmpdir(), "tx-host-"));
    fs.writeFileSync(path.join(hostDir, "main.js"), HOST_MAIN, "utf8");
    fs.writeFileSync(path.join(hostDir, "package.json"),
      JSON.stringify({ name: "tx-host", version: "1.0.0", main: "main.js" }), "utf8");

    app = await electron.launch({
      executablePath: electronPath,
      args: [hostDir],
      env: { ...process.env, FIXTURE_URL: fixtureUrl }
    });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});

    const helperSource = fs.readFileSync(path.join(root, "webview-find-replace-helpers.js"), "utf8");
    await page.evaluate((source) => {
      const mod = { exports: {} };
      new Function("module", "exports", source)(mod, mod.exports);
      window.__helper = mod.exports;
    }, helperSource);

    const runHelper = async (request) => {
      const built = await page.evaluate((req) => window.__helper.buildFindReplaceScript(req), request);
      return page.evaluate((script) => eval(script), built);
    };
    const readState = () => page.evaluate(() => ({
      blocks: [...document.querySelectorAll(".blue-block")].map((n) => (n.textContent || "").trim()),
      literals: document.body.innerText.indexOf("<blue") !== -1,
      pastes: window.__pastes
    }));

    const before = await readState();
    record("fixture starts with one 陈教授 and two 用户 roles",
      JSON.stringify(before.blocks) === JSON.stringify(["陈教授", "用户", "用户"]),
      JSON.stringify(before.blocks));

    // Replace every 用户 reference with 陈教授 (a role that exists in the document).
    const target = '<blue data-type="role" data-id="oqYdJAIzu7" data-label="陈教授">陈教授</blue>';
    const result = await runHelper({ action: "replaceAll", query: "用户", replacement: target });
    await new Promise((r) => setTimeout(r, 400));
    const after = await readState();
    console.log("  [INFO] replaceAll:", JSON.stringify(result));
    console.log("  [INFO] blocks after:", JSON.stringify(after.blocks));

    record("both references were re-pointed", result.replacedCount === 2, `replaced=${result.replacedCount} err=${result.error}`);
    record("every role now reads 陈教授",
      JSON.stringify(after.blocks) === JSON.stringify(["陈教授", "陈教授", "陈教授"]),
      JSON.stringify(after.blocks));
    record("no tag literal was left behind", after.literals === false);
    record("the transaction path was used, with no paste needed",
      after.pastes === 0, `pastes=${after.pastes}`);

    // A role absent from the document must be refused, not invented.
    const unknown = await page.evaluate(() => {
      window.__view.__setBlocks([
        { type: window.__view.state.schema.nodes.roleBlock, attrs: { type: "role", label: "用户", id: "user" }, content: null }
      ]);
      return true;
    });
    void unknown;
    const bogus = await runHelper({
      action: "replaceAll", query: "用户",
      replacement: '<blue data-type="role" data-id="nope" data-label="王教授">王教授</blue>'
    });
    await new Promise((r) => setTimeout(r, 250));
    const bogusState = await readState();
    record("a role the document does not know is refused, not invented",
      bogus.replacedCount === 0 && Boolean(bogus.error), `replaced=${bogus.replacedCount} err=${bogus.error}`);
    record("the original reference survives a refusal",
      JSON.stringify(bogusState.blocks) === JSON.stringify(["用户"]), JSON.stringify(bogusState.blocks));
  } catch (error) {
    record("transaction path probe completed", false, String(error?.stack || error));
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    if (hostDir) { try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch {} }
  }

  const failed = checks.filter((c) => !c.ok);
  console.log("\n===== Transaction path probe =====");
  console.log(`Total ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}`);
  if (failed.length) process.exitCode = 1;
})();
