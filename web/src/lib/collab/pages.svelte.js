// 分页里的工作组：页内视图的 store（四个分页的侧栏、文件夹行、输入框上的协作芯片共用；dimensio 经宿主拿同一份）。
//
// 和主页通览的关系：数据是同一份（hub 的原始数据），视图各算各的——
//   主页那一份（hub.svelte.js 的 collabView）只含活动的组，这里不碰它；
//   页内这一份 = deriveView({ …hub 的原始数据, groups: 活动的组 + 不活动的组, fold: 页内的折叠 }, 上一份页内视图)，
//   同一个函数、各接各的上一份，行的状态映射一致。（不活动的组要是进了主页那一份，空着的协作空间会被撑成「有活动」。）
// 不活动的组（全部回报、规划者也看过之后就从总线的组表里消失，在侧栏里要留到归档）另取 GET /api/collab/groups：
//   服务端给了 allRev（总览的 groupsAllRev、collab.groups 事件的 allRev，由 hub 转过来）就按它变没变来取；
//   没给时，活动的组表内容变了、family / collab.call 到了之后去抖重取。
//   活动的组进出（哪怕有 allRev）、重连、collab.space 也取一次。这个账号一个协作空间都没有时不取（列表必然是空的）。
// 触发不放进 $effect：hub 每重算一次视图、整块关掉时各通知这里一次（onCollabDerive），所以换身份、老服务端都跟着 hub 走；
// hub 被调试口冻结时（预览页、回放台注入假数据）这里也不听真的总线、不取真的接口（collabFrozen）。
// 有页面在用（usePages）才派生、取列表；没人用时这里只记下 hub 最近给的那份数据。时长的表只在视图里有行时走。
//
// 各页怎么接（三条约定见 pagesCore.js 文件头）：
//   onMount(() => usePages());                         // 侧栏、输入框各调一次，回注销函数；页面在问「怎么摆」之前就要调
//   const plans = $derived(planPage('claude', folders));   // folders = 这一页全部文件夹 [{ id, path, ids: 全部会话 id }]
//   const items = arrangeRows(plans[i], rows);         // 先套摆法（块算一行），再做自己的「前 N 条」
//   spaceOf(agent, folder) / groupOf(agent, sessionId) / sharedWith(space, agent) / pageView() / pageNow()
import { tick } from 'svelte';
import { busOn } from '../bus.js';
import { hub, collabOn, collabFrozen, onCollabDerive } from './hub.svelte.js';
import { getGroups, isGone } from './api.js';
import { deriveView, diffFx, EMPTY_VIEW } from './viewCore.js';
import { mergeGroups, pageViewOf, spaceOfFolder, pagePlan, arrangeRows, groupOfSession, groupShown, sharedAgents, statsOfSpace, chipState, awayOf, groupHome, memberAway } from './pagesCore.js';

export { arrangeRows };

const FOLD_KEY = 'bridge-collab-page-fold';   // 页内的折叠：{ 组 id: 1 展开 | 0 收起 }，只记用户动过的；和主页的 hub.fold 分开
const FOLD_MAX = 300;
const CLOCK_MS = 20_000;       // 时长的表：视图里有行时每 20 秒走一格
const REFETCH_MS = 600;        // 重取完整列表的去抖
const RETRY_MS = 5000;         // 没取到（不是 401 / 403 / 404）：隔这么久再试，最多 RETRIES 次，之后等下一个触发
const RETRIES = 2;
const STALE_MS = 10 * 60_000;  // 没人用了再回来：这么久以前取的完整列表不再拿来垫
const FRESH_MS = 3000;         // 列表里标着 active、总线还没带上的组：最多照活动的算这么久（等那份推送）

const arr = (v) => (Array.isArray(v) ? v : []);
const EMPTY = Object.freeze({ ...EMPTY_VIEW, gmeta: Object.freeze({}) });
const emptyPlan = () => ({ space: null, anchors: new Map(), hidden: new Set(), top: [] });

let view = $state.raw(EMPTY);
let clock = $state(Date.now());

