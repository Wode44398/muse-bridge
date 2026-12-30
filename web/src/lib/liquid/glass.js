// 液态玻璃 · 材质引擎（「长什么样」＝ iOS 27 UI Kit 的 Figma 图层，对页面 DOM 背景实时折射）
// 移植自样稿 lg-figma.js 的「拆分版」（触屏默认那套）：滤镜只做必须读背景的事——磨砂、折射、光照（约 5 个节点），
// 玻璃元素就是玻璃形状本身、由元素圆角裁边；其余图层（细描边线、填充、内阴影、描边、边缘高光）按 Figma 顺序画成 CSS 元素。
// 为什么拆：安卓 WebView 每画一帧都把屏幕上所有 backdrop-filter 整条重算（与哪里在动无关），feImage 位图按像素、
// 节点按个数计费——精确版一块 Tab 栏 70 个节点≈34ms/帧（真机 SM-S9370 实测，见 memory backdrop-filter 第四条）。
// 公式出处：design/figma-glass-port（Figma WGSL 原件逆向）与样稿 figma-glass-math.md。
// 折射只在 Chromium 内核里有（backdrop-filter: url(#svg)）。WebKit / Firefox（FROST）用同一份 kit 图层画磨砂版：
// 磨砂用内建的 blur()，装饰照画，只是不折射——Material 在这里直接支持，液滴在 frost.js，按下透镜在 bead.js。
import { NO_SVG_BACKDROP } from '../liquidGlass.js';
import { clamp } from './core.js';

const UA = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const BACKDROP = typeof document !== 'undefined' && typeof CSS !== 'undefined' && !!(CSS.supports?.('backdrop-filter', 'blur(1px)') || CSS.supports?.('-webkit-backdrop-filter', 'blur(1px)'));
export const LIQUID = BACKDROP && !NO_SVG_BACKDROP && !/Firefox\//.test(UA);
export const FROST = BACKDROP && !LIQUID;

const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const SVGNS = 'http://www.w3.org/2000/svg';
export const LEVELS = 8;     // 折射带宽随按下进度变化时，按 8 档预烘位移图
export const SDF_RANGE = 8;  // 距离场编码范围 ±4（节点单位）
const AA_SPREAD = .18;       // 超采样各相位的位移强度在 1 ± 这么多之间均匀铺开（见 Material.build）
const OPTS = { quant: 'lum' };   // Figma 非 NORMAL 填充的 rgba8 量化：只对 LUMINOSITY 计入（样稿实测误差最小）

