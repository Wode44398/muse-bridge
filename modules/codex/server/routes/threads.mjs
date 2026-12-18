// 会话操作接口（方案第六节）。全部按调用者自己的 sidecar 校验归属，路由到会话所属号的进程。

import * as ops from '../threads/ops.mjs';
import { codexCtxOf, readJsonBody, replyJson, replyError } from './common.mjs';
import { INTERNAL_IDENTITY } from '@bridge/core/runtime/identity.mjs';

// POST /api/codex/thread/<名> → ops 里的函数；body 原样当参数（各函数自己挑字段、夹长度）。
// 第三个参数 { human }：不是 bridge 的 agent 操作经内部请求代发的（插话、排队据此区分「用户本人」与 agent，见 ops.steer / queueAdd）
const POST_OPS = {
  fork: ops.fork,
  revert: ops.revert,
  compact: ops.compact,
  steer: ops.steer,
  rename: ops.rename,
  archive: (ctx, b) => ops.archive(ctx, { ...b, archived: true }),
  unarchive: (ctx, b) => ops.archive(ctx, { ...b, archived: false }),
  review: ops.review,
  shell: ops.shell,
  migrate: ops.migrate,
  'queue/add': ops.queueAdd,
  'queue/update': ops.queueUpdate,
  'queue/deliver': ops.deliverQueued,
  'queue/delete': ops.queueDelete,
  'queue/reorder': ops.queueReorder,
  goal: ops.goalSet,
  'goal/clear': ops.goalClear,
};

export function registerCodexThreadRoutes(router, { identify }) {
  const codexCtx = codexCtxOf(identify);

  router.on('GET', '/api/codex/thread/turns', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const q = url.searchParams;
    try { replyJson(res, 200, await ops.listTurns(ctx, { session: q.get('session'), cursor: q.get('cursor'), limit: q.get('limit'), sort: q.get('sort') })); }
    catch (e) { replyError(res, e, 502); }
  });

  router.on('GET', '/api/codex/thread/items', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const q = url.searchParams;
    try { replyJson(res, 200, await ops.listItems(ctx, { session: q.get('session'), turnId: q.get('turnId'), cursor: q.get('cursor'), limit: q.get('limit') })); }
    catch (e) { replyError(res, e, 502); }
  });

  router.on('GET', '/api/codex/thread/queue', async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    try { replyJson(res, 200, await ops.queueList(ctx, { session: url.searchParams.get('session') })); }
    catch (e) { replyError(res, e, 502); }
  });

  for (const [name, fn] of Object.entries(POST_OPS)) {
    router.on('POST', `/api/codex/thread/${name}`, async (req, res) => {
      const ctx = codexCtx(req, res); if (!ctx) return;
      const body = await readJsonBody(req, res); if (!body) return;
      try { replyJson(res, 200, await fn(ctx, body, { human: !req[INTERNAL_IDENTITY] })); }
      catch (e) { replyError(res, e, 502); }
    });
  }
}
