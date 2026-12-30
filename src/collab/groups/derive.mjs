// 工作组的推导（协作第 4 期，设计文档第 1.2 节）：组员不存，从父子链接（session-family 的 familySnapshot）、
// 调用台账（calls.mjs allCalls）和组记录（store.mjs）现推。
//
//   1. 建 parent → children 表；没有自己链接的父会话 = 顶层。
//   2. 候选锚点 = 组记录的 roots / planner ∪ 有子链接的顶层会话 ∪ 发过 kind:'open' 调用的顶层会话；记录认领过的不再自成一组。
//      被 open 出来的会话：开它的那个会话在某个组里 → 它是那个组的组员（BFS 时收进去）；否则它就是普通的顶层会话，照常能成组
//     （先推别的候选、再推这些，保证「开它的会话在组里」时它已经被收走）。
//   3. 锚点所在目录（它任一子链接那次调用记下的 ws，取不到再问内核 sessionDirOf）不在协作空间里（或那一家不参与）→ 不成组。
//   4. 组员 = 各锚点子树（BFS，防环，最多 200 个）∪ 组内会话 open 出来的会话。
//   5. id：有记录用记录的，没有 = idForPlanner(规划者)（groupIdFor 推出来的；撞上别的组记录就取备选）。
// 认领一律按 '<agent>:<sid>'（审查 A6）：别家拿同一个 id 冒名建的记录挤不掉真规划者。
//
// 按账号缓存一份索引：总线旁听 family / collab.call / collab.space、组记录写盘时标脏，另有 10 秒兜底；钩子与严格模式只查索引。
// 一个协作空间都没有的身份直接回空索引（不读父子表）。
// 读盘（审查 A7）：锚点目录取不到调用里记的 ws 时要问内核 dirOf（会读盘）。结果（含「找不到」）按会话长期记住，只在这个会话的
// 链接或调用变了（总线 family / collab.call 点到它）时作废。热路径（唤醒附摘要、组头、grp_ 寻址、删会话、严格判定）上遇到还没算过的，
// 先当它不在协作空间里、在旁路（unref 的 0 毫秒定时器，一次最多 50 个）补算，补算出有目录的再作废索引；
// 用户主动拉的（listGroups / groupById 缺省、写看板、接任）同步算。
// 内核依赖经 kernel 适配：G2 新加的 sessionDirOf / reparentChildren / setGroupHooks 还不存在时也能加载、能跑（命名空间导入 + 可选调用），
// 测试用 _setKernelForTest 注入假的。

import * as SF from '../../runtime/session-family.mjs';
import { busTap } from '../../runtime/bus.mjs';
import { allCalls } from '../calls.mjs';
import { spaceFor, collabPolicy, readSpaces } from '../spaces.mjs';
import { getDriver } from '../drivers.mjs';
import { samePath, wsKey } from '../paths.mjs';
import { needsOf } from '../need.mjs';
import { assignWorkspaces, pathRoots } from '../workspaces.mjs';
import { recordsRaw, recordById, storeRev, onGroupsChange, refOf, groupIdFor } from './store.mjs';
import { projectInfo, isProjectPlanner } from './project.mjs';

const MAX_MEMBERS = 200;
const INDEX_TTL_MS = 10_000;
const AUTO_ARCHIVE_MS = 7 * 24 * 60 * 60_000;
const STALE_MS = 24 * 60 * 60_000;
const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;

// —— 内核适配 ——
function dirFromCalls(ctx, sid) {
  try {
    const list = allCalls(ctx);
    for (let i = list.length - 1; i >= 0; i--) { const c = list[i]; if (c.from.sid === sid && c.ws) return c.ws; }
  } catch {}
  return '';
}
const kernelDefault = Object.freeze({
  snapshot: (ctx) => SF.familySnapshot(ctx),
  familyLink: (ctx, sid) => SF.familyLink(ctx, sid),
  dirOf: (ctx, agent, sid) => (typeof SF.sessionDirOf === 'function' ? SF.sessionDirOf(ctx, agent, sid) : dirFromCalls(ctx, sid)),
  reparentChildren: (...a) => (typeof SF.reparentChildren === 'function' ? SF.reparentChildren(...a) : undefined),
  hasReparent: () => typeof SF.reparentChildren === 'function',
  setGroupHooks: (h) => (typeof SF.setGroupHooks === 'function' ? (SF.setGroupHooks(h), true) : false),
  addLink: (...a) => SF.addLink(...a),
  inboxCount: (ctx, sid) => { try { return Number(SF.familySnapshot(ctx).inbox[sid]) || 0; } catch { return 0; } },
  // 回报已到、马上要唤醒它（内核 wake.mjs wakeDue）；老内核没有这个口 = 一律否
  wakeDue: (ctx, sid) => { try { return typeof SF.wakeDue === 'function' && SF.wakeDue(ctx, sid) === true; } catch { return false; } },
});
let kernel = { ...kernelDefault };
/** 组模块用的内核口（几个模块共用这一份，测试注入的假件对它们都生效）。 */
export const kernelOf = () => kernel;
/** 测试用：覆盖内核口的几项（null = 复原）。同时作废所有索引。 */
export function _setKernelForTest(over) { kernel = over ? { ...kernelDefault, ...over } : { ...kernelDefault }; indexes.clear(); dirMemo.clear(); deferred.clear(); }

