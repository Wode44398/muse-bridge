// 共用记忆的变更日志与归属（协作第 5 期；12-06 审查后重做归属判定）：哪篇变了、是谁改的、要不要盖章。
//
// 每个记忆目录（按账号：键 = 数据目录 + 记忆目录路径键）一份内存状态 st：
//   pending: 篇键 → P        还没定下来的变化（篇键 = 相对路径，Windows 上转小写；P.rel 是盘上的写法）
//   P = { rel, firstAt, lastAt, instant: [Claim], turn: [Claim], cands: Set(ref), waitFor: Set(ref) }
//     lastAt   最后一次「文件变了」的时刻：监听的原始事件（去抖之前）或即时回执
//     cands    每次变化那一刻这个空间里在跑的会话 + 5 秒内刚收工的（并集）——没有回执时据此推断
//     waitFor  最后一次变化那一刻在跑的会话（不含卡着用户的）——它们可能在轮末才报，定下之前要等它们收工
//   Claim = { agent, sid, sub?, at, via, origin?, hash?, dir? }   agent：四家之一 / 'user' / null（认不出是谁）；没有 hash 字段 = 参考
//
// 新模型（12-06 复核三）：「确定」只来自内容哈希对得上的即时回执；只有这种才改文件里的署名，别的证据都只是参考。
//   即时回执（via hook / op / save / tool：Claude 的钩子、bridge 操作、文件路由、别家扩展在工具完成那一刻报的）：收下时当场（同步）
//     算好那一刻的内容哈希。回执里每篇可以带自己的事件时刻（files[i].at），没带用整条回执的 at、再没有用收下的时刻；
//     收下的时刻比事件时刻晚 5 秒以上（LATE_HASH_MS：迟到的投递，那时的内容已经不一定是它写的那版）→ 不带哈希，降为参考；
//     hook / tool 回执还要核对盘上这份的修改时刻：5 秒以前写下的、或比事件时刻晚 1 秒以上才写下的 → 同样不带哈希（见 instantClaim）。
//   轮末回执（via turn / event）：只说明「这一轮里我改过这篇」，时刻是收工时刻——只作参考。
// 定是谁：decide（attrib.mjs，纯函数）。1 有名有姓的即时回执哈希等于最终内容 → 那一家、确定（pinned）；2 认不出是谁的钉住 → by 空、不确定；
//   3 覆盖最后一次变化的参考回执 → 一律不确定（报过带哈希的即时回执、却一条都没对上的会话先排除）；4 否则按候选推断。
// 何时定下（每 2 秒查一次）：最后一次变化之后 2 秒没再变（连续变超过 2 分钟就不再等这一条）；而且回执方与 waitFor 里的会话
//   都不在干活（上限 30 分钟，从第一次变化算）。会话在不在干活：驱动的 state、在跑表（卡着用户的不算），以及 noteSessionWorking 报来的表（无头轮）。
//   已被带哈希的即时回执按时刻钉住的只等回执方自己。
// 盖章：只在 pinned、四家之一、不是索引、不是删除、不是改名 / 移动（内容没变的改名只记谁动的，不碰文件）。
// 迟到的回执（定下之后才到、内容与清单一致）：
//   只有带哈希的即时回执能重判，而且同时满足：哈希等于清单里现在这一版；事件时刻离那次变化不超过 2 秒（LATE_MATCH_MS）；
//   指向的是这篇最新的一条、且那条不确定 → 补记一条（fixes 指向原来那条）并补盖章。别的情况什么都不记（原条已确定的，满足前两条时只记进「也改过」）。
//   轮末回执、没带哈希的即时回执迟到了从不重判：会话在原条的 session / candidates 里才记进「也改过」，否则丢。
//   判定材料在内存里留 30 分钟；重启之后回退到清单 + 最后一条日志——只认这个进程开始之前定下的条目，停机期间的变化（offline）只在启动后 30 分钟内认。
// 记忆目录暂时不在（盘掉线、切分支、开机时盘没挂上）：挂起——不落删除、清单照留，回来之后按哈希对账。
//
// 入口（都同步返回、绝不抛）：noteWrites / noteUserWrite / noteUnknownWrite / noteSessionWorking、监听回调。
import path from 'node:path';
import { promises as fsp, existsSync, readdirSync, statSync } from 'node:fs';
import { pathKey, within, samePath } from '../paths.mjs';
import { readSpaces, spaceFor } from '../spaces.mjs';
import { busTap, busPublish } from '../../runtime/bus.mjs';
import { getDriver, collabDrivers } from '../drivers.mjs';
import { collectRuns } from '../presence.mjs';
import { hashFileSync, isSelfWrite, isIndexName, readEditor, applyStampSync } from './stamp.mjs';
import { ledgerOf, appendEntry, patchEntry, setFileMeta, entriesAfter, touchLedger } from './ledger.mjs';
import { watchDir, unwatchDir, isWatching, relOk, toRel } from './watch.mjs';
import { decide, canStamp, readiness, tagOf, WAIT_CAP_MS } from './attrib.mjs';
import { verifyMemoryDir } from './dir.mjs';

export const MEMORY_EVENT = 'collab.memory';
export { QUIET_MS, CHURN_MAX_MS, WAIT_CAP_MS, COVER_SLACK_MS, decide, canStamp, inferFrom, readiness } from './attrib.mjs';
export const CLAIM_WAIT_MS = WAIT_CAP_MS;       // 老名字（等会话的上限现在统一 30 分钟）
export const UNCLAIMED_WAIT_MS = WAIT_CAP_MS;
export const RECENT_MS = 10_000;            // 「刚收工」表留多久（也用来在收工时触发定下检查）
export const RAW_RECENT_MS = 5_000;         // 变化那一刻往前多少秒内收工的也算候选
export const SETTLED_KEEP_MS = 30 * 60_000; // 定下后的判定材料留多久（迟到的回执用）；重启后停机期间的变化也只在启动后这么久内认
export const LATE_HASH_MS = 5_000;          // 即时回执收下时比事件时刻晚这么多以上：不算哈希（只作参考）
export const FILE_FRESH_MS = 5_000;         // 收下时盘上这份已经写下这么久以上：迟到的投递或重放，不是它刚写的 → 不算哈希
export const AFTER_EVENT_SLACK_MS = 1_000;  // 盘上这份比回执的事件时刻晚写下这么多以上：工具写完后又被人改过 → 不算哈希
export const LATE_MATCH_MS = 2_000;         // 迟到的即时回执的事件时刻离那次变化不超过这么多，才拿来重判（真该补记的几乎重合）
export const WORKING_TTL_MS = 2 * 60 * 60_000;
const SNAP_MS = 200;
const CHECK_MS = 2000;
const MAX_FILES_PER_RECEIPT = 200;          // 一次回执最多收 200 个路径（再多的不收：没有哪一轮会合理地一次改这么多篇记忆）
const MAX_DIR_EXPAND = 500;
const DIR_CLAIM_MS = 15_000;
const INSTANT_VIAS = new Set(['hook', 'op', 'save', 'tool']);
const VIAS = new Set(['hook', 'turn', 'event', 'op', 'save', 'tool']);
const BUSY = new Set(['working', 'background']);
const LIVE_STATES = new Set(['running', 'background']);   // 卡着用户的（needs-you）不算在跑、也不进候选
const WALK_FILES = 5000;
const WIN = process.platform === 'win32';
const fk = (rel) => (WIN ? String(rel).toLowerCase() : String(rel));

