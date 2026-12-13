// Antigravity 侧栏拖放协同状态与动作：
//   · 会话拖进输入栏 / 侧栏另一条会话 = 引用这段对话（导出 Markdown 到 uploads 当附件挂进草稿）；
//   · 工作空间拖进输入栏 = 直接引用这个文件夹（零拷贝挂入 kind:'folder' 附件）。
// 鼠标 HTML5 拖拽在跨组件共享状态时经 agySideDrag 同步；触屏长按拿起走全局 lib/dragdrop.svelte.js。
// 12-13 起任何一家的会话（Claude / Codex / Antigravity / dimensio）都能引进来：载荷与整理走 lib/sessionRef.svelte.js，
// 本页的会话行 dragstart 时同时写跨家的 SESSION_DT；落点统一认 sessionRefOf / peekSessionDT / readSessionDT。

import { agy, pushAgyFolder } from './store.svelte.js';
import { normCmpDir } from './session-groups.js';
import { dropToast } from '../dragdrop.svelte.js';
import { sessionRefOf, peekSessionDT, readSessionDT, dtHasSessionRef, canQuoteInto, quoteIntoDraft } from '../sessionRef.svelte.js';
import { t } from '../i18n.js';

export const AGY_CHAT_REF = 'agy-session';
export const AGY_PROJ_REF = 'agy-project';
export const AGY_SIDE_DT = 'application/x-bridge-agy-side';

export const CHAT_GHOST_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12.2c0 3.9-3.6 7-8 7-1.1 0-2.2-.2-3.1-.6L4.5 20l1.2-3.5C4.6 15.3 4 13.8 4 12.2c0-3.9 3.6-7 8-7s8 3.1 8 7z"/><path d="M8.6 11h6.8M8.6 14h4.2"/></svg>';

// 当前鼠标 HTML5 拖拽载荷（跨 Sidebar / SessionRow / Composer 共享）
export const agySideDrag = $state({
  kind: '',     // '' | 'session' | 'project'
  id: '',
  path: '',
  title: '',
  cwd: '',
});

// 同步副本，避免 dragstart/dragover 在 Svelte flush 前读到旧值
let rawSideDrag = null;
export const getRawAgySideDrag = () => rawSideDrag;

export function beginAgyMouseDrag(rec) {
  rawSideDrag = rec;
  // 延迟一拍改响应式状态：dragstart 内同步改 DOM（如收起会话行、亮起落点）会导致 Chromium 立刻取消拖拽
  setTimeout(() => {
    if (rawSideDrag !== rec) return;
    Object.assign(agySideDrag, {
      kind: rec.kind || '',
      id: rec.id || '',
      path: rec.path || '',
      title: rec.title || '',
      cwd: rec.cwd || '',
    });
  }, 0);
}

export function endAgyMouseDrag() {
  rawSideDrag = null;
  Object.assign(agySideDrag, { kind: '', id: '', path: '', title: '', cwd: '' });
}

export const isAgyChatRef = (p) => p?.type === AGY_CHAT_REF && !!p.id;
export const isAgyProjRef = (p) => p?.type === AGY_PROJ_REF && !!p.path;

export function canQuoteAgy(id, curId = agy.sessionId) {
  return canQuoteRefAgy({ agent: 'agy', id }, curId);
}

/** 任何一家的会话 ref（{ agent, id, title, cwd }）能不能引进本页草稿：不引当前对话自己、不重复引 */
export function canQuoteRefAgy(ref, curId = agy.sessionId) {
  if (!ref?.id) return false;
  return canQuoteInto(agy.draftAtts, ref, { selfAgent: 'agy', selfId: curId || '' });
}

/** 手指拖放的载荷 → 会话 ref（本页旧的 agy-session 与跨家的 bridge-session 都认）；不是会话回 null */
export const agyRefOfPayload = (p) => sessionRefOf(p);

/**
 * 鼠标 dragover 用：拖着的是不是一条会话（任何一家）。同窗口的拿得到是哪一条；
 * 别的窗口拖进来的只知道「是一条会话」（id 为空，落下时再判）。不是会话回 null。
 */
