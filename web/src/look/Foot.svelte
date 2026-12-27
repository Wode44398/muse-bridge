<script>
  // 表单的最后一行：左边是哪里不合格，右边是动作。手机上原因在按钮上面一行，按钮等宽
  let { why = '', children } = $props();
</script>
<div class="lk-fa">{#if why}<span class="lk-why" role="alert">{why}</span>{/if}{@render children?.()}</div>
