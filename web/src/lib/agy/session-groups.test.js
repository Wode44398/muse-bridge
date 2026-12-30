import test from 'node:test';
import assert from 'node:assert/strict';
import { moveOrderPath, groupSessionsByProjectAndTime, collabFolders, collabPlansByKey, peekArranged, blockSessionMenu } from './session-groups.js';
import { pagePlan, arrangeRows } from '../collab/pagesCore.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

test('moveOrderPath 调整工作空间顺序并在位置未变时返回 null', () => {
  const list = ['E:\\A', 'E:\\B', 'E:\\C'];
  assert.deepEqual(moveOrderPath(list, 'e:/a', 3), ['E:\\B', 'E:\\C', 'E:\\A']);
  assert.deepEqual(moveOrderPath(list, 'E:\\C', 0), ['E:\\C', 'E:\\A', 'E:\\B']);
  assert.equal(moveOrderPath(list, 'E:\\B', 1), null);
  assert.equal(moveOrderPath(list, 'E:\\B', 2), null);
  assert.equal(moveOrderPath(list, 'E:\\Missing', 0), null);
});

test('groupSessionsByProjectAndTime 尊重 order 并把新目录排在前面', () => {
  const now = Date.now();
  const sessions = [
    { sessionId: 's1', cwd: 'E:\\ProjA', updatedMs: now - 1000, title: 'A1' },
    { sessionId: 's2', cwd: 'E:\\ProjB', updatedMs: now - 2000, title: 'B1' },
    { sessionId: 's3', cwd: 'E:\\ProjC', updatedMs: now - 3000, title: 'C1' },
  ];
  const g1 = groupSessionsByProjectAndTime(sessions, [], '', now, { order: ['e:/projc', 'E:\\ProjA', 'E:\\ProjB'] });
  assert.deepEqual(g1.primaryProjects.map((g) => g.name), ['ProjC', 'ProjA', 'ProjB']);

  // 未出现在 order 里的新工作空间排在前面
  const sessions2 = [...sessions, { sessionId: 's4', cwd: 'E:\\ProjNew', updatedMs: now - 5000, title: 'N1' }];
  const g2 = groupSessionsByProjectAndTime(sessions2, [], '', now, { order: ['E:\\ProjC', 'E:\\ProjA', 'E:\\ProjB'] });
  assert.deepEqual(g2.primaryProjects.map((g) => g.name), ['ProjNew', 'ProjC', 'ProjA', 'ProjB']);
});

test('groupSessionsByProjectAndTime：对话单独成组、按时间倒序，不占文件夹组名额，也不落进「其他」', () => {
  const now = Date.now();
  const folders = ['A', 'B', 'C', 'D', 'E'].map((n, i) => ({ sessionId: `f${n}`, cwd: `E:\\Proj${n}`, updatedMs: now - 100 - i, title: n }));
  const sessions = [
    ...folders,
    { sessionId: 'c1', cwd: '', standalone: true, updatedMs: now - 5000, title: '官方对话' },
    { sessionId: 'c2', cwd: '/home/x/.bridge-agy-chats/u1', standalone: true, updatedMs: now - 10, title: 'bridge 对话' },
    { sessionId: 'c3', cwd: '', standalone: true, favorite: true, updatedMs: now, title: '收藏的对话' },
    { sessionId: 'o1', cwd: '', updatedMs: now - 9000, title: '旧的无目录' },
  ];
  const g = groupSessionsByProjectAndTime(sessions, [], '', now);
  assert.deepEqual(g.standalone.map((s) => s.title), ['bridge 对话', '官方对话']);
  assert.deepEqual(g.favorites.map((s) => s.title), ['收藏的对话']);
  assert.equal(g.primaryProjects.length, 5, '五个文件夹都在主列表，对话不挤名额');
  assert.equal(g.moreProjects.length, 0);
  assert.deepEqual(g.otherProjects.flatMap((p) => p.timeGroups.flatMap((t) => t.items)).map((s) => s.title), ['旧的无目录']);
  assert.ok(!g.byProject.some((p) => p.path.includes('.bridge-agy-chats')), '对话的临时目录不成文件夹组');
  assert.equal(g.total, 9);

  const q = groupSessionsByProjectAndTime(sessions, [], '官方', now);
  assert.deepEqual(q.standalone.map((s) => s.title), ['官方对话']);
});

