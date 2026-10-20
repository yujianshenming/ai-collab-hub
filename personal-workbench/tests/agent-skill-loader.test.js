// M1-F5：SkillLoader 多根契约测试（node:test，无 jest；临时目录造根与技能）
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");

const { SkillLoader, parseFrontmatter } = require("../agent-skill-loader.js");

let tempDir = "";
let rootA = "";
let rootB = "";
let rootC = "";
let symlinkReady = false;

async function writeSkill(root, dirName, frontmatter, body, dataFiles = {}) {
  const skillDir = path.join(root, dirName);
  await fs.mkdir(skillDir, { recursive: true });
  if (frontmatter !== null) {
    await fs.writeFile(path.join(skillDir, "SKILL.md"), `${frontmatter}\n${body}`, "utf8");
  }
  const fileNames = Object.keys(dataFiles);
  if (fileNames.length) {
    const dataDir = path.join(skillDir, "data");
    await fs.mkdir(dataDir, { recursive: true });
    for (const name of fileNames) {
      await fs.writeFile(path.join(dataDir, name), dataFiles[name], "utf8");
    }
  }
}

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-loader-test-"));
  rootA = path.join(tempDir, "root-a");
  rootB = path.join(tempDir, "root-b");
  await fs.mkdir(rootA, { recursive: true });
  await fs.mkdir(rootB, { recursive: true });

  // 根 A：完整技能（含 data）+ 同名技能（首根优先）+ 无 SKILL.md 目录 + 隐藏目录
  await writeSkill(
    rootA,
    "skill-alpha",
    "---\nname: skill-alpha\ndescription: 阿尔法技能\nversion: 1.0.0\ntags: [core, demo]\n---",
    "# Alpha Body\n\nALPHA-BODY-MARKER",
    { "notes.md": "# Notes\nnotes-content", "extra.txt": "extra-content", "skip.json": "{}", ".secret.md": "hidden" }
  );
  await writeSkill(rootA, "skill-shared", "---\nname: skill-shared\ndescription: 来自根A\n---", "shared body A", { "a.md": "FROM ROOT A" });
  await fs.mkdir(path.join(rootA, "empty-dir"), { recursive: true });
  await fs.mkdir(path.join(rootA, ".hidden-skill"), { recursive: true });
  await fs.writeFile(path.join(rootA, ".hidden-skill", "SKILL.md"), "---\nname: hidden\n---\nhidden", "utf8");

  // 根 B：独有技能（多根查找对象）+ 与根 A 同名的技能（应被首根覆盖）
  await writeSkill(rootB, "skill-beta", "---\nname: skill-beta\ndescription: 贝塔技能\nversion: 2.0.0\n---", "# Beta Body\n\nBETA-BODY-MARKER", { "b.md": "FROM ROOT B" });
  await writeSkill(rootB, "skill-shared", "---\nname: skill-shared\ndescription: 来自根B\n---", "shared body B", { "b.md": "FROM ROOT B" });

  // 根 B：目录名与 metadata.name 错位（真实案例 ~/.qoder/skills/skill 的 name=remote-sensing-popsci-video-review）
  await writeSkill(
    rootB,
    "mismatch-dir",
    "---\nname: remote-sensing-popsci-video-review\ndescription: 错位技能\nversion: 3.1.4\ntags: [mismatch]\n---",
    "# Mismatch Body\n\nMISMATCH-BODY-MARKER",
    { "extra.md": "FROM MISMATCH DIR" }
  );

  // 根 B：CRLF 行尾的 SKILL.md（真实案例 ~/.agents/skills/firecrawl/SKILL.md 为 CRLF）
  await fs.mkdir(path.join(rootB, "skill-crlf"), { recursive: true });
  await fs.writeFile(
    path.join(rootB, "skill-crlf", "SKILL.md"),
    "---\r\nname: skill-crlf\r\ndescription: CRLF 技能\r\nversion: 1.2.3\r\ntags: [crlf]\r\n---\r\n\r\n# CRLF Body\r\n\r\nCRLF-BODY-MARKER\r\n",
    "utf8"
  );

  // 根 B：无 frontmatter（displayName/description 缺省）+ 闭合缺失（整段含 --- 按 body 兜底）
  await fs.mkdir(path.join(rootB, "skill-nofm"), { recursive: true });
  await fs.writeFile(path.join(rootB, "skill-nofm", "SKILL.md"), "# No Frontmatter\n\nNOFM-BODY-MARKER", "utf8");
  await writeSkill(rootB, "skill-unclosed", "---\nname: unclosed-skill\ndescription: 未闭合描述", "# Unclosed Body\n\nUNCLOSED-BODY-MARKER");

  // 根 C：根级 SKILL.md（文件，防御 loadSkill("") 误命中根目录自身）+ 子目录技能（真正的目录级技能）
  rootC = path.join(tempDir, "root-c");
  await fs.mkdir(rootC, { recursive: true });
  await fs.writeFile(
    path.join(rootC, "SKILL.md"),
    "---\nname: root-level-not-a-skill\ndescription: 根级文件不应被任何查找命中\n---\n\n# Root Level\n\nROOT-LEVEL-BODY-MARKER",
    "utf8"
  );
  await writeSkill(rootC, "skill-gamma", "---\nname: skill-gamma\ndescription: 伽马技能\n---", "# Gamma Body\n\nGAMMA-BODY-MARKER", { "g.md": "FROM ROOT C" });

  // 根 A：目录符号链接/联接（真实案例 ~/.qoder/skills/skill 为 junction）+ metadata.name 错位
  const symlinkTarget = path.join(tempDir, "symlink-target");
  await fs.mkdir(path.join(symlinkTarget, "data"), { recursive: true });
  await fs.writeFile(
    path.join(symlinkTarget, "SKILL.md"),
    "---\nname: sym-target-name\ndescription: 链接技能\n---\n# Symlink Body\n\nSYMLINK-BODY-MARKER",
    "utf8"
  );
  await fs.writeFile(path.join(symlinkTarget, "data", "linked.md"), "FROM SYMLINK TARGET", "utf8");
  try {
    await fs.symlink(symlinkTarget, path.join(rootA, "skill-symlinked"), process.platform === "win32" ? "junction" : "dir");
    symlinkReady = true;
  } catch {
    symlinkReady = false;
  }
});

