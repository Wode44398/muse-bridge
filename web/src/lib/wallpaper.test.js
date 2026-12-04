// 壁纸数据层（wallpaper.svelte.js）：内置壁纸（多洛米蒂为原版资源）、默认、下架壁纸 / 上传壁纸的回退。
// 做法同 devices.state.test.js：用 svelte 编译器把真的 wallpaper.svelte.js 编成客户端模块，其余依赖换成桩；
// 原版图片的 import（vite 给出地址）换成固定地址。每个场景写进一个新的临时目录再 import（模块顶层读 localStorage，要新实例）。
// 跑法（web 目录）：node --test src/lib/wallpaper.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SV = {
  'svelte': pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href,
  'svelte/internal/client': pathToFileURL(join(svelteRoot, 'src', 'internal', 'client', 'index.js')).href,
  'svelte/internal/disclose-version': pathToFileURL(join(svelteRoot, 'src', 'internal', 'disclose-version.js')).href,
  'svelte/internal/flags/legacy': pathToFileURL(join(svelteRoot, 'src', 'internal', 'flags', 'legacy.js')).href,
};
const fixImports = (code) => code.replace(/from\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, s) => (SV[s] ? `from '${SV[s]}'` : m));

const { compileModule } = await import(pathToFileURL(join(svelteRoot, 'src', 'compiler', 'index.js')).href);
const compile = (file) => fixImports(compileModule(readFileSync(join(here, file), 'utf8'), { filename: file, generate: 'client' }).js.code)
  .replace(/import\.meta\.env\.BASE_URL/g, "'/app/'");
// vite 把 import 进来的图片换成产物里带哈希的地址；这里换成固定地址
const IMG = { 'wallpapers/dolomites.jpg': '/app/assets/dolomites-H1.jpg', 'wallpapers/depth/dolomites.png': '/app/assets/dolomites-H2.png',
  'wallpapers/moonbridge-light.jpg': '/app/assets/moon-L.jpg', 'wallpapers/moonbridge-dark.jpg': '/app/assets/moon-D.jpg',
  'wallpapers/moondust-light.jpg': '/app/assets/dust-L.jpg', 'wallpapers/moondust-dark.jpg': '/app/assets/dust-D.jpg',
  'wallpapers/xiandu-light.jpg': '/app/assets/xiandu-L.jpg', 'wallpapers/xiandu-dark.jpg': '/app/assets/xiandu-D.jpg' };
const stubImages = (code) => code.replace(/import\s+(\w+)\s+from\s+['"]\.\.\/visuals\/([^'"]+)['"];?/g, (m, name, rel) => {
  if (!IMG[rel]) throw new Error('测试没给这张原版图片配地址：' + rel);
  return `const ${name} = ${JSON.stringify(IMG[rel])};`;
});
const MODS = { 'wallpaper.svelte.js': stubImages(compile('wallpaper.svelte.js')) };

const STUBS = {
  'state.svelte.js': `export const ui = { glassMode: 'B' };`,
  'api.js': `export const api = {
    wallpaperList: (...a) => globalThis.__wp.list(...a),
    wallpaperDelete: async () => ({ ok: true }),
  };`,
  'preview.svelte.js': `export const cloudFileUrl = (f) => '/api/file?path=' + encodeURIComponent(f);`,
  'i18n.js': `export const t = (s) => s; export const isEn = () => false;`,
};

const LS = 'bridge-wallpaper';
const OV_IMG = IMG['wallpapers/dolomites.jpg'];
const OV_DEPTH = IMG['wallpapers/depth/dolomites.png'];

const flush = () => new Promise((r) => setTimeout(r, 30));
const sel = (o) => JSON.stringify(o);

function memStore(init) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, map: m };
}

let seq = 0;
async function boot({ storage = {}, list } = {}) {
  const store = memStore(storage);
  globalThis.localStorage = store;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.__wp = { list: list || (async () => ({ items: [] })) };
  const dir = mkdtempSync(join(tmpdir(), `wallpaper-test-${++seq}-`));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const [f, src] of Object.entries({ ...STUBS, ...MODS })) writeFileSync(join(dir, f), src);
  const m = await import(pathToFileURL(join(dir, 'wallpaper.svelte.js')).href);
  return { m, store, saved: () => JSON.parse(store.getItem(LS) || 'null') };
}

