// Gemini Omni (gemini-omni-*) video generation — the conversational video family
// that replaced/complements Veo (omni-1.1: up to ~40s via extensions, 360p-4k,
// native audio always on, min duration 3s).
//
// Channel: the Gemini Developer API Interactions endpoint (API key), same
// precedent as lyria-3 in music.mjs. Vertex lists gemini-omni-*-preview ids and
// its Interactions API accepts them, but this project's Vertex quota for the
// omni base models is effectively 0 (instant 429 on first call, 2026-08-28) —
// so the working channel is the dev API with config.geminiApiKey.
//
// Probe-verified dialect (2026-08-28): interactions.create with
//   { model, input, response_format: { type:'video', resolution, aspect_ratio,
//     duration:'Ns' }, background: true }
// resolution 360p/720p/1080p/4k, aspect 16:9|9:16, duration >= 3s. Small clips
// come back inline (base64 in a video content part); larger ones may switch to
// uri delivery (download needs the x-goog-api-key header). background+poll is
// mandatory — a blocking create hits the SDK client timeout on 4k renders.
import { geminiGenAI, geminiFileUrl, vertexGenAI, vertexAccessToken, vertexClientKey } from '@bridge/core/runtime/google-clients.mjs';
import { AdapterError } from './http.mjs';
import { pollGoogle, queryError } from './google-poll.mjs';
//
// 2026-12-10：Vertex 也能跑了——目录里 gemini-omni-1.2-flash 转 GA，global 区 Interactions 受理（假模型名报「not supported by the
// Interactions API」，真模型受理开跑）。传 vertex:{ project, location, credentials } 就走 Vertex 客户端（同一套请求体）；不传照旧走 dev key。

export const isOmni = (model) => /^gemini-omni/.test(model);

let devClient = null, devKey = null;
function client(apiKey) {
  if (!devClient || devKey !== apiKey) { devClient = geminiGenAI(apiKey); devKey = apiKey; }
  return devClient;
}
const vxClients = new Map();
function vxClient({ project, location, credentials }) {
  const k = vertexClientKey(project, location, credentials);
  if (!vxClients.has(k)) vxClients.set(k, vertexGenAI({ project, location, credentials }));
  return vxClients.get(k);
}

// 续改响应可能回显完整历史。与 SDK 一样只取本轮最后一条成片，不能把历史成片或用户输入当成本轮结果。
function latestVideo(out, video = (part) => part?.type === 'video' && (part.data || part.uri)) {
  if (video(out.output_video)) return out.output_video;
  for (const steps of [out.steps, out.outputs]) {
    if (!Array.isArray(steps)) continue;
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (step?.type === 'user_input' || step?.role === 'user') return null;
      if (video(step)) return step;
      if (step?.type !== 'model_output' && step?.role !== 'model') continue;
      const result = step.content?.findLast(video);
      if (result) return result;
    }
  }
  return null;
}

// 首尾帧插值只能 3–10 秒（超了 invalid argument，aistudio.google.com/docs/omni §limitations）
const INTERP_MAX = 10;
// 两张图喂进去，模型分不清是首尾帧还是参考图，须显式指定任务。
// 文生 / 图生照旧不带（官方建议先靠提示词推断，task 会加硬约束）。带上以后的实际表现待真打。
const TASK_WIRE = { interp: 'image_to_video', ref: 'reference_to_video' };

/** 拼 Interactions 请求体（单测直接测它，不联网）。 */
export function buildRequest({ model, prompt, task, source, image, lastFrame, referenceImages, aspectRatio, durationSeconds, resolution, maxDuration = 10, seed }) {
  const part = (img) => ({ type: 'image', data: img.imageBytes, mime_type: img.mimeType || 'image/png' });
  const images = [];
  if (image && image.imageBytes) images.push(part(image));                                     // 首帧在前
  if (image && image.imageBytes && lastFrame && lastFrame.imageBytes) images.push(part(lastFrame));   // 尾帧紧跟其后（文档示例的顺序）
  for (const r of referenceImages || []) if (r && r.imageBytes) images.push(part(r));
  // 有图 => 混合输入（图在前、文字在后）；没图就是纯文字
  const input = images.length ? [...images, { type: 'text', text: String(prompt || '') }] : String(prompt || '');
  const response_format = { type: 'video' };
  if (resolution) response_format.resolution = resolution;
  // 'auto' = 不传比例：Omni 有首帧图跟源图，纯文字按 prompt 语义自选（实测竖版描述真出竖片）。
  if (task !== 'edit' && aspectRatio && aspectRatio !== 'auto') response_format.aspect_ratio = aspectRatio;
  // 时长：1.1 是 3–10 秒（2026-08-29 探针，400 原文给的闭区间）；上限按模型卡给（1.2 是 15 秒）；首尾帧插值另封顶 10 秒。
  // 越界会被 API 直接打回，这里兜一层夹紧，免得旧客户端/MCP 传个 12 就整轮失败。
  const interp = !!(image && image.imageBytes && lastFrame && lastFrame.imageBytes);
  const max = Math.min(Number(maxDuration) || 10, interp ? INTERP_MAX : Infinity);
  if (task !== 'edit' && durationSeconds) response_format.duration = Math.min(max, Math.max(3, Number(durationSeconds))) + 's';
  const body = { model, input, response_format, background: true, store: true };
  const generation_config = {};
  if (task === 'edit') {
    // 接着上一轮改时不能再指定任务类型（400：previous_interaction_id is not allowed when video task is set），只有回传原片才带
    if (source?.previousInteractionId) body.previous_interaction_id = source.previousInteractionId;
    else if (source?.data?.length && source.mime?.startsWith('video/')) {
      body.input = [{ type: 'text', text: String(prompt || '') }, { type: 'video', data: source.data.toString('base64'), mime_type: source.mime }];
      generation_config.video_config = { task: 'edit' };
    } else throw new Error('未找到可编辑的源视频');
  }
  if (typeof seed === 'number') generation_config.seed = seed;
  if (TASK_WIRE[task] && images.length) generation_config.video_config = { task: TASK_WIRE[task] };
  if (Object.keys(generation_config).length) body.generation_config = generation_config;
  return body;
}

