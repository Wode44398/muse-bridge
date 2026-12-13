// 系统返回（安卓返回键 / 侧滑、浏览器后退）：一级级往回退，永不误退 app。
//
// 双通道：
//   ① apk 原生通道（主路径，无竞态）：MainActivity.onBackPressed() 总是拦下系统返回，
//      evaluateJavascript 调 window.__bridgeBack()——JS 退了一级返回 true；已经在最底下
//      返回 false，原生 moveTaskToBack(true) 退后台（不杀进程，回来秒续）。
//      旧方案靠 WebView history 哨兵：连续快速侧滑时哨兵被消费、popstate 补哨兵还没跑完，
//      原生 canGoBack() 已是 false → 直接退出 app。原生通道不再依赖 history，竞态根除。
//   ② 浏览器通道（网页版兜底）：垫「哨兵」history entry，系统返回消费哨兵触发 popstate，
//      popstate 里退一级再补回哨兵。浏览器拿不到返回事件只能如此；apk 里原生总是拦截，
//      WebView 收不到返回键，此通道自然休眠（哨兵无害）。
//
// 一次返回按这个先后找人管，第一个肯管的管：
//   1. 转场播放中（入场 / 主题换场）→ 吞掉，动画不被打断
//   2. 层栈（lib/nav/stack.js）：这一屏上最后打开的那一层——菜单、弹层、sheet、抽屉、子页、工作区、
//      搜索态、多选态、设置、登录、文件预览……全在这一个栈里，后开先关。
//      没有「设置在登录上面、登录在抽屉上面」这样写死的名单：谁盖着谁，看的是打开的先后。
//   3. 分页自己的逐级返回（registerPageBack）：层栈管不到的那几家（dimensio 有自己的一套层）
//   4. 「从哪来回哪去」（lib/screenReturn.js）：插件页面替人跳过来的这一页，回发起的那一页
//   5. 离开这一页回主页（registerPageExit 登记的收场动画，没登记就 closePage）
//   6. 已经在主页 / 单 agent 模式的根页 → false（原生退后台；浏览器原地不动）
//
// 层怎么接：`$effect(() => { if (open) return pushBackLayer(close); })`——开着才登记，关了 / 卸载了自动注销。
// 分页里的层会自动只在那一页上算数（见 pushBackLayer），不用自己判断 ui.screen。
import { getContext, setContext } from 'svelte';
import { ui, rootScreen } from './state.svelte.js';
import { isPageWindow } from './windowPage.svelte.js';
import { preview, closePreview } from './preview.svelte.js';
import { closePage, switchPage } from './pageMorph.js';
import { takeScreenReturn, takeNativeReturn } from './screenReturn.svelte.js';
import { NATIVE_LAYERS } from './screenReturn.js';
import { createBackStack, PASS } from './nav/stack.js';

export { PASS };

// 同一轮同步更新算一拍（容器层据此认出「和我一起登记的」那几层，见 nav/stack.js）
let beat = 0, beatArmed = false;
function tick() {
  if (!beatArmed) { beatArmed = true; queueMicrotask(() => { beat++; beatArmed = false; }); }
  return beat;
}
const stack = createBackStack({ tick });

// —— 分页作用域 ——
// 分页是保活的：切走只休眠、组件不卸载，里面开着的层还登记着。每个分页外面包一层 NavScope
// （components/NavScope.svelte）把自己是哪一屏放进组件上下文；它里面的组件登记返回层时自动带上这一屏，
// 人在别的屏上按返回就不会去关一个看不见的东西。
const SCOPE = Symbol('nav.scope');
/** 给 NavScope 用：把「这棵组件树属于哪一屏」放进上下文。screens() 回一个屏名或一组屏名。 */
export function setNavScope(screens) { setContext(SCOPE, screens); }
// 组件初始化和 $effect / onMount 执行期间都读得到组件上下文；事件回调、模块顶层读不到（当全局层）
function scopeHere() {
  try { const f = getContext(SCOPE); return typeof f === 'function' ? f() : null; } catch { return null; }
}
/** 给 NavScope 自检用：此刻（effect 里）认出来的作用域 */
export function navScopeHere() { return scopeHere(); }

/**
 * 登记一层返回，回注销函数。fn = 这一层的「退一步」：通常是关掉自己；有好几级的（表单的上一步、文件夹的上一级）
 * 自己决定这一下退一格还是收掉。「这一下不归我管」时 return PASS，交给下面那层。
 *
 *   $effect(() => { if (open) return pushBackLayer(close); });
 *
 * opts.screen：只在这一屏上算数。不给 = 自动取所在分页（在 $effect / onMount / 组件初始化里调才认得出，
 *   分页外面的全局浮层认不出就是全局）；明确给 null = 强制全局。
 * opts.name：给这层起名（排查用；preview / settings / login / routines / drawer 这几个名字「原生返回」会认）。
 * opts.container：容器层（工作区、设置这类里面还会再开层的）——和它同一拍登记的内容留在它上面，见 nav/stack.js。
 */
export function pushBackLayer(fn, opts = {}) {
  const screen = opts.screen === undefined ? scopeHere() : opts.screen;
  return stack.push(fn, { screen, name: opts.name, container: !!opts.container });
}

