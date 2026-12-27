// 「新建目标」与「工作组详情」两张表单的纯逻辑（无 rune，node --test 直接测）：校验、提交状态机、规划者选项、
// 接任候选、严格模式能不能开、成员状态词、各种失败的文案。界面在同目录的 GoalSheet.svelte / GroupSheet.svelte。
//
// 文案口径（memory/feedback_ui_copy_neutral_graphical）：只用中性术语，不出现口头话；服务端的报错原文是口语，
// 不直接上界面——按状态码与原文里的关键词归到下面这几句（原文只拿来分辨是哪一种，比较用的中文行尾标 i18n-ignore）。
import { t, tc } from '../../lib/i18n.js';
import { AGENT_ORDER, agentName, isAgent, parseRef } from '../../lib/collab/agents.js';

/** 目标的字数上限（服务端 groups/lifecycle 的 LIMITS.GOAL）。 */
export const GOAL_MAX = 200;
/** 能从这里开规划者会话的几家（dimensio 回 501：harness 还没有会话操作）。顺序同 AGENT_ORDER。 */
export const PLANNER_AGENTS = AGENT_ORDER.filter((a) => a !== 'dimensio');

const arr = (v) => (Array.isArray(v) ? v : []);

/** 目标归一：空白折成一个空格、去首尾（同服务端 createGroup）。 */
export const normGoal = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** 目标哪里不对：'' 没问题；'empty' 空的；'long' 超过上限。 */
export function goalProblem(s) {
  const g = normGoal(s);
  return !g ? 'empty' : g.length > GOAL_MAX ? 'long' : '';
}

/** 能在里面新建目标的协作空间（总览 workspaces 里开了协作、有路径的；临时对话不算）。顺序照总览。 */
export function collabSpaces(workspaces) {
  return arr(workspaces).filter((w) => w && w.key && w.collab && !w.temp && w.path);
}

/**
 * 规划者的选项：总览的 agents（这个身份能用的）∩ 这个空间的参与名单（collab.agents 为 null = 全部）∩ 能开规划者会话的三家。
 * 总览还没回来（agents 为空）时只给 Claude。回 [{ value, label }]。
 */
export function plannerChoices(agents, space) {
  const have = new Set(arr(agents).map((a) => (a && typeof a === 'object' ? a.id : a)).filter(Boolean));
  const allowed = space && space.collab && Array.isArray(space.collab.agents) ? space.collab.agents : null;
  const pool = have.size ? PLANNER_AGENTS.filter((a) => have.has(a)) : ['claude'];
  return pool.filter((a) => !allowed || allowed.includes(a)).map((a) => ({ value: a, label: agentName(a) }));
}
/** 默认的规划者：沿用 prev（还在选项里时），否则 Claude，再否则第一家；没有选项回 ''。 */
export function defaultPlanner(choices, prev = '') {
  const vals = arr(choices).map((c) => c.value);
  if (prev && vals.includes(prev)) return prev;
  if (vals.includes('claude')) return 'claude';
  return vals[0] || '';
}

// —— 新建目标：提交状态机 ——
//   edit ──submit（目标合格、有空间、有规划者）──► submitting ──done──► done
//                                                      └──fail──► edit（带 error）
//   submitting 期间改目标 / 换空间 / 换规划者 / 再提交都不接（按钮置灰、输入框只读，这里再兜一层）。
/** 一张新表单。 */
export function goalForm({ ws = '', planner = '' } = {}) {
  return { ws, goal: '', planner, phase: 'edit', error: '' };
}
/** 能不能提交。 */
export const canSubmit = (f) => !!f && f.phase === 'edit' && !!f.ws && !!f.planner && !goalProblem(f.goal);
/** 表单的下一步。ev = { type: 'input', value } | { type: 'space', ws, planner? } | { type: 'planner', value } | { type: 'submit' } | { type: 'done' } | { type: 'fail', error }。 */
export function goalStep(f, ev) {
  if (!f || !ev) return f;
  const busy = f.phase === 'submitting';
  switch (ev.type) {
    case 'input': return busy || f.phase === 'done' ? f : { ...f, goal: String(ev.value ?? ''), error: '' };
    case 'space': return busy || f.phase === 'done' ? f : { ...f, ws: String(ev.ws || ''), planner: ev.planner !== undefined ? String(ev.planner || '') : f.planner, error: '' };
    case 'planner': return busy || f.phase === 'done' ? f : { ...f, planner: String(ev.value || ''), error: '' };
    case 'submit': return canSubmit(f) ? { ...f, phase: 'submitting', error: '' } : f;
    case 'done': return busy ? { ...f, phase: 'done' } : f;
    case 'fail': return busy ? { ...f, phase: 'edit', error: String(ev.error || '') } : f;
    default: return f;
  }
}
/**
 * 要不要发起提交：已经在提交中（防重入：按钮置灰之外再兜一层）、目标不合格、没空间 / 规划者都回 null；
 * 可以就回进入 submitting 的那份表单。patch = 提交那一刻界面上的值（目标草稿、实际生效的规划者）。
 */
