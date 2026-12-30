// 预计占用的取数壳：条件没变不重取、旧回包丢弃、更准的一份在算时隔一会再问、从会话回到新对话要重取。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileModule } from 'svelte/compiler';

const dir = mkdtempSync(join(tmpdir(), 'draft-ctx-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const src = readFileSync(new URL('./draftContext.svelte.js', import.meta.url), 'utf8').replace('RETRY_MS = 2500', 'RETRY_MS = 20');
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
writeFileSync(join(dir, 'm.js'), compileModule(src, { filename: 'draftContext.svelte.js', generate: 'client' }).js.code.replaceAll('svelte/internal/client', import.meta.resolve('svelte/internal/client')));
const { createDraftContext } = await import(pathToFileURL(join(dir, 'm.js')).href);
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('条件没变不重取；进过会话再回来要重取；强制必取', async () => {
  let p = { model: 'a' }, n = 0;
  const d = createDraftContext({ params: () => p, load: async () => ({ data: ++n }) });
  d.refresh(); d.refresh(); await tick();
  assert.equal(d.data, 1);
  const was = p; p = null; d.refresh(); await tick();
  assert.equal(d.data, 1, '会话里不取，旧数留着');
  p = was; d.refresh(); await tick();
  assert.equal(d.data, 2);
  d.refresh(true); await tick();
  assert.equal(d.data, 3);
});

test('快速换型号：先发后到的旧回包不算数', async () => {
  let p = { model: 'slow' };
  const d = createDraftContext({ params: () => p, load: async (x) => { await tick(x.model === 'slow' ? 40 : 5); return { data: x.model }; } });
  d.refresh(); p = { model: 'fast' }; d.refresh();
  await tick(70);
  assert.equal(d.data, 'fast');
});

test('更准的一份还在算：隔一会再问；没取到的下次还能再取', async () => {
  let n = 0;
  const d = createDraftContext({ params: () => ({}), load: async () => (++n < 3 ? { data: 'rough', pending: true } : { data: 'exact' }) });
  d.refresh(); await tick();
  assert.equal(d.data, 'rough');
  await tick(80);
  assert.deepEqual([d.data, n], ['exact', 3]);
  let ok = false;
  const e = createDraftContext({ params: () => ({}), load: async () => { if (!ok) throw new Error('断网'); return { data: 1 }; } });
  e.refresh(); await tick(); ok = true; e.refresh(); await tick();
  assert.equal(e.data, 1);
});
