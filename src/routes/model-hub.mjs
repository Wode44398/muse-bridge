// 设置 › 模型中心 的后端。逻辑在 runtime/model-hub/*。写操作全走 POST（离线 apk 跨源，CORS 只放 GET/POST）。
// 管理员动的是主机那一份；成员动的是他自己那一份（runtime/model-hub/members.mjs），同一组接口，少几样只有主机才有的
//（标了「管理员」的）。成员这份没放行时 GET 照给（own 写明原因），只收删除，别的 403。
// v2（2026-11-10，契约 §5.4）：服务加一次，去向细到每个模型（文本 → Claude / dimensio，媒体 → Media Studio）。
//   GET  /api/model-hub                         → { ok, v: 2, codexHub, agyHub, vertex, services, claude, dimensio|null, studio|null, studioErr?, plugins }   总览（不带任何 Key）
//        studio：null = 没开 Media Studio；读不出来时 [] + studioErr（人话）
//        codexHub：true = codex 扩展接得上模型中心（文本模型可以多一个去向 codex，经网关的 Responses 端点）
//        agyHub：true = agy 扩展接得上模型中心（文本模型可以多一个去向 agy，agy 的请求在 bridge 里翻译后经网关发出）
//        服务视图里 responsesApi（'native' | 'translate' | null = 自动）与 responsesAuto（自动时的走法）；update 的 patch 收 responsesApi
//   POST /api/model-hub/detect   {id} | {draft}  → { ok, conn, models, media|null, warnings }   识别协议、地址、模型目录
//   GET  /api/model-hub/catalog?id=             → { ok, at, models }   一个服务的模型目录（已添加但目录里没有的补在后面）
//   POST /api/model-hub/catalog/add {id, model:{id, kind, label?}} → { ok, model, probe?, probeError? }   手动加一个模型 ID 进目录
//        型号表不认识的文本模型顺手「探测能力」一次（失败不影响添加，原因在 probeError）
//   POST /api/model-hub/model/probe {id, model, lineId?} → { ok, probe, model（目录条目）|null, service }   探测一个文本模型的能力
//        真打几次一两句话的请求：是否对话模型、会不会自己想、输出上限、识图、reasoning_effort 档位（上下文窗口不探）
//   POST /api/model-hub/create   {name?, baseUrl, kind, authStyle?, headers?, useProxy?, key, catalog, assign, media?} → { ok, service, warnings }
//        （老形状 {…服务, lines, models, agents} 也收：老前端、脚本照常能用）
//   POST /api/model-hub/assign   {id, changes:[{id, agents}]} → { ok, service, warnings }   agents = 这个模型去向的全集，[] = 移除
//   POST /api/model-hub/model    {id, model, cacheTtl} → { ok, service }   一个文本模型的提示缓存时长（分钟；0 = 不缓存 / 不提示；null = 自动）
//   POST /api/model-hub/model/advanced {id, model, over?, params?, cacheTtl?} → { ok, service }   高级调用配置（形状见 runtime/model-hub/advanced.mjs；null = 恢复自动）
//   POST /api/model-hub/catalog/remove {id, model} → { ok, service, warnings }   删掉一个手动添加的模型（已添加的先撤掉去向）
//        服务视图里每个文本模型带 cacheTtl?（用户填的）与 cacheAuto: { minutes|null, source }（自动值）
//   POST /api/model-hub/update   {id, patch}     → { ok, service, warnings }   patch.lines 给了就整表替换（没带 key 的线路沿用存着的）；模型走 assign
//   POST /api/model-hub/delete   {id}            → { ok, warnings }
//   POST /api/model-hub/adopt    {from: 'claude' | 'dimensio' | 'studio', id} → { ok, service, warnings }
//        claude / dimensio：地址、协议、型号、Key 照抄成一个模型中心服务（一条线路），全部模型去向 = 两边能给的
//        （id 或上下文窗口不合 Claude 规则的只给 dimensio）；Claude 的原服务从模型菜单里隐藏（不停用：记着它的老会话照常能跑）。
//        studio：原地收编（Studio 服务 id 不变，打上托管标；启停、共享照抄，停用 / 备选的模型只进目录）。
//   GET  /api/model-hub/builtins                → { ok, builtins: [{ id, name, dialect: 'vertex'|'local', enabled, shared, models:[{ id, label, kind, enabled }] }] | null }
//   POST /api/model-hub/builtin  {id, enabled?, shared?, models?: { 模型 id: bool }} → { ok, builtin }   Studio 的内置媒体服务（Vertex / 本机）
//   POST /api/model-hub/builtin/import              → { ok, items }   加上 Vertex / 本机的媒体服务（Studio 一键导入）
//   （管理员）POST /api/model-hub/vertex/detect    → { ok, vertex, chatError?, media: [{ id, ok, error?, added, gone }], builtins }
//        检测 Vertex：对话模型拉目录 + 在对话区零成本探活（countTokens），媒体模型让 Studio 立即巡检它的 Vertex 内置服务；都不动勾选
//   POST /api/model-hub/prefs  { agentMediaConfig?: bool } → { ok, prefs }   模型中心的开关（总览里的 prefs 是生效值）
//        agentMediaConfig：允许 AI 读写媒体模型的调用配置并预演 / 试跑（agent 操作 studio_config.*），12-13 起默认开
//   POST /api/model-hub/balance  {id, force?}    → { ok, balance: [{ lineId, label, enabled, ok, items?, error?, at }] }   各把 Key 的余额 / 限额
//        只有服务视图 balance = true 的服务商能查（形状见 runtime/model-hub/balance.mjs）；60 秒内走缓存，force 跳过
//   保留：POST /vertex、/line/reset、/models（从一条线路拉模型 id 列表）、/test。
// 出错一律 { error: 人话 } + 状态码（400 输入不对、404 没有这个、413 太大、502 / 504 上游连不上 / 超时）。任何响应都不带 Key。
import { readBody } from '../runtime/body.mjs';
import { hostHub } from '../runtime/model-hub/registry.mjs';
import { memberHub, onMemberHubChange } from '../runtime/model-hub/members.mjs';
import { adoptClaudeProvider, adoptTextService, adoptStudioProvider, deleteMemberService, migrateLegacyConfigs } from '../runtime/model-hub/legacy-migrate.mjs';
import { getModule } from '../modules/registry.mjs';
import { hostStudio, studioLink } from '../runtime/model-hub/studio-link.mjs';
import { hubOverview, memberOverview, exportDimensioProvider } from '../runtime/model-hub/overview.mjs';
import { fetchLineModels, testLine } from '../runtime/model-hub/probe.mjs';
import { readServiceBalance } from '../runtime/model-hub/balance.mjs';
import { OWN_KEYS_CLOSED, assertOwnKeys, ownHubGate } from '../runtime/own-keys.mjs';
import { ranByAdmin } from '../runtime/principal.mjs';
import { assertPublicUrl } from '../runtime/public-net.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { registerChatgptRoutes } from './model-hub-chatgpt.mjs';
import { registerModelHubSearchRoutes } from './model-hub-search.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const KB = 1024;

