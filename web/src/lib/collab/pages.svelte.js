// 分页里的工作组：页内视图的 store（四个分页的侧栏、文件夹行、输入框上的协作芯片共用；dimensio 经宿主拿同一份）。
//
// 和主页通览的关系：数据是同一份（hub 的原始数据），视图各算各的——
//   主页那一份（hub.svelte.js 的 collabView）只含活动的组，这里不碰它；
//   页内这一份 = deriveView({ …hub 的原始数据, groups: 活动的组 + 不活动的组, fold: 页内的折叠 }, 上一份页内视图)，
//   同一个函数、各接各的上一份，行的状态映射一致。（不活动的组要是进了主页那一份，空着的协作空间会被撑成「有活动」。）
// 不活动的组（全部回报、规划者也看过之后就从总线的组表里消失，在侧栏里要留到归档）另取 GET /api/collab/groups?archived=1：
//   归档的组（含闲置 7 天按归档算的）当场拆出去（splitArchived）——不进视图，它的会话在侧栏里也不出现（12-15 维护者）；
//   服务端给了 allRev（总览的 groupsAllRev、collab.groups 事件的 allRev，由 hub 转过来）就按它变没变来取；
//   没给时，活动的组表内容变了、family / collab.call 到了之后去抖重取。
//   活动的组进出（哪怕有 allRev）、重连、collab.space 也取一次。这个账号一个协作空间都没有时不取（列表必然是空的）。
// 触发不放进 $effect：hub 每重算一次视图、整块关掉时各通知这里一次（onCollabDerive），所以换身份、老服务端都跟着 hub 走；
// hub 被调试口冻结时（预览页、回放台注入假数据）这里也不听真的总线、不取真的接口（collabFrozen）。
// 有页面在用（usePages）才派生、取列表；没人用时这里只记下 hub 最近给的那份数据。时长的表只在视图里有行时走。
// 完整列表每取到一份就记进本机缓存（键 LK_GROUPS_ALL，同 hub 的首帧缓存按服务器 + 账号分库，抹掉「此刻在干活」的几项）：
// 冷启动时先拿它垫（rev 0，下一份干净的列表一到就整份换掉，缓存里有、新列表里没有的组当场消失）。
//
// 协作空间里不许出现父子会话树（维护者 12-15）：组员第一帧就是块，任何失败分支都不退回成树。所以——
//   · 会话列表自带组信息（服务端 src/collab/list-tags.mjs 给每条在组里的会话挂 collab，见 pagesCore.seedOf）：各页把手上的
//     会话列表登记进来（seedSource），组表（总线 / 完整列表）里没有的组照会话列表里的摘要补进视图（view() 当场补，同一帧）；
//   · 总线还没连上（hello 没到、冷启动）、整块被清掉（换身份）、完整列表取失败 / 接口没了：都照上一份完整列表（或本机缓存）
//     加会话列表派生，视图不清空；只有服务端明确说这个身份没有这套功能（collabDenied）才整块不出现；
//   · 没人用了（各页都卸载）视图也留着：页面再挂上时第一帧就是上一份的样子，不等重算；
//   · 各页侧栏自己再守一道：协作空间里在组里的会话（inGroup）不按 parentId 缩进、不挂别家子会话的叶子。
//
// 各页怎么接（三条约定见 pagesCore.js 文件头）：
//   onMount(() => usePages());                         // 侧栏、输入框各调一次，回注销函数；页面在问「怎么摆」之前就要调
//   const plans = $derived(planPage('claude', folders));   // folders = 这一页全部文件夹 [{ id, path, ids: 全部会话 id }]
//   const items = arrangeRows(plans[i], rows);         // 先套摆法（块算一行），再做自己的「前 N 条」
//   spaceOf(agent, folder) / groupOf(agent, sessionId) / sharedWith(space, agent) / pageView() / pageNow()
import { tick } from 'svelte';
import { busOn } from '../bus.js';
import { hub, collabOn, collabDenied, collabWords, collabFrozen, onCollabDerive, onGroupNoted, LK_GROUPS_ALL } from './hub.svelte.js';
import { me } from '../state.svelte.js';
import { recall, remember } from '../lastKnown.js';
import { getGroups, isGone } from './api.js';
import { deriveView, diffFx, EMPTY_VIEW } from './viewCore.js';
import {
  splitArchived, stillGroups, mergeGroups, pageViewOf, spaceOfFolder, pagePlan, arrangeRows, groupOfSession, groupShown, sharedAgents, statsOfSpace,
  chipState, awayOf, groupHome, memberAway, seedOf, withSeedSpaces, seedExtra, shelvedOf, inAnyGroup, placedNow, sessionGroupOps,
} from './pagesCore.js';

