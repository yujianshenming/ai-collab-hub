const test = require("node:test");
const assert = require("node:assert/strict");

const Engine = require("../extension/src/core/prosemirror-engine.js");

/**
 * Minimal faithful ProseMirror-like document & transaction simulator
 * supporting textblocks, inline text nodes (with marks), inline roleBlock atoms,
 * position-accurate `tr.replaceWith` / `tr.delete`, and single-step undo history.
 */
function createMockProseMirrorEditor(id, initialParagraphs, options = {}) {
  const roleAttrKeys = options.roleAttrKeys || { type: { default: "role" }, id: { default: "" }, label: { default: "" }, extra: { default: "v1" } };
  const roleType = options.withoutRoleSchema ? null : {
    name: options.roleNodeName || "roleBlock",
    spec: { attrs: roleAttrKeys },
    create(attrs) {
      return {
        type: roleType,
        isText: false,
        isTextblock: false,
        nodeSize: 1,
        attrs: { ...attrs },
        textContent: ""
      };
    }
  };

  const schema = {
    nodes: roleType ? { [roleType.name]: roleType } : {},
    text(value, marks) {
      return {
        type: { name: "text" },
        isText: true,
        isTextblock: false,
        text: String(value),
        nodeSize: String(value).length,
        marks: Array.isArray(marks) ? marks.slice() : []
      };
    }
  };

  function cloneNodes(paragraphs) {
    return paragraphs.map((children) => children.map((ch) => (
      ch.isText
        ? schema.text(ch.text, ch.marks)
        : roleType.create(ch.attrs)
    )));
  }

  function makeDoc(paragraphs) {
    const pNodes = paragraphs.map((children) => ({
      type: { name: "paragraph" },
      isText: false,
      isTextblock: true,
      children,
      nodeSize: 2 + children.reduce((acc, c) => acc + c.nodeSize, 0),
      forEach(fn) {
        for (const c of children) fn(c);
      }
    }));

    return {
      paragraphs,
      get textContent() {
        return paragraphs.map((p) => p.map((c) => (c.isText ? c.text : "")).join("")).join("\n");
      },
      descendants(fn) {
        let pos = 0;
        for (const p of pNodes) {
          const descend = fn(p, pos);
          if (descend !== false) {
            let childPos = pos + 1;
            for (const c of p.children) {
              fn(c, childPos);
              childPos += c.nodeSize;
            }
          }
          pos += p.nodeSize;
        }
      }
    };
  }

  function applyOpToParagraphs(paragraphs, op) {
    const next = cloneNodes(paragraphs);
    let pos = 0;
    for (let pi = 0; pi < next.length; pi += 1) {
      const children = next[pi];
      const pStart = pos + 1;
      const pSize = children.reduce((acc, c) => acc + c.nodeSize, 0);
      const pEnd = pStart + pSize;
      if (op.from >= pStart && op.to <= pEnd) {
        const rebuilt = [];
        let cursor = pStart;
        let inserted = false;
        for (const child of children) {
          const cStart = cursor;
          const cEnd = cursor + child.nodeSize;
          if (cEnd <= op.from || cStart >= op.to) {
            rebuilt.push(child);
          } else {
            if (child.isText && cStart < op.from) {
              rebuilt.push(schema.text(child.text.slice(0, op.from - cStart), child.marks));
            }
            if (!inserted) {
              if (op.node) rebuilt.push(op.node);
              inserted = true;
            }
            if (child.isText && cEnd > op.to) {
              rebuilt.push(schema.text(child.text.slice(op.to - cStart), child.marks));
            }
          }
          cursor = cEnd;
        }
        next[pi] = rebuilt;
        return next;
      }
      pos += pSize + 2;
    }
    throw new Error(`Range [${op.from}, ${op.to}] out of bounds`);
  }

  let currentParagraphs = cloneNodes(initialParagraphs);
  const history = [];
  let dispatchCount = 0;

  const dom = {
    nodeType: 1,
    isConnected: true,
    id,
    get innerText() {
      return currentParagraphs.map((p) => p.map((c) => (c.isText ? c.text : `[${c.attrs.label}]`)).join("")).join("\n");
    },
    getAttribute(name) {
      if (name === "contenteditable") return "true";
      if (name === "id") return id;
      return null;
    },
    hasAttribute() { return false; }
  };

  const view = {
    dom,
    editable: true,
    get state() {
      const doc = makeDoc(currentParagraphs);
      return {
        doc,
        schema,
        get tr() {
          const ops = [];
          const trObj = {
            ops,
            replaceWith(from, to, node) {
              ops.push({ type: "replace", from, to, node });
              return trObj;
            },
            delete(from, to) {
              ops.push({ type: "delete", from, to, node: null });
              return trObj;
            }
          };
          return trObj;
        }
      };
    },
    dispatch(tr) {
      history.push(cloneNodes(currentParagraphs));
      dispatchCount += 1;
      let next = cloneNodes(currentParagraphs);
      for (const op of tr.ops) {
        next = applyOpToParagraphs(next, op);
      }
      currentParagraphs = next;
    },
    undo() {
      if (!history.length) return false;
      currentParagraphs = history.pop();
      return true;
    }
  };

  dom.pmViewDesc = { view };

  return {
    dom,
    view,
    roleType,
    schema,
    get dispatchCount() { return dispatchCount; },
    getParagraphs() { return currentParagraphs; }
  };
}

