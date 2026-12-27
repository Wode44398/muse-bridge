// 生成任务执行器（方案 §3.3）：创作页、旧 /api/vertex/* 转接、Claude 的媒体工具、agent 接口都从这里走。
//
// 任务跑在服务端，跟页面无关：切页面、锁屏、断网都不丢，回来按 GET /api/studio/jobs 对账。
// 进度走总线（busPublish(owner)），主题 studio.job，载荷平铺：{ type, id, kind, key, state, progress?, elapsed, eta?, result?, error?, note? }。
// 每个人保留进行中的 + 最近 50 条（<owner 目录>/jobs.json，防抖落盘）。
//
// 继续查询：配方任务提交成功后经 checkpoint 记下上游任务号与现场（recipe/resume.mjs，不含 Key），只存在任务记录里、不出公开形状。
// 轮询超时 / 查询网络出错的标 resumable，可以 resumeJob 只查结果不重新提交；服务重启时有现场的自动接着查，
// 没有现场的（别的方言、旧记录）照旧标「服务重启，任务中断」。
//
// 取消尽力而为：没发出去的直接停；Veo / Omni 这类发出去就收不回的（publisher LRO 没有 cancel）标「已放弃（仍可能计费）」，
// 结果到了也不要。额度：用管理员共享的服务（花的是管理员的钱）计成员的媒体额度，视频单算；自己的 Key 不计。

import path from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import * as media from '@bridge/core/vertex-media.mjs';
import { ID_RE, readJson, writeJson } from '@bridge/core/jsonfile.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { admitUsage } from '@bridge/core/runtime/quota.mjs';
import { mimeType, safeJoin, withinRoot } from '@bridge/core/runtime/http-file.mjs';
import { protectedTarget } from '@bridge/core/routes/file-core.mjs';
import { studioOwnerDir, effectiveStudioSettings, STUDIO_DIR } from '@bridge/core/runtime/studio-settings.mjs';
import { contextFor, userIdentity, parseOwnerKey, ownerKey } from '@bridge/core/runtime/identity.mjs';
import { listUsers } from '@bridge/core/users.mjs';
import { GEMINI_API_KEY } from '@bridge/core/config/index.mjs';
import { assertPublicUrl } from '@bridge/core/runtime/public-net.mjs';
import { dispatcherFor } from './net.mjs';
import { studioOwner, lookupOwner, closedReason, providerSecret, usableProviders, isMemberOwner, isManaged, HOST_OWNER, modelKey, parseModelKey } from './providers.mjs';
import { resolveAny, defaultFor, etaFor, BARE_HINT } from './catalog.mjs';
import { normalizeWithOver } from './model-config/overlay.mjs';
import { adapterForCard, withTrace } from './adapters/index.mjs';
import { isTransient } from './adapters/http.mjs';
import { resumeRecipe } from './recipe/run.mjs';
import { NO_BASEURL, KINDS, needsRecipe } from './presets.mjs';
import { assetKindOf, autoSave, publicAsset } from './assets.mjs';
import { outputDims, svgDims, wavPeaks, ensurePeaks, ensureVideoMeta } from './media-probe.mjs';
import { logCall } from './log.mjs';
import { markUsed, noteRejected, clearRejected } from './discovery/store.mjs';
import { detectRejected, rejectedLine } from './cards/rejected.mjs';
import { applyImageThread } from './jobs/image-thread.mjs';
import { checkCardInputs } from './cards/inputs.mjs';
export { loadThread } from './jobs/image-thread.mjs';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const KIND_LABEL = { image: '图像', video: '视频', speech: '配音', music: '音乐' };
// 裸 id 找不到时说清怎么写完整键；键找不到照旧
const notFound = (k) => (parseModelKey(k) ? `找不到可用的模型「${k}」（服务被停用 / 删除，或模型关掉了）` : `找不到可用的模型「${k}」：没有哪个启用的服务列了这个模型，它也不是内置模型。${BARE_HINT}`);
const MAX_RECENT = 50;
const MAX_ACTIVE = 8;
// 件数：配方卡最多 64 张参考图 + 首尾帧 + 16 段音频 + 16 段视频 + 蒙版（recipe/normalize.mjs INPUT_CAP），每张卡另按自己的 max 卡
const MAX_INPUTS = 100;
// 总字节：素材整份读进内存发给模型（配方的 dataUrl 还要再转 base64），50 张照片 + 10 段音频要放得下，再大内存吃不消
const MAX_INPUT_BYTES = 200_000_000;
const MAX_INPUT_MB = Math.round(MAX_INPUT_BYTES / 1_000_000);
// mask（蒙版）也是任务素材：收不收看卡上的 inputs.mask（checkInputs）；这里只管认不认这个角色名
const ROLES = ['edit', 'ref', 'first', 'last', 'audio', 'video', 'mask', 'song'];
const IMAGE_ROLES = new Set(['edit', 'ref', 'first', 'last', 'mask']);
const FINAL = new Set(['done', 'error', 'canceled']);
// 继续查询的现场按方言取；没有的方言（fal / replicate / ark…）不记现场，重启照旧中断
const RESUMERS = { recipe: resumeRecipe };
const RESUME_HINT = '；上游可能仍在生成，可以继续查询（只查结果，不重新提交）';
let pollHook = {};   // 单测：{ pollMs, pollTimeoutMs }

