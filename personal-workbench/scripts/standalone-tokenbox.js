#!/usr/bin/env node
// scripts/standalone-tokenbox.js — 脱离 Electron 独立运行 TokenBox 用量统计看板（浏览器版 + CLI JSON 模式）
// 复用本机 %APPDATA%\personal-workbench\tokenbox 账本与 workbench-prefs.json 自定义单价，
// 仅监听 127.0.0.1 回环地址，无外部依赖。
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { createTokenboxCore } = require("../tokenbox-core.js");
const { defaultHermesDbPath } = require("../tokenbox-hermes.js");

const DEFAULT_PORT = 3847;
const RATE_REGEX = /^\d+(?:\.\d{1,6})?$/;

function defaultUserDataRoot() {
  if (process.env.PERSONAL_WORKBENCH_USER_DATA) {
    return path.resolve(process.env.PERSONAL_WORKBENCH_USER_DATA);
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "personal-workbench");
}

function prefsFilePath(userDataRoot) {
  return path.join(userDataRoot, "workbench-prefs.json");
}

function normalizeCustomRates(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result = {};
  for (const [rawModel, rawRate] of Object.entries(value).slice(0, 200)) {
    const model = String(rawModel || "").trim().slice(0, 256);
    if (!model || !rawRate || typeof rawRate !== "object" || Array.isArray(rawRate)) continue;
    const input = String(rawRate.input ?? "").trim();
    const output = String(rawRate.output ?? "").trim();
    const cacheRead = String(rawRate.cache_read ?? "0").trim() || "0";
    const cacheWrite = String(rawRate.cache_write ?? "0").trim() || "0";
    if (!RATE_REGEX.test(input) || !RATE_REGEX.test(output) || !RATE_REGEX.test(cacheRead) || !RATE_REGEX.test(cacheWrite)) {
      continue;
    }
    result[model] = { input, output, cache_read: cacheRead, cache_write: cacheWrite };
  }
  return result;
}

function loadCustomRates(userDataRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(prefsFilePath(userDataRoot), "utf8"));
    return normalizeCustomRates(raw?.tokenboxCustomRates);
  } catch {
    return {};
  }
}

function saveCustomRates(userDataRoot, nextRates) {
  const normalized = normalizeCustomRates(nextRates);
  const file = prefsFilePath(userDataRoot);
  let current = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed;
  } catch { /* fresh prefs */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...current, tokenboxCustomRates: normalized }, null, 2));
  return normalized;
}

function parseFilterParams(searchParams) {
  const filter = {};
  const provider = String(searchParams.get("provider") || "").trim().toLowerCase();
  if (provider && provider !== "all") filter.provider = provider;
  const from = String(searchParams.get("from") || "").trim();
  const to = String(searchParams.get("to") || "").trim();
  if (from) filter.from = from;
  if (to) filter.to = to;
  return filter;
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function openBrowser(url) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [url], { stdio: "ignore", detached: true }).unref();
  } else {
    spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  }
}

