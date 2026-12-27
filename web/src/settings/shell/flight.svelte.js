// 从分页扇点进一家、再退回来的那一段：扇面立成头上的额度，标从扇沿挪到页名前，水面线两页共用一条，别的在原处淡入淡出。
// 全部由那一层自己的弹簧推（nav 的 Layer.s，0 在首页、1 在分页），没有别的时钟：左缘手势、半路返回拨的都是它，任何一刻都能掉头。
// 两头各登记一次：首页（手机是 Root，宽屏是 HomeView）给扇子和它的水面线多高；分页的头（agent/Hero）说额度画上了没有、标在哪。
// 高度一律从系统栏底下算起，岸（Shore）自己会加上那一截。
import { untrack } from 'svelte';
import { adapter } from '../adapters/index.js';
import { env } from '../context.svelte.js';
import { samePage } from '../core/loc.js';
import { FAMILY } from '../panels/agent/families.js';
import { panelNow } from '../panels/index.js';
import { rawAt, rawPool } from '../state/arches.svelte.js';
import { SNAP, clamp, lerp, reduced, win } from '../ui.js';

/** @typedef {import('./nav.svelte.js').Layer} Layer */
/** @typedef {{ fan: () => any, y: () => number }} Base  fan 分页扇的组件；y 它的水面线此刻多高（滚走的已经减掉） */
/** @typedef {{ key: number, leaves: () => boolean, mark: () => { x: number, y: number, w: number, top: number } | null }} Head  leaves 额度画上了没有；mark 页名前那枚标的正中（top 是系统栏那一截） */

/** @param {{ nav: ReturnType<typeof import('./nav.svelte.js').createNav>, tall: () => number, wet: (l: Layer) => boolean, y: (l: Layer) => number, scrolled: (l: Layer) => number }} o  y 有图的页水面线停在多高 */
export function createFlight({ nav, tall, wet, y, scrolled }) {
  let base = $state.raw(/** @type {Base | null} */ (null)), heads = $state.raw(/** @type {Head[]} */ ([])), turn = 0;
  const layer = $derived(nav.layers.find((l) => l.fly && !l.hush) || nav.layers.find((l) => l.fly) || null);
  const p = $derived(layer ? clamp(layer.s.v) : 1), id = $derived(layer ? env.page(layer.loc.page)?.mark || '' : ''), dip = $derived(!!layer && wet(layer));
  const till = $derived(!layer ? 0 : dip ? y(layer) - scrolled(layer) : tall() + 60), from = $derived(base ? base.y() : till), level = $derived(lerp(from, till, win(p, .02, .86)));
  const bay = $derived((layer && base?.fan()?.bay(id)) || null), mine = $derived(heads.find((h) => h.key === layer?.key) || null);
  const seat = $derived(mine?.mark() || null);

  return {
    get layer() { return layer; }, get id() { return id; }, get p() { return p; }, /** 这一家要变成额度 */ get dip() { return dip; },
    /** 水面线此刻多高；那一页自己滚了多远（画在它里面的东西要加回来） */ get level() { return level; }, get top() { return layer ? scrolled(layer) : 0; },
    /** 首页的东西跟着水面挪了多少；淡掉几成 */ get pan() { return layer ? level - from : 0; }, get gone() { return layer ? win(p, 0, .34) : 0; },
    /** 分页的正文离停稳还差多少；第 i 节出来几成 */ get drift() { return dip ? level - till : 0; }, come: (/** @type {number} */ i) => win(p, .54 + i * .06, Math.min(1, .86 + i * .05)), win: (/** @type {number} */ a, /** @type {number} */ b) => win(p, a, b),
    get bay() { return bay; }, /** 扇面、标已经由分页接着画：首页这边同一帧撤掉 */ get away() { return dip && !!bay && !!mine?.leaves(); }, get flown() { return !!bay && !!seat; },
    /** 页名前那枚标此刻的样子 */
    get mark() {
      if (!seat || !bay) return '';
      const k = 1 - win(p, 0, .66), m = bay.mark;
      return `translate(${((m.x - seat.x) * k).toFixed(2)}px,${((seat.top + from - m.up - seat.y) * k).toFixed(2)}px) scale(${lerp(1, m.s / seat.w, k).toFixed(4)})`;
    },
    home(/** @type {Base} */ b) { base = b; return () => { if (base === b) base = null; }; },
    page(/** @type {Head} */ h) { untrack(() => { heads = [...heads, h]; }); return () => { heads = heads.filter((x) => x !== h); }; },
    /** 退回去时能不能变回扇子。扇子在画面外、正显示搜索结果的，照常推走 @param {import('../manifest/types').Loc} loc */
    back(loc) {
      if (reduced() || !env.page(loc.page)?.mark || env.page(loc.page)?.parent || !base) return false;
      const at = base.y(); return at > 60 && at < tall() + 100 && !!base.fan()?.bay(env.page(loc.page)?.mark);
    },
    /** 点了扇子上的一家 @param {{ id: string, loc: import('../manifest/types').Loc }} it */
    async open(it) {
      const now = layer, n = ++turn;
      if (now?.out && samePage(now.loc, it.loc)) { nav.turn(now); return; }
      // 上一家还没退完：扇子上别的几家都还没转回来，催它走完再开
      if (now) {
        now.s.set(0, { o: SNAP });
        for (const t0 = performance.now(); untrack(() => layer) && performance.now() - t0 < 600;) await new Promise((r) => requestAnimationFrame(r));
        if (n !== turn || nav.live.length) return;   // 等着的时候又点了别的，以后点的为准
      }
      const pool = FAMILY[it.id]?.pool, a = pool ? adapter(pool) : null, raw = rawPool(it.id);
      if (raw) a?.adopt?.(raw, rawAt(it.id));   // 扇子读到的那一份可能比账号池手上的新：先交过去，不然会先立到旧的数、读完再跳
      // 头图、账号池的代码还没下载完的那一次，没有东西可接，照常推入
      nav.go(it.loc, { fly: !reduced() && !!base && !layer && !!panelNow('agent', 'hero') && (!pool || !!a) });
    },
  };
}

/**
 * 逐帧给一串元素写不透明度与位移，演完全部还原。写在元素上而不是包一层：节与节的间距、页头的定位都看相邻关系，多一层就乱了。
 * 在组件初始化里调；get 回 null 是没在演。root 里晚一拍才出来的（一行状态、读到数才有的一节）当场补上，不然会先亮一帧
 * @param {() => Iterable<[Element | null | undefined, number, string]> | null} get  [元素, 不透明度, transform]
 * @param {() => Element | null | undefined} root
 */
export function paint(get, root) {
  let had = new Set(), more = $state(0), on = $state(false);
  $effect(() => { const e = on && root(); if (!e) return; const o = new MutationObserver(() => { more++; }); o.observe(e, { childList: true, subtree: true }); return () => o.disconnect(); });
  const off = (e) => { e.style.opacity = ''; e.style.transform = ''; };
  $effect(() => {
    more;
    const L = get(), now = new Set();
    on = !!L;
    for (const [e, o, tf] of L || []) if (e instanceof HTMLElement || e instanceof SVGElement) { now.add(e); e.style.opacity = o >= 1 ? '' : String(+Math.max(0, o).toFixed(4)); e.style.transform = tf; }
    for (const e of had) if (!now.has(e)) off(e);
    had = now;
  });
  $effect(() => () => had.forEach(off));
}
/** 竖着挪 @param {number} y */
export const shift = (y) => (Math.abs(y) < .005 ? '' : `translateY(${y.toFixed(2)}px)`);
