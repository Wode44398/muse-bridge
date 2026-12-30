// 主页的玻璃引擎：底部 Dock、右上账户胶囊、协作通览的块 / 卡边 /「收起」/ 详情卡都是它画的，同一套果冻玻璃
//（glass/jelly：一份着色器、一套材质，Dock 与胶囊用「清」档）。归一个循环管，因为它们会一起动：
//
//   use:glass={{ radius, under, off, morph, moving }}   把一个元素变成玻璃（画布垫在它的内容底下，元素须是定位元素、自成层叠上下文）
//     radius   圆角（数或函数，每帧读；缺省 CARD.radius）
//     tone     'clear' = 清档：只托图标、不托字的底座（Dock）；缺省是托字的卡片；函数 → 0（清档）..1（托字），账户胶囊长成菜单时用
//     ink      是什么块：'block' | 'peek'（叠在后面露出的卡边，deep：退后多少）| 'less'（「收起」键）| 'detail' | 'menu'（账户菜单）；定墨层与乳白
//     shadow   外投影：true 或函数 → 变大进度 0..1；不给就只有很轻的一层
//     strength 折射强度 0..1（数或函数，主页入场时从 0 拉起来）；缺省 1
//     under    函数 → 玻璃背后先把壁纸怎么处理（{ blur, mix, layers, fills }）；不给 = 一叠展开时的薄材质（fanUnder）
//     off      这一块现在看不见（叠在后面、正让位给详情卡）：不画
//     morph    尺寸每帧在变的那一种（详情卡、账户菜单）：画布按 cap() 钉成固定大小，形状在里面变
//     cap      函数 → { w, h }：morph 这一块会长到多大（变形的起点与终点里大的那个）；false = 这会儿停着，画布按原样大小
//     size     函数 → { w, h }：这一块此刻的准确尺寸（可以是小数）。不给就量布局尺寸（offsetWidth / offsetHeight，是取整过的）
//     moving   函数 → 正在形变
//     touch    接手指：按下压扁、拖动伸长、松手晃平。true = 自己接；'parent' = 父元素接。give：整块跟着变形多少（0 = 只在手指下亮起来）
//     flow     移动、变大时四边跟着弓起多少（缺省 1，0 = 不）；calm：函数 → 不演动效；content：函数 → 跟着轻轻挪的那层内容
//     track    函数 → 另外要盯样式的节点：这一块会跟着祖先或 WAAPI 动画走（开机落位、转场、液态按压、淡入淡出）时给，
//              动的那段逐帧重画（lib/trackMotion）
//     onshown  玻璃画上 / 撤掉时调（true / false）
//     z        先后（大的压在上面；同值按文档顺序），只给原生用：卡边 0 / 1、Dock 5、块 20 − 第几块、胶囊与「收起」30、
//              详情卡背后的虚化 1000、详情卡 1001
//     jelly    false = 不走果冻玻璃、走原来那套 Figma 玻璃（命令面板的几块：形状是 Figma 平滑圆角，果冻那份只画普通圆角）。
//              smooth / clip 只有这一路用
//   use:backdrop={{ blur }}   一张铺满视口的画布，画虚化过的壁纸（一叠展开时的背景、详情卡背后；代替整屏 backdrop-filter——
//                             那个在手机上每帧都要重算）。fill: 函数 → { c: 0 黑 / 1 白, a } 盖在上面的颜色，只给原生用（网页那层是 CSS）
//   setBackground(bg, { light, veil })   壁纸从哪来（{ kind: 'image', url, box() } 或 { kind: 'live', subscribe, request }）
//   drive(on) / glassFlush()   同帧驱动，见下
//   setBackground(NATIVE_BG)   手机 App 的原生壁纸垫在 WebView 底下时（lib/nativeHome）：网页采不到壁纸，玻璃、投影、整屏虚化全交给原生画
//                              （android/.../nh/JellyGL，着色器由 glass/jelly/glsl.mjs 从网页那份转写）。这边不建 WebGPU、不拷壁纸，
//                              照样推形变，每帧把各块此刻的数据、不透明度、谁压着谁打成一包发过去（nhGlass，有变化才发），块上只留字和图标
//
// 三条维护者点过名、不能退回去的规矩（2026-12-10，样稿 collab-notify-demo 上逐条验过）：
//   ① 动的过程中玻璃透出来的背景照样每帧更新，不许「动的时候冻住、停了再补」；
//   ② 玻璃和它所在的块必须同一帧提交：块的位置由脚本逐帧推（详情卡的弹簧、一叠的换位，都不交给合成线程），推完当场 glassFlush()。
//      有驱动在跑时（drive(true)…drive(false)）引擎自己的循环不画，免得用到半新半旧的位置——否则透出来的内容会跟着块挪一下再弹回（「颤抖」）；
//   ③ 每帧按块的准确位置与尺寸画，不许按凑整的尺寸画了再拉伸（背景会被压扁、错开）。
// 开销：壁纸每换一帧只做一次共用的模糊金字塔，每块一次绘制，形变不建纹理；什么都没变就不画，闲着就停。
import { figmaRenderer, loadFigmaGlass, loadImage, homeGlass, GLASS_OK, GL_OK } from '../../../lib/figmaHomeGlass.svelte.js';
import { nhGlass, onNhActive, onNhResync } from '../../../lib/nativeHome.svelte.js';
import { trackMotion } from '../../../lib/trackMotion.js';
import { materialOf, CARD, buildScene } from './materials.js';
import { squirclePath } from './squircle.js';
import { staticRim } from './rim.js';
import { nextFrame } from './frame.js';
import { surround } from './clip.js';
import { jellyStart, jellyUse, jellyConfigure, jellyStop, jellyWall, jellyLive, jellyAttach, jellyDetach, jellyFrame, jellyStep, jellyRest, jellyPad, jellyData, jellyNative, jellyDrop, jellyDropReset, jellyReady } from './jelly/path.js';
import { MATERIAL } from './jelly/wgsl.js';