// —— 第二批：侧栏里的工作组 ——
test('collabFolders：文件夹按侧栏先后交全部会话 id；项目给 id 与目录，只认目录的组只给目录，「其他」什么都不给', () => {
  const now = Date.now();
  const sessions = [
    { sessionId: 'a1', projectId: 'p1', cwd: 'E:\Proj', updatedMs: now - 1000 },
    { sessionId: 'a2', projectId: 'p1', cwd: 'E:\Proj', updatedMs: now - 2 * 86_400_000 },
    { sessionId: 'b1', cwd: 'E:\Loose', updatedMs: now - 3000 },
    { sessionId: 'o1', updatedMs: now - 4000 },
  ];
  const g = groupSessionsByProjectAndTime(sessions, [{ id: 'p1', name: 'Proj', path: 'E:\Proj' }], '', now);
  const folders = collabFolders(g.byProject);
  assert.deepEqual(folders, [
    { ids: ['a1', 'a2'], id: 'p1', path: 'E:\Proj' },
    { ids: ['b1'], path: 'E:\Loose' },
    { ids: ['o1'] },
  ]);
});

const VIEW = () => {
  // 最小的页内视图：一个组，规划者是本页的 a2、成员 a3 也在本页、另一个成员在 Codex
  const sess = {
    'agy:a2': { key: 'agy:a2', agent: 'agy', sessionId: 'a2', title: '规划', role: 'planner' },
    'agy:a3': { key: 'agy:a3', agent: 'agy', sessionId: 'a3', title: '成员', role: 'member' },
    'codex:c1': { key: 'codex:c1', agent: 'codex', sessionId: 'c1', title: '审查', role: 'member' },
  };
  return {
    sess,
    groups: { g1: { id: 'g1', goal: '目标', planner: 'agy:a2', members: ['agy:a3', 'codex:c1'], vacant: false } },
    gmeta: { g1: { live: true, fold: null, space: 'E:\Proj', spaceKey: 'e:/proj', cwd: 'E:\Proj', lastAt: 1 } },
  };
};
const WS = [{ key: 'e:/proj', path: 'E:\Proj', name: 'Proj', collab: { agents: null }, projects: { agy: { id: 'p1', name: 'Proj' } } }];

test('collabPlansByKey + arrangeRows：块落在组里最靠前那条会话的位置、其余组员摘掉；搜索时只留标识不摆块', () => {
  const groups = [
    { key: 'p1', projectId: 'p1', path: 'E:\Proj', timeGroups: [{ items: [{ sessionId: 'a1' }, { sessionId: 'a3' }, { sessionId: 'a2' }, { sessionId: 'a4' }] }] },
    { key: 'cwd:x', projectId: null, path: 'E:\Other', timeGroups: [{ items: [{ sessionId: 'x1' }] }] },
  ];
  const plans = pagePlan(VIEW(), WS, { agent: 'agy', folders: collabFolders(groups) });
  const byKey = collabPlansByKey(groups, plans);
  const rows = arrangeRows(byKey.get('p1'), groups[0].timeGroups[0].items, (s) => s.sessionId);
  assert.deepEqual(rows.map((r) => [r.kind, r.key]), [['row', 'a1'], ['group', 'a3'], ['row', 'a4']], 'a3 在 a2 之前：块落在 a3 的位置，a2 收进块里');
  assert.equal(byKey.get('p1').space.key, 'e:/proj');
  assert.equal(byKey.get('cwd:x').space, null, '没开协作的文件夹');
  assert.deepEqual(arrangeRows(byKey.get('cwd:x'), groups[1].timeGroups[0].items, (s) => s.sessionId).map((r) => r.kind), ['row'], '没开协作的文件夹逐条照旧');
  const searching = collabPlansByKey(groups, plans, { blocks: false });
  assert.equal(searching.get('p1').space.key, 'e:/proj', '搜索时文件夹行照样出标识');
  assert.deepEqual(arrangeRows(searching.get('p1'), groups[0].timeGroups[0].items, (s) => s.sessionId).map((r) => r.kind), ['row', 'row', 'row', 'row']);
});

