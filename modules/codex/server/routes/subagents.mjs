// /api/codex/subagents*：Codex 派生的子智能体，只读（实现与归属核对在 subagents/index.mjs）。

import { codexCtxOf, replyError, replyJson } from './common.mjs';
import * as subagents from '../subagents/index.mjs';

export function registerCodexSubagentRoutes(router, { identify }) {
  const codexCtx = codexCtxOf(identify);
  const params = (url) => ({ session: url.searchParams.get('session'), agent: url.searchParams.get('agent'), cursor: url.searchParams.get('cursor') });

  router.on('GET', '/api/codex/subagents', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    try { replyJson(res, 200, await subagents.listAgents(ctx, params(url))); }
    catch (e) { replyError(res, e, 502); }
  });

  router.on('GET', '/api/codex/subagents/turns', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    try { replyJson(res, 200, await subagents.agentTurns(ctx, params(url))); }
    catch (e) { replyError(res, e, 502); }
  });

  router.on('GET', '/api/codex/subagents/stream', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    try { await subagents.streamAgent(ctx, params(url), res); }
    catch (e) { if (res.headersSent) res.end(); else replyError(res, e, 502); }
  });
}
