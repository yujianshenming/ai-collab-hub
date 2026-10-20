/**
 * agent-memory-manager.js
 * P3 记忆系统：提供跨会话记忆的读写和检索
 */

const fs = require("fs").promises;
const path = require("path");
const os = require("os");

class MemoryManager {
  /**
   * @param {string} userDataDir - userData 目录路径
   */
  constructor(userDataDir = null) {
    // 默认 userData 目录：操作系统的应用数据目录
    if (!userDataDir) {
      const dataDir = process.env.APPDATA ||
                      path.join(os.homedir(), process.platform === "win32" ? "AppData\\Roaming" : ".config");
      userDataDir = path.join(dataDir, "personal-workbench");
    }

    this.userDataDir = userDataDir;
    this.memoryDir = path.join(userDataDir, "agent-memory");
  }

  /**
   * 确保记忆目录存在
   */
  async ensureMemoryDir() {
    try {
      await fs.mkdir(this.memoryDir, { recursive: true });
    } catch (error) {
      throw new Error(`无法创建记忆目录：${error.message}`);
    }
  }

  /**
   * 获取记忆的目录路径
   * @param {string} type - 记忆类型：user, project, task
   */
  getMemoryTypeDir(type) {
    return path.join(this.memoryDir, type);
  }

  /**
   * 写入记忆
   * @param {string} type - 记忆类型：user, project, task
   * @param {string} name - 记忆名称（kebab-case）
   * @param {string} content - 记忆内容（Markdown）
   * @param {Array<string>} tags - 标签数组
   * @returns {Promise<{success: boolean, id?: string, error?: string}>}
   */
  async writeMemory(type, name, content, tags = []) {
    try {
      if (!["user", "project", "task"].includes(type)) {
        return { success: false, error: `无效的记忆类型：${type}` };
      }

      if (!name || typeof name !== "string") {
        return { success: false, error: "记忆名称不能为空" };
      }

      // 规范化名称为 kebab-case，移除特殊字符
      const normalizedName = name
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");

      if (!normalizedName) {
        return { success: false, error: "记忆名称无效" };
      }

      await this.ensureMemoryDir();

      const typeDir = this.getMemoryTypeDir(type);
      await fs.mkdir(typeDir, { recursive: true });

      const id = `${type}-${normalizedName}`;
      const now = new Date().toISOString();

      // 检查是否已存在（用于更新时获取之前的创建时间）
      let createdAt = now;
      const filePath = path.join(typeDir, `${normalizedName}.md`);
      try {
        const existing = await fs.readFile(filePath, "utf-8");
        const match = existing.match(/^---[\s\S]*?created:\s*(\d{4}-\d{2}-\d{2}T[\d:Z.+-]+)/m);
        if (match) {
          createdAt = match[1];
        }
      } catch {
        // 文件不存在，使用新的时间
      }

      // 构建 Frontmatter
      const frontmatter = [
        "---",
        `id: ${id}`,
        `type: ${type}`,
        `created: ${createdAt}`,
        `updated: ${now}`,
        `tags: [${tags.map((t) => `"${t}"`).join(", ")}]`,
        "---",
      ].join("\n");

      // 组合文件内容
      const fileContent = `${frontmatter}\n\n${content}`;

      await fs.writeFile(filePath, fileContent, "utf-8");

      return {
        success: true,
        id,
        path: filePath,
      };
    } catch (error) {
      return {
        success: false,
        error: `写入记忆失败：${error.message}`,
      };
    }
  }

  /**
   * 解析记忆文件的 Frontmatter
   * @param {string} content - 文件内容
   * @returns {{metadata: object, body: string}}
   */
  parseMemoryFile(content) {
    const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);

    if (!match) {
      return { metadata: {}, body: content };
    }

    const [, frontmatterStr, body] = match;
    const metadata = {};

