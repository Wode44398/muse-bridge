// Antigravity 分页 REST 与 SSE 路由：会话列表 / 历史恢复 / 隐藏重命名（收藏、彻底删除、全文搜索见 agy-session-manage.mjs）、在线配置切换、
// 权限与表单提问应答、任务中止与重连重放、守护进程状态与重启、分页设置与项目。

import { createReadStream, realpathSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream';
import path from 'node:path';
import { readBody } from '@bridge/core/runtime/body.mjs';
import { requireCtx } from '@bridge/core/runtime/identity.mjs';
import { USER_ONLY_CODE, assistantCaller, refuseUserOnly } from '@bridge/core/runtime/user-only.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { tagSessions } from '@bridge/core/collab/list-tags.mjs';
import { writeSseHeaders } from '@bridge/core/runtime/sse.mjs';
import {
  getCurrentGen, getLiveGens, findGenBySession, genWrite, genSubscribe,
} from '@bridge/core/runtime/gen.mjs';
import { isPathInside, streamFile } from '@bridge/core/runtime/http-file.mjs';
import { sendJson as sendBigJson } from '@bridge/core/routes/static-compress.mjs';
import { isHtmlFile, respondHtmlSite } from '@bridge/core/runtime/html-site.mjs';
import { refreshAgentStatus } from '@bridge/core/runtime/agent-status.mjs';
import { pluginOn } from '@bridge/core/plugins/state.mjs';
import { CAPABILITIES } from '@bridge/core/config/capabilities.mjs';
import { getAcpClient, acpFor, acpClientsOf, acpHolding, acpPrimary, restartAgy } from '../acp/index.mjs';
import { isAgyTenant, refusalOf } from '../tenants.mjs';
import { chatAccount, chatQuota } from '../member/view.mjs';
import { byokFallbackModels } from '../byok/index.mjs';
import { guardBroken, GUARD_BROKEN_MESSAGE } from '../guard/liveness.mjs';
import { registerAgyGuardRoutes } from './agy-guard.mjs';
import { agyDataDir } from '../acp/binary.mjs';
import { agyGenKey } from '../agents/agy.mjs';
import { scheduleAgyPremount } from '../premount.mjs';
import { discardSpares, prewarmAgyNewChat, spareEnabled } from '../spare.mjs';
import { agyDraftContext, compactView } from '../draft-context.mjs';
import {
  listAgySessions, loadAgySessionDetail, hideSessions,
  restoreAllHiddenSessions, countHiddenSessions, getSessionMeta, resolveVerifiedSessionCwd,
} from '../sessions.mjs';
import {
  loadAgySettings, saveAgySettings, DEFAULT_AGY_SETTINGS,
} from '../settings.mjs';
import { listProjects, projectOrder, setProjectOrder, createProject, pinProject, renameProject, deleteProject, getProject, authorizeProjectPath } from '../projects.mjs';
import {
  readAgyAccountInfo,
  resolveAgyLogInfo,
  getAgyCliVersion,
  probeCatalogAndTierIfNeeded,
} from '../cli-ops.mjs';
import { registerAgySettingsRoutes } from './agy-settings.mjs';
import { registerAgyPromptRoutes } from '../prompt/routes.mjs';
import { registerAgyPoolRoutes } from './agy-pool.mjs';
import { getAgyQuota } from '../quota.mjs';
import {
  activeAccountId,
  boundAccountForSession,
  checkHostLogin,
  hostLoginStale,
  effectivePlan,
  fetchAccountQuota,
  getAccountInternal,
  getActiveAccount,
  hasNonLocalAccounts,
  noteQuotaBuckets,
  smartActive,
} from '../pool/index.mjs';
import { registerAgyInternalRoutes } from './agy-internal.mjs';
import { registerAgySessionManageRoutes } from './agy-session-manage.mjs';
import { registerAgySessionHistoryRoutes } from './agy-session-history.mjs';
import {
  hideAgySession, restoreAgySession, renameAgySession, applyAgyConfig, answerAgyPermission, answerAgyQuestion,
} from '../session-actions.mjs';
import { registerAgySubagentRoutes } from './agy-subagents.mjs';
import { stopSubagentMonitor, listBackgroundWaitingSessions } from '../subagent-monitor.mjs';
import { runView, publishAgySessions, publishAgyProjects } from '../presence.mjs';
import { listQueue, removeQueued, queueView } from '../queue.mjs';
import { sessionBrainDir } from '../background.mjs';
import { isSessionArtifact } from '../deliverables.mjs';
import { isSwarmFrameFile } from '../swarm.mjs';
import { isStandaloneSession } from '../standalone.mjs';
import { clampLimit, requestFp, wireDetail } from '../session-page.mjs';
import { genEmit } from '@bridge/core/runtime/gen.mjs';

const sendJson = (res, code, obj, extraHeaders = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(obj));
};

async function parseJsonBody(req, res) {
  let parsed;
  try {
    const raw = await readBody(req);
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    sendJson(res, 400, { error: '请求体不是有效的 JSON' });
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    sendJson(res, 400, { error: '请求体必须是 JSON 对象' });
    return null;
  }
  return parsed;
}

