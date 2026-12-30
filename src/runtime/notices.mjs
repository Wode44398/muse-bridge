// 会话消息通知（2026-11-07）：「哪个会话在问你 / 跑完了 / 出错了」的单一来源。
//
// 以前每一端各凑各的：手机原生服务轮询 /api/active 只认「最新一轮 active→inactive」弹一条「Claude · 完成」，
// 并发好几个会话时只有最后一个会提醒；网页只给它自己挂着的那一轮弹；桌面壳主进程自己比对快照。没有一端知道
// 「是哪个会话」——更谈不上像微信那样每个会话单独一条、带会话名。
//
// 现在服务端在三个结点产出通知条目（按身份 key 隔离，只存内存，30 分钟过期，每 key 最多 40 条）：
//   · 提问 / 权限审批 / 计划审批 / 新会话提议 / 安全暂停 —— questions.mjs 的 sessionQuestions.set（唯一登记口）
//   · 一轮收尾（完成 / 出错；人自己按的停止不算）—— claude.mjs retireTurn
//   · 定时任务跑完（开了「通知我」的）—— routines-runner.mjs；模型 PushNotification —— push-notices.mjs
// 每条 = { id, kind, sub, sessionId, title, body, at }：
//   kind ∈ question | permission | done | error | push（客户端按本机分类开关取舍）；sub = 原始细分（plan / offer / refusal / routine…）；
//   title = 会话标题（像微信的联系人名；拿不到时为空，客户端自己兜底）；body = 题面 / 回复摘要 / 报错。
// 下发两路：账号总线 {type:'notice', …}（在线的网页 / 手机前台即时横幅）；GET /api/active 的 notices（带 ageMs，
// 手机原生后台服务每 5 秒轮询，人不在屏幕前也能按会话弹进通知栏）。

import { busPublish } from './bus.mjs';
import { inBackground } from './background-session.mjs';
import { onQuestionSet } from './questions.mjs';
import { plainOfEnvelope } from './session-family/envelopes.mjs';

const KEEP_MS = 30 * 60_000;
const MAX_PER_KEY = 40;
const store = new Map();     // key -> [item]
const titles = new Map();    // `${key}\0${sid}` -> 会话标题（开跑时解析好，提问 / 收尾直接用）
const seenAsk = new Map();   // qid -> at（同一张卡重复登记不重复通知）
let seq = 0;

const tkey = (key, sid) => `${key}\0${sid}`;
const clip = (s, n) => {
  const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n) + '…' : v;
};

// 回复正文 → 一行摘要：代码块换成占位、去掉常见 Markdown 记号（通知栏里不渲染 Markdown）
export function plainSummary(md, n = 160) {
  let s = String(md || '');
  s = s.replace(/```[\s\S]*?(```|$)/g, ' [代码] ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]{1,80}>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/\|/g, ' ');
  return clip(s, n);
}

function titleFor(key, sid) {
  const v = sid ? titles.get(tkey(key, sid)) : '';
  return v || '';
}
// 已解析好的会话标题（开跑时缓存的那份；没有回 ''）：协作在跑表（src/collab/claude-driver.mjs）同步取标题用
export function noticeTitle(key, sid) {
  return key && sid ? titleFor(key, sid) : '';
}
function rememberTitle(key, sid, title) {
  if (!key || !sid || !title) return;
  const k = tkey(key, sid);
  titles.delete(k);
  titles.set(k, clip(title, 60));
  while (titles.size > 600) titles.delete(titles.keys().next().value);
}

// agent：这条通知属于哪个分页（不带 = Claude）。别的 agent（agy）的会话 id 和 Claude 的不是一个命名空间，
// 客户端据此判断「人是不是正看着它」、点开时去哪一页。
// title 过一遍 plainOfEnvelope：被转来消息开出来的会话，占位标题就是那条消息的开头（转发前缀 + 信封），横幅只该显示正文开头；
// 只在开头是转发前缀 / 信封标签时才处理，普通标题一字不变。只改通知条目，不改缓存的会话标题（noticeTitle 那份照旧）。
// 调用方给的标题常是截过的（agy 取开头 40 字、Codex 取第一行）：截在标签半中间的那一截也去掉；剥完是空的就退回缓存的会话标题（同样过一遍）。
// 占位标题只取首条开头几十个字：会话里用 chat.send 新开的 Claude 会话，首条就是信封，nonce 在开标签靠后的位置、被截掉了——
// 这种「开头是内核信封的开标签、带着属性、却没有收尾的 >」的整段去掉（退回缓存的标题，再没有就空着由客户端兜底）。
const CUT_ENVELOPE_RE = /^\s*(?:<side-sessions-event>\s*)?<(?:session-message|note|cross-session-message)\s+[a-z-]+=[^>]*$/i;
function bannerTitle(t) {
  const s = t == null ? '' : String(t);
  if (CUT_ENVELOPE_RE.test(s)) return '';
  const p = plainOfEnvelope(s);
  return p === s ? s : p.replace(/<\/?[A-Za-z][^>]*$/, '').trim();
}
export function postNotice(key, { kind, sub = '', sessionId = null, title = '', body = '', agent = '' } = {}) {
  if (!key || !kind) return null;
  const now = Date.now();
  const sid = sessionId ? String(sessionId) : null;
  const item = {
    id: `${now.toString(36)}-${(++seq).toString(36)}`,
    kind: String(kind), sub: String(sub || ''),
    sessionId: sid,
    title: clip(bannerTitle(title) || bannerTitle(titleFor(key, sid)), 60),
    body: clip(body, 240),
    ...(agent ? { agent: String(agent) } : {}),
    at: now,
  };
  const list = (store.get(key) || []).filter((p) => now - p.at < KEEP_MS);
  list.push(item);
  while (list.length > MAX_PER_KEY) list.shift();
  store.set(key, list);
  busPublish(key, { type: 'notice', ...item });
  return item;
}

