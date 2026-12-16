// 单文件公网直链：给只认 URL 的外部服务（生图 / 生视频平台的参考图、webhook、云端转码）发一个文件，用完撤掉。
// 薄封装 routes/share.mjs 的 /api/share、/api/share/list、/api/share/revoke；路径守卫、计次、过期都在那边。
// 文件只能是调用者自己工作区里的（成员 = 自己的文件夹）；ws 换根与 files.* 同一套授权。

import { defineOp, OpError } from '../registry.mjs';
import { internalRequest, routeError } from '../internal.mjs';

const NEED = ['plugin:share'];
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

defineOp({
  name: 'files.share_link', title: '把一个文件发成公网直链',
  desc: `把工作空间里的一个文件发成公网直链 /s/<token>：拿到链接的任何人不用登录就能下载，链接直接回文件字节（正确的 Content-Type / Content-Length / Content-Disposition，支持 Range），适合交给只认 URL 的外部服务。
这是把文件公开到外网的动作：调用前先跟用户确认发哪个文件、有效多久。用完（外部服务已经取走）就用 files.share_revoke 撤掉。
ttl 是秒，缺省 3600（1 小时），最短 60，最长 30 天；maxDownloads 限取件次数（不带 Range 或从第 0 字节起的请求算一次，之后 30 分钟内同一取件方的续段 Range 不另算），用完即失效。
password 设了以后，浏览器打开先出密码页；程序取件用 HTTP Basic（用户名随意、口令 = 密码）。
返回 { url, path, token, expiresAt, size, mime, maxDownloads?, locked }；url 要服务器配了公网地址才有，否则只有 path。`,
  access: 'danger', need: NEED,
  params: {
    path: { type: 'string', required: true, desc: '相对工作空间根的文件路径（不能是文件夹）' },
    ttl: { type: 'integer', min: 60, max: 30 * 24 * 3600, default: 3600, desc: '有效期（秒）' },
    maxDownloads: { type: 'integer', min: 1, max: 100, desc: '最多取几次，取完即失效（不填 = 到期前不限）' },
    password: { type: 'string', max: 64, desc: '可选的分享密码' },
    inline: { type: 'boolean', desc: 'true = 浏览器里直接打开；false = 一律作为附件下载；不填按文件类型（图片、视频、PDF、文本直接打开）' },
    ws: { type: 'string', desc: '可选：换一个根目录（绝对路径，须是你有权访问的项目目录；只给有命令行的身份）' },
  },
  example: { path: 'out/ref.png', ttl: 600, maxDownloads: 2 },
  handler: async (ctx, args, env) => {
    const rel = norm(args.path);
    if (!rel) throw new OpError('bad_args', '缺少文件路径');
    const body = {
      path: rel, ttlSeconds: args.ttl,
      ...(args.maxDownloads != null ? { maxDownloads: args.maxDownloads } : {}),
      ...(args.password ? { password: args.password } : {}),
      ...(typeof args.inline === 'boolean' ? { inline: args.inline } : {}),
      ...(args.ws ? { ws: args.ws } : {}),
    };
    const r = await internalRequest(env.identity, 'POST', '/api/share', body, { timeoutMs: 30_000 });
    if (r.status !== 200 || !r.json?.ok) {
      const msg = routeError(r);
      if (r.status === 404) throw new OpError('not_found', '分享：文件不存在');
      if (r.status === 403) throw new OpError('forbidden', '分享：' + (msg === 'forbidden' ? '没有权限（越界或系统目录）' : msg));
      if (r.status === 400 || r.status === 413) throw new OpError('bad_args', '分享：' + msg);
      throw new OpError('failed', '分享：' + msg);
    }
    const j = r.json;
    return {
      url: j.url || null, path: j.path, token: j.token, expiresAt: j.expiresAt, size: j.size, mime: j.mime,
      ...(j.maxDownloads ? { maxDownloads: j.maxDownloads } : {}), locked: !!j.locked,
      ...(j.url ? {} : { note: '这台服务器没配公网地址，只有相对路径 path；外部服务要完整网址' }),
    };
  },
});

defineOp({
  name: 'files.share_list', title: '列出自己发出的分享链接',
  desc: '自己发出、还没到期的公开链接：kind=file 是单文件直链 /s/（带 size、mime、hits，限次数的还有 downloads / maxDownloads），kind=space 是工作空间里「分享链接」做的只读分享空间 /w/（带 count、bytes）。新的在前。',
  need: NEED,
  params: {},
  handler: async (ctx, args, env) => {
    const r = await internalRequest(env.identity, 'GET', '/api/share/list');
    if (r.status !== 200 || !r.json) throw new OpError('failed', '列分享链接：' + routeError(r));
    return { links: (r.json.links || []).map(({ owner, ...x }) => x) };
  },
});

defineOp({
  name: 'files.share_revoke', title: '撤销一条分享链接',
  desc: '按 token 作废自己发出的一条公开链接（/s/ 直链或 /w/ 分享空间都行），之后打开即 404。token 从 files.share_link 的返回或 files.share_list 拿。',
  access: 'write', need: NEED,
  params: { token: { type: 'string', required: true, max: 64 } },
  handler: async (ctx, args, env) => {
    const r = await internalRequest(env.identity, 'POST', '/api/share/revoke', { token: String(args.token).trim() });
    if (r.status === 404) throw new OpError('not_found', '未找到该链接（已过期、已撤销，或并非由你创建）');
    if (r.status !== 200 || !r.json?.ok) throw new OpError('failed', '撤销：' + routeError(r));
    return { token: r.json.token, kind: r.json.kind, revoked: true };
  },
});
