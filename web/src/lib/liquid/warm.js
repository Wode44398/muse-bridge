// 液态玻璃 · 预热：把「头一次」才有的开销挪到没人看的时候付。
// 头一次按开关、头一次开菜单会掉帧，是三笔一次性的开销落在了同一帧上（无头 Edge、手机视口、CPU 降速 4 倍实测）：
//   ① 位移图现烘——按下透镜 8 档 × 设备分辨率，开关约 70ms、分段与底栏指示器 120–170ms，全在按下那一帧；
//   ② 着色器 / 渲染管线首次编译——滤镜图的每个节点、每种混合模式头一次画到屏上都要现编（磁盘上没有缓存时一条几十到
//      一百多毫秒，头一次开菜单要新编三十来条，显卡线程因此连卡三四下）；
//   ③ 逐像素循环还没被 JIT 编热——菜单展开的头两三帧比之后慢一倍多。
// 做法：控件挂载时把自己登记进来，等页面闲下来再一件一件做——
//   warmBake  纯计算（①）：一个空闲时间片做一步（一档位移图）。
//   warmAct   排练（②③）：让一个真在屏上的控件按真的代码路径、以看不出来的幅度走一遍，一步一帧。
//             管线的键跟几何、透明度、怎么分层、画在哪块合成面上都有关：另搭一块「替身」画不出同一批（试过，只中一半），
//             只能用真身、走真的代码。
// 用户一碰屏幕就立刻收手并复原，等下次空闲从头再来；页面看不见、有转场之类会结束的动画在跑、有液态控件在动时不做。
// 做完不留东西：静止时照旧零滤镜零开销。
// 等不到空闲的（刚进页面就点）：控件在手指按下的那一刻自己叫 now()，当场演——手指从按下到抬起有几十上百毫秒，
// 这段时间屏上只有按钮自己的按压反馈在动，卡一下远没有卡在展开动画上显眼。演到一半手指抬起就收（控件 halt），
// 没演完不算数，但编好的着色器、跑热的循环留得下来，下一次按下接着演。
import { busy } from './core.js';

const HAS = typeof window !== 'undefined' && typeof document !== 'undefined' && typeof requestAnimationFrame === 'function';
const FIRST = 700;    // 登记后先等这么久：页面转场、入场动画放完（还在放的由 animating() 再挡）
const CALM = 400;     // 最后一次输入之后至少静这么久
const ROOM = 20;      // 空闲回调给出的余量有这么多毫秒＝没有帧在排队（60Hz 下一帧也才 16.7ms），真空闲，马上做
const STILL = 350;    // 等不到真空闲时，「没人碰、没有动画在跑」持续够这么久也照做。少了这条在 bridge 里一步都做不了：
                      // 实测文件页上空闲回调一直只给三四毫秒（主文档里没有在跑的动画、也没人排帧，没查出是谁占着）
const GAP = 120;      // 两步之间留给浏览器喘口气
const RETRY = 2500;   // 还有候选、但眼下都不在屏上：过这么久再看一眼，每扑空一回加倍，封顶 RETRY_MAX；有人操作过、有新登记就重来
const RETRY_MAX = 60000;

const bakes = new Map();   // key → { step, refs, begun }；step()：还有剩就返回 true
const baked = new Set();
const cands = new Set();   // 排练候选 { key, el, run }
const done = new Set();    // 演完的类
const downs = new Map();   // 按着的指针 id → 按下时刻
let timer = 0, timerAt = 0, ric = 0, cur = null, lastInput = 0, bound = false;
let calmSince = 0;         // 这一段「没人碰、没有动画在跑」是从什么时候开始的
let retry = RETRY;
let holds = 0;              // 有人明说「现在别做」（菜单开着）

const now = () => performance.now();
const keyOf = (c) => (typeof c.key === 'function' ? c.key() : c.key);

// 元素此刻真的画在屏上：在视口里、没被藏起来、正中没被别的东西盖住（被盖住的合成器不画，排练等于白做）
export function onScreen(el) {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
  if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true })) return false;
  const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
  const top = document.elementFromPoint(x, y);
  return !!top && (el.contains(top) || top.contains(el));
}

