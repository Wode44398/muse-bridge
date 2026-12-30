// 在面板里改设置：要确认的先问，没写成不给回执，撤销不绕过确认；「只能跳过去」的项，动作和一句话改设置都不碰。
// 条目本身由清单生成，测在 settings/palette.state.test.js。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changeSetting } from './change.js';
import { parseNL } from './nl.js';

const item = (more = {}) => { const w = { v: false, writes: [] }; return { w, id: 'x', label: '某项', get: () => w.v, text: () => (w.v ? '开启' : '关闭'), ask: () => null, set: async (v) => { w.writes.push(v); w.v = v; }, ...more }; };
const guarded = () => item({ ask: (v) => (v ? { title: '要开吗？', body: '有风险', yes: '允许' } : null) });

test('不用确认的一步就改，回执带撤销', async () => {
  const d = item(), r = await changeSetting(d, true);
  assert.equal(r.receipt.text, '某项 · 开启');
  await r.receipt.undo();
  assert.deepEqual(d.w.writes, [true, false]);
});

test('要确认的先走一步：答应才写，取消什么都不写', async () => {
  const d = guarded(), r = await changeSetting(d, true), p = r.flow.params[0];
  assert.deepEqual([d.w.writes, p.label, p.note], [[], '要开吗？', '有风险']);
  assert.deepEqual(p.options().map((o) => [o.id, !!o.danger]), [['yes', true], ['no', false]]);
  assert.equal(await r.flow.run(null, { ok: 'no' }), null);
  assert.deepEqual(d.w.writes, []);
  const done = await r.flow.run(null, { ok: 'yes' });
  assert.deepEqual(d.w.writes, [true]);
  assert.equal(typeof done.receipt.undo, 'function', '关掉不用问，可以撤销');
});

test('改回去要确认的，不给撤销', async () => {
  const d = guarded(); d.w.v = true;
  const r = await changeSetting(d, false);
  assert.deepEqual([d.w.writes, r.receipt.undo], [[false], null]);
});

test('没写成：抛出去，不给回执；没答应丢下未保存的改动：不算改了', async () => {
  await assert.rejects(changeSetting(item({ set: async () => { throw new Error('满了'); } }), true), /满了/);
  assert.equal(await changeSetting(item({ set: async () => {} }), true), null);
});

test('面板给「只能跳过去」的项出的动作只有打开，自然语言也不碰它', () => {
  // 动作与自然语言两处都按 ctl 分：这里钉住它们认的就是 'go' 这个词，改名时会一起提醒
  const src = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(src('actions.js'), /if \(d\.ctl === 'go'\) return \[A\('goto'/);
  assert.match(src('nl.js'), /settingDefs\.filter\(\(d\) => d\.ctl !== 'go'\)/);
});

test('一句话开关：说了名字的先认，名字长的更准；没说全名再看搜索词', () => {
  const calls = [], T = (id, label, keys) => ({ id, sec: '通知', label, keys, ctl: 'toggle' });
  const m = { sessions: [], NL: { name: {}, arg: {}, on: '', off: '' }, changeSetting: (d, v) => calls.push([d.id, v]),
    settingDefs: [{ id: 'mode', sec: '外观', label: '主题', keys: '', ctl: 'seg', options: [['auto', '跟随系统'], ['dark', '深色']] }, T('on', '接收通知', '通知 推送'), T('sound', '声音', '铃声 通知声音'), T('preview', '显示内容详情', '隐私')] };
  for (const s of ['关掉通知', '打开声音', '关闭显示内容详情', '开启隐私']) parseNL(s, m, 0).run();
  assert.deepEqual(calls, [['on', false], ['sound', true], ['preview', false], ['preview', true]]);
  assert.equal(parseNL('关掉跟随系统', m, 0), null, '说关掉时不去选项里找名字：不能反而选中它');
  parseNL('切到跟随系统', m, 0).run(); assert.deepEqual(calls.at(-1), ['mode', 'auto']);
});
