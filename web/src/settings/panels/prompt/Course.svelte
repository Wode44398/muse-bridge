<script>
  // 一道石梁：发出去的说明从左到右铺开，一段一块，长短就是 token 数，花纹是来源。关掉的一段收到没有，让出来的长度留成一根细线。
  // 指着哪一块，那一块留墨、其余退开，名字写在上面；点一下去看它。长短、浓淡、比例都由弹簧推，换预设途中也能掉头。
  import { onDestroy, untrack } from 'svelte';
  import { INK, SHAPE, SOFT, Spring, clamp, textWidth, useLook } from '../../ui.js';
  import { srcKey } from './labels.js';
  let { segs, full, hot = null, onhot, onpick } = $props();
  const lk = useLook(), uid = $props.id(), GAP = 2, WIDE = 8, H = $derived(lk.phone ? 18 : 20), TOP = 24;
  let W = $state(0), box = $state();
  // 摆好以后才出现的一段从零长起
  let born = false;
  const sp = new Map(), scale = new Spring(untrack(() => full), { ...SOFT, eps: .5 }), lift = new Spring(0, SHAPE);
  const of = (s) => { let x = sp.get(s.id); if (!x) sp.set(s.id, (x = { w: new Spring(s.on && !born ? s.tok : 0, { ...SOFT, eps: .4 }), o: new Spring(1, { ...SHAPE, eps: .004 }) })); return x; };
  untrack(() => segs.forEach(of)); born = true;
  // 途中掉头：换软一档的弹簧，先慢下来再往回走，不在一帧里反向
  const push = (q, to) => { if (q.to !== to) q.set(to, { o: { ...(q.vel * (to - q.v) < 0 ? INK : SOFT), eps: q.eps } }); };
  $effect(() => { const L = segs.map((s) => [s, s.on ? s.tok : 0]), f = full; untrack(() => { for (const [s, w] of L) { const x = of(s); push(x.w, w); } push(scale, f); }); });
  const lit = (s, h) => !h || s.id === h || 'g:' + s.group === h || srcKey(s.src) === h;
  $effect(() => { const h = hot, L = segs; untrack(() => { for (const s of L) { const x = of(s), o = lit(s, h) ? 1 : .24; if (x.o.to !== o) x.o.set(o); } }); });

  // 段与段之间的缝跟着段一起收放；四种来源之间宽一档
  const wide = (a, b) => b && a.part !== b.part && a.part !== 'fix';
  const fill = (src) => (src === 'bridge' ? `url(#${uid}h)` : src === 'local' ? `url(#${uid}d)` : 'var(--lk-ink)'), veil = (src) => src === 'bridge' || src === 'local';
  const bars = $derived.by(() => {
    const room = Math.max(0, W - (segs.length - 4) * GAP - 3 * WIDE), k = room / Math.max(1, scale.v); let x = 0;
    return segs.map((s, i) => { const q = of(s), w = Math.max(0, q.w.v) * k, g = wide(s, segs[i + 1]) ? WIDE : GAP, b = { s, x, w, o: q.o.v }; x += w + g * clamp(w / 3); return b; });
  });
  const end = $derived(bars.reduce((n, b) => (b.w > .5 ? b.x + b.w : n), 0));

  // 指着的那一块：名字在上面，离开以后留到淡完
  const one = $derived(bars.find((b) => b.s.id === hot && b.w > .5)); let last = $state.raw(null);
  $effect(() => { const b = one; untrack(() => { if (b) last = b.s.id; lift.set(b ? 1 : 0); }); });
  const tag = $derived.by(() => { const b = bars.find((x) => x.s.id === last); if (!b) return null; const n = String(b.s.tok), w = textWidth(b.s.label, 13, 500) + 8 + textWidth(n, 13, 400) + 4; return { name: b.s.label, n, x: clamp(b.x + b.w / 2 - w / 2, 0, Math.max(0, W - w)) }; });

  const hit = (e) => { const x = e.clientX - box.getBoundingClientRect().left; let best = null, d = 1e9; for (const b of bars) { if (b.w < .5) continue; const q = x < b.x ? b.x - x : x > b.x + b.w ? x - b.x - b.w : 0; if (q < d) { d = q; best = b; } } return d < 24 ? best.s.id : null; };
  // 触屏：按住左右滑，松手不跳；只点一下才去看
  let from = null, slid = false;
  const hand = {
    onpointerdown(e) { from = e.clientX; slid = false; if (e.pointerType !== 'mouse') onhot?.(hit(e)); },
    onpointermove(e) { if (e.pointerType !== 'mouse' && from === null) return; if (from !== null && Math.abs(e.clientX - from) > 6) slid = true; onhot?.(hit(e)); },
    onpointerup(e) { from = null; if (e.pointerType !== 'mouse') setTimeout(() => onhot?.(null), 900); },
    onpointercancel() { from = null; onhot?.(null); }, onpointerleave(e) { if (e.pointerType === 'mouse') onhot?.(null); },
    onclick(e) { if (slid) return; const id = hit(e); if (id) onpick?.(id); },
  };
  onDestroy(() => { for (const x of sp.values()) { x.w.jump(x.w.v); x.o.jump(x.o.v); } });
</script>

<!-- 每一段在下面都有自己的一行可以点，这里只给指针用；读屏念合计 -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="c" bind:clientWidth={W} bind:this={box} style:height="{TOP + H + 6}px" {...hand}>
  {#if W}<svg width={W} height={TOP + H + 6} aria-hidden="true">
    <defs><pattern id="{uid}h" width="3.6" height="3.6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.5" height="3.6" fill="var(--lk-ink)" /></pattern><pattern id="{uid}d" width="4" height="4" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".95" fill="var(--lk-ink)" /></pattern></defs>
    {#if W - end > 6}<line x1={end + (end ? 4 : 0)} x2={W} y1={TOP + H / 2} y2={TOP + H / 2} stroke="var(--lk-ink)" stroke-opacity=".3" />{/if}
    {#each bars as b (b.s.id)}{#if b.w > .05}<g opacity={b.o}>
      {#if b.s.src === 'custom' && b.w > 2.6}<rect x={b.x + .65} y={TOP + .65} width={b.w - 1.3} height={H - 1.3} rx="1.6" fill="none" stroke="var(--lk-ink)" stroke-width="1.3" />
      {:else}<rect x={b.x} y={TOP} width={b.w} height={H} rx={Math.min(2, b.w / 2)} fill={fill(b.s.src)} />{#if veil(b.s.src)}<rect x={b.x} y={TOP} width={b.w} height={H} rx={Math.min(2, b.w / 2)} fill="var(--lk-ink)" opacity=".16" />{/if}{/if}</g>{/if}{/each}
  </svg>{/if}
  {#if tag}<span class="t" style:transform="translateX({tag.x.toFixed(1)}px)" style:opacity={clamp(lift.v)}><b>{tag.name}</b>{tag.n}</span>{/if}
</div>

<style>
  .c { position: relative; cursor: pointer; touch-action: pan-y; }
  svg { display: block; overflow: visible; }
  .t { position: absolute; left: 0; top: 0; font-size: 13px; line-height: 18px; color: var(--lk-ink2); white-space: nowrap; pointer-events: none; font-variant-numeric: tabular-nums; }
  .t b { font-weight: 500; color: var(--lk-ink); margin-right: 8px; }
</style>