after(async () => {
  try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
});

test("parseFrontmatter：解析 name/description/version/tags 数组，body 与 frontmatter 分离", () => {
  const content = "---\nname: test-skill\ndescription: 测试描述\nversion: 1.0.0\ntags: [tag1, tag2]\n---\n\n# Content\n\nBody text.";
  const { metadata, body } = parseFrontmatter(content);
  assert.equal(metadata.name, "test-skill");
  assert.equal(metadata.description, "测试描述");
  assert.equal(metadata.version, "1.0.0");
  assert.deepEqual(metadata.tags, ["tag1", "tag2"]);
  assert.match(body, /# Content/);
  assert.match(body, /Body text\./);
  assert.doesNotMatch(body, /name: test-skill/);
});

test("parseFrontmatter：无 frontmatter 时 metadata 为空对象且 body 原样返回", () => {
  const content = "# Just Content\n\nNo frontmatter here.";
  const { metadata, body } = parseFrontmatter(content);
  assert.deepEqual(metadata, {});
  assert.equal(body, content);
});

test("构造函数：空/非法根抛错（undefined、空串、空数组、非字符串项）", () => {
  assert.throws(() => new SkillLoader(), /根目录/);
  assert.throws(() => new SkillLoader(""), /根目录/);
  assert.throws(() => new SkillLoader("   "), /根目录/);
  assert.throws(() => new SkillLoader([]), /根目录/);
  assert.throws(() => new SkillLoader(["  "]), /根目录/);
  assert.throws(() => new SkillLoader([123]), /根目录/);
});

test("构造函数：string 与 string[] 等价；重复根去重", () => {
  const single = new SkillLoader(rootA);
  const array = new SkillLoader([rootA]);
  assert.deepEqual(single.roots, array.roots);
  assert.equal(single.roots.length, 1);

  const deduped = new SkillLoader([rootA, rootA]);
  assert.equal(deduped.roots.length, 1);
});

test("listAvailableSkills：多根合并扫描，跳过无 SKILL.md 目录与隐藏目录，排序且字段齐全", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.listAvailableSkills();
  const names = skills.map((skill) => skill.name);

  assert.ok(names.includes("skill-alpha"));
  assert.ok(names.includes("skill-beta"));
  assert.ok(names.includes("skill-shared"));
  assert.ok(!names.includes("empty-dir"));
  assert.ok(!names.includes("hidden"));
  assert.deepEqual(names, [...names].sort());

  const alpha = skills.find((skill) => skill.name === "skill-alpha");
  assert.equal(alpha.directory, "skill-alpha");
  assert.equal(alpha.description, "阿尔法技能");
  assert.equal(alpha.version, "1.0.0");
  assert.deepEqual(alpha.tags, ["core", "demo"]);
});

