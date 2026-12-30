// 连接器的 OAuth 授权服务器（bridge 自己当授权服务器，资源就是 /mcp）。照 MCP 授权规范（2025-03-26 / 06-18 / 11-25）与
// Claude 连接器文档的硬要求写：
//   GET  /.well-known/oauth-protected-resource[/mcp]   资源元数据（RFC 9728）：resource 必须和用户填的地址一字不差
//   GET  /.well-known/oauth-authorization-server       授权服务器元数据（RFC 8414）：同时开 CIMD（还要列 none）与动态注册
//   POST /oauth/register                               动态注册（RFC 7591，JSON）
//   GET  /oauth/authorize                              授权页：已登录 bridge → 确认页；没登录 → 「在 bridge 里确认」
//   POST /oauth/authorize                              表单提交：allow / deny / ask（发确认请求到 bridge）
//   GET  /oauth/authorize/status                       等待页轮询（在 bridge 里批了就签授权码、给出跳回地址）
//   POST /oauth/token                                  换令牌（表单编码；授权码 + PKCE S256，或刷新令牌）
//   POST /oauth/revoke                                 吊销（RFC 7009）
// 授权页不信对方自报的名字：CIMD 客户端显示文档地址的域名（已验证），动态注册的标「未验证」；回调地址的主机名一律写明。

import { createHash, randomBytes } from 'node:crypto';
import { readBody } from '../../runtime/body.mjs';
import { contextFor } from '../../runtime/identity.mjs';
import { getUser, accountId } from '../../users.mjs';
import { ownerKey } from '../../runtime/principal.mjs';
import { connectorSettings } from '../settings.mjs';
import {
  issueCode, takeCode, createGrant, refreshGrant, revokeToken, registerClient, clientSecretOk, getClient, bindManualRedirect,
} from '../grants.mjs';
import { resolveClient, redirectMatches, validateRegistration, isUrlClientId, isLoopbackHost, redirectUriAllowed } from './clients.mjs';
import { askLogin, getItem, cancelItem } from '../approvals.mjs';
import { consentPage, askPage, waitPage, messagePage, pageHeaders, newNonce, langOf, pageText } from './page.mjs';

export const MCP_PATH = '/mcp';
const AREQ_TTL_MS = 15 * 60 * 1000;
const MAX_AREQS = 300;
const REGISTER_PER_HOUR = 30;
const ASK_PER_HOUR = 12;   // 「发送确认请求」每个来源 IP 一小时的上限：每发一次用户手机就响一次

// ── 地址 ───────────────────────────────────────────────────────────────────
// 按这次请求的主机名算（Cloudflare 隧道与香港线路各是各的域名，元数据里的地址要和客户端看到的一致）。
export function requestOrigin(req) {
  const raw = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const host = /^[A-Za-z0-9.\-:[\]]{1,255}$/.test(raw) ? raw : 'localhost';
  const p = String(req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http')).split(',')[0].trim().toLowerCase();
  return (p === 'https' ? 'https' : 'http') + '://' + host;
}
export const resourceOf = (origin) => origin + MCP_PATH;
export const prmUrlOf = (origin) => origin + '/.well-known/oauth-protected-resource' + MCP_PATH;
export const SCOPE_STRING = 'bridge full';

/** 401 的 WWW-Authenticate：Claude 只在 401 上认它，靠 resource_metadata 找到授权服务器。 */
export function wwwAuthenticate(origin, { error = '', desc = '' } = {}) {
  const parts = [];
  if (error) parts.push(`error="${error}"`);
  // 响应头只能是 Latin-1：说明文字只留 ASCII 可见字符
  if (desc) parts.push(`error_description="${String(desc).replace(/[^\x20-\x7e]|["\\]/g, ' ').trim()}"`);
  parts.push(`resource_metadata="${prmUrlOf(origin)}"`, `scope="${SCOPE_STRING}"`);
  return 'Bearer ' + parts.join(', ');
}

export function protectedResourceMetadata(origin) {
  return {
    resource: resourceOf(origin),
    authorization_servers: [origin],
    scopes_supported: ['bridge', 'full'],
    bearer_methods_supported: ['header'],
    resource_name: 'bridge',
    resource_documentation: origin + '/agent/manual/connector',
  };
}
export function authorizationServerMetadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register',
    revocation_endpoint: origin + '/oauth/revoke',
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    // none 必须在：Claude 只在这里有 none 且开了 CIMD 时才用它托管的客户端文档（否则退回动态注册）
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: ['bridge', 'full', 'offline_access'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: origin + '/agent/manual/connector',
  };
}

