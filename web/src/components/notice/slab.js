// 一块玻璃：通知卡、提示胶囊各拿一块。元素自己建，挂在 host（零尺寸、绝对定位）里，坐标以 host 的左上角为原点。
//   back   背后：背景滤镜（透镜；用不了时磨砂），按形状裁
//   fill   底色，按形状裁。单独一层，不挂在有滤镜的那层里：滤镜不出时字也还有底
//   canvas 投影、补厚、墨层、边光（shape.js）
// 形状每帧由调用方给，同一次 draw 里裁形、滤镜、画布一起写。
import { LIQUID } from '../../lib/liquid/glass.js';
import { materialOf, throughHold, wallThumb } from './material.js';
import { outline, svgPath, painter } from './shape.js';
import { lens } from './lens.js';

const PAD = 50, BLEED = 36, IN = PAD - BLEED;       // 画布四周留给投影与形变；背后那层留给形变
const px = (v) => v + 'px';

export function slab(host) {
  const make = (tag, css, parent) => { const e = document.createElement(tag); Object.assign(e.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', ...css }); parent.append(e); return e; };
  const back = make('div', { overflow: 'hidden', left: px(IN), top: px(IN), willChange: 'transform' }, host);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', 0); svg.setAttribute('height', 0); svg.style.position = 'absolute'; back.append(svg);
  const wallBox = make('div', { inset: '0', overflow: 'hidden', display: 'none' }, back), wall = make('div', { backgroundSize: 'cover', backgroundPosition: 'center', willChange: 'transform' }, wallBox);
  const fill = make('div', { left: px(IN), top: px(IN), willChange: 'transform' }, host);
  const cv = make('canvas', { willChange: 'transform' }, host);
  cv.setAttribute('aria-hidden', 'true');
  let W = 0, H = 0, R = 0, REF = 0, m = null, p = null, L = null, core = 0, walled = false, plain = null, last = null, drawn = '', path = null, key = '';
  cv.addEventListener('contextrestored', () => { drawn = ''; if (last) api.draw(last); });       // 显卡上下文丢了又回来：补画一次

  const api = {
    /** 每 CSS 像素几个画布像素（位置要对齐到它，字才不糊） */
    get d() { return p?.d || 1; },
    get material() { return m; },
    /** w × h：形状最大会长到多大（画布按它一次分配）；r、ref：停稳时的圆角与高 */
    fit(w, h, r, ref) {
      if (w === W && h === H && r === R && ref === REF) return;
      if (w !== W || h !== H) p = painter(cv, w, h, PAD);
      W = w; H = h; R = r; REF = ref; key = '';
      back.style.width = fill.style.width = px(w + BLEED * 2); back.style.height = fill.style.height = px(h + BLEED * 2);
    },
    look(env) {
      const { dark, native, still } = env;
      plain ??= env.plain;
      const k = `${dark}|${native}|${still?.url || ''}|${innerWidth}x${innerHeight}`;
      if (k === key) return;
      key = k; drawn = ''; m = materialOf(dark); walled = native && !!still;
      const solid = native && !still, cover = solid ? 1 : m.cover;
      L = m.lens && !solid && !plain && (walled || LIQUID) ? lens(svg, W + BLEED * 2, H + BLEED * 2, throughHold(m.lens), R, REF) : null;
      // 底分两层：元素背景铺到最薄处该有的厚度，画布再把中间补厚。画布万一丢了，补画之前也还有这一层
      const [thin, mid] = solid ? [1, 1] : L ? m.lens.hold : [cover * (1 - m.edge * 1.6), cover];
      const base = m.ink && !solid ? 1 - (1 - thin) * (1 - m.ink[3]) : thin;
      core = solid ? 0 : 1 - (1 - mid) / (1 - thin);
      fill.style.background = `rgba(${m.base.join(',')},${base})`;
      back.style.backdropFilter = back.style.webkitBackdropFilter = native ? 'none' : L ? L.url : `blur(${m.blur}px) ${m.tone}`;
      wallBox.style.display = walled ? '' : 'none';
      if (walled) {
        wall.style.width = px(innerWidth); wall.style.height = px(innerHeight);
        wall.style.backgroundImage = `url("${L ? still.url : wallThumb(still.img, innerWidth, innerHeight, m)}")`;
        wallBox.style.filter = L ? L.url : '';
      }
    },
    /** sh：jellyBody().shape(…) 给的形状；r：此刻的圆角；origin：host 左上角在视口里的位置（只在垫着壁纸图时用）。
     *  返回 path(dx, dy)：同一个形状平移后的 clip-path，给盖在上面的字用 */
    draw(o) {
      last = o;
      const { sh, r, lift = 1, turn = 0, gain = 1, dim = 0, origin = null } = o, [cx, cy, hw, hh] = sh.box, d = p.d;
      // 一叠里只有一张在动时，别的那几张不重画
      const now = [...sh.box, ...sh.bow, ...sh.touch, r, lift, turn, gain, dim, origin?.x, origin?.y].map((v) => (v ?? 0).toFixed(3)).join();
      if (now === drawn) return path;
      drawn = now;
      // 画布左上角对齐设备像素，形状的小数部分画在里面
      const ox = Math.round((cx - W / 2 - PAD) * d) / d, oy = Math.round((cy - H / 2 - PAD) * d) / d;
      const box = { cx: cx - ox, cy: cy - oy, hw, hh }, pts = outline(box, r, sh.bow), move = `translate3d(${ox}px, ${oy}px, 0)`;
      cv.style.transform = move; back.style.transform = fill.style.transform = move;
      if (walled && origin) wall.style.transform = `translate3d(${(-origin.x - ox - IN).toFixed(2)}px, ${(-origin.y - oy - IN).toFixed(2)}px, 0)`;   // 壁纸图不跟着玻璃走，留在屏幕原位
      p.draw({ box, r, pts, m, core, ring: L?.ring(hw * 2, hh * 2), lift, turn, gain, dim, touch: sh.touch[2] > 0.004 ? { x: sh.touch[0] - ox, y: sh.touch[1] - oy, k: sh.touch[2] } : null });
      L?.place(box.cx - hw - IN, box.cy - hh - IN, hw * 2, hh * 2);
      back.style.clipPath = fill.style.clipPath = `path("${svgPath(pts, -IN, -IN)}")`;
      return (path = (dx, dy) => `path("${svgPath(pts, ox - dx, oy - dy)}")`);
    },
    destroy() { host.replaceChildren(); last = null; },
  };
  return api;
}
