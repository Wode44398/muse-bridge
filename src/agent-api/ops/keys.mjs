// agent 密钥：看自己有哪些、生成、吊销。
// 12-13 起接口也能生成（维护者：「不要再有不能操作的 bridge 内容」）——以前只在设置页铸，理由是拿着密钥的 agent 不该给自己续命；
// 现在密钥本来就「等同你的登录、能做你能做的一切」，通用接口 api.call 也调得到 /api/agent-keys/create，单独拦这一处没有意义。

import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { listAgentKeys, revokeAgentKey, createAgentKey } from '../../users.mjs';
import { busPublish } from '../../runtime/bus.mjs';
import { handoffPrompt } from '../http.mjs';

defineGroup('keys', 'agent 密钥', '调用这套接口用的密钥（在设置 › Agent 接入里生成）。');

let adminGen = '';
export function setAdminGen(gen) { adminGen = String(gen || ''); }
// 这个身份名下的密钥属主：主机身份按主令牌指纹（换令牌即全部作废），账号按账号 id。
export function keyOwnerOf(ctx) {
  if (!ctx) return null;
  if (ctx.kind === 'admin') return { admin: true, gen: adminGen };
  if (ctx.kind === 'user') return { user: ctx.user };
  return null;
}

defineOp({
  name: 'keys.list', title: '列出我的 agent 密钥',
  desc: '名字、创建时间、最近使用、到期时间（90 天）。看不到明文——明文只在生成那一刻显示一次。',
  handler: async (ctx, args, env) => ({
    keys: listAgentKeys(keyOwnerOf(ctx)).map((k) => ({ ...k, ...(env.keyId && env.keyId === k.id ? { current: true } : {}) })),
  }),
});

defineOp({
  name: 'keys.create', title: '生成一把 agent 密钥',
  desc: '和 设置 › Agent 接入 里点「生成」一样：给一个名字（如「家里的 Codex」），回明文密钥 key（只在这一次给出，之后再也看不到）、'
    + 'id、到期时间（90 天）和 prompt（交给别的 agent 的一段话：地址 + 密钥 + 怎么开始）。每人最多 20 把。明文别写进文件或记忆，直接交给要用的人。',
  access: 'write',
  params: { label: { type: 'string', required: true, max: 60, desc: '名字，方便以后认出是给谁的' } },
  returns: '{ key, id, label, created, expiresAt, prompt }',
  example: { label: '家里的 Codex' },
  handler: async (ctx, args, env) => {
    let k;
    try { k = createAgentKey(keyOwnerOf(ctx), { label: args.label }); }
    catch (e) { throw new OpError(e && e.status === 409 ? 'conflict' : e && e.status === 400 ? 'bad_args' : 'failed', (e && e.message) || '生成失败'); }
    busPublish(ctx.key, { type: 'agent.keys' });
    const origin = String(env.origin || '').replace(/\/+$/, '');
    // 动态引入：http.mjs 静态引入了本文件，反过来静态引入会成环
    const { handoffPrompt } = origin ? await import('../http.mjs') : {};
    return { key: k.token, id: k.id, label: k.label, created: k.created, expiresAt: k.expiresAt, ...(origin ? { prompt: handoffPrompt(origin, k.token) } : {}) };
  },
});

defineOp({
  name: 'keys.revoke', title: '吊销一把 agent 密钥',
  desc: 'id 来自 keys.list。吊销正在用的这把，之后的调用会 401。',
  access: 'danger',
  params: { id: { type: 'string', required: true } },
  handler: async (ctx, args) => {
    const n = revokeAgentKey(keyOwnerOf(ctx), args.id);
    if (!n) throw new OpError('not_found', '没有这把密钥');
    busPublish(ctx.key, { type: 'agent.keys' });
    return { revoked: n };
  },
});
