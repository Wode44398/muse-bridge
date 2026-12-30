// 工作组的总线推送（协作第 4 期，设计文档 8.3）：{ type: 'collab.groups', rev, groups }，groups 同总览里的那份
//（overviewGroups：active 且没归档的、ws 补好）。照 presence.mjs 的写法：
//   busTap 旁听 collab.call / family / 轮的开收工 / notice / collab.runs（在跑表与「看过」变了）→ 标脏 → 300ms 去抖 → 签名变了才推；
//   组记录写盘也标脏。没人订阅这个账号的总线就什么都不做。按账号要的 ctx 用 derive.rememberGroupsCtx 记下的那份
//  （组模块的任何入口被调时都会记；G3 在总览接口、总线连上时也可以直接调 rememberGroupsCtx）。
// 纪律：这里出错只记日志，绝不抛。
//
// 全量的号 allRev（前端第二批 S1，落地方案 2.6）：推送里的 groups 只有 active 的，一个组不活动之后（全部回报、也看过了）就不在里面，
// 它再被归档、改目标、成员的回报状态变了，active 那份的签名不变、原来不会推。所以另记一份「全部未归档的组」的签名（allSigOf），
// 变了就 allRev +1 并推一次 { type: 'collab.groups', rev, groups, allRev }——rev 与 groups 照旧（active 那份没变就还是上一次的号、
// 同一份表：老前端按 rev 整份换表，换成同一份，界面不动），前端看到 allRev 变了去重取 GET /api/collab/groups。
// 总览里同一个号叫 groupsAllRev（service.collabOverview 经 groupsAllRev() 取）。两个号各走各的，互不影响；不升 collabV，前端按字段在不在判断。
// 随 collab.runs 带的那份组表不带 allRev：collab.runs 自己在旁听表里，它后面跟着的那次重算看到全量签名变了会照常推。
//
// 全量的号只拿完整的组表算（S5）：总览那边的表是同步推的（读盘回落的目录现算），总是全的；这里的表不读盘，一个组的目录拿不到
// 调用里记的 ws、又从没算过时，它这一次不在表里（derive.mjs 文件头「读盘」；重启后头一回、调用台账过了 30 天的老组会这样）。
// 拿这份缺着组的表去定签名，随后总览或下一次重算拿全的表一比就「变了」，allRev 白加一次、前端白取一遍。所以表还缺着
//（derive.groupsIncomplete）的那一次不碰 allSig / allRev，隔 GROUPS_SETTLE_MS 再看——那时旁路补算早做完了，两边用的是同一种表、
// 同一个签名函数（allSigOf）。active 那份照旧当场推；隔一会儿再看的那一次顺带把补算完才成组的 active 组推出去（原来要等下一个总线事件）。

import { busTap, busPublish, busSubscribers } from '../../runtime/bus.mjs';
import { snapshot, setRunsGroupsProvider } from '../presence.mjs';
import { pathRoots } from '../workspaces.mjs';
import { onGroupsChange } from './store.mjs';
import { readSpaces } from '../spaces.mjs';
import { overviewGroups, listGroups, groupsCtxOf, invalidateGroups, groupsIncomplete } from './derive.mjs';

export const GROUPS_DEBOUNCE_MS = 300;
// 隔这么久再看一眼（recheckLater）：全量签名落定 / 变了而有规划者标题还空着（noteAll），或这一份表还缺着组（flush）
export const GROUPS_SETTLE_MS = 1500;
let settleMs = GROUPS_SETTLE_MS;
/** 测试用：换掉补看的间隔（不给 = 复原）。 */
export function _setGroupsSettle(ms) { settleMs = Number.isFinite(ms) && ms >= 0 ? ms : GROUPS_SETTLE_MS; }
const hasSpaces = (ctx) => { try { return readSpaces(ctx).length > 0; } catch { return false; } };
export const GROUPS_WATCHED = new Set(['collab.call', 'family', 'run.start', 'run.end', 'agy.run', 'codex.run', 'dimensio.run', 'notice', 'collab.runs', 'collab.space', 'net_resume', 'session.background']);

const BOOT_REV = Date.now();
// key → { rev, sig, timer, allRev, allSig, allPub, settle }
//   rev / sig        active 那份的号与签名（collab.groups 的 rev、collab.runs 的 groupsRev）
//   allRev / allSig  全部未归档的组的号与签名（allSig 为 null = 还没看过）
//   allPub           总线上推过的 allRev：总览先看到变化（号已经加了）时，下一次重算凭「号和推过的不一样」补推
const states = new Map();
const stateOf = (key) => {
  let s = states.get(key);
  if (!s) { s = { rev: BOOT_REV, sig: '', timer: null, allRev: BOOT_REV, allSig: null, allPub: BOOT_REV, settle: null }; states.set(key, s); }
  return s;
};

