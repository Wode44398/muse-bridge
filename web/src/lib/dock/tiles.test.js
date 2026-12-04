// 工作区卡片的平铺树：插入 / 拿掉 / 互换、尺寸与排布、窄屏摆法、关掉再开回原位、旧排布迁移。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from './tiles.js';

const L = T.leaf;
const stack3 = () => T.col(L('A'), L('B'), L('C'));
const half = () => T.row(L('A'), T.col(L('B'), L('C')));

test('三张叠一列，把一张拖到最左：一个半屏 + 两个四分之一屏', () => {
  const R = T.remove(stack3(), 'A');
  assert.equal(T.skey(R), 'C(B,C)');
  const left = T.insertRoot(R, 'A', 'left', T.rootHint(stack3(), 'A'));
  assert.equal(T.skey(left), 'R(A,C(B,C))');
  const { rects } = T.layout(left, 0, 0, 1008, 808);
  assert.deepEqual(rects.A, { x: 0, y: 0, w: 500, h: 808 });
  assert.deepEqual(rects.B, { x: 508, y: 0, w: 500, h: 400 });
  assert.deepEqual(rects.C, { x: 508, y: 408, w: 500, h: 400 });
});

test('放回原处 = 形状和起手一样；同一叠里重排，各自带着原来的大小走', () => {
  const s = stack3();
  assert.equal(T.skey(T.insertBeside(T.remove(s, 'A'), 'A', 'B', 'top', T.siblings(s, 'A', 'B'))), T.skey(s));
  const uneven = { t: 'col', kids: [L('A'), L('B'), L('C')], w: [2, 1, 1] };
  const re = T.insertBeside(T.remove(uneven, 'A'), 'A', 'C', 'bottom', T.siblings(uneven, 'A', 'C'));
  assert.equal(T.skey(re), 'C(B,C,A)');
  assert.deepEqual(re.w, [1, 1, 2]);
  const two = { t: 'col', kids: [L('A'), L('B')], w: [3, 1] };
  const tw = T.insertBeside(T.remove(two, 'A'), 'A', 'B', 'bottom', T.siblings(two, 'A', 'B'));
  assert.equal(T.skey(tw), 'C(B,A)');
  assert.deepEqual(tw.w, [1, 3]);
});

test('落在一张卡的侧边只把那一格一分为二；工作区四条边 = 整列 / 通栏；互换不改形状', () => {
  const R = T.remove(stack3(), 'A');
  assert.equal(T.skey(T.insertBeside(R, 'A', 'B', 'left')), 'C(R(A,B),C)');
  const cols = T.row(L('A'), L('B'));
  assert.equal(T.skey(T.insertRoot(cols, 'C', 'left')), 'R(C,A,B)');
  assert.equal(T.skey(T.insertRoot(cols, 'C', 'top')), 'C(C,R(A,B))');
  assert.equal(T.skey(T.swap(half(), 'A', 'B')), 'R(B,C(A,C))');
  assert.equal(T.skey(T.remove(half(), 'A')), 'C(B,C)');
  assert.equal(T.skey(T.remove(half(), 'B')), 'R(A,C)');
});

test('归一：同向嵌套并进上一层，权重按占比折算；存坏的树读回来不炸', () => {
  const nested = { t: 'row', kids: [L('A'), { t: 'row', kids: [L('B'), L('C')], w: [1, 3] }], w: [1, 1] };
  const nn = T.norm(nested);
  assert.equal(T.skey(nn), 'R(A,B,C)');
  assert.deepEqual(nn.w, [1, 0.25, 0.75]);
  assert.equal(T.sane(null), null);
  assert.equal(T.skey(T.sane({ t: 'col', kids: [L('A'), L('A'), { t: 'x' }, { t: 'leaf', id: 7 }, L('B')], w: ['bad', 1, 1, 1, 1e9] })), 'C(A,B)');
  assert.deepEqual(T.sane({ t: 'col', kids: [L('A'), L('B')], w: [-3, 1e9] }).w, [0.05, 40]);
  assert.deepEqual(T.saneLayout({ v: 1, tree: L('A'), junk: 1 }), { tree: L('A') });
  assert.deepEqual(T.saneLayout('bad'), { tree: null });
});

