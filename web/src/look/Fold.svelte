<script>
  // 折起来的一块：高度由网格行撑开，收着时里面点不到也读不到
  let { open = false, children } = $props();
</script>
<div class="lk-fold" class:open inert={!open}><div>{@render children?.()}</div></div>
