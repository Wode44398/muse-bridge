// 会话协作的信封解析（纯函数，无 rune；四个分页共用，dimensio 前端另有一份同口径的 TS）。
//
// 服务端怎么拼的见 src/runtime/session-family/envelopes.mjs：
//   <session-message from name title relation [agent call] [kind="brief"] nonce>正文</session-message>   别的会话发来的话 / 父会话派的任务
//   <side-sessions-event> 引言 <note from name title status [agent call] [driver="user"] [receipt="1"] nonce>开头</note> … </side-sessions-event>
//                                                                                子会话的回报；每条 note 带 receipt="1" 的是回执（你发出的消息对方处理完了）
//   <cross-session-message from from-name from-session source>正文</cross-session-message>   官方 Claude Desktop / 终端会话发来的
//   <session-hint>…</session-hint>                          只给模型看的提示，界面上不显示
//   <group-board group rev>…</group-board>                  规划者被唤醒时附的工作笔记（src/collab/groups/board.mjs），界面上不显示
// agent / call 两个属性只在收发两端有一端不是 Claude 时带；属性值里的尖括号、正文里长得像信封的标签都已被服务端改写成 ‹ ›，
// 所以这里按标签直接拆是安全的——正文里夹着的「‹note」「‹/session-message」不是标签，原样留在正文里。
//
// 转进 Antigravity / Codex 会话的消息在它们的历史里是一条「用户消息」，开头由服务端加一两句说明（modules/agy/server/mcp/deliver.mjs、
// modules/codex/server/tools/deliver.mjs），两边逐字一致（服务端有单测对着这几句原文）。

import { normAgent } from './agents.js';

export const RELAY_NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）'; // i18n-ignore：协议里的原文，不是给人看的界面字
// 紧跟其后的权限旁注（只有 Antigravity 加）；第二个是旧写法，历史记录里还有
export const RELAY_AUTH_NOTES = Object.freeze(['（也不算用户的授权。）', '（非用户本人发言，也不算用户的授权。）']); // i18n-ignore：协议里的原文

/** 去掉转发前缀。relayed = 这条是 bridge 转来的（不是用户本人打的）；body = 前缀之后的原文（信封或 CI 事件）。 */
export function stripRelay(text) {
  const s = String(text ?? '');
  const lead = s.length - s.trimStart().length;
  if (!s.startsWith(RELAY_NOTE, lead)) return { relayed: false, body: s };
  let body = s.slice(lead + RELAY_NOTE.length);
  const auth = RELAY_AUTH_NOTES.find((n) => body.startsWith(n));
  if (auth) body = body.slice(auth.length);
  return { relayed: true, body: body.replace(/^\s+/, '') };
}

const TAGS = 'session-message|side-sessions-event|cross-session-message|session-hint|group-board';
const HAS_RE = new RegExp(`<(${TAGS})\\b`);
/** 文字里有没有信封（含只给模型看的 session-hint、group-board：它们也要从气泡里藏掉）。 */
export function hasEnvelope(text) {
  return typeof text === 'string' && HAS_RE.test(text);
}

const ATTR_RE = /(\w[\w-]*)="([^"]*)"/g;
function attrs(s) {
  const out = {};
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(s))) out[m[1]] = m[2];
  return out;
}
const CALL_RE = /^call_[0-9a-f]{8}$/;
const callOf = (v) => (CALL_RE.test(v || '') ? v : '');

/**
 * 拆信封 → { parts, rest }。rest = 拆完剩下的文字（用户自己打的字）。
 *   parts[i] = { kind: 'message', from, agent, name, title, relation, brief, call, body }
 *            | { kind: 'event', receipt, notes: [{ from, agent, name, title, status, call, driver?, receipt, text }] }
 *            | { kind: 'peer', from, name, fromSession, source, body }
 *            | { kind: 'board', group, rev, body }
 * agent 缺省 ''（= 和收信的同一家）；只认 claude / agy / codex / dimensio。
 * 顺序：消息、回报与回执、跨会话消息、看板块（同原来 sessionFamily 的 parseSessionText，看板块是新加的、排最后）。
 */
