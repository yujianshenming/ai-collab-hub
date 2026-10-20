// ============ 工作区守卫测试（P2）============
"use strict";

const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { WorkspaceGuard } = require("../agent-workspace-guard.js");

const workspaceRoot = path.resolve(__dirname, "..", "test-workspace");
const multiRootA = path.join(os.tmpdir(), "agent-guard-root-a");
const multiRootB = path.join(os.tmpdir(), "agent-guard-root-b");

test("WorkspaceGuard - 构造函数应正确初始化工作区根目录", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(guard.getRoot(), workspaceRoot);
});

test("WorkspaceGuard - 空根目录应抛出错误", () => {
  assert.throws(() => new WorkspaceGuard(""), /工作区根目录不能为空/);
});

test("WorkspaceGuard - null 根目录应抛出错误", () => {
  assert.throws(() => new WorkspaceGuard(null), /工作区根目录不能为空/);
});

test("validatePath - 相对路径应解析为工作区内的绝对路径", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath("src/app.js");
  assert.equal(result, path.join(workspaceRoot, "src", "app.js"));
});

test("validatePath - 当前目录 . 应解析为工作区根目录", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath(".");
  assert.equal(result, workspaceRoot);
});

test("validatePath - 子目录路径应正常解析", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath("docs/README.md");
  assert.equal(result, path.join(workspaceRoot, "docs", "README.md"));
});

test("validatePath - 包含 .. 但仍在工作区内的路径应通过", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath("src/../package.json");
  assert.equal(result, path.join(workspaceRoot, "package.json"));
});

test("validatePath - 应拒绝 ../../../etc/passwd", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath("../../../etc/passwd"), /路径穿越攻击被拒绝/);
});

test("validatePath - 应拒绝绝对路径 /etc/passwd", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath("/etc/passwd"), /路径穿越攻击被拒绝/);
});

test("validatePath - 应拒绝 Windows 绝对路径 C:\\Windows\\System32", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath("C:\\Windows\\System32"), /路径穿越攻击被拒绝/);
});

test("validatePath - 应拒绝多层 .. 穿越", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath("../../../../../../root/.ssh/id_rsa"), /路径穿越攻击被拒绝/);
});

test("validatePath - 应拒绝混合斜杠的穿越路径", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath("..\\..\\..\\etc\\passwd"), /路径穿越攻击被拒绝/);
});

test("validatePath - 应拒绝 .env 文件", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".env"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 .env.local 文件", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".env.local"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 .env.production 文件", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".env.production"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 .git/config", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".git/config"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 .git/credentials", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".git/credentials"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 SSH 私钥 id_rsa", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".ssh/id_rsa"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 SSH 私钥 id_ed25519", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".ssh/id_ed25519"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 AWS 凭据目录", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".aws/credentials"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 Docker 配置文件", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".docker/config.json"), /禁止访问敏感文件/);
});

test("validatePath - 应拒绝 .npmrc 文件", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".npmrc"), /禁止访问敏感文件/);
});

test("validatePath - 子目录中的 .env 也应被拒绝", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath("backend/.env"), /禁止访问敏感文件/);
});

test("validatePath - 空路径应抛出错误", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(""), /路径不能为空/);
});

test("validatePath - null 路径应抛出错误", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(null), /路径不能为空/);
});

test("validatePath - undefined 路径应抛出错误", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(undefined), /路径不能为空/);
});

test("validatePath - 包含特殊字符的合法文件名应通过", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath("docs/file-name_v2.0.md");
  assert.equal(result, path.join(workspaceRoot, "docs", "file-name_v2.0.md"));
});

test("isPathSafe - 安全路径应返回 true", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(guard.isPathSafe("src/app.js"), true);
  assert.equal(guard.isPathSafe("package.json"), true);
});

test("isPathSafe - 路径穿越应返回 false", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(guard.isPathSafe("../../../etc/passwd"), false);
});

test("isPathSafe - 敏感文件应返回 false", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(guard.isPathSafe(".env"), false);
  assert.equal(guard.isPathSafe(".git/config"), false);
});

test("isPathSafe - 空路径应返回 false", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(guard.isPathSafe(""), false);
  assert.equal(guard.isPathSafe(null), false);
});

test("getRoot - 应返回工作区根目录", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(guard.getRoot(), workspaceRoot);
});

test("getRoot - 返回的路径应是绝对路径", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.equal(path.isAbsolute(guard.getRoot()), true);
});

test("大小写敏感性 - 大小写变体的 .env 也应被拒绝", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".ENV"), /禁止访问敏感文件/);
  assert.throws(() => guard.validatePath(".Env"), /禁止访问敏感文件/);
});

test("大小写敏感性 - 大小写变体的 .git/config 也应被拒绝", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  assert.throws(() => guard.validatePath(".GIT/CONFIG"), /禁止访问敏感文件/);
});

test("Windows 路径处理 - 反斜杠路径应正确处理", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath("src\\utils\\helper.js");
  assert.ok(result.includes("src"));
  assert.ok(result.includes("utils"));
  assert.ok(result.includes("helper.js"));
});

test("Windows 路径处理 - 混合斜杠应正确规范化", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validatePath("src/utils\\helper.js");
  assert.ok(result.includes("src"));
  assert.ok(result.includes("utils"));
  assert.ok(result.includes("helper.js"));
});

