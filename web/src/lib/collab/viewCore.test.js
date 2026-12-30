// 主页通览的视图模型（lib/collab/viewCore.js）：状态映射逐行、归属、稳定键、排序、计数与分段、看过、动效事件、「新行等一等」。
// 数据用回放台的造数据工具（web/scripts/collab-qa/make.mjs，形状照服务端）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveView, diffFx, seenRefsFor, byUrgency, spaceStats, segsOf, groupProgress, rowsOf, findRow, holdNewRefs, awaitingReports,
  EMPTY_VIEW, HOLD_MS, SPAWN_GAP_MS, TEMP_SPACE,
} from './viewCore.js';
import { MIN_DWELL_MS } from './stepCore.js';
import { RELAY_NOTE } from './envelope.js';
import { KEY, T0, ws, collabWs, run, recent, member, group, step, ref } from '../../../scripts/collab-qa/make.mjs';

const BB = collabWs(KEY.bb, 'bridge build');
const MR = ws(KEY.mr, 'Model Ratings');
const TMP = ws(KEY.tmp, '临时对话', { temp: true });
const base = (o = {}) => ({ workspaces: [BB, MR, TMP], runs: [], recent: [], groups: [], now: T0, fold: { spaces: {}, groups: {} }, ...o });
const row = (v, agent, id) => v.sess[ref(agent, id)];

test('空输入：没有工作空间、没有行', () => {
  const v = deriveView({});
  assert.deepEqual(v.spaces, []);
  assert.deepEqual(v.sess, {});
  assert.deepEqual(v.groups, {});
  assert.equal(v.count, 0);
  assert.deepEqual(deriveView({ workspaces: [MR, TMP], now: T0 }).spaces, [], '没开协作、也没有会话的工作空间不出现');
  assert.deepEqual(EMPTY_VIEW.spaces, []);
});

test('开了协作的工作空间没有会话也出现：只有名字，不 live', () => {
  const v = deriveView(base());
  assert.deepEqual(v.spaces.map((s) => [s.id, s.name, s.collab, s.live, s.open]), [[KEY.bb, 'bridge build', true, false, true]]);
  assert.deepEqual(v.spaces[0].stats, { run: 0, need: 0, done: 0, err: 0, total: 0, active: false });
});

test('在 runs 里的行：need 非空 → need；background → bg；其余 → run', () => {
  const v = deriveView(base({ runs: [
    run('codex', 'a1', { ws: KEY.mr, title: '更新评分表', need: { kind: 'permission', text: '运行 git push？' } }),
    run('agy', 'a2', { ws: KEY.mr, title: '录制演示', need: { kind: 'question', text: '配音选用哪一版？' } }),
    run('claude', 'a3', { ws: KEY.mr, title: '计划', need: { kind: 'plan', text: '批准计划？' } }),
    run('claude', 'a4', { ws: KEY.mr, title: '另开会话', need: { kind: 'offer', text: '提议新开会话' } }),
    run('claude', 'a5', { ws: KEY.mr, title: '等别的会话', need: { kind: 'peer', text: '有一条消息待确认' } }),
    run('claude', 'a6', { ws: KEY.mr, title: '后台任务', state: 'background', bg: 2, subagents: 1 }),
    run('claude', 'a7', { ws: KEY.mr, title: '修掉帧', step: step('tool', 'Read：wallpaper/moondust.js') }),
  ] }));
  assert.deepEqual([row(v, 'codex', 'a1').st, row(v, 'codex', 'a1').need.kind, row(v, 'codex', 'a1').need.text], ['need', 'permission', '运行 git push？']);
  assert.equal(row(v, 'codex', 'a1').need.mono, false, '只有题面（没有命令原文）时不用等宽');
  assert.equal(row(v, 'agy', 'a2').need.kind, 'question');
  assert.equal(row(v, 'claude', 'a3').need.kind, 'permission', 'plan 归待批准');
  assert.equal(row(v, 'claude', 'a4').need.kind, 'question', 'offer 归待回复');
  assert.equal(row(v, 'claude', 'a5').need.kind, 'permission', 'peer 归待批准');
  assert.deepEqual(row(v, 'claude', 'a6').step, { k: 'wait', t: '3 项后台任务', mono: false, w: 'bg', n: 3 });
  assert.equal(row(v, 'claude', 'a6').st, 'bg');
  // 后台态、计数是 0：图形不变，文字是「后台运行中」（不让界面回落成「等待」）
  const z = deriveView(base({ runs: [run('claude', 'a8', { ws: KEY.mr, state: 'background' })] }));
  assert.deepEqual(row(z, 'claude', 'a8').step, { k: 'wait', t: '后台运行中', mono: false, w: 'bg', n: 0 });
  assert.deepEqual(row(v, 'claude', 'a7').step, { k: 'read', t: 'moondust.js', mono: true, w: 'tool' });
  assert.equal(row(v, 'claude', 'a7').st, 'run');
  assert.equal(row(v, 'claude', 'a7').role, null);
  assert.equal(row(v, 'claude', 'a7').group, null);
});

test('后台阶段与停滞不是最终回报：服从服务端判定，时长和进度不因重连或进展恢复而重置', () => {
  const g = group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { live: 'background' }), member('agy', 'm2', { reported: true })]);
  const bgSince = T0 - 3_600_000;
  const r = { ...run('codex', 'm1', { state: 'background', startedAt: bgSince - 60_000, bg: 2 }), bgSince };
  const view = (fields, prev) => deriveView(base({ groups: [g], runs: [{ ...r, ...fields }] }), prev);
  const active = view({ bgStalled: false });
  const stalled = view({ bgStalled: true }, active);
  const resumed = view({ bgStalled: false }, stalled);
  for (const v of [active, stalled, resumed]) {
    const M = row(v, 'codex', 'm1'), P = row(v, 'claude', 'p1');
    assert.deepEqual([M.st, M.step.t, M.t0], ['bg', v === stalled ? '后台长时间无进展' : '已回答，后台运行中', bgSince]);
    assert.deepEqual([awaitingReports(P), P.step.t], [true, v === stalled ? '后台停滞 · 待回报 1 项' : '后台运行中 · 待回报 1 项']);
    assert.deepEqual(groupProgress(v, 'g'), { done: 1, total: 2 });
    assert.deepEqual(segsOf(v, 'g'), ['seen', 'bg']);
    assert.equal(v.spaces[0].stats.run, 1);
  }
  assert.deepEqual(diffFx(active, stalled), []);
  assert.deepEqual(diffFx(stalled, resumed), []);
  assert.equal(row(view({ need: { kind: 'permission' }, bgStalled: true }), 'codex', 'm1').st, 'need');
  assert.equal(row(view({ state: 'running', bgStalled: true }), 'codex', 'm1').st, 'run');
  assert.equal(row(view({ bgSince: 0 }), 'codex', 'm1').step.t, '2 项后台任务');
  // 组表已带上一轮的结局，而在跑表还在等后台：直到在跑表也结束才发回报动效。
  const done = group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { reported: true }), member('agy', 'm2', { reported: true })]);
  const lag = deriveView(base({ groups: [done], runs: [r] }), resumed);
  assert.deepEqual(groupProgress(lag, 'g'), { done: 1, total: 2 });
  assert.equal(awaitingReports(row(lag, 'claude', 'p1')), true);
  assert.deepEqual(diffFx(resumed, lag), []);
  const end = deriveView(base({ groups: [done] }), lag);
  assert.deepEqual(groupProgress(end, 'g'), { done: 2, total: 2 });
  assert.deepEqual(diffFx(lag, end), [{ type: 'report', from: r.ref, to: g.planner.ref }]);
});

test('待批准带命令原文（服务端补丁 S3 的 need.obj）：显示原文、等宽', () => {
  const v = deriveView(base({ runs: [run('codex', 'a1', { ws: KEY.mr, need: { kind: 'permission', text: '运行 git push？', obj: 'git push origin main', tool: 'shell' } })] }));
  assert.deepEqual(row(v, 'codex', 'a1').need, { kind: 'permission', text: 'git push origin main', mono: true, raw: 'permission', tool: 'shell' });
  // 卡号与「只能用户本人答」原样带给命令面板，没有就不带
  const n = (need) => row(deriveView(base({ runs: [run('codex', 'a1', { ws: KEY.mr, need: { kind: 'permission', text: 'x', ...need } })] })), 'codex', 'a1').need;
  assert.equal(n({ id: 'q1' }).id, 'q1');
  assert.equal(n({ userOnly: true }).userOnly, true);
});

