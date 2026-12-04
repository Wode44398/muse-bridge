// 月桥线稿的几何（与 scripts/brand/mark.cjs 同一套比例）：拱是上半圆（左脚 180° 经顶点到右脚 360°），水线比拱长，
// 倒影是下半圆、两端离开水面 11°。首启、连上、登录页上的小月桥都由这里现算路径，尺寸只跟半径 R 走。
const f2 = (n) => +n.toFixed(2);
function pt(cx, cy, r, deg) { const a = (deg * Math.PI) / 180; return [f2(cx + r * Math.cos(a)), f2(cy + r * Math.sin(a))]; }

/** 一段弧（SVG 角度：0° 在右、顺时针为正） */
export function arcD(cx, cy, r, a0, a1) {
  const [x0, y0] = pt(cx, cy, r, a0), [x1, y1] = pt(cx, cy, r, a1);
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${x0} ${y0}A${f2(r)} ${f2(r)} 0 ${large} ${a1 > a0 ? 1 : 0} ${x1} ${y1}`;
}

/** 五段拱石，每段 36°；gap=0 时首尾相接，一支笔顺着画下来读成一整笔 */
export function archSegs(cx, cy, r, gap = 0) {
  const out = [];
  for (let i = 0; i < 5; i++) {
    const a0 = 180 + i * 36 + (i ? gap / 2 : 0), a1 = 180 + (i + 1) * 36 - (i < 4 ? gap / 2 : 0);
    out.push(arcD(cx, cy, r, a0, a1));
  }
  return out;
}

/** 倒影分左右两半，从两只桥脚往底部画、在最低处合上 */
export function reflHalves(cx, cy, r, gapDeg = 11) {
  return [arcD(cx, cy, r, 180 - gapDeg, 90), arcD(cx, cy, r, gapDeg, 90)];
}

/** 手机上那枚小月桥（112×88 画布） */
export const SMALL = { w: 112, h: 88, cx: 56, wy: 52, R: 28, half: 52 };
