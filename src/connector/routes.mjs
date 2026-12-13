// 连接器给 bridge 界面用的接口（普通登录态，走核心 /api 的 CORS 与 Origin 守卫）：
//   GET  /api/connector                 设置页：地址、设置、我的授权（主机看全部）、开着的「同类免批」窗口
//   POST /api/connector/settings        改设置（只有主机）
//   POST /api/connector/revoke          { id } 吊销一条授权（主机能吊销任何人的；成员只能吊销自己的）
//   GET  /api/connector/audit?grant=    调用记录（主机看全部，成员看自己的）
//   GET  /api/connector/pending         待批准的请求（这个身份名下的）：授权确认与工具调用
//   POST /api/connector/decide          { id, allow, code?, full?, window? } 处理一条
//   POST /api/connector/clients         { name, redirectUri?, secret? } 手动登记一个客户端（给要求手填客户端编号的，如 Muse）
//   POST /api/connector/clients/delete  { id } 删掉手动登记的客户端，连同它名下的授权
// 变更经账号总线发 { type:'connector.pending' } / { type:'connector.grants' }，开着的面板重拉。

import { requireCtx } from '../runtime/identity.mjs';
import { readBody } from '../runtime/body.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { ownDevices } from '../runtime/devices.mjs';
import { connectorSettings, setConnectorSettings, WINDOW_CHOICES, CONFIRM_MODES } from './settings.mjs';
import { listGrants, revokeGrant, getGrant, createManualClient, listManualClients, deleteManualClient } from './grants.mjs';
import { redirectUriAllowed } from './oauth/clients.mjs';
import { pendingFor, decide, closeWindowsOf, windowsOf } from './approvals.mjs';
import { recentCalls } from './audit.mjs';
import { requestOrigin, MCP_PATH } from './oauth/routes.mjs';
import { PUBLIC_ORIGIN } from '../config/index.mjs';
import { pickOrigin } from '../agent-api/http.mjs';

const json = (res, code, obj) => { if (res.writableEnded) return; res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
async function body(req) { try { return JSON.parse((await readBody(req, 64 * 1024)) || '{}') || {}; } catch { return null; } }

// 给用户复制的地址：在家用局域网地址打开设置页时换成公网地址（云端的客户端连不到局域网）
function publicMcpUrl(req) {
  const o = requestOrigin(req);
  const u = new URL(o);
  return pickOrigin(u.host, u.protocol.replace(':', ''), PUBLIC_ORIGIN) + MCP_PATH;
}

const grantView = (g) => ({ ...g, windows: windowsOf(g.id) });

export function connectorStatus(ctx, req, origin = '') {
  const admin = ctx.kind === 'admin';
  const s = connectorSettings();
  const grants = listGrants(admin ? '' : ctx.key).map(grantView);
  return {
    url: req ? publicMcpUrl(req) : ((PUBLIC_ORIGIN || origin) ? (PUBLIC_ORIGIN || origin) + MCP_PATH : ''),
    settings: admin ? s : { enabled: s.enabled, confirm: s.confirm, windowMin: s.windowMin },
    choices: { confirm: CONFIRM_MODES, windowMin: WINDOW_CHOICES },
    canManage: admin,
    devices: admin ? ownDevices(ctx).map((d) => ({ id: d.id, name: d.name, online: d.online, sameMachine: d.sameMachine })) : [],
    grants,
    clients: listManualClients(admin ? '' : ctx.key),
  };
}

export function registerConnectorRoutes(router, { identify }) {
  router.on('GET', '/api/connector', (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    json(res, 200, connectorStatus(ctx, req));
  });

  router.on('POST', '/api/connector/settings', async (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    if (ctx.kind !== 'admin') return json(res, 403, { error: '只有服务器主机能改连接器设置' });
    const b = await body(req);
    if (!b) return json(res, 400, { error: 'bad json' });
    try {
      const s = setConnectorSettings(b);
      busPublish(ctx.key, { type: 'connector.grants' });
      json(res, 200, { ok: true, settings: s });
    } catch (e) { json(res, e.status || 500, { error: e.message }); }
  });

  router.on('POST', '/api/connector/revoke', async (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    const b = await body(req);
    const id = String(b?.id || '');
    const g = getGrant(id);
    if (!g || (ctx.kind !== 'admin' && g.owner !== ctx.key)) return json(res, 404, { error: '没有这条授权' });
    revokeGrant(id);
    closeWindowsOf(id);
    busPublish(ctx.key, { type: 'connector.grants' });
    if (g.owner !== ctx.key) busPublish(g.owner, { type: 'connector.grants' });
    json(res, 200, { ok: true });
  });

  // 手动登记客户端：登记界面只在设置里（agent 拿不到新编号，同 agent 密钥只能在界面上生成）
  router.on('POST', '/api/connector/clients', async (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    const b = await body(req);
    if (!b) return json(res, 400, { error: 'bad json' });
    const name = String(b.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (!name) return json(res, 400, { error: '给客户端起个名字' });
    const uri = String(b.redirectUri || '').trim();
    if (uri && !redirectUriAllowed(uri)) return json(res, 400, { error: '跳回地址不被接受：要 https、本机回环的 http，或应用的私有协议，且不带 #' });
    try {
      const r = createManualClient({ owner: ctx.key, name, redirectUris: uri ? [uri] : [], secret: b.secret === true });
      busPublish(ctx.key, { type: 'connector.grants' });
      json(res, 200, { ok: true, client: r.client, ...(r.secret ? { secret: r.secret } : {}) });
    } catch (e) { json(res, e.status || 500, { error: e.message }); }
  });

  router.on('POST', '/api/connector/clients/delete', async (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    const b = await body(req);
    const r = deleteManualClient(String(b?.id || ''), ctx.kind === 'admin' ? '' : ctx.key);
    if (!r) return json(res, 404, { error: '没有这个客户端' });
    for (const gid of r.grants) closeWindowsOf(gid);
    busPublish(ctx.key, { type: 'connector.grants' });
    if (r.owner !== ctx.key) busPublish(r.owner, { type: 'connector.grants' });
    json(res, 200, { ok: true, revoked: r.grants.length });
  });

  router.on('GET', '/api/connector/audit', async (req, res, url) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit')) || 100), 400);
    const calls = await recentCalls({ owner: ctx.kind === 'admin' ? '' : ctx.key, grant: String(url.searchParams.get('grant') || ''), limit });
    json(res, 200, { calls });
  });

  router.on('GET', '/api/connector/pending', (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    json(res, 200, { pending: pendingFor(ctx.key) });
  });

  router.on('POST', '/api/connector/decide', async (req, res) => {
    const ctx = requireCtx(identify, req, res); if (!ctx) return;
    const b = await body(req);
    if (!b) return json(res, 400, { error: 'bad json' });
    const r = decide(ctx.key, b.id, { allow: b.allow === true, code: String(b.code || ''), full: b.full === true, window: b.window === true });
    if (!r.ok) return json(res, r.status || 400, { error: r.error });
    json(res, 200, { ok: true, item: r.item });
  });
}