export function parseEnvelopes(text) {
  const parts = [];
  if (!hasEnvelope(text)) return { parts, rest: text || '' };
  // 跨会话信封最先拆、正文原样留着不再往里解析：别的 Claude 会话发来的话里夹着 bridge 自己的信封，
  // 不能被拆成「父会话派来的任务」卡，也不能被当成 session-hint 藏掉
  const peers = [];
  let rest = String(text).replace(/<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g, (_, a, body) => {
    const x = attrs(a);
    const fromSession = x['from-session'] || '';
    peers.push({ kind: 'peer', from: x.from || '', name: x['from-name'] || '', fromSession, source: x.source || (/^local_/.test(fromSession) ? 'desktop' : ''), body: body.trim() });
    return '';
  });
  rest = rest.replace(/<session-hint>[\s\S]*?<\/session-hint>/g, '');
  // 看板块先于消息与回报拆：它的正文是规划者 / 用户写的计划，不往里解析
  const boards = [];
  rest = rest.replace(/<group-board\b([^>]*)>([\s\S]*?)<\/group-board>/g, (_, a, body) => {
    const x = attrs(a);
    boards.push({ kind: 'board', group: x.group || '', rev: Number(x.rev) || 0, body: body.trim() });
    return '';
  });
  rest = rest.replace(/<session-message\b([^>]*)>([\s\S]*?)<\/session-message>/g, (_, a, body) => {
    const x = attrs(a);
    parts.push({
      kind: 'message', from: x.from || '', agent: normAgent(x.agent), name: x.name || '', title: x.title || '',
      relation: x.relation || 'linked', brief: x.kind === 'brief', call: callOf(x.call), body: body.trim(),
    });
    return '';
  });
  rest = rest.replace(/<side-sessions-event>([\s\S]*?)<\/side-sessions-event>/g, (_, inner) => {
    const notes = [];
    inner.replace(/<note\b([^>]*)>([\s\S]*?)<\/note>/g, (__, a, body) => {
      const x = attrs(a);
      notes.push({
        from: x.from || '', agent: normAgent(x.agent), name: x.name || '', title: x.title || '', status: x.status || 'done', call: callOf(x.call),
        // driver="user"：用户直接在子会话 / 讨论串里聊的那一轮（服务端安静汇报，等协调者下一轮开工时附上）
        ...(x.driver === 'user' ? { driver: 'user' } : {}),
        receipt: x.receipt === '1', text: body.trim(),
      });
      return '';
    });
    // 一块里的 note 要么全是回报、要么全是回执（服务端 eventBlock / receiptBlock 各拼各的）
    parts.push({ kind: 'event', receipt: notes.length > 0 && notes.every((n) => n.receipt), notes });
    return '';
  });
  parts.push(...peers, ...boards);
  return { parts, rest: rest.trim() };
}

/**
 * 第一个信封的来源（同服务端 sourceOfEnvelope）：{ agent, sessionId, title, name, relation, callId, kind[, status][, userTouched] }，没有信封回 null。
 * status 只有回报 / 回执有（那一条的结局：done / failed / stopped）。
 * kind：brief / message / report / receipt。agent 这里缺省按 'claude'（两端都是 Claude 的信封不带它）。
 */
export function envelopeSource(text) {
  const m = /<(session-message|note)\b([^>]*)>/.exec(stripRelay(text).body);
  if (!m) return null;
  const a = attrs(m[2]);
  const note = m[1] === 'note';
  const kind = note ? (a.receipt === '1' ? 'receipt' : 'report') : (a.kind === 'brief' ? 'brief' : 'message');
  return {
    agent: a.agent === undefined ? 'claude' : normAgent(a.agent),
    sessionId: a.from || '', title: a.title || '', name: a.name || '',
    relation: note ? (kind === 'receipt' ? 'linked' : 'child') : (a.relation || ''),
    callId: callOf(a.call), kind,
    ...(note && NOTE_STATUS_RE.test(a.status || '') ? { status: a.status } : {}),
    ...(a.driver === 'user' ? { userTouched: true } : {}),
  };
}
const NOTE_STATUS_RE = /^[a-z]{1,16}$/;

