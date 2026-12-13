<script>
  // md 的阅读 / 编辑 / 源码切换：三枚图形，一块滑动的底（DocViewer 放进顶栏自定义区）。
  //   · 宽度：电脑 90、触屏 108——三个词排开要 150 以上，手机上文件名会被挤得只剩两三个字。
  //   · 底块用一段 WAAPI 关键帧推（只动 transform，合成线程）：起步拉长、越过一点、收回。途中再点，从此刻的位置和形变接着走。
  //   · 图标的每个部件各占一层，选中时演一小段（书页翻开、笔尖落下划出一道、尖括号张开），同样只动 transform。
  //   · 明暗靠不透明度（墨色不变），不走颜色过渡——颜色过渡在主线程，和底块错开时会撕开。
  //   · 触屏没有悬停提示：点过之后在图标下面出一枚名字，约一秒后收走。
  import { untrack } from 'svelte';
  import { tip } from '../kit/tooltip.js';
  import { reduced } from '../../../lib/motion.js';
  import { t } from '../../../lib/i18n.js';

  let { mode = 'preview', onpick = null, touch = false } = $props();

  const MODES = $derived([
    { id: 'preview', label: t('阅读') },
    { id: 'live', label: t('编辑') },
    { id: 'source', label: t('源码') },
  ]);
  const idx = $derived(Math.max(0, MODES.findIndex((m) => m.id === mode)));
  const step = () => (touch ? 36 : 30);

  let root = $state(), thumb = $state();
  let shown = -1;
  let hint = $state(null), hintT = 0;

  function slide(el, from, to) {
    const W = step();
    let x0 = from * W, sx0 = 1;
    const cs = getComputedStyle(el).transform;
    if (cs && cs !== 'none') { const m = new DOMMatrixReadOnly(cs); x0 = m.m41; sx0 = m.m11; }
    for (const a of el.getAnimations()) a.cancel();
    const x1 = to * W, d = x1 - x0, n = Math.abs(d) / W;
    el.style.transform = `translateX(${x1}px)`;
    if (reduced() || n < 0.02) return;
    const dir = Math.sign(d) || 1;
    el.animate([
      { transform: `translateX(${x0}px) scaleX(${sx0})`, easing: 'cubic-bezier(.4,0,.7,1)' },
      { transform: `translateX(${x0 + d * 0.54}px) scaleX(${1 + Math.min(0.42, 0.2 * n)})`, offset: 0.4, easing: 'cubic-bezier(.2,.6,.3,1)' },
      { transform: `translateX(${x1 + dir * 1.4}px) scaleX(.97)`, offset: 0.78, easing: 'cubic-bezier(.3,0,.3,1)' },
      { transform: `translateX(${x1}px) scaleX(1)` },
    ], { duration: 300 + 50 * Math.min(2, n) });
  }

  const OVER = [0, 0.6, 1];
  function play(i) {
    if (reduced()) return;
    const b = root?.querySelectorAll('.ms-b')[i];
    if (!b) return;
    const run = (sel, frames, delay = 60, duration = 420) => b.querySelector(sel)?.animate(
      frames.map((transform, k) => ({ transform, offset: OVER[k] })), { duration, delay, easing: 'cubic-bezier(.25,.8,.3,1)', fill: 'backwards' });
    if (i === 0) {
      run('.p-l', ['scaleX(.6)', 'scaleX(1.07)', 'scaleX(1)']);
      run('.p-r', ['scaleX(.6)', 'scaleX(1.07)', 'scaleX(1)']);
    } else if (i === 1) {
      run('.p-pen', ['rotate(-15deg) translate(1.2px,-1.2px)', 'rotate(4deg)', 'rotate(0deg)']);
      run('.p-line', ['scaleX(0)', 'scaleX(1.04)', 'scaleX(1)'], 190, 300);
    } else {
      run('.p-lt', ['translateX(2.4px)', 'translateX(-.9px)', 'translateX(0)']);
      run('.p-gt', ['translateX(-2.4px)', 'translateX(.9px)', 'translateX(0)']);
      run('.p-sl', ['rotate(-20deg)', 'rotate(5deg)', 'rotate(0deg)']);
    }
  }

  // 位置跟着 mode 走（除了点这里，DocViewer 自己也会换模式：阅读态点任务框、拖进图片时转去编辑）
  $effect(() => {
    const i = idx, el = thumb;
    if (!el) return;
    untrack(() => {
      if (shown < 0) { el.style.transform = `translateX(${i * step()}px)`; shown = i; return; }
      if (i === shown) return;
      slide(el, shown, i);
      play(i);
      shown = i;
    });
  });

  let hintN = 0;
  function pick(m, i) {
    if (m.id === mode) return;
    onpick?.(m.id);
    if (touch) {
      clearTimeout(hintT);
      hint = { i, n: ++hintN, label: m.label };
      hintT = setTimeout(() => { hint = null; }, 1150);
    }
  }
