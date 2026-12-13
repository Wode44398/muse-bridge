// 回放台的夹具：一串带时刻的「总览 + 总线事件」，形状同服务端（src/collab/presence.mjs、groups/derive.mjs）。
// 纯数据，不含界面逻辑。用处：replay.mjs 在 node 里喂给真的 store 打出视图；单测取场景；端到端经调试口
// （window.__bridgeCollab.load / feed，见 web/src/lib/collab/debug.js）注入不好造的状态。
//
// 一个场景 = { label, steps: [{ at /* 毫秒 */, say /* 这一拍在演什么 */, ...动作 }] }，动作是其中之一：
//   { hello: 4 }                 总线连上（hello 帧的 collabV）
//   { overview: {…} }            之后 GET /api/collab/overview 回这一份
//   { ev: {…} }                  一条总线事件（collab.runs / collab.groups / collab.space …）
//   { ui: { screen, morphing } } 用户换了页（进某个分页 / 回主页）
//   { viewed: ref }              打开了这条会话（已读排队）
// 场景还可以带 lastKnown：冷启动时「上次记下的」（{ 'collab.spaces': [{ key, name, path, at }] }），连上之前先画的就是它。
import { KEY, T0, ws, collabWs, run, recent, member, group, step, overview, ref } from './make.mjs';

const BB = collabWs(KEY.bb, 'bridge build');
const MR = ws(KEY.mr, 'Model Ratings');
const TMP = ws(KEY.tmp, '临时对话', { temp: true });
const WS3 = [BB, MR, TMP];
const min = (n) => T0 - n * 60_000;

// —— 三个静态场景（同样稿 sim.svelte.js 的 SCENES）——
const idle = () => overview({ workspaces: WS3 });

function busy() {
  const members = [
    member('codex', 'm1', { title: '审查总览接口契约', live: 'working' }),
    member('agy', 'm2', { title: '录制演示并撰写文案', live: 'working' }),
    member('dimensio', 'm3', { title: '补全界面文案词条', reported: true, call: { state: 'done', endedAt: min(8), result: '新增 14 个词条键' } }),
  ];
  return overview({
    rev: 10, workspaces: WS3,
    runs: [
      run('codex', 'm1', { ws: KEY.bb, startedAt: min(9), step: step('tool', '运行：node --test src/collab', T0, { act: 'shell', obj: 'node --test src/collab' }) }),
      run('agy', 'm2', { ws: KEY.bb, startedAt: min(8), step: step('tool', 'View recording', T0, { act: 'view', obj: '录屏 第 2 段' }) }),
      run('claude', 'l1', { ws: KEY.bb, title: '修复月尘手机端掉帧', startedAt: min(31), step: step('tool', 'Read：wallpaper/moondust.js') }),
      run('codex', 'l2', { ws: KEY.mr, title: '更新 11 月评分表', startedAt: min(3), step: step('tool', '改文件：ratings.csv') }),
    ],
    groups: [group('grp_000000a1', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '为主页添加协作通览', createdAt: min(14), lastAt: min(8) })],
  });
}

function needs() {
  const members = [
    member('codex', 'm1', { title: '审查总览接口契约', live: 'working' }),
    member('agy', 'm2', { title: '录制演示并撰写文案', live: 'working' }),
    member('dimensio', 'm3', { title: '补全界面文案词条', reported: true, call: { state: 'done', endedAt: min(11), result: '新增 14 个词条键' } }),
  ];
  return overview({
    rev: 20, workspaces: WS3,
    runs: [
      run('codex', 'm1', { ws: KEY.bb, startedAt: min(12), need: { kind: 'permission', text: '运行 git push？', obj: 'git push', tool: 'shell' } }),
      run('agy', 'm2', { ws: KEY.bb, startedAt: min(11), need: { kind: 'question', text: '配音选用哪一版？' } }),
    ],
    recent: [
      recent('dimensio', 'l1', { ws: KEY.bb, title: '批量运行评测集', outcome: 'error', text: '模型服务连接失败', at: min(4) }),
      recent('agy', 'l2', { ws: KEY.tmp, title: '润色一封英文邮件', text: '语气调整为更正式', at: min(6) }),
    ],
    groups: [group('grp_000000a1', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '为主页添加协作通览', createdAt: min(22), lastAt: min(11) })],
  });
}

