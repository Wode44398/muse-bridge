// 协作 store（lib/collab/hub.svelte.js）：hello 触发拉总览、版本不够不启用、旧 rev 丢弃、重拉的时机与去重、
// 不认识的工作空间键只重拉一次、新行等一等、动效只在该发的时候发、已读先本地生效 / 回主页才发 / 10 秒兜底。
// 做法同 devices.state.test.js：svelte 编译器把真的 hub.svelte.js 编成客户端模块，依赖换成桩（web/scripts/collab-qa/harness.mjs）。
// 时间用 node:test 的假时钟（setTimeout / setInterval / Date），不真等。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { KEY, T0, ws, collabWs, run, recent, member, group, step, overview, ref } from '../../../scripts/collab-qa/make.mjs';

const BB = collabWs(KEY.bb, 'bridge build');
const MR = ws(KEY.mr, 'Model Ratings');
const clock = (t) => { t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 }); return (ms) => t.mock.timers.tick(ms); };
const gets = (h) => h.api.calls.filter((c) => c.method === 'GET' && c.path === '/api/collab/overview').length;
const seenPosts = (h) => h.api.calls.filter((c) => c.method === 'POST' && c.path === '/api/collab/seen');
// 连上：hello → 拉总览 → 落定
async function connect(h, v = 4) { h.emit({ type: 'hello', collabV: v }); await h.settle(); }

test('hello 带 collabV ≥ 3 才启用并拉总览；没有或更小时整块不出现', async (t) => {
  clock(t);
  const h = await loadHub({ overview: overview({ workspaces: [BB, MR], runs: [run('codex', 'a1', { ws: KEY.mr, title: '更新评分表' })] }) });
  t.after(h.dispose);
  assert.equal(h.hub.v, 0);
  assert.equal(h.m.collabOn(), false);
  h.emit({ type: 'hello' });
  h.emit({ type: 'hello', collabV: 2 });
  h.emit({ type: 'collab.runs', rev: 9, runs: [run('codex', 'zz', { ws: KEY.mr })], recent: [] });
  await h.settle();
  assert.equal(gets(h), 0, '老服务端：不去拉');
  assert.deepEqual(h.view().spaces, []);
  await connect(h, 3);
  assert.equal(h.hub.v, 3);
  assert.equal(h.m.collabOn(), true);
  assert.equal(gets(h), 1);
  assert.equal(h.hub.ready, true);
  assert.deepEqual(h.view().spaces.map((s) => s.name), ['bridge build', 'Model Ratings']);
  assert.equal(h.view().sess[ref('codex', 'a1')].title, '更新评分表');
  assert.deepEqual(h.fx, [], '首份快照只落定，不发动效');
  // 之后服务端换成了老版本（回滚）：收干净
  h.emit({ type: 'hello' });
  await h.settle();
  assert.equal(h.hub.v, 0);
  assert.deepEqual(h.view().spaces, []);
});

test('接口回 401 / 403 / 404：当作没有这个功能，不再去问', async (t) => {
  clock(t);
  const h = await loadHub();
  t.after(h.dispose);
  h.api.ctl.fail = 403;
  await connect(h);
  assert.equal(h.hub.v, 0);
  assert.equal(gets(h), 1);
  h.emit({ type: 'collab.space', path: 'x', on: true });
  await h.settle();
  assert.equal(gets(h), 1);
  assert.equal(await h.m.refreshOverview('x'), false);
});

test('在跑表与工作组各一套版本号：旧号丢弃', async (t) => {
  clock(t);
  const h = await loadHub({ overview: overview({ rev: 100, workspaces: [BB, MR] }) });
  t.after(h.dispose);
  await connect(h);
  const a = run('codex', 'a1', { ws: KEY.mr, title: '新的' }), b = run('codex', 'b1', { ws: KEY.mr, title: '旧的' });
  h.emit({ type: 'collab.runs', rev: 105, runs: [a], recent: [] });
  h.emit({ type: 'collab.runs', rev: 104, runs: [b], recent: [] });
  assert.deepEqual(Object.keys(h.view().sess), [a.ref]);
  assert.equal(h.hub.runsRev, 105);
  const g = (goal) => group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [], { goal });
  h.emit({ type: 'collab.groups', rev: 7, groups: [g('新目标')] });
  h.emit({ type: 'collab.groups', rev: 6, groups: [g('旧目标')] });
  assert.equal(h.view().groups.grp_00000001.goal, '新目标');
  // 随在跑表带来的工作组用的是工作组那一套号
  h.emit({ type: 'collab.runs', rev: 106, runs: [a], recent: [], groups: [g('更旧的')], groupsRev: 5, wsInfo: [] });
  assert.equal(h.view().groups.grp_00000001.goal, '新目标');
  h.emit({ type: 'collab.runs', rev: 107, runs: [a], recent: [], groups: [g('最新的')], groupsRev: 8, wsInfo: [] });
  assert.equal(h.view().groups.grp_00000001.goal, '最新的');
  assert.equal(h.hub.groupsRev, 8);
  // 重连（新的 hello）：版本号从头比，服务器重启后的小号也认
  await connect(h);
  h.emit({ type: 'collab.runs', rev: 3, runs: [b], recent: [], wsInfo: [] });
  assert.deepEqual(Object.keys(h.view().sess).includes(b.ref), true);
});

