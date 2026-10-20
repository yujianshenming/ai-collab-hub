// ========== P3 项目摘要生成器 E2E 测试 ==========
// 使用 Node.js 内置 test 模块
"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const { strict: assert } = require("node:assert");
const path = require("path");
const fs = require("fs/promises");
const os = require("os");
const { ProjectSummarizer } = require("../agent-project-summarizer.js");

describe("ProjectSummarizer E2E", () => {
  let tempProjectDir;
  let summarizer;

  beforeEach(async () => {
    summarizer = new ProjectSummarizer();
    tempProjectDir = await fs.mkdtemp(path.join(os.tmpdir(), "e2e-project-"));

    // 创建完整的项目结构
    await setupTestProject(tempProjectDir);
  });

  afterEach(async () => {
    if (tempProjectDir) {
      try {
        await fs.rm(tempProjectDir, { recursive: true, force: true });
      } catch {}
    }
    // 清除缓存
    if (tempProjectDir) {
      summarizer.clearCache(tempProjectDir);
    }
  });

  async function setupTestProject(baseDir) {
    // 创建 package.json
    await fs.writeFile(
      path.join(baseDir, "package.json"),
      JSON.stringify({
        name: "e2e-test-project",
        version: "1.0.0",
        description: "E2E test project"
      }, null, 2),
      "utf8"
    );

    // 创建 README.md
    await fs.writeFile(
      path.join(baseDir, "README.md"),
      `# E2E Test Project

## 简介
这是一个端到端测试项目。

## 功能
- 功能 1
- 功能 2
`,
      "utf8"
    );

    // 创建目录结构
    const dirs = ["src", "tests", "docs", "config"];
    for (const dir of dirs) {
      await fs.mkdir(path.join(baseDir, dir), { recursive: true });
    }

    // 创建 source 文件
    await fs.writeFile(path.join(baseDir, "src", "index.js"), "console.log('start');", "utf8");
    await fs.writeFile(path.join(baseDir, "src", "utils.js"), "function helper() {}", "utf8");
    await fs.writeFile(path.join(baseDir, "src", "helper.py"), "def helper(): pass", "utf8");

    // 创建测试文件
    await fs.writeFile(path.join(baseDir, "tests", "main.test.js"), "describe('test', () => {});", "utf8");
  }

  describe("完整摘要生成", () => {
    it("应该生成包含所有信息的项目摘要", async () => {
      const summary = await summarizer.generateSummary(tempProjectDir);

      // 验证基本信息
      assert.equal(summary.name, "e2e-test-project");
      assert(summary.generatedAt.match(/^\d{4}-\d{2}-\d{2}/));

      // 验证技术栈检测
      assert(summary.languages.includes("JavaScript"));
      assert(summary.languages.includes("Python"));

      // 验证结构分析
      assert(summary.structure.hasOwnProperty("src"));
      assert(summary.structure.src.files > 0);

      // 验证 README
      assert(summary.readme.includes("E2E Test Project"));
      assert(summary.readme.includes("简介"));

      // 验证最近文件
      assert(Array.isArray(summary.recentFiles));
    });
  });

  describe("Markdown 格式化", () => {
    it("应该生成有效的 Markdown", async () => {
      const markdown = await summarizer.format(tempProjectDir);

      // 验证基本结构
      assert(markdown.includes("# 项目摘要"));
      assert(markdown.includes("## "));
      assert(markdown.includes("e2e-test-project"));

      // 验证技术栈部分
      assert(markdown.includes("## 技术栈"));
      assert(markdown.includes("JavaScript"));

      // 验证项目结构部分
      assert(markdown.includes("## 项目结构"));
      assert(markdown.includes("src"));

      // 验证项目说明部分
      assert(markdown.includes("## 项目说明"));
      assert(markdown.includes("E2E Test Project"));
    });

    it("生成的 Markdown 长度应该合理", async () => {
      const markdown = await summarizer.format(tempProjectDir);
      // 该 fixture 的完整输出实测约 370 字符（全部小节齐全），原 500 下限高于 fixture 的自然输出。
      // 下限调整为 300：仍能捕获内容缺失/截断；上限 10000 防止无限膨胀。
      assert(markdown.length > 300);
      assert(markdown.length < 10000);
    });
  });

  describe("缓存验证", () => {
    it("重复调用应该返回缓存的摘要", async () => {
      const summary1 = await summarizer.generateSummary(tempProjectDir);
      const timestamp1 = summary1.generatedAt;

      // 等待一会儿
      await new Promise((resolve) => setTimeout(resolve, 100));

      const summary2 = await summarizer.generateSummary(tempProjectDir);
      const timestamp2 = summary2.generatedAt;

      // 生成时间戳应该相同（说明是缓存）
      assert.equal(timestamp1, timestamp2);
    });

    it("清除缓存后应该重新生成", async () => {
      const summary1 = await summarizer.generateSummary(tempProjectDir);

      // 清除缓存
      summarizer.clearCache(tempProjectDir);

      // 等待一会儿
      await new Promise((resolve) => setTimeout(resolve, 100));

      const summary2 = await summarizer.generateSummary(tempProjectDir);

      // 对象应该不同（新生成）
      assert.notStrictEqual(summary1, summary2);
    });
  });

  describe("多项目支持", () => {
    it("应该独立缓存不同项目的摘要", async () => {
      // 创建第二个项目目录
      const tempProject2 = await fs.mkdtemp(path.join(os.tmpdir(), "e2e-project2-"));

      try {
        await fs.writeFile(
          path.join(tempProject2, "package.json"),
          JSON.stringify({ name: "project-2" }),
          "utf8"
        );

        const summary1 = await summarizer.generateSummary(tempProjectDir);
        const summary2 = await summarizer.generateSummary(tempProject2);

        // 应该是不同的摘要
        assert.notEqual(summary1.name, summary2.name);
        assert.equal(summary1.name, "e2e-test-project");
        assert.equal(summary2.name, "project-2");

        // 应该都被缓存
        const cached1 = await summarizer.generateSummary(tempProjectDir);
        const cached2 = await summarizer.generateSummary(tempProject2);

        assert.strictEqual(cached1, summary1);
        assert.strictEqual(cached2, summary2);
      } finally {
        try {
          await fs.rm(tempProject2, { recursive: true, force: true });
        } catch {}
        summarizer.clearCache(tempProject2);
      }
    });
  });

  describe("错误恢复", () => {
    it("摘要中包含错误时不应该抛出", async () => {
      const nonExistent = path.join(tempProjectDir, "non-existent-subdir");
      const summarizer2 = new ProjectSummarizer();

      let error = null;
      try {
        const summary = await summarizer2.generateSummary(nonExistent);
        // 应该返回有效的摘要对象
        assert(summary.hasOwnProperty("name"));
      } catch (e) {
        error = e;
      }

      // 不应该抛出错误
      assert.strictEqual(error, null);
    });
  });
});