// —— 状态一览：视图模型状态映射表的每一行各一例 ——
function gallery() {
  const g1 = [
    member('codex', 'g1', { title: '运行中 · 运行命令', live: 'working' }),
    member('agy', 'g2', { title: '待批准', live: 'working' }),
    member('agy', 'g3', { title: '待回复', live: 'working' }),
    member('claude', 'g4', { title: '后台运行中', live: 'background' }),
    member('dimensio', 'g5', { title: '已回报', reported: true, call: { state: 'done', endedAt: min(8), result: '新增 14 个词条键' } }),
    member('dimensio', 'g6', { title: '失败 · 最近结局' }),
    member('codex', 'g7', { title: '失败 · 调用被拒', call: { state: 'refused', endedAt: min(3), result: '超出同时运行的会话上限' } }),
    member('codex', 'g8', { title: '已完成未读（没回报就结束）' }),
    member('claude', 'g9', { title: '闲置（派出、还没开工）' }),
    member('claude', 'ga', { title: '会话已删除（不显示）', live: 'gone', reported: true }),
  ];
  return overview({
    rev: 30, workspaces: WS3,
    runs: [
      run('claude', 'p1', { ws: KEY.bb, startedAt: min(14), step: step('tool', 'TodoWrite') }),
      run('codex', 'g1', { ws: KEY.bb, startedAt: min(9), step: step('tool', '运行：node --test src/collab') }),
      run('agy', 'g2', { ws: KEY.bb, startedAt: min(12), need: { kind: 'permission', text: 'Run git push', obj: 'git push origin main', tool: 'shell' } }),
      run('agy', 'g3', { ws: KEY.bb, startedAt: min(11), need: { kind: 'question', text: '配音选用哪一版？' } }),
      run('claude', 'g4', { ws: KEY.bb, startedAt: min(20), state: 'background', bg: 2, subagents: 1 }),
      run('agy', 'h2', { ws: KEY.bb, startedAt: min(6), step: step('tool', 'Record screen', T0, { act: 'view', obj: '主页录屏.mp4' }) }),
      run('claude', 's1', { ws: KEY.mr, title: '思考中（还没用过工具）', startedAt: min(1), step: step('think', '思考中') }),
      run('codex', 's2', { ws: KEY.mr, title: '生成回复', startedAt: min(2), step: step('write', '生成回复') }),
      run('claude', 's3', { ws: KEY.mr, title: '编辑', startedAt: min(3), step: step('tool', 'Edit：web/src/lib/collab/hub.svelte.js') }),
      run('claude', 's4', { ws: KEY.mr, title: '读取', startedAt: min(4), step: step('tool', 'Read：design/协作方案.md') }),
      run('claude', 's5', { ws: KEY.mr, title: '检索', startedAt: min(5), step: step('tool', 'Grep：collabV') }),
      run('claude', 's6', { ws: KEY.mr, title: '查看媒体', startedAt: min(6), step: step('tool', 'Read：预览/主页-深色.png') }),
      run('agy', 's7', { ws: KEY.mr, title: '认不出类型的活动（不带图形）', startedAt: min(7), step: step('tool', 'Generating slide deck') }),
      run('dimensio', 's8', { ws: '', title: '没有工作目录的会话（并进临时对话）', startedAt: min(2), step: step('tool', 'WebSearch：view transitions') }),
      run('codex', null, { ws: KEY.mr, title: '刚开、还没拿到会话 id', startedAt: T0 - 4000 }),
    ],
    recent: [
      recent('dimensio', 'g6', { ws: KEY.bb, outcome: 'error', text: '模型服务连接失败', at: min(4) }),
      recent('codex', 'g8', { ws: KEY.bb, text: '评分表已更新', at: min(2) }),
      recent('claude', 'p2', { ws: KEY.bb, text: '3 项已交付，2 处契约待确认', at: min(1) }),
      recent('claude', 'p3', { ws: KEY.bb, outcome: 'error', text: '额度用尽', at: min(5) }),
      recent('agy', 'l1', { ws: KEY.tmp, title: '散会话 · 已完成未读', text: '语气调整为更正式', at: min(6) }),
      recent('dimensio', 'l2', { ws: KEY.tmp, title: '散会话 · 失败', outcome: 'error', text: '模型服务连接失败', at: min(4) }),
      recent('claude', 'l3', { ws: KEY.tmp, title: '散会话 · 看过的（不显示）', unread: false, at: min(9) }),
    ],
    groups: [
      group('grp_000000a1', KEY.bb, { agent: 'claude', id: 'p1' }, g1, { goal: '规划者 · 运行中', createdAt: min(14) }),
      group('grp_000000a2', KEY.bb, { agent: 'claude', id: 'p2' }, [member('codex', 'h1', { title: '已回报', reported: true, call: { state: 'done', endedAt: min(2), result: '契约 2 处需修改' } })], { goal: '规划者 · 已完成未读', createdAt: min(40) }),
      group('grp_000000a3', KEY.bb, { agent: 'claude', id: 'p3' }, [], { goal: '规划者 · 失败', createdAt: min(50) }),
      group('grp_000000a4', KEY.bb, { agent: 'codex', id: 'p4' }, [member('agy', 'h2', { title: '在干活', live: 'working' }), member('dimensio', 'h3', { title: '已回报', reported: true })], { goal: '规划者 · 等待回报（环分段）', createdAt: min(60) }),
      group('grp_000000a5', KEY.bb, null, [member('agy', 'h4', { title: '原来的成员' })], { goal: '规划者空缺 · 待接任', createdAt: min(70) }),
    ],
  });
}

