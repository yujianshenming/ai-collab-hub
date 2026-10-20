// M1-F5：Skill 导入库与 loader 的边界契约
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const sourceFs = require("node:fs");
const { createSkillLibrary } = require("../agent-skill-library.js");
const { SkillLoader } = require("../agent-skill-loader.js");

const mainSource = sourceFs.readFileSync(require.resolve("../main.js"), "utf8");

test("导入 Skill 使用隔离根目录且导入后可被会话 loader 发现", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "skill-contract-"));
  try {
    const source = path.join(temp, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), "---\nname: contract-skill\ndescription: contract\n---\nCONTRACT-MARKER", "utf8");
    const library = createSkillLibrary({ baseDir: path.join(temp, "userData", "agent-skills") });
    const result = await library.importSkill(source);
    assert.equal(result.ok, true);
    assert.equal(result.skill.source, "imported");
    assert.equal(path.basename(library.rootDir), "agent-skills");

    const loader = new SkillLoader([library.rootDir]);
    const available = await loader.listAvailableSkills();
    assert.deepEqual(available.map((skill) => skill.name), ["contract-skill"]);
    const loaded = await loader.loadSkills(["contract-skill"]);
    assert.match(loaded[0].content, /CONTRACT-MARKER/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("Skill 文件选择 IPC 也必须校验主 renderer sender", () => {
  assert.match(mainSource, /ipcMain\.handle\("agent:pick-skill", async \(event\) => \{[\s\S]*?isMainRendererEvent\(event\)/);
});