test("listAvailableSkills：同名技能取首个根（根 A 覆盖根 B）", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.listAvailableSkills();
  const shared = skills.filter((skill) => skill.name === "skill-shared");
  assert.equal(shared.length, 1);
  assert.equal(shared[0].description, "来自根A");
});

test("loadSkill：在所有根中查找（独有技能命中第二根）并返回 frontmatter 字段与 body", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skill = await loader.loadSkill("skill-beta");
  assert.equal(skill.name, "skill-beta");
  assert.equal(skill.description, "贝塔技能");
  assert.equal(skill.version, "2.0.0");
  assert.match(skill.content, /BETA-BODY-MARKER/);
  assert.equal(skill.data["b.md"], "FROM ROOT B");
});

test("loadSkill：所有根都不存在时抛错（含技能名与根提示）", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  await assert.rejects(() => loader.loadSkill("no-such-skill"), /no-such-skill/);
});

test("loadSkills：部分失败跳过并继续（存在 + 不存在混合），非数组输入抛错", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.loadSkills(["no-such-skill", "skill-alpha", "skill-beta"]);
  assert.deepEqual(skills.map((skill) => skill.name), ["skill-alpha", "skill-beta"]);
  assert.match(skills[0].content, /ALPHA-BODY-MARKER/);

  assert.deepEqual(await loader.loadSkills([]), []);
  await assert.rejects(() => loader.loadSkills("not-an-array"), /必须是数组/);
});

test("loadDataFiles：多根查找命中技能所在根；仅收集 md/txt（跳过 json 与点文件）", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const betaData = await loader.loadDataFiles("skill-beta");
  assert.deepEqual(betaData, { "b.md": "FROM ROOT B" });

  const alphaData = await loader.loadDataFiles("skill-alpha");
  assert.equal(alphaData["notes.md"], "# Notes\nnotes-content");
  assert.equal(alphaData["extra.txt"], "extra-content");
  assert.equal(alphaData["skip.json"], undefined);
  assert.equal(alphaData[".secret.md"], undefined);
});

test("loadDataFiles：同名技能取首个根的 data；无 data 目录/技能不存在返回空对象", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const sharedData = await loader.loadDataFiles("skill-shared");
  assert.deepEqual(sharedData, { "a.md": "FROM ROOT A" });

  // empty-dir 是根 A 下真实存在的目录但没有 data/；no-such-skill 在任何根都不存在
  assert.deepEqual(await loader.loadDataFiles("empty-dir"), {});
  assert.deepEqual(await loader.loadDataFiles("no-such-skill"), {});
});

