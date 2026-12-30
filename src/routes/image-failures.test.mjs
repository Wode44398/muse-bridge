// 图片没读成的记账：图坏了的一直记着；超时、解码不可用这类未必是图的问题，不写进磁盘缓存，过几分钟再试。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-image-failures-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'data');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 解码换成桩：文件名就是它的结局
const calls = (globalThis.__imageCalls = []);
const stub = 'data:text/javascript,' + encodeURIComponent(`
const act = async (input) => {
  const name = input.replace(/^.*[\\\\/]/, '').replace(/\\..*$/, '');
  globalThis.__imageCalls.push(name);
  if (name.startsWith('IMAGE_')) throw Object.assign(new Error(name), { code: name });
  return { width: 40, height: 30 };
};
export const imageMetadata = act, renderImage = act;
export const maybeTransient = (e) => e?.code === 'IMAGE_TIMEOUT' || e?.code === 'IMAGE_UNAVAILABLE';`);
const hooks = registerHooks({
  resolve: (s, ctx, next) => (s.endsWith('/image-pool.mjs') ? { url: stub, shortCircuit: true } : next(s, ctx)),
});
const { handleFilesMeta } = await import('./file-meta.mjs');
const { imageThumb } = await import('./file-preview.mjs');
hooks.deregister();

const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws);
const NAMES = ['IMAGE_DECODE', 'IMAGE_CRASHED', 'IMAGE_TIMEOUT', 'IMAGE_UNAVAILABLE', 'good'];
for (const n of NAMES) fs.writeFileSync(path.join(ws, n + '.jpg'), n);

async function meta() {
  const res = { writeHead() { return res; }, end(body) { res.body = body; } };
  await handleFilesMeta({ headers: {} }, res, new URL('http://x/api/files/meta?path=&ws=' + encodeURIComponent(ws)), () => ({ kind: 'admin' }));
  return JSON.parse(res.body);
}

test('宽高：只有图坏了的才落盘；其余的不反复读，前端也不用一直等，过几分钟再试', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const first = await meta();
  assert.deepEqual(first, { path: '', items: { 'good.jpg': { w: 40, h: 30 } }, pending: 0 });
  assert.equal(calls.length, 5);
  await meta();
  assert.equal(calls.length, 5);
  const file = path.join(process.env.BRIDGE_DATA_ROOT, 'thumb-cache', 'meta-v1.json');
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
  const saved = Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).map((k) => path.basename(k.split('|')[0], '.jpg'));
  assert.deepEqual(saved.sort(), ['IMAGE_DECODE', 'good']);
  t.mock.timers.tick(6 * 60_000);
  calls.length = 0;
  await meta();
  assert.deepEqual(calls.sort(), ['IMAGE_CRASHED', 'IMAGE_TIMEOUT', 'IMAGE_UNAVAILABLE']);
});

test('缩略图：坏图记到重启；超时与不可用过几分钟再试', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const all = async () => { calls.length = 0; for (const n of NAMES.slice(0, 4)) { const f = path.join(ws, n + '.jpg'); assert.equal(await imageThumb(f, fs.statSync(f)), null); } return [...calls]; };
  assert.equal((await all()).length, 4);
  assert.deepEqual(await all(), []);
  t.mock.timers.tick(6 * 60_000);
  assert.deepEqual(await all(), ['IMAGE_TIMEOUT', 'IMAGE_UNAVAILABLE']);
});
