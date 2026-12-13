// 跨 agent 的「引用对话」（维护者 12-13：任何一家的会话都能拖进任何一家的输入栏）。
//
// 四个分页原来各管各的：Claude 只认 claude-session、Codex 只认 codex-thread、Antigravity 只认 agy-session，dimensio 有自己的
// 会话引用。这里给出一种大家都认的载荷，外加「按被引的那一家去整理」：
//   · 手指那套（lib/dragdrop 的 beginDrag）：载荷 { type: SESSION_REF, agent, id, name, cwd }；各页旧的自家类型也照认（sessionRefOf）。
//   · 鼠标那套（HTML5 拖拽）：dataTransfer 里放 SESSION_DT（JSON { agent, id, title, cwd }）。dragover 时浏览器只给看 types、
//     不给读内容，所以同一个窗口里拖的还会把这份记在 sessionDrag 里（dragover 要判「是不是自己」时读它）；从别的窗口拖进来的
//     （桌面壳的独立分页窗口）只能落下时再读。
//   · 落下 = 被引的那一家把那段对话整理成 Markdown 落进用户自己的 uploads（四家同一个目录），页面把它当一张 kind:'chat' 的附件
//     挂进自己的草稿（quoteIntoDraft），附件带 quoteAgent——发送后对话卡点开时去那一家打开（openQuoted）。
//     存盘名格式见服务端 src/runtime/chat-ref.mjs（parseChatRefName 是它的前端同款）。
import { api } from './api.js';
import { beginDrag, drag, dragScrollGuard, dragShown, dropToast, makeHold } from './dragdrop.svelte.js';
import { t, tr } from './i18n.js';

export const SESSION_REF = 'bridge-session';
export const SESSION_DT = 'application/x-bridge-session';
import { REF_AGENTS, isRefAgent, parseChatRefName } from './chatRefName.js';
export { REF_AGENTS, isRefAgent, parseChatRefName };   // 存盘名的认法在 chatRefName.js（不带 rune，node --test 引得动）

// 各页旧的手指载荷类型 → 哪一家（值与 lib/chatQuote.js、lib/agy/chat-quote、lib/codex/chrome/sideDnd 里的常量一致，这里不引它们免得绕圈）
const LEGACY_TYPES = { 'claude-session': 'claude', 'agy-session': 'agy', 'codex-thread': 'codex' };

/** 任何一种会话载荷 → { agent, id, title, cwd }；不是会话就 null */
export function sessionRefOf(p) {
  if (!p || typeof p !== 'object' || !p.id) return null;
  const agent = p.type === SESSION_REF ? p.agent : LEGACY_TYPES[p.type];
  if (!isRefAgent(agent)) return null;
  return { agent, id: String(p.id), title: String(p.name || p.title || ''), cwd: String(p.cwd || '') };
}
export const isSessionRef = (p) => !!sessionRefOf(p);

/** 手指拖放的载荷 */
export const sessionPayload = (ref) => ({ type: SESSION_REF, agent: ref.agent, id: ref.id, name: ref.title || '', cwd: ref.cwd || '' });

// ── 鼠标（HTML5）──
// 同一窗口里正在拖的那一条（dragover 判「是不是自己」用）。改响应式状态晚一拍：dragstart 里同步改 DOM 会让 Chromium 当场取消拖拽
export const sessionDrag = $state({ agent: '', id: '', title: '', cwd: '' });
let raw = null;
export const rawSessionDrag = () => raw;

/** dragstart 里调：写进 dataTransfer（别的窗口也读得到）并记下这一条 */
export function setSessionDT(e, ref) {
  raw = { agent: ref.agent, id: String(ref.id), title: ref.title || '', cwd: ref.cwd || '' };
  try {
    e.dataTransfer.setData(SESSION_DT, JSON.stringify(raw));
    if (!e.dataTransfer.effectAllowed || e.dataTransfer.effectAllowed === 'uninitialized' || e.dataTransfer.effectAllowed === 'none') e.dataTransfer.effectAllowed = 'copy';
  } catch {}
  const mine = raw;
  setTimeout(() => { if (raw === mine) Object.assign(sessionDrag, mine); }, 0);
}
export function endSessionDT() {
  raw = null;
  Object.assign(sessionDrag, { agent: '', id: '', title: '', cwd: '' });
}
export const dtHasSessionRef = (e) => {
  try { return Array.from(e?.dataTransfer?.types || []).includes(SESSION_DT); } catch { return false; }
};
/** dragover 用：同窗口的拿得到是哪一条；别的窗口来的只知道「是一条会话」（{ agent: '', id: '' }） */
export function peekSessionDT(e) {
  if (!dtHasSessionRef(e)) return null;
  return raw || { agent: '', id: '', title: '', cwd: '' };
}
/** drop 用：读 dataTransfer（读不到就退回同窗口记下的那条） */
export function readSessionDT(e) {
  try {
    const s = e?.dataTransfer?.getData(SESSION_DT);
    if (s) {
      const o = JSON.parse(s);
      if (o && isRefAgent(o.agent) && o.id) return { agent: o.agent, id: String(o.id), title: String(o.title || ''), cwd: String(o.cwd || '') };
    }
  } catch {}
  return raw ? { ...raw } : null;
}

