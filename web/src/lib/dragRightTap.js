// 鼠标左键拎着东西时，右键顶替左键：右键点一下 = 在光标处用左键点一下（手机上另一根手指点按的对应）。
// 拖拽有两条通道，右键的按下 / 松开来路不同，都换算成「这一刻按着哪些键」（MouseEvent.buttons）交给 track：
//   · 指针拖拽（lib/dragdrop.svelte.js）：左键按着时再按右键，浏览器不发 pointerdown，发的是 buttons 变了的 pointermove；
//   · HTML5 / 系统原生拖拽（侧栏会话行、桌面壳拖文件）：拖的过程中网页收不到任何鼠标事件，只有 dragover 带着 buttons。
//     桌面壳的原生拖拽经过自己窗口时同样发 dragover，所以一处监听就够。

const LEFT = 1, RIGHT = 2;
const SLOP = 16;                  // 按下到松开挪了这么多以内都算点；手里拎着东西，手会晃
const DBL_MS = 500;
// 合成事件用一个真指针不会有的 id：拖拽层与各控件按 pointerId 认手，用真鼠标的 id 会被当成「拎东西的那只手松开了」
const PTR_ID = 0x7ffffff0;
const CONTROL = 'button, a, label, input, select, summary, [role="button"], [role="link"], [role="tab"], [role="option"], [role^="menuitem"]';

const at = (x, y) => { try { return document.elementFromPoint(x, y); } catch { return null; } };

let last = null;                  // 上一次点在哪、什么时候：认双击

function leftClickAt(el, x, y) {
  const now = performance.now();
  const twice = !!last && now - last.t < DBL_MS && Math.hypot(x - last.x, y - last.y) <= SLOP;
  last = twice ? null : { t: now, x, y };
  const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, detail: twice ? 2 : 1 };
  const ptr = { ...base, detail: 0, pointerId: PTR_ID, pointerType: 'mouse', isPrimary: true };
  // 整套都发、一口气发完：很多浮层靠 pointerdown 收起、有的控件只认按下；按下与松开之间不留时间，控件就不会误入长按或拖动
  const compat = el.dispatchEvent(new PointerEvent('pointerdown', { ...ptr, buttons: LEFT }));
  if (compat) el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: LEFT }));
  el.dispatchEvent(new PointerEvent('pointerup', { ...ptr, buttons: 0 }));
  if (compat) el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
  if (!el.isConnected) return;
  el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
  if (twice && el.isConnected) el.dispatchEvent(new MouseEvent('dblclick', { ...base, buttons: 0 }));
}

/** 一场拖拽一个：喂进每一刻的按键状态，右键「按下又松开」就补一次左键点击 */
export function createRightTap() {
  let from = null;
  return {
    get held() { return !!from; },
    reset() { from = null; },
    track(buttons, x, y) {
      if (!(buttons & LEFT)) { from = null; return; }      // 左键已经松开：拖拽在收尾，这一下右键不算点
      if (buttons & RIGHT) { from ||= { x, y, el: at(x, y) }; return; }
      if (!from) return;
      const f = from;
      from = null;
      const el = at(x, y);
      if (!el || el.closest(':disabled')) return;
      // 挪远了但还在同一个按钮里，仍算点它（与真鼠标一致）
      if (Math.hypot(x - f.x, y - f.y) > SLOP && !f.el?.closest(CONTROL)?.contains(el)) return;
      leftClickAt(el, x, y);
    },
  };
}

/** 东西已经放下而右键还按着：等它松开时浏览器会补一发右键菜单，吞掉这一发。下一次真按键之前没等到就作罢 */
export function swallowRightRelease() {
  const off = () => {
    window.removeEventListener('contextmenu', onMenu, { capture: true });
    window.removeEventListener('pointerdown', onDown, { capture: true });
  };
  const onMenu = (e) => {
    if (e.button !== 2) return;                            // 键盘菜单键来的照常
    e.preventDefault();
    e.stopImmediatePropagation();
    off();
  };
  const onDown = (e) => { if (e.isTrusted) off(); };
  window.addEventListener('contextmenu', onMenu, { capture: true });
  window.addEventListener('pointerdown', onDown, { capture: true });
}

/** HTML5 / 系统原生拖拽那条通道：全站一处，入口挂一次 */
export function watchNativeDrag() {
  const tap = createRightTap();
  const end = () => { if (tap.held) swallowRightRelease(); tap.reset(); };
  window.addEventListener('dragover', (e) => tap.track(e.buttons, e.clientX, e.clientY), true);
  // 从窗口外进来：上一场可能在别的窗口收的尾，本页没收到 drop / dragend，旧状态不能带进来
  window.addEventListener('dragenter', (e) => { if (!e.relatedTarget) tap.reset(); }, true);
  window.addEventListener('drop', end, true);
  window.addEventListener('dragend', end, true);
}
