// 工作组记录（协作第 4 期）：只存「从父子链接、调用台账推不出来的」——目标、看板、严格模式、接任后的规划者、
// 规划者 / 中间层被删时留下的组员、归档标记。组员本身一律现推（derive.mjs）。
//
// 文件：<ctx.dataDir>/collab-groups.json  { v: 1, groups: [record] }，按账号落盘（放法同 collab-calls.json）。
// 内存一份、改了 400ms 去抖合并写。最多 300 条；归档超过 90 天的读入时丢掉；超了先丢归档最久的、再丢最久没动的。
//
// record = {
//   id: 'grp_<8hex>', space: 协作空间的路径,
//   roots: [{ agent, sid }],            锚点（缺省 = [planner]）；规划者被删后是它原来的直属组员
//   planner: { agent, sid } | null,     null = 规划者被删、还没人接任（vacant）
//   formerPlanners: [{ agent, sid, until }],
//   orphans: [{ agent, sid, title, name, call }],   规划者被删时它的直属组员（链接已被删），接任时据此重新挂上
//   goal, goalBy: 'user' | 'planner' | '',
//   strict, archived, archivedAt, createdAt, updatedAt,
//   board: { plan, phase, decisions: [{ at, by, text }], suggestions: [{ id, at, by, text, done }], rev, updatedAt, updatedBy },
//     phase（12-09）= 当前阶段的一句话（规划者写，≤ 80 字；空 = 没分阶段）
//   paused: null | { at, by, planner: 停没停规划者, members: [{ agent, sid, was: 停下前的状态, tasks: [一起结束的后台任务] }] },   全组暂停
//   history: [{ at, by, field, before }],
// }

import path from 'node:path';
import { existsSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { readJson, writeJson } from '../../jsonfile.mjs';

export const GROUPS_FILE = 'collab-groups.json';
export const GROUP_RE = /^grp_[0-9a-f]{8}$/;
export const LIMITS = Object.freeze({
  GOAL: 32_000, PLAN: 4000, PHASE: 80,
  DECISION: 300, DECISIONS: 30,
  SUGGESTION: 300, SUGGESTIONS_OPEN: 20, SUGGESTIONS_DONE: 20,
  HISTORY: 30, HISTORY_TEXT: 200,
  FORMER: 10, ORPHANS: 200, ROOTS: 200,
  RECORDS: 300, ARCHIVED_KEEP_MS: 90 * 24 * 60 * 60_000,
});
const AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;
const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const BY_RE = /^(user|[a-z][a-z0-9-]{1,15}:[A-Za-z0-9_-]{8,100})$/;
const FIELDS = new Set(['goal', 'plan', 'phase', 'decision', 'strict', 'planner', 'archived', 'paused', 'member']);

export const refOf = (agent, sid) => `${agent || 'claude'}:${sid}`;
/** 没有记录的组的 id：由规划者的 ref 推出来（同一个规划者永远是同一个 id；第一次写盘时沿用它）。n > 0 = 撞号时的第 n 个备选（见 derive.idForPlanner）。 */
export const groupIdFor = (agent, sid, n = 0) => 'grp_' + createHash('sha1').update(refOf(agent, sid) + (n ? '#' + n : '')).digest('hex').slice(0, 8);
export const newGroupId = () => 'grp_' + randomBytes(4).toString('hex');

const str = (v, n) => String(v ?? '').slice(0, n);
const num = (v) => Number(v) || 0;
function cleanEnd(e) {
  if (!e || typeof e !== 'object') return null;
  const agent = AGENT_RE.test(String(e.agent || '')) ? String(e.agent) : 'claude';
  const sid = String(e.sid || '');
  return SID_RE.test(sid) ? { agent, sid } : null;
}
const uniqEnds = (list, max) => {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    const c = cleanEnd(e);
    if (c && !out.some((x) => x.sid === c.sid && x.agent === c.agent)) out.push(c);
    if (out.length >= max) break;
  }
  return out;
};
// 署名不合格式的回落成空（不冒充用户，审查小问题）
const by = (v) => (BY_RE.test(String(v || '')) ? String(v) : '');

export const emptyBoard = () => ({ plan: '', phase: '', decisions: [], suggestions: [], rev: 0, updatedAt: 0, updatedBy: '' });

