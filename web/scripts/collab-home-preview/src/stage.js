// 预览页的数据：真的协作 store（web/src/lib/collab/hub.svelte.js）冻结之后，经它的调试口喂——
// 静态场景与剧本用回放台现成的夹具与播放器（web/scripts/collab-qa），另补几个通览要看的摆法（规划者空缺、四个空间有活动……），
// 再加一个极简的服务端替身（world）：攒着在跑 / 结局 / 组，改一下推一条 collab.runs，用来逐个动作地看飞滴、珠子、敲一下。
// 夹具的形状都是服务端的原样（总览与总线事件），视图由数据层自己派生。
// i18n-ignore-file（开发专用页）
import { initCollab, collabDebugApi } from '../../../src/lib/collab/hub.svelte.js';
import { SCENES as QA } from '../../collab-qa/fixtures.mjs';
import { pageSceneWork, pageScenePaused } from '../../collab-qa/pages.mjs';
import { playScene, rebase } from '../../collab-qa/player.mjs';
import { KEY, T0, ws, collabWs, run, recent, member, group, step, overview, ref } from '../../collab-qa/make.mjs';

initCollab();
export const dbg = collabDebugApi();
dbg.hub.v = 5;      // 整组操作的入口按服务端版本出
dbg.freeze(true);   // 真的总线事件与重拉总览都不进来，只认下面喂的

const min = (n) => T0 - n * 60_000;
const BB = collabWs(KEY.bb, 'bridge build');
const MR = ws(KEY.mr, 'Model Ratings');
const TMP = ws(KEY.tmp, '临时对话', { temp: true });
const FIVE = [BB, collabWs(KEY.site, 'example.com', { collab: { since: T0 - 2e8 } }), collabWs(KEY.lab, 'muse-bridge', { collab: { since: T0 - 3e8 } }),
  collabWs(KEY.docs, '金融数据', { collab: { since: T0 - 5e8 } }), collabWs(KEY.mr, 'Model Ratings', { collab: { since: T0 - 9e8 } }), TMP];
const smallGroup = () => group('grp_000000d1', KEY.bb, { agent: 'claude', id: 'p1' }, [
  member('codex', 'm1', { title: '审查总览接口契约', live: 'working' }),
  member('dimensio', 'm3', { title: '补全界面文案词条', reported: true, call: { state: 'done', endedAt: min(8), result: '新增 14 个词条键' } }),
], { goal: '为主页添加协作通览', createdAt: min(14), lastAt: min(8) });
const codexShell = () => run('codex', 'm1', { ws: KEY.bb, startedAt: min(9), step: step('tool', '运行：node --test src/collab', T0, { act: 'shell', obj: 'node --test src/collab' }) });

// 回放台没有的几个摆法
const MORE = {
  work: () => pageSceneWork().overview,
  paused: () => pageScenePaused().overview,
  pausedbusy: () => pageScenePaused('busy').overview,
  none: () => overview({ workspaces: [MR, TMP] }),
  vacant: () => overview({
    rev: 50, workspaces: [BB, MR, TMP],
    runs: [
      run('claude', 'l1', { ws: KEY.bb, title: '修复月尘手机端掉帧', startedAt: min(2), step: step('think', '思考中') }),
      run('codex', 'l2', { ws: KEY.mr, title: '更新 11 月评分表', startedAt: min(7), state: 'background', bg: 2 }),
    ],
    groups: [group('grp_000000d2', KEY.bb, null, [
      member('codex', 'v1', { title: '汇总各分页的改动', call: { state: 'failed', endedAt: min(5), result: '规划者会话已不在' } }),
      member('agy', 'v2', { title: '核对更新日志的措辞' }),
      member('dimensio', 'v3', { title: '补全界面文案词条', reported: true, call: { state: 'done', endedAt: min(20), result: '新增 14 个词条键' } }),
    ], { goal: '整理 12 月发版说明', createdAt: min(40), lastAt: min(5) })],
  }),
  five: () => overview({
    rev: 60, workspaces: FIVE,
    runs: [codexShell(), run('codex', 'l2', { ws: KEY.mr, title: '更新 11 月评分表', startedAt: min(3), step: step('tool', '改文件：ratings.csv') })],
    recent: [recent('agy', 'l3', { ws: KEY.tmp, title: '润色一封英文邮件', text: '语气调整为更正式', at: min(6) })],
    groups: [smallGroup()],
  }),
  cols: () => overview({
    rev: 70, workspaces: FIVE,
    runs: [codexShell(), run('codex', 'l2', { ws: KEY.mr, title: '更新 11 月评分表', startedAt: min(3), step: step('tool', '改文件：ratings.csv') }),
      run('claude', 'l4', { ws: KEY.site, title: '核对官网的下载链接', startedAt: min(2), step: step('tool', 'Grep：releases/latest') })],
    recent: [recent('agy', 'l3', { ws: KEY.tmp, title: '润色一封英文邮件', text: '语气调整为更正式', at: min(6) })],
    groups: [smallGroup()],
  }),
};

