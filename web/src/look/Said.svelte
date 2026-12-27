<script>
  // 写操作的结果，给不是一行一行的条目用（两列的卡片、自己画的列表）：一句话加重试或重新读取，占说明那一行的位置。行里的由 Row 自己写。
  // 正在保存的不出字，开关已经是空心的；过了 30 秒还没有结果才写「仍在处理」
  import Act from './Act.svelte';
  import { outcome } from './states.js';
  let { state: st = '', error = '', onretry = null, onrecheck = null, children = null } = $props();
  const w = $derived(outcome(st, error)), said = $derived(w && !w.delay ? w : null), go = $derived(said?.act === 'retry' ? onretry : said?.act === 'recheck' ? onrecheck : null);
</script>

{#if said}<span class="lk-said" class:warn={said.tone === 'warn'} class:err={said.tone === 'err'}><span role={said.tone === 'err' ? 'alert' : 'status'}>{said.text}</span>{#if go}<Act onclick={(e) => { e.stopPropagation(); go(); }}>{said.actText}</Act>{/if}</span>{:else}{@render children?.()}{/if}
