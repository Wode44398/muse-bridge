// dimensio 在跑的轮（给跨 agent 协作的在跑表，见核心 src/collab/）：按账号缓存 harness 回报的会话状态。
//
// dimensio 的轮跑在 harness 子进程里，bridge 的 gen 表看不到。harness 在会话状态变化时（开工、收工、等人、标题、最近一步）
// 经同机实例凭据 POST /agent/events {event:'session.state'}（harness/server/bridge-collab.ts）回报，核心的
// src/plugins/agent-mcp.mjs 收到后转给本模块的 noteHarnessState。驱动的 live(ctx) 只读这份缓存，不发请求。
// 开工 / 收工 / 等人变化发总线 {type:'dimensio.run', sessionId, live, state, startedAt, userText}（协作内核据此标脏）；
// 只有最近一步变了的不发总线，只告诉协作内核（每账号每秒最多推一次）。
//
// 乱序：harness 的回报是并发发出、不等回复的，到达先后可能和发出先后不一样。每条带递增的 seq（同一会话跨轮、跨 harness
// 重启都只增不减，见 harness/server/bridge-collab.ts nextCollabSeq），这里按会话记最后认下的号（收工之后也留着），
// 比它小或相等的整条丢掉：收工之后同一轮迟到的回报复活不了，开工回报晚于等人回报到达也盖不掉等人卡；下一轮开工的号更大，照常开始。
// 不带 seq 的（旧 harness）照旧来一条认一条。
//
// 防僵尸：harness 子进程退出时整账号清掉（routes/harness.mjs 的 exit 钩子）；另有定时对账——缓存里有东西时每分钟问一次
// 各实例的 /api/busy，不在跑的清掉；实例没在跑的整账号清掉；连续两次问不到也清掉。

//
// 全 agent 协作前端落地方案（12-06）加的：
//   · 最近一步带结构化活动 step.act / step.obj（S2），等人带要批的对象 waiting.obj / waiting.tool（S3）：新 harness 才报，老的不带就没有；
//   · 最近结局（S5 的 dimensio 一半）：收工那条回报带 outcome（done / error / stopped）与 result（回答开头 / 报错），
//     done / error 记进按账号的「最近结局」表（只存内存、30 分钟过期、每账号最多 40 条、同一会话只留最新一条），
//     协作驱动的 recent(ctx) 读它。被停下的、定时任务开的轮不记（同 Claude：人自己按的停止不算结局，定时任务另有它自己的通知）。

import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { pokeCollab } from '@bridge/core/collab/step.mjs';
import { plainSummary } from '@bridge/core/runtime/notices.mjs';

const SID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const WAIT_KINDS = new Set(['permission', 'question', 'plan']);
const STEP_KINDS = new Set(['think', 'tool', 'write', 'wait']);
const STEP_ACTS = new Set(['shell', 'edit', 'read', 'search', 'view', 'plan', 'other']);
const OUTCOMES = new Set(['done', 'error']);
const SOURCES = new Set(['routine', 'wake']);
const RECENT_KEEP_MS = 30 * 60_000;   // 同核心会话消息通知的保留时长（runtime/notices.mjs）
const RECENT_MAX = 40;
const MAX_PER_KEY = 100;
const FRESH_MS = 5_000;          // 刚回报的不按对账清（/api/busy 与回报之间的竞态）
const UNREACHABLE_DROP = 2;      // 连续几次问不到就清

const runs = new Map();          // ctx.key → Map(sid → rec)
const lastCwd = new Map();       // `${key}\0${sid}` → cwd（收工后「最近结局」归工作空间用）
const misses = new Map();        // ctx.key → 连续问不到的次数
const lastSeq = new Map();       // `${key}\0${sid}` → 最后认下的回报序号（收工后也留着，挡同一轮迟到的回报）
const MAX_SEQS = 2000;

const clip = (s, n) => {
  const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n - 1) + '…' : v;
};

function publish(key, rec, live) {
  busPublish(key, {
    type: 'dimensio.run', sessionId: rec.sessionId, live,
    ...(live ? { state: rec.waiting ? 'needs-you' : 'running', startedAt: rec.startedAt, userText: rec.userText } : {}),
  });
}

/** 这条回报的号比这个会话已认下的旧（或一样）→ true（该丢）；否则记下它。不带号的不判。 */
function staleSeq(key, sid, raw) {
  const seq = Number(raw);
  if (!Number.isFinite(seq) || seq <= 0) return false;
  const k = `${key}\0${sid}`;
  const last = lastSeq.get(k);
  if (last != null && seq <= last) return true;
  lastSeq.delete(k);
  lastSeq.set(k, seq);
  while (lastSeq.size > MAX_SEQS) lastSeq.delete(lastSeq.keys().next().value);
  return false;
}

