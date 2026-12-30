// 新建目标与工作组详情的纯逻辑（components/collab/sheetsCore.js）：校验、提交状态机、规划者选项、失败文案、
// 严格模式能不能开、接任候选、成员状态词。数据用回放台的造数据工具（web/scripts/collab-qa/make.mjs，形状照服务端）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GOAL_MAX, PLANNER_AGENTS, normGoal, goalProblem, collabSpaces, plannerChoices, defaultPlanner,
  goalForm, goalStep, canSubmit, beginSubmit, withDeadline, SUBMIT_DEADLINE_MS, UNCONFIRMED_AFTER_MS, goalRequest, createErrorText, groupErrorText, clipTitle,
  isVacant, strictState, canHandover, handoverCandidates, memberState, byName, sortSuggestions, unmovedText } from './sheetsCore.js';
import { KEY, T0, ws, collabWs, run, recent, member, group, ref, sid, AGENTS } from '../../../scripts/collab-qa/make.mjs';
import { deriveView, findRow } from '../../lib/collab/viewCore.js';

const BB = collabWs(KEY.bb, 'bridge build');
const MR = ws(KEY.mr, 'Model Ratings');
const DOCS = collabWs(KEY.docs, 'docs', { collab: { agents: ['claude', 'dimensio'] } });
const TMP = ws(KEY.tmp, '临时对话', { temp: true, collab: { since: 0 } });
const err = (status, body) => Object.assign(new Error('HTTP ' + status), { status, body });
const COLLOQUIAL = /了|在跑|等你|搞|一下/;
const UNC = (a) => `规划者会话状态未确认，可到 ${a} 分页查看。该会话若在 2 分钟内写入看板，将自动归入此目标。`;

test('目标：归一与校验', () => {
  assert.equal(normGoal('  把登录页\n\n  的报错  修好 '), '把登录页\n\n  的报错  修好');
  assert.equal(goalProblem(''), 'empty');
  assert.equal(goalProblem(' \n\t '), 'empty');
  assert.equal(goalProblem('a'.repeat(GOAL_MAX)), '');
  assert.equal(goalProblem('a'.repeat(GOAL_MAX + 1)), 'long');
  assert.equal(goalProblem('a  '.repeat(11000)), 'long');
});

test('能新建目标的协作空间：开了协作、有路径，临时对话不算', () => {
  assert.deepEqual(collabSpaces([BB, MR, DOCS, TMP, null, { key: 'x', collab: {} }]).map((w) => w.key), [KEY.bb, KEY.docs]);
});

test('规划者选项：三家、dimensio 不出；按身份能用的与空间放行的取；总览没到只给 Claude', () => {
  assert.deepEqual(PLANNER_AGENTS, ['claude', 'codex', 'agy']);
  assert.deepEqual(plannerChoices(AGENTS, BB), [{ value: 'claude', label: 'Claude' }, { value: 'codex', label: 'Codex' }, { value: 'agy', label: 'Antigravity' }]);
  assert.deepEqual(plannerChoices(AGENTS, DOCS).map((c) => c.value), ['claude'], '空间只放行 Claude 与 dimensio');
  assert.deepEqual(plannerChoices(AGENTS.filter((a) => a.id !== 'agy'), BB).map((c) => c.value), ['claude', 'codex'], '这个身份没有 Antigravity');
  assert.deepEqual(plannerChoices([], BB).map((c) => c.value), ['claude']);
  assert.deepEqual(plannerChoices(['codex', 'agy'], BB).map((c) => c.value), ['codex', 'agy'], '也认 id 字符串');
  assert.equal(defaultPlanner(plannerChoices(AGENTS, BB)), 'claude');
  assert.equal(defaultPlanner(plannerChoices(AGENTS, BB), 'agy'), 'agy');
  assert.equal(defaultPlanner(plannerChoices(['codex', 'agy'], BB), 'dimensio'), 'codex');
  assert.equal(defaultPlanner([]), '');
});