test('总览在路上时到了更新的推送：在跑表用推送的那份，工作空间表用总览的', async (t) => {
  clock(t);
  const h = await loadHub({ overview: overview({ rev: 100, workspaces: [BB, MR], runs: [run('codex', 'old', { ws: KEY.mr })] }) });
  t.after(h.dispose);
  h.emit({ type: 'hello', collabV: 4 });
  h.emit({ type: 'collab.runs', rev: 101, runs: [run('codex', 'new', { ws: KEY.mr })], recent: [], wsInfo: [] });
  assert.deepEqual(h.view().spaces, [], '没拿到总览之前不画');
  await h.settle();
  assert.deepEqual(Object.keys(h.view().sess), [ref('codex', 'new')]);
  assert.deepEqual(h.view().spaces.map((s) => s.name), ['bridge build', 'Model Ratings']);
});

test('collab.space / collab.agents → 重拉总览；在路上的不重复发，两次之间至少隔 1 秒', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ workspaces: [BB] }) });
  t.after(h.dispose);
  await connect(h);
  assert.equal(gets(h), 1);
  h.emit({ type: 'collab.space', path: KEY.mr, on: true });
  h.emit({ type: 'collab.agents' });
  h.emit({ type: 'collab.space', path: KEY.mr, on: true });
  await h.settle();
  assert.equal(gets(h), 1, '离上一次不到 1 秒：先等');
  h.api.ctl.overview = overview({ workspaces: [BB, collabWs(KEY.mr, 'Model Ratings')] });
  tick(1000);
  await h.settle();
  assert.equal(gets(h), 2, '三个事件并成一次');
  assert.deepEqual(h.view().spaces.map((s) => [s.name, s.collab]), [['bridge build', true], ['Model Ratings', true]]);
  assert.deepEqual(h.hub.workspaces.map((w) => w.key), [KEY.bb, KEY.mr]);
  assert.equal(h.m.spaceByKey(KEY.mr).name, 'Model Ratings');
});

test('不认识的工作空间键：先画出来，同时重拉一次总览，同一个键不重复拉；推送带了 wsInfo 的不用拉', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ workspaces: [BB] }) });
  t.after(h.dispose);
  await connect(h);
  tick(1500);
  const r = run('codex', 'a1', { ws: 'D:/Notes/new', cwd: 'D:\\Notes\\New', title: '在新目录里' });
  h.emit({ type: 'collab.runs', rev: 5, runs: [r], recent: [] });
  assert.equal(h.view().spaces.at(-1).name, 'New', '按 cwd 的末段起名');
  await h.settle();
  assert.equal(gets(h), 2);
  tick(1500);
  h.emit({ type: 'collab.runs', rev: 6, runs: [{ ...r, step: step('tool', '运行：ls') }], recent: [] });
  await h.settle();
  assert.equal(gets(h), 2, '总览没把它补进来也不反复拉');
  const r2 = run('agy', 'a2', { ws: 'D:/Notes/other', cwd: 'D:\\Notes\\Other' });
  h.emit({ type: 'collab.runs', rev: 7, runs: [r, r2], recent: [], wsInfo: [{ key: 'D:/Notes/other', path: 'D:\\Notes\\Other', name: '另一个项目', temp: false }] });
  await h.settle();
  assert.equal(h.view().spaces.at(-1).name, '另一个项目');
  assert.equal(gets(h), 2);
});

test('新行等一等：协作空间里的新会话等工作组那份推送；450ms 没等到就当散会话放出来', async (t) => {
  const tick = clock(t);
  const p = run('claude', 'p1', { ws: KEY.bb }), m1 = run('codex', 'm1', { ws: KEY.bb }), m2 = run('agy', 'm2', { ws: KEY.bb });
  const g = (members) => group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '上线' });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], runs: [p], groups: [g([])] }) });
  t.after(h.dispose);
  await connect(h);
  h.emit({ type: 'collab.runs', rev: 2, runs: [p, m1], recent: [] });
  assert.equal(h.view().sess[m1.ref], undefined, '先扣着');
  tick(200);
  h.emit({ type: 'collab.groups', rev: 2, groups: [g([member('codex', 'm1', { live: 'working' })])] });
  assert.equal(h.view().sess[m1.ref].role, 'member');
  await h.settle();
  assert.deepEqual(h.fx, [{ type: 'spawn', sid: m1.ref, from: 'row:' + p.ref, delay: 0 }], '直接从规划者那一行飞出来，没有先当散会话闪一下');
  // 工作组那份一直没来
  h.emit({ type: 'collab.runs', rev: 3, runs: [p, m1, m2], recent: [] });
  tick(449);
  assert.equal(h.view().sess[m2.ref], undefined);
  tick(1);
  assert.equal(h.view().sess[m2.ref].role, null);
  // 服务端同一拍带了工作组：不等
  const m3 = run('dimensio', 'm3', { ws: KEY.bb });
  const members = [member('codex', 'm1', { live: 'working' }), member('agy', 'm2', { live: 'working' }), member('dimensio', 'm3', { live: 'working' })];
  h.emit({ type: 'collab.runs', rev: 4, runs: [p, m1, m2, m3], recent: [], groups: [g(members)], groupsRev: 3, wsInfo: [] });
  assert.equal(h.view().sess[m3.ref].role, 'member');
});

