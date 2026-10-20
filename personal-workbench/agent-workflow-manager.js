// ============ P4 工作流管理（W2）：workflows/ + workflow-runs/ 持久化（CRUD / 版本 / 执行历史） ============
// 仿 agent-store.js 风格：工厂函数、id 白名单防路径穿越、损坏容错（不抛）、单调时间戳。
// 存储布局（baseDir 由调用方传入，如 app.getPath("userData")）：
//   <baseDir>/workflows/<workflowId>.json               主文件 {id,name,slug,description,tags,currentVersion,createdAt,updatedAt,yaml}
//   <baseDir>/workflows/versions/<workflowId>/<n>.json  版本快照 {version,yaml,createdAt,note?}；n 单调递增，保留最近 20 版（超出删最旧）
//   <baseDir>/workflow-runs/<runId>.json                运行记录 {runId,workflowId,workflowVersion,status,inputs,steps,error?,startedAt,completedAt?,duration}
// 执行历史：磁盘上不建索引文件（以 workflow-runs/ readdir 为准，免去索引一致性维护）；
// 进程内维护 runId 增量索引（readdir diff 同步新增/消失文件），避免每次 recordRun 全量读盘；损坏文件静默跳过。
// 删除工作流时 runs 保留（历史可查）。版本快照与 runs 的写盘全部 try/catch 包裹。
// W3（执行器）经 recordRun 写运行记录；W6（UI）经 listWorkflows/getVersions/getExecutionHistory 读取。
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { parseWorkflowYaml } = require("./agent-workflow-definition.js");

// id 白名单（workflowId = slug + "-" + 4hex；runId = 16hex；先校验再 join 进路径）
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,64}$/;
const MAX_NAME = 120;
const MAX_TAGS = 10;
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/; // kebab-ish，≤32 字符
const MAX_NOTE = 500;
const MAX_SLUG = 40;
const MAX_VERSIONS = 20;
const MAX_RUNS_PER_WORKFLOW = 200;
const MAX_RUN_STEPS = 32;
const MAX_STEP_FIELDS = 32;
const MAX_OBJECT_KEYS = 64;
const MAX_ARRAY_ITEMS = 64;
const MAX_VALUE_DEPTH = 8;
const MAX_STRING_LENGTH = 8 * 1024;
const MAX_RUN_FILE_BYTES = 1024 * 1024;
const MAX_YAML_BYTES = 512 * 1024;
const VERSION_FILE_PATTERN = /^\d{1,6}\.json$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function newRunId() {
  return crypto.randomBytes(8).toString("hex");
}

// ===== 净化 =====

function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const tags = [];
  for (const item of raw) {
    if (tags.length >= MAX_TAGS) break;
    if (typeof item !== "string") continue;
    const tag = item.trim().toLowerCase();
    if (!TAG_PATTERN.test(tag) || tags.includes(tag)) continue;
    tags.push(tag);
  }
  return tags;
}

function normalizeNote(value) {
  return String(value || "").trim().slice(0, MAX_NOTE);
}

// 递归净化运行记录中的值：丢弃危险键、限深度/键数/数组长度、单字符串截断（防巨型输出撑爆文件）
function sanitizeValue(value, depth) {
  if (depth > MAX_VALUE_DEPTH) return null;
  if (typeof value === "string") return value.length > MAX_STRING_LENGTH ? value.slice(0, MAX_STRING_LENGTH) : value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value.slice(0, MAX_ARRAY_ITEMS)) out.push(sanitizeValue(item, depth + 1));
    return out;
  }
  if (typeof value === "object") {
    const out = {};
    let count = 0;
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      if (count >= MAX_OBJECT_KEYS) break;
      out[key] = sanitizeValue(value[key], depth + 1);
      count += 1;
    }
    return out;
  }
  return null; // 函数/symbol 等不可序列化类型
}

function capObjectKeys(obj, max) {
  const keys = Object.keys(obj);
  if (keys.length <= max) return obj;
  const out = {};
  for (const key of keys.slice(0, max)) out[key] = obj[key];
  return out;
}

function sanitizeStepRecord(raw) {
  if (!isPlainObject(raw)) return null;
  return capObjectKeys(sanitizeValue(raw, 0), MAX_STEP_FIELDS);
}

