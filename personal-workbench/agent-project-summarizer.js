// ========== P3 项目摘要生成器 ==========
// 自动生成项目概览，注入 Agent 系统提示
"use strict";

const fs = require("fs/promises");
const path = require("path");
const { execSync } = require("child_process");

class ProjectSummarizer {
  constructor(maxDepth = 3) {
    this.maxDepth = maxDepth;
    this.cache = new Map();
  }

  // 主入口：生成完整摘要
  async generateSummary(workspaceRoot) {
    try {
      const cacheKey = `summary:${workspaceRoot}`;
      if (this.cache.has(cacheKey)) {
        return this.cache.get(cacheKey);
      }

      // 根目录不存在时显式返回 error：各子步骤均吞错兜底，若不在此校验将永不暴露该状态
      try {
        const stat = await fs.stat(workspaceRoot);
        if (!stat.isDirectory()) {
          throw new Error(`不是目录: ${workspaceRoot}`);
        }
      } catch (statError) {
        return this.buildErrorSummary(workspaceRoot, statError);
      }

      const summary = {
        name: await this.getProjectName(workspaceRoot),
        languages: await this.detectLanguages(workspaceRoot),
        structure: await this.analyzeStructure(workspaceRoot),
        readme: await this.readREADME(workspaceRoot),
        recentFiles: await this.getRecentFiles(workspaceRoot),
        gitInfo: await this.getGitInfo(workspaceRoot),
        generatedAt: new Date().toISOString()
      };

      this.cache.set(cacheKey, summary);
      return summary;
    } catch (error) {
      console.error("生成项目摘要失败:", error);
      return this.buildErrorSummary(workspaceRoot, error);
    }
  }

  // 错误兜底摘要（不写缓存，允许目录恢复后重试）
  buildErrorSummary(workspaceRoot, error) {
    return {
      name: path.basename(workspaceRoot),
      languages: [],
      structure: {},
      readme: "",
      recentFiles: [],
      gitInfo: {},
      generatedAt: new Date().toISOString(),
      error: error?.message || String(error)
    };
  }

  // 获取项目名称
  async getProjectName(workspaceRoot) {
    try {
      const packageJsonPath = path.join(workspaceRoot, "package.json");
      const content = await fs.readFile(packageJsonPath, "utf8");
      const pkg = JSON.parse(content);
      return pkg.name || path.basename(workspaceRoot);
    } catch {
      return path.basename(workspaceRoot);
    }
  }

  // 检测项目语言
  async detectLanguages(workspaceRoot) {
    const languages = new Set();
    const extensions = {
      ".js": "JavaScript",
      ".ts": "TypeScript",
      ".jsx": "React",
      ".tsx": "React+TS",
      ".py": "Python",
      ".go": "Go",
      ".java": "Java",
      ".rs": "Rust",
      ".cpp": "C++",
      ".c": "C",
      ".rb": "Ruby",
      ".php": "PHP",
      ".swift": "Swift",
      ".kt": "Kotlin",
      ".cs": "C#"
    };

    try {
      const files = await this.walkDir(workspaceRoot, 2);
      for (const file of files) {
        const ext = path.extname(file);
        if (extensions[ext]) {
          languages.add(extensions[ext]);
        }
      }
    } catch {}

    return Array.from(languages).slice(0, 5);
  }

  // 分析项目结构
  async analyzeStructure(workspaceRoot) {
    try {
      const structure = {};
      const dirs = await fs.readdir(workspaceRoot, { withFileTypes: true });

      for (const dir of dirs.slice(0, 10)) {
        if (dir.isDirectory() && !dir.name.startsWith(".")) {
          const subPath = path.join(workspaceRoot, dir.name);
          try {
            const files = await fs.readdir(subPath);
            const fileCount = files.length;
            structure[dir.name] = {
              type: "directory",
              files: fileCount,
              description: `包含 ${fileCount} 个文件`
            };
          } catch {}
        }
      }

      return structure;
    } catch {
      return {};
    }
  }

  // 读取 README
  async readREADME(workspaceRoot) {
    const readmeFiles = ["README.md", "readme.md", "README.txt", "readme.txt"];

    for (const filename of readmeFiles) {
      try {
        const filePath = path.join(workspaceRoot, filename);
        const content = await fs.readFile(filePath, "utf8");
        // 限制大小 2000 字符
        return content.slice(0, 2000);
      } catch {}
    }

    return "";
  }