test('标签后面那一句不接服务端给审批卡用的原句：计划只写「计划」；待批准而没有原文的写工具名（MCP 工具写成「服务.工具」）；提问照旧', () => {
  const v = deriveView(base({ runs: [
    run('claude', 'p1', { ws: KEY.mr, need: { kind: 'plan', text: 'Claude proposed a plan', tool: 'ExitPlanMode' } }),
    run('dimensio', 'p2', { ws: KEY.mr, need: { kind: 'plan', text: '计划待批准' } }),
    run('claude', 'p3', { ws: KEY.mr, need: { kind: 'permission', text: 'Claude wants to use mcp__browser__navigate', tool: 'mcp__browser__navigate' } }),
    run('claude', 'p4', { ws: KEY.mr, need: { kind: 'permission', text: 'Claude wants to use WebFetch', tool: 'WebFetch' } }),
    run('agy', 'p5', { ws: KEY.mr, need: { kind: 'permission', text: '需要确认是否允许执行此工具操作' } }),
    run('claude', 'p6', { ws: KEY.mr, need: { kind: 'question', text: '配音选用哪一版？' } }),
  ] }));
  const need = (agent, id) => { const n = row(v, agent, id).need; return [n.kind, n.text, n.mono]; };
  assert.deepEqual(need('claude', 'p1'), ['permission', '计划', false]);
  assert.deepEqual(need('dimensio', 'p2'), ['permission', '计划', false]);
  assert.deepEqual(need('claude', 'p3'), ['permission', 'browser.navigate', true]);
  assert.deepEqual(need('claude', 'p4'), ['permission', 'WebFetch', true]);
  assert.deepEqual(need('agy', 'p5'), ['permission', '需要确认是否允许执行此工具操作', false], '没有工具名：照服务端给的那句');
  assert.deepEqual(need('claude', 'p6'), ['question', '配音选用哪一版？', false]);
  const en = deriveView(base({ runs: [run('claude', 'p1', { ws: KEY.mr, need: { kind: 'plan', text: 'x' } })], words: { plan: () => 'Plan' } }));
  assert.equal(row(en, 'claude', 'p1').need.text, 'Plan');
});

test('想 / 写：第二行是中性的状态词、不带图形；界面用词可以由调用方换', () => {
  const runs = [run('claude', 'a1', { ws: KEY.mr, step: step('think', '在想') }), run('codex', 'a2', { ws: KEY.mr, step: step('write', '在写回答') }), run('agy', 'a3', { ws: KEY.mr })];
  const v = deriveView(base({ runs }));
  assert.deepEqual(row(v, 'claude', 'a1').step, { k: '', t: '思考中', mono: false, w: 'think' });
  assert.deepEqual(row(v, 'codex', 'a2').step, { k: '', t: '生成回复', mono: false, w: 'write' });
  assert.deepEqual(row(v, 'agy', 'a3').step, { k: '', t: '思考中', mono: false, w: 'think' }, '这一轮还没有活动：第二行先写「思考中」，不空着');
  // 随后第一步到了：立刻换上（默认的那句不占节奏的最短停留）
  const next = deriveView(base({ runs: [run('agy', 'a3', { ws: KEY.mr, step: step('tool', '运行：node --test') })], now: T0 + 500 }), v);
  assert.deepEqual([row(next, 'agy', 'a3').step.w, row(next, 'agy', 'a3').step.t !== '思考中'], ['tool', true]);
  const en = deriveView(base({ runs, words: { think: () => 'Thinking', write: () => 'Generating reply' } }));
  assert.equal(row(en, 'claude', 'a1').step.t, 'Thinking');
});

test('规划者不在 runs 里：失败未读 → err；有成员在干活 → bg；完成未读 → done；空缺 → need；看过 → seen；否则 idle', () => {
  const g = (id, members, o = {}) => group(id, KEY.bb, o.vacant ? null : { agent: 'claude', id: 'p' + id.slice(-1) }, members, { goal: '目标 ' + id, ...o });
  const working = member('codex', 'm1', { title: '审查契约', live: 'working' });
  const v = deriveView(base({
    runs: [run('codex', 'm1', { ws: KEY.bb, step: step('tool', '运行：node --test') })],
    recent: [
      recent('claude', 'p1', { outcome: 'error', text: '额度用尽' }),
      recent('claude', 'p3', { outcome: 'done', text: '3 项已交付' }),
      recent('claude', 'p5', { outcome: 'done', text: '看过的结果', unread: false }),
    ],
    groups: [
      g('grp_00000001', []), g('grp_00000002', [working]), g('grp_00000003', []),
      g('grp_00000004', [], { vacant: true }), g('grp_00000005', []), g('grp_00000006', []),
    ],
  }));
  const P = (n) => v.sess[v.groups['grp_0000000' + n].planner];
  assert.deepEqual([P(1).st, P(1).result], ['err', '额度用尽']);
  assert.deepEqual([P(2).st, P(2).step], ['bg', { k: 'wait', t: '等待 1 项回报', mono: false, w: 'reports', n: 1 }]);
  assert.deepEqual([P(3).st, P(3).result, P(3).unreadAt], ['done', '3 项已交付', T0 - 30_000]);
  assert.deepEqual([P(4).st, P(4).need.kind, P(4).agent, P(4).id], ['need', 'vacant', '', 'planner:grp_00000004']);
  assert.equal(v.groups.grp_00000004.vacant, true);
  assert.deepEqual([P(5).st, P(5).unreadAt], ['seen', 0]);
  assert.equal(P(6).st, 'idle');
  assert.equal(P(1).title, '目标 grp_00000001', '规划者那一行的标题是目标');
  assert.equal(P(1).role, 'planner');
});

test('回报已到、规划者这一轮还没开出来（服务端标了 wake）：照在跑画、第二行「思考中」、时长接着数，不闪上一轮的「已完成」；成员还在干活时仍是等回报；失败未读仍优先', () => {
  const g = (id, members, o = {}) => { const x = group(id, KEY.bb, { agent: 'claude', id: 'p' + id.slice(-1) }, members, { goal: '目标 ' + id }); if (o.wake) x.planner.wake = true; return x; };
  const reported = member('codex', 'm1', { title: '审查契约', reported: true, call: { state: 'done', endedAt: T0 - 5000, result: '' } });
  const working = member('codex', 'm2', { title: '跑单测', live: 'working' });
  const input = (wake) => base({
    runs: [run('codex', 'm2', { ws: KEY.bb })],
    recent: [
      recent('claude', 'p1', { outcome: 'done', text: '上一轮：已派出 1 个会话' }),
      recent('claude', 'p2', { outcome: 'done', text: '上一轮' }),
      recent('claude', 'p3', { outcome: 'error', text: '额度用尽' }),
    ],
    groups: [g('grp_00000001', [reported], { wake }), g('grp_00000002', [working], { wake }), g('grp_00000003', [], { wake })],
  });
  const P = (v, n) => v.sess[v.groups['grp_0000000' + n].planner];
  const off = deriveView(input(false));
  assert.deepEqual([P(off, 1).st, P(off, 1).result], ['done', '上一轮：已派出 1 个会话'], '没有标记时照旧');
  const on = deriveView(input(true));
  assert.deepEqual([P(on, 1).st, P(on, 1).step, P(on, 1).result], ['run', { k: '', t: '思考中', mono: false, w: 'think' }, '']);
  assert.equal(P(on, 1).t0, T0 - 5000, '头一回见到：从最近一个成员回报的时刻数起');
  const still = deriveView({ ...input(true), now: T0 + 30_000 }, on);
  assert.equal(P(still, 1).t0, T0 - 5000, '还在这一态：起点不动');
  assert.equal(P(on, 2).st, 'bg', '成员还在干活：仍是等回报');
  assert.equal(P(on, 3).st, 'err', '失败未读优先');
  assert.equal(spaceStats(on, on.spaces[0]).done, 0, '不计入已完成');
  // 接在上一份视图上：从「等回报」直接到「在跑」，不经过已完成（不敲那一下）
  const waiting = { ...g('grp_00000001', [member('codex', 'm1', { title: '审查契约', live: 'working' })]), lastAt: T0 - 120_000 };
  const before = deriveView(base({ runs: [run('codex', 'm1', { ws: KEY.bb })], recent: [recent('claude', 'p1', { outcome: 'done', text: '上一轮' })], groups: [waiting] }));
  assert.equal(awaitingReports(P(before, 1)), true);
  const after = deriveView({ ...input(true), groups: [g('grp_00000001', [reported], { wake: true })] }, before);
  const fx = diffFx(before, after);
  assert.equal(fx.some((e) => e.type === 'knock' && e.sid === after.groups.grp_00000001.planner), false);
  assert.equal(P(after, 1).t0, P(before, 1).t0, '从「等待回报」转过来：沿用它进入等待的时刻，不从「刚刚」重新数');
  assert.equal(P(after, 1).step.w, 'think');
});

test('规划者失败未读优先于「等回报」；在 runs 里的规划者照 runs 的状态', () => {
  const m = member('codex', 'm1', { live: 'working' });
  const v = deriveView(base({
    runs: [run('codex', 'm1', { ws: KEY.bb }), run('claude', 'p2', { ws: KEY.bb, step: step('tool', 'TodoWrite') })],
    recent: [recent('claude', 'p1', { outcome: 'error', text: '出错' })],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [m]), group('grp_00000002', KEY.bb, { agent: 'claude', id: 'p2' }, [])],
  }));
  assert.equal(v.sess[ref('claude', 'p1')].st, 'err');
  assert.deepEqual([v.sess[ref('claude', 'p2')].st, v.sess[ref('claude', 'p2')].step.k], ['run', 'plan']);
});

