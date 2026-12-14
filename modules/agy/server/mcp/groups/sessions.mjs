// 工具中枢 · 会话协作：Antigravity 会话开别的会话、发消息、看汇报、管会话（改设置、停下、改名 / 归档 / 删除 / 答卡）。
// 工具本身四家共用一份（@bridge/core/mcp/session-tools/：verbs.mjs + 不出卡片的 start-direct.mjs），这里只接 Antigravity 的宿主。
// agy 看到的是合并后的 sessions 一个工具（../catalog.mjs 的 AGY_TOOL_FAMILIES）：说明与结果里提到别的动作一律写 sessions(action:"…")，
// 尤其别写裸的 send_message——agy 自带同名工具（发给它自己的子代理）。manage_session 自己的 action 在合并工具里叫 op（同 catalog.mjs）。
// agy 单次工具调用有 180 秒硬上限、前端不认卡片帧：开会话不出卡；要用户点头的那几样在审批层弹卡（../approval.mjs，规则同核心 consent.mjs）。
// 汇报、消息、回执由内核的收件箱攒着，唤醒时交给 agy 的协作驱动（../../collab.mjs）；轮边界的钩子也在那边登记。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { pluginOn } from '@bridge/core/plugins/state.mjs';
import { sessionVerbTools, VERB_TOOL_NAMES } from '@bridge/core/mcp/session-tools/verbs.mjs';
import { startDirectTool, startTargets } from '@bridge/core/mcp/session-tools/start-direct.mjs';
import { getProposal, updateProposal, TASK_ID_RE } from '@bridge/core/runtime/session-proposals.mjs';
import { getSessionMeta } from '../../sessions.mjs';
import { acpClientsOf } from '../../acp/index.mjs';
import { takeConsentApproval } from '../consent-approvals.mjs';
import { listProjects } from '../../projects.mjs';
import { RELAY_NOTE } from '../deliver.mjs';

const SESSION_TOOLS = new Set(['start_session', 'dismiss_task', ...VERB_TOOL_NAMES]);
const REFS = Object.freeze({
  start: 'sessions(action:"start")', send: 'sessions(action:"send")', list: 'sessions(action:"list")', read: 'sessions(action:"read")',
  configure: 'sessions(action:"configure")', stop: 'sessions(action:"stop")', manage: 'sessions(action:"manage")', manageArg: 'op',
});
const out = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

const agyTitle = (ctx, sid) => {
  const m = sid ? getSessionMeta(ctx?.agyDir, sid) : null;
  return String(m?.customTitle || m?.title || '').slice(0, 120);
};
// 这一轮是 bridge 转来的消息开的（子会话汇报、会话间消息、CI 事件），没有真人在场
const relayTurn = (gen) => String(gen?.userText || '').startsWith(RELAY_NOTE);

export function makeAgySessionsMcp({ ctx, getGen }) {
  // 这个 agy 会话的工作目录（判协作空间、开 Claude 会话的默认目录）：这一轮的 gen，取不到看侧车表
  const cwdOf = (gen, sid) => (gen && gen.cwd) || getSessionMeta(ctx?.agyDir, sid || gen?.sessionId)?.cwd || '';
  const host = {
    agent: 'agy',
    refs: REFS,
    caller: (gen) => ({ agent: 'agy', sid: gen.sessionId, cwd: cwdOf(gen, gen.sessionId), gen }),
    // 要用户点头的那几样在审批层弹卡（不给「始终允许」）：只认用户在那张卡上亲手点的「允许」（ACP 客户端记的一笔，用一次就作废）。
    // 参数看着该问、却没有这一笔（agy 记住过授权、或卡被别的路子放过去了）= 没同意，内核照实拒
    confirm: async (gen, extra, question, detail, toolName, args) => {
      let owners = [];
      try { owners = acpClientsOf(ctx); } catch { owners = []; }
      return takeConsentApproval(owners, gen?.sessionId, toolName, args);
    },
    relayTurn,
    cwdOf,
    titleOf: (sid) => agyTitle(ctx, sid),
    ownProjects: () => (startTargets(ctx).ids.includes('agy') ? listProjects(ctx.agyProjects) : []),
  };
  return createSdkMcpServer({
    name: 'agy-sessions',
    version: '1.0.0',
    tools: [
      startDirectTool({ ctx, getGen, host }),
      ...sessionVerbTools({ ctx, getGen, host }),
      tool('dismiss_task', 'Withdraw a session card by its task_id. Antigravity shows no cards (sessions(action:"start") starts or refuses at once), so normally there is nothing to withdraw.', {
        task_id: z.string().describe('task_xxxxxxxx'),
      }, async (a) => {
        const sid = getGen && getGen()?.sessionId;
        const id = String(a.task_id || '').trim();
        const p = sid && TASK_ID_RE.test(id) ? getProposal(ctx, id) : null;
        if (!p || p.parent !== sid) return out(`这个会话里没有 task_id 为 ${id || '(空)'} 的待开始任务：Antigravity 这边不出卡片，没有要撤回的。`);
        if (p.status === 'pending' || p.status === 'unanswered' || p.status === 'start_failed') {
          updateProposal(ctx, id, { status: 'dismissed', reason: 'withdrawn' });
          return out(`任务 ${id} 已撤回。`);
        }
        return out(`任务 ${id} 已经不在等待中（${p.status}），什么都没改。`);
      }),
    ],
  });
}

export const SESSIONS_GROUP = Object.freeze({
  key: 'sessions',
  setting: 'sessions',
  bare: true,
  owns: (name) => SESSION_TOOLS.has(name),
  available: (ctx) => pluginOn('session-tools') && ctx?.kind === 'admin',
  // agent 参数的枚举随「能派给哪几家」变：进工具指纹（agy 只在常驻进程启动时取一次清单，变了要换一次进程才看得到）
  sig: (ctx) => startTargets(ctx).ids.join(','),
  build: ({ ctx, getGen }) => makeAgySessionsMcp({ ctx, getGen }),
});
