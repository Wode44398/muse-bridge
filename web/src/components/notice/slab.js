// 一块玻璃：通知卡、提示胶囊各拿一块。元素自己建，挂在 host（零尺寸、绝对定位）里，坐标以 host 的左上角为原点。
//   back   背后：背景滤镜（透镜；内核画不出透镜时是一层很薄的磨砂，中间另盖一层 veil 磨匀，见 haze.js；都用不了时一层普通磨砂）
//   fill   底色。单独一层，不挂在有滤镜的那层里：滤镜不出时字也还有底
//   canvas 投影、补厚、墨层、边光（shape.js），和形状鼓出圆角矩形的那几像素底
// back、veil、fill 就是形状里最大的那个圆角矩形，用真的宽高加 border-radius，不挂 clip-path，也不要放进会裁出异形的容器
//（veil 只在 WebKit / Firefox 上有，挂了一张往边上化开的蒙版：它自己也带圆角，蒙版没赶上的那一帧是边上那圈也磨匀了，不会露方底）：
// 带背景滤镜的层一挂 clip-path（或 mask），合成器就另外栅格一张遮罩贴图来裁，贴图没赶上（显存紧、刚回前台、形状逐帧在变）
// 那一帧按没有遮罩画，露出整块方底；普通层的 clip-path 也要逐帧重栅格一张。圆角矩形是合成器直接算的，没有贴图可缺。
// 底色再分成圆角窗（fill）加铺满的纯色层（tint）：纯色层不用栅格贴图，显存再紧也画得出来。圆角和底色写在同一个元素上就要贴图，
// 贴图没赶上时合成器拿这层的底色把整个矩形垫上，又是一块方底。
// 形状每帧由调用方给，同一次 draw 里宽高、滤镜、画布一起写。
import { LIQUID, FROST } from '../../lib/liquid/glass.js';
import { materialOf, throughHold, wallThumb } from './material.js';
import { outline, painter, innerBox } from './shape.js';
import { lens } from './lens.js';
import { haze } from './haze.js';

const PAD = 50, BLEED = 36;       // 画布四周留给投影与形变；垫壁纸图时四周多垫一圈，磨砂才不会糊出透明边
const px = (v) => v + 'px';

/** 把 box 摆成 f 那么大的一扇窗（样式上 overflow: hidden），里面的 inner 放到 host 坐标的 (x, y)。字用它裁边，理由同上：不挂 clip-path */
export function cropTo(box, inner, f, x, y) {
  const a = box.style, size = `${f.w}|${f.h}|${f.r}`;
  a.transform = `translate3d(${f.x}px, ${f.y}px, 0)`;
  if (box.__size !== size) { box.__size = size; a.width = px(f.w); a.height = px(f.h); a.borderRadius = px(f.r); }
  inner.style.transform = `translate3d(${(x - f.x).toFixed(3)}px, ${(y - f.y).toFixed(3)}px, 0)`;
}

