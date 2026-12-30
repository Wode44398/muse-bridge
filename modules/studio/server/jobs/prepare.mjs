// 生成请求的准备：认模型、收素材、套参数。只读不写——不建任务、不扣次数、不发请求，不合格直接抛（带 status）。
// 等待中的任务轮到时也在这里复查一遍（reopen）：排队期间服务、素材、权限都可能变了。

import path from 'node:path';
import { statSync } from 'node:fs';
import * as media from '@bridge/core/vertex-media.mjs';
import { ID_RE } from '@bridge/core/jsonfile.mjs';
import { safeJoin, withinRoot } from '@bridge/core/runtime/http-file.mjs';
import { protectedTarget } from '@bridge/core/routes/file-core.mjs';
import { contextFor, userIdentity, parseOwnerKey } from '@bridge/core/runtime/identity.mjs';
import { memberRules } from '@bridge/core/runtime/quota.mjs';
import { studioOwner, lookupOwner, closedReason, isManaged, HOST_OWNER, parseModelKey } from '../providers.mjs';
import { resolveAny, resolveKey, resolveUnlisted, defaultFor, BARE_HINT } from '../catalog.mjs';
import { normalizeWithOver } from '../model-config/overlay.mjs';
import { KINDS, needsRecipe } from '../presets.mjs';
import { checkCardInputs } from '../cards/inputs.mjs';
import { pinnedInput } from './pins.mjs';

export const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
export const KIND_LABEL = { image: '图像', video: '视频', speech: '配音', music: '音乐' };
// 裸 id 找不到时说清怎么写完整键；键找不到照旧
export const notFound = (k) => (parseModelKey(k) ? `找不到可用的模型「${k}」（服务被停用 / 删除，或模型关掉了）` : `找不到可用的模型「${k}」：没有哪个启用的服务列了这个模型，它也不是内置模型。${BARE_HINT}`);
// 件数：配方卡最多 64 张参考图 + 首尾帧 + 16 段音频 + 16 段视频 + 蒙版（recipe/normalize.mjs INPUT_CAP），每张卡另按自己的 max 卡
const MAX_INPUTS = 100;
// 总字节：素材整份读进内存发给模型（配方的 dataUrl 还要再转 base64），50 张照片 + 10 段音频要放得下，再大内存吃不消
const MAX_INPUT_BYTES = 200_000_000;
const MAX_INPUT_MB = Math.round(MAX_INPUT_BYTES / 1_000_000);
// mask（蒙版）也是任务素材：收不收看卡上的 inputs.mask（checkInputs）；这里只管认不认这个角色名
export const ROLES = ['edit', 'ref', 'first', 'last', 'audio', 'video', 'mask', 'song'];
const IMAGE_ROLES = new Set(['edit', 'ref', 'first', 'last', 'mask']);

// 没有请求在手里时（服务重启、轮到等待中的任务），用这个 owner 的身份造上下文；造不出来（账号停用、删了）回 null。
// lent：管理员代成员发起的，照旧按代发算——只用服务器共享的服务，不计成员的额度
export function ownerCtx(owner, lent = false) {
  if (owner === HOST_OWNER) return contextFor({ kind: 'admin', user: null });
  const p = parseOwnerKey(owner);
  const id = p && p.kind === 'user' ? userIdentity(p.id) : null;
  const ctx = id ? contextFor(lent ? { ...id, actor: 'admin' } : id) : null;
  return ctx && studioOwner(ctx) === owner ? ctx : null;
}

// upload 素材 → { abs, rel }；越界 = null。收两种写法：uploads 相对路径（前端现在发的），或者落在本人 uploads 里的
// 绝对路径（/api/upload、/api/files/to-upload 回的就是绝对路径，旧前端原样塞了进来）。绝对路径不能交给 safeJoin——
// 它会去掉盘符再拼到 uploads 下面，变成 uploads/Users/…/uploads/x.jpg，于是所有本机上传都报「素材文件不存在」。
export function uploadFile(ctx, upload) {
  const raw = String(upload || '').trim();
  if (!raw || !ctx?.uploads) return null;
  const base = path.resolve(ctx.uploads);
  const abs = path.isAbsolute(raw) || path.win32.isAbsolute(raw)
    ? (withinRoot(base, path.resolve(raw)) ? path.resolve(raw) : null)
    : safeJoin(base, raw.replace(/\\/g, '/'));
  if (!abs || abs === base) return null;
  return { abs, rel: path.relative(base, abs).split(path.sep).join('/') };
}