export { arrangeRows };

const FOLD_KEY = 'bridge-collab-page-fold';   // 页内的折叠：{ 组 id: 1 展开 | 0 收起 }，只记用户动过的；和主页的 hub.fold 分开
const FOLD_MAX = 300;
const CLOCK_MS = 20_000;       // 时长的表：视图里有行时每 20 秒走一格
const REFETCH_MS = 600;        // 重取完整列表的去抖
const RETRY_MS = 5000;         // 没取到（不是 401 / 403 / 404）：隔这么久再试，最多 RETRIES 次，之后等下一个触发
const RETRIES = 2;
const FRESH_MS = 3000;         // 列表里标着 active、总线还没带上的组：最多照活动的算这么久（等那份推送）
const CACHE_MAX_AGE = 3 * 86_400_000;   // 完整列表的本机缓存超过这么久不再拿来垫（同 hub 的组表缓存）
const CACHE_MAX = 200;         // 缓存里最多记这么多个组

const arr = (v) => (Array.isArray(v) ? v : []);
const EMPTY = Object.freeze({ ...EMPTY_VIEW, gmeta: Object.freeze({}) });
const emptyPlan = () => ({ space: null, anchors: new Map(), hidden: new Set(), top: [] });

let view = $state.raw(EMPTY);
let shelved = $state.raw(new Set());   // 归档的组里全部会话 '<agent>:<会话 id>'（pagesCore.splitArchived）：侧栏里不出现
const SHELVED_MAX = 3000;
let clock = $state(Date.now());

