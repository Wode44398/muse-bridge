// 后台会话（agent 或插件用 background 开的）在一轮里怎么记上。规则见 runtime/claude-background.mjs。
import { isBackgroundSession, markBackgroundSession } from '../../runtime/gen.mjs';

// 会话 id 在 init 帧才定下来，要在推 run.start 之前记上，侧栏才不会先冒出一行再收走。prevId = 这一帧之前认的会话 id。
export function markRunBackground(run, prevId, sessionId) {
  if (run.plan.snap || !sessionId) return;
  // 续聊被分叉成新会话：后台标记跟到新 id 上
  if (run.background || (prevId && prevId !== sessionId && isBackgroundSession(prevId))) markBackgroundSession(sessionId);
  // 只管开出来的那一下：停放的 CLI 接着跑下一轮还会走 init，那时用户可能已经取消后台了
  run.background = false;
}
