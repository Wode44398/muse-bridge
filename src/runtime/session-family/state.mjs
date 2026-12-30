// 会话协作内核·共享状态与落盘（从 runtime/session-family.mjs 拆出，纯搬动）：
// 常量与上限默认值、跨模块共用的各张表（父子表缓存、收件箱、连续计数、重放身份、唤醒定时器、在跑计数……）、
// 收件箱 / 连续计数的落盘与重启读回、父子表的读写（load / save）、重放身份（replayFor），以及测试钩子（_resetFamily 等）。
// 只在一个模块里用的缓存（reservedNames、claudeOwn、driverOverride、dirCache、attachedCalls、autoFamily）留在各自模块，
// 这里引用过来清。
import { hostTimer } from '../host-timer.mjs';
import path from 'node:path';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { readJson, writeJson } from '../../jsonfile.mjs';
import * as claudeProjects from '../../claude-projects.mjs';
import { CALL_RE, _resetCalls, _reloadCalls } from '../../collab/calls.mjs';
import { builtinLimits, cap } from '../../collab/spaces.mjs';
import { INTERNAL_IDENTITY, replayHeadersOf, identityOfCtx } from '../identity.mjs';
import { laneKey, ranByAdmin } from '../principal.mjs';
import { linkExtras, linkAgent, idReOf, reservedNames, claudeOwn, driverOverride, dirCache } from './links.mjs';
import { attachedCalls, autoFamily } from './turn.mjs';
import { _setWakeTiming, scheduleWake } from './wake.mjs';
import { resetNeeds } from './needs.mjs';
import { _setOpenForeignTimes } from './spawn.mjs';

// 按会话查项目表一律用身份 ctx（claude-projects.mjs identityCtx）：这里拿到的常是「一轮的 ctx」（cwd = worktree 目录），
// 直接拿去查会让项目表把 worktree 目录建成一个幽灵「工作空间」项目。
export const idc = claudeProjects.identityCtx;

// 重放请求上的标记（chat 路由读它）：{ origin:{kind:'spawn'|'inbox', from:[ids]}, newSessionId?, cwd?, worktree? }
export const FAMILY_REQ = Symbol.for('bridge.sessionFamily');

// 三道上限（子会话数 / 同时在跑的会话间任务 / 连续自动续轮数）不再是常量（12-13）：按账号的全局上限与协作空间的设置算，
// 见 limits.mjs 的 limitsFor 与 collab/spaces.mjs 的 globalCaps；内置默认全部不限。
export const NOTE_CHARS = 400;          // 汇报引用的长度（官方同款）
// 协作空间 / 跨 agent 的汇报（规划者要据此推进下一阶段）：引用更长一些，截掉的后半截里提到的文件链接补在末尾（12-09 协作反馈第 7 条：
// 400 字常把结论拦腰截断）。不在协作空间的 Claude ⇄ Claude 仍是 NOTE_CHARS
export const REPORT_CHARS = 1200;
const ARTIFACT_MAX = 6;
const ARTIFACT_TAIL = 600;
// markdown 链接 [文字](目标)；目标可以是 <带空格的路径>
const MD_LINK_RE = /\[([^\]\n]{1,120})\]\((<[^>\n]{1,400}>|[^)\s]{1,400})\)/g;
/**
 * 汇报正文截到 max；截掉的部分里（含被截断处劈开的那一个）出现的本地文件链接（不是 http / mailto），去重后最多 6 个，
 * 以「（后文还提到：[a](p)、[b](q)）」补在末尾（这一段另有 600 字上限）。没超长原样返回。纯函数。
 */
