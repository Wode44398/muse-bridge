// 调用台账（协作第 3 期）：每一次跨会话往来（开会话 / 发消息 / 会话外开会话）记成一条「调用」，四家共用。
//
// 文件：<ctx.dataDir>/collab-calls.json  { v: 1, calls: [call] }，按账号落盘（放法同 claude-session-family.json），
// 最多 500 条、最长 30 天；读入时、新增时裁掉多出来的。内存里按文件缓存一份，变了之后合并写盘
//（同一个 tick 加 400ms 去抖）。每次变化发总线 { type: 'collab.call', call: 精简视图（不含说明正文） }。删掉的会话标 gone、不再可寻址。
//
// call = {
//   id: 'call_<8hex>', at, kind: 'spawn' | 'message' | 'open',
//   from: { agent, sid, title, name },  to: { agent, sid | null, title, name },     // to.sid 为 null = 会话 id 还在分配（pending）
//   brief: { title, text /* 前 2000 字 */ }, ws /* 发起方的工作目录 */, receipt: bool,
//   state: 'starting' | 'running' | 'done' | 'failed' | 'stopped' | 'held' | 'refused' | 'collected',
//   turns, endedAt, result /* 前 400 字 */, userTouched, nonces: [...],
//   note?: { at, text /* 答复开头一句 */, kind: 'deliver' | 'ask' | 'progress' }   对方最近一次交回的答复（后台还没完、没结案时也有）
// }
// Claude ⇄ Claude 也照样记——只记，不改任何行为（会话协作内核 runtime/session-family.mjs 据此认 call_xxx、有往来的会话、回执）。

import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readJson, writeJson } from '../jsonfile.mjs';
import { busPublish } from '../runtime/bus.mjs';

export const CALLS_FILE = 'collab-calls.json';
export const CALL_RE = /^call_[0-9a-f]{8}$/;
const MAX_CALLS = 500;
const KEEP_MS = 30 * 24 * 60 * 60_000;
const BRIEF_MAX = 2000;
const RESULT_MAX = 400;
const MAX_NONCES = 20;
const AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;
const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const KINDS = new Set(['spawn', 'message', 'open']);
export const CALL_STATES = Object.freeze(['starting', 'running', 'done', 'failed', 'stopped', 'held', 'refused', 'collected']);
const STATES = new Set(CALL_STATES);

const stores = new Map();   // file → { key, calls: [], byId: Map, agentBySid: Map }
const dirty = new Set();
let flushQueued = false;

const fileOf = (ctx) => (ctx && ctx.dataDir ? path.join(ctx.dataDir, CALLS_FILE) : '');
const str = (v, n) => String(v ?? '').slice(0, n);

function cleanEnd(e, { sidOptional = false } = {}) {
  const o = e && typeof e === 'object' ? e : {};
  const agent = AGENT_RE.test(String(o.agent || '')) ? String(o.agent) : 'claude';
  const sid = SID_RE.test(String(o.sid || '')) ? String(o.sid) : null;
  if (!sid && !sidOptional) return null;
  return { agent, sid, title: str(o.title, 120), name: str(o.name, 40), ...(o.gone === true ? { gone: true } : {}) };
}

const NOTE_KINDS = new Set(['deliver', 'ask', 'progress']);
const cleanNote = (n) => (n && typeof n === 'object' && Number(n.at) > 0 ? { at: Number(n.at), text: str(n.text, 160), kind: NOTE_KINDS.has(n.kind) ? n.kind : 'deliver' } : null);

function cleanCall(c, now) {
  if (!c || typeof c !== 'object' || !CALL_RE.test(String(c.id || ''))) return null;
  const at = Number(c.at) || 0;
  if (!at || now - at > KEEP_MS) return null;
  const from = cleanEnd(c.from);
  const to = cleanEnd(c.to, { sidOptional: true });
  if (!from || !to) return null;
  return {
    id: c.id, at, kind: KINDS.has(c.kind) ? c.kind : 'message', from, to,
    brief: { title: str(c.brief?.title, 120), text: str(c.brief?.text, BRIEF_MAX) },
    ws: str(c.ws, 1000), receipt: c.receipt === true,
    state: STATES.has(c.state) ? c.state : 'running',
    turns: Math.max(0, Math.floor(Number(c.turns) || 0)),
    endedAt: Number(c.endedAt) || 0,
    result: str(c.result, RESULT_MAX),
    userTouched: c.userTouched === true,
    nonces: Array.isArray(c.nonces) ? c.nonces.filter((x) => typeof x === 'string' && /^[0-9a-f]{6,32}$/.test(x)).slice(-MAX_NONCES) : [],
    ...(cleanNote(c.note) ? { note: cleanNote(c.note) } : {}),
  };
}

