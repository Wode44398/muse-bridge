// Claude 的后台会话：标记存在 gen.mjs（background-sessions.json），这里管列表怎么分、标记谁能改。
// 会话是 Claude Code 自己的 transcript，没有侧车可写，所以改标记前要先认定这条会话归这个身份。
import * as claudeProjects from '../claude-projects.mjs';
import { backgroundOn } from './background-session.mjs';
import { busPublish } from './bus.mjs';
import { onClaudeSettings } from './claude-settings.mjs';
import { clearBackgroundSession, findGenBySession, isBackgroundSession, markBackgroundSession } from './gen.mjs';

// 开关一拨，整批会话换了归属：不带 sessionId 的这一帧让各设备重拉列表
onClaudeSettings((ctx, keys) => {
  if (ctx?.key && keys.includes('backgroundSessions')) busPublish(ctx.key, { type: 'session.background', all: true });
});

/** 列表行分两份。正在等人处理的后台会话留在主列表，不然审批卡没人看得见；用户关闭了后台会话时全部在主列表。 */
export function splitBackground(ctx, rows, waiting) {
  if (!backgroundOn(ctx)) return { shown: [...rows], background: [] };
  const shown = [], background = [];
  for (const f of rows) (isBackgroundSession(f.id) && !waiting(f.id) ? background : shown).push(f);
  return { shown, background };
}

/** 这条会话归这个身份吗。刚开跑的会话 transcript 还没落盘，按在跑的轮认。 */
export const claudeSessionOf = (ctx, id) => !!(ctx && id && (claudeProjects.locateSessionPaths(ctx.claudeProjects, ctx, id) || findGenBySession(ctx.key, id)));

/** 改后台标记。不是这个身份的会话、会话不存在 → null；返回改完之后是不是后台。用户关闭了后台会话时只能取消，不能标上。 */
export function setClaudeBackground(ctx, sessionId, on) {
  const id = String(sessionId || '');
  if (!claudeSessionOf(ctx, id)) return null;
  if (on && !backgroundOn(ctx)) return false;
  if (isBackgroundSession(id) === !!on) return !!on;
  if (on) markBackgroundSession(id); else clearBackgroundSession(id);
  busPublish(ctx.key, { type: 'session.background', sessionId: id, background: !!on });
  return !!on;
}

/** 用户本人在后台会话里发了话，或收藏了它：转为普通会话，回到列表。 */
export function leaveBackground(ctx, sessionId) {
  if (isBackgroundSession(sessionId)) setClaudeBackground(ctx, sessionId, false);
}
