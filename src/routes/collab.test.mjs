// /api/collab/*：账号隔离（甲看不到乙的在跑与协作空间）、插件沙箱 403、路径越界被拒；hello 帧带 collabV。
// 第 3 期 S6：/api/collab/calls、/api/collab/family、/api/collab/seen 的账号隔离与快照 403，「看过」的读写、过期与上界，总线 collab.call 到得了订阅者。
// 第 4 期 G3：总览带 groups 与 agents[].hint（协作空间外 groups 为空）；/api/collab/groups、board、group、group/set、group/handover、agents 的
// 账号隔离、快照 403、用户写看板（by:'user'）与改组。
// 前端落地方案：GET /api/collab/spaces（S4）的形状、账号隔离与快照 403；collabV 为 5（S10）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-route-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_MODULES_SKIP = 'all';
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
for (const d of ['vault', 'users/alice/proj', 'users/bob/proj', 'outside']) mkdirSync(path.join(tmp, d), { recursive: true });

const { registerCollabRoutes } = await import('./collab.mjs');
const { tryStartGen, clearCurrentGenIfMatches } = await import('../runtime/gen.mjs');
const { pathKey } = await import('../collab/paths.mjs');
const { contextFor } = await import('../runtime/identity.mjs');
const { newCall, updateCall, flushCallsNow } = await import('../collab/calls.mjs');
const { addLink, familyLink } = await import('../runtime/session-family.mjs');
const { postNotice } = await import('../runtime/notices.mjs');
const { busSubscribe } = await import('../runtime/bus.mjs');
const seenMod = await import('../collab/seen.mjs');
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const WHO = {
  alice: { kind: 'user', user: 'alice', name: 'alice', tier: 'pro', agents: ['claude'] },
  bob: { kind: 'user', user: 'bob', name: 'bob', tier: 'pro', agents: ['claude'] },
  snap: { kind: 'snap', token: 'tok', dir: path.join(tmp, 'vault') },
  admin: { kind: 'admin' },
};

const handlers = new Map();
registerCollabRoutes({ on: (m, p, fn) => handlers.set(`${m} ${p}`, fn) }, { identify: (req) => WHO[req.who] || { kind: 'none' } });

async function call(method, p, who, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { who, method, url: p, headers: { 'content-type': 'application/json' } });
  let status = 0, out = '';
  await new Promise((resolve) => {
    const res = { writeHead(s) { status = s; }, end(c) { out = c || ''; resolve(); } };
    Promise.resolve(handlers.get(`${method} ${p.split('?')[0]}`)(req, res, new URL('http://x' + p))).catch(resolve);
  });
  let json = null; try { json = JSON.parse(out); } catch {}
  return { status, json };
}

test('总览：形状齐全；只回自己的在跑轮（甲看不到乙的）', async () => {
  const g = { sessionId: 'alice-s1', userText: '甲在干活', startedAt: 1, done: false, collabCwd: path.join(tmp, 'users', 'alice', 'proj') };
  assert.ok(tryStartGen('u:alice', g).ok);
  try {
    const a = await call('GET', '/api/collab/overview', 'alice');
    assert.equal(a.status, 200);
    assert.deepEqual(Object.keys(a.json), ['rev', 'agents', 'workspaces', 'runs', 'recent', 'groups', 'groupsAllRev']);
    assert.ok(Number.isInteger(a.json.groupsAllRev) && a.json.groupsAllRev > 0, '前端第二批 S1：全部未归档的组的号（没有协作空间也给，同总线 collab.groups 的 allRev）');
    assert.deepEqual(a.json.agents.map((x) => x.id), ['claude']);
    assert.deepEqual(Object.keys(a.json.agents[0]), ['id', 'label', 'hint'], '第 4 期：agents 多带 hint');
    assert.ok(a.json.agents[0].hint.length > 0, '没改过的用默认一句');
    assert.deepEqual(a.json.groups, [], '协作空间外没有工作组');
    assert.deepEqual(a.json.runs.map((r) => r.ref), ['claude:alice-s1']);
    assert.equal(a.json.runs[0].ws, pathKey(path.join(tmp, 'users', 'alice', 'proj')), '对不上项目就按 cwd 现造一条工作空间');
    assert.ok(a.json.workspaces.some((w) => w.key === a.json.runs[0].ws));
    const b = await call('GET', '/api/collab/overview', 'bob');
    assert.equal(b.status, 200);
    assert.deepEqual(b.json.runs, [], '乙看不到甲的');
  } finally { clearCurrentGenIfMatches('u:alice', g); }
});

