// 进程内 MCP「统一搜索」：供 Claude Code（MCP 模式）、Codex（动态工具 bridge_search.web_search）与 Antigravity（mcp_bridge_web_search）共用。
// 只读无副作用，走模型中心 › 搜索资源配置的统一搜索链、语言路由、缓存与预算。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { unifiedSearch, formatSearchText } from '../runtime/model-hub/search/index.mjs';

export const SEARCH_ALLOWED_TOOLS = Object.freeze(['mcp__search__web_search']);
export const SEARCH_NUDGE = '需要联网查最新资料时，直接调用 mcp__search__web_search（已按「模型中心 › 搜索资源」配置好中英文主链与回退，无需额外申请权限）。';

const DESC = '使用模型中心配置的统一联网搜索引擎（自动按中英文选路、故障转移、缓存与摘要预算）检索实时网页信息，返回带标题、链接与摘要的结果列表。';

export function makeSearchMcp({ ctx, agent = 'claude', signal = null } = {}) {
  const callerKind = ctx?.kind || 'admin';
  return createSdkMcpServer({
    name: 'search',
    version: '1.0.0',
    tools: [
      tool('web_search', DESC, {
        query: z.string().min(1).max(400).describe('要搜索的问题或关键词。'),
        max_results: z.number().int().min(1).max(15).optional().describe('最多返回条数，省略则沿用模型中心预算配置。'),
        lang: z.enum(['zh', 'en']).optional().describe('可选语言提示（zh / en）；省略则按搜索词自动识别。'),
      }, async (args, extra) => {
        const res = await unifiedSearch(args.query, {
          agent,
          callerKind,
          maxResults: args.max_results,
          lang: args.lang || '',
          signal: extra?.signal || signal || null,
        });
        if (!res.ok) {
          return { content: [{ type: 'text', text: formatSearchText(res) }], isError: true };
        }
        return { content: [{ type: 'text', text: formatSearchText(res) }] };
      }),
    ],
  });
}