let users = 0;               // 有几处在用（侧栏、输入框、共用组件各算各的）
let input = null;            // hub 最近一次交给 deriveView 的入参；整块关着是 null
let merged = null;           // mergeGroups 的上一份
let idle = null;             // 完整列表 { rev, list }
let idleRev = 0, idleAt = 0;
let epoch = 0;               // hub 整块关掉一次加一：在路上的请求回来发现变了就不作数
let moveSeq = 0;             // 活动的组进出一次加一（判断一份完整列表是不是「干净」的）
let lastIds = '', lastSig = '';
let lastSpaces = '';         // 协作空间的键（排好序拼起来）：多了一个空间要重取——里面可能有之前留下的组
let allRev = null;           // 服务端的 allRev（hub 转来的）；null = 这一段里没给过
let gotAllRev;               // 取上一份完整列表时的 allRev；undefined = 这一段里还没取过
let fresh = null;            // 列表里标着 active、总线还没带上的组：{ ids, groups /* 取到列表那一刻总线的组表 */, until }
let fetching = false, again = false, gone = false, tries = 0;
let owed = false;            // 欠着一次「开始用了 / 新的一段」的首取：等 hub 的数据到了再取
let fetchTimer = 0, wakeTimer = 0, clockTimer = 0, freshTimer = 0;
let offBus = null;
let fold = loadFold();
const fxFns = new Set();

// —— 折叠 ——
function loadFold() {
  try {
    const o = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}');
    const out = {};
    if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (/^grp_/.test(k)) out[k] = !!v;
    return out;
  } catch { return {}; }
}
function saveFold() {
  try { localStorage.setItem(FOLD_KEY, JSON.stringify(Object.fromEntries(Object.entries(fold).map(([k, v]) => [k, v ? 1 : 0])))); } catch {}
}
// 完整列表到手后：已经不在的组（归档了）不再记；记得太多时丢最早的
function pruneFold() {
  if (!merged) return;
  const have = new Set(merged.list.map((g) => g.id));
  let keys = Object.keys(fold).filter((k) => have.has(k));
  if (keys.length > FOLD_MAX) keys = keys.slice(keys.length - FOLD_MAX);
  if (keys.length === Object.keys(fold).length) return;
  fold = Object.fromEntries(keys.map((k) => [k, fold[k]]));
  saveFold();
}

// —— 动效事件 ——
function emitFx(list) {
  tick().then(() => { for (const fx of list) for (const fn of [...fxFns]) { try { fn(fx); } catch (e) { console.error('[collab] page fx', e); } } });
}

// —— 表：只在视图里有行时走（没开协作、没有会话在跑时不起）——
function syncClock() {
  const want = users > 0 && view.count > 0;
  if (want && !clockTimer) {
    clockTimer = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) clock = Date.now(); }, CLOCK_MS);
    clock = Date.now();          // 起步先对一次：表停着的时候 clock 是旧的
  } else if (!want && clockTimer) { clearInterval(clockTimer); clockTimer = 0; }
}

// —— 派生 ——
function derive({ silent = false } = {}) {
  if (!users || !input) return;
  const now = Date.now();
  // 列表里标着 active、总线还没带上的组：等到下一份组表推送（input.groups 换了一份）或到点为止，照活动的算
  if (fresh && (input.groups !== fresh.groups || now >= fresh.until)) fresh = null;
  merged = mergeGroups(input.groups, idle, merged, fresh ? fresh.ids : null);
  // 视图里组的 open = 用户动过的照用户的，没动过的活动的展开、不活动的收起；
  // 「这一页当前打开的会话在它里面也展开」各页不同，由 groupShown / groupOpen 在显示时再算（约定 ②）
  const foldG = {};
  for (const g of merged.list) { const u = fold[g.id]; if (!(u === undefined ? merged.live.has(g.id) : u)) foldG[g.id] = false; }
  const prev = view;
  const next = pageViewOf(deriveView({ ...input, now, groups: merged.list, fold: { spaces: {}, groups: foldG } }, prev === EMPTY ? null : prev), merged, fold);
  view = next;
  clearTimeout(wakeTimer);
  // 活动的最短停留到点要再算一次（各接各的上一份，这里的点不一定和主页那份同时）
  wakeTimer = next.wakeAt > now ? setTimeout(() => derive(), Math.max(16, next.wakeAt - Date.now())) : 0;
  syncClock();
  if (!silent && fxFns.size && prev !== EMPTY) {
    const fx = diffFx(prev, next).filter((e) => e.type === 'report');
    if (fx.length) emitFx(fx);
  }
}

