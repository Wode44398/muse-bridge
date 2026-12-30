// 对比页用的按行对比：首尾相同的先去掉，中间取最长公共子序列；太长时中间整段算改过，不把页面卡住
const CELLS = 4_000_000;
export function lines(a, b) {
  const A = a.split('\n'), B = b.split('\n'), out = [];
  let s = 0, ea = A.length, eb = B.length;
  while (s < ea && s < eb && A[s] === B[s]) out.push({ k: ' ', t: A[s++] });
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const n = ea - s, m = eb - s, w = m + 1, small = n * m <= CELLS, T = small ? new Uint32Array((n + 1) * w) : null;
  if (T) for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * w + j] = A[s + i] === B[s + j] ? T[(i + 1) * w + j + 1] + 1 : Math.max(T[(i + 1) * w + j], T[i * w + j + 1]);
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (T && i < n && j < m && A[s + i] === B[s + j]) { out.push({ k: ' ', t: A[s + i++] }); j++; }
    else if (i < n && (j >= m || !T || T[(i + 1) * w + j] >= T[i * w + j + 1])) out.push({ k: '-', t: A[s + i++] });
    else out.push({ k: '+', t: B[s + j++] });
  }
  for (let x = ea; x < A.length; x++) out.push({ k: ' ', t: A[x] });
  return out;
}
/** 连着没改的超过 4 行就收成一条 */
export function diff(a, b) {
  const L = lines(a, b), out = [];
  let run = [];
  const flush = (end) => {
    const head = out.length ? 1 : 0, tail = end ? 0 : 1;
    if (run.length > 4) out.push(...run.slice(0, head), { k: '…', n: run.length - head - tail }, ...run.slice(run.length - tail)); else out.push(...run);
    run = [];
  };
  for (const x of L) { if (x.k === ' ') run.push(x); else { flush(false); out.push(x); } }
  flush(true);
  const count = (k) => L.filter((x) => x.k === k).length;
  return { lines: out, add: count('+'), del: count('-'), same: count('+') + count('-') === 0 };
}
