// Loopback-only bridge from Codex's stdio MCP child into the in-process browser
// pool. The opaque capability binds the child to one authorized workspace; no
// account token or filesystem path is exposed to the model-facing tool server.
// 令牌绑着线程 id 时浏览器按会话取那一份（与工作区浏览器面板带 session=<线程 id> 落在同一把键上）；
// Codex 只对主机身份开放，属主就是主机。
import { readBody } from '@bridge/core/runtime/body.mjs';
import { resolveBrowserCap } from '../runtime/codex-browser-caps.mjs';
import { runBrowserAction } from '@bridge/core/runtime/browser-actions.mjs';
import { poolRef, cleanSessionId, HOST_OWNER } from '@bridge/core/runtime/principal.mjs';

const loopback = (address = '') => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

async function handle(req, res) {
  if (!loopback(req.socket?.remoteAddress || '')) { res.writeHead(403); res.end('forbidden'); return; }
  let body; try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
  const cap = resolveBrowserCap(body.cap);
  if (!cap) { res.writeHead(403); res.end('invalid capability'); return; }
  const session = cleanSessionId(cap.session);
  const result = await runBrowserAction(session ? poolRef(HOST_OWNER, cap.ws, session) : cap.ws, body.args || {});
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(result));
}

export function registerCodexBrowserRoutes(router) {
  router.on('POST', '/api/internal/codex-browser', handle);
}

