// 引用 dimensio 的会话（维护者 12-13：任何一家的会话都能拖进任何一家的输入栏）：取那条会话用户看得见的双方正文，
// 交给 lib/sessionRef.svelte.js 的 fetchQuote 整理成附件（registerQuoteSource('dimensio', …) 由 HarnessPage 的模块脚本登记）。
//
// 不经 dimensio 的前端：直接用 bridge 自己的请求层打经反代的 harness 接口（/api/harness/*，反代按请求者身份选实例，
// 多用户各取各的），所以 dimensio 页没打开过也取得到——只要 HarnessPage 的脚本分块加载过（App 开机后会预热它）。
//   · 新接口 GET /api/sessions/:id/quote-turns（harness 能力位 session-quote）：服务端只回双方正文；
//   · harness 还是旧进程（没重启、没有这个接口，回不带错误码的 404）：退回读整条会话记录（GET /api/sessions/:id，
//     消息已经按用户可见筛过），在这里按同一个取法挑正文。
import { api } from './api.js';
import { t } from './i18n.js';

const HX = '/api/harness';

// 与 harness/server/session-refs.ts 的 quoteTurns 同一个取法（旧进程兜底用）：注入不要、只有工具结果的不要、
// 用户的话用界面上那份（displayText）、同一方连着的几段并成一段
function turnsOf(messages) {
  const out = [];
  const put = (role, text) => {
    const s = String(text || '').trim();
    if (!s) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.text += '\n\n' + s;
    else out.push({ role, text: s });
  };
  const textOf = (m) => (Array.isArray(m?.content) ? m.content : []).map((b) => (b && b.t === 'text' ? b.text : '')).join('\n').trim();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || m.internal) continue;
    if (m.role === 'user') {
      if (m.origin === 'harness') continue;
      if (!(Array.isArray(m.content) && m.content.some((b) => b && b.t === 'text'))) continue;
      put('user', typeof m.displayText === 'string' ? m.displayText : textOf(m));
    } else if (m.role === 'assistant') put('assistant', textOf(m));
  }
  return out;
}

// harness 报「没有这条会话」带错误码（code）；旧进程没有这个接口时回的是 { error: 'no such endpoint: …' }，没有 code
const notFound = (e) => e?.status === 404 && !!e.body && typeof e.body === 'object' && !!e.body.code;

/** (ref) → { title, turns: [{ role, text }] } */
export async function dimensioQuoteTurns(ref) {
  const id = encodeURIComponent(String(ref?.id || ''));
  if (!id) throw new Error(t('找不到这个对话'));
  try {
    const r = await api.get(`${HX}/api/sessions/${id}/quote-turns`);
    return { title: String(r?.title || ''), turns: Array.isArray(r?.turns) ? r.turns : [] };
  } catch (e) {
    if (notFound(e)) throw new Error(t('找不到这个对话'));
    if (e?.status !== 404) throw e;
  }
  try {
    const rec = await api.get(`${HX}/api/sessions/${id}`);
    return { title: String(rec?.title || ''), turns: turnsOf(rec?.messages) };
  } catch (e) {
    if (e?.status === 404) throw new Error(t('找不到这个对话'));
    throw e;
  }
}
