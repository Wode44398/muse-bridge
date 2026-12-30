// POST /api/claude/draft-context { claudeProjectId?, model?, promptPreset?, shape? } → { usage | null }
// 新对话（还没发第一条消息）的预计上下文占用。条件和发送时带的那几项同名同义；只读，不起进程、不登记会话。
import { claudeDraftContext } from '../agents/claude/draft-context.mjs';
import { authorizeProjectPath } from '../claude-projects.mjs';
import { readBody } from '../runtime/body.mjs';
import { requireCtx } from '../runtime/identity.mjs';
import { cwdFor } from '../runtime/permissions.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

export function registerDraftContextRoutes(router, { identify }) {
  router.on('POST', '/api/claude/draft-context', async (req, res) => {
    const ctx = requireCtx(identify, req, res);
    if (!ctx) return;
    if (!ctx.allowClaude) return json(res, 403, { error: 'Claude 未启用，或你的账号没有使用权限' });
    try {
      let b = {};
      try { b = JSON.parse(await readBody(req)) || {}; } catch { return json(res, 400, { error: '请求格式不正确' }); }
      const pick = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
      const cwd = authorizeProjectPath(ctx, cwdFor(ctx, { projectId: pick(b.claudeProjectId, 200) }));
      json(res, 200, { usage: await claudeDraftContext({ ...ctx, cwd }, { model: pick(b.model, 300), promptPreset: pick(b.promptPreset, 48), shape: pick(b.shape, 80) }) });
    } catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });
}
