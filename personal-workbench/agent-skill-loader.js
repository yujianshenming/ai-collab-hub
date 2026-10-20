// ============ Skill 加载器（P3/M1-F5）：从多个技能根目录加载领域知识文件 ============
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * 解析 Markdown frontmatter（行尾容忍 LF / CRLF；真实案例：~/.agents/skills/firecrawl/SKILL.md 为 CRLF）
 * 支持简单键值对与 YAML 块标量（|、|-、>、>-、|+ 等，真实案例：firecrawl 的 description: |）
 * 闭合缺失时不匹配：metadata 为空、整段内容（含 ---）按 body 返回（兜底行为不变）
 * @param {string} content - 文件内容
 * @returns {{metadata: Record<string, any>, body: string}}
 */
function parseFrontmatter(content) {
  const frontmatterRegex = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
  const match = content.match(frontmatterRegex);

  if (!match) {
    return { metadata: {}, body: content };
  }

  const [, frontmatterStr, body] = match;
  const metadata = {};

  // 简单的 YAML 解析（仅支持键值对 + 块标量）；逐行右端 trim \r，兼容 CRLF
  const lines = frontmatterStr.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;

    const key = line.slice(0, colonIdx).trim();
    let value = line.slice(colonIdx + 1).trim();

    // 处理 YAML 块标量（|、|-、>、>-、|+ 等）：收集后续缩进行，逐行 trim 后单空格连接为一行
    // 块为空 → 取 ""；缩进块结束（遇到非缩进行）后继续正常解析，不吞行
    if (/^[|>][-+]?\d*$/.test(value)) {
      const blockLines = [];
      let j = i + 1;
      while (j < lines.length && /^\s/.test(lines[j])) {
        const blockLine = lines[j].replace(/\r$/, "").trim();
        if (blockLine) blockLines.push(blockLine);
        j++;
      }
      metadata[key] = blockLines.join(" ");
      i = j - 1; // 跳过已消费的缩进行，下轮从首个非缩进行继续
      continue;
    }

    // 处理数组
    if (value.startsWith("[") && value.endsWith("]")) {
      value = value
        .slice(1, -1)
        .split(",")
        .map((v) => v.trim().replace(/^["']|["']$/g, ""));
    }
    // 处理字符串
    else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    // 处理布尔值
    else if (value === "true") {
      value = true;
    } else if (value === "false") {
      value = false;
    }
    // 处理数字
    else if (/^\d+$/.test(value)) {
      value = parseInt(value, 10);
    }

    metadata[key] = value;
  }

  return { metadata, body };
}

// 归一化技能根目录：接受 string | string[]；空/非法抛错；每根 path.resolve 后去重
function normalizeRoots(roots) {
  let list;
  if (typeof roots === "string") {
    list = [roots];
  } else if (Array.isArray(roots)) {
    list = roots;
  } else {
    throw new Error("SkillLoader 需要技能根目录（string 或 string[]）");
  }

  const resolved = [];
  for (const item of list) {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error("SkillLoader 技能根目录不能为空");
    }
    const dir = path.resolve(item.trim());
    if (!resolved.includes(dir)) resolved.push(dir);
  }
  if (!resolved.length) {
    throw new Error("SkillLoader 技能根目录不能为空");
  }
  return resolved;
}

class SkillLoader {
  /**
   * @param {string|string[]} roots - 技能根目录（每个根下含 `<name>/SKILL.md`）
   */
  constructor(roots) {
    this.roots = normalizeRoots(roots);
  }

  /**
   * 加载多个 Skill（部分失败跳过并 warn）
   * @param {string[]} skillNames - Skill 名称列表
   * @returns {Promise<Array>}
   */
  async loadSkills(skillNames) {
    if (!Array.isArray(skillNames)) {
      throw new Error("skillNames 必须是数组");
    }

    const skills = [];

    for (const name of skillNames) {
      try {
        const skill = await this.loadSkill(name);
        if (skill) {
          skills.push(skill);
        }
      } catch (err) {
        console.warn(`[SkillLoader] 加载 Skill '${name}' 失败:`, err.message);
        // 继续加载其他 Skill
      }
    }

    return skills;
  }

  /**
   * 加载单个 Skill（身份模型：目录名 = 唯一 ID，主路径按目录名查找）
   * @param {string} name - Skill 目录名（兜底：frontmatter metadata.name 也可命中）
   * @returns {Promise<Object>}
   */
  async loadSkill(name) {
    const skillName = String(name || "").trim();
    const resolved = await this.#resolveSkillDir(skillName);
    if (!resolved) {
      throw new Error(`Skill '${skillName}' 不存在于技能根目录（${this.roots.join(", ")}）`);
    }

    const { metadata, body } = parseFrontmatter(resolved.content);

    // 加载同目录下 data/ 的文件（与解析命中的目录配对，避免多根同名错配）
    const dataFiles = await this.#readDataDir(path.join(resolved.dir, "data"));

    return {
      name: metadata.name || skillName,
      description: metadata.description || "",
      version: metadata.version || "1.0.0",
      tags: metadata.tags || [],
      content: body,
      data: dataFiles
    };
  }

  /**
   * 加载 Skill 的 data/ 目录文件（与 loadSkill 共用同一解析目录 helper，data 与该目录配对）
   * @param {string} name - Skill 目录名（兜底：frontmatter metadata.name 也可命中）
   * @returns {Promise<Record<string, string>>}
   */
  async loadDataFiles(name) {
    const resolved = await this.#resolveSkillDir(String(name || "").trim());
    if (!resolved) return {};
    return this.#readDataDir(path.join(resolved.dir, "data"));
  }

  // 解析技能所在目录（loadSkill 与 loadDataFiles 共用）
  // 主路径：每个根下 <root>/<name>/SKILL.md（name = 目录名）
  // 兜底：扫描各根子目录、读取 frontmatter，metadata.name === name 时用该目录
  //（真实案例：~/.qoder/skills/skill 的 name 为 remote-sensing-popsci-video-review）
  // @returns {Promise<{dir: string, content: string}|null>} content 为 SKILL.md 原文
  async #resolveSkillDir(name) {
    // 空名防御：path.join(root, "") 会命中根目录自身、误读根级 SKILL.md，直接视为不存在
    if (typeof name !== "string" || !name) return null;

    for (const root of this.roots) {
      const skillDir = path.join(root, name);
      try {
        const content = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
        return { dir: skillDir, content };
      } catch {
        // 该根下无此技能目录，继续查下一个根
      }
    }

    for (const root of this.roots) {
      let entries;
      try {
        entries = await fs.readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        // 容忍目录符号链接/联接（Dirent.isDirectory 对链接为 false；真实案例：~/.qoder/skills/skill 为 junction）
        if (entry.name.startsWith(".")) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const skillDir = path.join(root, entry.name);
        let content;
        try {
          content = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
        } catch {
          continue;
        }
        if (parseFrontmatter(content).metadata.name === name) {
          return { dir: skillDir, content };
        }
      }
    }

    return null;
  }

  // 读取某个 data 目录下的 .md/.txt 文件；目录不存在返回空对象
  async #readDataDir(dataDir) {
    const result = {};

    try {
      const files = await fs.readdir(dataDir);

      for (const file of files) {
        if (!file.startsWith(".")) {
          const filePath = path.join(dataDir, file);
          const stat = await fs.stat(filePath);

          if (stat.isFile() && (file.endsWith(".md") || file.endsWith(".txt"))) {
            try {
              const content = await fs.readFile(filePath, "utf8");
              result[file] = content;
            } catch (err) {
              console.warn(`[SkillLoader] 读取文件 '${file}' 失败:`, err.message);
            }
          }
        }
      }
    } catch (err) {
      if (err.code !== "ENOENT") {
        console.warn(`[SkillLoader] 读取 data 目录失败:`, err.message);
      }
    }

    return result;
  }

  /**
   * 列出所有可用的 Skill（扫描每个根下一层 `<dir>/SKILL.md`；同名目录取首个根）
   * 身份模型：目录名 = 唯一 ID（name/directory），metadata.name 与目录名错位时作为 displayName 展示原名
   * @returns {Promise<Array>}
   */
  async listAvailableSkills() {
    const skills = [];
    const seen = new Set();

    for (const root of this.roots) {
      let entries;
      try {
        entries = await fs.readdir(root, { withFileTypes: true });
      } catch (err) {
        if (err.code !== "ENOENT") {
          console.warn(`[SkillLoader] 列出 Skills 失败 (${root}):`, err.message);
        }
        continue;
      }

      for (const entry of entries) {
        // 容忍目录符号链接/联接（Dirent.isDirectory 对链接为 false；真实案例：~/.qoder/skills/skill 为 junction）
        if (entry.name.startsWith(".")) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (seen.has(entry.name)) continue;

        const skillPath = path.join(root, entry.name, "SKILL.md");
        try {
          const stat = await fs.stat(skillPath);
          if (!stat.isFile()) continue;
          const content = await fs.readFile(skillPath, "utf8");
          const { metadata } = parseFrontmatter(content);
          seen.add(entry.name);

          skills.push({
            name: entry.name,
            displayName: typeof metadata.name === "string" && metadata.name && metadata.name !== entry.name ? metadata.name : "",
            description: metadata.description || "",
            version: metadata.version || "1.0.0",
            tags: metadata.tags || [],
            directory: entry.name
          });
        } catch (err) {
          // 忽略不是 Skill 的目录
        }
      }
    }

    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }
}

module.exports = { SkillLoader, parseFrontmatter };
