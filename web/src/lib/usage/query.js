// 按范围现算：给定账本（store.svelte.js 的 build）和本地天序号 [d0, d1]，一次算出页面上所有数字。
// 两种切法（按 Agent / 按模型）都算好，界面自己挑；前一段等长时间的合计用来写「较前 N 天」。

export const zero = () => ({ in: 0, cr: 0, cw: 0, out: 0, all: 0, req: 0, ses: 0 });
function add(o, r) { o.in += r[2]; o.cr += r[3]; o.cw += r[4]; o.out += r[5]; o.all += r[2] + r[3] + r[4] + r[5]; o.req += r[6]; o.ses += r[7]; }

/** 柱子的粒度：一天按小时，十天内按 6 小时，四个月内按天，再长按周 */
export const stepFor = (days) => (days <= 1 ? 1 : days <= 10 ? 6 : days <= 120 ? 24 : 168);

export function query(ds, d0, d1) {
  const days = d1 - d0 + 1;
  const step = stepFor(days);
  const h0 = d0 * 24, h1 = (d1 + 1) * 24;
  const nb = Math.ceil((h1 - h0) / step);
  const off = nb * step - (h1 - h0);   // 按周分柱时让最后一根在范围末尾收齐
  const bins = Array.from({ length: nb }, (_, i) => ({ h: h0 - off + i * step, step, all: 0, req: 0, a: {}, m: {} }));
  const q = { d0, d1, days, step, bins, tot: zero(), a: {}, m: {}, x: {}, s: {}, heat: new Float64Array(168), hour: new Float64Array(24), prev: null };
  const slotOf = Object.fromEntries(ds.models.map((m) => [m.id, m.slot ? m.id : '_other']));
  const p0 = h0 - (h1 - h0);
  let prev = 0;
  const act = new Set();
  for (const r of ds.rec) {
    const h = r[0];
    if (h < p0 || h >= h1) continue;
    const all = r[2] + r[3] + r[4] + r[5];
    if (h < h0) { prev += all; continue; }
    const L = ds.lanes[r[1]], mk = slotOf[L.m];
    add(q.tot, r);
    if (L.side !== undefined) q.s[L.side] = (q.s[L.side] || 0) + all;
    add(q.a[L.a] || (q.a[L.a] = zero()), r);
    add(q.m[mk] || (q.m[mk] = zero()), r);
    add(q.x[L.a + '|' + L.m] || (q.x[L.a + '|' + L.m] = zero()), r);
    const b = bins[Math.floor((h - (h0 - off)) / step)];
    b.all += all; b.req += r[6];
    b.a[L.a] = (b.a[L.a] || 0) + all; b.m[mk] = (b.m[mk] || 0) + all;
    const d = (h / 24) | 0, hh = h % 24, wd = (ds.dateOf(d).getDay() + 6) % 7;   // 周一排第一行
    q.heat[wd * 24 + hh] += all; q.hour[hh] += all;
    act.add(d);
  }
  q.active = act.size;
  q.prev = ds.first >= 0 && d0 - days >= ds.first ? prev : null;   // 前一段不全在账本里就不比
  let top = { d: -1, v: 0 }, run = 0, best = 0;
  for (let d = d0; d <= d1; d++) { const v = ds.daily[d]; if (v > top.v) top = { d, v }; run = v > 0 ? run + 1 : 0; if (run > best) best = run; }
  q.topDay = top; q.streak = best;
  let th = { h: 0, v: 0 }; for (let i = 0; i < 24; i++) if (q.hour[i] > th.v) th = { h: i, v: q.hour[i] };
  q.topHour = th;
  let pk = { h: 0, v: -1 }; for (let i = 0; i < 24; i++) { const v = q.hour[i] + q.hour[(i + 1) % 24]; if (v > pk.v) pk = { h: i, v }; }
  q.peak = pk;
  const sum = (arr) => { let s = 0; for (let d = d0; d <= d1; d++) s += arr[d]; return s; };
  q.media = { img: sum(ds.media.img), vid: sum(ds.media.vid), tts: sum(ds.media.tts), mus: sum(ds.media.mus) };
  return q;
}
