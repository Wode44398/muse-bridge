// 成员自己的账号（设置 › Claude / Codex / Antigravity › 账号）。逻辑在 runtime/member-accounts/。
// 只认成员本人：管理员、分享访客、插件沙箱一律 403，管理员没有任何接口看得到、用得了成员的账号。
// 账号 id 只在本人名下找，别人的 id 回「未找到该账号」，和不存在一个样。凭据只进不出。
//   GET  /api/own-accounts?agent=&force=1     → { ok, agent, gate, shared, prefs, using, accounts, login }；force：现在就重读用量（各家按自己的读法，读不了的不理）
//   POST /api/own-accounts/add                { agent, label?, token, plan? }     贴长期令牌
//   POST /api/own-accounts/update             { agent, id, label?, plan?, token? }
//   POST /api/own-accounts/active|remove      { agent, id }
//   POST /api/own-accounts/move               { agent, id, delta: -1 | 1 }
//   POST /api/own-accounts/freeze             { agent, id, frozen, forMs? }
//   POST /api/own-accounts/prefs              { agent, source?, ownToShared?, sharedToOwn?, autoNext?, strategy? }
//   POST /api/own-accounts/login/start        { agent, label?, id?（给已有的账号重新登录） }
//   POST /api/own-accounts/login/code|cancel  { agent, flow, code? }
import { readBody } from '../runtime/body.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { listUsers } from '../users.mjs';
import { onPolicyChange } from '../runtime/policy.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { MANUAL_PLANS } from '../runtime/claude-account.mjs';
import { freezeRequest } from '../runtime/pool-freeze.mjs';
import * as own from '../runtime/member-accounts.mjs';

const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };

export function registerOwnAccountRoutes(router, { identify }) {
  own.ownEvents.on('change', ({ member, agent }) => busPublish('u:' + member, { type: 'own.accounts', agent }));
  // 服主开关这一项：在线的成员当场看到入口出现或消失
  onPolicyChange((now, was) => {
    for (const [agent, a] of own.ownAdapters()) if (a.grants.some((g) => now.member[g] !== was.member[g])) for (const u of listUsers()) busPublish('u:' + u.id, { type: 'own.accounts', agent });
  });

  const me = (req, res) => {
    const who = identify(req);
    if (who.kind === 'none' || who.kind === 'share') { json(res, 401, { error: 'unauthorized' }); return null; }
    const ctx = contextFor(who);
    if (ctx.kind !== 'user' || !ctx.user) { json(res, 403, { error: '仅成员可管理自己的账号' }); return null; }
    return ctx;
  };
  const adapterOf = (agent, res) => { const a = own.ownAdapter(agent); if (!a) json(res, 404, { error: '不支持的 agent' }); return a; };

  router.on('GET', '/api/own-accounts', async (req, res, url) => {
    const ctx = me(req, res); if (!ctx) return;
    const agent = url.searchParams.get('agent') || 'claude';
    const a = adapterOf(agent, res); if (!a) return;
    json(res, 200, { ok: true, agent, ...await a.view(ctx, { force: url.searchParams.get('force') === '1' }) });
  });

  // 改动类：fn(ctx, body, adapter, agent) → { error } | 结果。open = 关了这项功能也能用（移除、改回服主的：不能把人困在里面）
  const act = (path, fn, { open = false } = {}) => router.on('POST', '/api/own-accounts/' + path, async (req, res) => {
    const ctx = me(req, res); if (!ctx) return;
    let b; try { b = JSON.parse(await readBody(req, 64 * 1024)) || {}; } catch { return json(res, 400, { error: '请求格式无效' }); }
    const agent = String(b.agent || 'claude');
    const a = adapterOf(agent, res); if (!a) return;
    if (!open && !(a.gate ? a.gate(ctx, path, b) : a.open(ctx))) return json(res, 403, { error: '此服务器未开放成员自带账号' });
    try {
      const r = await fn(ctx, b, a, agent);
      if (r?.error) return json(res, r.error === '未找到该账号' ? 404 : 400, { error: r.error });
      json(res, 200, { ok: true, ...(r?.id ? { id: r.id, first: !!r.first } : {}), ...await a.view(ctx) });
    } catch (e) {
      // 出错原文可能带着官方程序的输出，不回也不记，只留是哪一步
      console.error(`[own-accounts] ${agent} ${path} 失败：${e?.code || e?.name || 'Error'}`);
      json(res, e?.status || 500, { error: e?.code === 'MEMBER_BOX' || e?.say ? e.message : '操作失败，请稍后重试' });
    }
  });
  // 套餐只有 Claude 要自己填，别家由登录信息带来
  const plan = (v, agent = 'claude') => (agent === 'claude' && (v === '' || MANUAL_PLANS.includes(v)) ? v : undefined);

  act('add', (ctx, b, a) => a.add(ctx.user, { ...b, plan: plan(b.plan) || '' }));
  act('update', async (ctx, b, a, agent) => {
    const id = String(b.id || '');
    if (typeof b.token === 'string' && b.token) { const r = await a.replace(ctx.user, id, b); if (r.error) return r; }
    return own.updateOwn(ctx.user, agent, id, { label: b.label, plan: plan(b.plan, agent) });
  });
  act('active', (ctx, b, a, agent) => { const id = String(b.id || ''); const r = own.setActiveOwn(ctx.user, agent, id); if (r.ok) a.activated(ctx.user, id); return r; });
  act('move', (ctx, b, _a, agent) => own.moveOwn(ctx.user, agent, String(b.id || ''), Number(b.delta) || 0));
  act('freeze', (ctx, b, _a, agent) => { const f = freezeRequest(b); return f ? own.freezeOwn(ctx.user, agent, String(b.id || ''), f) : { error: '缺少 frozen' }; });
  act('remove', async (ctx, b, a) => { const r = await a.remove(ctx.user, String(b.id || '')); if (r.ok) await a.released(ctx); return r; }, { open: true });
  act('prefs', (ctx, b, _a, agent) => own.setOwnPrefs(ctx.user, agent, b), { open: true });
  act('login/start', (ctx, b, a) => a.login.start(ctx.user, { label: String(b.label || '').slice(0, 40), replace: String(b.id || '') }));
  act('login/code', (ctx, b, a) => a.login.submit(ctx.user, String(b.flow || ''), b.code));
  act('login/cancel', (ctx, b, a) => a.login.cancel(ctx.user, String(b.flow || '')), { open: true });
}
