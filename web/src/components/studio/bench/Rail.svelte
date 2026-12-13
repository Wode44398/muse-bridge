<script>
  // 工具栏：宽屏是左边一列（图标 + 字），手机是画面下面等分排满的一行。选中的那一格底下是一块纸面滑块，
  // 换工具时从当前位置沿弹簧滑过去（连点几下也是接着滑）。当前模型做不了的工具盖一个小禁止号，照样能点（面板里列出能做的模型）。
  import { onMount, untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { icon } from '../../../modules/studio/icons.js';
  import { SPRING_SOFT, springEasing } from '../../../modules/studio/motion.js';
  import { quiet } from '../wall/fx.js';
  import { slidePuck } from './puck.js';

  let { tools = [], value = '', offs = [], strip = false, onpick } = $props();

  let box = $state(), puck = $state();
  function place(animate) {
    const on = box?.querySelector(`[data-t="${CSS.escape(value)}"]`);
    if (!on) { if (puck) puck.style.opacity = '0'; return; }
    puck.style.opacity = '';
    slidePuck(puck, on, box, { animate: animate && !quiet(box) });
  }
  let mounted = false;
  $effect(() => { value; void tools.map((x) => x.id).join(); untrack(() => { place(mounted); mounted = true; }); });
  onMount(() => {
    const ro = new ResizeObserver(() => place(false));
    ro.observe(box);
    // 进场：一格格错开着升起来
    if (!quiet(box)) [...box.querySelectorAll('.bw-tool')].forEach((b, i) => b.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: SPRING_SOFT.ms, delay: 60 + i * 28, easing: springEasing(SPRING_SOFT), fill: 'backwards' }));
    return () => ro.disconnect();
  });
</script>

<div class="bw-rail" class:strip bind:this={box} role="toolbar" aria-orientation={strip ? 'horizontal' : 'vertical'} aria-label={t('工具')}>
  <span class="bw-puck" bind:this={puck} aria-hidden="true"></span>
  {#each tools as tl (tl.id)}
    {@const off = offs.includes(tl.id)}
    <button class="bw-tool" class:on={tl.id === value} class:off data-t={tl.id} type="button" aria-pressed={tl.id === value}
      aria-label={off ? t('{tool}（当前模型不支持）', { tool: tl.label }) : tl.label} title={tl.label} onclick={() => onpick?.(tl.id)}>
      {@html icon(tl.id)}<span>{tl.label}</span>
    </button>
  {/each}
</div>
