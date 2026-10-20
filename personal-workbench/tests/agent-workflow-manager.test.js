// P4-W2：工作流管理器契约测试（临时目录；CRUD / 版本快照与剪枝 / 执行历史 / 净化 / 防穿越 / 容错）
// 全部同步 fs + node:test；无网络/无 DOM/无 Electron。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  createWorkflowManager,
  MAX_VERSIONS,
  MAX_RUNS_PER_WORKFLOW,
  MAX_RUN_FILE_BYTES
} = require("../agent-workflow-manager.js");

function makeManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-workflow-manager-test-"));
  return { manager: createWorkflowManager({ baseDir: dir }), dir };
}

function wfYaml(name, description = "", stepId = "only") {
  return [
    `name: ${name}`,
    description ? `description: ${description}` : null,
    "steps:",
    `  - id: ${stepId}`,
    "    tool: git_status"
  ].filter(Boolean).join("\n");
}

test("createWorkflow：合法 YAML 落盘主文件 + versions/1.json，返回 id/currentVersion=1", () => {
  const { manager, dir } = makeManager();
  const yaml = wfYaml("Demo Flow", "演示工作流");
  const res = manager.createWorkflow("Demo Flow", yaml, { tags: ["ci", "nightly"], note: "initial" });
  assert.equal(res.ok, true, res.error);
  const wf = res.workflow;
  assert.match(wf.id, /^demo-flow-[0-9a-f]{4}$/);
  assert.equal(wf.slug, "demo-flow");
  assert.equal(wf.currentVersion, 1);
  assert.equal(wf.name, "Demo Flow");
  assert.equal(wf.description, "演示工作流");
  assert.deepEqual(wf.tags, ["ci", "nightly"]);
  assert.equal(wf.yaml, yaml);
  assert.equal(typeof wf.createdAt, "string");
  assert.equal(typeof wf.updatedAt, "string");
  // 主文件
  const main = JSON.parse(fs.readFileSync(path.join(dir, "workflows", `${wf.id}.json`), "utf8"));
  assert.equal(main.currentVersion, 1);
  assert.equal(main.yaml, yaml);
  // 首版快照
  const v1 = JSON.parse(fs.readFileSync(path.join(dir, "workflows", "versions", wf.id, "1.json"), "utf8"));
  assert.equal(v1.version, 1);
  assert.equal(v1.yaml, yaml);
  assert.equal(v1.note, "initial");
  // getWorkflow 回读一致
  assert.deepEqual(manager.getWorkflow(wf.id), wf);
});

test("createWorkflow：非法 YAML 一律拒绝且不落盘", () => {
  const { manager, dir } = makeManager();
  const cases = [
    ["name: [unclosed", /YAML 解析失败/],
    ["steps:\n  - id: a\n    tool: git_status", /name/],
    ["name: x", /steps/],
    ["name: x\nsteps:\n  - id: a\n    tool: rm_rf", /白名单/],
    ["name: x\nsteps:\n  - id: a\n    tool: git_status\n    depends_on: [ghost]", /不存在/]
  ];
  for (const [bad, pattern] of cases) {
    const res = manager.createWorkflow("Bad", bad);
    assert.equal(res.ok, false, String(bad));
    assert.match(res.error, pattern);
    assert.ok(Array.isArray(res.errors) && res.errors.length > 0);
  }
  // 超大 YAML（>512KB）
  const huge = wfYaml("huge", "x".repeat(600 * 1024));
  const res2 = manager.createWorkflow("Huge", huge);
  assert.equal(res2.ok, false);
  assert.match(res2.error, /上限/);
  // 全过程未落任何盘
  assert.equal(fs.existsSync(path.join(dir, "workflows")), false);
});

test("listWorkflows：字段 / 排序（最近更新在前）/ runs 计数", () => {
  const { manager } = makeManager();
  const a = manager.createWorkflow("Alpha Task", wfYaml("Alpha Task", "alpha desc"), { tags: ["tools"] }).workflow;
  const b = manager.createWorkflow("Beta Task", wfYaml("Beta Task", "beta desc")).workflow;
  manager.recordRun({ workflowId: a.id, status: "success", startedAt: "2026-03-01T10:00:00.000Z" });
  manager.recordRun({ workflowId: a.id, status: "failed", startedAt: "2026-03-01T10:00:01.000Z", error: "boom" });
  const list = manager.listWorkflows();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, b.id, "最近更新在前");
  const entryA = list.find((entry) => entry.id === a.id);
  assert.equal(entryA.name, "Alpha Task");
  assert.equal(entryA.description, "alpha desc");
  assert.deepEqual(entryA.tags, ["tools"]);
  assert.equal(entryA.currentVersion, 1);
  assert.equal(typeof entryA.updatedAt, "string");
  assert.equal(entryA.runs, 2);
  assert.equal(list.find((entry) => entry.id === b.id).runs, 0);
});

