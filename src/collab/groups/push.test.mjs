// 总线 collab.groups：旁听事件标脏、去抖、签名不变不推、没人订阅不算；组表同总览（active 才有）。
// 前端落地方案 S1：collab.runs 同一拍带 groups / groupsRev / wsInfo；随带过的组表 collab.groups 不再重推；没有协作空间的账号不带 groups。
// 前端第二批 S1：全量的号 allRev（不活动的组变了也推一次）、总览的 groupsAllRev、组视图的 spaceKey。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-push-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const F = await import('../../runtime/session-family.mjs');
const C = await import('../calls.mjs');
const S = await import('../spaces.mjs');
const { busSubscribe, busPublish } = await import('../../runtime/bus.mjs');
const { _setTitleResolver } = await import('../claude-driver.mjs');
const G = await import('../groups.mjs');

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setTitleResolver(async () => '');
const space = path.join(tmp, 'work', 'space');
mkdirSync(space, { recursive: true });
const ctx = { kind: 'admin', key: 'admin-push', dataDir: path.join(tmp, 'data'), cwd: space, agents: ['claude'], configDir: path.join(tmp, 'cfg') };
S.setSpace(ctx, { path: space, on: true });
const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('没人订阅：标脏什么都不做；有人订阅：组的东西变了 300ms 后推一次，签名没变不再推', async () => {
  G.rememberGroupsCtx(ctx);
  G.markGroupsDirty(ctx.key);   // 没人订阅
  const got = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === 'collab.groups') got.push(o); } }, end() { this.writableEnded = true; } };
  const off = busSubscribe(ctx.key, res);
  try {
    const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: P }, to: { agent: 'claude', sid: C1, title: '审契约' }, brief: { title: '审契约', text: 't' }, ws: space, state: 'running' });
    F.addLink(ctx, C1, { parent: P, title: '审契约', kind: 'fresh', call: c.id });
    busPublish(ctx.key, { type: 'collab.call', call: { id: c.id } });   // 旁听到 → 标脏
    await sleep(450);
    // 没人在跑、没有没看过的结局：组不 active，推出来的组表是空的（第一次推空表的签名和初值 '' 不同，所以会推一次）
    assert.equal(got.length, 1);
    assert.deepEqual(got[0].groups, []);
    busPublish(ctx.key, { type: 'family', sessionId: C1 });
    await sleep(450);
    assert.equal(got.length, 1, '签名没变不再推');
    const payload = G.groupsPayload(ctx, { runs: [{ ref: 'claude:' + C1 }], recent: [], workspaces: [] });
    assert.equal(payload.groups.length, 1);
    assert.equal(payload.groups[0].planner.ref, 'claude:' + P);
    assert.equal(payload.groups[0].active, true);
  } finally { off(); G._resetGroupsPush(); }
});

test('旁听的事件表：组员 / 链接 / 轮的开收工 / 结局 / 在跑表变了都算，collab.groups 自己不算（免得自激）', () => {
  for (const t of ['collab.call', 'family', 'run.start', 'run.end', 'agy.run', 'codex.run', 'dimensio.run', 'notice', 'collab.runs']) assert.ok(G.GROUPS_WATCHED.has(t), t);
  assert.ok(!G.GROUPS_WATCHED.has('collab.groups'));
});

