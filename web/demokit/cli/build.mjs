// 打包：外框包 + 舞台包 → 单个 index.html。
// 外框页里不执行样稿代码、不挂样稿样式（正式版组件常带 :root / body 的全局样式，会漏到外框上）；
// 舞台页整份作为字符串放在外框页里，外框用它做 iframe 的 srcdoc，?kit=frame 时整页换成它。
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { KIT, importWeb, demoPaths, demoTitle } from './paths.mjs';
import { baseConfig, libBuild } from './vite.mjs';

const esc = (js) => js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const inScript = (s) => JSON.stringify(s).replace(/</g, '\\u003c');
const page = ({ title, head, body }) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title.replace(/</g, '&lt;')}</title>
${head}
</head>
<body>
${body}
</body>
</html>
`;

export const clockSource = () => readFileSync(join(KIT, 'clock/clock.js'), 'utf8');
export const bootSource = () => readFileSync(join(KIT, 'clock/boot.js'), 'utf8');

export async function build(dir, { debug = false, quiet = false } = {}) {
  const demo = demoPaths(dir);
  const { build: viteBuild } = await importWeb('vite/dist/node/index.js');
  const tmp = join(demo.root, '.kit-build');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    const base = await baseConfig(demo, { dev: false });
    const bundle = async (entry, name) => {
      await viteBuild({ ...base, build: libBuild(join(KIT, 'kit', entry), name, tmp, debug) });
      const css = join(tmp, name + '.css');
      return { js: readFileSync(join(tmp, name + '.js'), 'utf8'), css: existsSync(css) ? readFileSync(css, 'utf8') : '' };
    };
    const frame = await bundle('frame-entry.js', 'frame');
    const shell = await bundle('shell-entry.js', 'shell');
    const title = await demoTitle(demo);
    const boot = bootSource(), clock = clockSource();

    const frameHtml = page({
      title,
      head: `<script>${boot}</script>\n<script>${clock}</script>\n<style>${frame.css}</style>`,
      body: `<div id="app"></div>\n<script>${esc(frame.js)}</script>`,
    });
    const html = page({
      title,
      head: `<script>${boot}</script>\n<style>${shell.css}</style>`,
      body: `<div id="app"></div>\n<script>window.__kitFrameHtml=${inScript(frameHtml)};</script>\n<script>${esc(shell.js)}</script>`,
    });
    const out = join(demo.root, debug ? 'index.debug.html' : 'index.html');
    writeFileSync(out, html);
    if (!quiet) console.log(`${out}  ${(html.length / 1024).toFixed(0)} KB（舞台 ${(frameHtml.length / 1024).toFixed(0)} KB）`);
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
