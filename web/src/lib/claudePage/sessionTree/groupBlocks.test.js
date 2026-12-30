// Claude 侧栏的工作组块（lib/claudePage/sessionTree/groupBlocks.js）：
//   不是协作空间的项目原样；锚点原位换成块、组里其余的摘掉、top 的排最前；收藏的锚点块仍留在项目里；
//   块不缩进、也不当父行——锚点名下不属于这个组的子会话照常平铺；当前会话在块里时分页能把块补出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldersOf, blockRows, nestFamilies, famIds, isBlock, rowHas, projectRows, groupedRows, childIdsOf, foldFamilies, pageOf } from './groupBlocks.js';
import { deriveView } from '../../collab/viewCore.js';
import { mergeGroups, pageViewOf, pagePlan, groupOfSession } from '../../collab/pagesCore.js';
import { KEY, T0, sid, ws, collabWs, member, group } from '../../../../scripts/collab-qa/make.mjs';

const S = (id, parentId) => (parentId ? { id, parentId } : { id });
const plan = (space, anchors = [], hidden = [], top = []) => ({ space, anchors: new Map(anchors), hidden: new Set(hidden), top });
const SPACE = { key: 'e:/w', path: 'E:\\w', collab: { agents: null } };
const ids = (list) => list.map((s) => (s.block ? `[${s.block}:${s.id}]` : s.id));

test('folders：每个项目的全部会话 id（含收藏的），id 与 path 都给', () => {
  const rowsOf = new Map([['p1', [S('a'), S('b')]], ['p2', []]]);
  assert.deepEqual(foldersOf([{ id: 'p1', path: 'E:\\w' }, { id: 'p2' }, { id: 'p3', path: '/x' }], rowsOf), [
    { id: 'p1', path: 'E:\\w', ids: ['a', 'b'] },
    { id: 'p2', path: '', ids: [] },
    { id: 'p3', path: '/x', ids: [] },
  ]);
  assert.deepEqual(foldersOf(null, rowsOf), []);
});

test('不是协作空间（plan 为空、space 为 null、协作没开）：只按 keep 摘行，行对象原样、先后不变', () => {
  const rows = [S('a'), S('b'), S('c')];
  const keep = (s) => s.id !== 'b';
  for (const p of [null, undefined, plan(null), plan(null, [['a', 'grp_00000001']], ['c'], ['grp_00000002'])]) {
    const out = blockRows(p, rows, { keep });
    assert.deepEqual(out, [rows[0], rows[2]]);
    assert.equal(out[0], rows[0]);
  }
  assert.deepEqual(blockRows(null, rows), rows);
  assert.deepEqual(blockRows(null, null), []);
});

test('协作空间：top 的块排最前，锚点原位换成块（键沿用会话 id），组里其余的摘掉，不在组里的照旧', () => {
  const rows = [S('a'), S('m1'), S('b'), S('m2'), S('c')];
  const p = plan(SPACE, [['m1', 'grp_00000001']], ['m2'], ['grp_00000009']);
  const gidOf = (id) => ({ m1: 'grp_00000001', m2: 'grp_00000001' })[id] || '';
  const out = blockRows(p, rows, { gidOf });
  assert.deepEqual(ids(out), ['[grp_00000009:top:grp_00000009]', 'a', '[grp_00000001:m1]', 'b', 'c']);
  assert.deepEqual(out[0].members, []);
  assert.deepEqual(out[2].members, ['m1', 'm2']);
  assert.equal(out[1], rows[0]);
  // 不给 gidOf：members 只有锚点
  assert.deepEqual(blockRows(p, rows)[2].members, ['m1']);
});

test('收藏：被收藏的会话不在项目里当普通行，但它是锚点时块仍留在项目里', () => {
  const rows = [S('star'), S('a'), S('m')];
  const keep = (s) => s.id !== 'star';
  const p = plan(SPACE, [['star', 'grp_00000001']], ['m']);
  assert.deepEqual(ids(blockRows(p, rows, { keep })), ['[grp_00000001:star]', 'a']);
  // 收藏的、不在组里的：照旧摘掉
  assert.deepEqual(ids(blockRows(plan(SPACE), rows, { keep })), ['a', 'm']);
});