// —— 存储（按 owner）——
const jobs = new Map();       // id → 任务（内部对象，带 owner / ac / 回调）
const recent = new Map();     // owner → [id…]（新的在前）
const loaded = new Set();
function loadOwner(owner) {
  if (loaded.has(owner)) return;
  loaded.add(owner);
  const raw = readJson(path.join(studioOwnerDir(owner), 'jobs.json'), {});
  const ids = [], again = [];
  for (const j of Array.isArray(raw.jobs) ? raw.jobs : []) {
    if (!j || !ID_RE.test(String(j.id || '')) || jobs.has(j.id)) continue;
    const job = { ...j, owner };
    if (!canResume(job)) delete job.resumable;   // 旧记录 / 现场丢了的不出「继续查询」
    if (!FINAL.has(job.state)) {
      Object.assign(job, { state: 'error', finishedAt: Date.now() });
      if (canResume(job)) { job.error = '服务重启，任务中断' + RESUME_HINT; job.resumable = true; again.push(job); }
      else job.error = '服务重启，任务中断';
    }
    jobs.set(job.id, job); ids.push(job.id);
  }
  recent.set(owner, ids.slice(0, MAX_RECENT));
  if (restoreInputs(owner, ids)) persist(owner);
  if (again.length) { persist(owner); autoResume(owner, again); }
}
// 作品记录以前不带素材，只有任务记录里有，而任务只留最近几十条：趁还在，抄进作品侧车
function restoreInputs(owner, ids) {
  const todo = ids.map((id) => jobs.get(id)).filter((j) => j.inputs?.length && j.result?.some((a) => a?.id && !a.inputs));
  if (!todo.length) return false;
  let dir = null;
  try { dir = ownerCtx(owner)?.media; } catch {}
  if (!dir) return false;
  for (const j of todo) for (const a of j.result) {
    if (!a?.id || a.inputs) continue;
    a.inputs = j.inputs;
    try { const rec = media.get(a.id, dir); if (rec && !rec.inputs) media.updateMeta(a.id, { inputs: j.inputs }, dir); }
    catch (e) { console.error('[studio] 补写作品素材失败：', a.id, (e && e.message) || e); }
  }
  return true;
}
const canResume = (j) => !!(j && j.resume && RESUMERS[j.resume.via]);

// 重启后接着查：用这个 owner 的身份造上下文（管理员 / 成员账号）；造不出来（账号停用、删了）就留着手动继续查询
function ownerCtx(owner) {
  if (owner === HOST_OWNER) return contextFor({ kind: 'admin', user: null });
  const p = parseOwnerKey(owner);
  const id = p && p.kind === 'user' ? userIdentity(p.id) : null;
  const ctx = id ? contextFor(id) : null;
  return ctx && studioOwner(ctx) === owner ? ctx : null;
}
function autoResume(owner, list) {
  let ctx = null;
  try { ctx = ownerCtx(owner); } catch {}
  if (!ctx) return;
  for (const job of list) {
    try { continueJob(job, ctx); } catch (e) { console.error('[studio] 重启后继续查询失败：', (e && e.message) || e); }
  }
}
const timers = new Map();
function persist(owner, immediate = false) {
  clearTimeout(timers.get(owner));
  const flush = () => {
    timers.delete(owner);
    if (!loaded.has(owner)) return;   // 账号已删（forgetOwner）：收尾的任务别把目录又写出来
    const list = (recent.get(owner) || []).map((id) => jobs.get(id)).filter(Boolean).map(storedJob);
    try { writeJson(path.join(studioOwnerDir(owner), 'jobs.json'), { jobs: list }, 0); } catch (e) { console.error('[studio] 任务记录写不下去：', (e && e.message) || e); }
  };
  // 已受理的轮询现场和终态不能留在防抖窗口里，否则重启会丢任务或重复落盘。
  if (immediate) return flush();
  timers.set(owner, setTimeout(flush, 500));
  timers.get(owner).unref?.();
}
function remember(job) {
  loadOwner(job.owner);
  const list = recent.get(job.owner) || [];
  list.unshift(job.id);
  // 只裁掉已结束的旧任务（进行中的永远留着）
  while (list.length > MAX_RECENT) {
    const i = list.map((id) => jobs.get(id)).findLastIndex((j) => !j || FINAL.has(j.state));
    if (i < 0) break;
    const [gone] = list.splice(i, 1);
    jobs.delete(gone);
  }
  recent.set(job.owner, list);
}

