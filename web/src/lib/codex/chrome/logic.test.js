import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupSessions, sideFolders, arrangeSide, sidePage, nextSideLimit, chatsPage, nextChatsLimit, matches, markParts, ago, leadToken, diffTotal, historyEnds, parseFolded, toggleFolded,
  LOGO_C, CLOUD_D, parseCubic, cubicPath, scaleCubic, circleLike, morphPaths, arcFrames,
} from './logic.js';
import { bezier } from '../motion.js';
import { arrangeRows } from '../../collab/pagesCore.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p) => readFileSync(join(src, ...p), 'utf8');

test('groupSessions：已知项目按顺序，认不出的按名字归组、无名的最后', () => {
  const projects = [{ id: 'a', name: 'web', branch: 'main' }, { id: 'b', name: 'bridge' }];
  const sessions = [
    { id: '1', projectId: 'a', mtime: 1 },
    { id: '2', projectId: 'a', mtime: 5 },
    { id: '3', projectId: 'gone', projectName: 'old', mtime: 2 },
    { id: '4', projectId: null, projectName: '', mtime: 3 },
  ];
  const g = groupSessions(projects, sessions);
  assert.deepEqual(g.map((x) => x.key), ['p:a', 'p:b', 'n:old', 'n:']);
  assert.deepEqual(g[0].sessions.map((s) => s.id), ['2', '1']);
  assert.equal(g[0].branch, 'main');
  assert.equal(g[1].sessions.length, 0);
  assert.equal(g[2].known, false);
});

test('侧栏：移除项目后保留历史分组，归档最后一条后清空，重新添加按原 id 认回', () => {
  const projects = [{ id: 'p', name: '示例' }];
  const sessions = ['1', '2'].map(id => ({ id, projectId: 'p', projectName: '示例' }));
  const history = groupSessions([], sessions);
  assert.deepEqual(history.map(g => [g.known, g.name, g.sessions.length]), [[false, '示例', 2]]);
  assert.equal(groupSessions([], sessions.slice(1))[0].sessions.length, 1);
  assert.deepEqual(groupSessions([], []), []);
  assert.deepEqual(groupSessions(projects, sessions).map(g => [g.known, g.sessions.length]), [[true, 2]]);
});

test('侧栏分页：首屏十条、每次再放二十条，余一条直接显示，短列表不出收起按钮', () => {
  const items = arrangeRows(null, Array.from({ length: 51 }, (_, id) => ({ id: String(id) })));
  const second = nextSideLimit();
  assert.equal(sidePage(items).items.length, 10);
  assert.equal(sidePage(items, second).rest, 21);
  assert.deepEqual(sidePage(items, nextSideLimit(second)), { items, rest: 0, canCollapse: true });
  assert.equal(sidePage(items.slice(0, 11)).rest, 0);
  assert.equal(sidePage(items.slice(0, 11), second).canCollapse, false);
  assert.equal(sidePage([]).canCollapse, false);
});

test('侧栏分页：只补当前线程或它所在的整块，剩余数扣除补出的行，翻页后不重复', () => {
  const sessions = Array.from({ length: 23 }, (_, i) => ({ id: 's' + i }));
  const items = arrangeRows({ top: ['live'], anchors: new Map([['s17', 'team']]), hidden: new Set(['s18']) }, sessions);
  const page = sidePage(items, undefined, 's18', 'team');
  assert.equal(page.items[0].gid, 'live');
  assert.equal(page.items.length, 11);
  assert.equal(page.items.at(-1).gid, 'team');
  assert.equal(page.rest, 12);
  assert.equal(sidePage(items, undefined, 's22').items.at(-1).key, 's22');
  assert.equal(sidePage(items, undefined, 's1').items.length, 10);
  assert.equal(sidePage(items, nextSideLimit(), 's18', 'team').items.length, 23);
  assert.equal(items.length, 23);
});

test('对话分组：首屏五条、每次再放二十条，余一条直接显示，放完可以收起', () => {
  const items = arrangeRows(null, Array.from({ length: 40 }, (_, id) => ({ id: String(id) })));
  assert.equal(chatsPage(items).items.length, 5);
  assert.equal(chatsPage(items).rest, 35);
  const second = nextChatsLimit();
  assert.equal(chatsPage(items, { shown: second }).rest, 15);
  assert.deepEqual(chatsPage(items, { shown: nextChatsLimit(second) }), { items, rest: 0, canCollapse: true });
  assert.deepEqual(chatsPage(items.slice(0, 6)), { items: items.slice(0, 6), rest: 0, canCollapse: false });
  assert.deepEqual(chatsPage([]), { items: [], rest: 0, canCollapse: false });
});

