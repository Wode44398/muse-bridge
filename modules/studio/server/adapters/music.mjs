// Music generation via Lyria. Two paths, routed by model id:
//  - lyria-002        -> Vertex AI `:predict` REST (ADC token). Returns complete
//    WAVs (48kHz stereo, ~30s) in `predictions[]` (bytesBase64Encoded — what we've
//    always seen — or audioContent, which is what the current API reference shows; read both).
//    instances[].seed and parameters.sample_count (1–4) are mutually exclusive.
//  - lyria-3-* / lyria-4 -> Gemini Developer API generateContent (API key). Vertex
//    won't serve lyria-3 to this project (404 = not allowlisted), but the
//    Developer API does (needs billing enabled on the key's project). Returns
//    inline audio (MP3 by default; lyria-3.5 can do WAV via generationConfig.responseFormat)
//    plus text parts (lyrics / song structure). lyria-3.5 (GA 2026-09-04) also takes up to 10 images.
//    lyria-4 (GA 2026-12-15) takes no images but one instrumental WAV / MP3 clip, and its audio Part carries a
//    thoughtSignature: send that Part back with an edit instruction to inpaint / extend / cover / re-lyric / edit a stem.
import { geminiGenAI, vertexGenAI, vertexClientKey, vertexAccessToken, vertexRestUrl } from '@bridge/core/runtime/google-clients.mjs';

// generateContent 这一族（lyria-3 系、lyria-4 及以后）；lyria-002 走 Vertex :predict
const isGenContent = (model) => /^lyria-[3-9]/.test(model);

