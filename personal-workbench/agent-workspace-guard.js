// ============ 工作区守卫（P2）：路径验证与安全防护 ============
"use strict";

const path = require("path");

/**
 * WorkspaceGuard - 防止 Agent 访问工作区外的文件和敏感文件
 *
 * 核心安全机制：
 * 1. 防止路径穿越攻击（../../etc/passwd）
 * 2. 禁止访问敏感文件（.env, .git/config 等）
 * 3. 所有路径必须在工作区根目录（可多个）内
 */
class WorkspaceGuard {
  /**
   * @param {string|string[]} rootOrRoots - 工作区根目录（单个路径或路径数组）
   */
  constructor(rootOrRoots) {
    const inputRoots = Array.isArray(rootOrRoots) ? rootOrRoots : [rootOrRoots];

    if (inputRoots.length === 0) {
      throw new Error("WorkspaceGuard: 工作区根目录不能为空");
    }

    // 规范化根目录路径（统一斜杠）并按解析结果去重
    const roots = [];
    for (const root of inputRoots) {
      if (!root || typeof root !== "string") {
        throw new Error("WorkspaceGuard: 工作区根目录不能为空");
      }
      const resolved = path.resolve(root);
      if (!roots.includes(resolved)) {
        roots.push(resolved);
      }
    }

    this.roots = roots;
    this.root = roots[0]; // 首根（兼容既有单根调用）
  }

  /**
   * 判断解析后的路径是否位于某个根内（含根本身）
   * 必须带分隔符边界，杜绝 root-other 兄弟目录穿透
   * @param {string} resolved - 已解析的绝对路径
   * @param {string} root - 已解析的根目录
   * @returns {boolean}
   */
  _isInsideRoot(resolved, root) {
    if (resolved === root) {
      return true;
    }
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return resolved.startsWith(prefix);
  }

  /**
   * 验证并解析目标路径
   * @param {string} targetPath - 要访问的路径（相对或绝对）
   * @returns {string} 安全的绝对路径
   * @throws {Error} 如果路径非法或不安全
   */
  validatePath(targetPath) {
    if (!targetPath || typeof targetPath !== "string") {
      throw new Error("路径不能为空");
    }

    // 1. 解析为绝对路径（相对路径基于首根目录）
    const resolved = path.resolve(this.root, targetPath);

    // 2. 防止路径穿越：确保解析后的路径仍落在任一根内
    const inside = this.roots.some((root) => this._isInsideRoot(resolved, root));
    if (!inside) {
      throw new Error(`路径穿越攻击被拒绝: ${targetPath} 试图访问工作区外的文件`);
    }

    // 3. 防止访问敏感文件
    const normalized = resolved.toLowerCase().replace(/\\/g, "/");
    const forbiddenPatterns = [
      "/.env",           // 环境变量文件
      ".env.",           // .env.local, .env.production 等
      "/.git/config",    // Git 配置（可能包含凭据）
      "/.git/credentials",
      "/.ssh/",          // SSH 密钥
      "/id_rsa",
      "/id_ed25519",
      "/.aws/",          // AWS 凭据
      "/.docker/config.json", // Docker 凭据
      "/npm-debug.log",  // 可能包含敏感信息的日志
      "/.npmrc"          // npm 配置（可能包含 token）
    ];

    for (const pattern of forbiddenPatterns) {
      if (normalized.includes(pattern.toLowerCase())) {
        throw new Error(`禁止访问敏感文件: ${path.basename(targetPath)}`);
      }
    }

    // 4. 返回安全的绝对路径
    return resolved;
  }

  /**
   * 检查路径是否在工作区内（不抛出异常）
   * @param {string} targetPath - 要检查的路径
   * @returns {boolean}
   */
  isPathSafe(targetPath) {
    try {
      this.validatePath(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 获取首个工作区根目录（兼容既有单根调用）
   * @returns {string}
   */
  getRoot() {
    return this.root;
  }

  /**
   * 获取全部工作区根目录（返回副本）
   * @returns {string[]}
   */
  getRoots() {
    return [...this.roots];
  }

  /**
   * 验证命令是否在白名单内
   * @param {string} command - 完整命令字符串
   * @returns {{allowed: boolean, reason?: string}}
   */
  validateCommand(command) {
    const capabilities = {
      npm: ["install", "test", "run", "ci", "start", "build", "list", "-v", "--version"],
      git: ["status", "diff", "log", "show", "add", "commit", "checkout", "branch", "push", "pull", "--version"],
      python: ["-m", "--version", "-V"],
      node: ["--version", "-v", "--help"],
      npx: ["--version", "-v"],
    };
    const raw = String(command || "").trim();
    if (!raw) {
      return { allowed: false, reason: "命令不能为空" };
    }

    // executeCommand 通过 PowerShell 启动；禁止把一个工具调用变成多条 shell 命令。
    if (/[\r\n|;&<>`]|&&|\|\||\$\(/.test(raw)) {
      return { allowed: false, reason: "命令语法不安全：不允许命令串联、管道、重定向或命令替换" };
    }

    // 仅做参数边界解析，不执行 shell 展开；引号必须成对出现。
    const parts = [];
    const tokenPattern = /"(?:[^"\\]|\\.)*"|'[^']*'|[^\s]+/g;
    let match;
    let consumed = 0;
    while ((match = tokenPattern.exec(raw))) {
      if (/\S/.test(raw.slice(consumed, match.index))) {
        return { allowed: false, reason: "命令语法不安全：参数引号或空白不合法" };
      }
      parts.push(match[0].replace(/^("|' )|("|' )$/g, ""));
      consumed = tokenPattern.lastIndex;
    }
    if (/\S/.test(raw.slice(consumed)) || !parts.length) {
      return { allowed: false, reason: "命令语法不安全：参数引号或空白不合法" };
    }
    // 上面的兼容性 trim 不处理普通成对引号，显式去除两端引号。
    for (let index = 0; index < parts.length; index += 1) {
      const token = parts[index];
      if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
        parts[index] = token.slice(1, -1);
      }
    }

    const executable = String(parts[0] || "").toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(capabilities, executable)) {
      return {
        allowed: false,
        reason: `命令 "${parts[0] || ""}" 不在白名单内。允许的命令：${Object.keys(capabilities).join(", ")}`,
      };
    }

    const args = parts.slice(1);
    const allowedSubcommands = capabilities[executable];
    const first = args[0] || "";

    if (executable === "node" || executable === "python") {
      if (["--version", "-v", "--help", "-V"].includes(first)) return { allowed: true };
      if (executable === "python" && first === "-m" && args[1] && !args[1].startsWith("-")) return { allowed: true };
      if (!first || first.startsWith("-")) {
        return { allowed: false, reason: `${executable} 不允许该执行参数；只能执行工作区内脚本或版本/帮助命令` };
      }
      if (path.isAbsolute(first) || path.win32.isAbsolute(first)) {
        return { allowed: false, reason: `${executable} 只能执行工作区内脚本，不允许绝对路径` };
      }
      const scriptPath = path.resolve(this.root, first);
      if (!this.roots.some((root) => this._isInsideRoot(scriptPath, root))) {
        return { allowed: false, reason: `${executable} 只能执行工作区内脚本，不允许工作区外路径` };
      }
      return { allowed: true };
    }

    if (!allowedSubcommands.includes(first)) {
      return {
        allowed: false,
        reason: `${executable} 命令只允许这些子命令：${allowedSubcommands.join(", ")}`,
      };
    }

    return { allowed: true };
  }
}

module.exports = { WorkspaceGuard };