// 缓存最后一次看到这个会话收工的时刻（协作驱动判「在不在跑」以缓存为准：收工在「开工记号」之后就算空闲）
const endedAt = new Map();       // `${key}\0${sid}` → 收工时刻
function rememberCwd(key, sid, cwd) {
  const k = `${key}\0${sid}`;
  endedAt.delete(k);
  endedAt.set(k, Date.now());
  while (endedAt.size > MAX_SEQS) endedAt.delete(endedAt.keys().next().value);
  if (!cwd) return;
  lastCwd.delete(k);
  lastCwd.set(k, cwd);
  while (lastCwd.size > 500) lastCwd.delete(lastCwd.keys().next().value);
}

// 等人：{ kind, text[, obj, tool, id, userOnly] }——方括号里的是新 harness 才带的（要批的命令或路径原文、工具名、卡片编号、只能用户本人答），没有就不带
function waitingOf(w) {
  const obj = clip(w.obj, 120);
  const tool = clip(w.tool, 120);
  const id = clip(w.id, 80);
  return { kind: w.kind, text: clip(w.text, 200), ...(obj ? { obj } : {}), ...(tool ? { tool } : {}), ...(id ? { id } : {}), ...(w.userOnly === true ? { userOnly: true } : {}) };
}
// 最近一步：{ kind, text, at[, act, obj] }——act 认不出的不带（S2），obj 只跟着 act 走
function stepOf(s) {
  const act = STEP_ACTS.has(s.act) ? s.act : '';
  return { kind: s.kind, text: clip(s.text, 120), at: Number(s.at) || Date.now(), ...(act ? { act, obj: clip(s.obj, 120) } : {}) };
}

// —— 最近结局（S5）——
const recentEnds = new Map();    // ctx.key → Map(sid → { sessionId, title, cwd, at, outcome, text })

/** 收工回报里的结局 → 记进最近结局表；记了回 true。rec = 这一轮在跑时缓存的那条（可无：bridge 中途重启过）。 */
function noteRecentEnd(key, sid, p, rec) {
  if (!OUTCOMES.has(p.outcome)) return false;
  if (rec && rec.source === 'routine') return false;
  const raw = typeof p.result === 'string' ? p.result : '';
  const item = {
    sessionId: sid,
    title: (rec && rec.title) || clip(p.title, 120),
    cwd: (rec && rec.cwd) || (typeof p.cwd === 'string' ? p.cwd.slice(0, 1000) : ''),
    at: Date.now(),
    outcome: p.outcome,
    text: p.outcome === 'done' ? plainSummary(raw, 239) : clip(raw, 240),
  };
  let m = recentEnds.get(key);
  if (!m) { m = new Map(); recentEnds.set(key, m); }
  m.delete(sid);
  m.set(sid, item);
  while (m.size > RECENT_MAX) m.delete(m.keys().next().value);
  return true;
}

/** 这个账号的最近结局（30 分钟内，新的在前；拷贝）。 */
export function dimensioRecent(key) {
  const m = recentEnds.get(key);
  if (!m) return [];
  const now = Date.now();
  const out = [];
  for (const [sid, it] of m) {
    if (now - it.at >= RECENT_KEEP_MS) { m.delete(sid); continue; }
    out.push({ ...it });
  }
  if (!m.size) recentEnds.delete(key);
  // 表里后记的在后（同一会话重记时先删再加）：倒过来再按时刻排，同一毫秒里收工的也是后来的在前
  return out.reverse().sort((a, b) => b.at - a.at);
}

/**
 * harness 回报的一次会话状态。payload：{ sessionId, running, phase?, seq?, title, userText, cwd, model, startedAt, waiting, step, subagents, source }，
 * 收工那条另可带 { outcome, result }（新 harness）。running=false = 收工（删掉）。返回是否认下了（乱序晚到的旧号回 false）。
 */
