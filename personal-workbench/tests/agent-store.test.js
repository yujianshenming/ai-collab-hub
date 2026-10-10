// P1：会话存储契约测试（临时目录，损坏容错，id 白名单）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createAgentStore } = require("../agent-store.js");

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-store-test-"));
  return { store: createAgentStore({ baseDir: dir }), dir };
}

test("会话 CRUD：创建/保存/读取/重命名/删除/列表排序", () => {
  const { store } = makeStore();
  const a = store.createSession({ model: "gpt-5.4" });
  assert.match(a.id, /^[a-f0-9]{16}$/);
  assert.equal(a.title, "新对话");
  a.messages.push({ id: "m1", role: "user", content: "你好", createdAt: "2026-10-10T00:00:00.000Z" });
  store.saveSession(a);
  const b = store.createSession({ model: "claude-sonnet-4-6" });
  const listed = store.listSessions();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].id, b.id, "新保存的在前");
  assert.equal(store.readSession(a.id).messages.length, 1);
  const renamed = store.renameSession(a.id, "改个名字");
  assert.equal(renamed.title, "改个名字");
  assert.equal(store.deleteSession(a.id), true);
  assert.equal(store.readSession(a.id), null);
  assert.equal(store.listSessions().length, 1);
});

test("id 白名单：路径穿越与超长 id 一律拒绝", () => {
  const { store, dir } = makeStore();
  assert.equal(store.readSession("../evil"), null);
  assert.equal(store.readSession("a/../b"), null);
  assert.equal(store.deleteSession("..\\..\\win"), false);
  assert.equal(store.saveSession({ id: "x".repeat(80), title: "t", model: "m", messages: [] }), null);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("损坏文件容错：坏 JSON 不抛出，列表跳过并保留好文件", () => {
  const { store, dir } = makeStore();
  fs.writeFileSync(path.join(dir, "deadbeefdeadbeef.json"), "{not json", "utf8");
  const good = store.createSession({ model: "glm-5" });
  assert.equal(store.listSessions().length, 1);
  assert.equal(store.listSessions()[0].id, good.id);
  assert.equal(store.readSession("deadbeefdeadbeef"), null);
});

test("标题与消息字段净化：标题截断 60、非法角色剔除", () => {
  const { store } = makeStore();
  const session = store.createSession({ model: "gpt-5.4" });
  const saved = store.saveSession({
    ...session,
    title: "标".repeat(100),
    messages: [
      { id: "m1", role: "user", content: "ok", createdAt: "2026-10-10T00:00:00.000Z" },
      { id: "m2", role: "evil", content: "no", createdAt: "2026-10-10T00:00:00.000Z" }
    ]
  });
  assert.equal(saved.title.length, 60);
  assert.equal(saved.messages.length, 1);
});
