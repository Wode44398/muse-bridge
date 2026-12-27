import test from 'node:test';
import assert from 'node:assert/strict';
import { claims, resolveGroup, resolvePage } from './resolve.js';
import { claude, dimensio, studio } from '../manifest/make.js';
import { GROUPS, PAGES } from '../manifest/index.js';
import { envOf, makeCx } from '../testkit.js';

const page = (sections, more = {}) => ({ id: 'x/page', group: 'me', title: 'x', sections, ...more });
const run = (p, cx = {}, more = {}) => resolvePage(envOf(makeCx(cx), [...PAGES, p], more), { page: p.id, ...(p.arg ? { arg: '1' } : {}) });
const ids = (r) => r.sections.flatMap((s) => s.rows.map((x) => x.id));

test('引用注册表的行换成具体类型，清单里写了的压过注册表的', () => {
  const p = page([{ id: 'a', owner: 'account', rows: [
    claude('keepAwake'), claude('autoArchiveDays'), claude('compactFrac'), claude('branchPrefix', { label: '前缀', note: '提示' }),
    claude('allowBypass', { confirm: { title: '开启？', yes: '开启', on: [true] } }), studio('defaults', { part: 'image' }), dimensio('collab.maxAutoTurns'),
  ] }]);
  const r = run(p);
  const [awake, days, frac, prefix, bypass, image, turns] = r.sections[0].rows;
  assert.deepEqual([awake.id, awake.bind, awake.type, awake.owner, awake.def], ['claude.keepAwake', 'claude.keepAwake', 'toggle', 'server', true], '主机级的归服务器，压过节上写的');
  assert.equal(days.type, 'choice');
  assert.deepEqual(days.options[1], { value: 1, label: '1 天' });
  assert.deepEqual([frac.type, frac.unit], ['number', '%']);
  assert.deepEqual([prefix.type, prefix.label, prefix.note], ['text', '前缀', '提示']);
  assert.equal(bypass.confirm.title, '开启？');
  assert.deepEqual([image.id, image.bind, image.type], ['studio.defaults.image', 'studio.defaults.image', 'choice']);
  assert.deepEqual([turns.id, turns.type, turns.min, turns.max], ['dimensio.collab.maxAutoTurns', 'number', 1, 20]);
  assert.ok(!JSON.stringify(r.sections).includes('"reg"'));
  assert.equal(run(page([{ id: 'a', rows: [claude('allowBypass')] }])).sections[0].rows[0].confirm, 'ask', '清单漏写确认时也不会变成不问');
});

test('注册表自己的可见条件和清单的 when 两边都成立才出', () => {
  const p = page([{ id: 'a', rows: [claude('allowBypass', { confirm: 'ask' }), claude('replyLanguage'), claude('debugMode', { when: [{ on: 'desktop' }] })] }]);
  assert.deepEqual(ids(run(p)), ['claude.allowBypass', 'claude.replyLanguage']);
  assert.deepEqual(ids(run(p, { who: ['member'] })), ['claude.replyLanguage']);
  assert.deepEqual(ids(run(p, { on: 'desktop' })), ['claude.allowBypass', 'claude.replyLanguage', 'claude.debugMode']);
});

test('describe 的三种「没有」：旧服务器没给、键写错了、注册表还没读到', () => {
  const p = page([{ id: 'a', rows: [dimensio('aiTitles')] }]);
  assert.deepEqual([ids(run(p, {}, { describe: () => null })), run(p, {}, { describe: () => null }).problems.length], [[], 0]);
  const wrong = run(page([{ id: 'a', rows: [claude('keepAwak')] }]), {}, { visible: () => true });
  assert.deepEqual(wrong.problems, [{ row: 'claude.keepAwak', msg: '注册表里没有这个键' }]);
  const idle = run(p, {}, { describe: () => ({ load: 'idle' }) });
  assert.deepEqual([ids(idle), idle.waiting, idle.problems.length], [[], true, 0]);
});

test('还不知道的节和行先不画，一行都没有的节连标题不画', () => {
  const p = page([
    { id: 'a', title: '甲', when: [{ is: 'x.on' }], rows: [{ type: 'toggle', id: 'x.a', label: 'a', bind: 'x.a' }] },
    { id: 'b', title: '乙', rows: [{ type: 'toggle', id: 'x.b', label: 'b', bind: 'x.b', when: [{ who: 'guest' }] }] },
  ]);
  assert.deepEqual([run(p).sections.length, run(p).waiting], [0, true]);
  const on = run(p, { read: () => true });
  assert.deepEqual([on.sections.map((s) => s.title), on.waiting], [['甲'], false]);
});

