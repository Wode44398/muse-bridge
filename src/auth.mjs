// Token-based auth (Bearer header OR `bridge_auth` cookie) for the phone-facing
// server, plus the NO_AUTH escape hatch for the loopback-only desktop console.
//
// Cookie auth is the durable "stay logged in" path — iOS Safari (esp. home-
// screen PWA) drops localStorage on refresh, but cookies survive, so the phone
// stops re-prompting on every cold load. Comparisons use timingSafeEqual to
// defeat short-circuit timing leaks.
//
// 管理员凭据有两种（三端拆分 P4）：
//   主令牌   —— config.json 的 token（或只存哈希的 tokenHash）。只在「用访问令牌登录」那一下用；
//   管理员会话 —— 登录 / 扫码确认时铸的随机令牌（users.mjs，sessions.json 里只存哈希），浏览器 cookie
//               与 localStorage 里放的是它而不是主令牌，控制台能逐个吊销。会话绑在主令牌指纹（gen）上，
//               主令牌一换全部作废。
// 老客户端仍拿主令牌当 Bearer 用——照认，行为不变。

import { timingSafeEqual, createHash } from 'node:crypto';
import { INTERNAL_IDENTITY } from './runtime/identity.mjs';

const sha256hex = (s) => createHash('sha256').update(String(s)).digest('hex');