test('对话分组：折叠或没翻到时，在跑、未查看和当前打开的照样列着，顺序不变、不重复', () => {
  const items = arrangeRows(null, Array.from({ length: 30 }, (_, id) => ({ id: String(id) })));
  const keep = (it) => it.key === '2' || it.key === '20';
  assert.deepEqual(chatsPage(items, { open: false, keep }).items.map((x) => x.key), ['2', '20']);
  assert.equal(chatsPage(items, { open: false, keep }).rest, 28);
  assert.deepEqual(chatsPage(items, { keep }).items.map((x) => x.key), ['0', '1', '2', '3', '4', '20']);
  assert.equal(chatsPage(items, { keep }).rest, 24);
  assert.deepEqual(chatsPage(items.slice(0, 1), { open: false }), { items: [], rest: 1, canCollapse: false });
});

test('sideFolders：全部项目照侧栏先后、带全部线程 id；认不出的项目不带 id 与目录（不会是协作空间）', () => {
  const g = groupSessions(
    [{ id: 'a', name: 'web', path: 'C:\\repo\\web' }, { id: 'b', name: 'bridge', path: 'C:\\repo\\bridge' }],
    [{ id: '1', projectId: 'a', mtime: 1 }, { id: '2', projectId: 'a', mtime: 5 }, { id: '3', projectId: 'gone', projectName: 'old', mtime: 2 }],
  );
  assert.deepEqual(sideFolders(g), [
    { id: 'a', path: 'C:\\repo\\web', ids: ['2', '1'] },
    { id: 'b', path: 'C:\\repo\\bridge', ids: [] },
    { ids: ['3'] },
  ]);
});

test('arrangeSide：块算一行、锚点原位换成块、收进块的不画、活动的组排最前；不是协作空间 / 搜索时逐条原样', () => {
  const g = groupSessions([{ id: 'a', name: 'web', path: 'C:\\w' }, { id: 'b', name: 'x', path: 'C:\\x' }], [
    { id: 's1', projectId: 'a', mtime: 9 }, { id: 's2', projectId: 'a', mtime: 8 }, { id: 's3', projectId: 'a', mtime: 7 },
    { id: 's4', projectId: 'b', mtime: 6 },
  ]);
  const space = { key: 'c:/w', path: 'C:\\w', collab: { agents: null } };
  const plans = [
    { space, anchors: new Map([['s2', 'grp_1']]), hidden: new Set(['s3']), top: ['grp_live'] },
    { space: null, anchors: new Map(), hidden: new Set(), top: [] },
  ];
  const out = arrangeSide(g, plans, arrangeRows);
  assert.equal(out[0].space, space);
  assert.deepEqual(out[0].items.map((x) => [x.kind, x.key, x.gid || '']), [
    ['group', 'top:grp_live', 'grp_live'], ['row', 's1', ''], ['group', 's2', 'grp_1'],
  ], 's3 收进块里；锚点 s2 的键不变');
  assert.equal(out[0].items[2].row.id, 's2');
  assert.equal(out[1].space, null);
  assert.deepEqual(out[1].items, [{ kind: 'row', key: 's4', row: g[1].sessions[0] }], '没开协作的项目就是原来的列表');
  const searching = arrangeSide(g, plans, arrangeRows, { searching: true });
  assert.deepEqual(searching[0].items.map((x) => [x.kind, x.key]), [['row', 's1'], ['row', 's2'], ['row', 's3']], '搜索时块不参加');
  assert.equal(searching[0].space, space, '标识照旧');
  // 数据层没开（planPage 给的全是空摆法）：与原来逐条相同
  const none = arrangeSide(g, g.map(() => ({ space: null, anchors: new Map(), hidden: new Set(), top: [] })), arrangeRows);
  assert.deepEqual(none.map((x) => x.items.map((i) => [i.kind, i.key])), [[['row', 's1'], ['row', 's2'], ['row', 's3']], [['row', 's4']]]);
  assert.deepEqual(arrangeSide(g, [], arrangeRows).map((x) => x.space), [null, null], '没有摆法也画得出来');
});

