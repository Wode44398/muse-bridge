// POST /api/claude/denied/allow {sessionId, tool, input, scope:'once'|'always'}
// 自动模式拦下的那条工具行上的「允许一次 / 始终允许」（实现见 agents/claude/denied-pass.mjs）。
// 这里只登记通行证、「始终允许」再写精确规则；重试的那条消息由前端照普通发送发出（真人点的，origin human）。
// 入参是前端从工具行带上来的——放行哪一个调用本来就由用户本人决定，通行证只对同一工具 + 同一命令 / 路径 / 地址生效。
// 「始终允许」只给管理员：成员（沙箱身份）的规则一律只在本会话有效（同审批卡，permissions.mjs filterSuggestions）。

import * as claudeProjects from '../claude-projects.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { readBody } from '../runtime/body.mjs';
import { transcriptTailCwd } from '../runtime/deliverables.mjs';
import { grantPass, ruleFor, addLocalAllowRule } from '../agents/claude/denied-pass.mjs';

export function registerClaudeDeniedRoutes(router, { identify }) {
  router.on('POST', '/api/claude/denied/allow', async (req, res) => {
    const who = identify(req);
    if (who.kind === 'none' || who.kind === 'share') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('unauthorized'); return; }
    const ctx = contextFor(who);
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    let body = {};
    try { body = JSON.parse(await readBody(req)); } catch {}
    const sid = String(body.sessionId || '');
    const tool = String(body.tool || '');
    const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {};
    const scope = body.scope === 'always' ? 'always' : 'once';
    if (!/^[0-9a-fA-F-]{8,}$/.test(sid) || !/^[A-Za-z0-9_.-]{1,128}$/.test(tool)) return json(400, { error: 'bad request' });
    // 所有权：会话必须落在本人某个项目目录下（同 /api/claude/task/stop）
    const loc = claudeProjects.locateSessionPaths(ctx.claudeProjects, ctx, sid);
    if (!loc) return json(404, { error: 'not found' });
    let rule = null;
    if (scope === 'always') {
      if (ctx.sandbox) return json(403, { error: 'always_not_allowed' });
      rule = ruleFor(tool, input);
      if (!rule) return json(422, { error: 'no_rule' });
      const cwd = transcriptTailCwd(loc.file);
      if (!cwd) return json(409, { error: 'no_cwd' });
      try { addLocalAllowRule(cwd, rule); } catch (e) { return json(500, { error: 'settings_write_failed', detail: String((e && e.message) || e) }); }
    }
    grantPass(ctx.key, sid, tool, input);
    json(200, { ok: true, scope, ...(rule ? { rule } : {}) });
  });
}