const still = (key) => (QA[key] ? QA[key].steps.find((s) => s.overview).overview : MORE[key]());
export const SCENES = {
  none: '没有协作空间', idle: '空闲', offline: '没连上', busy: '多个空间运行中', needs: '待处理', vacant: '规划者空缺',
  'seen-head': '头行单行', 'empty-group': '成员都已不在', 'act-names': '活动的名称', many: '十二个成员 · 五个协作空间',
  five: '五个协作空间', cols: '四个空间有活动', gallery: '状态一览',
  work: '组员状态', paused: '已暂停', pausedbusy: '已暂停 · 规划者运行中',
};

// —— 服务端替身：从一份总览起步，之后每改一下推一条 collab.runs（同一拍带上工作组，同新服务端）——
let player = null;
let W = null;
function world(o) {
  let rev = 1000, grev = 1000;
  const st = { runs: new Map(o.runs.map((r) => [r.ref, r])), recent: new Map(o.recent.map((r) => [r.ref, r])), groups: new Map(), wsList: o.workspaces };
  // 组按「规划者 + 成员」存着，每次推送现拼（counts、waiting 跟着成员走）
  for (const g of o.groups) st.groups.set(g.id, { id: g.id, ws: g.ws, goal: g.goal, createdAt: g.createdAt, planner: g.planner.ref ? { agent: g.planner.agent, id: g.planner.sessionId } : null, members: g.members.map((m) => ({ ...m })) });
  const liveOf = (r) => { const x = st.runs.get(r); return x ? (x.state === 'background' ? 'background' : 'working') : 'idle'; };
  const groups = () => [...st.groups.values()].map((g) => {
    for (const m of g.members) if (!m.reported) m.live = liveOf(m.ref);
    return group(g.id, g.ws, g.planner ? { ...g.planner, live: liveOf(ref(g.planner.agent, g.planner.id)) } : null, g.members.map((m) => ({ ...m })), { goal: g.goal, createdAt: g.createdAt, lastAt: Date.now() });
  });
  const push = () => dbg.feed({
    type: 'collab.runs', rev: ++rev, runs: [...st.runs.values()], recent: [...st.recent.values()].sort((a, b) => b.at - a.at), groups: groups(), groupsRev: ++grev,
    wsInfo: st.wsList.map(({ key, path, name, temp }) => ({ key, path, name, temp })),
  });
  return { st, push };
}

/** 换到一个静态场景（时刻整体平移到现在）。 */
export function load(key) {
  player?.stop(); player = null;
  const o = rebase(still(key), Date.now() - T0);
  dbg.load(o);
  W = world(o);
}

let seq = 0;
const fresh = () => 'e' + (++seq).toString(16).padStart(3, '0');
const toolStep = (act, obj) => step('tool', obj, Date.now(), { act, obj });
const memberOf = (r) => { for (const g of W.st.groups.values()) { const m = g.members.find((x) => x.ref === r); if (m) return m; } return null; };