export function registerAgyRoutes(router, { identify }) {
  const agyCtx = (req, res) => {
    const ctx = requireCtx(identify, req, res);
    if (!ctx) return null;
    if (!ctx.allowAgy) {
      sendJson(res, 403, { error: 'Antigravity 未启用，或你的账号没有使用权限' });
      return null;
    }
    // 守卫被认定没生效的成员：他的进程不再起，所有接口统一答这一句（不然各处取进程时各抛各的）
    if (isAgyTenant(ctx) && guardBroken(ctx.key)) {
      sendJson(res, 503, { error: GUARD_BROKEN_MESSAGE });
      return null;
    }
    return ctx;
  };

  // 主机上那个 agy 的事（账号登出、全局 MCP 服务与插件、CLI 升级）：只给主机管理员。
  // 注册成员用自己单独的进程，但登录态、agy 的全局配置是主机的；这几样又都能在主机上执行任意命令。
  const hostAdminCtx = (req, res) => {
    const ctx = agyCtx(req, res);
    if (!ctx) return null;
    if (ctx.kind !== 'admin') {
      sendJson(res, 403, { error: '仅主机管理员可更改此设置' });
      return null;
    }
    return ctx;
  };

  const genKeyOf = (ctx) => agyGenKey(ctx.key);

  // ── 守护进程状态 / 重启 / 登出 ──────────────────────────────────────────────
  router.on('GET', '/api/agy/status', async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const client = acpPrimary(ctx);
    const host = ctx.kind === 'admin';
    // 成员此刻用不了的原因（服主没向他提供、自己没有能用的账号）；进沙箱的成员用的是他自己的账号，主机上那份登录与他无关
    const no = refusalOf(ctx);
    const mine = boxed(ctx) ? chatAccount(ctx, client) : null;
    if (url.searchParams.get('ensure') === '1' && !no && !client.status().running && !client.stoppedAfterCrashes) {
      try { await client.ensureStarted(); } catch {}
    }
    if (url.searchParams.get('probe') === '1' && !mine && !no && !client.stoppedAfterCrashes) {
      await probeCatalogAndTierIfNeeded(client);
    }
    // 记着「没登录」的再核实一次，要在进程起来之后（没起来问不了）。没进沙箱的成员，登录状态有一项取自主机进程，那边也问（只更新状态，内容不下发）
    if (!no) {
      const force = url.searchParams.get('ensure') === '1';
      const ask = mine ? [client] : [...new Set([client, getAcpClient()])];
      await Promise.all(ask.map((c) => c.recheckAuth({ force })));
    }
    // 桌面版 agy 换了号：默认账号跟着换（最多等 1.5 秒，读不完下次再说）
    if (host) await Promise.race([checkHostLogin().catch(() => null), new Promise((r) => setTimeout(r, 1500))]);
    const status = client.status();
    const cliVersion = await getAgyCliVersion(client);
    const localAccount = mine ? {} : readAgyAccountInfo(host ? client : getAcpClient());
    const activeAcct = getActiveAccount();
    const hostAccount = hasNonLocalAccounts() && activeAcct && activeAcct.source !== 'local'
      ? {
        ...localAccount,
        authed: true,
        email: activeAcct.email || localAccount.email,
        tier: activeAcct.tierName || localAccount.tier || effectivePlan(activeAcct) || null,
        localAuthed: localAccount.authed,
        poolAccount: {
          id: activeAcct.id,
          label: activeAcct.label,
          email: activeAcct.email,
          plan: effectivePlan(activeAcct),
          source: activeAcct.source,
        },
      }
      : {
        ...localAccount,
        localAuthed: localAccount.authed,
        ...(activeAcct ? {
          poolAccount: {
            id: activeAcct.id,
            label: activeAcct.label,
            email: activeAcct.email || localAccount.email || '',
            plan: effectivePlan(activeAcct),
            source: activeAcct.source,
          },
        } : {}),
      };
    // 服务器上的路径（CLI 装在哪、进程的占位目录、日志文件）只给主机管理员
    const shown = host ? status : { ...status, cliPath: '', daemonCwd: '', logFile: '', dataDir: '' };
    sendJson(res, 200, {
      ...shown,
      cliVersion,
      // 登录与号池属于主机管理员：成员只需要知道「登没登上」，邮箱、号池细节与日志位置不给
      account: host
        ? hostAccount
        : mine?.account || { authed: hasNonLocalAccounts() || localAccount.authed, email: null, authMethod: null, tier: null },
      ...(mine ? { catalog: mine.catalog } : {}),
      ...(no ? { blocked: { title: no.title, message: no.message } } : {}),
      logInfo: host ? resolveAgyLogInfo(client) : null,
      hiddenCount: countHiddenSessions(ctx.agyDir),
      // 没选文件夹就发消息时会话实际落到的目录（工作空间根）：前端文件夹芯片据此如实显示
      defaultCwd: ctx.cwd || '',
      // 外接模型（byok/）也在里面：新对话还没握手时的模型清单，以及菜单里按服务分组、画服务的品牌标
      fallbackCapabilities: CAPABILITIES.agy
        ? { ...CAPABILITIES.agy, models: [...CAPABILITIES.agy.models, ...(mine ? [] : byokFallbackModels(isAgyTenant(ctx) ? 'member' : 'host'))] }
        : null,
    }, { 'Cache-Control': 'no-store' });
  });

  // 账号模型额度（开口仪表中间那个数字 + 弹层明细）：按当前活动号（智能分派时按会话绑定号）查询；
  // 本机默认号优先读 agy 内嵌 language server（1–2ms）并反哺号池缓存，OAuth 池内号直查 CCPA。
  router.on('GET', '/api/agy/quota', async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const host = ctx.kind === 'admin';
    const force = url.searchParams.get('force') === '1';
    const sid = String(url.searchParams.get('session') || '').trim();
    const model = String(url.searchParams.get('model') || '').trim();
    // 进沙箱的成员看自己账号的；服主没向他提供的，服务器账号的额度也不给看
    if (boxed(ctx) || refusalOf(ctx)) {
      sendJson(res, 200, boxed(ctx) ? await chatQuota(ctx, { model, force }) : { buckets: [], at: 0, error: null }, { 'Cache-Control': 'no-store' });
      return;
    }
    const targetId = (smartActive() && sid && boundAccountForSession(sid, model)) || activeAccountId();
    const acct = targetId ? getAccountInternal(targetId) : null;
    const accountTag = host && acct
      ? { id: acct.id, label: acct.label, email: acct.email, plan: effectivePlan(acct), source: acct.source }
      : null;

    if (acct && (acct.refreshToken || acct.source === 'slot')) {
      const q = await fetchAccountQuota(acct.id, { force });
      sendJson(res, 200, {
        buckets: q?.buckets || [],
        at: q?.at || Date.now(),
        error: q?.error || null,
        ...(q?.stale ? { stale: true } : {}),
        ...(accountTag ? { account: accountTag } : {}),
      }, { 'Cache-Control': 'no-store' });
      return;
    }

    const q = await getAgyQuota(acpPrimary(ctx), { force });
    if (!q.error && Array.isArray(q.buckets) && q.buckets.length) {
      // 本机刚换号、进程还没重启时读到的是上一任的额度：照常显示（进程确实还在用它），但别记到默认账号上
      if (acct && !(acct.source === 'local' && hostLoginStale())) noteQuotaBuckets(acct.id, q.buckets, q.at);
      sendJson(res, 200, accountTag ? { ...q, account: accountTag } : q, { 'Cache-Control': 'no-store' });
      return;
    }
    if (acct) {
      const direct = await fetchAccountQuota(acct.id, { force });
      if (direct && !direct.error && direct.buckets?.length) {
        sendJson(res, 200, {
          buckets: direct.buckets,
          at: direct.at,
          error: null,
          ...(accountTag ? { account: accountTag } : {}),
        }, { 'Cache-Control': 'no-store' });
        return;
      }
    }
    sendJson(res, 200, accountTag ? { ...q, account: accountTag } : q, { 'Cache-Control': 'no-store' });
  });

  router.on('POST', '/api/agy/restart', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const no = refusalOf(ctx);
    if (no) { sendJson(res, 409, { ok: false, error: `${no.title}。${no.message}` }); return; }
    for (const live of getLiveGens(genKeyOf(ctx))) {
      try { live.abort.abort(); } catch {}
    }
    try {
      // 成员重启的是他自己的那个进程，碰不到主机上的常驻进程和别人的
      const status = isAgyTenant(ctx) ? await acpPrimary(ctx).restart({ remountIdle: true }) : await restartAgy({ remountIdle: true });
      refreshAgentStatus();
      sendJson(res, 200, { ok: true, status });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  router.on('POST', '/api/agy/logout', async (req, res) => {
    const ctx = hostAdminCtx(req, res); if (!ctx) return;
    try {
      await getAcpClient().logout();
      refreshAgentStatus();
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  // ── 分页设置读写 ────────────────────────────────────────────────────────────
  router.on('GET', '/api/agy/settings', (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    sendJson(res, 200, {
      settings: loadAgySettings(ctx.agyDir),
      defaults: DEFAULT_AGY_SETTINGS,
      hiddenCount: countHiddenSessions(ctx.agyDir),
      phonePluginOn: pluginOn('phone-files'),
    }, { 'Cache-Control': 'no-store' });
  });

  router.on(['POST', 'PUT'], '/api/agy/settings', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const prevSettings = loadAgySettings(ctx.agyDir);
    const patch = { ...body };
    try {
      if (typeof patch.defaultCwd === 'string' && patch.defaultCwd.trim()) {
        patch.defaultCwd = authorizeProjectPath(ctx, patch.defaultCwd.trim());
      }
      if (patch.defaultProjectId) {
        const proj = getProject(ctx.agyProjects, String(patch.defaultProjectId));
        if (!proj) {
          sendJson(res, 400, { error: '未找到默认工作空间' });
          return;
        }
        patch.defaultCwd = proj.path;
      } else if (patch.defaultProjectId === '') {
        patch.defaultCwd = patch.defaultCwd || '';
      }
      if (Array.isArray(patch.additionalDirectories)) {
        const authedDirs = [];
        for (const rawDir of patch.additionalDirectories.slice(0, 16)) {
          if (typeof rawDir !== 'string' || !rawDir.trim()) continue;
          authedDirs.push(authorizeProjectPath(ctx, rawDir.trim()));
        }
        patch.additionalDirectories = authedDirs;
      }
    } catch (err) {
      sendJson(res, err?.status || 400, { ok: false, error: err?.message || '工作目录授权校验失败' });
      return;
    }
    const settings = saveAgySettings(ctx.agyDir, patch);
    if (prevSettings.compactFrac !== settings.compactFrac && !isAgyTenant(ctx)) {
      discardSpares(ctx);
      for (const c of acpClientsOf(ctx)) c.noteCatalogChanged?.();
    }
    // agy 内部会跨会话池化复用 stdio MCP 子进程；Bridge 工具开关变更时请求在空闲点静默重启刷新工具列表，
    // 若当前有准备中或在跑的轮次则自动顺延至最后一轮收尾后再重启，绝不误杀在途对话。
    // 调试模式同理：它在系统提示里，而系统提示只在挂载会话时带给 agy，换过进程重新挂载才用得上新的。
    if (JSON.stringify(prevSettings.bridgeTools) !== JSON.stringify(settings.bridgeTools)
      || prevSettings.debugMode !== settings.debugMode) {
      for (const c of isAgyTenant(ctx) ? acpClientsOf(ctx) : [acpPrimary(ctx)]) c.requestIdleRestart({ remountIdle: false }).catch(() => {});
    }
    sendJson(res, 200, { ok: true, settings, phonePluginOn: pluginOn('phone-files') });
  });

  registerAgySettingsRoutes(router, { agyCtx: hostAdminCtx, parseJsonBody, sendJson });
  registerAgyPromptRoutes(router, { identify });
  registerAgyPoolRoutes(router, { agyCtx: hostAdminCtx, parseJsonBody, sendJson });
  registerAgyGuardRoutes(router, { parseJsonBody, sendJson });
  registerAgyInternalRoutes(router, { parseJsonBody, sendJson });
  registerAgySessionManageRoutes(router, { agyCtx, parseJsonBody, sendJson });
  registerAgySessionHistoryRoutes(router, { agyCtx, sendJson });
  registerAgySubagentRoutes(router, { agyCtx, parseJsonBody, sendJson });

  // ── 项目管理（cwd 分组）────────────────────────────────────────────────────
  router.on('GET', '/api/agy/projects', (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    sendJson(res, 200, { projects: listProjects(ctx.agyProjects), order: projectOrder(ctx.agyProjects) });
  });

  router.on('POST', '/api/agy/project/order', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    try {
      const order = setProjectOrder(ctx.agyProjects, ctx, body.paths);
      publishAgyProjects(ctx, { why: 'order' });
      sendJson(res, 200, { ok: true, order });
    } catch (err) {
      sendJson(res, err?.status || 400, { error: err?.message || '无法保存工作空间顺序' });
    }
  });

  router.on('POST', '/api/agy/project/create', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    try {
      const project = createProject(ctx.agyProjects, ctx, body);
      publishAgyProjects(ctx, { projectId: project.id, why: 'create' });
      sendJson(res, 200, { ok: true, project, projects: listProjects(ctx.agyProjects), order: projectOrder(ctx.agyProjects) });
    } catch (err) {
      sendJson(res, err?.status || 400, { error: err?.message || '无法创建项目' });
    }
  });

  router.on('POST', '/api/agy/project/pin', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    try {
      const pinned = body.pinned !== false;
      const project = pinProject(ctx.agyProjects, ctx, {
        id: body.id || body.projectId || '',
        path: body.path || '',
        pinned,
      });
      publishAgyProjects(ctx, { projectId: project?.id || String(body.id || ''), why: pinned ? 'pin' : 'unpin' });
      sendJson(res, 200, { ok: true, project, projects: listProjects(ctx.agyProjects), order: projectOrder(ctx.agyProjects) });
    } catch (err) {
      sendJson(res, err?.status || 400, { error: err?.message || '无法置顶工作空间' });
    }
  });

  // 只改侧栏显示名，不动磁盘目录
  router.on('POST', '/api/agy/project/rename', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    try {
      const project = renameProject(ctx.agyProjects, ctx, {
        id: body.id || body.projectId || '',
        path: body.path || '',
        name: typeof body.name === 'string' ? body.name : '',
      });
      publishAgyProjects(ctx, { projectId: project.id, why: 'rename' });
      sendJson(res, 200, { ok: true, project, projects: listProjects(ctx.agyProjects), order: projectOrder(ctx.agyProjects) });
    } catch (err) {
      sendJson(res, err?.status || 400, { error: err?.message || '无法重命名工作空间' });
    }
  });

  router.on('POST', '/api/agy/project/delete', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    try {
      const result = deleteProject(ctx.agyProjects, ctx, {
        id: body.id || body.projectId || '',
        path: body.path || '',
      });
      if (result.project) {
        const curSettings = loadAgySettings(ctx.agyDir);
        if (curSettings.defaultProjectId === result.project.id) {
          saveAgySettings(ctx.agyDir, { defaultProjectId: '', defaultCwd: '' });
        }
      }
      publishAgyProjects(ctx, { projectId: result.project?.id || String(body.id || ''), why: 'delete' });
      sendJson(res, 200, { ok: true, deleted: result.deleted, projects: listProjects(ctx.agyProjects), order: projectOrder(ctx.agyProjects) });
    } catch (err) {
      sendJson(res, err?.status || 400, { error: err?.message || '无法移除工作空间' });
    }
  });

  // ── 会话列表 / 详情恢复 / 重命名 / 隐藏与恢复 ───────────────────────────────
  router.on('GET', '/api/agy/sessions', async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const result = await listAgySessions(ctx, {
      cwd: url.searchParams.get('cwd') || '',
      projectId: url.searchParams.get('projectId') || '',
      query: url.searchParams.get('q') || '',
      includeHidden: url.searchParams.get('includeHidden') === '1',
      background: url.searchParams.get('background') === '1' ? 'only' : '',
      refresh: url.searchParams.get('refresh') === '1',
    });
    // 工作组标记（12-15，核心 collab/list-tags.mjs）：协作空间里在组里的会话带 collab，侧栏第一帧就排出工作组块
    sendJson(res, 200, Array.isArray(result?.sessions) ? { ...result, sessions: tagSessions(ctx, 'agy', result.sessions, (s) => s && s.sessionId) } : result);
  });

  const handleGetSession = async (req, res, url, explicitId = '') => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const id = String(explicitId || url.searchParams.get('id') || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    const limit = clampLimit(url.searchParams.get('limit'));
    try {
      const detail = await loadAgySessionDetail(ctx, id, {
        cwd: url.searchParams.get('cwd') || '',
        fp: requestFp(url.searchParams.get('fp') || '', limit),
      });
      // 对话（不属于任何项目 / 文件夹）：顶栏不显示那只临时目录的名字，显示「对话」
      if (detail && typeof detail === 'object' && isStandaloneSession(ctx, id, detail.cwd || '')) detail.standalone = true;
      // 瘦身只在出网这一层做：引用会话、协作工具这些内部调用要的是完整内容
      await sendBigJson(req, res, wireDetail(detail, { limit }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    } catch (err) {
      sendJson(res, err?.status || 500, { error: err?.message || '加载会话失败' });
    }
  };

  router.on('GET', '/api/agy/session', (req, res, url) => handleGetSession(req, res, url));
  router.prefix('GET', '/api/agy/session/', (req, res, url) => {
    const tail = decodeURIComponent(url.pathname.slice('/api/agy/session/'.length)).replace(/\/+$/, '');
    if (!tail || tail.includes('/')) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    return handleGetSession(req, res, url, tail);
  });

  router.on('POST', '/api/agy/session/delete', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const id = String(body.id || body.sessionId || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    await hideAgySession(ctx, id);
    sendJson(res, 200, { ok: true, hidden: true });
  });

  router.on('POST', '/api/agy/sessions/hide', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const rawIds = Array.isArray(body.ids) ? body.ids : [];
    const ids = [...new Set(rawIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 500);
    if (!ids.length) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    const hidden = hideSessions(ctx.agyDir, ids);
    for (const id of hidden) {
      stopSubagentMonitor(ctx.key, id);
      for (const owner of acpHolding(ctx, id)) {
        await owner.closeSession(id).catch(() => {});
        owner.forgetSession(id);
      }
    }
    if (hidden.length > 0) {
      publishAgySessions(ctx, { why: 'hide' });
    }
    sendJson(res, 200, { ok: true, hidden: hidden.length, ids: hidden });
  });

  router.on('POST', '/api/agy/session/restore', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const id = String(body.id || body.sessionId || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    restoreAgySession(ctx, id);
    sendJson(res, 200, { ok: true });
  });

  router.on('POST', '/api/agy/sessions/restore-all', (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const restored = restoreAllHiddenSessions(ctx.agyDir);
    publishAgySessions(ctx, { why: 'restore' });
    sendJson(res, 200, { ok: true, restored });
  });

  router.on('POST', '/api/agy/session/rename', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const id = String(body.id || body.sessionId || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    const meta = renameAgySession(ctx, id, body.title ?? '');
    sendJson(res, 200, { ok: true, title: meta?.customTitle || meta?.title || '' });
  });

  // ── 会话内实时切换模型 / 思考档位 / 模式 ────────────────────────────────────
  router.on('POST', '/api/agy/config', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const sessionId = String(body.sessionId || body.id || '').trim();
    if (!sessionId) { sendJson(res, 400, { error: '缺少 sessionId' }); return; }

    const set = body.configId ? { configId: body.configId, value: body.value }
      : body.modeId ? { modeId: body.modeId }
      : body.modelId ? { modelId: body.modelId } : null;
    if (!set) { sendJson(res, 400, { error: '请提供 configId、modeId 或 modelId' }); return; }
    try {
      const out = await applyAgyConfig(ctx, sessionId, set, { cwd: body.cwd || '' });
      sendJson(res, 200, { ok: true, sessionId, ...out });
    } catch (err) {
      sendJson(res, err?.status || 500, { ok: false, error: err?.message || '切换配置失败' });
    }
  });

  // ── 权限审批与表单提问回答 ──────────────────────────────────────────────────
  router.on('POST', '/api/agy/permission', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const requestId = String(body.requestId ?? body.id ?? '');
    if (!requestId) { sendJson(res, 400, { error: '缺少 requestId' }); return; }

    const outcome = body.outcome === 'cancelled' || body.cancel === true ? 'cancelled' : 'selected';
    const sessionId = String(body.sessionId || '');
    const optionId = body.optionId || (body.allow === true ? 'allow' : (body.allow === false ? 'deny' : ''));
    try {
      const r = answerAgyPermission(ctx, requestId, { optionId, outcome, sessionId, assistant: assistantCaller(req) });
      if (r.code === USER_ONLY_CODE) { refuseUserOnly(res, req); return; }
      sendJson(res, r.ok ? 200 : 409, r);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  router.on('POST', '/api/agy/question', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const requestId = String(body.requestId ?? body.id ?? '');
    if (!requestId) { sendJson(res, 400, { error: '缺少 requestId' }); return; }

    const action = body.action || (body.cancel === true ? 'cancel' : 'accept');
    const content = body.content && typeof body.content === 'object' ? body.content : {};
    try {
      // bridge 自己弹的确认卡（发短信、开自动合并之类，mcp/ask.mjs）先认，再挨个问 ACP 进程
      const r = answerAgyQuestion(ctx, requestId, { action, content, sessionId: String(body.sessionId || '') });
      sendJson(res, r.ok ? 200 : 409, r);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  // ── 在跑状态探测 / 断线重放挂载 / 停止当前轮 ────────────────────────────────
  router.on('GET', '/api/agy/active', (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const key = genKeyOf(ctx);
    const wantedSid = String(url.searchParams.get('session') || '').trim();
    const liveAll = getLiveGens(key);
    const gen = wantedSid ? findGenBySession(key, wantedSid) : getCurrentGen(key);
    const active = !!(gen && !gen.done);
    // 带着 session 来问 = 用户刚点开 / 切回这个会话：不在跑就趁他看历史时在后台把它挂上（premount.mjs）
    if (wantedSid && !active) scheduleAgyPremount(ctx, wantedSid);

    sendJson(res, 200, {
      active,
      sessionId: active ? (gen.sessionId || null) : null,
      cwd: active ? (gen.cwd || '') : '',
      projectId: active ? (gen.projectId || null) : null,
      userText: active ? (gen.userText || '') : '',
      startedAt: active ? (gen.startedAt || 0) : 0,
      backgroundWake: active ? Boolean(gen.backgroundWake) : false,
      pendingPermission: active ? (gen.pendingPermission || null) : null,
      pendingPermissions: active ? (Array.isArray(gen.pendingPermissions) ? gen.pendingPermissions : (gen.pendingPermission ? [gen.pendingPermission] : [])) : [],
      pendingQuestion: active ? (gen.pendingQuestion || null) : null,
      // 排着队的消息（这一轮收尾后依次发出，见 queue.mjs）
      queue: active && gen.sessionId ? listQueue(key, gen.sessionId) : [],
      // pending：这个会话眼下在等审批（permission）/ 等回答（question）/ 没在等（''）——侧栏的「在等你」点
      // 这一轮正等着的后台子代理（agy 自带生图等）：[{ id, typeName, kind, startedAt }]
      background: active && Array.isArray(gen.background) ? gen.background : [],
      activeSessions: liveAll.map((g) => runView(g)),
      // 这一轮说完了、后台还在跑的会话（侧栏的空心环；之后的变化走总线 agy.subagents 的 bgWaiting）
      bgSessions: listBackgroundWaitingSessions(ctx.key),
      // 这台服务端会为 agy 发会话消息通知（/api/active 的 notices，带 agent:'agy'）：桌面壳据此不再自己按快照猜「跑完了」
      notices: true,
    });
  });

  // ── 新建页打字：按眼下选的目标在后台预建一个会话备着，第一句发出时直接用（spare.mjs）────────────
  // 请求体与发消息同口径（agyStandalone / agyProjectId / cwd / additionalDirectories）。立即回，预建在后台跑。
  const newChatOf = (body) => ({
      ...(body.agyStandalone === true ? { agyStandalone: true } : {}),
      ...(typeof body.agyProjectId === 'string' && body.agyProjectId ? { agyProjectId: body.agyProjectId.slice(0, 200) } : {}),
      ...(typeof body.cwd === 'string' && body.cwd ? { cwd: body.cwd.slice(0, 1000) } : {}),
      ...(Array.isArray(body.additionalDirectories) ? { additionalDirectories: body.additionalDirectories.slice(0, 8).map((d) => String(d || '').slice(0, 1000)) } : {}),
      ...(typeof body.promptPreset === 'string' && body.promptPreset ? { promptPreset: body.promptPreset.slice(0, 60) } : {}),
  });
  router.on('POST', '/api/agy/prewarm', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    sendJson(res, 202, { ok: true, enabled: spareEnabled() });
    prewarmAgyNewChat(ctx, newChatOf(body)).catch(() => {});
  });

  // 新对话的预计上下文占用（发第一条消息之前的仪表弹层）与自动压缩点。目标几项同上，另带 model / thoughtLevel；带 sessionId 只回压缩点
  router.on('POST', '/api/agy/draft-context', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const text = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');
    try { sendJson(res, 200, body.sessionId ? compactView(ctx) : await agyDraftContext(ctx, newChatOf(body), { model: text(body.model), thoughtLevel: text(body.thoughtLevel) })); }
    catch (err) { sendJson(res, err?.status || 500, { error: err?.message || '读取预计占用失败' }); }
  });

  // ── 排队消息：撤回一条 / 立即发送一条（停下手头这一步，马上把它作为下一轮发出去）──────────
  router.on('POST', '/api/agy/queue/remove', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const sid = String(body.sessionId || '').trim();
    const id = String(body.id || '').trim();
    if (!sid || !id) { sendJson(res, 400, { error: '缺少 sessionId 或 id' }); return; }
    const key = genKeyOf(ctx);
    const item = removeQueued(key, sid, id);
    const items = listQueue(key, sid);
    const gen = findGenBySession(key, sid);
    if (item && gen && !gen.done) genEmit(gen, { type: 'queue', sessionId: sid, items });
    sendJson(res, item ? 200 : 404, item ? { ok: true, item: queueView(item), queue: items } : { ok: false, error: '该消息已发送或已撤回', queue: items });
  });

  router.on('POST', '/api/agy/queue/send-now', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const sid = String(body.sessionId || '').trim();
    const id = String(body.id || '').trim();
    if (!sid || !id) { sendJson(res, 400, { error: '缺少 sessionId 或 id' }); return; }
    const key = genKeyOf(ctx);
    const gen = findGenBySession(key, sid);
    if (!gen || gen.done) { sendJson(res, 409, { ok: false, error: '本轮已结束，排队的消息将自动发送' }); return; }
    if (!listQueue(key, sid).some((x) => x.id === id)) { sendJson(res, 404, { ok: false, error: '该消息已发送或已撤回' }); return; }
    // 收尾处按这个 id 取下一条（agents/agy.mjs settleQueue），其余的继续排着
    gen.sendQueuedId = id;
    try { gen.abort.abort(); } catch {}
    sendJson(res, 200, { ok: true });
  });

  router.on(['GET', 'POST'], '/api/agy/attach', (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const key = genKeyOf(ctx);
    const wantedSid = String(url.searchParams.get('session') || '').trim();
    const gen = wantedSid ? findGenBySession(key, wantedSid) : getCurrentGen(key);
    if (!gen) { res.writeHead(204); res.end(); return; }

    writeSseHeaders(res);
    genWrite(res, {
      type: 'attach',
      agent: 'agy',
      userText: gen.userText || '',
      sessionId: gen.sessionId || null,
      cwd: gen.cwd || '',
      projectId: gen.projectId || null,
      done: !!gen.done,
      backgroundWake: Boolean(gen.backgroundWake),
      elapsedMs: Math.max(0, Date.now() - (gen.startedAt || Date.now())),
      // turn：这一轮的标识（开跑时刻）；userAtts：这一轮用户附的图 / 文件（别的设备挂上来、排队消息开跑时气泡里要有）
      turn: gen.startedAt || 0,
      ...(Array.isArray(gen.userAtts) && gen.userAtts.length ? { userAtts: gen.userAtts } : {}),
      queue: !gen.done && gen.sessionId ? listQueue(key, gen.sessionId) : [],
    });
    for (const ev of gen.events) genWrite(res, ev);
    if (gen.done) { res.end(); return; }
    genSubscribe(gen, res);
  });

  router.on('POST', '/api/agy/stop', async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    let body = {};
    try {
      const raw = await readBody(req);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
      }
    } catch {}

    const key = genKeyOf(ctx);
    const targetSid = String(body.sessionId || body.id || url.searchParams.get('session') || '').trim();
    const gen = targetSid ? findGenBySession(key, targetSid) : getCurrentGen(key);

    if (gen && !gen.done) {
      try { gen.abort.abort(); } catch {}
    } else if (targetSid) {
      acpFor(ctx, targetSid).cancelSession(targetSid);
    }

    sendJson(res, 200, { ok: true, sessionId: gen?.sessionId || targetSid || null });
  });

  // ── 交付产物文件与网页预览流式读取（严格限制在 uploads / 会话 cwd / 项目目录 / additionalDirectories）──
  router.on('GET', '/api/agy/artifact', async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const id = String(url.searchParams.get('id') || '').trim();
    const requested = String(url.searchParams.get('path') || '').trim();
    if (!requested) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('missing path'); return; }

    try {
      const file = realpathSync(requested);
      const st = statSync(file);
      if (!st.isFile()) throw Object.assign(new Error('not found'), { status: 404 });

      // agy 的运行日志（设置页「查看日志」）：里面有所有人的提示词片段，只给主机管理员
      const logInfo = ctx.kind === 'admin' ? resolveAgyLogInfo(getAcpClient()) : null;
      const isAgyLogFile = ctx.kind === 'admin' && (
        (logInfo?.path && file === (() => { try { return realpathSync(logInfo.path); } catch { return ''; } })())
        || isPathInside(file, path.join(agyDataDir(), 'log'))
      ) && /\.log$/i.test(file);

      // 会话自己的产物目录（agy 自带生图的成品、用户发图时落盘的 .user_uploaded 原图）与 Swarm 成员登记的进度截图：
      // 只放行成品 / 上传原图 / 白名单帧，agy 的内部记录（.system_generated）一律拒绝
      let inArtifactDir = false;
      if (id) {
        const dataDir = acpFor(ctx, id).dataDir;
        try { inArtifactDir = isSessionArtifact(file, realpathSync(sessionBrainDir(dataDir, id))); } catch {}
        if (!inArtifactDir) {
          try { inArtifactDir = isSwarmFrameFile(dataDir, id, file); } catch {}
        }
      }

      const roots = [ctx.uploads].filter(Boolean);
      if (id) {
        const meta = getSessionMeta(ctx.agyDir, id);
        const verifiedCwd = meta?.cwd || await resolveVerifiedSessionCwd(ctx, id);
        if (!meta && !verifiedCwd && !inArtifactDir) {
          throw Object.assign(new Error('not found'), { status: 404 });
        }
        if (verifiedCwd) {
          try { roots.push(authorizeProjectPath(ctx, verifiedCwd)); } catch {}
        }
        if (meta?.projectId) {
          const proj = getProject(ctx.agyProjects, meta.projectId);
          if (proj?.path) roots.push(authorizeProjectPath(ctx, proj.path));
        }
        if (Array.isArray(meta?.additionalDirectories)) {
          for (const extraDir of meta.additionalDirectories) {
            try { roots.push(authorizeProjectPath(ctx, extraDir)); } catch {}
          }
        }
      }
      if (!isAgyLogFile && !inArtifactDir && !roots.some((root) => isPathInside(file, root))) {
        throw Object.assign(new Error('forbidden'), { status: 403 });
      }
      if (url.searchParams.get('site') === '1' && isHtmlFile(file)) {
        return respondHtmlSite(res, file, roots.filter((root) => isPathInside(file, root)));
      }

      // 附件卡的预览图（thumb=1 / grid）：图片缩一档、视频抽一帧，与工作空间文件列表同一套缓存（thumb-cache/）。
      // 出不了图一律 404，前端回落成类型图标卡；核心缩略图模块按需加载（平时不用就不进这条路由的依赖）。
      const thumbTier = url.searchParams.get('thumb');
      if (thumbTier === '1' || thumbTier === 'grid') {
        const { THUMB_TIERS, THUMB_EXT, THUMB_VIDEO_EXT, imageThumb } = await import('@bridge/core/routes/file-preview.mjs');
        const { LIST_THUMB_EXT } = await import('@bridge/core/routes/file-thumb.mjs');
        const ext = path.extname(file).slice(1).toLowerCase();
        const isVideo = THUMB_VIDEO_EXT.has(ext);
        let thumb = null;
        if (THUMB_EXT.has(ext) || isVideo || LIST_THUMB_EXT.has(ext)) {
          try { thumb = await imageThumb(file, st, isVideo, THUMB_TIERS[thumbTier]); } catch {}
        }
        if (res.destroyed) return;
        if (!thumb) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('no thumb'); return; }
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' });
        pipeline(createReadStream(thumb), res, () => {});
        return;
      }

      const dlName = url.searchParams.get('name') || path.basename(file);
      streamFile(req, res, file, {
        stat: st,
        name: dlName,
        safeMime: true,
        cacheControl: 'private, no-cache',   // 产物会被同名覆盖（重新渲染）：每次按 ETag 回源校验
        validators: true,
        downloadName: dlName,
        download: url.searchParams.get('dl') === '1',
      });
    } catch (err) {
      if (res.headersSent) { try { res.destroy(err); } catch {} return; }
      // 成员一律答「没有」：不然拿「不存在 / 无权」两种回答就能探出服务器上哪些文件存在
      const status = ctx.kind === 'admin' ? (err?.status || 404) : 404;
      res.writeHead(status, { 'Content-Type': 'text/plain' });
      res.end(status === 403 ? 'forbidden' : 'not found');
    }
  });
}
