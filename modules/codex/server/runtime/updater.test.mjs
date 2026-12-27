import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 号池注册表在数据根里：先指到临时目录再载入模块，别碰真账号
const root = mkdtempSync(path.join(os.tmpdir(), 'codex-egress-test-'));
process.env.BRIDGE_DATA_ROOT = root;
const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy'];
for (const k of PROXY_KEYS) delete process.env[k];

const seen = path.join(root, 'egress.log');
const entry = path.join(root, 'entry.mjs');
// 每起一个进程，把它真继承到的代理记一行，再照常当假 app-server
writeFileSync(entry, `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(seen)}, (process.env.HTTPS_PROXY || 'direct') + '\\n');
await import(${JSON.stringify(new URL('../testing/fake-app-server.mjs', import.meta.url).href)});
`);
const win = process.platform === 'win32';
const bin = path.join(root, win ? 'codex.cmd' : 'codex');
writeFileSync(bin, win ? `@"${process.execPath}" "${entry}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${entry}" "$@"\n`);
if (!win) chmodSync(bin, 0o755);
process.env.CODEX_BIN = bin;

const { _applyProxyForTest: applyProxy } = await import('@bridge/core/runtime/net-proxy.mjs');
const { getAppServer, removeAppServer, retireAppServer, listAppServers } = await import('./instances.mjs');
const { checkCodexUpdate, startCodexAutoUpdate, watchEgress, _recycleTickForTest: tick, _resetUpdaterForTest } = await import('./updater.mjs');
const { activeFlows, startDeviceLogin, cancelLogin } = await import('../pool/login.mjs');
const { forgetResolvedCodex } = await import('./binary.mjs');
const { _setHostFactoryForTest } = await import('../pool/hosts.mjs');

const P = 'http://127.0.0.1:7897';
const launched = () => (existsSync(seen) ? readFileSync(seen, 'utf8').trim().split('\n').filter(Boolean) : []);
async function waitFor(check, ms = 10_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (check()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// 没被换：旧进程还在，也没有正在停（光比 pid 不够，pid 要等旧进程真退出才变）
async function untouched(s, pid) {
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(s.proc?.pid, pid);
  assert.equal(s.ready, true);
  assert.equal(s.stopping, null);
}
const swapped = (s, old) => waitFor(() => s.ready && s.proc?.pid !== old && launched().length === 2);
let n = 0;
async function host(t, options = {}) {
  const id = `egress-${++n}`;
  const home = path.join(root, id);
  mkdirSync(home, { recursive: true });
  applyProxy('');
  rmSync(seen, { force: true });
  const s = getAppServer(id, { home, inherit: 'pool', ...options });
  await s.ensureStarted();
  watchEgress();
  t.after(async () => { _resetUpdaterForTest(); s.turns.clear(); s.runningThreads.clear(); s.holds.clear(); s.serverRequests.clear(); await removeAppServer(id, { graceful: false }); });
  return s;
}
test.after(() => { applyProxy(''); _setHostFactoryForTest(null); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

test('进程在代理就绪前起来：代理一到就换新进程，新进程真的继承到代理', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  assert.deepEqual(launched(), ['direct']);
  applyProxy(P);
  assert.ok(await waitFor(() => s.ready && s.proc?.pid !== old && launched().length === 2));
  assert.deepEqual(launched(), ['direct', P]);
  const now = s.proc.pid;
  applyProxy(P);   // 出口没变：不折腾
  await untouched(s, now);
});

for (const [what, hold, release] of [
  ['有轮在跑', (s) => s.turns.set('t', { finish() {} }), (s) => s.turns.clear()],
  ['没人认领的轮在跑', (s) => s._handleNotification('turn/started', { threadId: 'x', turn: { id: '1' } }), (s) => s._handleNotification('turn/completed', { threadId: 'x', turn: { id: '1', status: 'completed' } })],
  ['在等用户回答提问', (s) => s.holds.set('t', {}), (s) => s.holds.clear()],
  ['审批还没回', (s) => s.serverRequests.set(1, {}), (s) => s.serverRequests.clear()],
]) test(`${what}：不打断，办完再换`, async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  hold(s);
  applyProxy(P);
  tick();
  await untouched(s, old);
  release(s);
  tick();
  assert.ok(await waitFor(() => s.ready && s.proc?.pid !== old && launched().length === 2));
  assert.equal(launched()[1], P);
});

test('忙的时候代理又变回去了：不用换', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  s.turns.set('t', { finish() {} });
  applyProxy(P);
  applyProxy('');
  s.turns.clear();
  tick();
  await untouched(s, old);
});

test('设备码登录进行中：不换，免得验证码作废', async (t) => {
  let s = null;
  const s0 = await host(t);
  _setHostFactoryForTest(() => s);
  s = s0;
  s.request = async (m) => (m === 'account/login/start' ? { loginId: 'L', verificationUrl: 'https://example.test', userCode: 'AB-12' } : {});
  const flow = await startDeviceLogin({ label: 'x' });
  // 登录流程按账号 id 记，实例 id 对上它
  s.id = flow.accountId;
  assert.equal(activeFlows().length, 1);
  const old = s.proc.pid;
  applyProxy(P);
  await untouched(s, old);
  await cancelLogin(flow.flowId);
});

test('沙箱里的进程出口按连接现取：不换', async (t) => {
  const { spawn } = await import('node:child_process');
  const s = await host(t, { launch: async () => spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) });
  const old = s.proc.pid;
  applyProxy(P);
  await untouched(s, old);
});

