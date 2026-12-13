// 给 agent 的 connector.* 操作（/agent/v1、bridge 里 Claude 的 bridge_call、连接器自己的 bridge_call 同一张表）：
// 看状态与授权、看调用记录、吊销授权。改设置（关掉二次确认、放开完全访问）只能用户本人在界面上改，这里不给——
// 否则经连接器进来的 agent 一句话就能把拦着自己的闸拆了。

import { connectorStatus } from './routes.mjs';
import { listGrants, revokeGrant, getGrant } from './grants.mjs';
import { closeWindowsOf } from './approvals.mjs';
import { recentCalls } from './audit.mjs';
import { busPublish } from '../runtime/bus.mjs';

export function connectorOps() {
  return [
    {
      name: 'connector.status', title: '看 bridge 连接器的状态与授权',
      desc: '连接器的地址（填进 claude.ai 等客户端的那个）、设置（主机才看得到全部）、已授权的客户端（哪个客户端、什么档、最近使用、开着的「同类免批」时间窗）。',
      handler: async (ctx, args, env) => connectorStatus(ctx, null, env && env.origin),
    },
    {
      name: 'connector.audit', title: '看连接器的调用记录',
      desc: '经连接器来的每次工具调用：时间、客户端、工具、摘要、结果（ok / error / denied / expired / cancelled）、用时。主机看全部，成员看自己的。',
      params: {
        grant: { type: 'string', desc: '只看这条授权的（connector.status 里的 id）' },
        limit: { type: 'integer', min: 1, max: 400, default: 50 },
      },
      handler: async (ctx, args) => ({ calls: await recentCalls({ owner: ctx.kind === 'admin' ? '' : ctx.key, grant: args.grant || '', limit: args.limit }) }),
    },
    {
      name: 'connector.revoke', title: '吊销一条连接器授权',
      desc: '那个客户端立刻失去访问（它的访问令牌与刷新令牌一起作废），要再用得重新授权。主机能吊销任何人的，成员只能吊销自己的。',
      access: 'write',
      params: { id: { type: 'string', required: true, desc: 'connector.status 里授权的 id' } },
      handler: async (ctx, args) => {
        const g = getGrant(args.id);
        if (!g || (ctx.kind !== 'admin' && g.owner !== ctx.key)) return { revoked: false, reason: '没有这条授权' };
        revokeGrant(args.id);
        closeWindowsOf(args.id);
        busPublish(ctx.key, { type: 'connector.grants' });
        return { revoked: true, left: listGrants(ctx.kind === 'admin' ? '' : ctx.key).length };
      },
    },
  ];
}