// ============ F4 加固：多根支持与 startsWith 分隔符边界 ============

test("多根构造 - 数组应解析为绝对路径并去重", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootA]);
  assert.equal(guard.getRoots().length, 1);
  assert.equal(guard.getRoots()[0], path.resolve(multiRootA));
  assert.equal(guard.getRoot(), path.resolve(multiRootA));
});

test("多根构造 - getRoot 应返回首根，getRoots 返回全部根", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  assert.equal(guard.getRoot(), path.resolve(multiRootA));
  assert.deepEqual(guard.getRoots(), [path.resolve(multiRootA), path.resolve(multiRootB)]);
});

test("多根构造 - getRoots 应返回副本（外部修改不影响内部）", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  const roots = guard.getRoots();
  roots.push("junk");
  assert.equal(guard.getRoots().length, 2);
});

test("多根构造 - 空数组应抛出错误", () => {
  assert.throws(() => new WorkspaceGuard([]), /工作区根目录不能为空/);
});

test("多根构造 - 含非法元素应抛出错误", () => {
  assert.throws(() => new WorkspaceGuard([multiRootA, null]), /工作区根目录不能为空/);
  assert.throws(() => new WorkspaceGuard([multiRootA, ""]), /工作区根目录不能为空/);
  assert.throws(() => new WorkspaceGuard([123]), /工作区根目录不能为空/);
});

test("多根 validatePath - 任一根内（含根本身）均应通过", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  assert.equal(
    guard.validatePath("src/app.js"),
    path.join(path.resolve(multiRootA), "src", "app.js")
  );
  assert.equal(
    guard.validatePath(path.join(multiRootB, "docs", "readme.md")),
    path.join(path.resolve(multiRootB), "docs", "readme.md")
  );
  assert.equal(guard.validatePath(multiRootA), path.resolve(multiRootA));
  assert.equal(guard.validatePath(path.resolve(multiRootB)), path.resolve(multiRootB));
});

test("多根 validatePath - 经 .. 离开首根但落入次根内应通过", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  const relative = path.relative(multiRootA, path.join(multiRootB, "docs", "r.md"));
  assert.equal(
    guard.validatePath(relative),
    path.join(path.resolve(multiRootB), "docs", "r.md")
  );
});

test("多根 validatePath - 两根之外应拒绝", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  assert.throws(
    () => guard.validatePath(path.join(os.tmpdir(), "agent-guard-outside", "f.txt")),
    /路径穿越攻击被拒绝/
  );
  assert.throws(() => guard.validatePath("../../../etc/passwd"), /路径穿越攻击被拒绝/);
});

test("validatePath - 应拒绝 root-other 兄弟目录（startsWith 分隔符边界）", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const sibling = workspaceRoot + "-other";
  assert.throws(() => guard.validatePath(sibling), /路径穿越攻击被拒绝/);
  assert.throws(() => guard.validatePath(path.join(sibling, "file.txt")), /路径穿越攻击被拒绝/);
});

test("多根 validatePath - 应拒绝首根的 root-other 兄弟目录", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  assert.throws(() => guard.validatePath(multiRootA + "-other"), /路径穿越攻击被拒绝/);
});

test("isPathSafe - 多根场景", () => {
  const guard = new WorkspaceGuard([multiRootA, multiRootB]);
  assert.equal(guard.isPathSafe(path.join(multiRootB, "x.txt")), true);
  assert.equal(guard.isPathSafe(multiRootA + "-other"), false);
});

// ============ Phase A：命令能力分层与拒绝原因 ============

test("validateCommand - 允许常用工作区脚本和安全的 npm/git 子命令", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  for (const command of [
    "node scripts/check.js",
    "node --version",
    "python scripts/check.py",
    "npm list",
    "npm run test",
    "git show HEAD",
    "git log --oneline -5"
  ]) {
    assert.deepEqual(guard.validateCommand(command), { allowed: true }, command);
  }
});

test("validateCommand - 拒绝命令串联、管道和重定向", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  for (const command of [
    "npm test && whoami",
    "git status | findstr modified",
    "node script.js > output.txt",
    "npm test; git status",
    "node $(whoami)"
  ]) {
    const result = guard.validateCommand(command);
    assert.equal(result.allowed, false, command);
    assert.match(result.reason, /命令语法不安全/);
  }
});

test("validateCommand - 拒绝工作区外脚本和 node/python 执行开关", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  for (const command of [
    "node ../outside.js",
    "node C:\\\\outside.js",
    "python ..\\outside.py",
    "node -e \\\"require('fs').writeFileSync('x','x')\\\"",
    "python -c \\\"print(1)\\\""
  ]) {
    const result = guard.validateCommand(command);
    assert.equal(result.allowed, false, command);
    assert.match(result.reason, /工作区内脚本|不允许/);
  }
});

test("validateCommand - 拒绝未知程序并给出可用程序提示", () => {
  const guard = new WorkspaceGuard(workspaceRoot);
  const result = guard.validateCommand("curl https://example.com");
  assert.equal(result.allowed, false);
  assert.match(result.reason, /不在白名单内/);
  assert.match(result.reason, /npm/);
});
