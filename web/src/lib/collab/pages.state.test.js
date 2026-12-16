// node --test web/src/lib/collab/pages.state.test.js
// 页内视图的 store（lib/collab/pages.svelte.js）：有人在用才派生、不活动的组另取、「最后一名成员回报」那一拍块不散、
// allRev 在就按它取 / 不在就去抖重取、接口不存在时退回只有活动的组、换身份清空、折叠只记用户动过的、动效只发回报。
// 做法同 hub.state.test.js：真的 hub 与真的页内 store 编成客户端模块，总线、接口、全局状态换成桩（web/scripts/collab-qa/harness.mjs）；假时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { KEY, T0, sid, ref, ws, collabWs, run, recent, member, group, step, overview, AGENTS } from '../../../scripts/collab-qa/make.mjs';
import { pagePlay, GID, memberSid, PLANNER } from '../../../scripts/collab-qa/pages.mjs';

const BB = collabWs(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build' } } });
const MR = ws(KEY.mr, 'Model Ratings', { projects: { claude: { id: 'proj_mr', name: 'Model Ratings' } } });
const G1 = 'grp_000000a1';
const min = (n) => T0 - n * 60_000;
const clock = (t) => { t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 }); return (ms) => t.mock.timers.tick(ms); };
const groupGets = (h) => h.api.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/collab/groups')).length;

// 本机存储的替身：页内的折叠存在 localStorage['bridge-collab-page-fold']
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
const FOLD = 'bridge-collab-page-fold';
// 文档的替身：记下挂上的监听，测试里自己拨「切到后台 / 回到眼前」（夹具自带的那个替身不记监听；这里先垫上，它就不再垫了）
const docFns = new Map();
globalThis.document = {
  hidden: false,
  addEventListener(type, fn) { if (!docFns.has(type)) docFns.set(type, new Set()); docFns.get(type).add(fn); },
  removeEventListener(type, fn) { docFns.get(type)?.delete(fn); },
};
const fireDoc = (type) => { for (const fn of [...(docFns.get(type) || [])]) fn(); };

/** 样稿的那个组。working = 还在干活的成员（按 codex / agy / dimensio 的先后），其余算已回报。 */
function trio(working = [true, true, false], o = {}) {
  const spec = [['codex', 'm1', '审查总览接口契约'], ['agy', 'm2', '录制演示并撰写文案'], ['dimensio', 'm3', '补全界面文案词条']];
  const members = spec.map(([agent, id, title], i) => member(agent, id, working[i]
    ? { title, live: 'working' } : { title, reported: true, call: { state: 'done', endedAt: min(8 - i), result: title + '：已交付' } }));
  return group(G1, KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '为主页添加协作通览', createdAt: min(14), lastAt: min(4), ...o });
}
const runsOf = (working) => [['codex', 'm1'], ['agy', 'm2'], ['dimensio', 'm3']].filter((_, i) => working[i])
  .map(([agent, id]) => run(agent, id, { ws: KEY.bb, startedAt: min(9), step: step('tool', 'x', T0, { act: 'shell', obj: 'npm test' }) }));
const live = (working = [true, true, false], o = {}) => overview({ rev: 10, agents: AGENTS, workspaces: [BB, MR], runs: runsOf(working), groups: [trio(working, o)] });
const done = (o = {}) => ({ ...trio([false, false, false], o), active: false });
async function start(t, { overview: ov = live(), groups = [], lk = null } = {}) {
  const tick = clock(t);
  store.clear();
  if (lk) store.set(FOLD, JSON.stringify(lk));
  const h = await loadHub({ pages: true, overview: ov });
  t.after(h.dispose);
  h.api.ctl.groups = groups;
  return { h, tick, P: h.pages };
}
async function connect(h, v = 4) { h.emit({ type: 'hello', collabV: v }); await h.settle(); }
/** 已经连着的时候再来一次 hello（重连）：hub 两次拉总览之间至少隔 1 秒，页内的列表等 hub 这一段的头一份数据到了才取。 */
async function reconnect(h, tick, v = 4) { h.emit({ type: 'hello', collabV: v }); for (let i = 0; i < 4; i++) { tick(400); await h.settle(); } }
/** 推一条在跑表（同一拍带上工作组，同新服务端）。 */
let rev = 100;
const push = (h, working, groups, extra = {}) => h.emit({ type: 'collab.runs', rev: ++rev, runs: runsOf(working), recent: [], groups, groupsRev: rev, wsInfo: [], ...extra });

test('没人在用时不取列表；问视图时当场按手上的数据派生（第一帧不等订阅）；都注销了视图留着、不再跟着推送重算', async (t) => {
  const { h, tick, P } = await start(t, { groups: [trio()] });
  await connect(h);
  assert.equal(P.pagesOn(), true);
  assert.deepEqual([Object.keys(P.pageView().groups), groupGets(h)], [[G1], 0], '没有页面在用：不取列表，但问的时候照 hub 手上的数据当场派生（冷启动第一帧）');
  const off1 = P.usePages(), off2 = P.usePages();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1], '开始用的那一下就按 hub 手上的数据派生');
  tick(0); await h.settle();
  assert.equal(groupGets(h), 1, '完整的组表取一次');
  off1(); off1();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1], '还有一处在用（同一个注销函数多调无妨）');
  off2();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1], '都注销了：视图留着（页面再挂上时第一帧就是它，不先退回成树）');
  const before = P.pageView();
  push(h, [true, false, false], [trio([true, false, false])]);
  tick(5000); await h.settle();
  assert.deepEqual([P.pageView() === before, groupGets(h)], [true, 1], '没人用了：推送来了也不派生、不重取');
  // 再用：从 hub 最近给的那份数据接着画
  P.usePages();
  assert.equal(P.pageView().sess[ref('agy', 'm2')].st, 'seen');
});

