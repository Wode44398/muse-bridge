<script lang="ts">
  // 型号菜单里的速度档：一行「速度」右边只有图形的胶囊分段（空心闪电 / 闪电 / 双闪电；只有 Fast 的型号两段）。
  // 照搬样稿 bridge前端设计/speed-tier-demo 的 src/dim/SpeedSeg.svelte（12-12 维护者定稿：只画图形、不写字，档名只进 aria-label / title）。
  // dimensio 的皮：整圆角胶囊、淡墨轨道、白色圆钮式滑块（暗色是半透明白）。
  // 动效：滑块位置、拉伸、按下微缩、图形浓淡，一个 rAF 里同一根弹簧推（固定步长）；途中再点从当下接着走。逐帧写的属性上不挂 CSS 过渡。
  import { onDestroy } from "svelte";
  import { reducedMotion } from "../../lib/motion.ts";
  import { haptic } from "../../lib/touch.ts";
  // @ts-ignore —— bridge 的共用库（JS、没有类型声明）：四个分页同一套档名与图形
  import { TIER_NAME, speedSvg } from "../../../../../web/src/lib/speedTier.js";
  import type { SpeedTier } from "../../lib/state.svelte.ts";

  let { tiers, value, onpick }: { tiers: SpeedTier[]; value: SpeedTier; onpick: (tier: SpeedTier) => void } = $props();

  const NAME = TIER_NAME as Record<SpeedTier, string>;
  const svgOf = speedSvg as (tier: SpeedTier) => string;

  const K = 560, C = 2 * 0.8 * Math.sqrt(560), STEP = 1 / 240;
  let root = $state<HTMLDivElement | null>(null), thumb = $state<HTMLSpanElement | null>(null);
  const cells: (HTMLButtonElement | null)[] = [];
  let segW = 0;
  const S = { x: NaN, v: 0, target: 0, press: 1, pressV: 0, pressTo: 1, raf: 0, last: -1 };
  const idx = $derived(Math.max(0, tiers.indexOf(value)));

  function measure() {
    if (!root) return;
    segW = (root.clientWidth - 4) / tiers.length;
    if (thumb) thumb.style.width = segW + "px";
  }
  function paint() {
    if (!thumb) return;
    const sx = 1 + Math.min(0.09, Math.abs(S.v) / 7000);
    thumb.style.transform = `translate3d(${S.x.toFixed(2)}px,0,0) scale(${(sx * S.press).toFixed(4)},${S.press.toFixed(4)})`;
    for (let j = 0; j < cells.length; j++) cells[j]?.style.setProperty("--on", Math.max(0, Math.min(1, 1 - Math.abs(S.x - j * segW) / segW)).toFixed(3));
  }
  function frame(t: number) {
    S.raf = 0;
    const dt = S.last < 0 ? 1 / 60 : Math.min(0.064, (t - S.last) / 1000);
    S.last = t;
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      S.v += (-K * (S.x - S.target) - C * S.v) * h;
      S.x += S.v * h;
      S.pressV += (-900 * (S.press - S.pressTo) - 42 * S.pressV) * h;
      S.press += S.pressV * h;
    }
    const still = Math.abs(S.x - S.target) < 0.05 && Math.abs(S.v) < 2 && Math.abs(S.press - S.pressTo) < 1e-4 && Math.abs(S.pressV) < 1e-3;
    if (still) {
      S.x = S.target;
      S.v = 0;
      S.press = S.pressTo;
      S.pressV = 0;
      S.last = -1;
      paint();
      return;
    }
    paint();
    S.raf = requestAnimationFrame(frame);
  }
  const kick = () => {
    if (!S.raf) {
      S.last = -1;
      S.raf = requestAnimationFrame(frame);
    }
  };

  // 档数变了（换到只有 Fast 的型号）：格子宽一起变，滑块直接摆到新位置——不从旧格子的位置滑过来（那一帧会落在轨道外，再被拉回）
  let lastN = 0;
  $effect(() => {
    const i = idx, n = tiers.length;
    if (!root) return;
    measure();
    S.target = i * segW;
    const snap = n !== lastN;
    lastN = n;
    if (snap || Number.isNaN(S.x) || reducedMotion()) {
      S.x = S.target;
      S.v = 0;
      paint();
      return;
    }
    kick();
  });
  $effect(() => {
    if (!root) return;
    const ro = new ResizeObserver(() => {
      measure();
      S.target = idx * segW;
      S.x = S.target;
      S.v = 0;
      paint();
    });
    ro.observe(root);
    return () => ro.disconnect();
  });
  onDestroy(() => {
    if (S.raf) cancelAnimationFrame(S.raf);
  });

  const down = (i: number) => {
    if (i === idx && !reducedMotion()) {
      S.pressTo = 0.94;
      kick();
    }
  };
  const up = () => {
    if (S.pressTo !== 1) {
      S.pressTo = 1;
      kick();
    }
  };
  function pick(i: number) {
    up();
    if (tiers[i] !== value) {
      haptic("light");
      onpick(tiers[i]);
    }
  }
</script>

<div class="sp" role="radiogroup" aria-label="Speed" bind:this={root}>
  <span class="th" bind:this={thumb} aria-hidden="true"></span>
  {#each tiers as t, i (t)}
    <button
      type="button"
      class="seg"
      role="radio"
      data-tier={t}
      aria-checked={t === value}
      aria-label={NAME[t]}
      title={NAME[t]}
      bind:this={cells[i]}
      onpointerdown={() => down(i)}
      onpointerup={up}
      onpointerleave={up}
      onpointercancel={up}
      onclick={() => pick(i)}
    >
      {@html svgOf(t)}
    </button>
  {/each}
</div>

<style>
  .sp {
    position: relative;
    flex: none;
    display: flex;
    padding: 2px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--text) 7%, transparent);
    touch-action: manipulation;
  }
  .th {
    position: absolute;
    left: 2px;
    top: 2px;
    bottom: 2px;
    border-radius: 999px;
    will-change: transform;
    pointer-events: none;
    /* 样稿是纯白圆钮 + 墨色细影；这里换成主题令牌（浮起面 + 按字色调透明度），深浅两套都对 */
    background: var(--surface);
    box-shadow:
      0 1px 3px color-mix(in srgb, var(--text) 14%, transparent),
      0 0 0 0.5px color-mix(in srgb, var(--text) 6%, transparent);
  }
  :global(.hxroot[data-mode="dark"]) .th {
    background: color-mix(in srgb, var(--text) 16%, transparent);
    box-shadow: 0 1px 3px color-mix(in srgb, var(--bg) 70%, transparent);
  }
  .seg {
    position: relative;
    width: 38px;
    height: 26px;
    display: grid;
    place-items: center;
    border-radius: 999px;
    --on: 0;
    color: color-mix(in srgb, var(--text) calc(var(--on) * 100%), var(--text3));
  }
  .seg :global(svg) {
    width: 15px;
    height: 15px;
  }
  .seg:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--text3);
  }
  @media (pointer: coarse) {
    .seg {
      width: 46px;
      height: 32px;
    }
    .seg :global(svg) {
      width: 17px;
      height: 17px;
    }
  }
</style>