test('S1：collab.runs 同一拍带上组表（groupsRev 与 collab.groups 同一套号）与 wsInfo；随带过的 collab.groups 不重推；没有协作空间不带 groups', async () => {
  const { tryStartGen, clearCurrentGenIfMatches } = await import('../../runtime/gen.mjs');
  const presence = await import('../presence.mjs');
  const { pathKey } = await import('../paths.mjs');
  G._resetGroupsPush(); presence._resetPresence();
  G.rememberGroupsCtx(ctx);
  presence.rememberCtx(ctx);
  const runs = [], groups = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (!m) return; const o = JSON.parse(m[1]); if (o.type === 'collab.runs') runs.push(o); if (o.type === 'collab.groups') groups.push(o); }, end() { this.writableEnded = true; } };
  const off = busSubscribe(ctx.key, res);
  // 规划者自己在跑：组 active，且 planner.idleMs 恒为 0（规划者闲着时 idleMs 随时间走，每次算出的组表都不一样，那种情况 collab.groups 本来就会再推）
  const g = { sessionId: P, userText: '定计划', startedAt: Date.now(), done: false, collabCwd: space };
  assert.ok(tryStartGen(ctx.key, g).ok);
  try {
    presence.markDirty(ctx.key);
    await sleep(presence.DEBOUNCE_MS + 150);
    assert.ok(runs.length >= 1);
    const last = runs[runs.length - 1];
    assert.equal(last.groups.length, 1, '规划者在跑：组 active，随在跑表一起到');
    assert.equal(last.groups[0].planner.ref, 'claude:' + P);
    assert.equal(typeof last.groupsRev, 'number');
    assert.ok(last.wsInfo.some((w) => w.key === pathKey(space) && w.path && 'name' in w && w.temp === false), 'wsInfo 带这次引用到的工作空间');
    await sleep(450);
    assert.equal(groups.filter((x) => x.groups.length === 1).length, 0, '同一份组表已随 collab.runs 推过：collab.groups 不再重推');
    // 组表变了：collab.groups 照常推，rev 接着 groupsRev 往上
    const before = last.groupsRev;
    const { groupsForRuns } = await import('./push.mjs');
    clearCurrentGenIfMatches(ctx.key, g);
    busPublish(ctx.key, { type: 'run.end', sessionId: P });
    await sleep(600);
    const tail = [...runs, ...groups].filter((x) => x.groupsRev !== undefined || x.type === 'collab.groups');
    assert.ok(tail.some((x) => (x.groupsRev ?? x.rev) > before), '之后的组表号比随带的那份大');
    // 没有协作空间的账号：不带 groups
    const bare = { kind: 'admin', key: 'admin-push-bare', dataDir: path.join(tmp, 'data-bare'), cwd: space, agents: ['claude'] };
    assert.equal(groupsForRuns(bare, presence.snapshot(bare)), null);
  } finally { off(); clearCurrentGenIfMatches(ctx.key, g); G._resetGroupsPush(); presence._resetPresence(); }
});

// —— 前端第二批 S1：全量的号 allRev、总览的 groupsAllRev、组视图的 spaceKey ——
const P2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const M2 = 'cccccccc-0000-4000-8000-000000000002';
// 一个连着总线的连接：只收 collab.groups
function listen() {
  const got = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === 'collab.groups') got.push(o); } }, end() { this.writableEnded = true; } };
  return { got, off: busSubscribe(ctx.key, res) };
}