// —— 素材：asset（媒体库 id）/ path（工作空间相对路径，过路径守卫）/ upload（uploads 相对路径，或本人 uploads 里的绝对路径）——
function resolveInput(ctx, x) {
  if (!x || typeof x !== 'object') throw bad('素材格式不对');
  const role = ROLES.includes(x.role) ? x.role : null;
  if (!role) throw bad('素材的角色只能是 ' + ROLES.join(' / '));
  let file = null, asset = null, upRel = '';
  if (x.asset) {
    if (!ID_RE.test(String(x.asset))) throw bad('素材 id 不对');
    file = media.fileFor(String(x.asset), ctx.media);
    if (!file) throw bad('素材作品不见了');
    asset = String(x.asset);
  } else if (x.path) {
    const abs = safeJoin(ctx.cwd, String(x.path).replace(/\\/g, '/'));
    if (!abs || protectedTarget(ctx.cwd, abs, ctx)) throw bad('素材路径越界或是受保护目录');
    file = abs;
  } else if (x.upload) {
    const up = uploadFile(ctx, x.upload);
    if (!up) throw bad('上传路径越界');
    file = up.abs; upRel = up.rel;
  } else throw bad('素材要给 asset、path 或 upload 之一');
  let st;
  try { st = statSync(file); } catch { throw bad('素材文件不存在'); }
  if (!st.isFile()) throw bad('素材不是文件');
  // 任务记录里只留 uploads 相对路径，不把服务器上的绝对路径回给前端
  const pub = { role, ...(asset ? { asset } : x.path ? { path: String(x.path) } : { upload: upRel }) };
  return { pub, file, size: st.size, role, asset, name: path.basename(file) };
}

// 尺寸参数的「改图默认」（方案 §10）：本次没给这个参数、手里有「改这张图」素材（或在续改链里接着改）时，用卡上的 editDefault（一般是原图）。
// 显式给了旧写法的比例 / 档位（Claude 媒体工具、旧接口）的不套——那是调用方自己定的尺寸。
// 素材条件（$edit / $first / $last / $ref，见 cards/spec.mjs）：选项 only / 参数 when 据此收窄。$edit = 有「改这张图」，或在续改链里且没给参考图
export function inputFlagsOf(inputs = [], thread = null) {
  const has = (r) => inputs.some((x) => x.role === r);
  return { $edit: has('edit') || has('song') || (!!thread && !has('ref')), $first: has('first'), $last: has('last'), $ref: has('ref') };
}
// 这次要出几件（额度按它计）：卡上的张数参数（format:'count'，或 n / count / num_images 这类键）规范化后的值，没有就是 1
const COUNT_KEY = /^(n|count|num_images|numImages|num_outputs|number_of_images|numberOfImages|batch_size|sample_count|sampleCount|num_videos)$/;
export function unitsOf(card, params = {}) {
  const spec = (card?.params || []).find((s) => s && (s.type === 'number' || s.type === 'enum') && (s.format === 'count' || COUNT_KEY.test(String(s.key))) && params[s.key] != null);
  if (!spec) return 1;
  const n = Math.floor(Number(params[spec.key]));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, Number.isFinite(spec.max) && spec.max >= 1 ? spec.max : 16);
}
export function applyEditDefaults(card, raw, { inputs = [], thread = null } = {}) {
  const editing = inputFlagsOf(inputs, thread).$edit;
  if (!editing) return raw;
  if (raw.imageSize != null || (raw.aspectRatio && raw.aspectRatio !== 'auto')) return raw;
  for (const s of card?.params || []) {
    if (s.type === 'size' && s.editDefault && (raw[s.key] === undefined || raw[s.key] === null || raw[s.key] === '')) raw[s.key] = s.editDefault;
  }
  return raw;
}