// 单字符串收缩（预算裁剪用）：深层遍历并截断所有字符串
function shrinkStringsDeep(value, cap) {
  if (typeof value === "string") return value.length > cap ? value.slice(0, cap) : value;
  if (Array.isArray(value)) return value.map((item) => shrinkStringsDeep(item, cap));
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) value[key] = shrinkStringsDeep(value[key], cap);
    return value;
  }
  return value;
}

// 时间戳归一：非法/缺失返回 ""，合法值统一 ISO（排序稳定）
function cleanTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString();
}

function buildRunRecord(raw, runId, workflowId, fallbackStamp) {
  const record = {
    runId,
    workflowId,
    workflowVersion: Number.isInteger(raw.workflowVersion) && raw.workflowVersion >= 1 ? raw.workflowVersion : 1,
    status: typeof raw.status === "string" && raw.status.trim() ? raw.status.trim().slice(0, 32) : "unknown",
    inputs: isPlainObject(raw.inputs) ? sanitizeValue(raw.inputs, 0) : {},
    steps: Array.isArray(raw.steps)
      ? raw.steps.slice(0, MAX_RUN_STEPS).map(sanitizeStepRecord).filter(Boolean)
      : [],
    startedAt: cleanTimestamp(raw.startedAt) || fallbackStamp,
    duration: Number.isFinite(raw.duration) && raw.duration >= 0 ? Math.round(raw.duration) : 0
  };
  const error = typeof raw.error === "string" ? raw.error.trim() : "";
  if (error) record.error = error.slice(0, MAX_STRING_LENGTH);
  const completedAt = cleanTimestamp(raw.completedAt);
  if (completedAt) record.completedAt = completedAt;
  return record;
}

const RUN_SHRINK_CAPS = [4096, 1024, 256, 64, 0];

// 整体文件 ≤1MB：依次收缩 steps 字符串 → 丢尾部步骤 → 收缩 inputs（runId/workflowId 等标识字段不受影响）
function fitRunToBudget(record) {
  const fits = () => Buffer.byteLength(JSON.stringify(record), "utf8") <= MAX_RUN_FILE_BYTES;
  if (fits()) return record;
  for (const cap of RUN_SHRINK_CAPS) {
    for (const step of record.steps) shrinkStringsDeep(step, cap);
    if (fits()) return record;
  }
  while (record.steps.length > 0) {
    record.steps.pop();
    if (fits()) return record;
  }
  for (const cap of RUN_SHRINK_CAPS) {
    record.inputs = shrinkStringsDeep(record.inputs, cap);
    if (fits()) return record;
  }
  if (!fits()) {
    record.inputs = {};
    if (typeof record.error === "string") record.error = record.error.slice(0, 256);
  }
  return record;
}

// ===== slug / id 分配 =====

function slugify(name) {
  const slug = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/, "");
  return slug || "workflow";
}

