// ============ Skill 导入库（M1-F5）：隔离存储、结构校验与生命周期管理 ============
"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const JSZip = require("jszip");
const { parseFrontmatter } = require("./agent-skill-loader.js");

const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ALLOWED_TOP_LEVEL_NAMES = new Set(["SKILL.md", "data", "references", "scripts"]);
const MAX_FILE_BYTES_DEFAULT = 1024 * 1024;
const MAX_TOTAL_BYTES_DEFAULT = 8 * 1024 * 1024;
const MAX_FILES_DEFAULT = 256;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_VERSION_LENGTH = 64;
const MAX_TAGS = 32;
const MAX_TAG_LENGTH = 64;
const ALLOWED_METADATA_KEYS = new Set(["name", "description", "version", "tags"]);

function invalid(error) {
  return { ok: false, error };
}

function isSafeName(name) {
  return typeof name === "string" && SKILL_NAME_PATTERN.test(name);
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function normalizeRelativePath(value) {
  const original = String(value || "").replace(/\\/g, "/");
  if (!original || original.startsWith("/") || /^[A-Za-z]:\//.test(original)) return null;
  const parts = original.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes("\u0000"))) return null;
  return parts.join("/");
}

function validateMetadata(content) {
  const parsed = parseFrontmatter(content);
  if (!parsed.metadata || !isSafeName(parsed.metadata.name)) {
    return invalid("SKILL.md 必须包含合法的 name（仅允许 kebab-case）");
  }
  for (const key of Object.keys(parsed.metadata)) {
    if (!ALLOWED_METADATA_KEYS.has(key)) return invalid(`SKILL.md frontmatter 字段不允许：${key}`);
  }
  const description = parsed.metadata.description === undefined ? "" : parsed.metadata.description;
  if (typeof description !== "string" || description.length > MAX_DESCRIPTION_LENGTH) {
    return invalid("SKILL.md description 不合法或过长");
  }
  const version = parsed.metadata.version === undefined ? "1.0.0" : parsed.metadata.version;
  if (typeof version !== "string" || !version.trim() || version.length > MAX_VERSION_LENGTH) {
    return invalid("SKILL.md version 不合法或过长");
  }
  const tags = parsed.metadata.tags === undefined ? [] : parsed.metadata.tags;
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || tags.some((tag) => typeof tag !== "string" || !tag || tag.length > MAX_TAG_LENGTH)) {
    return invalid("SKILL.md tags 不合法");
  }
  return {
    ok: true,
    metadata: {
      name: parsed.metadata.name,
      description,
      version,
      tags
    }
  };
}

