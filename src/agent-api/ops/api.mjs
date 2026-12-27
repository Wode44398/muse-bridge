// 通用接口（2026-12-13，维护者：「不要再有不能操作的 bridge 内容」）。
//
// 界面上能做的每件事最后都落到一个 /api/* 路由上。专用操作（files.*、collab.*……）覆盖的是常用的那部分；没覆盖到的
//（号池、用户与邀请、设备与端口转发、各分页的设置、壁纸……），agent 用 api.routes 找到路由和登记它的那一行代码，
// 读几行就知道参数，再用 api.get / api.call 以调用者本人的身份去调。
//
// 走 internalRequest：身份挂在 INTERNAL_IDENTITY 上（网络伪造不了），路由自己的鉴权、额度、路径守卫、审批照常生效——
// 调用者在界面上做不了的，这里也做不了；主机管理员的进程内请求同样算控制台的管理员凭据（auth.mjs adminCredential）。
// 会话里调时带上 x-bridge-actor（同 files.*），改共用记忆的回执记到那个会话名下。

import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { internalRequest, internalRouter, routeError } from '../internal.mjs';
import { sessionCaller } from '../caller-origin.mjs';

defineGroup('api', '通用接口',
  '专用操作没覆盖到的 bridge 功能：api.routes 列出全部 /api 路由（带登记它的代码位置），api.get / api.call 以你本人的身份调任意一条。界面上能做的，这里都能做。');

// 路由分组（目录里给每条一个中文归属，方便按功能找）。按前缀最长匹配。
const ROUTE_GROUPS = [
  ['/api/admin/claude-account', '服务器管理 · Claude 订阅账号池'],
  ['/api/admin/user', '服务器管理 · 用户'],
  ['/api/admin/invite', '服务器管理 · 邀请码'],
  ['/api/admin/public-access', '服务器管理 · 公网访问'],
  ['/api/admin/public-lines', '服务器管理 · 公网线路'],
  ['/api/admin/', '服务器管理'],
  ['/api/claude/dispatch', '子 agent 调用策略'],
  ['/api/claude/providers', 'Claude · 模型服务（自定义 API）'],
  ['/api/claude/settings', 'Claude · 设置'],
  ['/api/claude/browser', 'Claude · 内置浏览器'],
  ['/api/claude/term', 'Claude · 共享终端'],
  ['/api/claude/', 'Claude 分页'],
  ['/api/codex/pool', 'Codex · 账号池'],
  ['/api/codex/', 'Codex 分页'],
  ['/api/agy/pool', 'Antigravity · 账号池'],
  ['/api/agy/', 'Antigravity 分页'],
  ['/api/harness/', 'dimensio'],
  ['/api/studio/', 'Media Studio'],
  ['/api/vertex/', 'Media Studio · 生成'],
  ['/api/model-hub', '模型中心'],
  ['/api/collab/', '跨 agent 协作'],
  ['/api/devices', '设备与端口转发'],
  ['/api/files', '文件'],
  ['/api/file', '文件'],
  ['/api/plugins', '插件'],
  ['/api/plugin/', '插件'],
  ['/api/modules', '分页扩展'],
  ['/api/extensions', '扩展中心'],
  ['/api/my-extensions', '扩展中心'],
  ['/api/routines', '定时任务'],
  ['/api/connector', 'Bridge 连接器'],
  ['/api/mcp-oauth', '连接器授权（MCP OAuth）'],
  ['/api/share', '分享链接'],
  ['/api/agent-keys', 'agent 密钥'],
  ['/api/me', '我的账号'],
  ['/api/pair', '扫码配对'],
  ['/api/app', '客户端与更新'],
  ['/api/phone', '手机操控'],
  ['/api/feedback', '反馈'],
  ['/api/palette', '命令面板'],
  ['/api/memory', '记忆'],
  ['/api/session', '会话'],
  ['/api/sessions', '会话'],
  ['/api/chat', '对话'],
  ['/api/harness', 'dimensio'],
].sort((a, b) => b[0].length - a[0].length);
const groupOf = (p) => (ROUTE_GROUPS.find(([pre]) => p === pre || p.startsWith(pre)) || [null, '其他'])[1];

// 登录凭据的收发不是「bridge 的内容」：进程内调 /api/login 会替主机铸一张管理员会话，没有意义也不该留着
const NOT_HERE = new Map([
  ['/api/login', '登录 / 登出是给浏览器收发凭据的，你已经是以本人身份在调，不需要'],
  ['/api/logout', '登录 / 登出是给浏览器收发凭据的，你已经是以本人身份在调，不需要'],
]);

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const TEXTY = /^(text\/|application\/(json|[a-z.+-]*\+json|xml|[a-z.+-]*\+xml|javascript|x-javascript|x-ndjson|yaml|x-yaml|toml|x-www-form-urlencoded)\b)/i;

