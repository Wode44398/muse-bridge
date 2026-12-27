<script>
  // 返回。手机上页名滚走以后，它向右长开，写上这一页的名字；滚回去再收成一枚圆钮
  import { untrack } from 'svelte';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  import { PULL, SHAPE, Spring, clamp } from './motion.svelte.js';
  let { label = '', title = '', show = false, onclick } = $props();
  let w = $state(0), el = $state();
  /** 推近、推入一页之后把焦点放过来 */
  export const focus = () => el?.focus({ preventScroll: true });
  const o = new Spring(0, SHAPE);
  $effect(() => { const v = show && title ? 1 : 0; untrack(() => { if (o.to !== v) o.set(v, { o: v ? SHAPE : PULL }); }); });
</script>
<button type="button" bind:this={el} class="lk-fbtn lk-bkb" aria-label={label || t('返回')} style:width="calc(var(--lk-float) + {((w + 16) * clamp(o.v)).toFixed(2)}px)" {onclick}><Ic n="back" s={20} w={1.8} />{#if title}<span class="lk-bkt" bind:offsetWidth={w} style:opacity={clamp(o.v * 1.6 - .6)} aria-hidden="true"><b use:fadeOverflow>{title}</b></span>{/if}</button>