test('内置：默认两个主题都是月尘（明暗通用）；多洛米蒂、流光地址与深度图都是原版资源', async () => {
  const a = await boot();
  assert.equal(a.m.wp.light, 'moondust');
  assert.equal(a.m.wp.dark, 'moondust');
  assert.equal(a.m.wpDualActive(), true);
  assert.deepEqual([...a.m.LIGHT_IDS], ['dolomites']);
  assert.deepEqual([...a.m.DARK_IDS], ['flux']);
  assert.deepEqual([...a.m.SPATIAL_IDS], ['dolomites']);
  const d = a.m.wpDef('dolomites');
  assert.equal(d.name, '多洛米蒂');
  assert.equal(d.url, OV_IMG);
  assert.equal(a.m.wpHasDepth('dolomites'), true);
  assert.equal(a.m.wpDepthUrl('dolomites'), OV_DEPTH);
  assert.equal(a.m.wpHasDepth('flux'), false);
  assert.equal(a.m.wpDef('flux').dyn, true);
  assert.equal(a.m.wpDef('nope').dyn, true, '不认识的 id 兜底成流光');
});

test('明暗通用（月桥）：一选占两个槽；之后单独换一个槽，另一个槽照旧留着它；底色与缩略图按主题取', async () => {
  const a = await boot();
  assert.deepEqual([...a.m.DUAL_IDS], ['moonbridge', 'xiandu', 'moondust']);
  assert.equal(a.m.wpIsDual('moonbridge'), true);
  assert.equal(a.m.wpIsDual('flux'), false);
  assert.equal(a.m.wpDualSlots('moonbridge'), '');
  a.m.setWp('dark', 'moonbridge');
  assert.equal(a.m.wp.light, 'moonbridge');
  assert.equal(a.m.wp.dark, 'moonbridge');
  assert.deepEqual(a.saved(), { light: 'moonbridge', dark: 'moonbridge' });
  assert.equal(a.m.wpDualActive(), true);
  assert.equal(a.m.wpDualSlots('moonbridge'), 'both');
  const l = a.m.wpDef('moonbridge', 'light'), d = a.m.wpDef('moonbridge', 'dark');
  assert.equal(l.dyn, true);
  assert.equal(l.page, d.page, '两个主题是同一个页面，主页换明暗时这个 iframe 不重载');
  assert.match(l.page, /^wallpaper\/moonbridge\.html/);
  assert.equal(l.thumb, '/app/assets/moon-L.jpg');
  assert.equal(d.thumb, '/app/assets/moon-D.jpg');
  assert.notEqual(l.css, d.css);
  assert.equal(typeof d.css, 'string');
  assert.match(a.m.wpDef('flux').page, /^wallpaper\/drift\.html/);
  // 明亮单独换回多洛米蒂：深色照旧是月桥，不再算「两个槽同一张」
  a.m.setWp('light', 'dolomites');
  assert.equal(a.m.wp.light, 'dolomites');
  assert.equal(a.m.wp.dark, 'moonbridge');
  assert.equal(a.m.wpDualActive(), false);
  assert.equal(a.m.wpDualSlots('moonbridge'), 'dark');
});

test('明暗通用不止一张（月桥、月尘）：换另一张是两个槽一起换；各有各的页面与缩略图', async () => {
  const a = await boot({ storage: { [LS]: sel({ light: 'moonbridge', dark: 'moonbridge' }) } });
  assert.equal(a.m.wpIsDual('moondust'), true);
  assert.equal(a.m.wpDualSlots('moondust'), '');
  a.m.setWp('light', 'moondust');
  assert.deepEqual(a.saved(), { light: 'moondust', dark: 'moondust' });
  assert.equal(a.m.wpDualActive(), true);
  assert.equal(a.m.wpDualSlots('moondust'), 'both');
  assert.equal(a.m.wpDualSlots('moonbridge'), '');
  const l = a.m.wpDef('moondust', 'light'), d = a.m.wpDef('moondust', 'dark');
  assert.match(l.page, /^wallpaper\/moondust\.html/);
  assert.equal(l.page, d.page);
  assert.equal(l.thumb, '/app/assets/dust-L.jpg');
  assert.equal(d.thumb, '/app/assets/dust-D.jpg');
  assert.notEqual(l.css, d.css);
  assert.equal(a.m.wpHasDepth('moondust'), true, '它也是本身三维的：舞台上有空间壁纸开关');
  assert.equal(a.m.spatialActive('dark', 'moondust'), true);
  // 深色单独换成流光：明亮照旧是月尘
  a.m.setWp('dark', 'flux');
  assert.equal(a.m.wp.light, 'moondust');
  assert.equal(a.m.wpDualActive(), false);
  assert.equal(a.m.wpDualSlots('moondust'), 'light');
});

