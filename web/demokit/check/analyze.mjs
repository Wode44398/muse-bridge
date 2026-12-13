// 逐帧画面与元素轨迹的分析。输入都是 CSS 像素分辨率的灰度帧（Uint8Array，w×h）。
//
// 闪一下：某处第 t 帧和前后两帧都差得多、前后两帧彼此却差不多（变过去又变回来），且成片（开运算去掉文字笔画、细边那种细碎的）。
// 撕裂：同一个动作再演一遍，主线程按手机节奏掉帧、合成线程照走。只靠一只表驱动的画面，掉帧时只会整块停一下，
//      每一帧都能在正常那一遍里找到一模一样的；分给两边驱动的，会出现正常那一遍里从没出现过的画面，或者局部时间往回跳。
// 来回跳 / 跳了又回：元素位置逐帧序列里短时间内多次反向，或者突然挪开又挪回原处（新旧两份同时占位、滚动条冒出来之类）。

// —— 形态学与连通域 ——
function erode(m, w, h, r) { return morph(m, w, h, r, true); }
function dilate(m, w, h, r) { return morph(m, w, h, r, false); }
function morph(m, w, h, r, isErode) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = isErode ? 1 : 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        const s = xx < 0 || xx >= w ? (isErode ? 0 : 0) : m[o + xx];
        if (isErode ? !s : s) { v = isErode ? 0 : 1; break; }
      }
      tmp[o + x] = v;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let v = isErode ? 1 : 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        const s = yy < 0 || yy >= h ? 0 : tmp[yy * w + x];
        if (isErode ? !s : s) { v = isErode ? 0 : 1; break; }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}
function components(m, w, h, minArea, scale = 1) {
  const seen = new Uint8Array(w * h), out = [], stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!m[i] || seen[i]) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0;
    stack.push(i); seen[i] = 1;
    while (stack.length) {
      const j = stack.pop(), x = j % w, y = (j / w) | 0;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (m[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    if (area >= minArea) out.push({ area: area * scale * scale, box: [x0 * scale, y0 * scale, (x1 - x0 + 1) * scale, (y1 - y0 + 1) * scale] });
  }
  return mergeBoxes(out);
}
// 相距很近的框并成一个，报告里不至于一处毛病画十几个框
function mergeBoxes(list, gap = 10) {
  const boxes = list.map((c) => ({ ...c, box: [...c.box] }));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].box, b = boxes[j].box;
      if (a[0] - gap <= b[0] + b[2] && b[0] - gap <= a[0] + a[2] && a[1] - gap <= b[1] + b[3] && b[1] - gap <= a[1] + a[3]) {
        const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
        boxes[i] = { area: boxes[i].area + boxes[j].area, box: [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y] };
        boxes.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  return boxes;
}

// 这一块是不是只是在移动（快速平移的文字笔画前后各亮暗一次、边移边淡入淡出），而不是闪了一下。
// 做法：把前后两帧各自对齐到这一帧（有纹理的按形状对齐，允许明暗不同；纯色块按亮度对齐），再比明暗的先后：
// 这一帧夹在对齐后的前后两帧之间 = 移动 + 淡入淡出；比两边都亮（或都暗）= 闪了一下（换材质、换贴图）。
function explainedByMotion(F, t, box, w, h, { R = 80, tol = 7, flash = 6 } = {}) {
  const pad = 3;
  const x0 = Math.max(0, box[0] - pad), y0 = Math.max(0, box[1] - pad);
  const x1 = Math.min(w, box[0] + box[2] + pad), y1 = Math.min(h, box[1] + box[3] + pad);
  const cur = F[t];
  const stride = (x1 - x0) * (y1 - y0) > 4000 ? 2 : 1;
  let s1 = 0, s2 = 0, cnt = 0;
  for (let y = y0; y < y1; y += stride) for (let x = x0; x < x1; x += stride) { const v = cur[y * w + x]; s1 += v; s2 += v * v; cnt++; }
  const mc = s1 / cnt, sc = Math.sqrt(Math.max(0, s2 / cnt - mc * mc));
  const textured = sc >= 10;
  const at = (ref, dx, dy) => {
    let ad = 0, r1 = 0, r2 = 0, cr = 0, n = 0;
    for (let y = y0; y < y1; y += stride) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) return null;
      for (let x = x0; x < x1; x += stride) {
        const xx = x + dx;
        if (xx < 0 || xx >= w) return null;
        const c = cur[y * w + x], r = ref[yy * w + xx];
        ad += Math.abs(c - r); r1 += r; r2 += r * r; cr += c * r; n++;
      }
    }
    const mr = r1 / n, sr = Math.sqrt(Math.max(0, r2 / n - mr * mr));
    const ncc = textured && sr >= 4 ? (cr / n - mc * mr) / (sc * sr) : -1;
    return { mad: ad / n, ncc, mean: mr, cost: textured ? 1 - ncc : ad / n };
  };
  const align = (ref) => {
    let best = null, bx = 0, by = 0;
    for (let dy = -R; dy <= R; dy += 4) for (let dx = -R; dx <= R; dx += 4) {
      const m = at(ref, dx, dy);
      if (m && (!best || m.cost < best.cost)) { best = m; bx = dx; by = dy; }
    }
    for (let dy = by - 3; dy <= by + 3; dy++) for (let dx = bx - 3; dx <= bx + 3; dx++) {
      const m = at(ref, dx, dy);
      if (m && m.cost < best.cost) best = m;
    }
    if (!best) return { ok: false };
    return { ok: textured ? best.ncc >= 0.8 || best.mad <= tol : best.mad <= tol, mean: best.mean };
  };
  const a = align(F[t - 1]), b = align(F[t + 1]);
  if (!a.ok && !b.ok) return false;
  if (a.ok && b.ok) {
    const d1 = mc - a.mean, d2 = mc - b.mean;
    if (Math.sign(d1) === Math.sign(d2) && Math.min(Math.abs(d1), Math.abs(d2)) > flash) return false;
  }
  return true;
}