test('matches / markParts：标题或项目名命中，不分大小写', () => {
  assert.equal(matches({ title: 'Fix Scrollbar' }, 'web', 'scroll'), true);
  assert.equal(matches({ title: 'x' }, 'Bridge-Web', 'web'), true);
  assert.equal(matches({ title: 'x' }, 'y', 'z'), false);
  assert.equal(matches({ title: 'x' }, 'y', '  '), true);
  assert.deepEqual(markParts('Fix Scrollbar', 'scroll'), [{ text: 'Fix ', hit: false }, { text: 'Scroll', hit: true }, { text: 'bar', hit: false }]);
  assert.deepEqual(markParts('abc', ''), [{ text: 'abc', hit: false }]);
  assert.deepEqual(markParts('abc', 'abc'), [{ text: 'abc', hit: true }]);
});

test('ago：刚刚 / 分钟 / 小时 / 昨天 / 天 / 周 / 日期', () => {
  const now = new Date(2026, 10, 25, 12, 0, 0).getTime();
  assert.deepEqual(ago(now - 10e3, now), { unit: 'now', n: 0 });
  assert.deepEqual(ago(now - 5 * 60e3, now), { unit: 'min', n: 5 });
  assert.deepEqual(ago(now - 3 * 3600e3, now), { unit: 'hour', n: 3 });
  assert.deepEqual(ago(new Date(2026, 10, 24, 9).getTime(), now), { unit: 'yesterday', n: 1 });
  assert.deepEqual(ago(new Date(2026, 10, 21, 9).getTime(), now), { unit: 'day', n: 4 });
  assert.deepEqual(ago(new Date(2026, 10, 10, 9).getTime(), now), { unit: 'week', n: 2 });
  assert.equal(ago(new Date(2026, 5, 1).getTime(), now).unit, 'date');
  assert.equal(ago(0, now), null);
});

test('leadToken：error → err，write → think，未知清空', () => {
  assert.equal(leadToken('error'), 'err');
  assert.equal(leadToken('write'), 'think');
  assert.equal(leadToken('ask'), 'ask');
  assert.equal(leadToken('nope'), '');
});

test('diffTotal：各轮相加，坏的一轮跳过', () => {
  const sum = (t) => { if (t.bad) throw new Error('x'); return { a: t.a, d: t.d }; };
  assert.deepEqual(diffTotal([{ a: 3, d: 1 }, { bad: 1 }, { a: 2, d: 0 }, null], sum), { a: 5, d: 1 });
});

test('historyEnds', () => {
  assert.deepEqual(historyEnds([], -1), { back: false, fwd: false });
  assert.deepEqual(historyEnds(['', 'a', 'b'], 1), { back: true, fwd: true });
  assert.deepEqual(historyEnds(['', 'a'], 1), { back: true, fwd: false });
});

