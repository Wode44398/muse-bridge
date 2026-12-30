// 连接器的 OAuth 客户端：两种来历。
//   · 动态注册（RFC 7591，POST /oauth/register）：客户端先来登记，拿到 bcl_ 开头的 client_id，台账在 grants.mjs。
//   · 客户端元数据文档（CIMD，MCP 2025-11-25）：client_id 本身就是一个 https 地址，授权时现取那份 JSON 认它是谁。
//     claude.ai / Claude Desktop / 手机 App 用 Anthropic 托管的那份，Claude Code 用 https://claude.ai/oauth/claude-code-client-metadata。
//   · 手动登记（kind:'manual'）：用户在设置里登记、把编号填给不会自己登记的客户端（如 Muse）；台账同在 grants.mjs。
// 回调地址一律整串比对；回环地址（127.0.0.1 / [::1] / localhost）不比端口（RFC 8252 7.3，Claude Code 每次换端口）。

import dns from 'node:dns/promises';
import net from 'node:net';
import { getClient } from '../grants.mjs';

const MAX_URI = 2000;
const CIMD_TTL_MS = 60 * 60 * 1000;
const CIMD_FAIL_TTL_MS = 60 * 1000;
const CIMD_MAX_BYTES = 64 * 1024;
const CIMD_TIMEOUT_MS = 5000;
const BAD_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:']);

export const isLoopbackHost = (h) => {
  const x = String(h || '').toLowerCase().replace(/^\[|\]$/g, '');
  return x === 'localhost' || x === '::1' || /^127\.\d+\.\d+\.\d+$/.test(x);
};

/** 一个回调地址能不能登记：https；回环的 http；或私有协议（原生应用，如 cursor://）。不能带片段。 */
export function redirectUriAllowed(u) {
  if (typeof u !== 'string' || !u || u.length > MAX_URI) return false;
  let url;
  try { url = new URL(u); } catch { return false; }
  if (url.hash) return false;
  if (BAD_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === 'https:') return !!url.hostname;
  if (url.protocol === 'http:') return isLoopbackHost(url.hostname);
  // 私有协议：至少两个字符、不是上面那些危险协议
  return /^[a-z][a-z0-9+.-]{1,40}:$/i.test(url.protocol);
}

/** 这次请求的回调地址是不是登记过的那几个之一（回环不比端口）。 */
export function redirectMatches(registered, requested) {
  if (typeof requested !== 'string' || !requested) return false;
  for (const r of registered || []) {
    if (r === requested) return true;
    let a, b;
    try { a = new URL(r); b = new URL(requested); } catch { continue; }
    if (a.protocol === 'http:' && b.protocol === 'http:' && isLoopbackHost(a.hostname) && isLoopbackHost(b.hostname)
      && a.hostname.toLowerCase() === b.hostname.toLowerCase() && a.pathname === b.pathname && a.search === b.search) return true;
  }
  return false;
}

/** 动态注册请求 → { meta } 或 { error, why }（错误码按 RFC 7591 3.2.2）。 */
export function validateRegistration(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!b) return { error: 'invalid_client_metadata', why: '请求体应为 JSON 对象' };
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris : null;
  if (!uris || !uris.length) return { error: 'invalid_redirect_uri', why: '缺少 redirect_uris' };
  if (uris.length > 10) return { error: 'invalid_redirect_uri', why: 'redirect_uris 最多 10 个' };
  for (const u of uris) if (!redirectUriAllowed(u)) return { error: 'invalid_redirect_uri', why: '回调地址不被接受：' + String(u).slice(0, 200) };
  const grantTypes = Array.isArray(b.grant_types) ? b.grant_types : ['authorization_code'];
  if (!grantTypes.includes('authorization_code')) return { error: 'invalid_client_metadata', why: '只支持 authorization_code（可附 refresh_token）' };
  if (grantTypes.some((g) => g !== 'authorization_code' && g !== 'refresh_token')) return { error: 'invalid_client_metadata', why: '不支持的 grant_types' };
  const responseTypes = Array.isArray(b.response_types) ? b.response_types : ['code'];
  if (responseTypes.some((r) => r !== 'code')) return { error: 'invalid_client_metadata', why: '只支持 response_types=["code"]' };
  // RFC 7591 缺省是 client_secret_basic；MCP 客户端几乎都声明 none（公开客户端 + PKCE）
  const authMethod = b.token_endpoint_auth_method == null ? 'client_secret_basic' : String(b.token_endpoint_auth_method);
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(authMethod)) return { error: 'invalid_client_metadata', why: '不支持的 token_endpoint_auth_method：' + authMethod };
  const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
  return {
    meta: {
      redirectUris: uris.map(String), authMethod, name: str(b.client_name, 120), uri: str(b.client_uri, 500),
      scope: str(b.scope, 200), grantTypes, responseTypes,
    },
  };
}