test('前端第二批 S1：不活动的组变了（成员回报 / 改目标 / 归档）→ allRev +1 并推一次，rev 与 groups 原样，每个连接都收到；没变化不重推；active 那份变了 allRev 不动', async () => {
  const { wsKey } = await import('../paths.mjs');
  const { tryStartGen, clearCurrentGenIfMatches } = await import('../../runtime/gen.mjs');
  const presence = await import('../presence.mjs');
  // 在跑表这一路不记身份：它不推 collab.runs，组表只走 collab.groups（下面按条数断言）
  G._resetGroupsPush(); presence._resetPresence();
  G.rememberGroupsCtx(ctx);
  const a = listen(), b = listen();
  const gen = { sessionId: P2, userText: '接着派', startedAt: Date.now(), done: false, collabCwd: space };
  try {
    const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: P2 }, to: { agent: 'claude', sid: M2, title: '查词条' }, brief: { title: '查词条', text: 't' }, ws: space, state: 'running' });
    F.addLink(ctx, M2, { parent: P2, title: '查词条', kind: 'fresh', call: c.id });
    busPublish(ctx.key, { type: 'family', sessionId: M2 });
    await sleep(450);
    // 没人在跑、没有没看过的结局：这个组不 active，推出来的 groups 是空的；全量的号这时落定
    assert.equal(a.got.length, 1);
    assert.deepEqual(a.got[0].groups, []);
    assert.equal(typeof a.got[0].allRev, 'number');
    const rev0 = a.got[0].rev, all0 = a.got[0].allRev;
    const id = G.groupOfSession(ctx, 'claude', P2).id;
    const idle = G.listGroups(ctx).find((v) => v.id === id);
    assert.equal(idle.spaceKey, wsKey(space), '组视图带 spaceKey = 协作空间的工作空间键');
    assert.equal(idle.active, false);

    // ① 成员回报（调用结案，台账自己发 collab.call）：active 那份还是空表，全量的号 +1
    C.updateCall(ctx, c.id, { state: 'done', result: '查完了', endedAt: Date.now() });
    await sleep(450);
    assert.equal(a.got.length, 2);
    assert.deepEqual([a.got[1].rev, a.got[1].groups, a.got[1].allRev], [rev0, [], all0 + 1], 'rev 与 groups 原样，只有 allRev 变');
    assert.deepEqual(b.got[1], a.got[1], '别的连接收到同一份');
    assert.equal(G.listGroups(ctx).find((v) => v.id === id).members[0].reported, true);

    // ② 什么都没变：再标脏也不推
    busPublish(ctx.key, { type: 'family', sessionId: M2 });
    await sleep(450);
    assert.equal(a.got.length, 2, '两份签名都没变：不推');

    // ③ 改目标
    G.updateGroup(ctx, id, { goal: '把词条查完' });
    await sleep(450);
    assert.equal(a.got.length, 3);
    assert.deepEqual([a.got[2].rev, a.got[2].groups, a.got[2].allRev], [rev0, [], all0 + 2]);

    // ④ 规划者开了一轮：组变 active（rev +1、groups 里有它），全量那份没变，allRev 不动
    assert.ok(tryStartGen(ctx.key, gen).ok);
    busPublish(ctx.key, { type: 'run.start', sessionId: P2 });
    await sleep(450);
    assert.equal(a.got.length, 4);
    assert.ok(a.got[3].rev > rev0);
    assert.equal(a.got[3].allRev, all0 + 2, 'active 那份变了、全量没变：allRev 不动');
    assert.deepEqual(a.got[3].groups.map((v) => [v.id, v.spaceKey, v.goal]), [[id, wsKey(space), '把词条查完']]);
    // 这一轮收工：组又不 active，同样只动 rev
    clearCurrentGenIfMatches(ctx.key, gen); gen.done = true;
    busPublish(ctx.key, { type: 'run.end', sessionId: P2 });
    await sleep(450);
    assert.equal(a.got.length, 5);
    const rev1 = a.got[4].rev;
    assert.ok(rev1 > a.got[3].rev);
    assert.deepEqual([a.got[4].groups, a.got[4].allRev], [[], all0 + 2]);

    // ⑤ 归档：从全量里消失
    G.updateGroup(ctx, id, { archived: true });
    await sleep(450);
    assert.equal(a.got.length, 6);
    assert.deepEqual([a.got[5].rev, a.got[5].groups, a.got[5].allRev], [rev1, [], all0 + 3]);
    assert.ok(!G.listGroups(ctx).some((v) => v.id === id));
    assert.equal(b.got.length, 6);
    assert.deepEqual(b.got.map((x) => x.allRev), a.got.map((x) => x.allRev));
  } finally { a.off(); b.off(); clearCurrentGenIfMatches(ctx.key, gen); G._resetGroupsPush(); }
});