  // 获取最近编辑的文件
  async getRecentFiles(workspaceRoot) {
    try {
      const files = await this.walkDir(workspaceRoot, 3);
      const fileStats = [];

      for (const file of files.slice(0, 20)) {
        try {
          const stat = await fs.stat(file);
          fileStats.push({
            path: path.relative(workspaceRoot, file),
            mtime: stat.mtime.getTime()
          });
        } catch {}
      }

      // 按修改时间排序
      return fileStats
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 10)
        .map((f) => f.path);
    } catch {
      return [];
    }
  }

  // 获取 Git 信息
  async getGitInfo(workspaceRoot) {
    const result = {
      branch: "",
      lastCommit: "",
      lastAuthor: "",
      totalCommits: 0
    };

    try {
      // 获取当前分支
      result.branch = execSync("git rev-parse --abbrev-ref HEAD", {
        cwd: workspaceRoot,
        encoding: "utf8"
      }).trim();

      // 获取最后一次提交信息
      const log = execSync("git log -1 --pretty=format:%B", {
        cwd: workspaceRoot,
        encoding: "utf8"
      }).trim();
      result.lastCommit = log.slice(0, 200);

      // 获取最后一次提交作者
      result.lastAuthor = execSync("git log -1 --pretty=format:%an", {
        cwd: workspaceRoot,
        encoding: "utf8"
      }).trim();

      // 获取总提交数
      result.totalCommits = parseInt(
        execSync("git rev-list --count HEAD", {
          cwd: workspaceRoot,
          encoding: "utf8"
        }).trim()
      );
    } catch {
      // Git 命令失败，返回空信息
    }

    return result;
  }

  // 递归遍历目录
  async walkDir(dir, maxDepth, currentDepth = 0) {
    const files = [];
    if (currentDepth >= maxDepth) return files;

    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        // 跳过隐藏目录和常见的排除目录
        if (entry.name.startsWith(".") || ["node_modules", "dist", "build"].includes(entry.name)) {
          continue;
        }

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...(await this.walkDir(fullPath, maxDepth, currentDepth + 1)));
        } else {
          files.push(fullPath);
        }
      }
    } catch {}

    return files;
  }

  // 格式化为 Markdown
  async format(workspaceRoot) {
    const summary = await this.generateSummary(workspaceRoot);

    let markdown = `# 项目摘要\n\n`;
    markdown += `**项目**: ${summary.name}\n`;
    markdown += `**生成时间**: ${summary.generatedAt}\n\n`;

    if (summary.languages.length > 0) {
      markdown += `## 技术栈\n${summary.languages.map((lang) => `- ${lang}`).join("\n")}\n\n`;
    }

    if (Object.keys(summary.structure).length > 0) {
      markdown += `## 项目结构\n`;
      for (const [dir, info] of Object.entries(summary.structure)) {
        markdown += `- **${dir}**: ${info.description}\n`;
      }
      markdown += "\n";
    }

    if (summary.readme) {
      markdown += `## 项目说明\n${summary.readme}\n\n`;
    }

    if (summary.recentFiles.length > 0) {
      markdown += `## 最近编辑的文件\n${summary.recentFiles.map((f) => `- ${f}`).join("\n")}\n\n`;
    }

    if (Object.keys(summary.gitInfo).length > 0 && summary.gitInfo.branch) {
      markdown += `## Git 信息\n`;
      markdown += `- **分支**: ${summary.gitInfo.branch}\n`;
      markdown += `- **总提交数**: ${summary.gitInfo.totalCommits}\n`;
      if (summary.gitInfo.lastAuthor) markdown += `- **最后提交者**: ${summary.gitInfo.lastAuthor}\n`;
      if (summary.gitInfo.lastCommit) markdown += `- **最后提交**: ${summary.gitInfo.lastCommit}\n`;
    }

    return markdown;
  }

  // 清除缓存
  clearCache(workspaceRoot) {
    const cacheKey = `summary:${workspaceRoot}`;
    this.cache.delete(cacheKey);
  }
}

module.exports = { ProjectSummarizer };