// 报错的出口：有状态码的是我们自己抛的人话，原样给；没有的是意外（多半是读写盘），记日志、给一句通用的话，
// 不把内部的报错原文（路径、栈）直接甩给界面
function sendError(res, e) {
  const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (status === 500) console.error('[model-hub] 请求处理失败：', e?.stack || e?.message || e);
  json(res, status, { error: status === 500 ? `模型中心异常：${String(e?.message || e).slice(0, 200)}` : String(e?.message || e) });
}

export function registerModelHubRoutes(router, { identify }) {
  onMemberHubChange((owner) => busPublish(owner, { type: 'model-hub' }));
  // 动的是谁的那一份 → 模型中心对象；不给用回 null（已经回了 401 / 403）
  const hubOf = (req, res) => {
    const who = identify(req);
    if (who.kind === 'admin') return hostHub;
    if (who.kind === 'user') {
      const ctx = contextFor(who);
      if (!ranByAdmin(ctx)) return memberHub(ctx.key);
      json(res, 403, { error: OWN_KEYS_CLOSED.proxy });   // 管理员代发的那一轮里来的：看不了也动不了成员自己那一份
      return null;
    }
    json(res, who.kind === 'none' || who.kind === 'share' ? 401 : 403, { error: '当前身份无法使用模型中心' });
    return null;
  };
  const guard = (req, res) => {
    const who = identify(req);
    if (who.kind !== 'admin') { json(res, who.kind === 'none' ? 401 : 403, { error: '仅服务器管理员可管理模型中心' }); return false; }
    return true;
  };
  // limit：多数请求很小；create 带着整份识别目录（OpenRouter 一次几百个模型），给到 2 MB
  const take = (path, open, fn, limit) => router.on('POST', path, async (req, res) => {
    const hub = open(req, res);
    if (!hub) return;
    let b;
    try {
      const raw = await readBody(req, limit);
      b = raw.trim() ? JSON.parse(raw) : {};
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('not an object');
    } catch (e) {
      return e?.message === 'body too large'
        ? json(res, 413, { error: `请求内容过大（上限 ${Math.round(limit / KB)} KB）` })
        : json(res, 400, { error: '请求内容不是合法的 JSON 对象' });
    }
    try { json(res, 200, { ok: true, ...(await fn(b, hub)) }); }
    catch (e) { sendError(res, e); }
  });
  const post = (path, fn, limit = 512 * KB) => take(path, guard, fn, limit);             // 只有管理员
  // 管理员与成员都有的：fn(请求体, 谁的那一份)。always = 没放行也收（删除：不能把人困在里面）
  const own = (path, fn, { limit = 512 * KB, always = false } = {}) => take('/api/model-hub/' + path, hubOf, (b, hub) => {
    if (!always) assertOwnKeys(hub.owner, ownHubGate);
    return fn(b, hub);
  }, limit);
  const id = (b) => String(b.id || '');
  // 成员填的地址存之前就说清楚；真发请求时还会再查（runtime/model-hub/pool.mjs）
  const checkUrls = async (hub, o) => {
    if (hub === hostHub) return;
    for (const u of [o?.baseUrl, ...(Array.isArray(o?.lines) ? o.lines.map((l) => l?.baseUrl) : [])]) if (typeof u === 'string' && u.trim()) await assertPublicUrl(u.trim());
  };

  router.on('GET', '/api/model-hub', (req, res) => {
    const hub = hubOf(req, res);
    if (!hub) return;
    try { json(res, 200, { ok: true, ...(hub === hostHub ? hubOverview() : memberOverview(hub)) }); } catch (e) { sendError(res, e); }
  });
  router.on('GET', '/api/model-hub/catalog', (req, res, url) => {
    const hub = hubOf(req, res);
    if (!hub) return;
    try {
      const sid = String(url?.searchParams.get('id') || '');
      if (!sid) throw fail('缺少服务 ID');
      json(res, 200, { ok: true, ...hub.catalogView(sid) });
    } catch (e) { sendError(res, e); }
  });

  own('detect', (b, hub) => hub.detectHub(b));
  registerChatgptRoutes(post);   // ChatGPT 订阅的登录与建服务（model-hub-chatgpt.mjs）
  registerModelHubSearchRoutes(router, { guard, post, json, sendError });   // 搜索资源与统一搜索路由（model-hub-search.mjs）
  own('catalog/add', (b, hub) => hub.catalogAddAndProbe(id(b), b.model));
  own('model/probe', (b, hub) => hub.probeHubModel(id(b), String(b.model || ''), String(b.lineId || '')));
  own('create', async (b, hub) => {
    await checkUrls(hub, b);
    // v2 的形状带 catalog / assign（识别 → 勾选 → 建）；都没带 = 老形状（服务级 agents + 型号清单）
    if (Array.isArray(b.catalog) || Array.isArray(b.assign)) return hub.createHubFromDetect(b);
    return { service: hub.createHubService(b), warnings: [] };
  }, { limit: 2048 * KB });
  own('assign', (b, hub) => hub.assignHubModels(id(b), b.changes));
  own('model', (b, hub) => hub.setHubModelCache(id(b), String(b.model || ''), b.cacheTtl));
  own('model/label', (b, hub) => hub.setHubModelLabel(id(b), String(b.model || ''), b.label));
  own('model/advanced', (b, hub) => hub.setHubModelAdvanced(id(b), String(b.model || ''), { over: b.over, params: b.params, cacheTtl: b.cacheTtl }));
  own('catalog/remove', (b, hub) => hub.catalogRemoveModel(id(b), String(b.model || '')));
  own('update', async (b, hub) => { await checkUrls(hub, b.patch); return hub.updateHubV2(id(b), b.patch || {}); });
  own('delete', (b, hub) => (hub === hostHub ? hub.deleteHubV2(id(b)) : deleteMemberService(id(b), hub)), { always: true });
  post('/api/model-hub/vertex', (b) => ({ vertex: hostHub.updateVertex(b) }));
  post('/api/model-hub/prefs', (b) => ({ prefs: hostHub.setHubPrefs(b) }));
  post('/api/model-hub/vertex/detect', async () => {
    if (!hostHub.vertexView().configured) throw fail('还没配 Vertex 项目：先填项目 ID 并保存凭据');
    const vx = (hostStudio.builtins() || []).filter((b) => b.dialect === 'vertex');
    const [chat, ...media] = await Promise.allSettled([
      hostHub.detectVertex(),
      ...vx.map((b) => hostStudio.syncBuiltin(b.id).then((r) => r && { id: b.id, ok: r.ok, ...(r.error ? { error: r.error } : {}), added: r.added, gone: r.gone })),
    ]);
    return {
      vertex: hostHub.vertexView(), ...(chat.status === 'rejected' ? { chatError: String(chat.reason?.message || chat.reason).slice(0, 300) } : {}),
      media: media.map((m, i) => (m.status === 'fulfilled' ? m.value : { id: vx[i].id, ok: false, error: String(m.reason?.message || m.reason).slice(0, 300), added: [], gone: [] })).filter(Boolean),
      builtins: hostStudio.builtins(),
    };
  });
  own('line/reset', (b, hub) => ({ service: hub.resetHubLine(id(b), String(b.lineId || '')) }));
  own('models', async (b, hub) => {
    const { service, line, key } = hub.lineContext(b);
    return { models: await fetchLineModels(service, line, key) };
  });
  own('test', async (b, hub) => {
    const { service, line, key } = hub.lineContext(b);
    const model = String(b.model || '').trim();
    if (!model) throw fail('请选择要测试的模型');
    return { result: await testLine(service, line, key, model) };
  });
  own('balance', (b, hub) => {
    const svc = hub.getHubService(id(b));
    if (!svc) throw fail('未找到该服务', 404);
    if (!svc.balance) throw fail('该服务商未提供可通过 API Key 查询余额的接口');
    const entries = svc.lines.filter((l) => l.hasKey).map((l) => hub.lineContext({ id: svc.id, lineId: l.id }));
    return readServiceBalance(entries, { force: b.force === true });
  });
  own('adopt', (b, hub) => {
    if (b.from === 'studio') {
      const x = (studioLink(hub.owner).list() || []).find((p) => p && p.id === id(b));
      if (!x) throw fail('Media Studio 中未找到该服务', 404);
      if (x.managed) throw fail('此媒体服务已由模型中心管理');
      const r = adoptStudioProvider(x, { hub });
      return { service: r.service, warnings: r.warnings };
    }
    if (b.from === 'dimensio' && hub === hostHub) {
      // dimensio 的自定义服务：地址、协议、型号、Key 照抄成共用服务。原来那份由前端随后经 dimensio 自己的接口删掉
      //（它的注册表在 harness 进程内存里，这里不碰它的文件）。
      const p = exportDimensioProvider(id(b));
      if (!p) throw fail('未找到该模型服务', 404);
      if (!p.key && p.authStyle !== 'none') throw fail('这个服务的 Key 读不出来，没法照抄；请在 dimensio 里重新填一次 Key 再试');
      const r = adoptTextService({ ...p, models: p.models.map(({ agents: _a, ...m }) => ({ ...m, kind: 'text' })), members: p.shared === true });
      hostHub.markMigrated('dimensio', id(b), r.service.id);
      return { service: r.service, warnings: r.warnings };
    }
    if (b.from !== 'claude') throw fail('只能从 Claude、dimensio 或 Media Studio 的服务搬');
    const r = adoptClaudeProvider(id(b), { hub });
    return { service: r.service, warnings: r.warnings };
  });
  // Media Studio 的内置媒体服务（Vertex / 本机图像模型）：不是「地址 + Key」，数据留在 Studio，由模型中心的 Vertex 卡、本机卡直接读写
  router.on('GET', '/api/model-hub/builtins', (req, res) => {
    if (!guard(req, res)) return;
    try { json(res, 200, { ok: true, builtins: hostStudio.builtins() }); } catch (e) { sendError(res, e); }
  });
  // 加上 Vertex / 本机图像模型的媒体服务（Studio 的一键导入，幂等）；顺带导进来的「地址 + Key」服务（Gemini、OpenRouter 的 Key）当场并进模型中心
  post('/api/model-hub/builtin/import', async () => {
    const studio = getModule('studio');
    if (typeof studio?.importVertex !== 'function') throw fail('此服务器未启用 Media Studio');
    const r = await studio.importVertex();
    try { migrateLegacyConfigs(); } catch (e) { console.error('[model-hub] 导入后并进模型中心失败：', e?.message || e); }
    const items = (r?.items || []).map((x) => ({ id: x.id, ok: !!x.ok, status: x.status, ...(x.reason ? { reason: String(x.reason).slice(0, 200) } : {}) }));
    return { items };
  });
  post('/api/model-hub/builtin', (b) => ({
    builtin: hostStudio.setBuiltin(id(b), {
      ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
      ...(typeof b.shared === 'boolean' ? { shared: b.shared } : {}),
      ...(b.models && typeof b.models === 'object' && !Array.isArray(b.models) ? { models: b.models } : {}),
    }),
  }));
}