const defaults = {
  now: () => Date.now(),
  // 在跑表（presence.collectRuns，同步、不发请求）：[{ agent, sessionId, cwd, state }]
  liveRuns: (ctx) => collectRuns(ctx, collabDrivers(ctx)),
  // 某个会话此刻在不在干活：驱动的 state（第 3 期约定，同步不发请求）
  sessionState: (ctx, agent, sid) => { const d = getDriver(agent); return d && typeof d.state === 'function' ? d.state(ctx, sid) : 'idle'; },
  sessionCwd: (ctx, agent, sid) => { const d = getDriver(agent); return d && typeof d.sessionCwd === 'function' ? d.sessionCwd(ctx, sid) : ''; },
  stamp: (abs, o) => applyStampSync(abs, o),
  onSettled: () => {},     // index.mjs 挂体检
  watch: true,
};
let deps = { ...defaults };
/** 测试 / 内部用：换掉依赖（只覆盖给了的）。 */
export function _setJournalDeps(partial = {}) { deps = { ...deps, ...partial }; }

const states = new Map();      // id → st
// 在途的异步活（对账、重扫、定下）：测试在删临时目录之前等它们跑完（_journalInflight / index 的 _settleMemory）
const inflight = new Set();
function track(p) { inflight.add(p); p.then(() => inflight.delete(p), () => inflight.delete(p)); return p; }
const recentEnded = new Map(); // ctx.key → Map(ref → endedAt)
const working = new Map();     // ctx.key|ref → { at, cwd }（noteSessionWorking 报来的、在跑的）

const idOf = (ctx, dir) => `${ctx?.dataDir || ''}|${pathKey(dir)}`;
const refOf = (agent, sid) => `${agent}:${sid || 'new'}`;
const uniq = (a) => [...new Set(a)];

/** 这个账号已钉住的记忆目录：[{ dir, spacePath }]（同一个目录可能出现两次：两个空间钉了它）。 */
export function pinnedDirs(ctx) {
  try {
    return readSpaces(ctx)
      .filter((s) => s.memoryDir && s.memorySource && s.memorySource !== 'conflict')
      .map((s) => ({ dir: path.resolve(s.memoryDir), spacePath: s.path }));
  } catch { return []; }
}

// —— 清单（按篇键查；盘上写法另记）——
function buildNames(st) { st.names = new Map(Object.keys(st.ledger.files).map((r) => [fk(r), r])); }
const metaOf = (st, rel) => { const r = st.names.get(fk(rel)); return r ? st.ledger.files[r] || null : null; };
function setMeta(st, rel, meta) {
  const old = st.names.get(fk(rel));
  if (old && old !== rel) setFileMeta(st.ledger, old, null);
  if (meta) { setFileMeta(st.ledger, rel, meta); st.names.set(fk(rel), rel); }
  else { setFileMeta(st.ledger, rel, null); st.names.delete(fk(rel)); }
}
const hmeta = (h, extra = {}) => ({ hash: h.hash, size: h.size, mtime: Math.floor(h.mtime), ...extra });

// 盘上的写法（Windows 上回执路径的大小写可能和盘上不同）：清单里有就用清单的，否则逐段在盘上找
function canonRel(st, rel) {
  const hit = st.names.get(fk(rel));
  if (hit) return hit;
  if (!WIN) return rel;
  const out = [];
  let cur = st.dir;
  for (const part of rel.split('/')) {
    let name = part;
    try { name = readdirSync(cur).find((n) => n.toLowerCase() === part.toLowerCase()) || part; } catch {}
    out.push(name);
    cur = path.join(cur, name);
  }
  return out.join('/');
}

function stateFor(ctx, dir, spacePath) {
  // 成员：建监听状态之前复核真实落点（钉住之后目录可能被换成联接；按目录缓存 10 秒）
  if (ctx && ctx.sandbox && !verifyMemoryDir(ctx, { dir, space: { path: spacePath || '' } })) return null;
  const id = idOf(ctx, dir);
  let st = states.get(id);
  if (st) { st.ctx = ctx; if (spacePath) st.spaces.add(spacePath); startWatch(st); return st; }
  const ledger = ledgerOf(ctx, dir);
  if (!ledger) return null;
  // bornAt / bootSeq：这个状态（≈ 这个进程）开始时的时刻与台账序号——迟到回执的回退路径只认在它之前定下的条目
  st = { id, ctx, dir: path.resolve(dir), spaces: new Set(spacePath ? [spacePath] : []), ledger, names: null, pending: new Map(), settled: new Map(),
    bornAt: deps.now(), bootSeq: ledger.seq || 0, dirClaims: [], unsafeNoted: new Map(), ready: false, scanning: null, timer: null, settling: null, watching: false, hadWatch: false, suspended: false };
  buildNames(st);
  restorePending(st);
  states.set(id, st);
  startWatch(st);
  st.scanning = track(initialScan(st).catch((e) => console.warn('[collab] 记忆目录对账出错：', e?.message || e)).finally(() => { st.ready = true; st.scanning = null; if (st.pending.size) schedule(st); }));
  return st;
}

function startWatch(st) {
  // 监听层可能已经把它撤了（超过上限撤最久没动静的）：问一下真的还挂着没有
  if (st.watching && !isWatching(st.id)) st.watching = false;
  if (st.watching || !deps.watch) return;
  const ok = watchDir(st.id, st.dir, (rel) => {
    if (states.get(st.id) !== st) return;
    if (rel === null) { resync(st); return; }
    addPending(st, canonRel(st, rel), null, true);
  }, (rel) => { if (states.get(st.id) === st) captureRuns(st, rel === null ? null : canonRel(st, rel)); });
  st.watching = !!ok;
  if (!ok) return;
  // 重新挂上（被撤过 / 目录回来了）：期间可能漏了变化，按哈希对一遍账
  if (st.ready && (st.hadWatch || st.suspended)) { st.suspended = false; resync(st); }
  st.hadWatch = true;
}

// —— 在跑表、刚收工、noteSessionWorking 的表 ——

function spaceMatch(st, cwd) {
  try {
    const s = cwd ? spaceFor(st.ctx, cwd) : null;
    return !!s && [...st.spaces].some((p) => samePath(p, s.path));
  } catch { return false; }
}

function liveIndex(st) {
  const idx = new Map();   // ref → { state, cwd }
  let list = [];
  try { list = deps.liveRuns(st.ctx) || []; } catch { list = []; }
  for (const r of list) if (r && r.agent) idx.set(refOf(r.agent, r.sessionId), { state: r.state || 'running', cwd: r.cwd || '' });
  const key = st.ctx?.key || '';
  const now = deps.now();
  for (const [k, w] of working) {
    if (!k.startsWith(key + '|')) continue;
    if (now - w.at > WORKING_TTL_MS) { working.delete(k); continue; }
    const ref = k.slice(key.length + 1);
    if (!idx.has(ref)) idx.set(ref, { state: 'running', cwd: w.cwd || sessionCwdOf(st, ref) });
  }
  return idx;
}

function sessionCwdOf(st, ref) {
  const i = ref.indexOf(':');
  try { return String(deps.sessionCwd(st.ctx, ref.slice(0, i), ref.slice(i + 1)) || ''); } catch { return ''; }
}

/** 这个空间里此刻在跑的（不含卡着用户的）。 */
function runsInSpace(st, idx = liveIndex(st)) {
  const out = [];
  for (const [ref, r] of idx) if (LIVE_STATES.has(r.state) && spaceMatch(st, r.cwd)) out.push(ref);
  return out;
}

