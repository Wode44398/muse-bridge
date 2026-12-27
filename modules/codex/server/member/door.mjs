// 门（核心 member-box/door.mjs）上的 codex：进沙箱的成员用服主共享的 Codex 账号时，他沙箱里的官方程序把请求发到这里，
// 由这里换上真凭据再发给 OpenAI。
//
//   · 只换凭据：占位的登录换成这个号真的那份（ChatGPT 登录连同它的工作区编号），别的请求头原样过去，不增不减；
//   · 只放行对话要用的几条路。账号资料、用量、连接器那些接口（/backend/…）一律当没有：那是服主账号里的东西；
//   · 每个请求都现查：此刻还给不给他用、他的 Codex 是不是真开着、服主给的额度够不够；用了多少当场入账；
//   · 这个号还剩多少、是不是撞线了、登录还有没有效，只认这里看到的上游回应——沙箱里的程序说什么都可以。
//   · ChatGPT 的登录快到期了，由服主那边的官方程序去续（account/read），Bridge 自己不碰续期接口，也不拿它另发请求。
// 不给的回 400：官方程序见了当场收场；403 它会重试五次，401 它会拿占位的登录去官方续期。为什么没给记在 lease.mjs，收尾时说清楚。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { noteDoor, lentBlock } from '@bridge/core/runtime/member-accounts/lease.mjs';
import { noteLentTokens, tokenMeter } from '@bridge/core/runtime/member-accounts/meter.mjs';
import { registerDoor } from '@bridge/core/runtime/member-box.mjs';
import { contextFor, userIdentity } from '@bridge/core/runtime/identity.mjs';
import { accountIsFrozen, getAccount } from '../pool/accounts.mjs';
import { authIn, homeOf, loginKind } from '../pool/homes.mjs';
import { ensureHost } from '../pool/hosts.mjs';
import { lendBlock } from '../pool/lend.mjs';
import { markLimited, noteHeaders, noteHealthy } from '../pool/limits.mjs';
import { expiresAt, placeholderKind } from './creds.mjs';
import { seatLive } from './launch.mjs';

const MAX_BODY = 96 << 20;   // 整段对话历史，含图片
const ROUTES = { POST: /^\/(?:responses(?:\/compact)?|images\/(?:generations|edits)|alpha\/search)$/, GET: /^\/models$/ };
const UPSTREAM = { chatgpt: 'https://chatgpt.com/backend-api/codex', apikey: 'https://api.openai.com/v1' };
let upstream = '';
/** 测试用：两种凭据都发到这个地址。 */
export function _setUpstreamForTest(url) { upstream = url || ''; }

const refuse = (res, status, message) => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { message, type: 'invalid_request_error', code: 'bridge_refused' } }));
};

/* —— 真的那份凭据 —— */

// 自己另配了地址的 API Key 账号（中转站）照它配的来；ChatGPT 登录只发给官方
function baseOf(home, kind) {
  if (upstream) return upstream;
  if (kind === 'chatgpt') return UPSTREAM.chatgpt;
  try { return /^openai_base_url\s*=\s*"(https?:\/\/[^"]+)"/m.exec(readFileSync(path.join(home, 'config.toml'), 'utf8').split(/^\[/m)[0])?.[1].replace(/\/+$/, '') || UPSTREAM.apikey; } catch { return UPSTREAM.apikey; }
}
const renewing = new Map(), renewedAt = new Map(), RENEW_GAP = 5 * 60_000;
/** 叫服主那边的官方程序续一次期。几个请求同时撞上只续一次；force（上游回了 401）隔几分钟才肯再续：请求是成员那边发的，不能让他一遍遍催。 */
async function renew(id, force) {
  if (force && Date.now() - (renewedAt.get(id) || 0) < RENEW_GAP) return;
  if (!renewing.has(id)) {
    renewedAt.set(id, Date.now());
    renewing.set(id, (async () => { await (await ensureHost(id)).request('account/read', { refreshToken: true }, 30_000); })().finally(() => renewing.delete(id)));
  }
  await renewing.get(id);
}
/** @returns {Promise<null | { kind: 'chatgpt' | 'apikey', bearer: string, workspace: string, base: string }>} */
async function credentialOf(a, { force = false } = {}) {
  const home = homeOf(a);
  let auth = authIn(home);
  if (loginKind(auth) === 'chatgpt') {
    if (force || (expiresAt(auth) && expiresAt(auth) < Date.now() + 120_000)) { try { await renew(a.id, force); } catch {} auth = authIn(home); }
  }
  const kind = loginKind(auth);
  return kind && { kind, bearer: kind === 'chatgpt' ? auth.tokens.access_token : auth.OPENAI_API_KEY, workspace: kind === 'chatgpt' ? String(auth.tokens.account_id || '') : '', base: baseOf(home, kind) };
}
/**
 * 401 是不是这份登录真的不能用了：只认上游明说的这几种。请求是成员那边拼的，别的 401（请求头对不上之类）不能算到服主的号上，
 * 不然他发一个怪请求就能让大家都用不了这个号。
 */
