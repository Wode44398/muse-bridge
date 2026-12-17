// 模型中心那个 hub 进程的提供方地址：只收本机、只认 hub 进程的令牌。
// POST /responses：把请求体里的「<服务>/<模型>」拆开，换成真模型名，转给那个服务的 Responses 端点，应答（含流）原样回去。
//   带速度档后缀的「<服务>/<模型>@fast|@ultrafast」（hub/catalog.mjs 的隐藏别名）：转出去的名字是「<模型>@<档>」，
//   网关（model-hub/pro-mode.mjs）去掉后缀、带上 service_tier；型号的 speeds 里没有这一档就不拼（不让后缀打到别家服务上）。
// GET /models：列出全部给 Codex 的模型（hub 进程启动时会拉一次）。

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { timingSafeEqual } from 'node:crypto';
import { readBody } from '@bridge/core/runtime/body.mjs';
import { hubToken, resolveHubModel, serviceTag } from './provider.mjs';
import { planAliases } from './catalog.mjs';
import { modelServices } from '@bridge/core/runtime/model-services.mjs';
import { splitSpeedSlug, effectiveSpeed, speedSlug } from '../models/speed.mjs';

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
  // 整个名字认得就是本体（模型 id 自己带 @ 的也照认）；认不得再试着拆速度后缀
  let hit = resolveHubModel(body?.model), tier = null;
  if (!hit) {
    const sp = splitSpeedSlug(body?.model);
    hit = sp.tier ? resolveHubModel(sp.model) : null;
    if (!hit) {
      const alias = /^(.+)@effort-([a-z]+)$/.exec(sp.model);
      const target = alias && resolveHubModel(alias[1]);
      if (target && planAliases(target.spec).includes(alias[2])) {
        hit = target;
        body.reasoning = { ...body.reasoning, effort: alias[2] };
      }
    }
    if (hit && effectiveSpeed(sp.tier, hit.spec?.speeds) === sp.tier) tier = sp.tier;
  }
  if (!hit) return fail(res, 404, `模型中心里没有这个模型：${body?.model || '(空)'}`);
  const upModel = speedSlug(hit.model, tier);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const headers = { ...authHeaders(hit.service) };
  for (const h of FORWARD_HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
  headers['content-type'] = 'application/json';
  let up;
  try {
    up = await fetch(hit.service.responsesUrl.replace(/\/+$/, '') + '/responses', {
      method: 'POST', headers, body: JSON.stringify({ ...body, model: upModel }), signal: ac.signal,
    });
  } catch (e) {
    if (ac.signal.aborted) return;
    return fail(res, 502, '无法连接模型中心：' + String(e?.message || e));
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
