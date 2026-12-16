// 手机外壳话卡上的回复（POST /api/phone-control/event {type:'reply', owner, agent, text}）：当作那个会话里用户本人发的一条消息送进去。
//
// 复用 agent 接口的 chat.send（与命令面板同一条路：via 'http'、没有会话来源 = 用户本人），会话在跑就插话（steer）、不在跑就起新一轮；
// 三家（Claude / Codex / Antigravity）的分发、正文清洗、排队与插话都在那里，这里不另造。
// owner 来自手机，必须确认它属于发请求的这个账号：这个账号的命令带出去过这个 owner（通道记的 lastUsed），
// 或那一家的协作驱动确认这个身份下有这个会话；都不成立就拒，不替别的账号起轮。

import { ownerSeen } from './phone-control.mjs';

const AGENTS = new Set(['claude', 'codex', 'agy']);
const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const TEXT_MAX = 4000;
const EXISTS_MS = 5000;

let testDeps = null;
/** 测试钩子：经事件路由走到这里时换掉发送与会话核对（传 null 还原）。 */
export function _setReplyDepsForTest(d) { testDeps = d || null; }

async function defaultExists(ctx, agent, sid) {
  const { getDriver } = await import('../collab/drivers.mjs');
  const d = getDriver(agent);
  if (!d || typeof d.exists !== 'function') return undefined;
  return Promise.race([Promise.resolve(d.exists(ctx, sid)), new Promise((r) => setTimeout(() => r(undefined), EXISTS_MS).unref?.())]);
}
async function defaultSend(ctx, args) {
  // ops/index.mjs 登记操作（服务端里 agent-api 插件也会 import，模块只求值一次）；给接口插件关着的实例兜底
  const [{ callOp }, { identityOfCtx }] = await Promise.all([import('../agent-api/registry.mjs'), import('./identity.mjs'), import('../agent-api/ops/index.mjs')]);
  return callOp(ctx, 'chat.send', args, { via: 'http', origin: '', identity: identityOfCtx(ctx) });
}

/**
 * @param {object} ctx 发请求那台手机的身份（contextFor）
 * @param {{owner?:string, agent?:string, text?:string}} body
 * @param {{send?:Function, exists?:Function}} deps 测试注入
 * @returns {Promise<{ok:true, sessionId:string, status?:string}|{ok:false, error:string}>}
 */
export async function routePhoneReply(ctx, body, deps = testDeps || {}) {
  const { send = defaultSend, exists = defaultExists } = deps;
  const owner = String(body?.owner || '').trim();
  const agent = String(body?.agent || '').trim();
  let text = String(body?.text ?? '').trim();
  if (!text) return { ok: false, error: '回复内容为空' };
  if (agent === 'connector') return { ok: false, error: '连接器的调用方不在 bridge 里，回复送不过去' };
  if (!AGENTS.has(agent)) return { ok: false, error: '不认识的 agent：' + (agent || '（空）') };
  if (!SID_RE.test(owner)) return { ok: false, error: '会话标识不对，回复送不过去' };
  if ([...text].length > TEXT_MAX) text = [...text].slice(0, TEXT_MAX).join('');
  if (!ownerSeen(ctx.key, owner)) {
    let had;
    try { had = await exists(ctx, agent, owner); } catch { had = undefined; }
    if (had !== true) return { ok: false, error: '这个会话不存在，或不属于当前账号' };
  }
  try {
    const r = await send(ctx, { ...(agent === 'claude' ? {} : { agent }), sessionId: owner, message: text, whenBusy: 'steer' });
    return { ok: true, sessionId: (r && r.sessionId) || owner, ...(r && r.status ? { status: String(r.status) } : {}) };
  } catch (e) {
    return { ok: false, error: String(e?.message || e || '没送进去').slice(0, 200) };
  }
}
