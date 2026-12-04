// 工作区卡片的平铺树（纯函数，不碰 DOM / Svelte；四个 agent 分页的工作区共用这一份）。
//
// 节点：{ t:'leaf', id } | { t:'row'|'col', kids:[节点…], w:[权重…] }
//   row = 孩子左右并排；col = 孩子上下叠放。
//   归一后同向容器不嵌套、容器至少两个孩子——「一列三张」就是 col[A,B,C]，
//   「一个半屏 + 两个四分之一屏」就是 row[A, col[B,C]]。
// 存在本机的那棵树里，关掉的卡也留在原位（同以前「两列的顺序是全部工具的一份排列」）：
//   摆出来的是 prune(存的树, 开着的卡)——关掉再开、换个顺序开、刷新后一张张开，都回到老位置、老大小。
//   拖动 / 拖缝改的是摆出来的那棵；落盘时用 graft 把没摆出来的卡按「挨着谁、在哪一边、相对多大」挂回去。
// 窄了摆不下那么多列时摆的是挤过的一版（squeeze）；在那种宽度下拖过 / 调过缝，改动单独记在 alt 里
//   （{ n = 当时最多并排几列, tree }），不动宽的那份——窗口贴到半屏调两下，拉宽回来多列排布还在。
//   存取入口：present（摆哪一棵）/ commit（改动落到哪一份）/ reconcile（新卡进树）。

export const GAP = 8;
// 一列最窄：两列 + 缝 + 工作区左右内边距 = 560，和 sizing.js 的两列下限一致
export const MIN_W = 269;
export const MIN_H = 120;
const AX = { left: 'row', right: 'row', top: 'col', bottom: 'col' };
const isBefore = (side) => side === 'left' || side === 'top';
const W_LO = 0.05;
const W_HI = 40;

export const leaf = (id) => ({ t: 'leaf', id });
export const row = (...kids) => ({ t: 'row', kids, w: kids.map(() => 1) });
export const col = (...kids) => ({ t: 'col', kids, w: kids.map(() => 1) });
const sum = (a) => a.reduce((s, v) => s + v, 0);
const mean = (a) => (a.length ? sum(a) / a.length : 1);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const clone = (n) => (!n ? null : n.t === 'leaf' ? { t: 'leaf', id: n.id } : { t: n.t, kids: n.kids.map(clone), w: n.w.slice() });

export function ids(n, out = []) {
  if (!n) return out;
  if (n.t === 'leaf') out.push(n.id);
  else for (const k of n.kids) ids(k, out);
  return out;
}

// 归一：单孩子容器塌成孩子（孩子接过它在上一层的权重）；同向嵌套并进上一层（权重按占比折算）
export function norm(n) {
  if (!n || n.t === 'leaf') return n || null;
  const kids = [], w = [];
  n.kids.forEach((k, i) => {
    const c = norm(k);
    if (!c) return;
    if (c.t === n.t) {
      const s = sum(c.w) || 1;
      c.kids.forEach((g, j) => { kids.push(g); w.push((n.w[i] * c.w[j]) / s); });
    } else { kids.push(c); w.push(n.w[i]); }
  });
  if (!kids.length) return null;
  if (kids.length === 1) return kids[0];
  return { t: n.t, kids, w };
}

// 读回存在本机的树：结构不对的节点丢掉、重复的卡只留第一张、权重钳进合理范围
export function sane(raw) {
  const seen = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return null;
    if (n.t === 'leaf') {
      if (typeof n.id !== 'string' || !n.id || seen.has(n.id)) return null;
      seen.add(n.id);
      return leaf(n.id);
    }
    if ((n.t !== 'row' && n.t !== 'col') || !Array.isArray(n.kids)) return null;
    const kids = [], w = [];
    n.kids.forEach((k, i) => {
      const c = walk(k);
      if (!c) return;
      const x = Array.isArray(n.w) ? n.w[i] : 1;
      kids.push(c);
      w.push(typeof x === 'number' && Number.isFinite(x) ? clamp(x, W_LO, W_HI) : 1);
    });
    return kids.length ? { t: n.t, kids, w } : null;
  };
  return norm(walk(raw));
}

