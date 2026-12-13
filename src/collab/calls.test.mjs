// 调用台账（协作第 3 期 S4）：记、改、查、裁、落盘与读回、总线。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'calls-root-'));
const C = await import('./calls.mjs');
const { busSubscribe } = await import('../runtime/bus.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const G = 'agy-session-0001';

let dir, ctx;
beforeEach(() => {
  C._resetCalls();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'calls-'));
  ctx = { key: 'admin', dataDir: dir };
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const fileOf = () => path.join(dir, 'collab-calls.json');

function listen(key) {
  const got = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === 'collab.call') got.push(o.call); } }, end() {} };
  return { got, off: busSubscribe(key, res) };
}

test('newCall：生成 call_<8hex>、字段规整（brief 截 2000、to.sid 可空）、按 id 取回；没有数据目录 / from 不对不记', () => {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: A, title: '父' }, to: { agent: 'agy', sid: null, title: '子' }, brief: { title: '子', text: 'x'.repeat(3000) }, ws: dir });
  assert.match(c.id, C.CALL_RE);
  assert.equal(c.state, 'starting');
  assert.equal(c.to.sid, null);
  assert.equal(c.brief.text.length, 2000);
  assert.equal(c.receipt, false);
  assert.deepEqual(C.callById(ctx, c.id), c);
  assert.equal(C.callById(ctx, 'call_nope'), null);
  assert.equal(C.newCall({ key: 'x' }, { from: { sid: A }, to: {} }), null, '没有数据目录');
  assert.equal(C.newCall(ctx, { from: { sid: 'bad' }, to: {} }), null, 'from.sid 不对');
});

test('updateCall：只认白名单字段；to 按字段合并、补上 sid 后能按会话查到；nonces 追加去重；返回副本改了不污染', () => {
  const c = C.newCall(ctx, { kind: 'spawn', from: { sid: A }, to: { agent: 'agy', sid: null } });
  const u = C.updateCall(ctx, c.id, { state: 'running', to: { sid: G, name: 'kid' }, nonces: ['abcdef012345', 'abcdef012345'], bogus: 1, kind: 'open' });
  assert.equal(u.state, 'running');
  assert.equal(u.to.sid, G);
  assert.equal(u.to.agent, 'agy');
  assert.equal(u.to.name, 'kid');
  assert.deepEqual(u.nonces, ['abcdef012345']);
  assert.equal(u.kind, 'spawn', 'kind 不能改');
  assert.equal(u.bogus, undefined);
  assert.equal(C.callAgentOf(ctx, G), 'agy');
  u.state = 'done';
  assert.equal(C.callById(ctx, c.id).state, 'running');
  assert.equal(C.updateCall(ctx, c.id, { state: 'nonsense' }).state, 'running', '不认识的状态不改');
  assert.equal(C.updateCall(ctx, 'call_00000000', { state: 'done' }), null);
});

test('callsOf / peersOf / callAgentOf：按会话查，最近的在前；peers 去重、不含自己', () => {
  const c1 = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: A }, to: { agent: 'agy', sid: G, title: 'g' } });
  const c2 = C.newCall(ctx, { kind: 'message', from: { agent: 'agy', sid: G }, to: { agent: 'claude', sid: B, name: 'bee' } });
  const c3 = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'agy', sid: G } });
  assert.deepEqual(C.callsOf(ctx, { sid: G }).map((c) => c.id), [c3.id, c2.id, c1.id]);
  assert.deepEqual(C.callsOf(ctx, { sid: A }).map((c) => c.id), [c3.id, c1.id]);
  assert.deepEqual(C.callsOf(ctx, { agent: 'codex', sid: G }), [], 'agent 不对就不算');
  assert.deepEqual(C.peersOf(ctx, G).map((p) => [p.agent, p.sid, p.callId]), [['claude', A, c3.id], ['claude', B, c2.id]]);
  assert.equal(C.callAgentOf(ctx, B), 'claude');
  assert.equal(C.callAgentOf(ctx, 'unknown-sid-1'), '');
});

