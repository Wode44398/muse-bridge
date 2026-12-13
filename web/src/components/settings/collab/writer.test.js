// node --test web/src/components/settings/collab/writer.test.js
// 桩服务端：按到达顺序处理、agents / limits 整份替换（同 src/collab/spaces.mjs 的 setSpace），每一发的延迟与成败由测试控制。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpaceWriter, foldIntents, applyIntent, intentBody } from './writer.js';

const DEFAULTS = { maxLive: 6, maxChildren: 8, maxStreak: 6, maxDepth: 3 };
const RANGE = { maxLive: [1, 12], maxChildren: [1, 20], maxStreak: [1, 20], maxDepth: [1, 5] };
const AVAILABLE = ['claude', 'codex', 'agy', 'dimensio'];
const ctx = () => ({ available: AVAILABLE, defaults: DEFAULTS, range: RANGE });
const PATH = 'D:\\proj';
const ENTRY = { path: PATH, key: 'd:/proj', since: 1, askFirst: false, agents: null, memoryDir: 'D:\\proj\\memory', memorySource: 'workspace', limits: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stubServer({ delays = [], fail = new Set() } = {}) {
  const state = { space: { ...ENTRY } };
  const seen = [];
  let n = 0;
  async function send(body) {
    const i = n++;
    seen.push(JSON.parse(JSON.stringify(body)));
    await sleep(delays[i] ?? 5);
    if (fail.has(i)) throw Object.assign(new Error('HTTP 403'), { status: 403, body: { error: '拒绝' } });
    if (!body.on) { state.space = null; return { ok: true, changed: true, space: null, spaces: [] }; }
    const next = { ...(state.space || { path: body.path, since: 2, askFirst: false, agents: null, memoryDir: '', memorySource: '', limits: null }) };
    for (const k of ['agents', 'limits', 'askFirst']) if (body[k] !== undefined) next[k] = body[k];
    if (body.memoryDir !== undefined) { next.memoryDir = body.memoryDir; next.memorySource = body.memoryDir ? 'pinned' : ''; }
    state.space = next;
    // 回包里的条目不带工作空间键（同服务端）
    const { key, ...space } = next; void key;
    return { ok: true, changed: true, space, spaces: [space] };
  }
  return { state, seen, send };
}

function harness(server) {
  const changes = [];
  const w = createSpaceWriter({ send: server.send, ctx, onChange: () => changes.push(w.pending(PATH).length) });
  return { w, changes };
}

test('慢链路上先关 Claude、紧接着关 Codex：落定后两个都是关', async () => {
  const s = stubServer({ delays: [300, 10] });
  const { w } = harness(s);
  const a = w.enqueue(PATH, ENTRY, { type: 'agent', id: 'claude', on: false });
  const b = w.enqueue(PATH, ENTRY, { type: 'agent', id: 'codex', on: false });   // 点第二下时界面上的登记还是旧的
  // 两发都还在路上时，界面上叠出来的就是两个都关
  assert.deepEqual(foldIntents(PATH, ENTRY, w.pending(PATH), ctx()).agents, ['agy', 'dimensio']);
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.deepEqual(s.seen.map((x) => x.agents), [['codex', 'agy', 'dimensio'], ['agy', 'dimensio']]);
  assert.deepEqual(s.state.space.agents, ['agy', 'dimensio']);
  assert.deepEqual(w.pending(PATH), []);
});

test('setLimit(maxLive, 9) 紧跟 setLimit(maxChildren, 2)：落定后两项都在', async () => {
  const s = stubServer({ delays: [200, 5] });
  const { w } = harness(s);
  const a = w.enqueue(PATH, ENTRY, { type: 'limit', k: 'maxLive', value: 9 });
  const b = w.enqueue(PATH, ENTRY, { type: 'limit', k: 'maxChildren', value: 2 });
  assert.deepEqual(foldIntents(PATH, ENTRY, w.pending(PATH), ctx()).limits, { maxLive: 9, maxChildren: 2 });
  await Promise.all([a, b]);
  assert.deepEqual(s.state.space.limits, { maxLive: 9, maxChildren: 2 });
});

test('中间一发失败：只丢它那一项，前后的改动都在；界面叠出来的值与落定值一致', async () => {
  const s = stubServer({ delays: [50, 50, 50], fail: new Set([1]) });
  const { w } = harness(s);
  const views = [];
  const p1 = w.enqueue(PATH, ENTRY, { type: 'agent', id: 'claude', on: false });
  const p2 = w.enqueue(PATH, ENTRY, { type: 'limit', k: 'maxLive', value: 9 });
  const p3 = w.enqueue(PATH, ENTRY, { type: 'agent', id: 'codex', on: false });
  views.push(foldIntents(PATH, ENTRY, w.pending(PATH), ctx()));
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r2.error.status, 403);
  assert.equal(r3.ok, true);
  // 第三发按第一发落定后的登记算（不带失败的那一项）
  assert.deepEqual(s.seen[2], { path: PATH, on: true, agents: ['agy', 'dimensio'] });
  assert.deepEqual(s.state.space.agents, ['agy', 'dimensio']);
  assert.equal(s.state.space.limits, null);
  // 一开始叠出来的：两个都关、maxLive 9；落定后 Claude、Codex 仍是关（没有滑回去），只有 maxLive 回到默认
  assert.deepEqual(views[0].agents, ['agy', 'dimensio']);
  assert.deepEqual(views[0].limits, { maxLive: 9 });
});

