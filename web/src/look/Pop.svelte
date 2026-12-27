<script>
  // 弹层，只有一种。宽版从叫出它的按钮底下长出来；手机从底部升起，背后压暗。进出同一根弹簧，途中可以掉头，收起时内容留到最后一帧。
  // 焦点跟着走：打开时进到弹层里，Tab 只在里面转，关掉时回到叫出它的那颗按钮。
  // what 是「现在弹什么」，空就收起；children 拿到的就是它，收起途中拿到的是收起前那一个。clear＝背后不压暗（桥上要看得见草稿）
  import { tick, untrack } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { useLook } from './context.svelte.js';
  import { openLayer } from './layers.js';
  import { POP, Spring, clamp } from './motion.svelte.js';
  let { what = null, onclose, width = 320, top = 68, right = null, clear = false, label = '', role = 'dialog', children } = $props();
  const lk = useLook(), o = new Spring(untrack(() => (what ? 1 : 0)), POP);
  let cur = $state.raw(untrack(() => what)), box = $state(), from = null, down = false;
  const close = () => onclose?.();
  $effect(() => { const w = what; untrack(() => {
    if (w) { if (!o.to || !from) from = document.activeElement; cur = w; o.set(1); tick().then(() => { if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true }); }); return; }
    if (!cur) return; const a = document.activeElement; if (!a || a === document.body || box?.contains(a)) from?.focus?.({ preventScroll: true }); from = null; o.set(0);
  }); });
  $effect(() => { if (cur && !what && o.v < .006) untrack(() => (cur = null)); });
  // 换了内容重新登记：系统返回一次关一样，接着弹出来的那一样也要占一层
  $effect(() => { if (what) return untrack(() => openLayer(lk, close)); });
  function tab(e) {
    if (e.key !== 'Tab') return; const L = [...box.querySelectorAll('button, input, textarea, select, a[href], [tabindex="0"]')].filter((x) => !x.disabled && x.tabIndex >= 0 && x.offsetParent), i = L.indexOf(document.activeElement);
    if (!L.length) { e.preventDefault(); return; } if (!(e.shiftKey ? i <= 0 : i === L.length - 1)) return; e.preventDefault(); L[e.shiftKey ? L.length - 1 : 0].focus();
  }
</script>
{#if cur}
  <!-- 只认从遮罩上按下去的：触屏的控件在抬手时就报值，弹层当场出来，同一下点按的 click 会接着落在遮罩上 -->
  <button type="button" class="lk-veil" class:clear style:opacity={clamp(o.v)} style:pointer-events={what ? null : 'none'} aria-label={t('关闭')} tabindex="-1" onpointerdown={() => (down = true)} onclick={() => { if (down) close(); down = false; }}></button>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="lk-pop" bind:this={box} tabindex="-1" onkeydown={tab} {role} aria-modal="true" aria-label={label || null} inert={!what} style:width={lk.phone ? null : width + 'px'} style:--lk-poptop={lk.phone ? null : top + 'px'} style:right={lk.phone || right === null ? null : right + 'px'} style:opacity={lk.phone ? 1 : clamp(o.v * 1.5)}
    style:transform={lk.phone ? `translateY(${((1 - o.v) * 106).toFixed(2)}%)` : `translateY(${((o.v - 1) * 8).toFixed(2)}px) scale(${(.94 + .06 * o.v).toFixed(4)})`}>{@render children(cur)}</div>
{/if}
