// 通览自己的摆法（纯函数，无 rune）。行的先后、卡头计数、规划者的环怎么分段都在数据层（lib/collab/viewCore.js），
// 这里管视图模型不管的那几件事：主页上画哪几个工作空间、成员多了怎么折、一行排成几行、工作组头行右侧出什么、
// 卡头出不出「＋」、动效演不演。Row / Overview / FxLayer 照这里的结论画；回放台（web/scripts/collab-qa）也用它把界面的样子打出来。
import { byUrgency, groupProgress, spaceStats } from '../../lib/collab/viewCore.js';

// —— 一行 ——
const GLYPHS = new Set(['shell', 'edit', 'read', 'search', 'view', 'plan', 'wait', 'pause', 'offline']);

/**
 * 第二行画什么：{ tag, k, text, mono, named }；没有可画的回 null。
 *   tag    '' | 'permission'（待批准）| 'question'（待回复）| 'vacant'（待接任）| 'done'（已完成）| 'err'（失败）——Row 换成词条，颜色与环一致；
 *          另有 'pending'（待处理）：只知道它在等用户、不知道等的是哪一种（对话里的派出卡在数据层没连上时，靠页面自己的提示画的那一行）
 *          'ask'（待规划者确认）：组员的答复在请规划者决定，还没得到回应。它不等用户，所以不用琥珀色
 *   k      活动图形（shell / edit / read / search / view / plan / wait），或 pause（已暂停）、offline（等待网络恢复）；'' = 不带图形，只有文字
 *   text   对象 / 题面 / 结果（数据层给的成品文字）；mono = 用等宽字体
 *   tail   接在 text 后面、不参与截断的一小段（「等 4 项」）
 *   named  有图形、对象却是空的（规划者写看板、Codex「更新计划」、单纯在等）：图形后面改写这一类活动的中性名称
 *          （运行命令 / 编辑 / 读取 / 检索 / 查看媒体 / 规划 / 等待，Row 按 k 出词条、普通字体），免得第二行只剩一个小图形
 * 已回报（seen）与没有动静（idle）的行没有第二行：状态由环与右侧的对勾说，结果摘要不在这里重复。
 */
export function lineOf(s) {
  if (!s) return null;
  if (s.st === 'need') {
    const kind = s.need && s.need.kind;
    if (kind === 'vacant') return { tag: 'vacant', k: '', text: '', mono: false, named: false };
    return { tag: kind === 'question' ? 'question' : kind === 'pending' ? 'pending' : 'permission', k: '', text: (s.need && s.need.text) || '', mono: !!(s.need && s.need.mono), named: false };
  }
  if (s.st === 'err' || s.st === 'done') return { tag: s.st, k: '', text: s.result || '', mono: false, named: false };
  if (s.todo === 'ask' && s.st !== 'run' && !(s.step && s.step.bgPhase === 'stalled')) return { tag: 'ask', k: '', text: s.answer || '', mono: false, named: false };
  const p = s.step;
  if (!p) return null;
  const k = GLYPHS.has(p.k) ? p.k : '';
  const text = p.t || '';
  if (!k && !text) return null;
  if (!text) return { tag: '', k, text: '', mono: false, named: true };
  return { tag: '', k, text, mono: !!p.mono, named: false, ...(p.tail ? { tail: p.tail } : {}) };
}

/**
 * 一行排成什么样：
 *   'full'     两行：任务 + 第二行（在跑的行哪怕这会儿还没有活动也留着第二行——活动随时会来，行高不跟着一秒一变）
 *   'compact'  成员的单行：已回报 / 没有动静 / 已暂停，小一号、减淡（有答复请规划者决定的仍是两行）
 *   'single'   工作组头行的单行：已读或没有动静、第二行又没有可画的——标志与标题照旧，只是不留那一行空白
 */
export function rowForm(s, lead = false) {
  if (!s || (s.st !== 'seen' && s.st !== 'idle' && s.st !== 'paused')) return 'full';
  if (!lead) return s.todo === 'ask' ? 'full' : 'compact';
  return lineOf(s) ? 'full' : 'single';
}

