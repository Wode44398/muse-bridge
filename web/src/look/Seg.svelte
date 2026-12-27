<script>
  // 分段：三个以内的短选项直接摆出来。底块由一根弹簧推，途中改选从当前位置掉头；还没确认时底块是空心的
  import { untrack } from 'svelte';
  import { SPRING, Spring } from './motion.svelte.js';
  import { norm, radios, stop } from './options.js';
  import { outcome } from './states.js';
  /** tabs：同一页里换一组内容（读屏念成标签页），不是在选一个值 */
  let { options, value, tabs = false, state: st = '', label = '', disabled = false, onchange } = $props();
  const L = $derived(norm(options)), w0 = $derived(outcome(st)), x = new Spring(0, { ...SPRING.crisp, eps: .05 }), w = new Spring(0, { ...SPRING.crisp, eps: .05 });
  let box = $state(), ready = $state(false);
  function place(jump) { const b = box?.children[L.findIndex((o) => o.value === value) + 1]; if (!b || b === box.firstElementChild) { ready = false; return; } if (jump || !ready) { x.jump(b.offsetLeft); w.jump(b.offsetWidth); ready = true; } else { x.set(b.offsetLeft); w.set(b.offsetWidth); } }
  $effect(() => { value; L; if (box) untrack(() => place(false)); });
  $effect(() => { if (!box) return; const o = new ResizeObserver(() => { if (x.v === x.to) place(true); }); o.observe(box); return () => o.disconnect(); });
</script>
<span class="lk-sg" class:many={L.length >= 5} bind:this={box} role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} use:radios>
  <i class="lk-sgt" class:hollow={w0?.hollow} style:transform="translateX({x.v}px)" style:width="{w.v}px" style:opacity={ready ? 1 : 0}></i>
  {#each L as o, i (o.value)}<button type="button" role={tabs ? 'tab' : 'radio'} aria-checked={tabs ? null : o.value === value} aria-selected={tabs ? o.value === value : null} tabindex={stop(L, value, i)} class:on={o.value === value} disabled={disabled || !!o.off} title={o.off || null} onclick={() => o.value !== value && onchange?.(o.value)}>{o.label}</button>{/each}
</span>
