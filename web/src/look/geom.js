// 一套画法，全站共用：石券、水纹、桥面、孔里的读数。纯函数，单测在 look.test.js。
// 角度从左拱脚 0 起，拱顶 π/2，右拱脚 π。半圆一律拆成两段四分之一弧：
// 一段画完时半径和半弦几乎相等，取整差 0.01 就会把圆心顶开 1px 多，动起来拱顶会抖。
const PI = Math.PI, H = PI / 2;
const f = (n) => +n.toFixed(3);
const cl = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const at = (cx, y, r, a) => `${f(cx - r * Math.cos(a))} ${f(y - r * Math.sin(a))}`;
const A = (r, to, sweep = 1) => `A${f(r)} ${f(r)} 0 0 ${sweep} ${to}`;

// 桥的几个常数，前一个是电脑、后一个是手机（窄于 700）：桥面离拱顶多高、桥面起伏多少、石头多厚（一座桥上每孔一样厚；独立一孔的用 THICK1）
// SLIM 相邻两孔每侧让出多少、GAP 石缝（独立一孔用 GAP1）、LW 轮廓线；HOT 占用到几成转琥珀
export const CLEAR = [13, 7], CAMBER = [24, 10], THICK = [7, 4], THICK1 = [11, 8], SLIM = [1, .6], GAP = [1.3, .8], GAP1 = [1.8, 1.1], LW = [1, .85], HOT = .9;

export const half = (cx, y, r) => `M${at(cx, y, r, 0)}${A(r, at(cx, y, r, H))}${A(r, at(cx, y, r, PI))}`;
export const lower = (cx, y, r, { rise = r, h = r } = {}) => { const R = rise >= h - .01 ? h : (h * h + rise * rise) / (2 * rise); return `M${f(cx - h)} ${f(y)}${A(R, `${f(cx)} ${f(y + rise)}`, 0)}${A(R, `${f(cx + h)} ${f(y)}`, 0)}`; };
// 从角 a 到角 b 的一段弧；跨过拱顶时在拱顶断一下
export const span = (cx, y, r, a, b) => `M${at(cx, y, r, a)}${a < H - 1e-4 && b > H + 1e-4 ? A(r, at(cx, y, r, H)) : ''}${A(r, at(cx, y, r, b))}`;
export function sector(cx, y, ri, ro, a, b, ia = a, ib = b) {
  const m = b - a > 1.7 ? (a + b) / 2 : 0;
  return `M${at(cx, y, ro, a)}${m ? A(ro, at(cx, y, ro, m)) : ''}${A(ro, at(cx, y, ro, b))}L${at(cx, y, ri, ib)}${m ? A(ri, at(cx, y, ri, m), 0) : ''}${A(ri, at(cx, y, ri, ia), 0)}Z`;
}
export const dots = (cx, y, r, angles, w) => angles.map((a) => { const [x, z] = at(cx, y, r, a).split(' '); return `M${f(x - w)} ${z}a${f(w)} ${f(w)} 0 1 0 ${f(w * 2)} 0a${f(w)} ${f(w)} 0 1 0 ${f(-w * 2)} 0`; }).join('');

// ── 平拱 ── 半跨 h 比允许的高度 rise 大时，拱不再是半圆，改用大半径上的一段弧（赵州桥那种）。
// 圆心沉到水面以下 e，拱脚角 a0。半圆是 e = 0、a0 = 0 的特例。T 是石头厚度：越平的拱，外圈越要在离水面 t 高的地方起，
// 两头各留一个竖直的断面，不然石头会被水面削成一根尖刺
export function flat(h, rise, T = 0) {
  if (rise >= h - .01) return { r: h, e: 0, a0: 0, t: 0, h };
  const t = Math.min(rise * .5, T * (1 - (rise / h) ** 2)), s = rise - t, r = (h * h + s * s) / (2 * s), e = r - rise; return { r, e, a0: Math.asin(cl((e + t) / r)), t, h };
}
// 内圈的拱脚：平拱的石头两头也要切平在水面上
export const foot = (ri, e) => (e > .01 ? Math.asin(cl(e / Math.max(ri, e + .001))) : 0);