export function peekAgyMouseRef(ev) {
  const r = peekSessionDT(ev);
  if (r) return r;
  const s = rawSideDrag;
  return s?.kind === 'session' && s.id ? { agent: 'agy', id: s.id, title: s.title || '', cwd: s.cwd || '' } : null;
}
/** 鼠标 drop 用：读出那条会话（读 dataTransfer，读不到退回同窗口记下的那条） */
export function readAgyMouseRef(ev) {
  if (dtHasSessionRef(ev)) {
    const r = readSessionDT(ev);
    if (r) return r;
  }
  const s = rawSideDrag;
  return s?.kind === 'session' && s.id ? { agent: 'agy', id: s.id, title: s.title || '', cwd: s.cwd || '' } : null;
}
/** dragover 时能不能放：别的窗口来的（id 未知）先放行，落下再判 */
export const mayDropAgyRef = (ref, curId = agy.sessionId) => !!ref && (!ref.id || canQuoteRefAgy(ref, curId));

/** 拖到某条会话行上（切过去再引用）能不能放：只排除那一行自己；重复引用切过去之后由 quoteRefIntoAgy 判 */
export const mayDropOnAgyRow = (ref, rowId) => !!ref && !(ref.agent === 'agy' && ref.id && ref.id === rowId);

/** 把任何一家的会话引进本页草稿：被引的那一家整理成 Markdown，挂成 kind:'chat' 的附件（带 quoteAgent） */
export function quoteRefIntoAgy(ref) {
  return quoteIntoDraft(ref, {
    list: agy.draftAtts,
    selfAgent: 'agy',
    selfId: agy.sessionId || '',
    make: (r) => ({
      path: '',
      name: r.title || t('未命名对话'),
      kind: 'chat',
      quoteId: r.id,
      quoteAgent: r.agent,
      url: '',
      count: null,
      pending: true,
    }),
    fill: (live, r) => {
      live.path = r.path;
      live.name = r.name || live.name;
      live.count = Number(r.count) || 0;
      live.pending = false;
    },
  });
}

export function canRefAgyFolder(dirPath) {
  const key = normCmpDir(dirPath);
  if (!key) return false;
  return !agy.draftAtts.some((a) => a.path && normCmpDir(a.path) === key);
}

/** 引本页（Antigravity）自己的会话：走通用的 quoteRefIntoAgy */
export function quoteAgySession({ id, title = '', cwd = '' } = {}) {
  if (!id) return Promise.resolve(false);
  return quoteRefIntoAgy({ agent: 'agy', id: String(id), title, cwd });
}

export function refAgyFolder({ path: dirPath, name = '' } = {}) {
  const key = normCmpDir(dirPath);
  if (!key) return false;
  if (agy.draftAtts.some((a) => a.path && normCmpDir(a.path) === key)) {
    dropToast(t('这个文件夹已经引用过了'));
    return false;
  }
  const label = name || String(dirPath).split(/[\\/]/).filter(Boolean).pop() || 'folder';
  pushAgyFolder(dirPath, label);
  dropToast(t('已引用文件夹「{name}」', { name: label }));
  return true;
}

// 干净的 HTML5 拖拽幽灵卡（复用 app.css 里的 .bridge-side-ghost）
export function makeAgyDragGhost(ev, text, kind = 'session') {
  try {
    const g = document.createElement('div');
    g.className = 'bridge-side-ghost' + (kind === 'project' ? ' proj' : '');
    const ic = document.createElement('span');
    ic.className = 'ic';
    ic.style.display = 'inline-flex';
    ic.style.alignItems = 'center';
    ic.innerHTML = kind === 'project'
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12.2c0 3.9-3.6 7-8 7-1.1 0-2.2-.2-3.1-.6L4.5 20l1.2-3.5C4.6 15.3 4 13.8 4 12.2c0-3.9 3.6-7 8-7s8 3.1 8 7z"/></svg>';
    const tx = document.createElement('span');
    tx.className = 't';
    tx.textContent = text || '';
    g.append(ic, tx);
    document.body.appendChild(g);
    ev.dataTransfer.setDragImage(g, 16, Math.round(g.offsetHeight / 2) || 16);
    setTimeout(() => g.remove(), 0);
  } catch {}
}