test('前端第二批 S1：全量签名只认画得出来的那几样——列表先后、随时间走的字段、在不在跑都不算；归档的不在内', async () => {
  const { allSigOf } = await import('./push.mjs');
  const m = (o = {}) => ({ ref: 'claude:m1', title: '活', reported: false, callId: 'call_00000001', call: { state: 'running', endedAt: 0, result: '' }, live: 'idle', ...o });
  const g = (o = {}) => ({ id: 'grp_00000001', goal: '目标', kind: 'goal', strict: false, archived: false, active: false, lastAt: 1, planner: { ref: 'claude:p1', title: 't', live: 'idle', idleMs: 5, waiting: 0 }, members: [m()], counts: { working: 0 }, ...o });
  const base = allSigOf([g(), g({ id: 'grp_00000002' })]);
  assert.equal(allSigOf([g({ id: 'grp_00000002' }), g()]), base, '先后不算');
  assert.equal(allSigOf([g({ lastAt: 99, active: true, planner: { ref: 'claude:p1', title: 't', live: 'working', idleMs: 0, waiting: 1, wake: true }, members: [m({ live: 'working' })], counts: { working: 1 } }), g({ id: 'grp_00000002' })]), base, '随时间走的、在不在跑的不算');
  assert.equal(allSigOf([g(), g({ id: 'grp_00000002' }), g({ id: 'grp_00000003', archived: true }), g({ id: 'grp_00000004', archived: 'auto' })]), base, '归档的（含闲置按归档算的）不在内');
  for (const [why, v] of [
    ['目标', g({ goal: '新目标' })], ['规划者', g({ planner: { ref: 'agy:p9' } })], ['规划者空缺', g({ planner: { ref: '', vacant: true } })], ['严格', g({ strict: true })],
    ['多一个成员', g({ members: [m(), m({ ref: 'agy:m2' })] })], ['成员标题', g({ members: [m({ title: '换了' })] })], ['回报', g({ members: [m({ reported: true })] })],
    ['调用状态', g({ members: [m({ call: { state: 'failed' } })] })], ['又发来一次调用', g({ members: [m({ callId: 'call_00000002' })] })], ['会话没了', g({ members: [m({ live: 'gone' })] })],
  ]) assert.notEqual(allSigOf([v, g({ id: 'grp_00000002' })]), base, why);
  assert.equal(allSigOf(null), '[]');
});

test('前端第二批 S1：总览带 groupsAllRev（同推送里的 allRev）；总览先看到变化时号已经加了，随后那次重算不再加、把同一个号补推给各连接', async () => {
  const { collabOverview } = await import('../service.mjs');
  const presence = await import('../presence.mjs');
  G._resetGroupsPush(); presence._resetPresence();
  const a = listen();
  try {
    const o1 = await collabOverview(ctx);
    const base = o1.groupsAllRev;
    assert.equal(typeof base, 'number');
    assert.ok(base > 0);
    assert.ok(Array.isArray(o1.groups), '原有的字段都在');
    assert.equal((await collabOverview(ctx)).groupsAllRev, base, '没变化：还是这个号');
    // active 那份先推掉（从没推过的空表也要推一次）：之后再有推送只可能是为了 allRev
    G._flushGroups(ctx.key);
    const n0 = a.got.length;
    assert.ok(a.got.every((x) => x.allRev === base), '推送里是同一个号');
    // 上一个用例归档的组放回来；去抖还没到，总览先看到
    const id = G.groupRecords(ctx).find((r) => r.planner && r.planner.sid === P2).id;
    G.updateGroup(ctx, id, { archived: false });
    assert.equal((await collabOverview(ctx)).groupsAllRev, base + 1);
    assert.equal(a.got.length, n0, '总览只记号，不替总线推');
    await sleep(450);
    assert.equal(a.got.length, n0 + 1);
    const last = a.got[a.got.length - 1];
    assert.deepEqual([last.groups, last.allRev], [[], base + 1], '没有再加一次，补推的是总览给出去的那个号');
    assert.equal((await collabOverview(ctx)).groupsAllRev, base + 1);
  } finally { a.off(); G._resetGroupsPush(); presence._resetPresence(); }
});

