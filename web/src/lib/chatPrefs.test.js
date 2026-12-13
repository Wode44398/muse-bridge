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

// 12-13：本机记忆以前「谁的 at 新听谁的」，一次误写（新对话默认的 Opus 被记到正跑着 Fable 的会话上）
// 比服务端新，从此永远顶住服务端。现在服务端为准，只有本机挑了、服务端还没确认的（pend）在更新时先留着。
test('没有 pend 的老条目哪怕比服务端新，也照服务端的来（坏条目自愈）', async () => {
  // 手机上的原样：会话条目 Opus·High、本机时刻 14:32；服务端记的是 Fable·High、14:03
  mem.set('bridge-claude-prefs', JSON.stringify({ sessions: { b22: { model: 'claude-opus-5-5', effort: 'high', ultracode: false, speed: 'standard', at: 1797172354537 } }, last: null }));
  const Q = await import('./chatPrefs.js?legacy');   // 另一份模块实例：从上面这份 localStorage 起步
  assert.equal(Q.absorbServerPrefs('b22', { model: 'claude-fable-5-2', effort: 'high', fast: false, at: 1797170623705 }), true);
  assert.equal(Q.prefsFor('b22').model, 'claude-fable-5-2');
});

test('本机刚挑的（pend）比服务端新：先留着；服务端带来一样的就算确认', () => {
  P.notePrefs('pk', { model: 'claude-opus-5-5', effort: 'xhigh' });
  const at = P.prefsFor('pk').at;
  assert.equal(P.absorbServerPrefs('pk', { model: 'claude-fable-5-2', effort: 'high', at: at - 10_000 }), false, '旧的服务端值不顶掉没发出去的选择');
  assert.equal(P.prefsFor('pk').model, 'claude-opus-5-5');
  // 发出去后服务端记上了同样的选择 → 确认，pend 清掉
  assert.equal(P.absorbServerPrefs('pk', { model: 'claude-opus-5-5', effort: 'xhigh', at: at - 5_000 }), false, '选择没变');
  // 确认以后，哪怕服务端时刻更旧的另一份也照它来（别的设备换过、本机不再有未确认的选择）
  assert.equal(P.absorbServerPrefs('pk', { model: 'claude-fable-5-2', effort: 'high', at: at - 1_000 }), true);
  assert.equal(P.prefsFor('pk').model, 'claude-fable-5-2');
});

test('本机刚挑的（pend）但服务端那份更新：服务端赢（别的设备后来又换了）', () => {
  P.notePrefs('pk2', { model: 'claude-opus-5-5', effort: 'high' });
  const at = P.prefsFor('pk2').at;
  assert.equal(P.absorbServerPrefs('pk2', { model: 'claude-fable-5-2', effort: 'max', at: at + 1 }), true);
  assert.deepEqual([P.prefsFor('pk2').model, P.prefsFor('pk2').effort], ['claude-fable-5-2', 'max']);
});

test('samePrefs 只比选择不比时刻；老写法 effort:ultracode 等同 xhigh + ultracode', () => {
  assert.equal(P.samePrefs({ model: 'a', effort: 'high', at: 1 }, { model: 'a', effort: 'high', at: 9 }), true);
  assert.equal(P.samePrefs({ model: 'a', effort: 'ultracode' }, { model: 'a', effort: 'xhigh', ultracode: true }), true);
  assert.equal(P.samePrefs({ model: 'a', fast: true }, { model: 'a', speed: 'fast' }), true);
  assert.equal(P.samePrefs({ model: 'a' }, { model: 'b' }), false);
  assert.equal(P.samePrefs(null, { model: 'a' }), false);
});
