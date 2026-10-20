// 调度行为：时间匹配、去重、跳过错过点和真实文件往返。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let schedulerModule = {};
try { schedulerModule = require('../agent-workflow-scheduler'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const { parseCron, nextRunTime, createWorkflowScheduler } = schedulerModule;
const date = (y, m, d, h = 0, min = 0, sec = 0) => new Date(y, m - 1, d, h, min, sec);
function setup(t, execute = async () => ({ ok: true })) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-scheduler-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  let time = date(2026, 10, 13, 8, 0);
  const options = { baseDir, execute, now: () => time.getTime() };
  return { baseDir, options, scheduler: createWorkflowScheduler(options), setTime: (value) => { time = value; } };
}

test('解析器公开可用', () => assert.equal(typeof parseCron, 'function'));
test('cron 组合列表范围步长与星期日别名', () => {
  const result = parseCron('0,15,30 8-10/2 * * 0,7');
  assert.equal(result.ok, true);
  assert.deepEqual(result.fields[0].values, [0, 15, 30]);
  assert.deepEqual(result.fields[1].values, [8, 10]);
  assert.deepEqual(result.fields[4].values, [0]);
});
for (const expr of ['60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '*/-1 * * * *', '1.5 * * * *', '5-2 * * * *', '* * * *', '* * * * * *', '@daily', '0 0 * * MON', '0,,1 * * * *']) {
  test(`拒绝非法表达式 ${expr}`, () => assert.equal(parseCron(expr).ok, false));
}
for (const [expr, from, expected] of [
  ['* * * * *', date(2026, 10, 13, 8, 0, 30), date(2026, 10, 13, 8, 1)],
  ['0 0 * * *', date(2026, 10, 31, 23, 59), date(2026, 11, 1)],
  ['0 0 1 1 *', date(2026, 12, 31, 23, 59), date(2027, 1, 1)],
  ['0 0 29 2 *', date(2026, 3, 1), date(2028, 2, 29)],
  ['0 0 * * 7', date(2026, 10, 13), date(2026, 10, 18)],
  ['0 0 15 * 1', date(2026, 10, 13), date(2026, 10, 15)],
  ['0 0 15 * 1', date(2026, 10, 15), date(2026, 10, 19)]
]) test(`下一点 ${expr} 从 ${from.toISOString()}`, () => assert.equal(nextRunTime(expr, from)?.getTime(), expected.getTime()));
test('不可达日期与无效 from 不返回伪造时间', () => {
  assert.equal(nextRunTime('0 0 30 2 *', date(2026, 1, 1)), null);
  assert.equal(nextRunTime('* * * * *', new Date(NaN)), null);
});
test('调度落盘往返及返回快照不污染内部状态', (t) => {
  const { scheduler, options } = setup(t);
  const created = scheduler.create({ workflowId: 'example-123', cron: '* * * * *', inputs: { text: '中文' }, model: 'test-model' });
  assert.equal(created.ok, true);
  created.schedule.inputs.text = '污染';
  const restored = createWorkflowScheduler(options).listSchedules();
  assert.equal(restored[0].inputs.text, '中文');
  assert.equal(restored[0].model, 'test-model');
  assert.equal(restored[0].id, created.schedule.id);
});
test('同一分钟 tick 只执行一次', async (t) => {
  let executions = 0;
  const { scheduler, setTime } = setup(t, async () => { executions++; return { ok: true }; });
  scheduler.create({ workflowId: 'example-123', cron: '* * * * *' });
  setTime(date(2026, 10, 13, 8, 1, 10));
  await scheduler.tick(); await scheduler.tick();
  assert.equal(executions, 1);
  assert.equal(scheduler.listSchedules()[0].lastStatus, 'started');
});
test('休眠错过点不补跑，等待下一点', async (t) => {
  let executions = 0;
  const { scheduler, setTime } = setup(t, async () => { executions++; return { ok: true }; });
  scheduler.create({ workflowId: 'example-123', cron: '* * * * *' });
  setTime(date(2026, 10, 13, 8, 5, 10));
  await scheduler.tick();
  assert.equal(executions, 0);
  assert.equal(scheduler.listSchedules()[0].nextRunAt, date(2026, 10, 13, 8, 6).toISOString());
  setTime(date(2026, 10, 13, 8, 6, 10)); await scheduler.tick();
  assert.equal(executions, 1);
});
test('重启错过点不补跑', async (t) => {
  let executions = 0;
  const { scheduler, options, setTime } = setup(t, async () => { executions++; return { ok: true }; });
  scheduler.create({ workflowId: 'example-123', cron: '* * * * *' });
  setTime(date(2026, 10, 13, 8, 5));
  const restored = createWorkflowScheduler(options);
  await restored.tick();
  assert.equal(executions, 0);
  assert.equal(restored.getNextExecution(restored.listSchedules()[0].id), date(2026, 10, 13, 8, 6).toISOString());
});
test('启停、删除持久化且停用无执行', async (t) => {
  const { scheduler, options, setTime } = setup(t);
  const id = scheduler.create({ workflowId: 'example-123', cron: '* * * * *' }).schedule.id;
  assert.equal(scheduler.disable(id).ok, true);
  setTime(date(2026, 10, 13, 8, 1)); await scheduler.tick();
  assert.equal(scheduler.getNextExecution(id), null);
  assert.equal(createWorkflowScheduler(options).listSchedules()[0].enabled, false);
  assert.equal(scheduler.enable(id).ok, true);
  assert.equal(scheduler.delete(id).ok, true);
  assert.equal(createWorkflowScheduler(options).listSchedules().length, 0);
});
test('忙与异常记录可见，不重试排队', async (t) => {
  const { scheduler, setTime } = setup(t, async () => ({ ok: false, busy: true, error: '已有运行' }));
  scheduler.create({ workflowId: 'example-123', cron: '* * * * *' });
  setTime(date(2026, 10, 13, 8, 1)); await scheduler.tick();
  assert.equal(scheduler.listSchedules()[0].lastStatus, 'skipped');
  const other = setup(t, async () => { throw new Error('故障'); });
  other.scheduler.create({ workflowId: 'example-123', cron: '* * * * *' });
  other.setTime(date(2026, 10, 13, 8, 1)); await other.scheduler.tick();
  assert.equal(other.scheduler.listSchedules()[0].lastError, '故障');
});
test('损坏文件容错与非法入参拒绝', (t) => {
  const { scheduler, baseDir, options } = setup(t);
  assert.equal(scheduler.create({ workflowId: '../evil', cron: '* * * * *' }).ok, false);
  assert.equal(scheduler.create({ workflowId: 'example-123', cron: '0 0 30 2 *' }).ok, false);
  assert.equal(scheduler.create({ workflowId: 'example-123', cron: '* * * * *', inputs: [] }).ok, false);
  fs.writeFileSync(path.join(baseDir, 'workflow-schedules.json'), '{bad');
  assert.deepEqual(createWorkflowScheduler(options).listSchedules(), []);
});
test('写盘失败不能假报创建成功', (t) => {
  const { scheduler, baseDir } = setup(t);
  fs.mkdirSync(path.join(baseDir, 'workflow-schedules.json'));
  assert.equal(scheduler.create({ workflowId: 'example-123', cron: '* * * * *' }).ok, false);
  assert.equal(scheduler.listSchedules().length, 0);
});
test('start 幂等并 stop 清理计时器', (t) => {
  const { options } = setup(t);
  let starts = 0; let stops = 0;
  const scheduler = createWorkflowScheduler({ ...options, setIntervalFn: (_fn, ms) => { assert.equal(ms, 60000); starts++; return 42; }, clearIntervalFn: () => { stops++; } });
  scheduler.start(); scheduler.start(); scheduler.stop(); scheduler.stop();
  assert.equal(starts, 1); assert.equal(stops, 1);
});
