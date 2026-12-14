// 协作通知块的玻璃引擎：主页通览里的块、卡边、「收起」键、详情卡都是它画的玻璃（主页 Dock 同一个 WebGPU 渲染器，材质见 materials.js）。
// 和 components/FigmaGlass.svelte（Dock、账户胶囊：一块玻璃一个组件、各管各的）不同，这里十来块玻璃归一个循环管，因为它们会一起动：
//
//   use:glass={{ radius, under, off, morph, moving }}   把一个元素变成玻璃（画布垫在它的内容底下，元素须是定位元素、自成层叠上下文）
//     radius   圆角（数或函数，每帧读；缺省 CARD.radius）
//     smooth   圆角平滑度（缺省 CARD.smooth = 0，同主页 Dock 的普通圆弧；命令面板自己给 0.6）
//     under    函数 → 玻璃背后先把壁纸怎么处理（{ blur, mix, layers, fills, live }）；不给 = 一叠展开时的薄材质（fanUnder）
//     off      这一块现在看不见（叠在后面、正让位给详情卡）：不跟着动画画，有空时补
//     morph    尺寸每帧在变的那一种（详情卡）：用单独的渲染器实例，免得把别的块的中间纹理挤掉
//     cap      函数 → { w, h }：morph 这一块会长到多大（变形的起点与终点里大的那个）。瓦片按它钉成固定大小，见 padOf
//     size     函数 → { w, h }：这一块此刻的准确尺寸（可以是小数）。不给就量布局尺寸（offsetWidth / offsetHeight，是取整过的）——
//              详情卡变形时宽高是小数，按整数画的话玻璃和外壳的裁切边差半个像素，边一格一格地跳
//     clipTo   函数 → 元素：平滑圆角路径（--sq-clip）写到这个元素上，缺省写在块本身。--sq-clip 会继承，写在块上时块里所有子元素
//              都要重算样式
//     clip     形状怎么裁。缺省：画布自己挂 clip-path，--sq-clip 写到 clipTo / 块本身给盖在上面的层用（一叠的卡边还这样）；
//              'host'：画布不挂，--sq-clip 照写，由块自己 clip-path: var(--sq-clip) 把画布、墨层、内容一起裁一次
//              （样式里只在 data-glass 时挂；通知块、「收起」键）；false：都不做，调用方自己裁（详情卡在整张外壳上挂一层，见 GroupDetail）。
//              12-11 起不再让画布与盖在上面的墨层各挂一层 clip-path：两层在圆角上各抗锯齿一次，半覆盖的那圈像素里墨盖不满，
//              玻璃的高光环一点亮一点暗地漏出来，看着像一圈锯齿虚线（维护者 12-11：「白色细弧锯齿感很严重，原来就有」）；
//              尺寸每帧在变时每一层还都要整块重新光栅化
//     moving   函数 → 正在形变
//   use:backdrop={{ blur }}   一张铺满视口的 2D 画布，画虚化过的壁纸（一叠展开时的背景、详情卡背后；代替整屏 backdrop-filter——
//                             那个在手机上每帧都要重算）
//   setBackground(bg, { light, veil })   壁纸从哪来（同 FigmaGlass 的 bg：{ kind: 'image', url, box() } 或 { kind: 'live', subscribe, request }）
//   drive(on) / glassFlush()   同帧驱动，见下
//   setBackground(NATIVE_BG)   手机 App 的原生壁纸垫在 WebView 底下时（lib/nativeHome）：网页采不到壁纸，玻璃、墨层、投影、整屏虚化全交给原生画
//                              （android/.../nh/CollabGL）。这边不建 WebGPU、不拷壁纸，每帧只把各块此刻在哪、多大、多不透明、
//                              谁压着谁打成一包发过去（nhCollab，有变化才发），块上只留字和图标。use:glass / use:backdrop 的这几项只给原生用：
//     z        先后（大的压在上面；同值按文档顺序）：卡边 0 / 1、块 20 − 第几块、「收起」30、详情卡背后的虚化 1000、详情卡 1001
//     ink      墨层：'block' | 'peek' | 'less' | 'detail'（同各自 CSS 渐变，数在 materials.js）
//     shadow   外投影：true 或函数 → 变大进度 0..1（块、详情卡有，卡边与「收起」没有）
//     （backdrop）fill: 函数 → { c: 0 黑 / 1 白, a } 盖在虚化上的那层颜色；plane: 0 = 垫在 Dock 底下（一叠展开时的薄材质）
//
// 三条维护者点过名、不能退回去的规矩（2026-12-10，样稿 collab-notify-demo 上逐条验过）：
//   ① 动的过程中玻璃透出来的背景照样每帧更新，不许「动的时候冻住、停了再补」；
//   ② 玻璃和它所在的块必须同一帧提交：块的位置由脚本逐帧推（详情卡的弹簧、一叠的换位，都不交给合成线程），推完当场 glassFlush()。
//      有驱动在跑时（drive(true)…drive(false)）引擎自己的循环不画，免得用到半新半旧的位置——否则透出来的内容会跟着块挪一下再弹回（「颤抖」）；
//   ③ 每帧按块的准确位置与尺寸画，不许按凑整的尺寸画了再拉伸（背景会被压扁、错开）。
// 省开销只靠这几样：动的时候按屏幕像素 1:1 画（不超采样）、停住两帧后一帧一块地补超采样；看不见的不跟着画；整张虚化壁纸缓存、各块只裁；
// 中间纹理按尺寸共用（渲染器的 maxSizes / maxStatic 放大）；动态壁纸下只是壁纸变了的块每帧最多画几块、轮着来；闲着就停。
// 「虚化壁纸最多每 90ms 重做一次」只在停稳时才算数（fast 为假）：有东西在动的那一段（一叠展开 / 收起、详情卡开合）跟着壁纸每一帧重做——
// 收起时前一半画面还是虚化壁纸为主，它十来帧一秒，整段动画看着就是卡的（维护者 12-13）。
// 另两条（2026-12-10 S25 Edge 真机实测后加，画面逐像素不变）：
//   · 详情卡变形时瓦片钉在固定容量里（padOf），渲染器的中间纹理、背景纹理、上屏画布都不随尺寸重建——原来每帧都是新尺寸，
//     一次展开新建三百多张纹理、合计七亿像素，GPU 排队到两三百毫秒，展开收回只有十几到三十帧；
//   · 只透出虚化壁纸的块（详情卡开稳后、一叠完全展开后）跟着虚化缓存的更新重画（wallSig），不再每个壁纸帧都整块重画。
import { figmaRenderer, loadFigmaGlass, loadImage } from '../../../lib/figmaHomeGlass.svelte.js';
import { nhCollab, onNhActive, onNhResync } from '../../../lib/nativeHome.svelte.js';
import { materialOf, CARD, buildScene } from './materials.js';
import { squirclePath } from './squircle.js';
import { staticRim } from './rim.js';
import { nextFrame } from './frame.js';

