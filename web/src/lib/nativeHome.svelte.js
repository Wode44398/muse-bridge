// 原生壁纸（手机 App）：月尘壁纸 + 主页暗角 + 主页的玻璃（Dock、账户胶囊、协作通览）由原生 GL 画，垫在 WebView 底下（android/.../nh/NativeWall）。
// 主页上网页变透明，图标、胶囊上的字、账户卡、菜单、转场都还是网页的；原生只替网页画「壁纸那一半」，省掉 WebView 里
// 每帧的壁纸合成、拷给玻璃的中转和 JS（S25 实测整机 CPU 约 −30~50%，见记忆 project_bridge_native_home_experiment）。
//
// 网页 → 原生（AndroidStore）：
//   nhActive(on)   月尘壁纸 + 开关开着：原生接管壁纸（网页不再挂壁纸页、主页底色透明、玻璃都不画）
//   nhRun(on)      主页露着（含转场、手势返回露出主页）就逐帧，被分页整页盖住就停
//   nhSync(场景)   dpr、明暗、跟着时间的天色、视差开关与幅度
//   nhGlass(包)    主页上每块玻璃与整屏虚化此刻的样子（形状、形变、材质、不透明度、先后）：components/collab/glass/engine.svelte.js 的
//                  原生分支每帧量、有变化才发；原生（nh/JellyGL）用同一份着色器画，网页只留字和图标
//   nhMorph(转场)  分页打开 / 收回：网页转场的快照里没有壁纸，推近与压暗由原生用同一条弹簧同步做
// 原生 → 网页：window.__nh.cross(dark)：明暗通用壁纸演黄昏 / 黎明到一半，这一刻换图标明暗（同网页版 onthemecross）
//              window.__nh.resync()：App 回到前台，原生请网页把玻璃整包重发一次
//              window.__nh.fail()：玻璃的着色器在这台机器上编不过，壁纸和玻璃都回到网页自己画
//
// 别的网页玻璃（账户卡、长按菜单、「更多」、插件卡片）是 backdrop-filter，采不到 WebView 底下的原生画面：
// 卡片里看到的是没经折射的壁纸。开关在 设置 › 主页（支持的 App 才出现），关掉就回到网页自己画壁纸。
// nhWallVersion() 没有或小于 4 的旧包当成不支持，壁纸和玻璃都由网页自己画。这个名字别改回 nhVersion，原因见 MainActivity。
import { ui } from './state.svelte.js';
import { setNativeBackdrop } from './liquid/glass.js';

// 只认顶层页面：原生接口会注入到所有 iframe，界面样稿里打包的正式版主页在预览框里跑起来，也会去开关真的壁纸层
const TOP = (() => { try { return typeof window !== 'undefined' && window.top === window; } catch { return false; } })();
const S = TOP ? window.AndroidStore : null;
const NH_VER = (() => { try { return S && typeof S.nhWallVersion === 'function' ? +S.nhWallVersion() || 0 : 0; } catch { return 0; } })();
export const NH_AVAIL = NH_VER >= 4 && typeof S?.nhGlass === 'function';
const PREF = 'bridge-native-wall';

export const nh = $state({
  pref: NH_AVAIL && (() => { try { return localStorage.getItem(PREF) !== '0'; } catch { return true; } })(),
});

export function setNativeHome(on) {
  nh.pref = !!on;
  try { localStorage.setItem(PREF, on ? '1' : '0'); } catch {}
}

let lastActive = null, lastRun = null, lastSent = '';
export function nhActive(on) {
  if (!NH_AVAIL || on === lastActive) return;
  lastActive = on;
  try { document.documentElement.classList.toggle('nh-wall', !!on); } catch {}
  try { S.nhActive(!!on); } catch {}
  if (!on) { lastRun = null; lastSent = ''; }
  for (const f of activeFns) try { f(!!on); } catch {}
}
// 接管 / 交还时通知（玻璃引擎：原生交还时清掉了它画的东西，再接管要整包重发）
const activeFns = new Set();
export function onNhActive(fn) { activeFns.add(fn); return () => activeFns.delete(fn); }
export function nhRun(on) {
  if (!NH_AVAIL || !lastActive || on === lastRun) return;
  lastRun = on;
  // 主页重新露面：壁纸层重新申领一次，最后那份场景原样重发。这里记着的「已接管」只是网页这边的说法，
  // 原生那边若被别处关掉了，主页就只剩一片底色，而且一直回不来；已经接管着时原生什么都不做
  if (on) { try { S.nhActive(true); if (lastSent) S.nhSync(lastSent); } catch {} }
  try { S.nhRun(!!on); } catch {}
  // 重新开始逐帧：停着那段原生画的是离开前的样子，玻璃整包重发一次，对齐到现在
  if (on) for (const f of resyncFns) try { f(); } catch {}
}
// 要把玻璃整包重发的时刻（原生重新开始逐帧、App 回到前台）：玻璃引擎挂上自己的处理
const resyncFns = new Set();
export function onNhResync(fn) { resyncFns.add(fn); return () => resyncFns.delete(fn); }
export function nhSend(payload) {
  if (!lastActive) return;
  const j = JSON.stringify(payload);
  if (j === lastSent) return;
  lastSent = j;
  try { S.nhSync(j); } catch {}
}
/** 分页转场同步（lib/pageMorph 在伪元素就绪、动画开演的那一拍调） */
export function nhMorph(kind, ox = 0, oy = 0, spring = null) {
  if (!lastActive) return;
  try { S.nhMorph(JSON.stringify({ kind, ox, oy, k: spring?.stiffness || 0, c: spring?.damping || 0 })); } catch {}
}
export const nhIsActive = () => !!lastActive;
/** 主页的玻璃此刻的样子（json 串；engine 已去重）。原生没接管时不发，返回 false（接管时 onNhActive 再叫它重发） */
export function nhGlass(json) {
  if (!NH_AVAIL || !lastActive) return false;
  try { S.nhGlass(json); return true; } catch { return false; }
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
    fail() { nh.pref = false; },   // 只管这一次打开，不改用户的设置
  };
}

export function nhTheme() { return ui.glassMode === 'B' ? 'light' : 'dark'; }
