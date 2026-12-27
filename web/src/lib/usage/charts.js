// 用量页的图表：手写的 SVG / HTML，没有图表库。每个函数拿到容器与数据，画完返回根节点。
// 约定：颜色只画在图形上，文字一律用文字色；堆叠的分段之间留 2px 底色缝，不描边；提示卡里数值在前、名字在后。
import { compact, monthName, weekRowLabels } from './format.js';

const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs, kids) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k]);
  for (const c of kids || []) if (c) e.appendChild(c);
  return e;
};
const el = (tag, cls, kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (typeof kids === 'string') e.textContent = kids;
  else for (const c of kids || []) if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
};
const txt = (s, attrs) => { const t = sv('text', attrs); t.textContent = s; return t; };

/** 坐标轴上限：取 1 / 2 / 2.5 / 5 × 10ⁿ 里刚好盖住最大值的那个，再分 2–4 格 */
function axis(max) {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const p = Math.pow(10, Math.floor(Math.log10(max)));
  for (const [k, n] of [[1, 2], [1.5, 3], [2, 4], [2.5, 2], [3, 3], [4, 4], [5, 2], [6, 3], [8, 4], [10, 2]]) {
    if (k * p >= max) return { top: k * p, ticks: Array.from({ length: n + 1 }, (_, i) => (k * p * i) / n) };
  }
  return { top: 10 * p, ticks: [0, 5 * p, 10 * p] };
}

/** 顶上两角圆、底边平的柱段 */
const capped = (x, y, w, h, r) => {
  r = Math.max(0, Math.min(r, w / 2, h));
  return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
};

// ───────────────────────── 时间：堆叠柱 ─────────────────────────
// o: { bins, series:[{key,color}], pick:(bin)=>({key:值}), focus, height, xlabel:(bin,i)=>文字|'' , tip:(i)=>节点, onTip, grow }
function timeline(host, o) {
  const W = Math.max(200, host.clientWidth), H = o.height;
  const m = { l: 38, r: 1, t: 8, b: 22 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b, base = m.t + ph;
  const n = o.bins.length, band = pw / n;
  const bw = Math.max(1.2, Math.min(22, band > 12 ? band * .64 : band - (band > 9 ? 3 : band > 4 ? 1.4 : .5)));
  const ax = axis(Math.max(1, ...o.bins.map((b) => b.all)));
  const root = sv('svg', { class: 'u-tl' + (o.grow ? ' grow' : ''), width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.label });
  root.style.setProperty('--stg', (Math.min(220, n * 9) / n).toFixed(2) + 'ms');
  for (const t of ax.ticks) {
    const y = Math.round(base - (t / ax.top) * ph) + .5;
    root.appendChild(sv('line', { class: t ? 'u-grid' : 'u-base', x1: m.l, x2: W - m.r, y1: y, y2: y }));
    root.appendChild(txt(t ? compact(t) : '0', { class: 'u-tick', x: m.l - 8, y: y + 3.5, 'text-anchor': 'end' }));
  }
  const cols = [];
  o.bins.forEach((b, i) => {
    const x = m.l + i * band + (band - bw) / 2;
    const g = sv('g', { class: 'u-col' }); g.style.setProperty('--i', i);
    const vals = o.pick(b);
    const segs = o.series.map((s) => [s, vals[s.key] || 0]).filter(([, v]) => v > 0);
    let y0 = base;
    segs.forEach(([s, v], k) => {
      const h = Math.max(.9, (v / ax.top) * ph);
      const last = k === segs.length - 1;
      const gap = last ? 0 : bw >= 5 && h > 4 ? 2 : h > 2 ? .8 : 0;
      const dim = o.focus && o.focus !== s.key;
      const a = { class: 'u-bar' + (dim ? ' dim' : ''), fill: dim ? 'var(--c0)' : s.color };
      g.appendChild(last ? sv('path', { ...a, d: capped(x, y0 - h, bw, h, 4) }) : sv('rect', { ...a, x, y: y0 - h + gap, width: bw, height: Math.max(.6, h - gap) }));
      y0 -= h;
    });
    cols.push({ g, x: x + bw / 2, top: y0 });
    root.appendChild(g);
    const lab = o.xlabel(b, i);
    if (lab) root.appendChild(txt(lab, { class: 'u-tick', x: Math.max(m.l + 2, Math.min(W - 2, m.l + (i + .5) * band)), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }));
  });
  // 整块绘图区接指针：按横坐标找柱子，不用对准那根细柱
  const hit = sv('rect', { class: 'u-hit', x: m.l, y: 0, width: pw, height: base + 2, fill: 'transparent' });
  let cur = -1;
  const at = (ev) => {
    const r = root.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.floor(((ev.clientX - r.left) * (W / r.width) - m.l) / band)));
    if (i === cur) return;
    if (cur >= 0) cols[cur].g.classList.remove('u-on');
    cur = i; cols[i].g.classList.add('u-on'); root.classList.add('u-probing');
    const k = r.width / W;
    o.onTip(o.tip(i), r.left + cols[i].x * k, r.top + Math.min(cols[i].top, base - 24) * k);
  };
  const off = () => { if (cur >= 0) cols[cur].g.classList.remove('u-on'); cur = -1; root.classList.remove('u-probing'); o.onTip(null); };
  hit.addEventListener('pointermove', at); hit.addEventListener('pointerdown', at);
  hit.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') off(); });
  root.appendChild(hit);
  root._off = off;
  host.replaceChildren(root);
  return root;
}

