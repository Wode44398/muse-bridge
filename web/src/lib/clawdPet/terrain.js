// 桌宠脚下的「地形」：页面上哪些是实心的块、哪块上面能站、站在哪、从这块到那块怎么过去。
// 纯计算，不碰 DOM：引擎把页面上量好的矩形交过来。单测：node --test web/src/lib/clawdPet/terrain.test.js
//
// 坐标是他那一层里的像素，y 往下为正。一块：{ key, cat, plat, left, right, top, bottom, pref, inset }
//   plat = 上沿能站的信息块（输入框、横条、审批卡、芯片、用量卡）。不能站的（一行字、按钮）也算实心，站位要让开，
//   但他跳过去、走过去时从它们前面经过不算穿帮。
// 他的落脚点在身体中线、脚底那一行；尺寸按格算（g.u 像素一格），g = { u, W, H }。
import { clamp } from './util.js';

export const BODY = {
  half: 12,   // 站着时的半宽（两只手伸出去那么宽）
  feet: 8,    // 四条腿外沿离中线多远：脚要整个踩在块上才算站得住
  h: 16,      // 身高
  slim: 8,    // 跳在空中、扒着边沿时手举过头，身子只剩这么宽（半宽）
  air: 20,    // 跳在空中时连举起的手有多高
  walk: 11,   // 侧着身子走路时的半宽
};
const GAP = 3;              // 站的地方离头顶上方的块至少留几格
export const JUMP = { up: 26, down: 120, dx: 52 };   // 一跳最多往上几格、往下几格、横着几格
export const CLIMB = [14, 44];                       // 扒住边沿爬上去：高出这么多格的台阶用得上（再矮直接跳，再高够不着）

const cut = (segs, a, b) => {
  const out = [];
  for (const [s, e] of segs) { if (b <= s || a >= e) out.push([s, e]); else { if (a > s) out.push([s, a]); if (b < e) out.push([b, e]); } }
  return out;
};
const within = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;

/** P 上脚能整个踩住、身子又不出屏的中线范围 [a, b]（不管头顶有没有东西）。 */
export function footing(P, g) {
  const f = BODY.feet * g.u, hw = BODY.half * g.u;
  return [Math.max(P.left + P.inset + f, hw + 1), Math.min(P.right - P.inset - f, g.W - hw - 1)];
}

/** P 上能站的中线区间：脚踩得住，头顶身高范围内（再留几格）没有别的块。 */
export function spansOf(P, blocks, g) {
  const u = g.u, hw = BODY.half * u, H = BODY.h * u, gap = GAP * u;
  const [a, b] = footing(P, g);
  if (b < a) return [];
  let segs = [[a, b]];
  for (const s of blocks) {
    if (s === P || within(s, P) || within(P, s)) continue;
    if (s.bottom <= P.top - H || s.top >= P.top - 1) continue;          // 不在他头顶那一截里
    segs = cut(segs, s.left - hw - gap, s.right + hw + gap);
  }
  return segs;
}
export const inSpans = (sp, x, tol = 1) => sp.some(([a, b]) => x >= a - tol && x <= b + tol);
export function nearestIn(sp, x) {
  let bx = null, bd = Infinity;
  for (const [a, b] of sp) { const c = clamp(x, a, b), d = Math.abs(c - x); if (d < bd) { bd = d; bx = c; } }
  return bx;
}

/** 他身子占的矩形：脚底中点 (x, y)，半宽、高按格。 */
export const box = (x, y, g, half = BODY.half, h = BODY.h) => ({ l: x - half * g.u, r: x + half * g.u, t: y - h * g.u, b: y });
const meets = (a, s) => a.l < s.right - 1 && a.r > s.left + 1 && a.t < s.bottom - 1 && a.b > s.top + 1;
/** 和矩形 bx 交叠的块（skip 里的不算）。 */
export const touching = (bx, blocks, skip) => blocks.filter((s) => !(skip && skip.has(s)) && meets(bx, s));

