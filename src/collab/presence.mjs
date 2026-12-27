// 在跑表：四家统一的「此刻谁在跑、在哪、在干什么、是不是在等人」，外加「最近结局」（做完没看、出错）。
//
// 汇总按需做：各驱动的 live(ctx) 是同步的（只读内存里的 gen / 缓存），这里把它们规整成同一个形状、补上工作空间键。
// 变化从哪来：runtime/bus.mjs 的旁听口（busTap，在「没人订阅就返回」之前调）——听到 WATCHED 里的事件就标脏，
// 去抖 200ms 后重算，有变化才推总线 {type:'collab.runs', rev, runs, recent}；只有 step 变了的（step.mjs 的通知）
// 按每账号每秒最多一次。没有设备连着总线的账号不重算（总览接口会现算）。
//
// 一条在跑记录（契约见 design/全agent协作方案.md 4.2）：
//   { ref, agent, sessionId, title, userText, cwd, ws, startedAt, state, need, step, bg, subagents, source, model }
// 一条最近结局：{ ref, agent, sessionId, title, cwd, ws, at, outcome, unread, text }（取自 runtime/notices.mjs，
// 以及驱动的 recent(ctx)——第 4 版起，给没走会话消息通知的那几家补，见 drivers.mjs 文件头）。
// unread（第 3 期 S6）：这个人看过这个会话的时刻（seen.mjs，POST /api/collab/seen）早于这条结局才是 true；看过的留在列表里、标 false。
//
// 纪律：这里任何地方出错都只记日志、绝不抛到调用方——在跑表不能影响任何一轮对话。

import { busTap, busPublish, busSubscribers } from '../runtime/bus.mjs';
import { recentNotices } from '../runtime/notices.mjs';
import { collabDrivers } from './drivers.mjs';
import { cachedWorkspaces, refreshWorkspaces, assignWorkspaces, pathRoots } from './workspaces.mjs';
import { readSpaces } from './spaces.mjs';
import { setStepNotifier, STEP_KINDS, stepMeta } from './step.mjs';
import { seenAt } from './seen.mjs';
// 去抖与限频走宿主计时器：在跑表一推，派出卡的头像外圈就翻转——演出实例里要按演出时间到点（runtime/host-timer.mjs）
import { hostTimer } from '../runtime/host-timer.mjs';
import { plainOfEnvelope, plainOfTurnStart } from '../runtime/session-family/envelopes.mjs';

// 2（第 3 期 S6）：多了 GET /api/collab/calls、/api/collab/family、POST /api/collab/seen 与总线 collab.call；最近结局的 unread 真的会变 false
// 3（第 4 期 G3）：总览多 groups 与 agents[].hint；多了 /api/collab/groups、/board、/group、/group/set、/group/handover、/agents 与总线 collab.groups、collab.agents
// 4（前端落地方案 S1–S10）：collab.runs 多 groups / groupsRev / wsInfo；step 多 act / obj；need 多 obj / tool；title / userText 去掉信封；
//    驱动可给 recent(ctx) 补最近结局；多了 GET /api/collab/spaces；兜底问答卡标题「派发确认」
// 5：工作组能全组暂停 / 继续、已有会话能入组退组（/api/collab/group/pause、resume、member）；组员带 answer / todo / tasks / offline
export const COLLAB_V = 5;

// 听这些总线事件标脏（契约 4.5）；collab.* 自己发的不在里面，免得自激
export const WATCHED = new Set(['run.start', 'run.end', 'question', 'agy.run', 'agy.subagents', 'agy.bg_update', 'codex.run', 'notice', 'dimensio.run']);
export const DEBOUNCE_MS = 200;
export const STEP_MIN_MS = 1000;
// 最近结局留多久（同会话消息通知的 30 分钟，runtime/notices.mjs KEEP_MS）：驱动 recent() 报来的也按它截
export const RECENT_KEEP_MS = 30 * 60_000;

