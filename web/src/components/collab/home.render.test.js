// node --test web/src/components/collab/home.render.test.js
// 主页通览的模板真编真渲染一遍（Svelte 的服务端渲染，不起浏览器）：把回放台的夹具（web/scripts/collab-qa）经真的视图模型
//（lib/collab/viewCore.js）与真的协作 store 喂给 Overview / SpaceStack / GoalBlock / GroupDetail / Row / Mark，看出来的节点对不对——
// 一个项目组一块、同一个工作空间的几块叠成一叠、最急的在最前、块上写什么；详情卡里列谁；行什么时候收成单行；不演动效时挂没挂 still。
// 组件用的是原件；换成桩的：词条（原样返回中文）、长按手势（服务端不跑）、「演不演动效」（calm.js，测试里拨）、玻璃引擎（服务端不画）。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { deriveView, segsOf } from '../../lib/collab/viewCore.js';
import { SCENES } from '../../../scripts/collab-qa/fixtures.mjs';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { T0 } from '../../../scripts/collab-qa/make.mjs';
import { pageScenePaused } from '../../../scripts/collab-qa/pages.mjs';
import { homeStacks, groupHead, treeItems, groupRank } from './shape.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const real = (rel) => pathToFileURL(join(HERE, rel)).href;

// —— 把组件编成服务端产物，放进一个临时目录；它们的依赖：纯函数的用原件，其余换桩 ——
const dir = mkdtempSync(join(tmpdir(), 'collab-home-ssr-'));
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
mkdirSync(join(dir, 'stubs'));
writeFileSync(join(dir, 'stubs', 'i18n.js'), `const fill = (s, p) => String(s).replace(/\\{(\\w+)\\}/g, (m, k) => (p && p[k] != null ? String(p[k]) : m));
export const t = (s, p) => fill(s, p);
export const tc = (ctx, s, p) => fill(s, p);`);
writeFileSync(join(dir, 'stubs', 'long-press.js'), 'export const longPress = () => ({});');
writeFileSync(join(dir, 'stubs', 'fade-overflow.js'), 'export const fadeOverflow = () => ({});');
writeFileSync(join(dir, 'stubs', 'calm.js'), 'export const ctl = { calm: false };\nexport const calm = () => ctl.calm;');
writeFileSync(join(dir, 'stubs', 'format.js'), "export const relTime = () => '刚刚';");
writeFileSync(join(dir, 'stubs', 'engine.js'), `export const glassState = { on: false, native: false };
export const NATIVE_BG = { kind: 'native' }; export const nativeShown = () => {}; export const setBackground = () => {};
export const stage = { fan: 0, covered: false };
export const glass = () => ({}); export const backdrop = () => ({});
export const drive = () => {}; export const glassFlush = () => {}; export const wake = () => {}; export const fanUnder = () => null; export const jellyHandoff = () => {};`);
const stub = (f) => pathToFileURL(join(dir, 'stubs', f)).href;
// 动效参数用原件（它只多引了 calm.js 与弹簧）
writeFileSync(join(dir, 'stubs', 'motion.js'), readFileSync(join(HERE, 'glass', 'motion.js'), 'utf8')
  .replace("'./spring.js'", `'${real('glass/spring.js')}'`).replace("'../calm.js'", `'${stub('calm.js')}'`));
