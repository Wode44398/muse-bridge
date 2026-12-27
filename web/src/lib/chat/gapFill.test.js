import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeTurns, beforeTurn } from './gapFill.js';

// 小写 a 开头的是回答，其余是用户消息；「文字#uuid」给用户消息带上 uuid
const M = (s) => (s ? s.split(' ') : []).map((x) => { const [text, uuid] = x.split('#'); return { role: x[0] === 'a' ? 'assistant' : 'user', text, uuid }; });
const run = (h, n, o) => { const have = M(h); const r = mergeTurns(have, M(n), { fp: (m) => m.text, ...o }); return r && r.map((m) => m.text).join(' '); };

test('缓存停在报错那一轮：漏掉的整轮补回来，重复的「继续」不会认错', () => {
  assert.equal(run('u1 a1 继续 a403', 'u1 a1 继续 a403 继续 a完成'), 'u1 a1 继续 a403 继续 a完成');
  assert.equal(run('继续#1 a403', '继续#1 a403 继续#2 a完成'), '继续 a403 继续 a完成');
});
test('一致、为空时不动', () => { assert.equal(run('u1 a1', 'u1 a1'), null); assert.equal(run('u1 a1', ''), null); });
test('缺在中间：两头都留原对象', () => {
  const have = M('u1 a1 u3 a3');
  const r = mergeTurns(have, M('u1 a1 u2 a2 u3 a3'), { fp: (m) => m.text });
  assert.deepEqual(r.map((m) => m.text), ['u1', 'a1', 'u2', 'a2', 'u3', 'a3']);
  assert.ok(r[0] === have[0] && r[1] === have[1] && r[4] === have[2] && r[5] === have[3]);
});
test('半截回答换成完整的；记录取早了，完整的不会换成半截', () => {
  assert.equal(run('u1 a半', 'u1 a完整回答 u2 a2'), 'u1 a完整回答 u2 a2');
  assert.equal(run('u1 a完整回答', 'u1 a半'), null);
});
test('记录里没有的轮不删', () => {
  assert.equal(run('u1 a1 u2 a2', 'u1 a1'), null);
  assert.match(run('u1 a1 u9 a9', 'u1 a1 g1 a5'), /u9 a9/);
});
test('记录只有最近若干条：更早的留着，开头半轮对不上也不删', () => {
  assert.equal(run('u0 a0 u1 a1 u2 a2', 'a1x u2 a2 u3 a3'), 'u0 a0 u1 a1 u2 a2 u3 a3');
  assert.equal(run('u1 a1', 'u8 a8'), 'u1 a1 u8 a8');
});
test('还有任务在跑的回答不换，缺的轮照补', () => {
  assert.equal(run('u1 a1 u3 a3', 'u1 a1 u2 a2 u3 a3很长', { busy: (m) => m.text === 'a3' }), 'u1 a1 u2 a2 u3 a3');
});
test('当前轮没有用户消息：最后一轮的正文混着当前轮的内容，不换', () => {
  assert.equal(run('u1 a1', 'u1 a1加当前轮', { lastOpen: true }), null);
  assert.equal(run('u1 a1', 'u1 a1 u2 a2加当前轮', { lastOpen: true }), 'u1 a1 u2');
});
test('切当前轮：先落盘后开轮的那条算当前轮的；很久以前的同文字、uuid 不同的不算', () => {
  const T = 1e12, u = (text, ts, uuid) => ({ role: 'user', text, ts, uuid });
  assert.equal(beforeTurn([u('x', T - 500)], T, { text: 'x' }).length, 0);
  assert.equal(beforeTurn([u('x', T - 9e5)], T, { text: 'x' }).length, 1);
  assert.equal(beforeTurn([u('x', T - 500, 'p')], T, { text: 'x', uuid: 'q' }).length, 1);
  assert.equal(beforeTurn([u('x', T - 500), u('y', T + 5)], T, null).length, 1);
});
