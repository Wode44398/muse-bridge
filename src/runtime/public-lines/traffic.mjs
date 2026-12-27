// 真实流量落在哪条线路上：按请求的 Host 归类。两个用途——
//   · 此刻有几台设备经某条线路连着（数长连接）；
//   · 服务器自己探不通某条线路、但正有设备经它进来时，不能把它标成断开。
// 只在内存里记时间与不可逆的键，不记是谁、不下发。
import { createHash, randomBytes } from 'node:crypto';
import { normalizeHelloHost } from '../server-address.mjs';

// 服务器自己的探测、以及谁都能打的探活接口，不算真实流量
const NOT_TRAFFIC = new Set(['/api/app/hello', '/api/app/line-check', '/healthz']);
// 设备通道：现在的桌面客户端用 /api/device/stream（令牌在 Authorization 里），老客户端把令牌放在路径里
const OLD_DEVICE_STREAM = /^\/d\/([^/]+)\/control\/stream$/;
const SALT = randomBytes(16);
const hash = (s) => createHash('sha256').update(SALT).update(s).digest('base64url').slice(0, 22);

/** 访客地址，取法与登录限频一致（routes/auth.mjs clientIp）。 */
export const sourceIp = (req) => String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || '').trim();
const credOf = (req) => String(req.headers.authorization || '') || (String(req.headers.cookie || '').match(/bridge_(?:auth|user)=[^;]+/g) || []).join(';');

/** @param {() => string[]} origins  当前要归类的公网地址（现读） */
export function createTraffic({ origins, now = Date.now }) {
  const last = new Map();    // 地址 -> 最近一次真实请求
  const streams = new Set(); // { origin, res, since, kind:'page'|'device', key, ip, shell }

  /** 这个请求经哪条线路进来的（req 只用到 headers 与 socket）；认不出回 ''。 */
  function originOf(req) {
    const h = normalizeHelloHost(req?.headers?.host);
    if (!h) return '';
    const same = origins().filter((o) => { try { return normalizeHelloHost(new URL(o).host) === h; } catch { return false; } });
    if (same.length < 2) return same[0] || '';
    // 同一主机名的 http 与 https 各登记了一条：看协议。反代没写协议头就分不出来，宁可不归，不记到错的那条上
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() || (req.socket?.encrypted ? 'https' : '');
    return same.find((o) => o.startsWith(proto + '://')) || '';
  }
  function deviceToken(req, pathname) {
    if (req.method !== 'GET') return '';
    if (pathname === '/api/device/stream') return String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    return OLD_DEVICE_STREAM.exec(pathname)?.[1] || '';
  }

  /**
   * 每个请求进来时调（路由中间件）。只有回了成功的才算数，被拒的扫描不算。不要求登录：只给分享链接用的线路，访客本来就没登录。
   * 代价是有人从别的入口伪造 Host 访问免登录的页面时，断开的线路会显示为正常约两分半钟；这个状态只用来显示。
   */
  function note(req, res, pathname) {
    if (NOT_TRAFFIC.has(pathname)) return;
    const origin = originOf(req);
    if (!origin) return;
    const dev = deviceToken(req, pathname);
    if (dev || (req.method === 'POST' && pathname === '/api/stream')) {
      const ua = String(req.headers['user-agent'] || ''), ip = sourceIp(req);
      const s = { origin, res, since: now(), ip, kind: dev ? 'device' : 'page', shell: /Electron\//i.test(ua), key: hash(dev || credOf(req) + '|' + ua + '|' + ip) };
      streams.add(s);
      res.once('close', () => streams.delete(s));
      return;
    }
    res.once('finish', () => { if (res.statusCode < 400) last.set(origin, now()); });
  }

  const live = (origin) => [...streams].filter((s) => s.origin === origin && s.res.headersSent && s.res.statusCode === 200 && !s.res.writableEnded);

  return {
    note, originOf,
    /** 最近一次真实请求的时刻（含长连接建立的时刻）；没有回 0。系统时钟往回调过时，记在未来的那些不算。 */
    lastAt: (origin) => Math.max(0, ...[last.get(origin) || 0, ...live(origin).map((s) => s.since)].filter((x) => x <= now())),
    /** 连着的设备数。桌面客户端一台电脑有两条长连接（页面 + 设备通道），同一来源地址的算一台。 */
    devices(origin) {
      const all = live(origin);
      const pages = new Set(all.filter((s) => s.kind === 'page').map((s) => s.key));
      const shells = new Set(all.filter((s) => s.kind === 'page' && s.shell).map((s) => s.ip));
      const agents = new Set(all.filter((s) => s.kind === 'device' && !shells.has(s.ip)).map((s) => s.key));
      return pages.size + agents.size;
    },
    forget: (origin) => last.delete(origin),
  };
}