const STATES = new Set(['running', 'needs-you', 'background']);
const NEED_KINDS = new Set(['permission', 'question', 'plan', 'offer', 'peer']);
const SOURCES = new Set(['capsule', 'routine', 'wake']);

const clip = (s, n) => {
  const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n - 1) + '…' : v;
};
const count = (v) => Math.max(0, Math.floor(Number(v) || 0));

// need 的结构化字段（前端落地方案 S3；四家驱动 live() 的 need 上可选带）：obj = 待批准的命令或路径原文（≤120 字），
// tool = 工具名（≤80 字）。驱动没给就不带这两个字段。
function normNeed(n) {
  if (!n || typeof n !== 'object') return null;
  const out = { kind: NEED_KINDS.has(n.kind) ? n.kind : 'question', text: clip(n.text, 200) };
  const obj = clip(n.obj, 120);
  const tool = clip(n.tool, 80);
  if (obj) out.obj = obj;
  if (tool) out.tool = tool;
  return out;
}

/** 驱动给的一条原始记录 → 契约形状（ws 先留空，汇总时补）。认不出的字段按缺省填，不抛。 */
export function normRun(agent, raw = {}) {
  const sessionId = raw.sessionId ? String(raw.sessionId) : null;
  const startedAt = Number(raw.startedAt) || 0;
  // S6：转来的消息开的轮，开头那句是转发前缀 + 信封原文——只留正文开头（不是信封的原样不动）
  const userText = clip(plainOfTurnStart(raw.userText), 200);
  const need = normNeed(raw.need);
  const stepRaw = raw.step && typeof raw.step === 'object' ? raw.step : null;
  const step = stepRaw && STEP_KINDS.has(stepRaw.kind) ? { kind: stepRaw.kind, text: clip(stepRaw.text, 120), at: Number(stepRaw.at) || 0, ...(stepMeta(stepRaw) || {}) } : null;
  let state = STATES.has(raw.state) ? raw.state : 'running';
  if (need) state = 'needs-you';
  return {
    ref: sessionId ? `${agent}:${sessionId}` : `${agent}:new:${startedAt}`,
    agent,
    sessionId,
    title: clip(plainOfTurnStart(raw.title), 120) || userText,
    userText,
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    ws: '',
    startedAt,
    state,
    need,
    step,
    ...(state === 'background' && Number(raw.bgSince) > 0 ? { bgSince: Number(raw.bgSince), bgStalled: raw.bgStalled === true } : {}),
    bg: count(raw.bg),
    subagents: count(raw.subagents),
    source: SOURCES.has(raw.source) ? raw.source : null,
    model: raw.model ? String(raw.model) : null,
  };
}

const STATE_ORDER = { 'needs-you': 0, running: 1, background: 2 };
const byUrgency = (a, b) => (STATE_ORDER[a.state] - STATE_ORDER[b.state]) || (b.startedAt - a.startedAt) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);

// 一次汇总的记忆化作用域：驱动的 live / sessionCwd 多收一个参数 scope（每个驱动一个 Map，只活在这一次汇总里），
// 驱动可以把这次汇总里要反复读的东西（agy 的会话元数据文件）放进去，一次汇总对同一个文件只读一次。不传 = 不记忆化。
// 汇总完就丢，不会过期不更新。
export function summaryScope() {
  const per = new Map();
  return (agent) => { let m = per.get(agent); if (!m) { m = new Map(); per.set(agent, m); } return m; };
}

/** 各驱动此刻在跑的（规整、去重、排序：等人的在前，同类新开的在前）。scopeOf = summaryScope() 的结果（可省）。 */
export function collectRuns(ctx, drivers, scopeOf = summaryScope()) {
  const out = [];
  const seen = new Set();
  for (const d of drivers) {
    let list = [];
    try { list = d.live(ctx, scopeOf(d.agent)); } catch (e) { console.warn(`[collab] ${d.agent}.live 出错：`, e?.message || e); continue; }
    for (const raw of Array.isArray(list) ? list : []) {
      try {
        const r = normRun(d.agent, raw);
        if (seen.has(r.ref)) continue;
        seen.add(r.ref);
        out.push(r);
      } catch (e) { console.warn(`[collab] ${d.agent} 的一条在跑记录认不出：`, e?.message || e); }
    }
  }
  return out.sort(byUrgency);
}