export function find(n, id, parent = null, index = -1) {
  if (!n) return null;
  if (n.t === 'leaf') return n.id === id ? { node: n, parent, index } : null;
  for (let j = 0; j < n.kids.length; j++) {
    const r = find(n.kids[j], id, n, j);
    if (r) return r;
  }
  return null;
}

// 拿掉一张（返回归一后的新树；拿空了回 null）
export function remove(tree, id) {
  const strip = (n) => {
    if (n.t === 'leaf') return n.id === id ? null : leaf(n.id);
    const kids = [], w = [];
    n.kids.forEach((k, i) => { const c = strip(k); if (c) { kids.push(c); w.push(n.w[i]); } });
    return kids.length ? { t: n.t, kids, w } : null;
  };
  return tree ? norm(strip(tree)) : null;
}

// v 和 t 在起手排布里是不是同一个容器的直接孩子（同一叠 / 同一排）。
// 是的话：它俩之间是「排序」，v 带着自己原来的权重走（重排后各自大小不变）。
export function siblings(tree, v, t) {
  const a = find(tree, v), b = find(tree, t);
  if (!a || !b || !a.parent || a.parent !== b.parent) return null;
  const P = a.parent;
  return { axis: P.t, wv: P.w[a.index], wt: P.w[b.index], two: P.kids.length === 2 };
}

// v 贴着 t 的某一边放。t 的上一层正好是这个方向 → 插成它的邻居；否则把 t 那一格一分为二。
// hint = siblings() 的结果（方向一致时沿用原权重）
export function insertBeside(tree, v, t, side, hint) {
  const T = clone(tree), axis = AX[side], before = isBefore(side);
  const f = find(T, t);
  if (!f) return null;
  const keep = hint && hint.axis === axis ? hint : null;
  const nv = leaf(v), P = f.parent;
  if (P && P.t === axis) {
    const at = f.index + (before ? 0 : 1);
    P.kids.splice(at, 0, nv);
    P.w.splice(at, 0, keep ? keep.wv : mean(P.w));
    return T;
  }
  const pw = keep && keep.two ? (before ? [keep.wv, keep.wt] : [keep.wt, keep.wv]) : [1, 1];
  const pair = { t: axis, kids: before ? [nv, f.node] : [f.node, nv], w: pw };
  if (!P) return pair;
  P.kids[f.index] = pair;
  return T;
}

// v 贴着整个工作区的某一边放：左 / 右 = 占一整列，上 / 下 = 占一整行（通栏）
export function insertRoot(tree, v, side, hint) {
  if (!tree) return leaf(v);
  const T = clone(tree), axis = AX[side], before = isBefore(side);
  const keep = hint && hint.axis === axis ? hint : null;
  const nv = leaf(v);
  if (T.t === axis) {
    const at = before ? 0 : T.kids.length;
    T.kids.splice(at, 0, nv);
    T.w.splice(at, 0, keep && !keep.two ? keep.wv : mean(T.w));
    return T;
  }
  const pw = keep && keep.two ? (before ? [keep.wv, keep.wt] : [keep.wt, keep.wv]) : [1, 1];
  return { t: axis, kids: before ? [nv, T] : [T, nv], w: pw };
}

// v 原先是不是根容器的直接孩子（拖到根的同向边上时沿用原权重）
export function rootHint(tree, v) {
  const f = find(tree, v);
  if (!f || !f.parent || f.parent !== tree) return null;
  const P = f.parent, other = P.kids.length === 2 ? 1 - f.index : -1;
  return { axis: P.t, wv: P.w[f.index], wt: other >= 0 ? P.w[other] : 1, two: P.kids.length === 2 };
}

// 两张互换：形状不动，只换住户
export function swap(tree, a, b) {
  const T = clone(tree);
  const fa = find(T, a), fb = find(T, b);
  if (!fa || !fb) return null;
  fa.node.id = b; fb.node.id = a;
  return T;
}

// 只看形状（不看权重）的指纹：判「是不是同一种摆法」
export function skey(n) {
  if (!n) return '';
  if (n.t === 'leaf') return n.id;
  return (n.t === 'row' ? 'R(' : 'C(') + n.kids.map(skey).join(',') + ')';
}