// —— 锚点目录的读盘回落：按会话长期记住（审查 A7）——
// 一条 = { agent, dir, stale }。总线点到这个会话（链接或调用变了）时只标 stale、旧值留着先用，旁路重算完再替换，值变了才作废索引
//（复核：直接删掉会让紧接着那次热路径推导回到「先当不在空间里」，唤醒不附摘要、grp_ 解析不到）。
// 除此之外没有别的过期机制：会话的工作目录正常不会变；真变了而总线没点到它时，会一直用旧值，直到进程重启。
const dirMemo = new Map();     // ctx.key → Map(sid → { agent, dir, stale? })
const DIR_MEMO_MAX = 20_000;
const deferred = new Map();    // ctx.key → { ctx, todo: Map(sid → agent), timer }
const DEFER_BATCH = 50;
function memoGet(ctx, agent, sid) {
  const e = dirMemo.get(ctx.key)?.get(sid);
  return e && e.agent === agent ? e : null;
}
function memoSet(ctx, agent, sid, dir) {
  let m = dirMemo.get(ctx.key);
  if (!m) { m = new Map(); dirMemo.set(ctx.key, m); }
  m.delete(sid);
  m.set(sid, { agent, dir });
  while (m.size > DIR_MEMO_MAX) m.delete(m.keys().next().value);
}
function readDir(ctx, agent, sid) {
  try { return String(kernel.dirOf(ctx, agent, sid) || ''); } catch { return ''; }
}
/** 这些会话的链接或调用变了：它们记下的目录标成待重算（旧值留着先用，下次用到时旁路重算；同步的入口当场重算）。 */
function forgetDirs(key, sids) {
  const m = dirMemo.get(key);
  if (!m) return;
  for (const s of sids) { const e = s && m.get(String(s)); if (e) e.stale = true; }
}
// 旁路补算：一次最多 DEFER_BATCH 个，补出有目录的就作废这个账号的索引（「不在空间里」的假设变了）；还有剩的再排一次
function deferDir(ctx, agent, sid) {
  let d = deferred.get(ctx.key);
  if (!d) { d = { ctx, todo: new Map(), timer: null }; deferred.set(ctx.key, d); }
  d.ctx = ctx;
  d.todo.set(sid, agent);
  if (d.timer) return;
  const run = () => {
    d.timer = null;
    if (deferred.get(ctx.key) !== d) return;   // 测试重置过
    let changed = false, n = 0;
    for (const [s, a] of d.todo) {
      if (n++ >= DEFER_BATCH) break;
      d.todo.delete(s);
      const old = memoGet(d.ctx, a, s);
      if (old && !old.stale) continue;
      const dir = readDir(d.ctx, a, s);
      memoSet(d.ctx, a, s, dir);
      // 先前当成「不在空间里」（没有旧值）而这次算出了目录，或者旧值变了：「这个锚点在哪」的假设变了，作废索引
      if (old ? old.dir !== dir : !!dir) changed = true;
    }
    if (changed) invalidateGroups(d.ctx.key);
    if (d.todo.size) { d.timer = setTimeout(run, 0); d.timer.unref?.(); }
    else deferred.delete(ctx.key);
  };
  d.timer = setTimeout(run, 0);
  d.timer.unref?.();
}
/**
 * 锚点的目录（读盘回落）：记过、没标待重算的直接回；sync = 没记过或待重算时现在就算（读盘）；
 * 否则：待重算的先回旧值、排进旁路重算；从没算过的排进旁路、这次回 ''（= 先当它不在协作空间里，只有重启后第一次会这样）。
 */
function lookupDir(ctx, agent, sid, sync) {
  const hit = memoGet(ctx, agent, sid);
  if (hit && !hit.stale) return { dir: hit.dir, deferred: false };
  if (sync) { const dir = readDir(ctx, agent, sid); memoSet(ctx, agent, sid, dir); return { dir, deferred: false }; }
  deferDir(ctx, agent, sid);
  if (hit) return { dir: hit.dir, deferred: false };
  return { dir: '', deferred: true };
}
/** 成员会话的工作目录：带缓存、不阻塞（没算过的回 ''，旁路补算）；问不到也回 ''。 */
function memberDir(ctx, m) {
  try { return (m && m.sid ? lookupDir(ctx, m.agent || 'claude', m.sid, false).dir : '') || ''; } catch { return ''; }
}
/**
 * 工作目录整体挪了（collab/move.mjs）：这个账号记下的锚点目录交给 map(dir) → 新路径 | null（null = 不动），再作废索引。
 * 这些目录平时「正常不会变」、没有过期机制（见 dirMemo 那段），挪目录时不改就会一直用旧值到重启。返回改了几条。
 */
