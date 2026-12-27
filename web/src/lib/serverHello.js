// 换服务器之前先问一声：那个地址上是不是 Bridge 服务器。新旧几套设置外壳共用。
// 不带登录信息去问：地址填错时，令牌不能送到别人的服务器上。答得上来才由调用方把地址写下来，填错时原来的连接不受影响。
export const HELLO_MS = 10_000;

/**
 * @param {string} origin 整理过的地址，不带末尾的斜杠
 * @param {{ fetch?: typeof fetch, ms?: number }} [o]
 * @returns {Promise<'ok' | 'lost' | 'other'>} lost：连不上，或隧道、代理报告服务器没在应答；other：有人应答，但不是 Bridge
 */
export async function askBridge(origin, { fetch: go = fetch, ms = HELLO_MS } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  let body = null, status = 0;
  try { const r = await go(origin + '/api/auth', { cache: 'no-store', credentials: 'omit', signal: ctl.signal }); status = r.status; body = await r.json().catch(() => null); }
  catch { return 'lost'; }
  finally { clearTimeout(timer); }
  // 没登录时回 401，但同样是一份带身份的 JSON；路由器、代理的页面给不出这个
  if (body && typeof body === 'object' && ('kind' in body || 'agents' in body)) return 'ok';
  return status >= 500 ? 'lost' : 'other';
}
