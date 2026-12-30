// Codex 一轮收尾的会话消息通知（核心 runtime/notices.mjs：手机后台服务、网页横幅、铃声震动都读它）。
// 只发完成 / 出错：人自己按的停止不算；认领的压缩 / 审查这类轮（adopted）没人在等它，也不发。
// 人正看着这条线程时由前端的 watching 钩子挡掉横幅（lib/codex/store 登记的 registerNoticeAgent('codex')）。
//
// 标题（通知里当「联系人名」）：人发的轮取这条消息的第一行；转来的轮（别的会话派来 / 发来的消息、CI 事件开的）第一行是转发前缀加信封，
// 不是人写的话——改用这条线程自己的标题：会话树里派它的那一方起的 → 线程自己的（问驱动，首轮跑完才有）；都没有就空着，
// 由核心退回它缓存的标题、客户端再兜底成「Codex」。

import { postNotice } from '@bridge/core/runtime/notices.mjs';
import { familyLink, sessionTitleOf } from '@bridge/core/runtime/session-family.mjs';
import { RELAY_NOTE } from '../../tools/relay-text.mjs';

const TERMINAL = new Set(['done', 'error', 'interrupted']);
const clip = (s, n) => { const v = String(s || '').replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n - 1) + '…' : v; };

export function noticeCodexEnd(ctx, gen) {
  if (!ctx?.key || !gen?.sessionId || ctx.snap || gen.goesOn) return;   // goesOn：换个号马上接着跑，这一轮还没完
  const events = Array.isArray(gen.events) ? gen.events : [];
  let ev = null;
  for (let i = events.length - 1; i >= 0; i--) if (TERMINAL.has(events[i]?.type)) { ev = events[i]; break; }
  if (!ev || ev.type === 'interrupted' || ev.adopted) return;
  const kind = ev.type === 'done' ? 'done' : 'error';
  const sid = gen.sessionId;
  const post = (title) => postNotice(ctx.key, {
    kind, sessionId: sid, agent: 'codex',
    title: clip(title, 60),
    body: kind === 'done' ? clip(ev.result, 200) : clip(ev.message, 200),
  });
  const text = String(gen.userText || '');
  if (!text.startsWith(RELAY_NOTE)) return post(text.split('\n')[0]);
  let given = '';
  try { given = String(familyLink(ctx, sid)?.title || ''); } catch { given = ''; }
  if (given) return post(given);
  // 不在会话树里的线程（别的会话直接点名发来的）：问驱动要线程自己的标题；问不到照发、标题空着
  Promise.resolve().then(() => sessionTitleOf(ctx, sid, 'codex')).then((t) => post(t), () => post('')).catch((e) => console.log('[codex] 收尾通知没发出去：', e?.message || e));
}
