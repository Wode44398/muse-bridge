// node --test web/src/components/collab/inpage/clamped.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const log = [];
let made = 0, fire = null;
const watched = new Set();
globalThis.ResizeObserver = class {
  constructor(cb) { made++; fire = (nodes) => cb(nodes.map((target) => ({ target }))); }
  observe(n) { watched.add(n); log.push('observe ' + n.id); }
  unobserve(n) { watched.delete(n); }
};
const muts = new Map();
globalThis.MutationObserver = class {
  constructor(cb) { this.cb = cb; }
  observe(n) { muts.set(n, this.cb); this.n = n; }
  disconnect() { muts.delete(this.n); }
};
const { clamped } = await import('./clamped.js');

const skipped = new Set();
const node = (id, sh, ch, clamp = true) => ({
  id, isConnected: true, checkVisibility: () => !skipped.has(id), classList: { contains: (c) => c === 'clamp' && clamp },
  get scrollHeight() { log.push('read ' + id); return sh; },
  get clientHeight() { return ch; },
});

test('挂上时不当场读；这一轮刷新完先全部读完再回写，赶在随后的等待者之前；全页只有一个观察器', async () => {
  const ns = [node('a', 90, 42), node('b', 42, 42), node('c', 200, 63), node('d', 90, 42)];
  skipped.add('d');
  const acts = ns.map((n) => clamped(n, (v) => log.push(`write ${n.id} ${v}`)));
  assert.deepEqual(log.splice(0), ['observe a', 'observe b', 'observe c', 'observe d'], '挂载时一次都不读');
  await null;
  assert.deepEqual(log.splice(0), ['read a', 'read b', 'read c', 'write a true', 'write b false', 'write c true'], '跳过渲染的 d 不读');
  skipped.delete('d');
  fire([ns[3], ns[0]]);
  assert.deepEqual(log.splice(0), ['read d', 'read a', 'write d true', 'write a true'], '露出来时由观察器补量');
  assert.equal(made, 1);
  acts.forEach((a) => a.destroy());
  assert.equal(watched.size + muts.size, 0);
  fire(ns);
  assert.deepEqual(log.splice(0), [], '摘掉之后不再回写');
});

test('展开着的不量；内容变了重新挂一次、不当场读', async () => {
  const open = node('o', 90, 90, false), n = node('n', 90, 42);
  const got = [];
  clamped(open, (v) => got.push(v)); clamped(n, (v) => got.push(v));
  await null;
  log.length = got.length = 0;
  muts.get(n)();
  assert.deepEqual(log.splice(0), ['observe n']);
  fire([open, n]);
  assert.deepEqual(got, [true]);
});

test('往来卡不自己量高度，只经 clamped', () => {
  const src = readFileSync(new URL('./RelayCard.svelte', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /scrollHeight|ResizeObserver/);
  assert.equal(src.match(/use:clamped=/g).length, 2);
});