/** on：玻璃画得出来（有 WebGPU 或 WebGL2、设备在，而且主页给了壁纸来源；或原生接管）。为假时各处退回 CSS 磨砂（样式里认元素上的 data-glass="1"）。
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
const EDGE_BLEED = 3;   // 高光与内阴影的掩码外扩几像素，免得 CSS 裁出来的弧边渗进暗底色
let M = 40;             // 渲染器四周要这圈余量采背景（NOTIFICATION_SCENE.margin）
let RC = null, SCENE = null, starting = null;
let light = false, veil = { from: 0.52, a: 0.38 }, ver = 0;
const mat = () => materialOf(!light);

// 用 WebGL2 画（jelly/gl.js，同一份着色器）：没有 WebGPU 的 WebKit 一开始就是，有 WebGPU 却起不来的中途换过来（见 fail）
let viaGL = GL_OK && !navigator.gpu;
async function startGPU() {
  const mod = await loadFigmaGlass();
  const { r, SCENE: S } = await figmaRenderer();
  SCENE = S; M = S.margin;
  // 命令面板那几块用的渲染器实例（和别处共用设备、着色器模块与管线，中间纹理各管各的）
  RC = new mod.FigmaGlassRenderer(r.device, null, { maxSizes: 12, maxStatic: 16 });
  RC.modules = r.modules; RC.pipelines = r.pipelines;
  // 着色器、管线不合法时 WebGPU 不抛异常，只在错误域里报：不查的话标记照挂、画布却是空的
  r.device.pushErrorScope('validation');
  jellyStart(r.device);
  const bad = await r.device.popErrorScope();
  if (bad) throw new Error(bad.message);
  return { lost: r.device.lost };
}
async function startGL() {
  const r = await (await import('./jelly/gl.js')).JellyGL.create();
  jellyUse(r);
  return { lost: r.lost };
}
let current = null;
function start() {
  if (starting) return starting;
  starting = (async () => {
    if (!GLASS_OK) return false;
    const { lost } = await (viaGL ? startGL() : startGPU());
    // 只认眼下用着的这一个：已经换掉的旧设备之后才报丢失，不能把正在画的拆了
    current = lost;
    lost.then(() => { if (current === lost) { shutdown(); heal(); } });
    ready = true;
    sync();
    for (const it of items) attach(it);
    bgDef?.request?.();   // 空间视差只在要的时候画：要一帧
    wake();
    return true;
  })().catch((e) => { starting = null; if (lostLog.length || e?.lost) heal(); else fail(e); return false; });
  return starting;
}
// 设备丢了 / 壁纸来源撤了：玻璃全部撤掉，样式退回 CSS 磨砂
function shutdown() {
  RC = null; starting = null; current = null;
  jellyStop();
  ready = false;
  sync();
  for (const it of items) { it.ctx = null; if (it.jel) jellyDetach(it); unshow(it); for (const t of it.tex.values()) { try { t.destroy(); } catch {} } it.tex.clear(); }
  for (const d of drops) jellyDropReset(d);
}
/** 再起一次（壁纸来源还在、玻璃却没起来时）。桌面主页的壁纸层重挂之后也调（见 DesktopHome 的 gpuEpoch） */
export function glassRetry() { if (!ready && items.size) feed(); }
// 画不了了：WebKit 上先从 WebGPU 换到 WebGL2（画出来是同一块玻璃）；再不行，玻璃全撤，
// 两个主页都换到各自的退路（homeGlass.failed；重新打开页面才再试）
function fail(e) {
  console.warn('[homeGlass] 玻璃画不了，换退路：', e?.message || e);   // i18n-ignore 只进控制台
  const next = GL_OK && !viaGL;
  if (next) { viaGL = true; lostLog = []; } else homeGlass.failed = true;
  shutdown();
  if (next) setTimeout(glassRetry, 0);
}
// 画的途中抛错：偶尔一次不管，连着几帧都这样就换退路，不留一块空的在那
let errN = 0;
function guard(f) {
  try { const v = f(); errN = 0; return v; }
  catch (e) { console.warn('[homeGlass]', e); if (++errN >= 3) { errN = 0; fail(e); return false; } return true; }   // 还没到三次：下一帧再试
}
// GPU 进程崩溃 / 重启（睡眠唤醒、驱动重置）会把设备一起带走：等它起来再建一个，起不来就隔久一点再试。
// 一分钟内到第 5 次就不再试，换退路
let lostLog = [];
function heal() {
  // iPhone 切到后台时系统常把 WebGL 的上下文收走，这时重建多半也起不来：等回到前台再说（见下面的 visibilitychange），不耗次数
  if (viaGL && document.hidden) return;
  const now = Date.now();
  lostLog = lostLog.filter((t) => now - t < 60000);
  lostLog.push(now);
  if (lostLog.length <= 4) setTimeout(glassRetry, 800 * lostLog.length); else fail(new Error('GPU 设备反复丢失'));   // i18n-ignore 只进控制台
}
// 这一块不画了（来源撤了、设备丢了）：标记去掉，画布藏起来——它垫在元素里，不藏的话最后那一帧会一直盖在退回的磨砂上
function unshow(it) {
  if (it.shown) it.opts.onshown?.(false);
  it.shown = false; it.hard = ''; it.dirty = 0; it.ready = false;
  delete it.node.dataset.glass; delete it.node.dataset.jelly; it.jkey = '';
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
// 统一成「一张图 + 映射」：{ cv, kx, ky（图的像素 / CSS 像素）, ox, oy（图的左上角在视口里的位置，CSS 像素）}。
// 果冻玻璃直接拿缩小过的位图（small）进显存；命令面板那几块要 2D 画布（imgPad，用到时才做），四周都往外延了一圈（边缘像素往外拉）：玻璃要往自己外面取一圈背景，块贴着屏幕边时那一圈落在壁纸外面，不外延就取到空白、显成一道黑边。
let bgDef = null, unsub = null, img = null, small = null, imgOf = null, imgPad = null, live = null, wallVer = 0, loadingDef = null, idleTimer = 0;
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
  // 换壁纸、切明暗：新的一张就绪之前留着旧的画面，不让玻璃先消失一下。只有从静态换成动态时先撤——它起得慢，
  // 这段时间玻璃里一直透着上一张不对（动态换动态不撤：明暗通用的壁纸切明暗也走这条，分不出来）
  const from = bgDef, keep = !!from && !!bg && from !== NATIVE_BG && bg !== NATIVE_BG && !(from.kind === 'image' && bg.kind !== 'image');
  unsub = null; bgDef = bg || null; live = null; loadingDef = null; imgPad = null; blurs.clear(); wallVer++;
  if (!keep) { img = null; small = null; imgOf = null; for (const it of items) if (it.shown) unshow(it); }
  for (const it of items) it.hard = '';
  sync();
  if (!bgDef) { for (const d of drops) { d.key = ''; jellyDropReset(d); } return; }
  if (isNative()) { wake(); return; }
  // 有玻璃要画才真去建设备、读壁纸（主页上没有协作在进行时这一层什么都不占）
  if (items.size) feed();
}
function feed() {
  if (!bgDef || isNative()) return;
  start();
  if (ready) for (const it of items) attach(it);   // 原生画的那段时间里新挂上的块还没配过画布
  if (bgDef.kind === 'image') {
    if (loadingDef === bgDef || imgOf === bgDef) return;
    const def = bgDef;
    loadingDef = def;
    (def.load ? def.load() : loadImage(def.url).then((im) => ({ source: im, width: im.naturalWidth, height: im.naturalHeight })))
      .then(async (p) => ({ p, b: await shrink(p) }))
      .then(({ p, b }) => { if (loadingDef === def) loadingDef = null; if (bgDef !== def) return; img = p; small = b; imgOf = def; imgPad = null; wallVer++; wake(); },
        // 新的一张取不到：旧画面不能一直透着，撤掉、退回磨砂
        () => { if (loadingDef === def) loadingDef = null; if (bgDef !== def) return; img = null; small = null; imgOf = null; for (const it of items) if (it.shown) unshow(it); });
  } else if (!unsub) {
    unsub = bgDef.subscribe(onLive);
    bgDef.request?.();
  }
}
const LONG = 2600;
// 静态壁纸缩到长边不超过 2600（4K 原图进显存要 50MB）：在浏览器的后台线程缩，主线程不画大图
async function shrink({ source, width, height }) {
  const c = Math.min(1, LONG / Math.max(width, height));
  try { return await createImageBitmap(source, { resizeWidth: Math.round(width * c), resizeHeight: Math.round(height * c), resizeQuality: 'high' }); }
  catch { return source; }
}
// 命令面板用的那份：2D 画布，四周外延（从缩好的位图画，不再碰原图）
function padImage(bmp, iw) {
  const w = bmp.width, h = bmp.height, c = w / iw, P = PAD_IMG;
  if (!(w > 0) || !(h > 0)) return null;
  const cv = new OffscreenCanvas(w + 2 * P, h + 2 * P), g = cv.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, P, P, w, h);
  extend(g, cv, P, w, h);
  return { cv, c };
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
let lateT = 0;
// 动态壁纸（流光 / 月尘这类 iframe、空间视差）：每画完一帧同步回调，源画布（WebGL / WebGPU）只在这个任务里有效——当场拷进自己的 2D 画布
function onLive(src, box) {
  if (!glassState.on || !items.size) return;
  // 主页整页藏着（切到分页时 display: none，不卸载）：壁纸还在画，这边不拷
  if (!seen.size) return;
  try { box ||= src.getBoundingClientRect(); } catch { return; }
  const bw = box.width || window.innerWidth, bh = box.height || window.innerHeight;
  if (!(src.width > 0) || !(src.height > 0) || !(bw > 0) || !(bh > 0)) return;
  // 这里是壁纸页的回调，抛出去会被它吞掉
  let got = null;
  guard(() => { got = jellyLive(src, { left: box.left, top: box.top, width: bw, height: bh }); });
  if (!got) {
    // 这一帧没收（false；抛了错是 null，不追）：只在要的时候才画的来源（空间视差）过一会儿再要一帧，不然它停下来的那一帧玻璃里永远看不到
    if (got === false && bgDef.request && !lateT) lateT = setTimeout(() => { lateT = 0; bgDef?.request?.(); }, 60);
    return;
  }
  // 命令面板那几块还走原来的渲染器：只有它们在场时才另拷一份 2D 的
  if (![...items].some((it) => !it.jel) && ![...drops].some((d) => d.opts.jelly === false)) { live = { bare: true }; wallVer++; wake(); return; }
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
function wallNow(padded = false) {
  if (!bgDef) return null;
  if (bgDef.kind !== 'image') return live;
  if (!img || !small) return null;
  let b = null;
  try { b = bgDef.box?.(); } catch {}
  if (!b || !(b.width > 0) || !(b.height > 0)) b = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  // 壁纸 <img> 的 object-fit: cover（居中）
  if (padded) imgPad ||= padImage(small, img.width);
  const { width: iw, height: ih } = img, s = Math.max(b.width / iw, b.height / ih);
  const cv = padded ? imgPad?.cv : small, P = padded ? PAD_IMG : 0, k = padded ? (imgPad?.c || 1) / s : (small.width || small.naturalWidth) / iw / s;
  return cv ? { cv, kx: k, ky: k, ox: b.left + (b.width - iw * s) / 2 - P / k, oy: b.top + (b.height - ih * s) / 2 - P / k } : null;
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

/** 块 → 详情卡（开）、详情卡 → 块（收）：把上一块此刻的形状与速度接过去，看上去是同一块果冻 */
export function jellyHandoff(from, to, k = 1) {
  let a = null, b = null;
  for (const it of items) { if (it.node === from) a = it; if (it.node === to) b = it; }
  if (a?.jel && b?.jel) { b.jel.adopt(a.jel, k); wake(); }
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
function paint(it, geo, S, Wl) {
  const R = RC;
  if (!R || !it.ctx || !Wl) return false;
  const { vx, vy, w, h, kx, ky, r, under } = geo;
  const dev = R.device, pad = { l: M, t: M, r: M, b: M };
  const TW = w + 2 * M, TH = h + 2 * M;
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
  while (it.tex.size > 2) { const [k0, t0] = it.tex.entries().next().value; t0.destroy(); it.tex.delete(k0); }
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
  R.render(buildScene(SCENE, mat(), { w, h, radius: r, smoothing: sm, S, texture: tex, pad }),
    { context: it.ctx, pageColor: [0, 0, 0, 0], edgeBleed: EDGE_BLEED });
  it.lastGeo = { vx, vy, w, h };   // 自测用（scripts/collab-home-preview）：画的时候用的几何
  it.at = performance.now();
  if (!it.shown) show(it);
  return true;
}
// 第一次画上：标记挂上，样式里那层磨砂让位。果冻玻璃再挂一个 data-jelly：形状、墨层、边光、投影都在画布里，样式里一层都不再叠
function show(it) {
  it.shown = true;
  it.node.dataset.glass = '1';
  if (it.jel) it.node.dataset.jelly = '1';
  it.canvas.style.display = isNative() ? 'none' : 'block';
  rimSync(it);
  it.opts.onshown?.(true);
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
export function glassFlush() { if (glassState.on) guard(() => { rimAll(); return runFrame(); }); }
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
  const more = guard(() => { rimAll(); return runFrame(); });
  if (more) raf = nextFrame(loop);
  else if (isNative()) echoSoon();
}
function runFrame() {
  if (isNative()) return runNative();
  if (!jellyReady() || document.hidden || ![...items].some((it) => it.node.offsetWidth)) return false;   // 主页整页藏着：露面时 io 再叫醒
  const isLive = bgDef.kind !== 'image', Wj = wallNow();
  if (!Wj) return false;
  // 果冻玻璃：自己的循环；下面剩下的是命令面板那几块
  if (!isLive) jellyWall(Wj);
  let jmore = jellyFrame(items, { measure, clipOf: (n) => surround(n).clip, veil, light, ver, driving: drivers > 0, covered: stage.covered, onpaint: show });
  for (const d of drops) if (d.opts.jelly !== false && d.node.isConnected && d.node.offsetWidth) jmore = jellyDrop(d, typeof d.opts.blur === 'function' ? d.opts.blur() : d.opts.blur ?? CARD.fanBlur, veil) || jmore;
  const Wl = Wj.bare || ![...items].some((it) => !it.jel) ? null : wallNow(true);
  if (!Wl) { quiet = jmore || drivers > 0 ? 0 : quiet + 1; return quiet < 30; }
  const dpr = Math.min(4, window.devicePixelRatio || 1);
  const full = dpr <= 2 ? dpr * 2 : dpr;          // 停住时：DPR ≤ 2 做 2× 超采样
  // 静态壁纸的映射（窗口大小变了会变）并进硬键；动态壁纸每帧都是新的一张，单独走「只是壁纸变了」那条
  const sig0 = `${ver}|` + (isLive ? 'live' : `${wallVer}|${Wl.kx.toFixed(4)}|${Wl.ox.toFixed(1)},${Wl.oy.toFixed(1)}`);
  // 有东西在动：有人在逐帧推、一叠背后那层薄材质正在进出、或者上一帧刚有块换了位置 / 背后的样子（多留 150ms，收尾那几帧不掉回去）
  const t0 = performance.now();
  fast = drivers > 0 || t0 < fastUntil || (stage.fan > 0.002 && stage.fan < 0.998);
  let np = 0, moving = drivers > 0;
  const later = [], walled = [];
  const doPaint = (it, geo, S, hard, soft) => { if (paint(it, geo, S, Wl)) { np++; it.hard = hard; it.soft = soft; it.wall = wallSig(geo.under, Wl); it.low = S < full; } };
  for (const it of items) {
    if (!it.ctx || it.jel) continue;
    const o = it.opts;
    const geo = measure(it);
    // 跳过的块身上等着补的记号（dirty / ready）先放下：留着的话下面的「还有没补完的」一直为真，循环永远停不下来
    if (!geo) { it.dirty = 0; it.ready = false; continue; }
    const hard = `${sig0}|${geo.w}x${geo.h},${geo.r.toFixed(1)}`;
    const soft = `${geo.kx.toFixed(3)},${geo.ky.toFixed(3)}|${geo.vx.toFixed(2)},${geo.vy.toFixed(2)}|${underKey(geo.under)}`;
    const stale = !it.shown || hard !== it.hard || soft !== it.soft;
    if (o.off) { it.dirty = 0; it.ready = false; if (stale) later.push([it, geo, hard, soft]); continue; }
    if (stale) {
      moving = true;
      // 第一次、换壁纸、换明暗这种静止时的变化：直接按超采样画；动画里的变化：1:1 画，停住再补
      const anim = it.shown && (drivers > 0 || soft !== it.soft || !!geo.under?.live || !!(o.moving && o.moving()));
      doPaint(it, geo, anim ? Math.min(dpr, ANIM_S_MAX) : full, hard, soft);
      it.dirty = anim ? 2 : 0; it.ready = false;
      continue;
    }
    if (isLive && it.wall !== wallSig(geo.under, Wl)) { walled.push([it, geo, hard, soft]); continue; }
    if (it.dirty > 0 && --it.dirty === 0 && it.low) it.ready = true;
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
  // 命令面板背后那张虚化壁纸：静态的画一次；动态的跟着虚化壁纸的更新走（停稳时最多每 90ms 一次，有东西在动时每个壁纸帧）
  for (const d of drops) {
    if (d.opts.jelly !== false) continue;
    const blur = typeof d.opts.blur === 'function' ? d.opts.blur() : d.opts.blur ?? CARD.fanBlur;
    if (!d.node.isConnected || !d.node.offsetWidth) continue;
    const now = performance.now();
    const key = isLive ? '' : `${sig0}|${blur}|${window.innerWidth}x${window.innerHeight}`;
    if (isLive ? (d.wall === wallVer || (!fast && now - (d.at || 0) < 90)) : key === d.key) continue;
    paintDrop(d, blur, Wl);
    d.key = key; d.wall = wallVer; d.at = now;
  }
  let waiting = false;
  for (const it of items) if (it.dirty > 0 || it.ready) { waiting = true; break; }
  const pending = later.length > (np ? 0 : 1) || walled.length > (moving ? 2 : 4) || waiting;
  quiet = moving || np || pending || jmore ? 0 : quiet + 1;
  return quiet < 30;
}
// 哪些块在眼前（IntersectionObserver：主页切到分页时整页 display: none、不卸载，这里就空了）。
// 一块都不在眼前时，别的分页里的点按、滚动、动画不叫醒引擎——不然它每次都要跑几十帧、每帧强制排版
const seen = new Set(), itemOf = new WeakMap();
const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((es) => {
  let woke = false;
  for (const e of es) { const it = itemOf.get(e.target); if (!it || !items.has(it)) continue; if (!e.isIntersecting) seen.delete(it); else if (!seen.has(it)) { seen.add(it); woke = true; } }
  if (woke) { bgDef?.request?.(); wake(); }   // 空间视差只在要的时候画：露面时要一帧
});
if (typeof document !== 'undefined') {
  // 回到前台：各块重画；藏着那段排下的帧可能再也不来（WebView 刚回前台还没开始出帧），撤掉重排；原生那边整包重发一次
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    // 画布的内容可能在后台被系统收走了：整套重画一次
    for (const it of items) it.hard = it.jkey = '';
    for (const d of drops) d.key = d.jkey = '';
    if (raf) { raf(); raf = 0; }
    nativeLast = '';
    if (viaGL && !homeGlass.failed) glassRetry();
    wake();
  });
  // 有动静就起：DOM / 样式变了（过渡、换位都会改 style 或 class）、点按、动画开始、窗口变了。循环本身很轻（闲着 30 帧就停）
  // 滚动不改 DOM：通览（手机）与各列（宽屏）滚起来时块在动，同样要跟着画（scroll 不冒泡，捕获阶段接得到）
  for (const ev of ['pointerdown', 'pointerup', 'transitionrun', 'animationstart', 'resize', 'scroll', 'wheel']) addEventListener(ev, () => { if (seen.size) wake(); }, { passive: true, capture: true });
}
// 只盯通览自己那一层的 DOM 变化（整页都盯太吵：别的分页在流式输出时每帧都在变）
// 可以同时盯几处：命令面板在主页上呼出时它的几块也是这个引擎画的（palette/tile.js），原来只记一处、后来的顶掉先来的——
// 面板一开，通览那一层就没人盯了，面板收起后通览里的变化不再叫醒引擎
let mo = null;
const moRoots = new Map();   // 根 → 有几块在它里面
function observe() { mo?.disconnect(); mo ||= new MutationObserver(() => wake()); for (const r of moRoots.keys()) mo.observe(r, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'inert'] }); }
function watch(it) {
  const root = it.node.closest('.collab-home') || it.node.parentElement;
  if (!root || typeof MutationObserver === 'undefined') return;
  it.root = root;
  const n = moRoots.get(root) || 0;
  moRoots.set(root, n + 1);
  if (!n) observe();
}
function unwatch(it) {
  const n = moRoots.get(it.root);
  if (!n) return;
  if (n > 1) moRoots.set(it.root, n - 1); else { moRoots.delete(it.root); observe(); }
}