/** on：玻璃画得出来（有 WebGPU、设备在，而且主页给了壁纸来源；或原生接管）。为假时各处退回 CSS 磨砂（样式里认元素上的 data-glass="1"）。
 *  native：玻璃由原生画（墨层、投影、整屏虚化也是），网页这边的画布、墨层、投影都不画 */
export const glassState = $state({ on: false, native: false });
/** 原生画玻璃时主页交过来的壁纸来源（同一个对象，免得每次都当成换了来源） */
export const NATIVE_BG = Object.freeze({ kind: 'native' });
let ready = false;   // 设备与两个渲染器都在
const isNative = () => bgDef === NATIVE_BG;
const sync = () => { glassState.native = isNative(); glassState.on = (isNative() || ready) && !!bgDef; };
/** fan：一叠展开时背后那层薄材质的进度 0..1（Overview 按弹簧推）；covered：详情卡开稳了、把别的块都盖住了 */
export const stage = $state({ fan: 0, covered: false });

// 这一块的圆角平滑度（见 opts.smooth）
const smOf = (it) => it.opts.smooth ?? CARD.smooth;
// 动的时候最多按每 CSS 像素几个画布像素画玻璃（停住再补到原倍率 / 超采样，见 runFrame）。
// 玻璃里面是磨砂过的背景（frost 4–8），没有比两个设备像素更细的东西；形状的边是 CSS 裁的、边光是另一张画布，都不靠这张图的清晰度。
// 手机 DPR 3–3.75 时每帧少画一半到七成的像素（拷背景、上传纹理、几道模糊都按这个尺寸算）；DPR ≤ 2 的屏不受影响
const ANIM_S_MAX = 2;
const EDGE_BLEED = 3;   // 同 FigmaGlass：高光与内阴影的掩码外扩几像素，免得 CSS 裁出来的弧边渗进暗底色
let M = 40;             // 渲染器四周要这圈余量采背景（NOTIFICATION_SCENE.margin）
let RC = null, RM = null, SCENE = null, starting = null;
let light = false, veil = { from: 0.52, a: 0.38 }, ver = 0;
const mat = () => materialOf(!light);

function start() {
  if (starting) return starting;
  starting = (async () => {
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    const mod = await loadFigmaGlass();
    const { r, SCENE: S } = await figmaRenderer();
    if (!mod) return false;
    SCENE = S; M = S.margin;
    // 自己的两个渲染器实例（和 Dock 那个共用设备、着色器模块与管线，中间纹理各管各的）：
    //   RC 给一般的块——十来块、几种尺寸，中间纹理按尺寸留 12 套、静态图层 16 套；
    //   RM 给详情卡——形变时尺寸每帧都不同，它自己那几套来回换，不挤 RC 的
    const mk = (opts) => { const x = new mod.FigmaGlassRenderer(r.device, null, opts); x.modules = r.modules; x.pipelines = r.pipelines; return x; };
    RC = mk({ maxSizes: 12, maxStatic: 16 });
    RM = mk({});
    r.device.lost.then(() => shutdown());
    ready = true;
    sync();
    for (const it of items) attach(it);
    bgDef?.request?.();   // 空间视差只在要的时候画：要一帧
    wake();
    return true;
  })().catch((e) => { console.warn('[collabGlass] 退回 CSS 磨砂：', e?.message || e); starting = null; return false; });   // i18n-ignore 只进控制台
  return starting;
}
// 设备丢了 / 壁纸来源撤了：玻璃全部撤掉，样式退回 CSS 磨砂
function shutdown() {
  RC = RM = null; starting = null;
  ready = false;
  sync();
  for (const it of items) { it.ctx = null; unshow(it); for (const t of it.tex.values()) { try { t.destroy(); } catch {} } it.tex.clear(); }
}
// 这一块不画了（来源撤了、设备丢了）：标记去掉，画布藏起来——它垫在元素里，不藏的话最后那一帧会一直盖在退回的磨砂上
function unshow(it) {
  it.shown = false; it.hard = ''; it.dirty = 0; it.ready = false;
  delete it.node.dataset.glass;
  clearClip(it);
  it.canvas.style.display = 'none';
  rimSync(it);
}
// --sq-clip 写在哪（见 opts.clipTo）；记着上次写的，没变就不重写
const clipHost = (it) => (typeof it.opts.clipTo === 'function' && it.opts.clipTo()) || it.node;
function setClip(it, v) {
  const el = clipHost(it);
  if (it.clipEl === el && it.clip === v) return;
  if (it.clipEl && it.clipEl !== el) it.clipEl.style.removeProperty('--sq-clip');
  el.style.setProperty('--sq-clip', v);
  it.clipEl = el; it.clip = v;
}
function clearClip(it) {
  (it.clipEl || it.node).style.removeProperty('--sq-clip');
  it.clipEl = null; it.clip = ''; it.cs = '';   // 下次画时画布位置与路径整套重写
}

// —— 壁纸 ——
// 统一成「一张 2D 画布 + 映射」：{ cv, kx, ky（画布像素 / CSS 像素）, ox, oy（画布左上角在视口里的位置，CSS 像素）}。
// 画布四周都往外延了一圈（边缘像素往外拉）：玻璃要往自己外面取一圈背景，块贴着屏幕边时那一圈落在壁纸外面，不外延就取到空白、显成一道黑边。
let bgDef = null, unsub = null, img = null, imgPad = null, live = null, wallVer = 0, loadingDef = null, idleTimer = 0;
const PAD_IMG = 160, PAD_CSS = 56;