test('parseFolded / toggleFolded', () => {
  assert.deepEqual(parseFolded('["a",1,"b"]'), ['a', 'b']);
  assert.deepEqual(parseFolded('{bad'), []);
  assert.deepEqual(toggleFolded(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggleFolded(['a', 'b'], 'a'), ['b']);
});

test('标志变形：云和正圆同结构，圆的端点在半径上、方向跟着云的端点', () => {
  const cloud = parseCubic(CLOUD_D);
  assert.equal(cloud.segs.length, 14);
  assert.deepEqual(cloud.start, [247.429, 247.43]);
  const r = 100;
  const c = circleLike(cloud, r);
  assert.equal(c.segs.length, 14);
  const ends = [c.start, ...c.segs.map((s) => [s[4], s[5]])];
  for (const [x, y] of ends) assert.ok(Math.abs(Math.hypot(x - LOGO_C, y - LOGO_C) - r) < 1e-6);
  // 每个端点的方向和云上对应端点一致（径向松开，不拧）
  const cEnds = [cloud.start, ...cloud.segs.map((s) => [s[4], s[5]])];
  for (let i = 0; i < ends.length; i++) {
    const a = Math.atan2(ends[i][1] - LOGO_C, ends[i][0] - LOGO_C), b = Math.atan2(cEnds[i][1] - LOGO_C, cEnds[i][0] - LOGO_C);
    assert.ok(Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-6);
  }
  // 每段中点也在圆上（4/3·tan(Δ/4) 的三次近似，误差远小于 0.1%）
  let p0 = c.start;
  for (const s of c.segs) {
    const mx = (p0[0] + 3 * s[0] + 3 * s[2] + s[4]) / 8, my = (p0[1] + 3 * s[1] + 3 * s[3] + s[5]) / 8;
    assert.ok(Math.abs(Math.hypot(mx - LOGO_C, my - LOGO_C) - r) < 0.05);
    p0 = [s[4], s[5]];
  }
  // 绕中心缩放：中心不动
  const k = scaleCubic({ start: [LOGO_C, LOGO_C + 10], segs: [] }, 0.5);
  assert.deepEqual(k.start, [LOGO_C, LOGO_C + 5]);
});

test('morphPaths：两头都是 M + 14 段 C + Z，CSS d 才能插值', () => {
  const { from, to } = morphPaths();
  for (const d of [from, to]) {
    assert.match(d, /^M[\d. -]+(C[\d. -]+){14}Z$/);
  }
  assert.equal(cubicPath({ start: [1.234, 2], segs: [[1, 2, 3, 4, 5.678, 6]] }), 'M1.23 2C1 2 3 4 5.68 6Z');
});

test('arcFrames：起点在原地、终点落准，弧往上鼓，大小按曲线走', () => {
  const from = { x: 200, y: 400 }, to = { x: 40, y: 100 };
  const f = arcFrames(from, to, { n: 10, s0: 1, s1: 0.25 });
  assert.equal(f.length, 11);
  assert.deepEqual(f[0], { x: 0, y: 0, s: 1 });
  assert.ok(Math.abs(f[10].x + 160) < 1e-9 && Math.abs(f[10].y + 300) < 1e-9);
  assert.equal(f[10].s, 0.25);
  // 弧在直线上方：中段比直线中点更高
  assert.ok(f[5].y < -150);
  // 目标在正下方时朝右鼓
  const g = arcFrames({ x: 0, y: 0 }, { x: 0, y: 100 }, { n: 2 });
  assert.ok(g[1].x > 0);
  // 大小的曲线单独走
  const h = arcFrames(from, to, { n: 2, s0: 1, s1: 0, easeScale: (t) => (t >= 0.5 ? 1 : 0) });
  assert.equal(h[1].s, 0);
});

test('bezier：数值版 cubic-bezier', () => {
  const lin = bezier(0, 0, 1, 1);
  for (const t of [0, 0.1, 0.37, 0.5, 0.9, 1]) assert.ok(Math.abs(lin(t) - t) < 1e-4);
  const io = bezier(0.42, 0, 0.58, 1);
  assert.ok(Math.abs(io(0.5) - 0.5) < 1e-4);
  const out = bezier(0.23, 1, 0.32, 1);
  let prev = 0;
  for (let i = 1; i <= 50; i++) { const v = out(i / 50); assert.ok(v >= prev - 1e-9); prev = v; }
  assert.ok(out(0.2) > 0.6);
});

/* ---------------- 工作组的挂载点（读源码断言）：都在「是不是协作空间」的判断之后，没开协作的项目、线程、托盘逐字不变 ---------------- */

test('侧栏：项目行的标识只在 g.space 有值时挂；块只在摆法给出 group 时挂（没开协作 = 全是 row，见上面 arrangeSide 的例）', () => {
  const side = read('components', 'codex', 'Sidebar.svelte');
  assert.equal((side.match(/<SpaceBadge\b/g) || []).length, 1);
  // 12-12 起项目行能就地改名、拖动排序：名字那一格在改名时换成输入框（{/if} 收尾），标识与新线程键在改名时让位，拖着项目时新线程键收起
  assert.match(side, /<span class="proj-branch">\{g\.branch\}<\/span><\/span>\s*\{\/if\}\s*(?:<!--[^]*?-->\s*)*\{#if g\.space && !editing\}<SpaceBadge agent="codex" space=\{g\.space\} counts=\{!open\} expanded=\{open\} ontoggle=\{\(\) => toggle\(g\.key\)\} \{dark\} \/>\{\/if\}\s*\{#if g\.known && !editing && !projDragging\}/, '分支之后、新线程键之前；收起时才计数，点标志 = 展开 / 收起');
  assert.equal((side.match(/<SideGroups\b/g) || []).length, 1);
  assert.match(side, /\{#each g\.items as it \(it\.key\)\}\s*\{#if it\.kind === 'group'\}\s*<div class="th-blk"><SideGroups agent="codex" gids=\{\[it\.gid\]\}/);
  assert.match(side, /const plans = \$derived\(planPage\('codex', sideFolders\(base\), \{ current: codex\.view === 'threads' \? codex\.sessionId : '' \}\)\);/, '一页一次问全');
  assert.match(side, /arrangeSide\(base, plans, arrangeRows, \{ searching: !!q \}\)/, '先套摆法；搜索时块不参加');
  assert.match(side, /onMount\(\(\) => usePages\(\)\);/);
});

test('托盘与输入栏：芯片只在 space 有值时挂；卡挂在 .comp-wrap 上、只在开着、是协作空间、不在审批态时挂；--co-* 只挂在 .cx 上', () => {
  const tray = read('components', 'codex', 'Tray.svelte');
  assert.equal((tray.match(/<CollabChip\b/g) || []).length, 1);
  assert.match(tray, /id="tcEnv"[\s\S]*?<\/span>\s*\{#if space\}\s*<CollabChip agent="codex"[^>]*bind:el=\{collabChip\}[^>]*\/>\s*\{\/if\}\s*\{#if branch\}/, '环境之后、分支之前');
  const comp = read('components', 'codex', 'Composer.svelte');
  assert.equal((comp.match(/<CollabPop\b/g) || []).length, 1);
  assert.match(comp, /const collabSpace = \$derived\(proj \? spaceOf\('codex', \{ id: proj\.id, path: proj\.path \}\) : null\);/);
  assert.match(comp, /\{#if collabOpen && collabSpace && mode === 'input'\}\s*<CollabPop anchor=\{collabChip\}/);
  const wrap = comp.indexOf('<div class="comp-wrap"'), pop = comp.indexOf('<CollabPop'), dockEnd = comp.indexOf('<PlusMenu');
  assert.ok(wrap > 0 && pop > wrap && pop < dockEnd, '在 .comp-wrap 里');
  assert.ok(pop > comp.indexOf('<Tray '), '不在托盘里');
  const theme = read('components', 'codex', 'theme.css');
  assert.match(theme, /:where\(\.cx-host\) :is\(\.cx, \.cx-skin\) \{\s*--co-fg: var\(--fg\);/);
  const rules = theme.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/(:root|\bhtml\b|\bbody\b)[^{}]*\{[^}]*--co-/.test(rules), '不挂 :root / html / body');
});

test('顶栏标题过 relayTitle（同侧栏那一行）；块里的线程改名走顶栏', () => {
  const top = read('components', 'codex', 'TopBar.svelte');
  assert.match(top, /relayTitle\(tr\(thread\.title \|\| meta\?\.title \|\| ''\)\)/);
  assert.match(top, /export function renameInTop\(\)/);
});

test('协作空间变空时弹层复位；块菜单的「重命名」等历史载入后确认还是那条线程才改', () => {
  const comp = read('components', 'codex', 'Composer.svelte');
  assert.match(comp, /\$effect\(\(\) => \{ if \(collabOpen && !collabSpace\) untrack\(\(\) => closePop\('collab'\)\); \}\);/);
  const side = read('components', 'codex', 'Sidebar.svelte');
  assert.match(side, /await openThread\(id\); \}\s*await tick\(\);[\s\S]{0,120}if \(codex\.sessionId !== id\) return;\s*renameInTop\(\);/);
});

test('无项目单列对话，按置顶和时间排序，不混入普通项目与历史线程', () => {
  const groups = groupSessions([{ id:'a', name:'对话' }], [
    { id:'one', projectId:'projectless', mtime:2 },
    { id:'two', projectId:'projectless', pinned:true, mtime:1 },
    { id:'old', projectId:'removed' },
    { id:'normal', projectId:'a' },
  ]);
  assert.deepEqual(groups.map(g => g.key), ['chats','p:a','n:']);
  assert.deepEqual(groups[0].sessions.map(s => s.id), ['two','one']);
  assert.deepEqual(sideFolders(groups)[0], { ids:['two','one'] });
});
