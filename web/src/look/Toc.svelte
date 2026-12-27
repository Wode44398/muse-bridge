<script>
  // 本页目录：长页右侧一列，当前项旁边一道短线，线滑过去
  import { untrack } from 'svelte';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import { MENU, Spring } from './motion.svelte.js';
  /** items：[{ id, label }] */
  let { items, value, onpick } = $props();
  const i0 = $derived(Math.max(0, items.findIndex((x) => x.id === value))), y = new Spring(untrack(() => i0), { ...MENU, eps: .02 });
  $effect(() => { const i = i0; untrack(() => y.set(i)); });
</script>
<nav class="lk-ixl" aria-label={t('本页目录')}><i class="lk-ixm" style:transform="translateY({y.v * 28}px)"></i>{#each items as x (x.id)}<button type="button" class:on={x.id === value} aria-current={x.id === value ? 'location' : null} use:fadeOverflow onclick={() => onpick?.(x.id)}>{x.label}</button>{/each}</nav>
