// 工作空间两套界面（手机 FilesPanel / 电脑 FilesDesktop）共用的动效内核。
// 接口和参数照设计稿 bridge build/bridge前端设计/workspace-redesign-demo/motion.js，一个数没改：
//   ① M.spring / M.play / M.to：弹簧采样成 CSS linear()，交给 WAAPI 跑（一次性的入场、补位、飞行，跑在合成器上）；
//   ② M.run / M.frame / M.step：逐帧弹簧（跟手手势松手后的收尾：带着手指的速度出发，随时能被下一次按下打断）；
//   ③ M.flip / M.growH：FLIP（数据或布局变了以后，留下来的从旧位置滑到新位置）。
// 跟手的、大面积的东西只动 transform / opacity；动布局的只有小范围例外（一张卡片 / 面板自己的高度）。
// 和 lib/motion.js 的分工：那边是全站的时长 / 缓动令牌和通用手势（pressable、swipeDismiss）；
// 这里是工作空间这一页按用途起名的弹簧档（M.SP）和列表 FLIP。两边的弹簧数学是同一套（质量 1、半隐式欧拉）。
// 常驻元素的状态切换走「类加 CSS 过渡」，WAAPI 只做一次性的动作、不在常驻元素上留填充动画。
import { flushSync } from 'svelte';
import { reduced } from '../motion.js';

const M = {};
export default M;
export { M };

// 慢放：1 = 正常，4 = 慢四倍（调试时在控制台改 window.__wsSlow）
Object.defineProperty(M, 'scale', { get: () => (typeof window !== 'undefined' && +window.__wsSlow) || 1 });
Object.defineProperty(M, 'reduced', { get: () => reduced() });

// ───────── ① 弹簧曲线 ─────────
const cache = new Map();
/** 弹簧（质量 1）从 0 走到 1，采样成 linear()；v0 = 初速度（每秒走完全程的倍数） */
M.spring = function (k = 400, c = 28, v0 = 0) {
  const key = k + '/' + c + '/' + v0;
  if (cache.has(key)) return cache.get(key);
  const dt = 1 / 240; let x = 0, v = v0, t = 0; const pts = [0];
  while (t < 2.4) {
    const a = -k * (x - 1) - c * v;
    v += a * dt; x += v * dt; t += dt; pts.push(x);
    if (Math.abs(x - 1) < 0.0006 && Math.abs(v) < 0.02) break;
  }
  const n = Math.min(pts.length, 72), out = [];
  for (let i = 0; i < n; i++) out.push(+pts[Math.round((i * (pts.length - 1)) / (n - 1))].toFixed(4));
  out[out.length - 1] = 1;
  const r = { easing: `linear(${out.join(',')})`, duration: Math.round(t * 1000) };
  cache.set(key, r);
  return r;
};
// 按用途起名。前六档是 11-28 手势稿里维护者调过的，后面是 12-02 重构稿加的。
M.SP = {
  lift: [560, 22],    // 浮起：明显过冲一下，像被托起来
  snap: [720, 40],    // 利落归位，几乎不过冲
  bloom: [460, 30],   // 菜单从物件边上长出来
  fly: [340, 30],     // 飞向某处
  soft: [240, 26],    // 补位、重排这类大位移
  pop: [900, 24],     // 勾选圈、角标这种小件
  push: [330, 34],    // 手机推页
  sheet: [380, 36],   // 底部面板升起
  morph: [300, 30],   // 换视图：同一批东西从行变成格
  quick: [900, 54],   // 指针端的小位移（焦点框、滑动的底），不过冲
  open: [520, 38],    // 查看器 / 快速查看从格子放大
};
// 贝塞尔：进场减速落定，退场加速走掉
M.EA = { out: 'cubic-bezier(.2,.9,.25,1)', in: 'cubic-bezier(.5,0,.75,.2)', std: 'cubic-bezier(.3,.7,.2,1)', lin: 'linear' };