test('归一家子：块不当父行，锚点名下不属于这个组的子会话平铺；别的根照常缩一级', () => {
  // 列表先后（mtime）：k1 是锚点 P 的子会话（官方 Desktop 借来的血缘），x 有子会话 x1
  const rows = [S('k1', 'P'), S('x1', 'x'), S('P'), S('x'), S('k2', 'P')];
  const out = blockRows(plan(SPACE, [['P', 'grp_00000001']]), rows);
  assert.deepEqual(ids(nestFamilies(out)), ['k1', 'x', 'x1', '[grp_00000001:P]', 'k2']);
  // 没有块时（不是协作空间）同一份列表照原来的归法：P 那一家落在最新那条（k1）的位置
  assert.deepEqual(ids(nestFamilies(blockRows(null, rows))), ['P', 'k1', 'k2', 'x', 'x1']);
  // 没有子会话的列表原样返回
  const flat = [S('a'), S('b')];
  assert.equal(nestFamilies(flat), flat);
});

test('famIds 不含块；isBlock；rowHas 认块里的会话', () => {
  const list = [{ id: 'm1', block: 'grp_00000001', members: ['m1', 'm2'] }, S('a')];
  assert.deepEqual([...famIds(list)], ['a']);
  assert.equal(isBlock(list[0]), true);
  assert.equal(isBlock(list[1]), false);
  assert.equal(rowHas(list[0], 'm2'), true);
  assert.equal(rowHas(list[0], 'a'), false);
  assert.equal(rowHas(list[1], 'a'), true);
  assert.equal(rowHas(list[1], ''), false);
});

// —— 改之前 sessionTree.svelte.js 里那一段（逐字搬来做对照）：没有协作空间时，整条链要和它逐行相同 ——
function oldChain({ projects, listed, starredIds, follows, isQuick, folded, curId, shown, PAGE = 10 }) {
  function nest(list) {
    if (!list.some((s) => s.parentId)) return list;
    const ids = new Set(list.map((s) => s.id));
    const kids = new Map();
    for (const s of list) {
      if (!s.parentId || !ids.has(s.parentId)) continue;
      if (!kids.has(s.parentId)) kids.set(s.parentId, []);
      kids.get(s.parentId).push(s);
    }
    const out = [];
    const placed = new Set();
    for (const s of list) {
      const rootId = s.parentId && ids.has(s.parentId) ? s.parentId : s.id;
      if (placed.has(rootId)) continue;
      placed.add(rootId);
      out.push(rootId === s.id ? s : list.find((x) => x.id === rootId));
      for (const k of kids.get(rootId) || []) out.push(k);
    }
    return out;
  }
  function fold(list) {
    if (!list.some((s) => s.parentId && folded[s.parentId])) return list;
    const ids = new Set(list.map((s) => s.id));
    return list.filter((s) => !(s.parentId && folded[s.parentId] && ids.has(s.parentId) && s.id !== curId));
  }
  const groupedAll = (() => {
    const map = new Map(projects.map((p) => [p.id, []]));
    const defId = (projects.find((p) => p.def) || projects[0])?.id ?? null;
    for (const s of listed) {
      if (starredIds.has(s.id) || follows(s) || isQuick(s)) continue;
      const key = (s.projectId && map.has(s.projectId)) ? s.projectId : defId;
      if (key != null) map.get(key).push(s);
    }
    for (const [k, list] of map) map.set(k, nest(list));
    return map;
  })();
  const childIds = new Set();
  for (const list of groupedAll.values()) {
    const ids = new Set(list.map((s) => s.id));
    for (const s of list) if (s.parentId && ids.has(s.parentId)) childIds.add(s.id);
  }
  const out = new Map();
  for (const [id, raw] of groupedAll) {
    const list = fold(raw);
    let n = shown[id] || PAGE;
    while (n < list.length && childIds.has(list[n].id)) n++;
    if (n >= list.length - 1) { out.set(id, { rows: list, rest: 0 }); continue; }
    const rows = list.slice(0, n);
    const cur = curId ? list.find((s, i) => i >= n && s.id === curId) : null;
    out.set(id, { rows: cur ? [...rows, cur] : rows, rest: list.length - rows.length });
  }
  return out;
}
function newChain({ projects, listed, starredIds, follows, isQuick, folded, curId, shown, PAGE = 10, plans = null }) {
  const all = projectRows(projects, listed, isQuick);
  const empty = plans || projects.map(() => ({ space: null, anchors: new Map(), hidden: new Set(), top: [] }));
  const groupedAll = groupedRows(projects, all, empty, { keep: (s) => !(starredIds.has(s.id) || follows(s)), gidOf: () => '' });
  const childIds = childIdsOf([...groupedAll.values()]);
  const out = new Map();
  for (const [id, raw] of groupedAll) out.set(id, pageOf(foldFamilies(raw, folded, curId), { shown: shown[id], page: PAGE, childIds, curId }));
  return out;
}

