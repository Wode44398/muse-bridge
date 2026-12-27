// 定住的天色什么时候作废、什么时候留着（archSky.svelte.js），用真的 svelte 响应式跑，状态与壁纸换成小桩。
// 跑法（web 目录）：node --test src/lib/archSky.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(createRequire(join(here, '..', '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(root, 'src', ...p)).href;
const { compileModule } = await import(url('compiler', 'index.js'));
const { flushSync } = await import(url('index-client.js'));
const SV = { 'svelte/internal/client': url('internal', 'client', 'index.js'), 'svelte/internal/disclose-version': url('internal', 'disclose-version.js') };
const build = (src, name) => compileModule(src, { filename: name, generate: 'client' }).js.code.replace(/(from\s+|import\s+)['"](svelte\/[^'"]+)['"]/g, (m, a, s) => `${a}'${SV[s]}'`);

async function boot(t, { theme = 'light', saved = null } = {}) {
  const store = new Map(saved == null ? [] : [['bridge-wpsky', String(saved)]]), on = {};
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.window = { addEventListener: (k, f) => { on[k] = f; } };
  const dir = mkdtempSync(join(tmpdir(), 'archsky-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'state.svelte.js'), build(`
    export const ui = $state({ theme: '${theme}' }), prefs = $state({ followSys: false, wpClock: false }), themePick = $state({ n: 0 });
    export const setTheme = (v) => { ui.theme = v; };
    export const manualTheme = () => { themePick.n++; prefs.followSys = false; prefs.wpClock = false; };`, 'state.svelte.js'));
  writeFileSync(join(dir, 'wallpaper.svelte.js'), build(`
    export const wp = $state({ light: 'moondust', dark: 'moondust' });
    export const wpDualActive = () => wp.light === wp.dark;`, 'wallpaper.svelte.js'));
  writeFileSync(join(dir, 'archDrag.js'), 'export const watchArchDrag = (root, o) => o;');
  writeFileSync(join(dir, 'archSky.svelte.js'), build(readFileSync(join(here, 'archSky.svelte.js'), 'utf8'), 'archSky.svelte.js'));
  const load = (f) => import(pathToFileURL(join(dir, f)).href);
  const [S, W, A] = [await load('state.svelte.js'), await load('wallpaper.svelte.js'), await load('archSky.svelte.js')];
  const sides = [];
  const hand = A.bindArchSky(null, { enabled: () => true, now: () => (S.ui.theme === 'dark' ? 1 : 0), paint() {}, side: (s) => sides.push(s) });
  flushSync();
  const dragTo = (...ts) => { hand.start(); flushSync(); for (const v of ts) { hand.move(v); flushSync(); } hand.end(ts.at(-1)); flushSync(); };
  return { ...S, wp: W.wp, A, store, sides, dragTo, other: (v) => { if (v == null) store.delete('bridge-wpsky'); else store.set('bridge-wpsky', String(v)); on.storage({ key: 'bridge-wpsky' }); flushSync(); }, flush: flushSync };
}

test('拖过正中：明暗跟着换，松手存下来；关掉两种自动，自己这一下不作废自己', async (t) => {
  const s = await boot(t);
  s.prefs.followSys = true; s.flush();
  s.dragTo(0.2, 0.6, 0.8);
  assert.equal(s.ui.theme, 'dark'); assert.equal(s.prefs.followSys, false);
  assert.equal(s.store.get('bridge-wpsky'), '0.800'); assert.ok(s.A.archOnSky()); assert.deepEqual(s.sides, ['light', 'dark']);
});

test('在正中来回晃不反复换明暗，停在那里存档仍对得上', async (t) => {
  const s = await boot(t);
  s.dragTo(0.45, 0.52, 0.49, 0.51);
  assert.equal(s.ui.theme, 'light'); assert.equal(s.store.get('bridge-wpsky'), '0.495'); assert.ok(s.A.archOnSky());
});

test('拖到两头等于没有定住', async (t) => {
  const s = await boot(t, { saved: 0.3 });
  assert.ok(s.A.archOnSky());
  s.dragTo(0.6, 1);
  assert.equal(s.A.arch.t, null); assert.equal(s.store.size, 0); assert.equal(s.ui.theme, 'dark');
});

for (const [name, act] of [
  ['从别处换了明暗', (s) => s.setTheme('dark')],
  ['在设置里又选了一次同一侧', (s) => { s.manualTheme(); s.setTheme('light'); }],
  ['打开跟随系统', (s) => { s.prefs.followSys = true; }],
]) test('作废：' + name, async (t) => {
  const s = await boot(t);
  s.dragTo(0.3); act(s); s.flush();
  assert.equal(s.A.arch.t, null); assert.equal(s.store.size, 0);
});

test('另一扇窗拖过：这边接过天色与明暗；存档和明暗对不上的开机作废', async (t) => {
  const s = await boot(t);
  s.dragTo(0.3); s.other(0.8);
  assert.equal(s.A.arch.t, 0.8); assert.equal(s.ui.theme, 'dark'); assert.equal(s.store.get('bridge-wpsky'), '0.8');
  const b = await boot(t, { theme: 'dark', saved: 0.2 });
  assert.equal(b.A.arch.t, null); assert.equal(b.store.size, 0);
});

test('只剩一个槽是月尘：不再定住', async (t) => {
  const s = await boot(t);
  s.dragTo(0.3); s.wp.dark = 'flux'; s.flush();
  assert.equal(s.A.archOnSky(), false); assert.equal(s.A.archUsable(), false);
});