// —— 多：上线当天的样子（旧插件导入的 5 个协作空间）+ 一个十二个成员的组 ——
function many() {
  const five = [BB, collabWs(KEY.docs, 'docs', { collab: { since: T0 - 5e8 } }), collabWs(KEY.lab, 'lab', { collab: { since: T0 - 3e8 } }),
    collabWs(KEY.site, 'site', { collab: { since: T0 - 2e8 } }), collabWs(KEY.mr, 'Model Ratings', { collab: { since: T0 - 9e8 } }), TMP];
  const agents = ['codex', 'agy', 'dimensio', 'claude'];
  const members = Array.from({ length: 12 }, (_, i) => member(agents[i % 4], 'k' + i.toString(16), i < 7
    ? { title: `子任务 ${i + 1}`, reported: true, call: { state: 'done', endedAt: min(20 - i), result: `第 ${i + 1} 项已交付` } }
    : { title: `子任务 ${i + 1}`, live: 'working' }));
  return overview({
    rev: 40, workspaces: five,
    runs: members.filter((m) => m.live === 'working').map((m, i) => {
      const [act, obj] = [['shell', 'npm test'], ['edit', 'a.js'], ['read', 'b.md'], ['search', 'TODO'], ['shell', 'git status']][i % 5];
      return run(m.agent, m.sessionId, { ws: KEY.bb, startedAt: min(6 + i), step: step('tool', obj, T0, { act, obj }) });
    }),
    groups: [group('grp_000000b1', KEY.bb, { agent: 'claude', id: 'p1' }, members, { goal: '把设置页迁到新外壳', createdAt: min(45) })],
  });
}

// —— 剧本：把样稿「播放演示」那一段改写成事件序列 ——
// 一个极简的服务端替身：攒着在跑 / 结局 / 组，按需吐一条推送。split = 老服务端的两条推送（工作组那条晚 200ms 到），否则同一拍带上。
function world({ split = false } = {}) {
  let runsRev = 100, groupsRev = 50;
  const st = { runs: new Map(), recent: new Map(), groups: new Map() };
  const snap = () => ({ runs: [...st.runs.values()], recent: [...st.recent.values()].sort((a, b) => b.at - a.at), groups: [...st.groups.values()] });
  const wsInfo = () => WS3.filter((w) => [...st.runs.values(), ...st.recent.values()].some((r) => r.ws === w.key)).map(({ key, path, name, temp }) => ({ key, path, name, temp }));
  return {
    st,
    /** 这一刻的推送：[{ dt, ev }]（dt = 相对这一拍晚多少毫秒到）。groups = 这一拍工作组变没变。 */
    push({ groups = false } = {}) {
      const s = snap();
      const base = { type: 'collab.runs', rev: ++runsRev, runs: s.runs, recent: s.recent };
      if (split) return [{ dt: 0, ev: base }, ...(groups ? [{ dt: 200, ev: { type: 'collab.groups', rev: ++groupsRev, groups: s.groups } }] : [])];
      if (groups) groupsRev++;
      return [{ dt: 0, ev: { ...base, groups: s.groups, groupsRev, wsInfo: wsInfo() } }];
    },
    overview: () => ({ ...overview({ rev: runsRev, workspaces: WS3 }), ...snap() }),
  };
}

