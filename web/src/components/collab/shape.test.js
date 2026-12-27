// node --test web/src/components/collab/shape.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { homeSpaces, treeItems, FOLD_AT, lineOf, rowForm, groupHead, canAdd, calmOf, groupRank, stackGroups, homeStacks, frontLineOf, teamOf, planLines, metaKindOf } from './shape.js';

const space = (id, o = {}) => ({ id, name: id, path: '', collab: true, temp: false, open: true, groups: [], loose: [], stats: null, live: false, ...o });
const ids = (list) => list.map((sp) => sp.id);
// 一份最小的视图：sess 里每行只要 st，组只要 planner / members
function homeView() {
  const sess = {}, groups = {};
  const put = (id, st, o = {}) => { sess[id] = { id, st, role: null, step: null, ...o }; return id; };
  const grp = (gid, ws, planner, members) => { groups[gid] = { id: gid, ws, planner, members, progress: { done: 0, total: members.length } }; return gid; };
  put('p1', 'bg', { role: 'planner', step: { k: 'wait', t: '', w: 'reports' } });
  put('m1', 'run', { role: 'member' }); put('m2', 'need', { role: 'member' }); put('m3', 'seen', { role: 'member' });
  put('l1', 'run'); put('l2', 'done'); put('l3', 'err'); put('p2', 'done', { role: 'planner' });
  grp('g1', 'bb', 'p1', ['m1', 'm2', 'm3']);
  grp('g2', 'sci', 'p2', []);
  return {
    sess, groups,
    spaces: [
      space('bb', { groups: ['g1'], loose: ['l1', 'l2'], live: true }),            // 协作空间：一个活动的组 + 两条普通会话
      space('idle'),                                                               // 空着的协作空间（原来只剩名字和「＋」）
      space('mr', { collab: false, loose: ['l3'], live: true }),                  // 没开协作、有会话在跑
      space('sci', { groups: ['g2', 'gone'], live: true }),                        // 组表里有一个视图里已经没有的组
      space('tmp', { collab: false, temp: true, loose: ['l2'], live: true }),      // 临时对话
    ],
  };
}

test('主页只画正在协作的协作空间：有活动工作组的工作空间，组外的会话、空着的协作空间、没开协作的、临时对话都不出现', () => {
  const v = homeView();
  const out = homeSpaces(v);
  assert.deepEqual(ids(out), ['bb', 'sci']);
  assert.deepEqual(out.map((sp) => [sp.groups, sp.loose, sp.live]), [[['g1'], [], true], [['g2'], [], true]], '只剩工作组；视图里没有的组不算');
  // 卡头计数只数组里的行：规划者在等回报不算运行中，成员 1 运行中、1 待处理；两条普通会话不再算进来
  assert.deepEqual(out[0].stats, { run: 1, need: 1, done: 0, err: 0, total: 4, active: true });
  assert.deepEqual(out[1].stats, { run: 0, need: 0, done: 1, err: 0, total: 1, active: true });
  // 视图本身不动（数据层的「看过」、页内视图、动效还认散会话）
  assert.deepEqual(v.spaces[0].loose, ['l1', 'l2']);
  assert.equal(v.spaces.length, 5);
  assert.notEqual(out[0], v.spaces[0]);
});

test('没有工作组在活动时什么都不画；空视图、坏视图是空的', () => {
  assert.deepEqual(homeSpaces(null), []);
  assert.deepEqual(homeSpaces({ spaces: [] }), []);
  assert.deepEqual(homeSpaces({ spaces: [space('a'), space('m', { collab: false, loose: ['x'], live: true })], groups: {}, sess: { x: { id: 'x', st: 'run' } } }), []);
});

const row = (id, st) => ({ id, st });
function grp(n, seen, extra = []) {
  const members = [], sess = {};
  for (let i = 0; i < n; i++) { const id = 'm' + i; members.push(id); sess[id] = row(id, i < seen ? 'seen' : 'run'); }
  for (const [id, st] of extra) { members.push(id); sess[id] = row(id, st); }
  return { view: { spaces: [], groups: {}, sess }, G: { id: 'g', members } };
}
const show = (items) => items.map((it) => (it.fold ? `fold:${it.n}:${it.open ? '开' : '收'}` : it.sid));