test('提交状态机：合格才提交；等待中不接编辑与重复提交；失败回到编辑并带原因；改动清掉原因', () => {
  let f = goalForm({ ws: KEY.bb, planner: 'claude' });
  assert.equal(f.phase, 'edit');
  assert.equal(canSubmit(f), false, '空目标');
  assert.equal(goalStep(f, { type: 'submit' }), f, '不合格时提交不变');
  f = goalStep(f, { type: 'input', value: '整理测试' });
  assert.equal(canSubmit(f), true);
  assert.equal(canSubmit({ ...f, planner: '' }), false, '没有规划者');
  assert.equal(canSubmit({ ...f, ws: '' }), false, '没有空间');
  assert.equal(canSubmit({ ...f, goal: 'x'.repeat(GOAL_MAX + 1) }), false, '超长');

  const busy = goalStep(f, { type: 'submit' });
  assert.equal(busy.phase, 'submitting');
  assert.equal(canSubmit(busy), false);
  assert.equal(goalStep(busy, { type: 'submit' }), busy, '重复提交不接');
  assert.equal(goalStep(busy, { type: 'input', value: '别的' }), busy, '等待中不改目标');
  assert.equal(goalStep(busy, { type: 'space', ws: KEY.docs }), busy, '等待中不换空间');
  assert.equal(goalStep(busy, { type: 'planner', value: 'codex' }), busy, '等待中不换规划者');

  const failed = goalStep(busy, { type: 'fail', error: '原因' });
  assert.equal(failed.phase, 'edit');
  assert.equal(failed.error, '原因');
  assert.equal(failed.goal, '整理测试', '失败保留已填的目标');
  assert.equal(goalStep(failed, { type: 'input', value: '整理测试 2' }).error, '');
  assert.equal(goalStep(failed, { type: 'planner', value: 'codex' }).error, '');
  assert.equal(goalStep(failed, { type: 'fail', error: 'x' }), failed, '不在等待中的失败不接');
  assert.equal(goalStep(failed, { type: 'done' }), failed, '不在等待中的成功不接');

  const done = goalStep(goalStep(failed, { type: 'submit' }), { type: 'done' });
  assert.equal(done.phase, 'done');
  assert.equal(goalStep(done, { type: 'submit' }), done, '建成之后不再提交');
  assert.equal(goalStep(done, { type: 'input', value: 'x' }), done);

  const moved = goalStep(f, { type: 'space', ws: KEY.docs, planner: 'claude' });
  assert.equal(moved.ws, KEY.docs);
  assert.equal(goalStep(f, { type: 'space', ws: KEY.docs }).planner, 'claude', '不给规划者就沿用');
  assert.deepEqual(goalRequest({ ...f, goal: ' 整理  测试 ', planner: 'agy' }, BB), { path: BB.path, goal: '整理  测试', agent: 'agy' });
});

