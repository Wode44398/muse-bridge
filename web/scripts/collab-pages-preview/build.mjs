// 构建「分页里的工作组」预览页（只给施工与验收时对照样稿用）：用 web/ 的 Vite + Svelte 把本目录的 index.html 连同正式版的
// 共用组件（web/src/components/collab/inpage）编成一份静态页。产物落在本目录的 dist/ 下（本目录的 .gitignore 已忽略），
// 不进 web 的正式构建。
//
//   node web/scripts/collab-pages-preview/build.mjs [--out <目录>]
//
// 产物是模块脚本，要经 http 打开（file:// 不让加载）：node web/scripts/collab-pages-preview/serve.mjs，
// 再开它打出来的地址，参数见 src/Preview.svelte 头注。截图用同目录的 shots.mjs。
import { mkdirSync, rmSync, copyFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..', '..');
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
export const DEFAULT_OUT = join(HERE, 'dist');
const OUT = resolve(arg('out') || DEFAULT_OUT);
if (!/collab-pages-preview/i.test(OUT)) throw new Error('产物目录的路径里要带 collab-pages-preview（构建前会清空它）：' + OUT);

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
  // CSS 不压缩：同正式版
  build: { outDir: OUT, emptyOutDir: false, target: 'es2020', minify: false, cssMinify: false },
});

// 四家的标志是 public 里的静态文件（正式版按 BASE_URL 取），拷一份到产物里
const ICONS = join(WEB, 'public', 'assets', 'icons');
mkdirSync(join(OUT, 'assets', 'icons'), { recursive: true });
for (const f of readdirSync(ICONS)) if (f.endsWith('.svg')) copyFileSync(join(ICONS, f), join(OUT, 'assets', 'icons', f));
console.log(OUT);