test("错位身份（Important 回归）：目录名 ≠ metadata.name 时按目录名上架，双名可载且 content/data 配对", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.listAvailableSkills();
  const item = skills.find((skill) => skill.directory === "mismatch-dir");
  assert.ok(item, "mismatch-dir 应被列出");
  assert.equal(item.name, "mismatch-dir");
  assert.equal(item.displayName, "remote-sensing-popsci-video-review");
  assert.equal(item.description, "错位技能");

  // 评审场景回放：列表 name 存入会话后 loadSkills 必须注入内容（修复前此处静默返回 []）
  const injected = await loader.loadSkills([item.name]);
  assert.equal(injected.length, 1);
  assert.match(injected[0].content, /MISMATCH-BODY-MARKER/);

  // 兜底：按 metadata.name 也能加载，且 content 与 data 均与同一目录配对
  const byDir = await loader.loadSkill("mismatch-dir");
  const byMeta = await loader.loadSkill("remote-sensing-popsci-video-review");
  assert.equal(byDir.content, byMeta.content);
  assert.match(byMeta.content, /MISMATCH-BODY-MARKER/);
  assert.doesNotMatch(byDir.content, /name: remote-sensing-popsci-video-review/);
  assert.equal(byDir.data["extra.md"], "FROM MISMATCH DIR");
  assert.equal(byMeta.data["extra.md"], "FROM MISMATCH DIR");
  assert.deepEqual(await loader.loadDataFiles("remote-sensing-popsci-video-review"), { "extra.md": "FROM MISMATCH DIR" });
});

test("parseFrontmatter：CRLF frontmatter 正常解析（name/description 正确，body 不含 ---）", () => {
  const content = "---\r\nname: crlf-skill\r\ndescription: CRLF 技能\r\nversion: 1.2.3\r\ntags: [a, b]\r\n---\r\n\r\n# CRLF Body\r\n\r\nCRLF-BODY-MARKER\r\n";
  const { metadata, body } = parseFrontmatter(content);
  assert.equal(metadata.name, "crlf-skill");
  assert.equal(metadata.description, "CRLF 技能");
  assert.equal(metadata.version, "1.2.3");
  assert.deepEqual(metadata.tags, ["a", "b"]);
  assert.match(body, /CRLF-BODY-MARKER/);
  assert.doesNotMatch(body, /---/);
  assert.doesNotMatch(body, /name: crlf-skill/);
});

test("CRLF 磁盘实况（真实案例 firecrawl 形态）：listAvailableSkills / loadSkill 正常", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.listAvailableSkills();
  const crlf = skills.find((skill) => skill.name === "skill-crlf");
  assert.ok(crlf, "skill-crlf 应被列出");
  assert.equal(crlf.displayName, "");
  assert.equal(crlf.description, "CRLF 技能");
  assert.equal(crlf.version, "1.2.3");

  const loaded = await loader.loadSkill("skill-crlf");
  assert.match(loaded.content, /CRLF-BODY-MARKER/);
  assert.doesNotMatch(loaded.content, /---/);
  assert.doesNotMatch(loaded.content, /description: CRLF 技能/);
});

test("displayName 缺省：metadata.name 与目录名一致 / 无 frontmatter 时为空串，name 恒为目录名", async () => {
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.listAvailableSkills();

  const alpha = skills.find((skill) => skill.name === "skill-alpha");
  assert.equal(alpha.displayName, "");
  assert.equal(alpha.directory, "skill-alpha");

  const nofm = skills.find((skill) => skill.name === "skill-nofm");
  assert.ok(nofm, "skill-nofm 应被列出");
  assert.equal(nofm.displayName, "");
  assert.equal(nofm.description, "");

  const loaded = await loader.loadSkill("skill-nofm");
  assert.equal(loaded.name, "skill-nofm");
  assert.equal(loaded.description, "");
  assert.match(loaded.content, /NOFM-BODY-MARKER/);
});

test("frontmatter 闭合缺失：按目录名上架、description 空，整段内容（含 ---）作 body（兜底不变）", async () => {
  const loader = new SkillLoader([rootB]);
  const skills = await loader.listAvailableSkills();
  const broken = skills.find((skill) => skill.name === "skill-unclosed");
  assert.ok(broken, "skill-unclosed 应被列出");
  assert.equal(broken.displayName, "");
  assert.equal(broken.description, "");

  const loaded = await loader.loadSkill("skill-unclosed");
  assert.match(loaded.content, /^---/);
  assert.match(loaded.content, /UNCLOSED-BODY-MARKER/);
});