test(`调用树：成员不超过 ${FOLD_AT} 个逐个列（先后同 byUrgency）`, () => {
  const { view, G } = grp(8, 5);
  assert.deepEqual(show(treeItems(view, G)), ['m5', 'm6', 'm7', 'm0', 'm1', 'm2', 'm3', 'm4']);
});

test('调用树：成员多于 8 个时已回报的收成一行，落在它们原来那一段的位置（没动静的仍排在后面）；点开后逐个列在它下面', () => {
  const { view, G } = grp(9, 5, [['need', 'need'], ['idle', 'idle']]);
  assert.deepEqual(show(treeItems(view, G)), ['need', 'm5', 'm6', 'm7', 'm8', 'fold:5:收', 'idle']);
  const open = treeItems(view, G, true);
  assert.deepEqual(show(open), ['need', 'm5', 'm6', 'm7', 'm8', 'fold:5:开', 'm0', 'm1', 'm2', 'm3', 'm4', 'idle']);
  assert.equal(new Set(open.map((it) => it.key)).size, open.length, '键不重复');
});

test('调用树：只有一名已回报的不折；视图里没有的成员不画', () => {
  const { view, G } = grp(10, 1);
  G.members.push('gone');
  const items = treeItems(view, G);
  assert.ok(items.every((it) => !it.fold));
  assert.equal(items.length, 10);
});

// —— 一行排成什么样 ——
const sessRow = (st, o = {}) => ({ id: 'x', st, need: null, step: null, result: '', ...o });

test('第二行画什么：待处理 / 已完成 / 失败带标签；在跑的是活动图形加对象；已回报与没有动静的没有第二行', () => {
  const N = { named: false };
  assert.deepEqual(lineOf(sessRow('need', { need: { kind: 'permission', text: 'git push', mono: true } })), { tag: 'permission', k: '', text: 'git push', mono: true, ...N });
  assert.deepEqual(lineOf(sessRow('need', { need: { kind: 'question', text: '配音选用哪一版？', mono: false } })), { tag: 'question', k: '', text: '配音选用哪一版？', mono: false, ...N });
  assert.deepEqual(lineOf(sessRow('need', { need: { kind: 'vacant', text: '' } })), { tag: 'vacant', k: '', text: '', mono: false, ...N });
  assert.deepEqual(lineOf(sessRow('done', { result: '评分表已更新' })), { tag: 'done', k: '', text: '评分表已更新', mono: false, ...N });
  assert.deepEqual(lineOf(sessRow('err', { result: '模型服务连接失败' })), { tag: 'err', k: '', text: '模型服务连接失败', mono: false, ...N });
  assert.deepEqual(lineOf(sessRow('run', { step: { k: 'shell', t: 'npm test', mono: true, w: 'tool' } })), { tag: '', k: 'shell', text: 'npm test', mono: true, ...N });
  assert.deepEqual(lineOf(sessRow('run', { step: { k: '', t: '思考中', mono: false, w: 'think' } })), { tag: '', k: '', text: '思考中', mono: false, ...N });
  assert.deepEqual(lineOf(sessRow('run', { step: { k: 'nope', t: 'Generating slide deck', mono: false } })), { tag: '', k: '', text: 'Generating slide deck', mono: false, ...N }, '认不出的类型不带图形');
  assert.equal(lineOf(sessRow('run')), null, '在跑、这会儿还没有活动');
  assert.equal(lineOf(sessRow('run', { step: { k: '', t: '', mono: false } })), null, '既没有图形也没有文字');
  assert.equal(lineOf(sessRow('seen', { result: '3 项已交付' })), null, '已回报 / 已读：结果摘要不在第二行重复');
  assert.equal(lineOf(sessRow('idle')), null);
  assert.equal(lineOf(null), null);
});

