// D5 结构校验：验证 Agent 生成的架构图产物是 Mermaid 流程图且覆盖关键边界模块。
// 由 Agent 经 execute_command（逐次审批）在工作区内运行；也可作为回归脚本独立执行。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_TARGET = path.join("artifacts", "agent-architecture", "personal-workbench-architecture.mmd");
// 关键边界标识：主进程、预加载、渲染层、Agent 运行器、审批与子代理必须出现在图中。
const REQUIRED_TOKENS = ["main", "preload", "renderer", "agent-runtime", "approval", "subagent"];
const MIN_NODES = 6;
const MIN_EDGES = 5;

function collectNodeIds(text) {
  const ids = new Set();
  // 节点声明：形如 id[标签] / id(标签) / id{标签} / id((标签))
  for (const match of text.matchAll(/(^|[\s>|-])([A-Za-z_][\w]*)\s*(?:\[|\(|\{)/g)) {
    ids.add(match[2]);
  }
  // 纯箭头两端的裸节点 id 也计入
  for (const match of text.matchAll(/([A-Za-z_][\w]*)\s*(?:-{2,}>|-{2,}|={2,}>|-\.->)\s*\|?[^|]*\|?\s*([A-Za-z_][\w]*)/g)) {
    ids.add(match[1]);
    ids.add(match[2]);
  }
  for (const keyword of ["flowchart", "graph", "subgraph", "end", "classDef", "class", "style", "linkStyle", "direction"]) {
    ids.delete(keyword);
  }
  return ids;
}

function countEdges(text) {
  return [...text.matchAll(/-{2,}>|-{2,}\|[^|]*\||={2,}>|-\.->|-{3,}(?![>-])/g)].length;
}

function validate(target) {
  const problems = [];
  if (!fs.existsSync(target)) return { ok: false, problems: [`产物不存在：${target}`] };
  const raw = fs.readFileSync(target, "utf8");
  if (!raw.trim()) problems.push("产物为空文件");
  if (!/^\s*(flowchart|graph)\b/m.test(raw)) problems.push("缺少 flowchart 或 graph 声明");

  const nodeIds = collectNodeIds(raw);
  if (nodeIds.size < MIN_NODES) problems.push(`节点数不足：${nodeIds.size} < ${MIN_NODES}`);
  const edges = countEdges(raw);
  if (edges < MIN_EDGES) problems.push(`边数不足：${edges} < ${MIN_EDGES}`);

  const lowered = raw.toLowerCase();
  const missing = REQUIRED_TOKENS.filter((token) => !lowered.includes(token.toLowerCase()));
  if (missing.length) problems.push(`缺少关键模块标识：${missing.join(", ")}`);

  return { ok: problems.length === 0, problems, nodes: nodeIds.size, edges, bytes: raw.length };
}

const target = path.resolve(process.argv[2] || DEFAULT_TARGET);
const result = validate(target);
if (result.ok) {
  console.log(`ARCHITECTURE_MMD_OK nodes=${result.nodes} edges=${result.edges} bytes=${result.bytes}`);
  process.exit(0);
}
console.error("ARCHITECTURE_MMD_FAILED");
for (const problem of result.problems) console.error(`- ${problem}`);
process.exit(1);
