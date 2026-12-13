<script>
  // 分段控件：选中底是一块跟着滑过去的底，不是每格各自亮灭
  let { items, value, onchange, label = '', dense = false } = $props();
  let el = $state();
  let ind = $state({ x: 0, w: 0, on: false });
  function place() {
    const b = el?.querySelector(`[data-id="${CSS.escape(String(value))}"]`);
    if (b) ind = { x: b.offsetLeft, w: b.offsetWidth, on: true };
    else ind = { ...ind, on: false };
  }
  $effect(() => { void value; void items; place(); });
  $effect(() => {
    if (!el) return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  });
</script>

<div class="seg" class:dense bind:this={el} role="radiogroup" aria-label={label}>
  <span class="ind" class:on={ind.on} style:transform="translateX({ind.x}px)" style:width="{ind.w}px"></span>
  {#each items as it (it.id)}
    <button type="button" role="radio" aria-checked={value === it.id} data-id={it.id} class:sel={value === it.id} class:ico={it.icon && !it.label}
      title={it.title || it.label} aria-label={it.title || it.label} onclick={() => onchange(it.id)}>
      {#if it.icon}{@html it.icon}{/if}{#if it.label}<span>{it.label}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .seg { position: relative; display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 999px; }
  .ind { position: absolute; left: 0; top: 2px; bottom: 2px; border-radius: 999px; background: var(--k-sel); box-shadow: var(--k-sel-shadow); opacity: 0;
    transition: transform .32s cubic-bezier(.3, 1.25, .4, 1), width .32s cubic-bezier(.3, 1.25, .4, 1), opacity .15s; }
  .ind.on { opacity: 1; }
  button { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px; min-width: 30px; padding: 0 10px;
    border: 0; border-radius: 999px; background: none; color: var(--k-fg2); font: inherit; font-size: 12.5px; cursor: pointer; transition: color .15s; }
  button.ico { padding: 0 7px; }
  button:hover { color: var(--k-fg); }
  button.sel { color: var(--k-fg); }
  button:focus-visible { outline: 1.5px solid var(--k-focus); outline-offset: -1.5px; }
  .dense button { height: 26px; padding: 0 8px; font-size: 12px; }
  button :global(svg) { flex: none; }
  @media (prefers-reduced-motion: reduce) { .ind { transition: none; } }
</style>