function cleanBoard(b) {
  const o = b && typeof b === 'object' ? b : {};
  const decisions = (Array.isArray(o.decisions) ? o.decisions : [])
    .filter((d) => d && typeof d.text === 'string' && d.text.trim())
    .map((d) => ({ at: num(d.at), by: by(d.by), text: str(d.text, LIMITS.DECISION) }))
    .slice(-LIMITS.DECISIONS);
  const sugAll = (Array.isArray(o.suggestions) ? o.suggestions : [])
    .filter((s) => s && typeof s.text === 'string' && s.text.trim() && /^s[0-9]{1,6}$/.test(String(s.id || '')))
    .map((s) => ({ id: String(s.id), at: num(s.at), by: by(s.by), text: str(s.text, LIMITS.SUGGESTION), done: s.done === true }));
  const open = sugAll.filter((s) => !s.done).slice(-LIMITS.SUGGESTIONS_OPEN);
  const done = sugAll.filter((s) => s.done).slice(-LIMITS.SUGGESTIONS_DONE);
  const suggestions = sugAll.filter((s) => open.includes(s) || done.includes(s));
  return {
    plan: str(o.plan, LIMITS.PLAN), phase: str(o.phase, LIMITS.PHASE), decisions, suggestions,
    rev: Math.max(0, Math.floor(num(o.rev))), updatedAt: num(o.updatedAt), updatedBy: o.updatedBy ? by(o.updatedBy) : '',
  };
}

function cleanPaused(p) {
  if (!p || typeof p !== 'object' || !num(p.at)) return null;
  const members = (Array.isArray(p.members) ? p.members : []).map((m) => {
    const e = cleanEnd(m);
    return e ? { ...e, was: ['working', 'background'].includes(m.was) ? m.was : 'idle', tasks: (Array.isArray(m.tasks) ? m.tasks : []).slice(0, 5).map((t) => str(t, 80)) } : null;
  }).filter(Boolean).slice(0, LIMITS.ROOTS);
  return { at: num(p.at), by: by(p.by), planner: p.planner === true, members };
}

/** 读盘 / 写盘前的规整：字段逐个校验，上限一律在这里收（调用方改完草稿后也过一遍）。不合格整条回 null。 */
export function cleanRecord(r, now = Date.now()) {
  if (!r || typeof r !== 'object' || !GROUP_RE.test(String(r.id || ''))) return null;
  const archived = r.archived === true;
  const archivedAt = archived ? num(r.archivedAt) || now : 0;
  if (archived && archivedAt && now - archivedAt > LIMITS.ARCHIVED_KEEP_MS) return null;
  const planner = r.planner === null ? null : cleanEnd(r.planner);
  let roots = uniqEnds(r.roots, LIMITS.ROOTS);
  if (!roots.length && planner) roots = [planner];
  const orphans = (Array.isArray(r.orphans) ? r.orphans : []).map((o) => {
    const e = cleanEnd(o);
    return e ? { ...e, title: str(o.title, 120), name: str(o.name, 40), call: /^call_[0-9a-f]{8}$/.test(String(o.call || '')) ? o.call : '', ...(o.joined === true ? { joined: true } : {}), ...(o.report === 'each' ? { report: 'each' } : {}) } : null;
  }).filter(Boolean).slice(0, LIMITS.ORPHANS);
  return {
    id: String(r.id),
    space: str(r.space, 1000),
    roots, planner,
    formerPlanners: (Array.isArray(r.formerPlanners) ? r.formerPlanners : []).map((f) => { const e = cleanEnd(f); return e ? { ...e, until: num(f.until) } : null; }).filter(Boolean).slice(-LIMITS.FORMER),
    orphans,
    goal: str(r.goal, LIMITS.GOAL),
    goalBy: r.goalBy === 'user' || r.goalBy === 'planner' ? r.goalBy : '',
    strict: r.strict === true,
    archived, archivedAt,
    paused: cleanPaused(r.paused),
    createdAt: num(r.createdAt) || now,
    updatedAt: num(r.updatedAt) || now,
    board: cleanBoard(r.board),
    history: (Array.isArray(r.history) ? r.history : [])
      .filter((h) => h && FIELDS.has(h.field))
      .map((h) => ({ at: num(h.at), by: by(h.by), field: h.field, before: str(h.before, LIMITS.HISTORY_TEXT) }))
      .slice(-LIMITS.HISTORY),
  };
}