/** 给前端 / 总线的样子（§3.3 Job）。 */
export function publicJob(j) {
  return {
    id: j.id, kind: j.kind, key: j.key, prompt: j.prompt, ...(j.negative ? { negative: j.negative } : {}),
    params: j.params, inputs: j.inputs, ...(j.thread ? { thread: j.thread } : {}), ...(j.parent ? { parent: j.parent } : {}),
    state: j.state, progress: j.progress || 0, elapsed: j.elapsed || 0, ...(j.eta != null ? { eta: j.eta } : {}),
    createdAt: j.createdAt, ...(j.startedAt ? { startedAt: j.startedAt } : {}), finishedAt: j.finishedAt || null,
    result: j.result || [], error: j.error || null, ...(j.note ? { note: j.note } : {}), source: j.source || 'studio',
    ...(j.providerName ? { providerName: j.providerName } : {}), ...(j.modelLabel ? { modelLabel: j.modelLabel } : {}),
    ...(j.uncancelable ? { uncancelable: true } : {}),
    ...(j.upstreamId ? { upstreamId: j.upstreamId } : {}), ...(j.resumable && FINAL.has(j.state) ? { resumable: true } : {}),
  };
}
// 落盘的样子：公开形状 + 继续查询的现场（现场不进事件、不回给前端与 agent）
const storedJob = (j) => (j.resume ? { ...publicJob(j), resume: j.resume } : publicJob(j));

function emit(job, extra = {}) {
  const ev = {
    // 另一台设备可能从这里才看到任务。只在首尾带完整请求，避免重试时丢提示词和来源。
    ...(job.state === 'queued' || FINAL.has(job.state) ? publicJob(job) : {}),
    ...(job.uncancelable ? { uncancelable: true } : {}),
    // createdAt：别的设备 / agent 发起的任务，页面第一次是从这条事件里见到的，没有它墙上的计时会从 1970 年算起
    type: 'studio.job', id: job.id, kind: job.kind, key: job.key, state: job.state, progress: job.progress || 0, elapsed: job.elapsed || 0, createdAt: job.createdAt,
    ...(job.eta != null ? { eta: job.eta } : {}), ...(job.state === 'done' ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}),
    ...(job.note ? { note: job.note } : {}), ...(job.detail && job.state === 'running' ? { detail: job.detail } : {}),
    // resumable 每条都带：页面靠它决定失败卡上出不出「继续查询」，继续查询开跑后要能清掉
    ...(job.upstreamId ? { upstreamId: job.upstreamId } : {}), resumable: !!(job.resumable && FINAL.has(job.state)), ...extra,
  };
  try { busPublish(job.owner, ev); } catch {}
  try { job.onEvent?.(ev); } catch {}
}

const aliveAssets = new Set();   // 核对过还在的作品 id（每件只查一次盘）
// exists(id)：作品还在不在。给了就顺手清掉 result 里已被删的作品（升级前删的、经旧接口删的）
export function listJobs(owner, { active = false, exists = null } = {}) {
  loadOwner(owner);
  const all = (recent.get(owner) || []).map((id) => jobs.get(id)).filter(Boolean);
  if (exists) {
    for (const j of all) for (const a of j.result || []) {
      if (!a?.id || aliveAssets.has(a.id)) continue;
      if (exists(a.id)) aliveAssets.add(a.id); else forgetResult(owner, a.id);
    }
  }
  const live = all.filter((j) => !FINAL.has(j.state)).map(publicJob);
  return active ? { active: live, jobs: all.map(publicJob) } : { jobs: all.map(publicJob) };
}
/** 作品删掉以后从这个人任务记录的 result 里拿掉：否则前端对账（切回前台 / 总线重连）把它当结果又并回作品流，成了「加载失败」的空格。 */
export function forgetResult(owner, assetId) {
  loadOwner(owner);
  aliveAssets.delete(assetId);
  let hit = false;
  for (const id of recent.get(owner) || []) {
    const j = jobs.get(id);
    if (!j?.result?.some((a) => a?.id === assetId)) continue;
    j.result = j.result.filter((a) => a?.id !== assetId);
    hit = true;
  }
  if (hit) persist(owner);
  return hit;
}
export function getJob(owner, id) {
  loadOwner(owner);
  const j = jobs.get(String(id));
  return j && j.owner === owner ? publicJob(j) : null;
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

// —— 输出 → 扩展名；裸 PCM 包成 WAV ——
function extOf(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('svg')) return 'svg';   // image/svg+xml：别落到兜底的 png
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mp4') && m.startsWith('video')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('quicktime')) return 'mov';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav') || m.includes('wave')) return 'wav';
  if (m.includes('flac')) return 'flac';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('aac') || m.includes('mp4')) return 'm4a';
  return '';
}
export function pcmToWav(pcm, sampleRate = 24000, channels = 1, bits = 16) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * channels * bits / 8, 28); h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
function normalizeOutput(o, kind) {
  let { bytes, mime } = o;
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes || []);
  if (!bytes.length) throw bad('服务返回了空文件', 502);
  // 部分下载地址失效后以 HTTP 200 返回错误页，不能当成图片或视频存进作品库。
  const head = bytes.subarray(0, 256).toString('utf8').trimStart();
  if (/^(?:text\/html|application\/(?:[\w.+-]+\+)?json)\b/i.test(mime || '') || /^(?:<!doctype\s+html|<html\b|\{\s*"(?:error|message|detail)"\s*:)/i.test(head)) {
    throw bad('服务返回了错误页面或数据，未收到媒体文件', 502);
  }
  if (/audio\/(l16|pcm)/i.test(mime || '')) {
    const rate = parseInt((String(mime).match(/rate=(\d+)/) || [])[1], 10) || 24000;
    bytes = pcmToWav(bytes, rate); mime = 'audio/wav';
  }
  let ext = extOf(mime);
  if (!ext) ext = { image: 'png', video: 'mp4', speech: 'mp3', music: 'mp3' }[kind];
  return { bytes, mime, ext, ...(o.signature ? { signature: String(o.signature) } : {}) };
}
// 「改这首」的编辑签名：音频文件旁边的同名 .sig（媒体库作品是 <id>.sig，桌面 MCP 写在产物旁边）；没有回 ''
export function songSignature(file) {
  try { return readFileSync(String(file).replace(/\.[^.\\/]+$/, '') + '.sig', 'utf8'); } catch { return ''; }
}
// 作品宽高、WAV 波形的解析在 media-probe.mjs（列表补侧车也用）；这里转出口给老调用方
export { outputDims, svgDims };

