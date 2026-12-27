<script>
  // 实景预览：设置整个淡掉，底下的主页就是预览。能动的只有三样：看哪个主题、空间壁纸、景深运动幅度。
  // 挂在外壳最外层：设置那一面收起来时，里面的东西跟着看不见。系统返回和 Esc 先收它，不退页。
  import { onMount } from 'svelte';
  import { ui } from '../../../lib/state.svelte.js';
  import { t } from '../../../lib/i18n.js';
  import { DUR, Fab, NumberRow, Seg, Spring, TEXT, GONE, ToggleRow, clamp, openLayer, reduced, useLook } from '../../ui.js';
  import { adapterOf, cellOf } from '../../adapters/index.js';
  import { leaveStage, stage, swapStage } from '../../state/stage.svelte.js';
  import { write } from '../../write.svelte.js';
  const lk = useLook(), show = new Spring(0, TEXT);
  const now = $derived(stage.on || 'light'), has = $derived(cellOf(`look.depth.${now}`)?.value), on = $derived(!!cellOf(`look.spatial.${now}`)?.value);
  const amp = $derived(`look.amp.${now}`);
  let box = $state(), panel = null, from = null, leaving = false;
  /** 设置那一面淡出、淡入。它自己的透明度由外壳的弹簧写着，用动画盖过去，走完就撤 */
  const fade = (a, b) => panel?.animate([{ opacity: a }, { opacity: b }], { duration: reduced() ? 0 : DUR.base, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: 'both' });
  const live = (v) => { if (!leaving) adapterOf(amp)?.live?.(`amp.${now}`, v); };
  let gone = null;
  function leave() {
    if (leaving) return;
    live(cellOf(amp)?.value);   // 滑块拖到一半收起来：画面回到没拖之前
    leaving = true; show.set(0, { o: GONE });
    gone?.cancel(); const back = fade(0, 1), done = () => { back?.cancel(); leaveStage(); from?.focus?.({ preventScroll: true }); };
    if (back) back.finished.then(done, done); else done();
  }
  onMount(() => {
    from = document.activeElement;
    const me = box, root = me.closest('.look'); panel = root.querySelector('.panel');
    root.append(me);
    ui.wpStage = true;   // 先把底露出来再淡：主页的壁纸当场补一帧
    gone = fade(1, 0); show.set(1, { delay: 120 });
    box.querySelector('button')?.focus({ preventScroll: true });
    const off = openLayer(lk, leave);
    return () => { off(); gone?.cancel(); me.remove(); if (stage.on) leaveStage(); };   // 挪过位置的，自己摘掉
  });
  function tab(e) {
    if (e.key !== 'Tab') return;
    const L = [...box.querySelectorAll('button, [tabindex="0"]')].filter((x) => !x.disabled && x.tabIndex >= 0 && x.offsetParent), i = L.indexOf(document.activeElement);
    if (!L.length || !(e.shiftKey ? i <= 0 : i === L.length - 1)) return;
    e.preventDefault(); L[e.shiftKey ? L.length - 1 : 0].focus();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="stg" class:phone={lk.phone} bind:this={box} role="dialog" aria-modal="true" aria-label={t('实景预览')} tabindex="-1" onkeydown={tab} style:opacity={clamp(show.v)}>
  <div class="tp"><Fab icon="back" label={t('返回')} onclick={leave} /></div>
  <div class="sg"><Seg options={[{ value: 'light', label: t('浅色') }, { value: 'dark', label: t('深色') }]} value={now} label={t('主题')} onchange={swapStage} /></div>
  {#if has}
    <div class="bt">
      <ToggleRow label={t('空间壁纸')} {on} onchange={(v) => write(`look.spatial.${now}`, v)} />
      {#if on}<NumberRow label={t('景深运动幅度')} slider value={cellOf(amp)?.value} min={0} max={100} unit="%" onlive={live} onchange={(v) => write(amp, v)} />{/if}
    </div>
  {/if}
</div>

<style>
  .stg { position: absolute; inset: 0; z-index: 8; outline: 0; pointer-events: none; }
  .stg > * { position: absolute; pointer-events: auto; }
  .tp { left: 20px; top: calc(18px + var(--lk-top) + var(--ss-wco, 0px)); }
  .sg { left: 50%; top: calc(18px + var(--lk-top) + var(--ss-wco, 0px)); translate: -50% 0; height: var(--lk-float); display: flex; align-items: center; padding: 0 5px; border-radius: 24px; background: var(--lk-raise); box-shadow: var(--lk-shadow); }
  /* 主页的入口在底下，留着看得见 */
  .bt { left: 50%; top: calc(72px + var(--lk-top) + var(--ss-wco, 0px)); translate: -50% 0; width: 360px; padding: 6px 20px; border-radius: 20px; background: var(--lk-raise); box-shadow: var(--lk-lifted); }
  .bt :global(.lk-it:first-child::before) { display: none; }
  .phone .tp { left: 14px; top: calc(14px + var(--lk-top)); }
  .phone .sg { top: calc(14px + var(--lk-top)); }
  .phone .bt { left: 8px; right: 8px; width: auto; translate: none; top: calc(74px + var(--lk-top)); border-radius: 26px; }
</style>