test('插件沙箱 403；没登录 401', async () => {
  assert.equal((await call('GET', '/api/collab/overview', 'snap')).status, 403);
  assert.equal((await call('POST', '/api/collab/space', 'snap', { path: path.join(tmp, 'vault'), on: true })).status, 403);
  assert.equal((await call('GET', '/api/collab/overview', 'nobody')).status, 401);
});

test('协作空间：成员只能开自己空间里的（越界 403）；甲开的乙看不到', async () => {
  const out = await call('POST', '/api/collab/space', 'alice', { path: path.join(tmp, 'outside'), on: true });
  assert.equal(out.status, 403);
  const mine = path.join(tmp, 'users', 'alice', 'proj');
  const ok = await call('POST', '/api/collab/space', 'alice', { path: mine, on: true, askFirst: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.changed, true);
  assert.equal(ok.json.space.askFirst, true);
  const a = await call('GET', '/api/collab/overview', 'alice');
  const w = a.json.workspaces.find((x) => x.key === pathKey(mine));
  assert.ok(w && w.collab && w.collab.askFirst === true, '总览里这条带 collab');
  const b = await call('GET', '/api/collab/overview', 'bob');
  assert.equal(b.json.workspaces.some((x) => x.collab), false);
  assert.equal((await call('POST', '/api/collab/space', 'alice', { path: mine })).status, 400, '没给 on');
  assert.equal((await call('POST', '/api/collab/space', 'alice', [1])).status, 400);
});

// hello 帧：直接跑 /api/stream 会给管理员挂上 ~/.claude/projects 的目录监听（真实家目录），这里只核对帧里那一行与版本号
test('hello 帧带 collabV: 5（前端落地方案 S1–S10：collab.runs 带组表与工作空间、活动与待处理结构化、GET /api/collab/spaces …）', async () => {
  const { COLLAB_V } = await import('../collab/presence.mjs');
  assert.equal(COLLAB_V, 5);
  const src = readFileSync(new URL('./overview.mjs', import.meta.url), 'utf8');
  const hello = src.slice(src.indexOf("type: 'hello'"), src.indexOf('rememberCollabCtx(ctx);'));
  assert.match(hello, /collabV: COLLAB_V/, 'hello 帧里带 collabV');
});

test('协作空间 limits（第 3 期）：POST 收 limits，越界 400；不给 = 不改，null 回默认值', async () => {
  const mine = path.join(tmp, 'users', 'bob', 'proj');
  const on = await call('POST', '/api/collab/space', 'bob', { path: mine, on: true, limits: { maxLive: 2, maxDepth: 4 } });
  assert.equal(on.status, 200);
  assert.deepEqual(on.json.space.limits, { maxLive: 2, maxDepth: 4 });
  assert.equal((await call('POST', '/api/collab/space', 'bob', { path: mine, on: true, limits: { maxDepth: 9 } })).status, 400);
  assert.equal((await call('POST', '/api/collab/space', 'bob', { path: mine, on: true, limits: 'x' })).status, 400);
  const keep = await call('POST', '/api/collab/space', 'bob', { path: mine, on: true, askFirst: true });
  assert.deepEqual(keep.json.space.limits, { maxLive: 2, maxDepth: 4 }, '不给 limits = 不改');
  const reset = await call('POST', '/api/collab/space', 'bob', { path: mine, on: true, limits: null });
  assert.equal(reset.json.space.limits, null);
});

test('协作空间完整条目 GET /api/collab/spaces（S4）：path / key / limits / memoryDir 都在；defaults 与 range；按账号分开；快照 403', async () => {
  const mine = path.join(tmp, 'users', 'alice', 'proj');
  assert.equal((await call('POST', '/api/collab/space', 'alice', { path: mine, on: true, limits: { maxChildren: 3 } })).status, 200);
  const r = await call('GET', '/api/collab/spaces', 'alice');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['spaces', 'defaults', 'range', 'builtin', 'global']);
  const sp = r.json.spaces.find((s) => pathKey(s.path) === pathKey(mine));
  assert.ok(sp);
  assert.deepEqual(Object.keys(sp), ['path', 'key', 'since', 'askFirst', 'debug', 'agents', 'memoryDir', 'memorySource', 'limits']);
  assert.equal(sp.key, pathKey(mine), 'key 同总览的工作空间键');
  assert.deepEqual(sp.limits, { maxChildren: 3 }, '存着的那几项；生效值 = defaults 叠上它');
  assert.equal(typeof sp.memoryDir, 'string');
  // 12-13：内置默认全部不限（0）；没设全局时 defaults = builtin
  assert.deepEqual(r.json.defaults, { maxLive: 0, maxChildren: 0, maxStreak: 0, maxDepth: 0 });
  assert.deepEqual(r.json.builtin, { maxLive: 0, maxChildren: 0, maxStreak: 0, maxDepth: 0 });
  assert.equal(r.json.global, null);
  assert.deepEqual(r.json.range, { maxLive: [1, 24], maxChildren: [1, 20], maxStreak: [1, 20], maxDepth: [1, 5] });
  const b = await call('GET', '/api/collab/spaces', 'bob');
  assert.equal(b.json.spaces.some((s) => pathKey(s.path) === pathKey(mine)), false, '乙看不到甲的');
  assert.equal((await call('GET', '/api/collab/spaces', 'snap')).status, 403);
  assert.equal((await call('GET', '/api/collab/spaces', 'nobody')).status, 401);
});

