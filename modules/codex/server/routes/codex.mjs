// Codex CLI sidecar endpoints — conversation list / get / delete, scoped to the
// caller's own codex-history dir. The runChat path lives in agents/codex.mjs.

import { readBody } from '@bridge/core/runtime/body.mjs';
import * as codexHist from '../codex-history.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as pool from '../pool/index.mjs';
import { readLimits } from '../pool/limits.mjs';
import { codexCtxOf, readJsonBody, replyJson } from './common.mjs';
import { preloadThread } from '../threads/ops.mjs';
import { prewarmNewThread } from '../agents/codex/spare.mjs';
import { projectOf as chatProjectOf } from '../agents/codex/chat-entry.mjs';
import { ownsThread, threadAccount, forgetThread } from '../ownership.mjs';
import { forgetOwner } from '../agents/codex/adopt.mjs';
import { generatedDir } from '../agents/codex/artifacts.mjs';
import { quoteCodexThread } from '../session-quote.mjs';
import { writeSseHeaders } from '@bridge/core/runtime/sse.mjs';
import { getCurrentGen, getLiveGens, findGenBySession, genWrite, genSubscribe } from '@bridge/core/runtime/gen.mjs';
import { realpathSync, statSync } from 'node:fs';
import { isPathInside, streamFile } from '@bridge/core/runtime/http-file.mjs';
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
    return pool.serverForThread(ctx, { accountId: threadAccount(id) })?.home || null;
  };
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
  const sessionParam = (req) => {
    try { return new URL(req.url, 'http://x').searchParams.get('session') || ''; } catch { return ''; }
  };

  // 额度：?account=<id> 看那个号（成员只能看共享号）；不给看当前号（成员看第一个共享号）。字段同号池快照里的 limits。
  router.on('GET', '/api/codex/usage', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const want = String(url.searchParams.get('account') || '');
    const snap = await pool.poolSnapshot(ctx);
    const ids = snap.accounts.map((a) => a.id);
    const id = want && ids.includes(want) ? want : (ctx.kind === 'admin' ? snap.activeId : ids[0]);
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
      done: !!gen.done, elapsedMs: Math.max(0, Date.now() - (gen.startedAt || Date.now())),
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
      if (!ownsThread(ctx, sessionId)) return replyJson(res, 404, { error: '没有这个会话' });
      job = preloadThread(ctx, { session: sessionId });
    } else {
      const p = chatProjectOf(ctx, null, body.projectId);
      if (p.error) return replyJson(res, p.status || 400, { error: p.error });
      job = prewarmNewThread(ctx, {
        cwd: p.project.path,
        model: typeof body.codexModel === 'string' && body.codexModel.length <= 300 ? body.codexModel : null,
        approval: pick(body.codexApproval, 20), sandbox: pick(body.codexSandbox, 30),
        account: ctx.kind === 'admin' ? pick(body.codexAccount) : null,
      });
    }
    job.catch((e) => console.log('[codex] 预热没做成：', e?.message || e));
    replyJson(res, 202, { ok: true });
  });

  router.on('POST', '/api/codex/stop', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    // 带 sessionId 只停那个会话；不带停最新一轮（老调用点）
    let sid = sessionParam(req);
    if (!sid) { try { sid = String(JSON.parse(await readBody(req) || '{}').sessionId || ''); } catch {} }
    const gen = genFor(ctx, sid);
    if (gen && !gen.done) { try { gen.abort.abort(); } catch {} }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  router.on('GET', '/api/codex/sessions', (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    migrateLegacySessions(ctx);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sessions: codexHist.listConversations(ctx.codexHist) }));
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
    const data = codexHist.loadConversation(sid, ctx.codexHist, { home: homeOfSession(ctx, sid) });
    if (!data) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });

  router.on('GET', '/api/codex/artifact', (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const id = String(url.searchParams.get('id') || '');
    const requested = String(url.searchParams.get('path') || '');
    if (!requested) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('missing path'); return; }
    try {
      const file = realpathSync(requested);
      const roots = [ctx.uploads];
      if (id) {
        const conversation = codexHist.loadConversation(id, ctx.codexHist);
        if (!conversation) throw Object.assign(new Error('not found'), { status: 404 });
        const dir = generatedDir(homeOfSession(ctx, id), id);
        if (dir) roots.push(dir);
        if (conversation.projectId) {
          const project = codexProjects.getProject(ctx.codexProjects, conversation.projectId);
          if (project) roots.push(codexProjects.authorizeProjectPath(ctx, project.path));
        }
      }
      if (!roots.some((root) => isPathInside(file, root))) throw Object.assign(new Error('forbidden'), { status: 403 });
      if (url.searchParams.get('site') === '1' && isHtmlFile(file)) return respondHtmlSite(res, file, roots.filter((root) => isPathInside(file, root)));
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
    if (!ownsThread(ctx, id)) { send(404, { ok: false, error: '找不到这条线程' }); return; }
    try { send(200, await quoteCodexThread(ctx, { id, title: body.title || '' })); }
    catch (e) { send(e?.status || 500, { ok: false, error: e?.message || '引用失败' }); }
  });

  router.on('POST', '/api/codex/session/delete', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    const id = String(body.id || '');
    // 先核归属：以前只删 sidecar（不存在也回成功）再按本机账号删线程，成员按 id 就能删掉别人（含桌面版）的线程
    if (!ownsThread(ctx, id)) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: '没有这个会话' })); return; }
    // 在跑的会话先停再删：不然台账先清了、那一轮跑完又把 sidecar 写回来，留下一个删不掉也读不了的条目
    const running = findGenBySession(`codex:${ctx.key}`, id);
    if (running && !running.done) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: '这个会话还在跑，先停下再删' })); return; }
    const route = pool.serverForThread(ctx, { accountId: threadAccount(id) });
    const ok = codexHist.removeConversation(id, ctx.codexHist);
    let codexDeleted = false;
    if (ok) {
      forgetThread(id);
      forgetOwner(id);
      try { if (route?.server) codexDeleted = await route.server.deleteThread(id); } catch {}
    }
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok, codexDeleted }));
  });
}
