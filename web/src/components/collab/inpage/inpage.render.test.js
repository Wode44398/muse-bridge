// node --test web/src/components/collab/inpage/inpage.render.test.js
// 页内共用组件真编真渲染一遍（Svelte 的服务端渲染，不起浏览器）：把回放台的页内夹具（web/scripts/collab-qa/pages.mjs）经真的
// 数据层（hub + 页内 store，依赖换成桩，见 collab-qa/harness.mjs）喂给 SideGroups / GroupBlock / SpaceBadge / CollabChip /
// CollabPop / RelayCard，看出来的节点对不对。
// 组件、Row、Mark 与纯函数用的都是原件；换成桩的只有四样：词条（原样返回中文）、长按手势（服务端不跑）、
// 「演不演动效」（calm.js）、数据来源（inpage/wiring.js——测试里把真的 store 包成 source 传进去）。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { loadHub } from '../../../../scripts/collab-qa/harness.mjs';
import { T0, KEY, sid, ref, group, overview, AGENTS, collabWs } from '../../../../scripts/collab-qa/make.mjs';
import { pageScene, pageSceneBackground, pageSceneVacant, pageSceneMany, pageScenePrefix, pageSceneWork, pageScenePaused, SPACE, GID, GOAL, PLANNER, memberSid, BRIEF, BACKGROUND, briefText, reportText } from '../../../../scripts/collab-qa/pages.mjs';
import { relayItems, outItem, sentItem, reportsForTurns } from '../../../lib/collab/relayCore.js';
import { canOpenTarget, openTarget, isOpening } from './route.js';
import { anchorBox, placePop } from './place.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const COLLAB = join(HERE, '..');
const SRC = join(COLLAB, '..', '..');

// —— 把组件编成服务端产物，放进一个临时目录；纯函数的依赖用原件，四样换桩 ——
const dir = mkdtempSync(join(tmpdir(), 'collab-inpage-ssr-'));
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
mkdirSync(join(dir, 'stubs'));
writeFileSync(join(dir, 'stubs', 'i18n.js'), `const fill = (s, p) => String(s).replace(/\\{(\\w+)\\}/g, (m, k) => (p && p[k] != null ? String(p[k]) : m));
export const t = (s, p) => fill(s, p);
export const tc = (ctx, s, p) => fill(s, p);`);
writeFileSync(join(dir, 'stubs', 'long-press.js'), 'export const longPress = () => ({});');
writeFileSync(join(dir, 'stubs', 'fade-overflow.js'), 'export const fadeOverflow = () => ({});');
writeFileSync(join(dir, 'stubs', 'calm.js'), 'export const ctl = { calm: false };\nexport const calm = () => ctl.calm;');
// 缺省的数据来源在测试里用不到（每次渲染都传 source）；给一个「功能没开」的空壳，漏传了也只是渲染为空
writeFileSync(join(dir, 'stubs', 'wiring.js'), 'export const pageSource = { on: false, now: 0, view: () => ({ spaces: [], groups: {}, sess: {}, gmeta: {} }) };');
const stub = (f) => pathToFileURL(join(dir, 'stubs', f)).href;
const STUB = new Map([
  [join(SRC, 'lib', 'i18n.js'), stub('i18n.js')], [join(SRC, 'lib', 'longPress.js'), stub('long-press.js')], [join(SRC, 'lib', 'fadeOverflow.js'), stub('fade-overflow.js')],
  [join(COLLAB, 'calm.js'), stub('calm.js')], [join(HERE, 'wiring.js'), stub('wiring.js')],
]);
// 组件可以直接引的纯模块（都没有 rune、不碰 DOM）。引了别的 = 把重的依赖拉进了共用组件，这里当场报错
const PURE = new Set([
  join(COLLAB, 'shape.js'), join(HERE, 'route.js'), join(HERE, 'place.js'), join(HERE, 'clamped.js'), join(HERE, 'reveal.js'),
  ...['viewCore.js', 'pagesCore.js', 'relayCore.js', 'agents.js'].map((f) => join(SRC, 'lib', 'collab', f)),
]);
const PARTS = ['Mark.svelte', 'Row.svelte', 'CtlButton.svelte', ...readdirSync(HERE).filter((f) => f.endsWith('.svelte')).sort().map((f) => 'inpage/' + f)];
const outOf = (rel) => join(dir, rel.replace(/[\\/]/g, '__') + '.js');
for (const rel of PARTS) {
  const file = join(COLLAB, rel);
  const out = compile(readFileSync(file, 'utf8'), { filename: rel, generate: 'server' });
  assert.deepEqual(out.warnings.map((w) => w.code), [], `${rel} 编译没有警告`);
  const code = out.js.code
    .replace(/^import\s+['"][^'"]+\.css['"];?\s*$/gm, '')                                   // 样式表：服务端不要
    .replace(/(from\s+|import\s+)(['"])([^'"]+)\2/g, (m, head, q, spec) => {
      if (spec === 'svelte' || spec.startsWith('svelte/')) return `${head}'${import.meta.resolve(spec)}'`;
      const abs = resolve(dirname(file), spec);
      if (STUB.has(abs)) return `${head}'${STUB.get(abs)}'`;
      if (abs.endsWith('.svelte')) {
        const r = relative(COLLAB, abs).replace(/\\/g, '/');
        if (!PARTS.includes(r)) throw new Error(`${rel} 引了共用组件之外的组件：${spec}`);
        return `${head}'${pathToFileURL(outOf(r)).href}'`;
      }
      if (!PURE.has(abs)) throw new Error(`${rel} 引了测试没备的模块：${spec}`);
      return `${head}'${pathToFileURL(abs).href}'`;
    });
  writeFileSync(outOf(rel), code);
}
const load = async (rel) => (await import(pathToFileURL(outOf(rel)).href)).default;
const [SideGroups, GroupBlock, SpaceBadge, CollabChip, CollabPop, RelayCard, Glyph, AwayTag] = await Promise.all(
  ['SideGroups', 'GroupBlock', 'SpaceBadge', 'CollabChip', 'CollabPop', 'RelayCard', 'Glyph', 'AwayTag'].map((n) => load(`inpage/${n}.svelte`)));
const calmCtl = (await import(stub('calm.js'))).ctl;

// —— 渲染与读节点 ——
const html = (C, props) => render(C, { props }).body.replace(/<!--.*?-->/g, '');
const cls = (s) => new Set((/class="([^"]*)"/.exec(s) || ['', ''])[1].split(/\s+/).filter((c) => c && !c.startsWith('svelte-')));
const text = (s) => s.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
/** 同上，再去掉全部空格（卡头这种一串小节点拼起来的，节点之间的空白不算数）。 */
const squash = (s) => text(s).replace(/ /g, '');
/** 一段 html 里的行（Row）：[{ sid, st, cls, label, title, tag, obj, mono, meta, toggle, ro }]，照节点的先后。 */
function rowsOf(h) {
  return h.split(/(?=<div class="row[ "])/).filter((x) => x.startsWith('<div class="row')).map((r) => ({
    sid: /data-sid="([^"]*)"/.exec(r)[1], st: /data-st="([^"]*)"/.exec(r)[1], cls: cls(r),
    label: (/aria-label="([^"]*)"/.exec(r) || ['', ''])[1],
    title: (/class="tt[^"]*"[^>]*>([^<]*)</.exec(r) || ['', ''])[1],
    tag: (/class="tag[^"]*"[^>]*>([^<]*)</.exec(r) || ['', ''])[1],
    obj: (/class="obj[^"]*"[^>]*>([^<]*)</.exec(r) || ['', ''])[1], mono: /class="obj[^"]*\bmono\b/.test(r),
    meta: (/class="meta-in[^"]*"[^>]*>(.*?)<\/span>/.exec(r) || ['', ''])[1].replace(/<svg.*?<\/svg>/, '✓'),
    toggle: /class="tg[ "]/.test(r) ? (/class="tg[^>]*aria-expanded="(true|false)"/.exec(r) || ['', '?'])[1] : '',
    ro: /class="hit[^>]*aria-disabled="true"/.test(r), current: /class="hit[^>]*aria-current="true"/.test(r),
  }));
}
const brief = (r) => [r.sid.replace(/^(\w+):(\w\w)0+-.*$/, '$1:$2'), r.st, [...r.cls].filter((c) => c !== 'row').sort().join(' '), r.tag, r.obj, r.meta];

