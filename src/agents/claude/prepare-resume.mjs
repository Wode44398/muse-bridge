import { statSync } from 'node:fs';
import { notePrep } from '../../runtime/inflight.mjs';
import { sanitizeSessionThinking } from '../../runtime/session-sanitize.mjs';

// 续聊起 CLI 之前，对会话记录做的准备。

// 到这个大小才在台账上标「启动准备」：小会话几毫秒就清完，不值得每次续聊多写两次盘。
const LARGE_BYTES = 64 * 1024 * 1024;

function isLarge(file) {
  try { return statSync(file).size >= LARGE_BYTES; } catch { return false; }
}

/**
 * 清掉会话记录里的死思考块。大会话清理期间在台账上标着「启动准备」：进程死在这里，重启后不自动续它。
 * 标记只包住清理这一步——再往后（读费用起点、建沙箱、起 CLI）碰上计划内的重启，照常自动续。
 */
export async function prepareResume(run, file) {
  const { sessionId, ctx } = run.plan;
  const large = isLarge(file);
  if (large) notePrep(ctx.key, sessionId, true);
  try {
    const r = await sanitizeSessionThinking(file, { signal: run.abort.signal });
    if (r.dropped) console.log(`[sanitize] ${sessionId.slice(0, 8)} dropped ${r.dropped} dead thinking block(s)`);
  } finally {
    if (large) notePrep(ctx.key, sessionId, false);
  }
}
