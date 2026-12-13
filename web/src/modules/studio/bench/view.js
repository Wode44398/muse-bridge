// 画布的摆放与缩放（方案 §13.3，照样稿 bench.js 的 layoutBench / zoomTo）：位置只在这里算，画面、裁切标、蒙版、墨都读它。
// zoom = 1 是「适应」：整张画面塞进可用区域（四周留出裁切标的位置）；放大后画面可以铺到胶囊和输入栏底下，由舞台裁掉。

export const ZMAX = 8;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, f) => a + (b - a) * f;
/** 缩放的缓动：smoothstep（最快处只有平均速度的 1.5 倍；三次缓入缓出中段是 3 倍，画面会「甩」一下） */
export const smoothstep = (x) => x * x * (3 - 2 * x);

/** 可用区域：舞台 W×H 去掉四边留白（pad = { t, b, x }） */
export function fitArea(boxW, boxH, pad) {
  const W = Math.max(0, boxW - pad.x * 2), H = Math.max(0, boxH - pad.t - pad.b);
  return { W, H, cx: boxW / 2, cy: pad.t + H / 2 };
}

/** 适应时的倍率（画面像素 → 屏幕像素） */
export const fitK = (nat, area) => (nat?.w > 0 && nat?.h > 0 && area.W > 0 && area.H > 0 ? Math.min(area.W / nat.w, area.H / nat.h) : 0);

/** 放大后平移的边界：画面边缘最多拖进来 40px（适应时不能平移） */
export function clampPan(pan, nat, area, zoom) {
  if (zoom <= 1.001) return { x: 0, y: 0 };
  const k = fitK(nat, area) * zoom;
  const mx = Math.max(0, (nat.w * k - area.W) / 2 + 40), my = Math.max(0, (nat.h * k - area.H) / 2 + 40);
  return { x: clamp(pan.x, -mx, mx), y: clamp(pan.y, -my, my) };
}

/** 画面此刻的位置与尺寸（舞台坐标）；k = 画面像素对屏幕像素的倍率 */
export function placeArt(nat, area, zoom, pan) {
  const k = fitK(nat, area) * zoom;
  const w = nat.w * k, h = nat.h * k;
  return { x: area.cx - w / 2 + pan.x, y: area.cy - h / 2 + pan.y, w, h, k };
}

/**
 * 缩放到 z：at（舞台坐标）底下的那块画面缩放后还在 at 点；终点的平移按终点倍数夹一次边界。
 * 回 { zoom, pan }（终点）。动画途中用 tweenZoom 插值，不再夹边界（夹了会来回抖）。
 */
export function zoomTarget(z0, p0, z, at, nat, area) {
  z = clamp(z, 1, ZMAX);
  if (z <= 1.001) return { zoom: 1, pan: { x: 0, y: 0 } };
  const ax = at ? at[0] : area.cx, ay = at ? at[1] : area.cy, r = z / z0;
  const pan = { x: (ax - area.cx) * (1 - r) + p0.x * r, y: (ay - area.cy) * (1 - r) + p0.y * r };
  return { zoom: z, pan: clampPan(pan, nat, area, z) };
}

/** 动画第 e（0…1，已缓动）时的倍数与平移：倍数按对数匀速，平移按「倍数走了几成」插——指针底下那一点全程不动 */
export function tweenZoom(z0, p0, z1, p1, e) {
  const zt = z0 * Math.pow(z1 / z0, e);
  const f = Math.abs(z1 - z0) < 1e-6 ? e : (zt - z0) / (z1 - z0);
  return { zoom: zt, pan: { x: lerp(p0.x, p1.x, f), y: lerp(p0.y, p1.y, f) } };
}

/** 100%（一个画面像素对一个屏幕像素）对应的 zoom；夹在 1.5…ZMAX（图本来就小于屏幕时也至少放大一档） */
export const oneToOne = (nat, area) => clamp(1 / (fitK(nat, area) || 1), 1.5, ZMAX);

/** 屏幕坐标 → 画面像素坐标 */
export function toNat(clientX, clientY, rect, nat) {
  return [(clientX - rect.left) / rect.width * nat.w, (clientY - rect.top) / rect.height * nat.h];
}