// —— 尺寸 ——
export function minW(n) {
  if (!n) return 0;
  if (n.t === 'leaf') return MIN_W;
  const m = n.kids.map(minW);
  return n.t === 'row' ? sum(m) + GAP * (m.length - 1) : Math.max(...m);
}
export function minH(n) {
  if (!n) return 0;
  if (n.t === 'leaf') return MIN_H;
  const m = n.kids.map(minH);
  return n.t === 'col' ? sum(m) + GAP * (m.length - 1) : Math.max(...m);
}
// 横向最多并排几张（决定工作区要不要变宽）
export function spanX(n) {
  if (!n) return 0;
  if (n.t === 'leaf') return 1;
  const s = n.kids.map(spanX);
  return n.t === 'row' ? sum(s) : Math.max(...s);
}

// 按权重分 total，谁低于自己的下限就钉在下限、其余的重新分；最后累计取整（不留缝、不溢出）
export function distribute(total, w, mins) {
  const n = w.length;
  total = Math.max(0, total);
  let out = new Array(n).fill(0);
  if (sum(mins) >= total) out = mins.map((m) => (total * m) / (sum(mins) || 1));
  else {
    const fixed = new Array(n).fill(false);
    for (let pass = 0; pass <= n; pass++) {
      let rem = total, ws = 0;
      for (let i = 0; i < n; i++) { if (fixed[i]) rem -= mins[i]; else ws += w[i]; }
      let again = false;
      for (let i = 0; i < n; i++) {
        if (fixed[i]) { out[i] = mins[i]; continue; }
        out[i] = ws > 0 ? (rem * w[i]) / ws : rem / n;
        if (out[i] < mins[i] - 1e-6) { fixed[i] = true; again = true; }
      }
      if (!again) break;
    }
  }
  const res = [];
  let acc = 0, pos = 0;
  for (let i = 0; i < n; i++) { acc += out[i]; const e = Math.round(acc); res.push(e - pos); pos = e; }
  return res;
}

// 排出每张卡的矩形，以及所有的缝（相邻两个孩子之间那 8px：拖它调这两个的占比）。
// 缝带着它所在容器的路径（从根往下每一层的孩子序号），拖动时按路径改权重。
export function layout(n, x, y, w, h, out = { rects: {}, seams: [] }, path = []) {
  if (!n) return out;
  if (n.t === 'leaf') { out.rects[n.id] = { x, y, w, h }; return out; }
  const hz = n.t === 'row', k = n.kids.length;
  const mins = n.kids.map(hz ? minW : minH);
  const sizes = distribute((hz ? w : h) - GAP * (k - 1), n.w, mins);
  let pos = hz ? x : y;
  n.kids.forEach((kid, i) => {
    if (hz) layout(kid, pos, y, sizes[i], h, out, [...path, i]);
    else layout(kid, x, pos, w, sizes[i], out, [...path, i]);
    pos += sizes[i];
    if (i < k - 1) {
      out.seams.push({
        key: `${path.join('.')}:${i}`, path, i, axis: n.t, a: sizes[i], b: sizes[i + 1], minA: mins[i], minB: mins[i + 1],
        x: hz ? pos : x, y: hz ? y : pos, w: hz ? GAP : w, h: hz ? h : GAP,
      });
    }
    pos += GAP;
  });
  return out;
}

const nodeAt = (tree, path) => path.reduce((n, i) => (n && n.kids ? n.kids[i] : null), tree);
// 拖缝：这两个孩子的权重之和不变，按像素 a : b 重新分
export function setPair(tree, path, i, a, b) {
  const T = clone(tree), n = nodeAt(T, path);
  if (!n || !n.w || i + 1 >= n.w.length || a + b <= 0) return T;
  const pair = n.w[i] + n.w[i + 1];
  n.w[i] = clamp((pair * a) / (a + b), W_LO, W_HI);
  n.w[i + 1] = clamp(pair - n.w[i], W_LO, W_HI);
  return T;
}
// 双击缝：这一排 / 这一叠回到等分
export function evenAt(tree, path) {
  const T = clone(tree), n = nodeAt(T, path);
  if (n && n.w) n.w = n.w.map(() => 1);
  return T;
}

