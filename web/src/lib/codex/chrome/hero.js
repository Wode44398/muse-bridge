// 首页标志的签名时刻：发第一句时，标志本体收成思考小球，落到这一轮的前沿（Front），不凭空冒一颗出来。
//   ① 收（0–380ms）：整朵往里一收（蓄力）；云的八瓣径向松成正圆；`>_` 往中心缩成一个点
//   ② 满：那个点从中心长大、把外壳填满，颜色从标志的淡灰走到小球的实色 → 一颗实心球
//   ③ 飞（≈460–720ms，按距离）：沿一道往上鼓的缓弧缩到小球的 9px，落到前沿那颗球的位置
//   ④ 落：影子撤掉、真球接手弹一下，旁边的字从球里展开（Front 在 launch.land 里自己演）
// 那句话（「你想让我们在 … 中构建什么？」）不跟着走：同一刻往上淡出。
//
// 用法（页面外壳 page/launch.js 负责接线）：
//   发送前、首页还在时：const cap = captureHero(rootEl);   // 原地换成影子，开始 ①②
//   前沿挂上以后：landHero(rootEl, cap, frontEl);           // ③④
// Front 挂上时看 heroRef.launch：有一场正在进行就先藏着球和字，等 land() 再出来。
// 坐标一律先取视口坐标（getBoundingClientRect），再换成 .cx 里的。系统开了「减少动态效果」时什么都不画。

import { anim, EASE, reduced, bezier } from '../motion.js';
import { morphPaths, arcFrames, MORPH, LOGO_VB, GLYPH_GT, GLYPH_UL } from './logic.js';

/** Home 挂上时登记自己的 hero、标志与点头（同一页只有一个首页）；launch = 正在进行的那一场。 */
export const heroRef = { hero: null, logo: null, nod: null, launch: null };

const BALL = 9;                 // 前沿小球的直径（.ball i）
const LOGO_C0 = 149;            // 标志 viewBox 的起点（149 149 418 418）
const GATHER = 0.9;             // 收的时候往里收到多少
const FLY_AT = 300;             // 从按下发送算起，几毫秒后起飞（①② 差不多做完）

let paths = null;
let dOk = null;
const canMorph = () => {
  if (dOk == null) { try { dOk = CSS.supports('d', 'path("M0 0")'); } catch { dOk = false; } }
  return dOk;
};

function toLocal(root, r) {
  const b = root.getBoundingClientRect();
  return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
}

/** 把 CSS 颜色（可以是 var(--btn)）解析成 rgb：在 root 里放个探针量一下。 */
function resolveColor(root, css) {
  const p = document.createElement('i');
  p.style.cssText = `position:absolute;visibility:hidden;color:${css}`;
  root.appendChild(p);
  const c = getComputedStyle(p).color;
  p.remove();
  return c;
}

