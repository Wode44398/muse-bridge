// 门：沙箱里唯一连得到的本机端口。成员的程序要找服务端办事（模型请求代签、自定义服务、工具守卫……）都从这里进。
//
//   http://127.0.0.1:<门>/<成员令牌>/<服务名>/…
//
// 各家代理原来各占一个随机端口，逐个放进沙箱等于把整个代理交给他；这里只有一个口，认得出是哪个成员，只转给登记过的服务。
// 令牌由服务进程的随机密钥派生，成员看得到自己那把（就在他的环境变量里），推不出别人的；别人的沙箱也看不到它。
// 处理函数拿到的成员 id 来自令牌，不来自请求头——会话 ID 之类的头是成员自己填的，不能拿来认人。
import http from 'node:http';
import net from 'node:net';
import { createHmac, randomBytes } from 'node:crypto';
import { loopbackProxy, tunnel } from './egress.mjs';

const secret = randomBytes(32);
const byToken = new Map();      // 令牌 → 成员 id
const services = new Map();     // 服务名 → handler(req, res, { id, rest })
let server = null, port = 0, starting = null;
let canary = null, canaryAt = 0;

function tokenOf(id) {
  const t = createHmac('sha256', secret).update('door\n' + id).digest('hex').slice(0, 40);
  byToken.set(t, id);
  return t;
}

/** 登记一个服务。handler(req, res, { id, rest })：id = 哪个成员，rest = 服务名之后的路径（带查询串）。 */
export function registerDoor(name, handler) {
  if (!/^[a-z][a-z0-9-]{0,20}$/.test(name)) throw new Error('门的服务名不合法：' + name);
  services.set(name, handler);
}

function refuse(res, status, message) {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
}

async function onRequest(req, res) {
  const m = /^\/([0-9a-f]{40})\/([a-z][a-z0-9-]{0,20})(\/.*|\?.*|)$/s.exec(req.url || '');
  const id = m && byToken.get(m[1]);
  const handler = id && services.get(m[2]);
  // 令牌不对、服务没有，回同一句：不告诉探的人哪一半对了
  if (!handler) { refuse(res, 404, 'not found'); return; }
  await handler(req, res, { id, rest: m[3] || '/' });
}

export async function ensureDoor() {
  if (port) return port;
  starting ||= (async () => {
    const srv = http.createServer((req, res) => {
      onRequest(req, res).catch((e) => { console.error('[member-box] 门上的请求出错：', e?.message || e); refuse(res, 502, '服务器内部错误'); });
    });
    srv.requestTimeout = 0;         // 长回答可以流很久
    srv.keepAliveTimeout = 65_000;
    // 门上不走 WebSocket。照规矩回「不行」：Codex 收到就当场改走 HTTP，断开连接它会一遍遍重试好几秒
    srv.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
    // 出站代理开在本机端口上时，成员上网从这里转（egress.mjs）
    srv.on('connect', (req, socket, head) => { tunnel(req, socket, head, (t) => byToken.get(t)).catch(() => socket.destroy()); });
    await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
    srv.unref();
    // 探针：一个谁都不该从沙箱里连到的本机端口。每次给成员建网络都拿它试一下，连得上说明网络没隔开
    const probe = net.createServer((s) => s.destroy());
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
    probe.unref();
    canary = probe;
    canaryAt = probe.address().port;
    server = srv;
    port = srv.address().port;
    return port;
  })().finally(() => { starting = null; });
  return starting;
}

/** 门开在哪个端口（整个进程一条命不变：成员的网络建起来时就定死了放行哪个口）。 */
export const doorPort = () => port;
export const canaryPort = () => canaryAt;
/** 某个成员用某个服务的地址。 */
export const doorUrl = (id, name, rest = '') => `http://127.0.0.1:${port}/${tokenOf(id)}/${name}${rest}`;
/** 成员的程序上网要经门转时的代理地址；不用转 → ''。 */
export const doorProxy = (id) => (port && loopbackProxy() ? `http://${tokenOf(id)}:x@127.0.0.1:${port}` : '');
export function _closeDoorForTest() { try { server?.closeAllConnections?.(); server?.close(); } catch {} try { canary?.close(); } catch {} server = canary = null; port = canaryAt = 0; }
