// 共用记忆的接口（协作第 5 期 M1；设计《全agent协作-第5期落地方案》第 6.1 节）：
//   GET /api/collab/memory?ws=<任一家会话的工作目录>
//       在协作空间里、记忆目录已定：MemoryView { on:true, space, dir, source, exists, inGit, graph（files[rel].edit = 谁最后改的）, latest, audit, rev }；
//       否则 { on:false, reason: 'none' | 'pending' | 'conflict' | 'boundary', space? }（boundary：成员的记忆目录真实落点出了他的边界）（200，前端据此退回老的 /api/claude/memory）
//   GET /api/collab/memory/log?ws=&file=&limit=50&before=<seq>
//       { on:true, dir, entries（新的在前）, more } | { on:false, reason }
//   GET /api/collab/memory/audit?ws=[&fresh=1]
//       { on:true, ...体检结果（缓存 60 秒；fresh=1 现跑） } | { on:false, reason }
// 快照访客 403（分享身份 requireCtx 已 401）；ws 过 authorizeProjectPath（成员只能看自己空间里的，不给 = 这个身份的工作目录）；
// 台账、监听都在 ctx.dataDir 下，天然按账号隔离。实现在 src/collab/memory/（只经 index.mjs）。

import { requireCtx } from '../runtime/identity.mjs';
import { authorizeProjectPath } from '../project-paths.mjs';
import { memoryView, memoryLog, memoryAudit } from '../collab/memory/index.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const fail = (res, e) => json(res, e?.status || 500, { error: e?.message || String(e) });

function memCtx(identify, req, res) {
  const ctx = requireCtx(identify, req, res);
  if (!ctx) return null;
  if (ctx.snap || ctx.kind === 'snap') { json(res, 403, { error: '快照访客无法查看共用记忆' }); return null; }
  return ctx;
}
const paramsOf = (req, url) => (url || new URL(req.url, 'http://x')).searchParams;

export function registerCollabMemoryRoutes(router, { identify }) {
  router.on('GET', '/api/collab/memory', async (req, res, url) => {
    const ctx = memCtx(identify, req, res);
    if (!ctx) return;
    try {
      const ws = authorizeProjectPath(ctx, paramsOf(req, url).get('ws'));
      json(res, 200, await memoryView(ctx, ws));
    } catch (e) { fail(res, e); }
  });

  router.on('GET', '/api/collab/memory/log', async (req, res, url) => {
    const ctx = memCtx(identify, req, res);
    if (!ctx) return;
    try {
      const q = paramsOf(req, url);
      const ws = authorizeProjectPath(ctx, q.get('ws'));
      const limit = Math.max(1, Math.min(500, Math.floor(Number(q.get('limit')) || 50)));
      const before = Math.max(0, Math.floor(Number(q.get('before')) || 0));
      json(res, 200, await memoryLog(ctx, ws, { file: String(q.get('file') || '').slice(0, 300), limit, before }));
    } catch (e) { fail(res, e); }
  });

  router.on('GET', '/api/collab/memory/audit', async (req, res, url) => {
    const ctx = memCtx(identify, req, res);
    if (!ctx) return;
    try {
      const q = paramsOf(req, url);
      const ws = authorizeProjectPath(ctx, q.get('ws'));
      const fresh = q.get('fresh') === '1' || q.get('fresh') === 'true';
      json(res, 200, await memoryAudit(ctx, ws, { fresh }));
    } catch (e) { fail(res, e); }
  });
}
