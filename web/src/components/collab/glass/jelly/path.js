// 引擎（../engine.svelte.js）里果冻玻璃这一路：主页的 Dock、右上账户胶囊、协作通览的块与详情卡都走这里。
// 每帧由引擎的循环调一次 jellyFrame()；手机 App 的原生壁纸垫在底下时（引擎的原生分支）改调 jellyStep() + jellyData()，
// 算出来的同一份数据打包发给原生画（android/.../nh/JellyGL）。
// 规矩和引擎一样：块在哪、多大当场量，量完当场画；推几何的脚本自己调 glassFlush，玻璃和块同一帧提交。
import { JellyRenderer, lodOf, pyramidSize } from './renderer.js';
import { jellyMaterial, clearOf, materialVec, padFor } from './materials.js';
import { jellyBody } from './body.js';
import { safeRect } from '../clip.js';

let R = null, srcOf = null, last = 0, liveAt = 0, liveBox = '', movedAt = 0;
const CAP = 16;
const S_MAX = 3;                     // 3 倍以上的屏按 3 倍画：玻璃里没有更细的东西，边是解析抗锯齿的
const dprNow = () => Math.min(4, window.devicePixelRatio || 1);
const toneOf = (o) => (typeof o.tone === 'function' ? o.tone() : o.tone);
const frac = (v, d) => { const s = v * d; return Math.max(0, (s - Math.floor(s + 1e-3)) / d); };

/** 换上一个渲染器：WebGPU 的（renderer.js）或 WebGL2 的（gl.js），两边接口一样 */
export const jellyUse = (r) => { if (R !== r) R?.destroy?.(); R = r; srcOf = null; };
export const jellyStart = (device) => jellyUse(new JellyRenderer(device));
export const jellyStop = () => { R?.destroy?.(); R = null; srcOf = null; };
export const jellyReady = () => !!R;
export const jellyConfigure = (canvas) => R?.configure(canvas) || null;

// 来源画布在视口里的映射（W：每 CSS 像素几个画布像素、画布左上角在哪）：视口 0..1 → 来源 uv
const mapOf = (W, w, h) => [(innerWidth * W.kx) / w, (innerHeight * W.ky) / h, (-W.ox * W.kx) / w, (-W.oy * W.ky) / h];
/** 静态壁纸：来源画布与它在视口里的映射（同引擎的 wallNow） */
export function jellyWall(W) {
  if (!R || !W) return;
  const w = W.cv.naturalWidth || W.cv.width, h = W.cv.naturalHeight || W.cv.height, m = mapOf(W, w, h);
  if (srcOf !== W.cv) { srcOf = W.cv; R.wall(W.cv, w, h, m); } else R.remap(m);
}
/** 动态壁纸：在它画完一帧的那个任务里调（源画布出了这个任务就空了），直接从源画布进显存，不经 2D 画布。返回 false＝这一帧没收 */
export function jellyLive(src, box) {
  if (!R || !(src.width > 0) || !(src.height > 0) || !(box.width > 0) || !(box.height > 0)) return true;
  // 收一帧壁纸很贵的渲染器（R.rest，见 gl.js）：没有东西在动的时候隔一会儿才收，磨砂里看不出来；有东西在动、壁纸换了大小或位置就当场收
  if (R.rest) {
    const now = performance.now(), at = [src.width, src.height, box.left, box.top, box.width, box.height].join();
    if (at === liveBox && now - liveAt < R.rest && now - movedAt > 150) return false;
    liveAt = now; liveBox = at;
  }
  srcOf = null;
  R.wall(src, src.width, src.height, mapOf({ kx: src.width / box.width, ky: src.height / box.height, ox: box.left, oy: box.top }, src.width, src.height));
  return true;
}

