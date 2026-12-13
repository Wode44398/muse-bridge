// Tiny mini-router: register routes by method+path, dispatch on each request.
// Built for one-server-one-process use; no params, no regex paths — claude-bridge
// only ever uses exact paths and reads query/body itself.
//
// Supports a method as a single string OR an array of strings (so /api/attach can
// accept both GET and POST — a deliberate Cloudflare-tunnel workaround). Returns
// 404 for unmatched paths and 500 for handler exceptions; both honour
// `res.writableEnded` so a handler that already streamed (SSE) isn't double-written.
//
// 插件化（2026-10-26）：on / use / prefix 都返回撤销函数——插件停用时把它挂的路由与中间件原样摘掉
// （见 plugins/host.mjs 的 ctx.router）。中间件可带 order（小的先跑，缺省 0，同序按登记先后）：插件晚于核心
// 才启用，但预览子域这类 Host 接管必须排在 CORS 之前。prefix 路由只在精确路径都没命中时才看，最长前缀优先。

// 12-13：每条路由记下登记它的那一行（文件:行号），给 agent 的通用接口（agent-api/ops/api.mjs 的 api.routes）列目录时
// 指出处理函数在哪——agent 读那几行就知道参数。只在登记时取一次调用栈（启动时几百条，开销可忽略）。
const SELF = /[\\/]runtime[\\/]router\.mjs/;
function callerSite() {
  const stack = String(new Error().stack || '').split('\n').slice(1);
  for (const line of stack) {
    if (SELF.test(line) || /node:internal|plugins[\\/]host\.mjs/.test(line)) continue;
    const m = /\(?((?:file:\/\/\/)?[^()\s]+?):(\d+):\d+\)?\s*$/.exec(line.trim());
    if (!m) continue;
    let f = m[1].replace(/^file:\/\/\//, '');
    try { f = decodeURIComponent(f); } catch {}
    const i = f.replace(/\\/g, '/').search(/\/(src|modules|harness|plugins|bridge-plugins)\//);
    return (i >= 0 ? f.replace(/\\/g, '/').slice(i + 1) : f.replace(/\\/g, '/')) + ':' + m[2];
  }
  return '';
}

export function createRouter() {
  const routes = []; // { methods: Set<string>, path: string, handler: fn, src: '文件:行' }
  let prefixes = []; // { methods: Set<string> | null, prefix: string, handler: fn, src }
  // 中间件表每次改动都换一个新数组：dispatch 正在遍历旧表时有插件停用 / 启用，不会跳过或重复。
  let middleware = []; // { fn, order, seq }
  let seq = 0;

  return {
    use: (fn, { order = 0 } = {}) => {
      const m = { fn, order, seq: seq++ };
      middleware = [...middleware, m].sort((a, b) => a.order - b.order || a.seq - b.seq);
      return () => { middleware = middleware.filter((x) => x !== m); };
    },
    on: (method, path, handler) => {
      const methods = new Set(Array.isArray(method) ? method : [method]);
      const r = { methods, path, handler, src: callerSite() };
      routes.push(r);
      return () => { const i = routes.indexOf(r); if (i >= 0) routes.splice(i, 1); };
    },
    // 前缀路由：method 传 null / '*' 表示任意方法。
    prefix: (method, prefix, handler) => {
      const methods = method == null || method === '*' ? null : new Set(Array.isArray(method) ? method : [method]);
      const p = { methods, prefix, handler, src: callerSite() };
      prefixes = [...prefixes, p].sort((a, b) => b.prefix.length - a.prefix.length);
      return () => { prefixes = prefixes.filter((x) => x !== p); };
    },
    has: (method, path) => routes.some((x) => x.methods.has(method) && x.path === path),
    // 当前挂着的全部精确路由（插件管理与测试对拍用）
    list: () => routes.map((r) => ({ methods: [...r.methods], path: r.path })),
    // 带出处的全量目录（精确路由 + 前缀路由），给 api.routes 用
    catalog: () => [
      ...routes.map((r) => ({ methods: [...r.methods], path: r.path, src: r.src || '' })),
      ...prefixes.map((p) => ({ methods: p.methods ? [...p.methods] : ['*'], path: p.prefix, prefix: true, src: p.src || '' })),
    ],
    dispatch: async (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      try {
        for (const m of middleware) {
          const cont = await m.fn(req, res, url);
          if (cont === false) return;
        }
        const r = routes.find((x) => x.methods.has(req.method) && x.path === url.pathname)
          || prefixes.find((x) => (!x.methods || x.methods.has(req.method)) && url.pathname.startsWith(x.prefix));
        if (!r) {
          if (!res.writableEnded) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); }
          return;
        }
        await r.handler(req, res, url);
      } catch (e) {
        console.error('route error:', e);
        // 头已发出（处理到一半出错 / 客户端中途断开）就不能再写 500：再 writeHead 会抛 ERR_HTTP_HEADERS_SENT 成为 unhandledRejection
        if (res.headersSent) { if (!res.writableEnded) res.destroy(); }
        else if (!res.writableEnded && e && e.name === 'StoreUnreadableError') {
          // 账号数据文件读坏、写入被拦（runtime/system-store.mjs）：回 503 和原因，控制台能看出来；不带文件路径（注册等接口对外）
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: '账号数据文件读取失败，写入已暂停，本次操作未执行。请管理员查看服务端日志并修复该文件。' }));
        }
        else if (!res.writableEnded) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('internal error'); }
      }
    },
  };
}