test('peekArranged：块算一行；当前会话落在截掉的那段里时补在末尾（普通行补行，在块里补块）', () => {
  const arranged = [
    ...Array.from({ length: 8 }, (_, i) => ({ kind: 'row', key: 's' + i })),
    { kind: 'group', gid: 'g1', key: 's8' },
    { kind: 'row', key: 's9' },
  ];
  assert.deepEqual(peekArranged(arranged, { limit: 8 }), { shown: arranged.slice(0, 8), rest: 2 });
  assert.deepEqual(peekArranged(arranged, { limit: 8, currentId: 's9' }).shown.map((r) => r.key).slice(-1), ['s9']);
  const inBlock = peekArranged(arranged, { limit: 8, currentId: 'hidden-member', currentGid: 'g1' });
  assert.deepEqual(inBlock.shown.at(-1), { kind: 'group', gid: 'g1', key: 's8' });
  assert.equal(inBlock.rest, 1);
  assert.deepEqual(peekArranged(arranged, { limit: 8, expanded: true }), { shown: arranged, rest: 0 });
  assert.deepEqual(peekArranged(arranged.slice(0, 5), { limit: 8 }).rest, 0);
});

test('blockSessionMenu：收藏 / 重命名 / 删除（点两次）；没有「隐藏对话」——块照组的真实成员画，隐藏了也还在块里', () => {
  const calls = [];
  const items = blockSessionMenu({ favorite: true, onFavorite: (v) => calls.push(['fav', v]), onRename: () => calls.push(['rename']), onHide: () => calls.push(['hide']), onDelete: (c) => calls.push(['del', c]) });
  assert.deepEqual(items.filter((x) => !x.sep).map((x) => x.label), ['取消收藏', '重命名', '删除']);
  assert.ok(!items.some((x) => x.id === 'hide' || x.icon === 'visibility_off'));
  for (const it of items) it.onclick?.();
  assert.deepEqual(calls, [['fav', false], ['rename'], ['del', false]]);
  assert.equal(blockSessionMenu({ confirm: true }).at(-1).label, '确认删除');
});

// —— 读源码断言（同 lib/collab/seams.test.js 的做法）：协作的挂载点都在「是不是协作空间」的判断之后——
// 没开协作的文件夹、不在协作空间里的会话，侧栏与输入框和原来逐字相同 ——
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readSrc = (...p) => readFileSync(join(srcRoot, ...p), 'utf8').replace(/\r\n/g, '\n');

