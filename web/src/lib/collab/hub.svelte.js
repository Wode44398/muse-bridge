// 全 agent 协作的全局 store（App 级常驻，不依赖任何分页）：总览快照 + 总线增量 + 已读队列，导出视图与动效订阅。
//
// 数据流（设计：全agent协作-前端落地方案 3.4）：
//   hello（collabV ≥ 3）──► 拉总览 ──► agents / workspaces / runs / recent / groups
//   collab.runs   { rev, runs, recent[, groups, groupsRev], wsInfo } ──► 旧 rev 丢弃 ──► 在跑表（带 groups 就一起换）
//   collab.groups { rev, groups } ─────────────────────────────────► 旧 rev 丢弃 ──► 工作组
//   collab.space / collab.agents ─────────────────────────────────► 重拉总览
//                      │
//          deriveView(数据, 上一份视图) ──► 视图（主页开没开着都在算；主页不在时没有 DOM）
//                      │
//          diffFx(上一份, 这一份) ──► onCollabFx（只在主页可见、不是首份快照时发）
//
// 纪律：
//   · 视图不是 $derived：它要接着上一份算（稳定键、先后顺序、活动的节奏），所以在数据变的地方显式重算，存成一份不可变的快照；
//   · 所有写都在总线回调、请求回调与定时器里，不放进 $effect（$effect 里只起 / 撤定时器）；
//   · 不轮询总览（它每次现读各家项目表，dimensio 要问一次实例）：只在 hello、collab.space、collab.agents、不认识的工作空间键时拉；
//   · 没有这套接口（老服务端 hello 不带 collabV、接口回 401 / 403 / 404）时整块功能不出现：视图是空的，hub.v 为 0。
//
// 「一段」= 一次 hello 到下一次 hello（或换身份、关掉）之间。几件事按段算：
//   · 总览请求带着发起时的段号，回来时段号变了就不作数（上一段连接 / 上一个身份的答复不落进这一段，也不由它来放开动效）；
//   · 这一段的头一份总览只落定、不发动效（quiet），只有这一段里发起的请求能把它放开；
//   · 这一段的总览连着失败（隔 3 秒重试三次都不行）：不干等，先拿推送自带的 runs / recent / groups / wsInfo 画
//     （工作空间表用上一份的或冷启动记下的协作空间名字），其中头一份同样只落定；之后推送每来一次、离上次失败够久了就再试一次总览
//     （间隔 15 秒起逐次加倍、封顶 5 分钟，不起定时器），接口恢复后自己补上；页面回到前台、网络恢复时也直接再试一次。
//   · 这一段的总览还没到时先画本机缓存（上次的组表，见 LK_G）：hello 一到就按缓存的组表派生一份（只落定），推送来了照样
//     接着派生；总览或组表推送到了以新的为准，缓存里有、新数据里没有的组当场消失。
import { tick, untrack } from 'svelte';
import { busOn, busHello } from '../bus.js';
import { ui, me } from '../state.svelte.js';
import { t, tc, tr } from '../i18n.js';
import { recall, remember, forget } from '../lastKnown.js';
import { watching, onSessionSeen } from '../notices.svelte.js';
import { getOverview, postSeen, isGone } from './api.js';
import { deriveView, diffFx, seenRefsFor, findRow, holdNewRefs, EMPTY_VIEW } from './viewCore.js';
import { stillGroups } from './pagesCore.js';
import { installCollabDebug } from './debug.js';

export const MIN_COLLAB_V = 3;
const LK = 'collab.spaces';          // 首帧：只记协作空间的名字、参与名单与各家项目 id（在跑的行不缓存——会把已经结束的画成在跑）
const LK_G = 'collab.groups';        // 首帧：活动的工作组（抹掉「此刻在干活」的几项，见 pagesCore.stillGroups）与能用的几家
/** 页内视图的完整组表（含不活动的）的缓存键：pages.svelte.js 记，这里在功能没了时一并作废。 */
export const LK_GROUPS_ALL = 'collab.groups.all';
const CACHE_MAX_AGE = 3 * 86_400_000;   // 组表缓存超过这么久不再拿来先画（早就归档的组别冒出来）
const OVERVIEW_GAP_MS = 1000;        // 两次拉总览之间至少隔这么久
const SEEN_HOME_MS = 260;            // 回到主页后多久标已读（样稿的节奏：回到主页、看见蓝色熄掉、这一行离开）
const SEEN_FALLBACK_MS = 10_000;     // 一直没回主页也发（别的设备要同步）
const CLOCK_MS = 20_000;             // 时长的表：主页可见且有行时每 20 秒走一格
const QUICK_RETRIES = 3;             // 一段里的头一份总览没拿到：隔 QUICK_RETRY_MS 再试，最多这么多次
const QUICK_RETRY_MS = 3000;
const BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 300_000];   // 之后由推送触发再试：离上一次失败至少这么久，逐次拉长、封顶
const SEEN_RETRIES = 3;              // 一条已读发不出去：隔 10 秒再发，连着这么多次还不行就先放着，等回主页或重连

