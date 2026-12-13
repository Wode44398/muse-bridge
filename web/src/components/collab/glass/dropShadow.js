// 详情卡的外投影（平滑圆角）：一张尺寸一次定好的低分辨率 2D 画布，每帧按卡的几何重画。
// 画的东西和 SqShadow（DOM：按路径裁一块黑、整层 filter 模糊）一样——平滑圆角的黑块，模糊 σ = --drop-b / 2 · k、下移 --drop-y · k、
// 透明度 --drop-a · ka（k = 1 + 0.6·boost，ka = 1 + 0.5·boost；--drop-* 由 CollabHome 按材质设在主页根上）。
// 不同只在怎么画：DOM 那层尺寸每帧在变，手机上每帧都要整块重新光栅化、重做一遍大半径模糊、新建一批瓦片
//（12-11 Z Fold 实测：它和正文、墨层那几层加起来，让详情卡展开只剩二三十帧）。
// 这里画布按卡最大会长到多大一次定好（只长不缩），每帧只清掉重画，位置靠 transform 挪；
// 模糊过的东西没有细节，按每 CSS 像素 RES 个画布像素画、再放大回去，看不出差别。
import { squirclePath } from './squircle.js';
import { CARD } from './materials.js';

const RES = 0.5;
const K_MAX = 1.6;   // boost = 1 时模糊与下移放大到 1.6 倍：画布四周按它留够

/** canvas：投影画布（绝对定位在详情卡同一层、左上角对齐 (0, 0)）。返回 { draw(geo) } */
export function dropShadow(canvas) {
  let vars = null, g = null, e = 0, key = '', pos = '', tag0;
  const read = () => {
    const cs = getComputedStyle(canvas);
    const num = (k, d) => { const v = parseFloat(cs.getPropertyValue(k)); return Number.isFinite(v) ? v : d; };
    return { b: num('--drop-b', 26), y: num('--drop-y', 8), a: num('--drop-a', 0.16) };
  };
  return {
    /** x, y, w, h, r：卡此刻的几何（CSS 像素）；boost：变大进度 0..1；cap：{ w, h } 卡最大会长到多大（画布按它定尺寸）；
     *  tag：明暗（变了就重读材质的数） */
    draw({ x, y, w, h, r, boost = 0, cap = null, tag }) {
      if (!(w > 0 && h > 0)) return;
      if (tag !== tag0) { tag0 = tag; vars = null; key = ''; }
      vars ||= read();
      const k = 1 + 0.6 * boost, ka = 1 + 0.5 * boost;
      const sigma = (vars.b / 2) * k, dy = vars.y * k, alpha = Math.min(1, vars.a * ka);
      e = Math.ceil(3 * (vars.b / 2) * K_MAX + Math.abs(vars.y) * K_MAX) + 2;
      const cw = Math.max(cap?.w || 0, w), ch = Math.max(cap?.h || 0, h);
      const PW = Math.ceil((cw + 2 * e) * RES), PH = Math.ceil((ch + 2 * e) * RES);
      if (PW > canvas.width || PH > canvas.height) {
        canvas.width = Math.max(canvas.width, PW);
        canvas.height = Math.max(canvas.height, PH);
        canvas.style.width = canvas.width / RES + 'px';
        canvas.style.height = canvas.height / RES + 'px';
        g = null; key = '';
      }
      g ||= canvas.getContext('2d');
      const p = `translate(${(x - e).toFixed(2)}px, ${(y - e).toFixed(2)}px)`;
      if (p !== pos) { canvas.style.transform = p; pos = p; }
      const rr = Math.min(r, w / 2, h / 2);
      const kk = `${w}|${h}|${rr.toFixed(2)}|${sigma.toFixed(2)}|${dy.toFixed(2)}|${alpha.toFixed(4)}`;
      if (kk === key) return;
      key = kk;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.filter = 'none';
      g.clearRect(0, 0, canvas.width, canvas.height);
      // 画布滤镜的模糊量按画布像素算（不跟着变换缩放）
      g.filter = `blur(${(sigma * RES).toFixed(2)}px)`;
      g.setTransform(RES, 0, 0, RES, RES * e, RES * (e + dy));
      g.fillStyle = `rgba(0,0,0,${alpha.toFixed(4)})`;
      g.fill(new Path2D(squirclePath(0, 0, w, h, rr, CARD.smooth)));
      g.filter = 'none';
    },
  };
}
