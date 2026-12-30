// 页内下载的入口：提示、交给谁存、在途时不让整页刷新。
// save.js、staleGuard.js 与 download/ 用原件；壳的能力、原生下载器、提示条换成桩（记下调用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'page-download-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'lib', 'download'), { recursive: true });
mkdirSync(join(dir, 'lib', 'files'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
for (const f of ['index.js', 'withToast.js', 'fetchVerified.js']) cpSync(join(here, f), join(dir, 'lib', 'download', f));
for (const f of ['save.js', 'staleGuard.js']) cpSync(join(here, '..', f), join(dir, 'lib', f));
const STUBS = {
  'nativeDesktop.js': `const W = globalThis.__world;
export const shellNeedsPageDownload = () => W.unguarded;
export const hasNativeSaveAs = () => W.desktop;
export const serverOnThisMachine = () => false;
export const nativeSaveAs = async (p) => { W.log.push(['壳另存为', p.url, p.name]); return { ok: true }; };`,
  'downloads.svelte.js': `const W = globalThis.__world;
export const hasNativeDownload = () => W.apk;
export const startDownload = (p) => { W.log.push(['app 下载器', p.name]); return true; };`,
  'toast.svelte.js': 'export const showToast = (text, kind) => { globalThis.__world.log.push([kind === "err" ? "红字" : "提示", text]); };',
  'i18n.js': "export const t = (s, v = {}) => s.replace(/\\{(\\w+)\\}/g, (m, k) => v[k] ?? m);",
  'files/common.js': 'export const fmtSize = (n) => n + " B";',
};
for (const [f, src] of Object.entries(STUBS)) writeFileSync(join(dir, 'lib', f), src);

const W = globalThis.__world = { unguarded: true, desktop: true, apk: false, log: [], fetches: 0 };
// 存完一分钟后才回收 Blob 地址，不能让这个定时器拖住测试进程
const later = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const id = later(fn, ms, ...a); if (ms >= 60_000) id.unref?.(); return id; };
let reloads = 0;
globalThis.location = { href: 'http://bridge.test/', origin: 'http://bridge.test', reload() { reloads += 1; } };
globalThis.document = {
  body: { appendChild() {} },
  createElement: () => ({ click() { W.log.push(['<a download>', /^blob:/.test(this.href) ? 'blob' : this.href, this.download || '']); }, remove() {} }),
};
const load = (f) => import(pathToFileURL(join(dir, 'lib', f)).href);
const S = await load('save.js');
const G = await load('staleGuard.js');

const DATA = new Uint8Array(100).fill(7);
/** 每次请求依次用 steps 里的一步，用完了重复最后一步 */
function serve(...steps) {
  W.log.length = 0; W.fetches = 0; reloads = 0;
  Object.assign(W, { unguarded: true, desktop: true, apk: false });
  globalThis.fetch = async (url, init) => steps[Math.min(W.fetches++, steps.length - 1)](new Headers(init.headers));
}
const from = (h) => Number(/^bytes=(\d+)/.exec(h.get('range'))[1]);
const part = (body, h) => new Response(body, { status: 206, headers: { ETag: '"a"', 'Content-Range': `bytes ${from(h)}-99/100` } });
const whole = (h) => part(DATA.slice(from(h)), h);
const cutAt = (n) => (h) => part(DATA.slice(from(h), from(h) + n), h);
const zipStream = () => new Response(DATA, { status: 200 });
const click = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

test('断线重连时说明正在重连；连着断几次也只提示一次', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const beat = setImmediate(function run() { t.mock.timers.tick(500); globalThis.__beat = setImmediate(run); });
  try {
    serve(cutAt(10), cutAt(10), whole);
    await S.saveToDisk({ url: '/api/file?path=a.bin', name: 'a.bin' });
  } finally { clearImmediate(beat); clearImmediate(globalThis.__beat); }
  assert.deepEqual(W.log, [['提示', '开始下载 a.bin'], ['提示', '网络不稳定，正在重新连接…'], ['<a download>', 'blob', 'a.bin']]);
});

test('页内下载在途时，换版引起的整页刷新要让路；下完恢复', async () => {
  let answer;
  serve((h) => new Promise((r) => { answer = () => r(whole(h)); }));
  const p = S.saveToDisk({ url: '/api/file?path=b.bin', name: 'b.bin' });
  await new Promise((r) => setTimeout(r, 5));
  const stale = new Error('Failed to fetch dynamically imported module: /app/x.js');
  assert.equal(G.recoverStaleChunk(stale), false, '没接管：错误交回调用方自己的错误态');
  assert.equal(G.reloadPending(), false);
  answer(); await p;
  assert.equal(reloads, 0);
  assert.equal(G.recoverStaleChunk(stale), true);
  assert.equal(reloads, 1);
});

test('下载失败后也不再拦着刷新', async () => {
  globalThis.sessionStorage = { getItem: () => null, setItem() {} };
  serve(() => new Response('', { status: 404 }));
  await S.saveToDisk({ url: '/api/file?path=c.bin', name: 'c.bin' });
  assert.deepEqual(W.log.at(-1), ['红字', '下载失败：文件不存在或已被移动']);
  assert.equal(G.reloadForNewBuild(), true);
});

test('现打包的压缩包说不出总长：直接交给壳，不先取一遍，仍请用户核对', async () => {
  serve(zipStream);
  await S.saveToDisk({ url: '/api/artifact?name=d.zip', name: 'd.zip', unsized: true });
  assert.equal(W.fetches, 0, '取一次就要服务端打包一次');
  assert.deepEqual(W.log, [
    ['提示', '无法获取文件大小，已改由客户端直接下载，完成后请核对内容是否完整'],
    ['壳另存为', 'http://bridge.test/api/artifact?name=d.zip', 'd.zip'],
  ]);
  serve(zipStream);
  W.unguarded = false;
  await S.saveToDisk({ url: '/api/artifact?name=d.zip', name: 'd.zip', unsized: true });
  assert.deepEqual(W.log.map((x) => x[0]), ['壳另存为'], '壳有看护就不用请用户核对');
});

test('saveInPage 只在没有下载看护的壳里接管，其余端原样放行', async () => {
  serve(whole);
  const e = click();
  assert.equal(S.saveInPage({ url: '/api/agy/artifact?path=v.mp4', name: 'v.mp4' }, e), true);
  assert.equal(e.prevented, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(W.log.at(-1), ['<a download>', 'blob', 'v.mp4']);

  for (const world of [{ unguarded: false, desktop: true }, { unguarded: false, desktop: false }, { unguarded: false, desktop: false, apk: true }]) {
    serve(whole);
    Object.assign(W, world);
    const e2 = click();
    assert.equal(S.saveInPage({ url: '/api/agy/artifact?path=v.mp4', name: 'v.mp4' }, e2), false);
    assert.equal(e2.prevented, false);
    assert.deepEqual([W.log.length, W.fetches], [0, 0]);
  }
  serve(whole);
  assert.equal(S.saveInPage({ url: 'data:image/png;base64,AA==', name: 'x.png' }), false, '不走网络的地址没有截断这回事');
});
