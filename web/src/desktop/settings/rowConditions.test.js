import test from 'node:test';
import assert from 'node:assert/strict';
import { connectRows, deviceRows, findable } from './rowConditions.js';

// 用真的 nativeDesktop.js 判断：它在模块顶层取 window.BridgeDesktop、结果记在模块里，所以每种壳各载入一份
async function serverLocalWith(bridgeDesktop) {
  globalThis.window = { BridgeDesktop: bridgeDesktop };
  try { return (await import('../../lib/nativeDesktop.js?case=' + Math.random())).serverOnThisMachine(); }
  finally { delete globalThis.window; }
}
const shell = (isLocal) => ({ serverProcess: {}, connection: { isLocal: () => isLocal } });
const base = { hasProcess: true, hasSetup: true, prefs: { managed: true, confirmQuit: true, keepOnline: false }, adminOk: true, signedIn: true };

test('客户端连着远端服务器：本机服务器整组不出现（status 仍回 own / 在跑）', async () => {
  const serverLocal = await serverLocalWith(shell(false));
  assert.equal(serverLocal, false);
  const r = connectRows({ ...base, serverLocal, health: 'up' });
  assert.deepEqual([r.srvproc, r.quitconfirm, r.keeponline, r.srvaccess], [false, false, false, false]);
  assert.equal(r.srvadmin, true);   // 远端开着远程管理时，管理台入口与本机无关
  assert.equal(r.lines, true);
});

test('服务器装在本机但停着：运行状态仍在（要靠它启动），管理台入口收起', async () => {
  const serverLocal = await serverLocalWith(shell(true));
  assert.equal(serverLocal, true);
  const r = connectRows({ ...base, serverLocal, health: 'down' });
  assert.deepEqual([r.srvproc, r.quitconfirm, r.keeponline, r.srvaccess], [true, true, true, true]);
  assert.deepEqual([r.srvadmin, r.lines], [false, false]);   // 线路管理开的也是管理台
});

test('没有 isLocal 的老壳只会连本机：本机服务器仍在；没有进程桥的壳不出', async () => {
  const serverLocal = await serverLocalWith({ serverProcess: {} });
  assert.equal(connectRows({ ...base, serverLocal }).srvproc, true);
  assert.equal(connectRows({ ...base, serverLocal, hasProcess: false }).srvproc, false);
});

test('附着的本机工程（不归壳托管）与老壳：只有运行状态', () => {
  const r = connectRows({ ...base, serverLocal: true, prefs: { managed: false, confirmQuit: true, keepOnline: true } });
  assert.deepEqual([r.srvproc, r.quitconfirm, r.keeponline, r.srvaccess], [true, false, false, false]);
  const old = connectRows({ ...base, serverLocal: true, hasSetup: false, prefs: { managed: true } });
  assert.deepEqual([old.quitconfirm, old.keeponline, old.srvaccess], [false, false, false]);
  assert.equal(connectRows({ ...base, serverLocal: true, prefs: null }).quitconfirm, false);
});

test('公网地址、扫码连接、服务器更新各按自己的条件', () => {
  const none = connectRows({ serverLocal: false });
  assert.deepEqual([none.public, none.pairconnect, none.srvadmin, none['server-update'], none['auto-update']], [false, false, false, false, false]);
  const r = connectRows({ serverLocal: false, publicOrigin: 'https://a.example', signedIn: true, serverUpdate: true, silentUpdate: true });
  assert.deepEqual([r.public, r.pairconnect, r['server-update'], r['auto-update']], [true, true, true, true]);
  assert.equal(connectRows({ serverLocal: true, serverUpdate: true, silentUpdate: true })['server-update'], false);
});

test('此电脑各行随档位与客户端能力增减', () => {
  const pc = { supported: true, canOptions: true, canInstallExtension: true };
  assert.deepEqual(deviceRows({ ...pc, mode: 'control' }), { 'dv-tier': true, 'dv-scope': true, 'dv-pointer': true, 'dv-esc': true, 'dv-web-bridge': true });
  const observe = deviceRows({ ...pc, mode: 'observe' });
  assert.deepEqual([observe['dv-scope'], observe['dv-pointer']], [false, true]);
  assert.equal(deviceRows({ ...pc, mode: 'off' })['dv-esc'], false);
  assert.ok(Object.values(deviceRows({ ...pc, supported: false, mode: 'control' })).every((v) => v === false));
});

test('搜索只给点得进去的条目', () => {
  const cx = { sections: ['connect', 'shortcuts'], rows: { srvproc: false, public: true }, shortcuts: ['quick-ask'] };
  const ok = (sec, id) => findable({ sec, id }, cx);
  assert.equal(ok('devices', 'dv-forward'), false);    // 分区不在侧栏：会被弹回
  assert.equal(ok('account', 'usage'), true);           // 账户不在侧栏分组里，恒可达
  assert.equal(ok('connect', 'srvproc'), false);
  assert.equal(ok('connect', 'public'), true);
  assert.equal(ok('connect', 'addr'), true);            // 没登记条件的行恒在
  assert.equal(ok('shortcuts', 'sc-quick-ask'), true);
  assert.equal(ok('shortcuts', 'sc-stop-local-pc'), false);
});