const DEAD = /^(?:token_expired|token_invalidated|token_revoked|invalid_api_key)$/;
function deadLogin(up, text) {
  let code = '';
  try { code = JSON.parse(text)?.error?.code; } catch {}
  return DEAD.test(String(code || '')) || DEAD.test(up.headers.get('x-openai-authorization-error') || '');
}

/* —— 一个请求 —— */

const GONE = { why: 'gone', title: '无法使用服务器的 Codex 账号', message: '管理员已停止共享此账号。' };
/** 不给的原因（给人看），能给回 null。 */
function whyNot(id, a, kind, { method, headers }) {
  const who = userIdentity(id), ctx = who && contextFor(who);
  if (!ctx?.allowCodex || !a || a.disabled || a.pending || accountIsFrozen(a) || lendBlock(ctx, a)) return GONE;
  if (!seatLive(id, a.id)) return { why: 'idle', title: '无法使用服务器的 Codex 账号', message: 'Codex 运行时才能使用服务器账号。' };
  if (!kind) return { why: 'foreign', title: '无法使用服务器的 Codex 账号', message: '请求未携带服务器提供的凭据。' };
  // 服主的 Key 可能属于几个组织、项目，挑哪个付账是服主的事；官方程序在沙箱里不会带这两个头
  if (headers['openai-organization'] || headers['openai-project']) return { why: 'foreign', title: '无法使用服务器的 Codex 账号', message: '请求指定了其他组织或项目。' };
  const over = method === 'POST' ? lentBlock(id) : null;
  return over && { why: 'quota', ...over };
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'host', 'content-length', 'accept-encoding']);
// 会带出服主是谁的、转给别人没有意义的
const DROP = new Set([...HOP, 'content-encoding', 'set-cookie', 'openai-organization', 'openai-project']);
const scrub = (text) => String(text || '').slice(0, 20_000).replace(/\b(?:org|proj|user)-[A-Za-z0-9_-]{6,}/g, '…').replace(/\bsk-[A-Za-z0-9*_-]{4,}/g, '…');

async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('请求体过大'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}