// 没开成 / 没送到的调用（failed / refused，且对方从没开始处理过：没有 turns、没有 endedAt）：它的 to 一端不拿来定「这个会话是哪家的」
// （审查 K1：一次填错 agent 的 chat.send 会把一个 Claude 会话记成别家）；from 一端照收。从盘上读回旧数据时同样过滤（读回走这里）。
// 送到了、只是对方那一轮出错（failed 但有 turns / endedAt）的照常定归属（复核：不然那个别家会话一轮出错就被当成 Claude 的）。
const BAD_TO = new Set(['failed', 'refused']);
const badTo = (c) => BAD_TO.has(c.state) && !c.turns && !c.endedAt;
function reindex(st) {
  st.byId = new Map();
  st.agentBySid = new Map();
  for (const c of st.calls) {
    st.byId.set(c.id, c);
    if (c.from.sid) st.agentBySid.set(c.from.sid, c.from.agent);
    if (c.to.sid && !badTo(c)) st.agentBySid.set(c.to.sid, c.to.agent);
  }
}

// 裁到 30 天、500 条以内（老的先走）
function prune(st, now = Date.now()) {
  const before = st.calls.length;
  st.calls = st.calls.filter((c) => now - c.at <= KEEP_MS);
  if (st.calls.length > MAX_CALLS) st.calls = st.calls.slice(st.calls.length - MAX_CALLS);
  if (st.calls.length !== before) reindex(st);
  return st.calls.length !== before;
}

function storeOf(ctx) {
  const file = fileOf(ctx);
  if (!file) return null;
  let st = stores.get(file);
  if (st) return st;
  let raw = null;
  try { raw = readJson(file, null); } catch { raw = null; }
  const now = Date.now();
  const calls = (raw && Array.isArray(raw.calls) ? raw.calls : []).map((c) => cleanCall(c, now)).filter(Boolean);
  calls.sort((a, b) => a.at - b.at);
  st = { key: ctx.key, file, calls };
  reindex(st);
  prune(st, now);
  stores.set(file, st);
  return st;
}

// 写盘合并：同一个 tick 加一小段去抖（FLUSH_MS）里的改动只写一次（整文件最大约 3MB，别每次变化都重写）
const FLUSH_MS = 400;
let flushTimer = null;
function persistSoon(st) {
  dirty.add(st.file);
  if (flushQueued) return;
  flushQueued = true;
  flushTimer = setTimeout(flushCallsNow, FLUSH_MS);
  if (flushTimer.unref) flushTimer.unref();
}

/** 把待写的台账落盘（正常由微任务触发；测试 / 重启模拟时可直接调）。 */
export function flushCallsNow() {
  flushQueued = false;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  const files = [...dirty];
  dirty.clear();
  for (const file of files) {
    const st = stores.get(file);
    if (!st) continue;
    try {
      if (!st.calls.length && !existsSync(file)) continue;
      writeJson(file, { v: 1, calls: st.calls });
    } catch (e) { console.log('[collab] 调用台账写盘失败：', e && e.message); }
  }
}

const copy = (c) => (c ? { ...c, from: { ...c.from }, to: { ...c.to }, brief: { ...c.brief }, nonces: [...c.nonces] } : null);
// 总线上只发精简视图（不带 2000 字的说明正文与 nonce；要全文走 callById / 接口）。GET /api/collab/calls 的列表也用它
export const callView = (c) => ({
  id: c.id, at: c.at, kind: c.kind, state: c.state, receipt: c.receipt, turns: c.turns, endedAt: c.endedAt,
  from: { ...c.from }, to: { ...c.to }, title: c.brief.title, result: c.result.slice(0, 200), userTouched: c.userTouched,
  ...(c.note ? { note: { ...c.note } } : {}),
});

function publish(st, c) {
  try { if (st.key) busPublish(st.key, { type: 'collab.call', call: callView(c) }); } catch {}
}