/** 素材合不合这张卡（总大小、角色、SVG、张数）；inputs 每项要有 role、file、size。不合就抛（400）。startJob 与 runDirect 共用。 */
export function checkInputs(card, inputs) {
  checkCardInputs(card, inputs);
  if (inputs.length > MAX_INPUTS) throw bad(`素材最多 ${MAX_INPUTS} 个`);
  if (inputs.reduce((n, x) => n + x.size, 0) > MAX_INPUT_BYTES) throw bad(`素材加起来太大（上限 ${MAX_INPUT_MB} MB）`);
  // mask（蒙版，Nano Banana 3）不进 images.roles——前端的素材菜单按 roles 列，画蒙版的界面还没有；卡上写 inputs.mask 才收
  const allowed = new Set([...(card.inputs?.images?.roles || []), ...(card.inputs?.audio ? ['audio'] : []), ...(card.inputs?.video ? ['video'] : []), ...(card.inputs?.mask ? ['mask'] : []), ...(card.inputs?.song ? ['song'] : [])]);
  for (const x of inputs) if (!allowed.has(x.role)) throw bad(`此模型不支持「${x.role}」素材`);
  if (card.inputs?.video?.edit && inputs.some((x) => x.role === 'video') && inputs.length > 1) throw bad('编辑视频时仅支持一段源视频，请移除其他素材');
  // SVG 是矢量文本，上游的改图 / 参考图只收位图
  if (inputs.some((x) => IMAGE_ROLES.has(x.role) && /\.svg$/i.test(x.file))) throw bad('SVG 不能当改图对象或参考图：先导出成 PNG 再用');
  // 参考视频 / 音频（Seedance 这类）：按卡上的 max
  for (const r of ['video', 'audio']) {
    const lim = card.inputs?.[r]?.max;
    if (Number.isFinite(lim) && inputs.filter((x) => x.role === r).length > lim) throw bad(`这个模型最多收 ${lim} 个${r === 'video' ? '参考视频' : '参考音频'}`);
  }
  // 「改这首」（Lyria 4）：一首 WAV / MP3；clipMax = 改这首 + 参考音频合计几段（上游一次只收一段）
  const songs = inputs.filter((x) => x.role === 'song');
  if (songs.length > (card.inputs?.song?.max ?? 1)) throw bad('一次只能改一首');
  if (inputs.some((x) => (x.role === 'song' || (x.role === 'audio' && card.inputs?.clipMax)) && !/\.(wav|mp3)$/i.test(x.file))) throw bad('这个模型只收 WAV 或 MP3 音频');
  const clipMax = card.inputs?.clipMax;
  if (Number.isFinite(clipMax) && songs.length + inputs.filter((x) => x.role === 'audio').length > clipMax) throw bad(clipMax === 1 ? '「改这首」和参考音频一次只能给一段' : `音频素材最多 ${clipMax} 段`);
  // 张数：首帧 / 尾帧各一张；改图 / 参考图按卡上的 max（Veo 参考图最多 3、Nano Banana 3、GPT Image 16…）
  const maxImg = card.inputs?.images?.max ?? 0;
  const count = (r) => inputs.filter((x) => x.role === r).length;
  for (const role of card.inputs?.images?.required || []) if (!count(role)) throw bad(`此模型需要「${role}」素材`);
  if (card.kind === 'video' && card.id?.startsWith('google:') && !card.recipe) {
    if (count('last') && !count('first')) throw bad('使用尾帧时需同时提供首帧');
    if (count('ref') && (count('first') || count('last'))) throw bad('参考图不能与首尾帧同时使用');
  }
  if (count('first') > 1 || count('last') > 1) throw bad('首帧、尾帧各只能给一张');
  // 蒙版：一张黑白 PNG，白色是要改的地方；要配正好一张「改这张图」，尺寸和它一样（上游校验，不一样会 400）
  if (count('mask') > 1) throw bad('蒙版只能给一张');
  if (count('mask') && count('edit') !== 1) throw bad('用蒙版时要正好给一张「改这张图」：蒙版标的是这张图上要改的地方');
  if (inputs.some((x) => x.role === 'mask' && !/\.png$/i.test(x.file))) throw bad('蒙版要是 PNG（白色 = 要改的地方，黑色 = 不动）');
  if (count('edit') + count('ref') > Math.max(1, maxImg)) throw bad(`这个模型最多收 ${maxImg} 张参考图`);
}