async function onDoor(req, res, { id, rest }) {
  const m = /^\/([a-z0-9-]{1,40})(\/[^?]*)(\?.*)?$/s.exec(rest);
  if (!m || !ROUTES[req.method]?.test(m[2])) return refuse(res, 404, 'not found');
  const a = getAccount(m[1]), kind = placeholderKind(req.headers.authorization), sid = String(req.headers['session-id'] || req.headers['thread-id'] || '').slice(0, 80);
  const no = whyNot(id, a, kind, req);
  if (no) { noteDoor(id, sid, no); return refuse(res, 400, `${no.title}：${no.message}`); }
  const body = await bodyOf(req);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });

  let up, cred, denied = '';
  for (let force = false; ; force = true) {
    cred = await credentialOf(a, { force });
    // 他手里的占位是另一种：服主把这个号换了登录方式。请求头、地址都是照那一种来的，不能混着配，换个进程重来
    if (!cred || cred.kind !== kind) {
      const now = cred ? { why: 'changed', title: '服务器的 Codex 账号已变更', message: '请重试此消息。' } : { why: 'gone', title: '服务器的 Codex 账号登录已失效', message: '请联系管理员。' };
      noteDoor(id, sid, now);
      return refuse(res, 400, `${now.title}：${now.message}`);
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && v != null) headers[k] = Array.isArray(v) ? v.join(', ') : v;
    headers.authorization = 'Bearer ' + cred.bearer;
    if (headers['chatgpt-account-id']) { if (cred.workspace) headers['chatgpt-account-id'] = cred.workspace; else delete headers['chatgpt-account-id']; }
    try { up = await fetch(cred.base + m[2] + (m[3] || ''), { method: req.method, headers, body: body.length ? body : undefined, signal: ac.signal, redirect: 'manual' }); }
    catch (e) { if (!ac.signal.aborted) refuse(res, 502, `无法连接 OpenAI（${e?.cause?.code || e?.name || '网络错误'}）`); return; }
    if (up.status !== 401) break;
    denied = await up.text().catch(() => '');
    if (force || kind !== 'chatgpt') break;
  }
  noteHeaders(a.id, up.headers);
  const type = up.headers.get('content-type') || 'application/json';
  if (!up.ok) {
    const text = scrub(up.status === 401 ? denied : await up.text().catch(() => ''));
    if (up.status === 401) {
      if (!deadLogin(up, denied)) return refuse(res, 400, text || '401');   // 原样的 401 不给：官方程序会拿占位的登录去官方续期
      markLimited(a.id, { until: Date.now() + 30 * 60_000, reason: 'auth' });
      noteDoor(id, sid, { acct: a.id, kind: 'auth', title: '服务器的 Codex 账号登录已失效', message: '请联系管理员。' });
      return refuse(res, 400, '服务器的 Codex 账号登录已失效');
    }
    const limit = up.status === 429 && limitOf(text);
    if (limit) { markLimited(a.id, limit); noteDoor(id, sid, { acct: a.id, kind: 'limit', until: limit.until }); }
    res.writeHead(up.status, { 'content-type': type, ...passed(up.headers) });
    res.end(text);
    return;
  }
  if (m[2].startsWith('/responses')) noteHealthy(a.id);   // 拉型号这类不花额度的成功，不说明这个号的额度恢复了
  res.writeHead(up.status, { 'content-type': type, ...passed(up.headers) });
  const meter = req.method === 'POST' ? tokenMeter({ sse: type.includes('event-stream'), sent: body.length }) : null;
  try {
    for await (const c of up.body || []) {
      meter?.feed(c);
      if (!res.write(c) && !res.destroyed) await new Promise((r) => { const go = () => { res.off('drain', go); res.off('close', go); r(); }; res.on('drain', go); res.on('close', go); });
      if (res.destroyed) break;
    }
    res.end();
  } catch { res.destroy(); } finally {
    // 半路断开的也算：已经花掉了
    if (meter) noteLentTokens({ member: id, sid, tokens: meter.total() });
  }
}
const passed = (headers) => Object.fromEntries([...headers].filter(([k]) => !DROP.has(k) && k !== 'content-type'));
/** 额度用尽（不是一时太快）。 */
function limitOf(text) {
  let e;
  try { e = JSON.parse(text)?.error; } catch {}
  if (e?.type === 'usage_limit_reached') return { until: Number(e.resets_at) * 1000 || 0, reason: 'rate-limit' };
  return /insufficient_quota|credit_balance_exhausted|spend_limit_exceeded|usage_limit_exceeded/.test(`${e?.type} ${e?.code}`) ? { until: 0, reason: 'turn-error' } : null;
}

registerDoor('codex', onDoor);
export function _resetDoorForTest() { renewing.clear(); renewedAt.clear(); }