test('成员不在 runs 里：会话没了 → 不显示；已回报 → seen；失败 → err；完成未读 → done；否则 idle', () => {
  const members = [
    member('codex', 'm1', { title: '已删掉的', live: 'gone', reported: true }),
    member('codex', 'm2', { title: '已回报', reported: true, call: { state: 'done', endedAt: T0 - 5000, result: '新增 14 个词条键' } }),
    member('agy', 'm3', { title: '结局失败' }),
    member('agy', 'm4', { title: '调用失败', call: { state: 'failed', endedAt: T0 - 9000, result: '对方拒收' } }),
    member('agy', 'm5', { title: '被停', call: { state: 'stopped', endedAt: 0, result: '' } }),
    member('agy', 'm6', { title: '被拒', call: { state: 'refused', endedAt: 0, result: '超出上限' } }),
    member('dimensio', 'm7', { title: '完成未读' }),
    member('dimensio', 'm8', { title: '闲着' }),
    member('claude', 'm9', { title: '在干活', live: 'working', depth: 3 }),
  ];
  const v = deriveView(base({
    runs: [run('claude', 'm9', { ws: KEY.bb, title: '别的标题' })],
    recent: [recent('agy', 'm3', { outcome: 'error', text: '模型服务连接失败' }), recent('dimensio', 'm7', { text: '评分表已更新' }), recent('codex', 'm2', { text: '回报之外的结局' })],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '上线' })],
  }));
  const G = v.groups.grp_00000001;
  assert.equal(row(v, 'codex', 'm1'), undefined);
  assert.equal(G.members.length, 8);
  assert.deepEqual([row(v, 'codex', 'm2').st, row(v, 'codex', 'm2').result], ['seen', '新增 14 个词条键']);
  assert.deepEqual([row(v, 'agy', 'm3').st, row(v, 'agy', 'm3').result], ['err', '模型服务连接失败']);
  assert.deepEqual([row(v, 'agy', 'm4').st, row(v, 'agy', 'm4').result, row(v, 'agy', 'm4').t0], ['err', '对方拒收', T0 - 9000]);
  assert.equal(row(v, 'agy', 'm5').st, 'err');
  assert.deepEqual([row(v, 'agy', 'm6').st, row(v, 'agy', 'm6').result], ['err', '超出上限']);
  assert.deepEqual([row(v, 'dimensio', 'm7').st, row(v, 'dimensio', 'm7').result], ['done', '评分表已更新']);
  assert.equal(row(v, 'dimensio', 'm8').st, 'idle');
  assert.deepEqual([row(v, 'claude', 'm9').st, row(v, 'claude', 'm9').title, row(v, 'claude', 'm9').depth], ['run', '在干活', 3], '成员的标题是派活时的标题');
  for (const sid of G.members) assert.deepEqual([v.sess[sid].role, v.sess[sid].calledBy, v.sess[sid].group], ['member', G.planner, G.id], '成员一律挂在规划者那一行下面');
  assert.deepEqual(groupProgress(v, G.id), { done: 2, total: 8 }, '进度用服务端数的（只数直属）');
  assert.deepEqual(groupProgress(G, v), { done: 2, total: 8 }, '参数写反了也认');
});

test('成员在跑表里没有、组那边却说它在干活（两份推送差了一拍）：照组说的画，不闪成闲置', () => {
  const v = deriveView(base({ groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [
    member('codex', 'm1', { title: '还在干活', live: 'working' }), member('agy', 'm2', { title: '后台', live: 'background' }),
  ])] }));
  assert.deepEqual([row(v, 'codex', 'm1').st, row(v, 'codex', 'm1').step], ['run', null]);
  assert.equal(row(v, 'agy', 'm2').st, 'bg');
  assert.equal(row(v, 'agy', 'm2').step.t, '后台运行中');
  assert.equal(v.sess[ref('claude', 'p1')].step.t, '后台运行中 · 待回报 2 项');
});

test('散会话：runs 与未读结局里不属于任何组的；看过的结局不出现', () => {
  const v = deriveView(base({
    runs: [run('codex', 'a1', { ws: KEY.mr, title: '更新评分表' }), run('codex', 'm1', { ws: KEY.bb })],
    recent: [
      recent('agy', 'a2', { ws: KEY.tmp, title: '润色一封英文邮件', text: '语气调整为更正式' }),
      recent('dimensio', 'a3', { ws: KEY.bb, outcome: 'error', title: '批量运行评测集', text: '模型服务连接失败' }),
      recent('claude', 'a4', { ws: KEY.mr, title: '看过的', unread: false }),
    ],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { live: 'working' })])],
  }));
  const sp = Object.fromEntries(v.spaces.map((s) => [s.id, s]));
  assert.deepEqual(sp[KEY.mr].loose, [ref('codex', 'a1')]);
  assert.deepEqual(sp[KEY.tmp].loose, [ref('agy', 'a2')]);
  assert.deepEqual(sp[KEY.bb].loose, [ref('dimensio', 'a3')], '组里的成员不算散会话');
  assert.deepEqual(sp[KEY.bb].groups, ['grp_00000001']);
  assert.deepEqual([row(v, 'agy', 'a2').st, row(v, 'agy', 'a2').result, row(v, 'agy', 'a2').t0], ['done', '语气调整为更正式', T0 - 30_000]);
  assert.equal(row(v, 'dimensio', 'a3').st, 'err');
  assert.equal(row(v, 'claude', 'a4'), undefined);
  assert.deepEqual(v.spaces.map((s) => s.id), [KEY.bb, KEY.mr, KEY.tmp], '顺序照总览');
  assert.deepEqual(rowsOf(v, sp[KEY.bb]), [ref('claude', 'p1'), ref('codex', 'm1'), ref('dimensio', 'a3')]);
});

test('别家被转来消息开的会话：标题里的转发前缀与信封剥掉', () => {
  const raw = RELAY_NOTE + '\n\n<session-message from="s-1" name="alpha" title="父会话" relation="parent" agent="claude" nonce="aabbccddeeff">\n审查总览接口契约\n</session-message>';
  const v = deriveView(base({ runs: [run('codex', 'a1', { ws: KEY.mr, title: raw.slice(0, 120), userText: raw }), run('agy', 'a2', { ws: KEY.mr, title: '', userText: raw })] }));
  assert.equal(row(v, 'codex', 'a1').title, '审查总览接口契约');
  assert.equal(row(v, 'agy', 'a2').title, '审查总览接口契约');
  const cut = raw.slice(0, 70);   // 两处都截在开标签里
  const w = deriveView(base({ runs: [run('codex', 'a3', { ws: KEY.mr, title: cut, userText: cut })] }));
  assert.equal(row(w, 'codex', 'a3').title, '来自其他会话的消息');
});

test('没有工作目录的会话并进「临时对话」；总览里没有临时桶就现造一个', () => {
  const a = deriveView(base({ runs: [run('claude', 'a1', { ws: '', title: '闲聊' })] }));
  assert.deepEqual(a.spaces.find((s) => s.temp).loose, [ref('claude', 'a1')]);
  assert.equal(a.spaces.find((s) => s.temp).id, KEY.tmp);
  const b = deriveView(base({ workspaces: [BB], runs: [run('claude', 'a1', { ws: '', title: '闲聊' })], words: { temp: () => 'Temporary chat' } }));
  const t = b.spaces.find((s) => s.id === TEMP_SPACE);
  assert.deepEqual([t.name, t.temp, t.collab, t.loose.length], ['Temporary chat', true, false, 1]);
  assert.deepEqual(b.unknownWs, [], '现造的临时桶不算「不认识的键」');
});

test('不认识的工作空间键：推送随带的 wsInfo 里有就用它；没有就按 cwd 的末段起名，并报给调用方去重拉总览', () => {
  const r = run('codex', 'a1', { ws: 'D:/Notes/new proj', cwd: 'D:\\Notes\\New Proj\\sub' });
  const a = deriveView(base({ runs: [r] }));
  assert.deepEqual(a.unknownWs, ['D:/Notes/new proj']);
  assert.deepEqual([a.spaces.at(-1).id, a.spaces.at(-1).name, a.spaces.at(-1).collab], ['D:/Notes/new proj', 'sub', false]);
  const b = deriveView(base({ runs: [r], wsInfo: [{ key: 'D:/Notes/new proj', path: 'D:\\Notes\\New Proj', name: 'New Proj', temp: false }] }));
  assert.equal(b.spaces.at(-1).name, 'New Proj');
  assert.deepEqual(b.unknownWs, [], 'wsInfo 里有：不用为它重拉总览');
  const c = deriveView(base({ runs: [r], wsInfo: { 'D:/Notes/new proj': { path: 'D:\Notes\New Proj', name: 'New Proj', temp: false } } }));
  assert.equal(c.spaces.at(-1).name, 'New Proj', '按键的表也认');
});

test('空着的协作空间只显示最近用过的 2 个；有会话的照常出现', () => {
  const five = [
    collabWs(KEY.bb, 'bridge build', { collab: { since: 100 } }), collabWs(KEY.docs, 'docs', { collab: { since: 500 } }),
    collabWs(KEY.lab, 'lab', { collab: { since: 300 } }), collabWs(KEY.site, 'site', { collab: { since: 200, memory: { dir: '', source: 'workspace', latest: { at: 900 }, errors: 0 } } }),
    collabWs(KEY.mr, 'ratings', { collab: { since: 50 } }),
  ];
  const a = deriveView({ workspaces: five, now: T0 });
  assert.deepEqual(a.spaces.map((s) => s.name), ['docs', 'site'], '按最近有动静的时刻取前两个，先后仍照总览');
  const b = deriveView({ workspaces: five, now: T0, runs: [run('claude', 'a1', { ws: KEY.mr })] });
  assert.deepEqual(b.spaces.map((s) => s.name), ['docs', 'site', 'ratings']);
  const c = deriveView({ workspaces: five, now: T0, recency: { [KEY.bb]: 5000 } });
  assert.deepEqual(c.spaces.map((s) => s.name), ['bridge build', 'site'], '本机记下的「最近有动静」也算');
  assert.equal(deriveView({ workspaces: five.slice(0, 2), now: T0 }).spaces.length, 2);
});

