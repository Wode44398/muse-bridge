// 工具中枢 · 插件工具：插件经 ctx.tools.add / ctx.claude.tool 声明给 Codex（spec.agents 含 'codex'）的工具，并成一组 bridge_plugins。
//
// 组内工具名 <插件>_<工具>（小写字母、数字、下划线，连字符换成下划线），撞名的后来者不列。
// access:'read' 的免审批（readOnly 现查，approval.mjs 据此放行），其余照常问。
// 工具结果的卡片段（CARD_MARK + JSON，Claude 页拿它画卡）只给模型文字。
// 清单随会话冻结：之后装的插件、改的工具，新会话才拿得到。

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { kernel } from '@bridge/core/plugins/state.mjs';
import { agentContributions, shapeOf, withDefaults, toResult, CARD_MARK } from '@bridge/core/plugins/claude-tools.mjs';

const nameOf = (owner, name) => `${owner}_${name}`.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').slice(0, 60).replace(/_+$/, '');

const turnOf = (ctx, gen) => ({ kind: 'chat', agent: 'codex', ctx, snap: null, sessionId: gen?.sessionId || null, cwd: gen?.cwd || '', getGen: () => gen || null });

function entries(ctx, gen) {
  if (!kernel.started) return [];
  const { tools } = agentContributions('codex', turnOf(ctx, gen));
  const seen = new Set();
  const out = [];
  for (const { owner, spec } of tools) {
    const name = nameOf(owner, spec.name);
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, owner, spec });
  }
  return out;
}

/** 插件写给 Codex 的系统提示段（ctx.claude.prompt 带 agents 含 'codex'）。 */
export function pluginPromptsForCodex(ctx) {
  if (!kernel.started) return '';
  try { return agentContributions('codex', turnOf(ctx, null)).prompts.join('\n\n').slice(0, 8000); } catch { return ''; }
}

export function makeCodexPluginsMcp({ ctx, getGen }) {
  const gen = getGen && getGen();
  const list = entries(ctx, gen);
  const server = new McpServer({ name: 'codex-plugins', version: '1.0.0' }, { capabilities: { tools: {} } });
  for (const { name, owner, spec } of list) {
    server.registerTool(name, {
      title: `${owner} · ${spec.name}`,
      description: `[插件 ${owner}] ${spec.description || spec.name}`,
      inputSchema: shapeOf(spec.params),
      annotations: { readOnlyHint: spec.access === 'read', destructiveHint: spec.access === 'danger' },
    }, async (args) => {
      try {
        const r = toResult(await spec.handler(withDefaults(spec.params, args), turnOf(ctx, getGen && getGen())));
        return { ...r, content: r.content.filter((c) => !(c && c.type === 'text' && typeof c.text === 'string' && c.text.startsWith(CARD_MARK))) };
      } catch (e) { return { content: [{ type: 'text', text: '发生错误：' + String(e?.message || e) }], isError: true }; }
    });
  }
  return { instance: server };
}

export const PLUGINS_GROUP = Object.freeze({
  key: 'plugins',
  description: '用户装的插件提供的工具（名字前半段是插件 id），按各自说明用。',
  available: (ctx) => (ctx?.kind === 'admin' || ctx?.kind === 'user') && entries(ctx, null).length > 0,
  readOnly: (ctx, gen, tool) => entries(ctx, gen).some((x) => x.name === tool && x.spec.access === 'read'),
  build: ({ ctx, getGen }) => makeCodexPluginsMcp({ ctx, getGen }),
});