// ── 客户端元数据文档 ────────────────────────────────────────────────────────
// 取的是客户端自己给的地址：只走 https、443、不跟跳转，解析出来是内网 / 回环地址的不取（别让授权页成为探内网的跳板）。
// 出站代理的假地址段（198.18.0.0/15，Clash fake-ip）照常放行：那是本机代理接管的公网域名。
export function isUrlClientId(id) {
  if (typeof id !== 'string' || id.length > MAX_URI) return false;
  try { const u = new URL(id); return u.protocol === 'https:' && u.pathname !== '/' && !u.hash && !u.username && !u.password; } catch { return false; }
}

function privateIp(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === '::1' || x === '::') return true;
    if (x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb')) return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    return m ? privateIp(m[1]) : false;
  }
  return true;
}

async function hostIsPublic(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return !privateIp(h);
  if (isLoopbackHost(h) || !h.includes('.') || /\.(local|lan|internal|home\.arpa|localhost)$/i.test(h)) return false;
  try {
    const all = await dns.lookup(h, { all: true });
    return all.length > 0 && all.every((r) => !privateIp(r.address));
  } catch { return false; }
}

const cimdCache = new Map();   // url → { at, ok, client?, why? }
let fetchImpl = (...a) => fetch(...a);
export function _setCimdFetchForTest(fn) { fetchImpl = fn || ((...a) => fetch(...a)); cimdCache.clear(); }

async function fetchCimd(url) {
  const u = new URL(url);
  if (u.port && u.port !== '443') throw new Error('只取 443 端口上的客户端文档');
  if (!(await hostIsPublic(u.hostname))) throw new Error('客户端文档的地址不是公网地址');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CIMD_TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { redirect: 'manual', signal: ac.signal, headers: { accept: 'application/json' } });
    if (r.status !== 200) throw new Error('客户端文档返回 ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > CIMD_MAX_BYTES) throw new Error('客户端文档太大');
    let doc;
    try { doc = JSON.parse(buf.toString('utf8')); } catch { throw new Error('客户端文档不是 JSON'); }
    return doc;
  } finally { clearTimeout(timer); }
}

/** 取并校验 CIMD → 客户端记录（形状同动态注册的那份）。失败抛错（文案给授权页用）。 */
async function cimdClient(url, now = Date.now()) {
  const hit = cimdCache.get(url);
  if (hit && now - hit.at < (hit.ok ? CIMD_TTL_MS : CIMD_FAIL_TTL_MS)) {
    if (hit.ok) return hit.client;
    throw new Error(hit.why);
  }
  try {
    const doc = await fetchCimd(url);
    if (!doc || typeof doc !== 'object' || doc.client_id !== url) throw new Error('客户端文档里的 client_id 和它的地址对不上');
    const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((x) => typeof x === 'string' && redirectUriAllowed(x)).slice(0, 20) : [];
    if (!uris.length) throw new Error('客户端文档里没有可用的 redirect_uris');
    const auth = doc.token_endpoint_auth_method == null ? 'none' : String(doc.token_endpoint_auth_method);
    if (auth !== 'none') throw new Error('这个客户端要用 ' + auth + ' 认证，bridge 只支持公开客户端（none + PKCE）');
    const host = new URL(url).hostname.toLowerCase();
    const name = typeof doc.client_name === 'string' ? doc.client_name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) : '';
    const client = { id: url, kind: 'cimd', name, host, uri: typeof doc.client_uri === 'string' ? doc.client_uri.slice(0, 500) : '', redirectUris: uris, authMethod: 'none' };
    cimdCache.set(url, { at: now, ok: true, client });
    if (cimdCache.size > 200) cimdCache.delete(cimdCache.keys().next().value);
    return client;
  } catch (e) {
    const why = e?.name === 'AbortError' ? '取客户端文档超时' : String(e?.message || e).slice(0, 200);
    cimdCache.set(url, { at: now, ok: false, why });
    throw new Error(why);
  }
}

/**
 * client_id → 客户端（动态注册的从台账取，URL 形式的现取文档）。认不出抛错。
 * 返回 { id, kind, name, host, redirectUris, authMethod, secretHash? }；host = 授权页上「是谁在要」的显示依据
 * （CIMD 用文档地址的主机名——名字是对方自己写的，不可信；动态注册的没有可信来源，显示「未验证」）。
 */
export async function resolveClient(clientId) {
  const id = String(clientId || '');
  if (!id) throw new Error('缺少 client_id');
  if (isUrlClientId(id)) return cimdClient(id);
  const c = getClient(id);
  if (!c) throw new Error('不认识这个客户端编号（client_id）。要求手填客户端编号的客户端（如 Muse），先在 bridge 的 设置 › Agent 接入 › MCP 接入 里「登记客户端」，把得到的编号填过去；自动注册的客户端，在客户端里删掉连接器后重新添加。');
  return { ...c, host: '' };
}

export function _clearCimdCacheForTest() { cimdCache.clear(); }