/**
 * 一行的右侧一栏出什么：'' 空着 | 'time' 进入当前状态至今 | 'prog'「已回报 / 派出」| 'check' 对勾 | 'pause' 暂停的图形
 *   | 'back' 交回的图形：有答复、规划者还没回应（回应之后才变成对勾）。
 *   主页通览（缺省）：已回报 / 已读的是对勾，规划者有进度时写进度，没有动静的空着，其余是时长。
 *   页内（page：四个分页的侧栏、对话里的派出卡、协作芯片的卡）：头行只要有进度就一直写进度，已读了也是——
 *   工作组在侧栏里要留好几天，「3/3」比一个对勾有用；别的同主页。
 */
export function metaKindOf(s, { lead = false, progress = '', page = false } = {}) {
  if (!s) return '';
  if (page && lead && progress) return 'prog';
  if (!lead && s.st === 'paused') return 'pause';
  if (!lead && s.todo && (s.st === 'seen' || s.st === 'idle')) return 'back';
  if (s.st === 'seen') return 'check';
  if (lead && progress) return 'prog';
  return s.st === 'idle' || !s.t0 ? '' : 'time';
}

/**
 * 工作组头行的右侧出什么：{ rows, toggle, progress }。
 *   rows      调用树上画得出来的成员行数（会话已经不在的成员视图里没有）
 *   toggle    出不出展开 / 收起的箭头：有成员行才出——一行都没有时没东西可收
 *   progress  「已回报 / 派出」：同样有成员行才出（成员都已不在时不留一个「0/2」）
 *   finished  派出去的都已回报（progress 是「n/n」）：页内的头行平时不写这个数，悬停才出（维护者 12-10：做完了就不用显示 2/2）
 */
export function groupHead(view, G) {
  const rows = G && Array.isArray(G.members) ? G.members.filter((id) => view.sess[id]).length : 0;
  const pr = rows ? groupProgress(view, G) : { done: 0, total: 0 };
  const has = rows > 0 && pr.total > 0;
  return { rows, toggle: rows > 0, progress: has ? `${pr.done}/${pr.total}` : '', finished: has && pr.done >= pr.total };
}

/**
 * 这张卡头出不出「＋」：开了协作的工作空间，而且协作功能连上了（on = 数据层的 collabOn()）。
 * 冷启动靠首帧缓存先画出协作空间名字的那一小段还没连上：那时点进去能填、提交才报错，所以不出；连上后自己出现。
 */
export const canAdd = (sp, on) => !!(on && sp && sp.collab);

/** 动效演不演（方案 5.4）：系统开了「减少动态效果」，或用户在设置里关了转场（prefs.noEnterAnim），任一成立就不演、状态直接到位。 */
export const calmOf = (sysReduced, prefs) => !!sysReduced || !!(prefs && prefs.noEnterAnim);

/**
 * 主页通览画哪几个工作空间（维护者 12-08：只显示正在协作的协作空间）：有工作组的工作空间，每个只画它的工作组。
 * 视图里的组表就是活动的组（服务端 groups/derive.mjs 的 overviewGroups：规划者或成员在跑、或有未读结局，且没归档），
 * 所以「有工作组」=「正在协作」；组都收尾、看过之后整块离开。组外的会话（散会话）不画——它们只是碰巧在这个文件夹里的普通对话；
 * 空着的协作空间、没开协作的工作空间、临时对话也都不出现。
 * 返回视图里那几个工作空间的浅拷贝：loose 清空，stats / live 按只剩工作组重算。视图本身不动——数据层的「看过」、
 * 页内视图、动效的差都还认散会话（散会话的飞滴找不到行，FxLayer 自己不演）。
 */
export function homeSpaces(view) {
  const out = [];
  if (!view || !Array.isArray(view.spaces)) return out;
  for (const sp of view.spaces) {
    const groups = (sp.groups || []).filter((g) => view.groups && view.groups[g]);
    if (!groups.length) continue;
    const x = { ...sp, groups, loose: [] };
    x.stats = spaceStats(view, x);
    x.live = true;
    out.push(x);
  }
  return out;
}

/**
 * 调用树上依次画什么。成员超过 FOLD_AT 个时，已回报的收成一行「已回报 n」（点开才逐个列在它下面）。
 * 返回 [{ key, sid } | { key, fold: true, n, open }]，先后同 byUrgency。
 */