/** 草稿上记一条字段级变更（before 截 200 字），超过 30 条挤掉最老的。 */
export function pushHistory(rec, who, field, before) {
  if (!rec || !FIELDS.has(field)) return;
  rec.history = Array.isArray(rec.history) ? rec.history : [];
  rec.history.push({ at: Date.now(), by: by(who), field, before: str(before, LIMITS.HISTORY_TEXT) });
  if (rec.history.length > LIMITS.HISTORY) rec.history = rec.history.slice(-LIMITS.HISTORY);
}

const stores = new Map();   // file → { key, file, list: [], byId: Map, rev }
const dirty = new Set();
let flushTimer = null;
const FLUSH_MS = 400;
const listeners = new Set();
let revSeq = 0;   // 进程内全局递增：清过内存再读回也不会和旧号撞上

const fileOf = (ctx) => (ctx && ctx.dataDir ? path.join(ctx.dataDir, GROUPS_FILE) : '');
const copy = (r) => (r ? JSON.parse(JSON.stringify(r)) : null);

// 超过 300 条：先丢归档最久的，再丢最久没动的
function prune(st) {
  if (st.list.length <= LIMITS.RECORDS) return false;
  const order = [...st.list].sort((a, b) => (Number(b.archived) - Number(a.archived)) || ((a.archived ? a.archivedAt : a.updatedAt) - (b.archived ? b.archivedAt : b.updatedAt)));
  const drop = new Set(order.slice(0, st.list.length - LIMITS.RECORDS).map((r) => r.id));
  st.list = st.list.filter((r) => !drop.has(r.id));
  st.byId = new Map(st.list.map((r) => [r.id, r]));
  return true;
}

function storeOf(ctx) {
  const file = fileOf(ctx);
  if (!file) return null;
  let st = stores.get(file);
  if (st) return st;
  let raw = null;
  try { raw = readJson(file, null); } catch { raw = null; }
  const now = Date.now();
  const seen = new Set();
  const list = [];
  for (const r of raw && Array.isArray(raw.groups) ? raw.groups : []) {
    const c = cleanRecord(r, now);
    if (c && !seen.has(c.id)) { seen.add(c.id); list.push(c); }
  }
  st = { key: ctx.key, file, list, byId: new Map(list.map((r) => [r.id, r])), rev: ++revSeq };
  prune(st);
  stores.set(file, st);
  return st;
}

function persistSoon(st) {
  dirty.add(st.file);
  if (flushTimer) return;
  flushTimer = setTimeout(flushGroupsNow, FLUSH_MS);
  if (flushTimer.unref) flushTimer.unref();
}

/** 把待写的组记录落盘（正常由去抖触发；测试 / 重启模拟时可直接调）。 */
export function flushGroupsNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  const files = [...dirty];
  dirty.clear();
  for (const file of files) {
    const st = stores.get(file);
    if (!st) continue;
    try {
      if (!st.list.length && !existsSync(file)) continue;
      writeJson(file, { v: 1, groups: st.list });
    } catch (e) { console.log('[collab] 组记录写盘失败：', e && e.message); }
  }
}

/** 组记录有变化时回调 fn(ctx, record | null)（derive 据此作废索引、push 据此重推）。返回撤销函数。 */
export function onGroupsChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(ctx, rec) { for (const fn of listeners) { try { fn(ctx, rec); } catch (e) { console.log('[collab] 组记录回调出错：', e && e.message); } } }

/** 这个身份的全部组记录（副本）。出错回 []。 */
export function records(ctx) {
  try { const st = storeOf(ctx); return st ? st.list.map(copy) : []; } catch { return []; }
}
/**
 * 全部组记录的内部数组（不拷贝，推导每次都要过一遍、别为它深拷贝）：调用方只读、不许改——要改走 upsertRecord
 *（它换成新对象，不在原对象上改，所以拿着的旧引用是一份不会变的快照）。出错回 []。
 */
export function recordsRaw(ctx) {
  try { const st = storeOf(ctx); return st ? st.list : []; } catch { return []; }
}
/** 同 recordsRaw，但读不了（出错）时回 null 而不是 []：严格判定要分清「没有严格记录」和「记录读不了」。 */
export function tryRecordsRaw(ctx) {
  try { const st = storeOf(ctx); return st ? st.list : []; } catch { return null; }
}
/** 按 id 取一条（副本）；没有 null。 */
export function recordById(ctx, id) {
  if (!GROUP_RE.test(String(id || ''))) return null;
  try { const st = storeOf(ctx); return st ? copy(st.byId.get(id) || null) : null; } catch { return null; }
}
/** 记录变了多少次（derive 的索引按它判旧没旧；进程内单调递增）。 */
export function storeRev(ctx) {
  try { const st = storeOf(ctx); return st ? st.rev : 0; } catch { return 0; }
}