const HTML_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TokenBox · 本机 Token 用量统计（独立版）</title>
<style>
:root{--bg:#f4f7f9;--surface:#fff;--sunken:#eef2f6;--border:#dde5ed;--text:#16242f;--muted:#64748b;--accent:#0d9488;--accent-bg:rgba(13,148,136,.1);--warn:#b45309;--warn-bg:#fef3c7;--codex:#0d9488;--claude:#d97757;--grok:#6366f1;--hermes:#f59e0b}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--text)}
.wrap{max-width:1520px;margin:0 auto;padding:24px 26px 40px}
.head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:14px;margin-bottom:14px}
.head h1{margin:0;font-size:26px;letter-spacing:-.03em;background:linear-gradient(120deg,#0f766e,#0d9488 45%,#4f46e5);-webkit-background-clip:text;-webkit-text-fill-color:transparent}
.head p{margin:4px 0 0;color:var(--muted);font-size:12px}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
select,input,button{font:inherit;font-size:12px}
select,input[type=date],input[type=search],input[type=text]{height:34px;padding:0 10px;border:1px solid var(--border);border-radius:9px;background:var(--surface);color:var(--text)}
.btn{height:34px;padding:0 12px;border-radius:9px;border:1px solid var(--border);background:var(--surface);color:var(--text);cursor:pointer;font-weight:600}
.btn:hover{background:var(--sunken)}
.btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn-primary:hover{background:#0f766e}
.status{padding:10px 12px;margin-bottom:14px;border-radius:10px;border:1px solid var(--border);background:var(--surface);font-size:12px;color:var(--muted)}
.status.loading{color:#0f766e;background:var(--accent-bg);border-color:rgba(13,148,136,.3)}
.status.error{color:#b91c1c;background:#fee2e2;border-color:#fca5a5}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:14px}
.kpi{padding:15px 16px;background:var(--surface);border:1px solid var(--border);border-radius:14px;position:relative;overflow:hidden}
.kpi.primary{background:linear-gradient(150deg,#14b8a6,#0d9488 50%,#0f766e);border-color:#0d9488;color:#fff}
.kpi span,.kpi small{display:block;font-size:11px;color:var(--muted)}
.kpi.primary span,.kpi.primary small{color:rgba(255,255,255,.85)}
.kpi strong{display:block;margin:8px 0 4px;font-size:24px;font-variant-numeric:tabular-nums;letter-spacing:-.03em}
.providers{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:14px}
.pcard{display:flex;flex-direction:column;gap:6px;padding:12px 14px;text-align:left;background:var(--surface);border:1px solid var(--border);border-radius:12px;cursor:pointer}
.pcard.active{border-color:var(--accent);box-shadow:0 0 0 2px rgba(13,148,136,.2)}
.pbar{height:5px;background:var(--sunken);border-radius:999px;overflow:hidden}
.pbar i{display:block;height:100%;border-radius:999px}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:16px;margin-bottom:14px}
.phead{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.phead h2{margin:0;font-size:15px}
.twrap{overflow:auto;border:1px solid var(--border);border-radius:10px;max-height:520px}
table{width:100%;border-collapse:collapse;font-size:12px}
th{position:sticky;top:0;background:var(--sunken);padding:9px 10px;text-align:left;font-size:11px;color:var(--muted);border-bottom:1px solid var(--border)}
td{padding:9px 10px;border-bottom:1px solid var(--border);font-variant-numeric:tabular-nums;vertical-align:top}
tr:last-child td{border-bottom:0}
.sub{display:block;font-size:10px;color:var(--muted);margin-top:2px}
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:var(--sunken);font-size:10px;font-weight:700}
.badge i{width:6px;height:6px;border-radius:50%;display:inline-block}
.tag{display:inline-block;padding:2px 6px;border-radius:6px;font-size:10px;font-weight:700}
.tag.unpriced{background:var(--warn-bg);color:var(--warn)}
.tag.custom{background:rgba(99,102,241,.12);color:#4f46e5}
.link{background:none;border:0;padding:0;color:var(--text);font-weight:700;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.mini-btn{margin-left:4px;padding:2px 6px;font-size:10px;border-radius:6px;border:1px solid rgba(13,148,136,.3);background:var(--accent-bg);color:#0f766e;cursor:pointer;font-weight:700}
.trend-wrap{position:relative;padding:10px;background:var(--sunken);border-radius:10px;margin-bottom:12px}
.trend-svg{width:100%;height:195px;display:block}
.tip{position:absolute;z-index:10;background:rgba(22,36,47,.95);color:#fff;padding:8px 10px;border-radius:9px;font-size:11px;line-height:1.5;pointer-events:none}
dialog{width:min(860px,94vw);max-height:86vh;border:1px solid var(--border);border-radius:14px;padding:0;box-shadow:0 20px 50px rgba(0,0,0,.22)}
dialog::backdrop{background:rgba(22,36,47,.42)}
.dhead{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--border)}
.dbody{padding:14px 16px;overflow:auto;max-height:70vh}
@media(max-width:960px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div>
      <h1>TokenBox 独立统计看板</h1>
      <p>直读本机 Codex / Claude Code / Grok 日志与 Hermes 用量库 · 零 Electron 轻量模式</p>
    </div>
    <div class="actions">
      <select id="provider"><option value="all">全部来源</option><option value="codex">Codex</option><option value="claude">Claude Code</option><option value="grok">Grok</option><option value="hermes">Hermes</option></select>
      <select id="range"><option value="1">今天</option><option value="7">近 7 天</option><option value="14">近 14 天</option><option value="30" selected>近 30 天</option><option value="month">本月</option><option value="all">全部时间</option></select>
      <button id="refresh" class="btn btn-primary" type="button">扫描并刷新</button>
      <button id="export-csv" class="btn" type="button">导出 CSV</button>
      <button id="export-json" class="btn" type="button">导出 JSON</button>
    </div>
  </div>
  <div id="status" class="status">正在加载…</div>
  <div id="kpis" class="kpis"></div>
  <div id="providers" class="providers"></div>
  <div class="panel">
    <div class="phead">
      <h2>每日趋势与明细（最新日期优先）</h2>
      <div class="actions">
        <select id="trend-metric"><option value="tokens">Token 构成</option><option value="cost">官方估算成本</option><option value="requests">请求数</option></select>
      </div>
    </div>
    <div id="trend-wrap" class="trend-wrap"><svg id="trend-svg" class="trend-svg" viewBox="0 0 960 200" preserveAspectRatio="none"></svg><div id="trend-tip" class="tip" hidden></div></div>
    <div class="twrap"><table><thead><tr><th>日期</th><th>请求 / 会话</th><th>输入</th><th>输出</th><th>缓存读</th><th>总 Token</th><th>官方估算</th></tr></thead><tbody id="daily-body"></tbody></table></div>
  </div>
  <div class="panel">
    <div class="phead">
      <h2>模型用量（点击模型看证据，未定价模型可直接设单价）</h2>
      <div class="actions">
        <input id="search" type="search" placeholder="搜索模型名…">
        <select id="sort"><option value="tokens">按 Token</option><option value="cost">按估算成本</option><option value="requests">按请求数</option><option value="cache">按缓存命中</option></select>
        <button id="unpriced-btn" class="btn" type="button">仅看未定价</button>
      </div>
    </div>
    <div class="twrap"><table><thead><tr><th>模型</th><th>来源</th><th>请求 / 会话</th><th>Token / 缓存</th><th>估算成本</th></tr></thead><tbody id="models-body"></tbody></table></div>
  </div>
</div>
<dialog id="ev-dlg"><div class="dhead"><strong id="ev-title">事件证据</strong><button class="btn" type="button" onclick="document.getElementById('ev-dlg').close()">关闭</button></div><div class="dbody"><div class="twrap"><table><thead><tr><th>时间</th><th>模型</th><th>Token</th><th>官方金额</th><th>event_id</th></tr></thead><tbody id="ev-body"></tbody></table></div></div></dialog>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmtNum=v=>Number.isFinite(Number(v))?new Intl.NumberFormat("en-US").format(Number(v)):"—";
const fmtCompact=v=>{const n=Number(v);if(!Number.isFinite(n))return"—";const a=Math.abs(n);if(a>=1e9)return(n/1e9).toFixed(2)+"B";if(a>=1e6)return(n/1e6).toFixed(2)+"M";if(a>=1e3)return(n/1e3).toFixed(1)+"K";return fmtNum(n);};
const fmtCost=v=>{const s=String(v??"").trim();if(!s)return"—";const n=Number(s);return Number.isFinite(n)?"$"+n.toFixed(4):s;};
const PROV_COLORS={codex:"#0d9488",claude_code:"#d97757",grok:"#6366f1",hermes:"#f59e0b"};
const SCALE=10000000000n,M=1000000n;
const parseScaled=v=>{const s=String(v??"").trim();if(!/^\\d+(?:\\.\\d{1,10})?$/.test(s))return null;const[i,f=""]=s.split(".");return BigInt(i)*SCALE+BigInt(f.padEnd(10,"0"));};
const fmtScaled=v=>{const t=v.toString().padStart(11,"0");const f=t.slice(-10).replace(/0+$/,"");return t.slice(0,-10)+(f?"."+f:"");};
const calcCustom=(row,r)=>{if(!r)return null;const ir=parseScaled(r.input),or=parseScaled(r.output),cr=parseScaled(r.cache_read||"0"),cw=parseScaled(r.cache_write||"0");if(ir===null||or===null||cr===null||cw===null)return null;const num=BigInt(row.input_tokens||0)*ir+BigInt(row.output_tokens||0)*or+BigInt(row.cache_read_tokens||0)*cr+BigInt(row.cache_write_tokens||0)*cw;return fmtScaled((num+M/2n)/M);};
let snap=null,customRates={},unpricedOnly=false,trendRows=[];
function localDate(d=new Date()){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function filterQS(){
  const p=new URLSearchParams();
  const prov=$("provider").value,range=$("range").value;
  if(prov!=="all")p.set("provider",prov);
  if(range==="month"){const d=new Date();p.set("from",d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-01");p.set("to",localDate(d));}
  else if(range!=="all"){const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()-(Math.max(1,Number(range)||30)-1));p.set("from",localDate(d));p.set("to",localDate());}
  return p.toString();
}
function render(){
  if(!snap)return;
  const t=snap.totals||{};
  let cSum=0,cCnt=0;
  for(const m of snap.models||[]){if(m.cost_status==="未定价模型"&&customRates[m.model]){cSum+=Number(calcCustom(m,customRates[m.model])||0);cCnt++;}}
  $("kpis").innerHTML=[
    {cls:"primary",l:"总 Token",v:fmtNum(t.total_tokens),s:"输入 "+fmtCompact(t.input_tokens)+" · 输出 "+fmtCompact(t.output_tokens)+" · 缓存读 "+fmtCompact(t.cache_read_tokens)},
    {l:"官方估算成本",v:fmtCost(t.official_cost),s:cCnt?"另含 "+cCnt+" 个自定义估算 $"+cSum.toFixed(4):"按 TokenBox 官方目录"},
    {l:"缓存命中率",v:t.cache_hit_rate||"0.00%",s:Number(t.cache_saved_estimate)>0?"预计节省 "+fmtCost(t.cache_saved_estimate):"缓存读占比"},
    {l:"请求 / 会话",v:fmtNum(t.requests),s:fmtNum(t.sessions)+" 会话 · 活跃 "+fmtNum(t.active_days)+" 天 · 未定价 "+fmtNum(t.unknown_model_count)+" 模型"}
  ].map(k=>\`<div class="kpi \${k.cls||""}"><span>\${esc(k.l)}</span><strong>\${esc(k.v)}</strong><small>\${esc(k.s)}</small></div>\`).join("");
  const curProv=$("provider").value;
  $("providers").innerHTML=(snap.providers||[]).map(p=>{
    const val=p.provider_key==="claude_code"?"claude":p.provider_key;
    const col=PROV_COLORS[p.provider_key]||"#64748b";
    return\`<button class="pcard \${curProv===val?"active":""}" data-p="\${val}">
      <div style="display:flex;justify-content:space-between;align-items:center"><span class="badge"><i style="background:\${col}"></i>\${esc(p.provider)}</span><strong style="color:\${col};font-size:12px">\${Number(p.token_share||0).toFixed(1)}%</strong></div>
      <div style="font-size:16px;font-weight:800">\${fmtCompact(p.total_tokens)} Token</div>
      <div class="pbar"><i style="width:\${Math.min(100,Math.max(2,p.token_share||0))}%;background:\${col}"></i></div>
      <div class="sub">\${fmtNum(p.requests)} 请求 · \${fmtNum(p.sessions)} 会话 · 缓存 \${esc(p.cache_hit_rate)} · \${fmtCost(p.official_cost)}</div>
    </button>\`;
  }).join("");
  renderTrend();
  renderDaily();
  renderModels();
}
function renderTrend(){
  const metric=$("trend-metric").value;
  const all=snap.daily||[];
  trendRows=all.length>60?all.slice(all.length-60):all;
  const svg=$("trend-svg");
  if(!trendRows.length){svg.innerHTML='<text x="480" y="100" text-anchor="middle" fill="#64748b" font-size="12">暂无数据</text>';return;}
  const W=960,H=200,pL=56,pR=12,pT=14,pB=26,pw=W-pL-pR,ph=H-pT-pB;
  const val=r=>metric==="cost"?Number(r.official_cost)||0:metric==="requests"?Number(r.requests)||0:Number(r.total_tokens)||0;
  const maxV=Math.max(1e-9,...trendRows.map(val));
  const step=pw/trendRows.length,bw=Math.max(4,Math.min(26,step*.68)),stride=Math.max(1,Math.ceil(trendRows.length/10));
  let out="";
  for(const r of [0,.5,1]){const y=pT+ph*(1-r);out+=\`<line x1="\${pL}" y1="\${y}" x2="\${W-pR}" y2="\${y}" stroke="#dde5ed" stroke-dasharray="3 3"/><text x="\${pL-6}" y="\${y+3}" text-anchor="end" fill="#64748b" font-size="10">\${metric==="cost"?"$"+(maxV*r).toFixed(2):fmtCompact(maxV*r)}</text>\`;}
  trendRows.forEach((r,i)=>{
    const cx=pL+step*i+step/2,x=cx-bw/2;
    if(metric==="tokens"){
      const tot=Number(r.total_tokens)||0,th=(tot/maxV)*ph;let cy=pT+ph;
      for(const [v,c] of [[r.input_tokens,"#0d9488"],[r.cache_read_tokens,"#0ea5e9"],[r.cache_write_tokens,"#6366f1"],[r.output_tokens,"#f59e0b"]]){
        if(!v||!tot)continue;const h=Math.max(.8,(v/tot)*th);cy-=h;out+=\`<rect x="\${x.toFixed(1)}" y="\${cy.toFixed(1)}" width="\${bw.toFixed(1)}" height="\${h.toFixed(1)}" rx="1.5" fill="\${c}"/>\`;
      }
    }else{
      const h=Math.max(2,(val(r)/maxV)*ph);out+=\`<rect x="\${x.toFixed(1)}" y="\${(pT+ph-h).toFixed(1)}" width="\${bw.toFixed(1)}" height="\${h.toFixed(1)}" rx="2" fill="\${metric==="cost"?"#0ea5e9":"#6366f1"}"/>\`;
    }
    if(i%stride===0||i===trendRows.length-1)out+=\`<text x="\${cx.toFixed(1)}" y="\${H-8}" text-anchor="middle" fill="#64748b" font-size="10">\${esc(r.date.slice(5))}</text>\`;
    out+=\`<rect data-ti="\${i}" x="\${(pL+step*i).toFixed(1)}" y="\${pT}" width="\${step.toFixed(1)}" height="\${ph}" fill="transparent" style="cursor:pointer"/>\`;
  });
  svg.innerHTML=out;
}
function renderDaily(){
  const rows=[...(snap.daily||[])].reverse();
  $("daily-body").innerHTML=rows.length?rows.map(r=>\`<tr><td><strong>\${esc(r.date)}</strong></td><td>\${fmtNum(r.requests)}<span class="sub">\${fmtNum(r.sessions)} 会话</span></td><td>\${fmtNum(r.input_tokens)}</td><td>\${fmtNum(r.output_tokens)}</td><td>\${fmtNum(r.cache_read_tokens)}<span class="sub">\${esc(r.cache_hit_rate)}</span></td><td><strong>\${fmtNum(r.total_tokens)}</strong></td><td>\${fmtCost(r.official_cost)}</td></tr>\`).join(""):'<tr><td colspan="7" style="text-align:center;color:#64748b;padding:20px">暂无数据</td></tr>';
}
function renderModels(){
  const q=$("search").value.trim().toLowerCase(),sort=$("sort").value;
  let rows=(snap.models||[]).map(m=>{const unp=m.cost_status==="未定价模型";const cc=unp?calcCustom(m,customRates[m.model]):null;return{m,unp,cc,eff:unp?Number(cc||0):Number(m.official_cost)||0,cr:Number(String(m.cache_hit_rate||"0").replace("%",""))||0};});
  rows=rows.filter(x=>(!unpricedOnly||x.unp)&&(!q||[x.m.model,x.m.provider,...(x.m.raw_aliases||[])].join(" ").toLowerCase().includes(q)));
  rows.sort((a,b)=>sort==="cost"?b.eff-a.eff:sort==="requests"?(b.m.requests-a.m.requests):sort==="cache"?(b.cr-a.cr):(b.m.total_tokens-a.m.total_tokens));
  $("models-body").innerHTML=rows.length?rows.map(({m,unp,cc})=>{
    const col=PROV_COLORS[m.provider_key]||"#64748b";
    const cost=unp?(cc?\`<span class="tag custom">自定义 \${fmtCost(cc)}</span><button class="mini-btn" data-price="\${esc(m.model)}">改价</button>\`:\`<span class="tag unpriced">未定价</span><button class="mini-btn" data-price="\${esc(m.model)}">设单价</button>\`):\`\${fmtCost(m.official_cost)}\${Number(m.cache_saved_estimate)>0.01?\`<span class="sub">缓存省 \${fmtCost(m.cache_saved_estimate)}</span>\`:""}\`;
    return\`<tr><td><button class="link" data-ev="\${esc(m.model)}" data-evp="\${esc(m.provider_key||"")}">\${esc(m.model)}</button><span class="sub">占比 \${Number(m.token_share||0).toFixed(1)}%</span></td><td><span class="badge"><i style="background:\${col}"></i>\${esc(m.provider)}</span></td><td>\${fmtNum(m.requests)}<span class="sub">\${fmtNum(m.sessions)} 会话</span></td><td>\${fmtNum(m.total_tokens)}<span class="sub">缓存 \${esc(m.cache_hit_rate)}</span></td><td>\${cost}</td></tr>\`;
  }).join(""):'<tr><td colspan="5" style="text-align:center;color:#64748b;padding:20px">暂无匹配模型</td></tr>';
}
async function load(scan=false){
  const st=$("status");st.className="status loading";st.textContent=scan?"正在扫描本机日志并更新账本…":"正在读取缓存视图…";
  try{
    const [dRes,rRes]=await Promise.all([fetch((scan?"/api/refresh":"/api/dashboard")+"?"+filterQS()).then(r=>r.json()),fetch("/api/custom-rates").then(r=>r.json())]);
    if(!dRes.success)throw new Error(dRes.error||"加载失败");
    snap=dRes.dashboard;customRates=rRes.rates||{};
    render();
    st.className="status";
    st.textContent=scan?\`已刷新：扫描 \${fmtNum(dRes.scan?.files_scanned)} 文件，复用 \${fmtNum(dRes.scan?.files_reused)} 文件，新增 \${fmtNum(dRes.scan?.events_added)} 事件 · 数据截至 \${snap.data_as_of||"—"}\`:\`缓存视图已就绪 · 共 \${fmtNum(snap.totals?.requests)} 次请求 · 数据截至 \${snap.data_as_of||"—"}\`;
  }catch(e){st.className="status error";st.textContent=e.message;}
}
$("refresh").onclick=()=>load(true);
$("provider").onchange=()=>load(false);
$("range").onchange=()=>load(false);
$("trend-metric").onchange=renderTrend;
$("search").oninput=renderModels;
$("sort").onchange=renderModels;
$("unpriced-btn").onclick=()=>{unpricedOnly=!unpricedOnly;$("unpriced-btn").classList.toggle("btn-primary",unpricedOnly);renderModels();};
$("export-csv").onclick=()=>{location.href="/api/export?format=csv&"+filterQS();};
$("export-json").onclick=()=>{location.href="/api/export?format=json&"+filterQS();};
$("providers").onclick=e=>{const b=e.target.closest("[data-p]");if(!b)return;$("provider").value=$("provider").value===b.dataset.p?"all":b.dataset.p;load(false);};
$("trend-wrap").onpointerover=e=>{
  const h=e.target.closest("[data-ti]");const tip=$("trend-tip");
  if(!h){tip.hidden=true;return;}
  const r=trendRows[Number(h.dataset.ti)];if(!r)return;
  tip.innerHTML=\`<strong>\${esc(r.date)}</strong><br>总计 \${fmtNum(r.total_tokens)} Token<br>入 \${fmtCompact(r.input_tokens)} · 出 \${fmtCompact(r.output_tokens)} · 缓读 \${fmtCompact(r.cache_read_tokens)}<br>请求 \${fmtNum(r.requests)} · 命中 \${esc(r.cache_hit_rate)} · \${fmtCost(r.official_cost)}\`;
  tip.hidden=false;const rect=$("trend-wrap").getBoundingClientRect();
  tip.style.left=Math.min(Math.max(e.clientX-rect.left+12,8),Math.max(8,rect.width-220))+"px";
  tip.style.top=Math.max(e.clientY-rect.top-10,8)+"px";
};
$("trend-wrap").onpointerleave=()=>{$("trend-tip").hidden=true;};
$("models-body").onclick=async e=>{
  const pb=e.target.closest("[data-price]");
  if(pb){
    const model=pb.dataset.price;const cur=customRates[model]||{input:"3",output:"15",cache_read:"0.3",cache_write:"3.75"};
    const val=prompt(\`为 \${model} 设置单价（USD/百万Token），格式：输入,输出,缓存读,缓存写（留空删除）\`,\`\${cur.input},\${cur.output},\${cur.cache_read},\${cur.cache_write}\`);
    if(val===null)return;
    const next={...customRates};
    if(!val.trim())delete next[model];
    else{const[i,o,cr="0",cw="0"]=val.split(",").map(s=>s.trim());next[model]={input:i,output:o,cache_read:cr,cache_write:cw};}
    const res=await fetch("/api/custom-rates",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({rates:next})}).then(r=>r.json());
    if(res.success){customRates=res.rates;render();}
    return;
  }
  const ev=e.target.closest("[data-ev]");
  if(ev){
    const model=ev.dataset.ev,prov=ev.dataset.evp;
    $("ev-title").textContent=model+" · 事件级证据（前 150 条）";
    $("ev-body").innerHTML='<tr><td colspan="5">加载中…</td></tr>';
    $("ev-dlg").showModal();
    const qs=new URLSearchParams(filterQS());qs.set("model",model);if(prov)qs.set("provider",prov);
    const res=await fetch("/api/evidence?"+qs.toString()).then(r=>r.json());
    const rows=(res.evidence||[]).slice(0,150);
    $("ev-body").innerHTML=rows.length?rows.map(x=>\`<tr><td>\${esc(x.timestamp)}</td><td>\${esc(x.model_normalized||x.model_raw)}</td><td>\${fmtNum(x.total_tokens)}</td><td>\${fmtCost(x.official_cost)}</td><td><code>\${esc(x.event_id)}</code></td></tr>\`).join(""):'<tr><td colspan="5">无记录</td></tr>';
  }
};
load(false);
</script>
</body>
</html>`;

async function runCliOutput(core, args, mode = "json") {
  const filter = {};
  const providerIdx = args.indexOf("--provider");
  if (providerIdx >= 0 && args[providerIdx + 1]) filter.provider = args[providerIdx + 1];
  const rangeIdx = args.indexOf("--range");
  const range = rangeIdx >= 0 && args[rangeIdx + 1] ? args[rangeIdx + 1] : "all";
  if (range !== "all") {
    const days = Math.max(1, Number(range) || 7);
    const end = new Date();
    const start = new Date();
    start.setHours(12, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    filter.from = fmt(start);
    filter.to = fmt(end);
  }
  const scan = args.includes("--scan");
  const res = scan ? await core.refresh_dashboard({ filter }) : await core.get_dashboard({ filter });
  if (mode === "json") {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  const d = res.dashboard || {};
  const t = d.totals || {};
  const fmtN = (v) => new Intl.NumberFormat("en-US").format(Number(v) || 0);
  const fmtC = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return fmtN(n);
  };
  const lines = [
    `# TokenBox 终端简报（数据截至 ${d.data_as_of || "—"}）`,
    `总 Token: ${fmtN(t.total_tokens)} (${fmtC(t.total_tokens)}) | 官方估算: $${Number(t.official_cost || 0).toFixed(2)} | 缓存命中: ${t.cache_hit_rate} (省 $${Number(t.cache_saved_estimate || 0).toFixed(2)})`,
    `请求: ${fmtN(t.requests)} | 会话: ${fmtN(t.sessions)} | 活跃天: ${fmtN(t.active_days)} | 模型: ${fmtN(t.model_count)} (未定价 ${fmtN(t.unknown_model_count)})`
  ];
  if (d.forecast?.basis_days) {
    lines.push(`30天推算: ${fmtC(d.forecast.projected_30d_tokens)} Token / $${Number(d.forecast.projected_30d_cost || 0).toFixed(2)} (日均 ${fmtC(d.forecast.daily_burn_tokens)})`);
  }
  if (d.providers?.length) {
    lines.push("", "[来源分布]");
    for (const p of d.providers) {
      lines.push(`  - ${p.provider.padEnd(12)} ${fmtC(p.total_tokens).padStart(8)} (${String(p.token_share.toFixed(1)).padStart(5)}%) | 命中 ${p.cache_hit_rate.padStart(6)} | $${Number(p.official_cost || 0).toFixed(2)}`);
    }
  }
  if (d.top_sessions?.length) {
    lines.push("", "[Top 5 高消耗会话]");
    for (const s of d.top_sessions.slice(0, 5)) {
      lines.push(`  - ${s.provider.padEnd(11)} ${s.session_id.slice(0, 24).padEnd(24)} ${fmtC(s.total_tokens).padStart(8)} (${s.token_share.toFixed(1)}%) | 命中 ${s.cache_hit_rate} | $${Number(s.official_cost || 0).toFixed(2)}`);
    }
  }
  if (d.insights?.length) {
    lines.push("", "[智能诊断]");
    for (const item of d.insights) {
      lines.push(`  * ${item.title} [${item.metric}]: ${item.detail}`);
    }
  }
  console.log(lines.join("\n"));
}

async function startServer({ port = DEFAULT_PORT, open = true, userDataRoot = defaultUserDataRoot(), homeDir = os.homedir(), hermesDbPath = process.env.PERSONAL_WORKBENCH_HERMES_DB || defaultHermesDbPath() } = {}) {
  const dataDir = path.join(userDataRoot, "tokenbox");
  const core = createTokenboxCore({ dataDir, homeDir, hermesDbPath });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      const pathname = url.pathname;
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, { ok: true, mode: "standalone-tokenbox", dataDir });
      }
      if (req.method === "GET" && pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(HTML_PAGE);
      }
      if (req.method === "GET" && pathname === "/api/dashboard") {
        const result = await core.get_dashboard({ filter: parseFilterParams(url.searchParams) });
        return sendJson(res, 200, { success: true, ...result });
      }
      if (req.method === "GET" && pathname === "/api/refresh") {
        const result = await core.refresh_dashboard({ filter: parseFilterParams(url.searchParams) });
        return sendJson(res, 200, { success: true, ...result });
      }
      if (req.method === "GET" && pathname === "/api/evidence") {
        const filter = parseFilterParams(url.searchParams);
        const model = String(url.searchParams.get("model") || "").trim();
        const provider = String(url.searchParams.get("provider") || "").trim();
        const result = await core.get_evidence({ filter, model, ...(provider ? { provider } : {}) });
        return sendJson(res, 200, { success: true, ...result });
      }
      if (req.method === "GET" && pathname === "/api/export") {
        const format = String(url.searchParams.get("format") || "json").toLowerCase();
        const result = await core.export_dashboard({ filter: parseFilterParams(url.searchParams), format });
        res.writeHead(200, {
          "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${result.filename}"`
        });
        return res.end(result.content);
      }
      if (req.method === "GET" && pathname === "/api/custom-rates") {
        return sendJson(res, 200, { success: true, rates: loadCustomRates(userDataRoot) });
      }
      if (req.method === "POST" && pathname === "/api/custom-rates") {
        const body = await readJsonBody(req);
        const saved = saveCustomRates(userDataRoot, body?.rates || {});
        return sendJson(res, 200, { success: true, rates: saved });
      }
      return sendJson(res, 404, { success: false, error: "Not found" });
    } catch (error) {
      return sendJson(res, 400, { success: false, error: error?.message || String(error) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actualPort = server.address().port;
  const url = `http://127.0.0.1:${actualPort}/`;
  console.log(`[tokenbox] 独立看板已启动: ${url}`);
  console.log(`[tokenbox] 账本目录: ${dataDir}`);
  if (open) openBrowser(url);
  return { server, url, port: actualPort };
}

async function main() {
  const args = process.argv.slice(2);
  const userDataRoot = defaultUserDataRoot();
  if (args.includes("--json") || args.includes("--summary")) {
    const core = createTokenboxCore({
      dataDir: path.join(userDataRoot, "tokenbox"),
      homeDir: os.homedir(),
      hermesDbPath: process.env.PERSONAL_WORKBENCH_HERMES_DB || defaultHermesDbPath()
    });
    await runCliOutput(core, args, args.includes("--summary") ? "summary" : "json");
    return;
  }
  const portIdx = args.indexOf("--port");
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : DEFAULT_PORT;
  const noOpen = args.includes("--no-open");
  await startServer({ port: Number.isFinite(port) && port >= 0 ? port : DEFAULT_PORT, open: !noOpen, userDataRoot });
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[tokenbox] 启动失败:", error?.message || error);
    process.exit(1);
  });
}

module.exports = { startServer, loadCustomRates, saveCustomRates, normalizeCustomRates };
