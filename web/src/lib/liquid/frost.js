// 液态玻璃 · 液滴的磨砂版（内核没有 backdrop-filter: url() 时：iPhone / Safari / Firefox）
// 形状、边、投影、装饰、动画都和 MorphGlass 一样，只差折射。玻璃盒子里两层：
//   blur   菜单本体那块圆角矩形的磨砂。真宽高加 border-radius，不挂 clip-path / mask：裁形要另栅格一张遮罩，没赶上的那一帧露出整块方底
//   canvas 整个液滴（本体 ∪ 按钮残影 ∪ 旁边流进来的水滴）的底色与外沿细线，按距离场描出轮廓来填。
//          底色只在这一张画布上盖一遍，几块叠着的地方不会变深；残影和水滴自己不磨砂，只在开头两百毫秒露面，底色已经够厚
import { LIQUID, MorphGlass } from './glass.js';

// kit「Liquid Glass - Regular - Medium」的填充层换算成「背景滤镜 + 盖一层颜色」：
//   明  LIGHTEN 白 70% + DARKEN #bfbfbf 10%，在亮度 0.16 以上的背景上严格等于盖这一层
//   暗  两道 LUMINOSITY 把明暗压成几乎一个值、只留颜色。CSS 滤镜没有这种混合，用「先压暗、再把饱和度拉回来」近似：
//       灰阶上平均差 1/255，鲜艳的颜色差 4/255（frost.test.js 按 kit 原数据核对，换了 kit 数据会报）。
//       饱和度再高还能更近一点，但压暗后只剩几十级，放大太多倍，渐变会出一条条的色阶
export const MEDIUM_FLAT = {
  light: { filter: '', tint: [246, 246, 246, .73] },
  dark: { filter: 'brightness(.2) saturate(12)', tint: [32, 32, 32, .79] },
};

const css = (c) => `rgba(${c.join(',')})`;

/** 距离场的零等值线 → 一组闭合折线 [[x, y], …]（marching squares，格子 step，交点线性插值）。伸出框外的形状在框边收口，每一圈都闭合 */
export function contour(sdf, x0, y0, w, h, step = 4) {
  const nx = Math.ceil(w / step) + 1, ny = Math.ceil(h / step) + 1, V = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = sdf(x0 + i * step, y0 + j * step);
    V[j * nx + i] = i && j && i < nx - 1 && j < ny - 1 ? v : Math.max(v, 1e-3);      // 最外一圈一律算在形状外面
  }
  // 每条格边一个编号：横边 2k、竖边 2k+1（k = 左上那个格点）。每段从一条边走到另一条，方向一致（形状在左手边），首尾相接就是一圈
  const next = new Map(), at = new Map();
  const cross = (id, ax, ay, va, bx, by, vb) => { if (!at.has(id)) { const t = va / (va - vb || 1e-9); at.set(id, [ax + (bx - ax) * t, ay + (by - ay) * t]); } return id; };
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const k = j * nx + i, a = V[k], b = V[k + 1], c = V[k + nx + 1], d = V[k + nx];
    const m = (a < 0 ? 1 : 0) | (b < 0 ? 2 : 0) | (c < 0 ? 4 : 0) | (d < 0 ? 8 : 0);
    if (!m || m === 15) continue;
    const x = x0 + i * step, y = y0 + j * step, X = x + step, Y = y + step;
    const T = () => cross(2 * k, x, y, a, X, y, b), B = () => cross(2 * (k + nx), x, Y, d, X, Y, c);
    const L = () => cross(2 * k + 1, x, y, a, x, Y, d), R = () => cross(2 * (k + 1) + 1, X, y, b, X, Y, c);
    const go = (p, q) => next.set(p, q), mid = a + b + c + d < 0;
    switch (m) {
      case 1: go(L(), T()); break; case 2: go(T(), R()); break; case 3: go(L(), R()); break;
      case 4: go(R(), B()); break; case 6: go(T(), B()); break; case 7: go(L(), B()); break;
      case 8: go(B(), L()); break; case 9: go(B(), T()); break; case 11: go(B(), R()); break;
      case 12: go(R(), L()); break; case 13: go(R(), T()); break; case 14: go(T(), L()); break;
      // 对角：中间也在形状里就连成一片，不在就是两个角
      case 5: if (mid) { go(L(), B()); go(R(), T()); } else { go(L(), T()); go(R(), B()); } break;
      case 10: if (mid) { go(T(), L()); go(B(), R()); } else { go(T(), R()); go(B(), L()); } break;
    }
  }
  const loops = [];
  while (next.size) {
    const start = next.keys().next().value, pts = [];
    for (let id = start; next.has(id);) { pts.push(at.get(id)); const n = next.get(id); next.delete(id); id = n; }
    if (pts.length > 2) loops.push(pts);
  }
  return loops;
}
// 折线过每两点的中点、以点为控制点连成光滑曲线：格子 4px 时和真轮廓差不到 0.1px
function trace(loops) {
  const p = new Path2D();
  for (const L of loops) {
    const n = L.length, mx = (i) => (L[i % n][0] + L[(i + 1) % n][0]) / 2, my = (i) => (L[i % n][1] + L[(i + 1) % n][1]) / 2;
    p.moveTo(mx(n - 1), my(n - 1));
    for (let i = 0; i < n; i++) p.quadraticCurveTo(L[i][0], L[i][1], mx(i), my(i));
    p.closePath();
  }
  return p;
}
function pill({ x, y, w, h, r }) {
  const p = new Path2D(), q = Math.min(r, w / 2, h / 2);
  p.moveTo(x + q, y); p.arcTo(x + w, y, x + w, y + h, q); p.arcTo(x + w, y + h, x, y + h, q); p.arcTo(x, y + h, x, y, q); p.arcTo(x, y, x + w, y, q); p.closePath();
  return p;
}

