const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { buildWeeklyReportDocx } = require("../weekly-report-docx");

function localZipEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const compressionMethod = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString("utf8");
    const dataStart = nameStart + nameLength + extraLength;
    const compressedData = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = compressionMethod === 8 ? zlib.inflateRawSync(compressedData) : compressedData;
    entries.set(name, data);
    offset = dataStart + compressedSize;
  }
  return entries;
}

test("weekly report DOCX export creates an OOXML package with a table document", async () => {
  const buffer = await buildWeeklyReportDocx({
    title: "M7W2周报",
    author: "刘毅",
    dateRange: "7月13日 - 7月19日",
    rows: [{
      course: "数据结构与算法",
      school: "河北师范大学",
      taskName: "能力训练搭建",
      progress: "100%",
      quantity: "2",
      status: "已完成",
      note: "已验收"
    }],
    nonQuantified: [{ text: "完成模板核对" }],
    issues: [{ text: "暂无" }]
  });

  assert.ok(buffer.length > 1000);
  assert.equal(buffer.subarray(0, 4).toString("hex"), "504b0304");
  const entries = localZipEntries(buffer);
  assert.ok(entries.has("[Content_Types].xml"));
  assert.ok(entries.has("word/document.xml"));
  assert.ok(entries.has("word/styles.xml"));
  const documentXml = entries.get("word/document.xml").toString("utf8");
  assert.match(documentXml, /<w:tbl>/);
  assert.match(documentXml, /M7W2周报/);
  assert.match(documentXml, /河北师范大学/);
});

function redesignedReport() {
  return {
    title: "Synthetic report", author: "Example", dateRange: "2026-W38",
    template: {
      version: 2,
      intro: "Custom introduction",
      workTitle: "Custom work heading",
      workDescription: "Custom work description",
      nonQuantifiedTitle: "Custom other heading",
      backlogTitle: "Custom backlog heading",
      backlogDescription: "Custom backlog description",
      issuesTitle: "Custom issues heading",
      issuesDescription: "First line\nSecond line",
      columns: {
        work: [{ id: "custom_delivery", label: "Delivery" }, { id: "note", label: "Current note" }, { id: "course", label: "Course" }],
        backlog: [{ id: "note", label: "Blocker" }, { id: "custom_owner", label: "Owner" }]
      }
    },
    rows: [{ course: "Course value", note: "Work value", status: "Hidden status", cells: { custom_delivery: "Friday" } }],
    backlogRows: [{ note: "Waiting", cells: { custom_owner: "Owner value" } }],
    nonQuantified: [{ text: "Other activity" }], issues: [{ text: "Question" }]
  };
}

async function documentXml(report) {
  return localZipEntries(await buildWeeklyReportDocx(report)).get("word/document.xml").toString("utf8");
}

function tableXml(xml) {
  return xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) || [];
}

test("DOCX uses both template tables with reordered custom columns and dynamic widths", async () => {
  const xml = await documentXml(redesignedReport());
  const tables = tableXml(xml);
  assert.equal(tables.length, 2);
  for (const [index, count] of [3, 2].entries()) {
    const rows = tables[index].match(/<w:tr>[\s\S]*?<\/w:tr>/g);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.equal((row.match(/<w:tc>/g) || []).length, count);
    const widths = [...tables[index].matchAll(/<w:tcW w:type="pct" w:w="([\d.]+)%"\/>/g)].map((match) => Number(match[1]));
    assert.equal(widths.length, count * 2);
    for (const width of widths) assert.ok(Math.abs(width - 100 / count) < 0.001);
    assert.equal((tables[index].match(/<w:gridCol /g) || []).length, count);
  }
  for (const text of ["Custom introduction", "Custom work heading", "Custom work description", "Custom other heading", "Custom backlog heading", "Custom backlog description", "Custom issues heading", "First line", "Second line", "Friday", "Work value", "Course value", "Waiting", "Owner value", "Other activity", "Question"]) {
    assert.ok(xml.includes(text), `missing ${text}`);
  }
  assert.ok(tables[0].indexOf("Friday") < tables[0].indexOf("Work value"));
  assert.ok(tables[0].indexOf("Work value") < tables[0].indexOf("Course value"));
  assert.doesNotMatch(xml, /Hidden status|本周建议情况描述/);
  assert.match(xml, /First line<\/w:t>[\s\S]*?<w:br\/><w:t[^>]*>Second line/);
});

test("DOCX missing-template legacy document XML is byte-for-byte unchanged", async () => {
  const crypto = require("node:crypto");
  const report = {
    title: "Synthetic legacy", author: "Example", dateRange: "2026-W38",
    rows: [{ course: "Course", school: "School", taskName: "Task", progress: "50%", quantity: "2", status: "Active", note: "Note" }],
    nonQuantified: [{ text: "Other" }], issues: [{ text: "Issue" }]
  };
  const xml = await documentXml(report);
  assert.equal(crypto.createHash("sha256").update(xml).digest("hex"), "94e3c155015c3464a7667e0c4b74435de722faad089572b7b76dccf8e966dbb4");
  assert.equal(await documentXml(JSON.parse(JSON.stringify(report))), xml);
  assert.equal(await documentXml({ ...report, backlogRows: [{ note: "Must not appear" }] }), xml);
  assert.equal(tableXml(xml).length, 1);
  assert.match(xml, /本周建议情况描述/);
  assert.doesNotMatch(xml, /历史遗留任务（|周报框架如下/);
});

test("DOCX empty custom tables have matching placeholder cells and XML-safe text", async () => {
  const report = redesignedReport();
  report.rows = report.backlogRows = [];
  report.template.workTitle = '<script> & "Title"';
  report.template.columns.work[0].label = "<Delivery> &";
  report.template.workDescription = "";
  const xml = await documentXml(report);
  const tables = tableXml(xml);
  assert.equal(tables.length, 2);
  assert.match(tables[0], /暂无量化任务/);
  assert.match(tables[1], /暂无历史遗留任务/);
  assert.match(xml, /&lt;script&gt; &amp; &quot;Title&quot;/);
  assert.match(xml, /&lt;Delivery&gt; &amp;/);
  assert.doesNotMatch(xml, /<script>|Custom work description/);
});

test("DOCX default v2 content follows shared document blocks including multiline guidance", async () => {
  const modulePath = require("node:path").resolve(__dirname, "..", "weekly-report-template.js");
  assert.ok(require("node:fs").existsSync(modulePath), "shared weekly report template module must exist");
  const shared = require(modulePath);
  const report = { template: shared.newTemplate() };
  const xml = await documentXml(report);
  assert.equal(tableXml(xml).length, 2);
  const escaped = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  let previous = -1;
  for (const block of shared.documentBlocks(report)) {
    const texts = block.type === "table" ? [...block.columns.map((column) => column.label), ...block.rows.flat()] : block.type === "list" ? block.items : [block.text];
    for (const text of texts.flatMap((value) => value.split("\n")).filter(Boolean)) {
      const index = xml.indexOf(escaped(text), previous + 1);
      assert.ok(index > previous, `missing/reordered ${text}`);
      previous = index;
    }
  }
});
