// 首启 / 连上 / 登录页的动效小工具。时长、缓动、弹簧都取 lib/motion.js（与引导 demo 的 motion.js 同值），这里只做编排上的封装。
// WAAPI 分段动作一律 fill:'backwards'（只在延迟里顶住起始帧），终态写在内联样式里：用 forwards 的话动画结束后会一直压住
// 之后再改的内联样式，下一段动作就改不动了。
import { springCurve, bezier, EASE, reduced } from '../motion.js';

// move：内容与高度，几乎不过冲；pop：小元件松手，明显但克制的回弹
export const SP = {
  move: springCurve({ stiffness: 260, damping: 28 }),
  pop: springCurve({ stiffness: 520, damping: 26 }, 'cubic-bezier(.34,1.26,.5,1)'),
};
SP.move.dur = SP.move.duration; SP.pop.dur = SP.pop.duration;

export const T = (ms) => (reduced() ? 0 : ms);
export const sleep = (ms) => new Promise((r) => setTimeout(r, reduced() ? Math.min(ms, 30) : ms));

/** 起一段 WAAPI。减少动效时不演，直接停在内联样式给的终态。 */
export function anim(el, kf, o = {}) {
  if (!el || reduced()) return null;
  const a = el.animate(kf, { duration: o.dur ?? 200, delay: o.delay ?? 0, easing: o.ease || EASE.decel, fill: o.fill || 'backwards' });
  a.finished.catch(() => {});
  return a;
}

// 画一笔：路径按 pathLength=1 从 0 画到 1。虚线是「1 段实 + 2 段空」，藏起来时偏移 1.05——
// 实段整个落在起点之前，圆头线帽不会在起点留一个点。
export const HIDE = 1.05;
export function draw(path, o = {}) {
  path.style.strokeDasharray = '1 2';
  path.style.strokeDashoffset = String(o.to ?? 0);
  return anim(path, [{ strokeDashoffset: o.from ?? HIDE }, { strokeDashoffset: o.to ?? 0 }], { dur: o.dur ?? 600, delay: o.delay, ease: o.ease || 'cubic-bezier(.55,.06,.25,1)' });
}

const easeIO = (u) => (u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2);
/** 一支笔沿几段首尾相接的路径匀着画：整段同一条缓动，每段按自己在全长里的位置取那一截，几段读成一笔 */
export function penKeyframes(i, n, N = 32) {
  const kf = [];
  for (let k = 0; k <= N; k++) {
    const u = k / N, local = Math.max(0, Math.min(1, (easeIO(u) - i / n) * n));
    kf.push({ offset: u, strokeDashoffset: local <= 0 ? HIDE : 1 - local });
  }
  return kf;
}

/** 换屏进场：子元素错开着从旁边（或下方 8px）滑进来，弹簧走 move。dx 是换屏方向（前进 +24，后退 -24，原地 0）。 */
export function enterKids(node, { dx = 0, stagger = 40, skip = '' } = {}) {
  if (reduced()) return;
  [...node.children].filter((c) => !(skip && c.matches(skip))).forEach((c, i) => anim(c,
    [{ opacity: 0, transform: `translate(${dx}px, ${dx ? 0 : 8}px)` }, { opacity: 1, transform: 'none' }],
    { dur: SP.move.dur, delay: 60 + i * stagger, ease: SP.move.easing }));
}

/** 换屏进场（Svelte action）：整屏从换屏方向滑进来；原地出现（dx=0）时从下方 8px 浮上来 */
export function enter(node, { dx = 0, delay = 60 } = {}) {
  anim(node, [{ opacity: 0, transform: `translate(${dx}px, ${dx ? 0 : 8}px)` }, { opacity: 1, transform: 'none' }], { dur: SP.move.dur, delay, ease: SP.move.easing });
}

const accel = bezier(0.3, 0, 0.8, 0.15);
/** 换屏退场（Svelte out 过渡）：旧的一层残影 130ms 快速让位，朝换屏的反方向挪一点 */
// lift：退场的这层从文档流里拿出来、贴在原位（父元素要是定位容器），新内容直接占位，不会上下叠着把版面撑开
export function ghostOut(node, { dx = 0, lift = false } = {}) {
  if (lift) { const top = node.offsetTop; Object.assign(node.style, { position: 'absolute', left: '0', right: '0', top: top + 'px' }); node.inert = true; }
  if (reduced()) return { duration: 0 };
  return {
    duration: 130,
    easing: accel,
    css: (t, u) => `opacity:${t};transform:translate(${-dx * 0.6 * u}px,${dx ? 0 : -4 * u}px);pointer-events:none`,
  };
}

/** 高度跟着内容走：从换之前量到的高度 h0 弹到现在的高度（弹簧 move）；中途再换也从当前看到的高度接上 */
export function growFrom(el, h0) {
  if (!el || reduced()) return;
  const h1 = el.getBoundingClientRect().height;
  if (Math.abs(h1 - h0) < 0.5) return;
  el.getAnimations().forEach((a) => a.id === 'ob-h' && a.cancel());
  el.style.overflow = 'clip';
  const a = anim(el, [{ height: h0 + 'px' }, { height: h1 + 'px' }], { dur: SP.move.dur, ease: SP.move.easing });
  if (!a) return;
  a.id = 'ob-h';
  a.finished.then(() => { el.style.overflow = ''; }, () => {});
}

/** 一段文字换成另一段的时候：旧的往上退，新的从下面接上（给 {#key} 包着的单行字用） */
export function lineIn(node) {
  anim(node, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { dur: 260, delay: 60, ease: EASE.decel });
}
