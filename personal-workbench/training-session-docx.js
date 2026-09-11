const { Document, HeadingLevel, Packer, Paragraph, TextRun } = require("docx");
const trainingAgentHelpers = require("./training-agent-helpers.js");

function text(value) {
  return String(value ?? "");
}

function paragraph(value, options = {}) {
  return new Paragraph({
    heading: options.heading,
    spacing: options.spacing,
    children: [new TextRun({
      text: text(value),
      bold: Boolean(options.bold),
      size: options.size,
      font: "Microsoft YaHei"
    })]
  });
}

function roleLabel(role) {
  if (role === "assistant") return "训练助手";
  if (role === "user") return "我";
  return "系统";
}

function buildTrainingSessionChildren(session) {
  const normalized = trainingAgentHelpers.normalizeTrainingSession(session, session?.taskId || "");
  const children = [
    paragraph("能力训练对话记录", { heading: HeadingLevel.TITLE, bold: true, size: 32 }),
    paragraph(`任务名称：${trainingAgentHelpers.trainingSessionDisplayName(normalized)}`, { size: 20 }),
    paragraph(`task_id：${normalized.taskId}`, { size: 18 }),
    paragraph(`session_id：${normalized.sessionId}`, { size: 18, spacing: { after: 180 } }),
    paragraph("对话记录", { heading: HeadingLevel.HEADING_1, bold: true, size: 24 })
  ];

  for (const message of normalized.messages) {
    const stepName = message.stepName || normalized.stepNameMapping[message.stepId] || message.stepId;
    const label = `${roleLabel(message.role)}${stepName ? ` · ${stepName}` : ""}`;
    children.push(new Paragraph({
      spacing: { before: 120, after: 40 },
      children: [new TextRun({ text: label, bold: true, size: 20, font: "Microsoft YaHei" })]
    }));
    children.push(paragraph(message.content, { size: 20, spacing: { after: 100 } }));
  }
  return children;
}

async function buildTrainingSessionDocx(session) {
  const document = new Document({
    sections: [{
      properties: {
        page: { margin: { top: 720, right: 720, bottom: 720, left: 720 } }
      },
      children: buildTrainingSessionChildren(session)
    }]
  });
  return Packer.toBuffer(document);
}

module.exports = { buildTrainingSessionDocx, buildTrainingSessionChildren };