function makeMockDocument(editors) {
  return {
    querySelectorAll(selector) {
      if (selector === "[contenteditable]" || selector === ".ProseMirror") {
        return editors.map((e) => e.dom);
      }
      return [];
    }
  };
}

test("scans page roles across multiple editors and deduplicates by id", () => {
  const roleA = { type: "role", id: "r_chen", label: "陈教授", extra: "keep-me" };
  const roleB = { type: "role", id: "r_lin", label: "林同学", extra: "v2" };
  const e1 = createMockProseMirrorEditor("ed1", [[
    { isText: true, text: "由 " },
    { isText: false, attrs: roleA },
    { isText: true, text: " 与 " },
    { isText: false, attrs: roleB },
    { isText: true, text: " 讨论" }
  ]]);
  const e2 = createMockProseMirrorEditor("ed2", [[
    { isText: false, attrs: roleA },
    { isText: true, text: " 总结发言" }
  ]]);
  const doc = makeMockDocument([e1, e2]);

  const roles = Engine.scanPageRoles(doc);
  assert.equal(roles.length, 2);
  assert.equal(roles[0].id, "r_chen");
  assert.equal(roles[0].count, 2);
  assert.equal(roles[0].attrs.extra, "keep-me");
  assert.equal(roles[1].id, "r_lin");
  assert.equal(roles[1].count, 1);
});

test("replaces plain text (including split formatted spans) with real roleBlock atom in one atomic transaction", () => {
  const existingRole = { type: "role", id: "oqYdJAIzu7", label: "陈教授", extra: "custom-attr" };
  const e1 = createMockProseMirrorEditor("ed1", [
    [
      { isText: true, text: "已有角色：" },
      { isText: false, attrs: existingRole },
      { isText: true, text: "；普通文字 @陈教授 需要转换。" }
    ],
    [
      { isText: true, text: "跨格式片段：@" },
      { isText: true, text: "陈", marks: ["bold"] },
      { isText: true, text: "教授 和另一个 @陈教授" }
    ]
  ]);
  const doc = makeMockDocument([e1]);

  const found = Engine.searchMatches(doc, { kind: "text", query: "@陈教授" });
  assert.equal(found.matches.length, 3, "should match all 3 plain text occurrences including split-mark span");

  const res = Engine.replaceAllMatches(
    doc,
    { kind: "text", query: "@陈教授" },
    { kind: "role", role: { id: "oqYdJAIzu7", label: "陈教授" } }
  );
  assert.equal(res.ok, true);
  assert.equal(res.replaced, 3);
  assert.equal(res.remaining, 0);
  assert.equal(e1.dispatchCount, 1, "entire batch must be dispatched in one transaction for single-step Ctrl+Z");

  const rolesAfter = Engine.scanPageRoles(doc);
  assert.equal(rolesAfter[0].count, 4, "1 original + 3 newly created roleBlock atoms");
  assert.equal(rolesAfter[0].attrs.extra, "custom-attr", "must preserve live schema extra attrs");

  // Single Ctrl+Z reverts the whole batch
  assert.equal(e1.view.undo(), true);
  assert.equal(Engine.searchMatches(doc, { kind: "text", query: "@陈教授" }).matches.length, 3);
  assert.equal(Engine.scanPageRoles(doc)[0].count, 1);
});

