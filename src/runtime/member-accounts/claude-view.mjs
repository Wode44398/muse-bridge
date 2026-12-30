// 设置页看到的「自己的 Claude 账号」：账号、额度、现在用的是谁的、能不能用。凭据一个字都不出去。
import { accountBlock, clearAuthHold, clearCooldown } from '../account-router.mjs';
import { lastUse } from '../account-usage.mjs';
import { forgetAccounts } from '../status.mjs';
import { ownGate } from './gate.mjs';
import { pickClaude, sharedClaude } from './claude.mjs';
import { cancelClaudeLogin, claudeLoginStatus, startClaudeLogin, submitClaudeCode } from './claude-login.mjs';
import { addOwn, ownAccounts, ownPrefs, removeOwn, replaceOwnSecret } from './registry.mjs';

const TOKEN_RE = /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{40,}$/;
/** 贴进来的长期令牌先看形状：贴成 API Key、贴多了一行都当场说清楚。 */
function checkToken(raw) {
  const token = String(raw || '').replace(/^CLAUDE_CODE_OAUTH_TOKEN=/, '').trim();
  if (/^sk-ant-api/.test(token)) return { error: '这是 API Key。请在设置 › 模型中心（旧版为「模型服务」）中添加 Anthropic 服务。' };
  return TOKEN_RE.test(token) ? { token } : { error: '令牌格式不正确。请粘贴 claude setup-token 生成的完整令牌。' };
}

export function claudeView(ctx) {
  const member = ctx.user;
  const gate = ownGate(ctx);
  const p = pickClaude(ctx, { peek: true });
  const now = Date.now();
  return {
    gate, shared: { available: !!sharedClaude(member) }, prefs: ownPrefs(member, 'claude'),
    using: p && p.side !== 'none' ? { side: p.side, account: p.side === 'own' ? p.acct : '', label: p.label, moved: !!p.moved, reason: p.reason } : { side: p ? 'none' : 'shared' },
    accounts: ownAccounts(member, 'claude').map((a) => {
      const b = accountBlock(a.id, undefined, { soft: false, plan: a.plan });
      const u = lastUse(a.id);
      return { ...a, meta: undefined, expiresAt: a.meta.expiresAt || 0, usage: { ...u, plan: a.plan || u.plan }, block: b && b.until > now ? { type: b.type, until: Number.isFinite(b.until) ? b.until : 0 } : null };
    }),
    login: claudeLoginStatus(member),
  };
}

export const claudeAccounts = {
  view: claudeView,
  add: (member, b) => { const t = checkToken(b.token); return t.error ? t : addOwn(member, 'claude', { label: b.label, kind: 'token', secret: t, plan: b.plan }); },
  replace: (member, id, b) => { const t = checkToken(b.token); if (t.error) return t; const r = replaceOwnSecret(member, 'claude', id, t); if (!r.error) clearAuthHold(id); return r; },
  // 明确要用这个号：顺手清掉替它记的冷却（同服主切号）
  activated: (_member, id) => clearCooldown(id),
  remove: (member, id) => { const r = removeOwn(member, 'claude', id); if (r.ok) { clearCooldown(id); forgetAccounts([id]); } return r; },
  login: { start: startClaudeLogin, submit: submitClaudeCode, cancel: cancelClaudeLogin },
};
