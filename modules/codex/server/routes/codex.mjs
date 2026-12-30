// Codex CLI sidecar endpoints — conversation list / get / delete, scoped to the
// caller's own codex-history dir. The runChat path lives in agents/codex.mjs.

import { registerJournal } from './journal.mjs';
import { registerPrediction } from './prediction.mjs';
import { readBody } from '@bridge/core/runtime/body.mjs';
import { tagSessions } from '@bridge/core/collab/list-tags.mjs';
import * as codexHist from '../codex-history.mjs';
import { chatWorkspace, PROJECTLESS } from '../projectless.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as pool from '../pool/index.mjs';
import { readLimits } from '../pool/limits.mjs';
import { codexCtxOf, readJsonBody, replyJson } from './common.mjs';
import { preloadThread } from '../threads/ops.mjs';
import { prewarmNewThread } from '../agents/codex/spare.mjs';
import { stopEntering } from '../agents/codex/switch.mjs';
import { codexDraftContext, compactView } from '../draft-context.mjs';
import { projectOf as chatProjectOf } from '../agents/codex/chat-entry.mjs';
import { ownsThread, threadAccount } from '../ownership.mjs';
import { movedHome } from '../pool/homes.mjs';
import { parseOwnerKey } from '@bridge/core/runtime/principal.mjs';
import { deleteCodexThread } from '../threads/delete.mjs';
import { drawnHomes } from '../member/records.mjs';
import { generatedDir } from '../agents/codex/artifacts.mjs';
import { quoteCodexThread } from '../session-quote.mjs';
import { writeSseHeaders } from '@bridge/core/runtime/sse.mjs';
import { getCurrentGen, getLiveGens, findGenBySession, genWrite, genSubscribe } from '@bridge/core/runtime/gen.mjs';
import { realpathSync, statSync } from 'node:fs';
import { isPathInside, streamFile } from '@bridge/core/runtime/http-file.mjs';
import { deliverAnywhere, deliverNav, resolveDeliverPath } from '@bridge/core/runtime/deliverables.mjs';
import { isHtmlFile, respondHtmlSite } from '@bridge/core/runtime/html-site.mjs';
import os from 'node:os';
import path from 'node:path';

function streamArtifact(req, res, file, downloadName, download) {
  const st = statSync(file);
  if (!st.isFile()) throw Object.assign(new Error('not found'), { status: 404 });
  streamFile(req, res, file, {
    stat: st,
    name: downloadName || file,
    safeMime: true,
    cacheControl: 'private, no-cache',   // 产物会被同名覆盖（重新渲染）：每次按 ETag 回源校验
    validators: true,
    downloadName: downloadName || path.basename(file),
    download,
  });
}