export function generationFlags(card, inputs, thread, requested) {
  const flags = inputFlagsOf(inputs, thread);
  if (card.inputs?.video?.edit && inputs.some((x) => x.role === 'video')) flags.$edit = true;
  if (!card.recipe && card.id?.startsWith('google:')) {
    if (card.kind === 'image' && requested?.task === 'upscale' && !flags.$edit) throw bad('放大图像需要提供源图');
    if (card.kind === 'music' && requested?.edit && !inputs.some((x) => x.role === 'song')) throw bad('编辑音乐需要提供原曲');
  }
  return flags;
}

// OpenAI 兼容网关收得下方言做不了的种类，但只能照调用配方发
const recipeMissing = ({ provider, card }, kind) => !card?.recipe && needsRecipe(provider.dialect, kind);
// 接着改上游自己出的视频：带上它的会话号，上游才认得是同一条
function linkUpstreamEdit(source, rec, { provider, entry, card }) {
  if (card.inputs?.video?.edit && rec.provider === provider.id && rec.model === entry.id && rec.dialect === provider.dialect) source.previousInteractionId = rec.omniInteractionId;
}

/** 请求体 → 可以直接开跑的一份：{ kind, hit: { provider, entry, card }, prompt, negative, params, warnings, inputs, thread, parent }。 */
export function prepare(ctx, body, opts = {}) {
  const kind = String(body?.kind || '');
  if (!KINDS.includes(kind)) throw bad('kind 只能是 ' + KINDS.join(' / '));

  const keyIn = typeof body.key === 'string' ? body.key.trim() : '';
  // opts.resolved：试跑草稿配方时调用方自己给的 { provider, entry, card }（模型可能还没加进服务、配方还没存）
  const from = lookupOwner(ctx);
  const hit = opts.resolved || (keyIn ? resolveAny(keyIn, kind, from) : defaultFor(kind, from));
  if (!hit) throw bad(keyIn ? closedReason(keyIn, from) || notFound(keyIn) : '还没有能用的' + KIND_LABEL[kind] + '服务：先在 设置 › Media Studio 里加一个', keyIn ? 404 : 409);
  const { provider, entry, card } = hit;
  // OpenAI 兼容网关收得下方言做不了的种类（音乐），但只能照调用配方发：没配方的在这里就说清楚，不建任务
  if (recipeMissing(hit, kind)) {
    throw bad(`「${provider.name}」的接口本身做不了${KIND_LABEL[kind]}：先给「${entry.label || entry.id}」写好调用配方（${isManaged(provider) ? '设置 › 模型中心 里' : ''}这个模型的高级设置）再用`, 409);
  }

  const prompt = String(body.prompt ?? '').trim();
  if (prompt.length > 12000) throw bad('提示词太长（上限 12000 字）');
  if (body.inputs != null && !Array.isArray(body.inputs)) throw bad('素材列表格式无效');
  const inputs = (body.inputs || []).slice(0, MAX_INPUTS + 1).map((x) => resolveInput(ctx, x));
  // studio.generate 也允许用 thread + parent 指定来源。与详情页共用同一条源片校验路径。
  if (kind === 'video' && body.thread && body.parent) {
    if (!inputs.some((x) => x.role === 'video')) inputs.unshift(resolveInput(ctx, { role: 'video', asset: body.parent }));
    else if (!inputs.some((x) => x.role === 'video' && x.asset === body.parent)) throw bad('源视频与续改来源不一致');
  }
  if (inputs.length > MAX_INPUTS) throw bad(`素材最多 ${MAX_INPUTS} 个`);
  checkInputs(card, inputs);
  if (kind === 'speech' && !prompt) throw bad('要朗读的文字是空的');
  if (kind === 'music' && !prompt) throw bad('描述是空的');
  if (!prompt && !inputs.length) throw bad('描述是空的');

  // 参数：模型条目的默认值垫底 → 按卡规范化（Google 系照抄旧路由的夹紧，其余按 ParamSpec）
  const rawParams = { ...(entry.defaults || {}), ...(body.params && typeof body.params === 'object' ? body.params : {}) };
  const thread0 = typeof body.thread === 'string' && ID_RE.test(body.thread) ? body.thread : null;
  if ((kind === 'image' || kind === 'video') && body.thread && !thread0) throw bad('续改会话编号无效');
  if (thread0 && body.parent && (typeof body.parent !== 'string' || !ID_RE.test(body.parent))) throw bad('续改来源编号无效');
  const imageThread = kind === 'image' && !opts.newThread ? thread0 : null;
  applyEditDefaults(card, rawParams, { inputs, thread: imageThread });
  const flags = generationFlags(card, inputs, imageThread, body.params);
  // warnings：这次显式给的参数里哪些没照原样生效（生成工具回给 agent；创作页不用）
  const given = body.params && typeof body.params === 'object' ? Object.keys(body.params) : [];
  const { params, warnings } = normalizeWithOver(card, rawParams, flags, { only: given });
  if (card.inputs?.video?.edit && flags.$edit) { delete params.durationSeconds; delete params.aspectRatio; }
  const negative = card.negative ? card.negative(body.negative) : (typeof body.negative === 'string' ? body.negative.trim().slice(0, 2000) : '');
  let thread = kind === 'image' ? thread0 : null;
  let parent = typeof body.parent === 'string' && ID_RE.test(body.parent) ? body.parent : null;
  // 视频续改只认本人媒体库里实际提交的源片。客户端不能指定上游会话，也不能借 thread 读取图像历史。
  if (kind === 'video') {
    const source = inputs.find((x) => x.role === 'video' && x.asset && x.asset === parent)
      || inputs.find((x) => x.role === 'video' && x.asset);
    if (thread0 && !source) throw bad('未找到续改的源视频');
    if (source && (thread0 || card.inputs?.video?.edit)) {
      const rec = media.get(source.asset, ctx.media);
      if (!rec || (rec.kind || 'video') !== 'video') throw bad('未找到续改的源视频');
      parent = source.asset;
      thread = rec.sessionId || parent;
      linkUpstreamEdit(source, rec, hit);
    }
  }
  return { kind, hit, prompt, negative, params, warnings, inputs, thread, parent };
}

