// 对话这一栏的几个编排好的动作：记录长出来、刚换内容的一行扫光、你的话原地升起、小球交接、收尾卡片浮上来。
// 只动 DOM，节奏用 motion.js 那一套；系统开了「减少动态效果」时一律不演。

import { anim, EASE, reduced, bezier } from '../motion.js';

/** 工作记录新的一条从零高度轻轻弹开，里面的字从下面 5px 跟上来。 */
export function grow(el, o = {}) {
  if (!el || reduced()) return null;
  const h = el.offsetHeight;
  if (!h) return null;
  el.style.overflow = 'hidden';
  const dur = o.dur ?? 420;
  const a = anim(el, [{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1, offset: 0.9 }, { height: h + 'px', opacity: 1 }], { dur, ease: EASE.soft, delay: o.delay });
  if (el.firstElementChild) anim(el.firstElementChild, [{ transform: `translateY(${o.from ?? 5}px)` }, { transform: 'none' }], { dur, ease: EASE.soft, delay: o.delay });
  const done = () => { el.style.overflow = ''; };
  a ? a.finished.then(done, done) : done();
  return a;
}

/** 刚长出来 / 原地换了内容的那一行：字上先扫一道光再定住。 */
export function sweep(el) {
  if (!el || reduced()) return;
  el.classList.remove('sweep');
  void el.offsetWidth;
  el.classList.add('sweep');
  clearTimeout(el.__sweepT);
  el.__sweepT = setTimeout(() => el.classList.remove('sweep'), 950);
}

/** 同一行原地换内容（等你批准 → 正在运行）：这一行从淡处回到实。 */
export function settleLine(el) {
  if (!el || reduced()) return;
  anim(el, [{ opacity: 0.25, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { dur: 300, ease: EASE.soft });
}

/**
 * 你的话：就在它自己的位置上从下面升起来（右下角为原点，像从输入栏那边递上来），不从输入框斜着飞过去。
 * 先淡入（短），位移和大小用软弹簧走完（长）。
 */
export function riseIn(el, { delay = 0 } = {}) {
  if (!el || reduced()) return;
  el.style.transformOrigin = '100% 100%';
  anim(el, [{ opacity: 0 }, { opacity: 1 }], { dur: 200, ease: EASE.out, delay });
  const a = anim(el, [{ transform: 'translateY(14px) scale(.96)' }, { transform: 'none' }], { dur: 520, ease: EASE.soft, delay });
  const done = () => { el.style.transformOrigin = ''; };
  a ? a.finished.then(done, done) : done();
}

/**
 * 正文末尾那颗球（.md.streaming 最后一块的 ::after）此刻该在的位置（视口坐标的中心点）。
 * 伪元素量不到：在最后一块末尾临时插一个同样大小的探针（.cx-tail-probe，盒子同 ::after），量完立刻拿掉。
 */
export function tailPoint(md) {
  let host = md?.lastElementChild;
  if (!host) return null;
  if (host.tagName === 'UL' || host.tagName === 'OL') host = host.lastElementChild || host;
  const p = document.createElement('span');
  p.className = 'cx-tail-probe';
  host.appendChild(p);
  const r = p.getBoundingClientRect();
  p.remove();
  return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width } : null;
}

/**
 * 小球交接：前沿那颗（from = 视口里的中心点与直径）贴着正文第一行滑到最后一个字后面，
 * 到了把位置交给 .md.streaming::after 那颗。字一直在长，目标每帧重新量，所以永远落在「此刻的最后一个字」后面。
 * 球走过的地方字才露出来（正文按球的位置裁一刀）：像是球把这几个字写出来的，不从已经出来的字上压过去。
 * 飞的期间正文带 data-hand，::after 先藏着；onLand 在落地（或放弃）时调。
 */
export function handoff(from, md, { dur = 380, onLand = null } = {}) {
  const root = md?.closest('.cx');
  if (!root || !from || reduced()) { onLand?.(); return; }
  md.dataset.hand = '1';
  const g = document.createElement('i');
  g.className = 'cx-fly-ball';
  g.setAttribute('aria-hidden', 'true');
  root.appendChild(g);
  const lh = parseFloat(getComputedStyle(md).lineHeight) || 26;
  const ez = bezier(0.3, 0, 0.12, 1);
  const t0 = performance.now();
  let raf = 0;
  const finish = () => {
    cancelAnimationFrame(raf);
    g.remove();
    if (md.isConnected) { delete md.dataset.hand; md.style.clipPath = ''; }
    onLand?.();
  };
  const step = (now) => {
    if (!md.isConnected) return finish();
    const t = Math.min(1, Math.max(0, (now - t0) / dur));
    const to = tailPoint(md) || from;
    const b = root.getBoundingClientRect();
    const e = ez(t);
    const vx = from.x + (to.x - from.x) * e, vy = from.y + (to.y - from.y) * e;
    const s = (from.size + (to.size - from.size) * e) / 9;
    g.style.transform = `translate(${vx - b.left - 4.5}px,${vy - b.top - 4.5 - Math.sin(Math.PI * t) * 3}px) scale(${s})`;
    // 球所在那一行只露到球为止，它下面的行先不露；上面的行照常
    const m = md.getBoundingClientRect();
    const bx = (vx - m.left).toFixed(1), top = (vy - m.top - lh / 2 - 2).toFixed(1), bot = (vy - m.top + lh / 2 + 2).toFixed(1);
    md.style.clipPath = t < 1 ? `polygon(0 0,100% 0,100% ${top}px,${bx}px ${top}px,${bx}px ${bot}px,0 ${bot}px)` : '';
    if (t < 1) raf = requestAnimationFrame(step); else finish();
  };
  step(t0);
}

/** 刚收尾的卡片（改动卡、产物）从下面 8px 淡入。 */
export function rise(el, delay = 80) {
  if (!el || reduced()) return;
  anim(el, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { dur: 420, ease: EASE.soft, delay });
}