test('前端第二批 S1：规划者标题是旁路解析的——头一次算出来目标是空的，补看一次后 allRev +1；再补看没变化就不推也不再排', async () => {
  const { _setGroupsSettle } = await import('./push.mjs');
  const P3 = 'aaaaaaaa-0000-4000-8000-000000000003';
  const M3 = 'cccccccc-0000-4000-8000-000000000003';
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: P3 }, to: { agent: 'claude', sid: M3, title: '另一件' }, brief: { title: '另一件', text: 't' }, ws: space, state: 'running' });
  F.addLink(ctx, M3, { parent: P3, title: '另一件', kind: 'fresh', call: c.id });
  G.invalidateGroups(ctx);
  // 换标题链并清缓存：下一次问先回 ''、旁路解析（同重启后头一次问 Claude 的会话标题）
  _setTitleResolver(async (c2, sid) => (sid === P3 ? '解析出来的标题' : ''));
  G._resetGroupsPush();
  _setGroupsSettle(150);
  G.rememberGroupsCtx(ctx);
  const a = listen();
  try {
    G._flushGroups(ctx.key);
    assert.equal(a.got.length, 1);
    const all0 = a.got[0].allRev;
    assert.equal(G.groupRaw(ctx, G.groupOfSession(ctx, 'claude', P3).id).rec, null, '没写过目标的组：目标取规划者标题');
    // 之后没有任何总线事件：隔一会儿自己再看一次，这时标题解析出来了、目标变了
    await sleep(150 + 300 + 250);
    assert.equal(a.got.length, 2);
    assert.deepEqual([a.got[1].rev, a.got[1].groups, a.got[1].allRev], [a.got[0].rev, [], all0 + 1]);
    assert.equal(G.listGroups(ctx).find((v) => v.planner.sessionId === P3).goal, '解析出来的标题');
    // 变了之后再补看的那一次没有变化：不推，也不再排（不成轮询）
    await sleep(150 + 300 + 250);
    assert.equal(a.got.length, 2);
    await sleep(150 + 300 + 250);
    assert.equal(a.got.length, 2);
  } finally { a.off(); G._resetGroupsPush(); _setGroupsSettle(); _setTitleResolver(async () => ''); }
});

// —— 前端第二批 S5：总览（同步推、表是全的）与推送（不读盘）算全量的号，用的得是同一种表 ——
// 推送那份不读盘：一个组的目录拿不到调用里记的 ws（没有调用记录的老链接、调用台账过了 30 天）、又还没算过时，
// 它先当这个组不在协作空间里、把目录排进旁路补算（derive.mjs 文件头「读盘」）——这一份就缺着组。
test('前端第二批 S5：全量的号只拿完整的组表算——推送那份缺着组时不拿它定签名；之后和总览算出来的是同一个号，两边来回算也不翻', async () => {
  const { collabOverview } = await import('../service.mjs');
  const { _setGroupsSettle } = await import('./push.mjs');
  const { groupsIncomplete } = await import('./derive.mjs');
  const presence = await import('../presence.mjs');
  const P5 = 'aaaaaaaa-0000-4000-8000-000000000005';
  const M5 = 'cccccccc-0000-4000-8000-000000000005';
  F.addLink(ctx, M5, { parent: P5, title: '老链接', kind: 'fresh' });   // 不带调用号：目录只能问内核
  // 换内核口的同时清掉索引与记下的目录 = 重启后的样子
  G._setKernelForTest({ dirOf: (c, agent, sid) => (sid === P5 ? space : '') });
  G._resetGroupsPush(); presence._resetPresence();
  _setGroupsSettle(150);
  G.rememberGroupsCtx(ctx);
  const a = listen();
  const has5 = (views) => views.some((v) => v.planner.sessionId === P5);
  try {
    // ① 推送先到：P5 那个组的目录还没算过，这一份里没有它
    G._flushGroups(ctx.key);
    assert.equal(a.got.length, 1);
    const pushed = a.got[0].allRev;
    assert.equal(has5(G.listGroups(ctx, { sync: false })), false, '不读盘的那份此刻缺这个组');
    assert.equal(groupsIncomplete(ctx), true);
    // ② 旁路补算做完
    await G._drainDirs();
    assert.equal(groupsIncomplete(ctx), false);
    // ③ 总览：表是全的。给出的号和推送给出去的是同一个——缺着组的那份没被拿去定签名，这里是头一回落定、不加
    const o = await collabOverview(ctx);
    assert.equal(has5(G.listGroups(ctx)), true);
    assert.equal(has5(G.listGroups(ctx, { sync: false })), true, '目录记下之后，不读盘的那份也全了');
    assert.equal(o.groupsAllRev, pushed, '两边是同一个号（缺组的那份要是定过签名，这里就白加了一次）');
    // ④ 两边来回算：号不动，也不多推（期间那次「隔一会儿再看」也到了）
    for (let i = 0; i < 3; i++) {
      G._flushGroups(ctx.key);
      assert.equal((await collabOverview(ctx)).groupsAllRev, pushed);
      await sleep(200);
    }
    await sleep(450);
    assert.equal(a.got.length, 1, '没有为它多推过');
    // ⑤ 之后真有变化：照常加号、照常推，两边还是同一个号
    G.updateGroup(ctx, G.groupOfSession(ctx, 'claude', P5).id, { goal: '给老链接定个目标' });
    await sleep(450);
    assert.equal(a.got.length, 2);
    assert.equal(a.got[1].allRev, pushed + 1);
    assert.equal((await collabOverview(ctx)).groupsAllRev, pushed + 1);
  } finally { a.off(); G._resetGroupsPush(); _setGroupsSettle(); G._setKernelForTest(null); presence._resetPresence(); }
});