function recentInSpace(st, windowMs = RECENT_MS) {
  const m = recentEnded.get(st.ctx?.key);
  if (!m) return [];
  const now = deps.now();
  const out = [];
  for (const [ref, at] of m) {
    if (now - at > RECENT_MS) { m.delete(ref); continue; }
    if (now - at > windowMs) continue;
    if (spaceMatch(st, sessionCwdOf(st, ref))) out.push(ref);
  }
  return out;
}

function busyRef(st, ref, idx) {
  const w = working.get(`${st.ctx?.key || ''}|${ref}`);
  if (w && deps.now() - w.at <= WORKING_TTL_MS) return true;
  const r = idx.get(ref);
  if (r && r.state === 'needs-you') return false;   // 卡着用户的不算在跑
  if (r && LIVE_STATES.has(r.state)) return true;
  const i = ref.indexOf(':');
  const agent = ref.slice(0, i), sid = ref.slice(i + 1);
  if (!agent || !sid || sid === 'new') return false;
  try { return BUSY.has(deps.sessionState(st.ctx, agent, sid)); } catch { return false; }
}

// 有收工事件：只给有已钉住目录（有状态）的账号记，表有上界
function noteEnded(key, ref) {
  if (![...states.values()].some((st) => st.ctx?.key === key)) return;
  let m = recentEnded.get(key);
  if (!m) { m = new Map(); recentEnded.set(key, m); }
  m.delete(ref);
  m.set(ref, deps.now());
  while (m.size > 200) m.delete(m.keys().next().value);
  while (recentEnded.size > 200) recentEnded.delete(recentEnded.keys().next().value);
  for (const st of states.values()) if (st.ctx?.key === key && st.pending.size) schedule(st);
}

const END_OF = {
  'run.end': (o) => ['claude', o.sessionId],
  'agy.run': (o) => (o.live === false ? ['agy', o.sessionId] : null),
  'codex.run': (o) => (o.live === false ? ['codex', o.sessionId] : null),
  'dimensio.run': (o) => (o.live === false ? ['dimensio', o.sessionId] : null),
};
busTap((key, obj) => {
  try {
    const f = obj && END_OF[obj.type];
    if (!f) return;
    const hit = f(obj);
    if (!hit || !hit[1]) return;
    noteEnded(key, refOf(hit[0], hit[1]));
  } catch {}
});

/**
 * 不在各家在跑表里的轮（Claude 的无头轮：定时任务、插件代跑）自己报「在跑 / 收工了」。ref = '<agent>:<会话 id>'。
 * 归属判定里「这个会话还在不在跑」除了问驱动也认这张表；working:false 等同一次收工事件。表有上界（1000）、带过期（2 小时）。
 * opts.cwd（可省）：这一轮的工作目录（判它在不在某个协作空间里，推断候选用；不给就问驱动的 sessionCwd）。同步、不抛。
 */
export function noteSessionWorking(ctx, ref, isWorking, opts = {}) {
  try {
    if (!ctx || !ctx.key || typeof ref !== 'string' || !/^[a-z][a-z0-9-]{1,15}:[A-Za-z0-9_-]{1,100}$/.test(ref)) return;
    const k = `${ctx.key}|${ref}`;
    if (isWorking) {
      working.delete(k);
      working.set(k, { at: deps.now(), cwd: opts && typeof opts.cwd === 'string' ? opts.cwd : '' });
      while (working.size > 1000) working.delete(working.keys().next().value);
    } else {
      working.delete(k);
      noteEnded(ctx.key, ref);
    }
  } catch {}
}

// —— 变化那一刻 ——

function runsNow(st) {
  const now = deps.now();
  if (st.snap && now - st.snap.at < SNAP_MS) return st.snap;
  const live = runsInSpace(st);
  st.snap = { at: now, live, cands: uniq([...live, ...recentInSpace(st, RAW_RECENT_MS)]) };
  return st.snap;
}

/** 一次变化（监听的原始事件或即时回执）：lastAt、候选（并集）、waitFor（最后一次变化那一刻在跑的）。rel = null：说不清是哪篇。 */
function captureRuns(st, rel, at) {
  try {
    const s = runsNow(st);
    if (rel === null) { st.rawAll = { at: deps.now(), ...s }; return; }
    const p = pendingOf(st, rel);
    for (const r of s.cands) p.cands.add(r);
    p.waitFor = new Set(s.live);
    p.lastAt = Math.max(p.lastAt, Number.isFinite(at) ? at : deps.now());
  } catch {}
}

// claims：即时 + 轮末两种回执合在一起（只读、不可枚举；给老代码与测试看，判定只看 instant / turn）
function newPending(rel, now, init = {}) {
  const p = { rel, firstAt: now, lastAt: now, instant: [], turn: [], cands: new Set(), waitFor: new Set(), ...init };
  Object.defineProperty(p, 'claims', { get() { return [...this.instant, ...this.turn].sort((a, b) => a.at - b.at); }, enumerable: false });
  return p;
}

function pendingOf(st, rel) {
  const k = fk(rel);
  let p = st.pending.get(k);
  if (!p) {
    const now = deps.now();
    p = newPending(rel, now);
    // 刚有过一次「说不清是哪篇」的原始事件：那一刻的候选也算给它
    if (st.rawAll && now - st.rawAll.at < 5_000) { for (const r of st.rawAll.cands) p.cands.add(r); p.waitFor = new Set(st.rawAll.live); }
    // 文件夹级回执还在有效期里、这篇在那个文件夹下：算它一条（没有哈希 = 参考：时刻覆盖最后一次变化时只给出不确定的 by，见 decide 第 3 条）
    for (const dc of st.dirClaims) if (dc.until >= now && (!dc.prefix || fk(rel).startsWith(fk(dc.prefix) + '/'))) p.instant.push({ ...dc.claim });
    st.pending.set(k, p);
  }
  return p;
}

function addPending(st, rel, claim, quiet = false) {
  const fresh = !st.pending.has(fk(rel));
  const p = pendingOf(st, rel);
  // 一篇的待定项是被回执建出来的（没看到过别的变化）：按回执的时刻算（轮末回执是收工时刻，即时回执是事件时刻），不按回执到达的时刻
  if (fresh && claim && Number.isFinite(claim.at)) { p.firstAt = Math.min(p.firstAt, claim.at); p.lastAt = Math.min(p.lastAt, claim.at); }
  if (!quiet) p.lastAt = Math.max(p.lastAt, deps.now());
  if (claim) {
    if (INSTANT_VIAS.has(claim.via)) p.instant.push(claim); else p.turn.push(claim);
    savePending(st);
  }
  schedule(st);
}

function schedule(st) {
  if (st.timer || states.get(st.id) !== st) return;
  st.timer = setTimeout(() => { st.timer = null; check(st); }, CHECK_MS);
  st.timer.unref?.();
}

// —— 待定项落盘（带回执的才存；重启后还原，回执仍要等那些会话的状态）——
const toJson = (p) => ({ rel: p.rel, firstAt: p.firstAt, lastAt: p.lastAt, instant: p.instant.slice(-20), turn: p.turn.slice(-20), cands: [...p.cands].slice(0, 20), waitFor: [...p.waitFor].slice(0, 20) });
// 落盘时才现算（ledger.mjs 的 pendingFn）：每条回执只排一次去抖的落盘，不在热路径上拼整份
function pendingJson(st) {
  const out = {};
  let n = 0;
  for (const [k, p] of st.pending) {
    if (!p.instant.length && !p.turn.length) continue;
    if (++n > 500) break;
    out[k] = toJson(p);
  }
  return out;
}
function savePending(st) {
  st.ledger.pendingFn = () => pendingJson(st);
  touchLedger(st.ledger);
}
function restorePending(st) {
  const raw = st.ledger.pending || {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v.rel !== 'string' || !relOk(v.rel)) continue;
    const arr = (a) => (Array.isArray(a) ? a.filter((c) => c && typeof c === 'object' && Number.isFinite(c.at) && VIAS.has(c.via)) : []);
    st.pending.set(k, newPending(v.rel, deps.now(), { firstAt: Number(v.firstAt) || deps.now(), lastAt: Number(v.lastAt) || deps.now(), instant: arr(v.instant), turn: arr(v.turn),
      cands: new Set(Array.isArray(v.cands) ? v.cands.map(String) : []), waitFor: new Set(Array.isArray(v.waitFor) ? v.waitFor.map(String) : []) }));
  }
}