export function rebaseGroupDirs(key, map) {
  let n = 0;
  try {
    const m = dirMemo.get(key);
    if (m && typeof map === 'function') {
      for (const e of m.values()) {
        const next = e.dir ? map(e.dir) : null;
        if (next && next !== e.dir) { e.dir = next; n++; }
      }
    }
  } catch {}
  invalidateGroups(key);
  return n;
}
/** 测试用：等旁路补算全部做完。 */
export async function _drainDirs() {
  for (let i = 0; i < 1000 && deferred.size; i++) await new Promise((r) => setTimeout(r, 0));
}

// —— 按账号的最近一个 ctx（push.mjs 按账号重推时要用它问驱动；插件沙箱、分享身份不记）——
const ctxs = new Map();
export function rememberGroupsCtx(ctx) {
  try {
    if (!ctx || !ctx.key || !ctx.dataDir || ctx.snap || (ctx.kind !== 'admin' && ctx.kind !== 'user')) return;
    ctxs.set(ctx.key, ctx);
  } catch {}
}
export const groupsCtxOf = (key) => ctxs.get(key) || null;

// —— 索引 ——
const indexes = new Map();   // ctx.key|dataDir → { at, rev, dirty, idx }
const idxKey = (ctx) => `${ctx.key}|${ctx.dataDir}`;
const EMPTY = Object.freeze({ groups: new Map(), byRef: new Map(), calls: [], callById: new Map(), lastCallTo: new Map(), lastSaid: new Map(), lastNote: new Map(), links: new Map(), inbox: {} });
// 推导出错时的空索引：多一个 error 标记（严格判定据此回「不确定」，不当成「不在组里」）
const EMPTY_ERR = Object.freeze({ ...EMPTY, error: true });
/** 这个账号的工作组索引这次推导出错了吗（严格判定用）。 */
export function groupsIndexError(ctx) { try { return getIndex(ctx).error === true; } catch { return true; } }

/**
 * 这个账号刚才不读盘推出来的那份组表是不是还缺着组（前端第二批 S5）：推它时有锚点的目录从没算过、排进了旁路补算
 *（lookupDir：这一次先当它不在协作空间里，它那个组不在表里），而且补算还没做完。紧跟在 listGroups(ctx, { sync: false }) 之后问。
 * 同步推的（sync 真）不会缺。补算做完之后就不算缺了：补出了目录的会作废索引、下一次推就全了；没补出目录的，那个锚点本来就不成组。
 * 待重算的旧值不算在内（那种先用旧值，会话的目录正常不会变）。
 */
export function groupsIncomplete(ctx) {
  try {
    if (!ctx || !ctx.dataDir || !deferred.has(ctx.key)) return false;
    const hit = indexes.get(idxKey(ctx));
    return !!(hit && hit.idx.deferred);
  } catch { return false; }
}

/** 作废这个账号的索引（下次用时重算）。key 可以是 ctx 或 ctx.key。 */
export function invalidateGroups(keyOrCtx) {
  const key = keyOrCtx && typeof keyOrCtx === 'object' ? keyOrCtx.key : keyOrCtx;
  for (const [k, v] of indexes) if (k.startsWith(key + '|')) v.dirty = true;
}
busTap((key, obj) => {
  if (!obj) return;
  if (obj.type === 'family') { forgetDirs(key, [obj.sessionId, obj.child]); invalidateGroups(key); }
  else if (obj.type === 'collab.call') { const c = obj.call || {}; forgetDirs(key, [c.from && c.from.sid, c.to && c.to.sid]); invalidateGroups(key); }
  else if (obj.type === 'collab.space') invalidateGroups(key);   // 协作空间开关：组的有无跟着变
});
onGroupsChange((ctx) => { if (ctx && ctx.key) invalidateGroups(ctx.key); });

// sync = 这次要把读盘回落的目录现算出来（用户主动拉的接口）；缺省不读盘，没算过的锚点排进旁路
function getIndex(ctx, { sync = false } = {}) {
  if (!ctx || !ctx.dataDir) return EMPTY;
  rememberGroupsCtx(ctx);
  const k = idxKey(ctx);
  const rev = storeRev(ctx);
  const hit = indexes.get(k);
  if (hit && !hit.dirty && hit.rev === rev && Date.now() - hit.at < INDEX_TTL_MS && !(sync && hit.idx.deferred)) return hit.idx;
  let idx = EMPTY;
  try { idx = build(ctx, sync); } catch (e) { console.warn('[collab] 推工作组出错，按没有工作组处理：', e?.message || e); idx = EMPTY_ERR; }
  indexes.set(k, { at: Date.now(), rev, dirty: false, idx });
  while (indexes.size > 200) indexes.delete(indexes.keys().next().value);
  return idx;
}