/** 逐个动作（都以真实时间为准，推一条事件就回这一行的 ref）。 */
export const act = {
  /** 一条没人派的会话开工：那一滴从 Dock 上这一家的图标飞来 */
  startLoose(wsKey, agent, title, a = 'read', obj = 'README.md') {
    const id = fresh();
    W.st.runs.set(ref(agent, id), run(agent, id, { ws: wsKey, title, startedAt: Date.now(), step: toolStep(a, obj) }));
    W.push();
    return ref(agent, id);
  },
  /** 新建目标：建组、规划者开工 */
  newGoal(wsKey, goal, agent = 'claude') {
    const id = fresh(), gid = 'grp_' + fresh() + '00000';
    W.st.runs.set(ref(agent, id), run(agent, id, { ws: wsKey, title: goal, startedAt: Date.now(), step: toolStep('read', '需求与现有主页') }));
    W.st.groups.set(gid, { id: gid, ws: wsKey, goal, createdAt: Date.now(), planner: { agent, id }, members: [] });
    W.push();
    return { gid, planner: ref(agent, id) };
  },
  /** 规划者一次派出几名成员（同一拍进视图） */
  delegate(gid, list) {
    const g = W.st.groups.get(gid), out = [];
    for (const [agent, title, a, obj] of list) {
      const id = fresh();
      g.members.push(member(agent, id, { title, live: 'working', parent: g.planner ? ref(g.planner.agent, g.planner.id) : null }));
      W.st.runs.set(ref(agent, id), run(agent, id, { ws: g.ws, title, startedAt: Date.now(), step: toolStep(a, obj) }));
      out.push(ref(agent, id));
    }
    W.push();
    return out;
  },
  setStep(r, a, obj) { const x = W.st.runs.get(r); if (x) { W.st.runs.set(r, { ...x, step: toolStep(a, obj) }); W.push(); } },
  /** 规划者停下等回报 / 一条会话收工不留结局 */
  stop(r) { W.st.runs.delete(r); W.push(); },
  ask(r, kind, text, obj = '') { const x = W.st.runs.get(r); if (x) { W.st.runs.set(r, { ...x, state: 'needs-you', need: { kind, text, ...(obj ? { obj } : {}) } }); W.push(); } },
  answer(r) { const x = W.st.runs.get(r); if (x) { W.st.runs.set(r, { ...x, state: 'running', need: null }); W.push(); } },
  /** 成员回报 */
  report(r, result) {
    const m = memberOf(r);
    W.st.runs.delete(r);
    if (m) Object.assign(m, { live: 'idle', reported: true, call: { state: 'done', endedAt: Date.now(), result } });
    W.push();
  },
  /** 做完 / 失败：出一条未读的结局 */
  finish(r, text, outcome = 'done') {
    const x = W.st.runs.get(r);
    if (!x) return;
    W.st.runs.delete(r);
    W.st.recent.set(r, recent(x.agent, x.sessionId, { ws: x.ws, title: x.title, text, outcome, at: Date.now() }));
    W.push();
  },
  /** 看过了（服务端确认已读）：散会话离开；规划者看过 = 整组不再活跃 */
  seen(r) {
    const x = W.st.recent.get(r);
    if (x) W.st.recent.set(r, { ...x, unread: false });
    for (const g of [...W.st.groups.values()]) if (g.planner && ref(g.planner.agent, g.planner.id) === r) W.st.groups.delete(g.id);
    W.push();
  },
  /** 第一条符合条件的行的 ref（在跑的） */
  find(pred) { for (const x of W.st.runs.values()) if (pred(x)) return x.ref; return ''; },
};

/** 播一遍回放台的剧本。onBeat(text)；onUi({ screen })：剧本里「用户换了页」的那几拍。回 { stop, done }。 */
export function play({ onBeat = null, onUi = null, speed = 1 } = {}) {
  player?.stop();
  player = playScene(QA.play.steps, dbg, { speed, onBeat, onUi });
  W = null;
  return player;
}
export function stopPlay() { player?.stop(); player = null; }
