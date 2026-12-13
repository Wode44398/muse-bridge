// 跨 agent 往来在 Antigravity / Codex 两个分页里怎么显示（纯函数，无 rune、无 i18n，node:test 直接测）。
//
// 别的会话转进 agy / Codex 会话的消息，在它们的历史里是一条「用户消息」：开头是 bridge 加的一两句转发前缀，后面是会话信封
// （格式与解析见 lib/collab/envelope.js）。界面上不画成用户气泡，收成一行「来自 {agent} ·「{title}」」，展开看到的是正文，
// 不是信封原文。实时插进来的（agy 的 steer 事件带 relay / source、Codex 的 relay 事件带 source）、无头开的轮（总线
// agy.run / codex.run 带 relaySource）和历史里的，都经 relayView 归成同一个形状，三处显示一致。
//
// 另外两件：会话行首「谁开的」标记（originIndex，数据是 GET /api/collab/family 的 links），
// 工具行里「联系了哪个会话」认出目标（sessionLookup）。

import { stripRelay, hasEnvelope, parseEnvelopes, plainOfRelay, envelopeSource } from './collab/envelope.js';
import { normAgent, parseRef, isAgent } from './collab/agents.js';

const TAG_RE = /<[^>\n]{1,400}>/g;
const plainOf = (s) => String(s || '').replace(TAG_RE, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
const oneLine = (s, n) => {
  const v = String(s || '').replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n) + '…' : v;
};
const CI_RE = /^\s*<ci-monitor-event\b/i;
const SESSION_RE = /<(session-message|side-sessions-event|cross-session-message)\b/;
const KIND_OF_SOURCE = { brief: 'message', message: 'message', report: 'report', receipt: 'receipt' };

/** 结构化来源（服务端 sourceOfEnvelope 的形状，或信封里一条 message / note）→ { agent, sessionId, title, name }；agent 为 '' 时换成收信的那一家。 */
export function fromOf(src, host = '') {
  if (!src || typeof src !== 'object') return null;
  const agent = normAgent(src.agent) || normAgent(host);
  const sessionId = String(src.sessionId ?? src.from ?? '');
  const title = String(src.title || '');
  const name = String(src.name || '');
  if (!agent && !sessionId && !title) return null;
  return { agent, sessionId, title, name };
}

/**
 * 一条转来的消息 → 界面要的样子；既没有转发前缀、也没有信封的回 null。
 *   text    原文（带或不带转发前缀都行）
 *   source  服务端给的结构化来源（实时事件的 source、总线的 relaySource）；给了就以它为准认来源与种类
 *   host    收信的这一家（'agy' / 'codex'）：信封里 agent 为 '' 表示「和收信的同一家」
 * → {
 *     kind   'message'（别的会话发来的话 / 派来的任务）| 'report'（子会话的回报）| 'receipt'（回执）| 'ci'（拉取请求的检查结果）| 'other'
 *     from   { agent, sessionId, title, name } | null      来源会话（回报取第一条）
 *     notes  [{ agent, sessionId, title, name, status, text[, driver: 'user'] }]   回报 / 回执逐条；driver = 用户直接在那条会话里聊的那一轮
 *     text   展开后显示的正文（消息正文 / 各条回报的正文；不含标签与只给模型看的提示）
 *     peek   一行预览（≤ 90 字）
 *     body   去掉转发前缀之后的原文
 *   }
 */
export function relayView(text, { source = null, host = '' } = {}) {
  const raw = String(text ?? '');
  const { relayed, body } = stripRelay(raw);
  if (!relayed && !hasEnvelope(body)) return null;
  const out = { kind: 'other', from: null, notes: [], text: '', peek: '', body };
  // 拉取请求的检查结果：只认去掉转发前缀之后【开头】就是 <ci-monitor-event 的；有会话信封或实时来源的一律按会话消息处理
  //（正文里提到这个标签的会话消息不是 CI 事件）
  const ci = !(source && typeof source === 'object') && CI_RE.test(body) && !SESSION_RE.test(body);
  if (ci) {
    out.kind = 'ci';
    out.text = plainOf(body);
  } else {
    const { parts, rest } = parseEnvelopes(body);
    const msg = parts.find((p) => p.kind === 'message');
    const peer = parts.find((p) => p.kind === 'peer');
    const ev = parts.find((p) => p.kind === 'event');
    if (msg) {
      out.kind = 'message';
      out.from = fromOf(msg, host);
      out.text = msg.body;
    } else if (ev) {
      out.kind = ev.receipt ? 'receipt' : 'report';
      out.notes = ev.notes.map((n) => ({ ...fromOf(n, host), status: n.status, text: n.text, ...(n.driver === 'user' ? { driver: 'user' } : {}) }));
      out.from = out.notes.length ? fromOf(out.notes[0]) : null;
      // 没有逐条 note 的旧写法：正文就是块里的字
      out.text = out.notes.length ? out.notes.map((n) => n.text).filter(Boolean).join('\n\n') : plainOf(body);
    } else if (peer) {
      out.kind = 'message';
      out.from = peer.name || peer.from ? { agent: '', sessionId: '', title: peer.name || peer.from, name: '' } : null;
      out.text = peer.body;
    } else {
      // 没有完整的信封（多半是被截断的半截）：来源尽量从开标签读，正文取得到多少算多少
      const src = envelopeSource(raw);
      if (src) {
        out.kind = KIND_OF_SOURCE[src.kind] || 'other';
        out.from = fromOf(src, host);
      } else if (/<side-sessions-event\b/.test(body)) out.kind = 'report';
      out.text = hasEnvelope(body) ? plainOfRelay(raw, 4000) : plainOf(rest || body);
      // 旧写法的回报块（带属性、里面没有逐条 note）是完整的：正文就是块里的字
      if (!out.text && /<\/side-sessions-event>/.test(body)) out.text = plainOf(body);
    }
  }
  if (source && typeof source === 'object') {
    out.from = fromOf(source, host) || out.from;
    if (KIND_OF_SOURCE[source.kind]) out.kind = KIND_OF_SOURCE[source.kind];
  }
  out.peek = oneLine(out.text, 90);
  return out;
}