function play({ split = false } = {}) {
  const w = world({ split });
  const steps = [];
  const now = (at) => T0 + at;
  const say = (at, text, fn, o) => { fn(now(at)); for (const { dt, ev } of w.push(o)) steps.push({ at: at + dt, say: dt ? '' : text, ev: structuredClone(ev) }); };
  const P = ref('claude', 'p1'), A = ref('codex', 'a1'), B = ref('agy', 'b1'), C = ref('dimensio', 'c1'), M = ref('codex', 'm9');
  const members = [];
  const regroup = (plannerLive = 'working') => {
    w.st.groups.set('grp_000000c1', group('grp_000000c1', KEY.bb, { agent: 'claude', id: 'p1', live: plannerLive }, members.map((m) => ({ ...m })), { goal: '为主页添加协作通览', createdAt: T0 + 2900, lastAt: T0 + 2900 }));
  };
  const setRun = (r, patch) => w.st.runs.set(r, { ...w.st.runs.get(r), ...patch });
  const mem = (r) => members.find((m) => m.ref === r);

  steps.push({ at: 0, say: '连上总线', overview: overview({ workspaces: WS3 }) }, { at: 0, say: '', hello: 4 });
  // 2900：用户在「＋」里填了目标，服务端建组、开规划者会话（新会话先没有 id）
  say(2900, '新建目标：规划者开工', (t) => { w.st.runs.set(P, run('claude', 'p1', { ws: KEY.bb, title: '【工作目标】为主页添加协作通览', startedAt: t, step: step('tool', 'Read：design/协作方案.md', t) })); regroup(); }, { groups: true });
  say(4700, '规划者拆分任务', (t) => setRun(P, { step: step('tool', 'TodoWrite', t) }));
  const delegate = (at, r, agent, id, title, stp) => say(at, '规划者分派任务', (t) => {
    members.push(member(agent, id, { title, live: 'working' }));
    w.st.runs.set(r, run(agent, id, { ws: KEY.bb, title, startedAt: t, step: stp(t) }));
    regroup();
  }, { groups: true });
  delegate(5600, A, 'codex', 'a1', '审查总览接口契约', (t) => step('tool', '运行：cat design/协作方案.md', t, { act: 'read', obj: '协作方案.md' }));
  delegate(6050, B, 'agy', 'b1', '录制演示并撰写文案', (t) => step('tool', 'View 主页录屏.mp4', t, { act: 'view', obj: '主页录屏.mp4' }));
  delegate(6500, C, 'dimensio', 'c1', '补全界面文案词条', (t) => step('tool', 'Grep：i18n 词条', t));
  say(7300, '规划者停下，等回报', () => { w.st.runs.delete(P); regroup('idle'); }, { groups: true });
  say(7900, '另一个工作空间里开了一条会话', (t) => w.st.runs.set(M, run('codex', 'm9', { ws: KEY.mr, title: '更新 11 月评分表', startedAt: t, step: step('tool', '运行：cat ratings-10.csv', t, { act: 'read', obj: 'ratings-10.csv' }) })));
  say(8700, '各成员执行中', (t) => setRun(A, { step: step('tool', '运行：node --test src/collab', t, { act: 'shell', obj: 'node --test src/collab' }) }));
  say(9300, '各成员执行中', (t) => setRun(B, { step: step('tool', 'Edit 文案 初稿', t, { act: 'edit', obj: '文案 初稿' }) }));
  say(10000, '各成员执行中', (t) => setRun(C, { step: step('tool', 'Edit：locales/en.json', t) }));
  say(10700, '各成员执行中', (t) => setRun(M, { step: step('tool', '改文件：ratings.csv', t) }));
  say(11300, 'Codex 请求批准', () => setRun(A, { state: 'needs-you', need: { kind: 'permission', text: '运行 git push？', obj: 'git push', tool: 'shell' } }));
  steps.push({ at: 13200, say: '点这一行：进 Codex 分页的那条会话', viewed: A, ui: { screen: 'chatgpt' } });
  say(15100, '在分页里批准', (t) => setRun(A, { state: 'running', need: null, step: step('tool', '运行：git push', t, { act: 'shell', obj: 'git push' }) }));
  steps.push({ at: 15900, say: '返回主页', ui: { screen: 'home' } });
  const report = (at, r, result) => say(at, '成员回报', (t) => {
    w.st.runs.delete(r);
    Object.assign(mem(r), { live: 'idle', reported: true, call: { state: 'done', endedAt: t, result } });
    regroup(members.some((m) => m.live === 'working') ? 'idle' : 'working');
  }, { groups: true });
  report(17300, C, '新增 14 个词条键');
  report(18900, B, '演示 38 秒，文案 2 版');
  report(20500, A, '契约 2 处需修改');
  say(21500, '规划者汇总', (t) => { w.st.runs.set(P, run('claude', 'p1', { ws: KEY.bb, title: '为主页添加协作通览', startedAt: t, step: step('tool', 'TodoWrite', t) })); regroup('working'); }, { groups: true });
  say(22300, '评分表那条做完了', (t) => { w.st.runs.delete(M); w.st.recent.set(M, recent('codex', 'm9', { ws: KEY.mr, title: '更新 11 月评分表', text: '评分表已更新', at: t })); });
  say(23900, '规划者完成，待查看', (t) => { w.st.runs.delete(P); w.st.recent.set(P, recent('claude', 'p1', { ws: KEY.bb, title: '为主页添加协作通览', text: '3 项已交付，2 处契约待确认', at: t })); regroup('idle'); }, { groups: true });
  steps.push({ at: 25200, say: '点规划者那一行：进 Claude 分页看结果', viewed: P, ui: { screen: 'claude' } });
  steps.push({ at: 27000, say: '返回主页：蓝色熄掉', ui: { screen: 'home' } });
  // 服务端收到已读：规划者与成员都没有未读结局了，组不再活跃，从推送里消失
  say(27800, '已读生效：整组离开', () => { for (const r of w.st.recent.values()) if (r.ws === KEY.bb) r.unread = false; w.st.groups.clear(); }, { groups: true });
  return steps.sort((a, b) => a.at - b.at);
}

