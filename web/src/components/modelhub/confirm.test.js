// 浮层里的确认画在哪、怎么算答应：旧外壳照旧用全局对话框；新外壳里有认领的行就在行下，没有就弹出来。
// 跑法：node --test web/src/components/modelhub/confirm.test.js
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
const dir = mkdtempSync(join(tmpdir(), 'hubask-test-')); after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
writeFileSync(join(dir, 'stub.js'), 'export const hubUi = { look: false }; export const said = []; export const uiConfirm = async (...a) => { said.push(a); return "旧"; }; export const t = (s) => s;');
writeFileSync(join(dir, 'ask.js'), compileModule(readFileSync(join(here, 'confirm.svelte.js'), 'utf8'), { filename: 'confirm.svelte.js', generate: 'client' }).js.code
  .replace(/from\s+['"]svelte\/internal\/client['"]/g, `from '${url('internal', 'client', 'index.js')}'`).replace(/import\s+['"]svelte\/[^'"]+['"];?/g, '').replace(/from\s+['"]\.\.\/[^'"]+['"]/g, "from './stub.js'"));
globalThis.document = { activeElement: null };
const S = await import(pathToFileURL(join(dir, 'stub.js')).href), A = await import(pathToFileURL(join(dir, 'ask.js')).href);
const late = () => new Promise((r) => setTimeout(r));

test('旧外壳：交给全局对话框，多出来的 at 不带过去', async () => {
  S.hubUi.look = false;
  assert.equal(await A.hubConfirm('删除？', { at: 'x', okLabel: '删除' }), '旧'); assert.deepEqual(S.said.at(-1), ['删除？', { okLabel: '删除' }]); assert.equal(A.looseAsk(), null);
});

test('新外壳：有那一行就问在行下，答应回真，收起算没答应', async () => {
  S.hubUi.look = true; const off = A.askSlot('del');
  let p = A.hubConfirm('删除？', { at: 'del', detail: '不能恢复', okLabel: '删除', danger: true });
  assert.equal(A.looseAsk(), null); const ask = A.askAt('del'); assert.deepEqual([ask.q, ask.t, ask.yes, ask.red], ['删除？', '不能恢复', '删除', true]);
  A.closeHubAsk(); ask.fn(); assert.equal(await p, true);   // 答应的那一下先收再答
  p = A.hubConfirm('删除？', { at: 'del' }); A.closeHubAsk(); assert.equal(await p, false);
  p = A.hubConfirm('删除？', { at: 'del' }); off(); assert.equal(await p, false, '那一行没了当作没答应'); await late();
});

test('新外壳：没有行认领的弹出来；再问一次，前一次算没答应', async () => {
  const p = A.hubConfirm('放弃？', { at: '没有这一行' }), q = A.hubConfirm('放弃吗？');
  assert.equal(await p, false); assert.equal(A.looseAsk().ask.q, '放弃吗？'); assert.equal(A.looseAsk().ask.yes, '确定');
  A.closeHubAsk(); assert.equal(await q, false); assert.equal(A.looseAsk(), null);
});
