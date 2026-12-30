// Antigravity 会话管理路由：收藏 / 取消收藏、取消后台、彻底删除、全文搜索。
// 隐藏（/api/agy/session/delete，可恢复）仍在 routes/agy.mjs；这里的「彻底删除」走 /api/agy/session/purge，不可恢复。

import { setSessionFavorite } from '../sessions.mjs';
import { purgeAgySession } from '../session-actions.mjs';
import { quoteAgySession } from '../session-quote.mjs';
import { searchAgySessions } from '../transcript-search.mjs';
import { publishAgySessions } from '../presence.mjs';
import { leaveBackground, setAgyBackground } from '../background-session.mjs';
import { assistantCaller } from '@bridge/core/runtime/user-only.mjs';

export function registerAgySessionManageRoutes(router, { agyCtx, parseJsonBody, sendJson }) {
  router.on('POST', '/api/agy/session/favorite', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const id = String(body.id || body.sessionId || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    const favorite = body.favorite !== false;
    const meta = setSessionFavorite(ctx.agyDir, id, favorite);
    if (!meta) { sendJson(res, 404, { error: '该对话已删除' }); return; }
    // 收藏区只收普通会话：本人收藏一条带后台标记的（关闭了后台会话时它就在列表里），转为普通会话，不然重新打开后它会从收藏区消失
    if (favorite) leaveBackground(ctx, id, !assistantCaller(req));
    publishAgySessions(ctx, { sessionId: id, why: 'favorite' });
    sendJson(res, 200, { ok: true, favorite: !!meta.favorite });
  });

  router.on('POST', '/api/agy/session/background', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const id = String(body.id || body.sessionId || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    if (typeof body.background !== 'boolean') { sendJson(res, 400, { error: '缺少 background' }); return; }
    const background = setAgyBackground(ctx, id, body.background);
    if (background === null) { sendJson(res, 404, { error: '没有这个对话' }); return; }
    sendJson(res, 200, { ok: true, background });
  });

  router.on('POST', '/api/agy/session/purge', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    const id = String(body.id || body.sessionId || '').trim();
    try {
      const r = await purgeAgySession(ctx, id);
      sendJson(res, 200, { ok: true, deleted: true, stopped: r.stopped, pendingFiles: r.pending.length });
    } catch (err) {
      sendJson(res, err?.status || 500, { ok: false, error: err?.message || '删除失败' });
    }
  });

  router.on('POST', '/api/agy/session/quote', async (req, res) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const body = await parseJsonBody(req, res); if (!body) return;
    try {
      const r = await quoteAgySession(ctx, {
        id: body.id || body.sessionId || '',
        title: body.title || '',
        cwd: body.cwd || '',
      });
      sendJson(res, 200, r);
    } catch (err) {
      sendJson(res, err?.status || 500, { ok: false, error: err?.message || '引用对话失败' });
    }
  });

  router.on('GET', '/api/agy/search', async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const q = String(url.searchParams.get('q') || '').slice(0, 200);
    const limit = Number(url.searchParams.get('limit')) || 20;
    try {
      const r = await searchAgySessions(ctx, q, {
        limit,
        includeHidden: url.searchParams.get('includeHidden') === '1',
      });
      sendJson(res, 200, r, { 'Cache-Control': 'no-store' });
    } catch (err) {
      sendJson(res, 500, { error: err?.message || '搜索失败' });
    }
  });
}
