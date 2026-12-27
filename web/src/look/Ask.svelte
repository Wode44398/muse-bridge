<script>
  // 确认放在哪：宽版在这一行下面展开，手机从底部升起（Look 画在最外层）。ask 给了就开，置空就收
  import { untrack } from 'svelte';
  import AskBody from './AskBody.svelte';
  import { useLook } from './context.svelte.js';
  import { openLayer } from './layers.js';
  import { glide } from './motion.svelte.js';
  /** children：确认的内容自己画（要先读一遍再给选项的那种），ask 只留 q 给读屏念；不给就照 ask 画 */
  let { ask, onclose, children: body = null } = $props();
  const lk = useLook();
  let last = $state.raw(null), open = $state(false), el = $state(), from = null, mine = null, grown = null;
  // 展开之后底边在视野以外时，跟着滚到看得见为止（内容要先读一遍的，读到后变高了再跟一次）；叫出它的那一行已经滚到上面去了（整表保存时逐项问），也滚回来
  function reveal() { const sc = el?.closest('.lk-scroll'), box = el?.firstElementChild?.firstElementChild; if (!sc || !box) return; const at = el.getBoundingClientRect().top, b = sc.getBoundingClientRect(), over = at + box.offsetHeight + 24 - b.bottom, above = b.top + 120 - at; if (over > 0) glide(sc, sc.scrollTop + over); else if (above > 0) glide(sc, sc.scrollTop - above); }
  // 焦点跟进来：读屏才报得出问的是什么。这当口人已经走到别处的不抢
  const enter = () => requestAnimationFrame(() => { const f = document.activeElement; if (open && (f === from || f === document.body)) el?.querySelector('.lk-askb')?.focus({ preventScroll: true }); });
  $effect(() => {
    const a = ask, phone = lk.phone; return untrack(() => {
      if (!a) { if (open) { const f = document.activeElement; if (!f || f === document.body || el?.contains(f)) from?.focus?.({ preventScroll: true }); open = false; } return; }
      from = document.activeElement;
      if (phone) { mine = { ask: a, body, close: () => { mine = null; onclose?.(); } }; lk.raise(mine); return () => { if (mine && lk.sheet === mine) lk.sheet = null; mine = null; }; }
      last = a; let r = requestAnimationFrame(() => { r = requestAnimationFrame(() => { open = true; reveal(); grown?.disconnect(); grown = new ResizeObserver(reveal); grown.observe(el.firstElementChild.firstElementChild); enter(); }); }); const off = openLayer(lk, () => onclose?.());   // 先按收着的样子画一帧，才有得展开
      return () => { cancelAnimationFrame(r); grown?.disconnect(); off(); };
    });
  });
</script>
{#if !lk.phone && last}<div class="lk-fold" class:open inert={!open} bind:this={el}><div><div class="lk-askb" tabindex="-1" role="alertdialog" aria-label={last.q}>{#if body}{@render body()}{:else}{#key last}<AskBody ask={last} {onclose} />{/key}{/if}</div></div></div>{/if}