// 冷启动先画出浮在壁纸上的协作空间名字：上次记下的（lastKnown 按服务器 + 账号分库，换了人读不到）
const cached = (() => { try { const v = recall(LK); return Array.isArray(v) ? v.filter((x) => x && x.key) : []; } catch { return []; } })();
const seedWorkspaces = () => cached.map((x) => ({
  key: x.key, path: x.path || '', name: x.name || '', temp: false,
  collab: { since: 0, askFirst: false, agents: Array.isArray(x.agents) ? x.agents.map(String) : null, memory: null },
  projects: x.projects && typeof x.projects === 'object' && !Array.isArray(x.projects) ? x.projects : {},
}));
// 只存认文件夹要用的那几样（项目 id / ids）
const slimProjects = (p) => Object.fromEntries(Object.entries(p && typeof p === 'object' ? p : {}).filter(([, v]) => v).map(([k, v]) => [k, { id: v.id ?? null, ids: Array.isArray(v.ids) ? v.ids.slice(0, 20) : [] }]));
// 上次记下的组表（同 LK 按服务器 + 账号分库）：hello 之后、总览回来之前先拿它画组块。真数据到了就丢掉
let cachedG = (() => {
  try {
    const v = recall(LK_G);
    if (!v || !Array.isArray(v.groups) || !(Date.now() - (Number(v.at) || 0) < CACHE_MAX_AGE)) return null;
    return { agents: Array.isArray(v.agents) ? v.agents : [], groups: stillGroups(v.groups) };
  } catch { return null; }
})();
function forgetCache() { try { forget(LK); forget(LK_G); forget(LK_GROUPS_ALL); } catch {} }

/**
 * v：服务端的协作版本（hello 的 collabV；0 = 没有这套接口，整块功能不出现）；ready：拿到过总览。
 * agents / workspaces / runs / recent / groups：服务端原样（设置页、新建目标、记忆卡读它们）。主页通览读 collabView()。
 * now：给「进入当前状态至今」用的表（每 20 秒一格）。fold：折叠状态（只在本机内存里）。
 */
export const hub = $state({
  v: 0, ready: false, agents: [], workspaces: seedWorkspaces(), runs: [], recent: [], groups: [],
  runsRev: 0, groupsRev: 0, now: Date.now(), fold: { spaces: {}, groups: {} },
});

// 派生用的原始数据（不经 $state 代理：每秒一推，逐字段过代理没有意义）
const raw = { workspaces: seedWorkspaces(), runs: [], recent: [], groups: [], wsInfo: new Map() };
const recency = Object.fromEntries(cached.map((x) => [x.key, Number(x.at) || 0]));   // 工作空间键 → 最近有动静的时刻

// 界面上要出现的那几句（中性术语，见方案第 6 节与第 10 节第 6 条）
const WORDS = {
  think: () => t('思考中'),
  plan: () => t('计划'),
  write: () => t('生成回复'),
  bgTasks: (n) => t('{n} 项后台任务', { n }),
  bgRunning: () => t('后台运行中'),
  bgAnswered: () => t('已回答，后台运行中'),
  bgStalled: () => t('后台长时间无进展'),
  bgReports: (n) => t('后台运行中 · 待回报 {n} 项', { n }),
  stalledReports: (n) => t('后台停滞 · 待回报 {n} 项', { n }),
  reports: (n) => t('等待 {n} 项回报', { n }),
  more: (n) => tc('collab', '等 {n} 项', { n }),
  paused: () => t('已暂停'),
  offline: () => t('等待网络恢复'),
  temp: () => t('临时对话'),
  relayed: () => t('来自其他会话的消息'),
  tr: (s) => tr(s),
};

let view = $state.raw(deriveView({ workspaces: raw.workspaces, now: Date.now(), recency, words: WORDS }));
/** 当前视图（形状见 viewCore.js 文件头）。不可变快照：折叠用 toggleSpace / toggleGroup，别往里写。 */
export function collabView() { return view; }
/** 这套功能对当前身份开着（服务端有接口、没被 401 / 403 / 404 挡回来）。通览挂不挂、设置里出不出这一节都看它。 */
export function collabOn() { return hub.v >= MIN_COLLAB_V; }
/**
 * 服务端明确说过这个身份没有这套功能（hello 不带够版本号，或总览回 401 / 403 / 404）。和 collabOn() 为假不同：
 * 冷启动时总线还没连上、hello 还没到，collabOn() 也是假的——页内的数据层那时照会话列表自带的组信息先排块（pages.svelte.js）。
 */
export function collabDenied() { return gone || oldServer; }
/** 派生视图时界面上要出现的那几句（走 i18n）：页内的数据层在总线数据还没到时自己派生，用同一份。 */
export function collabWords() { return WORDS; }

