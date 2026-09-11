const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// Every ordinary web tab owns one persistent Electron partition.  The tab id
// is the identity; names, URLs and list order are deliberately not involved in
// this calculation.  Hashing also keeps arbitrary user supplied ids out of
// filesystem paths and gives Electron a short, stable partition name.
const TAB_SESSION_PARTITION_PREFIX = "persist:personal-workbench-tab-";
const LEGACY_SHARED_PARTITION = "persist:personal-workbench";
const TAB_SESSION_MIGRATION_VERSION = 1;

function normalizeTabId(value) {
  const id = String(value || "").trim();
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) return "";
  return id;
}

function tabSessionKey(tabId) {
  const id = normalizeTabId(tabId);
  if (!id) return "";
  return crypto.createHash("sha256").update(id, "utf8").digest("hex").slice(0, 40);
}

function partitionForTabId(tabId) {
  const key = tabSessionKey(tabId);
  if (!key) return "";
  return `${TAB_SESSION_PARTITION_PREFIX}${key}`;
}

function isTabSessionPartition(value) {
  return typeof value === "string" && value.startsWith(TAB_SESSION_PARTITION_PREFIX)
    && /^[a-f0-9]{40}$/.test(value.slice(TAB_SESSION_PARTITION_PREFIX.length));
}

function isWebTab(tab) {
  return Boolean(tab && (tab.type === "web" || tab.type === "local-web" || !tab.type));
}

