const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const modulePath = path.resolve(__dirname, "..", "weekly-report-template.js");
function api() {
  assert.ok(fs.existsSync(modulePath), "shared weekly report template module must exist");
  return require(modulePath);
}

const textDefaults = {
  intro: "周报框架如下，复制框架，进行填写：",
  workTitle: "一：本周工作内容（更新至下周一前的状态，本周所有工作内容，包含本周涉及到的历史遗留、新增的任务）",
  workDescription: "复制自己负责任务的数据，见需求表，按照本周建设情况描述、预计结束时间升序排序。 本周建设情况：可填任务卡点、特殊情况备注，没有时间建设的，填“未进行处理”；",
  nonQuantifiedTitle: "其他无法量化的部分进行文本表述：",
  backlogTitle: "二、历史遗留任务（进度<100%）卡点说明",
  backlogDescription: "",
  issuesTitle: "三、产品需求/卡点/疑问/吐槽",
  issuesDescription: "一个树洞，会逐条回复\n这一部分反馈当前课程平台使用过程中的想法，可以包含以下几类内容：\n1、用户提出的，有普适性，但暂时未实现的功能。\n2、交付过程中花费时间和精力较多，寻求技术方案提效的功能。\n3、有一定创新性和价值的未来功能点。\n4、工作中遇到的疑问，需要协助的地方\n5、纯吐槽，例：组长怎么给我排那么多活，根本干不完啊"
};
const builtinIds = ["course", "school", "taskName", "progress", "quantity", "status", "note"];
const legacyLabels = ["课程名称", "学校名称", "任务名称", "任务进度", "任务数量", "任务状态", "本周建议情况描述"];

function customReport() {
  const template = api().newTemplate();
  for (const key of Object.keys(textDefaults)) template[key] = `Edited ${key}`;
  template.columns.work = [
    { id: "custom_due-date", label: "Delivery" },
    { id: "note", label: "Notes" },
    { id: "course", label: "Course label" }
  ];
  template.columns.backlog = [{ id: "custom_owner_1", label: "Owner" }, { id: "note", label: "Blocker" }];
  return {
    title: "Synthetic report", author: "Example", dateRange: "2026-W38", template,
    rows: [{ course: "Current course", note: "Current note", status: "Hidden status", cells: { "custom_due-date": "Friday", custom_owner_1: "Hidden owner" } }],
    backlogRows: [{ course: "Old course", note: "Waiting", cells: { custom_owner_1: "Example owner" } }],
    nonQuantified: [{ text: "Other activity" }], issues: [{ text: "A question" }]
  };
}

function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

test("new template has the exact v2 text, seven work and six backlog columns", () => {
  const template = api().newTemplate();
  assert.deepEqual(template, {
    version: 2, ...textDefaults,
    columns: {
      work: builtinIds.map((id, index) => ({ id, label: index === 6 ? "本周建设情况描述" : legacyLabels[index] })),
      backlog: builtinIds.filter((id) => id !== "status").map((id) => ({ id, label: id === "note" ? "卡点说明" : legacyLabels[builtinIds.indexOf(id)] }))
    }
  });
  assert.doesNotMatch(JSON.stringify(template), /https?:\/\//);
});

test("browser and CommonJS expose exactly the same shared API", () => {
  const shared = api();
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(modulePath, "utf8"), sandbox, { filename: modulePath });
  const names = ["newTemplate", "legacyTemplate", "normalizeTemplate", "templateForReport", "cellValue", "tableData", "documentBlocks", "htmlBody", "htmlDocument", "plainText", "markdown", "tableHtml", "tablePlainText"];
  assert.deepEqual(Object.keys(shared).sort(), names.sort());
  assert.deepEqual(Object.keys(sandbox.window.WeeklyReportTemplate).sort(), names.sort());
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.WeeklyReportTemplate.newTemplate())), shared.newTemplate());
});