test("listWorkflows filter：tag 精确匹配 + search 子串（name/description/tags，大小写不敏感）", () => {
  const { manager } = makeManager();
  manager.createWorkflow("Nightly Build", wfYaml("Nightly Build", "每天晚上打包"), { tags: ["ci", "build"] });
  manager.createWorkflow("Docs Sync", wfYaml("Docs Sync", "同步文档"), { tags: ["docs"] });
  assert.equal(manager.listWorkflows({ tag: "ci" }).length, 1);
  assert.equal(manager.listWorkflows({ tag: "CI" }).length, 1, "tag 大小写不敏感");
  assert.equal(manager.listWorkflows({ tag: "nope" }).length, 0);
  assert.equal(manager.listWorkflows({ tag: "bad tag" }).length, 0, "非法 tag 匹配不到任何项");
  assert.equal(manager.listWorkflows({ search: "nightly" }).length, 1, "name 命中");
  assert.equal(manager.listWorkflows({ search: "打包" }).length, 1, "description 命中");
  assert.equal(manager.listWorkflows({ search: "BUILD" }).length, 1, "tags 命中且大小写不敏感");
  assert.equal(manager.listWorkflows({ search: "zzz" }).length, 0);
});

test("updateWorkflow：版本 +1 快照、主文件更新、updatedAt 单调、name/description 保持", () => {
  const { manager, dir } = makeManager();
  const yaml1 = wfYaml("Update Demo", "first");
  const yaml2 = wfYaml("Update Demo", "second");
  const a = manager.createWorkflow("Update Demo", yaml1).workflow;
  const res = manager.updateWorkflow(a.id, yaml2, { note: "第二次修改" });
  assert.equal(res.ok, true, res.error);
  const b = res.workflow;
  assert.equal(b.currentVersion, 2);
  assert.equal(b.yaml, yaml2);
  assert.ok(b.updatedAt > a.updatedAt, "updatedAt 严格递增");
  assert.equal(b.name, "Update Demo");
  assert.equal(b.description, "first", "主文件描述不随新版 YAML 变化（W2 约定）");
  assert.equal(manager.getWorkflow(a.id).yaml, yaml2);
  const versions = manager.getVersions(a.id);
  assert.deepEqual(versions.map((item) => item.version), [2, 1]);
  assert.equal(versions[0].note, "第二次修改");
  const v1 = JSON.parse(fs.readFileSync(path.join(dir, "workflows", "versions", a.id, "1.json"), "utf8"));
  assert.equal(v1.yaml, yaml1, "旧版本快照不被改动");
});

test("updateWorkflow：可以改名，id 与 slug 保持不变（历史与调度不断）", () => {
  const { manager } = makeManager();
  const a = manager.createWorkflow("旧名字", wfYaml("Rename Demo")).workflow;
  const res = manager.updateWorkflow(a.id, wfYaml("Rename Demo", "v2"), { name: "新名字" });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.workflow.name, "新名字");
  // id 变了会让已有运行历史、版本快照目录和调度全部指空，所以必须保持原值
  assert.equal(res.workflow.id, a.id, "改名不得改变 id");
  assert.equal(res.workflow.slug, a.slug, "改名不得改变 slug");
  assert.equal(manager.getWorkflow(a.id).name, "新名字", "改名必须落盘");
  assert.equal(manager.listWorkflows({ search: "新名字" }).length, 1, "改名后可被搜索命中");
});

test("updateWorkflow：不传 name 时名称保持不变；空白名被忽略", () => {
  const { manager } = makeManager();
  const a = manager.createWorkflow("保持原名", wfYaml("Keep Name")).workflow;
  const noName = manager.updateWorkflow(a.id, wfYaml("Keep Name", "v2"));
  assert.equal(noName.workflow.name, "保持原名", "不传 name 不应改名");
  const blank = manager.updateWorkflow(a.id, wfYaml("Keep Name", "v3"), { name: "   " });
  assert.equal(blank.workflow.name, "保持原名", "空白名应被忽略，不得把名字清空");
});

