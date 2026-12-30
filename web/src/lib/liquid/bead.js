// 按下透镜的画布版（内核没有 backdrop-filter: url() 时：iPhone / Safari / Firefox）。
// 透镜底下是什么由控件自己报：开关的轨道、滑块的轨道与填充、分段的底，都是几块纯色圆角矩形。这样折射就不用采页面，
// 逐像素直接算：这个像素被折到哪一点，那一点落在哪块颜色上。折射剖面（glassField）、明暗与高光的层都和滤镜版同一份 kit 数据。
// 没报底下是什么的（压在字和图标上的指示器）只画玻璃自己的厚度与高光，底下的内容原样透过来。
//
// 页面底色不知道，所以每个像素算成「K + G × 页面」：K 是这块玻璃自己给出的颜色，G 是页面还能透过来多少，写成普通的半透明像素就是
// 不透明度 1 − G、颜色 K / (1 − G)。加亮（LINEAR_DODGE）落在自己画的颜色上是准的，落在裸露的页面上用半透的白代替。
import { glassField } from './glass.js';
import { clamp } from './core.js';

// 逐像素要算几万次：只有四个角用得上开方（Math.hypot 慢得多），离边远的不用算指数
const sdRR = (px, py, hw, hh, r) => { const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r; return (qx > 0 && qy > 0 ? Math.sqrt(qx * qx + qy * qy) : qx > qy ? qx : qy) - r; };
// 高斯模糊过的直边：离边 d（外正内负）处剩多少。logistic 近似正态分布函数，差不到 1%
const edge = (d, sigma) => { const z = d / sigma; return z > 5 ? 0 : z < -5 ? 1 : 1 / (1 + Math.exp(1.702 * z)); };
const radius = (q) => Math.min(q.r, q.w / 2, q.h / 2);

/** 一颗透镜里不随手势变的部分：每个像素折到哪（off）、乘多少（mul）、加多少（add）、边缘盖住多少（cov）。
 *  layers：[Glass Effect, Specular Light]，坐标相对透镜帧；D：每 CSS 像素几个画布像素 */
export function beadField([GE, SP], dark, D) {
  const W = Math.max(1, Math.round(GE.w * D)), H = Math.max(1, Math.round(GE.h * D)), N = W * H;
  const off = new Float32Array(2 * N), mul = new Float32Array(N).fill(1), add = new Float32Array(N), cov = new Float32Array(N);
  const ge = GE.effects.find((e) => e.type === 'GLASS'), b0 = dark ? .11 : .95;
  glassField({ x0: GE.x, y0: GE.y, W, H, D }, { x: GE.x, y: GE.y, w: GE.w, h: GE.h, r: GE.r }, ge, off, null, null, false);
  const burn = (c) => 1 - clamp((b0 + c - 1) / b0, 0, 1);      // 正片叠底的等效：压暗多少（b₀ 同 glass.js）
  // 内阴影 = 形状外扩 −spread、平移之后的那个「洞」外面，按 σ 化开
  const inner = [GE, SP].map((q) => ({
    x: q.x + q.w / 2, y: q.y + q.h / 2, hw: q.w / 2, hh: q.h / 2, r: radius(q),
    fx: q.effects.filter((e) => e.type === 'INNER_SHADOW').map((e) => ({ dx: e.x, dy: e.y, g: -(e.spread || 0), sigma: Math.max(.05, e.radius / Math.sqrt(6)), burn: e.blend === 'LINEAR_BURN' ? burn(e.color[0]) * e.color[3] : 0, dodge: e.blend === 'LINEAR_DODGE' ? e.color[0] * e.color[3] : 0 })),
    // 暗色不画正片叠底的细描边，理由同 glass.js 的 darkBurnLine
    line: (q.strokes || []).filter((s) => s.blend === 'LINEAR_BURN' && !dark).map((s) => [q.strokeWeight, burn(s.color[0]) * s.opacity]),
  }));
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const o = j * W + i, x = GE.x + (i + .5) / D, y = GE.y + (j + .5) / D;
    let m = 1, a = 0;
    for (const [k, L] of inner.entries()) {
      const px = x - L.x, py = y - L.y, d = sdRR(px, py, L.hw, L.hh, L.r), c = clamp(.5 - d * D, 0, 1);
      if (!k) cov[o] = c;
      if (!c) continue;
      for (const e of L.fx) {
        const s = c * (1 - edge(sdRR(px - e.dx, py - e.dy, L.hw + e.g, L.hh + e.g, L.r + e.g), e.sigma));
        if (e.burn) m *= 1 - s * e.burn; else a += s * e.dodge;
      }
      for (const [w, v] of L.line) m *= 1 - v * (c - clamp(.5 - (d + w) * D, 0, 1));
    }
    mul[o] = m; add[o] = a;
  }
  const fill = (GE.fills || []).find((f) => f.blend === 'NORMAL');
  return { W, H, D, x: GE.x, y: GE.y, w: GE.w, h: GE.h, off, mul, add, cov, wash: fill ? fill.opacity * fill.color[0] : 0 };
}

/** 画一帧，写进 out（RGBA 字节，不预乘）。
 *  q：按下进度；frame：[透镜帧宽, 高]；at：[中心 x, y, 缩放 x, y]（宿主坐标）；sigma：过渡磨砂（透镜自己的像素）；
 *  shapes：底下那几块，从底到顶 { x, y, w, h, r, c: [r, g, b, a]（0–1）}；ring：透镜外圈那道模糊的暗环 { x, y, w, h, r, sigma, a } */