test('侧栏：标识只在 space 有值时挂、块只在摆法给出 group 时挂；摆法一页问一次、先摆再截；协作空间上不画旧插件外观', () => {
  const sb = readSrc('components', 'agy', 'Sidebar.svelte');
  // 一页一次问全部文件夹（约定 ①），搜索时不摆块
  assert.match(sb, /planPage\('agy', collabFolders\(grouped\.byProject\), \{ current: agy\.sessionId \|\| '' \}\), \{ blocks: !hasQuery \}\)/);
  assert.equal((sb.match(/planPage\(/g) || []).length, 1);
  assert.doesNotMatch(sb, /planOf\(/, '一个空间可能对上几个文件夹，不用 planOf');
  assert.match(sb, /onMount\(\(\) => usePages\(\)\)/);
  // 文件夹行的标识：只有一处，包在 {#if space} 里；space 来自摆法（功能没开 / 不是协作空间时为 null）
  assert.equal((sb.match(/<SpaceBadge /g) || []).length, 1);
  assert.match(sb, /\{@const space = spaceFor\(pgrp\)\}/);
  assert.match(sb, /\{#if space\}\s*(?:<!--[^]*?-->\s*)+<span class="sb-cbadge"><SpaceBadge agent="agy" \{space\} counts=\{closed\}/);
  // 块：只有一处，只在 arrangeRows 给出 group 时；普通行照原来的 sessionRow
  assert.equal((sb.match(/<SideGroups /g) || []).length, 1);
  assert.match(sb, /\{#if it\.kind === 'group'\}\s*<!--[^>]*-->\s*<div class="sb-cgroup"><SideGroups agent="agy" gids=\{\[it\.gid\]\}/);
  assert.match(sb, /\{:else\}\s*\{@render sessionRow\(it\.row, decor\)\}/);
  // 先套摆法、再截前 8 条（块算一行）
  assert.match(sb, /const all = arrangeRows\(planFor\(pgrp\), flatItems\(pgrp\), \(s\) => s\.sessionId\);[\s\S]{0,400}peekArranged\(all, \{ limit: GROUP_PEEK/);
  // 内置协作空间上不画旧插件的外观槽位
  assert.match(sb, /const decorOfGroup = \(pgrp\) => \(pgrp\?\.path && !spaceFor\(pgrp\) \?/);
  // 「对话」区与收藏照原来逐条画（没有文件夹路径，不会是协作空间）
  assert.match(sb, /\{#each chatItems as item \(item\.sessionId\)\}\s*\{@render sessionRow\(item\)\}/);
  assert.match(sb, /\{#each grouped\.favorites as item \(item\.sessionId\)\}\s*\{@render sessionRow\(item\)\}/);
});

test('输入框：协作芯片在模型组之后、电脑芯片之前，只在 collabSpace 有值时挂；卡挂在输入框外、不进 .agy-cbox', () => {
  const cp = readSrc('components', 'agy', 'Composer.svelte');
  assert.match(cp, /const collabSpace = \$derived\(agy\.standalone \? null : spaceOf\('agy', /);
  assert.equal((cp.match(/<CollabChip /g) || []).length, 1);
  assert.equal((cp.match(/<CollabPop /g) || []).length, 1);
  assert.match(cp, /<\/span>\s*\{#if collabSpace\}\s*<!--[^>]*-->\s*<CollabChip agent="agy"[^\n]*\/>\s*\{\/if\}\s*\{#if showDevice\}/, '模型组之后、电脑之前');
  assert.match(cp, /\{#if collabOpen && collabSpace\}\s*<CollabPop anchor=\{collabChipEl\}/);
  // 卡在 .agy-cbox 关上之后、加号菜单之前（.agy-cbox 是尺寸容器，放进去会被截成相对定位）
  const box = cp.indexOf('class="agy-cbox"');
  const pop = cp.indexOf('<CollabPop ');
  const attach = cp.indexOf('<AgyAttachMenu');
  assert.ok(box > 0 && pop > box && attach > pop);
  assert.match(cp.slice(box, pop), /<\/AgySendCluster>\s*<\/div>\s*<\/div>\s*<!--/, '卡前面是 .agy-cbox-bar 与 .agy-cbox 的闭合');
  // 和别的弹层互斥
  assert.match(cp, /function toggleCollab\(next\) \{\s*if \(next\) \{\s*agy\.sheetKind = '';\s*agy\.projectSheetOpen = false;\s*attachMenuOpen = false;/);
  assert.match(cp, /function openPop\(kind, el\) \{\s*collabOpen = false;/);
  // 换会话时收起
  assert.match(cp, /\$effect\(\(\) => \{ void agy\.sessionId; collabOpen = false; \}\);/);
});

test('令牌：--co-* 只挂在本页的根 .agy-root 上（不挂 :root / html / body）', () => {
  const css = readSrc('components', 'agy', 'theme.css');
  assert.match(css, /\.agy-root \{\n  --co-fg: var\(--ag-on\);/);
  for (const line of css.split('\n').filter((l) => /--co-[a-z-]+\s*:/.test(l))) {
    assert.doesNotMatch(line, /:root|html|body/);
  }
  const blocks = [...css.matchAll(/([^{}]+)\{[^{}]*--co-[a-z-]+\s*:/g)].map((m) => m[1].trim().split('\n').pop().trim());
  for (const sel of blocks) assert.match(sel, /^\.agy-root(\.(ag-compact|ag-touch))?$|^\.agy-root \.co-page \.md$/, sel);
});

test('会话行的下拉菜单打开时，它所在的那一组不裁切', () => {
  const sb = readSrc('components', 'agy', 'Sidebar.svelte');
  const row = readSrc('components', 'agy', 'SessionRow.svelte');
  // 菜单就画在行里、绝对定位往下（或往上）伸：靠近组边的行，菜单必然伸出组外
  assert.match(row, /<div class="sb-menu" class:up=\{openUpward\}/);
  assert.match(row, /\n  \.sb-menu \{\n    position: absolute;/);
  // 收合动画靠 overflow: hidden，例外必须写在它后面，且认的是菜单真正用的那个类名（跨组件，要 :global）
  const base = sb.search(/\n  \.sb-fold-clip \{[^}]*overflow: hidden;[^}]*\}/);
  const open = sb.search(/\n  \.sb-fold-clip:has\(:global\(\.sb-menu\)\) \{ overflow: visible; \}/);
  assert.ok(base > 0, '收合容器平时裁切');
  assert.ok(open > base, '组里有菜单开着时不裁');
  assert.equal((sb.match(/\.sb-fold-clip[^{\n]*\{[^}]*overflow:/g) || []).length, 2, '没有别的规则再把它盖回去');
  // 每个可折叠的分组都用这同一个容器
  assert.equal((sb.match(/class="sb-fold"/g) || []).length, (sb.match(/class="sb-fold-clip"/g) || []).length);
});
