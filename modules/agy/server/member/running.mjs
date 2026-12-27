// 进沙箱的成员此刻有没有一轮在跑。他的一轮不止在进程上跑一次（lane.mjs：核对用量、换下一个账号接着做），中间进程空着的那一会儿也算：
// 只看进程的话，后台监视器会把刚写进记录的半截回答当成后台唤醒、往历史里再记一遍，这时打开会话也会把这一轮显示两份。
import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { agyGenKey } from '../presence.mjs';

/** 这个会话正在跑的那一层（lane.mjs openLane 给的）；没有回 null。 */
export function runningLane(ctx, sid) {
  // 在这个会话没收尾的几个里找：空着的那一会儿来了子代理的审批，监视器会另开一个被动的，排在它前面
  return (sid && getLiveGens(agyGenKey(ctx?.key || 'admin')).find((g) => g.sessionId === sid && g.agyLane?.running)?.agyLane) || null;
}