test('新建目标失败的文案：按状态码与原文归类，写中性的话', () => {
  const cases = [
    [new TypeError('Failed to fetch'), 'claude', '无法连接服务器'],
    [err(403, { error: '这个协作空间没让 Antigravity 参与' }), 'agy', '此协作空间未启用 Antigravity'],
    [err(403, { error: '「agy」对你没开' }), 'agy', '当前账号无法以 Antigravity 作为规划者'],
    [err(409, { error: 'x' }), 'codex', '创建工作组失败：与当前设置冲突'],
    [err(501, { error: 'dimensio 还不能从这里直接开新会话' }), 'dimensio', 'dimensio 不支持在此新建会话'],
    [err(502, { error: 'Codex 没回会话 id，工作组还没建（状态：未知）：如果那个 Codex 会话其实开出来了…' }), 'codex', UNC('Codex')],
    [err(502, '<html>Bad gateway</html>'), 'claude', UNC('Claude')],
    [err(524, ''), 'agy', UNC('Antigravity')],
    [err(500, { error: '等了 90 秒还没开始（服务端可能很忙），稍后用 overview 看看（工作组还没建：如果那个…）' }), 'claude', UNC('Claude')],
    [err(504, { error: '超时（工作组还没建：…）' }), 'claude', UNC('Claude')],
    [err(409, { error: '这个目标刚才已经在建了（工作组 grp_1），规划者会话可能晚一点才开出来…' }), 'codex', '该目标正在创建。可到 Codex 分页查看。'],
    [err(409, { error: 'Codex 的严格模式还没做' }), 'codex', '创建工作组失败：与当前设置冲突'],
    [err(500, { error: '工作组没能保存' }), 'claude', '创建工作组失败：服务器异常'],
    [err(400, { error: '这个文件夹还没开协作：先把它设成协作空间' }), 'claude', '此文件夹未开启协作'],
    [err(400, { error: 'goal 要 1–32000 字' }), 'claude', '目标需为 1–32000 字'],
    [err(429, { error: 'x' }), 'claude', '用量已达上限'],
    [err(418, null), 'claude', '创建工作组失败（418）'],
    // 开规划者会话明确失败（服务端不再附「工作组还没建」、不锁目标）：原始的 4xx / 5xx，归普通的失败，不归「状态未确认」
    [err(400, { error: '模型名不对：claude-nope' }), 'claude', '请求无效'],
    [err(500, { error: '同时运行的会话已达上限' }), 'codex', '创建工作组失败：服务器异常'],
    [err(504, { error: '等了 90 秒还没开始（服务端可能很忙）' }), 'claude', '创建工作组失败：服务器异常'],
  ];
  for (const [e, agent, want] of cases) {
    const got = createErrorText(e, agent);
    assert.equal(got, want, `${e.status || 'network'} ${agent}`);
    assert.doesNotMatch(got, COLLOQUIAL, got);
  }
});

test('工作组详情失败的文案：严格模式、接任、读取', () => {
  const cases = [
    [err(409, { error: 'Codex 的严格模式还没做（本期只有 Claude 规划者能开）' }), 'strict', '', '仅 Claude 规划者支持此设置'],
    [err(409, { error: '项目对话的组恒为严格模式（协调者只派活），关不掉' }), 'strict', '', '项目对话的工作组始终开启此设置'],
    [err(409, { error: '这个组眼下没有规划者：先指定接任者' }), 'strict', '', '工作组待接任，暂无法开启此设置'],
    [err(409, { error: 'agy:x 已经是工作组 grp_1 的组员：不能同时管这个组' }), 'handover', 'agy', '此会话已属于另一个工作组'],
    [err(409, { error: '项目对话的组不能接任：…' }), 'handover', 'claude', '项目对话的工作组不支持接任'],
    [err(409, { error: '这个组开着严格模式，而 Codex 的严格模式还没做' }), 'handover', 'codex', '规划者只分派时仅 Claude 可接任'],
    [err(409, { error: '没能接任：内核没答应' }), 'handover', 'claude', '接任失败'],
    [err(400, { error: '它已经是这个组的规划者了' }), 'handover', 'claude', '此会话已是规划者'],
    [err(400, { error: '接任者要是同一个协作空间里的会话' }), 'handover', 'claude', '接任者需在同一协作空间内'],
    [err(403, { error: '这个协作空间没让 Codex 参与' }), 'handover', 'codex', '此协作空间未启用 Codex'],
    [err(404, { error: '没有这个会话（或者它不是你的）' }), 'handover', 'claude', '会话不存在'],
    [err(404, { error: '没有工作组 grp_1' }), 'goal', '', '工作组不存在'],
    [err(503, { error: '确认不了那个会话还在不在，稍后再试' }), 'handover', 'claude', '无法确认会话状态'],
    [err(501, { error: '内核还没有改挂父子的口' }), 'handover', 'claude', '当前服务器不支持接任'],
    [err(500, { error: '接任没完成：组记录没能保存' }), 'handover', 'claude', '接任失败'],
    [err(400, { error: 'goal 最多 32000 字' }), 'goal', '', '目标需为 1–32000 字'],
    [err(500, { error: '工作组没能保存' }), 'archive', '', '保存失败'],
    [err(500, null), 'load', '', '工作组读取失败'],
    [new TypeError('Failed to fetch'), 'strict', '', '无法连接服务器'],
  ];
  for (const [e, op, agent, want] of cases) {
    const got = groupErrorText(e, op, agent);
    assert.equal(got, want, `${op} ${e.status || 'network'}`);
    assert.doesNotMatch(got, COLLOQUIAL, got);
  }
});