// links / kids / opens 都按 ref（'<agent>:<sid>'）认：同一个 id 在不同家是不同的会话
function build(ctx, sync = false) {
  if (!readSpaces(ctx).length) return EMPTY;
  const snap = kernel.snapshot(ctx) || { links: [], inbox: {} };
  const links = new Map();   // 子会话 ref → 链接
  const kids = new Map();    // 父会话 ref → [链接]
  for (const l of Array.isArray(snap.links) ? snap.links : []) {
    if (!l || !l.id) continue;
    links.set(refOf(l.agent, l.id), l);
    if (!l.parent) continue;
    const pk = refOf(l.parentAgent, l.parent);
    if (!kids.has(pk)) kids.set(pk, []);
    kids.get(pk).push(l);
  }
  for (const list of kids.values()) list.sort((a, b) => (a.at || 0) - (b.at || 0));
  let calls = [];
  try { calls = allCalls(ctx); } catch { calls = []; }
  const callById = new Map();
  const lastCallTo = new Map();     // 会话 id → 最近一条发给它的调用
  const lastSaid = new Map();       // '<发起方 ref>><会话 id>' → 最近一次发给它的时刻
  const lastNote = new Map();       // 同一个键 → 它最近一次交回给这个发起方的答复（calls.mjs 的 note）
  const opens = new Map();          // 发起方 ref → [kind:'open' 的调用]
  const openTargets = new Map();    // 被 open 出来的会话 ref → 最早被开的先后（台账按时间先后排，取它在台账里的位置：同一毫秒里开的也分得清）
  for (let ci = 0; ci < calls.length; ci++) {
    const c = calls[ci];
    callById.set(c.id, c);
    if (c.to && c.to.sid) { lastCallTo.set(c.to.sid, c); const k = refOf(c.from.agent, c.from.sid) + '>' + c.to.sid; lastSaid.set(k, c.at); if (c.note && c.note.at >= (lastNote.get(k)?.at || 0)) lastNote.set(k, c.note); }
    if (c.kind === 'open' && c.to && c.to.sid && !c.to.gone && c.from && c.from.sid) {
      const fk = refOf(c.from.agent, c.from.sid);
      if (!opens.has(fk)) opens.set(fk, []);
      opens.get(fk).push(c);
      const tk = refOf(c.to.agent, c.to.sid);
      if (!openTargets.has(tk)) openTargets.set(tk, ci);
    }
  }
  const recs = recordsRaw(ctx);     // 只读，不拷贝
  const claimed = new Set();        // 组记录认领的 ref
  for (const r of recs) {
    if (r.planner) claimed.add(refOf(r.planner.agent, r.planner.sid));
    for (const x of r.roots) claimed.add(refOf(x.agent, x.sid));
  }
  const groups = new Map();
  const byRef = new Map();
  // 协作空间的工作空间键按这个身份的路径边界算（同总览 workspaces[].key、service.collabSpaces 的 key）：主机身份没有边界，和原来一样；
  // 成员的文件夹不会被换算到他够不着的主仓库里（程序目录本身是个 worktree 时），组视图的 spaceKey 才能直接对上他那张工作空间表
  let bounds = null;
  try { bounds = pathRoots(ctx); } catch { bounds = null; }
  const base = { ctx, sync, links, kids, opens, callById, lastCallTo, groups, byRef, bounds, deferred: 0 };

  for (const r of recs) {
    if (!r.space) continue;
    const sp = spaceFor(ctx, r.space);
    if (!sp || !samePath(sp.path, r.space)) continue;   // 那个协作空间关掉了：组记录留着，但不成组
    // 锚点：缺省就是规划者；接任后是接任者；规划者空缺时是它原来的直属组员（规划者不在锚点里时它自己的子会话不算进来）
    const anchors = r.roots.length ? r.roots : r.planner ? [r.planner] : [];
    make(base, { id: r.id, planner: r.planner, anchors, space: sp, cwd: dirOfAnchor(base, r.planner, { cheap: true }) || r.space, rec: r });
  }
  const tryCandidate = (agent, sid) => {
    const ref = refOf(agent, sid);
    if (links.has(ref) || claimed.has(ref) || byRef.has(ref)) return;
    const dir = dirOfAnchor(base, { agent, sid });
    if (!dir) return;
    let pol = null;
    try { pol = collabPolicy(ctx, dir, agent); } catch { pol = null; }
    if (!pol || !pol.on || !pol.space) return;
    make(base, { id: idForPlanner(ctx, agent, sid, groups), planner: { agent, sid }, anchors: [{ agent, sid }], space: pol.space, cwd: dir, rec: null });
  };
  const cands = [];
  for (const [pk, list] of kids) cands.push({ ref: pk, agent: list[0].parentAgent || 'claude', sid: list[0].parent });
  for (const [fk, list] of opens) if (!kids.has(fk)) cands.push({ ref: fk, agent: list[0].from.agent || 'claude', sid: list[0].from.sid });
  // 被 open 出来的放到最后：开它的会话在组里时它已经被收成组员（byRef 里有），否则照常成组（审查 A5）
  for (const c of cands) if (!openTargets.has(c.ref)) tryCandidate(c.agent, c.sid);
  // 被开的按被开的时刻升序：连环新开（O 开 X、X 再开 Z）时先推 X，Z 已经在 X 的 BFS 里被收成组员（复核 A5：不然归属取决于候选顺序）
  const opened = cands.filter((c) => openTargets.has(c.ref)).sort((a, b) => openTargets.get(a.ref) - openTargets.get(b.ref));
  for (const c of opened) tryCandidate(c.agent, c.sid);
  return { groups, byRef, calls, callById, lastCallTo, lastSaid, lastNote, links, inbox: snap.inbox || {}, deferred: base.deferred };
}

