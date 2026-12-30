<script>
  // 来源记号：官方是实心，Bridge 是斜纹，自定义是空心，CLAUDE.md 与记忆是点。长度图、缩略条、全文和各节标题都用这四种，不靠颜色
  let { src, size = 11 } = $props();
</script>
<i class="mk {src}" style:width="{size}px" style:height="{size}px" aria-hidden="true"></i>
<style>
  .mk { display: inline-block; flex: none; border-radius: 2.5px; color: var(--lk-ink); }
  .official { background: currentColor; }
  .bridge { background: repeating-linear-gradient(135deg, currentColor 0 1.3px, transparent 1.3px 3.1px); box-shadow: inset 0 0 0 1px currentColor; }
  .local { background: radial-gradient(circle, currentColor 0 .8px, transparent 1.15px) 50% 50% / 3.4px 3.4px; box-shadow: inset 0 0 0 1px currentColor; }
  .custom { box-shadow: inset 0 0 0 1.3px currentColor; }
</style>
