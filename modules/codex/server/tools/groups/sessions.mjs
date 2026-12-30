// 工具中枢 · 会话协作：Codex 会话开别的会话、发消息、看汇报、管会话（改设置、停下、改名 / 归档 / 删除 / 压缩 / 回退 / 答卡）。
// 工具本身四家共用一份（@bridge/core/mcp/session-tools/：verbs.mjs + 不出卡片的 start-direct.mjs），这里只接 Codex 的宿主：
// 发起方是谁、这一轮是不是转来的、工作目录与标题、审批层要先问用户的调用。
// 汇报、消息、回执由内核的收件箱攒着，唤醒时交给 Codex 的协作驱动（../../collab.mjs：在跑插话、空闲无头开一轮）。
// 动态工具随线程冻结：老线程的清单里没有后加的工具或参数，调进来按缺省处理（start_session 不带 agent 就开 Claude 会话）。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { pluginOn } from '@bridge/core/plugins/state.mjs';
import { familyAgentTurnStart, familyAgentTurnEnded } from '@bridge/core/runtime/session-family.mjs';
import { sessionVerbTools } from '@bridge/core/mcp/session-tools/verbs.mjs';
import { startDirectTool } from '@bridge/core/mcp/session-tools/start-direct.mjs';
import { consentNeeded, CONSENT_SETTINGS } from '@bridge/core/mcp/session-tools/consent.mjs';
import { getProposal, updateProposal, TASK_ID_RE } from '@bridge/core/runtime/session-proposals.mjs';
import { sessionPolicy } from '@bridge/core/mcp/session-tools.mjs';
import { relayTurn } from '../deliver.mjs';
import { onCodexTurnStart, onCodexTurnEnd, onCodexUserTurn } from '../turn-hooks.mjs';
import { collabAskFirst } from '../collab-ask.mjs';
import { codexTitleOf } from '../../collab/thread-meta.mjs';

const out = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

// —— 轮边界：交给内核 ——
// 开工：真人发话 = 连续自动续清零、攒着的汇报稍后送；转来的轮只告诉内核「开工了」（父会话在 dimensio 那边时它要知道）。
// 新会话首轮开工时还没有线程 id：那一轮由内核自己发起（开会话），不需要这一下。
onCodexTurnStart((ctx, gen, { relay }) => {
  try { if (gen?.sessionId) familyAgentTurnStart(ctx, 'codex', gen.sessionId, { user: !relay }); } catch {}
});
// 认领的轮后来认出是用户在 Codex 里排队的那条：补一次真人发话
onCodexUserTurn((ctx, gen) => {
  try { if (gen?.sessionId) familyAgentTurnStart(ctx, 'codex', gen.sessionId, { user: true }); } catch {}
});
// 收工：汇报给父会话、结案调用、发回执、收件箱里有东西就送过来。Codex 的状态 → 内核的三种
const STATUS = { completed: 'done', interrupted: 'stopped' };
// 撞了限额、换个号马上接着跑的（gen.goesOn，agents/codex/adopt.mjs）还没完：由接着跑的那一轮来报；没跑起来的它再补报
onCodexTurnEnd((ctx, gen, info) => { if (!gen?.goesOn) familyEnded(ctx, gen, info); });
export function familyEnded(ctx, gen, info) {
  try {
    if (!gen?.sessionId) return;
    const status = gen.abort?.signal?.aborted && info?.status !== 'completed' ? 'stopped' : (STATUS[info?.status] || 'failed');
    familyAgentTurnEnded(ctx, 'codex', gen, { status, text: String(info?.text || '') });
  } catch {}
}