export const CHAT_GHOST_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12.2c0 3.9-3.6 7-8 7-1.1 0-2.2-.2-3.1-.6L4.5 20l1.2-3.5C4.6 15.3 4 13.8 4 12.2c0-3.9 3.6-7 8-7s8 3.1 8 7z"/><path d="M8.6 11h6.8M8.6 14h4.2"/></svg>';

/** HTML5 拖拽的幽灵卡（app.css 的 .bridge-side-ghost，四页同一张） */
export function sessionDragGhost(e, text) {
  try {
    const g = document.createElement('div');
    g.className = 'bridge-side-ghost';
    const ic = document.createElement('span');
    ic.className = 'ic';
    ic.style.cssText = 'display:inline-flex;align-items:center;width:16px;height:16px';
    ic.innerHTML = CHAT_GHOST_IC;
    const tx = document.createElement('span');
    tx.className = 't';
    tx.textContent = text || '';
    g.append(ic, tx);
    document.body.appendChild(g);
    e.dataTransfer.setDragImage(g, 16, Math.round(g.offsetHeight / 2) || 16);
    setTimeout(() => g.remove(), 0);
  } catch {}
}

// ── 整理 ──
// dimensio 的会话在 harness 里，由 HarnessPage 注册取正文的函数：(ref) => Promise<{ title, turns: [{ role, text }] }>
const sources = new Map();
export function registerQuoteSource(agent, fn) {
  if (typeof fn === 'function') sources.set(agent, fn); else sources.delete(agent);
  return () => { if (sources.get(agent) === fn) sources.delete(agent); };
}

/** 让被引的那一家整理：回 { path, name, count, agent, id } */
export async function fetchQuote(ref) {
  const body = { id: ref.id, ...(ref.title ? { title: ref.title } : {}) };
  if (ref.agent === 'claude') return api.post('/api/session/quote', body);
  if (ref.agent === 'codex') return api.post('/api/codex/session/quote', body);
  if (ref.agent === 'agy') return api.post('/api/agy/session/quote', { ...body, ...(ref.cwd ? { cwd: ref.cwd } : {}) });
  if (ref.agent === 'dimensio') {
    // 页面登记过就用页面的；没有（独立分页窗口没加载 HarnessPage）就直接经反代去 harness 取，不依赖 dimensio 页
    const src = sources.get('dimensio') || (await import('./dimensioQuote.js')).dimensioQuoteTurns;
    const got = await src(ref);
    return api.post('/api/session/quote-turns', { agent: 'dimensio', id: ref.id, title: ref.title || got?.title || '', turns: got?.turns || [] });
  }
  throw new Error(t('引用失败'));
}

const sameRef = (a, ref, selfAgent) => a && a.kind === 'chat' && a.quoteId === ref.id && (a.quoteAgent || selfAgent) === ref.agent;

/** 草稿里还能不能引这一条：不引自己、不重复引 */
export function canQuoteInto(list, ref, { selfAgent, selfId = '' } = {}) {
  if (!ref || !ref.id) return false;
  if (ref.agent === selfAgent && selfId && ref.id === selfId) return false;
  return !(list || []).some((a) => sameRef(a, ref, selfAgent));
}

/**
 * 把一条会话引进某一页的草稿。各页草稿的附件长得不一样，所以由页面给两个函数：
 *   make(ref)        → 先挂进去的那张「正在整理」的附件（要带 kind:'chat'、quoteId、quoteAgent）
 *   fill(live, r)    → 整理好了，把接口回的 { path, name, count } 填进那张（live 是数组里的响应式代理，直改才驱动界面）
 * list 是草稿附件数组（响应式）。回 true = 挂上了。
 */