let inited = false;
let gone = false;            // 接口回过 401 / 403 / 404：这个身份没有这套功能，不再去问
let oldServer = false;       // 这一段的 hello 说没有这套接口（collabV < 3）
let frozen = false;          // 调试口冻结：真事件与重拉都不进来，只认注入的
let quiet = true;            // 这一段的头一份只落定、不发动效（首份、重连后的第一份）
let epoch = 0;               // 段号：每次 hello、换身份、关掉都加一
let synced = false;          // 这一段里拿到过总览
let degraded = false;        // 这一段的总览连败、快速重试用尽：改拿推送自带的数据画
let gotRuns = false;         // 这一段里收到过在跑表的推送
let fails = 0;               // 这一段里总览连着失败的次数
let nextTryAt = 0;           // 连败之后最早什么时候再试（推送来了才试）
let held = new Map();        // 「新行等一等」：ref → 放行时刻
let holdTimer = 0, wakeTimer = 0, clockTimer = 0;
let groupsAt = 0;            // 最近一次从推送拿到工作组的时刻（总览回来得比它晚才用总览里的那份）
let early = false;           // 总览还没来、已经先拿缓存的组表画了（之后推送来了也照样派生，都只落定）
const asked = new Set();     // 已经为它重拉过总览的工作空间键
// 本机标过已读、服务端还没在推送里确认的：ref → { at /* 结局时刻 */, ok /* 请求已成功，等推送确认 */, tries /* 连着失败几次 */, dead /* 服务端明确不收 */ }
const localSeen = new Map();
const sending = new Set();   // 已读请求正在路上的 ref

const arr = (v) => (Array.isArray(v) ? v : []);
const homeShown = () => ui.screen === 'home' && !ui.settingsOpen && (typeof document === 'undefined' || !document.hidden);

// —— 动效事件 ——
const fxFns = new Set();
/**
 * 订阅动效事件：fn(fx)，一次一个。fx = { type: 'spawn', sid, from: 'dock:<agent>' | 'row:<sid>', delay }
 * | { type: 'report', from, to } | { type: 'knock', sid }（见 viewCore.diffFx）。只在主页可见时发，DOM 更新之后才到。回注销函数。
 */
export function onCollabFx(fn) { fxFns.add(fn); return () => fxFns.delete(fn); }
function emitFx(list) {
  tick().then(() => {
    if (!homeShown()) return;
    for (const fx of list) for (const fn of [...fxFns]) { try { fn(fx); } catch (e) { console.error('[collab] fx', e); } }
  });
}

// 本机刚标过已读的结局：服务端确认之前先按已读画（否则中间到的一份推送会把这一行又画回未读）
function overlaySeen(list) {
  if (!localSeen.size) return list;
  const live = new Set();
  let out = list;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const e = r && localSeen.get(r.ref);
    if (!e) continue;
    if (!r.unread || e.at < r.at) continue;                      // 服务端已确认，或之后又出了新结局
    live.add(r.ref);
    if (out === list) out = list.slice();
    out[i] = { ...r, unread: false };
  }
  for (const ref of [...localSeen.keys()]) if (!live.has(ref)) localSeen.delete(ref);
  return out;
}

// —— 给页内的数据层（lib/collab/pages.svelte.js、calls.svelte.js：四个分页里的工作组与调用台账）留的两个口子 ——
// 视图每重算一次（derive 末尾）、整块关掉时（turnOff）各通知一次登记的回调：fn(input, { silent, allRev })。
//   input   这一次交给 deriveView 的入参（原始数据，不经代理）；整块关掉时是 null
//   silent  这一下不该发动效（首份快照、重连后的第一份、折叠、整块关掉）
//   allRev  服务端给的「全部未归档的工作组」的版本号（总览的 groupsAllRev、collab.groups 事件的 allRev）：不活动的组被归档 / 改了目标
//           这类变化，活动的那份组表不变、只有它变。这一段连接里服务端没给过就是 null（老服务端）
// 页内那一份接着同样的数据另派生一份自己的视图，所以换身份、老服务端都跟着这里走，它不另听一遍；
// 调试口冻结时它也不该再碰真的总线与接口，问 collabFrozen()。
const deriveFns = new Set();
let lastInput = null;
let groupsAllRev = null;
/** 登记上面说的回调，回注销函数。登记时已经算过视图就立刻补一次（silent）。 */
export function onCollabDerive(fn) {
  deriveFns.add(fn);
  if (lastInput) { try { fn(lastInput, { silent: true, allRev: groupsAllRev }); } catch (e) { console.error('[collab] derive hook', e); } }
  return () => deriveFns.delete(fn);
}
function tellDerive(input, silent) {
  lastInput = input;
  for (const fn of [...deriveFns]) { try { fn(input, { silent, allRev: groupsAllRev }); } catch (e) { console.error('[collab] derive hook', e); } }
}
// 本机刚对一个组做了整组操作、接口回了它此刻的样子：不等推送先换上，点过的那一处马上就是新状态。
// 活动的组在这里换；不活动的在页内数据层的完整列表里，经登记的回调换
const groupFns = new Set();
export function onGroupNoted(fn) { groupFns.add(fn); return () => groupFns.delete(fn); }
/** g = 接口回的组视图。ws 用手上那份的：推送里的 ws 归到了最具体的工作空间，接口回的没有。 */
export function noteGroup(g) {
  if (!g || !g.id) return;
  if (raw.groups.some((x) => x && x.id === g.id)) {
    raw.groups = raw.groups.map((x) => (x && x.id === g.id ? { ...g, ws: x.ws } : x));
    hub.groups = raw.groups;
    derive({ silent: true });
  }
  for (const fn of [...groupFns]) { try { fn(g); } catch (e) { console.error('[collab] group hook', e); } }
}
/** 调试口冻结着（真事件与重拉都不进来，只认注入的）。页内的数据层据此不听真的总线、不取真的接口。 */
export function collabFrozen() { return frozen; }