// 「有人在等它的结果」（S6：会话里调 chat.send 带 wait）：这期间对方这一轮收尾时不发回执——等的人自己拿到了结果，
// 拿到后把调用标成 collected；没等到（超时 / 要人回答 / 调用方被停）就撤掉，之后收尾照常回执。只在内存（重启即失效 = 照常回执）。
const collecting = new Set();   // <台账文件>|<call id>
const collectKey = (ctx, id) => fileOf(ctx) + '|' + id;
/** 标 / 撤「有人在等这条调用的结果」。 */
export function setCollecting(ctx, id, on) {
  if (!CALL_RE.test(String(id || '')) || !fileOf(ctx)) return;
  if (on) { collecting.add(collectKey(ctx, id)); while (collecting.size > 1000) collecting.delete(collecting.values().next().value); }
  else collecting.delete(collectKey(ctx, id));
}
/** 有没有人在等这条调用的结果（会话协作内核结案时问：有就不发回执）。 */
export function isCollecting(ctx, id) { return collecting.size > 0 && !!fileOf(ctx) && collecting.has(collectKey(ctx, id)); }

/**
 * 记一条新调用。c = { kind, from, to, brief?, ws?, receipt?, state?, nonces? }（from.sid 必须合法；to.sid 可空）。
 * 返回记下的那条（副本）；没有数据目录、字段不对时返回 null。
 */
export function newCall(ctx, c = {}) {
  try {
    const st = storeOf(ctx);
    if (!st) return null;
    let id;
    do { id = 'call_' + randomBytes(4).toString('hex'); } while (st.byId.has(id));
    const rec = cleanCall({ ...c, id, at: Date.now(), state: c.state || 'starting' }, Date.now());
    if (!rec) return null;
    st.calls.push(rec);
    st.byId.set(rec.id, rec);
    if (rec.from.sid) st.agentBySid.set(rec.from.sid, rec.from.agent);
    if (rec.to.sid) st.agentBySid.set(rec.to.sid, rec.to.agent);
    prune(st);
    persistSoon(st);
    publish(st, rec);
    return copy(rec);
  } catch (e) {
    console.log('[collab] 记调用失败：', e && e.message);
    return null;
  }
}

/**
 * 改一条调用。patch 只认：state、turns、endedAt、result、userTouched、receipt、to（按字段合并）、nonces（追加去重）。
 * 返回改后的那条（副本）；找不到 null。
 */
export function updateCall(ctx, id, patch = {}) {
  try {
    const st = storeOf(ctx);
    const c = st && CALL_RE.test(String(id || '')) ? st.byId.get(id) : null;
    if (!c || !patch || typeof patch !== 'object') return null;
    let changed = false;
    const set = (k, v) => { if (c[k] !== v) { c[k] = v; changed = true; } };
    const wasBad = badTo(c);
    if (STATES.has(patch.state)) set('state', patch.state);
    if (patch.turns !== undefined) set('turns', Math.max(0, Math.floor(Number(patch.turns) || 0)));
    if (patch.endedAt !== undefined) set('endedAt', Number(patch.endedAt) || 0);
    if (patch.result !== undefined) set('result', str(patch.result, RESULT_MAX));
    if (patch.userTouched !== undefined) set('userTouched', patch.userTouched === true);
    if (patch.receipt !== undefined) set('receipt', patch.receipt === true);
    if (patch.note !== undefined) { const n = cleanNote(patch.note); if (n) set('note', n); }
    if (patch.to && typeof patch.to === 'object') {
      const t = patch.to;
      if (t.sid !== undefined && SID_RE.test(String(t.sid || '')) && c.to.sid !== t.sid) { c.to.sid = String(t.sid); if (!badTo(c)) st.agentBySid.set(c.to.sid, c.to.agent); changed = true; }
      if (t.title !== undefined && c.to.title !== str(t.title, 120)) { c.to.title = str(t.title, 120); changed = true; }
      if (t.name !== undefined && c.to.name !== str(t.name, 40)) { c.to.name = str(t.name, 40); changed = true; }
    }
    if (Array.isArray(patch.nonces)) {
      for (const n of patch.nonces) {
        if (typeof n === 'string' && /^[0-9a-f]{6,32}$/.test(n) && !c.nonces.includes(n)) { c.nonces.push(n); changed = true; }
      }
      if (c.nonces.length > MAX_NONCES) c.nonces = c.nonces.slice(-MAX_NONCES);
    }
    if (wasBad !== badTo(c)) reindex(st);   // 落成没开成 / 没送到（或反过来）：重算归属
    if (changed) { persistSoon(st); publish(st, c); }
    return copy(c);
  } catch (e) {
    console.log('[collab] 改调用失败：', e && e.message);
    return null;
  }
}