test('严格模式能不能动：只有 Claude 规划者能开；开着的总能关；project 恒开', () => {
  const g = group('grp_a', KEY.bb, { agent: 'claude', id: 1 });
  assert.deepEqual(strictState(g), { on: false, locked: false, why: '' });
  const codex = group('grp_b', KEY.bb, { agent: 'codex', id: 2 });
  assert.equal(strictState(codex).locked, true);
  assert.equal(strictState(codex).why, '仅 Claude 规划者支持');
  assert.equal(strictState({ ...codex, strict: true }).locked, false, '开着的可以关');
  const vac = group('grp_c', KEY.bb, null);
  assert.equal(isVacant(vac), true);
  assert.equal(strictState(vac).locked, true);
  assert.equal(strictState(vac).why, '工作组待接任');
  const proj = { ...g, kind: 'project', strict: true };
  assert.deepEqual(strictState(proj), { on: true, locked: true, why: '项目对话的工作组始终开启此设置' });
  assert.equal(canHandover(proj), false);
  assert.equal(canHandover(g), true);
});

test('接任候选：组员在前（直属在前），同空间的其余会话在后；不列规划者、dimensio、没了的、别组的、没 id 的', () => {
  const g = group('grp_a', KEY.bb, { agent: 'claude', id: 1 }, [
    member('claude', 12, { depth: 3, title: '孙辈' }),
    member('agy', 10, { title: '录屏分析', live: 'working' }),
    member('dimensio', 11, { title: '批量重命名' }),
    member('codex', 13, { title: '没了', live: 'gone' }),
  ]);
  const other = group('grp_b', KEY.bb, { agent: 'claude', id: 20 }, [member('codex', 21)]);
  const runs = [
    run('codex', 30, { ws: KEY.bb, title: '复查改动' }),
    run('codex', 21, { ws: KEY.bb, title: '别组的组员' }),
    run('claude', 20, { ws: KEY.bb, title: '别组的规划者' }),
    run('claude', null, { ws: KEY.bb, title: '还没拿到 id' }),
    run('claude', 31, { ws: KEY.mr, title: '别的空间' }),
    run('claude', 1, { ws: KEY.bb, title: '现任规划者' }),
  ];
  const rec = [recent('agy', 32, { ws: KEY.bb, title: '看过的散会话' }), recent('dimensio', 33, { ws: KEY.bb })];
  const list = handoverCandidates(g, { runs, recent: rec, groups: [g, other] });
  assert.deepEqual(list.map((c) => c.title), ['录屏分析', '孙辈', '复查改动', '看过的散会话']);
  assert.deepEqual(list.map((c) => c.member), [true, true, false, false]);
  assert.equal(list[0].ref, ref('agy', 10));
  assert.equal(list[0].sessionId, sid(10));
  assert.ok(list.every((c) => !c.blocked));

  const strict = { ...g, strict: true };
  assert.deepEqual(handoverCandidates(strict, { runs, recent: rec, groups: [strict, other] }).map((c) => c.blocked), ['strict', '', 'strict', 'strict'],
    '严格模式下别家列出但不能选');
  assert.deepEqual(handoverCandidates({ ...g, kind: 'project' }, { runs }), [], 'project 不能接任');
  const vac = group('grp_v', KEY.bb, null, [member('claude', 40, { title: '留下的组员' })]);
  assert.deepEqual(handoverCandidates(vac, {}).map((c) => c.title), ['留下的组员'], '空缺组：组员都能接');
  assert.deepEqual(handoverCandidates(null), []);
});