/** 此刻有没有壁纸来源（主页挂着、交了壁纸）。命令面板呼出时据此决定画真玻璃还是退回磨砂：它不在主页里，自己不交壁纸。 */
export const hasBackground = () => !!bgDef;
/** 主页把壁纸来源交过来（CollabHome 调；bg 为空 = 不画玻璃）。light：主页此刻是明亮槽；veil：主页暗角的起点与浓度 */
export function setBackground(bg, o = {}) {
  const l = !!o.light;
  if (l !== light) { light = l; ver++; rimAll(); }
  if (o.veil) veil = o.veil;
  if (bg === bgDef) { wake(); return; }
  try { unsub?.(); } catch {}
  if (isNative()) nativeClear();
  unsub = null; bgDef = bg || null; img = null; imgPad = null; live = null; loadingDef = null; blurs.clear(); wallVer++;
  for (const it of items) { if (it.shown) unshow(it); it.hard = ''; }
  sync();
  if (!bgDef) { for (const d of drops) { d.key = ''; delete d.node.dataset.drop; } return; }
  if (isNative()) { wake(); return; }
  // 有玻璃要画才真去建设备、读壁纸（主页上没有协作在进行时这一层什么都不占）
  if (items.size) feed();
}
function feed() {
  if (!bgDef || isNative()) return;
  start();
  if (bgDef.kind === 'image') {
    if (img || loadingDef === bgDef) return;
    const def = bgDef;
    loadingDef = def;
    loadImage(def.url).then((im) => { if (loadingDef === def) loadingDef = null; if (bgDef !== def) return; img = im; imgPad = padImage(im); wallVer++; wake(); },
      () => { if (loadingDef === def) loadingDef = null; });
  } else if (!unsub) {
    unsub = bgDef.subscribe(onLive);
    bgDef.request?.();
  }
}
// 静态壁纸：缩到长边不超过 2600（4K 原图整张外延要 50MB），四周外延
function padImage(im) {
  const iw = im.naturalWidth, ih = im.naturalHeight;
  if (!(iw > 0) || !(ih > 0)) return null;
  const c = Math.min(1, 2600 / Math.max(iw, ih)), w = Math.round(iw * c), h = Math.round(ih * c), P = PAD_IMG;
  const cv = new OffscreenCanvas(w + 2 * P, h + 2 * P), g = cv.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, P, P, w, h);
  extend(g, cv, P, w, h);
  return { cv, c, P, iw, ih };
}
// 把中间 w×h 那一块的四条边各往外拉 P（四个角用角上的像素）
function extend(g, cv, P, w, h) {
  g.drawImage(cv, P, P, 1, h, 0, P, P, h);
  g.drawImage(cv, P + w - 1, P, 1, h, P + w, P, P, h);
  g.drawImage(cv, P, P, w, 1, P, 0, w, P);
  g.drawImage(cv, P, P + h - 1, w, 1, P, P + h, w, P);
  g.drawImage(cv, P, P, 1, 1, 0, 0, P, P);
  g.drawImage(cv, P + w - 1, P, 1, 1, P + w, 0, P, P);
  g.drawImage(cv, P, P + h - 1, 1, 1, 0, P + h, P, P);
  g.drawImage(cv, P + w - 1, P + h - 1, 1, 1, P + w, P + h, P, P);
}
// 动态壁纸（流光 / 月尘这类 iframe、空间视差）：每画完一帧同步回调，源画布（WebGL / WebGPU）只在这个任务里有效——当场拷进自己的 2D 画布
function onLive(src, box) {
  if (!glassState.on || !items.size) return;
  try { box ||= src.getBoundingClientRect(); } catch { return; }
  const bw = box.width || window.innerWidth, bh = box.height || window.innerHeight;
  if (!(src.width > 0) || !(src.height > 0) || !(bw > 0) || !(bh > 0)) return;
  const kx = src.width / bw, ky = src.height / bh;
  const px = Math.round(PAD_CSS * kx), py = Math.round(PAD_CSS * ky);
  const W = src.width + 2 * px, H = src.height + 2 * py;
  let cv = live?.cv;
  if (!cv || cv.width !== W || cv.height !== H) cv = new OffscreenCanvas(W, H);
  const g = cv.getContext('2d');
  g.drawImage(src, px, py);
  // 外延只拉四条边（角上的很少用到）：从自己这张 2D 画布上拉，不再碰源画布
  g.drawImage(cv, px, py, 1, src.height, 0, py, px, src.height);
  g.drawImage(cv, px + src.width - 1, py, 1, src.height, px + src.width, py, px, src.height);
  g.drawImage(cv, px, py, src.width, 1, px, 0, src.width, py);
  g.drawImage(cv, px, py + src.height - 1, src.width, 1, px, py + src.height, src.width, py);
  live = { cv, kx, ky, ox: box.left - px / kx, oy: box.top - py / ky };
  wallVer++;
  wake();
}
function wallNow() {
  if (!bgDef) return null;
  if (bgDef.kind !== 'image') return live;
  if (!imgPad) return null;
  let b = null;
  try { b = bgDef.box?.(); } catch {}
  if (!b || !(b.width > 0) || !(b.height > 0)) b = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  // 壁纸 <img> 的 object-fit: cover（居中）
  const { iw, ih, c, P, cv } = imgPad;
  const s = Math.max(b.width / iw, b.height / ih), k = c / s;
  return { cv, kx: k, ky: k, ox: b.left + (b.width - iw * s) / 2 - P / k, oy: b.top + (b.height - ih * s) / 2 - P / k };
}
// 虚化过的壁纸：静态的按虚化量缓存整张；动态的按 1/4 分辨率现做，停稳时最多每 90ms 更新一次（虚化过的东西变得慢，看不出），
// 有东西在动时（fast，见 runFrame）壁纸每换一帧就重做
const blurs = new Map();
let canFilter = null, blurN = 0, fast = false, fastUntil = 0;
// 返回值的 gen：这张虚化图的版本（每重做一次加一），wallSig 用它判断只透虚化壁纸的块要不要重画
function blurredWall(q, W) {
  q = Math.round(q);
  if (q <= 0 || !W) return W;
  const isLive = bgDef.kind !== 'image';
  const key = isLive ? 'live|' + q : `${wallVer}|${q}|${W.kx.toFixed(4)}`;
  let e = blurs.get(key);
  const now = performance.now();
  const ds = isLive ? 0.25 : 0.5;
  const cw = Math.max(2, Math.round(W.cv.width * ds)), ch = Math.max(2, Math.round(W.cv.height * ds));
  if (e && e.cv.width === cw && e.cv.height === ch && (!isLive || e.ver === wallVer || (!fast && now - e.at < 90))) {
    return { cv: e.cv, kx: W.kx * ds, ky: W.ky * ds, ox: W.ox, oy: W.oy, gen: e.gen };
  }
  const cv = e && e.cv.width === cw && e.cv.height === ch ? e.cv : new OffscreenCanvas(cw, ch);
  const g = cv.getContext('2d');
  if (canFilter == null) canFilter = 'filter' in g;
  g.clearRect(0, 0, cw, ch);
  if (canFilter) { g.filter = `blur(${(q * W.kx * ds).toFixed(2)}px)`; g.drawImage(W.cv, 0, 0, cw, ch); g.filter = 'none'; }
  else {
    // 没有画布滤镜的浏览器：先缩得很小再放大（双线性），近似一层虚化
    const f = Math.max(2, q * W.kx * ds * 0.75), sw = Math.max(2, Math.round(cw / f)), sh = Math.max(2, Math.round(ch / f));
    const tmp = new OffscreenCanvas(sw, sh), tg = tmp.getContext('2d');
    tg.imageSmoothingQuality = 'high'; tg.drawImage(W.cv, 0, 0, sw, sh);
    g.imageSmoothingQuality = 'high'; g.drawImage(tmp, 0, 0, cw, ch);
  }
  e = { cv, ds, at: now, ver: wallVer, gen: ++blurN };
  blurs.set(key, e);
  while (blurs.size > 6) blurs.delete(blurs.keys().next().value);
  return { cv, kx: W.kx * ds, ky: W.ky * ds, ox: W.ox, oy: W.oy, gen: e.gen };
}

/** 一叠展开时块背后的样子（没在展开时为 null）：清楚的壁纸上按进度叠一层虚化壁纸 + 一层薄黑（明亮主页是薄白） */
export function fanUnder() {
  const f = stage.fan;
  return f > 0.002 ? { blur: CARD.fanBlur, mix: Math.min(1, f), fills: [{ color: light ? 'w' : 'k', a: CARD.fanDim * Math.min(1, f) }], live: f < 0.998 } : null;
}