test('工作空间的先后：新冒出来的排在后面，之后不再挪；折叠状态跟着 fold', () => {
  const a = deriveView(base({ runs: [run('claude', 'a1', { ws: KEY.tmp })] }));
  assert.deepEqual(a.spaces.map((s) => s.id), [KEY.bb, KEY.tmp]);
  const b = deriveView(base({ runs: [run('claude', 'a1', { ws: KEY.tmp }), run('codex', 'a2', { ws: KEY.mr })], fold: { spaces: { [KEY.tmp]: false }, groups: {} } }), a);
  assert.deepEqual(b.spaces.map((s) => s.id), [KEY.bb, KEY.tmp, KEY.mr], '总览里 Model Ratings 在前，但它是后来才出现的');
  assert.deepEqual(b.spaces.map((s) => s.open), [true, false, true]);
});

test('稳定键：新会话拿到 id 之后还是同一行，结束后的结局也接在这一行上', () => {
  const started = T0 - 5000;
  const a = deriveView(base({ runs: [run('claude', null, { ws: KEY.mr, title: '新对话', startedAt: started })] }));
  const key = `claude:new:${started}`;
  assert.deepEqual(Object.keys(a.sess), [key]);
  const b = deriveView(base({ runs: [run('claude', 'a1', { ws: KEY.mr, title: '新对话', startedAt: started, step: step('tool', 'Bash：ls') })] }), a);
  assert.deepEqual(Object.keys(b.sess), [key], '键沿用');
  assert.deepEqual([b.sess[key].ref, b.sess[key].sessionId], [ref('claude', 'a1'), 'a1000000-0000-4000-8000-000000000000'], 'ref 是真的');
  assert.deepEqual(diffFx(a, b), [], '不退场再进场，也不多演一次飞滴');
  const c = deriveView(base({ recent: [recent('claude', 'a1', { ws: KEY.mr, text: '做完了' })] }), b);
  assert.deepEqual(Object.keys(c.sess), [key]);
  assert.equal(c.sess[key].st, 'done');
  assert.deepEqual(seenRefsFor(c, key), [{ ref: ref('claude', 'a1'), at: T0 - 30_000 }]);
  assert.equal(findRow(c, { ref: ref('claude', 'a1') }).id, key);
  assert.equal(findRow(c, { sessionId: 'a1000000-0000-4000-8000-000000000000' }).id, key);
  assert.equal(findRow(c, { agent: 'codex', sessionId: 'a1000000-0000-4000-8000-000000000000' }), null);
  // 不同的一轮（startedAt 不一样）不认作同一行
  const d = deriveView(base({ runs: [run('claude', 'a9', { ws: KEY.mr, startedAt: started + 1 })] }), a);
  assert.deepEqual(Object.keys(d.sess), [ref('claude', 'a9')]);
});

test('排序：待处理最前，失败、运行中、后台、已完成、已回报依次往后；同档保持原来的先后', () => {
  const v = deriveView(base({
    runs: [
      run('claude', 'r1', { ws: KEY.mr }), run('claude', 'b1', { ws: KEY.mr, state: 'background', bg: 1 }),
      run('claude', 'n1', { ws: KEY.mr, need: { kind: 'question', text: '?' } }), run('claude', 'r2', { ws: KEY.mr }),
    ],
    recent: [recent('claude', 'd1', { ws: KEY.mr }), recent('claude', 'e1', { ws: KEY.mr, outcome: 'error' })],
  }));
  const sp = v.spaces.find((s) => s.id === KEY.mr);
  const want = [ref('claude', 'n1'), ref('claude', 'e1'), ref('claude', 'r1'), ref('claude', 'r2'), ref('claude', 'b1'), ref('claude', 'd1')];
  assert.deepEqual(byUrgency(v, sp.loose), want);
  assert.deepEqual(byUrgency(sp.loose, v), want, '参数写反了也认');
  assert.deepEqual(sp.stats, { run: 3, need: 1, done: 1, err: 1, total: 6, active: true });
  assert.deepEqual(spaceStats(v, sp), sp.stats);
});

test('分段：规划者的环按直属成员分段，已回报的排前面', () => {
  const v = deriveView(base({
    runs: [run('codex', 'm1', { ws: KEY.bb }), run('agy', 'm2', { ws: KEY.bb, need: { kind: 'permission', text: 'x' } }), run('claude', 'm5', { ws: KEY.bb })],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [
      member('codex', 'm1', { live: 'working' }), member('agy', 'm2', { live: 'working' }),
      member('dimensio', 'm3', { reported: true }), member('dimensio', 'm4', { call: { state: 'failed', endedAt: 1, result: '' } }),
      member('claude', 'm5', { live: 'working', depth: 3 }),
    ])],
  }));
  assert.deepEqual(segsOf(v, v.groups.grp_00000001), ['seen', 'need', 'err', 'run'], '只数直属的四个');
  assert.deepEqual(segsOf(v, 'grp_00000001'), ['seen', 'need', 'err', 'run']);
  assert.deepEqual(segsOf(v, 'grp_nope'), []);
  const sp = v.spaces[0];
  assert.deepEqual([sp.stats.run, sp.stats.need, sp.stats.err, sp.stats.total, sp.live], [2, 1, 1, 6, true], '等回报的规划者不算进运行中（在跑的是 m1、m5）');
});

test('分段与进度同一口径：会话已经没了（不画那一行）的直属成员也占一段，按调用结果算已回报 / 失败 / 未回报', () => {
  const v = deriveView(base({
    runs: [run('codex', 'm2', { ws: KEY.bb })],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [
      member('dimensio', 'm1', { live: 'gone', reported: true }),
      member('codex', 'm2', { live: 'working' }),
      member('agy', 'm3', { live: 'gone', call: { state: 'failed', endedAt: T0 - 1, result: '' } }),
      member('claude', 'm4', { live: 'gone' }),
      member('claude', 'm5', { live: 'gone', depth: 3, reported: true }),
    ])],
  }));
  const G = v.groups.grp_00000001;
  assert.deepEqual(G.members, [ref('codex', 'm2')], '画出来的只有还在的那一个');
  assert.deepEqual(groupProgress(v, G), { done: 1, total: 4 });
  assert.deepEqual(segsOf(v, G), ['seen', 'err', 'run', 'idle'], '段数 = 派出数；更深一层的不算');
  // 服务端计数与成员表差了一拍：按分母补齐 / 截掉
  assert.equal(segsOf(v, { ...G, progress: { done: 1, total: 6 } }).length, 6);
  assert.equal(segsOf(v, { ...G, progress: { done: 1, total: 2 } }).length, 2);
});

test('看过：散会话与成员只标自己；规划者连同组里还有未读结局的成员（含不画的）一起标', () => {
  const v = deriveView(base({
    recent: [
      recent('claude', 'p1', { at: T0 - 1000, text: '3 项已交付' }), recent('codex', 'm1', { at: T0 - 2000 }),
      recent('agy', 'm2', { at: T0 - 3000 }), recent('dimensio', 'm3', { at: T0 - 4000, unread: false }), recent('agy', 'x1', { ws: KEY.mr, at: T0 - 500 }),
    ],
    groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [
      member('codex', 'm1', { reported: true }), member('agy', 'm2', { live: 'gone', reported: true }), member('dimensio', 'm3', { reported: true }),
    ])],
  }));
  assert.deepEqual(seenRefsFor(v, ref('agy', 'x1')), [{ ref: ref('agy', 'x1'), at: T0 - 500 }]);
  assert.deepEqual(seenRefsFor(v, ref('codex', 'm1')), [{ ref: ref('codex', 'm1'), at: T0 - 2000 }]);
  assert.deepEqual(seenRefsFor(v, ref('dimensio', 'm3')), [], '已经看过的不用再标');
  assert.deepEqual(seenRefsFor(v, ref('claude', 'p1')), [
    { ref: ref('claude', 'p1'), at: T0 - 1000 }, { ref: ref('codex', 'm1'), at: T0 - 2000 }, { ref: ref('agy', 'm2'), at: T0 - 3000 },
  ]);
  assert.deepEqual(seenRefsFor(v, 'nope'), []);
  assert.equal(row(v, 'codex', 'm1').st, 'seen', '已回报的成员有未读结局也显示成已回报');
});

