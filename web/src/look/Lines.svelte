<script>
  // 线路圈。几条线路是同一座门洞上的几圈券：左脚是此设备，右脚是服务器，半径是延迟（对数尺，刻度就在右边的水面上）。
  // 每圈 48 块石头是近 24 小时，每块半小时，断过的那块换成一个红点；正在用的那圈是实的、有倒影，拱与倒影合成满月就是已连通。
  // 没有记录的时段（服务器刚启动、停着）只有一道细线，不画成断开，也不画成通着；局域网不记通断，正在用时是一整道。
  // 切换全由属性推出来：active 换了就从旧的一圈走到新的一圈，旧的那条标了 down 就先收成红点。
  import { untrack } from 'svelte';
  import { t, tc } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  import Roll from './Roll.svelte';
  import { useLook, usePage } from './context.svelte.js';
  import { beads, circles, dots, even, half, hollow, latency, lower, ripples, runs, span, stones } from './geom.js';
  import { hover } from './gesture.js';
  import { textWidth } from './measure.js';
  import { PUSH as OUT, INK, LAY, SOFT, SPRING, Spring, WATER, clamp, lerp } from './motion.svelte.js';
  /** lines：[{ id, host, ms, lan, down, gaps: Set（0 到 47，47 是此刻）, blank: Set（没有记录的格子） }]，都要有 ms；me 此设备的图标与名字；line=false 水面线由外面的岸画；W、Y 放在 Page 里就不用给 */
  let { lines, active, W: w0 = undefined, Y: y0 = undefined, me = null, hot = $bindable(null), height = $bindable(0), line = true, onpick = undefined } = $props();
  const lk = useLook(), pg = usePage(), phone = $derived(lk.phone), W = $derived(w0 ?? pg.W), Y = $derived(y0 ?? pg.Y ?? (phone ? 292 : 318)), cx = $derived(W / 2), J48 = even(48), thick = $derived(phone ? 6 : 8), thin = $derived(phone ? 4 : 5);
  const r1 = $derived(latency(phone).ends[1]), rad = $derived(latency(phone).of), at0 = $derived(circles(lines, phone)), rOf = (id) => at0.get(id)?.r ?? rad(10), cur = $derived(lines.find((l) => l.id === active) ?? lines[0]);
  const mk = (on, id) => ({ r: new Spring(rOf(id), { ...SOFT, eps: .05 }), ink: new Spring(on ? 1 : 0, INK), th: new Spring(on ? 1 : 0, SPRING.crisp), bk: new Spring(0, OUT), rf: new Spring(on ? 1 : 0, WATER), sc: new Spring(0, OUT), lay: new Spring(1, LAY) });
  const sp = {}, at = (id, on = false) => (sp[id] ??= mk(on, id));
  let ver = $state(0);
  untrack(() => lines.forEach((l) => { const s = at(l.id, l.id === active && !l.down); if (l.down) s.bk.jump(1); }));
  // big：水有多深；foot：两只脚站在哪一圈底下；dim：断开那一刻读数先暗下去
  const foot = new Spring(untrack(() => rOf(cur?.id)), { ...SOFT, eps: .05 }), dim = new Spring(0, OUT);
  let prev = untrack(() => active), downs = untrack(() => new Set(lines.filter((l) => l.down).map((l) => l.id))), size = '';
  $effect.pre(() => {
    const id = active, L = lines, k = W + '|' + phone; untrack(() => {
      for (const l of L) if (!sp[l.id]) { const s = at(l.id); s.lay.jump(0); s.lay.set(1); ver++; }
      for (const l of L) { const s = sp[l.id], d = !!l.down; if (d === downs.has(l.id)) continue; if (d) { downs.add(l.id); s.bk.set(1, { o: OUT }); s.sc.set(1, { o: OUT }); if (l.id === id) dim.set(1, { o: OUT }); } else { downs.delete(l.id); s.bk.set(0, { o: SPRING.glide }); if (l.id === id) { s.ink.jump(0); s.ink.set(1, { o: INK }); s.rf.jump(0); s.rf.set(1, { o: WATER, delay: 330 }); s.sc.set(0, { delay: 330, o: SPRING.glide }); dim.set(0); } } }
      for (const l of L) { const s = sp[l.id], r = rOf(l.id); if (k !== size) s.r.jump(r); else if (s.r.to !== r) s.r.set(r); }
      const to = rOf(id);
      if (id !== prev) {
        const old = sp[prev], lost = downs.has(prev), wait = lost ? 260 : 0, s = sp[id]; prev = id;
        if (old) { old.ink.set(0, { o: OUT, delay: wait }); old.th.set(0, { delay: wait }); old.sc.set(1, { o: OUT }); old.rf.set(0, { o: OUT, delay: wait }); }
        if (s) { s.ink.jump(0); s.ink.set(1, { o: INK, delay: wait }); s.th.set(1, { delay: wait }); s.sc.jump(.7); s.rf.jump(0); s.rf.set(1, { delay: wait + 330, o: WATER }); s.sc.set(0, { delay: wait + 330, o: SPRING.glide }); }
        foot.set(to, { delay: wait }); if (!lost) dim.set(0);
      } else if (k !== size) foot.jump(to); else if (foot.to !== to) foot.set(to);
      size = k;
    });
  });
  $effect(() => { if (dim.v > .97 && !downs.has(active)) untrack(() => dim.set(0, { delay: 90 })); });
  /** 进场：几圈券由里到外码起来，墨从此设备跑到服务器，倒影最后合拢 */
  export function enter() { rings.forEach((x, i) => { x.s.lay.jump(0); x.s.lay.set(1, { delay: 40 + i * 70 }); }); const s = sp[active]; if (!s || downs.has(active)) return; s.ink.jump(0); s.ink.set(1, { delay: 420, o: INK }); s.rf.jump(0); s.rf.set(1, { delay: 760, o: WATER }); }
  const rings = $derived.by(() => {
    ver; const a = lines.map((l) => { const s = sp[l.id]; if (!s) return null; const off = l.gaps ?? new Set(), none = l.blank ?? new Set(); return { l, s, r: s.r.v, t: lerp(thin, thick, clamp(s.th.v, 0, 1.15)), off: none.size ? new Set([...off, ...none]) : off, none: runs(none, 48), lost: [...off].map((i) => (J48[i] + J48[i + 1]) / 2) }; }).filter(Boolean).sort((p, q) => p.r - q.r);
    // 名字写在券顶外面，放不下写到里面，两圈之间只放一个；正在用的先挑，其余从外往里。都放不下的不写，下面的名单里有
    const taken = new Set(), em = phone ? 9 : 10, bow = (r, hw) => r - Math.sqrt(Math.max(0, r * r - hw * hw));   // bow：弧线在字的两端比拱顶低多少
    for (const i of [...a.keys()].reverse().sort((p, q) => (a[q].l.id === active) - (a[p].l.id === active))) {
      const x = a[i], hw = (textWidth(x.l.host, phone ? 11 : 12) + (x.l.down ? 44 : 0)) / 2, out = a[i + 1], sag = bow(x.r, hw), low = x.r - thick / 2 - sag - em - 7;
      if (!taken.has(i + 1) && (!out || out.r - thick / 2 - bow(out.r, hw) >= x.r + x.t / 2 + em + 9)) { x.ly = Y - x.r - x.t / 2 - 7; taken.add(i + 1); }
      else if (!taken.has(i) && low >= (i ? a[i - 1].r + thick / 2 : phone ? 48 : 70)) { x.ly = Y - x.r + thick / 2 + sag + em + 2; taken.add(i); }
      else x.ly = null;
    }
    return a;
  });
  const H = $derived(Y + foot.v + 34); $effect(() => { const h = H; untrack(() => (height = h)); });
  // 圈大到两边放不下时，顺着月亮的边往下让，不压在水纹上
  const mine = $derived(me?.label ?? (phone ? tc('线路', '此手机') : t('此电脑'))), wing = $derived(Math.max(phone ? 27 : 32, textWidth(mine, phone ? 11 : 12) / 2 + 10));
  const shore = $derived.by(() => { const x = cx - foot.v - wing, min = Math.max(24, wing - 6), room = cx - min - wing + 4; return x >= min ? { x, y: Y + 11 } : { x: min, y: Y + 11 + Math.sqrt(Math.max(0, foot.v * foot.v - room * room)) }; });
  /** 刻度上的数压在哪一圈石头底下就不写；局域网那圈是点线，不挡字，正在用时是实的 */
  const clearOf = (m) => { const b = cx + rad(m) - 3, a = b - (m === 100 ? 24 : 17); return !rings.some((x) => (!x.l.lan || x.s.ink.v > .5) && cx + x.r + x.t / 2 > a && cx + x.r - x.t / 2 < b); };
  const ticks = $derived(Array.from({ length: 28 }, (_, i) => { const m = (i % 9) + 1, r = rad(m * 10 ** Math.floor(i / 9)); return `M${(cx + r).toFixed(2)} ${Y}v${m === 1 ? -7 : -3.5}`; }).join('')), wide = $derived(!phone && cx + r1 + 60 <= W);
  const said = $derived(cur ? (cur.down ? t('{host} 已断开', { host: cur.host }) : t('当前线路 {host}，延迟 {n} 毫秒', { host: cur.host, n: cur.ms })) : '');
