// 开发服：改样稿源码即时热更新。外框在 /，舞台在 /__kit/frame.html，同源 http，舞台里照样走 postMessage。
// 端口从 5290 往上找空的（本机还跑着别的项目的服务，起得来不等于端口归你）。
import { createServer as netServer } from 'node:net';
import { join } from 'node:path';
import { KIT, WEB, REPO, importWeb, demoPaths, demoTitle, norm } from './paths.mjs';
import { baseConfig } from './vite.mjs';
import { clockSource, bootSource } from './build.mjs';

function free(port) {
  return new Promise((res) => {
    const s = netServer();
    s.once('error', () => res(false));
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)));
  });
}
async function pickPort(from) {
  for (let p = from; p < from + 200; p++) if (await free(p)) return p;
  throw new Error('找不到空闲端口');
}

export async function dev(dir, { port } = {}) {
  const demo = demoPaths(dir);
  const { createServer } = await importWeb('vite/dist/node/index.js');
  const base = await baseConfig(demo, { dev: true });
  const title = await demoTitle(demo);
  const fs = (p) => '/@fs/' + norm(p).replace(/^\//, '');
  const head = (extra) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${title}</title><script>${bootSource()}</script>${extra}</head>`;
  const SHELL = head(`<script>window.__kitFrameUrl='/__kit/frame.html'</script>`) + `<body><div id="app"></div><script type="module" src="${fs(join(KIT, 'kit/shell-entry.js'))}"></script></body></html>`;
  const FRAME = head(`<script>${clockSource()}</script>`) + `<body><div id="app"></div><script type="module" src="${fs(join(KIT, 'kit/frame-entry.js'))}"></script></body></html>`;
  const pages = {
    name: 'demokit-pages',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = (req.url || '/').split('?')[0];
        const html = path === '/' || path === '/index.html' ? SHELL : path === '/__kit/frame.html' ? FRAME : null;
        if (!html) return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(await server.transformIndexHtml(req.url, html));
      });
    },
  };
  const p = port || (await pickPort(5290));
  const server = await createServer({
    ...base,
    // 根放在 web/：依赖预构建（svelte 等）要从这里解析；页面本身由上面的中间件给，样稿文件走 /@fs/
    root: WEB,
    cacheDir: join(WEB, 'node_modules/.vite-demokit'),
    plugins: [...base.plugins, pages],
    server: { host: '127.0.0.1', port: p, strictPort: true, fs: { strict: true, allow: [demo.root, WEB, join(REPO, 'harness/web'), join(REPO, 'node_modules')] } },
  });
  await server.listen();
  console.log(`样稿开发服：http://127.0.0.1:${p}/   （舞台单独看：http://127.0.0.1:${p}/?kit=frame）  PID ${process.pid}`);
  const stop = async () => { try { await server.close(); } finally { process.exit(0); } };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return server;
}
