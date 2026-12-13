// 对话里的往来卡（派出 / 转来 / 回报）：信封 → 卡的条目。纯函数，无 rune、无 i18n，四个分页用同一个函数。
//
// 信封的格式与解析在 envelope.js（服务端怎么拼的见 src/runtime/session-family/envelopes.mjs）；这里把拆出来的各段
// 换成共用组件 components/collab/inpage/RelayCard.svelte 认的条目：
//   { k: 'out',  rows: [{ agent, sessionId, title, hint? }] }            这条会话派出去的任务（各页从自己的工具调用里攒，outItem）
//   { k: 'in',   from, source, relation, title, text, brief, call, detail }   别的会话交来的任务或消息
//   { k: 'back', receipt, notes: [{ agent, sessionId, title, name, open, status, user, text, call }] }   派出去的会话交回的结果 / 回执
//                                 （status：done / failed / stopped；'' = 认不出结局，卡上不画状态词）
//   { k: 'sent', to: { agent, sessionId, title }, at }                  成员这一侧：这一轮的结果已经交给了谁（reportsForTurns → sentItem）
// 其中
//   from    { agent, sessionId, title, name, open }：来源会话；open = 这个来源点得开（是 bridge 里的会话，不是调用号、也不是 Desktop / 终端里的）
//   source  '' = bridge 里的会话；'desktop' / 'terminal' / 'peer' = 官方 Claude Desktop / 终端 / 别的 Claude 会话经 CLI 通道发来的
//   detail  null 或 { group, goal, planner, background, files }：任务说明里收进「详情」的那几样（见 splitBrief）
// 往来卡只看信封，协作空间内外是同一套（方案第 6 节）。只给模型看的块（session-hint、group-board）不出条目。
import { parseEnvelopes, envelopeSource, stripRelay } from './envelope.js';
import { normAgent } from './agents.js';
import { findRow } from './viewCore.js';
import { relayView } from '../collabRelay.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => Number(v) || 0;
const CALL_RE = /^call_[0-9a-f]{8}$/;
const canOpen = (id) => !!id && !CALL_RE.test(String(id));

