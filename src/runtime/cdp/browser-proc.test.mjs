// 自己拉起的浏览器进程：启动器正常退出不算失败、失败出口都要收尸、接管后看连接判活、沙箱里不信配置档里的端口文件。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DIR, WS_PATH, world } from './testing/fake-browser.mjs';
import { browserEnv, BrowserProc, readPortFile, startBrowser } from './browser-proc.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function relaunched(extra) {
  const w = world(extra);
  setTimeout(() => w.child.exit(0), 30);
  setTimeout(() => w.listen(), 200);
  const proc = await startBrowser(w.options);
  proc.onExit(() => { w.exits++; });
  return { w, proc };
}

test('启动器先以 0 退出、端口随后才出现：接管那个浏览器', async () => {
  const { w, proc } = await relaunched();
  assert.equal(proc.adopted, true);
  assert.equal(proc.alive, true);
  assert.equal(proc.port, 5001);
  assert.equal(proc.pid, 7777, '进程号要问浏览器自己，不能是启动器的');
  assert.deepEqual(w.reaped, []);
  await proc.close();
  assert.deepEqual(w.reaped, [DIR], '接管来的浏览器，收尾按配置档目录核一遍');
});

test('非 0 退出当场失败，并且按配置档目录收过', async () => {
  const w = world();
  setTimeout(() => w.child.exit(21), 20);
  const t = Date.now();
  await assert.rejects(startBrowser(w.options), /退出码 21/);
  assert.ok(Date.now() - t < 500, '不该再等端口');
  assert.deepEqual(w.reaped, [DIR]);
});

test('以 0 退出但端口始终没来：宽限到点就失败，不等满启动时限，也收过', async () => {
  const w = world();
  setTimeout(() => w.child.exit(0), 20);
  const t = Date.now();
  await assert.rejects(startBrowser(w.options), /暴露调试端口前已退出/);
  const took = Date.now() - t;
  assert.ok(took >= 500 && took < 2000, `应在宽限（600ms）附近放弃，实际 ${took}ms`);
  assert.deepEqual(w.reaped, [DIR]);
});

test('进程没退、端口也不来：超时失败，进程杀掉、目录收过、临时目录删掉', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-proc-test-'));
  const w = world();
  await assert.rejects(startBrowser({ ...w.options, tmp, timeoutMs: 300 }), /超时/);
  assert.equal(w.child.kills, 1);
  assert.deepEqual(w.reaped, [DIR]);
  assert.equal(fs.existsSync(tmp), false);
});

test('程序根本起不来：报出原因', async () => {
  const w = world();
  w.child.pid = undefined;
  setImmediate(() => w.child.emit('error', new Error('ENOENT')));
  await assert.rejects(startBrowser(w.options), /浏览器启动失败：ENOENT/);
});

test('接管后连接断了、端口也不应答：立刻不算活着，退出回调恰好叫一次', async () => {
  const { w, proc } = await relaunched();
  w.up = false;
  w.sockets.at(-1).close();
  await wait(5);
  assert.equal(proc.alive, false);
  await wait(50);
  assert.equal(w.exits, 1);
  assert.deepEqual(w.reaped, [DIR], '根进程没了，子进程可能还挂着');
  await proc.close();
  assert.equal(w.exits, 1);
});

test('接管后只是连接断了、浏览器还在：重新连上，不当成退出', async () => {
  const { w, proc } = await relaunched();
  w.sockets.at(-1).close();
  await wait(60);
  assert.equal(proc.alive, true);
  assert.equal(w.exits, 0);
  assert.deepEqual(w.reaped, []);
  await proc.close();
});

test('端口已经换了主人：不连过去，当浏览器已退出', async () => {
  const { w, proc } = await relaunched();
  w.wsPath = '/devtools/browser/someone-else';
  const sockets = w.sockets.length;
  w.sockets.at(-1).close();
  await wait(60);
  assert.equal(proc.alive, false);
  assert.equal(w.sockets.length, sockets);
});

test('端口文件是上一代留下的：端口上应答的不是写它的那个浏览器，就继续等', async () => {
  const w = world();
  w.listen();
  w.wsPath = '/devtools/browser/someone-else';
  setTimeout(() => { w.wsPath = WS_PATH; }, 250);
  const t = Date.now();
  const proc = await startBrowser(w.options);
  assert.ok(Date.now() - t >= 200);
  await proc.close();
});

