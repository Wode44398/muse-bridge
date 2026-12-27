<script>
  // 尺寸线：粗的一段是已用，隔 2px 接细线到头。凡是一个数占另一个数的几成、又不值得画拱的，都用它，没有别的进度条。表里带百分数和一行小字的用 MeterCell
  let { p = 0, hot = false, on = false, move = false, label = '' } = $props();   // on 粗一档；move 数变时带过渡（没有外面的弹簧推它时才开）
</script>
<span class="lk-rg" class:hot class:on class:move role={label ? 'img' : null} aria-label={label || null}><i style:width="{Math.min(1, Math.max(0, p || 0)) * 100}%"></i></span>