/** 统一的 animate。spring：档名或 [k, c, v0]；否则 duration + easing。时长、延迟都乘慢放倍数。 */
M.play = function (el, frames, o = {}) {
  if (!el) return null;
  let { duration = 220, easing = M.EA.std, delay = 0, fill = 'both', spring, composite } = o;
  if (spring) {
    const s = Array.isArray(spring) ? M.spring(spring[0], spring[1], spring[2] || 0) : M.spring(...M.SP[spring]);
    duration = s.duration; easing = s.easing;
  }
  if (M.reduced) { duration = Math.min(duration, 120); delay = 0; }
  return el.animate(frames, { duration: Math.max(1, duration * M.scale), delay: delay * M.scale, easing, fill, composite });
};
/** 从当前看得见的样子接着走：读计算值当起点、取消旧动画、播到 to。 */
M.to = function (el, to, o = {}) {
  if (!el) return null;
  const cs = getComputedStyle(el), from = {};
  for (const k of Object.keys(to)) from[k] = cs[k];
  el.getAnimations().forEach((a) => { if (!a.__keep) a.cancel(); });
  return M.play(el, [from, to], o);
};
M.done = (a) => (a ? a.finished.then(() => {}, () => {}) : Promise.resolve());
M.wait = (ms) => new Promise((r) => setTimeout(r, ms * M.scale));
M.raf = () => new Promise((r) => requestAnimationFrame(r));
M.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
M.lerp = (a, b, t) => a + (b - a) * t;
/** 把 v 从 [a,b] 映到 [0,1] 并夹住 */
M.prog = (v, a, b) => M.clamp((v - a) / (b - a), 0, 1);
/** 橡皮筋：拖过头以后越拖越沉（d 是越界距离，dim 是容器尺寸） */
M.rubber = (d, dim, c = .55) => (d * dim * c) / (dim + c * Math.abs(d));

// ───────── ② 逐帧：共用一个 rAF（没有东西在动就不排帧）─────────
const active = new Set(); let ticking = false, last = 0;
function loop(t) {
  const dtR = last ? Math.min(40, t - last) : 16; last = t;
  const dt = dtR / 1000 / M.scale;                 // 慢放按模拟时间走
  for (const s of [...active]) s._step(dt, dtR);
  if (active.size) requestAnimationFrame(loop); else { ticking = false; last = 0; }
}
function wake() { if (!ticking) { ticking = true; last = 0; requestAnimationFrame(loop); } }
/** 每帧回调（返回 false 即停）。dt 是模拟秒，dtR 是真实毫秒。 */
M.frame = function (fn) {
  const s = { _step(dt, dtR) { if (fn(dt, dtR) === false) active.delete(s); }, stop() { active.delete(s); } };
  active.add(s); wake();
  return s;
};
/** 一维弹簧一步（半隐式欧拉）：a = k(T − x) − 2ζ√k · v。b 是带 x / v 字段的任意对象。 */
M.step = function (b, p, v, T, k, z, dt) { b[v] += (k * (T - b[p]) - 2 * (M.reduced ? 1 : z) * Math.sqrt(k) * b[v]) * dt; b[p] += b[v] * dt; };
/**
 * 逐帧弹簧：从 from 以初速度 v 走到 to。松手后的收尾都用它——能带着手指的速度出发，
 * 中途 stop() 就停在当前位置（下一次按下从这里接着拖），set(to) 可以半路改目的地。
 */
M.run = function (o) {
  const s = { x: o.from ?? 0, v: o.v ?? 0, to: o.to ?? 1, k: o.k ?? 420, z: o.z ?? .86, done: false };
  const eps = o.eps ?? .4, veps = o.veps ?? 8;
  const finish = (ok) => {
    if (s.done) return; s.done = true; active.delete(s);
    if (ok) { o.onUpdate && o.onUpdate(s.x, 0); o.onDone && o.onDone(); }
  };
  s._step = (dt) => {
    const n = Math.max(1, Math.ceil(dt / .004)), hh = dt / n, c = 2 * s.z * Math.sqrt(s.k);
    for (let i = 0; i < n; i++) { s.v += (s.k * (s.to - s.x) - c * s.v) * hh; s.x += s.v * hh; }
    if (Math.abs(s.to - s.x) < eps && Math.abs(s.v) < veps) { s.x = s.to; s.v = 0; return finish(true); }
    o.onUpdate && o.onUpdate(s.x, s.v);
  };
  s.stop = () => finish(false);
  s.set = (to, k, z) => { s.to = to; if (k) s.k = k; if (z) s.z = z; };
  if (M.reduced) { s.x = s.to; s.v = 0; Promise.resolve().then(() => finish(true)); return s; }
  active.add(s); wake();
  return s;
};
/**
 * 速度追踪：按最近 win 毫秒的位移 / 时间算，不按「这一帧挪了多少」。
 * 指针事件和画面帧不同步，逐帧差分会一帧 0、一帧双倍。
 */
M.vel = function (win = 70) {
  let h = [];
  return {
    push(x, y, t = performance.now()) { h.push([t, x, y]); while (h.length > 2 && t - h[0][0] > 160) h.shift(); },
    get(now = performance.now()) {
      if (h.length < 2) return { vx: 0, vy: 0 };
      const lastP = h[h.length - 1];
      if (now - lastP[0] > 90) return { vx: 0, vy: 0 };                 // 停住一会儿再松手：没有速度
      let first = h[0]; for (const p of h) if (lastP[0] - p[0] <= win) { first = p; break; }
      const dt = (lastP[0] - first[0]) / 1000;
      return dt > .008 ? { vx: (lastP[1] - first[1]) / dt, vy: (lastP[2] - first[2]) / dt } : { vx: 0, vy: 0 };
    },
    reset() { h = []; },
  };
};