// 视频的宽高时长、非 WAV 音频的波形要子进程，不挡任务完成：存完后台补，补上了推 studio.asset.updated 让开着的页面就地补上
function backfill(owner, dir, rec) {
  const kind = rec.kind || 'video';
  let p = null;
  if (kind === 'video' && !(rec.width > 0 && rec.duration > 0)) p = ensureVideoMeta(dir, rec.id);
  else if ((kind === 'audio' || kind === 'music') && !(Array.isArray(rec.peaks) && rec.peaks.length)) p = ensurePeaks(dir, rec.id);
  if (!p) return;
  p.then((patch) => {
    if (patch && Object.keys(patch).length) busPublish(owner, { type: 'studio.asset.updated', id: rec.id, patch });
  }).catch(() => {});
}

// 共享服务出错时别把管理员的地址漏给成员（日志里照记原话）
const scrub = (msg) => String(msg || '').replace(/https?:\/\/[^\s'"）)]+/g, '（地址已隐去）').replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?\b/gi, (h) => (/\.(com|net|org|io|ai|cn|dev|app|run)\b/i.test(h) ? '（地址已隐去）' : h));
const errText = (e) => String((e && (e.message || e)) || '生成失败').slice(0, 600);

/** vertex 方言借的 Gemini key：同一主人的第一个启用的 Gemini API 服务；主机兜底 config 的 geminiApiKey。 */
function companionGeminiKey(provider) {
  for (const p of usableProviders(provider.owner)) {
    if (p.enabled && p.dialect === 'gemini' && p.owner === provider.owner) { const k = providerSecret(p).key; if (k) return k; }
  }
  return provider.owner === HOST_OWNER ? GEMINI_API_KEY : '';
}

/**
 * 建任务并开跑。body = { kind, key（'<服务>/<模型>' 或裸模型 id；不给用默认）, prompt, negative?, params?, inputs?, thread?, parent? }
 * opts：{ source（studio | legacy | claude | api | trial）, onEvent(ev)（旧接口 SSE / Claude 工具推进度）, autoSave（默认 source==='studio'）,
 *         trace（{ entries, secrets }：记下每一步的原始请求与响应，试跑用）, resolved（{ provider, entry, card }：跳过按键解析，试跑草稿用）,
 *         turns（旧 image-chat 显式带的续改轮次 [{ userText, imageId }]）, quota（默认 true）, extraMeta（并进侧车）}
 * 回 { job: 公开形状, done: Promise<公开形状> }。参数 / 素材 / 额度不过关直接抛（带 status）。
 */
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

function generationFlags(card, inputs, thread, requested) {
  const flags = inputFlagsOf(inputs, thread);
  if (card.inputs?.video?.edit && inputs.some((x) => x.role === 'video')) flags.$edit = true;
  if (!card.recipe && card.id?.startsWith('google:')) {
    if (card.kind === 'image' && requested?.task === 'upscale' && !flags.$edit) throw bad('放大图像需要提供源图');
    if (card.kind === 'music' && requested?.edit && !inputs.some((x) => x.role === 'song')) throw bad('编辑音乐需要提供原曲');
  }
  return flags;
}

export function startJob(ctx, body, opts = {}) {
  const owner = studioOwner(ctx);
  if (!owner) throw bad('这个身份不能用 Media Studio', 403);
  // 生成（花钱）跟着 studio 这个 agent 的开关走（全局开关 ∩ 按人授权，管理员也一样，同以前的 Gemini 开关）；
  // 服务与设置的管理不受它管（关着时也能先配好再开）
  if (!ctx.allowStudio) throw bad('Media Studio 未启用，或你的账号没有使用权限', 403);
  loadOwner(owner);
  const kind = String(body?.kind || '');
  if (!KINDS.includes(kind)) throw bad('kind 只能是 ' + KINDS.join(' / '));
  const live = (recent.get(owner) || []).map((id) => jobs.get(id)).filter((j) => j && !FINAL.has(j.state));
  if (live.length >= MAX_ACTIVE) throw bad(`同时进行的任务太多（上限 ${MAX_ACTIVE}），等前面的跑完`, 429);

  const keyIn = typeof body.key === 'string' ? body.key.trim() : '';
  // opts.resolved：试跑草稿配方时调用方自己给的 { provider, entry, card }（模型可能还没加进服务、配方还没存）
  const from = lookupOwner(ctx);
  const hit = opts.resolved || (keyIn ? resolveAny(keyIn, kind, from) : defaultFor(kind, from));
  if (!hit) throw bad(keyIn ? closedReason(keyIn, from) || notFound(keyIn) : '还没有能用的' + KIND_LABEL[kind] + '服务：先在 设置 › Media Studio 里加一个', keyIn ? 404 : 409);
  const { provider, entry, card } = hit;
  // OpenAI 兼容网关收得下方言做不了的种类（音乐），但只能照调用配方发（#8）：没配方的在这里就说清楚，不建任务
  if (!card?.recipe && needsRecipe(provider.dialect, kind)) {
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
      if (card.inputs?.video?.edit && rec.provider === provider.id && rec.model === entry.id && rec.dialect === provider.dialect) {
        source.previousInteractionId = rec.omniInteractionId;
      }
    }
  }

  // 额度：花的是管理员的钱（共享服务 / 主机服务）才计成员额度；按这次要出的张数 / 条数计（一次 10 张就是 10 次）
  if (opts.quota !== false && ctx.kind === 'user' && provider.owner !== owner) {
    const block = admitUsage(ctx, kind === 'video' ? 'video' : 'media', unitsOf(card, params));
    if (block) throw Object.assign(bad(block.message, 429), { title: block.title });
  }

  const job = {
    id: media.newId(), owner, kind, key: modelKey(provider.id, entry.id), prompt, negative, params,
    inputs: inputs.map((x) => x.pub), thread, parent, state: 'queued', progress: 0, elapsed: 0, eta: etaFor(kind, card),
    createdAt: Date.now(), finishedAt: null, result: [], error: null, source: opts.source || 'studio',
    providerName: provider.name, modelLabel: entry.label && entry.label !== entry.id ? entry.label : (card.label || entry.id),
    onEvent: opts.onEvent, ac: new AbortController(),
  };
  jobs.set(job.id, job);
  remember(job);
  try { markUsed(owner, job.key); } catch {}   // 目录的「新」标记：本人用过就不再算新
  const done = new Promise((resolve) => { job._resolve = resolve; });
  persist(owner);
  emit(job);
  setImmediate(() => { execute(job, ctx, { provider, entry, card, inputs, opts }).catch(() => {}); });
  return { job: publicJob(job), done, warnings };
}

// resume：继续查询的现场（resumeJob）；给了就只查结果，不读素材、不提交
async function execute(job, ctx, { provider, entry, card, inputs = [], opts = {}, resume = null }) {
  // 取消可能发生在入队与 setImmediate 之间，不能重新启动已结算的任务。
  if (job.state !== 'queued' || job.ac.signal.aborted) return;
  const t0 = Date.now();
  job.state = 'running'; job.startedAt = t0;
  emit(job);
  const eta = etaFor(job.kind, card);
  let lastEmit = 0, realProgress = null;
  const tick = (info = {}) => {
    if (FINAL.has(job.state)) return;
    job.elapsed = Math.round((Date.now() - t0) / 1000);
    if (typeof info.progress === 'number') realProgress = Math.max(0, Math.min(0.99, info.progress));
    job.progress = realProgress ?? Math.min(0.95, job.elapsed / eta);
    job.eta = info.eta ?? Math.max(0, eta - job.elapsed);
    if (info.note) job.note = String(info.note).slice(0, 120);
    if (info.detail) job.detail = info.detail;   // 方言自己的细节进度（本机 Qwen 的第几步 / 第几张），只走事件不落盘
    if (Date.now() - lastEmit >= 1000) { lastEmit = Date.now(); emit(job); }
  };
  const ticker = setInterval(() => tick(), 2000);
  ticker.unref?.();
  const settle = () => { clearInterval(ticker); persist(job.owner, true); job._resolve?.(publicJob(job)); };
  const member = isMemberOwner(provider.owner);
  let upstream = false;   // 出错在等上游（提交 / 轮询 / 取结果）阶段，而不是存作品
  try {
    // 成员自己的服务：每次发请求前再查一遍是公网（保存时查过，DNS 可能变）；真正连接时 dispatcher 还会查
    if (member && !NO_BASEURL.has(provider.dialect) && provider.baseUrl) await assertPublicUrl(provider.baseUrl);
    if (job.ac.signal.aborted) return;
    const actx = {
      secret: providerSecret(provider), signal: job.ac.signal, progress: tick,
      submitted: () => { if (!FINAL.has(job.state)) { job.uncancelable = true; emit(job); } },
      // 提交成功：记下上游任务号与继续查询的现场（state 为空 = 存不下，只记任务号）
      checkpoint: ({ upstreamId, state } = {}) => {
        if (FINAL.has(job.state)) return;
        if (upstreamId) job.upstreamId = String(upstreamId).slice(0, 200);
        if (state) job.resume = state;
        job.uncancelable = true;
        persist(job.owner, true); emit(job);
      },
      devKey: provider.dialect === 'vertex' ? companionGeminiKey(provider) : undefined,
      dispatcher: dispatcherFor(provider, job.owner),
      ...pollHook,
    };
    const req = resume ? null : {
      kind: job.kind, model: entry.id, card, prompt: job.prompt, negative: job.negative, params: job.params,
      inputs: inputs.map((x) => ({ role: x.role, data: readFileSync(x.file), mime: mimeType(x.file, { fallback: 'application/octet-stream' }), name: x.name, asset: x.asset,
        ...(x.previousInteractionId ? { previousInteractionId: x.previousInteractionId } : {}),
        ...(x.role === 'song' ? { signature: songSignature(x.file) } : {}) })),
      thread: null,
    };
    if (req && job.kind === 'image' && !opts.newThread && (job.thread || opts.turns?.length)) {
      applyImageThread(req, ctx, job, opts.turns);
      checkInputs(card, req.inputs.map((x) => ({ role: x.role, size: x.data.length, file: x.name })));
    }
    const adapter = resume ? null : adapterForCard(provider, card);
    let out, attempt = 0;
    upstream = true;
    if (resume) out = await RESUMERS[resume.via](resume, provider, actx);
    else for (;;) {
      if (job.ac.signal.aborted) return;
      try { out = opts.trace ? await withTrace(opts.trace, () => adapter.run(req, provider, actx)) : await adapter.run(req, provider, actx); break; }
      catch (e) {
        // 只重试「确定没被受理」的：429 限流（上游拒收、不计费）、连接都没建立（拒连 / DNS 失败）。5xx、超时、连接中途断开
        // 都可能是请求已经发出去、上游已经开跑——再发一次就是重复计费（2026-11-04 契约复核）
        const st = e && e.status;
        const notSent = st === 429 || (e?.code === 'network' && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/.test(String(e.detail || e.message || '')));
        const retryable = notSent && !job.uncancelable && !job.ac.signal.aborted;
        if (!retryable || attempt >= (provider.retries ?? 1)) throw e;
        attempt++;
        tick({ note: `重试第 ${attempt} 次` });
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    upstream = false;
    if (job.state === 'canceled') return;   // 已放弃：结果到了也不要
    const assets = Array.isArray(out?.assets) ? out.assets : [];
    if (!assets.length) throw bad('服务没有返回结果', 502);
    const settings = effectiveStudioSettings(job.owner);
    const wantSave = opts.autoSave ?? job.source === 'studio';
    const saved = [];
    const batchId = assets.length > 1 ? media.newId() : null;
    const outputs = assets.map((a) => normalizeOutput(a, job.kind));
    assets.forEach((a, i) => {
      const o = outputs[i];
      const id = (opts.presetIds && opts.presetIds[i]) || media.newId();   // 旧接口 SSE 的 start 先报了作品 id
      // 图片产出都量宽高（视频任务的尾帧图也是一张图，方案 §11）
      const dims = job.kind === 'image' || ['png', 'jpg', 'webp', 'gif', 'svg'].includes(o.ext) ? outputDims(o.bytes, o.ext) : null;
      const parents = [...new Set([job.parent, ...job.inputs.map((x) => x.asset)].filter(Boolean))];
      const meta = {
        kind: assetKindOf(job.kind), prompt: job.prompt, model: entry.id, provider: provider.id, providerName: provider.name, dialect: provider.dialect,
        params: job.params, parents, ...(job.inputs.length ? { inputs: job.inputs } : {}), jobId: job.id, source: job.source,
        // 用量页按它分「服务器账号 / 自己的账号」：花的是谁的，出图时就定下
        ...(isMemberOwner(job.owner) ? { paidBy: provider.owner === job.owner ? 'own' : 'shared' } : {}),
        ...(job.negative ? { negativePrompt: job.negative } : {}),
        // 续改沿用根作品的编号，旧 image-chat 的会话分组照旧。
        ...(job.thread ? { sessionId: job.thread } : {}),
        ...(batchId ? { batchId, batchIndex: i } : {}),
        ...(dims ? { width: dims[0], height: dims[1] } : {}),
        // WAV 的波形和时长纯 JS 现算（几毫秒），跟着结果一起出去；别的格式要 ffmpeg，存完再后台补
        ...(o.ext === 'wav' ? (wavPeaks(o.bytes) || {}) : {}),
        ...(a.meta || {}), ...(opts.extraMeta || {}),
        // Lyria 4 的编辑签名另存 <id>.sig（太大不进侧车），侧车只记 signed——前端据此出「接着改这首」
        ...(o.signature ? { signed: true } : {}),
      };
      let rec = media.save(id, o.bytes, o.ext, meta, ctx.media);
      if (o.signature && !media.saveSignature(id, o.signature, ctx.media)) { delete rec.signed; media.updateMeta(id, { signed: false }, ctx.media); }
      if (wantSave) { const ws = autoSave(ctx, rec, settings); if (ws) rec = { ...rec, wsPath: ws }; }
      saved.push(publicAsset(rec));
      backfill(job.owner, ctx.media, rec);
    });
    job.result = saved;
    delete job.resume; delete job.resumable;
    job.state = 'done'; job.progress = 1; job.finishedAt = Date.now(); job.elapsed = Math.round((job.finishedAt - t0) / 1000); job.eta = 0;
    logCall(provider, { kind: job.kind, model: entry.id, status: 'ok', ms: job.finishedAt - t0 });
    // 以前被这个服务拒收过的取值这次成了：解除标记（方案 §11.4）
    try { if (clearRejected(provider.owner, provider.id, entry.id, job.params)) busPublish(job.owner, { type: 'studio.catalog' }); } catch {}
    emit(job);
  } catch (e) {
    if (job.state === 'canceled') return;
    const aborted = job.ac.signal.aborted;
    job.state = aborted ? 'canceled' : 'error';
    job.error = aborted ? null : (provider.owner === job.owner ? errText(e) : scrub(errText(e)));
    // 上游点名拒收了某个取值（中转站不认 svg / gif 这类）：记下来，报错头一行写成人话，目录里那一项标出来
    if (!aborted) {
      try {
        const rj = detectRejected(card, job.params, e);
        if (rj) {
          job.error = rejectedLine(rj) + '\n' + job.error;
          if (noteRejected(provider.owner, provider.id, entry.id, rj.key, rj.value)) busPublish(job.owner, { type: 'studio.catalog' });
        }
      } catch {}
    }
    // 等上游时超时 / 网络出错 / 鉴权失败（修好 Key 再查）/ 结果地址在内网被拦（改好对外地址再查）：上游多半还在跑或已出结果，
    // 可以继续查询；上游明说失败的不行
    const resumable = !aborted && upstream && canResume(job) && e?.code !== 'upstream_failed'
      && (e?.code === 'timeout' || e?.code === 'blocked' || isTransient(e) || e?.status === 401 || e?.status === 403);
    if (resumable) { job.resumable = true; job.error += RESUME_HINT; }
    else { delete job.resume; delete job.resumable; }
    job.finishedAt = Date.now(); job.elapsed = Math.round((job.finishedAt - t0) / 1000);
    logCall(provider, { kind: job.kind, model: entry.id, status: aborted ? 'canceled' : 'error', ms: job.finishedAt - t0, error: aborted ? undefined : errText(e) + (e?.code === 'blocked' && !errText(e).includes(e.detail) ? `（${e.detail}）` : '') });
    emit(job);
  } finally {
    settle();
  }
}

/** 取消：没发出去的直接停；发出去收不回的标「已放弃（仍可能计费）」。 */
export function cancelJob(owner, id) {
  loadOwner(owner);
  const job = jobs.get(String(id));
  if (!job || job.owner !== owner) return null;
  if (FINAL.has(job.state)) return publicJob(job);
  const abandoned = !!job.uncancelable;
  try { job.ac?.abort(); } catch {}
  delete job.resume; delete job.resumable;
  job.state = 'canceled';
  job.note = abandoned ? '已放弃（仍可能计费）' : '已取消';
  job.finishedAt = Date.now();
  emit(job);
  persist(owner, true);
  job._resolve?.(publicJob(job));
  return publicJob(job);
}

/**
 * 不进任务表、不落媒体库，直接跑一次（桌面 Claude Code 的 stdio MCP 用：它是独立进程，作品写到它自己指定的路径）。
 * 身份固定是主机管理员（读主机的 Studio 服务与密钥）。回 { outputs: [{ bytes, mime, ext }], provider, entry }。
 */
// inputs：[{ role, file（绝对路径） }]——桌面 Claude Code 本来就能读整台机器，这里不套工作空间守卫；角色与张数照卡查。signal：调用方中断。
export async function runDirect({ kind, key, prompt = '', negative = '', params = {}, inputs = [], signal, onProgress } = {}) {
  if (!KINDS.includes(kind)) throw bad('kind 只能是 ' + KINDS.join(' / '));
  const hit = key ? resolveAny(key, kind, HOST_OWNER) : defaultFor(kind, HOST_OWNER);
  if (!hit) throw bad(key ? notFound(key) : '还没有能用的媒体服务：先在 设置 › Media Studio 里加一个', 404);
  const { provider, entry, card } = hit;
  const ins = (Array.isArray(inputs) ? inputs : []).map((x) => {
    if (!x || !ROLES.includes(x.role)) throw bad('素材的角色只能是 ' + ROLES.join(' / '));
    const file = String(x.file || '');
    let st;
    try { st = statSync(file); } catch { throw bad('素材文件不存在：' + file); }
    if (!st.isFile()) throw bad('素材不是文件：' + file);
    return { role: x.role, file, size: st.size, name: path.basename(file) };
  });
  checkInputs(card, ins);
  const raw = { ...(entry.defaults || {}), ...params };
  applyEditDefaults(card, raw, { inputs: ins });
  const flags = generationFlags(card, ins, null, params);
  const { params: norm, warnings } = normalizeWithOver(card, raw, flags, { only: Object.keys(params || {}) });
  const req = {
    kind, model: entry.id, card, prompt: String(prompt || '').trim(),
    negative: card.negative ? card.negative(negative) : String(negative || ''),
    params: norm,
    inputs: ins.map((x) => ({ role: x.role, data: readFileSync(x.file), mime: mimeType(x.file, { fallback: 'application/octet-stream' }), name: x.name, ...(x.role === 'song' ? { signature: songSignature(x.file) } : {}) })),
    thread: null,
  };
  const t0 = Date.now();
  const timeout = AbortSignal.timeout(20 * 60_000);
  const out = await adapterForCard(provider, card).run(req, provider, {
    secret: providerSecret(provider), signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    progress: () => onProgress?.(Math.round((Date.now() - t0) / 1000)), submitted: () => {},
    devKey: provider.dialect === 'vertex' ? companionGeminiKey(provider) : undefined,
  });
  return { outputs: (out?.assets || []).map((a) => normalizeOutput(a, kind)), provider, entry, warnings };
}

/**
 * 继续查询：已提交、因轮询超时 / 服务重启中断的配方任务，只轮询 + 取结果，不重新提交、不再计额度。
 * 回公开形状；任务不存在回 null；不能继续查询（旧记录、上游明说失败、还在跑）抛 409。Key 从服务现在的配置取。
 */
export function resumeJob(ctx, id) {
  const owner = studioOwner(ctx);
  if (!owner) throw bad('这个身份不能用 Media Studio', 403);
  if (!ctx.allowStudio) throw bad('Media Studio 未启用，或你的账号没有使用权限', 403);
  loadOwner(owner);
  const job = jobs.get(String(id));
  if (!job || job.owner !== owner) return null;
  if (!FINAL.has(job.state)) throw bad('任务还在进行中', 409);
  if (job.state !== 'error' || !job.resumable || !canResume(job)) throw bad('这个任务不能继续查询：没有上游任务的记录，或上游已明确失败', 409);
  const live = (recent.get(owner) || []).map((x) => jobs.get(x)).filter((j) => j && !FINAL.has(j.state));
  if (live.length >= MAX_ACTIVE) throw bad(`同时进行的任务太多（上限 ${MAX_ACTIVE}），等前面的跑完`, 429);
  continueJob(job, ctx);
  return publicJob(job);
}

// 把一个有现场的任务重新跑起来（只查结果）；解析不到服务直接抛，任务保持原样
function continueJob(job, ctx) {
  const hit = resolveAny(job.key, job.kind, job.owner);
  if (!hit) throw bad(closedReason(job.key, job.owner) || notFound(job.key), 404);
  const { provider, entry, card } = hit;
  Object.assign(job, { state: 'queued', error: null, note: '继续查询上游结果', finishedAt: null, progress: 0, elapsed: 0, resumable: false, ac: new AbortController(), uncancelable: true });
  job.done = new Promise((resolve) => { job._resolve = resolve; });
  persist(job.owner);
  emit(job);
  const resume = job.resume;
  setImmediate(() => { execute(job, ctx, { provider, entry, card, resume, opts: { autoSave: job.source === 'studio' } }).catch(() => {}); });
}

/** 服务启动时调：把主机与各成员有现场的未完成任务接着查。成员按账号列表反查目录（目录名可能是 h- 哈希），
 *  不等本人打开创作页——上游结果多是有时效的签名地址，拖久了 poll 完成也下载不到。 */
export function resumeInterrupted() {
  const owners = new Set([HOST_OWNER]);
  try { for (const u of listUsers()) if (u && u.id) owners.add(ownerKey('user', u.id)); } catch {}
  try {
    for (const d of readdirSync(path.join(STUDIO_DIR, 'users'), { withFileTypes: true })) {
      if (d.isDirectory() && /^[A-Za-z0-9_-]{1,64}$/.test(d.name) && !d.name.startsWith('h-')) owners.add('u:' + d.name);
    }
  } catch {}
  for (const o of owners) {
    try { if (existsSync(path.join(studioOwnerDir(o), 'jobs.json'))) loadOwner(o); }
    catch (e) { console.error('[studio] 读任务记录失败：', (e && e.message) || e); }
  }
}

/** 删号：停掉这个人还在跑的任务，记录从内存里去掉、不再写盘。 */
export function forgetOwner(owner) {
  for (const [id, job] of jobs) if (job.owner === owner) { try { if (!FINAL.has(job.state)) cancelJob(owner, id); } catch {} jobs.delete(id); }
  clearTimeout(timers.get(owner));
  timers.delete(owner); recent.delete(owner); loaded.delete(owner);
}

/** 单测等任务结束：回 resumeJob 之后的 done（公开形状）。 */
export const _jobDoneForTests = (id) => jobs.get(String(id))?.done;
export function _setJobPollForTests(h) { pollHook = h || {}; }
export function _resetJobsForTests() { jobs.clear(); recent.clear(); loaded.clear(); aliveAssets.clear(); }