// 通知只带 ageMs（服务端算的「多久之前」）：同一条通知每次换算出的 at 会差一两毫秒，按通知 id 记住第一次算出的
const noticeAt = new Map();
function atOf(n) {
  const id = String(n.id || '');
  if (id && noticeAt.has(id)) return noticeAt.get(id);
  const at = Date.now() - (Number(n.ageMs) || 0);
  if (id) { noticeAt.set(id, at); while (noticeAt.size > 2000) noticeAt.delete(noticeAt.keys().next().value); }
  return at;
}

/**
 * 最近结局：会话消息通知里的完成 / 出错，只留这个身份能用的分页、此刻不在跑的会话；同一会话只留最新一条。
 * 同一会话的 cwd 在一次汇总里只问驱动一次（通知里同一会话常有好几条）。
 */
export function collectRecent(ctx, drivers, liveRefs = new Set(), scopeOf = summaryScope()) {
  const byAgent = new Map(drivers.map((d) => [d.agent, d]));
  const map = new Map();
  const cwds = new Map();   // ref → cwd（这次汇总内）
  let list = [];
  try { list = recentNotices(ctx.key); } catch { list = []; }
  for (const n of list) {
    if (!n || (n.kind !== 'done' && n.kind !== 'error') || !n.sessionId) continue;
    const agent = n.agent || 'claude';
    const d = byAgent.get(agent);
    if (!d) continue;
    const ref = `${agent}:${n.sessionId}`;
    if (liveRefs.has(ref)) continue;
    let cwd = cwds.get(ref);
    if (cwd === undefined) {
      cwd = '';
      if (typeof d.sessionCwd === 'function') { try { cwd = String(d.sessionCwd(ctx, n.sessionId, scopeOf(agent)) || ''); } catch {} }
      cwds.set(ref, cwd);
    }
    map.delete(ref);
    const at = atOf(n);
    map.set(ref, { ref, agent, sessionId: String(n.sessionId), title: clip(plainOfEnvelope(n.title), 120), cwd, ws: '', at, outcome: n.kind, unread: seenAt(ctx, ref) < at, text: clip(n.body, 240) });
  }
  // S5 ②：驱动自己报的最近结局（没走会话消息通知的那几家，如 dimensio）。约定见 drivers.mjs 文件头 recent?()；
  // 和通知里的同一会话撞了取较新的那条；同样只留 RECENT_KEEP_MS 内、此刻不在跑的。
  const now = Date.now();
  for (const d of drivers) {
    if (typeof d.recent !== 'function') continue;
    let list = [];
    try { list = d.recent(ctx, scopeOf(d.agent)); } catch (e) { console.warn(`[collab] ${d.agent}.recent 出错：`, e?.message || e); continue; }
    for (const x of Array.isArray(list) ? list : []) {
      try {
        if (!x || !x.sessionId || (x.outcome !== 'done' && x.outcome !== 'error')) continue;
        const at = Number(x.at) || 0;
        if (!at || now - at > RECENT_KEEP_MS || at > now + 60_000) continue;
        const ref = `${d.agent}:${x.sessionId}`;
        if (liveRefs.has(ref)) continue;
        const prev = map.get(ref);
        if (prev && prev.at >= at) continue;
        let cwd = typeof x.cwd === 'string' ? x.cwd : '';
        if (!cwd && typeof d.sessionCwd === 'function') { try { cwd = String(d.sessionCwd(ctx, String(x.sessionId), scopeOf(d.agent)) || ''); } catch {} }
        map.delete(ref);
        map.set(ref, {
          ref, agent: d.agent, sessionId: String(x.sessionId), title: clip(plainOfEnvelope(x.title), 120),
          cwd, ws: '', at, outcome: x.outcome, unread: seenAt(ctx, ref) < at, text: clip(x.text, 240),
        });
      } catch (e) { console.warn(`[collab] ${d.agent} 的一条最近结局认不出：`, e?.message || e); }
    }
  }
  return [...map.values()].sort((a, b) => b.at - a.at);
}

