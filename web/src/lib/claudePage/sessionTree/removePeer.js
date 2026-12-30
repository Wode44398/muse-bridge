// 侧栏把一条别家的子会话移出会话树（POST /api/collab/family/remove）。纯流程，界面与接口由调用方交进来，node:test 直接测。
//
// 给的是残留的出口：会话在它自己那一家已经删了、而那边没有通知到（桥没开着、旧版本删的），父会话名下就一直挂着一行。
// 查不到不等于删了（盘没挂上、项目被移除都查不到），所以不替用户判断在不在，也不写进确认框，只由人来移。
// 移的只是「它挂在谁下面」：会话本身、它名下的子会话、等着的消息都不动。

/** 服务端说「表里没有这一条」（别的设备先移走了）：结果与移出一样。界面不出这句。 */
export const NOT_IN_TREE = '会话树中没有此会话';   // i18n-ignore 匹配服务端数据

/**
 * confirm() → 要不要继续；remove(id) 发请求；reload() 重拉侧栏那份父子关系；fail(e) 说明没成。
 * 不先从界面上摘再退回：请求没成那一行就该一直在。返回移出了没有。
 */
export async function removePeer(id, { confirm, remove, reload, fail }) {
  if (!id || !(await confirm())) return false;
  try { await remove(id); }
  catch (e) {
    // 旧服务端没有这个接口也是 404，但没有这句话：那是没办成，要说出来
    if (!(e && e.status === 404 && e.body && e.body.error === NOT_IN_TREE)) { fail(e); return false; }
  }
  await reload();
  return true;
}