test('尺寸：两列的工作区正好 560；谁低于下限就钉在下限；取整不丢像素', () => {
  assert.equal(T.spanX(half()), 2);
  assert.equal(T.minW(half()) + 14, 560);
  assert.equal(T.minH(half()), 120 * 2 + 8);
  assert.deepEqual(T.distribute(600, [1, 1, 1], [120, 120, 120]), [200, 200, 200]);
  assert.deepEqual(T.distribute(600, [10, 1, 1], [120, 120, 120]), [360, 120, 120]);
  assert.equal(T.distribute(601, [1, 1], [0, 0]).reduce((s, v) => s + v, 0), 601);
  assert.deepEqual(T.distribute(100, [1, 1], [120, 120]), [50, 50]);
});

test('缝：带着所在容器的路径；拖它只改这两个的占比，双击回等分', () => {
  const { seams } = T.layout(half(), 0, 0, 1008, 808);
  assert.deepEqual(seams.map((s) => [s.key, s.axis, s.x, s.y, s.w, s.h]), [[':0', 'row', 500, 0, 8, 808], ['1:0', 'col', 508, 400, 500, 8]]);
  const dragged = T.setPair(half(), [], 0, 300, 700);
  assert.deepEqual(dragged.w.map((v) => +v.toFixed(3)), [0.6, 1.4]);
  const inner = T.setPair(half(), [1], 0, 100, 300);
  assert.deepEqual(inner.kids[1].w, [0.5, 1.5]);
  assert.deepEqual(T.evenAt(inner, [1]).kids[1].w, [1, 1]);
});

test('窄了摆不下：从右边起把相邻两块叠起来；只容一列时按阅读顺序塌成一叠', () => {
  const three = T.row(L('A'), L('B'), L('C'));
  assert.equal(T.skey(T.squeeze(three, 3)), 'R(A,B,C)');
  assert.equal(T.skey(T.squeeze(three, 2)), 'R(A,C(B,C))');
  assert.equal(T.skey(T.squeeze(three, 1)), 'C(A,B,C)');
  assert.deepEqual(T.squeeze(three, 1).w, [1, 1, 1]);
  assert.deepEqual(T.squeeze(T.row(L('A'), L('B'), L('C'), L('D')), 2).kids[1].w, [1, 1, 1]);
  assert.equal(T.skey(T.squeeze(half(), 1)), 'C(A,B,C)');
  // 左半屏 + 两个四分之一屏叠成一列：½、¼、¼
  assert.deepEqual(T.squeeze(half(), 1).w, [1, 0.5, 0.5]);
  // 列宽不一样的三列挤成两列：叠起来的那一列取它们的平均宽
  assert.deepEqual(T.squeeze({ t: 'row', kids: [L('A'), L('B'), L('C')], w: [2, 1, 3] }, 2).w, [2, 2]);
  assert.equal(T.skey(T.squeeze(T.col(T.row(L('A'), L('B')), L('C')), 1)), 'C(A,B,C)');
  const same = half();
  assert.equal(T.squeeze(same, 2), same);
});

const rectsOf = (t) => T.layout(t, 0, 0, 1200, 800).rects;
const sameRects = (a, b, tol = 1, why = '') => {
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), why);
  for (const k in a) for (const f of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(a[k][f] - b[k][f]) <= tol, `${why} ${k}.${f}: ${a[k][f]} vs ${b[k][f]}`);
};
// 小号伪随机（测试要可复现）
const rng = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
function randomTree(names, rand) {
  if (names.length === 1) return L(names[0]);
  const k = Math.min(names.length, 2 + Math.floor(rand() * 2)), parts = Array.from({ length: k }, () => []);
  names.forEach((n, i) => parts[i < k ? i : Math.floor(rand() * k)].push(n));
  return T.norm({ t: rand() < 0.5 ? 'row' : 'col', kids: parts.map((p) => randomTree(p, rand)), w: parts.map(() => 0.5 + rand() * 2) });
}