// —— 数据：真的 hub 与页内 store，按夹具起；包成组件认的 source ——
function sourceOf(h, extra = {}) {
  const opened = [];
  const P = h.pages;
  return {
    opened,
    get on() { return P.pagesOn(); }, get now() { return P.pageNow(); },
    view: () => P.pageView(), use: () => P.usePages(),
    groupOf: P.groupOf, sharedWith: P.sharedWith, statsOf: P.statsOf, chipOf: P.chipOf, toggleGroup: P.toggleGroup, onFx: P.onPageFx,
    awayRow: P.awayRow, homeOfGroup: P.homeOfGroup, awayMember: P.awayMember,
    useCalls: () => () => {}, callsOf: (agent, sessionId) => h.api.ctl.calls ? h.api.ctl.calls(sessionId, agent).map((c) => ({ ...c })) : [],
    open: (o) => { opened.push(o); }, opening: null, backLayer: () => () => {},
    ...extra,
  };
}
async function boot(t, scene, { connect = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
  const h = await loadHub({ pages: true, overview: scene.overview });
  t.after(h.dispose);
  h.api.ctl.groups = scene.groups;
  h.api.ctl.calls = (session, agent) => scene.calls(agent, session);
  if (connect) { h.emit({ type: 'hello', collabV: 4 }); await h.settle(); }
  h.pages.usePages();                                  // 页面的侧栏 / 输入框挂载时调的那一下（服务端渲染不跑 onMount）
  t.mock.timers.tick(0); await h.settle();
  return { h, P: h.pages, src: sourceOf(h) };
}
// 同一个用例里再起一份（时钟已经接管过）
async function boot2(t, scene) {
  const h = await loadHub({ pages: true, overview: scene.overview });
  t.after(h.dispose);
  h.api.ctl.groups = scene.groups;
  h.emit({ type: 'hello', collabV: 5 }); await h.settle();
  h.pages.usePages(); t.mock.timers.tick(0); await h.settle();
  return sourceOf(h);
}
const folderOf = (scene, agent, i = 0) => scene.pages[agent].folders[i];
const planOf = (P, scene, agent, i = 0) => { const f = folderOf(scene, agent, i); return P.planOf(agent, { id: f.id, path: f.path }, f.rows.map((r) => r.id)); };

test('住在别处的成员（维护者 12-10）：组块里那一行的拐弯画成虚线、标题后面写它住的工作空间；它住的文件夹里那一行带组的标记，点开是整组', async (t) => {
  const base = pageScene('done');
  const g = JSON.parse(JSON.stringify(base.groups[0]));
  g.members.find((m) => m.agent === 'codex').cwd = 'D:/Notes/media';     // Codex 成员住在 media（组在 bridge build）
  const scene = { ...base, groups: [g], overview: { ...base.overview, groups: base.overview.groups.map((x) => (x.id === g.id ? g : x)) } };
  const { P, src } = await boot(t, scene);
  const h = html(SideGroups, { agent: 'claude', gids: [GID], source: src, onopen: () => {} });
  const kids = h.split('<div class="kid').slice(1);
  const far = kids.filter((k) => cls('<div class="kid' + k).has('far'));
  assert.equal(far.length, 1, '只有住在外面的那一名成员');
  assert.match(far[0], /data-co-far="codex:/);
  assert.match(far[0], /class="ln[^"]*">media</, '标题后面写它住的工作空间');
  assert.match(h, new RegExp(`data-co-head="${GID}"`), '头行可被落点认出');
  // 它住的文件夹（Codex 页的 media）里那一行：组环 + 组所在的工作空间名
  const tag = html(AwayTag, { agent: 'codex', sessionId: memberSid('codex'), source: src });
  assert.match(tag, /class="aw co-aw co-page[^"]*"/);
  assert.match(tag, /data-co-away="codex:/);
  assert.match(squash(tag), /bridgebuild/, '写的是组所在的工作空间');
  assert.equal(html(AwayTag, { agent: 'codex', sessionId: sid('zz'), source: src }), '', '不在任何组里：不产生节点');
  assert.ok(P.awayMember(P.pageView().groups[GID], ref('codex', memberSid('codex'))), '数据层认得出');
});

test('没连上、不是协作空间、这一家不参与：SideGroups / SpaceBadge / CollabChip 的产物是空串——与没开协作逐字相同', async (t) => {
  // ① 没连上（老服务端也一样）：hub 没有 hello，功能没开
  const scene = pageScene('need');
  const off = await boot(t, scene, { connect: false });
  assert.equal(off.src.on, false);
  assert.equal(off.P.spaceOf('claude', { id: 'proj_bb' }), null);
  assert.equal(html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: off.src }), '');
  assert.equal(html(SpaceBadge, { agent: 'claude', space: SPACE, counts: true, source: off.src }), '');
  assert.equal(html(CollabChip, { agent: 'claude', sessionId: PLANNER, space: SPACE, source: off.src }), '');
  // ② 连上了：没开协作的文件夹（space 为 null、摆法是空的）
  off.h.emit({ type: 'hello', collabV: 4 });
  await off.h.settle();
  t.mock.timers.tick(0); await off.h.settle();
  const { P, src } = off;
  assert.equal(src.on, true);
  const heat = folderOf(scene, 'claude', 1);
  const none = P.spaceOf('claude', { id: heat.id, path: heat.path });
  assert.equal(none, null);
  const plan = planOf(P, scene, 'claude', 1);
  assert.deepEqual([plan.space, plan.anchors.size, plan.hidden.size, plan.top], [null, 0, 0, []]);
  assert.equal(html(SideGroups, { agent: 'claude', gids: plan.top, selected: heat.rows[0].id, source: src }), '');
  assert.equal(html(SpaceBadge, { agent: 'claude', space: none, counts: true, source: src }), '');
  assert.equal(html(CollabChip, { agent: 'claude', sessionId: heat.rows[0].id, space: none, source: src }), '');
  // 同一份数据下协作空间那个文件夹是有东西的（上面的空串不是因为没数据）
  assert.notEqual(html(SpaceBadge, { agent: 'claude', space: P.spaceOf('claude', { id: 'proj_bb' }), source: src }), '');
  assert.notEqual(html(SideGroups, { agent: 'claude', gids: [GID], source: src }), '');
  // 给的组画不出来（不存在、已归档）：同样为空，不留一个空容器
  assert.equal(html(SideGroups, { agent: 'claude', gids: ['grp_00000000'], source: src }), '');
  assert.equal(html(SideGroups, { agent: 'claude', gids: [], source: src }), '');
});

test('这一家不在协作空间的参与名单里：这一页上没有标识、没有芯片、没有块，别家的活动组也不出现', async (t) => {
  const scene = pageScene('need');
  const only = collabWs(KEY.bb, 'bridge build', { collab: { agents: ['claude', 'agy'] }, projects: SPACE.projects });
  scene.overview = { ...scene.overview, workspaces: [only, ...scene.overview.workspaces.slice(1)] };
  const { P, src } = await boot(t, scene);
  const f = folderOf(scene, 'codex');
  const space = P.spaceOf('codex', { id: f.id, path: f.path });
  const plan = P.planOf('codex', { id: f.id, path: f.path }, f.rows.map((r) => r.id));
  assert.deepEqual([space, plan.space, plan.anchors.size, plan.hidden.size, plan.top], [null, null, 0, 0, []]);
  assert.equal(html(SpaceBadge, { agent: 'codex', space, counts: true, source: src }), '');
  assert.equal(html(CollabChip, { agent: 'codex', sessionId: memberSid('codex'), space, source: src }), '');
  assert.equal(html(SideGroups, { agent: 'codex', gids: plan.top, source: src }), '');
  // 参与的那两家照常；「和谁共用」里也没有不参与的
  const mine = P.spaceOf('claude', { id: 'proj_bb' });
  assert.match(html(SpaceBadge, { agent: 'claude', space: mine, source: src }), /aria-label="与 Antigravity 共用"/);
});

test('侧栏的工作组块：头行是目标与分段环、右侧「已回报 / 派出」，成员照轮到谁排；本页打开着的那条垫选中色', async (t) => {
  const scene = pageScene('need');
  const { P, src } = await boot(t, scene);
  // Claude 页：规划者是本页的，排在协作空间那个文件夹的最前——它那一行原位换成块
  const plan = planOf(P, scene, 'claude');
  assert.deepEqual([[...plan.anchors], [...plan.hidden], plan.top], [[[PLANNER, GID]], [], []]);
  const own = () => {};                                  // 页面原有的打开函数
  const h = html(SideGroups, { agent: 'claude', gids: [plan.anchors.get(PLANNER)], selected: PLANNER, source: src, onopen: own });
  assert.match(h, /^<div class="sgs co-page[^"]*"><div class="gb co-page[^"]*" data-g="grp_000000a1">/);
  const rows = rowsOf(h);
  assert.deepEqual(rows.map(brief), [
    ['claude:p1', 'bg', 'dense lead selected', '', '等待 2 项回报', '1/3'],     // 头行：目标，环按成员分段，右侧是进度
    ['codex:m1', 'need', 'dense', '待批准', 'git push', '3 分钟'],
    ['agy:m2', 'need', 'dense', '待回复', '配音选用哪一版？', '2 分钟'],
    ['dimensio:m3', 'seen', 'compact dense', '', '', '✓'],                       // 已回报：单行、对勾
  ]);
  assert.deepEqual([rows[0].title, rows[0].toggle, rows[0].current, rows[1].mono, rows[1].current], [GOAL, 'true', true, true, false]);
  assert.equal((h.match(/class="sg[ "]/g) || []).length, 3, '头行的环分三段');
  assert.match(h.split('data-sid="claude:p1')[1], /--S:\s*26px/, '页内的头行标志是 26');
  assert.match(h.split('data-sid="codex:m1')[1], /--S:\s*24px/);
  assert.match(h.split('data-sid="dimensio:m3')[1], /--S:\s*20px/);
  assert.equal(rows.every((r) => !r.ro), true, '都点得开');
  // 页面没给打开函数：本页这一家的行只显示、不可点（别家的照常由数据来源跳过去）
  assert.deepEqual(rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: src })).map((r) => r.ro), [true, false, false, false]);
  assert.match(rows[1].label, /^Codex，审查总览接口契约，待批准。打开该会话$/);
  // Codex 页：本页只有那一名成员，块落在它的位置；选中的是它
  const cx = planOf(P, scene, 'codex');
  assert.deepEqual([...cx.anchors], [[memberSid('codex'), GID]]);
  const cr = rowsOf(html(SideGroups, { agent: 'codex', gids: [GID], selected: memberSid('codex'), source: src }));
  assert.deepEqual(cr.map((r) => [r.sid.slice(0, 8), r.cls.has('selected')]), [['claude:p', false], ['codex:m1', true], ['agy:m200', false], ['dimensio', false]]);
  // 深色：根上带 dark（状态色换成深色那一套）
  assert.match(html(SideGroups, { agent: 'claude', gids: [GID], dark: true, source: src }), /^<div class="sgs co-page [^"]*\bdark\b[^"]*"><div class="gb co-page [^"]*\bdark\b/);
});