test('右侧时间的起点：运行中 = 这一轮的开始；待处理 = 看到它变成这样的那一刻；结局 = 结束时刻', () => {
  const started = T0 - 120_000;
  const a = deriveView(base({ runs: [run('codex', 'a1', { ws: KEY.mr, startedAt: started })] }));
  assert.equal(row(a, 'codex', 'a1').t0, started);
  const need = run('codex', 'a1', { ws: KEY.mr, startedAt: started, need: { kind: 'permission', text: 'x' } });
  const b = deriveView(base({ runs: [need], now: T0 + 5000 }), a);
  assert.equal(row(b, 'codex', 'a1').t0, T0 + 5000, '刚变成待处理');
  const c = deriveView(base({ runs: [need], now: T0 + 9000 }), b);
  assert.equal(row(c, 'codex', 'a1').t0, T0 + 5000, '还在等：不重新起算');
  assert.equal(row(deriveView(base({ runs: [need], now: T0 + 9000 })), 'codex', 'a1').t0, started, '头一回见到就已经在等：用这一轮的开始');
  const at = deriveView(base({ runs: [{ ...need, need: { ...need.need, at: T0 - 777 } }] }));
  assert.equal(row(at, 'codex', 'a1').t0, T0 - 777, '服务端给了开始等待的时刻就用它');
  const d = deriveView(base({ runs: [run('codex', 'a1', { ws: KEY.mr, startedAt: started })], now: T0 + 12_000 }), c);
  assert.equal(row(d, 'codex', 'a1').t0, started, '批准之后回到运行中');
  const e = deriveView(base({ recent: [recent('codex', 'a1', { ws: KEY.mr, at: T0 + 20_000 })], now: T0 + 21_000 }), d);
  assert.equal(row(e, 'codex', 'a1').t0, T0 + 20_000);
});

test('活动的节奏接在上一份视图上：最短停留内不换，到点（wakeAt）才换；等人回来立刻跟', () => {
  const r = (text, o = {}) => run('claude', 'a1', { ws: KEY.mr, step: step('tool', text), ...o });
  let v = deriveView(base({ runs: [r('Read：a.md')], now: T0 }));
  assert.equal(v.wakeAt, 0);
  v = deriveView(base({ runs: [r('Bash：npm test')], now: T0 + 1000 }), v);
  assert.equal(row(v, 'claude', 'a1').step.t, 'a.md');
  assert.equal(v.wakeAt, T0 + MIN_DWELL_MS);
  v = deriveView(base({ runs: [r('Bash：npm test')], now: T0 + MIN_DWELL_MS }), v);
  assert.deepEqual([row(v, 'claude', 'a1').step.k, row(v, 'claude', 'a1').step.t], ['shell', 'npm test']);
  assert.equal(v.wakeAt, 0);
  // 等人 → 回到运行中：立刻显示新的活动
  v = deriveView(base({ runs: [r('Bash：npm test', { need: { kind: 'permission', text: 'x' } })], now: T0 + 4000 }), v);
  assert.equal(row(v, 'claude', 'a1').step, null);
  v = deriveView(base({ runs: [r('Edit：b.js')], now: T0 + 4500 }), v);
  assert.equal(row(v, 'claude', 'a1').step.t, 'b.js');
});

test('动效：首份不发；新散会话从 Dock 飞来；新成员从规划者那一行飞来、依次错开', () => {
  const g = (members, o) => group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '上线', ...o });
  const a = deriveView(base({ runs: [run('claude', 'p1', { ws: KEY.bb })], groups: [g([])] }));
  assert.deepEqual(diffFx(null, a), []);
  assert.deepEqual(diffFx(EMPTY_VIEW, a), [{ type: 'spawn', sid: ref('claude', 'p1'), from: 'dock:claude', delay: 0 }], '调用方自己在首份 / 重连时不发');
  const b = deriveView(base({
    runs: [run('claude', 'p1', { ws: KEY.bb }), run('codex', 'm1', { ws: KEY.bb }), run('agy', 'm2', { ws: KEY.bb }), run('codex', 'x1', { ws: KEY.mr })],
    groups: [g([member('codex', 'm1', { live: 'working' }), member('agy', 'm2', { live: 'working' }), member('dimensio', 'm3')])],
  }), a);
  assert.deepEqual(diffFx(a, b), [
    { type: 'spawn', sid: ref('codex', 'm1'), from: 'row:' + ref('claude', 'p1'), delay: 0 },
    { type: 'spawn', sid: ref('agy', 'm2'), from: 'row:' + ref('claude', 'p1'), delay: SPAWN_GAP_MS },
    { type: 'spawn', sid: ref('dimensio', 'm3'), from: 'row:' + ref('claude', 'p1'), delay: SPAWN_GAP_MS * 2 },
    { type: 'spawn', sid: ref('codex', 'x1'), from: 'dock:codex', delay: 0 },
  ]);
  // 规划者和成员同一拍出现：成员等规划者那一滴先落
  const both = diffFx(deriveView(base()), b);
  assert.deepEqual(both.slice(0, 2).map((f) => [f.from, f.delay]), [['dock:claude', 0], ['row:' + ref('claude', 'p1'), SPAWN_GAP_MS]]);
});

test('动效：成员变成已回报 → 回报；变成待处理 / 已完成 / 失败 → 敲一下；头一回出现就是结局的也敲', () => {
  const g = (m1) => group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [m1], { goal: '上线' });
  const a = deriveView(base({ runs: [run('codex', 'm1', { ws: KEY.bb }), run('agy', 'x1', { ws: KEY.mr }), run('agy', 'x2', { ws: KEY.mr })], groups: [g(member('codex', 'm1', { live: 'working' }))] }));
  const b = deriveView(base({
    runs: [run('agy', 'x1', { ws: KEY.mr, need: { kind: 'permission', text: 'git push' } })],
    recent: [recent('agy', 'x2', { ws: KEY.mr }), recent('dimensio', 'x3', { ws: KEY.mr, outcome: 'error' })],
    groups: [g(member('codex', 'm1', { reported: true }))],
  }), a);
  assert.deepEqual(diffFx(a, b), [
    { type: 'report', from: ref('codex', 'm1'), to: ref('claude', 'p1') },
    { type: 'knock', sid: ref('agy', 'x1') }, { type: 'knock', sid: ref('agy', 'x2') }, { type: 'knock', sid: ref('dimensio', 'x3') },
  ]);
  assert.deepEqual(diffFx(b, b), [], '没变化不发');
  // 规划者从等回报变成已完成：敲一下；被看过（done → seen）不发回报
  const c = deriveView(base({ recent: [recent('claude', 'p1')], groups: [g(member('codex', 'm1', { reported: true }))] }), b);
  assert.deepEqual(diffFx(b, c).filter((f) => f.sid === ref('claude', 'p1')), [{ type: 'knock', sid: ref('claude', 'p1') }]);
  const d = deriveView(base({ recent: [recent('claude', 'p1', { unread: false })], groups: [g(member('codex', 'm1', { reported: true }))] }), c);
  assert.equal(d.sess[ref('claude', 'p1')].st, 'seen');
  assert.deepEqual(diffFx(c, d), []);
});

test('新行等一等：协作空间里的新 ref 在工作组那份推送到之前不出现，到点出现为散会话；已有的行与空间外的不等', () => {
  const p = run('claude', 'p1', { ws: KEY.bb });
  const m = run('codex', 'm1', { ws: KEY.bb });
  const x = run('codex', 'x1', { ws: KEY.mr });
  const g0 = group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, []);
  const prev = deriveView(base({ runs: [p], groups: [g0] }));
  let held = holdNewRefs(null, { runs: [p, m, x], groups: [g0], workspaces: [BB, MR, TMP], prev, now: T0 });
  assert.deepEqual([...held], [[m.ref, T0 + HOLD_MS]], '只扣协作空间里、不在任何组里的新 ref');
  const a = deriveView(base({ runs: [p, m, x], groups: [g0], held: new Set(held.keys()) }), prev);
  assert.equal(a.sess[m.ref], undefined);
  assert.ok(a.sess[x.ref], '空间外的新会话立刻出现');
  assert.deepEqual(diffFx(prev, a).map((f) => f.sid), [x.ref]);
  // 还没到点：照旧扣着，放行时刻不往后推
  held = holdNewRefs(held, { runs: [p, m, x], groups: [g0], workspaces: [BB, MR, TMP], prev: a, now: T0 + 200 });
  assert.deepEqual([...held], [[m.ref, T0 + HOLD_MS]]);
  // 工作组那份到了：它已经是成员，不再扣，直接从规划者那一行飞出来
  const g1 = group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { live: 'working' })]);
  assert.equal(holdNewRefs(held, { runs: [p, m, x], groups: [g1], workspaces: [BB, MR, TMP], prev: a, now: T0 + 250 }).size, 0);
  const b = deriveView(base({ runs: [p, m, x], groups: [g1] }), a);
  assert.deepEqual(diffFx(a, b), [{ type: 'spawn', sid: m.ref, from: 'row:' + p.ref, delay: 0 }]);
  // 工作组那份一直没来：到点放出来，当散会话
  const late = holdNewRefs(held, { runs: [p, m, x], groups: [g0], workspaces: [BB, MR, TMP], prev: a, now: T0 + HOLD_MS });
  assert.equal(late.size, 0);
  const c = deriveView(base({ runs: [p, m, x], groups: [g0], held: new Set(late.keys()) }), a);
  assert.deepEqual([c.sess[m.ref].role, c.spaces[0].loose], [null, [m.ref]]);
  assert.deepEqual(diffFx(a, c), [{ type: 'spawn', sid: m.ref, from: 'dock:codex', delay: 0 }]);
  // 新会话刚拿到 id：这一行已经画着，不扣
  const fresh = run('agy', null, { ws: KEY.bb, startedAt: T0 - 100 });
  const withFresh = deriveView(base({ runs: [fresh] }));
  const got = run('agy', 'n1', { ws: KEY.bb, startedAt: T0 - 100 });
  assert.equal(holdNewRefs(null, { runs: [got], groups: [], workspaces: [BB], prev: withFresh, now: T0 }).size, 0);
});