test('关掉的卡留在存着的树里：只摆开着的；换什么顺序开回来都是老位置、老大小', () => {
  const F = { t: 'col', kids: [{ t: 'row', kids: [L('browser'), L('term')], w: [0.8, 1.2] }, { t: 'row', kids: [L('review'), L('files')], w: [1, 1] }], w: [1.3, 0.7] };
  assert.equal(T.skey(T.prune(F, ['review'])), 'review');
  assert.equal(T.skey(T.prune(F, ['review', 'browser'])), 'C(browser,review)');
  assert.equal(T.skey(T.prune(F, ['review', 'browser', 'term'])), 'C(R(browser,term),review)');
  assert.equal(T.prune(F, []), null);
  sameRects(rectsOf(T.prune(F, ['browser', 'term', 'review', 'files'])), rectsOf(F), 0);
  // 只摆一部分时，剩下的接过空出来的地方、彼此的比例不变
  const part = T.layout(T.prune(F, ['browser', 'review', 'files']), 0, 0, 1000, 1000).rects;
  assert.equal(part.browser.w, 1000);
  assert.equal(part.browser.h, T.layout(F, 0, 0, 1000, 1000).rects.browser.h);
});

test('摆出来的排布改了（拖动 / 拖缝）：没摆出来的卡挂回老邻居旁边，摆出来的一模一样', () => {
  const F = T.row(L('A'), T.col(L('B'), L('H')));
  // 把 A 拖到 B 下面：A、B 叠一列；H 还挨着 B
  const V2 = T.col(L('B'), L('A'));
  const F2 = T.graft(V2, F);
  assert.equal(T.skey(T.prune(F2, ['A', 'B'])), 'C(B,A)');
  assert.equal(T.skey(F2), 'C(B,H,A)');
  // 没有没摆出来的卡 / 桌上一张都没有 / 原来什么都没存
  assert.equal(T.graft(V2, T.col(L('A'), L('B'))), V2);
  assert.equal(T.graft(null, F), F);
  assert.equal(T.graft(V2, null), V2);
  // 存着的卡一张都没摆出来（桌上全是新卡）：整棵旧树留在底下
  assert.equal(T.skey(T.graft(L('X'), L('H'))), 'C(X,H)');
  assert.equal(T.skey(T.graft(L('X'), T.row(L('H'), L('I')))), 'C(X,R(H,I))');
  // 整块没摆出来的子树当一个整体挂回去，内部结构不变
  const G = T.row(L('A'), T.col(L('H1'), L('H2')));
  assert.equal(T.skey(T.graft(T.col(L('A'), L('N')), G)), 'C(R(A,C(H1,H2)),N)');
  // 可见的几张在新排布里只占一段：只和这一段结对，不把旁边的拢进来
  const K = T.col(L('A'), T.row(L('H'), T.col(L('B'), L('C'))));
  assert.equal(T.skey(T.prune(K, ['A', 'B', 'C'])), 'C(A,B,C)');
  assert.equal(T.skey(T.graft(T.prune(K, ['A', 'B', 'C']), K)), T.skey(K));
});

test('随机树：摆一部分再原样挂回 = 原树；改过的可见排布落盘后摆出来分毫不差', () => {
  const rand = rng(20261203);
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  for (let round = 0; round < 300; round++) {
    const n = 2 + Math.floor(rand() * 6);
    const all = names.slice(0, n);
    const F = randomTree(all, rand);
    const shown = all.filter(() => rand() < 0.6);
    if (!shown.length) shown.push(all[0]);
    const V = T.prune(F, shown);
    // ① 什么都没改：挂回去就是原来那棵（全摆出来时每张卡的位置大小不变）
    sameRects(rectsOf(T.graft(V, F)), rectsOf(F), 1, `round ${round} 原样`);
    // ② 可见的那几张重排了：落盘后再摆出来 = 重排的结果；没摆出来的一张不少
    const V2 = shown.length > 1 ? randomTree([...shown].sort(() => rand() - 0.5), rand) : V;
    const F2 = T.graft(V2, F);
    assert.deepEqual(T.ids(F2).sort(), [...all].sort(), `round ${round} 不丢卡`);
    assert.equal(T.skey(T.prune(F2, shown)), T.skey(V2), `round ${round} 形状`);
    sameRects(rectsOf(T.prune(F2, shown)), rectsOf(V2), 1, `round ${round} 大小`);
  }
});

