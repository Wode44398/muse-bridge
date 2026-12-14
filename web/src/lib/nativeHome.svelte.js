// 原生壁纸（手机 App）：月尘壁纸 + 主页暗角 + Dock / 账户胶囊两块玻璃由原生 GL 画，垫在 WebView 底下（android/.../nh/NativeWall）。
// 主页上网页变透明，图标、胶囊上的字、账户卡、菜单、转场都还是网页的；原生只替网页画「壁纸那一半」，省掉 WebView 里
// 每帧的壁纸合成、拷给玻璃的中转和 JS（S25 实测整机 CPU 约 −30~50%，见记忆 project_bridge_native_home_experiment）。
//
// 网页 → 原生（AndroidStore）：
//   nhActive(on)   月尘壁纸 + 开关开着：原生接管壁纸（网页不再挂壁纸页、主页底色透明、Dock 与胶囊不画 Figma 玻璃）
//   nhRun(on)      主页露着（含转场、手势返回露出主页）就逐帧，被分页整页盖住就停
//   nhSync(场景)   dpr、明暗、跟着时间的天色、视差开关与幅度、Dock 矩形 / 圆角 / 强度、胶囊布局矩形 / 圆角
//   nhSlab(此刻)   Dock / 胶囊这两块玻璃的宿主此刻在哪、多不透明（开机落位、转场、液态按压、液滴菜单淡出都带着 CSS 变换与
//                  透明度）——trackSlab() 盯着，动画期间逐帧报，有变化才发；原生没收到之前不画这块玻璃
//   nhMorph(转场)  分页打开 / 收回：网页转场的快照里没有壁纸，推近与压暗由原生用同一条弹簧同步做
//   nhCollab(包)   协作通览的玻璃（块、卡边、「收起」、详情卡、整屏虚化）此刻的样子：components/collab/glass/engine.svelte.js 的原生分支
//                  每帧量、有变化才发；原生（nh/CollabGL）画玻璃、墨层、投影与虚化，网页只留字和图标。nhVersion() ≥ 3 的包才有
// 原生 → 网页：window.__nh.cross(dark)：明暗通用壁纸演黄昏 / 黎明到一半，这一刻换图标明暗（同网页版 onthemecross）
//              window.__nh.resync()：App 回到前台，原生请网页把协作玻璃整包重发一次（旧包没有这一条，网页自己在回前台时也会重发）
//
// 别的网页玻璃（账户卡、长按菜单、「更多」、插件卡片）是 backdrop-filter，采不到 WebView 底下的原生画面：
// 卡片里看到的是没经折射的壁纸。开关在 设置 › 主页（支持的 App 才出现），关掉就回到网页自己画壁纸。
import { ui } from './state.svelte.js';
import { setNativeBackdrop } from './liquid/glass.js';

const S = typeof window !== 'undefined' ? window.AndroidStore : null;
const NH_VER = (() => { try { return S && typeof S.nhVersion === 'function' ? +S.nhVersion() || 0 : 0; } catch { return 0; } })();
export const NH_AVAIL = NH_VER >= 2;
/** 原生也画协作通览的玻璃（nhCollab） */
export const NH_COLLAB = NH_VER >= 3 && typeof S?.nhCollab === 'function';
const PREF = 'bridge-native-wall';

export const nh = $state({
  pref: NH_AVAIL && (() => { try { return localStorage.getItem(PREF) !== '0'; } catch { return true; } })(),
});

export function setNativeHome(on) {
  nh.pref = !!on;
  try { localStorage.setItem(PREF, on ? '1' : '0'); } catch {}
}

let lastActive = null, lastRun = null, lastSent = '';
const lastSlab = {};
export function nhActive(on) {
  if (!NH_AVAIL || on === lastActive) return;
  lastActive = on;
  try { document.documentElement.classList.toggle('nh-wall', !!on); } catch {}
  try { S.nhActive(!!on); } catch {}
  if (!on) { lastRun = null; lastSent = ''; for (const k in lastSlab) delete lastSlab[k]; }
  for (const f of activeFns) try { f(!!on); } catch {}
}
// 接管 / 交还时通知（协作玻璃的引擎：原生交还时清掉了它画的东西，再接管要整包重发）
const activeFns = new Set();
export function onNhActive(fn) { activeFns.add(fn); return () => activeFns.delete(fn); }
export function nhRun(on) {
  if (!NH_AVAIL || !lastActive || on === lastRun) return;
  lastRun = on;
  try { S.nhRun(!!on); } catch {}
  // 重新开始逐帧：停着那段原生画的是离开前的样子，协作玻璃整包重发一次，对齐到现在
  if (on) for (const f of resyncFns) try { f(); } catch {}
}
// 要把协作玻璃整包重发的时刻（原生重新开始逐帧、App 回到前台）：玻璃引擎挂上自己的处理
const resyncFns = new Set();
export function onNhResync(fn) { resyncFns.add(fn); return () => resyncFns.delete(fn); }
export function nhSend(payload) {
  if (!lastActive) return;
  const j = JSON.stringify(payload);
  if (j === lastSent) return;
  lastSent = j;
  try { S.nhSync(j); } catch {}
}
function sendSlab(k, r, a) {
  if (!lastActive) return;
  const j = JSON.stringify({ k, x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.w.toFixed(2), h: +r.h.toFixed(2), a: +a.toFixed(3) });
  if (j === lastSlab[k]) return;
  lastSlab[k] = j;
  try { S.nhSlab(j); } catch {}
}