// —— 任务说明 ——
// 服务端怎么拼的（bridge：src/runtime/session-family/spawn.mjs 的 briefText；dimensio：harness/server/session-family.ts 的 briefText，同一格式）：
//   [「【背景】\n」+ 背景]  「\n\n」  「【任务】\n」+ 任务  [「\n\n」「【附带的文件】（……）\n」+ 一串 <document> 块]
// 在协作空间里派活时，背景的最前面由服务端加一段组头（src/collab/groups/board.mjs 的 memberHeader）：
//   「【工作组】你是工作组 grp_xxxxxxxx「目标」的组员（规划者：<名称>「<标题>」）。这一轮的结论……不要自己改计划。」+ 空行 + 原来的背景
//   组头超过 420 字时截到 420 字、末尾换成省略号（目标最多 200 字，平时截不到）。
// 背景与任务都是模型写的，里面可以有任何东西——空行、引号，甚至它自己收到的那份说明整段贴进来。所以两处切法都不靠猜：
//   · 任务从哪开始（见 splitBrief）：只认顶格、后面紧跟换行的小标题（服务端拼的就是这个样子，句子里提到的「见【任务】一节」不算），
//     按配对找——「【背景】」开一层、「【任务】」收一层，收掉最外面那一层的「【任务】」才是真的。整段贴进背景的说明自带一对，
//     不会把它里面的「【任务】」当成分界；贴进任务里的那一对在分界之后，不受影响。
//     认不准的只剩一种：背景里单贴了一段「【任务】…」而没带它的「【背景】」——这时切早了，正文里多出背景的后半截，没有内容被藏起来。
//     （要一点不差得服务端配合：拼之前把模型给的背景 / 任务里顶格的这几个小标题改写掉。）
//   · 组头到哪结束：认组头自己的最后一句（HEAD_END），不按空行——用户或规划者写的目标里可以有空行。
const BG = '【背景】', TASK = '【任务】', FILES = '【附带的文件】', GROUP_HEAD = '【工作组】'; // i18n-ignore：协议里的原文
const HEAD_END = '不要自己改计划。'; // i18n-ignore：组头的最后一句
const HEAD_MEMBER = '」的组员（规划者：', HEAD_TAIL = '）。这一轮的结论写在'; // i18n-ignore：组头里目标之后、规划者之后的固定文字
const HEADER_MAX = 420;   // 组头的上限：超了截到这么长、末尾是省略号
const DOC_RE = /<document\s+name="([^"]*)"(?:\s+path="([^"]*)")?/g;
const LINE_MARK = /(?:^|\n)[ \t]*【(背景|任务)】[ \t]*(?=\n|$)/g; // i18n-ignore
const ANY_MARK = /【(背景|任务)】/g; // i18n-ignore
// 文字里的小标题，照先后：[{ bg /* 是「【背景】」 */, at /* 「【」的位置 */, end }]。整段没有换行（被压成一行的半截原文）时退到认任意位置的
function marksOf(s) {
  const out = [];
  for (const m of s.matchAll(s.includes('\n') ? LINE_MARK : ANY_MARK)) {
    out.push({ bg: m[1] === '背景', at: m.index + m[0].indexOf('【'), end: m.index + m[0].length }); // i18n-ignore
  }
  return out;
}

/**
 * 拆任务说明（格式与两处切法的道理见上面那段）：
 *   → { text, background, group, goal, planner, files, sections }
 *   text        任务那一段（卡的正文）；不是这种写法的说明整段都是 text，sections 为假
 *   background  背景那一段去掉组头之后剩下的
 *   group       组头里的组号（grp_xxxxxxxx）。组头是写给模型的话，界面上不照登，只留组号；goal / planner 是从组头里顺手读出来的
 *               目标与规划者（「<名称>「<标题>」」或「暂缺」；读不到为 ''），页内视图里查不到这个组时垫着用（见 inDetail）
 *   files       附带的文件 [{ name, path }]（全文不进卡）
 * 说明被截断过也尽量拆：组头没截完时背景里剩下的都算组头；连任务那一段都没截到时 text 为 ''。
 */
export function splitBrief(body) {
  const src = String(body ?? '');
  const out = { text: src.trim(), background: '', group: '', goal: '', planner: '', files: [], sections: false };
  let rest = src.replace(/^\s+/, '');
  let bg = '';
  const ms = marksOf(rest);
  if (!ms.length || ms[0].at !== 0) return out;
  out.sections = true;
  if (ms[0].bg) {
    // 配对：收掉最外面那一层的「【任务】」是分界；背景里多写了一个「【背景】」（配不平）时退到最后一个「【任务】」
    let depth = 1, cut = null, last = null;
    for (const m of ms.slice(1)) {
      if (m.bg) { depth++; continue; }
      last = m;
      if (--depth === 0) { cut = m; break; }
    }
    cut = cut || last;
    bg = rest.slice(ms[0].end, cut ? cut.at : rest.length);
    rest = cut ? rest.slice(cut.end) : '';
  } else rest = rest.slice(ms[0].end);   // 没有背景：开头就是「【任务】」，后面整段都是任务
  const f = rest.lastIndexOf('\n' + FILES);
  if (f >= 0) {
    const tail = rest.slice(f + 1 + FILES.length);
    const files = [...tail.matchAll(DOC_RE)].map((m) => ({ name: m[1], path: m[2] || '' }));
    if (files.length) { out.files = files; rest = rest.slice(0, f); }
  }
  out.text = rest.trim();
  bg = bg.trim();
  if (bg.startsWith(GROUP_HEAD)) {
    let end = bg.indexOf(HEAD_END);
    if (end >= 0) end += HEAD_END.length;
    // 服务端自己截过的：正好 420 字、末尾是省略号，后面（有的话）是空行
    else if (bg.length >= HEADER_MAX && bg[HEADER_MAX - 1] === '…' && (bg.length === HEADER_MAX || /\s/.test(bg[HEADER_MAX]))) end = HEADER_MAX;
    // 都对不上（整段原文被截短；或者服务端哪天改了组头的措辞）：有空行就切到第一个空行，没有就剩下的都算组头
    else { const gap = bg.search(/\n[ \t]*\n/); end = gap >= 0 ? gap : bg.length; }
    const head = bg.slice(0, end);
    bg = bg.slice(end).trim();
    out.group = (/grp_[0-9a-f]{8}(?![0-9a-f])/.exec(head) || [''])[0];
    // 目标里可以有引号、括号、空行：从组号后面的第一个「起，到最后一处「」的组员（规划者：」为止
    const open = head.indexOf('「');
    const mid = head.lastIndexOf(HEAD_MEMBER);
    if (open >= 0 && mid > open) {
      out.goal = head.slice(open + 1, mid).trim();
      const from = mid + HEAD_MEMBER.length;
      const tail = head.indexOf(HEAD_TAIL, from);
      const stop = tail >= 0 ? tail : head.indexOf('）。', from);
      out.planner = stop >= 0 ? head.slice(from, stop).trim() : '';
    } else if (open >= 0) out.goal = (/「([\s\S]*?)」的组员/.exec(head) || ['', ''])[1].trim();
  }
  out.background = bg;
  return out;
}

// —— 信封 → 条目 ——
const whoOf = (o, host) => {
  const sessionId = String((o && (o.sessionId ?? o.from)) || '');
  return { agent: normAgent(o && o.agent) || normAgent(host), sessionId, title: String((o && o.title) || ''), name: String((o && o.name) || ''), open: canOpen(sessionId) };
};
function inOf(msg, host) {
  const sp = msg.brief ? splitBrief(msg.body) : null;
  const detail = sp && (sp.group || sp.background || sp.files.length)
    ? { group: sp.group, goal: sp.goal, planner: sp.planner, background: sp.background, files: sp.files } : null;
  return {
    k: 'in', from: whoOf(msg, host), source: '', relation: String(msg.relation || ''), title: '',
    text: sp ? sp.text : String(msg.body || ''), brief: !!msg.brief, call: msg.call || '', detail,
  };
}
const PEER_SOURCES = new Set(['desktop', 'terminal']);
function peerOf(p) {
  return {
    k: 'in', from: { agent: 'claude', sessionId: '', title: String(p.name || p.from || ''), name: '', open: false },
    source: PEER_SOURCES.has(p.source) ? p.source : 'peer', relation: '', title: '', text: String(p.body || ''), brief: false, call: '', detail: null,
  };
}
const noteOf = (n, host) => ({
  ...whoOf(n, host), status: String(n.status || 'done'), user: n.driver === 'user', text: String(n.text || ''), call: n.call || '',
});
// 没有可用的信封时，按结构化来源（服务端 sourceOfEnvelope 的形状：{ agent, sessionId, title, name, relation, callId, kind, userTouched? }）
// 与正文拼一条。来源里什么都认不出（或没给来源）时来源空着——卡头只写「转来」/「回报」；来源与正文都没有回 null。
const NOBODY = { agent: '', sessionId: '', title: '', name: '', open: false };
// 结局只在认得出时才写（服务端给的来源、或信封的开标签上带着）；认不出就空着，卡上不画状态词——
// 不能把在跑时只拿到摘要的那张先画成「已完成」，历史载入后又翻成「失败」
const statusOf = (s) => (s && typeof s === 'object' && typeof s.status === 'string' ? s.status : '');
// 截在标签中间的那半截（历史里只存了开头：「<session-mess」「<session-message from="a" tit」）不是正文，去掉。
// 只认协议里的那几个标签——正文末尾恰好是「a<b」这类不算。
const ENVELOPE_TAGS = ['session-message', 'side-sessions-event', 'cross-session-message', 'note', 'session-hint', 'group-board', 'ci-monitor-event'];
function dropHalfTag(text) {
  const s = String(text ?? '');
  const i = s.lastIndexOf('<');
  if (i < 0 || s.indexOf('>', i) >= 0) return s;
  const tail = s.slice(i + 1).replace(/^\//, '');
  const name = (/^[a-zA-Z-]*/.exec(tail) || [''])[0].toLowerCase();
  const half = tail.length === name.length
    ? name.length >= 2 && ENVELOPE_TAGS.some((t) => t.startsWith(name))      // 截在标签名中间
    : ENVELOPE_TAGS.includes(name) && /^\s/.test(tail.slice(name.length));    // 标签名完整、截在属性里
  return half ? s.slice(0, i).trimEnd() : s;
}
function itemFromSource(source, body, host) {
  const s = source && typeof source === 'object' ? source : null;
  const text = String(body ?? '').trim();
  const known = !!s && !!(normAgent(s.agent) || String(s.sessionId ?? s.from ?? '') || s.title || s.name);
  if (!text && !known) return null;
  const who = known ? whoOf(s, host) : { ...NOBODY };
  const kind = s ? String(s.kind || '') : '';
  const call = String((s && s.callId) || '');
  if (kind === 'report' || kind === 'receipt') {
    return { k: 'back', receipt: kind === 'receipt', notes: [{ ...who, status: statusOf(s), user: !!s.userTouched, text, call }] };
  }
  return { ...inOf({ relation: String((s && s.relation) || ''), brief: kind === 'brief', call, body: text }, host), from: who };
}

/**
 * 一段文字里的信封 → 往来卡的条目。
 *   text    原文（Antigravity / Codex 历史里带转发前缀的、Claude 气泡里不带的都行）
 *   host    收信的这一家（'claude' / 'agy' / 'codex' / 'dimensio'）：信封里 agent 为空表示「和收信的同一家」，这里换成它
 *   source  服务端给的结构化来源（实时事件的 source、总线的 relaySource；有就给）：信封不完整时用它认来源与种类
 * → { items, rest, relayed, ci }
 *   items    照信封的先后（消息、回报与回执、Desktop / 终端来信）；一个信封一张卡
 *   rest     拆完剩下的文字（用户自己打的字；只给模型看的块已经去掉）；没有信封时就是原文
 *   relayed  这段是 bridge 转来的（开头有转发前缀）或拆出了卡：不该整段画成用户气泡
 *   ci       这是拉取请求的检查结果（不是往来卡，各页照原来的画法；这时 rest 是它的正文）
 * 拆不出信封时的两种回退（四页同一口径，各页不用自己拼）：
 *   · 既没有转发前缀、也没有信封，但给了 source（实时事件、总线上「这一轮开头那句」带的是已经摘过的正文）：按来源拼一张，rest 为 ''；
 *   · 带转发前缀、拆不出信封、还剩正文（历史里只存了半截、或旧写法）：剩下的字也是 bridge 转来的，给一张来源不明的转来卡
 *    （卡头只写「转来」），rest 为 ''。不带前缀的（Claude 的气泡）剩下的是用户自己打的字，照旧留在 rest 里、不出卡。
 */
export function relayItems(text, { host = '', source = null } = {}) {
  const raw = String(text ?? '');
  const view = relayView(raw, { source, host });
  if (!view) {
    const one = source && typeof source === 'object' ? itemFromSource(source, raw, host) : null;
    return one ? { items: [one], rest: '', relayed: true, ci: false } : { items: [], rest: raw, relayed: false, ci: false };
  }
  if (view.kind === 'ci') return { items: [], rest: view.text, relayed: true, ci: true };
  const prefixed = stripRelay(raw).relayed;
  const { parts, rest } = parseEnvelopes(view.body);
  const items = [];
  for (const p of parts) {
    if (p.kind === 'message') items.push(inOf(p, host));
    else if (p.kind === 'event') { if (p.notes.length) items.push({ k: 'back', receipt: !!p.receipt, notes: p.notes.map((n) => noteOf(n, host)) }); }
    else if (p.kind === 'peer') items.push(peerOf(p));
  }
  if (items.length) return { items, rest, relayed: true, ci: false };
  // 没有完整的信封（历史里只存了半截，或旧写法的回报块）：来源与种类照 relayView 认出来的，正文取得到多少算多少
  const body = dropHalfTag(view.text);
  if (view.kind === 'message' && (view.from || body)) {
    const src = envelopeSource(raw);
    const brief = (source && source.kind === 'brief') || (!!src && src.kind === 'brief');
    const part = { ...(view.from || {}), relation: (source && source.relation) || (src && src.relation) || '', brief, call: (source && source.callId) || (src && src.callId) || '', body };
    return { items: [inOf(part, host)], rest: '', relayed: true, ci: false };
  }
  if (view.kind === 'report' || view.kind === 'receipt') {
    const notes = view.notes.length ? view.notes.map((n) => noteOf(n, host))
      : [{ ...whoOf(view.from, host), status: statusOf(source) || statusOf(envelopeSource(raw)), user: !!(source && source.userTouched), text: body, call: (source && source.callId) || '' }];
    return { items: [{ k: 'back', receipt: view.kind === 'receipt', notes }], rest: '', relayed: true, ci: false };
  }
  // 只有给模型看的块（session-hint、group-board）或只有转发前缀。带前缀的还剩正文：来源不明的转来卡；其余没有卡，剩下的是正文
  if (prefixed) {
    const one = itemFromSource(source, dropHalfTag(rest), host);
    if (one) return { items: [one], rest: '', relayed: true, ci: false };
  }
  return { items: [], rest, relayed: prefixed, ci: false };
}

/**
 * 派出卡的条目：rows = [{ agent, sessionId, title, hint? }]（hint = 页面自己知道的 { busy, pending }，见 pagesCore.outRow）。
 * 没有可画的行回 null。同一个会话（同一家、同一个会话 id）只留头一行——一张卡里每一行的 id 要唯一；
 * 还没拿到会话 id 的行各算各的（哪怕标题相同），由 outRow 按它们在卡里的序号给 id。
 */
export function outItem(rows) {
  const seen = new Set();
  const list = [];
  for (const r of arr(rows)) {
    const agent = r ? normAgent(r.agent) : '';
    const sessionId = String((r && r.sessionId) || ''), title = String((r && r.title) || '');
    if (!agent || !(sessionId || title)) continue;
    if (sessionId) { const k = agent + ':' + sessionId; if (seen.has(k)) continue; seen.add(k); }
    list.push({ agent, sessionId, title, ...(r.hint ? { hint: { busy: !!r.hint.busy, pending: !!r.hint.pending } } : {}) });
  }
  return list.length ? { k: 'out', rows: list } : null;
}

// —— 转来卡：任务标题与「详情」 ——
// 组头里规划者那一段写的是「<名称>「<标题>」」，名称是服务端的叫法（src/config/agents.mjs 的 label）
const LABEL_AGENT = { 'Claude Code': 'claude', Claude: 'claude', Codex: 'codex', Antigravity: 'agy', dimensio: 'dimensio' };
function plannerOfHead(text) {
  const m = /^([^「]*)「([\s\S]*)」$/.exec(String(text || '').trim());
  const agent = m ? LABEL_AGENT[m[1].trim()] || '' : '';
  return agent ? { agent, sessionId: '', title: m[2].trim() } : null;
}

/**
 * 转来卡要显示的任务标题与「详情」里的各行（RelayCard 用）。
 *   view   页内视图（没有就传 null）；calls = 这条对话所在会话的调用台账（calls.svelte.js 的 callsOf；没有就传 []）
 *   item   relayItems 出的 in 条目；host = { agent, sessionId }：这条对话所在的会话
 * → { title, detail }
 *   title   任务标题（派活时起的那个，只有任务说明才有）：条目自己带了就用它；否则先看信封上的调用号对得上的那条调用，
 *           再看发给这条会话的最早一条派活的调用，再看这条会话在工作组里的派活标题；都没有为 ''
 *   detail  null = 没有可展开的（不出「详情」）；否则 { goal, planner, background, files, report }
 *             goal        工作组的目标：按组号从页内视图取（眼下的目标），视图里没有这个组（已归档、功能没开）就用组头里写的
 *             planner     { agent, sessionId, title } | null：规划者。视图里取得到就用它；取不到时从组头里认出是哪一家（sessionId 为 ''）；
 *                         空缺、认不出就是 null（不出那一行）
 *             background  背景（已去掉组头）；files 附带的文件 [{ name, path }]
 *             report      结果自动交回谁：'planner' = 规划者（来源就是规划者，或认不出来源是不是规划者时）、'source' = 来源会话
 *                        （协作空间之外、或组里由别的成员再派的）；不是任务说明为 ''
 * 协作空间之外没有工作组：只有背景（或附带的文件）才出「详情」。
 */
export function inDetail(view, calls, item, host = {}) {
  const out = { title: '', detail: null };
  if (!item || item.k !== 'in') return out;
  const agent = String((host && host.agent) || ''), sessionId = String((host && host.sessionId) || '');
  if (item.title) out.title = String(item.title);
  else if (item.brief) {
    const mine = arr(calls).filter((c) => c && c.dir === 'in');
    const byCall = item.call ? mine.find((c) => c.id === item.call) : null;
    const spawn = byCall || mine.filter((c) => c.kind === 'spawn').sort((a, b) => num(a.at) - num(b.at))[0] || null;
    const row = !spawn && view && sessionId ? findRow(view, { agent, sessionId }) : null;
    out.title = String((spawn && spawn.title) || (row && row.role === 'member' && row.title) || '');
  }
  const d = item.detail;
  if (!d) return out;
  const G = d.group && view && view.groups ? view.groups[d.group] : null;
  const P = G && !G.vacant ? view.sess[G.planner] : null;
  const planner = P && P.agent ? { agent: P.agent, sessionId: String(P.sessionId || ''), title: String(P.title || '') } : G ? null : plannerOfHead(d.planner);
  const from = item.from || {};
  const toPlanner = !!d.group && (!planner || (planner.agent === from.agent && (!planner.sessionId || !from.sessionId || planner.sessionId === from.sessionId)));
  out.detail = {
    goal: String((G && G.goal) || d.goal || ''), planner, background: String(d.background || ''), files: arr(d.files),
    report: item.brief ? (toPlanner ? 'planner' : 'source') : '',
  };
  return out;
}

// —— 成员这一侧：已回报 ——
const REPORTED = new Set(['done', 'collected']);
// 这条调用在对话里形成过一轮（有对应的转来卡）：在处理、已经处理完、被停下、开跑之后失败的。
// 扣在收件箱里还没送进来的（held）、被拒的（refused）、还没开起来的（starting）、没开跑就失败的（failed 而且没有轮数、没有结束时刻）不算
const formedTurn = (c) => c.state === 'running' || c.state === 'done' || c.state === 'collected' || c.state === 'stopped'
  || (c.state === 'failed' && (num(c.turns) > 0 || num(c.endedAt) > 0));
/**
 * 这条会话里由转来消息开头的各轮，哪几轮的结果已经交回去了。
 *   turns  [{ from: { agent, sessionId }, call? }]，照先后：from = 这一轮开头那张转来卡的来源（条目里的 from），call = 条目上的调用号（有就给）。
 *          只放以转来卡开头的轮；一轮开头有几张转来卡就各放一项
 *   calls  这条会话的调用（calls.svelte.js 的 callsOf）；只看发给它的（dir === 'in'）
 * → 与 turns 等长的数组：交回去了的是 { agent, sessionId, title, at }（交给了谁、什么时候），其余是 null；没有台账全是 null。
 * 对位：
 *   带调用号的轮只按号对（台账里没有这个号——太早、已经裁掉——就是不知道，不拿别的调用顶替）；
 *   不带调用号的轮（两端都是 Claude 的信封不带）按来源会话从后往前对——台账只留最近的，历史也可能只载了后半段。
 *   没形成一轮的调用（formedTurn）不参加从后往前的对位：它们在这条对话里没有对应的转来卡，混进来会把后面几轮整体对错一位。
 * 调用的状态是 done / collected 才算交回去了。
 */
export function reportsForTurns(turns, calls) {
  const list = arr(turns);
  const out = list.map(() => null);
  const incoming = arr(calls).filter((c) => c && c.id && c.dir === 'in' && c.from && c.from.sid);
  if (!incoming.length) return out;
  const byId = new Map(incoming.map((c) => [c.id, c]));
  const used = new Set();
  const put = (i, c) => {
    used.add(c.id);
    if (REPORTED.has(c.state)) out[i] = { agent: c.from.agent || 'claude', sessionId: String(c.from.sid), title: String(c.from.title || ''), at: num(c.endedAt) || num(c.at) };
  };
  const key = (agent, sid) => `${agent || 'claude'}:${sid}`;
  const loose = [];
  list.forEach((t, i) => {
    if (t && t.call) { const c = byId.get(t.call); if (c) put(i, c); }
    else if (t && t.from && t.from.sessionId) loose.push(i);
  });
  const queues = new Map();   // 来源会话 → 它发来的、形成过一轮的调用（旧的在前）
  for (const c of incoming.filter((x) => !used.has(x.id) && formedTurn(x)).sort((a, b) => num(a.at) - num(b.at))) {
    const k = key(c.from.agent, c.from.sid);
    if (!queues.has(k)) queues.set(k, []);
    queues.get(k).push(c);
  }
  for (let n = loose.length - 1; n >= 0; n--) {
    const i = loose[n], q = queues.get(key(list[i].from.agent, list[i].from.sessionId));
    if (q && q.length) put(i, q.pop());
  }
  return out;
}

/** reportsForTurns 的一项 → 「已回报」那一行的条目；null 进 null 出。 */
export const sentItem = (r) => (r && r.sessionId ? { k: 'sent', to: { agent: r.agent, sessionId: r.sessionId, title: r.title || '' }, at: num(r.at) } : null);
