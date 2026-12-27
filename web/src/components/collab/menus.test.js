// 主页通览的长按 / 右键菜单（components/collab/menus.js）：每种行与卡头出哪几项、每一项做什么（数据层与对话框换成桩）。
// 视图用 A 包的视图模型现算（lib/collab/viewCore.js），数据用回放台的造数据工具。
import test from 'node:test';
import assert from 'node:assert/strict';
import { rowMenuSpec, spaceMenuSpec, rowMenu, spaceMenu, archiveGroup, turnSpace, blockMenuSpec, blockMenu } from './menus.js';
import { deriveView, seenRefsFor } from '../../lib/collab/viewCore.js';
import { KEY, T0, ws, collabWs, run, recent, member, group, ref } from '../../../scripts/collab-qa/make.mjs';

const BB = collabWs(KEY.bb, 'bridge build');
const MR = ws(KEY.mr, 'Model Ratings');
const TMP = ws(KEY.tmp, '临时对话', { temp: true });

// 一份够全的视图：普通组（规划者已完成未读；Claude / Antigravity / dimensio 三个组员）、严格的组、project 组、空缺组、散会话
function makeView() {
  const g1 = group('grp_a', KEY.bb, { agent: 'claude', id: 61 }, [
    member('claude', 10, { title: '写测试', live: 'working' }),
    member('agy', 11, { title: '录屏分析', live: 'working' }),
    member('dimensio', 12, { title: '批量重命名', live: 'working' }),
  ], { goal: '修登录页' });
  const g2 = group('grp_s', KEY.bb, { agent: 'claude', id: 62 }, [member('codex', 20, { live: 'working' }), member('claude', 21, { live: 'working' })], { goal: '严格的组', strict: true });
  const g3 = { ...group('grp_p', KEY.bb, { agent: 'claude', id: 63 }, [member('claude', 30, { live: 'working' })], { goal: '项目' }), kind: 'project', strict: true };
  const g4 = group('grp_v', KEY.bb, null, [], { goal: '没人管的组' });
  const g5 = group('grp_d', KEY.bb, { agent: 'claude', id: 65 }, [member('claude', 51, { title: '已回报的组员', reported: true })], { goal: '做完的组' });
  const runs = [
    run('claude', 10, { ws: KEY.bb }), run('agy', 11, { ws: KEY.bb }), run('dimensio', 12, { ws: KEY.bb }),
    run('codex', 20, { ws: KEY.bb }), run('claude', 21, { ws: KEY.bb }), run('claude', 30, { ws: KEY.bb }),
    run('codex', 40, { ws: KEY.mr, cwd: MR.path, title: '没开协作的文件夹里的一条' }),
  ];
  const rec = [recent('claude', 65, { ws: KEY.bb, text: '已修复' }), recent('agy', 50, { ws: KEY.bb, title: '散会话', outcome: 'error', text: '失败原因' })];
  return deriveView({ workspaces: [BB, MR, TMP], runs, recent: rec, groups: [g1, g2, g3, g4, g5], now: T0, fold: { spaces: {}, groups: {} } });
}
const V = makeView();
const key = (agent, n) => ref(agent, n);

test('行的菜单项：规划者 / 组员 / 空缺 / 散会话各出哪几项', () => {
  assert.equal(V.sess[key('claude', 65)].st, 'done', '夹具：规划者已完成未读');
  assert.deepEqual(rowMenuSpec(V, key('claude', 65)), ['open', 'read', 'group', 'archive']);
  assert.deepEqual(rowMenuSpec(V, key('claude', 61)), ['open', 'group', 'archive'], '没有未读结局的规划者不出「标为已读」');
  assert.deepEqual(rowMenuSpec(V, key('claude', 51)), ['open', 'promote'], '已回报的组员');
  assert.deepEqual(rowMenuSpec(V, key('claude', 10)), ['open', 'promote']);
  assert.deepEqual(rowMenuSpec(V, key('agy', 11)), ['open', 'promote']);
  assert.deepEqual(rowMenuSpec(V, key('dimensio', 12)), ['open'], 'dimensio 不能接任');
  assert.deepEqual(rowMenuSpec(V, key('codex', 20)), ['open'], '严格的组：别家不能接任');
  assert.deepEqual(rowMenuSpec(V, key('claude', 21)), ['open', 'promote'], '严格的组：Claude 可以');
  assert.deepEqual(rowMenuSpec(V, key('claude', 30)), ['open'], 'project 组不能接任');
  assert.deepEqual(rowMenuSpec(V, 'planner:grp_v'), ['group', 'archive'], '空缺那一行没有会话可开');
  assert.deepEqual(rowMenuSpec(V, key('agy', 50)), ['open', 'read'], '散会话：失败未读');
  assert.deepEqual(rowMenuSpec(V, key('codex', 40)), ['open'], '散会话：运行中');
  assert.deepEqual(rowMenuSpec(V, 'nope'), []);
  assert.deepEqual(rowMenuSpec(null, 'nope'), []);
});

