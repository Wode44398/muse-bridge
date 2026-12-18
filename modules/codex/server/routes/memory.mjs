import { adminCtxOf, readJsonBody, replyJson, replyError } from './common.mjs';
import { editChatMemory, hostMemory, resetHostMemory, serializeMemory } from '../settings/host-memory.mjs';
import { library } from '../settings/memory-library.mjs';
import { invalidateSpares } from '../agents/codex/spare.mjs';
import { threadOf } from '../threads/ops.mjs';
import { HUB_ID } from '../hub/provider.mjs';

export function registerMemoryRoutes(router, identify) {
  const adminCtx = adminCtxOf(identify);
  function register(method, suffix, action) {
    router.on(method, '/api/codex/settings/memory' + suffix, async (req, res, url) => {
      const ctx = adminCtx(req, res);
      if (!ctx) return;
      const body = method === 'GET' ? Object.fromEntries(url.searchParams) : await readJsonBody(req, res);
      if (!body) return;
      // 旧客户端的确认只涉及单个账号，不能扩大到整台主机。
      if (Object.hasOwn(body, 'accountId')) return replyJson(res, 409, { error: '请更新 Bridge 后管理主机记忆' });
      try { replyJson(res, 200, await serializeMemory(() => action(ctx, body))); }
      catch (e) { replyError(res, e); }
    });
  }
  register('GET', '', () => hostMemory());
  register('POST', '', async (_, { patch }) => {
    if (!patch) throw Object.assign(new Error('无效的记忆设置'), { status: 400 });
    const result = await hostMemory(patch);
    invalidateSpares();
    return result;
  });
  register('GET', '/view', () => ({ blocks: library().map(b => b.text) }));
  register('POST', '/reset', async (_, { confirmHost }) => {
    if (confirmHost !== true) throw Object.assign(new Error('请确认删除本机全部 Codex 记忆'), { status: 400 });
    const result = await resetHostMemory();
    invalidateSpares();
    return result;
  });
  function chat(ctx, { session, patch }) {
    const t = threadOf(ctx, session);
    if (t.accountId === HUB_ID) throw Object.assign(new Error('模型中心对话不使用本机 Codex 记忆'), { status: 409 });
    return editChatMemory(t.server, t.sessionId, patch);
  }
  register('GET', '/chat', (ctx, { session }) => chat(ctx, { session }));
  register('POST', '/chat', chat);
}