function tabIdsFromList(tabs) {
  const ids = [];
  const seen = new Set();
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (!isWebTab(tab)) continue;
    const id = normalizeTabId(tab.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function partitionDirectoryCandidates(sessionData, partition = LEGACY_SHARED_PARTITION) {
  const root = path.resolve(String(sessionData || ""));
  if (!root || root === path.parse(root).root && !String(sessionData || "").trim()) return [];
  const names = [
    partition,
    // Chromium/Electron strips the `persist:` scheme when it maps a
    // partition to `sessionData/Partitions/<name>`.
    partition.replace(/^persist:/, ""),
    partition.replace(/^persist:/, "persist-"),
    encodeURIComponent(partition),
    partition.replace(/[^a-z0-9._-]+/gi, "_")
  ];
  const candidates = [];
  for (const name of names) {
    for (const parent of [path.join(root, "Partitions"), root]) {
      const candidate = path.resolve(parent, name);
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  return candidates;
}

function firstExistingPartitionDirectory(sessionData, partition = LEGACY_SHARED_PARTITION, fsImpl = fs) {
  for (const candidate of partitionDirectoryCandidates(sessionData, partition)) {
    try {
      if (fsImpl.existsSync(candidate) && fsImpl.statSync(candidate).isDirectory()) return candidate;
    } catch {
      // A partially removed/locked candidate is not a usable source.
    }
  }
  return "";
}

function directoryHasEntries(directory, fsImpl = fs) {
  try {
    return fsImpl.readdirSync(directory).length > 0;
  } catch {
    return false;
  }
}

function migrationRootForUserData(userData) {
  return path.join(path.resolve(String(userData || "")), "tab-session-migration");
}

function migrationManifestPath(userData) {
  return path.join(migrationRootForUserData(userData), "migration.json");
}

function migrationSnapshotPath(userData) {
  return path.join(migrationRootForUserData(userData), "legacy-shared-snapshot");
}

function readMigrationManifest(userData, fsImpl = fs) {
  try {
    const value = JSON.parse(fsImpl.readFileSync(migrationManifestPath(userData), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, value, fsImpl = fs) {
  const directory = path.dirname(filePath);
  fsImpl.mkdirSync(directory, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  fsImpl.writeFileSync(tempPath, JSON.stringify(value, null, 2), "utf8");
  try {
    fsImpl.renameSync(tempPath, filePath);
  } catch (error) {
    try { fsImpl.rmSync(tempPath, { force: true }); } catch {}
    throw error;
  }
}

function makeMigrationManifest(input = {}) {
  return {
    version: TAB_SESSION_MIGRATION_VERSION,
    state: String(input.state || "failed"),
    sourcePartition: LEGACY_SHARED_PARTITION,
    sourcePath: String(input.sourcePath || ""),
    snapshotPath: String(input.snapshotPath || ""),
    tabIds: tabIdsFromList(input.tabs),
    copiedTabIds: Array.isArray(input.copiedTabIds) ? input.copiedTabIds.map(normalizeTabId).filter(Boolean) : [],
    skippedTabIds: Array.isArray(input.skippedTabIds) ? input.skippedTabIds.map(normalizeTabId).filter(Boolean) : [],
    error: String(input.error || ""),
    updatedAt: new Date().toISOString()
  };
}

function uniqueTempPath(target, suffix = "tmp") {
  return `${target}.${suffix}-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
}

/**
 * Copy the old shared partition while no Electron session has opened it.
 * The copy is completed in a temporary directory and renamed into place, so an
 * interrupted copy cannot look like a usable snapshot on the next launch.
 */
function snapshotLegacyPartition(options = {}) {
  const fsImpl = options.fsImpl || fs;
  const sessionData = options.sessionData;
  const userData = options.userData;
  const sourcePartition = options.sourcePartition || LEGACY_SHARED_PARTITION;
  const root = migrationRootForUserData(userData);
  const snapshot = migrationSnapshotPath(userData);
  const manifestPath = migrationManifestPath(userData);
  const existing = readMigrationManifest(userData, fsImpl);
  if (existing?.state === "complete" && fsImpl.existsSync(snapshot) && directoryHasEntries(snapshot, fsImpl)) {
    return { ok: true, state: "already-complete", sourcePath: existing.sourcePath || "", snapshotPath: snapshot, manifest: existing };
  }
  // A no-source result is a deliberate first-run decision. Do not discover a
  // later-created shared directory (for example an extension's stale profile)
  // and silently migrate it on a subsequent launch.
  if (existing?.state === "no-source") {
    return { ok: true, state: "no-source", sourcePath: "", snapshotPath: "", manifest: existing };
  }

  const sourcePath = firstExistingPartitionDirectory(sessionData, sourcePartition, fsImpl);
  if (!sourcePath) {
    const manifest = makeMigrationManifest({ ...options, state: "no-source", sourcePath: "", snapshotPath: "", error: "" });
    writeJsonAtomic(manifestPath, manifest, fsImpl);
    return { ok: true, state: "no-source", sourcePath: "", snapshotPath: "", manifest };
  }

  fsImpl.mkdirSync(root, { recursive: true });
  const temporarySnapshot = uniqueTempPath(snapshot);
  try {
    // Only remove a temp path generated by this process.  A completed snapshot
    // is retained and is never overwritten, which makes retries safe.
    try { fsImpl.rmSync(temporarySnapshot, { recursive: true, force: true }); } catch {}
    fsImpl.cpSync(sourcePath, temporarySnapshot, { recursive: true, errorOnExist: true, force: false });
    if (!directoryHasEntries(temporarySnapshot, fsImpl)) throw new Error("旧共享会话快照为空");
    if (fsImpl.existsSync(snapshot)) {
      // Another launch may have completed the snapshot concurrently.
      fsImpl.rmSync(temporarySnapshot, { recursive: true, force: true });
    } else {
      fsImpl.renameSync(temporarySnapshot, snapshot);
    }
    const manifest = makeMigrationManifest({ ...options, state: "complete", sourcePath, snapshotPath: snapshot });
    writeJsonAtomic(manifestPath, manifest, fsImpl);
    return { ok: true, state: "complete", sourcePath, snapshotPath: snapshot, manifest };
  } catch (error) {
    try { fsImpl.rmSync(temporarySnapshot, { recursive: true, force: true }); } catch {}
    const manifest = makeMigrationManifest({ ...options, state: "failed", sourcePath, snapshotPath: "", error: error?.message || String(error) });
    try { writeJsonAtomic(manifestPath, manifest, fsImpl); } catch {}
    return { ok: false, state: "failed", sourcePath, snapshotPath: "", error: manifest.error, manifest };
  }
}

/**
 * Materialise one tab's partition from the completed snapshot. Existing data
 * is treated as in-use and is never overwritten. A copied target is also
 * atomic: Electron cannot observe the temporary directory because this runs
 * before `session.fromPartition` for the tab.
 */
function copySnapshotToTabPartition(options = {}) {
  const fsImpl = options.fsImpl || fs;
  const rawSnapshotPath = String(options.snapshotPath || "").trim();
  const rawTargetPath = String(options.targetPath || "").trim();
  if (!rawSnapshotPath || !rawTargetPath) return { ok: false, state: "invalid-target", error: "迁移目标无效" };
  const snapshotPath = path.resolve(rawSnapshotPath);
  const targetPath = path.resolve(rawTargetPath);
  const snapshotRoot = String(options.allowedSnapshotRoot || "").trim();
  const targetRoot = String(options.allowedTargetRoot || "").trim();
  if (!snapshotRoot || !targetRoot) {
    return { ok: false, state: "invalid-target", error: "迁移路径根目录不能为空" };
  }
  const isContained = (root, candidate) => {
    const base = path.resolve(root);
    return candidate === base || candidate.startsWith(`${base}${path.sep}`);
  };
  if (snapshotPath === targetPath || !isContained(snapshotRoot, snapshotPath) || !isContained(targetRoot, targetPath)) {
    return { ok: false, state: "invalid-target", error: "迁移目标无效" };
  }
  if (!fsImpl.existsSync(snapshotPath) || !directoryHasEntries(snapshotPath, fsImpl)) {
    return { ok: false, state: "missing-snapshot", error: "迁移快照不存在或为空" };
  }
  if (fsImpl.existsSync(targetPath) && directoryHasEntries(targetPath, fsImpl)) {
    return { ok: true, state: "skipped-used", targetPath, copied: false };
  }

  const temporaryTarget = uniqueTempPath(targetPath);
  try {
    fsImpl.mkdirSync(path.dirname(targetPath), { recursive: true });
    try { fsImpl.rmSync(temporaryTarget, { recursive: true, force: true }); } catch {}
    fsImpl.cpSync(snapshotPath, temporaryTarget, { recursive: true, errorOnExist: true, force: false });
    if (fsImpl.existsSync(targetPath) && directoryHasEntries(targetPath, fsImpl)) {
      fsImpl.rmSync(temporaryTarget, { recursive: true, force: true });
      return { ok: true, state: "skipped-used", targetPath, copied: false };
    }
    // The only removal allowed here is an empty, generated target directory.
    // Never replace a directory that contains data from a tab already used.
    if (fsImpl.existsSync(targetPath)) {
      if (directoryHasEntries(targetPath, fsImpl)) {
        fsImpl.rmSync(temporaryTarget, { recursive: true, force: true });
        return { ok: true, state: "skipped-used", targetPath, copied: false };
      }
      fsImpl.rmSync(targetPath, { recursive: true, force: true });
    }
    fsImpl.renameSync(temporaryTarget, targetPath);
    return { ok: true, state: "copied", targetPath, copied: true };
  } catch (error) {
    try { fsImpl.rmSync(temporaryTarget, { recursive: true, force: true }); } catch {}
    return { ok: false, state: "failed", targetPath, copied: false, error: error?.message || String(error) };
  }
}

function planLegacySessionMigration({ tabs = [], sessionData = "", userData = "" } = {}) {
  const ids = tabIdsFromList(tabs);
  const sourcePath = firstExistingPartitionDirectory(sessionData, LEGACY_SHARED_PARTITION);
  return {
    version: TAB_SESSION_MIGRATION_VERSION,
    sourcePartition: LEGACY_SHARED_PARTITION,
    sourcePath,
    snapshotPath: migrationSnapshotPath(userData),
    tabs: ids.map((tabId) => ({ tabId, partition: partitionForTabId(tabId) }))
  };
}

module.exports = {
  TAB_SESSION_MIGRATION_VERSION,
  TAB_SESSION_PARTITION_PREFIX,
  LEGACY_SHARED_PARTITION,
  normalizeTabId,
  tabSessionKey,
  partitionForTabId,
  getPartitionForTabId: partitionForTabId,
  isTabSessionPartition,
  isWebTab,
  tabIdsFromList,
  partitionDirectoryCandidates,
  firstExistingPartitionDirectory,
  directoryHasEntries,
  migrationRootForUserData,
  migrationManifestPath,
  migrationSnapshotPath,
  readMigrationManifest,
  snapshotLegacyPartition,
  copySnapshotToTabPartition,
  planLegacySessionMigration
};