// —— 画一块 ——
let work2d = null;
function scratch(PW, PH) {
  // 只长不缩：各块尺寸不同，按每块的尺寸重建画布太折腾
  if (!work2d || work2d.width < PW || work2d.height < PH) work2d = new OffscreenCanvas(Math.max(PW, work2d?.width || 0), Math.max(PH, work2d?.height || 0));
  const g = work2d.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.clearRect(0, 0, PW, PH);
  g.imageSmoothingQuality = 'high';
  return g;
}
// 主页的暗角（.wp-veil：radial-gradient(125% 95% at 50% 42%, 透明 from, 黑 a 100%)，铺满视口）画进玻璃背景
function drawVeil(g, x0, y0, kx, ky) {
  if (!(veil.a > 0)) return;
  const W = window.innerWidth, H = window.innerHeight;
  g.save();
  g.setTransform(kx * 1.25 * W, 0, 0, ky * 0.95 * H, (0.5 * W - x0) * kx, (0.42 * H - y0) * ky);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  gr.addColorStop(veil.from, 'rgba(0,0,0,0)');
  gr.addColorStop(1, `rgba(0,0,0,${veil.a})`);
  g.fillStyle = gr;
  g.fillRect(-3, -3, 6, 6);
  g.restore();
}
const items = new Set();
const layersOf = (under) => (under ? under.layers || (under.blur > 0.2 ? [{ blur: under.blur, a: under.mix ?? 1 }] : []) : []);
const blurredLayer = (l) => Math.round(l.blur) > 0;   // 同 blurredWall：取整后为 0 的等于没虚化，直接采清楚的壁纸
// 这一块透出来的壁纸什么时候算「变了」：垫着清楚的壁纸（虚化层没盖满，或有不虚化的层）→ 壁纸每换一帧都算；
// 只透虚化过的 → 跟着虚化图的版本走（动态壁纸的虚化最多每 90ms 重做一次，见 blurredWall）
function wallSig(under, Wl) {
  const layers = layersOf(under);
  if (!layers.some((l) => l.a > 0.999) || layers.some((l) => l.a > 0.001 && !blurredLayer(l))) return 'w' + wallVer;
  let s = 'b';
  for (const l of layers) if (l.a > 0.001) s += ',' + blurredWall(l.blur, Wl).gen;
  return s;
}
// 瓦片四边留多少。一般的块四边各 M。morph 那一块（详情卡）：瓦片钉在一个固定的容量里（cap 给的大小，向上取到 CAP_STEP 的倍数，
// 只长不缩），形状在里面变——瓦片尺寸不变，渲染器的中间纹理、背景纹理、上屏画布就不用每帧按新尺寸重建。
// 多出来的分到两边；左上取整，画布落在整像素上不发虚
// 形状的宽高、位置都可以是小数（详情卡变形时边是一点点挪过去的）：画布元素会被吸附到整设备像素上，所以这里把瓦片左上角
// 对到整设备像素（左、上两边的留白带上那点小数），形状按准确的小数位置画在瓦片里——画布不被重采样，玻璃和外壳的裁切边对得上
const CAP_STEP = 16;
const devFrac = (v, d) => { const s = v * d; return Math.max(0, (s - Math.floor(s + 1e-3)) / d); };
function padOf(it, w, h, geo = null) {
  if (!it.opts.morph) return { l: M, t: M, r: M, b: M };
  const hint = typeof it.opts.cap === 'function' ? it.opts.cap() : null;
  const up = (x) => Math.ceil((x + 1) / CAP_STEP) * CAP_STEP;
  it.capW = Math.max(it.capW || 0, up(Math.max(w, hint?.w || 0)));
  it.capH = Math.max(it.capH || 0, up(Math.max(h, hint?.h || 0)));
  const ex = it.capW - w, ey = it.capH - h;
  let l = M + Math.floor(ex / 2), t = M + Math.floor(ey / 2);
  if (geo && Math.abs(geo.kx - 1) < 1e-3 && Math.abs(geo.ky - 1) < 1e-3) {
    const d = Math.min(4, window.devicePixelRatio || 1);
    l += devFrac(geo.vx - l, d); t += devFrac(geo.vy - t, d);
  }
  return { l, t, r: 2 * M + it.capW - w - l, b: 2 * M + it.capH - h - t };
}
function paint(it, geo, S, Wl, anim = false) {
  const R = it.opts.morph ? RM : RC;
  if (!R || !it.ctx || !Wl) return false;
  const { vx, vy, w, h, kx, ky, r, under } = geo;
  const dev = R.device;
  const pad = padOf(it, w, h, geo);
  // morph：两边留白加起来正好补到固定容量（小数误差不带进尺寸里）
  const TW = it.opts.morph ? it.capW + 2 * M : w + pad.l + pad.r, TH = it.opts.morph ? it.capH + 2 * M : h + pad.t + pad.b;
  const PW = Math.round(TW * S), PH = Math.round(TH * S);
  const g = scratch(PW, PH);
  // 纹理盖住的视口区域：本地 TW × TH（块往外 pad），按元素此刻的缩放映射到视口
  const x0 = vx - pad.l * kx, y0 = vy - pad.t * ky, sw = TW * kx, sh = TH * ky;
  const samp = (src, a) => { g.globalAlpha = a; g.drawImage(src.cv, (x0 - src.ox) * src.kx, (y0 - src.oy) * src.ky, sw * src.kx, sh * src.ky, 0, 0, PW, PH); g.globalAlpha = 1; };
  // 背后：清楚的壁纸上按顺序叠几层虚化壁纸（两种背后之间过渡——详情卡收回到展开着的一叠——就是两层各按进度叠，不用现做中间几档）
  const layers = layersOf(under);
  if (!layers.some((l) => l.a > 0.999)) samp(Wl, 1);
  for (const l of layers) if (l.a > 0.001) samp(blurredLayer(l) ? blurredWall(l.blur, Wl) : Wl, Math.min(1, l.a));
  drawVeil(g, x0, y0, S / kx, S / ky);
  for (const f of under?.fills || []) {
    if (!(f.a > 0.003)) continue;
    g.fillStyle = f.color === 'w' ? `rgba(255,255,255,${f.a})` : `rgba(0,0,0,${f.a})`;
    g.fillRect(0, 0, PW, PH);
  }
  // 背景纹理按尺寸各留一张（动的时候 1:1、停住超采样，来回换不用反复销毁重建）
  const tk = PW + 'x' + PH;
  let tex = it.tex.get(tk);
  if (tex) it.tex.delete(tk);
  else tex = dev.createTexture({ size: [PW, PH], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  it.tex.set(tk, tex);
  while (it.tex.size > (it.opts.morph ? 1 : 2)) { const [k0, t0] = it.tex.entries().next().value; t0.destroy(); it.tex.delete(k0); }
  dev.queue.copyExternalImageToTexture({ source: work2d }, { texture: tex, premultipliedAlpha: true }, [PW, PH]);
  const dpr = Math.min(4, window.devicePixelRatio || 1);
  const cw = Math.round(TW * dpr), ch = Math.round(TH * dpr);
  if (it.canvas.width !== cw) it.canvas.width = cw;
  if (it.canvas.height !== ch) it.canvas.height = ch;
  // 画布与盖在上面的 CSS 层（墨层、悬停提亮）按同一条 Figma 平滑圆角路径裁
  const sm = smOf(it);
  const cs = `${pad.l}|${pad.t}|${TW}|${TH}|${w}|${h}|${r}`;
  if (it.cs !== cs) {
    it.cs = cs;
    const mode = it.opts.clip ?? 'self';
    Object.assign(it.canvas.style, { left: -pad.l + 'px', top: -pad.t + 'px', width: TW + 'px', height: TH + 'px',
      clipPath: mode === 'self' ? `path('${squirclePath(pad.l, pad.t, w, h, r, sm)}')` : '' });
    if (mode !== false) setClip(it, `path('${squirclePath(0, 0, w, h, r, sm)}')`);
  }
  // 形状每帧在变（morph 动画里）：静态图层不按尺寸缓存（缓存只会每帧新建一套纹理），照逐帧路径画进共用纹理
  R.render(buildScene(SCENE, mat(), { w, h, radius: r, smoothing: sm, S, texture: tex, pad }),
    { context: it.ctx, pageColor: [0, 0, 0, 0], edgeBleed: EDGE_BLEED, cacheLayers: !(it.opts.morph && anim) });
  it.lastGeo = { vx, vy, w, h };   // 自测用（scripts/collab-home-preview）：画的时候用的几何
  it.at = performance.now();
  if (!it.shown) { it.shown = true; it.node.dataset.glass = '1'; it.canvas.style.display = 'block'; rimSync(it); }
  return true;
}

function measure(it) {
  const n = it.node;
  if (!n.isConnected) return null;
  let w = n.offsetWidth, h = n.offsetHeight;
  if (!w || !h) return null;                          // display: none（主页被分页盖住）
  const b = n.getBoundingClientRect();
  if (!b.width || !b.height) return null;
  if (b.left > window.innerWidth || b.top > window.innerHeight || b.right < 0 || b.bottom < 0) return null;
  const o = it.opts;
  // 准确的小数尺寸（详情卡变形时）：布局尺寸是取整过的
  const sz = typeof o.size === 'function' ? o.size() : null;
  if (sz && sz.w > 0 && sz.h > 0) { w = sz.w; h = sz.h; }
  const rr = typeof o.radius === 'function' ? o.radius() : o.radius ?? CARD.radius;
  return { vx: b.left, vy: b.top, w, h, kx: b.width / w, ky: b.height / h, r: Math.min(rr, w / 2, h / 2),
           under: typeof o.under === 'function' ? o.under() : o.under || fanUnder() };
}

// —— 帧循环 ——
let raf = 0, quiet = 0, drivers = 0;
const underKey = (u) => (u ? JSON.stringify(u.layers ? u.layers.map((l) => [l.blur.toFixed(1), l.a.toFixed(3)]) : [(u.blur || 0).toFixed(1), (u.mix ?? 1).toFixed(3)]) + JSON.stringify((u.fills || []).map((f) => [f.color, f.a.toFixed(3)])) : '');
/** 有脚本在逐帧推块（on = true 开始、false 结束；成对调）。结束后引擎自己的循环接着跑，补超采样 */
export function drive(on) { drivers = Math.max(0, drivers + (on ? 1 : -1)); wake(); }
/** 驱动方推完这一帧的位置后调：当场量、当场画 */
export function glassFlush() { if (glassState.on) { try { rimAll(); runFrame(); } catch (e) { console.warn('[collabGlass]', e); } } }
// 兜底：一叠背后那层薄材质（stage.fan，整屏虚化）不许没人管地留着。它的进度由 FanBackdrop 里的弹簧推，正常收起不到一秒就到 0；
// 维护者 12-13 截图：一叠早就只剩一块、收起了，整屏虚化还盖着主页，点哪都收不掉——那根弹簧没走完（或者压根没被叫起来），
// 之后再没有东西会去动它。这里不靠响应式、直接看页面：页面上没有展开着的一叠（.stk.fanned）而进度还大于 0，
// 过了 1.5 秒（正常收起的三倍）还这样就直接归零。每次叫醒引擎时查一遍（进度是 0 时什么都不做）
let fanOrphan = 0, fanT = 0;
function fanGuard() {
  if (!(stage.fan > 0.002) || typeof document === 'undefined' || document.querySelector('.stk.fanned')) { fanOrphan = 0; return; }
  const now = performance.now();
  if (!fanOrphan) { fanOrphan = now; clearTimeout(fanT); fanT = setTimeout(fanGuard, 1600); return; }
  if (now - fanOrphan < 1500) return;
  fanOrphan = 0;
  stage.fan = 0;
  wake();
}
// raf：排着的下一帧（取消函数；0 = 没排）。经 nextFrame 排：页面不出帧时由定时器顶上（见 frame.js）
export function wake() { quiet = 0; fanGuard(); if (!raf && glassState.on && typeof requestAnimationFrame === 'function') raf = nextFrame(loop); }
function loop() {
  raf = 0;
  if (!glassState.on) return;
  if (drivers > 0) { raf = nextFrame(loop); return; }
  let more = false;
  try { rimAll(); more = runFrame(); } catch (e) { console.warn('[collabGlass]', e); }
  if (more) raf = nextFrame(loop);
  else if (isNative()) echoSoon();
}
function runFrame() {
  if (isNative()) return runNative();
  if (!RC || document.hidden || (!items.size && !drops.size)) return false;
  const Wl = wallNow();
  if (!Wl) return false;
  const isLive = bgDef.kind !== 'image';
  const dpr = Math.min(4, window.devicePixelRatio || 1);
  const full = dpr <= 2 ? dpr * 2 : dpr;          // 停住时：DPR ≤ 2 做 2× 超采样（同 FigmaGlass）
  // 静态壁纸的映射（窗口大小变了会变）并进硬键；动态壁纸每帧都是新的一张，单独走「只是壁纸变了」那条
  const sig0 = `${ver}|` + (isLive ? 'live' : `${wallVer}|${Wl.kx.toFixed(4)}|${Wl.ox.toFixed(1)},${Wl.oy.toFixed(1)}`);
  // 有东西在动：有人在逐帧推、一叠背后那层薄材质正在进出、或者上一帧刚有块换了位置 / 背后的样子（多留 150ms，收尾那几帧不掉回去）
  const t0 = performance.now();
  fast = drivers > 0 || t0 < fastUntil || (stage.fan > 0.002 && stage.fan < 0.998);
  let np = 0, moving = drivers > 0;
  const later = [], walled = [];
  const doPaint = (it, geo, S, hard, soft, anim = false) => { if (paint(it, geo, S, Wl, anim)) { np++; it.hard = hard; it.soft = soft; it.wall = wallSig(geo.under, Wl); it.low = S < full; } };
  for (const it of items) {
    if (!it.ctx) continue;
    const o = it.opts;
    // 详情卡开稳了、把别的块都盖住：别的块不画（盖着也看不见），收回时再补。
    // 跳过的块身上等着补的记号（dirty / ready）先放下：留着的话下面的「还有没补完的」一直为真，循环永远停不下来
    if (stage.covered && !o.morph) { it.dirty = 0; it.ready = false; continue; }
    const geo = measure(it);
    if (!geo) { it.dirty = 0; it.ready = false; continue; }
    const hard = `${sig0}|${geo.w}x${geo.h},${geo.r.toFixed(1)}`;
    const soft = `${geo.kx.toFixed(3)},${geo.ky.toFixed(3)}|${geo.vx.toFixed(2)},${geo.vy.toFixed(2)}|${underKey(geo.under)}`;
    const stale = !it.shown || hard !== it.hard || soft !== it.soft;
    if (o.off) { it.dirty = 0; it.ready = false; if (stale) later.push([it, geo, hard, soft]); continue; }
    if (stale) {
      moving = true;
      // 第一次、换壁纸、换明暗这种静止时的变化：直接按超采样画；动画里的变化：1:1 画，停住再补
      // 详情卡（morph）挂上来就在变形：第一张也按动画的画法画（1:1、不缓存静态图层）——原来第一张按超采样画，下一帧起又换回 1:1，
      // 两套尺寸的中间纹理各建一遍（首次点开新建四十来张，那一帧六十多毫秒）
      const mv = !!(o.moving && o.moving());
      const anim = (it.shown || (!!o.morph && mv)) && (drivers > 0 || soft !== it.soft || !!geo.under?.live || mv);
      doPaint(it, geo, anim ? Math.min(dpr, ANIM_S_MAX) : full, hard, soft, anim);
      it.dirty = anim ? 2 : 0; it.ready = false;
      continue;
    }
    if (isLive && it.wall !== wallSig(geo.under, Wl)) { walled.push([it, geo, hard, soft]); continue; }
    // 还在变形途中（详情卡按下预备着、还没放手的那一小段：几何没变，但马上要动）不补超采样——补了又要按动画的尺寸重建一遍纹理
    if (it.dirty > 0 && !(o.moving && o.moving()) && --it.dirty === 0 && it.low) it.ready = true;
    if (it.ready) later.push([it, geo, hard, soft]);
  }
  // 只是壁纸换了一帧的那些：一帧最多画 4 块（有东西在动时 2 块），久没画的先画
  if (walled.length) {
    walled.sort((a, b) => (a[0].at || 0) - (b[0].at || 0));
    const cap = moving ? 2 : 4;
    for (const [it, geo, hard, soft] of walled.slice(0, cap)) { doPaint(it, geo, full, hard, soft); it.dirty = 0; it.ready = false; }
  }
  // 排队补画的（看不见的、等着补超采样的）：这一帧别的都没画才画，一帧一块
  if (!moving && !np && later.length) { const [it, geo, hard, soft] = later[0]; doPaint(it, geo, full, hard, soft); it.dirty = 0; it.ready = false; }
  if (moving) fastUntil = t0 + 150;
  // 铺底的虚化壁纸：静态的画一次；动态的跟着虚化壁纸的更新走（停稳时最多每 90ms 一次，有东西在动时每个壁纸帧）
  for (const d of drops) {
    const blur = typeof d.opts.blur === 'function' ? d.opts.blur() : d.opts.blur ?? CARD.fanBlur;
    if (!d.node.isConnected || !d.node.offsetWidth) continue;
    const now = performance.now();
    const key = isLive ? '' : `${sig0}|${blur}|${window.innerWidth}x${window.innerHeight}`;
    if (isLive ? (d.wall === wallVer || (!fast && now - (d.at || 0) < 90)) : key === d.key) continue;
    paintDrop(d, blur, Wl);
    d.key = key; d.wall = wallVer; d.at = now;
  }
  // 闲下来时把一叠展开、详情卡要用的两张虚化壁纸先做好（静态壁纸才缓存得住；一帧做一张）：第一次展开 / 变大的那一帧就不用现做
  if (!isLive && !moving && !np && items.size) {
    for (const q of [CARD.fanBlur, CARD.scrimBlur]) { if (!blurs.has(`${wallVer}|${Math.round(q)}|${Wl.kx.toFixed(4)}`)) { blurredWall(q, Wl); break; } }
  }
  let waiting = false;
  for (const it of items) if (it.dirty > 0 || it.ready) { waiting = true; break; }
  const pending = later.length > (np ? 0 : 1) || walled.length > (moving ? 2 : 4) || waiting;
  quiet = moving || np || pending ? 0 : quiet + 1;
  return quiet < 30;
}
if (typeof document !== 'undefined') {
  // 回到前台：各块重画；藏着那段排下的帧可能再也不来（WebView 刚回前台还没开始出帧），撤掉重排；原生那边整包重发一次
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    for (const it of items) it.hard = '';
    if (raf) { raf(); raf = 0; }
    nativeLast = '';
    wake();
  });
  // 有动静就起：DOM / 样式变了（过渡、换位都会改 style 或 class）、点按、动画开始、窗口变了。循环本身很轻（闲着 30 帧就停）
  // 滚动不改 DOM：通览（手机）与各列（宽屏）滚起来时块在动，同样要跟着画（scroll 不冒泡，捕获阶段接得到）
  for (const ev of ['pointerdown', 'pointerup', 'transitionrun', 'animationstart', 'resize', 'scroll', 'wheel']) addEventListener(ev, () => { if (items.size) wake(); }, { passive: true, capture: true });
}
// 只盯通览自己那一层的 DOM 变化（整页都盯太吵：别的分页在流式输出时每帧都在变）
// 可以同时盯几处：命令面板在主页上呼出时它的几块也是这个引擎画的（palette/tile.js），原来只记一处、后来的顶掉先来的——
// 面板一开，通览那一层就没人盯了，面板收起后通览里的变化不再叫醒引擎
let mo = null;
const moRoots = new Set();
function watch(node) {
  const root = node.closest('.collab-home') || node.parentElement;
  if (!root || moRoots.has(root) || typeof MutationObserver === 'undefined') return;
  mo ||= new MutationObserver(() => wake());
  mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'inert'] });
  moRoots.add(root);
}

