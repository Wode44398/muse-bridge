<script>
  // 浮起的一排放在哪：tl 左上、tr 右上、dock 手机底部、save 保存条
  let { at = 'tl', children, ...rest } = $props();
</script>
<div class="lk-float {at}" {...rest}>{@render children?.()}</div>