// ───────────────────────── 流向：agent → 模型 ─────────────────────────
// o: { left:[{key,name,v,color}], right:[...], links:[{s,t,v}], colorSide:'left'|'right', focus, height, narrow, onTip, tipNode, tipLink }
function alluvial(host, o) {
  const W = Math.max(240, host.clientWidth), H = o.height;
  const padL = o.narrow ? 92 : 132, padR = o.narrow ? 124 : 168, nodeW = 5, top = 22, bot = 10;
  const x0 = padL, x1 = W - padR - nodeW;
  const total = o.left.reduce((s, n) => s + n.v, 0) || 1;
  const lay = (nodes) => {
    // 每个节点连同它的标签至少占 20px 高；三轮迭代把比例尺和间距对齐
    const minSlot = 20, gap0 = 6;
    let scale = (H - top - bot - gap0 * (nodes.length - 1)) / total;
    let gaps = [];
    for (let it = 0; it < 4; it++) {
      gaps = nodes.map((n) => Math.max(gap0, minSlot - n.v * scale));
      gaps[gaps.length - 1] = 0;
      scale = (H - top - bot - gaps.reduce((s, g) => s + g, 0)) / total;
    }
    return { scale, gaps };
  };
  const L = lay(o.left), R = lay(o.right);
  const scale = Math.min(L.scale, R.scale);
  const place = (nodes, gaps) => {
    const used = nodes.reduce((s, n, i) => s + n.v * scale + gaps[i], 0);
    let y = top + (H - top - bot - used) / 2;
    return nodes.map((n, i) => { const h = Math.max(1.5, n.v * scale); const p = { ...n, y, h, so: 0 }; y += h + gaps[i]; return p; });
  };
  const ln = place(o.left, L.gaps), rn = place(o.right, R.gaps);
  const li = Object.fromEntries(ln.map((n) => [n.key, n])), ri = Object.fromEntries(rn.map((n) => [n.key, n]));
  const root = sv('svg', { class: 'u-al', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.label });
  root.appendChild(txt(o.heads[0], { class: 'u-al-h', x: x0 + nodeW, y: 10, 'text-anchor': 'end' }));
  root.appendChild(txt(o.heads[1], { class: 'u-al-h', x: x1, y: 10 }));
  const gl = sv('g', { class: 'u-al-links' });
  const xm = (x0 + nodeW + x1) / 2;
  const linkEls = [];
  // 连线按两端的固定顺序排：左端按右侧节点顺序叠，右端按左侧节点顺序叠
  const links = o.links.filter((k) => k.v > 0 && li[k.s] && ri[k.t]).sort((a, b) => ln.indexOf(li[a.s]) - ln.indexOf(li[b.s]) || rn.indexOf(ri[a.t]) - rn.indexOf(ri[b.t]));
  for (const k of links) { const s = li[k.s]; k.sy = s.y + s.so; k.sh = Math.max(.8, k.v * scale); s.so += k.v * scale; }
  for (const k of [...links].sort((a, b) => rn.indexOf(ri[a.t]) - rn.indexOf(ri[b.t]) || ln.indexOf(li[a.s]) - ln.indexOf(li[b.s]))) { const t = ri[k.t]; k.ty = t.y + t.so; t.so += k.v * scale; }
  const fk = (k) => (o.colorSide === 'left' ? k.s : k.t);
  for (const k of links) {
    const a = x0 + nodeW + 2, b = x1 - 2;
    const d = `M${a} ${k.sy}C${xm} ${k.sy} ${xm} ${k.ty} ${b} ${k.ty}V${k.ty + k.sh}C${xm} ${k.ty + k.sh} ${xm} ${k.sy + k.sh} ${a} ${k.sy + k.sh}Z`;
    const dim = o.focus && o.focus !== fk(k);
    const p = sv('path', { class: 'u-al-l' + (dim ? ' dim' : ''), d, fill: dim ? 'var(--c0)' : (o.colorSide === 'left' ? li[k.s] : ri[k.t]).color });
    p.addEventListener('pointerenter', (ev) => { if (ev.pointerType !== 'mouse') return; light((q) => q === k); o.onTip(o.tipLink(k), ev.clientX, ev.clientY - 8); });
    p.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') o.onTip(o.tipLink(k), ev.clientX, ev.clientY - 8); });
    p.addEventListener('pointerleave', () => { light(null); o.onTip(null); });
    p.addEventListener('click', (ev) => { light((q) => q === k); o.onTip(o.tipLink(k), ev.clientX, ev.clientY - 8); ev.stopPropagation(); });
    linkEls.push([k, p]); gl.appendChild(p);
  }
  root.appendChild(gl);
  function light(test) {
    root.classList.toggle('u-lit', !!test);
    for (const [k, p] of linkEls) p.classList.toggle('u-on', !!test && test(k));
  }
  const node = (n, side) => {
    const x = side === 'left' ? x0 : x1;
    const colored = o.colorSide === side;
    const dim = colored && o.focus && o.focus !== n.key;
    const g = sv('g', { class: 'u-al-n' + (colored ? ' pick' : ''), tabindex: colored ? 0 : null });
    g.appendChild(sv('rect', { x, y: n.y, width: nodeW, height: n.h, rx: Math.min(2.5, n.h / 2), fill: colored ? (dim ? 'var(--c0)' : n.color) : 'var(--ink-2)' }));
    const tx = side === 'left' ? x - 10 : x + nodeW + 10, anchor = side === 'left' ? 'end' : 'start';
    const cy = n.y + n.h / 2;
    const two = n.h >= 30;                                            // 够高就名字一行、数字一行
    const name = txt(n.name, { class: 'u-al-t', x: tx, y: two ? cy - 2 : cy + 4, 'text-anchor': anchor });
    g.appendChild(name);
    if (two) g.appendChild(txt(compact(n.v), { class: 'u-al-v', x: tx, y: cy + 13, 'text-anchor': anchor }));
    // 接指针的透明块：盖住标签和节点
    const hx = side === 'left' ? 0 : x - 4, hw = side === 'left' ? x0 + nodeW + 4 : W - hx;
    const hitr = sv('rect', { x: hx, y: n.y - 3, width: hw, height: Math.max(20, n.h + 6), fill: 'transparent' });
    g.appendChild(hitr);
    const test = (k) => (side === 'left' ? k.s : k.t) === n.key;
    const show = () => { const r = root.getBoundingClientRect(); light(test); o.onTip(o.tipNode(n, side), r.left + (side === 'left' ? x0 + nodeW + 16 : x1 - 16), r.top + n.y + n.h / 2, side === 'left' ? 'start' : 'end'); };
    g.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') show(); });
    g.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') { light(null); o.onTip(null); } });
    g.addEventListener('focus', show); g.addEventListener('blur', () => { light(null); o.onTip(null); });
    g.addEventListener('click', (ev) => { ev.stopPropagation(); if (colored) o.onPick(n.key); else show(); });
    return g;
  };
  for (const n of ln) root.appendChild(node(n, 'left'));
  for (const n of rn) root.appendChild(node(n, 'right'));
  root._off = () => { light(null); };
  host.replaceChildren(root);
  return root;
}

