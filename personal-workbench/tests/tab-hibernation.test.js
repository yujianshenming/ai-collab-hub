"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  getSleepPolicy,
  nextSleepPolicyKey,
  selectTabsToHibernate
} = require("../tab-hibernation.js");

test("enforces O(1) live tab cap even when 50 web tabs are opened", () => {
  const now = 1_000_000;
  const loadedTabs = Array.from({ length: 50 }, (_, i) => ({
    id: `tab-${String(i + 1).padStart(2, "0")}`,
    lastActiveAt: now - (50 - i) * 1000,
    audible: false,
    loading: false,
    keepAwake: false
  }));
  const victims = selectTabsToHibernate({
    loadedTabs,
    visibleIds: ["tab-50"],
    now,
    policyKey: "balanced" // maxLiveTabs = 12 (allows 12 concurrent tabs without reload)
  });
  assert.equal(victims.length, 38, "must hibernate 38 oldest tabs to cap live processes at 12");
  assert.equal(victims[0], "tab-01");
  assert.equal(victims[37], "tab-38");
  assert.ok(!victims.includes("tab-39"));
  assert.ok(!victims.includes("tab-50"));
});

test("never hibernates visible, audible, loading, or keepAwake tabs during auto sweep", () => {
  const now = 10_000_000;
  const loadedTabs = [
    { id: "main", lastActiveAt: 0, audible: false, loading: false, keepAwake: false },
    { id: "split-r", lastActiveAt: 0, audible: false, loading: false, keepAwake: false },
    { id: "music", lastActiveAt: 0, audible: true, loading: false, keepAwake: false },
    { id: "loading", lastActiveAt: 0, audible: false, loading: true, keepAwake: false },
    { id: "pinned", lastActiveAt: 0, audible: false, loading: false, keepAwake: true },
    { id: "idle-old", lastActiveAt: now - 15 * 60 * 1000, audible: false, loading: false, keepAwake: false }
  ];
  const victims = selectTabsToHibernate({
    loadedTabs,
    visibleIds: ["main", "split-r"],
    now,
    policyKey: "eco"
  });
  assert.deepEqual(victims, ["idle-old"]);
});

test("idle tabs past threshold are hibernated even when count is below maxLiveTabs", () => {
  const now = 10_000_000;
  const victims = selectTabsToHibernate({
    loadedTabs: [
      { id: "active", lastActiveAt: now, audible: false, loading: false },
      { id: "stale", lastActiveAt: now - 30 * 60 * 1000 - 1, audible: false, loading: false }
    ],
    visibleIds: ["active"],
    now,
    policyKey: "balanced"
  });
  assert.deepEqual(victims, ["stale"]);
});

test("forceAllHidden discards every hidden non-audible non-loading tab down to zero background load", () => {
  const now = 1_000_000;
  const victims = selectTabsToHibernate({
    loadedTabs: [
      { id: "active", lastActiveAt: now, audible: false, loading: false },
      { id: "bg-1", lastActiveAt: now - 500, audible: false, loading: false },
      { id: "bg-2", lastActiveAt: now - 200, audible: false, loading: false, keepAwake: true },
      { id: "bg-audio", lastActiveAt: now - 900, audible: true, loading: false }
    ],
    visibleIds: ["active"],
    now,
    policyKey: "off",
    forceAllHidden: true
  });
  assert.deepEqual(victims, ["bg-1", "bg-2"]);
});

test("default lossless-resident policy never auto-hibernates even 30 long-idle tabs", () => {
  const now = 100_000_000;
  const loadedTabs = Array.from({ length: 30 }, (_, i) => ({
    id: `session-${i + 1}`,
    lastActiveAt: now - 24 * 60 * 60 * 1000,
    audible: false,
    loading: false,
    keepAwake: false
  }));
  const victims = selectTabsToHibernate({
    loadedTabs,
    visibleIds: ["session-1"],
    now
  });
  assert.deepEqual(victims, []);
});

test("sleep policy cycles cleanly through off -> multi -> balanced -> eco -> off", () => {
  assert.equal(nextSleepPolicyKey("off"), "multi");
  assert.equal(nextSleepPolicyKey("multi"), "balanced");
  assert.equal(nextSleepPolicyKey("balanced"), "eco");
  assert.equal(nextSleepPolicyKey("eco"), "off");
  assert.equal(getSleepPolicy("unknown-key").key, "off");
});