export async function quoteIntoDraft(ref, { list, selfAgent, selfId = '', make, fill }) {
  if (!ref || !ref.id || !list) return false;
  if (ref.agent === selfAgent && selfId && ref.id === selfId) { dropToast(t('不能引用当前对话自己')); return false; }
  if (list.some((a) => sameRef(a, ref, selfAgent))) { dropToast(t('这个对话已经引用过了')); return false; }
  list.push(make(ref));
  const live = list[list.length - 1];
  try {
    const r = await fetchQuote(ref);
    if (list.indexOf(live) < 0) return false;          // 整理期间被用户移除了
    fill(live, r || {});
    dropToast(t('已引用对话「{title}」', { title: live.name }));
    return true;
  } catch (e) {
    const i = list.indexOf(live);
    if (i >= 0) list.splice(i, 1);
    const why = e?.body?.error || e?.message || '';
    dropToast(why ? t('引用失败：{reason}', { reason: tr(why) }) : t('引用失败'));
    return false;
  }
}

/** 点对话卡：自己这一家的交给页面原来的打开；别家的去那一家的分页打开 */
export async function openQuoted(att, selfAgent, openOwn) {
  const id = att?.quoteId;
  if (!id) return;
  const agent = isRefAgent(att.quoteAgent) ? att.quoteAgent : selfAgent;
  if (agent === selfAgent) { openOwn?.(id); return; }
  const { openAgentSession } = await import('./collab/open.js');
  openAgentSession({ agent, sessionId: id });
}

// ── 工作组块里别家的行：只当拖源（拖进本页的输入栏 = 引用；松在本页的会话行上由页面自己的落点接） ──
// 本页这一家的行各页有自己的拖法（还兼落点）；别家的行四页同一种，由这里给出 GroupBlock 的 dnd 返回值。
const foreignHold = makeHold();
let fingerLift = $state('');   // 手指拎着的那一行（agent:id）
$effect.root(() => {
  $effect(() => { if (!drag.on && fingerLift) fingerLift = ''; });
});
/** 手指正拎着块里别家的一行（各页窄屏抽屉据此在拖过抽屉右缘时自己收起，露出输入栏） */
export const foreignFingerLift = () => !!fingerLift && drag.on;

/**
 * target：GroupBlock 交来的 { agent, sessionId, title }；mouse：本页此刻用不用鼠标拖法（pointer.fine）。
 * onMenu(f)：手指原地按住再松手时出什么（没有就什么都不出）。
 */
export function foreignRowDnd(target, { mouse = false, onMenu = null } = {}) {
  const agent = target?.agent;
  const id = target?.sessionId;
  if (!isRefAgent(agent) || !id) return null;
  const ref = { agent, id: String(id), title: String(target.title || ''), cwd: String(target.cwd || '') };
  const key = agent + ':' + id;
  return {
    draggable: mouse ? 'true' : 'false',
    ondragstart: (e) => {
      if (!mouse) { e.preventDefault(); return; }
      e.stopPropagation();
      setSessionDT(e, ref);
      try { e.dataTransfer.effectAllowed = 'copy'; } catch {}
      sessionDragGhost(e, ref.title);
    },
    ondragend: () => endSessionDT(),
    onpointerdown: (e) => {
      if (e.pointerType === 'mouse') return;
      foreignHold.arm(e, (f) => {
        const ok = beginDrag(sessionPayload(ref), {
          x: f.x, y: f.y, pointerId: f.pointerId, pointerType: f.pointerType, sourceEl: f.el,
          ghost: { name: ref.title, iconHtml: CHAT_GHOST_IC },
          onStay: typeof onMenu === 'function' ? () => onMenu(f) : null,
        });
        if (ok) fingerLift = key;
      });
    },
    onpointermove: (e) => foreignHold.track(e),
    onpointerup: () => foreignHold.disarm(),
    onpointercancel: () => foreignHold.disarm(),
    acts: [[dragScrollGuard]],   // 手指拎起后所在列表别跟着滚（各页侧栏的滚动容器不一定挂了守卫）
    lifted: (sessionDrag.agent === agent && sessionDrag.id === ref.id) || (fingerLift === key && dragShown()),
    over: false,
  };
}
