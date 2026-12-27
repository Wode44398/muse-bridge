<script>
  // 触屏上的选择：推入一页，只有这一组选项（页由外壳推，这里是页里的内容）。对勾是同一枚，沿着这一列滑到新选的那一行；选完留在原地，等人自己返回。always：点的是已经选着的那一项也报一声（选好就收的弹层用）
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.js';
  import Act from './Act.svelte';
  import Ic from './Ic.svelte';
  import { useLook } from './context.svelte.js';
  import { SPRING, Spring } from './motion.svelte.js';
  import { norm, radios, stop } from './options.js';
  import { outcome } from './states.js';
  let { options, value, label = '', state: st = '', disabled = false, always = false, onchange, onreset = null } = $props();
  const lk = useLook(), L = $derived(norm(options)), h = $derived(L.some((o) => o.desc || o.off) ? (lk.phone ? 66 : 60) : 52), i0 = $derived(L.findIndex((o) => o.value === value)), y = new Spring(untrack(() => Math.max(0, i0)), SPRING.crisp), w = $derived(outcome(st));
  $effect(() => { const i = i0; untrack(() => { if (i >= 0) y.set(i); }); });
</script>
<div class="lk-pkl" role="radiogroup" aria-label={label} use:radios>
  {#each L as o, i (o.value)}<button type="button" class="lk-it" role="radio" aria-checked={o.value === value} tabindex={stop(L, value, i)} disabled={disabled || !!o.off} style:height="{h}px" onclick={() => (always || o.value !== value) && onchange?.(o.value)}><span class="lk-lb"><span class="lk-lt">{o.label}</span>{#if o.off || o.desc}<span class="lk-sb">{o.off || o.desc}</span>{/if}</span></button>{/each}
  {#if i0 >= 0}<span class="lk-pkc" class:pend={w?.hollow} style:height="{h}px" style:transform="translateY({y.v * h}px)"><Ic n="check" s={19} w={1.9} /></span>{/if}</div>
{#if onreset}<div class="lk-rstp"><Act onclick={onreset}>{t('恢复默认')}</Act></div>{/if}
