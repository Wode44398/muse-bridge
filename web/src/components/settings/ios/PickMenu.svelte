<script>
  // 宽屏的选择菜单：锚在行尾的当前值上，从那一点长出来（缩放 + 淡入，原点就是锚点那一角）；点外面、Esc、再点一下行都收起。
  // 挂在设置面板里（面板是定位容器），位置按面板坐标算；下面放不下就翻到行的上方。
  import Sym from '../../ios27/Sym.svelte';
  import { DUR, EASE, reduced } from '../../../lib/motion.js';
  import { useSettings } from './ctx.js';
  const { menu } = useSettings();

  let el = $state();
  let pos = $state(null);   // { left, top, origin }
  $effect(() => {
    const m = menu.menu;
    if (!m || !el) { pos = null; return; }
    const host = el.offsetParent || el.parentElement;
    const H = host.getBoundingClientRect(), a = m.anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const right = a.right - H.left;
    let left = Math.max(12, Math.min(right - w + 10, H.width - w - 12));
    let top = a.bottom - H.top + 6, below = true;
    if (top + h > H.height - 12 && a.top - H.top - h - 6 > 12) { top = a.top - H.top - h - 6; below = false; }
    pos = { left, top, origin: `${Math.min(w, Math.max(0, right - left))}px ${below ? 0 : h}px` };
    // 静止状态就写在样式上，动画只演「从锚点长出来」那一段：不用 fill，动画结束就是元素本来的样子
    if (!reduced()) {
      el.animate([{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'none' }], { duration: DUR.quick, easing: EASE.decel });
    }
  });
  function onDown(e) {
    if (!menu.menu || !el || el.contains(e.target)) return;
    menu.close();
  }
</script>
<svelte:window onpointerdowncapture={onDown} />
{#if menu.menu}
  <div class="pmenu" bind:this={el} role="menu" aria-label={menu.menu.title || ''}
    style:left={pos ? pos.left + 'px' : '-9999px'} style:top={pos ? pos.top + 'px' : '0'} style:transform-origin={pos?.origin}>
    {#each menu.menu.options as o (o.value)}
      <button type="button" role="menuitemradio" aria-checked={String(o.value).toLowerCase() === String(menu.menu.value).toLowerCase()} disabled={o.disabled} onclick={() => menu.pick(o.value)}>
        <span class="pm-ck">{#if String(o.value).toLowerCase() === String(menu.menu.value).toLowerCase()}<Sym name="checkmark" weight={600} size={13} />{/if}</span>
        <span class="pm-tx">{o.label}{#if o.desc}<small>{o.desc}</small>{/if}</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .pmenu { position: absolute; z-index: 40; min-width: 220px; max-width: 340px; max-height: min(420px, 70vh); overflow-y: auto; padding: 5px; border-radius: 12px;
    background: var(--i-card); box-shadow: 0 0 0 .5px var(--i-label4), 0 4px 12px rgba(0, 0, 0, .06), 0 18px 44px rgba(0, 0, 0, .12); }
  :global(.settings.dark) .pmenu { background: #24231f; box-shadow: 0 0 0 .5px rgba(241, 236, 226, .09), 0 18px 48px rgba(0, 0, 0, .5); }
  button { position: relative; display: flex; align-items: flex-start; gap: 8px; width: 100%; min-height: 34px; padding: 7px 12px 7px 8px; border: 0; border-radius: 8px;
    background: none; color: var(--i-label); font: inherit; font-size: 14px; line-height: 20px; text-align: left; cursor: pointer; }
  button:hover:not(:disabled), button:focus-visible { background: var(--i-fill3); outline: none; }
  button:disabled { opacity: .45; cursor: default; }
  .pm-ck { flex: none; width: 16px; height: 20px; display: flex; align-items: center; justify-content: center; color: var(--i-accent); }
  .pm-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .pm-tx small { font-size: 12px; line-height: 16px; color: var(--i-label2); }
</style>