/**
 * 全部未归档的组的签名（S1）。只取一个不活动的组在界面上画得出来的那几样：组的 id / 目标 / kind / 严格 / 规划者是谁，
 * 成员的 ref / 标题 / 回报没有 / 最近那次调用（号与状态）/ 会话还在不在。
 * 不取随时间走的（idleMs、lastAt、stale）和「此刻在不在跑」（live 的 working / idle、active、wake、counts.working）——那些归 active 那份的 rev 管，
 * 放进来的话每一轮开收工都要让前端把整张表重取一遍。按组 id 排：列表的先后（按最近动静）不算变化。归档的不算在内（归档 = 从签名里消失）。
 */
export function allSigOf(views) {
  const rows = [];
  for (const v of Array.isArray(views) ? views : []) {
    if (!v || !v.id || v.archived) continue;
    const members = (Array.isArray(v.members) ? v.members : []).map((m) => [
      m.ref, m.title || '', m.reported === true, m.callId || '', (m.call && m.call.state) || '', m.live === 'gone',
    ]);
    rows.push([v.id, v.goal || '', v.kind || '', v.strict === true, (v.planner && v.planner.ref) || '', members, v.paused === true]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify(rows);
}

// 隔 GROUPS_SETTLE_MS 再标一次脏（已经排着就不重复排）。没人订阅时到点什么都不做。
function recheckLater(key, st) {
  if (st.settle) return;
  st.settle = setTimeout(() => { st.settle = null; markGroupsDirty(key); }, settleMs);
  st.settle.unref?.();
}

// 看一次全量签名：头一次只落定、不加号（在这之前没有人拿到过这个号——总览与推送给出去的号都是看过之后的），之后变了才 allRev +1。
// views 要是完整的表（见文件头 S5）。
// 补看：Claude 的会话标题是旁路解析的（claude-driver titleFor：缓存里没有先回 ''，解析完不发总线事件），没写过目标的组拿规划者标题当目标，
// 重启后头一次算出来的目标是空的。所以签名落定 / 变了、而且有规划者标题还空着时，隔 GROUPS_SETTLE_MS 再标一次脏；
// 那一次没变化就不再排（不成轮询），变了照常推、再补看一次。
function noteAll(key, st, views) {
  const sig = allSigOf(views);
  let moved = false;
  if (st.allSig === null) { st.allSig = sig; moved = true; }
  else if (sig !== st.allSig) { st.allSig = sig; st.allRev++; moved = true; }
  if (moved && views.some((v) => v && !v.archived && v.planner && v.planner.ref && !v.planner.title)) recheckLater(key, st);
  return st.allRev;
}

/**
 * 这个身份此刻要推的组表（同总览）：{ groups, all, incomplete }。snap 不给就现取在跑表（presence.snapshot）。
 * all = 同一次推导出的全部未归档的组（算全量签名用；其中 active 的那几个就是 groups 里的同一批对象）；出错时 groups 为 []、all 为 null。
 * incomplete = 这一份不读盘推出来的表还缺着组（有组的目录在旁路补算、还没算完，见文件头 S5）：不能拿它定全量签名。
 */
export function groupsPayload(ctx, snap = null) {
  try {
    const s = snap || snapshot(ctx);
    let roots = null;
    try { roots = pathRoots(ctx); } catch {}
    const all = listGroups(ctx, { sync: false });
    const incomplete = groupsIncomplete(ctx);   // 紧跟在 listGroups 之后问：说的就是刚用的那份索引
    return { groups: overviewGroups(ctx, { runs: s.runs, recent: s.recent, workspaces: s.workspaces, roots, sync: false, all }), all, incomplete };
  } catch (e) { console.warn('[collab] 算工作组推送出错：', e?.message || e); return { groups: [], all: null, incomplete: false }; }
}

/**
 * 总览用（S1）：按这一刻全部未归档的组（views = listGroups 的结果）看一次全量签名，回当前的 allRev（总览里的 groupsAllRev）。
 * 这一下先看到了变化、总线上还没推过这个号：排一次重算，别的连接随后从 collab.groups 收到同一个号。出错回 0（前端当没有这个字段）。
 */
export function groupsAllRev(ctx, views) {
  try {
    if (!ctx || !ctx.key) return 0;
    const st = stateOf(ctx.key);
    noteAll(ctx.key, st, Array.isArray(views) ? views : []);
    if (st.allRev !== st.allPub) markGroupsDirty(ctx.key);
    return st.allRev;
  } catch (e) { console.warn('[collab] 算工作组的全量版本号出错：', e?.message || e); return 0; }
}

/**
 * S1（前端落地方案 2.4）：collab.runs 推送时随带的组表——用在跑表那一拍的同一份快照算。这个账号没有协作空间回 null（不带）。
 * 组表签名和上次推的（collab.groups 或上一次随带的）不一样就 rev +1，并记成「已推过」：随后的 collab.groups 签名相同就不再重推。
 * 返回 { rev, groups }，rev 与 collab.groups 的 rev 是同一套号（前端两路都按「旧号丢弃」）。
 */
export function groupsForRuns(ctx, snap) {
  if (!ctx || !ctx.key || !hasSpaces(ctx)) return null;
  const { groups } = groupsPayload(ctx, snap);
  const st = stateOf(ctx.key);
  const sig = JSON.stringify(groups);
  if (sig !== st.sig) { st.sig = sig; st.rev++; }
  return { rev: st.rev, groups };
}
setRunsGroupsProvider(groupsForRuns);

function flush(key) {
  const st = stateOf(key);
  st.timer = null;
  try {
    if (!busSubscribers(key)) return;
    const ctx = groupsCtxOf(key);
    if (!ctx) return;
    // 没有任何协作空间：组表一定是空的，不为它去算在跑表
    const { groups, all, incomplete } = hasSpaces(ctx) ? groupsPayload(ctx) : { groups: [], all: [], incomplete: false };
    const sig = JSON.stringify(groups);
    // 全量那个号只拿完整的表算（文件头 S5）：all 为 null（这一次没算出来）或表还缺着组时不动它；缺着的隔一会儿再看
    let allRev = st.allRev;
    if (all && !incomplete) allRev = noteAll(key, st, all);
    else if (incomplete) recheckLater(key, st);
    const same = sig === st.sig;
    if (same && allRev === st.allPub) return;
    // 两个号各管各的：active 那份没变就不动 rev（groups 还是上一次那份，照带——老前端收到 collab.groups 是整份换表，不带会被清空）
    if (!same) { st.sig = sig; st.rev++; }
    st.allPub = allRev;
    busPublish(key, { type: 'collab.groups', rev: st.rev, groups, allRev });
  } catch (e) { console.warn('[collab] 推工作组出错：', e?.message || e); }
}

/** 标脏：去抖 GROUPS_DEBOUNCE_MS 后重算、签名变了才推。没人订阅就不做（O(1)）。 */
export function markGroupsDirty(key) {
  try {
    if (!key || !busSubscribers(key)) return;
    const st = stateOf(key);
    if (st.timer) return;
    // 没有任何协作空间、上次推的也是空表（或还没推过）：直接跳过（空间刚关掉的那一下照常推一次空表）。
    // 全量那份同理：上次看到的也是空的、号也推过了才跳过（空间关掉前还有不活动的组时，要推一次新的 allRev）
    const ctx = groupsCtxOf(key);
    if (ctx && !hasSpaces(ctx) && (st.sig === '' || st.sig === '[]') && (st.allSig === null || st.allSig === '[]') && st.allRev === st.allPub) return;
    st.timer = setTimeout(() => flush(key), GROUPS_DEBOUNCE_MS);
    st.timer.unref?.();
  } catch {}
}

/** 组的东西变了（建组、写看板、改严格、接任…）：作废索引并标脏。 */
export function noteGroupsChanged(ctxOrKey) {
  const key = ctxOrKey && typeof ctxOrKey === 'object' ? ctxOrKey.key : ctxOrKey;
  if (!key) return;
  invalidateGroups(key);
  markGroupsDirty(key);
}

// Antigravity 改后台标记只发它自己的列表事件
busTap((key, obj) => { if (obj && (GROUPS_WATCHED.has(obj.type) || (obj.type === 'agy.sessions' && obj.why === 'background'))) markGroupsDirty(key); });
onGroupsChange((ctx) => { if (ctx && ctx.key) markGroupsDirty(ctx.key); });

export function _resetGroupsPush() {
  for (const s of states.values()) { clearTimeout(s.timer); clearTimeout(s.settle); }
  states.clear();
}
/** 测试用：立刻跑一次去抖后的那一步。 */
export const _flushGroups = flush;