function attach(it) {
  if (isNative()) return;
  const R = it.opts.morph ? RM : RC;
  if (!R || it.ctx) return;
  try { it.ctx = R.configure(it.canvas); } catch (e) { console.warn('[collabGlass]', e); }
}
// 最后一块玻璃卸下一阵子之后：壁纸的订阅、拷下来的画面、虚化缓存、盯 DOM 的观察器都放掉（设备与渲染器留着，再有块时接着用）
function release() {
  if (items.size) return;
  try { unsub?.(); } catch {}
  unsub = null; live = null; img = null; imgPad = null; loadingDef = null; work2d = null;
  blurs.clear();
  mo?.disconnect(); mo = null; moRoots.clear();
}
/** Svelte action：把这个元素变成一块玻璃 */
export function glass(node, opts = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'gl-fg';
  it_seq++;
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, { position: 'absolute', zIndex: '-1', display: 'block', pointerEvents: 'none' });
  node.prepend(canvas);
  const it = { id: 'g' + it_seq, node, canvas, ctx: null, opts: opts || {}, tex: new Map(), shown: false, hard: '', soft: '', wall: -1, dirty: 0, ready: false, low: false, at: 0 };
  if (isNative()) canvas.style.display = 'none';
  items.add(it);
  clearTimeout(idleTimer);
  if (ready) attach(it);
  feed();
  // 空间视差只在要的时候画：没有块的那段时间里它画的帧这边没收，手上的是旧的，要一帧新的
  if (bgDef && bgDef.kind !== 'image') bgDef.request?.();
  watch(node);
  // 边光（暗色主页）：尺寸不常变的这几样各挂一张画布；详情卡每帧在变，它自己画（GroupDetail）
  if (!it.opts.morph) { it.rim = staticRim(node); rimWatch(it); }
  wake();
  return {
    update(o) { it.opts = o || {}; wake(); },
    destroy() {
      items.delete(it);
      for (const t of it.tex.values()) { try { t.destroy(); } catch {} }
      canvas.remove();
      if (it.rim) { rimUnwatch(it); it.rim.destroy(); it.rim = null; }
      delete node.dataset.glass;
      clearClip(it);
      if (!items.size) { clearTimeout(idleTimer); idleTimer = setTimeout(release, 15000); }
      if (isNative()) wake();   // 原生那边把这一块撤掉
    },
  };
}