/** 跳的轨迹：从 (x0, y0) 到 (x1, y1)，最高点的 y 是 top。回一个 t∈[0,1] → 脚底位置 的函数。 */
export function jumpPath(x0, y0, x1, y1, top) {
  const d = y1 - y0;
  top = Math.min(top, y0, y1);
  const peak = (K) => { const t = clamp((1 - d / (4 * K)) / 2, 0, 1); return y0 + d * t - 4 * K * t * (1 - t); };
  let lo = 0, hi = 1;
  while (peak(hi) > top && hi < 1e7) hi *= 2;
  for (let i = 0; i < 40; i++) { const K = (lo + hi) / 2; if (peak(K) > top) lo = K; else hi = K; }
  const K = hi;
  return (t) => ({ x: x0 + (x1 - x0) * t, y: y0 + d * t - 4 * K * t * (1 - t) });
}
/** 跳的最高点：比两头高的那一头再高 6 格，横着跳得越远抛得越高。 */
export const jumpTop = (y0, y1, dx, g) => Math.min(y0, y1) - (6 * g.u + 0.12 * Math.abs(dx));
/** 这一跳路上会不会撞进别的信息块（skip 里的不算：起跳时身子已经插在里面的那块，他是从里面蹦出来）。 */
export function jumpClear(path, blocks, g, skip) {
  const solid = blocks.filter((s) => s.plat);
  for (let i = 1; i < 18; i++) { const q = path(i / 18); if (touching(box(q.x, q.y, g, BODY.slim, BODY.air), solid, skip).length) return false; }
  return true;
}

/** 在 P 上从 x0 走到 x1 行不行：一路脚都踩得住，身子不蹭进别的信息块。 */
export function walkable(P, x0, x1, blocks, g) {
  const u = g.u, [fa, fb] = footing(P, g), lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  if (lo < fa - 1 || hi > fb + 1) return false;
  const sweep = { l: lo - BODY.walk * u, r: hi + BODY.walk * u, t: P.top - BODY.h * u, b: P.top };
  return !touching(sweep, blocks.filter((s) => s.plat && s !== P), null).length;
}

// 花多久（秒）。同一块上：近的走（每拍一格）、远一点跑（两格）、再远踩滑板。跳越高越费劲。
// 云是最后的办法：地面上过不去、或者绕得太远才叫它，所以起步就算得很贵
export const WALK = { run: 24, ride: 80 };        // 超过这么多格就跑、就骑
const walkCost = (d, u) => (d <= WALK.run * u ? d / (12 * u) : d <= WALK.ride * u ? 2.5 + (d - WALK.run * u) / (24 * u) : 6.25 + (d - WALK.ride * u) / (72 * u));
const jumpCost = (dx, rise, u) => 0.7 + Math.max(0, rise) / (16 * u) + Math.max(0, -rise) / (60 * u) + Math.abs(dx) / (48 * u);
const cloudCost = (d, u) => 9.5 + d / (110 * u);

/**
 * 从现在的位置到 goals 里任意一块上能站的地方，最省事的一条路。
 *   start = { P: 脚下那块（可以没有）, x, y, inside: Set(此刻身子已经插在里面的块) }
 *   goals = Set(目标块)
 * 回 { cost, steps }，steps 依次是：
 *   { type: 'walk', P, x }                在脚下这块上走到 x
 *   { type: 'jump', P, x, lift }          跳到 P 上的 x，最高点比两头高的那头再高 lift 像素
 *   { type: 'climb', P, x, side, edge }   扒住 P 的边沿（side = 墙在他的哪一侧：-1 左 / 1 右）爬上去，落在 x
 *   { type: 'cloud', P, x }               叫云来，驾云到 P 上的 x
 * 没有目标回 null。已经站在目标上能站的地方，回 { cost: 0, steps: [] }。
 */
