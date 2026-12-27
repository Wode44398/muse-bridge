// 宽一点的屏（折叠屏展开、平板）上，下拉面板把各组分成左右两列。
// 会话类的一直在左、其余的一直在右：打字时结果在变，一组不会忽左忽右；「现在」里最近的会话单独占右边。
// 有一边是空的，就按高度从中间分开；只有一组时把它自己拆成两半。东西太少（不到四行）不分。
const LEFT = new Set(['ctx', 'nl', 'todo', 'run', 'next', 'top', 'ses', 'sesAll', 'title', 'body', 'arch']);
const heavy = (g) => 0.7 + g.rows.length + (g.ctx ? 1 : 0);

/** groups：[{ id, label, rows, ctx? }] → 一列或两列，每列是一串组。next：给「拆成两半」的后半组换一个键 */
export function columns(groups) {
  const n = groups.reduce((s, g) => s + g.rows.length, 0);
  if (n < 4) return [groups];
  const l = groups.filter((g) => LEFT.has(g.id)), r = groups.filter((g) => !LEFT.has(g.id));
  if (l.length && r.length) return [l, r];
  if (groups.length === 1) {
    const g = groups[0], k = Math.ceil(g.rows.length / 2);
    return [[{ ...g, rows: g.rows.slice(0, k) }], [{ ...g, id: g.id + '~', label: '', ctx: null, rows: g.rows.slice(k) }]];
  }
  const sum = groups.reduce((s, g) => s + heavy(g), 0);
  let best = 1, gap = Infinity, acc = 0;
  for (let i = 1; i < groups.length; i++) { acc += heavy(groups[i - 1]); const d = Math.abs(sum - acc * 2); if (d < gap) { gap = d; best = i; } }
  return [groups.slice(0, best), groups.slice(best)];
}