test('projectRows：每个项目里按时间新到旧排，列表末尾附带的老行与翻页拿回来的行各归各位', () => {
  const row = (id, mtime, projectId = 'p') => ({ id, mtime, projectId });
  // 首页两条，跟着取消后台的老会话，然后是翻页拿回来的；另一个项目夹在中间
  const listed = [row('n1', 20), row('n2', 15), row('back', 1), row('q1', 18, 'q'), row('o1', 9), row('o2', 5)];
  const all = projectRows([{ id: 'p', def: true }, { id: 'q' }], listed);
  assert.deepEqual(all.get('p').map((s) => s.id), ['n1', 'n2', 'o1', 'o2', 'back']);
  assert.deepEqual(all.get('q').map((s) => s.id), ['q1']);
  assert.equal(all.get('p')[4], listed[2], '行对象还是原来那个');
  assert.deepEqual(listed.map((s) => s.id), ['n1', 'n2', 'back', 'q1', 'o1', 'o2'], '不动入参');
});

test('没有协作空间：整条链（全部项目 → 归组 → 折叠 → 分页）与改之前逐行相同（行对象也是同一个）', () => {
  // 一份够杂的列表：两个项目 + 默认工作空间、对不上号的旧项目 id、临时对话、收藏与跟去收藏区的子会话、几家子、二十多条撑出分页
  const projects = [{ id: 'pA', path: 'E:\\a' }, { id: 'pDef', def: true, path: 'E:\\d' }, { id: 'pB', path: 'E:\\b' }];
  const listed = [];
  for (let i = 0; i < 26; i++) {
    const pid = ['pA', 'pB', 'pDef', 'gone', 'quick'][i % 5];
    const s = { id: 's' + i, projectId: pid };
    if (i % 7 === 3) s.parentId = 's' + (i - 3);       // 子会话：根在前面（可能在别的项目里，那就平铺）
    if (i % 11 === 6) s.parentId = 's' + (i + 5);      // 子会话比根新
    listed.push(s);
  }
  const starredIds = new Set(['s2', 's10']);
  const follows = (s) => !!s.parentId && starredIds.has(s.parentId);
  const isQuick = (s) => s.projectId === 'quick';
  for (const folded of [{}, { s0: true, s17: true, s5: true }]) {
    for (const curId of ['', 's1', 's25', 's3', 's24']) {
      for (const shown of [{}, { pA: 30 }, { pDef: 2, pB: 1 }]) {
        const args = { projects, listed, starredIds, follows, isQuick, folded, curId, shown };
        const a = oldChain(args), b = newChain(args);
        assert.deepEqual([...b.keys()], [...a.keys()]);
        for (const k of a.keys()) {
          assert.equal(b.get(k).rest, a.get(k).rest, `${k} 的剩余数`);
          assert.equal(b.get(k).rows.length, a.get(k).rows.length, `${k} 的行数`);
          a.get(k).rows.forEach((r, i) => assert.equal(b.get(k).rows[i], r, `${k} 第 ${i} 行`));
        }
      }
    }
  }
});