// —— 第 3 期 S6 ——
const ctxOf = (who) => contextFor(WHO[who]);
const SA = 'aaaaaaaa-0000-4000-8000-00000000a001', SB = 'bbbbbbbb-0000-4000-8000-00000000b002', SC = 'cccccccc-0000-4000-8000-00000000c003';
const get = (p, who) => call('GET', p, who);

test('调用台账 GET /api/collab/calls：按会话列（out / in、精简视图）、按 id 取全文；甲的乙看不到；快照 403；参数不对 400', async () => {
  const a = ctxOf('alice');
  const c1 = newCall(a, { kind: 'message', from: { agent: 'claude', sid: SA, title: '甲的 A' }, to: { agent: 'claude', sid: SB }, brief: { title: '', text: '帮我看下 a.js（说明原文）' }, receipt: true, state: 'running' });
  const c2 = newCall(a, { kind: 'open', from: { agent: 'agy', sid: SB }, to: { agent: 'claude', sid: SA }, brief: { title: '开个会话', text: 'x' }, receipt: true, state: 'starting' });
  updateCall(a, c1.id, { nonces: ['0123456789ab'] });
  const list = await get(`/api/collab/calls?session=${SA}`, 'alice');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.calls.map((c) => [c.id, c.dir]), [[c2.id, 'in'], [c1.id, 'out']], '新的在前；发出 out、收到 in');
  assert.equal(list.json.calls[1].brief, undefined, '列表是精简视图：没有说明原文');
  assert.equal(list.json.calls[1].nonces, undefined);
  assert.deepEqual(Object.keys(list.json.calls[1]).sort(), ['at', 'dir', 'endedAt', 'from', 'id', 'kind', 'receipt', 'result', 'state', 'title', 'to', 'turns', 'userTouched'].sort());
  // agent 过滤：SB 作为 agy 会话只出现在 c2
  assert.deepEqual((await get(`/api/collab/calls?session=${SB}&agent=agy`, 'alice')).json.calls.map((c) => c.id), [c2.id]);
  assert.deepEqual((await get(`/api/collab/calls?session=${SA}&limit=1`, 'alice')).json, { calls: [list.json.calls[0]], more: true });
  const one = await get(`/api/collab/calls?id=${c1.id}`, 'alice');
  assert.equal(one.status, 200);
  assert.equal(one.json.call.brief.text, '帮我看下 a.js（说明原文）', '按 id 取全文');
  assert.deepEqual(one.json.call.nonces, ['0123456789ab']);
  // 账号隔离：乙看不到甲的
  assert.deepEqual((await get(`/api/collab/calls?session=${SA}`, 'bob')).json.calls, []);
  assert.equal((await get(`/api/collab/calls?id=${c1.id}`, 'bob')).status, 404);
  assert.equal((await get(`/api/collab/calls?session=${SA}`, 'snap')).status, 403);
  assert.equal((await get('/api/collab/calls', 'alice')).status, 400);
  assert.equal((await get('/api/collab/calls?id=nope', 'alice')).status, 400);
  assert.equal((await get('/api/collab/calls?session=' + SA, 'nobody')).status, 401);
});

