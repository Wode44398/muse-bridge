<script>
  // Codex 选择器顶行右端的速度胶囊（12-12 定稿，样稿 bridge前端设计/未实装/speed-tier-demo/src/codex）：只有图形。
  //   一条胶囊两段：闪电（Fast）｜双闪电（Ultrafast）；都不亮 = Standard；点亮着的那段 = 回到 Standard。
  //   型号没有 Ultrafast 时那段折到 0 宽（换型号时胶囊连续变形，不整段消失）；档名只进 aria-label / title。
  // 动效：整条胶囊一根临界阻尼弹簧，起点、终点两套尺寸（两段宽、高亮位置 / 宽度 / 浓淡）按同一进度插值，
  //   总宽单调变化，强度字只朝一个方向让位；改的是布局，所以整块在主线程一个 rAF 里推；途中再点从当下尺寸起步。
  import { onDestroy } from 'svelte';
  import { reduced } from '../../lib/codex/motion.js';
  import { TIER_NAME, speedSvg } from '../../lib/speedTier.js';

  // tiers：这个型号能选的档（tiersOf 的结果）；value：生效的档；onpick(档)：点了哪格（点亮着的那格给 'standard'）
  let { tiers, value, onpick } = $props();
  const segs = ['fast', 'ultrafast'];
  const avail = (t) => tiers.includes(t);
  const SEG = 30;

  let root = $state(null), hl = $state(null);
  const btns = [], ics = [];
  const blank = () => ({ seg: [0, 0], hx: 0, hw: 0, ho: 0 });
  let from = blank(), to = blank(), cur = blank();
  let u = 1, uv = 0, raf = 0, last = -1, lastIdx = 0, inited = false;
  const K = 380, C = 2 * Math.sqrt(K), STEP = 1 / 240;

  function target() {
    const ai = segs.indexOf(value);
    if (ai >= 0) lastIdx = ai;
    const t = blank();
    for (let i = 0; i < 2; i++) t.seg[i] = avail(segs[i]) ? SEG : 0;
    const hi = ai >= 0 ? ai : lastIdx;
    t.hx = hi ? t.seg[0] : 0;
    t.hw = t.seg[hi];
    t.ho = ai >= 0 ? 1 : 0;
    return t;
  }
  const lerp = (a, b, k) => a + (b - a) * k;
  const mix = (k) => ({ seg: [0, 1].map((i) => lerp(from.seg[i], to.seg[i], k)), hx: lerp(from.hx, to.hx, k), hw: lerp(from.hw, to.hw, k), ho: lerp(from.ho, to.ho, k) });
  function paint(s) {
    cur = s;
    for (let i = 0; i < 2; i++) {
      const b = btns[i];
      if (!b) continue;
      b.style.width = s.seg[i].toFixed(2) + 'px';
      if (ics[i]) ics[i].style.opacity = Math.max(0, Math.min(1, (s.seg[i] / SEG - 0.4) / 0.6)).toFixed(3);
      const l = i ? s.seg[0] : 0, r = l + s.seg[i];
      const cover = s.seg[i] > 0.5 ? Math.max(0, Math.min(r, s.hx + s.hw) - Math.max(l, s.hx)) / s.seg[i] : 0;
      b.style.setProperty('--on', (cover * Math.max(0, Math.min(1, s.ho))).toFixed(3));
    }
    if (hl) {
      const o = Math.max(0, Math.min(1, s.ho)), shrink = (1 - o) * 6;
      hl.style.transform = `translate3d(${(s.hx + shrink / 2).toFixed(2)}px,0,0)`;
      hl.style.width = Math.max(0, s.hw - shrink).toFixed(2) + 'px';
      hl.style.opacity = o.toFixed(3);
    }
  }
  function frame(now) {
    raf = 0;
    const dt = last < 0 ? 1 / 60 : Math.min(0.064, (now - last) / 1000);
    last = now;
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      uv += (-K * (u - 1) - C * uv) * h;
      u += uv * h;
    }
    if (Math.abs(1 - u) < 0.001 && Math.abs(uv) < 0.01) { u = 1; uv = 0; last = -1; paint(to); return; }
    paint(mix(u));
    raf = requestAnimationFrame(frame);
  }
  $effect(() => {
    void value; void tiers.length;
    if (!root) return;
    const t = target();
    if (!inited || reduced()) { inited = true; from = to = t; u = 1; uv = 0; paint(t); return; }
    from = cur; to = t; u = 0; uv = 0;
    if (!raf) { last = -1; raf = requestAnimationFrame(frame); }
  });
  onDestroy(() => { if (raf) cancelAnimationFrame(raf); });
</script>

<div class="sp" bind:this={root} role="group" aria-label="Speed">
  <span class="hl" bind:this={hl} aria-hidden="true"></span>
  {#each segs as t, i (t)}
    <button type="button" class="seg" data-tier={t} aria-pressed={value === t} aria-label={TIER_NAME[t]} title={TIER_NAME[t]} bind:this={btns[i]}
      onclick={() => onpick(value === t ? 'standard' : t)} tabindex={avail(t) ? 0 : -1} aria-hidden={avail(t) ? undefined : 'true'}>
      <span class="ic" bind:this={ics[i]}>{@html speedSvg(t)}</span>
    </button>
  {/each}
</div>

<style>
  /* 尺寸与颜色照原来那颗「⚡ Fast」胶囊：高 26、圆角 13、灰底 --fill2；亮起来 = --btn 黑底白图形 */
  .sp { position: relative; flex: none; display: inline-flex; align-items: center; height: 26px; border-radius: 13px; background: var(--fill2); }
  .hl { position: absolute; left: 0; top: 0; bottom: 0; width: 0; border-radius: 13px; background: var(--btn); opacity: 0; pointer-events: none; will-change: transform; }
  .seg { position: relative; flex: none; width: 30px; height: 26px; display: grid; place-items: center; overflow: hidden; border-radius: 13px;
    --on: 0; color: color-mix(in srgb, var(--btn-fg) calc(var(--on) * 100%), var(--fg2)); }
  .ic { display: grid; width: 14px; height: 14px; }
  .ic :global(svg) { width: 14px; height: 14px; }
  @media (hover: hover) { .seg[aria-pressed="false"]:hover { color: var(--fg); } }
</style>