test('四端侧栏与回报卡：执行、后台、停滞同组，折叠仍能看出停滞，阶段通知不标为完成', async (t) => {
  const scene = pageSceneBackground();
  const { P, src, h } = await boot(t, scene);
  const side = (agent) => rowsOf(html(SideGroups, { agent, gids: [GID], source: src, onopen: () => {} }));
  for (const { id } of AGENTS) {
    const rows = side(id);
    assert.deepEqual(rows.map(brief), [
      ['claude:p1', 'bg', 'dense lead', '', '后台停滞 · 待回报 3 项', '0/3'],
      ['codex:m1', 'run', 'dense', '执行中', 'node --test src/collab', '8 分钟'],
      ['agy:m2', 'bg', 'dense', '', '已回答，后台运行中', '2 分钟'],
      ['dimensio:m3', 'bg', 'dense', '', '后台长时间无进展', '6 分钟'],
    ]);
    for (const r of rows) assert.ok(r.label.includes(r.tag || r.obj));
  }
  P.toggleGroup(GID, true);
  assert.deepEqual(side('claude').map((r) => r.obj), ['后台停滞 · 待回报 3 项']);
  h.emit({ type: 'collab.runs', rev: 11, runs: scene.overview.runs.map((r) => ({ ...r, bgStalled: false })) });
  await h.settle();
  assert.deepEqual(side('claude').map((r) => r.obj), ['后台运行中 · 待回报 3 项']);
  const msg = scene.feeds.claude.find((f) => f.k === 'relay').text;
  const item = relayItems(msg, { host: 'claude' }).items[0];
  const card = html(RelayCard, { agent: 'claude', sessionId: PLANNER, source: src, item });
  assert.deepEqual([...card.matchAll(/data-st="(\w+)">([^<]*)</g)].map((m) => m.slice(1)),
    [['background', '已回答，后台运行中'], ['stalled', '后台长时间无进展']]);
  assert.match(card, />进展</);
  assert.doesNotMatch(card, />已完成<|>已回报<|>回报</);
  // 停在待批准 / 提问的卡片上：同样是进展，不是回报
  const ask = html(RelayCard, { agent: 'claude', sessionId: PLANNER, source: src, item: { ...item, notes: [{ ...item.notes[0], status: 'waiting' }] } });
  assert.match(ask, /data-st="waiting">待处理</);
  assert.doesNotMatch(ask, />回报</);
});

test('四个场景的块：运行中 / 全部回报 / 已读后不活动（收成头行，含本页当前会话时展开）', async (t) => {
  // 运行中
  let { P, src, h } = await boot(t, pageScene('run'));
  const own = () => {};
  assert.deepEqual(rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], source: src, onopen: own })).map(brief), [
    ['claude:p1', 'bg', 'dense lead', '', '等待 3 项回报', '0/3'],
    ['codex:m1', 'run', 'dense', '执行中', 'node --test src/collab', '8 分钟'],
    ['agy:m2', 'run', 'dense', '执行中', '录屏 第 2 段', '8 分钟'],
    ['dimensio:m3', 'run', 'dense', '执行中', 'locales/en.json', '7 分钟'],
  ]);
  // 全部回报、规划者的结果还没看：头行是「已完成」加结果，右侧仍是进度（页内不换成对勾）
  h.m.collabDebugApi().load(pageScene('done').overview);
  await h.settle();
  assert.deepEqual(rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], source: src, onopen: own })).map(brief), [
    ['claude:p1', 'done', 'dense fin lead', '已完成', '3 项已交付，2 处契约待确认', '3/3'],   // fin：都已回报，「3/3」平时收起、悬停才出（维护者 12-10）
    ['codex:m1', 'seen', 'compact dense', '', '', '✓'],
    ['agy:m2', 'seen', 'compact dense', '', '', '✓'],
    ['dimensio:m3', 'seen', 'compact dense', '', '', '✓'],
  ]);
  // 看过了：组不再活动（只在完整的组表里）。默认收成头行一行——单行、右侧仍是进度；箭头是收着的
  const seen = pageScene('seen');
  h.api.ctl.groups = seen.groups;
  h.m.collabDebugApi().load(seen.overview);
  P.refreshPageGroups();
  t.mock.timers.tick(700); await h.settle();
  assert.equal(P.pageView().gmeta[GID].live, false);
  const shut = rowsOf(html(SideGroups, { agent: 'agy', gids: [GID], selected: sid('x6'), source: src, onopen: own }));
  assert.deepEqual(shut.map(brief), [['claude:p1', 'seen', 'dense fin lead single', '', '', '3/3']]);
  assert.equal(shut[0].toggle, 'false');
  // 这一页当前打开的会话在它里面：默认展开
  const open = rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: src, onopen: own }));
  assert.deepEqual([open.length, open[0].toggle, open[0].cls.has('selected')], [4, 'true', true]);
  assert.equal(rowsOf(html(SideGroups, { agent: 'agy', gids: [GID], selected: memberSid('agy'), source: src })).length, 4);
  // 用户手动收起之后以用户的为准
  P.toggleGroup(GID, true);
  assert.equal(rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: src })).length, 1);
});

