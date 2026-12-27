// 点了「使用新版设置」以后，新外壳要下载几秒，这期间旧设置照常能用。下载完换过去会把旧设置整个卸掉，
// 所以换之前先看人还在不在原处：去了别的页、开着弹层、正在写字的，换掉会丢下他手上的事。
// 旧外壳自己不报这些，这里只看画面和返回层，不认它的状态。
import { ui } from '../lib/state.svelte.js';
import { stack } from '../lib/nav/layers.js';

/** 能写字的框：开关、滑块这类 input 不算 */
export const TEXT = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="password"], input[type="tel"], input[type="number"], [contenteditable="true"]';

/** @param {Element | null} e */
function scroller(e) {
  for (let p = e?.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}
/** 滚动区的正中被别的东西盖着：弹层、遮罩，或者那一页已经不在最上面 @param {Element} box */
function covered(box) {
  const b = box.getBoundingClientRect(), x = (Math.max(0, b.left) + Math.min(innerWidth, b.right)) / 2, y = (Math.max(0, b.top) + Math.min(innerHeight, b.bottom)) / 2;
  return !box.contains(document.elementFromPoint(x, y));
}

/** 记下此刻在哪，要在点按的处理函数里同步调。left()：已经不在原处，或正在写字 */
export function markPlace() {
  const at = window.event?.target, entry = at instanceof Element ? at.closest('button') : null, box = scroller(entry), depth = stack.count(ui.screen);
  let wrote = false;
  const oninput = (e) => { if (e.target instanceof Element && e.target.matches(TEXT)) wrote = true; };
  window.addEventListener('input', oninput, true);
  return {
    left: () => wrote || !!document.activeElement?.matches(TEXT) || stack.count(ui.screen) !== depth
      || (!!entry && (!entry.isConnected || !!entry.closest('[aria-hidden="true"], [inert]') || (!!box && covered(box)))),
    stop: () => window.removeEventListener('input', oninput, true),
  };
}
