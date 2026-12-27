// 一片扇面怎么变成一根立着的额度。不换图：扇面本来就是一段圆环，把圆心推到无穷远，上宽下窄的梯形就成了直的，两头是同一条公式。
// 角度同 fan.js：左边水平线 0，正上方 π/2，右边 π。纯函数，单测在 leaf.test.js
import { TOOTH } from './fan.js';
const f = (/** @type {number} */ n) => +n.toFixed(2), mix = (a, b, t) => a + (b - a) * t;
/** p 走到 a 与 b 之间时从 0 到 1，两头都缓 */
export const win = (p, a, b) => { const t = Math.min(1, Math.max(0, (p - a) / (b - a))); return t * t * (3 - 2 * t); };
/** 还剩几成写成百分之几。照用掉的那个数去减：别处写「已用 15%」，这里就得是 85%；没用光的不写 0 */
export const leftPct = (/** @type {number} */ v) => { const used = 1 - Math.min(1, Math.max(0, v)); return 100 - (used > .995 && used < 1 ? 99 : Math.round(used * 100)); };
const P = (c, r, a, s) => [c[0] - r * Math.cos(a) + s * Math.sin(a), c[1] - r * Math.sin(a) - s * Math.cos(a)];
const at = (p) => `${f(p[0])} ${f(p[1])}`;

/** 圆环上的一块：角 a 到 b，内半径 r1，左上角在 l、右上角在 r；g 左右各让多少；o、i 是 [左, 右] 的外角与内角收多圆；窄过 tip 就不画 */
function piece(c, a, b, r1, l, r, g, o, i, tip = .6) {
  const w = b - a, G = g[0] + g[1], s = Math.max(r1, w > 1e-9 ? (G + tip) / w : Infinity), len = Math.min(l, r) - s; if (!(len > .3)) return '';
  const wo = (r * w - G) * .46, wi = (s * w - G) * .48, O = o.map((v) => Math.max(0, Math.min(v, wo, len * .48))), I = i.map((v) => Math.max(0, Math.min(v, wi, len * .48)));
  const L = P(c, l, a, g[0]), R = P(c, r, b, -g[1]), d = Math.hypot(R[0] - L[0], R[1] - L[1]) || 1, ux = (R[0] - L[0]) / d, uy = (R[1] - L[1]) / d;
  return `M${at(P(c, s + I[0], a, g[0]))}L${at(P(c, l - O[0], a, g[0]))}Q${at(L)} ${at([L[0] + ux * O[0], L[1] + uy * O[0]])}L${at([R[0] - ux * O[1], R[1] - uy * O[1]])}Q${at(R)} ${at(P(c, r - O[1], b, -g[1]))}L${at(P(c, s + I[1], b, -g[1]))}`
    + `Q${at(P(c, s, b, -g[1]))} ${at(P(c, s, b - (g[1] + I[1]) / s, 0))}A${f(s)} ${f(s)} 0 0 0 ${at(P(c, s, a + (g[0] + I[0]) / s, 0))}Q${at(P(c, s, a, g[0]))} ${at(P(c, s + I[0], a, g[0]))}Z`;
}

/**
 * 一片此刻的样子。x、y 底边正中；q 朝向；w 底边连缝一共多宽；h 多长；k 是 1 / 圆心离底边多远（0 就是直的）；fan 是还有几成像扇面：
 * 斜切的落差在扇面上按半径的几成算、墨的上沿也跟着斜，立直以后是定值 cut；ga、gb 左右的缝，gi 里面几小片之间的缝；o、i 外角与内角收多圆
 * @typedef {{ x: number, y: number, q: number, w: number, h: number, k: number, fan: number, cut: number, ga: number, gb: number, gi: number, o: number, i: number }} Leaf
 */
/** 从 A 走到 B 的 t 成；turn 是转了几成，可以和别的不同步 @param {Leaf} A @param {Leaf} B @returns {Leaf} */
export function between(A, B, t, turn = t) { const o = {}; for (const k in A) o[k] = mix(A[k], B[k], k === 'q' ? turn : t); return /** @type {Leaf} */ (o); }
const FAR = 4e-5;   // 直的也当成一个很大的圆，不另写一套
const ring = (S) => { const r = 1 / Math.max(FAR, S.k); return { r, c: [S.x + r * Math.cos(S.q), S.y + r * Math.sin(S.q)], a: S.w / r }; };
/** 这一片由 m 小片拼成，填到 v 成（按面积）；要整片给 1 @param {Leaf} S */
export function draw(S, m, v) {
  const { r, c, a: ang } = ring(S), r2 = r + S.h, top = Math.sqrt(r * r + v * (r2 * r2 - r * r)), up = top - r;
  const fall = mix(S.cut * Math.min(1, up / (S.cut * 2.5 + .01)), (1 - TOOTH) * top, S.fan), o = S.o * S.fan, i = S.i * S.fan; let d = '';
  for (let j = 0; j < m; j++) {
    const a = S.q - ang / 2 + (ang * j) / m, b = a + ang / m, first = !j, last = j === m - 1;
    // 扇面上每小片各有一刀斜切，立直以后整根只有一刀
    d += piece(c, a, b, r, top - mix((fall * j) / m, 0, S.fan), top - mix((fall * (j + 1)) / m, fall, S.fan), [first ? S.ga : S.gi, last ? S.gb : S.gi], [first ? S.o : o, last ? S.o : o], [first ? S.i : i, last ? S.i : i]);
  }
  return d;
}
/** 扇柄：贴在底边外面、隔 gap 的一截，长 len；z 从 1 到 0 收进扇面里 @param {Leaf} S */
export function rib(S, m, len, gap, z) {
  if (z < .01) return '';
  const { r, c, a: ang } = ring(S), hi = r - gap, lo = Math.max(.5, hi - len * z), i = [S.i * .8, S.i * .8]; let d = '';
  for (let j = 0; j < m; j++) { const a = S.q - ang / 2 + (ang * j) / m; d += piece(c, a, a + ang / m, lo, hi, hi, [j ? S.gi : S.ga, j < m - 1 ? S.gi : S.gb], i, i, 1.1); }
  return d;
}
/** 扇子上的一片，数从 Fan 的 bay() 来：s 是 0 左片、1 右片；y 是扇轴此刻多高 @returns {Leaf} */
export function onFan(b, s, y) {
  const a0 = s ? b.mid : b.from, a1 = s ? b.till : b.mid, q = (a0 + a1) / 2, r = b.rA + b.g / 2, cx = b.cx - b.out * Math.cos(b.mid), cy = y - b.out * Math.sin(b.mid);
  return { x: cx - r * Math.cos(q), y: cy - r * Math.sin(q), q, w: r * (a1 - a0), h: b.R - r, k: 1 / r, fan: 1, cut: 0, ga: (s ? b.g : b.G) / 2, gb: (s ? b.G : b.g) / 2, gi: b.g / 2, o: b.u * 4, i: b.u * 2.4 };
}
