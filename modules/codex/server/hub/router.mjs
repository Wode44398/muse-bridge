// 模型中心那个 hub 进程的提供方地址：只收本机、只认 hub 进程的令牌。
// POST /responses：把请求体里的「<服务>/<模型>」拆开，换成真模型名，转给那个服务的 Responses 端点，应答（含流）原样回去。
// GET /models：列出全部给 Codex 的模型（hub 进程启动时会拉一次）。

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { timingSafeEqual } from 'node:crypto';
import { readBody } from '@bridge/core/runtime/body.mjs';
import { hubToken, resolveHubModel, serviceTag } from './provider.mjs';
import { modelServices } from '@bridge/core/runtime/model-services.mjs';

const MAX_BODY = 96 * 1024 * 1024;
const loopback = (a = '') => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const FORWARD_HEADERS = ['content-type', 'accept', 'openai-beta', 'x-client-request-id', 'session_id', 'conversation_id'];

function authorized(req) {
  if (!loopback(req.socket?.remoteAddress || '')) return false;
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(hubToken());
  return got.length === want.length && timingSafeEqual(got, want);
}

const fail = (res, status, message) => {
  if (res.headersSent) { try { res.destroy(); } catch {} return; }
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message, type: 'bridge_hub_error' } }));
};

// 插件直接给的服务（不经网关）可能带自己的 key：按它的鉴权方式加头
function authHeaders(s) {
  if (!s.apiKey) return {};
  if (s.authStyle === 'x-api-key') return { 'x-api-key': s.apiKey };
  if (s.authStyle === 'none') return {};
  return { authorization: 'Bearer ' + s.apiKey };
}

async function handleResponses(req, res) {
  let body;
  // 请求体是整段对话历史（含截图与图片附件），上限与模型中心网关一致；默认的 1MB 一张截图就超
  let raw;
  try { raw = await readBody(req, MAX_BODY); } catch { return fail(res, 413, '请求体太大（对话历史里的图片太多），压缩上下文后再试'); }
  try { body = JSON.parse(raw); } catch { return fail(res, 400, 'bad json'); }
  const hit = resolveHubModel(body?.model);
  if (!hit) return fail(res, 404, `模型中心里没有这个模型：${body?.model || '(空)'}`);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const headers = { ...authHeaders(hit.service) };
  for (const h of FORWARD_HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
  headers['content-type'] = 'application/json';
  let up;
  try {
    up = await fetch(hit.service.responsesUrl.replace(/\/+$/, '') + '/responses', {
      method: 'POST', headers, body: JSON.stringify({ ...body, model: hit.model }), signal: ac.signal,
    });
  } catch (e) {
    if (ac.signal.aborted) return;
    return fail(res, 502, '模型中心连不上：' + String(e?.message || e));
  }
  const out = { 'Content-Type': up.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-cache' };
  res.writeHead(up.status, out);
  if (!up.body) { res.end(); return; }
  try { await pipeline(Readable.fromWeb(up.body), res); } catch {}
}

function handleModels(_req, res) {
  const data = [];
  for (const s of modelServices('codex')) {
    if (!s.responsesUrl) continue;
    for (const m of s.models) data.push({ id: `${serviceTag(s)}/${m.id}`, object: 'model', owned_by: s.name });
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ object: 'list', data }));
}

export function registerCodexHubRoutes(router) {
  const guard = (fn) => (req, res) => { if (!authorized(req)) { res.writeHead(403); res.end('forbidden'); return; } return fn(req, res); };
  router.on('POST', '/api/internal/codex-hub/responses', guard(handleResponses));
  router.on('GET', '/api/internal/codex-hub/models', guard(handleModels));
}
