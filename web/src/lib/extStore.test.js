// 技能与连接器的市场：读的途中切了范围，要按新范围再读一次，「已添加」是按范围标的
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'ext-store-test-')); after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
writeFileSync(join(dir, 'api.js'), 'export const api = { get: null };');
writeFileSync(join(dir, 'i18n.js'), 'export const t = (s) => s; export const tr = (s) => s;');
for (const f of ['extStore.svelte.js', 'latestRead.js']) cpSync(fileURLToPath(new URL('./' + f, import.meta.url)), join(dir, f));
globalThis.$state = (v) => v; globalThis.$state.raw = (v) => v; globalThis.$derived = (v) => v;
const { api } = await import(pathToFileURL(join(dir, 'api.js')).href);
const { ExtStore } = await import(pathToFileURL(join(dir, 'extStore.svelte.js')).href);

for (const broken of [false, true]) test(broken ? '按旧范围的那次断了：不报错，按新范围再读' : '按旧范围读到的不采用，按新范围再读', async () => {
  const asks = [], wait = []; let first = true;
  api.get = (url) => { asks.push(new URL(url, 'http://x').searchParams.get('scope')); if (!first) return Promise.resolve({ of: asks.at(-1) }); first = false; return new Promise((ok, no) => wait.push([ok, no])); };
  const s = new ExtStore(false), from = s.scope, to = from === 'shared' ? 'admin' : 'shared';
  const p = s.loadMarket();
  assert.equal(s.switchScope(to), true);
  if (broken) wait[0][1](new Error('断开')); else wait[0][0]({ of: from });
  await p;
  assert.deepEqual([asks, s.mk, s.mkErr || ''], [[from, to], { of: to }, '']);
});
