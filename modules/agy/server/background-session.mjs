// 后台会话的标记：改了就通知各设备的侧栏。标记存在会话侧车表（sessions.mjs），何时记上见 agents/agy.mjs。
import { backgroundOn } from '@bridge/core/runtime/background-session.mjs';
import { onClaudeSettings } from '@bridge/core/runtime/claude-settings.mjs';
import { getSessionMeta, setSessionBackground } from './sessions.mjs';
import { publishAgySessions } from './presence.mjs';

// 设置「允许后台会话」一拨，整批会话换了归属：各设备的侧栏重取
onClaudeSettings((ctx, keys) => {
  if (keys.includes('backgroundSessions')) publishAgySessions(ctx, { why: 'background' });
});

/** 改后台标记。会话没有记录或已删除 → null；返回改完之后是不是后台。用户关闭了后台会话时只能取消，不能标上。 */
export function setAgyBackground(ctx, sessionId, on) {
  const prev = getSessionMeta(ctx?.agyDir, sessionId);
  if (!prev || prev.deleted) return null;
  if (on && !backgroundOn(ctx)) return false;
  if (!!prev.background === !!on) return !!on;
  setSessionBackground(ctx.agyDir, sessionId, on);
  publishAgySessions(ctx, { sessionId, why: 'background' });
  return !!on;
}

/** 用户本人在后台会话里发了话，或收藏了它：转为普通会话，回到列表。 */
export function leaveBackground(ctx, sessionId, byUser) {
  if (byUser && sessionId) setAgyBackground(ctx, sessionId, false);
}