/* ---------- 形状：有向距离（<0 在内）。kit 里用到的胶囊平滑度实际为 0（effectiveSmoothing），一律按普通圆角矩形 ---------- */
export function sdfOf(s) {
  if (s.sdf) return s.sdf;
  const w = Math.max(s.w, 1e-6), h = Math.max(s.h, 1e-6);
  const r = Math.min(Math.max(s.r || 0, 0), w / 2, h / 2);
  const cx = s.x + w / 2, cy = s.y + h / 2, hx = w / 2 - r, hy = h / 2 - r;
  return (px, py) => {
    const qx = Math.abs(px - cx) - hx, qy = Math.abs(py - cy) - hy;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
}

// 二次平滑并集：液滴菜单里「按钮幽灵 ∪ 菜单本体」的融合。放在这里而不是菜单组件里：预热要拿同一个函数把逐像素循环跑熟
export const smin = (a, b, k) => { const m = Math.min(a, b); if (!(k > 0)) return m; const e = Math.max(k - Math.abs(a - b), 0); return m - e * e * .25 / k; };
export const fuseSdf = (sA, sB, k) => (x, y) => smin(sA(x, y), sB(x, y), k);

/* ---------- 玻璃的场（figma-glass-math.md §4、§6）：sn＝二维偏移（节点单位），add＝光照，rim＝边缘主高光方向系数 ---------- */
// 一张场（一档深度）。圆角矩形的法线直接在循环里算、不另起函数返回数组：这里每档、每个像素都要走一遍
// （按下透镜 8 档 × 设备分辨率，手机上几十万次），逐像素分配的话头一次按下光垃圾回收就要十来毫秒。
// dist：这组形状各像素的有向距离（多档共用，可不给）。sn 整张写（带外的像素写 0）；add 只在 wantLight 时写
// （只有最高档的光照图会被用到）。返回这一档的最大偏移。
export function glassField(g, shape, P, sn, add, dist, wantLight) {
  const { W, H, D, x0, y0 } = g;
  const Dd = P.depth, RI = P.refraction, bev = 1, LI = wantLight ? (P.lightIntensity || 0) : 0, splay = P.splay || 0;
  const th = (P.lightAngle || 0) * Math.PI / 180 + Math.PI / 2, lx = Math.cos(th), ly = Math.sin(th);
  const inner = .999 * Dd, rim = RI * .2 * inner;
  const sdf = dist ? null : sdfOf(shape);
  let maxOff = 0;
  const w = shape.w, h = shape.h, rr = Math.min(Math.max(shape.r, 0), w / 2, h / 2);
  const cx = shape.x + w / 2, cy = shape.y + h / 2, bx = w / 2, by = h / 2;
  const rN = Math.max(rr, Math.max(bev, Dd));
  const nr = Math.min(bx, by, rN), ncx = bx - nr, ncy = by - nr, thr = rN <= bev ? -bev : 0;
  sn.fill(0);
  if (LI) add.fill(0);
  for (let j = 0; j < H; j++) {
    const y = y0 + (j + .5) / D;
    for (let i = 0; i < W; i++) {
      const x = x0 + (i + .5) / D, o = j * W + i;
      const d = dist ? dist[o] : sdf(x, y);
      if (d < -(Dd + bev) - 1) continue;
      if (d > 2) continue;
      const gg = clamp((d + Dd + bev) / Math.max(1e-5, Dd), 0, 1);
      const magIn = clamp(RI * Dd * Math.pow(gg, 3.5), -inner, inner);
      const tR = clamp((d + bev + 1e-4) / Math.max(1e-5, .7 * bev + 1e-4), 0, 1);
      const mag = magIn + (rim - magIn) * tR;
      const px = x - cx, py = y - cy;
      let n0x = 0, n0y = 0;
      const ex = Math.abs(px) - ncx, ey = Math.abs(py) - ncy;
      if (!(Math.max(ex, ey) <= thr)) {
        const lift = Math.max(-Math.min(ex, ey), 0);
        const nx = ex + lift, ny = ey + lift, L2 = nx * nx + ny * ny;
        if (L2 > 1e-10) { const s = 1 / Math.sqrt(L2); n0x = nx * s * Math.sign(px); n0y = ny * s * Math.sign(py); }
      }
      const pl = Math.hypot(px, py), rx = pl > 1e-5 ? px / pl : 0, ry = pl > 1e-5 ? py / pl : 0;
      const Nx = n0x * (1 - splay) + rx * splay, Ny = n0y * (1 - splay) + ry * splay;
      sn[2 * o] = -Nx * mag; sn[2 * o + 1] = -Ny * mag;
      maxOff = Math.max(maxOff, Math.abs(sn[2 * o]), Math.abs(sn[2 * o + 1]));
      if (LI) {
        const s3 = clamp((d + Dd) / Math.max(1e-5, Dd - bev + 1e-4), 0, 1) ** 2;
        add[o] = (Nx * lx + Ny * ly) * s3 * .05 * LI;   // 边缘 1px 内的主高光（L1、L2）交给 CSS 细环（rimCss）
      }
    }
  }
  return maxOff;
}

/* ---------- 图像缓存与编码：同形状、同参数、同分辨率的场只烘一次（整页几十个开关共用一套） ---------- */
// 一组位移图几十到几百 KB（base64），现在控件一挂上就会预烘（lib/liquid/warm.js），窗口拖来拖去时尺寸一多攒得很快：按总字节封顶
const cache = new Map();
const CACHE_BYTES = 24 * 1048576, CACHE_MAX = 200;
let cacheBytes = 0;
function trimCache() {
  while (cache.size > 1 && (cache.size > CACHE_MAX || cacheBytes > CACHE_BYTES)) {
    const k = cache.keys().next().value;
    cacheBytes -= cache.get(k).bytes;
    cache.delete(k);
  }
}
// CPU 画布：GPU 加速画布每次 toDataURL 都要等 GPU 读回（实测每张 200–300ms），CPU 画布≈0
let cv = null, cx2 = null;
function canvas(W, H) {
  if (!cv) { cv = document.createElement('canvas'); cx2 = cv.getContext('2d', { willReadFrequently: true }); }
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  return cx2;
}
function dispURL(g, sn, scale, light) {
  const c = canvas(g.W, g.H), img = c.createImageData(g.W, g.H), d = img.data;
  for (let k = 0; k < g.W * g.H; k++) {
    d[k * 4] = Math.round(clamp(.5 + sn[2 * k] / scale, 0, 1) * 255);
    d[k * 4 + 1] = Math.round(clamp(.5 + sn[2 * k + 1] / scale, 0, 1) * 255);
    d[k * 4 + 2] = light ? Math.round(clamp(.5 + light[k], 0, 1) * 255) : 128; d[k * 4 + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  return cv.toDataURL();
}

// 一组位移图（同形状、同参数、同分辨率；按下透镜随按下进度要 LEVELS 档深度）。逐档按需烘：
// 原来 8 档全压在头一次按下的那一帧里（手机上一百多毫秒，「头一次按会卡一下」的大头）；现在那一帧只烘用得上的那一档，
// 其余的由 lib/liquid/warm.js 趁空闲补齐——通常控件挂上不久就已烘完，按下时一档都不用现算。
// 定标（scale）与光照图取自最高档，所以最高档在建的时候就算（与原来「从最高档往下烘」是同一份结果，逐字节相同）。
class FieldSet {
  constructor(g, shape, ge, levels) {
    this.g = g; this.shape = shape; this.ge = ge; this.levels = levels;
    this.maps = new Array(levels).fill(null);
    this.bytes = 0;
    const N = g.W * g.H;
    this.sn = new Float32Array(2 * N);
    // 多档共用一遍有向距离（Float64：和逐档现算是同一个数）
    this.dist = null;
    if (levels > 1) {
      const dist = (this.dist = new Float64Array(N)), sdf = sdfOf(shape), { W, H, D, x0, y0 } = g;
      for (let j = 0; j < H; j++) { const y = y0 + (j + .5) / D; for (let i = 0; i < W; i++) dist[j * W + i] = sdf(x0 + (i + .5) / D, y); }
    }
    this.top = ge.lightIntensity ? new Float32Array(N) : null;
    this.maxOff = glassField(g, shape, { ...ge, depth: ge.depth * levels / levels }, this.sn, this.top, this.dist, true);
    this.scale = Math.max(1, 2 * this.maxOff * (1 + (ge.dispersion || 0) * .2) + 1);
    this.put(levels);
  }
  put(lv) {
    const url = (this.maps[lv - 1] = dispURL(this.g, this.sn, this.scale, this.top));
    this.bytes += url.length; cacheBytes += url.length;
    if (this.done) this.sn = this.dist = this.top = null;   // 全烘完，暂存可以放了
  }
  get done() { return this.maps.every(Boolean); }
  map(lv) {
    if (!this.maps[lv - 1]) {
      glassField(this.g, this.shape, { ...this.ge, depth: this.ge.depth * lv / this.levels }, this.sn, null, this.dist, false);
      this.put(lv);
    }
    return this.maps[lv - 1];
  }
  // 空闲预烘：烘下一档还没有的，返回还剩不剩
  step() {
    const i = this.maps.indexOf(null);
    if (i >= 0) this.map(i + 1);
    return !this.done;
  }
}
// 材质规格 → 位移图组要的那几个量（Material.build 与空闲预烘共用，键必须一致）
function fieldParams(sp) {
  const gi = sp.layers.findIndex((L) => (L.effects || []).some((e) => e.type === 'GLASS'));
  const GL = sp.layers[gi], ge = GL.effects.find((e) => e.type === 'GLASS'), gs = GL.shape || GL;
  const w = gs.w, h = gs.h;
  const FD = Math.min(Math.min(3, window.devicePixelRatio || 1), sp.fieldDpr || .5);
  const levels = sp.dynamicDepth ? LEVELS : 1;
  return { gi, ge, gs, w, h, FD, levels, key: 'S|' + [w, h, gs.r, FD, levels].join(',') + JSON.stringify(ge) };
}
function fieldSet(P) {
  let fs = cache.get(P.key);
  if (!fs) {
    const { w, h, FD } = P;
    fs = new FieldSet({ x0: 0, y0: 0, W: Math.max(1, Math.round(w * FD)), H: Math.max(1, Math.round(h * FD)), D: FD }, { x: 0, y: 0, w, h, r: P.gs.r }, P.ge, P.levels);
    cache.set(P.key, fs);
    trimCache();
  }
  return fs;
}
// 空闲预烘的入口：给一份材质规格（同 new Material 的 spec），返回「烘一步」的函数（还有剩就返回 true）。头一步建组并烘最高档。
export function fieldBaker(spec) {
  let fs = null;
  return () => { if (!fs) { fs = fieldSet(fieldParams(spec)); return !fs.done; } return fs.step(); };
}

/* ---------- SVG 滤镜图 ---------- */
let defs = null, seq = 0;
function ensureDefs() {
  if (defs && defs.isConnected) return defs;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  defs = document.createElementNS(SVGNS, 'defs');
  svg.appendChild(defs); document.body.appendChild(svg);
  return defs;
}
class Graph {
  constructor(filter) { this.f = filter; this.n = 0; }
  add(tag, attrs, inputs = []) {
    const el = document.createElementNS(SVGNS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (inputs[0]) el.setAttribute('in', inputs[0]);
    if (inputs[1]) el.setAttribute('in2', inputs[1]);
    const r = 'r' + (++this.n); el.setAttribute('result', r);
    this.f.appendChild(el);
    el._r = r;
    return el;
  }
  img(w, h) { return this.add('feImage', { x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none' }); }
  chanA(input, c) { const v = [0, 0, 0, 0, 0]; v[c] = 1; return this.add('feColorMatrix', { type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ' + v.join(' ') }, [input]); }
  chanGray(input, c) { const v = [0, 0, 0, 0, 0]; v[c] = 1; const r = v.join(' '); return this.add('feColorMatrix', { type: 'matrix', values: `${r}  ${r}  ${r}  0 0 0 0 1` }, [input]); }
  transferA(input, type, attrs) {
    const t = this.add('feComponentTransfer', {}, [input]);
    const f = document.createElementNS(SVGNS, 'feFuncA'); f.setAttribute('type', type);
    for (const k in attrs) f.setAttribute(k, attrs[k]);
    t.appendChild(f);
    return t;
  }
  // 背景闸门：SourceGraphic 过一道只管透明度的传递函数。原生壁纸垫在 WebView 底下时（lib/nativeHome，<html class="nh-home">）
  // 网页这层的背景是半透明的（只有压暗层），backdrop-filter 的结果又是叠在原背景上画的——滤镜把背景原样带出来就会把压暗叠成两倍、
  // 滤镜区域一整块发暗。这时闸门关（alpha × 0），玻璃只画自己的填充与描边，底下透出原生壁纸。
  // 闸门状态跟着 <html> 的 nh-home 随时切（setNativeBackdrop），不只在建滤镜那一刻判断：换明暗会重建滤镜，
  // 这一下常发生在别的分页里（跟着时间到点换主题），只在建时判就会把「开着」的那种带回主页
  gate() {
    if (!GATED) return 'SourceGraphic';   // 没有原生壁纸的环境（网页、桌面壳、旧 App）：不多这一个节点
    const t = this.transferA('SourceGraphic', 'linear', { slope: nativeBackdrop ? 0 : 1, intercept: 0 });
    t.setAttribute('data-nhgate', '');
    return t._r;
  }
  // 原生壁纸选择子：不透明度 1（nh-home）/ 0，跟闸门一起切。按它在「有背景时的画法」和「透明底时的画法」间二选一：
  // comp('out', 普通, sel) + comp('in', 原生, sel)
  nhSel() {
    const f = this.add('feFlood', { 'flood-color': '#000', 'flood-opacity': nativeBackdrop ? 1 : 0 });
    f.setAttribute('data-nhsel', '');
    return f;
  }
  flood(rgb, a) { return this.add('feFlood', { 'flood-color': `rgb(${rgb.map((v) => Math.round(v * 255)).join(',')})`, 'flood-opacity': a }); }
  comp(op, a, b, k) { return this.add('feComposite', Object.assign({ operator: op }, k ? { k1: k[0], k2: k[1], k3: k[2], k4: k[3] } : {}), [a, b]); }
}
// 有原生壁纸能力的 App 才给滤镜装闸门（AndroidStore.nhWallVersion；iframe 里也会装，只是多一个直通的节点）
const GATED = (() => { try { return typeof window !== 'undefined' && (window.AndroidStore?.nhWallVersion?.() || 0) >= 4; } catch { return false; } })();
let nativeBackdrop = typeof document !== 'undefined' && document.documentElement.classList.contains('nh-home');
/** 原生壁纸接管 / 交还主页时调（lib/nativeHome）：所有液态玻璃滤镜的背景闸门一起切 */
export function setNativeBackdrop(on) {
  on = !!on;
  if (on === nativeBackdrop) return;
  nativeBackdrop = on;
  try { for (const f of document.querySelectorAll('[data-nhgate] > feFuncA')) f.setAttribute('slope', on ? '0' : '1'); } catch {}
  try { for (const f of document.querySelectorAll('[data-nhsel]')) f.setAttribute('flood-opacity', on ? '1' : '0'); } catch {}
  try { for (const n of document.querySelectorAll('.lq-decor[data-nhdecor]')) { const d = n._lqSpec; if (d) Object.assign(n.style, on ? d.nh : d.css); } } catch {}
}

function newFilter(prefix) {
  const f = document.createElementNS(SVGNS, 'filter');
  f.id = prefix + (++seq);
  for (const [k, v] of Object.entries({ 'color-interpolation-filters': 'sRGB', filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', x: 0, y: 0, width: 1, height: 1 })) f.setAttribute(k, v);
  ensureDefs().appendChild(f);
  return f;
}

/* Figma 非 NORMAL 填充先画进 rgba8 预乘纹理：颜色被量化成 round(C·α·255)/round(α·255) */
function quantPaint(rgb, a) {
  const aq = Math.round(clamp(a, 0, 1) * 255);
  if (!aq) return [rgb, 0];
  return [rgb.map((v) => Math.min(1, Math.round(v * a * 255) / aq)), aq / 255];
}
function invert(G, input) {
  const t = G.add('feComponentTransfer', {}, [input]);
  for (const ch of ['feFuncR', 'feFuncG', 'feFuncB']) { const f = document.createElementNS(SVGNS, ch); f.setAttribute('type', 'linear'); f.setAttribute('slope', '-1'); f.setAttribute('intercept', '1'); t.appendChild(f); }
  return t;
}
const FE_BLEND = { DARKEN: 'darken', LIGHTEN: 'lighten', MULTIPLY: 'multiply', SCREEN: 'screen', LUMINOSITY: 'luminosity', OVERLAY: 'overlay', COLOR: 'color', HUE: 'hue', SATURATION: 'saturation' };
// 「颜色 C、覆盖 α（alpha 图 aImg）」按混合模式叠到 F 上（液滴的细描边线用）
function blendInto(G, F, mode, rgb, opacity, aImg) {
  if (mode === 'LUMINOSITY') [rgb, opacity] = quantPaint(rgb, opacity);
  const P = G.comp('in', G.flood(mode === 'LINEAR_BURN' ? rgb.map((v) => 1 - v) : rgb, opacity)._r, aImg._r);
  switch (mode) {
    case 'NORMAL': return G.comp('over', P._r, F)._r;
    case 'LINEAR_DODGE': return G.comp('arithmetic', F, P._r, [0, 1, 1, 0])._r;
    case 'LINEAR_BURN': return invert(G, G.comp('arithmetic', invert(G, F)._r, P._r, [0, 1, 1, 0])._r)._r;
    default: return FE_BLEND[mode] ? G.add('feBlend', { mode: FE_BLEND[mode] }, [P._r, F])._r : F;
  }
}
// 均匀填充（不带遮罩）：液滴的填充铺满整个滤镜区域，最后由形状遮罩一次写回
function flatFill(G, F, mode, rgb, a) {
  if (mode === 'LUMINOSITY') [rgb, a] = quantPaint(rgb, a);
  switch (mode) {
    case 'NORMAL': return G.comp('over', G.flood(rgb, a)._r, F)._r;
    case 'LINEAR_DODGE': return G.comp('arithmetic', F, G.flood(rgb, a)._r, [0, 1, 1, 0])._r;
    case 'LINEAR_BURN': return G.comp('arithmetic', F, G.flood(rgb.map((v) => 1 - a * (1 - v)), 1)._r, [0, 1, 1, -1])._r;
    default: return FE_BLEND[mode] ? G.add('feBlend', { mode: FE_BLEND[mode] }, [G.flood(rgb, a)._r, F])._r : F;
  }
}

/* ---------- 其余图层 → CSS 元素 ----------
   LINEAR_BURN 用 multiply 等效（b₀ 取玻璃常见亮度：明 0.95 / 暗 0.11）；LINEAR_DODGE ＝ plus-lighter（精确）。
   注意（Chromium）：同一个层叠上下文里既有玻璃（backdrop-filter）又有 mix-blend 元素时，这一组会画进独立合成面，
   玻璃只采得到这个面里的东西——所以玻璃和装饰要平铺在一个本身就含有底下内容（不透明页面底）的祖先里，
   中间别包会建层叠上下文的容器（transform / opacity / filter / z-index / fixed）。 */
// 玻璃常见亮度 b₀（明 / 暗）：混合模式换成普通混合时按它反推
const B0 = (dark) => (dark ? .11 : .95);
const CSS_BLEND = { NORMAL: 'normal', LINEAR_DODGE: 'plus-lighter', LINEAR_BURN: 'multiply', MULTIPLY: 'multiply', SCREEN: 'screen', OVERLAY: 'overlay', DARKEN: 'darken', LIGHTEN: 'lighten', LUMINOSITY: 'luminosity', COLOR: 'color', HUE: 'hue', SATURATION: 'saturation' };
function paintOf(blend, rgb, a, dark) {
  if (blend === 'LUMINOSITY' && OPTS.quant === 'lum') [rgb, a] = quantPaint(rgb, a);
  let c = rgb.slice(0, 3);
  if (blend === 'LINEAR_BURN') { const b0 = B0(dark); c = c.map((v) => clamp((b0 + v - 1) / b0, 0, 1)); }
  const mode = CSS_BLEND[blend] || 'normal';
  return { color: `rgba(${c.map((v) => Math.round(v * 255)).join(',')},${(+a).toFixed(4)})`, mode, nh: nhPaint(mode, c, +a), c, a: +a };
}
// 原生壁纸垫在底下时（nh-home）的等效画法。网页这层的底是透明的，玻璃也只是半透明白：
// plus-lighter 是「预乘颜色相加、透明度相加」，在透明底上提不亮，反而把透明度补满、把自己那块深灰（rgb 40 / 64）
// 盖在壁纸上——账户卡上下边一圈灰带、底边高光线成了一道黑边；multiply 在透明底上同理是原色直出（外圈发白）。
// 这里换成普通混合：加亮 → 白 × 亮度，正片叠底 → 黑 × (1 − 亮度)。其余模式不用在装饰上，不换。
function nhPaint(mode, c, a) {
  const l = (c[0] + c[1] + c[2]) / 3;
  if (mode === 'plus-lighter') return { rgb: [1, 1, 1], a: clamp(l * a, 0, 1) };
  if (mode === 'multiply') return { rgb: [0, 0, 0], a: clamp((1 - l) * a, 0, 1) };
  return null;
}
// 磨砂版的装饰一律普通混合：iOS 上同一组里既有背景滤镜又有混合层时，玻璃采不采得到页面没有把握。
// 在亮度 b₀ 的玻璃上画出来一样亮：加亮 c → 白 × c / (1 − b₀)；正片叠底 → 黑 × (1 − 亮度)（和原来严格相等）
function flatPaint(mode, c, a, dark) {
  const l = (c[0] + c[1] + c[2]) / 3;
  if (mode === 'plus-lighter') return { rgb: [1, 1, 1], a: clamp(l * a / (1 - B0(dark)), 0, 1) };
  if (mode === 'multiply') return { rgb: [0, 0, 0], a: clamp((1 - l) * a, 0, 1) };
  return { rgb: c, a };
}
const rgbaOf = (p) => `rgba(${p.rgb.map((v) => Math.round(v * 255)).join(',')},${p.a.toFixed(4)})`;
// 暗色下 LINEAR_BURN 的细线（描边、发丝投影）不画：按 b₀ = 0.11 等效出来是「乘纯黑」，菜单 / 透镜浮到图片、亮正文、
// 象牙色开关轨道上就是一道黑边（真 LINEAR_BURN 只减一个常量，暗底上本来就看不出）。与烘焙贴图去黑环同一口径
// （design/ios27-settings/tools/dering.py）；主页玻璃、Dock 也早就去掉了这道线。亮色乘 0.8 上下的淡灰线照旧。
const darkBurnLine = (blend, dark) => dark && blend === 'LINEAR_BURN';
const radiusOf = (q) => Math.min(Math.max(q.r || 0, 0), q.w / 2, q.h / 2);
// 边缘主高光（figma-glass-math.md §6 的 L1、L2）：光源角 0° 时方向系数只和法线竖直分量有关 → 0.6px 内环 × 竖向渐变遮罩
function rimCss(q, ge, flat, dark) {
  const r = radiusOf(q), h = q.h, LI = ge.lightIntensity;
  const th = (ge.lightAngle || 0) * Math.PI / 180 + Math.PI / 2, ly = Math.sin(th);
  const f = (ny) => { const c = ny * ly; return (smoothstep(.35, 1, -c) + .6 * smoothstep(.35, 1, c)) * LI; };
  const ny = (y) => (y < r ? (y - r) / r : y > h - r ? (y - (h - r)) / r : 0);
  const fmax = Math.max(1e-6, f(-1), f(1));
  const stops = [];
  for (let k = 0; k <= 32; k++) { const y = h * k / 32; stops.push(`rgba(0,0,0,${(f(ny(y)) / fmax).toFixed(3)}) ${(100 * k / 32).toFixed(1)}%`); }
  const g = Math.round(fmax * 255), mask = `linear-gradient(to bottom, ${stops.join(', ')})`;
  if (flat) return [{ boxShadow: `inset 0 0 0 .6px ${rgbaOf(flatPaint('plus-lighter', [fmax, fmax, fmax], 1, dark))}`, maskImage: mask, webkitMaskImage: mask }];
  return [{ boxShadow: `inset 0 0 0 .6px rgb(${g},${g},${g})`, mixBlendMode: 'plus-lighter', maskImage: mask, webkitMaskImage: mask },
    { boxShadow: `inset 0 0 0 .6px rgba(255,255,255,${fmax.toFixed(4)})`, mixBlendMode: 'normal' }];
}
// 一组 Figma 图层 → CSS 装饰说明。opt.fills=false 不出填充；opt.hair=false 不出细描边线；opt.rim=false 不出边缘高光；
// opt.flat=true 全用普通混合（磨砂版，见 flatPaint）
function decorSpecs(layers, gi, ge, dark, extraFills, opt = {}) {
  const D = [], external = [];
  const cssPaint = opt.flat ? (blend, rgb, a, dk) => { const p = paintOf(blend, rgb, a, dk), f = flatPaint(p.mode, p.c, p.a, dk); return { color: rgbaOf(f), mode: 'normal', nh: null }; } : paintOf;
  // nh：原生壁纸垫在底下时换上的写法（同样几个键，见 nhPaint）；没有就两种场合一样
  const push = (li, q, css, extra, nh) => D.push({ layer: li, x: q.x, y: q.y, w: q.w, h: q.h, r: radiusOf(q), css, extra, nh: nh || null });
  const alt = (p, key, f) => p.nh && { [key]: f(rgbaOf(p.nh)), mixBlendMode: 'normal' };
  layers.forEach((L, li) => {
    const q = L.shape || L, fx = L.effects || [];
    const groups = new Map();
    for (const e of fx) if (e.type === 'DROP_SHADOW') {
      if (e.blend === 'NORMAL') { external.push({ layer: li, e, shape: q }); continue; }
      const k = e.blend + '|' + e.color.join(',');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    if (opt.hair !== false) for (const list of groups.values()) {
      if (darkBurnLine(list[0].blend, dark)) continue;
      const p = cssPaint(list[0].blend, list[0].color, list[0].color[3], dark);
      const sh = (c) => list.map((e) => `${e.x}px ${e.y}px ${(2 * .4227 * e.radius).toFixed(2)}px ${e.spread || 0}px ${c}`).join(', ');
      push(li, q, { boxShadow: sh(p.color), mixBlendMode: p.mode }, undefined, alt(p, 'boxShadow', sh));
    }
    if (opt.rim !== false && li === gi && ge.lightIntensity) { const [css, nh] = rimCss(q, ge, opt.flat, dark); push(li, q, css, undefined, nh); }
    if (opt.fills !== false) {
      for (const f of L.fills || []) {
        if (f.blend === 'MULTIPLY' && f.color.every((v) => v >= .9999)) continue;
        const p = cssPaint(f.blend, f.color, f.opacity, dark);
        push(li, q, { background: p.color, mixBlendMode: p.mode }, undefined, alt(p, 'background', (c) => c));
      }
      for (const [k, ex] of extraFills.entries()) if (ex.layer === li) push(li, q, { background: ex.css || 'rgb(255,255,255)' }, k);
    }
    let last = null;
    for (const e of fx) if (e.type === 'INNER_SHADOW') {
      const p = cssPaint(e.blend, e.color, e.color[3], dark);
      const sh = (c) => `inset ${e.x}px ${e.y}px ${(2 / Math.sqrt(6) * e.radius).toFixed(3)}px ${e.spread || 0}px ${c}`;
      if (last && last.key === p.mode + p.color) {
        last.css.boxShadow += ', ' + sh(p.color);
        if (last.nh) last.nh.boxShadow += ', ' + sh(rgbaOf(p.nh));
      } else { push(li, q, { boxShadow: sh(p.color), mixBlendMode: p.mode }, undefined, alt(p, 'boxShadow', sh)); last = D[D.length - 1]; last.key = p.mode + p.color; }
    }
    for (const st of L.strokes || []) {
      if (darkBurnLine(st.blend, dark)) continue;
      const p = cssPaint(st.blend, st.color, st.opacity, dark);
      const sh = (c) => `inset 0 0 0 ${L.strokeWeight}px ${c}`;
      push(li, q, { boxShadow: sh(p.color), mixBlendMode: p.mode }, undefined, alt(p, 'boxShadow', sh));
    }
  });
  return { D, external };
}
function makeDecor(spec, parent, ref) {
  return spec.map((d) => {
    const n = document.createElement('div');
    n.className = 'lq-decor';
    Object.assign(n.style, { position: 'absolute', pointerEvents: 'none', borderRadius: d.r + 'px', width: d.w + 'px', height: d.h + 'px' }, d.css);
    // 有原生壁纸替代写法的装饰：登记一下，setNativeBackdrop 跟着 nh-home 随时换（同滤镜闸门，不只看建的那一刻）
    if (GATED && d.nh) { n._lqSpec = d; n.setAttribute('data-nhdecor', ''); if (nativeBackdrop) Object.assign(n.style, d.nh); }
    parent.insertBefore(n, ref);
    return { ...d, el: n };
  });
}
// 整体变换：t 绕父元素坐标里的 (cx, cy)，按每个元素自己的 left/top 换算 transform-origin
function transformEls(els, t, cx, cy) {
  for (const e of els) {
    e.style.transformOrigin = `${(cx - parseFloat(e.style.left || 0)).toFixed(3)}px ${(cy - parseFloat(e.style.top || 0)).toFixed(3)}px`;
    e.style.transform = t;
  }
}
export const cssShadow = (e) => `${e.x}px ${e.y}px ${(2 * .4227 * e.radius).toFixed(2)}px ${e.spread || 0}px rgba(0,0,0,${(+e.color[3]).toFixed(4)})`;

/* ======================================================================
   材质：一组 Figma 图层（含一层 GLASS）→ 一个小滤镜 + CSS 装饰
   spec = { layers（x,y,w,h,r 相对组件帧）, dark, fieldDpr, dynamicDepth, extraFills:[{layer, css}] }
   动态参数 set({ alpha:[每层], depth 0..1, preBlur σ, extra:[每个额外填充] })
   ====================================================================== */
export class Material {
  constructor(spec) {
    this.spec = spec;
    this.filter = LIQUID ? newFilter('lqs') : null;
    this.id = this.filter?.id;
    this.state = { alpha: spec.layers.map(() => 1), depth: 1, preBlur: 0, extra: (spec.extraFills || []).map((e) => e.opacity ?? 1) };
    this.ox = 0; this.oy = 0; this.opacity = 1;
    this.decor = [];
    this.build();
  }
  build() {
    const sp = this.spec, dark = !!sp.dark;
    const P = fieldParams(sp), ge = P.ge, gs = P.gs;
    this.gi = P.gi;
    this.box = [gs.x, gs.y, gs.w, gs.h];
    this.radius = radiusOf(gs);
    this.dyn = LIQUID ? this.buildFilter(P) : { sig0: ge.frost / Math.sqrt(6) };
    const { D, external } = decorSpecs(sp.layers, P.gi, ge, dark, sp.extraFills || [], { flat: !LIQUID });
    this.decorSpec = D;
    this.external = external;
    if (this.parent) this.mount(this.parent);
    this.apply();
    this.place();
    return this;
  }
  buildFilter(P) {
    const sp = this.spec, { ge, w, h, levels } = P;
    const CA = (ge.dispersion || 0) * .2;
    const fs = fieldSet(P), scale = fs.scale, maxOff = fs.maxOff;
    this.filter.setAttribute('width', w); this.filter.setAttribute('height', h);
    this.filter.replaceChildren();
    const G = new Graph(this.filter);
    const map = G.img(w, h);   // 位移图由 apply() 按当前档位挂（build 末尾就会调到）
    const sig0 = ge.frost / Math.sqrt(6);
    // 背景过闸门（见 Graph.gate：原生壁纸垫在底下时关掉，否则半透明的背景被滤镜结果叠画一遍，发暗）
    const src = G.gate();
    const blur = G.add('feGaussianBlur', { stdDeviation: sig0, edgeMode: 'duplicate' }, [src]);
    const chroma = CA / 2 * maxOff >= .5;
    // 超采样（sp.aa＝相位数，只给没有色散的材质）：Chromium 的 feDisplacementMap 取色是最近邻，折射带里有一圈「先往里
    // 再往外」的折返，折返处放大倍数趋于无穷，背景的一行像素被拉成一级级硬台阶（按下透镜压在开关轨道边上就是一排黑梳齿，
    // 位置一挪还会闪）。同一张位移图按几档略有差别的强度各取一次再平均：采样点沿法线错开约 1 个设备像素，最近邻的台阶
    // 被拆成几级过渡，效果接近双线性；正中不位移，不受影响。错开量 ∝ 位移，折返处（约 1.3pt）跨约 1.4 个设备像素。
    const aa = !chroma && sp.aa > 1 ? sp.aa : 1;
    const facs = chroma ? [1 + CA / 2, 1, 1 - CA / 2] : aa > 1 ? Array.from({ length: aa }, (_, k) => 1 + (k / (aa - 1) - .5) * 2 * AA_SPREAD) : [1];
    const disp = facs.map((f) => G.add('feDisplacementMap', { scale: f * scale, xChannelSelector: 'R', yChannelSelector: 'G' }, [blur._r, map._r]));
    let Gs = disp[0]._r;
    // 逐个并进均值：第 k 张占 1/(k+1)
    if (aa > 1) for (let k = 1; k < aa; k++) Gs = G.comp('arithmetic', Gs, disp[k]._r, [0, k / (k + 1), 1 / (k + 1), 0])._r;
    else if (disp.length > 1) {
      const pick = ['1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0 1', '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1', '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 0 1'];
      const ch = disp.map((d, k) => G.add('feColorMatrix', { type: 'matrix', values: pick[k] }, [d._r]));
      Gs = G.comp('arithmetic', G.comp('arithmetic', ch[0]._r, ch[1]._r, [0, 1, 1, 0])._r, ch[2]._r, [0, 1, 1, 0])._r;
    }
    if (ge.lightIntensity) G.comp('arithmetic', Gs, G.chanGray(map._r, 2)._r, [0, 1, 1, -.5]);
    return { blur, sig0, glass: { fs, map, disp, facs, scale, levels } };
  }
  // 装饰元素插到玻璃元素后面（同一父元素、平铺）
  mount(parent) {
    for (const d of this.decor) d.el.remove();
    this.parent = parent;
    const ref = this.el && this.el.parentNode === parent ? this.el.nextSibling : null;
    this.decor = makeDecor(this.decorSpec, parent, ref);
    if (this.hidden) this.setVisible(false);
    this.place(); this.apply();
    return this;
  }
  get els() { return [this.el, ...this.decor.map((d) => d.el)].filter(Boolean); }
  attach(el) {
    if (LIQUID) el.style.backdropFilter = el.style.webkitBackdropFilter = `url(#${this.id})`;
    el.style.borderRadius = this.radius + 'px';
    if (!el.style.position) el.style.position = 'absolute';
    this.el = el;
    this.place(); this.apply();
    return el;
  }
  place() {
    const b = this.box;
    if (this.el) Object.assign(this.el.style, { left: (this.ox + b[0]) + 'px', top: (this.oy + b[1]) + 'px', width: b[2] + 'px', height: b[3] + 'px' });
    for (const d of this.decor) { d.el.style.left = (this.ox + d.x) + 'px'; d.el.style.top = (this.oy + d.y) + 'px'; }
  }
  moveTo(x, y) { this.ox = x; this.oy = y; this.place(); }
  transform(t, cx, cy) { transformEls(this.els, t, cx, cy); }
  setOpacity(a) { this.opacity = a; this.apply(); }
  setVisible(on) { this.hidden = !on; for (const e of this.els) e.style.display = on ? '' : 'none'; }
  // 额外填充（透镜表面）的颜色：开关旋钮在开 / 关之间换色时跟着走
  setExtraColor(k, css) { for (const d of this.decor) if (d.extra === k && d.css.background !== css) { d.css.background = css; d.el.style.background = css; } }
  set(p) {
    const st = this.state;
    if (p.alpha) p.alpha.forEach((a, i) => { if (a != null) st.alpha[i] = a; });
    if (p.depth != null) st.depth = p.depth;
    if (p.preBlur != null) st.preBlur = p.preBlur;
    if (p.extra) p.extra.forEach((a, i) => { if (a != null) st.extra[i] = a; });
    this.apply();
  }
  apply() {
    const st = this.state, o = this.opacity;
    if (this.el) this.el.style.opacity = (o * st.alpha[this.gi]).toFixed(4);
    // 额外填充（Kyant 的白色表面 alpha = 1 − 按下进度）只按自己的不透明度走，不乘图层系数
    for (const d of this.decor) d.el.style.opacity = (o * (d.extra != null ? clamp(st.extra[d.extra], 0, 1) : st.alpha[d.layer])).toFixed(4);
    const dy = this.dyn;
    if (!dy) return;
    const sig = Math.sqrt(dy.sig0 * dy.sig0 + st.preBlur * st.preBlur).toFixed(3);
    if (!dy.blur) { if (this.el && dy.last !== sig) { dy.last = sig; this.el.style.backdropFilter = this.el.style.webkitBackdropFilter = `blur(${sig}px)`; } return; }
    dy.blur.setAttribute('stdDeviation', sig);
    const gl = dy.glass, k = clamp(st.depth, 0, 1), lv = Math.max(1, Math.ceil(k * gl.levels - 1e-6));
    if (gl.lv !== lv) { gl.lv = lv; gl.map.setAttribute('href', gl.fs.map(lv)); }
    const sc = gl.levels === 1 ? 1 : k / (lv / gl.levels);
    gl.disp.forEach((el, i) => el.setAttribute('scale', (gl.facs[i] * gl.scale * sc).toFixed(3)));
  }
  destroy() { this.filter?.remove(); for (const d of this.decor) d.el.remove(); this.decor = []; }
}

/* ======================================================================
   液滴材质（菜单从按钮长出来）：形状每帧都变，一张 0.5x 图（R 距离场、G/B 位移）逐帧重算；
   滤镜 = 填充 → 磨砂 → 折射 → 按距离场切出的液滴形状写回（细描边线也由距离场切出、跟着融合形状走），约 12 个节点。
   内阴影、边缘高光画成 CSS 元素，按菜单本体摆放（按钮残影消失、接近终态尺寸时才淡入）。光照项省略（运动中看不出）。
   spec = { layers: kit Medium 的两层（同一形状）, dark, fastDpr }
   ====================================================================== */
let sdfBuf = null;
export class MorphGlass {
  constructor(spec) {
    this.spec = spec;
    this.decor = [];
    const [L0, L1] = spec.layers, dark = !!spec.dark;
    this.ge = L1.effects.find((e) => e.type === 'GLASS');
    this.build(L0, L1, dark);
    const ds = decorSpecs([L0, L1], 1, this.ge, dark, [], { fills: false, hair: false, flat: !LIQUID });
    this.decorSpec = ds.D;
    this.external = ds.external;
  }
  build(L0, L1, dark) {
    this.filter = newFilter('lqm');
    this.id = this.filter.id;
    const G = new Graph(this.filter);
    this.img1 = G.img(1, 1);
    // 背景过闸门（见 Graph.gate）：填充、模糊、折射与形状外那一圈都从闸门后的背景出发
    const src = G.gate();
    let F = src;
    for (const fl of L0.fills || []) if (!(fl.blend === 'MULTIPLY' && fl.color.every((v) => v >= .9999))) F = flatFill(G, F, fl.blend, fl.color, fl.opacity);
    const ge = this.ge;
    const blur = G.add('feGaussianBlur', { stdDeviation: ge.frost / Math.sqrt(6), edgeMode: 'duplicate' }, [F]);
    this.scale = 2 * ge.refraction * ge.depth + 1;
    let Gs = G.add('feDisplacementMap', { scale: this.scale.toFixed(3), xChannelSelector: 'G', yChannelSelector: 'B' }, [blur._r, this.img1._r])._r;
    for (const fl of L1.fills || []) if (!(fl.blend === 'MULTIPLY' && fl.color.every((v) => v >= .9999))) Gs = flatFill(G, Gs, fl.blend, fl.color, fl.opacity);
    const DPR = window.devicePixelRatio || 1, K = SDF_RANGE * DPR;
    const sdfA = G.chanA(this.img1._r, 0);
    const m = G.transferA(sdfA._r, 'linear', { slope: K, intercept: .5 - .5 * K });
    let outside = src;
    const hair = (L0.effects || []).find((e) => e.type === 'DROP_SHADOW' && e.blend !== 'NORMAL' && !e.x && !e.y);
    if (hair && !darkBurnLine(hair.blend, dark)) {
      const g = G.transferA(sdfA._r, 'linear', { slope: K, intercept: .5 - .5 * K + (hair.spread || 0) * DPR });
      const ring = G.comp('out', g._r, m._r);
      const p = paintOf(hair.blend, hair.color, 1, dark);
      const c = p.color.match(/[\d.]+/g).slice(0, 3).map((v) => v / 255);
      outside = blendInto(G, outside, p.mode === 'plus-lighter' ? 'LINEAR_DODGE' : p.mode === 'multiply' ? 'MULTIPLY' : 'NORMAL', c, hair.color[3], ring);
      // 原生壁纸垫在底下时背景是透明的，正片叠底会把描边色原样画出来（外圈一道发白的线）：换成 nhPaint 的普通混合
      const nh = GATED && nhPaint(p.mode, c, hair.color[3]);
      if (nh) {
        const sel = G.nhSel();
        const alt = G.comp('in', G.flood(nh.rgb, nh.a)._r, ring._r);
        outside = G.comp('arithmetic', G.comp('out', outside, sel._r)._r, G.comp('in', alt._r, sel._r)._r, [0, 1, 1, 0])._r;
      }
    }
    G.comp('arithmetic', G.comp('in', Gs, m._r)._r, G.comp('out', outside, m._r)._r, [0, 1, 1, 0]);
  }
  /** 挂到玻璃元素上 */
  attach(el) { this.el = el; el.style.backdropFilter = el.style.webkitBackdropFilter = `url(#${this.id})`; return this; }
  /** 整块淡入淡出 */
  fade(a) { this.el.style.opacity = a >= .9999 ? '' : a.toFixed(4); }
  // box：玻璃元素盒子（容器坐标）；sdf(x,y)：融合形状（同一坐标）；center：splay 用的中心；
  // 第四个参数是形状由哪几块拼成，只有磨砂版用（见 frost.js）
  frame(box, sdf, center) {
    const D = this.spec.fastDpr || .5, ge = this.ge;
    const W = Math.max(1, Math.round(box[2] * D)), H = Math.max(1, Math.round(box[3] * D)), N = W * H;
    const X = (i) => box[0] + (i + .5) / D, Y = (j) => box[1] + (j + .5) / D;
    // 暂存按需变大、不逐帧新建（一帧两块各几百 KB，展开一次能攒出十来毫秒的垃圾回收）；下面两遍循环把用到的格子全写一遍
    const S = sdfBuf && sdfBuf.length >= N ? sdfBuf : (sdfBuf = new Float32Array(N));
    for (let j = 0; j < H; j++) { const y = Y(j); for (let i = 0; i < W; i++) S[j * W + i] = sdf(X(i), y); }
    const Dd = ge.depth, RI = ge.refraction, bev = 1, inner = .999 * Dd, rim = RI * .2 * inner, splay = ge.splay || 0;
    const c = canvas(W, H);
    if (!this.img || this.img.width !== W || this.img.height !== H) this.img = c.createImageData(W, H);
    const img = this.img, px = img.data;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const o = j * W + i, d = S[o], q = o * 4;
      px[q] = clamp(.5 - d / SDF_RANGE, 0, 1) * 255; px[q + 3] = 255;
      let sx = 0, sy = 0;
      if (d < 3 && d > -(Dd + bev) - 1) {
        const gg = clamp((d + Dd + bev) / Math.max(1e-5, Dd), 0, 1);
        const magIn = clamp(RI * Dd * Math.pow(gg, 3.5), -inner, inner);
        const tR = clamp((d + bev + 1e-4) / Math.max(1e-5, .7 * bev + 1e-4), 0, 1);
        const mag = magIn + (rim - magIn) * tR;
        const gx = (i < W - 1 ? S[o + 1] : d) - (i > 0 ? S[o - 1] : d), gy = (j < H - 1 ? S[o + W] : d) - (j > 0 ? S[o - W] : d), gl = Math.hypot(gx, gy) || 1;
        const x = X(i) - center[0], y = Y(j) - center[1], pl = Math.hypot(x, y) || 1;
        const Nx = (gx / gl) * (1 - splay) + (x / pl) * splay, Ny = (gy / gl) * (1 - splay) + (y / pl) * splay;
        sx = -Nx * mag; sy = -Ny * mag;
      }
      px[q + 1] = (.5 + sx / this.scale) * 255; px[q + 2] = (.5 + sy / this.scale) * 255;
    }
    c.putImageData(img, 0, 0);
    // 尺寸没变就只换图（改滤镜区域会让浏览器重建整条滤镜，真机一次 15–20ms）
    if (this.lastW !== box[2] || this.lastH !== box[3]) {
      this.lastW = box[2]; this.lastH = box[3];
      this.img1.setAttribute('width', box[2]); this.img1.setAttribute('height', box[3]);
      this.filter.setAttribute('width', box[2]); this.filter.setAttribute('height', box[3]);
    }
    this.img1.setAttribute('href', cv.toDataURL());
  }
  mount(parent, ref) { for (const d of this.decor) d.el.remove(); this.decor = makeDecor(this.decorSpec, parent, ref || null); return this; }
  // 装饰按菜单本体 (x, y, w, h, r) 摆放；尺寸取整到像素、变了才改（带模糊的 inset 阴影每改一次尺寸就要重新光栅化）
  placeDecor(x, y, w, h, r, tf, a = 1) {
    const q = [Math.round(x), Math.round(y), Math.round(w), Math.round(h), Math.round(r)], key = q.join();
    for (const d of this.decor) {
      const s = d.el.style;
      if (d.key !== key) { d.key = key; s.left = q[0] + 'px'; s.top = q[1] + 'px'; s.width = q[2] + 'px'; s.height = q[3] + 'px'; s.borderRadius = q[4] + 'px'; }
      s.transformOrigin = '0 0'; s.transform = tf ? tf(q[0], q[1]) : '';
      s.opacity = a.toFixed(3); s.visibility = a > .002 ? '' : 'hidden';
    }
  }
  setDecorVisible(on) { for (const d of this.decor) d.el.style.display = on ? '' : 'none'; }
  destroy() { this.filter.remove(); for (const d of this.decor) d.el.remove(); this.decor = []; }
}
