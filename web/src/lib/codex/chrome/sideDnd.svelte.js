// Codex 侧栏拖放（同 Claude / Antigravity 侧栏）：
//   · 线程拖进输入栏或侧栏另一条线程上松手 = 引用那条线程；别家的会话（工作组块里别家的行、别的分页 / 窗口拖来的）同样能引
//     （跨家载荷与整理见 lib/sessionRef.svelte.js；自家线程行 dragstart 时两份载荷都写）
//     （服务端整理成 Markdown 落进 uploads，当一张「引用的对话」附件挂进输入栏，发送时 Codex 按需去读）；
//   · 项目行在项目列表里上下拖 = 换位置（顺序存服务端，跨设备同一份）；拖进对话区 / 输入栏 = 引用这个文件夹
//     （一张「文件夹」附件：发送时路径列进本轮附件，Codex 自己去读里面的东西）。
// 鼠标走 HTML5 拖拽（线程的载荷走 CX_SIDE_DT、项目的走 CX_PROJ_DT，两种互不相认；跨组件共享 cxSideDrag / cxProjDrag）；
// 手指走全站长按拿起（lib/dragdrop.svelte.js，载荷 { type: CX_THREAD_REF | CX_PROJ_REF, id, name[, path] }），
// 原地按住再松手 = 这一行的菜单。

import { codex } from '../store.svelte.js';
import { draft, focusComposer, settleAtts, addAttachments } from '../composer/atts.svelte.js';
import { dropToast } from '../../dragdrop.svelte.js';
import { t } from '../../i18n.js';
import {
  isRefAgent, sessionRefOf, canQuoteInto, quoteIntoDraft, peekSessionDT, readSessionDT, dtHasSessionRef, endSessionDT,
} from '../../sessionRef.svelte.js';

export const CX_THREAD_REF = 'codex-thread';
export const CX_SIDE_DT = 'application/x-bridge-codex-side';
export const CX_PROJ_REF = 'codex-project';
export const CX_PROJ_DT = 'application/x-bridge-codex-project';

export const CHAT_GHOST_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12.2c0 3.9-3.6 7-8 7-1.1 0-2.2-.2-3.1-.6L4.5 20l1.2-3.5C4.6 15.3 4 13.8 4 12.2c0-3.9 3.6-7 8-7s8 3.1 8 7z"/><path d="M8.6 11h6.8M8.6 14h4.2"/></svg>';

/** 鼠标正在拖的线程（驱动落点显形）；raw 是同步副本——dragstart / dragover 不等 Svelte flush。 */
export const cxSideDrag = $state({ id: '', title: '' });
/** 鼠标正在拖的项目：{ id, title, path }。 */
export const cxProjDrag = $state({ id: '', title: '', path: '' });
// 同一时间只拖着一样：raw.kind = 'project' 是项目，其余是线程。两个取值函数各认各的——
// 线程的落点（另一条线程、输入栏的「引用对话」）看不到正在拖的项目，反过来也一样
let raw = null;
export const rawCxSideDrag = () => (raw && raw.kind !== 'project' ? raw : null);
export const rawCxProjDrag = () => (raw && raw.kind === 'project' ? raw : null);

export function beginCxMouseDrag(rec) {
  raw = rec;
  // dragstart 里同步改 DOM（落点显形）会让 Chromium 当场取消这次拖拽：下一拍再动
  setTimeout(() => {
    if (raw !== rec) return;
    if (rec.kind === 'project') Object.assign(cxProjDrag, { id: rec.id, title: rec.title, path: rec.path || '' });
    else Object.assign(cxSideDrag, { id: rec.id, title: rec.title });
  }, 0);
}
export function endCxMouseDrag() {
  raw = null;
  Object.assign(cxSideDrag, { id: '', title: '' });
  Object.assign(cxProjDrag, { id: '', title: '', path: '' });
}

export const isCxThreadRef = (p) => p?.type === CX_THREAD_REF && !!p.id;
/** 这次拖拽（HTML5）是不是一条 Codex 线程：dragover 里读不到 getData，只能看 types。 */
export const dtHasCxThread = (e) => { try { return [...(e.dataTransfer?.types || [])].includes(CX_SIDE_DT); } catch { return false; } };

export const isCxProjRef = (p) => p?.type === CX_PROJ_REF && !!p.id;
/** 这次拖拽（HTML5）是不是一个 Codex 项目。 */
export const dtHasCxProj = (e) => { try { return [...(e.dataTransfer?.types || [])].includes(CX_PROJ_DT); } catch { return false; } };

const dirKey = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
/** 能不能把这个文件夹引进当前输入栏：有目录、没引过。 */
export function canRefCxFolder(path) {
  const k = dirKey(path);
  return !!k && !draft.atts.some((a) => a.kind === 'folder' && dirKey(a.path) === k);
}
/** 把项目的文件夹引进当前输入栏：一张「文件夹」附件（路径已经在服务器上，不用上传）。 */
export function refCxFolder({ path, name = '' } = {}) {
  if (!dirKey(path)) return false;
  if (!canRefCxFolder(path)) { dropToast(t('这个文件夹已经引用过了')); return false; }
  const label = name || String(path).split(/[\\/]/).filter(Boolean).pop() || '';
  addAttachments([{ path, name: label, kind: 'folder' }]);
  focusComposer();
  dropToast(t('已引用文件夹「{name}」', { name: label }));
  return true;
}