// 元素此刻在屏上的样子：包围盒（含 CSS 变换）与实际不透明度（visibility:hidden 算 0；祖先的 opacity 连乘，含 WAAPI 动画中的值）
function measure(el) {
  const b = el.getBoundingClientRect();
  const r = { x: b.left, y: b.top, w: b.width, h: b.height };
  let a = 1;
  for (let n = el; n && n !== document.body && a > 0; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if ((n === el && cs.visibility === 'hidden') || cs.display === 'none') return { r, a: 0 };
    a *= parseFloat(cs.opacity) || 0;
  }
  return { r, a: Math.max(0, Math.min(1, a)) };
}
export function animating(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    try { if (n.getAnimations().some((x) => x.playState === 'running' || x.pending)) return true; } catch {}
  }
  return false;
}

/**
 * 盯住一块玻璃的宿主元素，把它此刻的位置与不透明度报给原生（k = 'dock' | 'pill'）。
 * 不常驻逐帧：只在可能动起来的时刻（样式变了、开机落位 / 转场 / 安全区注入、尺寸变了……）跟一段 rAF，
 * 元素或祖先上有动画在跑就一直跟，停了再补两帧收尾。返回 { poke, stop }：poke() 让它跟一段。
 */
export function trackSlab(k, el, { watch = [] } = {}) {
  let raf = 0, until = 0, tail = 0, alive = true;
  // 量到 0×0（主页整页 display:none）不报，原生留着上一份。打开分页时 DOM 在转场开演前就切到了分页、主页藏起来，
  // 可屏上主页的快照还在、原生也还在把它推近压暗——这一拍报成「不透明度 0」，玻璃先没了、上面的字和图标还在跟着推近（胶囊和 Dock 散架）。
  // 真藏起来时原生本来就停画（nhRun），露面那一刻 ResizeObserver 会再报
  const report = () => { const m = measure(el); if (m.r.w > 0 && m.r.h > 0) sendSlab(k, m.r, m.a); };
  const step = () => {
    raf = 0;
    if (!alive) return;
    report();
    const now = performance.now();
    if (now < until || animating(el)) { tail = 2; raf = requestAnimationFrame(step); }
    else if (tail-- > 0) raf = requestAnimationFrame(step);
  };
  const poke = (ms = 320) => {
    if (!alive) return;
    until = Math.max(until, performance.now() + ms);
    if (!raf) raf = requestAnimationFrame(step);
  };
  // rAF 可能被节流（原生盖着时 WebView 不出帧）：先同步报一次，不靠第一帧
  report();
  poke(600);
  const mo = new MutationObserver(() => poke());
  for (const n of [el, ...watch]) if (n) mo.observe(n, { attributes: true, attributeFilter: ['style', 'class'] });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-boot', 'data-vt', 'class', 'style'] });
  const ro = new ResizeObserver(() => poke());
  ro.observe(el);
  const onEv = () => poke(600);
  addEventListener('resize', onEv);
  addEventListener('bridge-insets', onEv);
  document.addEventListener('visibilitychange', onEv);
  const onAnim = (e) => { if (e.target === el || e.target.contains?.(el)) poke(); };
  document.addEventListener('transitionrun', onAnim, true);
  document.addEventListener('animationstart', onAnim, true);
  return {
    poke,
    stop() {
      alive = false; cancelAnimationFrame(raf);
      mo.disconnect(); ro.disconnect();
      removeEventListener('resize', onEv); removeEventListener('bridge-insets', onEv);
      document.removeEventListener('visibilitychange', onEv);
      document.removeEventListener('transitionrun', onAnim, true);
      document.removeEventListener('animationstart', onAnim, true);
    },
  };
}
/** 分页转场同步（lib/pageMorph 在伪元素就绪、动画开演的那一拍调） */
export function nhMorph(kind, ox = 0, oy = 0, spring = null) {
  if (!lastActive) return;
  try { S.nhMorph(JSON.stringify({ kind, ox, oy, k: spring?.stiffness || 0, c: spring?.damping || 0 })); } catch {}
}
export const nhIsActive = () => !!lastActive;
/** 协作通览的玻璃此刻的样子（json 串；engine 已去重）。原生没接管时不发，返回 false（接管时 onNhActive 再叫它重发） */
export function nhCollab(json) {
  if (!NH_COLLAB || !lastActive) return false;
  try { S.nhCollab(json); return true; } catch { return false; }
}
/** 原生壁纸此刻垫在主页底下（<html class="nh-home">）：Home 在主页露着且原生接管时开、离开主页关；液态玻璃滤镜的背景闸门跟着切 */
export function nhHomeShown(on) {
  try { document.documentElement.classList.toggle('nh-home', !!on); } catch {}
  setNativeBackdrop(!!on);
}

// 原生回调：天色过半。Home 挂上自己的处理
const crossFns = new Set();
export function onNhCross(fn) { crossFns.add(fn); return () => crossFns.delete(fn); }
if (NH_AVAIL && typeof window !== 'undefined') {
  window.__nh = {
    cross(dark) { for (const f of crossFns) try { f(!!dark); } catch {} },
    resync() { for (const f of resyncFns) try { f(); } catch {} },
  };
}

export function nhTheme() { return ui.glassMode === 'B' ? 'light' : 'dark'; }