export function plan(start, goals, blocks, g, rand = Math.random) {
  const u = g.u, plats = blocks.filter((b) => b.plat), spans = new Map();
  for (const P of plats) spans.set(P, spansOf(P, blocks, g));
  if (start.P && goals.has(start.P) && inSpans(spans.get(start.P) || [], start.x)) return { cost: 0, steps: [] };

  const S = { P: start.P || null, x: start.x, y: start.y, kind: 'start' }, nodes = [S];
  const add = (P, x, kind, extra) => {
    x = Math.round(x);
    let n = nodes.find((m) => m.P === P && m.kind === kind && Math.abs(m.x - x) < u);
    if (!n) { n = { P, x, y: P.top, kind, ...extra }; nodes.push(n); }
    return n;
  };
  // 每块能站的地方取几个点：每段的两头和中间，再加上「对着别的块的边」那几个点（好让跳的距离短）
  for (const P of plats) {
    const sp = spans.get(P);
    if (!sp.length) continue;
    for (const [a, b] of sp) { add(P, a, 'rest'); add(P, b, 'rest'); add(P, (a + b) / 2, 'rest'); }
    const hints = [start.x];
    for (const Q of plats) if (Q !== P) hints.push(Q.left - 14 * u, Q.left + 10 * u, Q.right - 10 * u, Q.right + 14 * u);
    for (const h of hints) { const c = nearestIn(sp, h); if (c != null && Math.abs(c - h) < 24 * u) add(P, c, 'rest'); }
  }
  // 扒边沿的起点：站在高一截那块的墙根旁边，往上那一溜没有别的块挡着；爬上去以后落在墙边往里一个身位
  for (const P of plats) for (const Q of plats) {
    const h = (P.top - Q.top) / u;
    if (Q === P || h < CLIMB[0] || h > CLIMB[1]) continue;
    const [fa, fb] = footing(P, g), others = plats.filter((b) => b !== P && b !== Q);
    for (const side of [-1, 1]) {
      const edge = side < 0 ? Q.left : Q.right, xa = edge + side * (BODY.half * u + 1);
      if (xa < fa || xa > fb) continue;
      if (touching(box(xa, P.top, g), plats.filter((b) => b !== P), null).length) continue;
      const col = side > 0 ? { l: edge + 1, r: xa + BODY.slim * u, t: Q.top - 2 * u, b: P.top } : { l: xa - BODY.slim * u, r: edge - 1, t: Q.top - 2 * u, b: P.top };
      if (touching(col, others, null).length) continue;
      const want = edge - side * (BODY.half + 2) * u, land = nearestIn(spans.get(Q), want);
      if (land == null || Math.abs(land - want) > 12 * u) continue;
      add(P, xa, 'foot', { Q, side, edge, land: add(Q, land, 'rest') });
    }
  }

  const goalOk = (n) => n.kind === 'rest' && goals.has(n.P);
  const dist = new Map([[S, 0]]), prev = new Map(), done = new Set();
  for (;;) {
    let a = null, da = Infinity;
    for (const [n, d] of dist) if (!done.has(n) && d < da) { a = n; da = d; }
    if (!a) return null;
    if (goalOk(a)) {
      const steps = [];
      for (let n = a; prev.has(n); n = prev.get(n).a) steps.unshift(prev.get(n).step);
      return { cost: da, steps };
    }
    done.add(a);
    const relax = (b, c, step) => { const nd = da + c; if (nd < (dist.get(b) ?? Infinity)) { dist.set(b, nd); prev.set(b, { a, step }); } };
    const skip = a === S ? start.inside || null : null;
    for (const b of nodes) {
      if (b === a || b === S || done.has(b)) continue;
      if (a.P && b.P === a.P) {
        if (walkable(a.P, a.x, b.x, blocks, g)) { relax(b, walkCost(Math.abs(b.x - a.x), u), { type: 'walk', P: b.P, x: b.x }); continue; }
        if (a !== S) continue;     // 起点被块插在身上、走不出去：可以从块里跳出来，落到同一块台面上空着的地方
      }
      if (b.kind !== 'rest') continue;
      const dx = b.x - a.x, rise = a.y - b.y;
      if (Math.abs(dx) > JUMP.dx * u || rise > JUMP.up * u || -rise > JUMP.down * u) continue;
      const top = jumpTop(a.y, b.y, dx, g);
      if (!jumpClear(jumpPath(a.x, a.y, b.x, b.y, top), blocks, g, skip)) continue;
      relax(b, jumpCost(dx, rise, u), { type: 'jump', P: b.P, x: b.x, lift: Math.min(a.y, b.y) - top });
    }
    if (a.kind === 'foot') relax(a.land, 1.1 + rand() * 0.9, { type: 'climb', P: a.Q, x: a.land.x, side: a.side, edge: a.edge });
    if (a === S) for (const b of nodes) if (goalOk(b)) relax(b, cloudCost(Math.hypot(b.x - S.x, b.y - S.y), u), { type: 'cloud', P: b.P, x: b.x });
  }
}
