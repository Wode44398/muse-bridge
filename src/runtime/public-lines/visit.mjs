// 服务器从公网地址回访自己的那一次请求。
//
// 直连：不走出站代理（全局 fetch 被 net-proxy 挂了代理，本机代理会把部分域名搅坏），所以用 node:http(s) 自带的 Agent。
// 只取状态码与几 KB 正文给检查用，不跟随重定向；正文不回给前端——地址是管理员填的，别让它变成借服务器读内网的口子。
import http from 'node:http';
import https from 'node:https';
import { describeProbeError } from '../public-access.mjs';

const MAX_BYTES = 4096;
export const DAY = 86_400_000;

export function certInfo(peer, now = Date.now()) {
  const until = peer && peer.valid_to ? Date.parse(peer.valid_to) : NaN;
  return Number.isFinite(until) ? { validTo: until, daysLeft: Math.floor((until - now) / DAY) } : null;
}

// 只给错误种类与错误码，不带原始报错文字（里面会有解析出来的内网地址）
function netError(e) {
  const code = String(e?.code || '');
  if (code === 'ETIMEDOUT' || code === 'ETIME') return { error: '超时', tls: false };
  const text = describeProbeError(e);
  if (text === '证书错误' || /^(ERR_TLS|ERR_SSL|EPROTO|CERT_|UNABLE_TO|SELF_SIGNED|DEPTH_ZERO)/.test(code)) return { error: '证书错误', tls: true, code };
  return { error: ['超时', '域名解析失败', '连接被拒绝', '连接被重置'].includes(text) ? text : (code || '网络错误'), tls: false };
}

/**
 * GET 一次。永不抛：
 *   { reached:true, status, body, ms, cert } | { reached:false, error, tls, ms, cert:null }
 * headers = 额外的请求头。lookup / ca 只有测试会传（把示例域名指到回环、信任临时证书）。
 */
export function visit(url, { timeoutMs = 8000, lookup, ca, headers = {} } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const secure = u.protocol === 'https:';
    const mod = secure ? https : http;
    const agent = new mod.Agent({ keepAlive: false, ...(secure ? { maxCachedSessions: 0 } : {}) });
    const t0 = Date.now();
    let cert = null, done = false, req = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { req?.destroy(); agent.destroy(); } catch {}
      resolve({ ms: Date.now() - t0, cert, ...r });
    };
    const timer = setTimeout(() => finish({ reached: false, error: '超时', tls: false }), timeoutMs);
    try {
      req = mod.request({
        protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (secure ? 443 : 80),
        path: u.pathname + u.search, method: 'GET', agent,
        headers: { host: u.host, 'user-agent': 'bridge-line-check', accept: 'application/json', 'cache-control': 'no-store', ...headers },
        ...(lookup ? { lookup } : {}), ...(ca ? { ca } : {}),
      }, (res) => {
        if (secure) { try { cert = certInfo(res.socket.getPeerCertificate()); } catch {} }
        const parts = []; let size = 0;
        const end = () => finish({ reached: true, status: res.statusCode || 0, body: Buffer.concat(parts).toString('utf8') });
        res.on('data', (d) => { size += d.length; if (size > MAX_BYTES) { parts.length = 0; end(); } else parts.push(d); });
        res.on('end', end);
        res.on('error', (e) => finish({ reached: false, ...netError(e) }));
      });
      req.on('error', (e) => finish({ reached: false, ...netError(e) }));
      req.end();
    } catch (e) { finish({ reached: false, ...netError(e) }); }
  });
}