export function registerCodexHistoryRoutes(router, { authOk, identify }) {
  const codexCtx = codexCtxOf(identify);
  // 会话所属号的 CODEX_HOME（生图目录在那里）。不是自己的会话（台账为准）或号够不着就没有——
  // 别退回本机账号：那会把管理员线程的生图目录放进成员的取文件白名单
  const homeOfSession = (ctx, id) => {
    if (!ownsThread(ctx, id)) return null;
    return pool.serverForThread(ctx, { accountId: threadAccount(id) })?.home || movedOf(ctx, id) || null;
  };
  // 迁来的成员：旧会话的图片留在本人那份迁移目录里，会话换到他自己的号以后也还在那儿。目录名按请求的人算，不看侧车和台账里写了什么
  const movedOf = (ctx, id) => {
    const who = parseOwnerKey(ctx?.key);
    return who?.kind === 'user' && ownsThread(ctx, id) ? movedHome(who.id) : '';
  };
  // 进沙箱的成员换过号的，图片留在当时那个号的目录里
  const drawnIn = (ctx, id) => { const all = [...new Set([homeOfSession(ctx, id), movedOf(ctx, id), ...(ownsThread(ctx, id) ? drawnHomes(ctx, id) : [])].filter(Boolean))]; return all.length ? all : null; };
  registerJournal(router, codexCtx, homeOfSession);
  const migrateLegacySessions = (ctx) => {
    const hasLoose = codexHist.listConversations(ctx.codexHist).some((session) => !session.projectId);
    if (!hasLoose) return;
    const workspaceProject = codexProjects.createProject(ctx.codexProjects, ctx, { path: ctx.cwd });
    codexHist.assignUnassignedProject(ctx.codexHist, workspaceProject);
  };

  const genKey = (ctx) => `codex:${ctx.key}`;
  const liveGen = (ctx) => getCurrentGen(genKey(ctx));
  // 指定会话：那个会话最新的一轮（在跑优先，否则刚结束的那轮）；不指定：最新的一轮（老调用点）
  const genFor = (ctx, sessionId) => (sessionId ? findGenBySession(genKey(ctx), sessionId) : liveGen(ctx));
  registerPrediction(router, codexCtx, genFor);
  const sessionParam = (req) => {
    try { return new URL(req.url, 'http://x').searchParams.get('session') || ''; } catch { return ''; }
  };

  // 额度：?account=<id> 看那个号（成员只能看共享号）；不给看当前号（成员看第一个共享号，进沙箱的看下一条消息会用的那个）。字段同号池快照里的 limits。
  router.on('GET', '/api/codex/usage', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const want = String(url.searchParams.get('account') || '');
    const snap = await pool.poolSnapshot(ctx);
    const ids = snap.accounts.map((a) => a.id);
    const id = want && ids.includes(want) ? want : ctx.kind === 'admin' || snap.boxed ? snap.activeId : ids[0];   // 进沙箱的成员：空着就是服务器的和自己的此刻都用不了
    const usage = id ? await readLimits(id, { force: ctx.kind === 'admin' && url.searchParams.get('force') === '1' }) : { available: false, buckets: [], updatedAt: null, reason: 'no-account' };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ...usage, accountId: id || null }));
  });

  router.on('GET', '/api/codex/active', (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const gen = liveGen(ctx);
    const active = !!(gen && !gen.done);
    const runs = getLiveGens(genKey(ctx)).map((g) => ({
      sessionId: g.sessionId || null, projectId: g.projectId || null, accountId: g.accountId || null,
      userText: g.userText || '', startedAt: g.startedAt || 0, turnId: g.turnId || null,
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      active,
      sessionId: active ? (gen.sessionId || null) : null,
      projectId: active ? (gen.projectId || null) : null,
      userText: active ? (gen.userText || '') : '',
      startedAt: active ? (gen.startedAt || 0) : 0,
      runs,
    }));
  });

  router.on(['GET', 'POST'], '/api/codex/attach', (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const gen = genFor(ctx, sessionParam(req));
    if (!gen) { res.writeHead(204); res.end(); return; }
    writeSseHeaders(res);
    genWrite(res, {
      type: 'attach', agent: 'codex', userText: gen.userText || '',
      sessionId: gen.sessionId || null, projectId: gen.projectId || null,
      done: !!gen.done, startedAt: gen.startedAt || 0, elapsedMs: Math.max(0, Date.now() - (gen.startedAt || Date.now())),
    });
    for (const event of gen.events) genWrite(res, event);
    if (gen.done) { res.end(); return; }
    genSubscribe(gen, res);
  });

  // 预热（前端打开新对话页、点开老会话、输入框获得焦点时打）：带 sessionId = 把老会话载进进程；不带 = 给这个项目备一条新线程。
  // 立刻回，活在后台做；失败只记日志——预热不成，发消息时照常现建现载。
  router.on('POST', '/api/codex/prewarm', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 120) : '';
    const pick = (v, max = 80) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    let job;
    if (sessionId) {
      if (!ownsThread(ctx, sessionId)) return replyJson(res, 404, { error: '会话不存在' });
      job = preloadThread(ctx, { session: sessionId });
    } else {
      const p = chatProjectOf(ctx, null, body.projectId);
      if (p.error) return replyJson(res, p.status || 400, { error: p.error });
      job = prewarmNewThread(ctx, {
        cwd: p.project.path,
        model: typeof body.codexModel === 'string' && body.codexModel.length <= 300 ? body.codexModel : null,
        approval: pick(body.codexApproval, 20), sandbox: pick(body.codexSandbox, 30),
        account: ctx.kind === 'admin' ? pick(body.codexAccount) : null,
        promptPreset: pick(body.codexPromptPreset, 48),
      });
    }
    job.catch((e) => console.log('[codex] 预热没做成：', e?.message || e));
    replyJson(res, 202, { ok: true });
  });

  // 新对话的预计上下文占用（发第一条消息之前的用量卡）与自动压缩点。请求体同预热；不进项目的对话 projectId 不给
  router.on('POST', '/api/codex/draft-context', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const text = (v, max) => (typeof v === 'string' && v && v.length <= max ? v : null);
    if (body.sessionId) return replyJson(res, 200, compactView(ctx));
    let cwd = null;
    if (body.projectId && body.projectId !== PROJECTLESS) {
      const p = chatProjectOf(ctx, null, body.projectId);
      if (p.error) return replyJson(res, p.status || 400, { error: p.error });
      cwd = p.project.path;
    }
    try { replyJson(res, 200, await codexDraftContext(ctx, { cwd, model: text(body.codexModel, 300), promptPreset: text(body.codexPromptPreset, 48), account: ctx.kind === 'admin' ? text(body.codexAccount, 80) : null, peek: body.peek === true })); }
    catch (e) { replyJson(res, e?.status || 500, { error: String(e?.message || e) }); }
  });

  router.on('POST', '/api/codex/stop', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    // 带 sessionId 只停那个会话；不带停最新一轮（老调用点）
    let sid = sessionParam(req);
    if (!sid) { try { sid = String(JSON.parse(await readBody(req) || '{}').sessionId || ''); } catch {} }
    const gen = genFor(ctx, sid);
    if (gen && !gen.done) { try { gen.abort.abort(); } catch {} }
    else if (sid && ownsThread(ctx, sid)) stopEntering(sid);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  router.on('GET', '/api/codex/sessions', (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    migrateLegacySessions(ctx);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // 工作组标记（12-15，核心 collab/list-tags.mjs）：协作空间里在组里的线程带 collab，侧栏第一帧就排出工作组块
    res.end(JSON.stringify({ sessions: tagSessions(ctx, 'codex', codexHist.listConversations(ctx.codexHist, { inbox: true })) }));
  });

  router.on('GET', '/api/codex/projects', (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    migrateLegacySessions(ctx);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ projects: codexProjects.listProjectsWithBranch(ctx.codexProjects), host: os.hostname() }));
  });

  router.on('POST', '/api/codex/project/create', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    try {
      const project = codexProjects.createProject(ctx.codexProjects, ctx, body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, project }));
    } catch (e) {
      res.writeHead(e?.status || 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e?.message || '无法创建项目' }));
    }
  });

  // 侧栏项目菜单与拖放排序（都只动项目表，不碰文件夹和线程记录）。成功都带回最新的项目表，前端直接换上。
  const projReply = (res, ctx, extra = {}) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...extra, projects: codexProjects.listProjectsWithBranch(ctx.codexProjects) }));
  };
  const projFail = (res, e, fallback) => {
    res.writeHead(e?.status || 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e?.message || fallback }));
  };
  // 重命名：{ id, name }——只改显示名；name 留空 = 恢复成文件夹名
  router.on('POST', '/api/codex/project/rename', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    try { projReply(res, ctx, { project: codexProjects.renameProject(ctx.codexProjects, body?.id, body?.name) }); }
    catch (e) { projFail(res, e, '无法重命名项目'); }
  });
  // 移除：{ id }——从项目表里拿掉；它名下的线程留着，侧栏里按原来的项目名归成一组
  router.on('POST', '/api/codex/project/delete', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    try { projReply(res, ctx, { deleted: !!codexProjects.deleteProject(ctx.codexProjects, body?.id) }); }
    catch (e) { projFail(res, e, '无法移除项目'); }
  });
  // 排序：{ ids: [项目 id…] } 整表覆盖（只存显示顺序）
  router.on('POST', '/api/codex/project/order', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    try { projReply(res, ctx, { order: codexProjects.setProjectOrder(ctx.codexProjects, body?.ids) }); }
    catch (e) { projFail(res, e, '无法保存项目顺序'); }
  });

  router.on('GET', '/api/codex/session', (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    migrateLegacySessions(ctx);
    const sid = url.searchParams.get('id') || '';
    const data = codexHist.loadConversation(sid, ctx.codexHist, { home: drawnIn(ctx, sid) });
    if (!data) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });

  router.on('GET', '/api/codex/artifact', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const id = String(url.searchParams.get('id') || '');
    const requested = String(url.searchParams.get('path') || '');
    if (!requested) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('missing path'); return; }
    try {
      const roots = [ctx.uploads].filter(Boolean);
      let projectRoot = '';
      if (id) {
        const conversation = codexHist.loadConversation(id, ctx.codexHist);
        if (!conversation) throw Object.assign(new Error('not found'), { status: 404 });
        for (const home of drawnIn(ctx, id) || []) roots.push(generatedDir(home, id));
        if (conversation.projectId) {
          const project = conversation.projectId === PROJECTLESS ? chatWorkspace(ctx, conversation)
            : codexProjects.getProject(ctx.codexProjects, conversation.projectId);
          if (project) {
            projectRoot = codexProjects.authorizeProjectPath(ctx, project.path);
            roots.push(projectRoot);
          }
        }
      }
      // 网络共享路径光是查一下存在就会去连那台主机、带出本机登录凭据：没有整机权限的，不在自己根目录里就先拒掉，别碰文件系统
      if (/^[\\/]{2}/.test(requested) && !deliverAnywhere(ctx) && !roots.some((root) => isPathInside(requested, root, { resolveLinks: false }))) throw Object.assign(new Error('forbidden'), { status: 403 });
      // 回答正文里的 Markdown 链接常写相对路径：按项目根 → 交付根解析，不靠服务进程 cwd 碰运气
      const file = path.isAbsolute(requested)
        ? realpathSync(requested)
        : (projectRoot || roots.length ? resolveDeliverPath(requested, projectRoot || roots[0], roots) : null);
      if (!file) throw Object.assign(new Error('not found'), { status: 404 });
      // Codex 常把核对用的截图放在系统临时目录，看图记录里就是那里的绝对路径。管理员本来就有整机权限，与 Claude 分页同样放行；
      // 要带自己线程的编号，且只认绝对路径，相对路径照旧不许翻出根目录。
      const anywhere = !!id && path.isAbsolute(requested) && deliverAnywhere(ctx);
      if (!anywhere && !roots.some((root) => isPathInside(file, root))) throw Object.assign(new Error('forbidden'), { status: 403 });
      // 点开对话里的文件：先问它落在工作区文件卡的哪里（与 Claude 分页同一套 deliverNav）。项目里的以项目为根，
      // 工作空间里的以工作空间为根，再外面的以所在文件夹为根。文件接口不让这个身份看的根不给，前端就改用查看器打开
      if (url.searchParams.get('locate') === '1') {
        const folder = statSync(file).isDirectory();
        const ws = projectRoot && isPathInside(file, projectRoot) ? projectRoot : ctx.cwd;
        let nav = deliverNav(folder ? file : path.dirname(file), { ws, shell: !!ctx.shell });
        try { if (nav) codexProjects.authorizeProjectPath(ctx, nav.ws); } catch { nav = null; }
        const name = path.basename(file);
        return replyJson(res, 200, { path: file, name, kind: folder ? 'folder' : 'file', nav: nav && !folder ? { ...nav, open: name } : nav });
      }
      // 缩略图沿用原件的路径授权。同名视频可能重新渲染，浏览器也要重新验证。
      if (url.searchParams.has('thumb') && url.searchParams.get('dl') !== '1') {
        const { imageThumb, THUMB_EXT, THUMB_VIDEO_EXT, THUMB_TIERS } = await import('@bridge/core/routes/file-preview.mjs');
        const tier = url.searchParams.get('thumb');
        const stat = statSync(file);
        const ext = path.extname(file).slice(1).toLowerCase();
        const isVideo = THUMB_VIDEO_EXT.has(ext);
        if (!stat.isFile() || !(isVideo ? ['1', 'grid'] : ['grid', 'preview']).includes(tier)) throw new Error('no thumbnail');
        const poster = isVideo || THUMB_EXT.has(ext) ? await imageThumb(file, stat, isVideo, THUMB_TIERS[tier]) : null;
        if (res.destroyed) return;
        if (poster) return streamFile(req, res, poster, { contentType: 'image/webp', cacheControl: 'private, no-cache', validators: true });
        // 抽帧失败不能把整个视频发给 img；图片（含 gif）做不出缩略档就照常回原图。
        if (isVideo) throw new Error('no thumbnail');
      }
      if (url.searchParams.get('site') === '1' && isHtmlFile(file)) {
        // 根外的网页只挂它所在的目录：不给上界的话，页面里写几层 ../ 就能把挂载根抬到整个盘
        const bounds = roots.filter((root) => isPathInside(file, root));
        return respondHtmlSite(res, file, bounds.length ? bounds : [path.dirname(file)]);
      }
      streamArtifact(req, res, file, url.searchParams.get('name') || path.basename(file), url.searchParams.get('dl') === '1');
    } catch (error) {
      if (res.headersSent) { try { res.destroy(error); } catch {} return; }
      res.writeHead(error?.status || 404, { 'Content-Type': 'text/plain' });
      res.end(error?.status === 403 ? 'forbidden' : 'not found');
    }
  });

  // 引用线程：侧栏把一条线程拖进输入栏 / 另一条线程。整理成 Markdown 落进本人 uploads，回 { path, name, count }
  router.on('POST', '/api/codex/session/quote', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    const id = String(body.id || '');
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!ownsThread(ctx, id)) { send(404, { ok: false, error: '线程不存在' }); return; }
    try { send(200, await quoteCodexThread(ctx, { id, title: body.title || '' })); }
    catch (e) { send(e?.status || 500, { ok: false, error: e?.message || '引用失败' }); }
  });

  router.on('POST', '/api/codex/session/delete', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    // 归属、在跑、删侧车与线程记录都在 threads/delete.mjs（协作驱动的 delete 操作共用）
    const r = await deleteCodexThread(ctx, String(body.id || ''));
    res.writeHead(r.ok ? 200 : r.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.ok ? { ok: true, codexDeleted: r.codexDeleted } : { ok: false, error: r.error }));
  });
}
