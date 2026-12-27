<script>
  // 额度：一项一根，立在水面线上，黑色是还剩的，和分页扇同一个意思。旁边是读数，线下是哪一项、什么时候重置。
  // 从扇子进来时它就是那两片扇面（fly）：左片立直成长期那一根，右片成短期那一根，其余的从短期那根底下抽出来；退回去是同一条路倒着走。
  // 这一段的样子全由 fly.p 定，没有自己的时间；数变了、不从扇子进来时那一下长出来，由这里的弹簧推
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { useLook, usePage } from './context.svelte.js';
  import { between, draw, leftPct, onFan, rib, win } from './leaf.js';
  import { INK, LAY, PUSH, Spring, TEXT, clamp, lerp } from './motion.svelte.js';
  /**
   * cols：[{ id, label, group 几项归一组时的组名, left 还剩几成（0 到 1，不知道给 null）, note 线下第二行, word 不写百分数、改写这个（「不限」）, low 快用完了，
   *   role：long、short，扇子左片、右片变成哪一根，各至多一根 }]。一项都没有、又是从扇子进来的，先立着扇子上的那两个数，读到了再换
   * fly：{ p 走到几成, y 水面线此刻多高, bay 扇子上那一家此刻的样子（Fan 的 bay()）}，不在这一段里给 null
   * calm 水面到位了；grow=false 不演长出来那一下（上一页已经有同一张图）；stale 只有旧数据，整张变淡；line=false：水面线由外面画。W、pad、Y 放在 Page 里就不用给
   */
  let { cols, fly = null, calm = true, grow = true, stale = false, line = true, label = '', W: w0 = undefined, pad: pad0 = undefined, Y: y0 = undefined } = $props();
  const lk = useLook(), pg = usePage(), W = $derived(w0 ?? pg.W), pad = $derived(pad0 ?? pg.pad ?? 20), Y = $derived(y0 ?? pg.Y ?? 318), k = $derived(lk.phone ? 1 : 0);

  // ── 有哪几根 ── 还没读到时用扇子上的数顶着，左右两根的位置和读到以后一样，不会换来换去
  let seed = $state.raw(/** @type {{ long: number, short: number } | null} */ (null));
  $effect.pre(() => { const b = fly?.bay; if (b && !cols.length) untrack(() => { seed ??= { long: b.long, short: b.short }; }); });
  const bars = $derived(cols.length || !seed ? cols : [{ id: '~long', role: 'long', left: seed.long }, { id: '~short', role: 'short', left: seed.short }]);
  const groups = $derived(cols.map((c, i) => (c.group && c.group !== cols[i - 1]?.group ? { i, g: c.group } : null)).filter(Boolean));

  // ── 弹簧 ── v 还剩几成，up 长出来几成，say 字出来几成。长期、短期那两根按 role 记，顶着的换成读到的还是同一根
  const sp = $state.raw({}), key = (c) => c.role || c.id, slots = new Spring(untrack(() => Math.max(3, bars.length)), { ...PUSH, eps: .002 });
  let entered = $state(untrack(() => !!fly || !grow));
  const mk = (c) => { const here = untrack(() => entered && (!fly || fly.p < .3)) && !had; return { v: new Spring(c.left ?? 0, { ...INK, eps: .002 }), up: new Spring(here ? 1 : 0, LAY), say: new Spring(here && !seed ? 1 : 0, TEXT) }; };
  let had = false;   // 已经画过一回：之后才来的几根从水面线长出来
  const at = (c) => (sp[key(c)] ??= mk(c));
  untrack(() => bars.forEach(at));
  $effect.pre(() => { const L = bars.map((c) => [c, c.left ?? 0]), go = entered; untrack(() => {
    for (const [c, left] of L) { const s = at(c); if (s.v.to !== left) s.v.set(left); if (go) { if (s.up.to !== 1) s.up.set(1); if (cols.length && s.say.to !== 1) s.say.set(1); } }
    if (L.length) { const n = Math.max(3, L.length); if (!had) slots.jump(n); else if (slots.to !== n) slots.set(n); had = true; }
  }); });
  // 不从扇子进来的：等水面到位，从左到右依次长出来
  $effect(() => { if (calm && !entered && cols.length) untrack(() => { cols.forEach((c, i) => { const s = at(c); s.up.set(1, { delay: 40 + i * 55 }); s.say.set(1, { delay: 260 + i * 55 }); }); entered = true; }); });

  // ── 摆在哪 ── 格子窄了，柱子和读数一起收小
  const gap = $derived([24, 10][k]), cell = $derived(Math.max(0, Math.min((W - pad * 2 - gap * (slots.v - 1)) / slots.v, 250))), size = $derived(cell >= 150 ? 0 : cell >= 96 ? 1 : 2), B = $derived([46, 32, 22][size]), H = $derived([158, 112][k]);
  const left = (i) => pad + i * (cell + gap);
  const stand = (i, y) => ({ x: left(i) + B / 2, y, q: Math.PI / 2, w: B, h: H, k: 0, fan: 0, cut: [7, 5, 4][size], ga: 0, gb: 0, gi: -.4, o: [4.5, 3.5, 3][size], i: 0 });
  const y = $derived(fly?.y ?? Y);
  const leaves = $derived.by(() => {
    const out = [], b = fly && fly.p < 1 ? fly.bay : null, p = fly?.p ?? 1, L = bars.findIndex((c) => c.role === 'long'), S = bars.findIndex((c) => c.role === 'short'), lands = [L < 0 ? S : L, S < 0 ? L : S].map((i) => Math.max(0, i));
    let under = null, n = 0;
    if (b && bars.length) for (const s of [0, 1]) {
      const c = bars[lands[s]], one = lands[0] === lands[1], late = one ? 0 : s, shape = between(onFan(b, s, y), stand(lands[s], y), win(p, .02 + late * .05, .88 + late * .06), win(p, .02 + late * .03, .8 + late * .06));
      shape.y -= Math.sin(Math.PI * win(p, .02 + late * .05, .88 + late * .06)) * [14, 10][k];
      const v = lerp(s ? b.short : b.long, clamp(at(c).v.v), win(p, .3, .92)), melt = win(p, .04, .4);
      // 只有一项的（Codex 只有每周）两片落到同一处：第二片的底先淡掉，叠着才不会比别的深
      under = { id: 'fan' + s, c, shape, m: b.m, v, o: 1, pale: lerp(b.pale, .1, melt) * (one && s ? 1 - win(p, .1, .7) : 1), z: 1 - melt, rib: { len: b.rA - b.g / 2 - b.r0, gap: b.g, o: lerp(b.pale, 1, b.ink) } }; out.push(under);
    }
    bars.forEach((c, i) => {
      if (under && lands.includes(i)) return;
      const s = at(c), up = clamp(s.up.v), v = clamp(s.v.v); if (up < .004) return;
      if (!under) { out.push({ id: key(c), c, shape: { ...stand(i, y), h: H * up }, m: 1, v, o: 1, pale: .1 }); return; }
      const w = win(p, .36 + n++ * .06, .97), shape = between(under.shape, stand(i, y), w); shape.h *= up;
      out.unshift({ id: key(c), c, shape, m: under.m, v: lerp(under.v, v, win(p, .42, .96)), o: win(p, .3, .4), pale: .1 });
    });
    return out;
  });
  // 日期中间不折行（U+2060 不占宽，只管连住两边）
  // 退到那里才变色，不能数一变就先变
  const hot = (l) => !!l.c.low && l.v <= (l.c.left ?? 0) + .03;
  const read = (c) => leftPct(leaves.findLast((l) => l.c === c)?.v ?? c.left ?? 0), show = (c, i) => win(fly?.p ?? 1, .8 + i * .035, .92 + i * .025) * clamp(at(c).say.v);
  const named = (c) => t('{name}剩余', { name: c.label }).replace(/(\w)(?=剩)/, '$1 ');   // 「Fable 剩余」：西文和中文之间空一格