// —— 主页通览的三个边角（界面怎么画由 web/src/components/collab/shape.js 定，回放时一并打出来）——
// 看过的工作组头行：规划者的结果已读（seen）、或一直没有动静（idle），组因为成员还在而留在主页上——头行收成单行，不留空白的第二行
function seenHead() {
  return overview({
    rev: 50, workspaces: WS3,
    recent: [recent('claude', 'q1', { ws: KEY.bb, title: '为主页添加协作通览', text: '3 项已交付，2 处契约待确认', at: min(6), unread: false })],
    groups: [
      group('grp_000000e1', KEY.bb, { agent: 'claude', id: 'q1' }, [
        member('codex', 'q2', { title: '审查总览接口契约', reported: true, call: { state: 'done', endedAt: min(9), result: '契约 2 处需修改' } }),
        member('agy', 'q3', { title: '录制演示并撰写文案' }),
      ], { goal: '为主页添加协作通览', createdAt: min(30), lastAt: min(6) }),
      group('grp_000000e2', KEY.bb, { agent: 'codex', id: 'q4' }, [member('dimensio', 'q5', { title: '补全界面文案词条' })], { goal: '整理 12 月发版说明', createdAt: min(50), lastAt: min(20) }),
    ],
  });
}
// 成员都已不在：派出过两个、会话都删了（live: gone，调用树上一行都没有）——头行不出收起箭头，也不出「0/2」
function emptyGroup() {
  const gone = (agent, id, title) => member(agent, id, { title, live: 'gone' });
  return overview({
    rev: 60, workspaces: WS3,
    runs: [run('claude', 'r1', { ws: KEY.bb, startedAt: min(3), step: step('tool', 'TodoWrite') })],
    recent: [recent('codex', 'r4', { ws: KEY.bb, title: '整理 12 月发版说明', text: '发版说明已整理', at: min(12), unread: false })],
    groups: [
      group('grp_000000f1', KEY.bb, { agent: 'claude', id: 'r1', live: 'working' }, [gone('codex', 'r2', '审查总览接口契约'), gone('agy', 'r3', '录制演示并撰写文案')], { goal: '为主页添加协作通览', createdAt: min(40) }),
      group('grp_000000f2', KEY.bb, { agent: 'codex', id: 'r4' }, [gone('dimensio', 'r5', '补全界面文案词条')], { goal: '整理 12 月发版说明', createdAt: min(60) }),
    ],
  });
}
// 有图形、没有对象：第二行在图形后面写这一类活动的名称（七种各一例；最常见的是规划者写看板与 Codex「更新计划」）
function actNames() {
  const bare = (act) => step('tool', '', T0, { act, obj: '' });
  return overview({
    rev: 70, workspaces: WS3,
    runs: [
      run('claude', 't1', { ws: KEY.bb, startedAt: min(4), step: step('tool', '写看板', T0, { act: 'plan', obj: '' }) }),   // 规划者写看板（collab.board_set）
      run('codex', 't2', { ws: KEY.mr, title: '更新计划（Codex）', startedAt: min(1), step: step('tool', '更新计划') }),
      run('codex', 't3', { ws: KEY.mr, title: '改文件（没给文件名）', startedAt: min(2), step: step('tool', '改文件') }),
      run('codex', 't4', { ws: KEY.mr, title: '看图', startedAt: min(3), step: step('tool', '看图') }),
      run('agy', 't5', { ws: KEY.mr, title: '运行命令（没给命令）', startedAt: min(4), step: bare('shell') }),
      run('agy', 't6', { ws: KEY.mr, title: '读取（没给文件名）', startedAt: min(5), step: bare('read') }),
      run('agy', 't7', { ws: KEY.mr, title: '检索（没给检索词）', startedAt: min(6), step: bare('search') }),
      run('dimensio', 't8', { ws: KEY.mr, title: '等待', startedAt: min(7), step: step('wait', '在等') }),
      run('claude', 't9', { ws: KEY.mr, title: '有对象时照旧只写对象', startedAt: min(8), step: step('tool', 'Edit：web/src/components/collab/Row.svelte') }),
    ],
    groups: [group('grp_000000g1', KEY.bb, { agent: 'claude', id: 't1', live: 'working' }, [], { goal: '为主页添加协作通览', createdAt: min(10) })],
  });
}
// 冷启动还没连上：靠上次记下的名字先把协作空间画出来（这时没有「＋」——点进去能填、提交才报错）；3 秒后连上，「＋」才出现
const offline = () => ({
  label: '冷启动还没连上：协作空间的名字先画出来、没有「＋」；连上后才有',
  lastKnown: { 'collab.spaces': [{ key: KEY.bb, name: 'bridge build', path: BB.path, at: T0 - 3_600_000 }] },
  steps: [{ at: 0, say: '冷启动：还没连上总线' }, { at: 3000, say: '', overview: idle() }, { at: 3000, say: '连上总线', hello: 4 }],
});

const still = (label, make) => ({ label, steps: [{ at: 0, say: '', overview: make() }, { at: 0, say: label, hello: 4 }] });

export const SCENES = {
  idle: still('空闲：协作空间只有名字', idle),
  busy: still('多个空间运行中', busy),
  needs: still('待处理', needs),
  gallery: still('状态一览（状态映射表逐行）', gallery),
  many: still('五个协作空间 + 十二个成员的组', many),
  'seen-head': still('看过的工作组头行：收成单行', seenHead),
  'empty-group': still('成员都已不在：不出收起箭头与「0/2」', emptyGroup),
  'act-names': still('有图形、没有对象：第二行写活动的名称', actNames),
  offline: offline(),
  play: { label: '剧本（服务端同一拍带上工作组）', get steps() { return play(); } },
  'play-split': { label: '剧本（老服务端：工作组那条推送晚 200ms 到）', get steps() { return play({ split: true }); } },
};