test('总线 collab.call：新增 / 改动的调用推到这个账号的订阅者（精简视图），别的账号收不到', async () => {
  const got = { alice: [], bob: [] };
  const sub = (key, into) => busSubscribe(key, { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === 'collab.call') into.push(o); } }, end() {} });
  const a = ctxOf('alice');
  const offA = sub(a.key, got.alice), offB = sub(ctxOf('bob').key, got.bob);
  try {
    const c = newCall(a, { kind: 'message', from: { agent: 'claude', sid: SA }, to: { agent: 'codex', sid: SC }, brief: { title: 't', text: '原文不上总线' }, receipt: true, state: 'running' });
    updateCall(a, c.id, { state: 'done', endedAt: Date.now(), result: '好了' });
    assert.deepEqual(got.alice.map((e) => [e.call.id, e.call.state]), [[c.id, 'running'], [c.id, 'done']]);
    assert.equal(got.alice[0].call.brief, undefined, '只带精简视图');
    assert.equal(got.bob.length, 0);
  } finally { offA(); offB(); }
});

test('GET /api/collab/family：一端是这一家的父子关系 + 收件箱条数；这一家没开 403；快照 403；乙看不到甲的', async () => {
  const a = ctxOf('alice');
  addLink(a, SB, { parent: SA, title: '子会话', name: 'kid' });
  addLink(a, SC, { parent: SB, parentTitle: '子会话的标题', title: '孙会话', name: 'grandkid', toolUseId: 'toolu_01abc', auto: true, task: 'task_0123abcd' });
  const fam = await get('/api/collab/family?agent=claude', 'alice');
  assert.equal(fam.status, 200);
  const byId = Object.fromEntries(fam.json.links.map((l) => [l.id, l]));
  assert.deepEqual(byId[SB], { id: SB, agent: 'claude', parent: SA, parentAgent: 'claude', root: SA, title: '子会话', name: 'kid', kind: 'fresh', at: byId[SB].at });
  assert.equal(byId[SC].root, SA, 'root = 顶层祖先');
  assert.equal(byId[SC].parentTitle, '子会话的标题', '父会话的标题带出来（前端画「谁开的」用）；没记的不带这个字段');
  assert.deepEqual([byId[SC].auto, byId[SC].task], [true, 'task_0123abcd'], '直接开始档自动开的带 auto、有卡片台账号的带 task');
  assert.equal(byId[SC].toolUseId, 'toolu_01abc', '开出它的那次工具调用带出来（「已开始」卡按它对上）；没记的不带（见上一条 deepEqual）');
  assert.deepEqual(fam.json.inbox, {});
  assert.equal((await get('/api/collab/family?agent=agy', 'alice')).status, 403, 'agy 对甲没开');
  assert.equal((await get('/api/collab/family', 'alice')).status, 400);
  assert.equal((await get('/api/collab/family?agent=claude', 'snap')).status, 403);
  assert.deepEqual((await get('/api/collab/family?agent=claude', 'bob')).json.links, []);
});