// ── 石券 ──
// 数不清的份数：一孔最多 24 块，再多就一块当 2、5、10 份……，零头照样画成短的一块
export const grain = (n) => { for (const s of [1, 2, 5, 10, 20, 50, 100]) if (n / s <= 24) return n / s; return 24; };
// 石缝：龙门石居中，向两脚排。n 可以是小数——配额变化时石头从拱脚长出来，不会整圈重排。不足 2 块的没有石缝
export function cuts(n, a0 = 0) {
  const u = (PI - 2 * a0) / Math.max(1, n), L = [];
  for (let a = u / 2; a < H - a0 - 0.004; a += u) L.push(a);
  return [a0, ...L.map((a) => H - a).reverse(), ...L.map((a) => H + a), PI - a0];
}
// 等分的石缝：线路那一圈，48 块＝近 24 小时，每块半小时
export const even = (n) => Array.from({ length: n + 1 }, (_, i) => (PI * i) / n);
// 从左脚起一块接一块（「其他 N 个」：一块是一位）。n 可以是小数，最后一块画短
export function row(n, a0 = 0) { const u = (PI - 2 * a0) / Math.max(1, n), L = []; for (let i = 0; i * u < PI - 2 * a0 - 0.002; i++) L.push(a0 + i * u); L.push(PI - a0); return L; }
// 一块一块码：两脚轮流往拱顶走，龙门石最后。第 j 块落在哪一格（N 恒为奇数）。设密码的字符、启动的秒数都这样码
export const slot = (j, N) => (j >= N - 1 ? (N - 1) / 2 : j % 2 ? N - 1 - (j - 1) / 2 : j / 2);
// 前沿：m 从 0 走到 1，d 是这块石头离起点多远（0..1）
const wave = (m, d, soft) => cl((m * (1 + soft) - d) / soft);
// 实心的券。from 'feet'＝从两脚往拱顶码，龙门石最后落；'left'＝从此设备那只脚跑到服务器；laid＝已经码了几块（可以是小数，正在码的那块长到一半）。
// e＝圆心沉到水面以下多少（平拱）；to＝只画到这个角为止
export function stones(cx, y, ri, ro, js, { gap = 1.3, m = 1, from = 'feet', laid = null, gone = null, e = 0, to = 9, h = 0 } = {}) {
  const g = gap / (ri + ro), N = js.length - 1, at1 = laid === null ? null : Array.from({ length: N }, (_, j) => j).reduce((o, j) => ((o[slot(j, N)] = cl(laid - j)), o), []), a0 = js[0], aN = js[N], fi = foot(ri, e); let d = '';
  for (let i = 0; i < N; i++) {
    if (gone?.has(i)) continue;
    let a = js[i] + (i ? g : 0), b = Math.min(to, js[i + 1] - (i < N - 1 ? g : 0));
    if (b - a < 0.002) continue;
    if (m < 0.999 || at1) {
      const c = (a + b) / 2, p = at1 ? at1[i] : from === 'left' ? wave(m, c / PI, 0.12) : wave(m, 1 - Math.abs(c - H) / (H - a0), 0.35);
      if (p < 0.02) continue;
      if (p < 1) { if (from === 'left' || c < H - 0.01) b = a + (b - a) * p; else if (c > H + 0.01) a = b - (b - a) * p; else { const w = ((b - a) / 2) * p; a = c - w; b = c + w; } }
    }
    if (e <= .01) { d += sector(cx, y, ri, ro, a, b); continue; }
    const c = y + e, L = a <= a0 + 1e-6, R = b >= aN - 1e-6, ia = L ? Math.min(fi, b) : Math.max(a, fi), ib = R ? PI - fi : Math.min(b, PI - fi);
    d += `M${L ? `${f(cx - h)} ${f(y)}L` : ''}${at(cx, c, ro, a)}${A(ro, at(cx, c, ro, b))}${R ? `L${f(cx + h)} ${f(y)}` : ''}L${at(cx, c, ri, ib)}${A(ri, at(cx, c, ri, ia), 0)}Z`;
  }
  return d;
}
// 空心的券：内外两道弧加石缝。open＝龙门石不在位，弧在那里断开；start＝从这个角才开始画（前面是实心的）
export function hollow(cx, y, ri, ro, js, { open = false, lay = 1, seams = true, gone = null, e = 0, start = -1, h = 0, t = 0 } = {}) {
  const k = (js.length - 2) / 2, a0 = js[0], half0 = H - a0; let d = ''; const cy = y + e, face = (s) => (t > .3 ? `M${f(cx + s * h)} ${f(y)}V${f(y - t)}` : '');
  if (start > a0 + 1e-6) {
    if (start >= PI - a0 - .004) return '';
    const fi = foot(ri, e); d = face(1) + span(cx, cy, ro, start, PI - a0) + span(cx, cy, ri, Math.max(fi, start), PI - fi);
    for (const a of js) if (a >= start - 1e-6 && a < PI - fi) d += `M${at(cx, cy, ri, Math.max(a, fi))}L${at(cx, cy, ro, a)}`;
    return d;
  }
  const aL = Math.min(a0 + half0 * (lay > 0.999 ? 1 : lay), open ? js[k] : H), both = aL >= H - 1e-6;
  if (gone?.size) { // 缺了石头的券：一段一段画
    let s = -1; const N = js.length - 1;
    for (let i = 0; i <= N; i++) { const ok = i < N && !gone.has(i); if (ok && s < 0) s = i; if (!ok && s >= 0) { d += sector(cx, cy, ri, ro, js[s], js[i]); s = -1; } }
  } else d = face(-1) + face(1); if (!gone?.size) for (const r of [ro, ri]) { const f0 = r === ro ? a0 : foot(r, e); if (both) d += span(cx, cy, r, f0, PI - f0); else if (aL > f0) d += span(cx, cy, r, f0, aL) + span(cx, cy, r, PI - aL, PI - f0); }
  if (seams) for (let i = 1; i < js.length - 1; i++) { const a = js[i]; if ((a <= aL + 1e-6 || a >= PI - aL - 1e-6) && !(gone?.has(i) && gone?.has(i - 1))) d += `M${at(cx, cy, ri, a)}L${at(cx, cy, ro, a)}`; }
  return d;
}
// 石头收成点（断开）：k 0 整块 → 1 圆点
export function beads(cx, y, ri, ro, js, k, dot) {
  const rm = (ri + ro) / 2, c = []; for (let i = 0; i < js.length - 1; i++) c.push((js[i] + js[i + 1]) / 2);
  if (k > 0.86) return dots(cx, y, rm, c, dot);
  let d = ''; const t = ro - ri, h = ((t + (dot * 2 - t) * k) / 2);
  for (let i = 0; i < c.length; i++) { const w = (js[i + 1] - js[i]) / 2, a = w + (dot / rm - w) * k; d += sector(cx, y, rm - h, rm + h, c[i] - a, c[i] + a); }
  return d;
}