export function withArtifacts(raw, max = REPORT_CHARS) {
  const s = String(raw ?? '').trim();
  if (s.length <= max) return s;
  let head = s.slice(0, max);
  const seen = new Set();
  const links = [];
  let cutAt = -1;   // 被截断处劈开的那个链接的起点：从正文里去掉半截，整条补到后面
  for (const m of s.matchAll(MD_LINK_RE)) {
    const end = m.index + m[0].length;
    if (end <= max) continue;
    if (m.index < max && cutAt < 0) cutAt = m.index;
    const target = m[2];
    if (/^<?\s*(https?:|mailto:|#)/i.test(target)) continue;
    if (seen.has(target)) continue;
    seen.add(target);
    links.push(m[0]);
    if (links.length >= ARTIFACT_MAX) break;
  }
  if (cutAt >= 0) head = s.slice(0, cutAt);
  head = head.trimEnd() + '…';
  if (!links.length) return head;
  let tail = '';
  for (const l of links) { const next = tail ? tail + '、' + l : l; if (next.length > ARTIFACT_TAIL) break; tail = next; }
  return tail ? `${head}\n（后文还提到：${tail}）` : head;
}
export const WAKE_DELAY_MS = 1500;      // 一轮收尾后稍等再判（挂起接力、排队消息会紧跟着开新轮）
export const START_WAIT_MS = 20_000;    // 发起一轮后最多等它真的开跑多久
export const MAX_MSG = 20_000;
/** 会话间一条消息正文的上限（约定 ③：操作层据此判「超长直接报错」，不再悄悄截断）。 */
export const FAMILY_MAX_MSG = MAX_MSG;
// 一次唤醒送进去的整包（composeInbox）的大致上限：条目多时按整条取舍，剩下的留在收件箱，这一轮收尾时再送（审查 K3）
export const BATCH_MAX = 64_000;

const fileFor = (ctx) => path.join(ctx.dataDir, 'claude-session-family.json');
export const PARENT_AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;
const cache = new Map();         // file -> { links }
export const K = (key, sid) => key + '|' + sid;
export const inbox = new Map();         // key|sid -> [{ kind:'message'|'note', from, ... }]
export const streak = new Map();        // key|sid -> 连续自动续的轮数
export const replayByKey = new Map();   // laneKey(ctx) -> { headers, url, body }（最近一次真人请求的身份；管理员代发的另记一格）
export const wakeTimers = new Map();
// 唤醒计时器走宿主计时器（runtime/host-timer.mjs）：演出实例里它挂在演出时钟上，「一轮收尾后等 1.5 秒再判要不要叫醒」按演出时间算。
export const wakeTimer = hostTimer;
export const waking = new Set();

// —— 收件箱与连续计数落盘（协作第 3 期 S1）——
// 内存里仍是上面两张表（键 key|sid，语义不变）；每个身份第一次碰到时从 <dataDir>/collab-inbox.json 读入，
// 变了之后同一个 tick 合成一次写盘。重启后 24 小时内、不是安静（quiet）的条目补唤醒一次（被连续计数扣着的由 wake 自己判）。
const inboxFileFor = (ctx) => path.join(ctx.dataDir, 'collab-inbox.json');
export const LOOSE_SID_RE = /^[A-Za-z0-9_-]{8,100}$/;   // 收件箱也收别家（agy / Codex / dimensio）会话的 id，不按十六进制卡
const REPLAY_WINDOW_MS = 24 * 60 * 60_000;       // 重启后只补唤醒这么久以内的
const KEEP_ITEM_MS = 30 * 24 * 60 * 60_000;      // 读入时丢掉更老的（防文件越积越大）
const loadedKeys = new Set();    // 已从盘上读入过的身份
const inboxFileByKey = new Map();// key -> 落盘文件
const dirtyKeys = new Set();
export const inFlight = new Map();      // key|sid -> 正在 wake 里送出、还没出结果的那几条（落盘时照算）
let flushQueued = false;

// 读回的条目按白名单收紧（文件可能被手改过）：只留认识的字段，取值逐个校验；不合格的整条丢掉
const ITEM_STATUS = new Set(['done', 'failed', 'stopped', 'background']);
const ITEM_RELATION = new Set(['parent', 'child', 'sibling', 'linked']);
function cleanItem(it, now) {
  if (!it || typeof it !== 'object' || (it.kind !== 'message' && it.kind !== 'note' && it.kind !== 'receipt')) return null;
  if (typeof it.from !== 'string' || !LOOSE_SID_RE.test(it.from) || typeof it.text !== 'string') return null;
  const at = Number(it.at) || 0;
  if (at && now - at > KEEP_ITEM_MS) return null;
  const s120 = (v) => (typeof v === 'string' ? v.slice(0, 120) : '');
  const o = { kind: it.kind, from: it.from };
  if (it.kind === 'message') {
    o.fromName = s120(it.fromName);
    o.fromTitle = s120(it.fromTitle);
    o.relation = ITEM_RELATION.has(it.relation) ? it.relation : 'linked';
  } else {
    o.name = s120(it.name);
    o.title = s120(it.title);
    o.status = ITEM_STATUS.has(it.status) ? it.status : 'done';
  }
  o.text = it.text.slice(0, MAX_MSG);
  if (it.kind !== 'message') o.quiet = it.quiet === true;
  if (it.driver === 'user') o.driver = 'user';
  if (it.notice === true) o.notice = true;
  if (it.queue === true) o.queue = true;
  if (it.lent === true) o.lent = true;
  if (it.followUp === true) o.followUp = true;
  if (it.replyVia === 'chat') { o.replyVia = 'chat'; if (typeof it.replyAgent === 'string' && PARENT_AGENT_RE.test(it.replyAgent)) o.replyAgent = it.replyAgent; }
  if (typeof it.fromAgent === 'string' && PARENT_AGENT_RE.test(it.fromAgent) && it.fromAgent !== 'claude') o.fromAgent = it.fromAgent;
  if (typeof it.call === 'string' && CALL_RE.test(it.call)) o.call = it.call;
  if (Array.isArray(it.calls)) { const cs = it.calls.filter((x) => typeof x === 'string' && CALL_RE.test(x)).slice(0, 20); if (cs.length > 1) o.calls = cs; }
  if (it.halted === true) { o.halted = true; if (it.released === true) o.released = true; }
  o.at = at;
  return o;
}
// 读回触发的补唤醒：推迟到「重启后自动继续」的窗口之后（被中断的轮先续上，别拿不全的汇报开一轮），逐个错开
let REPLAY_WAKE_DELAY_MS = 60_000;
const REPLAY_WAKE_STAGGER_MS = 3_000;
/** 测试用：换掉读回补唤醒的推迟时长（null = 复原 60 秒）。 */
export function _setReplayWakeDelay(ms) { REPLAY_WAKE_DELAY_MS = ms == null ? 60_000 : Math.max(0, Number(ms) || 0); }
const STREAK_KEEP_MS = 7 * 24 * 60 * 60_000;   // 落盘的连续计数超过 7 天没变就不再读回
const streakAt = new Map();      // key|sid -> 连续计数上次变化的时刻（落盘用）
export function setStreak(k, n) { streak.set(k, n); streakAt.set(k, Date.now()); }

/** 这个身份的收件箱 / 连续计数从盘上读进来（只第一次读）；重启后补唤醒 24 小时内、不是安静的条目。 */
export function ensureFamilyLoaded(ctx) {
  if (!enabled(ctx) || loadedKeys.has(ctx.key)) return;
  loadedKeys.add(ctx.key);
  const file = inboxFileFor(ctx);
  inboxFileByKey.set(ctx.key, file);
  let raw = null;
  try { raw = readJson(file, null); } catch { raw = null; }
  if (!raw || typeof raw !== 'object') return;
  const now = Date.now();
  const toWake = [];
  if (raw.inbox && typeof raw.inbox === 'object') {
    for (const [sid, list] of Object.entries(raw.inbox)) {
      if (!LOOSE_SID_RE.test(sid) || !Array.isArray(list)) continue;
      // 等待凭据仅对当前进程中的活轮有效：停滞提醒重启后作废；阶段答复是正文，照送，只是不再带凭据（cleanItem 不收 waitId）。
      const items = list.filter(it => !it?.waitId || it.status === 'background').map((it) => cleanItem(it, now)).filter(Boolean);
      if (!items.length) continue;
      const k = K(ctx.key, sid);
      const merged = [...items, ...(inbox.get(k) || [])];
      while (merged.length > 30) merged.shift();
      inbox.set(k, merged);
      if (items.some((it) => !it.quiet && !(it.halted && !it.released) && it.at && now - it.at <= REPLAY_WINDOW_MS)) toWake.push(sid);
    }
  }
  if (raw.streak && typeof raw.streak === 'object') {
    for (const [sid, e] of Object.entries(raw.streak)) {
      const v = Math.floor(Number(e && typeof e === 'object' ? e.n : e));
      const at = e && typeof e === 'object' ? Number(e.at) || 0 : now;
      if (!LOOSE_SID_RE.test(sid) || !(v > 0) || now - at > STREAK_KEEP_MS) continue;
      const k = K(ctx.key, sid);
      if (!streak.has(k)) { streak.set(k, Math.min(v, 1000)); streakAt.set(k, at); }
    }
  }
  toWake.forEach((sid, i) => { try { scheduleWake(ctx, sid, 0, REPLAY_WAKE_DELAY_MS + i * REPLAY_WAKE_STAGGER_MS); } catch {} });
}

// 标脏：同一个 tick 里的几次改动合成一次写盘
export function persistSoon(key) {
  if (!inboxFileByKey.has(key)) return;   // 没读入过的身份（没有 dataDir）不落盘
  dirtyKeys.add(key);
  if (flushQueued) return;
  flushQueued = true;
  queueMicrotask(flushFamilyNow);
}
function snapshotOf(key) {
  const pre = key + '|';
  const out = { v: 1, inbox: {}, streak: {} };
  for (const [k, list] of inbox) if (k.startsWith(pre) && list && list.length) out.inbox[k.slice(pre.length)] = list;
  for (const [k, list] of inFlight) {
    if (!k.startsWith(pre) || !list || !list.length) continue;
    const sid = k.slice(pre.length);
    out.inbox[sid] = [...list, ...(out.inbox[sid] || [])];
  }
  for (const [k, n] of streak) if (k.startsWith(pre) && n > 0) out.streak[k.slice(pre.length)] = { n, at: streakAt.get(k) || Date.now() };
  return out;
}
// 原子写，失败要抛出来（共用的 writeJson 只记日志、吞掉错误）
function writeInboxFile(file, obj) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(obj));
  renameSync(tmp, file);
}
const retryKeys = new Set();     // 写失败、等着延迟重试的身份（每次失败只重试一次）
const FLUSH_RETRY_MS = 5_000;
function flushFamilyNow() {
  flushQueued = false;
  const keys = [...dirtyKeys];
  dirtyKeys.clear();
  for (const key of keys) {
    const file = inboxFileByKey.get(key);
    if (!file) continue;
    try {
      const snap = snapshotOf(key);
      // 空的又本来没有文件：不建文件
      if (!Object.keys(snap.inbox).length && !Object.keys(snap.streak).length && !existsSync(file)) continue;
      writeInboxFile(file, snap);
      retryKeys.delete(key);
    } catch (e) {
      console.log('[family] 收件箱写盘失败：', e && e.message);
      // 放回脏集合，过一会儿再写一次（再失败就等下一次变化）
      if (!retryKeys.has(key)) {
        retryKeys.add(key);
        const t = setTimeout(() => { if (inboxFileByKey.get(key) === file) { dirtyKeys.add(key); flushFamilyNow(); } }, FLUSH_RETRY_MS);
        if (t.unref) t.unref();
      } else retryKeys.delete(key);
    }
  }
}

