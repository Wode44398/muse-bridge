// 选取工具画出来的蒙版（方案 §13.3）：笔画存在原图像素坐标里，发送时画成和原图同像素尺寸的黑白 PNG
// （白 = 要改的地方、黑 = 不动；后端 jobs.checkInputs 只收 PNG、上游要和「改这张图」同尺寸）。
// 一笔 = { mode: 'brush' | 'lasso', pts: [[x, y]…], w }：涂抹是一条圆头的粗线，画圈是一块闭合的面。

/** 笔刷四档：占原图短边的比例（1080 宽的图上约 24 / 68 / 120 / 180 像素） */
export const BRUSH_LEVELS = [0.022, 0.063, 0.111, 0.167];

/** 某一档笔刷在这张图上的像素粗细 */
export function brushPx(level, w, h) {
  const k = BRUSH_LEVELS[Math.max(0, Math.min(BRUSH_LEVELS.length - 1, level | 0))];
  return Math.max(2, Math.round(k * Math.min(w || 0, h || 0)));
}

/** 离上一个点太近的点不要（一笔几百个点，蒙版和撤销栈都不需要那么密） */
export function simplify(pts, minDist = 1.5) {
  const out = [];
  for (const p of pts || []) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= minDist) out.push([p[0], p[1]]);
  }
  // 终点总留着（笔画收在手指抬起的地方）
  const last = pts?.[pts.length - 1], q = out[out.length - 1];
  if (last && q && (q[0] !== last[0] || q[1] !== last[1])) out.push([last[0], last[1]]);
  return out;
}

/** 折线 → SVG path（单点也画得出一个圆点：起点终点重合的线段配圆头） */
export function pathD(pts, close = false) {
  if (!pts?.length) return '';
  const list = pts.length === 1 ? [pts[0], pts[0]] : pts;
  return 'M' + list.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L') + (close ? ' Z' : '');
}

/** 画圈至少要三个点才围得成一块；涂抹一个点也算（点一下 = 一个圆点） */
export const strokeOk = (s) => !!s && Array.isArray(s.pts) && (s.mode === 'lasso' ? s.pts.length >= 3 : s.pts.length >= 1);

/** 所有笔画占的范围（含笔刷半径）；没有回 null */
export function strokeBox(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes || []) {
    if (!strokeOk(s)) continue;
    const r = s.mode === 'brush' ? (s.w || 0) / 2 : 0;
    for (const [x, y] of s.pts) { x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r); x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r); }
  }
  return x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/**
 * 把笔画画进一个 2D 上下文（ctx 的坐标就是原图像素坐标；调用方先 scale 好）。
 * bg：先铺满的底色（蒙版 PNG 用黑；墨的选区层传 null 留透明）；fg：笔画的颜色。
 */
export function paintStrokes(ctx, strokes, w, h, { bg = '#000', fg = '#fff' } = {}) {
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); }
  ctx.fillStyle = fg; ctx.strokeStyle = fg;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of strokes || []) {
    if (!strokeOk(s)) continue;
    ctx.beginPath();
    const pts = s.pts.length === 1 ? [s.pts[0], s.pts[0]] : s.pts;
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (s.mode === 'lasso') { ctx.closePath(); ctx.fill(); }
    else { ctx.lineWidth = Math.max(1, s.w || 1); ctx.stroke(); }
  }
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return c;
}
// 用完立刻放掉位图：原图像素尺寸的画布（4K 是 64MB）别等垃圾回收
const drop = (c) => { try { c.width = 0; c.height = 0; } catch {} };

/** 蒙版 PNG：和原图同像素尺寸，白 = 改、黑 = 不动 */
export async function maskBlob(strokes, w, h) {
  const W = Math.max(1, Math.round(w)), H = Math.max(1, Math.round(h));
  const c = makeCanvas(W, H);
  try {
    // 不开抗锯齿的话边上全是硬台阶；开着时边缘是灰的，上游按「非黑即改」处理，比硬边好
    paintStrokes(c.getContext('2d'), strokes, W, H);
    if (c.convertToBlob) return await c.convertToBlob({ type: 'image/png' });
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/png'));
  } finally { drop(c); }
}

/** 墨只在选区里晕：笔画画成一块透明底的白色区域（W×H 是墨那块画布的像素尺寸），边缘稍微化开 */
export function regionCanvas(strokes, nat, W, H, feather = 0) {
  const c = document.createElement('canvas'); c.width = Math.max(1, W); c.height = Math.max(1, H);
  const x = c.getContext('2d');
  if (feather > 0) x.filter = `blur(${feather}px)`;
  x.setTransform(W / nat.w, 0, 0, H / nat.h, 0, 0);
  paintStrokes(x, strokes, nat.w, nat.h, { bg: null, fg: '#fff' });
  return c;
}

/** 输入栏「蒙版」标签上的缩略：选区本身的形状（viewBox 是原图坐标，裁到笔画范围外扩一圈） */
export function maskThumb(strokes, w, h) {
  const b = strokeBox(strokes);
  if (!b) return '';
  const pad = Math.max(b.w, b.h) * 0.12 + 4;
  const vb = [b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2].map((n) => n.toFixed(1)).join(' ');
  const body = (strokes || []).filter(strokeOk).map((s) => (s.mode === 'lasso'
    ? `<path d="${pathD(s.pts, true)}" fill="currentColor"/>`
    : `<path d="${pathD(s.pts)}" fill="none" stroke="currentColor" stroke-width="${Math.max(1, s.w || 1)}" stroke-linecap="round" stroke-linejoin="round"/>`)).join('');
  return `<svg viewBox="${vb}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${body}</svg>`;
}

/** 笔画从一张图的坐标搬到另一张图（同一版换了尺寸记录时用，比如宽高后来才补上） */
export function scaleStrokes(strokes, from, to) {
  if (!from?.w || !from?.h || !to?.w || !to?.h) return strokes || [];
  const kx = to.w / from.w, ky = to.h / from.h, kw = Math.sqrt(kx * ky);
  return (strokes || []).map((s) => ({ ...s, w: (s.w || 0) * kw, pts: s.pts.map(([x, y]) => [x * kx, y * ky]) }));
}