export function beadPaint(F, { q, frame, at, sigma, shapes = [], ring = null }, out) {
  const { W, H, D } = F, [cx, cy, sx, sy] = at, w = F.wash * q, blur = sigma * (sx + sy) / 2;
  const S = shapes.map((s) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2, hw: s.w / 2, hh: s.h / 2, r: radius(s), c: s.c }));
  const line = ring && S.length ? { x: ring.x + ring.w / 2, y: ring.y + ring.h / 2, hw: ring.w / 2, hh: ring.h / 2, r: radius(ring), a: ring.a * q / (ring.sigma * 2.5066), v: 2 * ring.sigma * ring.sigma } : null;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const o = j * W + i, p = o * 4;
    if (!F.cov[o]) { out[p + 3] = 0; continue; }
    // 折到透镜里的哪一点，再换到宿主坐标
    const lx = F.x + (i + .5) / D + F.off[2 * o] * q, ly = F.y + (j + .5) / D + F.off[2 * o + 1] * q;
    const hx = cx + (lx - frame[0] / 2) * sx, hy = cy + (ly - frame[1] / 2) * sy;
    let r = 0, g = 0, b = 0, a = 0;
    for (const s of S) {
      const k = s.c[3] * edge(sdRR(hx - s.x, hy - s.y, s.hw, s.hh, s.r), blur);
      if (k < .002) continue;
      r += (s.c[0] - r) * k; g += (s.c[1] - g) * k; b += (s.c[2] - b) * k; a += (1 - a) * k;
    }
    // 上面三行算的是「颜色已经按盖住多少乘过」的预乘值：r 从 0 往颜色走，走的比例就是盖住的比例
    if (line && a > 0) { const d = sdRR(lx - line.x, ly - line.y, line.hw, line.hh, line.r) + .5, k = 1 - line.a * Math.exp(-d * d / line.v); r *= k; g *= k; b *= k; }
    const m = 1 - q * (1 - F.mul[o]), up = F.add[o] * q;
    r = Math.min(1, (r * (1 - w) + w) * m + up); g = Math.min(1, (g * (1 - w) + w) * m + up); b = Math.min(1, (b * (1 - w) + w) * m + up);
    const A = Math.max(1 - (1 - a) * (1 - w) * m, r, g, b);
    if (A < .002) { out[p + 3] = 0; continue; }
    out[p] = r / A * 255; out[p + 1] = g / A * 255; out[p + 2] = b / A * 255; out[p + 3] = A * F.cov[o] * 255;
  }
}

// 同尺寸、同明暗的透镜共用一份（设置页几十个开关）
const fields = new Map();
export function beadFieldFor(layers, dark, D) {
  const k = [layers[0].w, layers[0].h, layers[0].effects.length, layers[0].effects[1]?.radius, dark, D].join();
  if (!fields.has(k)) { if (fields.size > 24) fields.delete(fields.keys().next().value); fields.set(k, beadField(layers, dark, D)); }
  return fields.get(k);
}
/** 大的指示器按两倍画：逐像素算的量跟面积走，两倍时边缘已经看不出台阶 */
export const beadScale = (w, h) => Math.min(w * h > 4000 ? 2 : 3, window.devicePixelRatio || 1);

export class Bead {
  constructor(parent, before, layers, dark) {
    const F = (this.F = beadFieldFor(layers, dark, beadScale(layers[0].w, layers[0].h)));
    this.cv = document.createElement('canvas');
    this.cv.width = F.W; this.cv.height = F.H;
    Object.assign(this.cv.style, { position: 'absolute', left: F.x + 'px', top: F.y + 'px', width: F.w + 'px', height: F.h + 'px', pointerEvents: 'none' });
    this.g = this.cv.getContext('2d', { willReadFrequently: true });
    this.img = this.g.createImageData(F.W, F.H);
    parent.insertBefore(this.cv, before);
  }
  paint(o) { beadPaint(this.F, o, this.img.data); this.g.putImageData(this.img, 0, 0); }
  show(on) { this.cv.style.display = on ? '' : 'none'; }
  destroy() { this.cv.remove(); }
}

/** 底下那块元素（w × h）在透镜盖住的地方挖个洞，那里改由画布画折过的样子。cx, cy：透镜中心（元素自己的坐标）；hw, hh：半宽高；r：圆角 [x, y] */
export function punch(el, w, h, cx, cy, hw, hh, [rx, ry]) {
  const n = (v) => v.toFixed(2), l = cx - hw, t = cy - hh, R = cx + hw, B = cy + hh, a = `A${n(rx)} ${n(ry)} 0 0 1 `;
  el.style.clipPath = `path(evenodd, "M-12 -12H${n(w + 12)}V${n(h + 12)}H-12ZM${n(l + rx)} ${n(t)}H${n(R - rx)}${a}${n(R)} ${n(t + ry)}V${n(B - ry)}${a}${n(R - rx)} ${n(B)}H${n(l + rx)}${a}${n(l)} ${n(B - ry)}V${n(t + ry)}${a}${n(l + rx)} ${n(t)}Z")`;
}