// ── 小工具 ─────────────────────────────────────────────────────────────────
const sendJson = (res, code, obj, extra = {}) => {
  if (res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Pragma: 'no-cache', ...extra });
  res.end(JSON.stringify(obj));
};
const oauthError = (res, code, error, desc) => sendJson(res, code, { error, ...(desc ? { error_description: desc } : {}) });
function sendPage(res, code, nonce, html) { if (res.writableEnded) return; res.writeHead(code, pageHeaders(nonce)); res.end(html); }

async function readForm(req, max = 64 * 1024) {
  const raw = await readBody(req, max);
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/json')) {
    try { const o = JSON.parse(raw || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v == null ? '' : String(v)])) : {}; } catch { return null; }
  }
  return Object.fromEntries(new URLSearchParams(raw || ''));
}

const b64urlSha256 = (s) => createHash('sha256').update(String(s)).digest('base64url');
const hostOf = (u) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.host : x.protocol.replace(/:$/, '') + '://'; } catch { return ''; } };
const loopbackUri = (u) => { try { const x = new URL(u); return x.protocol === 'http:' && isLoopbackHost(x.hostname); } catch { return false; } };

function withParams(uri, params) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  return u.toString();
}

/** 请求的 scope → 这次要的档（bridge / full）。什么都没写当两样都要（资源元数据列的就是这两样）。 */
export function parseScopes(raw) {
  const want = String(raw || '').split(/\s+/).filter(Boolean);
  const known = want.filter((s) => s === 'bridge' || s === 'full');
  if (!known.length) return ['bridge', 'full'];
  if (known.includes('full') && !known.includes('bridge')) known.unshift('bridge');
  return [...new Set(known)];
}
export const scopeString = (scope) => (scope === 'full' ? 'bridge full' : 'bridge');

// resource 参数（RFC 8707）：只要指的是这台服务器的 /mcp（哪条线路的域名都行）
export function resourceAcceptable(resource) {
  if (!resource) return true;
  try { const u = new URL(resource); return (u.protocol === 'https:' || u.protocol === 'http:') && u.pathname.replace(/\/+$/, '') === MCP_PATH; } catch { return false; }
}

// ── 进行中的授权请求（内存）─────────────────────────────────────────────────
const areqs = new Map();
function sweepAreqs(t = Date.now()) {
  for (const [k, v] of areqs) if (v.exp <= t) { if (v.approvalId) cancelItem(v.approvalId); areqs.delete(k); }
  while (areqs.size > MAX_AREQS) areqs.delete(areqs.keys().next().value);
}

function fullFor(owner, settings) {
  if (owner !== 'admin') return { allowed: false, why: 'member' };
  if (settings.allowFull === false) return { allowed: false, why: 'off' };
  return { allowed: true, why: '' };
}

/** 签授权码、拼跳回地址（成功）。手动登记、还没固定跳回地址的客户端这时固定下来；已被另一次授权固定成别的 → null。 */
function successRedirect(areq, owner, scope) {
  if (areq.bind && !bindManualRedirect(areq.client.id, areq.redirectUri)) return null;
  const code = issueCode({
    clientId: areq.client.id, redirectUri: areq.redirectUri, codeChallenge: areq.codeChallenge, owner, scope,
    resource: areq.resource, clientName: areq.client.name, clientHost: areq.client.host, redirectHost: areq.redirectHost,
  });
  return withParams(areq.redirectUri, { code, state: areq.state, iss: areq.issuer });
}
const errorRedirect = (areq, error, desc = '') => withParams(areq.redirectUri, { error, error_description: desc, state: areq.state, iss: areq.issuer });