test('数据层没连上 / 老服务端：页内整块不出现（pagesOn 为假，文件夹不算协作空间，摆法是空的）', async (t) => {
  const { h, tick, P } = await start(t);
  P.usePages();
  const folder = { id: 'proj_bb', path: 'D:\\Notes\\bridge build' };
  assert.deepEqual([P.pagesOn(), P.spaceOf('claude', folder), P.groupOf('claude', sid('p1'))], [false, null, null]);
  assert.deepEqual(P.planOf('claude', folder, [sid('p1')]), { space: null, anchors: new Map(), hidden: new Set(), top: [] });
  await connect(h, 2);
  tick(1000); await h.settle();
  assert.deepEqual([P.pagesOn(), P.spaceOf('claude', folder), groupGets(h)], [false, null, 0], 'collabV 不够：不去取');
  await connect(h, 4);
  tick(0); await h.settle();
  assert.equal(P.pagesOn(), true);
  assert.equal(P.spaceOf('claude', folder).key, KEY.bb);
  assert.equal(P.spaceOf('claude', { id: 'proj_mr', path: 'D:\\Notes\\Model Ratings' }), null, '没开协作的文件夹');
  assert.deepEqual([...P.planOf('claude', folder, [sid('x1'), sid('p1')]).anchors], [[sid('p1'), G1]]);
  assert.deepEqual(P.planPage('claude', [{ id: 'proj_mr', path: KEY.mr, ids: [sid('x1')] }, { ...folder, ids: [sid('p1')] }]).map((p) => [p.space && p.space.key, p.anchors.size]), [[null, 0], [KEY.bb, 1]]);
  assert.equal(P.groupOf('claude', sid('p1')).goal, '为主页添加协作通览');
  assert.equal(P.groupOf('claude', sid('x1')), null);
  assert.deepEqual(P.sharedWith(P.spaceOf('claude', folder), 'claude'), ['codex', 'agy', 'dimensio']);
  assert.equal(groupGets(h), 1, '连上之后补上开始用时欠着的那一次');
});

