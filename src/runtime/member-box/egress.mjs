// 出站代理开在本机端口上的部署（国内服务器常见的 127.0.0.1:7890）：沙箱里连不到那个端口，由门替成员转一程。
// 只认 CONNECT（HTTPS 走的就是它），按代理认证里的成员令牌认人；目标只许是公网，不能借它去摸本机与内网。
// 没有出站代理、或代理不在本机端口上的部署，这里不起作用：成员直接上网，或照原样用那个代理。
import net from 'node:net';
import { outboundProxyStatus } from '../net-proxy.mjs';
import { assertPublicUrl } from '../public-net.mjs';

const LOOPBACK = /^(?:127\.|localhost$|\[?::1\]?$)/i;
/** 现在是不是要由门转：是 → 那个本机代理的 URL，不是 → null。 */
export function loopbackProxy() {
  const raw = outboundProxyStatus().proxy || process.env.HTTPS_PROXY || process.env.https_proxy || '';
  try { const u = new URL(raw); return LOOPBACK.test(u.hostname) && u.protocol === 'http:' ? u : null; } catch { return null; }
}

const deny = (socket, line) => { try { socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`); } catch {} };

/** 门上收到 CONNECT 时调。who(令牌) → 成员 id 或 undefined。 */
export async function tunnel(req, socket, head, who) {
  socket.on('error', () => {});
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(String(req.headers['proxy-authorization'] || ''));
  const token = m ? Buffer.from(m[1], 'base64').toString('latin1').split(':')[0] : '';
  if (!who(token)) return deny(socket, '407 Proxy Authentication Required');
  const t = /^(\[[0-9a-f:.]+\]|[A-Za-z0-9.-]{1,253}):(\d{1,5})$/i.exec(req.url || '');
  const port = t ? Number(t[2]) : 0;
  const proxy = loopbackProxy();
  if (!t || port < 1 || port > 65535 || !proxy) return deny(socket, '400 Bad Request');
  try { await assertPublicUrl(`https://${t[1]}:${port}/`); } catch { return deny(socket, '403 Forbidden'); }
  const up = net.connect({ host: proxy.hostname.replace(/^\[|\]$/g, ''), port: Number(proxy.port) || 80 });
  const stop = () => { up.destroy(); socket.destroy(); };
  const timer = setTimeout(stop, 30_000);
  up.on('error', () => { clearTimeout(timer); deny(socket, '502 Bad Gateway'); });
  socket.on('close', () => up.destroy());
  up.on('close', () => socket.destroy());
  up.once('connect', () => {
    const auth = proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64')}\r\n` : '';
    up.write(`CONNECT ${t[1]}:${port} HTTP/1.1\r\nHost: ${t[1]}:${port}\r\n${auth}\r\n`);
  });
  let buf = Buffer.alloc(0);
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    const i = buf.indexOf('\r\n\r\n');
    if (i < 0) { if (buf.length > 16_384) stop(); return; }
    clearTimeout(timer);
    up.off('data', onData);
    if (!/^HTTP\/1\.[01] 200\b/.test(buf.subarray(0, 40).toString('latin1'))) { deny(socket, '502 Bad Gateway'); up.destroy(); return; }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const rest = buf.subarray(i + 4);
    if (rest.length) socket.write(rest);
    if (head?.length) up.write(head);
    socket.pipe(up); up.pipe(socket);
  };
  up.on('data', onData);
}
