// 假桥要像真的客户端：方法齐、旧客户端那一档缺的恰好是界面判断的那几样。
// 界面判断能力的写法照《设置页搬迁施工单》3.12 的表，这里逐条抄成断言。
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_CAPS, createMockBridge } from './mockBridge.js';

const has = {
  'desktop.shortcuts': (b) => !!b.shortcuts,
  'desktop.autostart': (b) => !!b.autostart,
  'desktop.updates': (b) => !!b.updates,
  'desktop.localPc': (b) => !!b.localPc,
  'desktop.localPcOptions': (b) => typeof b.localPc?.setOptions === 'function',
  'desktop.webBridge': (b) => typeof b.localPc?.installBrowserExtension === 'function',
  'desktop.deviceRefresh': (b) => typeof b.device?.refresh === 'function',
  'desktop.serverProcess': (b) => !!b.serverProcess,
  'desktop.serverSetup': (b) => typeof b.serverSetup?.open === 'function',
  'desktop.connection': (b) => typeof b.connection?.set === 'function',
  'desktop.notify': (b) => typeof b.agent?.setNotify === 'function' && typeof b.agent?.onState === 'function',
};
const capsOf = (spec) => { const { bridge } = createMockBridge(spec); return Object.keys(has).filter((k) => has[k](bridge)); };
const ALL = Object.keys(has);

test('新客户端样样都有；旧客户端一样也没有', () => {
  assert.deepEqual(Object.keys(CLIENT_CAPS), ALL);
  assert.deepEqual(capsOf(''), ALL);
  assert.deepEqual(capsOf('old'), []);
});

test('逐个去掉：只少那一项，别的都在', () => {
  for (const cap of ALL) {
    // 整个 localPc 没了，挂在它上面的两项自然也没有
    const gone = cap === 'desktop.localPc' ? ['desktop.localPc', 'desktop.localPcOptions', 'desktop.webBridge'] : [cap];
    assert.deepEqual(capsOf('-' + cap), ALL.filter((k) => !gone.includes(k)), cap);
  }
});

test('去掉的能力，状态里也不带它的字段', async () => {
  const s = await createMockBridge('-desktop.localPcOptions,-desktop.webBridge').bridge.localPc.state();
  assert.ok(!('options' in s) && !('apps' in s) && !('webBridge' in s));
  assert.equal(s.mode, 'observe');
});

test('连着别处的服务器、连着本机工程、服务器停着', async () => {
  const far = createMockBridge('remote').bridge, dev = createMockBridge('attach').bridge, down = createMockBridge('down').bridge;
  assert.equal(far.connection.isLocal(), false);
  assert.equal((await far.serverProcess.prefs()).managed, false);
  assert.equal(dev.connection.isLocal(), true);
  assert.ok(!dev.updates && !dev.autostart);
  assert.equal((await dev.serverProcess.action('tunnel', 'restart')).ok, true);
  assert.equal((await down.serverProcess.status()).health, 'down');
  assert.equal((await far.serverProcess.action('tunnel', 'restart')).ok, false);
});

test('写操作改得动状态、记得下来、推得出去', async () => {
  const { bridge: b, calls, push } = createMockBridge('');
  const seen = [];
  b.serverProcess.onHealth((s) => seen.push(s.health));
  b.updates.onState((s) => seen.push(s.state));
  const off = b.agent.onState((s) => seen.push('notify ' + s.notify));
  assert.equal((await b.serverProcess.setPrefs({ confirmQuit: false })).confirmQuit, false);
  assert.equal((await b.serverProcess.prefs()).confirmQuit, false);
  await b.serverProcess.action('server', 'stop');
  await b.runtime.restart();
  push('updates', { state: 'ready' });
  assert.equal((await b.updates.install()).waiting, true);
  assert.equal(b.updates.state().state, 'waiting-idle');
  assert.equal((await b.updates.cancelWait()).ok, true);
  await b.updates.install({ mode: 'now' });
  assert.equal((await b.updates.cancelWait()).ok, false);
  push('agent', { notify: false });
  off();
  push('agent', { notify: true });
  assert.deepEqual(seen, ['down', 'up', 'ready', 'waiting-idle', 'ready', 'handing-off', 'notify false']);
  assert.deepEqual(calls.map((c) => c[0]), ['serverProcess.setPrefs', 'serverProcess.action', 'runtime.restart', 'updates.install', 'updates.cancelWait', 'updates.install', 'updates.cancelWait']);
});

test('快捷键：改、停用、单条恢复、撞在一起、被占用、没有修饰键，和客户端一样', async () => {
  const { shortcuts: k } = createMockBridge('').bridge;
  const of = (s, id) => s.items.find((x) => x.id === id);
  let s = (await k.set('new-session', 'Control+Alt+B')).state;
  assert.deepEqual([of(s, 'new-session').duplicate, of(s, 'toggle-window').duplicate, of(s, 'new-session').isDefault], [true, true, false]);
  s = (await k.set('new-session', null)).state;
  assert.deepEqual([of(s, 'new-session').duplicate, of(s, 'new-session').isDefault], [false, true]);
  assert.equal(of((await k.set('quick-ask', '')).state, 'quick-ask').enabled, false);
  assert.ok(of((await k.set('quick-ask', 'Control+Alt+A')).state, 'quick-ask').failure);
  assert.equal((await k.set('quick-ask', 'F5')).ok, false);
  assert.ok((await k.reset()).items.every((x) => x.isDefault && !x.failure));
});

test('回包是副本，改了不影响桥里的状态', async () => {
  const { bridge: b } = createMockBridge('control');
  (await b.localPc.state()).options.scope = 'x';
  assert.equal((await b.localPc.state()).options.scope, 'apps');
});
