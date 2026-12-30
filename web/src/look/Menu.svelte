<script>
  // 行内下拉：菜单从这一行的值原地长开——当前项始终压在原来的位置上，别的项从它上下两侧让出来。选中另一项后朝新的那一项合拢，同时把它送回行上。
  // 给鼠标用，触屏推入一页（见 ChoiceRow）。放在 position: relative 的行里。开合、位置、底块全由弹簧推，途中可以掉头。
  import { onMount, untrack } from 'svelte';
  import { useLook } from './context.svelte.js';
  import { eatClick } from './gesture.js';
  import Ic from './Ic.svelte';
  import { openLayer } from './layers.js';
  import { MENU, SNAP, SPRING, Spring, clamp, lerp } from './motion.svelte.js';
  import { norm } from './options.js';
  let { options, value, label = '', onchange, onclose } = $props();
  const lk = useLook(), h = untrack(() => (lk.touch ? 44 : 34)), uid = $props.id(), L = $derived(norm(options)), v0 = untrack(() => Math.max(0, L.findIndex((o) => o.value === value))), P = 5;
  const o = new Spring(0, MENU), at = new Spring(v0, { stiffness: 820, damping: 58 }), hl = new Spring(v0, SNAP), ck = new Spring(v0, SPRING.crisp), roll = new Spring(0, { ...SPRING.crisp, eps: .05 });
  let el = $state(), shift = $state(0), a0 = $state(0), a1 = $state(0), to = $state(v0), room = $state(1e4), closing = $state(false), foc = $state(v0), typed = '', typedAt = 0, from = null, off = null;
  const full = $derived(L.length * h + P * 2), H = $derived(Math.min(full, room)), k = $derived(clamp(o.v)), most = $derived(Math.max(0, full - H));
  // 展开时别超出可见区：整块上下挪，合拢时挪回来。选项多到放不下就在里面滚，当前项仍压在原处
  onMount(() => {
    const sc = el.closest('.lk-scroll, [data-lk-scroll]')?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }, r = el.parentElement.getBoundingClientRect(), lo = Math.max(0, sc.top) + 12, hi = Math.min(innerHeight, sc.bottom) - 12, mid = r.top + r.height / 2;
    room = Math.max(h * 4 + P * 2, hi - lo); const fits = Math.min(full, room); roll.jump(clamp(v0 * h + P + h / 2 - (mid - lo), 0, Math.max(0, full - fits))); a0 = a1 = v0 * h - roll.v;
    const top = mid - h / 2 - P - v0 * h + roll.v; shift = Math.max(0, lo - top) - Math.max(0, top + fits - hi);
    o.set(1); from = document.activeElement; el.focus({ preventScroll: true });
    const out = (e) => { if (!el?.contains(e.target)) { e.stopPropagation(); e.preventDefault(); eatClick(); close(); } }; off = openLayer(lk, close);
    addEventListener('pointerdown', out, true); return () => { removeEventListener('pointerdown', out, true); off(); };
  });
  export function close() { if (closing) return; closing = true; off?.(); if (el?.contains(document.activeElement)) from?.focus?.({ preventScroll: true }); o.set(0); }
  $effect(() => { if (closing && o.v < .02 && Math.abs(at.v - at.to) < .02) untrack(() => onclose?.()); });   // 位置要比开合先到位，不然淡出那一刻和行上的值错开
  export function choose(i) { if (closing || L[i].off) return; to = i; a1 = i * h - ro; ck.set(i); hl.set(i); at.set(i); if (L[i].value !== value) onchange?.(L[i].value); close(); }
  // a0、a1 是当前项、新选的那项离菜单上沿多远：在里面滚的时候菜单不动，选定以后才朝新的那一项挪
  const ro = $derived(clamp(roll.v, 0, most)), pin = $derived(to === v0 ? a0 : lerp(a0, a1, (at.v - v0) / (to - v0))), y = $derived(-lerp(0, P + pin, k) + shift * k);
  // 触屏：选项放不下时用手指推着滚，松手带着速度走一段；推过了就不算点选
  let y0 = null, r0 = 0, moved = false;
  const lift = () => { if (y0 !== null && moved) roll.release(clamp(roll.v + roll.vel * .22, 0, most)); y0 = null; };
  const hand = {
    onpointerdown(e) { moved = false; if (e.pointerType === 'mouse' || !most) return; y0 = e.clientY; r0 = ro; roll.jump(r0); },
    onpointermove(e) { if (y0 === null) return; if (!moved) { if (Math.abs(e.clientY - y0) < 8) return; moved = true; y0 = e.clientY; el.setPointerCapture(e.pointerId); } roll.drag(clamp(r0 + y0 - e.clientY, 0, most), e.timeStamp); },
    onpointerup: lift, onpointercancel: lift,
  };
  const see = (i) => { foc = i; hl.set(i); const a = i * h, z = a + h + P * 2; if (a < roll.to) roll.set(a); else if (z > roll.to + H) roll.set(z - H); };
  const walk = (d) => { let i = foc; do i += d; while (L[i]?.off); if (L[i]) see(i); };
  function key(e) {
    if (e.isComposing) return; const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (d) walk(d); else if (e.key === 'Home') { foc = -1; walk(1); } else if (e.key === 'End') { foc = L.length; walk(-1); }
    else if (e.key === 'Enter' || e.key === ' ') choose(foc); else if (e.key === 'Tab') close();
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { typed = e.timeStamp - typedAt > 700 ? e.key : typed + e.key; typedAt = e.timeStamp; const i = L.findIndex((x) => !x.off && x.label.toLowerCase().startsWith(typed.toLowerCase())); if (i < 0) return; see(i); } else return;
    if (e.key !== 'Tab') e.preventDefault();
  }
</script>
<div class="lk-mn" bind:this={el} role="listbox" aria-label={label} aria-activedescendant="{uid}-{foc}" tabindex="-1" onkeydown={key} onwheel={(e) => { if (!most) return; e.preventDefault(); roll.jump(clamp(roll.v + e.deltaY, 0, most)); }} {...hand} style:height="{lerp(h, H, k)}px" style:margin-top="{-h / 2}px" style:transform="translateY({y}px)" style:opacity={clamp(o.v * 14)}>
  <div class="lk-mi" style:transform="translateY({lerp(-at.v * h, P - ro, k)}px)">
    <i class="lk-mh" style:transform="translateY({hl.v * h}px)" style:height="{h}px" style:opacity={k}></i>
    {#each L as p, i (p.value)}<button type="button" role="option" id="{uid}-{i}" aria-selected={p.value === value} aria-disabled={p.off ? 'true' : null} title={p.off || p.desc || null} style:height="{h}px" tabindex="-1" onpointerenter={() => { if (!p.off) { foc = i; hl.set(i); } }} onclick={() => moved || choose(i)}>{p.label}</button>{/each}
    {#if L.some((p) => p.value === value)}<span class="lk-mc" style:transform="translateY({ck.v * h}px)" style:height="{h}px"><Ic n="check" s={15} w={1.8} /></span>{/if}<!-- 选了就做一件事的菜单没有当前项，不打勾 -->
  </div>
</div>