/** 重算视图。silent = 这一下不发动效。 */
function derive({ silent = false } = {}) {
  const now = Date.now();
  const prev = view;
  const input = {
    workspaces: raw.workspaces, runs: raw.runs, recent: overlaySeen(raw.recent), groups: raw.groups, wsInfo: raw.wsInfo,
    now, fold: hub.fold, held: new Set(held.keys()), words: WORDS, recency,
  };
  const next = deriveView(input, prev);
  view = next;
  clearTimeout(wakeTimer);
  // 到点要再派生一次。已经过了点的不再挂定时器（这一次已经按此刻派生过了）：派生出了停在过去的 wakeAt 也不会变成空转
  wakeTimer = next.wakeAt > now ? setTimeout(() => derive(), Math.max(16, next.wakeAt - Date.now())) : 0;
  for (const sp of next.spaces) if (sp.live) recency[sp.id] = now;
  // 不认识的工作空间键：先按 cwd 的末段起了名，同时重拉一次总览（每个键只拉一次）。
  // 先画缓存的那一小段不算（这一段的总览本来就在路上，等它回来再认）
  if (hub.ready || degraded) for (const key of next.unknownWs) if (!asked.has(key)) { asked.add(key); refreshOverview('ws'); }
  syncClock();
  queueWatched();
  if (!silent && !quiet && fxFns.size && homeShown()) {
    const fx = diffFx(prev, next);
    if (fx.length) emitFx(fx);
  }
  tellDerive(input, silent || quiet);
}

function armHold() {
  clearTimeout(holdTimer); holdTimer = 0;
  if (!held.size) return;
  const at = Math.min(...held.values());
  holdTimer = setTimeout(() => {
    held = holdNewRefs(held, { runs: raw.runs, groups: raw.groups, workspaces: raw.workspaces, prev: view, now: Date.now() });
    armHold();
    derive();
  }, Math.max(1, at - Date.now()));
}

// later = 这一下是在 $effect 里调的：对表放到下一个任务里，不在 effect 的求值里写状态
function syncClock(later = false) {
  const want = homeShown() && view.count > 0;
  if (want && !clockTimer) {
    clockTimer = setInterval(() => { hub.now = Date.now(); }, CLOCK_MS);
    // 起步先对一次：表停着的时候（没有行、或主页不在眼前）hub.now 是旧的，空闲很久后冒出来的行会先显示成「刚刚」，最多要等一格才对
    if (later) setTimeout(() => { if (clockTimer) hub.now = Date.now(); }, 0);
    else hub.now = Date.now();
  } else if (!want && clockTimer) { clearInterval(clockTimer); clockTimer = 0; }
}

// 新的一段：上一段的总览请求、重试、连败计数都不带过来
function newEpoch() {
  epoch++;
  synced = false; degraded = false; gotRuns = false; fails = 0; nextTryAt = 0;
  quiet = true;
  groupsAllRev = null;         // 服务器可能重启过、也可能换了一台：这一段从头认
}

function turnOff() {
  hub.v = 0; hub.ready = false; hub.agents = []; hub.workspaces = []; hub.runs = []; hub.recent = []; hub.groups = [];
  hub.runsRev = 0; hub.groupsRev = 0;
  raw.workspaces = []; raw.runs = []; raw.recent = []; raw.groups = []; raw.wsInfo.clear();
  cachedG = null; early = false;
  held.clear(); armHold(); asked.clear(); localSeen.clear(); pending.clear(); sending.clear();
  clearTimeout(homeTimer); clearTimeout(fallbackTimer); homeTimer = 0; fallbackTimer = 0;
  newEpoch();
  view = EMPTY_VIEW;
  clearTimeout(wakeTimer); wakeTimer = 0;
  syncClock();
  tellDerive(null, true);
}