test('对齐桌面：树里有的不动；没摆过的新卡找位置；没变化回同一份', () => {
  const start = { tree: half() };
  assert.equal(T.reconcile(start, ['A', 'B', 'C']).next, start);
  assert.equal(T.reconcile(start, ['C']).next, start);
  assert.equal(T.reconcile(start, []).next, start);
  // 开一张没摆过的：按 smartPlace 落位，关着的 B、C 留在老位置
  const add = T.reconcile(start, ['A', 'D']);
  assert.equal(add.changed, true);
  assert.equal(T.skey(T.prune(add.next.tree, ['A', 'D'])), 'C(A,D)');
  assert.equal(T.skey(T.prune(add.next.tree, ['A', 'B', 'C'])), 'R(A,C(B,C))');
  assert.equal(T.skey(T.reconcile({ tree: null }, ['A', 'B']).next.tree), 'C(A,B)');
});

test('第一次开的卡：不挤就接着叠，再叠就挤了、又放得下才开新的一列', () => {
  const geo = (w, h, maxSpan) => ({
    fits: (t) => T.spanX(t) <= maxSpan && T.minH(t) <= h,
    comfy: (t) => { const r = T.layout(t, 0, 0, T.spanX(t) > 1 ? w * 1.5 : w, h).rects; return Math.min(...Object.values(r).map((x) => Math.min(x.w / 340, x.h / 240))); },
  });
  assert.equal(T.skey(T.smartPlace(null, 'A')), 'A');
  assert.equal(T.skey(T.smartPlace(T.col(L('A'), L('B')), 'C', geo(700, 836, 2))), 'C(A,B,C)');
  assert.equal(T.skey(T.smartPlace(stack3(), 'D', geo(700, 836, 2))), 'R(D,C(A,B,C))');
  assert.equal(T.skey(T.smartPlace(stack3(), 'D', geo(700, 836, 1))), 'C(A,B,C,D)');
  // 右列三张、左列一张：新卡补到左列，两边匀一点
  assert.equal(T.skey(T.smartPlace(T.row(L('D'), stack3()), 'E', geo(700, 836, 2))), 'R(C(D,E),C(A,B,C))');
  // 什么都放不下也得有个去处
  assert.equal(T.skey(T.smartPlace(stack3(), 'D', { fits: () => false })), 'C(A,B,C,D)');
});

test('旧的两列排布迁成树：没开的卡也带上、留在老位置，带上各自的高度比；只迁一次', () => {
  const legacy = { cols: { a: ['term', 'review', 'tasks'], b: ['browser', 'files', 'memory'] }, weights: { term: 2 } };
  const F = T.fromLegacy(legacy, ['review', 'browser', 'term']);
  assert.equal(T.skey(F), 'R(C(term,review,tasks),C(browser,files,memory))');
  assert.deepEqual(F.kids[0].w, [2, 1, 1]);
  assert.equal(T.skey(T.prune(F, ['review', 'browser', 'term'])), 'R(C(term,review),browser)');
  assert.equal(T.skey(T.prune(F, ['review', 'term', 'tasks'])), 'C(term,review,tasks)');
  // 旧排布里没有的卡（后来才有的插件卡）补在第二列末尾
  assert.equal(T.skey(T.fromLegacy(legacy, ['term', 'plg:x:y'])), 'R(C(term,review,tasks),C(browser,files,memory,plg:x:y))');
  assert.equal(T.fromLegacy({ cols: null, weights: null }, []), null);
  const first = T.reconcile({ tree: null, legacy }, ['review', 'browser', 'term']);
  assert.equal(T.skey(T.prune(first.next.tree, ['review', 'browser', 'term'])), 'R(C(term,review),browser)');
  assert.equal('legacy' in first.next, false);
  const idle = { tree: null, legacy };
  assert.equal(T.reconcile(idle, []).next, idle);
});

