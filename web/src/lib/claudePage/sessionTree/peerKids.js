// Claude 侧栏的会话树里挂别家的子会话（纯函数，无 rune，node:test 直接测）。
//
// 数据：GET /api/collab/family?agent=claude 的 links（一端是 Claude 的父子关系，换成 lib/sessionFamily/targets.js 的统一形状）。
//   · 父会话是 Claude、子会话是别家的：侧栏里父会话那一家子下面追加一行叶子（点了进那一家的分页）；
//   · 子会话是 Claude、父会话是别家的：这条 Claude 会话行首标「谁开的」。
// 侧栏的一家子：列表里根在前、名下的子行紧跟（sessionTree.nestFamilies 排好的），parentId 是顶层祖先，只缩一级。
// 别家的叶子挂在它父会话所在那一家子的末尾；那一家子被折起时不出；父会话不在这一段列表里（别的组、没翻到）时不出。

/** Claude 父会话 id → 名下别家的子会话 [{ id, agent, title, name, at }]，新的在前。 */
export function peerKidsByParent(links) {
  const out = new Map();
  for (const l of links || []) {
    if (!l || !l.child || !l.parent) continue;
    if ((l.parentAgent || 'claude') !== 'claude' || !l.agent || l.agent === 'claude') continue;
    if (!out.has(l.parent)) out.set(l.parent, []);
    const list = out.get(l.parent);
    if (list.some((k) => k.id === l.child)) continue;
    list.push({ id: l.child, agent: l.agent, title: l.title || '', name: l.name || '', at: Number(l.at) || 0 });
  }
  for (const list of out.values()) list.sort((a, b) => b.at - a.at);
  return out;
}

/** 别家开的 Claude 会话：Claude 会话 id → 开它的那一家。 */
export function openersOf(links) {
  const out = new Map();
  for (const l of links || []) {
    if (!l || !l.child || (l.agent || 'claude') !== 'claude') continue;
    const pa = l.parentAgent || 'claude';
    if (pa !== 'claude') out.set(l.child, pa);
  }
  return out;
}

const rootIn = (s, ids) => (s.parentId && ids.has(s.parentId) ? s.parentId : s.id);

/** 一段列表里每一家子（按根）名下别家子会话的条数（给父行的折叠钮；没摘折叠前数）。 */
export function peerCounts(list, kids) {
  const out = new Map();
  if (!kids || !kids.size || !list || !list.length) return out;
  const ids = new Set(list.map((s) => s.id));
  for (const s of list) {
    const n = (kids.get(s.id) || []).length;
    if (!n) continue;
    const root = rootIn(s, ids);
    out.set(root, (out.get(root) || 0) + n);
  }
  return out;
}

/**
 * 侧栏这一段（已排好、已按折叠与分页摘过的行）里，别家的叶子挂在哪一行后面：Map 行 id → 叶子 []。
 * folded：famFolded（根 id → true）。
 */
export function placePeerKids(rows, kids, folded = {}) {
  const out = new Map();
  if (!kids || !kids.size || !rows || !rows.length) return out;
  const ids = new Set(rows.map((s) => s.id));
  const last = new Map();                 // 根 id → 这一家子在这一段里的最后一行
  for (const s of rows) last.set(rootIn(s, ids), s.id);
  for (const s of rows) {
    const list = kids.get(s.id);
    if (!list || !list.length) continue;
    const root = rootIn(s, ids);
    if (folded && folded[root]) continue;
    const at = last.get(root);
    if (!out.has(at)) out.set(at, []);
    out.get(at).push(...list);
  }
  return out;
}
