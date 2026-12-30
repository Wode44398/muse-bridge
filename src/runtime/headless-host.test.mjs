// 共享宿主的登记：收尾会按配置档目录收进程，所以同一个目录的新旧两代不能交叠。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { world } from './cdp/testing/fake-browser.mjs';
import { _hosts, acquireHeadlessHost, hostsUnderClosed } from './headless-host.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-host-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function running(extra) {
  const w = world(extra);
  w.listen();
  w.opts = { browserPath: 'msedge.exe', args: [], deps: w.deps };
  return w;
}

test('旧宿主还在收尾时再要同一个配置档：等它收完才起新的', async (t) => {
  const dir = profile(t);
  const order = [];
  // 旧的这个是接管来的，而且不理会退出请求：收尾要靠按目录收
  const a = running({ reap: async () => { order.push('旧的开始收'); await wait(80); a.quit(); order.push('旧的收完'); return 1; } });
  const first = await acquireHeadlessHost(dir, a.opts);
  a.child.exit(0);
  await wait(10);
  assert.equal(first.alive, true);
  void first.release();
  const b = running();
  const spawnB = b.deps.spawn;
  b.deps.spawn = (...x) => { order.push('新的起'); return spawnB(...x); };
  const second = await acquireHeadlessHost(dir, b.opts);
  assert.deepEqual(order, ['旧的开始收', '旧的收完', '新的起']);
  assert.equal(second.alive, true);
  await second.release();
  assert.equal(_hosts.size, 0);
});

test('旧宿主意外退出、新宿主已经起来：迟到的 release 不碰新宿主', async (t) => {
  const dir = profile(t);
  const a = running();
  const first = await acquireHeadlessHost(dir, a.opts);
  a.up = false;
  a.child.exit(5);
  assert.equal(first.alive, false);
  const b = running();
  const second = await acquireHeadlessHost(dir, b.opts);
  const reaped = a.reaped.length;
  await first.release();
  assert.equal(a.reaped.length, reaped, '这时按目录收，收到的是新宿主');
  assert.equal(second.alive, true);
  assert.equal(_hosts.size, 1);
  await second.release();
});

test('等某个目录下的宿主退出：正在收尾的也要等', async (t) => {
  const dir = profile(t);
  let done = false;
  const a = running({ reap: async () => { await wait(80); a.quit(); done = true; return 1; } });
  const lease = await acquireHeadlessHost(dir, a.opts);
  a.child.exit(0);
  await wait(10);
  void lease.release();
  await hostsUnderClosed(dir);
  assert.equal(done, true);
});

const lock = (dir) => fs.writeFileSync(path.join(dir, process.platform === 'win32' ? 'lockfile' : 'SingletonLock'), '');

test('配置档被联系不上的旧浏览器占着：先按目录收掉再起；没人占着就不去查进程', async (t) => {
  const order = [];
  const start = async (dir) => {
    order.length = 0;
    const w = running({ reap: async (d) => { order.push(d === dir ? '收' : '收错了目录'); return 1; } });
    const spawn = w.deps.spawn;
    w.deps.spawn = (...x) => { order.push('起'); return spawn(...x); };
    const lease = await acquireHeadlessHost(dir, w.opts);
    const seen = [...order];
    await lease.release();
    return seen;
  };
  assert.deepEqual(await start(profile(t)), ['起']);
  const held = profile(t);
  lock(held);
  assert.deepEqual(await start(held), ['收', '起']);
});

test('旧端口上应答的是别的浏览器，或者认不出是谁：不请它退出，只按目录收占着配置档的', async (t) => {
  let asked = 0;
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/MINE` })));
  // 请它退出才会来连浏览器级端点；请过之后它就不再应答
  server.on('upgrade', (_req, socket) => { asked++; socket.destroy(); server.close(); server.closeAllConnections(); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const against = async (id) => {
    const dir = profile(t);
    lock(dir);
    fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), `${server.address().port}\n${id}`);
    let reaped = 0;
    const w = running({ reap: async () => { reaped++; return 1; } });
    const lease = await acquireHeadlessHost(dir, w.opts);
    const seen = [asked, reaped];
    await lease.release();
    return seen;
  };
  assert.deepEqual(await against('/devtools/browser/OLD'), [0, 1]);
  assert.deepEqual(await against(''), [0, 1]);
  assert.deepEqual(await against('/devtools/browser/MINE'), [1, 0], '自己退出的不硬收，Cookie 还在落盘');
});