// —— 总览 ——
function applyOverview(r, startedAt) {
  hub.agents = arr(r && r.agents);
  raw.workspaces = arr(r && r.workspaces).filter((w) => w && w.key);
  hub.workspaces = raw.workspaces;
  const rev = Number(r && r.rev) || 0;
  // 请求在路上时到过更新的推送：在跑表用推送的那份
  if (rev >= hub.runsRev) { hub.runsRev = rev; raw.runs = arr(r.runs); raw.recent = arr(r.recent); hub.runs = raw.runs; hub.recent = raw.recent; }
  if (groupsAt <= startedAt) { raw.groups = arr(r && r.groups); hub.groups = raw.groups; }
  // 请求在路上时到过组表的推送：版本号用推送带的那个（它更新）
  if (r && typeof r.groupsAllRev === 'number' && (groupsAt <= startedAt || groupsAllRev === null)) groupsAllRev = r.groupsAllRev;
  raw.wsInfo.clear();
  held.clear(); armHold();
  hub.ready = true;
  early = false; cachedG = null;
  hub.now = Date.now();
  const silent = quiet;
  quiet = false;
  derive({ silent });
  // 首帧用：只记协作空间的名字与「最近有动静的时刻」
  try {
    remember(LK, raw.workspaces.filter((w) => w.collab).map((w) => ({
      key: w.key, name: w.name, path: w.path, at: recency[w.key] || 0,
      agents: Array.isArray(w.collab.agents) ? w.collab.agents : null, projects: slimProjects(w.projects),
    })).slice(0, 40));
  } catch {}
  saveGroups();
}
// 记下这一份组表（首帧先画组块用）。总览、组表推送到了才记；调试口冻结时不记（注入的假数据）
function saveGroups() {
  if (frozen) return;
  try { remember(LK_G, { at: Date.now(), agents: hub.agents, groups: stillGroups(raw.groups) }); } catch {}
}
// 新数据（组表推送）到了：缓存那份不再用
function realGroups() { cachedG = null; saveGroups(); }

// hello 到了、这一段的总览还没来：有缓存的组表就先拿它画（只落定、不发动效，也不起「新行等一等」）
function showCache() {
  if (hub.ready || degraded) return;
  if (!early) {
    if (!cachedG) return;
    raw.groups = cachedG.groups; hub.groups = raw.groups;
    if (!hub.agents.length) hub.agents = cachedG.agents;
    early = true;
  }
  derive({ silent: true });
}

// 推送到了：能画就画。拿到过总览的照常；这一段的总览一直没来（连败）就拿推送自带的先画——其中头一份只落定、不发动效
function paint() {
  if (degraded && quiet) {
    held.clear(); armHold();           // 首份一次落定，不走「新行等一等」（否则扣着的那几行稍后放出来时会各演一次飞滴）
    derive({ silent: true });
    if (gotRuns) quiet = false;
    return;
  }
  if (hub.ready || degraded) derive();
  else if (early) derive({ silent: true });
}

// 这一段的一次总览失败了（不是 401 / 403 / 404）
function overviewFailed(my) {
  fails++;
  if (synced) return;                  // 这一段已经有过一份：这次没拿到就算了，等下一个触发（hello / collab.space / 不认识的键……）
  // 头一份没拿到（网络抖了一下）：隔几秒再试，最多三次
  if (fails <= QUICK_RETRIES) { setTimeout(() => { if (my === epoch && !synced) refreshOverview('retry'); }, QUICK_RETRY_MS); return; }
  // 还是不行：不干等，推送自带的先画；之后推送来了再试（recover）
  degraded = true;
  nextTryAt = Date.now() + BACKOFF_MS[Math.min(fails - QUICK_RETRIES - 1, BACKOFF_MS.length - 1)];
  paint();
}
// 推送还在来说明连接是通的：这一段的总览还没拿到、离上一次失败也够久了，就再试一次。不起定时器，没有推送就不试——不成轮询
function recover() {
  if (synced || !degraded || inflight || gapWait || Date.now() < nextTryAt) return;
  refreshOverview('recover');
}

let inflight = null, gapWait = null, lastDone = 0, again = '';
/** 拉一次总览。去重：在路上的不重复发；两次之间至少隔 1 秒。回 Promise<拿到没有>。 */
export function refreshOverview(why = '') {
  if (!hub.v || gone || frozen) return Promise.resolve(false);
  if (inflight) { again = why || 'again'; return inflight; }
  const wait = lastDone + OVERVIEW_GAP_MS - Date.now();
  if (wait > 0) {
    gapWait ||= new Promise((res) => setTimeout(() => { gapWait = null; res(refreshOverview(why)); }, wait));
    return gapWait;
  }
  const startedAt = Date.now();
  const my = epoch;
  inflight = getOverview().then((r) => {
    // 发起之后换了一段（重连了、换了人）：这份答复是上一段的，不落进来，也不由它放开动效；排着的那一次（again）会按新的一段重拉
    if (my !== epoch) return false;
    synced = true; degraded = false; fails = 0; nextTryAt = 0;
    if (hub.v && !frozen) applyOverview(r, startedAt);
    return true;
  }, (e) => {
    if (my !== epoch) return false;
    if (isGone(e)) { gone = true; turnOff(); forgetCache(); }
    else if (hub.v) overviewFailed(my);
    return false;
  }).finally(() => {
    inflight = null;
    if (my === epoch) lastDone = Date.now();    // 不作数的那一份不占「两次之间至少隔 1 秒」
    if (again) { const w = again; again = ''; refreshOverview(w); }
  });
  return inflight;
}

