// 「本机直连」的唯一判据：同机工具的内部接口、把自己关在门外的管理动作、远程管理关掉时的整个管理面都认它。
//
// 三个条件缺一不可：
//   ① TCP 对端是回环地址；
//   ② 不带任何代理 / 隧道的转发头——本机上的 cloudflared、反向代理转进来的请求对端也是回环，只能靠它们写的来源头认出来；
//   ③ 请求的 Host 不是公网域名、公网 IP 或已登记的公网地址——反向代理漏写来源头时 ② 认不出来，但它原样传了 Host。同机工具
//      （client/tools/rc.mjs、cli.mjs、Codex 与 dimensio 的设备通道、桌面客户端）访问的都是 127.0.0.1，不受影响。
//
// ③ 只是兜底，不是安全边界：Host 由访客填，写成 127.0.0.1 就能绕过。反向代理必须写来源头，登记线路时会检查。
import { knownPublicOrigins } from '../config/index.mjs';
import { isPrivateHostName } from './private-host.mjs';

// 只留这一份：清单不一致时，某种反代在一处算远程、在另一处算本机
export const PROXY_MARKS = Object.freeze(['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'cf-connecting-ip', 'cf-ray', 'x-real-ip', 'forwarded']);

export const isLoopbackAddr = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

/** 只看连接与转发头（条件 ① ②）。检查反向代理写没写来源头时用它：此时不能让 ③ 把问题盖住。 */
export function looksLocal(req) {
  if (!isLoopbackAddr(String(req.socket?.remoteAddress || ''))) return false;
  return !PROXY_MARKS.some((h) => req.headers[h] != null);
}

const LOOPBACK_NAME = /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/;
const nameOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; } };

/**
 * 请求的 Host 是不是公网那一侧的：公网域名与公网 IP 一律算（没登记的别名、直接用 IP 访问也是从外面来的），内网名字只有登记成
 * 公网地址的才算。不比端口：反代常把端口丢掉。解析不了的 Host 也按「是」算。
 */
export function viaPublicHost(req) {
  const raw = String(req.headers?.host || '').trim();
  if (!raw) return false;
  const h = nameOf('http://' + raw);
  if (!h) return true;
  // 有人把公网地址填成回环地址（只在本机试用）：那时回环就是回环，不能把同机工具挡在外面
  if (LOOPBACK_NAME.test(h)) return false;
  return !isPrivateHostName(h) || knownPublicOrigins().some((o) => nameOf(o) === h);
}

export const isLocalDirect = (req) => looksLocal(req) && !viaPublicHost(req);