export function slab(host) {
  const make = (tag, css, parent) => { const e = document.createElement(tag); Object.assign(e.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', ...css }); parent.append(e); return e; };
  const back = make('div', { willChange: 'transform', contain: 'layout size' }, host);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', 0); svg.setAttribute('height', 0); svg.style.position = 'absolute'; host.append(svg);
  const wallBox = make('div', { inset: px(-BLEED), overflow: 'hidden', display: 'none' }, back), wall = make('div', { backgroundSize: 'cover', backgroundPosition: 'center', willChange: 'transform' }, wallBox);
  const veil = make('div', { willChange: 'transform', contain: 'layout size', display: 'none', webkitMaskComposite: 'source-in', maskComposite: 'intersect' }, host);
  const fill = make('div', { willChange: 'transform', contain: 'layout size', overflow: 'hidden' }, host), tint = make('div', { inset: '0', willChange: 'transform' }, fill);
  const cv = make('canvas', { willChange: 'transform' }, host);
  cv.setAttribute('aria-hidden', 'true');
  let W = 0, H = 0, R = 0, REF = 0, m = null, p = null, L = null, Z = null, core = 0, spill = 0, walled = false, plain = null, last = null, drawn = '', frame = null, key = '', sized = '';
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
    },
    look(env) {
      const { dark, native, still } = env;
      plain ??= env.plain;
      const k = `${dark}|${native}|${still?.url || ''}|${innerWidth}x${innerHeight}`;
      if (k === key) return;
      key = k; drawn = ''; m = materialOf(dark); walled = native && !!still;
      const solid = native && !still, cover = solid ? 1 : m.cover;
      L = m.lens && !solid && !plain && (walled || LIQUID) ? lens(svg, W + BLEED * 2, H + BLEED * 2, throughHold(m.lens), R, REF) : null;
      Z = !L && FROST && m.lens && !solid && !plain && !native ? haze(m, R, REF) : null;
      // 底分两层：元素背景铺到最薄处该有的厚度，画布再把中间补厚。画布万一丢了，补画之前也还有这一层
      const clear = L || Z, [thin, mid] = solid ? [1, 1] : clear ? m.lens.hold : [cover * (1 - m.edge * 1.6), cover];
      const base = m.ink && !solid ? 1 - (1 - thin) * (1 - m.ink[3]) : thin;
      // 鼓出去的那几像素背后没有滤镜：亮色的底本来就等于靠边那圈的明暗，暗色把滤镜吸掉的光算进底里
      spill = clear && !m.lens.milk ? 1 - (1 - base) * m.lens.edgePass : base;
      core = solid ? 0 : 1 - (1 - mid) / (1 - thin);
      tint.style.background = `rgba(${m.base.join(',')},${base})`;
      back.style.backdropFilter = back.style.webkitBackdropFilter = native ? 'none' : L ? L.url : Z ? Z.back : `blur(${m.blur}px) ${m.tone}`;
      veil.style.display = Z ? '' : 'none'; veil.style.backdropFilter = veil.style.webkitBackdropFilter = Z ? Z.over : 'none'; sized = '';
      wallBox.style.display = walled ? '' : 'none'; back.style.overflow = walled ? 'hidden' : '';
      if (walled) {
        wall.style.width = px(innerWidth); wall.style.height = px(innerHeight);
        wall.style.backgroundImage = `url("${L ? still.url : wallThumb(still.img, innerWidth, innerHeight, m)}")`;
        wallBox.style.filter = L ? L.url : '';
      }
    },
    /** sh：jellyBody().shape(…) 给的形状；r：此刻的圆角；origin：host 左上角在视口里的位置（只在垫着壁纸图时用）。
     *  返回那个圆角矩形 { x, y, w, h, r }，给盖在上面的字裁边用（见 cropTo） */
    draw(o) {
      last = o;
      const { sh, r, lift = 1, turn = 0, gain = 1, dim = 0, origin = null } = o, [cx, cy, hw, hh] = sh.box, d = p.d;
      // 一叠里只有一张在动时，别的那几张不重画
      const now = [...sh.box, ...sh.bow, ...sh.touch, r, lift, turn, gain, dim, origin?.x, origin?.y].map((v) => (v ?? 0).toFixed(3)).join();
      if (now === drawn) return frame;
      drawn = now;
      // 画布左上角对齐设备像素，形状的小数部分画在里面
      const ox = Math.round((cx - W / 2 - PAD) * d) / d, oy = Math.round((cy - H / 2 - PAD) * d) / d;
      const box = { cx: cx - ox, cy: cy - oy, hw, hh }, pts = outline(box, r, sh.bow);
      cv.style.transform = `translate3d(${ox}px, ${oy}px, 0)`;
      // 圆角矩形贴着设备像素走；和真形状差的那一点（弓起、不满一像素的）由画布补
      const D = window.devicePixelRatio || 1, q = (v) => Math.round(v * D) / D, i = innerBox(sh.box, r, sh.bow);
      const x = q(i.x), y = q(i.y), w = Math.max(1 / D, q(i.x + i.w) - x), h = Math.max(1 / D, q(i.y + i.h) - y), size = `${w}|${h}|${i.r}`;
      back.style.transform = veil.style.transform = fill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      const ring = (L || Z)?.ring(hw * 2, hh * 2);
      if (size !== sized && Z) veil.style.maskImage = veil.style.webkitMaskImage = Z.mask(ring);
      if (size !== sized) { sized = size; for (const e of [back, veil, fill]) { e.style.width = px(w); e.style.height = px(h); e.style.borderRadius = px(i.r); } }
      if (walled && origin) wall.style.transform = `translate3d(${(-origin.x - x + BLEED).toFixed(2)}px, ${(-origin.y - y + BLEED).toFixed(2)}px, 0)`;   // 壁纸图不跟着玻璃走，留在屏幕原位
      p.draw({ box, r, pts, m, core, base: spill, solid: { x: x - ox, y: y - oy, w, h, r: i.r }, ring, lift, turn, gain, dim, touch: sh.touch[2] > 0.004 ? { x: sh.touch[0] - ox, y: sh.touch[1] - oy, k: sh.touch[2] } : null });
      L?.place(walled ? BLEED : 0, walled ? BLEED : 0, w, h);
      return (frame = { x, y, w, h, r: i.r });
    },
    destroy() { host.replaceChildren(); last = null; },
  };
  return api;
}