test('不活动的组只进页内视图：主页那一份不变；默认活动的展开、不活动的收起', async (t) => {
  const old = { ...done({ lastAt: min(300) }), id: 'grp_000000b2', planner: { ...done().planner, ref: ref('claude', 'p2'), sessionId: sid('p2') }, members: [] };
  const { h, tick, P } = await start(t, { groups: [trio(), old] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  const v = P.pageView();
  assert.deepEqual(Object.keys(v.groups).sort(), [G1, 'grp_000000b2']);
  assert.deepEqual([v.gmeta[G1].live, v.gmeta.grp_000000b2.live], [true, false]);
  assert.deepEqual([v.groups[G1].open, v.groups.grp_000000b2.open, P.groupOpen(G1), P.groupOpen('grp_000000b2')], [true, false, true, false]);
  assert.deepEqual(Object.keys(h.view().groups), [G1], '主页通览的视图里没有不活动的组');
  assert.equal(h.fx.length + h.pageFx.length, 0);
});

test('最后一名成员回报、规划者也看过了：组从总线的组表里消失的那一拍块不散，完整列表回来后才换成它的', async (t) => {
  const { h, tick, P } = await start(t, { overview: live([false, false, true]), groups: [trio([false, false, true])] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(groupGets(h), 1);
  // 最后一名成员回报：组还在活动（规划者被叫醒）
  push(h, [false, false, false], [trio([false, false, false])]);
  await h.settle();
  assert.equal(P.pageView().sess[ref('dimensio', 'm3')].st, 'seen');
  assert.deepEqual(h.pageFx.map((f) => [f.type, f.from, f.to]), [['report', ref('dimensio', 'm3'), ref('claude', 'p1')]]);
  // 规划者也看过了：总线的组表里没有它了。完整列表要 600ms 后才去取——这期间照最后一次活动时的样子留着
  h.api.ctl.groups = [done()];
  push(h, [false, false, false], []);
  await h.settle();
  let v = P.pageView();
  assert.deepEqual([Object.keys(v.groups), v.gmeta[G1].live, v.groups[G1].members.length], [[G1], false, 3], '块还在，只是不再算活动的');
  assert.equal(v.groups[G1].open, false, '不活动了：默认收成头行一行');
  assert.deepEqual(Object.keys(h.view().groups), [], '主页那一份里它已经离开');
  assert.deepEqual([...P.planOf('claude', { id: 'proj_bb' }, [sid('p1')]).anchors], [[sid('p1'), G1]], '侧栏里的块没有散成普通行');
  tick(600); await h.settle();
  assert.equal(groupGets(h), 2);
  v = P.pageView();
  assert.deepEqual([Object.keys(v.groups), v.gmeta[G1].live, v.sess[ref('codex', 'm1')].st], [[G1], false, 'seen']);
  // 之后被归档：完整列表里没有它了，块才摘掉
  h.api.ctl.groups = [];
  h.emit({ type: 'collab.call', call: { id: 'call_00000001', at: T0, state: 'done', from: { agent: 'claude', sid: sid('p1') }, to: { agent: 'codex', sid: sid('m1') } } });
  tick(600); await h.settle();
  assert.deepEqual([groupGets(h), Object.keys(P.pageView().groups)], [3, []]);
});

test('完整列表在路上时组刚好离开：那一份不算数（还是旧样子），不拿它顶替，再取一份才认', async (t) => {
  const { h, tick, P } = await start(t, { overview: live([true, false, false]), groups: [trio([true, false, false])] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  // 一名成员回报（内容变了）→ 去抖后发起重取，把它挂住
  h.api.ctl.holdGroups = true;
  push(h, [false, false, false], [trio([false, false, false])]);
  tick(600); await h.settle();
  assert.equal(h.api.ctl.heldGroups.length, 1);
  // 请求还在路上，组离开了活动的那份
  push(h, [false, false, false], []);
  await h.settle();
  // 回来的是发起那一刻的样子：成员还在干活
  h.api.ctl.heldGroups.shift().resolve({ groups: [trio([true, false, false])] });
  h.api.ctl.holdGroups = false;
  h.api.ctl.groups = [done()];
  await h.settle();
  assert.equal(P.pageView().sess[ref('codex', 'm1')].st, 'seen', '没有被那份旧的完整列表画回「没回报」');
  tick(600); await h.settle();
  assert.deepEqual([P.pageView().gmeta[G1].live, P.pageView().sess[ref('codex', 'm1')].st, groupGets(h)], [false, 'seen', 3]);
});

test('服务端带 allRev：只在它变了、组进出、重连时取；不带时 family / collab.call / 组表内容变了都去抖重取', async (t) => {
  const { h, tick, P } = await start(t, { groups: [trio()] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(groupGets(h), 1);
  // 不带 allRev：family、collab.call 各触发一次，合并成一次请求
  h.emit({ type: 'family', sessionId: sid('p1'), child: sid('m1') });
  h.emit({ type: 'collab.call', call: { id: 'call_00000002', at: T0, state: 'running', from: { agent: 'claude', sid: sid('p1') }, to: { agent: 'codex', sid: sid('m1') } } });
  tick(599); await h.settle();
  assert.equal(groupGets(h), 1, '去抖：还没到点');
  tick(1); await h.settle();
  assert.equal(groupGets(h), 2);
  // 活动的组表内容变了（一名成员回报）：没有 allRev 时也重取
  push(h, [true, false, false], [trio([true, false, false])]);
  tick(600); await h.settle();
  assert.equal(groupGets(h), 3);
  // 服务端开始带 allRev
  h.emit({ type: 'collab.groups', rev: ++rev, allRev: 7, groups: [trio([true, false, false])] });
  tick(600); await h.settle();
  assert.equal(groupGets(h), 4, '头一回见到 allRev：取一次');
  h.emit({ type: 'family', sessionId: sid('p1'), child: sid('m1') });
  h.emit({ type: 'collab.call', call: { id: 'call_00000003', at: T0, state: 'done', from: { agent: 'claude', sid: sid('p1') }, to: { agent: 'codex', sid: sid('m1') } } });
  h.emit({ type: 'collab.groups', rev: ++rev, allRev: 7, groups: [trio([false, false, false])] });
  tick(2000); await h.settle();
  assert.equal(groupGets(h), 4, 'allRev 没变：family、collab.call、活动的组表内容变了都不取');
  // 不活动的组被归档 / 改了目标：active 那份没变，allRev 变了
  h.emit({ type: 'collab.groups', rev: rev, allRev: 8, groups: [trio([false, false, false])] });
  tick(600); await h.settle();
  assert.equal(groupGets(h), 5);
  // 组进出：带 allRev 也取（刚离开的那个组要等一份新的完整列表才定得下来）
  h.emit({ type: 'collab.groups', rev: ++rev, allRev: 8, groups: [] });
  tick(600); await h.settle();
  assert.equal(groupGets(h), 6);
  // 协作空间变了、重连：取
  h.emit({ type: 'collab.space', path: KEY.bb, on: true });
  tick(600); await h.settle();
  assert.equal(groupGets(h), 7);
  await reconnect(h, tick);
  assert.equal(groupGets(h), 8, '重连：等 hub 这一段的头一份数据到了取一次');
  // 页面自己说「刚改过组」
  const n = groupGets(h);
  P.refreshPageGroups();
  tick(600); await h.settle();
  assert.equal(groupGets(h), n + 1);
});

test('完整列表的接口不存在（404）或出错：只有活动的组照画；404 不再问，直到下一次重连；出错隔 5 秒再试两次', async (t) => {
  const { h, tick, P } = await start(t, { groups: [done()] });
  h.api.ctl.failGroups = 404;
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.deepEqual([groupGets(h), Object.keys(P.pageView().groups)], [1, [G1]]);
  h.emit({ type: 'family', sessionId: sid('p1') });
  push(h, [true, false, false], [trio([true, false, false])]);
  tick(5000); await h.settle();
  assert.equal(groupGets(h), 1, '不再去问');
  h.api.ctl.failGroups = 0;
  await reconnect(h, tick);
  assert.equal(groupGets(h), 2, '重连之后再试');
  // 500：不是「没有这套功能」，隔 5 秒再试，最多两次
  h.api.ctl.failGroups = 500;
  const n = groupGets(h);
  P.refreshPageGroups();
  tick(600); await h.settle();
  tick(5000); await h.settle();
  tick(5000); await h.settle();
  tick(20000); await h.settle();
  assert.equal(groupGets(h), n + 3, '一次 + 两次重试，之后等下一个触发');
});

test('换了人 / 服务端换成老版本：页内视图清空，上一个人在路上的完整列表不落进来', async (t) => {
  const { h, tick, P } = await start(t, { groups: [done()] });
  await connect(h);
  P.usePages();
  h.api.ctl.holdGroups = true;
  tick(0); await h.settle();
  assert.equal(h.api.ctl.heldGroups.length, 1);
  assert.deepEqual(Object.keys(P.pageView().groups), [G1]);
  // 换了人：hub 整块关掉再按新身份重拉（新身份没有任何组）
  h.api.ctl.overview = overview({ agents: AGENTS, workspaces: [BB, MR] });
  h.state.me.user = 'someone-else';
  await h.settle();
  assert.deepEqual(Object.keys(P.pageView().groups), [], '上一个人的组不留在侧栏里');
  h.api.ctl.heldGroups.shift().resolve({ groups: [done()] });
  await h.settle();
  assert.deepEqual(Object.keys(P.pageView().groups), [], '上一个人的那份答复回来了也不作数');
  h.api.ctl.holdGroups = false;
  h.api.ctl.groups = [];
  tick(1200); await h.settle();
  assert.deepEqual([Object.keys(P.pageView().groups), P.pagesOn()], [[], true]);
  // 服务端换成了老版本
  h.emit({ type: 'hello' });
  await h.settle();
  assert.deepEqual([P.pagesOn(), P.pageView().count, P.spaceOf('claude', { id: 'proj_bb' })], [false, 0, null]);
});

test('折叠：只记用户动过的，存在本机；动过之后不再跟着活动与否自己变；和主页的折叠互不相干', async (t) => {
  const { h, tick, P } = await start(t, { groups: [trio()], lk: { [G1]: 0, 'grp_gone0001': 1, junk: 1 } });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(P.groupOpen(G1), false, '上次收起过：活动着也照旧收着');
  assert.deepEqual(JSON.parse(store.get(FOLD)), { [G1]: 0 }, '完整列表里已经没有的组不再记');
  P.toggleGroup(G1);
  assert.deepEqual([P.groupOpen(G1), JSON.parse(store.get(FOLD))], [true, { [G1]: 1 }]);
  assert.equal(h.view().groups[G1].open, true);
  h.m.toggleGroup(G1);
  assert.deepEqual([h.view().groups[G1].open, P.groupOpen(G1)], [false, true], '主页收起不影响页内');
  // 变成不活动：用户展开过的照旧展开
  h.api.ctl.groups = [done()];
  push(h, [false, false, false], []);
  tick(600); await h.settle();
  assert.deepEqual([P.pageView().gmeta[G1].live, P.groupOpen(G1)], [false, true]);
  P.toggleGroup(G1);
  assert.equal(P.groupOpen(G1), false);
  P.toggleGroup('');
  assert.equal(h.pageFx.length, 0, '折叠不发动效');
});

test('动效：只发成员回报那一种；首份、重连后的第一份、完整列表回来都不发', async (t) => {
  const { h, tick, P } = await start(t, { overview: live([true, true, true]), groups: [trio([true, true, true])] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(h.pageFx.length, 0);
  // 一名成员变成待处理、另一名回报：主页那边有敲一下与珠子，页内只要回报
  const need = runsOf([true, false, false]).map((r) => ({ ...r, state: 'needs-you', need: { kind: 'permission', text: '运行 git push？', obj: 'git push' } }));
  h.emit({ type: 'collab.runs', rev: ++rev, runs: need, recent: [], groups: [trio([true, false, false])], groupsRev: rev, wsInfo: [] });
  await h.settle();
  assert.deepEqual(h.pageFx.map((f) => f.type), ['report', 'report']);
  assert.deepEqual(h.pageFx.map((f) => [f.from, f.to]), [[ref('agy', 'm2'), ref('claude', 'p1')], [ref('dimensio', 'm3'), ref('claude', 'p1')]]);
  assert.ok(h.fx.some((f) => f.type === 'knock'), '主页那边照旧有敲一下');
  // 重连：第一份只落定
  h.pageFx.length = 0;
  h.api.ctl.overview = live([false, false, false]);
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  tick(1000); await h.settle();
  assert.equal(P.pageView().sess[ref('codex', 'm1')].st, 'seen');
  assert.equal(h.pageFx.length, 0);
});

test('时长的表：有页面在用时每 20 秒走一格；活动的最短停留到点自己再算一次', async (t) => {
  const { h, tick, P } = await start(t, { overview: live([true, false, false]) });
  await connect(h);
  const off = P.usePages();
  const t0 = P.pageNow();
  tick(19_999);
  assert.equal(P.pageNow(), t0);
  tick(1);
  assert.equal(P.pageNow(), t0 + 20_000);
  // 活动的节奏：停留期间来的新活动先排着，3 秒到点换上——页内这一份自己到点重算
  const r1 = runsOf([true, false, false])[0];
  h.emit({ type: 'collab.runs', rev: ++rev, runs: [{ ...r1, step: step('tool', 'x', T0, { act: 'edit', obj: 'a.js' }) }], recent: [], groups: [trio([true, false, false])], groupsRev: rev, wsInfo: [] });
  await h.settle();
  assert.equal(P.pageView().sess[ref('codex', 'm1')].step.t, 'a.js', '开始用的时间已经超过最短停留：立刻换');
  h.emit({ type: 'collab.runs', rev: ++rev, runs: [{ ...r1, step: step('tool', 'x', T0, { act: 'read', obj: 'b.md' }) }], recent: [], groups: [trio([true, false, false])], groupsRev: rev, wsInfo: [] });
  await h.settle();
  assert.equal(P.pageView().sess[ref('codex', 'm1')].step.t, 'a.js');
  tick(3000); await h.settle();
  assert.equal(P.pageView().sess[ref('codex', 'm1')].step.t, 'b.md');
  off();
  const t1 = P.pageNow();
  tick(60_000);
  assert.equal(P.pageNow(), t1, '没人用了：表停下');
});

test('页面在后台时表不走；回到眼前先对一次，不等下一格；没人用了监听也摘掉', async (t) => {
  docFns.clear();                      // 前面几条测试的 store 留下的监听不算
  t.after(() => { document.hidden = false; });
  const { h, tick, P } = await start(t, { overview: live([true, false, false]) });
  await connect(h);
  const mine = () => (docFns.get('visibilitychange') || new Set()).size;
  const before = mine();
  const off = P.usePages();
  assert.equal(mine(), before + 1);
  const t0 = P.pageNow();
  document.hidden = true; fireDoc('visibilitychange');
  tick(45_000);
  assert.equal(P.pageNow(), t0, '在后台：到了格也不走，切到后台的那一下也不动');
  document.hidden = false; fireDoc('visibilitychange');
  assert.equal(P.pageNow(), t0 + 45_000, '回到眼前：立刻对上');
  tick(15_000);
  assert.equal(P.pageNow(), t0 + 60_000, '之后照旧每 20 秒一格');
  off();
  assert.equal(mine(), before, '没人用了：监听摘掉');
  tick(30_000); fireDoc('visibilitychange');
  assert.equal(P.pageNow(), t0 + 60_000);
});

test('hub 给页内视图留的两个口子还在：视图每重算一次、整块关掉时各通知一次；登记时已有数据就先补一次', async (t) => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./hub.svelte.js', import.meta.url), 'utf8');
  assert.match(src, /export function onCollabDerive\(fn\) \{\s*deriveFns\.add\(fn\);\s*if \(lastInput\) \{/);
  assert.match(src, /const next = deriveView\(input, prev\);[\s\S]{0,1400}tellDerive\(input, silent \|\| quiet\);\s*\}/, 'derive() 末尾');
  assert.match(src, /function turnOff\(\) \{[\s\S]{0,700}tellDerive\(null, true\);\s*\}/, 'turnOff() 末尾');
  assert.equal((src.match(/tellDerive\(/g) || []).length, 3, '只有这两处调用（加一处定义）');
  // 行为：晚登记的也拿得到当前这一份；关掉时收到 null
  clock(t);
  const h = await loadHub({ overview: live() });
  t.after(h.dispose);
  await connect(h);
  const got = [];
  const off = h.m.onCollabDerive((input, o) => got.push([input ? input.groups.length : null, !!(o && o.silent)]));
  assert.deepEqual(got, [[1, true]]);
  push(h, [true, false, false], [trio([true, false, false])]);
  assert.deepEqual(got.at(-1), [1, false]);
  h.m.toggleGroup(G1);
  assert.deepEqual(got.at(-1), [1, true], '折叠那一下是静默的');
  h.emit({ type: 'hello' });
  assert.deepEqual(got.at(-1), [null, true]);
  off();
  await connect(h);
  assert.deepEqual(got.at(-1), [null, true], '注销之后不再通知');
});

test('冻结跟着 hub 走：hub 的调试口冻结之后，页内不听真的总线、不取真的列表，只认注入的（预览页与回放台）', async (t) => {
  const { h, tick, P } = await start(t, { groups: [done()] });
  const hubDbg = h.m.collabDebugApi(), dbg = P.pagesDebugApi();
  hubDbg.freeze(true);
  // 注入一份总览（不经接口）：页内跟着 hub 的数据派生
  hubDbg.load(live());
  P.usePages();
  tick(5000); await h.settle();
  assert.deepEqual([groupGets(h), Object.keys(P.pageView().groups)], [0, [G1]], '冻结着：不取真的列表');
  // 真的总线上来的事件：hub 不收，页内也不该因为它们去取
  h.emit({ type: 'collab.space', path: KEY.bb, on: true });
  h.emit({ type: 'family', sessionId: sid('p1') });
  h.emit({ type: 'collab.call', call: { id: 'call_00000009', at: T0, state: 'done', from: { agent: 'claude', sid: sid('p1') }, to: { agent: 'codex', sid: sid('m1') } } });
  h.emit({ type: 'hello', collabV: 4 });
  P.refreshPageGroups();
  tick(5000); await h.settle();
  assert.equal(groupGets(h), 0);
  // 注入的事件照收（组进出）：也不引出真的请求
  hubDbg.feed({ type: 'collab.groups', rev: 900, groups: [] });
  tick(5000); await h.settle();
  assert.deepEqual([groupGets(h), Object.keys(P.pageView().groups), P.pageView().gmeta[G1].live], [0, [G1], false], '照最后的样子留着（列表没更新过）');
  // 注入一份完整列表
  const old = { ...done({ lastAt: min(300) }), id: 'grp_000000b2', planner: { ...done().planner, ref: ref('claude', 'p2'), sessionId: sid('p2') }, members: [] };
  dbg.loadGroups([done(), old]);
  assert.deepEqual(Object.keys(dbg.view().groups).sort(), [G1, 'grp_000000b2']);
  assert.equal(groupGets(h), 0);
  // 解冻之后恢复：真的事件又能引出重取
  hubDbg.freeze(false);
  h.emit({ type: 'collab.space', path: KEY.bb, on: true });
  tick(600); await h.settle();
  assert.equal(groupGets(h), 1);
});

test('总览带的 groupsAllRev 当基线：之后的 collab.groups 版本号没变就不重取，变了才取；重连后这一段从头认', async (t) => {
  const { h, tick, P } = await start(t, { overview: { ...live(), groupsAllRev: 41 }, groups: [trio()] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(groupGets(h), 1);
  // 一名成员回报：活动的那份内容变了，版本号没变——不用等第一条推送来定基线，这一条就不该引出重取
  h.emit({ type: 'collab.groups', rev: ++rev, allRev: 41, groups: [trio([true, false, false])] });
  h.emit({ type: 'family', sessionId: sid('p1'), child: sid('m1') });
  tick(2000); await h.settle();
  assert.equal(groupGets(h), 1);
  // 不活动的组被归档 / 改了目标：只有版本号变
  h.emit({ type: 'collab.groups', rev, allRev: 42, groups: [trio([true, false, false])] });
  tick(600); await h.settle();
  assert.equal(groupGets(h), 2);
  // 重连：服务器重启过，版本号从别的数重新开始——哪怕恰好等于旧基线也取一次
  h.api.ctl.overview = { ...live([true, false, false]), groupsAllRev: 42 };
  await reconnect(h, tick);
  assert.equal(groupGets(h), 3);
  h.emit({ type: 'collab.groups', rev: ++rev, allRev: 42, groups: [trio([false, false, false])] });
  tick(2000); await h.settle();
  assert.equal(groupGets(h), 3, '这一段的基线是总览给的 42：同号不取');
  // 请求在路上时版本号又变了：回来之后补取一次
  h.api.ctl.holdGroups = true;
  h.emit({ type: 'collab.groups', rev, allRev: 43, groups: [trio([false, false, false])] });
  tick(600); await h.settle();
  h.emit({ type: 'collab.groups', rev, allRev: 44, groups: [trio([false, false, false])] });
  h.api.ctl.holdGroups = false;
  h.api.ctl.heldGroups.shift().resolve();
  await h.settle();
  tick(600); await h.settle();
  assert.equal(groupGets(h), 5);
});

test('没有行就不起那只 20 秒的表；一个协作空间都没有就不取列表，多出一个协作空间才去取', async (t) => {
  const { h, tick, P } = await start(t, { overview: overview({ agents: AGENTS, workspaces: [MR] }) });
  const off = P.usePages();
  const t0 = P.pageNow();
  tick(60_000);
  assert.equal(P.pageNow(), t0, '没连上（老服务端也一样）：表不走');
  await connect(h);
  tick(60_000); await h.settle();
  assert.deepEqual([P.pageNow(), groupGets(h)], [t0, 0], '连上了，但没有协作空间、也没有会话在跑：表不走，列表不取');
  // 没开协作的工作空间里有会话在跑（对话里派出卡的行要算时长）：表走起来；列表仍不取——组只在协作空间里成立
  h.emit({ type: 'collab.runs', rev: ++rev, runs: [run('codex', 'a1', { ws: KEY.mr, title: '更新评分表', startedAt: T0 })], recent: [], wsInfo: [] });
  await h.settle();
  const t1 = P.pageNow();
  assert.ok(t1 > t0, '起步先对一次表');
  tick(20_000);
  assert.equal(P.pageNow(), t1 + 20_000);
  tick(5000); await h.settle();
  assert.equal(groupGets(h), 0);
  // 行没了：表停
  h.emit({ type: 'collab.runs', rev: ++rev, runs: [], recent: [], wsInfo: [] });
  await h.settle();
  const t2 = P.pageNow();
  tick(60_000);
  assert.equal(P.pageNow(), t2);
  // 开了一个协作空间（里面可能有之前留下的组）：这才去取
  h.api.ctl.overview = overview({ agents: AGENTS, workspaces: [BB, MR] });
  h.api.ctl.groups = [done()];
  h.emit({ type: 'collab.space', path: KEY.bb, on: true });
  for (let i = 0; i < 5; i++) { tick(400); await h.settle(); }
  assert.deepEqual([groupGets(h), Object.keys(P.pageView().groups)], [1, [G1]]);
  off();
  const t3 = P.pageNow();
  tick(60_000);
  assert.equal(P.pageNow(), t3, '没人用了：表停');
});

test('新组先从列表接口里出现、组表的推送还没到：先照活动的算（不先收起再展开）；推送到了以总线的为准', async (t) => {
  const { h, tick, P } = await start(t, {
    overview: overview({ rev: 10, agents: AGENTS, workspaces: [BB, MR], runs: runsOf([true, true, false]) }),
    groups: [{ ...trio(), active: true }],
  });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  // hub 手上还没有任何组；列表先回来了，里面这个新组标着 active
  assert.deepEqual(Object.keys(h.view().groups), []);
  let v = P.pageView();
  assert.deepEqual([Object.keys(v.groups), v.gmeta[G1].live, P.groupOpen(G1)], [[G1], true, true]);
  assert.deepEqual(P.planOf('dimensio', { path: 'D:\\Notes\\bridge build' }, []).top, [G1], '本页没有会话参与：活动的组排进文件夹最前');
  // 推送到了、里面有它：照常
  push(h, [true, true, false], [trio()]);
  await h.settle();
  tick(5000); await h.settle();
  assert.deepEqual([P.pageView().gmeta[G1].live, P.groupOpen(G1)], [true, true]);
});

const staleActive = (t) => start(t, {
  overview: overview({ rev: 10, agents: AGENTS, workspaces: [BB, MR] }),
  groups: [{ ...trio([false, false, false]), active: true }],
});

test('列表里标着 active、推送却一直没带上它：最多照活动的算 3 秒，到点按不活动的画', async (t) => {
  const { h, tick, P } = await staleActive(t);
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(P.pageView().gmeta[G1].live, true);
  tick(2999); await h.settle();
  assert.equal(P.pageView().gmeta[G1].live, true);
  tick(1); await h.settle();
  assert.deepEqual([P.pageView().gmeta[G1].live, P.groupOpen(G1), Object.keys(P.pageView().groups)], [false, false, [G1]], '块还在，只是不再算活动的');
});

test('列表里标着 active、随后到的组表推送里没有它（取列表之后它已经不活动了）：当场就不算活动的', async (t) => {
  const { h, tick, P } = await staleActive(t);
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(P.pageView().gmeta[G1].live, true);
  h.emit({ type: 'collab.groups', rev: ++rev, groups: [] });
  await h.settle();
  assert.deepEqual([P.pageView().gmeta[G1].live, Object.keys(P.pageView().groups)], [false, [G1]]);
});

test('默认展开 = 活动中，或这一页当前打开的会话在它里面；用户手动收起 / 展开之后以用户的为准', async (t) => {
  const { h, tick, P } = await start(t, { overview: overview({ agents: AGENTS, workspaces: [BB, MR] }), groups: [done()] });
  await connect(h);
  P.usePages();
  tick(0); await h.settle();
  assert.equal(P.groupOpen(G1), false, '不活动：收成头行');
  assert.equal(P.groupOpen(G1, 'claude', sid('p1')), true, 'Claude 页当前打开的是它的规划者：展开');
  assert.equal(P.groupOpen(G1, 'codex', sid('m1')), true, 'Codex 页当前打开的是它的成员：展开');
  assert.equal(P.groupOpen(G1, 'agy', sid('zz')), false, '当前的会话不在里面：照旧收着');
  assert.equal(store.has(FOLD), false, '默认值不落盘');
  // 在 Claude 页上它眼下展开着，点收起：按眼下显示的状态切到另一边，记进本机，之后哪一页都以它为准
  P.toggleGroup(G1, P.groupOpen(G1, 'claude', sid('p1')));
  assert.deepEqual([P.groupOpen(G1, 'claude', sid('p1')), P.groupOpen(G1), JSON.parse(store.get(FOLD))], [false, false, { [G1]: 0 }]);
  assert.equal(P.pageView().gmeta[G1].fold, false);
  // 再点展开
  P.toggleGroup(G1, false);
  assert.deepEqual([P.groupOpen(G1), P.groupOpen(G1, 'agy', sid('zz')), JSON.parse(store.get(FOLD))], [true, true, { [G1]: 1 }]);
  // 活动起来、又不活动：用户展开过的一直展开着
  push(h, [true, false, false], [trio([true, false, false])]);
  await h.settle();
  assert.equal(P.groupOpen(G1), true);
});

test('回放台的页内剧本整场走一遍（collab-qa/pages.mjs 的 pagePlay，node replay.mjs pages 放的就是它）：每一拍各页的摆法对得上', async (t) => {
  const tick = clock(t);
  store.clear();
  const h = await loadHub({ pages: true });
  t.after(h.dispose);
  const P = h.pages;
  P.usePages();
  const play = pagePlay();
  let at = 0;
  const seen = [];
  for (const s of play.steps) {
    tick(s.at - at); at = s.at; await h.settle();
    h.api.ctl.overview = s.overview; h.api.ctl.groups = s.groups;
    const before = groupGets(h);
    if (s.hello) h.emit({ type: 'hello', collabV: s.hello });
    if (s.ev) h.emit(s.ev);
    await h.settle();
    const early = groupGets(h) - before;
    tick(1000); at += 1000; await h.settle();
    // 每一页：planPage → arrangeRows，块算一行
    const shape = (agent) => {
      const pg = s.pages[agent];
      const plans = P.planPage(agent, pg.folders.map((f) => ({ id: f.id, path: f.path, ids: f.rows.map((r) => r.id) })));
      return pg.folders.map((f, i) => (plans[i].space ? '*' : '') + P.arrangeRows(plans[i], f.rows).map((it) => (it.kind === 'group' ? (P.groupOpen(it.gid, agent, pg.open) ? 'G' : 'g') : '.')).join(''));
    };
    const cur = s.pages.codex.folders.find((f) => f.rows.some((r) => r.id === s.pages.codex.open));
    const chip = P.chipOf('codex', s.pages.codex.open, P.spaceOf('codex', { id: cur.id, path: cur.path }));
    seen.push([shape('claude').join(' '), shape('codex').join(' '), chip.mode === 'group' ? `${chip.done}/${chip.total}` : `协作 ${chip.need}/${chip.run}`, early, groupGets(h) - before]);
  }
  // 各列：Claude 页的文件夹、Codex 页的文件夹（* = 协作空间，G = 展开的块，g = 收成一行的块，. = 普通行）、Codex 页的芯片、
  //       事件刚到那一下取了几次完整列表（都是 0：重取要么去抖、要么等下一个时钟刻）、这一拍一共取了几次
  assert.deepEqual(seen, [
    ['*.. .', '*...', '协作 0/0', 0, 1],        // 还没有工作组：连上之后取一次
    ['*G.. .', '*G...', '0/3', 0, 1],          // 成组：组进了活动的那份，去抖之后取一次
    ['*G.. .', '*G...', '0/3', 0, 0],          // 待处理：组没有进出，带着 groupsAllRev，不重取
    ['*G.. .', '*G...', '1/3', 0, 0],          // 成员回报那一拍：活动的组表先到，不等完整列表
    ['*G.. .', '*G...', '3/3', 0, 0],          // 全部回报
    ['*G.. .', '*g...', '协作 0/0', 0, 1],      // 不再活动：Codex 页（换到了别的会话）收成一行，Claude 页打开的是规划者、仍展开
    ['*G.. .', '*G...', '1/3', 0, 1],          // 规划者空缺：照样成块（Claude 页没有会话在组里，块排在文件夹最前）
    ['*G.. *. .', '*... *G.', '1/3', 0, 1],    // 两个文件夹同一空间：都是协作空间，块只出现一次
  ]);
  assert.equal(P.pageView().groups[GID].vacant, false);
  assert.deepEqual([P.groupOf('codex', memberSid('codex')).id, P.groupOf('claude', PLANNER).id], [GID, GID]);
});

// —— 协作空间里不许出现父子会话树（维护者 12-15）：会话列表自带组信息，任何失败分支都照它排块 ——
// 会话列表里的一条（服务端 src/collab/list-tags.mjs 挂的 collab）：规划者 p1 带组摘要，组员 c1 只带组号
const G2 = 'grp_000000c2';
const BB_PATH = 'D:\Notes\bridge build';
const BB_FOLDER = { id: 'proj_bb', path: BB_PATH };
function teamGroup(o = {}) {
  const g = group(G2, KEY.bb, { agent: 'claude', id: 'p1' }, [member('claude', 'c1', { title: '子任务', reported: true, call: { state: 'done', endedAt: min(3), result: '' } })], { goal: '侧栏第一帧就是块', createdAt: min(30), lastAt: min(3), ...o });
  return { ...g, space: BB_PATH, spaceKey: KEY.bb, spaceName: 'bridge build', spaceAgents: null };
}
const tagged = (g = teamGroup()) => [
  { id: sid('x1'), title: '普通会话' },
  { id: sid('p1'), title: '规划者', collab: { gid: g.id, role: 'planner', group: g } },
  { id: sid('c1'), title: '组员', parentId: sid('p1'), collab: { gid: g.id, role: 'member' } },
  { id: sid('z1'), title: '归档组里的会话', collab: { gid: 'grp_000000d3', shelved: true } },
];
const shapeOf = (P, ids = tagged().map((s) => s.id)) => {
  const plan = P.planOf('claude', BB_FOLDER, ids);
  return { space: plan.space && plan.space.key, rows: P.arrangeRows(plan, ids.map((id) => ({ id }))).map((it) => (it.kind === 'group' ? 'G:' + it.gid : it.key)) };
};
const WANT = { space: KEY.bb, rows: [sid('x1'), 'G:' + G2] };

test('总线还没连上（冷启动、hello 没到）：照会话列表自带的组信息排块，第一帧就是块；在组里的会话认得出来', async (t) => {
  const { h, P } = await start(t, { groups: [] });
  let list = tagged();
  P.seedSource('claude', () => list);
  assert.deepEqual([P.pagesOn(), shapeOf(P)], [true, WANT], '组员收进块、归档组的会话藏起来、普通会话照旧');
  assert.deepEqual([P.inGroup('claude', sid('c1')), P.inGroup('claude', sid('p1')), P.inGroup('claude', sid('x1'))], [true, true, false]);
  assert.equal(P.groupOf('claude', sid('c1')).goal, '侧栏第一帧就是块');
  // 列表换了一份（组员离组）：跟着变
  list = tagged().filter((s) => s.id !== sid('c1'));
  assert.deepEqual(shapeOf(P, list.map((s) => s.id)).rows, [sid('x1'), 'G:' + G2]);
  assert.equal(groupGets(h), 0, '没人用：不取完整列表');
});

for (const code of [500, 404]) test(`完整列表取失败（${code}）：块原地留着，不退回成树`, async (t) => {
  {
    const { h, tick, P } = await start(t, { overview: overview({ rev: 10, agents: AGENTS, workspaces: [BB, MR], runs: [], groups: [] }), groups: [] });
    P.seedSource('claude', () => tagged());
    h.api.ctl.failGroups = code;
    P.usePages();
    assert.deepEqual(shapeOf(P), WANT, `${code}：连上之前`);
    await connect(h);
    tick(0); await h.settle();
    for (let i = 0; i < 4; i++) { tick(5000); await h.settle(); }
    assert.ok(groupGets(h) >= 1);
    assert.deepEqual(shapeOf(P), WANT, `${code}：取失败之后`);
  }
});

test('完整列表真取到了：以它为准——它里面有的组用它的（更全），没有的老组不再拿会话列表补；它之后才建的组照补', async (t) => {
  const { h, tick, P } = await start(t, { overview: overview({ rev: 10, agents: AGENTS, workspaces: [BB, MR], runs: [], groups: [] }), groups: [] });
  let list = tagged();
  P.seedSource('claude', () => list);
  P.usePages();
  await connect(h);
  tick(0); await h.settle();
  assert.equal(groupGets(h), 1);
  assert.deepEqual(shapeOf(P).rows, [sid('x1'), sid('p1'), sid('c1')], '完整列表（此刻）里没有这个组：当它已经没了');
  // 列表之后才建的组：会话列表先到，照补
  list = tagged(teamGroup({ createdAt: Date.now() + 1000 }));
  assert.deepEqual(shapeOf(P), WANT);
  // 完整列表也有了：用它的那份（目标改了）
  h.api.ctl.groups = [{ ...teamGroup({ goal: '完整列表里的目标' }), active: false }];
  P.refreshPageGroups();
  tick(600); await h.settle();
  assert.equal(P.groupOf('claude', sid('p1')).goal, '完整列表里的目标');
  assert.deepEqual(shapeOf(P), WANT);
});

test('很久没人用再回来（过了 10 分钟）：上一份完整列表照样先垫着，块不散；之后照常重取', async (t) => {
  const { h, tick, P } = await start(t, { groups: [done()] });
  await connect(h);
  const off = P.usePages();
  tick(0); await h.settle();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1]);
  off();
  push(h, [false, false, false], []);
  tick(11 * 60_000); await h.settle();
  const n = groupGets(h);
  P.usePages();
  assert.deepEqual(Object.keys(P.pageView().groups), [G1], '回来的那一下：组还在');
  assert.ok(P.planOf('claude', BB_FOLDER, [sid('p1')]).anchors.has(sid('p1')));
  tick(1000); await h.settle();
  assert.equal(groupGets(h), n + 1, '照常重取一次');
});