export function noteHarnessState(key, p = {}) {
  if (!key || !p || typeof p !== 'object') return false;
  const sid = String(p.sessionId || '');
  if (!SID_RE.test(sid)) return false;
  if (staleSeq(key, sid, p.seq)) return false;
  let m = runs.get(key);
  if (p.running !== true) {
    const had = m && m.get(sid);
    // 先记结局、再发收工事件：协作内核据收工事件重算在跑表时，最近结局里已经有它了
    const ended = noteRecentEnd(key, sid, p, had || null);
    if (had) { m.delete(sid); if (!m.size) runs.delete(key); rememberCwd(key, sid, had.cwd); publish(key, had, false); }
    else {
      rememberCwd(key, sid, typeof p.cwd === 'string' ? p.cwd : '');
      // 缓存里本来就没有它（bridge 中途重启过）：没有收工事件，单独告诉协作内核一声
      if (ended) pokeCollab(key);
    }
    return true;
  }
  if (!m) { m = new Map(); runs.set(key, m); }
  const prev = m.get(sid);
  const w = p.waiting && typeof p.waiting === 'object' && WAIT_KINDS.has(p.waiting.kind) ? waitingOf(p.waiting) : null;
  const st = p.step && typeof p.step === 'object' && STEP_KINDS.has(p.step.kind) ? stepOf(p.step) : (prev ? prev.step : null);
  const rec = {
    sessionId: sid,
    title: clip(p.title, 120) || (prev ? prev.title : ''),
    userText: clip(p.userText, 200) || (prev ? prev.userText : ''),
    cwd: typeof p.cwd === 'string' && p.cwd ? p.cwd.slice(0, 1000) : (prev ? prev.cwd : ''),
    model: clip(p.model, 120) || (prev ? prev.model : ''),
    startedAt: Number(p.startedAt) || (prev ? prev.startedAt : Date.now()),
    waiting: w,
    step: st,
    subagents: Math.max(0, Math.floor(Number(p.subagents) || 0)),
    source: SOURCES.has(p.source) ? p.source : null,
    at: Date.now(),
  };
  m.delete(sid);
  m.set(sid, rec);
  while (m.size > MAX_PER_KEY) m.delete(m.keys().next().value);
  misses.delete(key);
  // 开工 / 等人变化走总线；只有最近一步变了的不刷屏，只告诉协作内核（它每账号每秒最多推一次）
  const stateChanged = !prev || !!prev.waiting !== !!w || (prev.waiting && w && prev.waiting.text !== w.text) || prev.title !== rec.title;
  if (stateChanged) publish(key, rec, true);
  else pokeCollab(key);
  return true;
}

/** 这个账号此刻在跑的 dimensio 会话（缓存的拷贝）。 */
export function dimensioRuns(key) {
  const m = runs.get(key);
  return m ? [...m.values()].map((r) => ({ ...r })) : [];
}

/** 某个会话最后知道的工作目录（在跑的优先）。 */
export function dimensioSessionCwd(key, sid) {
  return runs.get(key)?.get(sid)?.cwd || lastCwd.get(`${key}\0${sid}`) || '';
}

/** 缓存最后一次看到这个会话收工（回报收工 / 对账清掉 / 整账号清掉）的时刻；没看到过 0。 */
export function dimensioEndedAt(key, sid) {
  return endedAt.get(`${key}\0${sid}`) || 0;
}

/** 整账号清掉（harness 子进程退出 / 对账发现实例不在了）。每条发一个收工事件。 */
export function dropDimensioRuns(key) {
  const m = runs.get(key);
  if (!m) return 0;
  runs.delete(key);
  misses.delete(key);
  for (const rec of m.values()) { rememberCwd(key, rec.sessionId, rec.cwd); try { publish(key, rec, false); } catch {} }
  return m.size;
}

/**
 * 对账：instances = [{ key, alive, busyRuns: async () => string[] | null }]（null = 问不到）。
 * 实例没了 / 没在跑 → 整账号清；问到了 → 不在跑的清（刚回报的除外）；连续 UNREACHABLE_DROP 次问不到 → 整账号清。
 */
export async function reconcileDimensioRuns(instances = []) {
  let dropped = 0;
  for (const key of [...runs.keys()]) {
    const inst = instances.find((t) => t && t.key === key);
    if (!inst || !inst.alive) { dropped += dropDimensioRuns(key); continue; }
    let sids = null;
    try { sids = await inst.busyRuns(); } catch { sids = null; }
    if (!Array.isArray(sids)) {
      const n = (misses.get(key) || 0) + 1;
      misses.set(key, n);
      if (n >= UNREACHABLE_DROP) dropped += dropDimensioRuns(key);
      continue;
    }
    misses.delete(key);
    const m = runs.get(key);
    if (!m) continue;
    const alive = new Set(sids.map(String));
    for (const rec of [...m.values()]) {
      if (alive.has(rec.sessionId) || Date.now() - rec.at < FRESH_MS) continue;
      m.delete(rec.sessionId);
      rememberCwd(key, rec.sessionId, rec.cwd);
      dropped++;
      try { publish(key, rec, false); } catch {}
    }
    if (!m.size) runs.delete(key);
  }
  return dropped;
}

let timer = null;
/** 起定时对账（每 everyMs 一次，缓存空着就不问）。listInstances 现取实例表。重复调用无害。 */
export function startDimensioReconcile(listInstances, everyMs = 60_000) {
  if (timer || typeof listInstances !== 'function') return;
  timer = setInterval(() => {
    if (!runs.size) return;
    let list = [];
    try { list = listInstances(); } catch {}
    reconcileDimensioRuns(list).catch((e) => console.warn('[dimensio] 在跑表对账出错：', e?.message || e));
  }, everyMs);
  timer.unref?.();
}

export function _resetDimensioRuns() { runs.clear(); lastCwd.clear(); misses.clear(); lastSeq.clear(); endedAt.clear(); recentEnds.clear(); if (timer) { clearInterval(timer); timer = null; } }
