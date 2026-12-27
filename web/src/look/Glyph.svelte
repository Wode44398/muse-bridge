<script>
  // 名单与图例里的小拱。chip＝图例，只画拱；名单里带倒影，u 不知道就不给（和 0 画得不一样）。水面在图形正中，和行的中线重合
  import Arch from './Arch.svelte';
  import { STATE } from './states.js';
  import { HOT } from './geom.js';
  let { st = 'running', u = null, s = 34, chip = false, stale = false } = $props();
  const R = $derived(chip ? 9 : 13.5), T = $derived(chip ? 3 : 4), W = $derived(chip ? 22 : 34), h = $derived(chip ? 12 : 30), y = $derived(chip ? 10.5 : 15);
  const S = $derived(STATE[st] ?? {}), run = $derived(!!S.solid && !stale), use = $derived(run ? u : null);
</script>
{#if st === 'rest'}<svg class="lk-gl" width={s} height={(s * h) / W} viewBox="0 0 {W} {h}" aria-hidden="true"><Arch cx={W / 2} {y} R={10.4} rise={5.2} T={2.4} n={7} part={3 / 7} line={.9} lw={.8} gap={.8} /><path d="M0 {y}H{W}" class="lk-wl" stroke-width=".9" opacity=".75" /></svg>
{:else}<svg class="lk-gl" width={s} height={(s * h) / W} viewBox="0 0 {W} {h}" aria-hidden="true">
  <Arch cx={W / 2} {y} {R} {T} n={chip ? 3 : 5} solid={run ? 1 : 0} line={S.pale ? .38 : .9} dash={S.dash ? 1.8 : 0} laid={S.laid && !stale ? .5 : null} seams={!S.lost} gap={.9} lw={chip ? .95 : .9}
    tone={S.key ?? ''} keyA={S.key ? 1 : 0} lift={S.lift ?? 0} up={chip ? 1.5 : 2.4} u={use ?? 0} keep={use === null || use === undefined ? 0 : 1} hot={use >= HOT} marks={5} full={.26} />
  <path d="M0 {y}H{W}" class="lk-wl" class:nul={S.lost} stroke-width=".9" opacity={S.pale ? .35 : .75} />
</svg>{/if}