test('动效：主页不在眼前时不发，回来也不补演；重连后的第一份不发', async (t) => {
  clock(t);
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR] }) });
  t.after(h.dispose);
  await connect(h);
  const a = run('codex', 'a1', { ws: KEY.mr });
  h.emit({ type: 'collab.runs', rev: 2, runs: [a], recent: [] });
  await h.settle();
  assert.deepEqual(h.fx, [{ type: 'spawn', sid: a.ref, from: 'dock:codex', delay: 0 }]);
  h.fx.length = 0;
  h.state.ui.screen = 'claude';
  await h.settle();
  h.emit({ type: 'collab.runs', rev: 3, runs: [a, run('agy', 'a2', { ws: KEY.mr })], recent: [] });
  await h.settle();
  h.state.ui.screen = 'home';
  await h.settle();
  assert.deepEqual(h.fx, []);
  assert.ok(h.view().sess[ref('agy', 'a2')], '数据照常在算');
  // 设置盖着主页时也不发
  h.state.ui.settingsOpen = true;
  h.emit({ type: 'collab.runs', rev: 4, runs: [a], recent: [recent('agy', 'a2', { ws: KEY.mr })] });
  await h.settle();
  assert.deepEqual(h.fx, []);
  h.state.ui.settingsOpen = false;
  // 断线重连：hello 之后的第一份总览只落定
  h.api.ctl.overview = overview({ rev: 9, workspaces: [BB, MR], runs: [a, run('claude', 'a3', { ws: KEY.mr })] });
  t.mock.timers.tick(1500);
  await connect(h);
  assert.ok(h.view().sess[ref('claude', 'a3')]);
  assert.deepEqual(h.fx, []);
  h.emit({ type: 'collab.runs', rev: 10, runs: [a], recent: [recent('claude', 'a3', { ws: KEY.mr })] });
  await h.settle();
  assert.deepEqual(h.fx, [{ type: 'knock', sid: ref('claude', 'a3') }], '之后的变化照常发');
});

test('已读：打开会话时排队，回到主页约 260ms 才发；本地先生效，这一行立刻离开', async (t) => {
  const tick = clock(t);
  const done = recent('agy', 'a1', { ws: KEY.mr, title: '润色邮件', at: T0 - 5000 });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], recent: [done] }) });
  t.after(h.dispose);
  await connect(h);
  assert.equal(h.view().sess[done.ref].st, 'done');
  h.state.ui.screen = 'agy';
  await h.settle();
  h.m.noteViewed(done.ref);
  tick(5000);
  await h.settle();
  assert.equal(seenPosts(h).length, 0, '人还在分页里：不发');
  assert.equal(h.view().sess[done.ref].st, 'done');
  h.state.ui.morphing = 'close';
  h.state.ui.screen = 'home';
  await h.settle();
  tick(1000);
  assert.equal(seenPosts(h).length, 0, '收回的转场还在演：不算回到主页');
  h.state.ui.morphing = '';
  await h.settle();
  tick(259);
  assert.equal(seenPosts(h).length, 0);
  tick(1);
  assert.deepEqual(seenPosts(h).map((c) => c.body), [{ refs: [{ ref: done.ref, at: T0 - 5000 }] }]);
  assert.equal(h.view().sess[done.ref], undefined, '请求还没回来，这一行已经离开');
  // 请求在路上时到了一份还没算上已读的推送：不把这一行画回来
  h.emit({ type: 'collab.runs', rev: 2, runs: [], recent: [done] });
  assert.equal(h.view().sess[done.ref], undefined);
  await h.settle();
  // 服务端确认之后，同一会话又出了新结局：照常是未读
  const again = { ...done, at: T0 + 60_000, text: '第二轮' };
  h.emit({ type: 'collab.runs', rev: 3, runs: [], recent: [again] });
  assert.equal(h.view().sess[done.ref].st, 'done');
});

test('已读：10 秒内没回主页也发（别的设备要同步）；看过规划者 = 整组一起标', async (t) => {
  const tick = clock(t);
  const members = [member('codex', 'm1', { reported: true }), member('agy', 'm2', { reported: true })];
  const o = overview({
    rev: 1, workspaces: [BB],
    recent: [recent('claude', 'p1', { ws: KEY.bb, at: T0 - 1000 }), recent('codex', 'm1', { ws: KEY.bb, at: T0 - 2000 }), recent('agy', 'm2', { ws: KEY.bb, at: T0 - 3000, unread: false })],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '上线' })],
  });
  const h = await loadHub({ overview: o, ui: { screen: 'claude' } });
  t.after(h.dispose);
  await connect(h);
  assert.equal(h.view().sess[ref('claude', 'p1')].st, 'done');
  h.notices.seen('p1000000-0000-4000-8000-000000000000', 'claude');     // 通知那边说：这条会话被看到了
  tick(9999);
  assert.equal(seenPosts(h).length, 0);
  tick(1);
  assert.deepEqual(seenPosts(h)[0].body.refs, [{ ref: ref('claude', 'p1'), at: T0 - 1000 }, { ref: ref('codex', 'm1'), at: T0 - 2000 }]);
  assert.equal(h.view().sess[ref('claude', 'p1')].st, 'seen', '蓝色熄掉；整组等服务端的下一份推送再离开');
  await h.settle();
  // 别家的同号会话不受影响：agent 对不上不标
  h.notices.seen('p1000000-0000-4000-8000-000000000000', 'codex');
  tick(10_000);
  assert.equal(seenPosts(h).length, 1);
});