// 3×3 均值模糊：比「挪了位置的自己」时抹平亚像素位置不同带来的抗锯齿差异（快速平移的文字每帧落在不同的亚像素上）
function blur(f, w, h) {
  const tmp = new Uint16Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    tmp[i] = f[i] + (x > 0 ? f[i - 1] : f[i]) + (x < w - 1 ? f[i + 1] : f[i]);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    out[i] = Math.round((tmp[i] + (y > 0 ? tmp[i - w] : tmp[i]) + (y < h - 1 ? tmp[i + w] : tmp[i])) / 9);
  }
  return out;
}

// —— 闪一下 ——
export function blips(F, w, h, { th = 20, r = 2, minArea = 36 } = {}) {
  const soft = new Map();
  const softOf = (k) => { if (!soft.has(k)) soft.set(k, blur(F[k], w, h)); return soft.get(k); };
  const n = w * h, mask = new Uint8Array(n), out = [];
  for (let t = 1; t < F.length - 1; t++) {
    const a = F[t - 1], b = F[t], c = F[t + 1];
    let any = false;
    for (let i = 0; i < n; i++) {
      const d1 = b[i] - a[i], d2 = b[i] - c[i];
      let on = 0;
      if ((d1 > th && d2 > th) || (d1 < -th && d2 < -th)) {
        const d3 = c[i] - a[i];
        if (Math.abs(d3) * 2 < Math.min(Math.abs(d1), Math.abs(d2))) on = 1;
      }
      mask[i] = on;
      if (on) any = true;
    }
    if (!any) continue;
    let comps = components(dilate(erode(mask, w, h, r), w, h, r), w, h, minArea);
    if (comps.length) {
      const S = [softOf(t - 1), softOf(t), softOf(t + 1)];
      comps = comps.filter((c) => !explainedByMotion(S, 1, c.box, w, h));
    }
    if (comps.length) out.push({ frame: t, boxes: comps.map((c) => c.box), area: comps.reduce((s, c) => s + c.area, 0) });
  }
  return out;
}

