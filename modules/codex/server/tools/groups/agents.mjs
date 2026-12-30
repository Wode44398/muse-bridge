// 工具中枢 · 外部子智能体：把活派给模型中心的型号（实现在 ../../ext-agents/run.mjs）。Codex 自己的 spawn_agent 只派得了当前账号的型号。
// 动态工具随线程冻结，所以管理员的新对话一律带上；此刻许不许派，每次调用时看调用策略。
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { boxed } from '@bridge/core/runtime/member-box.mjs';

const DESC = 'Run a subagent on a Model Hub model (ids look like "h…/…") and return its final answer. Use spawn_agent for the account\'s own GPT models. '
  + 'The call blocks until the agent finishes; run several at once by calling in parallel. The agent works in the same directory with the same permissions but sees only `message`.';

export const AGENTS_GROUP = Object.freeze({
  key: 'agents',
  description: '外部子智能体：把活派给模型中心里的型号，等它答完拿回结果。',
  available: (ctx) => ctx?.kind === 'admin' && !boxed(ctx),
  verbatim: true,
  timeoutMs: 24 * 3600_000,
  build: ({ ctx, getGen, callId, turnOver }) => createSdkMcpServer({
    name: 'codex-agents',
    version: '1.0.0',
    tools: [tool('run_agent', DESC, {
      task_name: z.string().max(80).optional().describe('Short name shown to the user, e.g. "count_tests"'),
      message: z.string().min(1).describe('The full task: goal, background, files, what to return'),
      model: z.string().max(200).optional().describe('Model Hub model id. Required unless agent_id is given'),
      reasoning_effort: z.string().max(20).optional().describe('low, medium, high, xhigh or max; fitted to what the model supports'),
      agent_id: z.string().max(80).optional().describe('Continue an agent this conversation started earlier (from its result), keeping its context'),
    }, async (args, extra) => {
      const { runExtAgent, whyNoExternal } = await import('../../ext-agents/run.mjs');   // 它要用中枢本身，静态引会成环
      const no = whyNoExternal(ctx);
      if (no) return { content: [{ type: 'text', text: no }], isError: true };
      const r = await runExtAgent(ctx, getGen(), args, { callId, signals: [turnOver, extra?.signal] });
      return { content: [{ type: 'text', text: r.text }], isError: r.isError };
    })],
  }),
});