test('已读：人正看着的会话出了结局 = 已经看过；发不出去就排回去重试', async (t) => {
  const tick = clock(t);
  const live = run('codex', 'a1', { ws: KEY.mr, title: '审查' });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], runs: [live] }), ui: { screen: 'chatgpt' } });
  t.after(h.dispose);
  h.notices.ctl.watching = (sid, kind, agent) => agent === 'codex' && sid === live.sessionId && kind === 'done';
  await connect(h);
  h.api.ctl.failPost = 500;
  h.emit({ type: 'collab.runs', rev: 2, runs: [], recent: [recent('codex', 'a1', { ws: KEY.mr, at: T0 + 10 })] });
  assert.equal(h.view().sess[live.ref].st, 'done');
  tick(10_000);
  assert.equal(seenPosts(h).length, 1);
  assert.equal(h.view().sess[live.ref], undefined);
  await h.settle();
  h.api.ctl.failPost = 0;
  tick(10_000);
  assert.equal(seenPosts(h).length, 2, '上一次没发出去：10 秒后再发');
  await h.settle();
  tick(30_000);
  assert.equal(seenPosts(h).length, 2);
});

test('markSeen 直接标（菜单里的「标为已读」）；折叠；首帧先画上次记下的协作空间名字', async (t) => {
  clock(t);
  const done = recent('agy', 'a1', { ws: KEY.mr, at: T0 - 100 });
  const h = await loadHub({
    overview: overview({ rev: 1, workspaces: [BB, MR], recent: [done], runs: [run('claude', 'p1', { ws: KEY.bb })], groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [], { goal: '上线' })] }),
    lastKnown: { 'collab.spaces': [{ key: KEY.bb, name: 'bridge build', at: 5 }] },
  });
  t.after(h.dispose);
  assert.deepEqual(h.view().spaces.map((s) => [s.name, s.collab, s.live]), [['bridge build', true, false]], '总线还没连上：名字先浮着');
  await connect(h);
  assert.equal(await h.m.markSeen([{ ref: done.ref, at: done.at }]), true);
  assert.equal(h.view().sess[done.ref], undefined);
  assert.equal(seenPosts(h).length, 1);
  assert.equal(h.view().spaces[0].open, true);
  h.m.toggleSpace(KEY.bb);
  assert.equal(h.view().spaces[0].open, false);
  h.m.toggleSpace(KEY.bb);
  assert.equal(h.view().spaces[0].open, true);
  h.m.toggleGroup('grp_00000001');
  assert.equal(h.view().groups.grp_00000001.open, false);
  assert.deepEqual(h.lastKnown.get('collab.spaces').map((x) => [x.key, x.name]), [[KEY.bb, 'bridge build']], '只记协作空间的名字，在跑的行不缓存');
  assert.equal(h.m.spaceOfDir('D:\\Notes\\bridge build\\web\\src').key, KEY.bb);
  assert.equal(h.m.spaceOfDir('D:/Notes/Model Ratings'), null, '没开协作的不算');
  assert.equal(h.m.spaceOfDir(''), null);
});

test('换了人：上一个人的在跑表收掉，还登录着就按新身份重拉', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB], runs: [run('claude', 'a1', { ws: KEY.bb })] }), me: { kind: 'user', user: 'alice' } });
  t.after(h.dispose);
  await connect(h);
  assert.equal(h.view().count, 1);
  tick(1500);
  h.api.ctl.overview = overview({ rev: 1, workspaces: [MR] });
  h.state.me.user = 'bob';
  await h.settle();
  assert.equal(gets(h), 2);
  assert.deepEqual(h.view().spaces, []);
  assert.equal(h.view().count, 0);
  h.state.me.kind = 'none';
  await h.settle();
  assert.equal(h.hub.v, 0);
  assert.equal(gets(h), 2);
});

test('时长的表：主页可见且有行时每 20 秒走一格', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], runs: [run('codex', 'a1', { ws: KEY.mr })] }) });
  t.after(h.dispose);
  await connect(h);
  const n0 = h.hub.now;
  tick(20_000);
  assert.equal(h.hub.now, n0 + 20_000);
  h.state.ui.screen = 'claude';
  await h.settle();
  tick(60_000);
  assert.equal(h.hub.now, n0 + 20_000, '主页不在眼前：表停着');
});

// —— 以下是按代码审查补的（竞态的几条：假时钟 + 挂起的桩请求，先后写在每一步上）——

