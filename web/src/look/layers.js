// 开着的几层：下拉、弹层、行下的确认。后开的在上面，Esc 只关最上面那一层，不管外壳给没给返回层。
// 监听挂在 document 上：里面的控件（输入框还原、搜索清空）先处理；关掉自己的一层就不再往 window 冒，外壳不会跟着退一页。
const open = [];
function esc(e) { if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return; e.preventDefault(); e.stopPropagation(); open.at(-1)?.(); }
/** 有没有开着的。不归这里管 Esc 的外框（模型中心的浮层）先看它，开着就让 */
export const layered = () => open.length > 0;
/** 打开时登记，回一个注销函数（多叫几次没关系）。lk 是 useLook() 拿到的：给了 layer 就同时登记系统返回 */
export function openLayer(lk, close) {
  const me = () => close(); if (!open.length) document.addEventListener('keydown', esc);
  open.push(me); const off = lk.layer?.(me);
  return () => { const i = open.indexOf(me); if (i < 0) return; open.splice(i, 1); if (!open.length) document.removeEventListener('keydown', esc); if (typeof off === 'function') off(); };
}
