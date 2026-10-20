// 五字段本地 cron 与应用内调度；不依赖工作流定义，供定义校验复用。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,119}$/;
const copy = (value) => JSON.parse(JSON.stringify(value));

function parseCron(expr) {
  if (typeof expr !== 'string' || expr.length > 200) return { ok: false, error: 'cron 必须是五字段字符串' };
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return { ok: false, error: 'cron 必须是五字段表达式' };
  const fields = [];
  for (let index = 0; index < parts.length; index++) {
    const [min, max] = RANGES[index];
    const values = new Set();
    for (const item of parts[index].split(',')) {
      const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
      if (!match) return { ok: false, error: `cron 第 ${index + 1} 字段格式不合法` };
      const stride = match[2] === undefined ? 1 : Number(match[2]);
      let start = min; let end = max;
      if (match[1] !== '*') {
        const range = match[1].split('-').map(Number);
        start = range[0];
        end = range.length === 2 ? range[1] : match[2] === undefined ? start : max;
      }
      if (!Number.isSafeInteger(stride) || stride < 1 || stride > max - min + 1 || start < min || end > max || start > end) {
        return { ok: false, error: `cron 第 ${index + 1} 字段范围或步长不合法` };
      }
      for (let value = start; value <= end; value += stride) values.add(index === 4 && value === 7 ? 0 : value);
    }
    fields.push({ values: [...values].sort((a, b) => a - b), wildcard: parts[index].startsWith('*') });
  }
  return { ok: true, fields };
}

function nextRunTime(expr, from = new Date()) {
  const parsed = parseCron(expr);
  const after = from instanceof Date ? from.getTime() : Number(from);
  if (!parsed.ok || !Number.isFinite(after)) return null;
  const [minutes, hours, days, months, weekdays] = parsed.fields;
  const cursor = new Date(after);
  cursor.setHours(0, 0, 0, 0);
  const endYear = cursor.getFullYear() + 8;
  // 按日期跳跃再选小时/分钟，避免逐分钟扫描多年的不可达表达式。
  while (cursor.getFullYear() <= endYear) {
    if (months.values.includes(cursor.getMonth() + 1)) {
      const dom = days.values.includes(cursor.getDate());
      const dow = weekdays.values.includes(cursor.getDay());
      const match = days.wildcard ? dow : weekdays.wildcard ? dom : dom || dow;
      if (match) {
        for (const hour of hours.values) for (const minute of minutes.values) {
          const candidate = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), hour, minute);
          // 本地夏令时缺失分钟不当成下一小时执行。
          if (candidate.getHours() === hour && candidate.getMinutes() === minute && candidate.getTime() > after) return candidate;
        }
      }
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return null;
}

