<script>
  // 岸：盖到水面线为止，底下露出水色。一屏至多一条水面线；y 给 null 是没有图的页，整页都是岸。换页时水面随页升降
  // line：水面线也由它画。换页时水面在动，图自己画的线停在原处，两样会脱开；单独一页的水面不动，线由图画（曲线、线路圈要断开、变虚）
  import { untrack } from 'svelte';
  import { useLook } from './context.svelte.js';
  import { SOFT, Spring } from './motion.svelte.js';
  /** top 这一页滚了多远（水面跟着内容走）；of 水面归哪一页，换了归属时从看得见的位置接着走；calm 水面到位了，图等它再开始画；drive 由外面逐帧给高度（分页扇变成额度的那一段，水面和图要在同一帧里走），给 null 就从停下的地方接着自己走 */
  let { y = null, tall = 0, top = 0, line = false, of = '', drive = null, calm = $bindable(false) } = $props();
  const lk = useLook(), to = $derived(y ?? tall + 60), off = $derived(y === null ? 0 : top), lv = new Spring(untrack(() => to), { ...SOFT, eps: .05 });
  let dry = untrack(() => y === null), was = untrack(() => of), sunk = untrack(() => off);
  let driven = false;
  $effect.pre(() => { const v = to, d = y === null, o = of, f = off, g = drive; untrack(() => {
    if (g !== null) { lv.jump(g); driven = true; dry = d; was = o; sunk = f; return; }
    if (driven) { driven = false; lv.v += f; sunk = f; was = o; }   // 高度里原来已经减掉了滚动的那一截，换回由 transform 挪
    if ((d !== dry || o !== was) && f !== sunk && !lk.phone) lv.v += f - sunk;
    if (lk.phone || (d && dry)) lv.jump(v); else if (lv.to !== v || lv.v !== v) lv.set(v);
    dry = d; was = o; sunk = f;
  }); });
  $effect(() => { const on = y !== null && Math.abs(lv.v - to) < 2; untrack(() => { if (calm !== on) calm = on; }); });
</script>
<div class="lk-sky" class:line style:height="calc({lv.v}px + var(--lk-top))" style:transform="translateY({drive === null ? -off : 0}px)"></div>
