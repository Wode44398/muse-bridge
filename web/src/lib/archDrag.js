// 按住桥拱、顺着拱拖：只认手势、报天色，不碰界面和存档（那一半在 lib/archSky.svelte.js）。
//
// 鼠标：在拱上按下、挪开几像素就算开始。
// 手指：主页空白处往下拉是呼出面板（lib/palette/pulldown.js），拱的两条腿又恰好是竖的，所以分两种：
//   顺着拱的方向走、又不是往下拉 → 当场开始；
//   要往下走 → 先按住一小会儿（手机轻震一下），之后往哪边拖都归它。
// 没按住就往下拉的，照旧是呼出面板。
import { taken } from './palette/pulldown.js';
import { archOn, nearArch } from './moondustArch.js';

const HOLD = 180, SLOP = 10;        // 按住多久算抓住（毫秒）、这期间手指最多抖多远（像素）
const START_MOUSE = 4, START_TOUCH = 8;
const OMEGA = 9;                    // 天色追手指的快慢（临界阻尼弹簧的角频率）：点在离当前天色很远的一处，也是滑过去、不是跳过去

/**
 * @param {HTMLElement} root 主页根元素，铺满整屏
 * @param {{ enabled: () => boolean, start: () => number, move: (t: number) => void, end: (t: number) => void }} on
 *   start 返回此刻的天色（弹簧从这里起步）；move 每帧一次；end 给最后停在的天色
 * @returns 拆除函数（拖到一半拆除，就停在手指最后指的地方）
 */
export function watchArchDrag(root, { enabled, start, move, end }) {
  let from = null, on = false, held = false, holdT = 0, raf = 0, last = 0, t = 0, v = 0, goal = 0, arch = null, key = '';

  function geo() {
    const r = root.getBoundingClientRect(), k = r.width + 'x' + r.height;
    if (k !== key && r.width > 1 && r.height > 1) { key = k; arch = archOn(r.width, r.height); }
    return arch;
  }
  const near = (e) => nearArch(arch, e.clientX, e.clientY);
  // 能抓的范围：拱圈本身再往外一点；手指粗，给得宽些
  const reach = (touch) => (touch ? Math.max(arch.half + 10, 26) : arch.half + 4);
  const cursor = (c) => { if (root.style.cursor !== c) root.style.cursor = c; };

  function tick(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
    v += (OMEGA * OMEGA * (goal - t) - 2 * OMEGA * v) * dt;
    t += v * dt;
    const rest = Math.abs(goal - t) < 0.001 && Math.abs(v) < 0.01;
    if (rest) { t = goal; v = 0; }
    raf = 0;
    move(Math.min(1, Math.max(0, t)));
    // 停住了就不空转；手指再动或松手后还没走到头，再接着跑
    if (!rest) raf = requestAnimationFrame(tick);
    else if (!on) end(t);
  }
  const run = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };

  const forget = () => { clearTimeout(holdT); holdT = 0; from = null; held = false; };
  function begin(e) {
    on = true;
    // 上一次松手后天色还在往目标走：接着那一段，不重新起头
    if (!raf) { t = start(); v = 0; }
    try { root.setPointerCapture(e.pointerId); } catch {}
    if (from.mouse) cursor('grabbing');
  }
  function release() {
    forget();
    if (!on) return;
    on = false;
    cursor('');
    run();
  }

  function down(e) {
    if (from || on || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (!enabled() || !geo() || taken(e.target) || e.target.closest?.('[data-home-pill]')) return;
    const mouse = e.pointerType === 'mouse';
    if (near(e).dist > reach(!mouse)) return;
    from = { id: e.pointerId, x: e.clientX, y: e.clientY, mouse };
    if (!mouse) holdT = setTimeout(() => {
      holdT = 0; held = true;
      if (navigator.userActivation?.hasBeenActive !== false) { try { navigator.vibrate?.(8); } catch {} }
    }, HOLD);
  }
  function drag(e) {
    if (!from) {
      if (e.pointerType === 'mouse' && !e.buttons) cursor(enabled() && geo() && near(e).dist <= reach(false) && !taken(e.target) ? 'grab' : '');
      return;
    }
    if (e.pointerId !== from.id) return;
    // 松手落在别的层上（按着时呼出了面板），这里收不到 pointerup：键已经松开就当松手
    if (from.mouse && !(e.buttons & 1)) { release(); return; }
    if (!on) {
      const dx = e.clientX - from.x, dy = e.clientY - from.y, d = Math.hypot(dx, dy);
      if (from.mouse || held) { if (d < START_MOUSE) return; }
      else {
        if (d < START_TOUCH) return;
        const n = near(e), along = Math.abs(dx * n.tx + dy * n.ty), across = Math.abs(dx * n.ty - dy * n.tx);
        const pull = dy > 0 && dy >= Math.abs(dx) * 1.4;      // 和 pulldown.js 认「往下拉」的斜率一致：两边不会同时认
        if (pull || along < across) { if (d > SLOP || pull) forget(); return; }
      }
      if (!enabled()) { forget(); return; }
      begin(e);
    }
    goal = near(e).sky;
    run();
  }
  const up = (e) => { if (from && e.pointerId === from.id) release(); };
  // 归了桥拱的这根手指，不再让呼出面板的手势看见它在动（它收到松手会自己作罢）
  const mute = (e) => { if (on || held) { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); } };
  const noSelect = (e) => { if (from) e.preventDefault(); };
  const leave = () => { if (!on) cursor(''); };

  // 不等弹簧走完，直接落到手指最后指的地方
  function settle() {
    const live = on || !!raf;
    forget(); on = false; cursor('');
    cancelAnimationFrame(raf); raf = 0;
    if (live) { t = goal; v = 0; move(t); end(t); }
  }
  // 退到后台后帧就停了，App 可能就此被回收：当场收尾，天色才存得下来
  const hide = () => { if (document.hidden) settle(); };
  document.addEventListener('visibilitychange', hide);

  const ON = [['pointerdown', down], ['pointermove', drag], ['pointerup', up], ['pointercancel', up], ['pointerleave', leave],
    ['touchmove', mute, { capture: true, passive: false }], ['selectstart', noSelect]];
  for (const [k, f, o] of ON) root.addEventListener(k, f, o);
  return () => {
    for (const [k, f, o] of ON) root.removeEventListener(k, f, o);
    document.removeEventListener('visibilitychange', hide);
    settle();
  };
}
