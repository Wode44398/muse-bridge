<script>
  // 分页扇（设置根页）：几个分页合成一把扇，各家的标立在扇沿外。一家两片：左片是长期额度，右片是接下来几小时里能用的，黑色是还剩的，从扇柄往外铺。
  // 一片对一根柄。剩不到一成时那片和它的柄一起转琥珀：用光了扇面是空的，柄还亮着。家与家之间的缝比一家里两片之间的宽，看得出哪两片是一对。
  // 没在用的（关闭、未登录、未安装）和还没读到的，在自己那一格里收拢成一柄；要人去处理的是琥珀色。
  // 画面上不写字：是谁看标，多少看图，名字和数念给读屏。手指沿扇面滑，指下那一家抽出来，松手进去
  // 打开一家时可以由外面接着演（sel、p）：那一家留在原处，交给 Quota 立成几根；别家往水面以下转，边转边淡
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.js';
  import Mark, { FIT } from './Mark.svelte';
  import { useLook, usePage } from './context.svelte.js';
  import { ARC, HOLE, REACH, SWEEP, blade, fill, spread } from './fan.js';
  import { SLOP } from './gesture.js';
  import { win } from './leaf.js';
  import { INK, SPRING, Spring, UNFOLD, clamp, lerp } from './motion.svelte.js';
  import { STATE } from './states.js';
  /**
   * items：[{ id, name, long、short 长期与短期还剩几成（0 到 1；没有上限的给 1，不知道给 null），note 不念数、改念这一句（几个模型、为什么没在用），
   *   st 哪种状态，名字同 states.js，不给就是在用；tone 是 warn 的要人去处理；loading 还没读到 }]。
   * stale 只有旧数据：墨全退，只剩淡影。W、pad、Y 放在 Page 里就不用给；Y 是水面线，扇轴立在上面；line=false：水面线由外面的 Shore 画
   * sel 正打开哪一家、p 走到几成（0 到 1）；hold 那一家要变成额度，不跟着别家退；away 它的扇面、flown 它的标已经由那一页接着画，这里不再画
   */
  let { items, stale = false, W: w0 = undefined, pad: pad0 = undefined, Y: y0 = undefined, line = true, sel = '', p: go = 0, hold = false, away = false, flown = false, onopen } = $props();
  const lk = useLook(), pg = usePage(), k = $derived(lk.phone ? 1 : 0), W = $derived(w0 ?? pg.W), pad = $derived(pad0 ?? pg.pad ?? 20), Y = $derived(y0 ?? pg.Y ?? 226), cx = $derived(W / 2);
  const size = $derived([36, 27][k]);
  // 宽版的页头浮在左上角：标要么在它右边，要么在它下面，放不下就把整把扇缩小一圈。留多宽、多高同 Bridge 的 clearTop
  const R = $derived.by(() => {
    let r = Math.max(20, Math.min((W - pad * 2) / 2 / REACH, Y - size - [40, 12][k])); if (lk.phone) return r;
    const clear = (_, i) => { const q = r + size / 2 + 10, m = (Math.PI - SWEEP) / 2 + ((i + .5) / items.length) * SWEEP; return cx - q * Math.cos(m) - size / 2 >= pad + 250 || Y - q * Math.sin(m) - size / 2 >= (pg.hd ?? 28) + 72; };
    while (r > 60 && !items.every(clear)) r -= 2; return r;
  });
  // 粗细都跟着扇子大小走，按手机上那把（半径 187）定
  const u = $derived(R / 187), g = $derived(Math.max(1, u * 1.8)), G = $derived(Math.max(g, u * 4.4)), rA = $derived(R * ARC), r0 = $derived(R * HOLE), LEAF = $derived({ o: u * 4, i: u * 2.4, cut: true }), RIB = $derived({ o: u * 2, i: u * 2, tip: 1.1 });

  // ── 弹簧 ── 一家一组。s 是墨在不在，o 是开合，d 是抽出来多少，dim 是给别家让开时淡到几成
  const SIDES = ['long', 'short'], LOW = .1, FOLD = .2, SETTLE = 760;   // FOLD：合拢后占自己那一格的几成。格子不让给别家，标始终在自己那一段上面
  const using = (a) => !!(STATE[a.st ?? 'running'] ?? {}).solid, live = (a) => !stale && !a.loading && using(a), level = (a, s) => (live(a) ? clamp(a[s] ?? 0) : 0), known = (a, s) => typeof a[s] === 'number', asks = (a) => !a.loading && !using(a) && a.tone === 'warn';
  const sp = $state.raw({}), whole = new Spring(1, UNFOLD), at = (a) => (sp[a.id] ??= { long: new Spring(level(a, 'long'), INK), short: new Spring(level(a, 'short'), INK), o: new Spring(a.loading || !using(a) ? 0 : 1, INK), s: new Spring(live(a) ? 1 : 0, INK), up: new Spring(1, SPRING.glide), wait: !!a.loading, d: new Spring(0, SPRING.crisp), dim: new Spring(1, { ...SPRING.crisp, eps: .004 }) });
  untrack(() => items.forEach(at));
  $effect.pre(() => { const L = items.map((a) => [a, level(a, 'long'), level(a, 'short'), a.loading || !using(a) ? 0 : 1, live(a) ? 1 : 0]); untrack(() => { for (const [a, long, short, o, s] of L) {
    const p = at(a), to = { long, short }, late = p.wait && !a.loading && !!s, go = (key, v, delay = 0) => { if (p[key].to !== v) p[key].set(v, { delay }); };   // 刚读到：先开扇，墨晚一步退到此刻
    p.wait = !!a.loading; go('o', o); go('s', s);
    if (using(a)) for (const x of SIDES) { if (late && known(a, x)) p[x].jump(1); go(x, to[x], late ? 520 : 0); }   // 关掉的那家墨原地淡掉，不往回退：一边退一边合拢，边缘会来回跳
  } }); });
  /** 进场：从合拢的一柄往两边甩开，开出来是满墨，再退到此刻还剩的 */
  export function enter() {
    whole.jump(0); whole.set(1, { delay: 60 });
    items.forEach((a, i) => { const p = at(a); p.up.jump(0); p.up.set(1, { delay: 360 + i * 45 }); if (live(a)) SIDES.forEach((x, j) => { if (!known(a, x)) return; p[x].jump(1); p[x].set(level(a, x), { delay: SETTLE + i * 50 + j * 25 }); }); });
  }
  // 墨退到那里才变色，不能数一变就先变
  const low = (a, x) => live(a) && known(a, x) && a[x] <= LOW && at(a)[x].v <= LOW + .012;

  // ── 每一家在哪 ── 一家左右各半，总数靠近十片
  const per = $derived(Math.max(1, Math.round(5 / Math.max(1, items.length))) * 2), B = $derived(spread(per * items.length || 1, SWEEP, whole.v));
  const seat = $derived(items.findIndex((a) => a.id === sel)), turn = $derived(seat < 0 ? 0 : clamp(go)), fade = $derived(1 - win(turn, .02, .56));
  // 左边的一半往左、右边的一半往右，整体转下去。不能收拢着退：片叠着片，中间的缝会在一帧里突然没了；也不能再套一层缓动，一帧跨十几度看着频闪
  const sink = (I, i) => { if (!turn || (hold && i === seat)) return I; const d = (i < seat ? -(B[seat * per - 1]?.b ?? 0) : Math.PI - (B[(hold ? seat + 1 : seat) * per]?.a ?? Math.PI)) * turn; return I.map((b) => ({ a: b.a + d, b: b.b + d })); };
  const bays = $derived(items.map((a, i) => {
    const p = at(a), I0 = B.slice(i * per, i * per + per), I = sink(I0, i), from = I[0].a, till = I[per - 1].b, mid = (from + till) / 2, z = lerp(FOLD, 1, clamp(p.o.v)), h = lerp(.3, 1, z) * lerp(.2, 1, clamp(whole.v)), d = p.d.v * [7, 5][k], x = cx - d * Math.cos(mid), y = Y - d * Math.sin(mid);
    const L = I.map((b, j) => ({ a: mid + (b.a - mid) * z, b: mid + (b.b - mid) * z, s: j < per / 2 ? 'long' : 'short', g: [(j ? g : G) * h, (j < per - 1 ? g : G) * h] })), draw = (side, r1, r2, o) => L.filter((b) => !side || b.s === side).map((b) => blade(x, y, b.a, b.b, r1, r2, b.g, o)).join('');   // 缝跟着开合一起缩，不然刚甩开时缝比片还宽，像梳齿
    return { a, p, from, till, mid, home: (I0[0].a + I0[per - 1].b) / 2, seat: i === seat, draw, pale: lerp(asks(a) ? .9 : .3, .1, z), z, h };
  }));
  /** 标的正中在哪。mid 换一个角度 */
  const spot = (b, mid = b.mid) => { const s = size * (FIT[b.a.id] ?? 1), r = R + size / 2 + [10, 7][k] + (clamp(b.p.up.v) - 1) * 8 + b.p.d.v * 5; return { s, x: clamp(cx - r * Math.cos(mid), 8 + s / 2, W - 8 - s / 2), up: r * Math.sin(mid) }; };
  /** 一家此刻的样子，交给 Quota 接着画（leaf.js 的 onFan 收它）。不在扇子上的回 null @param {string} id */
  export function bay(id) { const b = bays.find((x) => x.a.id === id); if (!b || !W) return null; const z = b.z, h = b.h; return { from: b.mid + (b.from - b.mid) * z, till: b.mid + (b.till - b.mid) * z, mid: b.mid, out: b.p.d.v * [7, 5][k], long: clamp(b.p.long.v), short: clamp(b.p.short.v), ink: clamp(b.p.s.v), pale: b.pale, m: per / 2, cx, R, g: g * h, G: G * h, rA, r0, u, mark: spot(b, b.home) }; }
  const say = (a) => { const n = (v) => Math.round(v * 100); return [a.name, a.loading ? t('正在加载…') : stale ? '' : a.note || [known(a, 'long') && t('长期剩余 {n}%', { n: n(a.long) }), known(a, 'short') && t('5 小时内可用 {n}%', { n: n(a.short) })].filter(Boolean).join(t('，')) || t('无数据')].filter(Boolean).join(t('，')); };

  // ── 指着的 ── 位置算出来在哪一家。点按走 click；手指滑过一段再松手浏览器不发 click，由 pointerup 接
  const uid = $props.id();
  let root = $state(), hot = $state(null), from = null, slid = -1e9;
  // 指着的那一家可能正好被移走：别家不能一直淡着
  $effect(() => { const h = items.some((a) => a.id === hot) ? hot : null; untrack(() => { for (const id in sp) { const d = h === id ? 1 : 0, o = h && !d ? .3 : 1; if (sp[id].d.to !== d) sp[id].d.set(d); if (sp[id].dim.to !== o) sp[id].dim.set(o); } }); });
  function under(e) { const b = root.getBoundingClientRect(), dx = e.clientX - b.left - cx, dy = Y - (e.clientY - b.top), r = Math.hypot(dx, dy); if (dy < 0 || r < r0 || r > R + size + 14) return null; const q = Math.atan2(dy, -dx); return bays.find((s) => q >= s.from && q < s.till)?.a.id ?? null; }
  const touch = {
    onpointerdown(e) { if (e.button > 0) return; from = { x: e.clientX, y: e.clientY }; hot = under(e); },
    onpointermove(e) { if (from || e.pointerType === 'mouse') hot = under(e); },
    onpointerup(e) { const p = from; from = null; if (e.pointerType === 'mouse') return; hot = null; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) { slid = e.timeStamp; const id = under(e); if (id) onopen?.(id); } },
    onpointercancel() { from = null; hot = null; }, onpointerleave() { from = null; hot = null; },
    onclick(e) { if (e.timeStamp - slid < 500) return; const id = e.target.closest?.('[data-fan]')?.dataset.fan ?? under(e); if (id) onopen?.(id); },
  };
