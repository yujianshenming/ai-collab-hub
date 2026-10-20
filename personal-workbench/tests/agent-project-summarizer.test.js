// ========== P3 项目摘要生成器单元测试 ==========
// 使用 Node.js 内置 test 模块
"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const { strict: assert } = require("node:assert");
const path = require("path");
const fs = require("fs/promises");
const os = require("os");
const { ProjectSummarizer } = require("../agent-project-summarizer.js");

describe("ProjectSummarizer", () => {
  let tempDir;
  let summarizer;

  beforeEach(async () => {
    summarizer = new ProjectSummarizer();
    // 创建临时测试目录
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "summarizer-test-"));
  });

  afterEach(async () => {
    // 清理临时目录
    if (tempDir) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
      } catch {}
    }
  });

  describe("getProjectName", () => {
    it("应该从 package.json 读取项目名", async () => {
      const packageJson = {
        name: "test-project",
        version: "1.0.0"
      };
      await fs.writeFile(
        path.join(tempDir, "package.json"),
        JSON.stringify(packageJson),
        "utf8"
      );

      const name = await summarizer.getProjectName(tempDir);
      assert.equal(name, "test-project");
    });

    it("找不到 package.json 时应该使用目录名", async () => {
      const name = await summarizer.getProjectName(tempDir);
      assert(typeof name === "string");
      assert(name.length > 0);
    });
  });

  describe("readREADME", () => {
    it("应该读取 README.md", async () => {
      const readmeContent = "# Test Project\n\nThis is a test.";
      await fs.writeFile(path.join(tempDir, "README.md"), readmeContent, "utf8");

      const content = await summarizer.readREADME(tempDir);
      assert.equal(content, readmeContent);
    });

    it("找不到 README 时应该返回空字符串", async () => {
      const content = await summarizer.readREADME(tempDir);
      assert.equal(content, "");
    });

    it("应该限制 README 大小为 2000 字符", async () => {
      const largeContent = "A".repeat(5000);
      await fs.writeFile(path.join(tempDir, "README.md"), largeContent, "utf8");

      const content = await summarizer.readREADME(tempDir);
      assert.equal(content.length, 2000);
    });
  });

  describe("detectLanguages", () => {
    it("应该检测 JavaScript 文件", async () => {
      await fs.writeFile(path.join(tempDir, "test.js"), "console.log('test');", "utf8");

      const languages = await summarizer.detectLanguages(tempDir);
      assert(languages.includes("JavaScript"));
    });

    it("应该检测多种语言", async () => {
      await fs.writeFile(path.join(tempDir, "test.js"), "// js", "utf8");
      await fs.writeFile(path.join(tempDir, "test.py"), "# python", "utf8");

      const languages = await summarizer.detectLanguages(tempDir);
      assert(languages.includes("JavaScript"));
      assert(languages.includes("Python"));
    });

    it("不存在源文件时应该返回空数组", async () => {
      const languages = await summarizer.detectLanguages(tempDir);
      assert.equal(languages.length, 0);
    });
  });

  describe("analyzeStructure", () => {
    it("应该分析目录结构", async () => {
      const srcDir = path.join(tempDir, "src");
      await fs.mkdir(srcDir);
      await fs.writeFile(path.join(srcDir, "index.js"), "// code", "utf8");
      await fs.writeFile(path.join(srcDir, "utils.js"), "// code", "utf8");

      const structure = await summarizer.analyzeStructure(tempDir);
      assert(structure.hasOwnProperty("src"));
      assert.equal(structure.src.files, 2);
    });

    it("应该跳过隐藏目录", async () => {
      const hiddenDir = path.join(tempDir, ".git");
      await fs.mkdir(hiddenDir);
      await fs.writeFile(path.join(hiddenDir, "config"), "config", "utf8");

      const structure = await summarizer.analyzeStructure(tempDir);
      assert(!structure.hasOwnProperty(".git"));
    });
  });

  describe("generateSummary", () => {
    it("应该生成完整的项目摘要", async () => {
      // 设置项目
      await fs.writeFile(
        path.join(tempDir, "package.json"),
        JSON.stringify({ name: "test-app", version: "1.0.0" }),
        "utf8"
      );
      await fs.writeFile(
        path.join(tempDir, "README.md"),
        "# Test App\n\nA test application.",
        "utf8"
      );
      await fs.writeFile(path.join(tempDir, "index.js"), "console.log('test');", "utf8");

      const summary = await summarizer.generateSummary(tempDir);

      assert.equal(summary.name, "test-app");
      assert(Array.isArray(summary.languages));
      assert(summary.readme.includes("Test App"));
      assert(typeof summary.structure === "object");
      assert(Array.isArray(summary.recentFiles));
      assert(typeof summary.gitInfo === "object");
      assert(typeof summary.generatedAt === "string");
    });
  });

  describe("format", () => {
    it("应该格式化为 Markdown", async () => {
      await fs.writeFile(
        path.join(tempDir, "package.json"),
        JSON.stringify({ name: "format-test" }),
        "utf8"
      );
      await fs.writeFile(path.join(tempDir, "index.js"), "// code", "utf8");

      const markdown = await summarizer.format(tempDir);

      assert(markdown.includes("# 项目摘要"));
      assert(markdown.includes("format-test"));
      assert(markdown.includes("技术栈"));
    });
  });

  describe("缓存机制", () => {
    it("应该缓存已生成的摘要", async () => {
      await fs.writeFile(
        path.join(tempDir, "package.json"),
        JSON.stringify({ name: "cache-test" }),
        "utf8"
      );

      const summary1 = await summarizer.generateSummary(tempDir);
      const summary2 = await summarizer.generateSummary(tempDir);

      // 应该返回相同的对象（缓存）
      assert.strictEqual(summary1, summary2);
    });

    it("应该清除缓存", async () => {
      await fs.writeFile(
        path.join(tempDir, "package.json"),
        JSON.stringify({ name: "clear-cache-test" }),
        "utf8"
      );

      const summary1 = await summarizer.generateSummary(tempDir);
      summarizer.clearCache(tempDir);
      const summary2 = await summarizer.generateSummary(tempDir);

      // 应该返回不同的对象（新生成）
      assert.notStrictEqual(summary1, summary2);
      // 但内容相同
      assert.equal(summary1.name, summary2.name);
    });
  });

  describe("错误处理", () => {
    it("不存在的目录应该返回错误信息", async () => {
      const nonExistent = path.join(tempDir, "non-existent");
      const summary = await summarizer.generateSummary(nonExistent);

      assert(summary.hasOwnProperty("error"));
    });
  });
});