test('规划者空缺的头行只显示、不可点；成员多于 8 个时已回报的收成一行', async (t) => {
  const { src, h } = await boot(t, pageSceneVacant());
  // 两名成员还在等用户处理：头行是「等待回报」，没有标志，读屏文案里不带是哪一家，也没有「打开」
  let rows = rowsOf(html(SideGroups, { agent: 'codex', gids: [GID], selected: memberSid('codex'), source: src, onopen: () => {} }));
  assert.deepEqual([rows[0].sid, rows[0].st, rows[0].ro, rows[0].label], ['planner:' + GID, 'bg', true, `${GOAL}，等待回报`]);
  assert.deepEqual(rows.slice(1).map((r) => r.ro), [false, false, false], '成员照常点得开');
  const head = html(SideGroups, { agent: 'codex', gids: [GID], source: src }).split('data-sid="codex:')[0];
  assert.doesNotMatch(head, /<img|viewBox="0 0 129 86"/, '空缺的头行没有标志');
  // 成员多于 8 个
  h.m.collabDebugApi().load(pageSceneMany().overview);
  await h.settle();
  const many = html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: src });
  rows = rowsOf(many);
  assert.deepEqual([rows.length, rows[0].meta, rows.filter((r) => r.st === 'seen').length], [6, '6/11', 0], '头行 + 5 名在跑的；已回报的 6 名不逐个列');
  assert.match(many, /<button type="button" class="fold[^"]*" aria-expanded="false" aria-label="已回报 6 项">/);
  assert.equal(text(/<button type="button" class="fold[\s\S]*?<\/button>/.exec(many)[0]), '已回报 6');
});

test('成员标题开头相同、只差结尾：成员行拆成两段（开头可收缩 + 结尾不收缩），悬停是完整标题；头行照旧', async (t) => {
  const { src } = await boot(t, pageScenePrefix());
  const out = html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: src });
  const cuts = [...out.matchAll(/<span class="tt cut[^"]*" title="([^"]*)"><span class="th[^"]*">([^<]*)<\/span><span class="tl[^"]*">([^<]*)<\/span><\/span>/g)]
    .map((m) => [m[1], m[2], m[3]]).sort((a, b) => a[2].localeCompare(b[2]));
  assert.deepEqual(cuts.map((c) => c[2]), ['（Antigravity 稿）', '（Codex 稿）', '（dimensio 稿）']);
  cuts.forEach(([full, head, tail]) => { assert.equal(head, 'dimensio personal agent 升级方案'); assert.equal(full, head + tail); });
  assert.match(out, new RegExp(`<span class="tt[^"]*">${GOAL}</span>`), '头行不拆');
});

test('成员标题没有共同开头：成员行不拆，与原来逐字相同', async (t) => {
  const { src: plain } = await boot(t, pageScene('need'));
  assert.doesNotMatch(html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: plain }), /class="tt cut/);
});

