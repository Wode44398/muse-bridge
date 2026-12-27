<script>
  // 扩展面板的弹窗外框。旧外壳照旧：居中卡片加遮罩；新设置外壳给 Pop（多孔桥的弹层，手机从底部升起），挪到最外层去画：
  // 页在会滚动、带渐隐的层里，弹层留在里面会被裁掉一截。
  let { open = false, onclose, Pop = null, label = '', cls = '', alert = false, close = '', width = 440, from = null, children } = $props();
  /** from：叫出它的那颗按钮，宽屏从它底下长出来，右缘对齐。只有 Pop 用 */
  const spot = $derived.by(() => { const b = open && from?.closest('.look')?.getBoundingClientRect(), r = b && from.getBoundingClientRect(); return b ? { top: r.bottom - b.top + 8, right: b.right - r.right } : {}; });
  /** 挪到 .look 根上、页的后面；外壳自己的弹层（确认）在它之后，盖得住它 @param {HTMLElement} node */
  function lift(node) { node.closest('.look')?.firstElementChild?.after(node); return { destroy: () => node.remove() }; }
</script>

{#if Pop}
  <div class="cz-lift" use:lift>
    <Pop what={open ? { on: true } : null} {onclose} {width} {...spot} {label} role={alert ? 'alertdialog' : 'dialog'}>{#snippet children()}<div class="lk-sheet cz czl {cls}">{@render body()}</div>{/snippet}</Pop>
  </div>
{:else if open}
  <div class="cz-modal-wrap">
    <button class="cz-mask" aria-label={close} onclick={onclose}></button>
    <div class="cz-modal {cls}" role={alert ? 'alertdialog' : 'dialog'} aria-modal="true">{@render body()}</div>
  </div>
{/if}
{#snippet body()}{@render children?.()}{/snippet}