// —— 一个协作空间对上两个文件夹（根项目与它的子目录项目）：块只落一处，另一个文件夹只摘行 ——
const G = 'grp_000000c1';
const BB = collabWs(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build' } } });
const SUB = ws(KEY.bb + '/harness', 'harness', { projects: { claude: { id: 'proj_sub', name: 'harness' } } });
function twoFolderView() {
  const g = group(G, KEY.bb, { agent: 'claude', id: 'p1' }, [
    member('codex', 'm1', { title: '审接口', live: 'working' }),
    member('claude', 'm9', { title: '核对更新日志', live: 'idle' }),
  ], { goal: '登录页', createdAt: T0 - 60_000, lastAt: T0 });
  const merged = mergeGroups([g], null, null);
  return pageViewOf(deriveView({ workspaces: [BB, SUB], runs: [], recent: [], groups: merged.list, now: T0 }, null), merged);
}

test('一个空间两个文件夹：块落在侧栏里靠前那个文件夹；另一个文件夹里的组员只摘行；当前会话在另一个文件夹时按组把块补出来', () => {
  const view = twoFolderView();
  const projects = [{ id: 'proj_bb', path: 'D:\\Notes\\bridge build' }, { id: 'proj_sub', path: 'D:\\Notes\\bridge build\\harness' }];
  // 根项目：规划者 p1 排在第 12 条（在「显示更多」后面）；子目录项目：组员 m9 与两条普通会话
  const rootRows = [...Array.from({ length: 11 }, (_, i) => ({ id: sid('r' + i), projectId: 'proj_bb' })), { id: sid('p1'), projectId: 'proj_bb' }, { id: sid('r99'), projectId: 'proj_bb' }];
  const subRows = [{ id: sid('x1'), projectId: 'proj_sub' }, { id: sid('m9'), projectId: 'proj_sub' }, { id: sid('x2'), projectId: 'proj_sub' }];
  const all = new Map([['proj_bb', rootRows], ['proj_sub', subRows]]);
  const plans = pagePlan(view, [BB, SUB], { agent: 'claude', folders: foldersOf(projects, all) });
  assert.deepEqual(plans.map((p) => p.space), [BB, BB]);
  const gidOf = (id) => (groupOfSession(view, 'claude', id) || { G: { id: '' } }).G.id;
  const grouped = groupedRows(projects, all, plans, { gidOf });
  const root = grouped.get('proj_bb'), sub = grouped.get('proj_sub');
  const blk = root.find(isBlock);
  assert.equal(blk.id, sid('p1'));
  assert.equal(blk.block, G);
  assert.deepEqual(blk.members, [sid('p1')], 'members 只有这个文件夹里的');
  assert.deepEqual(sub.map((s) => s.id), [sid('x1'), sid('x2')], '另一个文件夹里的组员只摘行、不再成块');
  // 当前打开的是另一个文件夹里的 m9：块折在根项目的「显示更多」后面——按组认出来、补在末尾；只认 members 就补不出来
  const cur = sid('m9');
  assert.equal(gidOf(cur), G);
  const pg = pageOf(root, { childIds: new Set(), curId: cur, curGid: gidOf(cur) });
  assert.equal(pg.rows.at(-1), blk);
  assert.equal(pageOf(root, { childIds: new Set(), curId: cur }).rows.includes(blk), false);
  assert.equal(rowHas(blk, cur, G), true);
  assert.equal(rowHas(blk, cur, 'grp_ffffffff'), false);
});

// 维护者 12-15：协作空间里不出现父子会话树——组详情没到（块画不出来）时，在组里的会话也不缩进、不挂别家子会话
test('协作空间里在组里的会话（grouped）：不缩进、带 solo；父会话在组里的子会话也不缩进；普通项目照旧是树', async () => {
  const { flatIn, peerHost } = await import('./groupBlocks.js');
  const rows = [S('p'), S('m', 'p'), S('d', 'p'), S('x'), S('y', 'x')];
  const grouped = (id) => id === 'p' || id === 'm';
  const out = nestFamilies(blockRows(plan(SPACE), rows, { grouped }));
  assert.deepEqual(out.map((s) => [s.id, s.parentId || '', !!s.solo]), [['p', '', true], ['m', '', true], ['d', '', false], ['x', '', false], ['y', 'x', false]],
    '组里的 p、m 与 p 名下的 d 都平铺；不在组里的 x 一家照旧');
  assert.deepEqual(out.filter(peerHost).map((s) => s.id), ['d', 'x', 'y'], '在组里的行不挂别家子会话的叶子');
  // 普通项目（space 为 null）：grouped 不起作用
  assert.deepEqual(nestFamilies(blockRows(plan(null), rows, { grouped })).map((s) => [s.id, s.parentId || '']), [['p', ''], ['m', 'p'], ['d', 'p'], ['x', ''], ['y', 'x']]);
  // 没给 grouped：原样（同一个对象）
  assert.equal(flatIn(rows[1]), rows[1]);
  assert.equal(flatIn(rows[3], grouped), rows[3]);
});
