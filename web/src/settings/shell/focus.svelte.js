// 焦点跟着页走。换了页，原来那个按钮不是卸掉就是盖住了，焦点会掉回 body：读屏不报新页，键盘要从头走起。
// 往里走时落在新页的标题上，返回时还给当初点的那一行。没丢的不动（宽屏点左栏，焦点就该留在左栏）。
import { tick } from 'svelte';

const FIELD = 'input, textarea, [contenteditable="true"]';
/** 还给它；是输入框就不还，手机上会把键盘弹出来 @param {Element | null | undefined} e */
const give = (e) => { if (!(e instanceof HTMLElement) || !e.isConnected || e.closest('[inert]') || e.matches(FIELD)) return false; e.focus({ preventScroll: true }); return document.activeElement === e; };

/**
 * 在组件初始化里调。@param {{ root: () => HTMLElement | undefined, top: () => unknown, still: () => boolean }} o
 *   root：设置的最外层；top：最上面一层的键；still：转场走完了。每一层的容器标着 data-layer="键"
 */
export function followFocus({ root, top, still }) {
  const opener = document.activeElement;
  /** 每一层最后停过的地方 @type {Map<string, Element>} */
  const last = new Map();
  let at = null, went = false;
  $effect(() => {
    const k = String(top());
    if (!still()) { went = true; return; }
    if (k === at && !went) return;   // 退到一半又回来的，最上面还是同一层，可焦点也可能已经丢了
    at = k; went = false;
    tick().then(() => {
      const box = root(), now = document.activeElement;
      if (!box || (now && now !== document.body && box.contains(now) && !now.closest('[inert]'))) return;
      const layer = box.querySelector(`[data-layer="${k}"]`);
      if (!give(last.get(k))) give(layer?.querySelector('h1'));
    });
  });
  $effect(() => () => { const now = document.activeElement; if (!now || now === document.body || !now.isConnected) give(opener); });
  return { onfocusin(e) { const l = e.target.closest?.('[data-layer]'); if (l) last.set(l.dataset.layer, e.target); } };
}