export async function generate({
  model, prompt, task, source, image, lastFrame, referenceImages, aspectRatio, durationSeconds, resolution, maxDuration = 10, seed,
  apiKey, vertex, onProgress, onSubmit, signal, pollMs, timeoutMs,
}) {
  if (!vertex && !apiKey) throw new Error('Omni 要用 Gemini API 服务（填好 API Key）或 Google Vertex AI 服务');
  if (signal?.aborted) throw new Error('aborted');
  const ai = vertex ? vxClient(vertex) : client(apiKey);
  const request = { model, prompt, task, source, image, lastFrame, referenceImages, aspectRatio, durationSeconds, resolution, maxDuration, seed };
  // SDK 默认还会在 5xx 和断线时重发创建请求，此时上游可能已计费。只有任务层能决定是否重提。
  const submit = (req) => ai.interactions.create(buildRequest(req), { retries: { strategy: 'none' } });
  let out;
  try { out = await submit(request); }
  catch (e) {
    // 只有创建时明确拒绝了过期的会话，才改传原片。轮询失败或超时不能重提计费任务。
    if (!source?.previousInteractionId || ![404, 410].includes(e.status) || signal?.aborted) throw e;
    out = await submit({ ...request, source: { ...source, previousInteractionId: null } });
  }
  if (onSubmit) onSubmit(out);   // 后台任务已经开跑，取消只能放弃等待
  return finish({ interactionId: out.id, first: out, apiKey, vertex, onProgress, signal, pollMs, timeoutMs });
}

const running = (out) => /^(queued|in_progress|running|pending|processing)$/i.test(out?.status);

/** 按任务编号等到成片并取回，不提交新任务。first 是提交的返回；服务重启后继续查询时没有。 */
export async function finish({ interactionId, first, apiKey, vertex, onProgress, signal, pollMs, timeoutMs }) {
  if (!interactionId && (!first || running(first))) throw new AdapterError('Omni 未返回任务编号，无法查询结果');
  const ai = vertex ? vxClient(vertex) : client(apiKey);
  // SDK 自带的重试会在一次查询里反复等待，间隔与上限交给外层
  const query = () => ai.interactions.get(interactionId, null, { retries: { strategy: 'none' } });
  // 不认识的状态不能算「完成」，在这里就抛
  const read = (o) => {
    if (running(o)) return null;
    if (/^completed$/i.test(o?.status)) return { done: true, value: o };
    throw new AdapterError('Omni 生成失败：status=' + (o && o.status) + ' ' + JSON.stringify((o && o.errors) || '').slice(0, 200),
      { code: /^(failed|cancelled|canceled|incomplete|budget_exceeded)$/i.test(o?.status) ? 'upstream_failed' : '' });
  };
  const out = await pollGoogle(query, read, { first, label: 'Omni 任务', onProgress, signal, pollMs, timeoutMs });
  const vid = latestVideo(out);
  // 只回文字、不回成片就是最终答复，再查也一样；给了成片却没给数据和地址的，是我们没取到
  if (!vid) throw new AdapterError('Omni 未返回视频，可能已被安全策略拦截或仅返回了文本', { code: latestVideo(out, (p) => p?.type === 'video') ? '' : 'upstream_failed' });
  const mime = vid.mime_type || vid.mimeType || 'video/mp4';
  if (vid.data) return { bytes: Buffer.from(vid.data, 'base64'), mime, interactionId };
  try { return { bytes: await fetchVideo(vid.uri, { apiKey, vertex, signal }), mime, interactionId }; }
  catch (e) { throw signal?.aborted ? new AdapterError('已取消', { code: 'aborted' }) : queryError(e); }
}

// uri delivery（片子太大不内联）：dev API 带 key 头下载；Vertex 带 OAuth 令牌（https 直链照取；gs:// 换成 GCS JSON API 的下载地址）
async function fetchVideo(uri, { apiKey, vertex, signal }) {
  let r;
  if (vertex) {
    const tok = await vertexAccessToken(vertex.credentials);
    const gs = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri || '');
    const url = gs ? `https://storage.googleapis.com/storage/v1/b/${gs[1]}/o/${encodeURIComponent(gs[2])}?alt=media` : uri;
    r = await fetch(url, { headers: { Authorization: 'Bearer ' + tok }, signal });
  } else r = await fetch(geminiFileUrl(uri), { headers: { 'x-goog-api-key': apiKey }, signal });
  if (!r.ok) throw new AdapterError('Omni 视频下载失败：HTTP ' + r.status, { status: r.status });
  return Buffer.from(await r.arrayBuffer());
}
