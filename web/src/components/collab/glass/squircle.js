// Figma 平滑圆角（corner smoothing）→ SVG 路径。几何照正式版玻璃渲染器的 cornerParams / squirclePolygon
//（web/src/visuals/modules/figma-glass/renderer.js L57-117，figma-squircle 的算法），只是输出成 CSS clip-path 用的 path()。
// 平滑度截断与渲染器一致：smoothing ≤ min(w,h)/2 / r − 1（短边放不下时自动变小，药丸形就是 0）。
function cornerParams(r, smoothing, budget) {
  if (r <= 0) return null;
  r = Math.min(r, budget);
  const s = Math.max(0, Math.min(smoothing, budget / r - 1));
  const p = Math.min((1 + s) * r, budget);
  const rad = (d) => (d * Math.PI) / 180;
  const arcMeasure = 90 * (1 - s);
  const arc = Math.sin(rad(arcMeasure / 2)) * r * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const p34 = r * Math.tan(rad(alpha / 2));
  const beta = 45 * s;
  const c = p34 * Math.cos(rad(beta));
  const d = c * Math.tan(rad(beta));
  const b = (p - arc - c - d) / 3;
  const a = 2 * b;
  return { R: r, p, a, b, c, d, arc };
}

/** 一个角沿边占多长（从角点到曲线并回直边的那一点；平滑度为 0 时就是圆角半径）。边光按它把一圈分成四条边、四个角（rim.js） */
export function cornerExtent(w, h, r, smoothing) {
  const cp = cornerParams(r, smoothing, Math.min(w, h) / 2);
  return cp ? cp.p : 0;
}

const f = (v) => +v.toFixed(2);
/** 四个角各自的那一段曲线（相对命令，接在各自的起点后面）与 p（一个角沿边占多长）；没有圆角时返回 null。
 *  顺时针：tr 从 (x+w−p, y) 到 (x+w, y+p)，br 从 (x+w, y+h−p) 到 (x+w−p, y+h)，bl 从 (x+p, y+h) 到 (x, y+h−p)，tl 从 (x, y+p) 到 (x+p, y) */
export function squircleCorners(w, h, r, smoothing) {
  const cp = cornerParams(r, smoothing, Math.min(w, h) / 2);
  if (!cp) return null;
  const { R, p, a, b, c, d, arc } = cp;
  const A = (dx, dy) => `a${f(R)} ${f(R)} 0 0 1 ${f(dx)} ${f(dy)}`;
  return {
    p,
    tr: `c${f(a)} 0 ${f(a + b)} 0 ${f(a + b + c)} ${f(d)}` + A(arc, arc) + `c${f(d)} ${f(c)} ${f(d)} ${f(b + c)} ${f(d)} ${f(a + b + c)}`,
    br: `c0 ${f(a)} 0 ${f(a + b)} ${f(-d)} ${f(a + b + c)}` + A(-arc, arc) + `c${f(-c)} ${f(d)} ${f(-(b + c))} ${f(d)} ${f(-(a + b + c))} ${f(d)}`,
    bl: `c${f(-a)} 0 ${f(-(a + b))} 0 ${f(-(a + b + c))} ${f(-d)}` + A(-arc, -arc) + `c${f(-d)} ${f(-c)} ${f(-d)} ${f(-(b + c))} ${f(-d)} ${f(-(a + b + c))}`,
    tl: `c0 ${f(-a)} 0 ${f(-(a + b))} ${f(d)} ${f(-(a + b + c))}` + A(arc, -arc) + `c${f(c)} ${f(-d)} ${f(b + c)} ${f(-d)} ${f(a + b + c)} ${f(-d)}`,
  };
}
/** 左上角在 (x, y)、w × h、圆角 r、平滑度 smoothing（0–1）的闭合路径 d 串（相对命令） */
export function squirclePath(x, y, w, h, r, smoothing) {
  const q = squircleCorners(w, h, r, smoothing);
  if (!q) return `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`;
  const p = q.p;
  return [`M${f(x + w - p)} ${f(y)}`, q.tr, `L${f(x + w)} ${f(y + h - p)}`, q.br, `L${f(x + p)} ${f(y + h)}`, q.bl, `L${f(x)} ${f(y + p)}`, q.tl, 'Z'].join('');
}