test('文件夹行的标识：和谁共用；计数只在页面说「文件夹收起了」时出现', async (t) => {
  const { P, src, h } = await boot(t, pageScene('need'));
  const space = P.spaceOf('claude', { id: 'proj_bb' });
  const open = html(SpaceBadge, { agent: 'claude', space, source: src });
  assert.match(open, /^<span class="sb co-page[^"]*" role="img" aria-label="与 Codex、Antigravity、dimensio 共用">/);
  assert.deepEqual([(open.match(/class="mk[^"]*\bbare\b/g) || []).length, /class="ct/.test(open)], [3, false], '展开时只有另外三家的标志（不带环）');
  assert.deepEqual((open.match(/data-agent="(\w+)"/g) || []), ['data-agent="codex"', 'data-agent="agy"', 'data-agent="dimensio"']);
  // 收起：两项待处理（规划者只是在等回报，不算运行中）
  const shut = html(SpaceBadge, { agent: 'claude', space, counts: true, source: src });
  assert.match(shut, /aria-label="与 Codex、Antigravity、dimensio 共用，2 项待处理"/);
  assert.deepEqual([text(/<span class="ct need[\s\S]*?<\/span>/.exec(shut)[0]), /class="ct run/.test(shut)], ['2', false]);
  // 别的页看到的是另外三家
  assert.match(html(SpaceBadge, { agent: 'agy', space: P.spaceOf('agy', { id: 'ag_bb' }), source: src }), /aria-label="与 Claude、Codex、dimensio 共用"/);
  // 运行中的场景：三项运行中
  h.m.collabDebugApi().load(pageScene('run').overview);
  await h.settle();
  const run = html(SpaceBadge, { agent: 'claude', space, counts: true, source: src });
  assert.match(run, /aria-label="与 Codex、Antigravity、dimensio 共用，3 项运行中"/);
  assert.equal(text(/<span class="ct run[\s\S]*?<\/span>/.exec(run)[0]), '3');
});

test('协作芯片：在工作组里是分段环加进度，未入组和新对话不占位', async (t) => {
  const scene = pageScene('need');
  const { P, src, h } = await boot(t, scene);
  const space = P.spaceOf('claude', { id: 'proj_bb' });
  const inGroup = html(CollabChip, { agent: 'claude', sessionId: PLANNER, space, source: src });
  assert.match(inGroup, /^<button type="button" class="chip co-page[^"]*" aria-haspopup="dialog" aria-expanded="false" aria-label="工作组：为主页添加协作通览，已回报 1 项，共 3 项">/);
  assert.deepEqual([(inGroup.match(/class="sg[ "]/g) || []).length, /class="mk[^"]*\bringOnly\b/.test(inGroup), text(inGroup)], [3, true, '1/3']);
  assert.deepEqual((inGroup.match(/data-tone="(\w+)"/g) || []), ['data-tone="in"', 'data-tone="need"', 'data-tone="need"'], '已回报的段在前，待处理的两段是琥珀');
  assert.equal(text(html(CollabChip, { agent: 'codex', sessionId: memberSid('codex'), space: P.spaceOf('codex', { id: 'cx_bb' }), source: src })), '1/3', '成员那一侧也是进度');
  // 协作空间里、不在任何工作组里的会话
  const loose = html(CollabChip, { agent: 'claude', sessionId: sid('x0'), space, open: true, source: src });
  assert.equal(loose, '');
  for (const agent of ['claude', 'codex', 'agy', 'dimensio']) {
    assert.equal(html(CollabChip, { agent, sessionId: '', space, source: src }), '');
  }
  // 没有工作组
  h.api.ctl.groups = [];
  h.m.collabDebugApi().load(pageScene('idle').overview);
  P.refreshPageGroups();
  t.mock.timers.tick(700); await h.settle();
  const idle = html(CollabChip, { agent: 'claude', sessionId: sid('x0'), space, source: src });
  assert.equal(idle, '');
});

test('芯片的卡仅展开当前组，其他组即使在同一空间也不显示', async (t) => {
  const scene = pageScene('need');
  const other = group('grp_other', KEY.bb, { agent: 'claude', id: 'x0', live: 'working' }, [], { goal: '另一组' });
  scene.groups.push(other);
  scene.overview.groups.push(other);
  const { P, src, h } = await boot(t, scene);
  assert.ok(P.pageView().groups.grp_other);
  const space = P.spaceOf('codex', { id: 'cx_bb' });
  const pop = html(CollabPop, { agent: 'codex', sessionId: memberSid('codex'), space, source: src });
  assert.match(pop, /role="dialog" aria-label="工作组"/);
  assert.match(pop, /bridge build/);
  assert.doesNotMatch(pop, /另一组|与 Claude、Antigravity、dimensio 共用/);
  assert.equal(html(CollabPop, { agent: 'codex', sessionId: sid('x3'), space, source: src }), '');
  assert.equal(text(html(CollabChip, { agent: 'claude', sessionId: sid('x0'), space, source: src })), '协作');
  const rows = rowsOf(pop);
  assert.deepEqual(rows.map((r) => [r.sid.slice(0, 8), r.toggle, r.cls.has('selected')]), [['claude:p', '', false], ['codex:m1', '', true], ['agy:m200', '', false], ['dimensio', '', false]]);
  assert.doesNotMatch(pop, /class="empty/);
  // 没有工作组
  h.api.ctl.groups = [];
  h.m.collabDebugApi().load(pageScene('idle').overview);
  P.refreshPageGroups();
  t.mock.timers.tick(700); await h.settle();
  const empty = html(CollabPop, { agent: 'codex', sessionId: sid('x3'), space, source: src });
  assert.equal(empty, '');
});

test('派出卡：每项一行、状态是活的，卡头是「派出 · n 项」与进度；访客看到的行不可点', async (t) => {
  const scene = pageScene('need');
  const { src, h } = await boot(t, scene);
  const item = outItem(scene.feeds.claude.find((f) => f.k === 'out').rows);
  const card = html(RelayCard, { item, agent: 'claude', sessionId: PLANNER, source: src, onopen: () => {} });
  assert.match(card, /^<div class="rc co-page[^"]*" data-k="out">/);
  assert.equal(squash(/<div class="hd[\s\S]*?<\/div>/.exec(card)[0]), '派出3项1/3');
  assert.match(card, /class="pg[^"]*" role="img" aria-label="已回报 1 项，共 3 项">1\/3</);
  assert.deepEqual(rowsOf(card).map(brief), [
    ['codex:m1', 'need', 'dense', '待批准', 'git push', '3 分钟'],
    ['agy:m2', 'need', 'dense', '待回复', '配音选用哪一版？', '2 分钟'],
    ['dimensio:m3', 'seen', 'compact dense', '', '', '✓'],
  ]);
  assert.equal(rowsOf(card).every((r) => !r.ro), true);
  assert.doesNotMatch(card, /停止|<button[^>]*class="(?!hit)/, '行上不放按钮（卡只看和跳）');
  // 只派了一项：卡头不写「1 项」、不出进度
  const one = html(RelayCard, { item: outItem(item.rows.slice(0, 1)), agent: 'claude', sessionId: PLANNER, source: src });
  assert.equal(squash(/<div class="hd[\s\S]*?<\/div>/.exec(one)[0]), '派出');
  // 没有可画的行：不留一张空卡
  assert.equal(html(RelayCard, { item: { k: 'out', rows: [] }, agent: 'claude', sessionId: PLANNER, source: src }), '');
  assert.equal(html(RelayCard, { item: null, source: src }), '');
});

test('派出卡在数据层没连上时不比现在差：台账里有就按台账，没有就按页面给的提示；同名、还没拿到会话 id 的两行各是各的', async (t) => {
  const scene = pageScene('need');
  const { h } = await boot(t, scene, { connect: false });
  const calls = [
    { id: 'call_00000001', at: T0 - 9000, kind: 'spawn', state: 'done', endedAt: T0 - 60_000, result: '评分表已更新', dir: 'out', from: { agent: 'claude', sid: PLANNER }, to: { agent: 'codex', sid: sid('z1') } },
    { id: 'call_00000002', at: T0 - 8000, kind: 'spawn', state: 'failed', endedAt: T0 - 30_000, result: '模型服务连接失败', dir: 'out', from: { agent: 'claude', sid: PLANNER }, to: { agent: 'agy', sid: sid('z2') } },
  ];
  const src = sourceOf(h, { callsOf: () => calls });
  assert.equal(src.on, false);
  const item = outItem([
    { agent: 'codex', sessionId: sid('z1'), title: '更新评分表' }, { agent: 'agy', sessionId: sid('z2'), title: '录一段演示' },
    { agent: 'claude', sessionId: sid('z3'), title: '核对更新日志', hint: { busy: true } }, { agent: 'claude', sessionId: sid('z4'), title: '整理发版说明', hint: { busy: true, pending: true } },
    { agent: 'dimensio', sessionId: '', title: '同名任务' }, { agent: 'dimensio', sessionId: '', title: '同名任务' },
  ]);
  const rows = rowsOf(html(RelayCard, { item, agent: 'claude', sessionId: PLANNER, source: src, onopen: () => {} }));
  assert.deepEqual(rows.map((r) => [r.st, r.tag, r.obj, r.meta, r.title]), [
    ['seen', '', '', '✓', '更新评分表'],                       // 台账：已回报
    ['err', '失败', '模型服务连接失败', '刚刚', '录一段演示'],     // 台账：失败
    ['run', '', '运行中', '', '核对更新日志'],                  // 页面的提示：在运行（不知道在做什么，写中性的「运行中」）
    ['need', '待处理', '', '', '整理发版说明'],                 // 页面的提示：在等用户
    ['idle', '', '', '', '同名任务'], ['idle', '', '', '', '同名任务'],
  ]);
  assert.equal(new Set(rows.map((r) => r.sid)).size, 6, '每一行的 id 唯一');
  assert.deepEqual(rows.slice(4).map((r) => r.sid), ['out:dimensio:#4', 'out:dimensio:#5']);
});

test('转来卡：卡头是来源与「打开来源」，正文只有任务标题与内容；给模型看的组头不上卡，工作组、规划者、背景、回报方式收在「详情」里', async (t) => {
  const scene = pageScene('need');
  const { src, h } = await boot(t, scene);
  const { items, relayed } = relayItems(scene.feeds.codex[0].text, { host: 'codex' });
  assert.deepEqual([items.length, relayed, items[0].k], [1, true, 'in']);
  const props = { item: items[0], agent: 'codex', sessionId: memberSid('codex'), source: src };
  const card = html(RelayCard, props);
  assert.match(card, /^<div class="rc co-page[^"]*" data-k="in">/);
  const hd = /<div class="hd[\s\S]*?<\/div>/.exec(card)[0];
  assert.equal(squash(hd), `转来Claude${GOAL}打开来源`);
  assert.match(hd, /class="mk[^"]*\bbare\b[^"]*" data-agent="claude"/, '来源的标志是 Clawd，不带环');
  assert.match(card, /<p class="h[^"]*">审查总览接口契约<\/p>/, '任务标题 = 派活时起的标题');
  assert.match(card, new RegExp(`<div class="tx[^"]*\\bclamp\\b[^"]*">${BRIEF.codex.text.slice(0, 20)}`));
  assert.doesNotMatch(card, /你是工作组|collab\.board|session-hint|send_message|【背景】|【任务】|grp_000000a1/, '写给模型的那些话一个字都不上卡');
  assert.match(card, /<button type="button" class="tgl[^"]*" aria-expanded="false">详情/);
  assert.doesNotMatch(card, /<dl/, '详情默认收着');
  // 正文的「展开」要量出来才给：服务端渲染量不了，所以没有
  assert.doesNotMatch(card, />展开<|>收起</);
  // 点不开的来源（调用号）：不出「打开来源」
  assert.doesNotMatch(html(RelayCard, { ...props, item: { ...items[0], from: { ...items[0].from, sessionId: 'call_0a1b2c3d', open: false } } }), /打开来源/);
  // 本页自己的会话发来的：页面没给打开函数就不出
  const own = { ...items[0], from: { ...items[0].from, agent: 'codex' } };
  assert.doesNotMatch(html(RelayCard, { ...props, item: own }), /打开来源/);
  assert.match(html(RelayCard, { ...props, item: own, onopen: () => {} }), /打开来源/);
  // 官方 Desktop / 终端里的会话发来的：来源写明是哪一种，没有「打开来源」
  const peer = relayItems('<cross-session-message from="x" from-name="vault-notes" from-session="local_1" source="desktop">\n帮我看一下\n</cross-session-message>', { host: 'claude' }).items[0];
  const pc = html(RelayCard, { item: peer, agent: 'claude', sessionId: PLANNER, source: src, onopen: () => {} });
  assert.equal(squash(/<div class="hd[\s\S]*?<\/div>/.exec(pc)[0]), '转来ClaudeDesktop会话vault-notes');
  assert.doesNotMatch(pc, /打开来源|详情/);
  // 所在分页给了 Markdown 渲染函数：正文走它；没给按纯文本
  const md = html(RelayCard, { ...props, md: (s) => `<p><strong>${s.length}</strong></p>` });
  assert.match(md, new RegExp(`<div class="tx[^"]*\\bmd\\b[^"]*"><p><strong>${BRIEF.codex.text.length}</strong></p></div>`));
  assert.doesNotMatch(card, /class="tx[^"]*\bmd\b/);
  // 纯文本的正文收起着时不留空行（两行的预览里空行占掉一行就只剩一个标题）；交给 Markdown 渲染函数的是原文
  const spaced = { ...items[0], text: '## 要做的事\n\n1. 核对返回形状\n  \n\n2. 运行单测' };
  assert.match(html(RelayCard, { ...props, item: spaced }), /<div class="tx[^"]*\bclamp\b[^"]*">## 要做的事\n1\. 核对返回形状\n2\. 运行单测<\/div>/);
  assert.match(html(RelayCard, { ...props, item: spaced, md: (s) => `<pre>${s}</pre>` }), /<pre>## 要做的事\n\n1\. 核对返回形状\n {2}\n\n2\. 运行单测<\/pre>/);
});

test('回报卡：谁、这一轮的结局、结果的开头；用户直接聊的那一轮标「用户发起」；一张卡里几条用细线分开', async (t) => {
  const scene = pageScene('done');
  const { src, h } = await boot(t, scene);
  const one = relayItems(scene.feeds.claude.find((f) => f.k === 'relay').text, { host: 'claude' }).items[0];
  const props = { agent: 'claude', sessionId: PLANNER, source: src };
  const card = html(RelayCard, { ...props, item: one });
  assert.match(card, /^<div class="rc co-page[^"]*" data-k="back">/);
  assert.equal(squash(/<div class="hd[\s\S]*?<\/div>/.exec(card)[0]), '回报dimensio补全界面文案词条已完成打开');
  assert.match(card, new RegExp(`<div class="tx[^"]*\\bclamp\\b[^"]*">${BRIEF.dimensio.result}</div>`));
  // 三条并在一条消息里：三个卡头
  const three = relayItems(reportText(['dimensio', 'agy', 'codex']), { host: 'claude' }).items[0];
  const tc = html(RelayCard, { ...props, item: three });
  assert.deepEqual((tc.match(/<div class="hd/g) || []).length, 3);
  assert.deepEqual([...tc.matchAll(/class="nm[^"]*">([^<]*)</g)].map((m) => m[1]), ['dimensio', 'Antigravity', 'Codex']);
  // 失败、已停止、用户发起
  const notes = [{ ...three.notes[0], status: 'failed' }, { ...three.notes[1], status: 'stopped' }, { ...three.notes[2], user: true }];
  const mixed = html(RelayCard, { ...props, item: { k: 'back', receipt: false, notes } });
  assert.deepEqual([...mixed.matchAll(/class="st[^"]*"(?: data-st="(\w+)")?>([^<]*)</g)].map((m) => [m[1] || '', m[2]]),
    [['failed', '失败'], ['stopped', '已停止'], ['done', '已完成'], ['', '用户发起']]);
  // 没开成的别家会话（来源是调用号）：不出「打开」
  assert.doesNotMatch(html(RelayCard, { ...props, item: { k: 'back', receipt: false, notes: [{ ...three.notes[0], sessionId: 'call_0a1b2c3d', open: false }] } }), />打开</);
  // 没有正文的回报：只有卡头
  assert.doesNotMatch(html(RelayCard, { ...props, item: { k: 'back', receipt: true, notes: [{ ...three.notes[0], text: '' }] } }), /class="bd/);
  assert.equal(html(RelayCard, { ...props, item: { k: 'back', receipt: false, notes: [] } }), '');
});

test('成员这一侧的「已回报」：台账里这一轮已经交回去了才出一行，写明交给了谁', async (t) => {
  const scene = pageScene('need');
  const { src } = await boot(t, scene);
  const host = { agent: 'dimensio', sessionId: memberSid('dimensio') };
  const inItem = relayItems(scene.feeds.dimensio[0].text, { host: 'dimensio' }).items[0];
  const turns = [{ from: inItem.from, call: inItem.call }];
  const [done] = reportsForTurns(turns, src.callsOf(host.agent, host.sessionId));
  const line = html(RelayCard, { item: sentItem(done), ...host, source: src });
  assert.match(line, /^<p class="rs co-page[^"]*">/);
  assert.equal(squash(line), `已回报Claude${GOAL}`);
  assert.match(line, /class="mk[^"]*\bbare\b[^"]*" data-agent="claude"/);
  // 还没交回去的那一家：没有这一行
  const cx = relayItems(scene.feeds.codex[0].text, { host: 'codex' }).items[0];
  const [pending] = reportsForTurns([{ from: cx.from, call: cx.call }], src.callsOf('codex', memberSid('codex')));
  assert.deepEqual([pending, html(RelayCard, { item: sentItem(pending), agent: 'codex', sessionId: memberSid('codex'), source: src })], [null, '']);
});

test('往来卡只认信封：数据层没连上、协作空间之外照样画；空间之外没有背景就不出「详情」', async (t) => {
  const scene = pageScene('need');
  const { h } = await boot(t, scene, { connect: false });
  const src = sourceOf(h, { callsOf: () => [] });
  const item = relayItems(briefText('agy'), { host: 'agy' }).items[0];
  const card = html(RelayCard, { item, agent: 'agy', sessionId: memberSid('agy'), source: src });
  assert.equal(squash(/<div class="hd[\s\S]*?<\/div>/.exec(card)[0]), `转来Claude${GOAL}打开来源`);
  assert.match(card, />详情</, '有组头与背景：详情在（目标与规划者用组头里读到的）');
  // 协作空间之外、两端都是 Claude 的派活：没有组头、没有背景
  const plain = relayItems('<session-message from="c-1" name="p" title="修登录页" relation="parent" kind="brief" nonce="a1b2c3d4e5f6">\n【任务】\n把登录按钮改成蓝色\n</session-message>', { host: 'claude' }).items[0];
  const pc = html(RelayCard, { item: plain, agent: 'claude', sessionId: sid('zz'), source: src, onopen: () => {} });
  assert.deepEqual([squash(/<div class="hd[\s\S]*?<\/div>/.exec(pc)[0]), />详情</.test(pc), /class="ft/.test(pc)], ['转来Claude修登录页打开来源', false, false]);
  assert.match(pc, /<div class="tx[^"]*">把登录按钮改成蓝色<\/div>/);
});

test('点了去哪（route.js）：本页这一家的交给页面，别家的由数据来源跳过去；没给打开函数、认不出是哪一家都点不开', () => {
  const opened = [], mine = [];
  const source = { open: (o) => opened.push(o), opening: { agent: 'agy', sessionId: 'a-1' } };
  const onopen = (id, info) => mine.push([id, info.agent, info.el]);
  const ctx = { agent: 'claude', source, onopen };
  assert.equal(openTarget({ agent: 'claude', sessionId: 'c-1' }, ctx, 'EL'), true);
  assert.equal(openTarget({ agent: 'codex', sessionId: 'cx-1' }, ctx), true);
  assert.equal(openTarget({ agent: 'agy', sessionId: '' }, ctx), true, '别家刚开、还没拿到 id 的会话：只进那一页');
  assert.deepEqual([mine, opened], [[['c-1', 'claude', 'EL']], [{ agent: 'codex', sessionId: 'cx-1' }, { agent: 'agy', sessionId: '' }]]);
  // 点不开的
  assert.equal(openTarget({ agent: 'claude', sessionId: '' }, ctx), false, '本页的没有 id：没有东西可开');
  assert.equal(openTarget({ agent: 'claude', sessionId: 'c-1' }, { agent: 'claude', source, onopen: null }), false, '页面没给打开函数');
  assert.equal(openTarget({ agent: '', sessionId: 'x' }, ctx), false, '规划者空缺的那一行没有 agent');
  assert.equal(openTarget(null, ctx), false);
  assert.deepEqual([mine.length, opened.length], [1, 2]);
  assert.deepEqual([canOpenTarget({ agent: 'codex', sessionId: 'x' }, { agent: 'claude', source }), canOpenTarget({ agent: 'claude', sessionId: 'x' }, { agent: 'claude', source }),
    canOpenTarget({ agent: 'claude', sessionId: 'x' }, { agent: 'claude', source, own: true }), canOpenTarget({ agent: 'codex', sessionId: 'x' }, { agent: 'claude', source: null })], [true, false, true, false]);
  // 正在打开的那一条（别家的数据层分块还在取）
  assert.deepEqual([isOpening({ agent: 'agy', sessionId: 'a-1' }, source), isOpening({ agent: 'agy', sessionId: 'a-2' }, source), isOpening({ agent: 'agy', sessionId: 'a-1' }, { opening: null })], [true, false, false]);
});

test('芯片的卡摆在哪（place.js）：底边在芯片上沿之上 8px、左边对着芯片、不出那一层的内边距，原点对着芯片；芯片被按着时按没缩小的盒子算', () => {
  const layer = { left: 100, right: 900, bottom: 700, borderL: 0, borderR: 0, borderB: 0, padL: 16, padR: 16 };
  const chip = { left: 300, top: 650, width: 70 };
  assert.deepEqual(placePop(layer, chip), { left: 200, bottom: 58, width: 336, ox: 35, maxH: 440 });
  // 芯片靠右：卡往左让，不出那一层的内边距；生长的原点仍对着芯片的中线
  assert.deepEqual(placePop(layer, { left: 800, top: 650, width: 70 }), { left: 448, bottom: 58, width: 336, ox: 287, maxH: 440 });
  // 原点离卡的两边至少 14：芯片的中线落在卡外也不贴边
  assert.equal(placePop(layer, { left: 870, top: 650, width: 70 }).ox, 322);
  assert.equal(placePop(layer, { left: 100, top: 650, width: 10 }).ox, 14);
  // 那一层带边框：定位的原点是边框以内
  assert.deepEqual(placePop({ ...layer, borderL: 1, borderR: 1, borderB: 1 }, chip), { left: 199, bottom: 57, width: 336, ox: 35, maxH: 440 });
  // 手机宽度：芯片在那一排的右边，卡往左让到不出内边距；那一层比卡还窄时卡收到它的内宽、左边贴着内边距
  const phone = { left: 0, right: 393, bottom: 780, borderL: 0, borderR: 0, borderB: 0, padL: 18, padR: 18 };
  assert.deepEqual(placePop(phone, { left: 250, top: 690, width: 76 }), { left: 39, bottom: 98, width: 336, ox: 249, maxH: 440 });
  assert.deepEqual(placePop({ ...phone, right: 340 }, { left: 250, top: 690, width: 76 }), { left: 18, bottom: 98, width: 304, ox: 270, maxH: 440 });
  // 上面放不下：限高（卡里面自己滚），再矮也留 140
  assert.deepEqual([placePop(layer, { left: 300, top: 320, width: 70 }).maxH, placePop(layer, { left: 300, top: 90, width: 70 }).maxH], [300, 140]);
  // 芯片被按着（:active 的 scale(.94)，原点在中心）：量到的矩形小一圈，按版面尺寸还原
  const round = (b) => ({ left: +b.left.toFixed(3), top: +b.top.toFixed(3), width: b.width });
  assert.deepEqual(round(anchorBox({ left: 302.1, top: 650.96, width: 65.8, height: 30.08 }, 70, 32)), { left: 300, top: 650, width: 70 });
  assert.equal(placePop(layer, anchorBox({ left: 302.1, top: 650.96, width: 65.8, height: 30.08 }, 70, 32)).bottom.toFixed(3), '58.000');
  // 没带变换：量到的矩形原样用（版面尺寸是取整过的，差不到 1px 不算）；量不到版面尺寸也原样用
  assert.deepEqual(anchorBox({ left: 300.25, top: 650.5, width: 69.6, height: 31.5 }, 70, 32), { left: 300.25, top: 650.5, width: 69.6 });
  assert.deepEqual(anchorBox({ left: 300, top: 650, width: 70, height: 32 }, 0, 0), { left: 300, top: 650, width: 70 });
});

test('不演动效时（系统减少动态效果，或用户关了转场）：行与往来卡上挂 still；演不演只问 calm()，过渡的时长都经 d()', async (t) => {
  const scene = pageScene('need');
  const { src } = await boot(t, scene);
  const card = () => html(RelayCard, { item: outItem(scene.feeds.claude.find((f) => f.k === 'out').rows), agent: 'claude', sessionId: PLANNER, source: src });
  assert.equal(cls(card()).has('still'), false);
  calmCtl.calm = true;
  try {
    assert.equal(cls(card()).has('still'), true);
    assert.equal(rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], source: src })).every((r) => r.cls.has('still')), true);
  } finally { calmCtl.calm = false; }
  const read = (f) => readFileSync(join(HERE, f), 'utf8');
  for (const f of ['GroupBlock.svelte', 'RelayCard.svelte', 'CollabPop.svelte']) {
    const s = read(f);
    assert.match(s, /import \{ calm \} from '\.\.\/calm\.js';/, `${f} 引了 calm`);
    assert.doesNotMatch(s, /\breduced\s*\(|lib\/motion\.js/, `${f} 不直接看系统的减少动态效果`);
  }
  for (const f of ['GroupBlock.svelte', 'RelayCard.svelte']) {
    // Svelte 的过渡（transition: / in: / out: / animate:）；珠子那一段是 WAAPI，前面已经问过 calm() 了
    const durs = [...read(f).matchAll(/(?:transition|in|out|animate):\w+=\{\{\s*duration:\s*([^,}\s]+)/g)].map((x) => x[1]);
    assert.ok(durs.length >= 2 && durs.every((x) => x.startsWith('d(')), `${f} 的过渡时长：${durs.join(' ')}`);
  }
  assert.match(read('GroupBlock.svelte'), /fx\.to !== G\.planner \|\| calm\(\)\) return;/, '回报的珠子：不演动效时不放');
  assert.match(read('CollabPop.svelte'), /duration: calm\(\) \? 1 : grown \? 170 : 260/);
});

test('共用组件的纪律（读源码）：图形只有一套路径、核心包里不混进扩展的源码、令牌只定义在组件的根上、数据来源只经 wiring', () => {
  const read = (f) => readFileSync(join(COLLAB, f), 'utf8');
  // 七种活动图形：Glyph 与行的第二行画的是同一组路径
  const glyphOf = (src, k) => { const m = new RegExp(`k === '${k}'\\}(.*?)\\r?\\n`).exec(src); return m ? m[1].trim() : null; };
  const row = read('Row.svelte'), glyph = read('inpage/Glyph.svelte');
  for (const k of ['shell', 'edit', 'read', 'search', 'view', 'plan', 'wait']) {
    assert.ok(glyphOf(row, k), `Row 里有 ${k}`);
    assert.equal(glyphOf(glyph, k), glyphOf(row, k), `${k} 的路径两处一致`);
  }
  const drawn = html(Glyph, { k: 'out', size: 12 });
  assert.match(drawn, /^<svg class="gy[^"]*" viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">/);
  assert.equal(/<path|<circle/.test(html(Glyph, { k: 'nope' })), false, '认不出的画成空的');
  // 核心包里不能混进扩展的源码：共用组件（含 Row / Mark）不引 Antigravity、Codex 的数据层与 AgentTile
  const files = ['Row.svelte', 'Mark.svelte', ...readdirSync(HERE).filter((f) => /\.(svelte|js)$/.test(f) && !/\.test\.js$/.test(f)).map((f) => 'inpage/' + f)];
  for (const f of files) {
    // 只看 import 语句（注释里提到别的文件不算）
    const imports = [...read(f).matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]).join('\n');
    assert.doesNotMatch(imports, /lib\/agy\/|lib\/codex\/|AgentTile|components\/(agy|codex|claude)\//, `${f} 没有引扩展 / 某一页自己的东西`);
    // 数据层、转场、导航只在 wiring.js 一处引；组件自己不直接引
    if (f !== 'inpage/wiring.js') assert.doesNotMatch(imports, /pages\.svelte\.js|calls\.svelte\.js|hub\.svelte\.js|collab\/open\.js|lib\/nav\.js/, `${f} 不直接引数据层`);
  }
  const wiring = read('inpage/wiring.js');
  for (const k of ['on', 'now', 'view', 'use', 'groupOf', 'sharedWith', 'statsOf', 'chipOf', 'toggleGroup', 'onFx', 'useCalls', 'callsOf', 'open', 'opening', 'backLayer']) {
    assert.match(wiring, new RegExp(`^\\s+(get )?${k}\\b`, 'm'), `数据来源有 ${k}`);
  }
  // 令牌：只挂在共用组件的根（.co-page）上，不挂 :root / html / body——主页通览的 Row / Mark 靠祖先没定义这些变量才逐字不变
  const css = read('inpage/pageTokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual([...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()), ['.co-page', '.co-page.dark']);
  assert.doesNotMatch(css, /--co-(fg|fg2|fg3|line|hover|sel|card|pop|mono)\s*:/, '各页给的 --co-* 这里不定义');
  for (const v of ['--c-run', '--c-seen', '--c-in', '--plate', '--co-trunk', '--c-need', '--c-done', '--c-err', '--mk-sw']) assert.match(css, new RegExp(`${v}\\s*:`));
  // 每个共用组件的根上自己带 .co-page（各页不用另包一层）
  for (const f of ['SideGroups', 'GroupBlock', 'SpaceBadge', 'CollabChip', 'CollabPop', 'RelayCard']) assert.match(read(`inpage/${f}.svelte`), /class="[a-z]+ co-page(?: co-[a-z]+)?" class:dark/, f);
  // 芯片的卡另带固定类名 .co-pop：页面按「卡开着」写规则时认它（不认 role 之类的属性）
  assert.match(read('inpage/CollabPop.svelte'), /class="pop co-page co-pop" class:dark/);
  // 长按 / 右键交给页面的那一下：块里的行与派出卡的行是同一个形状（会话是谁、是不是本页这一家的、眼下的状态与标题；位置在第二个参数里）
  assert.match(read('inpage/GroupBlock.svelte'), /onmenu\(\{ agent: s\.agent, sessionId: s\.sessionId, mine: true, st: s\.st, title: s\.title \}, i\)/);
  assert.match(read('inpage/RelayCard.svelte'), /onmenu\(\{ agent: s\.agent, sessionId: s\.sessionId, mine: s\.agent === agent, st: s\.st, title: s\.title \}, i\)/);
  // 往来卡卡头的来源：名称不参与收缩（地方不够先收标题），自己放不下时才出省略号
  assert.match(read('inpage/RelayCard.svelte'), /\.nm \{ flex: none; max-width: calc\(100% - 21px\);/);
  // 主页通览的两个样式表口子：Row / Mark 里的颜色都带着回落到主页自己的令牌
  assert.doesNotMatch(row.replace(/var\(--co-[\w-]+,\s*[^)]+\)/g, ''), /var\(--co-(fg|fg2|fg3|hover|sel|mono)\)/, 'Row 里没有不带回落的 --co-*');
  assert.match(read('Mark.svelte'), /stroke-width: var\(--mk-sw, 1\.7\)/);
});

test('组员状态：在等的任务、请规划者决定、未回应的答复、断网、停滞各有说法', async (t) => {
  const { src } = await boot(t, pageSceneWork());
  const rows = rowsOf(html(SideGroups, { agent: 'claude', gids: [GID], source: src, onopen: () => {} }));
  const by = Object.fromEntries(rows.map((r) => [r.title, r]));
  const see = (n) => [by[n].st, by[n].tag, by[n].obj, by[n].meta];
  assert.deepEqual(see('主循环与碰撞的回归测试'), ['bg', '', 'node scripts/regress.mjs --suite collision --seeds 200', '4 分钟']);
  assert.match(html(SideGroups, { agent: 'claude', gids: [GID], source: src }), /class="tail[^>]*>等 4 项</);
  assert.deepEqual(see('面粉颗粒的渲染方案'), ['seen', '待规划者确认', '两种方案都可行：A 快一倍，B 边缘更细。请选定一种。', '✓'], '✓ = 右侧是图形');
  assert.deepEqual(see('显卡队列的占用排查').slice(0, 3), ['bg', '', '后台长时间无进展']);
  assert.deepEqual(see('材质库整理').slice(0, 3), ['bg', '', '等待网络恢复']);
  assert.deepEqual([by['湿润表面的高光调整'].label, by['补全界面文案词条'].label].map((x) => /待规划者处理/.test(x)), [true, false]);
  assert.match(by['面粉颗粒的渲染方案'].label, /答复待规划者确认/);
});

test('暂停着的组：头行写已暂停、环不动，行尾有「继续」；芯片与它的卡同样；规划者还在跑时两样都写', async (t) => {
  const { src } = await boot(t, pageScenePaused());
  let ran = 0;
  const on = { ...Object.getOwnPropertyDescriptors(src) };
  const S = Object.create({}, { ...on, ctlOf: { value: (G) => (G.paused ? { act: 'resume', busy: false, run: () => ran++ } : null) } });
  const h1 = html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: S, onopen: () => {} });
  const rows = rowsOf(h1);
  assert.deepEqual(rows.map((r) => r.st), ['paused', 'err', 'paused', 'paused', 'seen']);
  assert.equal(rows[0].obj, '已暂停');
  assert.equal((h1.match(/aria-label="继续全组"/g) || []).length, 1);
  assert.doesNotMatch(html(SideGroups, { agent: 'claude', gids: [GID], selected: PLANNER, source: src, onopen: () => {} }), /继续全组/, '数据来源没给整组操作：不出');
  const pop = html(CollabPop, { agent: 'claude', sessionId: PLANNER, space: SPACE, source: S });
  assert.equal((pop.match(/继续全组/g) || []).length, 1, '卡头一枚，块的头行不重复');
  assert.match(html(CollabChip, { agent: 'claude', sessionId: PLANNER, space: SPACE, source: S }), /已暂停，已回报 1 项，共 4 项/);
  const busy = await boot2(t, pageScenePaused('busy'));
  assert.match(text(html(SideGroups, { agent: 'claude', gids: [GID], source: busy, onopen: () => {} })), /已暂停 ?·/);
});