test('组与行的先后：新目标排在最前，原有的组与成员的先后不动', () => {
  const g = (n, createdAt, members = []) => group('grp_0000000' + n, KEY.bb, { agent: 'claude', id: 'p' + n }, members, { goal: '目标' + n, createdAt });
  const a = deriveView(base({ groups: [g(1, 100), g(2, 300)], runs: [run('claude', 'p1', { ws: KEY.bb }), run('claude', 'p2', { ws: KEY.bb })] }));
  assert.deepEqual(a.spaces[0].groups, ['grp_00000002', 'grp_00000001'], '首份：新建的在前');
  const b = deriveView(base({
    groups: [g(1, 100, [member('codex', 'm2'), member('codex', 'm1')]), g(2, 300), g(3, 200)],
    runs: [run('claude', 'p1', { ws: KEY.bb }), run('claude', 'p2', { ws: KEY.bb }), run('claude', 'p3', { ws: KEY.bb })],
    fold: { spaces: {}, groups: { grp_00000002: false } },
  }), a);
  assert.deepEqual(b.spaces[0].groups, ['grp_00000003', 'grp_00000002', 'grp_00000001']);
  assert.deepEqual([b.groups.grp_00000001.open, b.groups.grp_00000002.open], [true, false]);
  const c = deriveView(base({ groups: [g(1, 100, [member('codex', 'm1'), member('codex', 'm3'), member('codex', 'm2')])], runs: [run('claude', 'p1', { ws: KEY.bb })] }), b);
  assert.deepEqual(c.groups.grp_00000001.members, [ref('codex', 'm2'), ref('codex', 'm1'), ref('codex', 'm3')]);
});

// —— 以下是按代码审查补的 ——

test('卡头的「运行中」不把只是在等回报的规划者算进去；规划者自己也在跑时照算；有待处理时待处理优先', () => {
  const five = ['m1', 'm2', 'm3', 'm4', 'm5'];
  const members = () => five.map((id) => member('codex', id, { title: '子任务 ' + id, live: 'working' }));
  const runs = five.map((id) => run('codex', id, { ws: KEY.bb }));
  const g = () => group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members(), { goal: '上线' });
  // 规划者自己这一轮已经结束：bg、「等待 5 项回报」，不算进运行中
  const a = deriveView(base({ runs, groups: [g()] }));
  const P = a.sess[ref('claude', 'p1')];
  assert.deepEqual([P.st, P.step.w, P.step.t, P.step.n], ['bg', 'reports', '等待 5 项回报', 5]);
  assert.equal(awaitingReports(P), true);
  assert.deepEqual([a.spaces[0].stats.run, a.spaces[0].stats.total, a.spaces[0].stats.active], [5, 6, true], '5 个成员在跑就是 5，不是 6');
  assert.deepEqual(segsOf(a, 'grp_00000001'), ['run', 'run', 'run', 'run', 'run'], '环按成员分段');
  // 规划者自己也在跑：照算
  const b = deriveView(base({ runs: [...runs, run('claude', 'p1', { ws: KEY.bb, step: step('tool', 'TodoWrite') })], groups: [g()] }));
  assert.deepEqual([b.sess[ref('claude', 'p1')].st, awaitingReports(b.sess[ref('claude', 'p1')]), b.spaces[0].stats.run], ['run', false, 6]);
  // 规划者自己的后台任务还在跑（不是等回报）：也算
  const c = deriveView(base({ runs: [...runs, run('claude', 'p1', { ws: KEY.bb, state: 'background', bg: 1 })], groups: [g()] }));
  assert.deepEqual([c.sess[ref('claude', 'p1')].st, c.sess[ref('claude', 'p1')].step.w, c.spaces[0].stats.run], ['bg', 'bg', 6]);
  // 规划者待批准：待处理优先，不显示成等回报
  const d = deriveView(base({ runs: [...runs, run('claude', 'p1', { ws: KEY.bb, need: { kind: 'permission', text: '运行 git push？' } })], groups: [g()] }));
  assert.deepEqual([d.sess[ref('claude', 'p1')].st, d.spaces[0].stats.run, d.spaces[0].stats.need], ['need', 5, 1]);
});

test('「等待 {n} 项回报」的 n = 还没回报的直属成员数，和右侧「已回报 / 派出」对得上', () => {
  const members = [
    member('codex', 'm1', { live: 'working' }), member('agy', 'm2', { reported: true }),
    member('agy', 'm3', { call: { state: 'failed', endedAt: 1, result: '' } }), member('dimensio', 'm4', { live: 'working' }),
  ];
  const v = deriveView(base({ runs: [run('codex', 'm1', { ws: KEY.bb }), run('dimensio', 'm4', { ws: KEY.bb })], groups: [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, members)] }));
  assert.equal(v.sess[ref('claude', 'p1')].step.t, '等待 3 项回报', '派出 4、已回报 1');
  assert.deepEqual(groupProgress(v, 'grp_00000001'), { done: 1, total: 4 });
  // 直属的都回报了，只剩更深一层的成员在干活：用在干活的数，第二行不空着
  const deep = [member('codex', 'm1', { reported: true }), member('agy', 'm2', { live: 'working', depth: 3 })];
  const w = deriveView(base({ runs: [run('agy', 'm2', { ws: KEY.bb })], groups: [group('grp_00000002', KEY.bb, { agent: 'claude', id: 'p2' }, deep)] }));
  assert.equal(w.sess[ref('claude', 'p2')].step.t, '等待 1 项回报');
});

test('同一个会话只出现一次：规划者身份优先于成员身份', () => {
  // x1 先被列成组 A 的成员，后面又是组 B 的规划者（服务端保证不给；这里是防御）
  const gA = group('grp_0000000a', KEY.bb, { agent: 'claude', id: 'pa' }, [member('codex', 'x1', { live: 'working' }), member('agy', 'm1', { live: 'working' })], { goal: '甲' });
  const gB = group('grp_0000000b', KEY.bb, { agent: 'codex', id: 'x1' }, [member('agy', 'm2', { live: 'working' })], { goal: '乙' });
  const runs = [run('claude', 'pa', { ws: KEY.bb }), run('codex', 'x1', { ws: KEY.bb }), run('agy', 'm1', { ws: KEY.bb }), run('agy', 'm2', { ws: KEY.bb })];
  for (const groups of [[gA, gB], [gB, gA]]) {
    const v = deriveView(base({ runs, groups }));
    const X = v.sess[ref('codex', 'x1')];
    assert.deepEqual([X.role, X.group, X.calledBy], ['planner', 'grp_0000000b', null], '是乙的规划者');
    assert.deepEqual(v.groups.grp_0000000a.members, [ref('agy', 'm1')], '甲的成员里没有它');
    assert.equal(v.count, 4);
    assert.deepEqual([v.spaces[0].stats.run, v.spaces[0].stats.total], [4, 4], '不多算');
    const all = rowsOf(v, v.spaces[0]);
    assert.equal(new Set(all).size, all.length, '每个键只出现一次');
  }
});

test('同一个会话只出现一次：被列成两个组的规划者时只认先到的组；同一个成员在两个组里只算先到的', () => {
  const g1 = group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { live: 'working' })], { goal: '先到的' });
  const g2 = group('grp_00000002', KEY.bb, { agent: 'claude', id: 'p1' }, [member('agy', 'm2', { live: 'working' })], { goal: '后到的' });
  const g3 = group('grp_00000003', KEY.bb, { agent: 'claude', id: 'p3' }, [member('codex', 'm1', { live: 'working' }), member('agy', 'm3', { live: 'working' })], { goal: '第三个' });
  const runs = [run('claude', 'p1', { ws: KEY.bb }), run('claude', 'p3', { ws: KEY.bb }), run('codex', 'm1', { ws: KEY.bb }), run('agy', 'm2', { ws: KEY.bb }), run('agy', 'm3', { ws: KEY.bb })];
  const v = deriveView(base({ runs, groups: [g1, g2, g3], recent: [recent('codex', 'm1', { ws: KEY.bb, unread: true })] }));
  assert.deepEqual(Object.keys(v.groups).sort(), ['grp_00000001', 'grp_00000003'], '后到的那个组整组不画');
  assert.equal(v.sess[ref('claude', 'p1')].title, '先到的');
  assert.deepEqual(v.spaces[0].loose, [ref('agy', 'm2')], '它的成员照散会话处理');
  assert.deepEqual([v.groups.grp_00000001.members, v.groups.grp_00000003.members], [[ref('codex', 'm1')], [ref('agy', 'm3')]]);
  assert.equal(v.count, 5);
  assert.equal(v.spaces[0].stats.total, 5);
});

test('临时对话只有一个：总览里还没有临时桶时认推送随带的 wsInfo', () => {
  const info = [{ key: KEY.tmp, path: 'C:\\Users\\u\\.bridge-quickchat', name: '临时对话', temp: true }];
  const runs = [run('claude', 'a1', { ws: '', title: '没有工作目录' }), run('claude', 'a2', { ws: KEY.tmp, title: '临时对话里的' })];
  const v = deriveView(base({ workspaces: [BB, MR], runs, wsInfo: info }));
  const temps = v.spaces.filter((s) => s.temp);
  assert.deepEqual(temps.map((s) => [s.id, s.name, s.loose.length]), [[KEY.tmp, '临时对话', 2]]);
  assert.deepEqual(v.unknownWs, []);
  // 按键的表、Map 两种写法也认
  const asMap = deriveView(base({ workspaces: [BB, MR], runs, wsInfo: new Map(info.map((w) => [w.key, w])) }));
  assert.equal(asMap.spaces.filter((s) => s.temp).length, 1);
  // 总览与 wsInfo 都没有临时桶、也没有落在它里面的会话：照旧现造一个
  const none = deriveView(base({ workspaces: [BB, MR], runs: [runs[0]] }));
  assert.deepEqual(none.spaces.filter((s) => s.temp).map((s) => s.id), [TEMP_SPACE]);
});

