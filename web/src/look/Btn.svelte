<script>
  // 药丸按钮：main 墨底、danger 红底（只给做完在这里撤不回来的）、quiet 取消、plain 淡底。正在处理时不变淡，字换成「正在…」，只是点不动
  import Ic from './Ic.svelte';
  let { kind = 'plain', icon = '', busy = false, busyText = '', disabled = false, type = 'button', onclick, children, ...rest } = $props();
</script>
<button {type} class="lk-btn {kind === 'main' ? 'pri' : kind === 'plain' ? '' : kind}" class:busy aria-busy={busy || null} {disabled} onclick={(e) => { if (busy) { e.preventDefault(); return; } onclick?.(e); }} {...rest}>{#if icon}<Ic n={icon} s={17} w={1.8} />{/if}{#if busy && busyText}{busyText}{:else}{@render children?.()}{/if}</button>
