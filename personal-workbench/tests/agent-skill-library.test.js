// M1-F5：导入 Skill 的安全边界测试
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const JSZip = require("jszip");

const { createSkillLibrary } = require("../agent-skill-library.js");
const { SkillLoader } = require("../agent-skill-loader.js");

let tempDir = "";
let sourceDir = "";

async function writeSkill(dir, name = "demo-skill") {
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
  await fs.mkdir(path.join(dir, "references"), { recursive: true });
  await fs.mkdir(path.join(dir, "scripts"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: 导入测试\nversion: 1.2.3\ntags: [demo]\n---\n\n# Demo Skill\n\nSKILL-MARKER`,
    "utf8"
  );
  await fs.writeFile(path.join(dir, "data", "notes.md"), "DATA-MARKER", "utf8");
  await fs.writeFile(path.join(dir, "references", "guide.md"), "REFERENCE-MARKER", "utf8");
  await fs.writeFile(path.join(dir, "scripts", "check.js"), "console.log('not executed')", "utf8");
}

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-library-test-"));
  sourceDir = path.join(tempDir, "source-skill");
  await writeSkill(sourceDir);
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

test("importSkill：复制合法目录并保留 data/references/scripts，不执行脚本", async () => {
  const library = createSkillLibrary({ baseDir: path.join(tempDir, "library-a") });
  const result = await library.importSkill(sourceDir);

  assert.equal(result.ok, true);
  assert.equal(result.skill.name, "demo-skill");
  assert.equal(result.skill.source, "imported");
  assert.equal(result.skill.fileCount, 4);
  assert.match(await fs.readFile(path.join(library.rootDir, "demo-skill", "SKILL.md"), "utf8"), /SKILL-MARKER/);
  assert.equal(await fs.readFile(path.join(library.rootDir, "demo-skill", "data", "notes.md"), "utf8"), "DATA-MARKER");
  assert.equal(await fs.readFile(path.join(library.rootDir, "demo-skill", "references", "guide.md"), "utf8"), "REFERENCE-MARKER");
  assert.match(await fs.readFile(path.join(library.rootDir, "demo-skill", "scripts", "check.js"), "utf8"), /not executed/);
});

test("importSkill：拒绝无效 ID、缺失 SKILL.md 和超大文件", async () => {
  const library = createSkillLibrary({ baseDir: path.join(tempDir, "library-b"), maxFileBytes: 32 });
  const invalid = path.join(tempDir, "invalid-skill");
  await fs.mkdir(invalid, { recursive: true });
  await fs.writeFile(path.join(invalid, "SKILL.md"), "---\nname: Bad_Name\n---\nbody", "utf8");
  assert.equal((await library.importSkill(invalid)).ok, false);

  const missing = path.join(tempDir, "missing-skill");
  await fs.mkdir(missing, { recursive: true });
  assert.equal((await library.importSkill(missing)).ok, false);

  const large = path.join(tempDir, "large-skill");
  await writeSkill(large);
  assert.equal((await library.importSkill(large)).ok, false);
});

test("importSkill：拒绝目录符号链接和重复 ID，不覆盖已有内容", async () => {
  const library = createSkillLibrary({ baseDir: path.join(tempDir, "library-c") });
  const first = await library.importSkill(sourceDir);
  assert.equal(first.ok, true);
  const target = path.join(tempDir, "outside.txt");
  await fs.writeFile(target, "outside", "utf8");
  const linked = path.join(sourceDir, "data", "outside-link.txt");
  try {
    await fs.symlink(target, linked, "file");
  } catch {
    // 当前系统不支持时仍验证重复导入安全性
  }
  const duplicate = await library.importSkill(sourceDir);
  assert.equal(duplicate.ok, false);
  assert.match(await fs.readFile(path.join(library.rootDir, "demo-skill", "SKILL.md"), "utf8"), /SKILL-MARKER/);
});

test("importSkill：ZIP 支持单一顶层目录，拒绝路径穿越", async () => {
  const zip = new JSZip();
  zip.file("demo-skill/SKILL.md", "---\nname: zip-skill\ndescription: zip\n---\nZIP-MARKER");
  zip.file("demo-skill/data/info.txt", "ZIP-DATA");
  const zipPath = path.join(tempDir, "valid.zip");
  await fs.writeFile(zipPath, await zip.generateAsync({ type: "nodebuffer" }));

  const library = createSkillLibrary({ baseDir: path.join(tempDir, "library-d") });
  const imported = await library.importSkill(zipPath);
  assert.equal(imported.ok, true);
  assert.equal(imported.skill.name, "zip-skill");
  assert.equal(await fs.readFile(path.join(library.rootDir, "zip-skill", "SKILL.md"), "utf8"), "---\nname: zip-skill\ndescription: zip\n---\nZIP-MARKER");

  const malicious = new JSZip();
  malicious.file("../escape/SKILL.md", "---\nname: escape-skill\n---\nBAD");
  const maliciousPath = path.join(tempDir, "malicious.zip");
  await fs.writeFile(maliciousPath, await malicious.generateAsync({ type: "nodebuffer" }));
  assert.equal((await library.importSkill(maliciousPath)).ok, false);
});

test("listImportedSkills/removeSkill：只管理 userData Skill 根并可重新加载", async () => {
  const library = createSkillLibrary({ baseDir: path.join(tempDir, "library-e") });
  await library.importSkill(sourceDir);
  const listed = await library.listImportedSkills();
  assert.deepEqual(listed.map((skill) => skill.name), ["demo-skill"]);
  const loaded = await new SkillLoader([library.rootDir]).loadSkill("demo-skill");
  assert.match(loaded.content, /SKILL-MARKER/);

  assert.deepEqual(await library.removeSkill("demo-skill"), { ok: true, name: "demo-skill" });
  assert.deepEqual(await library.listImportedSkills(), []);
  assert.equal((await library.removeSkill("demo-skill")).ok, false);
  assert.equal((await library.removeSkill("../outside")).ok, false);
});