/** 这一屏上此刻还开着返回层吗（整页右滑退出这类手势先问它：有层开着就不该把整页划走） */
export function backLayerOpen(screen = ui.screen) { return stack.count(screen) > 0; }

const pageBacks = {};
const pageExits = {};
const reg = (table, screens, fn) => {
  const keys = Array.isArray(screens) ? screens : [screens];
  for (const k of keys) table[k] = fn;
  return () => { for (const k of keys) if (table[k] === fn) delete table[k]; };
};
/**
 * 分页自己的逐级返回：层栈里这一屏已经没有层了才问它。回真 = 它退了一级；回假 = 已经在这一页的根上。
 * 只给自带一套层的分页用（dimensio）；普通分页里的层一律 pushBackLayer。
 */
export function registerPageBack(screens, fn) { return reg(pageBacks, screens, fn); }
/** 分页怎么离开回主页（它自己的收场动画）。不登记 = closePage(screen)。 */
export function registerPageExit(screens, fn) { return reg(pageExits, screens, fn); }

// 退一级。返回 true = 消费了这次返回；false = 已经在最底下。
function goBack() {
  // 页面转场 / 主题换场播放中：吞掉返回（<1s 的动画，不让侧滑把 app 切后台打断演出）。
  if (ui.morphing || ui.enterClaude || ui.enterStudio || ui.themeTransition) return true;
  const screen = ui.screen;
  // 手机 App 里插件页面经宿主中转替人跳过来的这一下（bridge.nav / composer，lib/pluginHostRelay.js 落地后记的）：
  // 插件页面还压在后面活着，返回就切回它（同 screenReturn 的规则：只认一次、到了以后去了别处即作废）。
  // 目标是层（文件预览 / 设置里的插件详情）就连层一起收掉——直接置 false 不走设置自己的逐级后退：那会退回
  // 扩展列表而不是收起设置；切回插件页本来就盖住了主界面，收场动画看不见。
  // 人落地以后另开的东西照常先关：最上面是一层没名字的（菜单、弹层）就先轮到它，记录留着。
  const top = stack.top(screen);
  if (!top || NATIVE_LAYERS.includes(top.name)) {
    // 「那一层开着没」只认这一屏上真登记着的层：别的分页里没收的抽屉 / 定时任务页是看不见的，不该拦住这一下
    const nat = takeNativeReturn((name) => stack.has(name, screen) || (name === 'preview' && preview.open && preview.host === 'app'));
    if (nat) {
      if (nat.layer === 'preview') closePreview();
      else if (nat.layer === 'settings') ui.settingsOpen = false;
      try { window.AndroidStore?.resumePluginPage?.(); } catch {}
      return true;
    }
  }
  if (stack.back(screen)) return true;
  // 文件预览开着却没有哪个查看器在管（没挂上、或者它那一屏正休眠）：直接收掉，别让它悬着
  if (preview.open && preview.host === 'app') { closePreview(); return true; }
  try { if (pageBacks[screen]?.()) return true; } catch {}
  // 插件页面替人跳过来的这一页（bridge.nav 去会话 / 别的应用、composer 交给 Claude；lib/screenReturn.js）：
  // 回到发起的那一页（应用还保活着，状态都在），而不是收回入口回主页——人是从那一页过来的，没经过主页。
  // 放在这一页自己的层之后（先关这一页里开着的东西）、根页判断之前：单 agent 模式下从应用跳到根页同样该回应用。只认一次。
  const from = takeScreenReturn();
  if (from) { switchPage(from); return true; }
  // 单 agent 模式或独立分页窗口：根页就是底
  if (isPageWindow() || screen === rootScreen()) return false;
  // 离开这一页：收回它在主页上的入口（lib/pageMorph.js），或者它自己登记的收场动画
  const exit = pageExits[screen];
  if (exit) { try { exit(); } catch { closePage(screen); } } else closePage(screen);
  return true;
}

let inited = false;
export function initNav() {
  if (inited || typeof window === 'undefined') return;
  inited = true;
  // ① 原生通道入口：apk 壳 onBackPressed 调它。true=JS 消费；false=原生退后台。
  window.__bridgeBack = () => {
    let used = false;
    try { used = !!goBack(); } catch {}
    // 原生通道没有 popstate：告诉页面「系统返回刚处理过一次」（谁盖着谁可能变了，lib/backGestureExclusion 的使用方据此重量）
    try { window.dispatchEvent(new Event('bridge:back')); } catch {}
    return used;
  };
  // 排查用：此刻返回会先关谁（从上到下；live=false 的是别的屏上休眠着的层）
  window.__bridgeBackTrace = () => ({ screen: ui.screen, layers: stack.trace(ui.screen) });
  // ② 浏览器通道：垫哨兵，之后任意系统返回都先落到这次 pushState 上、被 popstate 拦截。
  try { history.pushState({ navSentinel: 1 }, ''); } catch {}
  window.addEventListener('popstate', () => {
    try { goBack(); } catch {}
    // 补回哨兵——下次系统返回仍被拦，永不直接退出页面。
    try { history.pushState({ navSentinel: 1 }, ''); } catch {}
  });
}