/** 按 id 取一条（副本）；没有 null。 */
export function callById(ctx, id) {
  if (!CALL_RE.test(String(id || ''))) return null;
  try { const st = storeOf(ctx); return st ? copy(st.byId.get(id) || null) : null; } catch { return null; }
}

/** 和这个会话有关的调用（它发起的或发给它的），新的在前。agent 给了就只认那一家的那个会话。 */
export function callsOf(ctx, { agent, sid } = {}) {
  if (!sid) return [];
  try {
    const st = storeOf(ctx);
    if (!st) return [];
    const hit = (e) => e.sid === sid && (!agent || e.agent === agent);
    const out = [];
    for (let i = st.calls.length - 1; i >= 0; i--) { const c = st.calls[i]; if (hit(c.from) || hit(c.to)) out.push(copy(c)); }
    return out;
  } catch { return []; }
}

/** 和这个会话有过调用往来的会话（不含它自己），最近往来的在前：[{ agent, sid, title, name, lastAt, callId }]。 */
export function peersOf(ctx, sid) {
  if (!sid) return [];
  try {
    const st = storeOf(ctx);
    if (!st) return [];
    const seen = new Map();
    for (let i = st.calls.length - 1; i >= 0; i--) {
      const c = st.calls[i];
      const other = c.from.sid === sid ? c.to : c.to.sid === sid ? c.from : null;
      if (!other || !other.sid || other.gone || other.sid === sid || seen.has(other.sid)) continue;
      seen.set(other.sid, { agent: other.agent, sid: other.sid, title: other.title, name: other.name, lastAt: c.at, callId: c.id });
    }
    return [...seen.values()];
  } catch { return []; }
}

/** 这个身份的整本台账（副本，老的在前）：工作组推导组员（collab/groups/derive.mjs）一次过一遍用。出错回 []。 */
export function allCalls(ctx) {
  try { const st = storeOf(ctx); return st ? st.calls.map(copy) : []; } catch { return []; }
}

/** 台账里记的这个会话属于哪一家（发起方或对方里出现过）；没出现过 ''。 */
export function callAgentOf(ctx, sid) {
  if (!sid) return '';
  try { const st = storeOf(ctx); return (st && st.agentBySid.get(sid)) || ''; } catch { return ''; }
}

/**
 * 会话被删了：台账里它出现的那一端标成不可寻址（gone，留着历史；peersOf 不再列它，按 call_xxx 也找不到它）。返回改了几条。
 */
export function markSessionGone(ctx, sid) {
  if (!sid) return 0;
  try {
    const st = storeOf(ctx);
    if (!st) return 0;
    let n = 0;
    for (const c of st.calls) {
      for (const e of [c.from, c.to]) if (e.sid === sid && !e.gone) { e.gone = true; n++; }
    }
    if (n) persistSoon(st);
    return n;
  } catch { return 0; }
}

/**
 * 工作目录整体挪了（collab/move.mjs movePath）：每条调用记下的 ws 交给 map(ws) → 新路径 | null（null = 不动）。
 * 只改 ws，不发总线（调用本身没变；工作组的索引由 movePath 统一作废）。返回改了几条。
 */
export function rebaseCallDirs(ctx, map) {
  if (typeof map !== 'function') return 0;
  try {
    const st = storeOf(ctx);
    if (!st) return 0;
    let n = 0;
    for (const c of st.calls) {
      if (!c.ws) continue;
      const next = map(c.ws);
      if (next && next !== c.ws) { c.ws = next; n++; }
    }
    if (n) persistSoon(st);
    return n;
  } catch (e) {
    console.warn('[collab] 改调用台账里的目录出错：', e?.message || e);
    return 0;
  }
}

/** 测试用：清掉内存（不删文件）。 */
export function _resetCalls() { stores.clear(); dirty.clear(); collecting.clear(); flushQueued = false; if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } }
/** 测试用：模拟重启——先把待写的落盘，再清内存。 */
export function _reloadCalls() { flushCallsNow(); stores.clear(); }
