// Antigravity 本机上游转发代理（路线 A 核心）：
// 启动常驻 `agy acp --cloud_code_endpoint http://127.0.0.1:<端口>/<随机键>` 后，
// agy 发往 daily-cloudcode-pa.googleapis.com 的全部 /v1internal:* 请求都先经过这里：
//   · 零配置透传：单号默认状态下记录宿主实时 Bearer token / User-Agent / project，行为与直连完全一致；
//   · 零重启切号与智能分派：对 streamGenerateContent / generateContent / countTokens 按号池路由
//     替换 Authorization 头与请求体 project 字段；
//   · 会话中无缝换号：撞 429 QUOTA_EXHAUSTED / 401 / 403 VALIDATION_REQUIRED 且尚未写出响应头时，
//     记冷却、换号并原地重发（最多 3 次），agy 侧无感知、对话不中断；
//   · 旁路解析 SSE 里的 usageMetadata 与 retrieveUserQuotaSummary，反哺计量与额度缓存；
//   · 外接模型（byok/）：往 fetchAvailableModels 的应答里加上勾给 agy 的模型，落在它们身上的推理请求不去 Google，
//     在这里翻译后发给对应的模型服务。
// 地址里的随机键分主机与注册成员两把（成员进程的命令行里看得到自己那把，拼不出主机的）：成员只看得到共享给成员的外接模型。

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { plainDispatcher, longIdleDispatcher, renewLongIdleDispatcher } from '@bridge/core/runtime/net-proxy.mjs';
import { fetchReconnect } from '@bridge/core/runtime/upstream-conn.mjs';
import {
  activeAccountId,
  getAccountInternal,
  highestTierAccountId,
  accountFrozen,
  localAccountId,
} from './accounts.mjs';
import {
  CCPA_UPSTREAM,
  noteHostAuth,
  getAccessToken,
  fetchAccountProfile,
  invalidateAccessToken,
} from './oauth.mjs';
import { noteAccountMeta } from './accounts.mjs';
import { noteQuotaFromUpstream } from './quota.mjs';
import {
  pickForRequest,
  noteLimitHit,
  dispatchBegin,
  dispatchEnd,
  seamlessActive,
  routerEnabled,
  smartActive,
  resolveAcpSessionId,
  groupOfModel,
} from './router.mjs';
import { serveByok, patchModelCatalog, scrubForGoogle, noteCatalogServed } from '../byok/index.mjs';
import { applyCompactLimits } from '../compact.mjs';
import { noteSubagentModels } from '../subagent-models.mjs';
import { controlCacheKind, controlCacheKey, readControlCache, storeControlCache, controlCacheStatus, _resetControlCacheForTest } from './control-cache.mjs';

const DEBUG = process.env.BRIDGE_AGY_UPSTREAM_DEBUG === '1';
const MAX_SWITCHES = 3;

const DROP_REQ = new Set([
  'host', 'connection', 'keep-alive', 'proxy-connection', 'proxy-authorization',
  'transfer-encoding', 'te', 'trailer', 'upgrade', 'content-length', 'accept-encoding', 'authorization',
]);
const DROP_RES = new Set([
  'connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length',
]);

export const agyUpstreamEvents = new EventEmitter();
agyUpstreamEvents.setMaxListeners(0);

let server = null;
let origin = '';
const routeKeys = { host: '', member: '' };
let starting = null;
let lastServed = '';
const servedBySid = new Map();
const seenTurnRequest = new Set(); // 记录已跑过首请求的会话，供 primary 策略区分轮次边界

