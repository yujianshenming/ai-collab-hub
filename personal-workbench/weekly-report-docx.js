const { documentBlocks } = require("./weekly-report-template");

let docx;

function getDocx() {
  if (!docx) docx = require("docx");
  return docx;
}

function textRuns(value, options = {}) {
  const { TextRun } = getDocx();
  return value.split("\n").map((line, index) => new TextRun({
    text: line,
    break: index ? 1 : undefined,
    font: "Microsoft YaHei",
    ...options
  }));
}

function paragraph(value, options = {}) {
  const { Paragraph } = getDocx();
  return new Paragraph({
    children: textRuns(value, { bold: Boolean(options.bold), size: options.size }),
    heading: options.heading,
    spacing: options.spacing
  });
}

function tableCell(value, columnCount, { bold = false, fill = "FFFFFF" } = {}) {
  const { TableCell, WidthType } = getDocx();
  return new TableCell({
    width: { size: 100 / columnCount, type: WidthType.PERCENTAGE },
    shading: { fill },
    children: [paragraph(value, { bold, size: 18 })]
  });
}

function reportTable(block) {
  const { Table, TableRow, BorderStyle, WidthType } = getDocx();
  const count = block.columns.length;
  const rows = [
    new TableRow({ children: block.columns.map((column) => tableCell(column.label, count, { bold: true, fill: "F3F6F8" })) }),
    ...block.rows.map((row) => new TableRow({ children: row.map((value) => tableCell(value, count)) }))
  ];
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: "D7DEE6" },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: "D7DEE6" },
      left: { style: BorderStyle.SINGLE, size: 4, color: "D7DEE6" },
      right: { style: BorderStyle.SINGLE, size: 4, color: "D7DEE6" },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "D7DEE6" },
      insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "D7DEE6" }
    }
  });
}

function reportList(items) {
  const { Paragraph } = getDocx();
  return items.map((item) => new Paragraph({
    bullet: { level: 0 },
    children: textRuns(item, { size: 20 })
  }));
}

function blockParagraph(block) {
  const { HeadingLevel } = getDocx();
  if (block.type === "heading") {
    if (block.level === 1) return paragraph(block.text, { heading: HeadingLevel.TITLE, bold: true, size: 32 });
    return paragraph(block.text, {
      heading: block.level === 3 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1,
      bold: true,
      size: block.level === 3 ? 22 : 24,
      spacing: block.role === "work" ? undefined : { before: 180 }
    });
  }
  if (block.role === "dateRange") return paragraph(block.text, { size: 18, spacing: { after: 100 } });
  if (block.role === "author") return paragraph(block.text, { bold: true, size: 24, spacing: { after: 160 } });
  return paragraph(block.text, { size: 18, spacing: block.section === "work" ? { after: 120 } : undefined });
}

async function buildWeeklyReportDocx(report = {}) {
  const { Document, PageOrientation, Packer } = getDocx();
  const children = documentBlocks(report).flatMap((block) => {
    if (block.type === "table") return [reportTable(block)];
    if (block.type === "list") return reportList(block.items);
    return [blockParagraph(block)];
  });
  const document = new Document({
    sections: [{
      properties: {
        page: {
          size: { orientation: PageOrientation.LANDSCAPE, width: 15840, height: 12240 },
          margin: { top: 720, right: 720, bottom: 720, left: 720 }
        }
      },
      children
    }]
  });
  return Packer.toBuffer(document);
}

module.exports = { buildWeeklyReportDocx };
