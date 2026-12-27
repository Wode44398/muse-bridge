// @ts-check
// i18n-ignore-file
// 注册表里有、设置里故意不出现的键，每条写明理由。往注册表里加了键又不打算放进设置，就登记在这里。

/** @type {Record<import('./types').Ref, string>} */
const table = {
  'claude.notifyPermission': '「通知 › 待批准」是同一份数据，全站只设一处',
  'claude.notifyQuestion': '「通知 › 待回复」是同一份数据',
  'claude.notifyTaskComplete': '「通知 › 已完成」是同一份数据',
  'claude.notifyError': '「通知 › 失败」是同一份数据',
  'dimensio.subagentLadder': '被「子 agent 调用策略」取代，只在独立运行时生效',
  'dimensio.subagentDispatch': '被「子 agent 调用策略」的口述备注取代，只在独立运行时生效',
  'dimensio.notifyPermission': '通知统一由「通知」页管；以前关过的，在 dimensio 的「会话」页出一行恢复',
  'dimensio.notifyQuestion': '同上',
  'dimensio.notifyTaskComplete': '同上',
};
export default table;