export function makeCodexSessionsMcp({ ctx, getGen }) {
  const host = {
    agent: 'codex',
    caller: (gen) => ({ agent: 'codex', sid: gen.sessionId, cwd: gen.cwd || '', gen }),
    // 要用户点头的那几样（consentNeeded）在审批层已经弹过卡，用户点了「允许」工具才会跑到这里
    confirm: async (gen, extra, question, detail, toolName, args) => consentNeeded(toolName, args),
    relayTurn,
    cwdOf: (gen) => (gen && gen.cwd) || '',
    titleOf: (sid) => codexTitleOf(ctx, sid),
  };
  return createSdkMcpServer({
    name: 'codex-sessions',
    version: '1.0.0',
    tools: [
      startDirectTool({ ctx, getGen, host }),
      ...sessionVerbTools({ ctx, getGen, host }),
      tool('dismiss_task', 'Withdraw a session card by its task_id. The Codex page shows no cards (start_session starts or refuses at once), so normally there is nothing to withdraw.', {
        task_id: z.string().describe('task_xxxxxxxx'),
      }, async (a) => {
        const sid = getGen && getGen()?.sessionId;
        const id = String(a.task_id || '').trim();
        const p = sid && TASK_ID_RE.test(id) ? getProposal(ctx, id) : null;
        if (!p || p.parent !== sid) return out(`这个会话里没有 task_id 为 ${id || '(空)'} 的待开始任务：Codex 这边不出卡片，没有要撤回的。`);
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
  description: '会话协作：开别的会话（缺省 Claude，也能开别家）做并行的活、发消息、看汇报；管会话——改模型 / 推理强度 / 权限 / 账号等设置、停下、改名、归档、删除、压缩上下文、回退、替它答卡。',
  // 会话协作按这个会话主人的身份开会话，但仍只给管理员（成员准入另做审查）
  available: (ctx) => pluginOn('session-tools') && ctx?.kind === 'admin',
  build: ({ ctx, getGen }) => makeCodexSessionsMcp({ ctx, getGen }),
  // 一定先问用户的调用（不给「始终允许」，策略 never 也问）：
  //   · 删除会话、动权限类设置（consentNeeded）——这张卡就是内核要的同意，回 'consent'：只许用户本人答（agent 替它点等于自己批准自己）；
  //   · 协作空间开着「先问我」时的开会话 / 发消息（转来的轮里 start_session 在「直接开始」以外的档反正会被拒，不为它弹卡）。
  mustAsk: (ctx, gen, t, args) => {
    if (consentNeeded(t, args)) return 'consent';
    if (t !== 'start_session' && t !== 'send_message') return false;
    if (t === 'start_session' && relayTurn(gen) && sessionPolicy(ctx) !== 'direct') return false;
    return collabAskFirst(ctx, gen);
  },
  cardDetail: consentCard,
});

// 用户同意卡的摘要：工具、action、to、权限类设置排最前，其余参数在后。原始参数按 JSON 截断展示时，
// 前面塞一个很长的无关键（工具的参数校验会丢掉它）就能把 settings.permission_mode 挤出卡面
const CARD_VALUE = 200;
const cardValue = (v) => { let t; try { t = typeof v === 'string' ? v : JSON.stringify(v ?? null); } catch { t = String(v); } return t.length > CARD_VALUE ? t.slice(0, CARD_VALUE) + '…' : t; };
export function consentCard(t, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const st = a.settings && typeof a.settings === 'object' && !Array.isArray(a.settings) ? a.settings : {};
  const rows = [['工具', String(t)]];
  const shownTop = new Set(['settings']);
  for (const k of ['action', 'to']) if (a[k] !== undefined) { rows.push([k, cardValue(a[k])]); shownTop.add(k); }
  for (const k of CONSENT_SETTINGS) {
    if (a[k] !== undefined) { rows.push([k, cardValue(a[k])]); shownTop.add(k); }
    if (st[k] !== undefined) rows.push([`settings.${k}`, cardValue(st[k])]);
  }
  for (const [k, v] of Object.entries(st)) if (!CONSENT_SETTINGS.includes(k) && v !== undefined) rows.push([`settings.${k}`, cardValue(v)]);
  for (const [k, v] of Object.entries(a)) if (!shownTop.has(k) && v !== undefined) rows.push([k, cardValue(v)]);
  const fields = rows.slice(0, 12);
  if (rows.length > fields.length) fields.push(['…', `另有 ${rows.length - fields.length} 项`]);
  return { detail: fields.map(([k, v]) => `${k}: ${v}`).join('\n'), fields };
}