test('成员状态词：有通览那一行以它为准，没有按成员记录推', () => {
  assert.deepEqual(memberState(null, { st: 'need', need: { kind: 'permission' } }), { st: 'need', word: '待批准' });
  assert.deepEqual(memberState(null, { st: 'need', need: { kind: 'question' } }), { st: 'need', word: '待回复' });
  assert.deepEqual(memberState(null, { st: 'seen' }), { st: 'seen', word: '已回报' });
  assert.deepEqual(memberState(null, { st: 'bg' }), { st: 'bg', word: '后台运行中' });
  assert.deepEqual(memberState(null, { st: 'idle' }), { st: 'idle', word: '' });
  assert.equal(memberState(member('claude', 1, { live: 'working' })).word, '运行中');
  assert.equal(memberState(member('claude', 1, { reported: true })).word, '已回报');
  assert.equal(memberState(member('claude', 1, { call: { state: 'failed' } })).word, '失败');
  assert.equal(memberState(member('claude', 1, { live: 'gone' })).st, 'idle', '会话没了：环按闲置画');
  assert.equal(memberState(member('claude', 1)).word, '');
  assert.equal(memberState(member('claude', 1, { reported: true }), { st: 'run' }).word, '运行中', '通览那一行优先');
});

test('成员状态词：通览里的行（不带 call）对上成员记录——被停止的写「已停止」；规划者已读写「已完成」', () => {
  // 照真实数据：派生出视图，再用分工表的取法（成员记录 + findRow 找到的那一行）
  const stopped = member('codex', 'm1', { title: '跑单测', call: { state: 'stopped', endedAt: T0 - 1000, result: '' } });
  const failed = member('agy', 'm2', { title: '审查', call: { state: 'failed', endedAt: T0 - 1000, result: '' } });
  const done = member('claude', 'm3', { title: '写文档', reported: true });
  const g = group('grp_00000001', KEY.bb, { agent: 'claude', id: 'p1' }, [stopped, failed, done]);
  const v = deriveView({ workspaces: [BB], groups: [g], recent: [recent('claude', 'p1', { ws: KEY.bb, unread: false })], now: T0 });
  const rowOf = (m) => findRow(v, { ref: m.ref });
  assert.equal(rowOf(stopped).call, undefined, '通览的行没有 call 字段');
  assert.deepEqual(memberState(stopped, rowOf(stopped)), { st: 'err', word: '已停止' });
  assert.deepEqual(memberState(failed, rowOf(failed)), { st: 'err', word: '失败' });
  assert.deepEqual(memberState(done, rowOf(done)), { st: 'seen', word: '已回报' });
  const planner = v.sess[v.groups.grp_00000001.planner];
  assert.equal(planner.st, 'seen');
  assert.deepEqual(memberState(null, planner), { st: 'seen', word: '已完成' }, '同通览头行');
});

test('谁记的、建议的先后', () => {
  assert.equal(byName('user'), '用户');
  assert.equal(byName(''), '用户');
  assert.equal(byName('agy:' + sid(1)), 'Antigravity');
  assert.equal(byName('claude:' + sid(1)), 'Claude');
  const s = sortSuggestions([{ id: 's1', at: T0 - 3, done: true }, { id: 's2', at: T0 - 2 }, { id: 's3', at: T0 - 1 }, { id: 's4', at: T0, done: true }]);
  assert.deepEqual(s.map((x) => x.id), ['s3', 's2', 's4', 's1']);
});