export const FOLD_AT = 8;
export function treeItems(view, G, unfolded = false) {
  const order = byUrgency(view, G.members).filter((id) => view.sess[id]);
  const row = (sid) => ({ key: sid, sid });
  const seen = order.filter((id) => view.sess[id].st === 'seen');
  if (order.length <= FOLD_AT || seen.length < 2) return order.map(row);
  const out = [];
  let placed = false;
  for (const id of order) {
    if (view.sess[id].st !== 'seen') { out.push(row(id)); continue; }
    if (placed) continue;
    placed = true;                       // 已回报的在排序里是连着的一段：这一段换成那一行（点开了就接着列出来）
    out.push({ key: 'fold:' + G.id, fold: true, n: seen.length, open: unfolded });
    if (unfolded) out.push(...seen.map(row));
  }
  return out;
}

// —— 主页上的一叠叠（2026-12 起：一个项目组一块，同一个工作空间的几块叠成一叠）——
const G_RANK = { need: 0, err: 1, run: 2, bg: 3, done: 4, paused: 4.5, seen: 5, idle: 6 };
/** 一个项目组有多急：组里最急的那一行的档（待处理 0 … 没有动静 6） */
export function groupRank(view, G) {
  let r = 9;
  if (!view || !G) return r;
  for (const id of [G.planner, ...(G.members || [])]) { const s = view.sess[id]; if (s && s.st in G_RANK) r = Math.min(r, G_RANK[s.st]); }
  return r;
}
/** 一叠里各项目组的先后：最急的在最前（它就是收起时露在外面的那一块）；同样急的照视图里的先后（新建的在前）。 */
export function stackGroups(view, sp) {
  const gs = ((sp && sp.groups) || []).map((id) => view.groups[id]).filter(Boolean);
  return gs.map((G, i) => ({ G, i, r: groupRank(view, G) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.G);
}
/** 主页上的一叠叠：[{ sp, groups: [G] }]（homeSpaces 筛过的工作空间，每个一叠）；最急的一叠在最前，同样急的照视图里的先后。 */
export function homeStacks(view) {
  return homeSpaces(view).map((sp, i) => { const groups = stackGroups(view, sp); return { sp, groups, i, r: groupRank(view, groups[0]) }; })
    .filter((x) => x.groups.length).sort((a, b) => a.r - b.r || a.i - b.i).map(({ sp, groups }) => ({ sp, groups }));
}
/**
 * 一块的第二行写谁的：{ ...lineOf(那一行), from }。规划者自己待处理 / 失败 / 已完成时写它自己的（from 为空）；
 * 否则成员里有待处理 / 失败的，写最急的那个（from = 它是哪一家，块上在这一行开头画它的标志）；都没有写规划者自己的。
 * 没有可写的回 null。
 */
export function frontLineOf(view, G) {
  const P = view && G ? view.sess[G.planner] : null;
  if (!P) return null;
  const own = lineOf(P);
  if (P.st === 'need' || P.st === 'err' || P.st === 'done') return own ? { ...own, from: '' } : null;
  const hot = byUrgency(view, G.members || []).map((id) => view.sess[id]).find((m) => m && (m.st === 'need' || m.st === 'err'));
  const l = hot ? lineOf(hot) : null;
  return l ? { ...l, from: hot.agent || '' } : own ? { ...own, from: '' } : null;
}
/** 块底那一排成员小标志：{ list: [行]（按「轮到谁」排，最多 max 个）, more: 排不下的个数 } */
export function teamOf(view, G, max = 6) {
  const all = byUrgency(view, (G && G.members) || []).map((id) => view.sess[id]).filter(Boolean);
  return { list: all.slice(0, max), more: Math.max(0, all.length - max) };
}
/**
 * 看板里的计划（规划者写的一段 markdown）在详情卡上的摘要：前 max 个非空行，去掉行首的标题号、列表号、引用号与加粗记号；
 * 任务列表（- [ ] / - [x]）认出勾没勾。{ lines: [{ text, check: null | true | false }], more: 没列出来的行数 }
 */
export function planLines(plan, max = 4) {
  const rows = String(plan || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const lines = [];
  for (const raw of rows) {
    let check = null, text = raw;
    const m = /^[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(raw);
    if (m) { check = m[1] !== ' '; text = m[2]; }
    else text = raw.replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)、]\s*)/, '');
    text = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim();
    if (text) lines.push({ text, check });
  }
  return { lines: lines.slice(0, max), more: Math.max(0, lines.length - max) };
}
