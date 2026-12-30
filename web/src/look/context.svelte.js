// 根元素（Look.svelte）给里面的控件的几样东西：宽窄、触屏、弹层登记给谁、手机上的确认画在哪。
// 不挂在 Look 里也能用（单独渲染、测试）：按宽版加鼠标算。
import { getContext, setContext } from 'svelte';
const KEY = Symbol.for('bridge.look');
const BARE = { phone: false, touch: false, layer: null, sheet: null, raise() {}, drop() {} };

export class LookState {
  phone = $state(false);
  touch = $state(false);
  layer = $state.raw(null);
  sheet = $state.raw(null);
  // 手机上的确认不管从哪一行叫出来都画在最外层：行在会推入、会滚动的层里，画在那里会被裁掉
  raise(s) { this.sheet = s; }
  drop() { const s = this.sheet; this.sheet = null; s?.close?.(); }
}
export const provideLook = (s) => setContext(KEY, s);
/** @returns {LookState} */
export const useLook = () => getContext(KEY) ?? BARE;

// 一页（Page）给里面的图与表的：右栏多宽、页边、水面线、页头离顶。不在 Page 里的由调用方自己传
const PAGE = Symbol.for('bridge.look.page'), LOOSE = { W: 0, pad: undefined, Y: undefined, hd: undefined, slim: false, tight: false };
export const providePage = (p) => setContext(PAGE, p);
/** @returns {{ W: number, pad?: number, Y?: number, hd?: number, aside?: number, slim: boolean, tight: boolean }} slim：不是手机，但右栏窄于 700（平板竖屏、小窗口）；tight：手机，或右栏窄于 520（折叠屏展开，正文只剩手机那么宽），表按手机的样子排 */
export const usePage = () => getContext(PAGE) ?? LOOSE;