test('首份总览连着失败：重试三次后不干等，拿推送自带的数据先画；之后推送来了才再试、间隔逐次拉长；接口恢复后自己补上', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ rev: 50, workspaces: [BB, MR] }) });
  t.after(h.dispose);
  h.api.ctl.fail = 500;
  const a = run('codex', 'a1', { ws: KEY.mr, title: '更新评分表', startedAt: T0 - 60_000 });
  const info = [{ key: KEY.mr, path: 'D:\\Notes\\Model Ratings', name: 'Model Ratings', temp: false }];
  const push = (rev, runs) => h.emit({ type: 'collab.runs', rev, runs, recent: [], wsInfo: info });
  await connect(h);                                   // ① hello → 第 1 次总览，失败
  assert.equal(gets(h), 1);
  push(60, [a]);                                      // ② 还在快速重试：推送先收着，不画
  await h.settle();
  assert.equal(h.view().count, 0);
  for (let i = 0; i < 3; i++) { tick(3000); await h.settle(); }   // ③ 隔 3 秒重试三次，都失败
  assert.equal(gets(h), 4);
  // ④ 重试用尽：拿刚才收着的推送画出来（首份只落定，不发动效）
  assert.deepEqual(Object.keys(h.view().sess), [a.ref]);
  assert.equal(h.view().spaces.find((s) => s.id === KEY.mr).name, 'Model Ratings', '工作空间的名字用推送随带的');
  assert.deepEqual(h.fx, []);
  assert.equal(h.hub.ready, false, '总览还是没拿到');
  tick(60_000); await h.settle();
  assert.equal(gets(h), 4, '没有推送就不再试：不成轮询');
  // ⑤ 推送照来：照常画、照常发动效；离上次失败够久（15 秒）才再试一次总览
  const b = run('agy', 'b1', { ws: KEY.mr, title: '新开的', startedAt: T0 });
  push(61, [a, b]);
  await h.settle();
  assert.ok(h.view().sess[b.ref]);
  assert.deepEqual(h.fx.map((f) => [f.type, f.sid]), [['spawn', b.ref]]);
  assert.equal(gets(h), 5, '第 5 次（还是失败）');
  push(62, [a, b]); await h.settle();
  tick(20_000); push(63, [a, b]); await h.settle();
  assert.equal(gets(h), 5, '这一回要隔 30 秒：20 秒时不试');
  tick(10_000); push(64, [a, b]); await h.settle();
  assert.equal(gets(h), 6);
  // ⑥ 接口恢复：下一次到点的推送带出一次成功的总览，补上完整的工作空间表
  h.api.ctl.fail = 0;
  h.api.ctl.overview = overview({ rev: 64, workspaces: [BB, MR], runs: [a, b] });
  tick(60_000); push(65, [a, b]); await h.settle();
  assert.equal(gets(h), 7);
  assert.equal(h.hub.ready, true);
  assert.deepEqual(h.view().spaces.map((s) => s.name), ['Model Ratings', 'bridge build'], '协作空间的名字也有了（先出现的排前面，不挪）');
  tick(600_000); push(66, [a, b]); await h.settle();
  assert.equal(gets(h), 7, '拿到之后不再为它重拉');
});

test('每次 hello 把连败计数清零：重连后重新给三次快速重试', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB] }) });
  t.after(h.dispose);
  h.api.ctl.fail = 500;
  await connect(h);
  for (let i = 0; i < 5; i++) { tick(3000); await h.settle(); }
  assert.equal(gets(h), 4, '第一段：1 + 3 次');
  await connect(h);
  assert.equal(gets(h), 5);
  tick(3000); await h.settle();
  assert.equal(gets(h), 6, '重连后又有快速重试');
  h.api.ctl.fail = 0;
  tick(3000); await h.settle();
  assert.equal(gets(h), 7);
  assert.equal(h.hub.ready, true);
  tick(30_000); await h.settle();
  assert.equal(gets(h), 7);
});

test('连败后拿推送先画：老服务端的两条推送照样「新行等一等」，首份不等也不发动效', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ lastKnown: { 'collab.spaces': [{ key: KEY.bb, name: 'bridge build', at: 1 }] } });
  t.after(h.dispose);
  h.api.ctl.fail = 502;
  await connect(h);
  for (let i = 0; i < 3; i++) { tick(3000); await h.settle(); }
  const p = run('claude', 'p1', { ws: KEY.bb }), m1 = run('codex', 'm1', { ws: KEY.bb });
  const g = (members) => group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '上线' });
  h.emit({ type: 'collab.runs', rev: 2, runs: [p], recent: [] });          // 首份：一次落定
  await h.settle();
  assert.ok(h.view().sess[p.ref], '冷启动记下的协作空间名字够它落位');
  assert.deepEqual(h.fx, []);
  h.emit({ type: 'collab.groups', rev: 2, groups: [g([])] });
  h.emit({ type: 'collab.runs', rev: 3, runs: [p, m1], recent: [] });      // 之后的新行：等工作组那份
  assert.equal(h.view().sess[m1.ref], undefined);
  tick(200);
  h.emit({ type: 'collab.groups', rev: 3, groups: [g([member('codex', 'm1', { live: 'working' })])] });
  await h.settle();
  assert.equal(h.view().sess[m1.ref].role, 'member');
  assert.deepEqual(h.fx.filter((f) => f.sid === m1.ref), [{ type: 'spawn', sid: m1.ref, from: 'row:' + p.ref, delay: 0 }]);
});

