// 给预览页的产物目录起一个只听本机的静态服务（产物是模块脚本，file:// 打不开）。
//   node web/scripts/collab-pages-preview/serve.mjs [--out <目录>] [--port <端口>]     Ctrl+C 结束
// 端口缺省由系统挑一个空闲的（不会碰 8787 / 8799 这些留给别的服务的；指定的端口被占着会直接报错退出，不抢）。
// 起来之后打出地址与进程号——要停就按这个进程号停。shots.mjs 在自己进程里起、截完就关，不用另起这个。
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../collab-home-preview/serve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SITE = join(HERE, 'dist');
/** 起服务，回 { url, close }。dir 缺省是本目录的 dist/；port 缺省 0 = 系统挑。 */
export const startPreview = (dir = DEFAULT_SITE, port = 0) => startServer(resolve(dir), port);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
  try {
    const s = await startPreview(arg('out') || undefined, arg('port') || 0);
    console.log(`${s.url}?host=claude&scene=need   （进程号 ${process.pid}）`);
  } catch (e) {
    console.error('没起来：' + (e && e.code === 'EADDRINUSE' ? '这个端口已经被占用，换一个或不指定端口' : e && e.message));
    process.exit(1);
  }
}
