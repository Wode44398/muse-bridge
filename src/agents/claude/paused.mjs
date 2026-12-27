// 工作组全组暂停时的开轮闸。
import { genWrite } from '../../runtime/gen.mjs';
import { pausedTurn } from '../../runtime/session-family/group-hooks.mjs';

/** 所在工作组暂停着、这一轮又不是用户发起的：回 busy（发起方会留着消息，恢复时再送）。返回 true = 已拒绝。 */
export function refusePaused({ ctx, sessionId, family, limitResume, restartResume, netResume }, res) {
  if (!pausedTurn(ctx, sessionId, { family, auto: !!limitResume || restartResume > 0 || netResume > 0 })) return false;
  genWrite(res, { type: 'error', kind: 'busy', title: '工作组已暂停', message: '所在工作组已暂停，自动发起的消息未发送。' });
  res.end();
  return true;
}