function quiet() {
  if (document.hidden || holds || busy()) return false;
  const t = now();
  for (const [id, at] of downs) if (t - at > 8000) downs.delete(id);   // 抬起事件偶尔收不到（指针被系统接管），别因此永远不做
  return !downs.size && t - lastInput > CALM;
}
// 有会结束的动画在跑（转场、弹层入场）：这时卡显卡线程会被看见。常驻的循环动画（转圈、流光）不算
function animating() {
  try {
    for (const a of document.getAnimations()) {
      if (a.playState !== 'running') continue;
      const t = a.effect && a.effect.getComputedTiming && a.effect.getComputedTiming();
      if (t && t.progress != null && Number.isFinite(t.endTime)) return true;
    }
  } catch {}
  return false;
}

function bind() {
  if (bound) return;
  bound = true;
  const o = { capture: true, passive: true };
  // 捕获阶段挂在 window 上：先于控件自己的按下处理把排练收掉，控件接手时已是原样
  // 按下时当场演的那一场（forced）不归这里收：它就是这次按下叫起来的，由叫它的控件自己收
  const touch = () => { lastInput = now(); if (!cur?.forced) stop(); };
  // 操作完多半换了页面 / 滚到了别处：原先不在屏上的候选可能露出来了，静下来就再看一眼
  const after = () => { lastInput = now(); retry = RETRY; arm(CALM + 50); };
  addEventListener('pointerdown', (e) => { downs.set(e.pointerId, now()); touch(); }, o);
  const up = (e) => { downs.delete(e.pointerId); after(); };
  addEventListener('pointerup', up, o);
  addEventListener('pointercancel', up, o);
  for (const t of ['wheel', 'keydown', 'touchstart']) addEventListener(t, touch, o);
  addEventListener('keyup', after, o);
  addEventListener('scroll', () => { lastInput = now(); }, o);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else arm(CALM); });
}

// 排下一次检查；已经排了更早的就不动
function arm(ms) {
  if (!HAS || globalThis.__lqNoWarm || ric || cur || !(bakes.size || cands.size)) return;
  bind();
  const at = now() + ms;
  if (timer && timerAt <= at) return;
  clearTimeout(timer);
  timerAt = at;
  timer = setTimeout(() => {
    timer = 0;
    ric = window.requestIdleCallback ? requestIdleCallback(tick, { timeout: 1000 }) : setTimeout(() => tick({ timeRemaining: () => 0 }), 200);
  }, ms);
}

// 收掉正在进行的排练并复原（生成器的 finally 里做复原）；没演完不算数，下次空闲从头再来
function stop() {
  const c = cur;
  if (!c) return;
  cur = null; c.dead = true;
  try { c.it.return(); } catch (e) { console.error(e); }
  arm(CALM + 50);
}

function settle(key) {
  done.add(key);
  for (const c of cands) if (keyOf(c) === key) cands.delete(c);
}

function pump(c) {
  requestAnimationFrame(() => {
    if (c.dead) return;
    // 排练途中有液态控件自己动起来了（没经过输入事件：定时器、程序里直接开菜单）：让路。
    // 按下时当场演的不让：被按的那枚按钮自己的按压弹簧就在动
    if (!c.forced && busy()) return stop();
    let r;
    try { r = c.it.next(); } catch (e) { console.error(e); r = { done: true, value: false }; }
    if (!r.done) return pump(c);
    cur = null;
    if (r.value !== false) settle(c.key);
    arm(GAP);
  });
}

function tick(dl) {
  ric = 0;
  if (cur) return;
  const t = now();
  if (!quiet() || animating()) { calmSince = 0; return arm(CALM); }
  if (!calmSince) calmSince = t;
  const roomy = dl.timeRemaining() >= ROOM;
  if (!roomy && t - calmSince < STILL) return arm(GAP);
  // 先演「眼前这一页一点就用得上」的（屏上那枚按钮的菜单），再烘位移图，再演别的
  if (act(true)) return;
  const b = bakes.entries().next();
  if (!b.done) {
    const [key, job] = b.value;
    let more = false;
    job.begun = true;
    try { more = job.step(); } catch (e) { console.error(e); }
    if (!more) { bakes.delete(key); baked.add(key); }
    return arm(roomy ? 0 : GAP);
  }
  if (act(false)) return;
  // 剩下的眼下都演不了（不在屏上、被盖着）：留着，隔一阵再看
  if (cands.size) { arm(retry); retry = Math.min(RETRY_MAX, retry * 2); }
}

