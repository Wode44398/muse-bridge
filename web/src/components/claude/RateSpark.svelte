<script>
  // 工作流吞吐的迷你曲线（数据 = task.rate.series 接上现值，见 lib/tokRate.js sparkValues）。
  // 线 + 渐隐面，墨色跟随所在行的字色（currentColor），不引入彩色；在跑时末端一颗点、外圈慢慢呼吸。
  // 纵轴按这条曲线自己的峰值归一（看的是形状：并行起量、收尾回落），绝对值写在旁边的读数里。
  let { values = [], live = false, w = 40, h = 12, title = undefined } = $props();
  const uid = $props.id();
  const gid = 'rsg-' + uid;

  const pts = $derived.by(() => {
    const v = Array.isArray(values) ? values : [];
    if (v.length < 2) return [];
    const max = Math.max(1, ...v);
    const n = v.length;
    const top = 1.5, bot = h - 0.75;
    return v.map((y, i) => [(i / (n - 1)) * (w - (live ? 2 : 0.5)) + 0.25, bot - (Math.max(0, y) / max) * (bot - top)]);
  });
  // Catmull-Rom → 三次贝塞尔（张力 0.5），控制点夹在画布内，避免过冲到负值之下
  const line = $derived.by(() => {
    const p = pts;
    if (p.length < 2) return '';
    const cl = (y) => Math.min(h - 0.5, Math.max(0.5, y));
    let d = `M${p[0][0].toFixed(2)},${p[0][1].toFixed(2)}`;
    for (let i = 0; i < p.length - 1; i++) {
      const p0 = p[i - 1] || p[i], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2] || p2;
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = cl(p1[1] + (p2[1] - p0[1]) / 6);
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = cl(p2[1] - (p3[1] - p1[1]) / 6);
      d += `C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
    }
    return d;
  });
  const area = $derived(line ? `${line}L${pts[pts.length - 1][0].toFixed(2)},${h}L${pts[0][0].toFixed(2)},${h}Z` : '');
  const end = $derived(pts.length ? pts[pts.length - 1] : null);
</script>

{#if line}
  <svg class="rsp" class:live viewBox="0 0 {w} {h}" width={w} height={h} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : 'true'}>
    {#if title}<title>{title}</title>{/if}
    <defs>
      <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="currentColor" stop-opacity=".16" />
        <stop offset="1" stop-color="currentColor" stop-opacity="0" />
      </linearGradient>
    </defs>
    <path class="a" d={area} fill="url(#{gid})" />
    <path class="l" d={line} />
    {#if live && end}
      <circle class="halo" cx={end[0]} cy={end[1]} r="2.6" />
      <circle class="dot" cx={end[0]} cy={end[1]} r="1.35" />
    {/if}
  </svg>
{/if}

<style>
  .rsp { display: inline-block; flex: none; overflow: visible; vertical-align: -1px; }
  .l { fill: none; stroke: currentColor; stroke-width: 1.1; stroke-linecap: round; stroke-linejoin: round; opacity: .72; vector-effect: non-scaling-stroke; }
  .dot { fill: currentColor; }
  .halo { fill: currentColor; opacity: 0; transform-box: fill-box; transform-origin: center; animation: rsp-breathe 2.4s var(--ea-std, ease-in-out) infinite; }
  @keyframes rsp-breathe { 0% { opacity: .28; transform: scale(.5); } 70%, 100% { opacity: 0; transform: scale(1.35); } }
  @media (prefers-reduced-motion: reduce) { .halo { animation: none; } }
</style>
