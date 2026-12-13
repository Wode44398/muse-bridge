// Claude 分页会话选择器记忆（lib/chatPrefs.js）的速度档（12-12）：fast 布尔升级成 speed，老记录 fast: true 读成 'fast'；
// 服务端推来的只带 fast 的条目同样读成 'fast'。localStorage 用内存版。
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
// 老版本存下的本地镜像：只有 fast 布尔
mem.set('bridge-claude-prefs', JSON.stringify({ sessions: { old: { model: 'claude-opus-5-5', effort: null, ultracode: false, fast: true, at: 1 } }, last: { model: null, effort: null, fast: true, at: 1 } }));
const P = await import('./chatPrefs.js');

test('老记录的 fast: true 读成 speed: fast；新对话默认同样', () => {
  assert.equal(P.prefsFor('old').speed, 'fast');
  assert.equal(P.lastPrefs().speed, 'fast');
  assert.equal('fast' in P.prefsFor('old'), false, '读出来的形状只有 speed');
});

test('记一笔 Ultrafast：会话与新对话默认都记住想要的档；乱值回 standard', () => {
  P.notePrefs('s1', { model: 'custom:p-1:gpt-6.2-astra', speed: 'ultrafast' });
  assert.equal(P.prefsFor('s1').speed, 'ultrafast');
  assert.equal(P.lastPrefs().speed, 'ultrafast');
  P.notePrefs('s2', { model: 'x', speed: 'ludicrous' });
  assert.equal(P.prefsFor('s2').speed, 'standard');
});

test('服务端推来的偏好：带 speed 的按它，只带 fast 的读成 fast', () => {
  assert.equal(P.absorbServerPrefs('s3', { model: 'm', speed: 'ultrafast', fast: true, at: Date.now() + 1000 }), true);
  assert.equal(P.prefsFor('s3').speed, 'ultrafast');
  assert.equal(P.absorbServerPrefs('s4', { model: 'm', fast: true, at: Date.now() + 1000 }), true);
  assert.equal(P.prefsFor('s4').speed, 'fast');
});