test('卡头的菜单项：协作空间 / 没开协作的 / 临时对话；「协作设置…」有去处才出', () => {
  assert.deepEqual(spaceMenuSpec(V, KEY.bb), ['goal', 'off']);
  assert.deepEqual(spaceMenuSpec(V, KEY.bb, { settings: true }), ['goal', 'settings', 'off']);
  assert.deepEqual(spaceMenuSpec(V, KEY.mr), ['on']);
  const tv = deriveView({ workspaces: [BB, TMP], runs: [run('claude', 60, { ws: KEY.tmp })], now: T0 });
  assert.deepEqual(spaceMenuSpec(tv, KEY.tmp), [], '临时对话没有菜单');
  assert.deepEqual(spaceMenuSpec(V, 'nope'), []);
});

// 桩：记下调用
function fakes({ confirm = true, fail = null } = {}) {
  const log = [];
  const deps = {
    openAgentSession: async (o) => { log.push(['open', o]); return true; },
    markSeen: async (items) => { log.push(['seen', items]); return true; },
    setGroup: async (b) => { log.push(['setGroup', b]); if (fail) throw fail; return { ok: true }; },
    setSpace: async (b) => { log.push(['setSpace', b]); if (fail) throw fail; return { ok: true }; },
    confirm: async (msg, o) => { log.push(['confirm', msg, o]); return confirm; },
    toast: (text, kind) => { log.push(['toast', text, kind]); },
  };
  const host = {
    openGroup: (gid, o) => log.push(['group', gid, o]),
    openGoal: (w) => log.push(['goal', w]),
  };
  return { log, deps, host };
}
const pick = (menu, label) => menu.items.find((it) => it.label === label);

test('行的菜单：打开会话从这一行长出；标为已读标规划者连同成员；工作组详情 / 设为规划者交给宿主', async () => {
  const { log, deps, host } = fakes();
  const hit = { cls: 'hit' };
  const el = { querySelector: (s) => (s === '.hit' ? hit : null) };
  const m = rowMenu(V, key('claude', 65), host, { el, deps });
  assert.equal(m.title, '做完的组');
  assert.deepEqual(m.items.map((it) => it.label || '—'), ['打开会话', '标为已读', '工作组详情', '—', '归档'], '归档前隔一道');
  assert.equal(pick(m, '归档').destructive, true);
  await pick(m, '打开会话').onclick();
  assert.deepEqual(log.pop(), ['open', { agent: 'claude', sessionId: V.sess[key('claude', 65)].sessionId, from: hit, radius: 16 }]);
  await pick(m, '标为已读').onclick();
  assert.deepEqual(log.pop(), ['seen', seenRefsFor(V, key('claude', 65))]);
  pick(m, '工作组详情').onclick();
  assert.deepEqual(log.pop(), ['group', 'grp_d', { page: 'main' }]);

  const mm = rowMenu(V, key('agy', 11), host, { deps });
  pick(mm, '设为规划者').onclick();
  assert.deepEqual(log.pop(), ['group', 'grp_a', { page: 'handover', to: key('agy', 11) }]);
  await pick(mm, '打开会话').onclick();
  assert.equal(log.pop()[1].from, null, '没有起点元素：现有行为');

  const vm = rowMenu(V, 'planner:grp_v', host, { deps });
  assert.equal(vm.title, '没人管的组');
  pick(vm, '工作组详情').onclick();
  assert.deepEqual(log.pop(), ['group', 'grp_v', { page: 'handover' }], '空缺：直接落在接任那一步');
  assert.equal(rowMenu(V, 'nope', host, { deps }), null);
});