test("missing-template saved reports roundtrip as legacy, ignoring other template-like fields", () => {
  const shared = api();
  const report = { rows: [], backlogRows: [{ note: "Must not appear" }], templateVersion: 2, reportTemplate: shared.newTemplate() };
  const saved = JSON.stringify(report);
  const legacy = shared.templateForReport(JSON.parse(saved));
  assert.equal(legacy.version, 1);
  assert.equal(legacy.intro, "");
  assert.equal(legacy.workTitle, "一、本周工作内容");
  assert.equal(legacy.workDescription, "更新至下周一前的状态，包含本周涉及的历史遗留和新增任务。");
  assert.equal(legacy.nonQuantifiedTitle, "其他无法量化的部分");
  assert.equal(legacy.issuesTitle, "二、产品需求 / Bug / 卡点 / 疑问");
  assert.equal(legacy.issuesDescription, "记录用户反馈、交付卡点、平台问题和具有价值的后续想法。");
  assert.deepEqual(legacy.columns.work.map((column) => column.label), legacyLabels);
  assert.deepEqual(shared.normalizeTemplate(legacy), legacy);
  assert.deepEqual(shared.documentBlocks(report).filter((block) => block.type === "table").map((block) => block.table), ["work"]);
  for (const render of [shared.htmlBody, shared.htmlDocument, shared.plainText, shared.markdown]) {
    const output = render(report);
    assert.ok(output.includes(legacy.workTitle));
    assert.ok(output.includes(legacy.workDescription));
    assert.ok(output.includes(legacy.issuesDescription));
    assert.ok(output.includes("本周建议情况描述"));
    assert.doesNotMatch(output, /Must not appear|历史遗留任务（|周报框架如下/);
    assert.equal(output, render(JSON.parse(saved)));
  }
  assert.equal(JSON.stringify(report), saved);
});

test("all default and normalized snapshots and table data are fresh copies", () => {
  const shared = api();
  const original = shared.newTemplate();
  for (const create of [() => shared.newTemplate(), () => shared.normalizeTemplate(original), () => shared.templateForReport({ template: original })]) {
    const value = create();
    value.columns.work[0].label = "Changed";
    value.columns.backlog.push({ id: "custom_new", label: "New" });
    assert.deepEqual(create(), original);
  }
  const legacy = shared.legacyTemplate();
  legacy.columns.work[0].label = "Changed";
  assert.equal(shared.templateForReport({}).columns.work[0].label, "课程名称");
  const report = customReport();
  const before = JSON.stringify(report);
  const table = shared.tableData(report);
  table.columns[0].label = "Changed";
  table.rows[0][0] = "Changed";
  const blocks = shared.documentBlocks(report);
  blocks.find((block) => block.type === "table").columns[0].label = "Changed";
  assert.equal(JSON.stringify(report), before);
  assert.equal(shared.tableData(report).rows[0][0], "Friday");
});

test("customized text and reordered/added/removed columns survive normalization and JSON roundtrip", () => {
  const shared = api();
  const report = customReport();
  assert.deepEqual(shared.templateForReport(JSON.parse(JSON.stringify(report))), report.template);
  assert.deepEqual(shared.tableData(report), {
    columns: report.template.columns.work,
    rows: [["Friday", "Current note", "Current course"]]
  });
  assert.deepEqual(shared.tableData(report, "backlog"), {
    columns: report.template.columns.backlog,
    rows: [["Example owner", "Waiting"]]
  });
  report.template.columns.work = [{ id: "status", label: "Restored" }, { id: "custom_owner_1", label: "Restored owner" }];
  assert.deepEqual(shared.tableData(report).rows, [["Hidden status", "Hidden owner"]]);
});

test("empty descriptions stay empty and are absent from document blocks", () => {
  const shared = api();
  const template = shared.newTemplate();
  template.workDescription = template.backlogDescription = template.issuesDescription = "";
  assert.deepEqual(shared.normalizeTemplate(template), template);
  const paragraphs = shared.documentBlocks({ template }).filter((block) => block.type === "paragraph");
  assert.equal(paragraphs.some((block) => block.role === "description"), false);
});

test("empty tables use the right placeholder with exactly the selected number of columns", () => {
  const shared = api();
  const report = customReport();
  report.rows = null;
  report.backlogRows = [];
  assert.deepEqual(shared.tableData(report).rows, [["暂无量化任务", "", ""]]);
  assert.deepEqual(shared.tableData(report, "backlog").rows, [["暂无历史遗留任务", ""]]);
  assert.deepEqual(shared.tableData({ template: shared.newTemplate() }).rows, [["暂无量化任务", "", "", "", "", "", ""]]);
  assert.equal(shared.tableData({ template: shared.newTemplate(), rows: [{ note: "Not backlog" }] }, "backlog").rows[0][0], "暂无历史遗留任务");
});

test("malformed template structures fall back as a whole to the requested version", () => {
  const shared = api();
  const malformed = [null, [], "template", 2, {}, { version: 3 }, { ...shared.newTemplate(), version: "2" }, { ...shared.newTemplate(), workTitle: {} }, { ...shared.newTemplate(), columns: null }];
  for (const value of malformed) {
    assert.deepEqual(shared.normalizeTemplate(value), shared.newTemplate());
    assert.deepEqual(shared.normalizeTemplate(value, 1), shared.legacyTemplate());
  }
  assert.deepEqual(shared.normalizeTemplate(null, 99), shared.newTemplate());
});