/** 给一块玻璃配上果冻身体，接手指。返回撤掉监听的函数 */
export function jellyAttach(it, wake) {
  const J = it.jel = jellyBody(it.opts.give ?? 1);
  if (!it.opts.touch) return () => {};
  // 'parent'：玻璃画在里面不接事件的一层上（「收起」键、账户胶囊），手指按的是外面那个
  const n = it.opts.touch === 'parent' ? it.node.parentElement : it.node;
  const at = (e) => { const b = n.getBoundingClientRect(); return [((e.clientX - b.left) / b.width) * n.offsetWidth, ((e.clientY - b.top) / b.height) * n.offsetHeight]; };
  const calm = () => !!it.opts.calm?.();
  let id = null;
  const move = (e) => { if (e.pointerId === id) { J.move(...at(e)); wake(); } };
  const off = () => { removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true); };
  const up = (e) => { if (e.pointerId !== id) return; id = null; J.release(); off(); wake(); };
  const dn = (e) => {
    if (id != null || e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0) || calm()) return;
    id = e.pointerId; J.press(...at(e)); wake();
    addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
  };
  const over = (e) => { if (e.pointerType === 'mouse' && !calm()) { J.hover(...at(e), e.type !== 'pointerleave'); wake(); } };
  const HOVER = ['pointermove', 'pointerenter', 'pointerleave'];
  n.addEventListener('pointerdown', dn);
  for (const t of HOVER) n.addEventListener(t, over);
  return () => { off(); n.removeEventListener('pointerdown', dn); for (const t of HOVER) n.removeEventListener(t, over); };
}
export function jellyDetach(it) { JellyRenderer.release(it); }

const NEAR_MOVING = 0.12;
const growOf = (opt) => (typeof opt.shadow === 'function' ? opt.shadow() : 1);
/** 详情卡离原块多近（变大进度）时影子要补到多少：贴在原块上是 1，长出去 4% 就不管了（还没扫到后面的块） */
export const nearAt = (grow) => { const x = 1 - Math.min(1, Math.max(0, grow / 0.04)); return x * x * (3 - 2 * x); };

/** 推一块的形变（弹簧、惯性、贴边那道暗线）。driving：有脚本在逐帧推块（页面滚动时块也在动，那不该晃）。返回还在不在动 */
export function jellyStep(it, geo, dt, driving) {
  const opt = it.opts, calm = !!opt.calm?.();
  it.jel.feel({ l: geo.vx, t: geo.vy, r: geo.vx + geo.w * geo.kx, b: geo.vy + geo.h * geo.ky }, dt, driving && !calm ? opt.flow ?? 1 : 0);
  let more = it.jel.step(dt);
  // 详情卡在长、在收的时候，贴边的暗线和投影会从后面的块上扫过去，看着像闪一下：动的时候收淡，停稳后慢慢补上
  // 贴着原块的最后一小段反过来要补满：这时它就是原块的替身，影子收着的话交还那一帧会突然加深
  if (opt.moving) {
    const to = opt.moving() ? NEAR_MOVING : 1, n = (it.calmNear ??= NEAR_MOVING);
    it.calmNear = Math.abs(to - n) < 0.01 ? to : n + (to - n) * (1 - Math.exp(-dt / 0.12));
    if (it.calmNear !== to) more = true;
    it.near = Math.max(it.calmNear, nearAt(growOf(opt)));
  }
  // 块里的字跟着轻轻挪一点、缩一点
  const el = opt.content?.();
  if (el) {
    const c = it.jel.content(), still = Math.abs(c.x) < 0.01 && Math.abs(c.y) < 0.01 && Math.abs(c.k - 1) < 1e-4;
    const tf = still ? '' : `translate(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px) scale(${c.k.toFixed(4)})`;
    if (it.jtf !== tf) { it.jtf = tf; el.style.transform = tf; }
  }
  return more;
}
/** 停了一拍（看不见、被盖住）：位置的记忆放掉，免得再露面时把这段位移当成惯性 */
export const jellyRest = (it) => it.jel.forget();

/** 画布比形状四边各多留多少（装得下投影与形变） */
export function jellyPad(it, light) { const m = jellyMaterial(light); return padFor(it.opts.tone === 'clear' ? clearOf(m) : m); }