// 重放身份：记到了真人请求的身份就用它；没有（服务刚重启、还没人发过话）就按这个身份现拼一份（同 agent 接口的进程内身份标记），
// 现拼的不写回缓存——之后来了真人请求，以真人的为准。
// given = 调用方已经认好的身份（dimensio 实例凭据、agy / Codex 会话的主人）：没有记到真人请求时优先用它现拼，同样不写回。
// 管理员代发的那一轮（ranByAdmin）只认代发那一格，现拼的也带上这一点：拿成员本人的来用，就花得了他自己的 Key。
export function replayFor(ctx, given = null) {
  const rp = ctx ? replayByKey.get(laneKey(ctx)) : null;
  if (rp) return rp;
  let identity = given && typeof given === 'object' && given.kind ? given : null;
  if (!identity) { try { identity = identityOfCtx(ctx); } catch { identity = null; } }
  if (!identity) return null;
  if (ranByAdmin(ctx)) identity = { ...identity, actor: ctx.actor };
  try { return { headers: replayHeadersOf({ headers: {}, [INTERNAL_IDENTITY]: identity }), url: '/api/chat', body: { client: 'web' } }; } catch { return null; }
}

// —— 父子关系（持久）——
export function load(ctx) {
  try { ensureFamilyLoaded(ctx); } catch (e) { console.log('[family] 收件箱读入失败：', e && e.message); }
  const file = fileFor(ctx);
  if (cache.has(file)) return cache.get(file);
  const raw = readJson(file, {});
  const links = {};
  if (raw && raw.links && typeof raw.links === 'object') {
    for (const [id, l] of Object.entries(raw.links)) {
      if (l && idReOf(linkAgent(l.agent)).test(id) && idReOf(linkAgent(l.parentAgent)).test(String(l.parent || ''))) links[id] = { parent: l.parent, parentTitle: String(l.parentTitle || ''), title: String(l.title || ''), name: String(l.name || ''), kind: l.kind === 'fork' ? 'fork' : 'fresh', at: Number(l.at) || 0, ...linkExtras(l) };
    }
  }
  const d = { links };
  cache.set(file, d);
  return d;
}
export const save = (ctx) => writeJson(fileFor(ctx), { v: 1, links: load(ctx).links });
export const enabled = (ctx) => !!(ctx && ctx.dataDir);

