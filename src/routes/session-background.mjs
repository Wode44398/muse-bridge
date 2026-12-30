// 取消（或恢复）后台标记：后台会话行的「取消后台」。
import { readBody } from '../runtime/body.mjs';
import { setClaudeBackground } from '../runtime/claude-background.mjs';
import { contextFor } from '../runtime/identity.mjs';

export function registerSessionBackgroundRoutes(router, { identify }) {
  router.on('POST', '/api/session/background', async (req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const who = identify(req);
    if (who.kind === 'none') return reply(401, { error: '未登录' });
    if (who.kind === 'share' || who.kind === 'snap') return reply(403, { error: '无权限' });
    let b; try { b = JSON.parse(await readBody(req)); } catch { return reply(400, { error: '参数无效' }); }
    if (!b || typeof b.id !== 'string' || !b.id) return reply(400, { error: '缺少会话 id' });
    if (typeof b.background !== 'boolean') return reply(400, { error: '缺少 background' });
    const background = setClaudeBackground(contextFor(who), b.id, b.background);
    if (background === null) return reply(404, { error: '未找到该对话' });
    reply(200, { ok: true, background });
  });
}