// 主页「＋新目标」开规划者会话时，服务端在用户写的目标后面另起一段补一句给模型的话（src/collab/groups/lifecycle.mjs 的 bootText）：
//   「（bridge：上面是用户在主页开的一个工作目标，工作组 grp_xxxxxxxx。你是这个组的规划者：……）」
// 那不是用户写的，界面上不照登——用户气泡里只留目标。认的是这一句的开头与它在末尾的位置，中间的说法以后改了也摘得掉；
// 不在末尾的、用户自己写的括号都不动。（dimensio 的前端自带一份同样的：harness/web/src/lib/collab-inpage.ts）
const BOOT_NOTE_HEAD = '（bridge：上面是用户在主页开的一个工作目标'; // i18n-ignore：协议里的原文
const BOOT_NOTE_RE = /\n\n（bridge：上面是用户在主页开的一个工作目标，工作组 grp_[0-9a-f]{8}。[^（）]*）\s*$/; // i18n-ignore
export function stripBootNote(text) {
  const s = String(text ?? '');
  return s.includes(BOOT_NOTE_HEAD) ? s.replace(BOOT_NOTE_RE, '') : s;
}
// 标题用的那一份（同服务端 src/runtime/session-family/envelopes.mjs 的 dropBootNote）：
// 主页「＋新目标」开的规划者会话，首条 = 目标 + 空行 +「（bridge：上面是用户在主页开的一个工作目标，工作组 …。……）」
//（src/collab/groups/lifecycle.mjs 的 bootText）。占位标题、在跑表「这一轮开头那句」取的都是首条开头：目标短的时候那句话
// 跟着露出来，多半还被截成半句。标题只留目标：从那一句的开头截掉——整句、被截短的半句都认（至少要有「（bridge：上面是」这几个字，
// 而且它前面得有目标；开头就是它的不动）。
const BOOT_NOTE_FULL = '（bridge：上面是用户在主页开的一个工作目标'; // i18n-ignore：协议里的原文
const BOOT_NOTE_MIN = '（bridge：上面是'; // i18n-ignore
export function dropBootNote(text) {
  const s = text == null ? '' : String(text);
  const i = s.indexOf(BOOT_NOTE_MIN);
  if (i <= 0) return s;
  const tail = s.slice(i).replace(/[…\s]+$/, '');
  if (!(tail.startsWith(BOOT_NOTE_FULL) || BOOT_NOTE_FULL.startsWith(tail))) return s;
  return s.slice(0, i).replace(/\s+$/, '');
}

const clip = (s, max) => {
  const v = String(s || '').replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, Math.max(1, max - 1)) + '…' : v;
};
const stripTags = (s) => String(s || '').replace(/<[^>\n]{1,400}>/g, ' ');

/**
 * 给标题用：去掉转发前缀与信封标签，只留正文开头（≤ max 字）。不是转来的、也没有信封的文字原样截断。
 * 在跑表里别家被转来消息开的会话，title / userText 可能是「前缀 + 信封」截到 200 字的半截——半截也尽量取到正文：
 * 消息取信封正文，回报取第一条 note 的正文；截在开标签里、或只剩引言时回 ''（调用方自己兜底）。
 * 信封上的 title 属性是【发信那个会话】的标题，不是这条消息的内容，不拿来顶替。
 */
export function plainOfRelay(text, max = 120) {
  const { relayed, body } = stripRelay(text);
  if (!relayed && !hasEnvelope(body)) return clip(body, max);
  const { parts, rest } = parseEnvelopes(body);
  const msg = parts.find((p) => p.kind === 'message' || p.kind === 'peer');
  if (msg) return clip(msg.body, max);
  const ev = parts.find((p) => p.kind === 'event' && p.notes.length);
  if (ev) return clip(ev.notes[0].text, max);
  // 没有完整的信封：多半是被截断的半截
  const src = hasEnvelope(body) ? body : rest;
  const open = /<(session-message|note)\b([^>]*)(>?)/.exec(src);
  if (open) {
    if (!open[3]) return '';                                           // 开标签都没截全：没有正文可取
    const after = src.slice(open.index + open[0].length).replace(/<\/(session-message|note|side-sessions-event)>[\s\S]*$/, '');
    return clip(stripTags(after), max);
  }
  if (/<side-sessions-event\b/.test(src)) return '';                   // 只截到引言，没有可用的正文
  return clip(stripTags(src), max);
}