test('close 重入只做一遍；没被接管、自己体面退出的不必再按目录收', async () => {
  const w = world();
  w.listen();
  const proc = await startBrowser(w.options);
  assert.equal(proc.adopted, false);
  await Promise.all([proc.close(), proc.close()]);
  await proc.close();
  assert.equal(w.sockets.flatMap((s) => s.sent).filter((m) => m === 'Browser.close').length, 1);
  assert.equal(w.child.kills, 0);
  assert.deepEqual(w.reaped, []);
});

test('浏览器意外退出：先收残留再宣布；之后 close 只删临时目录', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-proc-test-'));
  const w = world();
  w.listen();
  const proc = await startBrowser({ ...w.options, tmp });
  w.up = false;
  w.child.exit(5);
  assert.equal(proc.alive, false);
  await new Promise((r) => proc.onExit(r));
  await proc.close();
  assert.deepEqual(w.reaped, [DIR], '宣布退出之后同一个目录可能已经有新的浏览器，不许再按目录收');
  assert.equal(fs.existsSync(tmp), false);
});

test('启动途中 close：不留进程，启动以失败告终', async () => {
  const w = world();
  const proc = new BrowserProc(w.options);
  const started = assert.rejects(proc.start(), /启动途中被关闭/);
  await wait(20);
  await proc.close();
  await started;
  assert.equal(w.child.kills, 1);
  assert.deepEqual(w.reaped, [DIR]);
});

test('killSync：连接还在才按进程号杀，连接断了号可能已经是别人的，改按配置档收', async () => {
  const a = await relaunched();
  a.proc.killSync();
  assert.deepEqual(a.w.killed, [7777]);
  const b = await relaunched({ reap: () => new Promise(() => {}) });
  b.w.up = false;
  b.w.sockets.at(-1).close();
  await wait(30);
  b.proc.killSync();
  assert.deepEqual(b.w.killed, []);
  assert.deepEqual(b.w.reaped, [DIR]);
});

test('沙箱里的浏览器：只认指定端口，配置档里的端口文件一眼不看，不按命令行收，也不信它报的进程号', async () => {
  let reads = 0, released = 0;
  const w = world({ readPort: () => { reads++; return { port: 6666, wsPath: WS_PATH }; }, spawn: () => assert.fail('进程由沙箱起') });
  w.up = true;
  const proc = await startBrowser({ ...w.options, boxed: { child: w.child, port: 5002, release: () => { released++; } } });
  assert.equal(reads, 0);
  assert.equal(proc.port, 5002);
  assert.equal(proc.pid, 0);
  assert.equal(released, 0);
  await proc.close();
  assert.ok(w.asked.every((p) => p === 5002));
  assert.deepEqual([w.reaped, w.killed, released], [[], [], 1]);
});

test('沙箱里的浏览器起不来：端口还回去，不按命令行收', async () => {
  let released = 0;
  const w = world();
  setTimeout(() => w.child.exit(1), 20);
  await assert.rejects(startBrowser({ ...w.options, boxed: { child: w.child, port: 5002, release: () => { released++; } } }), /退出码 1/);
  assert.deepEqual([w.reaped, released], [[], 1]);
});

test('端口文件：没写完、被占用、不是端口，都当还没好', () => {
  const read = (text) => readPortFile(DIR, () => text);
  assert.equal(read(''), null);
  assert.equal(read('639'), null, '还没换行就可能只写了一半');
  assert.equal(read('0\n/x'), null);
  assert.equal(read('99999\n/x'), null);
  assert.equal(read('abc\n/x'), null);
  assert.equal(readPortFile(DIR, () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }), null);
  assert.deepEqual(read(`63907\n${WS_PATH}`), { port: 63907, wsPath: WS_PATH });
});

test('传给浏览器的环境不带兼容层变量，大小写怎么写都算；别的原样', () => {
  assert.deepEqual(browserEnv({ __compat_layer: 'x', __COMPAT_LAYER: 'y', PATH: 'p' }), { PATH: 'p' });
});
