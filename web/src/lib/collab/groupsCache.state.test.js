// node --test web/src/lib/collab/groupsCache.state.test.js
// 工作组的本机缓存（hub 的 collab.groups、页内的 collab.groups.all）：冷启动 / 重连时 hello 一到就先拿缓存画组块，
// 缓存里抹掉了「此刻在干活」的几项（不先画成在跑）；总览 / 完整列表回来以新的为准，缓存里有、新数据里没有的组消失；
// 太旧的缓存不用；接口回 401 / 403 / 404 时作废；总览连败之后回到前台直接再拉一次。
// 做法同 pages.state.test.js：真的 hub 与页内 store 编成客户端模块，依赖换成桩（web/scripts/collab-qa/harness.mjs）；假时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { KEY, T0, ref, collabWs, run, member, group, overview, AGENTS } from '../../../scripts/collab-qa/make.mjs';

const BB = collabWs(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build' } } });
const G1 = 'grp_000000a1', G2 = 'grp_000000b2';
const min = (n) => T0 - n * 60_000;
const clock = (t) => { t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 }); return (ms) => t.mock.timers.tick(ms); };
const gets = (h) => h.api.calls.filter((c) => c.method === 'GET' && c.path === '/api/collab/overview').length;

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const docFns = new Map();
globalThis.document = {
  hidden: false,
  addEventListener(type, fn) { if (!docFns.has(type)) docFns.set(type, new Set()); docFns.get(type).add(fn); },
  removeEventListener(type, fn) { docFns.get(type)?.delete(fn); },
};
const fireDoc = (type) => { for (const fn of [...(docFns.get(type) || [])]) fn(); };

// 一个组：codex 成员还在干活（缓存里要被抹掉），agy 成员已回报
function grp(id = G1, o = {}) {
  const n = id === G1 ? '1' : '2';   // 两个组各用各的规划者与成员（同一个会话只能是一个组的规划者）
  const members = [
    member('codex', 'm' + n, { title: '审查接口', live: 'working' }),
    member('agy', 'n' + n, { title: '写文案', reported: true, call: { state: 'done', endedAt: min(8), result: '已交付' } }),
  ];
  return group(id, KEY.bb, { agent: 'claude', id: 'p' + n }, members, { goal: '为主页添加协作通览', createdAt: min(14), lastAt: min(4), ...o });
}
const spaces = [{ key: KEY.bb, name: 'bridge build', path: BB.path, at: 0, agents: ['claude', 'codex', 'agy'], projects: { claude: { id: 'proj_bb', ids: [] } } }];
const lkOf = (groups, at = T0 - 3600_000, all = null) => ({
  'collab.spaces': spaces,
  'collab.groups': { at, agents: AGENTS, groups },
  ...(all ? { 'collab.groups.all': { at, list: all } } : {}),
});

test('hello 一到就按缓存的组表画出组块（总览还在路上）；在干活的那几项不先画成在跑；不发动效', async (t) => {
  clock(t);
  const h = await loadHub({ lastKnown: lkOf([grp()]), overview: overview({ workspaces: [BB], groups: [] }) });
  t.after(h.dispose);
  h.api.ctl.hold = true;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  assert.equal(h.hub.ready, false, '总览还没回来');
  assert.equal(h.m.collabOn(), true);
  const v = h.view();
  assert.deepEqual(Object.keys(v.groups), [G1], '缓存里的组先出现');
  const G = v.groups[G1];
  const P = v.sess[G.planner], M1 = v.sess[ref('codex', 'm1')], M2 = v.sess[ref('agy', 'n1')];
  assert.equal(P.st, 'idle', '规划者不先画成「等待回报」');
  assert.equal(M1.st, 'idle', '缓存里说在干活的成员不先画成在跑');
  assert.equal(M2.st, 'seen', '已回报的照存');
  assert.deepEqual(h.fx, []);
  assert.equal(gets(h), 1, '缓存里没认出的工作空间不额外拉总览');
  assert.deepEqual(h.hub.workspaces[0].collab.agents, ['claude', 'codex', 'agy'], '协作空间的参与名单也从缓存来');
  // 在跑表推送先到：照样接着派生（只落定）
  h.emit({ type: 'collab.runs', rev: 3, runs: [run('codex', 'm1', { ws: KEY.bb, startedAt: min(2) })], recent: [] });
  assert.equal(h.view().sess[ref('codex', 'm1')].st, 'run');
  // 总览回来：里面没有这个组——以新的为准，当场消失
  h.api.ctl.held.shift().resolve();
  await h.settle();
  assert.equal(h.hub.ready, true);
  assert.deepEqual(Object.keys(h.view().groups), []);
  assert.deepEqual(h.fx, [], '首份总览只落定');
  // 新的一份记进缓存
  assert.deepEqual(h.lastKnown.get('collab.groups').groups, []);
});