test("updateWorkflow：非法 YAML 拒绝且 currentVersion 不变；不存在的工作流报错", () => {
  const { manager } = makeManager();
  const a = manager.createWorkflow("Keep Demo", wfYaml("Keep Demo")).workflow;
  const bad = manager.updateWorkflow(a.id, "name: x"); // 缺 steps
  assert.equal(bad.ok, false);
  assert.match(bad.error, /steps/);
  assert.equal(manager.getWorkflow(a.id).currentVersion, 1);
  assert.equal(manager.getVersions(a.id).length, 1);
  const missing = manager.updateWorkflow("no-such-flow", wfYaml("x"));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /不存在|损坏/);
});

test("版本剪枝：第 21 版删最旧，保留 20 版且版本号连续", () => {
  const { manager, dir } = makeManager();
  const wf = manager.createWorkflow("Prune Demo", wfYaml("Prune Demo", "v1")).workflow; // v1
  for (let i = 2; i <= 21; i += 1) {
    const res = manager.updateWorkflow(wf.id, wfYaml("Prune Demo", `v${i}`));
    assert.equal(res.ok, true, res.error);
  }
  assert.equal(manager.getWorkflow(wf.id).currentVersion, 21);
  const versions = manager.getVersions(wf.id);
  assert.equal(versions.length, MAX_VERSIONS);
  assert.deepEqual(versions.map((item) => item.version), Array.from({ length: 20 }, (_, i) => 21 - i)); // [21..2]
  const dirPath = path.join(dir, "workflows", "versions", wf.id);
  assert.ok(!fs.existsSync(path.join(dirPath, "1.json")), "最旧版本 v1 已删");
  assert.ok(fs.existsSync(path.join(dirPath, "2.json")));
  assert.ok(fs.existsSync(path.join(dirPath, "21.json")));
  assert.equal(fs.readdirSync(dirPath).length, MAX_VERSIONS);
});

test("revertToVersion：把该版本 yaml 作为新版本提交（+1），旧历史不动", () => {
  const { manager, dir } = makeManager();
  const yamlV1 = wfYaml("Rev Demo", "v1");
  const a = manager.createWorkflow("Rev Demo", yamlV1).workflow;
  manager.updateWorkflow(a.id, wfYaml("Rev Demo", "v2"));
  const v1Path = path.join(dir, "workflows", "versions", a.id, "1.json");
  const v2Path = path.join(dir, "workflows", "versions", a.id, "2.json");
  const v1Before = fs.readFileSync(v1Path, "utf8");
  const v2Before = fs.readFileSync(v2Path, "utf8");
  const res = manager.revertToVersion(a.id, 1);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.workflow.currentVersion, 3);
  assert.equal(res.workflow.yaml, yamlV1);
  assert.equal(manager.getWorkflow(a.id).yaml, yamlV1);
  const versions = manager.getVersions(a.id);
  assert.deepEqual(versions.map((item) => item.version), [3, 2, 1]);
  assert.match(versions[0].note, /回滚/);
  assert.equal(fs.readFileSync(v1Path, "utf8"), v1Before, "v1 快照未被改写");
  assert.equal(fs.readFileSync(v2Path, "utf8"), v2Before, "v2 快照未被改写");
});

test("revertToVersion：版本不存在 / 损坏 / yaml 非法 / 入参非法 → {ok:false} 且状态不变", () => {
  const { manager, dir } = makeManager();
  const a = manager.createWorkflow("Rev Bad", wfYaml("Rev Bad", "v1")).workflow;
  manager.updateWorkflow(a.id, wfYaml("Rev Bad", "v2"));
  assert.equal(manager.revertToVersion(a.id, 99).ok, false);
  assert.equal(manager.revertToVersion(a.id, 0).ok, false);
  assert.equal(manager.revertToVersion(a.id, "abc").ok, false);
  assert.equal(manager.revertToVersion("../x", 1).ok, false);
  const v2Path = path.join(dir, "workflows", "versions", a.id, "2.json");
  fs.writeFileSync(v2Path, "{oops", "utf8"); // 坏 JSON
  const bad = manager.revertToVersion(a.id, 2);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /损坏|不存在/);
  fs.writeFileSync(v2Path, JSON.stringify({ version: 2, yaml: "name: only", createdAt: "2026-01-01T00:00:00.000Z" }), "utf8"); // 结构合法但 yaml 非法
  const bad2 = manager.revertToVersion(a.id, 2);
  assert.equal(bad2.ok, false);
  assert.match(bad2.error, /steps/);
  assert.equal(manager.getWorkflow(a.id).currentVersion, 2, "失败不改变 currentVersion");
});

