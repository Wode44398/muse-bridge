// 各 HTTP 方言适配器共用的小件：鉴权头、带超时 / 取消的 fetch、错误归一、异步轮询、下载结果文件。
//
// 进程内 fetch 走 net-proxy 设的全局 dispatcher（出站代理）；替成员跑的由调用方传 dispatcher（../net.mjs 的 dispatcherFor）：
// 连接时、每次跳转都查一遍是不是内网。

import { AsyncLocalStorage } from 'node:async_hooks';
import { traceEntry, traceResponse } from './trace.mjs';

// 试跑（model-config/trial.mjs）要拿到每一步的原始请求与响应：在 withTrace 里跑的调用，http() 顺手记一笔。
// 用 AsyncLocalStorage 而不是给每个适配器加参数：各方言的适配器一行不用改，也不会在平常的生成里多做事。
const traceStore = new AsyncLocalStorage();
/** 在 fn 里发出的 http() 都记进 sink：{ entries: [], secrets: [不能出现在记录里的串] }。 */
export const withTrace = (sink, fn) => traceStore.run(sink, fn);

export class AdapterError extends Error {
  constructor(message, { status = 0, code = '', detail = '' } = {}) { super(message); this.status = status; this.code = code; this.detail = detail; }
}

/**
 * 成员的任务要连的地址落在内网、被拦下了（src/runtime/public-net.mjs）→ 说清楚的 AdapterError；别的错回 null。
 * code 单列一个：不是网络问题，不重试——图多半已经生成了，只是地址不让取，重试就是再生成一次。detail 只进管理员看的调用日志。
 */
export function blockedError(e) {
  const c = e?.cause?.code === 'EPRIVATEADDR' ? e.cause : null;
  return c && new AdapterError(c.lent ? '服务返回了内网或本机地址，无法访问，请联系管理员检查此服务的对外地址'
    : `无法访问 ${c.at}：成员的任务不能访问内网或本机地址，请将此服务的对外地址设为公网域名`, { code: 'blocked', detail: c.at });
}

/** 按服务的鉴权方式拼请求头（自定义头在前，鉴权头不许被覆盖）。 */
export function authHeaders(provider, key, extra = {}) {
  const h = { ...(provider.headers || {}), ...extra };
  if (!key) return h;
  switch (provider.authStyle) {
    case 'bearer': h.Authorization = `Bearer ${key}`; break;
    case 'x-goog-api-key': h['x-goog-api-key'] = key; break;
    case 'fal-key': h.Authorization = `Key ${key}`; break;
    case 'xi-api-key': h['xi-api-key'] = key; break;
    case 'x-api-key': h['x-api-key'] = key; break;
    default: break;
  }
  return h;
}

export const joinUrl = (base, p) => String(base || '').replace(/\/+$/, '') + '/' + String(p || '').replace(/^\/+/, '');

// 上游报错里常见的几种 → 一句人话；原文留在 detail
export function explainHttp(status, text) {
  const low = String(text || '').toLowerCase();
  if (status === 401 || /invalid api key|incorrect api key|unauthorized|invalid_api_key|authentication/.test(low)) return 'API Key 无效或权限不足';
  if (status === 402 || /insufficient|balance|credit|quota exceeded|payment/.test(low)) return '余额不足或额度已用尽';
  if (status === 403) return '此 Key 无权访问该模型或接口';
  if (status === 404) return '接口或模型不存在，请检查接口地址与模型 ID';
  if (status === 413) return '请求过大，请减少参考素材的数量或大小';
  if (status === 422 || status === 400) return '';   // 参数错：原文最有用
  if (status === 429) return '请求受到限流，请稍后重试';
  if (status >= 500) return '服务方异常，请稍后重试';
  return '';
}

