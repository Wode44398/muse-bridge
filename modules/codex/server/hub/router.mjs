// 模型中心那个 hub 进程的提供方地址：只收本机、只认 hub 进程的令牌。
// POST /responses：把请求体里的「<服务>/<模型>」拆开，换成真模型名，转给那个服务的 Responses 端点，应答（含流）原样回去。
//   带速度档后缀的「<服务>/<模型>@fast|@ultrafast」（hub/catalog.mjs 的隐藏别名）：转出去的名字是「<模型>@<档>」，
//   网关（model-hub/pro-mode.mjs）去掉后缀、带上 service_tier；型号的 speeds 里没有这一档就不拼（不让后缀打到别家服务上）。
// GET /models：列出全部给 Codex 的模型（hub 进程启动时会拉一次）。
// 进沙箱的成员的那个进程从门上的 codex-hub 进来，同样这两条路：是谁由门认，只看得到共享给他的和他自己的。花服主的那几个要他的进程真开着、
// 额度够，用了多少当场记；上游的报错里不带服主填的地址。

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { timingSafeEqual } from 'node:crypto';
import { readBody } from '@bridge/core/runtime/body.mjs';
import { HUB_ID, hubServices, hubToken, resolveHubModel, serviceTag } from './provider.mjs';
import { registerDoor } from '@bridge/core/runtime/member-box.mjs';
import { contextFor, userIdentity } from '@bridge/core/runtime/identity.mjs';
import { lentBlock, noteDoor } from '@bridge/core/runtime/member-accounts/lease.mjs';
import { noteLentTokens, tokenMeter } from '@bridge/core/runtime/member-accounts/meter.mjs';
import { seatLive } from '../member/launch.mjs';
import { planAliases } from './catalog.mjs';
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

// ctx = 从门进来的是哪个成员；不给 = 主机自己的那个进程
async function handleResponses(req, res, ctx = null) {
  let body;
  // 请求体是整段对话历史（含截图与图片附件），上限与模型中心网关一致；默认的 1MB 一张截图就超
  let raw;
  try { raw = await readBody(req, MAX_BODY); } catch { return fail(res, 413, '请求体太大（对话历史里的图片太多），压缩上下文后再试'); }
  try { body = JSON.parse(raw); } catch { return fail(res, 400, 'bad json'); }
  // 整个名字认得就是本体（模型 id 自己带 @ 的也照认）；认不得再试着拆速度后缀
  let hit = resolveHubModel(body?.model, ctx), tier = null;
  if (!hit) {
    const sp = splitSpeedSlug(body?.model);
    hit = sp.tier ? resolveHubModel(sp.model, ctx) : null;
    if (!hit) {
      const alias = /^(.+)@effort-([a-z]+)$/.exec(sp.model);
      const target = alias && resolveHubModel(alias[1], ctx);
      if (target && planAliases(target.spec).includes(alias[2])) {
        hit = target;
        body.reasoning = { ...body.reasoning, effort: alias[2] };
      }
    }
    if (hit && effectiveSpeed(sp.tier, hit.spec?.speeds) === sp.tier) tier = sp.tier;
  }
  if (!hit) return fail(res, 404, `模型中心里没有这个模型：${body?.model || '(空)'}`);
  const lent = ctx && !hit.service.own, sid = String(req.headers['session-id'] || req.headers['thread-id'] || '').slice(0, 80);
  const no = lent && (seatLive(ctx.user, HUB_ID) ? lentBlock(ctx.user) : { title: '无法使用服务器的模型服务', message: 'Codex 运行时才能使用。' });
  if (no) { noteDoor(ctx.user, sid, { why: 'quota', ...no }); return fail(res, 400, `${no.title}：${no.message}`); }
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
  const type = up.headers.get('content-type') || 'application/json';
  res.writeHead(up.status, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  if (!up.body) { res.end(); return; }
  if (lent && !up.ok) { res.end((await up.text().catch(() => '')).slice(0, 20_000).replace(/https?:\/\/[^\s，。；、）)」"'\\]+/g, '…')); return; }
  const meter = lent ? tokenMeter({ sse: type.includes('event-stream'), sent: raw.length }) : null;
  try { await pipeline(Readable.fromWeb(up.body), ...(meter ? [async function* (src) { for await (const c of src) { meter.feed(c); yield c; } }] : []), res); } catch {}
  if (meter) noteLentTokens({ member: ctx.user, sid, tokens: meter.total() });
}

function handleModels(_req, res, ctx = { kind: 'admin' }) {
  const data = [];
  for (const s of hubServices(ctx)) {
    for (const m of s.models) data.push({ id: `${serviceTag(s)}/${m.id}`, object: 'model', owned_by: s.name });
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ object: 'list', data }));
}

registerDoor('codex-hub', (req, res, { id, rest }) => {
  const who = userIdentity(id), ctx = who && contextFor(who), fn = { 'POST /responses': handleResponses, 'GET /models': handleModels }[`${req.method} ${rest.split('?')[0]}`];
  return ctx?.allowCodex && fn ? fn(req, res, ctx) : fail(res, 404, 'not found');
});

export function registerCodexHubRoutes(router) {
  const guard = (fn) => (req, res) => { if (!authorized(req)) { res.writeHead(403); res.end('forbidden'); return; } return fn(req, res); };
  router.on('POST', '/api/internal/codex-hub/responses', guard(handleResponses));
  router.on('GET', '/api/internal/codex-hub/models', guard(handleModels));
}
