<script>
  // 行内动作：字下一道细线。正在处理时换字、去掉下线（没有下线就是点不动）；给了 done，办完停 2.4 秒再换回来
  import { untrack } from 'svelte';
  let { busy = false, busyText = '', done = '', disabled = false, onclick, children, ...rest } = $props();
  let was = untrack(() => busy), over = $state(false);
  $effect(() => { const b = busy; let id = 0; untrack(() => { if (was && !b && done) { over = true; id = setTimeout(() => (over = false), 2400); } else if (b) over = false; was = b; }); return () => clearTimeout(id); });
</script>
<button type="button" class="lk-tb" class:busy={busy || over} aria-busy={busy || null} disabled={disabled || busy || over} {onclick} {...rest}>{#if busy && busyText}{busyText}{:else if over}{done}{:else}{@render children?.()}{/if}</button>
