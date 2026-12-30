import test from 'node:test';
import assert from 'node:assert/strict';
import { entries, find } from './search.js';
import { GROUPS, PAGES } from '../manifest/index.js';
import KW from '../manifest/kw/index.js';
import { envOf, makeCx, WHO } from '../testkit.js';

const book = { pages: PAGES, groups: GROUPS, kw: KW };
const phone = makeCx({ ...WHO['管理员的手机'], on: 'android', probes: ['serverAdmin'], read: (ref) => (ref === 'service.name' ? '家里' : !/dimensioOff|summary/.test(ref)) });
const all = entries(envOf(phone), book);
const hit = (q, n) => find(all, q, n).map((e) => e.loc);

test('结果带地址和路径，能就地改的标出来', () => {
  const sound = all.find((e) => e.loc === 'device/notify@notify.sound');
  assert.deepEqual([sound.label, sound.path, sound.here, sound.row.type], ['声音', ['此手机', '通知'], true, 'toggle']);
  assert.equal(all.find((e) => e.loc === 'device/notify@notify.test').here, false, '动作只能跳过去');
  const line = all.find((e) => e.loc === 'server/logs');
  assert.deepEqual(line.path, ['服务器 · 家里', '概况', '运行状况']);
});

test('排序：标签开头、标签包含、搜索词、路径；多个词都要找得到', () => {
  const list = [['丁', '', ['声音']], ['丙', '声音'], ['提示声音', ''], ['声音', '']].map(([label, words, path = []], i) => ({ loc: String(i), label, words, path, here: false }));
  assert.deepEqual(find(list, '声音').map((e) => e.loc), ['3', '2', '1', '0']);
  assert.deepEqual(find(list, '提示 声音').map((e) => e.loc), ['2']);
  assert.deepEqual(find(list, '  '), []);
  assert.equal(find(list, '声音', 2).length, 2);
});

test('旧名字、英文、口语叫法都搜得到', () => {
  assert.equal(hit('提示音')[0], 'device/notify@notify.tone');
  assert.ok(hit('铃声').includes('device/notify@notify.tone'));
  assert.ok(hit('Ringtone').includes('device/notify@notify.tone'));
  assert.ok(hit('手机操控').includes('device/control'));
  assert.ok(hit('账号池').includes('agents/claude/accounts'));
  for (const q of ['轮次', 'max turns', 'phone operator']) assert.ok(hit(q).includes('agents/claude/subagent@claude.phoneOperatorMaxTurns'), q);
  assert.ok(hit('通知 声音').includes('device/notify@notify.sound'));
  assert.ok(hit('公网访问').includes('server/network'));
  assert.equal(hit('没有这种设置').length, 0);
});

test('没搬的页只搜得到页名；看不见的、要先选对象的不出', () => {
  const old = PAGES.find((p) => p.legacy && !p.arg && all.some((e) => e.loc === p.id));   // 搬完一批少几页，不写死是哪一页
  if (old) assert.ok(!all.some((e) => e.loc.startsWith(old.id + '@')));
  assert.ok(!all.some((e) => /^(server\/member|me\/device|device\/keys|me\/login)$/.test(e.loc)));
  const guest = entries(envOf(WHO['未登录的网页']), book).map((e) => e.loc);
  assert.ok(guest.includes('device/server') && !guest.some((x) => x.startsWith('server/')));
});

test('能列出来的对象一个一条；只有快照的适配层不许就地改', () => {
  const env = envOf(phone, PAGES, { items: (ref) => (ref === 'plugins.panels' ? [{ id: 'a:b', title: '面板甲' }] : []), frozen: (id) => id === 'notify' });
  const list = entries(env, book);
  assert.ok(list.some((e) => e.loc === 'plugins/panel:a%3Ab' && e.label === '面板甲'));
  assert.equal(list.find((e) => e.loc === 'device/notify@notify.on').here, false);
  assert.equal(list.find((e) => e.loc === 'device/general@general.fullRes').here, true);
});

test('整表保存的行在搜索结果里不能就地改', () => {
  const num = (id) => ({ type: 'number', id, label: id, bind: id });
  const p = { id: 'x/p', group: 'device', title: 'p', save: 'form', sections: [{ id: 'a', rows: [num('x.a')] }, { id: 'b', save: 'now', rows: [num('x.b')] }] };
  const list = entries(envOf(makeCx(), [p]), { pages: [p], groups: [], kw: {} });
  assert.deepEqual(list.map((e) => [e.label, e.here]), [['p', false], ['x.a', false], ['x.b', true]]);
});

test('浮起的动作、组末尾的跳转也搜得到；看不见的不出', () => {
  const p = { id: 'x/p', group: 'device', title: 'p', sections: [{ id: 'a', rows: [{ type: 'toggle', id: 'x.a', label: 'a', bind: 'x.a' }] }],
    dock: [{ type: 'action', id: 'x.add', label: '添加某项', act: 'x.add' }, { type: 'action', id: 'x.no', label: '添加不了', act: 'x.no', when: [{ who: 'guest' }] }] };
  const list = entries(envOf(makeCx(), [p]), { pages: [p], groups: [], kw: {} });
  assert.deepEqual(find(list, '添加').map((e) => [e.loc, e.here]), [['x/p@x.add', false]]);
  const admin = entries(envOf(makeCx({ probes: ['extensions'] })), book);
  assert.deepEqual(find(admin, '添加分页').map((e) => e.loc)[0], 'plugins/manage@pages');
  assert.ok(!entries(envOf(makeCx({ who: ['member'], probes: ['extensions'] })), book).some((e) => e.label === '添加分页'));
});

test('面板里登记的条目搜得到，只能跳过去', () => {
  const p = { id: 'x/p', group: 'device', title: '面板页', sections: [{ id: 'a', rows: [{ type: 'panel', id: 'x.p', panel: 'P', find: [{ row: 'x.in', label: '里面一项' }, { row: 'x.no', label: '看不见', when: [{ who: 'guest' }] }] }] }] };
  const list = entries(envOf(makeCx(), [p]), { pages: [p], groups: GROUPS, kw: {} });
  assert.deepEqual(list.map((e) => [e.loc, e.here]), [['x/p', false], ['x/p@x.in', false]]);
});