let users = 0;               // 有几处在用（侧栏、输入框、共用组件各算各的）
let input = null;            // hub 最近一次交给 deriveView 的入参；整块关着是 null
let merged = null;           // mergeGroups 的上一份
let idle = null;             // 完整列表 { rev, list }
let idleRev = 0, idleAt = 0;
let fullIds = null;          // 这一段里真取到过的完整列表（含归档的）全部组 id；null = 只有本机缓存 / 没取到（见 pagesCore.seedExtra）
// 冷启动：上次记下的完整列表先垫着（rev 0 = 不算「干净」的一份，kept 的组照常等下一份真列表）
try {
  const v = recall(LK_GROUPS_ALL);
  if (v && Array.isArray(v.list) && Date.now() - (Number(v.at) || 0) < CACHE_MAX_AGE) {
    idle = { rev: 0, list: stillGroups(v.list, CACHE_MAX) }; idleAt = Date.now();
    if (Array.isArray(v.shelved)) shelved = new Set(v.shelved.map(String));
  }
} catch {}
let whoAt = '';              // 手上这份数据（缓存、hub 给的、取到的完整列表）是谁的：换了人就不再拿它垫
try { if (idle) whoAt = String(me.kind || '') + ':' + String(me.user || ''); } catch {}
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
// 各页登记的会话列表（seedSource）：agent → { get /* 读这一页手上的全部会话（响应式） */, idOf }。登记 / 注销一次 srcVer 加一。
// 登记本身不是响应式的（组件脚本里登记时不写 $state，免得在别的组件渲染途中改状态）：各页在自己问「怎么摆」之前登记，
// 读的时候调 get() 才是响应式的——列表一换，读页内视图的地方跟着重算
const sources = new Map();
let srcVer = 0;
const whoNow = () => { try { return String(me.kind || '') + ':' + String(me.user || ''); } catch { return ''; } };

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
// hub 的数据还没到（总线没连上、hello 没到）或整块被清掉时派生用的入参：没有在跑表，工作空间表用总览那份（冷启动缓存的）
const baseInput = () => ({ workspaces: hub.workspaces, runs: [], recent: [], groups: [], wsInfo: new Map(), recency: {}, words: collabWords() });
// 视图里组的 open = 用户动过的照用户的，没动过的活动的展开、不活动的收起；
// 「这一页当前打开的会话在它里面也展开」各页不同，由 groupShown / groupOpen 在显示时再算（约定 ②）
function foldOf(m) {
  const foldG = {};
  for (const g of m.list) { const u = fold[g.id]; if (!(u === undefined ? m.live.has(g.id) : u)) foldG[g.id] = false; }
  return { spaces: {}, groups: foldG };
}
function derive({ silent = false } = {}) {
  if (!users) return;
  const now = Date.now();
  const inp = input || baseInput();
  // 列表里标着 active、总线还没带上的组：等到下一份组表推送（input.groups 换了一份）或到点为止，照活动的算
  if (fresh && (inp.groups !== fresh.groups || now >= fresh.until)) fresh = null;
  merged = mergeGroups(inp.groups, idle, merged, fresh ? fresh.ids : null);
  const prev = view;
  const next = pageViewOf(deriveView({ ...inp, now, groups: merged.list, fold: foldOf(merged) }, prev === EMPTY ? null : prev), merged, fold);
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

// hub 整块关掉（换身份、老服务端、接口回 401 / 403 / 404）：总线那份作废，但视图不清空——上一份完整列表（同一个人的）
// 加会话列表接着派生，块原地留着；服务端明确说没有这套功能时由 pagesOn() 整块收掉（collabDenied）
function reset() {
  epoch++;
  input = null; fresh = null;
  // 换了人：上一个人的组表、完整列表不能再垫
  if (whoAt && whoAt !== whoNow()) { merged = null; idle = null; idleAt = 0; fullIds = null; whoAt = ''; if (shelved.size) shelved = new Set(); }
  lastIds = ''; lastSig = ''; lastSpaces = ''; allRev = null; gotAllRev = undefined; gone = false; again = false; tries = 0;
  owed = users > 0;
  clearTimeout(fetchTimer); clearTimeout(wakeTimer); clearTimeout(freshTimer); fetchTimer = 0; wakeTimer = 0; freshTimer = 0;
  derive({ silent: true });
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
  whoAt = whoNow();
  allRev = typeof rev === 'number' ? rev : null;
  if (!users) return;
  noteActive(inp.groups);
  // 不活动的组变了（归档、改目标……）：活动的那份不变，只有版本号变。这一段里取过列表才比（没取过的由首取负责）
  if (allRev !== null && gotAllRev !== undefined && allRev !== gotAllRev) refetch();
  derive({ silent });
  settle();
});

// 本机刚做过整组操作：完整列表里的那一份先换成接口回的，再去抖重取一次。暂停 / 继续一个不活动的组时服务端的版本号不一定变，
// 不在这里换的话界面要等到下一次有别的动静才跟上
onGroupNoted((g) => {
  if (idle && idle.list.some((x) => x && x.id === g.id)) idle = { ...idle, list: idle.list.map((x) => (x && x.id === g.id ? { ...g, ws: x.ws } : x)) };
  derive({ silent: true });
  refetch();
});