/** 这一块此刻的数据（wgsl.js 的 ITEM 去掉 view、host、safe，加 MATERIAL）。L = { l, t, w, h }：形状在画布里的位置与画布多大（CSS 像素）；
 *  q：金字塔比例；thin：一个设备像素多宽 */
export function jellyData(it, geo, L, { light, q, thin }) {
  const o = it.opts, sh = it.jel.shape({ x: L.l, y: L.t, w: geo.w, h: geo.h }), under = geo.under;
  const lay = (under ? under.layers || (under.blur > 0.2 ? [{ blur: under.blur, a: under.mix ?? 1 }] : []) : []).filter((x) => x.a > 0.001).slice(-2);
  const fill = (under?.fills || []).filter((x) => x.a > 0.003).slice(-2);
  const U = (i) => (lay[i] ? [lodOf(lay[i].blur, q), Math.min(1, lay[i].a)] : [0, 0]), F = (i) => (fill[i] ? [fill[i].color === 'w' ? 1 : 0, fill[i].a] : [0, 0]);
  return {
    item: {
      box: sh.box, bow: sh.bow,
      misc: [Math.min(geo.r, sh.box[2], sh.box[3]), 0, typeof o.shadow === 'function' ? o.shadow() : 0, o.ink === 'peek' ? o.deep || 1 : 0],
      pull: [sh.dent, 34, 0, 0],
      touch: [...sh.touch, light ? 58 : 66],
      under: [...U(0), ...U(1)], fills: [...F(0), ...F(1)],
    },
    mat: materialVec({ light, tone: toneOf(o), kind: o.ink, shadow: !!o.shadow, near: it.near, grow: growOf(o), strength: typeof o.strength === 'function' ? o.strength() : o.strength, q, thin }),
  };
}

// 尺寸在变的那一块（详情卡、展开着的账户菜单）画布钉在固定容量里，多出来的留在右边和下边；cap() 给 false = 这会儿停着，按原样大小画；
// 停着的块把画布对到整设备像素上（画布会被吸附到整像素，不对齐的话形状和里面的字差半个像素）。
// 留给对齐的那一个设备像素总是算在尺寸里：带不带缩放画布都一样大，换位开头不会因为差一像素清空一次
function layout(it, geo, light) {
  const d = dprNow();
  let { l, t, r, b } = jellyPad(it, light);
  const hint = it.opts.morph ? it.opts.cap?.() : false;
  if (hint === false) it.capW = it.capH = 0;
  else {
    const up = (x) => Math.ceil((x + 1) / CAP) * CAP;
    it.capW = Math.max(it.capW || 0, up(Math.max(geo.w, hint?.w || 0)));
    it.capH = Math.max(it.capH || 0, up(Math.max(geo.h, hint?.h || 0)));
    r += it.capW - geo.w; b += it.capH - geo.h;
  }
  const flat = Math.abs(geo.kx - 1) < 1e-3 && Math.abs(geo.ky - 1) < 1e-3, fx = flat ? frac(geo.vx - l, d) : 0, fy = flat ? frac(geo.vy - t, d) : 0;
  l += fx; t += fy; r += 1 / d - fx; b += 1 / d - fy;
  const S = Math.min(d, S_MAX), PW = Math.ceil((geo.w + l + r) * S - 1e-3), PH = Math.ceil((geo.h + t + b) * S - 1e-3);
  return { l, t, w: PW / S, h: PH / S, S, PW, PH };
}
function paint(it, geo, light) {
  const L = layout(it, geo, light), cv = it.canvas;
  if (cv.width !== L.PW) cv.width = L.PW;
  if (cv.height !== L.PH) cv.height = L.PH;
  const css = `${(-L.l).toFixed(4)}|${(-L.t).toFixed(4)}|${L.PW}|${L.PH}|${L.S}`;
  if (it.jcss !== css) { it.jcss = css; Object.assign(cv.style, { left: (-L.l).toFixed(4) + 'px', top: (-L.t).toFixed(4) + 'px', width: L.w + 'px', height: L.h + 'px', clipPath: '' }); }
  const D = jellyData(it, geo, L, { light, q: R.q, thin: 1 / L.S });
  const host = [geo.vx - L.l * geo.kx, geo.vy - L.t * geo.ky, geo.kx, geo.ky];
  R.card(it, { view: [L.S, 1, innerWidth, innerHeight], host, safe: safeRect(geo.clip, host, L.w, L.h) }, D.item, D.mat);
  it.lastGeo = { vx: geo.vx, vy: geo.vy, w: geo.w, h: geo.h };   // 自测用
}
const sum = (a) => a.map((v) => (typeof v === 'number' ? v.toFixed(3) : v)).join();
const underSig = (u) => (u ? sum([...(u.layers || []).flatMap((x) => [x.blur, x.a]), u.blur ?? 0, u.mix ?? 0, ...(u.fills || []).flatMap((x) => [x.color, x.a])]) : '');