function createWorkflowScheduler({ baseDir, execute, now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  if (!baseDir) throw new Error('调度存储目录未配置');
  const file = path.join(baseDir, 'workflow-schedules.json');
  let schedules = []; let timer = null; let checking = false;
  function save(next) {
    const temp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(baseDir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, schedules: next }, null, 2), 'utf8');
      fs.renameSync(temp, file);
      schedules = next;
      return { ok: true };
    } catch (error) {
      try { fs.unlinkSync(temp); } catch {}
      return { ok: false, error: `保存调度失败：${error.message}` };
    }
  }
  function validInput(payload) {
    if (!payload || !ID_PATTERN.test(payload.workflowId || '')) return '工作流 ID 不合法';
    const parsed = parseCron(payload.cron);
    if (!parsed.ok) return parsed.error;
    if (!nextRunTime(payload.cron, now())) return 'cron 没有可达的下一次执行时间';
    if (payload.inputs !== undefined && (!payload.inputs || typeof payload.inputs !== 'object' || Array.isArray(payload.inputs))) return 'inputs 必须是对象';
    try { if (JSON.stringify(payload.inputs || {}).length > 64000) return 'inputs 超过大小上限'; } catch { return 'inputs 无法序列化'; }
    if (payload.model !== undefined && (typeof payload.model !== 'string' || payload.model.length > 120)) return '模型不合法';
    return '';
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rows = Array.isArray(raw?.schedules) ? raw.schedules : [];
    schedules = rows.slice(0, 200).filter((row) => ID_PATTERN.test(row?.id || '') && !validInput(row)).map((row) => ({
      id: row.id, workflowId: row.workflowId, cron: row.cron, inputs: copy(row.inputs || {}), model: row.model || '',
      enabled: row.enabled === true, nextRunAt: row.enabled === true ? nextRunTime(row.cron, now()).toISOString() : null,
      lastRunAt: typeof row.lastRunAt === 'string' ? row.lastRunAt : null,
      lastStatus: String(row.lastStatus || '').slice(0, 32), lastError: String(row.lastError || '').slice(0, 1000)
    }));
  } catch { /* 首次启动或损坏文件不阻断应用。 */ }
  function create(payload) {
    const error = validInput(payload);
    if (error) return { ok: false, error };
    if (schedules.length >= 200) return { ok: false, error: '调度数量已达上限' };
    const schedule = { id: crypto.randomBytes(8).toString('hex'), workflowId: payload.workflowId, cron: payload.cron.trim(),
      inputs: copy(payload.inputs || {}), model: payload.model || '', enabled: payload.enabled !== false,
      nextRunAt: payload.enabled === false ? null : nextRunTime(payload.cron, now()).toISOString(), lastRunAt: null, lastStatus: '', lastError: '' };
    const result = save([...schedules, schedule]);
    return result.ok ? { ok: true, schedule: copy(schedule) } : result;
  }
  function change(id, transform) {
    const row = schedules.find((item) => item.id === id);
    if (!row) return { ok: false, error: '调度不存在' };
    return save(schedules.map((item) => item.id === id ? transform(copy(item)) : item));
  }
  async function tick() {
    if (checking) return;
    checking = true;
    try {
      for (const row of [...schedules]) {
        if (!row.enabled || !row.nextRunAt || new Date(row.nextRunAt).getTime() > now()) continue;
        const due = new Date(row.nextRunAt).getTime();
        const missed = now() - due > 60000;
        // 先落盘推进，写失败绝不执行，避免下次重复造成副作用。
        const advanced = change(row.id, (item) => ({ ...item, nextRunAt: nextRunTime(item.cron, now())?.toISOString() || null,
          lastStatus: missed ? 'missed' : 'dispatching', lastError: '' }));
        if (!advanced.ok || missed) continue;
        let result;
        try { result = await execute(copy(row)); } catch (error) { result = { ok: false, error: error.message }; }
        change(row.id, (item) => ({ ...item, lastRunAt: new Date(now()).toISOString(),
          lastStatus: result?.ok ? 'started' : result?.busy ? 'skipped' : 'failed', lastError: result?.ok ? '' : String(result?.error || '调度执行失败').slice(0, 1000) }));
      }
    } finally { checking = false; }
  }
  return {
    create, tick,
    listSchedules: () => copy(schedules),
    getNextExecution: (id) => schedules.find((row) => row.id === id)?.nextRunAt || null,
    delete: (id) => schedules.some((row) => row.id === id) ? save(schedules.filter((row) => row.id !== id)) : { ok: false, error: '调度不存在' },
    enable: (id) => change(id, (row) => ({ ...row, enabled: true, nextRunAt: nextRunTime(row.cron, now())?.toISOString() || null })),
    disable: (id) => change(id, (row) => ({ ...row, enabled: false, nextRunAt: null })),
    start: () => { if (timer === null) { timer = setIntervalFn(() => { void tick().catch(() => {}); }, 60000); timer?.unref?.(); } },
    stop: () => { if (timer !== null) { clearIntervalFn(timer); timer = null; } }
  };
}
module.exports = { parseCron, nextRunTime, createWorkflowScheduler };