/**
 * 一个（还没有记录的）规划者的组 id：groupIdFor(agent, sid)；那个 id 已经被别的组记录占着（比如它以前当过规划者、组已经交给别人）
 * 就顺次取备选（#1、#2…），保证同一个会话在不同时候成的组不会写到同一条记录上。taken = 这次推导里已经用掉的 id（可省）。
 */
export function idForPlanner(ctx, agent, sid, taken = null) {
  for (let n = 0; n < 50; n++) {
    const id = groupIdFor(agent, sid, n);
    if (taken && taken.has(id)) continue;
    const rec = recordById(ctx, id);
    if (!rec || (rec.planner && rec.planner.sid === sid && rec.planner.agent === (agent || 'claude'))) return id;
  }
  return groupIdFor(agent, sid, 50);
}

// 锚点所在目录：它任一子链接那次调用记下的 ws（发起方开轮时的目录）→ 它 open 出去的调用的 ws → 读盘回落（lookupDir，见文件头）。
// cheap = 只要前两样（组记录的 cwd 有 space 兜底，不为它读盘）
function dirOfAnchor(base, a, { cheap = false } = {}) {
  if (!a) return '';
  const ref = refOf(a.agent, a.sid);
  for (const l of base.kids.get(ref) || []) { const c = l.call && base.callById.get(l.call); if (c && c.ws) return c.ws; }
  for (const c of base.opens.get(ref) || []) if (c.ws) return c.ws;
  if (cheap) return '';
  const r = lookupDir(base.ctx, a.agent || 'claude', a.sid, base.sync);
  if (r.deferred) base.deferred++;
  return r.dir;
}

function make(base, { id, planner, anchors, space, cwd, rec }) {
  const { links, kids, opens, groups, byRef } = base;
  const members = [];
  const seen = new Set(planner ? [refOf(planner.agent, planner.sid)] : []);
  // 已经被别的组认走的（组记录先推、认领优先）不再算进来：一个会话最多属于一个组
  const add = (m) => { const r = refOf(m.agent, m.sid); if (seen.has(r) || byRef.has(r) || members.length >= MAX_MEMBERS) return false; seen.add(r); members.push(m); byRef.set(r, { id, role: 'member', depth: m.depth }); return true; };
  const queue = [];
  for (const a of anchors) {
    if (planner && a.sid === planner.sid && (a.agent || 'claude') === (planner.agent || 'claude')) { queue.push({ sid: a.sid, agent: a.agent, depth: 1 }); continue; }
    const l = links.get(refOf(a.agent, a.sid));
    const m = { agent: a.agent, sid: a.sid, parent: l && l.parent ? { agent: l.parentAgent || 'claude', sid: l.parent } : null, depth: 2, via: 'spawn', callId: (l && l.call) || '', title: (l && l.title) || '', name: (l && l.name) || '', at: (l && l.at) || 0 };
    if (add(m)) queue.push({ sid: a.sid, agent: a.agent, depth: 2 });
  }
  while (queue.length && members.length < MAX_MEMBERS) {
    const cur = queue.shift();
    const ck = refOf(cur.agent, cur.sid);
    for (const l of kids.get(ck) || []) {
      const m = { agent: l.agent || 'claude', sid: l.id, parent: { agent: l.parentAgent || 'claude', sid: cur.sid }, depth: cur.depth + 1, via: l.joined ? 'joined' : 'spawn', callId: l.call || '', title: l.title || '', name: l.name || '', at: l.at || 0 };
      if (add(m)) queue.push({ sid: m.sid, agent: m.agent, depth: m.depth });
    }
    for (const c of opens.get(ck) || []) {
      const m = { agent: c.to.agent || 'claude', sid: c.to.sid, parent: { agent: c.from.agent || 'claude', sid: cur.sid }, depth: cur.depth + 1, via: 'open', callId: c.id, title: c.to.title || c.brief?.title || '', name: c.to.name || '', at: c.at || 0 };
      if (add(m)) queue.push({ sid: m.sid, agent: m.agent, depth: m.depth });
    }
  }
  if (planner) byRef.set(refOf(planner.agent, planner.sid), { id, role: 'planner', depth: 1 });
  groups.set(id, { id, planner, roots: anchors, space: space.path, spaceKey: wsKey(space.path, base.bounds), cwd: cwd || space.path, rec, members });
}

