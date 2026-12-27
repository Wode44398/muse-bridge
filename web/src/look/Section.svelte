<script>
  // 一节：标题、右边的个数或状态、动作。fold 的平时收着（高级），永远在各节之后
  import Fold from './Fold.svelte';
  import Key from './Key.svelte';
  import Row from './Row.svelte';
  /** desc：标题下面的一段话，只用于安全、费用、没配好时怎么配 */
  let { id = '', title = '', note = '', desc = '', tone = '', act = null, fold = false, open = $bindable(false), children } = $props();
</script>
{#snippet hint()}{#if desc}<p class="lk-hint">{desc}</p>{/if}{/snippet}
<section class="lk-sec" data-sec={id || null}>{#if fold}<Row label={title} value={note} chev="open" expanded={open} onclick={() => (open = !open)} /><Fold {open}>{@render hint()}{@render children?.()}</Fold>
  {:else}{#if title || act}<h2 class="lk-h2">{title}{#if note || tone}<span class="lk-hx">{#if tone}<Key k={tone} />{/if}{note}</span>{/if}{@render act?.()}</h2>{/if}{@render hint()}{@render children?.()}{/if}</section>
