// 媒体生成（Media Studio 扩展）：图片、视频、语音、音乐。经扩展的旧 /api/vertex/* 转接路由——它们把请求转成 Studio 任务
// （开关、按人授权、成员的媒体 / 视频额度、参数按模型卡夹紧都在那儿）；没装扩展时这组操作对谁都不可用。
// 产物落在调用者自己的媒体目录（和 Media Studio 里生成的同一处，作品流里看得到）；saveTo 可顺手复制进工作空间。
// model 收裸模型 id（内置 Google 模型 id 照旧）或 '<服务 id>/<模型 id>'（Studio 里任一服务的模型，见 studio.md）。

import path from 'node:path';
import { existsSync, statSync, copyFileSync, mkdirSync } from 'node:fs';
import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { internalRequest, routeError } from '../internal.mjs';
import { fileFor } from '../../vertex-media.mjs';
import { safeJoin } from '../../runtime/http-file.mjs';
import { protectedTarget, uniquePath } from '../../routes/file-core.mjs';
import { agentMediaDeny, capVideoResolution } from '../../runtime/vertex-settings.mjs';
import { STUDIO_SETTINGS, STUDIO_SETTING_GROUPS } from '../../config/studio-settings.mjs';

defineGroup('media', '媒体生成', '图片 / 视频 / 语音 / 音乐（Media Studio 扩展，模型与参数见手册 studio 章）。');

const SAVE_TO = { type: 'string', desc: '可选：生成后复制进工作空间的路径（文件夹以 / 结尾则用原文件名放进去）' };
const REF = { type: 'string', desc: '可选：参考图——服务器上的绝对路径，须在你的上传目录或工作空间里' };

// 设置 › Media Studio：这个调用方（同机实例按自报名，其余算外部 agent）能不能生成这种媒体。
// 没标来源的（内部调用）按外部 agent 算。不能 → 目录里标不可用、执行时拒，原因照实说。
const deny = (kind) => (ctx) => agentMediaDeny(ctx && ctx.agentCaller ? String(ctx.agentCaller) : 'api', kind);

// 满载、队列已满与次数用完都是 429，处理办法不同：先认路由给的 code，没有才看状态码
const BY_CODE = { busy: 'busy', queue_full: 'queue_full', quota: 'quota', unavailable: 'unavailable', idempotency_conflict: 'conflict' };
const BY_STATUS = { 400: 'bad_args', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 429: 'quota', 503: 'unavailable' };
// 路由明说没受理（accepted: false）时把能不能重试、多久后重试写进 hint 与 data；查询类的 503 没有这个字段，
// 那个任务可能早就受理了，不能说成没受理。studio.* 也用它（ops/studio.mjs）
export function httpFail(r, what) {
  const j = r.json || {}, message = what + '：' + routeError(r);
  const code = BY_CODE[j.code] || BY_STATUS[r.status] || 'failed';
  if (j.accepted !== false) throw new OpError(code, message);
  const hint = /未受理/.test(message) ? ''
    : j.retryAfter ? `本次未受理、未扣费，约 ${j.retryAfter} 秒后可重试`
      : code === 'quota' ? '本次未受理、未扣费；次数恢复前重试无效' : '本次未受理、未扣费';
  throw new OpError(code, message, { hint, data: {
    accepted: false, ...(j.code !== code ? { reason: j.code } : {}), ...(j.retryAfter ? { retryAfter: j.retryAfter } : {}), ...(j.capacity ? { capacity: j.capacity } : {}),
  } });
}

// 作品 → { id, kind, url, serverPath, savedTo? }；studio.generate 也用它（ops/studio.mjs）
export function deliver(ctx, env, id, kind, saveTo) {
  const file = fileFor(id, ctx.media);
  const out = { id, kind, url: (env.origin || '') + '/api/vertex/media?id=' + encodeURIComponent(id), ...(file ? { serverPath: file } : {}) };
  if (saveTo && file) {
    const raw = String(saveTo).replace(/\\/g, '/');
    let dest = safeJoin(ctx.cwd, raw.replace(/\/+$/, ''));
    if (!dest || protectedTarget(ctx.cwd, dest, ctx)) throw new OpError('forbidden', 'saveTo 越界或指向系统目录');
    const asDir = raw.endsWith('/') || (existsSync(dest) && statSync(dest).isDirectory());
    if (asDir) { mkdirSync(dest, { recursive: true }); dest = path.join(dest, path.basename(file)); }
    else mkdirSync(path.dirname(dest), { recursive: true });
    dest = uniquePath(dest);
    copyFileSync(file, dest);
    out.savedTo = path.relative(path.resolve(ctx.cwd), dest).split(path.sep).join('/');
  }
  return out;
}