// ── 引用对话：任何一家的会话（lib/sessionRef.svelte.js 的 { agent, id, title, cwd }）都能引进 Codex 的输入栏 ──
// 自家线程也走这一套（agent:'codex'）；卡上带 quoteAgent，发送后对话卡点开时去那一家打开。

/** 能不能把这条会话引进「当前开着 curId 的线程」：不引自己，不重复引。ref 没有 id（别的窗口拖来、dragover 时看不到是哪条）= 先放行，落下时再判。 */
export function canQuoteRef(ref, curId = codex.sessionId) {
  if (!ref) return false;
  if (!ref.id) return true;
  return canQuoteInto(draft.atts, ref, { selfAgent: 'codex', selfId: curId || '' });
}
/** 只给自家线程 id 的旧口子（侧栏行之间互拖）。 */
export const canQuoteCx = (id, curId = codex.sessionId) => !!id && canQuoteRef({ agent: 'codex', id }, curId);

let seq = 0;
/** 引进当前输入栏：先放一张「整理中」的卡，被引的那一家整理好再填路径（lib/sessionRef 的 quoteIntoDraft）。 */
export async function quoteRef(ref) {
  if (!ref?.id || !isRefAgent(ref.agent)) return false;
  const p = quoteIntoDraft(ref, {
    list: draft.atts,
    selfAgent: 'codex',
    selfId: codex.sessionId || '',
    make: (r) => ({
      id: 'q' + (++seq).toString(36) + Date.now().toString(36).slice(-4), name: r.title || t('（无标题）'), size: 0, mime: 'text/markdown',
      kind: 'chat', quoteId: r.id, quoteAgent: r.agent, count: null, path: '', progress: 0.5, error: '', thumb: '',
    }),
    fill: (live, r) => {
      if (!r.path) throw new Error('');
      live.path = r.path;
      live.name = r.name || live.name;
      live.count = Number(r.count) || 0;
      live.progress = null;
    },
  });
  focusComposer();
  try { return await p; } finally { settleAtts(); }
}
/** 自家线程（{ id, title }）的旧口子。 */
export const quoteCxThread = ({ id, title = '' }) => quoteRef({ agent: 'codex', id, title, cwd: '' });

/** 手指拖来的载荷是不是一条会话（任何一家，含旧的 'codex-thread'）：是就回 ref。 */
export const refOfPayload = (p) => sessionRefOf(p);

/**
 * 鼠标 dragover：这次拖的是不是一条能引进 curId 的会话（任何一家）。自家线程先看 Codex 自己记的那条；
 * 别家的看 SESSION_DT（同窗口知道是哪条，别的窗口来的只知道「是一条会话」，先放行）。
 */
export function mouseRefOver(e, curId = codex.sessionId) {
  const cx = dtHasCxThread(e) ? rawCxSideDrag() : null;
  if (cx) { const ref = { agent: 'codex', id: cx.id, title: cx.title || '', cwd: '' }; return canQuoteRef(ref, curId) ? ref : null; }
  const p = peekSessionDT(e);
  return p && canQuoteRef(p, curId) ? p : null;
}
/** 鼠标 drop：读出那条会话（别的窗口来的这时才读得到 dataTransfer）。先经 mouseRefOver 放行过才调；
 *  引不了的（别的窗口拖来的正是自己 / 已引过）交给 quoteRef 照常提示，这里不再筛。 */
export function mouseRefDrop(e) {
  const cx = dtHasCxThread(e) ? rawCxSideDrag() : null;
  const ref = cx ? { agent: 'codex', id: cx.id, title: cx.title || '', cwd: '' } : (dtHasSessionRef(e) ? readSessionDT(e) : null);
  return ref && ref.id ? ref : null;
}
/** 鼠标落下后收拾两套拖拽记录（Codex 自己的 + 跨家的）。 */
export function endAnyMouseDrag() { endCxMouseDrag(); endSessionDT(); }

export const FOLDER_GHOST_IC = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2.9 6.4a2 2 0 0 1 2-2h3.2l1.8 1.9H15a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H4.9a2 2 0 0 1-2-2z"/></svg>';

/** 干净的拖拽图（浏览器默认把整行连悬停底色一起截下来）。样式复用 app.css 的 .bridge-side-ghost。kind = 'project' 画文件夹。 */
export function cxDragGhost(e, text, kind = 'thread') {
  try {
    const g = document.createElement('div');
    g.className = 'bridge-side-ghost';
    const ic = document.createElement('span');
    ic.className = 'ic';
    ic.style.cssText = 'display:inline-flex;align-items:center;width:14px;height:14px';
    ic.innerHTML = kind === 'project' ? FOLDER_GHOST_IC : CHAT_GHOST_IC;
    const tx = document.createElement('span');
    tx.className = 't';
    tx.textContent = text || '';
    g.append(ic, tx);
    document.body.appendChild(g);
    e.dataTransfer.setDragImage(g, 16, Math.round(g.offsetHeight / 2) || 16);
    setTimeout(() => g.remove(), 0);
  } catch {}
}
