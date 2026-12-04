// 鼠标在吉祥物附近的感知（纯函数）。只认鼠标：触屏只有点、按住、长按、拎甩。
// 不跟着指针转头（2026-12-03 维护者定），这里只判「蹭、绕圈、侧面划过」这几种手势。

/** 最近 win 毫秒里左右换了几次方向（来回蹭）。samples: [{ x, t }]，minStep 以下的抖动不算。 */
export function reversals(samples, now, win = 900, minStep = 3) {
  let n = 0, last = 0;
  for (let i = 1; i < samples.length; i++) {
    if (now - samples[i].t > win) continue;
    const d = samples[i].x - samples[i - 1].x;
    if (Math.abs(d) < minStep) continue;
    const dir = Math.sign(d);
    if (last && dir !== last) n++;
    last = dir;
  }
  return n;
}

/** 绕圈累计：st = { a, t, sum }（a 上次的角度、t 上次的时间）。隔太久就从零算；返回新的 st。 */
export function circleStep(st, ang, now, gap = 220) {
  if (st && st.a != null && now - st.t < gap) {
    let d = ang - st.a;
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return { a: ang, t: now, sum: st.sum + d };
  }
  return { a: ang, t: now, sum: 0 };
}

/** 指针从 a 到 b 是不是从他身边（cx, cy）高速横穿过去：返回方向（1 往右、-1 往左），不是就 0。 */
export function crossedFast(a, b, cx, cy, reach, minV = 1300) {
  if (!a || !b) return 0;
  const dt = Math.max(1, b.t - a.t);
  const vx = ((b.x - a.x) / dt) * 1000;
  const crossed = (a.x - cx) * (b.x - cx) < 0 && Math.abs(b.y - cy) < reach;
  return crossed && Math.abs(vx) > minV ? Math.sign(vx) : 0;
}