// —— 对账 ——

async function walk(dir) {
  const out = [];
  let queue = [{ abs: dir, rel: '' }];
  for (let depth = 0; depth < 3 && queue.length && out.length < WALK_FILES; depth++) {
    const next = [];
    for (const { abs, rel } of queue) {
      let ents;
      try { ents = await fsp.readdir(abs, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) next.push({ abs: path.join(abs, e.name), rel: r });
        else if (e.isFile() && relOk(r)) out.push(r);
      }
    }
    queue = next;
  }
  return out;
}

const absOf = (st, rel) => path.join(st.dir, ...rel.split('/'));
const yieldNow = () => new Promise((r) => setImmediate(r));   // 让一让事件循环（不用 unref 的定时器：测试 await 它时不能让进程以为没事可做）

// 监听开起来之后对一次账：盘上 vs 落盘的清单。台账本来就有（persisted）→ 差异按「停机期间的变化」记（at = 发现的时刻，
// 文件自己的修改时刻另存 mtime）；第一次 → 只建清单。正在 pending 里的篇不管。目录不在：挂起，什么都不记。
async function initialScan(st) {
  // 目录还不在（台账是新的也一样）：挂起——之后目录出现、第一次挂上监听（或下一次查）时对一次账，空档里出现的文件照常进台账
  // （bridge 自己建的骨架 MEMORY.md 由 adoptFile 直接写进清单，对账时哈希相同、不出条目）
  if (!existsSync(st.dir)) { st.suspended = true; return; }
  if (!stillAllowed(st)) return;
  const alive = () => states.get(st.id) === st;
  const rels = await walk(st.dir);
  if (!alive()) return;
  if (!existsSync(st.dir)) { st.suspended = true; return; }
  const seen = new Set(rels.map(fk));
  const offline = [];
  let i = 0;
  for (const rel of rels) {
    if (++i % 50 === 0) { await yieldNow(); if (!alive()) return; }
    if (st.pending.has(fk(rel))) continue;
    const h = hashFileSync(absOf(st, rel), st.dir, { allowRootLink: !st.ctx?.sandbox });
    if (h.missing || h.unsafe) continue;
    const prev = metaOf(st, rel);
    if (prev && prev.hash === h.hash) { if (st.names.get(fk(rel)) !== rel) setMeta(st, rel, prev); continue; }
    if (st.ledger.persisted) offline.push({ rel, op: prev ? 'modify' : 'create', h });
    else setMeta(st, rel, hmeta(h, { by: null, at: Math.floor(h.mtime), session: null, sure: false, via: '', claimed: h.text !== undefined && !isIndexName(rel) ? readEditor(h.text) : '' }));
  }
  for (const r of Object.keys(st.ledger.files)) {
    if (seen.has(fk(r)) || st.pending.has(fk(r))) continue;
    if (st.ledger.persisted) offline.push({ rel: r, op: 'delete', h: null });
    else setMeta(st, r, null);
  }
  const now = deps.now();
  const changes = [];
  for (const o of offline) {
    const claimed = o.h && o.h.text !== undefined && !isIndexName(o.rel) ? readEditor(o.h.text) : '';
    appendEntry(st.ledger, { at: now, file: o.rel, op: o.op, by: null, via: 'offline', sure: false, ...(o.h ? { mtime: Math.floor(o.h.mtime) } : {}), ...(claimed ? { claimed } : {}), ...(o.h ? { hash: o.h.hash, size: o.h.size } : {}) });
    setMeta(st, o.rel, o.h ? hmeta(o.h, { by: null, at: now, session: null, sure: false, via: 'offline', claimed }) : null);
    changes.push({ file: o.rel, op: o.op, by: null, sure: false });
  }
  if (changes.length) publish(st, changes);
}

// 监听说不清是哪篇：盘上和清单逐篇比，有出入的都当作一次变化进 pending（定下时没变的自然丢掉）。目录不在：挂起。
function resync(st) { return track(resyncNow(st)); }
async function resyncNow(st) {
  try {
    if (!existsSync(st.dir)) { st.suspended = true; return; }
    if (!stillAllowed(st)) return;
    const rels = new Set([...(await walk(st.dir)), ...Object.keys(st.ledger.files)]);
    if (states.get(st.id) !== st) return;
    for (const rel of rels) addPending(st, rel, null, true);
  } catch {}
}

// —— 定下 ——

// 成员：定下、盖章、对账、重扫之前再复核一次记忆目录的真实落点（verifyMemoryDir 有 10 秒缓存，便宜）；不过就整个停掉这个目录的状态
function stillAllowed(st) {
  if (!st.ctx || !st.ctx.sandbox) return true;
  const sp = [...st.spaces][0] || '';
  if (verifyMemoryDir(st.ctx, { dir: st.dir, space: { path: sp } })) return true;
  stopState(st);
  return false;
}

/** 查一次：能定下的定下，其余等下一次。返回这一次的定下流程（测试等它）。 */
function check(st) {
  if (states.get(st.id) !== st) return Promise.resolve();
  if (st.settling || !st.ready) { schedule(st); return st.settling || st.scanning || Promise.resolve(); }
  if (!existsSync(st.dir)) { st.suspended = true; if (st.pending.size) schedule(st); return Promise.resolve(); }   // 挂起：等目录回来
  if (!stillAllowed(st)) return Promise.resolve();
  if (st.suspended) { st.suspended = false; startWatch(st); resync(st); }
  const now = deps.now();
  const ready = [];
  let idx = null;
  const busy = (ref) => { if (idx === null) idx = liveIndex(st); return busyRef(st, ref, idx); };
  for (const [k, p] of st.pending) {
    const r = readiness(p, now, busy);
    if (!r.ready) continue;
    if (r.capped) p.capped = true;   // 等到上限才定下的：只记在日志说明里，不当反证
    ready.push(k);
  }
  if (ready.length) {
    st.settling = track(settleBatch(st, ready).catch((e) => console.warn('[collab] 记忆变化定不下来：', e?.message || e)).finally(() => { st.settling = null; if (st.pending.size) schedule(st); }));
    return st.settling;
  }
  if (st.pending.size) schedule(st);
  return Promise.resolve();
}

// 「没读、没盖章」的说明：同一篇 30 分钟一次；一个目录 30 分钟最多 20 条（2500 个名字像 .md 的目录不会把台账刷满）；表有上界
const UNSAFE_PER_WINDOW = 20;
function noteUnsafe(st, rel, reason, by) {
  const now = deps.now();
  const k = fk(rel);
  const last = st.unsafeNoted.get(k) || 0;
  if (now - last < SETTLED_KEEP_MS) return;
  if (!st.unsafeWindow || now - st.unsafeWindow.at > SETTLED_KEEP_MS) st.unsafeWindow = { at: now, n: 0 };
  if (st.unsafeWindow.n >= UNSAFE_PER_WINDOW) return;
  st.unsafeWindow.n++;
  st.unsafeNoted.delete(k);
  st.unsafeNoted.set(k, now);
  while (st.unsafeNoted.size > 500) st.unsafeNoted.delete(st.unsafeNoted.keys().next().value);
  appendEntry(st.ledger, { at: now, file: rel, op: metaOf(st, rel) ? 'modify' : 'create', by: by || null, via: 'watch', sure: false, note: `没读、没盖章：路径上有联接 / 符号链接、不是普通文件或出了记忆目录（${reason}）` });
}

