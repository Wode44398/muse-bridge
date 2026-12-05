// Codex 一轮收尾的会话消息通知（核心 runtime/notices.mjs：手机后台服务、网页横幅、铃声震动都读它）。
// 只发完成 / 出错：人自己按的停止不算；认领的压缩 / 审查这类轮（adopted）没人在等它，也不发。
// 人正看着这条线程时由前端的 watching 钩子挡掉横幅（lib/codex/store 登记的 registerNoticeAgent('codex')）。

import { postNotice } from '@bridge/core/runtime/notices.mjs';

const TERMINAL = new Set(['done', 'error', 'interrupted']);
const clip = (s, n) => { const v = String(s || '').replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n - 1) + '…' : v; };

export function noticeCodexEnd(ctx, gen) {
  if (!ctx?.key || !gen?.sessionId || ctx.snap) return;
  const events = Array.isArray(gen.events) ? gen.events : [];
  let ev = null;
  for (let i = events.length - 1; i >= 0; i--) if (TERMINAL.has(events[i]?.type)) { ev = events[i]; break; }
  if (!ev || ev.type === 'interrupted' || ev.adopted) return;
  const kind = ev.type === 'done' ? 'done' : 'error';
  postNotice(ctx.key, {
    kind, sessionId: gen.sessionId, agent: 'codex',
    title: clip(String(gen.userText || '').split('\n')[0], 60),
    body: kind === 'done' ? clip(ev.result, 200) : clip(ev.message, 200),
  });
}