test('归档：先确认；取消不动；失败用提示条说一句', async () => {
  const G = V.groups.grp_a;
  let f = fakes({ confirm: false });
  assert.equal(await archiveGroup(G, f.deps), false);
  assert.deepEqual(f.log.map((x) => x[0]), ['confirm']);
  f = fakes();
  assert.equal(await archiveGroup(G, f.deps), true);
  assert.deepEqual(f.log.at(-1), ['setGroup', { group: 'grp_a', archived: true }]);
  assert.equal(f.log[0][2].danger, true);
  f = fakes({ fail: Object.assign(new Error('HTTP 404'), { status: 404, body: { error: '没有工作组 grp_a' } }) });
  assert.equal(await archiveGroup(G, f.deps), false);
  assert.deepEqual(f.log.at(-1), ['toast', '工作组不存在', 'err']);
  // 经菜单项
  f = fakes();
  await pick(rowMenu(V, key('claude', 61), f.host, { deps: f.deps }), '归档').onclick();
  assert.deepEqual(f.log.at(-1), ['setGroup', { group: 'grp_a', archived: true }]);
});

test('卡头的菜单：新建目标交给宿主；协作设置…带路径；开启直接开、关闭先确认；失败提示', async () => {
  let f = fakes();
  const settings = [];
  const host = { ...f.host, openCollabSettings: (path, k) => settings.push([path, k]) };
  const m = spaceMenu(V, KEY.bb, host, { deps: f.deps });
  assert.equal(m.title, 'bridge build');
  assert.deepEqual(m.items.map((it) => it.label || '—'), ['新建目标', '协作设置…', '—', '关闭协作']);
  pick(m, '新建目标').onclick();
  assert.deepEqual(f.log.pop(), ['goal', KEY.bb]);
  pick(m, '协作设置…').onclick();
  assert.deepEqual(settings, [[BB.path, KEY.bb]]);
  await pick(m, '关闭协作').onclick();
  assert.deepEqual(f.log.map((x) => x[0]), ['confirm', 'setSpace']);
  assert.deepEqual(f.log.at(-1), ['setSpace', { path: BB.path, on: false }]);

  assert.deepEqual(spaceMenu(V, KEY.bb, f.host, { deps: f.deps }).items.map((it) => it.label || '—'), ['新建目标', '—', '关闭协作'], '没有设置的去处时不出');

  f = fakes();
  const on = spaceMenu(V, KEY.mr, f.host, { deps: f.deps });
  assert.deepEqual(on.items.map((it) => it.label), ['开启协作']);
  await on.items[0].onclick();
  assert.deepEqual(f.log, [['setSpace', { path: MR.path, on: true }]], '开启不用确认');

  f = fakes({ confirm: false });
  assert.equal(await turnSpace(V.spaces.find((s) => s.id === KEY.bb), false, f.deps), false);
  assert.deepEqual(f.log.map((x) => x[0]), ['confirm']);
  f = fakes({ fail: new TypeError('Failed to fetch') });
  assert.equal(await turnSpace(V.spaces.find((s) => s.id === KEY.mr), true, f.deps), false);
  assert.deepEqual(f.log.at(-1), ['toast', '无法连接服务器', 'err']);
  assert.equal(spaceMenu(V, 'nope', f.host, { deps: f.deps }), null);
});

test('菜单标题：长目标截到两行以内，全文另给', () => {
  const goal = '把主页通览上工作组的目标写得很长很长，'.repeat(8);
  const v = deriveView({ workspaces: [BB], groups: [group('grp_l', KEY.bb, { agent: 'claude', id: 66 }, [], { goal })], now: T0 });
  const { host } = fakes();
  const m = rowMenu(v, key('claude', 66), host, {});
  assert.ok(m.title.endsWith('…') && [...m.title].length <= 28, m.title);
  assert.equal(m.fullTitle, v.sess[key('claude', 66)].title);
  const short = rowMenu(V, key('claude', 65), host, {});
  assert.equal(short.title, '做完的组');
  assert.equal(short.fullTitle, '做完的组');
});

