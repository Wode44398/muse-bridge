import { crossfade } from 'svelte/transition';

// Gentle start, fast middle, long soft landing (先慢再快后慢，到底前明显放缓).
export const softDrop = (t) => {
  const p = 0.42;
  if (t < p) return 0.6 * (t / p) ** 3;
  const u = (t - p) / (1 - p);
  return 0.6 + 0.4 * (1 - (1 - u) ** 4);
};

// The composer flies from its greeting position down to the bottom on the first send.
export const [sendComposer, receiveComposer] = crossfade({ duration: 320, easing: softDrop });

// ───────── 高度类进出场：输入框上方的横条（bandIn / bandOut）与展开 / 收起（unfold / fold / foldable） ─────────
// 共同做法：开场量一次盒子尺寸，逐帧把 height / 上下内边距 / 上下边框 / 上下外边距一起从 0 缩放到实际值，
// 期间 overflow:hidden。只缩 height 不够——横条有 min-height 和内边距，border-box 的高度会被它们托住，
// 收不到 0；外边距（横条之间那 6px）也必须在被过渡的元素里一起长出来，否则会一帧跳出来。

// cubic-bezier 求值（牛顿迭代 + 二分兜底），和 CSS 里同名曲线逐点一致
function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  const dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = sx(t) - x;
      if (Math.abs(e) < 1e-5) return sy(t);
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    let lo = 0, hi = 1;
    t = x;
    for (let i = 0; i < 24; i++) {
      const v = sx(t);
      if (Math.abs(v - x) < 1e-5) break;
      if (v < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return sy(t);
  };
}
export const easeOutQuart = bezier(0.165, 0.84, 0.44, 1);   // 来：先快后长落地
export const easeInExit = bezier(0.4, 0, 1, 1);             // 走：起步慢、一路加速离场

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
// 某段子动画在第 ms 毫秒时的进度：start 起、持续 len
const seg = (ms, start, len) => clamp01((ms - start) / len);

// 「减少动态效果」：Svelte 过渡不吃 app.css 那条全局 transition-duration 压缩，得自己判。
// 给 1ms 而不是 0——时长 0 时 Svelte 不生成关键帧，前后两种情况的收尾路径不一样，统一走 1ms 那条。
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const px = (v) => parseFloat(v) || 0;
function readBox(node) {
  const s = getComputedStyle(node);
  return {
    h: px(s.height), pt: px(s.paddingTop), pb: px(s.paddingBottom),
    bt: px(s.borderTopWidth), bb: px(s.borderBottomWidth),
    mt: px(s.marginTop), mb: px(s.marginBottom), o: s.opacity === '' ? 1 : parseFloat(s.opacity),
  };
}
// 自然尺寸：节点身上还挂着别的动画（上一段收起没走完就又点开）时量出来的是半截高度，
// 改用上次干净时量到的值。
function naturalBox(node) {
  const busy = typeof node.getAnimations === 'function' && node.getAnimations().length > 0;
  if (!busy || !node.__foldBox) node.__foldBox = readBox(node);
  return node.__foldBox;
}
// 从盒子 a 插值到盒子 b（p = 0 → a，p = 1 → b）。gap = 父容器 flex gap：元素一出现那条 gap 就整段占上，
// 用等量的负上外边距抵掉、随进度放开，gap 也就跟着一起长出来。
const lerp = (x, y, p) => x + (y - x) * p;
function sizeCss(a, b, p, gap = 0) {
  return 'overflow:hidden;min-height:0;'
    + `height:${lerp(a.h, b.h, p)}px;`
    + `padding-top:${lerp(a.pt, b.pt, p)}px;padding-bottom:${lerp(a.pb, b.pb, p)}px;`
    + `border-top-width:${lerp(a.bt, b.bt, p)}px;border-bottom-width:${lerp(a.bb, b.bb, p)}px;`
    + `margin-top:${lerp(a.mt - gap, b.mt, p)}px;margin-bottom:${lerp(a.mb, b.mb, p)}px;`;
}
const ZERO = { h: 0, pt: 0, pb: 0, bt: 0, bb: 0, mt: 0, mb: 0, o: 0 };

// —— 横条：来 = 先让位置（高度 240ms 缓出），内容晚 70ms 从下面 6px 升上来并淡入（不透明度 170ms 线性、位移 240ms 缓出）；
//    走 = 内容先淡（90ms），位置晚 60ms 起合上（170ms 缓入）。
// 挂在每个横条组件 {#if 有内容} 里的根元素上：局部过渡只在这个 {#if} 自己翻转时播，
// 父级整块挂载 / 卸载（切视图、切会话重建）不播。退场期间 Svelte 会给节点设 inert，点不到。
const BAND_IN = 310, BAND_OUT = 230;
export function bandIn(node) {
  const b = naturalBox(node);
  return {
    duration: reducedMotion() ? 1 : BAND_IN,
    css: (t) => {
      const ms = t * BAND_IN;
      const y = (1 - easeOutQuart(seg(ms, 70, 240))) * 6;
      return sizeCss(ZERO, b, easeOutQuart(seg(ms, 0, 240))) + `opacity:${seg(ms, 70, 170)};transform:translateY(${y}px);`;
    },
  };
}
export function bandOut(node) {
  // 从此刻的样子出发（进场没走完就要走时不会先跳回全高）
  const a = readBox(node);
  if (!node.getAnimations || !node.getAnimations().length) node.__foldBox = a;
  return {
    duration: reducedMotion() ? 1 : BAND_OUT,
    css: (t) => {
      const ms = (1 - t) * BAND_OUT;
      const y = easeInExit(seg(ms, 0, 160)) * 6;
      return sizeCss(ZERO, a, 1 - easeInExit(seg(ms, 60, 170))) + `opacity:${a.o * (1 - seg(ms, 0, 90))};transform:translateY(${y}px);`;
    },
  };
}