let fetchOverride = null;
// 走空闲连接留 3 分钟的那个连接池：用户读完回复、打完下一句往往超过一分钟，默认池到时就把到 Google 的连接丢了，
// 下一句得经代理重新握手（0.3–1.9 秒）。连接被代理或对端悄悄掐掉时 fetchReconnect 立刻原样重发一次（只在失败来得很快时）。
// fresh：先把整池换新再发（见 fetchWithStallGuard）。
function doFetch(url, init = {}, { fresh = false } = {}) {
  if (fetchOverride) return fetchReconnect(url, init, fetchOverride);
  const pool = (fresh && renewLongIdleDispatcher()) || longIdleDispatcher() || plainDispatcher();
  return fetchReconnect(url, { ...init, ...(pool ? { dispatcher: pool } : {}) });
}

// 发出请求后多久还没收到响应头算卡死。Google 的 SSE 要等首个 token 生成才回头：正常 2.5–11 秒，长上下文 + high 思考见过
// 54、86 秒。卡死那种（2026-12-14 实测：请求发进一条在代理那头已断、却没回断开的连接）会一声不吭等满 undici 的 300 秒上限，
// 一轮里撞上几次就是十几分钟；拿到响应头之后的正文流不归它管。
const msEnv = (name, def) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : def; };
// 图片、音视频以 base64 夹在正文里，字节多、token 不多
const mediaBytes = (parts) => (Array.isArray(parts) ? parts : []).reduce((n, p) => n + (p?.inlineData?.data?.length || 0) + mediaBytes(p?.functionResponse?.parts), 0);
/**
 * 这条推理请求等多久算卡死。文字过 150 万字节（约 40 万 token 起）的多等一倍：首个 token 本来就慢，误判成卡死重发一次，
 * 几十万 token 的额度就白花了。封顶要低于 undici 等响应头的 300 秒，不然它先断开，轮不到换连接重发。
 */
export function inferStall(bytes, body) {
  const media = (body?.request?.contents || []).reduce((n, c) => n + mediaBytes(c?.parts), 0);
  return bytes - media > 1_500_000 ? Math.max(STALL_MS.infer, Math.min(STALL_MS.infer * 2, 280_000)) : STALL_MS.infer;
}
const STALL_MS = {
  infer: msEnv('BRIDGE_AGY_STALL_MS', 120_000),          // streamGenerateContent / generateContent
  quick: msEnv('BRIDGE_AGY_QUICK_STALL_MS', 45_000),     // countTokens 与几样认得的控制面请求：都是小应答
};
const SLOW_LOG_MS = 30_000;

class UpstreamStall extends Error {
  constructor(ms) {
    super(`上游 ${Math.round(ms / 1000)} 秒没有回应`);
    this.code = 'AGY_UPSTREAM_STALL';
  }
}
const isStall = (e) => e?.code === 'AGY_UPSTREAM_STALL';
const fmtSec = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;

// 「fetch failed」本身看不出原因：把 cause 链上的错误码带上（UND_ERR_HEADERS_TIMEOUT、ECONNRESET…）
function errDetail(e) {
  const codes = [];
  for (let x = e, i = 0; x && i < 4; x = x.cause, i++) if (x.code && !codes.includes(x.code)) codes.push(x.code);
  const msg = e?.message || String(e);
  return codes.length ? `${msg}（${codes.join(' / ')}）` : msg;
}

/**
 * doFetch 加看门狗：stallMs 内没收到响应头就中断，把长空闲连接池整个换新后原样重发一次（同批借出的连接多半一起断了）；
 * 重发也卡住就抛 UpstreamStall，交回 agy 自己的重试。调用方自己中断（agy 断开）照常抛出、不重发。
 * 只用在请求体能重放的请求上（这里一律是 Buffer）。
 */
