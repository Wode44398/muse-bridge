// node --test web/src/lib/collab/pagesCore.test.js
// 页内视图的纯逻辑：文件夹怎么对到协作空间、两份组表怎么并、侧栏里哪些会话收进块、计数、派出卡的一行。
// 数据都按服务端的真实形状造（web/scripts/collab-qa/make.mjs），视图经真的 deriveView 出。
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveView } from './viewCore.js';
import {
  pathKey, inDir, spaceOfFolder, joinsSpace, sharedAgents, mergeGroups, pageViewOf, groupLive, groupsOfSpace, canBlock, groupOfSession, groupShown,
  blockPlan, pagePlan, arrangeRows, statsOfSpace, splitArchived, chipState, outRow, groupHome, memberAway, awayOf, groupAct, sessionGroupOps, stillGroups,
} from './pagesCore.js';
import { KEY, T0, sid, ref, ws, collabWs, run, recent, member, group, step, AGENTS } from '../../../scripts/collab-qa/make.mjs';

const min = (n) => T0 - n * 60_000;
const BB = collabWs(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build' }, codex: { id: 'D:/Notes/bridge build', name: 'bridge build' } } });
const MR = ws(KEY.mr, 'Model Ratings', { projects: { claude: { id: 'proj_mr', name: 'Model Ratings' } } });
// 协作空间里的子目录项目：自己是一条工作空间（没开协作），键在空间的路径下面
const SUB_KEY = KEY.bb + '/harness';
const SUB = ws(SUB_KEY, 'harness', { projects: { claude: { id: 'proj_sub', name: 'harness' } } });

/**
 * 造一份页内视图：活动的组（总线）+ 完整列表，经真的 deriveView。回 { view, merged }，可以接着传给下一次当 prev。
 * fold = 用户手动展开 / 收起过的组；fresh = 列表里标着 active、推送还没带上的组（见 mergeGroups）。
 */
function pv({ workspaces = [BB, MR], runs = [], recents = [], active = [], idle = null, prev = null, now = T0, fold = null, fresh = null } = {}) {
  const merged = mergeGroups(active, idle, prev && prev.merged, fresh);
  const view = pageViewOf(deriveView({ workspaces, runs, recent: recents, groups: merged.list, now }, prev && prev.view), merged, fold);
  return { view, merged };
}
const G1 = 'grp_000000a1';
/** 样稿的那个组：Claude 当规划者，派给 Codex、Antigravity、dimensio 各一项。 */
function trio({ id = G1, wsKey = KEY.bb, planner = 'p1', live = ['working', 'working', 'idle'], reported = [false, false, true], o = {} } = {}) {
  const members = [
    member('codex', 'm1', { title: '审查总览接口契约', live: live[0], reported: reported[0], ...(reported[0] ? { call: { state: 'done', endedAt: min(4), result: '契约 2 处需修改' } } : {}) }),
    member('agy', 'm2', { title: '录制演示并撰写文案', live: live[1], reported: reported[1], ...(reported[1] ? { call: { state: 'done', endedAt: min(6), result: '演示 38 秒' } } : {}) }),
    member('dimensio', 'm3', { title: '补全界面文案词条', live: live[2], reported: reported[2], ...(reported[2] ? { call: { state: 'done', endedAt: min(8), result: '新增 14 个词条键' } } : {}) }),
  ];
  return group(id, wsKey, planner ? { agent: 'claude', id: planner } : null, members, { goal: '为主页添加协作通览', createdAt: min(14), lastAt: min(4), ...o });
}
const trioRuns = () => [
  run('codex', 'm1', { ws: KEY.bb, startedAt: min(9), step: step('tool', '运行：node --test src/collab', T0, { act: 'shell', obj: 'node --test src/collab' }) }),
  run('agy', 'm2', { ws: KEY.bb, startedAt: min(8), need: { kind: 'question', text: '配音选用哪一版？' } }),
];

test('路径键同服务端：反斜杠、尾斜杠、盘符不分大小写；相对路径不算', () => {
  assert.equal(pathKey('D:\\Projects\\Demo App\\'), 'd:/projects/demo app');
  assert.equal(pathKey('/home/U/Proj/'), '/home/U/Proj', 'POSIX 路径分大小写');
  assert.equal(pathKey('C:'), 'c:/');
  assert.equal(pathKey('src/lib'), '');
  assert.equal(pathKey(null), '');
  assert.ok(inDir('D:\\Notes\\bridge build\\web', 'D:/Notes/bridge build'));
  assert.ok(inDir(KEY.bb, KEY.bb));
  assert.ok(!inDir('D:/Notes/bridge build2', KEY.bb), '同前缀的另一个目录不算在里面');
  assert.ok(!inDir(KEY.bb, SUB_KEY));
});

test('文件夹 → 协作空间：没有协作空间时恒回 null', () => {
  const none = [ws(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build' } } }), MR];
  assert.equal(spaceOfFolder(none, 'claude', { id: 'proj_bb', path: 'D:\\Notes\\bridge build' }), null);
  assert.equal(spaceOfFolder(none, 'claude', { path: 'D:\\Notes\\bridge build\\web' }), null);
  assert.equal(spaceOfFolder([], 'claude', { id: 'x', path: 'E:\\a' }), null);
  assert.equal(spaceOfFolder(null, 'claude', null), null);
  assert.deepEqual(pagePlan(pv({ workspaces: none }).view, none, { agent: 'claude', folders: [{ id: 'proj_bb', path: KEY.bb, ids: [sid('p1')] }] }),
    [{ space: null, anchors: new Map(), hidden: new Set(), top: [] }]);
});

test('文件夹 → 协作空间：先按项目 id，再按路径（子目录项目、同键的第二个项目）；对不上的不是协作空间', () => {
  const all = [BB, MR, SUB];
  // 项目 id 对得上
  assert.equal(spaceOfFolder(all, 'claude', { id: 'proj_bb', path: 'D:\\Notes\\bridge build' }), BB);
  // 只对得上项目 id 的 worktree 项目：目录在主仓库之外，服务端已经把它归到主仓库那一条
  assert.equal(spaceOfFolder(all, 'claude', { id: 'proj_bb', path: 'C:\\Users\\u\\wt\\bridge-fix' }), BB);
  // 同一个 id 在别家那里不是这个项目：各家各用各的 id
  assert.equal(spaceOfFolder(all, 'agy', { id: 'proj_bb', path: 'C:\\Users\\u\\wt\\bridge-fix' }), null);
  // 子目录项目：自己那一条没开协作，按路径落在协作空间里
  assert.equal(spaceOfFolder(all, 'claude', { id: 'proj_sub', path: 'D:\\Notes\\bridge build\\harness' }), BB);
  // 同键的第二个项目：工作空间表每家每个键只记第一个项目，后加的这个 id 对不上，靠路径
  assert.equal(spaceOfFolder(all, 'claude', { id: 'proj_bb_2', path: 'D:/Notes/bridge build/' }), BB);
  // 没有 id 只有路径（Antigravity 的文件夹）
  assert.equal(spaceOfFolder(all, 'agy', { path: 'D:\\Notes\\bridge build' }), BB);
  // 没开协作的、不相干的
  assert.equal(spaceOfFolder(all, 'claude', { id: 'proj_mr', path: 'D:\\Notes\\Model Ratings' }), null);
  assert.equal(spaceOfFolder(all, 'claude', { id: 'zzz', path: 'D:\\Notes' }), null, '协作空间的上级目录不算');
  assert.equal(spaceOfFolder(all, 'claude', { id: '', path: '' }), null);
  // 两个协作空间一个套一个：取最具体的
  const inner = collabWs(SUB_KEY, 'harness');
  assert.equal(spaceOfFolder([BB, inner], 'codex', { path: 'D:\\Notes\\bridge build\\harness\\web' }), inner);
});

test('文件夹 → 协作空间：同一个主仓库的第二个项目（worktree）靠服务端给的 ids 认；没有 ids 时照旧只认 id 与路径', () => {
  // 服务端补了 ids：同键的全部项目 id（含 id 本身）。worktree 项目的目录在主仓库之外，按路径对不上
  const withIds = collabWs(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build', ids: ['proj_bb', 'proj_wt'] }, codex: { id: 'cx_bb', name: 'bridge build' } } });
  const wt = { id: 'proj_wt', path: 'C:\\Users\\u\\wt\\bridge-fix' };
  assert.equal(spaceOfFolder([withIds, MR], 'claude', wt), withIds);
  assert.equal(spaceOfFolder([withIds, MR], 'claude', { id: 'proj_bb', path: 'D:\\Notes\\bridge build' }), withIds, 'id 本身照旧');
  assert.equal(spaceOfFolder([withIds, MR], 'codex', wt), null, '别家的 ids 不串');
  assert.equal(spaceOfFolder([withIds, MR], 'claude', { id: 'proj_zz', path: 'C:\\Users\\u\\wt\\other' }), null);
  // 老服务端没有 ids：worktree 项目对不上（主仓库那一条照常）
  assert.equal(spaceOfFolder([BB, MR], 'claude', wt), null);
  // ids 里的 id 是数字也认（各家的项目 id 不都是字符串）
  const numeric = collabWs(KEY.bb, 'bridge build', { projects: { dimensio: { id: 7, name: 'bridge build', ids: [7, 12] } } });
  assert.equal(spaceOfFolder([numeric], 'dimensio', { id: '12', path: '' }), numeric);
  assert.equal(spaceOfFolder([numeric], 'dimensio', { id: 12 }), numeric);
});

test('参与名单同服务端的 collabPolicy：这一家不在名单里，这个文件夹在这一页上与没开协作完全相同；名单为 null = 全部参与', () => {
  const two = collabWs(KEY.bb, 'bridge build', { collab: { agents: ['dimensio', 'claude'] }, projects: { claude: { id: 'proj_bb', name: 'bridge build' }, codex: { id: 'cx_bb', name: 'bridge build' } } });
  const folder = { path: 'D:\\Notes\\bridge build' };
  assert.equal(joinsSpace(two, 'claude'), true);
  assert.equal(joinsSpace(two, 'codex'), false);
  assert.equal(joinsSpace(BB, 'codex'), true, '名单没定：全部参与');
  assert.equal(joinsSpace(MR, 'claude'), false, '没开协作');
  // 按 id、按路径都一样：不参与就回 null
  assert.equal(spaceOfFolder([two, MR], 'claude', { id: 'proj_bb', ...folder }), two);
  assert.equal(spaceOfFolder([two, MR], 'dimensio', folder), two);
  assert.equal(spaceOfFolder([two, MR], 'codex', { id: 'cx_bb', ...folder }), null);
  assert.equal(spaceOfFolder([two, MR], 'agy', folder), null);
  assert.equal(spaceOfFolder([two, MR], 'agy', { path: 'D:\\Notes\\bridge build\\web' }), null);
  // 没有标识（space 为 null）、没有块、别家的活动组也不进 top
  const { view } = pv({ workspaces: [two, MR], active: [trio()], runs: trioRuns() });
  const [cx] = pagePlan(view, [two, MR], { agent: 'codex', folders: [{ id: 'cx_bb', ...folder, ids: [sid('m1'), sid('c0')] }] });
  assert.deepEqual(cx, { space: null, anchors: new Map(), hidden: new Set(), top: [] });
  const [ag] = pagePlan(view, [two, MR], { agent: 'agy', folders: [{ ...folder, ids: [] }] });
  assert.deepEqual(ag, { space: null, anchors: new Map(), hidden: new Set(), top: [] });
  // 参与的那一家照常
  const [cl] = pagePlan(view, [two, MR], { agent: 'claude', folders: [{ id: 'proj_bb', ...folder, ids: [sid('p1')] }] });
  assert.deepEqual([cl.space, [...cl.anchors]], [two, [[sid('p1'), G1]]]);
  // 套娃：认的是最具体的那个空间，它不让这一家参与时外层的不接手
  const innerOnly = collabWs(SUB_KEY, 'harness', { collab: { agents: ['claude'] } });
  assert.equal(spaceOfFolder([BB, innerOnly], 'codex', { path: 'D:\\Notes\\bridge build\\harness\\web' }), null);
  assert.equal(spaceOfFolder([BB, innerOnly], 'claude', { path: 'D:\\Notes\\bridge build\\harness\\web' }), innerOnly);
  assert.equal(spaceOfFolder([BB, innerOnly], 'codex', { path: 'D:\\Notes\\bridge build\\web' }), BB, '外层自己的目录照常');
});

test('和谁共用：参与名单去掉本页这一家，照并列四家的顺序；名单没定就是这个身份能用的全部；本页这一家不参与时为空', () => {
  assert.deepEqual(sharedAgents(BB, AGENTS, 'claude'), ['codex', 'agy', 'dimensio']);
  assert.deepEqual(sharedAgents(BB, AGENTS, 'agy'), ['claude', 'codex', 'dimensio']);
  const two = collabWs(KEY.bb, 'bridge build', { collab: { agents: ['dimensio', 'claude'] } });
  assert.deepEqual(sharedAgents(two, AGENTS, 'claude'), ['dimensio']);
  assert.deepEqual(sharedAgents(two, AGENTS, 'dimensio'), ['claude']);
  assert.deepEqual(sharedAgents(two, AGENTS, 'codex'), [], '这一家不在名单里：对这一页来说它不是协作空间');
  // 成员账号：只有被开放的那几家
  assert.deepEqual(sharedAgents(BB, [{ id: 'claude' }, { id: 'agy' }], 'claude'), ['agy']);
  assert.deepEqual(sharedAgents(two, ['claude'], 'claude'), []);
  assert.deepEqual(sharedAgents(MR, AGENTS, 'claude'), [], '没开协作');
  assert.deepEqual(sharedAgents(null, AGENTS, 'claude'), []);
});

test('并组表：活动的照总线的先后在前，其余按最近有动静排；完整列表里同一个组以总线的为准', () => {
  const a = trio(), b = trio({ id: 'grp_000000b2', planner: 'p2', o: { lastAt: min(90) } }), c = trio({ id: 'grp_000000c3', planner: 'p3', o: { lastAt: min(30) } });
  const stale = { ...a, goal: '旧目标' };
  const m = mergeGroups([a], { rev: 1, list: [b, stale, c] }, null);
  assert.deepEqual(m.list.map((g) => g.id), [G1, 'grp_000000c3', 'grp_000000b2']);
  assert.equal(m.list[0].goal, '为主页添加协作通览');
  assert.deepEqual([...m.live], [G1]);
  assert.equal(m.kept.size, 0);
  // 还没拿到完整列表：只有活动的
  assert.deepEqual(mergeGroups([a], null, null).list.map((g) => g.id), [G1]);
  assert.deepEqual(mergeGroups(null, null, null), { list: [], live: new Set(), kept: new Map() });
});

test('并组表：一个组从活动那份里消失时先照原样留着，完整列表更新过才认——里面有就换成它的，没有就摘掉', () => {
  const live = trio();
  const m1 = mergeGroups([live], { rev: 3, list: [{ ...live, goal: '完整列表里的旧样子' }] }, null);
  // 最后一名成员回报、规划者也看过了：总线那份里没有它了，完整列表还是之前拿的那份
  const last = { ...live, goal: '最后一次活动时的样子' };
  const m1b = mergeGroups([last], { rev: 3, list: m1.list }, m1);
  const m2 = mergeGroups([], { rev: 3, list: [{ ...live, goal: '完整列表里的旧样子' }] }, m1b);
  assert.deepEqual(m2.list.map((g) => g.goal), ['最后一次活动时的样子'], '不拿旧的完整列表顶替');
  assert.deepEqual([...m2.live], []);
  assert.deepEqual([...m2.kept], [[G1, 3]]);
  // 之后的推送里仍然没有它，完整列表也还没回来：接着留
  const m3 = mergeGroups([], { rev: 3, list: [] }, m2);
  assert.deepEqual(m3.list.map((g) => g.goal), ['最后一次活动时的样子']);
  assert.deepEqual([...m3.kept], [[G1, 3]]);
  // 完整列表回来了、里面有它：换成那一份里的（现在是不活动的组）
  const m4 = mergeGroups([], { rev: 4, list: [{ ...live, goal: '新的完整列表' }] }, m3);
  assert.deepEqual(m4.list.map((g) => g.goal), ['新的完整列表']);
  assert.equal(m4.kept.size, 0);
  // 完整列表回来了、里面没有它（归档了）：摘掉
  assert.deepEqual(mergeGroups([], { rev: 4, list: [] }, m3).list, []);
  // 消失之前还没拿到过完整列表：第一份回来就认
  const n1 = mergeGroups([live], null, null), n2 = mergeGroups([], null, n1);
  assert.deepEqual([...n2.kept], [[G1, 0]]);
  assert.equal(n2.list.length, 1);
  assert.deepEqual(mergeGroups([], { rev: 1, list: [] }, n2).list, []);
  // 又活动起来：回到活动的那一份
  const back = mergeGroups([{ ...live, goal: '又动了' }], { rev: 3, list: [] }, m3);
  assert.deepEqual([back.list[0].goal, [...back.live], back.kept.size], ['又动了', [G1], 0]);
});

test('一个协作空间的组：按组的协作空间认，不按推送里被改写过的 ws；新建的在前', () => {
  // 推送里这个组的 ws 被改成了空间里的子目录项目（最具体的工作空间），协作空间仍是 bridge build
  const sub = { ...trio({ id: 'grp_000000d4', planner: 'p4', o: { createdAt: min(5) } }), ws: SUB_KEY, cwd: SUB_KEY };
  const other = group('grp_000000e5', KEY.docs, { agent: 'claude', id: 'p5' }, [], { goal: '别的空间的组' });
  const DOCS = collabWs(KEY.docs, 'docs');
  const { view } = pv({ workspaces: [BB, MR, SUB, DOCS], active: [trio(), sub, other] });
  assert.deepEqual(groupsOfSpace(view, BB), ['grp_000000d4', G1]);
  assert.deepEqual(groupsOfSpace(view, DOCS), ['grp_000000e5']);
  assert.deepEqual(groupsOfSpace(view, MR), []);
  assert.deepEqual(groupsOfSpace(view, null), []);
  assert.equal(view.groups.grp_000000d4.ws, SUB_KEY, '视图里它归在子目录那个工作空间下');
  // 服务端补了 spaceKey 之后直接用键
  const keyed = { ...sub, space: 'X:\\别的写法', spaceKey: KEY.bb };
  assert.deepEqual(groupsOfSpace(pv({ workspaces: [BB, SUB], active: [keyed] }).view, BB), ['grp_000000d4']);
});

test('块怎么摆：每个组在本页最靠前的那条会话是锚点，组里本页其余的摘行；不属于任何组的会话不动', () => {
  // Claude 页：规划者 p1 是本页的；另有一个 Claude 成员 m9
  const g = trio();
  g.members.push(member('claude', 'm9', { title: '核对更新日志', live: 'idle', parent: ref('claude', 'p1') }));
  const { view } = pv({ active: [g], runs: trioRuns() });
  const ids = [sid('x1'), sid('m9'), sid('x2'), sid('p1'), sid('x3')];
  const plan = blockPlan(view, [G1], { agent: 'claude', ids });
  assert.deepEqual([...plan.anchors], [[sid('m9'), G1]], '块落在列表里最靠前的那一条');
  assert.deepEqual([...plan.hidden], [sid('p1')]);
  assert.deepEqual(plan.top, []);
  for (const loose of [sid('x1'), sid('x2'), sid('x3')]) assert.ok(!plan.anchors.has(loose) && !plan.hidden.has(loose), '不在组里的会话照普通行');
  // Codex 页：只有那一名成员
  assert.deepEqual([...blockPlan(view, [G1], { agent: 'codex', ids: [sid('c0'), sid('m1')] }).anchors], [[sid('m1'), G1]]);
  // 没有组、没有视图：空
  assert.deepEqual(blockPlan(view, [], { agent: 'claude', ids }), { space: null, anchors: new Map(), hidden: new Set(), top: [] });
  assert.deepEqual(blockPlan(null, [G1], { agent: 'claude', ids }).anchors.size, 0);
});

test('块怎么摆：规划者是后台会话的组不顶到文件夹最前、收起时也不计数；有会话等人处理时照样顶上来', () => {
  const g = { ...trio(), quiet: true };
  const quietRuns = trioRuns().map(({ need, ...r }) => r);
  const v = pv({ active: [g], runs: quietRuns }).view;
  assert.deepEqual(blockPlan(v, [G1], { agent: 'claude', ids: [] }).top, []);
  assert.deepEqual(pagePlan(v, [BB], { agent: 'dimensio', folders: [{ path: BB.path, ids: [] }] })[0].top, []);
  assert.deepEqual(statsOfSpace(v, BB), { run: 0, need: 0 });
  assert.notEqual(statsOfSpace(pv({ active: [trio()], runs: quietRuns }).view, BB).run, 0, '普通的组照数');
  const asking = pv({ active: [g], runs: quietRuns.map((r, i) => (i ? r : { ...r, need: { kind: 'permission', text: '运行命令' } })) }).view;
  assert.deepEqual(blockPlan(asking, [G1], { agent: 'dimensio', ids: [] }).top, [G1]);
  assert.deepEqual(pagePlan(asking, [BB], { agent: 'dimensio', folders: [{ path: BB.path, ids: [] }] })[0].top, [G1]);
  assert.equal(statsOfSpace(asking, BB).need, 1);
  assert.deepEqual([...blockPlan(v, [G1], { agent: 'claude', ids: [sid('p1')] }).anchors], [[sid('p1'), G1]]);
  assert.deepEqual(blockPlan(pv({ active: [trio()], runs: trioRuns() }).view, [G1], { agent: 'claude', ids: [] }).top, [G1]);
});

test('块怎么摆：本页没有会话参与的组，活动时排在文件夹最前，不活动时不出现；规划者空缺且不活动的不成块', () => {
  const g = trio();
  const live = pv({ active: [g], runs: trioRuns() });
  // dimensio 页的列表里没有那名成员（被派活开出来的会话还没进列表）
  assert.deepEqual(blockPlan(live.view, [G1], { agent: 'dimensio', ids: [sid('d0')] }).top, [G1]);
  // 这一家压根没参与：活动时四页都看得见
  const two = { ...g, members: g.members.slice(0, 2) };
  assert.deepEqual(blockPlan(pv({ active: [two], runs: trioRuns() }).view, [G1], { agent: 'dimensio', ids: [] }).top, [G1]);
  // 不活动了：没有会话参与的那一页不再出现，有会话参与的仍在原位
  const idle = pv({ idle: { rev: 1, list: [trio({ live: ['idle', 'idle', 'idle'], reported: [true, true, true] })] } });
  assert.equal(groupLive(idle.view, G1), false);
  assert.deepEqual(blockPlan(idle.view, [G1], { agent: 'dimensio', ids: [] }), { space: null, anchors: new Map(), hidden: new Set(), top: [] });
  assert.deepEqual([...blockPlan(idle.view, [G1], { agent: 'claude', ids: [sid('p1')] }).anchors], [[sid('p1'), G1]]);
  // 规划者空缺：活动时成块（头行待接任），不活动时不成块——它的成员照普通行
  const vac = trio({ planner: null, live: ['working', 'idle', 'idle'], reported: [false, false, true] });
  const v1 = pv({ active: [vac], runs: [trioRuns()[0]] }).view;
  assert.equal(canBlock(v1, v1.groups[G1]), true);
  assert.deepEqual([...blockPlan(v1, [G1], { agent: 'codex', ids: [sid('m1')] }).anchors], [[sid('m1'), G1]]);
  const v2 = pv({ idle: { rev: 1, list: [trio({ planner: null, live: ['idle', 'idle', 'idle'] })] } }).view;
  assert.equal(canBlock(v2, v2.groups[G1]), false);
  const p2 = blockPlan(v2, [G1], { agent: 'codex', ids: [sid('m1')] });
  assert.deepEqual([p2.anchors.size, p2.hidden.size, p2.top.length], [0, 0, 0]);
  assert.equal(groupOfSession(v2, 'codex', sid('m1')), null);
});

test('一页整体怎么摆：一个协作空间对上两个文件夹时，块只放一处；别的文件夹里同组的会话只摘行', () => {
  const g = trio();
  g.members.push(member('claude', 'm9', { title: '核对更新日志', live: 'idle', parent: ref('claude', 'p1') }));
  const all = [BB, MR, SUB];
  const { view } = pv({ workspaces: all, active: [g], runs: trioRuns() });
  const root = { id: 'proj_bb', path: 'D:\\Notes\\bridge build', ids: [sid('x1'), sid('p1')] };
  const sub = { id: 'proj_sub', path: 'D:\\Notes\\bridge build\\harness', ids: [sid('m9'), sid('x2')] };
  const mr = { id: 'proj_mr', path: 'D:\\Notes\\Model Ratings', ids: [sid('x3')] };
  // 侧栏的先后：子目录项目在前——组在本页最靠前的那条是 m9，块落在它那里
  let [a, b, c] = pagePlan(view, all, { agent: 'claude', folders: [sub, root, mr] });
  assert.deepEqual([a.space, b.space, c.space], [BB, BB, null]);
  assert.deepEqual([...a.anchors], [[sid('m9'), G1]]);
  assert.deepEqual([[...a.hidden], [...b.anchors], [...b.hidden]], [[], [], [sid('p1')]], '另一个文件夹里的规划者只摘行');
  assert.deepEqual([c.anchors.size, c.hidden.size, c.top.length], [0, 0, 0], '没开协作的文件夹逐项为空');
  // 侧栏的先后反过来：块落在根项目的 p1
  [a, b] = pagePlan(view, all, { agent: 'claude', folders: [root, sub] });
  assert.deepEqual([[...a.anchors], [...b.hidden]], [[[sid('p1'), G1]], [sid('m9')]]);
  // 本页没有会话参与的活动组：放在路径包住组的工作目录且最长的那个文件夹；都包不住放第一个
  const inSub = { ...trio({ id: 'grp_000000d4', planner: 'q1' }), cwd: SUB_KEY + '/web' };
  const v2 = pv({ workspaces: all, active: [inSub], runs: trioRuns() }).view;
  const cx = (path) => ({ path, ids: [] });
  assert.deepEqual(pagePlan(v2, all, { agent: 'codex', folders: [cx('D:\\Notes\\bridge build'), cx('D:\\Notes\\bridge build\\harness')] }).map((p) => p.top),
    [[], ['grp_000000d4']]);
  const elsewhere = { ...inSub, cwd: 'c:/users/u/wt/bridge-fix' };
  const v3 = pv({ workspaces: all, active: [elsewhere], runs: trioRuns() }).view;
  assert.deepEqual(pagePlan(v3, all, { agent: 'codex', folders: [cx('D:\\Notes\\bridge build\\harness'), cx('D:\\Notes\\bridge build')] }).map((p) => p.top),
    [['grp_000000d4'], []]);
  // 不给文件夹、不给视图：空
  assert.deepEqual(pagePlan(view, all, { agent: 'claude', folders: [] }), []);
  assert.deepEqual(pagePlan(null, all, { agent: 'claude', folders: [root] })[0].anchors.size, 0);
});

test('主仓库与它的 worktree 项目是同一个空间的两个文件夹：两个都有标识，块只出现一次，另一个文件夹里的同组会话摘行，top 的块只进一个文件夹', () => {
  const BBW = collabWs(KEY.bb, 'bridge build', { projects: {
    claude: { id: 'proj_bb', name: 'bridge build', ids: ['proj_bb', 'proj_wt'] }, codex: { id: 'cx_bb', name: 'bridge build', ids: ['cx_bb', 'cx_wt'] },
  } });
  const all = [BBW, MR];
  const g = trio();
  g.members.push(member('claude', 'm9', { title: '核对更新日志', live: 'idle', parent: ref('claude', 'p1') }));
  const { view } = pv({ workspaces: all, active: [g], runs: trioRuns() });
  const main = { id: 'proj_bb', path: 'D:\\Notes\\bridge build', ids: [sid('x1'), sid('p1'), sid('x2')] };
  const wt = { id: 'proj_wt', path: 'C:\\Users\\u\\wt\\bridge-fix', ids: [sid('x3'), sid('m9')] };
  // 整页数一遍这个组的块有几处（锚点 + top）
  const count = (plans) => plans.reduce((n, p) => n + [...p.anchors.values()].filter((x) => x === G1).length + p.top.filter((x) => x === G1).length, 0);
  // 主仓库在前：块锚在主仓库文件夹里的规划者上，worktree 文件夹里的那名成员摘行
  let [a, b] = pagePlan(view, all, { agent: 'claude', folders: [main, wt] });
  assert.deepEqual([a.space, b.space], [BBW, BBW], '两个文件夹行都有标识');
  assert.deepEqual([[...a.anchors], [...a.hidden], [...b.anchors], [...b.hidden]], [[[sid('p1'), G1]], [], [], [sid('m9')]]);
  assert.deepEqual([a.top, b.top, count([a, b])], [[], [], 1]);
  // 画出来：组里本页的会话要么换成块、要么被摘掉——没有一条既在块里、又照普通行再画一遍
  const drawn = [...arrangeRows(a, main.ids, (x) => x), ...arrangeRows(b, wt.ids, (x) => x)].map((it) => (it.kind === 'group' ? '块' : it.key.slice(0, 2)));
  assert.deepEqual(drawn, ['x1', '块', 'x2', 'x3']);
  // worktree 在前：块锚在 worktree 文件夹里的 m9，主仓库里的规划者摘行
  [a, b] = pagePlan(view, all, { agent: 'claude', folders: [wt, main] });
  assert.deepEqual([[...a.anchors], [...b.anchors], [...b.hidden], count([a, b])], [[[sid('m9'), G1]], [], [sid('p1')], 1]);
  // 本页没有会话参与（Codex 页的列表里没有那名成员）：top 的块只在一个文件夹里出现，两个文件夹仍都有标识
  const cxMain = { id: 'cx_bb', path: 'D:\\Notes\\bridge build', ids: [sid('c0')] }, cxWt = { id: 'cx_wt', path: 'C:\\Users\\u\\wt\\bridge-fix', ids: [] };
  let plans = pagePlan(view, all, { agent: 'codex', folders: [cxMain, cxWt] });
  assert.deepEqual(plans.map((p) => [p.space === BBW, p.top]), [[true, [G1]], [true, []]], '组的工作目录在主仓库里：放主仓库那个');
  assert.equal(count(plans), 1);
  const inWt = pv({ workspaces: all, active: [{ ...g, cwd: 'c:/users/u/wt/bridge-fix' }], runs: trioRuns() }).view;
  plans = pagePlan(inWt, all, { agent: 'codex', folders: [cxMain, cxWt] });
  assert.deepEqual([plans.map((p) => p.top), count(plans)], [[[], [G1]], 1], '组的工作目录在 worktree 里：放 worktree 那个');
  // 老服务端没有 ids：worktree 文件夹对不上（照普通文件夹画），块仍只有主仓库那一处
  const [o1, o2] = pagePlan(pv({ active: [g], runs: trioRuns() }).view, [BB, MR], { agent: 'claude', folders: [main, wt] });
  assert.deepEqual([o1.space, o2.space, [...o1.anchors], o2.hidden.size], [BB, null, [[sid('p1'), G1]], 0]);
});

test('先套摆法、再截前 N 条：arrangeRows 把全部会话排成要画的东西，块算一行，锚点的键沿用那条会话的 id', () => {
  const g = trio();
  g.members.push(member('claude', 'm9', { title: '核对更新日志', live: 'idle', parent: ref('claude', 'p1') }));
  // 另一个活动的组：Codex 当规划者，本页（Claude）没有会话参与
  const G2 = 'grp_000000c7';
  const other = group(G2, KEY.bb, { agent: 'codex', id: 'q7' }, [member('agy', 'n7', { title: '核对截图', live: 'working' })], { goal: '整理发版说明', createdAt: min(3) });
  const runs = [...trioRuns(), run('agy', 'n7', { ws: KEY.bb, startedAt: min(2), step: step('think') })];
  const { view } = pv({ active: [g, other], runs });
  const ids = [sid('x1'), sid('m9'), sid('x2'), sid('p1'), sid('x3')];
  const rows = ids.map((id) => ({ id, title: id.slice(0, 2) }));
  const plan = blockPlan(view, [G2, G1], { agent: 'claude', ids });
  const out = arrangeRows(plan, rows);
  assert.deepEqual(out.map((it) => [it.kind, it.key, it.gid || '', it.row ? it.row.title : null]), [
    ['group', 'top:' + G2, G2, null],            // 本页没有会话参与的活动组：排最前
    ['row', sid('x1'), '', 'x1'],
    ['group', sid('m9'), G1, 'm9'],              // 锚点原位换成块，键还是那条会话的 id
    ['row', sid('x2'), '', 'x2'],
    ['row', sid('x3'), '', 'x3'],                // p1 被摘掉（它在块里）
  ]);
  assert.equal(new Set(out.map((it) => it.key)).size, out.length, '键不重复');
  assert.deepEqual(out.slice(0, 3).map((it) => it.kind), ['group', 'row', 'group'], '页面截前 3 条：块算一行');
  // 反例（不要这样接）：先截前 1 条再问摆法——组在给的 id 里没有会话，被当成「本页没有会话参与」排进 top；
  // 之后「再显示」出来的 m9、p1 不在 hidden 里，照普通行又画一遍
  const early = blockPlan(view, [G1], { agent: 'claude', ids: ids.slice(0, 1) });
  assert.deepEqual([early.top, early.hidden.has(sid('m9')), early.hidden.has(sid('p1'))], [[G1], false, false]);
  // 不是协作空间 / 没有摆法：原来的列表，一行不少
  for (const p of [null, undefined, { space: null, anchors: new Map(), hidden: new Set(), top: [] }]) {
    assert.deepEqual(arrangeRows(p, rows).map((it) => [it.kind, it.key]), ids.map((id) => ['row', id]));
  }
  assert.deepEqual(arrangeRows(plan, null), [{ kind: 'group', gid: G2, key: 'top:' + G2, row: null }]);
  // 页面的行对象用别的字段当 id
  assert.deepEqual(arrangeRows(plan, ids.map((id) => ({ sessionId: id })), (r) => r.sessionId).map((it) => it.kind), ['group', 'row', 'group', 'row', 'row']);
});

test('一个组在某一页上展开不展开：用户动过以用户的为准；没动过 = 活动中，或这一页当前打开的会话在它里面', () => {
  const liveV = pv({ active: [trio()], runs: trioRuns() }).view;
  assert.equal(groupShown(liveV, G1), true, '活动中');
  const idleList = { rev: 1, list: [trio({ live: ['idle', 'idle', 'idle'], reported: [true, true, true] })] };
  const idleV = pv({ idle: idleList }).view;
  assert.equal(groupShown(idleV, G1), false, '不活动、当前会话也不在里面：收成头行');
  assert.equal(groupShown(idleV, G1, { agent: 'claude', sessionId: sid('p1') }), true, '当前打开的是它的规划者');
  assert.equal(groupShown(idleV, G1, { agent: 'codex', sessionId: sid('m1') }), true, '当前打开的是它的成员');
  assert.equal(groupShown(idleV, G1, { agent: 'codex', sessionId: sid('p1') }), false, '同一个 id 在别家不是这条会话');
  assert.equal(groupShown(idleV, G1, { agent: 'claude', sessionId: sid('x1') }), false);
  // 用户手动收起 / 展开过：以用户的为准
  const shut = pv({ active: [trio()], runs: trioRuns(), fold: { [G1]: false } }).view;
  assert.equal(groupShown(shut, G1, { agent: 'claude', sessionId: sid('p1') }), false, '活动着、又含当前会话：用户收起了就收着');
  const open = pv({ idle: idleList, fold: { [G1]: true } }).view;
  assert.equal(groupShown(open, G1), true, '不活动：用户展开了就展开着');
  assert.deepEqual([shut.gmeta[G1].fold, open.gmeta[G1].fold, idleV.gmeta[G1].fold, liveV.gmeta[G1].fold], [false, true, null, null]);
  assert.equal(groupShown(idleV, 'grp_00000000'), false);
  assert.equal(groupShown(null, G1), false);
});

test('新组先从列表接口里出现、组表的推送还没到：列表里标着 active 的照活动的算，不先收起再展开', () => {
  const g = { ...trio(), active: true };
  const m = mergeGroups([], { rev: 1, list: [g] }, null, new Set([G1]));
  assert.deepEqual([...m.live], [G1]);
  assert.deepEqual([...mergeGroups([], { rev: 1, list: [{ ...trio(), active: false }] }, null, new Set([G1])).live], [], '列表说它不在活动：不算');
  assert.deepEqual([...mergeGroups([], { rev: 1, list: [g] }, null, null).live], [], '没给 fresh（列表之后已经到过推送）：以总线的为准');
  assert.deepEqual([...mergeGroups([], { rev: 1, list: [g] }, null, new Set(['grp_000000ff'])).live], []);
  // 视图里它是活动的：默认展开，本页没有会话参与也排进 top
  const v = pv({ idle: { rev: 1, list: [g] }, fresh: new Set([G1]), runs: trioRuns() }).view;
  assert.deepEqual([groupLive(v, G1), groupShown(v, G1), v.groups[G1].members.length, blockPlan(v, [G1], { agent: 'dimensio', ids: [] }).top], [true, true, 3, [G1]]);
  // 推送到了、里面有它：照常
  const next = mergeGroups([trio()], { rev: 1, list: [g] }, m, null);
  assert.deepEqual([[...next.live], next.list.length, next.kept.size], [[G1], 1, 0]);
  // 推送到了、里面没有它（取列表之后它已经不活动了）：不再算活动的，照最后的样子留着等下一份列表
  const gone = mergeGroups([], { rev: 1, list: [g] }, m, null);
  assert.deepEqual([[...gone.live], [...gone.kept.keys()], gone.list.length], [[], [G1], 1]);
});

test('套娃的协作空间（父目录与子目录都开了协作）：组和散会话归最深的那个空间，外层的计数不重复数', () => {
  const INNER = collabWs(SUB_KEY, 'harness');
  const all = [BB, INNER, MR];
  const G2 = 'grp_000000d4';
  const innerGroup = group(G2, SUB_KEY, { agent: 'claude', id: 'q1' }, [member('codex', 'n1', { title: '里层的任务', live: 'working' })], { goal: '里层的目标', createdAt: min(5) });
  const runs = [
    ...trioRuns(),                                                                                            // 外层的组：Codex 运行中、Antigravity 待回复
    run('codex', 'n1', { ws: SUB_KEY, startedAt: min(4), step: step('think') }),                               // 里层的组员
    run('claude', 'l1', { ws: SUB_KEY, title: '里层的散会话', startedAt: min(2), step: step('think') }),
    run('claude', 'l2', { ws: SUB_KEY + '/web', title: '里层空间的子目录', startedAt: min(2), step: step('think') }),
    run('claude', 'l3', { ws: KEY.bb + '/docs', title: '外层空间的子目录', startedAt: min(2), step: step('think') }),
  ];
  const { view } = pv({ workspaces: all, active: [trio(), innerGroup], runs });
  assert.deepEqual(groupsOfSpace(view, BB), [G1]);
  assert.deepEqual(groupsOfSpace(view, INNER), [G2]);
  assert.deepEqual(statsOfSpace(view, BB, all), { run: 2, need: 1 }, '外层：自己那个组的 Codex 成员 + 自己子目录里那条；里层的三条不算');
  assert.deepEqual(statsOfSpace(view, INNER, all), { run: 3, need: 0 }, '里层：组员 + 散会话 + 它的子目录');
  assert.deepEqual(statsOfSpace(view, BB), { run: 5, need: 1 }, '不给工作空间表就不做这一步（路径在里面的全算）');
  assert.deepEqual(chipState(view, { agent: 'claude', sessionId: sid('x1'), space: BB, workspaces: all }), null);
  assert.deepEqual(chipState(view, { agent: 'claude', sessionId: sid('l1'), space: INNER, workspaces: all }), null);
  // 文件夹：里层目录认里层的空间，外层别的子目录认外层
  assert.equal(spaceOfFolder(all, 'claude', { path: 'D:\\Notes\\bridge build\\harness\\web' }), INNER);
  assert.equal(spaceOfFolder(all, 'claude', { path: 'D:\\Notes\\bridge build\\docs' }), BB);
});

test('协作空间的计数：子目录里在跑的也算；规划者只是在等回报的不算运行中；不成块的空缺组不算待处理', () => {
  const g = trio();
  const runs = [...trioRuns(), run('claude', 'l1', { ws: SUB_KEY, title: '子目录里的一条', startedAt: min(2), step: step('think') }),
    run('codex', 'l2', { ws: KEY.mr, title: '别的工作空间', startedAt: min(3), step: step('think') })];
  const { view } = pv({ workspaces: [BB, MR, SUB], active: [g], runs });
  assert.equal(view.sess[ref('claude', 'p1')].st, 'bg');
  assert.deepEqual(statsOfSpace(view, BB), { run: 2, need: 1 }, 'Codex 成员 + 子目录里那条；Antigravity 待回复；规划者在等不算');
  assert.deepEqual(statsOfSpace(view, MR), { run: 1, need: 0 });
  assert.deepEqual(statsOfSpace(view, null), { run: 0, need: 0 });
  // 规划者空缺：还有成员在干活时头行是「等待回报」（不算数）；没人在干活、组还活动着（有未读的结局）时「待接任」算一项待处理；
  // 不活动（不成块）时不算
  const vac = trio({ planner: null, live: ['working', 'idle', 'idle'], reported: [false, false, true] });
  assert.deepEqual(statsOfSpace(pv({ active: [vac], runs: [trioRuns()[0]] }).view, BB), { run: 1, need: 0 });
  const stalled = pv({ active: [trio({ planner: null, live: ['idle', 'idle', 'idle'] })], recents: [recent('codex', 'm1', { ws: KEY.bb, text: '契约 2 处需修改', at: min(1) })] }).view;
  assert.deepEqual([stalled.sess['planner:' + G1].need.kind, statsOfSpace(stalled, BB)], ['vacant', { run: 0, need: 1 }]);
  assert.deepEqual(statsOfSpace(pv({ idle: { rev: 1, list: [trio({ planner: null, live: ['idle', 'idle', 'idle'] })] } }).view, BB), { run: 0, need: 0 });
});

test('芯片：在派出过成员的工作组里是分段环加进度，未入组时隐藏', () => {
  const { view } = pv({ active: [trio()], runs: trioRuns() });
  const planner = chipState(view, { agent: 'claude', sessionId: sid('p1'), space: BB });
  assert.deepEqual(planner, { mode: 'group', gid: G1, goal: '为主页添加协作通览', segs: ['seen', 'need', 'run'], done: 1, total: 3 });
  assert.equal(chipState(view, { agent: 'codex', sessionId: sid('m1'), space: BB }).mode, 'group', '成员也是');
  assert.deepEqual(chipState(view, { agent: 'claude', sessionId: sid('x1'), space: BB }), null);
  assert.deepEqual(chipState(view, { agent: 'codex', sessionId: sid('p1'), space: BB }), null, '会话 id 在各家不是一个命名空间');
  // 刚建的组还没派出过成员：只提供工作组入口
  const solo = group(G1, KEY.bb, { agent: 'claude', id: 'p1', live: 'working' }, [], { goal: '新目标' });
  const v2 = pv({ active: [solo], runs: [run('claude', 'p1', { ws: KEY.bb, startedAt: min(1), step: step('think') })] }).view;
  assert.deepEqual(chipState(v2, { agent: 'claude', sessionId: sid('p1'), space: BB }), { mode: 'group', gid: G1, goal: '新目标', segs: [], done: 0, total: 0 });
  assert.deepEqual(chipState(null, { agent: 'claude', sessionId: sid('p1'), space: BB }), null);
});

test('派出卡的一行：视图里有就用活的状态，没有看台账，再没有用页面给的提示，都没有是单行', () => {
  const { view } = pv({ active: [trio()], runs: trioRuns() });
  const live = outRow(view, [], { agent: 'codex', sessionId: sid('m1'), title: '审查总览接口契约' });
  assert.deepEqual([live.src, live.st, live.step.k, live.step.t, live.id], ['view', 'run', 'shell', 'node --test src/collab', ref('codex', 'm1')]);
  const asks = outRow(view, [], { agent: 'agy', sessionId: sid('m2') });
  assert.deepEqual([asks.src, asks.st, asks.need.kind, asks.title], ['view', 'need', 'question', '录制演示并撰写文案'], '没给标题用视图里的派活标题');
  assert.deepEqual([outRow(view, [], { agent: 'dimensio', sessionId: sid('m3') }).st], ['seen'], '组里已回报的成员');
  // 视图里没有（协作空间之外、已经不在跑）：看台账
  const call = (state, o = {}) => ({ id: 'call_0000000a', at: min(9), kind: 'spawn', state, endedAt: min(2), result: '评分表已更新', from: { agent: 'claude', sid: sid('p9') }, to: { agent: 'codex', sid: sid('z1') }, dir: 'out', ...o });
  for (const state of ['done', 'collected']) {
    const r = outRow(view, [call(state)], { agent: 'codex', sessionId: sid('z1'), title: '更新评分表' });
    assert.deepEqual([r.src, r.st, r.result, r.t0, r.title, r.agent, r.id], ['calls', 'seen', '评分表已更新', min(2), '更新评分表', 'codex', 'out:codex:' + sid('z1')]);
  }
  for (const state of ['failed', 'stopped', 'refused']) assert.deepEqual([outRow(view, [call(state)], { agent: 'codex', sessionId: sid('z1') }).st], ['err']);
  // 台账里是发给本会话的那一条（dir: 'in'）、或还没结束的：不算
  assert.equal(outRow(view, [call('done', { dir: 'in' })], { agent: 'codex', sessionId: sid('z1') }).src, 'none');
  assert.equal(outRow(view, [call('running')], { agent: 'codex', sessionId: sid('z1') }).src, 'none');
  assert.equal(outRow(view, [call('done', { to: { agent: 'agy', sid: sid('z1') } })], { agent: 'codex', sessionId: sid('z1') }).src, 'none', '同 id 别家的会话');
  // 页面给的提示（数据层没连上时不比现在差）
  const busy = outRow(null, [call('running')], { agent: 'codex', sessionId: sid('z1'), title: '更新评分表', hint: { busy: true } });
  assert.deepEqual([busy.src, busy.st, busy.step], ['hint', 'run', null]);
  const wait = outRow(null, null, { agent: 'claude', sessionId: sid('z2'), hint: { busy: true, pending: true } });
  assert.deepEqual([wait.src, wait.st, wait.need.kind], ['hint', 'need', 'pending']);
  // 都没有：只有标志与标题
  const bare = outRow(null, null, { agent: 'agy', sessionId: '', title: '还没拿到会话 id' });
  assert.deepEqual([bare.src, bare.st, bare.title, bare.sessionId, bare.id], ['none', 'idle', '还没拿到会话 id', '', 'out:agy:#0']);
  // 一张卡里每一行的 id 唯一：同一家、还没拿到会话 id、标题也相同的两行，按它们在卡里的序号分开
  const twins = [0, 1, 2].map((key) => outRow(null, null, { agent: 'agy', sessionId: '', title: '同名任务', key, hint: key === 2 ? { busy: true } : null }));
  assert.deepEqual(twins.map((r) => r.id), ['out:agy:#0', 'out:agy:#1', 'out:agy:#2']);
  assert.equal(new Set(twins.map((r) => r.id)).size, 3);
  // 有会话 id 的行按会话走，与序号无关
  assert.equal(outRow(null, null, { agent: 'agy', sessionId: sid('z9'), title: '同名任务', key: 5 }).id, 'out:agy:' + sid('z9'));
});

test('不活动的组进了页内视图：头行与成员都是没在跑的状态，组默认状态照 fold 走；主页那份视图不受影响', () => {
  const done = trio({ live: ['idle', 'idle', 'idle'], reported: [true, true, true] });
  const recents = [recent('claude', 'p1', { ws: KEY.bb, title: '为主页添加协作通览', text: '3 项已交付', at: min(1), unread: false })];
  const { view } = pv({ idle: { rev: 1, list: [done] }, recents });
  assert.deepEqual([view.sess[ref('claude', 'p1')].st, view.sess[ref('codex', 'm1')].st], ['seen', 'seen']);
  assert.deepEqual(view.gmeta[G1], { live: false, fold: null, space: KEY.bb, spaceKey: '', cwd: KEY.bb, lastAt: min(4) });
  // 主页那份只喂活动的组：这个组不在里面，协作空间仍是空着的
  const home = deriveView({ workspaces: [BB, MR], recent: recents, groups: [], now: T0 });
  assert.deepEqual([Object.keys(home.groups), home.spaces.find((s) => s.id === KEY.bb).live], [[], false]);
});

test('住在别处的成员（维护者 12-10）：组在 Model Ratings，一名成员在 bridge build 里跑、一名在组的子目录里——前者认得出、后者不算', () => {
  const MRC = collabWs(KEY.mr, 'Model Ratings', { projects: { claude: { id: 'proj_mr', name: 'Model Ratings' } } });
  const far = member('claude', 'm1', { live: 'idle', reported: true });
  far.cwd = 'D:/Notes/bridge build';
  const near = member('codex', 'm2', { live: 'idle', reported: true });
  near.cwd = 'D:/Notes/model ratings/sub';
  const nocwd = member('agy', 'm3', { live: 'idle', reported: false });
  const g = group(G1, KEY.mr, { agent: 'claude', id: 'p1' }, [far, near, nocwd], { goal: '评测' });
  const { view } = pv({ workspaces: [BB, MRC], active: [g] });
  const G = view.groups[G1];
  assert.equal(groupHome(view, G, [BB, MRC]).name, 'Model Ratings', '组所在的协作空间：照总览里的名字');
  assert.deepEqual(memberAway(view, G, ref('claude', 'm1'), [BB, MRC]), { key: KEY.bb, path: BB.path, name: 'bridge build' }, '住在别的工作空间：给那个空间');
  assert.equal(memberAway(view, G, ref('codex', 'm2'), [BB, MRC]), null, '在组的协作空间目录里面（子目录）：不算');
  assert.equal(memberAway(view, G, ref('agy', 'm3'), [BB, MRC]), null, '服务端还没补目录：认不出，照旧');
  const a = awayOf(view, { agent: 'claude', sessionId: sid('m1'), workspaces: [BB, MRC] });
  assert.equal(a.G.id, G1);
  assert.equal(a.home.name, 'Model Ratings');
  assert.deepEqual([a.done, a.total], [2, 3]);
  assert.equal(awayOf(view, { agent: 'claude', sessionId: sid('zz'), workspaces: [BB, MRC] }), null, '不在任何组里：不带标记');
});

// —— 归档的组：不成块，它的会话在侧栏里也不出现（12-15）——
test('splitArchived：归档的组（含 auto）拆出去、会话记成 agent:id；在跑的归档组留着', () => {
  const list = [
    { id: 'grp_a', archived: false, planner: { agent: 'claude', sessionId: 'c1' }, members: [] },
    { id: 'grp_b', archived: 'auto', active: false, planner: { agent: 'claude', sessionId: 'c2' }, members: [{ agent: 'agy', sessionId: 'g1' }, { agent: 'agy', sessionId: '' }] },
    { id: 'grp_c', archived: true, active: true, planner: { agent: 'codex', sessionId: 'x1' }, members: [] },
    null,
  ];
  const r = splitArchived(list);
  assert.deepEqual(r.list.map((g) => g.id), ['grp_a', 'grp_c']);
  assert.deepEqual([...r.shelved].sort(), ['agy:g1', 'claude:c2']);
});

test('pagePlan：协作空间里归档组的会话进 hidden、当前打开的那条留着；不是协作空间的文件夹不动', () => {
  const W = [{ key: 'e:/ty', path: 'E:\TY', collab: { agents: null }, projects: { claude: { id: 'p1' } } }];
  const shelved = new Set(['claude:c2', 'claude:c3', 'agy:c4']);
  const folders = [{ id: 'p1', path: 'E:\TY', ids: ['c1', 'c2', 'c3', 'c4'] }, { id: 'p9', path: 'E:\other', ids: ['c2'] }];
  const [a, b] = pagePlan(null, W, { agent: 'claude', folders, shelved, current: 'c3' });
  assert.ok(a.space);
  assert.deepEqual([...a.hidden], ['c2']);
  assert.equal(b.space, null);
  assert.equal(b.hidden.size, 0);
  assert.deepEqual(arrangeRows(a, folders[0].ids.map((id) => ({ id }))).map((x) => x.key), ['c1', 'c3', 'c4']);
});

// —— 会话列表自带的组信息（维护者 12-15：协作空间里不许先显示成父子会话树）——
test('seedOf / seedSpaces / withSeedSpaces / seedExtra / shelvedOf / inAnyGroup', async () => {
  const { seedOf, seedSpaces, withSeedSpaces, seedExtra, shelvedOf, inAnyGroup } = await import('./pagesCore.js');
  const G = { ...group('grp_000000e1', KEY.bb, { agent: 'claude', id: 'p1' }, [member('agy', 'a1')], { lastAt: min(5), createdAt: min(50) }), space: 'D:\Notes\bridge build', spaceKey: KEY.bb, spaceName: 'bridge build', spaceAgents: ['claude', 'agy'] };
  const newer = { ...G, lastAt: min(1), goal: '新' };
  const seed = seedOf([
    { agent: 'claude', items: [{ id: sid('p1'), collab: { gid: G.id, role: 'planner', group: G } }, { id: sid('z1'), collab: { gid: 'grp_000000e2', shelved: true } }, { id: sid('n1') }, null] },
    { agent: 'agy', items: [{ sessionId: sid('a1'), collab: { gid: G.id, role: 'member', group: newer } }], idOf: (s) => s.sessionId },
  ]);
  assert.deepEqual([...seed.sess], [[ref('claude', 'p1'), { gid: G.id, role: 'planner' }], [ref('agy', 'a1'), { gid: G.id, role: 'member' }]]);
  assert.deepEqual([...seed.shelved], [ref('claude', 'z1')]);
  assert.equal(seed.groups.get(G.id).goal, '新', '同一个组取最近有动静的那份摘要');
  assert.deepEqual(seed.spaces.map((w) => [w.key, w.path, w.name, w.collab.agents]), [[KEY.bb, 'D:\Notes\bridge build', 'bridge build', ['claude', 'agy']]]);
  assert.deepEqual(seedSpaces([{ space: '' }, null]), []);
  // 文件夹按路径认得出来；agy 参与、codex 不参与（名单里没有）
  const wsList = withSeedSpaces([MR], seed.spaces, false);
  assert.equal(spaceOfFolder(wsList, 'claude', { path: 'D:\Notes\bridge build' }).key, KEY.bb);
  assert.equal(spaceOfFolder(wsList, 'codex', { path: 'D:\Notes\bridge build' }), null);
  assert.deepEqual(withSeedSpaces([MR], seed.spaces, true), [MR], '总览到了只认总览');
  assert.deepEqual(withSeedSpaces([BB], seed.spaces, false), [BB], '总览（缓存）里已经有同一个空间');
  // 要补进视图的组
  assert.deepEqual(seedExtra(seed, { known: new Set() }).map((g) => g.id), [G.id], '还没真取到过完整列表：都补');
  assert.deepEqual(seedExtra(seed, { known: new Set([G.id]) }), [], '组表里已经有');
  assert.deepEqual(seedExtra(seed, { known: new Set(), full: new Set(), since: min(10) }), [], '完整列表（之后取的）里没有：当它没了');
  assert.deepEqual(seedExtra(seed, { known: new Set(), full: new Set(), since: min(60) }).map((g) => g.id), [G.id], '完整列表之后才建的组：补');
  assert.deepEqual(seedExtra(seed, { known: new Set(), full: new Set([G.id]), since: min(60) }), [], '完整列表里有（比如归档了）：以它为准');
  // 要藏的会话：两份并起来，画在块里的组的会话不藏
  assert.deepEqual([...shelvedOf(new Set(['claude:a']), seed.shelved, [])].sort(), ['claude:a', ref('claude', 'z1')]);
  assert.deepEqual([...shelvedOf(new Set(), new Set([ref('claude', 'p1')]), [G])], []);
  // 在不在组里：会话列表的标记，或视图里那一行有组
  const view = deriveView({ workspaces: [BB], groups: [G], now: T0 });
  assert.deepEqual([inAnyGroup(null, seed, 'claude', sid('p1')), inAnyGroup(null, seed, 'claude', sid('z1')), inAnyGroup(null, seed, 'claude', sid('n1')),
    inAnyGroup(view, null, 'agy', sid('a1')), inAnyGroup(view, null, 'agy', sid('zz')), inAnyGroup(view, seed, 'claude', '')], [true, true, false, true, false, false]);
});

test('整组操作：有会话在跑、在等才出暂停；暂停着的出继续；项目对话的组与没有动静的组不出', () => {
  const mk = (id, n, o = {}, live = 'idle') => ({ ...group(id, KEY.bb, { agent: 'claude', id: 'p' + n }, [member('codex', 'm' + n, { live, reported: live === 'idle' })]), ...o });
  const { view } = pv({ active: [mk('grp_1', 1, {}, 'working'), mk('grp_2', 2), mk('grp_3', 3, { paused: true, pausedAt: T0 }), mk('grp_4', 4, { kind: 'project', paused: true })] });
  assert.deepEqual(['grp_1', 'grp_2', 'grp_3', 'grp_4', 'nope'].map((g) => groupAct(view, view.groups[g])), ['pause', '', 'resume', '', '']);
  assert.equal(chipState(view, { agent: 'codex', sessionId: sid('m3') }).paused, true);
  assert.equal('paused' in chipState(view, { agent: 'codex', sessionId: sid('m1') }), false);
});

test('入组 / 退组：同一空间里没归档、有规划者的组才列；在组里的、有父会话的、dimensio 会话不能加入；加入进来的才能退', () => {
  const g = (id, n, o = {}, agent = 'claude', ms = []) => ({ ...group(id, KEY.bb, { agent, id: 'p' + n }, ms), ...o });
  const joined = member('codex', 'j1', { via: 'joined', reported: true });
  const list = [g('grp_old', 1, { lastAt: min(90) }, 'claude', [joined, member('codex', 'j2', { reported: true })]), g('grp_new', 2, { lastAt: min(5) }), g('grp_proj', 3, { kind: 'project' }),
    g('grp_dim', 4, {}, 'dimensio'), g('grp_auto', 5, { archived: 'auto' }), { ...group('grp_far', KEY.mr, { agent: 'claude', id: 'p6' }), space: KEY.mr }];
  const live = g('grp_live', 7, { lastAt: min(50) });
  const { view } = pv({ active: [live], idle: { rev: 1, list } });
  const ops = (o) => { const r = sessionGroupOps(view, { agent: 'claude', sessionId: sid('x1'), space: BB, ...o }); return [r.join.map((G) => G.id), r.leave, r.group && r.group.id]; };
  assert.deepEqual(ops(), [['grp_live', 'grp_new', 'grp_old'], false, null]);
  for (const o of [{ space: null }, { placed: true }, { parent: true }, { agent: 'dimensio' }, { sessionId: '' }]) assert.deepEqual(ops(o)[0], [], JSON.stringify(o));
  assert.deepEqual(ops({ agent: 'codex', sessionId: sid('j1') }), [[], true, 'grp_old']);
  assert.deepEqual(ops({ agent: 'codex', sessionId: sid('j2') }), [[], false, 'grp_old'], '规划者派出去的不能退');
});

test('冷启动缓存的组表：等网络恢复也算「此刻」的状态，抹掉；暂停照存', () => {
  const g = { ...group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [{ ...member('codex', 'm1'), offline: true }]), paused: true, pausedAt: T0 };
  const [s] = stillGroups([g]);
  assert.deepEqual(['offline' in s.members[0], s.members[0].live, s.paused], [false, 'idle', true]);
});