test("normalization whitelists fields and clamps text and labels without mutating input", () => {
  const shared = api();
  const value = shared.newTemplate();
  value.intro = "x".repeat(8100);
  value.columns.work[0].label = "y".repeat(110);
  value.extra = "drop";
  value.columns.extra = "drop";
  value.columns.work[0].extra = "drop";
  const normalized = shared.normalizeTemplate(value);
  assert.equal(normalized.intro.length, 8000);
  assert.equal(normalized.columns.work[0].label.length, 100);
  assert.equal(value.intro.length, 8100);
  assert.equal(Object.hasOwn(normalized, "extra"), false);
  assert.equal(Object.hasOwn(normalized.columns, "extra"), false);
  assert.deepEqual(Object.keys(normalized.columns.work[0]), ["id", "label"]);
  assert.equal(shared.cellValue({ note: "z".repeat(8100) }, { id: "note" }).length, 8000);
  const blocks = shared.documentBlocks({ title: "z".repeat(8100), nonQuantified: [{ text: "z".repeat(8100) }] });
  assert.equal(blocks[0].text.length, 8000);
  assert.equal(blocks.find((block) => block.type === "list").items[0].length, 8000);
});

test("column limits, duplicate IDs and hostile IDs reject malformed templates", () => {
  const shared = api();
  const validColumns = Array.from({ length: 20 }, (_, i) => ({ id: `custom_${i}`, label: `Column ${i}` }));
  assert.equal(shared.normalizeTemplate({ ...shared.newTemplate(), columns: { work: validColumns, backlog: validColumns } }).columns.work.length, 20);
  for (const columns of [[], [...validColumns, { id: "custom_20", label: "21" }], [{ id: "note", label: "First" }, { id: "note", label: "Second" }], ...["__proto__", "constructor", "prototype", "toString", "unknown", "custom_", "custom_a.b", "custom_<img>", "custom_a\n"].map((id) => [{ id, label: "Invalid" }]), [{ id: "course", label: {} }]]) {
    const value = shared.newTemplate();
    value.intro = "Must be discarded";
    value.columns.work = columns;
    assert.deepEqual(shared.normalizeTemplate(value), shared.newTemplate());
  }
});

test("prototype properties and inherited values cannot enter templates or cells", () => {
  const shared = api();
  for (const key of ["__proto__", "prototype", "constructor"]) {
    for (const location of ["root", "columns", "column"]) {
      const value = shared.newTemplate();
      value.intro = "Must be discarded";
      const target = location === "root" ? value : location === "columns" ? value.columns : value.columns.work[0];
      Object.defineProperty(target, key, { enumerable: true, value: { polluted: true } });
      assert.deepEqual(shared.normalizeTemplate(value), shared.newTemplate());
    }
  }
  assert.equal(shared.templateForReport(Object.create({ template: shared.newTemplate() })).version, 1);
  assert.equal(shared.cellValue(Object.create({ course: "Inherited" }), { id: "course" }), "");
  assert.equal(shared.cellValue({ cells: Object.create({ custom_a: "Inherited" }) }, { id: "custom_a" }), "");
  for (const id of ["__proto__", "constructor", "prototype", "toString", "not_builtin"]) {
    assert.equal(shared.cellValue({ [id]: "Bad", cells: { [id]: "Bad" } }, { id }), "");
  }
  assert.equal({}.polluted, undefined);
});

test("cell values use builtins or own custom cells only and never stringify objects", () => {
  const shared = api();
  assert.equal(shared.cellValue({ quantity: 0 }, { id: "quantity" }), "0");
  assert.equal(shared.cellValue({ progress: 50 }, { id: "progress" }), "50");
  assert.equal(shared.cellValue({ custom_a: "Wrong", cells: { custom_a: "Right" } }, { id: "custom_a" }), "Right");
  assert.equal(shared.cellValue({ note: "Builtin", cells: { note: "Wrong" } }, { id: "note" }), "Builtin");
  for (const value of [null, {}, [], true, () => "Bad", NaN, Infinity]) {
    assert.equal(shared.cellValue({ note: value }, { id: "note" }), "");
  }
  assert.equal(shared.cellValue(null, { id: "note" }), "");
  assert.equal(shared.cellValue({}, null), "");
});