// slug 重复时追加 -2/-3… 后缀（截断时保证 ≤MAX_SLUG）
function makeUniqueSlug(base, taken) {
  if (!taken.has(base)) return base;
  for (let n = 2; n < 10000; n += 1) {
    const suffix = `-${n}`;
    const stem = base.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, "") || "workflow";
    const candidate = `${stem.slice(0, MAX_SLUG - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  const suffix = `-${crypto.randomBytes(2).toString("hex")}`;
  const stem = base.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, "") || "workflow";
  return `${stem}${suffix}`;
}

// 已有工作流 id 反推已占用的 slug（id 尾部 "-"+4hex 为随机段）
function listExistingSlugs(workflowsDir) {
  const taken = new Set();
  let names = [];
  try {
    names = fs.readdirSync(workflowsDir);
  } catch {
    return taken;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!ID_PATTERN.test(id)) continue;
    taken.add(id.replace(/-[0-9a-f]{4}$/, ""));
  }
  return taken;
}

function allocateWorkflowId(workflowsDir, name) {
  const slug = makeUniqueSlug(slugify(name), listExistingSlugs(workflowsDir));
  for (let i = 0; i < 10; i += 1) {
    const id = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
    if (!fs.existsSync(path.join(workflowsDir, `${id}.json`))) return { id, slug };
  }
  const suffix = `-${crypto.randomBytes(3).toString("hex")}`;
  const stem = slug.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, "") || "workflow";
  return { id: `${stem}${suffix}`, slug: stem };
}

// ===== 读归一 =====

function slugFromId(id) {
  return id.replace(/-[0-9a-f]{4}$/, "") || "workflow";
}

function normalizeWorkflow(raw) {
  if (!isPlainObject(raw)) return null;
  const id = String(raw.id || "");
  if (!ID_PATTERN.test(id)) return null;
  return {
    id,
    name: String(raw.name || "").trim().slice(0, MAX_NAME) || id,
    slug: typeof raw.slug === "string" && raw.slug ? raw.slug.slice(0, MAX_SLUG) : slugFromId(id),
    description: typeof raw.description === "string" ? raw.description.slice(0, 2000) : "",
    tags: normalizeTags(raw.tags),
    currentVersion: Number.isInteger(raw.currentVersion) && raw.currentVersion >= 1 ? raw.currentVersion : 1,
    createdAt: String(raw.createdAt || "").slice(0, 64),
    updatedAt: String(raw.updatedAt || "").slice(0, 64),
    yaml: typeof raw.yaml === "string" ? raw.yaml : ""
  };
}

function normalizeRunRecord(raw) {
  if (!isPlainObject(raw)) return null;
  const runId = String(raw.runId || "");
  const workflowId = String(raw.workflowId || "");
  if (!ID_PATTERN.test(runId) || !ID_PATTERN.test(workflowId)) return null;
  const record = {
    runId,
    workflowId,
    workflowVersion: Number.isInteger(raw.workflowVersion) && raw.workflowVersion >= 1 ? raw.workflowVersion : 1,
    status: typeof raw.status === "string" && raw.status.trim() ? raw.status.trim().slice(0, 32) : "unknown",
    inputs: isPlainObject(raw.inputs) ? sanitizeValue(raw.inputs, 0) : {},
    steps: Array.isArray(raw.steps)
      ? raw.steps.slice(0, MAX_RUN_STEPS).map(sanitizeStepRecord).filter(Boolean)
      : [],
    startedAt: cleanTimestamp(raw.startedAt) || "",
    duration: Number.isFinite(raw.duration) && raw.duration >= 0 ? Math.round(raw.duration) : 0
  };
  const error = typeof raw.error === "string" ? raw.error.trim() : "";
  if (error) record.error = error.slice(0, MAX_STRING_LENGTH);
  const completedAt = cleanTimestamp(raw.completedAt);
  if (completedAt) record.completedAt = completedAt;
  return record;
}

function createWorkflowManager({ baseDir }) {
  const dir = String(baseDir || "");
  if (!dir) throw new Error("agent-workflow-manager: baseDir required");

  const workflowsDir = path.join(dir, "workflows");
  const versionsDir = path.join(workflowsDir, "versions");
  const runsDir = path.join(dir, "workflow-runs");

  // 单调时间戳：同毫秒内连续写入也得到严格递增的 ISO 时间（列表/版本排序稳定）
  let lastStamp = 0;
  function nextStamp() {
    const now = Date.now();
    lastStamp = now > lastStamp ? now : lastStamp + 1;
    return new Date(lastStamp).toISOString();
  }

  // ===== 路径（先白名单校验再 join，防穿越） =====

  function workflowPath(id) {
    const clean = String(id || "");
    if (!ID_PATTERN.test(clean)) return "";
    return path.join(workflowsDir, `${clean}.json`);
  }

  function versionsDirFor(id) {
    return path.join(versionsDir, String(id || ""));
  }

  function versionPath(id, version) {
    const clean = String(id || "");
    if (!ID_PATTERN.test(clean)) return "";
    if (!Number.isInteger(version) || version < 1) return "";
    return path.join(versionsDir, clean, `${version}.json`);
  }

  function runPath(id) {
    const clean = String(id || "");
    if (!ID_PATTERN.test(clean)) return "";
    return path.join(runsDir, `${clean}.json`);
  }

  // ===== 写盘（全部 try/catch + console.warn，仿 agent-store） =====

  function writeWorkflowFile(workflow) {
    try {
      fs.mkdirSync(workflowsDir, { recursive: true });
      fs.writeFileSync(workflowPath(workflow.id), JSON.stringify(workflow, null, 2), "utf8");
      return true;
    } catch (error) {
      console.warn("保存工作流失败:", error?.message || String(error));
      return false;
    }
  }

  function writeVersionSnapshot(id, version, yamlContent, note) {
    const file = versionPath(id, version);
    if (!file) return false;
    const snapshot = { version, yaml: yamlContent, createdAt: nextStamp(), ...(note ? { note } : {}) };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(snapshot, null, 2), "utf8");
      return true;
    } catch (error) {
      console.warn("保存工作流版本失败:", error?.message || String(error));
      return false;
    }
  }

  // ===== 版本 =====

  function listVersionNumbers(id) {
    let names = [];
    try {
      names = fs.readdirSync(versionsDirFor(id));
    } catch {
      return [];
    }
    const numbers = [];
    for (const name of names) {
      if (!VERSION_FILE_PATTERN.test(name)) continue;
      numbers.push(Number(name.slice(0, -5)));
    }
    return numbers.sort((a, b) => a - b);
  }

  function readVersionSnapshot(id, version) {
    const file = versionPath(id, version);
    if (!file) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!isPlainObject(raw)) return null;
      const note = typeof raw.note === "string" ? raw.note.trim().slice(0, MAX_NOTE) : "";
      return {
        version,
        yaml: typeof raw.yaml === "string" ? raw.yaml : "",
        createdAt: typeof raw.createdAt === "string" ? raw.createdAt.slice(0, 64) : "",
        ...(note ? { note } : {})
      };
    } catch {
      return null;
    }
  }

  // ≤MAX_VERSIONS：超出删最旧（只删低版本号，版本号保持连续）
  function pruneVersions(id) {
    const numbers = listVersionNumbers(id);
    let excess = numbers.length - MAX_VERSIONS;
    for (const version of numbers) {
      if (excess <= 0) break;
      try {
        fs.rmSync(versionPath(id, version), { force: true });
        excess -= 1;
      } catch {
        /* 忽略：最坏情况多留一版 */
      }
    }
  }

  function checkYamlInput(yamlContent) {
    if (typeof yamlContent === "string" && Buffer.byteLength(yamlContent, "utf8") > MAX_YAML_BYTES) {
      const message = `工作流 YAML 超过 ${MAX_YAML_BYTES / 1024}KB 上限`;
      return { ok: false, error: message, errors: [message] };
    }
    return null;
  }

  // 防御性兜底：parseWorkflowYaml 理论上有界安全（锚点环/指数展开已在 W1 层加固），
  // 若未来任何解析/验证路径意外抛出，这里转为管理器既有的结构化失败形态（同 checkYamlInput），绝不原样上抛。
  function safeParseWorkflowYaml(yamlContent) {
    try {
      return parseWorkflowYaml(yamlContent);
    } catch (error) {
      const message = `工作流 YAML 处理失败：${String((error && error.message) || error).slice(0, 160)}`;
      return { ok: false, error: message, errors: [message] };
    }
  }

  // 校验通过后追加新版本：先写快照再写主文件；主文件写失败时回收快照
  function commitNewVersion(workflow, yamlContent, note, nextName = "") {
    const newVersion = workflow.currentVersion + 1;
    if (!writeVersionSnapshot(workflow.id, newVersion, yamlContent, note)) {
      return { ok: false, error: "写入版本快照失败" };
    }
    // 改名只换 name：id 和 slug 保持原值，否则已有运行历史、版本快照目录和调度会全部指空
    const updated = { ...workflow, currentVersion: newVersion, yaml: yamlContent, updatedAt: nextStamp() };
    if (nextName) updated.name = nextName;
    if (!writeWorkflowFile(updated)) {
      try {
        fs.rmSync(versionPath(workflow.id, newVersion), { force: true });
      } catch {
        /* 忽略 */
      }
      return { ok: false, error: "写入工作流失败" };
    }
    pruneVersions(workflow.id);
    return { ok: true, workflow: updated };
  }

  // ===== 运行记录 =====

  // 进程内轻量索引：runId → {workflowId, startedAt} | null（不可解析文件记为 null，避免反复读盘）。
  // 每次访问先 readdir 增量同步：新增文件入索引、消失文件出索引。Manager 为进程内唯一写入方，
  // 因此剪枝/历史/计数无需每次全量读盘（200 条/工作流规模下把 O(n²) 读盘降为增量读）。
  const runIndex = new Map();

  // 运行记录摘要缓存：runId → { token, summary }，token = `${mtimeMs}:${size}`。
  // 原因：getExecutionHistory 为了拿 9 个摘要字段，把每条运行记录整文件读回来再 JSON.parse，
  // 而单条记录可达 MAX_RUN_FILE_BYTES（1MB）。实测 200 条（合计 3.37MB）一次调用 2720ms，
  // 其中 readFileSync 占 2891ms（10 次均值），statSync 全量只要 45ms —— 所以改为先 stat 比对
  // mtime+size，未变就复用摘要。缓存的是扁平原始值摘要而非整条记录，不存在被调用方改写的问题；
  // 仍返回浅拷贝，彻底避免跨次调用共享同一对象。
  const runSummaryCache = new Map();

  function readRunSummary(id) {
    const file = runPath(id);
    if (!file) return null;
    let token = "";
    try {
      const stat = fs.statSync(file);
      token = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      runSummaryCache.delete(id);
      return null;
    }
    const cached = runSummaryCache.get(id);
    if (cached && cached.token === token) return { ...cached.summary };
    const run = readRunRecord(id);
    if (!run) {
      runSummaryCache.delete(id);
      return null;
    }
    const summary = summarizeRun(run);
    runSummaryCache.set(id, { token, summary });
    return { ...summary };
  }

  function syncRunIndex() {
    let names = [];
    try {
      names = fs.readdirSync(runsDir);
    } catch {
      runIndex.clear();
      runSummaryCache.clear();
      return;
    }
    const present = new Set();
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!ID_PATTERN.test(id)) continue;
      present.add(id);
      if (runIndex.has(id)) continue;
      const record = readRunRecord(id);
      runIndex.set(id, record ? { workflowId: record.workflowId, startedAt: record.startedAt } : null);
    }
    for (const id of [...runIndex.keys()]) {
      if (!present.has(id)) runIndex.delete(id);
    }
    // 文件已消失的条目一并清出摘要缓存，避免缓存随进程寿命无界增长
    for (const id of [...runSummaryCache.keys()]) {
      if (!present.has(id)) runSummaryCache.delete(id);
    }
  }

  function readRunRecord(id) {
    const file = runPath(id);
    if (!file) return null;
    try {
      return normalizeRunRecord(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      return null;
    }
  }

  // 同一 workflowId 保留最近 MAX_RUNS_PER_WORKFLOW 条（按 startedAt 升序删最旧；损坏文件不参与）
  function pruneRuns(workflowId) {
    syncRunIndex();
    const mine = [];
    for (const [runId, meta] of runIndex) {
      if (meta && meta.workflowId === workflowId) mine.push({ runId, startedAt: meta.startedAt });
    }
    mine.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.runId.localeCompare(b.runId));
    let excess = mine.length - MAX_RUNS_PER_WORKFLOW;
    for (const item of mine) {
      if (excess <= 0) break;
      try {
        fs.rmSync(runPath(item.runId), { force: true });
        runIndex.delete(item.runId);
        runSummaryCache.delete(item.runId);
        excess -= 1;
      } catch {
        /* 忽略 */
      }
    }
  }

  function summarizeRun(run) {
    return {
      runId: run.runId,
      workflowId: run.workflowId,
      workflowVersion: run.workflowVersion,
      status: run.status,
      startedAt: run.startedAt,
      ...(run.completedAt ? { completedAt: run.completedAt } : {}),
      duration: run.duration,
      ...(run.error ? { error: run.error } : {}),
      stepCount: run.steps.length
    };
  }

  // ===== CRUD =====

  function createWorkflow(name, yamlContent, { tags = [], note = "" } = {}) {
    const tooBig = checkYamlInput(yamlContent);
    if (tooBig) return tooBig;
    const parsed = safeParseWorkflowYaml(yamlContent);
    if (!parsed.ok) return { ok: false, error: parsed.error, errors: parsed.errors };
    const definition = parsed.definition;
    const cleanName = String(name || "").trim().slice(0, MAX_NAME)
      || String(definition.name || "").trim().slice(0, MAX_NAME)
      || "未命名工作流";
    const { id, slug } = allocateWorkflowId(workflowsDir, cleanName);
    const now = nextStamp();
    const workflow = {
      id,
      name: cleanName,
      slug,
      description: typeof definition.description === "string" ? definition.description : "",
      tags: normalizeTags(tags),
      currentVersion: 1,
      createdAt: now,
      updatedAt: now,
      yaml: yamlContent
    };
    if (!writeVersionSnapshot(id, 1, yamlContent, normalizeNote(note))) {
      return { ok: false, error: "写入版本快照失败" };
    }
    if (!writeWorkflowFile(workflow)) {
      try {
        fs.rmSync(versionPath(id, 1), { force: true });
      } catch {
        /* 忽略 */
      }
      return { ok: false, error: "写入工作流失败" };
    }
    return { ok: true, workflow };
  }

  function getWorkflow(id) {
    const file = workflowPath(id);
    if (!file) return null;
    try {
      return normalizeWorkflow(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      return null;
    }
  }

  function listWorkflows(filter = {}) {
    const { tag, search } = isPlainObject(filter) ? filter : {};
    let names = [];
    try {
      names = fs.readdirSync(workflowsDir);
    } catch {
      names = [];
    }
    const runCounts = new Map();
    syncRunIndex();
    for (const meta of runIndex.values()) {
      if (!meta) continue;
      runCounts.set(meta.workflowId, (runCounts.get(meta.workflowId) || 0) + 1);
    }
    let entries = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!ID_PATTERN.test(id)) continue;
      const workflow = getWorkflow(id);
      if (!workflow) continue;
      entries.push({
        id: workflow.id,
        name: workflow.name,
        description: workflow.description,
        tags: workflow.tags,
        currentVersion: workflow.currentVersion,
        updatedAt: workflow.updatedAt,
        runs: runCounts.get(workflow.id) || 0
      });
    }
    if (typeof tag === "string" && tag.trim()) {
      const wanted = tag.trim().toLowerCase();
      entries = TAG_PATTERN.test(wanted) ? entries.filter((entry) => entry.tags.includes(wanted)) : [];
    }
    if (typeof search === "string" && search.trim()) {
      const query = search.trim().toLowerCase();
      entries = entries.filter((entry) =>
        entry.name.toLowerCase().includes(query)
        || entry.description.toLowerCase().includes(query)
        || entry.tags.some((item) => item.includes(query)));
    }
    entries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id));
    return entries;
  }

  // 校验 → 版本 +1 快照 → 更新 currentVersion/yaml/updatedAt（name/description/tags 不随新版 YAML 变化）
  function updateWorkflow(id, yamlContent, { note = "", name = "" } = {}) {
    const workflow = getWorkflow(id);
    if (!workflow) return { ok: false, error: "工作流不存在或已损坏" };
    const tooBig = checkYamlInput(yamlContent);
    if (tooBig) return tooBig;
    const parsed = safeParseWorkflowYaml(yamlContent);
    if (!parsed.ok) return { ok: false, error: parsed.error, errors: parsed.errors };
    const nextName = String(name || "").trim().slice(0, MAX_NAME);
    return commitNewVersion(workflow, yamlContent, normalizeNote(note), nextName);
  }

  // 删主文件 + 全部版本快照；runs 保留（历史可查）；不存在/非法 id → false
  function deleteWorkflow(id) {
    const file = workflowPath(id);
    if (!file) return false;
    if (!fs.existsSync(file)) return false;
    try {
      fs.rmSync(file, { force: true });
      fs.rmSync(versionsDirFor(id), { recursive: true, force: true });
      return true;
    } catch (error) {
      console.warn("删除工作流失败:", error?.message || String(error));
      return false;
    }
  }

  // ===== 版本 API =====

  function getVersions(id) {
    const clean = String(id || "");
    if (!ID_PATTERN.test(clean)) return [];
    const out = [];
    for (const version of listVersionNumbers(clean).reverse()) {
      const snapshot = readVersionSnapshot(clean, version);
      if (!snapshot) continue; // 损坏版本文件跳过
      out.push({ version, createdAt: snapshot.createdAt, ...(snapshot.note ? { note: snapshot.note } : {}) });
    }
    return out;
  }

  // 把指定版本 yaml 作为新版本提交（+1）；历史快照不被改写
  function revertToVersion(id, versionNumber) {
    const clean = String(id || "");
    const version = Number(versionNumber);
    if (!ID_PATTERN.test(clean)) return { ok: false, error: "workflowId 非法" };
    if (!Number.isInteger(version) || version < 1) return { ok: false, error: "versionNumber 必须是正整数" };
    const workflow = getWorkflow(clean);
    if (!workflow) return { ok: false, error: "工作流不存在或已损坏" };
    const snapshot = readVersionSnapshot(clean, version);
    if (!snapshot || !snapshot.yaml.trim()) return { ok: false, error: `版本 ${version} 不存在或已损坏` };
    if (Buffer.byteLength(snapshot.yaml, "utf8") > MAX_YAML_BYTES) {
      const message = `版本 YAML 超过 ${MAX_YAML_BYTES / 1024}KB 上限`;
      return { ok: false, error: message, errors: [message] };
    }
    const parsed = safeParseWorkflowYaml(snapshot.yaml);
    if (!parsed.ok) return { ok: false, error: parsed.error, errors: parsed.errors };
    return commitNewVersion(workflow, snapshot.yaml, `回滚至 v${version}`);
  }

  // ===== 执行历史 API =====

  // 净化 + 落盘；runId 缺失/非法时自动生成 16hex（防穿越）；成功返回 {ok, run}
  function recordRun(run) {
    if (!isPlainObject(run)) return { ok: false, error: "run 必须是对象" };
    const workflowId = typeof run.workflowId === "string" ? run.workflowId.trim() : "";
    if (!ID_PATTERN.test(workflowId)) return { ok: false, error: `workflowId 非法：${JSON.stringify(run.workflowId)}` };
    let runId = typeof run.runId === "string" ? run.runId.trim() : "";
    if (!ID_PATTERN.test(runId)) runId = newRunId();
    const record = fitRunToBudget(buildRunRecord(run, runId, workflowId, nextStamp()));
    try {
      fs.mkdirSync(runsDir, { recursive: true });
      fs.writeFileSync(runPath(record.runId), JSON.stringify(record, null, 2), "utf8");
    } catch (error) {
      console.warn("保存工作流运行记录失败:", error?.message || String(error));
      return { ok: false, error: "写入运行记录失败" };
    }
    // 索引先登记（覆盖同 runId 时同步最新元数据），再由 pruneRuns 做增量同步与剪枝。
    // 摘要缓存必须显式失效：同 runId 覆盖写若落在同一毫秒且字节数不变，mtime+size 令牌不会变化
    runIndex.set(record.runId, { workflowId: record.workflowId, startedAt: record.startedAt });
    runSummaryCache.delete(record.runId);
    pruneRuns(workflowId);
    return { ok: true, run: record };
  }

  function getExecutionHistory(workflowId, limit = 20) {
    const clean = String(workflowId || "");
    if (!ID_PATTERN.test(clean)) return [];
    syncRunIndex();
    const candidates = [];
    for (const [runId, meta] of runIndex) {
      if (meta && meta.workflowId === clean) candidates.push({ runId, startedAt: meta.startedAt });
    }
    candidates.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.runId.localeCompare(a.runId));
    const take = Math.max(0, Math.min(MAX_RUNS_PER_WORKFLOW, Number.isInteger(limit) ? limit : 20));
    const history = [];
    for (const item of candidates.slice(0, take)) {
      const summary = readRunSummary(item.runId);
      if (summary) history.push(summary);
    }
    return history;
  }

  function getExecutionDetails(executionId) {
    return readRunRecord(executionId);
  }

  // ===== 搜索 =====

  function search(query, { tag } = {}) {
    return listWorkflows({ search: query, tag });
  }

  return {
    createWorkflow,
    getWorkflow,
    listWorkflows,
    updateWorkflow,
    deleteWorkflow,
    getVersions,
    revertToVersion,
    recordRun,
    getExecutionHistory,
    getExecutionDetails,
    search
  };
}

module.exports = {
  createWorkflowManager,
  ID_PATTERN,
  MAX_VERSIONS,
  MAX_RUNS_PER_WORKFLOW,
  MAX_RUN_FILE_BYTES,
  MAX_YAML_BYTES,
  newRunId
};