test("符号链接/联接目录（真实案例 ~/.qoder/skills/skill 为 junction）：可上架、双名可载、data 配对", async (t) => {
  if (!symlinkReady) {
    t.skip("当前环境不支持创建目录符号链接");
    return;
  }
  const loader = new SkillLoader([rootA, rootB]);
  const skills = await loader.listAvailableSkills();
  const item = skills.find((skill) => skill.directory === "skill-symlinked");
  assert.ok(item, "符号链接目录应被列出");
  assert.equal(item.name, "skill-symlinked");
  assert.equal(item.displayName, "sym-target-name");

  const byDir = await loader.loadSkill("skill-symlinked");
  assert.match(byDir.content, /SYMLINK-BODY-MARKER/);
  // 兜底扫描需同样穿越符号链接（metadata.name === 请求名）
  const byMeta = await loader.loadSkill("sym-target-name");
  assert.equal(byDir.content, byMeta.content);
  assert.match(byMeta.content, /SYMLINK-BODY-MARKER/);
  assert.equal(byMeta.data["linked.md"], "FROM SYMLINK TARGET");
});

test("parseFrontmatter：块标量 | / > 折叠为单行字符串，空块取空串，块后键值正常解析", () => {
  // description: | + 两行缩进文本 → 逐行 trim 后单空格连接的单行、无 |、无换行残留
  const piped = parseFrontmatter(
    "---\nname: block-skill\ndescription: |\n  第一段描述文字\n  第二段描述文字\nversion: 9.9.9\ntags: [a, b]\n---\n\n# Body"
  );
  assert.equal(piped.metadata.description, "第一段描述文字 第二段描述文字");
  assert.equal(piped.metadata.name, "block-skill");
  assert.equal(piped.metadata.version, "9.9.9");
  assert.deepEqual(piped.metadata.tags, ["a", "b"]);
  assert.doesNotMatch(piped.metadata.description, /[|\n]/);
  assert.equal(piped.metadata.description, piped.metadata.description.trim());

  // description: > 空块 → ""，块后紧跟的 name: x 不被吞、正常解析
  const emptyFolded = parseFrontmatter("---\ndescription: >\nname: after-empty\n---\n\n# Body");
  assert.equal(emptyFolded.metadata.description, "");
  assert.equal(emptyFolded.metadata.name, "after-empty");

  // |- 变体 + CRLF（真实案例 firecrawl 形态：description: | 后跟缩进文本）
  const crlfPiped = parseFrontmatter(
    "---\r\nname: crlf-block\r\ndescription: |-\r\n  CRLF 块标量文本\r\nversion: 1.0.0\r\n---\r\n\r\n# Body"
  );
  assert.equal(crlfPiped.metadata.description, "CRLF 块标量文本");
  assert.equal(crlfPiped.metadata.version, "1.0.0");
});

test("空名防御：loadSkill(\"\") 不误命中根级 SKILL.md（视为不存在），listAvailableSkills 不受影响", async () => {
  const loader = new SkillLoader([rootC]);

  // 修复前 path.join(root, "") 会命中根目录自身、误读根级 SKILL.md；修复后沿用“不存在”语义抛错
  await assert.rejects(() => loader.loadSkill(""), /不存在/);
  await assert.rejects(() => loader.loadSkill("   "), /不存在/);
  await assert.rejects(() => loader.loadSkill(undefined), /不存在/);

  // loadDataFiles 对空名沿用“不存在”语义（返回空对象），不误读根目录
  assert.deepEqual(await loader.loadDataFiles(""), {});

  // 根级 SKILL.md 是文件而非目录：不上架、不可按 name 命中
  const skills = await loader.listAvailableSkills();
  assert.deepEqual(skills.map((skill) => skill.name), ["skill-gamma"]);
  assert.equal(skills[0].description, "伽马技能");
  await assert.rejects(() => loader.loadSkill("root-level-not-a-skill"), /不存在/);

  // 子目录技能（真正的目录级技能）不受影响
  const gamma = await loader.loadSkill("skill-gamma");
  assert.match(gamma.content, /GAMMA-BODY-MARKER/);
  assert.equal(gamma.data["g.md"], "FROM ROOT C");
});