async function fetchWithStallGuard(url, init, stallMs, label) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const stall = new UpstreamStall(stallMs);
    const timer = setTimeout(() => ctl.abort(stall), stallMs);
    const t0 = Date.now();
    try {
      const signal = init.signal ? AbortSignal.any([init.signal, ctl.signal]) : ctl.signal;
      const up = await doFetch(url, { ...init, signal }, { fresh: attempt > 0 });
      const ms = Date.now() - t0;
      if (attempt > 0) console.log(`[agy-upstream] 换新连接重发后 ${fmtSec(ms)} 拿到响应头（${label}）`);
      else if (ms >= SLOW_LOG_MS) console.log(`[agy-upstream] 响应头 ${fmtSec(ms)} 才到（${label}）`);
      return up;
    } catch (e) {
      if (!ctl.signal.aborted || init.signal?.aborted) throw e;
      console.warn(`[agy-upstream] ${fmtSec(stallMs)} 没收到响应头（${label}）` + (attempt === 0 ? '，换一池新连接重发' : '，重发仍没回应，交回 agy 重试'));
      if (attempt >= 1) throw stall;
    } finally {
      clearTimeout(timer);
    }
  }
}

function upstreamFailMessage(e) {
  return isStall(e)
    ? `Antigravity 上游${e.message}（已换新连接重发一次）`
    : 'Antigravity 上游代理连接失败：' + errDetail(e);
}

function noteServed(sid, acctId) {
  lastServed = acctId;
  if (!sid) return;
  servedBySid.delete(sid);
  servedBySid.set(sid, acctId);
  if (servedBySid.size > 500) servedBySid.delete(servedBySid.keys().next().value);
}

export function lastServedAgyAccount(sid = '') {
  return (sid && servedBySid.get(sid)) || lastServed || activeAccountId();
}

export function extractSessionIdFromRequestId(requestId = '') {
  const m = /^agent\/([0-9a-f-]{8,64})(?:\/|$)/i.exec(String(requestId || '').trim());
  return m ? m[1] : '';
}

export function parseGoogleResetMs(text = '', headers = null) {
  const now = Date.now();
  const retryAfter = headers?.get?.('retry-after');
  if (retryAfter) {
    const sec = Number(retryAfter);
    if (Number.isFinite(sec) && sec > 0) return now + sec * 1000;
    const dt = Date.parse(retryAfter);
    if (Number.isFinite(dt) && dt > now) return dt;
  }
  const isoMatch = /"(?:quotaResetTimeStamp|resetTime)"\s*:\s*"([^"]+)"/i.exec(text);
  if (isoMatch) {
    const dt = Date.parse(isoMatch[1]);
    if (Number.isFinite(dt) && dt > now) return dt;
  }
  const durMatch = /"(?:quotaResetDelay|retryDelay)"\s*:\s*"([^"]+)"/i.exec(text);
  if (durMatch) {
    const raw = durMatch[1];
    let ms = 0;
    for (const part of raw.matchAll(/(\d+(?:\.\d+)?)\s*(h|m|s)/gi)) {
      const n = Number(part[1]);
      const u = part[2].toLowerCase();
      if (u === 'h') ms += n * 3600_000;
      else if (u === 'm') ms += n * 60_000;
      else if (u === 's') ms += n * 1000;
    }
    if (ms > 0) return now + ms;
  }
  return 0;
}

export function classifyUpstreamError(status, text = '') {
  const s = String(text || '');
  if (status === 401 || /\bUNAUTHENTICATED\b/i.test(s)) return 'auth';
  if (status === 403 && /\b(?:VALIDATION_REQUIRED|PERMISSION_DENIED|ineligible|account.*disabled)\b/i.test(s)) {
    return 'validation';
  }
  if (status === 429 || /\bRESOURCE_EXHAUSTED\b/i.test(s)) {
    if (/\b(?:MODEL_CAPACITY_EXHAUSTED|PREFILL_QUEUE_OVERLOADED)\b/i.test(s) && !/\bQUOTA_EXHAUSTED\b/i.test(s)) {
      return 'capacity';
    }
    return 'rate_limit';
  }
  if (status === 503 && /\b(?:MODEL_CAPACITY_EXHAUSTED|OVERLOADED)\b/i.test(s)) return 'capacity';
  return '';
}

function headerPairs(up) {
  const out = [];
  up.headers.forEach((v, k) => {
    if (!DROP_RES.has(k.toLowerCase())) out.push([k, v]);
  });
  return out;
}

