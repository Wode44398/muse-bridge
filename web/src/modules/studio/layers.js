// Studio 浮层（模型选择、参数、音色、添加素材、工作空间选图、任务托盘、作品菜单……）的登记处。
// 浮层挂载时 pushLayer(close) 拿到注销函数，卸载时调用。一次登记两处：
//   · 系统返回走全站那一个返回栈（lib/nav.js）——和这一页的详情 / 挑选态 / 抽屉、和设置里用到的同一批浮层，按打开先后排在一起；
//   · 这里另留一份只给 Esc 用（StudioPage / Focus 的键盘处理要知道「有没有浮层开着」）。
import { pushBackLayer } from '../../lib/nav.js';

const stack = [];

export function pushLayer(close) {
  stack.push(close);
  const offBack = pushBackLayer(() => { close(); }, { name: 'studio-layer' });
  return () => {
    offBack();
    const i = stack.indexOf(close);
    if (i >= 0) stack.splice(i, 1);
  };
}

// 关掉最顶层的浮层；有关掉返回 true（Studio 的返回 closer 据此吞掉这次返回）。
export function closeTopLayer() {
  const top = stack[stack.length - 1];
  if (!top) return false;
  try { top(); } catch {}
  return true;
}
export const layerCount = () => stack.length;