// —— 完整列表 ——
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const hasSpaces = () => arr(input && input.workspaces).some((w) => w && w.collab);
function refetch(delay = REFETCH_MS) {
  if (!users || gone || collabFrozen() || !input || !collabOn()) return;
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(load, delay);
}
// 一份完整列表到手。clean = 请求在路上时活动的组没有进出过（见 mergeGroups 的 kept）；groups0 = 发起那一刻总线的组表
function applyList(all, clean, groups0) {
  const split = splitArchived(all);
  const list = split.list;
  if (clean) idleRev++;
  fullIds = new Set(arr(all).filter((g) => g && g.id).map((g) => g.id));   // 真取到的一份：以它为准（seedExtra）
  if (!sameSet(shelved, split.shelved)) shelved = split.shelved;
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
  if (!collabFrozen()) { try { remember(LK_GROUPS_ALL, { at: Date.now(), list: stillGroups(list, CACHE_MAX), shelved: [...shelved].slice(0, SHELVED_MAX) }); } catch {} }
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
  getGroups({ archived: true }).then((r) => {
    if (my !== epoch) return;
    gotAllRev = rev0;
    // 请求在路上时有组进出过：这一份照样用（比手上的新），但不算「干净」——刚从活动那份里消失的组不拿它顶替，等下一份
    applyList(arr(r && r.groups), seq0 === moveSeq, groups0);
  }, (e) => {
    if (my !== epoch) return;
    // 接口没了（401 / 403 / 404）：不再去取（等下一次 hello），手上的完整列表与会话列表自带的组信息照样垫着——块不散；
    // 这个身份真没有这套功能时总览也会被挡回来，hub 整块关掉（collabDenied），那边收
    if (isGone(e)) { gone = true; fullIds = null; fresh = null; derive({ silent: true }); } else failed = true;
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
// 很久没人用之后再回来，手上的完整列表照样先垫着（不再像以前那样丢掉——丢了组员就先散成普通行 / 父子会话树），
// 首取（owed → settle）一到就换成新的
function start() {
  if (typeof window === 'undefined') return;
  offBus = busOn(onBus);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  if (input) noteActive(input.groups);
  derive({ silent: true });
  owed = true;
  settle();
}
// 没人用了：停掉订阅与定时器，视图与并好的组表留着（页面再挂上时第一帧就是它，不等 start 之后的重算）
function stop() {
  offBus?.(); offBus = null;
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  clearTimeout(fetchTimer); clearTimeout(wakeTimer); clearTimeout(freshTimer);
  fetchTimer = 0; wakeTimer = 0; freshTimer = 0;
  fresh = null; lastIds = ''; lastSig = ''; lastSpaces = ''; again = false; owed = false;
  syncClock();
}

/**
 * 有页面要用页内视图了：侧栏、输入框挂载时调（共用组件自己也调）。回注销函数（卸载时调；多调无妨）。
 * 有人在用才派生视图、取不活动的组；都注销了就停下（视图留着，见 stop）。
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

// —— 会话列表自带的组信息（见文件头）——
/**
 * 一页把它手上的会话列表登记进来（侧栏挂载时调，回注销函数）：get() 读这一页的全部会话（响应式地读——列表一换，读页内视图的
 * 地方跟着重算），idOf(会话) → 会话 id。每条会话上服务端挂的 collab 就是垫底用的组信息（pagesCore.seedOf）。
 * 要在页面第一次问「怎么摆」之前登记（组件脚本里直接调，别放进 $effect：那要等第一帧画完）。同一家再登记一次就换成新的。
 */
export function seedSource(agent, get, idOf = (s) => s && s.id) {
  if (!agent || typeof get !== 'function') return () => {};
  const src = { get, idOf };
  sources.set(String(agent), src);
  srcVer++;
  return () => { if (sources.get(String(agent)) === src) { sources.delete(String(agent)); srcVer++; } };
}
let seedMemo = { ver: -1, lists: [], out: seedOf([]) };
// 各页手上的会话列表 → 垫底的组信息（列表没换就用上一份）
function seedNow() {
  const ver = srcVer;
  const lists = [];
  for (const [agent, src] of sources) { let items = []; try { items = arr(src.get()); } catch {} lists.push({ agent, items, idOf: src.idOf }); }
  if (seedMemo.ver === ver && seedMemo.lists.length === lists.length && seedMemo.lists.every((x, i) => x.items === lists[i].items && x.agent === lists[i].agent)) return seedMemo.out;
  const out = seedOf(lists);
  seedMemo = { ver, lists, out };
  return out;
}
/** 这一页认文件夹用的工作空间表：总览到了只认总览的；没到时加上会话列表推出来的协作空间（pagesCore.withSeedSpaces）。 */
function wsNow(seed = seedNow()) { return withSeedSpaces(hub.workspaces, seed.spaces, hub.ready); }
// 这一身份能不能画块：服务端说过有这套功能；或者还没连上、没被明确拒绝，而手上有协作空间（冷启动缓存的总览、会话列表的组信息）
function canDraw(seed) {
  if (collabOn()) return true;
  if (collabDenied()) return false;
  return arr(hub.workspaces).some((w) => w && w.collab) || seed.spaces.length > 0;
}

// 读到的视图 = 派生好的那一份，再补上会话列表里有、组表里没有的组（同一帧当场补，不写状态——各页的 $derived 里调也安全）。
// 还没派生过（冷启动第一帧，usePages 的订阅要等这一帧画完才起）时照手上的数据当场派生一份。
let curMemo = null;
function cur() {
  const v0 = view, seed = seedNow(), on = canDraw(seed), m0 = merged;
  if (curMemo && curMemo.v0 === v0 && curMemo.seed === seed && curMemo.on === on && curMemo.m0 === m0 && curMemo.idle === idle && curMemo.input === input && curMemo.full === fullIds) return curMemo.out;
  let out;
  // 服务端明确说没有这套功能 / 手上一个协作空间都没有：什么都不画
  if (!on) out = { view: EMPTY, shelved: new Set(), seed };
  else {
    const m = m0 || mergeGroups(input ? input.groups : [], idle, null);
    const extra = seedExtra(seed, { known: new Set(m.list.map((g) => g.id)), full: fullIds, since: idleAt });
    if (!extra.length && v0 !== EMPTY && m0) out = { view: v0, shelved: shelvedOf(shelved, seed.shelved, m.list), seed };
    else {
      const m2 = extra.length ? { list: [...m.list, ...stillGroups(extra, extra.length)], live: m.live, kept: m.kept } : m;
      const inp = input || baseInput();
      const v = pageViewOf(deriveView({ ...inp, now: Date.now(), groups: m2.list, fold: foldOf(m2) }, v0 === EMPTY ? null : v0), m2, fold);
      out = { view: v, shelved: shelvedOf(shelved, seed.shelved, m2.list), seed };
    }
  }
  curMemo = { v0, seed, on, m0, idle, input, full: fullIds, out };
  return out;
}

// —— 读（都是响应式的：写在模板 / $derived 里会跟着变）——
/** 这套功能对当前身份开着。块、文件夹标识、芯片出不出都先看它；往来卡不看它（只认信封）。总线还没连上时照手上的协作空间算（canDraw）。 */
export function pagesOn() { return canDraw(seedNow()); }
/** 页内视图（形状同 viewCore.js 的视图，另带 gmeta，见 pagesCore.js 文件头）。不可变快照。 */
export function pageView() { return cur().view; }
/**
 * 这条会话在不在某个工作组里（不管这一页画没画出块）：会话列表自带的标记，或页内视图里它那一行有组。
 * 各页侧栏据此守住「协作空间里在组里的会话不按父子关系缩进、不挂别家子会话的叶子」（维护者 12-15）。
 */
export function inGroup(agent, sessionId) {
  if (!sessionId) return false;
  const c = cur();
  return inAnyGroup(c.view, c.seed, agent, String(sessionId));
}
/**
 * 一条会话在工作组这件事上能做什么（见 pagesCore.sessionGroupOps）。只在它的菜单开着时问——它读页内视图，放进侧栏的派生里
 * 侧栏会跟着每次总线事件重算。folder = 这条会话所在的文件夹 { id?, path? }；parent = 它有父会话。
 */
export function groupOpsOf(agent, sessionId, folder = null, { parent = false } = {}) {
  const c = cur();
  return sessionGroupOps(c.view, { agent, sessionId, space: folder ? spaceOf(agent, folder) : null, placed: placedNow(c.view, c.seed, agent, String(sessionId || '')), parent });
}
/** 算时长用的表（毫秒时间戳；视图里有行时每 20 秒一格）。 */
export function pageNow() { return clock; }
/**
 * 这一页的一个文件夹落在哪个协作空间里：总览里的那一条工作空间；不是协作空间、这一家不参与那个空间、功能没开都回 null
 *（回 null 的文件夹在这一页上与没开协作完全相同）。folder = { id?, path? }。
 */
export function spaceOf(agent, folder) { const seed = seedNow(); return canDraw(seed) ? spaceOfFolder(wsNow(seed), agent, folder) : null; }
/**
 * 一页的侧栏怎么摆：folders = 这一页全部文件夹 [{ id?, path?, ids }]，照侧栏的先后；
 * ids = 那个文件夹里的【全部】会话 id，照列表的先后（先套摆法、再截前 N 条——约定 ①）。
 * → 与 folders 等长的数组，每项 { space, anchors: Map<会话 id, 组 id>, hidden: Set<会话 id>, top: [组 id] }（见 pagesCore.pagePlan）。
 * 功能没开、不是协作空间的文件夹，那一项是空的（space 为 null）。拿到之后用 arrangeRows(那一项, 那个文件夹的全部会话) 排成要画的东西。
 * current = 这一页当前打开的会话 id：它在归档的组里也照常出现（归档的组里其余会话进 hidden，见 pagesCore.splitArchived）。
 */
export function planPage(agent, folders, { current = '' } = {}) {
  const list = arr(folders);
  const seed = seedNow();
  if (!canDraw(seed)) return list.map(emptyPlan);
  const ws = wsNow(seed);
  // 这一页的文件夹一个都不在协作空间里：不读页内视图。它随每次总线事件换成新对象，读了各页的侧栏就会跟着整棵重算——
  // 没有协作空间的账号也连着新服务端，有 agent 在跑时每 200ms 就来一次
  if (!list.some((f) => spaceOfFolder(ws, agent, f))) return list.map(emptyPlan);
  const c = cur();
  return pagePlan(c.view, ws, { agent, folders: list, shelved: c.shelved, current });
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
  const seed = seedNow();
  if (!canDraw(seed) || !wsNow(seed).some((w) => w && w.collab)) return null;
  const hit = groupOfSession(cur().view, agent, sessionId);
  return hit ? hit.G : null;
}
/** 本页这一家的一条普通行要不要带「属于别处的工作组」的标记（见 pagesCore.awayOf）：{ G, home, segs, done, total } | null。 */
export function awayRow(agent, sessionId) {
  const seed = seedNow();
  if (!sessionId || !canDraw(seed)) return null;
  const ws = wsNow(seed);
  if (!ws.some((w) => w && w.collab)) return null;
  return awayOf(cur().view, { agent, sessionId, workspaces: ws });
}
/** 工作组所在的协作空间 { key, path, name } | null（见 pagesCore.groupHome）。 */
export function homeOfGroup(G) { return groupHome(cur().view, G, wsNow()); }
/** 组里这一行住在组的协作空间外面时，它住的工作空间 { key, path, name }；否则 null（见 pagesCore.memberAway）。 */
export function awayMember(G, sid) { return memberAway(cur().view, G, sid, wsNow()); }
/** 「和谁共用」：这个协作空间里参与的 agent 去掉本页这一家（id 的数组，照并列四家的顺序）。space = spaceOf 的返回值。 */
export function sharedWith(space, agent) { return sharedAgents(space, hub.agents, agent); }
/** 协作空间此刻的计数 { run, need }（文件夹行收起时用；套着的协作空间不重复数）。 */
export function statsOf(space) { return statsOfSpace(cur().view, space, wsNow()); }
export function chipOf(agent, sessionId) { return chipState(cur().view, { agent, sessionId }); }

// —— 折叠 ——
/**
 * 这个组在这一页上是不是展开着（约定 ②）：用户手动展开 / 收起过就以用户的为准；没动过时，活动的展开，
 * 这一页当前打开的会话（agent + sessionId）在它里面的也展开，其余收成头行一行。
 */
export function groupOpen(gid, agent = '', sessionId = '') { return groupShown(cur().view, gid, { agent, sessionId }); }
/**
 * 展开 / 收起一个组（记进本机，之后以用户的为准）。shown = 它眼下在这一页上是展开着还是收着（groupOpen 的结果）——
 * 给了就切到另一边；不给按「没有当前会话」时的状态算。
 */
export function toggleGroup(gid, shown) {
  if (!gid) return;
  const was = typeof shown === 'boolean' ? shown : groupShown(cur().view, gid);
  fold = { ...fold, [gid]: !was };
  curMemo = null;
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
    seed: () => seedNow(),
    onFx: onPageFx,
  };
}