function writeHead(res, up) {
  res.writeHead(up.status, Object.fromEntries(headerPairs(up)));
}

function failJson(res, status, message) {
  if (res.headersSent) { try { res.destroy(); } catch {} return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { code: status, message, status: 'UNAVAILABLE' } }));
}

function sseUsageTap(contentType, onDone) {
  const isSse = /event-stream/i.test(String(contentType || ''));
  const dec = new TextDecoder();
  let buf = '';
  let lastUsage = null;
  const inspectLine = (line) => {
    if (!line.includes('usageMetadata')) return;
    const payload = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const j = JSON.parse(payload);
      const u = j?.response?.usageMetadata || j?.usageMetadata;
      if (u && typeof u === 'object') lastUsage = u;
    } catch {}
  };
  return new Transform({
    transform(chunk, _enc, cb) {
      try {
        if (isSse) {
          buf += dec.decode(chunk, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            inspectLine(buf.slice(0, idx).trimEnd());
            buf = buf.slice(idx + 1);
          }
          if (buf.length > (1 << 20)) buf = '';
        } else if (buf.length < (2 << 20)) {
          buf += dec.decode(chunk, { stream: true });
        }
      } catch {}
      cb(null, chunk);
    },
    flush(cb) {
      try {
        if (buf.trim()) inspectLine(buf.trimEnd());
      } catch {}
      try { onDone?.(lastUsage); } catch {}
      cb();
    },
  });
}

async function resolveAccountCredentials(accountId, hostAuthHeader, { forceRefresh = false } = {}) {
  const acct = getAccountInternal(accountId);
  if (!acct) return { authHeader: hostAuthHeader || '', project: '', isLocal: true, error: '' };
  if (acct.source === 'local' && !acct.refreshToken) {
    return {
      authHeader: hostAuthHeader || '',
      project: acct.project || '',
      isLocal: true,
      error: '',
    };
  }
  const tok = await getAccessToken(acct.id, { forceRefresh });
  if (!tok.token) {
    return { authHeader: '', project: acct.project || '', isLocal: false, error: tok.error || '令牌不可用' };
  }
  let project = acct.project || '';
  if (!project) {
    const prof = await fetchAccountProfile(tok.token);
    if (prof.email || prof.project || prof.tierId || prof.tierName) {
      noteAccountMeta(acct.id, prof);
      project = prof.project || '';
    }
  }
  return { authHeader: 'Bearer ' + tok.token, project, isLocal: false, error: '' };
}

