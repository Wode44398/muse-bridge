<script>
  // 通断条：一格一道，最右是此刻。好的是一整道；断过的只剩短短一截，红是断开、异常，琥珀是无响应。没有记录的那一格（none）只留底下一个淡点。线路的近 24 小时、崩溃的近 30 天都用它
  let { n = 48, bad = {}, label = '' } = $props();
  const at = (i) => i * 4 + 2, of = (k, y = 8) => Object.keys(bad).filter((i) => bad[i] === k).map((i) => `M${at(+i)} ${y}V11`).join('');
</script>
<svg class="lk-strip" viewBox="0 0 {n * 4} 12" preserveAspectRatio="none" role="img" aria-label={label}>
  <title>{label}</title>
  <path d={Array.from({ length: n }, (_, i) => (bad[i] ? '' : `M${at(i)} 1V11`)).join('')} class="up" vector-effect="non-scaling-stroke" />
  <path d={of('none', 10)} class="no" vector-effect="non-scaling-stroke" />
  <path d={of('err')} class="dn" vector-effect="non-scaling-stroke" /><path d={of('warn')} class="wn" vector-effect="non-scaling-stroke" />
</svg>