</script>

{#if items.length && W}
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="lk-fan" class:hand={hot} bind:this={root} style:height="{Y + [22, 10][k]}px" {...touch}>
  <svg class="lk-draw" width={W} height={Y + 4} aria-hidden="true">
    {#if turn}<clipPath id={uid}><rect x={-W} y={Y - 2000} width={W * 3} height="2000" /></clipPath>{/if}
    <g clip-path={turn ? `url(#${uid})` : null}>{#each bays as b (b.a.id)}{#if !(b.seat && away)}<g opacity={clamp(b.p.dim.v) * (b.seat && hold ? 1 : fade)}>
      <path d={b.draw('', rA + g / 2, R, LEAF)} class="lk-fk" class:hot={asks(b.a)} opacity={b.pale} />
      {#each SIDES as s (s)}{@const v = clamp(b.p[s].v)}
        {#if v > .003 && b.p.s.v > .003}<path d={b.draw(s, rA + g / 2, fill(v, rA + g / 2, R), LEAF)} class="lk-fk" class:hot={low(b.a, s)} opacity={clamp(b.p.s.v)} />{/if}
        <path d={b.draw(s, r0, rA - g / 2, RIB)} class="lk-fk" class:hot={asks(b.a) || low(b.a, s)} opacity={lerp(b.pale, 1, clamp(b.p.s.v))} />
      {/each}
    </g>{/if}{/each}</g>
    {#if line}<path d="M0 {Y}H{W}" class="lk-wl" />{/if}
  </svg>
  {#each bays as b (b.a.id)}{@const m = spot(b)}
    <button type="button" class="lk-fmk" data-fan={b.a.id} aria-label={say(b.a)} onfocus={(e) => { if (e.currentTarget.matches(':focus-visible')) hot = b.a.id; }} onblur={() => { hot = null; }} style:transform="translate({m.x - m.s / 2}px,{Y - m.up - m.s / 2}px)" style:opacity={clamp(b.p.up.v) * lerp(b.a.loading ? 1 : .45, 1, b.z) * clamp(b.p.dim.v) * (b.seat && flown ? 0 : 1 - win(turn, 0, .3))}><Mark id={b.a.id} s={m.s} alt={false} /></button>
  {/each}
</div>
{/if}