const out = (name) => pathToFileURL(join(dir, name + '.js')).href;
const MAP = {
  './Row.svelte': out('Row.svelte'), './Mark.svelte': out('Mark.svelte'), './SqShadow.svelte': out('SqShadow.svelte'),
  './CtlButton.svelte': out('CtlButton.svelte'), './inpage/Glyph.svelte': out('Glyph.svelte'),
  './GoalBlock.svelte': out('GoalBlock.svelte'), './SpaceStack.svelte': out('SpaceStack.svelte'),
  './shape.js': real('shape.js'),
  './boardCache.js': real('boardCache.js'),
  './calm.js': stub('calm.js'),
  './glass/engine.svelte.js': stub('engine.js'),
  './glass/motion.js': stub('motion.js'),
  './glass/materials.js': real('glass/materials.js'),
  './glass/squircle.js': real('glass/squircle.js'),
  './glass/rim.js': real('glass/rim.js'),
  './glass/frame.js': real('glass/frame.js'),
  '../../lib/collab/viewCore.js': real('../../lib/collab/viewCore.js'),
  '../../lib/collab/agents.js': real('../../lib/collab/agents.js'),
  '../../lib/collab/pagesCore.js': real('../../lib/collab/pagesCore.js'),
  '../../lib/format.js': stub('format.js'),
  '../../lib/longPress.js': stub('long-press.js'),
  '../../lib/fadeOverflow.js': stub('fade-overflow.js'),
  '../../lib/i18n.js': stub('i18n.js'),
};
function build(name, from = name) {
  const src = readFileSync(join(HERE, from), 'utf8');
  const res = compile(src, { filename: name, generate: 'server' });
  assert.deepEqual(res.warnings.map((w) => w.code), [], `${name} 编译没有警告`);
  const code = res.js.code
    .replace(/^import\s+['"][^'"]+\.css['"];?\s*$/gm, '')                                   // 样式表：服务端不要
    .replace(/(from\s+|import\s+)(['"])([^'"]+)\2/g, (m, head, q, spec) => {
      if (MAP[spec]) return `${head}'${MAP[spec]}'`;
      if (spec === 'svelte' || spec.startsWith('svelte/')) return `${head}'${import.meta.resolve(spec)}'`;
      throw new Error(`${name} 引了测试没备的模块：${spec}`);
    });
  writeFileSync(join(dir, name + '.js'), code);
}
for (const name of ['Mark.svelte', 'Row.svelte', 'SqShadow.svelte', 'GoalBlock.svelte', 'SpaceStack.svelte', 'Overview.svelte', 'CtlButton.svelte', 'GroupDetail.svelte']) build(name);
build('Glyph.svelte', 'inpage/Glyph.svelte');
const Overview = (await import(out('Overview.svelte'))).default;
const GroupDetail = (await import(out('GroupDetail.svelte'))).default;
const Row = (await import(out('Row.svelte'))).default;
const calmCtl = (await import(stub('calm.js'))).ctl;

// —— 渲染与读节点 ——
const strip = (html) => html.replace(/<!--.*?-->/g, '');
const cls = (s) => new Set((/class="([^"]*)"/.exec(s) || ['', ''])[1].split(/\s+/).filter((c) => c && !c.startsWith('svelte-')));
const text = (s) => s.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim();
const inner = (s, c) => text((new RegExp(`class="${c}[ "][^>]*>(.*?)</span>`).exec(s) || ['', ''])[1]);
/**
 * 照主页真的交法渲染通览（CollabHome 经 homeStacks 交来一叠叠）→
 * { html, root, stacks: [{ ws, fanned, peeks, head, blocks: [{ sid, g, st, back, title, tag, obj, from, foot, team, more }] }] }
 */
function mount(view, { wide = false, now = T0, fans = {}, hiddenG = '' } = {}) {
  const html = strip(render(Overview, { props: { view, stacks: homeStacks(view), now, wide, fans, hiddenG } }).body);
  const stacks = html.split(/(?=<section\b)/).filter((x) => x.startsWith('<section')).map((sec) => ({
    ws: /data-ws="([^"]*)"/.exec(sec)[1], fanned: cls(sec).has('fanned'),
    peeks: (sec.match(/class="peek [^"]*\bon\b/g) || []).length,
    head: inner(sec, 'sn'),
    blocks: sec.split(/(?=<div class="slot[ "])/).filter((x) => x.startsWith('<div class="slot')).map((b) => ({
      sid: /data-sid="([^"]*)"/.exec(b)[1], g: /data-g="([^"]*)"/.exec(b)[1], st: /data-st="([^"]*)"/.exec(b)[1],
      back: cls(b).has('back'), lift: cls(b).has('lift'), still: /class="row nc[^"]*\bstill\b/.test(b),
      title: inner(b, 'tt'), tag: inner(b, 'tag'), obj: (/class="obj[^"]*"[^>]*>([^<]*)</.exec(b) || ['', ''])[1], from: /class="from[ "]/.test(b),
      foot: inner(b, 'ws'), team: [...b.matchAll(/class="av[^"]*" data-sid="([^"]*)"/g)].map((x) => x[1]), more: inner(b, 'more'),
      label: (/aria-label="([^"]*)"/.exec(b.slice(b.indexOf('<button'))) || ['', ''])[1],
    })),
  }));
  return { html, stacks, root: cls(html) };
}
const overviewOf = (name) => SCENES[name].steps.find((s) => s.overview).overview;
const viewOf = (name) => deriveView({ ...overviewOf(name), now: T0 });
const short = (sid) => sid.replace(/^(\w+):(\w\w)0+-.*$/, '$1:$2');
/** 一行单独渲染（Row 也是四个分页的组块、详情卡里的行）→ { cls, second, toggle, glyph, obj, mono, meta } */
function row(props) {
  const r = strip(render(Row, { props: { now: T0, ...props } }).body);
  return {
    html: r, sid: /data-sid="([^"]*)"/.exec(r)[1], st: /data-st="([^"]*)"/.exec(r)[1], cls: cls(r),
    second: /class="stp[ "]/.test(r), toggle: /class="tg[ "]/.test(r),
    glyph: /class="ag[ "]/.test(r), obj: (/class="obj[^"]*"[^>]*>([^<]*)</.exec(r) || ['', ''])[1], mono: /class="obj[^"]*\bmono\b/.test(r),
    meta: (/class="meta-in[^"]*"[^>]*>(.*?)<\/span>/.exec(r) || ['', ''])[1].replace(/<svg.*?<\/svg>/, '✓'),
  };
}
/** 一个视图里所有工作组的行，照调用树的画法（头行带进度与收起箭头，成员在后）——四个分页的组块就是这么交给 Row 的 */
function treeRows(view) {
  const rows = [];
  for (const sp of view.spaces) for (const gid of sp.groups) {
    const G = view.groups[gid], head = groupHead(view, G);
    rows.push(row({ s: view.sess[G.planner], lead: true, progress: head.progress, segs: segsOf(view, G), open: true, ontoggle: head.toggle ? () => {} : null }));
    for (const it of treeItems(view, G, false)) if (!it.fold) rows.push(row({ s: view.sess[it.sid] }));
  }
  return rows;
}
/** 详情卡 → { html, goal, sub, prog, rows: [{ sid, title, compact }], plan: [文字], more, dec } */
function detail(view, G, props = {}) {
  const html = strip(render(GroupDetail, { props: { view, G, now: T0, wsName: 'bridge build', ...props } }).body);
  const full = html.slice(html.indexOf('class="full'));
  return {
    html, goal: inner(full, 'dgoal'), sub: inner(full, 'dsub'), prog: inner(full, 'pt'),
    rows: full.split(/(?=<div class="row[ "])/).filter((x) => x.startsWith('<div class="row')).map((r) => ({ sid: /data-sid="([^"]*)"/.exec(r)[1], title: inner(r, 'tt'), compact: cls(r).has('compact') })),
    fold: /class="fold[ "]/.test(full),
  };
}

