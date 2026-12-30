// 从 transcript（jsonl）里读事实。

import { lineObj, readJsonlLinesBack } from '../../runtime/session-jsonl.mjs';

const USER = Buffer.from('"user"');
const TOOL_RESULT = Buffer.from('"type":"tool_result"');

// 这条记录是不是用户真说的话。
function isRealUser(o) {
  if (!o || o.type !== 'user' || !o.uuid || o.isMeta || o.isSidechain) return false;
  const c = o.message && o.message.content;
  const hasText = typeof c === 'string' ? !!c.trim() : Array.isArray(c) && c.some((b) => b && b.type === 'text');
  // 后台任务完成时 CLI 注入的 <task-notification> 是普通 user 记录（非 isMeta）——
  // 它不是真实用户消息，回滚锚点要跳过（悬停续轮后本轮 transcript 尾部会有它们）。
  const rawText = typeof c === 'string' ? c : (Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('') : '');
  if (/^\s*<(?:task|agent|bash)-notification>/.test(rawText)) return false;   // 变体与 tool-summary.mjs / sessions.mjs 的过滤同口径
  // 软停止（interrupt）时 CLI 自己写的打断标记，也不是用户说的话（sessions.mjs SDK_NOISE 同口径）。
  if (/^\s*\[Request interrupted by user/.test(rawText)) return false;
  return hasText && !(Array.isArray(c) && c.some((b) => b && b.type === 'tool_result'));
}

/**
 * 本轮真实用户消息在 transcript 里的 uuid（检查点回滚锚点）：turn 结束后从尾部反扫，找不到或读不了回 null。
 * 不能信 SDK 流里的 user 消息（多为 tool_result 包装，uuid 对不上快照记录）；jsonl 才是真相。
 * 只解析可能命中的行：带图片的工具结果一行就有几 MB。用户正文里引用到这几个词时引号带反斜杠，不会被误跳。
 */
export async function lastRealUserUuid(file) {
  let uuid = null;
  try {
    await readJsonlLinesBack(file, (line) => {
      if (!line.includes(USER) || line.includes(TOOL_RESULT)) return false;
      const o = lineObj(line);
      if (!isRealUser(o)) return false;
      uuid = o.uuid;
      return true;
    });
  } catch {}
  return uuid;
}