const changed = () => new Error('排队期间服务或素材已变更，任务未开始');
/**
 * 等待中的任务轮到了：服务、素材、权限按现在的重认一遍，回 { ctx, provider, entry, card, inputs, opts }。
 * 认不下来就抛，一次上游请求都不发。参数在受理时已经规范化过，照旧用，不再套现在的默认值。
 */
export function reopen(job) {
  const now = ownerCtx(job.owner, !!job.spec?.lent);
  // 带着扣费凭据的花的是管理员的钱：成员的图像 / 视频生成被关掉以后，排着的也不再开跑
  const closed = !!now && !!job.charge && !memberRules(now)[job.kind === 'video' ? 'video' : 'media'];
  if (!now?.allowStudio || closed) throw new Error('排队期间使用权限已变更，任务未开始');
  const from = lookupOwner(now);
  const hit = job.spec?.unlisted ? resolveUnlisted(job.key, from, job.kind) : resolveKey(job.key, from, job.kind);
  if (!hit || recipeMissing(hit, job.kind)) throw changed();
  // 作品与上传用受理时的上下文找
  const ctx = job.run?.ctx || now;
  let inputs;
  try {
    // 工作空间的文件用受理时复制的那一份：原处可能已经换了内容
    inputs = (job.inputs || []).map((x, i) => { const r = x.path ? pinnedInput(job, x, i) : resolveInput(ctx, x); if (!r) throw changed(); return r; });
    checkInputs(hit.card, inputs);
  } catch { throw changed(); }
  const source = job.kind === 'video' && hit.card.inputs?.video?.edit && inputs.find((x) => x.role === 'video' && x.asset && x.asset === job.parent);
  if (source) {
    const rec = media.get(source.asset, ctx.media);
    if (!rec) throw changed();
    linkUpstreamEdit(source, rec, hit);
  }
  if (job.kind === 'image' && job.thread && job.parent && !inputs.some((x) => x.role === 'edit') && !media.fileFor(job.parent, ctx.media)) throw changed();
  return { ctx, ...hit, inputs, opts: { ...(job.run?.opts || {}), autoSave: !!job.spec?.autoSave } };
}
