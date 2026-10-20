/**
 * tests/agent-memory-manager.test.js
 * 记忆管理器单元测试
 */

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs").promises;
const path = require("path");
const os = require("os");
const { MemoryManager } = require("../agent-memory-manager");

// 为每个测试创建独立的临时目录
let testDir = 0;

function getTestTempDir() {
  return path.join(os.tmpdir(), `agent-memory-test-${Date.now()}-${testDir++}`);
}

test.after(async () => {
  // 清理所有测试目录
  const baseTemp = os.tmpdir();
  try {
    const entries = await fs.readdir(baseTemp);
    for (const entry of entries) {
      if (entry.startsWith("agent-memory-test-")) {
        const fullPath = path.join(baseTemp, entry);
        try {
          await fs.rm(fullPath, { recursive: true, force: true });
        } catch {}
      }
    }
  } catch {}
});

// ===== 写入记忆测试 =====

test("writeMemory: 应该成功写入用户记忆", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  const result = await manager.writeMemory(
    "user",
    "coding-style",
    "# 编码风格\n\n使用 const 而不是 let",
    ["coding", "style"]
  );

  assert.ok(result.success, "应该成功");
  assert.strictEqual(result.id, "user-coding-style");
});

test("writeMemory: 应该规范化名称为 kebab-case", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  const result = await manager.writeMemory(
    "user",
    "My Coding Style",
    "Content",
    []
  );

  assert.ok(result.success);
  assert.strictEqual(result.id, "user-my-coding-style");
});

test("writeMemory: 应该拒绝无效类型", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  const result = await manager.writeMemory(
    "invalid",
    "test",
    "Content",
    []
  );

  assert.strictEqual(result.success, false);
  assert.match(result.error, /无效的记忆类型/);
});

test("writeMemory: 应该拒绝空名称", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  const result = await manager.writeMemory(
    "user",
    "",
    "Content",
    []
  );

  assert.strictEqual(result.success, false);
  assert.match(result.error, /记忆名称/);
});

test("writeMemory: 更新时应该保留 createdAt", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  // 第一次写入
  const result1 = await manager.writeMemory(
    "project",
    "architecture",
    "# 架构文档\n\n初始版本",
    ["architecture"]
  );

  assert.ok(result1.success);

  // 第二次更新
  await new Promise(r => setTimeout(r, 10));

  const result2 = await manager.writeMemory(
    "project",
    "architecture",
    "# 架构文档\n\n更新版本",
    ["architecture"]
  );

  assert.ok(result2.success);

  // 加载记忆检查时间戳
  const memories = await manager.loadMemories({ type: "project" });
  const arch = memories.find(m => m.name === "architecture");

  assert.ok(arch);
  assert.ok(arch.metadata.created);
  assert.ok(arch.metadata.updated);
  // created 应该早于或等于 updated
  assert.ok(new Date(arch.metadata.created) <= new Date(arch.metadata.updated));
});

// ===== 加载记忆测试 =====

test("loadMemories: 应该加载所有记忆类型", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  await manager.writeMemory("user", "pref1", "User pref", ["user"]);
  await manager.writeMemory("project", "arch1", "Project arch", ["project"]);
  await manager.writeMemory("task", "task1", "Task info", ["task"]);

  const memories = await manager.loadMemories();

  assert.strictEqual(memories.length, 3);
  assert.ok(memories.some(m => m.type === "user"));
  assert.ok(memories.some(m => m.type === "project"));
  assert.ok(memories.some(m => m.type === "task"));
});

test("loadMemories: 应该按类型过滤", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  await manager.writeMemory("user", "user-pref", "User content", ["user"]);
  await manager.writeMemory("project", "proj-arch", "Project content", ["project"]);
  await manager.writeMemory("task", "task-log", "Task content", ["task"]);

  const memories = await manager.loadMemories({ type: "user" });

  assert.strictEqual(memories.length, 1);
  assert.strictEqual(memories[0].type, "user");
});

test("loadMemories: 应该按标签过滤", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  await manager.writeMemory("user", "style1", "Content", ["coding", "style"]);
  await manager.writeMemory("user", "style2", "Content", ["coding", "naming"]);
  await manager.writeMemory("user", "other", "Content", ["performance"]);

  const memories = await manager.loadMemories({ tags: ["coding"] });

  assert.strictEqual(memories.length, 2);
  assert.ok(memories.every(m => m.metadata.tags.includes("coding")));
});

test("loadMemories: 应该按日期范围过滤", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  const now = new Date();
  const pastDate = new Date(now.getTime() - 86400000);
  const futureDate = new Date(now.getTime() + 86400000);

  await manager.writeMemory("user", "old", "Old content", []);
  await new Promise(r => setTimeout(r, 10));
  await manager.writeMemory("user", "new", "New content", []);

  const memories = await manager.loadMemories({ since: pastDate, until: futureDate });

  assert.ok(memories.length >= 1);
});

// ===== 解析 Frontmatter 测试 =====

test("parseMemoryFile: 应该正确解析 Frontmatter", () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  const content = `---
id: user-style
type: user
created: 2026-10-10T10:00:00Z
updated: 2026-10-10T15:00:00Z
tags: ["coding", "style"]
---

# 编码风格

使用 const`;

  const { metadata, body } = manager.parseMemoryFile(content);

  assert.strictEqual(metadata.id, "user-style");
  assert.strictEqual(metadata.type, "user");
  assert.ok(Array.isArray(metadata.tags));
  assert.ok(metadata.tags.includes("coding"));
  assert.ok(body.includes("编码风格"));
});

// ===== 删除记忆测试 =====

test("deleteMemory: 应该删除记忆文件", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  await manager.writeMemory("user", "deleteme", "Content", []);

  let memories = await manager.loadMemories({ type: "user" });
  assert.ok(memories.some(m => m.name === "deleteme"));

  const result = await manager.deleteMemory("user", "deleteme");
  assert.ok(result.success);

  memories = await manager.loadMemories({ type: "user" });
  assert.strictEqual(memories.filter(m => m.name === "deleteme").length, 0);
});

// ===== 统计测试 =====

test("getMemoriesStats: 应该返回正确的统计", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  await manager.writeMemory("user", "u1", "Content", []);
  await manager.writeMemory("user", "u2", "Content", []);
  await manager.writeMemory("project", "p1", "Content", []);
  await manager.writeMemory("task", "t1", "Content", []);

  const stats = await manager.getMemoriesStats();

  assert.strictEqual(stats.total, 4);
  assert.strictEqual(stats.byType.user, 2);
  assert.strictEqual(stats.byType.project, 1);
  assert.strictEqual(stats.byType.task, 1);
});

// ===== 加载相关记忆测试 =====

test("loadRelevantMemories: 应该返回最近的记忆", async () => {
  const tempDir = getTestTempDir();
  const manager = new MemoryManager(tempDir);

  for (let i = 0; i < 10; i++) {
    await manager.writeMemory("user", `mem${i}`, `Content ${i}`, []);
    await new Promise(r => setTimeout(r, 1));
  }

  const memories = await manager.loadRelevantMemories();

  // 应该返回最多 20 条，这里是 10 条
  assert.strictEqual(memories.length, 10);
  // 应该按时间排序，最新的优先
  assert.strictEqual(memories[0].name, "mem9");
});