test("replaces role -> role and role -> plain text cleanly", () => {
  const roleA = { type: "role", id: "r_old", label: "旧角色", extra: "e1" };
  const roleB = { type: "role", id: "r_new", label: "新角色", extra: "e2" };
  const e1 = createMockProseMirrorEditor("ed1", [[
    { isText: false, attrs: roleA },
    { isText: true, text: " 对话 " },
    { isText: false, attrs: roleB },
    { isText: true, text: " 再次 " },
    { isText: false, attrs: roleA }
  ]]);
  const doc = makeMockDocument([e1]);

  // Role -> Role
  const r2r = Engine.replaceAllMatches(
    doc,
    { kind: "role", roleId: "r_old", roleLabel: "旧角色" },
    { kind: "role", role: { id: "r_new", label: "新角色" } }
  );
  assert.equal(r2r.ok, true);
  assert.equal(r2r.replaced, 2);
  const rolesMid = Engine.scanPageRoles(doc);
  assert.equal(rolesMid.length, 1);
  assert.equal(rolesMid[0].id, "r_new");
  assert.equal(rolesMid[0].count, 3);

  // Role -> Plain text
  const r2t = Engine.replaceAtIndex(
    doc,
    { kind: "role", roleId: "r_new", roleLabel: "新角色" },
    { kind: "text", text: "主持人" },
    0
  );
  assert.equal(r2t.ok, true);
  assert.equal(r2t.replaced, 1);
  assert.equal(r2t.remaining, 2);
  assert.ok(e1.dom.innerText.startsWith("主持人 对话 "));
});

test("supports inserting a clipboard-captured role not yet present on the page, and refuses invalid IDs", () => {
  const e1 = createMockProseMirrorEditor("ed1", [[
    { isText: true, text: "邀请 张院长 出席" }
  ]]);
  const doc = makeMockDocument([e1]);

  // Invalid / missing ID must be refused
  const bad = Engine.replaceAllMatches(
    doc,
    { kind: "text", query: "张院长" },
    { kind: "role", role: { id: "", label: "张院长" } }
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "invalid-target-role");
  assert.equal(e1.dispatchCount, 0);

  // Valid clipboard role (with valid id & label) succeeds even when page had 0 roles
  const ok = Engine.replaceAllMatches(
    doc,
    { kind: "text", query: "张院长" },
    { kind: "role", role: { id: "clip_9981", label: "张院长", type: "role" } }
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.replaced, 1);
  const roles = Engine.scanPageRoles(doc);
  assert.equal(roles.length, 1);
  assert.equal(roles[0].id, "clip_9981");
  assert.equal(roles[0].label, "张院长");
});

test("respects focused editor scope while still borrowing target role attrs from other editors on the page", () => {
  const roleA = { type: "role", id: "r_prof", label: "王老师", extra: "from-card-1" };
  const card1 = createMockProseMirrorEditor("card1", [[
    { isText: false, attrs: roleA },
    { isText: true, text: " 在卡片1提到 王老师" }
  ]]);
  const card2 = createMockProseMirrorEditor("card2", [[
    { isText: true, text: "卡片2里只有普通文字 王老师" }
  ]]);
  const doc = makeMockDocument([card1, card2]);

  const card2Key = Engine.editorKeyFor(card2.dom, card2.view);
  const res = Engine.replaceAllMatches(
    doc,
    { kind: "text", query: "王老师" },
    { kind: "role", role: { id: "r_prof", label: "王老师" } },
    { scope: "focused", focusedEditorKey: card2Key }
  );
  assert.equal(res.ok, true);
  assert.equal(res.replaced, 1);
  assert.equal(res.editorCount, 1);
  assert.equal(card1.dispatchCount, 0, "card1 must remain untouched under focused scope");
  assert.equal(card2.dispatchCount, 1);

  // Verify card2 borrowed extra attr from card1's live role
  const card2Roles = Engine.scanPageRoles(null, [Engine.getProseMirrorEditors(doc)[1]]);
  assert.equal(card2Roles[0].attrs.extra, "from-card-1");
});

test("blocks no-op replacements (identical role -> same role, or identical text -> same text)", () => {
  const roleA = { type: "role", id: "r1", label: "甲" };
  const e1 = createMockProseMirrorEditor("ed1", [[
    { isText: false, attrs: roleA },
    { isText: true, text: "测试" }
  ]]);
  const doc = makeMockDocument([e1]);

  const r1 = Engine.replaceAllMatches(
    doc,
    { kind: "role", roleId: "r1", roleLabel: "甲" },
    { kind: "role", role: { id: "r1", label: "甲" } }
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "noop-replacement");

  const r2 = Engine.replaceAllMatches(
    doc,
    { kind: "text", query: "测试" },
    { kind: "text", text: "测试" }
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.code, "noop-replacement");
});

test("allows replacing into a doc that already had unrelated <blue> literal text without false positive", () => {
  const e1 = createMockProseMirrorEditor("ed1", [[
    { isText: true, text: "说明：原始标签形如 <blue> 示例；把 助教 换掉" }
  ]]);
  const doc = makeMockDocument([e1]);

  const res = Engine.replaceAllMatches(
    doc,
    { kind: "text", query: "助教" },
    { kind: "role", role: { id: "r_ta", label: "助教" } }
  );
  assert.equal(res.ok, true);
  assert.equal(res.replaced, 1);
});
