<script>
  // 滑块：一条尺寸线加一枚游标，和手机上滑桥的把手是同一枚。拖动时游标跟手，松开才提交；要边看边调的另给 onlive（中途取消时用原值再叫一次）。
  // 鼠标点哪跳哪；手指先横着拖开才算，按在哪都从现在的值接着拖：一页好几条滑块，想滚页面时手指常落在上面，按下就跳会改掉值
  import { untrack } from 'svelte';
  import { SLOP } from './gesture.js';
  import { SPRING, Spring, clamp } from './motion.svelte.js';
  let { value, min = 0, max = 100, step = 1, unit = '', empty = '', label = '', disabled = false, onchange, onlive, onstart, onend } = $props();
  /** empty：还没设过（value 是 null）时写什么。这时没有游标，拖一下才算设 */
  const none = $derived((value === null || value === undefined) && !!empty);
  const v = $derived(value ?? min), at = (x) => (x - min) / Math.max(1e-9, max - min), fit = (x) => clamp(+(min + Math.round((x - min) / step) * step).toFixed(6), min, max);
  const k = new Spring(untrack(() => at(v)), SPRING.crisp), g = new Spring(0, SPRING.crisp);
  let el = $state(), held = $state(false), now = $state(untrack(() => v));
  $effect(() => { const x = v; untrack(() => { if (!held) { now = x; k.set(at(x)); } }); });
  let down = null;   // 按着的那一下：{ id, x, y, q 起手时在几成 }
  const begin = (e) => { held = true; g.set(1); e.currentTarget.setPointerCapture(e.pointerId); onstart?.(); };
  const move = (e) => { const q = clamp(down.q + (e.clientX - down.x) / el.getBoundingClientRect().width), x = fit(min + q * (max - min)); k.jump(q); if (x !== now) { now = x; onlive?.(x); } };
  const stop = (e, keep) => { if (e.pointerId !== down?.id) return; down = null; if (!held) return; held = false; g.set(0); if (!keep && now !== v) { now = v; onlive?.(value); } k.set(at(now)); onend?.(); if (keep && now !== v) onchange?.(now); };
  const on = {
    onpointerdown(e) {
      if (disabled || e.button > 0 || down) return; down = { id: e.pointerId, x: e.clientX, y: e.clientY, q: clamp(at(now)) }; if (e.pointerType === 'touch') return;
      const b = el.getBoundingClientRect(); down.q = clamp((e.clientX - b.left) / b.width); begin(e); move(e);
    },
    onpointermove(e) {
      if (e.pointerId !== down?.id) return;
      if (!held) { const dx = Math.abs(e.clientX - down.x), dy = Math.abs(e.clientY - down.y); if (Math.max(dx, dy) < SLOP) return; if (dx < dy) { down = null; return; } down.x = e.clientX; begin(e); }
      move(e);
    },
    onpointerup: (e) => stop(e, true), onpointercancel: (e) => stop(e, false),
  };
  function key(e) { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key], to = e.key === 'Home' ? min : e.key === 'End' ? max : d ? fit(v + d * step) : null; if (to === null || disabled) return; e.preventDefault(); if (to !== v) onchange?.(to); }
</script>
<span class="lk-sld" class:off={disabled} role="slider" tabindex={disabled ? -1 : 0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={now} aria-valuetext={none && !held ? empty : now + unit} aria-disabled={disabled || null} onkeydown={key} {...on}>
  <span class="lk-sll" bind:this={el}>{#if !none || held}<i style:width="{clamp(k.v) * 100}%"></i><u style:left="{clamp(k.v) * 100}%" style:transform="scale({1 + g.v * .36})"></u>{/if}</span></span><span class="lk-slv" class:long={unit.length > 2} aria-hidden="true">{#if none && !held}{empty}{:else}<b>{now}</b>{#if unit}<s>{unit}</s>{/if}{/if}</span>