test('落盘：同一个 tick 合成一次写；_reloadCalls 后读回；超过 30 天的、坏条目读入时丢掉', async () => {
  const c = C.newCall(ctx, { kind: 'message', from: { sid: A }, to: { sid: B }, receipt: true });
  C.updateCall(ctx, c.id, { state: 'done', result: 'r'.repeat(900), turns: 1 });
  await tick();
  assert.equal(existsSync(fileOf()), false, '写盘有一小段去抖，不是每次变化都写');
  await new Promise((r) => setTimeout(r, 450));
  const disk = JSON.parse(readFileSync(fileOf(), 'utf8'));
  assert.equal(disk.v, 1);
  assert.equal(disk.calls.length, 1);
  assert.equal(disk.calls[0].result.length, 400);
  C._reloadCalls();
  assert.equal(C.callById(ctx, c.id).state, 'done', '读回');
  const old = { ...disk.calls[0], id: 'call_00000001', at: Date.now() - 31 * 24 * 60 * 60_000 };
  writeFileSync(fileOf(), JSON.stringify({ v: 1, calls: [old, { id: 'nope' }, disk.calls[0]] }));
  C._resetCalls();
  assert.equal(C.callById(ctx, 'call_00000001'), null);
  assert.equal(C.callsOf(ctx, { sid: A }).length, 1);
});

test('裁到 500 条；没有调用的身份不建文件', async () => {
  for (let i = 0; i < 505; i++) C.newCall(ctx, { kind: 'message', from: { sid: A }, to: { sid: B } });
  assert.equal(C.callsOf(ctx, { sid: A }).length, 500);
  await tick();
  const d2 = mkdtempSync(path.join(tmpdir(), 'calls-empty-'));
  try {
    C.callsOf({ key: 'u:x', dataDir: d2 }, { sid: A });
    await tick();
    assert.equal(existsSync(path.join(d2, 'collab-calls.json')), false);
  } finally { rmSync(d2, { recursive: true, force: true }); }
});

test('总线：新增与有变化的修改各发一帧 collab.call；没变化的修改不发', () => {
  const L = listen('admin');
  try {
    const c = C.newCall(ctx, { kind: 'open', from: { sid: A }, to: { sid: B } });
    C.updateCall(ctx, c.id, { state: 'running' });
    C.updateCall(ctx, c.id, { state: 'running' });
    assert.deepEqual(L.got.map((x) => x.state), ['starting', 'running']);
    assert.equal(L.got[0].id, c.id);
    assert.equal(L.got[0].brief, undefined, '总线只发精简视图（不带说明正文）');
    assert.equal(L.got[0].nonces, undefined);
  } finally { L.off(); }
});

test('markSessionGone：删掉的会话那一端标 gone，peersOf 不再列它；历史留着', () => {
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'agy', sid: G } });
  assert.equal(C.markSessionGone(ctx, G), 1);
  assert.equal(C.markSessionGone(ctx, G), 0, '再标一次不算');
  assert.deepEqual(C.peersOf(ctx, A), []);
  assert.equal(C.callById(ctx, c.id).to.gone, true);
  assert.equal(C.callById(ctx, c.id).to.sid, G, '历史留着');
});

test('setCollecting / isCollecting（S6：chat.send 带 wait 时「有人在等」）：按身份 + 调用号，撤掉即失效；_resetCalls 清掉；callView 是精简视图', () => {
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'claude', sid: B }, brief: { title: 't', text: '原文' } });
  assert.equal(C.isCollecting(ctx, c.id), false);
  C.setCollecting(ctx, c.id, true);
  assert.equal(C.isCollecting(ctx, c.id), true);
  assert.equal(C.isCollecting({ key: 'u:other', dataDir: path.join(dir, 'other') }, c.id), false, '别的身份不算');
  C.setCollecting(ctx, c.id, false);
  assert.equal(C.isCollecting(ctx, c.id), false);
  C.setCollecting(ctx, 'nope', true);
  assert.equal(C.isCollecting(ctx, 'nope'), false, '不认的 id 不记');
  C.setCollecting(ctx, c.id, true);
  C._resetCalls();
  assert.equal(C.isCollecting(ctx, c.id), false);
  const v = C.callView(c);
  assert.equal(v.brief, undefined);
  assert.equal(v.nonces, undefined);
  assert.equal(v.title, 't');
});
