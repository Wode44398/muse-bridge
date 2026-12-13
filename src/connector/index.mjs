// bridge 连接器（插件 connector 的入口，只做编排）：让别的 agent 以远程 MCP 连接器的形式接进 bridge——
// claude.ai / Claude Desktop / 手机 App 的「添加自定义连接器」、ChatGPT 的连接器、Cursor、Claude Code 等。
//   oauth/   授权服务器（元数据、动态注册、CIMD、授权页、令牌）
//   mcp/     /mcp 端点、工具目录与调用总闸、连接器自带的工具、复用 bridge 进程内工具的那一层
//   approvals.mjs  在 bridge 里批准（授权确认与高危工具）    audit.mjs  调用记录
//   grants.mjs     授权与令牌台账                         settings.mjs  设置
//   routes.mjs     给 bridge 界面的 /api/connector/*       ops.mjs  给 agent 的 connector.* 操作
// 说明见手册 connector 章（src/agent-api/manual/connector.md）。

import { registerOAuthRoutes, MCP_PATH } from './oauth/routes.mjs';
import { registerMcpEndpoint } from './mcp/endpoint.mjs';
import { registerConnectorRoutes } from './routes.mjs';
import { setAdminGen, setUserCheck } from './grants.mjs';
import { connectorOps } from './ops.mjs';
import { userIdentity } from '../runtime/identity.mjs';

// 别的 agent 直接打过来的路径：CORS 放开（浏览器里的 MCP 客户端、调试器要预检），凭据只在请求头里，没有 CSRF 面
const OPEN_PATHS = new Set([MCP_PATH, MCP_PATH + '/', '/oauth/token', '/oauth/register', '/oauth/revoke',
  '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource' + MCP_PATH, '/.well-known/oauth-authorization-server']);

export function corsMiddleware(req, res, url) {
  if (!OPEN_PATHS.has(url.pathname)) return;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return false; }
}

/**
 * 挂上连接器。router = 插件的记账路由（停用即摘）；earlyRouter = 排在核心 CORS 之前的中间件槽；
 * auth = 核心的鉴权服务（identify、adminGen）；multiUser() = 现在是不是多用户形态；agentOp = 登记 agent 操作（插件停用时撤掉）。
 */
export function mountConnector({ router, earlyRouter, auth, multiUser, agentOp }) {
  setAdminGen(() => String(auth.adminGen || ''));
  setUserCheck((id) => !!userIdentity(id));
  (earlyRouter || router).use(corsMiddleware);
  registerOAuthRoutes(router, { identify: auth.identify, multiUser });
  registerMcpEndpoint(router, { identify: auth.identify });
  registerConnectorRoutes(router, { identify: auth.identify });
  if (typeof agentOp === 'function') for (const spec of connectorOps()) agentOp(spec);
}