// —— 展开 / 收起：只在人点了以后播。长会话里这些块有几百个，初次渲染、流式追加、切会话
//    （消息列表按下标复用组件，同一位置的展开态可能从开变关）都不该动——点击处理里先 armToggle()，
//    之后一小段时间内发生的展开 / 收起才放动画，其余情况一帧到位。
let armedAt = -1e9;
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
export function armToggle() { armedAt = now(); }
const armed = () => now() - armedAt < 300;

// 展开 220ms 缓出，内容晚 60ms 起 160ms 淡入；收起 160ms 缓入，内容 90ms 先淡掉
const UNFOLD = 220, FOLD = 160;
const unfoldCss = (from, to, gap) => (t) => {
  const ms = t * UNFOLD;
  return sizeCss(from, to, easeOutQuart(seg(ms, 0, UNFOLD)), gap) + `opacity:${lerp(from.o, to.o, seg(ms, 60, 160))};`;
};
const foldCss = (from, gap) => (t) => {
  const ms = (1 - t) * FOLD;
  return sizeCss(ZERO, from, 1 - easeInExit(seg(ms, 0, FOLD)), gap) + `opacity:${from.o * (1 - seg(ms, 0, 90))};`;
};

// Svelte 过渡版：用于 {#if open} 包着的展开体。params.gap = 父容器的 flex gap（px）。
// 展开走完后样式全部撤掉，高度交还给 auto——流式输出里还在长的内容照常长。
export function unfold(node, { gap = 0 } = {}) {
  if (!armed()) return { duration: 0 };
  const b = naturalBox(node);
  return { duration: reducedMotion() ? 1 : UNFOLD, css: unfoldCss(ZERO, { ...b, o: 1 }, gap) };
}
export function fold(node, { gap = 0 } = {}) {
  if (!armed()) return { duration: 0 };
  const a = readBox(node);
  if (!node.getAnimations || !node.getAnimations().length) node.__foldBox = a;
  return { duration: reducedMotion() ? 1 : FOLD, css: foldCss(a, gap) };
}

// 动作版：用于「首次展开后保持挂载、之后只切 hidden」的展开体（工具行 / 工具组 / 压缩行——
// 保持挂载是为了收起时不丢里面的状态、长摘要不重复渲染）。hidden 由这里接管，模板里别再绑 hidden。
// 关键帧按 60fps 采样 css 串，交给 Web Animations 播，和 Svelte 过渡的做法一致。
function cssToFrame(css) {
  const f = {};
  for (const decl of css.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const k = decl.slice(0, i).trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    f[k] = decl.slice(i + 1).trim();
  }
  return f;
}
function playCss(node, css, duration) {
  const n = Math.max(1, Math.ceil(duration / (1000 / 60)));
  const frames = [];
  for (let i = 0; i <= n; i++) frames.push(cssToFrame(css(i / n)));
  return node.animate(frames, { duration, fill: 'forwards' });
}
export function foldable(node, open) {
  let cur = !!open;
  let anim = null;
  node.hidden = !cur;
  function run(opening) {
    if (!armed() || typeof node.animate !== 'function') {
      anim?.cancel(); anim = null;
      node.hidden = !opening;
      return;
    }
    // 上一段没走完：从此刻的样子接着走，不先跳回起点
    const from = anim ? readBox(node) : null;
    anim?.cancel(); anim = null;
    const dur = reducedMotion() ? 1 : opening ? UNFOLD : FOLD;
    let a;
    if (opening) {
      node.hidden = false;
      const b = readBox(node);
      a = playCss(node, unfoldCss(from || ZERO, { ...b, o: 1 }, 0), dur);
    } else {
      const b = from || readBox(node);
      a = playCss(node, (t) => foldCss(b, 0)(1 - t), dur);
    }
    anim = a;
    a.onfinish = () => {
      if (anim !== a) return;
      anim = null;
      if (!cur) node.hidden = true;
      a.cancel();
    };
  }
  if (cur && armed()) run(true);
  return {
    update(next) {
      next = !!next;
      if (next === cur) return;
      cur = next;
      run(cur);
    },
    destroy() { anim?.cancel(); },
  };
}
