(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WeeklyReportTemplate = factory();
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const BUILTIN_IDS = ["course", "school", "taskName", "progress", "quantity", "status", "note"];
  const LABELS = ["课程名称", "学校名称", "任务名称", "任务进度", "任务数量", "任务状态"];
  const TEXT_FIELDS = ["intro", "workTitle", "workDescription", "nonQuantifiedTitle", "backlogTitle", "backlogDescription", "issuesTitle", "issuesDescription"];
  const PROTOTYPE_KEYS = ["__proto__", "prototype", "constructor"];

  function own(value, key) {
    if (!value || typeof value !== "object") return undefined;
    // Only data properties cross the snapshot boundary; never invoke accessors.
    return Object.getOwnPropertyDescriptor(value, key)?.value;
  }

  function record(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  function safeRecord(value) {
    return record(value) && !PROTOTYPE_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value, key));
  }

  function text(value, fallback = "", limit = 8000) {
    if (typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) return fallback;
    return String(value).slice(0, limit).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
  }

  function defaultColumns(version, table) {
    return BUILTIN_IDS.filter((id) => table !== "backlog" || id !== "status").map((id) => ({
      id,
      label: id === "note" ? (table === "backlog" ? "卡点说明" : version === 1 ? "本周建议情况描述" : "本周建设情况描述") : LABELS[BUILTIN_IDS.indexOf(id)]
    }));
  }

  function newTemplate() {
    return {
      version: 2,
      intro: "周报框架如下，复制框架，进行填写：",
      workTitle: "一：本周工作内容（更新至下周一前的状态，本周所有工作内容，包含本周涉及到的历史遗留、新增的任务）",
      workDescription: "复制自己负责任务的数据，见需求表，按照本周建设情况描述、预计结束时间升序排序。 本周建设情况：可填任务卡点、特殊情况备注，没有时间建设的，填“未进行处理”；",
      nonQuantifiedTitle: "其他无法量化的部分进行文本表述：",
      backlogTitle: "二、历史遗留任务（进度<100%）卡点说明",
      backlogDescription: "",
      issuesTitle: "三、产品需求/卡点/疑问/吐槽",
      issuesDescription: "一个树洞，会逐条回复\n这一部分反馈当前课程平台使用过程中的想法，可以包含以下几类内容：\n1、用户提出的，有普适性，但暂时未实现的功能。\n2、交付过程中花费时间和精力较多，寻求技术方案提效的功能。\n3、有一定创新性和价值的未来功能点。\n4、工作中遇到的疑问，需要协助的地方\n5、纯吐槽，例：组长怎么给我排那么多活，根本干不完啊",
      columns: { work: defaultColumns(2, "work"), backlog: defaultColumns(2, "backlog") }
    };
  }

  function legacyTemplate() {
    return {
      version: 1,
      intro: "",
      workTitle: "一、本周工作内容",
      workDescription: "更新至下周一前的状态，包含本周涉及的历史遗留和新增任务。",
      nonQuantifiedTitle: "其他无法量化的部分",
      backlogTitle: "",
      backlogDescription: "",
      issuesTitle: "二、产品需求 / Bug / 卡点 / 疑问",
      issuesDescription: "记录用户反馈、交付卡点、平台问题和具有价值的后续想法。",
      columns: { work: defaultColumns(1, "work"), backlog: defaultColumns(1, "backlog") }
    };
  }

  function validId(id) {
    return typeof id === "string" && (BUILTIN_IDS.includes(id) || (/^custom_[a-zA-Z0-9_-]+$/.test(id) && !/[\r\n]/.test(id)));
  }

  function normalizeColumns(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 20) return null;
    const ids = new Set();
    const columns = [];
    for (const column of value) {
      const id = own(column, "id");
      const label = own(column, "label");
      if (!safeRecord(column) || !validId(id) || ids.has(id) || typeof label !== "string") return null;
      ids.add(id);
      columns.push({ id, label: text(label, "", 100) });
    }
    return columns;
  }

  function normalizeTemplate(value, fallbackVersion = 2) {
    const fallback = () => fallbackVersion === 1 ? legacyTemplate() : newTemplate();
    const version = own(value, "version");
    const columns = own(value, "columns");
    if (!safeRecord(value) || (version !== 1 && version !== 2) || !safeRecord(columns)) return fallback();
    const normalized = { version };
    for (const field of TEXT_FIELDS) {
      const content = own(value, field);
      if (typeof content !== "string") return fallback();
      normalized[field] = text(content);
    }
    const work = normalizeColumns(own(columns, "work"));
    const backlog = normalizeColumns(own(columns, "backlog"));
    if (!work || !backlog) return fallback();
    normalized.columns = { work, backlog };
    return normalized;
  }

  function templateForReport(report) {
    return own(report, "template") === undefined ? legacyTemplate() : normalizeTemplate(own(report, "template"));
  }

  function cellValue(row, column) {
    const id = own(column, "id");
    if (!validId(id)) return "";
    return text(own(BUILTIN_IDS.includes(id) ? row : own(row, "cells"), id));
  }

  function tableFromReport(report, template, table) {
    const columns = template.columns[table];
    const source = own(report, table === "backlog" ? "backlogRows" : "rows");
    const rows = Array.isArray(source) && source.length
      ? Array.from(source, (row) => columns.map((column) => cellValue(row, column)))
      : [columns.map((_, index) => index ? "" : table === "backlog" ? "暂无历史遗留任务" : "暂无量化任务")];
    return { columns, rows };
  }

  function tableData(report, table = "work") {
    return tableFromReport(report, templateForReport(report), table === "backlog" ? "backlog" : "work");
  }

  function listItems(report, field) {
    const items = own(report, field);
    return Array.isArray(items) ? Array.from(items, (item) => text(own(item, "text"))) : [];
  }

  // Content-only blocks: heading {level, role, text}, paragraph {role, section?, text},
  // table {table, columns, rows}, list {role, items: string[]}. Every call owns its data.
  function documentBlocks(report) {
    const template = templateForReport(report);
    const blocks = [
      { type: "heading", level: 1, role: "title", text: text(own(report, "title"), "周报") },
      { type: "paragraph", role: "dateRange", text: text(own(report, "dateRange")) },
      { type: "paragraph", role: "author", text: text(own(report, "author"), "未填写姓名") }
    ];
    if (template.intro) blocks.push({ type: "paragraph", role: "intro", text: template.intro });
    const section = (name, level = 2) => {
      blocks.push({ type: "heading", level, role: name, text: template[`${name}Title`] });
      if (template[`${name}Description`]) blocks.push({ type: "paragraph", role: "description", section: name, text: template[`${name}Description`] });
    };
    section("work");
    blocks.push({ type: "table", table: "work", ...tableFromReport(report, template, "work") });
    section("nonQuantified", 3);
    blocks.push({ type: "list", role: "nonQuantified", items: listItems(report, "nonQuantified") });
    if (template.version === 2) {
      section("backlog");
      blocks.push({ type: "table", table: "backlog", ...tableFromReport(report, template, "backlog") });
    }
    section("issues");
    blocks.push({ type: "list", role: "issues", items: listItems(report, "issues") });
    return blocks;
  }

  function escapeHtml(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function htmlText(value) {
    return escapeHtml(value).replace(/\n/g, "<br>");
  }

  function renderTableHtml(data) {
    const cellStyle = "border:1px solid #d7dee6;padding:7px 9px;vertical-align:top;word-break:break-word;";
    return `<table data-workbench-weekly-report-table="true" style="width:100%;border-collapse:collapse;table-layout:fixed;">\n<thead><tr>${data.columns.map((column) => `<th style="${cellStyle}background:#f3f6f8;text-align:left;font-weight:700;">${htmlText(column.label)}</th>`).join("")}</tr></thead>\n<tbody>${data.rows.map((row) => `<tr>${row.map((value) => `<td style="${cellStyle}">${htmlText(value)}</td>`).join("")}</tr>`).join("")}</tbody>\n</table>`;
  }

  function tableHtml(report, table = "work") {
    return renderTableHtml(tableData(report, table));
  }

  function renderHtmlBlocks(blocks) {
    return `<div style="font-family:Arial,'Microsoft YaHei',sans-serif;color:#24313b;line-height:1.65;font-size:14px;">\n${blocks.map((block) => {
      if (block.type === "table") return renderTableHtml(block);
      if (block.type === "list") return block.items.length ? `<ol style="margin:8px 0 0 22px;padding:0;">${block.items.map((item) => `<li style="margin:5px 0;">${htmlText(item)}</li>`).join("")}</ol>` : "";
      if (block.type === "heading") return `<h${block.level} style="margin:18px 0 7px;">${htmlText(block.text)}</h${block.level}>`;
      return `<p style="margin:0 0 8px;${block.role === "author" ? "font-size:18px;font-weight:700;" : ""}">${htmlText(block.text)}</p>`;
    }).join("\n")}\n</div>`;
  }

  function htmlBody(report) {
    return renderHtmlBlocks(documentBlocks(report));
  }

  function htmlDocument(report) {
    const blocks = documentBlocks(report);
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(blocks[0].text)}</title></head><body style="margin:24px;background:#fff;">${renderHtmlBlocks(blocks)}</body></html>`;
  }

  function renderTablePlainText(data) {
    return [data.columns.map((column) => column.label), ...data.rows].map((row) => row.map((value) => value.replace(/[\t\n]/g, " ")).join("\t")).join("\n");
  }

  function tablePlainText(report, table = "work") {
    return renderTablePlainText(tableData(report, table));
  }

  function plainText(report) {
    return documentBlocks(report).map((block) => {
      if (block.type === "table") return renderTablePlainText(block);
      if (block.type === "list") return block.items.map((item, index) => `${index + 1}. ${item}`).join("\n");
      return block.text;
    }).join("\n\n");
  }

  function markdownText(value) {
    // Escape Markdown before HTML so the '#' in generated entities stays intact.
    return escapeHtml(value.replace(/[\\`*_{}\[\]()#+.!|\-]/g, "\\$&")).replace(/\n/g, "<br>");
  }

  function markdown(report) {
    return documentBlocks(report).map((block) => {
      if (block.type === "table") {
        const row = (values) => `| ${values.map(markdownText).join(" | ")} |`;
        return [row(block.columns.map((column) => column.label)), `| ${block.columns.map(() => "---").join(" | ")} |`, ...block.rows.map(row)].join("\n");
      }
      if (block.type === "list") return block.items.map((item, index) => `${index + 1}. ${markdownText(item)}`).join("\n");
      return `${block.type === "heading" ? `${"#".repeat(block.level)} ` : ""}${markdownText(block.text)}`;
    }).join("\n\n");
  }

  return { newTemplate, legacyTemplate, normalizeTemplate, templateForReport, cellValue, tableData, documentBlocks, htmlBody, htmlDocument, plainText, markdown, tableHtml, tablePlainText };
});
