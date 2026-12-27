// 认出「这条用户消息其实是对提问的答复」（服务端 modules/codex/server/agents/codex/ask-text.mjs 写的）。纯函数。

export const ASK_NOTE = '（bridge 转达：用户对你刚才提问的答复。）'; // i18n-ignore：协议里的原文，不是给人看的界面字
const TAIL = '\n\n（刚才是为等待答复而暂停'; // i18n-ignore：同上

/** 是答复就回 { picked:string[], cancelled:boolean }；不是回 null。 */
export function askReplyOf(text) {
  const s = String(text || '');
  if (!s.startsWith(ASK_NOTE)) return null;
  const end = s.lastIndexOf(TAIL);
  const body = s.slice(ASK_NOTE.length, end < 0 ? undefined : end);
  const picked = body.split('\n\n问：').slice(1).map((b) => { // i18n-ignore：同上
    const at = b.indexOf('\n答：'); // i18n-ignore：同上
    return at < 0 ? '' : b.slice(at + 3).trim();
  }).filter(Boolean);
  return { picked, cancelled: !picked.length };
}