test('一个项目组一块，同一个工作空间的几块叠成一叠：最急的在最前，后面的收在它底下、最多露两层卡边', () => {
  const view = viewOf('gallery');
  const m = mount(view);
  assert.equal(m.stacks.length, 1, '五个目标都在 bridge build：一叠');
  const st = m.stacks[0];
  const want = homeStacks(view)[0].groups;
  assert.deepEqual(st.blocks.map((b) => b.g), want.map((G) => G.id), '块的先后 = shape.js 的 stackGroups');
  assert.deepEqual(st.blocks.map((b) => b.sid), want.map((G) => G.planner), '块上挂的是规划者那一行的键');
  // 一个组有多急 = 组里最急的那一行：规划者在跑、成员在等批准的组和规划者待接任的组一样急（同样急的照视图里的先后）
  const ranks = want.map((G) => groupRank(view, G));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), '最急的在最前');
  assert.deepEqual([ranks[0], st.blocks.map((b) => b.st)], [0, ['run', 'need', 'err', 'bg', 'done']]);
  assert.deepEqual(st.blocks.map((b) => b.back), [false, true, true, true, true], '只有最前那块在文档流里，后面的叠在它底下');
  assert.equal(st.peeks, 2, '后面再多也只露两层卡边');
  assert.equal(st.fanned, false);
  assert.equal(st.head, '', '收起时没有头');
  // 最前那块的块底：工作空间名 · n 个目标
  assert.equal(st.blocks[0].foot, 'bridge build · 5 个目标');
  assert.match(st.blocks[0].label, /^bridge build：5 个目标。首个：.*。展开$/);
  // 外层 .ov 只装一个 .stack，一叠是 section[data-ws]
  assert.match(m.html, /^<div class="ov [^"]*"[^>]*><div class="stack[ "][^>]*><div class="it[ "][^>]*><section\b/);
  assert.equal((m.html.match(/class="stack[ "]/g) || []).length, 1);
});

test('只有一个目标的一叠没有卡边，块底只写工作空间名，点了是看详情', () => {
  const m = mount(viewOf('busy'));
  assert.equal(m.stacks.length, 1);
  const st = m.stacks[0];
  assert.deepEqual([st.blocks.length, st.peeks, st.blocks[0].foot], [1, 0, 'bridge build']);
  assert.match(st.blocks[0].label, /。查看详情$/);
  assert.doesNotMatch(st.blocks[0].label, /个目标/);
});

test('展开的一叠：上方是工作空间名与「收起」，每个目标一块排下来，块底不再写工作空间名', () => {
  const view = viewOf('gallery');
  const ws = homeStacks(view)[0].sp.id;
  const st = mount(view, { fans: { [ws]: true } }).stacks[0];
  assert.deepEqual([st.fanned, st.head, st.peeks], [true, 'bridge build', 0]);
  assert.ok(st.blocks.every((b) => !b.back && b.foot === '' && /。查看详情$/.test(b.label)));
  // 只有一块的一叠给了「展开着」也不展开
  const one = viewOf('busy');
  assert.equal(mount(one, { fans: { [homeStacks(one)[0].sp.id]: true } }).stacks[0].fanned, false);
  // 正变大成详情的那一块让位
  const g = st.blocks[1].g;
  assert.deepEqual(mount(view, { fans: { [ws]: true }, hiddenG: g }).stacks[0].blocks.map((b) => b.lift), [false, true, false, false, false]);
});

test('块上写什么：标题是目标；第二行是组里最要紧的事——成员待处理时写那一条、带它的标志；块底一排成员的小标志', () => {
  const view = viewOf('needs');
  const G = homeStacks(view)[0].groups[0];
  const b = mount(view).stacks[0].blocks[0];
  assert.equal(b.title, view.sess[G.planner].title);
  const hot = G.members.map((id) => view.sess[id]).find((s) => s.st === 'need');
  assert.ok(hot, '夹具里有成员在等批准');
  assert.deepEqual([b.tag, b.from, b.obj], ['待批准', true, hot.need.text]);
  assert.deepEqual(new Set(b.team), new Set(G.members), '成员都在块底那一排（各带 data-sid，动效落在这里）');
  // 成员多：宽的排前 5 个（窄屏 3 个，要量了宽度才知道，这里是服务端渲染），后面写 +n
  const many = viewOf('many');
  const mb = mount(many).stacks[0].blocks[0];
  assert.deepEqual([mb.team.length, mb.more], [5, '+7']);
  // 规划者自己在跑、成员没有要紧的：写规划者自己的，不带标志
  const busy = mount(viewOf('busy')).stacks[0].blocks[0];
  assert.equal(busy.from, false);
});