/** 标志的影子：外壳（云 → 圆）、核、`>_`，叠在原来的位置上。 */
function morphGhost(root, box, color, opacity) {
  paths ||= morphPaths();
  const vb = `${LOGO_C0} ${LOGO_C0} ${LOGO_VB} ${LOGO_VB}`;
  const g = document.createElement('div');
  g.className = 'cx-morph';
  g.setAttribute('aria-hidden', 'true');
  g.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;color:${color};opacity:${opacity}`;
  g.innerHTML = `<svg viewBox="${vb}" fill="none">`
    + `<path class="m-ring" d="${paths.from}" stroke="currentColor" stroke-width="${MORPH.stroke}"/>`
    + `<circle class="m-core" cx="358" cy="358" r="${MORPH.core}" fill="currentColor"/>`
    + `<g class="m-glyph" stroke="currentColor" stroke-width="24" stroke-linecap="round"><path d="${GLYPH_GT}"/><path d="${GLYPH_UL}"/></g>`
    + '</svg>';
  root.appendChild(g);
  return g;
}

/** 首页那一块的残影（只留那句话：标志由 morphGhost 接手），原位挂到 .cx 根下。 */
function titleGhost(root, hero) {
  if (!hero?.isConnected) return null;
  const at = toLocal(root, hero.getBoundingClientRect());
  const g = hero.cloneNode(true);
  g.removeAttribute('id');
  g.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  const lg = g.querySelector('.logo');
  if (lg) lg.style.visibility = 'hidden';
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  g.style.cssText = `position:absolute;z-index:70;margin:0;left:${at.x}px;top:${at.y}px;width:${at.w}px;pointer-events:none`;
  root.appendChild(g);
  return g;
}

/** ①②：原地收成一颗实心球（不依赖落点，按下发送就开始）。 */
function gather(g, toColor) {
  const ring = g.querySelector('.m-ring'), core = g.querySelector('.m-core'), glyph = g.querySelector('.m-glyph');
  // 整朵往里一收：蓄力，之后飞的那一段从这里接着缩
  anim(g, [{ transform: 'scale(1)' }, { transform: `scale(${GATHER})` }], { dur: 300, ease: EASE.out, keep: true });
  // `>_` 往中心缩成一个点（加速走，像被吸进去）
  anim(glyph, [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.12)', opacity: 0, offset: 0.92 }, { transform: 'scale(.1)', opacity: 0 }], { dur: 240, ease: EASE.in, keep: true });
  // 云 → 正圆：每一瓣径向松开（端点方向不变，不拧）
  if (canMorph()) {
    anim(ring, [{ d: `path("${paths.from}")` }, { d: `path("${paths.to}")` }], { dur: 340, ease: 'cubic-bezier(.45,0,.2,1)', keep: true });
  } else {
    // 不支持 d 插值（Safari）：外壳整体缩到圆的大小，核长满后看不出瓣
    anim(ring, [{ transform: 'scale(1)' }, { transform: 'scale(.8)' }], { dur: 340, ease: 'cubic-bezier(.45,0,.2,1)', keep: true });
  }
  // 核：`>_` 缩没的那一刻从中心长出来，把外壳填满（软弹簧，轻微过冲被外壳盖住）
  anim(core, [{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { dur: 300, delay: 140, ease: EASE.soft, keep: true });
  // 颜色：标志的淡灰 → 小球的实色
  anim(g, [{ color: g.style.color, opacity: Number(g.style.opacity) || 1 }, { color: toColor, opacity: 1 }], { dur: 280, delay: 110, ease: EASE.io, keep: true });
}

/** 发送前调用：首页还在时把标志和那句话换成影子，开始收。不在首页 / 减少动态效果时返回 null。 */
export function captureHero(root) {
  if (!root || reduced()) return null;
  const logo = heroRef.logo, hero = heroRef.hero;
  if (!logo?.isConnected || !hero?.isConnected) return null;
  const r = logo.getBoundingClientRect();
  if (!r.width) return null;
  const cs = getComputedStyle(logo);
  const box = toLocal(root, r);
  const title = titleGhost(root, hero);
  const morph = morphGhost(root, box, cs.color, cs.opacity);
  // 真的那一份马上藏起来（首页随后整个卸掉；万一没发出去，abort 时还原）
  hero.style.visibility = 'hidden';
  const cap = { at: performance.now(), box, morph, title, hero, land: null, done: false };
  heroRef.launch = cap;
  gather(morph, resolveColor(root, 'var(--btn)'));
  // 那句话：短、加速地往上淡出（退场比进场短）
  if (title) anim(title, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-10px) scale(.985)' }], { dur: 220, ease: EASE.in, keep: true });
  return cap;
}

function finish(cap) {
  cap.done = true;
  if (heroRef.launch === cap) heroRef.launch = null;
  cap.morph?.remove();
  cap.title?.remove();
}

/** 没等到前沿（没发出去、线程没画出来）：影子淡掉，首页还在就把它还原。 */
export function abortHero(cap) {
  if (!cap || cap.done) return;
  cap.done = true;
  if (heroRef.launch === cap) heroRef.launch = null;
  if (cap.hero?.isConnected) cap.hero.style.visibility = '';
  for (const g of [cap.morph, cap.title]) {
    if (!g) continue;
    const a = anim(g, [{ opacity: getComputedStyle(g).opacity }, { opacity: 0 }], { dur: 160, ease: EASE.in, keep: true });
    a ? a.finished.then(() => g.remove(), () => g.remove()) : g.remove();
  }
}

/**
 * ③④：前沿挂上以后调用。影子沿缓弧飞到前沿小球的位置、缩成小球大小；落地时撤掉影子、叫 cap.land()（Front 接手）。
 * front = 前沿那一行（.front），里面 .ball i 是那颗球。返回落地的 Promise。
 */
export function landHero(root, cap, front) {
  if (!cap || cap.done) return Promise.resolve();
  const dot = front?.querySelector('.ball i');
  if (!root || !dot?.isConnected) { abortHero(cap); return Promise.resolve(); }
  const g = cap.morph;
  const target = () => {
    const r = dot.getBoundingClientRect(), b = root.getBoundingClientRect();
    return { x: r.left + r.width / 2 - b.left, y: r.top + r.height / 2 - b.top };
  };
  const from = { x: cap.box.x + cap.box.w / 2, y: cap.box.y + cap.box.h / 2 };
  const to = target();
  const disc = (2 * MORPH.disc / LOGO_VB) * cap.box.w;      // 收成的实心球此刻的直径（缩放 1 时）
  const s1 = BALL / disc;
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const dur = Math.round(Math.min(680, Math.max(420, 340 + dist * 0.4)));
  const frames = arcFrames(from, to, {
    n: 32, bend: 0.16, s0: GATHER, s1,
    ease: bezier(0.45, 0, 0.2, 1),          // 慢起（刚收完）、中段走快、稳稳落进去，尾巴不拖
    easeScale: bezier(0.22, 0.6, 0.3, 1),   // 先缩：飞到一半已经差不多是小球大小
  });
  const delay = Math.max(0, FLY_AT - (performance.now() - cap.at));
  // 只往后填：等起飞的这一小段里，收的那一下还在走，不能被第一帧顶掉
  const fly = anim(g, frames.map((f) => ({ transform: `translate(${f.x}px,${f.y}px) scale(${f.s})` })), { dur, delay, ease: 'linear', fill: 'forwards', keep: true });
  return new Promise((resolve) => {
    const land = () => {
      if (cap.done) return resolve();
      // 落点再量一次：飞的这半秒里布局可能动过（键盘收起、图片撑高），偏了就补一小段再落
      const now = dot.isConnected ? target() : null;
      const off = now ? Math.hypot(now.x - to.x, now.y - to.y) : 0;
      if (now && off > 1.5) {
        const fix = anim(g, [
          { transform: `translate(${to.x - from.x}px,${to.y - from.y}px) scale(${s1})` },
          { transform: `translate(${now.x - from.x}px,${now.y - from.y}px) scale(${s1})` },
        ], { dur: 140, ease: EASE.out, keep: true });
        if (fix) { fix.finished.then(touch, touch); return; }
      }
      touch();
    };
    const touch = () => {
      const cb = cap.land;
      finish(cap);
      cb?.();
      resolve();
    };
    fly ? fly.finished.then(land, () => { finish(cap); resolve(); }) : touch();
  });
}