async function jsonGen(ctx, env, url, body, kind, what, saveTo) {
  const r = await internalRequest(env.identity, 'POST', url, body, { timeoutMs: 300_000 });
  if (r.status !== 200 || !r.json) httpFail(r, what);
  if (!r.json.ok) throw new OpError('failed', r.json.error || what + '失败');
  return deliver(ctx, env, r.json.id, kind, saveTo);
}

async function sseGen(ctx, env, url, body, kind, doneType, what, saveTo) {
  const r = await internalRequest(env.identity, 'POST', url, body, { timeoutMs: 15 * 60_000 });
  if (!r.sse) httpFail(r, what);
  const done = r.events.find((ev) => ev.type === doneType);
  const err = r.events.find((ev) => ev.type === 'error');
  if (!done) throw new OpError(r.timedOut ? 'timeout' : 'failed', (err && err.message) || (r.timedOut ? what + '超时' : what + '失败'));
  return deliver(ctx, env, done.id, kind, saveTo);
}

defineOp({
  name: 'media.image', title: '生成图片',
  desc: '文生图（给 image 则按参考图改）。几秒到几十秒。不填的参数走智能默认。',
  access: 'write', slow: true, need: ['agent:studio'], deny: deny('image'),
  params: {
    prompt: { type: 'string', required: true, max: 8000, desc: '画面描述：主体、场景、风格、光线、镜头' },
    model: { type: 'string', desc: '图像模型：裸 id 或 <服务>/<模型>（见手册 studio 章）；不填用 Studio 的默认' },
    aspectRatio: { type: 'string', desc: '比例，如 1:1、16:9、9:16、4:3' },
    imageSize: { type: 'string', desc: '1K / 2K / 4K（按模型夹紧）' },
    thinkingLevel: { type: 'string', desc: '思考档（只有部分模型支持）' },
    useSearch: { type: 'boolean', desc: '联网搜索增强（真实世界的人物 / 地标 / 新事物）' },
    useImageSearch: { type: 'boolean', desc: '图片搜索增强（部分模型）' },
    image: REF, saveTo: SAVE_TO,
  },
  example: { prompt: '雨夜的上海外滩，霓虹倒影，电影感，35mm', aspectRatio: '16:9', saveTo: 'images/' },
  handler: async (ctx, args, env) => {
    const { saveTo, ...body } = args;
    return jsonGen(ctx, env, '/api/vertex/image', body, 'image', '生成图片', saveTo);
  },
});

defineOp({
  name: 'media.video', title: '生成视频',
  desc: '文生视频（给 image 则以它为首帧）。约 1–3 分钟、按秒计费——用户没明确要视频时先确认。',
  access: 'danger', slow: true, need: ['agent:studio'], deny: deny('video'),
  params: {
    prompt: { type: 'string', required: true, max: 8000, desc: '画面 + 运动 + 镜头语言（推拉摇移、景别）' },
    model: { type: 'string' },
    aspectRatio: { type: 'string', desc: '16:9 / 9:16' },
    resolution: { type: 'string', desc: '720p / 1080p / 4k（按模型夹紧）' },
    durationSeconds: { type: 'integer', min: 1, max: 10 },
    generateAudio: { type: 'boolean', desc: '带声音' },
    negativePrompt: { type: 'string', max: 500 },
    image: REF, saveTo: SAVE_TO,
  },
  handler: async (ctx, args, env) => {
    const { saveTo, image, ...body } = args;
    if (image) { body.image = image; body.task = 'i2v'; }
    if (body.resolution) body.resolution = capVideoResolution(body.resolution);   // 管理员的分辨率上限
    return sseGen(ctx, env, '/api/vertex/video', body, 'video', 'video', '生成视频', saveTo);
  },
});

defineOp({
  name: 'media.speech', title: '文字转语音',
  desc: '把一段文字读成语音（几秒）。',
  access: 'write', slow: true, need: ['agent:studio'], deny: deny('speech'),
  params: {
    text: { type: 'string', required: true, max: 8000 },
    voice: { type: 'string', desc: '音色名（见手册 studio 章）' },
    style: { type: 'string', max: 120, desc: '语气 / 风格提示，如「温柔地」「新闻播报」' },
    model: { type: 'string' },
    saveTo: SAVE_TO,
  },
  handler: async (ctx, args, env) => {
    const { saveTo, ...body } = args;
    return jsonGen(ctx, env, '/api/vertex/tts', body, 'speech', '生成语音', saveTo);
  },
});