// —— 总线 ——
function onHello(ev) {
  const v = Number(ev.collabV) || 0;
  if (v < MIN_COLLAB_V) {
    // 老服务端：整块功能不出现（连冷启动先画的名字也收掉）
    oldServer = true;
    if (hub.v || view !== EMPTY_VIEW) turnOff();
    forgetCache();
    return;
  }
  gone = false; oldServer = false;
  hub.v = v;
  // 每次连上都是新的一段：版本号从头比（服务器可能重启过、也可能换了一台），第一份总览只落定不发动效；
  // 上一段没拿到总览的连败计数不带过来
  newEpoch();
  hub.runsRev = 0; hub.groupsRev = 0; groupsAt = 0;
  asked.clear();
  refreshOverview('hello');
  // 先画缓存放到微任务里：同一个 hello 的其余订阅者（页内的数据层要在它之后才认「这一段的头一份数据」）先跑完
  const my = epoch;
  queueMicrotask(() => { if (my === epoch && !frozen) showCache(); });
  // 上一段里标过、服务端还没确认的已读（当时没发出去）：连上了，重新排队
  if (requeueSeen()) armSeen();
}

function onRuns(ev) {
  if (!hub.v) return;
  const rev = Number(ev.rev) || 0;
  if (rev && rev < hub.runsRev) return;
  if (rev) hub.runsRev = rev;
  gotRuns = true;
  raw.runs = arr(ev.runs); raw.recent = arr(ev.recent);
  hub.runs = raw.runs; hub.recent = raw.recent;
  for (const w of arr(ev.wsInfo)) if (w && w.key) raw.wsInfo.set(w.key, w);
  if (Array.isArray(ev.groups)) {
    // 服务端同一拍带上了工作组（和 collab.groups 同一套版本号）：整份换，不用等
    const grev = Number(ev.groupsRev) || 0;
    if (!grev || grev >= hub.groupsRev) { if (grev) hub.groupsRev = grev; raw.groups = ev.groups; hub.groups = raw.groups; groupsAt = Date.now(); realGroups(); }
    held.clear();
  } else if (hub.ready || (degraded && !quiet)) {
    held = holdNewRefs(held, { runs: raw.runs, groups: raw.groups, workspaces: raw.workspaces, prev: view, now: Date.now() });
  }
  armHold();
  paint();
  recover();
}

function onGroups(ev) {
  if (!hub.v) return;
  const rev = Number(ev.rev) || 0;
  if (rev && rev < hub.groupsRev) return;
  if (rev) hub.groupsRev = rev;
  raw.groups = arr(ev.groups); hub.groups = raw.groups; groupsAt = Date.now();
  realGroups();
  if (typeof ev.allRev === 'number') groupsAllRev = ev.allRev;
  held.clear(); armHold();   // 工作组那份到了：扣着的新行该归组的归组，不归的当散会话
  paint();
  recover();
}

function onBus(ev) {
  if (!ev || !ev.type || frozen) return;
  switch (ev.type) {
    case 'hello': onHello(ev); break;
    case 'collab.runs': onRuns(ev); break;
    case 'collab.groups': onGroups(ev); break;
    case 'collab.space':
    case 'collab.agents': refreshOverview(ev.type); break;
    default: break;
  }
}

// —— 已读 ——
const pending = new Map();   // 排着要标的：ref → 结局时刻
let homeTimer = 0, fallbackTimer = 0;
let atHome = false;

// 排着的什么时候发：回到主页约 260ms 后；一直没回主页就 10 秒后
function armSeen() {
  if (!pending.size) return;
  if (!fallbackTimer) fallbackTimer = setTimeout(flushSeen, SEEN_FALLBACK_MS);
  if (atHome && !homeTimer) homeTimer = setTimeout(flushSeen, SEEN_HOME_MS);
}
function queueSeen(items) {
  let added = false;
  for (const it of items) {
    if (!it || !it.ref || !(it.at > 0)) continue;
    const e = localSeen.get(it.ref);
    if ((e && e.at >= it.at) || pending.get(it.ref) >= it.at) continue;
    pending.set(it.ref, it.at);
    added = true;
  }
  if (added) armSeen();
}
function flushSeen() {
  clearTimeout(homeTimer); clearTimeout(fallbackTimer); homeTimer = 0; fallbackTimer = 0;
  if (!pending.size) return;
  const items = [];
  for (const [ref, at] of pending) {
    // 排着的这段时间里服务端已经确认了（别的设备看过了，或上一次其实发到了、只是答复没回来）：不用再发
    const r = raw.recent.find((x) => x && x.ref === ref);
    if (r && !r.unread && Number(r.at) <= at) continue;
    items.push({ ref, at });
  }
  pending.clear();
  if (items.length) submitSeen(items, false);
}
// 本机标过、服务端还没确认、眼下也没在发的：重新排队，各自重新给一轮机会（回主页、重连时调）。回排进去几条
function requeueSeen() {
  let n = 0;
  for (const [ref, e] of localSeen) {
    if (e.ok || e.dead || pending.has(ref) || sending.has(ref)) continue;
    e.tries = 0;
    pending.set(ref, e.at);
    n++;
  }
  return n;
}