test('轮结束后还开着后台命令：等它关了再换', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  let open = true;
  const real = s.request.bind(s);
  s.request = async (m, ...rest) => (m === 'thread/backgroundTerminals/list' ? { data: open ? [{ processId: '1' }] : [] } : real(m, ...rest));
  s.loadedThreads.add('t');
  applyProxy(P);
  await untouched(s, old);
  open = false;
  tick();
  assert.ok(await swapped(s, old));
});

test('桌面版自己换了程序路径、又赶上代理变化：后台命令照样挡得住', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  const real = s.request.bind(s);
  s.request = async (m, ...rest) => { if (m === 'thread/backgroundTerminals/list') throw new Error('timeout'); return real(m, ...rest); };
  s.loadedThreads.add('t');
  s.binFile = path.join(root, 'old-codex');
  applyProxy(P);
  await untouched(s, old);   // 问不出来也当有
});

test('一开始停就不认旧线程：停止窗口里来的消息重新载线程，不会用到已经没了的', async (t) => {
  const s = await host(t);
  s.loadedThreads.add('spare');
  const stopping = s.stop({ graceful: true });
  assert.equal(s.loadedThreads.has('spare'), false);
  await stopping;
});

test('备用线程交出去到开跑之间占着进程', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  const mark = {};
  s.holds.set('spare', mark);   // takeSpare 交出时挂的占位
  applyProxy(P);
  await untouched(s, old);
  s.holds.delete('spare');
  tick();
  assert.ok(await swapped(s, old));
});

test('代理来回变：同一个进程 5 分钟内只换一次', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  applyProxy(P);
  assert.ok(await swapped(s, old));
  await waitFor(() => !s._swapping);
  const now = s.proc.pid;
  applyProxy('');
  await untouched(s, now);
  s._egressSwapAt -= 6 * 60_000;
  tick();
  assert.ok(await waitFor(() => s.ready && s.proc?.pid !== now && launched().length === 3));
  assert.equal(launched()[2], 'direct');
});

test('Codex 程序暂时找不到：还能用的进程不停，找到了再换', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  const elsewhere = bin.replace(/(\.cmd)?$/, '-moved$1');
  renameSync(bin, elsewhere);
  t.after(() => { if (existsSync(elsewhere)) renameSync(elsewhere, bin); });
  s.binFile = path.resolve(bin);
  applyProxy(P);
  await untouched(s, old);
  renameSync(elsewhere, bin);
  forgetResolvedCodex();
  tick();
  assert.ok(await swapped(s, old));
});

test('停的工夫里被移出实例表：不再替它起', async (t) => {
  const s = await host(t);
  const real = s.stop.bind(s);
  s.stop = async (o) => { const p = real(o); retireAppServer(s.id); return p; };
  applyProxy(P);
  assert.ok(await waitFor(() => !s.proc && !s._swapping));
  assert.ok(!listAppServers().includes(s));
  assert.equal(launched().length, 1);
});

test('程序升级照旧：忙的等跑完，全换完才清旧版本', async (t) => {
  const s = await host(t);
  const old = s.proc.pid;
  const pruned = [];
  s.turns.set('t', { finish() {} });
  startCodexAutoUpdate({ updateCodexCli: async () => ({ version: '9.9.9' }), pruneCodexCli: (keep) => pruned.push(keep) });
  s.binFile = path.join(root, 'old-codex');
  await checkCodexUpdate();
  await untouched(s, old);
  assert.equal(pruned.length, 0);
  s.turns.clear();
  tick();
  assert.ok(await swapped(s, old));
  await waitFor(() => !s._swapping);
  tick();
  assert.equal(pruned.length, 1);
  applyProxy(P);   // 代理变化不该触发清理
  await waitFor(() => launched().length === 3);
  await waitFor(() => !s._swapping);
  tick();
  assert.equal(pruned.length, 1);
});