function remember(st, rel, rec) {
  st.settled.delete(fk(rel));
  st.settled.set(fk(rel), rec);
  const now = deps.now();
  for (const [k, r] of st.settled) { if (now - r.at > SETTLED_KEEP_MS || st.settled.size > 2000) st.settled.delete(k); else break; }
}

const hasReceipts = (p) => p.instant.length > 0 || p.turn.length > 0;

// Windows：盘上这篇现在的写法（只改了大小写的改名靠它认出来）；找不到回 ''
function diskCase(st, rel) {
  if (!WIN) return rel;
  const out = [];
  let cur = st.dir;
  for (const part of rel.split('/')) {
    let name = '';
    try { name = readdirSync(cur).find((n) => n.toLowerCase() === part.toLowerCase()) || ''; } catch { name = ''; }
    if (!name) return '';
    out.push(name);
    cur = path.join(cur, name);
  }
  return out.join('/');
}

async function settleBatch(st, keys) {
  const alive = () => states.get(st.id) === st;
  if (!existsSync(st.dir)) { st.suspended = true; return; }
  const items = [];
  let i = 0;
  for (const k of keys) {
    const p = st.pending.get(k);
    st.pending.delete(k);
    if (!p) continue;
    if (++i % 50 === 0) { await yieldNow(); if (!alive()) return; }
    let rel = p.rel;
    const abs = absOf(st, rel);
    const h = hashFileSync(abs, st.dir, { allowRootLink: !st.ctx?.sandbox });
    if (h.unsafe) { noteUnsafe(st, rel, h.unsafe, (p.instant[0] || p.turn[0] || {}).agent); continue; }
    const prev = metaOf(st, rel);
    const prevRel = st.names.get(fk(rel)) || '';
    const exists = !h.missing;
    // bridge 自己写的（盖章、骨架）：没有回执就吞掉；有回执的照常往下走——清单已经是这份，会进「迟到的回执」（记上也改过）
    if (exists && isSelfWrite(abs, h.hash) && !hasReceipts(p)) { setMeta(st, prevRel || rel, { ...(prev || {}), ...hmeta(h) }); continue; }
    // Windows 上只改了大小写的改名：清单里还是老写法、盘上已是新写法、内容没变 → 出一条改名
    if (WIN && exists && prev && prevRel) {
      const real = diskCase(st, rel);
      if (real && real !== prevRel && real.toLowerCase() === prevRel.toLowerCase()) {
        if (h.hash === prev.hash) {
          // 谁改的名：有带哈希、钉住这一版的即时回执就记它（确定），否则 by 空；内容没变，不盖章、回执也不再拿去当迟到的
          const dec = decide({ H: h.hash, lastAt: p.lastAt, instant: p.instant, turn: [], cands: [], claimed: '', prevClaimed: '' });
          const pin = dec.pinned ? dec : null;
          appendEntry(st.ledger, { at: p.lastAt, file: real, op: 'rename', from: prevRel, by: pin ? pin.by : null, ...(pin && pin.session ? { session: pin.session } : {}), ...(pin && pin.sub ? { sub: pin.sub } : {}),
            via: pin ? pin.via : 'watch', sure: !!pin, ...(pin && pin.origin ? { origin: pin.origin } : {}), hash: h.hash, size: h.size });
          setMeta(st, real, { ...prev });
          publish(st, [{ file: real, op: 'rename', from: prevRel, by: pin ? pin.by : null, sure: !!pin }]);
          continue;
        }
        rel = real; p.rel = real;
      }
    }
    let op = null;
    if (exists && !prev) op = 'create';
    else if (!exists && prev) op = 'delete';
    else if (exists && prev && h.hash !== prev.hash) op = 'modify';
    if (!op) { if (hasReceipts(p)) late(st, p, exists ? h : null); continue; }
    items.push({ rel, abs, h: exists ? h : null, prev, op, p });
  }
  if (!alive()) return;
  // 一删一建、内容相同 → 改名
  for (const d of items) {
    if (d.op !== 'delete' || !d.prev) continue;
    const c = items.find((x) => x.op === 'create' && !x.from && x.h && x.h.hash === d.prev.hash);
    if (!c) continue;
    c.op = 'rename'; c.from = d.rel; d.skip = true; c.prev = d.prev;
    c.p = newPending(c.rel, deps.now(), { instant: [...c.p.instant, ...d.p.instant], turn: [...c.p.turn, ...d.p.turn], firstAt: Math.min(c.p.firstAt, d.p.firstAt), lastAt: Math.max(c.p.lastAt, d.p.lastAt), cands: new Set([...c.p.cands, ...d.p.cands]), waitFor: new Set([...c.p.waitFor, ...d.p.waitFor]), capped: !!(c.p.capped || d.p.capped) });
  }
  if (!stillAllowed(st)) return;
  const now = deps.now();
  const changes = [];
  const stamps = [];
  for (const it of items) {
    if (it.skip) { setMeta(st, it.rel, null); continue; }
    const note = !isIndexName(it.rel);
    const claimed = it.h && it.h.text !== undefined && note ? readEditor(it.h.text) : '';
    const prevClaimed = it.op === 'create' ? '' : (it.prev ? String(it.prev.claimed || '') : '');
    const m = { H: it.h ? it.h.hash : null, lastAt: it.p.lastAt, instant: it.p.instant, turn: it.p.turn, cands: [...it.p.cands], claimed, prevClaimed };
    const dec = decide(m);
    const at = it.p.lastAt;
    const entry = appendEntry(st.ledger, {
      at, file: it.rel, op: it.op, ...(it.from ? { from: it.from } : {}), by: dec.by, ...(dec.session ? { session: dec.session } : {}), ...(dec.sub ? { sub: dec.sub } : {}),
      via: dec.via, sure: dec.sure, ...(dec.origin ? { origin: dec.origin } : {}), ...(dec.candidates ? { candidates: dec.candidates } : {}), ...(dec.contested ? { contested: dec.contested } : {}),
      ...(claimed ? { claimed } : {}), ...(it.h ? { hash: it.h.hash, size: it.h.size } : {}), ...(it.p.capped ? { note: '等会话收工等到了上限（30 分钟）才定下' } : {}),
    });
    if (it.from) setMeta(st, it.from, null);
    if (it.op === 'delete') setMeta(st, it.rel, null);
    else setMeta(st, it.rel, hmeta(it.h, { by: dec.by, at, session: dec.session, sure: dec.sure, via: dec.via, claimed }));
    changes.push({ file: it.rel, op: it.op, by: dec.by, sure: dec.sure, ...(it.from ? { from: it.from } : {}) });
    if (entry) remember(st, it.rel, { seq: entry.seq, op: it.op, H: m.H, lastAt: m.lastAt, instant: m.instant.filter((c) => !c.dir), turn: [...m.turn], cands: m.cands, prevClaimed, at: now, sure: dec.sure, tag: dec.session || (dec.by === 'user' ? 'user' : '') });
    // 改名 / 移动（内容没变）：只记谁动的，不盖章
    if (entry && it.op !== 'delete' && it.op !== 'rename' && note && it.h && it.h.text !== undefined && canStamp(dec)) stamps.push({ rel: it.rel, abs: it.abs, hash: it.h.hash, by: dec.by, at, seq: entry.seq });
  }
  savePending(st);
  if (changes.length) publish(st, changes);
  for (const s of stamps) doStamp(st, s);
  if (changes.length) { try { deps.onSettled(st.ctx, st.dir, changes); } catch {} }
}