test('防重入：已在提交中、目标不合格时不再发起；合格时进入 submitting', () => {
  const f = goalForm({ ws: KEY.bb, planner: 'claude' });
  assert.equal(beginSubmit(f, { goal: '' }), null, '目标为空');
  const busy = beginSubmit(f, { goal: '整理测试' });
  assert.equal(busy.phase, 'submitting');
  assert.equal(busy.goal, '整理测试');
  assert.equal(beginSubmit(busy, { goal: '整理测试' }), null, '已在提交中：第二下不发');
  assert.equal(beginSubmit(goalStep(busy, { type: 'done' })), null, '建成之后不发');
  assert.equal(beginSubmit(f, { goal: '整理测试', planner: '' }), null, '没有规划者');
  assert.equal(beginSubmit(null), null);
});

test('提交时限：请求先回来照用；到点按「结果未确认」收场，原请求不受影响', async () => {
  // 假定时器：记下回调，手动触发
  const timers = [];
  const later = (fn, ms) => { timers.push({ fn, ms, on: true }); return timers.length; };
  const clear = (id) => { if (timers[id - 1]) timers[id - 1].on = false; };
  const ok = withDeadline(Promise.resolve({ ok: true }), SUBMIT_DEADLINE_MS, later, clear);
  assert.deepEqual(await ok.promise, { ok: true });
  assert.equal(timers[0].ms, SUBMIT_DEADLINE_MS);
  assert.equal(timers[0].on, false, '请求回来了：定时器撤掉');

  let resolveLate;
  const slow = withDeadline(new Promise((r) => { resolveLate = r; }), SUBMIT_DEADLINE_MS, later, clear);
  timers[1].fn();
  await assert.rejects(slow.promise, (e) => e.timeout === true);
  resolveLate({ ok: true });   // 晚到的结果不再影响表单（不抛未处理的拒绝）
  assert.ok(SUBMIT_DEADLINE_MS > 90_000 && SUBMIT_DEADLINE_MS <= 110_000, '服务端最长 90 秒，前端略多一点再收场');
  let e = null;
  try { await slow.promise; } catch (x) { e = x; }
  assert.equal(createErrorText(e, 'agy'), UNC('Antigravity'));
});

test('断网：刚发出就断是「无法连接服务器」；等了一阵才断是「结果未确认」', () => {
  const net = new TypeError('Failed to fetch');
  assert.equal(createErrorText(net, 'claude', { waitedMs: 300 }), '无法连接服务器');
  assert.equal(createErrorText(net, 'claude', { waitedMs: UNCONFIRMED_AFTER_MS + 1 }), UNC('Claude'));
  assert.equal(createErrorText(net, 'codex', { waitedMs: 60_000 }), UNC('Codex'));
});

test('成员状态词补充：被停止、规划者等回报', () => {
  assert.deepEqual(memberState(member('claude', 1, { call: { state: 'stopped' } })), { st: 'err', word: '已停止' });
  assert.deepEqual(memberState(member('claude', 1, { live: 'gone' })), { st: 'idle', word: '已结束' });
  assert.deepEqual(memberState(null, { st: 'bg', step: { w: 'reports' } }), { st: 'bg', word: '等待回报' });
  assert.deepEqual(memberState(null, { st: 'err', call: { state: 'stopped' } }).word, '已停止');
});