test('initCollab 晚于 hello：订阅之后向总线补认一次，功能照常出现', async (t) => {
  clock(t);
  const h = await loadHub({ init: false, overview: overview({ rev: 1, workspaces: [BB] }) });
  t.after(h.dispose);
  h.emit({ type: 'hello', collabV: 4 });              // ① hello 先到（这时还没人订阅）
  await h.settle();
  assert.equal(h.hub.v, 0);
  assert.equal(gets(h), 0);
  h.m.initCollab();                                   // ② 之后才起
  await h.settle();
  assert.equal(h.hub.v, 4);
  assert.equal(gets(h), 1);
  assert.deepEqual(h.view().spaces.map((s) => s.name), ['bridge build']);
  // 老服务端的 hello（不带 collabV）补认到也不启用
  const old = await loadHub({ init: false });
  t.after(old.dispose);
  old.emit({ type: 'hello' });
  old.m.initCollab();
  await old.settle();
  assert.equal(old.hub.v, 0);
  assert.equal(gets(old), 0);
  // 还没连上（没有 hello）就起：等 hello
  const early = await loadHub({ init: false });
  t.after(early.dispose);
  early.m.initCollab();
  await early.settle();
  assert.equal(early.hub.v, 0);
});

test('在 $effect 里调 initCollab、hello 已经先到：补认不让那个 effect 自己重跑（日志是 run，不是 run,cleanup,run）', async (t) => {
  clock(t);
  const h = await loadHub({ init: false, overview: overview({ rev: 1, workspaces: [BB] }) });
  t.after(h.dispose);
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  const app = await h.runes('app-effect.svelte.js', `import { flushSync } from 'svelte';
import { initCollab } from './collab/hub.svelte.js';
export const log = [];
export function start() {
  const stop = $effect.root(() => { $effect(() => { log.push('run'); initCollab(); return () => log.push('cleanup'); }); });
  flushSync();
  return stop;
}`);
  const stop = app.start();
  t.after(stop);
  await h.settle();
  assert.deepEqual(app.log, ['run']);
  assert.equal(h.hub.v, 4, '补认照样生效');
  assert.equal(gets(h), 1);
});

test('重连时上一份总览还在路上：它回来不作数、也不放开动效；这次 hello 之后发起的那一份才算「重连后第一份」', async (t) => {
  const tick = clock(t);
  const a = run('codex', 'a1', { ws: KEY.mr }), b = run('agy', 'b1', { ws: KEY.mr }), c = run('claude', 'c1', { ws: KEY.mr });
  const h = await loadHub({ overview: overview({ rev: 10, workspaces: [BB, MR], runs: [a] }) });
  t.after(h.dispose);
  await connect(h);                                   // ① 第一段：正常落定
  assert.deepEqual(Object.keys(h.view().sess), [a.ref]);
  tick(5000);
  h.api.ctl.hold = true;
  h.emit({ type: 'collab.space', path: KEY.mr, on: true });   // ② 发起一次重拉（第 2 个请求），挂着
  await h.settle();
  assert.equal(h.api.ctl.held.length, 1);
  h.api.ctl.overview = overview({ rev: 3, workspaces: [BB, MR], runs: [a, b, c] });   // 断线期间多了两条会话
  h.emit({ type: 'hello', collabV: 4 });              // ③ 重连：新的一段。总览要重拉，但上一个还在路上，先排着
  await h.settle();
  assert.equal(gets(h), 2);
  h.api.ctl.held.shift().resolve();                   // ④ 旧的那份回来了（内容是断线前的：只有 a）
  await h.settle();
  assert.deepEqual(Object.keys(h.view().sess), [a.ref], '不落进来');
  assert.equal(gets(h), 3, '排着的那一次这才发出去（不受「两次之间隔 1 秒」拖着）');
  assert.deepEqual(h.fx, []);
  h.api.ctl.held.shift().resolve();                   // ⑤ 这一段自己的那份：只落定
  await h.settle();
  assert.deepEqual(Object.keys(h.view().sess).sort(), [a.ref, b.ref, c.ref].sort());
  assert.deepEqual(h.fx, [], '重连后的第一份不补演飞滴');
  h.api.ctl.hold = false;
  h.emit({ type: 'collab.runs', rev: 4, runs: [a, b, c, run('dimensio', 'd1', { ws: KEY.mr })], recent: [] });   // ⑥ 之后的变化照常发
  await h.settle();
  assert.deepEqual(h.fx.map((f) => f.sid), [ref('dimensio', 'd1')]);
});

test('重连时在途的旧总览失败了：不占这一段的重试次数，也不替这一段排重试', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB] }) });
  t.after(h.dispose);
  h.api.ctl.hold = true;
  h.emit({ type: 'hello', collabV: 4 });              // ① 第 1 个请求挂着
  await h.settle();
  h.emit({ type: 'hello', collabV: 4 });              // ② 重连
  h.api.ctl.held.shift().reject(500);                 // ③ 旧的失败
  await h.settle();
  assert.equal(gets(h), 2, '这一段的那一份照常发出');
  tick(10_000); await h.settle();
  assert.equal(gets(h), 2, '旧的失败没有另排重试');
  h.api.ctl.held.shift().resolve();
  await h.settle();
  assert.equal(h.hub.ready, true);
});