// ── 孔里的读数 ── 字号、离水面多高、够不够宽写，全站只有这一套：0.38 倍半径，12 到 52
export const reading = (R, phone) => ({ size: cl(R * .38, 12, 52), up: Math.max(phone ? 7 : 10, R * .17), on: cl((R - (phone ? 24 : 34)) / 2) });

// ── 水纹 ──
// 满月是十道，每道一成。水浅到两道相距不足 3px 时改画五道，再浅画三道；交界处两套叠着淡过去，拱变大变小时不会一跳
export const density = (h) => { const a = cl((h - 30) / 2), b = cl((h - 14) / 2); return [[10, a], [5, (1 - a) * b], [3, (1 - a) * (1 - b)]].filter((x) => x[1] > .01); };
// 每道是一成，画在满月那一半圆里；最后一道按零头缩短。近水面粗、越深越细，左右略错开。
// scatter：断线时水纹散开（0..1）
const SH = [0, 2.2, -1.6, 3, -2.6, 1.8, -3.2, 2.4, -1.4, 2];
export const depth = (i, n = 10) => (i + 0.5) / n;                                // 第 i 道的深度，占半径的几成
export const ripWeight = (R, i, n = 10) => Math.max(0.55, Math.min(14.5, R / n) * (0.27 - (0.19 * i) / (n - 1)));   // 笔有上限：月亮再大，线也不会变成横条
export const ripTone = (i, n = 10) => 0.86 - (0.42 * i) / (n - 1);
export function ripples(cx, y, R, u, { scatter = 0, n = 10, h = R, r = R, e = 0 } = {}) {   // R 是水深；平拱另给半跨 h、半径 r、圆心偏移 e。n：小图标里改成 5 道，每道两成
  const out = [], sway = Math.min(1, R / 110) * 0.7;
  for (let i = 0; i < n; i++) {
    const p = cl(u * n - i); if (p < 0.01) break;
    const dy = R * depth(i, n), w = Math.max(0.4, Math.sqrt(Math.max(0, r * r - (dy + e) ** 2)) * p - 1), x = cx + SH[i] * sway * (1 + scatter * 5);
    let d = `M${f(x - w)} ${f(y + dy)}H${f(x + w)}`;
    if (scatter > 0.01) { // 被搅碎：每道从偏一侧的地方裂开，两截各自漂走
      const c = x + SH[(i * 3 + 1) % 10] * w * 0.12, g = scatter * (w * 0.16 + 5), m = scatter * w * 0.2;
      d = `M${f(x - w + m * 0.4)} ${f(y + dy)}H${f(Math.max(x - w + m * 0.4 + 1, c - g))}M${f(Math.min(x + w - m - 1, c + g))} ${f(y + dy + scatter * SH[i] * 0.8)}H${f(x + w - m)}`;
    }
    out.push({ d, w: ripWeight(R, i, n) * (1 - scatter * 0.4), o: ripTone(i, n) * (1 - scatter), i });
  }
  return out;
}