test('有图形、对象却是空的：标成 named，由界面在图形后面写这一类活动的名称（不用等宽）；有对象时照旧只写对象', () => {
  // 规划者写看板（collab.board_set）、Codex「更新计划」：数据层给的就是 { k: 'plan', t: '' }
  assert.deepEqual(lineOf(sessRow('run', { step: { k: 'plan', t: '', mono: false, w: 'tool' } })), { tag: '', k: 'plan', text: '', mono: false, named: true });
  for (const k of ['shell', 'edit', 'read', 'search', 'view', 'plan', 'wait']) {
    assert.deepEqual(lineOf(sessRow('run', { step: { k, t: '', mono: true } })), { tag: '', k, text: '', mono: false, named: true }, k);
    assert.equal(lineOf(sessRow('run', { step: { k, t: 'x', mono: false } })).named, false, k + ' 有对象');
  }
  // 等回报的规划者、后台任务：数没数到都算有图形
  assert.equal(lineOf(sessRow('bg', { step: { k: 'wait', t: '', mono: false, w: 'reports' } })).named, true);
  assert.deepEqual(lineOf(sessRow('bg', { step: { k: 'wait', t: '等待 2 项回报', mono: false, w: 'reports' } })), { tag: '', k: 'wait', text: '等待 2 项回报', mono: false, named: false });
});

test('排成几行：成员已回报 / 没动静是小一号的单行；工作组头行已读 / 没动静、又没有第二行可画时收成单行；别的都是两行', () => {
  for (const st of ['seen', 'idle']) {
    assert.equal(rowForm(sessRow(st), false), 'compact');
    assert.equal(rowForm(sessRow(st), true), 'single');
    assert.equal(rowForm(sessRow(st, { result: '3 项已交付，2 处契约待确认' }), true), 'single', '结果摘要不算第二行的内容');
    assert.equal(rowForm(sessRow(st, { step: { k: 'wait', t: '等待 1 项回报', mono: false } }), true), 'full', '有内容时照旧两行');
  }
  for (const st of ['run', 'bg', 'need', 'done', 'err']) {
    assert.equal(rowForm(sessRow(st), true), 'full', `头行 ${st}`);
    assert.equal(rowForm(sessRow(st), false), 'full', `成员 ${st}`);
  }
  assert.equal(rowForm(sessRow('run'), true), 'full', '在跑的行这会儿没有活动也留着第二行（行高不跟着活动一秒一变）');
  assert.equal(rowForm(null, true), 'full');
});

test('工作组头行的右侧：有成员行才出收起箭头与「已回报 / 派出」；成员都已不在时两样都不出', () => {
  const view = { spaces: [], sess: { p: sessRow('run'), a: sessRow('seen'), b: sessRow('run') }, groups: {} };
  const G = (members, done, total) => ({ id: 'g', planner: 'p', members, progress: { done, total } });
  assert.deepEqual(groupHead(view, G(['a', 'b'], 1, 2)), { rows: 2, toggle: true, progress: '1/2', finished: false });
  assert.deepEqual(groupHead(view, G(['a', 'gone'], 1, 2)), { rows: 1, toggle: true, progress: '1/2', finished: false }, '还剩一行：照旧');
  assert.deepEqual(groupHead(view, G(['gone1', 'gone2'], 0, 2)), { rows: 0, toggle: false, progress: '', finished: false }, '派出过两个、会话都不在了：不出箭头，也不出「0/2」');
  assert.deepEqual(groupHead(view, G([], 0, 0)), { rows: 0, toggle: false, progress: '', finished: false }, '还没派过活');
  assert.deepEqual(groupHead(view, G(['a'], 0, 0)), { rows: 1, toggle: true, progress: '', finished: false }, '有行可收就出箭头；派出数是 0 时不写「0/0」');
  assert.deepEqual(groupHead(view, null), { rows: 0, toggle: false, progress: '', finished: false });
  assert.deepEqual(groupHead(view, G(['a', 'b'], 2, 2)), { rows: 2, toggle: true, progress: '2/2', finished: true }, '都已回报：页内头行平时不写「2/2」（维护者 12-10）');
});