test('主页只画正在协作的协作空间：冷启动只有上次记下的名字、空着的协作空间、组外的会话、没开协作的工作空间都不画', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
  const scene = SCENES.offline;
  const h = await loadHub({ lastKnown: scene.lastKnown });
  t.after(h.dispose);
  await h.settle();
  // 冷启动：视图里只有上次记下的协作空间名字（没有工作组）——主页上什么都不画
  assert.equal(h.m.collabOn(), false);
  assert.equal(h.view().spaces.length, 1);
  assert.deepEqual(mount(h.view()).stacks, []);
  // 连上、总览回来：协作空间还是空着的，照旧不画
  h.api.ctl.overview = scene.steps.find((s) => s.overview).overview;
  h.emit({ type: 'hello', collabV: 4 });
  await h.settle();
  assert.equal(h.m.collabOn(), true);
  assert.deepEqual(mount(h.view()).stacks, []);
  assert.deepEqual(mount(viewOf('idle')).stacks, []);
  // 老服务端（collabV 不够）：整块不出现
  h.emit({ type: 'hello', collabV: 2 });
  await h.settle();
  assert.deepEqual(h.view().spaces, []);
  // 有工作组在活动：只有那个协作空间的一叠，块只有工作组的——同一个文件夹里的普通会话、没开协作的「Model Ratings」、临时对话都不在
  for (const name of ['busy', 'needs']) {
    const v = viewOf(name);
    assert.ok(v.spaces.length >= 2 && v.spaces.some((sp) => sp.loose.length), `${name}：视图里本来有散会话和别的工作空间`);
    const m = mount(v);
    assert.equal(m.stacks.length, 1, name);
    const sp = v.spaces.find((x) => x.name === 'bridge build');
    assert.deepEqual([m.stacks[0].ws, m.stacks[0].blocks.map((b) => b.g)], [sp.id, sp.groups], name);
    const G = v.groups[sp.groups[0]];
    const ids = new Set([...m.html.matchAll(/data-sid="([^"]*)"/g)].map((x) => x[1]));
    assert.deepEqual(ids, new Set([G.planner, ...G.members]), `${name}：页面上只有规划者与成员`);
  }
});

test('详情卡：头是目标与「工作空间 · 谁规划 · 多久」，分工里先规划者、再按轮到谁排的成员；成员多时已回报的收成一行', () => {
  const view = viewOf('needs');
  const G = homeStacks(view)[0].groups[0], P = view.sess[G.planner];
  const d = detail(view, G);
  assert.equal(d.goal, G.goal);
  assert.match(d.sub, /^bridge build · \S+ 规划( · .+)?$/);
  assert.equal(d.prog, '已回报 ' + groupHead(view, G).progress);
  assert.equal(d.rows[0].sid, P.id);
  assert.match(d.rows[0].title, / · 规划者$/, '规划者那一行写「哪一家 · 规划者」，目标已经在卡头上');
  assert.deepEqual(d.rows.slice(1).map((r) => r.sid), treeItems(view, G, false).map((it) => it.sid));
  assert.equal(view.sess[d.rows[1].sid].st, 'need', '待处理的成员排在最前');
  // 变大途中垫在里面的那一层是块原来的样子（bare）：不挂 data-sid，免得同一条会话在页面上有两处
  assert.equal((d.html.match(new RegExp(`data-sid="${P.id}"`, 'g')) || []).length, 1);
  assert.match(d.html, /class="row nc[^"]*\bbare\b/);
  // 12 名成员：已回报的收成「已回报 n」一行
  const many = viewOf('many'), MG = homeStacks(many)[0].groups[0];
  const md = detail(many, MG);
  assert.equal(md.fold, treeItems(many, MG, false).some((it) => it.fold));
  assert.equal(md.rows.length, 1 + treeItems(many, MG, false).filter((it) => !it.fold).length);
});

test('看过的工作组头行收成单行：没有第二行的节点，标志与右侧照旧；成员行照旧', () => {
  const rows = treeRows(viewOf('seen-head')).map((r) => [short(r.sid), r.st, [...r.cls].filter((c) => c !== 'row').sort().join(' '), r.second ? '两行' : '一行', r.meta, r.toggle ? '▾' : '']);
  assert.deepEqual(rows, [
    ['claude:q1', 'seen', 'lead single', '一行', '✓', '▾'],      // 结果已读的规划者：单行、对勾，成员还在所以有收起箭头
    ['codex:q2', 'seen', 'compact', '一行', '✓', ''],
    ['agy:q3', 'idle', 'compact', '一行', '', ''],
    ['codex:q4', 'idle', 'lead single', '一行', '0/1', '▾'],     // 没有动静的规划者：单行，右侧是「已回报 / 派出」
    ['dimensio:q5', 'idle', 'compact', '一行', '', ''],
  ]);
  // 头行的单行不是成员那种小一号的：标志仍按 28 画
  assert.match(treeRows(viewOf('seen-head'))[0].html, /--S:\s*28px/);
});

test('头行有内容时照旧两行：在跑、等回报、已完成未读、失败、待接任都留着第二行', () => {
  const all = treeRows(viewOf('gallery'));
  const heads = all.filter((r) => r.cls.has('lead'));
  assert.deepEqual(heads.map((r) => [r.st, r.cls.has('single'), r.second]), [
    ['run', false, true], ['done', false, true], ['err', false, true], ['bg', false, true], ['need', false, true],
  ]);
  // 在跑的行哪怕这会儿没有活动也留着第二行（刚开、还没拿到会话 id 的那一条）：行高不跟着活动一秒一变
  const view = viewOf('gallery');
  const fresh = row({ s: Object.values(view.sess).find((s) => /:new:/.test(s.id)) });
  assert.deepEqual([fresh.st, fresh.second, fresh.cls.has('compact') || fresh.cls.has('single')], ['run', true, false]);
});