// 本模块发起过的轮（按身份记会话 id）：数「还在跑、且这一轮是会话间发起的」有几个。
// 正在发起、还没真的开跑的也算（launching）：几次派生挤在一起时都先过了检查、再一起开，上限就形同虚设。
export const started = new Map();   // key -> Set(sid)
export const launching = new Map(); // key -> 正在发起的轮数
export const childLaunching = new Map();   // key|父会话 -> 正在派生、还没记进父子表的子会话数
// 外部 agent 那边由内核发起的轮（开会话、唤醒）：key -> Set('agent|sid')，按驱动的 state === 'working' 来数
export const startedForeign = new Map();

// 测试用
export function _resetFamily() { cache.clear(); inbox.clear(); streak.clear(); replayByKey.clear(); started.clear(); startedForeign.clear(); launching.clear(); childLaunching.clear(); for (const t of wakeTimers.values()) wakeTimer.clear(t); wakeTimers.clear(); waking.clear(); driverOverride.clear(); clearPersistMirror(); _resetCalls(); streakAt.clear(); attachedCalls.clear(); dirCache.clear(); reservedNames.clear(); autoFamily.clear(); claudeOwn.clear(); _setOpenForeignTimes(); _setWakeTiming(); resetNeeds(); REPLAY_WAKE_DELAY_MS = 60_000; }
// 落盘缓存的内存镜像（收件箱读入标记、文件表、待写的脏标记）
function clearPersistMirror() { loadedKeys.clear(); inboxFileByKey.clear(); dirtyKeys.clear(); inFlight.clear(); retryKeys.clear(); }
/** 测试：模拟重启——先把待写的落盘，再只清内存（不删文件、不动登记的外部 agent）。 */
export function _reloadFamily() {
  flushFamilyNow();
  cache.clear(); inbox.clear(); streak.clear(); streakAt.clear(); replayByKey.clear(); started.clear(); launching.clear(); childLaunching.clear();
  for (const t of wakeTimers.values()) wakeTimer.clear(t);
  wakeTimers.clear(); waking.clear(); startedForeign.clear(); attachedCalls.clear(); dirCache.clear(); reservedNames.clear(); autoFamily.clear(); resetNeeds();
  clearPersistMirror();
  _reloadCalls();
}
export function _inbox(key, sid) { return inbox.get(K(key, sid)) || []; }
// 测试用：此刻的内置默认（不限 = Infinity；测试里先 _setBuiltinLimits 换成有限值）
export const _limits = {
  get MAX_CHILDREN() { return cap(builtinLimits().maxChildren); },
  get MAX_LIVE() { return cap(builtinLimits().maxLive); },
  get MAX_STREAK() { return cap(builtinLimits().maxStreak); },
  NOTE_CHARS,
};