export function beginSubmit(f, patch = {}) {
  if (!f || f.phase !== 'edit') return null;
  const next = goalStep({ ...f, ...patch }, { type: 'submit' });
  return next.phase === 'submitting' ? next : null;
}

/** 前端自己收场的时限：服务端最长等 90 秒开规划者会话，再留 10 秒余量；到点按「结果未确认」收场，秒数不再往下数。 */
export const SUBMIT_DEADLINE_MS = 100_000;
/** 等了这么久之后才断的连接：请求多半已经到了服务端，结果不确定，不说「无法连接服务器」。 */
export const UNCONFIRMED_AFTER_MS = 5_000;
/**
 * 给提交请求加时限：p 在 ms 内没结束就以 { timeout: true } 拒掉（原请求照常在后台走完，结果随推送到通览）。
 * later = 定时器（单测换桩）。回 { promise, cancel }。
 */
export function withDeadline(p, ms = SUBMIT_DEADLINE_MS, later = setTimeout, clear = clearTimeout) {
  let id = 0;
  const timer = new Promise((_, rej) => { id = later(() => rej(Object.assign(new Error('deadline'), { timeout: true })), ms); });
  const promise = Promise.race([Promise.resolve(p).finally(() => clear(id)), timer]);
  promise.catch(() => {});
  return { promise, cancel: () => clear(id) };
}

/** POST /api/collab/group 的请求体。 */
export function goalRequest(f, space) {
  return { path: String((space && space.path) || ''), goal: normGoal(f.goal), agent: f.planner };
}

// —— 失败的文案 ——
// 服务端 { error } 里的原文（lib/collab/api.js 的 errorText 同口径；这里不引 api.js，好让本文件在 node 里直接跑）
function serverMsg(e) {
  const b = e && e.body;
  if (b && typeof b === 'object' && typeof b.error === 'string') return b.error;
  return typeof b === 'string' ? b : '';
}
const statusOf = (e) => Number(e && e.status) || 0;
// 不是服务端自己回的错（隧道 / 网关替它答的 502、504、52x，body 不是 { error }）：请求可能已经到了，结果不确定
const viaGateway = (e) => {
  const s = statusOf(e);
  return s >= 520 || ((s === 502 || s === 504) && !(e && e.body && typeof e.body === 'object' && typeof e.body.error === 'string'));
};

/**
 * 新建目标失败的说明。agent = 选的规划者；waitedMs = 这次请求已经等了多久（断网时据此判断结果确不确定）。
 * 服务端（groups/lifecycle + pending）的行为：开规划者会话结果不确定（回来了却没有会话 id = 502；等满 90 秒 = 原错误码、原文带
 * 「工作组还没建」）时不留半成品组，晚到的那条会话 2 分钟内第一次写看板时自动认领成这个目标的规划者；同一个目标还在开时重复提交
 * 等同一个结果，待认领时回 409。明确失败（模型名不对、并发上限等）原样回 4xx / 5xx、不附那句、不锁目标——归普通的失败。
 * 归「状态未确认」的只有：提交时限到点、等了几秒后才断的连接、网关替它答的错、502、原文带「工作组还没建」的 5xx。
 */