export class FrostMorph extends MorphGlass {
  build(L0, L1, dark) {
    const M = MEDIUM_FLAT[dark ? 'dark' : 'light'], sig = (this.ge.frost / Math.sqrt(6)).toFixed(2);
    this.tint = css(M.tint);
    this.bf = `blur(${sig}px)${M.filter ? ' ' + M.filter : ''}`;
    // 外沿那道细线（正片叠底等于盖一层半透的黑）；暗色不画，理由同 glass.js 的 darkBurnLine
    const hair = !dark && (L0.effects || []).find((e) => e.type === 'DROP_SHADOW' && e.blend !== 'NORMAL' && !e.x && !e.y);
    this.hair = hair ? { w: hair.spread, c: `rgba(0,0,0,${((1 - hair.color[0]) / .95 * hair.color[3]).toFixed(4)})` } : null;
  }
  attach(el) {
    this.el = el;
    el.style.backdropFilter = el.style.webkitBackdropFilter = 'none';
    const make = (tag, st) => { const n = document.createElement(tag); Object.assign(n.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', ...st }); el.append(n); return n; };
    this.blur = make('div', { backdropFilter: this.bf, webkitBackdropFilter: this.bf });
    this.cv = make('canvas', {});
    this.g = this.cv.getContext('2d');
    return this;
  }
  // 淡入淡出写在每一层自己身上：外层带了不透明度，里面的背景滤镜就采不到页面
  fade(a) { for (const n of [this.blur, this.cv]) if (n) n.style.opacity = a >= .9999 ? '' : a.toFixed(4); }
  /** parts：{ body: 菜单本体 { x, y, w, h, r }（没有就是 null）, plain: 整个形状就是本体, clip: [上, 下] 形状只到这两条水平线为止 } */
  frame(box, sdf, center, { body = null, plain = false, clip = null } = {}) {
    if (!this.cv) return;
    const b = this.blur.style, y0 = body && clip ? Math.max(body.y, clip[0]) : body?.y, y1 = body && clip ? Math.min(body.y + body.h, clip[1]) : body ? body.y + body.h : 0;
    b.display = body && body.w > 1 && y1 - y0 > 1 ? '' : 'none';
    if (body) { b.left = body.x - box[0] + 'px'; b.top = y0 - box[1] + 'px'; b.width = body.w + 'px'; b.height = Math.max(0, y1 - y0) + 'px'; b.borderRadius = body.r + 'px'; }
    // 形变途中按两倍画，停稳补到屏幕的倍率
    const d = Math.min(plain ? 3 : 2, window.devicePixelRatio || 1), W = Math.ceil(box[2] * d), H = Math.ceil(box[3] * d), g = this.g;
    if (this.cv.width !== W || this.cv.height !== H) { this.cv.width = W; this.cv.height = H; this.cv.style.width = W / d + 'px'; this.cv.style.height = H / d + 'px'; }
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    g.setTransform(d, 0, 0, d, -box[0] * d, -box[1] * d);
    const path = plain && body && !clip ? pill(body) : trace(contour(sdf, box[0], box[1], box[2], box[3]));
    if (this.hair) {
      g.strokeStyle = this.hair.c; g.lineWidth = this.hair.w * 2; g.stroke(path);
      g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000'; g.fill(path); g.globalCompositeOperation = 'source-over';
    }
    g.fillStyle = this.tint; g.fill(path);
  }
  // 收起后画布交还：一页挂着好几个菜单，手机上每张几兆；下次展开第一帧会重新给尺寸
  setDecorVisible(on) { super.setDecorVisible(on); if (!on && this.cv) this.cv.width = this.cv.height = 0; }
  destroy() { this.blur?.remove(); if (this.cv) { this.cv.width = this.cv.height = 0; this.cv.remove(); } this.blur = this.cv = this.g = null; for (const d of this.decor) d.el.remove(); this.decor = []; }
}
/** 液滴材质：能折射用折射的，不能就用磨砂的，接口一样 */
export const newMorph = (spec) => (LIQUID ? new MorphGlass(spec) : new FrostMorph(spec));