defineOp({
  name: 'media.music', title: '生成音乐',
  desc: '按风格描述生成一段音乐（约 1–2 分钟出结果、按次计费——用户没明确要时先确认）。',
  access: 'danger', slow: true, need: ['agent:studio'], deny: deny('music'),
  params: {
    prompt: { type: 'string', required: true, max: 4000, desc: '风格 + 乐器 + 情绪 + 节奏（英文更准）' },
    negativePrompt: { type: 'string', max: 500, desc: '不要什么（部分模型生效）' },
    model: { type: 'string' },
    saveTo: SAVE_TO,
  },
  handler: async (ctx, args, env) => {
    const { saveTo, ...body } = args;
    return sseGen(ctx, env, '/api/vertex/music', body, 'music', 'music', '生成音乐', saveTo);
  },
});

// —— 设置 › Media Studio 的主机级开关：别的 agent 能不能生成、能生成什么、视频分辨率上限、内容安全过滤、默认模型与存储 ——
// 经进程内请求走扩展的 /api/studio/settings（校验、落盘都在那儿）。同机实例（dimensio 等）不能改：
// 别让 agent 自己给自己开生成媒体的口子。键名与以前（Gemini 设置页时期）一样，老调用照旧能用。
const SX_GROUP = Object.fromEntries(STUDIO_SETTING_GROUPS.map((g) => [g.id, g.label]));
const sxView = (values) => STUDIO_SETTINGS.map((d) => ({
  key: d.key, group: SX_GROUP[d.group] || d.group, label: d.label, ...(d.desc ? { desc: d.desc } : {}), type: d.type,
  value: values?.[d.key], default: d.default, ...(d.type === 'int' ? { min: d.min, max: d.max } : {}),
  ...(d.options ? { options: d.options.map((v, i) => ({ value: v, label: (d.optionLabels || [])[i] || v })) } : {}),
  ...(d.dependsOn ? { dependsOn: d.dependsOn } : {}), ...(d.agent ? { onlyWithAgent: d.agent } : {}),
}));

defineOp({
  name: 'media.settings', title: '看 Media Studio 的设置',
  desc: '设置 › Media Studio 上的主机级开关：claudeMedia / claudeProactive（Claude 能不能生成、要不要主动生成）、dimensioMedia、codexMedia、agyMedia、apiMedia（外部 agent）、'
    + 'agentImage / agentSpeech / agentMusic / agentVideo（agent 能生成哪几种）、agentVideoMaxRes（agent 生成视频的分辨率上限）、safety*（内容安全过滤四类）、'
    + 'defaults（每种媒体的默认 { provider, model }）、autoSave / saveDir（在 Studio 里生成的作品自动存进工作空间的哪个文件夹）、'
    + 'maxActive / memberMaxActive（管理员 / 成员每个账号同时进行的任务总数）、maxImage / maxVideo / maxSpeech / maxMusic（各种类的上限，0 = 不单独限制，合计仍不超过总数）、maxQueued（每个账号可等待的任务数，默认 0 = 不排队，满了直接拒绝）。'
    + '只管 agent 自己调用（默认模型、存储与并发除外），用户在 Media Studio 里手动生成不受开关影响。',
  need: ['agent:studio', 'server.manage'],
  handler: async (ctx, args, env) => {
    const r = await internalRequest(env.identity, 'GET', '/api/studio/settings');
    if (r.status !== 200 || !r.json?.ok) httpFail(r, '读取 Media Studio 设置');
    return { settings: sxView(r.json.host?.values || r.json.effective) };
  },
});

defineOp({
  name: 'media.settings_set', title: '改 Media Studio 的设置',
  desc: 'values = { key: 新值 }，null = 恢复默认；key 与可选值见 media.settings，任一项不合法整批不改。即时生效：Claude 从下一条消息起按新值给工具。只在用户要你改时改。',
  access: 'write', need: ['agent:studio', 'server.manage'],
  params: { values: { type: 'object', required: true, desc: '{ key: 新值 }，null = 恢复默认' } },
  example: { values: { claudeProactive: false } },
  handler: async (ctx, args, env) => {
    const keys = Object.keys(args.values);
    if (!keys.length) throw new OpError('bad_args', 'values 是空的', { hint: '例：{ "claudeProactive": false }' });
    const before = await internalRequest(env.identity, 'GET', '/api/studio/settings');
    const r = await internalRequest(env.identity, 'POST', '/api/studio/settings', { scope: 'host', values: args.values });
    if (r.status !== 200 || !r.json?.ok) httpFail(r, '修改 Media Studio 设置');
    const was = before.json?.host?.values || {}, now = r.json.host?.values || {};
    const changed = keys.filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k])).map((k) => ({ key: k, from: was[k], to: now[k] }));
    return { changed, ...(changed.length ? {} : { note: '值和原来一样，没有改动' }) };
  },
});
