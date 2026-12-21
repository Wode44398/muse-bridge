// 壁纸 iframe 里的画布在本页视口中的矩形（css px）：玻璃拿它把「屏幕上的一点」换算成「画布上的一个像素」。
// 平时画布正好铺满 iframe，就是 iframe 那一块。窗口尺寸连着变的时候（拖边框），壁纸页会让画布的缓冲留出余量、
// 画布元素比自己的视口大一圈（public/wallpaper/moondust.js 的 fitCanvas），这时要按画布自己的位置算，取到的才是对的那一块。
export function wpCanvasBox(frameEl, canvas) {
  const f = frameEl.getBoundingClientRect();
  let c, d, vw, vh;
  try {
    const doc = canvas.ownerDocument, win = doc.defaultView;
    c = canvas.getBoundingClientRect(); d = doc.documentElement.getBoundingClientRect(); vw = win.innerWidth; vh = win.innerHeight;
  } catch { return f; }
  // 拿壁纸页的 <html> 当它的视口量：视口可以是小数（系统缩放 125% / 150%），innerWidth / innerHeight 是取整过的，直接拿来比会差出零点几。
  // <html> 没铺满视口的页面量不准，就当画布铺满
  const off = (a, b) => Math.abs(a - b);
  if (!(d.width > 0) || !(d.height > 0) || off(d.width, vw) >= 1 || off(d.height, vh) >= 1) return f;
  if (off(c.left, d.left) < 0.01 && off(c.top, d.top) < 0.01 && off(c.width, d.width) < 0.01 && off(c.height, d.height) < 0.01) return f;
  // iframe 在本页里可能被缩放过：画布在 iframe 里的偏移和大小按同一个比例折算
  const sx = f.width / d.width, sy = f.height / d.height;
  return { left: f.left + (c.left - d.left) * sx, top: f.top + (c.top - d.top) * sy, width: c.width * sx, height: c.height * sy };
}