// ───────────────────────── 时段：星期 × 小时 ─────────────────────────
const level = (v, max) => (v <= 0 ? 0 : v < max * .08 ? 1 : v < max * .28 ? 2 : v < max * .6 ? 3 : 4);
function heat(host, o) {
  const W = Math.max(220, host.clientWidth);
  const lw = 30, gap = 2.5, cw = (W - lw - gap * 23) / 24, ch = Math.min(cw, 17), top = 2;
  const H = top + 7 * ch + 6 * gap + 20;
  const max = Math.max(1, ...o.values);
  const rows = weekRowLabels();
  const root = sv('svg', { class: 'u-hm', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.label });
  for (let r = 0; r < 7; r++) {
    root.appendChild(txt(rows[r], { class: 'u-tick', x: 0, y: top + r * (ch + gap) + ch / 2 + 3.5 }));
    for (let c = 0; c < 24; c++) {
      const v = o.values[r * 24 + c];
      const cell = sv('rect', { class: 'u-hm-c u-l' + level(v, max), x: lw + c * (cw + gap), y: top + r * (ch + gap), width: cw, height: ch, rx: 2.5 });
      const show = () => { const b = cell.getBoundingClientRect(); o.onTip(o.tip(r, c, v), b.left + b.width / 2, b.top); };
      cell.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') show(); });
      cell.addEventListener('pointerleave', () => o.onTip(null));
      cell.addEventListener('click', (ev) => { ev.stopPropagation(); show(); });
      root.appendChild(cell);
    }
  }
  for (const c of [0, 6, 12, 18, 23]) root.appendChild(txt(String(c).padStart(2, '0'), { class: 'u-tick', x: lw + c * (cw + gap) + cw / 2, y: H - 5, 'text-anchor': 'middle' }));
  host.replaceChildren(root);
  return root;
}