test('已读发不出去：每条各记各的次数（连着 4 次），不丢；回主页时重新排队，接口恢复后补发', async (t) => {
  const tick = clock(t);
  const d1 = recent('agy', 'a1', { ws: KEY.mr, at: T0 - 5000 }), d2 = recent('codex', 'b1', { ws: KEY.mr, at: T0 - 4000 });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], recent: [d2, d1] }) });
  t.after(h.dispose);
  await connect(h);
  h.api.ctl.failPost = 500;
  h.m.markSeen([{ ref: d1.ref, at: d1.at }]);         // ① 第一条：发 1 次 + 隔 10 秒重发 3 次，都失败
  await h.settle();
  for (let i = 0; i < 6; i++) { tick(10_000); await h.settle(); }
  assert.equal(seenPosts(h).length, 4);
  assert.equal(h.view().sess[d1.ref], undefined, '本机照旧按已读画');
  h.m.markSeen([{ ref: d2.ref, at: d2.at }]);         // ② 第二条：同样有完整的一轮（不因为上一条失败过就只试一次）
  await h.settle();
  for (let i = 0; i < 6; i++) { tick(10_000); await h.settle(); }
  assert.deepEqual(seenPosts(h).slice(4).map((c) => c.body.refs.map((r) => r.ref)), [[d2.ref], [d2.ref], [d2.ref], [d2.ref]]);
  // ③ 这期间到的推送（服务端仍说未读）不把这两行画回来
  h.emit({ type: 'collab.runs', rev: 2, runs: [], recent: [d2, d1] });
  assert.equal(h.view().count, 0);
  // ④ 接口恢复；人去了分页再回主页：两条重新排队，约 260ms 后一起补发
  h.api.ctl.failPost = 0;
  h.state.ui.screen = 'claude'; await h.settle();
  tick(60_000); await h.settle();
  assert.equal(seenPosts(h).length, 8, '人不在主页、也没有新的触发：先放着');
  h.state.ui.screen = 'home'; await h.settle();
  tick(260); await h.settle();
  assert.equal(seenPosts(h).length, 9);
  assert.deepEqual(seenPosts(h)[8].body.refs.map((r) => r.ref).sort(), [d1.ref, d2.ref].sort());
  // ⑤ 发成了：再回主页不重复发
  h.state.ui.screen = 'claude'; await h.settle();
  h.state.ui.screen = 'home'; await h.settle();
  tick(20_000); await h.settle();
  assert.equal(seenPosts(h).length, 9);
});

test('已读发不出去：重连（hello）时也重新排队；服务端在推送里确认了的不再发', async (t) => {
  const tick = clock(t);
  const d1 = recent('agy', 'a1', { ws: KEY.mr, at: T0 - 5000 }), d2 = recent('codex', 'b1', { ws: KEY.mr, at: T0 - 4000 });
  const o = overview({ rev: 1, workspaces: [BB, MR], recent: [d2, d1] });
  const h = await loadHub({ overview: o, ui: { screen: 'claude' } });
  t.after(h.dispose);
  await connect(h);
  h.api.ctl.failPost = 500;
  h.m.markSeen([{ ref: d1.ref, at: d1.at }, { ref: d2.ref, at: d2.at }]);
  await h.settle();
  for (let i = 0; i < 6; i++) { tick(10_000); await h.settle(); }
  assert.equal(seenPosts(h).length, 4);
  // 断线期间别的设备把 d2 看过了：重连后的总览里它已经不是未读
  h.api.ctl.failPost = 0;
  h.api.ctl.overview = overview({ rev: 2, workspaces: [BB, MR], recent: [{ ...d2, unread: false }, d1] });
  await connect(h);                                   // 重连：没确认的重新排队（人不在主页 → 10 秒后发）
  tick(9999); await h.settle();
  assert.equal(seenPosts(h).length, 4);
  tick(1); await h.settle();
  assert.deepEqual(seenPosts(h).slice(4).map((c) => c.body.refs.map((r) => r.ref)), [[d1.ref]], '只补发还没确认的那一条');
  // 服务端确认（推送里 unread 变假）之后，本机的记录清掉；同一会话再出新结局照常是未读
  h.emit({ type: 'collab.runs', rev: 3, runs: [], recent: [{ ...d2, unread: false }, { ...d1, unread: false }] });
  await connect(h);
  tick(20_000); await h.settle();
  assert.equal(seenPosts(h).length, 5);
});

test('已读被服务端明确拒收（401 / 403 / 404）：不反复发', async (t) => {
  const tick = clock(t);
  const d1 = recent('agy', 'a1', { ws: KEY.mr, at: T0 - 5000 });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], recent: [d1] }) });
  t.after(h.dispose);
  await connect(h);
  h.api.ctl.failPost = 403;
  assert.equal(await h.m.markSeen([{ ref: d1.ref, at: d1.at }]), false);
  for (let i = 0; i < 4; i++) { tick(10_000); await h.settle(); }
  h.state.ui.screen = 'claude'; await h.settle();
  h.state.ui.screen = 'home'; await h.settle();
  tick(20_000); await h.settle();
  assert.equal(seenPosts(h).length, 1);
});

