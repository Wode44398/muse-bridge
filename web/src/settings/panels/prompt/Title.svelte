<script>
  // 一节的标题：前面是来源记号，和长度图、全文同一套花纹
  import Src from './Src.svelte';
  let { src, text, children } = $props();
</script>
<h2 class="lk-h2 hh"><span class="ht"><Src {src} size={12} />{text}</span>{@render children?.()}</h2>
<style>
  .hh { justify-content: space-between; } .ht { display: inline-flex; align-items: center; gap: 9px; } .hh > .ht:first-child { margin-left: 0; }
</style>