// —— 视图 ——
function liveOf(ctx, agent, sid) {
  try {
    const s = getDriver(agent)?.state?.(ctx, sid);
    return s === 'working' || s === 'background' || s === 'gone' ? s : 'idle';
  } catch { return 'idle'; }
}
function titleOf(ctx, agent, sid, opts) {
  try { const t = getDriver(agent)?.title?.(ctx, sid, opts); return typeof t === 'string' ? t.slice(0, 120) : ''; } catch { return ''; }
}
// 组的目标怎么显示：用户或规划者明确写下的照原样；没人写过（goalBy 为空）时用记下的或规划者会话的标题，
// 截到 40 字——会话刚开时标题还是用户第一句话的原文，可能很长
export const TITLE_GOAL_MAX = 40;
export function clipTitle(t, n = TITLE_GOAL_MAX) {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}
export function displayGoal(rec, plannerTitle = '') {
  if (rec && rec.goal && (rec.goalBy === 'user' || rec.goalBy === 'planner')) return rec.goal;
  return clipTitle((rec && rec.goal) || plannerTitle || '');
}
// 它挂着的后台任务（在等什么）；驱动没有这个口就空着
function tasksOf(ctx, m) { try { return (getDriver(m.agent)?.backgroundTasks?.(ctx, m.sid) || []).slice(0, 3); } catch { return []; } }
// 因断网停下、在等恢复
function offlineOf(ctx, m) { try { return !!getDriver(m.agent)?.netWaiting?.(ctx, m.sid); } catch { return false; } }
// 规划者是后台会话：组照常有，但不替它顶到侧栏最前（本页有会话露面时仍在原位）
function quietOf(ctx, G) { try { return !!G.planner && getDriver(G.planner.agent || 'claude')?.inBackground?.(ctx, G.planner.sid) === true; } catch { return false; } }
const callBrief = (c) => (c ? { state: c.state, endedAt: c.endedAt || 0, result: String(c.result || '').slice(0, 200) } : null);
const isWorking = (live) => live === 'working' || live === 'background';

/**
 * 内部组 → GroupView（设计文档 8.1；active 由 markActive 按在跑表补，ws 由 overviewGroups 按工作空间表补）。
 * spaceKey（前端第二批 S1）= 这个组所在协作空间的工作空间键，恒定不被改写：总览 / 总线那份的 ws 会换成最具体的工作空间
 *（可能是空间里的子目录项目），前端按 spaceKey 直接对到 workspaces[].key。
 */
