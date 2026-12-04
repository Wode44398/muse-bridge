// 工作空间（手机 FilesPanel）页栈的纯逻辑：一条路径该是哪一串页、从现在的栈到那一串怎么过去。不碰界面，单测直接跑。

/**
 * 路径 → 这一串页的描述：位置根 → … → 它自己。每一项 { kind, path, lk }，lk 是这一页的列表缓存键（认「是不是同一页」用）。
 * o.key(path)：外壳给的缓存键算法（带着当前作用域）；o.pc：「这台电脑」最底下多垫一页位置主页；o.home：只到位置主页为止。
 */
export function chainOf(path, o = {}) {
  const key = o.key || ((p) => p), out = [];
  if (o.pc) out.push({ kind: 'pchome', path: '', lk: 'pchome' });
  if (o.home && o.pc) return out;
  const segs = String(path || '').split('/').filter(Boolean);
  for (let i = 0; i <= segs.length; i++) { const p = segs.slice(0, i).join('/'); out.push({ kind: 'dir', path: p, lk: key(p) }); }
  return out;
}

/**
 * 现在的栈 cur 到想要的那一串 want 怎么过去（两边都是 { kind, lk } 的数组）：
 *   same  就是这一页（只是刷新）
 *   push  往里走：前面几层原样，后面的推进来
 *   pop   往外退：栈顶推出去，露出 want 的最后一层
 *   swap  换了一棵树（换位置、跳到别处、头一次落位）：没有方向，旧的退后、新的浮上来
 * keep＝两边从根数起相同的层数（这些页原样留用）。
 */
export function planNav(cur, want) {
  let keep = 0;
  while (keep < cur.length && keep < want.length && cur[keep].lk === want[keep].lk && cur[keep].kind === want[keep].kind) keep++;
  if (keep === cur.length && keep === want.length) return { how: 'same', keep };
  if (keep === cur.length && keep > 0) return { how: 'push', keep };
  if (keep === want.length && keep > 0) return { how: 'pop', keep };
  return { how: 'swap', keep };
}