function buildForwardHeaders(reqHeaders, authHeader) {
  const headers = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (DROP_REQ.has(k.toLowerCase()) || v == null) continue;
    headers[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  if (authHeader) headers.authorization = authHeader;
  return headers;
}

function rewriteProjectBody(rawBody, bodyObj, targetProject) {
  if (!bodyObj || typeof bodyObj !== 'object') return rawBody;
  if (!Object.hasOwn(bodyObj, 'project') || !targetProject) return rawBody;
  if (bodyObj.project === targetProject) return rawBody;
  return Buffer.from(JSON.stringify({ ...bodyObj, project: targetProject }), 'utf8');
}

// 交给 agy 的模型目录：加上这个范围的外接模型、按用户定的压缩点改压缩线；都用不上、或应答不是认得的形状就是原文
function catalogFor(text, scope) {
  const served = applyCompactLimits(patchModelCatalog(text, scope) ?? text, scope);
  noteSubagentModels(served, scope);
  return served;
}

// 地址第一段是哪一把键 → 'host' | 'member'；都不是回 ''
function scopeOf(rawUrl) {
  for (const scope of ['host', 'member']) {
    const k = routeKeys[scope];
    if (k && rawUrl.startsWith('/' + k + '/')) return scope;
  }
  return '';
}

async function handleRequest(req, res) {
  const rawUrl = req.url || '';
  const scope = scopeOf(rawUrl);
  if (!scope) {
    res.writeHead(404);
    res.end();
    return;
  }
  const upstreamPath = rawUrl.slice(routeKeys[scope].length + 1);
  const chunks = [];
  try {
    for await (const c of req) chunks.push(c);
  } catch {
    return;
  }
  const rawBody = Buffer.concat(chunks);
  const hostAuthHeader = String(req.headers.authorization || '').trim();
  const hostUa = String(req.headers['user-agent'] || '').trim();

  let bodyObj = null;
  if (rawBody.length > 0 && /json/i.test(String(req.headers['content-type'] || ''))) {
    try { bodyObj = JSON.parse(rawBody.toString('utf8')); } catch {}
  }

  // 记录本机宿主 agy 的实时认证上下文（仅在内存里，给默认账号直查额度与 UA 复用）。
  if (hostAuthHeader || hostUa) {
    noteHostAuth({
      authHeader: hostAuthHeader,
      userAgent: hostUa,
      project: typeof bodyObj?.project === 'string' ? bodyObj.project : '',
    });
  }

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });

  const isInference = req.method === 'POST' && /^\/v1internal:(?:streamGenerateContent|generateContent)(\?|$)/i.test(upstreamPath);
  const isCountTokens = req.method === 'POST' && /^\/v1internal:countTokens(\?|$)/i.test(upstreamPath);
  const isQuotaSummary = req.method === 'POST' && /^\/v1internal:retrieveUserQuotaSummary(\?|$)/i.test(upstreamPath);
  const isModelsList = req.method === 'POST' && /^\/v1internal:fetchAvailableModels(\?|$)/i.test(upstreamPath);
  const isLoadCodeAssist = req.method === 'POST' && /^\/v1internal:loadCodeAssist(\?|$)/i.test(upstreamPath);
  const isFetchUserInfo = req.method === 'POST' && /^\/v1internal:fetchUserInfo(\?|$)/i.test(upstreamPath);

  // ── 0. 外接模型：不去 Google，翻译后发给模型服务 ───────────────────────────────
  if ((isInference || isCountTokens) && await serveByok({ path: upstreamPath, bodyObj, res, scope, signal: ac.signal })) return;

  // ── 1. 非推理控制面请求 ──────────────────────────────────────────────────────
  if (!isInference && !isCountTokens) {
    let targetId = activeAccountId();
    // 拉模型目录用池内最高档号，避免低档号把 Ultra 模型隐藏掉；loadCodeAssist 优先沿用宿主号拿宿主 project。
    if (isModelsList) targetId = highestTierAccountId() || targetId;
    // 本机号被冻结了就不再拿它签控制面请求，退回激活号（激活号恒不冻结）
    else if ((isLoadCodeAssist || isFetchUserInfo) && hostAuthHeader && !accountFrozen(localAccountId())) targetId = localAccountId() || targetId;
    else if (isQuotaSummary && smartActive()) targetId = activeAccountId();

    let creds = await resolveAccountCredentials(targetId, hostAuthHeader);
    // 宿主没登录但池里有 OAuth 号时，控制面也代签，保证纯号池模式可独立启动。
    if (!creds.authHeader && hostAuthHeader) creds = { authHeader: hostAuthHeader, project: '', isLocal: true };

    const fwdBody = creds.isLocal ? rawBody : rewriteProjectBody(rawBody, bodyObj, creds.project);

    // 新起的 worker 一开头就串行问这两样，几分钟内同一个号问到的都一样：命中就不去 Google（control-cache.mjs）
    const cacheKind = req.method === 'POST' ? controlCacheKind(upstreamPath) : '';
    const cacheKey = cacheKind
      ? controlCacheKey({ kind: cacheKind, path: upstreamPath, authHeader: creds.authHeader, body: fwdBody })
      : '';
    const hit = readControlCache(cacheKey);
    if (hit) {
      if (DEBUG) console.log(`[agy-upstream] ${upstreamPath.split('?')[0]} 缓存命中（${Math.round(hit.ageMs / 1000)}s 前）`);
      const text = isModelsList ? catalogFor(hit.text, scope) : hit.text;
      if (isModelsList) noteCatalogServed(scope);
      res.writeHead(hit.status, Object.fromEntries(hit.headers));
      res.end(text);
      return;
    }

    const headers = buildForwardHeaders(req.headers, creds.authHeader);
    const t0 = DEBUG ? Date.now() : 0;
    const fwdInit = {
      method: req.method,
      headers,
      body: fwdBody.length ? fwdBody : undefined,
      signal: ac.signal,
      redirect: 'manual',
    };
    // 认得的几样控制面请求都是小应答，套看门狗；其余没见过的原样直通（说不定是长轮询）
    const quick = isLoadCodeAssist || isModelsList || isQuotaSummary || isFetchUserInfo;
    let up;
    try {
      up = quick
        ? await fetchWithStallGuard(CCPA_UPSTREAM() + upstreamPath, fwdInit, STALL_MS.quick, upstreamPath.split('?')[0].replace(/^\/v1internal:/, '') + ' via ' + (targetId || 'host'))
        : await doFetch(CCPA_UPSTREAM() + upstreamPath, fwdInit);
    } catch (e) {
      if (!ac.signal.aborted) failJson(res, 502, upstreamFailMessage(e));
      return;
    }
    if (DEBUG) console.log(`[agy-upstream] ${req.method} ${upstreamPath.split('?')[0]} → ${up.status}（${Date.now() - t0}ms）`);

    if (isLoadCodeAssist || isQuotaSummary || isFetchUserInfo) {
      const text = await up.text().catch(() => '');
      try {
        const parsed = JSON.parse(text);
        if (isLoadCodeAssist && parsed?.cloudaicompanionProject) {
          const tier = parsed.paidTier || parsed.currentTier || null;
          if (creds.isLocal) {
            noteHostAuth({
              project: parsed.cloudaicompanionProject,
              tierId: tier?.id || '',
              tierName: tier?.name || '',
            });
          } else if (targetId) {
            noteAccountMeta(targetId, {
              project: parsed.cloudaicompanionProject,
              tierId: tier?.id || '',
              tierName: tier?.name || '',
            });
          }
        } else if (isFetchUserInfo) {
          const email = String(parsed?.email || parsed?.userEmail || parsed?.userInfo?.email || '').trim();
          if (email) {
            if (creds.isLocal) noteHostAuth({ email });
            else if (targetId) noteAccountMeta(targetId, { email });
          }
        } else if (isQuotaSummary && up.ok && targetId) {
          noteQuotaFromUpstream(targetId, parsed);
        }
      } catch {}
      if (isLoadCodeAssist) storeControlCache(cacheKey, cacheKind, { status: up.status, headers: headerPairs(up), text });
      writeHead(res, up);
      res.end(text);
      return;
    }

    // 模型目录：缓存存的是 Google 的原文，取用时再改
    if (isModelsList && up.ok) {
      const text = await up.text().catch(() => '');
      storeControlCache(cacheKey, cacheKind, { status: up.status, headers: headerPairs(up), text });
      const served = catalogFor(text, scope);
      noteCatalogServed(scope);
      writeHead(res, up);
      res.end(served);
      return;
    }

    writeHead(res, up);
    if (!up.body) { res.end(); return; }
    try { await pipeline(Readable.fromWeb(up.body), res); } catch {}
    return;
  }

  // 会话从外接模型换回 Google 的模型时，历史里的调用还带着外接模型的思考签名：换成 Google 认的占位
  const googleBody = scrubForGoogle(rawBody, bodyObj) || rawBody;

  // ── 2. 模型推理与 countTokens：按号池路由选号 + 撞墙无缝换号重发 ──────────────
  const model = String(bodyObj?.model || '');
  const requestType = String(bodyObj?.requestType || 'agent');
  const rawSid = extractSessionIdFromRequestId(bodyObj?.requestId || '');
  const innerSid = String(bodyObj?.request?.sessionId || '');
  const resolvedSid = resolveAcpSessionId(rawSid, innerSid);
  const hasContinuation = Boolean(
    bodyObj?.continuation_token || bodyObj?.continuationToken || bodyObj?.request?.continuation_token
  );
  const turnKey = resolvedSid ? `${resolvedSid}:${groupOfModel(model)}` : '';
  const isPrimaryTurnStart = isInference && requestType === 'agent' && (!turnKey || !seenTurnRequest.has(turnKey));
  if (turnKey) {
    seenTurnRequest.add(turnKey);
    if (seenTurnRequest.size > 400) seenTurnRequest.clear();
  }

  let refreshedOnce = new Set();

  for (let switches = 0; ; ) {
    const picked = await pickForRequest({
      sid: rawSid,
      innerSid,
      model,
      requestType,
      hasContinuation,
      isPrimaryTurnStart: switches === 0 && isPrimaryTurnStart,
    });
    if (picked.entry && !picked.entry.already) {
      agyUpstreamEvents.emit('switch', picked.entry);
    }

    const acctId = picked.accountId || activeAccountId();
    const task = isInference ? picked.task : null;
    const creds = await resolveAccountCredentials(acctId, hostAuthHeader, { forceRefresh: false });

    if (!creds.authHeader) {
      if (isInference && routerEnabled() && seamlessActive() && switches < MAX_SWITCHES) {
        const sw = await noteLimitHit(acctId, { kind: 'auth', model, sid: resolvedSid });
        if (sw && sw.to !== acctId) {
          if (!sw.already) agyUpstreamEvents.emit('switch', sw);
          switches++;
          continue;
        }
      }
      failJson(res, 401, creds.error || '当前账号缺少有效凭据，请检查账号池登录状态');
      return;
    }

    const fwdBody = creds.isLocal ? googleBody : rewriteProjectBody(googleBody, bodyObj, creds.project);
    const headers = buildForwardHeaders(req.headers, creds.authHeader);

    dispatchBegin(task);
    let up;
    try {
      const label = `${isCountTokens ? 'countTokens' : (model || 'generate')} via ${acctId || 'host'}${resolvedSid ? ' · ' + resolvedSid.slice(0, 8) : ''}`;
      up = await fetchWithStallGuard(CCPA_UPSTREAM() + upstreamPath, {
        method: req.method,
        headers,
        body: fwdBody.length ? fwdBody : undefined,
        signal: ac.signal,
        redirect: 'manual',
      }, isInference ? inferStall(fwdBody.length, bodyObj) : STALL_MS.quick, label);
    } catch (e) {
      dispatchEnd(task);
      if (!ac.signal.aborted) failJson(res, 502, upstreamFailMessage(e));
      return;
    }

    if (DEBUG) console.log(`[agy-upstream] ${req.method} ${upstreamPath.split('?')[0]} ${model || '-'} via ${acctId} → ${up.status}`);
    noteServed(resolvedSid, acctId);

    // 401 先尝试原地强制刷新一次 OAuth token；仍失败再进入换号流程。
    if (up.status === 401 && !creds.isLocal && !refreshedOnce.has(acctId)) {
      refreshedOnce.add(acctId);
      invalidateAccessToken(acctId);
      await up.text().catch(() => {});
      dispatchEnd(task);
      const retryCreds = await resolveAccountCredentials(acctId, hostAuthHeader, { forceRefresh: true });
      if (retryCreds.authHeader) continue;
    }

    // 拦截 429 / 401 / 403 VALIDATION_REQUIRED / 503 过载：记冷却并在开着无缝换号时原地切号重发。
    if (!up.ok && (up.status === 429 || up.status === 401 || up.status === 403 || up.status === 503)) {
      const errText = await up.text().catch(() => '');
      dispatchEnd(task);
      const errKind = classifyUpstreamError(up.status, errText);
      if (errKind && isInference) {
        const resetAt = parseGoogleResetMs(errText, up.headers);
        const sw = await noteLimitHit(acctId, { kind: errKind, model, resetAt, sid: resolvedSid });
        if (sw && sw.to !== acctId && seamlessActive() && switches < MAX_SWITCHES) {
          if (!sw.already) agyUpstreamEvents.emit('switch', sw);
          switches++;
          continue;
        }
      }
      writeHead(res, up);
      res.end(errText);
      return;
    }

    writeHead(res, up);
    if (!up.body) {
      dispatchEnd(task);
      res.end();
      return;
    }
    try {
      if (isInference && up.ok) {
        await pipeline(
          Readable.fromWeb(up.body),
          sseUsageTap(up.headers.get('content-type'), (u) => {
            const total = u ? (Number(u.totalTokenCount) || ((Number(u.promptTokenCount) || 0) + (Number(u.candidatesTokenCount) || 0))) : 0;
            dispatchEnd(task, total);
          }),
          res,
        );
      } else {
        await pipeline(Readable.fromWeb(up.body), res);
        dispatchEnd(task);
      }
    } catch {
      dispatchEnd(task);
    }
    return;
  }
}

