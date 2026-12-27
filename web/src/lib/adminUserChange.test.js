// 成员管理页：名单读取状态、改权限的确认与还原、读的先后
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadGate, createSlots, errorKind, errorText, isUncertain, markOf, runUserChange, usersView, verifiedMarks, withMark, withTimeout } from './adminUserChange.js';

const http = (status, body) => Object.assign(new Error('HTTP ' + status), { status, body });
const offline = () => new TypeError('Failed to fetch');

test('名单视图：没读到过不算空，旧数据保留并标明', () => {
  const err = { kind: 'network', text: '' };
  assert.deepEqual(usersView({}), { view: 'loading', stale: false });
  assert.deepEqual(usersView({ usersErr: err }), { view: 'failed', stale: false });
  assert.deepEqual(usersView({ usersAt: 1 }), { view: 'empty', stale: false });
  assert.deepEqual(usersView({ count: 2, usersAt: 1 }), { view: 'list', stale: false });
  assert.deepEqual(usersView({ count: 2, usersAt: 1, usersErr: err }), { view: 'list', stale: true });
});

test('只有服务器明确拒绝才算没生效', () => {
  assert.equal(isUncertain(http(400)), false);
  assert.equal(isUncertain(http(404)), false);
  assert.equal(isUncertain(Object.assign(new Error('用户不存在'), { rejected: true })), false);
  for (const e of [http(500), http(503), http(530), offline(), Object.assign(new Error('x'), { code: 'timeout' })]) assert.equal(isUncertain(e), true);
});

test('失败原因：网关错误页的 HTML 不给人看', () => {
  assert.equal(errorKind(offline()), 'network');
  assert.equal(errorKind(http(503)), 'http');
  assert.equal(errorText(http(400, { error: '用户不存在' })), '用户不存在');
  assert.equal(errorText(http(413, '内容过大')), '内容过大');
  assert.equal(errorText(http(502, '<!DOCTYPE html><p>')), 'HTTP 502');
});

test('读的先后：晚到的旧读不盖新数据，写入前发出的读作废', () => {
  const g = createReadGate();
  const a = g.issue(), b = g.issue();
  assert.equal(g.verdict(b), 'apply'); g.applied(b);
  assert.equal(g.verdict(a), 'newer');
  const c = g.issue();
  g.wrote();
  const d = g.issue();
  assert.equal(g.verdict(c), 'outdated');
  assert.equal(g.verdict(d), 'apply');
  assert.equal(g.latest(d), true);
});

test('标记：重读成功只清「尚未核实」，按组查询', () => {
  let m = withMark({}, 'u1', 'agents:studio', 'unverified');
  m = withMark(m, 'u1', 'tier', 'saving');
  assert.equal(markOf(m, 'u1'), 'unverified');
  assert.equal(markOf(m, 'u1', 'tier'), 'saving');
  assert.equal(markOf(m, 'u2'), '');
  assert.deepEqual(verifiedMarks(m), { u1: { tier: 'saving' } });
  assert.deepEqual(withMark(verifiedMarks(m), 'u1', 'tier', ''), {});
});

// server = 服务器上的真值，shown = 界面上的值（只由 apply 与 reread 改）
function rig({ send, readOk = true, timeoutMs, recheckMs = 0 }) {
  const x = { server: true, shown: true, marks: [], reads: 0, late: [] };
  x.run = () => runUserChange({
    send: () => send(x), timeoutMs, recheckMs, onLate: (r) => x.late.push(r.outcome),
    reread: async () => { x.reads++; if (readOk) x.shown = x.server; return readOk; },
    apply: () => { x.shown = false; }, holds: () => x.shown === false,
    mark: (v) => x.marks.push([v, x.shown]),
  });
  return x;
}

test('撤权成功：保存期间显示仍是旧值，确认后才变', async () => {
  const x = rig({ send: async (s) => { s.server = false; return { ok: true }; } });
  assert.equal((await x.run()).outcome, 'saved');
  assert.deepEqual(x.marks, [['saving', true], ['', false]]);
});

test('撤权返回 503：重读后还原，不显示成已撤', async () => {
  const x = rig({ send: async () => { throw http(503); } });
  assert.equal((await x.run()).outcome, 'reverted');
  assert.equal(x.shown, true);
  assert.equal(x.marks.at(-1)[0], '');
});

test('回应丢了但已写入：重读后认定成功', async () => {
  const x = rig({ send: async (s) => { s.server = false; throw offline(); } });
  assert.equal((await x.run()).outcome, 'saved');
  assert.equal(x.shown, false);
});

test('断网且重读失败：保持上次确认的值，标尚未核实', async () => {
  const x = rig({ send: async () => { throw offline(); }, readOk: false });
  assert.equal((await x.run()).outcome, 'unverified');
  assert.deepEqual(x.marks.at(-1), ['unverified', true]);
});

test('服务器拒绝（4xx 或 200 带 error）：还原并重读', async () => {
  for (const send of [async () => { throw http(400, { error: 'no' }); }, async () => ({ error: 'no' })]) {
    const x = rig({ send });
    assert.equal((await x.run()).outcome, 'rejected');
    assert.equal(x.shown, true);
    assert.equal(x.reads, 1);
  }
});

test('200 但不是接口的 JSON：按不确定处理', async () => {
  const x = rig({ send: async () => '<html>' });
  assert.equal((await x.run()).outcome, 'reverted');
});

const tick = () => new Promise((r) => setTimeout(r, 5));

test('超时后读到旧值：不断定未生效，重读也清不掉标记，等请求有了结果再下结论', async () => {
  let finish;
  const x = rig({ send: (s) => new Promise((ok, no) => { finish = { ok: () => { s.server = false; ok({ ok: true }); }, no }; }), timeoutMs: 10 });
  assert.equal((await x.run()).outcome, 'waiting');
  assert.deepEqual(x.marks.at(-1), ['waiting', true]);
  assert.deepEqual(verifiedMarks({ u1: { tier: 'waiting' } }), { u1: { tier: 'waiting' } });
  finish.ok();
  await tick();
  assert.deepEqual([x.late, x.shown, x.marks.at(-1)[0]], [['saved'], false, '']);

  assert.equal((await x.run()).outcome, 'saved', '超时但重读已是新值');
  x.server = x.shown = true;
  assert.equal((await x.run()).outcome, 'waiting');
  finish.no(offline());
  await tick();
  assert.equal(x.late.at(-1), 'reverted');
  assert.equal(x.marks.at(-1)[0], '');
});

test('连接断了、服务器稍后才写入：隔一会儿再读一次，不误报未生效', async () => {
  const x = rig({ send: async (s) => { setTimeout(() => { s.server = false; }, 5); throw http(502); }, recheckMs: 30 });
  assert.equal((await x.run()).outcome, 'saved');
  assert.equal(x.reads, 2);
});

test('同一个人的名单从核实起就占住：连点两项只发一次', async () => {
  const slot = createSlots(), sent = [];
  const click = (id) => slot('u1', async () => { await tick(); sent.push(id); return id; });
  assert.deepEqual(await Promise.all([click('b'), click('c')]), ['b', undefined]);
  assert.equal(await click('c'), 'c');
  await assert.rejects(slot('u1', async () => { throw offline(); }));
  assert.equal(await click('d'), 'd');
  assert.deepEqual(sent, ['b', 'c', 'd']);
});

test('withTimeout：按时回来的原样通过', async () => {
  assert.equal(await withTimeout(Promise.resolve(1), 50), 1);
  await assert.rejects(withTimeout(Promise.reject(http(400)), 50), { status: 400 });
});