test('稳定键：新会话拿到 id 的同一帧就结束（在跑表里已经没有它，只剩一条头一回出现的结局）——还是同一行', () => {
  const started = T0 - 5000;
  const fresh = run('claude', null, { ws: KEY.mr, title: '很快就答完的', startedAt: started });
  const other = recent('claude', 'old', { ws: KEY.mr, at: T0 - 1000, unread: false });   // 同一家同一处、早就在列表里的结局：不能把这一行认走
  const a = deriveView(base({ runs: [fresh], recent: [other] }));
  const key = `claude:new:${started}`;
  assert.deepEqual(Object.keys(a.sess), [key]);
  const done = recent('claude', 'a1', { ws: KEY.mr, title: '很快就答完的', at: T0 + 500, text: '答完了' });
  const b = deriveView(base({ runs: [], recent: [done, other], now: T0 + 600 }), a);
  assert.deepEqual(Object.keys(b.sess), [key], '键沿用，不退场再进场');
  assert.deepEqual([b.sess[key].ref, b.sess[key].st, b.sess[key].result], [ref('claude', 'a1'), 'done', '答完了']);
  assert.deepEqual(diffFx(a, b), [{ type: 'knock', sid: key }], '只敲一下，不多演飞滴');
  assert.deepEqual(seenRefsFor(b, key), [{ ref: ref('claude', 'a1'), at: T0 + 500 }]);
  // 再下一份还是它
  assert.deepEqual(Object.keys(deriveView(base({ recent: [done, other], now: T0 + 900 }), b).sess), [key]);
});

test('稳定键：同一帧结束时不乱认——别家的、别的工作空间的、开工比结局还晚的都不算；两行各认各的', () => {
  const s1 = T0 - 9000, s2 = T0 - 4000;
  const f1 = run('claude', null, { ws: KEY.mr, startedAt: s1 }), f2 = run('claude', null, { ws: KEY.mr, startedAt: s2 });
  const a = deriveView(base({ runs: [f1, f2] }));
  // 别家的结局、别的工作空间的结局：不认给这两行
  const b = deriveView(base({ runs: [f1, f2], recent: [recent('codex', 'c1', { ws: KEY.mr, at: T0 }), recent('claude', 'c2', { ws: KEY.bb, at: T0 })] }), a);
  assert.deepEqual(Object.keys(b.sess).sort(), [f1.ref, f2.ref, ref('claude', 'c2'), ref('codex', 'c1')].sort());
  // 两行同一帧都结束：结局早于第二行开工的那条只能是第一行的；另一条认给开工最晚的那一行
  const r1 = recent('claude', 'd1', { ws: KEY.mr, at: T0 - 6000, text: '第一行的' }), r2 = recent('claude', 'd2', { ws: KEY.mr, at: T0 - 100, text: '第二行的' });
  const c = deriveView(base({ recent: [r2, r1] }), a);
  assert.deepEqual([c.sess[f1.ref].result, c.sess[f2.ref].result], ['第一行的', '第二行的']);
  assert.equal(c.count, 2);
  // 在跑表里对得上开始时刻的那条先认领：一行拿到 id 接着跑、另一行同一帧结束
  const live = run('claude', 'e1', { ws: KEY.mr, startedAt: s2 });
  const d = deriveView(base({ runs: [live], recent: [recent('claude', 'e2', { ws: KEY.mr, at: T0 - 50, text: '结束的那行' })] }), a);
  assert.deepEqual([d.sess[f2.ref].ref, d.sess[f2.ref].st, d.sess[f1.ref].ref, d.sess[f1.ref].st], [live.ref, 'run', ref('claude', 'e2'), 'done']);
  // 首份（没有上一份）不做这种猜测
  assert.deepEqual(Object.keys(deriveView(base({ recent: [r2] })).sess), [r2.ref]);
});

test('成员的时长起点不闪跳：在「在跑表里」与「只有组说它在干活」之间来回时是同一个，第二行也不空一拍', () => {
  const started = T0 - 300_000;   // 5 分钟前开工
  const g = () => [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { title: '审查', live: 'working' })])];
  const inRuns = run('codex', 'm1', { ws: KEY.bb, startedAt: started, step: step('tool', '运行：npm test') });
  const a = deriveView(base({ runs: [inRuns], groups: g() }));
  assert.deepEqual([row(a, 'codex', 'm1').t0, row(a, 'codex', 'm1').step.t], [started, 'npm test']);
  // 这一拍在跑表里没有它，组还说它在干活
  const b = deriveView(base({ runs: [], groups: g(), now: T0 + 1000 }), a);
  assert.deepEqual([row(b, 'codex', 'm1').st, row(b, 'codex', 'm1').t0, row(b, 'codex', 'm1').step.t], ['run', started, 'npm test']);
  // 再回到在跑表里：起点还是那一个，活动接着上一份的节奏（不当成新开工）
  const c = deriveView(base({ runs: [{ ...inRuns, step: step('tool', '运行：git status') }], groups: g(), now: T0 + 2000 }), b);
  assert.equal(row(c, 'codex', 'm1').t0, started);
  assert.equal(row(c, 'codex', 'm1').step.t, 'npm test', '最短停留还没到，不换');
  assert.deepEqual(diffFx(a, b).concat(diffFx(b, c)), []);
  // 后台态同理
  const bgRun = run('codex', 'm1', { ws: KEY.bb, startedAt: started, state: 'background', bg: 2 });
  const gb = () => [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { title: '审查', live: 'background' })])];
  const d = deriveView(base({ runs: [bgRun], groups: gb(), now: T0 }));
  const e = deriveView(base({ runs: [], groups: gb(), now: T0 + 7000 }), d);
  const f = deriveView(base({ runs: [bgRun], groups: gb(), now: T0 + 9000 }), e);
  assert.deepEqual([row(e, 'codex', 'm1').t0, row(f, 'codex', 'm1').t0], [row(d, 'codex', 'm1').t0, row(d, 'codex', 'm1').t0]);
  assert.equal(row(e, 'codex', 'm1').step.t, '2 项后台任务');
  // 头一回见到就只有组说它在干活：没有开工时刻可用，从现在起算
  const g0 = deriveView(base({ groups: g(), now: T0 + 50 }));
  assert.equal(row(g0, 'codex', 'm1').t0, T0 + 50);
});

test('只有组说它在干活的成员：接上时节奏照样往前走，wakeAt 不停在过去（不让调用方空转重算）', () => {
  const g = () => [group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [member('codex', 'm1', { title: '审查', live: 'working' })])];
  const r = (text) => run('codex', 'm1', { ws: KEY.bb, step: step('tool', text) });
  let v = deriveView(base({ runs: [r('运行：npm test')], groups: g(), now: T0 }));
  v = deriveView(base({ runs: [r('运行：git status')], groups: g(), now: T0 + 1000 }), v);
  assert.equal(v.wakeAt, T0 + MIN_DWELL_MS, '有一个值在排队');
  assert.equal(row(v, 'codex', 'm1').step.t, 'npm test');
  // 从在跑表里消失、组还说它在干活，而且这个不一致持续了好几拍
  let last = v.wakeAt;
  for (const now of [T0 + 2000, T0 + 5700, T0 + 10_700, T0 + 15_700]) {
    v = deriveView(base({ runs: [], groups: g(), now }), v);
    assert.ok(v.wakeAt === 0 || (v.wakeAt > now && v.wakeAt >= last), `wakeAt 要么为空、要么在此刻之后（now=${now - T0}, wakeAt=${v.wakeAt && v.wakeAt - T0}）`);
    if (v.wakeAt) last = v.wakeAt;
    assert.equal(row(v, 'codex', 'm1').st, 'run');
  }
  assert.equal(row(v, 'codex', 'm1').step.t, 'git status', '排着的那个值到点换上');
  assert.equal(v.wakeAt, 0);
});

