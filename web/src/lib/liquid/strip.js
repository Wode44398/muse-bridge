// 一排项目上的液态透镜（Kyant0 LiquidBottomTabs 的指示器，按 iOS 26 的手感）：
//   select    选中块静止是一枚白胶囊；点另一项，它鼓成一枚透镜滑过去；按住它可以拖，拖得快会被拉长（分段、标签）
//   momentary 没有常驻的选中块：手指按住 / 悬到哪一项，哪一项底下鼓出一枚透镜，滑到别的项松手算点了那一项（动作栏、拖放的落点坞）
// 数值照样稿（bridge build/bridge前端设计/workspace-redesign-demo/glass.js 的 GX.strip，源自 Kyant DampedDragAnimation）：按下放大 78/56，
// 速度拉伸按量程 /10；材质借 kit 开关 / 滑块按下态的同一套玻璃配方（lens.js 'indicator'）。动画参数一个都不在这里（见 core.js）。
// 和 tabs.js 的分工：那边是整条底栏（两层内容挖洞、整栏按下放大）；这里只管一枚指示器，项目各自是普通按钮。
// host：放这一排的容器，自身不能建层叠上下文（不带 z-index / transform / opacity），透镜才采得到底下的页面；
// 项目、栏底、透镜的层级由调用方在叶子上给（o.z＝透镜那一层，要压在项目之上，底下的字才被折射）。
import { Damped, register, wake, clamp, lerp, stretch } from './core.js';
import { PressedLens } from './lens.js';
import { haptic } from '../dragdrop.svelte.js';

const K = 78 / 56;   // Kyant pressedScale