test('前端第二批 S5：推送那份缺着组时隔一会儿自己再看一次——没有别的总线事件，补算完的组也会进推送；全量的号头一回落定、不加', async () => {
  const { _setGroupsSettle } = await import('./push.mjs');
  const { tryStartGen, clearCurrentGenIfMatches } = await import('../../runtime/gen.mjs');
  const presence = await import('../presence.mjs');
  const P6 = 'aaaaaaaa-0000-4000-8000-000000000006';
  const M6 = 'cccccccc-0000-4000-8000-000000000006';
  F.addLink(ctx, M6, { parent: P6, title: '老链接二', kind: 'fresh' });
  G._setKernelForTest({ dirOf: (c, agent, sid) => (sid === P6 ? space : '') });
  // 在跑表这一路不记身份：它不推 collab.runs，组表只走 collab.groups
  G._resetGroupsPush(); presence._resetPresence();
  _setGroupsSettle(150);
  G.rememberGroupsCtx(ctx);
  // 规划者在跑：这个组是 active 的，表全了它就该在推送的 groups 里
  const gen = { sessionId: P6, userText: '在跑', startedAt: Date.now(), done: false, collabCwd: space };
  assert.ok(tryStartGen(ctx.key, gen).ok);
  const a = listen();
  const planners = (ev) => ev.groups.map((v) => v.planner.sessionId);
  try {
    G._flushGroups(ctx.key);
    assert.equal(a.got.length, 1);
    assert.deepEqual(planners(a.got[0]), [], '第一份：它的目录还没算过，不在里面');
    // 之后没有任何总线事件。补算做完、隔一会儿自己再看：这回表是全的
    await sleep(150 + 300 + 250);
    assert.equal(a.got.length, 2);
    assert.deepEqual(planners(a.got[1]), [P6]);
    assert.ok(a.got[1].rev > a.got[0].rev, 'active 那份变了：rev 照常加');
    assert.equal(a.got[1].allRev, a.got[0].allRev, '全量的号这才头一回落定，不加');
    // 再往后没有变化：不推，也不再排
    await sleep(150 + 300 + 250);
    assert.equal(a.got.length, 2);
  } finally { a.off(); clearCurrentGenIfMatches(ctx.key, gen); G._resetGroupsPush(); _setGroupsSettle(); G._setKernelForTest(null); presence._resetPresence(); }
});
