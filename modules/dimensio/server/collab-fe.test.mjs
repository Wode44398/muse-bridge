// 全 agent 协作前端落地方案的服务端补丁（dimensio 的 bridge 一侧）：harness 回报里的 step.act / obj（S2）、waiting.obj / tool（S3）
// 原样带进在跑记录；收工那条带的结局进「最近结局」，驱动 recent(ctx) 读它（S5 的 dimensio 一半）。老 harness 不带这些字段时照旧。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dim-collab-fe-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = tmp;

const { noteHarnessState, dimensioRecent, dropDimensioRuns, _resetDimensioRuns } = await import('./runtime/collab-live.mjs');
const { dimensioCollabDriver } = await import('./collab.mjs');
const { busTap } = await import('@bridge/core/runtime/bus.mjs');
test.after(() => { _resetDimensioRuns(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const start = (key, sid, extra = {}) => noteHarnessState(key, { sessionId: sid, running: true, title: '查数据', userText: '帮我查', cwd: 'E:/w/data', model: 'm', startedAt: 1, waiting: null, step: null, subagents: 0, source: null, phase: 'start', ...extra });

test('S2 / S3：step.act / obj、waiting.obj / tool 带进在跑记录；认不出的 act 不带；老 harness 不带时形状照旧', () => {
  _resetDimensioRuns();
  const key = 'u:dimfe1';
  const ctx = { kind: 'user', key, allowDimensio: true, agents: ['dimensio'] };
  start(key, 'd-a');
  noteHarnessState(key, { sessionId: 'd-a', running: true, step: { kind: 'tool', text: 'Bash：npm test', at: 5, act: 'shell', obj: 'npm   test' }, phase: 'step' });
  let [r] = dimensioCollabDriver.live(ctx);
  assert.deepEqual(r.step, { kind: 'tool', text: 'Bash：npm test', at: 5, act: 'shell', obj: 'npm test' });
  noteHarnessState(key, { sessionId: 'd-a', running: true, step: { kind: 'tool', text: 'X', at: 6, act: 'fly', obj: 'y' }, phase: 'step' });
  [r] = dimensioCollabDriver.live(ctx);
  assert.deepEqual(r.step, { kind: 'tool', text: 'X', at: 6 }, '认不出的 act 不带');
  noteHarnessState(key, { sessionId: 'd-a', running: true, waiting: { kind: 'permission', text: 'Bash：删除文件', obj: 'rm -rf x', tool: 'Bash', id: 'p1' }, phase: 'status' });
  [r] = dimensioCollabDriver.live(ctx);
  assert.deepEqual(r.need, { kind: 'permission', text: 'Bash：删除文件', obj: 'rm -rf x', tool: 'Bash', id: 'p1' });
  noteHarnessState(key, { sessionId: 'd-a', running: true, waiting: { kind: 'question', text: '用哪个？' }, phase: 'status' });
  [r] = dimensioCollabDriver.live(ctx);
  assert.deepEqual(r.need, { kind: 'question', text: '用哪个？' }, '老 harness / 提问：只有 kind 与 text');
  noteHarnessState(key, { sessionId: 'd-a', running: true, waiting: { kind: 'question', text: '是否允许？', id: 'a1', userOnly: true }, phase: 'status' });
  [r] = dimensioCollabDriver.live(ctx);
  assert.deepEqual(r.need, { kind: 'question', text: '是否允许？', id: 'a1', userOnly: true }, '只能用户本人答的确认卡');
});

test('S5：收工带 done / error → 最近结局（回答压成一行摘要、新的在前、同一会话只留最新）；被停的、定时任务的、老 harness 不带结局的不记', () => {
  _resetDimensioRuns();
  const key = 'u:dimfe2';
  const ctx = { kind: 'user', key, allowDimensio: true, agents: ['dimensio'] };
  const taps = [];
  const off = busTap((k, o) => { if (k === key && o.type === 'dimensio.run') taps.push({ o, recent: dimensioRecent(key).length }); });
  try {
    start(key, 'd-1');
    noteHarnessState(key, { sessionId: 'd-1', running: false, phase: 'end', outcome: 'done', result: '## 结论\n查完了：**3 条**异常，见 `report.md`。' });
    assert.equal(taps.at(-1).o.live, false);
    assert.equal(taps.at(-1).recent, 1, '收工事件发出时最近结局里已经有它');
    let list = dimensioCollabDriver.recent(ctx);
    assert.equal(list.length, 1);
    assert.deepEqual(Object.keys(list[0]), ['sessionId', 'title', 'cwd', 'at', 'outcome', 'text']);
    assert.deepEqual([list[0].sessionId, list[0].title, list[0].cwd, list[0].outcome], ['d-1', '查数据', 'E:/w/data', 'done']);
    assert.equal(list[0].text, '结论 查完了：3 条异常，见 report.md。');
    // 出错
    start(key, 'd-2', { title: '跑模型' });
    noteHarnessState(key, { sessionId: 'd-2', running: false, phase: 'end', outcome: 'error', result: '上游 429：额度用完' });
    list = dimensioCollabDriver.recent(ctx);
    assert.deepEqual(list.map((x) => [x.sessionId, x.outcome, x.text]), [['d-2', 'error', '上游 429：额度用完'], ['d-1', 'done', '结论 查完了：3 条异常，见 report.md。']]);
    // 同一会话再跑一轮、被停：不记，上一条结局留着（同 Claude：人自己按的停止不算结局）
    start(key, 'd-1');
    noteHarnessState(key, { sessionId: 'd-1', running: false, phase: 'end', outcome: 'stopped', result: '' });
    assert.equal(dimensioCollabDriver.recent(ctx).find((x) => x.sessionId === 'd-1').text, '结论 查完了：3 条异常，见 report.md。');
    // 同一会话再做完一轮：只留最新
    start(key, 'd-1');
    noteHarnessState(key, { sessionId: 'd-1', running: false, phase: 'end', outcome: 'done', result: '第二轮做完了' });
    list = dimensioCollabDriver.recent(ctx);
    assert.equal(list.filter((x) => x.sessionId === 'd-1').length, 1);
    assert.equal(list[0].sessionId, 'd-1', '新的在前');
    assert.equal(list[0].text, '第二轮做完了');
    // 定时任务开的轮、老 harness 不带结局的：不记
    start(key, 'd-3', { source: 'routine' });
    noteHarnessState(key, { sessionId: 'd-3', running: false, phase: 'end', outcome: 'done', result: '日报' });
    start(key, 'd-4');
    noteHarnessState(key, { sessionId: 'd-4', running: false, phase: 'end' });
    assert.deepEqual(dimensioCollabDriver.recent(ctx).map((x) => x.sessionId).sort(), ['d-1', 'd-2']);
    // 没开 dimensio / 别的账号看不到；整账号清掉（子进程退出）不产生结局
    assert.deepEqual(dimensioCollabDriver.recent({ ...ctx, allowDimensio: false }), []);
    assert.deepEqual(dimensioCollabDriver.recent({ ...ctx, key: 'u:other' }), []);
    start(key, 'd-5');
    dropDimensioRuns(key);
    assert.ok(!dimensioCollabDriver.recent(ctx).some((x) => x.sessionId === 'd-5'));
  } finally { off(); }
});

test('S5：bridge 中途重启过（缓存里没有这一轮）收到带结局的收工：照样记，标题 / 目录取回报里的', () => {
  _resetDimensioRuns();
  const key = 'u:dimfe3';
  noteHarnessState(key, { sessionId: 'd-9', running: false, phase: 'end', title: '整理笔记', cwd: 'E:/w/notes', outcome: 'done', result: '好了' });
  assert.deepEqual(dimensioRecent(key).map((x) => [x.sessionId, x.title, x.cwd, x.text]), [['d-9', '整理笔记', 'E:/w/notes', '好了']]);
});