</script>

<div class="lk-lines" style:height="{H}px">
  <svg class="lk-draw" width={W} height={H} role="img" aria-label={said}>
    <path d={ticks} class="lk-tk" />
    {#each wide ? [10, 100, 1000] : [10, 100] as m (m)}{#if m === 1000 || clearOf(m)}<text x={cx + rad(m) + (m === 1000 ? 6 : -5)} y={Y - 7} class="lk-ax" text-anchor={m === 1000 ? 'start' : 'end'}>{m}{m === 1000 ? ' ms' : ''}</text>{/if}{/each}
    {#each rings as x (x.l.id)}
      {@const s = x.s}{@const br = clamp(s.bk.v * 1.5)}{@const ri = x.r - x.t / 2}{@const ro = x.r + x.t / 2}
      <g class="lk-bay" class:off={hot && hot !== x.l.id && rings.some((r) => r.l.id === hot)}>
        {#if s.rf.v > .004 && s.sc.v < .99}
          <path d={lower(cx, Y, ro)} class="lk-moon" opacity={.2 * clamp(s.rf.v) * (1 - clamp(s.sc.v))} />
          {#each ripples(cx, Y, ro, clamp(s.rf.v), { scatter: clamp(s.sc.v) }) as p (p.i)}<path d={p.d} class="lk-rip" stroke-width={p.w} opacity={p.o} />{/each}
        {/if}
        {#if x.l.lan}<path d={half(cx, Y, x.r)} class="lk-dk dot" opacity={clamp(s.lay.v * 1.4 - .4)} />{/if}
        {#if !x.l.lan || s.ink.v > .004}
          {#if br < 1}<g opacity={1 - br}>
            {#if s.ink.v < .995 && !x.l.lan}<path d={hollow(cx, Y, ri, ro, J48, { lay: clamp(s.lay.v), gone: x.none.length || s.lay.v > .999 ? x.off : null })} class="lk-ln" stroke-width={phone ? .7 : .85} opacity={.66 * (1 - clamp(s.ink.v)) * (x.none.length ? clamp(s.lay.v * 1.4 - .4) : 1)} />{/if}
            {#each x.none as [i, j] (i)}<path d={span(cx, Y, x.r, J48[i], J48[j])} class="lk-ln" stroke-width={lerp(phone ? .7 : .85, phone ? 1.6 : 2, clamp(s.ink.v))} opacity={clamp(s.lay.v) * lerp(.4, 1, clamp(s.ink.v))} />{/each}
            {#if s.ink.v > .004}<path d={stones(cx, Y, ri, ro, x.l.lan ? [0, Math.PI] : J48, { gap: phone ? 1 : 1.5, m: clamp(s.ink.v), from: 'left', gone: x.off })} class="lk-ink" />{/if}
            {#if x.lost.length}<path d={dots(cx, Y, x.r, x.lost, phone ? 1 : 1.35)} class="lk-broken" opacity={clamp(s.lay.v * 3 - 2) * .85} />{/if}
          </g>{/if}
          {#if br > 0}<path d={beads(cx, Y, ri, ro, J48, clamp(s.bk.v), phone ? 1.15 : 1.5)} class="lk-broken" opacity={br} />{/if}
        {/if}
        {#if x.ly !== null}<text x={cx} y={x.ly} class="lk-lbn" class:on={x.l.id === active} class:dn={x.l.down} text-anchor="middle" opacity={clamp(s.lay.v * 2 - 1)}>{x.l.host}{#if x.l.down}<tspan dx="7">{t('已断开')}</tspan>{/if}</text>{/if}
        <!-- 键盘走下面的线路列表，图上的点按只是捷径 --><!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events --><path d={half(cx, Y, x.r)} class="lk-rhit" use:hover={(on) => { if (on) hot = x.l.id; else if (hot === x.l.id) hot = null; }} onclick={() => onpick?.(x.l.id)} />
      </g>
    {/each}
    {#if line}<path d="M0 {Y}H{W}" class="lk-wl" />{/if}
  </svg>
  {#if cur}<!-- 延迟只有几毫秒时门洞很小，读数跟着收，不压到券上 --><div class="lk-now" style:opacity={1 - .72 * clamp(dim.v)} style:transform="scale({clamp((foot.v - thick) / (phone ? 44 : 64), .6, 1).toFixed(3)})" style:transform-origin="50% calc(100% + 12px)" style:top="{Y - (phone ? 44 : 64)}px" aria-hidden="true"><Roll v={cur.ms} /><i>ms</i></div>{/if}
  <!-- 两只脚：换到哪一圈，此设备和服务器就挪到哪一圈脚下 -->
  <span class="lk-foot" style:transform="translate({shore.x}px,{shore.y}px)"><Ic n={me?.icon ?? (phone ? 'phone' : 'laptop')} s={phone ? 17 : 19} />{mine}</span>
  <span class="lk-foot" style:transform="translate({W - shore.x}px,{shore.y}px)"><Ic n="server" s={phone ? 17 : 19} />{t('服务器')}</span>
</div>