// ── 桥面 ──
// 桥顶落在最大的一孔上。软取最大：两孔一样大时落在它们中间，不会跳
export function peak(arcs) {
  const top = Math.max(1e-6, ...arcs.map((a) => a.r)); let ws = 0, xs = 0;
  for (const a of arcs) { const w = Math.pow(a.r / top, 24); ws += w; xs += w * a.c; }
  return xs / (ws || 1);
}
// 一道抛物线盖住所有的孔，最高处在最大的一孔上；左右两坡各自贴着自己那边的孔落下去。
// 两岸（x0、x1）也算约束：桥面到岸边时至少还高出水面 clear。再小的孔也留在约束里，滤掉它曲线会突跳一下
// 形状（拱顶多高 H、左右两坡多陡 bl br）按排好之后的样子算一次，调用方拿弹簧追它；画的时候再按此刻的拱兜底，不让哪一孔穿出桥面。
// 逐帧重算形状的话，几孔一起变大变小时两坡会来回抖
const shoulders = (arcs) => arcs.flatMap((a) => { const t = a.h ? cl((a.h / Math.max(1, a.r) - 1) * 3) : 0; if (!t) return [a]; const F = flat(a.h, a.r); return [a, ...[-.62, .62].map((k) => ({ c: a.c + a.h * k, r: (Math.sqrt(F.r ** 2 - (a.h * k) ** 2) - F.e) * t }))]; });   // 平拱又宽又矮，两肩也算约束
export function vault(list, clear, camber, x0, x1, xp = peak(list)) {
  const arcs = shoulders(list), top = Math.max(1, ...arcs.map((a) => a.r)), min = camber / Math.max(1, ((x1 - x0) / 2) ** 2), all = [...arcs, { c: x0, r: 0 }, { c: x1, r: 0 }];
  // 多留 4px 余地：最高的那一孔自己不会时有时无地变成约束，曲线随拱连续变化
  const side = (s) => { let b = Infinity; for (const a of all) { const d = (a.c - xp) * s; if (d > 0) b = Math.min(b, (top + 4 - a.r) / (d * d)); } return Math.max(min, Number.isFinite(b) ? b : min); };
  let bl = side(-1), br = side(1); bl = Math.min(bl, br * 1.7); br = Math.min(br, bl * 1.7);
  let H = 0; for (const a of arcs) H = Math.max(H, a.r + clear + (a.c < xp ? bl : br) * (a.c - xp) ** 2);
  return { H, bl, br, xp };
}
export function road({ H, bl, br, xp }, list, y, clear) {
  for (const a of shoulders(list)) H = Math.max(H, a.r + clear + (a.c < xp ? bl : br) * (a.c - xp) ** 2);
  const yAt = (x) => Math.min(y - 2, y - (H - (x < xp ? bl : br) * (x - xp) ** 2));
  const bez = (a, b, s) => { const ya = yAt(a), k = 2 * s * (a - xp); return `Q${f((a + b) / 2)} ${f(ya + (k * (b - a)) / 2)} ${f(b)} ${f(yAt(b))}`; };
  const path = (a, b) => (b - a < 0.5 ? '' : `M${f(a)} ${f(yAt(a))}` + (a < xp && b > xp ? bez(a, xp, bl) + bez(xp, b, br) : bez(a, b, b <= xp ? bl : br)));
  return { yAt, path, xp, top: y - H };
}
export const deck = (arcs, y, clear, camber, x0, x1) => (arcs.length ? road(vault(arcs, clear, camber, x0, x1), arcs, y, clear) : null);   // 不会动来动去的桥（设置根页）一步算完