// —— 窄了摆不下那么多列：只改摆法、不动存着的树（宽回来还是原样）——
// 并排超过 n 张的那一排，从右边起把孩子一个个并进同一叠，直到摆得下；n = 1 时整个塌成一列（按阅读顺序）。
// 叠起来的每个孩子等高（它自己本来就是一叠的话，里面的几张分它那一份：左半屏 + 两个四分之一屏 → ½、¼、¼）。
export function squeeze(tree, n) {
  if (!tree || spanX(tree) <= n) return tree;
  const walk = (node) => {
    if (node.t === 'leaf') return node;
    let kids = node.kids.map(walk), w = node.w.slice();
    if (node.t === 'row') {
      let pile = null, wsum = 0;
      while (kids.length > 1 && sum(kids.map(spanX)) > n) {
        const k = kids.length;
        if (!pile) { pile = { t: 'col', kids: [kids[k - 1]], w: [1] }; wsum = w[k - 1]; kids[k - 1] = pile; }
        pile.kids.unshift(kids[k - 2]);
        pile.w.unshift(1);
        wsum += w[k - 2];
        kids.splice(k - 2, 1);
        w.splice(k - 2, 1);
        w[k - 2] = wsum / pile.kids.length;
      }
    }
    return { t: node.t, kids, w };
  };
  return norm(walk(tree));
}

// —— 关掉的卡留在存着的树里 ——
// 只摆 shown 里的卡：别的叶子拿掉、归一（剩下的各自接过空出来的地方）
export function prune(tree, shown) {
  const strip = (n) => {
    if (n.t === 'leaf') return shown.includes(n.id) ? leaf(n.id) : null;
    const kids = [], w = [];
    n.kids.forEach((k, i) => { const c = strip(k); if (c) { kids.push(c); w.push(n.w[i]); } });
    return kids.length ? { t: n.t, kids, w } : null;
  };
  return tree ? norm(strip(tree)) : null;
}

