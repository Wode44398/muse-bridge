<script>
  // 全文右缘的缩略条：每一段按它在纸上真实的高度排，花纹是来源，框是眼前这一屏。点一下跳过去，按住可以拖
  import { clamp } from '../../ui.js';
  let { of, items, total, view, top, onjump, ondrag } = $props();
  const uid = $props.id(), WD = 9;
  let H = $state(0), box = $state(), held = false, slid = false, y0 = 0;
  const k = $derived(H / Math.max(1, total, view)), can = $derived(total > view + 4), y = (e) => (e.clientY - box.getBoundingClientRect().top) / Math.max(.0001, k);
  const hand = {
    onpointerdown(e) { if (!can) return; held = true; slid = false; y0 = e.clientY; box.setPointerCapture(e.pointerId); },
    onpointermove(e) { if (!held) return; if (Math.abs(e.clientY - y0) > 4) slid = true; if (slid) ondrag(y(e) - view / 2); },
    onpointerup(e) { if (held && !slid) onjump(y(e)); held = false; }, onpointercancel() { held = false; },
  };
</script>
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="m" bind:clientHeight={H} bind:this={box} {...hand}>
  {#if H}<svg width={WD + 8} height={H} aria-hidden="true">
    <defs><pattern id="{uid}h" width="3.6" height="3.6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.4" height="3.6" fill="var(--lk-ink)" /></pattern><pattern id="{uid}d" width="3" height="3" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r=".8" fill="var(--lk-ink)" /></pattern></defs>
    {#each items as s (s.id)}{@const h = Math.max(1, s.h * k - 1)}{#if s.src === 'custom' && h > 2.6}<rect x="4.6" y={s.y * k + .6} width={WD - 1.2} height={h - 1.2} rx="1.2" fill="var(--g)" stroke="var(--lk-ink)" stroke-width="1.2" />
      {:else}<rect x="4" y={s.y * k} width={WD} height={h} rx="1.2" fill={s.src === 'bridge' ? `url(#${uid}h)` : s.src === 'local' ? `url(#${uid}d)` : 'var(--lk-ink)'} />{/if}{/each}
    {#key of}{#if can}<rect x=".75" y={clamp(top / (total - view)) * (H - view * k) + .75} width={WD + 6.5} height={Math.max(12, view * k - 1.5)} rx="4" fill="var(--lk-press)" stroke="var(--lk-ink)" stroke-width="1.5" />{/if}{/key}
  </svg>{/if}
</div>
<style>
  .m { position: absolute; right: 12px; top: 16px; bottom: 16px; width: 17px; cursor: pointer; touch-action: none; }
  .m::before { content: ''; position: absolute; inset: 0 -10px; }
  svg { position: relative; display: block; pointer-events: none; }
</style>