/**
 * 这个身份此刻的在跑表：{ runs, recent, workspaces }。workspaces 用按账号缓存的那份（旧了在旁路刷新）；
 * 在跑 / 结局里对不上已知工作空间的按 cwd 现造的那几条也在里面。
 */
export function snapshot(ctx, drivers = collabDrivers(ctx)) {
  const scopeOf = summaryScope();
  const runs = collectRuns(ctx, drivers, scopeOf);
  const recent = collectRecent(ctx, drivers, new Set(runs.map((r) => r.ref)), scopeOf);
  let workspaces = [];
  // 旁路刷新完、表有变化：标脏重推一次（启动后第一次推送用的是空表，补全后 ws 归属会变）。
  // 不会循环：标脏 → 汇总时缓存是新的，不再触发刷新；刷新最多每 15 秒一次（缓存时限）。
  try { workspaces = cachedWorkspaces(ctx.key, () => refreshWorkspaces(ctx, drivers, readSpaces(ctx)), () => markDirty(ctx.key)); } catch (e) { console.warn('[collab] 工作空间表出错：', e?.message || e); }
  let roots = null;
  try { roots = pathRoots(ctx); } catch {}
  assignWorkspaces(runs, workspaces, roots);
  assignWorkspaces(recent, workspaces, roots);
  return { runs, recent, workspaces };
}

// ── 版本号与推送 ────────────────────────────────────────────────────────
// rev 的初值取本进程启动时的毫秒时间，之后同一账号内每变一次 +1：前端按「旧号丢弃」处理推送，重启后的号要比重启前的大
//（只要重启前一个账号的变化次数没超过它活着的毫秒数——每毫秒变一次以上才会追上，实际不会）。
const BOOT_REV = Date.now();
const states = new Map();   // ctx.key → { rev, sig, pubSig, debounce, stepTimer, lastFlush }
const ctxs = new Map();     // ctx.key → 最近一次见到的 ctx（总线订阅者经 /api/stream、总览接口登记）

function stateOf(key) {
  let s = states.get(key);
  if (!s) { s = { rev: BOOT_REV, sig: '', pubSig: '', debounce: null, stepTimer: null, lastFlush: 0 }; states.set(key, s); }
  return s;
}

/** 记下这个身份的 ctx（推送时要用它问驱动）。插件沙箱、分享身份不记。 */
export function rememberCtx(ctx) {
  try {
    if (!ctx || !ctx.key || ctx.snap || (ctx.kind !== 'admin' && ctx.kind !== 'user')) return;
    ctxs.set(ctx.key, ctx);
  } catch {}
}

const sigOf = (runs, recent) => JSON.stringify([runs, recent]);

// —— S1：collab.runs 同一拍带上工作组（groups/push.mjs 导入时登记；登记口免得 presence ⇄ push 循环引用）——
// provider(ctx, snap) → { rev, groups } | null：用这次推在跑表的同一份快照算组表；这个账号没有协作空间回 null（不带 groups）。
// 它同时把那份组表记成 collab.groups 已推过的（同一套 rev），随后的 collab.groups 签名没变就不重推。
let groupsProvider = null;
export function setRunsGroupsProvider(fn) { groupsProvider = typeof fn === 'function' ? fn : null; }