test("deleteWorkflow：删主文件 + 全部版本；runs 保留可查；重复删除/非法 id → false", () => {
  const { manager, dir } = makeManager();
  const a = manager.createWorkflow("Del Demo", wfYaml("Del Demo")).workflow;
  manager.updateWorkflow(a.id, wfYaml("Del Demo", "v2"));
  manager.recordRun({ workflowId: a.id, status: "success", startedAt: "2026-02-01T00:00:00.000Z" });
  assert.equal(manager.deleteWorkflow(a.id), true);
  assert.equal(manager.getWorkflow(a.id), null);
  assert.equal(manager.getVersions(a.id).length, 0);
  assert.ok(!fs.existsSync(path.join(dir, "workflows", `${a.id}.json`)));
  assert.ok(!fs.existsSync(path.join(dir, "workflows", "versions", a.id)), "版本目录一并删除");
  assert.equal(manager.getExecutionHistory(a.id).length, 1, "runs 保留（历史可查）");
  assert.equal(manager.deleteWorkflow(a.id), false);
  assert.equal(manager.deleteWorkflow("../x"), false);
});

test("recordRun / getExecutionHistory / getExecutionDetails：落盘、降序、limit、详情、非法输入拒绝", () => {
  const { manager, dir } = makeManager();
  const a = manager.createWorkflow("Runs Demo", wfYaml("Runs Demo")).workflow;
  const r1 = manager.recordRun({
    runId: "0123456789abcdef",
    workflowId: a.id,
    workflowVersion: 1,
    status: "success",
    inputs: { branch: "main" },
    steps: [{ id: "only", status: "success", output: "done" }],
    startedAt: "2026-03-02T08:00:00.000Z",
    completedAt: "2026-03-02T08:00:03.000Z",
    duration: 3000
  });
  assert.equal(r1.ok, true, r1.error);
  assert.equal(r1.run.runId, "0123456789abcdef");
  manager.recordRun({ workflowId: a.id, status: "failed", startedAt: "2026-03-02T09:00:00.000Z", error: "boom" });
  manager.recordRun({ workflowId: a.id, status: "success", startedAt: "2026-03-02T07:00:00.000Z" });
  const history = manager.getExecutionHistory(a.id);
  assert.equal(history.length, 3);
  assert.deepEqual(
    history.map((item) => item.startedAt),
    ["2026-03-02T09:00:00.000Z", "2026-03-02T08:00:00.000Z", "2026-03-02T07:00:00.000Z"],
    "按 startedAt 降序"
  );
  assert.equal(history[0].error, "boom");
  assert.equal(history[1].duration, 3000);
  assert.equal(history[1].completedAt, "2026-03-02T08:00:03.000Z");
  assert.equal(history[1].stepCount, 1);
  assert.equal(manager.getExecutionHistory(a.id, 2).length, 2);
  assert.equal(manager.getExecutionHistory(a.id, 0).length, 0);
  assert.equal(manager.getExecutionHistory(a.id, "bad").length, 3, "非法 limit 回退默认 20");
  const details = manager.getExecutionDetails("0123456789abcdef");
  assert.equal(details.workflowId, a.id);
  assert.equal(details.workflowVersion, 1);
  assert.deepEqual(details.inputs, { branch: "main" });
  assert.equal(details.steps[0].output, "done");
  assert.equal(manager.getExecutionDetails("ffffffffffffffff"), null);
  assert.equal(manager.getExecutionDetails("../x"), null);
  // 非法输入拒绝
  assert.equal(manager.recordRun({ workflowId: "BAD!", status: "success" }).ok, false);
  assert.equal(manager.recordRun({ workflowId: "../x", status: "success" }).ok, false);
  assert.equal(manager.recordRun(null).ok, false);
  assert.deepEqual(manager.getExecutionHistory("../x"), []);
  // 损坏 run 文件：跳过 + 详情 null（不抛出）
  fs.writeFileSync(path.join(dir, "workflow-runs", "deadbeefdeadbeef.json"), "{oops", "utf8");
  assert.equal(manager.getExecutionHistory(a.id).length, 3);
  assert.equal(manager.getExecutionDetails("deadbeefdeadbeef"), null);
});