    // 解析 frontmatter
    const lines = frontmatterStr.split("\n");
    for (const line of lines) {
      const [key, ...valueParts] = line.split(":").map((s) => s.trim());
      let value = valueParts.join(":").trim();

      // 处理 YAML 数组格式
      if (key === "tags") {
        const arrayMatch = value.match(/\[(.*?)\]/);
        if (arrayMatch) {
          value = arrayMatch[1]
            .split(",")
            .map((v) => v.trim().replace(/^["']|["']$/g, ""))
            .filter(Boolean);
        }
      }

      metadata[key] = value;
    }

    return { metadata, body };
  }

  /**
   * 加载记忆（支持过滤）
   * @param {{type?: string, tags?: Array<string>, since?: Date, until?: Date}} filters
   * @returns {Promise<Array<{id: string, type: string, name: string, metadata: object, content: string}>>}
   */
  async loadMemories(filters = {}) {
    try {
      const { type = null, tags = [], since = null, until = null } = filters;

      await this.ensureMemoryDir();

      const memories = [];
      const typesToScan = type ? [type] : ["user", "project", "task"];

      for (const t of typesToScan) {
        const typeDir = this.getMemoryTypeDir(t);

        let entries = [];
        try {
          entries = await fs.readdir(typeDir, { withFileTypes: true });
        } catch {
          // 目录不存在，跳过
          continue;
        }

        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith(".md")) {
            continue;
          }

          const filePath = path.join(typeDir, entry.name);
          const content = await fs.readFile(filePath, "utf-8");
          const { metadata, body } = this.parseMemoryFile(content);

          // 应用过滤条件
          if (tags.length > 0) {
            const memoryTags = metadata.tags || [];
            const hasAllTags = tags.every((tag) =>
              memoryTags.some((mt) => mt.toLowerCase() === tag.toLowerCase())
            );
            if (!hasAllTags) continue;
          }

          if (since || until) {
            const updated = new Date(metadata.updated);
            if (since && updated < since) continue;
            if (until && updated > until) continue;
          }

          const name = entry.name.replace(/\.md$/, "");
          memories.push({
            id: metadata.id || `${t}-${name}`,
            type: t,
            name,
            metadata,
            content: body,
          });
        }
      }

      return memories;
    } catch (error) {
      throw new Error(`加载记忆失败：${error.message}`);
    }
  }

  /**
   * 加载相关记忆（用于会话上下文）
   * 根据项目路径自动决定加载哪些记忆
   * @param {{projectPath?: string, sessionContext?: object}} options
   * @returns {Promise<Array<{id: string, name: string, metadata: object, content: string}>>}
   */
  async loadRelevantMemories(options = {}) {
    try {
      // 加载用户偏好和项目知识
      const allMemories = await this.loadMemories();

      // 按更新时间排序，最近的优先
      allMemories.sort((a, b) => {
        const timeA = new Date(a.metadata.updated || 0);
        const timeB = new Date(b.metadata.updated || 0);
        return timeB - timeA;
      });

      // 限制记忆数量以避免上下文过大
      // 返回最多 20 条相关记忆
      return allMemories.slice(0, 20);
    } catch (error) {
      console.error(`加载相关记忆失败：${error.message}`);
      return [];
    }
  }

  /**
   * 删除记忆
   * @param {string} type - 记忆类型
   * @param {string} name - 记忆名称
   * @returns {Promise<{success: boolean, error?: string}>}
   */
  async deleteMemory(type, name) {
    try {
      const typeDir = this.getMemoryTypeDir(type);
      const filePath = path.join(typeDir, `${name}.md`);

      await fs.unlink(filePath);

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `删除记忆失败：${error.message}`,
      };
    }
  }

  /**
   * 获取记忆列表（统计）
   * @returns {Promise<{total: number, byType: object}>}
   */
  async getMemoriesStats() {
    try {
      const allMemories = await this.loadMemories();

      const stats = {
        total: allMemories.length,
        byType: {
          user: 0,
          project: 0,
          task: 0,
        },
      };

      for (const memory of allMemories) {
        if (stats.byType[memory.type] !== undefined) {
          stats.byType[memory.type]++;
        }
      }

      return stats;
    } catch (error) {
      return {
        total: 0,
        byType: { user: 0, project: 0, task: 0 },
      };
    }
  }
}

module.exports = { MemoryManager };