// fresh = 用户亲手标的（重新给一轮机会）；队列里到点发的不重置各自的失败次数
function submitSeen(items, fresh) {
  const list = [];
  for (const it of arr(items)) {
    const ref = typeof it === 'string' ? it : it && it.ref;
    if (!ref) continue;
    const at = Number(it && it.at) || Number((raw.recent.find((r) => r && r.ref === ref) || {}).at) || Date.now();
    const cur = localSeen.get(ref);
    const e = cur && cur.at >= at ? cur : { at, ok: false, tries: 0, dead: false };
    if (fresh) { e.tries = 0; e.dead = false; }
    e.ok = false;
    localSeen.set(ref, e);
    pending.delete(ref);
    list.push({ ref, at: e.at });
  }
  if (!list.length || !hub.v) return Promise.resolve(false);
  for (const it of list) sending.add(it.ref);
  derive();
  return postSeen(list).then(() => {
    for (const it of list) {
      sending.delete(it.ref);
      const e = localSeen.get(it.ref);
      if (e && e.at === it.at) { e.ok = true; e.tries = 0; }
    }
    return true;
  }, (err) => {
    // 没发出去：本机照旧按已读画（不让这一行闪回来）；每条各记各的失败次数，没到上限的排回去、10 秒后再发，
    // 到了上限的先放着（留在 localSeen 里），等回主页或重连时由 requeueSeen 重新排队——不丢，也不因为别的条目失败过而少试
    const dead = isGone(err);
    let back = false;
    for (const it of list) {
      sending.delete(it.ref);
      const e = localSeen.get(it.ref);
      if (!e || e.at !== it.at) continue;       // 这期间服务端已经确认，或同一会话又出了新结局
      if (dead) { e.dead = true; continue; }    // 服务端明确不收（没有这套接口 / 没权限）：不再发
      e.tries++;
      if (e.tries <= SEEN_RETRIES) { pending.set(it.ref, it.at); back = true; }
    }
    if (back && !fallbackTimer) fallbackTimer = setTimeout(flushSeen, SEEN_FALLBACK_MS);
    return false;
  });
}

/**
 * 标已读：items = [{ ref, at }]（at = 那条结局的时刻；缺省取眼下这条结局的）。先本地把未读置假（这一行立刻变样 / 离开），
 * 再 POST /api/collab/seen；服务端随后重推在跑表，别的设备同步。回 Promise<这一次发成没成>。
 * 没发出去的不丢：隔 10 秒再发，连着几次不行就等回主页或重连时再发，直到服务端确认或那条结局过期。
 */
export function markSeen(items) { return submitSeen(items, true); }

/**
 * 某条会话被打开 / 正在看：把它眼下的未读结局排进「回主页后标已读」的队列（规划者连同组里的成员）。
 * sid = 视图里那一行的键；也认 ref（'<agent>:<会话 id>'）。回主页约 260ms 后发；10 秒内没回主页也发。
 */
export function noteViewed(sid) {
  const row = view.sess[sid] || findRow(view, { ref: sid });
  if (row) queueSeen(seenRefsFor(view, row.id));
}
// 通知那边来的「这条会话被看到了」：给了是哪一家就只认那一家的行（各家的会话 id 不是一个命名空间）。
// 没给（老的调用方、认不出是哪一家）：四家里只有一家有这个 id 才算；两家撞了 id 就不猜，宁可晚一点由别的路径标，也不把别家的标成已读
function noteSessionViewed(sessionId, agent = '') {
  if (!sessionId || !view.count) return;
  const rows = Object.values(view.sess).filter((s) => s.sessionId === sessionId && s.unreadAt && (!agent || s.agent === agent));
  if (!agent && new Set(rows.map((s) => s.agent)).size > 1) return;
  for (const s of rows) queueSeen(seenRefsFor(view, s.id));
}
// 用户正看着的会话出了结局（人就在那一页上）：等于已经看过
function queueWatched() {
  if (!view.count) return;
  for (const s of Object.values(view.sess)) {
    if (!s.unreadAt || !s.sessionId) continue;
    let on = false;
    try { on = watching(s.sessionId, s.st === 'err' ? 'error' : 'done', s.agent || 'claude'); } catch {}
    if (on) queueSeen(seenRefsFor(view, s.id));
  }
}

// —— 正在打开的那一行 ——
// 点了一行、还没进到分页的那一小段：首次点 Antigravity / Codex 的行要先把它的数据层分块取下来，可能要一两秒，这期间转场还没起步。
let openingRow = $state.raw(null);
/**
 * 哪一行正在打开：{ agent, sessionId, sid } | null（sid = 通览里那一行的键；不是从通览的行打开的为 ''）。
 * 响应式：放进 $derived / 模板里会跟着变。界面据此给那一行反馈；这期间再打开别的会话，新的顶替旧的（这里给的是最新的那一次）。
 */
export function opening() { return openingRow; }
/** lib/collab/open.js 用：开始打开时置上，转场起步、失败或被挡回时清掉（传 null）。 */
export function setOpening(v) {
  openingRow = v ? { agent: String(v.agent || ''), sessionId: String(v.sessionId || ''), sid: String(v.sid || '') } : null;
}

