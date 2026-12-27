<script>
  // 某一行下面的确认（hubConfirm 的 at 写同一个名字）。只在新设置外壳的浮层里画，旧外壳里什么都不出
  import { untrack } from 'svelte';
  import Ask from '../../look/Ask.svelte';
  import { hubUi } from '../../lib/modelHub.svelte.js';
  import { askAt, askSlot, closeHubAsk } from './confirm.svelte.js';
  let { at } = $props();
  const look = untrack(() => hubUi.look);
  if (look) $effect(() => askSlot(at));
</script>

{#if look}<Ask ask={askAt(at)} onclose={closeHubAsk} />{/if}
