<script>
  // 工作空间 · 桌面版（FilesDesktop）菜单的内容（右键菜单和工具栏下拉共用）：紧凑的指针端排版，带图标、快捷键、勾。
  // 高亮是一块跟着指针 / 方向键在各项之间滑的底。底下的玻璃和展开 / 收起的动作是 ios27/MorphMenu 的。
  // entries：{ label, icon | iconHtml, hint, checked, danger, bold, disabled, act } | { sep } | { cap }；live＝这份菜单正开着（收起途中不再抢焦点）
  import { ln } from './fdLook.js';

  const { entries = [], live = false, onrun, onclose } = $props();
  let hlEl = $state();
  let cur = $state(-1);
  const noic = $derived(!entries.some((x) => x.icon || x.iconHtml));
  $effect(() => { entries; cur = -1; hlEl?.classList.remove('on'); });

  function mark(i, el) {
    if (i === cur) return;
    cur = i;
    const hl = hlEl;
    if (!hl) return;
    if (i < 0 || !el) { hl.classList.remove('on'); return; }
    // 头一下直接落位，之后才是滑过去
    const first = !hl.classList.contains('on');
    if (first) hl.style.transition = 'none';
    hl.style.transform = `translateY(${el.offsetTop}px)`;
    if (first) { void hl.offsetWidth; hl.style.transition = ''; }
    hl.classList.add('on');
  }
  // 鼠标划过即把焦点给那一项（同系统菜单：之后按 ↑↓ 从这一项接着走）
  function hover(e, i) {
    const b = e.currentTarget;
    if (!live || b.disabled) return;
    mark(i, b);
    if (document.activeElement !== b) try { b.focus({ preventScroll: true }); } catch {}
  }
  // 键盘：↑↓ / Home / End 在可用项间移动（跳过分隔线与禁用项）、首字母跳转，Enter / 空格由按钮自己执行，Esc / Tab 关闭。
  // 挂原生监听并截住冒泡：window 上的列表快捷键（方向键换选中、Delete、空格速览）别跟着动
  function nav(node) {
    const onKey = (e) => {
      e.stopPropagation();
      const items = [...node.querySelectorAll('.fd-mi:not(:disabled)')];
      const i = items.indexOf(document.activeElement);
      const k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
        e.preventDefault();
        if (!items.length) return;
        const n = k === 'Home' ? 0 : k === 'End' ? items.length - 1 : k === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
        items[n].focus({ preventScroll: true });
      } else if (k === 'Escape' || k === 'Tab') {
        e.preventDefault();
        onclose?.();
      } else if (k === 'Enter' || k === ' ') {
        if (i < 0) e.preventDefault();
      } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const ch = k.toLocaleLowerCase();
        const order = [...items.slice(i + 1), ...items.slice(0, i + 1)];
        order.find((b) => (b.querySelector('.mlb')?.textContent || '').trim().toLocaleLowerCase().startsWith(ch))?.focus({ preventScroll: true });
      } else if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) e.preventDefault();
    };
    node.addEventListener('keydown', onKey);
    return { destroy() { node.removeEventListener('keydown', onKey); } };
  }
</script>

<div class="fd-menu" class:noic class:live role="menu" tabindex="-1" use:nav onpointerleave={() => mark(-1)}>
  <i class="fd-mhl" bind:this={hlEl}></i>
  {#each entries as en, i (i)}
    {#if en.sep}
      <div class="fd-msep" role="separator"></div>
    {:else if en.cap}
      <div class="fd-mcap">{en.cap}</div>
    {:else}
      <button type="button" class="fd-mi" class:danger={en.danger} class:bold={en.bold} class:hl={cur === i} role="menuitem" tabindex="-1" disabled={en.disabled}
        onpointermove={(e) => hover(e, i)} onfocus={(e) => mark(i, e.currentTarget)} onclick={() => onrun?.(en)}>
        <span class="mic">{#if en.iconHtml}{@html en.iconHtml}{:else if en.icon}{@html ln(en.icon, 16)}{/if}</span>
        <span class="mlb">{en.label}</span>
        {#if en.checked}<span class="mrt ck">{@html ln('check', 16, 1.9)}</span>{:else if en.hint}<span class="mrt kb">{en.hint}</span>{/if}
      </button>
    {/if}
  {/each}
</div>
