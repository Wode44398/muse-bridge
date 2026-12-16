// 命令面板（前端 components/palette）读操作表、执行操作的入口。
//
//   GET  /api/palette/ops         这个身份此刻能用的操作：[{ name, group, groupTitle, title, access, slow, params }]
//   POST /api/palette/run         { op, args } → { ok: true, data } / { ok: false, error: { code, message, hint? } }
//
// 操作表就是给 agent 用的那一张（agent-api/registry.mjs）：一条操作登记一次，agent（/agent/v1、mcp__bridge__call）和
// 界面上的面板都用得上。/agent/v1 只认请求头里的密钥、不认 cookie（它放开了跨域）；面板是登录用户自己在点，
// 所以另开这两条走普通登录态的路由，非 GET 由全局的 Origin 检查挡跨站请求。
//
// 危险操作（access = danger）执行前的确认在界面上做：这里要求请求体带 confirmed: true，免得别的调用方漏了那一步。
import { PUBLIC_ORIGIN } from '../config/index.mjs';
import { readBody } from '../runtime/body.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { callOp, catalog, getOp, allGroups, apiAllowed, OpError } from '../agent-api/registry.mjs';
import { pickOrigin } from '../agent-api/http.mjs';

const json = (res, code, o) => {
  if (res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(o));
};
const errBody = (e) => ({ ok: false, error: { code: e.code || 'failed', message: e.message || String(e), ...(e.hint ? { hint: e.hint } : {}) } });

function originOf(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http')).split(',')[0].trim();
  return pickOrigin(host, proto, PUBLIC_ORIGIN);
}

// 登录用户（管理员 / 成员）才进得来；分享链接、快照访客、没登录的一律不给
function callerOf(identify, req, res) {
  const who = identify(req);
  if (!who || who.kind === 'none' || who.kind === 'share') { json(res, 401, { ok: false, error: { code: 'unauthorized', message: 'unauthorized' } }); return null; }
  const ctx = contextFor(who);
  if (!apiAllowed(ctx)) { json(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } }); return null; }
  return { who, ctx };
}

/** 面板用得上的那几项；用不了的操作不列（面板里不放点了没反应的条目）。 */
export function paletteOps(ctx) {
  const titles = new Map(allGroups().map((g) => [g.id, g.title || g.id]));
  return catalog(ctx).filter((op) => op.available).map((op) => ({
    name: op.name, group: op.group, groupTitle: titles.get(op.group) || op.group,
    title: op.title || op.name, access: op.access || 'read', slow: !!op.slow, params: op.params,
  }));
}

export function registerPaletteRoutes(router, { identify }) {
  router.on('GET', '/api/palette/ops', (req, res) => {
    const c = callerOf(identify, req, res);
    if (!c) return;
    json(res, 200, { ok: true, ops: paletteOps(c.ctx) });
  });

  router.on('POST', '/api/palette/run', async (req, res) => {
    const c = callerOf(identify, req, res);
    if (!c) return;
    let body = {};
    try { const raw = await readBody(req, 1_000_000); body = raw.trim() ? JSON.parse(raw) : {}; }
    catch { return json(res, 400, errBody(new OpError('bad_args', '请求体不是有效的 JSON'))); }
    const name = String(body.op || '');
    const op = getOp(name);
    if (!op) return json(res, 404, errBody(new OpError('not_found', `没有操作「${name}」`)));
    if (op.access === 'danger' && body.confirmed !== true) return json(res, 409, errBody(new OpError('confirm_required', '这个操作要先确认')));
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
      const data = await callOp(c.ctx, name, args, { via: 'http', origin: originOf(req), identity: c.who, signal: ac.signal });
      json(res, 200, { ok: true, op: name, data });
    } catch (e) {
      if (e instanceof OpError) return json(res, e.status || 400, errBody(e));
      console.warn('[palette] 操作出错：', name, (e && e.message) || e);
      json(res, 500, errBody(new OpError('failed', (e && e.message) || String(e))));
    }
  });
}