/** 这次 runs / recent / groups 引用到的工作空间键 → [{ key, path, name, temp }]（前端认不出的键不用再重拉总览）。 */
export function wsInfoOf(workspaces, ...lists) {
  const keys = new Set();
  for (const list of lists) for (const r of Array.isArray(list) ? list : []) if (r && r.ws) keys.add(r.ws);
  const out = [];
  for (const w of Array.isArray(workspaces) ? workspaces : []) {
    if (!w || !keys.has(w.key)) continue;
    keys.delete(w.key);
    out.push({ key: w.key, path: w.path, name: w.name, temp: !!w.temp });
  }
  return out;
}

/** 现算一份，内容变了 rev +1。返回 { rev, runs, recent, workspaces }。 */
export function currentRuns(ctx, drivers) {
  const snap = snapshot(ctx, drivers);
  const st = stateOf(ctx.key);
  const sig = sigOf(snap.runs, snap.recent);
  if (sig !== st.sig) { st.sig = sig; st.rev++; }
  return { rev: st.rev, ...snap };
}

function flush(key) {
  const st = stateOf(key);
  hostTimer.clear(st.debounce); hostTimer.clear(st.stepTimer);
  st.debounce = null; st.stepTimer = null;
  st.lastFlush = Date.now();
  try {
    if (!busSubscribers(key)) return;
    const ctx = ctxs.get(key);
    if (!ctx) return;
    const cur = currentRuns(ctx);
    const sig = sigOf(cur.runs, cur.recent);
    if (sig === st.pubSig) return;
    st.pubSig = sig;
    // S1：同一拍带上组表（有协作空间时）与引用到的工作空间；组表出错只是不带，在跑表照推
    let g = null;
    if (groupsProvider) { try { g = groupsProvider(ctx, cur); } catch (e) { console.warn('[collab] 随在跑表带组表出错：', e?.message || e); g = null; } }
    const wsInfo = wsInfoOf(cur.workspaces, cur.runs, cur.recent, g ? g.groups : null);
    busPublish(key, { type: 'collab.runs', rev: cur.rev, runs: cur.runs, recent: cur.recent, ...(g ? { groups: g.groups, groupsRev: g.rev } : {}), wsInfo });
  } catch (e) { console.warn('[collab] 推在跑表出错：', e?.message || e); }
}

/** 标脏：去抖 DEBOUNCE_MS 后重算。没人订阅这个账号的总线就什么都不做（O(1)）。 */
export function markDirty(key) {
  try {
    if (!key || !busSubscribers(key)) return;
    const st = stateOf(key);
    if (st.debounce) return;
    hostTimer.clear(st.stepTimer); st.stepTimer = null;
    st.debounce = hostTimer.set(() => flush(key), DEBOUNCE_MS);
  } catch {}
}

/** 某账号有一轮的「最近一步」变了：每账号每秒最多推一次（已有去抖在排就跟它一起）。 */
export function noteStep(key) {
  try {
    if (!key || !busSubscribers(key)) return;
    const st = stateOf(key);
    if (st.debounce || st.stepTimer) return;
    const wait = Math.max(0, st.lastFlush + STEP_MIN_MS - Date.now());
    st.stepTimer = hostTimer.set(() => flush(key), wait);
  } catch {}
}

setStepNotifier(noteStep);
busTap((key, obj) => { if (obj && WATCHED.has(obj.type)) markDirty(key); });

/** 协作空间登记变了：告诉这个账号的所有设备重拉总览，并让工作空间缓存失效后重推一次在跑表（ws 可能变了）。 */
export function noteSpaceChanged(ctx, detail = {}) {
  try {
    busPublish(ctx.key, { type: 'collab.space', ...detail });
    const drivers = collabDrivers(ctx);
    refreshWorkspaces(ctx, drivers, readSpaces(ctx)).then(() => markDirty(ctx.key), () => {});
  } catch (e) { console.warn('[collab] 协作空间变更通知出错：', e?.message || e); }
}

export function _resetPresence() {
  for (const s of states.values()) { hostTimer.clear(s.debounce); hostTimer.clear(s.stepTimer); }
  states.clear(); ctxs.clear(); noticeAt.clear();
}
