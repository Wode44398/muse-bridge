// Codex 各路由共用的小件：身份与准入、读 JSON 请求体、回 JSON。

import { readBody } from '@bridge/core/runtime/body.mjs';
import { requireCtx } from '@bridge/core/runtime/identity.mjs';

export function replyJson(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

/** 能用 Codex 的身份（ctx.allowCodex 由核心按 agent 开关与身份档算好）；不能用回 403 并返回 null。 */
export function codexCtxOf(identify) {
  return (req, res) => {
    const ctx = requireCtx(identify, req, res);
    if (!ctx) return null;
    if (!ctx.allowCodex) {
      replyJson(res, 403, { error: '这个账号没有开通 Codex（需要管理员开放给完全信任的成员）' });
      return null;
    }
    return ctx;
  };
}

/** 只给主机管理员（号池、设置、重置卡这类）。 */
export function adminCtxOf(identify) {
  const codexCtx = codexCtxOf(identify);
  return (req, res) => {
    const ctx = codexCtx(req, res);
    if (!ctx) return null;
    if (ctx.kind !== 'admin') { replyJson(res, 403, { error: '只有管理员能管理 Codex 号池与设置' }); return null; }
    return ctx;
  };
}

export async function readJsonBody(req, res) {
  try { return JSON.parse((await readBody(req)) || '{}'); }
  catch { replyJson(res, 400, { error: 'bad json' }); return null; }
}

/** 把 e.status / e.message 回给前端（没有 status 当 500）。 */
export function replyError(res, e, fallback = 500) {
  replyJson(res, e?.status || fallback, { error: String(e?.message || e), ...(e?.code ? { code: e.code } : {}) });
}