// createAuth(token, noAuth, { tokenHash, isAdminSession }) returns the small bundle
// of helpers + cookie strings the rest of the server uses.
// isUserSession(tok)：这张令牌是不是一张有效的账号会话（users.getSession 命中、且这台主机认它）——
// 显式带来的账号会话压过残留的管理员 cookie，见 adminCredential。
export function createAuth(token, noAuth, { tokenHash = '', isAdminSession = null, isUserSession = null } = {}) {
  const expectedHash = token ? sha256hex(token) : String(tokenHash || '').toLowerCase();
  // 主令牌指纹：管理员会话记在它名下，换令牌即失效。只取前 16 位，不足以反推令牌。
  const gen = expectedHash ? expectedHash.slice(0, 16) : '';

  function tokenMatches(candidate) {
    if (typeof candidate !== 'string' || !candidate) return false;
    if (token) {
      const provided = Buffer.from(candidate);
      const expected = Buffer.from(token);
      if (provided.length !== expected.length) return false;
      return timingSafeEqual(provided, expected);
    }
    if (!expectedHash) return false;
    const a = Buffer.from(sha256hex(candidate)), b = Buffer.from(expectedHash);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  const sessionMatches = (candidate) => !!(candidate && isAdminSession && isAdminSession(candidate, gen));

  function getCookie(req, name) {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return '';
  }

  // ?token= 只对这些 GET 资源路径生效——<img>/<video>/下载链接加不了 Authorization 头、
  // 跨源也不带 cookie，离线壳只能用查询参数携带。之前全路由都收 ?token=，admin 令牌
  // 会随手散进 cloudflare 访问日志/浏览器历史/Referer；收敛到真正需要的白名单。
  const QTOKEN_PATHS = ['/api/vertex/media', '/api/app/download', '/api/file', '/api/upload/raw', '/api/codex/artifact', '/api/agy/artifact', '/api/claude/artifact', '/api/tool-image'];

  // Raw query token only on the media/download allow-list above. identify()
  // also consumes this for ordinary user sessions; authOk uses it only for the
  // admin credential, so a Pro user's resource URL never becomes admin.
  function queryToken(req) {
    try {
      const u = new URL(req.url, 'http://x');
      // dimensio 的两类 <img>/下载直链：产物文件（artifact）与会话资产（assets/<哈希名>，截图卡用）。
      const isHarnessArtifact = /^\/api\/harness\/api\/sessions\/[^/]+\/(?:artifact|assets\/[^/]+)$/.test(u.pathname);
      if (req.method === 'GET' && (isHarnessArtifact || QTOKEN_PATHS.some((p) => u.pathname === p || u.pathname.startsWith(p + '/')))) {
        return u.searchParams.get('token') || '';
      }
    } catch {}
    return '';
  }

  // 取 Authorization: Bearer 的原始 token（不校验）。admin 用它比对主令牌 / 管理员会话；
  // user 用它去 getSession——离线 apk 跨源不带 cookie，user 会话只能靠这条 Bearer 通道。
  function bearerToken(req) {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers['authorization'] || '');
    return m ? m[1].trim() : '';
  }

  // 这个请求凭什么是管理员：'noauth'（本机无鉴权控制台）| 'master'（主令牌）| 'session'（管理员会话）| null。
  // token = 命中的那个凭据原文（登录时据此决定要不要铸会话、登出时据此吊销哪一张）。
  // 显式凭据（Bearer / 白名单 ?token=）先于环境 cookie：本机存了几个账号快捷切换时，切到普通账号的页面带的是
  // 那个账号的 Bearer，浏览器里可能还残留着管理员的 bridge_auth cookie——以前 cookie 也算管理员凭据，切过去仍是管理员。
  // 现在显式凭据是一张有效的账号会话 → 不是管理员（只会降权）；显式凭据无效 / 没带 → 照旧看 cookie。
  // 12-13：进程内请求（agent 接口经 internalRequest 调现成路由，身份挂在 INTERNAL_IDENTITY 这个 Symbol 上，网络伪造不了）
  // 带的是主机管理员身份时也算管理员凭据——主机自己的 agent 要能像人一样操作控制台（用户、邀请、额度、号池……）。
  // 成员身份（kind 'user'）照旧不是；「只认本机直连」的那几个动作还看 socket，进程内请求的地址是文档保留段，过不了。
  function adminCredential(req) {
    if (noAuth) return { via: 'noauth', token: '' };
    const iid = req && req[INTERNAL_IDENTITY];
    if (iid) return iid.kind === 'admin' ? { via: 'internal', token: '' } : null;
    const explicit = [bearerToken(req), queryToken(req)].filter(Boolean);
    for (const c of explicit) if (tokenMatches(c)) return { via: 'master', token: c };
    for (const c of explicit) if (sessionMatches(c)) return { via: 'session', token: c };
    if (isUserSession && explicit.some((c) => isUserSession(c))) return null;
    const ck = getCookie(req, 'bridge_auth');
    if (ck && tokenMatches(ck)) return { via: 'master', token: ck };
    if (ck && sessionMatches(ck)) return { via: 'session', token: ck };
    return null;
  }
  function authOk(req) { return !!adminCredential(req); }

  // 这次请求最后认的是哪张凭据（原文；无鉴权 / 进程内请求 / 没有凭据 → ''）。次序同上，账号那半同 identity.mjs makeIdentify：
  // 判「来的是不是 agent 密钥」要看生效的那张，浏览器里残留的另一张不算数。
  function effectiveToken(req) {
    const a = adminCredential(req);
    if (a) return a.token;
    if (req[INTERNAL_IDENTITY]) return '';
    return [bearerToken(req), queryToken(req), getCookie(req, 'bridge_user')].find((c) => c && isUserSession && isUserSession(c)) || '';
  }

  // Cookie 的 Secure 标志按请求实际协议决定：cloudflared 隧道带 X-Forwarded-Proto:https
  // → Secure；局域网明文 http 直连无此头 → 不带 Secure（否则浏览器拒存 cookie，
  // 普通用户在 LAN 下登录永远卡住——admin 有 localStorage Bearer 兜底，用户没有）。
  const isSecure = (req) => req.headers['x-forwarded-proto'] === 'https' || !!(req.socket && req.socket.encrypted);
  const flags = (req) => `Path=/; HttpOnly; ${isSecure(req) ? 'Secure; ' : ''}SameSite=Lax`;
  // 管理员 cookie 里放的是管理员会话令牌（不再是主令牌本身）。
  const authCookie = (req, value) => `bridge_auth=${encodeURIComponent(value)}; Max-Age=31536000; ${flags(req)}`;
  const clearAuthCookie = (req) => `bridge_auth=; Max-Age=0; ${flags(req)}`;
  // Multi-user (Phase 1): the user session cookie holds a random session token
  // (NOT the password), resolved to an account via users.getSession.
  const userCookie = (req, t) => `bridge_user=${encodeURIComponent(t)}; Max-Age=31536000; ${flags(req)}`;
  const clearUserCookie = (req) => `bridge_user=; Max-Age=0; ${flags(req)}`;

  return { gen, tokenMatches, getCookie, bearerToken, queryToken, adminCredential, authOk, effectiveToken, authCookie, clearAuthCookie, userCookie, clearUserCookie };
}
