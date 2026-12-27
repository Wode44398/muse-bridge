// node --test web/src/lib/collab/groupActs.state.test.js
// 全组暂停 / 继续、入组 / 退组（lib/collab/groupActs.svelte.js）：跑真的 store（hub + 页内视图），接口与提示条换成桩（collab-qa/harness.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { KEY, T0, sid, ref, run, member, group, overview, collabWs } from '../../../scripts/collab-qa/make.mjs';

const BB = collabWs(KEY.bb, 'bridge build');
const WS = KEY.bb + '/sub';
const g1 = (o = {}) => ({ ...group('grp_a', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { live: 'working', title: '审查' })], { goal: '修登录页' }), spaceKey: KEY.bb, ...o });
const g2 = () => ({ ...group('grp_b', KEY.bb, { agent: 'claude', id: 'p2' }, [member('codex', 'm2', { reported: true })], { goal: '另一个目标' }), spaceKey: KEY.bb, active: false });
const stoppedG = () => g1({ paused: true, pausedAt: T0, members: [member('codex', 'm1', { title: '审查', call: { state: 'stopped', endedAt: T0 + 5, result: '' } })] });

async function boot(t, { v = 5, timers = true } = {}) {
  if (timers) t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
  const h = await loadHub({ pages: true, overview: overview({ workspaces: [BB], runs: [run('codex', 'm1', { ws: KEY.bb })], groups: [g1({ ws: WS })] }) });
  t.after(h.dispose);
  h.api.ctl.groups = [g1(), g2()];
  h.emit({ type: 'hello', collabV: v });
  await h.settle();
  h.pages.usePages();
  t.mock.timers.tick(0); await h.settle();
  return h;
}
const posts = (h) => h.api.calls.filter((c) => c.method === 'POST' && /group/.test(c.path)).map((c) => [c.path.replace('/api/collab/group/', ''), c.body]);
const items = (h, s, o) => h.acts.groupMenuItems('codex', { folder: { path: BB.path }, ...s }, o);

test('暂停：请求在路上时按钮置灰、不重复发；回来不等推送就换成「继续」；没停下的报名字', async (t) => {
  const h = await boot(t);
  const ctl = () => h.acts.groupCtl(h.pages.pageView(), h.pages.pageView().groups.grp_a);
  assert.deepEqual([ctl().act, ctl().busy], ['pause', false]);
  let answer;
  h.api.ctl.post = () => new Promise((r) => { answer = r; });
  const p = ctl().run();
  assert.equal(ctl().busy, true);
  assert.equal(await ctl().run(), false);
  // 服务端先记下暂停、推送先到：这时还在停，不能点「继续」
  h.emit({ type: 'collab.groups', rev: 9, groups: [stoppedG()] });
  assert.deepEqual([ctl().act, ctl().busy], ['pause', true]);
  answer({ ok: true, group: stoppedG(), members: [{ ref: ref('codex', 'm1'), title: '审查', stopped: false, reason: '没有答复' }] });
  await p; await h.settle();
  assert.deepEqual(posts(h), [['pause', { group: 'grp_a' }]]);
  assert.deepEqual([ctl().act, ctl().busy], ['resume', false]);
  assert.deepEqual(h.toasts, [['审查 未停止', 'err']]);
  // 恢复的返回不带标题：从视图里取，不显示 id 的前几位
  h.api.ctl.post = () => ({ ok: true, group: g1(), members: [{ ref: ref('codex', 'm1'), name: 'm1000000', ok: false }] });
  await h.acts.actOnGroup('grp_a', 'resume');
  assert.equal(h.toasts[1][0], '审查 未恢复');
});

test('退出之后不等会话列表重取就能再加入（列表自带的标记还说它在组里）', async (t) => {
  const h = await boot(t);
  const j = member('codex', 'j1', { via: 'joined', title: '引擎' });
  const withJ = () => g1({ members: [...g1().members, j] });
  h.pages.seedSource('codex', () => [{ id: sid('j1'), collab: { gid: 'grp_a', role: 'member' } }]);
  h.api.ctl.groups = [withJ()];
  h.emit({ type: 'collab.groups', rev: 9, groups: [withJ()] }); t.mock.timers.tick(700); await h.settle();
  const it = () => items(h, { id: sid('j1') });
  assert.deepEqual(it().map((x) => [x.label, !!x.moves]), [['暂停全组', false], ['退出工作组', true]]);
  h.api.ctl.groups = [g1()];
  h.api.ctl.post = () => ({ ok: true, group: g1() });
  assert.equal(await it()[1].run(), true);
  t.mock.timers.tick(700); await h.settle();
  assert.equal(h.pages.inGroup('codex', sid('j1')), true, '侧栏的摆法照旧认标记');
  assert.deepEqual(it().map((x) => [x.label, x.moves]), [['加入「修登录页」', true]]);
});

test('接口回的组视图不改它所在的工作空间；不活动的组在完整列表里换', async (t) => {
  const h = await boot(t);
  h.api.ctl.post = (path, body) => ({ ok: true, members: [], group: body.group === 'grp_a' ? stoppedG() : { ...g2(), paused: true, pausedAt: T0 } });
  await h.acts.actOnGroup('grp_a', 'pause');
  assert.deepEqual([h.hub.groups[0].ws, h.hub.groups[0].paused], [WS, true]);
  await h.acts.actOnGroup('grp_b', 'pause');
  assert.equal(h.pages.pageView().groups.grp_b.paused, true);
  assert.deepEqual(h.toasts, []);
});

test('失败：提示一句，状态不动；服务端不够新时一个入口都不出', async (t) => {
  const h = await boot(t);
  h.api.ctl.failPost = 500;
  assert.equal(await h.acts.actOnGroup('grp_a', 'pause'), false);
  assert.deepEqual([h.toasts, h.acts.groupBusy('grp_a')], [[['暂停工作组失败', 'err']], '']);
  const old = await boot(t, { v: 4, timers: false });
  assert.equal(old.acts.groupCtl(old.pages.pageView(), old.pages.pageView().groups.grp_a), null);
  assert.deepEqual(items(old, { id: sid('x1') }), []);
});

test('会话菜单：只有一个组时直接写它的名字；不止一个先出「加入工作组」、点开再列；加入 / 退出发给对应的组', async (t) => {
  const h = await boot(t);
  let picked = 0;
  assert.deepEqual(items(h, { id: sid('x1') }, { onpick: () => picked++ }).map((x) => [x.label, !!x.stay]), [['加入工作组', true]]);
  items(h, { id: sid('x1') }, { onpick: () => picked++ })[0].run();
  assert.equal(picked, 1);
  const open = items(h, { id: sid('x1') }, { picking: true });
  assert.deepEqual(open.map((x) => x.label), ['加入工作组', '修登录页', '另一个目标']);
  await open[2].run();
  assert.deepEqual(posts(h), [['member', { group: 'grp_b', session: ref('codex', 'x1'), on: true }]]);
  assert.deepEqual(items(h, { id: sid('x1'), parent: true }), []);
  assert.deepEqual(items(h, { id: sid('m1') }).map((x) => x.label), ['暂停全组']);
  h.api.ctl.groups = [g1()];
  h.emit({ type: 'collab.space' }); t.mock.timers.tick(1100); await h.settle(); t.mock.timers.tick(700); await h.settle();
  assert.deepEqual(items(h, { id: sid('x1') }).map((x) => x.label), ['加入「修登录页」']);
});