// 包含这几张卡的最小那一块（调用方保证这几张都在 n 里）。它是容器、而这几张只占它连着的几个孩子时，
// 带上那一段的起止序号（run）：往回挂时只和这一段结对，不把旁边不相干的孩子也拢进来。
function locate(n, want, parent = null, index = -1) {
  if (n.t === 'leaf') return { node: n, parent, index, run: null };
  const hit = [];
  for (let j = 0; j < n.kids.length; j++) {
    const c = ids(n.kids[j]).filter((v) => want.includes(v)).length;
    if (c === want.length) return locate(n.kids[j], want, n, j);
    if (c) hit.push(j);
  }
  const i = hit[0], j = hit[hit.length - 1];
  return { node: n, parent, index, run: j - i + 1 < n.kids.length ? [i, j] : null };
}
// 存着的树里此刻没摆出来的部分，各自「挨着谁」：整块都没摆出来的子树当一个整体（内部结构原样留着），
// 记下它在父容器里挨着的那个【有卡摆出来】的兄弟、在它前面还是后面、和它的大小比。
// 回的顺序就是往回挂的顺序：先里后外；同一个兄弟后面连着的几块倒着挂、前面的顺着挂，挂完次序不变。
function hiddenHomes(F, vis) {
  const out = [];
  const walk = (n) => {
    if (n.t === 'leaf') return vis.includes(n.id);
    const has = n.kids.map(walk);
    const first = has.indexOf(true);
    if (first < 0) return false;
    const home = (i, anchor, before) => ({ sub: n.kids[i], axis: n.t, anchor: ids(n.kids[anchor]), before, ratio: clamp(n.w[i] / (n.w[anchor] || 1), W_LO, W_HI) });
    for (let i = 0; i < first; i++) out.push(home(i, first, true));
    let run = [], anchor = first;
    const flush = () => { for (let r = run.length - 1; r >= 0; r--) out.push(home(run[r], anchor, false)); run = []; };
    for (let i = first + 1; i < n.kids.length; i++) {
      if (has[i]) { flush(); anchor = i; } else run.push(i);
    }
    flush();
    return true;
  };
  return walk(F) ? out : null;
}
// 照着「挨着谁」把一块挂上去（就地改 T）。vis = 摆出来的那几张：挂上去的东西再拿掉时，它们的大小必须分毫不变。
function hang(T, home, vis) {
  const have = ids(T), want = home.anchor.filter((v) => have.includes(v));
  if (!want.length) return false;
  const at = locate(T, want), N = at.node, Q = at.parent, S = clone(home.sub);
  if (at.run) {
    const [i, j] = at.run;
    const span = (list) => { let t = 0; for (let k = i; k <= j; k++) if (ids(N.kids[k]).some((v) => list.includes(v))) t += N.w[k]; return t; };
    if (N.t === home.axis) {
      const pos = home.before ? i : j + 1;
      N.kids.splice(pos, 0, S);
      N.w.splice(pos, 0, home.ratio * (span(want) || 1));
      return true;
    }
    // 这一段和它结成一对，占这一段原来的位置。这一对的权重只算段里【有卡摆出来】的孩子：
    // 没摆出来的拿掉后，这一段并回上一层，各自的权重正好还原
    const part = { t: N.t, kids: N.kids.slice(i, j + 1), w: N.w.slice(i, j + 1) };
    const pair = { t: home.axis, kids: home.before ? [S, part] : [part, S], w: home.before ? [home.ratio, 1] : [1, home.ratio] };
    const slot = span(vis) || sum(part.w);
    N.kids.splice(i, j - i + 1, pair);
    N.w.splice(i, j - i + 1, slot);
    return true;
  }
  if (Q && Q.t === home.axis) {
    const w = home.ratio * Q.w[at.index], pos = at.index + (home.before ? 0 : 1);
    Q.kids.splice(pos, 0, S);
    Q.w.splice(pos, 0, w);
    return true;
  }
  // 把那一块和它包成一对，占那一块原来的位置（就地换成容器：父节点手里的引用不变）
  const keep = N.t === 'leaf' ? leaf(N.id) : { t: N.t, kids: N.kids, w: N.w };
  delete N.id;
  N.t = home.axis;
  N.kids = home.before ? [S, keep] : [keep, S];
  N.w = home.before ? [home.ratio, 1] : [1, home.ratio];
  return true;
}
// 摆出来的排布变了（V = 新的可见树）：把存着的树 F 里没摆出来的卡挂回去，回新的存树。
// 保证 prune(结果, V 里的卡) 和 V 摆出来一模一样；没摆出来的卡留在老邻居旁边、保持相对大小、内部结构不变。
export function graft(V, F) {
  if (!V) return F || null;   // 桌上一张都没有：没什么可改的
  if (!F) return V;
  const vis = ids(V);
  if (!ids(F).some((v) => !vis.includes(v))) return V;
  const homes = hiddenHomes(F, vis);
  // 存着的卡一张都没摆出来（桌上全是新卡）：整棵旧树留在底下
  if (!homes) return norm({ t: 'col', kids: [clone(V), clone(F)], w: [1, 1] });
  const T = clone(V);
  const lost = homes.filter((h) => !hang(T, h, vis));
  let out = T;
  for (const h of lost) out = { t: 'col', kids: [out, clone(h.sub)], w: [1, 1] };
  return norm(out);
}

// 第一次开的卡落在哪：不挤就接着往下叠；再叠就挤了、又放得下新的一列，才开一列。
// ctx.fits(tree) = 这种摆法放不放得下；ctx.comfy(tree) = 最挤的那张有多宽裕（≥ 1 = 不挤）
export function smartPlace(tree, id, ctx = {}) {
  if (!tree) return leaf(id);
  const fits = ctx.fits || (() => true), comfy = ctx.comfy || (() => 1);
  const leaves = ids(tree).reverse();
  const list = [];
  for (const t of leaves) list.push(insertBeside(tree, id, t, 'bottom'));
  list.push(insertRoot(tree, id, 'left'));
  for (const t of leaves) list.push(insertBeside(tree, id, t, 'right'));
  const s0 = spanX(tree);
  let best = null, bs = null;
  for (const c of list) {
    if (!c || !fits(c)) continue;
    const cf = comfy(c);
    const sc = [Math.min(1, cf), spanX(c) > s0 ? 0 : 1, cf];
    const better = !bs || sc[0] > bs[0] + 1e-6 || (Math.abs(sc[0] - bs[0]) <= 1e-6 && (sc[1] > bs[1] || (sc[1] === bs[1] && sc[2] > bs[2] + 1e-6)));
    if (better) { best = c; bs = sc; }
  }
  return norm(best || insertBeside(tree, id, leaves[0], 'bottom') || insertRoot(tree, id, 'bottom'));
}