/** 画这一帧。o：{ measure, clipOf, veil, light, ver, driving, covered, onpaint }。返回还要不要下一帧 */
export function jellyFrame(items, o) {
  if (!R || !R.src) return false;
  const now = performance.now(), dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
  last = now;
  let more = false, gen = 0;
  for (const it of items) {
    if (!it.jel || !it.ctx) continue;
    const opt = it.opts;
    if (o.covered && opt.ink !== 'detail') { jellyRest(it); continue; }
    const geo = o.measure(it);
    if (!geo) { jellyRest(it); continue; }
    const moved = jellyStep(it, geo, dt, o.driving);
    if (moved) more = true;
    if (moved || o.driving) movedAt = now;
    if (opt.off) continue;                                    // 看不见的（叠在后面、正让位给详情卡）：晃完它的，不画
    gen ||= R.build(innerWidth, innerHeight, o.veil);
    geo.clip = o.clipOf(it.node);
    const s = it.jel.s, k = it.jel.shape(ZERO).touch;
    const key = `${gen}|${o.ver}|${toneOf(opt) ?? ''}|` + sum([geo.vx, geo.vy, geo.w, geo.h, geo.kx, geo.ky, geo.r, s.e, s.l, s.r, s.t, s.b, s.x, s.y, s.p, ...k, it.near ?? 1, ...(geo.clip || []),
      typeof opt.shadow === 'function' ? opt.shadow() : 0, typeof opt.strength === 'function' ? opt.strength() : opt.strength ?? 1]) + underSig(geo.under);
    if (it.shown && key === it.jkey) continue;
    it.jkey = key;
    paint(it, geo, o.light);
    if (!it.shown) o.onpaint(it);
    more = true;
  }
  if (!more) last = 0;
  return more;
}
const ZERO = { x: 0, y: 0, w: 0, h: 0 };

/** 整屏虚化（画布在第一次画时才配上下文） */
export function jellyDrop(d, sigma, veil) {
  if (!R || !R.src) return false;
  const gen = R.build(innerWidth, innerHeight, veil), cw = Math.max(2, Math.round(innerWidth / 2)), ch = Math.max(2, Math.round(innerHeight / 2));
  const key = `${gen}|${sigma}|${cw}x${ch}`;
  if (key === d.jkey) return false;
  d.jkey = key;
  if (d.node.width !== cw) d.node.width = cw;
  if (d.node.height !== ch) d.node.height = ch;
  d.ctx ||= R.configure(d.node);
  if (!d.ctx) return false;            // 这张画布配过 WebGPU、中途换成了 WebGL2：拿不到 2D 上下文，由调用方的 CSS 顶着
  R.drop(d, cw, ch, sigma);
  d.node.dataset.drop = '1';
  return true;
}
/** 设备丢了、来源撤了：整屏虚化的画布上下文跟着作废，下次重新配 */
export function jellyDropReset(d) { JellyRenderer.release(d); d.ctx = null; d.jkey = d.key = ''; delete d.node.dataset.drop; }

/** 给原生打包用的：金字塔多大、σ 换成第几级 */
export function jellyNative() { const p = pyramidSize(innerWidth, innerHeight); return { size: [p.w, p.h], q: p.q, lod: (s) => lodOf(s, p.q) }; }