function viewOf(ctx, G, idx, now = Date.now()) {
  const rec = G.rec;
  const kind = G.planner && isProjectPlanner(ctx, G.planner.agent, G.planner.sid) ? 'project' : 'goal';
  const proj = kind === 'project' ? projectInfo(ctx, G.planner.agent, G.planner.sid) : null;
  let lastAt = rec ? rec.updatedAt : 0;
  const cards = new Map();   // 每家只问一次驱动，有组员在干活才问
  const needFor = (agent, sid) => { if (!cards.has(agent)) cards.set(agent, needsOf(ctx, agent)); return cards.get(agent).get(sid) || null; };
  const members = G.members.map((m) => {
    const last = idx.lastCallTo.get(m.sid) || (m.callId ? idx.callById.get(m.callId) : null) || null;
    const live = liveOf(ctx, m.agent, m.sid);
    const need = live === 'working' ? needFor(m.agent, m.sid) : null;
    const wait = live === 'background' ? getDriver(m.agent)?.waitInfo?.(ctx, m.sid) : null;
    lastAt = Math.max(lastAt, m.at || 0, last ? Math.max(last.at || 0, last.endedAt || 0) : 0);
    const reported = !isWorking(live) && !!last && (last.state === 'done' || last.state === 'collected');
    // 早于调用台账（12-06 之前）开的子会话没有任何调用记录：不知道它交没交，不计入「派了 / 交了」（12-09 协作反馈第 5 条）
    const noCall = !last && !m.callId;
    // 成员自己的工作目录（12-10）：派活时可以指定成员在组的协作空间外面的文件夹里跑，前端靠它认出「住在别处」的成员
    //（侧栏组块里那一行写它住在哪、它住的文件夹里那一行带组的标记）。走带缓存的查法，没算过的先空着、旁路补算，下一次推送就有
    const dir = memberDir(ctx, m);
    const mref = refOf(m.agent, m.sid);
    const tasks = live === 'background' ? tasksOf(ctx, m) : [];
    const pk = m.parent ? refOf(m.parent.agent, m.parent.sid) + '>' + m.sid : '';
    const said = idx.lastSaid.get(pk) || 0;
    const answer = idx.lastNote.get(pk) || null;
    return {
      ref: mref, agent: m.agent, sessionId: m.sid, title: m.title || (m.via === 'joined' ? titleOf(ctx, m.agent, m.sid, { settled: true }) : '') || (last && last.to.title) || '', name: m.name,
      parent: m.parent ? refOf(m.parent.agent, m.parent.sid) : null, depth: m.depth, via: m.via,
      callId: (last && last.id) || m.callId || '', call: callBrief(last), live, reported, ...(noCall ? { noCall: true } : {}),
      ...(need ? { need } : {}),   // 停在待批准 / 提问的卡片上
      ...(wait && wait.group === G.id ? { wait } : {}),
      // answer = 它最近一次交回的答复（开头一句、时刻、自己标的类别）；todo = 派它的那一方在这之后还没回过话
      ...(answer ? { answer: { ...answer }, todo: answer.kind !== 'progress' && answer.at > said } : {}),
      ...(tasks.length ? { tasks } : {}),
      ...(offlineOf(ctx, m) ? { offline: true } : {}),
      // 全组暂停时正在干活、被一起停下的（用户自己开的那一轮也算，光看调用记录认不出来）
      ...(rec && rec.paused && !isWorking(live) && rec.paused.members.some((x) => x.sid === m.sid && x.agent === m.agent && x.was !== 'idle') ? { halted: true } : {}),
      ...(proj ? { resolved: proj.resolved[m.sid] === true } : {}),
      ...(dir ? { cwd: dir } : {}),
    };
  });
  const pref = G.planner ? refOf(G.planner.agent, G.planner.sid) : '';
  let plannerLast = 0;
  if (G.planner) for (const c of idx.calls) if (c.from.sid === G.planner.sid || c.to.sid === G.planner.sid) plannerLast = Math.max(plannerLast, c.at || 0, c.endedAt || 0);
  lastAt = Math.max(lastAt, plannerLast);
  const direct = members.filter((m) => m.depth === 2);
  const counted = direct.filter((m) => !m.noCall);
  const waiting = direct.filter((m) => isWorking(m.live)).length;
  const plannerLive = G.planner ? liveOf(ctx, G.planner.agent, G.planner.sid) : 'gone';
  const idleMs = G.planner && !isWorking(plannerLive) && plannerLast ? Math.max(0, now - plannerLast) : 0;
  // 回报已到、规划者这一轮还没开出来：前端照「在处理」画，不闪它上一轮的结局。只在为真时带这个字段
  let wake = false;
  try { wake = !!G.planner && !isWorking(plannerLive) && typeof kernel.wakeDue === 'function' && kernel.wakeDue(ctx, G.planner.sid) === true; } catch { wake = false; }
  const board = rec ? rec.board : null;
  const ptitle = G.planner ? titleOf(ctx, G.planner.agent, G.planner.sid) : '';
  return {
    id: G.id, kind, ws: G.spaceKey, cwd: G.cwd, space: G.space, spaceKey: G.spaceKey,
    goal: displayGoal(rec, ptitle), goalBy: rec ? rec.goalBy : '',
    strict: kind === 'project' || !!(rec && rec.strict),
    // strictEnforced（12-09 协作反馈第 16 条：原来恒为 true，和 strict:false 并列看不懂）= 开严格模式时这一家规划者能不能真被拦住，
    // 和此刻开没开无关：本期只有 Claude 规划者能拦（项目对话的协调者也是 Claude）；别家 / 规划者空缺为 false
    strictEnforced: kind === 'project' || (!!G.planner && (G.planner.agent || 'claude') === 'claude'),
    archived: rec && rec.archived ? true : !(rec && rec.paused) && lastAt && now - lastAt > AUTO_ARCHIVE_MS ? 'auto' : false,
    ...(proj ? { paused: proj.paused } : rec && rec.paused ? { paused: true, pausedAt: rec.paused.at } : {}),
    // active（12-09 协作反馈第 3 条：看板 / 组列表里恒为 false）= 规划者或任一组员在跑（含本体停了、后台还在跑）、或回报已到马上处理；
    // 总览 / 总线另按在跑表与未读结局补（markActive）
    active: isWorking(plannerLive) || wake || members.some((m) => isWorking(m.live)),
    ...(quietOf(ctx, G) ? { quiet: true } : {}),
    createdAt: rec ? rec.createdAt : Math.min(...G.members.map((m) => m.at || now), now),
    lastAt,
    planner: G.planner
      ? { ref: pref, agent: G.planner.agent, sessionId: G.planner.sid, title: ptitle, live: plannerLive, waiting, idleMs,
          stale: idleMs > STALE_MS && (Number(idx.inbox[G.planner.sid]) || 0) > 0, ...(wake ? { wake: true } : {}) }
      : { ref: '', agent: '', sessionId: '', title: '', vacant: true, live: 'gone', waiting, idleMs: 0, stale: false },
    members,
    counts: {
      sent: counted.length, reported: counted.filter((m) => m.reported).length, all: members.length,
      working: members.filter((m) => isWorking(m.live)).length,
      failed: members.filter((m) => !isWorking(m.live) && m.call && (m.call.state === 'failed' || m.call.state === 'stopped')).length,
    },
    board: { rev: board ? board.rev : 0, updatedAt: board ? board.updatedAt : 0, hasPlan: !!(board && board.plan), phase: (board && board.phase) || '', decisions: board ? board.decisions.length : 0, suggestions: board ? board.suggestions.filter((s) => !s.done).length : 0 },
  };
}

/**
 * 全部工作组（含不 active 的）。path 给了只留那个协作空间的；archived 为假时不列归档的（含闲置 7 天按归档显示的）。
 * sync（缺省真）= 读盘回落的目录现算（用户主动拉的）；总线推送这类旁路用 sync:false。
 */
export function listGroups(ctx, { path = '', archived = false, sync = true } = {}) {
  try {
    const idx = getIndex(ctx, { sync });
    const now = Date.now();
    let sp = null;
    if (path) { sp = spaceFor(ctx, path); if (!sp) return []; }
    const out = [];
    for (const G of idx.groups.values()) {
      if (sp && !samePath(G.space, sp.path)) continue;
      const v = viewOf(ctx, G, idx, now);
      if (!archived && v.archived) continue;
      out.push(v);
    }
    return out.sort((a, b) => b.lastAt - a.lastAt);
  } catch (e) { console.warn('[collab] 列工作组出错：', e?.message || e); return []; }
}