test('读取失败又没有旧数据：不画会反过来成立的动作，并说明是没读到', () => {
  const act = (id, when) => ({ type: 'action', id, label: id, act: id, when });
  const p = page([{ id: 'a', rows: [act('m.disable', [{ not: [{ is: 'm.disabled' }] }]), act('m.enable', [{ is: 'm.disabled' }]), act('m.rename')] }], { arg: { title: 'm.name', exists: 'm.has' } });
  const bad = run(p, { failed: () => true });
  assert.deepEqual([ids(bad), bad.state, bad.waiting, bad.failed], [['m.rename'], undefined, true, true]);
  const slow = run(p);
  assert.deepEqual([ids(slow), slow.waiting, slow.failed], [['m.rename'], true, false]);
  const reg = run(page([{ id: 'a', rows: [dimensio('aiTitles')] }]), {}, { describe: () => ({ load: 'failed' }) });
  assert.deepEqual([ids(reg), reg.waiting, reg.failed], [[], true, true], '注册表本身读取失败');
});

test('浮起的主动作也求条件、算文案', () => {
  const p = page([{ id: 'a', rows: [{ type: 'toggle', id: 'x.a', label: 'a', bind: 'x.a' }] }], { owner: 'server', dock: [
    { type: 'action', id: 'x.add', label: () => '添加', act: 'x.add', when: [{ who: 'admin' }] },
    { type: 'action', id: 'x.no', label: 'no', act: 'x.no', when: [{ who: 'guest' }] },
    { type: 'link', id: 'x.go', label: 'go', go: { page: 'server/network' } },
  ] });
  assert.deepEqual(run(p).dock, [{ type: 'action', id: 'x.add', label: '添加', act: 'x.add', owner: 'server', save: 'now', loc: 'x/page@x.add' }]);
  assert.deepEqual(run(p, { probes: ['serverAdmin'] }).dock.map((r) => r.id), ['x.add', 'x.go']);
});

test('组顶上、组末尾的行也求条件', () => {
  const agents = GROUPS.find((g) => g.id === 'agents');
  const at = (cx) => { const r = resolveGroup(envOf(makeCx(cx)), agents); return [r.head.map((x) => x.label), r.foot.map((x) => x.id), r.waiting, r.failed]; };
  const read = (ref) => (ref === 'agents.setupTodo' ? 2 : undefined);
  assert.deepEqual(at({ read, probes: ['extensions'] }), [['2 个分页尚未完成设置'], ['root.addPage'], false, false]);
  assert.deepEqual(at({ read, who: ['member'], probes: ['extensions'] }), [[], [], false, false]);
  assert.deepEqual(at({}), [[], [], true, false], '还没读到');
  assert.deepEqual(at({ failed: () => true }), [[], [], true, true]);
  assert.deepEqual([resolveGroup(envOf(makeCx()), { ...agents, when: [{ who: 'guest' }] })].map((r) => [r.state, r.head, r.foot]), [[false, [], []]]);
});

test('pending：没定的也给出来，带着条件；缺省不带，外壳不用再管条件', () => {
  const p = page([{ id: 'a', when: [{ is: 'x.on' }], rows: [
    { type: 'toggle', id: 'x.a', label: 'a', bind: 'x.a', when: [{ who: 'admin' }] }, { type: 'toggle', id: 'x.b', label: 'b', bind: 'x.b', when: [{ who: 'guest' }] }] }]);
  const env = envOf(makeCx(), [p]);
  const [sec] = resolvePage(env, { page: 'x/page' }, { pending: true }).sections;
  assert.deepEqual([sec.pending, sec.when, sec.rows.map((r) => [r.id, r.when, r.pending])], [true, [{ is: 'x.on' }], [['x.a', [{ who: 'admin' }], undefined]]]);
  const on = run(p, { read: () => true }).sections[0];
  assert.deepEqual([on, on.rows[0]].map((x) => ['when' in x, 'pending' in x]), [[false, false], [false, false]]);
});

test('引用注册表的行可以写长什么样，压过注册表的', () => {
  const p = page([{ id: 'a', rows: [dimensio('branchPrefix', { lines: 1 }), studio('saveDir', { picker: 'folder' }), claude('compactFrac', { slider: true, empty: () => '自动' }), claude('enableWorkflows', { go: { page: 'x/page' } })] }]);
  const [prefix, dir, frac, flow] = run(p, {}, { describe: (ref) => (ref === 'dimensio.branchPrefix' ? { type: 'text', label: 'x', lines: 4, def: '' } : envOf(makeCx()).describe(ref)) }).sections[0].rows;
  assert.deepEqual([prefix.lines, dir.picker, frac.slider, frac.empty, flow.go], [1, 'folder', true, '自动', { page: 'x/page' }]);
});

test('跳转的目标看不见，跳转行不出；开关行身的跳转、列表的「添加」只是少一个去处', () => {
  const go = { page: 'server/network' };
  const p = page([{ id: 'a', rows: [
    { type: 'link', id: 'x.l', label: 'l', go },
    { type: 'toggle', id: 'x.t', label: 't', bind: 'x.t', go },
    { type: 'list', id: 'x.i', label: 'i', items: 'x.i', add: go },
    { type: 'link', id: 'x.act', label: 'act', go: { act: 'x.open' } },
  ] }]);
  const can = run(p, { probes: ['serverAdmin'] }).sections[0].rows;
  assert.deepEqual(can.map((r) => r.id), ['x.l', 'x.t', 'x.i', 'x.act']);
  assert.deepEqual([can[1].go, can[2].add], [go, go]);
  const no = run(p).sections[0].rows;
  assert.deepEqual(no.map((r) => r.id), ['x.t', 'x.i', 'x.act']);
  assert.deepEqual([no[0].go, no[1].add], [undefined, undefined]);
});