// 授权页与批准卡上「是谁在要」：manual = 用户自己在设置里登记的（名字是登记人起的）；bind = 这次允许后固定跳回地址
const viewOf = (areq) => ({
  name: areq.client.name, host: areq.client.host, verified: areq.client.kind === 'cimd', manual: areq.client.kind === 'manual',
  bind: !!areq.bind, redirectHost: areq.redirectHost, loopbackOnly: areq.loopbackOnly,
});
const otherOwnerText = (lang) => (lang === 'en'
  ? 'This client was registered by another account. Authorize it with the account that registered it.'
  : '这个客户端是另一个账号登记的：用登记它的账号授权。');
const boundElsewhereText = (lang) => (lang === 'en'
  ? 'Another authorization already fixed this client to a different return address. Start again from the client.'
  : '另一次授权已经把这个客户端的跳回地址固定成别的了：回客户端重新发起。');

// 动态注册与「发送确认请求」的频率闸（按来源 IP；隧道后面看 CF-Connecting-IP / X-Forwarded-For 的第一个）
const regHits = new Map();
const askHits = new Map();
function ipOf(req) {
  return String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || '').trim();
}
function hourlyAllowed(map, max, req, t = Date.now()) {
  const ip = ipOf(req) || '?';
  const list = (map.get(ip) || []).filter((x) => t - x < 60 * 60 * 1000);
  if (list.length >= max) { map.set(ip, list); return false; }
  list.push(t);
  map.set(ip, list);
  if (map.size > 2000) map.delete(map.keys().next().value);
  return true;
}
const registerAllowed = (req) => hourlyAllowed(regHits, REGISTER_PER_HOUR, req);

// 客户端出示的凭据：Basic 头（RFC 6749 2.3.1，两段各自 URL 编码）或表单里的 client_id / client_secret
function clientCreds(req, form) {
  const m = /^Basic\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  if (m) {
    try {
      const raw = Buffer.from(m[1], 'base64').toString('utf8');
      const i = raw.indexOf(':');
      if (i > 0) return { id: decodeURIComponent(raw.slice(0, i)), secret: decodeURIComponent(raw.slice(i + 1)), via: 'basic' };
    } catch {}
  }
  return { id: String(form.client_id || ''), secret: String(form.client_secret || ''), via: form.client_secret ? 'post' : 'none' };
}

