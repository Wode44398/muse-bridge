<script>
  // 一页：岸与水、能滚的内容、页头。内容离开顶部以后，在浮起的控件底下化开；底部有浮起控件的给 docked，最下面同样化开。
  // 页内的先后固定：页名与状态 → 图 → 待处理 → 各节 → 折起的「高级」 → 危险操作
  import Head from './Head.svelte';
  import Shore from './Shore.svelte';
  import { providePage, useLook } from './context.svelte.js';
  import { clamp } from './motion.svelte.js';
  /**
   * y 水面线多高（没有图的页给 null）；fit 有图的页内容最宽多少，页边由它算（设置里 800，独立成站 1060）；pad 自己定页边；hd 页头离顶多少；
   * width 右栏多宽、scrolled 滚了多远、scroller 滚动的那个元素，都可绑定；shore=false 岸由外面画（切页时要连着升降）；aside 右边让出多宽，摆页面自己的另一栏
   * 里面的图从上下文取 W、pad、Y，不用再传；children 也拿得到同一份：{#snippet children(p)}
   */
  let { title = '', subs = [], mark = '', onback = null, back = '', trail = null, head = null, y = null, fit = 0, pad = null, hd = null, docked = false, aside = 0, shore = true, class: cls = '', width = $bindable(0), scrolled = $bindable(0), scroller = $bindable(null), onscroll = undefined, children } = $props();
  // 量到宽度才放正文（同一帧里补上）：图一出来就是对的大小，不会先按别的宽度画一遍再挪。藏起来的页宽是 0，不算数
  const lk = useLook(); let tall = $state(0), wide = $state(typeof window === 'undefined' ? 1000 : 0);
  const side = $derived(pad ?? (lk.phone ? 20 : fit ? Math.max(40, (wide - fit) / 2) : 40)), slim = $derived(!lk.phone && wide > 0 && wide < 700), tight = $derived(lk.phone || (wide > 0 && wide < 520));
  const pg = { get W() { return wide; }, get pad() { return side; }, get Y() { return y ?? undefined; }, get hd() { return hd ?? undefined; }, get aside() { return aside; }, get slim() { return slim; }, get tight() { return tight; } }; providePage(pg);
</script>
<div class="lk-page" class:bare={!shore} class:slim={wide > 0 && wide < 700} class:tight style:right={aside ? aside + 'px' : null} bind:clientHeight={tall} bind:clientWidth={null, (v) => { if (v) width = wide = v; }}>
  {#if shore}<Shore {y} {tall} top={scrolled} />{/if}
  <div class="lk-scroll {cls}" class:docked bind:this={scroller} style:--lk-m={clamp(scrolled / 40)} style:--lk-pad={pad === null && !fit ? null : side + 'px'} style:--lk-hd={hd === null ? null : hd + 'px'} onscroll={(e) => { scrolled = e.currentTarget.scrollTop; onscroll?.(e); }}>
    <div class="lk-in">{#if head}{@render head()}{:else if title}<Head {title} {subs} {mark} {onback} {back} {trail} />{/if}{#if wide}{@render children?.(pg)}{/if}</div>
  </div>
</div>