// 活动的组表变了没有：进出（id 的集合变了）一定重取；只是内容变了（成员回报、换目标……）在服务端没给 allRev 时才重取
const sigOf = (g) => `${g.id}:${g.lastAt || 0}:${g.goal || ''}:${g.planner ? g.planner.ref || '' : ''}:${g.counts ? `${g.counts.reported}/${g.counts.sent}/${g.counts.working}` : ''}:${arr(g.members).length}`;
function noteActive(groups) {
  const list = arr(groups).filter((g) => g && g.id);
  const ids = list.map((g) => g.id).sort().join(' ');
  const sig = list.map(sigOf).join('|');
  const spaces = arr(input && input.workspaces).filter((w) => w && w.collab).map((w) => w.key).sort().join('|');
  if (ids !== lastIds) { moveSeq++; refetch(); }
  else if (sig !== lastSig && allRev === null) refetch();
  else if (spaces !== lastSpaces) refetch();
  lastIds = ids; lastSig = sig; lastSpaces = spaces;
}

function reset() {
  epoch++;
  input = null; merged = null; idle = null; idleAt = 0; fresh = null;
  lastIds = ''; lastSig = ''; lastSpaces = ''; allRev = null; gotAllRev = undefined; gone = false; again = false; tries = 0;
  owed = users > 0;
  clearTimeout(fetchTimer); clearTimeout(wakeTimer); clearTimeout(freshTimer); fetchTimer = 0; wakeTimer = 0; freshTimer = 0;
  if (view !== EMPTY) view = EMPTY;
  syncClock();
}
// 欠着的那一次首取：数据到了、功能开着才取（开始用的时候 hub 可能还没连上）
function settle() {
  if (!owed || !users || !input || gone || collabFrozen() || !collabOn()) return;
  owed = false;
  refetch(0);
}

onCollabDerive((inp, { silent = false, allRev: rev = null } = {}) => {
  if (!inp) { reset(); return; }
  input = inp;
  allRev = typeof rev === 'number' ? rev : null;
  if (!users) return;
  noteActive(inp.groups);
  // 不活动的组变了（归档、改目标……）：活动的那份不变，只有版本号变。这一段里取过列表才比（没取过的由首取负责）
  if (allRev !== null && gotAllRev !== undefined && allRev !== gotAllRev) refetch();
  derive({ silent });
  settle();
});

// —— 完整列表 ——
const hasSpaces = () => arr(input && input.workspaces).some((w) => w && w.collab);
function refetch(delay = REFETCH_MS) {
  if (!users || gone || collabFrozen() || !input || !collabOn()) return;
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(load, delay);
}
// 一份完整列表到手。clean = 请求在路上时活动的组没有进出过（见 mergeGroups 的 kept）；groups0 = 发起那一刻总线的组表
function applyList(list, clean, groups0) {
  if (clean) idleRev++;
  idle = { rev: idleRev, list };
  idleAt = Date.now();
  tries = 0;
  // 新组先从这里出现、组表的推送还没到：列表里标着 active 的先照活动的算（这期间总线的组表没换过才作数——换过就以总线的为准）
  clearTimeout(freshTimer); freshTimer = 0; fresh = null;
  if (input && input.groups === groups0) {
    const bus = new Set(arr(input.groups).map((g) => g && g.id));
    const ids = new Set(list.filter((g) => g && g.id && g.active === true && !bus.has(g.id)).map((g) => g.id));
    if (ids.size) {
      fresh = { ids, groups: groups0, until: Date.now() + FRESH_MS };
      freshTimer = setTimeout(() => { freshTimer = 0; if (fresh) { fresh = null; derive({ silent: true }); } }, FRESH_MS);
    }
  }
  derive({ silent: true });
  pruneFold();
}
function load() {
  fetchTimer = 0;
  if (!users || gone || collabFrozen() || !input || !collabOn()) return;
  if (fetching) { again = true; return; }
  const my = epoch, seq0 = moveSeq, rev0 = allRev, groups0 = input.groups;
  // 一个协作空间都没有：组只在协作空间里成立，列表必然是空的，不为它打一次接口
  if (!hasSpaces()) { gotAllRev = rev0; applyList([], true, groups0); return; }
  fetching = true;
  let failed = false;
  getGroups().then((r) => {
    if (my !== epoch) return;
    gotAllRev = rev0;
    // 请求在路上时有组进出过：这一份照样用（比手上的新），但不算「干净」——刚从活动那份里消失的组不拿它顶替，等下一份
    applyList(arr(r && r.groups), seq0 === moveSeq, groups0);
  }, (e) => {
    if (my !== epoch) return;
    if (isGone(e)) { gone = true; idle = null; fresh = null; derive({ silent: true }); } else failed = true;
  }).finally(() => {
    fetching = false;
    if (my !== epoch) { again = false; refetch(0); return; }
    if (again || moveSeq !== seq0 || (allRev !== null && allRev !== gotAllRev && !failed && !gone)) { again = false; refetch(); }
    else if (failed && tries < RETRIES) { tries++; refetch(RETRY_MS); }
  });
}