test('卡头的「＋」：开了协作、而且协作功能连上了才出', () => {
  assert.equal(canAdd({ collab: true }, true), true);
  assert.equal(canAdd({ collab: true }, false), false, '冷启动靠首帧缓存先画出名字的那一小段');
  assert.equal(canAdd({ collab: false }, true), false);
  assert.equal(canAdd(null, true), false);
});

test('动效演不演：系统的「减少动态效果」与用户关了转场，任一成立就不演', () => {
  assert.equal(calmOf(false, { noEnterAnim: false }), false);
  assert.equal(calmOf(true, { noEnterAnim: false }), true);
  assert.equal(calmOf(false, { noEnterAnim: true }), true, '只看系统设置会漏掉这一种');
  assert.equal(calmOf(true, { noEnterAnim: true }), true);
  assert.equal(calmOf(false, null), false);
});

// —— 一个项目组一块（2026-12）——
function stackView() {
  const sess = {}, groups = {};
  const put = (id, st, o = {}) => { sess[id] = { id, st, role: null, step: null, agent: 'claude', ...o }; return id; };
  const grp = (gid, ws, planner, members) => { groups[gid] = { id: gid, ws, planner, members, progress: { done: 0, total: members.length } }; return gid; };
  put('pa', 'run', { role: 'planner', step: { k: 'edit', t: 'a.js', mono: true } });                 // 在跑、没有成员
  put('pb', 'bg', { role: 'planner', step: { k: 'wait', t: '等待 2 项回报', w: 'reports' } });        // 等回报，成员里有一个待批准
  put('b1', 'run', { role: 'member', agent: 'codex', step: { k: 'shell', t: 'npm test', mono: true } });
  put('b2', 'need', { role: 'member', agent: 'agy', need: { kind: 'permission', text: 'rm -rf dist', mono: true } });
  put('pc', 'seen', { role: 'planner' });                                                            // 已读
  put('pd', 'done', { role: 'planner', result: '已修复' });                                           // 另一个空间：已完成未读，成员失败
  put('d1', 'err', { role: 'member', agent: 'codex', result: '编译失败' });
  for (let i = 0; i < 8; i++) put('x' + i, i === 5 ? 'err' : 'seen', { role: 'member' });
  put('pe', 'run', { role: 'planner' });
  grp('ga', 'bb', 'pa', []); grp('gb', 'bb', 'pb', ['b1', 'b2']); grp('gc', 'bb', 'pc', []);
  grp('gd', 'sci', 'pd', ['d1']);
  grp('ge', 'lab', 'pe', ['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7']);
  return { sess, groups, spaces: [space('bb', { groups: ['ga', 'gb', 'gc'] }), space('empty'), space('sci', { groups: ['gd'] }), space('lab', { groups: ['ge'] })] };
}

test('一叠里最急的在最前：一个组有多急 = 组里最急的那一行；同样急的照视图里的先后', () => {
  const v = stackView();
  assert.deepEqual(['ga', 'gb', 'gc', 'gd', 'ge'].map((g) => groupRank(v, v.groups[g])), [2, 0, 5, 1, 1]);
  assert.deepEqual(stackGroups(v, v.spaces[0]).map((G) => G.id), ['gb', 'ga', 'gc'], '成员待批准的组排到在跑的组前面');
  // 一叠叠之间同理；空着的协作空间不成一叠；同样急（都是失败）的照视图里的先后
  assert.deepEqual(homeStacks(v).map((x) => [x.sp.id, x.groups.map((G) => G.id)]), [['bb', ['gb', 'ga', 'gc']], ['sci', ['gd']], ['lab', ['ge']]]);
  assert.equal(groupRank(null, null), 9);
  assert.deepEqual(homeStacks(null), []);
});