</script>

<div class="ms" class:touch bind:this={root} role="radiogroup" aria-label={t('查看方式')}>
  <span class="ms-thumb" bind:this={thumb}></span>
  {#each MODES as m, i (m.id)}
    <button type="button" class="ms-b" class:on={mode === m.id} role="radio" aria-checked={mode === m.id} data-mode={m.id}
      onclick={() => pick(m, i)} use:tip={m.label}>
      <span class="ms-ic">
        {#if m.id === 'preview'}
          <span class="p p-l"><svg viewBox="0 0 20 20"><path d="M10 5.7C8.3 4.7 6 4.3 3.5 4.5v10.2c2.5-.2 4.8.2 6.5 1.2" /></svg></span>
          <span class="p p-r"><svg viewBox="0 0 20 20"><path d="M10 5.7c1.7-1 4-1.4 6.5-1.2v10.2c-2.5-.2-4.8.2-6.5 1.2" /></svg></span>
          <span class="p"><svg viewBox="0 0 20 20"><path d="M10 5.7v10.2" /></svg></span>
        {:else if m.id === 'live'}
          <span class="p p-pen"><svg viewBox="0 0 20 20"><path d="M12.6 4.6l2.8 2.8-8.3 8.3-3.3.5.5-3.3z" /><path d="M10.9 6.3l2.8 2.8" /></svg></span>
          <span class="p p-line"><svg viewBox="0 0 20 20"><path d="M10.8 16.1h5.7" /></svg></span>
        {:else}
          <span class="p p-lt"><svg viewBox="0 0 20 20"><path d="M6.9 6.3 3.2 10l3.7 3.7" /></svg></span>
          <span class="p p-gt"><svg viewBox="0 0 20 20"><path d="M13.1 6.3 16.8 10l-3.7 3.7" /></svg></span>
          <span class="p p-sl"><svg viewBox="0 0 20 20"><path d="M11.4 4.7 8.6 15.3" /></svg></span>
        {/if}
      </span>
    </button>
  {/each}
  {#if hint}
    {#key hint.n}<span class="ms-hint" style:--i={hint.i} aria-hidden="true">{hint.label}</span>{/key}
  {/if}
</div>

<style>
  .ms { position: relative; flex: none; display: flex; --w: 30px; --h: 28px; --r: 7px; --ic: 18px; }
  .ms.touch { --w: 36px; --h: 32px; --r: 16px; --ic: 20px; }
  .ms-thumb { position: absolute; left: 0; top: 0; width: var(--w); height: var(--h); border-radius: var(--r);
    background: rgba(var(--md-ink), .09); pointer-events: none; will-change: transform; }
  :global(html:not([data-theme='light'])) .ms-thumb { background: rgba(var(--md-ink), .15); }
  .ms-b { position: relative; flex: none; display: grid; place-items: center; width: var(--w); height: var(--h); padding: 0; border: 0;
    border-radius: var(--r); background: none; color: var(--md-fg); cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .ms-b:focus-visible { outline: 2px solid var(--vw-focus, #d97757); outline-offset: 1px; }
  .ms.touch .ms-b::after { content: ''; position: absolute; inset: -6px 0; }
  .ms-ic { position: relative; display: block; width: var(--ic); height: var(--ic); opacity: .42;
    transition: opacity 180ms cubic-bezier(.4, 0, .6, 1), transform 90ms cubic-bezier(.3, 0, .8, .15); }
  .ms-b.on .ms-ic { opacity: 1; }
  .ms-b:active .ms-ic { transform: scale(.86); }
  @media (hover: hover) { .ms-b:not(.on):hover .ms-ic { opacity: .74; } }
  .p { position: absolute; inset: 0; display: block; }
  .p svg { display: block; width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .p-l, .p-r, .p-sl { transform-origin: 50% 52%; }
  .p-pen { transform-origin: 19% 81%; }
  .p-line { transform-origin: 54% 80%; }

  .ms-hint { position: absolute; z-index: 2; top: calc(100% + 11px); left: calc(var(--w) * (var(--i) + .5)); padding: 4px 10px; border-radius: 999px;
    background: var(--md-toast-bg); color: var(--md-toast-fg); font-size: 12px; font-weight: 600; line-height: 16px; letter-spacing: .2px; white-space: nowrap;
    pointer-events: none; transform: translateX(-50%); animation: ms-hint 1150ms cubic-bezier(.2, .7, .2, 1) both; }
  @keyframes ms-hint {
    0% { opacity: 0; transform: translateX(-50%) translateY(-5px) scale(.92); }
    14% { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
    76% { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
    100% { opacity: 0; transform: translateX(-50%) translateY(-3px) scale(.98); }
  }
</style>