function attach(it) {
  if (isNative() || it.ctx || !(it.jel ? jellyReady() : RC)) return;
  try { it.ctx = viaGL ? glContext(it) : RC.configure(it.canvas); } catch (e) { fail(e); }
}
// 画布配过 WebGPU 就再也拿不到 2D 上下文：中途换成 WebGL2 的，给它换一张新画布
function glContext(it) {
  const c = jellyConfigure(it.canvas);
  if (c) return c;
  const cv = newCanvas();
  cv.style.display = 'none';
  it.canvas.replaceWith(cv);
  it.canvas = cv; it.jcss = '';
  return jellyConfigure(cv);
}
function newCanvas() {
  const c = document.createElement('canvas');
  c.className = 'gl-fg';
  c.setAttribute('aria-hidden', 'true');
  Object.assign(c.style, { position: 'absolute', zIndex: '-1', display: 'block', pointerEvents: 'none' });
  return c;
}
// 最后一块玻璃卸下一阵子之后：壁纸的订阅、拷下来的画面、虚化缓存、盯 DOM 的观察器都放掉（设备与渲染器留着，再有块时接着用）
function release() {
  if (items.size) return;
  try { unsub?.(); } catch {}
  unsub = null; live = null; img = null; small = null; imgOf = null; imgPad = null; loadingDef = null; work2d = null;
  blurs.clear();
}
/** Svelte action：把这个元素变成一块玻璃 */
export function glass(node, opts = {}) {
  const canvas = newCanvas();
  it_seq++;
  node.prepend(canvas);
  const it = { id: 'g' + it_seq, node, canvas, ctx: null, opts: opts || {}, tex: new Map(), shown: false, hard: '', soft: '', wall: -1, dirty: 0, ready: false, low: false, at: 0 };
  if (isNative()) canvas.style.display = 'none';
  const offTouch = it.opts.jelly === false ? null : jellyAttach(it, wake);
  items.add(it);
  clearTimeout(idleTimer);
  if (ready) attach(it);
  feed();
  // 空间视差只在要的时候画：没有块的那段时间里它画的帧这边没收，手上的是旧的，要一帧新的
  if (bgDef && bgDef.kind !== 'image') bgDef.request?.();
  watch(it);
  itemOf.set(node, it);
  if (io) io.observe(node); else seen.add(it);
  const offTrack = it.opts.track ? trackMotion(node, wake, { watch: it.opts.track() }) : null;
  // 边光的退路（glass/rim.js）：命令面板的几块、玻璃画不出来时的暗色主页；详情卡每帧在变，它自己画（GroupDetail）。
  // Dock 与胶囊没有这一层：它们画不出玻璃时退回各自原来的磨砂
  if (!it.opts.morph && it.opts.tone !== 'clear') { it.rim = staticRim(node); rimWatch(it); }
  wake();
  return {
    update(o) { it.opts = o || {}; wake(); },
    destroy() {
      items.delete(it);
      offTouch?.(); offTrack?.(); if (it.jel) jellyDetach(it);
      for (const t of it.tex.values()) { try { t.destroy(); } catch {} }
      it.canvas.remove();
      io?.unobserve(node); seen.delete(it); unwatch(it);
      // 命令面板收起了：它用的那份大画布、虚化缓存放掉，下次呼出再做
      if (!it.jel && ![...items].some((x) => !x.jel)) { imgPad = null; work2d = null; blurs.clear(); }
      if (it.rim) { rimUnwatch(it); it.rim.destroy(); it.rim = null; }
      delete node.dataset.glass; delete node.dataset.jelly;
      if (it.jtf) { const el = it.opts.content?.(); if (el) el.style.transform = ''; }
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
    r: Math.min(rr, w / 2, h / 2), smooth: it.shown ? smOf(it) : 0, edge: it.jel && it.shown ? null : mat().edge, tag: ver });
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
    destroy() { drops.delete(d); jellyDropReset(d); if (isNative()) wake(); },
  };
}