function upstreamMessage(j, text) {
  if (j && typeof j === 'object') {
    const e = j.error ?? j.detail ?? j.message ?? j.base_resp?.status_msg;
    if (typeof e === 'string') return e;
    // FastAPI 类的 422：detail 是 [{ loc, msg, type }] 数组
    if (Array.isArray(e)) return e.map((d) => (d && (d.msg || d.message)) || JSON.stringify(d)).join('；').slice(0, 300);
    if (e && typeof e === 'object') return e.message || e.msg || JSON.stringify(e).slice(0, 300);
  }
  return String(text || '').replace(/\s+/g, ' ').slice(0, 300);
}

/**
 * fetch + 超时 + 取消 + 错误归一。默认解析 JSON（非 2xx 一律抛 AdapterError，带上游原话）。
 * opts: { method, headers, body(对象自动 JSON), timeoutMs, signal, dispatcher, raw:true（返回已下载的 Response）, label }
 */
export async function http(target, { method = 'GET', headers = {}, body, timeoutMs = 120_000, signal, dispatcher, raw = false, label = '' } = {}) {
  const url = String(target).trim();
  // 状态地址、结果地址常常是上游回的：fetch 还认 blob: 这类别的协议，只收 http(s)
  if (!/^https?:\/\//i.test(url)) throw new AdapterError(`结果地址不是 http(s) 或 data URL：${url.slice(0, 120)}`);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new AdapterError(`${label || '请求'}超过 ${Math.round(timeoutMs / 1000)} 秒未响应`, { code: 'timeout' })), timeoutMs);
  const onAbort = () => ac.abort(new AdapterError('已取消', { code: 'aborted' }));
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const isBuf = Buffer.isBuffer(body) || body instanceof Uint8Array;
  const sendHeaders = { ...(body !== undefined && !isForm && !isBuf ? { 'Content-Type': 'application/json' } : {}), ...headers };
  const sink = traceStore.getStore();
  const rec = sink ? traceEntry(sink, { label, method, url, headers: sendHeaders, body }) : null;
  try {
    let res, content;
    try {
      res = await fetch(url, {
        method, signal: ac.signal, headers: sendHeaders,
        ...(body !== undefined ? { body: isForm || isBuf || typeof body === 'string' ? body : JSON.stringify(body) } : {}),
        ...(dispatcher ? { dispatcher } : {}),
      });
      // fetch 在收到响应头时就返回了。下载也要算在同一次超时里，且尚未读完时取消仍然有效。
      content = raw && res.ok ? await res.arrayBuffer() : await res.text();
    } catch (e) {
      if (ac.signal.aborted) { if (rec) rec.error = '已取消 / 超时'; throw ac.signal.reason; }
      const why = String(e?.cause?.code || e?.cause?.message || e?.message || e);
      // 上游已经响应：只能重查或重新下载，不可按连接失败重提生成。
      if (res) {
        if (rec) rec.error = `读取响应失败：${why}`;
        throw new AdapterError(`读取服务响应失败：${why}`, { code: 'body_read', detail: why });
      }
      if (rec) rec.error = `无法连接：${why}`;
      const blocked = blockedError(e);
      if (blocked) throw blocked;
      throw new AdapterError(`无法连接服务：${why}`, { code: 'network', detail: why });
    }
    if (raw && res.ok) {
      if (rec) traceResponse(sink, rec, res, null);
      return new Response(res.body === null ? null : content, res);
    }
    const text = content;
    if (rec) traceResponse(sink, rec, res, text);
    let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) throw httpError(res.status, text, label, j);
    return j ?? text;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// 回来的是网页（地址填错、落到了网站首页 / 网关错误页）：原文不拼进报错，只给一句人话
const looksHtml = (t) => /^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(String(t || ''));

function httpError(status, text, label, j) {
  let parsed = j;
  if (parsed === undefined) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  if (!parsed && looksHtml(text)) {
    const hint = explainHttp(status, '') || '请求失败';
    return new AdapterError(`${label ? label + ' ' : ''}${status}：${hint}（服务器返回了网页而非接口响应，请检查接口地址）`, { status, detail: '' });
  }
  const up = upstreamMessage(parsed, text);
  const hint = explainHttp(status, up);
  return new AdapterError(`${label ? label + ' ' : ''}${status}：${hint ? hint + (up ? '（' + up.slice(0, 200) + '）' : '') : (up || '请求失败')}`, { status, detail: up });
}

/** 下载结果文件（图片 / 视频 / 音频 URL）→ { bytes, mime }。 */
export async function download(url, { headers = {}, timeoutMs = 300_000, signal, dispatcher, label = '下载结果' } = {}) {
  if (/^data:/.test(url)) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new AdapterError('结果的 data URL 解析不了');
    return { bytes: m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])), mime: m[1] || 'application/octet-stream' };
  }
  const res = await http(url, { headers, timeoutMs, signal, dispatcher, raw: true, label });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { bytes, mime: (res.headers.get('content-type') || '').split(';')[0].trim() || guessMime(url) };
}

