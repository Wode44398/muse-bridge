<script>
  // 用量曲线：坐在水面线上的墨，和右边那座拱同一把尺——可见时段里最大的配额正好等于拱半径，曲线顶到拱顶就是用满。
  // 画在 <svg> 里；放进 Bridge 的 behind 就接在推近的那一孔左脚上，单独用时自己给 x1、Y、R。
  // 24 小时、7 天、30 天是真的缩放：看多长时间按倍数匀速变，刻度跟着时刻走。拖到哪一刻，at 就报那一刻的样子，由调用方交给 Bridge 的 lens。
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { useLook } from './context.svelte.js';
  import { textWidth } from './measure.js';
  import { HOLD, NOW, SOFT, SPRING, Spring, ZOOM, clamp, lerp } from './motion.svelte.js';
  import { blend, coarse, tide } from './tide.js';
  /**
   * data：{ d, w, m } 同一段历史的三种粗细（格式见 tide.js），量和 quota 同一个单位；id：量的是哪一项，换了就从旧的起伏变成新的
   * quota 此刻的配额（0＝没设上限）；draft 没保存的配额；log：[[几小时前改的, 改之前是多少], …] 由近到远
   * now 此刻（毫秒）；edge 数据停在几小时前（读取失败）；marks：[{ id, h }] 水面线上的小圈（备份）；fmt(量) 写成字
   * at（可绑定）：{ held, hours, kind: on|off|none, value, quota, ratio, u }；没在回看、数据也是新的时是 null
   */
  let { x1, Y, R, slip = 0, hi = 1, pad = 20, id = '', data, quota = 0, draft = null, log = [], span = 24, now, edge = 0, marks = [], hotMark = null, fmt = String, at = $bindable(null) } = $props();
  const lk = useLook(), uid = $props.id(), phone = $derived(lk.phone);
  const spanL = new Spring(untrack(() => Math.log(span)), ZOOM), spanV = $derived(Math.exp(spanL.v)), late = new Spring(untrack(() => edge), { ...NOW, eps: .004 }), hp = new Spring(1, SOFT), off = new Spring(0, HOLD);
  $effect(() => { const s = Math.log(span); untrack(() => (hi > .2 ? spanL.set(s) : spanL.jump(s))); });
  $effect(() => { const e = edge; untrack(() => (hi > .2 ? late.set(e) : late.jump(e))); });
  const want = $derived(draft ?? quota), quotaAt = (h) => { let v = quota; for (const [when, old] of log) if (h > when) v = old; return v; };
  const steps = $derived(quota || log.length ? [[span, quotaAt(span)], ...log.filter(([h]) => h < span).map(([h]) => h).sort((a, b) => b - a).map((h) => [h, quotaAt(h - .01)])] : []);
  const most = $derived(want || steps.length ? Math.max(want, ...steps.map((s) => s[1])) : Math.max(1e-6, ...(span > 168 ? data.m : span > 24 ? data.w : data.d).p.map((x) => x ?? 0)) / .72);
  const qm = new Spring(untrack(() => most), { ...SOFT, eps: .0004 });
  let A = $state.raw(untrack(() => data)), B = $state.raw(untrack(() => data)), qA = $state(1), idB = untrack(() => id);
  $effect.pre(() => { const d = data, k = id, to = most; untrack(() => { if (k !== idB) { A = B; qA = qm.v; B = d; idB = k; qm.jump(to); if (hi > .2) { hp.jump(0); hp.set(1); } } else { B = d; if (qm.to !== to) hi > .2 ? qm.set(to) : qm.jump(to); } }); });
  const cz = $derived(coarse(spanV)), past = (h) => blend(B, h, cz);
  const val = (h) => { const b = past(h), y = b && { v: b.v / qm.v, p: b.p / qm.v }; if (hp.v > .999) return y; const a = blend(A, h, cz); if (!a || !y) return y; return { v: lerp(a.v / qA, y.v, hp.v), p: lerp(a.p / qA, y.p, hp.v) }; };

  // ── 回看 ── off 是游标离右端多远（占可见时长的几成），松手回 0
  let held = $state(false), kind = $state('on');
  const end = $derived(1 - late.v / spanV), tau = $derived(clamp(end - off.v)), seen = $derived((1 - tau) * spanV), cut = $derived(held || off.v > .003), look = $derived(cut || edge > 0);
  // 一掠而过的那几分钟（备份时停过一下）不改字，停住才改：calm 从 0 动起来就是停够了
  const kindNow = $derived.by(() => { if (!look) return 'on'; const p = past(held ? seen : Math.max(seen, late.v)); return !p ? 'none' : p.v <= 0 ? 'off' : 'on'; }), calm = new Spring(1, HOLD);
  $effect(() => { const k = kindNow, h = held; untrack(() => { if (k === kind) { calm.jump(1); return; } if (!h) { kind = k; calm.jump(1); return; } calm.jump(0); calm.set(1, { delay: 90 }); }); });
  $effect(() => { if (calm.v > 0) untrack(() => { if (kind !== kindNow) kind = kindNow; }); });
  let lastOn = null;
  $effect(() => {
    const h = seen, p = look ? past(h) : null, q = look && h > late.v + .02 ? quotaAt(h) : want, k = kind, on = held || cut, m = most, live = look;
    untrack(() => {
      if (!live) { lastOn = null; if (at) at = null; return; }
      const here = { held: on, hours: h, kind: k, value: p?.v ?? null, quota: q, ratio: q ? q / m : 1, u: q ? (p?.v ?? 0) / q : (p?.v ?? 0) / m };
      if (p?.v > 0) lastOn = here; at = k === 'on' && !(p?.v > 0) && lastOn ? { ...lastOn, held: on } : { ...here, u: k === 'on' ? here.u : 0 };   // 字还没换时水和数也不动，免得先跌一截再换成「无记录」
    });
  });
  $effect(() => () => { at = null; });
  /** 拨到离左边 k 成的地方；null 松手 */
  export function peek(k) { if (k === null) { if (held) { held = false; off.set(0, { o: NOW }); } return; } held = true; off.set(clamp(end - k), { o: HOLD }); }
  const scrub = (e) => { const b = e.currentTarget.getBoundingClientRect(); peek(clamp((e.clientX - b.left) / b.width)); };
  const hand = {
    onpointerdown(e) { if (e.pointerType !== 'mouse') e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }, onpointermove(e) { if (e.pointerType === 'mouse' || e.buttons) scrub(e); },
    onpointerleave() { peek(null); }, onpointerup(e) { if (e.pointerType !== 'mouse') peek(null); }, onpointercancel() { peek(null); },
  };
  function key(e) { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); peek(clamp((held ? tau : end) + d / 48, 0, end)); } else if (e.key === 'Escape' && held) { e.stopPropagation(); peek(null); } }

  // ── 画 ──
  const T = $derived(hi > 0 ? tide({ x0: 0, x1, y: Y, amp: R * hi, span: spanV, edge: late.v, cursor: cut ? seen : null, val }) : null), X = (h) => x1 - (h / spanV) * x1, line = (v) => Y - R * (v / qm.v);
  const qline = $derived.by(() => {   // 配额线：平着走，在改过的那一刻错开，最后落到拱顶
    if (!steps.length) return null; let d = `M0 ${line(steps[0][1])}`; const tags = [], n = steps.length, xr = x1 + (phone ? 10 : 24) + R;
    steps.forEach(([h, v], i) => { const a = i ? X(h) : 0, b = i + 1 < n ? X(steps[i + 1][0]) : x1; if (i) d += `H${Math.max(0, a)}V${line(v)}`; if (b - Math.max(a, pad) > (phone ? 42 : 52)) tags.push({ x: i ? Math.max(a + 7, pad) : pad, y: line(v) - 7, t: fmt(v), i }); });
    const same = want === quota; return { d: d + `H${same ? xr : x1}`, next: same ? '' : `M${x1} ${line(quota)}V${line(want)}H${xr}`, tags };
  });
  const p2 = (n) => String(n).padStart(2, '0'), md = (d) => `${p2(d.getMonth() + 1)}-${p2(d.getDate())}`, clock = (h) => { const d = new Date(Math.round((now - h * 36e5) / 3e5) * 3e5); return span <= 24 ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : `${md(d)} ${p2(d.getHours())}:00`; };
  const axis = $derived.by(() => {   // 三套刻度都按时刻定位：换档时跟着缩放走，不是换一张图
    const out = [], lo = phone ? 14 : pad - 10, [c1, c2] = cz, d0 = new Date(now), day = d0.getHours() + d0.getMinutes() / 60, put = (h, s, o) => { if (o < .01) return; const x = X(h); out.push({ x: clamp(x, -60, 4000), t: s, o: o * clamp((x - lo) / 16) * clamp((x1 - 8 - x) / 8), k: s + '|' + h.toFixed(2) }); };
    for (let h = day % 6; h < 24.1; h += 6) put(h, `${p2(((Math.round(day - h) % 24) + 24) % 24)}:00`, clamp(1 - c1 * 3));
    for (let d = 0; d < 30; d++) { const h = d * 24 + day, wk = d < 7 && !(phone && d % 2), mo = d % (phone ? 10 : 5) === 0, up = clamp((c1 - .5) * 2.4); put(h, md(new Date(now - h * 36e5 + 6e4)), wk && mo ? up : wk ? up * clamp(1 - c2 * 3) : mo ? clamp((c2 - .5) * 2.4) : 0); }
    return out;
  });
  const mark = $derived.by(() => { if (!cut && !(edge > 0)) return null; const s = cut ? clock(seen) : t('截至 {at}', { at: clock(late.v) }); return { x: x1 * tau, t: s, w: textWidth(s, 12) }; });
  const wl = $derived.by(() => {   // 没有记录的那几段断成点线，还没读到的那一段变淡
    if (!T) return null; let d = `M0 ${Y}`, dot = ''; const blank = late.v > .01, ex = X(late.v) + slip, z = x1 + slip;
    for (const [a, b] of T.gaps) { const m = (a + b) / 2 + slip, h = ((b - a) / 2) * hi; if (h >= .5) { d += `H${m - h}M${m + h} ${Y}`; dot += `M${m - h + 2} ${Y}H${m + h}`; } }
    return { d: d + `H${blank ? ex : z}`, dot, pale: blank ? `M${ex} ${Y}H${z}` : '' };
  });
