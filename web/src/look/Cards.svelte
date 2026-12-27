<script>
  // 带图的选择（外观、壁纸）：缩略图横着排，选中的底下一道线，线沿着这一排滑过去
  import { untrack } from 'svelte';
  import { SPRING, Spring, reduced } from './motion.svelte.js';
  import { usePage } from './context.svelte.js';
  import { norm, radios, stop } from './options.js';
  import { outcome } from './states.js';
  /**
   * width / tall：一张缩略图多大；after 排在最后的一格（上传）；names=false 名字不写在图下面（写在这一排的上面）
   * 选项的 art 是图片地址，也可以是组件（会动的预览）；没有图片的给 css（CSS 背景）；over(选项) 叠在那一张上面的小按钮
   */
  let { options, value, label = '', width: w0 = 132, tall: h0 = 84, names = true, state: st = '', disabled = false, onchange, after = null, over = null } = $props();
  // 缩略图是组件的（几种动画）缩一点也看得清：差一点就排得下时一起收窄，不让最后一张露半截
  const L = $derived(norm(options)), pg = usePage(), room = $derived((pg.W - (pg.pad ?? 20) * 2 + 12) / L.length - 12), width = $derived(pg.W && room < w0 && room >= 88 && L.every((o) => o.art && typeof o.art !== 'string') ? Math.floor(room) : w0), tall = $derived(Math.round((h0 * width) / w0)), i0 = $derived(L.findIndex((o) => o.value === value)), x = new Spring(untrack(() => Math.max(0, i0)), SPRING.crisp), w = $derived(outcome(st));
  $effect(() => { const i = i0; untrack(() => { if (i >= 0) x.set(i); }); });
  // 选中的那张不在眼前就滚到它：一进来直接到位，之后（刚上传的、清单晚到的）滑过去
  let box = $state(), seen = false;
  $effect(() => {
    if (!box || i0 < 0) return;
    const e = box.querySelector('[aria-checked="true"]'); if (!e) return;
    const b = box.getBoundingClientRect(), r = e.getBoundingClientRect(), p = parseFloat(getComputedStyle(box).paddingLeft), d = Math.max(0, r.right - b.right + p) || Math.min(0, r.left - b.left - p);   // 和上下的行对齐，不压到页边里
    if (d) box.scrollBy({ left: d, behavior: seen && !reduced() ? 'smooth' : 'instant' });
    seen = true;
  });
</script>
<div class="lk-cds" class:bare={!names} role="radiogroup" aria-label={label} use:radios bind:this={box}><div style:--w="{width}px" style:--h="{tall}px">
  {#each L as o, i (o.value)}<span class="lk-cdx"><button type="button" role="radio" aria-checked={o.value === value} aria-label={o.label} title={names ? null : o.label} tabindex={stop(L, value, i)} disabled={disabled || !!o.off} onclick={() => o.value !== value && onchange?.(o.value)}>{#if typeof o.art === 'string' && o.art}<img src={o.art} alt="" draggable="false" />{:else if o.art}<span class="lk-cdn art"><o.art /></span>{:else}<span class="lk-cdn" style:background={o.css || null}></span>{/if}{#if names}<b class:on={o.value === value}>{o.label}</b>{/if}</button>{@render over?.(o)}</span>{/each}
  {@render after?.()}
  {#if i0 >= 0}<i class="lk-cdu" class:pend={w?.hollow} style:transform="translateX(calc({x.v} * (var(--w) + var(--gap))))"></i>{/if}
</div></div>