/**
 * 会话行首「谁开的」：/api/collab/family 的 links → Map（这一家的会话 id → { agent, sessionId, title }，即开它的那个会话；
 * title = 链接里记的父会话标题 parentTitle，没有为 ''）。只收子会话是这一家的（link.agent === agent）、父会话还在的。
 * 链接上别的字段（toolUseId 等）不看。
 */
export function originIndex(links, agent) {
  const out = new Map();
  for (const l of Array.isArray(links) ? links : []) {
    if (!l || !l.id || !l.parent) continue;
    if ((l.agent || 'claude') !== agent) continue;
    const pa = normAgent(l.parentAgent || 'claude');
    if (!pa) continue;
    out.set(String(l.id), { agent: pa, sessionId: String(l.parent), title: typeof l.parentTitle === 'string' ? l.parentTitle.trim() : '' });
  }
  return out;
}

/**
 * 工具里写的会话目标（send_message 的 to、start_session 开出来的那个）→ { agent, sessionId } | null（认不出 / 是调用号）。
 *   to     会话 id、名字、'<agent>:<id>'，或 call_xxxxxxxx（调用号不可点：会话可能还没开出来）
 *   links  /api/collab/family 的 links（认名字、认 id 是哪一家）
 */
export function sessionLookup(to, links) {
  const v = String(to || '').trim();
  if (!v || /^call_[0-9a-f]{8}$/.test(v) || /^grp_/.test(v)) return null;
  const ref = parseRef(v);
  if (ref && isAgent(ref.agent) && ref.sessionId) return { agent: ref.agent, sessionId: ref.sessionId };
  for (const l of Array.isArray(links) ? links : []) {
    if (!l) continue;
    if (l.id === v || (l.name && l.name === v)) return { agent: normAgent(l.agent || 'claude'), sessionId: String(l.id) };
  }
  for (const l of Array.isArray(links) ? links : []) {
    if (l && l.parent === v) return { agent: normAgent(l.parentAgent || 'claude'), sessionId: v };
  }
  return null;
}

/**
 * start_session 开出来的会话：结果里写着「id: …」就用它（哪一家看参数 agent，缺省 Claude）；
 * 结果没有（历史里不带工具结果）就按 links 找——父会话是这一条、标题或名字对得上的那个子会话。
 * 没开成的不算：服务端没开成时的回话（src/mcp/session-tools.mjs）开头是「没有开」「没能开」「开不了」「当前会话还没建立好」，
 * 或「「标题」没能开起来」；里面可能列着项目的「id: …」，那不是会话。这种回话也不去按标题找（同一轮里先被拒、再重试成功时，
 * 被拒的那次不能顶替成功的那条）。
 * taken（可选，Set<会话 id>）：前面的调用已经认走的会话。按 links 找时跳过它们、取最早的那条——同一条线程里几次调用同一个标题
 *（第 1 轮与第 5 轮都派过「代码审查」）才能一一对上；调用方照先后逐个调、把认到的 id 放进去。
 */
const NOT_STARTED_RE = /^\s*(?:没有开|没能开|开不了|当前会话还没建立好|「[^」\n]{0,200}」没能开起来)/; // i18n-ignore：服务端回话的开头
export function spawnedSession({ args = {}, result = '', sid = '', host = '', links = [], taken = null } = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const agent = normAgent(a.agent) || 'claude';
  const text = String(result || '');
  if (NOT_STARTED_RE.test(text)) return null;
  const m = /\bid: ([A-Za-z0-9_.:-]+?)(?=[，,）)\s]|$)/.exec(text);
  if (m && !/^call_/.test(m[1])) return { agent, sessionId: m[1] };
  const title = String(a.title || '').trim();
  const name = String(a.name || '').trim();
  if (!sid || (!title && !name)) return null;
  const hits = (Array.isArray(links) ? links : []).filter((l) => l && l.parent === sid && (l.parentAgent || 'claude') === host
    && ((title && l.title === title) || (name && l.name === name)));
  if (taken) hits.sort((x, y) => (Number(x.at) || 0) - (Number(y.at) || 0));
  const l = hits.find((x) => !(taken && taken.has(String(x.id))));
  return l ? { agent: normAgent(l.agent || 'claude'), sessionId: String(l.id) } : null;
}