test('菜单标题截短：两行以内，超出加省略号；短的原样', () => {
  assert.equal(clipTitle('修登录页'), '修登录页');
  assert.equal(clipTitle('  多  空白 '), '多 空白');
  const long = '把登录页的报错修好，并补上单测与回归用例，'.repeat(10);
  const c = clipTitle(long);
  assert.ok(c.endsWith('…'));
  assert.ok([...c].length <= 28, c);
  assert.ok(!/，…$/.test(c), '省略号前不留标点');
  const ascii = 'Refactor the session store and add tests for reconnection handling '.repeat(4);
  const a = clipTitle(ascii);
  assert.ok(a.endsWith('…') && a.length <= 50 && a.length > 28, a);
  // 弯引号、间隔号、省略号、带变音的字母不按全宽计：放得下的英文标题不被提前截断
  const en = '“Fix” the café · résumé · menu… for naïve users';
  assert.equal(clipTitle(en), en);
  assert.ok(clipTitle('「修复」登录页·重试…'.repeat(4)).endsWith('…'), '全角标点照旧按全宽');
  assert.ok(clipTitle('ｆｕｌｌｗｉｄｔｈ　テスト 한국어'.repeat(2)).endsWith('…'), '全角字母、假名、谚文按全宽');
  assert.equal(clipTitle('ｆｕｌｌ テスト 한국어'), 'ｆｕｌｌ テスト 한국어');
  assert.equal(clipTitle(''), '');
  assert.equal(clipTitle(null), '');
});

test('整组操作：没停下 / 没恢复的报名字（最多 3 个）；都做到了不说话；失败的说明按服务端原文归类', () => {
  const m = (n, o) => ({ ref: 'codex:abcdefgh' + n, name: 'n' + n, title: '任务' + n, ...o });
  assert.equal(unmovedText({ members: [m(1, { stopped: true })] }), '');
  assert.equal(unmovedText(null), '');
  assert.equal(unmovedText({ members: [m(1, { stopped: true }), m(2, { stopped: false }), m(3, { stopped: false, title: '', name: '' })] }), '任务2、Codex 未停止');
  assert.equal(unmovedText({ members: [1, 2, 3, 4].map((i) => m(i, { stopped: false })) }), '任务1、任务2、任务3 等 4 个会话未停止');
  assert.equal(unmovedText({ members: [m(1, { ok: true }), m(2, { ok: false })] }, 'resume'), '任务2 未恢复');
  const e = (status, error) => ({ status, body: { error } });
  const T = [
    [404, '', 'pause', '当前服务器不支持此操作'], [404, '没有工作组 grp_1', 'pause', '工作组不存在'], [404, '没有这个会话（或它不是你的）', 'join', '会话不存在'],
    [409, '这个组没有暂停', 'resume', '工作组未处于暂停状态'], [409, '它已经是工作组 grp_2 的组员：先让它退出或归档那个组', 'join', '此会话已属于工作组'],
    [409, '它和这个组已经有派生关系，不能再加入', 'join', '此会话与该工作组存在派生关系，无法加入'], [400, '只能加入同一协作空间中的会话', 'join', '仅可加入同一协作空间内的工作组'],
    [409, '它是本组派出去的会话，不能退组；不再需要就归档它', 'leave', '此会话由工作组派出，无法退出'], [500, 'x', 'pause', '暂停工作组失败'], [503, 'x', 'join', '服务暂不可用'],
  ];
  for (const [s, msg, op, want] of T) assert.equal(groupErrorText(e(s, msg), op), want, `${s} ${op} ${msg}`);
});

test('分工表的状态词：已暂停、待规划者确认、等待网络恢复；在等任务的只写「后台运行中」', () => {
  assert.deepEqual(memberState(null, { st: 'paused' }), { st: 'paused', word: '已暂停' });
  assert.deepEqual(memberState(null, { st: 'seen', todo: 'ask' }), { st: 'seen', word: '待规划者确认' });
  assert.equal(memberState(null, { st: 'run', todo: 'ask' }).word, '运行中');
  assert.equal(memberState(null, { st: 'bg', step: { t: '等待网络恢复', w: 'offline' } }).word, '等待网络恢复');
  assert.equal(memberState(null, { st: 'bg', step: { t: 'npm test', bgPhase: 'answered', task: true } }).word, '后台运行中');
  assert.deepEqual(memberState({ reported: true, todo: true, answer: { kind: 'ask' }, live: 'idle' }), { st: 'seen', word: '待规划者确认' });
});
