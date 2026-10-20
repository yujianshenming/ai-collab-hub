// ============ Agent 工具定义（P2）：9 个核心工具 + 审批配置 ============
"use strict";

/**
 * 工具定义遵循 OpenAI Function Calling 规范
 * 每个工具包含：name, description, parameters (JSON Schema), requires_approval
 */

// ===== 文件操作工具（只读，无需审批）=====

const READ_FILE = {
  name: "read_file",
  description: "读取工作区内文件的完整内容。仅限于项目工作区内的文件。",
  requires_approval: false,
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "文件路径，相对于工作区根目录（例如：src/app.js）"
      }
    },
    required: ["path"]
  }
};

const LIST_DIRECTORY = {
  name: "list_directory",
  description: "列出指定目录下的所有文件和子目录。返回文件名、大小、修改时间等信息。",
  requires_approval: false,
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "目录路径，相对于工作区根目录（例如：src/ 或 . 表示根目录）"
      }
    },
    required: ["path"]
  }
};

const SEARCH_FILES = {
  name: "search_files",
  description: "在指定路径下搜索包含特定文本的文件。支持文本匹配，适合搜索代码或文档内容。",
  requires_approval: false,
  parameters: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "要搜索的文本内容或正则表达式"
      },
      path: {
        type: "string",
        description: "搜索起始路径（例如：src/）。默认为 . 表示整个工作区"
      }
    },
    required: ["pattern"]
  }
};

// ===== 文件修改工具（需要审批）=====

const WRITE_FILE = {
  name: "write_file",
  description: "创建新文件或完全覆盖现有文件。写入前必须说明意图。",
  requires_approval: true,
  approval_scope: "same_dir_this_session",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "文件路径，相对于工作区根目录"
      },
      content: {
        type: "string",
        description: "要写入的完整文件内容"
      }
    },
    required: ["path", "content"]
  }
};

const EDIT_FILE = {
  name: "edit_file",
  description: "精确修改文件中的特定内容。通过匹配 old_content 并替换为 new_content。修改前必须先读取文件。",
  requires_approval: true,
  approval_scope: "same_dir_this_session",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "文件路径，相对于工作区根目录"
      },
      old_content: {
        type: "string",
        description: "要替换的原始内容（必须完全匹配）"
      },
      new_content: {
        type: "string",
        description: "新内容"
      }
    },
    required: ["path", "old_content", "new_content"]
  }
};

// ===== 命令执行工具（需要审批）=====

const EXECUTE_COMMAND = {
  name: "execute_command",
  description: "执行命令行命令（npm、git、python、node 等）。每次执行前必须解释命令作用。",
  requires_approval: true,
  approval_scope: "always",
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "要执行的完整命令（例如：npm test）"
      },
      cwd: {
        type: "string",
        description: "工作目录（可选），相对于工作区根目录。默认为工作区根目录"
      },
      timeout_ms: {
        type: "number",
        minimum: 1,
        maximum: 600000,
        description: "命令超时时间（毫秒），范围 1 秒到 10 分钟"
      }
    },
    required: ["command"]
  },
  allowed_commands: ["npm", "git", "python", "node", "npx"]
};

// ===== Git 工具（部分需要审批）=====

const GIT_STATUS = {
  name: "git_status",
  description: "查看 git 工作区状态，包括已修改、未跟踪的文件。",
  requires_approval: false,
  parameters: {
    type: "object",
    properties: {}
  }
};

const GIT_DIFF = {
  name: "git_diff",
  description: "查看 git 差异。可查看整个工作区或特定文件的改动。",
  requires_approval: false,
  parameters: {
    type: "object",
    properties: {
      file: {
        type: "string",
        description: "文件路径（可选）。如果指定，仅显示该文件的差异"
      }
    }
  }
};

const GIT_COMMIT = {
  name: "git_commit",
  description: "提交已暂存的更改到 git 仓库。需要提供提交消息。",
  requires_approval: true,
  approval_scope: "always",
  parameters: {
    type: "object",
    properties: {
      message: {
        type: "string",
        description: "提交消息，应简洁描述改动内容"
      }
    },
    required: ["message"]
  }
};

// ===== 记忆工具（P3）=====

const WRITE_MEMORY = {
  name: "write_memory",
  description: "写入跨会话记忆。记忆可以跨不同会话保存，帮助 Agent 记住用户偏好、项目知识等。",
  requires_approval: false,
  parameters: {
    type: "object",
    properties: {
      type: {
        type: "string",
        enum: ["user", "project", "task"],
        description: "记忆类型。user: 用户偏好，project: 项目知识，task: 任务记录"
      },
      name: {
        type: "string",
        description: "记忆名称（将转换为 kebab-case），例如：user-coding-style"
      },
      content: {
        type: "string",
        description: "记忆内容（Markdown 格式）"
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "标签数组，用于分类和搜索"
      }
    },
    required: ["type", "name", "content"]
  }
};

// ===== 子代理委派工具（Phase C）：由主进程 manager 执行，不直接暴露任意 IPC =====
const DELEGATE_TASK = {
  name: "delegate_task",
  description: "在受控 profile 下委派一个独立子任务；子任务不能绕过审批或工作区守卫。",
  requires_approval: true,
  approval_scope: "always",
  parameters: {
    type: "object",
    properties: {
      profile: { type: "string", enum: ["researcher", "builder"], description: "由主进程固定的子代理权限 profile" },
      task: { type: "string", minLength: 1, maxLength: 8000, description: "子代理要完成的具体任务" },
      wait: { type: "boolean", default: true, description: "是否等待子代理完成并返回摘要" }
    },
    required: ["profile", "task"]
  }
};


const ALL_TOOLS = [
  READ_FILE,
  LIST_DIRECTORY,
  SEARCH_FILES,
  WRITE_FILE,
  EDIT_FILE,
  EXECUTE_COMMAND,
  GIT_STATUS,
  GIT_DIFF,
  GIT_COMMIT,
  WRITE_MEMORY,
  DELEGATE_TASK
];

/**
 * 获取所有工具定义（用于传递给 LLM）
 * @returns {Array} 工具定义数组，符合 OpenAI function calling 格式
 */
function getToolDefinitions() {
  return ALL_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  }));
}

/**
 * 根据工具名称查找工具定义
 * @param {string} name - 工具名称
 * @returns {object|null} 工具定义对象或 null
 */
function getToolByName(name) {
  return ALL_TOOLS.find((tool) => tool.name === name) || null;
}

/**
 * 检查工具是否需要审批
 * @param {string} name - 工具名称
 * @returns {boolean}
 */
function requiresApproval(name) {
  const tool = getToolByName(name);
  return tool ? tool.requires_approval : false;
}

/**
 * 获取工具的审批范围
 * @param {string} name - 工具名称
 * @returns {string|null} - "same_dir_this_session", "always", 或 null
 */
function getApprovalScope(name) {
  const tool = getToolByName(name);
  return tool?.approval_scope || null;
}

module.exports = {
  ALL_TOOLS,
  getToolDefinitions,
  getToolByName,
  requiresApproval,
  getApprovalScope
};
