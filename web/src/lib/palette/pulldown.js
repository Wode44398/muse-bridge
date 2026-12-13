// 手机上的呼出手势：在主页的空白处往下拉一段。
// 只认从「空白」起手的：按钮、Dock、能上下滚的列表各有各的手势，从它们身上起手的不接；
// 贴着屏幕顶边起手的留给系统（通知栏）。只读不拦（passive），拉够了就呼出，不跟手画东西——面板自己的进场就是反馈。
const TOP_GUARD = 28, PULL = 72, SLOPE = 1.8;
const BUSY = 'button, a, input, textarea, select, label, [role="button"], [role="toolbar"], [contenteditable], [draggable="true"]';

function taken(el) {
  for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
    if (n.matches(BUSY)) return true;
    if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return true;
  }
  return false;
}

/** enabled()：此刻能不能呼出；fire()：呼出。返回拆除函数。 */
export function watchPullDown({ enabled, fire }) {
  let from = null;
  const down = (e) => {
    from = null;
    if (e.touches.length !== 1 || !enabled()) return;
    const p = e.touches[0];
    if (p.clientY < TOP_GUARD || taken(e.target)) return;
    from = { x: p.clientX, y: p.clientY };
  };
  const move = (e) => {
    if (!from) return;
    if (e.touches.length !== 1) { from = null; return; }
    const p = e.touches[0], dx = Math.abs(p.clientX - from.x), dy = p.clientY - from.y;
    // 先横着走或往上走的不是这个手势
    if (dy < -8 || dx > 24 && dx * SLOPE > dy) { from = null; return; }
    if (dy >= PULL && dy > dx * SLOPE) { from = null; fire(); }
  };
  const end = () => { from = null; };
  const opt = { passive: true };
  window.addEventListener('touchstart', down, opt);
  window.addEventListener('touchmove', move, opt);
  window.addEventListener('touchend', end, opt);
  window.addEventListener('touchcancel', end, opt);
  return () => {
    window.removeEventListener('touchstart', down, opt);
    window.removeEventListener('touchmove', move, opt);
    window.removeEventListener('touchend', end, opt);
    window.removeEventListener('touchcancel', end, opt);
  };
}