function doStamp(st, s) {
  if (states.get(st.id) !== st || !stillAllowed(st)) return;
  let r;
  try { r = deps.stamp(s.abs, { expectHash: s.hash, by: s.by, at: s.at, root: st.dir, allowRootLink: !st.ctx?.sandbox }); } catch (e) { r = { ok: false, changed: false, reason: String(e?.message || e) }; }
  if (r && r.changed) {
    patchEntry(st.ledger, s.seq, { stamped: true });
    const m = metaOf(st, s.rel);
    if (m) setMeta(st, s.rel, { ...m, hash: r.hash, ...(r.size ? { size: r.size } : {}), claimed: s.by });
    const rec = st.settled.get(fk(s.rel));
    if (rec) { rec.H = r.hash; rec.prevClaimed = s.by; }
  } else if (r && !r.ok) patchEntry(st.ledger, s.seq, { stamped: false, stampError: String(r.reason || '').slice(0, 120) });
}

// 这篇在台账里最新的一条（没有 → null）
function latestEntry(st, rel) {
  for (let i = st.ledger.log.length - 1; i >= 0; i--) { const e = st.ledger.log[i]; if (fk(e.file) === fk(rel)) return e; }
  return null;
}

// 判定材料没了（bridge 重启过 / 超过 30 分钟）：回退到清单与这篇的最后一条日志——哈希一致才认。
// 只认这个进程开始之前定下的条目（seq <= bootSeq；这个进程里定下、材料过期了的不复活）；停机期间的变化（offline）只在启动后 30 分钟内认。
// 那次变化的时刻：日志的 mtime（offline 条目是文件自己的修改时刻），没有就用 at。候选取原条的 candidates；上一版的自称不知道。
function fallbackRec(st, rel, H) {
  const meta = metaOf(st, rel);
  if (!meta || meta.hash !== H) return null;
  const entry = latestEntry(st, rel);
  if (!entry) return null;
  const offline = entry.via === 'offline';
  if (offline ? deps.now() - st.bornAt > SETTLED_KEEP_MS : !(entry.seq <= st.bootSeq)) return null;
  const changeAt = Number(entry.mtime) || Number(entry.at) || 0;
  return { seq: entry.seq, op: entry.op === 'delete' ? 'modify' : entry.op, H, lastAt: changeAt, instant: [], turn: [], cands: Array.isArray(entry.candidates) ? entry.candidates.slice() : [],
    prevClaimed: undefined, at: deps.now(), sure: !!entry.sure && !offline, tag: entry.session || (entry.by === 'user' ? 'user' : '') };
}

// 迟到的回执：内容和清单一致，回执到的时候那次变化已经定下了。
//   带哈希的即时回执（不是文件夹级展开的）才能重判，而且同时满足：哈希 = 清单里现在这一版；事件时刻离那次变化不超过 2 秒；
//     指向的是这篇最新的一条、且那条不确定 → 带上它重判，钉住了就补记一条（fixes 指向原条）并补盖章（改名、删除不盖）。
//     原条已确定 → 只记进「也改过」（同样要前两条成立）。不满足的什么都不记。
//   轮末回执、没带哈希的即时回执：从不重判；会话在原条的 session / candidates 里才记进「也改过」，否则丢（三天后「碰了一下」不会记到它头上）。
function late(st, p, h) {
  if (!p.instant.length && !p.turn.length) return;
  const H = h ? h.hash : null;
  const now = deps.now();
  let rec = st.settled.get(fk(p.rel));
  if (rec && (now - rec.at > SETTLED_KEEP_MS || rec.H !== H)) rec = null;
  if (!rec) { rec = fallbackRec(st, p.rel, H); if (!rec) return; remember(st, p.rel, rec); }
  const last = latestEntry(st, p.rel);
  if (!last || last.seq !== rec.seq) return;
  const meta = metaOf(st, p.rel);
  const cur = meta ? meta.hash : null;
  const strong = p.instant.filter((c) => !c.dir && c.hash !== undefined && c.hash === H && c.hash === cur && Number.isFinite(c.at) && Math.abs(c.at - rec.lastAt) <= LATE_MATCH_MS);
  const known = new Set([last.session, ...(Array.isArray(last.candidates) ? last.candidates : [])].filter(Boolean));
  const weak = uniq([...p.turn, ...p.instant.filter((c) => c.hash === undefined)].map(tagOf)).filter((t) => known.has(t));
  const self = rec.tag || last.session || '';
  const addContested = (tags) => {
    const had = Array.isArray(last.contested) ? last.contested : [];
    const add = uniq(tags).filter((t) => t !== self && !had.includes(t));
    if (add.length) patchEntry(st.ledger, last.seq, { contested: [...had, ...add].slice(0, 8) });
  };
  if (rec.sure || !strong.length) { addContested([...strong.map(tagOf), ...weak]); return; }
  rec.instant.push(...strong);
  const note = !isIndexName(p.rel);
  const claimed = h && h.text !== undefined && note ? readEditor(h.text) : '';
  const dec = decide({ H, lastAt: rec.lastAt, instant: rec.instant, turn: rec.turn, cands: rec.cands, claimed, prevClaimed: rec.prevClaimed });
  if (!dec.pinned) { addContested(weak); return; }   // 只有认不出是谁的钉住：不改判
  const entry = appendEntry(st.ledger, {
    at: now, file: p.rel, op: rec.op, fixes: rec.seq, by: dec.by, ...(dec.session ? { session: dec.session } : {}), ...(dec.sub ? { sub: dec.sub } : {}),
    via: dec.via, sure: true, ...(dec.origin ? { origin: dec.origin } : {}), ...(dec.contested ? { contested: dec.contested } : {}),
    ...(claimed ? { claimed } : {}), ...(h ? { hash: h.hash, size: h.size } : {}),
  });
  if (!entry) return;
  rec.seq = entry.seq; rec.sure = true; rec.tag = dec.session || (dec.by === 'user' ? 'user' : '');
  if (meta) setMeta(st, st.names.get(fk(p.rel)) || p.rel, { ...meta, by: dec.by, session: dec.session, sure: true, via: dec.via, at: meta.at });
  publish(st, [{ file: p.rel, op: rec.op, by: dec.by, sure: true, fixes: entry.fixes }]);
  if (h && h.text !== undefined && rec.op !== 'delete' && rec.op !== 'rename' && note && canStamp(dec)) doStamp(st, { rel: p.rel, abs: absOf(st, p.rel), hash: h.hash, by: dec.by, at: rec.lastAt, seq: entry.seq });
}

function publish(st, changes) {
  try {
    for (const sp of st.spaces) busPublish(st.ctx.key, { type: MEMORY_EVENT, ws: pathKey(sp), dir: st.dir, rev: st.ledger.seq, changes: changes.slice(0, 50) });
  } catch {}
}

// —— 入口 ——

/**
 * 路径落在这个账号哪些已钉住的记忆目录里：[{ st, rel, kind: 'file' | 'dir' }]。
 * 'dir'：记忆目录里的一个文件夹（rel 是它的相对路径），或记忆目录本身 / 它的上级（rel 为 ''）——只有 allowDir（文件路由来的操作：
 * 改文件夹名、移动、删除、复制、解压）才认；轮末回执、钩子回执里出现目录路径直接丢（agy 的轮末会把这一轮改过的路径原样交上来，里面可能有目录）。
 * 文件夹按「现在是个目录」或「没有扩展名」认（改名 / 移走之后原路径已经不在了）。
 */
