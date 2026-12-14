<script>
  // 一叠展开时背后那层全屏薄材质（Kavsoft Interactive Toasts 的 .ultraThinMaterial：虚化 + 一层薄黑，明亮主页是薄白），点它收起。
  // 进度记在引擎的 stage.fan 上：跟一叠展开同一根 .bouncy 弹簧（收起用临界阻尼，见 glass/motion.js），各块玻璃背后的样子按它过渡
  //（engine 的 fanUnder）。虚化是一张预先虚化好的壁纸画布（引擎画），淡入淡出只动透明度——整屏 backdrop-filter 在手机上每帧都要重算。
  // 垫在通览与 Dock 底下、壁纸与暗角之上：Dock、账户胶囊照常在上面、照常能点。
  import { stage, backdrop, glassState, wake } from './glass/engine.svelte.js';
  import { nextFrame } from './glass/frame.js';
  import { CARD } from './glass/materials.js';
  import { MOTION } from './glass/motion.js';
  import { calm } from './calm.js';
  import { t } from '../../lib/i18n.js';

  // on：有一叠展开着；blocked：上面盖着别的（详情卡、表单、菜单、分页）——这时 Esc 不收；quiet：不演
  let { on = false, dark = false, blocked = false, quiet = false, onclose = null } = $props();

  // 下一帧经 nextFrame 排（带定时器兜底）：页面不出帧时弹簧照样走到头，不会停在半路把整屏虚化留在主页上
  let vel = 0, stop = null;
  $effect(() => {
    const target = on ? 1 : 0;
    stop?.(); stop = null;
    if (quiet || calm()) { stage.fan = target; vel = 0; wake(); return; }
    const k = MOTION.fanK, c = on ? MOTION.fanC : 2 * Math.sqrt(MOTION.fanK);
    let last = performance.now();
    const step = () => {
      const tn = performance.now(), dt = Math.min(0.064, (tn - last) / 1000);
      last = tn;
      const n = Math.max(1, Math.round(dt * 240)), hh = dt / n;
      let x = stage.fan;
      for (let i = 0; i < n; i++) { const a = -k * (x - target) - c * vel; vel += a * hh; x += vel * hh; }
      const rest = Math.abs(x - target) < 0.002 && Math.abs(vel) < 0.02;
      stage.fan = rest ? target : Math.max(0, x);
      wake();
      if (!rest) stop = nextFrame(step); else { stop = null; vel = 0; }
    };
    stop = nextFrame(step);
    return () => { stop?.(); stop = null; };
  });
  $effect(() => () => { stage.fan = 0; });
  $effect(() => {
    if (!on || blocked) return;
    const key = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onclose?.(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });
</script>

{#if stage.fan > 0.002}
  <button type="button" class="fanbg" class:lit={!dark} class:noglass={!glassState.on} style:opacity={Math.min(1, stage.fan)} style:pointer-events={on ? 'auto' : 'none'}
    style:--fd={CARD.fanDim} tabindex="-1" aria-label={t('收起')} onclick={() => onclose?.()}>
    <!-- plane 0：原生画玻璃时这一层垫在 Dock 底下（同这里的层叠）；fill = 下面 ::after 那层薄黑 / 薄白（原生那边一起画） -->
    <canvas class="fbc" use:backdrop={{ blur: CARD.fanBlur, plane: 0, z: -1, fill: () => ({ c: dark ? 0 : 1, a: CARD.fanDim }) }} aria-hidden="true"></canvas>
  </button>
{/if}

<style>
  .fanbg { position: fixed; inset: 0; z-index: 2; border: 0; padding: 0; margin: 0; cursor: default; background: none; overflow: hidden; -webkit-tap-highlight-color: transparent; }
  .fanbg::after { content: ''; position: absolute; inset: 0; background: rgba(0, 0, 0, var(--fd, .12)); }
  .fanbg.lit::after { background: rgba(255, 255, 255, var(--fd, .12)); }
  .fbc { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  /* 玻璃画不出来（没有 WebGPU）：退回 backdrop-filter */
  .noglass { -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
  .noglass .fbc { display: none; }
  /* 原生画玻璃时：虚化与薄黑都在 WebView 底下由原生画，这里只剩一层透明的按钮接点按 */
  :global(.nhg) .fanbg::after, :global(.nhg) .fbc { display: none; }
</style>