test('失败那一发之后排的，看到的底是失败之前落定的那份', async () => {
  const s = stubServer({ delays: [30, 30], fail: new Set([0]) });
  const { w } = harness(s);
  const p1 = w.enqueue(PATH, ENTRY, { type: 'ask', on: true });
  const p2 = w.enqueue(PATH, ENTRY, { type: 'limit', k: 'maxDepth', value: 5 });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, true);
  assert.equal(s.state.space.askFirst, false);
  assert.deepEqual(s.state.space.limits, { maxDepth: 5 });
  assert.deepEqual(s.seen[1], { path: PATH, on: true, limits: { maxDepth: 5 } });
});

test('算不出请求体的意图（越界）不发、不挡后面的', async () => {
  const s = stubServer();
  const { w } = harness(s);
  const p1 = w.enqueue(PATH, ENTRY, { type: 'limit', k: 'maxLive', value: 99 });
  const p2 = w.enqueue(PATH, ENTRY, { type: 'agent', id: 'agy', on: false });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { ok: false, reason: 'range' });
  assert.equal(r2.ok, true);
  assert.equal(s.seen.length, 1);
  assert.deepEqual(s.state.space.agents, ['claude', 'codex', 'dimensio']);
});

test('队列空了以后再写：拿调用方给的新登记当底；两个空间各排各的', async () => {
  const s = stubServer();
  const { w } = harness(s);
  await w.enqueue(PATH, ENTRY, { type: 'agent', id: 'claude', on: false });
  // 别的设备期间改过（调用方重拉到的登记）
  const fresh = { ...ENTRY, agents: ['claude', 'agy'] };
  s.state.space = { ...fresh };
  await w.enqueue(PATH, fresh, { type: 'agent', id: 'codex', on: true });
  assert.deepEqual(s.state.space.agents, ['claude', 'codex', 'agy']);
  // 另一个空间不排在这一列里
  const other = { ...ENTRY, path: 'E:\\x', key: 'e:/x' };
  const p = w.enqueue('E:\\x', other, { type: 'ask', on: true });
  assert.deepEqual(w.pending(PATH), []);
  assert.equal(w.pending('E:\\x').length, 1);
  await p;
});

test('先「关闭协作」、后面又排了别的改动：关闭落定后排着的改动不发，空间保持关着', async () => {
  const s = stubServer({ delays: [100, 5, 5] });
  const { w } = harness(s);
  const p1 = w.enqueue(PATH, ENTRY, { type: 'off' });
  const p2 = w.enqueue(PATH, ENTRY, { type: 'agent', id: 'codex', on: false });   // 关闭还在路上时又拨了一下
  const p3 = w.enqueue(PATH, ENTRY, { type: 'limit', k: 'maxLive', value: 9 });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, true);
  assert.deepEqual(r2, { ok: false, reason: 'off' });
  assert.deepEqual(r3, { ok: false, reason: 'off' });
  assert.deepEqual(s.seen, [{ path: PATH, on: false }], '只发出了关闭那一个请求');
  assert.equal(s.state.space, null, '落定后空间是关的');
  // 关着的空间重新打开照常发
  const r4 = await w.enqueue(PATH, null, { type: 'on' });
  assert.equal(r4.ok, true);
  assert.deepEqual(s.seen[1], { path: PATH, on: true });
});

test('意图的请求体与叠加', () => {
  const c = ctx();
  assert.deepEqual(intentBody(PATH, ENTRY, { type: 'limits' }, c), { ok: true, body: { path: PATH, on: true, limits: null } });
  assert.deepEqual(intentBody(PATH, ENTRY, { type: 'mem', dir: '' }, c), { ok: true, body: { path: PATH, on: true, memoryDir: '' } });
  assert.deepEqual(intentBody(PATH, ENTRY, { type: 'off' }, c), { ok: true, body: { path: PATH, on: false } });
  assert.deepEqual(intentBody(PATH, null, { type: 'ask', on: true }, c), { ok: false, reason: 'off' }, '空间关着：改项不发');
  assert.deepEqual(intentBody(PATH, null, { type: 'on' }, c), { ok: true, body: { path: PATH, on: true } });
  assert.deepEqual(intentBody(PATH, { ...ENTRY, agents: ['agy'] }, { type: 'agent', id: 'agy', on: false }, c), { ok: false, reason: 'last' });
  assert.equal(applyIntent(PATH, ENTRY, { type: 'off' }, c), null);
  assert.deepEqual(applyIntent(PATH, ENTRY, { type: 'mem', dir: 'D:\\m' }, c).memorySource, 'pinned');
  // 记忆目录与开 / 关不先显示
  assert.equal(foldIntents(PATH, ENTRY, [{ type: 'mem', dir: 'D:\\m' }, { type: 'off' }], c), ENTRY);
  assert.equal(foldIntents(PATH, null, [{ type: 'ask', on: true }], c), null);
});
