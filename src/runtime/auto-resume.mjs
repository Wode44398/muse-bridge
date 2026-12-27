// 三种自动继续（额度重置、服务重启、网络恢复）合起来问一句、取消一次：停下会话、全组暂停时用。
import { netWaiting, cancelNetResume } from './net-resume.mjs';
import { getLimitResume, setLimitAutoContinue } from './limit-resume.mjs';
import { restartPending, cancelRestartResume } from './restart-resume.mjs';

/** 这个 Claude 会话眼下没在跑、但排着自动继续吗。 */
export function autoResumeWaiting(key, sid) {
  return !!(netWaiting(key, sid) || getLimitResume(key, sid)?.armed || restartPending(key, sid));
}
/** 取消它排着的自动继续（会话被停下）。之后要接着做，靠用户或别的会话再发话。 */
export function cancelAutoResume(key, sid) {
  cancelNetResume(key, sid);
  if (getLimitResume(key, sid)?.armed) setLimitAutoContinue(key, sid, false);
  cancelRestartResume(key, sid);
}
