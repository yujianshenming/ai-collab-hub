/**
 * tests/agent-tool-executor.test.js
 * 工具执行器单元测试
 */

const fs = require("fs").promises;
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { test } = require("node:test");
const assert = require("node:assert");

const AgentToolExecutor = require("../agent-tool-executor");

const execFileAsync = promisify(execFile);

test("readFile 成功读取文件", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const testFile = "test.txt";
    const content = "Hello, World!";

    await fs.writeFile(path.join(testDir, testFile), content);

    const result = await executor.execute({
      name: "read_file",
      parameters: { path: testFile },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.content, content);
    assert.strictEqual(result.data.path, testFile);
    assert.strictEqual(result.data.truncated, undefined);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("readFile 拒绝路径穿越攻击", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const result = await executor.execute({
      name: "read_file",
      parameters: { path: "../../../etc/passwd" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("路径穿越"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("readFile 返回错误当文件不存在", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const result = await executor.execute({
      name: "read_file",
      parameters: { path: "nonexistent.txt" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("读取文件失败"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("writeFile 创建新文件", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const testFile = "new-file.txt";
    const content = "This is a new file";

    const result = await executor.execute({
      name: "write_file",
      parameters: { path: testFile, content },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.path, testFile);
    assert.strictEqual(result.data.size, content.length);

    // 验证文件确实被创建
    const fileContent = await fs.readFile(path.join(testDir, testFile), "utf-8");
    assert.strictEqual(fileContent, content);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("writeFile 覆盖现有文件", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const testFile = "overwrite.txt";
    const oldContent = "Old content";
    const newContent = "New content";

    // 先创建文件
    await fs.writeFile(path.join(testDir, testFile), oldContent);

    // 覆盖文件
    const result = await executor.execute({
      name: "write_file",
      parameters: { path: testFile, content: newContent },
    });

    assert.strictEqual(result.success, true);

    // 验证文件被覆盖
    const fileContent = await fs.readFile(path.join(testDir, testFile), "utf-8");
    assert.strictEqual(fileContent, newContent);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("editFile 成功编辑文件内容", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const testFile = "edit.txt";
    const originalContent = "The quick brown fox";
    const oldPart = "brown fox";
    const newPart = "red fox";

    await fs.writeFile(path.join(testDir, testFile), originalContent);

    const result = await executor.execute({
      name: "edit_file",
      parameters: {
        path: testFile,
        old_content: oldPart,
        new_content: newPart,
      },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.replacements, 1);

    // 验证文件被正确修改
    const fileContent = await fs.readFile(path.join(testDir, testFile), "utf-8");
    assert.strictEqual(fileContent, "The quick red fox");
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("editFile 返回错误当找不到旧内容", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const testFile = "edit.txt";
    const originalContent = "Some content";

    await fs.writeFile(path.join(testDir, testFile), originalContent);

    const result = await executor.execute({
      name: "edit_file",
      parameters: {
        path: testFile,
        old_content: "nonexistent",
        new_content: "new",
      },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("未唯一命中"));
    assert.ok(result.error.includes("出现 0 次"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("listDirectory 列出目录中的文件和文件夹", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    // 创建测试文件和目录
    await fs.writeFile(path.join(testDir, "file1.txt"), "content1");
    await fs.writeFile(path.join(testDir, "file2.js"), "content2");
    await fs.mkdir(path.join(testDir, "subdir"));

    const result = await executor.execute({
      name: "list_directory",
      parameters: { path: "." },
    });

    assert.strictEqual(result.success, true);
    assert.ok(result.data.files.includes("file1.txt"));
    assert.ok(result.data.files.includes("file2.js"));
    assert.ok(result.data.directories.includes("subdir"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("searchFiles 找到包含模式的文件", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const content1 = "Hello World\nThis is a test";
    const content2 = "Another file\nWorld is great";

    await fs.writeFile(path.join(testDir, "file1.txt"), content1);
    await fs.writeFile(path.join(testDir, "file2.txt"), content2);

    const result = await executor.execute({
      name: "search_files",
      parameters: { pattern: "World", path: "." },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.count, 2);
    assert.strictEqual(result.data.matches.length, 2);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("searchFiles 返回空结果当没有匹配", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    await fs.writeFile(path.join(testDir, "file.txt"), "Some content");

    const result = await executor.execute({
      name: "search_files",
      parameters: { pattern: "nonexistent_pattern", path: "." },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.count, 0);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("executeCommand 成功执行白名单中的命令", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    // npm -v 是一个简单的无害命令
    const result = await executor.execute({
      name: "execute_command",
      parameters: { command: "npm -v" },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.command, "npm -v");
    assert.ok(result.data.stdout.length > 0);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("executeCommand 拒绝不在白名单的命令", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const result = await executor.execute({
      name: "execute_command",
      parameters: { command: "rm -rf /" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("不在白名单内"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("executeCommand 拒绝不允许的 npm 子命令", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const result = await executor.execute({
      name: "execute_command",
      parameters: { command: "npm exec some_command" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("只允许这些子命令"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("executeCommand 允许 node 命令的任意参数", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const result = await executor.execute({
      name: "execute_command",
      parameters: { command: "node --version" },
    });

    assert.strictEqual(result.success, true);
    assert.ok(result.data.stdout.includes("v"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("WorkspaceGuard 防止访问敏感文件 .env", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    // 创建 .env 文件
    await fs.writeFile(path.join(testDir, ".env"), "SECRET=value");

    const result = await executor.execute({
      name: "read_file",
      parameters: { path: ".env" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("禁止访问敏感文件"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("WorkspaceGuard 防止访问 .git/config", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    // 创建 .git/config
    await fs.mkdir(path.join(testDir, ".git"), { recursive: true });
    await fs.writeFile(path.join(testDir, ".git", "config"), "config content");

    const result = await executor.execute({
      name: "read_file",
      parameters: { path: ".git/config" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("禁止访问敏感文件"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

// ============ F4 加固：截断 / 上限 / 唯一性 / 参数化 git / 取消 ============

/**
 * 生成本地 npm 脚本夹具（不依赖网络）：
 * npm run slow 会睡眠约 5 秒；脚本启动 3 秒后写 marker 文件——
 * 若进程未被真正杀死（如杀树竞态逃逸），marker 会落盘，测试据此断言
 * "kill 后命令不再产生任何侧效应"。
 */
async function makeSlowFixture(testDir) {
  await fs.writeFile(
    path.join(testDir, "slow.js"),
    [
      "const fs = require('fs');",
      "const path = require('path');",
      "setTimeout(function () { try { fs.writeFileSync(path.join(__dirname, 'slow-marker.txt'), 'side-effect'); } catch (e) {} }, 3000);",
      "setTimeout(function () {}, 5000);",
    ].join("\n")
  );
  await fs.writeFile(
    path.join(testDir, "package.json"),
    JSON.stringify({
      name: "agent-slow-test",
      version: "1.0.0",
      private: true,
      scripts: { slow: "node slow.js" },
    })
  );
}

/**
 * 清理临时目录：Windows 上被杀进程树成员可能在 resolve 后短暂存留（cwd/句柄
 * 锁），直接 rm 会随机 EBUSY/EPERM。有界重试把"清理竞争"与真实杀树逃逸
 * （由 marker 断言负责捕获）区分开，避免误红。
 */
async function rmTempDir(dir) {
  await fs.rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 250,
  });
}

/**
 * 初始化临时 git 仓库（含本地身份配置，禁用 GPG 签名）
 */
async function initTestRepo(dir) {
  await execFileAsync("git", ["init"], { cwd: dir });
  await execFileAsync("git", ["config", "user.email", "agent-test@example.com"], { cwd: dir });
  await execFileAsync("git", ["config", "user.name", "Agent Test"], { cwd: dir });
  await execFileAsync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
}

test("AgentToolExecutor 支持多根工作区", async () => {
  const rootA = await fs.mkdtemp(path.join(os.tmpdir(), "agent-multi-a-"));
  const rootB = await fs.mkdtemp(path.join(os.tmpdir(), "agent-multi-b-"));
  const executor = new AgentToolExecutor([rootA, rootB]);

  try {
    await fs.writeFile(path.join(rootB, "from-b.txt"), "hi from B");

    const inside = await executor.execute({
      name: "read_file",
      parameters: { path: path.join(rootB, "from-b.txt") },
    });
    assert.strictEqual(inside.success, true);
    assert.strictEqual(inside.data.content, "hi from B");

    const outside = await executor.execute({
      name: "read_file",
      parameters: { path: path.join(os.tmpdir(), "agent-multi-outside", "x.txt") },
    });
    assert.strictEqual(outside.success, false);
    assert.ok(outside.error.includes("路径穿越"));
  } finally {
    await fs.rm(rootA, { recursive: true, force: true });
    await fs.rm(rootB, { recursive: true, force: true });
  }
});

test("editFile 多处匹配应报未唯一命中（出现 2 次）", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const testFile = "dup.txt";
    const originalContent = "foo\nbar\nfoo\n";
    await fs.writeFile(path.join(testDir, testFile), originalContent);

    const result = await executor.execute({
      name: "edit_file",
      parameters: { path: testFile, old_content: "foo", new_content: "baz" },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("未唯一命中"));
    assert.ok(result.error.includes("出现 2 次"));

    // 文件应保持不变（唯一命中才允许替换）
    const fileContent = await fs.readFile(path.join(testDir, testFile), "utf-8");
    assert.strictEqual(fileContent, originalContent);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("readFile 超过 2000 行应截断并标记 truncated", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const lines = [];
    for (let i = 1; i <= 3000; i++) {
      lines.push(`line ${i}`);
    }
    const content = lines.join("\n");
    await fs.writeFile(path.join(testDir, "many-lines.txt"), content);

    const result = await executor.execute({
      name: "read_file",
      parameters: { path: "many-lines.txt" },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.truncated, true);
    const returnedLines = result.data.content.split("\n");
    assert.strictEqual(returnedLines.length, 2000);
    assert.strictEqual(returnedLines[0], "line 1");
    assert.strictEqual(returnedLines[1999], "line 2000");
    assert.strictEqual(result.data.size, Buffer.byteLength(content, "utf8"));
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("readFile 超过 256KB 应截断（content 仍为字符串，size 为真实字节数）", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const content = "y".repeat(300 * 1024); // 单行 300KB
    await fs.writeFile(path.join(testDir, "big.txt"), content);

    const result = await executor.execute({
      name: "read_file",
      parameters: { path: "big.txt" },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.truncated, true);
    assert.strictEqual(typeof result.data.content, "string");
    assert.ok(Buffer.byteLength(result.data.content, "utf8") <= 256 * 1024);
    assert.strictEqual(result.data.size, 300 * 1024);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("searchFiles 默认命中上限 200 并标记 truncated", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    // 10 个文件 × 30 行命中 = 300 个命中，超过默认上限 200
    for (let fileIndex = 0; fileIndex < 10; fileIndex++) {
      const lines = [];
      for (let i = 0; i < 30; i++) {
        lines.push(`needle-match ${fileIndex}-${i}`);
      }
      await fs.writeFile(path.join(testDir, `many-${fileIndex}.txt`), lines.join("\n"));
    }

    const result = await executor.execute({
      name: "search_files",
      parameters: { pattern: "needle-match", path: "." },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.count, 200);
    assert.strictEqual(result.data.matches.length, 200);
    assert.strictEqual(result.data.truncated, true);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("searchFiles 支持自定义 limit（达到上限截断 / 未达到不截断）", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    const lines = [];
    for (let i = 0; i < 30; i++) {
      lines.push(`needle-match ${i}`);
    }
    await fs.writeFile(path.join(testDir, "matches.txt"), lines.join("\n"));

    const limited = await executor.execute({
      name: "search_files",
      parameters: { pattern: "needle-match", path: ".", limit: 5 },
    });
    assert.strictEqual(limited.success, true);
    assert.strictEqual(limited.data.count, 5);
    assert.strictEqual(limited.data.truncated, true);

    const plenty = await executor.execute({
      name: "search_files",
      parameters: { pattern: "needle-match", path: ".", limit: 500 },
    });
    assert.strictEqual(plenty.success, true);
    assert.strictEqual(plenty.data.count, 30);
    assert.strictEqual(plenty.data.truncated, undefined);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("executeCommand timeout_ms 超时应报超时并终止命令（无残留侧效应）", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    await makeSlowFixture(testDir);

    const startedAt = Date.now();
    const result = await executor.execute({
      name: "execute_command",
      parameters: { command: "npm run slow", timeout_ms: 500 },
    });
    const elapsed = Date.now() - startedAt;

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("超时"), result.error);

    // 断言 1：timeout_ms=500 会被夹到下限 1000ms；杀树序列总预算 2500ms，
    // 故上界 3000ms = 1000（夹后超时）+ 2500（杀树总预算）− 500（余量）。
    // （理论最坏 3500ms，实际杀树通常远早于预算耗尽，3000ms 作为耗时的实测上界）
    assert.ok(
      elapsed < 3000,
      `超时后应在上界内返回，实际耗时 ${elapsed}ms`
    );

    // 断言 2：慢脚本 3s 后写 marker；返回后再等 3.5s，marker 必须不存在。
    // 这才是真正的不变量：kill 后命令不再产生任何侧效应（含竞态逃逸孤儿）。
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const markerExists = await fs
      .stat(path.join(testDir, "slow-marker.txt"))
      .then(() => true)
      .catch(() => false);
    assert.strictEqual(
      markerExists,
      false,
      "慢脚本被终止后不应再写出 marker 文件（杀树竞态逃逸）"
    );
  } finally {
    await rmTempDir(testDir);
  }
});

test("executeCommand timeout_ms 非正数应夹到 1000ms（错误信息含 1000ms 上限）", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    await makeSlowFixture(testDir);

    for (const value of [0, -5]) {
      const result = await executor.execute({
        name: "execute_command",
        parameters: { command: "npm run slow", timeout_ms: value },
      });
      assert.strictEqual(result.success, false);
      assert.ok(result.error.includes("超时（1000ms 上限）"), result.error);
    }
  } finally {
    await rmTempDir(testDir);
  }
});

test("executeCommand AbortSignal 取消应报已取消并终止进程", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    await makeSlowFixture(testDir);

    const controller = new AbortController();
    const startedAt = Date.now();
    const running = executor.execute(
      { name: "execute_command", parameters: { command: "npm run slow" } },
      { signal: controller.signal }
    );
    setTimeout(() => controller.abort(), 400);

    const result = await running;
    const elapsed = Date.now() - startedAt;

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("已取消"), result.error);
    // 取消后应立即返回，而不是等慢脚本自然结束（5s）
    assert.ok(elapsed < 4500, `取消后应快速返回，实际耗时 ${elapsed}ms`);

    // 与超时用例相同的真不变量：abort 与超时共用 terminateProcessTree，
    // 取消后慢脚本 3s 的 marker 同样不得落盘（防杀树竞态逃逸）
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const markerExists = await fs
      .stat(path.join(testDir, "slow-marker.txt"))
      .then(() => true)
      .catch(() => false);
    assert.strictEqual(
      markerExists,
      false,
      "取消后慢脚本不应再写出 marker 文件（杀树竞态逃逸）"
    );
  } finally {
    await rmTempDir(testDir);
  }
});

test("executeCommand 大输出应截断到 64KB 并标记 truncated", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-test-"));
  const executor = new AgentToolExecutor(testDir);

  try {
    await fs.writeFile(
      path.join(testDir, "big.js"),
      "process.stdout.write('x'.repeat(200000));"
    );
    await fs.writeFile(
      path.join(testDir, "package.json"),
      JSON.stringify({
        name: "agent-big-test",
        version: "1.0.0",
        private: true,
        scripts: { big: "node big.js" },
      })
    );

    const result = await executor.execute({
      name: "execute_command",
      parameters: { command: "npm run big" },
    });

    assert.strictEqual(result.success, true, result.error);
    assert.strictEqual(result.data.truncated, true);
    assert.ok(Buffer.byteLength(result.data.stdout, "utf8") <= 64 * 1024);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

test("git_commit 含空格与双引号的消息应原样提交（无 shell 拼接）", async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-git-"));
  const executor = new AgentToolExecutor(repoDir);

  try {
    await initTestRepo(repoDir);
    await fs.writeFile(path.join(repoDir, "note.txt"), "hello\n");

    const message = 'fix: "quoted" message';
    const result = await executor.execute({
      name: "git_commit",
      parameters: { message },
    });

    assert.strictEqual(result.success, true, result.error);
    assert.strictEqual(result.data.message, message);

    const { stdout } = await execFileAsync("git", ["log", "-1", "--pretty=%s"], {
      cwd: repoDir,
    });
    assert.strictEqual(stdout.trim(), message);
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test("git_commit files 中含空格路径应逐参数 add 成功", async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-git-"));
  const executor = new AgentToolExecutor(repoDir);

  try {
    await initTestRepo(repoDir);
    await fs.writeFile(path.join(repoDir, "my file.txt"), "spaced\n");

    const result = await executor.execute({
      name: "git_commit",
      parameters: { message: "add spaced file", files: ["my file.txt"] },
    });

    assert.strictEqual(result.success, true, result.error);

    const { stdout } = await execFileAsync(
      "git",
      ["show", "--pretty=", "--name-only", "HEAD"],
      { cwd: repoDir }
    );
    assert.ok(stdout.trim().includes("my file.txt"));
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test("git_diff 含空格文件名应经参数化 spawn 正确输出差异", async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-git-"));
  const executor = new AgentToolExecutor(repoDir);

  try {
    await initTestRepo(repoDir);
    const fileName = "my file.txt";
    const filePath = path.join(repoDir, fileName);

    await fs.writeFile(filePath, "line-a\n");
    await execFileAsync("git", ["add", "--", fileName], { cwd: repoDir });
    await fs.writeFile(filePath, "line-b\n");

    // 指定含空格文件：应正常输出该文件的未暂存差异
    const scoped = await executor.execute({
      name: "git_diff",
      parameters: { file: fileName },
    });
    assert.strictEqual(scoped.success, true, scoped.error);
    assert.strictEqual(scoped.data.file, fileName);
    assert.ok(scoped.data.diff.includes("-line-a"), scoped.data.diff);
    assert.ok(scoped.data.diff.includes("+line-b"), scoped.data.diff);

    // 无 file 参数：对工作区根目录执行全量 diff（保持现有行为）
    const full = await executor.execute({
      name: "git_diff",
      parameters: {},
    });
    assert.strictEqual(full.success, true, full.error);
    assert.strictEqual(full.data.file, "all");
    assert.ok(full.data.diff.includes("+line-b"), full.data.diff);
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test("git_diff file 工作区外路径应被拒绝（路径穿越）", async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-git-"));
  const executor = new AgentToolExecutor(repoDir);

  try {
    await initTestRepo(repoDir);

    const result = await executor.execute({
      name: "git_diff",
      parameters: { file: path.join(os.tmpdir(), "agent-git-outside", "x.txt") },
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes("路径穿越"), result.error);
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

// 没有任何文件改动的回滚能力：write_file / edit_file 直接覆盖原文件，
// 原内容不留任何副本。Agent 判断失误写坏一个文件时，用户只能靠 git（而本仓
// 大量文件未被 git 跟踪，git 也救不回来）。写入前必须留快照并支持撤销。
test("write_file 覆盖已有文件前必须留快照并可撤销", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-undo-"));
  const executor = new AgentToolExecutor(testDir);
  try {
    await fs.writeFile(path.join(testDir, "a.txt"), "原始内容");
    const result = await executor.execute({
      name: "write_file",
      parameters: { path: "a.txt", content: "被改坏的内容" },
    });
    assert.strictEqual(result.success, true);
    assert.strictEqual(await fs.readFile(path.join(testDir, "a.txt"), "utf-8"), "被改坏的内容");

    assert.strictEqual(typeof executor.listFileChanges, "function", "必须能列出本次改动");
    const changes = executor.listFileChanges();
    assert.strictEqual(changes.length, 1, "一次覆盖写应留一条改动记录");
    assert.strictEqual(changes[0].path, "a.txt");
    assert.strictEqual(changes[0].existedBefore, true);

    assert.strictEqual(typeof executor.revertFileChange, "function", "必须支持撤销");
    const reverted = await executor.revertFileChange(changes[0].id);
    assert.strictEqual(reverted.success, true, `撤销应成功，实际 ${reverted.error || ""}`);
    assert.strictEqual(await fs.readFile(path.join(testDir, "a.txt"), "utf-8"), "原始内容", "撤销后必须恢复原内容");
    assert.strictEqual(executor.listFileChanges().length, 0, "撤销后该记录应移除，避免重复撤销");
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

// 新建文件的撤销语义是删除，不是写回空内容。
test("write_file 新建文件的撤销必须删除该文件", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-undo-new-"));
  const executor = new AgentToolExecutor(testDir);
  try {
    const result = await executor.execute({
      name: "write_file",
      parameters: { path: "sub/new.txt", content: "新文件" },
    });
    assert.strictEqual(result.success, true);
    const changes = executor.listFileChanges();
    assert.strictEqual(changes.length, 1);
    assert.strictEqual(changes[0].existedBefore, false, "新建文件必须标记为原先不存在");

    const reverted = await executor.revertFileChange(changes[0].id);
    assert.strictEqual(reverted.success, true);
    await assert.rejects(() => fs.access(path.join(testDir, "sub/new.txt")), "撤销新建必须删除文件，而不是留下空文件");
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

// edit_file 同样要留快照：它才是最容易误改的那个工具。
test("edit_file 必须留快照并可撤销", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-undo-edit-"));
  const executor = new AgentToolExecutor(testDir);
  try {
    await fs.writeFile(path.join(testDir, "b.txt"), "第一行\n第二行\n");
    const result = await executor.execute({
      name: "edit_file",
      parameters: { path: "b.txt", old_content: "第二行", new_content: "改坏的行" },
    });
    assert.strictEqual(result.success, true);
    const changes = executor.listFileChanges();
    assert.strictEqual(changes.length, 1);
    const reverted = await executor.revertFileChange(changes[0].id);
    assert.strictEqual(reverted.success, true);
    assert.strictEqual(await fs.readFile(path.join(testDir, "b.txt"), "utf-8"), "第一行\n第二行\n");
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});

// 失败的写入不得留下改动记录，否则撤销列表里全是噪声。
test("写入失败不得留下改动记录", async () => {
  const testDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-undo-fail-"));
  const executor = new AgentToolExecutor(testDir);
  try {
    const result = await executor.execute({
      name: "edit_file",
      parameters: { path: "missing.txt", old_content: "x", new_content: "y" },
    });
    assert.strictEqual(result.success, false);
    assert.strictEqual(executor.listFileChanges().length, 0);
  } finally {
    await fs.rm(testDir, { recursive: true });
  }
});
