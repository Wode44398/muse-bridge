// 不经模型中心网关、直接连服务地址的 Chat Completions 请求：地址是官方 OpenAI 时按 pro-mode.mjs 的规则选 Chat 还是 Responses。
// 直连的服务和网关里的服务共用一套判断，同一个型号从哪条路走结果都一样。
import { withOfficialOpenAI } from './pro-mode.mjs';

/**
 * provider = 自定义服务（用到 id、owner、baseUrl）；body = Chat Completions 请求体；
 * post(sub, init) = 真正发请求（sub 是 /chat/completions 或 /responses，一次调用里可能被叫多次），回 fetch Response。
 * signal = 调用方断开：正在翻译的 Responses 流立刻关掉（post 自己的请求由 post 管）。
 * 回来的总是 Chat Completions 形状。别家地址原样发一次，不改内容。
 */
export function officialChat(provider, body, headers, post, signal) {
  // 记忆（哪个型号要改道、加密推理）按 id 分开：带上属主与前缀，成员之间、和网关里的服务都不串
  const service = { id: `direct:${provider.owner || 'host'}|${provider.id || ''}`, kind: 'openai', baseUrl: provider.baseUrl, lines: [] };
  const send = withOfficialOpenAI((a) => post(a.rest, { method: a.method, headers: a.headers, body: a.body }));
  return send({ service, proto: 'openai', rest: '/chat/completions', search: '', method: 'POST', headers, body: Buffer.from(JSON.stringify(body)), signal });
}
