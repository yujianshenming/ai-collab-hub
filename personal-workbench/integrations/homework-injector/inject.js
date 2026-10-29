#!/usr/bin/env node
// inject.js — 作业注入器 CLI（薄入口，核心逻辑在 core.js）
const path = require('path');
const { runInject, inferType } = require('./core');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { args[key] = true; }
      else if (args[key] !== undefined && args[key] !== true) { args[key] = [].concat(args[key], next); i++; }
      else { args[key] = next; i++; }
    }
  }
  return args;
}

function printUsage() {
  console.log(`作业注入器 (Homework Injector)
支持类型:
  paper   = 题卷（exam_paper）→ 批阅配置 · 逐项评分
  thesis  = 论文/报告（thesis_writing/essay_writing）→ 批阅配置 · 维度评分

用法:
  node inject.js --file <文档> [--file <答案>] --url <目标页URL> [选项]

必填:
  --file   源文档路径（txt/md/docx/pdf，可重复或逗号分隔，如题目+答案）
  --url    目标网页 URL（须含 agentId/libraryId/businessId/agentCode）

可选:
  --type     auto（默认，从 URL agentCode 推断）| paper | thesis
  --score-mode dimension（默认，论文/报告用）| gradient（梯度评分，与维度评分二选一）
  --mode     api（默认）| browser | llm-only
  --content-mode full|questions-only|document-rubric（默认 full；document-rubric 直接使用文档中的完整评分细则）
  --questions-only  questions-only 的快捷开关，可随时改回 --content-mode full
  --document-rubric  document-rubric 的快捷开关（不调用大模型）
  --direct   旧版直接解析兼容开关（paper 先识别完整评分细则，旧题目文档自动回退；thesis 保持旧行为）
  --model    LLM 模型（默认 gpt-5.6-luna；可选 deepseek-v4-flash-0731/claude-opus-4-6/claude-sonnet-5/gpt-5.6-sol/claude-sonnet-4-6/deepseek-v4-pro 等）
  --cookie   cookie 文件路径（默认 ../credentials/cookie.txt）
  --jwt      JWT 文件路径（默认 ../credentials/jwt.txt）
  --total    显式启用总分模式（默认 100；也可 --total 120）。大模型按题目难度分配，合计等于总分
  --score    手动模式：未标分项默认分值
  --scores   手动模式：自定义分值表 "2-1:10,2-2:15"
  --score-policy source|manual|total（默认 source：优先使用文档分值，未标分用 --score 或 10）
  --name-policy ordinal|type|heading（默认：文档直注模式用 heading 标题原文，其他模式用 ordinal 第N题；type：选择题1/简答题1/计算题1）
  --batch    paper 每批题数（默认小文档按题型；大文档/OCR 自动快速模式每批≤3）
  --llm-concurrency  大文档评分请求并发数（默认 2，范围 1-4）
  --rubric-timeout   单次评分请求超时毫秒数（默认大文档 45000）
  --fast-generation  false：关闭大文档快速模式（默认开启）
  --name     手动指定批阅名称
  --out      保存生成结果 JSON
  --keep-json 复用已有生成结果
  --no-ai-generate  浏览器模式不点击平台"AI生成"按钮（默认点击，自动生成批阅描述）
`);
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) { printUsage(); process.exit(0); }
  if (!args.file || !args.url) { printUsage(); process.exit(1); }

  const fileList = (Array.isArray(args.file) ? args.file : [args.file])
    .flatMap(s => String(s).split(/[,;，]/))
    .map(s => s.trim())
    .filter(Boolean);

  const params = {
    filePath: fileList[0],
    filePaths: fileList,
    url: args.url,
    type: args.type || 'auto',
    scoreMode: args['score-mode'],
    mode: args.mode || 'api',
    contentMode: args['content-mode']
      || ((args['document-rubric'] === true || args['document-rubric'] === 'true') ? 'document-rubric' : undefined)
      || ((args['questions-only'] === true || args['questions-only'] === 'true') ? 'questions-only' : undefined),
    model: args.model,
    direct: !!args.direct,
    cookieFile: args.cookie,
    jwtFile: args.jwt,
    scorePolicy: args['score-policy'] || (Object.prototype.hasOwnProperty.call(args, 'total') ? 'total' : (args.score || args.scores ? 'manual' : 'source')),
    namePolicy: args['name-policy'],
    totalScore: Object.prototype.hasOwnProperty.call(args, 'total')
      ? (args.total === true ? 100 : Number(args.total))
      : undefined,
    score: args.score != null ? Number(args.score) : undefined,
    scores: args.scores,
    batch: args.batch ? Number(args.batch) : undefined,
    llmConcurrency: args['llm-concurrency'] ? Number(args['llm-concurrency']) : undefined,
    rubricTimeoutMs: args['rubric-timeout'] ? Number(args['rubric-timeout']) : undefined,
    fastGeneration: args['fast-generation'] === 'false' ? false : undefined,
    name: args.name,
    out: args.out,
    keepJson: args['keep-json'],
    aiGenerate: args['ai-generate'] !== 'false' && args['no-ai-generate'] ? false : true,
    aiDesc: !args['no-ai-desc'],
    attachFile: args.attach,
    actions: args.actions ? args.actions.split(',').map(s => s.trim()).filter(Boolean) : [],
    dryRun: !!args['dry-run'],
    term: args.term ? Number(args.term) : undefined
  };
  // --no-ai-generate 开关
  if (args['no-ai-generate']) params.aiGenerate = false;

  await runInject(params);
})().catch(e => {
  console.error('❌ 失败:', e.message);
  process.exit(1);
});
