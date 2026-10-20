// Agent 运维搜索与只读诊断聚合。
"use strict";

const MAX_QUERY_LENGTH = 200;

function cleanText(value) {
  return String(value || "").slice(0, MAX_QUERY_LENGTH).toLocaleLowerCase();
}

function matches(item, query) {
  if (!query) return true;
  try { return JSON.stringify(item).toLocaleLowerCase().includes(query); } catch { return false; }
}

function createAgentSearch({ store, skillLoader, subagentManager, providers, pendingApprovals, budgets, activeRuns } = {}) {
  async function query({ query: rawQuery = "", kinds = [], limit = 50 } = {}) {
    const queryText = cleanText(rawQuery);
    const allowedKinds = new Set(Array.isArray(kinds) ? kinds.map(String) : []);
    const maxItems = Math.max(1, Math.min(200, Number(limit) || 50));
    const results = [];
    const add = (kind, item) => {
      if (allowedKinds.size && !allowedKinds.has(kind)) return;
      if (!matches(item, queryText)) return;
      results.push(item);
    };

    const sessions = typeof store?.listSessions === "function" ? store.listSessions() : [];
    for (const session of Array.isArray(sessions) ? sessions : []) {
      const detail = typeof store.readSession === "function" ? store.readSession(session.id) : null;
      const content = detail?.messages?.map((message) => message.content).join("\n") || "";
      add("session", { kind: "session", id: String(session.id || ""), title: String(session.title || "未命名会话"), snippet: content.slice(0, 500), updatedAt: session.updatedAt || "" });
      if (results.length >= maxItems) return results.slice(0, maxItems);
    }

    const skills = typeof skillLoader?.listAvailableSkills === "function" ? await skillLoader.listAvailableSkills() : [];
    for (const skill of Array.isArray(skills) ? skills : []) {
      add("skill", { kind: "skill", id: String(skill.name || skill.directory || ""), title: String(skill.displayName || skill.name || "Skill"), snippet: String(skill.description || "").slice(0, 500), version: String(skill.version || "") });
      if (results.length >= maxItems) return results.slice(0, maxItems);
    }

    const children = typeof subagentManager?.list === "function"
      ? subagentManager.list({})
      : (typeof store?.listSubagentSessions === "function" ? store.listSubagentSessions({}) : []);
    for (const child of Array.isArray(children) ? children : []) {
      const id = String(child.childRunId || child.id || "");
      add("subagent", { kind: "subagent", id, title: String(child.title || child.task || "子代理任务"), snippet: String(child.summary || child.task || "").slice(0, 500), status: String(child.status || "") });
      if (results.length >= maxItems) return results.slice(0, maxItems);
    }
    return results.slice(0, maxItems);
  }

  function diagnostics() {
    const sessions = typeof store?.listSessions === "function" ? store.listSessions() : [];
    const subagents = typeof store?.listSubagentSessions === "function" ? store.listSubagentSessions({}) : (typeof subagentManager?.list === "function" ? subagentManager.list({}) : []);
    const providerList = typeof providers === "function" ? providers() : (Array.isArray(providers) ? providers : []);
    const approvalList = typeof pendingApprovals === "function" ? pendingApprovals() : (Array.isArray(pendingApprovals) ? pendingApprovals : []);
    const budgetList = typeof budgets === "function" ? budgets() : (Array.isArray(budgets) ? budgets : []);
    const runList = typeof activeRuns === "function" ? activeRuns() : (Array.isArray(activeRuns) ? activeRuns : []);
    return {
      sessions: Array.isArray(sessions) ? sessions.length : 0,
      subagents: Array.isArray(subagents) ? subagents.length : 0,
      providers: Array.isArray(providerList) ? providerList.length : 0,
      pendingApprovals: Array.isArray(approvalList) ? approvalList.length : 0,
      activeRuns: Array.isArray(runList) ? runList.length : 0,
      budgets: Array.isArray(budgetList) ? budgetList.length : 0
    };
  }

  return { query, diagnostics };
}

module.exports = { createAgentSearch };
