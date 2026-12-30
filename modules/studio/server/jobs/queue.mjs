// 等待队列的两件纯事：轮到谁，以及等着的任务落盘要多记什么。

/** 现在能开跑的（waiting 旧的在前）。先进先出，但只在本种类满了时让后面别的种类先走，免得一批视频堵住图像。 */
export function pick(waiting, running, limits) {
  const used = {};
  for (const j of running) used[j.kind] = (used[j.kind] || 0) + 1;
  let room = limits.total - running.length;
  const out = [];
  for (const j of waiting) {
    if (room <= 0) break;
    if ((used[j.kind] || 0) >= limits.kinds[j.kind]) continue;
    used[j.kind] = (used[j.kind] || 0) + 1; room--;
    out.push(j);
  }
  return out;
}

/**
 * 重启后照原样开跑要用、公开形状里又没有的几项：
 *   autoSave  结果要不要自动存进工作空间
 *   lent      管理员代成员发起：只许用服务器共享的服务，重启后不能变成成员本人的身份
 *   home      受理时的数据目录（instance.mjs 的 homeOf）：换了地方就说不准原来那边会不会提交，不能接着跑
 *   unlisted  服务里没列、按内置模型认出来的：重找时还得照内置模型造条目
 */
export const specOf = ({ autoSave, home, lent, unlisted }) => ({ v: 1, autoSave: !!autoSave, home, ...(lent ? { lent: true } : {}), ...(unlisted ? { unlisted: true } : {}) });
export const validSpec = (s) => !!s && typeof s === 'object' && s.v === 1;