test('全组暂停：因暂停停下的组员与规划者画成已暂停，不画成失败；暂停之前就失败的、没停下来的照原样', () => {
  const at = T0 - 60_000;
  const stopped = (t) => ({ state: 'stopped', endedAt: t, result: '' });
  const make = (o = {}) => ({ ...group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [
    member('codex', 'm1', { call: stopped(at + 500) }), member('agy', 'm2', { call: stopped(at - 5000) }),
    member('claude', 'm3', { reported: true, call: { state: 'done', endedAt: at - 9000, result: '好' } }), member('claude', 'm4', { live: 'working' }),
  ]), ...o });
  const v = deriveView(base({ groups: [make({ paused: true, pausedAt: at })], runs: [run('claude', 'm4', { ws: KEY.bb })] }));
  const st = (view) => ['p1', 'm1', 'm2', 'm3', 'm4'].map((n) => row(view, { p1: 'claude', m1: 'codex', m2: 'agy' }[n] || 'claude', n).st);
  assert.deepEqual(st(v), ['paused', 'paused', 'err', 'seen', 'run']);
  assert.deepEqual([v.groups.g.paused, v.groups.g.pausedAt, row(v, 'claude', 'p1').step, row(v, 'claude', 'p1').t0], [true, at, { k: 'pause', t: '已暂停', mono: false, w: 'paused' }, at]);
  // 停下不留最近结局：暂停之后冒出来的未读结局是真的（用户直接和它说了话），不盖成已暂停
  const rec = deriveView(base({ groups: [make({ paused: true, pausedAt: at })], recent: [
    recent('claude', 'p1', { ws: KEY.bb, outcome: 'error', at: at + 900 }), recent('codex', 'm1', { ws: KEY.bb, at: at + 900 })] }));
  assert.deepEqual([row(rec, 'claude', 'p1').st, row(rec, 'claude', 'p1').halt, row(rec, 'codex', 'm1').st], ['err', true, 'done']);
  // 继续之后还没轮到叫起来的组员：调用仍是 stopped，不闪成失败、不敲一下；之后真的又失败了照样画
  const g2 = make(), back = deriveView(base({ groups: [g2] }), v), again = deriveView(base({ groups: [g2] }), back);
  assert.deepEqual([row(back, 'codex', 'm1').st, row(again, 'codex', 'm1').st, row(again, 'agy', 'm2').st], ['idle', 'idle', 'err']);
  assert.ok(!diffFx(v, back).some((e) => e.type === 'knock' && e.sid === ref('codex', 'm1')));
  const twice = deriveView(base({ groups: [make({ paused: true, pausedAt: at + 60_000 })] }), again);
  assert.deepEqual([row(twice, 'codex', 'm1').st, row(twice, 'agy', 'm2').st], ['paused', 'err'], '还没叫起来又暂停一次：仍是已暂停');
  assert.equal(row(deriveView(base({ groups: [g2], recent: [recent('codex', 'm1', { ws: KEY.bb, at: at + 900 })] }), rec), 'codex', 'm1').st, 'done', '暂停期间的新结果，继续之后还在');
  const g3 = make(); g3.members[0].call = { state: 'failed', endedAt: at + 8000, result: 'x' };
  assert.equal(row(deriveView(base({ groups: [g3] }), again), 'codex', 'm1').st, 'err');
  // 项目对话的组不带 pausedAt：还有组员在跑时照原来的画
  const proj = deriveView(base({ groups: [make({ kind: 'project', paused: true })], runs: [run('claude', 'm4', { ws: KEY.bb })] }));
  assert.deepEqual([row(proj, 'claude', 'p1').st, row(proj, 'claude', 'p1').halt, row(proj, 'codex', 'm1').st], ['bg', true, 'err']);
  // 规划者自己来停的，它这一轮还在跑；未读的结果也不盖掉：照原样画，另带 halt
  const busy = deriveView(base({ groups: [make({ paused: true, pausedAt: at })], runs: [run('claude', 'p1', { ws: KEY.bb })] }));
  assert.deepEqual([row(busy, 'claude', 'p1').st, row(busy, 'claude', 'p1').halt], ['run', true]);
  const idle = make({ paused: true, pausedAt: at });
  idle.members.pop(); idle.counts.working = 0;
  const done = deriveView(base({ groups: [idle], recent: [recent('claude', 'p1', { ws: KEY.bb })] }));
  assert.deepEqual([row(done, 'claude', 'p1').st, row(done, 'claude', 'p1').halt], ['done', true]);
  // 没有 paused（老服务端、没暂停）：和原来一样
  const old = deriveView(base({ groups: [make()], runs: [run('claude', 'm4', { ws: KEY.bb })] }));
  assert.deepEqual([st(old), 'paused' in old.groups.g, 'halt' in row(old, 'claude', 'p1')], [['bg', 'err', 'err', 'seen', 'run'], false, false]);
  assert.deepEqual(diffFx(old, v).filter((e) => e.type !== 'spawn'), [], '暂停不敲一下、不演回报');
});

test('组员在等什么：写第一项任务，多于一项带总数；停滞的照旧写停滞；断网等恢复的不算失败、不计入运行中', () => {
  const g = group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [
    { ...member('codex', 'm1', { live: 'background' }), tasks: ['npm test', 'build'] },
    { ...member('agy', 'm2', { live: 'background' }), tasks: ['录像票'] },
    { ...member('claude', 'm3', { live: 'background' }), tasks: ['npm test'] },
    { ...member('claude', 'm4', { call: { state: 'failed', endedAt: T0 - 5000, result: '403' } }), offline: true },
  ]);
  const bg = (a, n, o) => ({ ...run(a, n, { ws: KEY.bb, state: 'background' }), ...o });
  const v = deriveView(base({ groups: [g], runs: [bg('codex', 'm1', { bg: 5 }), bg('agy', 'm2', { bg: 1, bgSince: T0 - 9000 }), bg('claude', 'm3', { bgSince: T0 - 9000, bgStalled: true })],
    recent: [recent('claude', 'm4', { ws: KEY.bb, outcome: 'error' })] }));
  assert.deepEqual(['codex:m1', 'agy:m2', 'claude:m3', 'claude:m4'].map((x) => { const r = row(v, ...x.split(':')); return [r.st, [r.step.t, r.step.tail].filter(Boolean).join(' '), !!r.step.task]; }),
    [['bg', 'npm test 等 5 项', true], ['bg', '录像票', true], ['bg', '后台长时间无进展', false], ['bg', '等待网络恢复', false]]);
  assert.equal(v.spaces[0].stats.run, 3);
  assert.equal(awaitingReports(row(v, 'claude', 'p1')), true, '规划者仍在等回报');
  // 恢复后又在跑：以在跑表为准
  const again = deriveView(base({ groups: [g], runs: [run('claude', 'm4', { ws: KEY.bb })] }), v);
  assert.equal(row(again, 'claude', 'm4').st, 'run');
  // 恢复后组表先说它在等后台、在跑表还没跟上：不再写「等待网络恢复」
  const g4 = group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [member('claude', 'm4', { live: 'background' })]);
  assert.equal(row(deriveView(base({ groups: [g4] }), v), 'claude', 'm4').step.t, '后台运行中');
  // 只剩断网的组员：规划者不当成已经收尾
  const only = group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [g.members[3]]);
  assert.equal(row(deriveView(base({ groups: [only], recent: [recent('claude', 'p1', { ws: KEY.bb, unread: false })] })), 'claude', 'p1').step.t, '等待 1 项回报');
});

test('组员的答复：请规划者决定的一直标着；普通的交付在全组收尾后不再标；没有这几个字段时不带', () => {
  const m = (n, kind, o = {}) => ({ ...member('codex', n, { reported: true, call: { state: 'done', endedAt: T0 - 5000, result: 'r' }, ...o }), ...(kind ? { answer: { at: T0 - 5000, text: 'x' + n, kind }, todo: true } : {}) });
  const V = (members, o = {}) => deriveView(base({ groups: [group('g', KEY.bb, { agent: 'claude', id: 'p1' }, members)], ...o }));
  const going = V([m('m1', 'deliver'), m('m2', 'ask'), m('m3', null, { reported: false, live: 'working', call: null }), { ...m('m4', 'deliver'), todo: false }, { ...m('m5', ''), via: 'joined' }]);
  const todo = (v) => ['m1', 'm2', 'm4', 'm5'].map((n) => row(v, 'codex', n)?.todo);
  assert.deepEqual(todo(going), ['deliver', 'ask', undefined, undefined]);
  assert.deepEqual([row(going, 'codex', 'm2').answer, row(going, 'codex', 'm5').joined, 'joined' in row(going, 'codex', 'm1')], ['xm2', true, false]);
  const all = [m('m1', 'deliver'), m('m2', 'ask')];
  assert.deepEqual(todo(V(all)).slice(0, 2), [undefined, 'ask']);
  assert.deepEqual(todo(V(all, { runs: [run('claude', 'p1', { ws: KEY.bb })] })).slice(0, 2), ['deliver', 'ask'], '规划者正在处理时还标着');
});

test('全组暂停：调用记录看不出来的（用户自己开的那一轮被停下、早已回报又被叫起来）凭服务端的 halted 画成已暂停；没带的照旧', () => {
  const done = { state: 'done', endedAt: T0 - 90_000, result: '好' };
  const g = { ...group('g', KEY.bb, { agent: 'claude', id: 'p1' }, [
    { ...member('claude', 'j1'), halted: true }, { ...member('claude', 'k1', { reported: true, call: done }), halted: true }, member('claude', 'l1', { reported: true, call: done }),
  ]), active: true, paused: true, pausedAt: T0 - 60_000 };
  const v = deriveView(base({ groups: [g] }));
  assert.deepEqual(['j1', 'k1', 'l1'].map((id) => row(v, 'claude', id).st), ['paused', 'paused', 'seen']);
});

test('长目标只在列表里显示单行摘要，编辑用的原文不变', () => {
  const goal = '甲\n  乙' + '末'.repeat(300);
  const g = group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [], { goal });
  const v = deriveView(base({ groups: [g] }));
  const row = v.groups[g.id];
  assert.equal(v.sess[row.planner].title, '甲 乙' + '末'.repeat(196) + '…');
  assert.equal(g.goal, goal);
});