// —— 原生分支（NATIVE_BG）：每帧量一遍、推一步形变、打成一包发给原生（android/.../nh/JellyGL；格式见那边的 parse）——
//   { p: [金字塔宽, 高], v: [视口宽, 高], m: [[材质 36 个数], …], o: [从底到顶的各层] }
//   一层玻璃 { i, m: 第几份材质, g: [画布左上角 x, y, 缩放 kx, ky], s: [画布宽, 高], a: 不透明度, u: [box bow misc pull(前两个) touch under fills], c?: [可见范围] }
//   一层整屏虚化 { b: 1, l: 第几级, a, f?: [灰度, 不透明度] }
let it_seq = 0, nativeLast = '', nativeT = 0;
const r2 = (v) => Math.round(v * 100) / 100, r3 = (v) => Math.round(v * 1000) / 1000;
const zOf = (o, d) => (typeof o.z === 'number' ? o.z : d);
function byPaint(a, b) {
  if (a.z !== b.z) return a.z - b.z;
  return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}
function runNative() {
  if (document.hidden) return false;
  const now = performance.now(), dt = nativeT ? Math.min(0.05, (now - nativeT) / 1000) : 1 / 60;
  nativeT = now;
  const list = [], mats = new Map(), N = jellyNative(), thin = 1 / Math.min(4, window.devicePixelRatio || 1);
  let measured = 0, more = false;
  for (const it of items) {
    const o = it.opts, n = it.node;
    if (!it.jel || !n.isConnected) continue;
    // off（叠在后面、正让位给详情卡）这里不看：那些块此刻都是透明的，量到的不透明度就是 0；
    // 换位开头那一帧 off 还没跟着更新（换位已经开演、块已经看得见），按它跳过的话玻璃会缺一帧
    if (stage.covered && o.ink !== 'detail') { jellyRest(it); continue; }
    if (n.offsetWidth) measured++;                           // display: none（主页被分页盖住）时是 0
    const geo = measure(it);
    if (!geo) { jellyRest(it); continue; }
    if (jellyStep(it, geo, dt, drivers > 0)) more = true;
    if (!it.shown) show(it);
    const { a, clip } = surround(n);
    if (a <= 0.001) continue;
    const P = jellyPad(it, light), L = { l: P.l, t: P.t, w: geo.w + P.l + P.r, h: geo.h + P.t + P.b };
    const D = jellyData(it, geo, L, { light, q: N.q, thin }), I = D.item;
    const m = JSON.stringify(MATERIAL.flatMap((k) => D.mat[k].map(r3)));
    if (!mats.has(m)) mats.set(m, mats.size);
    const e = { i: it.id, m: mats.get(m), g: [r2(geo.vx - L.l * geo.kx), r2(geo.vy - L.t * geo.ky), +geo.kx.toFixed(4), +geo.ky.toFixed(4)], s: [r2(L.w), r2(L.h)], a: r3(a),
      u: [...I.box, ...I.bow, ...I.misc, I.pull[0], I.pull[1], ...I.touch, ...I.under, ...I.fills].map(r3) };
    if (clip) e.c = clip.map(r2);
    list.push({ z: zOf(o, 10), node: n, e });
  }
  for (const d of drops) {
    const host = d.node.parentElement;
    if (!host || !host.isConnected || !host.offsetWidth) continue;
    measured++;
    const o = d.opts;
    // 一叠背后的薄材质再按进度封顶：进度已经归零而节点还没撤掉时不画
    const a = Math.min(surround(host).a, o.fan ? Math.min(1, stage.fan) : 1);
    if (a <= 0.001) continue;
    const e = { b: 1, l: r3(N.lod(typeof o.blur === 'function' ? o.blur() : o.blur ?? CARD.fanBlur)), a: r3(a) }, f = typeof o.fill === 'function' ? o.fill() : o.fill;
    if (f) e.f = [f.c ? 1 : 0, r3(+f.a)];
    list.push({ z: zOf(o, 999), node: host, e });
  }
  // 有块却一块都量不到：主页整页藏着（display: none）。不发，原生留着离开前的样子，露面时再补
  if ((items.size || drops.size) && !measured) { nativeT = 0; return false; }
  list.sort(byPaint);
  const j = JSON.stringify({ p: N.size, v: [innerWidth, innerHeight], m: [...mats.keys()].map((k) => JSON.parse(k)), o: list.map((x) => x.e) });
  const changed = j !== nativeLast && nhGlass(j);
  if (changed) nativeLast = j;
  quiet = changed || more || drivers > 0 ? 0 : quiet + 1;
  if (quiet >= 30) nativeT = 0;
  return quiet < 30;
}
// 停稳后补发一次最后那一包（每个不同的收尾画面只补一次）：原生那边万一漏了、错过了最后一包，画面就停在半路
//（整屏虚化还盖着、块上没有玻璃），而这边以为已经发过、不会再发——补这一次它就能自己回正。内容没变，原生收到不重画玻璃
let echoT = 0, nativeEcho = '';
function echoSoon() {
  clearTimeout(echoT);
  echoT = setTimeout(() => {
    if (!isNative() || !nativeLast || nativeLast === nativeEcho || (typeof document !== 'undefined' && document.hidden)) return;
    if (nhGlass(nativeLast)) nativeEcho = nativeLast;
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
  nhGlass(JSON.stringify({ o: [] }));
}
// 主页露面（从分页回来）：藏着那段没发，整包补一次（不管记没记着「藏着时有变化」——那个记号要靠藏着时跑过一帧才立得起来）
export function nativeShown() { nativeResync(); }

// 自测用（scripts/collab-home-preview、样稿的 tools/perf.mjs 同款）：看每块玻璃画的时候用的几何
if (typeof globalThis !== 'undefined') { globalThis.__collabGlassItems = () => items; globalThis.__collabGlassStage = () => stage; }