// 手机上手指按着桥滑：指下那一处放大、别处让开，指下的位置不动
export function fisheye(x, focus, d) {
  if (d < 0.001) return x; const g = (t) => ((d + 1) * t) / (d * t + 1);
  return x < focus ? focus - focus * g((focus - x) / Math.max(focus, 1e-6)) : focus + (1 - focus) * g((x - focus) / Math.max(1 - focus, 1e-6));
}

// ── 线路圈 ── 延迟是半径，对数尺：1 到 1000 毫秒，每十倍一大格。share 给缩小的月门（Rings）用，0 到 1
export function latency(phone) {
  const [a, b] = phone ? [36, 169] : [54, 228], of = (ms) => a + ((b - a) * Math.log10(cl(ms, 1, 1000))) / 3;
  return { ends: [a, b], of, share: (ms) => (of(ms) - a) / (b - a) };
}
/** 几圈券各在哪：半径是延迟，延迟差不多的会叠成一圈，往外让到石头不碰着，次序不变；让到尺头就从外往里收。list 是 [{ id, ms }]，回 Map(id → { r, share }) */
export function circles(list, phone) {
  const { ends: [a, b], of } = latency(phone), gap = phone ? 8 : 11, L = list.map((l) => ({ id: l.id, r: of(l.ms) })).sort((p, q) => p.r - q.r);
  for (let i = 1; i < L.length; i++) L[i].r = Math.max(L[i].r, L[i - 1].r + gap);
  for (let i = L.length - 1, top = b; i >= 0; i--, top -= gap) L[i].r = Math.max(a, Math.min(L[i].r, top));
  return new Map(L.map((x) => [x.id, { r: x.r, share: (x.r - a) / (b - a) }]));
}
// 一圈里连着的几格并成一段，[从第几格, 到第几格)
export function runs(set, n) { const out = []; for (let i = 0; i < n; i++) if (set.has(i)) { if (out.at(-1)?.[1] === i) out.at(-1)[1] = i + 1; else out.push([i, i + 1]); } return out; }