async function lstatOrNull(filePath) {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function buildSkillMetadata(metadata, fileCount) {
  return {
    name: metadata.name,
    description: metadata.description,
    version: metadata.version,
    tags: metadata.tags,
    displayName: "",
    directory: metadata.name,
    source: "imported",
    fileCount
  };
}

function createSkillLibrary({
  baseDir,
  maxFileBytes = MAX_FILE_BYTES_DEFAULT,
  maxTotalBytes = MAX_TOTAL_BYTES_DEFAULT,
  maxFiles = MAX_FILES_DEFAULT
} = {}) {
  if (typeof baseDir !== "string" || !baseDir.trim()) throw new Error("SkillLibrary 需要存储目录");
  const rootDir = path.resolve(baseDir);
  const fileLimit = Number.isFinite(Number(maxFileBytes)) && Number(maxFileBytes) > 0 ? Number(maxFileBytes) : MAX_FILE_BYTES_DEFAULT;
  const totalLimit = Number.isFinite(Number(maxTotalBytes)) && Number(maxTotalBytes) > 0 ? Number(maxTotalBytes) : MAX_TOTAL_BYTES_DEFAULT;
  const filesLimit = Number.isFinite(Number(maxFiles)) && Number(maxFiles) > 0 ? Math.floor(Number(maxFiles)) : MAX_FILES_DEFAULT;

  async function ensureRoot() {
    await fs.mkdir(rootDir, { recursive: true });
  }

  async function collectDirectory(sourceDir) {
    const sourceRoot = path.resolve(sourceDir);
    const sourceStat = await lstatOrNull(sourceRoot);
    if (!sourceStat || !sourceStat.isDirectory() || sourceStat.isSymbolicLink()) return invalid("Skill 来源必须是普通目录");

    const files = [];
    let totalBytes = 0;
    let metadata = null;

    async function visit(currentDir, relativeDir = "") {
      const entries = await fs.readdir(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        const absolute = path.resolve(currentDir, entry.name);
        if (!isInside(sourceRoot, absolute)) return invalid("Skill 路径越界");
        const stat = await fs.lstat(absolute);
        if (stat.isSymbolicLink()) return invalid(`Skill 不允许符号链接：${relative}`);
        if (stat.isDirectory()) {
          const top = relative.split("/")[0];
          if (relativeDir === "" && !ALLOWED_TOP_LEVEL_NAMES.has(entry.name)) return invalid(`Skill 顶层路径不允许：${entry.name}`);
          if (top !== "data" && top !== "references" && top !== "scripts") return invalid(`Skill 路径不允许：${relative}`);
          const nested = await visit(absolute, relative);
          if (!nested.ok) return nested;
          continue;
        }
        if (!stat.isFile()) return invalid(`Skill 文件类型不支持：${relative}`);
        if (files.length >= filesLimit) return invalid(`Skill 文件数量超过上限（${filesLimit}）`);
        if (stat.size > fileLimit) return invalid(`Skill 文件超过大小上限：${relative}`);
        totalBytes += stat.size;
        if (totalBytes > totalLimit) return invalid(`Skill 总大小超过上限（${totalLimit} bytes）`);
        if (relativeDir === "" && entry.name !== "SKILL.md") return invalid(`Skill 顶层文件不允许：${entry.name}`);
        files.push({ absolute, relative, size: stat.size });
        if (relative === "SKILL.md") {
          const content = await fs.readFile(absolute, "utf8");
          const checked = validateMetadata(content);
          if (!checked.ok) return checked;
          metadata = checked.metadata;
        }
      }
      return { ok: true };
    }

    const result = await visit(sourceRoot);
    if (!result.ok) return result;
    if (!metadata) return invalid("Skill 缺少 SKILL.md");
    if (!files.some((file) => file.relative === "SKILL.md")) return invalid("Skill 缺少 SKILL.md");
    return { ok: true, files, metadata, totalBytes };
  }

  async function installCollected(collected) {
    const name = collected.metadata.name;
    if (!isSafeName(name)) return invalid("Skill ID 不合法");
    await ensureRoot();
    const destination = path.join(rootDir, name);
    if (!isInside(rootDir, destination)) return invalid("Skill 目标路径不安全");
    if (await lstatOrNull(destination)) return invalid(`Skill 已存在：${name}`);

    const temporary = path.join(rootDir, `.import-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    try {
      await fs.mkdir(temporary, { recursive: true });
      for (const file of collected.files) {
        const target = path.resolve(temporary, file.relative);
        if (!isInside(temporary, target)) throw new Error("Skill 目标路径越界");
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(file.absolute, target);
      }
      await fs.rename(temporary, destination);
      return { ok: true, skill: buildSkillMetadata(collected.metadata, collected.files.length) };
    } catch (error) {
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      if (error?.code === "EEXIST") return invalid(`Skill 已存在：${name}`);
      return invalid(`导入 Skill 失败：${error?.message || String(error)}`);
    }
  }

  async function importDirectory(sourceDir) {
    try {
      const collected = await collectDirectory(sourceDir);
      if (!collected.ok) return collected;
      return installCollected(collected);
    } catch (error) {
      return invalid(`读取 Skill 失败：${error?.message || String(error)}`);
    }
  }

  async function importZip(zipPath) {
    let staging = "";
    try {
      const stat = await fs.stat(zipPath);
      if (!stat.isFile() || stat.size > totalLimit) return invalid("Skill ZIP 文件超过大小上限或不是普通文件");
      const archive = await JSZip.loadAsync(await fs.readFile(zipPath));
      const files = Object.values(archive.files).filter((entry) => !entry.dir);
      if (!files.length || files.length > filesLimit) return invalid("Skill ZIP 文件数量不合法");
      const normalized = [];
      let topLevel = "";
      let totalBytes = 0;
      for (const entry of files) {
        const rawName = entry.unsafeOriginalName || entry.name;
        const safePath = normalizeRelativePath(rawName);
        if (!safePath) return invalid("Skill ZIP 包含路径穿越或绝对路径");
        const parts = safePath.split("/");
        if (parts.length < 2) return invalid("Skill ZIP 必须包含单一顶层 Skill 目录");
        if (!topLevel) topLevel = parts[0];
        if (parts[0] !== topLevel) return invalid("Skill ZIP 必须包含单一顶层 Skill 目录");
        const relative = parts.slice(1).join("/");
        if (!relative || (relative.split("/")[0] !== "SKILL.md" && !["data", "references", "scripts"].includes(relative.split("/")[0]))) {
          return invalid(`Skill ZIP 路径不允许：${relative}`);
        }
        const uncompressed = Number(entry._data?.uncompressedSize || 0);
        if (uncompressed > fileLimit) return invalid(`Skill ZIP 文件超过大小上限：${relative}`);
        totalBytes += uncompressed;
        if (totalBytes > totalLimit) return invalid(`Skill ZIP 总大小超过上限（${totalLimit} bytes）`);
        normalized.push({ entry, relative });
      }
      staging = await fs.mkdtemp(path.join(os.tmpdir(), "agent-skill-import-"));
      for (const item of normalized) {
        const target = path.resolve(staging, item.relative);
        if (!isInside(staging, target)) return invalid("Skill ZIP 目标路径越界");
        await fs.mkdir(path.dirname(target), { recursive: true });
        const content = await item.entry.async("nodebuffer");
        if (content.length > fileLimit) return invalid(`Skill ZIP 文件超过大小上限：${item.relative}`);
        await fs.writeFile(target, content, { flag: "wx" });
      }
      return await importDirectory(staging);
    } catch (error) {
      return invalid(`读取 Skill ZIP 失败：${error?.message || String(error)}`);
    } finally {
      if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function importSkill(sourcePath) {
    if (typeof sourcePath !== "string" || !sourcePath.trim()) return invalid("未指定 Skill 来源");
    const resolved = path.resolve(sourcePath);
    try {
      const stat = await fs.lstat(resolved);
      if (stat.isSymbolicLink()) return invalid("Skill 来源不允许符号链接");
      if (stat.isDirectory()) return importDirectory(resolved);
      if (stat.isFile() && path.extname(resolved).toLowerCase() === ".zip") return importZip(resolved);
      return invalid("Skill 来源必须是目录或 ZIP 文件");
    } catch (error) {
      return invalid(`Skill 来源不可读：${error?.message || String(error)}`);
    }
  }

  async function listImportedSkills() {
    await ensureRoot();
    const entries = await fs.readdir(rootDir, { withFileTypes: true });
    const skills = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || !entry.isDirectory() || !isSafeName(entry.name)) continue;
      const skillPath = path.join(rootDir, entry.name, "SKILL.md");
      try {
        const stat = await fs.lstat(skillPath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const content = await fs.readFile(skillPath, "utf8");
        const checked = validateMetadata(content);
        if (!checked.ok || checked.metadata.name !== entry.name) continue;
        const files = await collectDirectory(path.join(rootDir, entry.name));
        if (!files.ok) continue;
        skills.push(buildSkillMetadata(checked.metadata, files.files.length));
      } catch {
        // 忽略损坏的导入目录，保留其他 Skill 可用
      }
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function removeSkill(name) {
    if (!isSafeName(name)) return invalid("Skill ID 不合法");
    const target = path.join(rootDir, name);
    if (!isInside(rootDir, target)) return invalid("Skill 目标路径不安全");
    try {
      const stat = await fs.lstat(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return invalid("Skill 目标不是安全目录");
      await fs.rm(target, { recursive: true, force: false });
      return { ok: true, name };
    } catch (error) {
      if (error?.code === "ENOENT") return invalid("Skill 不存在");
      return invalid(`删除 Skill 失败：${error?.message || String(error)}`);
    }
  }

  return Object.freeze({
    rootDir,
    importSkill,
    listImportedSkills,
    removeSkill
  });
}

module.exports = {
  SKILL_NAME_PATTERN,
  createSkillLibrary
};
