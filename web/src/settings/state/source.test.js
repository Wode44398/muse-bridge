// 一个接口在本机的一份：读的途中写成了，读回来的旧样子不能盖上去
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url)), svelte = dirname(createRequire(join(here, '..', '..', '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(svelte, 'src', ...p)).href;
const { compileModule } = await import(url('compiler', 'index.js'));
const dir = mkdtempSync(join(tmpdir(), 'source-test-')); after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
writeFileSync(join(dir, 'stub.js'), readFileSync(join(here, '..', '..', 'lib', 'latestRead.js'), 'utf8') + 'export const ui = { offline: false }; let who = "甲"; export const whoKey = () => who; export const become = (x) => { who = x; }; export const checkLogin = () => {};');
writeFileSync(join(dir, 'source.js'), compileModule(readFileSync(join(here, 'source.svelte.js'), 'utf8'), { filename: 'source.svelte.js', generate: 'client' }).js.code
  .replace(/from\s+['"]svelte\/internal\/client['"]/g, `from '${url('internal', 'client', 'index.js')}'`).replace(/import\s+['"]svelte\/[^'"]+['"];?/g, '').replace(/from\s+['"]\.\.\/[^'"]+['"]/g, "from './stub.js'"));
const { createSource } = await import(pathToFileURL(join(dir, 'source.js')).href), S = await import(pathToFileURL(join(dir, 'stub.js')).href);
/** 一次次手动放行的接口 */
const wire = () => { const calls = []; return { calls, get: () => new Promise((done, fail) => { calls.push({ done, fail }); }) }; };
const beat = () => new Promise((r) => setTimeout(r));

test('读的途中写成了：手上留新的，随后的重读另发一次', async () => {
  const w = wire(), s = createSource(w.get), first = s.read();
  s.put(['写成的']); const again = s.read(true);
  w.calls[0].done(['写之前的']); assert.equal(await first, true); assert.deepEqual(s.value, ['写成的']);
  await beat(); assert.equal(w.calls.length, 2);
  w.calls[1].done(['服务器上的']); assert.equal(await again, true); assert.deepEqual(s.value, ['服务器上的']);
});

test('读失败留着旧的、标旧数据；没有这一项是 null；换了人不露上一个人的', async () => {
  const w = wire(), s = createSource(w.get);
  let p = s.read(); w.calls[0].done(['甲的']); await p; assert.deepEqual([s.value, s.load], [['甲的'], 'ready']);
  p = s.read(true); await beat(); w.calls[1].fail(new TypeError('断网')); assert.equal(await p, false); assert.deepEqual([s.value, s.load], [['甲的'], 'stale']);
  p = s.read(true); await beat(); w.calls[2].fail(Object.assign(new Error('x'), { status: 404 })); assert.equal(await p, true); assert.deepEqual([s.value, s.load], [null, 'ready']);
  S.become('乙'); assert.deepEqual([s.value, s.load], [undefined, 'idle']); S.become('甲');
});

test('代理页、登录页回的是一段网页：算没读到，不能画成空的', async () => {
  const w = wire(), s = createSource(w.get), p = s.read();
  w.calls[0].done('<html>请登录</html>'); assert.equal(await p, false); assert.deepEqual([s.value, s.load], [undefined, 'failed']);
});