const urlOf = (scope) => (origin ? `${origin}/${routeKeys[scope === 'member' ? 'member' : 'host']}` : '');

async function startServer() {
  routeKeys.host = randomBytes(12).toString('hex');
  routeKeys.member = randomBytes(12).toString('hex');
  const srv = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('[agy-upstream] 请求处理失败：', err?.message || err);
      failJson(res, 502, 'Antigravity 上游代理内部错误');
    });
  });
  srv.requestTimeout = 0;
  srv.keepAliveTimeout = 65_000;
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  srv.unref?.();
  server = srv;
  origin = `http://127.0.0.1:${srv.address().port}`;
  console.log(`[agy-upstream] listening on 127.0.0.1:${srv.address().port}`);
  return origin;
}

/** 给 agy 进程的 --cloud_code_endpoint（第一次调用时起服务）。scope：'host' 主机的进程 / 'member' 注册成员的进程。 */
export async function ensureAgyUpstream(scope = 'host') {
  if (origin && server) return urlOf(scope);
  if (!starting) {
    starting = startServer()
      .catch((err) => {
        console.error('[agy-upstream] 启动失败：', err?.message || err);
        return '';
      })
      .finally(() => { starting = null; });
  }
  return (await starting) ? urlOf(scope) : '';
}

export function getAgyUpstreamUrl(scope = 'host') {
  return urlOf(scope);
}

export function agyUpstreamStatus() {
  return {
    running: !!(server && origin),
    port: server?.address?.()?.port || null,
    controlCache: controlCacheStatus(),
  };
}

export function stopAgyUpstream() {
  if (!server) return;
  try { server.closeAllConnections?.(); } catch {}
  try { server.close(); } catch {}
  server = null;
  origin = '';
  routeKeys.host = '';
  routeKeys.member = '';
}

export function _setUpstreamFetchForTest(fn) {
  fetchOverride = fn || null;
}

const STALL_DEFAULTS = { ...STALL_MS };
export function _setStallMsForTest({ infer, quick } = {}) {
  STALL_MS.infer = infer || STALL_DEFAULTS.infer;
  STALL_MS.quick = quick || STALL_DEFAULTS.quick;
}

export function _resetUpstreamForTest() {
  stopAgyUpstream();
  lastServed = '';
  servedBySid.clear();
  seenTurnRequest.clear();
  fetchOverride = null;
  _setStallMsForTest();
  _resetControlCacheForTest();
}

process.once('exit', () => {
  try { stopAgyUpstream(); } catch {}
});