test("recordRun：缺省/非法 runId 自动生成 16hex，\"../evil\" 不发生路径穿越", () => {
  const { manager, dir } = makeManager();
  const noId = manager.recordRun({ workflowId: "ghost-0001", status: "success", startedAt: "2026-04-01T00:00:00.000Z" });
  assert.equal(noId.ok, true, noId.error);
  assert.match(noId.run.runId, /^[a-f0-9]{16}$/);
  const evil = manager.recordRun({ workflowId: "ghost-0001", runId: "../evil", status: "success" });
  assert.equal(evil.ok, true, evil.error);
  assert.match(evil.run.runId, /^[a-f0-9]{16}$/);
  assert.notEqual(evil.run.runId, "../evil");
  const badUpper = manager.recordRun({ workflowId: "ghost-0001", runId: "ABC_123", status: "success" });
  assert.match(badUpper.run.runId, /^[a-f0-9]{16}$/);
  const files = fs.readdirSync(path.join(dir, "workflow-runs")).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 3);
  assert.ok(!fs.existsSync(path.join(dir, "evil.json")), "未在工作流目录外写文件");
  assert.notEqual(manager.getExecutionDetails(evil.run.runId), null);
});

test("runs 剪枝：同一 workflow 超过 200 条删最旧", () => {
  const { manager, dir } = makeManager();
  const workflowId = "prune-0001";
  const ids = [];
  for (let i = 0; i <= MAX_RUNS_PER_WORKFLOW; i += 1) {
    const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i)).toISOString();
    const res = manager.recordRun({ workflowId, status: "success", startedAt });
    assert.equal(res.ok, true, res.error);
    if (i < 3) ids.push(res.run.runId);
  }
  const history = manager.getExecutionHistory(workflowId, 999);
  assert.equal(history.length, MAX_RUNS_PER_WORKFLOW);
  assert.equal(manager.getExecutionDetails(ids[0]), null, "最旧记录已删");
  assert.notEqual(manager.getExecutionDetails(ids[2]), null);
  const files = fs.readdirSync(path.join(dir, "workflow-runs")).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, MAX_RUNS_PER_WORKFLOW);
});

test("损坏容错：主文件坏 JSON → null/跳过；版本文件损坏跳过；版本目录缺失 → []", () => {
  const { manager, dir } = makeManager();
  const a = manager.createWorkflow("Corrupt A", wfYaml("Corrupt A")).workflow;
  const b = manager.createWorkflow("Corrupt B", wfYaml("Corrupt B")).workflow;
  manager.updateWorkflow(a.id, wfYaml("Corrupt A", "v2"));
  // 主文件损坏
  fs.writeFileSync(path.join(dir, "workflows", `${a.id}.json`), "{broken", "utf8");
  assert.equal(manager.getWorkflow(a.id), null);
  const list = manager.listWorkflows();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, b.id);
  assert.equal(manager.updateWorkflow(a.id, wfYaml("Corrupt A", "v3")).ok, false);
  // 版本文件损坏：getVersions 跳过该版本，其余保留
  fs.writeFileSync(path.join(dir, "workflows", "versions", a.id, "2.json"), "not json", "utf8");
  assert.deepEqual(manager.getVersions(a.id).map((item) => item.version), [1]);
  // 版本目录缺失：getVersions → []，后续 update 自动重建
  fs.rmSync(path.join(dir, "workflows", "versions", b.id), { recursive: true, force: true });
  assert.deepEqual(manager.getVersions(b.id), []);
  const updated = manager.updateWorkflow(b.id, wfYaml("Corrupt B", "v2"));
  assert.equal(updated.ok, true, updated.error);
  assert.deepEqual(manager.getVersions(b.id).map((item) => item.version), [2]);
});

test("id 白名单：路径穿越与非法字符全拒（get/update/delete/revert/versions/runs）", () => {
  const { manager, dir } = makeManager();
  assert.equal(manager.getWorkflow("../x"), null);
  assert.equal(manager.getWorkflow("..\\x"), null);
  assert.equal(manager.getWorkflow("a/b"), null);
  assert.equal(manager.getWorkflow("UPPER"), null);
  assert.equal(manager.getWorkflow("under_score"), null);
  assert.equal(manager.getWorkflow(""), null);
  assert.equal(manager.updateWorkflow("../x", wfYaml("x")).ok, false);
  assert.equal(manager.deleteWorkflow("../x"), false);
  assert.equal(manager.deleteWorkflow("..\\..\\win"), false);
  assert.equal(manager.revertToVersion("../x", 1).ok, false);
  assert.deepEqual(manager.getVersions("../x"), []);
  assert.equal(manager.recordRun({ workflowId: "../x", status: "success" }).ok, false);
  assert.deepEqual(manager.getExecutionHistory("../x"), []);
  assert.equal(manager.getExecutionDetails("a/../b"), null);
  assert.equal(fs.existsSync(path.join(dir, "workflows")), false, "未产生任何目录/文件");
});