// —— Lyria 4：音频素材与编辑指令 ——
// 上游一次只收一段音频（WAV / MP3）。「改这首」= 上一轮的作品：带签名就把签名原样传回（能改带人声的歌）；
// 不带签名（别家模型出的、上传的）当纯器乐直接改。「参考音频」= 只取风格（约 30 秒的风格窗）。
// 请求体积：整段 Part（音频 + 签名）按文档原样传回最稳；超过内联上限时只传签名——2026-12-15 实测只带 thoughtSignature、
// 不带 inlineData 的 Part 照样 200、接着改的是同一首（标题、结构都延续）；inlineData.data 为空则 400「audio data is empty」。
// 没有签名的大段原始音频走 Files API（fileData）。
export const INLINE_LIMIT = 18 * 1024 * 1024;   // base64 后的字节数；Gemini API 内联请求上限约 20MB
const b64Len = (n) => Math.ceil(n / 3) * 4;
const AUDIO_MIME = { wav: 'audio/wav', wave: 'audio/wav', 'x-wav': 'audio/wav', mpeg: 'audio/mpeg', mp3: 'audio/mpeg' };
/** 上游只收 WAV / MP3：把各种写法的 mime 收成 audio/wav | audio/mpeg，别的回 '' */
export function lyriaAudioMime(mime, name = '') {
  const m = String(mime || '').toLowerCase().replace(/^audio\//, '').split(';')[0].trim();
  if (AUDIO_MIME[m]) return AUDIO_MIME[m];
  const ext = String(name || '').toLowerCase().split('.').pop();
  return ext === 'wav' ? 'audio/wav' : ext === 'mp3' ? 'audio/mpeg' : '';
}

const STEM_EN = { vocals: 'vocals', drums: 'drums', bass: 'bass', guitar: 'guitar', piano: 'piano', synth: 'synths', strings: 'strings', brass: 'brass' };
const STEM_ZH = { vocals: '人声', drums: '鼓', bass: '贝斯', guitar: '吉他', piano: '钢琴', synth: '合成器', strings: '弦乐', brass: '铜管' };
const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
/**
 * 「改这首」时按编辑方式把一句指令拼进描述（单测直接测）。edit = { edit, from, to, stemOp, stem }（卡上规范化过）。
 * 描述是中文就用中文指令（Lyria 按提示词的语言写歌词，混进英文指令会把改出来的歌词带偏），否则英文——英文指令照官方提示词指南的写法。
 * 没选方式（或不在改歌）：描述原样。
 */
export function lyria4Prompt(prompt, edit = {}) {
  const text = String(prompt || '').trim();
  const op = edit && edit.edit;
  if (!op) return text;
  const zh = /[\u3400-\u9fff]/.test(text);
  const has = (v) => typeof v === 'number' && Number.isFinite(v);
  const a = has(edit.from) ? mmss(edit.from) : '', b = has(edit.to) ? mmss(edit.to) : '';
  // 用户只填起点或终点也要保留这个边界，不能扩大为全曲修改。
  const range = a && b ? (zh ? `${a} 到 ${b}` : `Between ${a} and ${b}`)
    : a ? (zh ? `${a} 之后` : `Starting at ${a}`) : b ? (zh ? `${b} 之前` : `Before ${b}`) : '';
  const tail = text ? (zh ? '：' + text : ': ' + text) : '';
  const dot = (x) => (/[。.!！?？]$/.test(x) ? x : x + (zh ? '。' : '.'));
  switch (op) {
    case 'inpaint':
      if (zh) return dot(range ? `把 ${range} 这一段重写${tail}` : `重写指定的段落${tail}`)
        + (a && b ? `${a} 之前和 ${b} 之后保持完全不变。` : '其余部分保持完全不变。');
      return dot(range ? `${range}, rewrite this section${tail}` : `Rewrite the targeted section${tail}`)
        + (a && b ? ` Keep everything before ${a} and after ${b} identical.` : ' Keep everything else identical.');
    case 'extend': return zh ? dot(`在这首歌的结尾续写${tail}`) : dot(`Extend the end of this song${tail}`);
    case 'prepend': return zh ? dot(`在 0:00 之前加一段新的前奏（prepend，原曲整体后移、不替换原来的开头）${tail}`) : dot(`Prepend a new intro before 0:00${tail}`);
    case 'cover': return zh ? dot(`把这首歌改编成新的风格，保留原来的旋律和歌词${tail}`) : dot(`Create a cover of this song in a new style, keeping its melody and lyrics${tail}`);
    case 'lyrics':
      if (zh) return dot(`${range ? `把 ${range} 的歌词` : '把歌词'}改成${tail || '新的歌词'}`) + '旋律、节奏和演唱音色不变，其余部分保持不变。';
      return dot(`${range ? `${range}, change` : 'Change'} the lyrics${tail}`) + ' Keep the melody, rhythm and vocal timbre; keep everything else identical.';
    case 'stem': {
      const st = edit.stem || 'vocals';
      const en = STEM_EN[st] || st, cn = STEM_ZH[st] || st;
      const so = edit.stemOp || 'remove';
      if (zh) {
        const head = { remove: `去掉这首歌里的${cn}，其余分轨保持不变`, isolate: `只保留${cn}这一轨，去掉其余所有分轨`, add: `给这首歌加上${cn}`, swap: `把${cn}换掉` }[so] || `改动${cn}这一轨`;
        return dot(head + tail);
      }
      const head = { remove: `Remove the ${en} from this song and keep every other stem identical`, isolate: `Isolate the ${en} stem and remove everything else`, add: `Add ${en} to this song`, swap: `Swap the ${en} for a new part` }[so] || `Edit the ${en} stem`;
      return dot(head + tail);
    }
    default: return text;
  }
}

/**
 * lyria-3 / 4 的 generateContent 参数（单测直接测它，不联网）。
 * song / audioRef = { data: base64 | fileUri, mimeType, signature? }（lyria-4 才有；两者最多给一个）。
 */
export function buildLyria3Request({ model, prompt, images = [], song = null, audioRef = null, edit = null, outputFormat, vertex = false, signal }) {
  const parts = [];
  // 图在前、文字在后（文档示例是文字在前，两种顺序都是合法的多模态输入）
  for (const x of images) if (x && x.data) parts.push({ inlineData: { data: x.data, mimeType: x.mimeType || 'image/jpeg' } });
  const clip = song || audioRef;
  if (clip) {
    const part = {};
    if (clip.fileUri) part.fileData = { fileUri: clip.fileUri, mimeType: clip.mimeType };
    else if (clip.data) part.inlineData = { data: clip.data, mimeType: clip.mimeType };
    if (song && song.signature) part.thoughtSignature = song.signature;
    parts.push(part);
  }
  parts.push({ text: song ? lyria4Prompt(prompt, edit || {}) : String(prompt || '') });
  const req = { model, contents: [{ role: 'user', parts }] };
  const config = {};
  // WAV：generationConfig.responseFormat.audio.mimeType = AUDIO_WAV。SDK 的 GenerateContentConfig 没有 responseFormat，
  // 塞进 httpOptions.extraBody 深合并进请求体；文档示例同时带 responseModalities ["AUDIO","TEXT"]（lyria-4 12-15 真打出 48k WAV）
  if (outputFormat === 'wav') {
    config.responseModalities = ['AUDIO', 'TEXT'];
    config.httpOptions = { extraBody: { generationConfig: { responseFormat: { audio: { mimeType: 'AUDIO_WAV' } } } } };
  }
  // Vertex 不给 responseModalities 就 400「unsupported response modalities」（默认只有 TEXT）；带上 AUDIO + TEXT 实测出 mp3 + 歌词（2026-12-10）
  else if (vertex) config.responseModalities = ['AUDIO', 'TEXT'];
  // 整首歌（lyria-4 最长 5 分钟）要等得久：官方建议客户端超时给 300 秒
  if (clip || /^lyria-[4-9]/.test(model)) config.httpOptions = { ...(config.httpOptions || {}), timeout: 330_000 };
  if (signal) config.abortSignal = signal;
  if (Object.keys(config).length) req.config = config;
  return req;
}

/** 请求被拦下（不出音频、不计费）时给人看的原因；没被拦回 '' */
export function lyriaBlockText(res) {
  const pf = res && res.promptFeedback;
  if (pf && pf.blockReason) return `请求被上游拦下（${pf.blockReason}${pf.blockReasonMessage ? '：' + pf.blockReasonMessage : ''}）。参考音频要是纯器乐（不能有人声、说话、哼唱）；别点名歌手或现有歌曲，换个描述或换段素材再试`;
  const c = res && res.candidates && res.candidates[0];
  const fr = c && c.finishReason;
  if (fr && fr !== 'STOP' && fr !== 'MAX_TOKENS' && fr !== 'FINISH_REASON_UNSPECIFIED') {
    const why = fr === 'RECITATION' ? '和现有作品（歌词 / 旋律）太像' : fr === 'PROHIBITED_CONTENT' || fr === 'SAFETY' ? '触发了安全过滤' : fr;
    return `没出音频：${why}${c.finishMessage ? '（' + c.finishMessage + '）' : ''}。换个描述，别引用现有歌词或点名歌手`;
  }
  return '';
}

// 没有签名、又大到不能内联的原始音频：传 Files API，等它变成 ACTIVE 再引用
async function uploadClip(client, clip, signal) {
  const f = await client.files.upload({ file: new Blob([clip.bytes], { type: clip.mimeType }), config: { mimeType: clip.mimeType, ...(signal ? { abortSignal: signal } : {}) } });
  let cur = f;
  for (let i = 0; i < 60 && cur.state && cur.state !== 'ACTIVE'; i++) {
    if (cur.state === 'FAILED') throw new Error('音频上传到 Gemini Files 后处理失败');
    if (signal && signal.aborted) throw new Error('已取消');
    await new Promise((r) => setTimeout(r, 1000));
    cur = await client.files.get({ name: f.name });
  }
  if (cur.state && cur.state !== 'ACTIVE') throw new Error('Gemini 未完成音频处理，请稍后重试');
  const fileUri = cur.uri || f.uri;
  if (!fileUri) throw new Error('Gemini 未返回上传音频的地址');
  return { fileUri, mimeType: clip.mimeType };
}
/** 素材 → 请求里的音频块：内联放得下就内联；放不下：有签名只传签名，没签名走 Files API */
async function clipPart(client, clip, signal) {
  if (!clip) return null;
  const mimeType = lyriaAudioMime(clip.mime, clip.name);
  if (!mimeType) throw new Error('Lyria 4 只收 WAV 或 MP3 音频');
  const sig = clip.signature || '';
  if (b64Len(clip.bytes.length) + sig.length <= INLINE_LIMIT) return { data: Buffer.from(clip.bytes).toString('base64'), mimeType, ...(sig ? { signature: sig } : {}) };
  if (sig) return { mimeType, signature: sig };
  return uploadClip(client, { bytes: clip.bytes, mimeType }, signal);
}

// lyria-3 / 4 via Gemini Developer API (API key)；2026-12-10 起 lyria-3-pro / clip-preview 也能走 Vertex（global 区 generateContent，
// 目录里有、countTokens 200；us-central1 404）。传 vertex:{ project, location, credentials } 就用 Vertex 客户端。lyria-3.5 / lyria-4 Vertex 仍 404。
let devClient = null, devKey = null;
const vxClients = new Map();
async function generateLyria3({ model, prompt, images, song, audioRef, edit, editable, outputFormat, apiKey, vertex, signal }) {
  let client;
  if (vertex) {
    const k = vertexClientKey(vertex.project, vertex.location, vertex.credentials);
    if (!vxClients.has(k)) vxClients.set(k, vertexGenAI(vertex));
    client = vxClients.get(k);
  } else {
    if (!apiKey) throw new Error(model + ' 要用 Gemini API 服务（填好 API Key）' + (/^lyria-3-(pro|clip)/.test(model) ? '或 Google Vertex AI 服务' : ''));
    if (!devClient || devKey !== apiKey) { devClient = geminiGenAI(apiKey); devKey = apiKey; }
    client = devClient;
  }
  const songPart = await clipPart(client, song, signal);
  const refPart = songPart ? null : await clipPart(client, audioRef, signal);
  const req = buildLyria3Request({ model, prompt, images, song: songPart, audioRef: refPart, edit, outputFormat, vertex: !!vertex, signal });
  // lyria-3 preview is flaky: it sometimes returns only a text part (e.g. "<instrumental>") and no audio. Retry a couple
  // times before giving up. lyria-4 每次请求都计费、被拦的官方说别原样重发：只发一次。
  const tries = editable ? 1 : 3;
  let lastText = '';
  for (let attempt = 0; attempt < tries; attempt++) {
    if (signal?.aborted) throw new Error('已取消');
    const res = await client.models.generateContent(req);
    const blocked = lyriaBlockText(res);
    if (blocked) throw new Error(blocked);
    const parts = res.candidates?.[0]?.content?.parts || [];
    const audio = parts.find((p) => p.inlineData && p.inlineData.data && /^audio\//.test(p.inlineData.mimeType || ''));
    // 文字段 = 歌词 / 歌曲结构说明（不保证在第一段）；思考段不算
    const texts = parts.filter((p) => typeof p.text === 'string' && p.text.trim() && !p.thought).map((p) => p.text.trim());
    if (audio) return { clips: [{ bytes: Buffer.from(audio.inlineData.data, 'base64'), mime: audio.inlineData.mimeType, ...(audio.thoughtSignature ? { signature: audio.thoughtSignature } : {}) }], lyrics: texts.join('\n\n').slice(0, 20000) };
    if (texts.length) lastText = texts[texts.length - 1];
  }
  throw new Error(model + (tries > 1 ? ' 多次' : ' ') + '未返回音频' + (lastText ? '（模型只回了文本「' + lastText.slice(0, 40) + '」）' : '') + (tries > 1 ? '，多为偶发，请再试一次或换个描述' : '，换个描述再试'));
}

/** lyria-002 的 :predict 请求体（单测直接测它）：给了种子就不发 sample_count（上游互斥），否则 sample_count = 条数（默认 1）。 */
export function buildLyria2Body({ prompt, negativePrompt, seed, count }) {
  const instance = { prompt: String(prompt || '') };
  if (negativePrompt) instance.negative_prompt = String(negativePrompt);
  if (typeof seed === 'number') instance.seed = seed;
  return { instances: [instance], parameters: typeof seed === 'number' ? {} : { sample_count: Math.min(4, Math.max(1, Number(count) || 1)) } };
}

/** :predict 回的每条（bytesBase64Encoded 或 audioContent，两种都认）。 */
export function lyria2Clips(j) {
  return (Array.isArray(j?.predictions) ? j.predictions : [])
    .map((p) => ({ b64: p && (p.bytesBase64Encoded || p.audioContent), mime: (p && p.mimeType) || 'audio/wav' }))
    .filter((p) => p.b64)
    .map((p) => ({ bytes: Buffer.from(p.b64, 'base64'), mime: p.mime }));
}

/**
 * Generate music. Returns playable audio clips (WAV or MP3) and, for lyria-3 / 4, the lyrics text;
 * lyria-4 的每条还带 signature（音频 Part 的 thoughtSignature，下一轮「改这首」原样传回）。
 * @returns {Promise<{ clips: Array<{ bytes: Buffer, mime: string, signature?: string }>, lyrics?: string }>}
 */
export async function generate({ model = 'lyria-002', prompt, negativePrompt, seed, count, outputFormat, images, song, audioRef, edit, editable, project, location, apiKey, credentials, vertex, signal }) {
  if (isGenContent(model)) return generateLyria3({ model, prompt, images, song, audioRef, edit, editable, outputFormat, apiKey, vertex, signal });
  const tok = await vertexAccessToken(credentials);
  if (!tok) throw new Error('无法获取 Vertex 访问令牌，请检查 ADC 配置');
  const url = vertexRestUrl(location, `v1/projects/${project}/locations/${location}/publishers/google/models/${model}:predict`);
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
    body: JSON.stringify(buildLyria2Body({ prompt, negativePrompt, seed, count })),
    ...(signal ? { signal } : {}),
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error('Lyria ' + r.status + '：' + t.replace(/\s+/g, ' ').slice(0, 220));
  }
  const clips = lyria2Clips(await r.json());
  if (!clips.length) throw new Error('Lyria 未返回音频');
  return { clips };
}
