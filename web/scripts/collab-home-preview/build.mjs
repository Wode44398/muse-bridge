// 构建协作通览的预览页（只给施工时对照样稿用）：用 web/ 的 Vite + Svelte 把本目录的 index.html 连同正式版的通览组件
// （web/src/components/collab）编成一份静态页。产物落在系统临时目录（默认 %TEMP%/collab-home-preview），
// 不进 web 的正式构建、不往仓库里写东西。
//
//   node web/scripts/collab-home-preview/build.mjs [--out <目录>] [--backdrop-dark <图>] [--backdrop-light <图>]
//
// 两张底图可选（静态图；不带真壁纸——无头浏览器里壁纸画布可能让截图卡住），不给就是渐变。
// 产物是模块脚本，要经 http 打开（file:// 不让加载）：node web/scripts/collab-home-preview/serve.mjs，
// 再开 http://127.0.0.1:<端口>/?scene=needs&theme=dark ……参数见 src/Preview.svelte 头注。截图用同目录的 shots.mjs。
import { mkdirSync, rmSync, copyFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { build } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..', '..');
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
export const DEFAULT_OUT = join(os.tmpdir(), 'collab-home-preview');
const OUT = resolve(arg('out') || DEFAULT_OUT);
if (!/collab-home-preview/i.test(OUT)) throw new Error('产物目录名里要带 collab-home-preview（构建前会清空它）：' + OUT);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
await build({
  configFile: false,
  root: HERE,
  base: './',                       // 图标地址相对页面（import.meta.env.BASE_URL = './'）
  publicDir: false,
  logLevel: 'warn',
  resolve: { alias: { '@hx': resolve(WEB, '..', 'harness', 'web', 'src') }, dedupe: ['svelte'] },
  plugins: [svelte({ configFile: false, preprocess: vitePreprocess(), compilerOptions: { dev: false } })],
  // CSS 不压缩：同正式版（压缩会弄坏 backdrop-filter 的多函数值）
  build: { outDir: OUT, emptyOutDir: false, target: 'es2020', minify: false, cssMinify: false },
});

// 四家的标志与 Dock 图标是 public 里的静态文件（正式版按 BASE_URL 取），拷一份到产物里
const ICONS = join(WEB, 'public', 'assets', 'icons');
mkdirSync(join(OUT, 'assets', 'icons'), { recursive: true });
for (const f of readdirSync(ICONS)) if (f.endsWith('.svg')) copyFileSync(join(ICONS, f), join(OUT, 'assets', 'icons', f));
for (const k of ['dark', 'light']) {
  const src = arg('backdrop-' + k);
  if (src && existsSync(src)) copyFileSync(resolve(src), join(OUT, `backdrop-${k}.jpg`));
}
console.log(OUT);