test("slug 去重：同名创建追加 -2/-3 后缀；纯中文名兜底 workflow", () => {
  const { manager } = makeManager();
  const yaml = wfYaml("Deploy Pipeline");
  const a = manager.createWorkflow("Deploy Pipeline", yaml).workflow;
  const b = manager.createWorkflow("Deploy Pipeline", yaml).workflow;
  const c = manager.createWorkflow("Deploy Pipeline", yaml).workflow;
  assert.equal(a.slug, "deploy-pipeline");
  assert.equal(b.slug, "deploy-pipeline-2");
  assert.equal(c.slug, "deploy-pipeline-3");
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  for (const wf of [a, b, c]) {
    assert.match(wf.id, new RegExp(`^${wf.slug}-[0-9a-f]{4}$`));
    assert.equal(manager.getWorkflow(wf.id).id, wf.id);
  }
  const d = manager.createWorkflow("部署流程", wfYaml("部署流程")).workflow;
  assert.equal(d.slug, "workflow");
  assert.match(d.id, /^workflow-[0-9a-f]{4}$/);
});

test("tags/note 净化：非法条目丢弃、小写归一、去重、≤10 项；note 截断 500", () => {
  const { manager, dir } = makeManager();
  const tags = [
    "Good-Tag", "UPPER", "bad tag", "日本語", "good-tag", "a".repeat(40),
    "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"
  ];
  const res = manager.createWorkflow("Tagged", wfYaml("Tagged"), { tags, note: "n".repeat(600) });
  assert.equal(res.ok, true, res.error);
  const wf = res.workflow;
  assert.equal(wf.tags.length, 10);
  assert.deepEqual(wf.tags.slice(0, 2), ["good-tag", "upper"]);
  assert.ok(wf.tags.includes("t8"));
  assert.ok(!wf.tags.includes("t9"), "超出 10 项被丢弃");
  assert.ok(!wf.tags.includes("bad tag"));
  const v1 = JSON.parse(fs.readFileSync(path.join(dir, "workflows", "versions", wf.id, "1.json"), "utf8"));
  assert.equal(v1.note.length, 500);
});

test("recordRun 步骤净化：>32 步截断、单字符串截断、整体文件 ≤1MB", () => {
  const { manager, dir } = makeManager();
  const steps = Array.from({ length: 40 }, (_, i) => ({
    id: `s${i}`,
    status: "success",
    output: "x".repeat(32768),
    log: "y".repeat(32768),
    note: "z".repeat(32768),
    stdout: "u".repeat(32768),
    stderr: "v".repeat(32768),
    result: "w".repeat(32768)
  }));
  const res = manager.recordRun({ workflowId: "huge-0001", status: "success", steps });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.run.steps.length, 32, "超过 32 条步骤截断");
  const file = path.join(dir, "workflow-runs", `${res.run.runId}.json`);
  const bytes = fs.statSync(file).size;
  assert.ok(bytes <= MAX_RUN_FILE_BYTES, `run 文件 ${bytes} 字节应 ≤1MB`);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.steps.length, 32);
  assert.ok(stored.steps[0].output.length < 32768, "巨型 output 已截断");
  assert.equal(stored.workflowId, "huge-0001", "标识字段完整保留");
});

test("search()：等价 listWorkflows({search, tag})", () => {
  const { manager } = makeManager();
  manager.createWorkflow("Nightly Build", wfYaml("Nightly Build", "每天晚上打包"), { tags: ["ci"] });
  manager.createWorkflow("Nightly Docs", wfYaml("Nightly Docs", "夜间文档"), { tags: ["docs"] });
  assert.deepEqual(
    manager.search("nightly", { tag: "ci" }),
    manager.listWorkflows({ search: "nightly", tag: "ci" })
  );
  assert.equal(manager.search("nightly", { tag: "ci" }).length, 1);
  assert.equal(manager.search("nightly").length, 2);
  assert.equal(manager.search("zzz").length, 0);
});