test('块的第二行写谁的：规划者自己待处理 / 失败 / 已完成写自己的；否则成员里最急的待处理 / 失败；都没有写规划者在做什么', () => {
  const v = stackView();
  assert.deepEqual(frontLineOf(v, v.groups.ga), { tag: '', k: 'edit', text: 'a.js', mono: true, named: false, from: '' });
  assert.deepEqual(frontLineOf(v, v.groups.gb), { tag: 'permission', k: '', text: 'rm -rf dist', mono: true, named: false, from: 'agy' }, '成员待批准：写它的，带它是哪一家');
  assert.equal(frontLineOf(v, v.groups.gc), null, '已读的规划者、没有成员：没有第二行');
  assert.deepEqual(frontLineOf(v, v.groups.gd), { tag: 'done', k: '', text: '已修复', mono: false, named: false, from: '' }, '规划者自己已完成：写它自己的，不被成员的失败盖掉');
  assert.equal(frontLineOf(v, v.groups.ge).from, 'claude');
  assert.equal(frontLineOf(v, { planner: 'nope', members: [] }), null);
});

test('块底那一排成员：按轮到谁排，最多 6 个，排不下的给个数', () => {
  const v = stackView();
  assert.deepEqual(teamOf(v, v.groups.gb), { list: [v.sess.b2, v.sess.b1], more: 0 });
  const t8 = teamOf(v, v.groups.ge);
  assert.deepEqual([t8.list.length, t8.more, t8.list[0].id], [6, 2, 'x5'], '失败的那个排在最前');
  assert.deepEqual(teamOf(v, v.groups.ga), { list: [], more: 0 });
  assert.deepEqual(teamOf(v, { members: ['gone'] }), { list: [], more: 0 }, '会话已经不在的成员不画');
});

test('看板里的计划在详情卡上的摘要：前几行，去掉标题号 / 列表号 / 加粗记号，认出任务勾没勾', () => {
  const plan = '# 第一阶段\r\n\r\n- [x] 拆 **引擎**\n- [ ] 接 `Home.svelte`\n1. 跑测试\n> 备注\n2、收尾\n\n最后一行';
  assert.deepEqual(planLines(plan, 4), {
    lines: [{ text: '第一阶段', check: null }, { text: '拆 引擎', check: true }, { text: '接 Home.svelte', check: false }, { text: '跑测试', check: null }],
    more: 3,
  });
  assert.deepEqual(planLines(plan, 10).lines.slice(4).map((x) => x.text), ['备注', '收尾', '最后一行']);
  assert.deepEqual(planLines(''), { lines: [], more: 0 });
  assert.deepEqual(planLines(null), { lines: [], more: 0 });
  assert.deepEqual(planLines('  \n- \n**x**'), { lines: [{ text: '-', check: null }, { text: 'x', check: null }], more: 0 });
});

test('组员的答复、暂停、断网：第二行与右侧一栏', () => {
  const ask = { st: 'seen', todo: 'ask', answer: '选 A 还是 B？' };
  assert.deepEqual([rowForm(ask), lineOf(ask).tag, lineOf(ask).text, metaKindOf(ask)], ['full', 'ask', '选 A 还是 B？', 'back']);
  assert.equal(lineOf({ st: 'run', todo: 'ask', answer: 'x', step: { k: 'shell', t: 'npm test' } }).k, 'shell', '正在跑：第二行写它在做什么');
  assert.equal(lineOf({ st: 'bg', todo: 'ask', answer: 'x', step: { k: 'wait', t: '后台长时间无进展', bgPhase: 'stalled' } }).text, '后台长时间无进展', '停滞提示不被盖掉');
  assert.deepEqual([rowForm({ st: 'seen', todo: 'deliver' }), metaKindOf({ st: 'seen', todo: 'deliver' })], ['compact', 'back']);
  assert.deepEqual([metaKindOf({ st: 'bg', todo: 'deliver', t0: 1 }), metaKindOf({ st: 'seen' })], ['time', 'check']);
  assert.deepEqual([rowForm({ st: 'paused' }), metaKindOf({ st: 'paused', t0: 1 })], ['compact', 'pause']);
  const P = { st: 'paused', t0: 1, step: { k: 'pause', t: '已暂停', w: 'paused' } };
  assert.deepEqual([rowForm(P, true), lineOf(P).k, metaKindOf(P, { lead: true, progress: '1/3', page: true })], ['full', 'pause', 'prog']);
});