function targetOf(rawPath, query) {
  const p = String(rawPath || '').trim();
  if (!p.startsWith('/')) throw new OpError('bad_args', 'path 要以 /api/ 开头', { hint: '用 api.routes 查有哪些路由' });
  let u;
  try { u = new URL(p, 'http://bridge.local'); } catch { throw new OpError('bad_args', 'path 不是合法的路径'); }
  if (!u.pathname.startsWith('/api/')) throw new OpError('bad_args', '只能调 /api/ 下的路由（规范化后是 ' + u.pathname + '）', { hint: '用 api.routes 查有哪些路由' });
  if (NOT_HERE.has(u.pathname)) throw new OpError('bad_args', NOT_HERE.get(u.pathname));
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  }
  return u.pathname + u.search;
}

function actorHeaders(ctx, env) {
  let me = null;
  try { me = sessionCaller(ctx, env); } catch { me = null; }
  return me ? { 'x-bridge-actor': `${me.agent}:${me.sid}` } : {};
}

const clip = (s, n) => (s.length > n ? { text: s.slice(0, n), truncated: true, chars: s.length } : { text: s });

async function run(ctx, env, { method, path, query, body, timeoutMs, maxChars, events }) {
  const url = targetOf(path, query);
  const maxEvents = events || 50;
  let seen = 0;
  const noBody = method === 'GET' || (method === 'DELETE' && body === undefined);
  const r = await internalRequest(env.identity, method, url, noBody ? null : (body === undefined ? {} : body), {
    headers: actorHeaders(ctx, env),
    timeoutMs,
    until: () => (++seen >= maxEvents),
  });
  const ctype = String(r.headers['content-type'] || '');
  const out = { method, path: url, status: r.status, ok: r.status >= 200 && r.status < 300, contentType: ctype || undefined };
  if (r.sse) {
    // 流式路由：收到 events 条或到 timeoutMs 就返回，摘掉订阅（不打断路由自己那一轮）
    try { r.res.detach(); } catch {}
    out.stream = true;
    out.events = r.events.slice(0, maxEvents);
    if (r.events.length > maxEvents) out.moreEvents = r.events.length - maxEvents;
    if (r.timedOut) out.note = `到 ${timeoutMs} 毫秒还在推送，只收了这些；要更多就调大 events 或 timeoutMs`;
    return out;
  }
  if (r.timedOut) {
    try { r.res.detach(); } catch {}
    out.timedOut = true;
    out.note = `到 ${timeoutMs} 毫秒还没回完，路由仍在后台跑（没有打断它）；需要结果就调大 timeoutMs 再查`;
  }
  if (r.overflow) out.note = (out.note ? out.note + '；' : '') + '回应超过 8MB，只收了前面一段';
  const buf = r.res && typeof r.res.body === 'function' ? r.res.body() : Buffer.alloc(0);
  if (!buf.length) return out;
  if (ctype && !TEXTY.test(ctype)) {
    out.binary = true;
    out.bytes = buf.length;
    out.note = (out.note ? out.note + '；' : '') + '二进制内容不在这里展开：文件用 files.read，或把它存进工作空间再看';
    return out;
  }
  const text = buf.toString('utf8');
  if (r.json != null && text.length <= maxChars) out.json = r.json;
  else Object.assign(out, clip(text, maxChars));
  if (!out.ok && out.json == null) out.error = routeError(r);
  return out;
}