// o = { items: 选择器 | () => 元素[], mode, index, onChange(i, el), insetY, out, selR, z, dark, usable(el) }
export function lensStrip(host, o = {}) {
  const getItems = () => (typeof o.items === 'function' ? o.items() : [...host.querySelectorAll(o.items || ':scope > button')]);
  const momentary = o.mode === 'momentary';
  const sel = document.createElement('div');
  sel.className = 'lqx-sel';
  Object.assign(sel.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', willChange: 'transform' });
  host.prepend(sel);
  let geo = [], N = 0, Hh = 0, selH = 0, Pw = 1, S = 1, lens = null, index = o.index || 0, lastW = -1, lastOn = -2, pressed = false, drag = null, dark = !!o.dark;
  const d = new Damped(index, 1, [K, K]);
  const rectAt = (val) => { const a = clamp(Math.floor(val), 0, N - 1), b = clamp(a + 1, 0, N - 1), f = clamp(val - a, 0, 1), A = geo[a], B = geo[b]; return { x: lerp(A.x, B.x, f), w: lerp(A.w, B.w, f) }; };
  const fracAt = (x) => (N < 2 ? 0 : clamp((x - (geo[0].x + geo[0].w / 2)) / S, 0, N - 1));
  const usable = (i) => !!geo[i] && !geo[i].el.disabled && (o.usable ? o.usable(geo[i].el) : true);
  const ctl = {
    step(dt) { d.step(dt); },
    isIdle() { return d.idle; },
    render() {
      if (!N) return;
      const p = clamp(d.press.x, 0, 1), R = rectAt(d.value.x);
      const [sx, sy] = stretch(d.sx.x, d.sy.x, d.vel.x / 10);
      const cx = R.x + R.w / 2, cy = Hh / 2;
      if (Math.abs(R.w - lastW) > .25) { lastW = R.w; sel.style.width = R.w.toFixed(2) + 'px'; }
      sel.style.transform = `translate(${(cx - R.w / 2).toFixed(3)}px, ${(cy - selH / 2).toFixed(3)}px) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`;
      sel.style.opacity = momentary ? '0' : (1 - p).toFixed(4);          // Kyant：指示器表面 alpha = 1 − 按下进度
      if (lens) lens.render(cx, cy, sx / K * (R.w / Pw), sy / K, d.press.x);
      const on = momentary ? (p > .3 ? Math.round(d.value.x) : -1) : Math.round(d.value.x);
      if (on !== lastOn) { lastOn = on; geo.forEach((q, i) => q.el.classList.toggle('lqx-on', i === on)); }
    },
  };
  function layout() {
    const its = getItems(); Hh = host.clientHeight;
    // 宿主还没排版（藏着、还没挂上）：先不画，等它有了尺寸 ResizeObserver 会再叫一次
    if (!its.length || !Hh) { N = 0; geo = []; return; }
    N = its.length;
    const insetY = o.insetY ?? 2, out = o.out ?? 0;
    selH = Hh - 2 * insetY;
    geo = its.map((b) => ({ x: b.offsetLeft - out, w: b.offsetWidth + 2 * out, el: b }));
    d.max = Math.max(1, N - 1);
    Pw = Math.max(1, ...geo.map((q) => q.w));
    S = N > 1 ? ((geo[N - 1].x + geo[N - 1].w / 2) - (geo[0].x + geo[0].w / 2)) / (N - 1) : 1;
    sel.style.height = selH + 'px'; sel.style.borderRadius = Math.min(o.selR ?? selH / 2, selH / 2) + 'px';
    if (lens) { lens.destroy(); lens = null; }
    lens = new PressedLens(host, 'indicator', [Pw * K, selH * K], { solid: false, dark, z: o.z });
    if (!drag && !pressed) { d.value.snap(clamp(index, 0, N - 1)); d.vel.snap(0); }      // 藏着的时候改过选中项：现在落到位
    lastW = -1; lastOn = -2; wake(ctl); ctl.render();
  }
  const fire = (i) => { if (i !== index) haptic('tick'); index = i; o.onChange?.(i, geo[i]?.el); };
  function select(i, user) {
    i = clamp(i, 0, N - 1); if (!usable(i)) return;
    wake(ctl); d.animateToValue(i);
    if (i !== index || !user) { const was = index; index = i; if (user && was !== i) { haptic('tick'); o.onChange?.(i, geo[i].el); } }
  }
  const onDown = (e) => {
    if (e.button || !N) return;
    const r = host.getBoundingClientRect(), x = e.clientX - r.left;
    wake(ctl);
    if (momentary) {
      const i = Math.round(fracAt(x)); if (!usable(i)) return;
      drag = { id: e.pointerId, mode: 'hover', i0: i }; api.hover(i);
      return;
    }
    const R = rectAt(d.value.x);
    if (x >= R.x && x <= R.x + R.w) { drag = { id: e.pointerId, x: e.clientX, mode: 'drag' }; d.doPress(); try { host.setPointerCapture(e.pointerId); } catch {} }
    else drag = { id: e.pointerId, x0: e.clientX, mode: 'tap', i: Math.round(fracAt(x)) };
  };
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.mode === 'drag') { const dx = e.clientX - drag.x; drag.x = e.clientX; d.updateValue(d.value.t + dx / Math.max(1, S)); wake(ctl); }
    else if (drag.mode === 'hover') { const r = host.getBoundingClientRect(); api.hover(fracAt(e.clientX - r.left)); }
  };
  const onEnd = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const g = drag; drag = null;
    if (g.mode === 'drag') { const i = clamp(Math.round(d.value.t), 0, N - 1); d.animateToValue(i); d.doRelease(); if (i !== index) fire(i); }
    else if (g.mode === 'tap') { if (e.type === 'pointerup' && Math.abs(e.clientX - g.x0) < 10) select(g.i, true); }
    else if (g.mode === 'hover') {
      const i = clamp(Math.round(d.value.t), 0, N - 1); api.hover(-1);
      // 滑到别的项上松手：算点了那一项（按下的那一项松手，浏览器自己会发 click）
      if (e.type === 'pointerup' && i !== g.i0 && usable(i)) geo[i].el.click();
    }
  };
  // 键盘激活（没有指针事件，只有 click）
  const onClick = (e) => { if (momentary || e.detail !== 0) return; const i = geo.findIndex((q) => q.el.contains(e.target)); if (i >= 0) select(i, true); };
  host.addEventListener('pointerdown', onDown);
  host.addEventListener('click', onClick);
  addEventListener('pointermove', onMove, true); addEventListener('pointerup', onEnd, true); addEventListener('pointercancel', onEnd, true);
  const ro = new ResizeObserver(() => { if (host.clientHeight && (!N || Math.abs(host.clientHeight - Hh) > .5 || getItems().length !== N || (geo[0] && Math.abs(geo[0].el.offsetWidth + 2 * (o.out ?? 0) - geo[0].w) > .5))) layout(); });
  ro.observe(host);
  const off = register(ctl);
  const api = {
    get index() { return index; },
    /** 程序里改选中项；instant：不走动画 */
    set(i, instant) { if (!N) { index = i; return; } i = clamp(i, 0, N - 1); index = i; wake(ctl); if (instant) { d.value.snap(i); d.vel.snap(0); ctl.render(); } else d.animateToValue(i); },
    /** momentary：高亮落到第 i 项（可以是小数，跟着手指连续走）；−1 收起 */
    hover(i) {
      if (i == null || i < 0) { if (pressed) { pressed = false; d.doRelease(); wake(ctl); } return; }
      wake(ctl);
      if (!pressed) { pressed = true; if (d.press.x < .05) { d.value.snap(i); d.vel.snap(0); } else d.updateValue(i); d.doPress(); }
      else d.updateValue(i);
    },
    setDark(v) { if (!!v === dark) return; dark = !!v; lens?.setDark(dark); wake(ctl); },
    layout,
    destroy() {
      ro.disconnect(); off?.();
      host.removeEventListener('pointerdown', onDown); host.removeEventListener('click', onClick);
      removeEventListener('pointermove', onMove, true); removeEventListener('pointerup', onEnd, true); removeEventListener('pointercancel', onEnd, true);
      for (const q of geo) q.el.classList.remove('lqx-on');
      lens?.destroy(); sel.remove();
    },
  };
  layout();
  return api;
}
