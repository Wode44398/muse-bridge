<script>
  // 一孔：券（石头）、龙门石、水里的倒影。所有屏上的拱都是它；画成哪种状态查 states.js。
  // 实心＝运行中，空心＝没在运行，虚线＝待激活；laid＝按时间码到几成（正在启动，0–1；最后一块是龙门石，等实例答复才落）；seams=false＝不画石缝（读不到它的状态、存储没设上限）。
  // 龙门石 tone：ink 平台正在处理、err 异常、warn 等待名额或已到期；lift 1＝悬着没落位。它是唯一上色的地方。
  // 水纹 u 是占用几成；keep（0 到 1）是月亮外圈在不在：占用是 0 时外圈照画，不知道占用才整轮撤掉。
  // R 是半跨；rise 比 R 小时是平拱。part 给了就是「其他 N 个」：一块石头是一位，左起 part 这么多是运行中的
  import { cuts, row, stones, hollow, sector, lower, ripples, density, flat, slot } from './geom.js';
  let {
    cx, y, R, T, rise = R, n = 6, js = null, solid = 1, line = .82, dash = 0, tone = '', lift = 0, keyA = 0, lay = 1, laid = null, part = null,
    u = 0, hot = false, scatter = 0, marks = 0, gap = 1.3, lw = 1, up = 9, full = .2, seams = true, keep = 0,
  } = $props();
  // 码满了就是实心的，不用调用方在那一刻换属性
  const full1 = $derived(laid !== null && laid >= .999), S = $derived(full1 ? 1 : solid), L = $derived(full1 ? null : laid);
  const h = $derived(Math.min(R, rise)), F = $derived(flat(R, h, T)), ro = $derived(F.r), ri = $derived(Math.max(.2, F.r - T)), e = $derived(F.e);
  const J = $derived(js ?? (part !== null ? row(n, F.a0) : cuts(tone && keyA > .02 ? Math.max(3, n) : n, F.a0))), k = $derived((J.length - 2) / 2);
  const open = $derived(keyA > .02 && lift > .02), g = $derived(Math.min(gap, R * .06, (ro * (Math.PI - 2 * F.a0)) / Math.max(1, n) * .22));
  const edge = $derived(part === null ? 9 : F.a0 + (Math.PI - 2 * F.a0) * part);
  // 已经码上的石头不再描轮廓，否则缝里会露出灰线
  const set = $derived.by(() => { if (L === null) return null; const N = J.length - 1, s = new Set(); for (let j = 0; j < Math.floor(L * N + 1e-3); j++) s.add(slot(j, N)); return s; });
  // 正在长的那一块，轮廓从长到的地方开始
  const JH = $derived.by(() => { if (L === null) return J; const N = J.length - 1, n = L * N, j = Math.floor(n + 1e-3), p = n - j; if (j >= N || p < .01) return J; const i = slot(j, N), w = (J[i + 1] - J[i]) * p, o = [...J]; if (i < (N - 1) / 2) o[i] += w; else if (i > (N - 1) / 2) o[i + 1] -= w; else { o[i] += w / 2; o[i + 1] -= w / 2; } return o; });
  const moon = $derived(Math.max(+keep, Math.min(1, u * 12))), W = $derived(flat(R, h)), rip = $derived(u > .004 ? (marks ? [[marks, 1]] : density(h)).flatMap(([m, a]) => ripples(cx, y, h, u, { scatter, n: m, h: R, r: W.r, e: W.e }).map((r) => ({ ...r, o: r.o * a, id: m + '-' + r.i, last: r.i >= m - Math.max(1, Math.round(m * .2)) }))) : []);
</script>

{#if u > .004 || moon > .004}
  <path d={lower(cx, y, R, { rise: h, h: R })} class="lk-moon" stroke-width={lw} opacity={full * moon * (1 - scatter)} />
  {#each rip as r (r.id)}<path d={r.d} class="lk-rip" class:hot={hot && r.last} stroke-width={r.w} opacity={r.o} />{/each}
{/if}
{#if part !== null}
  {#if lay > .01}<path d={stones(cx, y, ri, ro, J, { gap: g, m: lay, e, h: F.h, to: edge })} class="lk-ink" /><path d={hollow(cx, y, ri, ro, J, { e, h: F.h, t: F.t, start: Math.max(edge, F.a0 + .0001) })} class="lk-ln" stroke-width={lw} opacity={line * lay} />{/if}
{:else}
  {#if line > .01 && S < .995}
    <path d={hollow(cx, y, ri, ro, JH, { open, lay, seams: seams && !dash, e, h: F.h, t: F.t, gone: set?.size ? set : null })} class="lk-ln" stroke-width={lw} opacity={line * (1 - S)} stroke-dasharray={dash ? `${dash} ${dash}` : null} />
  {/if}
  {#if L !== null && L > .004 && S < .995}<path d={stones(cx, y, ri, ro, J, { gap: g, laid: L * (J.length - 1), e, h: F.h })} class="lk-ink" />{/if}
  {#if S > .005}<path d={stones(cx, y, ri, ro, J, { gap: g, m: Math.min(S, lay), e, h: F.h })} class="lk-ink" />{/if}
  {#if keyA > .02 && lay > .9}<path d={sector(cx, y + e - lift * up, ri, ro, J[k], J[k + 1])} class="lk-key {tone}" opacity={keyA} />{/if}
{/if}