function onBus(ev) {
  if (!ev || !ev.type || collabFrozen()) return;
  switch (ev.type) {
    case 'hello':
      // 新的一段连接：服务器可能重启过、换过版本。基线作废，等 hub 这一段的头一份数据到了再取（settle）
      gone = false; tries = 0; gotAllRev = undefined; allRev = null; owed = true;
      clearTimeout(fetchTimer); fetchTimer = 0;
      break;
    case 'collab.space': refetch(); break;
    case 'family':
    case 'collab.call': if (allRev === null) refetch(); break;
    default: break;
  }
}

// —— 起 / 停 ——
// 页面从后台回到眼前：表在后台不走，回来先对一次（不然时长要等下一格才对）
const onVisible = () => { if (clockTimer && typeof document !== 'undefined' && !document.hidden) clock = Date.now(); };
function start() {
  if (typeof window === 'undefined') return;
  offBus = busOn(onBus);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  if (idle && Date.now() - idleAt > STALE_MS) idle = null;
  if (input) { noteActive(input.groups); derive({ silent: true }); }
  owed = true;
  settle();
}
function stop() {
  offBus?.(); offBus = null;
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  clearTimeout(fetchTimer); clearTimeout(wakeTimer); clearTimeout(freshTimer);
  fetchTimer = 0; wakeTimer = 0; freshTimer = 0;
  merged = null; fresh = null; lastIds = ''; lastSig = ''; lastSpaces = ''; again = false; owed = false;
  if (view !== EMPTY) view = EMPTY;
  syncClock();
}

/**
 * 有页面要用页内视图了：侧栏、输入框挂载时调（共用组件自己也调）。回注销函数（卸载时调；多调无妨）。
 * 有人在用才派生视图、取不活动的组；都注销了就停下，视图回到空的。
 */
export function usePages() {
  let on = true;
  users++;
  if (users === 1) start();
  return () => {
    if (!on) return;
    on = false;
    users--;
    if (!users) stop();
  };
}

// —— 读（都是响应式的：写在模板 / $derived 里会跟着变）——
/** 这套功能对当前身份开着（= 数据层的 collabOn()）。块、文件夹标识、芯片出不出都先看它；往来卡不看它（只认信封）。 */
export function pagesOn() { return collabOn(); }
/** 页内视图（形状同 viewCore.js 的视图，另带 gmeta，见 pagesCore.js 文件头）。不可变快照；没人在用（没调 usePages）时是空的。 */
export function pageView() { return view; }
/** 算时长用的表（毫秒时间戳；视图里有行时每 20 秒一格）。 */
export function pageNow() { return clock; }
/**
 * 这一页的一个文件夹落在哪个协作空间里：总览里的那一条工作空间；不是协作空间、这一家不参与那个空间、功能没开都回 null
 *（回 null 的文件夹在这一页上与没开协作完全相同）。folder = { id?, path? }。
 */
export function spaceOf(agent, folder) { return collabOn() ? spaceOfFolder(hub.workspaces, agent, folder) : null; }
/**
 * 一页的侧栏怎么摆：folders = 这一页全部文件夹 [{ id?, path?, ids }]，照侧栏的先后；
 * ids = 那个文件夹里的【全部】会话 id，照列表的先后（先套摆法、再截前 N 条——约定 ①）。
 * → 与 folders 等长的数组，每项 { space, anchors: Map<会话 id, 组 id>, hidden: Set<会话 id>, top: [组 id] }（见 pagesCore.pagePlan）。
 * 功能没开、不是协作空间的文件夹，那一项是空的（space 为 null）。拿到之后用 arrangeRows(那一项, 那个文件夹的全部会话) 排成要画的东西。
 */
export function planPage(agent, folders) {
  const list = arr(folders);
  if (!collabOn()) return list.map(emptyPlan);
  const ws = hub.workspaces;
  // 这一页的文件夹一个都不在协作空间里：不读页内视图。它随每次总线事件换成新对象，读了各页的侧栏就会跟着整棵重算——
  // 没有协作空间的账号也连着新服务端，有 agent 在跑时每 200ms 就来一次
  if (!list.some((f) => spaceOfFolder(ws, agent, f))) return list.map(emptyPlan);
  return pagePlan(view, ws, { agent, folders: list });
}
/**
 * 单个文件夹的摆法：只在这一页的每个协作空间都只对上一个文件夹时才能用（一个空间对上几个文件夹——根项目与子目录项目、
 * 主仓库与 worktree 项目——要用 planPage 一次给全，否则块会在两个文件夹里各出现一次）。ids = 文件夹里的全部会话 id。
 */