/** 一个组的视图（归档的也给）；没有 null。sync 同 listGroups（缺省真；热路径上的调用方传 false）。 */
export function groupById(ctx, id, { sync = true } = {}) {
  try { const idx = getIndex(ctx, { sync }); const G = idx.groups.get(String(id || '')); return G ? viewOf(ctx, G, idx) : null; } catch { return null; }
}

/** 这个会话在哪个组、什么角色：{ id, role: 'planner'|'member', depth } 或 null。只查索引（热路径用，缺省不读盘）。 */
export function groupOfSession(ctx, agent, sid, { sync = false } = {}) {
  try { if (!sid) return null; return getIndex(ctx, { sync }).byRef.get(refOf(agent || 'claude', sid)) || null; } catch { return null; }
}

/** 组内部记录（不出视图，钩子用）：{ id, planner, roots, space, cwd, rec, members:[{agent,sid,parent,depth,via,callId,title,name,at}] } 或 null。 */
export function groupRaw(ctx, id, { sync = false } = {}) {
  try { return getIndex(ctx, { sync }).groups.get(String(id || '')) || null; } catch { return null; }
}

/** 那个组此刻规划者的 '<agent>:<sid>'；没有这个组、或规划者空缺 → null。 */
export function plannerRefOf(ctx, id) {
  const G = groupRaw(ctx, id);
  return G && G.planner ? refOf(G.planner.agent, G.planner.sid) : null;
}

/**
 * 这个会话是不是「协作空间里的顶层会话」（还没成组、但一派活 / 一写看板就会成为规划者）：没有父链接、不是别的组的组员、
 * 目录在这一家参与的协作空间里。是就回那个协作空间（spaces.mjs 的条目），否则 null。
 * cwd 给了就不再问目录；没给时目录走读盘回落（sync 假 = 热路径：没算过的先当不在空间里、旁路补算）。
 */
export function topLevelSpace(ctx, agent, sid, cwd = '', { sync = false } = {}) {
  try {
    if (!sid || !SID_RE.test(String(sid)) || !readSpaces(ctx).length) return null;
    const a = agent || 'claude';
    if (kernel.familyLink(ctx, sid)) return null;
    if (getIndex(ctx, { sync }).byRef.get(refOf(a, sid))?.role === 'member') return null;
    const dir = cwd || lookupDir(ctx, a, sid, sync).dir;
    if (!dir) return null;
    const pol = collabPolicy(ctx, dir, a);
    return pol && pol.on ? pol.space : null;
  } catch { return null; }
}

/**
 * 父会话派活时它属于哪个组（组头与推导用同一个判定，审查 A5）：已经在组里 → { id, role, G }；
 * 还没成组、但它是协作空间里的顶层会话（这一下就成组）→ { id: idForPlanner(…), role: 'planner', G: null }；否则 null。
 */
export function groupForParent(ctx, agent, sid, { cwd = '', sync = false } = {}) {
  try {
    const a = agent || 'claude';
    const mine = groupOfSession(ctx, a, sid, { sync });
    if (mine) return { id: mine.id, role: mine.role, G: groupRaw(ctx, mine.id) };
    if (!topLevelSpace(ctx, a, sid, cwd, { sync })) return null;
    return { id: idForPlanner(ctx, a, sid), role: 'planner', G: null };
  } catch { return null; }
}

/**
 * 按在跑表补 active（就地改，返回同一数组）：规划者或任一组员出现在 runs 里，或出现在 recent 里且 unread。
 */
export function markActive(views, { runs = [], recent = [] } = {}) {
  const hot = new Set();
  for (const r of runs || []) if (r && r.ref) hot.add(r.ref);
  for (const r of recent || []) if (r && r.ref && r.unread) hot.add(r.ref);
  for (const v of views || []) v.active = v.active === true || (!!v.planner.ref && hot.has(v.planner.ref)) || v.members.some((m) => hot.has(m.ref));
  return views;
}

/**
 * 总览 / 总线用的组表：active 且没归档的；ws 按工作空间表补（同 runs 的 assignWorkspaces，roots = pathRoots(ctx)）。
 * snap = presence.snapshot(ctx) 的结果 { runs, recent, workspaces }。sync 同 listGroups（总览接口缺省真；总线推送传 false）。
 * all（可省，前端第二批 S1）= 调用方已经用 listGroups 取好的那份全部未归档的组（它还要拿同一份算全量签名）：给了就不再取一遍，
 * 其中的 active / ws 会被就地补上。
 */
export function overviewGroups(ctx, { runs = [], recent = [], workspaces = null, roots = null, sync = true, all = null } = {}) {
  try {
    const views = markActive(Array.isArray(all) ? all : listGroups(ctx, { sync }), { runs, recent }).filter((v) => v.active || (v.paused === true && v.kind !== 'project'));   // 全组停下后没人在跑，但还要能点「继续」
    if (Array.isArray(workspaces)) {
      try { assignWorkspaces(views, workspaces, roots); } catch {}
    }
    return views;
  } catch (e) { console.warn('[collab] 总览的工作组出错：', e?.message || e); return []; }
}


export function _resetDerive() { indexes.clear(); ctxs.clear(); dirMemo.clear(); for (const d of deferred.values()) clearTimeout(d.timer); deferred.clear(); }