test('组表推送比总览先到：用推送的那份（缓存的被换掉），并记进缓存（抹掉在干活的几项）', async (t) => {
  clock(t);
  const h = await loadHub({ lastKnown: lkOf([grp(G2)]), overview: overview({ workspaces: [BB], groups: [grp()] }) });
  t.after(h.dispose);
  h.api.ctl.hold = true;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  assert.deepEqual(Object.keys(h.view().groups), [G2]);
  h.emit({ type: 'collab.groups', rev: 5, groups: [grp()] });
  assert.deepEqual(Object.keys(h.view().groups), [G1], '推送的组表到了：缓存那份不再用');
  const saved = h.lastKnown.get('collab.groups');
  assert.deepEqual(saved.groups.map((g) => g.id), [G1]);
  assert.equal(saved.groups[0].members[0].live, undefined, '在干活的成员不存 live');
  assert.equal(saved.groups[0].counts.working, 0);
  h.api.ctl.held.shift().resolve();
  await h.settle();
  assert.deepEqual(Object.keys(h.view().groups), [G1]);
});

test('太旧的缓存不用；没有缓存时照旧等总览', async (t) => {
  clock(t);
  const h = await loadHub({ lastKnown: lkOf([grp()], T0 - 4 * 86_400_000), overview: overview({ workspaces: [BB] }) });
  t.after(h.dispose);
  h.api.ctl.hold = true;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  assert.deepEqual(Object.keys(h.view().groups), []);
});

test('接口回 403：几份缓存一并作废；老服务端（collabV < 3）同样', async (t) => {
  clock(t);
  const h = await loadHub({ lastKnown: lkOf([grp()], T0 - 60_000, [grp()]) });
  t.after(h.dispose);
  h.api.ctl.fail = 403;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  assert.equal(h.hub.v, 0);
  assert.deepEqual(Object.keys(h.view().groups), []);
  assert.deepEqual([...h.lastKnown.keys()], []);
  const h2 = await loadHub({ lastKnown: lkOf([grp()], T0 - 60_000, [grp()]) });
  t.after(h2.dispose);
  h2.emit({ type: 'hello', collabV: 2 });
  await h2.settle();
  assert.deepEqual([...h2.lastKnown.keys()], []);
});

test('总览连败、快速重试用尽之后：页面回到前台直接再拉一次', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ workspaces: [BB], groups: [grp()] }) });
  t.after(h.dispose);
  h.api.ctl.fail = 500;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  for (let i = 0; i < 4; i++) { tick(3100); await h.settle(); }
  assert.equal(gets(h), 4, '头一次 + 快速重试三次');
  tick(5000); await h.settle();
  assert.equal(gets(h), 4, '之后不起定时器');
  h.api.ctl.fail = 0;
  fireDoc('visibilitychange');
  await h.settle();
  assert.equal(gets(h), 5, '回到前台：再拉一次');
  assert.equal(h.hub.ready, true);
  assert.deepEqual(Object.keys(h.view().groups), [G1]);
  fireDoc('visibilitychange');
  tick(2000); await h.settle();
  assert.equal(gets(h), 5, '拿到过了：回到前台不再拉');
});

test('页内视图：hello 一到先拿缓存的完整列表画块（含不活动的组）；真列表回来整份换掉', async (t) => {
  const tick = clock(t);
  const idleG = { ...grp(G2, { lastAt: min(30) }), active: false };
  const h = await loadHub({ pages: true, lastKnown: lkOf([grp()], T0 - 60_000, [idleG]), overview: overview({ workspaces: [BB], groups: [grp()] }) });
  t.after(h.dispose);
  const P = h.pages;
  P.usePages();
  h.api.ctl.hold = true; h.api.ctl.holdGroups = true;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  tick(0); await h.settle();
  assert.deepEqual(Object.keys(P.pageView().groups).sort(), [G1, G2], '活动的（hub 的缓存）与不活动的（页内的缓存）都先出现');
  const plan = P.planOf('claude', { id: 'proj_bb', path: BB.path }, [grp().planner.sessionId]);
  assert.ok(plan.space, '文件夹认得出是协作空间');
  assert.equal(plan.anchors.size > 0 || plan.top.length > 0, true, '摆成块');
  assert.equal(h.api.calls.filter((c) => c.path.startsWith('/api/collab/groups')).length, 1, '完整列表与总览同时去取');
  // 真列表回来：不活动的那个已经归档了（不在里面）
  h.api.ctl.heldGroups.shift().resolve({ groups: [] });
  await h.settle();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1]);
  h.api.ctl.held.shift().resolve();
  await h.settle(); tick(1000); await h.settle();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1]);
  assert.deepEqual(h.lastKnown.get('collab.groups.all').list, []);
});
