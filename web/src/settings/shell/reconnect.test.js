// 断线后又连上时重读：真断了一次的当场做；有一个接口一直连不上、断线标志来回翻的，越隔越久
import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'reconnect-test-')); after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, src) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), src); };
put('package.json', '{"type":"module"}');
put('node_modules/svelte/package.json', '{"name":"svelte","type":"module","exports":"./index.js"}');
put('node_modules/svelte/index.js', 'export const untrack = (f) => f();');
put('lib/state.svelte.js', 'export const ui = { offline: false };');
mkdirSync(join(dir, 'settings/shell'), { recursive: true });
cpSync(fileURLToPath(new URL('./reconnect.svelte.js', import.meta.url)), join(dir, 'settings/shell/reconnect.svelte.js'));
let effects = [];
globalThis.$effect = (f) => { effects.push(f); f(); };
const { onReconnect } = await import(pathToFileURL(join(dir, 'settings/shell/reconnect.svelte.js')).href);
const { ui } = await import(pathToFileURL(join(dir, 'lib/state.svelte.js')).href);

let now = 0;
mock.method(performance, 'now', () => now);
mock.timers.enable({ apis: ['setTimeout'] });
const pass = (ms) => { for (let i = 0; i < ms; i += 100) { now += 100; mock.timers.tick(100); } };
const flip = (v) => { ui.offline = v; effects[0](); };
/** 每做一次重读，0.2 秒后又断、又连上，像有一个接口一直连不上 */
function watch(stuck) {
  effects = []; ui.offline = false;
  const at = [], t0 = now;
  onReconnect(() => { at.push(Math.round((now - t0) / 1000)); if (stuck.on) setTimeout(() => { flip(true); flip(false); }, 200); });
  return at;
}

test('真断了一次又连上：当场重读一次', () => {
  const at = watch({ on: false });
  pass(1000); flip(true); pass(4000); assert.deepEqual(at, []); flip(false); assert.deepEqual(at, [5]);
  pass(60_000); assert.deepEqual(at, [5]);
});

test('有一个接口一直连不上：越隔越久，最多半分钟一次；好了以后再真断一次，又是当场', () => {
  const stuck = { on: true }, at = watch(stuck);
  flip(true); flip(false); pass(130_000);
  assert.deepEqual(at, [0, 10, 30, 60, 90, 120]);
  stuck.on = false; pass(70_000); const n = at.length;
  flip(true); pass(500); flip(false); assert.equal(at.length, n + 1);
});

test('页面自己每 5 秒、10 秒也在碰那个坏接口，断开还要等几秒才知道：一样越隔越久', () => {
  for (const [every, slow] of [[5000, 200], [10_000, 200], [5000, 4000]]) {
    const at = watch({ on: false }), t0 = now;
    flip(true); flip(false);
    while (now - t0 < 180_000) { pass(every); flip(true); pass(slow); flip(false); }
    assert.ok(at.length <= 8, `每 ${every} 毫秒碰一次、${slow} 毫秒才断：三分钟重读了 ${at.length} 次`);
  }
});