defineOp({
  name: 'api.routes', title: '列出 bridge 的全部接口路由',
  desc: [
    '界面上的每个功能最后都落到一个 /api 路由上。专用操作没覆盖到的事（账号池、用户与邀请、设备与端口转发、各分页的设置、壁纸、Codex / Antigravity 的项目与账号……），',
    '先用它找路由：每条 { methods, path, group（归属的功能区）, src（登记这条路由的代码位置「文件:行号」，路径相对 bridge 服务端目录）, prefix?（前缀路由，下面所有路径都归它）}。',
    '参数怎么写：读 src 指的那几行处理函数（有读文件权限时直接读；bridge 服务端目录见 whoami / 手册），或者先空调一次看它回的错误。',
    'q 按路径、归属、代码位置模糊筛（空格分隔多个词，全中才算）；prefix 只看某个前缀下的。只列 /api/ 下的。调用用 api.get（只读）/ api.call（会改东西）。',
  ].join(''),
  params: {
    q: { type: 'string', max: 200, desc: '关键词，空格分隔，全中才算（如「codex pool」「wallpaper」「服务器管理 用户」）' },
    prefix: { type: 'string', max: 200, desc: '只看这个前缀下的，如 /api/admin/' },
    limit: { type: 'integer', min: 1, max: 2000, default: 300, desc: '最多几条' },
  },
  returns: '{ total, routes: [{ methods, path, group, src, prefix? }], more? }',
  example: { q: 'codex pool' },
  handler: async (ctx, args) => {
    const router = internalRouter();
    if (!router || typeof router.catalog !== 'function') throw new OpError('unavailable', '路由表还没就绪，稍后再试');
    const words = String(args.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const pre = String(args.prefix || '').trim();
    const seen = new Set();
    let rows = router.catalog()
      .filter((r) => r.path.startsWith('/api/'))
      .map((r) => ({ methods: r.methods, path: r.path, group: groupOf(r.path), src: r.src || '', ...(r.prefix ? { prefix: true } : {}) }))
      .filter((r) => { const k = r.methods.join(',') + ' ' + r.path; if (seen.has(k)) return false; seen.add(k); return true; });
    if (pre) rows = rows.filter((r) => r.path.startsWith(pre));
    if (words.length) rows = rows.filter((r) => { const hay = (r.path + ' ' + r.group + ' ' + r.src).toLowerCase(); return words.every((w) => hay.includes(w)); });
    rows.sort((a, b) => a.path.localeCompare(b.path) || a.methods.join().localeCompare(b.methods.join()));
    const total = rows.length;
    return { total, routes: rows.slice(0, args.limit), ...(total > args.limit ? { more: total - args.limit } : {}) };
  },
});

const COMMON = {
  path: { type: 'string', required: true, max: 2000, desc: '路由路径，以 /api/ 开头，可带 ?查询串（如 /api/codex/pool）' },
  query: { type: 'object', desc: '查询参数 { 名: 值 }，会并进 path 的查询串（值是对象时转成 JSON）' },
  timeoutMs: { type: 'integer', min: 1000, max: 600000, default: 30000, desc: '最多等多久（毫秒）。到点就返回已收到的，路由本身不会被打断' },
  maxChars: { type: 'integer', min: 1000, max: 2000000, default: 60000, desc: '正文最多回多少字，超了截断（JSON 截断后按文本给）' },
  events: { type: 'integer', min: 1, max: 2000, default: 50, desc: '流式（SSE）路由最多收几条事件就返回' },
};
const RETURNS = '{ method, path, status, ok, contentType, json? | text?（truncated, chars）, binary?（bytes）, stream?（events, moreEvents）, timedOut?, note?, error? }';

defineOp({
  name: 'api.get', title: '读任意一条 bridge 接口',
  desc: '以你本人的身份发一次 GET（和你在界面上打开那一页时发的一样），原样回状态码与正文；不会因为状态码不是 2xx 而报错，看 status / ok / error。'
    + '路由和参数见 api.routes。有专用操作的（files.*、sessions.*、collab.* 等）优先用专用操作，回的东西更整齐。',
  params: COMMON,
  returns: RETURNS,
  example: { path: '/api/codex/pool' },
  handler: async (ctx, args, env) => run(ctx, env, { ...args, method: 'GET' }),
});

defineOp({
  name: 'api.call', title: '调任意一条 bridge 接口（会改东西）',
  desc: '以你本人的身份调一条 /api 路由（默认 POST，body 是 JSON），和你在界面上点那个按钮是同一个请求：鉴权、额度、路径守卫照常生效，界面上能做的这里都能做，界面上做不了的这里也做不了。'
    + '主机管理员身份还能调「服务器管理」的接口（/api/admin/*：用户、邀请码、额度、Claude 订阅账号池、公网访问、服务）。原样回状态码与正文，不因非 2xx 报错。'
    + '路由与参数见 api.routes（读 src 指的处理函数）。改设置、删东西、花钱、对外发消息这类事，先跟用户说清楚再做。',
  access: 'write',
  params: {
    method: { type: 'string', enum: METHODS, default: 'POST', desc: 'HTTP 方法' },
    ...COMMON,
    body: { type: 'any', desc: '请求体：对象 / 数组按 JSON 发，字符串原样发；GET 不带' },
  },
  returns: RETURNS,
  example: { method: 'POST', path: '/api/codex/pool/active', body: { id: '<账号 id>' } },
  handler: async (ctx, args, env) => run(ctx, env, args),
});