export function createErrorText(e, agent = '', { waitedMs = 0 } = {}) {
  const s = statusOf(e), msg = serverMsg(e), name = agentName(agent || 'claude');
  const unconfirmed = () => t('规划者会话状态未确认，可到 {agent} 分页查看。该会话若在 2 分钟内写入看板，将自动归入此目标。', { agent: name });
  if (e && e.timeout) return unconfirmed();
  if (!s) return waitedMs >= UNCONFIRMED_AFTER_MS ? unconfirmed() : t('无法连接服务器');
  if (viaGateway(e)) return unconfirmed();
  switch (s) {
    case 400:
      if (/开协作/.test(msg)) return t('此文件夹未开启协作');   // i18n-ignore 匹配服务端原文
      if (/goal/.test(msg)) return t('目标需为 1–{n} 字', { n: GOAL_MAX });
      return t('请求无效');
    case 401: return t('登录已失效');
    case 403:
      if (/参与/.test(msg)) return t('此协作空间未启用 {agent}', { agent: name });   // i18n-ignore 匹配服务端原文
      return t('当前账号无法以 {agent} 作为规划者', { agent: name });
    case 409:
      if (/已经在建/.test(msg)) return t('该目标正在创建。可到 {agent} 分页查看。', { agent: name });   // i18n-ignore 匹配服务端原文
      return t('创建工作组失败：与当前设置冲突');
    case 429: return t('用量已达上限');
    case 501: return t('{agent} 不支持在此新建会话', { agent: name });
    case 502: return unconfirmed();
    case 503: return t('服务暂不可用');
    default:
      // 开会话那一步结果不确定（等满 90 秒等）：服务端在原文后面接了「工作组还没建」、留着占位等那条会话晚到认领。
      // 明确失败（模型名不对、并发上限……）不带这句、也不留占位：按状态码归普通的失败
      if (s >= 500 && /工作组还没建/.test(msg)) return unconfirmed();   // i18n-ignore 匹配服务端原文
      if (s >= 500) return t('创建工作组失败：服务器异常');
      return t('创建工作组失败（{code}）', { code: s });
  }
}

// 整组操作与入组 / 退组失败的说明；归不进来的回 ''，走 groupErrorText 后面的通用那几句
function groupActError(s, msg, op) {
  // 老服务端没有这几条接口：404 的原文里既没提工作组也没提会话
  if (s === 404) return /会话/.test(msg) ? t('会话不存在') : /不在这个组/.test(msg) ? t('此会话不在该工作组中') : /工作组/.test(msg) ? t('工作组不存在') : t('当前服务器不支持此操作');   // i18n-ignore 匹配服务端原文
  if (op === 'join') {
    if (/派生关系/.test(msg)) return t('此会话与该工作组存在派生关系，无法加入');   // i18n-ignore 匹配服务端原文
    if (/已经是工作组|已经在这个组|是这个组的规划者/.test(msg)) return t('此会话已属于工作组');   // i18n-ignore 匹配服务端原文
    if (/没有规划者/.test(msg)) return t('工作组待接任，暂无法加入');   // i18n-ignore 匹配服务端原文
    if (/同一协作空间/.test(msg)) return t('仅可加入同一协作空间内的工作组');   // i18n-ignore 匹配服务端原文
    if (/暂不支持入组/.test(msg)) return t('该会话暂不支持加入工作组');   // i18n-ignore 匹配服务端原文
    if (s === 403) return t('当前账号或协作空间不允许此会话加入');
    return s === 503 ? '' : t('加入工作组失败');
  }
  if (op === 'leave') return s === 409 ? t('此会话由工作组派出，无法退出') : s === 503 ? '' : t('退出工作组失败');
  if (s === 403) return t('当前账号无法修改此工作组');
  if (op === 'resume') return s === 409 ? t('工作组未处于暂停状态') : s === 503 ? '' : t('继续工作组失败');
  return s === 409 ? t('项目对话的工作组请在项目中暂停') : s === 503 ? '' : t('暂停工作组失败');
}
const GROUP_ACTS = new Set(['pause', 'resume', 'join', 'leave']);