test('空间效果：带深度图的静态壁纸默认关；本身三维的月桥没拨过开关时默认开，拨过就照拨的算', async () => {
  const a = await boot();
  assert.equal(a.m.wpHasDepth('moonbridge'), true, '舞台上给它显示空间壁纸开关');
  assert.equal(a.m.wpDepthUrl('moonbridge'), null, '它没有深度图');
  assert.equal(a.m.spatialActive('light', 'dolomites'), false);
  assert.equal(a.m.spatialActive('light', 'moonbridge'), true);
  a.m.setSpatialOn('light', false);
  assert.equal(a.m.spatialActive('light', 'moonbridge'), false);
  assert.equal(a.m.spatialActive('dark', 'moonbridge'), true, '两个主题各存各的');
  a.m.setSpatialOn('light', true);
  assert.equal(a.m.spatialActive('light', 'dolomites'), true);
  // 旧存档（没有 set 字段、on 为 false）：当作没拨过
  const b = await boot({ storage: { 'bridge-spatial': JSON.stringify({ light: { on: false, amp: 0.3 }, dark: { on: true, amp: 0.8 } }) } });
  assert.equal(b.m.spatialActive('light', 'moonbridge'), true);
  assert.equal(b.m.spatialActive('light', 'dolomites'), false);
  assert.equal(b.m.spatialActive('dark', 'dolomites'), true);
  assert.equal(b.m.spatial.light.amp, 0.3);
});

test('已下架的层峦（ridges）：显示默认的月尘，不改写本机；重新选了才写', async () => {
  const a = await boot({ storage: { [LS]: sel({ light: 'ridges', dark: 'flux' }) } });
  assert.equal(a.m.wp.light, 'moondust');
  await flush();
  assert.equal(a.m.wp.light, 'moondust');
  assert.equal(a.saved().light, 'ridges');
  a.m.setWp('light', 'dolomites');
  assert.equal(a.saved().light, 'dolomites');
  assert.equal(a.m.wp.light, 'dolomites');
});

test('上传壁纸：清单拉到之前先按选的算，拉到了没有它 → 默认（pref 不动）', async () => {
  const up = { id: 'up-1', name: '我的', sys: 'light', hasDepth: true, file: '壁纸/a.jpg', depthFile: '壁纸/a-depth.png' };
  const a = await boot({ storage: { [LS]: sel({ light: 'up-1', dark: 'flux' }) }, list: async () => ({ items: [up] }) });
  assert.equal(a.m.wp.light, 'up-1');
  await flush();
  assert.equal(a.m.wp.ready, true);
  assert.equal(a.m.wp.light, 'up-1');
  assert.equal(a.m.wpDef('up-1').url, '/api/file?path=' + encodeURIComponent('壁纸/a.jpg'));
  assert.equal(a.m.wpHasDepth('up-1'), true);
  await a.m.deleteUpload('up-1');
  assert.equal(a.m.wp.light, 'moondust');
  assert.equal(a.saved().light, null, '删掉正在用的上传壁纸 → 选择清空');

  // 实例共用 globalThis.localStorage，b 起来之后 a 再写就写到 b 的存储里了：a 的断言放在前面
  const b = await boot({ storage: { [LS]: sel({ light: 'up-gone', dark: 'flux' }) } });
  await flush();
  assert.equal(b.m.wp.light, 'moondust');
  assert.equal(b.saved().light, 'up-gone');
});