// —— 撕裂（卡顿那一遍对照正常那一遍）——
function half(F, w, h) {
  const hw = w >> 1, hh = h >> 1, out = new Uint8Array(hw * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    const i = 2 * y * w + 2 * x;
    out[y * hw + x] = (F[i] + F[i + 1] + F[i + w] + F[i + w + 1]) >> 2;
  }
  return out;
}
// stalled[t]：卡顿那一遍第 t 帧主线程是否停着。撕裂的前提是「主线程停着的那几帧里，画面附近还有东西在动」（那是合成线程上的动画）；
// 全靠主线程推的画面，掉帧时只会整体慢下来，按帧触发的阶段（比如液面走到某处才开始显内容）会差出一两帧，那不算撕裂。
export function torn(N, B, w, h, { stalled = [], th = 24, frac = 0.04, block = 12, win = 24, minBlocks = 1, near = 2, recent = 6 } = {}) {
  const hw = w >> 1, hh = h >> 1;
  const n = N.map((f) => half(f, w, h)), b = B.map((f) => half(f, w, h));
  const bw = Math.ceil(hw / block), bh = Math.ceil(hh / block), nb = bw * bh;
  const bIndex = new Int32Array(hw * hh), bSize = new Float32Array(nb);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) { const k = ((y / block) | 0) * bw + ((x / block) | 0); bIndex[y * hw + x] = k; bSize[k]++; }
  // 正常那一遍里从头到尾没变过的块不看（背景、静态区域）
  const active = new Uint8Array(nb);
  for (let s = 1; s < n.length; s++) { const p = n[s - 1], q = n[s]; for (let i = 0; i < p.length; i++) if (Math.abs(p[i] - q[i]) > th) active[bIndex[i]] = 1; }
  const cnt = new Float32Array(nb);
  const diff = (X, Y) => { cnt.fill(0); for (let i = 0; i < X.length; i++) if (Math.abs(X[i] - Y[i]) > th) cnt[bIndex[i]]++; for (let k = 0; k < nb; k++) cnt[k] /= bSize[k]; return cnt; };
  // 允许一两个像素的错位：帧间隔被拉长时，只靠一只表的画面也会落在正常那一遍两帧「之间」，边缘差一两个像素，那不是撕裂
  const shifted = (X, Y, k) => {
    const bx = (k % bw) * block, by = ((k / bw) | 0) * block;
    let best = Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      let c = 0, m = 0;
      for (let y = by; y < Math.min(hh, by + block); y++) {
        const yy = y + dy;
        if (yy < 0 || yy >= hh) continue;
        for (let x = bx; x < Math.min(hw, bx + block); x++) {
          const xx = x + dx;
          if (xx < 0 || xx >= hw) continue;
          m++;
          if (Math.abs(X[y * hw + x] - Y[yy * hw + xx]) > th) c++;
        }
      }
      if (m) best = Math.min(best, c / m);
    }
    return best;
  };
  // 主线程停着的帧里变了的块（合成线程在动的地方）
  const moving = b.map((f, t) => {
    if (!t || !stalled[t]) return null;
    const d = diff(f, b[t - 1]);
    const m = new Uint8Array(nb);
    let any = false;
    for (let k = 0; k < nb; k++) if (d[k] > frac) { m[k] = 1; any = true; }
    return any ? m : null;
  });
  const compNear = (t, k) => {
    const kx = k % bw, ky = (k / bw) | 0;
    for (let u = Math.max(1, t - recent); u <= t; u++) {
      const m = moving[u];
      if (!m) continue;
      for (let dy = -near; dy <= near; dy++) for (let dx = -near; dx <= near; dx++) {
        const x = kx + dx, y = ky + dy;
        if (x >= 0 && y >= 0 && x < bw && y < bh && m[y * bw + x]) return true;
      }
    }
    return false;
  };
  if (!moving.some(Boolean)) return [];
  const out = [];
  let prevS = null;
  for (let t = 0; t < b.length; t++) {
    const best = new Float32Array(nb).fill(Infinity), bestS = new Int32Array(nb).fill(-1);
    for (let s = Math.min(t, n.length - 1); s >= Math.max(0, t - win); s--) {
      const d = diff(b[t], n[s]);
      let done = true;
      for (let k = 0; k < nb; k++) {
        if (!active[k]) continue;
        // 越晚的帧越优先：早的那帧得明显更像才换过去，免得差不多的几帧之间来回挑，误判成「倒退」
        if (d[k] < best[k] - 0.01 || (best[k] === Infinity && d[k] < Infinity)) { best[k] = d[k]; bestS[k] = s; }
        if (best[k] > 0) done = false;
      }
      if (done) break;
    }
    for (let k = 0; k < nb; k++) {
      if (!active[k] || best[k] <= frac || bestS[k] < 0) continue;
      for (const s of [bestS[k], bestS[k] + 1, bestS[k] - 1]) {
        if (s < 0 || s >= n.length || s > t) continue;
        const d = shifted(b[t], n[s], k);
        if (d < best[k]) { best[k] = d; bestS[k] = Math.max(bestS[k], s); }
      }
    }
    const self = t > 0 ? Float32Array.from(diff(b[t], b[t - 1])) : null;
    const tearMask = new Uint8Array(nb), backMask = new Uint8Array(nb);
    let tears = 0, backs = 0;
    for (let k = 0; k < nb; k++) {
      if (!active[k] || !compNear(t, k)) continue;
      if (best[k] > frac) { tearMask[k] = 1; tears++; }
      else if (prevS && prevS[k] >= 0 && bestS[k] >= 0 && bestS[k] < prevS[k] - 1 && self && self[k] > frac) { backMask[k] = 1; backs++; }
    }
    if (tears >= minBlocks) out.push({ frame: t, kind: 'tear', boxes: components(tearMask, bw, bh, 1, block * 2).map((c) => c.box), blocks: tears });
    if (backs >= minBlocks) out.push({ frame: t, kind: 'back', boxes: components(backMask, bw, bh, 1, block * 2).map((c) => c.box), blocks: backs });
    prevS = bestS;
  }
  return out;
}

