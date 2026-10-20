// homework-variance-client.js — 批阅引擎 HTTP 客户端（主进程专用，token 不出主进程）。
// 由 main.js 创建；renderer 只能经 IPC 间接调用。baseUrl 为回环服务或测试覆写目标。
function parseContentDispositionFilename(header, fallback) {
  const raw = String(header || "");
  const star = raw.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch { /* 落回普通 filename */ }
  }
  const plain = raw.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plain ? plain[1].trim() : fallback;
}

function createHomeworkVarianceClient({ baseUrl, token, fetchImpl = fetch }) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  if (!root) throw new Error("批阅服务地址未就绪");
  function headers(extra = {}) {
    const result = { ...extra };
    if (token) result["X-Workbench-Token"] = token;
    return result;
  }
  async function jsonRequest(pathname, options = {}) {
    const response = await fetchImpl(`${root}${pathname}`, {
      method: options.method || "GET",
      headers: headers(options.json ? { "Content-Type": "application/json" } : {}),
      body: options.json ? JSON.stringify(options.json) : options.body
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (!response.ok) {
      const message = payload?.detail || payload?.error || `HTTP ${response.status}`;
      throw new Error(typeof message === "string" ? message : JSON.stringify(message));
    }
    return payload;
  }
  return {
    baseUrl: root,
    parseUrl: (payload) => jsonRequest("/api/parse-url", { method: "POST", json: payload }),
    listJobs: () => jsonRequest("/api/jobs"),
    getJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}`),
    startJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/start`, { method: "POST" }),
    cancelJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),
    deleteJob: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
    scoreBreakdown: (jobId, fileIndex) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/score-breakdown?file_index=${encodeURIComponent(fileIndex)}`),
    summary: (jobId) => jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}/summary`),
    getAnalysis: (analysisId) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}`),
    updateAnalysis: (analysisId, rubric) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}`, { method: "PATCH", json: { rubric } }),
    approveAnalysis: (analysisId) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}/approve`, { method: "POST" }),
    syncPreview: (analysisId) => jsonRequest(`/api/analyses/${encodeURIComponent(analysisId)}/sync-preview`, { method: "POST" }),
    createJob: (fields, filePaths) => {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields || {})) {
        if (value !== undefined && value !== null && value !== "") form.append(key, String(value));
      }
      const fs = require("node:fs");
      const path = require("node:path");
      for (const filePath of filePaths || []) {
        const buffer = fs.readFileSync(filePath);
        form.append("files", new Blob([buffer]), path.basename(filePath));
      }
      return jsonRequest("/api/jobs", { method: "POST", body: form });
    },
    createAnalysis: (filePath, url) => {
      const form = new FormData();
      form.append("source_file", new Blob([require("node:fs").readFileSync(filePath)]), require("node:path").basename(filePath));
      form.append("url", String(url || ""));
      return jsonRequest("/api/analyses", { method: "POST", body: form });
    },
    async fetchBytes(pathname, options = {}) {
      const response = await fetchImpl(`${root}${pathname}`, { method: options.method || "GET", headers: headers() });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(text ? `HTTP ${response.status}：${text.slice(0, 300)}` : `HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      return { bytes, filename: parseContentDispositionFilename(response.headers.get("content-disposition"), options.fallbackName || "download.bin") };
    },
    downloadReport(jobId, index) {
      return this.fetchBytes(`/api/jobs/${encodeURIComponent(jobId)}/grading-reports/${encodeURIComponent(index)}/download`, { method: "POST", fallbackName: `批阅报告_${index + 1}.pdf` });
    },
    exportExcel(jobId) {
      return this.fetchBytes(`/api/jobs/${encodeURIComponent(jobId)}/excel`, { fallbackName: "批阅结果.xlsx" });
    }
  };
}

module.exports = { createHomeworkVarianceClient, parseContentDispositionFilename };
