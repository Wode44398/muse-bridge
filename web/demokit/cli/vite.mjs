// 样稿共用的 Vite 配置：正式版源码（@web）原样引用，不复制、不改；裸模块名（svelte、motion……）一律按 web/ 的依赖解析。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KIT, WEB, REPO, importWeb, norm } from './paths.mjs';

// 样稿自带的 Vite 插件（可选）：src/demo.vite.js 默认导出插件数组，或 ({ WEB, REPO, KIT, demo, norm }) => 插件数组。
// 用途：新版只改了正式版页面里的一块时，整页照样挂正式版，用 resolveId 把正式版里引用那一块的 import 指到样稿里的新版
//（「现状」那一版仍挂正式版组件本身）。写法见 README「换掉正式版里的一块」。
async function demoPlugins(demo) {
  const f = ['demo.vite.js', 'demo.vite.mjs'].map((n) => join(demo.src, n)).find((p) => existsSync(p));
  if (!f) return [];
  const mod = await import(pathToFileURL(f).href + '?t=' + Date.now());
  const v = typeof mod.default === 'function' ? await mod.default({ WEB, REPO, KIT, demo, norm }) : mod.default;
  return (Array.isArray(v) ? v : [v]).filter(Boolean);
}

// 样稿 src/ 不在任何 node_modules 之上：从样稿文件里 import 的裸模块名，当成从 web/src 里引用来解析
function resolveFromWeb() {
  const webN = norm(WEB);
  return {
    name: 'demokit-resolve-from-web',
    enforce: 'pre',
    async resolveId(id, importer, opts) {
      if (!importer || id.startsWith('\0') || id.startsWith('.') || id.startsWith('/') || /^[A-Za-z]:/.test(id) || id.startsWith('@web/') || id.startsWith('@kit/') || id.startsWith('@demo') || id.startsWith('@pub/') || id.startsWith('@hx/')) return null;
      if (norm(importer).startsWith(webN)) return null;
      return this.resolve(id, join(WEB, 'src/main.js'), { ...opts, skipSelf: true });
    },
  };
}

export async function baseConfig(demo, { dev = false } = {}) {
  const { svelte, vitePreprocess } = await importWeb('@sveltejs/vite-plugin-svelte/src/index.js');
  return {
    configFile: false,
    root: demo.src,
    publicDir: false,
    logLevel: 'warn',
    resolve: {
      alias: {
        '@web': join(WEB, 'src'), '@pub': join(WEB, 'public'), '@hx': join(REPO, 'harness/web/src'), '@kit': join(KIT, 'kit'),
        '@demo/config': demo.config, '@demo/scene': demo.scene, '@demo': demo.src,
      },
      dedupe: ['svelte'],
    },
    plugins: [...(await demoPlugins(demo)), resolveFromWeb(), svelte({ configFile: false, preprocess: vitePreprocess(), compilerOptions: { dev } })],
  };
}

// 打成一个经典脚本（IIFE）+ 一份样式，资源全部内联：样稿最后是单个 html，file:// 双击、bridge 的 HTML 预览都能开
export function libBuild(entry, name, outDir, debug) {
  return {
    outDir, emptyOutDir: false, minify: !debug,
    cssMinify: false,                  // 同正式版：压缩会删 filter 多函数之间的空格、把 backdrop-filter 只留 -webkit- 版
    assetsInlineLimit: 1e9, cssCodeSplit: false, copyPublicDir: false, reportCompressedSize: false,
    lib: { entry, formats: ['iife'], name: 'DemoKit_' + name, fileName: () => name + '.js', cssFileName: name },
  };
}