function locate(ctx, abs, allowDir) {
  const out = [];
  const seenDir = new Set();
  for (const { dir, spacePath } of pinnedDirs(ctx)) {
    let kind = '', rel = '';
    if (within(abs, dir) && !samePath(abs, dir)) {
      rel = toRel(path.relative(dir, abs));
      if (relOk(rel)) kind = 'file';
      else if (allowDir) {
        let isDir = false;
        try { isDir = statSync(abs).isDirectory(); } catch { isDir = !path.extname(abs); }
        if (isDir && !rel.split('/').some((x) => x.startsWith('.') || x === 'node_modules')) kind = 'dir';
      }
    } else if (allowDir && within(dir, abs)) {
      let isDir = false;
      try { isDir = statSync(abs).isDirectory(); } catch { isDir = !path.extname(abs); }
      if (isDir) { kind = 'dir'; rel = ''; }
    }
    if (!kind) continue;
    const st = stateFor(ctx, dir, spacePath);
    if (!st || seenDir.has(st.id + '|' + rel)) continue;
    seenDir.add(st.id + '|' + rel);
    out.push({ st, rel: kind === 'file' ? canonRel(st, rel) : rel, kind });
  }
  return out;
}

// 一条即时回执：当场算好这一刻的内容哈希（同步；读不了 / 路径不安全就不带哈希）。
// 收下的时刻比事件时刻晚 5 秒以上（迟到的投递）：这一刻的内容不一定是它写的那版 → 不带哈希，只作参考。
// 算哈希之前还要核对盘上这份是不是在它的事件时刻写下的（收下时算的是「此刻盘上的内容」——工具写完到回执收下之间
// 别人改过这篇，别人的内容就会被钉到回执方头上）。任一条成立就不带哈希：
//   事件的年龄 eventAge = deps.now() - 事件时刻（进程内不带时刻的回执是 0）> LATE_HASH_MS；
//   文件的年龄 fileAge = Date.now() - 盘上修改时刻 > FILE_FRESH_MS（迟到的投递或重放）；
//   eventAge - fileAge > AFTER_EVENT_SLACK_MS（盘上这份是工具写完 1 秒以后才写下的）。
// 文件的年龄用真实的 Date.now() 而不是 deps.now()：修改时刻在操作系统的钟上，两边得用同一个钟比（测试的假时钟只管事件时刻）。
// 文件不在（删除）没有修改时刻，只按事件的年龄。
// 文件路由（via op / save）是 bridge 自己做完操作当场同步报的，中间没有空档，不核对修改时刻——改名、移动、复制出来的文件
// 修改时刻本来就是旧的，核对会把用户自己的改名都降成不确定。
// 已知的退化：记忆目录在时钟与本机差得多的网络盘上时，hook / tool 回执都会降为参考（只会不确定，不会改错）。
function instantClaim(st, rel, base) {
  const eventAge = Number.isFinite(base.at) ? Math.max(0, deps.now() - base.at) : 0;
  if (eventAge > LATE_HASH_MS) return { ...base };
  const h = hashFileSync(absOf(st, rel), st.dir, { allowRootLink: !st.ctx?.sandbox });
  if (h.unsafe) return { ...base };
  if (h.missing) return { ...base, hash: null };
  if (!FILE_ROUTE_VIAS.has(base.via)) {
    const fileAge = Date.now() - Number(h.mtime);
    if (!Number.isFinite(fileAge) || fileAge > FILE_FRESH_MS || eventAge - fileAge > AFTER_EVENT_SLACK_MS) return { ...base };
  }
  return { ...base, hash: h.hash };
}
const FILE_ROUTE_VIAS = new Set(['op', 'save']);

// 文件夹级回执（只来自文件路由）：清单里与盘上这个文件夹下的 .md 都按这个来源记（dir 标记：不拿来改判已定下的条目）；
// 之后 15 秒内监听才报到的这个文件夹下的变化也算它的。盘上走一遍是同步的（封顶 500 篇），逐篇算哈希分批做、每 50 篇让一让事件循环。
// 已知代价（复核三记下、暂不改）：同步走目录那一段在 370 篇的目录上实测约 87 毫秒。
function dirClaim(st, prefix, base) {
  const now = deps.now();
  const claim = { ...base, dir: true };
  st.dirClaims = st.dirClaims.filter((d) => d.until >= now);
  st.dirClaims.push({ prefix, claim, until: now + DIR_CLAIM_MS });
  const under = (r) => !prefix || fk(r).startsWith(fk(prefix) + '/');
  const rels = new Set(Object.keys(st.ledger.files).filter(under));
  const root = prefix ? absOf(st, prefix) : st.dir;
  const stack = [{ abs: root, rel: prefix, depth: prefix ? prefix.split('/').length : 0 }];
  while (stack.length && rels.size < MAX_DIR_EXPAND) {
    const { abs, rel, depth } = stack.pop();
    let ents = [];
    try { ents = readdirSync(abs, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && depth + 1 < 3) stack.push({ abs: path.join(abs, e.name), rel: r, depth: depth + 1 });
      else if (e.isFile() && relOk(r)) rels.add(r);
    }
  }
  const list = [...rels].slice(0, MAX_DIR_EXPAND);
  if (!list.length) return 0;
  track((async () => {
    for (let i = 0; i < list.length; i++) {
      if (i && i % 50 === 0) { await yieldNow(); if (states.get(st.id) !== st) return; }
      const p = pendingOf(st, list[i]);
      p.lastAt = Math.max(p.lastAt, base.at);
      p.instant.push({ ...instantClaim(st, list[i], base), dir: true });
    }
    savePending(st);
    schedule(st);
  })());
  return list.length;
}

/**
 * 写入回执。agent = 写的那一家（claude / agy / codex / dimensio）；via = 'hook' | 'op' | 'save' | 'tool'（即时：收下时当场算内容哈希；'tool' = 别家扩展在工具完成那一刻报的）或 'turn' | 'event'（轮末）。
 * files：记忆目录里的 .md（字符串，或 { path, at? }：at = 这一篇的事件时刻，毫秒；没带用整条的 at，再没有用收下的时刻；
 * 即时回执收下时比事件时刻晚 5 秒以上就不算哈希、只作参考）；文件夹（或记忆目录本身 / 上级）只对文件路由来的（via 'save' / 'op'）展开，别的直接丢。只收落在本账号
 * 已钉住记忆目录里的（写的会话在不在协作空间都收）。一次最多收 200 个路径（MAX_FILES_PER_RECEIPT）。→ 收下的篇数。绝不抛。
 */
