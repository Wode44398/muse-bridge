// 从通览外面要「新建目标」表单（设置 › 协作里某个协作空间的「新建目标」）。表单由主页上的 CollabHome 挂（它常驻在主页里）：
// 这里只记一笔请求，CollabHome 看到序号变了就开表单。主页上空着的协作空间不显示（维护者 12-08），没有工作组在活动时
// 主页上没有任何协作的节点，新建目标的入口就是这一处与块的长按 / 右键菜单。
import { ui } from '../../lib/state.svelte.js';
import { goto } from '../../lib/pageMorph.js';

/** ws = 工作空间键（总览 workspaces[].key = 通览里的 view.spaces[].id）；n 每请求一次加一 */
export const goalReq = $state({ ws: '', n: 0 });

/** 收起设置、回到主页，在那里打开这个协作空间的新建目标表单。 */
export async function requestGoal(ws) {
  if (!ws) return;
  ui.settingsOpen = false;
  if (ui.screen !== 'home') { try { await goto('home'); } catch {} }
  goalReq.ws = String(ws);
  goalReq.n++;
}