/**
 * 全组暂停 / 继续之后没做到的那几条会话的说明；都做到了回 ''。r = 接口的返回，act = 'pause' | 'resume'。
 * 名字最多列 3 个：提示条只有一两行。nameOf(ref)：接口没给标题时从视图里取。
 */
export function unmovedText(r, act = 'pause', nameOf = null) {
  const left = arr(r && r.members).filter((m) => m && (act === 'resume' ? m.ok === false : m.stopped === false));
  if (!left.length) return '';
  const names = left.slice(0, 3).map((m) => { const p = parseRef(m.ref); return clipTitle(m.title || (nameOf && nameOf(m.ref)) || m.name || (p ? agentName(p.agent) : ''), 14); }).filter(Boolean).join(t('、'));
  if (act === 'resume') return left.length > 3 ? t('{names} 等 {n} 个会话未恢复', { names, n: left.length }) : t('{names} 未恢复', { names });
  return left.length > 3 ? t('{names} 等 {n} 个会话未停止', { names, n: left.length }) : t('{names} 未停止', { names });
}

/**
 * 工作组详情里各项操作失败的说明。op = 'goal' | 'strict' | 'handover' | 'archive' | 'load' | 'pause' | 'resume' | 'join' | 'leave'；
 * agent = 接任者那一家（接任时）。
 */
export function groupErrorText(e, op = '', agent = '') {
  const s = statusOf(e), msg = serverMsg(e), name = agentName(agent);
  if (!s) return t('无法连接服务器');
  if (viaGateway(e)) return t('连接中断，结果未确认');
  if (s === 401) return t('登录已失效');
  if (GROUP_ACTS.has(op)) { const x = groupActError(s, msg, op); if (x) return x; }
  if (s === 404) return op === 'handover' && /会话/.test(msg) ? t('会话不存在') : t('工作组不存在');   // i18n-ignore 匹配服务端原文
  if (op === 'strict' && s === 409) {
    if (/项目对话/.test(msg)) return t('项目对话的工作组始终开启此设置');   // i18n-ignore 匹配服务端原文
    if (/没有规划者/.test(msg)) return t('工作组待接任，暂无法开启此设置');   // i18n-ignore 匹配服务端原文
    return t('仅 Claude 规划者支持此设置');
  }
  if (op === 'handover') {
    if (s === 409) {
      if (/已经是工作组/.test(msg)) return t('此会话已属于另一个工作组');   // i18n-ignore 匹配服务端原文
      if (/项目对话/.test(msg)) return t('项目对话的工作组不支持接任');   // i18n-ignore 匹配服务端原文
      if (/严格模式/.test(msg)) return t('规划者只分派时仅 Claude 可接任');   // i18n-ignore 匹配服务端原文
      return t('接任失败');
    }
    if (s === 400) {
      if (/已经是这个组的规划者/.test(msg)) return t('此会话已是规划者');   // i18n-ignore 匹配服务端原文
      if (/dimensio/.test(msg)) return t('dimensio 不支持接任');
      if (/同一个协作空间/.test(msg)) return t('接任者需在同一协作空间内');   // i18n-ignore 匹配服务端原文
      return t('请求无效');
    }
    if (s === 403) return /参与/.test(msg) ? t('此协作空间未启用 {agent}', { agent: name }) : t('当前账号无法使用 {agent}', { agent: name });   // i18n-ignore 匹配服务端原文
    if (s === 501) return t('当前服务器不支持接任');
    if (s === 503) return t('无法确认会话状态');
    if (s >= 500) return t('接任失败');
  }
  if (s === 400) return op === 'goal' ? t('目标需为 1–{n} 字', { n: GOAL_MAX }) : t('请求无效');
  if (s === 403) return t('当前账号无法修改此工作组');
  if (s === 409) return t('与工作组当前状态冲突');
  if (s === 503) return t('服务暂不可用');
  if (op === 'load') return t('工作组读取失败');
  return t('保存失败');
}

