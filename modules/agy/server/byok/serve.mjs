// 上游代理（pool/upstream.mjs）里落在外接模型上的推理 / countTokens 请求：翻成 Anthropic → 发给服务 → 翻回 agy 的 CCPA 流。
//
// 错误码按 agy 的脾气挑（实测）：400 它当场结束这一轮、把 message 显示出来；429 / 5xx 它自己退避重试（约 5 秒一次）。
// 所以 Key 不对、余额不足、地址不对这类（upstreamError 已经改写成 400 + 人话）直接告诉人，限流与上游临时故障交给它重试。
import { estimateTokens } from '@bridge/core/runtime/claude-providers-transform.mjs';
import { lentMessage } from '@bridge/core/runtime/claude-providers-proxy.mjs';
import { resolveByok, looksByok } from './catalog.mjs';
import { toAnthropic } from './request.mjs';
import { openUpstream } from './call.mjs';
import { CcpaStream, aggregateChunks, sseLine } from './response.mjs';

const STATUS_NAME = { 400: 'INVALID_ARGUMENT', 429: 'RESOURCE_EXHAUSTED', 500: 'INTERNAL', 502: 'UNAVAILABLE', 503: 'UNAVAILABLE', 504: 'DEADLINE_EXCEEDED' };
const statusFor = (s) => (s === 429 || (s >= 500 && s < 600) ? s : 400);

function sendError(res, status, message) {
  if (res.headersSent) { try { res.end(); } catch {} return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { code: status, message, status: STATUS_NAME[status] || 'UNKNOWN' } }));
}

const drain = (res) => new Promise((resolve) => { res.once('drain', resolve); res.once('close', resolve); });

/**
 * 这个请求的模型是外接模型的写法就处理掉、回 true；不是回 false（调用方照常转给 Google）。
 * scope：发请求的 agy 进程是主机的还是注册成员的（catalog.mjs）；signal：agy 断开时中止上游。
 */
export async function serveByok({ path, bodyObj, res, scope = 'host', signal }) {
  const agyModel = String(bodyObj?.model || '');
  if (!looksByok(agyModel)) return false;
  const hit = resolveByok(agyModel, scope);
  if (!hit) {
    sendError(res, 400, `这个外接模型已经不在模型中心的 Antigravity 去向里了（${agyModel}），换一个模型再发`);
    return true;
  }
  const { entry, tier, speed } = hit;
  const tell = (msg) => (scope === 'member' ? lentMessage(entry.provider, msg) : msg);
  let body;
  try { body = toAnthropic(bodyObj); } catch (e) {
    sendError(res, 400, `外接模型的请求翻译失败：${String(e?.message || e)}`);
    return true;
  }

  if (/^\/v1internal:countTokens/.test(path)) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ totalTokens: estimateTokens(body) }));
    return true;
  }

  let opened;
  try {
    opened = await openUpstream({ entry, tier, speed, body, signal });
  } catch (e) {
    if (e?.aborted || signal?.aborted) return true;
    sendError(res, 502, tell(String(e?.message || e)));
    return true;
  }
  if (!opened.ok) {
    console.warn(`[agy-byok] ${entry.service.name} / ${entry.model.id} → ${opened.status}：${String(opened.message).slice(0, 200)}`);
    sendError(res, statusFor(opened.status), tell(opened.message));
    return true;
  }

  const tr = new CcpaStream({ model: entry.model.id });
  const streaming = /^\/v1internal:streamGenerateContent/.test(path);
  if (!streaming) {
    const chunks = [];
    try {
      for await (const ev of opened.events) chunks.push(...tr.push(ev));
      chunks.push(...tr.end());
    } catch (e) {
      if (signal?.aborted) return true;
      chunks.push(...tr.end(tell(String(e?.message || e))));
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(aggregateChunks(chunks)));
    return true;
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  try {
    for await (const ev of opened.events) {
      for (const c of tr.push(ev)) if (!res.write(sseLine(c))) await drain(res);
      if (signal?.aborted) break;
    }
    if (signal?.aborted) { res.destroy(); return true; }
    for (const c of tr.end()) res.write(sseLine(c));
  } catch (e) {
    if (signal?.aborted) { res.destroy(); return true; }
    for (const c of tr.end(tell(`上游中途出错：${String(e?.message || e)}`))) res.write(sseLine(c));
  }
  res.end();
  return true;
}