test('POST /api/collab/family/remove：把一个会话移出会话树（不查它还在不在）；不在自己树里的 404；快照 403；缺 id 400', async () => {
  const a = ctxOf('alice');
  addLink(a, SB, { parent: SA, title: '子会话' });
  addLink(a, SC, { parent: SB, title: '孙会话' });
  const rm = (who, body) => call('POST', '/api/collab/family/remove', who, body);
  assert.equal((await rm('snap', { id: SB })).status, 403);
  assert.equal((await rm('alice', {})).status, 400);
  const bob = await rm('bob', { id: SB });
  assert.deepEqual([bob.status, bob.json], [404, { error: '会话树中没有此会话' }], '别人的会话');
  assert.ok(familyLink(a, SB));
  const ok = await rm('alice', { id: SB });
  assert.deepEqual([ok.status, ok.json], [200, { ok: true }]);
  assert.equal(familyLink(a, SB), null);
  assert.equal(familyLink(a, SC).parent, SB, '它名下的不动');
  assert.equal((await rm('alice', { id: SB })).status, 404);
});

test('「看过」POST /api/collab/seen：最近结局 unread 变 false（留在列表里）；新的结局重新未读；按账号隔离；快照 403；格式不对 400', async () => {
  const a = ctxOf('alice');
  const S1 = 'dddddddd-0000-4000-8000-00000000d004', S2 = 'eeeeeeee-0000-4000-8000-00000000e005';
  postNotice(a.key, { kind: 'done', sessionId: S1, title: '一', body: '做完了' });
  postNotice(a.key, { kind: 'error', sessionId: S2, title: '二', body: '出错了' });
  const ref1 = 'claude:' + S1, ref2 = 'claude:' + S2;
  const before = await get('/api/collab/overview', 'alice');
  const r1 = before.json.recent.find((r) => r.ref === ref1);
  assert.equal(r1.unread, true);
  const ok = await call('POST', '/api/collab/seen', 'alice', { ref: ref1, at: r1.at });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { ok: true, changed: true, seen: { [ref1]: r1.at } });
  const after1 = await get('/api/collab/overview', 'alice');
  assert.equal(after1.json.recent.find((r) => r.ref === ref1).unread, false, '看过的留在列表里、标 false');
  assert.equal(after1.json.recent.find((r) => r.ref === ref2).unread, true, '没看的不受影响');
  assert.ok(after1.json.rev > before.json.rev, 'unread 变了 rev 涨');
  // 同一刻再标一次：没有变化
  assert.equal((await call('POST', '/api/collab/seen', 'alice', { ref: ref1, at: r1.at })).json.changed, false);
  // 新的结局：重新未读
  await new Promise((r) => setTimeout(r, 5));
  postNotice(a.key, { kind: 'done', sessionId: S1, title: '一', body: '又做完一轮' });
  assert.equal((await get('/api/collab/overview', 'alice')).json.recent.find((r) => r.ref === ref1).unread, true);
  // 批量（不给 at = 现在）
  const batch = await call('POST', '/api/collab/seen', 'alice', { refs: [ref1, { ref: ref2 }] });
  assert.deepEqual(Object.keys(batch.json.seen).sort(), [ref1, ref2].sort());
  assert.ok((await get('/api/collab/overview', 'alice')).json.recent.every((r) => r.unread === false));
  // 隔离：乙那边没记
  assert.equal(seenMod.seenAt(ctxOf('bob'), ref1), 0);
  // 快照 403；格式不对 400
  assert.equal((await call('POST', '/api/collab/seen', 'snap', { ref: ref1 })).status, 403);
  for (const bad of [{}, { ref: 'S1' }, { ref: 'claude:x' }, { refs: ['claude:' + S1, 'bad'] }, { ref: ref1, at: 'yesterday' }, [1]]) {
    assert.equal((await call('POST', '/api/collab/seen', 'alice', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('POST', '/api/collab/seen', 'alice', { refs: Array.from({ length: 101 }, (_, i) => `claude:${String(i).padStart(8, '0')}`) })).status, 400, '一次最多 100 个');
});

test('「看过」落盘：合并写、重启读回；7 天没更新的丢；超过上界丢最老的；比现在晚的 at 按现在算', async () => {
  const b = ctxOf('bob');
  const file = path.join(b.dataDir, seenMod.SEEN_FILE);
  const now = Date.now();
  const old = 'claude:oooooooo-0000-4000-8000-000000000001';
  mkdirSync(b.dataDir, { recursive: true });
  writeFileSync(file, JSON.stringify({ v: 1, seen: { [old]: now - seenMod._seenLimits.KEEP_MS - 1000, 'claude:kkkkkkkk-0000-4000-8000-000000000002': now - 1000, 'bad ref': now } }));
  seenMod._resetSeen();
  assert.equal(seenMod.seenAt(b, old), 0, '7 天以前的读入时丢');
  assert.equal(seenMod.seenAt(b, 'claude:kkkkkkkk-0000-4000-8000-000000000002'), now - 1000);
  const r = seenMod.markSeen(b, [{ ref: 'agy:agy-sess-0001', at: now + 3_600_000 }]);
  assert.ok(r.seen['agy:agy-sess-0001'] <= Date.now(), '比现在晚的按现在算');
  seenMod._reloadSeen();   // 落盘 + 清内存
  const disk = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(disk.seen).sort(), ['agy:agy-sess-0001', 'claude:kkkkkkkk-0000-4000-8000-000000000002']);
  assert.equal(seenMod.seenAt(b, 'agy:agy-sess-0001'), r.seen['agy:agy-sess-0001'], '重启读回');
  // 上界：一次 100 个灌到超过 MAX_REFS，丢最老的
  const max = seenMod._seenLimits.MAX_REFS;
  for (let i = 0; i < Math.ceil(max / 100) + 1; i++) {
    seenMod.markSeen(b, Array.from({ length: 100 }, (_, j) => ({ ref: `claude:${String(i * 100 + j).padStart(8, '0')}`, at: now - 100_000 + i * 100 + j })));
  }
  seenMod.flushSeenNow();
  const n = Object.keys(JSON.parse(readFileSync(file, 'utf8')).seen).length;
  assert.equal(n, max, '有上界');
  assert.equal(seenMod.seenAt(b, 'claude:00000000'), 0, '最老的先丢');
  // 只读不建文件：没标过「看过」的身份没有这个文件
  const adm = ctxOf('admin');
  assert.equal(seenMod.seenAt(adm, old), 0);
  seenMod.flushSeenNow();
  assert.equal(existsSync(path.join(adm.dataDir, seenMod.SEEN_FILE)), false);
});

