// 扫一扫：认出码的那一刻，取景框从屏幕中间弹过去框住那枚码（弹簧 pop），落定后收一下，再去连接 / 校验。
// 码的位置来自解码器（BarcodeDetector 的 cornerPoints、jsQR 的 location），是「解码画布」里的坐标，
// 这里换算回屏幕坐标。原生相机（apk 的 ScanCamera）的结果不带位置，那条路照旧只收拢四角。
import { springCurve, reduced } from '../motion.js';

const POP = springCurve({ stiffness: 520, damping: 26 }, 'cubic-bezier(.34,1.26,.5,1)');

/**
 * 解码画布上的角点 → 屏幕矩形。
 * pts：画布坐标；r：这次从视频帧裁的区域；s：裁下来画进画布时的缩放；
 * video：取景的 <video>（object-fit:cover 铺满视口）；dz：数字变焦倍数（以中心为原点放大）。
 */
export function codeRectOnScreen(pts, r, s, video, dz = 1) {
  if (!pts?.length || !video?.videoWidth) return null;
  const vw = video.videoWidth, vh = video.videoHeight, W = innerWidth, H = innerHeight;
  const S = Math.max(W / vw, H / vh) * dz;
  const xs = [], ys = [];
  for (const p of pts) {
    const fx = r.x + p.x / s, fy = r.y + p.y / s;          // 画布 → 视频帧
    xs.push(W / 2 + (fx - vw / 2) * S); ys.push(H / 2 + (fy - vh / 2) * S);   // 视频帧 → 屏幕
  }
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (!(x1 - x0 > 4 && y1 - y0 > 4)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * 取景框弹过去框住 rect（屏幕坐标）。框是正方形、居中排版的：落点用「宽高 + 平移」表达，终态写进内联样式
 * （WAAPI 只填 backwards，不压住之后的样式）。pad 给扫到时四角向内收拢的那 14px 留出余量，四角最后落在码外一圈。
 * 返回落定的 Promise；减少动效时直接摆到位。
 */
export async function lockOnto(frame, rect, { pad = 24, min = 120 } = {}) {
  if (!frame || !rect) return;
  const f = frame.getBoundingClientRect();
  const side = Math.max(min, Math.max(rect.w, rect.h) + pad * 2);
  const dx = rect.x + rect.w / 2 - (f.left + f.width / 2), dy = rect.y + rect.h / 2 - (f.top + f.height / 2);
  const from = { width: f.width + 'px', height: f.height + 'px', transform: 'translate(0px, 0px)' };
  const to = { width: side + 'px', height: side + 'px', transform: `translate(${dx}px, ${dy}px)` };
  Object.assign(frame.style, to);
  if (reduced()) return;
  frame.animate([from, to], { duration: POP.duration, easing: POP.easing, fill: 'backwards' });
  await new Promise((r) => setTimeout(r, POP.duration * 0.8));
  const sq = frame.animate([{ scale: '1' }, { scale: '.93', offset: 0.4 }, { scale: '1' }], { duration: 300, easing: 'cubic-bezier(.2,0,0,1)' });
  await sq.finished.catch(() => {});
}

/** 重新扫描时把框摆回中间 */
export function unlock(frame) {
  if (!frame) return;
  frame.getAnimations().forEach((a) => a.cancel());
  frame.style.width = ''; frame.style.height = ''; frame.style.transform = '';
}
