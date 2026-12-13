// 给预览页的产物目录起一个只听本机的静态服务（产物是模块脚本，file:// 打不开）。
//   node web/scripts/collab-home-preview/serve.mjs [--out <目录>] [--port <端口>]     Ctrl+C 结束
// 端口缺省由系统挑一个空闲的（不会碰 8787 / 8799）；shots.mjs 在自己进程里用 startServer()，截完就关。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, resolve, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webp': 'image/webp', '.ttf': 'font/ttf' };
const BLOCKED = new Set([8787, 8788, 8790, 8791, 8799, 8810, 8811, 9222, 9333]);

export function startServer(dir = join(os.tmpdir(), 'collab-home-preview'), port = 0) {
  const root = resolve(dir);
  if (BLOCKED.has(Number(port))) throw new Error('这个端口留给别的服务：' + port);
  const server = createServer(async (req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = normalize(join(root, p === '/' ? 'index.html' : p));
      if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise((ok, fail) => {
    server.on('error', fail);
    server.listen(Number(port) || 0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((r) => server.close(r)) }));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
  const s = await startServer(arg('out') || undefined, arg('port') || 0);
  console.log(s.url);
}
