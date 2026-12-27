// 登记返回层：谁最后打开，谁先被系统返回关掉（规则见 stack.js，按下返回之后找谁见 ../nav.js）。
//
// 单独成一个文件，是因为菜单、对话框这类共用控件也要登记，而它们也会被不带主应用的入口引用。
// 这里不许引主应用的状态、接口、分页。
import { getContext, setContext } from 'svelte';
import { createBackStack } from './stack.js';

// 同一轮同步更新算一拍（容器层据此认出「和我一起登记的」那几层，见 nav/stack.js）
let beat = 0, beatArmed = false;
function tick() {
  if (!beatArmed) { beatArmed = true; queueMicrotask(() => { beat++; beatArmed = false; }); }
  return beat;
}
export const stack = createBackStack({ tick });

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
