// 用量曲线：坐在水面线上的墨。高度和右边那座拱是同一把尺（amp px ＝ 1.0），由调用方把量除好。
// 三种「没有起伏」画得不一样：停着是 0，水面照常、没有墨；没有记录是 null，连水面都断成点线；还没读到（比 edge 更近）是空白，墨在那一刻切断。
// 序列 { d, w, m } 是同一段历史的三种粗细：24 小时每 5 分钟一格、7 天每小时一格、30 天每 4 小时一格；v 平均，p 峰值，step 一格几小时，最后一格是此刻。
const cl = (v) => Math.min(1, Math.max(0, v)), f = (n) => +n.toFixed(1);
export const DAY = 24, WEEK = 168, MONTH = 720;
function at(a, h) {
  const n = a.v.length - 1, x = n - h / a.step; if (x < -0.001) return null;
  const i = Math.min(n, Math.max(0, Math.floor(x + 1e-6))), j = Math.min(n, i + 1), t = Math.max(0, x - i);
  if (a.v[i] === null || a.v[j] === null) { const k = t < .5 ? i : j; return a.v[k] === null ? null : { v: a.v[k], p: a.p[k] }; }
  return { v: a.v[i] + (a.v[j] - a.v[i]) * t, p: a.p[i] + (a.p[j] - a.p[i]) * t };
}
const mix = (a, b, k) => (!a || !b ? (k < .5 ? a : b) : { v: a.v + (b.v - a.v) * k, p: a.p + (b.p - a.p) * k });
// 换档是真的缩放：看多长时间（span 小时）连续变化，细的一份渐渐换成粗的一份。返回 [细换中, 中换粗]，都是 0 到 1
export const coarse = (span) => [cl((span - DAY) / (WEEK - DAY)), cl((span - WEEK) / (MONTH - WEEK))];
export function blend(H, h, [a, b]) {
  if (h > WEEK + .0001 || b > .999) return at(H.m, h);
  const x = h > DAY + .0001 || a > .999 ? at(H.w, h) : a < .001 ? at(H.d, h) : mix(at(H.d, h), at(H.w, h), a);
  return b < .001 ? x : mix(x, at(H.m, h), b);
}
export function tide({ x0, x1, y, amp, span, edge = 0, cursor = null, val, from = x0 }) {
  const X = (h) => x1 - (h / span) * (x1 - x0), pts = [], [a, b] = coarse(span); const add = (h) => { const p = val(h); pts.push([X(h), p && Math.min(1.12, p.v) * amp, p && Math.min(1.12, p.p) * amp, h]); };
  // 顶点钉在采样的时刻上，不按屏幕列重采：换档缩放时起伏跟着时间走，不会一帧一个样地抖。细的一份已经换掉时，它的顶点都落在直线上，不必再画
  const from1 = Math.min(span, ((x1 - from) / Math.max(1, x1 - x0)) * span + .3), put = (h) => { if (h < from1 - 1e-6 && h > edge + 1e-6) add(h); }, k = b > .999 ? 4 : 1;
  add(from1); for (let h = Math.ceil(from1 / 4) * 4; h > WEEK; h -= 4) put(h); for (let h = Math.min(WEEK, Math.ceil(from1 / k) * k); h > DAY; h -= k) put(h);
  if (a > .999) for (let h = DAY; h > 0; h -= k) put(h); else for (let i = 288; i > 0; i--) put(i / 12); add(edge);
  const area = (j, stop) => {
    let d = '', on = false, last = 0;
    for (const p of pts) { if (p[3] < stop - 1e-6) break; if (p[j] === null) { if (on) { d += `L${f(last)} ${y}Z`; on = false; } continue; } d += on ? `L${f(p[0])} ${f(y - p[j])}` : `M${f(p[0])} ${y}L${f(p[0])} ${f(y - p[j])}`; on = true; last = p[0]; }
    return on ? d + `L${f(last)} ${y}Z` : d;
  };
  if (cursor !== null) { let i = pts.findIndex((p) => p[3] < cursor); if (i < 0) i = pts.length; const p = val(cursor); pts.splice(i, 0, [X(cursor), p && Math.min(1.12, p.v) * amp, p && Math.min(1.12, p.p) * amp, cursor]); }
  const gaps = []; let g = null; for (const p of pts) { if (p[1] === null) { g ??= [p[0], p[0]]; g[1] = p[0]; } else if (g) { gaps.push([g[0], p[0]]); g = null; } } if (g) gaps.push(g);
  return { X, all: area(1, edge), peak: area(2, edge), ink: cursor === null ? null : area(1, cursor), gaps };
}