// —— 静止 ——
export function still(F, w, h, live = [], { th = 3, minArea = 16 } = {}) {
  const mask = new Uint8Array(w * h);
  for (let t = 1; t < F.length; t++) { const a = F[t - 1], b = F[t]; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > th) mask[i] = 1; }
  for (const [x, y, rw, rh] of live) {
    for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(h, Math.ceil(y + rh)); yy++) for (let xx = Math.max(0, Math.floor(x)); xx < Math.min(w, Math.ceil(x + rw)); xx++) mask[yy * w + xx] = 0;
  }
  const comps = components(mask, w, h, minArea);
  return { boxes: comps.map((c) => c.box), area: comps.reduce((s, c) => s + c.area, 0) };
}

// —— 元素轨迹 ——
const AXES = ['x', 'y', '宽', '高'];
export function jumps(samples, { tremor = 0.75, jump = 4, back = 1 } = {}) {
  const series = new Map();
  samples.forEach((fr, f) => { for (const [id, x, y, w, h] of fr) { let s = series.get(id); if (!s) series.set(id, (s = [])); s[f] = [x, y, w, h]; } });
  const found = [];
  for (const [id, s] of series) {
    for (let ax = 0; ax < 4; ax++) {
      const v = [];
      for (let f = 1; f < s.length; f++) v[f] = s[f] && s[f - 1] ? s[f][ax] - s[f - 1][ax] : null;
      // 来回跳：8 帧之内反向 3 次以上（弹簧过冲一来一回间隔要长得多）
      const revs = [];
      for (let f = 2; f < v.length; f++) {
        const a = v[f - 1], c = v[f];
        if (a != null && c != null && Math.abs(a) >= tremor && Math.abs(c) >= tremor && Math.sign(a) !== Math.sign(c)) revs.push(f);
      }
      for (let i = 0; i + 2 < revs.length; i++) {
        if (revs[i + 2] - revs[i] <= 8) {
          const f = revs[i + 1];
          found.push({ id, kind: 'tremor', frame: f, axis: AXES[ax], amount: Math.max(Math.abs(v[f - 1]), Math.abs(v[f])), rect: s[f] });
          break;
        }
      }
      // 跳了又回：一帧里突然挪开 ≥ jump，停住，十二帧内又一帧反向挪 ≥ jump（新旧两份同时占位再撤掉一份、滚动条冒出又消失）。
      // 不要求回到原处：占位撤掉时往往只回一截
      for (let f = 1; f < v.length; f++) {
        if (v[f] == null || Math.abs(v[f]) < jump) continue;
        for (let g = f + 1; g < Math.min(v.length, f + 13); g++) {
          if (v[g] == null) break;
          if (Math.abs(v[g]) <= 0.5) continue;
          if (Math.abs(v[g]) >= jump && Math.sign(v[g]) !== Math.sign(v[f])) {
            const home = s[g] && s[f - 1] && Math.abs(s[g][ax] - s[f - 1][ax]) <= back;
            found.push({ id, kind: 'bounce', frame: f, until: g, axis: AXES[ax], amount: Math.abs(v[f]), back: Math.abs(v[g]), home, rect: s[f] });
            f = g;
          }
          break;
        }
      }
    }
  }
  // 一个容器挪了，它里面的每个元素都跟着挪：同一帧、同一种、同样幅度的只报面积最大的那个
  const groups = new Map();
  for (const j of found) {
    const k = `${j.kind}|${j.frame}|${j.axis}|${Math.round(j.amount)}`;
    const g = groups.get(k);
    const area = j.rect ? j.rect[2] * j.rect[3] : 0;
    if (!g) groups.set(k, { ...j, area, count: 1 });
    else { g.count++; if (area > g.area) Object.assign(g, j, { area, count: g.count }); }
  }
  return [...groups.values()];
}
