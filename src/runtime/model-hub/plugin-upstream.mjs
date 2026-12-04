// 模型网关的「插件」上游（12-04，本机模型插件）：插件用 ctx.models.provide 登记的 OpenAI Chat Completions 服务，
// 经网关的 responses 段给 Codex 用（model-services.mjs 的自动 Responses 地址：/<键>/plugin:<16 位哈希>/responses）。
//
// 和 API 池（pool.mjs）的区别：
//   · 只有一条「线路」：插件给的 baseUrl + apiKey，鉴权头由这里按 authStyle 生成；进来的 authorization（Codex 的 hub 路由
//     会带上插件的 Key）一律丢掉，不转发任何来路的凭据。
//   · 只认 Responses 翻译过来的请求（handler 调用时带 agent），网关的 openai / anthropic 段直接打这个服务 = 404。
//   · 带 x-bridge-agent: <agent>（插件据此记「谁在调」）。
//   · 「等应答头」有超时（服务的 timeoutSec，插件常给 1800）；应答头回来之后的流不限时（本机模型加载时插件每 5 秒发一行注释保活）。
//   · 缺省直连（插件服务多是本机地址，别绕出站代理）；compat.useProxy === true 才走全局代理。
import { Agent } from 'undici';
import { KEEPALIVE } from '../upstream-conn.mjs';

const DIRECT = new Agent({ ...KEEPALIVE, connect: { timeout: 30_000 }, headersTimeout: 0, bodyTimeout: 0 });
const FORWARD = ['content-type', 'accept'];

/** 插件服务的鉴权头（同 Claude 代理的写法）。 */
export function pluginAuthHeaders(service) {
  const key = service.apiKey || '';
  const style = service.authStyle || (key ? 'bearer' : 'none');
  if (!key || style === 'none') return {};
  return style === 'bearer' ? { authorization: 'Bearer ' + key } : style === 'goog' ? { 'x-goog-api-key': key } : { 'x-api-key': key };
}

/**
 * 网关的上游处理器形状：({ service, proto, rest, search, method, headers, body, signal, agent }) → Response。
 * service 是 registry 的 resolver 给的插件服务记录（kind 'plugin'）。
 */
export async function handlePluginUpstream({ service, proto, rest, search, method, headers, body, signal, agent }) {
  if (proto !== 'openai' || !agent) throw Object.assign(new Error('插件提供的服务只经 Responses 段给 Codex 用'), { status: 404 });
  const h = {};
  for (const k of FORWARD) if (headers?.[k]) h[k] = headers[k];
  for (const x of service.headers || []) {
    const k = String(x.name || '').toLowerCase();
    if (k && k !== 'authorization' && k !== 'x-api-key') h[k] = x.value;
  }
  Object.assign(h, pluginAuthHeaders(service), { 'x-bridge-agent': String(agent) });
  const ac = new AbortController();
  const onAbort = () => ac.abort(signal.reason);
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const sec = Number.isFinite(service.timeoutSec) && service.timeoutSec > 0 ? service.timeoutSec : 600;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(new Error('timeout')); }, sec * 1000);
  timer.unref?.();
  const url = String(service.baseUrl || '').replace(/\/+$/, '') + rest + (search || '');
  try {
    return await fetch(url, {
      method, headers: h, body: body ?? undefined, signal: ac.signal, redirect: 'manual',
      ...(service.compat?.useProxy === true ? {} : { dispatcher: DIRECT }),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    if (timedOut) throw Object.assign(new Error(`「${service.name || service.id}」等了 ${sec} 秒没有响应`), { status: 504 });
    throw Object.assign(new Error(`「${service.name || service.id}」连不上：${String(e?.cause?.code || e?.cause?.message || e?.message || e).slice(0, 160)}`), { status: 502 });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
