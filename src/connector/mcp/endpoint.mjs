// 连接器的 MCP 端点 POST /mcp：claude.ai / Claude Desktop / 手机 App、ChatGPT、Cursor、Claude Code 这类远程 MCP 客户端从这里接进 bridge。
// 鉴权只认请求头里的 Bearer：
//   · bca_ 开头：OAuth 访问令牌（grants.mjs），身份与授权档来自那条授权；
//   · bak_ 开头：agent 密钥（设置 › Agent 接入 里生成的那种），给能自定义请求头的客户端直连用——主机的密钥按完全访问、成员的按 bridge 操作。
// 没带或无效 → 401 + WWW-Authenticate（resource_metadata 指向资源元数据，客户端据此走 OAuth）。Claude 只在 401 上认这个头。
// 每个请求现建一个 MCP Server（无状态）；工具目录与调用总闸在 catalog.mjs。

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';
import { readBody } from '../../runtime/body.mjs';
import { contextFor, identityFromReplayTag } from '../../runtime/identity.mjs';
import { touchAgentKey, AGENT_KEY_PREFIX } from '../../users.mjs';
import { connectorSettings } from '../settings.mjs';
import { resolveAccess, effectiveScope, TOKEN_PREFIX } from '../grants.mjs';
import { requestOrigin, wwwAuthenticate, MCP_PATH } from '../oauth/routes.mjs';
import { OneShotTransport } from './transport.mjs';
import { toolsFor, listShape, invokeTool } from './catalog.mjs';

const MAX_BODY = 16 * 1024 * 1024;

export const SERVER_INSTRUCTIONS = [
  '这是用户自己的 bridge：跑在他电脑上的 agent 工作台（Claude Code、Codex、Antigravity 等都在里面），经它能操作这台电脑、他的其他电脑、手机和 bridge 本身。',
  '每段对话开始先调 bridge_context：里面有工具怎么分工、哪些动作要用户在 bridge 里批准、用户的项目约定（CLAUDE.md）与记忆。',
  '多步重活、要跑很久的，用 delegate 交给 bridge 里的 Claude。',
].join('\n');

const bearer = (req) => { const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || '')); return m ? m[1].trim() : ''; };

/** 认请求：{ conn } 或 { status, error }。 */
export function authenticate(req, { identify }) {
  const tok = bearer(req);
  if (!tok) return { status: 401, error: '' };
  const settings = connectorSettings();
  if (tok.startsWith(TOKEN_PREFIX.access)) {
    const g = resolveAccess(tok);
    if (!g) return { status: 401, error: 'invalid_token' };
    const identity = identityFromReplayTag(g.owner);
    if (!identity) return { status: 401, error: 'invalid_token' };
    const ctx = contextFor(identity);
    ctx.agentCaller = 'api';
    const client = g.clientHost || g.clientName || 'OAuth 客户端';
    return { conn: { ctx, identity, owner: ctx.key, scope: effectiveScope(g, settings), grant: { ...g }, client, settings, origin: requestOrigin(req) } };
  }
  if (tok.startsWith(AGENT_KEY_PREFIX)) {
    const id = identify({ method: 'POST', url: MCP_PATH, headers: { authorization: 'Bearer ' + tok }, socket: req.socket });
    if (!id || (id.kind !== 'admin' && id.kind !== 'user')) return { status: 401, error: 'invalid_token' };
    const key = touchAgentKey(tok);
    if (!key) return { status: 401, error: 'invalid_token' };
    const ctx = contextFor(id);
    ctx.agentCaller = 'api';
    const scope = ctx.kind === 'admin' && settings.allowFull !== false ? 'full' : 'bridge';
    return { conn: { ctx, identity: id, owner: ctx.key, scope, grant: { id: 'key:' + key.id, clientName: key.label, via: 'key', device: '' }, client: `密钥「${key.label}」`, settings, origin: requestOrigin(req) } };
  }
  return { status: 401, error: 'invalid_token' };
}

function unauthorized(req, res, error) {
  const origin = requestOrigin(req);
  res.writeHead(401, {
    'Content-Type': 'application/json; charset=utf-8',
    'WWW-Authenticate': wwwAuthenticate(origin, error ? { error, desc: 'The access token is invalid or expired' } : {}),
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ error: error || 'unauthorized', error_description: '需要授权：在客户端里连接这个 bridge（OAuth），或在请求头带 Authorization: Bearer <agent 密钥>' }));
}

const rpcError = (res, status, code, message) => {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
};

export function buildServer(conn) {
  const server = new Server(
    { name: 'bridge', title: 'bridge', version: '1.0.0' },
    { capabilities: { tools: { listChanged: false } }, instructions: SERVER_INSTRUCTIONS },
  );
  let specs = null;
  const getSpecs = () => (specs ||= toolsFor(conn));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listShape(conn, await getSpecs()) }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = String(request.params?.name || '');
    const spec = (await getSpecs()).find((t) => t.name === name);
    if (!spec) {
      return { isError: true, content: [{ type: 'text', text: `没有工具「${name}」（或这次授权没有它：${conn.scope === 'full' ? '对应功能可能关着或设备不在线' : '只给了 bridge 操作'}）。` }] };
    }
    return invokeTool(conn, spec, request.params?.arguments || {}, { signal: extra?.signal || null });
  });
  return server;
}

export function registerMcpEndpoint(router, { identify }) {
  const handle = async (req, res) => {
    const auth = authenticate(req, { identify });
    if (!auth.conn) return unauthorized(req, res, auth.error);
    const conn = auth.conn;
    if (!conn.settings.enabled) return rpcError(res, 403, -32001, 'bridge 连接器在这台服务器上关着（设置 › Agent 接入 › MCP 接入）');
    const pv = req.headers['mcp-protocol-version'];
    if (pv && !SUPPORTED_PROTOCOL_VERSIONS.includes(String(pv))) return rpcError(res, 400, -32600, 'Unsupported MCP-Protocol-Version: ' + pv);
    let body;
    try { body = JSON.parse((await readBody(req, MAX_BODY)) || 'null'); } catch { return rpcError(res, 400, -32700, 'Parse error'); }
    const batch = Array.isArray(body);
    const messages = batch ? body : [body];
    if (!messages.length || messages.some((m) => !m || typeof m !== 'object' || m.jsonrpc !== '2.0')) return rpcError(res, 400, -32600, 'Invalid Request');
    const accept = String(req.headers.accept || '');
    const sse = accept.includes('text/event-stream');
    const server = buildServer(conn);
    const transport = new OneShotTransport(res, { sse, batch });
    res.on('close', () => { server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      transport.begin(messages);
    } catch (e) {
      console.warn('[connector] MCP 请求处理出错：', e?.message || e);
      if (!res.headersSent) rpcError(res, 500, -32603, 'Internal error');
    }
  };
  const getOrDelete = (req, res) => {
    const auth = authenticate(req, { identify });
    if (!auth.conn) return unauthorized(req, res, auth.error);
    // 无状态：没有服务端推送的长连接，也没有会话可删
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'text/plain' });
    res.end('Method Not Allowed');
  };
  for (const p of [MCP_PATH, MCP_PATH + '/']) {
    router.on('POST', p, handle);
    router.on(['GET', 'DELETE'], p, getOrDelete);
  }
}
