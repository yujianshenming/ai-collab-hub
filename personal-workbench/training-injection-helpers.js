// 能力训练剧本解析、平台注入计划与图片写回的纯协议辅助。
// 这里不发网络请求，也不生成任意脚本；主进程只使用这些结果调用固定 allowlist endpoint。
"use strict";

(function exposeTrainingInjectionHelpers(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.trainingInjectionHelpers = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  const MAX_CARDS_MARKDOWN_BYTES = 2 * 1024 * 1024;
  const MAX_INJECT_CARDS = 24;
  const MAX_EVALUATION_ITEMS = 30;
  const MAX_IDENTIFIER_LENGTH = 256;
  const MAX_FIELD_BYTES = 128 * 1024;

  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }

  function byteLength(value) {
    const source = String(value ?? "");
    if (typeof Buffer !== "undefined" && Buffer.byteLength) return Buffer.byteLength(source, "utf8");
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(source).byteLength;
    return unescape(encodeURIComponent(source)).length;
  }

  function text(value, maxBytes = MAX_FIELD_BYTES) {
    const raw = String(value ?? "").replace(/\r\n?/g, "\n").trim();
    if (byteLength(raw) <= maxBytes) return raw;
    let out = "";
    for (const char of raw) {
      if (byteLength(out + char) > maxBytes) break;
      out += char;
    }
    return out;
  }

  function identifier(value) {
    const result = text(value, MAX_IDENTIFIER_LENGTH);
    return /[\u0000-\u001f\u007f]/.test(result) ? "" : result;
  }

  function parseNumber(value, fallback = 0, min = 0, max = 10000) {
    const number = Number.parseInt(String(value ?? ""), 10);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, number));
  }

  function stripOuterHeading(value) {
    return text(value, MAX_FIELD_BYTES)
      .replace(/^#\s*卡片\d+[AB]?\s*\n?/i, "")
      .replace(/<!--\s*STAGE_META:\s*\{.*?\}\s*-->\s*/gis, "")
      .replace(/^#\s*Prologue\s*\n[\s\S]*?(?=\n#\s|$)/i, "")
      .trim();
  }

  function parseStageMeta(block) {
    const match = String(block || "").match(/<!--\s*STAGE_META:\s*(\{[\s\S]*?\})\s*-->/i);
    if (!match) return {};
    try {
      const parsed = JSON.parse(match[1]);
      return asObject(parsed) || {};
    } catch {
      return {};
    }
  }

  function readHeadingValue(block, labels) {
    const labelPattern = labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const match = String(block || "").match(new RegExp(`(?:^|\\n)\\s*(?:#{1,3}\\s*)?(?:${labelPattern})\\s*[：:]?\\s*(.*?)(?=\\n(?:##|###|\\*\\*[^\\n]+\\*\\*|建议轮次|阶段描述|开场白|提示词|评价标准|测试人格)(?:\\s|[：:]|$)|$)`, "is"));
    return text(match?.[1] || "", MAX_FIELD_BYTES);
  }

  function readPromptBlock(block) {
    const source = String(block || "");
    const heading = source.match(/(?:^|\n)\s*(?:#{1,3}\s*)?(?:提示词|Prompt)\s*[：:]?\s*/i);
    if (!heading) return "";
    const rest = source.slice(heading.index + heading[0].length);
    const fenced = rest.match(/```(?:markdown|md|text)?\s*\n?([\s\S]*?)\n?```/i);
    if (fenced) return text(fenced[1], MAX_FIELD_BYTES);
    const next = rest.search(/\n\s*(?:\*\*[^\n]+\*\*|建议轮次|阶段描述|开场白|评价标准|测试人格|##)(?:\s|[：:]|$)/i);
    return text(next >= 0 ? rest.slice(0, next) : rest, MAX_FIELD_BYTES);
  }

  function parsePluginCardSections(markdown) {
    const cards = [];
    for (const rawSection of String(markdown || "").split(/\n---\s*\n/)) {
      const section = rawSection.trim();
      const match = section.match(/^#\s*卡片(\d+)([AB])\s*$/im);
      if (!match) continue;
      const stageNum = parseNumber(match[1], 0, 1, MAX_INJECT_CARDS);
      const cardType = match[2].toUpperCase();
      if (!stageNum) continue;
      const meta = parseStageMeta(section);
      const prologue = readHeadingValue(section, ["Prologue", "开场白"]);
      cards.push({
        id: `${stageNum}${cardType}`,
        stageNum,
        cardType,
        name: text(meta.stage_name || `阶段${stageNum}`, 256),
        description: text(meta.description || `阶段${stageNum}`, MAX_FIELD_BYTES),
        opening: prologue,
        prompt: readPromptBlock(section) || stripOuterHeading(section),
        transitionPrompt: cardType === "B" ? stripOuterHeading(section) : "",
        rounds: parseNumber(meta.interaction_rounds, 0, 0, 100)
      });
    }
    return cards;
  }

  function parseWorkbenchCardSections(markdown) {
    const source = String(markdown || "");
    const matches = [...source.matchAll(/^##\s*卡片\s*(\d+)\s*[：:]\s*([^\n]*)/gim)];
    return matches.slice(0, MAX_INJECT_CARDS).map((match, index) => {
      const start = match.index + match[0].length;
      const end = matches[index + 1]?.index ?? source.length;
      const block = source.slice(start, end).trim();
      const rounds = readHeadingValue(block, ["建议轮次"]);
      return {
        id: `${parseNumber(match[1], index + 1, 1, MAX_INJECT_CARDS)}A`,
        stageNum: parseNumber(match[1], index + 1, 1, MAX_INJECT_CARDS),
        cardType: "A",
        name: text(match[2] || `阶段${index + 1}`, 256),
        description: readHeadingValue(block, ["阶段描述"]) || `阶段${index + 1}`,
        opening: readHeadingValue(block, ["开场白"]),
        prompt: readPromptBlock(block),
        transitionPrompt: "",
        rounds: parseNumber(rounds, 0, 0, 100)
      };
    }).filter((card) => card.name && card.prompt);
  }

  function findSection(markdown, headings) {
    const pattern = new RegExp(`^##\\s*(?:${headings.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*$`, "im");
    const match = pattern.exec(String(markdown || ""));
    if (!match) return "";
    const start = match.index + match[0].length;
    const next = String(markdown || "").slice(start).search(/^##\s+/im);
    return String(markdown || "").slice(start, next >= 0 ? start + next : undefined).trim();
  }

  function parseEvaluationItems(markdown) {
    const section = findSection(markdown, ["评价项", "评分标准", "评价标准"]);
    if (!section) return [];
    const blocks = section.split(/\n(?=###\s*)/i).map((part) => part.trim()).filter(Boolean);
    const items = [];
    for (const block of blocks.slice(0, MAX_EVALUATION_ITEMS)) {
      const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
      let name = text(lines[0]
        ?.replace(/^###\s*/, "")
        .replace(/^评价项\s*\d*\s*[：:]\s*/i, "")
        .replace(/^[-*]\s*/, "")
        .replace(/^\*\*(.*?)\*\*$/, "$1"), 256);
      let score = 0;
      let description = "";
      let requireDetail = "";
      for (const line of lines) {
        const scoreMatch = line.match(/(?:满分值|分值|分数|score)\s*[：:]?\s*(\d+)/i);
        const descMatch = line.match(/(?:评价描述|描述)\s*[：:]?\s*(.+)$/i);
        const detailMatch = line.match(/(?:详细要求|要求)\s*[：:]?\s*(.+)$/i);
        if (scoreMatch) score = parseNumber(scoreMatch[1], 0, 0, 100);
        if (descMatch) description = text(descMatch[1], MAX_FIELD_BYTES);
        if (detailMatch) requireDetail = text(detailMatch[1], MAX_FIELD_BYTES);
      }
      if (!name || /^(?:满分值|评价描述|详细要求|分值)\s*[：:]/i.test(name)) {
        const fallback = block.match(/(?:评价项|指标|维度)\s*[：:]\s*(.+)/i);
        name = text(fallback?.[1] || "未命名评价项", 256);
      }
      if (name || score > 0) items.push({ itemName: name || "未命名评价项", score, description, requireDetail });
    }
    return items;
  }

  function parseCardsMarkdown(markdown) {
    const source = String(markdown ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    if (!source) return { ok: false, error: "cards.md 内容为空" };
    if (byteLength(source) > MAX_CARDS_MARKDOWN_BYTES) return { ok: false, error: "cards.md 超过 2 MiB" };
    const pluginCards = parsePluginCardSections(source);
    const cards = pluginCards.length ? pluginCards : parseWorkbenchCardSections(source);
    if (!cards.length) return { ok: false, error: "未识别到可注入的卡片（需要卡片 A 或工作台 cards.md 格式）" };
    const taskName = text((source.match(/^>\s*任务名称\s*[：:]\s*(.+)$/im) || [])[1] || readHeadingValue(source, ["总任务名称"]), 256);
    const taskDescription = text((source.match(/^>\s*任务描述\s*[：:]\s*(.+)$/im) || [])[1] || readHeadingValue(source, ["总任务描述", "任务描述"]), MAX_FIELD_BYTES);
    const cardsA = cards.filter((card) => card.cardType === "A").sort((a, b) => a.stageNum - b.stageNum || a.id.localeCompare(b.id));
    const cardsB = cards.filter((card) => card.cardType === "B");
    return {
      ok: true,
      cards,
      cardsA,
      cardsB,
      taskName,
      taskDescription,
      evaluationItems: parseEvaluationItems(source)
    };
  }

  function findArray(value) {
    if (Array.isArray(value)) return value;
    const object = asObject(value);
    if (!object) return [];
    for (const key of ["data", "list", "scriptStepList", "steps", "result"]) {
      const nested = findArray(object[key]);
      if (nested.length) return nested;
    }
    return [];
  }

  function stepDetailOf(step) {
    return asObject(step?.stepDetailDTO) || asObject(step?.detail) || step || {};
  }

  function stepIdOf(step) {
    const detail = stepDetailOf(step);
    return identifier(step?.stepId || step?.id || step?.scriptStepId || detail.stepId);
  }

  function stepTypeOf(step) {
    const detail = stepDetailOf(step);
    return text(step?.type || step?.nodeType || step?.stepType || detail.nodeType || detail.stepType, 64);
  }

  function extractTrainingSteps(data) {
    return findArray(data).map((step) => ({
      id: stepIdOf(step),
      type: stepTypeOf(step),
      name: text(stepDetailOf(step).stepName || step.stepName || step.name, 256),
      raw: step
    })).filter((step) => step.id);
  }

  function findStartEndNodes(data) {
    const steps = extractTrainingSteps(data);
    return {
      steps,
      startNodeId: steps.find((step) => step.type === "SCRIPT_START")?.id || "",
      endNodeId: steps.find((step) => step.type === "SCRIPT_END")?.id || ""
    };
  }

  function normalizeCardConfig(raw = {}) {
    const source = asObject(raw) || {};
    return {
      modelId: identifier(source.modelId) || "Doubao-Seed-1.6",
      trainerName: text(source.trainerName, 120) || "agent",
      historyRecordNum: parseNumber(source.historyRecordNum, -1, -1, 100),
      interactiveRounds: parseNumber(source.interactiveRounds, 0, 0, 100)
    };
  }

  function buildCreateScriptStepBody(card, context, stepId, position, rawConfig = {}) {
    const config = normalizeCardConfig(rawConfig);
    const cleanPrompt = stripOuterHeading(card?.prompt || "");
    return {
      trainTaskId: identifier(context?.trainTaskId),
      stepId: identifier(stepId),
      courseId: identifier(context?.courseId),
      libraryFolderId: "",
      positionDTO: { x: Number(position?.x) || 570, y: Number(position?.y) || 100 },
      stepDetailDTO: {
        nodeType: "SCRIPT_NODE",
        stepName: text(card?.name || "未命名阶段", 256),
        description: text(card?.description || "", MAX_FIELD_BYTES),
        prologue: text(card?.opening || "", MAX_FIELD_BYTES),
        modelId: config.modelId,
        llmPrompt: text(cleanPrompt, MAX_FIELD_BYTES),
        knowledgeBaseSwitch: 0,
        searchEngineSwitch: 0,
        videoSwitch: 0,
        whiteBoardSwitch: 0,
        trainSubType: "ability",
        trainerName: config.trainerName,
        scriptStepCover: {},
        scriptStepResourceList: [],
        interactiveRounds: config.interactiveRounds > 0 ? config.interactiveRounds : (card?.rounds || 5),
        historyRecordNum: config.historyRecordNum
      }
    };
  }

  function buildCreateFlowBody(trainTaskId, startId, endId, flowId, flowCondition = "1", conditionText = "") {
    return {
      trainTaskId: identifier(trainTaskId),
      flowId: identifier(flowId),
      scriptStepStartId: identifier(startId),
      scriptStepEndId: identifier(endId),
      scriptStepStartHandle: `${identifier(startId)}-source-bottom`,
      scriptStepEndHandle: `${identifier(endId)}-target-top`,
      transitionPrompt: "",
      transitionHistoryNum: -1,
      flowSettingType: "quick",
      isDefault: 1,
      isError: false,
      flowCondition: text(flowCondition, 256) || "1",
      flowConfiguration: { relation: "and", conditions: [{ text: "条件组1", relation: "and", conditions: [{ text: text(conditionText, 256) }] }] }
    };
  }

  function buildEditFlowBody(trainTaskId, startId, endId, flowId, transitionPrompt, flowCondition = "1") {
    return {
      trainTaskId: identifier(trainTaskId),
      flowId: identifier(flowId),
      scriptStepStartId: identifier(startId),
      scriptStepEndId: identifier(endId),
      scriptStepStartHandle: `${identifier(startId)}-source-bottom`,
      scriptStepEndHandle: `${identifier(endId)}-target-top`,
      transitionPrompt: text(transitionPrompt || "", MAX_FIELD_BYTES),
      transitionHistoryNum: -1,
      flowSettingType: "quick",
      isDefault: 1,
      isError: false,
      flowCondition: text(flowCondition, 256) || "1",
      flowConfiguration: { relation: "and", conditions: [{ text: "条件组1", relation: "and", conditions: [{ text: text(flowCondition, 256) }] }] }
    };
  }

  function buildEditConfigurationBody(context, taskName, taskDescription) {
    return {
      trainTaskId: identifier(context?.trainTaskId),
      taskName: text(taskName || "训练任务", 256),
      description: text(taskDescription || "", MAX_FIELD_BYTES),
      trainTime: -1
    };
  }

  function buildScoreItemBody(context, item) {
    return {
      trainTaskId: identifier(context?.trainTaskId),
      itemName: text(item?.itemName || item?.item_name || "未命名评价项", 256),
      score: parseNumber(item?.score, 0, 0, 100),
      description: text(item?.description, MAX_FIELD_BYTES),
      requireDetail: text(item?.requireDetail || item?.require_detail, MAX_FIELD_BYTES)
    };
  }

  function mergeEvaluationItems(primary, markdownItems) {
    const output = [];
    const seen = new Set();
    for (const item of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(markdownItems) ? markdownItems : [])]) {
      const normalized = {
        itemName: text(item?.itemName || item?.item_name, 256),
        score: parseNumber(item?.score, 0, 0, 100),
        description: text(item?.description, MAX_FIELD_BYTES),
        requireDetail: text(item?.requireDetail || item?.require_detail, MAX_FIELD_BYTES)
      };
      const key = normalized.itemName.toLocaleLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      output.push(normalized);
      if (output.length >= MAX_EVALUATION_ITEMS) break;
    }
    return output;
  }

  function normalizeInjectionInput(payload = {}) {
    const markdown = text(payload.cardsMarkdown, MAX_CARDS_MARKDOWN_BYTES);
    if (!markdown) return { ok: false, error: "缺少 cards.md 内容" };
    const parsed = parseCardsMarkdown(markdown);
    if (!parsed.ok) return parsed;
    if (!parsed.cardsA.length || parsed.cardsA.length > MAX_INJECT_CARDS) return { ok: false, error: `可注入卡片数量必须为 1-${MAX_INJECT_CARDS}` };
    const evaluationItems = mergeEvaluationItems(payload.evaluationItems, parsed.evaluationItems);
    return {
      ok: true,
      markdown,
      parsed,
      taskName: text(payload.taskName || parsed.taskName || "训练任务", 256),
      taskDescription: text(payload.taskDescription || parsed.taskDescription, MAX_FIELD_BYTES),
      evaluationItems,
      cardConfig: normalizeCardConfig(payload.cardConfig)
    };
  }

  function buildInjectionPlan(input, context, currentSteps, idFactory = (() => `pw-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`)) {
    if (!input?.ok) return input || { ok: false, error: "注入输入无效" };
    const nodes = input.parsed.cardsA.map((card, index) => {
      const id = identifier(idFactory());
      return {
        id,
        card,
        body: buildCreateScriptStepBody(card, context, id, { x: 570, y: 100 + index * 200 }, input.cardConfig)
      };
    });
    if (nodes.some((node) => !node.id || !node.body.stepDetailDTO.llmPrompt)) return { ok: false, error: "存在缺少 ID 或提示词的卡片" };
    const startNodeId = currentSteps?.startNodeId || "";
    const endNodeId = currentSteps?.endNodeId || "";
    if (!startNodeId || !endNodeId) return { ok: false, error: "当前平台没有可识别的开始/结束节点" };

    const flows = [];
    const addFlow = (startId, endId, transitionPrompt = "", flowCondition = "1") => {
      const flowId = identifier(idFactory());
      flows.push({
        flowId,
        startId,
        endId,
        transitionPrompt: text(transitionPrompt, MAX_FIELD_BYTES),
        createBody: buildCreateFlowBody(context?.trainTaskId, startId, endId, flowId),
        flowCondition: text(flowCondition, 256) || "1",
        editBody: transitionPrompt
          ? buildEditFlowBody(context?.trainTaskId, startId, endId, flowId, transitionPrompt, flowCondition)
          : null
      });
    };
    addFlow(startNodeId, nodes[0].id);
    for (let index = 0; index < nodes.length - 1; index += 1) {
      const transitionCard = input.parsed.cardsB.find((card) => card.stageNum === nodes[index].card.stageNum);
      const transition = transitionCard?.transitionPrompt || "";
      const flowCondition = transition ? `卡片${nodes[index].card.stageNum}B` : "1";
      addFlow(nodes[index].id, nodes[index + 1].id, transition, flowCondition);
    }
    addFlow(nodes[nodes.length - 1].id, endNodeId);

    return {
      ok: true,
      taskName: input.taskName,
      taskDescription: input.taskDescription,
      evaluationItems: input.evaluationItems,
      configBody: buildEditConfigurationBody(context, input.taskName, input.taskDescription),
      nodes,
      flows,
      summary: {
        nodeCount: nodes.length,
        flowCount: flows.length,
        evaluationCount: input.evaluationItems.length,
        taskName: input.taskName
      }
    };
  }

  function extractImageReference(data) {
    const root = asObject(data);
    const candidate = asObject(root?.data) || root;
    return {
      fileId: identifier(candidate?.fileId || candidate?.fileID || candidate?.id),
      ossUrl: text(candidate?.ossUrl || candidate?.fileUrl || candidate?.url, 2048)
    };
  }

  function buildBackgroundEditBody(rawCard, image) {
    const object = asObject(rawCard) || {};
    const detail = asObject(object.stepDetailDTO) || asObject(object.detail) || object;
    if (!image?.fileId || !image?.ossUrl) return { ok: false, error: "图片接口未返回有效 fileId/ossUrl" };
    return {
      ok: true,
      body: {
        ...object,
        stepDetailDTO: {
          ...detail,
          scriptStepCover: { fileId: image.fileId, contentType: "image/png", fileUrl: image.ossUrl }
        }
      }
    };
  }

  return {
    MAX_CARDS_MARKDOWN_BYTES,
    MAX_INJECT_CARDS,
    MAX_EVALUATION_ITEMS,
    parseCardsMarkdown,
    parseEvaluationItems,
    extractTrainingSteps,
    findStartEndNodes,
    normalizeCardConfig,
    buildCreateScriptStepBody,
    buildCreateFlowBody,
    buildEditFlowBody,
    buildEditConfigurationBody,
    buildScoreItemBody,
    mergeEvaluationItems,
    normalizeInjectionInput,
    buildInjectionPlan,
    extractImageReference,
    buildBackgroundEditBody
  };
});