export function planOf(agent, folder, ids) { return planPage(agent, [{ ...(folder || {}), ids: arr(ids) }])[0]; }
/** 这条会话所在的工作组（视图里的组对象：id / goal / planner / members / vacant……）；不在任何成块的组里回 null。 */
export function groupOf(agent, sessionId) {
  // 这个身份眼下一个协作空间都没有：不会有成块的工作组，也就不读页内视图——它随每次总线事件换成新对象，
  // 读了调用方（各页的侧栏）就跟着重算
  if (!collabOn() || !arr(hub.workspaces).some((w) => w && w.collab)) return null;
  const hit = groupOfSession(view, agent, sessionId);
  return hit ? hit.G : null;
}
/** 本页这一家的一条普通行要不要带「属于别处的工作组」的标记（见 pagesCore.awayOf）：{ G, home, segs, done, total } | null。 */
export function awayRow(agent, sessionId) {
  if (!collabOn() || !sessionId || !arr(hub.workspaces).some((w) => w && w.collab)) return null;
  return awayOf(view, { agent, sessionId, workspaces: hub.workspaces });
}
/** 工作组所在的协作空间 { key, path, name } | null（见 pagesCore.groupHome）。 */
export function homeOfGroup(G) { return groupHome(view, G, hub.workspaces); }
/** 组里这一行住在组的协作空间外面时，它住的工作空间 { key, path, name }；否则 null（见 pagesCore.memberAway）。 */
export function awayMember(G, sid) { return memberAway(view, G, sid, hub.workspaces); }
/** 「和谁共用」：这个协作空间里参与的 agent 去掉本页这一家（id 的数组，照并列四家的顺序）。space = spaceOf 的返回值。 */
export function sharedWith(space, agent) { return sharedAgents(space, hub.agents, agent); }
/** 协作空间此刻的计数 { run, need }（文件夹行收起时用；套着的协作空间不重复数）。 */
export function statsOf(space) { return statsOfSpace(view, space, hub.workspaces); }
/** 输入框上的协作芯片显示什么：{ mode: 'group', gid, goal, segs, done, total } | { mode: 'space', run, need }（见 pagesCore.chipState）。 */
export function chipOf(agent, sessionId, space) { return chipState(view, { agent, sessionId, space, workspaces: hub.workspaces }); }

// —— 折叠 ——
/**
 * 这个组在这一页上是不是展开着（约定 ②）：用户手动展开 / 收起过就以用户的为准；没动过时，活动的展开，
 * 这一页当前打开的会话（agent + sessionId）在它里面的也展开，其余收成头行一行。
 */
export function groupOpen(gid, agent = '', sessionId = '') { return groupShown(view, gid, { agent, sessionId }); }
/**
 * 展开 / 收起一个组（记进本机，之后以用户的为准）。shown = 它眼下在这一页上是展开着还是收着（groupOpen 的结果）——
 * 给了就切到另一边；不给按「没有当前会话」时的状态算。
 */
export function toggleGroup(gid, shown) {
  if (!gid) return;
  const cur = typeof shown === 'boolean' ? shown : groupShown(view, gid);
  fold = { ...fold, [gid]: !cur };
  saveFold();
  derive({ silent: true });
}

/** 订阅页内的动效事件：fn({ type: 'report', from, to })——成员变成已回报（from / to 是视图里行的键）。DOM 更新之后才到。回注销函数。 */
export function onPageFx(fn) { fxFns.add(fn); return () => fxFns.delete(fn); }

/** 本机刚改过组（改目标、归档、接任）之后调：去抖重取完整列表。服务端带 allRev 时不调也会自己跟上。 */
export function refreshPageGroups() { refetch(); }

/**
 * 调试口（预览页与回放台用，不经接口）。要注入假数据先冻结 hub（collabDebugApi().freeze(true)）——这里跟着它不碰真的总线与接口：
 *   loadGroups(list)  当作 GET /api/collab/groups 刚回来了这一份（冻结着也收）
 */
export function pagesDebugApi() {
  return {
    view: () => view,
    loadGroups: (list) => applyList(arr(list), true, input ? input.groups : null),
    onFx: onPageFx,
  };
}
