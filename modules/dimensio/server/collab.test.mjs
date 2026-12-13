// dimensio 协作驱动与在跑缓存：harness 回报 → 按账号缓存 → live 字段齐全；总线 dimensio.run；收工、子进程退出、对账清僵尸。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dim-collab-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = tmp;

const { noteHarnessState, dimensioRuns, dimensioSessionCwd, dropDimensioRuns, reconcileDimensioRuns, _resetDimensioRuns } = await import('./runtime/collab-live.mjs');
const { dimensioCollabDriver } = await import('./collab.mjs');
const { normRun } = await import('@bridge/core/collab/presence.mjs');
const { busSubscribe } = await import('@bridge/core/runtime/bus.mjs');
test.after(() => { _resetDimensioRuns(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const FIELDS = ['ref', 'agent', 'sessionId', 'title', 'userText', 'cwd', 'ws', 'startedAt', 'state', 'need', 'step', 'bg', 'subagents', 'source', 'model'];
function listen(key) {
  const got = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === 'dimensio.run') got.push(o); } }, end() {} };
  return { got, off: busSubscribe(key, res) };
}

test('回报 → 缓存 → live 字段齐全；等人 → needs-you；总线 dimensio.run；只有最近一步变了的不发总线', () => {
  _resetDimensioRuns();
  const key = 'u:dim';
  const L = listen(key);
  try {
    assert.equal(noteHarnessState(key, { sessionId: 'd-1', running: true, title: '查数据', userText: '帮我查一下', cwd: 'E:/w/data', model: 'mimo', startedAt: 11, waiting: null, step: null, subagents: 0, source: null, phase: 'start' }), true);
    assert.equal(L.got.length, 1);
    assert.deepEqual([L.got[0].sessionId, L.got[0].live, L.got[0].state], ['d-1', true, 'running']);
    noteHarnessState(key, { sessionId: 'd-1', running: true, step: { kind: 'tool', text: 'Read：a.csv', at: 5 }, subagents: 1, phase: 'step' });
    assert.equal(L.got.length, 1, '只是最近一步变了：不发总线');
    noteHarnessState(key, { sessionId: 'd-1', running: true, waiting: { kind: 'permission', text: 'Bash：rm x' }, phase: 'status' });
    assert.equal(L.got.length, 2);
    assert.equal(L.got[1].state, 'needs-you');
    const ctx = { kind: 'user', key, allowDimensio: true, agents: ['dimensio'] };
    const [r] = dimensioCollabDriver.live(ctx).map((x) => normRun('dimensio', x));
    assert.deepEqual(Object.keys(r), FIELDS);
    assert.equal(r.ref, 'dimensio:d-1');
    assert.equal(r.title, '查数据');
    assert.equal(r.userText, '帮我查一下', '后来的回报没带 userText：沿用开工那次的');
    assert.equal(r.cwd, 'E:/w/data');
    assert.equal(r.state, 'needs-you');
    assert.deepEqual(r.need, { kind: 'permission', text: 'Bash：rm x' });
    assert.deepEqual([r.step.kind, r.step.text], ['tool', 'Read：a.csv'], '最近一步保留');
    assert.equal(r.model, 'mimo');
    assert.equal(dimensioCollabDriver.live({ ...ctx, allowDimensio: false }).length, 0);
    assert.equal(dimensioCollabDriver.live({ ...ctx, key: 'u:other' }).length, 0, '别的账号看不到');
    // 收工
    noteHarnessState(key, { sessionId: 'd-1', running: false, phase: 'end' });
    assert.equal(dimensioRuns(key).length, 0);
    assert.equal(L.got.at(-1).live, false);
    assert.equal(dimensioSessionCwd(key, 'd-1'), 'E:/w/data', '收工后还记得目录（最近结局归工作空间用）');
    assert.equal(noteHarnessState(key, { sessionId: '../bad id', running: true }), false, '会话 id 认不出就不收');
  } finally { L.off(); }
});