// —— 第 4 期 G3：工作组 ——
const GP = 'abababab-0000-4000-8000-00000000a0a1';   // 甲的规划者
const GK = 'cdcdcdcd-0000-4000-8000-00000000c0c1';   // 甲的组员
test('工作组接口：甲的组乙看不到；插件沙箱 403；用户写看板（goalBy:user）、改组、看总览里 active 的组', async () => {
  const { invalidateGroups, groupIdFor } = await import('../collab/groups.mjs');
  const a = ctxOf('alice');
  const space = path.join(tmp, 'users', 'alice', 'proj');
  const c = newCall(a, { kind: 'spawn', from: { agent: 'claude', sid: GP }, to: { agent: 'claude', sid: GK, title: '查资料' }, brief: { title: '查资料', text: 't' }, ws: space, state: 'running' });
  addLink(a, GK, { parent: GP, title: '查资料', kind: 'fresh', call: c.id });
  invalidateGroups(a);
  const gid = groupIdFor('claude', GP);
  const list = await get('/api/collab/groups', 'alice');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.groups.map((g) => g.id), [gid]);
  assert.equal(list.json.groups[0].planner.ref, 'claude:' + GP);
  assert.deepEqual(list.json.groups[0].members.map((m) => m.ref), ['claude:' + GK]);
  assert.deepEqual((await get('/api/collab/groups?path=' + encodeURIComponent(path.join(tmp, 'outside')), 'alice')).json.groups, [], '别的路径（不是协作空间）没有组');
  // 乙看不到；插件沙箱 403
  assert.deepEqual((await get('/api/collab/groups', 'bob')).json.groups, []);
  assert.equal((await get('/api/collab/board?group=' + gid, 'bob')).status, 404);
  for (const [m, p, b] of [['GET', '/api/collab/groups'], ['GET', '/api/collab/board?group=' + gid], ['POST', '/api/collab/board', { group: gid, plan: 'x' }],
    ['POST', '/api/collab/group', { path: space, goal: 'x' }], ['POST', '/api/collab/group/set', { group: gid, archived: true }],
    ['POST', '/api/collab/group/handover', { group: gid, to: 'claude:' + GK }], ['GET', '/api/collab/agents'], ['POST', '/api/collab/agents', { hints: {} }]]) {
    assert.equal((await call(m, p, 'snap', b)).status, 403, m + ' ' + p);
    assert.equal((await call(m, p, 'nobody', b)).status, 401, '没登录 401：' + p);
  }
  // 用户写看板：goalBy = user；看板全文能读
  const w = await call('POST', '/api/collab/board', 'alice', { group: gid, goal: '把登录页改成扫码', plan: '1. 先查现状', decide: '用现成的扫码组件' });
  assert.equal(w.status, 200);
  assert.equal(w.json.ok, true);
  const b = await get('/api/collab/board?group=' + gid, 'alice');
  assert.equal(b.status, 200);
  assert.deepEqual([b.json.board.goal, b.json.board.goalBy, b.json.board.plan, b.json.board.decisions.length], ['把登录页改成扫码', 'user', '1. 先查现状', 1]);
  assert.deepEqual(b.json.board.roster.map((m) => m.ref), ['claude:' + GK]);
  assert.equal((await call('POST', '/api/collab/board', 'alice', { group: gid, plan: 'y', ifRev: 0 })).status, 409, 'ifRev 对不上');
  assert.equal((await call('POST', '/api/collab/board', 'alice', { group: 'grp_bad' })).status, 400);
  assert.equal((await get('/api/collab/board?group=grp_00000000', 'alice')).status, 404);
  // 总览：组员在跑 → 这个组 active、出现在 groups 里（ws 补好）
  const g = { sessionId: GK, userText: '查', startedAt: 1, done: false, collabCwd: space };
  assert.ok(tryStartGen('u:alice', g).ok);
  try {
    const o = await get('/api/collab/overview', 'alice');
    assert.deepEqual(o.json.groups.map((x) => [x.id, x.active, x.goal]), [[gid, true, '把登录页改成扫码']]);
    assert.ok(o.json.groups[0].ws);
    // 前端第二批 S1：组视图的 spaceKey 直接对得上这个人工作空间表里那个协作空间的键（成员身份也一样）
    const spaceWs = o.json.workspaces.find((w) => w.collab && pathKey(w.path) === pathKey(space));
    assert.ok(spaceWs);
    assert.equal(o.json.groups[0].spaceKey, spaceWs.key);
    assert.equal(list.json.groups[0].spaceKey, spaceWs.key, '完整列表那份也带');
  } finally { clearCurrentGenIfMatches('u:alice', g); }
  // 即使按 UTF-8 已超过 64 KiB，仍须走到字段校验，不能在读请求时丢掉。
  const goal = '甲'.repeat(31995) + '\n  乙末';
  assert.equal((await call('POST', '/api/collab/group', 'alice', { path: space, goal, agent: 'codex' })).status, 403);
  for (const url of ['/api/collab/group/set', '/api/collab/board']) {
    assert.equal((await call('POST', url, 'alice', { group: gid, goal })).status, 200);
    assert.equal((await call('POST', url, 'alice', { group: gid, goal: goal + '超' })).status, 400);
    assert.equal((await get('/api/collab/board?group=' + gid, 'alice')).json.board.goal, goal);
  }
  // 改组（归档）：默认列表里没了，archived=1 才列
  const allRev0 = (await get('/api/collab/overview', 'alice')).json.groupsAllRev;
  assert.equal((await get('/api/collab/overview', 'alice')).json.groupsAllRev, allRev0, '没变化：号不动');
  const s = await call('POST', '/api/collab/group/set', 'alice', { group: gid, archived: true });
  assert.equal(s.status, 200);
  assert.equal(s.json.group.archived, true);
  assert.equal((await get('/api/collab/overview', 'alice')).json.groupsAllRev, allRev0 + 1, '前端第二批 S1：不活动的组被归档，全量的号 +1');
  assert.deepEqual((await get('/api/collab/groups', 'alice')).json.groups, []);
  assert.deepEqual((await get('/api/collab/groups?archived=1', 'alice')).json.groups.map((x) => x.id), [gid]);
  assert.equal((await call('POST', '/api/collab/group/set', 'alice', { group: gid, strict: 'yes' })).status, 400);
  assert.equal((await call('POST', '/api/collab/group/set', 'bob', { group: gid, archived: false })).status, 404, '乙改不了甲的组');
  // 新目标：参数不对 400；不是协作空间 400；这一家对他没开 403
  assert.equal((await call('POST', '/api/collab/group', 'alice', { path: space })).status, 400);
  assert.equal((await call('POST', '/api/collab/group', 'alice', { path: path.join(tmp, 'outside'), goal: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/collab/group', 'alice', { path: space, goal: 'x', agent: 'codex' })).status, 403);
});

test('擅长表接口：GET / POST，按账号分开；null 回默认；格式不对 400', async () => {
  const before = await get('/api/collab/agents', 'alice');
  assert.equal(before.status, 200);
  assert.deepEqual(before.json.agents.map((x) => [x.id, x.hintBy]), [['claude', 'default']]);
  const set = await call('POST', '/api/collab/agents', 'alice', { hints: { claude: '甲眼里的 Claude：会写文档' } });
  assert.equal(set.status, 200);
  assert.equal(set.json.changed, true);
  assert.deepEqual(set.json.agents.map((x) => [x.hint, x.hintBy]), [['甲眼里的 Claude：会写文档', 'user']]);
  assert.equal((await get('/api/collab/overview', 'alice')).json.agents[0].hint, '甲眼里的 Claude：会写文档');
  assert.equal((await get('/api/collab/agents', 'bob')).json.agents[0].hintBy, 'default', '乙不受影响');
  assert.equal((await call('POST', '/api/collab/agents', 'alice', { hints: { claude: null } })).json.agents[0].hintBy, 'default');
  assert.equal((await call('POST', '/api/collab/agents', 'alice', { hints: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/collab/agents', 'alice', { hints: { claude: 'x'.repeat(200) } })).status, 400);
});


test('全局上限 POST /api/collab/limits（12-13）：整份替换、0 = 不限；defaults 跟着变、空间没设的项跟随；越界 400；null 回内置默认；按账号分开；快照 403', async () => {
  const set = await call('POST', '/api/collab/limits', 'alice', { limits: { maxLive: 12, maxStreak: 0 } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.json.global, { maxLive: 12, maxStreak: 0 });
  assert.deepEqual(set.json.defaults, { maxLive: 12, maxChildren: 0, maxStreak: 0, maxDepth: 0 });
  const r = await call('GET', '/api/collab/spaces', 'alice');
  assert.deepEqual(r.json.global, { maxLive: 12, maxStreak: 0 });
  assert.equal(r.json.defaults.maxLive, 12);
  assert.equal((await call('GET', '/api/collab/spaces', 'bob')).json.global, null, '乙的全局不受甲影响');
  assert.equal((await call('POST', '/api/collab/limits', 'alice', { limits: { maxLive: 25 } })).status, 400);
  assert.equal((await call('POST', '/api/collab/limits', 'alice', { limits: { nope: 1 } })).status, 400);
  assert.equal((await call('POST', '/api/collab/limits', 'alice', {})).status, 400, '不给 limits 报错');
  const back = await call('POST', '/api/collab/limits', 'alice', { limits: null });
  assert.equal(back.status, 200);
  assert.equal(back.json.global, null);
  assert.deepEqual(back.json.defaults, { maxLive: 0, maxChildren: 0, maxStreak: 0, maxDepth: 0 });
  assert.equal((await call('POST', '/api/collab/limits', 'snap', { limits: null })).status, 403);
});