// 给轮询方：附 ageMs（服务端算好的「多久之前」）——手机与服务器时钟不同步也不会误判新旧。
export function recentNotices(key) {
  const now = Date.now();
  return (store.get(key) || [])
    .filter((p) => now - p.at < KEEP_MS)
    .map(({ at, ...p }) => ({ ...p, ageMs: now - at }));
}

// —— 一轮开跑：把会话标题解析好缓存起来（提问 / 收尾时要用，那时手上没有 ctx）——
let titleOfImpl = null;
async function sessionTitle(ctx, sid) {
  if (!titleOfImpl) titleOfImpl = (await import('./session-family.mjs')).sessionTitleOf;
  return titleOfImpl(ctx, sid);
}
export function noticeRunStart(ctx, gen) {
  if (!ctx || !gen || !gen.sessionId || ctx.snap) return;
  const key = ctx.key, sid = gen.sessionId;
  // 新会话第一轮：标题就是这条消息（解析出来之前先垫上）
  if (!titles.has(tkey(key, sid)) && gen.userText) rememberTitle(key, sid, gen.userText);
  sessionTitle(ctx, sid).then((v) => { if (v) rememberTitle(key, sid, v); }).catch(() => {});
}

// 这一轮的结局：从 gen.events 末尾往前找终止事件
export function turnOutcome(gen) {
  const evs = (gen && Array.isArray(gen.events)) ? gen.events : [];
  for (let i = evs.length - 1; i >= 0 && i >= evs.length - 400; i--) {
    const e = evs[i];
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'interrupted') return { kind: 'stopped' };
    if (e.type === 'done') {
      if (e.isError) return { kind: 'error', body: plainSummary(e.result, 200) };
      return { kind: 'done', body: plainSummary(e.result) };
    }
    if (e.type === 'error') {
      if (e.kind === 'busy') return { kind: 'skip' };
      const head = String(e.title || '').trim();
      const tail = String(e.hint || (head ? '' : e.message) || '').trim();
      return { kind: 'error', sub: String(e.kind || ''), body: clip([head, tail].filter(Boolean).join(' — '), 200) };
    }
  }
  return { kind: 'skip' };
}

export function noticeRunEnd(ctx, gen) {
  if (!ctx || !gen || !gen.sessionId || ctx.snap) return;
  // 悬浮胶囊的轮：人就盯着胶囊；定时任务：routines-runner 按任务自己的「通知我」开关单独发
  if (gen.source === 'capsule') return;
  if (gen.family && gen.family.origin && gen.family.origin.kind === 'routine') return;
  // 提示缓存快过期前服务端替用户发的 /compact（runtime/claude-cache.mjs）：没人在等它，不发完成通知
  if (gen.family && gen.family.origin && gen.family.origin.kind === 'idle-compact') return;
  // 后台会话跑完、出错都不打扰；停在审批或提问上走下面的 onQuestionSet，照常通知
  if (inBackground(ctx, gen.sessionId)) return;
  const o = turnOutcome(gen);
  if (o.kind !== 'done' && o.kind !== 'error') return;
  // 有人正盯着这个会话（例：插件应用页开着它，plugins/page-chat.mjs 的 _bridge/chat/watch 报到）：完成 / 出错不再弹通知。
  // 只挡收尾这两类——提问 / 审批（下面 onQuestionSet）照发，那是要人去点的，页面不一定接得住。
  // 由外面挂钩子而不是这里 import 插件模块：核心不静态依赖插件系统，插件系统没加载就什么都不挡。
  if (noticeSuppressed(ctx.key, gen.sessionId)) return;
  postNotice(ctx.key, { kind: o.kind, sub: o.sub || '', sessionId: gen.sessionId, body: o.body || '' });
}

// 收尾通知的抑制钩子：fn(ownerKey, sessionId) → 真 = 这轮完成 / 出错不发通知。只留一个（后挂的顶掉先挂的），传 null 撤掉。
let suppressor = null;
export function setNoticeSuppressor(fn) { suppressor = typeof fn === 'function' ? fn : null; }
export function noticeSuppressed(key, sid) { try { return !!(suppressor && suppressor(key, sid)); } catch { return false; } }

// —— 提问类：sessionQuestions.set 的唯一登记口 ——
const KIND_OF = { question: 'question', offer: 'question', refusal: 'question', permission: 'permission', plan: 'permission' };
onQuestionSet((sid, entry) => {
  if (!sid || !entry || !entry.ownerKey) return;
  const qid = String(entry.qid || `${sid}:${entry.ts || 0}`);
  if (seenAsk.has(qid)) return;
  seenAsk.set(qid, Date.now());
  while (seenAsk.size > 500) seenAsk.delete(seenAsk.keys().next().value);
  const sub = String(entry.kind || 'question');
  const q = Array.isArray(entry.questions) ? entry.questions[0] || {} : {};
  postNotice(entry.ownerKey, {
    kind: KIND_OF[sub] || 'question', sub, sessionId: sid,
    body: String(q.question || q.header || ''),
    // 别的分页（Codex）登记的卡带着自己是谁：前端据此署名、判断人是不是正看着、点开去哪一页
    agent: typeof entry.agent === 'string' ? entry.agent : '',
  });
});

export function _resetNotices() { store.clear(); titles.clear(); seenAsk.clear(); }