// —— 边光（glass/rim.js）：盖在墨层上面的一圈高光，玻璃画没画上都有（没画上时块按普通圆角，边光也按普通圆角画）——
// 什么时候重对：挂上、尺寸变了（ResizeObserver）、明暗换了、玻璃画上 / 撤掉、引擎每跑一帧（量亚像素位置，没变就什么都不做）
function rimSync(it) {
  if (!it.rim) return;
  const n = it.node;
  if (!n.isConnected) return;
  const w = n.offsetWidth, h = n.offsetHeight;
  if (!w || !h) return;
  const b = n.getBoundingClientRect();
  const o = it.opts;
  const rr = typeof o.radius === 'function' ? o.radius() : o.radius ?? CARD.radius;
  // 带着缩放（换位、按下）时量到的不是布局位置。布局尺寸是取整过的（真实高度常是小数），差不到半个像素不算缩放
  it.rim.sync({ left: b.left, top: b.top, w, h, scaled: Math.abs(b.width - w) > 0.5 || Math.abs(b.height - h) > 0.5,
    r: Math.min(rr, w / 2, h / 2), smooth: it.shown ? smOf(it) : 0, edge: mat().edge, tag: ver });
}
function rimAll() { for (const it of items) if (it.rim) rimSync(it); }
const rimOf = new WeakMap();
let rimRO = null;
function rimWatch(it) {
  rimOf.set(it.node, it);
  if (typeof ResizeObserver === 'undefined') { rimSync(it); return; }
  rimRO ||= new ResizeObserver((es) => { for (const e of es) { const x = rimOf.get(e.target); if (x) rimSync(x); } });
  rimRO.observe(it.node);
}
function rimUnwatch(it) { rimOf.delete(it.node); rimRO?.unobserve(it.node); }