// 起一场排练。forced：按下时当场演（不看在不在屏上——手指就按在它上面）。起来了（或一步就演完了）返回 true
function start(c, forced) {
  const key = keyOf(c);
  let it = null, r = { done: true, value: false };
  try { it = c.run(); r = it.next(); } catch (e) { console.error(e); }
  if (!r.done) { cur = { key, c, it, dead: false, forced }; pump(cur); return true; }
  if (r.value !== false) { settle(key); if (!forced) arm(GAP); return true; }
  return false;
}
// 挑一个此刻演得了的候选来演；first：只看标了「先演」的
function act(first) {
  for (const c of cands) {
    if (!!c.first !== first) continue;
    if (done.has(keyOf(c))) { cands.delete(c); continue; }
    if (!onScreen(typeof c.el === 'function' ? c.el() : c.el)) continue;
    if (start(c, false)) return true;
  }
  return false;
}

// 登记一件纯计算的预烘。step()：做一步，还有剩就返回 true。同一个 key 只烘一次（同尺寸的开关整页共用一份）。
// 返回注销函数：登记它的控件都没了、又还没开烘，就不烘了（窗口拖着变宽时分段控件一路换尺寸，中间那些不该排队）
export function warmBake(key, step) {
  if (!HAS || baked.has(key)) return () => {};
  let job = bakes.get(key);
  if (!job) bakes.set(key, (job = { step, refs: 0, begun: false }));
  job.refs++;
  arm(FIRST);
  let live = true;
  return () => {
    if (!live) return;
    live = false;
    if (--job.refs <= 0 && !job.begun && bakes.get(key) === job) bakes.delete(key);
  };
}

// 登记一个排练候选。同一类只要有一个演完就算数，其余候选作废。
//   key ：类名，或返回类名的函数（挂载那一刻还量不到的——比如按钮是圆的还是胶囊——留到排练前再问）
//   el  ：用来判断「此刻在不在屏上」的元素（或返回元素的函数）
//   run ：生成器函数。头一个 yield 之前返回 false＝眼下演不了（换下一个候选）；之后每 yield 一次等一帧；
//         复原写在 finally 里——被用户打断时由这里调 return() 触发，必须同步把一切放回原样
//   opt.first：眼前这一页一点就用得上的，排在位移图预烘和别的排练前面
// 返回 { off(), halt(), now() }：off 注销（控件销毁时）；halt 只收掉正在演的这一场（控件自己要动真格了）；
//   now 现在就演（手指按下的那一刻叫）：这一类演过了、或者眼下演不了返回 false，起来了返回 true（正演着的也算）
export function warmAct(key, el, run, opt) {
  if (!HAS || (typeof key === 'string' && done.has(key))) return { off() {}, halt() {}, now: () => false };
  const c = { key, el, run, first: !!opt?.first };
  cands.add(c);
  retry = RETRY;
  arm(FIRST);
  const halt = () => { if (cur && cur.c === c) stop(); };
  const now = () => {
    if (globalThis.__lqNoWarm || !cands.has(c) || done.has(keyOf(c))) return false;
    if (cur && cur.c === c) { cur.forced = true; return true; }
    stop();
    bind();
    return start(c, true);
  };
  return { halt, now, off() { halt(); cands.delete(c); } };
}

// 先别做：液态菜单开着的整段（展开、停着、收起）调用方按住，收完再放。停着的菜单没有帧循环在跑、也没有输入，
// 光靠上面那几条判不出「屏上正开着一块大玻璃」——这时再叠一场排练，两条滤镜同屏，会卡在人正看着的时候。
// 返回放开的函数（多次调用无害）。
export function warmHold() {
  holds++; stop();
  let live = true;
  return () => { if (!live) return; live = false; holds = Math.max(0, holds - 1); if (!holds) arm(CALM); };
}

// 现在适不适合在主线程上干一件重活（挂一个分页、解一批图）：没人按着、刚才 400ms 内没人碰过、没有液态控件在动、
// 没有菜单开着、没有会结束的动画在跑。给预热之外的后台活用（App 启动后的分页预挂载）：它们按固定时间点开工，
// 撞上用户刚点开的菜单就是一次上百毫秒的卡顿
// still：还要求最后一次输入之后已经静了这么久（毫秒；缺省就是上面那 400ms）
export function calm(still = 0) {
  if (!HAS) return true;
  bind();
  return quiet() && now() - lastInput > still && !animating();
}

// 调试 / 测量用：还有哪些没做。正式包里没法 import 模块，另挂一个全局入口（真机上从调试口看：__lqWarm()）
export const warmState = () => ({ bakes: [...bakes.keys()], acts: [...new Set([...cands].map(keyOf))].filter((k) => !done.has(k)), done: [...done], running: cur ? cur.key : '' });
if (HAS) globalThis.__lqWarm = warmState;