test('窄了以后的改动单独记一份：不动宽的那份，拉宽回来多列排布还在', () => {
  const wide = { tree: T.row(L('A'), T.col(L('B'), L('C'))) };
  const all = ['A', 'B', 'C'];
  assert.equal(T.skey(T.present(wide, all, 2)), 'R(A,C(B,C))');
  assert.equal(T.skey(T.present(wide, all, 1)), 'C(A,B,C)');
  assert.equal(T.skey(T.present(wide, ['A', 'C'], 1)), 'C(A,C)');
  assert.equal(T.present({ tree: null }, all, 1), null);
  // 只容一列时把 A 拖到最底下
  const narrow = T.commit(wide, T.col(L('B'), L('C'), L('A')), 1);
  assert.equal(T.skey(narrow.tree), 'R(A,C(B,C))');
  assert.equal(narrow.alt.n, 1);
  assert.equal(T.skey(T.present(narrow, all, 1)), 'C(B,C,A)');
  assert.equal(T.skey(T.present(narrow, all, 2)), 'R(A,C(B,C))');
  assert.equal(T.skey(T.present(narrow, ['A', 'B'], 1)), 'C(B,A)');
  // 再调一次缝：接着改窄的那份
  const again = T.commit(narrow, { t: 'col', kids: [L('B'), L('C'), L('A')], w: [2, 1, 1] }, 1);
  assert.deepEqual(T.present(again, all, 1).w, [2, 1, 1]);
  assert.equal(T.skey(again.tree), 'R(A,C(B,C))');
  // 宽的时候改：落在宽的那份上，窄的那份留着
  const w2 = T.commit(again, T.row(T.col(L('B'), L('C')), L('A')), 2);
  assert.equal(T.skey(w2.tree), 'R(C(B,C),A)');
  assert.equal(T.skey(T.present(w2, all, 1)), 'C(B,C,A)');
  // 有卡关着时在窄的那份上拖：关着的卡在两份里都留着
  const hid = T.commit(wide, T.col(L('C'), L('A')), 1);
  assert.deepEqual(T.ids(hid.alt.tree).sort(), all);
  assert.equal(T.skey(T.present(hid, ['C', 'A'], 1)), 'C(C,A)');
  assert.equal(T.skey(T.present(hid, all, 1)), 'C(C,A,B)');   // B 原来排在 A 后面，还跟着 A
  assert.equal(T.skey(hid.tree), 'R(A,C(B,C))');
  // 列数对不上（换了一种宽度）/ 来了新卡：窄的那份不用，回到现挤
  assert.equal(T.skey(T.present({ tree: T.row(L('A'), L('B'), L('C')), alt: { n: 1, tree: T.col(L('C'), L('B'), L('A')) } }, all, 2)), 'R(A,C(B,C))');
  const grown = T.reconcile(narrow, ['A', 'B', 'C', 'D']);
  assert.equal('alt' in grown.next, false);
  assert.equal(T.reconcile(narrow, all).next, narrow);
  // 读回存坏的
  assert.deepEqual(T.saneLayout({ tree: L('A'), alt: { n: 1, tree: L('A') } }), { tree: L('A'), alt: { n: 1, tree: L('A') } });
  assert.deepEqual(T.saneLayout({ tree: L('A'), alt: { n: 'x', tree: L('A') } }), { tree: L('A') });
  assert.deepEqual(T.saneLayout({ tree: null, alt: { n: 1, tree: L('A') } }), { tree: null });
});