// —— 工作组详情 ——
/** 规划者空缺（服务端 planner.vacant 或没有 ref）。 */
export const isVacant = (g) => !g || !g.planner || !!g.planner.vacant || !g.planner.ref;

/**
 * 严格模式的开关能不能动：{ on, locked, why }。
 *   · project 类型的组恒开、不能关；
 *   · 规划者空缺、或不是 Claude：开着的可以关，关着的不能开（服务端回 409）。
 */
export function strictState(g) {
  const on = !!(g && g.strict);
  if (!g) return { on, locked: true, why: '' };
  if (g.kind === 'project') return { on: true, locked: true, why: t('项目对话的工作组始终开启此设置') };
  if (on) return { on, locked: false, why: '' };
  if (isVacant(g)) return { on, locked: true, why: t('工作组待接任') };
  if (g.planner.agent !== 'claude') return { on, locked: true, why: t('仅 Claude 规划者支持') };
  return { on, locked: false, why: '' };
}

/** 能不能接任（project 类型的组不能）。 */
export const canHandover = (g) => !!g && g.kind !== 'project';

/**
 * 接任的候选：同一协作空间里可以接任的会话。组里的成员在前（直属在前），其余取在跑表与最近结局里这个空间的会话；
 * 不列：现任规划者、dimensio、还没拿到 id 的、已经没了的成员、已在别的工作组里（当规划者或组员）的。
 *   src = { runs, recent, groups }（总览原样）。回 [{ ref, agent, sessionId, title, member, blocked }]；
 *   blocked = 'strict'：这个组开着严格模式而它不是 Claude（服务端会拒），列出来但不能选。
 */
export function handoverCandidates(g, { runs = [], recent = [], groups = [] } = {}) {
  if (!g || !canHandover(g)) return [];
  const cur = g.planner && g.planner.ref ? g.planner.ref : '';
  const taken = new Set();
  for (const o of arr(groups)) {
    if (!o || o.id === g.id) continue;
    if (o.planner && o.planner.ref) taken.add(o.planner.ref);
    for (const m of arr(o.members)) if (m && m.ref) taken.add(m.ref);
  }
  const seen = new Set();
  const out = [];
  const add = (x, member) => {
    const p = parseRef(x.ref);
    const agent = x.agent || (p && p.agent) || '';
    const sessionId = x.sessionId || (p && p.sessionId) || '';
    if (!x.ref || seen.has(x.ref) || x.ref === cur || taken.has(x.ref)) return;
    if (!sessionId || (p && p.fresh) || !PLANNER_AGENTS.includes(agent)) return;
    seen.add(x.ref);
    out.push({ ref: x.ref, agent, sessionId, title: String(x.title || x.name || '').trim(), member, blocked: g.strict && agent !== 'claude' ? 'strict' : '' });
  };
  const mem = arr(g.members).filter((m) => m && m.live !== 'gone').map((m, i) => ({ m, i })).sort((a, b) => (Number(a.m.depth) || 2) - (Number(b.m.depth) || 2) || a.i - b.i);
  for (const { m } of mem) add(m, true);
  const inGroup = new Set(arr(g.members).map((m) => m && m.ref));
  const sameWs = (x) => x && (x.ws || '') === (g.ws || '');
  for (const r of arr(runs)) if (sameWs(r) && !inGroup.has(r.ref)) add(r, false);
  for (const r of arr(recent)) if (sameWs(r) && !inGroup.has(r.ref)) add(r, false);
  return out;
}

const NEED_WORD = { permission: () => t('待批准'), question: () => t('待回复'), vacant: () => t('待接任') };
/**
 * 分工表里一个成员此刻的状态：{ st, word }。row = 通览视图里这个成员那一行（有就以它为准，它和通览上画的一致）；
 * 没有（这一行不在通览上：会话没了、或组没有动静）就按成员记录自己推。word 为 '' 时不写字。
 * 规划者那一行也用它（m 传 null）：已读的结局写「已完成」，同通览的头行。
 * 调用状态（被停止）看成员记录：通览里的行不带 call。
 */
