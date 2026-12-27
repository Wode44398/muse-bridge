// 一块玻璃此刻露得出来的范围与不透明度：沿祖先链走一趟，两样一起算。
// 每次现算、不记下「哪几个祖先会裁」：折叠屏开合、窗口跨过断点时，同一个祖先会从滚动容器变成普通盒子（通览宽屏的每一列就是），
// 内边距也跟着归零——照着记下的裁，裁切框正好等于卡片的外接矩形，投影在四个圆角外面被切成一个方块。
const ROOT = /(^|\s)(home|dh)(\s|$)/;       // 主页根：整屏，不算裁切
const FAR = 1e5;                            // 这一边不裁
const styleNow = (el) => getComputedStyle(el);

/** → { a: 自己与祖先的不透明度连乘（含 WAAPI 动画中的值；display:none / 自己 visibility:hidden 是 0），
 *      clip: 祖先里会裁切的（overflow 不是 visible）的可见范围交集 [左, 上, 右, 下]（视口坐标），没有就是 null }。
 *  贴着屏幕边的那几边不算裁：影子伸出屏幕外本来就看不见，不用在屏幕里提前收掉 */
export function surround(el, vw = innerWidth, vh = innerHeight, styleOf = styleNow) {
  let a = 1, x0 = -FAR, y0 = -FAR, x1 = FAR, y1 = FAR, pos = '';
  for (let n = el; n && n.tagName !== 'BODY'; n = n.parentElement) {
    const cs = styleOf(n), root = ROOT.test(n.className?.baseVal ?? n.className ?? '');
    if (cs.display === 'none' || (n === el && cs.visibility === 'hidden')) return { a: 0, clip: null };
    a *= parseFloat(cs.opacity);
    if (n === el) pos = cs.position;
    else if (!root) {
      // 绝对定位的只受定位祖先（或带变换的）裁，固定定位的只受带变换的裁。只认 transform：眼下没有靠 filter / contain 之类当定位容器的
      const moved = cs.transform !== 'none', holds = pos === 'fixed' ? moved : pos === 'absolute' ? moved || cs.position !== 'static' : true;
      if (holds) {
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const b = n.getBoundingClientRect();
          x0 = Math.max(x0, b.left); y0 = Math.max(y0, b.top); x1 = Math.min(x1, b.right); y1 = Math.min(y1, b.bottom);
        }
        pos = cs.position;
      }
    }
    if (root) break;
  }
  if (x0 < 0.5) x0 = -FAR;
  if (y0 < 0.5) y0 = -FAR;
  if (x1 > vw - 0.5) x1 = FAR;
  if (y1 > vh - 0.5) y1 = FAR;
  return { a: Math.max(0, Math.min(1, a || 0)), clip: x0 === -FAR && y0 === -FAR && x1 === FAR && y1 === FAR ? null : [x0, y0, x1, y1] };
}

/** 画布里露得出来的那一块（画布自己的 CSS 像素）：着色器把投影在它的边上收到 0（wgsl.js 的 safe）。
 *  host：画布左上角在视口里的位置与缩放；w、h：画布多大。原生那边按同一条式子算（JellyGL.safe） */
export function safeRect(clip, [hx, hy, kx, ky], w, h) {
  if (!clip) return [0, 0, w, h];
  return [Math.max(0, (clip[0] - hx) / kx), Math.max(0, (clip[1] - hy) / ky), Math.min(w, (clip[2] - hx) / kx), Math.min(h, (clip[3] - hy) / ky)];
}
