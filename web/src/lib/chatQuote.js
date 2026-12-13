// 「引用对话」：一条会话拖进另一个对话（输入栏 / 侧栏另一条会话）松手＝把那段对话当背景材料引用进来。
// 和工作空间文件拖进对话同一套语义——不是跳转、不是分屏，而是这次发送多一份附件。
//
// 12-13 起任何一家（Claude / Codex / Antigravity / dimensio）的会话都能引进 Claude 的输入栏：
// 被引的那一家把那段对话整理成一份 Markdown 落进本人 uploads（四家同一个目录，lib/sessionRef.svelte.js 的
// fetchQuote 按来源分派接口），这里把它当一张 kind:'chat' 的附件挂进 compose.attachments，附件带 quoteAgent
// （历史重开时服务端按存盘名认回 quoteAgent，对话卡点开去那一家打开，见 openQuoted）。
//
// 拖拽载荷：手指那套认 sessionRefOf 认得的任何一种（本页自家仍发 { type: CHAT_REF, id, name }）；
// 鼠标那套走 HTML5 拖拽（侧栏自家行 dragRec.kind === 'session'，别家 / 别的窗口来的读 SESSION_DT）。
import { compose, session } from './state.svelte.js';
import { dropToast } from './dragdrop.svelte.js';
import { sessionRefOf, canQuoteInto, quoteIntoDraft } from './sessionRef.svelte.js';
import { t } from './i18n.js';

export const CHAT_REF = 'claude-session';
export const PROJ_REF = 'claude-project';

// 手指载荷是不是「一条会话」（任何一家）：回 { agent, id, title, cwd } 或 null
export const chatRefOf = (p) => sessionRefOf(p);
export const isChatRef = (p) => !!sessionRefOf(p);
export const isProjRef = (p) => p?.type === PROJ_REF && !!p.path;

function normFolderKey(p = '') {
  const s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!s) return '';
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s;
}

export function canRefFolder(dirPath) {
  const key = normFolderKey(dirPath);
  if (!key) return false;
  return !compose.attachments.some((a) => a.path && normFolderKey(a.path) === key);
}

export function refClaudeFolder({ path: dirPath, name = '' } = {}) {
  const key = normFolderKey(dirPath);
  if (!key) return false;
  if (compose.attachments.some((a) => a.path && normFolderKey(a.path) === key)) {
    dropToast(t('这个文件夹已经引用过了'));
    return false;
  }
  const label = name || String(dirPath).split(/[\\/]/).filter(Boolean).pop() || 'folder';
  compose.attachments.push({ path: dirPath, name: label, kind: 'folder', local: true, url: null, pending: false });
  dropToast(t('已引用文件夹「{name}」', { name: label }));
  return true;
}

// 能不能把这条会话引进「当前开着 curId 的这个对话」：不引自己（只在同是 Claude 时才可能是自己），不重复引
// （同一家同一 id 才算重复——Codex 的线程和 Claude 的会话撞 id 也不算）。
// ref 没有 id（别的窗口拖进来、dragover 时还读不到内容）＝先放行，落下读到了再判。
export function canQuoteRef(ref, curId = session.id) {
  if (!ref) return false;
  if (!ref.id) return true;
  return canQuoteInto(compose.attachments, ref, { selfAgent: 'claude', selfId: curId || '' });
}
// 旧签名（只认 Claude 自家的会话 id），留给还按 id 调的地方
export const canQuote = (id, curId) => !!id && canQuoteRef({ agent: 'claude', id }, curId);

// 把一条会话（任何一家）引进【当前这个对话】的输入栏。selfId 默认取此刻开着的会话——
// 侧栏「拖到另一条会话上」是先切过去再调这里，那时 session.id 已经是目标那条。
export function quoteRef(ref, selfId = session.id) {
  if (!ref?.id) return Promise.resolve(false);
  return quoteIntoDraft({ ...ref, agent: ref.agent || 'claude' }, {
    list: compose.attachments,
    selfAgent: 'claude',
    selfId: selfId || '',
    make: (r) => ({ path: null, name: r.title || t('（无标题）'), kind: 'chat', quoteId: r.id, quoteAgent: r.agent, url: null, count: null, pending: true }),
    fill: (live, r) => {
      live.path = r.path;
      live.name = r.name || live.name;
      live.count = r.count || 0;
      live.pending = false;
    },
  });
}
// 旧入口：{ id, title, agent? }，不给 agent 就是 Claude 自家的会话
export const quoteSession = ({ id, title = '', agent = 'claude' } = {}) => quoteRef({ agent, id, title });