</script>

{#if T}
  <!-- 从拱脚往左铺开：路径是整条的，只有露出来多少在变 -->
  <clipPath id="{uid}-in"><rect x={lerp(x1 + slip, 0, hi)} y={Y - R - 60} width={x1 + 900} height={R + 64} /></clipPath>
  <g clip-path={hi > .999 ? null : `url(#${uid}-in)`}>
    <g opacity={clamp(hi * 2)} transform="translate({slip} 0)"><path d={T.peak} class="lk-tide pk" />{#if T.ink !== null}<path d={T.all} class="lk-tide pk" /><path d={T.ink} class="lk-tide" />{:else}<path d={T.all} class="lk-tide" />{/if}</g>
    {#if qline}<g opacity={hi * (hp.v > .999 ? 1 : clamp(hp.v * 2 - 1))} transform="translate({slip} 0)"><path d={qline.d} class="lk-ql" />{#if qline.next}<path d={qline.next} class="lk-ql nx" />{/if}{#each qline.tags as q (q.i)}<text x={q.x} y={q.y} class="lk-ax">{q.t}</text>{/each}</g>{/if}
  </g>
  <!-- 刻度各自一组：换档时有来有去，合成一组的话整组的外框会跟着跳 -->
    {#each axis as a (a.k)}<g opacity={hi} transform="translate({slip} 0)"><path d="M{a.x} {Y + 1}v5" class="lk-tk" style:opacity={a.o * .42} /><text x={a.x} y={Y + (phone ? 19 : 22)} class="lk-ax" text-anchor="middle" opacity={a.o * (mark ? clamp((Math.abs(a.x - mark.x) - mark.w / 2 - 14) / 12) : 1)}>{a.t}</text></g>{/each}
  <path d={wl.d} class="lk-wl" />{#if wl.dot}<path d={wl.dot} class="lk-wl nul" style:opacity={hi * .6} />{/if}{#if wl.pale}<path d={wl.pale} class="lk-wl" style:opacity=".22" />{/if}
  {#each marks as b (b.id)}{@const x = X(b.h)}{#if x > 0}<circle cx={x + slip} cy={Y} r={hotMark === b.id ? 5 : 3.2} opacity={hi} class="lk-bk" class:on={hotMark === b.id} />{/if}{/each}
  <g opacity={hi} transform="translate({slip} 0)">
    {#if mark}<path d="M{mark.x} {Y - R - (phone ? 6 : 10)}V{Y + 7}" class="lk-cur" class:weak={!cut} /><text x={clamp(mark.x, mark.w / 2 + (phone ? 6 : 12), x1 - mark.w / 2 + (phone ? 12 : 0))} y={Y + (phone ? 19 : 22)} class="lk-ax on" text-anchor="middle">{mark.t}</text>{/if}
  </g>
  {#if hi > .9}<!-- svelte-ignore a11y_no_noninteractive_tabindex --><rect class="lk-scrub" x="0" y={Y - R - 14} width={Math.max(0, x1)} height={R + 44} role="slider" tabindex="0" aria-label={t('用量历史')} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(tau * 100)} aria-valuetext={mark?.t ?? t('此刻')} onkeydown={key} onblur={() => peek(null)} {...hand} />{/if}
{/if}
