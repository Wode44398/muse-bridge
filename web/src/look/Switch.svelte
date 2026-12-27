<script>
  // 开关。空心＝已提交、还没确认；实心＝已确认；琥珀虚线＝结果不明。放在行里时点按由整行负责，给了 onchange 就自己是一颗按钮
  import { outcome } from './states.js';
  let { on = false, state: st = '', label = '', disabled = false, onchange = undefined } = $props();
  const w = $derived(outcome(st));
</script>
{#snippet body()}<span class="lk-sw" class:on class:pend={w?.hollow} class:unsure={w?.dashed}><i></i></span>{/snippet}
{#if onchange}<button type="button" class="lk-hsw" role="switch" aria-checked={on} aria-label={label} {disabled} onclick={() => onchange(!on)}>{@render body()}</button>{:else}{@render body()}{/if}