// —— 铺底的虚化壁纸 ——
const drops = new Set();
function paintDrop(d, blur, Wl) {
  const W = window.innerWidth, H = window.innerHeight;
  // 虚化过的东西不缺细节：按半分辨率画
  const cw = Math.max(2, Math.round(W * 0.5)), ch = Math.max(2, Math.round(H * 0.5));
  const cv = d.node;
  if (cv.width !== cw) cv.width = cw;
  if (cv.height !== ch) cv.height = ch;
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, cw, ch);
  const B = blurredWall(blur, Wl);
  g.drawImage(B.cv, (0 - B.ox) * B.kx, (0 - B.oy) * B.ky, W * B.kx, H * B.ky, 0, 0, cw, ch);
  drawVeil(g, 0, 0, cw / W, ch / H);
  d.node.dataset.drop = '1';
}
/** Svelte action（挂在 <canvas> 上，画布须铺满视口）：画虚化过的壁纸。画上之后画布带 data-drop="1"（没画上时调用方退回 CSS backdrop-filter） */
export function backdrop(node, opts = {}) {
  const d = { node, opts: opts || {}, key: '', wall: -1, at: 0 };
  drops.add(d);
  wake();
  return {
    update(o) { d.opts = o || {}; d.key = ''; wake(); },
    destroy() { drops.delete(d); if (isNative()) wake(); },
  };
}

// —— 原生分支（NATIVE_BG）：每帧量一遍、打成一包发给原生（android/.../nh/CollabGL；格式见那边的 parse）——
let it_seq = 0, nativeLast = '';
const r2 = (v) => Math.round(v * 100) / 100;
// 元素此刻实际的不透明度：自己与祖先的 opacity 连乘（含 WAAPI 动画中的值），visibility:hidden / display:none 算 0。只走到主页根
function opacityOf(el) {
  let a = 1;
  for (let n = el; n && n !== document.body && a > 0.001; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || (n === el && cs.visibility === 'hidden')) return 0;
    a *= parseFloat(cs.opacity);
    if (n.classList.contains('home') || n.classList.contains('dh')) break;
  }
  return Math.max(0, Math.min(1, a || 0));
}
// 祖先里会裁切的（overflow 不是 visible，通览与宽屏各列的滚动容器）：此刻的可见范围交集。祖先链挂上之后不变，记一次
function clipsOf(it) {
  if (!it.clipEls) {
    it.clipEls = [];
    for (let n = it.node.parentElement; n && n !== document.body; n = n.parentElement) {
      if (n.classList.contains('home') || n.classList.contains('dh')) break;
      const cs = getComputedStyle(n);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') it.clipEls.push(n);
    }
  }
  if (!it.clipEls.length) return 0;
  let x0 = -1e5, y0 = -1e5, x1 = 1e5, y1 = 1e5;
  for (const n of it.clipEls) { const b = n.getBoundingClientRect(); x0 = Math.max(x0, b.left); y0 = Math.max(y0, b.top); x1 = Math.min(x1, b.right); y1 = Math.min(y1, b.bottom); }
  return [r2(x0), r2(y0), r2(x1), r2(y1)];
}
function inkOf(kind) {
  const m = mat();
  if (!kind || !(m.inkTop > 0 || m.inkKneeA > 0 || m.inkKneeAL > 0)) return 0;
  if (kind === 'block') return [m.inkTop, m.inkKnee, m.inkKneeA, m.inkBot];
  if (kind === 'detail') return [m.inkTop, m.inkKneeL, m.inkKneeAL, m.inkBot];
  if (kind === 'peek') return [m.inkKneeA, 0.5, (m.inkKneeA + m.inkBot) / 2, m.inkBot];
  if (kind === 'less') { const c = m.inkTop * 0.85; return [c, 0.5, c, c]; }
  return 0;
}
function matOut() {
  const m = mat();
  return { f: m.frost, rf: m.refraction, dp: m.depth, ds: m.dispersion, sp: m.splay, li: m.light, an: m.angle, bv: m.bevel,
           lf: m.lift, rm: m.rim, rr: m.rimR, sm: CARD.smooth, da: m.dropA, dy: m.dropY, db: r2(m.dropR * 0.8454) };
}
const zOf = (o, d) => (typeof o.z === 'number' ? o.z : d);
function byPaint(a, b) {
  if (a.z !== b.z) return a.z - b.z;
  return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}
