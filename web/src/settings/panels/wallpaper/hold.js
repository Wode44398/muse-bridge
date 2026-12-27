// 长按一排里的某一张（触屏），或在它上面点右键。松手那一下不算点选。
const HOLD = 450, SLOP = 9;
/** @param {HTMLElement} node @param {{ can: (index: number) => boolean, fn: (index: number) => void }} o 第几个单选；can 回假的那张长按不算，松手照样是点选 */
export function hold(node, o) {
  let timer = 0, from = null, fired = false;
  const indexOf = (e) => { const b = e.target.closest?.('[role="radio"]'); return b ? [...node.querySelectorAll('[role="radio"]')].indexOf(b) : -1; };
  const stop = () => { clearTimeout(timer); timer = 0; from = null; };
  const down = (e) => {
    fired = false;
    if (e.pointerType !== 'touch') return;
    const i = indexOf(e);
    if (i < 0 || !o.can(i)) return;
    from = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => { stop(); fired = true; try { navigator.vibrate?.(8); } catch {} o.fn(i); }, HOLD);
  };
  // 松手时盖上来的弹层可能把那一下点击接走：过一会儿就不等了，免得吃掉下一次点选
  const up = () => { stop(); if (fired) setTimeout(() => { fired = false; }, 80); };
  const move = (e) => { if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLOP) stop(); };
  const click = (e) => { if (fired) { fired = false; e.preventDefault(); e.stopPropagation(); } };
  const menu = (e) => { const i = indexOf(e); if (i < 0) return; e.preventDefault(); if (!fired && !timer && o.can(i)) o.fn(i); };   // 触屏的长按由上面的计时管，浏览器随后补的这一次不算
  const on = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up, contextmenu: menu };
  for (const [k, f] of Object.entries(on)) node.addEventListener(k, f);
  node.addEventListener('click', click, true);
  return { update: (x) => { o = x; }, destroy() { stop(); for (const [k, f] of Object.entries(on)) node.removeEventListener(k, f); node.removeEventListener('click', click, true); } };
}