/**
 * 改一条记录（没有就建）：mutate(draft) 就地改草稿；改完整条过 cleanRecord（上限在那里收），updatedAt 记成现在。
 * create = 记录不存在时用的初值（至少 { space }，可带 planner / roots / goal …）；不给 create 而记录不存在 → null。
 * 返回改后的那条（副本）；没数据目录 / 规整不过 → null。
 */
export function upsertRecord(ctx, id, mutate, create = null) {
  try {
    if (!GROUP_RE.test(String(id || ''))) return null;
    const st = storeOf(ctx);
    if (!st) return null;
    const cur = st.byId.get(id);
    if (!cur && !create) return null;
    const now = Date.now();
    const draft = cur ? copy(cur) : { id, space: '', roots: [], planner: null, formerPlanners: [], orphans: [], goal: '', goalBy: '', strict: false, archived: false, archivedAt: 0, createdAt: now, updatedAt: now, board: emptyBoard(), history: [], ...copy(create), id };
    if (typeof mutate === 'function') mutate(draft);
    draft.updatedAt = now;
    const next = cleanRecord(draft, now);
    if (!next) return null;
    if (cur) {
      const i = st.list.indexOf(cur);
      st.list[i] = next;
    } else st.list.push(next);
    st.byId.set(id, next);
    prune(st);
    st.rev = ++revSeq;
    persistSoon(st);
    notify(ctx, copy(next));
    return copy(next);
  } catch (e) {
    console.log('[collab] 改组记录失败：', e && e.message);
    return null;
  }
}

/**
 * 组里已经没有组员时调：这条记录除了成员进出、暂停过又恢复，没记过别的，就丢掉（组随之解散，规划者再派活会照常成组）。
 * 写过目标 / 看板、开过严格模式、归档过、换过规划者、正暂停着的一律留着。返回丢没丢。
 */
export function dropBareRecord(ctx, id) {
  try {
    const st = storeOf(ctx);
    const r = st?.byId.get(id);
    if (!r || !r.planner || r.goal || r.board.rev || r.strict || r.archived || r.paused || r.formerPlanners.length || r.orphans.length) return false;
    if (r.roots.some((x) => refOf(x.agent, x.sid) !== refOf(r.planner.agent, r.planner.sid))) return false;
    if (r.history.some((h) => h.field !== 'member' && h.field !== 'paused')) return false;
    st.list = st.list.filter((x) => x !== r);
    st.byId.delete(id);
    st.rev = ++revSeq;
    persistSoon(st);
    notify(ctx, null);
    return true;
  } catch (e) {
    console.log('[collab] 丢弃空的组记录失败：', e && e.message);
    return false;
  }
}

/**
 * 协作空间的目录整体挪了（collab/move.mjs movePath）：每条记录的 space 交给 map(space) → 新路径 | null（null = 不动）。
 * 不经 upsertRecord：updatedAt 不动（它管「闲置 7 天自动归档」和列表先后，挪目录不算组有动静）；换成新对象（recordsRaw 的约定），
 * 照常标脏写盘、加 rev、通知监听方。返回改了几条。
 */
export function rebaseRecordSpaces(ctx, map) {
  if (typeof map !== 'function') return 0;
  try {
    const st = storeOf(ctx);
    if (!st) return 0;
    const changed = [];
    st.list = st.list.map((r) => {
      const next = r.space ? map(r.space) : null;
      if (!next || next === r.space) return r;
      const rec = { ...copy(r), space: str(next, 1000) };
      changed.push(rec);
      return rec;
    });
    if (!changed.length) return 0;
    st.byId = new Map(st.list.map((r) => [r.id, r]));
    st.rev = ++revSeq;
    persistSoon(st);
    for (const r of changed) notify(ctx, copy(r));
    return changed.length;
  } catch (e) {
    console.log('[collab] 改组记录的协作空间失败：', e && e.message);
    return 0;
  }
}

/** 测试用：清内存（不删文件）。 */
export function _resetGroups() { stores.clear(); dirty.clear(); if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } }
/** 测试用：模拟重启——先落盘，再清内存。 */
export function _reloadGroups() { flushGroupsNow(); stores.clear(); }