test('第二行有图形、没有对象时写活动的名称（规划者写看板、Codex「更新计划」显示「规划」）；有对象时照旧只写对象', () => {
  const view = viewOf('act-names');
  const rows = [...treeRows(view), ...view.spaces.flatMap((sp) => sp.loose).map((sid) => row({ s: view.sess[sid] }))];
  assert.deepEqual(rows.map((r) => [short(r.sid), r.glyph, r.obj, r.mono]), [
    ['claude:t1', true, '规划', false],        // 规划者写看板：{ k: 'plan', t: '' }
    ['codex:t2', true, '规划', false],         // Codex「更新计划」
    ['codex:t3', true, '编辑', false],
    ['codex:t4', true, '查看媒体', false],
    ['agy:t5', true, '运行命令', false],
    ['agy:t6', true, '读取', false],
    ['agy:t7', true, '检索', false],
    ['dimensio:t8', true, '等待', false],
    ['claude:t9', true, 'Row.svelte', true],   // 有对象：只写对象，文件名用等宽
  ]);
});

test('成员都已不在：头行不出收起箭头，也不出「0/2」；有成员行的组照旧', () => {
  const rows = treeRows(viewOf('empty-group'));
  assert.deepEqual(rows.map((r) => [short(r.sid), r.st, r.toggle, r.meta, r.cls.has('single')]), [
    ['claude:r1', 'run', false, '3 分钟', false],      // 派出过两个、会话都删了：右侧回到时长
    ['codex:r4', 'seen', false, '✓', true],            // 已读、成员也都不在：单行、对勾、没有箭头
  ]);
  assert.ok(rows.every((r) => !/0\/2|0\/1/.test(r.html)));
  const g = treeRows(viewOf('gallery'));
  assert.deepEqual(g.filter((r) => r.cls.has('lead')).map((r) => [r.toggle, r.meta]), [[true, '2/10'], [true, '1/1'], [false, '5 分钟'], [true, '1/2'], [true, '0/1']]);
});

test('不演动效时（系统减少动态效果，或用户关了转场）：块与行上挂 still', () => {
  const blocks = () => mount(viewOf('needs')).stacks[0].blocks.map((b) => b.still);
  const rows = () => treeRows(viewOf('needs')).map((r) => r.cls.has('still'));
  assert.ok(blocks().every((x) => x === false) && rows().every((x) => x === false));
  calmCtl.calm = true;
  try { assert.ok(blocks().length > 0 && blocks().every((x) => x === true) && rows().every((x) => x === true)); } finally { calmCtl.calm = false; }
});

