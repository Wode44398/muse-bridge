// 分页扇的几何。纯函数，单测在 fan.test.js。
// 骨架是一把折扇：一片片扇骨，一道弧分开扇面和扇柄，每片顶上一刀斜切，左角比右角高，一片压一片成了错台。
// 笔法和石券一样：缝细、等宽；角略收一点；扇柄收到底是圆头，不收成针尖。
// 角度从左边水平线 0 起，正上方 π/2，右边 π，和 geom.js 同一套；长度都按半径的几成给。
const PI = Math.PI, f = (n) => +n.toFixed(2);
/** 斜切的右角在几成高；扇面与扇柄在几成处分开；轴心留空几成；张多大（弧度） */
export const TOOTH = .972, ARC = .33, HOLE = .18, SWEEP = (144 * PI) / 180;
// 沿角 a 走 r，再横着让出 s（往角度增大的那边为正）：等宽的缝就是两边各让半条
const P = (cx, cy, r, a, s = 0) => [cx - r * Math.cos(a) + s * Math.sin(a), cy - r * Math.sin(a) - s * Math.cos(a)];
const at = (p) => `${f(p[0])} ${f(p[1])}`;

/**
 * 一片的路径：从角 a 到 b、半径 r1 到 r2。g 是缝宽，[左, 右]；o、i 是外角、内角收多圆，放不下时自己变小；
 * tip 最窄收到多宽为止，再窄的地方不画；cut 顶上斜切（扇面），不给就是圆弧（扇柄）
 */
export function blade(cx, cy, a, b, r1, r2, g, { o = 0, i = 0, tip = .6, cut = false } = {}) {
  const w = b - a; if (w < 1e-4) return '';
  const ha = g[0] / 2, hb = g[1] / 2, G = ha + hb, s = Math.max(r1, (G + tip) / w), e = cut ? r2 * TOOTH : r2, len = e - s; if (len < .3) return '';
  const O = Math.max(0, Math.min(o, (r2 * w - G) * .46, len * .48)), I = Math.max(0, Math.min(i, (s * w - G) * .48, len * .48));
  const L = P(cx, cy, r2, a, ha), R = P(cx, cy, e, b, -hb), d = Math.hypot(R[0] - L[0], R[1] - L[1]) || 1, ux = ((R[0] - L[0]) / d) * O, uy = ((R[1] - L[1]) / d) * O;
  const top = cut ? `${at([L[0] + ux, L[1] + uy])}L${at([R[0] - ux, R[1] - uy])}` : `${at(P(cx, cy, r2, a + (ha + O) / r2))}A${f(r2)} ${f(r2)} 0 0 1 ${at(P(cx, cy, r2, b - (hb + O) / r2))}`;
  return `M${at(P(cx, cy, s + I, a, ha))}L${at(P(cx, cy, r2 - O, a, ha))}Q${at(L)} ${top}Q${at(R)} ${at(P(cx, cy, e - O, b, -hb))}L${at(P(cx, cy, s + I, b, -hb))}`
    + `Q${at(P(cx, cy, s, b, -hb))} ${at(P(cx, cy, s, b - (hb + I) / s))}A${f(s)} ${f(s)} 0 0 0 ${at(P(cx, cy, s, a + (ha + I) / s))}Q${at(P(cx, cy, s, a, ha))} ${at(P(cx, cy, s + I, a, ha))}Z`;
}

/**
 * n 片等宽的扇骨展开 o 成时各在哪，回 [{ a, b }]。收拢时一片压一片，露出来的只有没被下一片盖住的那一条，不是把每片压窄，
 * 所以 o = 0 时剩最后一片那么宽的一柄。整把扇以正上方为中心
 */
export function spread(n, sweep, o) {
  const w = sweep / n, k = w * Math.max(0, o), off = PI / 2 - (k * (n - 1) + w) / 2;
  return Array.from({ length: n }, (_, i) => ({ a: off + i * k, b: off + i * k + (i < n - 1 ? Math.min(w, k) : w) }));
}
/** 填到几成要画到多远。按面积算，黑的占扇面几成就是几成；只按半径走的话，三成看着只有两成 */
export const fill = (v, r1, r2) => Math.sqrt(r1 * r1 + v * (r2 * r2 - r1 * r1));
/** 半径 1 的扇子半边多宽：最外两片的下角 */
export const REACH = Math.sin(SWEEP / 2);
