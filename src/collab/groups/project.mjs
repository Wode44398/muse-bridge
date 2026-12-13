// Claude「项目」模式并进工作组的适配层（协作第 4 期，设计文档第 7.2 节）：不搬数据。
// 协作空间里的项目对话做规划者时，它的组 kind:'project'、严格模式恒开（CLI 协调者模式本身就是硬白名单），
// 暂停、项目说明、讨论串「已解决」现读 runtime/project-mode.mjs 的台账。协作空间外的项目对话不成组，这里也不会被问到。

import { isProjectSession, projectState } from '../../runtime/project-mode.mjs';

/** 这个规划者是不是 Claude 项目对话。出错按不是。 */
export function isProjectPlanner(ctx, agent, sid) {
  if ((agent || 'claude') !== 'claude' || !sid) return false;
  try { return isProjectSession(ctx, sid); } catch { return false; }
}

/**
 * 项目对话做规划者时，组上要现读的几样：{ paused, instructions, resolved: { 讨论串 id: true|false } }；
 * 不是项目对话回 null。出错回 null。
 */
export function projectInfo(ctx, agent, sid) {
  if (!isProjectPlanner(ctx, agent, sid)) return null;
  try {
    const st = projectState(ctx, sid);
    return { paused: st.paused === true, instructions: String(st.instructions || ''), resolved: { ...(st.resolved || {}) } };
  } catch { return null; }
}