export function noteWrites(ctx, opts) {
  try {
    const { agent: rawAgent, sid, sub, files, via = 'turn', at, origin, unknown } = opts || {};
    // agent 只能是字符串；null 只认 noteUnknownWrite 带的 unknown 标记（别的调用方漏传 agent 不会被当成「认不出是谁」）
    if (unknown !== true && (!rawAgent || typeof rawAgent !== 'string')) return 0;
    const agent = unknown === true ? null : rawAgent;
    if (!ctx || !ctx.dataDir || !Array.isArray(files) || !files.length) return 0;
    const v = VIAS.has(via) ? via : 'turn';
    const allowDir = v === 'save' || v === 'op';
    const recvAt = deps.now();
    // 事件时刻不会晚于收下的时刻：比这边的钟还快的（另一个进程报来的、两边的钟有出入）按收下的时刻算——
    // 不夹的话这一篇的「最后一次变化」落在未来，要等钟追上才定得下（实测：快 30 秒就一直不进台账）
    const notAfter = (t) => Math.min(t, recvAt);
    const whenAll = Number.isFinite(at) ? notAfter(at) : recvAt;
    const base0 = { agent, sid: sid ? String(sid) : null, ...(sub ? { sub: String(sub) } : {}), via: v, ...(origin ? { origin } : {}) };
    let n = 0;
    for (const f of files.slice(0, MAX_FILES_PER_RECEIPT)) {
      const p = typeof f === 'string' ? f : f && f.path;
      if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
      // 每篇自己的事件时刻（工具完成那一刻）；没带就用整条回执的
      const when = f && typeof f === 'object' && Number.isFinite(f.at) && f.at > 0 ? notAfter(f.at) : whenAll;
      const base = { ...base0, at: when };
      for (const loc of locate(ctx, path.resolve(p), allowDir)) {
        if (loc.kind === 'dir') { n += dirClaim(loc.st, loc.rel, base); continue; }
        if (INSTANT_VIAS.has(v)) {
          // 先建 / 并入待定项（新建的按事件时刻算 lastAt），再记那一刻的候选
          addPending(loc.st, loc.rel, instantClaim(loc.st, loc.rel, base), true);
          captureRuns(loc.st, loc.rel, when);
        } else addPending(loc.st, loc.rel, { ...base }, true);
        n++;
      }
    }
    return n;
  } catch { return 0; }
}

/** 用户本人在界面里改的（文件路由）。→ 收下的篇数。绝不抛。 */
export function noteUserWrite(ctx, paths, opts) {
  try {
    const via = opts && opts.via === 'op' ? 'op' : 'save';
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    return noteWrites(ctx, { agent: 'user', sid: null, files: list, via });
  } catch { return 0; }
}

/**
 * 认不出是谁的写入（进程内请求但没带调用方：插件代写、外部用密钥调的操作）。只知道是经哪条路进来的（via，缺省 'op'）。
 * 台账记 by:null、sure:false，不盖章（不是用户本人，也不是哪一家 agent）。→ 收下的篇数。绝不抛。
 */
export function noteUnknownWrite(ctx, paths, opts) {
  try {
    const via = opts && VIAS.has(opts.via) ? opts.via : 'op';
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    return noteWrites(ctx, { agent: null, sid: null, files: list, via, unknown: true });
  } catch { return 0; }
}

/** 让这个账号的某个已钉住目录进入监听（开轮、开空间时调；目录不存在时只建状态）。绝不抛。 */
export function touchDir(ctx, dir, spacePath) {
  try { if (ctx && ctx.dataDir && dir) stateFor(ctx, path.resolve(dir), spacePath); } catch {}
}

/** bridge 自己建的文件（骨架 MEMORY.md）：直接写进清单，不靠自写标记、不记到在跑的会话头上。绝不抛。 */
export function adoptFile(ctx, dir, spacePath, rel) {
  try {
    const st = stateFor(ctx, path.resolve(dir), spacePath);
    if (!st) return;
    const h = hashFileSync(absOf(st, rel), st.dir, { allowRootLink: !st.ctx?.sandbox });
    if (h.missing || h.unsafe) return;
    setMeta(st, rel, hmeta(h, { by: null, at: deps.now(), session: null, sure: false, via: 'skeleton', claimed: '' }));
    const p = st.pending.get(fk(rel));
    if (p && !p.instant.length && !p.turn.length) st.pending.delete(fk(rel));
  } catch {}
}

/** 对齐这个账号的监听：不再钉住的目录撤掉，钉住的开起来（一个目录被几个空间钉住时都认）。绝不抛。 */
export function syncWatches(ctx) {
  try {
    if (!ctx || !ctx.dataDir) return;
    const pinned = pinnedDirs(ctx);
    for (const st of [...states.values()]) {
      if ((st.ctx?.dataDir || '') !== ctx.dataDir) continue;
      const mine = pinned.filter((p) => samePath(p.dir, st.dir));
      if (!mine.length) stopState(st);
      else st.spaces = new Set(mine.map((p) => p.spacePath));
    }
    for (const p of pinned) stateFor(ctx, p.dir, p.spacePath);
  } catch {}
}

/** 这个目录的监听状态整个撤掉（目录挪走了，collab/move.mjs 挪台账之前调）。撤了回 true。 */
export function forgetDir(ctx, dir) {
  try {
    const st = states.get(idOf(ctx, path.resolve(dir)));
    if (!st) return false;
    stopState(st);
    return true;
  } catch { return false; }
}

function stopState(st) {
  states.delete(st.id);
  clearTimeout(st.timer);
  unwatchDir(st.id);
}

// —— 读侧（给视图、体检、Codex 每轮那句）——

/** 某个目录的台账（没有数据目录 → null）。 */
export const ledgerForDir = (ctx, dir) => { try { return ledgerOf(ctx, path.resolve(dir)); } catch { return null; } };

/** seq 之后的变化，排除 excludeRef（'<agent>:<sid>'）那个会话自己的；新的在后，最多 limit 条。 */
export function changesAfter(ctx, dir, { afterSeq = 0, excludeRef = '', limit = 5 } = {}) {
  const led = ledgerForDir(ctx, dir);
  if (!led) return { seq: 0, changes: [] };
  // 游标比现在的序号还大：台账重来过（上个进程没落盘就退了），从头报
  const from = Number(afterSeq) > led.seq ? 0 : afterSeq;
  // 同一次写入先推断、后补记（fixes）的两条只报后一条
  const raw = entriesAfter(led, from);
  const fixed = new Set(raw.filter((e) => e.fixes).map((e) => e.fixes));
  const list = raw.filter((e) => !fixed.has(e.seq) && !(excludeRef && e.session === excludeRef));
  return { seq: led.seq, changes: list.slice(-Math.max(1, limit)).map((e) => ({ seq: e.seq, file: e.file, op: e.op, by: e.by, session: e.session || null, at: e.at, sure: !!e.sure, ...(e.from ? { from: e.from } : {}) })) };
}

// —— 测试钩子 ——

/** 立刻查一遍所有目录（不等定时器），等定下流程跑完。 */
export async function _tickJournal() {
  await Promise.allSettled([...inflight]);   // 文件夹级展开、对账等在途的先跑完
  for (const st of [...states.values()]) if (st.scanning) await st.scanning;
  await Promise.all([...states.values()].map((st) => { clearTimeout(st.timer); st.timer = null; return check(st); }));
  for (const st of [...states.values()]) if (st.settling) await st.settling;
}
/** 测试用：停掉全部状态与监听；依赖复原成默认，但监听保持关着（测试要监听就显式 _setJournalDeps({ watch: true })）。 */
export function _resetJournal() {
  for (const st of [...states.values()]) stopState(st);
  recentEnded.clear();
  working.clear();
  deps = { ...defaults, watch: false };
}
export const _journalStates = () => [...states.values()];
/** 测试用：此刻在途的异步活（Promise 列表）。 */
export const _journalInflight = () => [...inflight];
/** 测试用：模拟监听报了一次变化（原始事件的当场 + 去抖之后；rel = null 表示重扫）。 */
export function _notePending(ctx, dir, rel) {
  const st = states.get(idOf(ctx, path.resolve(dir)));
  if (!st) return false;
  const r = rel === null ? null : canonRel(st, rel);
  captureRuns(st, r);
  if (r === null) resync(st); else addPending(st, r, null, true);
  return true;
}