export function registerOAuthRoutes(router, { identify, multiUser = () => false }) {
  const prm = (req, res) => sendJson(res, 200, protectedResourceMetadata(requestOrigin(req)), { 'Cache-Control': 'public, max-age=300' });
  router.on('GET', '/.well-known/oauth-protected-resource', prm);
  router.on('GET', '/.well-known/oauth-protected-resource' + MCP_PATH, prm);
  router.on('GET', '/.well-known/oauth-authorization-server', (req, res) => sendJson(res, 200, authorizationServerMetadata(requestOrigin(req)), { 'Cache-Control': 'public, max-age=300' }));

  // ── 动态注册 ──
  router.on('POST', '/oauth/register', async (req, res) => {
    if (!connectorSettings().enabled) return oauthError(res, 403, 'access_denied', 'bridge 连接器已关闭');
    if (!registerAllowed(req)) return oauthError(res, 429, 'invalid_request', '注册太频繁，稍后再试');
    let body;
    try { body = JSON.parse((await readBody(req, 32 * 1024)) || 'null'); } catch { return oauthError(res, 400, 'invalid_client_metadata', '请求体不是 JSON'); }
    const v = validateRegistration(body);
    if (v.error) return oauthError(res, 400, v.error, v.why);
    const { client, secret } = registerClient(v.meta);
    sendJson(res, 201, {
      client_id: client.id, client_id_issued_at: Math.floor(client.createdAt / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      redirect_uris: client.redirectUris, token_endpoint_auth_method: client.authMethod,
      grant_types: v.meta.grantTypes, response_types: v.meta.responseTypes,
      ...(client.name ? { client_name: client.name } : {}), ...(client.uri ? { client_uri: client.uri } : {}), ...(client.scope ? { scope: client.scope } : {}),
    });
  });

  // ── 授权页 ──
  router.on('GET', '/oauth/authorize', async (req, res, url) => {
    const lang = langOf(req);
    const d = pageText(lang);
    const nonce = newNonce();
    const fail = (text) => sendPage(res, 400, nonce, messagePage({ lang, nonce, head: d.errorHead, text }));
    const settings = connectorSettings();
    if (!settings.enabled) return sendPage(res, 403, nonce, messagePage({ lang, nonce, head: d.errorHead, text: lang === 'en' ? 'The bridge connector is turned off on this server.' : '这台服务器的 bridge 连接器关着（设置 › Agent 接入 › MCP 接入，旧版在「连接器」一节）。' }));
    const p = url.searchParams;
    let client;
    try { client = await resolveClient(p.get('client_id')); } catch (e) { return fail(String(e?.message || e)); }
    let redirectUri = p.get('redirect_uri') || '';
    // 手动登记、还没固定跳回地址：这次带来的地址要合格，用户允许时固定下来
    const bind = client.kind === 'manual' && !(client.redirectUris || []).length;
    if (bind) {
      if (!redirectUriAllowed(redirectUri)) return fail(lang === 'en' ? 'This request has no usable return address (redirect_uri).' : '这次请求没带可用的跳回地址（redirect_uri）。');
    } else {
      if (!redirectUri && client.redirectUris.length === 1) redirectUri = client.redirectUris[0];
      // 回调地址对不上：不能跳回去报错（那正是攻击者想要的去处），就地报
      if (!redirectMatches(client.redirectUris, redirectUri)) return fail(lang === 'en' ? 'The redirect address does not match what the client registered.' : '回调地址和客户端登记的不一致。');
    }
    const issuer = requestOrigin(req);
    const areq0 = { redirectUri, state: p.get('state') || '', issuer };
    const back = (error, desc) => { res.writeHead(302, { Location: errorRedirect(areq0, error, desc), 'Cache-Control': 'no-store' }); res.end(); };
    if (p.get('response_type') !== 'code') return back('unsupported_response_type', 'only response_type=code');
    const cc = p.get('code_challenge') || '';
    if ((p.get('code_challenge_method') || 'plain') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(cc)) return back('invalid_request', 'PKCE with S256 is required');
    const resource = p.get('resource') || '';
    if (!resourceAcceptable(resource)) return back('invalid_target', 'unknown resource');
    sweepAreqs();
    const redirectHost = hostOf(redirectUri);
    const manual = client.kind === 'manual';
    const areq = {
      id: randomBytes(12).toString('base64url'), csrf: randomBytes(18).toString('base64url'), exp: Date.now() + AREQ_TTL_MS,
      client: { id: client.id, kind: client.kind, name: client.name || '', host: client.host || '', owner: manual ? (client.owner || 'admin') : '' },
      redirectUri, redirectHost, bind,
      loopbackOnly: (bind ? [redirectUri] : client.redirectUris).every(loopbackUri), state: p.get('state') || '', codeChallenge: cc, scopes: parseScopes(p.get('scope')),
      resource, issuer, approvalId: '', redirect: '',
    };
    areqs.set(areq.id, areq);
    const view = viewOf(areq);
    const id = identify(req);
    if (id && (id.kind === 'admin' || id.kind === 'user')) {
      const ctx = contextFor(id);
      if (manual && ctx.key !== areq.client.owner) { areqs.delete(areq.id); return fail(otherOwnerText(lang)); }
      const full = fullFor(ctx.key, settings);
      return sendPage(res, 200, nonce, consentPage({
        lang, nonce, req: areq.id, csrf: areq.csrf, client: view, who: ctx.kind === 'admin' ? d.host : (ctx.name || ctx.user),
        fullAsked: areq.scopes.includes('full'), fullAllowed: full.allowed, fullWhy: full.why === 'member' ? d.scopeFullMember : d.scopeFullOff,
      }));
    }
    sendPage(res, 200, nonce, askPage({ lang, nonce, req: areq.id, csrf: areq.csrf, client: view, multiUser: !!multiUser() && !manual, fullAsked: areq.scopes.includes('full') }));
  });

  router.on('POST', '/oauth/authorize', async (req, res) => {
    const lang = langOf(req);
    const d = pageText(lang);
    const nonce = newNonce();
    const form = await readForm(req, 16 * 1024);
    const areq = form && areqs.get(String(form.req || ''));
    const gone = () => sendPage(res, 400, nonce, messagePage({ lang, nonce, head: d.expiredHead, text: d.expiredSub }));
    if (!areq || areq.exp <= Date.now() || String(form.csrf || '') !== areq.csrf) return gone();
    // 表单只该从授权页自己提交：带了 Origin 而且不是本站 → 拒（SameSite cookie 之外再挡一层）
    const origin = req.headers.origin;
    if (origin && origin !== 'null' && origin !== requestOrigin(req)) return sendPage(res, 403, nonce, messagePage({ lang, nonce, head: d.errorHead, text: 'cross-origin form' }));
    const settings = connectorSettings();
    if (!settings.enabled) return gone();
    const view = viewOf(areq);
    const manual = areq.client.kind === 'manual';
    const askMulti = !!multiUser() && !manual;   // 手动登记的客户端只能由登记人授权，不用填账号
    const action = String(form.action || '');
    const redirect = (to) => { res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };

    if (action === 'deny') {
      if (areq.approvalId) cancelItem(areq.approvalId);
      areqs.delete(areq.id);
      return redirect(errorRedirect(areq, 'access_denied', 'the user denied the request'));
    }
    if (action === 'allow') {
      const id = identify(req);
      if (!id || (id.kind !== 'admin' && id.kind !== 'user')) {
        return sendPage(res, 200, nonce, askPage({ lang, nonce, req: areq.id, csrf: areq.csrf, client: view, multiUser: askMulti, fullAsked: areq.scopes.includes('full') }));
      }
      const ctx = contextFor(id);
      if (manual && ctx.key !== areq.client.owner) { areqs.delete(areq.id); return sendPage(res, 403, nonce, messagePage({ lang, nonce, head: d.errorHead, text: otherOwnerText(lang) })); }
      const full = fullFor(ctx.key, settings).allowed && areq.scopes.includes('full') && form.full === '1';
      areqs.delete(areq.id);
      const to = successRedirect(areq, ctx.key, full ? 'full' : 'bridge');
      if (!to) return sendPage(res, 409, nonce, messagePage({ lang, nonce, head: d.errorHead, text: boundElsewhereText(lang) }));
      return redirect(to);
    }
    if (action === 'ask') {
      if (!hourlyAllowed(askHits, ASK_PER_HOUR, req)) {
        return sendPage(res, 429, nonce, messagePage({ lang, nonce, head: d.errorHead, text: lang === 'en' ? 'Too many requests from this network. Try again later.' : '这个网络发出的确认请求太多了，稍后再试。' }));
      }
      let owner = manual ? areq.client.owner : 'admin';
      const acct = String(form.account || '').trim();
      if (acct && askMulti) {
        const u = getUser(acct);
        if (!u || u.disabled) {
          return sendPage(res, 200, nonce, askPage({ lang, nonce, req: areq.id, csrf: areq.csrf, client: view, multiUser: askMulti, fullAsked: areq.scopes.includes('full'),
            error: lang === 'en' ? 'No such account.' : '找不到这个账号。' }));
        }
        owner = ownerKey('user', accountId(u));
      }
      if (areq.approvalId) cancelItem(areq.approvalId);
      let asked;
      try {
        asked = askLogin({ owner, client: view, scopes: areq.scopes, fullAllowed: fullFor(owner, settings).allowed });
      } catch (e) {
        return sendPage(res, 200, nonce, askPage({ lang, nonce, req: areq.id, csrf: areq.csrf, client: view, multiUser: askMulti, fullAsked: areq.scopes.includes('full'), error: String(e?.message || e) }));
      }
      areq.approvalId = asked.item.id;
      areq.exp = Math.max(areq.exp, asked.item.expiresAt + 60 * 1000);
      return sendPage(res, 200, nonce, waitPage({ lang, nonce, req: areq.id, csrf: areq.csrf, client: view, code: asked.code, expiresAt: asked.item.expiresAt }));
    }
    return gone();
  });

  router.on('GET', '/oauth/authorize/status', (req, res, url) => {
    const areq = areqs.get(String(url.searchParams.get('req') || ''));
    if (!areq || areq.csrf !== String(url.searchParams.get('csrf') || '')) return sendJson(res, 200, { state: 'gone' });
    if (areq.redirect) return sendJson(res, 200, { state: 'approved', redirect: areq.redirect });
    if (!areq.approvalId) return sendJson(res, 200, { state: 'idle' });
    const it = getItem(areq.approvalId);
    if (!it) return sendJson(res, 200, { state: 'gone' });
    if (it.status === 'pending') return sendJson(res, 200, { state: 'waiting', expiresAt: it.expiresAt });
    if (it.status === 'allowed') {
      const to = successRedirect(areq, it.owner, it.decision && it.decision.full ? 'full' : 'bridge');
      if (!to) { areqs.delete(areq.id); return sendJson(res, 200, { state: 'denied' }); }
      areq.redirect = to;
      areq.exp = Date.now() + 2 * 60 * 1000;
      return sendJson(res, 200, { state: 'approved', redirect: areq.redirect });
    }
    if (it.status === 'denied') return sendJson(res, 200, { state: 'denied', redirect: errorRedirect(areq, 'access_denied', 'the user denied the request') });
    return sendJson(res, 200, { state: 'expired' });
  });

  // ── 换令牌 ──
  router.on('POST', '/oauth/token', async (req, res) => {
    const form = await readForm(req);
    if (!form) return oauthError(res, 400, 'invalid_request', 'bad body');
    if (!connectorSettings().enabled) return oauthError(res, 400, 'invalid_grant', 'bridge 连接器已关闭');
    const cred = clientCreds(req, form);
    if (!cred.id) return oauthError(res, 401, 'invalid_client', 'missing client_id');
    if (form.client_id && cred.via === 'basic' && form.client_id !== cred.id) return oauthError(res, 401, 'invalid_client', 'client_id mismatch');
    // 机密客户端（动态注册时要了密钥的）必须出示密钥；URL 形式的 client_id 是公开客户端
    if (!isUrlClientId(cred.id)) {
      const c = getClient(cred.id);
      if (!c) return oauthError(res, 401, 'invalid_client', 'unknown client');
      if (!clientSecretOk(c, cred.secret)) return oauthError(res, 401, 'invalid_client', 'bad client credentials');
    }
    const gt = String(form.grant_type || '');
    const reply = (r) => sendJson(res, 200, {
      access_token: r.tokens.access, token_type: 'Bearer', expires_in: r.tokens.expiresIn,
      refresh_token: r.tokens.refresh, scope: scopeString(r.tokens.scope),
    });
    if (gt === 'authorization_code') {
      const verifier = String(form.code_verifier || '');
      if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return oauthError(res, 400, 'invalid_request', 'code_verifier is required');
      const t = takeCode(String(form.code || ''));
      if (t.error) return oauthError(res, 400, t.error, t.why);
      const info = t.info;
      if (info.clientId !== cred.id) return oauthError(res, 400, 'invalid_grant', 'code was issued to another client');
      if (form.redirect_uri && form.redirect_uri !== info.redirectUri) return oauthError(res, 400, 'invalid_grant', 'redirect_uri mismatch');
      if (b64urlSha256(verifier) !== info.codeChallenge) return oauthError(res, 400, 'invalid_grant', 'PKCE verification failed');
      if (form.resource && !resourceAcceptable(form.resource)) return oauthError(res, 400, 'invalid_target', 'unknown resource');
      const r = createGrant({ owner: info.owner, clientId: info.clientId, clientName: info.clientName, clientHost: info.clientHost, redirectHost: info.redirectHost, scope: info.scope });
      t.mark(r.grant.id);
      return reply(r);
    }
    if (gt === 'refresh_token') {
      const r = refreshGrant(String(form.refresh_token || ''), cred.id);
      if (r.error) return oauthError(res, 400, r.error, r.why);
      return reply(r);
    }
    return oauthError(res, 400, 'unsupported_grant_type', 'use authorization_code or refresh_token');
  });

  router.on('POST', '/oauth/revoke', async (req, res) => {
    const form = await readForm(req);
    if (form && form.token) revokeToken(String(form.token));
    sendJson(res, 200, {});
  });
}

export function _resetOAuthForTest() { areqs.clear(); regHits.clear(); askHits.clear(); }