export function memberState(m, row = null) {
  // 有答复请规划者决定：比它此刻在不在跑更要紧（在跑、在等用户、出错的照原来的写）
  const ask = row ? row.todo === 'ask' : !!(m && m.todo && m.answer && m.answer.kind === 'ask' && m.live !== 'working');
  if (row && row.st) {
    if (ask && (row.st === 'seen' || row.st === 'idle' || row.st === 'bg' || row.st === 'paused')) return { st: row.st, word: tc('collab', '待规划者确认') };
    const call = row.call || (m && m.call) || null;
    switch (row.st) {
      case 'run': return { st: 'run', word: t('运行中') };
      case 'paused': return { st: 'paused', word: t('已暂停') };
      case 'bg': return { st: 'bg', word: row.step?.w === 'offline' ? row.step.t : row.step?.bgPhase && !row.step.task ? row.step.t : row.step?.w === 'reports' ? t('等待回报') : t('后台运行中') };
      case 'need': return { st: 'need', word: (NEED_WORD[row.need && row.need.kind] || NEED_WORD.question)() };
      case 'done': return { st: 'done', word: t('已完成') };
      case 'err': return { st: 'err', word: call && call.state === 'stopped' ? t('已停止') : t('失败') };
      case 'seen': return { st: 'seen', word: row.role === 'planner' ? t('已完成') : t('已回报') };
      default: return { st: 'idle', word: '' };
    }
  }
  if (!m) return { st: 'idle', word: '' };
  if (ask) return { st: m.reported ? 'seen' : m.live === 'background' ? 'bg' : 'idle', word: tc('collab', '待规划者确认') };
  if (m.live === 'working') return { st: 'run', word: t('运行中') };
  if (m.live === 'background') return { st: 'bg', word: t('后台运行中') };
  if (m.reported) return { st: 'seen', word: t('已回报') };
  const cs = m.call && m.call.state;
  if (cs === 'stopped') return { st: 'err', word: t('已停止') };
  if (cs === 'failed' || cs === 'refused') return { st: 'err', word: t('失败') };
  if (m.live === 'gone') return { st: 'idle', word: t('已结束') };
  return { st: 'idle', word: '' };
}

/** 决定 / 建议是谁记的：'user' → 用户；'<agent>:<会话>' → 那一家的名字。 */
export function byName(by) {
  if (!by || by === 'user') return t('用户');
  const p = parseRef(by);
  return p && isAgent(p.agent) ? agentName(p.agent) : String(by);
}

/** 建议排序：未处理的在前，各自按时间新的在前。 */
export function sortSuggestions(list) {
  return arr(list).filter(Boolean).map((x, i) => ({ x, i })).sort((a, b) => (!!a.x.done - !!b.x.done) || (Number(b.x.at) || 0) - (Number(a.x.at) || 0) || a.i - b.i).map((o) => o.x);
}

// 真正全宽的区段：谚文字母（首音）、CJK 部首与符号标点、假名、注音、CJK 兼容、扩展 A、表意文字、谚文音节、兼容表意文字、
// 竖排与兼容形式、全角字母数字与标点、全角符号、补充平面的表意文字。弯引号、间隔号、省略号、带变音的拉丁字母不在里面
const WIDE_RE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꥠ-꥿가-힣豈-﫿︐-︙︰-﹯！-｠￠-￦\u{20000}-\u{3FFFD}]/u;
/**
 * 菜单标题截短：目标可能很长（200 字），菜单头最多两行。按显示宽度算（全宽字符记 1，其余记 0.55），
 * 超过 max 就截断加省略号。max 缺省 27：菜单宽 240、标题字号 13，一行约 14 个汉字。
 */
export function clipTitle(s, max = 27) {
  const str = String(s ?? '').replace(/\s+/g, ' ').trim();
  let w = 0;
  const out = [];
  for (const ch of str) {
    const cw = WIDE_RE.test(ch) ? 1 : 0.55;
    if (w + cw > max) return out.join('').replace(/[\s，、。,.;；:：]+$/, '') + '…';
    w += cw;
    out.push(ch);
  }
  return str;
}