</script>

{#if W}
<div class="lk-fan lk-qk" data-size={size} class:old={stale} style:height="{Y + [74, 66][k] + (groups.length ? 22 : 0) + (size > 1 ? 14 : 0)}px" role="group" aria-label={label || t('剩余额度')}>
  <svg class="lk-draw" width={W} height={Y + 4} aria-hidden="true">
    {#each leaves as l (l.id)}<g opacity={l.o}>
      <path d={draw(l.shape, l.m, 1)} class="lk-fk" opacity={l.pale} />
      {#if l.v > .003}<path d={draw(l.shape, l.m, l.v)} class="lk-fk" class:hot={hot(l)} />{/if}
      {#if l.z > .01}<path d={rib(l.shape, l.m, l.rib.len, l.rib.gap, l.z)} class="lk-fk" class:hot={hot(l)} opacity={l.rib.o} />{/if}
    </g>{/each}
    {#if line}<path d="M0 {Y}H{W}" class="lk-wl" />{/if}
  </svg>
  <div class="lk-qkt" style:transform="translateY({y}px)">
    {#each cols as c, i (c.id)}
      <div class:low={c.low} style:left="{left(i)}px" style:width="{cell}px" style:opacity={show(c, i)} role="img" aria-label={[[c.group, named(c)].filter(Boolean).join(' ') + ' ' + (c.word || (c.left === null ? t('无数据') : leftPct(c.left) + '%')), c.note].filter(Boolean).join(t('，'))}>
        <b class:w={c.word} style:left="{B + [14, 9, 6][size]}px">{#if c.word}{c.word}{:else if c.left === null}—{:else}{read(c)}<i>%</i>{/if}</b>
        <span style:top="{(groups.length ? 34 : 12)}px">{named(c)}{#if c.note}<em>{c.note.replaceAll('-', '-\u2060')}</em>{/if}</span>
      </div>
    {/each}
    {#each groups as g (g.i)}<u style:left="{left(g.i)}px" style:opacity={show(cols[g.i], g.i)} aria-hidden="true">{g.g}</u>{/each}
  </div>
</div>
{/if}