// ───────── ③ FLIP ─────────
const hit = (r, c) => r.bottom > c.top && r.top < c.bottom && r.right > c.left && r.left < c.right;
/**
 * collect() 返回要追踪的元素（按 data-fk 或 data-id 认「同一个东西」），mutate() 里改 DOM。
 * 留下来的：从旧位置滑到新位置（scale:true 时连大小一起变）；新来的交给 o.enter；走掉的交给 o.exit。
 * 上一次还没滑完又来一次：从当时看得见的位置接着滑，不回跳。
 * clip()：只动落在这个矩形里的（列表很长时，屏幕外的直接到位）。
 * Svelte 里改的是状态、DOM 晚一拍才变：mutate 里改完状态由这里 flushSync 落到 DOM（o.sync === false 时不落，调用方自己管）。
 * 带 key 的 {#each} 才保得住元素身份；走掉的元素在 mutate 之后已经不在 DOM 里，o.exit 拿到的是它原来的节点和矩形，
 * 要播退场就把这个节点（或它的克隆）按矩形钉回去播完再摘。
 */
M.flip = function (collect, mutate, o = {}) {
  const key = o.key || ((el) => el.dataset.fk || el.dataset.id);
  const before = new Map();
  for (const el of collect()) {
    if (!el.isConnected) continue;
    const ref = o.rel ? o.rel(el) : null;
    before.set(key(el), { el, r: el.getBoundingClientRect(), ref, rr: ref ? ref.getBoundingClientRect() : null });
  }
  mutate();
  if (o.sync !== false) { try { flushSync(); } catch {} }
  const clip = o.clip ? o.clip() : null;
  const res = { moved: [], entered: [], left: [] }, seen = new Set();
  const els = [...collect()];
  for (const el of els) el.getAnimations().forEach((a) => { if (a.__flip) a.cancel(); });
  // 先把新位置全量完，再统一起动画（边量边动的话，后量的会把先动的那一段算进去）
  const jobs = [];
  for (const el of els) {
    const kk = key(el); seen.add(kk);
    const b = before.get(kk);
    if (!b) { res.entered.push(el); continue; }
    const a = el.getBoundingClientRect();
    // o.rel：这一项住在哪个容器里。容器自己也在滑的话，这一项只走它相对容器的那一段。
    let ox = 0, oy = 0;
    if (b.ref) { const ref = o.rel(el); if (ref === b.ref && ref.isConnected) { const ar = ref.getBoundingClientRect(); ox = b.rr.left - ar.left; oy = b.rr.top - ar.top; } }
    jobs.push({ el, b, a, ox, oy });
  }
  let i = 0;
  for (const { el, b, a, ox, oy } of jobs) {
    if (clip && !hit(a, clip) && !hit(b.r, clip)) continue;
    const dx = b.r.left - a.left - ox, dy = b.r.top - a.top - oy;
    const sx = o.scale && a.width ? b.r.width / a.width : 1, sy = o.scale && a.height ? b.r.height / a.height : 1;
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5 && Math.abs(sx - 1) < .01 && Math.abs(sy - 1) < .01) continue;
    res.moved.push(el);
    const from = o.scale ? `translate(${dx}px,${dy}px) scale(${sx},${sy})` : `translate(${dx}px,${dy}px)`;
    const an = M.play(el, [{ transform: from, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }],
      { spring: o.spring || 'soft', fill: 'backwards', delay: o.stagger ? Math.min(i++ * o.stagger, o.staggerMax ?? 120) : 0 });
    if (an) an.__flip = true;
  }
  for (const [kk, b] of before) if (!seen.has(kk)) res.left.push(b);
  if (o.enter) res.entered.forEach((el, j) => o.enter(el, j));
  if (o.exit) res.left.forEach((b, j) => o.exit(b.el, b.r, j));
  return res;
};
/** 高度从旧值弹到新值（卡片少了一行、面板内容换了）。只在真的变了时才动。 */
M.growH = function (el, h0, o = {}) {
  if (!el || !el.isConnected) return null;
  const h1 = el.offsetHeight;
  if (Math.abs(h1 - h0) < 1) return null;
  return M.play(el, [{ height: h0 + 'px' }, { height: h1 + 'px' }], { spring: o.spring || 'soft', fill: 'none' });
};