// ───────────────────────── 年历带：既是每天的用量，也是选范围的地方 ─────────────────────────
/** 把一圈直角折线的每个拐角抹圆 */
function roundPoly(pts, r) {
  const n = pts.length; let d = '';
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const ra = Math.min(r, la / 2), rb = Math.min(r, lb / 2);
    const s = [p[0] + ((a[0] - p[0]) / la) * ra, p[1] + ((a[1] - p[1]) / la) * ra];
    const e = [p[0] + ((b[0] - p[0]) / lb) * rb, p[1] + ((b[1] - p[1]) / lb) * rb];
    d += (i ? 'L' : 'M') + s[0].toFixed(2) + ' ' + s[1].toFixed(2) + 'Q' + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + ' ' + e[0].toFixed(2) + ' ' + e[1].toFixed(2);
  }
  return d + 'Z';
}
// o: { daily, today, first, d0, d1, onRange(d0,d1), onTip, tip(d) }
function calendar(host, o) {
  const W = Math.max(200, host.clientWidth);
  const gap = W > 560 ? 3 : 2.5;
  const weeks = Math.max(12, Math.min(53, Math.floor((W + gap) / (W > 560 ? 14.4 : 13.4))));
  const cell = (W - gap * (weeks - 1)) / weeks, pitch = cell + gap, top = 18;
  const H = top + 7 * cell + 6 * gap + 3;
  const dateOf = o.dateOf;
  const rowT = (dateOf(o.today).getDay() + 6) % 7;
  const start = o.today - rowT - 7 * (weeks - 1);                     // 最左上角那一格是哪一天（周一）
  const pos = (d) => { const i = d - start; return [Math.floor(i / 7), i % 7]; };
  const lo = Math.max(0, start);
  let max = 1; for (let d = lo; d <= o.today; d++) if (o.daily[d] > max) max = o.daily[d];
  const root = sv('svg', { class: 'u-cal' + (o.quiet ? ' quiet' : ''), width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.label });
  let lastM = -1, lastC = -9;
  for (let c = 0; c < weeks; c++) {
    const d = start + c * 7;                                           // 这一列的周一
    if (d + 6 < lo) continue;
    const mth = dateOf(Math.max(lo, d)).getMonth();
    if (mth === lastM) continue;
    lastM = mth;
    if (c - lastC < 3 || c > weeks - 2) continue;                      // 挨得太近或贴着右边就不写
    root.appendChild(txt(monthName(dateOf(Math.max(lo, d))), { class: 'u-tick', x: c * pitch, y: 10 })); lastC = c;
  }
  const cells = new Map();
  const gc = sv('g', {});
  for (let d = lo; d <= o.today; d++) {
    const [c, r] = pos(d);
    const e = sv('rect', { class: 'u-cal-c u-l' + level(o.daily[d], max * .85), x: c * pitch, y: top + r * pitch, width: cell, height: cell, rx: Math.min(3, cell / 4) });
    cells.set(d, e); gc.appendChild(e);
  }
  root.appendChild(gc);
  const ring = sv('path', { class: 'u-cal-ring' });
  root.appendChild(ring);
  const X = (c) => c * pitch - gap / 2, Y = (r) => top + r * pitch - gap / 2;
  function draw(a, b) {
    a = Math.max(lo, a); b = Math.min(o.today, b);
    cells.forEach((e, d) => e.classList.toggle('u-out', d < a || d > b));
    const [c0, r0] = pos(a), [c1, r1] = pos(b);
    let pts;
    if (c0 === c1) pts = [[X(c0), Y(r0)], [X(c0 + 1), Y(r0)], [X(c0 + 1), Y(r1 + 1)], [X(c0), Y(r1 + 1)]];
    else {
      pts = [[X(c0), Y(r0)], [X(c0 + 1), Y(r0)]];
      if (r0 > 0) pts.push([X(c0 + 1), Y(0)]); else pts.pop();
      pts.push([X(c1 + 1), Y(0)]);
      if (r1 < 6) pts.push([X(c1 + 1), Y(r1 + 1)], [X(c1), Y(r1 + 1)], [X(c1), Y(7)]); else pts.push([X(c1 + 1), Y(7)]);
      pts.push([X(c0), Y(7)]);
    }
    ring.setAttribute('d', roundPoly(pts, 4.5));
  }
  if (o.quiet) { host.replaceChildren(root); return root; }                // 还没有记录：只摆空格子，不接操作
  draw(o.d0, o.d1);
  // 点一格选一天，横着拖选一段
  const dayAt = (ev) => {
    const b = root.getBoundingClientRect(), k = W / b.width;
    const c = Math.max(0, Math.min(weeks - 1, Math.floor(((ev.clientX - b.left) * k + gap / 2) / pitch)));
    const r = Math.max(0, Math.min(6, Math.floor(((ev.clientY - b.top) * k - top + gap / 2) / pitch)));
    return Math.max(lo, Math.min(o.today, start + c * 7 + r));
  };
  let anchor = null, moved = false;
  root.addEventListener('pointerdown', (ev) => { anchor = dayAt(ev); moved = false; try { root.setPointerCapture(ev.pointerId); } catch {} root.classList.add('u-drag'); draw(anchor, anchor); o.onTip(null); });
  root.addEventListener('pointermove', (ev) => {
    const d = dayAt(ev);
    if (anchor == null) { if (ev.pointerType === 'mouse') { const e = cells.get(d); if (e) { const b = e.getBoundingClientRect(); o.onTip(o.tip(d), b.left + b.width / 2, b.top); } } return; }
    if (d !== anchor) moved = true;
    draw(Math.min(anchor, d), Math.max(anchor, d));
  });
  const end = (ev, ok) => {
    if (anchor == null) return;
    const d = ok ? dayAt(ev) : anchor, a = anchor; anchor = null; root.classList.remove('u-drag');
    if (ok) o.onRange(Math.min(a, d), Math.max(a, d)); else draw(o.d0, o.d1);
  };
  root.addEventListener('pointerup', (ev) => end(ev, true));
  root.addEventListener('pointercancel', (ev) => end(ev, false));
  root.addEventListener('pointerleave', () => { if (anchor == null) o.onTip(null); });
  root._draw = draw;
  host.replaceChildren(root);
  return root;
}

export { timeline, alluvial, heat, calendar };
