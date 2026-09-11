const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const tabSessions = require("../tab-sessions");

function makeFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `personal-workbench-tab-sessions-${name}-`));
  const sessionData = path.join(root, "session-data");
  const userData = path.join(root, "user-data");
  fs.mkdirSync(path.join(sessionData, "Partitions", "personal-workbench"), { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  return { root, sessionData, userData };
}

function removeFixture(fixture) {
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

test("tab partition identity is stable across label, order, and URL changes", () => {
  const first = tabSessions.partitionForTabId("tab-a");
  assert.equal(first, tabSessions.partitionForTabId("tab-a"));
  assert.notEqual(first, tabSessions.partitionForTabId("tab-b"));
  assert.match(first, /^persist:personal-workbench-tab-[a-f0-9]{40}$/);
});

test("legacy partition lookup includes Electron's stripped persist directory", () => {
  const fixture = makeFixture("path");
  try {
    const expected = path.join(fixture.sessionData, "Partitions", "personal-workbench");
    assert.ok(tabSessions.partitionDirectoryCandidates(fixture.sessionData).includes(expected));
    assert.equal(tabSessions.firstExistingPartitionDirectory(fixture.sessionData), expected);
  } finally {
    removeFixture(fixture);
  }
});

test("a no-source migration result freezes the initial tab list", () => {
  const fixture = makeFixture("no-source");
  try {
    fs.rmSync(path.join(fixture.sessionData, "Partitions", "personal-workbench"), { recursive: true, force: true });
    const first = tabSessions.snapshotLegacyPartition({
      sessionData: fixture.sessionData,
      userData: fixture.userData,
      tabs: [{ id: "old-tab", type: "web" }]
    });
    assert.equal(first.state, "no-source");
    fs.mkdirSync(path.join(fixture.sessionData, "Partitions", "personal-workbench"), { recursive: true });
    fs.writeFileSync(path.join(fixture.sessionData, "Partitions", "personal-workbench", "Cookies"), "stale", "utf8");
    const second = tabSessions.snapshotLegacyPartition({
      sessionData: fixture.sessionData,
      userData: fixture.userData,
      tabs: [{ id: "new-tab", type: "web" }]
    });
    assert.equal(second.state, "no-source");
    assert.deepEqual(second.manifest.tabIds, ["old-tab"]);
  } finally {
    removeFixture(fixture);
  }
});

test("an interrupted snapshot leaves no usable partial data and retries", () => {
  const fixture = makeFixture("retry");
  try {
    const source = path.join(fixture.sessionData, "Partitions", "personal-workbench");
    fs.writeFileSync(path.join(source, "Cookies"), "fixture", "utf8");
    let interrupted = true;
    const fsImpl = { ...fs, cpSync(...args) {
      if (interrupted) {
        interrupted = false;
        throw new Error("simulated interruption");
      }
      return fs.cpSync(...args);
    } };
    const failed = tabSessions.snapshotLegacyPartition({
      sessionData: fixture.sessionData,
      userData: fixture.userData,
      tabs: [{ id: "tab-a", type: "web" }],
      fsImpl
    });
    assert.equal(failed.ok, false);
    assert.equal(fs.existsSync(tabSessions.migrationSnapshotPath(fixture.userData)), false);
    const retried = tabSessions.snapshotLegacyPartition({
      sessionData: fixture.sessionData,
      userData: fixture.userData,
      tabs: [{ id: "tab-a", type: "web" }]
    });
    assert.equal(retried.ok, true);
    assert.equal(retried.state, "complete");
    assert.equal(fs.existsSync(path.join(retried.snapshotPath, "Cookies")), true);
  } finally {
    removeFixture(fixture);
  }
});

test("migration never overwrites a partition that already has tab data", () => {
  const fixture = makeFixture("target");
  try {
    const source = path.join(fixture.sessionData, "Partitions", "personal-workbench");
    fs.writeFileSync(path.join(source, "Cookies"), "legacy", "utf8");
    const snapshot = tabSessions.snapshotLegacyPartition({
      sessionData: fixture.sessionData,
      userData: fixture.userData,
      tabs: [{ id: "tab-a", type: "web" }]
    });
    const target = path.join(fixture.sessionData, "Partitions", "personal-workbench-tab-a");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "Cookies"), "new-user-data", "utf8");
    const result = tabSessions.copySnapshotToTabPartition({
      snapshotPath: snapshot.snapshotPath,
      targetPath: target,
      allowedSnapshotRoot: tabSessions.migrationRootForUserData(fixture.userData),
      allowedTargetRoot: path.join(fixture.sessionData, "Partitions")
    });
    assert.equal(result.state, "skipped-used");
    assert.equal(fs.readFileSync(path.join(target, "Cookies"), "utf8"), "new-user-data");
  } finally {
    removeFixture(fixture);
  }
});

test("migration rejects missing roots and paths outside the expected roots", () => {
  assert.equal(tabSessions.copySnapshotToTabPartition({ snapshotPath: "", targetPath: "" }).ok, false);
  assert.equal(tabSessions.copySnapshotToTabPartition({
    snapshotPath: path.resolve("snapshot"),
    targetPath: path.resolve("target"),
    allowedSnapshotRoot: "",
    allowedTargetRoot: ""
  }).ok, false);
});