test("all formats use the same ordered document blocks including both independent tables", () => {
  const shared = api();
  const report = customReport();
  const blocks = shared.documentBlocks(report);
  assert.deepEqual(blocks.map((block) => block.type), ["heading", "paragraph", "paragraph", "paragraph", "heading", "paragraph", "table", "heading", "list", "heading", "paragraph", "table", "heading", "paragraph", "list"]);
  assert.deepEqual(blocks.filter((block) => block.type === "table").map((block) => block.table), ["work", "backlog"]);
  assert.deepEqual(blocks.filter((block) => block.type === "heading").map((block) => block.level), [1, 2, 3, 2, 2]);
  for (const render of [shared.htmlBody, shared.htmlDocument, shared.plainText, shared.markdown]) {
    const rawOutput = render(report);
    const output = render === shared.markdown ? rawOutput.replace(/\\([\\`*_{}\[\]()#+.!|\-])/g, "$1") : rawOutput;
    let previous = -1;
    for (const block of blocks) {
      const values = block.type === "table" ? [...block.columns.map((column) => column.label), ...block.rows.flat()] : block.type === "list" ? block.items : [block.text];
      for (const value of values.filter(Boolean)) {
        const index = output.indexOf(value, previous + 1);
        assert.ok(index > previous, `${render.name} lost/reordered ${value}`);
        previous = index;
      }
    }
    assert.doesNotMatch(output, /Hidden status|Hidden owner|Old course/);
  }
});

test("HTML escapes all user text and labels and standalone tables keep the clipboard marker", () => {
  const shared = api();
  const hostile = '<script title="x">&\' | text</script>\nSecond';
  const report = customReport();
  report.title = report.author = report.dateRange = hostile;
  for (const key of Object.keys(textDefaults)) report.template[key] = hostile;
  report.template.columns.work = [{ id: "custom_a", label: hostile }];
  report.rows = [{ cells: { custom_a: hostile } }];
  report.nonQuantified = report.issues = [{ text: hostile }];
  for (const render of [shared.htmlBody, shared.htmlDocument, shared.tableHtml]) {
    const output = render(report);
    assert.doesNotMatch(output, /<script|<\/script>/);
    assert.ok(output.includes(escapeHtml(hostile).replace(/\n/g, "<br>")));
  }
  assert.match(shared.htmlDocument(report), /^<!doctype html>/);
  assert.ok(shared.htmlDocument(report).includes(`<title>${escapeHtml(hostile)}</title>`));
  const table = shared.tableHtml(report, "backlog");
  assert.match(table, /^<table data-workbench-weekly-report-table="true"/);
  assert.doesNotMatch(table, /<h[123]|<html>/);
  assert.match(table, /Example owner/);
});

test("Markdown escapes raw HTML, Markdown links, pipes, backslashes and newlines", () => {
  const shared = api();
  const value = '<img src=x onerror=alert(1)>|[click](javascript:alert(1))\\\r\n# injected';
  const report = { template: shared.newTemplate(), title: value, rows: [{ note: value }], nonQuantified: [{ text: value }], issues: [{ text: value }] };
  report.template.columns.work = [{ id: "note", label: value }];
  const output = shared.markdown(report);
  assert.doesNotMatch(output, /<img|\n# injected|(?<!\\)\[click\]/);
  assert.match(output, /&lt;img/);
  assert.ok(output.includes("\\|"));
  assert.ok(output.includes("\\[click\\]\\(javascript:alert\\(1\\)\\)"));
  assert.ok(output.includes("<br>\\# injected"));
});

test("Markdown preserves quotes and entity-like user text without escaping generated entities", () => {
  const shared = api();
  const output = shared.markdown({ title: "'quoted' & &#60;tag&#62;" });
  assert.ok(output.startsWith("# &#39;quoted&#39; &amp; &amp;\\#60;tag&amp;\\#62;"));
  assert.doesNotMatch(output, /&\\#39;/);
});

test("table plain text is TSV, including safe one-line cells and headers", () => {
  const shared = api();
  const report = customReport();
  assert.equal(shared.tablePlainText(report), "Delivery\tNotes\tCourse label\nFriday\tCurrent note\tCurrent course");
  assert.equal(shared.tablePlainText(report, "backlog"), "Owner\tBlocker\nExample owner\tWaiting");
  report.template.columns.work = [{ id: "note", label: "A\tB\r\nC" }];
  report.rows = [{ note: "1\t2\n3" }];
  assert.equal(shared.tablePlainText(report), "A B C\n1 2 3");
});