// 旧的「两列各一叠」排布（{ a, b } 是全部工具的一份排列 + 每张卡的高度权重）换成树：没开的卡也带上，留在老位置
export function fromLegacy(legacy, shown = []) {
  const c = (legacy && legacy.cols) || {}, w = (legacy && legacy.weights) || {};
  const seen = new Set();
  const take = (arr) => (Array.isArray(arr) ? arr : []).filter((v) => typeof v === 'string' && v && !seen.has(v) && !!seen.add(v));
  const a = take(c.a), b = take(c.b);
  for (const v of shown) if (!seen.has(v)) { seen.add(v); b.push(v); }
  const wt = (v) => (typeof w[v] === 'number' && Number.isFinite(w[v]) ? clamp(w[v], 0.15, 8) : 1);
  const stack = (arr) => (arr.length === 1 ? leaf(arr[0]) : { t: 'col', kids: arr.map(leaf), w: arr.map(wt) });
  if (!a.length && !b.length) return null;
  if (!a.length || !b.length) return norm(stack(a.length ? a : b));
  return norm({ t: 'row', kids: [stack(a), stack(b)], w: [1, 1] });
}

export const emptyLayout = () => ({ tree: null });
// 读回存在本机的那一份
export function saneLayout(raw) {
  if (!raw || typeof raw !== 'object') return emptyLayout();
  const out = { tree: sane(raw.tree) };
  const a = raw.alt, n = a && Math.round(+a.n);
  if (out.tree && a && typeof a === 'object' && n >= 1 && n <= 6) {
    const t = sane(a.tree);
    if (t) out.alt = { n, tree: t };
  }
  return out;
}

const sameSet = (a, b) => a.length === b.length && a.every((v) => b.includes(v));
// 这种宽度下用不用得上窄的那份：记的就是这个列数、卡还是那些卡
const altFor = (layout, spanMax) => {
  const a = layout.alt;
  return a && a.n === spanMax && a.tree && sameSet(ids(a.tree), ids(layout.tree)) ? a.tree : null;
};
// 此刻摆哪一棵（只含 shown 里的卡）：摆得下就是存着的那棵；摆不下用窄的那份，没有就现挤一版
export function present(layout, shown, spanMax = Infinity) {
  const main = prune(layout.tree, shown);
  if (!main || spanX(main) <= spanMax) return main;
  const alt = altFor(layout, spanMax);
  const a = alt ? prune(alt, shown) : null;
  return a && spanX(a) <= spanMax ? a : squeeze(main, spanMax);
}
// 摆出来的排布改成了 V（拖动落位 / 拖缝）：落到它来的那一份上，没摆出来的卡挂回老邻居旁边
export function commit(layout, V, spanMax = Infinity) {
  if (!V) return layout;
  const main = prune(layout.tree, ids(V));
  if (!main || spanX(main) <= spanMax) {
    const next = { tree: graft(V, layout.tree) };
    if (layout.alt) next.alt = layout.alt;
    return next;
  }
  const base = altFor(layout, spanMax) || squeeze(layout.tree, spanMax);
  return { tree: layout.tree, alt: { n: spanMax, tree: graft(V, base) } };
}

// 桌上该有哪几张（shown）和存着的树对齐：树里已经有的不动（关掉的卡本来就留在树里）；
// 从没摆过的新卡按 smartPlace 找位置（窄的那份跟着作废，回到现挤）。
// 没变化时原样回传入的那一份（引用相等），调用方据此判断要不要写回。
export function reconcile(layout, shown, ctx = {}) {
  let tree = layout.tree || null, changed = false;
  if (!tree && layout.legacy && shown.length) { tree = fromLegacy(layout.legacy, shown); changed = !!tree; }
  const have = ids(tree);
  const add = shown.filter((v) => !have.includes(v));
  if (!add.length && !changed) return { next: layout, changed: false };
  const on = shown.filter((v) => have.includes(v));
  for (const v of add) {
    tree = graft(smartPlace(prune(tree, on), v, ctx), tree);
    on.push(v);
  }
  const next = { tree };
  if (layout.alt && !add.length) next.alt = layout.alt;
  return { next, changed: true };
}