function runNative() {
  if (document.hidden) return false;
  const list = [];
  let measured = 0;
  for (const it of items) {
    const o = it.opts, n = it.node;
    // off（叠在后面、正让位给详情卡）这里不看：那些块此刻都是透明的，量到的不透明度就是 0；
    // 换位开头那一帧 off 还没跟着更新（换位已经开演、块已经看得见），按它跳过的话玻璃会缺一帧
    if (stage.covered && !o.morph) continue;
    if (!n.isConnected) continue;
    // 尺寸：详情卡变形时可以给小数尺寸（opts.size，网页那边按它画裁切）；没有就是布局尺寸
    const sz = typeof o.size === 'function' ? o.size() : null;
    const w = sz?.w > 0 ? sz.w : n.offsetWidth, h = sz?.h > 0 ? sz.h : n.offsetHeight;
    if (!w || !h || !n.offsetWidth) continue;                // display: none（主页被分页盖住）
    measured++;
    const a = opacityOf(n);
    const b = n.getBoundingClientRect();
    if (a <= 0.001 || b.right < 0 || b.bottom < 0 || b.left > innerWidth || b.top > innerHeight) continue;
    const rr = typeof o.radius === 'function' ? o.radius() : o.radius ?? CARD.radius;
    const r = Math.min(rr, w / 2, h / 2);
    if (!it.shown) { it.shown = true; n.dataset.glass = '1'; it.canvas.style.display = 'none'; }
    // 盖在上面的层（墨层已经交给原生，这里是悬停 / 按下的提亮层与内容）照旧按同一条平滑圆角裁：路径只在尺寸变了时重写
    const mode = o.clip ?? 'self';
    const cs = `${w}|${h}|${r}`;
    if (mode !== false && it.cs !== cs) { it.cs = cs; setClip(it, `path('${squirclePath(0, 0, w, h, r, smOf(it))}')`); }
    const under = typeof o.under === 'function' ? o.under() : o.under || fanUnder();
    const layers = layersOf(under);
    const e = { i: it.id, x: r2(b.left), y: r2(b.top), w: r2(w), h: r2(h), sx: +(b.width / w).toFixed(4), sy: +(b.height / h).toFixed(4), r: r2(r), a: +a.toFixed(3) };
    const c = clipsOf(it); if (c) e.c = c;
    const k = inkOf(o.ink); if (k) e.k = k.map((v) => +v.toFixed(4));
    if (o.shadow) e.s = +(typeof o.shadow === 'function' ? o.shadow() : 0).toFixed(4);
    if (layers.length) e.u = layers.flatMap((l) => [Math.round(l.blur), +Math.min(1, l.a ?? 1).toFixed(4)]);
    const fills = (under?.fills || []).filter((f) => f.a > 0.003);
    if (fills.length) e.f = fills.flatMap((f) => [f.color === 'w' ? 1 : 0, +f.a.toFixed(4)]);
    if (o.morph) { const cp = typeof o.cap === 'function' ? o.cap() : null; e.m = [Math.ceil(cp?.w || w), Math.ceil(cp?.h || h)]; }
    list.push({ z: zOf(o, 10), node: n, e, sm: smOf(it) });
  }
  for (const d of drops) {
    const host = d.node.parentElement;
    if (!host || !host.isConnected || !host.offsetWidth) continue;
    measured++;
    const o = d.opts;
    // 垫在 Dock 底下的那一层（一叠背后的薄材质）再按进度封顶：进度已经归零而节点还没撤掉时不画
    const a = Math.min(opacityOf(host), o.plane === 0 ? Math.min(1, stage.fan) : 1);
    if (a <= 0.001) continue;
    const blur = typeof o.blur === 'function' ? o.blur() : o.blur ?? CARD.fanBlur;
    const f = typeof o.fill === 'function' ? o.fill() : o.fill;
    const e = { b: 1, q: Math.round(blur), a: +a.toFixed(3), p: o.plane ?? 1 };
    if (f) e.f = [f.c ? 1 : 0, +(+f.a).toFixed(4)];
    list.push({ z: zOf(o, 999), node: host, e });
  }
  // 有块却一块都量不到：主页整页藏着（display: none）。不发，原生留着离开前的样子，露面时再补
  if ((items.size || drops.size) && !measured) return false;
  list.sort(byPaint);
  // 平滑度原生那边是整场一个数：有协作卡在画就照它们的（0），只有命令面板时照面板的
  const sms = list.filter((x) => x.sm != null).map((x) => x.sm);
  const j = JSON.stringify({ L: light ? 1 : 0, m: { ...matOut(), sm: sms.length ? Math.min(...sms) : CARD.smooth }, o: list.map((x) => x.e) });
  const changed = j !== nativeLast && nhCollab(j);
  if (changed) nativeLast = j;
  quiet = changed || drivers > 0 ? 0 : quiet + 1;
  return quiet < 30;
}
// 停稳后补发一次最后那一包（每个不同的收尾画面只补一次）：原生那边万一漏了、错过了最后一包，画面就停在半路
//（整屏虚化还盖着、块上没有玻璃），而这边以为已经发过、不会再发——补这一次它就能自己回正。内容没变，原生收到不重画玻璃
let echoT = 0, nativeEcho = '';
function echoSoon() {
  clearTimeout(echoT);
  echoT = setTimeout(() => {
    if (!isNative() || !nativeLast || nativeLast === nativeEcho || (typeof document !== 'undefined' && document.hidden)) return;
    if (nhCollab(nativeLast)) nativeEcho = nativeLast;
  }, 900);
}
/** 原生那边画的可能和这边对不上了（主页重新露面、回到前台、原生壁纸重新开始逐帧）：整包重发 */
export function nativeResync() { if (!isNative()) return; nativeLast = ''; nativeEcho = ''; wake(); }
// 原生接管 / 交还：交还时它已经清掉了画的东西；再接管时整包重发
onNhActive(() => { nativeLast = ''; nativeEcho = ''; if (isNative()) wake(); });
onNhResync(nativeResync);
// 撤掉原生那边画的（换回网页自己画、换了壁纸来源）
function nativeClear() {
  if (nativeLast === '') return;
  nativeLast = '';
  nhCollab(JSON.stringify({ L: light ? 1 : 0, o: [] }));
}
// 主页露面（从分页回来）：藏着那段没发，整包补一次（不管记没记着「藏着时有变化」——那个记号要靠藏着时跑过一帧才立得起来）
export function nativeShown() { nativeResync(); }

// 自测用（scripts/collab-home-preview、样稿的 tools/perf.mjs 同款）：看每块玻璃画的时候用的几何
if (typeof globalThis !== 'undefined') { globalThis.__collabGlassItems = () => items; globalThis.__collabGlassStage = () => stage; }