test('乱序：比已记的号小的整条丢掉——收工后同一轮迟到的回报复活不了、开工晚到盖不掉等人卡；下一轮照常开始；不带号的照旧', () => {
  _resetDimensioRuns();
  const key = 'u:seq';
  const base = { sessionId: 'q-1', title: 't', cwd: 'E:/w/q', model: 'm', startedAt: 100, step: null, subagents: 0, source: null };
  // 发出顺序：开工 10 → 等人 11 → 一步 12 → 收工 13；到达顺序：等人 11、开工 10、收工 13、一步 12
  assert.equal(noteHarnessState(key, { ...base, running: true, waiting: { kind: 'question', text: '用哪个？' }, phase: 'status', seq: 11 }), true);
  assert.equal(noteHarnessState(key, { ...base, running: true, waiting: null, phase: 'start', seq: 10 }), false, '开工晚到：丢');
  assert.deepEqual(dimensioRuns(key)[0].waiting, { kind: 'question', text: '用哪个？' }, '等人卡没被盖掉');
  assert.equal(noteHarnessState(key, { ...base, running: false, phase: 'end', seq: 13 }), true);
  assert.equal(noteHarnessState(key, { ...base, running: true, waiting: null, step: { kind: 'tool', text: 'x', at: 1 }, phase: 'step', seq: 12 }), false, '收工后同一轮迟到：丢');
  assert.equal(dimensioRuns(key).length, 0, '没有僵尸');
  assert.equal(noteHarnessState(key, { ...base, running: false, phase: 'end', seq: 13 }), false, '同号重复：丢');
  // 下一轮：号更大，照常开始
  assert.equal(noteHarnessState(key, { ...base, running: true, startedAt: 200, phase: 'start', seq: 20 }), true);
  assert.equal(dimensioRuns(key)[0].startedAt, 200);
  // 别的会话、别的账号各记各的号
  assert.equal(noteHarnessState(key, { ...base, sessionId: 'q-2', running: true, phase: 'start', seq: 5 }), true);
  assert.equal(noteHarnessState('u:else', { ...base, running: true, phase: 'start', seq: 5 }), true);
  // 旧 harness 不带号：来一条认一条
  assert.equal(noteHarnessState(key, { ...base, sessionId: 'q-3', running: true, phase: 'start' }), true);
  assert.equal(noteHarnessState(key, { ...base, sessionId: 'q-3', running: false, phase: 'end' }), true);
  assert.equal(dimensioRuns(key).map((r) => r.sessionId).sort().join(','), 'q-1,q-2');
});

test('防僵尸：子进程退出整账号清；对账清掉不在跑的、实例没了的、连续问不到的', async () => {
  _resetDimensioRuns();
  noteHarnessState('admin', { sessionId: 'a-1', running: true });
  assert.equal(dropDimensioRuns('admin'), 1);
  assert.equal(dimensioRuns('admin').length, 0);

  noteHarnessState('admin', { sessionId: 'a-1', running: true });
  noteHarnessState('admin', { sessionId: 'a-2', running: true });
  noteHarnessState('u:gone', { sessionId: 'g-1', running: true });
  noteHarnessState('u:mute', { sessionId: 'm-1', running: true });
  // 「刚回报的不清」的窗口：把时间往回拨
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try {
    const instances = [
      { key: 'admin', alive: true, busyRuns: async () => ['a-2'] },
      { key: 'u:mute', alive: true, busyRuns: async () => null },
    ];
    await reconcileDimensioRuns(instances);
    assert.deepEqual(dimensioRuns('admin').map((r) => r.sessionId), ['a-2'], '不在跑的清掉');
    assert.equal(dimensioRuns('u:gone').length, 0, '实例没了整账号清');
    assert.equal(dimensioRuns('u:mute').length, 1, '问不到一次先留着');
    await reconcileDimensioRuns(instances);
    assert.equal(dimensioRuns('u:mute').length, 0, '连续两次问不到清掉');
  } finally { Date.now = realNow; }
});

test('projects：实例没在跑（不拉起）回上一次的 / 空表；没开 dimensio 空表', async () => {
  assert.deepEqual(await dimensioCollabDriver.projects({ kind: 'user', key: 'u:none', allowDimensio: true }), []);
  assert.deepEqual(await dimensioCollabDriver.projects({ kind: 'admin', key: 'admin', allowDimensio: false }), []);
});