test('时长的表起步时先对一次：空闲很久后冒出来的行，时长从第一眼就是对的', async (t) => {
  const tick = clock(t);
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR] }) });
  t.after(h.dispose);
  await connect(h);
  const n0 = h.hub.now;
  tick(3_600_000);                                    // 一小时没有任何会话：表停着
  assert.equal(h.hub.now, n0);
  h.emit({ type: 'collab.runs', rev: 2, runs: [run('codex', 'a1', { ws: KEY.mr, startedAt: T0 + 3_300_000 })], recent: [] });
  assert.equal(h.hub.now, T0 + 3_600_000, '有行了：表起步的同时对到现在（这一行显示 5 分钟，不是「刚刚」）');
  // 离开主页再回来：同样先对一次
  h.state.ui.screen = 'claude'; await h.settle();
  tick(600_000);
  h.state.ui.screen = 'home'; await h.settle();
  tick(0); await h.settle();
  assert.equal(h.hub.now, T0 + 4_200_000);
});

test('「这条会话被看到了」带着是哪一家：两家撞了同一个会话 id 时只标那一家的；没说是哪一家又撞了 id 就不猜', async (t) => {
  const tick = clock(t);
  const a = recent('agy', 'z1', { ws: KEY.mr, at: T0 - 3000 }), c = recent('codex', 'z1', { ws: KEY.mr, at: T0 - 2000 }), d = recent('dimensio', 'y1', { ws: KEY.mr, at: T0 - 1000 });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], recent: [d, c, a] }), ui: { screen: 'agy' } });
  t.after(h.dispose);
  await connect(h);
  assert.equal(a.sessionId, c.sessionId);
  h.notices.seen(a.sessionId, '');                    // 没说是哪一家，而两家都有这个 id：不标
  tick(10_000); await h.settle();
  assert.equal(seenPosts(h).length, 0);
  h.notices.seen(a.sessionId, 'agy');                 // Antigravity 页说的：只标 Antigravity 的那条
  tick(10_000); await h.settle();
  assert.deepEqual(seenPosts(h).map((p) => p.body.refs.map((r) => r.ref)), [[a.ref]]);
  assert.equal(h.view().sess[c.ref].st, 'done', 'Codex 的那条还是未读');
  h.notices.seen(d.sessionId, '');                    // 没说是哪一家，但只有一家有这个 id：照旧算数
  tick(10_000); await h.settle();
  assert.deepEqual(seenPosts(h).slice(1).map((p) => p.body.refs.map((r) => r.ref)), [[d.ref]]);
  h.notices.seen(c.sessionId, 'claude');              // 家对不上：不标
  tick(10_000); await h.settle();
  assert.equal(seenPosts(h).length, 2);
});

test('opening()：哪一行正在打开（open.js 置 / 清），形状固定', async (t) => {
  clock(t);
  const h = await loadHub();
  t.after(h.dispose);
  assert.equal(h.m.opening(), null);
  h.m.setOpening({ agent: 'agy', sessionId: 'a-1', sid: 'agy:a-1', extra: 1 });
  assert.deepEqual(h.m.opening(), { agent: 'agy', sessionId: 'a-1', sid: 'agy:a-1' });
  h.m.setOpening({ agent: 'codex' });
  assert.deepEqual(h.m.opening(), { agent: 'codex', sessionId: '', sid: '' }, '刚开、还没拿到 id，也不是从通览的行来的');
  h.m.setOpening(null);
  assert.equal(h.m.opening(), null);
});

test('成员从在跑表里消失、组还说它在干活：不空转重算（16 秒内视图只重算个位数次）', async (t) => {
  const tick = clock(t);
  const g = () => [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { title: '审查', live: 'working' })])];
  const r = (text) => run('codex', 'm1', { ws: KEY.bb, step: step('tool', text) });
  const h = await loadHub({ overview: overview({ rev: 1, workspaces: [BB, MR], runs: [r('运行：npm test')], groups: g() }) });
  t.after(h.dispose);
  await connect(h);
  tick(1000);
  h.emit({ type: 'collab.runs', rev: 2, runs: [r('运行：git status')], recent: [], groups: g(), groupsRev: 2, wsInfo: [] });   // 最短停留里换活动：排队
  tick(500);
  h.emit({ type: 'collab.runs', rev: 3, runs: [], recent: [], groups: g(), groupsRev: 3, wsInfo: [] });   // 从在跑表里消失，组还说在干活
  let n = 0, v = h.view();
  for (let i = 0; i < 1000; i++) { tick(16); if (h.view() !== v) { n++; v = h.view(); } }
  assert.ok(n < 10, `重算了 ${n} 次`);
  assert.equal(h.view().sess[ref('codex', 'm1')].st, 'run');
  assert.equal(h.view().sess[ref('codex', 'm1')].step.t, 'git status');
});