export function guessMime(name) {
  const ext = String(name || '').split('?')[0].split('.').pop().toLowerCase();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', pcm: 'audio/L16' }[ext] || 'application/octet-stream';
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(t); reject(new AdapterError('已取消', { code: 'aborted' })); }, { once: true });
});

const finished = new WeakSet();
/** 用这个取消信号跑的任务（一次执行一个信号），上游是不是已经答过「完成」。 */
export const upstreamDone = (signal) => !!signal && finished.has(signal);

/**
 * 异步任务轮询：check() → { done, failed?, value?, error?, progress? }；按间隔查到完成 / 失败 / 超时。
 * onTick({ elapsed, progress }) 每查一次报一次进度。
 * 只有两种答复说明再查也没用，任务才不能继续查询：failed（code 'upstream_failed'，上游明说失败）和查询回 404 / 410（'upstream_missing'，查无此任务）。
 * 所以「完成了却没给结果地址」不算 failed，取结果也别放进 check——那时钱已经花了，之后还可能取得回来。
 * 查到完成时按 signal 记一笔（upstreamDone）：之后哪一步出错都不能再说「上游可能仍在生成」，否则会有人一直等、一直查。
 */
export async function poll(check, { intervalMs = 4000, timeoutMs = 900_000, signal, onTick, label = '任务' } = {}) {
  const t0 = Date.now();
  for (;;) {
    if (signal?.aborted) throw new AdapterError('已取消', { code: 'aborted' });
    let r;
    try { r = await check(); }
    catch (e) { if (e instanceof AdapterError && !e.code && (e.status === 404 || e.status === 410)) e.code = 'upstream_missing'; throw e; }
    if (r && r.done) { if (signal) finished.add(signal); return r.value; }
    if (r && r.failed) throw new AdapterError(`${label}失败：${r.error || '服务方没给原因'}`, { code: 'upstream_failed', detail: r.error || '' });
    const elapsed = Math.round((Date.now() - t0) / 1000);
    onTick?.({ elapsed, progress: r?.progress });
    if (Date.now() - t0 > timeoutMs) throw new AdapterError(`${label}超过 ${Math.round(timeoutMs / 60000)} 分钟还没完成`, { code: 'timeout' });
    await sleep(intervalMs, signal);
  }
}

/** 轮询查询时的瞬时错误（网络抖动、5xx、429、单次查询超时）：跳过这一轮，下一轮再查——钱已经花了，别因一次抖动丢结果。 */
export const isTransient = (e) => !!e && e.code !== 'aborted' && (e.code === 'network' || e.code === 'body_read' || e.code === 'timeout' || e.status === 429 || e.status >= 500);
/** 异步任务（视频 / 音乐）整体等待上限：排队加生成常超过 10 分钟，至少 30 分钟（单个请求的超时另算）。 */
export const longWaitMs = (provider) => Math.max(1800, Number(provider?.timeoutSec) || 600) * 1000;

export const dataUrl = (buf, mime) => `data:${mime || 'application/octet-stream'};base64,${Buffer.from(buf).toString('base64')}`;
export const sleepMs = sleep;