// —— 折叠 ——
export function toggleSpace(key) {
  if (!key) return;
  if (hub.fold.spaces[key] === false) delete hub.fold.spaces[key]; else hub.fold.spaces[key] = false;
  derive({ silent: true });
}
export function toggleGroup(id) {
  if (!id) return;
  if (hub.fold.groups[id] === false) delete hub.fold.groups[id]; else hub.fold.groups[id] = false;
  derive({ silent: true });
}

// —— 查 ——
const normDir = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
/**
 * 这个目录在不在协作空间里：在就回那一条工作空间（总览里的原样，带 collab），不在回 null。
 * 按路径判（同一个目录或它的子目录，取最具体的）；worktree 归主仓库那种只有服务端认得出，
 * 要准就问 GET /api/collab/memory?ws=（回 on / reason）。
 */
export function spaceOfDir(dir) {
  const d = normDir(dir);
  if (!d) return null;
  let best = null, len = -1;
  for (const w of hub.workspaces) {
    if (!w || !w.collab) continue;
    for (const p of [normDir(w.path), normDir(w.key)]) {
      if (p && (d === p || d.startsWith(p + '/')) && p.length > len) { best = w; len = p.length; }
    }
  }
  return best;
}
/** 按工作空间键取总览里的那一条（新建目标表单、菜单要它的 path / collab）。 */
export function spaceByKey(key) { return hub.workspaces.find((w) => w && w.key === key) || null; }

// —— 起 ——
/** App 登录后的 effect 里调一次（自带守卫）。订阅总线、听「会话被看到了」、盯主页在不在眼前。 */
export function initCollab() {
  if (inited || typeof window === 'undefined') return;
  inited = true;
  // 关掉总线的微任务补播：下面已经同步补认过，再补播一次会让 onHello 跑两遍、多拉一次总览
  busOn(onBus, { replay: false });
  // 订阅晚于 hello（冷启动时页面先被别的入口带走、这里后起）：这一段连接的 hello 已经错过，向总线补认一次。
  // 调用方是 App 的 $effect：补认里先写 hub.v、又在拉总览时读它，不 untrack 的话那个 effect 会认为自己失效、清理后重跑一遍
  try { const h = busHello(); if (h && h.type === 'hello') untrack(() => onBus(h)); } catch {}
  onSessionSeen((sid, agent) => noteSessionViewed(sid, agent));
  let who = null;
  $effect.root(() => {
    // 主页回到眼前：约 260ms 后把排着的已读发出去；表只在主页可见时走。这里只起 / 撤定时器，不写状态
    $effect(() => {
      const home = ui.screen === 'home' && !ui.morphing;
      void ui.settingsOpen;
      untrack(() => {
        // 回到主页：本机标过、服务端还没确认的已读（之前几次都没发出去的）重新排队
        if (home && !atHome) requeueSeen();
        atHome = home;
        clearTimeout(homeTimer); homeTimer = 0;
        if (home && pending.size) homeTimer = setTimeout(flushSeen, SEEN_HOME_MS);
        syncClock(true);
      });
    });
    // 换了人（退出登录、切账号）：上一个人的在跑表不能留在主页上。总线这时不一定重连（没有新的 hello），
    // 所以还登录着就直接按新身份重拉一次；重连了的话 hello 会再拉一遍，无妨
    $effect(() => {
      const kind = String(me.kind || ''), id = kind + ':' + String(me.user || '');
      untrack(() => {
        if (who !== null && who !== id) queueMicrotask(() => {
          const v = hub.v;
          turnOff();
          gone = false;
          if (v && kind && kind !== 'none') { hub.v = v; refreshOverview('identity'); }
        });
        who = id;
      });
    });
  });
  // 这一段的总览还没拿到（快速重试用尽后只靠推送触发再试）：页面回到前台、网络恢复时直接再试一次
  const retryUnsynced = (why) => { if (hub.v && !synced && !gone && !frozen && !inflight) refreshOverview(why); };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && homeShown() && view.count) hub.now = Date.now();
    syncClock();
    if (!document.hidden) retryUnsynced('visible');
  });
  if (typeof window.addEventListener === 'function') window.addEventListener('online', () => retryUnsynced('online'));
  // 调试口（localStorage['bridge-collab-debug']='1' 才装到 window 上）：端到端里注入不好造的状态
  installCollabDebug(collabDebugApi());
}

/**
 * 调试口的本体（说明见 debug.js）：不经总线与接口，直接往 store 里喂。回放台的页面可以直接拿它用，不必开 localStorage 开关。
 *   feed(ev) 当作总线事件；load(overview) 整份换成一份总览；freeze(on) 冻结（真事件与重拉都不进来，只认 feed / load）。
 */
export function collabDebugApi() {
  return {
    hub,
    view: () => view,
    feed: (ev) => { const was = frozen; frozen = false; try { onBus(ev); } finally { frozen = was; } },
    load: (o) => { hub.v = Math.max(hub.v, MIN_COLLAB_V); gone = false; hub.runsRev = 0; hub.groupsRev = 0; groupsAt = 0; synced = true; degraded = false; applyOverview(o || {}, Date.now()); },
    freeze: (v = true) => { frozen = !!v; },
    onFx: onCollabFx,
    markSeen, noteViewed, refresh: () => refreshOverview('debug'),
  };
}
