// 桥怎么排：谁单独一孔、谁并进「其他 N 个」、两岸之间是多少。纯函数，单测在 look.test.js。
export const MIN = [18, 14];   // 最小可认宽度（px），前一个是宽版：再窄就分不清实心、空心和龙门石

/**
 * items 名单；seq 桥上的先后；m 看哪种资源；total 整机可分配的量；S 两岸相距多少 px；min 最小可认宽度；keep(i) 不许并的；
 * weight(i, m) 在桥上占多宽（配额；没设上限的存储、已归档的按实际占用）。
 * 返回的位置都是「占两岸之间的几成」：
 *   at    id → { x, w, rest }   rest＝并进去了，此时 x、w 是它在「其他」那一孔里的位置，放大时就地长出来
 *   rest  { x, w, ids, sum, run } | null
 *   free  空出来的那一段从哪里开始；cap 配额之和超过整机时，整机的量落在哪里（没超过是 null）
 */
export function plan(items, seq, m, total, { S, min, weight, keep = () => false }) {
  const by = new Map(items.map((i) => [i.id, i])), all = seq.map((id) => by.get(id)).filter(Boolean), q = (i) => weight(i, m);
  const assigned = all.reduce((n, i) => n + q(i), 0), L = Math.max(total, assigned, 1e-6), on = all.filter((i) => q(i) > 0);
  let small = on.filter((i) => (q(i) / L) * S < min && !keep(i)); if (small.length < 3) small = [];   // 并一两个省不出地方，反而少看见两个人
  const inside = new Set(small.map((i) => i.id)), sum = small.reduce((n, i) => n + q(i), 0);
  // 不能并又太窄的补到最小宽度，差额先从「其他」里扣，再从空出来的地方扣，都不够才整体缩一点
  const size = new Map(on.filter((i) => !inside.has(i.id)).map((i) => [i.id, Math.max((q(i) / L) * S, min) / S]));
  let debt = [...size.values()].reduce((a, b) => a + b, 0) - on.reduce((n, i) => n + (inside.has(i.id) ? 0 : q(i) / L), 0);
  const take = (have, floor) => { const t = Math.min(debt, Math.max(0, have - floor)); debt -= t; return have - t; };
  const rw = take(sum / L, sum ? (min * 3) / S : 0), fw = take(Math.max(0, total - assigned) / L, 0), k = debt > 1e-9 ? (1 - rw - fw) / (1 - rw - fw + debt) : 1;
  const at = new Map(); let x = 0;
  for (const i of all) { if (inside.has(i.id)) continue; const w = (size.get(i.id) ?? 0) * k; at.set(i.id, { x, w, rest: false }); x += w; }
  const rx = x; let c = 0; for (const i of small) { const w = (q(i) / sum) * rw; at.set(i.id, { x: rx + c, w, rest: true }); c += w; }
  return { at, assigned, L, total, over: assigned > total + 1e-6, cap: assigned > total + 1e-6 ? total / L : null, free: Math.min(1, rx + rw),
    rest: small.length ? { x: rx, w: rw, ids: inside, sum, run: small.filter((i) => i.st === 'running').length, solo: on.length - small.length } : null };
}

// 待处理的引出线：最要紧的先占地方。字默认在线的右边、上下两行；右边不行换左边，再不行抬高一级，再不行收成一行、坐在线顶上，都放不下就不立，由桥面上那块小石头记着。
// p.w、p.wb 是两行、一行时字有多宽。top 可以是数，也可以是 (左, 右) => 数：左上角有页头的地方要让得低一些，字不贴着状态行
const FORMS = [{ h: 44, up: 0 }, { h: 44, up: 1 }, { h: 22, up: 0, brief: true }];
export function poles(list, { yAt, left, right, top, others = [] }) {
  const put = [], lim = typeof top === 'function' ? top : () => top;
  for (const p of [...list].sort((a, b) => a.rank - b.rank || a.x - b.x)) {
    let best = null;
    for (const f of FORMS) { const w = f.brief ? p.wb ?? 152 : p.w ?? 116; for (const flip of f.brief ? [false] : [false, true]) {
      const l = f.brief ? Math.max(left + 12, Math.min(right - 12 - w, p.x - w / 2)) : flip ? p.x - w : p.x, r = l + w; if (l < left || r > right) continue;
      let low = Math.min(yAt(l), yAt(r), yAt(p.x)) - 16; for (const o of others) if (o.id !== p.id && o.c > l - 16 && o.c < r + 16) low = Math.min(low, yAt(o.c) - 34);
      const y = low - f.h - f.up * 52; if (y < lim(l, r)) continue;
      if (put.some((o) => (l < o.r + 8 && r > o.l - 8 && y < o.top + o.h + 6 && y + f.h + 6 > o.top) || (o.x > l - 5 && o.x < r + 5 && o.top < y + f.h + 4) || (p.x > o.l - 5 && p.x < o.r + 5 && y < o.top + o.h + 4))) continue;
      best = { ...p, l, r, w, flip, h: f.h, brief: !!f.brief, dl: l - p.x, base: yAt(p.x), top: y, tip: f.brief ? y + f.h + 3 : y }; break;
    } if (best) break; }
    if (best) put.push(best);
  }
  return put.sort((a, b) => a.x - b.x);
}

// 桥的排法：最大的一孔居中，其余往两侧递减。往里加人时原有的先后不变：从中间往外走，插在第一个比它小的外面。seq 是原来的先后
export function camber(list, seq = [], weight = (i) => i.w) {
  const by = Object.fromEntries(list.map((i) => [i.id, weight(i)])), out = seq.filter((id) => id in by), sum = (a) => a.reduce((n, id) => n + by[id], 0);
  for (const i of list.filter((x) => !out.includes(x.id)).sort((a, b) => weight(b) - weight(a))) {
    const w = weight(i); if (!out.length) { out.push(i.id); continue; }
    const c = out.reduce((m, id, k) => (by[id] > by[out[m]] ? k : m), 0), right = sum(out.slice(c + 1)) <= sum(out.slice(0, c)); let k = c;
    if (right) { do k++; while (k < out.length && by[out[k]] >= w); out.splice(k, 0, i.id); } else { while (k > 0 && by[out[k - 1]] >= w) k--; out.splice(k, 0, i.id); }
  }
  return out;
}
// 走掉的几孔在原地收窄，收完才撤：把它们按原来的邻居插回新的先后里
export function weave(next, prev, gone) {
  const out = [...next];
  for (const id of prev) { if (!gone.includes(id) || out.includes(id)) continue; let k = prev.indexOf(id) - 1; while (k >= 0 && !out.includes(prev[k])) k--; out.splice(k < 0 ? 0 : out.indexOf(prev[k]) + 1, 0, id); }
  return out;
}
// 一块石头是多少：桥上最大的一孔不超过 12 块，取满足的最小一档。内存按 MB、处理器按核、存储按 GB
export const LADDER = { mem: [16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384], cpu: [.05, .1, .25, .5, 1, 2, 4, 8, 16], sto: [.1, .25, .5, 1, 2, 5, 10, 20, 50, 100, 200, 500] };
export const stoneFor = (most, ladder) => ladder.find((s) => most / s <= 12.001) ?? ladder.at(-1);
// 进行中的对话在桥面上走到哪（0 到 1）：1 分钟约走一成，1 小时近七成，越往后越慢
export const along = (seconds) => 1 - Math.exp(-Math.pow(Math.max(0, seconds) / 60, .62) / 9);