test('一块的菜单：组的几项 + 所在协作空间的几项，破坏性的排在最后；没连上时只给组的', async () => {
  assert.deepEqual(blockMenuSpec(V, 'grp_a', { settings: true }), { row: ['open', 'group', 'archive'], space: ['goal', 'settings', 'off'] });
  assert.deepEqual(blockMenuSpec(V, 'grp_v', { settings: false }), { row: ['group', 'archive'], space: ['goal', 'off'] }, '规划者空缺的组');
  assert.deepEqual(blockMenuSpec(V, 'nope'), { row: [], space: [] });
  assert.equal(blockMenu(V, 'nope'), null);
  const calls = [];
  const host = { openGroup: (id, o) => calls.push(['group', id, o]), openGoal: (ws) => calls.push(['goal', ws]), openCollabSettings: (p, ws) => calls.push(['settings', ws]) };
  const m = blockMenu(V, 'grp_a', host, { deps: { openAgentSession: (o) => calls.push(['open', o.agent, o.sessionId]) } });
  assert.equal(m.title, '修登录页');
  const labels = m.items.map((x) => (x.sep ? '—' : x.label));
  assert.deepEqual(labels, ['打开会话', '工作组详情', '—', '新建目标', '协作设置…', '—', '归档', '关闭协作']);
  assert.deepEqual(m.items.filter((x) => x.destructive).map((x) => x.label), ['归档', '关闭协作']);
  m.items.find((x) => x.label === '新建目标').onclick();
  m.items.find((x) => x.label === '工作组详情').onclick();
  assert.deepEqual(calls, [['goal', KEY.bb], ['group', 'grp_a', { page: 'main' }]]);
  // 协作功能没连上：宿主只给 openGroup——空间那几项（新建目标 / 协作设置… / 关闭协作）整组不出，只剩组的
  const lite = blockMenu(V, 'grp_a', { openGroup: host.openGroup });
  assert.deepEqual(lite.items.map((x) => (x.sep ? '—' : x.label)), ['打开会话', '工作组详情', '—', '归档']);
});

test('暂停 / 继续全组与退出工作组：宿主给了整组操作才出；加入进来的组员才能退', async () => {
  const p = key('claude', 61);
  assert.deepEqual(rowMenuSpec(V, p, { act: 'pause' }), ['open', 'group', 'pause', 'archive']);
  assert.deepEqual(rowMenuSpec(V, key('claude', 10), { act: 'pause', member: true }), ['open', 'promote'], '规划者派出去的不出「退出」，整组操作只在规划者那一行');
  const log = [];
  const ctlOf = (G) => ({ act: 'resume', busy: false, run: () => log.push(['run', G.id]) });
  const m = blockMenu(V, 'grp_a', { openGroup() {}, ctlOf });
  const it = m.items.find((x) => x.label === '继续全组');
  it.onclick();
  assert.ok(it.icon.startsWith('<svg'));
  assert.ok(!blockMenu(V, 'grp_a', { openGroup() {} }).items.some((x) => /全组/.test(x.label || '')), '老服务端：不出');
  const v = deriveView({ workspaces: [BB], runs: [], now: T0, groups: [group('grp_j', KEY.bb, { agent: 'claude', id: 71 }, [member('codex', 72, { title: '引擎', via: 'joined' })])] });
  const row = rowMenu(v, key('codex', 72), { openGroup() {}, canMove: true }, { deps: { moveMember: async (...a) => { log.push(a); } } });
  await row.items.find((x) => x.label === '退出工作组').onclick();
  assert.deepEqual(log, [['run', 'grp_a'], ['grp_j', key('codex', 72), false]]);
  assert.ok(!rowMenu(v, key('codex', 72), { openGroup() {} }).items.some((x) => x.label === '退出工作组'));
});
