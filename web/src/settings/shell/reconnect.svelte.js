// 断线后又连上时做一次。断线期间的读取都失败了，值标着旧数据、停着不许改；不重读，人不退出这一页就一直这样。在组件初始化里调。
import { untrack } from 'svelte';
import { ui } from '../../lib/state.svelte.js';
/**
 * 有的接口连得上、有的连不上时，断线标志会来回翻。每翻一次都整页重读，一秒能发出上千个请求；所以头一次马上做，之后隔 GAP 才再做一次。
 * 做完一次又断的，多半是有个接口一直连不上：重读里有它，页面自己每几秒也会去碰它。下一次隔得更久，不然一直停不下来。
 * 安稳了 CALM 这么久才断的，是真断了一次，从头算；这个时长要比最长的间隔还长，不然隔着间隔等的时候就被当成安稳了
 */
const GAP = 5000, MOST = 30_000, CALM = 2 * MOST;
/** @param {() => void} fn */
export function onReconnect(fn) {
  let was = untrack(() => ui.offline), last = -Infinity, gap = GAP, fresh = false, timer = 0;
  const run = () => { timer = 0; last = performance.now(); fresh = true; untrack(fn); };
  $effect(() => {
    const off = ui.offline, since = performance.now() - last;
    if (off) {
      clearTimeout(timer); timer = 0;
      if (since > CALM) gap = GAP; else if (fresh) gap = Math.min(gap * 2, MOST);
      fresh = false;
    } else if (was && !timer) { if (since < gap) timer = setTimeout(run, gap - since); else run(); }
    was = off;
  });
  $effect(() => () => clearTimeout(timer));
}
