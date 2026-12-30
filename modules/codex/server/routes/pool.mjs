// 号池接口（方案第十一节）。写操作只给管理员；成员只能读共享号的概况。

import * as accounts from '../pool/accounts.mjs';
import { poolSnapshot } from '../pool/index.mjs';
import { startDeviceLogin, cancelLogin, loginStatus, addApiKeyAccount, deleteAccount } from '../pool/login.mjs';
import { ensureHost, dropHost, hostOf } from '../pool/hosts.mjs';
import { clearCooldown } from '../pool/limits.mjs';
import { listResetCards, useResetCard } from '../pool/reset-cards.mjs';
import { codexCtxOf, adminCtxOf, readJsonBody, replyJson, replyError } from './common.mjs';

export function registerCodexPoolRoutes(router, { identify }) {
  const codexCtx = codexCtxOf(identify);
  const adminCtx = adminCtxOf(identify);

  router.on('GET', '/api/codex/pool', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    replyJson(res, 200, await poolSnapshot(ctx));
  });

  router.on('GET', '/api/codex/pool/usage', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const force = ctx.kind === 'admin' && url.searchParams.get('force') === '1';
    replyJson(res, 200, await poolSnapshot(ctx, { withLimits: true, force }));
  });

  router.on('POST', '/api/codex/pool/login/start', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    try { replyJson(res, 200, { flow: await startDeviceLogin({ accountId: body.accountId || null, label: body.label || '' }) }); }
    catch (e) { replyError(res, e); }
  });

  router.on('POST', '/api/codex/pool/login/cancel', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    try { replyJson(res, 200, { flow: await cancelLogin(String(body.flowId || '')) }); }
    catch (e) { replyError(res, e); }
  });

  router.on('GET', '/api/codex/pool/login/status', (req, res, url) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const flow = loginStatus(String(url.searchParams.get('flowId') || ''));
    if (!flow) { replyJson(res, 404, { error: '登录流程不存在' }); return; }
    replyJson(res, 200, { flow });
  });

  router.on('POST', '/api/codex/pool/apikey', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    try {
      const a = await addApiKeyAccount({ apiKey: body.apiKey, label: body.label });
      replyJson(res, 200, { ok: true, account: { id: a.id, label: a.label, kind: a.kind } });
    } catch (e) { replyError(res, e); }
  });

  router.on('POST', '/api/codex/pool/update', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const a = accounts.updateAccount(String(body.id || ''), body);
    if (!a) { replyJson(res, 404, { error: '账号不存在' }); return; }
    // 停用的号空闲时把进程也停掉（本机账号不停：桌面版与预热都靠它）
    if (a.disabled && a.id !== accounts.LOCAL_ID) dropHost(a.id).catch(() => {});
    replyJson(res, 200, { ok: true });
  });

  // 冻结 / 解冻：{ id, frozen, forMs? }（forMs 0 = 直到手动解冻）。冻结的号不开新会话、选号不选它，钉在它上面的会话下一轮先迁走；
  // 空闲的进程顺手停掉（本机账号不停：桌面版与预热都靠它），解冻后下次用到再起
  router.on('POST', '/api/codex/pool/freeze', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    if (typeof body.frozen !== 'boolean') { replyJson(res, 400, { error: '缺少 frozen' }); return; }
    const r = accounts.setFreeze(String(body.id || ''), { frozen: body.frozen, forMs: Number(body.forMs) || 0 });
    if (r.error) { replyJson(res, r.status || 400, { error: r.error }); return; }
    if (body.frozen && r.account.id !== accounts.LOCAL_ID) dropHost(r.account.id).catch(() => {});
    replyJson(res, 200, { ok: true, ...(r.switchedTo ? { switchedTo: r.switchedTo } : {}) });
  });

  router.on('POST', '/api/codex/pool/move', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const ok = accounts.moveAccount(String(body.id || ''), body.index);
    replyJson(res, ok ? 200 : 404, ok ? { ok } : { error: '账号不存在' });
  });

  router.on('POST', '/api/codex/pool/active', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const ok = accounts.setActive(String(body.id || ''), { byHand: true });
    replyJson(res, ok ? 200 : 404, ok ? { ok } : { error: '账号不存在' });
  });

  router.on('POST', '/api/codex/pool/delete', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    try { replyJson(res, 200, await deleteAccount(String(body.id || ''))); }
    catch (e) { replyError(res, e); }
  });

  router.on('POST', '/api/codex/pool/router', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    replyJson(res, 200, { ok: true, router: accounts.setRouterSettings(body) });
  });

  // 进程起不来（退避中 / 连续失败）或登录后要重读：清退避与冷却、重启进程
  router.on('POST', '/api/codex/pool/restart', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const id = String(body.id || '');
    if (!accounts.getAccount(id)) { replyJson(res, 404, { error: '账号不存在' }); return; }
    const server = hostOf(id);
    if (server && (server.turns.size || server.holds?.size || server.serverRequests.size)) { replyJson(res, 409, { error: '该账号仍有任务在运行' }); return; }
    try {
      if (server) { await server.stop({ graceful: true }); server.resetBackoff(); }
      clearCooldown(id);
      await ensureHost(id);
      replyJson(res, 200, { ok: true });
    } catch (e) { replyError(res, e, 502); }
  });

  // 重置卡（Codex 的额度重置）：逐张列出
  router.on('GET', '/api/codex/pool/reset-cards', async (req, res, url) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    try { replyJson(res, 200, await listResetCards(String(url.searchParams.get('id') || ''))); }
    catch (e) { replyError(res, e, 502); }
  });

  // 用掉一张：花掉就没了，只给管理员手动点，必须带 confirm:true。creditId 不给就由上游挑下一张
  router.on('POST', '/api/codex/pool/reset-credit', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    if (body.confirm !== true) { replyJson(res, 400, { error: '使用重置卡需要确认（confirm:true）' }); return; }
    try { replyJson(res, 200, { ok: true, ...await useResetCard(String(body.id || ''), { creditId: String(body.creditId || ''), idempotencyKey: String(body.idempotencyKey || '') }) }); }
    catch (e) { replyError(res, e, 502); }
  });
}
