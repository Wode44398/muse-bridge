// Claude 页对话里的往来卡：信封拆出来的段（./envelopes.js 的 parseSessionText）→ 四页共用的往来卡条目（纯函数，无 rune，node:test 直接测）。
//
// 共用的换算在 lib/collab/relayCore.js（relayItems 收整段原文）。Claude 页的挂载点（Thread.svelte 的用户气泡与插话位置、
// PrMsgCard.svelte）拿到的是已经拆好的段，所以这里按段换：口径与 relayCore 的 inOf / peerOf / noteOf 相同——
//   message  → { k: 'in' }：任务说明（brief）经 splitBrief 拆成正文与「详情」（组头摘掉、只留组号）
//   peer     → { k: 'in', source: 'desktop' | 'terminal' | 'peer' }：官方 Claude Desktop / 终端里的会话发来的，来源不可点
//   event    → { k: 'back' }：子会话的汇报与回执（回执 receipt 为真），每条带状态、是不是用户直接聊的那一轮
// 「转自原会话」（relation="source"，转成项目时那张）不是往来，不换（回 null，SessionMsgCard 照原来的画）。
// 另有成员这一侧的「已回报」：由转来消息开头的各轮（relayTurnsAt）交给 relayCore.reportsForTurns 对位。
import { splitBrief } from '../collab/relayCore.js';
import { parseSessionText, openableFrom } from './envelopes.js';
import { hasEnvelope } from '../collab/envelope.js';

const PEER_SOURCES = new Set(['desktop', 'terminal']);
const str = (v) => String(v ?? '');

/**
 * 一段 → 往来卡的条目（RelayCard 的 item）；不是往来（「转自原会话」、认不出的段）回 null。
 * titleOf(会话 id, 信封上记的标题) → 显示用的标题：Claude 自己的会话用侧栏里的名字（用户改过的优先），不给就用信封上的。
 */
export function itemOfPart(part, { titleOf = null } = {}) {
  if (!part) return null;
  const who = (id, agent, title, name) => {
    const a = agent || 'claude', sid = str(id);
    return { agent: a, sessionId: sid, title: (a === 'claude' && titleOf ? titleOf(sid, str(title)) : '') || str(title), name: str(name), open: openableFrom(sid) };
  };
  if (part.kind === 'message') {
    if (part.relation === 'source') return null;
    const sp = part.brief ? splitBrief(part.body) : null;
    const detail = sp && (sp.group || sp.background || sp.files.length)
      ? { group: sp.group, goal: sp.goal, planner: sp.planner, background: sp.background, files: sp.files } : null;
    return {
      k: 'in', from: who(part.from, part.agent, part.title, part.name), source: '', relation: str(part.relation), title: '',
      text: sp ? sp.text : str(part.body), brief: !!part.brief, call: str(part.call), detail,
    };
  }
  if (part.kind === 'peer') {
    return {
      k: 'in', from: { agent: 'claude', sessionId: '', title: str(part.name || part.from), name: '', open: false },
      source: PEER_SOURCES.has(part.source) ? part.source : 'peer', relation: '', title: '', text: str(part.body), brief: false, call: '', detail: null,
    };
  }
  if (part.kind === 'event') {
    const notes = (part.notes || []).map((n) => ({
      ...who(n.from, n.agent, n.title, n.name), status: str(n.status || 'done'), user: n.driver === 'user', text: str(n.text), call: str(n.call),
    }));
    return notes.length ? { k: 'back', receipt: !!part.receipt, notes } : null;
  }
  return null;
}

// —— 成员这一侧：已回报 ——
// 一段文字里开头那几张转来卡的来源：[{ from: { agent, sessionId }, call }]（「转自原会话」不算）。
// 按原文缓存：每个「由转来消息开头的一轮」的末尾都要把整段对话过一遍（流式中每新增一段就来一次），
// 同一条消息的信封不重复解析。有上限，满了丢最早放进去的（Map 按插入先后）；结果只读，别改
const HEADS_MAX = 400;
const headsCache = new Map();
const NONE = Object.freeze([]);
function heads(text) {
  if (!text || !hasEnvelope(text)) return NONE;
  const hit = headsCache.get(text);
  if (hit) return hit;
  const out = Object.freeze(parseSessionText(text).parts
    .filter((p) => p.kind === 'message' && p.relation !== 'source' && p.from)
    .map((p) => Object.freeze({ from: Object.freeze({ agent: p.agent || 'claude', sessionId: str(p.from) }), call: str(p.call) })));
  if (headsCache.size >= HEADS_MAX) headsCache.delete(headsCache.keys().next().value);
  headsCache.set(text, out);
  return out;
}
/** 测试用：缓存里眼下有几条。 */
export const headsCacheSize = () => headsCache.size;
// 一条助手消息里插进来的转来消息（对方在这一轮里投递的）：它们也各对应一次调用，对位时要算上
const steerHeads = (m) => (Array.isArray(m && m.segments) ? m.segments : [])
  .filter((s) => s && s.kind === 'steer' && !s.cancelled && s.text).flatMap((s) => heads(s.text));

/**
 * 对话里第 at 条（助手消息）是不是一轮由转来消息开头的回答的末尾；是 → 这一轮的结果交给谁要看哪几项：
 *   → null（不是一轮的末尾、或这一轮不是转来消息开头的）| { list, mine }
 *   list  整段对话里由转来消息开头的各轮（照先后；一轮开头有几张转来卡、插进来几张就各放一项）——交给 relayCore.reportsForTurns
 *   mine  list 里属于这一轮的那几项的下标（回答之后各出一行「已回报」）
 * 一轮 = 一条用户消息 + 紧跟着的助手消息；末尾 = 下一条不是助手消息的那一条助手消息。
 */
export function relayTurnsAt(messages, at) {
  const list = Array.isArray(messages) ? messages : [];
  const m = list[at];
  if (!m || m.role !== 'assistant' || (list[at + 1] && list[at + 1].role === 'assistant')) return null;
  let j = at;
  while (j > 0 && list[j - 1] && list[j - 1].role === 'assistant') j--;
  const opener = list[j - 1];
  if (!opener || opener.role !== 'user') return null;
  const own = heads(opener.text);
  if (!own.length) return null;   // 不是转来消息开头的一轮（插进来的转来消息不单独成一轮）
  const out = [], mine = [];
  let group = null;               // 当前这一轮已经放进 out 的项的下标；没有转来消息开头时为 null
  for (let k = 0; k < list.length; k++) {
    const x = list[k];
    if (!x) continue;
    if (x.role === 'user') {
      const h = heads(x.text);
      group = h.length ? [] : null;
      for (const it of h) { group.push(out.length); out.push(it); }
      if (k === j - 1) for (const i of group) mine.push(i);
      continue;
    }
    for (const it of steerHeads(x)) {
      if (k >= j && k <= at && group) mine.push(out.length);
      out.push(it);
    }
  }
  return { list: out, mine };
}