test('归属从行、注册表、节、页依次往上取；保存方式节压过页', () => {
  const row = (id, more) => ({ type: 'toggle', id, label: id, bind: id, ...more });
  const r = run(page([{ id: 'a', owner: 'device', save: 'now', rows: [row('x.a', { owner: 'account' }), row('x.b')] }, { id: 'b', rows: [row('x.c')] }], { owner: 'server', save: 'form' }));
  assert.deepEqual(r.sections.map((s) => [s.save, ...s.rows.map((x) => x.owner)]), [['now', 'account', 'device'], ['form', 'server']]);
  assert.deepEqual(r.sections.map((s) => s.rows.map((x) => x.save)), [['now', 'now'], ['form']], '行自己也带着：搜索结果里只有行，没有节');
});

test('带参数的页：参数传给条件、标题和写成函数的文案，地址里也带上', () => {
  const read = (ref, at) => ({ 'm.name': `成员${at?.arg}`, 'm.has': true, 'm.off': at?.arg === '1' })[ref];
  const p = page([{ id: 'a', tab: 't', rows: [
    { type: 'action', id: 'm.go', label: (cx, at) => `删除${cx.read('m.name', at)}`, act: 'm.go', when: [{ is: 'm.off' }] },
    { type: 'status', id: 'm.s', label: 's', bind: 'm.s', acts: [{ id: 'x', label: '甲', act: 'm.x', when: [{ not: [{ is: 'm.off' }] }] }, { id: 'y', label: '乙', act: 'm.y' }] },
  ] }], { arg: { title: 'm.name', exists: 'm.has' }, tabs: [{ id: 't', title: '标签' }] });
  const r = run(p, { read });
  assert.equal(r.title, '成员1');
  const [a, s] = r.sections[0].rows;
  assert.equal(a.label, '删除成员1');
  assert.equal(a.loc, 'x/page:1#t@m.go');
  assert.deepEqual(s.acts.map((x) => x.id), ['y']);
});

test('看不见的标签，里面的节一起不出', () => {
  const row = (id) => ({ type: 'toggle', id, label: id, bind: id });
  const p = page([{ id: 'a', tab: 'a', rows: [row('x.a')] }, { id: 'b', tab: 'b', rows: [row('x.b')] }], { tabs: [{ id: 'a', title: 'a' }, { id: 'b', title: 'b', when: [{ who: 'guest' }] }] });
  assert.deepEqual([run(p).tabs.map((x) => x.id), ids(run(p))], [['a'], ['x.a']]);
});

test('运行期才有的节：id 相同接到那一节末尾，不同的排在最后', () => {
  const row = (id) => ({ type: 'toggle', id, label: id, bind: id });
  const p = page([{ id: 'a', title: '甲', rows: [row('x.a')] }], { more: 'x.more' });
  const r = run(p, {}, { sections: (ref) => (ref === 'x.more' ? [{ id: 'a', rows: [row('x.b')] }, { id: 'z', title: '新', rows: [row('x.c')] }] : []) });
  assert.deepEqual(r.sections.map((s) => [s.title, ...s.rows.map((x) => x.id)]), [['甲', 'x.a', 'x.b'], ['新', 'x.c']]);
  assert.equal(p.sections[0].rows.length, 1, '不改清单本身');
});

test('认领表：写成行的和欠着的都算，分得出是哪一种', () => {
  const m = claims([page([{ id: 'a', rows: [claude('keepAwake'), studio('defaults', { part: 'music' })] }]), { ...page([]), id: 'x/old', owes: ['claude.debugMode'] }]);
  assert.deepEqual([...m], [['claude.keepAwake', { page: 'x/page', owed: false }], ['studio.defaults.music', { page: 'x/page', owed: false }], ['claude.debugMode', { page: 'x/old', owed: true }]]);
});

test('不认识的页', () => {
  assert.equal(resolvePage(envOf(makeCx()), { page: 'x/none' }).state, false);
});

test('旧服务器没给的那一项不出，一节只剩它时整节不出', () => {
  const row = (id) => ({ type: 'toggle', id, label: id, bind: id });
  const page = { id: 'x/y', group: 'device', title: '', sections: [{ id: 'a', rows: [row('p.old'), row('p.new')] }, { id: 'b', rows: [row('p.new')] }] };
  const env = envOf(makeCx(), [page], { absent: (ref) => ref === 'p.new' });
  assert.deepEqual(resolvePage(env, { page: 'x/y' }).sections.map((s) => [s.id, s.rows.map((r) => r.id)]), [['a', ['p.old']]]);
});