test('演不演动效都只问 calm()；过渡的时长都经 d()；玻璃上的位移留在主线程', () => {
  const read = (f) => readFileSync(join(HERE, f), 'utf8');
  for (const f of ['Overview.svelte', 'SpaceStack.svelte', 'GoalBlock.svelte', 'GroupDetail.svelte', 'FanBackdrop.svelte', 'Row.svelte', 'FxLayer.svelte']) {
    const src = read(f);
    assert.match(src, /import \{ calm \} from '\.\/calm\.js';/, `${f} 引了 calm`);
    assert.doesNotMatch(src, /\breduced\s*\(/, `${f} 不再直接调 reduced()`);
    assert.doesNotMatch(src, /from '\.\.\/\.\.\/lib\/motion\.js'/, `${f} 不再引 lib/motion.js`);
  }
  assert.match(read('calm.js'), /calmOf\(reduced\(\), prefs\)/);
  // 弹簧在不演时换成几帧就到的那一档
  assert.match(read('glass/motion.js'), /export const growSpring = \(\) => \(calm\(\) \? QUICK/);
  // Svelte 过渡的时长都经 d()（给 0 = 没有位移要演，不算）
  for (const f of ['Overview.svelte', 'SpaceStack.svelte', 'GoalBlock.svelte', 'Row.svelte']) {
    const durs = [...read(f).matchAll(/[{,]\s*duration:\s*([^,}\s]+)/g)].map((x) => x[1]).filter((x) => !/^Math\.abs/.test(x));
    assert.ok(durs.length >= 2 && durs.every((x) => x.startsWith('d(')), `${f} 的过渡时长：${durs.join(' ')}`);
  }
  // 带着玻璃一起动的 Svelte 过渡（一叠进场 / 离场 / 换位、块进场 / 离场、展开后的头）都带 outline-offset：整段留在主线程上，
  // 块和玻璃里透出的背景才在同一帧（glass/engine.svelte.js 的规矩 ②）
  for (const [f, n] of [['Overview.svelte', 3], ['SpaceStack.svelte', 3]]) {
    const moves = [...read(f).matchAll(/css: \([^)]*\) => `([^`]*)`/g)].map((x) => x[1]).filter((x) => /translate|transform/.test(x));
    assert.ok(moves.length >= n && moves.every((x) => /outline-offset: 0px;/.test(x)), `${f}：${moves.length} 段位移`);
  }
  // 详情卡与一叠的换位：脚本逐帧推，推完当场刷 DOM、画玻璃
  const gd = read('GroupDetail.svelte');
  assert.match(gd, /place\(\);\s*if \(spring && spring\.onStep\(v, vel\) === false\) spring = null;\s*(\/\/[^\n]*\n\s*)*flushSync\(\);\s*glassFlush\(\);/);
  // 12-11 维护者录屏「展开中间顿一下、边上闪毛边」：缩放脉冲折进几何，外壳与投影都不挂 transform（一挂顶边就闪出一道直的高光）；
  // 正文与块原来那层按平滑圆角路径裁（不从圆角外面露出来）；内容中途变了当场换终点，不等开稳
  //（12-13 起按下去缩着的那一点、标题的字号变化用到 scale，都在卡里面的层上；外壳本身仍然不挂 transform）
  assert.doesNotMatch(gd, /<div class="shell"[^>]*style:transform/s);
  // 12-11 Z Fold 录屏「展开掉帧、正文一闪一闪」：变形途中每层都改尺寸 / 裁切路径，每帧整块重新光栅化。
  // 平滑圆角只在外壳上裁一层（玻璃画布、墨层画布、正文、块原来那层都不各自裁）；正文高度在变形途中钉住；投影是画布
  assert.match(gd, /style:--dt-clip=\{clipD\}/);
  assert.doesNotMatch(gd, /style:clip-path=/);
  assert.match(gd, /class="full"[^>]*style:height=\{\(settled \|\| !endH \? box\.h : endH\) \+ 'px'\}/);
  // 玻璃、墨层、边光、投影是垫在外壳后面的一张画布一步画完的（glass/jelly）：画布比卡大一圈，不能放在会裁切的外壳里
  assert.match(gd, /<i class="plate" bind:this=\{plateEl\}[^]*?use:glass=\{\{ radius: \(\) => box\.r, under, morph: true/);
  assert.ok(gd.indexOf('class="plate"') < gd.indexOf('class="shell"'), '玻璃在外壳前面（垫在底下）');
  assert.match(gd, /\.shell\.glassed > \.tint, \.shell\.glassed > \.ink \{ display: none; \}/);
  assert.match(read('tokens.css'), /@property --dt-clip \{ syntax: "\*"; inherits: false; \}/);
  // 玻璃和盖在上面的墨、亮只在一处画（维护者 12-11「白色细弧锯齿感很严重」：两层各裁各的，圆角上漏出一圈锯齿状的高光）：
  // 果冻玻璃一张画布画完形状、墨层、边光、投影，样式里一层都不再叠，块也不裁它（画布比块大一圈）
  const eng = read('glass/engine.svelte.js'), gb = read('GoalBlock.svelte'), ss = read('SpaceStack.svelte');
  assert.match(eng, /if \(it\.jel\) it\.node\.dataset\.jelly = '1';/);
  assert.match(gb, /:global\(\.nc > \.hit\[data-jelly\]::before\), :global\(\.nc > \.hit\[data-jelly\]::after\) \{ display: none !important; \}/);
  for (const [f, src] of [['GoalBlock', gb], ['SpaceStack', ss], ['GroupDetail', gd]]) assert.doesNotMatch(src, /--sq-clip/, `${f} 不裁玻璃`);
  assert.match(gd, /function retarget\(\) \{\s*if \(closing \|\| gone/);
  assert.match(gd, /new ResizeObserver\(\(\) => retarget\(\)\)/);
  assert.match(read('SpaceStack.svelte'), /glassFlush\(\);\s*if \(p < 1\) run\.stop = nextFrame\(frame\);/);
  // 飞滴、珠子、敲一下：play() 开头就问；表单盖着时藏不藏新行的标志、放开后演不演也问
  assert.equal((read('FxLayer.svelte').match(/\bcalm\(\)/g) || []).length, 3);
});

test('主页壳：交给通览的是 homeStacks；没连上时不接空间的菜单、不开新建目标表单；数据来源带着「连上没有」与看板', () => {
  const read = (f) => readFileSync(join(HERE, f), 'utf8');
  const home = read('CollabHome.svelte');
  assert.match(home, /const stacks = \$derived\(homeStacks\(view\)\);/);
  assert.match(home, /function onSpaceMenu\(ws, i\) \{\s*disarm\(\);\s*if \(menu \|\| busy\(\) \|\| !source\.on\) return;/);
  assert.match(home, /openGoal: \(ws\) => \{ if \(!ws \|\| busy\(\) \|\| !source\.on\) return;/);
  assert.match(home, /const menuHost = \(\) => \(source\.on \? host : \{ openGroup: host\.openGroup, ctlOf: host\.ctlOf \}\);/);
  // 玻璃：壁纸来源交给引擎，卸下时撤掉
  assert.match(home, /\$effect\(\(\) => \{ setBackground\(bg \|\| null, \{ light: !dark, veil: veil \|\| undefined \}\); \}\);/);
  assert.match(home, /\$effect\(\(\) => \(\) => setBackground\(null\)\);/);
  // 系统返回：详情卡与一叠只在人在主页上时接（从详情里点进分页之后，返回是那一页的事）
  assert.match(home, /if \(opened && onHome\) return pushBackLayer\(\(\) => detailRef\?\.close\(\)\);/);
  assert.match(home, /if \(anyFan && onHome && !opened\) return pushBackLayer\(collapseAll\);/);
  const wiring = read('wiring.js');
  assert.match(wiring, /get on\(\) \{ return collabOn\(\); \}/);
  assert.match(wiring, /board: getBoard,/);
});

test('CollabHome 把「详情卡 / 新建目标 / 工作组详情开着」记在 ui.collabSheet 上；平时恒为 false', () => {
  const read = (rel) => readFileSync(join(HERE, rel), 'utf8');
  const home = read('CollabHome.svelte');
  // 只在通览在、且有一样开着时为真；重跑与卸下时先复位
  assert.match(home, /\$effect\(\(\) => \{\s*ui\.collabSheet = !!\(goal \|\| \(shown && \(grp \|\| opened\)\)\);\s*return \(\) => \{ ui\.collabSheet = false; \};\s*\}\);/);
  // 通览整块不在了：记着的详情、表单、菜单与展开状态一并清掉（否则通览再出现时它们自己又开出来）
  assert.match(home, /\$effect\(\(\) => \{ if \(!shown\) \{ grp = null; menu = null; detail = null; fans = \{\}; \} \}\);/);
  // 新建目标的表单不跟通览走（设置 › 协作里也能开）：通览不在时照样挂得出来，协作断开才收
  assert.match(home, /\{#if shown \|\| goal\}/);
  assert.match(home, /\$effect\(\(\) => \{ if \(!source\.on\) goal = null; \}\);/);
  assert.match(home, /untrack\(\(\) => host\.openGoal\(goalReq\.ws\)\);/);
  // 写 ui.collabSheet 的只有这一处；菜单不参与
  assert.equal((home.match(/ui\.collabSheet\s*=/g) || []).length, 2);
  assert.match(read('../../lib/state.svelte.js'), /^\s*collabSheet: false,/m);
});

test('12-12 维护者录屏「边缘细高光怪、展开时抽搐、展开傻快生硬、桌面锯齿」：边光单独一层、几何留小数、一根弹簧推整张卡', () => {
  const read = (f) => readFileSync(join(HERE, f), 'utf8');
  const gd = read('GroupDetail.svelte'), eng = read('glass/engine.svelte.js'), mo = read('glass/motion.js');
  // 边光：详情卡是一张单独的画布（不和墨层那张合在一起——原生画玻璃时墨层那张不画，边光照画）；
  // 通知块、卡边、「收起」键的由引擎在挂玻璃时一起挂（详情卡每帧在变，不走这条）
  assert.match(gd, /<canvas class="rimc" bind:this=\{rimCv\} aria-hidden/);
  assert.match(gd, /rim\.draw\(\{ w: b\.w, h: b\.h, r: b\.r, vx: rootX \+ b\.x, vy: rootY \+ b\.y,/);
  assert.match(eng, /if \(!it\.opts\.morph && it\.opts\.tone !== 'clear'\) \{ it\.rim = staticRim\(node\); rimWatch\(it\); \}/);
  assert.doesNotMatch(gd, /:global\(\.nhg\)[^{]*\.rimc/, '原生画玻璃时边光不藏');
  // 几何留小数：place() 不再取整，引擎按准确尺寸画（size），瓦片左上角对到整设备像素
  assert.doesNotMatch(gd, /Math\.round\(w \* k\)|Math\.round\(h \* k\)/);
  assert.match(gd, /use:glass=\{\{[^}]*\bsize: \(\) => box\b/);
  assert.match(eng, /const sz = typeof o\.size === 'function' \? o\.size\(\) : null;/);
  assert.match(read('glass/jelly/path.js'), /fx = flat \? frac\(geo\.vx - l, d\) : 0, fy = flat \? frac\(geo\.vy - t, d\) : 0;/);
  // 一根弹簧直接推矩形：不再把弹簧过一道缓动、位置另走一条曲线、挂缩放脉冲；中途换方向速度留着
  assert.doesNotMatch(gd, /\b(sizeT|pathT|backOut|smootherstep)\b/);
  assert.match(gd, /const s = v;/);
  assert.doesNotMatch(gd, /function run\(to, \{ k, c \}, onStep\) \{\s*vel = 0;/);
  // 停稳按像素判（定住那一下看不出跳）；终点对到整设备像素
  assert.match(gd, /Math\.abs\(x - 1\) \* px < 0\.2 && Math\.abs\(vv\) \* px < 6/);
  assert.match(gd, /const snap = \(q, o\) => Math\.round\(\(q \+ o\) \* d\) \/ d - o/);
  // 弹簧：变大带一点回弹（阻尼比 0.75–0.9）、收回几乎不弹（≥ 0.85）。12-13 起放手带初速出发，阻尼比略加大（落地多长出不到 0.5%）
  const num = (k) => +mo.match(new RegExp(k + ': ([0-9.]+)'))[1];
  const zg = num('growC') / (2 * Math.sqrt(num('growK'))), zs = num('shrinkC') / (2 * Math.sqrt(num('shrinkK')));
  assert.ok(zg > 0.75 && zg <= 0.9 && zs >= 0.85 && zs < 1, `阻尼比 ${zg.toFixed(3)} / ${zs.toFixed(3)}`);
  assert.ok(num('growK') < 289 && num('shrinkK') < 400);
});

test('12-13 维护者「做成和 dock 同款形状轮廓和圆角…设计一个不卡顿、更丝滑、更跟手的展开和交互动画」：通知条的形状、预备与开演、拖着收回', () => {
  const read = (f) => readFileSync(join(HERE, f), 'utf8');
  const mat = read('glass/materials.js'), eng = read('glass/engine.svelte.js'), gb = read('GoalBlock.svelte'), gd = read('GroupDetail.svelte'), home = read('CollabHome.svelte'), mo = read('glass/motion.js');
  // 形状：和主页 Dock 同高、同圆角、普通圆弧（Home.svelte 的 .mdock：高 70、border-radius 30px；FigmaGlass 里 smoothing 0）
  assert.match(mat, /export const CARD = \{ barH: 70, radius: 30, detailRadius: 30, smooth: 0,/);
  assert.match(read('../Home.svelte'), /\.mdock \{[^}]*height: 70px;[^}]*border-radius: 30px;/s);
  assert.match(gb, /\.hit \{[^}]*height: var\(--nc-h, 70px\);[^}]*border-radius: var\(--nc-r, 30px\);/s);
  assert.match(home, /style:--nc-r=\{CARD\.radius \+ 'px'\}[^\n]*style:--nc-h=\{CARD\.barH \+ 'px'\}/);
  // 12-24 起命令面板也是同一套果冻玻璃、同一个圆角（palette/Palette.svelte、PullPanel.svelte）
  assert.doesNotMatch(read('../palette/Palette.svelte'), /jelly: false/);
  assert.match(eng, /const smOf = \(it\) => it\.opts\.smooth \?\? CARD\.smooth;/);
  // 两行：没有块底那一行了；垫在详情卡里的那层不画标志
  assert.doesNotMatch(gb, /class="l3"/);
  assert.match(gb, /<span class="ic">\{#if !bare\}<Mark /);
  // 预备与开演：按下就挂（预备着的不算开着），点的那一下当场开演；没点成就卸掉
  assert.match(gb, /onpointerdown=\{down\}/);
  assert.match(home, /const opened = \$derived\(detail && !detail\.armed \? detail : null\);/);
  assert.match(home, /if \(detail\?\.armed && detail\.gid === G\.id && detailRef\) \{ clearTimeout\(armT\); detail\.armed = false; detailRef\.go\(\); return; \}/);
  assert.match(home, /addEventListener\('pointercancel', disarm, true\);/);
  assert.match(home, /hiddenG=\{opened\?\.gid \|\| ''\}/);
  assert.match(gd, /<div class="dt [^>]*class:idle [^>]*inert=\{idle\}/);
  assert.match(gd, /\.dt\.idle \{ opacity: \.004; pointer-events: none; \}/);
  assert.match(gd, /export function go\(commit = true\) \{/);
  assert.match(gd, /vel = calm\(\) \? 0 : MOTION\.kick;/);
  // 详情卡的画布一次定好大小，形变途中不改尺寸、不建纹理
  assert.match(read('glass/jelly/path.js'), /it\.capW = Math\.max\(it\.capW \|\| 0, up\(Math\.max\(geo\.w, hint\?\.w \|\| 0\)\)\);/);
  // 原地长：终点的底边对着原块的底边
  assert.match(gd, /const y0 = o \? clamp\(o\.y \+ o\.h - h, aTop, Math\.max\(aTop, aTop \+ maxH - h\)\)/);
  // 内容交接只有一套（不分变大 / 收回）；块的第二行淡完了详情的副标题才出来
  assert.doesNotMatch(gd, /closing \? (1 - )?ramp\(u, MOTION\./);
  const pair = (k) => mo.match(new RegExp('\\b' + k + ': \\[([0-9.]+), ([0-9.]+)\\]')).slice(1).map(Number);
  assert.ok(pair('head')[0] >= pair('cmp')[1], '副标题从块的第二行淡完的地方起');
  // 拖着收回：进度照手指的位置、速度交给弹簧；拖过之后那一下不算点
  assert.match(gd, /onpointerdown=\{dragDown\}/);
  assert.match(gd, /v = dragV\(drag\.y - drag\.y0\);\s*vel = -drag\.vy \/ travel\(\);/);
  assert.match(gd, /addEventListener\('click', eat, \{ capture: true, once: true \}\);/);
  assert.match(gd, /\.shell \{[^}]*touch-action: none;/);
});

test('暂停着的组：块上写已暂停（成员有失败的也不盖掉它），详情卡「分工」右端是「继续全组」', () => {
  const view = deriveView({ ...pageScenePaused().overview, now: T0 });
  const b = mount(view).stacks[0].blocks[0];
  assert.deepEqual([b.st, b.tag, b.obj], ['paused', '已暂停', '额度已用尽']);
  assert.match(b.label, /已暂停/);
  const G = Object.values(view.groups)[0];
  const card = (ctl) => strip(render(GroupDetail, { props: { view, G, now: T0, ctl } }).body);
  assert.match(card({ act: 'resume', busy: false, run() {} }), /<button[^>]*class="ctl[^>]*>.*?继续全组/);
  assert.match(card({ act: 'pause', busy: true, run() {} }), /<button[^>]*class="ctl[^>]*disabled/);
  assert.doesNotMatch(card(null), /全组/, '服务端没有这几条接口：不出');
});

test('12-23 维护者「卡片和下面 dock 看起来不协调…用同一套更清的，一次换齐」：Dock、账户胶囊、协作卡同一个引擎、同一套材质', () => {
  const read = (f) => readFileSync(join(HERE, f), 'utf8');
  const ENGINE = /import \{[^}]*\bglass\b[^}]*\} from '[^']*(collab\/)?glass\/engine\.svelte\.js'/;
  for (const f of ['../Home.svelte', '../../desktop/home/DesktopHome.svelte']) {
    const src = read(f);
    assert.match(src, ENGINE, f);
    assert.match(src, /tone: 'clear', ink: 'block', shadow: true/, f);
  }
  // 账户胶囊合着时就是 Dock 那一档（tone 0，见 glass/jelly/materials.test.js），长成菜单时连续过渡到托字的一档
  const acct = read('../login/AccountMenu.svelte');
  assert.match(acct, ENGINE);
  assert.match(acct, /tone: \(\) => L\.tone,\s*ink: 'menu', shadow: true/);
  // 卡片和 Dock 的间隔比卡和卡之间（10）大一倍，读成两组
  assert.match(read('../Home.svelte'), /bottom=\{wide \? '114px' : 'calc\(max\(10px, var\(--sab, 0px\)\) \+ 98px\)'\}/);
});
